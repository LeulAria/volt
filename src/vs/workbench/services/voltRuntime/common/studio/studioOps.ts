/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStudioAsset, IStudioClip, IStudioCrop, IStudioEffect, IStudioEffectInfo, IStudioKeyframe, IStudioMarker, IStudioMaster, IStudioProject, IStudioText, IStudioTrack, IStudioTransform, IStudioTransition, STUDIO_EFFECTS, STUDIO_IDENTITY_TRANSFORM, STUDIO_KEYFRAME_PROPS, STUDIO_TRANSITIONS, StudioAssetKind, studioClipEnd, StudioEase, StudioEffectType, StudioKeyframeProp, studioKeyframeValue, StudioKeyframes, StudioOrigin, studioTrackClips, StudioTrackKind, StudioTransitionType } from './studioProject.js';

/**
 * Studio's operations: the only way a project changes. A person dragging a clip and an agent
 * calling a tool both end as one of these, applied by `applyStudioOp`, which checks it and returns
 * the next project (the old one is never touched). The catalog below is what agents read to learn
 * what they can do, and what the tool checks their calls against.
 */
export interface IStudioOpInfo {
	readonly summary: string;
	/** Field name to what it is; a `?` after the type marks it optional. */
	readonly fields: Readonly<Record<string, string>>;
}

export const STUDIO_OPS = {
	set_project: { summary: 'Rename the project or change its frame.', fields: { name: 'string?', width: 'px?', height: 'px?', fps: 'number?', background: 'color? (#rrggbb)' } },
	add_asset: { summary: 'Bring a media file into the project so clips can use it.', fields: { path: 'file path', kind: 'video|audio|image', id: 'string?', name: 'string?', duration: 'seconds?', width: 'px?', height: 'px?', fps: 'number?', hasAudio: 'boolean?', codec: 'string?', channels: 'number?', sampleRate: 'Hz?', size: 'bytes?', origin: 'imported|generated?', provenance: '{tool, model, prompt, from}?' } },
	remove_asset: { summary: 'Drop an asset no clip uses.', fields: { id: 'asset id' } },
	add_track: { summary: 'Add a track. Video tracks stack: a later one draws over an earlier one.', fields: { kind: 'video|audio|text|overlay', id: 'string?', name: 'string?', index: 'position from the bottom?' } },
	remove_track: { summary: 'Remove a track and its clips.', fields: { id: 'track id' } },
	update_track: { summary: 'Rename, mute, solo, hide, lock, group or reorder a track, or set its fader and pan.', fields: { id: 'track id', name: 'string?', muted: 'boolean?', solo: 'boolean?', hidden: 'boolean?', locked: 'boolean?', volume: '0-2?', pan: '-1..1?', group: 'string, or null for none?', index: 'position from the bottom?' } },
	add_clip: { summary: 'Place a stretch of an asset, or a text, on a track.', fields: { track: 'track id', asset: 'asset id (omit for text)', text: 'string (text clip)?', start: 'timeline seconds? (default: after the track\'s last clip)', duration: 'seconds? (default: the rest of the asset, 4 for text and images)', in: 'seconds into the asset?', speed: 'number?', volume: '0-2?', label: 'string?', id: 'string?' } },
	remove_clip: { summary: 'Remove a clip; with ripple, later clips on its track move up to close the gap.', fields: { id: 'clip id', ripple: 'boolean?' } },
	move_clip: { summary: 'Move a clip in time, to another track, or both.', fields: { id: 'clip id', start: 'timeline seconds?', track: 'track id?' } },
	trim_clip: { summary: 'Move a clip\'s start or end edge; the media under it stays in place.', fields: { id: 'clip id', start: 'new timeline start?', end: 'new timeline end?' } },
	split_clip: { summary: 'Cut a clip in two at a timeline time.', fields: { id: 'clip id', at: 'timeline seconds', newId: 'id for the second half?' } },
	duplicate_clip: { summary: 'Copy a clip (default: right after it).', fields: { id: 'clip id', start: 'timeline seconds?', track: 'track id?', newId: 'string?' } },
	set_clip: { summary: 'Change a clip\'s speed, volume, pan, audio fades, group or label.', fields: { id: 'clip id', speed: '0.1-16?', volume: '0-2?', pan: '-1..1?', audioFadeIn: 'seconds?', audioFadeOut: 'seconds?', group: 'string, or null for none?', label: 'string?' } },
	set_transform: { summary: 'Position, scale, rotate, flip, fade or crop a clip in the frame.', fields: { id: 'clip id', x: '-1..1 (0 centre)?', y: '-1..1?', scale: 'number (1 fits the frame)?', rotate: 'degrees?', opacity: '0-1?', flipH: 'boolean?', flipV: 'boolean?', crop: '{x,y,w,h} 0-1, or null to clear?' } },
	add_effect: { summary: 'Add a picture or sound effect to a clip (studio_capabilities lists them).', fields: { clip: 'clip id', effect: 'effect type', params: 'numbers for the effect?', file: 'a .cube file (lut)?', index: 'position in the stack?', id: 'string?' } },
	update_effect: { summary: 'Change an effect\'s numbers or switch it off.', fields: { clip: 'clip id', id: 'effect id', params: 'numbers?', off: 'boolean?' } },
	remove_effect: { summary: 'Remove an effect from a clip.', fields: { clip: 'clip id', id: 'effect id' } },
	move_effect: { summary: 'Reorder a clip\'s effects: they apply in order.', fields: { clip: 'clip id', id: 'effect id', index: 'new position, 0 first' } },
	set_keyframes: { summary: 'Animate a clip\'s x, y, scale, rotate, opacity or volume over its length: the whole list of keys for one property, or null to clear it.', fields: { id: 'clip id', prop: 'x|y|scale|rotate|opacity|volume', keys: '[{t: seconds from the clip\'s start, value, ease?: linear|in|out|inOut|hold}], or null' } },
	set_transition: { summary: 'How a clip comes in or leaves: dissolve, fade, wipeLeft/Right/Up/Down, slideLeft/Right/Up/Down, zoom; null removes it.', fields: { id: 'clip id', edge: 'in|out', transition: 'transition type, or null', duration: 'seconds? (default 0.5)', ease: 'linear|in|out|inOut? (default inOut)' } },
	ripple_trim: { summary: 'Move a clip\'s start or end edge and shift everything after it on its track by the same amount, so no gap opens or closes over.', fields: { id: 'clip id', start: 'new timeline start?', end: 'new timeline end?' } },
	roll_edit: { summary: 'Move the cut between a clip and the one right after it on its track: one gets longer, the other shorter, nothing else moves.', fields: { id: 'the earlier clip\'s id', at: 'the cut\'s new timeline time' } },
	slip_clip: { summary: 'Keep a clip where it is and as long as it is, and shift which part of its media it shows.', fields: { id: 'clip id', by: 'seconds of media, + later' } },
	slide_clip: { summary: 'Move a clip between its neighbours on the track: the one before gets longer or shorter at its end, the one after at its start.', fields: { id: 'clip id', by: 'seconds, + later' } },
	set_text: { summary: 'Change a text clip\'s words or look.', fields: { id: 'clip id', content: 'string?', size: 'fraction of frame height (0.02-0.5)?', color: 'color?', background: 'color, or null for none?', font: 'string?', bold: 'boolean?', align: 'left|center|right?' } },
	add_marker: { summary: 'Leave a note at a time.', fields: { at: 'timeline seconds', label: 'string', color: 'color?', note: 'string?', duration: 'seconds?', id: 'string?' } },
	update_marker: { summary: 'Move, rename, recolour or annotate a marker.', fields: { id: 'marker id', at: 'timeline seconds?', label: 'string?', color: 'color?', note: 'string?', duration: 'seconds, 0 for a point?' } },
	remove_marker: { summary: 'Remove a marker.', fields: { id: 'marker id' } },
	update_asset: { summary: 'Point an asset at another file (relink missing media) or rename it.', fields: { id: 'asset id', path: 'file path?', name: 'string?', duration: 'seconds?', width: 'px?', height: 'px?', fps: 'number?', hasAudio: 'boolean?', codec: 'string?', channels: 'number?', sampleRate: 'Hz?', size: 'bytes?' } },
	set_master: { summary: 'The mix bus: its volume, a loudness target for the export in LUFS (-14 for social video; null for none), and a true-peak limiter.', fields: { volume: '0-2?', loudness: 'LUFS -30..-8, or null?', limiter: 'boolean?' } },
	remove_range: { summary: 'Cut a stretch of time out of every unlocked track; with ripple, what follows moves up.', fields: { from: 'timeline seconds', to: 'timeline seconds', ripple: 'boolean? (default true)' } },
} as const satisfies Record<string, IStudioOpInfo>;

export type StudioOpType = keyof typeof STUDIO_OPS;

/** An operation as it travels and is written down: its type and its fields (see STUDIO_OPS). */
export interface IStudioOp {
	readonly type: StudioOpType;
	readonly [field: string]: unknown;
}

export class StudioOpError extends Error { }

export interface IStudioOpContext {
	/** A fresh id for a thing the operation makes ("clip", "track", "asset", "fx", "marker"). */
	readonly newId: (prefix: string) => string;
	/** Who asks: sets where a new clip or asset is said to come from. */
	readonly origin: StudioOrigin;
}

export const MIN_CLIP_SECONDS = 1 / 120;
const TRACK_KINDS: readonly StudioTrackKind[] = ['video', 'audio', 'text', 'overlay'];
const ASSET_KINDS: readonly StudioAssetKind[] = ['video', 'audio', 'image'];

function fail(message: string): never {
	throw new StudioOpError(message);
}

function num(op: IStudioOp, field: string, min = -Infinity, max = Infinity): number | undefined {
	const raw = op[field];
	if (raw === undefined || raw === null) {
		return undefined;
	}
	const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		fail(`${op.type}: \`${field}\` must be a number.`);
	}
	if (value < min || value > max) {
		fail(`${op.type}: \`${field}\` must be between ${min} and ${max}.`);
	}
	return value;
}

function need(op: IStudioOp, field: string, min?: number, max?: number): number {
	return num(op, field, min, max) ?? fail(`${op.type}: give \`${field}\`.`);
}

function str(op: IStudioOp, field: string): string | undefined {
	const raw = op[field];
	return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function needStr(op: IStudioOp, field: string): string {
	return str(op, field) ?? fail(`${op.type}: give \`${field}\`.`);
}

function bool(op: IStudioOp, field: string): boolean | undefined {
	const raw = op[field];
	return typeof raw === 'boolean' ? raw : undefined;
}

function clipOf(project: IStudioProject, id: string, opType: string): IStudioClip {
	const clip = project.clips.find(candidate => candidate.id === id) ?? fail(`${opType}: there is no clip ${id}.`);
	if (project.tracks.find(track => track.id === clip.trackId)?.locked) {
		fail(`${opType}: clip ${id} is on a locked track.`);
	}
	return clip;
}

function trackOf(project: IStudioProject, id: string, opType: string): IStudioTrack {
	return project.tracks.find(track => track.id === id) ?? fail(`${opType}: there is no track ${id}.`);
}

function fresh(taken: readonly { readonly id: string }[], asked: string | undefined, prefix: string, context: IStudioOpContext, opType: string): string {
	if (asked === undefined) {
		return context.newId(prefix);
	}
	if (taken.some(item => item.id === asked)) {
		fail(`${opType}: the id ${asked} is taken.`);
	}
	return asked;
}

function replaceClip(project: IStudioProject, clip: IStudioClip): IStudioProject {
	return { ...project, clips: project.clips.map(candidate => candidate.id === clip.id ? clip : candidate) };
}

/** How much of its asset a clip may still use from `inPoint`, on the timeline. */
function roomLeft(asset: IStudioAsset | undefined, inPoint: number, speed: number): number {
	return asset?.duration === undefined ? Infinity : Math.max(0, (asset.duration - inPoint) / speed);
}

function parseCrop(raw: unknown, opType: string): IStudioCrop {
	const value = raw as Partial<IStudioCrop> | undefined;
	if (!value || [value.x, value.y, value.w, value.h].some(part => typeof part !== 'number' || !Number.isFinite(part))) {
		fail(`${opType}: \`crop\` is {x, y, w, h}, each 0 to 1.`);
	}
	const x = Math.min(1, Math.max(0, value.x!));
	const y = Math.min(1, Math.max(0, value.y!));
	const w = Math.min(1 - x, Math.max(0, value.w!));
	const h = Math.min(1 - y, Math.max(0, value.h!));
	if (w < 0.01 || h < 0.01) {
		fail(`${opType}: the crop is too small.`);
	}
	return { x, y, w, h };
}

function effectParams(type: StudioEffectType, raw: unknown, base: Readonly<Record<string, number>> | undefined, opType: string): Record<string, number> {
	const spec: Record<string, readonly [number, number, number]> = STUDIO_EFFECTS[type].params;
	const given = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	const params: Record<string, number> = {};
	for (const [name, [min, max, initial]] of Object.entries(spec)) {
		const value = given[name];
		if (value === undefined) {
			params[name] = base?.[name] ?? initial;
		} else if (typeof value !== 'number' || !Number.isFinite(value)) {
			fail(`${opType}: ${type}'s \`${name}\` must be a number from ${min} to ${max}.`);
		} else {
			params[name] = Math.min(max, Math.max(min, value));
		}
	}
	const unknown = Object.keys(given).filter(name => !(name in spec));
	if (unknown.length) {
		fail(`${opType}: ${type} takes ${Object.keys(spec).join(', ') || 'no numbers'}, not ${unknown.join(', ')}.`);
	}
	return params;
}

const EASES: readonly StudioEase[] = ['linear', 'in', 'out', 'inOut', 'hold'];
/** What a key of each property may hold. */
const KEY_RANGES: Readonly<Record<StudioKeyframeProp, readonly [number, number]>> = { x: [-2, 2], y: [-2, 2], scale: [0.01, 20], rotate: [-3600, 3600], opacity: [0, 1], volume: [0, 2] };
export const MAX_STUDIO_KEYS = 64;
export const STUDIO_DEFAULT_TRANSITION_SECONDS = 0.5;
/** Two clips this close on a track share a cut. */
const TOUCH_SECONDS = 0.002;

function micro(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

/** Whether a clip has a sound: media on an audio track, or a video that carries audio. */
export function studioClipSounds(project: Pick<IStudioProject, 'assets' | 'tracks'>, clip: IStudioClip): boolean {
	const asset = project.assets.find(candidate => candidate.id === clip.assetId);
	return !!asset && asset.kind !== 'image' && (asset.kind === 'audio' || asset.hasAudio !== false);
}

/** Whether a clip has a picture: anything not on an audio track. */
function clipShows(project: Pick<IStudioProject, 'tracks'>, clip: IStudioClip): boolean {
	return project.tracks.find(track => track.id === clip.trackId)?.kind !== 'audio';
}

function parseKeys(raw: unknown, prop: StudioKeyframeProp, duration: number, opType: string): IStudioKeyframe[] {
	if (!Array.isArray(raw)) {
		fail(`${opType}: \`keys\` is a list of { t, value, ease? }, or null to clear.`);
	}
	if (raw.length > MAX_STUDIO_KEYS) {
		fail(`${opType}: at most ${MAX_STUDIO_KEYS} keys for one property.`);
	}
	const [min, max] = KEY_RANGES[prop];
	const byTime = new Map<number, IStudioKeyframe>();
	for (const item of raw) {
		const key = item as Partial<IStudioKeyframe> | undefined;
		if (!key || typeof key.t !== 'number' || !Number.isFinite(key.t) || typeof key.value !== 'number' || !Number.isFinite(key.value)) {
			fail(`${opType}: each key is { t: seconds from the clip's start, value: number, ease? }.`);
		}
		if (key.ease !== undefined && !EASES.includes(key.ease)) {
			fail(`${opType}: \`ease\` is one of ${EASES.join(', ')}.`);
		}
		const t = micro(Math.min(duration, Math.max(0, key.t)));
		// Two keys at one time: the later one in the list wins.
		byTime.set(t, { t, value: Math.min(max, Math.max(min, key.value)), ...(key.ease && key.ease !== 'inOut' ? { ease: key.ease } : {}) });
	}
	return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/**
 * A key list cut to `from`..`to` (seconds into the clip) and counted from `from`. Where the list
 * runs over an edge, a key is put on that edge with the value the property has there, so the part
 * that is left moves as it did.
 */
function cutKeys(keys: readonly IStudioKeyframe[], from: number, to: number): IStudioKeyframe[] {
	const out: IStudioKeyframe[] = [];
	const before = keys.filter(key => key.t <= from + 1e-6);
	const after = keys.filter(key => key.t >= to - 1e-6);
	if (before.length) {
		const left = before[before.length - 1];
		out.push({ t: 0, value: studioKeyframeValue(keys, from)!, ...(left.ease ? { ease: left.ease } : {}) });
	}
	for (const key of keys) {
		if (key.t > from + 1e-6 && key.t < to - 1e-6) {
			out.push({ ...key, t: micro(key.t - from) });
		}
	}
	if (after.length) {
		out.push({ t: micro(to - from), value: studioKeyframeValue(keys, to)! });
	}
	return out;
}

function cutKeyframes(keyframes: StudioKeyframes | undefined, from: number, to: number): StudioKeyframes | undefined {
	if (!keyframes) {
		return undefined;
	}
	const next: Partial<Record<StudioKeyframeProp, readonly IStudioKeyframe[]>> = {};
	for (const prop of STUDIO_KEYFRAME_PROPS) {
		const keys = keyframes[prop];
		if (keys?.length) {
			next[prop] = cutKeys(keys, from, to);
		}
	}
	return Object.keys(next).length ? next : undefined;
}

/** The part of `clip` from timeline time `from` to `to` (inside it), keeping the media under it in place and its keys at their moments. */
function slice(clip: IStudioClip, from: number, to: number, id: string): IStudioClip {
	const whole = Math.abs(from - clip.start) < 1e-9 && Math.abs(to - studioClipEnd(clip)) < 1e-9;
	return pruneClip({
		...clip, id, start: from, duration: to - from, in: clip.in + (from - clip.start) * clip.speed,
		keyframes: whole ? clip.keyframes : cutKeyframes(clip.keyframes, from - clip.start, to - clip.start),
	});
}

/**
 * `clip` with its edges moved to `start` and `end` as far as its media allows (the start edge cannot
 * go before the asset's first frame, nor the end edge past its last). The media stays in place, and
 * so do the keys: they are counted from the new start.
 */
function trimmed(clip: IStudioClip, asset: IStudioAsset | undefined, wantStart: number, wantEnd: number, opType: string): IStudioClip {
	const timed = asset && asset.kind !== 'image' ? asset : undefined;
	const start = Math.max(0, wantStart, timed ? clip.start - clip.in / clip.speed : 0);
	const inPoint = Math.max(0, clip.in + (start - clip.start) * clip.speed);
	const end = Math.min(wantEnd, start + roomLeft(timed, inPoint, clip.speed));
	// A hair under the shortest clip is a rounding of it (a cut rolled as far as it goes), not nothing.
	if (end - start < MIN_CLIP_SECONDS - 1e-9) {
		fail(`${opType}: that leaves nothing of the clip.`);
	}
	const moved = start - clip.start;
	return pruneClip({
		...clip, start, duration: end - start, in: timed ? inPoint : clip.in,
		keyframes: Math.abs(moved) > 1e-9 ? cutKeyframes(clip.keyframes, moved, Infinity) : clip.keyframes,
	});
}

/** The clip that starts where `clip` ends on its track, and the one that ends where it starts. */
function neighbours(project: IStudioProject, clip: IStudioClip): { readonly before: IStudioClip | undefined; readonly after: IStudioClip | undefined } {
	const others = studioTrackClips(project, clip.trackId).filter(candidate => candidate.id !== clip.id);
	return {
		before: others.find(candidate => Math.abs(studioClipEnd(candidate) - clip.start) <= TOUCH_SECONDS),
		after: others.find(candidate => Math.abs(candidate.start - studioClipEnd(clip)) <= TOUCH_SECONDS),
	};
}

/** How far a clip's end may still move later, and its start earlier, before its media runs out. */
function slack(project: IStudioProject, clip: IStudioClip): { readonly head: number; readonly tail: number } {
	const asset = project.assets.find(candidate => candidate.id === clip.assetId);
	const timed = asset && asset.kind !== 'image' ? asset : undefined;
	return { head: timed ? clip.in / clip.speed : Infinity, tail: roomLeft(timed, clip.in, clip.speed) - clip.duration };
}

function replaceClips(project: IStudioProject, clips: readonly IStudioClip[]): IStudioProject {
	const byId = new Map(clips.map(clip => [clip.id, clip]));
	return { ...project, clips: project.clips.map(candidate => byId.get(candidate.id) ?? candidate) };
}

function assetFacts(op: IStudioOp): Partial<IStudioAsset> {
	return {
		...optional('duration', num(op, 'duration', 0)),
		...optional('width', num(op, 'width', 1)),
		...optional('height', num(op, 'height', 1)),
		...optional('fps', num(op, 'fps', 0)),
		...optional('hasAudio', bool(op, 'hasAudio')),
		...optional('codec', str(op, 'codec')),
		...optional('channels', num(op, 'channels', 0, 64)),
		...optional('sampleRate', num(op, 'sampleRate', 0)),
		...optional('size', num(op, 'size', 0)),
	};
}

/**
 * The project after `op`. Throws StudioOpError, with words an agent can act on, when the operation
 * makes no sense on this project; the project it was given is never changed.
 */
export function applyStudioOp(project: IStudioProject, op: IStudioOp, context: IStudioOpContext): IStudioProject {
	if (!op || typeof op.type !== 'string' || !(op.type in STUDIO_OPS)) {
		fail(`Unknown operation ${String(op?.type)}. Operations: ${Object.keys(STUDIO_OPS).join(', ')}.`);
	}
	const unknown = Object.keys(op).filter(field => field !== 'type' && !(field in STUDIO_OPS[op.type].fields));
	if (unknown.length) {
		fail(`${op.type} takes ${Object.keys(STUDIO_OPS[op.type].fields).join(', ')}; not ${unknown.join(', ')}.`);
	}
	switch (op.type) {
		case 'set_project': {
			const color = str(op, 'background');
			if (color !== undefined && !/^#[0-9a-f]{6}$/i.test(color)) {
				fail('set_project: `background` is a color like #101010.');
			}
			return {
				...project,
				name: str(op, 'name') ?? project.name,
				width: evenSize(num(op, 'width', 16, 8192)) ?? project.width,
				height: evenSize(num(op, 'height', 16, 8192)) ?? project.height,
				fps: num(op, 'fps', 1, 240) ?? project.fps,
				background: color ?? project.background,
			};
		}
		case 'add_asset': {
			const kind = needStr(op, 'kind') as StudioAssetKind;
			if (!ASSET_KINDS.includes(kind)) {
				fail(`add_asset: \`kind\` is one of ${ASSET_KINDS.join(', ')}.`);
			}
			const path = needStr(op, 'path');
			const origin = str(op, 'origin');
			const provenance = op.provenance && typeof op.provenance === 'object' ? op.provenance as IStudioAsset['provenance'] : undefined;
			const asset: IStudioAsset = {
				id: fresh(project.assets, str(op, 'id'), 'asset', context, op.type),
				kind, path,
				name: str(op, 'name') ?? path.replace(/^.*[\\/]/, ''),
				...assetFacts(op),
				origin: origin === 'generated' ? 'generated' : 'imported',
				...(provenance ? { provenance } : {}),
			};
			return { ...project, assets: [...project.assets, asset] };
		}
		case 'remove_asset': {
			const id = needStr(op, 'id');
			if (!project.assets.some(asset => asset.id === id)) {
				fail(`remove_asset: there is no asset ${id}.`);
			}
			const users = project.clips.filter(clip => clip.assetId === id);
			if (users.length) {
				fail(`remove_asset: ${users.length} clip(s) still use ${id} (${users.slice(0, 5).map(clip => clip.id).join(', ')}). Remove them first.`);
			}
			return { ...project, assets: project.assets.filter(asset => asset.id !== id) };
		}
		case 'add_track': {
			const kind = needStr(op, 'kind') as StudioTrackKind;
			if (!TRACK_KINDS.includes(kind)) {
				fail(`add_track: \`kind\` is one of ${TRACK_KINDS.join(', ')}.`);
			}
			const count = project.tracks.filter(track => track.kind === kind).length;
			const track: IStudioTrack = {
				id: fresh(project.tracks, str(op, 'id'), 'track', context, op.type),
				kind,
				name: str(op, 'name') ?? `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ${count + 1}`,
			};
			const tracks = [...project.tracks];
			tracks.splice(Math.round(num(op, 'index', 0, tracks.length) ?? tracks.length), 0, track);
			return { ...project, tracks };
		}
		case 'remove_track': {
			const track = trackOf(project, needStr(op, 'id'), op.type);
			if (track.locked) {
				fail(`remove_track: ${track.id} is locked.`);
			}
			return { ...project, tracks: project.tracks.filter(candidate => candidate.id !== track.id), clips: project.clips.filter(clip => clip.trackId !== track.id) };
		}
		case 'update_track': {
			const track = trackOf(project, needStr(op, 'id'), op.type);
			// Built from scratch, not on top of the track: a flag set to false has to go.
			const group = op.group === null || op.group === '' ? undefined : str(op, 'group') ?? track.group;
			const next = pruneTrack({
				...track,
				name: str(op, 'name') ?? track.name,
				muted: bool(op, 'muted') ?? track.muted,
				solo: bool(op, 'solo') ?? track.solo,
				hidden: bool(op, 'hidden') ?? track.hidden,
				locked: bool(op, 'locked') ?? track.locked,
				volume: num(op, 'volume', 0, 2) ?? track.volume,
				pan: num(op, 'pan', -1, 1) ?? track.pan,
				group,
			});
			// A group's tracks are muted, soloed, hidden and locked together.
			const shared = { muted: bool(op, 'muted'), solo: bool(op, 'solo'), hidden: bool(op, 'hidden'), locked: bool(op, 'locked') };
			let tracks = project.tracks.map(candidate => {
				if (candidate.id === track.id) {
					return next;
				}
				if (!group || candidate.group !== group || Object.values(shared).every(value => value === undefined)) {
					return candidate;
				}
				return pruneTrack({ ...candidate, muted: shared.muted ?? candidate.muted, solo: shared.solo ?? candidate.solo, hidden: shared.hidden ?? candidate.hidden, locked: shared.locked ?? candidate.locked });
			});
			const index = num(op, 'index', 0, tracks.length - 1);
			if (index !== undefined) {
				const moved = tracks.find(candidate => candidate.id === track.id)!;
				tracks = tracks.filter(candidate => candidate.id !== track.id);
				tracks.splice(Math.round(index), 0, moved);
			}
			return { ...project, tracks };
		}
		case 'add_clip': {
			const track = trackOf(project, needStr(op, 'track'), op.type);
			if (track.locked) {
				fail(`add_clip: track ${track.id} is locked.`);
			}
			const assetId = str(op, 'asset');
			const words = typeof op.text === 'string' ? op.text : undefined;
			const asset = assetId ? project.assets.find(candidate => candidate.id === assetId) ?? fail(`add_clip: there is no asset ${assetId}. Add it with add_asset first.`) : undefined;
			if (!asset && words === undefined) {
				fail('add_clip: give `asset` (a media clip) or `text` (a text clip).');
			}
			if (asset && track.kind === 'audio' && asset.kind === 'image') {
				fail('add_clip: an image cannot go on an audio track.');
			}
			if (asset?.kind === 'audio' && track.kind !== 'audio') {
				fail(`add_clip: ${asset.id} is audio; put it on an audio track.`);
			}
			if (!asset && track.kind === 'audio') {
				fail('add_clip: text cannot go on an audio track.');
			}
			const speed = num(op, 'speed', 0.1, 16) ?? 1;
			const inPoint = num(op, 'in', 0) ?? 0;
			if (asset?.duration !== undefined && inPoint >= asset.duration) {
				fail(`add_clip: \`in\` is past the end of ${asset.id} (${asset.duration}s).`);
			}
			const room = roomLeft(asset, inPoint, speed);
			const last = project.clips.filter(clip => clip.trackId === track.id).reduce((end, clip) => Math.max(end, studioClipEnd(clip)), 0);
			const duration = Math.min(num(op, 'duration', MIN_CLIP_SECONDS) ?? (Number.isFinite(room) ? room : 4), room);
			if (duration < MIN_CLIP_SECONDS) {
				fail('add_clip: nothing of the asset is left to play from there.');
			}
			const clip: IStudioClip = {
				id: fresh(project.clips, str(op, 'id'), 'clip', context, op.type),
				trackId: track.id,
				...(asset ? { assetId: asset.id } : {}),
				start: num(op, 'start', 0) ?? last,
				duration, in: inPoint, speed,
				volume: num(op, 'volume', 0, 2) ?? 1,
				...(asset ? {} : { text: { content: words!, size: 0.08, color: '#ffffff', align: 'center' as const } }),
				...optional('label', str(op, 'label')),
				origin: context.origin,
			};
			return { ...project, clips: [...project.clips, clip] };
		}
		case 'remove_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const clips = project.clips.filter(candidate => candidate.id !== clip.id);
			return { ...project, clips: bool(op, 'ripple') ? clips.map(candidate => candidate.trackId === clip.trackId && candidate.start >= studioClipEnd(clip) - 1e-6 ? { ...candidate, start: Math.max(0, candidate.start - clip.duration) } : candidate) : clips };
		}
		case 'move_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const trackId = str(op, 'track');
			const track = trackId ? trackOf(project, trackId, op.type) : undefined;
			if (track?.locked) {
				fail(`move_clip: track ${track.id} is locked.`);
			}
			const from = project.tracks.find(candidate => candidate.id === clip.trackId);
			if (track && from && (track.kind === 'audio') !== (from.kind === 'audio')) {
				fail('move_clip: a clip cannot move between an audio track and a picture track.');
			}
			return replaceClip(project, { ...clip, start: num(op, 'start', 0) ?? clip.start, trackId: track?.id ?? clip.trackId });
		}
		case 'trim_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const asset = project.assets.find(candidate => candidate.id === clip.assetId);
			return replaceClip(project, trimmed(clip, asset, num(op, 'start', 0) ?? clip.start, num(op, 'end', 0) ?? studioClipEnd(clip), op.type));
		}
		case 'ripple_trim': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const asset = project.assets.find(candidate => candidate.id === clip.assetId);
			const start = num(op, 'start', 0);
			const end = num(op, 'end', 0);
			if (start === undefined && end === undefined) {
				fail('ripple_trim: give `start` or `end`: the edge\'s new timeline time.');
			}
			// A start edge is trimmed in place: the clip keeps its place on the timeline and shows later (or earlier) media.
			const head = trimmed(clip, asset, start ?? clip.start, studioClipEnd(clip), op.type);
			const kept: IStudioClip = { ...head, start: clip.start };
			const next = end === undefined ? kept : trimmed(kept, asset, kept.start, end - (studioClipEnd(clip) - studioClipEnd(kept)), op.type);
			const shift = next.duration - clip.duration;
			const oldEnd = studioClipEnd(clip);
			return { ...project, clips: project.clips.map(candidate => candidate.id === clip.id ? next : candidate.trackId === clip.trackId && candidate.start >= oldEnd - 1e-6 ? { ...candidate, start: Math.max(0, micro(candidate.start + shift)) } : candidate) };
		}
		case 'roll_edit': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const after = neighbours(project, clip).after ?? fail(`roll_edit: no clip starts where ${clip.id} ends, so there is no cut to move. Give the earlier clip of the two.`);
			// The cut can go as far as either clip's media and length allow.
			const low = Math.max(clip.start + MIN_CLIP_SECONDS, after.start - slack(project, after).head);
			const high = Math.min(studioClipEnd(after) - MIN_CLIP_SECONDS, studioClipEnd(clip) + slack(project, clip).tail);
			if (low > high) {
				fail('roll_edit: neither clip has room to move the cut.');
			}
			const at = Math.min(high, Math.max(low, need(op, 'at', 0)));
			const assetOf = (target: IStudioClip) => project.assets.find(candidate => candidate.id === target.assetId);
			return replaceClips(project, [trimmed(clip, assetOf(clip), clip.start, at, op.type), trimmed(after, assetOf(after), at, studioClipEnd(after), op.type)]);
		}
		case 'slip_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const asset = project.assets.find(candidate => candidate.id === clip.assetId);
			if (!asset || asset.kind === 'image') {
				fail(`slip_clip: ${clip.id} has no media with a length to slip.`);
			}
			const last = asset.duration === undefined ? Infinity : Math.max(0, asset.duration - clip.duration * clip.speed);
			return replaceClip(project, { ...clip, in: micro(Math.min(last, Math.max(0, clip.in + need(op, 'by')))) });
		}
		case 'slide_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const { before, after } = neighbours(project, clip);
			// Later: the one before gets longer (it needs media for that), the one after shorter. Earlier: the other way round.
			const latest = Math.min(before ? slack(project, before).tail : Infinity, after ? after.duration - MIN_CLIP_SECONDS : Infinity);
			const earliest = -Math.min(clip.start, before ? before.duration - MIN_CLIP_SECONDS : Infinity, after ? slack(project, after).head : Infinity);
			const by = Math.min(latest, Math.max(earliest, need(op, 'by')));
			const assetOf = (target: IStudioClip) => project.assets.find(candidate => candidate.id === target.assetId);
			const start = clip.start + by;
			return replaceClips(project, [
				{ ...clip, start },
				...(before ? [trimmed(before, assetOf(before), before.start, start, op.type)] : []),
				...(after ? [trimmed(after, assetOf(after), start + clip.duration, studioClipEnd(after), op.type)] : []),
			]);
		}
		case 'split_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const at = need(op, 'at', 0);
			if (at <= clip.start + MIN_CLIP_SECONDS || at >= studioClipEnd(clip) - MIN_CLIP_SECONDS) {
				fail(`split_clip: ${at}s is not inside clip ${clip.id} (${clip.start}s to ${studioClipEnd(clip)}s).`);
			}
			const second = slice(clip, at, studioClipEnd(clip), fresh(project.clips, str(op, 'newId'), 'clip', context, op.type));
			const first = slice(clip, clip.start, at, clip.id);
			// A fade or a transition belongs to the edge it was set on.
			return {
				...project,
				clips: [...project.clips.map(candidate => candidate.id === clip.id ? without(first, 'audioFadeOut', 'transitionOut') : candidate), without(second, 'audioFadeIn', 'transitionIn')],
			};
		}
		case 'duplicate_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const trackId = str(op, 'track');
			const track = trackId ? trackOf(project, trackId, op.type) : undefined;
			if (track?.locked) {
				fail(`duplicate_clip: track ${track.id} is locked.`);
			}
			const copy: IStudioClip = {
				...clip,
				id: fresh(project.clips, str(op, 'newId'), 'clip', context, op.type),
				trackId: track?.id ?? clip.trackId,
				start: num(op, 'start', 0) ?? studioClipEnd(clip),
				effects: clip.effects?.map(effect => ({ ...effect, id: context.newId('fx') })),
				origin: context.origin,
			};
			return { ...project, clips: [...project.clips, pruneClip(copy)] };
		}
		case 'set_clip': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const asset = project.assets.find(candidate => candidate.id === clip.assetId);
			const speed = num(op, 'speed', 0.1, 16) ?? clip.speed;
			// A new speed keeps the same stretch of media: the clip gets shorter or longer on the timeline.
			const duration = speed !== clip.speed && asset && asset.kind !== 'image' ? Math.max(MIN_CLIP_SECONDS, clip.duration * clip.speed / speed) : clip.duration;
			const fadeIn = num(op, 'audioFadeIn', 0);
			const fadeOut = num(op, 'audioFadeOut', 0);
			return replaceClip(project, pruneClip({
				...clip, speed, duration,
				volume: num(op, 'volume', 0, 2) ?? clip.volume,
				label: op.label === '' ? undefined : str(op, 'label') ?? clip.label,
				audioFadeIn: fadeIn === undefined ? clip.audioFadeIn : fadeIn || undefined,
				audioFadeOut: fadeOut === undefined ? clip.audioFadeOut : fadeOut || undefined,
				pan: num(op, 'pan', -1, 1) ?? clip.pan,
				group: op.group === null || op.group === '' ? undefined : str(op, 'group') ?? clip.group,
			}));
		}
		case 'set_transform': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			if (project.tracks.find(track => track.id === clip.trackId)?.kind === 'audio') {
				fail('set_transform: an audio clip has no picture.');
			}
			const base = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
			const crop = op.crop === null ? undefined : op.crop === undefined ? base.crop : parseCrop(op.crop, op.type);
			const next: IStudioTransform = {
				x: num(op, 'x', -2, 2) ?? base.x,
				y: num(op, 'y', -2, 2) ?? base.y,
				scale: num(op, 'scale', 0.01, 20) ?? base.scale,
				rotate: num(op, 'rotate', -3600, 3600) ?? base.rotate,
				opacity: num(op, 'opacity', 0, 1) ?? base.opacity,
				...flag('flipH', bool(op, 'flipH') ?? base.flipH),
				...flag('flipV', bool(op, 'flipV') ?? base.flipV),
				...(crop ? { crop } : {}),
			};
			return replaceClip(project, pruneClip({ ...clip, transform: next }));
		}
		case 'add_effect': {
			const clip = clipOf(project, needStr(op, 'clip'), op.type);
			const type = needStr(op, 'effect') as StudioEffectType;
			if (!(type in STUDIO_EFFECTS)) {
				fail(`add_effect: effects are ${Object.keys(STUDIO_EFFECTS).join(', ')}.`);
			}
			const info: IStudioEffectInfo = STUDIO_EFFECTS[type];
			if (info.kind === 'audio' && !studioClipSounds(project, clip)) {
				fail(`add_effect: ${type} is a sound effect, and clip ${clip.id} has no sound.`);
			}
			if (info.kind === 'video' && !clipShows(project, clip)) {
				fail(`add_effect: ${type} is a picture effect, and clip ${clip.id} is on an audio track.`);
			}
			const file = str(op, 'file');
			if (info.file && !file) {
				fail(`add_effect: ${type} needs \`file\`: the path of a .cube file.`);
			}
			if (file && !info.file) {
				fail(`add_effect: ${type} takes no file.`);
			}
			const effect: IStudioEffect = { id: fresh(clip.effects ?? [], str(op, 'id'), 'fx', context, op.type), type, params: effectParams(type, op.params, undefined, op.type), ...(file ? { file } : {}) };
			const effects = [...clip.effects ?? []];
			effects.splice(Math.round(num(op, 'index', 0, effects.length) ?? effects.length), 0, effect);
			return replaceClip(project, { ...clip, effects });
		}
		case 'move_effect': {
			const clip = clipOf(project, needStr(op, 'clip'), op.type);
			const id = needStr(op, 'id');
			const effect = clip.effects?.find(candidate => candidate.id === id) ?? fail(`move_effect: clip ${clip.id} has no effect ${id}.`);
			const effects = clip.effects!.filter(candidate => candidate.id !== id);
			effects.splice(Math.round(need(op, 'index', 0, effects.length)), 0, effect);
			return replaceClip(project, { ...clip, effects });
		}
		case 'set_keyframes': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const prop = needStr(op, 'prop') as StudioKeyframeProp;
			if (!STUDIO_KEYFRAME_PROPS.includes(prop)) {
				fail(`set_keyframes: \`prop\` is one of ${STUDIO_KEYFRAME_PROPS.join(', ')}.`);
			}
			if (prop === 'volume' ? !studioClipSounds(project, clip) : !clipShows(project, clip)) {
				fail(prop === 'volume' ? `set_keyframes: clip ${clip.id} has no sound to animate.` : `set_keyframes: clip ${clip.id} is on an audio track and has no picture to animate.`);
			}
			if (clip.text && (prop === 'scale' || prop === 'rotate')) {
				fail(`set_keyframes: a text clip animates x, y and opacity, not ${prop}.`);
			}
			const keys = op.keys === null || op.keys === undefined ? [] : parseKeys(op.keys, prop, clip.duration, op.type);
			const keyframes: Partial<Record<StudioKeyframeProp, readonly IStudioKeyframe[]>> = { ...clip.keyframes };
			if (keys.length) {
				keyframes[prop] = keys;
			} else {
				delete keyframes[prop];
			}
			return replaceClip(project, pruneClip({ ...clip, keyframes }));
		}
		case 'set_transition': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			const edge = needStr(op, 'edge');
			if (edge !== 'in' && edge !== 'out') {
				fail('set_transition: `edge` is in or out.');
			}
			const key = edge === 'in' ? 'transitionIn' : 'transitionOut';
			return replaceClip(project, pruneClip({ ...clip, [key]: parseTransition(op, clip, clip[key]) }));
		}
		case 'update_effect': {
			const clip = clipOf(project, needStr(op, 'clip'), op.type);
			const id = needStr(op, 'id');
			const effect = clip.effects?.find(candidate => candidate.id === id) ?? fail(`update_effect: clip ${clip.id} has no effect ${id}.`);
			const off = bool(op, 'off') ?? effect.off;
			const next: IStudioEffect = { id: effect.id, type: effect.type, params: effectParams(effect.type, op.params, effect.params, op.type), ...(off ? { off } : {}), ...(effect.file ? { file: effect.file } : {}) };
			return replaceClip(project, { ...clip, effects: clip.effects!.map(candidate => candidate.id === id ? next : candidate) });
		}
		case 'remove_effect': {
			const clip = clipOf(project, needStr(op, 'clip'), op.type);
			const id = needStr(op, 'id');
			if (!clip.effects?.some(effect => effect.id === id)) {
				fail(`remove_effect: clip ${clip.id} has no effect ${id}.`);
			}
			return replaceClip(project, pruneClip({ ...clip, effects: clip.effects.filter(effect => effect.id !== id) }));
		}
		case 'set_text': {
			const clip = clipOf(project, needStr(op, 'id'), op.type);
			if (!clip.text) {
				fail(`set_text: ${clip.id} is not a text clip.`);
			}
			const align = str(op, 'align');
			if (align !== undefined && align !== 'left' && align !== 'center' && align !== 'right') {
				fail('set_text: `align` is left, center or right.');
			}
			const background = op.background === null ? undefined : str(op, 'background') ?? clip.text.background;
			const text: IStudioText = {
				content: typeof op.content === 'string' ? op.content : clip.text.content,
				size: num(op, 'size', 0.01, 0.8) ?? clip.text.size,
				color: str(op, 'color') ?? clip.text.color,
				...(background ? { background } : {}),
				...optional('font', str(op, 'font') ?? clip.text.font),
				...flag('bold', bool(op, 'bold') ?? clip.text.bold),
				align: align ?? clip.text.align ?? 'center',
			};
			return replaceClip(project, { ...clip, text });
		}
		case 'add_marker': {
			const marker: IStudioMarker = {
				id: fresh(project.markers, str(op, 'id'), 'marker', context, op.type), at: need(op, 'at', 0), label: needStr(op, 'label'),
				...optional('color', str(op, 'color')), ...optional('note', str(op, 'note')), ...optional('duration', num(op, 'duration', 0) || undefined),
			};
			return { ...project, markers: [...project.markers, marker].sort((a, b) => a.at - b.at) };
		}
		case 'update_marker': {
			const id = needStr(op, 'id');
			const marker = project.markers.find(candidate => candidate.id === id) ?? fail(`update_marker: there is no marker ${id}.`);
			const duration = num(op, 'duration', 0);
			const next: IStudioMarker = {
				id: marker.id,
				at: num(op, 'at', 0) ?? marker.at,
				label: str(op, 'label') ?? marker.label,
				...optional('color', op.color === null || op.color === '' ? undefined : str(op, 'color') ?? marker.color),
				...optional('note', op.note === null || op.note === '' ? undefined : str(op, 'note') ?? marker.note),
				...optional('duration', (duration === undefined ? marker.duration : duration) || undefined),
			};
			return { ...project, markers: project.markers.map(candidate => candidate.id === id ? next : candidate).sort((a, b) => a.at - b.at) };
		}
		case 'update_asset': {
			const id = needStr(op, 'id');
			const asset = project.assets.find(candidate => candidate.id === id) ?? fail(`update_asset: there is no asset ${id}.`);
			const next: IStudioAsset = { ...asset, path: str(op, 'path') ?? asset.path, name: str(op, 'name') ?? asset.name, ...assetFacts(op) };
			// Clips keep what they play: a shorter file is caught when it renders, not by moving every clip here.
			return { ...project, assets: project.assets.map(candidate => candidate.id === id ? next : candidate) };
		}
		case 'set_master': {
			if (op.volume === undefined && op.loudness === undefined && op.limiter === undefined) {
				fail('set_master: give `volume`, `loudness` or `limiter`.');
			}
			const volume = num(op, 'volume', 0, 2) ?? project.master?.volume;
			const loudness = op.loudness === null ? undefined : num(op, 'loudness', -30, -8) ?? project.master?.loudness;
			const limiter = bool(op, 'limiter') ?? project.master?.limiter;
			const master: IStudioMaster = { ...(volume !== undefined && volume !== 1 ? { volume } : {}), ...optional('loudness', loudness), ...flag('limiter', limiter) };
			const { master: _old, ...rest } = project;
			return Object.keys(master).length ? { ...rest, master } : rest;
		}
		case 'remove_marker': {
			const id = needStr(op, 'id');
			if (!project.markers.some(marker => marker.id === id)) {
				fail(`remove_marker: there is no marker ${id}.`);
			}
			return { ...project, markers: project.markers.filter(marker => marker.id !== id) };
		}
		case 'remove_range': {
			const from = need(op, 'from', 0);
			const to = need(op, 'to', 0);
			if (to - from < MIN_CLIP_SECONDS) {
				fail('remove_range: `to` must be after `from`.');
			}
			const ripple = bool(op, 'ripple') ?? true;
			const locked = new Set(project.tracks.filter(track => track.locked).map(track => track.id));
			const clips: IStudioClip[] = [];
			for (const clip of project.clips) {
				const end = studioClipEnd(clip);
				if (locked.has(clip.trackId) || end <= from) {
					clips.push(clip);
				} else if (clip.start >= to) {
					clips.push(ripple ? { ...clip, start: clip.start - (to - from) } : clip);
				} else {
					// The clip crosses the range: keep what is before it and what is after it.
					if (clip.start < from - MIN_CLIP_SECONDS) {
						const head = slice(clip, clip.start, from, clip.id);
						clips.push(end > to ? without(head, 'audioFadeOut', 'transitionOut') : head);
					}
					if (end > to + MIN_CLIP_SECONDS) {
						const tail = slice(clip, to, end, clip.start < from - MIN_CLIP_SECONDS ? context.newId('clip') : clip.id);
						const placed = ripple ? { ...tail, start: from } : tail;
						clips.push(clip.start < from ? without(placed, 'audioFadeIn', 'transitionIn') : placed);
					}
				}
			}
			return { ...project, clips, markers: ripple ? project.markers.filter(marker => marker.at < from || marker.at >= to).map(marker => marker.at >= to ? { ...marker, at: marker.at - (to - from) } : marker) : project.markers };
		}
	}
}

function evenSize(value: number | undefined): number | undefined {
	return value === undefined ? undefined : Math.max(2, Math.round(value / 2) * 2);
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
	return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

function flag<K extends string>(key: K, value: boolean | undefined): { [P in K]?: boolean } {
	return (value ? { [key]: true } : {}) as { [P in K]?: boolean };
}

/** A track with only what says something: a flag that is off, a fader at 1 and a pan at the centre are left out. */
function pruneTrack(track: IStudioTrack): IStudioTrack {
	return {
		id: track.id, kind: track.kind, name: track.name,
		...flag('muted', track.muted), ...flag('solo', track.solo), ...flag('hidden', track.hidden), ...flag('locked', track.locked),
		...(track.volume !== undefined && track.volume !== 1 ? { volume: track.volume } : {}),
		...(track.pan ? { pan: track.pan } : {}),
		...(track.group ? { group: track.group } : {}),
	};
}

function without(clip: IStudioClip, ...keys: ('audioFadeIn' | 'audioFadeOut' | 'transitionIn' | 'transitionOut')[]): IStudioClip {
	if (keys.every(key => clip[key] === undefined)) {
		return clip;
	}
	const copy: { -readonly [P in keyof IStudioClip]: IStudioClip[P] } = { ...clip };
	for (const key of keys) {
		delete copy[key];
	}
	return copy;
}

/** set_transition's fields as a transition, or undefined to remove it. `current`: what the edge has now. */
function parseTransition(op: IStudioOp, clip: IStudioClip, current: IStudioTransition | undefined): IStudioTransition | undefined {
	if (op.transition === null || op.transition === '') {
		return undefined;
	}
	const type = (str(op, 'transition') ?? current?.type ?? fail(`${op.type}: give \`transition\`: one of ${Object.keys(STUDIO_TRANSITIONS).join(', ')}, or null to remove it.`)) as StudioTransitionType;
	if (!(type in STUDIO_TRANSITIONS)) {
		fail(`${op.type}: transitions are ${Object.keys(STUDIO_TRANSITIONS).join(', ')}.`);
	}
	const ease = (str(op, 'ease') ?? current?.ease) as StudioEase | undefined;
	if (ease !== undefined && (!EASES.includes(ease) || ease === 'hold')) {
		fail(`${op.type}: \`ease\` is linear, in, out or inOut.`);
	}
	// A transition plays inside its clip: it cannot be longer.
	const duration = Math.min(clip.duration, num(op, 'duration', MIN_CLIP_SECONDS, 3600) ?? current?.duration ?? STUDIO_DEFAULT_TRANSITION_SECONDS);
	return { type, duration, ...(ease && ease !== 'inOut' ? { ease } : {}) };
}

/** Drops what says nothing (an identity transform, an empty effect list, undefined fields), so equal clips compare equal. */
function pruneClip(clip: IStudioClip): IStudioClip {
	const copy: { -readonly [P in keyof IStudioClip]: IStudioClip[P] } = { ...clip };
	const transform = copy.transform;
	if (transform && transform.x === 0 && transform.y === 0 && transform.scale === 1 && transform.rotate === 0 && transform.opacity === 1 && !transform.flipH && !transform.flipV && !transform.crop) {
		delete copy.transform;
	}
	if (copy.effects && !copy.effects.length) {
		delete copy.effects;
	}
	if (copy.keyframes && !Object.values(copy.keyframes).some(keys => keys?.length)) {
		delete copy.keyframes;
	}
	if (!copy.pan) {
		delete copy.pan;
	}
	if (!copy.group) {
		delete copy.group;
	}
	for (const key of Object.keys(copy) as (keyof IStudioClip)[]) {
		if (copy[key] === undefined) {
			delete copy[key];
		}
	}
	return copy;
}
