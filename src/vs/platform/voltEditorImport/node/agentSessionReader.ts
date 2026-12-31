/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Database } from '@vscode/sqlite3';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { homedir, tmpdir } from 'os';
import { Limiter } from '../../../base/common/async.js';
import { basename, dirname, join, sep } from '../../../base/common/path.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { URI } from '../../../base/common/uri.js';
import {
	antigravityTranscript, antigravityWorkspace, cursorBubbleIds, cursorBubbles, cursorComposer, cursorFolderName, cursorHead, cursorTranscript, geminiSession, IAntigravityStep, ICursorComposer, IGeminiSession, isVoltRun,
	IT3Row, IT3Thread, piHead, piTitle, piTranscript, t3Thread, t3Transcript, threadAgent, threadState,
} from '../common/agentSessionFormats.js';
import {
	claudeHead, claudeTitle, claudeTranscript, codexHead, codexTitles, codexTranscript, grokHead, grokSummary, grokTranscript, ISessionHead, ISynaraMessage, lastEntryTime,
	IVoltAgentSession, IVoltAgentTranscript, IVoltSessionState, mainCheckout, synaraResume, synaraTranscript, titleFromPrompt, VoltAgentSessionSource,
} from '../common/agentSessions.js';

/** Enough for a session's first entries; a long first prompt gets a second, bigger read. */
const HEAD_BYTES = 64 * 1024;
const LONG_HEAD_BYTES = 1024 * 1024;
const TAIL_BYTES = 64 * 1024;
/** Newest sessions looked at per app. */
const MAX_FILES = 4000;
/** A transcript bigger than this is not read into memory. */
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;

export interface IAgentSessionReaderOptions {
	readonly home?: string;
	/** Folders whose sessions are throwaway; the system's temp folders by default. */
	readonly tempRoots?: readonly string[];
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** More folders the user worked in: Gemini CLI names some projects only by a hash of their path. */
	readonly knownFolders?: () => Promise<readonly string[]>;
}

/** How to read a listed session again. */
interface ISessionOrigin {
	/** The session file, or Synara's database. */
	readonly file: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly state?: IVoltSessionState;
	/** Reads the chat, for the apps that keep more than one file or a database. */
	readonly load?: () => Promise<IVoltAgentTranscript | undefined>;
}

interface ISynaraRow {
	readonly thread_id: string;
	readonly title: string;
	readonly created_at: string;
	readonly updated_at: string;
	readonly workspace_root: string;
	readonly provider_name: string | null;
	readonly resume_cursor_json: string | null;
	readonly model_selection_json: string | null;
	readonly external_id: string | null;
	readonly archived_at?: string | null;
	readonly settled_at?: string | null;
	readonly settled_override?: string | null;
	readonly snoozed_until?: string | null;
	readonly is_pinned?: number | null;
}

interface IFileStat {
	readonly file: string;
	readonly mtime: number;
	readonly birthtime: number;
	readonly size: number;
}

async function readRange(file: string, start: number, length: number): Promise<string> {
	const handle = await fs.open(file, 'r');
	try {
		const buffer = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buffer, 0, length, start);
		return buffer.toString('utf8', 0, bytesRead);
	} finally {
		await handle.close();
	}
}

async function readTail(stat: IFileStat): Promise<string> {
	return readRange(stat.file, Math.max(0, stat.size - TAIL_BYTES), Math.min(stat.size, TAIL_BYTES));
}

async function children(dir: string): Promise<string[]> {
	return fs.readdir(dir).catch(() => []);
}

function within(path: string, root: string): boolean {
	return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Reads other agents' sessions. Nothing is written, and Synara's database is opened read-only. */
export class AgentSessionReader {

	private readonly home: string;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly tempRoots: readonly string[];
	private readonly knownFolders: () => Promise<readonly string[]>;
	private origins = new Map<string, ISessionOrigin>();
	private listing: Promise<readonly IVoltAgentSession[]> | undefined;

	constructor(options: IAgentSessionReaderOptions = {}) {
		this.home = options.home ?? homedir();
		this.env = options.env ?? process.env;
		this.tempRoots = options.tempRoots ?? [tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
		this.knownFolders = options.knownFolders ?? (async () => []);
	}

	/** Every chat the user had in another agent whose project is still on disk, newest first. */
	list(): Promise<readonly IVoltAgentSession[]> {
		return this.listing ??= this.readAll().finally(() => this.listing = undefined);
	}

	async transcript(source: VoltAgentSessionSource, id: string): Promise<IVoltAgentTranscript | undefined> {
		const key = `${source}:${id}`;
		if (!this.origins.has(key)) {
			await this.list();
		}
		const origin = this.origins.get(key);
		if (!origin) {
			return undefined;
		}
		if (origin.load) {
			return origin.load();
		}
		if ((await fs.stat(origin.file)).size > MAX_TRANSCRIPT_BYTES) {
			return undefined;
		}
		const text = await fs.readFile(origin.file, 'utf8');
		switch (source) {
			case 'claude': return { ...claudeTranscript(text), resume: { providerId: 'claude-code', sessionId: id } };
			case 'codex': return { ...codexTranscript(text), resume: { providerId: 'codex', sessionId: id } };
			case 'grok': return { ...grokTranscript(text, origin.createdAt, origin.updatedAt), resume: { providerId: 'grok', sessionId: id } };
			case 'cursor': return { ...cursorTranscript(text, origin.createdAt, origin.updatedAt), providerId: 'cursor-acp' };
			case 'pi': return { ...piTranscript(text), providerId: 'pi' };
			default: return undefined;
		}
	}

	private async readAll(): Promise<readonly IVoltAgentSession[]> {
		const origins = new Map<string, ISessionOrigin>();
		const folders = new Map<string, Promise<{ folder: string; gitRepo: boolean } | undefined>>();
		const sessions: IVoltAgentSession[] = [];
		const add = async (source: VoltAgentSessionSource, id: string, title: string | undefined, cwd: string | undefined, origin: ISessionOrigin) => {
			if (!cwd || !title) {
				return;
			}
			let project = folders.get(cwd);
			if (!project) {
				folders.set(cwd, project = this.projectOf(cwd));
			}
			const found = await project;
			if (found) {
				sessions.push({ source, id, title, ...found, createdAt: origin.createdAt, updatedAt: origin.updatedAt, ...(origin.state ? { state: origin.state } : {}) });
				origins.set(`${source}:${id}`, origin);
			}
		};
		// CLI session ids seen on disk, offered or not: a thread another app imported from one is the same chat.
		const known = new Set<string>();
		// CLI sessions that are a T3 Code or Synara thread's own: listed there, with that app's title and state.
		const owned = new Set<string>();
		const quiet = (work: Promise<void>) => work.catch(() => undefined);
		await Promise.all([
			quiet(this.readClaude(add, known)),
			quiet(this.readCodex(add, known)),
			quiet(this.readGrok(add, known)),
			quiet(this.readCursor(add)),
			quiet(this.readPi(add)),
			quiet(this.readAntigravity(add)),
		]);
		await Promise.all([quiet(this.readT3(add, known, owned)), quiet(this.readSynara(add, known, owned))]);
		await quiet(this.readGemini(add, [...folders.keys()]));
		this.origins = origins;
		return sessions
			.filter(session => !((session.source === 'claude' || session.source === 'codex') && owned.has(session.id)))
			.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	/** The project a session belongs to: its repository's main checkout, else the folder itself. */
	private async projectOf(cwd: string): Promise<{ folder: string; gitRepo: boolean } | undefined> {
		// A worktree an agent made inside the repository; it is often gone by now.
		const start = cwd.replace(/[\\/]\.(?:claude|codex|cursor|synara|t3)[\\/]worktrees[\\/].*$/, '');
		if (this.tempRoots.some(root => within(start, root)) || within(start, join(this.home, '.volt')) || !await fs.stat(start).then(stat => stat.isDirectory(), () => false)) {
			return undefined;
		}
		let folder = start;
		let gitRepo = false;
		for (let dir = start; dir !== dirname(dir) && dir !== this.home; dir = dirname(dir)) {
			const git = join(dir, '.git');
			const stat = await fs.stat(git).catch(() => undefined);
			if (stat) {
				const main = stat.isFile() ? mainCheckout(await fs.readFile(git, 'utf8').catch(() => '')) : undefined;
				folder = main && await fs.stat(main).then(() => true, () => false) ? main : dir;
				gitRepo = true;
				break;
			}
		}
		// The home folder is no project, and neither are the folders apps keep for themselves in it.
		const inHome = within(folder, this.home) ? folder.slice(this.home.length + 1).split(/[\\/]/) : undefined;
		return inHome && (!inHome[0] || inHome[0].startsWith('.') || /^(?:Library|AppData)$/.test(inHome[0])) ? undefined : { folder, gitRepo };
	}

	private async newest(files: readonly string[]): Promise<IFileStat[]> {
		const limiter = new Limiter<IFileStat | undefined>(32);
		try {
			const stats = await Promise.all(files.map(file => limiter.queue(() => fs.stat(file).then(
				stat => stat.isFile() ? { file, mtime: stat.mtimeMs, birthtime: stat.birthtimeMs, size: stat.size } : undefined, () => undefined))));
			return stats.filter((stat): stat is IFileStat => !!stat && stat.size > 0).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
		} finally {
			limiter.dispose();
		}
	}

	private async each<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
		const limiter = new Limiter<void>(12);
		try {
			await Promise.all(items.map(item => limiter.queue(() => run(item).catch(() => undefined))));
		} finally {
			limiter.dispose();
		}
	}

	private async head(stat: IFileStat, parse: (text: string) => ISessionHead): Promise<ISessionHead> {
		const head = parse(await readRange(stat.file, 0, Math.min(stat.size, HEAD_BYTES)));
		return head.skip || head.firstPrompt || stat.size <= HEAD_BYTES ? head : parse(await readRange(stat.file, 0, Math.min(stat.size, LONG_HEAD_BYTES)));
	}

	private async readClaude(add: AddSession, known: Set<string>): Promise<void> {
		const root = join(this.env.CLAUDE_CONFIG_DIR || join(this.home, '.claude'), 'projects');
		const files = (await Promise.all((await children(root)).map(async dir => (await children(join(root, dir))).filter(name => name.endsWith('.jsonl')).map(name => join(root, dir, name))))).flat();
		await this.each(await this.newest(files), async stat => {
			const id = basename(stat.file, '.jsonl');
			known.add(id);
			const head = await this.head(stat, claudeHead);
			if (head.skip || !head.firstPrompt) {
				return;
			}
			const tail = await readTail(stat);
			const title = claudeTitle(tail);
			await add('claude', id, title ?? titleFromPrompt(head.firstPrompt), head.cwd, { file: stat.file, createdAt: head.createdAt ?? stat.birthtime, updatedAt: lastEntryTime(tail) ?? stat.mtime });
		});
	}

	private async readCodex(add: AddSession, known: Set<string>): Promise<void> {
		const home = this.env.CODEX_HOME || join(this.home, '.codex');
		const root = join(home, 'sessions');
		const rollouts = async (dir: string) => (await fs.readdir(dir, { recursive: true }).catch(() => [])).filter(name => /rollout-.*\.jsonl$/.test(name)).map(name => join(dir, name));
		const archivedRoot = join(home, 'archived_sessions');
		const files = [...await rollouts(root), ...await rollouts(archivedRoot)];
		const titles = codexTitles(await fs.readFile(join(home, 'session_index.jsonl'), 'utf8').catch(() => ''));
		const states = await this.codexStates(home);
		await this.each(await this.newest(files), async stat => {
			const id = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i.exec(stat.file)?.[1];
			if (!id) {
				return;
			}
			known.add(id);
			const head = await this.head(stat, codexHead);
			if (!head.skip && head.firstPrompt) {
				await add('codex', id, titles.get(id) ?? titleFromPrompt(head.firstPrompt), head.cwd, {
					file: stat.file, createdAt: head.createdAt ?? stat.birthtime, updatedAt: lastEntryTime(await readTail(stat)) ?? stat.mtime, state: within(stat.file, archivedRoot) ? { archived: true } : states.get(id),
				});
			}
		});
	}

	/** Which threads are archived or pinned, from the newest `state_<n>.sqlite`. */
	private async codexStates(home: string): Promise<Map<string, IVoltSessionState>> {
		const version = (name: string) => Number(/^state_(\d+)\.sqlite$/.exec(name)?.[1] ?? -1);
		const file = (await children(home)).filter(name => version(name) >= 0).sort((a, b) => version(b) - version(a)).at(0);
		const read = (columns: string) => this.query<{ id: string; archived: number; is_pinned: number }>(join(home, file!), `SELECT id, archived, ${columns} AS is_pinned FROM threads WHERE archived = 1 OR ${columns} = 1`, []);
		const rows = file ? await read('is_pinned').catch(() => read('0')).catch(() => []) : [];
		return new Map(rows.map(row => [row.id, row.archived ? { archived: true } : { pinned: true }]));
	}

	private async readGrok(add: AddSession, known: Set<string>): Promise<void> {
		const root = join(this.home, '.grok', 'sessions');
		const files = (await Promise.all((await children(root)).map(async dir => (await children(join(root, dir))).map(id => join(root, dir, id, 'summary.json'))))).flat();
		await this.each(await this.newest(files), async stat => {
			const dir = dirname(stat.file);
			const id = basename(dir);
			known.add(id);
			const summary = grokSummary(await fs.readFile(stat.file, 'utf8'));
			if (!summary?.started) {
				return;
			}
			const file = join(dir, 'chat_history.jsonl');
			const chat = (await this.newest([file])).at(0);
			const head = chat && await this.head(chat, grokHead);
			if (head?.firstPrompt && !head.skip) {
				await add('grok', id, summary.title ?? titleFromPrompt(head.firstPrompt), summary.cwd, { file, createdAt: summary.createdAt ?? stat.birthtime, updatedAt: summary.updatedAt ?? stat.mtime });
			}
		});
	}

	//#region Synara

	private async readSynara(add: AddSession, known: ReadonlySet<string>, owned: Set<string>): Promise<void> {
		await this.readThreads('synara', join(this.env.SYNARA_HOME || join(this.home, '.synara'), 'userdata', 'state.sqlite'), add, known, owned);
	}

	/** Synara and T3 Code before its second format share these tables. */
	private async readThreads(source: 'synara' | 't3code', file: string, add: AddSession, known: ReadonlySet<string>, owned: Set<string>): Promise<void> {
		const has = new Set((await this.query<{ name: string }>(file, 'SELECT name FROM pragma_table_info(\'projection_threads\')', [])).map(column => column.name));
		const optional = ['archived_at', 'settled_at', 'settled_override', 'snoozed_until', 'is_pinned'].filter(name => has.has(name)).map(name => `, t.${name}`).join('');
		const columns = (origin: string) => `SELECT t.thread_id, t.title, t.created_at, t.updated_at, t.model_selection_json, p.workspace_root, r.provider_name, r.resume_cursor_json, ${origin} AS external_id${optional}
			FROM projection_threads t
			JOIN projection_projects p ON p.project_id = t.project_id
			LEFT JOIN provider_session_runtime r ON r.thread_id = t.thread_id`;
		const where = `WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL ${has.has('parent_thread_id') ? 'AND t.parent_thread_id IS NULL' : ''}
			AND EXISTS (SELECT 1 FROM projection_thread_messages m WHERE m.thread_id = t.thread_id AND m.role = 'user')
			ORDER BY t.updated_at DESC LIMIT ${MAX_FILES}`;
		// Synara notes which chats it imported itself; older versions have no such table.
		const rows = await this.query<ISynaraRow>(file, `${columns('o.external_id')} LEFT JOIN project_import_origins o ON o.thread_id = t.thread_id ${where}`, [])
			.catch(() => this.query<ISynaraRow>(file, `${columns('NULL')} ${where}`, []));
		for (const row of rows) {
			if (row.external_id && known.has(row.external_id)) {
				// Claude's or Codex's own session, already listed from there (or one of Volt's).
				continue;
			}
			const createdAt = Date.parse(row.created_at) || 0;
			const providerId = threadAgent(row.provider_name);
			const session = synaraResume(providerId, row.resume_cursor_json);
			if (session) {
				owned.add(session.sessionId);
			}
			await add(source, row.thread_id, row.title?.trim(), row.workspace_root, {
				file, createdAt, updatedAt: Date.parse(row.updated_at) || createdAt,
				state: threadState({ archivedAt: row.archived_at, settledAt: row.settled_at, settledOverride: row.settled_override, snoozedUntil: row.snoozed_until, pinned: row.is_pinned }, Date.now()),
				load: async () => ({
					...synaraTranscript(await this.query<ISynaraMessage>(file, 'SELECT role, text, created_at, updated_at FROM projection_thread_messages WHERE thread_id = ? ORDER BY created_at, rowid', [row.thread_id]), row.model_selection_json),
					...(providerId ? { providerId } : {}),
					// Only a session still on disk can be carried on.
					...(session && known.has(session.sessionId) ? { resume: session } : {}),
				}),
			});
		}
	}

	private async readT3(add: AddSession, known: ReadonlySet<string>, owned: Set<string>): Promise<void> {
		const home = join(this.env.T3CODE_HOME || join(this.home, '.t3'), 'userdata');
		const file = join(home, 'statev2.sqlite');
		const threads = await this.query<{ payload_json: string }>(file, `SELECT payload_json FROM orchestration_v2_projection_threads t WHERE deleted_at IS NULL
			AND EXISTS (SELECT 1 FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id AND m.role = 'user') ORDER BY updated_at DESC LIMIT ${MAX_FILES}`, []).catch(() => undefined);
		if (!threads) {
			await this.readThreads('t3code', join(home, 'state.sqlite'), add, known, owned);
			return;
		}
		const roots = new Map((await this.query<{ project_id: string; workspace_root: string }>(file, 'SELECT project_id, workspace_root FROM projection_projects', [])).map(row => [row.project_id, row.workspace_root]));
		const sessions = new Map((await this.query<{ thread_id: string; id: string | null }>(file, 'SELECT thread_id, json_extract(payload_json, \'$.nativeThreadRef.nativeId\') AS id FROM orchestration_v2_projection_provider_threads ORDER BY last_run_ordinal', []).catch(() => []))
			.map(row => [row.thread_id, row.id]));
		for (const row of threads) {
			const thread = t3Thread(row.payload_json, Date.now());
			if (!thread || thread.hidden || (thread.importedId && known.has(thread.importedId))) {
				continue;
			}
			const sessionId = sessions.get(thread.id) ?? undefined;
			if (sessionId) {
				owned.add(sessionId);
			}
			const createdAt = thread.createdAt ?? 0;
			await add('t3code', thread.id, thread.title, roots.get(thread.projectId ?? ''), {
				file, createdAt, updatedAt: thread.updatedAt ?? createdAt, state: thread.state,
				load: () => this.t3Transcript(file, thread, sessionId && known.has(sessionId) ? sessionId : undefined),
			});
		}
	}

	private async t3Transcript(file: string, thread: IT3Thread, sessionId: string | undefined): Promise<IVoltAgentTranscript> {
		// Outputs and diffs stay behind: a long thread's are hundreds of megabytes.
		const rows = await this.query<IT3Row & { ordinal: number }>(file, `
			SELECT role AS kind, json_extract(payload_json, '$.text') AS text, created_at AS at, NULL AS name, NULL AS path, 0 AS ordinal
				FROM orchestration_v2_projection_messages WHERE thread_id = ?1
			UNION ALL
			SELECT type AS kind, substr(json_extract(payload_json, '$.input'), 1, 2000) AS text, coalesce(json_extract(payload_json, '$.startedAt'), updated_at) AS at,
				json_extract(payload_json, '$.toolName') AS name, json_extract(payload_json, '$.fileName') AS path, ordinal
				FROM orchestration_v2_projection_turn_items WHERE thread_id = ?1 AND type IN ('command_execution', 'file_change', 'dynamic_tool', 'web_search')
			ORDER BY at, ordinal`, [thread.id]);
		return {
			...t3Transcript(rows, thread.model),
			...(thread.providerId ? { providerId: thread.providerId } : {}),
			...(thread.providerId && sessionId ? { resume: { providerId: thread.providerId, sessionId } } : {}),
		};
	}

	//#endregion

	//#region Cursor

	private async readCursor(add: AddSession): Promise<void> {
		const home = this.env.CURSOR_DATA_DIR || join(this.home, '.cursor');
		// Runs Volt itself started: Cursor's ACP mode keeps those apart by id.
		const acp = new Set(await children(join(home, 'acp-sessions')));
		const cwds = await this.cursorFolders(home);
		const database = this.cursorDatabase();
		const composers = await this.cursorComposers(database);
		const projects = join(home, 'projects');
		const files: string[] = [];
		for (const project of await children(projects)) {
			const dir = join(projects, project, 'agent-transcripts');
			for (const name of await children(dir)) {
				files.push(name.endsWith('.jsonl') ? join(dir, name) : join(dir, name, `${name}.jsonl`));
			}
		}
		const seen = new Set<string>();
		await this.each(await this.newest(files), async stat => {
			const id = basename(stat.file, '.jsonl');
			if (acp.has(id) || seen.has(id)) {
				return;
			}
			seen.add(id);
			const composer = composers.get(id);
			const head = await this.head(stat, cursorHead);
			if (head.skip || !head.firstPrompt || composer?.subagent) {
				return;
			}
			const slug = stat.file.slice(projects.length + 1).split(sep)[0];
			await add('cursor', id, composer?.name || titleFromPrompt(head.firstPrompt), composer?.folder ?? cwds.get(id) ?? await this.folderNamed(slug), {
				file: stat.file, createdAt: head.createdAt ?? composer?.createdAt ?? stat.birthtime, updatedAt: stat.mtime, ...(composer?.archived ? { state: { archived: true } } : {}),
			});
		});
		// Chats from before the transcripts, in the editor's own database.
		for (const composer of composers.values()) {
			if (seen.has(composer.id) || composer.subagent || !composer.name || !composer.createdAt) {
				continue;
			}
			const createdAt = composer.createdAt;
			const updatedAt = composer.updatedAt ?? createdAt;
			await add('cursor', composer.id, composer.name, composer.folder, {
				file: database, createdAt, updatedAt, ...(composer.archived ? { state: { archived: true } } : {}), load: () => this.cursorBubbles(database, composer.id, createdAt, updatedAt),
			});
		}
	}

	private cursorDatabase(): string {
		const base = isMacintosh ? join(this.home, 'Library', 'Application Support') : isWindows ? this.env.APPDATA || join(this.home, 'AppData', 'Roaming') : this.env.XDG_CONFIG_HOME || join(this.home, '.config');
		return join(base, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
	}

	/** The folder each CLI chat ran in. */
	private async cursorFolders(home: string): Promise<Map<string, string>> {
		const chats = join(home, 'chats');
		const files = (await Promise.all((await children(chats)).map(async dir => (await children(join(chats, dir))).map(id => join(chats, dir, id, 'meta.json'))))).flat();
		const folders = new Map<string, string>();
		await this.each(files, async file => {
			const cwd = (JSON.parse(await fs.readFile(file, 'utf8')) as { cwd?: unknown }).cwd;
			if (typeof cwd === 'string') {
				folders.set(basename(dirname(file)), cwd);
			}
		});
		return folders;
	}

	private async cursorComposers(database: string): Promise<Map<string, ICursorComposer>> {
		const rows = await this.query<{ value: string }>(database, 'SELECT value FROM composerHeaders', []).catch(async () => {
			// One JSON list in older versions.
			const [row] = await this.query<{ value: string }>(database, 'SELECT value FROM ItemTable WHERE key = ?', ['composer.composerHeaders']);
			const list = row ? (JSON.parse(row.value.toString()) as { allComposers?: unknown }).allComposers : undefined;
			return Array.isArray(list) ? list.map(value => ({ value })) : [];
		}).catch(() => []);
		return new Map(rows.map(row => cursorComposer(row.value)).filter((composer): composer is ICursorComposer => !!composer).map(composer => [composer.id, composer]));
	}

	private async cursorBubbles(database: string, id: string, createdAt: number, updatedAt: number): Promise<IVoltAgentTranscript | undefined> {
		const [data] = await this.query<{ value: string }>(database, 'SELECT value FROM cursorDiskKV WHERE key = ?', [`composerData:${id}`]);
		if (!data?.value) {
			return undefined;
		}
		const composer = data.value.toString();
		const bubbles = new Map((await this.query<{ key: string; value: string | null }>(database, 'SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ?', [`bubbleId:${id}:`, `bubbleId:${id};`])).map(row => [row.key, row.value?.toString()]));
		return { ...cursorBubbles(composer, cursorBubbleIds(composer).map(bubble => bubbles.get(`bubbleId:${id}:${bubble}`)), createdAt, updatedAt), providerId: 'cursor-acp' };
	}

	private readonly namedFolders = new Map<string, Promise<string | undefined>>();

	/** The folder behind a name like `Users-me-Desktop-my-app`: the one on disk that would be named so. */
	private folderNamed(name: string): Promise<string | undefined> {
		let found = this.namedFolders.get(name);
		if (!found) {
			this.namedFolders.set(name, found = this.findNamed(isWindows ? `${name[0]}:\\` : '/', isWindows ? name.slice(2) : name));
		}
		return found;
	}

	private async findNamed(dir: string, rest: string): Promise<string | undefined> {
		if (!rest) {
			return dir;
		}
		const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
		// The longest name first: `my-app` before `my`.
		const matches = entries.filter(entry => entry.isDirectory()).map(entry => ({ path: join(dir, entry.name), name: cursorFolderName(entry.name) }))
			.filter(entry => entry.name && (rest === entry.name || rest.startsWith(`${entry.name}-`))).sort((a, b) => b.name.length - a.name.length);
		for (const match of matches) {
			const found = await this.findNamed(match.path, rest.slice(match.name.length + 1));
			if (found) {
				return found;
			}
		}
		return undefined;
	}

	//#endregion

	private async readPi(add: AddSession): Promise<void> {
		const root = join(this.env.PI_CODING_AGENT_DIR || join(this.home, '.pi', 'agent'), 'sessions');
		const files = (await fs.readdir(root, { recursive: true }).catch(() => [])).filter(name => name.endsWith('.jsonl')).map(name => join(root, name));
		await this.each(await this.newest(files), async stat => {
			const head = await this.head(stat, piHead) as ReturnType<typeof piHead>;
			if (head.skip || !head.firstPrompt || !head.id) {
				return;
			}
			const tail = await readTail(stat);
			const title = piTitle(tail);
			await add('pi', head.id, title || titleFromPrompt(head.firstPrompt), head.cwd, { file: stat.file, createdAt: head.createdAt ?? stat.birthtime, updatedAt: lastEntryTime(tail) ?? stat.mtime });
		});
	}

	private async readAntigravity(add: AddSession): Promise<void> {
		const seen = new Set<string>();
		for (const app of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
			const home = join(this.home, '.gemini', app);
			const files = (await children(join(home, 'conversations'))).filter(name => name.endsWith('.db')).map(name => join(home, 'conversations', name));
			if (!files.length) {
				continue;
			}
			const rows = await this.query<{ conversation_id: string; title: string; pinned?: number }>(join(home, 'conversation_summaries.db'), 'SELECT * FROM conversation_summaries', []).catch(() => []);
			const summaries = new Map(rows.map(row => [row.conversation_id, row]));
			await this.each(await this.newest(files), async stat => {
				const id = basename(stat.file, '.db');
				if (seen.has(id)) {
					return;
				}
				seen.add(id);
				const steps = (where: string) => this.query<IAntigravityStep>(stat.file, `SELECT step_type, step_payload FROM steps ${where} ORDER BY idx`, []);
				const first = antigravityTranscript(await steps('WHERE idx < 4'));
				if (first.voltRun || !first.turns.length) {
					return;
				}
				const [blob] = await this.query<{ data: Uint8Array }>(stat.file, 'SELECT data FROM trajectory_metadata_blob LIMIT 1', []);
				const uri = blob?.data ? antigravityWorkspace(blob.data) : undefined;
				const summary = summaries.get(id);
				await add('antigravity', id, summary?.title?.trim() || titleFromPrompt(first.turns[0].prompt), uri ? URI.parse(uri).fsPath : undefined, {
					file: stat.file, createdAt: first.turns[0].at || stat.birthtime, updatedAt: stat.mtime, ...(summary?.pinned ? { state: { pinned: true } } : {}),
					load: async () => {
						const { voltRun: _voltRun, ...transcript } = antigravityTranscript(await steps(''));
						return { ...transcript, providerId: 'antigravity' };
					},
				});
			});
		}
	}

	private async readGemini(add: AddSession, seen: readonly string[]): Promise<void> {
		const root = join(this.home, '.gemini', 'tmp');
		const projects = new Map<string, string[]>();
		for (const project of await children(root)) {
			const files = (await children(join(root, project, 'chats'))).filter(name => /^session-.*\.jsonl?$/.test(name)).map(name => join(root, project, 'chats', name));
			if (files.length) {
				projects.set(project, files);
			}
		}
		if (!projects.size) {
			return;
		}
		// The folders other apps know, those above them and those beside them.
		const near = new Set([...seen, ...await this.knownFolders()]);
		for (const folder of [...near]) {
			for (let dir = dirname(folder); within(dir, this.home) && !near.has(dir); dir = dirname(dir)) {
				near.add(dir);
			}
		}
		for (const parent of new Set([...near].map(dirname))) {
			if (within(parent, this.home)) {
				(await children(parent)).forEach(name => near.add(join(parent, name)));
			}
		}
		const hashed = new Map([...near].map(folder => [createHash('sha256').update(folder).digest('hex'), folder]));
		for (const [project, files] of projects) {
			const marked = await fs.readFile(join(root, project, '.project_root'), 'utf8').then(text => text.trim(), () => undefined);
			// A session resumed in a newer version is written on in a `.jsonl` beside the old `.json`.
			const newest = new Map<string, { stat: IFileStat; session: IGeminiSession }>();
			for (const stat of await this.newest(files)) {
				const session = stat.size > MAX_TRANSCRIPT_BYTES ? undefined : geminiSession(await fs.readFile(stat.file, 'utf8'));
				if (session && !newest.has(session.id)) {
					newest.set(session.id, { stat, session });
				}
			}
			for (const { stat, session } of newest.values()) {
				const prompt = session.transcript.turns[0]?.prompt;
				if (!prompt || session.subagent || isVoltRun(prompt)) {
					continue;
				}
				const folder = marked || hashed.get(session.projectHash ?? project) || hashed.get(project) || session.folder;
				await add('gemini', session.id, session.title || titleFromPrompt(prompt), folder, {
					file: stat.file, createdAt: session.createdAt ?? stat.birthtime, updatedAt: session.updatedAt ?? stat.mtime,
					load: async () => {
						const transcript = geminiSession(await fs.readFile(stat.file, 'utf8'))?.transcript;
						return transcript && { ...transcript, providerId: 'antigravity' };
					},
				});
			}
		}
	}

	private async query<T>(file: string, sql: string, params: readonly unknown[]): Promise<T[]> {
		await fs.access(file);
		const sqlite3 = (await import('@vscode/sqlite3')).default;
		return new Promise<T[]>((resolve, reject) => {
			const db: Database = new sqlite3.Database(file, sqlite3.OPEN_READONLY, openError => {
				if (openError) {
					reject(openError);
					return;
				}
				db.all(sql, params, (error: Error | null, rows: T[]) => db.close(() => error ? reject(error) : resolve(rows)));
			});
		});
	}
}

type AddSession = (source: VoltAgentSessionSource, id: string, title: string | undefined, cwd: string | undefined, origin: ISessionOrigin) => Promise<void>;
