/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStudioOp, MIN_CLIP_SECONDS } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { IStudioAsset, IStudioClip, IStudioCrop, IStudioEffect, IStudioProject, IStudioTrack, IStudioTransform, IStudioTransition, STUDIO_EFFECTS, STUDIO_IDENTITY_TRANSFORM, studioClipEnd, studioKeyframeValue, studioSnap, StudioTrackKind, StudioTransitionType } from '../../../../../services/voltRuntime/common/studio/studioProject.js';

/**
 * The arithmetic of the Studio editor, kept apart from its DOM: where a time sits on the timeline,
 * what a drag or a trim amounts to as operations, what time of its source a clip shows at a
 * timeline time, and the CSS that stands in for a clip's transform and effects in the live preview.
 */

//#region Time and pixels

/** A time axis as the timeline shows it: `pad` pixels before 0:00, scrolled by `scroll`. */
export interface IStudioTimeScale {
	readonly pixelsPerSecond: number;
	readonly scroll: number;
	readonly pad: number;
}

export function studioTimeToX(time: number, scale: IStudioTimeScale): number {
	return scale.pad + time * scale.pixelsPerSecond - scale.scroll;
}

export function studioXToTime(x: number, scale: IStudioTimeScale): number {
	return scale.pixelsPerSecond > 0 ? Math.max(0, (x + scale.scroll - scale.pad) / scale.pixelsPerSecond) : 0;
}

/** The zoom at which `duration` seconds fill a view `width` pixels wide. */
export function studioFitZoom(duration: number, width: number, pad: number): number {
	return Math.max(0.01, (Math.max(1, width) - 2 * pad) / Math.max(0.5, duration));
}

/** The scroll that keeps the time under `anchorX` under it after the zoom changes. */
export function studioZoomScroll(anchorX: number, scale: IStudioTimeScale, nextPixelsPerSecond: number): number {
	const time = studioXToTime(anchorX, scale);
	return Math.max(0, scale.pad + time * nextPixelsPerSecond - anchorX);
}

//#endregion

//#region Dragging clips

/** Whether a clip on a `from` track may sit on a `to` track: sound stays with sound, pictures with pictures. */
export function studioTracksCompatible(from: StudioTrackKind, to: StudioTrackKind): boolean {
	return (from === 'audio') === (to === 'audio');
}

/** Whether an asset (or a text, when undefined) may be placed on a track of this kind. */
export function studioTrackTakesAsset(track: StudioTrackKind, asset: IStudioAsset['kind'] | undefined): boolean {
	if (asset === undefined || asset === 'image') {
		return track !== 'audio';
	}
	return asset === 'audio' ? track === 'audio' : true;
}

export interface IStudioSnapOptions {
	/** Candidate times (studioSnapTimes), and how close in seconds counts. Undefined: only frames. */
	readonly times?: readonly number[];
	readonly within: number;
	readonly fps: number;
}

export interface IStudioMovePlan {
	/** Each dragged clip's new start. */
	readonly starts: ReadonlyMap<string, number>;
	/** The track the clips go to, when the drag left their own. */
	readonly trackId?: string;
	/** The timeline time the drag snapped to, for the guide line. */
	readonly snappedAt?: number;
}

/**
 * Where dragged clips land. They move together by `delta` seconds; the earliest never goes before
 * 0:00; the start or end of the clip under the pointer (`anchorId`) snaps to a nearby edge, marker
 * or frame. `trackId` is given only when every dragged clip may sit on that track.
 */
export function planStudioMove(project: IStudioProject, clipIds: readonly string[], anchorId: string, delta: number, targetTrackId: string | undefined, snap: IStudioSnapOptions): IStudioMovePlan {
	const clips = project.clips.filter(clip => clipIds.includes(clip.id));
	const anchor = clips.find(clip => clip.id === anchorId) ?? clips[0];
	if (!anchor) {
		return { starts: new Map() };
	}
	const earliest = Math.min(...clips.map(clip => clip.start));
	let shift = Math.max(delta, -earliest);
	let snappedAt: number | undefined;
	const wanted = anchor.start + shift;
	const times = (snap.times ?? []).filter(time => !clips.some(clip => time === clip.start || time === studioClipEnd(clip)));
	const byStart = studioSnap(wanted, times, snap.within, snap.fps);
	const byEnd = studioSnap(wanted + anchor.duration, times, snap.within, snap.fps) - anchor.duration;
	const startIsEdge = times.includes(byStart);
	const endIsEdge = times.includes(byEnd + anchor.duration);
	// An edge beats a frame; of two edges, the nearer.
	const next = endIsEdge && (!startIsEdge || Math.abs(byEnd - wanted) < Math.abs(byStart - wanted)) ? byEnd : byStart;
	if (startIsEdge || endIsEdge) {
		snappedAt = next === byStart && startIsEdge ? byStart : next + anchor.duration;
	}
	shift = Math.max(next - anchor.start, -earliest);
	// They keep their distances from each other: only the clip under the pointer is put on an edge or a frame.
	const starts = new Map(clips.map(clip => [clip.id, Math.max(0, Math.round((clip.start + shift) * 1e6) / 1e6)]));
	const target = targetTrackId ? project.tracks.find(track => track.id === targetTrackId) : undefined;
	const kinds = new Map(project.tracks.map(track => [track.id, track]));
	const fits = !!target && !target.locked && clips.every(clip => {
		const from = kinds.get(clip.trackId);
		return !!from && studioTracksCompatible(from.kind, target.kind);
	});
	// Clips from several tracks keep their own tracks: only a drag of one track's clips changes track.
	const oneTrack = clips.every(clip => clip.trackId === anchor.trackId);
	return { starts, ...(fits && oneTrack && target!.id !== anchor.trackId ? { trackId: target!.id } : {}), ...(snappedAt !== undefined ? { snappedAt } : {}) };
}

/** The move as operations: one move_clip per clip that actually changes. */
export function studioMoveOps(project: IStudioProject, plan: IStudioMovePlan): IStudioOp[] {
	const ops: IStudioOp[] = [];
	for (const [id, start] of plan.starts) {
		const clip = project.clips.find(candidate => candidate.id === id);
		if (!clip) {
			continue;
		}
		const moved = Math.abs(clip.start - start) > 1e-6;
		const changedTrack = plan.trackId !== undefined && plan.trackId !== clip.trackId;
		if (moved || changedTrack) {
			ops.push({ type: 'move_clip', id, ...(moved ? { start } : {}), ...(changedTrack ? { track: plan.trackId } : {}) });
		}
	}
	return ops;
}

export interface IStudioTrimPlan {
	readonly start: number;
	readonly end: number;
	readonly snappedAt?: number;
}

/**
 * A clip's edge dragged to `time`: it snaps, never crosses the other edge, and never shows media
 * the asset does not have (before its first frame or after its last).
 */
export function planStudioTrim(clip: IStudioClip, asset: IStudioAsset | undefined, edge: 'start' | 'end', time: number, snap: IStudioSnapOptions): IStudioTrimPlan {
	const end = studioClipEnd(clip);
	const snapped = studioSnap(time, snap.times ?? [], snap.within, snap.fps);
	const onEdge = (snap.times ?? []).includes(snapped);
	const media = asset && asset.kind !== 'image' && asset.duration !== undefined ? asset : undefined;
	if (edge === 'start') {
		const earliest = Math.max(0, media ? clip.start - clip.in / clip.speed : 0);
		const start = Math.min(Math.max(snapped, earliest), end - MIN_CLIP_SECONDS);
		return { start, end, ...(onEdge && start === snapped ? { snappedAt: snapped } : {}) };
	}
	const latest = media ? clip.start + (media.duration! - clip.in) / clip.speed : Infinity;
	const next = Math.max(Math.min(snapped, latest), clip.start + MIN_CLIP_SECONDS);
	return { start: clip.start, end: next, ...(onEdge && next === snapped ? { snappedAt: snapped } : {}) };
}

/** The trim as an operation; undefined when the edge did not move. */
export function studioTrimOp(clip: IStudioClip, plan: IStudioTrimPlan): IStudioOp | undefined {
	const start = Math.abs(plan.start - clip.start) > 1e-6;
	const end = Math.abs(plan.end - studioClipEnd(clip)) > 1e-6;
	return start || end ? { type: 'trim_clip', id: clip.id, ...(start ? { start: plan.start } : {}), ...(end ? { end: plan.end } : {}) } : undefined;
}

/** Split at `time`: the selected clips under it, or with none selected there every clip on an unlocked track. */
export function studioSplitOps(project: IStudioProject, time: number, selected: ReadonlySet<string>): IStudioOp[] {
	const locked = new Set(project.tracks.filter(track => track.locked).map(track => track.id));
	const under = project.clips.filter(clip => !locked.has(clip.trackId) && time - clip.start > MIN_CLIP_SECONDS && studioClipEnd(clip) - time > MIN_CLIP_SECONDS);
	const picked = under.filter(clip => selected.has(clip.id));
	return (picked.length ? picked : under).map(clip => ({ type: 'split_clip', id: clip.id, at: time }));
}

/** The first unlocked track an asset (or a text) can go on, topmost picture track first. */
export function studioTrackFor(project: IStudioProject, asset: IStudioAsset['kind'] | undefined): IStudioTrack | undefined {
	const wanted: readonly StudioTrackKind[] = asset === 'audio' ? ['audio'] : asset === undefined ? ['text'] : ['video', 'overlay'];
	for (const kind of wanted) {
		const track = project.tracks.find(candidate => candidate.kind === kind && !candidate.locked);
		if (track) {
			return track;
		}
	}
	return undefined;
}

//#endregion

//#region The live preview

/** The time of its source a clip shows at timeline time `at`. */
export function studioSourceTime(clip: Pick<IStudioClip, 'start' | 'in' | 'speed'>, at: number): number {
	return Math.max(0, clip.in + (at - clip.start) * clip.speed);
}

/** A media element is taken back to where it should be only when it has drifted this far, in seconds. */
export const STUDIO_MAX_DRIFT = 0.08;

/** Whether an element playing at `actual` must be seeked to `wanted`: while paused every frame counts. */
export function studioNeedsSeek(actual: number, wanted: number, playing: boolean): boolean {
	return Math.abs(actual - wanted) > (playing ? STUDIO_MAX_DRIFT : 0.5 / 60);
}

/** A clip's loudness at `at`, 0 to 1 for a media element: its volume, its audio fades, its track's mute. */
export function studioClipGain(clip: Pick<IStudioClip, 'start' | 'duration' | 'volume' | 'audioFadeIn' | 'audioFadeOut'>, at: number, muted: boolean): number {
	if (muted) {
		return 0;
	}
	const into = at - clip.start;
	const left = clip.start + clip.duration - at;
	let gain = clip.volume;
	if (clip.audioFadeIn && clip.audioFadeIn > 0) {
		gain *= Math.min(1, Math.max(0, into / clip.audioFadeIn));
	}
	if (clip.audioFadeOut && clip.audioFadeOut > 0) {
		gain *= Math.min(1, Math.max(0, left / clip.audioFadeOut));
	}
	// An element cannot play louder than its source; the render can.
	return Math.min(1, Math.max(0, gain));
}

/** The largest box of shape `ratio` (width over height) inside `width` by `height`. */
export function studioFitBox(width: number, height: number, ratio: number): { readonly width: number; readonly height: number } {
	const safe = ratio > 0 ? ratio : 16 / 9;
	const w = Math.min(width, height * safe);
	return { width: Math.max(1, w), height: Math.max(1, w / safe) };
}

/** A clip's box in the frame, in fractions of the frame: its centre and its size before rotation. */
export interface IStudioLayerBox {
	readonly centerX: number;
	readonly centerY: number;
	readonly width: number;
	readonly height: number;
}

/**
 * Where a picture of shape `sourceRatio` sits in a frame of shape `frameRatio` under `transform`:
 * at scale 1 it fits the frame (letterboxed); a crop makes the picture the cropped part's shape.
 */
export function studioLayerBox(sourceRatio: number, frameRatio: number, transform: IStudioTransform | undefined): IStudioLayerBox {
	const t = transform ?? STUDIO_IDENTITY_TRANSFORM;
	const crop = t.crop;
	const shape = (sourceRatio > 0 ? sourceRatio : frameRatio) * (crop ? crop.w / crop.h : 1);
	// In fractions of the frame: full width when the picture is wider than the frame, else full height.
	const width = shape >= frameRatio ? 1 : shape / frameRatio;
	const height = shape >= frameRatio ? frameRatio / shape : 1;
	return { centerX: 0.5 + t.x, centerY: 0.5 + t.y, width: width * t.scale, height: height * t.scale };
}

/** The CSS `transform` of a layer placed by its centre: turned and flipped about it. */
export function studioLayerTransformCss(transform: IStudioTransform | undefined): string {
	const t = transform ?? STUDIO_IDENTITY_TRANSFORM;
	return `translate(-50%, -50%) rotate(${t.rotate}deg) scale(${t.flipH ? -1 : 1}, ${t.flipV ? -1 : 1})`;
}

/** How the media inside a cropped layer is sized and placed, in percent of the layer. */
export function studioCropCss(crop: IStudioCrop | undefined): { readonly width: string; readonly height: string; readonly left: string; readonly top: string } {
	if (!crop) {
		return { width: '100%', height: '100%', left: '0', top: '0' };
	}
	return { width: `${100 / crop.w}%`, height: `${100 / crop.h}%`, left: `${-crop.x / crop.w * 100}%`, top: `${-crop.y / crop.h * 100}%` };
}

/**
 * CSS that stands in for a clip's effects in the live preview: a `filter`, an opacity factor (the
 * picture fades) and a vignette strength. Blur is in frame pixels, scaled to the preview by
 * `pixelScale`. Sharpen and grain have no CSS stand-in: the render draws them.
 */
export function studioEffectsCss(effects: readonly IStudioEffect[] | undefined, clip: Pick<IStudioClip, 'start' | 'duration'>, at: number, pixelScale: number): { readonly filter: string; readonly opacity: number; readonly vignette: number; readonly exact: boolean } {
	const filters: string[] = [];
	let opacity = 1;
	let vignette = 0;
	let exact = true;
	for (const effect of effects ?? []) {
		if (effect.off) {
			continue;
		}
		const value = (name: string) => effect.params[name] ?? 0;
		switch (effect.type) {
			case 'blur': filters.push(`blur(${Math.max(0, value('radius') * pixelScale).toFixed(2)}px)`); exact = false; break;
			case 'brightness': filters.push(`brightness(${(1 + value('value')).toFixed(3)})`); exact = false; break;
			case 'contrast': filters.push(`contrast(${value('value').toFixed(3)})`); exact = false; break;
			case 'saturation': filters.push(`saturate(${value('value').toFixed(3)})`); exact = false; break;
			case 'grayscale': filters.push('grayscale(1)'); break;
			case 'temperature': {
				// Warm: a little sepia; cold: a turn of the hue towards blue.
				const amount = value('value');
				filters.push(amount >= 0 ? `sepia(${(amount * 0.45).toFixed(3)})` : `hue-rotate(${(amount * 18).toFixed(1)}deg) saturate(${(1 + amount * -0.15).toFixed(3)})`);
				exact = false;
				break;
			}
			case 'vignette': vignette = Math.max(vignette, value('amount')); exact = false; break;
			case 'fadeIn': if (value('seconds') > 0) { opacity *= Math.min(1, Math.max(0, (at - clip.start) / value('seconds'))); } break;
			case 'fadeOut': if (value('seconds') > 0) { opacity *= Math.min(1, Math.max(0, (clip.start + clip.duration - at) / value('seconds'))); } break;
			// A stop doubles the light: close in CSS, which multiplies in sRGB and not in linear light.
			case 'exposure': filters.push(`brightness(${Math.pow(2, value('stops')).toFixed(3)})`); exact = false; break;
			// CSS turns the hue in its own (luminance keeping) way, not the render's.
			case 'hue': filters.push(`hue-rotate(${value('degrees').toFixed(1)}deg)`); exact = false; break;
			case 'tint': if (value('value')) { filters.push(`hue-rotate(${(value('value') * -14).toFixed(1)}deg)`); } exact = false; break;
			// No gamma, tone ranges, wheels or curves in CSS: the nearest brightness and contrast, to show which way it goes.
			case 'gamma': {
				const gamma = effect.params.value ?? 1;
				filters.push(`brightness(${(1 + (gamma - 1) * 0.22).toFixed(3)}) contrast(${Math.max(0.5, 1 - (gamma - 1) * 0.08).toFixed(3)})`);
				exact = false;
				break;
			}
			case 'tones': {
				const lift = value('highlights') + value('shadows') + value('whites') + value('blacks');
				const spread = value('highlights') + value('whites') - value('shadows') - value('blacks');
				filters.push(`brightness(${(1 + lift * 0.08).toFixed(3)}) contrast(${Math.max(0.4, 1 + spread * 0.12).toFixed(3)})`);
				exact = false;
				break;
			}
			case 'wheels': {
				const gain = (value('gainR') + value('gainG') + value('gainB')) / 3;
				const mid = (value('gammaR') + value('gammaG') + value('gammaB')) / 3;
				if (gain || mid) {
					filters.push(`brightness(${Math.max(0, 1 + gain * 0.5 + mid * 0.2).toFixed(3)})`);
				}
				exact = false;
				break;
			}
			case 'curve': filters.push(`contrast(${Math.max(0.3, 1 + value('amount') * 0.45).toFixed(3)})`); exact = false; break;
			default:
				// A sound effect changes nothing in the picture; anything else (sharpen, grain, a LUT) only the render draws.
				if ((STUDIO_EFFECTS[effect.type] as { kind?: string } | undefined)?.kind !== 'audio') {
					exact = false;
				}
		}
	}
	return { filter: filters.join(' '), opacity, vignette, exact };
}

/** The effects the before/after view keeps: fades are part of the cut, not of the look. */
export function studioBypassedEffects(effects: readonly IStudioEffect[] | undefined): readonly IStudioEffect[] {
	return (effects ?? []).filter(effect => effect.type === 'fadeIn' || effect.type === 'fadeOut');
}

/** A clip's transform at timeline time `at`: its fixed one, with the keyframed properties at their value there. */
export function studioTransformAt(clip: Pick<IStudioClip, 'start' | 'transform' | 'keyframes'>, at: number): IStudioTransform {
	const base = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
	const keys = clip.keyframes;
	if (!keys || !(keys.x || keys.y || keys.scale || keys.rotate || keys.opacity)) {
		return base;
	}
	const local = at - clip.start;
	return {
		...base,
		x: studioKeyframeValue(keys.x, local) ?? base.x,
		y: studioKeyframeValue(keys.y, local) ?? base.y,
		scale: studioKeyframeValue(keys.scale, local) ?? base.scale,
		rotate: studioKeyframeValue(keys.rotate, local) ?? base.rotate,
		opacity: studioKeyframeValue(keys.opacity, local) ?? base.opacity,
	};
}

/** A transition under way at `at`: how far the clip is in (0 not at all, 1 fully), eased. */
export interface IStudioTransitionState {
	readonly type: StudioTransitionType;
	readonly phase: 'in' | 'out';
	readonly amount: number;
}

function transitionAmount(transition: IStudioTransition, k: number): number {
	return studioKeyframeValue([{ t: 0, value: 0, ease: transition.ease ?? 'inOut' }, { t: 1, value: 1 }], Math.min(1, Math.max(0, k))) ?? 1;
}

/** The transition a clip is in at `at`, if any. Coming in wins when both overlap in a very short clip. */
export function studioTransitionAt(clip: Pick<IStudioClip, 'start' | 'duration' | 'transitionIn' | 'transitionOut'>, at: number): IStudioTransitionState | undefined {
	const local = at - clip.start;
	const coming = clip.transitionIn;
	if (coming && coming.duration > 0 && local < coming.duration) {
		return { type: coming.type, phase: 'in', amount: transitionAmount(coming, local / coming.duration) };
	}
	const leaving = clip.transitionOut;
	if (leaving && leaving.duration > 0 && clip.duration - local < leaving.duration) {
		return { type: leaving.type, phase: 'out', amount: transitionAmount(leaving, (clip.duration - local) / leaving.duration) };
	}
	return undefined;
}

/** What a transition does to a layer, in CSS terms. `dx`, `dy` are in frames (1 is the frame's width or height). */
export interface IStudioTransitionCss {
	readonly opacity: number;
	readonly brightness: number;
	readonly clipPath: string;
	readonly dx: number;
	readonly dy: number;
	readonly scale: number;
}

export const STUDIO_NO_TRANSITION: IStudioTransitionCss = { opacity: 1, brightness: 1, clipPath: '', dx: 0, dy: 0, scale: 1 };

/**
 * CSS for a clip part-way through a transition. `over` says whether the clip before it is held
 * under it (then a dip to black is two halves: that one goes dark, this one comes up from dark).
 */
export function studioTransitionCss(state: IStudioTransitionState | undefined, over: boolean): IStudioTransitionCss {
	if (!state) {
		return STUDIO_NO_TRANSITION;
	}
	const v = state.amount;
	const gone = 1 - v;
	const percent = (gone * 100).toFixed(2);
	switch (state.type) {
		case 'dissolve': return { ...STUDIO_NO_TRANSITION, opacity: v };
		case 'fade': return state.phase === 'in' && over
			? { ...STUDIO_NO_TRANSITION, opacity: v < 0.5 ? 0 : 1, brightness: Math.max(0, v * 2 - 1) }
			: { ...STUDIO_NO_TRANSITION, brightness: v };
		// The wipe's edge travels the way its name says, uncovering the clip behind it.
		case 'wipeLeft': return { ...STUDIO_NO_TRANSITION, clipPath: `inset(0 0 0 ${percent}%)` };
		case 'wipeRight': return { ...STUDIO_NO_TRANSITION, clipPath: `inset(0 ${percent}% 0 0)` };
		case 'wipeUp': return { ...STUDIO_NO_TRANSITION, clipPath: `inset(${percent}% 0 0 0)` };
		case 'wipeDown': return { ...STUDIO_NO_TRANSITION, clipPath: `inset(0 0 ${percent}% 0)` };
		case 'slideLeft': return { ...STUDIO_NO_TRANSITION, dx: gone };
		case 'slideRight': return { ...STUDIO_NO_TRANSITION, dx: -gone };
		case 'slideUp': return { ...STUDIO_NO_TRANSITION, dy: gone };
		case 'slideDown': return { ...STUDIO_NO_TRANSITION, dy: -gone };
		case 'zoom': return { ...STUDIO_NO_TRANSITION, opacity: Math.min(1, v * 1.5), scale: 0.6 + 0.4 * v };
		default: return STUDIO_NO_TRANSITION;
	}
}

/** How dark the held clip under an incoming one is: only a dip to black darkens it (in its first half). */
export function studioHeldBrightness(state: IStudioTransitionState | undefined): number {
	return state?.type === 'fade' && state.phase === 'in' ? Math.max(0, 1 - state.amount * 2) : 1;
}

/**
 * The clip whose last frame stays under `clip` while `clip` comes in: the one that ends where
 * `clip` starts on the same track (within half a frame), during `clip`'s transitionIn.
 */
export function studioHeldClip(project: Pick<IStudioProject, 'clips' | 'fps'>, clip: IStudioClip, at: number): IStudioClip | undefined {
	const coming = clip.transitionIn;
	if (!coming || !(coming.duration > 0) || at < clip.start || at - clip.start >= coming.duration) {
		return undefined;
	}
	const within = 0.5 / (project.fps > 0 ? project.fps : 30) + 1e-6;
	let best: IStudioClip | undefined;
	for (const candidate of project.clips) {
		if (candidate.trackId === clip.trackId && candidate.id !== clip.id && Math.abs(studioClipEnd(candidate) - clip.start) <= within && (!best || candidate.start > best.start)) {
			best = candidate;
		}
	}
	return best;
}

/**
 * A clip's level at `at` for a gain node: its volume (keyframed when it has volume keys), its
 * audio fades, and its transitions, which on a sound are fades of their length. Not clamped: a
 * gain node, unlike a media element, can play louder than the source (up to 2).
 */
export function studioClipLevel(clip: Pick<IStudioClip, 'start' | 'duration' | 'volume' | 'audioFadeIn' | 'audioFadeOut' | 'keyframes' | 'transitionIn' | 'transitionOut'>, at: number): number {
	const into = at - clip.start;
	const left = clip.start + clip.duration - at;
	if (into < 0 || left < 0) {
		return 0;
	}
	let gain = studioKeyframeValue(clip.keyframes?.volume, into) ?? clip.volume;
	if (clip.audioFadeIn && clip.audioFadeIn > 0) {
		gain *= Math.min(1, into / clip.audioFadeIn);
	}
	if (clip.audioFadeOut && clip.audioFadeOut > 0) {
		gain *= Math.min(1, left / clip.audioFadeOut);
	}
	if (clip.transitionIn && clip.transitionIn.duration > 0) {
		gain *= Math.min(1, into / clip.transitionIn.duration);
	}
	if (clip.transitionOut && clip.transitionOut.duration > 0) {
		gain *= Math.min(1, left / clip.transitionOut.duration);
	}
	return Math.min(2, Math.max(0, gain));
}

/** "00:01:05:12": hours, minutes, seconds and the frame within the second (non-drop-frame). */
export function studioTimecode(seconds: number, fps: number): string {
	const rate = Math.max(1, Math.round(fps > 0 ? fps : 30));
	const frames = Math.max(0, Math.round(seconds * rate));
	const two = (value: number) => String(value).padStart(2, '0');
	const total = Math.floor(frames / rate);
	return `${two(Math.floor(total / 3600))}:${two(Math.floor(total / 60) % 60)}:${two(total % 60)}:${String(frames % rate).padStart(rate > 100 ? 3 : 2, '0')}`;
}

/** Where the picture or the sound changes: every clip's first and last moment, in order. */
export function studioCutTimes(project: Pick<IStudioProject, 'clips'>): number[] {
	const times = new Set<number>();
	for (const clip of project.clips) {
		times.add(Math.round(clip.start * 1e6) / 1e6);
		times.add(Math.round(studioClipEnd(clip) * 1e6) / 1e6);
	}
	return [...times].sort((a, b) => a - b);
}

/** The cut before (-1) or after (1) `time`; undefined at the ends. */
export function studioAdjacentCut(cuts: readonly number[], time: number, direction: -1 | 1, fps: number): number | undefined {
	const slack = 0.5 / (fps > 0 ? fps : 30);
	if (direction > 0) {
		return cuts.find(cut => cut > time + slack);
	}
	for (let i = cuts.length - 1; i >= 0; i--) {
		if (cuts[i] < time - slack) {
			return cuts[i];
		}
	}
	return undefined;
}

/**
 * The part of a vertical frame that TikTok's and Reels' own interface covers, as fractions of the
 * frame: 220 px at the top, 420 px at the bottom and 120 px at the right of 1080 by 1920.
 */
export const STUDIO_SOCIAL_SAFE = { top: 220 / 1920, bottom: 420 / 1920, right: 120 / 1080 } as const;

/** Title safe is the middle 80% of the frame, action safe the middle 90%. */
export const STUDIO_TITLE_SAFE = 0.1;
export const STUDIO_ACTION_SAFE = 0.05;

export interface IStudioSnapMove {
	readonly x: number;
	readonly y: number;
	/** Guide lines to show, as fractions of the frame from its left (vertical lines) or top (horizontal). */
	readonly vertical: readonly number[];
	readonly horizontal: readonly number[];
}

/**
 * A layer dragged to centre `x`, `y` (fractions of the frame from its middle), `width` by `height`
 * (fractions of the frame; 0 for a thing without a box): its centre holds on to the frame's centre
 * and its edges to the frame's edges when they come within `within`.
 */
export function studioSnapMove(x: number, y: number, width: number, height: number, within: number): IStudioSnapMove {
	const axis = (value: number, size: number): { value: number; guides: number[] } => {
		const candidates: { readonly to: number; readonly guide: number }[] = [{ to: 0, guide: 0.5 }];
		if (size > 0) {
			candidates.push({ to: -0.5 + size / 2, guide: 0 }, { to: 0.5 - size / 2, guide: 1 });
		}
		let best: { readonly to: number; readonly guide: number } | undefined;
		for (const candidate of candidates) {
			if (Math.abs(value - candidate.to) <= within && (!best || Math.abs(value - candidate.to) < Math.abs(value - best.to))) {
				best = candidate;
			}
		}
		if (!best) {
			return { value, guides: [] };
		}
		// A layer exactly as wide as the frame sits on the centre and both edges at once.
		return { value: best.to, guides: candidates.filter(candidate => Math.abs(candidate.to - best.to) < 1e-6).map(candidate => candidate.guide) };
	};
	const horizontal = axis(x, width);
	const vertical = axis(y, height);
	return { x: horizontal.value, y: vertical.value, vertical: horizontal.guides, horizontal: vertical.guides };
}

//#endregion

//#region Words

/** "+2 changed" as "start 1.00 -> 2.00, duration 4.00 -> 3.00": what differs between two values of a thing. */
export function describeStudioChange(before: unknown, after: unknown): string {
	const show = (value: unknown): string => {
		if (typeof value === 'number') {
			return String(Math.round(value * 1000) / 1000);
		}
		if (typeof value === 'string') {
			return value.length > 40 ? `${value.slice(0, 37)}...` : value;
		}
		if (value === undefined) {
			return 'none';
		}
		const text = JSON.stringify(value);
		return text.length > 60 ? `${text.slice(0, 57)}...` : text;
	};
	const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
	if (before === undefined) {
		return 'added';
	}
	if (after === undefined) {
		return 'removed';
	}
	if (!isObject(before) || !isObject(after)) {
		return `${show(before)} -> ${show(after)}`;
	}
	const parts: string[] = [];
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
			parts.push(`${key} ${show(before[key])} -> ${show(after[key])}`);
		}
	}
	return parts.join(', ') || 'unchanged';
}

//#endregion
