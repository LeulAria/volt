/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStudioClip } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { drawWaveEnvelope, IWaveChannel } from '../../mediaInspect/timelineShared.js';
import { IVideoPeaks } from '../../mediaInspect/videoTimeline.js';
import { studioDrawnGain, studioRulerLabel, studioRulerTicks } from './studioTimelineMath.js';

/**
 * What the Studio timeline paints on canvases: its ruler, and on a clip the sound's envelope and
 * the fades over it. Every edge is put on a whole device pixel.
 */

/** "#rrggbb" (or "#rgb") with an alpha, as a canvas colour; `fallback` when it is not one. */
export function studioInk(color: string, alpha: number, fallback = '#808080'): string {
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1] ?? fallback.slice(1);
	const full = hex.length === 3 ? hex.replace(/./g, digit => digit + digit) : hex;
	const value = parseInt(full, 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

export interface IStudioRulerOptions {
	/** The canvas's size in CSS pixels, and device pixels per CSS pixel (the context has no transform). */
	readonly width: number;
	readonly height: number;
	readonly ratio: number;
	readonly pixelsPerSecond: number;
	readonly scroll: number;
	readonly pad: number;
	/** No tick is drawn past this time. */
	readonly end: number;
	readonly fps: number;
	readonly ink: string;
	/** The mono font the labels are set in. */
	readonly font: string;
}

/** Ticks in three heights and timecode labels on the tall ones, for the part of the axis in view. */
export function drawStudioRuler(ctx: CanvasRenderingContext2D, options: IStudioRulerOptions): void {
	const { width, height, ratio, pixelsPerSecond, scroll, pad } = options;
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, Math.ceil(width * ratio), Math.ceil(height * ratio));
	if (!(pixelsPerSecond > 0)) {
		return;
	}
	const ticks = studioRulerTicks(pixelsPerSecond, options.fps);
	const perMajor = Math.max(1, Math.round(ticks.major / ticks.minor));
	const timeAt = (x: number) => Math.max(0, (x + scroll - pad) / pixelsPerSecond);
	const first = Math.max(0, Math.floor(timeAt(0) / ticks.minor) - perMajor);
	const last = Math.ceil(timeAt(width) / ticks.minor);
	const line = Math.max(1, Math.round(ratio));
	const bottom = Math.round(height * ratio);
	ctx.fillStyle = options.ink;
	ctx.font = `${Math.round(10 * ratio)}px ${options.font}`;
	ctx.textBaseline = 'alphabetic';
	for (let index = first; index <= last; index++) {
		const time = index * ticks.minor;
		if (time > options.end + 0.0005) {
			break;
		}
		const x = Math.round((pad + time * pixelsPerSecond - scroll) * ratio);
		const major = index % perMajor === 0;
		const mid = !major && ticks.midEvery > 0 && index % ticks.midEvery === 0;
		const tall = Math.round((major ? 10 : mid ? 6 : 3) * ratio);
		ctx.globalAlpha = major ? 0.55 : mid ? 0.34 : 0.22;
		ctx.fillRect(x, bottom - tall, line, tall);
		if (major) {
			ctx.globalAlpha = 0.72;
			ctx.fillText(studioRulerLabel(time, ticks, options.fps), x + Math.round(4 * ratio), Math.round(11 * ratio));
		}
	}
	ctx.globalAlpha = 1;
}

export interface IStudioClipSoundOptions {
	/** Device pixels per CSS pixel; the context has no transform. */
	readonly ratio: number;
	/** The canvas's width, and the band the sound is drawn in, in CSS pixels. */
	readonly width: number;
	readonly top: number;
	readonly height: number;
	/** How far into the clip canvas x = 0 is, in CSS pixels, and the zoom. */
	readonly origin: number;
	readonly pixelsPerSecond: number;
	/** Left over right when the sound has two channels and the band has room. */
	readonly stereo: boolean;
	/** The clip's hue as "#rrggbb", and the colour that marks clipping. */
	readonly hue: string;
	readonly clipColor: string;
}

/** Each channel needs this many CSS pixels for left over right to be worth drawing. */
const STEREO_MIN_BAND = 20;

/** A clip's sound in a band of its canvas: an envelope per channel, scaled by the clip's volume, keys and fades. */
export function drawStudioClipSound(ctx: CanvasRenderingContext2D, clip: IStudioClip, peaks: IVideoPeaks, options: IStudioClipSoundOptions): void {
	const { ratio, origin, pixelsPerSecond } = options;
	const mixed: IWaveChannel | undefined = peaks.rms ? { min: peaks.min, max: peaks.max, rms: peaks.rms } : undefined;
	const both = options.stereo && peaks.channels && peaks.channels.length > 1 && options.height >= STEREO_MIN_BAND * 2 ? peaks.channels : undefined;
	const channels = both ?? (mixed ? [mixed] : peaks.channels?.slice(0, 1) ?? []);
	if (!channels.length || !(pixelsPerSecond > 0)) {
		return;
	}
	const secondsPerColumn = clip.speed / (pixelsPerSecond * ratio);
	const gain = (column: number) => studioDrawnGain(clip, (origin + column / ratio) / pixelsPerSecond);
	const band = options.height / channels.length;
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	channels.forEach((channel, index) => {
		drawWaveEnvelope(ctx, channel, {
			left: 0,
			right: Math.ceil(options.width * ratio),
			top: Math.round((options.top + index * band) * ratio) + (index ? 1 : 0),
			height: Math.round(band * ratio) - (channels.length > 1 ? 1 : 0),
			startSecond: clip.in + origin / pixelsPerSecond * clip.speed,
			secondsPerColumn,
			perSecond: peaks.perSecond,
			gain,
			peakColor: studioInk(options.hue, 0.5),
			bodyColor: studioInk(options.hue, 0.95),
			clipColor: options.clipColor,
		});
	});
	if (channels.length > 1) {
		// A hairline between left and right.
		ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
		ctx.fillRect(0, Math.round((options.top + band) * ratio), Math.ceil(options.width * ratio), 1);
	}
}

/** The audio fades over a clip's sound: what the fade takes away is dimmed, and the ramp is a line. */
export function drawStudioFades(ctx: CanvasRenderingContext2D, clip: IStudioClip, options: Pick<IStudioClipSoundOptions, 'ratio' | 'top' | 'height' | 'origin' | 'pixelsPerSecond'> & { readonly clipWidth: number; readonly ink: string }): void {
	const { ratio, origin, pixelsPerSecond } = options;
	const top = options.top * ratio;
	const bottom = (options.top + options.height) * ratio;
	const ramp = (from: number, to: number) => {
		// From silence at `from` (the clip's edge) to full at `to`, in CSS pixels of the clip.
		const edge = (from - origin) * ratio;
		const full = (to - origin) * ratio;
		ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
		ctx.beginPath();
		ctx.moveTo(edge, top);
		ctx.lineTo(full, top);
		ctx.lineTo(edge, bottom);
		ctx.closePath();
		ctx.fill();
		ctx.strokeStyle = options.ink;
		ctx.lineWidth = Math.max(1, Math.round(ratio));
		ctx.beginPath();
		ctx.moveTo(edge, bottom);
		ctx.lineTo(full, top);
		ctx.stroke();
	};
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	if (clip.audioFadeIn && clip.audioFadeIn > 0) {
		ramp(0, Math.min(options.clipWidth, clip.audioFadeIn * pixelsPerSecond));
	}
	if (clip.audioFadeOut && clip.audioFadeOut > 0) {
		ramp(options.clipWidth, Math.max(0, options.clipWidth - clip.audioFadeOut * pixelsPerSecond));
	}
}
