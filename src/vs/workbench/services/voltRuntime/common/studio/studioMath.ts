/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The sums behind Volt Studio's inspector, kept apart from its controls so they can be tested:
 * gain and decibels, the response of the three-band equalizer, the compressor's transfer curve,
 * and how a colour wheel's puck stands for three channel offsets.
 */

//#region Gain and decibels

/** What a muted fader reads, and the lowest level a meter or a field shows. */
export const STUDIO_SILENCE_DB = -Infinity;

/** A linear gain (1 unchanged) in decibels; 0 is silence. */
export function studioGainToDb(gain: number): number {
	return gain > 0 ? 20 * Math.log10(gain) : STUDIO_SILENCE_DB;
}

export function studioDbToGain(db: number): number {
	return Number.isFinite(db) ? Math.pow(10, db / 20) : db > 0 ? Infinity : 0;
}

/** "+3.5", "0.0", "-12.0", "-inf": a level as a field shows it. */
export function formatStudioDb(db: number, digits = 1): string {
	if (!Number.isFinite(db)) {
		return db > 0 ? '+inf' : '-inf';
	}
	const rounded = Math.round(db * Math.pow(10, digits)) / Math.pow(10, digits);
	// No "-0.0".
	const text = (rounded === 0 ? 0 : rounded).toFixed(digits);
	return rounded > 0 ? `+${text}` : text;
}

/** A typed level back to decibels: "-inf" (and "-oo") is silence; undefined when it is not a level. */
export function parseStudioDb(text: string): number | undefined {
	const trimmed = text.trim().toLowerCase().replace(/\s*db$/, '');
	if (/^-(inf|infinity|oo)$/.test(trimmed)) {
		return STUDIO_SILENCE_DB;
	}
	if (trimmed === '') {
		return undefined;
	}
	const value = Number(trimmed);
	return Number.isFinite(value) ? value : undefined;
}

//#endregion

//#region Equalizer

export type StudioBiquadKind = 'lowshelf' | 'peaking' | 'highshelf';

/** A second-order filter, normalised so a0 is 1. */
export interface IStudioBiquad {
	readonly b0: number;
	readonly b1: number;
	readonly b2: number;
	readonly a1: number;
	readonly a2: number;
}

export const STUDIO_EQ_SAMPLE_RATE = 48000;
/** The middle band's width, and the shelves' slope. */
export const STUDIO_EQ_Q = 1;
export const STUDIO_EQ_SHELF_SLOPE = 1;

/** The Audio EQ Cookbook's shelf and peaking filters (R. Bristow-Johnson). */
export function studioBiquad(kind: StudioBiquadKind, freq: number, gainDb: number, sampleRate = STUDIO_EQ_SAMPLE_RATE, q = STUDIO_EQ_Q): IStudioBiquad {
	const a = Math.pow(10, gainDb / 40);
	const w0 = 2 * Math.PI * Math.min(sampleRate * 0.49, Math.max(1, freq)) / sampleRate;
	const cos = Math.cos(w0);
	const sin = Math.sin(w0);
	let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
	if (kind === 'peaking') {
		const alpha = sin / (2 * q);
		b0 = 1 + alpha * a;
		b1 = -2 * cos;
		b2 = 1 - alpha * a;
		a0 = 1 + alpha / a;
		a1 = -2 * cos;
		a2 = 1 - alpha / a;
	} else {
		const alpha = sin / 2 * Math.sqrt((a + 1 / a) * (1 / STUDIO_EQ_SHELF_SLOPE - 1) + 2);
		const root = 2 * Math.sqrt(a) * alpha;
		if (kind === 'lowshelf') {
			b0 = a * ((a + 1) - (a - 1) * cos + root);
			b1 = 2 * a * ((a - 1) - (a + 1) * cos);
			b2 = a * ((a + 1) - (a - 1) * cos - root);
			a0 = (a + 1) + (a - 1) * cos + root;
			a1 = -2 * ((a - 1) + (a + 1) * cos);
			a2 = (a + 1) + (a - 1) * cos - root;
		} else {
			b0 = a * ((a + 1) + (a - 1) * cos + root);
			b1 = -2 * a * ((a - 1) + (a + 1) * cos);
			b2 = a * ((a + 1) + (a - 1) * cos - root);
			a0 = (a + 1) - (a - 1) * cos + root;
			a1 = 2 * ((a - 1) - (a + 1) * cos);
			a2 = (a + 1) - (a - 1) * cos - root;
		}
	}
	return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/** How much a filter lifts or cuts a frequency, in decibels: |H(e^jw)|. */
export function studioBiquadDb(filter: IStudioBiquad, freq: number, sampleRate = STUDIO_EQ_SAMPLE_RATE): number {
	const w = 2 * Math.PI * freq / sampleRate;
	const cos1 = Math.cos(w);
	const cos2 = Math.cos(2 * w);
	const sin1 = Math.sin(w);
	const sin2 = Math.sin(2 * w);
	const topRe = filter.b0 + filter.b1 * cos1 + filter.b2 * cos2;
	const topIm = -(filter.b1 * sin1 + filter.b2 * sin2);
	const bottomRe = 1 + filter.a1 * cos1 + filter.a2 * cos2;
	const bottomIm = -(filter.a1 * sin1 + filter.a2 * sin2);
	const power = (topRe * topRe + topIm * topIm) / Math.max(1e-30, bottomRe * bottomRe + bottomIm * bottomIm);
	return 10 * Math.log10(Math.max(1e-30, power));
}

/** The numbers of the `eq` effect. */
export interface IStudioEqParams {
	readonly low: number;
	readonly mid: number;
	readonly high: number;
	readonly lowFreq: number;
	readonly midFreq: number;
	readonly highFreq: number;
}

/** The three bands as filters: a low shelf, a bell and a high shelf, in series. */
export function studioEqFilters(params: IStudioEqParams, sampleRate = STUDIO_EQ_SAMPLE_RATE): readonly IStudioBiquad[] {
	return [
		studioBiquad('lowshelf', params.lowFreq, params.low, sampleRate),
		studioBiquad('peaking', params.midFreq, params.mid, sampleRate),
		studioBiquad('highshelf', params.highFreq, params.high, sampleRate),
	];
}

/** The equalizer's combined response at each frequency, in decibels (filters in series add). */
export function studioEqResponse(params: IStudioEqParams, freqs: readonly number[], sampleRate = STUDIO_EQ_SAMPLE_RATE): number[] {
	const filters = studioEqFilters(params, sampleRate);
	return freqs.map(freq => filters.reduce((sum, filter) => sum + studioBiquadDb(filter, freq, sampleRate), 0));
}

/** `count` frequencies from `from` to `to`, evenly spaced as the ear hears them. */
export function studioLogFrequencies(count: number, from = 20, to = 20000): number[] {
	const out: number[] = [];
	for (let i = 0; i < count; i++) {
		out.push(from * Math.pow(to / from, count > 1 ? i / (count - 1) : 0));
	}
	return out;
}

/** Where a frequency sits on a log axis, 0 to 1; and back. */
export function studioFrequencyToUnit(freq: number, from = 20, to = 20000): number {
	return Math.log(Math.max(1e-6, freq) / from) / Math.log(to / from);
}

export function studioUnitToFrequency(unit: number, from = 20, to = 20000): number {
	return from * Math.pow(to / from, unit);
}

//#endregion

//#region Compressor

/** The level a compressor lets out for a level going in (decibels): one to one under the threshold, 1/ratio above it, then the make-up gain. */
export function studioCompressorOut(inputDb: number, threshold: number, ratio: number, makeup = 0): number {
	const squeezed = inputDb <= threshold ? inputDb : threshold + (inputDb - threshold) / Math.max(1, ratio);
	return squeezed + makeup;
}

//#endregion

//#region Colour wheels

/** A wheel's puck (x right, y up, inside the unit circle) and its master ring. */
export interface IStudioWheel {
	readonly x: number;
	readonly y: number;
	/** The same push on all three channels. */
	readonly master: number;
}

/** The channel offset a puck at the rim gives the channel it points at. */
export const STUDIO_WHEEL_RANGE = 0.5;

/** Red at 0 degrees, green at 120, blue at 240: the hue ring's own angles. */
const WHEEL_ANGLES = [0, 2 * Math.PI / 3, 4 * Math.PI / 3] as const;

/**
 * The red, green and blue offsets a wheel stands for. The puck pushes colour without changing
 * brightness (its three offsets sum to zero); the master moves all three together.
 */
export function studioWheelToRgb(wheel: IStudioWheel, range = STUDIO_WHEEL_RANGE): [number, number, number] {
	const length = Math.hypot(wheel.x, wheel.y);
	// A puck outside the rim is brought back to it.
	const scale = length > 1 ? 1 / length : 1;
	const x = wheel.x * scale;
	const y = wheel.y * scale;
	const channel = (angle: number) => Math.min(1, Math.max(-1, wheel.master + range * (x * Math.cos(angle) + y * Math.sin(angle))));
	return [channel(WHEEL_ANGLES[0]), channel(WHEEL_ANGLES[1]), channel(WHEEL_ANGLES[2])];
}

/** The wheel that stands for three channel offsets: their mean is the master, the rest is the puck. */
export function studioRgbToWheel(r: number, g: number, b: number, range = STUDIO_WHEEL_RANGE): IStudioWheel {
	const master = (r + g + b) / 3;
	const chroma = [r - master, g - master, b - master];
	let x = 0;
	let y = 0;
	for (let i = 0; i < 3; i++) {
		x += chroma[i] * Math.cos(WHEEL_ANGLES[i]);
		y += chroma[i] * Math.sin(WHEEL_ANGLES[i]);
	}
	// The three directions are 120 degrees apart: their squared cosines sum to 3/2.
	x = x * 2 / 3 / range;
	y = y * 2 / 3 / range;
	const length = Math.hypot(x, y);
	const scale = length > 1 ? 1 / length : 1;
	return { x: x * scale, y: y * scale, master };
}

//#endregion
