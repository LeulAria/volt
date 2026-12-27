/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert';
import { test } from 'node:test';
import { cleanEdits, describeEdits, editable, editSound, toEdited, toSource } from '../kit/edits.js';

test('edits are cleaned: known parts, in range, nothing that changes nothing', () => {
	assert.deepStrictEqual(cleanEdits({
		marks: { turn: 2, 'bad<name': 1, end: 'x' }, cuts: [[3, 4], [1, 2], [2, 2.5], [5, 5]], volume: 4, code: 'alert(1)',
		layers: { 'text: Hi': { x: 0, y: 12, scale: 99, opacity: 1, color: 'url(x)', texts: { Hi: 'Hello', Same: 'Same' } }, 'html: A': { hide: 'yes' } }, look: { exposure: 1.2, other: 3 },
	}), { marks: { turn: 2 }, cuts: [[1, 2.5], [3, 4]], layers: { 'text: Hi': { y: 12, scale: 8, texts: { Hi: 'Hello' } } }, look: { exposure: 1.2 } });
	assert.deepStrictEqual(cleanEdits(undefined), {});
});

test('time maps through cuts and back', () => {
	const cuts = [[1, 2], [4, 4.5]];
	assert.deepStrictEqual([0.5, 1, 2.9, 3, 5].map(t => toSource(t, cuts)), [0.5, 2, 3.9, 4.5, 6.5]);
	assert.deepStrictEqual([0.5, 1.5, 3, 4.2, 6].map(t => Number(toEdited(t, cuts).toFixed(6))), [0.5, 1, 2, 3, 4.5]);
});

test('a film follows its edits, and is itself again when they are taken off', () => {
	const T = { hook: 0, turn: 2, end: 6 }, seen = [];
	const film = editable({ duration: 8, marks: T, seek: t => { seen.push([t, T.turn]); } }, {});
	film.seek(3);
	film.edit({ marks: { turn: 2.5 }, cuts: [[1, 2]] });
	film.seek(3);
	assert.deepStrictEqual([film.duration, film.marks], [7, { hook: 0, turn: 1.5, end: 5 }]);
	film.edit({});
	film.seek(3);
	assert.deepStrictEqual(seen, [[3, 2], [4, 2.5], [3, 2]]);
	assert.deepStrictEqual([film.duration, film.marks, T.turn], [8, T, 2]);
});

test('cut sound is shorter, joins without a step, and leaves the rest alone', () => {
	const rate = 1000, data = new Float32Array(3000).fill(1);
	const make = (channels, length) => { const own = Array.from({ length: channels }, () => new Float32Array(length)); return { length, sampleRate: rate, numberOfChannels: channels, getChannelData: c => own[c] }; };
	const buffer = { length: 3000, sampleRate: rate, numberOfChannels: 1, getChannelData: () => data };
	const out = editSound(buffer, { cuts: [[1, 2]] }, make).getChannelData(0);
	assert.strictEqual(out.length, 2000);
	assert.ok(out[999] < 0.1 && out[1000] < 0.1 && out[900] === 1 && out[1100] === 1);
	let step = 0;
	for (let i = 1; i < out.length; i++) { step = Math.max(step, Math.abs(out[i] - out[i - 1])); }
	assert.ok(step < 0.1);
	assert.strictEqual(editSound(buffer, {}, make), buffer);
});

test('edits read as plain sentences', () => {
	assert.deepStrictEqual(describeEdits({ marks: { turn: 2.5 }, layers: { 'text: Hi': { x: 4, texts: { Hi: 'Yo' } } }, volume: 0.5 }, { turn: 2 }), ['Beat "turn" moved from 2.00 s to 2.50 s', 'Hi: "Hi" now reads "Yo", moved by 4, 0 px', 'Sound at 50%']);
});
