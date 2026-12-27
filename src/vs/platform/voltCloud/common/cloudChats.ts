/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Bringing a machine's chats home: which chats to ask for, the command that packs them on the
// machine, the check of what came back, and the merge into this computer's chat index. Pure, so
// it is tested without a machine. The layout is the chat history's own (agentHistoryService):
//   agentSessions/index.json, sessions/<id>.jsonl (+ .draft.json, .partial.json), attachments/<hash>.<ext>

/** Where the machine's Volt server keeps its chat history (its --user-data-dir is ~/.config/volt-server). */
export const CLOUD_CHAT_HISTORY_DIR = '.config/volt-server/User/agentSessions';

/** Printed between the list of log files and the index by {@link chatListScript}. */
export const CLOUD_CHAT_INDEX_MARKER = '---volt-chat-index---';

const SESSION_EXTENSIONS = ['jsonl', 'draft.json', 'partial.json'] as const;
const ATTACHMENT_NAME = /^[a-f0-9]{8,64}\.[a-z0-9]{1,8}$/i;
const MAX_CHATS = 500;

/** One chat's entry in a history index; only the fields used here are named. */
export interface ICloudChatMeta {
	readonly id: string;
	readonly title: string;
	readonly updatedAt: number;
	readonly status: string;
	readonly parentId?: string;
	readonly workspaceFolder?: string;
	/** Set on a chat brought home from a machine: which one. */
	readonly machine?: { readonly id: string; readonly label: string };
	readonly [key: string]: unknown;
}

export interface ICloudChatIndex {
	readonly version: number;
	readonly sessions: readonly ICloudChatMeta[];
}

/**
 * An id that is safe as a file name and as a shell word: what the contract allows
 * (`[\w.:-]{1,128}`), less what the history cannot store as a file (":" and a leading dot).
 */
export function isCloudChatId(id: unknown): id is string {
	return typeof id === 'string' && /^[\w.:-]{1,128}$/.test(id) && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(id);
}

function isChatMeta(value: unknown): value is ICloudChatMeta {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const meta = value as Record<string, unknown>;
	return typeof meta.id === 'string' && typeof meta.title === 'string' && typeof meta.updatedAt === 'number' && typeof meta.status === 'string';
}

/** A history index as text; undefined when it is not one. Entries that are not chats are dropped. */
export function parseChatIndex(text: string): ICloudChatIndex | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return undefined;
	}
	const value = raw as { version?: unknown; sessions?: unknown } | null;
	if (!value || typeof value !== 'object' || typeof value.version !== 'number' || !Array.isArray(value.sessions)) {
		return undefined;
	}
	const seen = new Set<string>();
	const sessions: ICloudChatMeta[] = [];
	for (const item of value.sessions) {
		if (isChatMeta(item) && !seen.has(item.id)) {
			seen.add(item.id);
			sessions.push(item);
		}
	}
	return { version: value.version, sessions };
}

/** Lists the machine's chat logs, then prints its index: one call says what is there. */
export function chatListScript(): string {
	return `cd "$HOME"/${CLOUD_CHAT_HISTORY_DIR} 2>/dev/null || exit 0; ls -1 sessions 2>/dev/null; echo ${CLOUD_CHAT_INDEX_MARKER}; cat index.json 2>/dev/null; true`;
}

/** What {@link chatListScript} printed: the ids that have a log, and the index when it was readable. */
export function parseChatList(output: string): { readonly logged: readonly string[]; readonly index: ICloudChatIndex | undefined } {
	const at = output.indexOf(CLOUD_CHAT_INDEX_MARKER);
	const files = (at < 0 ? output : output.slice(0, at)).split('\n').map(line => line.trim());
	const logged = files.filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -'.jsonl'.length)).filter(isCloudChatId);
	return { logged: [...new Set(logged)], index: at < 0 ? undefined : parseChatIndex(output.slice(at + CLOUD_CHAT_INDEX_MARKER.length)) };
}

export interface ICloudChatPlan {
	/** The chats to copy: the ones asked for and the side chats and subagent chats under them. */
	readonly ids: readonly string[];
	readonly failed: readonly { readonly id: string; readonly error: string }[];
}

/**
 * Which chats to copy. `wanted` undefined: every chat that has a log. A chat asked for comes with
 * the chats opened under it (`parentId`), so a thread arrives whole.
 */
export function planChatFetch(logged: readonly string[], index: ICloudChatIndex | undefined, wanted?: readonly string[]): ICloudChatPlan {
	const onMachine = new Set(logged);
	const failed: { id: string; error: string }[] = [];
	const ids = new Set<string>();
	if (!wanted) {
		for (const id of logged) {
			ids.add(id);
		}
	} else {
		for (const id of new Set(wanted)) {
			if (!isCloudChatId(id)) {
				failed.push({ id: String(id).slice(0, 128), error: 'This is not a chat id.' });
			} else if (!onMachine.has(id)) {
				failed.push({ id, error: 'The machine has no saved messages for this chat.' });
			} else {
				ids.add(id);
			}
		}
		// Children of what is taken, and theirs.
		const children = new Map<string, string[]>();
		for (const meta of index?.sessions ?? []) {
			if (typeof meta.parentId === 'string' && onMachine.has(meta.id)) {
				children.set(meta.parentId, [...children.get(meta.parentId) ?? [], meta.id]);
			}
		}
		const queue = [...ids];
		for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
			for (const child of children.get(id) ?? []) {
				if (!ids.has(child)) {
					ids.add(child);
					queue.push(child);
				}
			}
		}
	}
	const all = [...ids];
	for (const id of all.slice(MAX_CHATS)) {
		failed.push({ id, error: `Only ${MAX_CHATS} chats are copied at once.` });
	}
	return { ids: all.slice(0, MAX_CHATS), failed };
}

/**
 * The command that packs chats on the machine: each chat's log, draft and streaming reply, and the
 * attachments those logs name. Nothing else of the server's data is read, so no sign-in or
 * credential file can be in it. Every id is checked and single-quoted.
 */
export function chatTarScript(ids: readonly string[]): string {
	if (!ids.length || !ids.every(isCloudChatId)) {
		throw new Error('The chats to copy are not named by valid ids.');
	}
	const words = ids.map(id => `'${id}'`).join(' ');
	return `cd "$HOME"/${CLOUD_CHAT_HISTORY_DIR} || exit 3; { `
		+ `for id in ${words}; do for ext in ${SESSION_EXTENSIONS.join(' ')}; do [ -f "sessions/$id.$ext" ] && [ ! -L "sessions/$id.$ext" ] && echo "sessions/$id.$ext"; done; done; `
		+ `for id in ${words}; do cat "sessions/$id.jsonl" 2>/dev/null; done | grep -oE 'volt-attachment:[a-fA-F0-9]{8,64}\\.[a-zA-Z0-9]{1,8}' | sort -u | sed 's|^volt-attachment:|attachments/|' `
		+ `| while read -r f; do [ -f "$f" ] && [ ! -L "$f" ] && echo "$f"; done; `
		+ `} | tar -czf - --no-recursion -T -`;
}

export interface ICloudChatTarEntry {
	/** The first character of a `tar -tv` line: "-" is a regular file. */
	readonly type: string;
	readonly path: string;
}

/**
 * An archive's entries from its two listings: `tar -t` gives each name exactly, `tar -tv` gives
 * each kind as the first character of its line. They must list the same number of entries.
 */
export function parseTarListing(names: string, verbose: string): ICloudChatTarEntry[] {
	const paths = names.split('\n').filter(line => line.length > 0);
	const kinds = verbose.split('\n').filter(line => line.length > 0);
	if (paths.length !== kinds.length) {
		throw new Error('The copy from the machine was refused: its list of files could not be read.');
	}
	return paths.map((path, i) => ({ path, type: / (->|link to) /.test(kinds[i]) ? 'l' : kinds[i][0] }));
}

export interface ICloudChatTarCheck {
	/** Relative paths to take, per chat. */
	readonly sessions: ReadonlyMap<string, readonly string[]>;
	readonly attachments: readonly string[];
}

/**
 * Checks an archive's entries before anything is unpacked. Only regular files named exactly like a
 * chat that was asked for, or like an attachment, are accepted; an absolute path, a "..", a link,
 * a folder or any other name refuses the whole archive (it did not come from {@link chatTarScript}).
 */
export function checkChatTarEntries(entries: readonly ICloudChatTarEntry[], ids: readonly string[]): ICloudChatTarCheck {
	const allowed = new Set(ids);
	const sessions = new Map<string, string[]>();
	const attachments = new Set<string>();
	for (const entry of entries) {
		const path = entry.path;
		const refuse = (why: string) => new Error(`The copy from the machine was refused: ${why} (${JSON.stringify(path.slice(0, 120))}).`);
		if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) {
			throw refuse('it has an absolute path');
		}
		const parts = path.split('/');
		if (parts.includes('..') || parts.includes('.') || parts.includes('')) {
			throw refuse('it has a path that leaves the chat folder');
		}
		if (entry.type !== '-') {
			throw refuse('it has something that is not a plain file');
		}
		if (parts.length !== 2) {
			throw refuse('it has a file that is not chat history');
		}
		const [folder, name] = parts;
		if (folder === 'attachments' && ATTACHMENT_NAME.test(name)) {
			attachments.add(path);
			continue;
		}
		const ext = folder === 'sessions' ? SESSION_EXTENSIONS.find(candidate => name.endsWith(`.${candidate}`) && isCloudChatId(name.slice(0, -candidate.length - 1))) : undefined;
		const id = ext ? name.slice(0, -ext.length - 1) : undefined;
		if (!id) {
			throw refuse('it has a file that is not chat history');
		}
		if (!allowed.has(id)) {
			throw refuse('it has a chat that was not asked for');
		}
		const files = sessions.get(id) ?? [];
		if (files.includes(path)) {
			throw refuse('it has the same file twice');
		}
		sessions.set(id, [...files, path]);
	}
	return { sessions, attachments: [...attachments] };
}

export interface ICloudChatMergeResult {
	/** The index to write; undefined when nothing changed. */
	readonly index: ICloudChatIndex | undefined;
	/** Chats whose entries were added or replaced. */
	readonly merged: readonly string[];
	/** Chats this computer already has that did not come from this machine: left alone. */
	readonly clashes: readonly string[];
}

/** True when a chat here with this id may be replaced by the machine's copy. */
export function mayReplaceLocalChat(local: ICloudChatMeta | undefined, machineId: string): boolean {
	return !local || local.machine?.id === machineId;
}

/**
 * Adds the machine's entries for `ids` to this computer's index, the way the history service
 * merges on write: every other entry is kept as it is. Each added entry is marked with the machine
 * it came from, and a run in flight there is "interrupted" here (nothing is running it now). The
 * workspace fields are kept as the machine had them (/home/volt/work): the log header says the
 * same, and the `machine` mark is what tells the UI that folder is not on this computer.
 */
export function mergeFetchedChats(local: ICloudChatIndex | undefined, remote: ICloudChatIndex | undefined, ids: readonly string[], origin: { readonly id: string; readonly label: string }, fallbackVersion: number = 1): ICloudChatMergeResult {
	const merged = new Map<string, ICloudChatMeta>((local?.sessions ?? []).map(meta => [meta.id, meta]));
	const theirs = new Map<string, ICloudChatMeta>((remote?.sessions ?? []).map(meta => [meta.id, meta]));
	const taken: string[] = [];
	const clashes: string[] = [];
	for (const id of ids) {
		const mine = merged.get(id);
		if (!mayReplaceLocalChat(mine, origin.id)) {
			clashes.push(id);
			continue;
		}
		const meta = theirs.get(id);
		if (!meta) {
			// Not in the machine's index (written on a delay): the history rebuilds it from the log.
			continue;
		}
		merged.set(id, {
			...meta,
			status: meta.status === 'running' ? 'interrupted' : meta.status,
			// Where it sits in this computer's lists is decided here, not on the machine.
			pinned: mine?.pinned,
			archived: mine?.archived,
			machine: { id: origin.id, label: origin.label },
		});
		taken.push(id);
	}
	if (!taken.length) {
		return { index: undefined, merged: [], clashes };
	}
	// In the order they were in: the history service sorts when it next writes.
	return { index: { version: local?.version ?? remote?.version ?? fallbackVersion, sessions: [...merged.values()] }, merged: taken, clashes };
}
