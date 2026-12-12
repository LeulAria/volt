/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { evenTimestamps, formatMediaTimestamp, MEDIA_EXTRA_PATH, MEDIA_FACT_MARK, MEDIA_MISSING_MARK, MEDIA_OUT_MARK, sheetCellWidth, sheetGrid, shellQuote } from '../tools/mediaInspect.js';
import { IStudioAsset, IStudioClip, IStudioEffect, IStudioKeyframe, IStudioProject, IStudioTrack, STUDIO_IDENTITY_TRANSFORM, studioClipEnd, studioDuration, StudioEase, studioKeyframeValue, studioTrackAudible, StudioTransitionType } from './studioProject.js';

/**
 * A Studio project as one ffmpeg run: the frame's background, every picture clip scaled, turned
 * and laid over what is under it (bottom track first), texts drawn on top, and every sound trimmed,
 * retimed, faded, delayed to its place and mixed. The same graph draws one frame, a small preview of
 * a stretch, or the full export; only the window of time, the size and the encoder differ.
 *
 * Each media clip is its own input, opened at the clip's in point (`-ss`, `-t`): one shared input
 * `split` between clips makes ffmpeg hold every frame of the later clips in memory until the
 * timeline reaches them. Times in the graph count from the window's start, so a frame near the end
 * of an hour costs the same as one at the start.
 *
 * What moves over a clip's length (its keys, its transitions) is written as ffmpeg expressions of
 * the clip's own time, all built by `studioKeyframeExpr` from lists of keys, so the picture ffmpeg
 * draws at a time is the one `studioKeyframeValue` gives for it.
 */
export type StudioRenderKind = 'export' | 'preview' | 'frame';

export interface IStudioRenderSpec {
	readonly kind: StudioRenderKind;
	/** `frame`: the timeline time to draw. */
	readonly at?: number;
	/** `preview` and `export`: the stretch to render (default: all of it). */
	readonly from?: number;
	readonly to?: number;
	/** Longest side of a preview or frame, in pixels. An export is the project's frame. */
	readonly size?: number;
	/** `frame`: words drawn in its top left corner (a contact sheet's timestamps). */
	readonly label?: string;
}

export interface IStudioRenderPlan {
	/** ffmpeg's arguments, the output last. */
	readonly args: readonly string[];
	/** Seconds of timeline the output holds. */
	readonly duration: number;
	readonly from: number;
	readonly width: number;
	readonly height: number;
}

export const STUDIO_PREVIEW_SIZE = 640;
export const STUDIO_FRAME_SIZE = 960;
const AUDIO_RATE = 48000;
/**
 * The master limiter works on the sound four times oversampled, so the peaks between samples are held
 * too, and half a dB under the -1 dBTP it promises: bringing the sound back down to 48 kHz lets peaks
 * grow again by about that much (measured on noise driven hard into it: -0.5 dBTP with the ceiling at -1).
 */
const LIMITER_RATE = 192000;
const LIMITER_CEILING_DB = -1.5;
const STEREO = 'aformat=sample_fmts=fltp:channel_layouts=stereo';

/** A number as ffmpeg reads it: no exponent, at most four decimals. */
function n(value: number): string {
	const rounded = Math.round(value * 10000) / 10000;
	return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** A number inside an expression: a negative one in brackets. */
function term(value: number): string {
	const text = n(value);
	return text.startsWith('-') ? `(${text})` : text;
}

function even(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

/** A color as ffmpeg reads it: "#1a2b3c" to "0x1a2b3c"; a plain name as it is. */
export function studioFfmpegColor(color: string | undefined, fallback: string): string {
	const value = (color ?? '').trim();
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
	if (short) {
		return `0x${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
	}
	if (/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) {
		return `0x${value.slice(1).toLowerCase()}`;
	}
	return /^[a-z]{3,20}$/i.test(value) ? value.toLowerCase() : fallback;
}

/**
 * A value inside a filter of `-filter_complex`. It is read twice: by the graph (which takes
 * `\ ' [ ] , ;`) and by the filter's own options (which take `\ ' :`), so each layer is escaped.
 */
export function studioFilterValue(value: string): string {
	const option = value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'').replace(/:/g, '\\:');
	return option.replace(/[\\'\[\],;]/g, '\\$&');
}

/** atempo takes 0.5 to 2 at a time: a chain of them covers any speed. */
export function studioAtempoChain(speed: number): string[] {
	const filters: string[] = [];
	let rest = speed > 0 ? speed : 1;
	while (rest > 2 + 1e-9) {
		filters.push('atempo=2');
		rest /= 2;
	}
	while (rest < 0.5 - 1e-9) {
		filters.push('atempo=0.5');
		rest /= 0.5;
	}
	if (Math.abs(rest - 1) > 1e-6) {
		filters.push(`atempo=${n(rest)}`);
	}
	return filters;
}

//#region What moves: keys and transitions as expressions

function easeExpr(ease: StudioEase | undefined, k: string): string {
	switch (ease ?? 'inOut') {
		case 'linear': return k;
		case 'in': return `pow(${k},3)`;
		case 'out': return `(1-pow(1-${k},3))`;
		case 'hold': return '0';
		default: return `if(lt(${k},0.5),4*pow(${k},3),1-pow(2-2*${k},3)/2)`;
	}
}

/**
 * A list of keys as an ffmpeg expression of `time` (an expression that gives seconds from the
 * clip's start: `t`, or `(t-1.5)` where the filter counts the timeline). A chain of
 * `if(lte(time, key), stretch, ...)`: the first key's value before it, each stretch eased as the
 * key that starts it says (`hold` keeps the value until the next key), the last key's value after.
 * It gives what `studioKeyframeValue` gives, to the four decimals ffmpeg is told.
 */
export function studioKeyframeExpr(keys: readonly IStudioKeyframe[], time: string): string {
	if (!keys.length) {
		return '0';
	}
	let expr = term(keys[keys.length - 1].value);
	for (let i = keys.length - 1; i >= 1; i--) {
		const a = keys[i - 1];
		const b = keys[i];
		const span = b.t - a.t;
		let stretch: string;
		if (span <= 1e-6) {
			stretch = term(b.value);
		} else if (a.ease === 'hold' || a.value === b.value) {
			stretch = term(a.value);
		} else {
			stretch = `${term(a.value)}+${term(b.value - a.value)}*${easeExpr(a.ease, `((${time}-${n(a.t)})/${n(span)})`)}`;
		}
		expr = `if(lte(${time},${n(b.t)}),${stretch},${expr})`;
	}
	return keys.length > 1 ? `if(lte(${time},${n(keys[0].t)}),${term(keys[0].value)},${expr})` : expr;
}

/** What a transition moves: how see-through the clip is, how dark, where its wipe edge is, how far it has slid, how large it is. */
export type StudioMotionPart = 'alpha' | 'dim' | 'wipeX' | 'wipeY' | 'slideX' | 'slideY' | 'zoom';

const MOTION_PARTS: readonly StudioMotionPart[] = ['alpha', 'dim', 'wipeX', 'wipeY', 'slideX', 'slideY', 'zoom'];
/** Each part when no transition plays. */
export const STUDIO_MOTION_REST: Readonly<Record<StudioMotionPart, number>> = { alpha: 1, dim: 1, wipeX: 1, wipeY: 1, slideX: 0, slideY: 0, zoom: 1 };

/**
 * For each transition: the parts it moves, as [where the part starts when the clip comes in, where
 * it ends when the clip leaves]; between the two the part is at rest.
 * - alpha, dim: 0 gone or black, 1 whole.
 * - wipeX, wipeY: 1 shows all of the clip; from 1 down to 0 less and less of its left (top) is left; from 1 up to 2 less and less of its right (bottom).
 * - slideX, slideY: how far the clip is off its place, in frame widths (heights).
 * - zoom: times the clip's size.
 */
const TRANSITION_MOVES: Readonly<Record<StudioTransitionType, Partial<Record<StudioMotionPart, readonly [number, number]>>>> = {
	dissolve: { alpha: [0, 0] },
	fade: { dim: [0, 0] },
	wipeLeft: { wipeX: [2, 0] },
	wipeRight: { wipeX: [0, 2] },
	wipeUp: { wipeY: [2, 0] },
	wipeDown: { wipeY: [0, 2] },
	slideLeft: { slideX: [1, -1] },
	slideRight: { slideX: [-1, 1] },
	slideUp: { slideY: [1, -1] },
	slideDown: { slideY: [-1, 1] },
	zoom: { zoom: [0.5, 1.5], alpha: [0, 0] },
};

/** How long a clip's transitions really play: neither is longer than the clip, and they do not overlap. */
export function studioTransitionSpans(clip: Pick<IStudioClip, 'duration' | 'transitionIn' | 'transitionOut'>): { readonly in: number; readonly out: number } {
	const coming = clip.transitionIn ? Math.min(clip.transitionIn.duration, clip.duration) : 0;
	const leaving = clip.transitionOut ? Math.min(clip.transitionOut.duration, clip.duration - coming) : 0;
	return { in: coming > 1e-3 ? coming : 0, out: leaving > 1e-3 ? leaving : 0 };
}

/** A clip's transitions as keys per part (clip seconds), the same shape its own keyframes have. Parts no transition moves are left out. */
export function studioTransitionKeys(clip: Pick<IStudioClip, 'duration' | 'transitionIn' | 'transitionOut'>): Partial<Record<StudioMotionPart, IStudioKeyframe[]>> {
	const spans = studioTransitionSpans(clip);
	const result: Partial<Record<StudioMotionPart, IStudioKeyframe[]>> = {};
	for (const part of MOTION_PARTS) {
		const from = spans.in ? TRANSITION_MOVES[clip.transitionIn!.type][part]?.[0] : undefined;
		const to = spans.out ? TRANSITION_MOVES[clip.transitionOut!.type][part]?.[1] : undefined;
		if (from === undefined && to === undefined) {
			continue;
		}
		const rest = STUDIO_MOTION_REST[part];
		const keys: IStudioKeyframe[] = [];
		if (from !== undefined) {
			keys.push({ t: 0, value: from, ease: clip.transitionIn!.ease ?? 'inOut' }, { t: spans.in, value: rest, ease: 'hold' });
		}
		if (to !== undefined) {
			keys.push({ t: clip.duration - spans.out, value: rest, ease: clip.transitionOut!.ease ?? 'inOut' }, { t: clip.duration, value: to });
		}
		result[part] = keys;
	}
	return result;
}

/** Where a clip's transitions have every part `t` seconds into the clip: what a preview draws to match the render. */
export function studioTransitionState(clip: Pick<IStudioClip, 'duration' | 'transitionIn' | 'transitionOut'>, t: number): Record<StudioMotionPart, number> {
	const keys = studioTransitionKeys(clip);
	const state = { ...STUDIO_MOTION_REST };
	for (const part of MOTION_PARTS) {
		state[part] = studioKeyframeValue(keys[part], t) ?? state[part];
	}
	return state;
}

/** A text has no edge to wipe and no size to zoom: every transition but a slide fades it. */
function textFadeKeys(clip: IStudioClip): IStudioKeyframe[] | undefined {
	const spans = studioTransitionSpans(clip);
	const fades = (type: StudioTransitionType | undefined) => !!type && !type.startsWith('slide');
	const keys: IStudioKeyframe[] = [];
	if (spans.in && fades(clip.transitionIn?.type)) {
		keys.push({ t: 0, value: 0, ease: clip.transitionIn!.ease ?? 'inOut' }, { t: spans.in, value: 1, ease: 'hold' });
	}
	if (spans.out && fades(clip.transitionOut?.type)) {
		keys.push({ t: clip.duration - spans.out, value: 1, ease: clip.transitionOut!.ease ?? 'inOut' }, { t: clip.duration, value: 0 });
	}
	return keys.length ? keys : undefined;
}

/** A clip's keys for one property, when it has any. */
function keysOf(clip: IStudioClip, prop: 'x' | 'y' | 'scale' | 'rotate' | 'opacity' | 'volume'): readonly IStudioKeyframe[] | undefined {
	const keys = clip.keyframes?.[prop];
	return keys?.length ? keys : undefined;
}

/** Seconds from a clip's start, in a filter that counts from the window's start. */
function localTime(origin: number): string {
	return Math.abs(origin) < 1e-6 ? 't' : origin > 0 ? `(t-${n(origin)})` : `(t+${n(-origin)})`;
}

//#endregion

//#region Effects

/** Formats that carry transparency: a logo's see-through parts must survive its effects. */
function mayHaveAlpha(asset: IStudioAsset): boolean {
	return asset.kind === 'image' && /\.(?:png|webp|tiff?|avif|gif)$/i.test(asset.path);
}

/** A filter that drops transparency, run on the picture alone and given its transparency back. */
function keepAlpha(filter: string, tag: string): string {
	return `format=rgba,split[${tag}p][${tag}q];[${tag}q]alphaextract[${tag}a];[${tag}p]${filter}[${tag}c];[${tag}c][${tag}a]alphamerge`;
}

interface IEffectChain {
	readonly filters: string[];
	readonly fadeIn: number;
	readonly fadeOut: number;
}

/** Points of a tone curve as `curves` reads them. */
function curve(points: readonly (readonly [number, number])[]): string {
	return `curves=all='${points.map(([x, y]) => `${n(Math.min(1, Math.max(0, x)))}/${n(Math.min(1, Math.max(0, y)))}`).join(' ')}'`;
}

/**
 * A clip's picture effects as filters, in their order (sound effects are `audioEffectChain`'s).
 * `pixels`: how much smaller than the project's frame this render is. `filePath`: where an effect's file is on disk.
 */
function effectChain(effects: readonly IStudioEffect[] | undefined, pixels: number, alpha: boolean, tag: string, filePath: (path: string) => string): IEffectChain {
	const filters: string[] = [];
	let fadeIn = 0;
	let fadeOut = 0;
	let wrapped = 0;
	// These read no transparency: on a see-through picture they run beside it.
	const opaque = (filter: string) => filters.push(alpha ? keepAlpha(filter, `${tag}x${wrapped++}`) : filter);
	for (const effect of effects ?? []) {
		if (effect.off) {
			continue;
		}
		const p = effect.params;
		switch (effect.type) {
			case 'blur': {
				const sigma = (p.radius ?? 0) * pixels / 2;
				if (sigma > 0.05) {
					filters.push(`gblur=sigma=${n(sigma)}`);
				}
				break;
			}
			case 'sharpen':
				if ((p.amount ?? 0) > 0) {
					opaque(`unsharp=lx=5:ly=5:la=${n(p.amount)}`);
				}
				break;
			case 'exposure': {
				// A stop doubles the light: the level that becomes white moves down, or white itself does.
				const gain = Math.pow(2, p.stops ?? 0);
				if (Math.abs(gain - 1) > 1e-3) {
					const level = n(gain > 1 ? 1 / gain : gain);
					filters.push(gain > 1 ? `colorlevels=rimax=${level}:gimax=${level}:bimax=${level}` : `colorlevels=romax=${level}:gomax=${level}:bomax=${level}`);
				}
				break;
			}
			case 'brightness': filters.push(`eq=brightness=${n(p.value ?? 0)}`); break;
			case 'contrast': filters.push(`eq=contrast=${n(p.value ?? 1)}`); break;
			case 'saturation': filters.push(`eq=saturation=${n(p.value ?? 1)}`); break;
			case 'temperature': {
				// Warmer is a lower colour temperature.
				const value = p.value ?? 0;
				if (value) {
					filters.push(`colortemperature=temperature=${Math.round(value > 0 ? 6500 - 3000 * value : 6500 - 5500 * value)}`);
				}
				break;
			}
			case 'tint': {
				// Towards magenta (up) is less green, most of it in the midtones.
				const value = p.value ?? 0;
				if (value) {
					filters.push(`colorbalance=gs=${n(-value * 0.25)}:gm=${n(-value * 0.5)}:gh=${n(-value * 0.25)}`);
				}
				break;
			}
			case 'hue':
				if (p.degrees) {
					filters.push(`hue=h=${n(p.degrees)}`);
				}
				break;
			case 'gamma':
				if (p.value !== undefined && Math.abs(p.value - 1) > 1e-3) {
					opaque(`eq=gamma=${n(p.value)}`);
				}
				break;
			case 'tones': {
				const blacks = p.blacks ?? 0;
				const whites = p.whites ?? 0;
				const shadows = p.shadows ?? 0;
				const highlights = p.highlights ?? 0;
				if (blacks || whites || shadows || highlights) {
					// Blacks and whites move the ends of the curve, shadows and highlights its quarters.
					filters.push(curve([
						blacks >= 0 ? [0, 0.15 * blacks] : [-0.15 * blacks, 0],
						[0.25, 0.25 + 0.15 * shadows],
						[0.75, 0.75 + 0.15 * highlights],
						whites <= 0 ? [1, 1 + 0.15 * whites] : [1 - 0.15 * whites, 1],
					]));
				}
				break;
			}
			case 'wheels': {
				// Lift is the shadows, gamma the midtones, gain the highlights.
				const parts = ([['rs', p.liftR], ['gs', p.liftG], ['bs', p.liftB], ['rm', p.gammaR], ['gm', p.gammaG], ['bm', p.gammaB], ['rh', p.gainR], ['gh', p.gainG], ['bh', p.gainB]] as const)
					.filter(([, value]) => !!value).map(([name, value]) => `${name}=${n(value)}`);
				if (parts.length) {
					filters.push(`colorbalance=${parts.join(':')}`);
				}
				break;
			}
			case 'curve': {
				const amount = p.amount ?? 0;
				if (amount) {
					filters.push(curve([[0, 0], [0.25, 0.25 - 0.1 * amount], [0.75, 0.75 + 0.1 * amount], [1, 1]]));
				}
				break;
			}
			case 'lut': {
				const intensity = Math.min(1, Math.max(0, p.intensity ?? 1));
				if (effect.file && intensity > 0.001) {
					const lut = `lut3d=file=${studioFilterValue(filePath(effect.file))}`;
					const id = `${tag}l${wrapped++}`;
					// Part of the way: the graded picture laid over the plain one.
					filters.push(intensity >= 0.999 ? lut : `format=rgba,split[${id}p][${id}q];[${id}q]${lut}[${id}g];[${id}g][${id}p]blend=all_mode=normal:all_opacity=${n(intensity)}`);
				}
				break;
			}
			case 'grayscale': filters.push('hue=s=0'); break;
			case 'vignette':
				if ((p.amount ?? 0) > 0) {
					opaque(`vignette=angle=${n(p.amount * Math.PI / 2)}`);
				}
				break;
			case 'grain':
				if ((p.amount ?? 0) > 0) {
					opaque(`noise=alls=${Math.round(p.amount * 60)}:allf=t+u`);
				}
				break;
			case 'fadeIn': fadeIn = Math.max(fadeIn, p.seconds ?? 0); break;
			case 'fadeOut': fadeOut = Math.max(fadeOut, p.seconds ?? 0); break;
		}
	}
	return { filters, fadeIn, fadeOut };
}

/** A clip's sound effects as filters, in their order. */
export function studioAudioEffectChain(effects: readonly IStudioEffect[] | undefined): string[] {
	const filters: string[] = [];
	for (const effect of effects ?? []) {
		if (effect.off) {
			continue;
		}
		const p = effect.params;
		switch (effect.type) {
			case 'eq':
				if (p.low) {
					filters.push(`bass=g=${n(p.low)}:f=${n(p.lowFreq ?? 120)}`);
				}
				if (p.mid) {
					filters.push(`equalizer=f=${n(p.midFreq ?? 1000)}:t=q:w=1:g=${n(p.mid)}`);
				}
				if (p.high) {
					filters.push(`treble=g=${n(p.high)}:f=${n(p.highFreq ?? 8000)}`);
				}
				break;
			case 'highpass': filters.push(`highpass=f=${n(p.freq ?? 80)}`); break;
			case 'lowpass': filters.push(`lowpass=f=${n(p.freq ?? 12000)}`); break;
			case 'pitch': {
				// Played faster to raise it, then slowed back to its length: every ffmpeg has these two.
				const ratio = Math.pow(2, (p.semitones ?? 0) / 12);
				if (Math.abs(ratio - 1) > 1e-4) {
					filters.push(`aresample=${AUDIO_RATE}`, `asetrate=${Math.round(AUDIO_RATE * ratio)}`, `aresample=${AUDIO_RATE}`, ...studioAtempoChain(1 / ratio));
				}
				break;
			}
			case 'distortion': {
				const drive = p.drive ?? 0;
				if (drive > 0) {
					// Pushed into a soft clipper, then brought back down so it is not simply louder.
					const gain = 1 + drive * 9;
					filters.push(`volume=${n(gain)}`, 'asoftclip=type=tanh', `volume=${n(1 / Math.sqrt(gain))}`);
				}
				break;
			}
			case 'compressor':
				filters.push(`acompressor=threshold=${n(p.threshold ?? -18)}dB:ratio=${n(p.ratio ?? 3)}:attack=${n(p.attack ?? 10)}:release=${n(p.release ?? 150)}:makeup=${n(p.makeup ?? 0)}dB`);
				break;
			case 'limiter': filters.push(`alimiter=limit=${n(p.ceiling ?? -1)}dB:level=disabled`); break;
			case 'gate': filters.push(`agate=threshold=${n(p.threshold ?? -45)}dB`); break;
			case 'normalize': filters.push(`loudnorm=I=${n(p.target ?? -14)}:TP=-1.5:LRA=11`, `aresample=${AUDIO_RATE}`); break;
			case 'reverb': {
				const mix = p.mix ?? 0;
				if (mix > 0) {
					// Six early echoes, closer together in a small room; the dry sound gives way as the mix goes up.
					const size = p.size ?? 0.5;
					const base = 18 + 70 * size;
					const delays = [1, 1.47, 2.13, 2.89, 3.71, 4.67].map(factor => n(base * factor));
					const decays = [0.8, 0.65, 0.5, 0.4, 0.3, 0.22].map(level => n(level * mix * (0.6 + 0.4 * size)));
					filters.push(`aecho=${n(1 - mix / 2)}:1:${delays.join('|')}:${decays.join('|')}`);
				}
				break;
			}
			case 'delay': {
				const mix = p.mix ?? 0;
				const time = p.time ?? 250;
				if (mix > 0 && time > 0) {
					// Each repeat quieter by the feedback, until it cannot be heard.
					const feedback = Math.min(0.9, Math.max(0, p.feedback ?? 0.3));
					const delays: string[] = [];
					const decays: string[] = [];
					for (let repeat = 1, level = mix; repeat <= 8 && level >= 0.02 && time * repeat <= 90000; repeat++, level *= feedback) {
						delays.push(n(time * repeat));
						decays.push(n(level));
					}
					filters.push(`aecho=${n(1 - mix / 2)}:1:${delays.join('|')}:${decays.join('|')}`);
				}
				break;
			}
			case 'denoise':
				if ((p.amount ?? 0) > 0) {
					filters.push(`afftdn=nr=${n(6 + p.amount * 30)}:nf=-40:tn=1`);
				}
				break;
		}
	}
	return filters;
}

//#endregion

/** The part of a clip a window of time shows. */
interface IClipWindow {
	/** Seconds of the clip before the window (cut away). */
	readonly cut: number;
	/** Where it shows, counted from the window's start. */
	readonly start: number;
	readonly end: number;
	/** The clip's own start, counted from the window's start (negative when it is cut). */
	readonly origin: number;
}

/** `hold`: seconds the clip's last frame stays after its end (under the clip that follows it with a transition). */
function windowOf(clip: IStudioClip, from: number, to: number, hold = 0): IClipWindow | undefined {
	const start = Math.max(clip.start, from);
	const end = Math.min(studioClipEnd(clip) + hold, to);
	if (end - start <= 1e-6) {
		return undefined;
	}
	return { cut: start - clip.start, start: start - from, end: end - from, origin: clip.start - from };
}

function between(window: IClipWindow): string {
	// The end is left out: the clip after it on the track starts on that very frame.
	return `enable='gte(t,${n(window.start)})*lt(t,${n(window.end)})'`;
}

interface IGraphSpec {
	readonly from: number;
	readonly to: number;
	readonly fps: number;
	readonly width: number;
	readonly height: number;
	/** How much smaller than the project's frame the picture is. */
	readonly pixels: number;
	readonly picture: boolean;
	readonly sound: boolean;
	/** The filters the picture ends with, before `[vout]`. */
	readonly last: readonly string[];
}

interface IGraph {
	/** The `-i` arguments, one input per clip. */
	readonly inputs: string[];
	/** The chains of `-filter_complex`: the picture ends in `[vout]`, the sound in `[aout]`. */
	readonly chains: string[];
}

function byStart(project: IStudioProject, track: IStudioTrack): IStudioClip[] {
	return project.clips.filter(clip => clip.trackId === track.id).sort((a, b) => a.start - b.start);
}

/**
 * For each clip that is followed on its track, with no gap, by a clip that comes in with a
 * transition: how long its last frame is held under that clip, so the transition has the earlier
 * picture to come in over.
 */
export function studioTransitionHolds(project: IStudioProject): Map<string, number> {
	const holds = new Map<string, number>();
	const touch = 0.5 / (project.fps > 0 ? project.fps : 30);
	for (const track of project.tracks) {
		if (track.kind === 'audio') {
			continue;
		}
		const clips = byStart(project, track);
		for (let i = 1; i < clips.length; i++) {
			const hold = studioTransitionSpans(clips[i]).in;
			if (hold > 0 && Math.abs(studioClipEnd(clips[i - 1]) - clips[i].start) <= touch) {
				holds.set(clips[i - 1].id, hold);
			}
		}
	}
	return holds;
}

/** The filter graph of a window of the project: its picture, its sound, or both. */
function composeGraph(project: IStudioProject, spec: IGraphSpec, assetPath: (asset: IStudioAsset) => string, filePath: (path: string) => string): IGraph {
	const { from, to, fps, width, height, pixels } = spec;
	const span = to - from;
	const assets = new Map(project.assets.map(asset => [asset.id, asset]));
	const inputs: string[] = [];
	const inputOf = new Map<string, number>();
	/** The clip's media as an input, opened at the part the window shows. */
	const input = (clip: IStudioClip, asset: IStudioAsset, window: IClipWindow): number => {
		let index = inputOf.get(clip.id);
		if (index === undefined) {
			index = inputOf.size;
			inputOf.set(clip.id, index);
			if (asset.kind === 'image') {
				inputs.push('-loop', '1', '-framerate', n(fps), '-t', n(window.end - window.start), '-i', assetPath(asset));
			} else {
				// A window that starts after the clip's end (in its held last frame) still needs that frame.
				const cut = sourceCut(clip, window, fps);
				const shown = Math.max(1 / fps, Math.min(window.end - window.origin, clip.duration) - cut);
				inputs.push('-ss', n(clip.in + cut * clip.speed), '-t', n(shown * clip.speed), '-i', assetPath(asset));
			}
		}
		return index;
	};
	const chains: string[] = [];

	//#region Picture
	if (spec.picture) {
		chains.push(`color=c=${studioFfmpegColor(project.background, '0x000000')}:s=${width}x${height}:r=${n(fps)}:d=${n(span)}[v0]`);
		let layer = 0;
		const holds = studioTransitionHolds(project);
		for (const track of project.tracks) {
			if (track.kind === 'audio' || track.hidden) {
				continue;
			}
			for (const clip of byStart(project, track)) {
				const hold = holds.get(clip.id) ?? 0;
				const window = windowOf(clip, from, to, hold);
				if (!window) {
					continue;
				}
				const transform = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
				const asset = clip.assetId ? assets.get(clip.assetId) : undefined;
				if (!asset) {
					const drawn = clip.text ? drawText(clip, window, height) : undefined;
					if (drawn) {
						chains.push(`[v${layer}]${drawn}[v${layer + 1}]`);
						layer++;
					}
					continue;
				}
				if (asset.kind === 'audio') {
					continue;
				}
				const index = input(clip, asset, window);
				const tag = `c${index}`;
				const seeThrough = mayHaveAlpha(asset);
				const effects = effectChain(clip.effects, pixels, seeThrough, tag, filePath);
				const fades = effects.fadeIn > 0 || effects.fadeOut > 0;
				const motion = studioTransitionKeys(clip);
				const scaleKeys = keysOf(clip, 'scale');
				const rotateKeys = keysOf(clip, 'rotate');
				const opacityKeys = keysOf(clip, 'opacity');
				const filters: string[] = [];
				// Time first counts from the clip's own start, where its fades, keys and transitions are; then it moves to its place in the window.
				const local = asset.kind === 'video' && clip.speed !== 1 ? `(PTS-STARTPTS)/${n(clip.speed)}` : 'PTS-STARTPTS';
				const cut = asset.kind === 'video' ? sourceCut(clip, window, fps) : window.cut;
				filters.push(`setpts=${local}${cut > 0 ? `+${n(cut)}/TB` : ''}`);
				const crop = transform.crop;
				if (crop) {
					filters.push(`crop=floor(iw*${n(crop.w)}/2)*2:floor(ih*${n(crop.h)}/2)*2:iw*${n(crop.x)}:ih*${n(crop.y)}`);
				}
				// Fitted inside the frame like `object-fit: contain`, times the clip's scale: the largest its keys reach, and brought down from there frame by frame.
				const scale = scaleKeys ? Math.max(0.01, ...scaleKeys.map(key => key.value)) : transform.scale;
				filters.push(`scale=${even(width * scale)}:${even(height * scale)}:force_original_aspect_ratio=decrease:force_divisible_by=2`);
				if (transform.flipH) {
					filters.push('hflip');
				}
				if (transform.flipV) {
					filters.push('vflip');
				}
				filters.push(...effects.filters);
				if (motion.dim) {
					// To black and back: the picture's levels and colour scaled together, its transparency left alone.
					const level = studioKeyframeExpr(motion.dim, 't');
					const dim = `eq=contrast='${level}':brightness='(${level}-1)/2':saturation='${level}':eval=frame`;
					filters.push(seeThrough ? keepAlpha(dim, `${tag}d`) : dim);
				}
				const turn = ((transform.rotate % 360) + 360) % 360;
				const opacity = Math.min(1, Math.max(0, transform.opacity));
				const wipe = !!motion.wipeX || !!motion.wipeY;
				if (turn || rotateKeys || opacityKeys || motion.alpha || transform.opacity < 1 || fades || wipe) {
					filters.push('format=rgba');
				}
				if (rotateKeys) {
					// The frame it turns in is as wide as its diagonal: no angle cuts a corner off.
					filters.push(`rotate='(${studioKeyframeExpr(rotateKeys, 't')})*PI/180':ow='ceil(hypot(iw,ih)/2)*2':oh='ceil(hypot(iw,ih)/2)*2':c=black@0`);
				} else if (turn) {
					const angle = n(turn * Math.PI / 180);
					filters.push(`rotate=${angle}:ow=rotw(${angle}):oh=roth(${angle}):c=black@0`);
				}
				if (opacityKeys || motion.alpha) {
					// ffmpeg has no filter that scales transparency by an expression; `eq` on the transparency alone, as a grey picture, does.
					const parts = [opacityKeys ? studioKeyframeExpr(opacityKeys, 't') : opacity < 1 ? n(opacity) : undefined, motion.alpha ? studioKeyframeExpr(motion.alpha, 't') : undefined].filter((part): part is string => !!part);
					const level = parts.length > 1 ? parts.map(part => `(${part})`).join('*') : parts[0];
					filters.push(`split[${tag}op][${tag}oq];[${tag}oq]alphaextract,eq=contrast='${level}':brightness='(${level}-1)/2':eval=frame[${tag}oa];[${tag}op][${tag}oa]alphamerge`);
				} else if (transform.opacity < 1) {
					filters.push(`colorchannelmixer=aa=${n(Math.max(0, transform.opacity))}`);
				}
				// Fading the clip's transparency lets what is under it show through.
				if (effects.fadeIn > 0) {
					filters.push(`fade=t=in:st=0:d=${n(effects.fadeIn)}:alpha=1`);
				}
				if (effects.fadeOut > 0) {
					filters.push(`fade=t=out:st=${n(Math.max(0, clip.duration - effects.fadeOut))}:d=${n(effects.fadeOut)}:alpha=1`);
				}
				if (wipe) {
					// A see-through margin as large as the clip on both sides, and a clip-sized view that travels over the three; the overlay moves the other way, so the picture stays where it is while its edge travels.
					filters.push(
						`pad=${motion.wipeX ? 'iw*3' : 'iw'}:${motion.wipeY ? 'ih*3' : 'ih'}:${motion.wipeX ? 'iw' : '0'}:${motion.wipeY ? 'ih' : '0'}:color=black@0`,
						`crop=w=${motion.wipeX ? 'iw/3' : 'iw'}:h=${motion.wipeY ? 'ih/3' : 'ih'}:x='${motion.wipeX ? `iw/3*(${studioKeyframeExpr(motion.wipeX, 't')})` : '0'}':y='${motion.wipeY ? `ih/3*(${studioKeyframeExpr(motion.wipeY, 't')})` : '0'}'`,
					);
				}
				if (scaleKeys || motion.zoom) {
					// Last, because the frames change size from here on: only the overlay takes that.
					const ratio = [scaleKeys ? `(${studioKeyframeExpr(scaleKeys, 't')})/${n(scale)}` : undefined, motion.zoom ? `(${studioKeyframeExpr(motion.zoom, 't')})` : undefined].filter((part): part is string => !!part).join('*');
					filters.push(`scale=w='max(2,trunc(iw*${ratio}/2)*2)':h='max(2,trunc(ih*${ratio}/2)*2)':eval=frame`);
				}
				if (hold > 0 && asset.kind === 'video') {
					filters.push(`tpad=stop_mode=clone:stop_duration=${n(hold)}`);
				}
				if (Math.abs(window.origin) > 1e-6) {
					filters.push(`setpts=PTS${window.origin < 0 ? '-' : '+'}${n(Math.abs(window.origin))}/TB`);
				}
				chains.push(`[${index}:v:0]${filters.join(',')}[${tag}]`);
				// The overlay counts the window's time; the clip's keys count from its start.
				const time = localTime(window.origin);
				const place = (size: 'W' | 'H', own: 'w' | 'h', fixed: number, keys: readonly IStudioKeyframe[] | undefined, slide: IStudioKeyframe[] | undefined, edge: IStudioKeyframe[] | undefined): string => {
					const centre = `(${size}-${own})/2+${keys ? `(${studioKeyframeExpr(keys, time)})` : n(fixed)}*${size}`;
					const moved = `${centre}${slide ? `+(${studioKeyframeExpr(slide, time)})*${size}` : ''}${edge ? `+${own}*((${studioKeyframeExpr(edge, time)})-1)` : ''}`;
					return keys || slide || edge ? `'${moved}'` : moved;
				};
				chains.push(`[v${layer}][${tag}]overlay=x=${place('W', 'w', transform.x, keysOf(clip, 'x'), motion.slideX, motion.wipeX)}:y=${place('H', 'h', transform.y, keysOf(clip, 'y'), motion.slideY, motion.wipeY)}:${between(window)}:eof_action=pass[v${layer + 1}]`);
				layer++;
			}
		}
		chains.push(`[v${layer}]${spec.last.join(',')}[vout]`);
	}
	//#endregion

	//#region Sound
	if (spec.sound) {
		const mixed: string[] = ['[abed]'];
		chains.push(`anullsrc=r=${AUDIO_RATE}:cl=stereo,atrim=duration=${n(span)}[abed]`);
		for (const track of project.tracks) {
			if (!studioTrackAudible(project, track)) {
				continue;
			}
			for (const clip of byStart(project, track)) {
				const asset = clip.assetId ? assets.get(clip.assetId) : undefined;
				const window = windowOf(clip, from, to);
				const volumeKeys = keysOf(clip, 'volume');
				if (!asset || !window || asset.kind === 'image' || (asset.kind === 'video' && asset.hasAudio === false) || (!volumeKeys && clip.volume <= 0) || track.volume === 0) {
					continue;
				}
				const index = input(clip, asset, window);
				// A transition is a fade of its length on the sound.
				const spans = studioTransitionSpans(clip);
				const timed = !!clip.audioFadeIn || !!clip.audioFadeOut || !!volumeKeys || spans.in > 0 || spans.out > 0;
				const filters: string[] = ['asetpts=PTS-STARTPTS', ...studioAtempoChain(clip.speed)];
				// A clip the window cuts into is already part way through its fade in.
				if (timed && window.cut > 0) {
					filters.push(`asetpts=PTS+${n(window.cut)}/TB`);
				}
				if (volumeKeys) {
					filters.push(`volume=volume='${studioKeyframeExpr(volumeKeys, 't')}':eval=frame`);
				} else if (clip.volume !== 1) {
					filters.push(`volume=${n(clip.volume)}`);
				}
				filters.push(...studioAudioEffectChain(clip.effects));
				if (clip.audioFadeIn) {
					filters.push(`afade=t=in:st=0:d=${n(clip.audioFadeIn)}`);
				}
				if (clip.audioFadeOut) {
					filters.push(`afade=t=out:st=${n(Math.max(0, clip.duration - clip.audioFadeOut))}:d=${n(clip.audioFadeOut)}`);
				}
				if (spans.in > 0) {
					filters.push(`afade=t=in:st=0:d=${n(spans.in)}`);
				}
				if (spans.out > 0) {
					filters.push(`afade=t=out:st=${n(clip.duration - spans.out)}:d=${n(spans.out)}`);
				}
				if (timed && window.cut > 0) {
					filters.push('asetpts=PTS-STARTPTS');
				}
				filters.push(`aresample=${AUDIO_RATE}`, STEREO);
				// The track's fader and both pans, once the sound is stereo.
				if (track.volume !== undefined && track.volume !== 1) {
					filters.push(`volume=${n(track.volume)}`);
				}
				const pan = Math.min(1, Math.max(-1, (clip.pan ?? 0) + (track.pan ?? 0)));
				if (Math.abs(pan) > 1e-4) {
					filters.push(`pan=stereo|c0=${n(pan > 0 ? 1 - pan : 1)}*c0|c1=${n(pan < 0 ? 1 + pan : 1)}*c1`);
				}
				if (window.start > 0) {
					filters.push(`adelay=${Math.round(window.start * 1000)}:all=1`);
				}
				chains.push(`[${index}:a:0]${filters.join(',')}[a${index}]`);
				mixed.push(`[a${index}]`);
			}
		}
		// The mix bus: its volume, the loudness the export is brought to, and the limiter that holds its peaks under -1 dB.
		const master = project.master;
		const bus: string[] = [];
		if (master?.volume !== undefined && master.volume !== 1) {
			bus.push(`volume=${n(master.volume)}`);
		}
		if (master?.loudness !== undefined) {
			bus.push(`loudnorm=I=${n(master.loudness)}:TP=-1:LRA=11`);
		}
		if (master?.limiter) {
			bus.push(`aresample=${LIMITER_RATE}`, `alimiter=limit=${n(LIMITER_CEILING_DB)}dB:level=disabled`);
		}
		if (master?.loudness !== undefined || master?.limiter) {
			bus.push(`aresample=${AUDIO_RATE}`, STEREO);
		}
		// The silent bed is as long as the window: the mix ends with it, sound or none.
		chains.push(`${mixed.join('')}amix=inputs=${mixed.length}:normalize=0:duration=first${bus.length ? `,${bus.join(',')}` : ''}[aout]`);
	}
	//#endregion

	return { inputs, chains };
}

/** Seconds into the clip its input is opened at: the window's cut, but never past the clip's last frame. */
function sourceCut(clip: IStudioClip, window: IClipWindow, fps: number): number {
	return Math.min(window.cut, Math.max(0, clip.duration - 1 / fps));
}

/**
 * ffmpeg's arguments to render `project` as `request` asks, writing `output` (its extension picks
 * a frame's format: .png, else JPEG). `assetPath`: where an asset's file is on disk; `filePath`:
 * where an effect's file (a LUT) is, when its path is not absolute.
 */
export function studioFfmpegArgs(project: IStudioProject, request: IStudioRenderSpec, assetPath: (asset: IStudioAsset) => string, output: string, filePath: (path: string) => string = path => path): IStudioRenderPlan | { readonly error: string } {
	const total = studioDuration(project);
	if (!project.clips.length || total <= 0) {
		return { error: 'The project has no clips yet, so there is nothing to render. Add clips first.' };
	}
	const fps = project.fps > 0 ? project.fps : 30;
	const frame = request.kind === 'frame';
	let from: number;
	let to: number;
	if (frame) {
		from = Math.min(Math.max(0, request.at ?? 0), Math.max(0, total - 1 / fps));
		to = from + 2 / fps;
	} else {
		from = Math.max(0, request.from ?? 0);
		to = Math.min(request.to ?? total, total);
		if (to - from < 1 / fps) {
			return { error: `Nothing to render from ${n(from)}s to ${n(to)}s: the project is ${n(total)}s long.` };
		}
	}
	const span = to - from;
	const longest = Math.max(project.width, project.height);
	const wanted = Math.min(4096, Math.max(64, request.size ?? (frame ? STUDIO_FRAME_SIZE : STUDIO_PREVIEW_SIZE)));
	const pixels = request.kind === 'export' ? 1 : Math.min(1, wanted / longest);
	const width = even(project.width * pixels);
	const height = even(project.height * pixels);

	const last: string[] = [];
	if (frame && request.label) {
		last.push(`drawtext=text=${studioFilterValue(request.label)}:expansion=none:x=6:y=6:fontsize=h/14:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=5`);
	}
	last.push(frame && /\.png$/i.test(output) ? 'format=rgb24' : 'format=yuv420p');
	const { inputs, chains } = composeGraph(project, { from, to, fps, width, height, pixels, picture: true, sound: !frame, last }, assetPath, filePath);

	const args = ['-y', ...inputs, '-filter_complex', chains.join(';'), '-map', '[vout]'];
	if (frame) {
		args.push('-an', '-frames:v', '1', '-update', '1', ...(/\.png$/i.test(output) ? [] : ['-q:v', '3']));
	} else {
		const full = request.kind === 'export';
		args.push('-map', '[aout]', '-t', n(span), '-c:v', 'libx264', '-preset', full ? 'veryfast' : 'ultrafast', '-crf', full ? '18' : '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', full ? '192k' : '128k', '-movflags', '+faststart');
	}
	args.push(output);
	return { args, duration: frame ? 0 : span, from, width, height };
}

/** A text clip as a drawtext filter, or undefined when it has no words. */
function drawText(clip: IStudioClip, window: IClipWindow, height: number): string | undefined {
	const text = clip.text;
	if (!text || !text.content.trim()) {
		return undefined;
	}
	const transform = clip.transform ?? STUDIO_IDENTITY_TRANSFORM;
	const size = Math.max(4, Math.round(text.size * height * transform.scale));
	const color = studioFfmpegColor(text.color, 'white');
	const opacity = Math.min(1, Math.max(0, transform.opacity));
	const fades = effectChain(clip.effects, 1, false, 't', path => path);
	// drawtext counts the window's time; keys and transitions count from the clip's start.
	const time = localTime(window.origin);
	const opacityKeys = keysOf(clip, 'opacity');
	const comes = textFadeKeys(clip);
	const slides = studioTransitionKeys(clip);
	const faded = opacity < 1 && !opacityKeys ? `@${n(opacity)}` : '';
	const options = ['expansion=none', `fontsize=${size}`, 'y_align=font'];
	if (text.font && (text.font.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(text.font))) {
		options.push(`fontfile=${studioFilterValue(text.font)}`);
	}
	const levels: string[] = [];
	if (fades.fadeIn > 0 || fades.fadeOut > 0) {
		const parts: string[] = [];
		if (fades.fadeIn > 0) {
			parts.push(`(t-(${n(window.origin)}))/${n(fades.fadeIn)}`);
		}
		if (fades.fadeOut > 0) {
			parts.push(`(${n(window.origin + clip.duration)}-t)/${n(fades.fadeOut)}`);
		}
		levels.push(`max(0,min(1,${parts.length > 1 ? `min(${parts.join(',')})` : parts[0]}))`);
	}
	if (opacityKeys) {
		levels.push(`(${studioKeyframeExpr(opacityKeys, time)})`);
	}
	if (comes) {
		levels.push(`(${studioKeyframeExpr(comes, time)})`);
	}
	if (levels.length) {
		options.push(`alpha='${levels.join('*')}'`);
	}
	options.push(between(window));
	const ink = [`fontcolor=${color}${faded}`];
	if (text.bold) {
		// No bold face is promised on every machine: a thin outline in the text's colour thickens the default one.
		ink.push(`borderw=${Math.max(1, Math.round(size / 28))}`, `bordercolor=${color}${faded}`);
	}
	const box = text.background ? [`fontcolor=${color}@0`, 'box=1', `boxcolor=${studioFfmpegColor(text.background, 'black')}${faded}`, `boxborderw=${Math.max(2, Math.round(size * 0.3))}`] : undefined;
	// One filter per line: ffmpeg draws a line break inside `text` as an empty box.
	const lines = text.content.replace(/\r/g, '').split('\n').map(line => line.trimEnd());
	const lineHeight = Math.round(size * 1.2);
	const place = (side: 'w' | 'h', fixed: number, keys: readonly IStudioKeyframe[] | undefined, slide: IStudioKeyframe[] | undefined) =>
		`${keys ? `(${studioKeyframeExpr(keys, time)})` : n(fixed)}*${side}${slide ? `+(${studioKeyframeExpr(slide, time)})*${side}` : ''}`;
	const xKeys = keysOf(clip, 'x');
	const yKeys = keysOf(clip, 'y');
	const top = `(h-${lines.length * lineHeight})/2+${place('h', transform.y, yKeys, slides.slideY)}`;
	// The block is centred on the clip's place. A filter knows its own line's width only, so for
	// left and right the block's width is taken from its longest line at half an em a letter.
	const half = Math.round(Math.max(...lines.map(line => line.length)) * size * 0.25);
	const centre = `w/2+${place('w', transform.x, xKeys, slides.slideX)}`;
	const x = lines.length === 1 || !text.align || text.align === 'center' ? `${centre}-text_w/2` : text.align === 'left' ? `${centre}-${half}` : `${centre}+${half}-text_w`;
	// An expression has commas: it is quoted. A fixed place is written as it always was.
	const quote = (value: string, moving: boolean) => moving ? `'${value}'` : value;
	const draw = (look: readonly string[]) => lines
		.map((line, index) => line.trim() ? `drawtext=text=${studioFilterValue(line)}:${[...options, ...look].join(':')}:x=${quote(x, !!xKeys || !!slides.slideX)}:y=${quote(`${top}+${index * lineHeight}`, !!yKeys || !!slides.slideY)}` : undefined)
		.filter((filter): filter is string => !!filter);
	// Every line's background first: a line's box must not cover the words of the line above it.
	return [...(box ? draw(box) : []), ...draw(ink)].join(',');
}

//#region Contact sheet

export interface IStudioSheetSpec {
	/** Exactly these timeline times; without it `count` times spread over `from`..`to`. */
	readonly at?: readonly number[];
	readonly from?: number;
	readonly to?: number;
	readonly count?: number;
	/** Longest side of one frame of the sheet. */
	readonly size?: number;
}

export const STUDIO_SHEET_NAME = 'sheet.jpg';
export const STUDIO_MAX_SHEET_FRAMES = 16;

export interface IStudioSheetPlan {
	readonly times: readonly number[];
	/** One ffmpeg run per frame (each writes a labelled `cell-NN.jpg`), then the one that tiles them into `sheet.jpg`. Run them in one empty folder. */
	readonly commands: readonly (readonly string[])[];
}

/** Frames of the composed timeline, each labelled with its time, tiled into one picture. */
export function studioContactSheetPlan(project: IStudioProject, spec: IStudioSheetSpec, assetPath: (asset: IStudioAsset) => string, filePath?: (path: string) => string): IStudioSheetPlan | { readonly error: string } {
	const total = studioDuration(project);
	if (!project.clips.length || total <= 0) {
		return { error: 'The project has no clips yet, so there is nothing to render. Add clips first.' };
	}
	let times: number[];
	if (spec.at?.length) {
		times = spec.at.slice(0, STUDIO_MAX_SHEET_FRAMES).map(time => Math.min(Math.max(0, time), total));
	} else {
		const from = Math.max(0, spec.from ?? 0);
		const to = Math.min(spec.to ?? total, total);
		if (to <= from) {
			return { error: `\`from\` must be before \`to\`, inside the project (${n(total)}s long).` };
		}
		times = evenTimestamps(Math.min(Math.max(1, Math.round(spec.count ?? 6)), STUDIO_MAX_SHEET_FRAMES), from, to);
	}
	const cell = sheetCellWidth(times.length, Math.min(2048, Math.max(64, spec.size ?? 512)));
	const commands: (readonly string[])[] = [];
	for (const [index, time] of times.entries()) {
		const plan = studioFfmpegArgs(project, { kind: 'frame', at: time, size: cell, label: formatMediaTimestamp(time) }, assetPath, `cell-${String(index + 1).padStart(2, '0')}.jpg`, filePath);
		if ('error' in plan) {
			return plan;
		}
		commands.push(plan.args);
	}
	const { columns, rows } = sheetGrid(times.length);
	commands.push(['-y', '-pattern_type', 'glob', '-i', 'cell-*.jpg', '-vf', `tile=${columns}x${rows}:padding=6:margin=6:color=0x202020`, '-frames:v', '1', '-update', '1', '-q:v', '3', STUDIO_SHEET_NAME]);
	return { times, commands };
}

//#endregion

//#region Measuring

/** Quieter than this for at least `STUDIO_SILENCE_SECONDS` is silence. */
export const STUDIO_SILENCE_DB = -35;
export const STUDIO_SILENCE_SECONDS = 0.4;
/** A frame this different from the one before it starts a new shot. */
export const STUDIO_SCENE_THRESHOLD = 0.3;
/** Longest side of the picture shot changes are looked for in. */
const SCENE_SIZE = 320;
export const STUDIO_MAX_LOUDNESS_POINTS = 240;
export const STUDIO_MAX_SCENE_CUTS = 100;

export interface IStudioAnalysisSpec {
	readonly from?: number;
	readonly to?: number;
	/** Measure the mix: loudness, true peak, silences. */
	readonly sound?: boolean;
	/** Find the shot changes of the composed picture. */
	readonly scenes?: boolean;
	readonly silenceDb?: number;
	readonly silenceSeconds?: number;
	readonly sceneThreshold?: number;
}

export interface IStudioAnalysisPlan {
	/** ffmpeg's arguments: nothing is written, the numbers are in what it prints. */
	readonly args: readonly string[];
	readonly from: number;
	readonly duration: number;
	/** Seconds each point of the momentary loudness covers. */
	readonly step: number;
}

/**
 * ffmpeg's arguments to measure a stretch of the project as it would be exported: the mix through
 * `ebur128` (integrated loudness, range, true peak, momentary loudness) and `silencedetect`, and
 * the composed picture, small, through a scene-change `select`. The sound alone takes a moment.
 */
export function studioAnalysisArgs(project: IStudioProject, spec: IStudioAnalysisSpec, assetPath: (asset: IStudioAsset) => string, filePath: (path: string) => string = path => path): IStudioAnalysisPlan | { readonly error: string } {
	const total = studioDuration(project);
	if (!project.clips.length || total <= 0) {
		return { error: 'The project has no clips yet, so there is nothing to measure. Add clips first.' };
	}
	const fps = project.fps > 0 ? project.fps : 30;
	const from = Math.max(0, spec.from ?? 0);
	const to = Math.min(spec.to ?? total, total);
	if (to - from < 1 / fps) {
		return { error: `Nothing to measure from ${n(from)}s to ${n(to)}s: the project is ${n(total)}s long.` };
	}
	const sound = spec.sound !== false;
	const scenes = spec.scenes === true;
	if (!sound && !scenes) {
		return { error: 'Nothing was asked for: measure the sound, the scenes, or both.' };
	}
	const pixels = Math.min(1, SCENE_SIZE / Math.max(project.width, project.height));
	const { inputs, chains } = composeGraph(project, { from, to, fps, width: even(project.width * pixels), height: even(project.height * pixels), pixels, picture: scenes, sound, last: ['format=yuv420p'] }, assetPath, filePath);
	const args = ['-hide_banner', '-nostats', ...inputs];
	const maps: string[] = [];
	if (sound) {
		chains.push(`[aout]ebur128=peak=true,silencedetect=noise=${n(Math.min(-10, Math.max(-90, spec.silenceDb ?? STUDIO_SILENCE_DB)))}dB:d=${n(Math.min(30, Math.max(0.05, spec.silenceSeconds ?? STUDIO_SILENCE_SECONDS)))}[ameasured]`);
		maps.push('-map', '[ameasured]', '-f', 'null', '-');
	}
	if (scenes) {
		chains.push(`[vout]select='gt(scene,${n(Math.min(0.95, Math.max(0.02, spec.sceneThreshold ?? STUDIO_SCENE_THRESHOLD)))})',showinfo[vmeasured]`);
		maps.push('-map', '[vmeasured]', '-f', 'null', '-');
	}
	return { args: [...args, '-filter_complex', chains.join(';'), ...maps], from, duration: to - from, step: Math.max(1, Math.ceil((to - from) / STUDIO_MAX_LOUDNESS_POINTS)) };
}

const EXIT_FACT = `${MEDIA_FACT_MARK}exit=`;
const LOUD_MARK = 'VOLT_STUDIO_M ';
const SAID_MARK = 'VOLT_STUDIO_SAID ';

/**
 * A shell script that runs `plan` and prints only its numbers: the loudest momentary loudness of
 * each `step` seconds (ebur128 prints ten lines a second; an hour of them is too much to read
 * back), the summary's lines, where silences start and end, the time of each shot change, and
 * ffmpeg's exit code with its last words.
 */
export function studioAnalysisScript(plan: Pick<IStudioAnalysisPlan, 'args' | 'step'>): string {
	const awk = [
		'/Parsed_ebur128.* t: / { s = $0; sub(/.* t: */, "", s); m = $0; sub(/.* M: */, "", m); b = int((s + 0) / step); if (!(b in loud) || m + 0 > loud[b]) loud[b] = m + 0; if (b > last) last = b; seen = 1; next }',
		'/^ +(I|LRA|Peak): / { sub(/^ +/, ""); print; next }',
		'/silence_start: / { s = $0; sub(/.*silence_start: */, "", s); print "silence_start: " (s + 0); next }',
		'/silence_end: / { s = $0; sub(/.*silence_end: */, "", s); print "silence_end: " (s + 0); next }',
		'/Parsed_showinfo.*pts_time:/ { s = $0; sub(/.*pts_time:/, "", s); print "pts_time:" (s + 0); next }',
		`/^${EXIT_FACT}/ { code = $0; sub(/.*=/, "", code); print; next }`,
		'{ said[++lines] = $0 }',
		// Its last words only when it failed: they say why.
		`END { if (seen) for (b = 0; b <= last; b++) print "${LOUD_MARK}" (b * step) " " ((b in loud) ? loud[b] : "-"); if (code + 0 != 0) for (i = (lines > 6 ? lines - 5 : 1); i <= lines; i++) print "${SAID_MARK}" said[i] }`,
	].join('\n');
	return [
		`export PATH="$PATH:${MEDIA_EXTRA_PATH}"`,
		`command -v ffmpeg >/dev/null 2>&1 || { echo "${MEDIA_MISSING_MARK} ffmpeg"; exit 127; }`,
		`{ ffmpeg ${plan.args.map(shellQuote).join(' ')} </dev/null 2>&1; echo "${EXIT_FACT}$?"; } | awk -v step=${Math.max(1, Math.round(plan.step))} ${shellQuote(awk)}`,
		'exit 0',
	].join('\n');
}

export interface IStudioLoudness {
	/** LUFS, over the whole stretch (gated as EBU R 128 says); undefined when it held no sound. */
	readonly integrated: number | undefined;
	/** LU between its quiet and its loud parts. */
	readonly range: number | undefined;
	/** dBTP: the highest peak, between samples too; undefined for silence. */
	readonly truePeak: number | undefined;
	/** The loudest momentary loudness (400 ms) of each `step` seconds from `from`, in LUFS; null where there was no sound. */
	readonly momentary: { readonly from: number; readonly step: number; readonly lufs: readonly (number | null)[] };
}

export interface IStudioAnalysis {
	readonly loudness?: IStudioLoudness;
	/** Timeline seconds. */
	readonly silences: readonly { readonly from: number; readonly to: number }[];
	/** Timeline seconds of each shot change, at most `STUDIO_MAX_SCENE_CUTS`. */
	readonly cuts: readonly number[];
	readonly moreCuts: boolean;
}

/** What `studioAnalysisScript` printed, read; times moved to the timeline. An error when ffmpeg failed. */
export function parseStudioAnalysis(output: string, from: number, duration: number): IStudioAnalysis | { readonly error: string } {
	const text = output.replace(/\r/g, '');
	const exit = new RegExp(`${EXIT_FACT}(\\d+)`).exec(text);
	if (!exit || exit[1] !== '0') {
		const said = text.split('\n').filter(line => line.startsWith(SAID_MARK)).map(line => line.slice(SAID_MARK.length).trim()).filter(Boolean).join(' ').slice(-600);
		return { error: `ffmpeg could not measure the project (exit ${exit?.[1] ?? 'none'}).${said ? ` It said: ${said}` : ''}` };
	}
	const round = (value: number) => Math.round(value * 1000) / 1000;
	const number = (pattern: RegExp): number | undefined => {
		const found = pattern.exec(text);
		const value = found ? Number(found[1]) : NaN;
		return Number.isFinite(value) ? value : undefined;
	};
	const points: (number | null)[] = [];
	let step = 1;
	const silences: { from: number; to: number }[] = [];
	const cuts: number[] = [];
	let open: number | undefined;
	for (const line of text.split('\n')) {
		const loud = line.startsWith(LOUD_MARK) ? line.slice(LOUD_MARK.length).split(' ') : undefined;
		const silence = /^silence_(start|end): (-?[\d.]+)/.exec(line);
		const cut = /^pts_time:([\d.]+)/.exec(line);
		if (loud) {
			if (points.length === 1) {
				step = Number(loud[0]) || 1;
			}
			const value = Number(loud[1]);
			// ebur128 says -120.7 for silence.
			points.push(Number.isFinite(value) && value > -70 ? Math.round(value * 10) / 10 : null);
		} else if (silence?.[1] === 'start') {
			open = Math.max(0, Number(silence[2]));
		} else if (silence && open !== undefined) {
			silences.push({ from: round(from + open), to: round(from + Math.min(duration, Number(silence[2]))) });
			open = undefined;
		} else if (cut) {
			cuts.push(round(from + Number(cut[1])));
		}
	}
	if (open !== undefined) {
		silences.push({ from: round(from + open), to: round(from + duration) });
	}
	const integrated = number(/^I:\s+(-?[\d.]+) LUFS/m);
	const loudness: IStudioLoudness | undefined = points.length || integrated !== undefined ? {
		integrated: integrated !== undefined && integrated > -70 ? integrated : undefined,
		range: number(/^LRA:\s+(-?[\d.]+) LU/m),
		truePeak: number(/^Peak:\s+(-?[\d.]+) dBFS/m),
		momentary: { from: round(from), step, lufs: points },
	} : undefined;
	return { ...(loudness ? { loudness } : {}), silences: silences.filter(range => range.to > range.from), cuts: cuts.slice(0, STUDIO_MAX_SCENE_CUTS), moreCuts: cuts.length > STUDIO_MAX_SCENE_CUTS };
}

//#endregion

//#region Scripts

/**
 * A shell script that runs `commands` (ffmpeg argument lists) one after another inside a new folder
 * under the temp folder, so their outputs can be plain file names. Prints the folder
 * (`VOLT_MEDIA_OUT=`), and ffmpeg's progress when `progress`.
 */
export function studioTempScript(id: string, commands: readonly (readonly string[])[], progress = false): string {
	const safe = id.replace(/[^A-Za-z0-9_-]/g, '');
	return [
		`export PATH="$PATH:${MEDIA_EXTRA_PATH}"`,
		`command -v ffmpeg >/dev/null 2>&1 || { echo "${MEDIA_MISSING_MARK} ffmpeg"; exit 127; }`,
		`out="\${TMPDIR:-/tmp}"; out="\${out%/}/volt-studio/${safe}"`,
		'mkdir -p "$out" && cd "$out" || exit 1',
		`echo "${MEDIA_OUT_MARK}$out"`,
		...commands.map(args => `ffmpeg -nostats -v error${progress ? ' -progress pipe:1' : ''} ${args.map(shellQuote).join(' ')} </dev/null || exit $?`),
		'exit 0',
	].join('\n');
}

//#endregion
