/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { analyzeSound, findClicks, ISoundReport, judge } from '../../common/soundAnalysis.js';
import { gainOf, seededRandom, volumeGain } from '../../common/soundIdentity.js';
import { activeAssets, addAsset, appendLog, generationCost, ISoundAsset, ISoundLogEntry, parseAssets, parseLog, retireAsset, SOUND_LOG_LIMIT, SoundAssetDraft } from '../../common/soundLedger.js';
import { quietest, soundQuiet } from '../../common/soundQuiet.js';

suite('Volt sound: checks and ledger', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const rate = 48000;
	const tone = (seconds: number, make: (t: number) => number) => Float32Array.from({ length: seconds * rate }, (_, i) => make(i / rate));
	const sine = (frequency: number, level: number) => (t: number) => level * Math.sin(2 * Math.PI * frequency * t);

	test('loudness and true peak match the standard', async function () {
		this.timeout(60_000);
		// EBU Tech 3341, case 1: a 1 kHz stereo sine at -23 dBFS reads -23 LUFS.
		const signal = tone(20, sine(1000, gainOf(-23)));
		const report = await analyzeSound(signal, signal, rate);
		assert.ok(Math.abs(report.integrated + 23) < 0.1, `${report.integrated}`);
		assert.ok(Math.abs(report.shortTermMax + 23) < 0.1);
		// A sine at a quarter of the rate, 45 degrees off: its samples stop 3 dB short of its peak.
		const between = Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin(Math.PI / 2 * i + Math.PI / 4));
		assert.ok(Math.abs((await analyzeSound(between, between, rate)).truePeak - 20 * Math.log10(0.5)) < 0.4);
		// The quiet half is gated out.
		const half = Float32Array.from(signal, (value, i) => i > signal.length / 2 ? 0 : value);
		assert.ok(Math.abs((await analyzeSound(half, half, rate)).integrated + 23) < 0.3);
	});

	test('clicks are found, attacks and noise are not', function () {
		this.timeout(60_000);
		const music = tone(4, t => 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 523 * t));
		assert.deepStrictEqual(findClicks(music, rate), []);
		const cut = music.map((value, i) => i > rate * 2 ? value + 0.05 : value);
		assert.deepStrictEqual(findClicks(cut, rate).map(at => Math.round(at * 100) / 100), [2]);
		const struck = tone(4, t => t < 1 ? 0 : 0.3 * Math.sin(2 * Math.PI * 1800 * (t - 1)) * Math.exp(-(t - 1)) * Math.min(1, (t - 1) * 60));
		assert.deepStrictEqual(findClicks(struck, rate), []);
		const random = seededRandom(1);
		assert.deepStrictEqual(findClicks(tone(2, () => (random() - 0.5) * 0.1), rate), []);
	});

	test('loops, hollow mono, harshness, wrong notes and clipping are caught', async function () {
		this.timeout(60_000);
		const random = seededRandom(5);
		const melody = Array.from({ length: 120 }, () => 200 * Math.pow(2, Math.floor(random() * 24) / 12));
		const play = (note: (second: number) => number) => tone(90, t => 0.1 * Math.sin(2 * Math.PI * note(Math.floor(t)) * (t % 1)) * Math.sin(Math.PI * (t % 1)));
		const loop = play(second => melody[second % 15]), free = play(second => melody[second]);
		assert.ok((await analyzeSound(loop, loop, rate)).repetition > 0.97);
		assert.ok((await analyzeSound(free, free, rate)).repetition < 0.8);
		const wave = tone(8, sine(400, 0.1));
		assert.ok((await analyzeSound(wave, wave.map(value => -value), rate)).monoLoss > 20);
		const bright = tone(8, sine(3200, 0.1));
		assert.ok((await analyzeSound(bright, bright, rate)).harshness > -1);
		const off = tone(8, t => 0.1 * Math.sin(2 * Math.PI * 440 * t) + 0.05 * Math.sin(2 * Math.PI * 466.16 * t));
		const report = await analyzeSound(off, off, rate, { pitchClasses: () => [9, 2, 4] });
		assert.ok(Math.abs(report.outOfKey - 0.2) < 0.03, `${report.outOfKey}`);
		const hot = tone(4, t => Math.max(-1, Math.min(1, 1.5 * Math.sin(2 * Math.PI * 100 * t))));
		assert.ok((await analyzeSound(hot, hot, rate)).clipped > 1000);
	});

	test('a verdict names what is wrong, and is gentler with finished records', async function () {
		this.timeout(60_000);
		const wave = tone(12, sine(300, 0.9));
		const report = await analyzeSound(wave, wave, rate);
		assert.ok(judge(report).some(line => line.startsWith('loudness')));
		assert.deepStrictEqual(judge(report, { technicalOnly: true }), []);
		const silence = tone(12, () => 0);
		assert.deepStrictEqual(judge(await analyzeSound(silence, silence, rate), { technicalOnly: true }), ['silent']);
	});

	const report = { seconds: 60 } as ISoundReport;
	const draft = (id: string, hash: string, more: Partial<SoundAssetDraft> = {}): SoundAssetDraft => ({ id, title: id, source: 'library', license: 'CC0 1.0', hash, file: `${hash}.mp3`, seconds: 60, addedAt: 1, report, gain: 1, engine: '1', ...more });

	test('new versions never replace old ones, and nothing enters without a licence', () => {
		let assets: readonly ISoundAsset[] = [];
		assets = addAsset(assets, draft('rain', 'a')).assets;
		assets = addAsset(assets, draft('rain', 'b', { source: 'ai', prompt: 'rain', provider: 'lyria', costUsd: 0.1 })).assets;
		assert.deepStrictEqual(assets.map(asset => [asset.version, asset.hash]), [[1, 'a'], [2, 'b']]);
		assert.throws(() => addAsset(assets, draft('x', 'c', { license: ' ' })), /licence/);
		assert.throws(() => addAsset(assets, draft('x', 'a')), /already here/);
		assert.deepStrictEqual(activeAssets(assets).map(asset => asset.version), [2]);
		assets = retireAsset(assets, 'rain', 2);
		assert.deepStrictEqual(activeAssets(assets).map(asset => asset.version), [1]);
		assert.strictEqual(assets.length, 2, 'the record stays');
		assert.strictEqual(addAsset(assets, draft('rain', 'd')).added.version, 3);
		assert.strictEqual(generationCost(assets), 0.1);
		assert.deepStrictEqual(parseAssets(JSON.parse(JSON.stringify(assets))), assets);
		assert.deepStrictEqual(parseAssets([{ ...assets[0], file: '../../secrets' }, { ...assets[0], license: '' }, null, 3]), []);
	});

	test('the log is bounded, folds repeated failures and survives damage', () => {
		let log: readonly ISoundLogEntry[] = [];
		for (let i = 0; i < SOUND_LOG_LIMIT + 50; i++) { log = appendLog(log, { at: i, kind: 'scene', text: `${i}` }); }
		assert.strictEqual(log.length, SOUND_LOG_LIMIT);
		log = appendLog(appendLog(log, { at: 1000, kind: 'failure', text: 'no device' }), { at: 2000, kind: 'failure', text: 'no device' });
		assert.deepStrictEqual(log[log.length - 1], { at: 2000, kind: 'failure', text: 'no device', data: { times: 2 } });
		const dragged = [10, 20, 30].reduce((all, value, i) => appendLog(all, { at: 3000 + i, kind: 'preference', text: `volume = ${value}` }), log);
		assert.deepStrictEqual([dragged.length, dragged[dragged.length - 1].text], [SOUND_LOG_LIMIT, 'volume = 30']);
		assert.deepStrictEqual(parseLog(JSON.stringify(log)), log);
		assert.deepStrictEqual([parseLog('{'), parseLog('{}'), parseLog(undefined)], [[], [], []]);
	});

	test('the quietest request wins, and ends with its holder', () => {
		let changes = 0;
		disposables.add(soundQuiet.onDidChange(() => changes++));
		const under = soundQuiet.hold('under'), away = soundQuiet.hold('away');
		assert.strictEqual(soundQuiet.current, 'away');
		away.dispose();
		away.dispose();
		assert.strictEqual(soundQuiet.current, 'under');
		under.dispose();
		assert.deepStrictEqual([soundQuiet.current, changes, quietest([])], ['none', 4, 'none']);
	});

	test('volume is silent at zero, whole at a hundred and safe with nonsense', () => {
		assert.deepStrictEqual([volumeGain(0), volumeGain(100), volumeGain(500), volumeGain(NaN)], [0, 1, 1, 0]);
		assert.ok(volumeGain(50) > 0.2 && volumeGain(50) < 0.35);
	});
});
