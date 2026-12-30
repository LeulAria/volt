/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { ILocalVoiceDownload, ILocalVoiceModel, ILocalVoiceRequest, ILocalVoiceState, LOCAL_VOICE_MODELS, LOCAL_VOICE_RUNTIME_VERSION, LocalVoiceModelId } from '../../common/voltLocalVoice.js';
import { localVoiceEngineBinary } from '../../node/voltLocalVoiceNodeHost.js';
import { assertIntegrity, ILocalVoiceEngine, ILocalVoiceHost, VoltLocalVoiceService } from '../../node/voltLocalVoiceService.js';

interface IFakeEngine {
	readonly env: Record<string, string | undefined>;
	readonly requests: ILocalVoiceRequest[];
	readonly exit: Emitter<string>;
	disposed: boolean;
}

/** A host whose downloads come from `files` and whose engines answer with four bytes a character. */
function fakeHost(files: Map<string, Uint8Array> = new Map()): ILocalVoiceHost & { readonly engines: IFakeEngine[]; readonly fetched: string[] } {
	const engines: IFakeEngine[] = [];
	const fetched: string[] = [];
	return {
		engines,
		fetched,
		fetch: async url => {
			fetched.push(url);
			const body = files.get(url);
			return body ? new Response(body as BodyInit, { status: 200 }) : new Response('no', { status: 404, statusText: 'Not Found' });
		},
		startEngine: (env): ILocalVoiceEngine => {
			const engine: IFakeEngine = { env, requests: [], exit: new Emitter<string>(), disposed: false };
			engines.push(engine);
			return {
				service: {
					warm: async () => { },
					synthesize: async request => {
						engine.requests.push(request);
						return VSBuffer.alloc(request.text.length * 4);
					},
				},
				onDidExit: engine.exit.event,
				dispose: () => {
					engine.disposed = true;
					engine.exit.dispose();
				},
			};
		},
	};
}

function download(url: string, body: Uint8Array): ILocalVoiceDownload {
	return { url, bytes: body.byteLength, integrity: `sha256-${createHash('sha256').update(body).digest('hex')}` };
}

suite('Volt local voice service', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let root: string;
	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-local-voice-test-'));
		root = join(dir, 'voices');
	});
	teardown(() => fs.rm(dir, { recursive: true, force: true }));

	const runtime: ILocalVoiceDownload = { url: 'https://voices.test/runtime.tgz', bytes: 1, integrity: 'sha256-00' };
	const runtimeDir = () => join(root, `sherpa-onnx-${LOCAL_VOICE_RUNTIME_VERSION}-${process.platform}-${process.arch}`);

	/** A voices folder as a finished download leaves it. */
	async function installed(...models: LocalVoiceModelId[]): Promise<void> {
		await fs.mkdir(runtimeDir(), { recursive: true });
		await fs.writeFile(join(runtimeDir(), 'sherpa-onnx.node'), '');
		for (const model of models) {
			const folder = join(root, LOCAL_VOICE_MODELS[model].folder);
			await fs.mkdir(folder, { recursive: true });
			await fs.writeFile(join(folder, LOCAL_VOICE_MODELS[model].probe), '');
			await fs.writeFile(join(folder, '.installed'), '');
		}
	}

	function create(host: ILocalVoiceHost, options: { models?: Record<LocalVoiceModelId, ILocalVoiceModel>; runtime?: ILocalVoiceDownload } = {}): VoltLocalVoiceService {
		return disposables.add(new VoltLocalVoiceService(host, new NullLogService(), { root, runtime, ...options }));
	}

	test('nothing is there until it is downloaded, and a finished download is found', async () => {
		assert.deepStrictEqual((await create(fakeHost()).getStates()).map(state => [state.model, state.status, state.totalBytes]), [
			['supertonic', 'absent', LOCAL_VOICE_MODELS.supertonic.bytes + 1],
			['kokoro', 'absent', LOCAL_VOICE_MODELS.kokoro.bytes + 1],
		]);
		await installed('kokoro');
		assert.deepStrictEqual((await create(fakeHost()).getStates()).map(state => [state.model, state.status, state.totalBytes]), [
			['supertonic', 'absent', LOCAL_VOICE_MODELS.supertonic.bytes],
			['kokoro', 'ready', LOCAL_VOICE_MODELS.kokoro.bytes],
		]);
	});

	test('a voice that is not downloaded does not start the engine', async () => {
		const host = fakeHost();
		const service = create(host);
		await assert.rejects(service.synthesize({ voice: 'supertonic:f1', text: 'Hello', speed: 1 }), /not downloaded/);
		await assert.rejects(service.synthesize({ voice: 'nobody', text: 'Hello', speed: 1 }), /Unknown voice/);
		await service.warm('supertonic:f1');
		assert.strictEqual(host.engines.length, 0);
	});

	test('a sentence is made once, and a short one is kept on disk for the next start', async () => {
		await installed('supertonic');
		const host = fakeHost();
		const service = create(host);
		const [first, again] = await Promise.all([service.synthesize({ voice: 'supertonic:f1', text: ' Hello there ', speed: 1 }), service.synthesize({ voice: 'supertonic:f1', text: 'Hello there', speed: 1 })]);
		assert.strictEqual(first.byteLength, 'Hello there'.length * 4);
		assert.strictEqual(again, first);
		assert.strictEqual(await service.synthesize({ voice: 'supertonic:f1', text: 'Hello there', speed: 1 }), first);
		assert.deepStrictEqual(host.engines.map(engine => engine.requests.map(request => request.text)), [['Hello there']]);
		assert.strictEqual(host.engines[0].env['VOLT_LOCAL_VOICE_MODEL'], join(root, LOCAL_VOICE_MODELS.supertonic.folder));
		assert.strictEqual(host.engines[0].env['VOLT_LOCAL_VOICE_RUNTIME'], runtimeDir());

		// Another voice or speed is another sentence.
		await service.synthesize({ voice: 'supertonic:m1', text: 'Hello there', speed: 1 });
		await service.synthesize({ voice: 'supertonic:f1', text: 'Hello there', speed: 1.5 });
		assert.strictEqual(host.engines[0].requests.length, 3);

		const kept = join(root, LOCAL_VOICE_MODELS.supertonic.folder, '.spoken');
		for (let i = 0; i < 200 && (await fs.readdir(kept).catch(() => [])).length < 3; i++) {
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		const restarted = fakeHost();
		const audio = await create(restarted).synthesize({ voice: 'supertonic:f1', text: 'Hello there', speed: 1 });
		assert.strictEqual(audio.byteLength, first.byteLength);
		assert.strictEqual(restarted.engines.length, 0);
	});

	test('one engine at a time: another model or accent restarts it, and one that went is started again', async () => {
		await installed('supertonic', 'kokoro');
		const host = fakeHost();
		const service = create(host);
		await service.synthesize({ voice: 'kokoro:af_heart', text: 'One', speed: 1 });
		await service.synthesize({ voice: 'kokoro:am_adam', text: 'Two', speed: 1 });
		assert.strictEqual(host.engines.length, 1);
		await service.synthesize({ voice: 'kokoro:bf_emma', text: 'Three', speed: 1 });
		assert.strictEqual(host.engines.length, 2);
		assert.deepStrictEqual([host.engines[0].disposed, host.engines[1].env['VOLT_LOCAL_VOICE_ACCENT']], [true, 'gb']);
		await service.synthesize({ voice: 'supertonic:f1', text: 'Four', speed: 1 });
		assert.deepStrictEqual([host.engines.length, host.engines[1].disposed, host.engines[2].env['VOLT_LOCAL_VOICE_MODEL_ID']], [3, true, 'supertonic']);

		host.engines[2].exit.fire('exited with code 1');
		assert.strictEqual(host.engines[2].disposed, true);
		await service.synthesize({ voice: 'supertonic:f1', text: 'Five', speed: 1 });
		assert.strictEqual(host.engines.length, 4);

		service.dispose();
		assert.strictEqual(host.engines[3].disposed, true);
	});

	test('removing the last voice removes the runtime with it', async () => {
		await installed('supertonic', 'kokoro');
		const host = fakeHost();
		const service = create(host);
		const seen: ILocalVoiceState[] = [];
		disposables.add(service.onDidChangeState(state => seen.push(state)));
		await service.synthesize({ voice: 'kokoro:af_heart', text: 'One', speed: 1 });
		await service.remove('kokoro');
		assert.strictEqual(host.engines[0].disposed, true);
		assert.deepStrictEqual(seen.map(state => [state.model, state.status]), [['kokoro', 'absent'], ['kokoro', 'absent']]);
		await fs.access(join(runtimeDir(), 'sherpa-onnx.node'));
		await service.remove('supertonic');
		await assert.rejects(fs.access(runtimeDir()));
		assert.deepStrictEqual((await service.getStates()).map(state => state.status), ['absent', 'absent']);
	});

	test('a download that is not the expected file installs nothing', async () => {
		const body = new Uint8Array(2048).fill(7);
		const host = fakeHost(new Map([['https://voices.test/runtime.tgz', body], ['https://voices.test/short.tgz', body.subarray(0, 100)]]));
		const wrongChecksum = { ...download('https://voices.test/runtime.tgz', body), integrity: `sha256-${'0'.repeat(64)}` };
		const service = create(host, { runtime: wrongChecksum });
		const seen: ILocalVoiceState[] = [];
		disposables.add(service.onDidChangeState(state => seen.push(state)));
		await assert.rejects(service.install('supertonic'), /checksum differs/);
		assert.deepStrictEqual([seen[0].status, seen[0].receivedBytes, seen.at(-1)!.status], ['downloading', 0, 'absent']);
		assert.match(seen.at(-1)!.error ?? '', /checksum differs/);
		// Only the runtime was asked for: the model is not fetched after a bad runtime.
		assert.deepStrictEqual(host.fetched, ['https://voices.test/runtime.tgz']);

		await assert.rejects(create(host, { runtime: { ...wrongChecksum, url: 'https://voices.test/short.tgz' } }).install('supertonic'), /100 bytes, not 2048/);
		await assert.rejects(create(host, { runtime: { ...wrongChecksum, url: 'https://voices.test/missing.tgz' } }).install('supertonic'), /could not be downloaded \(404 Not Found\)/);
		assert.deepStrictEqual(await fs.readdir(root), []);
	});

	(isWindows ? test.skip : test)('a download is checked, unpacked and ready, and the second model reuses the runtime', async () => {
		const src = join(dir, 'src');
		await fs.mkdir(join(src, 'package'), { recursive: true });
		await fs.writeFile(join(src, 'package', 'sherpa-onnx.node'), 'addon');
		execFileSync('tar', ['-czf', join(src, 'runtime.tgz'), '-C', src, 'package']);
		const models = {} as Record<LocalVoiceModelId, ILocalVoiceModel>;
		const files = new Map<string, Uint8Array>();
		for (const id of ['supertonic', 'kokoro'] as const) {
			const folder = `${id}-test`;
			await fs.mkdir(join(src, folder, 'espeak-ng-data'), { recursive: true });
			await fs.writeFile(join(src, folder, 'model.onnx'), id);
			await fs.writeFile(join(src, folder, 'espeak-ng-data', 'unused'), '');
			execFileSync('tar', ['-cjf', join(src, `${id}.tar.bz2`), '-C', src, folder]);
			const body = await fs.readFile(join(src, `${id}.tar.bz2`));
			files.set(`https://voices.test/${id}.tar.bz2`, body);
			models[id] = { ...LOCAL_VOICE_MODELS[id], ...download(`https://voices.test/${id}.tar.bz2`, body), folder, probe: 'model.onnx' };
		}
		const runtimeBody = await fs.readFile(join(src, 'runtime.tgz'));
		files.set('https://voices.test/runtime.tgz', runtimeBody);
		const host = fakeHost(files);
		const options = { models, runtime: download('https://voices.test/runtime.tgz', runtimeBody) };
		const service = create(host, options);
		const seen: ILocalVoiceState[] = [];
		disposables.add(service.onDidChangeState(state => seen.push(state)));

		await service.install('supertonic');
		assert.deepStrictEqual(host.fetched, ['https://voices.test/runtime.tgz', 'https://voices.test/supertonic.tar.bz2']);
		assert.strictEqual(seen[0].totalBytes, runtimeBody.byteLength + models.supertonic.bytes);
		assert.deepStrictEqual(seen.filter(state => state.model === 'supertonic' && state.status !== 'downloading').map(state => state.status), ['installing', 'ready']);
		// The other model's download got smaller by the runtime.
		assert.deepStrictEqual(seen.at(-1), { model: 'kokoro', status: 'absent', totalBytes: models.kokoro.bytes });
		assert.strictEqual(await fs.readFile(join(runtimeDir(), 'sherpa-onnx.node'), 'utf8'), 'addon');
		assert.deepStrictEqual((await fs.readdir(join(root, 'supertonic-test'))).sort(), ['.installed', 'model.onnx']);
		assert.deepStrictEqual((await fs.readdir(root)).filter(name => name.startsWith('.download-')), []);

		await service.install('kokoro');
		await service.install('kokoro');
		assert.deepStrictEqual(host.fetched.slice(2), ['https://voices.test/kokoro.tar.bz2']);
		assert.deepStrictEqual((await create(fakeHost(), options).getStates()).map(state => state.status), ['ready', 'ready']);
		assert.strictEqual((await service.synthesize({ voice: 'kokoro:af_heart', text: 'Hi', speed: 1 })).byteLength, 8);
	});

	test('checksums: sha256 as hex, npm\'s sha512 as base64', () => {
		const sha256 = createHash('sha256').update('a').digest();
		const sha512 = createHash('sha512').update('a').digest();
		assertIntegrity(`sha256-${sha256.toString('hex')}`, sha256, 'It');
		assertIntegrity(`sha512-${sha512.toString('base64')}`, sha512, 'It');
		assert.throws(() => assertIntegrity(`sha512-${sha512.toString('base64')}`, createHash('sha512').update('b').digest(), 'It'), /It is not the file Volt expects/);
	});

	test('the engine runs in the macOS app\'s plugin helper, which may load the downloaded addon', () => {
		const app = '/Applications/Volt.app/Contents';
		const helper = `${app}/Frameworks/Volt Helper (Plugin).app/Contents/MacOS/Volt Helper (Plugin)`;
		assert.strictEqual(localVoiceEngineBinary(`${app}/MacOS/Volt`, 'darwin', path => path === helper), helper);
		assert.strictEqual(localVoiceEngineBinary(`${app}/MacOS/Volt`, 'darwin', () => false), `${app}/MacOS/Volt`);
		assert.strictEqual(localVoiceEngineBinary('/usr/local/bin/node', 'darwin', () => true), '/usr/local/bin/node');
		assert.strictEqual(localVoiceEngineBinary('/opt/volt/volt', 'linux', () => true), '/opt/volt/volt');
	});
});
