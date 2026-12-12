/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { formatDuration } from '../composer/agentVideoAttachments.js';

/**
 * What the video tab's timeline and Volt Studio's timeline draw the same way: the ruler over a
 * time axis that zooms and scrolls, and a still taken from a video for a filmstrip.
 */

/** Label steps of a ruler in seconds, finest first. */
export const RULER_STEPS: readonly number[] = [1 / 30, 1 / 15, 1 / 6, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
/** Two labels are never closer than this, in pixels. */
export const RULER_LABEL_GAP = 68;

/** The finest step whose labels still have room at this zoom. */
export function rulerStep(pixelsPerSecond: number, gap = RULER_LABEL_GAP): number {
	return RULER_STEPS.find(candidate => candidate * pixelsPerSecond >= gap) ?? RULER_STEPS[RULER_STEPS.length - 1];
}

/** Small ticks per label: frames when the labels are a few frames apart, fifths or halves otherwise. */
export function rulerParts(step: number, pixelsPerSecond: number): number {
	return step <= 1 / 6 ? Math.round(step * 30) : (step / 5) * pixelsPerSecond >= 7 ? 5 : (step / 2) * pixelsPerSecond >= 7 ? 2 : 1;
}

/** A ruler label: frames' worth of decimals when the ruler is that fine. */
export function rulerLabel(time: number, step: number): string {
	if (step >= 1) {
		return formatDuration(time);
	}
	if (step >= 0.1) {
		return formatDuration(time, true);
	}
	const whole = Math.floor(time + 0.0005);
	return `${formatDuration(whole)}.${String(Math.round((time - whole) * 100)).padStart(2, '0')}`;
}

export interface ITimeRulerOptions {
	/** The canvas's size in CSS pixels (its context is already scaled to the screen's pixel ratio). */
	readonly width: number;
	readonly height: number;
	readonly pixelsPerSecond: number;
	/** How far the time axis is scrolled, and the room before 0:00, in pixels. */
	readonly scroll: number;
	readonly pad: number;
	/** No tick is drawn past this time. */
	readonly end: number;
	readonly ink: string;
	readonly fontFamily: string;
}

/** Draws ticks and time labels for the part of the axis in view. */
export function drawTimeRuler(ctx: CanvasRenderingContext2D, options: ITimeRulerOptions): void {
	const { width, height, pixelsPerSecond, scroll, pad } = options;
	ctx.clearRect(0, 0, width, height);
	if (!(pixelsPerSecond > 0)) {
		return;
	}
	const step = rulerStep(pixelsPerSecond);
	const parts = rulerParts(step, pixelsPerSecond);
	const minor = step / parts;
	const timeAt = (x: number) => Math.max(0, (x + scroll - pad) / pixelsPerSecond);
	ctx.fillStyle = options.ink;
	ctx.font = `11px ${options.fontFamily}`;
	ctx.textBaseline = 'top';
	const first = Math.max(0, Math.floor(timeAt(0) / minor));
	const last = Math.ceil(timeAt(width) / minor);
	for (let index = first; index <= last; index++) {
		const time = index * minor;
		if (time > options.end + 0.0005) {
			break;
		}
		const x = Math.round(pad + time * pixelsPerSecond - scroll) + 0.5;
		const major = index % parts === 0;
		ctx.globalAlpha = major ? 0.5 : 0.22;
		ctx.fillRect(x - 0.5, major ? height - 9 : height - 4, 1, major ? 9 : 4);
		if (major) {
			ctx.globalAlpha = 0.72;
			ctx.fillText(rulerLabel(time, step), x + 4, 3);
		}
	}
	ctx.globalAlpha = 1;
}

/**
 * A still of `video` at `time`, `height` device pixels tall. The video is seeked for it, so it must
 * be one nobody watches. Undefined when the video has no picture; rejects when it does not answer.
 */
export async function captureVideoStill(video: HTMLVideoElement, time: number, height: number, timeoutMs: number): Promise<HTMLCanvasElement | undefined> {
	const window = video.ownerDocument.defaultView!;
	if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
		await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error('timeout')), timeoutMs * 2);
			video.addEventListener('loadedmetadata', () => { window.clearTimeout(timer); resolve(); }, { once: true });
			video.addEventListener('error', () => { window.clearTimeout(timer); reject(new Error('error')); }, { once: true });
		});
	}
	if (Math.abs(video.currentTime - time) > 0.001 || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
		await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(() => reject(new Error('timeout')), timeoutMs);
			video.addEventListener('seeked', () => { window.clearTimeout(timer); resolve(); }, { once: true });
			video.currentTime = time;
		});
	}
	if (!video.videoWidth || !video.videoHeight) {
		return undefined;
	}
	const canvas = video.ownerDocument.createElement('canvas');
	canvas.height = Math.max(1, Math.round(height));
	canvas.width = Math.max(1, Math.round(canvas.height * (video.videoWidth / video.videoHeight)));
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		return undefined;
	}
	ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
	return canvas;
}

//#region The sound, as bars

/** Loudness per slice of time (see IVideoPeaks): what the bars are drawn from. */
export interface IWavePeaks {
	readonly min: Float32Array;
	readonly max: Float32Array;
	readonly perSecond: number;
}

export interface IWaveBarsOptions {
	/** The part of the canvas to draw in, in CSS pixels. */
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly height: number;
	/** Where canvas x = 0 is on the sound's own axis, in pixels: bars stay put on the sound while it scrolls. */
	readonly origin: number;
	/** Seconds of sound per pixel, and the second at the axis' 0. */
	readonly secondsPerPixel: number;
	readonly startSecond: number;
	readonly color: string;
	/** The clip's volume: 1 draws the sound at its own loudness. */
	readonly gain?: number;
}

/** A bar and the gap after it. */
export const WAVE_BAR = 2;
export const WAVE_PITCH = 5;

const loudest = new WeakMap<Float32Array, number>();

/** The loudest sample of a sound, read once. */
function wavePeak(peaks: IWavePeaks): number {
	let peak = loudest.get(peaks.max);
	if (peak === undefined) {
		peak = 0;
		for (let index = 0; index < peaks.max.length; index++) {
			peak = Math.max(peak, peaks.max[index], -peaks.min[index]);
		}
		loudest.set(peaks.max, peak);
	}
	return peak;
}

/**
 * The sound as centred bars with round ends, one every 5px: each as tall as the loudest sample of
 * its slice, against the loudest of the whole sound (a quiet recording still reads; silence stays
 * a row of dots).
 */
export function drawWaveBars(ctx: CanvasRenderingContext2D, peaks: IWavePeaks, options: IWaveBarsOptions): void {
	const { left, right, top, height, origin, secondsPerPixel, startSecond } = options;
	if (right <= left || height < 6 || !peaks.max.length) {
		return;
	}
	// Up to eight times louder than recorded, never more: room noise is not a song.
	const scale = Math.min(8, 1 / Math.max(wavePeak(peaks), 1e-3)) * Math.min(1.5, Math.max(0.1, options.gain ?? 1));
	const middle = Math.round(top + height / 2);
	const reach = Math.max(1, height / 2 - 3);
	ctx.fillStyle = options.color;
	ctx.beginPath();
	for (let bar = Math.floor((left + origin) / WAVE_PITCH); bar * WAVE_PITCH - origin < right; bar++) {
		const x = bar * WAVE_PITCH - origin;
		if (x < left - WAVE_BAR) {
			continue;
		}
		const from = Math.floor((startSecond + bar * WAVE_PITCH * secondsPerPixel) * peaks.perSecond);
		const to = Math.max(from + 1, Math.ceil((startSecond + (bar + 1) * WAVE_PITCH * secondsPerPixel) * peaks.perSecond));
		if (to <= 0 || from >= peaks.max.length) {
			continue;
		}
		let loud = 0;
		for (let index = Math.max(0, from); index < to && index < peaks.max.length; index++) {
			loud = Math.max(loud, peaks.max[index], -peaks.min[index]);
		}
		// Loudness is drawn on a curve: quiet stretches shrink to dots and the peaks stand out,
		// the way a level reads to the ear, instead of every bar being nearly as tall as the next.
		const level = Math.pow(Math.min(1, loud * scale), 1.7);
		const half = Math.max(1, Math.round(level * reach * 2) / 2);
		ctx.roundRect(Math.round(x), middle - half, WAVE_BAR, half * 2, 1);
	}
	ctx.fill();
}

//#endregion

//#region The sound, as an envelope

/** One channel of a sound per slice of time: lowest sample, highest sample, root mean square. */
export interface IWaveChannel {
	readonly min: Float32Array;
	readonly max: Float32Array;
	readonly rms: Float32Array;
}

/** A channel at a coarser grain: each of its slices stands for `factor` slices of the sound. */
export interface IWaveLevel extends IWaveChannel {
	readonly factor: number;
}

/**
 * A channel and coarser copies of it, each `step` times coarser than the one before, down to
 * `smallest` slices: zoomed far out, a pixel reads a few slices of a coarse copy, not thousands of
 * the sound.
 */
export function buildWaveLevels(channel: IWaveChannel, step = 4, smallest = 512): IWaveLevel[] {
	const levels: IWaveLevel[] = [{ min: channel.min, max: channel.max, rms: channel.rms, factor: 1 }];
	for (let last = levels[0]; last.max.length > smallest; last = levels[levels.length - 1]) {
		const count = Math.ceil(last.max.length / step);
		const min = new Float32Array(count);
		const max = new Float32Array(count);
		const rms = new Float32Array(count);
		for (let index = 0; index < count; index++) {
			const end = Math.min(last.max.length, (index + 1) * step);
			let low = 0;
			let high = 0;
			let squares = 0;
			for (let at = index * step; at < end; at++) {
				low = Math.min(low, last.min[at]);
				high = Math.max(high, last.max[at]);
				squares += last.rms[at] * last.rms[at];
			}
			min[index] = low;
			max[index] = high;
			rms[index] = Math.sqrt(squares / Math.max(1, end - index * step));
		}
		levels.push({ min, max, rms, factor: last.factor * step });
	}
	return levels;
}

/** The coarsest level that still has a slice or more per drawn column. */
export function pickWaveLevel(levels: readonly IWaveLevel[], slicesPerColumn: number): IWaveLevel {
	let picked = levels[0];
	for (const level of levels) {
		if (level.factor <= Math.max(1, slicesPerColumn)) {
			picked = level;
		}
	}
	return picked;
}

/**
 * Lowest, highest and root mean square over the sound's slices `from` to `to` (fractions allowed),
 * read from `level`, into `out` as [min, max, rms]. False when that stretch is outside the sound.
 */
export function waveColumn(level: IWaveLevel, from: number, to: number, out: Float32Array): boolean {
	const first = Math.floor(from / level.factor);
	const last = Math.max(first + 1, Math.ceil(to / level.factor));
	if (last <= 0 || first >= level.max.length) {
		return false;
	}
	let low = 0;
	let high = 0;
	let squares = 0;
	let count = 0;
	for (let at = Math.max(0, first); at < last && at < level.max.length; at++) {
		low = Math.min(low, level.min[at]);
		high = Math.max(high, level.max[at]);
		squares += level.rms[at] * level.rms[at];
		count++;
	}
	out[0] = low;
	out[1] = high;
	out[2] = count ? Math.sqrt(squares / count) : 0;
	return true;
}

const waveLevels = new WeakMap<Float32Array, IWaveLevel[]>();

/** A channel's levels, built once per sound. */
export function waveLevelsOf(channel: IWaveChannel): IWaveLevel[] {
	let levels = waveLevels.get(channel.max);
	if (!levels) {
		levels = buildWaveLevels(channel);
		waveLevels.set(channel.max, levels);
	}
	return levels;
}

export interface IWaveEnvelopeOptions {
	/** The columns to draw, [left, right), and the band they are drawn in: device pixels, on a context with no transform. */
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly height: number;
	/** The second of the sound at column 0, seconds per column, and the sound's slices per second. */
	readonly startSecond: number;
	readonly secondsPerColumn: number;
	readonly perSecond: number;
	/** How loud the sound is played at a column (a clip's volume, keys and fades); 1 when undefined. */
	readonly gain?: (column: number) => number;
	/** The envelope from lowest to highest sample, the root mean square inside it, and what marks clipping. */
	readonly peakColor: string;
	readonly bodyColor: string;
	readonly clipColor: string;
}

/** Samples this loud count as clipped. */
export const WAVE_CLIP_LEVEL = 0.99;

let scratchLow = new Float32Array(0);
let scratchHigh = new Float32Array(0);
let scratchBody = new Float32Array(0);
let scratchHot = new Uint8Array(0);
const scratchColumn = new Float32Array(3);

/**
 * The sound as a filled envelope, one device pixel per column: from each column's lowest to its
 * highest sample (mirrored about the middle as the samples are), its root mean square as a lighter
 * body inside, and a red cap top and bottom where it clips (in the file, or pushed past full scale
 * by the gain). Drawn at the sound's true level: a quiet recording draws small.
 */
export function drawWaveEnvelope(ctx: CanvasRenderingContext2D, channel: IWaveChannel, options: IWaveEnvelopeOptions): void {
	const left = Math.floor(options.left);
	const width = Math.ceil(options.right) - left;
	if (width <= 0 || options.height < 4 || !channel.max.length) {
		return;
	}
	if (scratchLow.length < width) {
		scratchLow = new Float32Array(width);
		scratchHigh = new Float32Array(width);
		scratchBody = new Float32Array(width);
		scratchHot = new Uint8Array(width);
	}
	const perColumn = options.secondsPerColumn * options.perSecond;
	const level = pickWaveLevel(waveLevelsOf(channel), perColumn);
	let clipped = false;
	for (let index = 0; index < width; index++) {
		const from = (options.startSecond + (left + index) * options.secondsPerColumn) * options.perSecond;
		if (!waveColumn(level, from, from + perColumn, scratchColumn)) {
			scratchLow[index] = scratchHigh[index] = scratchBody[index] = 0;
			scratchHot[index] = 0;
			continue;
		}
		const gain = options.gain ? options.gain(left + index) : 1;
		const peak = Math.max(scratchColumn[1], -scratchColumn[0]);
		scratchHot[index] = gain > 0 && (peak >= WAVE_CLIP_LEVEL || peak * gain > 1) ? 1 : 0;
		clipped = clipped || scratchHot[index] === 1;
		scratchLow[index] = Math.max(-1, scratchColumn[0] * gain);
		scratchHigh[index] = Math.min(1, scratchColumn[1] * gain);
		scratchBody[index] = Math.min(1, scratchColumn[2] * gain);
	}
	const top = Math.round(options.top);
	const height = Math.round(options.height);
	const middle = top + Math.floor(height / 2);
	const reach = Math.max(1, Math.floor(height / 2) - 1);
	ctx.fillStyle = options.peakColor;
	ctx.beginPath();
	for (let index = 0; index < width; index++) {
		const from = Math.round(middle - scratchHigh[index] * reach);
		const to = Math.round(middle - scratchLow[index] * reach);
		ctx.rect(left + index, from, 1, Math.max(1, to - from));
	}
	ctx.fill();
	ctx.fillStyle = options.bodyColor;
	ctx.beginPath();
	for (let index = 0; index < width; index++) {
		const half = Math.round(scratchBody[index] * reach);
		if (half > 0) {
			ctx.rect(left + index, middle - half, 1, half * 2);
		}
	}
	ctx.fill();
	if (clipped) {
		const cap = Math.max(2, Math.round(height * 0.08));
		ctx.fillStyle = options.clipColor;
		ctx.beginPath();
		for (let index = 0; index < width; index++) {
			if (scratchHot[index]) {
				ctx.rect(left + index, top, 1, cap);
				ctx.rect(left + index, top + height - cap, 1, cap);
			}
		}
		ctx.fill();
	}
}

//#endregion
