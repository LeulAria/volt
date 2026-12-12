/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { formatStudioDb, parseStudioDb, studioBiquad, studioBiquadDb, studioCompressorOut, studioDbToGain, studioEqResponse, studioFrequencyToUnit, studioGainToDb, studioLogFrequencies, studioRgbToWheel, studioUnitToFrequency, studioWheelToRgb } from '../../../common/studio/studioMath.js';

function near(actual: number, expected: number, within: number, message?: string): void {
	assert.ok(Math.abs(actual - expected) <= within, `${message ?? 'value'}: ${actual} is not within ${within} of ${expected}`);
}

suite('Volt Studio maths', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('gain and decibels go both ways', () => {
		near(studioGainToDb(1), 0, 1e-9);
		near(studioGainToDb(2), 6.0206, 1e-3);
		near(studioGainToDb(0.5), -6.0206, 1e-3);
		assert.strictEqual(studioGainToDb(0), -Infinity);
		assert.strictEqual(studioDbToGain(-Infinity), 0);
		for (const gain of [0.01, 0.25, 1, 1.5, 2]) {
			near(studioDbToGain(studioGainToDb(gain)), gain, 1e-9);
		}
	});

	test('levels are written and read as a field shows them', () => {
		assert.strictEqual(formatStudioDb(0), '0.0');
		assert.strictEqual(formatStudioDb(-0.01), '0.0');
		assert.strictEqual(formatStudioDb(3.52), '+3.5');
		assert.strictEqual(formatStudioDb(-12), '-12.0');
		assert.strictEqual(formatStudioDb(-Infinity), '-inf');
		assert.strictEqual(parseStudioDb('-inf'), -Infinity);
		assert.strictEqual(parseStudioDb(' -6 dB'), -6);
		assert.strictEqual(parseStudioDb('+3.5'), 3.5);
		assert.strictEqual(parseStudioDb('loud'), undefined);
		assert.strictEqual(parseStudioDb(''), undefined);
	});

	test('a bell lifts its own frequency by its gain and leaves far ones alone', () => {
		const bell = studioBiquad('peaking', 1000, 6);
		near(studioBiquadDb(bell, 1000), 6, 0.01, 'at the centre');
		near(studioBiquadDb(bell, 30), 0, 0.1, 'far below');
		near(studioBiquadDb(bell, 18000), 0, 0.2, 'far above');
		near(studioBiquadDb(studioBiquad('peaking', 1000, -9), 1000), -9, 0.01, 'a cut');
	});

	test('shelves reach their gain on their side and half of it at the corner', () => {
		const low = studioBiquad('lowshelf', 120, 8);
		near(studioBiquadDb(low, 20), 8, 0.3, 'low shelf, well below');
		near(studioBiquadDb(low, 120), 4, 0.05, 'low shelf, at the corner');
		near(studioBiquadDb(low, 8000), 0, 0.05, 'low shelf, well above');
		const high = studioBiquad('highshelf', 8000, -6);
		near(studioBiquadDb(high, 20000), -6, 0.3, 'high shelf, well above');
		near(studioBiquadDb(high, 8000), -3, 0.05, 'high shelf, at the corner');
		near(studioBiquadDb(high, 100), 0, 0.05, 'high shelf, well below');
	});

	test('a flat equalizer is flat, and its bands add', () => {
		const freqs = studioLogFrequencies(32);
		assert.strictEqual(freqs.length, 32);
		near(freqs[0], 20, 1e-9);
		near(freqs[31], 20000, 1e-6);
		for (const db of studioEqResponse({ low: 0, mid: 0, high: 0, lowFreq: 120, midFreq: 1000, highFreq: 8000 }, freqs)) {
			near(db, 0, 1e-6);
		}
		const [atLow, atMid, atHigh] = studioEqResponse({ low: 6, mid: -4, high: 3, lowFreq: 100, midFreq: 1000, highFreq: 10000 }, [25, 1000, 19000]);
		near(atLow, 6, 0.5, 'low band');
		near(atMid, -4, 0.3, 'mid band');
		near(atHigh, 3, 0.5, 'high band');
	});

	test('the frequency axis goes both ways', () => {
		near(studioFrequencyToUnit(20), 0, 1e-9);
		near(studioFrequencyToUnit(20000), 1, 1e-9);
		for (const freq of [40, 632, 1000, 12000]) {
			near(studioUnitToFrequency(studioFrequencyToUnit(freq)), freq, 1e-6);
		}
	});

	test('a compressor is one to one under its threshold and 1/ratio above it', () => {
		assert.strictEqual(studioCompressorOut(-30, -18, 3), -30);
		assert.strictEqual(studioCompressorOut(-18, -18, 3), -18);
		near(studioCompressorOut(0, -18, 3), -12, 1e-9);
		near(studioCompressorOut(0, -18, 3, 6), -6, 1e-9);
		assert.strictEqual(studioCompressorOut(-6, -18, 1), -6);
	});

	test('a centred wheel is no push, and the master moves all three channels', () => {
		assert.deepStrictEqual(studioWheelToRgb({ x: 0, y: 0, master: 0 }), [0, 0, 0]);
		assert.deepStrictEqual(studioWheelToRgb({ x: 0, y: 0, master: 0.2 }), [0.2, 0.2, 0.2]);
	});

	test('the puck pushes towards its hue without changing brightness', () => {
		const [r, g, b] = studioWheelToRgb({ x: 1, y: 0, master: 0 });
		near(r, 0.5, 1e-9, 'red');
		near(g, -0.25, 1e-9, 'green');
		near(b, -0.25, 1e-9, 'blue');
		near(r + g + b, 0, 1e-9, 'sum');
		const green = studioWheelToRgb({ x: Math.cos(2 * Math.PI / 3), y: Math.sin(2 * Math.PI / 3), master: 0 });
		assert.ok(green[1] > green[0] && green[1] > green[2]);
	});

	test('wheel and channels go both ways', () => {
		for (const wheel of [{ x: 0.3, y: -0.4, master: 0.1 }, { x: -0.7, y: 0.2, master: -0.25 }, { x: 0, y: 0.9, master: 0 }]) {
			const [r, g, b] = studioWheelToRgb(wheel);
			const back = studioRgbToWheel(r, g, b);
			near(back.x, wheel.x, 1e-9, 'x');
			near(back.y, wheel.y, 1e-9, 'y');
			near(back.master, wheel.master, 1e-9, 'master');
		}
		// A puck dragged past the rim stays on it.
		const [r, g, b] = studioWheelToRgb({ x: 3, y: 0, master: 0 });
		near(studioRgbToWheel(r, g, b).x, 1, 1e-9);
	});
});
