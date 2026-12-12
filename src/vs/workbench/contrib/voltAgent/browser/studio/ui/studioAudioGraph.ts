/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { studioKWeighting, studioLoudnessHop, StudioLoudnessMeter, studioSamplePeak, studioToDb } from '../../../../../services/voltRuntime/common/studio/studioLoudness.js';
import { IStudioClip, IStudioEffect, IStudioTrack, STUDIO_EFFECTS, StudioEffectType, studioTrackAudible } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { StudioSession } from './studioSession.js';

/**
 * Sound effects the live preview cannot play: they are heard only in a render or an export. A
 * gate and noise reduction need a processor of their own, pitch a resampler, and loudness
 * normalisation a measurement of the whole clip first.
 */
export const STUDIO_EXPORT_ONLY_EFFECTS: ReadonlySet<StudioEffectType> = new Set<StudioEffectType>(['gate', 'pitch', 'denoise', 'normalize']);

/** Whether the preview plays this effect as it is set (its native-node stand-in), or leaves it to the export. */
export function studioEffectAuditions(type: StudioEffectType): boolean {
	return STUDIO_EFFECTS[type].kind === 'audio' && !STUDIO_EXPORT_ONLY_EFFECTS.has(type);
}

/** A stereo level in dBFS; silence is -Infinity. */
export interface IStudioStereoLevel {
	l: number;
	r: number;
}

/** How the loudness numbers are measured: on the audio thread, sample for sample, or from analyser snapshots once a frame. */
export type StudioLoudnessPath = 'worklet' | 'analyser' | 'none';

/** After this long without playing the context is suspended (tails of reverbs and delays have rung out). */
const SUSPEND_AFTER_MS = 4000;
const PEAK_FFT = 4096;
const TRACK_FFT = 1024;
const SPECTRUM_FFT = 4096;
const LOUDNESS_FFT = 32768;
const SMOOTH = 0.012;
const LIMITER_CEILING_DB = -1;

type Audio = Window & typeof globalThis;

interface IEffectUnit {
	readonly id: string;
	readonly type: StudioEffectType;
	readonly input: AudioNode;
	readonly output: AudioNode;
	params: Readonly<Record<string, number>> | undefined;
	set(params: Readonly<Record<string, number>>, now: number): void;
	dispose(): void;
}

interface IRoute {
	readonly media: HTMLMediaElement;
	readonly source: MediaElementAudioSourceNode;
	readonly gain: GainNode;
	readonly panner: StereoPannerNode;
	units: IEffectUnit[];
	/** The effects array the chain was built from, and whether it was bypassed: nothing to do while both stand. */
	effects: readonly IStudioEffect[] | undefined;
	bypassed: boolean;
	signature: string;
	trackId: string | undefined;
	level: number;
	pan: number;
}

interface IBus {
	readonly input: GainNode;
	readonly panner: StereoPannerNode;
	readonly splitter: ChannelSplitterNode;
	readonly left: AnalyserNode;
	readonly right: AnalyserNode;
	readonly level: IStudioStereoLevel;
	volume: number;
	pan: number;
}

/**
 * The compressor node adds a make-up gain of its own, fixed by its threshold and ratio (Web Audio
 * 1.1: the inverse of its gain at full scale, to the power 0.6). This is that gain in dB with a
 * hard knee, so a gain stage after the node can take it back and leave only the compression.
 */
export function studioCompressorMakeupDb(thresholdDb: number, ratio: number): number {
	return -0.6 * thresholdDb * (1 - 1 / Math.max(1, ratio));
}

function dbToGain(db: number): number {
	return Math.pow(10, db / 20);
}

function disconnect(node: AudioNode): void {
	try {
		node.disconnect();
	} catch {
		// Already apart.
	}
}

/** The loudness processor's module: K-weighting and mean square on the audio thread, one message per 100 ms hop. */
const LOUDNESS_PROCESSOR = 'volt-studio-loudness';
const LOUDNESS_MODULE = `
class VoltStudioLoudness extends AudioWorkletProcessor {
	constructor(options) {
		super();
		const o = options.processorOptions;
		this.sh = o.shelf; this.hp = o.highpass; this.hop = o.hop;
		this.n = 0; this.sum = 0; this.pl = 0; this.pr = 0;
		this.a = [0, 0, 0, 0]; this.b = [0, 0, 0, 0];
		this.live = true;
		this.port.onmessage = e => { if (e.data === 'stop') { this.live = false; } };
	}
	process(inputs) {
		const input = inputs[0];
		const left = input && input[0];
		const right = input && (input[1] || input[0]);
		const frames = left ? left.length : 128;
		const sh = this.sh, hp = this.hp, a = this.a, b = this.b;
		for (let i = 0; i < frames; i++) {
			if (left) {
				let x = left[i];
				let m = x < 0 ? -x : x; if (m > this.pl) { this.pl = m; }
				let y = sh.b0 * x + a[0]; a[0] = sh.b1 * x - sh.a1 * y + a[1]; a[1] = sh.b2 * x - sh.a2 * y;
				let z = y + a[2]; a[2] = -2 * y - hp.a1 * z + a[3]; a[3] = y - hp.a2 * z;
				this.sum += z * z;
				x = right[i];
				m = x < 0 ? -x : x; if (m > this.pr) { this.pr = m; }
				y = sh.b0 * x + b[0]; b[0] = sh.b1 * x - sh.a1 * y + b[1]; b[1] = sh.b2 * x - sh.a2 * y;
				z = y + b[2]; b[2] = -2 * y - hp.a1 * z + b[3]; b[3] = y - hp.a2 * z;
				this.sum += z * z;
			}
			if (++this.n >= this.hop) {
				this.port.postMessage({ e: this.sum / this.hop, l: this.pl, r: this.pr });
				this.n = 0; this.sum = 0; this.pl = 0; this.pr = 0;
			}
		}
		for (let i = 0; i < 4; i++) {
			if (Math.abs(a[i]) < 1e-30) { a[i] = 0; }
			if (Math.abs(b[i]) < 1e-30) { b[i] = 0; }
		}
		return this.live;
	}
}
registerProcessor('${LOUDNESS_PROCESSOR}', VoltStudioLoudness);
`;

/**
 * The sound of one Studio tab as a real signal path, in one AudioContext made on the first play:
 *
 *   media element -> the clip's effects -> clip gain (volume, fades, keys) -> clip pan
 *     -> its track's fader and pan (mute, solo) -> master fader -> [limiter] -> output
 *
 * with analysers on every track bus and on the master output (after the limiter: what is heard).
 * The preview hands it each sounding element ({@link attach}) and its clip each frame
 * ({@link drive}); the meters read levels, spectrum and loudness from it. Every number it gives is
 * measured from the samples passing through; with nothing playing they are silence.
 */
export class StudioAudioGraph extends Disposable {

	private readonly _onDidChangeRunning = this._register(new Emitter<void>());
	/** The context started or stopped running: meters draw while it runs. */
	readonly onDidChangeRunning: Event<void> = this._onDidChangeRunning.event;

	private context: AudioContext | undefined;
	private failed = false;
	private sum: GainNode | undefined;
	private limiter: DynamicsCompressorNode | undefined;
	private limiterTrim: GainNode | undefined;
	private out: GainNode | undefined;
	private limiting: boolean | undefined;
	private masterVolume = -1;

	private readonly routes = new Map<string, IRoute>();
	private readonly buses = new Map<string, IBus>();
	private readonly impulses = new Map<number, AudioBuffer>();

	private masterSplitter: ChannelSplitterNode | undefined;
	private masterLeft: AnalyserNode | undefined;
	private masterRight: AnalyserNode | undefined;
	private spectrumNode: AnalyserNode | undefined;
	private readonly peakBuffer = new Float32Array(PEAK_FFT);
	private readonly trackBuffer = new Float32Array(TRACK_FFT);
	private readonly master: IStudioStereoLevel = { l: -Infinity, r: -Infinity };
	private readonly tracks = new Map<string, IStudioStereoLevel>();
	private tracksReadAt = -1;
	private masterReadAt = -1;

	private _loudness: StudioLoudnessMeter | undefined;
	private _loudnessPath: StudioLoudnessPath = 'none';
	private worklet: AudioWorkletNode | undefined;
	private workletSink: GainNode | undefined;
	private moduleUrl: string | undefined;
	private pull: { readonly nodes: AudioNode[]; readonly left: AnalyserNode; readonly right: AnalyserNode; readonly l: Float32Array<ArrayBuffer>; readonly r: Float32Array<ArrayBuffer>; at: number } | undefined;
	private blockPeakL = 0;
	private blockPeakR = 0;
	/** Samples the analyser path could not see (a frame took longer than its window). */
	private _missedSamples = 0;

	private suspendTimer: number | undefined;
	private readonly onState = () => this._onDidChangeRunning.fire();
	private readonly onVisibility = () => {
		if (this.window.document.hidden && !this.session.playing) {
			this.suspendNow();
		}
	};

	constructor(
		private readonly session: StudioSession,
		private readonly window: Window,
	) {
		super();
		this._register(session.onDidChangeState(() => this.updateMix()));
		this.window.document.addEventListener('visibilitychange', this.onVisibility);
	}

	//#region The context

	/** Whether sound goes through the graph (false before the first play, or where there is no Web Audio). */
	get active(): boolean {
		return !!this.context;
	}

	get running(): boolean {
		return this.context?.state === 'running';
	}

	get sampleRate(): number {
		return this.context?.sampleRate ?? 48000;
	}

	/** Play is starting: makes the context on the first call, and wakes it. False when there is no Web Audio. */
	start(): boolean {
		if (this.suspendTimer !== undefined) {
			this.window.clearTimeout(this.suspendTimer);
			this.suspendTimer = undefined;
		}
		if (!this.context && !this.failed && !this._store.isDisposed) {
			try {
				this.build();
			} catch {
				this.failed = true;
				this.context = undefined;
			}
		}
		const context = this.context;
		if (!context) {
			return false;
		}
		if (context.state === 'suspended') {
			void context.resume().catch(() => undefined);
		}
		return true;
	}

	/** Play stopped: the context is put to sleep a few seconds on, unless play starts again. */
	idle(): void {
		if (!this.context || this.suspendTimer !== undefined) {
			return;
		}
		this.suspendTimer = this.window.setTimeout(() => {
			this.suspendTimer = undefined;
			if (!this.session.playing) {
				this.suspendNow();
			}
		}, SUSPEND_AFTER_MS);
	}

	private suspendNow(): void {
		if (this.context?.state === 'running') {
			void this.context.suspend().catch(() => undefined);
		}
	}

	private build(): void {
		const audio = this.window as Audio;
		const context = new audio.AudioContext({ latencyHint: 'interactive' });
		this.context = context;
		context.addEventListener('statechange', this.onState);

		const stereo = (node: AudioNode) => {
			node.channelCount = 2;
			node.channelCountMode = 'explicit';
			node.channelInterpretation = 'speakers';
		};
		this.sum = context.createGain();
		stereo(this.sum);
		this.out = context.createGain();
		stereo(this.out);
		this.out.connect(context.destination);

		// What is heard, measured: left and right peaks, the spectrum of their sum, and loudness.
		this.masterSplitter = context.createChannelSplitter(2);
		this.masterLeft = context.createAnalyser();
		this.masterRight = context.createAnalyser();
		this.masterLeft.fftSize = this.masterRight.fftSize = PEAK_FFT;
		this.out.connect(this.masterSplitter);
		this.masterSplitter.connect(this.masterLeft, 0);
		this.masterSplitter.connect(this.masterRight, 1);
		this.spectrumNode = context.createAnalyser();
		this.spectrumNode.fftSize = SPECTRUM_FFT;
		this.spectrumNode.smoothingTimeConstant = 0.7;
		this.spectrumNode.minDecibels = -110;
		this.spectrumNode.maxDecibels = 0;
		this.out.connect(this.spectrumNode);

		this._loudness = new StudioLoudnessMeter(context.sampleRate);
		this.buildLoudnessPull(context);
		void this.buildLoudnessWorklet(context);

		this.limiting = undefined;
		this.masterVolume = -1;
		this.updateMix();
	}

	/** Loudness from snapshots: exact K-weighting as IIR filters per channel, then an analyser each, read once a frame. */
	private buildLoudnessPull(context: AudioContext): void {
		if (!this.out) {
			return;
		}
		const k = studioKWeighting(context.sampleRate);
		const splitter = context.createChannelSplitter(2);
		this.out.connect(splitter);
		const nodes: AudioNode[] = [splitter];
		const tap = (channel: number): AnalyserNode => {
			const shelf = context.createIIRFilter([k.shelf.b0, k.shelf.b1, k.shelf.b2], [1, k.shelf.a1, k.shelf.a2]);
			const pass = context.createIIRFilter([k.highpass.b0, k.highpass.b1, k.highpass.b2], [1, k.highpass.a1, k.highpass.a2]);
			const analyser = context.createAnalyser();
			analyser.fftSize = LOUDNESS_FFT;
			splitter.connect(shelf, channel);
			shelf.connect(pass);
			pass.connect(analyser);
			nodes.push(shelf, pass, analyser);
			return analyser;
		};
		this.pull = { nodes, left: tap(0), right: tap(1), l: new Float32Array(LOUDNESS_FFT), r: new Float32Array(LOUDNESS_FFT), at: context.currentTime };
		this._loudnessPath = 'analyser';
	}

	/** Loudness on the audio thread, when the page may load a worklet module from a blob: then the snapshots are dropped. */
	private async buildLoudnessWorklet(context: AudioContext): Promise<void> {
		const audio = this.window as Audio;
		if (!context.audioWorklet || typeof audio.AudioWorkletNode !== 'function') {
			return;
		}
		try {
			this.moduleUrl = URL.createObjectURL(new Blob([LOUDNESS_MODULE], { type: 'text/javascript' }));
			await context.audioWorklet.addModule(this.moduleUrl);
			if (this.context !== context || !this.out || this._store.isDisposed) {
				return;
			}
			const k = studioKWeighting(context.sampleRate);
			const node = new audio.AudioWorkletNode(context, LOUDNESS_PROCESSOR, {
				numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
				channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
				processorOptions: { shelf: k.shelf, highpass: k.highpass, hop: studioLoudnessHop(context.sampleRate) },
			});
			node.port.onmessage = (e: MessageEvent<{ e: number; l: number; r: number }>) => {
				this._loudness?.pushHop(e.data.e);
				this.blockPeakL = Math.max(this.blockPeakL, e.data.l);
				this.blockPeakR = Math.max(this.blockPeakR, e.data.r);
			};
			// Pulled only when it ends in the output: through a gain of nothing.
			const sink = context.createGain();
			sink.gain.value = 0;
			this.out.connect(node);
			node.connect(sink);
			sink.connect(context.destination);
			this.worklet = node;
			this.workletSink = sink;
			for (const old of this.pull?.nodes ?? []) {
				disconnect(old);
			}
			this.pull = undefined;
			this._loudnessPath = 'worklet';
		} catch {
			// The page's policy refused the module: the analyser path stays.
		} finally {
			if (this.moduleUrl) {
				URL.revokeObjectURL(this.moduleUrl);
				this.moduleUrl = undefined;
			}
		}
	}

	//#endregion

	//#region The mix

	private bus(context: AudioContext, track: IStudioTrack): IBus {
		let bus = this.buses.get(track.id);
		if (!bus) {
			const input = context.createGain();
			const panner = context.createStereoPanner();
			const splitter = context.createChannelSplitter(2);
			const left = context.createAnalyser();
			const right = context.createAnalyser();
			left.fftSize = right.fftSize = TRACK_FFT;
			input.connect(panner);
			panner.connect(this.sum!);
			panner.connect(splitter);
			splitter.connect(left, 0);
			splitter.connect(right, 1);
			bus = { input, panner, splitter, left, right, level: { l: -Infinity, r: -Infinity }, volume: -1, pan: 2 };
			this.buses.set(track.id, bus);
		}
		return bus;
	}

	/** Track faders, pans, mutes and solos, the master fader and its limiter, as the project has them now. */
	private updateMix(): void {
		const context = this.context;
		if (!context || !this.sum || !this.out) {
			return;
		}
		const project = this.session.project;
		const now = context.currentTime;
		const seen = new Set<string>();
		for (const track of project.tracks) {
			seen.add(track.id);
			const bus = this.bus(context, track);
			const volume = studioTrackAudible(project, track) && !track.hidden ? Math.min(2, Math.max(0, track.volume ?? 1)) : 0;
			if (volume !== bus.volume) {
				bus.input.gain.setTargetAtTime(volume, now, SMOOTH);
				bus.volume = volume;
			}
			const pan = Math.min(1, Math.max(-1, track.pan ?? 0));
			if (pan !== bus.pan) {
				bus.panner.pan.setTargetAtTime(pan, now, SMOOTH);
				bus.pan = pan;
			}
		}
		for (const [id, bus] of this.buses) {
			if (!seen.has(id)) {
				for (const node of [bus.input, bus.panner, bus.splitter, bus.left, bus.right]) {
					disconnect(node);
				}
				this.buses.delete(id);
				this.tracks.delete(id);
			}
		}
		const master = Math.min(2, Math.max(0, project.master?.volume ?? 1));
		if (master !== this.masterVolume) {
			this.sum.gain.setTargetAtTime(master, now, SMOOTH);
			this.masterVolume = master;
		}
		const limiting = !!project.master?.limiter;
		if (limiting !== this.limiting) {
			this.limiting = limiting;
			disconnect(this.sum);
			if (limiting) {
				if (!this.limiter || !this.limiterTrim) {
					// As near a brick wall as the node gets: hard knee, 20:1, 1 ms attack (it looks ahead about 6 ms).
					this.limiter = context.createDynamicsCompressor();
					this.limiter.threshold.value = LIMITER_CEILING_DB;
					this.limiter.knee.value = 0;
					this.limiter.ratio.value = 20;
					this.limiter.attack.value = 0.001;
					this.limiter.release.value = 0.1;
					this.limiterTrim = context.createGain();
					this.limiterTrim.gain.value = dbToGain(-studioCompressorMakeupDb(LIMITER_CEILING_DB, 20));
					this.limiter.connect(this.limiterTrim);
					this.limiterTrim.connect(this.out);
				}
				this.sum.connect(this.limiter);
			} else {
				this.sum.connect(this.out);
			}
		}
	}

	//#endregion

	//#region Clips

	/** Takes a media element's sound into the graph. An element can be taken once: keep it until {@link detach}. False when it could not be. */
	attach(key: string, media: HTMLMediaElement): boolean {
		const context = this.context;
		if (!context) {
			return false;
		}
		const existing = this.routes.get(key);
		if (existing) {
			if (existing.media === media) {
				return true;
			}
			this.detach(key);
		}
		try {
			const source = context.createMediaElementSource(media);
			const gain = context.createGain();
			gain.gain.value = 0;
			const panner = context.createStereoPanner();
			source.connect(gain);
			gain.connect(panner);
			this.routes.set(key, { media, source, gain, panner, units: [], effects: undefined, bypassed: false, signature: '', trackId: undefined, level: 0, pan: 0 });
			// The element's own volume comes before the graph: left open, the graph sets the level.
			media.muted = false;
			media.volume = 1;
			return true;
		} catch {
			return false;
		}
	}

	has(key: string): boolean {
		return this.routes.has(key);
	}

	detach(key: string): void {
		const route = this.routes.get(key);
		if (!route) {
			return;
		}
		this.routes.delete(key);
		for (const unit of route.units) {
			unit.dispose();
		}
		disconnect(route.source);
		disconnect(route.gain);
		disconnect(route.panner);
	}

	/**
	 * Once a frame for each attached clip: its level (0 to 2) is moved to, its pan and its track
	 * followed, and its effect chain rebuilt when its effects changed (their numbers only: set in place).
	 */
	drive(key: string, clip: IStudioClip, level: number, bypass: boolean): void {
		const context = this.context;
		const route = this.routes.get(key);
		if (!context || !route) {
			return;
		}
		const now = context.currentTime;
		if (route.trackId !== clip.trackId) {
			const track = this.session.project.tracks.find(candidate => candidate.id === clip.trackId);
			disconnect(route.panner);
			if (track) {
				route.panner.connect(this.bus(context, track).input);
				this.updateMix();
			}
			route.trackId = clip.trackId;
		}
		if (route.effects !== clip.effects || route.bypassed !== bypass) {
			this.chain(context, route, bypass ? [] : (clip.effects ?? []).filter(effect => !effect.off && studioEffectAuditions(effect.type)), now);
			route.effects = clip.effects;
			route.bypassed = bypass;
		}
		const target = Math.min(2, Math.max(0, level));
		if (Math.abs(target - route.level) > 1e-4) {
			route.gain.gain.setTargetAtTime(target, now, SMOOTH);
			route.level = target;
		}
		const pan = Math.min(1, Math.max(-1, clip.pan ?? 0));
		if (pan !== route.pan) {
			route.panner.pan.setTargetAtTime(pan, now, SMOOTH);
			route.pan = pan;
		}
	}

	private chain(context: AudioContext, route: IRoute, effects: readonly IStudioEffect[], now: number): void {
		const signature = effects.map(effect => `${effect.type}:${effect.id}`).join('|');
		if (signature !== route.signature) {
			for (const unit of route.units) {
				unit.dispose();
			}
			disconnect(route.source);
			route.units = [];
			let tail: AudioNode = route.source;
			for (const effect of effects) {
				const unit = this.unit(context, effect);
				if (unit) {
					tail.connect(unit.input);
					tail = unit.output;
					route.units.push(unit);
				}
			}
			tail.connect(route.gain);
			route.signature = signature;
		}
		for (const unit of route.units) {
			const effect = effects.find(candidate => candidate.id === unit.id);
			if (effect && unit.params !== effect.params) {
				unit.set(effect.params, now);
				unit.params = effect.params;
			}
		}
	}

	/** One effect as native nodes. Undefined for the ones only the export can do. */
	private unit(context: AudioContext, effect: IStudioEffect): IEffectUnit | undefined {
		const info = STUDIO_EFFECTS[effect.type].params as Readonly<Record<string, readonly [number, number, number]>>;
		const read = (params: Readonly<Record<string, number>>, name: string): number => {
			const range = info[name];
			const value = params[name] ?? range?.[2] ?? 0;
			return range ? Math.min(range[1], Math.max(range[0], value)) : value;
		};
		const make = (input: AudioNode, output: AudioNode, nodes: AudioNode[], set: IEffectUnit['set']): IEffectUnit => ({
			id: effect.id, type: effect.type, input, output, params: undefined, set,
			dispose: () => nodes.forEach(disconnect),
		});
		const filter = (type: BiquadFilterType): BiquadFilterNode => {
			const node = context.createBiquadFilter();
			node.type = type;
			return node;
		};
		switch (effect.type) {
			case 'eq': {
				const low = filter('lowshelf');
				const mid = filter('peaking');
				const high = filter('highshelf');
				mid.Q.value = 1;
				low.connect(mid);
				mid.connect(high);
				return make(low, high, [low, mid, high], (params, now) => {
					low.frequency.setTargetAtTime(read(params, 'lowFreq'), now, SMOOTH);
					low.gain.setTargetAtTime(read(params, 'low'), now, SMOOTH);
					mid.frequency.setTargetAtTime(read(params, 'midFreq'), now, SMOOTH);
					mid.gain.setTargetAtTime(read(params, 'mid'), now, SMOOTH);
					high.frequency.setTargetAtTime(read(params, 'highFreq'), now, SMOOTH);
					high.gain.setTargetAtTime(read(params, 'high'), now, SMOOTH);
				});
			}
			case 'highpass':
			case 'lowpass': {
				const node = filter(effect.type);
				node.Q.value = Math.SQRT1_2;
				return make(node, node, [node], (params, now) => node.frequency.setTargetAtTime(read(params, 'freq'), now, SMOOTH));
			}
			case 'compressor': {
				const node = context.createDynamicsCompressor();
				node.knee.value = 0;
				const makeup = context.createGain();
				node.connect(makeup);
				return make(node, makeup, [node, makeup], (params, now) => {
					const threshold = read(params, 'threshold');
					const ratio = read(params, 'ratio');
					node.threshold.setTargetAtTime(threshold, now, SMOOTH);
					node.ratio.setTargetAtTime(ratio, now, SMOOTH);
					node.attack.setTargetAtTime(Math.min(1, read(params, 'attack') / 1000), now, SMOOTH);
					node.release.setTargetAtTime(Math.min(1, read(params, 'release') / 1000), now, SMOOTH);
					// The clip's own make-up, less the one the node adds unasked.
					makeup.gain.setTargetAtTime(dbToGain(read(params, 'makeup') - studioCompressorMakeupDb(threshold, ratio)), now, SMOOTH);
				});
			}
			case 'limiter': {
				const node = context.createDynamicsCompressor();
				node.knee.value = 0;
				node.ratio.value = 20;
				node.attack.value = 0.001;
				node.release.value = 0.08;
				const trim = context.createGain();
				node.connect(trim);
				return make(node, trim, [node, trim], (params, now) => {
					const ceiling = read(params, 'ceiling');
					node.threshold.setTargetAtTime(ceiling, now, SMOOTH);
					trim.gain.setTargetAtTime(dbToGain(-studioCompressorMakeupDb(ceiling, 20)), now, SMOOTH);
				});
			}
			case 'distortion': {
				const node = context.createWaveShaper();
				node.oversample = '4x';
				let drawn = -1;
				return make(node, node, [node], params => {
					const drive = read(params, 'drive');
					if (drive !== drawn) {
						node.curve = distortionCurve(drive);
						drawn = drive;
					}
				});
			}
			case 'reverb': {
				const input = context.createGain();
				const output = context.createGain();
				const dry = context.createGain();
				const wet = context.createGain();
				const room = context.createConvolver();
				room.normalize = false;
				input.connect(dry);
				dry.connect(output);
				input.connect(room);
				room.connect(wet);
				wet.connect(output);
				let sized = -1;
				return make(input, output, [input, output, dry, wet, room], (params, now) => {
					const mix = read(params, 'mix');
					const size = Math.round(read(params, 'size') * 20) / 20;
					if (size !== sized) {
						room.buffer = this.impulse(context, size);
						sized = size;
					}
					dry.gain.setTargetAtTime(1 - mix, now, SMOOTH);
					wet.gain.setTargetAtTime(mix, now, SMOOTH);
				});
			}
			case 'delay': {
				const input = context.createGain();
				const output = context.createGain();
				const dry = context.createGain();
				const wet = context.createGain();
				const line = context.createDelay(2.05);
				const feedback = context.createGain();
				input.connect(dry);
				dry.connect(output);
				input.connect(line);
				line.connect(feedback);
				feedback.connect(line);
				line.connect(wet);
				wet.connect(output);
				return make(input, output, [input, output, dry, wet, line, feedback], (params, now) => {
					const mix = read(params, 'mix');
					line.delayTime.setTargetAtTime(read(params, 'time') / 1000, now, SMOOTH);
					feedback.gain.setTargetAtTime(Math.min(0.9, read(params, 'feedback')), now, SMOOTH);
					dry.gain.setTargetAtTime(1 - mix, now, SMOOTH);
					wet.gain.setTargetAtTime(mix, now, SMOOTH);
				});
			}
			default:
				return undefined;
		}
	}

	/** A room for the reverb: decaying noise (the same every time), 0.3 to 3.3 s long by `size`, of unit energy. */
	private impulse(context: AudioContext, size: number): AudioBuffer {
		let buffer = this.impulses.get(size);
		if (!buffer) {
			const seconds = 0.3 + size * 3;
			const length = Math.max(1, Math.round(seconds * context.sampleRate));
			buffer = context.createBuffer(2, length, context.sampleRate);
			let seed = 0x2f6e2b1 + Math.round(size * 1000);
			for (let channel = 0; channel < 2; channel++) {
				const data = buffer.getChannelData(channel);
				let energy = 0;
				for (let i = 0; i < length; i++) {
					seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
					// Down 60 dB at the end.
					data[i] = (seed / 0x80000000) * Math.exp(-6.908 * i / length);
					energy += data[i] * data[i];
				}
				const scale = energy > 0 ? 1 / Math.sqrt(energy) : 0;
				for (let i = 0; i < length; i++) {
					data[i] *= scale;
				}
			}
			this.impulses.set(size, buffer);
		}
		return buffer;
	}

	//#endregion

	//#region What the meters read

	private peaks(left: AnalyserNode, right: AnalyserNode, buffer: Float32Array<ArrayBuffer>, into: IStudioStereoLevel): void {
		left.getFloatTimeDomainData(buffer);
		into.l = studioToDb(studioSamplePeak(buffer));
		right.getFloatTimeDomainData(buffer);
		into.r = studioToDb(studioSamplePeak(buffer));
	}

	/**
	 * The master output's sample peaks over the last 85 ms, left and right, in dBFS; with the
	 * worklet live, no sample since the last call is missed. The object is reused: read it, do not keep it.
	 */
	masterLevels(): IStudioStereoLevel {
		const context = this.context;
		if (!context || context.state !== 'running' || !this.masterLeft || !this.masterRight) {
			this.master.l = this.master.r = -Infinity;
			this.blockPeakL = this.blockPeakR = 0;
			return this.master;
		}
		if (context.currentTime !== this.masterReadAt) {
			this.masterReadAt = context.currentTime;
			this.peaks(this.masterLeft, this.masterRight, this.peakBuffer as Float32Array<ArrayBuffer>, this.master);
		}
		return this.master;
	}

	/** The loudest samples the audio thread saw since the last call (linear, 0 without the worklet): for a clip light that misses nothing. */
	takeBlockPeak(): IStudioStereoLevel {
		const peak = { l: this.blockPeakL, r: this.blockPeakR };
		this.blockPeakL = this.blockPeakR = 0;
		return peak;
	}

	/** Every track bus's sample peaks now, in dBFS (after the track's fader, pan, mute and solo). The map and its values are reused. */
	trackLevels(): Map<string, IStudioStereoLevel> {
		const context = this.context;
		const running = !!context && context.state === 'running';
		if (running && context.currentTime === this.tracksReadAt) {
			return this.tracks;
		}
		this.tracksReadAt = running ? context.currentTime : -1;
		for (const [id, bus] of this.buses) {
			if (running) {
				this.peaks(bus.left, bus.right, this.trackBuffer as Float32Array<ArrayBuffer>, bus.level);
			} else {
				bus.level.l = bus.level.r = -Infinity;
			}
			this.tracks.set(id, bus.level);
		}
		return this.tracks;
	}

	/** The spectrum's bins (half the FFT size). */
	get spectrumBins(): number {
		return SPECTRUM_FFT / 2;
	}

	/** The master output's spectrum in dB per bin into `into` (of {@link spectrumBins}). False when nothing runs. */
	spectrum(into: Float32Array<ArrayBuffer>): boolean {
		if (!this.running || !this.spectrumNode) {
			return false;
		}
		this.spectrumNode.getFloatFrequencyData(into);
		return true;
	}

	/** Momentary, short-term and integrated loudness of the master output. Undefined before the first play. */
	get loudness(): StudioLoudnessMeter | undefined {
		return this._loudness;
	}

	get loudnessPath(): StudioLoudnessPath {
		return this._loudnessPath;
	}

	get missedSamples(): number {
		return this._missedSamples;
	}

	/**
	 * Once a frame: on the analyser path, hands the meter the K-weighted samples that passed since
	 * the last call (the worklet path feeds the meter by itself).
	 */
	measure(): void {
		const context = this.context;
		const pull = this.pull;
		const meter = this._loudness;
		if (!context || !pull || !meter || context.state !== 'running') {
			if (pull && context) {
				pull.at = context.currentTime;
			}
			return;
		}
		const passed = Math.round((context.currentTime - pull.at) * context.sampleRate);
		if (passed <= 0) {
			return;
		}
		pull.at = context.currentTime;
		const take = Math.min(passed, LOUDNESS_FFT);
		this._missedSamples += passed - take;
		pull.left.getFloatTimeDomainData(pull.l);
		pull.right.getFloatTimeDomainData(pull.r);
		meter.pushWeighted([pull.l, pull.r], LOUDNESS_FFT - take, LOUDNESS_FFT);
	}

	//#endregion

	override dispose(): void {
		this.window.document.removeEventListener('visibilitychange', this.onVisibility);
		if (this.suspendTimer !== undefined) {
			this.window.clearTimeout(this.suspendTimer);
			this.suspendTimer = undefined;
		}
		for (const key of [...this.routes.keys()]) {
			this.detach(key);
		}
		for (const bus of this.buses.values()) {
			for (const node of [bus.input, bus.panner, bus.splitter, bus.left, bus.right]) {
				disconnect(node);
			}
		}
		this.buses.clear();
		this.tracks.clear();
		this.impulses.clear();
		if (this.worklet) {
			this.worklet.port.postMessage('stop');
			this.worklet.port.onmessage = null;
			this.worklet.port.close();
		}
		const nodes: (AudioNode | undefined)[] = [this.worklet, this.workletSink, ...(this.pull?.nodes ?? []), this.masterSplitter, this.masterLeft, this.masterRight, this.spectrumNode, this.sum, this.limiter, this.limiterTrim, this.out];
		for (const node of nodes) {
			if (node) {
				disconnect(node);
			}
		}
		this.worklet = this.workletSink = this.pull = undefined;
		if (this.moduleUrl) {
			URL.revokeObjectURL(this.moduleUrl);
			this.moduleUrl = undefined;
		}
		const context = this.context;
		this.context = undefined;
		if (context) {
			context.removeEventListener('statechange', this.onState);
			void context.close().catch(() => undefined);
		}
		super.dispose();
	}
}

/** A soft clipper's curve: straight at no drive, a hard-driven tanh at full, level kept at full scale. */
function distortionCurve(drive: number): Float32Array<ArrayBuffer> {
	const points = 2049;
	const curve = new Float32Array(points);
	const k = 1 + Math.max(0, Math.min(1, drive)) * 39;
	const norm = Math.tanh(k);
	for (let i = 0; i < points; i++) {
		const x = i / (points - 1) * 2 - 1;
		curve[i] = drive > 0 ? Math.tanh(k * x) / norm : x;
	}
	return curve;
}
