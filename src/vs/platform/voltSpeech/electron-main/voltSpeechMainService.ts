/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import { createHash } from 'crypto';
import { systemPreferences } from 'electron';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILifecycleMainService, LifecycleMainPhase } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltSpeechEndpoint, IVoltSpeechEvent, IVoltSpeechService, IVoltSpeechStartOptions, transcriptionUrl, VoltSpeechEngine, VOLT_SPEECH_SAMPLE_RATE, wavFromPcm16 } from '../common/voltSpeech.js';
import { childEnvFromHost } from '../../voltHelpers/common/childEnv.js';
import { HelperRefusedError, helperIntegrity } from '../../voltHelpers/node/helperIntegrity.js';
import { VOLT_SPEECH_HELPER_INFO_PLIST, VOLT_SPEECH_HELPER_SOURCE } from './voltSpeechHelper.js';

/** The speech helper's id in `out/volt-helpers-manifest.json`. */
const SPEECH_HELPER_ID = 'speech';

const ENDPOINT_TIMEOUT_MS = 120_000;
/** The helper waits two minutes for an answer to the speech prompt. */
const AUTHORIZE_TIMEOUT_MS = 150_000;
/** `SFSpeechRecognizerAuthorizationStatus` raw values, named like Electron's media access states. */
const SPEECH_AUTHORIZATION = ['not-determined', 'denied', 'restricted', 'authorized'];

interface IHelperProbe {
	readonly onDevice: boolean;
	readonly available: boolean;
}

/** A helper that ended this soon with nothing heard was refused by the recognizer; its audio is heard again. */
const QUICK_FAILURE_MS = 2_000;
/** Helpers in a row refused with nothing heard before the dictation gives up; the waits between them add up to 8 seconds. */
const MAX_FRUITLESS_RESTARTS = 5;
/** After `stop` the user waits for the transcript, so a refused helper is tried again only briefly. */
const MAX_RESTARTS_AFTER_STOP = 2;
const RESTART_DELAY_MS = 250;
/**
 * Apple's service hears about a minute of audio per request and drops the rest without a word, so a
 * dictation changes to a new helper before that: in a pause once past the first mark, between two
 * words past the second, anywhere at the last.
 */
const HANDOVER_AT_PAUSE_MS = 40_000;
const HANDOVER_AT_GAP_MS = 50_000;
const HANDOVER_MS = 56_000;
const HANDOVER_PAUSE_MS = 250;
/** A block this much softer than the helper's average is a pause. */
const HANDOVER_QUIET_FACTOR = 0.25;
/** A helper asked for its last words that stays silent this long is replaced with what it showed. */
const HANDOVER_TIMEOUT_MS = 6_000;
const PCM_BYTES_PER_MS = VOLT_SPEECH_SAMPLE_RATE * 2 / 1000;

interface IAppleSession {
	readonly kind: 'apple';
	readonly args: readonly string[];
	readonly helper: string;
	/** The running helper; undefined between one that ended by itself and the next. */
	child: ChildProcessWithoutNullStreams | undefined;
	/** What earlier helpers of this dictation heard; the running one's text comes after it. */
	committed: string;
	/** Everything heard so far. */
	partial: string;
	/** Audio the running helper got before it heard anything, or that waits for the next helper. */
	unheard: Buffer[];
	childStartedAt: number;
	fruitless: number;
	/** The wait before the next helper, or for the last words of one that is being replaced. */
	restartTimer: ReturnType<typeof setTimeout> | undefined;
	/** The running helper got its last audio and owes its `final`; new audio waits in `unheard`. */
	handingOver: boolean;
	/** Audio the running helper got, the sum of its blocks' levels weighted by time, and the pause it is in. */
	audioMs: number;
	levelMs: number;
	quietMs: number;
	/** Something louder than a pause is in `unheard` since the handover began. */
	unheardVoice: boolean;
	/** `stop` closed the audio; the helper now owes a `final`. */
	ending: boolean;
	/** The session ended with an `error`, a `final` or a cancel, so nothing more is sent. */
	settled: boolean;
}

interface IEndpointSession {
	readonly kind: 'endpoint';
	readonly endpoint: IVoltSpeechEndpoint;
	readonly chunks: Uint8Array[];
}

type ISession = IAppleSession | IEndpointSession;

export class VoltSpeechMainService extends Disposable implements IVoltSpeechService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidEvent = this._register(new Emitter<IVoltSpeechEvent>());
	readonly onDidEvent = this._onDidEvent.event;

	private readonly sessions = new Map<string, ISession>();
	private readonly probes = new Map<string, Promise<IHelperProbe>>();
	private helper: Promise<string> | undefined;
	private readonly voiceDir: string;
	private readonly integrity = helperIntegrity();

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		// Developer mode only (packaged builds run the bundled helper). Shared by every profile and dev
		// build: macOS keeps a self-responsible helper's speech permission per binary, so a helper per
		// profile would ask again in each one.
		this.voiceDir = join(homedir(), '.volt', 'speech');
		if (process.platform === 'darwin' && !environmentMainService.isExtensionDevelopment && !environmentMainService.args['enable-smoke-test-driver']) {
			void lifecycleMainService.when(LifecycleMainPhase.Eventually).then(() => this.askForAccess());
		}
	}

	async start(options: IVoltSpeechStartOptions): Promise<VoltSpeechEngine> {
		if (this.sessions.has(options.sessionId)) {
			throw new Error(`Dictation session ${options.sessionId} is already running.`);
		}
		if (process.platform === 'darwin') {
			const helper = await this.ensureHelper();
			const probe = await this.probe(helper, options.locale);
			if (probe.onDevice) {
				await this.integrity.assert(SPEECH_HELPER_ID, helper);
				return this.startApple(options, helper, 'apple-on-device');
			}
			if (options.endpoint) {
				return this.startEndpoint(options.sessionId, options.endpoint);
			}
			if (probe.available) {
				await this.integrity.assert(SPEECH_HELPER_ID, helper);
				return this.startApple(options, helper, 'apple');
			}
			throw new Error(`Speech recognition is not available for ${options.locale} on this Mac.`);
		}
		if (options.endpoint) {
			return this.startEndpoint(options.sessionId, options.endpoint);
		}
		throw new Error('Dictation needs a transcription endpoint on this platform. Set one in the agent settings.');
	}

	pushAudio(sessionId: string, pcmBase64: string): Promise<void> {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return Promise.resolve();
		}
		const bytes = Buffer.from(pcmBase64, 'base64');
		if (session.kind === 'endpoint') {
			session.chunks.push(bytes);
		} else if (!session.ending && !session.settled) {
			if (session.handingOver) {
				session.unheard.push(bytes);
				session.unheardVoice ||= pcmLevel(bytes) >= quietLevel(session);
				return Promise.resolve();
			}
			if (!session.child || (session.partial === session.committed && Date.now() - session.childStartedAt < QUICK_FAILURE_MS)) {
				session.unheard.push(bytes);
			} else if (session.unheard.length) {
				session.unheard = [];
			}
			if (session.child) {
				session.child.stdin.write(bytes);
				this.handOverInTime(session, bytes);
			}
		}
		return Promise.resolve();
	}

	async stop(sessionId: string): Promise<void> {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return;
		}
		if (session.kind === 'apple') {
			session.ending = true;
			if (session.handingOver) {
				// Its last words are on the way already; only a pause since then needs no other helper.
				if (!session.unheardVoice) {
					session.unheard = [];
				}
			} else if (session.child) {
				session.child.stdin.end();
			} else if (!session.unheard.length) {
				this.settleApple(sessionId, session, { type: 'final', text: session.committed });
			}
			// Else the next helper is about to start: it gets the waiting audio and its end.
			return;
		}
		this.sessions.delete(sessionId);
		await this.transcribeWithEndpoint(sessionId, session);
	}

	async cancel(sessionId: string): Promise<void> {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return;
		}
		this.sessions.delete(sessionId);
		if (session.kind === 'apple') {
			this.dropApple(session);
		}
	}

	override dispose(): void {
		for (const session of this.sessions.values()) {
			if (session.kind === 'apple') {
				this.dropApple(session);
			}
		}
		this.sessions.clear();
		super.dispose();
	}

	private startApple(options: IVoltSpeechStartOptions, helper: string, engine: 'apple' | 'apple-on-device'): VoltSpeechEngine {
		const args = ['--locale', options.locale];
		if (engine === 'apple-on-device') {
			args.push('--on-device');
		}
		const session: IAppleSession = { kind: 'apple', args, helper, child: undefined, committed: '', partial: '', unheard: [], childStartedAt: 0, fruitless: 0, restartTimer: undefined, handingOver: false, audioMs: 0, levelMs: 0, quietMs: 0, unheardVoice: false, ending: false, settled: false };
		this.sessions.set(options.sessionId, session);
		this.spawnApple(options.sessionId, session);
		return engine;
	}

	private spawnApple(sessionId: string, session: IAppleSession): void {
		const child = spawn(session.helper, session.args, { stdio: ['pipe', 'pipe', 'pipe'], env: childEnvFromHost(process.env) });
		session.child = child;
		session.childStartedAt = Date.now();
		session.audioMs = session.levelMs = session.quietMs = 0;
		let stdout = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			stdout += chunk;
			const lines = stdout.split('\n');
			stdout = lines.pop()!;
			for (const line of lines) {
				// A helper that was replaced or whose dictation ended has nothing more to say.
				if (line.trim() && !session.settled && session.child === child) {
					this.readAppleLine(sessionId, session, line.trim());
				}
			}
		});
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk: string) => this.logService.trace('[volt-speech]', chunk.trim()));
		child.stdin.on('error', err => this.logService.trace('[volt-speech] stdin', err));
		child.on('error', err => this.logService.warn('[volt-speech] helper', err));
		child.on('close', (code, signal) => {
			if (session.settled || session.child !== child) {
				return;
			}
			// A crash with nothing heard is not silence: macOS aborts the helper when the app may not ask for speech access.
			if ((code !== 0 || signal) && !session.partial && !session.handingOver) {
				this.logService.warn(`[volt-speech] helper exited with ${signal ?? code}`);
				this.settleApple(sessionId, session, { type: 'error', message: 'Speech recognition stopped unexpectedly. Check System Settings > Privacy & Security > Speech Recognition, then restart Volt.' });
			} else {
				this.appleEnded(sessionId, session, session.partial, `helper closed with ${signal ?? code}`);
			}
		});
		for (const bytes of session.unheard) {
			child.stdin.write(bytes);
			countAudio(session, bytes);
		}
		if (session.ending) {
			child.stdin.end();
		}
	}

	/** Ends the running helper before the service stops listening to it; the next one starts at its `final`. */
	private handOverInTime(session: IAppleSession, bytes: Buffer): void {
		countAudio(session, bytes);
		const due = session.audioMs >= HANDOVER_MS
			|| session.audioMs >= HANDOVER_AT_GAP_MS && session.quietMs > 0
			|| session.audioMs >= HANDOVER_AT_PAUSE_MS && session.quietMs >= HANDOVER_PAUSE_MS;
		// The on-device model has no such limit.
		if (!due || session.args.includes('--on-device')) {
			return;
		}
		const child = session.child;
		session.handingOver = true;
		session.unheard = [];
		session.unheardVoice = false;
		child?.stdin.end();
		session.restartTimer = setTimeout(() => child?.kill('SIGKILL'), HANDOVER_TIMEOUT_MS);
	}

	private readAppleLine(sessionId: string, session: IAppleSession, line: string): void {
		let message: { type?: string; text?: string; message?: string };
		try {
			message = JSON.parse(line) as typeof message;
		} catch {
			this.logService.trace('[volt-speech] unreadable line', line);
			return;
		}
		if (message.type === 'partial' && typeof message.text === 'string') {
			session.partial = joinTranscript(session.committed, message.text);
			this._onDidEvent.fire({ sessionId, type: 'partial', text: session.partial });
		} else if (message.type === 'final') {
			this.appleEnded(sessionId, session, typeof message.text === 'string' ? joinTranscript(session.committed, message.text) : session.partial, message.message);
		} else if (message.type === 'error') {
			this.settleApple(sessionId, session, { type: 'error', message: message.message ?? 'Speech recognition failed.' });
		}
	}

	/**
	 * A helper ended with `text` heard in all. After `stop` that is the transcript. While the user still
	 * dictates it is not: the recognizer gave up (its service refused the request, was busy or went
	 * away), so a new helper goes on after what was heard, with the audio that came in between.
	 */
	private appleEnded(sessionId: string, session: IAppleSession, text: string, reason: string | undefined): void {
		const heard = text !== session.committed;
		const quick = Date.now() - session.childStartedAt < QUICK_FAILURE_MS;
		const handedOver = session.handingOver;
		session.handingOver = false;
		clearTimeout(session.restartTimer);
		session.committed = session.partial = text;
		// A helper that only sat through a long silence is not a failure: the next one waits like it did.
		session.fruitless = heard ? 0 : quick ? session.fruitless + 1 : 1;
		const gaveUp = session.fruitless > (session.ending ? MAX_RESTARTS_AFTER_STOP : MAX_FRUITLESS_RESTARTS);
		if (!handedOver && (heard || !quick)) {
			session.unheard = [];
		}
		// Audio a refused helper never listened to is still owed to the user, even after `stop`.
		if ((session.ending && !session.unheard.length) || gaveUp) {
			this.settleApple(sessionId, session, gaveUp && !session.ending && !text && reason
				? { type: 'error', message: reason }
				: { type: 'final', text, message: reason });
			return;
		}
		this.logService[handedOver ? 'trace' : 'info'](`[volt-speech] the recognizer ended while dictating, going on with a new one: ${reason ?? 'no reason given'}`);
		session.child = undefined;
		session.restartTimer = setTimeout(() => {
			session.restartTimer = undefined;
			this.spawnApple(sessionId, session);
		}, heard ? 0 : RESTART_DELAY_MS * 2 ** (session.fruitless - 1));
	}

	private settleApple(sessionId: string, session: IAppleSession, event: { type: 'final'; text: string; message?: string } | { type: 'error'; message: string }): void {
		session.settled = true;
		clearTimeout(session.restartTimer);
		if (this.sessions.get(sessionId) === session) {
			this.sessions.delete(sessionId);
		}
		this._onDidEvent.fire({ sessionId, ...event });
	}

	private dropApple(session: IAppleSession): void {
		session.settled = true;
		clearTimeout(session.restartTimer);
		session.child?.kill('SIGTERM');
	}

	private startEndpoint(sessionId: string, endpoint: IVoltSpeechEndpoint): VoltSpeechEngine {
		transcriptionUrl(endpoint.baseUrl);
		this.sessions.set(sessionId, { kind: 'endpoint', endpoint, chunks: [] });
		return 'endpoint';
	}

	private async transcribeWithEndpoint(sessionId: string, session: IEndpointSession): Promise<void> {
		const pcm = Buffer.concat(session.chunks);
		// The composer only sends voice: no audio means nothing was said, and nothing is uploaded.
		if (!pcm.byteLength) {
			this._onDidEvent.fire({ sessionId, type: 'final', text: '' });
			return;
		}
		try {
			const form = new FormData();
			form.append('file', new Blob([wavFromPcm16(pcm, VOLT_SPEECH_SAMPLE_RATE)], { type: 'audio/wav' }), 'dictation.wav');
			form.append('model', session.endpoint.model);
			const response = await fetch(transcriptionUrl(session.endpoint.baseUrl), { method: 'POST', body: form, signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS) });
			if (!response.ok) {
				throw new Error(`The transcription endpoint answered ${response.status}.`);
			}
			const body = await response.json() as { text?: unknown };
			this._onDidEvent.fire({ sessionId, type: 'final', text: typeof body.text === 'string' ? body.text.trim() : '' });
		} catch (err) {
			this.logService.warn('[volt-speech] endpoint transcription failed', err);
			this._onDidEvent.fire({ sessionId, type: 'error', message: err instanceof Error ? err.message : String(err) });
		}
	}

	/**
	 * Asks for the microphone and speech recognition once the first window is up. Without an answer
	 * from macOS the first dictation records silence: getUserMedia does not prompt in Electron.
	 * macOS only asks while it has no answer, so later launches stay quiet. A refused microphone
	 * rules out dictation, so speech recognition is not asked for then.
	 */
	private async askForAccess(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		try {
			let microphone = systemPreferences.getMediaAccessStatus('microphone');
			if (microphone === 'not-determined') {
				microphone = await systemPreferences.askForMediaAccess('microphone') ? 'granted' : 'denied';
			}
			if (microphone === 'denied' || microphone === 'restricted') {
				this.logService.info(`[volt-speech] microphone access is ${microphone}, so speech recognition is not asked for`);
				return;
			}
			if (!await this.integrity.bundledPath(SPEECH_HELPER_ID) && !await hasDeveloperTools()) {
				this.logService.info('[volt-speech] no Xcode command line tools to build the speech helper, so speech recognition is not asked for');
				return;
			}
			const speech = await this.authorize(await this.ensureHelper());
			this.logService.info(`[volt-speech] voice access: microphone ${microphone}, speech recognition ${speech}`);
		} catch (err) {
			this.logService.warn('[volt-speech] could not ask for voice access', err);
		}
	}

	/** macOS shows its speech prompt for the helper when it has no answer yet; resolves with the answer. */
	private async authorize(helper: string): Promise<string> {
		await this.integrity.assert(SPEECH_HELPER_ID, helper);
		return new Promise((resolve, reject) => {
			execFile(helper, ['--authorize'], { timeout: AUTHORIZE_TIMEOUT_MS, env: childEnvFromHost(process.env) }, (error, stdout) => {
				if (error) {
					reject(error);
					return;
				}
				const reply = stdout.split('\n').map(line => line.trim()).filter(line => line.startsWith('{')).pop() ?? '{}';
				try {
					const parsed = JSON.parse(reply) as { status?: number };
					resolve(SPEECH_AUTHORIZATION[parsed.status ?? -1] ?? 'unknown');
				} catch (err) {
					reject(err);
				}
			});
		});
	}

	private probe(helper: string, locale: string): Promise<IHelperProbe> {
		const cached = this.probes.get(locale);
		if (cached) {
			return cached;
		}
		const probe = this.integrity.assert(SPEECH_HELPER_ID, helper).then(() => new Promise<IHelperProbe>((resolve, reject) => {
			execFile(helper, ['--probe', '--locale', locale], { timeout: 15_000, env: childEnvFromHost(process.env) }, (error, stdout) => {
				if (error) {
					reject(error);
					return;
				}
				const reply = stdout.split('\n').map(line => line.trim()).filter(line => line.startsWith('{')).pop() ?? '{}';
				try {
					const parsed = JSON.parse(reply) as { onDevice?: boolean; available?: boolean };
					resolve({ onDevice: parsed.onDevice === true, available: parsed.available === true });
				} catch (err) {
					reject(err);
				}
			});
		}));
		this.probes.set(locale, probe);
		probe.catch(() => this.probes.delete(locale));
		return probe;
	}

	private ensureHelper(): Promise<string> {
		this.helper ??= this.resolveHelper().catch(err => {
			this.helper = undefined;
			throw err;
		});
		return this.helper;
	}

	/**
	 * The signed helper inside the app bundle, verified before each launch. Only a build from sources
	 * (the unsigned helpers developer mode) compiles one on first use, into `~/.volt/speech`.
	 *
	 * Speech permission: started normally, Volt is the helper's responsible process and Volt's own
	 * Speech Recognition approval covers it wherever the helper lives. Only a helper whose launcher
	 * lacks the usage description re-launches itself as its own responsible process; macOS then keys
	 * the approval to the helper's code identity. For a Developer ID signed helper that is its team
	 * and identifier, which survive updates; for an ad-hoc or runtime-built one it is the binary
	 * itself, which is why the developer build stays in one shared folder.
	 */
	private async resolveHelper(): Promise<string> {
		const bundled = await this.integrity.bundledPath(SPEECH_HELPER_ID);
		if (bundled) {
			return bundled;
		}
		if (!this.integrity.developerMode) {
			throw new HelperRefusedError(SPEECH_HELPER_ID, 'this build of Volt does not include it');
		}
		const binary = await this.buildHelper();
		const trusted = await this.integrity.trustDeveloperHelper(SPEECH_HELPER_ID, binary);
		if (!trusted.ok) {
			throw new HelperRefusedError(SPEECH_HELPER_ID, trusted.reason ?? 'it failed verification');
		}
		this.logService.warn(`[volt-speech] unsigned helpers developer mode: running the speech helper built at ${binary}`);
		return binary;
	}

	private async buildHelper(): Promise<string> {
		const hash = createHash('sha256').update(VOLT_SPEECH_HELPER_SOURCE).update(VOLT_SPEECH_HELPER_INFO_PLIST).digest('hex').slice(0, 16);
		const dir = join(this.voiceDir, hash);
		const binary = join(dir, 'volt-speech');
		try {
			await fs.access(binary);
			return binary;
		} catch {
			// not built yet
		}
		await fs.mkdir(dir, { recursive: true });
		const source = join(dir, 'volt-speech.swift');
		const partial = join(dir, `volt-speech-${process.pid}.tmp`);
		const infoPlist = join(dir, 'Info.plist');
		await fs.writeFile(source, VOLT_SPEECH_HELPER_SOURCE, 'utf8');
		await fs.writeFile(infoPlist, VOLT_SPEECH_HELPER_INFO_PLIST, 'utf8');
		try {
			await new Promise<void>((resolve, reject) => execFile('xcrun', ['swiftc', '-O', '-swift-version', '5', source, '-o', partial, '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', infoPlist], { timeout: 180_000 }, (error, _stdout, stderr) => {
				if (error) {
					this.logService.warn('[volt-speech] swiftc failed', stderr);
					reject(new Error('Could not build the speech helper. Install the Xcode command line tools (xcode-select --install).'));
					return;
				}
				resolve();
			}));
			await fs.rename(partial, binary);
		} finally {
			await fs.rm(partial, { force: true });
		}
		return binary;
	}
}

/** What was heard before and after a helper changed over, as one text. */
function joinTranscript(head: string, tail: string): string {
	return head && tail ? `${head} ${tail}` : head || tail;
}

function countAudio(session: IAppleSession, bytes: Buffer): void {
	const ms = bytes.byteLength / PCM_BYTES_PER_MS;
	const level = pcmLevel(bytes);
	session.audioMs += ms;
	session.levelMs += level * ms;
	session.quietMs = level < quietLevel(session) ? session.quietMs + ms : 0;
}

/** Below this a block is a pause for the running helper's speaker. */
function quietLevel(session: IAppleSession): number {
	return session.audioMs ? session.levelMs / session.audioMs * HANDOVER_QUIET_FACTOR : 0;
}

/** The loudness (RMS, 0 to 1) of 16-bit little-endian PCM. */
function pcmLevel(bytes: Buffer): number {
	const samples = bytes.byteLength >> 1;
	let sum = 0;
	for (let i = 0; i < samples; i++) {
		const sample = bytes.readInt16LE(i * 2) / 0x8000;
		sum += sample * sample;
	}
	return samples ? Math.sqrt(sum / samples) : 0;
}

/** `xcrun` offers to install the command line tools when they are missing; `xcode-select -p` only reports. */
function hasDeveloperTools(): Promise<boolean> {
	return new Promise(resolve => execFile('xcode-select', ['-p'], { timeout: 10_000 }, error => resolve(!error)));
}
