/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SOUND_IDENTITY } from './soundIdentity.js';

/**
 * The ear Volt can have: measurements of a finished stereo mix, and the limits it has to keep.
 * They catch what is broken (clicks, clipping, harshness, loops, wrong notes), not what is dull.
 */

export type SoundBand = keyof typeof SOUND_IDENTITY.balance;

export interface ISoundReport {
	readonly seconds: number;
	/** LUFS (BS.1770-4, gated), the loudest 3 seconds, and the peak between samples in dBTP. */
	readonly integrated: number;
	readonly shortTermMax: number;
	readonly truePeak: number;
	/** Samples at full scale. */
	readonly clipped: number;
	/** Seconds where the waveform jumps. */
	readonly clicks: readonly number[];
	/** dB of the whole, per band. */
	readonly balance: Readonly<Record<SoundBand, number>>;
	/** 2-5 kHz against everything, in its harshest 3 seconds, dB. */
	readonly harshness: number;
	/** What is lost when both channels are played as one, dB (0 is nothing), in the worst 3 seconds. */
	readonly monoLoss: number;
	/** How alike both ears are below {@link SOUND_IDENTITY.monoBelow}, 1 is identical. */
	readonly lowCorrelation: number;
	/** Level above 10 kHz in the quietest moments, dBFS: hiss. */
	readonly noiseFloor: number;
	/** The most any 12 seconds resemble any others at least 12 seconds away. A loop is 1. */
	readonly repetition: number;
	/** Share of the tonal energy outside the given pitch classes, 0-1. */
	readonly outOfKey: number;
}

export interface ISoundLimits {
	readonly integrated?: readonly [number, number];
	/** Music the user brings or buys has its own balance and may repeat: only what is broken is refused. */
	readonly technicalOnly?: boolean;
}

/** What is wrong with a mix, in words. Empty: it passes. */
export function judge(report: ISoundReport, limits: ISoundLimits = {}): string[] {
	const wrong: string[] = [];
	const { loudness, balance } = SOUND_IDENTITY;
	const [quiet, loud] = limits.integrated ?? [loudness.target - 3, loudness.target + 2];
	const db = (value: number) => value.toFixed(1);
	if (report.integrated < -60) { wrong.push('silent'); }
	if (limits.technicalOnly) {
		// Finished records graze full scale and crackle on purpose; what is refused here is damage.
		if (report.clipped > report.seconds * 100) { wrong.push(`${report.clipped} clipped samples`); }
		if (report.clicks.length > Math.max(3, report.seconds / 4)) { wrong.push(`${report.clicks.length} clicks`); }
		if (report.monoLoss > 7) { wrong.push(`loses ${db(report.monoLoss)} dB in mono`); }
		return wrong;
	}
	if (report.clipped) { wrong.push(`${report.clipped} clipped samples`); }
	if (report.clicks.length) { wrong.push(`${report.clicks.length} clicks, first at ${report.clicks[0].toFixed(2)} s`); }
	if (report.monoLoss > 3) { wrong.push(`loses ${db(report.monoLoss)} dB in mono`); }
	if (report.truePeak > loudness.ceiling + 0.5) { wrong.push(`true peak ${db(report.truePeak)} dBTP`); }
	if (report.integrated < quiet || report.integrated > loud) { wrong.push(`loudness ${db(report.integrated)} LUFS, wanted ${quiet} to ${loud}`); }
	if (report.shortTermMax > loudness.shortTermMax) { wrong.push(`3 s at ${db(report.shortTermMax)} LUFS`); }
	for (const band of Object.keys(balance) as SoundBand[]) {
		const [low, high] = balance[band].range;
		if (report.balance[band] < low || report.balance[band] > high) { wrong.push(`${band} at ${db(report.balance[band])} dB, wanted ${low} to ${high}`); }
	}
	if (report.harshness > -13) { wrong.push(`harsh: 2-5 kHz at ${db(report.harshness)} dB`); }
	if (report.lowCorrelation < 0.9) { wrong.push(`lows differ between ears (${report.lowCorrelation.toFixed(2)})`); }
	if (report.noiseFloor > -78) { wrong.push(`hiss at ${db(report.noiseFloor)} dBFS`); }
	if (report.seconds >= 60 && report.repetition > 0.93) { wrong.push(`repeats itself (${report.repetition.toFixed(2)})`); }
	if (report.outOfKey > 0.06) { wrong.push(`${(report.outOfKey * 100).toFixed(1)}% outside the key`); }
	return wrong;
}

//#region Filters and transform

interface IBiquad { readonly b0: number; readonly b1: number; readonly b2: number; readonly a1: number; readonly a2: number }

function run(input: Float32Array, { b0, b1, b2, a1, a2 }: IBiquad): Float32Array {
	const out = new Float32Array(input.length);
	let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
	for (let i = 0; i < input.length; i++) {
		const x = input[i];
		const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
		x2 = x1; x1 = x; y2 = y1; y1 = y;
		out[i] = y;
	}
	return out;
}

/** The two filters of BS.1770's K weighting, for any sample rate. */
function kWeighting(rate: number): readonly IBiquad[] {
	const shelf = (() => {
		const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
		const K = Math.tan(Math.PI * f0 / rate), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
		return { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
	})();
	const pass = (() => {
		const f0 = 38.13547087602444, Q = 0.5003270373238773;
		const K = Math.tan(Math.PI * f0 / rate), a0 = 1 + K / Q + K * K;
		return { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
	})();
	return [shelf, pass];
}

function lowpass(frequency: number, rate: number): IBiquad {
	const w = 2 * Math.PI * frequency / rate, alpha = Math.sin(w) / Math.SQRT2, cos = Math.cos(w), a0 = 1 + alpha;
	return { b0: (1 - cos) / 2 / a0, b1: (1 - cos) / a0, b2: (1 - cos) / 2 / a0, a1: -2 * cos / a0, a2: (1 - alpha) / a0 };
}

/** In-place radix-2 FFT. */
export function transform(real: Float64Array, imaginary: Float64Array): void {
	const n = real.length;
	for (let i = 1, j = 0; i < n; i++) {
		let bit = n >> 1;
		for (; j & bit; bit >>= 1) { j ^= bit; }
		j ^= bit;
		if (i < j) {
			[real[i], real[j]] = [real[j], real[i]];
			[imaginary[i], imaginary[j]] = [imaginary[j], imaginary[i]];
		}
	}
	for (let size = 2; size <= n; size <<= 1) {
		const angle = -2 * Math.PI / size, half = size >> 1;
		const cos = Math.cos(angle), sin = Math.sin(angle);
		for (let start = 0; start < n; start += size) {
			let wr = 1, wi = 0;
			for (let k = 0; k < half; k++) {
				const a = start + k, b = a + half;
				const tr = real[b] * wr - imaginary[b] * wi, ti = real[b] * wi + imaginary[b] * wr;
				real[b] = real[a] - tr; imaginary[b] = imaginary[a] - ti;
				real[a] += tr; imaginary[a] += ti;
				[wr, wi] = [wr * cos - wi * sin, wr * sin + wi * cos];
			}
		}
	}
}

/** Power spectra of a mono signal, one per `hop` samples; `each` gets bins 0 to size/2. */
export function spectra(signal: Float32Array, size: number, hop: number, each: (power: Float64Array, start: number) => void): void {
	const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
	const real = new Float64Array(size), imaginary = new Float64Array(size), power = new Float64Array(size / 2 + 1);
	for (let start = 0; start + size <= signal.length; start += hop) {
		for (let i = 0; i < size; i++) {
			real[i] = signal[start + i] * window[i];
			imaginary[i] = 0;
		}
		transform(real, imaginary);
		for (let i = 0; i < power.length; i++) {
			power[i] = (real[i] * real[i] + imaginary[i] * imaginary[i]) / (size * size / 16) / 2;
		}
		each(power, start);
	}
}

//#endregion

const level = (power: number) => power > 0 ? 10 * Math.log10(power) : -200;
const mean = (list: readonly number[]) => list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);

/** Loudness of `seconds`-long windows, every 100 ms, as power (K-weighted, both channels summed). */
function blocks(left: Float32Array, right: Float32Array, rate: number, seconds: number): number[] {
	const step = Math.round(rate / 10), slots: number[] = [];
	for (let start = 0; start + step <= left.length; start += step) {
		let sum = 0;
		for (let i = start; i < start + step; i++) { sum += left[i] * left[i] + right[i] * right[i]; }
		slots.push(sum / step);
	}
	const width = Math.max(1, Math.min(slots.length, Math.round(seconds * 10)));
	const out: number[] = [];
	for (let i = 0; i + width <= slots.length; i++) {
		out.push(mean(slots.slice(i, i + width)));
	}
	return out;
}

const loudnessOf = (power: number) => -0.691 + level(power);

/** Peak of the signal rebuilt between its samples, four points per sample (windowed sinc). */
function truePeak(channel: Float32Array): number {
	const taps = 12;
	const phases = [0.25, 0.5, 0.75].map(shift => Float64Array.from({ length: taps }, (_, k) => {
		const x = k - taps / 2 + 1 - shift, t = (x + taps / 2) / taps;
		return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 - 0.5 * Math.cos(2 * Math.PI * t));
	}));
	let peak = 0;
	for (let i = 0; i < channel.length; i++) {
		peak = Math.max(peak, Math.abs(channel[i]));
	}
	// Only the neighbourhood of loud samples can hold a higher peak.
	for (let i = taps; i < channel.length - taps; i++) {
		if (Math.abs(channel[i]) < peak * 0.6) { continue; }
		for (const phase of phases) {
			let sum = 0;
			for (let k = 0; k < taps; k++) { sum += channel[i + k - taps / 2 + 1] * phase[k]; }
			peak = Math.max(peak, Math.abs(sum));
		}
	}
	return peak;
}

/**
 * Where the waveform breaks: a step in its curvature that stands alone. A bright note also bends
 * the wave, but goes on doing so; an edit without a fade does it once, between two samples.
 */
export function findClicks(channel: Float32Array, rate: number): number[] {
	const found: number[] = [];
	const reach = Math.round(rate * 0.008), gap = Math.round(rate * 0.0004);
	const bends = new Float32Array(channel.length), sums = new Float64Array(channel.length + 1);
	for (let i = 0; i < channel.length; i++) {
		const at = (k: number) => channel[Math.max(0, k)];
		bends[i] = Math.abs(at(i) - 3 * at(i - 1) + 3 * at(i - 2) - at(i - 3));
		sums[i + 1] = sums[i] + bends[i];
	}
	const usual = (from: number, to: number) => {
		const start = Math.max(0, from), end = Math.min(channel.length, to);
		return end > start ? (sums[end] - sums[start]) / (end - start) : 0;
	};
	// A signal cut out of a longer one starts with a step of its own.
	for (let i = 4; i < channel.length; i++) {
		if (bends[i] > 0.002 && bends[i] > 10 * Math.max(usual(i - reach, i - gap), usual(i + gap, i + reach)) && (!found.length || i / rate - found[found.length - 1] > 0.05)) {
			found.push(i / rate);
		}
	}
	return found;
}

/** Pearson correlation of two stretches of a feature track. */
function alike(track: readonly Float64Array[], a: number, b: number, length: number): number {
	let sum = 0, left = 0, right = 0;
	for (let i = 0; i < length; i++) {
		const x = track[a + i], y = track[b + i];
		for (let k = 0; k < x.length; k++) {
			sum += x[k] * y[k];
			left += x[k] * x[k];
			right += y[k] * y[k];
		}
	}
	return left && right ? sum / Math.sqrt(left * right) : 0;
}

/**
 * Measures a stereo mix. `pitchClasses` (0 is C) names the notes that belong at a time, for the
 * wrong-note check. `rest`, when given, is awaited now and then so a window stays responsive.
 */
export async function analyzeSound(left: Float32Array, right: Float32Array, rate: number, options: { readonly pitchClasses?: (seconds: number) => readonly number[] | undefined; readonly rest?: () => Promise<void> } = {}): Promise<ISoundReport> {
	const rest = options.rest ?? (() => Promise.resolve());
	const seconds = left.length / rate;

	const weighted = [left, right].map(channel => kWeighting(rate).reduce(run, channel));
	await rest();
	const short = blocks(weighted[0], weighted[1], rate, 0.4);
	const open = short.filter(power => loudnessOf(power) > -70);
	const gate = loudnessOf(mean(open)) - 10;
	const integrated = open.length ? loudnessOf(mean(open.filter(power => loudnessOf(power) > gate))) : -100;
	const shortTermMax = loudnessOf(blocks(weighted[0], weighted[1], rate, 3).reduce((a, b) => Math.max(a, b), 0));
	await rest();

	let clipped = 0;
	for (const channel of [left, right]) {
		for (const value of channel) { clipped += Math.abs(value) >= 0.999 ? 1 : 0; }
	}
	const peak = Math.max(truePeak(left), truePeak(right));
	const clicks = [...new Set([...findClicks(left, rate), ...findClicks(right, rate)].map(at => Math.round(at * 20) / 20))].sort((a, b) => a - b);
	await rest();

	const mono = left.map((value, i) => (value + right[i]) / 2);
	let monoLoss = 0;
	for (let start = 0, width = Math.round(rate * 3); start + width <= left.length; start += width) {
		let both = 0, one = 0;
		for (let i = start; i < start + width; i++) {
			both += (left[i] * left[i] + right[i] * right[i]) / 2;
			one += mono[i] * mono[i];
		}
		if (both / width > 1e-7) { monoLoss = Math.max(monoLoss, level(both) - level(one)); }
	}
	const lows = [left, right].map(channel => run(run(channel, lowpass(SOUND_IDENTITY.monoBelow * 0.7, rate)), lowpass(SOUND_IDENTITY.monoBelow * 0.7, rate)));
	let cross = 0, lowLeft = 0, lowRight = 0;
	for (let i = 0; i < left.length; i++) {
		cross += lows[0][i] * lows[1][i];
		lowLeft += lows[0][i] * lows[0][i];
		lowRight += lows[1][i] * lows[1][i];
	}
	await rest();

	// Spectra: balance, harshness and hiss from both ears' power; shape over time for repetition.
	const size = 4096, hop = Math.round(rate / 4);
	const bands = Object.entries(SOUND_IDENTITY.balance) as [SoundBand, { readonly from: number; readonly to: number }][];
	const totals = new Map<SoundBand, number>(bands.map(([band]) => [band, 0]));
	const presence: number[] = [], whole: number[] = [], hiss: number[] = [];
	const track: Float64Array[] = [];
	const edges = Array.from({ length: 33 }, (_, i) => 80 * Math.pow(60, i / 32));
	spectra(mono, size, hop, power => {
		const of = (from: number, to: number) => {
			let sum = 0;
			for (let i = Math.ceil(from * size / rate), end = Math.min(power.length, to * size / rate); i < end; i++) { sum += power[i]; }
			return sum;
		};
		for (const [band, { from, to }] of bands) { totals.set(band, totals.get(band)! + of(from, to)); }
		presence.push(of(2000, 5000));
		whole.push(of(20, 16000));
		hiss.push(of(10000, 16000));
		track.push(Float64Array.from({ length: 32 }, (_, i) => Math.max(-90, level(of(edges[i], Math.max(edges[i + 1], edges[i] + rate / size))))));
	});
	await rest();
	const everything = [...totals.values()].reduce((a, b) => a + b, 0);
	const balance = Object.fromEntries([...totals].map(([band, power]) => [band, level(power / everything)])) as Record<SoundBand, number>;
	let harshness = -100;
	for (let i = 0; i + 12 <= presence.length; i++) {
		const total = mean(whole.slice(i, i + 12));
		if (level(total) > -55) { harshness = Math.max(harshness, level(mean(presence.slice(i, i + 12)) / total)); }
	}
	const noiseFloor = level([...hiss].sort((a, b) => a - b)[Math.floor(hiss.length * 0.1)] ?? 0);

	// Repetition: each band against its own average, so a steady colour does not count as a repeat.
	const average = new Float64Array(32);
	for (const frame of track) { frame.forEach((value, i) => average[i] += value / track.length); }
	const relative = track.map(frame => frame.map((value, i) => value - average[i]));
	let repetition = 0;
	const width = 48;
	for (let a = 0; a + width <= relative.length; a += 8) {
		for (let b = a + width; b + width <= relative.length; b++) { repetition = Math.max(repetition, alike(relative, a, b, width)); }
		if (a % 80 === 0) { await rest(); }
	}

	// Wrong notes: energy of spectral peaks between 110 and 1200 Hz that are not in the key.
	let inside = 0, outside = 0;
	const { pitchClasses } = options;
	if (pitchClasses) {
		const fine = 16384;
		spectra(mono, fine, fine, (power, start) => {
			const allowed = pitchClasses((start + fine / 2) / rate);
			if (!allowed) { return; }
			for (let i = Math.ceil(110 * fine / rate), end = 1200 * fine / rate; i < end; i++) {
				if (power[i] > power[i - 1] && power[i] >= power[i + 1]) {
					const midi = 69 + 12 * Math.log2(i * rate / fine / 440);
					if (allowed.some(pitchClass => { const off = ((midi - pitchClass) % 12 + 12) % 12; return Math.min(off, 12 - off) <= Math.max(0.5, 0.75 * 12 * Math.log2(1 + 1 / i)); })) { inside += power[i]; } else { outside += power[i]; }
				}
			}
		});
	}

	return {
		seconds, integrated, shortTermMax, truePeak: 20 * Math.log10(peak || 1e-10), clipped, clicks, balance, harshness, monoLoss,
		lowCorrelation: lowLeft && lowRight ? cross / Math.sqrt(lowLeft * lowRight) : 1, noiseFloor, repetition, outOfKey: inside + outside ? outside / (inside + outside) : 0,
	};
}
