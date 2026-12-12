/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';
import { formatMediaTimestamp, parseMediaTimestamp } from './mediaInspect.js';

/**
 * The video tab's edit of one source file: a list of what to leave out, never a changed file. Cuts
 * are ranges of the source in seconds, made by the user on the timeline or proposed by an agent
 * (`suggested` until the user accepts one, then `removed`); a crop is a rectangle of the picture in
 * 0..1; `muted` drops the sound. The source stays as it is until Export writes a new file from the
 * kept parts. Pure rules here (the list, the time mapping the preview plays by, the ffmpeg command,
 * the agents' tools); the window's service keeps each file's edit and runs the export.
 */
export interface IVideoCut {
	readonly id: string;
	readonly from: number;
	readonly to: number;
	readonly source: 'user' | 'agent';
	readonly reason?: string;
	readonly state: 'suggested' | 'removed';
}

/** A rectangle of the picture, each value 0..1 of its width or height. */
export interface IVideoCrop {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export interface IVideoEdit {
	readonly cuts: readonly IVideoCut[];
	/** Places the kept video is split at, so one part can be selected and deleted. */
	readonly splits?: readonly number[];
	readonly crop?: IVideoCrop;
	readonly muted?: boolean;
}

export interface IVideoRange {
	readonly from: number;
	readonly to: number;
}

export const EMPTY_VIDEO_EDIT: IVideoEdit = Object.freeze({ cuts: Object.freeze([]) as readonly IVideoCut[] });

/** Cuts one file's edit may hold, suggestions included. */
export const MAX_VIDEO_CUTS = 200;
/** A range shorter than this (a frame at 30 fps) is not a cut. */
export const MIN_VIDEO_CUT = 1 / 30;
/** A crop is never thinner than this part of the picture. */
export const MIN_VIDEO_CROP = 0.05;
const MAX_REASON_CHARS = 160;
const MAX_HISTORY = 100;

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

export function isEmptyVideoEdit(edit: IVideoEdit): boolean {
	return !edit.cuts.length && !edit.splits?.length && !edit.crop && !edit.muted;
}

//#region Reading an edit someone else wrote

function cleanReason(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const text = value.replace(/\s+/g, ' ').trim();
	return text ? (text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS - 3)}...` : text) : undefined;
}

/** A range inside 0..`duration` (0: length unknown, no upper limit); undefined when nothing of it is left. */
export function clampVideoRange(from: number, to: number, duration: number): IVideoRange | undefined {
	if (!Number.isFinite(from) || !Number.isFinite(to)) {
		return undefined;
	}
	const end = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
	const a = round(clamp(Math.min(from, to), 0, end));
	const b = round(clamp(Math.max(from, to), 0, end));
	return b - a >= MIN_VIDEO_CUT ? { from: a, to: b } : undefined;
}

/** A crop inside the picture; undefined for none, a full-frame one or junk. */
export function normalizeVideoCrop(value: unknown): IVideoCrop | undefined {
	const raw = value as Partial<IVideoCrop> | undefined | null;
	if (!raw || typeof raw !== 'object' || ![raw.x, raw.y, raw.w, raw.h].every(part => typeof part === 'number' && Number.isFinite(part))) {
		return undefined;
	}
	const x = clamp(raw.x!, 0, 1 - MIN_VIDEO_CROP);
	const y = clamp(raw.y!, 0, 1 - MIN_VIDEO_CROP);
	const w = clamp(raw.w!, MIN_VIDEO_CROP, 1 - x);
	const h = clamp(raw.h!, MIN_VIDEO_CROP, 1 - y);
	if (x < 0.0005 && y < 0.0005 && w > 0.9995 && h > 0.9995) {
		return undefined;
	}
	const fine = (part: number) => Math.round(part * 10000) / 10000;
	return { x: fine(x), y: fine(y), w: fine(w), h: fine(h) };
}

/**
 * An edit from storage or from an agent, made safe: ranges clamped to the video and ordered, empty
 * ones dropped, overlapping removed ranges merged, at most {@link MAX_VIDEO_CUTS} cuts.
 */
export function normalizeVideoEdit(value: unknown, duration = 0): IVideoEdit {
	const raw = value as { cuts?: unknown; splits?: unknown; crop?: unknown; muted?: unknown } | undefined | null;
	if (!raw || typeof raw !== 'object') {
		return EMPTY_VIDEO_EDIT;
	}
	const cuts: IVideoCut[] = [];
	const seen = new Set<string>();
	for (const item of Array.isArray(raw.cuts) ? raw.cuts : []) {
		const cut = item as Partial<IVideoCut> | undefined | null;
		const range = cut && typeof cut === 'object' ? clampVideoRange(Number(cut.from), Number(cut.to), duration) : undefined;
		if (!cut || !range) {
			continue;
		}
		let id = typeof cut.id === 'string' && cut.id && !seen.has(cut.id) ? cut.id : '';
		for (let n = cuts.length + 1; !id || seen.has(id); n++) {
			id = `cut-${n}`;
		}
		seen.add(id);
		const reason = cleanReason(cut.reason);
		cuts.push({ id, ...range, source: cut.source === 'agent' ? 'agent' : 'user', ...(reason ? { reason } : {}), state: cut.state === 'suggested' ? 'suggested' : 'removed' });
		if (cuts.length >= MAX_VIDEO_CUTS) {
			break;
		}
	}
	const crop = normalizeVideoCrop(raw.crop);
	return finish({
		cuts,
		splits: (Array.isArray(raw.splits) ? raw.splits : []).filter((split): split is number => typeof split === 'number' && Number.isFinite(split)),
		...(crop ? { crop } : {}),
		...(raw.muted === true ? { muted: true } : {}),
	}, duration);
}

/** Merges removed ranges that touch, orders the cuts, and keeps only the splits still inside kept video. */
function finish(edit: IVideoEdit, duration: number): IVideoEdit {
	const removed = edit.cuts.filter(cut => cut.state === 'removed').sort((a, b) => a.from - b.from || a.to - b.to);
	const merged: IVideoCut[] = [];
	for (const cut of removed) {
		const last = merged[merged.length - 1];
		if (last && cut.from <= last.to + 0.0005) {
			// One block on the timeline; it keeps the first one's id, and says an agent proposed it if any part was.
			const reason = last.reason ?? cut.reason;
			merged[merged.length - 1] = { id: last.id, from: last.from, to: Math.max(last.to, cut.to), source: last.source === 'agent' || cut.source === 'agent' ? 'agent' : 'user', ...(reason ? { reason } : {}), state: 'removed' };
		} else {
			merged.push(cut);
		}
	}
	const suggested = edit.cuts.filter(cut => cut.state === 'suggested').sort((a, b) => a.from - b.from || a.to - b.to);
	const end = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
	const splits = [...new Set((edit.splits ?? []).map(round))]
		.filter(split => split > MIN_VIDEO_CUT && split < end - MIN_VIDEO_CUT && !merged.some(cut => split > cut.from - MIN_VIDEO_CUT && split < cut.to + MIN_VIDEO_CUT))
		.sort((a, b) => a - b);
	const cuts = [...merged, ...suggested].sort((a, b) => a.from - b.from || a.to - b.to).slice(0, MAX_VIDEO_CUTS);
	return {
		cuts,
		...(splits.length ? { splits } : {}),
		...(edit.crop ? { crop: edit.crop } : {}),
		...(edit.muted ? { muted: true } : {}),
	};
}

//#endregion

//#region Changing an edit

function newCutId(edit: IVideoEdit): string {
	const ids = new Set(edit.cuts.map(cut => cut.id));
	for (let n = edit.cuts.length + 1; ; n++) {
		if (!ids.has(`cut-${n}`)) {
			return `cut-${n}`;
		}
	}
}

/** Leaves `from`..`to` out of the result. Suggestions it covers whole are taken as accepted. */
export function removeVideoRange(edit: IVideoEdit, from: number, to: number, duration: number, source: 'user' | 'agent' = 'user', reason?: string): IVideoEdit {
	const range = clampVideoRange(from, to, duration);
	if (!range) {
		return edit;
	}
	const text = cleanReason(reason);
	const rest = edit.cuts.filter(cut => !(cut.state === 'suggested' && cut.from >= range.from - 0.0005 && cut.to <= range.to + 0.0005));
	return finish({ ...edit, cuts: [...rest, { id: newCutId(edit), ...range, source, ...(text ? { reason: text } : {}), state: 'removed' }] }, duration);
}

/** Brings `from`..`to` back: removed ranges are shortened, split or dropped around it. */
export function restoreVideoRange(edit: IVideoEdit, from: number, to: number, duration: number): IVideoEdit {
	const range = clampVideoRange(from, to, duration);
	if (!range) {
		return edit;
	}
	const cuts: IVideoCut[] = [];
	let extra = 0;
	for (const cut of edit.cuts) {
		if (cut.state !== 'removed' || cut.to <= range.from || cut.from >= range.to) {
			cuts.push(cut);
			continue;
		}
		if (range.from - cut.from >= MIN_VIDEO_CUT) {
			cuts.push({ ...cut, to: range.from });
		}
		if (cut.to - range.to >= MIN_VIDEO_CUT) {
			cuts.push({ ...cut, id: range.from - cut.from >= MIN_VIDEO_CUT ? `${cut.id}-${++extra}` : cut.id, from: range.to });
		}
	}
	return finish({ ...edit, cuts }, duration);
}

/** Brings a removed range back, or drops a suggestion. */
export function restoreVideoCut(edit: IVideoEdit, id: string, duration: number): IVideoEdit {
	return edit.cuts.some(cut => cut.id === id) ? finish({ ...edit, cuts: edit.cuts.filter(cut => cut.id !== id) }, duration) : edit;
}

/** A suggestion the user took: it becomes a removed range. */
export function acceptVideoCut(edit: IVideoEdit, id: string, duration: number): IVideoEdit {
	if (!edit.cuts.some(cut => cut.id === id && cut.state === 'suggested')) {
		return edit;
	}
	return finish({ ...edit, cuts: edit.cuts.map(cut => cut.id === id ? { ...cut, state: 'removed' as const } : cut) }, duration);
}

/** A suggestion the user turned down: it goes away. */
export function rejectVideoCut(edit: IVideoEdit, id: string, duration: number): IVideoEdit {
	return edit.cuts.some(cut => cut.id === id && cut.state === 'suggested') ? restoreVideoCut(edit, id, duration) : edit;
}

export function acceptAllVideoCuts(edit: IVideoEdit, duration: number): IVideoEdit {
	return edit.cuts.some(cut => cut.state === 'suggested') ? finish({ ...edit, cuts: edit.cuts.map(cut => ({ ...cut, state: 'removed' as const })) }, duration) : edit;
}

export function dismissAllVideoCuts(edit: IVideoEdit, duration: number): IVideoEdit {
	return edit.cuts.some(cut => cut.state === 'suggested') ? finish({ ...edit, cuts: edit.cuts.filter(cut => cut.state !== 'suggested') }, duration) : edit;
}

/** An agent's new suggestions take the place of its earlier ones the user has not decided on. */
export function suggestVideoCuts(edit: IVideoEdit, ranges: readonly { readonly from: number; readonly to: number; readonly reason?: string }[], duration: number): IVideoEdit {
	const kept = edit.cuts.filter(cut => !(cut.state === 'suggested' && cut.source === 'agent'));
	const ids = new Set(kept.map(cut => cut.id));
	const added: IVideoCut[] = [];
	let n = 0;
	for (const item of ranges) {
		const range = clampVideoRange(item.from, item.to, duration);
		if (!range || kept.length + added.length >= MAX_VIDEO_CUTS) {
			continue;
		}
		let id: string;
		do {
			id = `suggest-${++n}`;
		} while (ids.has(id));
		ids.add(id);
		const reason = cleanReason(item.reason);
		added.push({ id, ...range, source: 'agent', ...(reason ? { reason } : {}), state: 'suggested' });
	}
	return finish({ ...edit, cuts: [...kept, ...added] }, duration);
}

/** Splits the kept video at `time`, so the part on either side can be selected. Nothing happens inside a removed range or at an edge. */
export function splitVideoAt(edit: IVideoEdit, time: number, duration: number): IVideoEdit {
	const at = round(time);
	const inside = videoSegments(edit, duration).some(segment => at - segment.from >= MIN_VIDEO_CUT && segment.to - at >= MIN_VIDEO_CUT);
	return inside ? finish({ ...edit, splits: [...(edit.splits ?? []), at] }, duration) : edit;
}

export function setVideoCrop(edit: IVideoEdit, crop: IVideoCrop | undefined): IVideoEdit {
	const next = normalizeVideoCrop(crop);
	const { crop: _old, ...rest } = edit;
	return next ? { ...rest, crop: next } : rest;
}

export function setVideoMuted(edit: IVideoEdit, muted: boolean): IVideoEdit {
	const { muted: _old, ...rest } = edit;
	return muted ? { ...rest, muted: true } : rest;
}

//#endregion

//#region What is left, and where a time lands

export function removedVideoRanges(edit: IVideoEdit): readonly IVideoCut[] {
	return edit.cuts.filter(cut => cut.state === 'removed');
}

export function suggestedVideoCuts(edit: IVideoEdit): readonly IVideoCut[] {
	return edit.cuts.filter(cut => cut.state === 'suggested');
}

/** The parts of the source the result is made of, in order. */
export function keptSegments(edit: IVideoEdit, duration: number): IVideoRange[] {
	const kept: IVideoRange[] = [];
	let at = 0;
	for (const cut of removedVideoRanges(edit)) {
		const from = clamp(cut.from, 0, duration);
		if (from - at >= MIN_VIDEO_CUT) {
			kept.push({ from: round(at), to: round(from) });
		}
		at = Math.max(at, clamp(cut.to, 0, duration));
	}
	if (duration - at >= MIN_VIDEO_CUT) {
		kept.push({ from: round(at), to: round(duration) });
	}
	return kept;
}

/** The kept parts, cut again at each split: what the timeline lets the user select. */
export function videoSegments(edit: IVideoEdit, duration: number): IVideoRange[] {
	const segments: IVideoRange[] = [];
	for (const kept of keptSegments(edit, duration)) {
		let at = kept.from;
		for (const split of edit.splits ?? []) {
			if (split - at >= MIN_VIDEO_CUT && kept.to - split >= MIN_VIDEO_CUT) {
				segments.push({ from: at, to: split });
				at = split;
			}
		}
		segments.push({ from: at, to: kept.to });
	}
	return segments;
}

export function editedDuration(edit: IVideoEdit, duration: number): number {
	return round(keptSegments(edit, duration).reduce((sum, segment) => sum + segment.to - segment.from, 0));
}

/** Where a time of the source lands in the result; a time inside a removed range lands where the range was. */
export function sourceToEditedTime(edit: IVideoEdit, duration: number, time: number): number {
	let edited = 0;
	for (const segment of keptSegments(edit, duration)) {
		if (time <= segment.from) {
			break;
		}
		edited += Math.min(time, segment.to) - segment.from;
	}
	return round(edited);
}

/** The time of the source that plays at `time` of the result. */
export function editedToSourceTime(edit: IVideoEdit, duration: number, time: number): number {
	const kept = keptSegments(edit, duration);
	let left = Math.max(0, time);
	for (const segment of kept) {
		const length = segment.to - segment.from;
		if (left <= length) {
			return round(segment.from + left);
		}
		left -= length;
	}
	return kept.length ? kept[kept.length - 1].to : 0;
}

/**
 * Where playback at `time` of the source goes on: `time` itself in kept video, the end of the
 * removed range it is in, or undefined when nothing is left to play.
 */
export function nextKeptTime(edit: IVideoEdit, duration: number, time: number): number | undefined {
	for (const segment of keptSegments(edit, duration)) {
		if (time < segment.from) {
			return segment.from;
		}
		// The last frame before a cut already belongs to it: a player there never reaches `to`.
		if (time < segment.to - 0.001) {
			return time;
		}
	}
	return undefined;
}

//#endregion

//#region Undo and redo

export interface IVideoEditHistory {
	readonly past: readonly IVideoEdit[];
	readonly present: IVideoEdit;
	readonly future: readonly IVideoEdit[];
}

export function videoEditHistory(present: IVideoEdit): IVideoEditHistory {
	return { past: [], present, future: [] };
}

function sameEdit(a: IVideoEdit, b: IVideoEdit): boolean {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** A change: the state before it can be come back to, and what was undone before is forgotten. */
export function pushVideoEdit(history: IVideoEditHistory, next: IVideoEdit): IVideoEditHistory {
	if (sameEdit(history.present, next)) {
		return history;
	}
	return { past: [...history.past, history.present].slice(-MAX_HISTORY), present: next, future: [] };
}

export function undoVideoEdit(history: IVideoEditHistory): IVideoEditHistory {
	if (!history.past.length) {
		return history;
	}
	return { past: history.past.slice(0, -1), present: history.past[history.past.length - 1], future: [history.present, ...history.future] };
}

export function redoVideoEdit(history: IVideoEditHistory): IVideoEditHistory {
	if (!history.future.length) {
		return history;
	}
	return { past: [...history.past, history.present], present: history.future[0], future: history.future.slice(1) };
}

//#endregion

//#region Export

/** What the export needs to know about the source. */
export interface IVideoExportFacts {
	readonly duration: number;
	readonly width: number;
	readonly height: number;
	readonly hasAudio: boolean;
}

/** The crop in the source's pixels: even sizes (H.264 needs them), inside the picture. */
export function cropPixels(crop: IVideoCrop, width: number, height: number): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
	const even = (value: number, max: number) => clamp(Math.round(value / 2) * 2, 2, Math.max(2, max - max % 2));
	const w = even(crop.w * width, width);
	const h = even(crop.h * height, height);
	return { w, h, x: clamp(Math.round(crop.x * width), 0, Math.max(0, width - w)), y: clamp(Math.round(crop.y * height), 0, Math.max(0, height - h)) };
}

function seconds(value: number): string {
	return String(round(value));
}

/**
 * The ffmpeg arguments that write the edit to `dst`: each kept part trimmed and reset to start at
 * zero, joined by `concat`, then cropped; sound follows the same cuts, or is left out when muted or
 * absent. Re-encoded (H.264 crf 18, AAC 192k), since a cut is rarely on a key frame.
 */
export function ffmpegExportArgs(edit: IVideoEdit, facts: IVideoExportFacts, src: string, dst: string): { readonly args: readonly string[]; readonly duration: number } | { readonly error: string } {
	if (!(facts.duration > 0)) {
		return { error: 'The video does not say how long it is, so it cannot be cut here.' };
	}
	const kept = keptSegments(edit, facts.duration);
	if (!kept.length) {
		return { error: 'Everything is cut: nothing is left to export. Restore a part first.' };
	}
	const audio = facts.hasAudio && !edit.muted;
	const filters: string[] = [];
	kept.forEach((segment, index) => {
		filters.push(`[0:v:0]trim=start=${seconds(segment.from)}:end=${seconds(segment.to)},setpts=PTS-STARTPTS[v${index}]`);
		if (audio) {
			filters.push(`[0:a:0]atrim=start=${seconds(segment.from)}:end=${seconds(segment.to)},asetpts=PTS-STARTPTS[a${index}]`);
		}
	});
	filters.push(`${kept.map((_, index) => `[v${index}]${audio ? `[a${index}]` : ''}`).join('')}concat=n=${kept.length}:v=1:a=${audio ? 1 : 0}[vcat]${audio ? '[aout]' : ''}`);
	if (edit.crop && facts.width > 0 && facts.height > 0) {
		const box = cropPixels(edit.crop, facts.width, facts.height);
		filters.push(`[vcat]crop=${box.w}:${box.h}:${box.x}:${box.y}[vout]`);
	} else {
		// An odd width or height cannot be encoded as yuv420p: the last pixel row or column goes.
		filters.push('[vcat]scale=trunc(iw/2)*2:trunc(ih/2)*2[vout]');
	}
	return {
		duration: editedDuration(edit, facts.duration),
		args: [
			'-hide_banner', '-y', '-i', src,
			'-filter_complex', filters.join(';'),
			'-map', '[vout]',
			...(audio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
			'-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
			'-movflags', '+faststart',
			dst,
		],
	};
}

/** `clip.mov` -> `clip.edit.mp4`, then `clip.edit-2.mp4`...: an export never takes the source's name. */
export function videoExportPath(src: string, attempt = 1): string {
	const slash = Math.max(src.lastIndexOf('/'), src.lastIndexOf('\\'));
	const folder = src.slice(0, slash + 1);
	const name = src.slice(slash + 1);
	const stem = (name.replace(/\.[^.]+$/, '') || 'video').replace(/\.edit(?:-\d+)?$/, '');
	return `${folder}${stem}.edit${attempt > 1 ? `-${attempt}` : ''}.mp4`;
}

/** Seconds done, from what `ffmpeg -progress pipe:1` printed so far; undefined before its first report. */
export function parseFfmpegProgress(output: string): { readonly seconds: number; readonly done: boolean } | undefined {
	let found: number | undefined;
	for (const match of output.matchAll(/^out_time_(?:us|ms)=(\d+)\s*$/gm)) {
		// Both keys count microseconds (out_time_ms is misnamed in ffmpeg).
		found = Number(match[1]) / 1_000_000;
	}
	const done = /^progress=end\s*$/m.test(output);
	return found === undefined && !done ? undefined : { seconds: found ?? 0, done };
}

//#endregion

//#region The agents' tools

export const VIDEO_SUGGEST_CUTS_TOOL_NAME = 'video_suggest_cuts';
export const VIDEO_EDIT_READ_TOOL_NAME = 'video_edit_read';
export const VIDEO_EDIT_APPLY_TOOL_NAME = 'video_edit_apply';

export const VIDEO_EDIT_TOOL_NAMES = [VIDEO_SUGGEST_CUTS_TOOL_NAME, VIDEO_EDIT_READ_TOOL_NAME, VIDEO_EDIT_APPLY_TOOL_NAME] as const;

export function isVideoEditToolName(name: string): boolean {
	return (VIDEO_EDIT_TOOL_NAMES as readonly string[]).includes(name);
}

const TIME_DESCRIPTION = 'seconds or a timestamp: 12.5, "0:05", "12.5s", "1:02:03"';
const RANGE_ITEM = {
	type: 'object',
	properties: {
		from: { type: ['string', 'number'], description: `Start of the part, ${TIME_DESCRIPTION}.` },
		to: { type: ['string', 'number'], description: 'End of the part, the same way.' },
		reason: { type: 'string', description: 'A few words the user sees on the timeline: "dead air", "repeats the intro", "mic bump".' },
	},
	required: ['from', 'to'],
};

export const VIDEO_EDIT_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: VIDEO_SUGGEST_CUTS_TOOL_NAME,
		title: 'Suggesting cuts',
		group: 'image',
		description: [
			'Propose parts of a video to cut. Volt opens the video in its video tab and draws each part in red on the timeline with your reason; the user removes or keeps each with a click (or all at once). Nothing is changed in the file.',
			'Use it when asked what to cut, trim or tighten (dead air, repeats, mistakes, slow starts), after looking at the video with media_inspect. Your new suggestions replace your earlier ones the user has not decided on.',
			'You are not told what the user decided: call video_edit_read when you need the current state.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'The video file: absolute, or relative to the project.' },
				cuts: { type: 'array', items: RANGE_ITEM, description: 'The parts to cut, at most 100, each with a short reason.' },
				note: { type: 'string', description: 'Optional: one line about the suggestions as a whole.' },
			},
			required: ['path', 'cuts'],
		},
	},
	{
		name: VIDEO_EDIT_READ_TOOL_NAME,
		title: 'Reading video edit',
		group: 'image',
		description: 'The current edit of a video in Volt\'s video tab: the removed ranges (and who proposed them), your suggestions the user has not decided on, the crop, whether sound is muted, the source and resulting durations, and the exact kept segments in seconds, so you can render it yourself or reason about it.',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The video file: absolute, or relative to the project.' } }, required: ['path'] },
	},
	{
		name: VIDEO_EDIT_APPLY_TOOL_NAME,
		title: 'Editing video',
		group: 'image',
		description: [
			'Edit a video directly when the user asked for the edit ("cut the first 3 seconds", "crop to 9:16", "mute it"): remove parts, restore parts, set or clear the crop, mute or unmute. The edit is a list kept by Volt and shown on the video tab\'s timeline, where the user can undo it; the source file is never changed.',
			'With `export: true` Volt also writes the result with ffmpeg to `<name>.edit.mp4` beside the source (never over it) and returns the new file\'s path.',
			'To propose cuts for the user to decide on, use video_suggest_cuts instead.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'The video file: absolute, or relative to the project.' },
				remove: { type: 'array', items: RANGE_ITEM, description: 'Parts to leave out of the result.' },
				restore: { type: 'array', items: { type: 'object', properties: { from: RANGE_ITEM.properties.from, to: RANGE_ITEM.properties.to }, required: ['from', 'to'] }, description: 'Parts to bring back.' },
				crop: { type: ['object', 'null'], properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, description: 'The part of the picture to keep, each value 0..1 of the width or height (x, y: top left corner). For 9:16 out of a 1920x1080 video: {"x":0.3418,"y":0,"w":0.3164,"h":1}. null clears the crop.' },
				muted: { type: 'boolean', description: 'True: the result has no sound. False: it has the source\'s sound again.' },
				export: { type: 'boolean', description: 'Also write the edited video to a new file and return its path. Can take a while for a long video.' },
			},
			required: ['path'],
		},
	},
];

export interface IVideoRangeInput {
	readonly from: number;
	readonly to: number;
	readonly reason?: string;
}

/** An agent's list of ranges, with its timestamps read. */
export function parseVideoRanges(value: unknown, name: string, max: number): readonly IVideoRangeInput[] | { readonly error: string } {
	if (value === undefined || value === null) {
		return [];
	}
	if (!Array.isArray(value)) {
		return { error: `\`${name}\` must be a list of { from, to } parts.` };
	}
	if (value.length > max) {
		return { error: `\`${name}\` takes at most ${max} parts.` };
	}
	const ranges: IVideoRangeInput[] = [];
	for (const [index, item] of value.entries()) {
		const raw = item as { from?: unknown; to?: unknown; start?: unknown; end?: unknown; reason?: unknown } | null;
		const from = raw && typeof raw === 'object' ? parseMediaTimestamp(raw.from ?? raw.start) : undefined;
		const to = raw && typeof raw === 'object' ? parseMediaTimestamp(raw.to ?? raw.end) : undefined;
		if (from === undefined || to === undefined) {
			return { error: `\`${name}\` item ${index + 1} needs \`from\` and \`to\` as times, like 12.5, "0:05" or "1:02:03".` };
		}
		if (to <= from) {
			return { error: `\`${name}\` item ${index + 1}: \`to\` (${formatMediaTimestamp(to)}) must be after \`from\` (${formatMediaTimestamp(from)}).` };
		}
		const reason = cleanReason(raw!.reason);
		ranges.push({ from, to, ...(reason ? { reason } : {}) });
	}
	return ranges;
}

export interface IVideoEditApplyArgs {
	readonly remove: readonly IVideoRangeInput[];
	readonly restore: readonly IVideoRangeInput[];
	/** undefined: leave the crop as it is; null: clear it. */
	readonly crop: IVideoCrop | null | undefined;
	readonly muted: boolean | undefined;
	readonly export: boolean;
}

export function parseVideoEditApplyArgs(args: Readonly<Record<string, unknown>>): IVideoEditApplyArgs | { readonly error: string } {
	const remove = parseVideoRanges(args.remove, 'remove', MAX_VIDEO_CUTS);
	if ('error' in remove) {
		return remove;
	}
	const restore = parseVideoRanges(args.restore, 'restore', MAX_VIDEO_CUTS);
	if ('error' in restore) {
		return restore;
	}
	let crop: IVideoCrop | null | undefined;
	if (args.crop === null) {
		crop = null;
	} else if (args.crop !== undefined) {
		const raw = args.crop as Partial<IVideoCrop>;
		const valid = raw && typeof raw === 'object' && [raw.x, raw.y, raw.w, raw.h].every(part => typeof part === 'number' && Number.isFinite(part) && part >= 0 && part <= 1) && raw.w! > 0 && raw.h! > 0;
		if (!valid) {
			return { error: '`crop` is { x, y, w, h }, each a number from 0 to 1 (a part of the picture\'s width or height), or null to clear it.' };
		}
		// A full-frame crop is no crop.
		crop = normalizeVideoCrop(raw) ?? null;
	}
	const muted = typeof args.muted === 'boolean' ? args.muted : undefined;
	const exported = args.export === true;
	if (!remove.length && !restore.length && crop === undefined && muted === undefined && !exported) {
		return { error: 'Nothing to do: pass `remove`, `restore`, `crop`, `muted` or `export`.' };
	}
	return { remove, restore, crop, muted, export: exported };
}

/** One call's changes on an edit: restores first, then removals, crop and sound. */
export function applyVideoEditArgs(edit: IVideoEdit, args: IVideoEditApplyArgs, duration: number): IVideoEdit {
	let next = edit;
	for (const range of args.restore) {
		next = restoreVideoRange(next, range.from, range.to, duration);
	}
	for (const range of args.remove) {
		next = removeVideoRange(next, range.from, range.to, duration, 'agent', range.reason);
	}
	if (args.crop !== undefined) {
		next = setVideoCrop(next, args.crop ?? undefined);
	}
	if (args.muted !== undefined) {
		next = setVideoMuted(next, args.muted);
	}
	return next;
}

function rangeText(range: IVideoRange): string {
	return `${seconds(range.from)}-${seconds(range.to)} s (${formatMediaTimestamp(range.from)} to ${formatMediaTimestamp(range.to)})`;
}

/** An edit as video_edit_read tells it. */
export function describeVideoEdit(path: string, edit: IVideoEdit, facts: Pick<IVideoExportFacts, 'duration' | 'width' | 'height'>): string {
	const removed = removedVideoRanges(edit);
	const suggested = suggestedVideoCuts(edit);
	const kept = keptSegments(edit, facts.duration);
	const lines = [`${path}: source ${seconds(facts.duration)} s (${formatMediaTimestamp(facts.duration)}), result ${seconds(editedDuration(edit, facts.duration))} s.`];
	lines.push(removed.length
		? `Removed (${removed.length}):\n${removed.map(cut => `- ${rangeText(cut)}, by ${cut.source === 'agent' ? 'an agent' : 'the user'}${cut.reason ? `: ${cut.reason}` : ''}`).join('\n')}`
		: 'Nothing is removed.');
	if (suggested.length) {
		lines.push(`Suggested, not decided by the user yet (${suggested.length}):\n${suggested.map(cut => `- ${rangeText(cut)}${cut.reason ? `: ${cut.reason}` : ''}`).join('\n')}`);
	}
	if (edit.crop) {
		const box = facts.width > 0 && facts.height > 0 ? cropPixels(edit.crop, facts.width, facts.height) : undefined;
		lines.push(`Crop: x ${edit.crop.x}, y ${edit.crop.y}, w ${edit.crop.w}, h ${edit.crop.h} of the picture${box ? ` (${box.w}x${box.h} px at ${box.x},${box.y} of ${facts.width}x${facts.height})` : ''}.`);
	} else {
		lines.push('No crop.');
	}
	lines.push(edit.muted ? 'Sound: muted.' : 'Sound: as in the source.');
	lines.push(`Kept segments of the source, in order (seconds): ${kept.length ? kept.map(segment => `${seconds(segment.from)}-${seconds(segment.to)}`).join(', ') : 'none'}.`);
	return lines.join('\n');
}

//#endregion
