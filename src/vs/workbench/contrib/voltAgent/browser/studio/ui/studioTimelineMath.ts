/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStudioOp, MIN_CLIP_SECONDS } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { formatStudioTime, IStudioAsset, IStudioClip, IStudioKeyframe, IStudioProject, STUDIO_IDENTITY_TRANSFORM, STUDIO_KEYFRAME_PROPS, studioClipEnd, studioKeyframeValue, StudioKeyframeProp, studioSnap, studioTrackClips } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioSnapOptions } from './studioGeometry.js';

/**
 * The arithmetic of the Studio timeline that is not a plain move or trim (those are in
 * studioGeometry.ts): the ruler's ticks at a zoom, timecodes, what a roll, slip or slide amounts
 * to, which clips a marquee holds, cuts to jump between, keyframe lists after an edit, and the
 * operations that paste or nudge clips. No DOM.
 */

//#region Ruler and timecodes

export interface IStudioRulerTicks {
	/** Seconds between labelled ticks. */
	readonly major: number;
	/** Seconds between the small ticks (the same as `major` when there is no room for any). */
	readonly minor: number;
	/** Every this many small ticks one is drawn taller; 0 for none. */
	readonly midEvery: number;
	/** The labels count frames (the majors are less than a second apart). */
	readonly frames: boolean;
}

const SECOND_STEPS: readonly number[] = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
/** Small ticks a step may be cut into, finest first (0 stands for one frame). */
const SECOND_PARTS: Readonly<Record<number, readonly number[]>> = {
	1: [0, 0.5], 2: [0.5, 1], 5: [1], 10: [1, 5], 15: [5], 30: [5, 10, 15], 60: [10, 30], 120: [30, 60], 300: [60], 600: [60, 300], 1800: [300, 600], 3600: [600, 1800],
};

/**
 * The ruler's ticks at a zoom: labels at least `labelGap` pixels apart on frames (when zoomed that
 * far in), seconds, 5 s, 10 s, minutes; small ticks at least `tickGap` pixels apart between them.
 */
export function studioRulerTicks(pixelsPerSecond: number, fps: number, labelGap = 76, tickGap = 5): IStudioRulerTicks {
	const rate = Math.max(1, Math.round(fps > 0 ? fps : 30));
	const frame = 1 / rate;
	if (!(pixelsPerSecond > 0)) {
		return { major: 3600, minor: 3600, midEvery: 0, frames: false };
	}
	// Frame steps that tile a second: 1, 2, 3, 5 ... frames at 30 fps.
	for (let count = 1; count < rate; count++) {
		if (rate % count === 0 && count * frame * pixelsPerSecond >= labelGap) {
			const fine = frame * pixelsPerSecond >= tickGap;
			return { major: count * frame, minor: fine ? frame : count * frame, midEvery: fine && count >= 10 && count % 5 === 0 ? 5 : 0, frames: true };
		}
	}
	const major = SECOND_STEPS.find(step => step * pixelsPerSecond >= labelGap) ?? SECOND_STEPS[SECOND_STEPS.length - 1];
	const minor = SECOND_PARTS[major].map(part => part || frame).find(part => part * pixelsPerSecond >= tickGap) ?? major;
	const parts = Math.round(major / minor);
	const midEvery = parts >= 10 && parts % 5 === 0 ? 5 : parts >= 4 && parts % 2 === 0 ? parts / 2 : 0;
	return { major, minor, midEvery, frames: false };
}

function two(value: number): string {
	return String(value).padStart(2, '0');
}

/** "0:05:12", "1:02:03:00": minutes, seconds and frames, as a ruler zoomed to frames counts. */
export function studioTimecode(seconds: number, fps: number): string {
	const rate = Math.max(1, Math.round(fps > 0 ? fps : 30));
	const frames = Math.round(Math.max(0, seconds) * rate);
	const total = Math.floor(frames / rate);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(total % 60)}:${two(frames % rate)}`;
}

/** A ruler label: "0:05", "1:02:03", or with frames when the ticks are that fine. */
export function studioRulerLabel(time: number, ticks: IStudioRulerTicks, fps: number): string {
	if (ticks.frames) {
		return studioTimecode(time, fps);
	}
	const total = Math.round(Math.max(0, time));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(total % 60)}`;
}

/** "+0:01.20", "-0:00.04": how far a drag has moved something. */
export function studioDelta(seconds: number): string {
	return `${seconds < -1e-6 ? '-' : '+'}${formatStudioTime(Math.abs(seconds))}`;
}

/** A volume (0 to 2, 1 unchanged) in decibels: "+3.5 dB", "-inf dB". */
export function studioVolumeDb(volume: number): string {
	if (!(volume > 0.001)) {
		return '-inf dB';
	}
	const db = 20 * Math.log10(volume);
	return `${db >= 0.05 ? '+' : ''}${(Math.abs(db) < 0.05 ? 0 : db).toFixed(1)} dB`;
}

/** A pan (-1 left to 1 right): "C", "L40", "R100". */
export function studioPanLabel(pan: number): string {
	const amount = Math.round(Math.abs(pan) * 100);
	return amount === 0 ? 'C' : `${pan < 0 ? 'L' : 'R'}${amount}`;
}

//#endregion

//#region Cuts and neighbours

/** Every time a clip starts or ends, in order: where Up and Down take the playhead. */
export function studioCutTimes(project: Pick<IStudioProject, 'clips'>): number[] {
	const times = new Set<number>([0]);
	for (const clip of project.clips) {
		times.add(Math.round(clip.start * 1e6) / 1e6);
		times.add(Math.round(studioClipEnd(clip) * 1e6) / 1e6);
	}
	return [...times].sort((a, b) => a - b);
}

/** The cut before (-1) or after (1) `time`; undefined when there is none that way. */
export function studioAdjacentCut(times: readonly number[], time: number, direction: 1 | -1, epsilon = 1e-4): number | undefined {
	if (direction > 0) {
		return times.find(candidate => candidate > time + epsilon);
	}
	for (let index = times.length - 1; index >= 0; index--) {
		if (times[index] < time - epsilon) {
			return times[index];
		}
	}
	return undefined;
}

/** How close two edges are, in seconds, to count as one cut. */
export const STUDIO_CUT_EPSILON = 1e-3;

export interface IStudioNeighbours {
	/** The clips before and after on the same track, wherever they are. */
	readonly before?: IStudioClip;
	readonly after?: IStudioClip;
	/** Whether they touch the clip: a cut, not a gap. */
	readonly touchesBefore: boolean;
	readonly touchesAfter: boolean;
}

export function studioNeighbours(project: IStudioProject, clip: IStudioClip): IStudioNeighbours {
	const clips = studioTrackClips(project, clip.trackId);
	const index = clips.findIndex(candidate => candidate.id === clip.id);
	const before = index > 0 ? clips[index - 1] : undefined;
	const after = index >= 0 && index < clips.length - 1 ? clips[index + 1] : undefined;
	return {
		...(before ? { before } : {}),
		...(after ? { after } : {}),
		touchesBefore: !!before && Math.abs(studioClipEnd(before) - clip.start) <= STUDIO_CUT_EPSILON,
		touchesAfter: !!after && Math.abs(after.start - studioClipEnd(clip)) <= STUDIO_CUT_EPSILON,
	};
}

function hasLength(asset: IStudioAsset | undefined): asset is IStudioAsset & { readonly duration: number } {
	return !!asset && asset.kind !== 'image' && asset.duration !== undefined;
}

/** The latest a clip's end may be: where its media runs out. */
function latestEnd(clip: IStudioClip, asset: IStudioAsset | undefined): number {
	return hasLength(asset) ? clip.start + (asset.duration - clip.in) / clip.speed : Infinity;
}

/** The earliest a clip's start may be: where its media begins. */
function earliestStart(clip: IStudioClip, asset: IStudioAsset | undefined): number {
	return hasLength(asset) ? clip.start - clip.in / clip.speed : -Infinity;
}

function clamp(value: number, low: number, high: number): number {
	return Math.min(Math.max(value, low), Math.max(low, high));
}

function toFrame(time: number, fps: number): number {
	const rate = fps > 0 ? fps : 30;
	return Math.round(time * rate) / rate;
}

//#endregion

//#region Roll, slip, slide

export interface IStudioRollPlan {
	readonly at: number;
	readonly snappedAt?: number;
}

/**
 * The cut between `earlier` and `later` (which touch) dragged to `time`: it snaps, leaves each a
 * sliver, and never asks either for media it does not have.
 */
export function planStudioRoll(earlier: IStudioClip, earlierAsset: IStudioAsset | undefined, later: IStudioClip, laterAsset: IStudioAsset | undefined, time: number, snap: IStudioSnapOptions): IStudioRollPlan {
	const snapped = studioSnap(time, snap.times ?? [], snap.within, snap.fps);
	const low = Math.max(earlier.start + MIN_CLIP_SECONDS, earliestStart(later, laterAsset));
	const high = Math.min(studioClipEnd(later) - MIN_CLIP_SECONDS, latestEnd(earlier, earlierAsset));
	const at = clamp(snapped, low, high);
	return { at, ...(at === snapped && (snap.times ?? []).includes(snapped) ? { snappedAt: snapped } : {}) };
}

/** How far a clip's media may slip (seconds of media, + later) when asked for `by`: within what the asset has, on frames. */
export function planStudioSlip(clip: IStudioClip, asset: IStudioAsset | undefined, by: number, fps: number): number {
	if (!hasLength(asset)) {
		return 0;
	}
	return clamp(toFrame(by, fps), -clip.in, Math.max(-clip.in, asset.duration - clip.in - clip.duration * clip.speed));
}

/**
 * How far a clip may slide between its neighbours (seconds, + later) when asked for `by`: a
 * neighbour that touches it keeps a sliver and stays inside its media; one across a gap is not run into.
 */
export function planStudioSlide(project: IStudioProject, clip: IStudioClip, by: number): number {
	const { before, after, touchesBefore, touchesAfter } = studioNeighbours(project, clip);
	const assetOf = (other: IStudioClip) => other.assetId ? project.assets.find(asset => asset.id === other.assetId) : undefined;
	let low = -clip.start;
	let high = Infinity;
	if (before) {
		low = Math.max(low, touchesBefore ? MIN_CLIP_SECONDS - before.duration : studioClipEnd(before) - clip.start);
		if (touchesBefore) {
			high = Math.min(high, latestEnd(before, assetOf(before)) - studioClipEnd(before));
		}
	}
	if (after) {
		high = Math.min(high, touchesAfter ? after.duration - MIN_CLIP_SECONDS : after.start - studioClipEnd(clip));
		if (touchesAfter) {
			low = Math.max(low, earliestStart(after, assetOf(after)) - after.start);
		}
	}
	return clamp(toFrame(by, project.fps), Math.min(low, 0), Math.max(high, 0));
}

//#endregion

//#region Marquee

export interface IStudioMarqueeBox {
	readonly id: string;
	readonly start: number;
	readonly end: number;
	/** The clip's lane, top and bottom, in pixels of the rows. */
	readonly top: number;
	readonly bottom: number;
}

/** The clips a marquee from (`fromTime`, `fromY`) to (`toTime`, `toY`) touches. */
export function studioMarqueeHits(boxes: readonly IStudioMarqueeBox[], fromTime: number, toTime: number, fromY: number, toY: number): string[] {
	const early = Math.min(fromTime, toTime);
	const late = Math.max(fromTime, toTime);
	const high = Math.min(fromY, toY);
	const low = Math.max(fromY, toY);
	return boxes.filter(box => box.end > early && box.start < late && box.bottom > high && box.top < low).map(box => box.id);
}

/** `ids` and every clip that shares a group with one of them. */
export function studioWithGroups(project: Pick<IStudioProject, 'clips'>, ids: readonly string[]): string[] {
	const wanted = new Set(ids);
	const groups = new Set(project.clips.filter(clip => wanted.has(clip.id) && clip.group).map(clip => clip.group!));
	if (!groups.size) {
		return [...wanted];
	}
	for (const clip of project.clips) {
		if (clip.group && groups.has(clip.group)) {
			wanted.add(clip.id);
		}
	}
	return [...wanted];
}

//#endregion

//#region Sound and keyframes

/** How loud a clip is drawn `into` seconds from its start: its volume (or its volume keys) and its fades, 0 to 2. */
export function studioDrawnGain(clip: Pick<IStudioClip, 'duration' | 'volume' | 'audioFadeIn' | 'audioFadeOut' | 'keyframes'>, into: number): number {
	let gain = studioKeyframeValue(clip.keyframes?.volume, into) ?? clip.volume;
	if (clip.audioFadeIn && clip.audioFadeIn > 0) {
		gain *= Math.min(1, Math.max(0, into / clip.audioFadeIn));
	}
	if (clip.audioFadeOut && clip.audioFadeOut > 0) {
		gain *= Math.min(1, Math.max(0, (clip.duration - into) / clip.audioFadeOut));
	}
	return Math.min(2, Math.max(0, gain));
}

/** A property's fixed value on a clip: what it is where no key says otherwise. */
export function studioKeyframeBase(clip: IStudioClip, prop: StudioKeyframeProp): number {
	return prop === 'volume' ? clip.volume : (clip.transform ?? STUDIO_IDENTITY_TRANSFORM)[prop];
}

/** The property whose keys a clip's keyframe lane shows: the chosen one when it has keys, else the first that has. */
export function studioKeyframeLaneProp(clip: IStudioClip, chosen: StudioKeyframeProp | undefined): StudioKeyframeProp | undefined {
	if (chosen && clip.keyframes?.[chosen]?.length) {
		return chosen;
	}
	return STUDIO_KEYFRAME_PROPS.find(prop => clip.keyframes?.[prop]?.length);
}

function sortKeys(keys: readonly IStudioKeyframe[]): IStudioKeyframe[] {
	return [...keys].sort((a, b) => a.t - b.t);
}

/** Keys with the one at `index` moved to `t` (on a frame, inside the clip); a key it lands on gives way. */
export function studioKeysMoved(keys: readonly IStudioKeyframe[], index: number, t: number, duration: number, fps: number): IStudioKeyframe[] {
	const key = keys[index];
	if (!key) {
		return [...keys];
	}
	const at = clamp(toFrame(t, fps), 0, duration);
	return sortKeys([...keys.filter((other, position) => position !== index && Math.abs(other.t - at) > 1e-4), { ...key, t: at }]);
}

/** Keys with one more at `t` (replacing a key already there). */
export function studioKeysAdded(keys: readonly IStudioKeyframe[] | undefined, t: number, value: number): IStudioKeyframe[] {
	return sortKeys([...(keys ?? []).filter(other => Math.abs(other.t - t) > 1e-4), { t, value }]);
}

export function studioKeysRemoved(keys: readonly IStudioKeyframe[], index: number): IStudioKeyframe[] {
	return keys.filter((_, position) => position !== index);
}

//#endregion

//#region Paste and nudge

/**
 * Copied clips placed again with the earliest at `at`, each on its own track (skipped when the
 * track is gone or locked, or its asset is gone): add_clip, then what add_clip does not carry
 * (fades, pan, transform, text look, effects, keyframes, transitions).
 */
export function studioPasteOps(clips: readonly IStudioClip[], at: number, project: IStudioProject, newId: () => string): { readonly ops: IStudioOp[]; readonly ids: string[] } {
	const ops: IStudioOp[] = [];
	const ids: string[] = [];
	const usable = clips.filter(clip => {
		const track = project.tracks.find(candidate => candidate.id === clip.trackId);
		return !!track && !track.locked && (!clip.assetId || project.assets.some(asset => asset.id === clip.assetId));
	});
	if (!usable.length) {
		return { ops, ids };
	}
	const earliest = Math.min(...usable.map(clip => clip.start));
	for (const clip of usable) {
		const id = newId();
		ids.push(id);
		ops.push({
			type: 'add_clip', id, track: clip.trackId,
			...(clip.assetId ? { asset: clip.assetId } : { text: clip.text?.content ?? '' }),
			start: Math.max(0, at + clip.start - earliest), duration: clip.duration, in: clip.in, speed: clip.speed, volume: clip.volume,
			...(clip.label ? { label: clip.label } : {}),
		});
		if (clip.audioFadeIn || clip.audioFadeOut || clip.pan) {
			ops.push({ type: 'set_clip', id, ...(clip.audioFadeIn ? { audioFadeIn: clip.audioFadeIn } : {}), ...(clip.audioFadeOut ? { audioFadeOut: clip.audioFadeOut } : {}), ...(clip.pan ? { pan: clip.pan } : {}) });
		}
		if (clip.transform) {
			const { x, y, scale, rotate, opacity, flipH, flipV, crop } = clip.transform;
			ops.push({ type: 'set_transform', id, x, y, scale, rotate, opacity, ...(flipH !== undefined ? { flipH } : {}), ...(flipV !== undefined ? { flipV } : {}), ...(crop ? { crop } : {}) });
		}
		if (clip.text) {
			const { size, color, background, font, bold, align } = clip.text;
			ops.push({ type: 'set_text', id, size, color, ...(background ? { background } : {}), ...(font ? { font } : {}), ...(bold !== undefined ? { bold } : {}), ...(align ? { align } : {}) });
		}
		(clip.effects ?? []).forEach((effect, index) => {
			const effectId = `${id}-fx${index + 1}`;
			ops.push({ type: 'add_effect', clip: id, effect: effect.type, params: effect.params, id: effectId, ...(effect.file ? { file: effect.file } : {}) });
			if (effect.off) {
				ops.push({ type: 'update_effect', clip: id, id: effectId, off: true });
			}
		});
		for (const prop of STUDIO_KEYFRAME_PROPS) {
			const keys = clip.keyframes?.[prop];
			if (keys?.length) {
				ops.push({ type: 'set_keyframes', id, prop, keys });
			}
		}
		for (const [edge, transition] of [['in', clip.transitionIn], ['out', clip.transitionOut]] as const) {
			if (transition) {
				ops.push({ type: 'set_transition', id, edge, transition: transition.type, duration: transition.duration, ...(transition.ease ? { ease: transition.ease } : {}) });
			}
		}
	}
	return { ops, ids };
}

/** Clips moved together by `delta` seconds (the earliest never before 0:00): one move_clip each. */
export function studioNudgeOps(clips: readonly IStudioClip[], delta: number): IStudioOp[] {
	if (!clips.length) {
		return [];
	}
	const shift = Math.max(delta, -Math.min(...clips.map(clip => clip.start)));
	return Math.abs(shift) < 1e-6 ? [] : clips.map(clip => ({ type: 'move_clip', id: clip.id, start: Math.max(0, Math.round((clip.start + shift) * 1e6) / 1e6) }));
}

//#endregion
