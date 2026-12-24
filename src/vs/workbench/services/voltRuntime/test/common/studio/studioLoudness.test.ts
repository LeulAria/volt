/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { StudioKFilter, studioFromDb, studioIntegratedLoudness, studioKWeighting, studioLoudness, studioLoudnessHop, StudioLoudnessMeter, studioSamplePeak, studioSpectrumBin, studioSpectrumX, studioToDb } from '../../../common/studio/studioLoudness.js';

function sine(hz: number, seconds: number, sampleRate: number, amplitude = 1): Float32Array {
	const samples = new Float32Array(Math.round(seconds * sampleRate));
	for (let i = 0; i < samples.length; i++) {
		samples[i] = amplitude * Math.sin(2 * Math.PI * hz * i / sampleRate);
	}
	return samples;
}

/** Fed in render quanta of 128 samples, as an audio thread would. */
function measure(left: Float32Array, right: Float32Array, sampleRate: number): StudioLoudnessMeter {
	const meter = new StudioLoudnessMeter(sampleRate);
	for (let at = 0; at < left.length; at += 128) {
		meter.push([left, right], at, Math.min(left.length, at + 128));
	}
	return meter;
}

/** The K-weighted mean square of a block that reads `lufs`. */
function energy(lufs: number): number {
	return Math.pow(10, (lufs + 0.691) / 10);
}

function near(actual: number, expected: number, within: number, what: string): void {
	assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);
}

suite('Volt Studio - loudness', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('K-weighting at 48 kHz is the table of BS.1770', () => {
		const k = studioKWeighting(48000);
		near(k.shelf.b0, 1.53512485958697, 1e-9, 'shelf b0');
		near(k.shelf.b1, -2.69169618940638, 1e-9, 'shelf b1');
		near(k.shelf.b2, 1.19839281085285, 1e-9, 'shelf b2');
		near(k.shelf.a1, -1.69065929318241, 1e-9, 'shelf a1');
		near(k.shelf.a2, 0.73248077421585, 1e-9, 'shelf a2');
		assert.deepStrictEqual([k.highpass.b0, k.highpass.b1, k.highpass.b2], [1, -2, 1]);
		near(k.highpass.a1, -1.99004745483398, 1e-9, 'highpass a1');
		near(k.highpass.a2, 0.99007225036621, 1e-9, 'highpass a2');
	});

	test('K-weighting at other rates keeps its shape', () => {
		// The gain at 997 Hz is what the -0.691 of the formula takes back, at any rate.
		for (const rate of [44100, 48000, 88200, 96000]) {
			const filter = new StudioKFilter(rate);
			const tone = sine(997, 2, rate);
			filter.energy(tone, 0, rate);
			const meanSquare = filter.energy(tone, rate, 2 * rate) / rate;
			near(10 * Math.log10(meanSquare / 0.5), 0.691, 0.02, `gain at 997 Hz, ${rate} Hz`);
		}
		// Far under the high-pass almost nothing is left.
		const low = new StudioKFilter(48000);
		const rumble = sine(10, 4, 48000);
		low.energy(rumble, 0, 96000);
		assert.ok(10 * Math.log10(low.energy(rumble, 96000, 192000) / 96000 / 0.5) < -20);
	});

	test('the reference tone: 997 Hz at 0 dBFS in one channel reads -3.01 LKFS', () => {
		for (const rate of [48000, 44100]) {
			const tone = sine(997, 5, rate);
			const meter = measure(tone, new Float32Array(tone.length), rate);
			near(meter.momentary, -3.01, 0.05, `momentary at ${rate}`);
			near(meter.shortTerm, -3.01, 0.05, `short-term at ${rate}`);
			near(meter.integrated, -3.01, 0.05, `integrated at ${rate}`);
		}
	});

	test('the same tone in both channels reads 3.01 LU more', () => {
		const tone = sine(997, 5, 48000);
		const meter = measure(tone, tone, 48000);
		near(meter.integrated, 0, 0.05, 'integrated');
		// 1 kHz, a hair up the shelf.
		const round = sine(1000, 5, 48000);
		near(measure(round, round, 48000).integrated, 0, 0.2, '1 kHz');
		near(measure(round, new Float32Array(round.length), 48000).integrated, -3.01, 0.2, '1 kHz, one channel');
	});

	test('level follows amplitude', () => {
		const tone = sine(997, 4, 48000, studioFromDb(-20));
		near(measure(tone, tone, 48000).integrated, -20, 0.05, '-20 dBFS in both channels');
	});

	test('momentary and short-term fall to silence, integrated holds', () => {
		const rate = 48000;
		const tone = sine(997, 4, rate, studioFromDb(-23));
		const meter = measure(tone, tone, rate);
		const before = meter.integrated;
		near(before, -23, 0.05, 'integrated');
		const silence = new Float32Array(rate * 4);
		meter.push([silence, silence]);
		assert.ok(meter.momentary < -100, `momentary ${meter.momentary}`);
		assert.ok(meter.shortTerm < -100, `short-term ${meter.shortTerm}`);
		// The blocks that straddle the end of the tone are quieter, some within the relative gate.
		near(meter.integrated, before, 0.3, 'integrated after silence');
		meter.resetIntegrated();
		assert.strictEqual(meter.integrated, -Infinity);
		assert.strictEqual(meter.measuredSeconds, 0);
	});

	test('the absolute gate leaves out blocks under -70 LUFS', () => {
		const blocks = [...new Array<number>(50).fill(energy(-23)), ...new Array<number>(100).fill(0), ...new Array<number>(10).fill(energy(-75))];
		near(studioIntegratedLoudness(blocks), -23, 1e-9, 'gated');
		assert.strictEqual(studioIntegratedLoudness([]), -Infinity);
		assert.strictEqual(studioIntegratedLoudness([0, energy(-71)]), -Infinity);
	});

	test('the relative gate leaves out blocks 10 LU under the mean', () => {
		// -36 is under the gate (the ungated mean is about -22.9, the gate about -32.9).
		near(studioIntegratedLoudness([...new Array<number>(100).fill(energy(-20)), ...new Array<number>(100).fill(energy(-36))]), -20, 1e-9, 'quiet half gated out');
		// -25 passes it: the result is the mean of both, in power.
		const expected = studioLoudness((energy(-20) + energy(-25)) / 2);
		near(studioIntegratedLoudness([...new Array<number>(100).fill(energy(-20)), ...new Array<number>(100).fill(energy(-25))]), expected, 1e-9, 'both kept');
	});

	test('hops and weighted samples give what raw samples give', () => {
		const rate = 48000;
		const tone = sine(440, 3, rate, 0.5);
		const raw = measure(tone, tone, rate);
		const hop = studioLoudnessHop(rate);
		assert.strictEqual(hop, 4800);
		const left = new StudioKFilter(rate);
		const right = new StudioKFilter(rate);
		const byHop = new StudioLoudnessMeter(rate);
		for (let at = 0; at + hop <= tone.length; at += hop) {
			byHop.pushHop((left.energy(tone, at, at + hop) + right.energy(tone, at, at + hop)) / hop);
		}
		near(byHop.integrated, raw.integrated, 1e-6, 'by hop');
		near(byHop.shortTerm, raw.shortTerm, 1e-6, 'short-term by hop');
		const unweighted = new StudioLoudnessMeter(rate);
		unweighted.pushWeighted([tone, tone]);
		near(unweighted.integrated, studioLoudness(2 * 0.125), 0.01, 'weighted samples are only squared');
	});

	test('peaks in dBFS', () => {
		assert.strictEqual(studioToDb(1), 0);
		assert.strictEqual(studioToDb(0), -Infinity);
		near(studioToDb(0.5), -6.0206, 1e-4, 'half');
		near(studioFromDb(-6.0206), 0.5, 1e-4, 'back');
		assert.strictEqual(studioSamplePeak(new Float32Array([0.1, -0.75, 0.5])), 0.75);
		near(studioSamplePeak(new Float32Array([0.1, -0.75, 0.5]), 2), 0.5, 1e-9, 'from');
		assert.strictEqual(studioSamplePeak(new Float32Array(0)), 0);
	});

	test('spectrum columns run from 20 Hz to 20 kHz, evenly in octaves', () => {
		// 2048 bins over 24 kHz: 11.72 Hz each.
		near(studioSpectrumBin(0, 10, 2048, 48000), 20 / 24000 * 2048, 1e-9, 'left edge');
		near(studioSpectrumBin(10, 10, 2048, 48000), 20000 / 24000 * 2048, 1e-6, 'right edge');
		near(studioSpectrumBin(5, 10, 2048, 48000), 632.4555 / 24000 * 2048, 1e-3, 'middle');
		// At 32 kHz the top of the axis is past the last bin.
		assert.strictEqual(studioSpectrumBin(10, 10, 2048, 32000), 2047);
		assert.strictEqual(studioSpectrumX(20), 0);
		near(studioSpectrumX(20000), 1, 1e-9, 'top');
		near(studioSpectrumX(632.4555), 0.5, 1e-4, 'middle');
	});
});
