/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { bufferToStream, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { judge } from '../../common/soundAnalysis.js';
import { SOUND_IDENTITY, soundscape } from '../../common/soundIdentity.js';
import { ISoundLogEntry } from '../../common/soundLedger.js';
import { SoundAssets } from '../../browser/soundAssets.js';
import { IEngineWish, SoundEngine } from '../../browser/soundEngine.js';
import { MUSIC_PROVIDERS } from '../../browser/soundProviders.js';
import { encodeWav, renderSound, sceneTarget } from '../../browser/soundRender.js';
import { SoundWindows } from '../../browser/soundWindows.js';

suite('Volt sound: engine', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('a short performance with a cue and a change of soundscape passes the checks', async function () {
		this.timeout(120_000);
		const { target } = SOUND_IDENTITY.loudness;
		let cued = false;
		const { report, sections } = await renderSound({
			seconds: 40, scape: soundscape('daylight'), seed: 11, target: at => sceneTarget(at < 20 ? 'writing' : 'parallel'),
			cues: at => at >= 12 && !cued ? (cued = true, [{ kind: 'finished', level: 1 }]) : [],
			before: (at, performer) => { if (at === 24) { performer.setSoundscape(soundscape('dusk')); } },
		});
		assert.deepStrictEqual(judge(report, { integrated: [target - 6, target + 3] }), []);
		assert.ok(sections.some(entry => entry.scape.id === 'dusk'));
	});

	test('one window plays at a time and the next takes over', async () => {
		const name = `volt-sound-test-${Date.now()}`;
		const first = new SoundWindows<string>(mainWindow, name), second = disposables.add(new SoundWindows<string>(mainWindow, name));
		const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) { await timeout(10); } };
		const heard: string[] = [];
		disposables.add(second.onDidReceive(message => heard.push(message)));
		await until(() => first.leads);
		first.send('hello');
		await until(() => heard.length > 0);
		assert.deepStrictEqual([first.leads, second.leads, heard], [true, false, ['hello']]);
		first.dispose();
		await until(() => second.leads);
		assert.deepStrictEqual([first.leads, second.leads], [false, true]);
	});

	test('a machine without working audio is given up on quietly, and play tries again', async function () {
		this.timeout(20_000);
		let made = 0;
		const notes: string[] = [];
		const broken = new Proxy(mainWindow, { get: (target, key) => key === 'AudioContext' ? class { constructor() { made++; throw new Error('no device'); } } : typeof Reflect.get(target, key) === 'function' ? (Reflect.get(target, key) as Function).bind(target) : Reflect.get(target, key) });
		const engine = disposables.add(new SoundEngine(broken as typeof mainWindow, { onSection: () => { }, onNote: (_kind, text) => notes.push(text) }));
		const wish: IEngineWish = { music: true, cues: true, musicVolume: 0, cueVolume: 0, quiet: 'none', scape: soundscape('daylight'), tracks: [] };
		for (let i = 0; i < 6; i++) { engine.update(wish, sceneTarget('idle')); }
		assert.deepStrictEqual([engine.state, made, notes[notes.length - 1]], ['failed', 4, 'Stopped after repeated failures']);
		engine.cue({ kind: 'finished', session: 's', at: 0, level: 1 });
		assert.strictEqual(made, 4);
		engine.forgive();
		engine.update({ ...wish, music: false }, sceneTarget('idle'));
		assert.deepStrictEqual([engine.state, made], ['off', 4], 'nothing is opened while there is nothing to play');
	});

	/** Twelve seconds of a plain chord, as a file. */
	function wav(frequency: number): VSBuffer {
		const buffer = new AudioBuffer({ length: 48000 * 12, sampleRate: 48000, numberOfChannels: 2 });
		for (const channel of [0, 1]) { buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => 0.2 * Math.sin(2 * Math.PI * frequency * i / 48000)), channel); }
		return VSBuffer.wrap(encodeWav(buffer));
	}

	function setup(answer: (options: IRequestOptions) => { readonly status: number; readonly body: VSBuffer }) {
		const files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		const asked: IRequestOptions[] = [], log: Omit<ISoundLogEntry, 'at'>[] = [];
		const requests = {
			request: async (options: IRequestOptions): Promise<IRequestContext> => {
				asked.push(options);
				const { status, body } = answer(options);
				return { res: { headers: {}, statusCode: status }, stream: bufferToStream(body) };
			}
		} as unknown as IRequestService;
		const folder = URI.from({ scheme: Schemas.inMemory, path: '/sound' });
		const create = () => disposables.add(new SoundAssets(folder, entry => log.push(entry), files, requests, secrets));
		const secrets = new TestSecretStorageService();
		return { files, asked, log, folder, assets: create(), create };
	}

	test('a file comes in with its licence, levelled, and is there after a restart', async () => {
		const { files, assets, create, asked, folder, log } = setup(() => assert.fail('no network'));
		const file = joinPath(folder, 'in', 'My Chord.wav');
		await files.writeFile(file, wav(300));
		await assert.rejects(assets.importFile(file, ' ', undefined), /licence/);
		await assert.rejects(assets.importFile(joinPath(folder, 'in', 'notes.txt'), 'CC0', undefined), /not an audio file/);
		const added = await assets.importFile(file, 'CC BY 4.0', 'Someone');
		assert.deepStrictEqual([added.id, added.version, added.license, added.attribution, added.seconds], ['my-chord', 1, 'CC BY 4.0', 'Someone', 12]);
		assert.ok(Math.abs(20 * Math.log10(added.gain) + added.report.integrated - SOUND_IDENTITY.loudness.target) < 0.1);
		const again = create(), tracks = await again.tracks('library');
		assert.deepStrictEqual(log.filter(entry => entry.kind === 'failure'), []);
		assert.deepStrictEqual([again.assets.length, tracks.length, Math.round(tracks[0].buffer.duration), asked.length], [1, 1, 12, 0]);
		await again.remove(again.assets[0]);
		assert.deepStrictEqual([again.assets[0].retired, (await again.tracks('library')).length], [true, 0]);
	});

	test('providers are asked as their documentation says, and nothing is sent without a key', async () => {
		const [elevenlabs, lyria] = MUSIC_PROVIDERS;
		const { assets, asked, log } = setup(options => ({ status: 200, body: options.url!.includes('elevenlabs') ? wav(330) : VSBuffer.fromString(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'plan' }, { inlineData: { mimeType: 'audio/wav', data: encodeBase64(wav(440)) } }] } }] })) }));
		const request = { prompt: 'calm', seconds: 60 };
		await assert.rejects(assets.generate(elevenlabs, request, 'Calm', CancellationToken.None), /API key/);
		assert.strictEqual(asked.length, 0);
		await assets.setKey(elevenlabs, 'key-1');
		await assets.setKey(lyria, 'key-2');
		const one = await assets.generate(elevenlabs, request, 'Calm', CancellationToken.None), two = await assets.generate(lyria, request, 'Calm', CancellationToken.None);
		assert.deepStrictEqual([one, two].map(asset => [asset.version, asset.provider, asset.model, asset.costUsd, asset.prompt]), [[1, 'elevenlabs', 'music_v2', 0.15, 'calm'], [2, 'lyria', 'lyria-4', 0.1, 'calm']]);
		assert.deepStrictEqual(asked.map(options => [options.type, options.url, options.headers!['xi-api-key'] ?? options.headers!['x-goog-api-key']]), [
			['POST', 'https://api.elevenlabs.io/v1/music?output_format=mp3_48000_192', 'key-1'],
			['POST', 'https://generativelanguage.googleapis.com/v1beta/models/lyria-4:generateContent', 'key-2'],
		]);
		assert.deepStrictEqual(JSON.parse(asked[0].data!), { prompt: 'calm', music_length_ms: 60000, model_id: 'music_v2', force_instrumental: true });
		assert.ok(!JSON.stringify(log).includes('key-'), 'keys stay out of the log');
	});

	test('a refusal and a broken answer are reported and store nothing', async () => {
		const [elevenlabs, lyria] = MUSIC_PROVIDERS;
		const { assets, log } = setup(options => options.url!.includes('elevenlabs') ? { status: 401, body: VSBuffer.fromString('{"detail":{"message":"Invalid API key"}}') } : { status: 200, body: VSBuffer.fromString('{"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}') });
		await assets.setKey(elevenlabs, 'k');
		await assets.setKey(lyria, 'k');
		await assert.rejects(assets.generate(elevenlabs, { prompt: 'x', seconds: 60 }, 'X', CancellationToken.None), /401: Invalid API key/);
		await assert.rejects(assets.generate(lyria, { prompt: 'x', seconds: 60 }, 'X', CancellationToken.None), /PROHIBITED_CONTENT/);
		assert.deepStrictEqual([assets.assets.length, log.filter(entry => entry.kind === 'failure').length], [0, 2]);
	});
});
