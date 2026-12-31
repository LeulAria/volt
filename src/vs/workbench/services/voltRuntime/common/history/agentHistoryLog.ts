/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fuzzyScore } from '../../../../../base/common/filters.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { basename } from '../../../../../base/common/resources.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import {
	AGENT_HISTORY_FORMAT_VERSION,
	AgentHistoryEntry,
	AgentHistoryRecord,
	AgentSessionStatus,
	IAgentAssistantEntry,
	IAgentHistoryIndex,
	IAgentHistoryListOptions,
	IAgentForkOrigin,
	IAgentImportOrigin,
	IAgentSessionHeader,
	IAgentSessionMeta,
	IAgentSessionSearchOptions,
	IAgentSessionTranscript,
	IAgentSessionTurn,
	IAgentSessionWorkspace,
	IAgentUserEntry,
} from './agentHistory.js';

const NEWLINE = 0x0a;
const BYTE_ORDER_MARK = 0xfeff;
const MAX_TITLE_LENGTH = 56;
const MAX_PREVIEW_LENGTH = 200;
/** Two lines of a sidebar row. */
const MAX_SUMMARY_LENGTH = 220;
const MAX_PROMPT_LINE_LENGTH = 200;

//#region Encoding

export function encodeRecord(record: AgentHistoryRecord): string {
	return JSON.stringify(record) + '\n';
}

export function encodeRecords(records: readonly AgentHistoryRecord[]): string {
	let out = '';
	for (const record of records) {
		out += encodeRecord(record);
	}
	return out;
}

export interface IDecodedLog {
	readonly header: IAgentSessionHeader | undefined;
	readonly entries: AgentHistoryEntry[];
	/** Byte length of the valid, newline-terminated prefix. Appends continue here. */
	readonly validBytes: number;
	/** True when trailing bytes were discarded (torn write) or a line failed to parse. */
	readonly damaged: boolean;
	/** Number of records read (including the header). */
	readonly recordCount: number;
}

/**
 * Decode a JSONL log. Complete lines that fail to parse are skipped; an
 * unterminated trailing line is treated as a torn write and discarded. The
 * returned `validBytes` marks where the next append must start so the torn
 * tail is overwritten rather than kept.
 */
export function decodeLog(bytes: Uint8Array): IDecodedLog {
	const entries: AgentHistoryEntry[] = [];
	let header: IAgentSessionHeader | undefined;
	// Bytes after the last newline are a torn write.
	const validBytes = bytes.lastIndexOf(NEWLINE) + 1;
	let damaged = validBytes < bytes.length;
	let recordCount = 0;
	if (validBytes > 0) {
		// Decoded once and cut at '\n' (a newline byte is never part of a longer UTF-8 sequence):
		// a byte loop with one TextDecoder.decode per line was half the agent server's allocations.
		// ignoreBOM keeps a BOM in the text; one at the start of a line is dropped below, as a
		// decode per line did.
		const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(validBytes === bytes.length ? bytes : bytes.subarray(0, validBytes));
		let lineStart = 0;
		for (let lineEnd = text.indexOf('\n'); lineEnd >= 0; lineEnd = text.indexOf('\n', lineStart)) {
			if (lineEnd > lineStart) {
				const record = parseRecord(text.substring(text.charCodeAt(lineStart) === BYTE_ORDER_MARK ? lineStart + 1 : lineStart, lineEnd));
				if (record) {
					recordCount++;
					if (record.type === 'header') {
						header ??= record;
					} else if (header) {
						entries.push(record);
					}
				} else {
					// Later valid lines are still read, and the broken line stays inside the
					// retained prefix; compaction removes it.
					damaged = true;
				}
			}
			lineStart = lineEnd + 1;
		}
	}
	return { header, entries, validBytes, damaged, recordCount };
}

function parseRecord(line: string): AgentHistoryRecord | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is AgentHistoryRecord {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const record = value as Record<string, unknown>;
	switch (record.type) {
		case 'header':
			return typeof record.id === 'string' && typeof record.createdAt === 'number' && typeof record.version === 'number' && !!record.workspace && typeof record.workspace === 'object';
		case 'user':
			return typeof record.turn === 'string' && typeof record.at === 'number' && typeof record.text === 'string';
		case 'agent':
			return typeof record.turn === 'string' && typeof record.at === 'number' && typeof record.final === 'boolean' && typeof record.text === 'string';
		case 'truncate':
			return typeof record.from === 'string' && typeof record.at === 'number';
		case 'meta':
			return typeof record.at === 'number';
		default:
			return false;
	}
}

//#endregion

//#region Folding

export function foldTranscript(header: IAgentSessionHeader, entries: readonly AgentHistoryEntry[]): IAgentSessionTranscript {
	const order: string[] = [];
	const turns = new Map<string, { user: IAgentUserEntry; assistant?: IAgentAssistantEntry }>();
	let title: string | undefined;
	let agentTitle: string | undefined;
	let mode: string | undefined;
	let model: string | undefined;
	let worktreePath: string | undefined;
	let worktreeBranch: string | undefined;
	let forkOf: IAgentForkOrigin | undefined;
	let importedFrom: IAgentImportOrigin | undefined;
	for (const entry of entries) {
		switch (entry.type) {
			case 'user': {
				if (!turns.has(entry.turn)) {
					order.push(entry.turn);
				}
				turns.set(entry.turn, { user: entry, assistant: turns.get(entry.turn)?.assistant });
				break;
			}
			case 'agent': {
				const turn = turns.get(entry.turn);
				if (turn) {
					turn.assistant = entry;
				}
				break;
			}
			case 'truncate': {
				const index = order.indexOf(entry.from);
				if (index >= 0) {
					for (const id of order.splice(index)) {
						turns.delete(id);
					}
				}
				break;
			}
			case 'meta':
				if (entry.title !== undefined) {
					title = entry.title || undefined;
				}
				if (entry.agentTitle && !isMarkupOnlyTitle(entry.agentTitle) && !isVoltNoteTitle(entry.agentTitle)) {
					agentTitle = entry.agentTitle;
				}
				if (entry.mode !== undefined) {
					mode = entry.mode;
				}
				if (entry.model !== undefined) {
					model = entry.model;
				}
				// An empty path is a move back to the project's own checkout: it clears the binding.
				if (entry.worktreePath !== undefined) {
					worktreePath = entry.worktreePath;
					worktreeBranch = entry.worktreePath ? worktreeBranch : '';
				}
				if (entry.worktreeBranch) {
					worktreeBranch = entry.worktreeBranch;
				}
				if (entry.forkOf) {
					forkOf = entry.forkOf;
				}
				if (entry.importedFrom) {
					importedFrom = entry.importedFrom;
				}
				break;
		}
	}
	const folded: IAgentSessionTurn[] = [];
	for (const id of order) {
		const turn = turns.get(id);
		if (turn) {
			folded.push({ id, user: turn.user, assistant: turn.assistant });
		}
	}
	return { header, turns: folded, title, ...(agentTitle ? { agentTitle } : {}), mode, model, worktreePath, worktreeBranch, ...(forkOf ? { forkOf } : {}), ...(importedFrom ? { importedFrom } : {}) };
}

/** Records needed to reproduce a transcript without superseded entries. */
export function compactRecords(transcript: IAgentSessionTranscript): AgentHistoryRecord[] {
	const records: AgentHistoryRecord[] = [transcript.header];
	if (transcript.title !== undefined || transcript.agentTitle || transcript.mode !== undefined || transcript.model !== undefined || transcript.worktreePath !== undefined || transcript.worktreeBranch || transcript.forkOf || transcript.importedFrom) {
		records.push({
			type: 'meta',
			at: transcript.header.createdAt,
			title: transcript.title,
			...(transcript.agentTitle ? { agentTitle: transcript.agentTitle } : {}),
			mode: transcript.mode,
			model: transcript.model,
			...(transcript.worktreePath !== undefined ? { worktreePath: transcript.worktreePath } : {}),
			...(transcript.worktreeBranch ? { worktreeBranch: transcript.worktreeBranch } : {}),
			...(transcript.forkOf ? { forkOf: transcript.forkOf } : {}),
			...(transcript.importedFrom ? { importedFrom: transcript.importedFrom } : {}),
		});
	}
	for (const turn of transcript.turns) {
		records.push(turn.user);
		if (turn.assistant) {
			records.push(turn.assistant);
		}
	}
	return records;
}

/** Whether rewriting the log would reclaim enough to be worth the IO. */
export function shouldCompact(recordCount: number, effectiveCount: number, damaged: boolean): boolean {
	if (damaged) {
		return true;
	}
	const stale = recordCount - effectiveCount;
	return stale >= 8 || (stale >= 3 && stale * 2 >= effectiveCount);
}

//#endregion

//#region Derivation

/** Deterministic session title from the first prompt (first line, mentions stripped). */
export function deriveTitle(text: string): string {
	const firstLine = text
		.replace(/<[^>\n]{1,80}>/g, ' ')
		// Attachment chips: `[Image #1: a.png]`, `[Image #1 "a.png" is saved at: /path]`.
		.replace(/\[(?:Image|Video|File)\b[^\]\n]*\]/g, ' ')
		.split('\n')
		.map(line => line.trim())
		.find(line => line.length > 0) ?? '';
	const cleaned = firstLine.replace(/\s+/g, ' ').replace(/^[#>*\-\s]+/, '').trim();
	if (!cleaned) {
		return '';
	}
	const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	return truncateAtWord(capitalized, MAX_TITLE_LENGTH);
}

/**
 * A title an agent took from the first line of the prompt it got, which is one of Volt's own notes
 * (`[Volt] If this depends on current or external facts…`): codex-acp names a thread that way. It
 * names nothing the user asked, so Volt's own title stays.
 */
export function isVoltNoteTitle(title: string): boolean {
	return /^\s*\[Volt\]/.test(title);
}

/** Only tags, such as `<traced_as_tool_call>` that a title model leaked: it names nothing, so the first-line title stays. */
export function isMarkupOnlyTitle(title: string): boolean {
	return /^(?:<\/?[a-z_][\w:.-]*[^<>]*>\s*)+$/i.test(title.trim());
}

export function truncateAtWord(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const cut = text.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

export function derivePreview(text: string): string {
	const collapsed = text.replace(/\s+/g, ' ').trim();
	return collapsed.length > MAX_PREVIEW_LENGTH ? `${collapsed.slice(0, MAX_PREVIEW_LENGTH - 1)}…` : collapsed;
}

/** A summary cut to what a list row shows. */
export function clampSummary(summary: string): string {
	return truncateAtWord(summary, MAX_SUMMARY_LENGTH);
}

/** A prompt as one readable line: tags and attachment chips out, whitespace collapsed. */
export function derivePromptLine(text: string): string {
	const collapsed = text
		.replace(/<[^>\n]{1,80}>/g, ' ')
		.replace(/\[(?:Image|Video|File)\b[^\]\n]*\]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return truncateAtWord(collapsed, MAX_PROMPT_LINE_LENGTH);
}

/** A prompt as it was typed and is shown, without what Volt added for the model (a launch's notes on related chats). */
function typedText(user: IAgentSessionTurn['user']): string {
	const message = user.message as { text?: unknown } | null | undefined;
	return message && typeof message === 'object' && typeof message.text === 'string' && message.text.trim() ? message.text : user.text;
}

/** The latest prompt the user wrote, as they typed it (the stored message's text), for list rows. */
function lastUserPromptLine(transcript: IAgentSessionTranscript): string | undefined {
	for (let i = transcript.turns.length - 1; i >= 0; i--) {
		const user = transcript.turns[i].user;
		const message = user.message as { origin?: unknown; text?: unknown } | null | undefined;
		if (message && typeof message === 'object' && message.origin !== undefined) {
			continue;
		}
		const typed = message && typeof message === 'object' && typeof message.text === 'string' ? message.text : user.text;
		return derivePromptLine(typed) || undefined;
	}
	return undefined;
}

export function deriveStatus(transcript: IAgentSessionTranscript): AgentSessionStatus {
	const last = transcript.turns.at(-1);
	if (!last) {
		return 'idle';
	}
	if (!last.assistant) {
		return 'interrupted';
	}
	if (!last.assistant.final) {
		return last.assistant.status === 'running' ? 'running' : last.assistant.status;
	}
	return last.assistant.status;
}

/** The index fields that name a chat's project. */
export function workspaceMetaFields(workspace: IAgentSessionWorkspace): Pick<IAgentSessionMeta, 'workspaceId' | 'workspaceLabel' | 'workspaceFolder' | 'workspaceFolders'> {
	return {
		workspaceId: workspace.id,
		workspaceLabel: workspace.label,
		workspaceFolder: workspace.folders[0],
		workspaceFolders: workspace.folders.length > 1 ? workspace.folders : undefined,
	};
}

export function deriveMeta(transcript: IAgentSessionTranscript, previous?: Partial<IAgentSessionMeta>): IAgentSessionMeta {
	const first = transcript.turns[0];
	const last = transcript.turns.at(-1);
	const derived = first ? deriveTitle(first.user.text) : '';
	const custom = transcript.title?.trim();
	const summary = last?.assistant?.summary ? truncateAtWord(last.assistant.summary, MAX_SUMMARY_LENGTH) : undefined;
	const updatedAt = Math.max(
		transcript.header.createdAt,
		last?.assistant?.at ?? 0,
		last?.user.at ?? 0,
		previous?.updatedAt ?? 0,
	);
	return {
		id: transcript.header.id,
		title: custom || transcript.agentTitle?.trim() || derived || previous?.title || '',
		customTitle: !!custom,
		createdAt: transcript.header.createdAt,
		updatedAt,
		...workspaceMetaFields(transcript.header.workspace),
		turnCount: transcript.turns.length,
		preview: first ? derivePreview(typedText(first.user)) : '',
		summary,
		// A prompt still waiting on its first reply is a live run, not an interrupted one.
		status: last && !last.assistant && previous?.status === 'running' ? 'running' : deriveStatus(transcript),
		pinned: previous?.pinned,
		archived: previous?.archived,
		settled: previous?.settled,
		autoSettle: previous?.autoSettle,
		unsettledAt: previous?.unsettledAt,
		snoozed: previous?.snoozed,
		snoozedUntil: previous?.snoozedUntil,
		wokeAt: previous?.wokeAt,
		lastPromptAt: last?.user.at,
		lastUserPromptAt: lastUserPromptAt(transcript),
		lastPrompt: lastUserPromptLine(transcript),
		hasDraft: previous?.hasDraft,
		unread: previous?.unread,
		attention: previous?.attention,
		mode: transcript.mode ?? previous?.mode,
		model: transcript.model ?? previous?.model,
		// '' in the log: the chat moved back to the project's checkout.
		worktreePath: transcript.worktreePath !== undefined ? transcript.worktreePath || undefined : previous?.worktreePath,
		worktreeBranch: transcript.worktreePath === '' ? undefined : transcript.worktreeBranch || previous?.worktreeBranch,
		forkOf: transcript.forkOf ?? previous?.forkOf,
		importedFrom: transcript.importedFrom ?? previous?.importedFrom,
		importNew: previous?.importNew,
		parentId: transcript.header.parentId ?? previous?.parentId,
		subagent: transcript.header.subagent || previous?.subagent || undefined,
		machine: previous?.machine,
	};
}

/**
 * The latest prompt the user wrote. The editor marks the turns Volt starts itself (a subagent
 * report, a delegated brief, pull request news) with an `origin` in the stored message.
 */
function lastUserPromptAt(transcript: IAgentSessionTranscript): number | undefined {
	for (let i = transcript.turns.length - 1; i >= 0; i--) {
		const message = transcript.turns[i].user.message;
		if (!message || typeof message !== 'object' || (message as { origin?: unknown }).origin === undefined) {
			return transcript.turns[i].user.at;
		}
	}
	return undefined;
}

/**
 * Read state and attention follow the conversation. A new prompt starts a run
 * and answers whatever the session was waiting on. A finished reply is unread
 * until someone looks at it, and ends any approval that was still pending.
 */
export function metaAfterEntry(meta: IAgentSessionMeta, entry: AgentHistoryEntry): IAgentSessionMeta {
	if (entry.type === 'user') {
		return { ...meta, status: 'running', unread: undefined, attention: undefined, wokeAt: undefined };
	}
	if (entry.type === 'agent' && entry.final) {
		return { ...meta, unread: true, attention: meta.attention === 'approval' ? undefined : meta.attention };
	}
	return meta;
}

//#endregion

//#region Index

export function createEmptyIndex(): IAgentHistoryIndex {
	return { version: AGENT_HISTORY_FORMAT_VERSION, sessions: [] };
}

/** Validate an index read from disk; returns undefined when it is unusable. */
export function normalizeIndex(raw: unknown): IAgentHistoryIndex | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as { version?: unknown; sessions?: unknown };
	if (typeof value.version !== 'number' || !Array.isArray(value.sessions)) {
		return undefined;
	}
	const sessions: IAgentSessionMeta[] = [];
	const seen = new Set<string>();
	for (const item of value.sessions) {
		if (!isMeta(item) || seen.has(item.id)) {
			continue;
		}
		seen.add(item.id);
		// Saved before such titles were refused: named from the first prompt instead.
		sessions.push(!item.customTitle && (isMarkupOnlyTitle(item.title) || isVoltNoteTitle(item.title)) ? { ...item, title: deriveTitle(item.preview) } : item);
	}
	return { version: AGENT_HISTORY_FORMAT_VERSION, sessions };
}

function isMeta(value: unknown): value is IAgentSessionMeta {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const meta = value as Record<string, unknown>;
	return typeof meta.id === 'string'
		&& typeof meta.title === 'string'
		&& typeof meta.createdAt === 'number'
		&& typeof meta.updatedAt === 'number'
		&& typeof meta.workspaceId === 'string'
		&& typeof meta.workspaceLabel === 'string'
		&& typeof meta.turnCount === 'number'
		&& typeof meta.preview === 'string'
		&& typeof meta.status === 'string';
}

/** Nothing can be running when the app starts; mark such sessions interrupted. */
export function settleIndexAfterRestart(index: IAgentHistoryIndex): IAgentHistoryIndex {
	let changed = false;
	const sessions = index.sessions.map(meta => {
		if (meta.status === 'running' || meta.attention === 'approval') {
			changed = true;
			// The pending approval ended with the run that asked for it.
			return { ...meta, status: meta.status === 'running' ? 'interrupted' as const : meta.status, attention: meta.attention === 'approval' ? undefined : meta.attention };
		}
		return meta;
	});
	return changed ? { version: index.version, sessions } : index;
}

export function sortSessions(sessions: readonly IAgentSessionMeta[]): IAgentSessionMeta[] {
	return [...sessions].sort((a, b) => {
		if (!!a.pinned !== !!b.pinned) {
			return a.pinned ? -1 : 1;
		}
		return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
	});
}

//#endregion

//#region Search

interface IScored {
	readonly meta: IAgentSessionMeta;
	readonly score: number;
}

const FUZZY_OPTIONS = { firstMatchCanBeWeak: true, boostFullMatch: true };

function scoreField(pattern: string, patternLow: string, field: string, fieldLow: string): number | undefined {
	if (!field) {
		return undefined;
	}
	return fuzzyScore(pattern, patternLow, 0, field, fieldLow, 0, FUZZY_OPTIONS)?.[0];
}

function matchesWholeWord(token: string, text: string, matchCase: boolean): boolean {
	if (!text) {
		return false;
	}
	try {
		return new RegExp(`\\b${escapeRegExpCharacters(token)}\\b`, matchCase ? '' : 'i').test(text);
	} catch {
		return false;
	}
}

function fieldHit(pattern: string, patternLow: string, field: string, fieldLow: string, options: IAgentSessionSearchOptions | undefined): number | undefined {
	if (options?.wholeWord) {
		return matchesWholeWord(pattern, field, !!options.matchCase) ? 1 : undefined;
	}
	return scoreField(pattern, patternLow, field, fieldLow);
}

/**
 * Rank sessions for a query. Default matching is fuzzy across title, preview
 * and summary; every whitespace token must hit. Title matches dominate.
 */
export function searchSessions(sessions: readonly IAgentSessionMeta[], query: string, options?: IAgentSessionSearchOptions): IAgentSessionMeta[] {
	const raw = query.trim();
	if (!raw) {
		return sortSessions(sessions);
	}

	if (options?.isRegex) {
		let regex: RegExp;
		try {
			regex = new RegExp(raw, options.matchCase ? '' : 'i');
		} catch {
			return [];
		}
		const scored: IScored[] = [];
		for (const meta of sessions) {
			const title = regex.test(meta.title);
			const preview = regex.test(meta.preview);
			const summary = regex.test(meta.summary ?? '');
			if (!title && !preview && !summary) {
				continue;
			}
			scored.push({
				meta,
				score: (title ? 40 : 0) + (preview ? 12 : 0) + (summary ? 4 : 0) + (meta.pinned ? 2 : 0),
			});
		}
		scored.sort((a, b) => b.score - a.score || b.meta.updatedAt - a.meta.updatedAt);
		return scored.map(item => item.meta);
	}

	const tokens = raw.split(/\s+/).filter(Boolean);
	const scored: IScored[] = [];
	for (const meta of sessions) {
		const title = meta.title;
		const preview = meta.preview;
		const summary = meta.summary ?? '';
		const titleLow = options?.matchCase ? title : title.toLowerCase();
		const previewLow = options?.matchCase ? preview : preview.toLowerCase();
		const summaryLow = options?.matchCase ? summary : summary.toLowerCase();
		let score = 0;
		let matched = true;
		for (const token of tokens) {
			const patternLow = options?.matchCase ? token : token.toLowerCase();
			const inTitle = fieldHit(token, patternLow, title, titleLow, options);
			const inPreview = fieldHit(token, patternLow, preview, previewLow, options);
			const inSummary = fieldHit(token, patternLow, summary, summaryLow, options);
			if (inTitle === undefined && inPreview === undefined && inSummary === undefined) {
				matched = false;
				break;
			}
			if (inTitle !== undefined) {
				score += 1000 + inTitle;
			}
			if (inPreview !== undefined) {
				score += 100 + inPreview;
			}
			if (inSummary !== undefined) {
				score += 20 + inSummary;
			}
		}
		if (matched) {
			score += meta.pinned ? 2 : 0;
			scored.push({ meta, score });
		}
	}
	scored.sort((a, b) => b.score - a.score || b.meta.updatedAt - a.meta.updatedAt);
	return scored.map(item => item.meta);
}

//#endregion

//#region Attachments

export const ATTACHMENT_REF_PREFIX = 'volt-attachment:';

export function attachmentFileName(hash: string, mime: string): string {
	return `${hash}.${extensionForMime(mime)}`;
}

export function attachmentRef(fileName: string): string {
	return ATTACHMENT_REF_PREFIX + fileName;
}

export function parseAttachmentRef(ref: string): { fileName: string; mime: string } | undefined {
	if (!ref.startsWith(ATTACHMENT_REF_PREFIX)) {
		return undefined;
	}
	const fileName = ref.slice(ATTACHMENT_REF_PREFIX.length);
	if (!/^[a-f0-9]{8,64}\.[a-z0-9]{1,8}$/i.test(fileName)) {
		return undefined;
	}
	return { fileName, mime: mimeForExtension(fileName.split('.').pop() ?? '') };
}

const MIME_EXTENSIONS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/bmp': 'bmp',
	'image/svg+xml': 'svg',
	'video/mp4': 'mp4',
	'video/webm': 'webm',
	'video/quicktime': 'mov',
	'video/x-m4v': 'm4v',
	'video/ogg': 'ogv',
	'text/plain': 'txt',
	'application/json': 'json',
	'application/pdf': 'pdf',
};

export function extensionForMime(mime: string): string {
	const known = MIME_EXTENSIONS[mime.toLowerCase()];
	if (known) {
		return known;
	}
	const subtype = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
	return subtype ? subtype.slice(0, 8) : 'bin';
}

export function mimeForExtension(ext: string): string {
	const lower = ext.toLowerCase();
	for (const [mime, extension] of Object.entries(MIME_EXTENSIONS)) {
		if (extension === lower) {
			return mime;
		}
	}
	return lower === 'jpeg' ? 'image/jpeg' : `application/${lower || 'octet-stream'}`;
}

//#endregion

//#region Export

/** Markdown rendering of a folded transcript for "Export Transcript". */
export function renderTranscriptMarkdown(title: string, transcript: IAgentSessionTranscript, formatDate: (at: number) => string = at => new Date(at).toISOString()): string {
	const lines: string[] = [`# ${title}`, ''];
	const details = [transcript.header.workspace.label, formatDate(transcript.header.createdAt), transcript.mode, transcript.model].filter((part): part is string => !!part);
	lines.push(`_${details.join(' · ')}_`, '');
	for (const turn of transcript.turns) {
		lines.push('## User', '', turn.user.text.trim(), '');
		if (turn.assistant) {
			const status = turn.assistant.status === 'done' ? '' : ` _(${turn.assistant.status})_`;
			lines.push(`## Agent${status}`, '', turn.assistant.text.trim() || '_(no reply)_', '');
		}
	}
	return lines.join('\n');
}

//#endregion

/** Whether a chat belongs in a history listing: it has a turn or a draft, and passes the filters. */
export function matchesHistoryListOptions(meta: IAgentSessionMeta, options?: IAgentHistoryListOptions): boolean {
	if (meta.turnCount === 0 && !meta.hasDraft) {
		return false;
	}
	if (!options?.includeArchived && meta.archived) {
		return false;
	}
	if (options?.workspaceId && meta.workspaceId !== options.workspaceId) {
		return false;
	}
	return true;
}

/** The workspace a window records in the chats it starts. */
export function describeWorkspace(workspaceContextService: IWorkspaceContextService): IAgentSessionWorkspace {
	const workspace = workspaceContextService.getWorkspace();
	const folders = workspace.folders.map(folder => folder.uri.fsPath);
	const label = workspace.folders[0]?.name
		|| (workspace.configuration ? basename(workspace.configuration).replace(/\.code-workspace$/, '') : '')
		|| 'Untitled';
	return { id: workspace.id, label, folders };
}

/** {@link AgentHistoryService.exportState}: what the agent server mirrors to its clients. */
export interface IAgentHistoryExport {
	readonly sessions: readonly IAgentSessionMeta[];
	readonly onDisk: readonly string[];
	readonly pinnedWorkspaces: Readonly<Record<string, IAgentSessionWorkspace>>;
	readonly pinnedParents: Readonly<Record<string, string>>;
	readonly pinnedSubagents: readonly string[];
}
