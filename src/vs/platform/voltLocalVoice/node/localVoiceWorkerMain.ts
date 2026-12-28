/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'fs';
import { createRequire } from 'node:module';
import { VSBuffer } from '../../../base/common/buffer.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { ProxyChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Server as ChildProcessServer } from '../../../base/parts/ipc/node/ipc.cp.js';
import { Server as UtilityProcessServer } from '../../../base/parts/ipc/node/ipc.mp.js';
import { isUtilityProcess } from '../../../base/parts/sandbox/node/electronTypes.js';
import { lexiconSpeech, lexiconWords } from '../common/lexiconSpeech.js';
import { spokenCode } from '../common/spokenCode.js';
import { ILocalVoiceRequest, ILocalVoiceWorker, isLocalVoiceModel, LOCAL_VOICE_KEPT_TEXT, LOCAL_VOICE_MODELS, LOCAL_VOICE_WORKER_CHANNEL, localVoice, LocalVoiceModelId, trimSilence } from '../common/voltLocalVoice.js';

// The local voice process: started by VoltLocalVoiceService for a reading (a utility process on the
// desktop, a forked Node process in the agent server), stopped when idle.
// It loads the downloaded sherpa-onnx addon and one speech model (Kokoro holds about 500 MB).

interface ISherpaAudio {
	readonly samples: Float32Array;
	readonly sampleRate: number;
}

/** The addon at LOCAL_VOICE_RUNTIME_VERSION, as far as Volt uses it. */
interface ISherpaAddon {
	createOfflineTts(config: object): unknown;
	offlineTtsGenerateAsync(tts: unknown, request: object): Promise<ISherpaAudio>;
	offlineTtsGenerateWithConfig(tts: unknown, request: object): ISherpaAudio;
}

/** Supertonic's denoising steps: 5 is its makers' default; 10 is cleaner for about 100 ms more a sentence. */
const SUPERTONIC_STEPS = 10;
/** The steps on a machine too busy to keep ahead of the listener. */
const SUPERTONIC_BUSY_STEPS = 5;
/** Making speech took more than this share of its playing time: the machine is that busy (0.06 is usual). */
const BUSY_RATIO = 0.5;

/** Supertonic gains nothing worth its CPU from more threads; Kokoro, which barely keeps up, starts and stalls less with four. */
const THREADS: Record<LocalVoiceModelId, number> = { supertonic: 2, kokoro: 4 };

/** onnxruntime's threads otherwise spin while they wait for work: a fifth more CPU for the same speed. */
const SESSION_OPTIONS = 'SessionConfig.session.intra_op.allow_spinning=0\n';

class LocalVoiceEngine implements ILocalVoiceWorker {

	private loaded: { readonly addon: ISherpaAddon; readonly tts: unknown; readonly words: Set<string> | undefined } | undefined;
	private queue: Promise<unknown> = Promise.resolve();
	/** How long the last long piece took to make, as a share of its playing time. */
	private ratio = 0;

	constructor(
		private readonly runtimeDir: string,
		private readonly model: LocalVoiceModelId,
		private readonly modelDir: string,
		private readonly british: boolean,
	) { }

	/** The CPU provider with {@link SESSION_OPTIONS}, which sherpa-onnx reads from a file. */
	private provider(): string {
		const file = join(this.modelDir, '.session');
		// The runtime ends the process when it cannot open the file, so it only gets a path it can surely read.
		if (!/^[\x20-\x7e]+$/.test(file)) {
			return 'cpu';
		}
		try {
			writeFileSync(file, SESSION_OPTIONS);
			return `cpu:${file}`;
		} catch {
			return 'cpu';
		}
	}

	private load() {
		if (!this.loaded) {
			const addon = createRequire(import.meta.url)(join(this.runtimeDir, 'sherpa-onnx.node')) as ISherpaAddon;
			const common = { numThreads: THREADS[this.model], provider: this.provider(), debug: false };
			if (this.model === 'supertonic') {
				const file = (name: string) => join(this.modelDir, name);
				const tts = addon.createOfflineTts({
					model: {
						supertonic: {
							durationPredictor: file('duration_predictor.int8.onnx'),
							textEncoder: file('text_encoder.int8.onnx'),
							vectorEstimator: file('vector_estimator.int8.onnx'),
							vocoder: file('vocoder.int8.onnx'),
							ttsJson: file('tts.json'),
							unicodeIndexer: file('unicode_indexer.bin'),
							voiceStyle: file('voice.bin'),
						},
						...common,
					},
					maxNumSentences: 1,
				});
				this.loaded = { addon, tts, words: undefined };
			} else {
				const lexicon = join(this.modelDir, this.british ? 'lexicon-gb-en.txt' : 'lexicon-us-en.txt');
				const tts = addon.createOfflineTts({
					model: {
						kokoro: {
							model: join(this.modelDir, 'model.int8.onnx'),
							voices: join(this.modelDir, 'voices.bin'),
							tokens: join(this.modelDir, 'tokens.txt'),
							lexicon,
						},
						...common,
					},
					maxNumSentences: 1,
				});
				this.loaded = { addon, tts, words: lexiconWords(readFileSync(lexicon, 'utf8')) };
			}
		}
		return this.loaded;
	}

	warm(): Promise<void> {
		const result = this.queue.then(() => { this.load(); });
		this.queue = result.catch(() => undefined);
		return result;
	}

	synthesize(request: ILocalVoiceRequest): Promise<VSBuffer> {
		const result = this.queue.then(() => this.generate(request));
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async generate(request: ILocalVoiceRequest): Promise<VSBuffer> {
		const voice = localVoice(request.voice);
		if (!voice || voice.model !== this.model) {
			throw new Error(`Unknown voice ${request.voice}`);
		}
		const { addon, tts, words } = this.load();
		// File names, paths and code are put the way a developer says them; then Kokoro, which speaks
		// only its dictionary's words, gets everything else rewritten into those.
		const spoken = spokenCode(request.text);
		const text = words ? lexiconSpeech(spoken, word => words.has(word)) : spoken;
		if (!text) {
			return VSBuffer.alloc(0);
		}
		const speed = Math.max(0.5, Math.min(2, request.speed || 1));
		let audio: ISherpaAudio;
		if (this.model === 'supertonic') {
			// Short lines are kept on disk, so they are always made at full quality.
			const long = request.text.length > LOCAL_VOICE_KEPT_TEXT;
			const numSteps = long && this.ratio > BUSY_RATIO ? SUPERTONIC_BUSY_STEPS : SUPERTONIC_STEPS;
			const start = performance.now();
			audio = addon.offlineTtsGenerateWithConfig(tts, { text, generationConfig: { sid: voice.speaker, speed, numSteps, extra: { lang: 'en' } }, enableExternalBuffer: false });
			if (long) {
				// As if made in full, so the fewer steps do not talk themselves out of being needed.
				this.ratio = (performance.now() - start) / 1000 / (audio.samples.length / audio.sampleRate) * SUPERTONIC_STEPS / numSteps;
			}
		} else {
			audio = await addon.offlineTtsGenerateAsync(tts, { text, sid: voice.speaker, speed, enableExternalBuffer: false });
		}
		const expected = LOCAL_VOICE_MODELS[this.model].sampleRate;
		if (audio.sampleRate !== expected) {
			throw new Error(`The model speaks at ${audio.sampleRate} Hz, not ${expected}`);
		}
		const samples = trimSilence(audio.samples, audio.sampleRate);
		return VSBuffer.wrap(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
	}
}

const runtimeDir = process.env['VOLT_LOCAL_VOICE_RUNTIME'];
const modelDir = process.env['VOLT_LOCAL_VOICE_MODEL'];
const model = process.env['VOLT_LOCAL_VOICE_MODEL_ID'];
if (!runtimeDir || !modelDir || !isLocalVoiceModel(model)) {
	throw new Error('VOLT_LOCAL_VOICE_RUNTIME, VOLT_LOCAL_VOICE_MODEL and VOLT_LOCAL_VOICE_MODEL_ID must be set');
}

const server = isUtilityProcess(process) ? new UtilityProcessServer() : new ChildProcessServer(LOCAL_VOICE_WORKER_CHANNEL);
server.registerChannel(LOCAL_VOICE_WORKER_CHANNEL, ProxyChannel.fromService(new LocalVoiceEngine(runtimeDir, model, modelDir, process.env['VOLT_LOCAL_VOICE_ACCENT'] === 'gb'), new DisposableStore()));
