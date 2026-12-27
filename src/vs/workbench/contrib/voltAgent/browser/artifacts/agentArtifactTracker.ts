/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, raceTimeout, timeout } from '../../../../../base/common/async.js';
import { encodeBase64 } from '../../../../../base/common/buffer.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { basename, dirname, isAbsolute, join, normalize, relative } from '../../../../../base/common/path.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { artifactPathsIn, describeChange, IArtifactCandidate, isArtifactFile, isPageFile, isTextArtifact, IVoltArtifactCapture, IVoltArtifactMade, IVoltArtifactStore, selectArtifacts } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IVoltGitService } from '../../../../../platform/voltGit/common/voltGit.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IVoltEvent, IVoltEventEnvelope } from '../../../../services/voltRuntime/common/events.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { readableModelLabel } from '../../../../services/voltRuntime/common/models/modelMeta.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentCheckpointService, IAgentSnapshotChange } from '../review/agentCheckpointService.js';
import { madeFromTool, mergeMade } from '../../common/artifactMade.js';

export const VOLT_ARTIFACTS_ENABLED_SETTING = 'volt.artifacts.enabled';

/** What a turn says is kept up to this long: enough to find file names in, whatever a tool prints. */
const MAX_TEXT = 1_000_000;
/** Tool kinds that never write files. */
const READ_ONLY_KINDS = new Set(['read', 'search', 'think', 'fetch', 'browser']);
/** Copies of files about to change that one turn keeps until it ends. */
const MAX_HELD = 20;
/** Files still being closed when the run reports its end. */
const SETTLE_MS = 250;
/** How long to wait for the turn's last snapshot, for what a file held before it. */
const SNAPSHOT_WAIT_MS = 6_000;
/** Temporary folders hold an agent's scratch: only what the reply hands over counts. */
const TEMP_FOLDER = /^(?:\/private)?\/(?:tmp|var\/folders|var\/tmp)\/|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i;

interface ITurn {
	readonly sessionId: string;
	readonly runId: string;
	readonly root: string | undefined;
	readonly startedAt: number;
	/** Tool inputs and the reply, whole. */
	said: string;
	/** The reply alone. */
	reply: string;
	/** What tools printed. */
	printed: string;
	/** By path: the text a file held before the first edit that reported it. */
	readonly before: Map<string, string>;
	/** By path: a copy kept before a tool that names the file ran. */
	readonly held: Map<string, Promise<string | undefined>>;
	/** The model the turn runs on. */
	readonly by?: string;
	/** By path: what Volt's own tools did to it. */
	readonly made: Map<string, IVoltArtifactMade>;
	/** The files a tool reported it wrote: what the reply's Files Changed card lists. */
	readonly reported: Set<string>;
	/** What Volt's own tools say they wrote, a file or the folder of a site. */
	readonly wrote: string[];
}

/**
 * Finds what each turn of an agent produced and stores a version of it. Nothing registers files:
 * a turn's end looks at what changed on disk while it ran, whoever wrote it (an edit tool, a
 * script, a renderer the agent started, a subagent), plus the files outside the project the turn
 * names, and {@link selectArtifacts} keeps the agent's own work.
 *
 * One turn makes one version of a file, its last state, as a commit does: the edits on the way
 * there are in the transcript. It runs beside the agents (the agent server, or the window that
 * hosts them) and only ever reads the project.
 */
export class AgentArtifactTracker extends Disposable {

	private readonly turns = new Map<string, ITurn>();
	private readonly captures = new Limiter<void>(4);
	private readonly finishing = new Set<Promise<void>>();

	constructor(
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltArtifactStore private readonly store: IVoltArtifactStore,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentCheckpointService private readonly checkpoints: IAgentCheckpointService,
		@IVoltGitService private readonly git: IVoltGitService,
		@IPathService private readonly pathService: IPathService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(runtime.onDidEmit(envelope => this.onEvent(envelope)));
	}

	/** Resolves once every ended turn has been looked at. */
	async whenIdle(): Promise<void> {
		while (this.finishing.size) {
			await Promise.all(this.finishing);
		}
	}

	private onEvent(envelope: IVoltEventEnvelope): void {
		const event = envelope.event;
		if (event.type === 'run.start') {
			this.begin(envelope.sessionId, event.runId, event.providerRef);
			return;
		}
		const turn = this.turns.get(envelope.sessionId);
		if (!turn) {
			return;
		}
		if (event.type === 'run.end') {
			if (turn.runId === event.runId) {
				this.turns.delete(envelope.sessionId);
				const finished = this.finish(turn)
					.catch(err => this.logService.warn('[volt artifacts] could not look at what a turn produced', err))
					.finally(() => this.finishing.delete(finished));
				this.finishing.add(finished);
			}
			return;
		}
		this.listen(turn, event);
	}

	private begin(sessionId: string, runId: string, providerRef?: string): void {
		if (this.configurationService.getValue<boolean>(VOLT_ARTIFACTS_ENABLED_SETTING) === false) {
			return;
		}
		// A run that never reported its end: what it made is still there, and the new one's scan starts where it did.
		const unfinished = this.turns.get(sessionId);
		const root = this.runtime.workingFolder(sessionId) ?? this.localPath(sessionId);
		this.turns.set(sessionId, {
			sessionId, runId, root,
			startedAt: unfinished?.startedAt ?? Date.now(),
			said: unfinished?.said ?? '', reply: unfinished?.reply ?? '', printed: unfinished?.printed ?? '',
			before: unfinished?.before ?? new Map(), held: unfinished?.held ?? new Map(),
			by: readableModelLabel(providerRef?.split(':').slice(providerRef.startsWith('agent:') ? 2 : 1).join(':') || undefined), made: unfinished?.made ?? new Map(),
			reported: unfinished?.reported ?? new Set(), wrote: unfinished?.wrote ?? [],
		});
		if (root) {
			// The user's own edits since the last turn, before this one writes over them.
			this.store.reconcile(root).catch(err => this.logService.warn('[volt artifacts] could not check the project for edits', err));
		}
	}

	private localPath(sessionId: string): string | undefined {
		const root = this.sessionContext.rootFor(sessionId);
		// A browser window names this computer's folders by the server it reached them through.
		return root && (root.scheme === 'file' || (root.scheme === 'vscode-remote' && !root.authority.includes('+'))) ? root.fsPath : undefined;
	}

	private listen(turn: ITurn, event: IVoltEvent): void {
		switch (event.type) {
			case 'text.delta':
				turn.said = add(turn.said, event.delta, '');
				turn.reply = add(turn.reply, event.delta, '');
				break;
			case 'tool.input.delta':
				turn.said = add(turn.said, event.delta, '');
				break;
			case 'tool.start':
			case 'tool.update': {
				const words = [event.title, event.type === 'tool.start' ? event.input : undefined, ...(event.locations ?? []).map(location => location.path), ...(event.diffs ?? []).map(diff => diff.path)].filter(Boolean).join('\n');
				if (words && !(event.kind && READ_ONLY_KINDS.has(event.kind))) {
					turn.said = add(turn.said, words, '\n');
					this.holdNamed(turn, words, event.type === 'tool.start' ? event.cwd : undefined);
				}
				break;
			}
			case 'tool.end':
				turn.said = add(turn.said, (event.diffs ?? []).map(diff => diff.path).join('\n'), '\n');
				turn.printed = add(turn.printed, event.output ?? (typeof event.result === 'string' ? event.result : undefined), '\n');
				break;
			case 'host.tool': {
				const done = madeFromTool(event.name, event.args, event.text);
				if (done) {
					const path = normalize(done.path);
					turn.made.set(path, mergeMade(turn.made.get(path), done.made));
				}
				turn.wrote.push(...(event.text ?? '').split('\n').filter(line => /^(?:Wrote|Exported|Saved) /.test(line)));
				turn.said = add(turn.said, safeJson(event.args), '\n');
				turn.printed = add(turn.printed, event.text, '\n');
				break;
			}
			case 'file.change': {
				const path = event.uri.fsPath;
				if (isArtifactFile(path) || isPageFile(path)) {
					turn.reported.add(normalize(path));
					turn.said = add(turn.said, path, '\n');
					if (event.before && !turn.before.has(path)) {
						turn.before.set(path, event.before);
					}
				}
				break;
			}
			case 'subagent.event':
				// The harness's own subagents work inside this run.
				if (event.event.type !== 'text.delta') {
					this.listen(turn, event.event);
				}
				break;
		}
	}

	/** Keeps a copy of the artifact files a tool is about to be run on, when no version has them yet. */
	private holdNamed(turn: ITurn, words: string, cwd: string | undefined): void {
		const folder = cwd ?? turn.root;
		for (const match of words.matchAll(/[^\s"'`()<>|;,=]+\.[A-Za-z0-9]{2,8}\b/g)) {
			if (turn.held.size >= MAX_HELD) {
				return;
			}
			const name = match[0];
			if (!isArtifactFile(name) || /[*?${}]|^\w+:\/\//.test(name) || (!isAbsolute(name) && !folder)) {
				continue;
			}
			const path = normalize(isAbsolute(name) ? name : join(folder!, name));
			if (!turn.held.has(path)) {
				turn.held.set(path, this.store.hold(path).catch(() => undefined));
			}
		}
	}

	private async finish(turn: ITurn): Promise<void> {
		const held = new Map<string, string>();
		try {
			await timeout(SETTLE_MS);
			for (const [path, copy] of turn.held) {
				const kept = await copy;
				if (kept) {
					held.set(path, kept);
				}
			}
			const known = new Set((await this.store.list()).map(artifact => artifact.originalPath));
			const chosen = await this.changedFiles(turn, known);
			if (!chosen.length) {
				return;
			}
			const [{ messageId, prompt }, snapshot] = await Promise.all([
				this.lastRequest(turn.sessionId),
				this.snapshotChanges(turn, chosen),
			]);
			const changeDescription = describeChange(prompt);
			await Promise.all(chosen.map(file => this.captures.queue(async () => {
				try {
					const made = this.madeOf(turn, file.path);
					await this.store.capture({
						path: file.path,
						rootPath: file.relativePath === undefined ? undefined : turn.root,
						origin: 'agent',
						sessionId: turn.sessionId,
						messageId,
						changeDescription,
						...(made ? { made } : {}),
						before: known.has(file.path) ? undefined : await this.contentBefore(file, turn, held, snapshot),
					});
				} catch (err) {
					this.logService.warn(`[volt artifacts] could not store a version of ${file.path}`, err);
				}
			})));
		} finally {
			if (held.size) {
				await this.store.release([...held.values()]).catch(() => undefined);
			}
		}
	}

	/** What is known of how `path` was made: always by whom, and more when one of Volt's tools wrote it. */
	private madeOf(turn: ITurn, path: string): IVoltArtifactMade | undefined {
		// macOS names one temporary file two ways.
		const made = turn.made.get(path) ?? turn.made.get(path.replace(/^\/private(?=\/)/, ''));
		return made || turn.by ? { facts: [], ...made, ...(turn.by ? { by: turn.by } : {}) } : undefined;
	}

	private async changedFiles(turn: ITurn, known: ReadonlySet<string>): Promise<IArtifactCandidate[]> {
		const home = this.pathService.resolvedUserHome?.fsPath;
		const named = new Set([...artifactPathsIn(turn.said, home), ...turn.before.keys()].map(path => normalize(path)));
		// A page written along the way is the project's code; one a tool of Volt's made or the reply names is handed over.
		const handedOver = (page: string) => known.has(page) || turn.reply.includes(basename(page))
			|| turn.wrote.some(line => line.includes(` ${page}`) || line.includes(` ${dirname(page)}:`));
		const inProject = (path: string) => !!turn.root && relativeTo(turn.root, path) !== undefined;
		const [inside, reported, outside] = await Promise.all([
			turn.root ? this.store.changedUnder(turn.root, turn.startedAt) : [],
			// Also in folders the scan leaves out: a deck rendered to `.build/decks` is the agent's work all the same.
			this.store.changedAmong([...turn.reported].filter(path => isPageFile(path)
				? handedOver(path) && (inProject(path) || !TEMP_FOLDER.test(path) || known.has(path))
				: inProject(path)), turn.startedAt),
			this.store.changedAmong([...named].filter(path => !turn.root || relativeTo(turn.root, path) === undefined)
				.filter(path => !TEMP_FOLDER.test(path) || known.has(path) || known.has(`/private${path}`) || turn.reply.includes(path.slice(path.lastIndexOf('/') + 1))), turn.startedAt),
		]);
		const candidates = new Map<string, IArtifactCandidate>();
		const candidate = (path: string): IArtifactCandidate => {
			const relativePath = turn.root ? relativeTo(turn.root, path) : undefined;
			return relativePath === undefined ? { path } : { path, relativePath };
		};
		for (const path of [...inside, ...outside]) {
			candidates.set(path, candidate(path));
		}
		// A tool said it wrote these in this chat: nothing to guess about whose they are.
		const sure = new Set(reported);
		const others = [...this.turns.values()].filter(other => other.sessionId !== turn.sessionId && other.root === turn.root);
		return [...reported.map(candidate), ...selectArtifacts([...candidates.values()], turn).filter(({ path }) => {
			if (sure.has(path)) {
				return false;
			}
			// Several chats in one project: a file only another running one speaks of is that one's.
			const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
			return turn.said.includes(name) || !others.some(other => other.said.includes(name));
		})];
	}

	private async lastRequest(sessionId: string): Promise<{ messageId?: string; prompt?: string }> {
		const transcript = await this.history.readTranscript(sessionId).catch(() => undefined);
		const user = transcript?.turns.at(-1)?.user;
		return { messageId: user?.turn, prompt: user?.text };
	}

	/** What the turn's checkpoint says changed, for the content of files that were there before it. */
	private async snapshotChanges(turn: ITurn, files: readonly IArtifactCandidate[]): Promise<ReadonlyMap<string, IAgentSnapshotChange>> {
		if (!files.some(file => file.relativePath !== undefined)) {
			return new Map();
		}
		const last = await this.finishedCheckpoint(turn.sessionId);
		if (!last) {
			return new Map();
		}
		const changes = await this.checkpoints.getChanges(turn.sessionId, 'lastTurn').catch(() => []);
		// The last turn that changed anything may be an earlier one.
		return new Map(changes.filter(change => change.turnId === last).map(change => [normalize(change.uri.fsPath), change]));
	}

	/** The turn id of the chat's last checkpoint, once its final snapshot is in. */
	private async finishedCheckpoint(sessionId: string): Promise<string | undefined> {
		const last = () => this.checkpoints.getCheckpoints(sessionId).at(-1);
		if (last()?.running) {
			const store = new DisposableStore();
			try {
				await raceTimeout(new Promise<void>(resolve => store.add(this.checkpoints.onDidChange(id => {
					if (id === sessionId && !last()?.running) {
						resolve();
					}
				}))), SNAPSHOT_WAIT_MS);
			} finally {
				store.dispose();
			}
		}
		const checkpoint = last();
		return checkpoint?.running ? undefined : checkpoint?.turnId;
	}

	private async contentBefore(file: IArtifactCandidate, turn: ITurn, held: ReadonlyMap<string, string>, snapshot: ReadonlyMap<string, IAgentSnapshotChange>): Promise<IVoltArtifactCapture['before']> {
		const change = snapshot.get(file.path);
		if (change?.oldBlob && change.kind === 'modified') {
			const bytes = await this.git.readBlob({ repoRoot: change.repoRoot, sha: change.oldBlob, path: change.path }).catch(() => undefined);
			if (bytes?.byteLength) {
				return { base64: encodeBase64(bytes) };
			}
		}
		if (change?.kind === 'added') {
			return undefined;
		}
		const copy = held.get(file.path);
		if (copy) {
			return { path: copy };
		}
		const text = turn.before.get(file.path);
		return text && isTextArtifact(file.path) ? { text } : undefined;
	}
}

function add(text: string, more: string | undefined, separator: string): string {
	return !more || text.length > MAX_TEXT ? text : text + separator + more.slice(0, MAX_TEXT);
}

function safeJson(value: unknown): string | undefined {
	try {
		return JSON.stringify(value);
	} catch {
		return undefined;
	}
}

/** `path` relative to `root`, or undefined when it is not inside. */
function relativeTo(root: string, path: string): string | undefined {
	const inside = relative(root, path);
	return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside : undefined;
}
