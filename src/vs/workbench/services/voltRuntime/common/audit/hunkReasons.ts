/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Why an agent changed a line: the request that led to an edit and what the agent said right
 * before making it, read from the chat's transcript. Pure rules over plain data, used by the
 * editor's hunk widget and by the pull request description.
 */

/** A file edit as the transcript stores it (the fields read here). */
export interface IReasonFileBlock {
	readonly type: 'file';
	readonly path: string;
	readonly verb: string;
	readonly original?: string;
	readonly modified?: string;
	readonly unifiedDiff?: string;
	readonly input?: string;
	readonly callId?: string;
}

/** One part of a reply: text, a tool block, or anything else (ignored). */
export interface IReasonSegment {
	readonly kind: string;
	readonly text?: string;
	readonly block?: object;
}

export type ReasonMessage =
	| { readonly kind: 'user'; readonly id: string; readonly text: string }
	| { readonly kind: 'agent'; readonly id: string; readonly segments: readonly IReasonSegment[] };

export type ReasonEditVerb = 'Edited' | 'Created' | 'Deleted';

/** One file edit of a chat and the turn it belongs to. */
export interface IFileEditReason {
	/** The id of the user's prompt that started the turn. */
	readonly turnId: string;
	/** 1-based among the chat's prompts. */
	readonly turnNumber: number;
	/** First line of the prompt, clipped. */
	readonly prompt: string;
	/** What the agent said right before the edit; absent when it said nothing. */
	readonly reason?: string;
	readonly path: string;
	readonly verb: ReasonEditVerb;
	/** Trimmed non-empty lines the edit added. */
	readonly added: readonly string[];
	/** Trimmed non-empty lines the edit removed. */
	readonly removed: readonly string[];
}

export interface IHunkLines {
	readonly added: readonly string[];
	readonly removed: readonly string[];
}

export interface IHunkReasonMatch {
	readonly edit: IFileEditReason;
	/** No line of the hunk was found in any edit: this is the file's latest edit, a guess. */
	readonly approximate: boolean;
}

export interface IHunkReasonsMarkdownOptions {
	/** Only edits of these files (matched by path suffix). */
	readonly files?: readonly string[];
	readonly maxLines?: number;
	/**
	 * Leave the user's prompts out: only what the agent said about each change. For a description
	 * that is published without the user reading it first.
	 */
	readonly withoutPrompts?: boolean;
}

export const TURN_REASONS_HEADING = '## Why (by agent turn)';

const PROMPT_MAX = 140;
const REASON_MAX = 240;
const ELLIPSIS = String.fromCharCode(0x2026);

//#region Text

function clip(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const cut = text.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}${ELLIPSIS}`;
}

/** The first line of a prompt, on one line, clipped. */
export function promptSummary(text: string): string {
	const line = text.split(/\r?\n/).map(part => part.trim()).find(part => part.length > 0) ?? '';
	return clip(line.replace(/\s+/g, ' '), PROMPT_MAX);
}

function stripMarkdown(text: string): string {
	return text.split('\n')
		.map(line => line
			.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
			.replace(/(\*\*|__)(.+?)\1/g, '$2')
			.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1$2')
			.replace(/`+/g, '')
			.trim())
		.filter(line => line.length > 0)
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * What a text segment says, as one plain line: its last paragraph without markdown, cut at a
 * sentence end when it is long.
 */
export function reasonSummary(text: string): string | undefined {
	// Code the agent quoted is not an explanation.
	const prose = text.replace(/\r\n?/g, '\n').replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|$(?![\s\S]))/gm, '\n\n');
	const paragraphs = prose.split(/\n[ \t]*\n/).map(stripMarkdown).filter(paragraph => /[A-Za-z0-9]/.test(paragraph));
	let reason = paragraphs.at(-1);
	if (!reason) {
		return undefined;
	}
	if (reason.length > REASON_MAX) {
		const head = reason.slice(0, REASON_MAX);
		let end = -1;
		for (const match of head.matchAll(/[.!?](?=\s)/g)) {
			end = match.index;
		}
		reason = end >= REASON_MAX / 4 ? head.slice(0, end + 1) : clip(reason, REASON_MAX);
	}
	// "Now I'll fix the parser:" reads as a sentence without the colon.
	return reason.replace(/\s*:$/, '') || undefined;
}

//#endregion

//#region Lines of an edit

function contentLines(text: string | undefined): string[] {
	return text ? text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0) : [];
}

function difference(lines: readonly string[], other: readonly string[]): string[] {
	const seen = new Set(other);
	return lines.filter(line => !seen.has(line));
}

/** The lines a unified diff adds and removes (trimmed, non-empty), without its file headers. */
export function unifiedDiffLines(diff: string): { added: string[]; removed: string[] } {
	const lines = diff.split(/\r?\n/);
	const hasHunks = lines.some(line => line.startsWith('@@'));
	const added: string[] = [];
	const removed: string[] = [];
	let inHunk = !hasHunks;
	for (const line of lines) {
		if (line.startsWith('@@')) {
			inHunk = true;
			continue;
		}
		if (line.startsWith('diff --git ')) {
			inHunk = !hasHunks;
			continue;
		}
		if (!inHunk || (!hasHunks && /^(\+\+\+|---)(\s|$)/.test(line))) {
			continue;
		}
		const target = line.startsWith('+') ? added : line.startsWith('-') ? removed : undefined;
		const content = line.slice(1).trim();
		if (target && content) {
			target.push(content);
		}
	}
	return { added, removed };
}

function stringField(value: object, names: readonly string[]): string | undefined {
	for (const name of names) {
		const field = (value as Record<string, unknown>)[name];
		if (typeof field === 'string') {
			return field;
		}
	}
	return undefined;
}

const NEW_TEXT_FIELDS = ['new_string', 'new_str', 'newText', 'new_text', 'content', 'contents', 'file_text'];
const OLD_TEXT_FIELDS = ['old_string', 'old_str', 'oldText', 'old_text'];

/** The lines an edit tool's JSON input adds and removes (`old_string`/`new_string`, `content`, `edits`). */
function toolInputLines(input: string): { added: string[]; removed: string[] } | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(input);
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== 'object') {
		return undefined;
	}
	const edits = (parsed as { edits?: unknown }).edits;
	const parts: object[] = [parsed, ...(Array.isArray(edits) ? edits.filter((edit): edit is object => !!edit && typeof edit === 'object') : [])];
	const added: string[] = [];
	const removed: string[] = [];
	let found = false;
	for (const part of parts) {
		const next = stringField(part, NEW_TEXT_FIELDS);
		const previous = stringField(part, OLD_TEXT_FIELDS);
		if (next === undefined && previous === undefined) {
			continue;
		}
		found = true;
		const nextLines = contentLines(next);
		const previousLines = contentLines(previous);
		added.push(...difference(nextLines, previousLines));
		removed.push(...difference(previousLines, nextLines));
	}
	return found ? { added, removed } : undefined;
}

function editLines(block: IReasonFileBlock): { added: string[]; removed: string[] } {
	if (block.unifiedDiff?.trim()) {
		return unifiedDiffLines(block.unifiedDiff);
	}
	if (typeof block.original === 'string' || typeof block.modified === 'string') {
		const original = contentLines(block.original);
		const modified = contentLines(block.modified);
		return { added: difference(modified, original), removed: difference(original, modified) };
	}
	return (block.input ? toolInputLines(block.input) : undefined) ?? { added: [], removed: [] };
}

//#endregion

//#region Edits of a chat

function asFileBlock(block: object | undefined): IReasonFileBlock | undefined {
	const candidate = block as Partial<IReasonFileBlock> | undefined;
	return candidate && candidate.type === 'file' && typeof candidate.path === 'string' && candidate.path ? candidate as IReasonFileBlock : undefined;
}

function asVerb(verb: unknown): ReasonEditVerb {
	return verb === 'Created' || verb === 'Deleted' ? verb : 'Edited';
}

/**
 * Every file edit of a chat, in order, with the prompt of its turn and what the agent said
 * right before it. Edits that follow one explanation share it; an edit with no text before it
 * in its reply has no reason.
 */
export function fileEditReasons(messages: readonly ReasonMessage[]): IFileEditReason[] {
	const edits: IFileEditReason[] = [];
	let turnId: string | undefined;
	let turnNumber = 0;
	let prompt = '';
	for (const message of messages) {
		if (message.kind === 'user') {
			turnId = message.id;
			turnNumber++;
			prompt = promptSummary(message.text);
			continue;
		}
		if (turnId === undefined || !Array.isArray(message.segments)) {
			continue;
		}
		let reason: string | undefined;
		for (const segment of message.segments) {
			if (!segment || typeof segment !== 'object') {
				continue;
			}
			if (segment.kind === 'text') {
				// Text that is only quoted code explains nothing: what was said before it stands.
				reason = (typeof segment.text === 'string' ? reasonSummary(segment.text) : undefined) ?? reason;
				continue;
			}
			const block = segment.kind === 'block' ? asFileBlock(segment.block) : undefined;
			if (!block) {
				continue;
			}
			const lines = editLines(block);
			edits.push({
				turnId,
				turnNumber,
				prompt,
				...(reason ? { reason } : {}),
				path: block.path,
				verb: asVerb(block.verb),
				added: lines.added,
				removed: lines.removed,
			});
		}
	}
	return edits;
}

/** The turns of a stored transcript as {@link ReasonMessage}s. Replies are read as stored: their segments are plain data. */
export function reasonMessagesFromTurns(turns: readonly { readonly id: string; readonly user: { readonly text: string; readonly message?: unknown }; readonly assistant?: { readonly message?: unknown } }[]): ReasonMessage[] {
	const messages: ReasonMessage[] = [];
	for (const turn of turns) {
		const typed = (turn.user.message as { text?: unknown } | undefined)?.text;
		messages.push({ kind: 'user', id: turn.id, text: typeof typed === 'string' && typed.trim() ? typed : turn.user.text ?? '' });
		const segments = (turn.assistant?.message as { segments?: unknown } | undefined)?.segments;
		if (Array.isArray(segments)) {
			messages.push({ kind: 'agent', id: turn.id, segments });
		}
	}
	return messages;
}

//#endregion

//#region Matching

function normalisePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
}

/** Two paths name one file when either ends with the other at a folder boundary (absolute vs workspace-relative). */
export function samePathSuffix(a: string, b: string): boolean {
	const left = normalisePath(a);
	const right = normalisePath(b);
	if (!left || !right) {
		return false;
	}
	return left === right || left.endsWith(`/${right.replace(/^\/+/, '')}`) || right.endsWith(`/${left.replace(/^\/+/, '')}`);
}

/** Lines that say something: a lone brace matches every edit of a file. */
function telling(lines: readonly string[]): Set<string> {
	const all = new Set<string>();
	const strong = new Set<string>();
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) {
			continue;
		}
		all.add(line);
		if ((line.match(/[A-Za-z0-9]/g)?.length ?? 0) >= 3) {
			strong.add(line);
		}
	}
	return strong.size ? strong : all;
}

function overlap(hunk: Set<string>, edit: readonly string[]): number {
	if (!hunk.size) {
		return 0;
	}
	let count = 0;
	for (const line of new Set(edit)) {
		if (hunk.has(line)) {
			count++;
		}
	}
	return count;
}

/**
 * The edit that produced a hunk: among the edits of that file, the one sharing the most added
 * lines with it (removed lines for a deletion), the most recent on a tie. Lines are compared
 * by content, so text that moved since the edit still matches.
 */
export function reasonForHunk(edits: readonly IFileEditReason[], path: string, hunk: IHunkLines): IHunkReasonMatch | undefined {
	const ofFile = edits.filter(edit => samePathSuffix(edit.path, path));
	if (!ofFile.length) {
		return undefined;
	}
	const pick = (lines: Set<string>, of: (edit: IFileEditReason) => readonly string[]): IFileEditReason | undefined => {
		let best: IFileEditReason | undefined;
		let bestScore = 0;
		for (const edit of ofFile) {
			const score = overlap(lines, of(edit));
			if (score > 0 && score >= bestScore) {
				best = edit;
				bestScore = score;
			}
		}
		return best;
	};
	const edit = pick(telling(hunk.added), candidate => candidate.added) ?? pick(telling(hunk.removed), candidate => candidate.removed);
	return edit ? { edit, approximate: false } : { edit: ofFile[ofFile.length - 1], approximate: true };
}

//#endregion

//#region Pull request description

/** The files a branch summary lists: the patch's file headers, and the `git diff --stat` rows. */
export function filesInBranchSummary(stat: string, patch: string): string[] {
	const files = new Set<string>();
	for (const line of patch.split('\n')) {
		const header = /^(?:\+\+\+ b\/|--- a\/)(.+?)\s*$/.exec(line) ?? /^diff --git a\/.+? b\/(.+?)\s*$/.exec(line);
		if (header) {
			files.add(header[1]);
		}
	}
	for (const line of stat.split('\n')) {
		const row = /^\s*(.+?)\s+\|\s+(?:\d+|Bin)\b/.exec(line);
		if (!row) {
			continue;
		}
		// A rename reads "old => new" or "src/{old => new}/a.ts"; a long path starts with ".../".
		const name = row[1].replace(/\{[^{}]*? => ([^{}]*?)\}/g, '$1').replace(/^.*? => /, '').replace(/\/{2,}/g, '/').replace(/^\.\.\.\//, '');
		if (name && ![...files].some(file => samePathSuffix(file, name))) {
			files.add(name);
		}
	}
	return [...files];
}

/**
 * A section for a pull request description: one bullet per file and turn, oldest turn first,
 * saying why the agent changed the file. Empty when the chat's edits say nothing about `files`.
 */
export function hunkReasonsMarkdown(edits: readonly IFileEditReason[], options: IHunkReasonsMarkdownOptions = {}): string {
	const maxLines = Math.max(1, options.maxLines ?? 12);
	const bullets = new Map<string, { path: string; edit: IFileEditReason }>();
	for (const edit of edits) {
		const listed = options.files ? options.files.find(file => samePathSuffix(file, edit.path)) : edit.path;
		if (listed === undefined) {
			continue;
		}
		const path = normalisePath(listed);
		const key = `${edit.turnNumber}\n${path}`;
		const known = bullets.get(key);
		if (!known || (!known.edit.reason && edit.reason)) {
			bullets.set(key, { path, edit });
		}
	}
	const rows = [...bullets.values()].sort((a, b) => a.edit.turnNumber - b.edit.turnNumber);
	if (!rows.length) {
		return '';
	}
	const lines = rows.slice(0, maxLines).map(({ path, edit }) => {
		if (options.withoutPrompts) {
			return `- \`${path}\`: ${edit.reason ?? edit.verb} (turn ${edit.turnNumber})`;
		}
		return edit.reason
			? `- \`${path}\`: ${edit.reason} (turn ${edit.turnNumber}: "${edit.prompt}")`
			: `- \`${path}\`: ${edit.prompt || edit.verb} (turn ${edit.turnNumber})`;
	});
	if (rows.length > maxLines) {
		lines.push(`- and ${rows.length - maxLines} more`);
	}
	return `${TURN_REASONS_HEADING}\n${lines.join('\n')}`;
}

const FOOTER_LINE = /(generated with|made with|co-authored-by:)/i;

/**
 * The description with the section added once: before a closing attribution line ("Generated
 * with ...", "Made with ...") and its rule when the description ends with one, else at the end.
 */
export function withTurnReasons(body: string, section: string): string {
	const addition = section.trim();
	if (!addition || body.includes(TURN_REASONS_HEADING)) {
		return body;
	}
	const text = body.replace(/\s+$/, '');
	if (!text) {
		return addition;
	}
	const lines = text.split('\n');
	let footerStart = lines.length;
	while (footerStart > 0 && FOOTER_LINE.test(lines[footerStart - 1]) && !/^\s*#/.test(lines[footerStart - 1])) {
		footerStart--;
		while (footerStart > 0 && !lines[footerStart - 1].trim()) {
			footerStart--;
		}
	}
	if (footerStart === lines.length) {
		return `${text}\n\n${addition}`;
	}
	// The rule above the footer stays with it.
	let ruleStart = footerStart;
	if (ruleStart > 0 && /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[ruleStart - 1])) {
		ruleStart--;
	}
	const head = lines.slice(0, ruleStart).join('\n').replace(/\s+$/, '');
	const footer = lines.slice(ruleStart).join('\n').replace(/^\s+/, '');
	return head ? `${head}\n\n${addition}\n\n${footer}` : `${addition}\n\n${footer}`;
}

//#endregion
