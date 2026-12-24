/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The arithmetic of Volt Studio's meters, apart from Web Audio: sample peaks in dBFS, and programme
 * loudness as ITU-R BS.1770-4 / EBU R 128 define it. K-weighting (a high shelf, then a high-pass),
 * mean square per channel, summed, as LUFS; momentary over 400 ms, short-term over 3 s, integrated
 * over 400 ms blocks 75% overlapped, gated at -70 LUFS and at 10 LU under the gated mean. Nothing
 * here is estimated: every number is computed from the samples it is given.
 */

//#region Levels

/** A linear amplitude (1 is full scale) in dBFS; silence is -Infinity. */
export function studioToDb(linear: number): number {
	return linear > 0 ? 20 * Math.log10(linear) : -Infinity;
}

export function studioFromDb(db: number): number {
	return Math.pow(10, db / 20);
}

/** The largest absolute sample of `samples[from, to)`, linear. */
export function studioSamplePeak(samples: ArrayLike<number>, from = 0, to = samples.length): number {
	let peak = 0;
	for (let i = Math.max(0, from); i < to; i++) {
		const value = samples[i] < 0 ? -samples[i] : samples[i];
		if (value > peak) {
			peak = value;
		}
	}
	return peak;
}

//#endregion

//#region K-weighting

/** y[n] = b0 x[n] + b1 x[n-1] + b2 x[n-2] - a1 y[n-1] - a2 y[n-2]. */
export interface IStudioBiquad {
	readonly b0: number;
	readonly b1: number;
	readonly b2: number;
	readonly a1: number;
	readonly a2: number;
}

export interface IStudioKWeighting {
	/** Stage 1: the head's acoustic effect, a high shelf of about +4 dB from about 1.68 kHz. */
	readonly shelf: IStudioBiquad;
	/** Stage 2: the RLB curve, a high-pass at about 38 Hz. */
	readonly highpass: IStudioBiquad;
}

/**
 * The two K-weighting filters for a sample rate. BS.1770 tabulates them for 48 kHz only; these are
 * the analogue prototypes behind that table, warped to `sampleRate`, and give the table's numbers
 * at 48 kHz (the unit test holds them to it).
 */
export function studioKWeighting(sampleRate: number): IStudioKWeighting {
	const rate = sampleRate > 0 ? sampleRate : 48000;
	// Stage 1.
	const shelfK = Math.tan(Math.PI * 1681.974450955533 / rate);
	const shelfQ = 0.7071752369554196;
	const vh = Math.pow(10, 3.999843853973347 / 20);
	const vb = Math.pow(vh, 0.4996667741545416);
	const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK;
	const shelf: IStudioBiquad = {
		b0: (vh + vb * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
		b1: 2 * (shelfK * shelfK - vh) / shelfA0,
		b2: (vh - vb * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
		a1: 2 * (shelfK * shelfK - 1) / shelfA0,
		a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
	};
	// Stage 2. Its numerator is 1, -2, 1 as the standard gives it (not scaled to unity gain).
	const passK = Math.tan(Math.PI * 38.13547087602444 / rate);
	const passQ = 0.5003270373238773;
	const passA0 = 1 + passK / passQ + passK * passK;
	const highpass: IStudioBiquad = {
		b0: 1, b1: -2, b2: 1,
		a1: 2 * (passK * passK - 1) / passA0,
		a2: (1 - passK / passQ + passK * passK) / passA0,
	};
	return { shelf, highpass };
}

/** One channel's K-weighting: the two filters in a row, with their memory. */
export class StudioKFilter {

	private readonly k: IStudioKWeighting;
	private s1 = 0;
	private s2 = 0;
	private p1 = 0;
	private p2 = 0;

	constructor(sampleRate: number) {
		this.k = studioKWeighting(sampleRate);
	}

	reset(): void {
		this.s1 = this.s2 = this.p1 = this.p2 = 0;
	}

	/** Filters `samples[from, to)` and returns the sum of the squares of what comes out. */
	energy(samples: ArrayLike<number>, from = 0, to = samples.length): number {
		const { shelf, highpass } = this.k;
		let { s1, s2, p1, p2 } = this;
		let sum = 0;
		for (let i = from; i < to; i++) {
			const x = samples[i];
			// Transposed direct form II, twice.
			const y = shelf.b0 * x + s1;
			s1 = shelf.b1 * x - shelf.a1 * y + s2;
			s2 = shelf.b2 * x - shelf.a2 * y;
			const z = highpass.b0 * y + p1;
			p1 = highpass.b1 * y - highpass.a1 * z + p2;
			p2 = highpass.b2 * y - highpass.a2 * z;
			sum += z * z;
		}
		// A denormal left ringing in the filter would cost time for nothing.
		this.s1 = Math.abs(s1) < 1e-30 ? 0 : s1;
		this.s2 = Math.abs(s2) < 1e-30 ? 0 : s2;
		this.p1 = Math.abs(p1) < 1e-30 ? 0 : p1;
		this.p2 = Math.abs(p2) < 1e-30 ? 0 : p2;
		return sum;
	}
}

//#endregion

//#region Loudness

/** A gating block is 400 ms, a new one every 100 ms (75% overlap). */
export const STUDIO_LOUDNESS_HOP_SECONDS = 0.1;
const HOPS_PER_BLOCK = 4;
const HOPS_SHORT_TERM = 30;
export const STUDIO_ABSOLUTE_GATE = -70;
export const STUDIO_RELATIVE_GATE = -10;

/** The samples in one 100 ms hop at a sample rate. */
export function studioLoudnessHop(sampleRate: number): number {
	return Math.max(1, Math.round(sampleRate * STUDIO_LOUDNESS_HOP_SECONDS));
}

/** Loudness in LUFS of a K-weighted mean square summed over the channels (left and right weigh 1). */
export function studioLoudness(meanSquare: number): number {
	return meanSquare > 0 ? -0.691 + 10 * Math.log10(meanSquare) : -Infinity;
}

/**
 * Integrated loudness of a programme from its gating blocks (each the channel-summed K-weighted
 * mean square of 400 ms): blocks under -70 LUFS are left out, then blocks more than 10 LU under
 * the mean of the rest. -Infinity when nothing passes.
 */
export function studioIntegratedLoudness(blocks: ArrayLike<number>, count = blocks.length): number {
	const absolute = Math.pow(10, (STUDIO_ABSOLUTE_GATE + 0.691) / 10);
	let sum = 0;
	let kept = 0;
	for (let i = 0; i < count; i++) {
		if (blocks[i] > absolute) {
			sum += blocks[i];
			kept++;
		}
	}
	if (!kept) {
		return -Infinity;
	}
	const relative = (sum / kept) * Math.pow(10, STUDIO_RELATIVE_GATE / 10);
	let gatedSum = 0;
	let gated = 0;
	for (let i = 0; i < count; i++) {
		if (blocks[i] > absolute && blocks[i] > relative) {
			gatedSum += blocks[i];
			gated++;
		}
	}
	return gated ? studioLoudness(gatedSum / gated) : -Infinity;
}

/**
 * A running loudness meter for a stereo (or mono) signal. Feed it samples ({@link push}, raw;
 * {@link pushWeighted}, already K-weighted) or whole 100 ms hops measured elsewhere
 * ({@link pushHop}, from an audio worklet); read momentary, short-term and integrated.
 */
export class StudioLoudnessMeter {

	readonly hopSize: number;
	private readonly filters: StudioKFilter[] = [];
	private readonly sampleRate: number;
	/** The last 3 s of hops, newest at `head - 1`. */
	private readonly hops = new Float64Array(HOPS_SHORT_TERM);
	private head = 0;
	private filled = 0;
	private hopSum = 0;
	private hopCount = 0;
	private blocks = new Float64Array(4096);
	private blockCount = 0;
	private _integrated = -Infinity;
	private dirty = false;

	constructor(sampleRate: number) {
		this.sampleRate = sampleRate > 0 ? sampleRate : 48000;
		this.hopSize = studioLoudnessHop(this.sampleRate);
	}

	/** Raw samples, one array per channel, all `[from, to)`. */
	push(channels: readonly ArrayLike<number>[], from = 0, to = channels[0]?.length ?? 0): void {
		while (this.filters.length < channels.length) {
			this.filters.push(new StudioKFilter(this.sampleRate));
		}
		let at = from;
		while (at < to) {
			const take = Math.min(to - at, this.hopSize - this.hopCount);
			for (let c = 0; c < channels.length; c++) {
				this.hopSum += this.filters[c].energy(channels[c], at, at + take);
			}
			at += take;
			this.advance(take);
		}
	}

	/** Samples that went through the K-weighting filters already. */
	pushWeighted(channels: readonly ArrayLike<number>[], from = 0, to = channels[0]?.length ?? 0): void {
		let at = from;
		while (at < to) {
			const take = Math.min(to - at, this.hopSize - this.hopCount);
			for (const channel of channels) {
				for (let i = at; i < at + take; i++) {
					this.hopSum += channel[i] * channel[i];
				}
			}
			at += take;
			this.advance(take);
		}
	}

	/** A whole hop: its K-weighted mean square summed over the channels. */
	pushHop(meanSquare: number): void {
		this.hops[this.head] = meanSquare > 0 ? meanSquare : 0;
		this.head = (this.head + 1) % HOPS_SHORT_TERM;
		this.filled = Math.min(HOPS_SHORT_TERM, this.filled + 1);
		if (this.filled >= HOPS_PER_BLOCK) {
			if (this.blockCount === this.blocks.length) {
				const grown = new Float64Array(this.blocks.length * 2);
				grown.set(this.blocks);
				this.blocks = grown;
			}
			this.blocks[this.blockCount++] = this.window(HOPS_PER_BLOCK);
			this.dirty = true;
		}
	}

	private advance(samples: number): void {
		this.hopCount += samples;
		if (this.hopCount >= this.hopSize) {
			this.pushHop(this.hopSum / this.hopSize);
			this.hopSum = 0;
			this.hopCount = 0;
		}
	}

	/** The mean of the last `count` hops; hops not measured yet count as silence. */
	private window(count: number): number {
		let sum = 0;
		for (let i = 1; i <= Math.min(count, this.filled); i++) {
			sum += this.hops[(this.head - i + HOPS_SHORT_TERM) % HOPS_SHORT_TERM];
		}
		return sum / count;
	}

	/** Over the last 400 ms. */
	get momentary(): number {
		return studioLoudness(this.window(HOPS_PER_BLOCK));
	}

	/** Over the last 3 s. */
	get shortTerm(): number {
		return studioLoudness(this.window(HOPS_SHORT_TERM));
	}

	/** Over everything since the last {@link resetIntegrated}, gated. Silence does not move it. */
	get integrated(): number {
		if (this.dirty) {
			this._integrated = studioIntegratedLoudness(this.blocks, this.blockCount);
			this.dirty = false;
		}
		return this._integrated;
	}

	/** Seconds of gating blocks measured for the integrated value. */
	get measuredSeconds(): number {
		return this.blockCount * STUDIO_LOUDNESS_HOP_SECONDS;
	}

	resetIntegrated(): void {
		this.blockCount = 0;
		this._integrated = -Infinity;
		this.dirty = false;
	}

	reset(): void {
		this.resetIntegrated();
		this.hops.fill(0);
		this.head = this.filled = 0;
		this.hopSum = this.hopCount = 0;
		for (const filter of this.filters) {
			filter.reset();
		}
	}
}

//#endregion

//#region Spectrum

/**
 * For a spectrum drawn on a log frequency axis `columns` wide from `minHz` to `maxHz`: the FFT bin
 * (a fraction: between two bins) at the left edge of `column`. Column `columns` is the right edge.
 */
export function studioSpectrumBin(column: number, columns: number, binCount: number, sampleRate: number, minHz = 20, maxHz = 20000): number {
	const nyquist = sampleRate / 2;
	const hz = minHz * Math.pow(maxHz / minHz, columns > 0 ? column / columns : 0);
	return Math.min(binCount - 1, Math.max(0, hz / nyquist * binCount));
}

/** Where a frequency sits on that axis, 0 to 1. */
export function studioSpectrumX(hz: number, minHz = 20, maxHz = 20000): number {
	return Math.log(Math.max(minHz, hz) / minHz) / Math.log(maxHz / minHz);
}

//#endregion
