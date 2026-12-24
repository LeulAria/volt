/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { SpeechTurnDetector } from '../../common/speechTurnDetector.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { pcm16Bytes, rmsLevel, SpeechGate, transcriptionUrl, wavFromPcm16 } from '../../common/voltSpeech.js';

suite('Volt speech', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('float samples become clamped 16-bit little-endian PCM', () => {
		const bytes = pcm16Bytes(new Float32Array([0, 1, -1, 2, -2, 0.5]));
		const view = new DataView(bytes.buffer);
		assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(i => view.getInt16(i * 2, true)), [0, 32767, -32768, 32767, -32768, 16384]);
	});

	test('the level of a block is its RMS, 0 for silence', () => {
		assert.strictEqual(rmsLevel(new Float32Array(0)), 0);
		assert.strictEqual(rmsLevel(new Float32Array([0, 0, 0, 0])), 0);
		assert.strictEqual(rmsLevel(new Float32Array([0.5, -0.5, 0.5, -0.5])), 0.5);
		assert.strictEqual(rmsLevel(new Float32Array([3, 3])), 1);
	});

	test('a WAV file wraps the PCM with a 44-byte header at the given rate', () => {
		const pcm = new Uint8Array([1, 2, 3, 4]);
		const wav = wavFromPcm16(pcm, 16000);
		const view = new DataView(wav.buffer);
		const text = (offset: number, length: number) => String.fromCharCode(...wav.subarray(offset, offset + length));
		assert.strictEqual(wav.byteLength, 48);
		assert.strictEqual(text(0, 4), 'RIFF');
		assert.strictEqual(view.getUint32(4, true), 40);
		assert.strictEqual(text(8, 4), 'WAVE');
		assert.strictEqual(view.getUint16(20, true), 1);
		assert.strictEqual(view.getUint16(22, true), 1);
		assert.strictEqual(view.getUint32(24, true), 16000);
		assert.strictEqual(view.getUint32(28, true), 32000);
		assert.strictEqual(view.getUint16(34, true), 16);
		assert.strictEqual(text(36, 4), 'data');
		assert.strictEqual(view.getUint32(40, true), 4);
		assert.deepStrictEqual([...wav.subarray(44)], [1, 2, 3, 4]);
	});

	test('the transcription endpoint is the base URL plus /audio/transcriptions', () => {
		assert.strictEqual(transcriptionUrl('http://localhost:8000/v1'), 'http://localhost:8000/v1/audio/transcriptions');
		assert.strictEqual(transcriptionUrl(' https://api.example.com/v1/// '), 'https://api.example.com/v1/audio/transcriptions');
		assert.strictEqual(transcriptionUrl('http://localhost:9000'), 'http://localhost:9000/audio/transcriptions');
		assert.throws(() => transcriptionUrl('file:///etc/passwd'), /http or https/);
		assert.throws(() => transcriptionUrl('not a url'));
	});

	test('the turn detector is in speech from the first loud block until a long enough pause', () => {
		const detector = new SpeechTurnDetector();
		assert.strictEqual(detector.inSpeech, false);
		detector.push(0.001, 128);
		assert.strictEqual(detector.inSpeech, false);
		detector.push(0.2, 128);
		assert.strictEqual(detector.inSpeech, true);
		assert.strictEqual(detector.hasSpeech, false, 'one block is not yet an utterance');
		detector.push(0.001, 256);
		assert.strictEqual(detector.inSpeech, true, 'a short gap between words');
		detector.push(0.001, 512);
		assert.strictEqual(detector.inSpeech, false, 'the pause ended it');
		detector.reset();
		assert.strictEqual(detector.inSpeech, false);
	});

	test('the speech gate passes voice and a short hangover, never silence', () => {
		const gate = new SpeechGate();
		assert.strictEqual(gate.push(0.001, 128), 'silence');
		assert.strictEqual(gate.heardVoice, false);
		assert.strictEqual(gate.push(0.05, 128), 'voice');
		assert.strictEqual(gate.heardVoice, true);
		assert.strictEqual(gate.push(0.001, 128), 'hangover');
		const decisions = Array.from({ length: 10 }, () => gate.push(0.001, 128));
		assert.strictEqual(decisions[decisions.length - 1], 'silence');
		assert.strictEqual(gate.silentMs, 128 * 11);
		assert.strictEqual(gate.push(0.05, 128), 'voice');
		assert.strictEqual(gate.silentMs, 0);
	});

	test('the speech gate keeps every word of a long, quiet, unbroken stretch of speech', () => {
		for (const level of [0.05, 0.02, 0.01]) {
			const gate = new SpeechGate();
			for (let block = 0; block < 1000; block++) {
				// A syllable-by-syllable level, with a dip to the room between words every second or so.
				const rms = block % 8 === 7 ? 0.0015 : level * (0.6 + 0.4 * Math.abs(Math.sin(block)));
				assert.notStrictEqual(gate.push(rms, 128), 'silence', `level ${level}, block ${block}`);
			}
		}
	});

	test('the speech gate learns a steady noise as the room', () => {
		const gate = new SpeechGate();
		for (let ms = 0; ms < 12_000; ms += 128) {
			gate.push(0.008, 128);
		}
		assert.strictEqual(gate.push(0.008, 128), 'silence');
		assert.strictEqual(gate.push(0.03, 128), 'voice');
	});

	test('the speech gate counts two minutes of a silent room', () => {
		const gate = new SpeechGate();
		for (let ms = 0; ms < 120_000; ms += 128) {
			assert.strictEqual(gate.push(0.002 + (ms % 3) * 0.0005, 128), 'silence');
		}
		assert.ok(gate.silentMs >= 120_000);
		assert.strictEqual(gate.heardVoice, false);
	});
});
