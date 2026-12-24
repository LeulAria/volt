/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';

/**
 * Proof on the reply: an agent that built or changed UI attaches what it saw (a screenshot of the
 * chat's in-app browser page, or a clip recorded with window_record_start, plus the page's console
 * errors) as a card on its reply. The user plays it, reads the errors, and comments on a frame to
 * steer. Pure rules here; the window's service captures and stores, the card draws.
 */
export const ATTACH_PROOF_TOOL_NAME = 'attach_proof';

export const PROOF_TOOL_NAMES = [ATTACH_PROOF_TOOL_NAME] as const;

/** Served by the window that records (electron-browser): a finished recording by id, or the chat's latest. */
export const FINISHED_RECORDING_COMMAND_ID = 'volt.capture.finishedRecording';

/** What {@link FINISHED_RECORDING_COMMAND_ID} answers. */
export interface IProofRecording {
	readonly id: string;
	readonly path: string;
	readonly durationMs: number;
	readonly bytes: number;
}

/** A clip larger than this stays on disk only: the card plays it from its path. */
export const MAX_STORED_VIDEO_BYTES = 30 * 1024 * 1024;

const TITLE_CHARS = 120;
const NOTE_CHARS = 600;
const CONSOLE_LINES = 20;
const CONSOLE_LINE_CHARS = 300;
const RESULT_ERROR_LINES = 5;
/** The horizontal ellipsis, by code so the source stays ASCII. */
const ELLIPSIS = String.fromCharCode(0x2026);

const VIDEO_MIMES: Readonly<Record<string, string>> = { webm: 'video/webm', mp4: 'video/mp4' };

export const PROOF_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: ATTACH_PROOF_TOOL_NAME,
		title: 'Attached proof',
		group: 'visuals',
		description: [
			'Puts a proof card on your reply: a screenshot of the page in this chat\'s in-app browser as it is now, or a clip recorded with window_record_start, with the page\'s console errors and warnings, a title and a note.',
			'The user plays the clip on the card, reads the console lines, and can comment on a frame: that frame goes into their next message with its time in the clip.',
			'Without `recording_id` or `video_path` it attaches a screenshot. With no page open in the in-app browser the screenshot and console parts are left out and the result says so.',
			'Returns what was attached, the console error and warning counts and the first error lines.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'A few words naming what the proof shows, e.g. "Checkout with a discount code".' },
				note: { type: 'string', description: 'One or two sentences on what the screenshot or clip shows.' },
				recording_id: { type: 'string', description: 'A recording from window_record_start that has been stopped (window_record_stop) or reached its time limit.' },
				video_path: { type: 'string', description: 'A .webm or .mp4 file inside the Volt Recordings folder or this chat\'s workspace (e.g. the path window_record_stop returned).' },
				screenshot: { type: 'boolean', description: 'Capture the in-app browser page now. Default: true without a video, false with one.' },
				console: { type: 'boolean', description: 'Include the page\'s console errors and warnings (default true).' },
			},
			required: ['title'],
		},
	},
];

export function isProofToolName(name: string): boolean {
	return (PROOF_TOOL_NAMES as readonly string[]).includes(name);
}

//#region Arguments

export interface IProofArgs {
	readonly title: string;
	readonly note: string | undefined;
	readonly recordingId: string | undefined;
	readonly videoPath: string | undefined;
	readonly screenshot: boolean;
	readonly console: boolean;
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function clip(value: string, max: number): string {
	return value.length > max ? value.slice(0, max - 1).trimEnd() + ELLIPSIS : value;
}

function flag(value: unknown): boolean | undefined {
	if (typeof value === 'boolean') {
		return value;
	}
	// Some agents send booleans as strings.
	return value === 'true' ? true : value === 'false' ? false : undefined;
}

/** The video type of a path by its extension, or undefined for a file the card cannot play. */
export function proofVideoMime(path: string): string | undefined {
	const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
	return ext ? VIDEO_MIMES[ext] : undefined;
}

export function parseProofArgs(args: Readonly<Record<string, unknown>>): IProofArgs | { readonly error: string } {
	const title = text(args.title);
	if (!title) {
		return { error: 'Pass "title": a few words naming what the proof shows.' };
	}
	for (const key of ['note', 'recording_id', 'video_path'] as const) {
		if (args[key] !== undefined && args[key] !== null && typeof args[key] !== 'string') {
			return { error: `"${key}" is a string.` };
		}
	}
	const recordingId = text(args.recording_id);
	const videoPath = text(args.video_path);
	if (recordingId && videoPath) {
		return { error: 'Pass "recording_id" or "video_path", not both.' };
	}
	if (videoPath && !proofVideoMime(videoPath)) {
		return { error: `"video_path" is a .webm or .mp4 file; got ${clip(videoPath, 200)}.` };
	}
	const hasVideo = !!(recordingId || videoPath);
	const screenshot = flag(args.screenshot) ?? !hasVideo;
	const readConsole = flag(args.console) ?? true;
	if (!hasVideo && !screenshot && !readConsole) {
		return { error: 'Nothing to attach: "screenshot" and "console" are both false and there is no "recording_id" or "video_path".' };
	}
	const note = text(args.note);
	return { title: clip(title.replace(/\s+/g, ' '), TITLE_CHARS), note: note ? clip(note, NOTE_CHARS) : undefined, recordingId, videoPath, screenshot, console: readConsole };
}

/** `path` made absolute against `cwd`; undefined for a relative path with no folder to resolve it in. */
export function resolveProofPath(path: string, cwd: string | undefined): string | undefined {
	if (path.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(path)) {
		return path;
	}
	if (!cwd) {
		return undefined;
	}
	return `${cwd.replace(/[\\/]+$/, '')}/${path.replace(/^\.[\\/]/, '')}`;
}

function segments(path: string): string[] {
	return path.replace(/\\/g, '/').split('/').filter(part => part && part !== '.');
}

/**
 * Whether the absolute `path` is a file inside one of `roots` (the Volt Recordings folder, the
 * chat's workspace). A path with `..` is never inside: it is judged as written.
 */
export function isProofPathAllowed(path: string, roots: readonly (string | undefined)[], ignoreCase = false): boolean {
	const parts = segments(path);
	if (parts.includes('..')) {
		return false;
	}
	const same = (a: string, b: string) => ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b;
	return roots.some(root => {
		if (!root) {
			return false;
		}
		const base = segments(root);
		return base.length > 0 && parts.length > base.length && base.every((part, index) => same(part, parts[index]));
	});
}

//#endregion

//#region Console

export type ProofConsoleLevel = 'error' | 'warning';

export interface IProofConsoleMessage {
	readonly level: string;
	readonly text: string;
}

export interface IProofConsoleLine {
	readonly level: ProofConsoleLevel;
	readonly text: string;
	/** How many times the page logged it. */
	readonly count: number;
}

export interface IProofConsole {
	/** Every error the page logged, repeats included. */
	readonly errors: number;
	readonly warnings: number;
	/** Distinct lines, errors first, at most {@link CONSOLE_LINES}. */
	readonly lines: readonly IProofConsoleLine[];
	/** Distinct lines left out of `lines`. */
	readonly more?: number;
	/** The console was not read (no page open, or `console: false`): the card says nothing about errors. */
	readonly unread?: boolean;
}

export const UNREAD_CONSOLE: IProofConsole = { errors: 0, warnings: 0, lines: [], unread: true };

function consoleLevel(level: string): ProofConsoleLevel | undefined {
	const value = level.trim().toLowerCase();
	return value === 'error' || value === 'err' || value === 'severe' ? 'error' : value === 'warning' || value === 'warn' ? 'warning' : undefined;
}

/** The messages in a browser_console_messages result (`- [error] text (file.js:12)` lines). */
export function parseConsoleText(result: string): IProofConsoleMessage[] {
	const messages: IProofConsoleMessage[] = [];
	for (const line of result.split('\n')) {
		const match = /^- \[([a-z]+)\] (.*)$/i.exec(line.trimEnd());
		if (match) {
			messages.push({ level: match[1], text: match[2] });
		}
	}
	return messages;
}

/** Errors and warnings only: repeats folded into one line with a count, errors first, capped. */
export function summarizeConsole(messages: readonly IProofConsoleMessage[]): IProofConsole {
	const byKey = new Map<string, { level: ProofConsoleLevel; text: string; count: number }>();
	let errors = 0;
	let warnings = 0;
	for (const message of messages) {
		const level = consoleLevel(message.level);
		const line = message.text.replace(/\s+/g, ' ').trim();
		if (!level || !line) {
			continue;
		}
		if (level === 'error') {
			errors++;
		} else {
			warnings++;
		}
		const key = `${level}\n${line}`;
		const seen = byKey.get(key);
		if (seen) {
			seen.count++;
		} else {
			byKey.set(key, { level, text: clip(line, CONSOLE_LINE_CHARS), count: 1 });
		}
	}
	const all = [...byKey.values()];
	// Errors first; each level in the order the page logged them.
	const ordered = [...all.filter(line => line.level === 'error'), ...all.filter(line => line.level === 'warning')];
	const lines = ordered.slice(0, CONSOLE_LINES);
	return { errors, warnings, lines, ...(ordered.length > lines.length ? { more: ordered.length - lines.length } : {}) };
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "3 errors, 1 warning", "no errors or warnings". For the agent; the card localizes its own. */
export function consoleCountsText(summary: IProofConsole): string {
	if (!summary.errors && !summary.warnings) {
		return 'no errors or warnings';
	}
	return [summary.errors ? plural(summary.errors, 'error') : '', summary.warnings ? plural(summary.warnings, 'warning') : ''].filter(Boolean).join(', ');
}

//#endregion

//#region The stored proof

export interface IProofVideo {
	/** The stored clip (`volt-attachment:<hash>.webm`); unset for a clip over {@link MAX_STORED_VIDEO_BYTES}. */
	readonly ref?: string;
	/** Where the file was when it was attached. */
	readonly path?: string;
	readonly durationMs?: number;
	readonly bytes?: number;
}

/** What the card draws. Stored as a JSON attachment; the reply's block holds its reference. */
export interface IProofDocument {
	readonly title: string;
	readonly note?: string;
	/** When it was attached (ms since epoch). */
	readonly at: number;
	/** The page the screenshot and console came from. */
	readonly url?: string;
	/** The stored screenshot (`volt-attachment:<hash>.jpg`). */
	readonly image?: string;
	readonly video?: IProofVideo;
	readonly console: IProofConsole;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function count(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** A stored proof read back (a reloaded chat): undefined when it is not one. Unknown fields are dropped. */
export function parseProofDocument(value: unknown): IProofDocument | undefined {
	const doc = record(value);
	const title = doc ? text(doc.title) : undefined;
	if (!doc || !title) {
		return undefined;
	}
	const video = record(doc.video);
	const stored = record(doc.console);
	const lines: IProofConsoleLine[] = [];
	for (const item of Array.isArray(stored?.lines) ? stored.lines : []) {
		const line = record(item);
		const level = line && typeof line.level === 'string' ? consoleLevel(line.level) : undefined;
		const lineText = line ? text(line.text) : undefined;
		if (level && lineText) {
			lines.push({ level, text: lineText, count: Math.max(1, count(line!.count)) });
		}
	}
	const note = text(doc.note);
	const url = text(doc.url);
	const image = text(doc.image);
	const videoRef = video ? text(video.ref) : undefined;
	const videoPath = video ? text(video.path) : undefined;
	return {
		title,
		...(note ? { note } : {}),
		at: count(doc.at),
		...(url ? { url } : {}),
		...(image ? { image } : {}),
		...(video && (videoRef || videoPath) ? {
			video: {
				...(videoRef ? { ref: videoRef } : {}),
				...(videoPath ? { path: videoPath } : {}),
				...(count(video.durationMs) ? { durationMs: count(video.durationMs) } : {}),
				...(count(video.bytes) ? { bytes: count(video.bytes) } : {}),
			},
		} : {}),
		console: stored
			? { errors: count(stored.errors), warnings: count(stored.warnings), lines, ...(count(stored.more) ? { more: count(stored.more) } : {}), ...(stored.unread === true ? { unread: true } : {}) }
			: UNREAD_CONSOLE,
	};
}

//#endregion

//#region What the agent and the user read

function sizeText(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** `0:03`, `1:07`, `1:02:05`. */
export function formatProofClock(seconds: number): string {
	const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = String(total % 60).padStart(2, '0');
	return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** What "Comment on Frame" starts the user's message with: the time in the clip, or none for a still. */
export function proofCommentPrefix(title: string, seconds?: number): string {
	const name = title.replace(/"/g, '\'');
	return seconds === undefined ? `In "${name}": ` : `At ${formatProofClock(seconds)} in "${name}": `;
}

/** The file name of the frame the user comments on. */
export function proofFrameName(title: string, seconds?: number): string {
	const stem = title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 28).replace(/-+$/, '') || 'proof';
	return seconds === undefined ? `${stem}.png` : `${stem}-${formatProofClock(seconds).replace(/:/g, '.')}.png`;
}

/** What attach_proof returns to the agent. `left`: parts asked for that could not be attached, and why. */
export function proofResultText(doc: IProofDocument, left: readonly string[] = []): string {
	const parts: string[] = [];
	if (doc.video) {
		const facts = [doc.video.durationMs ? `${(doc.video.durationMs / 1000).toFixed(1)}s` : '', doc.video.bytes ? sizeText(doc.video.bytes) : ''].filter(Boolean).join(', ');
		parts.push(`a clip${facts ? ` (${facts})` : ''}${doc.video.ref ? '' : `, played from ${doc.video.path} (over ${sizeText(MAX_STORED_VIDEO_BYTES)}, so no copy is kept with the chat)`}`);
	}
	if (doc.image) {
		parts.push(`a screenshot${doc.url ? ` of ${doc.url}` : ''}`);
	}
	if (!doc.console.unread) {
		parts.push('the page\'s console errors and warnings');
	}
	const lines = [`Attached to your reply as a proof card titled "${doc.title}": ${parts.length ? parts.join('; ') : 'the title and note only'}.${doc.video || doc.image ? ' The user can comment on a frame of it.' : ''}`];
	if (!doc.console.unread) {
		lines.push(`Console${doc.url ? ` of ${doc.url}` : ''}: ${consoleCountsText(doc.console)}.`);
		const errors = doc.console.lines.filter(line => line.level === 'error');
		for (const line of (errors.length ? errors : doc.console.lines).slice(0, RESULT_ERROR_LINES)) {
			lines.push(`- [${line.level}] ${line.text}${line.count > 1 ? ` (x${line.count})` : ''}`);
		}
		const shown = Math.min(RESULT_ERROR_LINES, (errors.length ? errors : doc.console.lines).length);
		const distinct = doc.console.lines.length + (doc.console.more ?? 0);
		if (distinct > shown) {
			lines.push(`- ${plural(distinct - shown, 'more line')} on the card (browser_console_messages returns them all).`);
		}
	}
	for (const reason of left) {
		lines.push(`Not attached: ${reason}`);
	}
	return lines.join('\n');
}

//#endregion
