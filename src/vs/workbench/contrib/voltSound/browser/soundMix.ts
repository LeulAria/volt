/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { clamp, gainOf, ISoundscape, SOUND_IDENTITY, SOUND_LAYERS, SOUND_TIMBRES, SoundLayer } from '../common/soundIdentity.js';
import { ISoundTarget } from '../common/soundDirector.js';
import { createRoom } from './soundInstruments.js';

/** Moves a parameter without a step: from where it is to `value`, most of the way in three `glide`s. */
export function glideTo(param: AudioParam, value: number, now: number, glide: number): void {
	param.setTargetAtTime(value, now, Math.max(0.005, glide));
}

const LIMIT_AT = -5;
const LIMIT_RATIO = 20;

/** Straight up to `knee`, then bending so the output never reaches `ceiling`. */
function ceilingCurve(knee: number, ceiling: number): Float32Array<ArrayBuffer> {
	const points = 4097, curve = new Float32Array(points);
	for (let i = 0; i < points; i++) {
		const x = i / (points - 1) * 2 - 1, size = Math.abs(x);
		const y = size <= knee ? size : knee + (ceiling - knee) * Math.tanh((size - knee) / (ceiling - knee));
		curve[i] = Math.sign(x) * y;
	}
	return curve;
}

/** Very little of what tape does, for the music only. */
function warmCurve(): Float32Array<ArrayBuffer> {
	return Float32Array.from({ length: 2049 }, (_, i) => { const x = i / 1024 - 1; return Math.tanh(x * 0.9) / 0.9; });
}

/**
 * The mixing desk, the same nodes live and in the checks' offline renders:
 *
 *   layers -> glue -> warmth -> width (mono lows) -> levelling -> music volume -> duck --+
 *   layers -> room ----^                                                                  |
 *   cues (with a room of their own) -> cue volume ----------------------------------------+-> limiter -> ceiling
 */
export class SoundMix {
	readonly bus: GainNode;
	readonly room: GainNode;
	readonly track: GainNode;
	readonly cues: GainNode;
	readonly analyser: AnalyserNode;

	private readonly meter: AnalyserNode;
	private readonly level: GainNode;
	private readonly music: GainNode;
	private readonly fade: GainNode;
	private readonly duck: GainNode;
	private readonly cueVolume: GainNode;
	private readonly master: GainNode;
	private readonly nodes: AudioNode[] = [];

	private loudness: number | undefined;
	/** dB the levelling adds now. */
	correction = 0;
	private measuredAt: number;
	private readonly samples: Float32Array<ArrayBuffer>;

	constructor(readonly context: BaseAudioContext) {
		// Everything on the desk is stereo, whatever is plugged into it.
		const gain = (value = 1) => this.keep(new GainNode(context, { gain: value, channelCount: 2, channelCountMode: 'explicit' }));
		const room = createRoom(context);
		this.bus = gain();
		this.track = gain();
		this.room = gain();
		const hall = this.keep(new ConvolverNode(context, { buffer: room, disableNormalization: true }));
		const glue = this.keep(new DynamicsCompressorNode(context, { threshold: -34, ratio: 1.7, knee: 12, attack: 0.05, release: 0.6 }));
		const warmth = this.keep(new WaveShaperNode(context, { curve: warmCurve(), oversample: '2x' }));
		// The layers' own balance runs hot; this is where it meets the target, and the levelling only trims.
		const trim = gain(gainOf(-9));
		this.bus.connect(trim);
		this.room.connect(hall).connect(trim).connect(glue);
		glue.connect(warmth);

		// Width: what differs between the ears keeps its top and loses its bottom.
		const split = this.keep(new ChannelSplitterNode(context, { numberOfOutputs: 2 })), merge = this.keep(new ChannelMergerNode(context, { numberOfInputs: 2 }));
		const one = (value: number) => this.keep(new GainNode(context, { gain: value, channelCount: 1, channelCountMode: 'explicit' }));
		const halfLeft = one(0.5), halfRight = one(0.5), minusRight = one(-0.5), middle = one(1), side = one(0.72), minusSide = one(-1);
		const lows = [0, 1].map(() => this.keep(new BiquadFilterNode(context, { type: 'highpass', frequency: SOUND_IDENTITY.monoBelow, Q: 0.6 })));
		warmth.connect(split);
		split.connect(halfLeft, 0);
		split.connect(halfRight, 1);
		split.connect(minusRight, 1);
		halfLeft.connect(middle);
		halfRight.connect(middle);
		halfLeft.connect(lows[0]);
		minusRight.connect(lows[0]).connect(lows[1]).connect(side);
		middle.connect(merge, 0, 0);
		middle.connect(merge, 0, 1);
		side.connect(merge, 0, 0);
		side.connect(minusSide).connect(merge, 0, 1);

		this.level = gain(1);
		this.music = gain(1);
		this.fade = gain(0);
		this.duck = gain(1);
		merge.connect(this.level).connect(this.music);
		// Files come levelled by the checks that let them in; they skip Volt's own colour.
		this.track.connect(this.music);
		this.music.connect(this.fade).connect(this.duck);

		// What the levelling hears: about as loud as an ear would find it.
		const shelf = this.keep(new BiquadFilterNode(context, { type: 'highshelf', frequency: 1500, gain: 4 })), rumble = this.keep(new BiquadFilterNode(context, { type: 'highpass', frequency: 38, Q: 0.5 }));
		this.meter = this.keep(new AnalyserNode(context, { fftSize: 16384 }));
		this.samples = new Float32Array(this.meter.fftSize);
		merge.connect(shelf).connect(rumble).connect(this.meter);

		this.cues = gain();
		this.cueVolume = gain(1);
		const cueRoom = this.keep(new ConvolverNode(context, { buffer: room, disableNormalization: true })), cueSend = gain(0.5);
		this.cues.connect(this.cueVolume);
		this.cues.connect(cueSend).connect(cueRoom).connect(this.cueVolume);

		this.master = gain(1);
		const limiter = this.keep(new DynamicsCompressorNode(context, { threshold: LIMIT_AT, ratio: LIMIT_RATIO, knee: 0, attack: 0.002, release: 0.18 }));
		// The node adds make-up gain of its own; this takes it off again.
		const makeUp = gain(gainOf(0.6 * (LIMIT_AT - LIMIT_AT / LIMIT_RATIO)));
		const ceiling = this.keep(new WaveShaperNode(context, { curve: ceilingCurve(0.6, gainOf(SOUND_IDENTITY.loudness.ceiling - 0.3)), oversample: '4x' }));
		this.analyser = this.keep(new AnalyserNode(context, { fftSize: 2048, smoothingTimeConstant: 0.86, minDecibels: -92, maxDecibels: -28 }));
		this.duck.connect(this.master);
		this.cueVolume.connect(this.master);
		this.master.connect(limiter).connect(makeUp).connect(ceiling).connect(context.destination);
		// The picture shows the music, not how loud it is set.
		for (const heard of [this.level, this.track, this.cues]) { heard.connect(this.analyser); }
		this.measuredAt = context.currentTime;
	}

	private keep<T extends AudioNode>(node: T): T {
		this.nodes.push(node);
		return node;
	}

	setVolumes(music: number, cues: number, now: number): void {
		glideTo(this.music.gain, music, now, 0.12);
		glideTo(this.cueVolume.gain, cues, now, 0.12);
	}

	/** Brings the music in or takes it away, over about `seconds`. */
	setPresent(present: boolean, now: number, seconds: number): void {
		glideTo(this.fade.gain, present ? 1 : 0, now, seconds / 3.5);
	}

	/** Lowers the music under a voice. Down quickly, back slowly. */
	setDucked(ducked: boolean, now: number): void {
		glideTo(this.duck.gain, ducked ? gainOf(SOUND_IDENTITY.duck) : 1, now, (ducked ? SOUND_IDENTITY.fade.duckDown : SOUND_IDENTITY.fade.duckUp) / 3);
	}

	/**
	 * Keeps the music at the identity's loudness, half a decibel a second at most, so it is never
	 * heard working. Busier music may be a little louder than quiet music, and only a little.
	 */
	keepLevel(intensity: number, now: number): void {
		const seconds = now - this.measuredAt;
		this.measuredAt = now;
		this.meter.getFloatTimeDomainData(this.samples);
		let sum = 0;
		for (const value of this.samples) { sum += value * value; }
		const power = sum / this.samples.length;
		if (power < 1e-6 || seconds <= 0) {
			return;
		}
		// Both channels count (+3 dB), and the sides the meter folds away (about +0.7 dB).
		const now1 = power * 2.35;
		this.loudness = this.loudness === undefined ? now1 : this.loudness + (now1 - this.loudness) * (1 - Math.exp(-seconds / 9));
		const wanted = SOUND_IDENTITY.loudness.target + clamp((intensity - 0.6) * 7, -3.5, 1);
		const off = wanted - (-0.691 + 10 * Math.log10(this.loudness)) - this.correction;
		this.correction = clamp(this.correction + clamp(off, -0.5 * seconds, 0.5 * seconds), -14, 14);
		glideTo(this.level.gain, gainOf(this.correction), now, 0.6);
	}

	dispose(): void {
		for (const node of this.nodes) { node.disconnect(); }
	}
}

/** One soundscape's strips on the desk. Two decks cross when the soundscape changes. */
export class SoundStrips {
	readonly inputs: Readonly<Record<SoundLayer, GainNode>>;
	private readonly filters: Readonly<Record<SoundLayer, BiquadFilterNode>>;
	private readonly levels: Readonly<Record<SoundLayer, GainNode>>;
	private readonly output: GainNode;
	private readonly send: GainNode;
	private readonly nodes: AudioNode[] = [];
	private readonly seats = new Map<number, GainNode>();
	/** What was last asked of each parameter, so an unchanged target adds nothing to the timeline. */
	private readonly asked = new Map<AudioParam, number>();

	constructor(private readonly mix: SoundMix, private readonly scape: ISoundscape) {
		const { context } = mix;
		const keep = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node; };
		this.output = keep(new GainNode(context, { gain: 0 }));
		this.send = keep(new GainNode(context, { gain: 0 }));
		this.output.connect(mix.bus);
		this.send.connect(mix.room);
		const strip = (layer: SoundLayer) => {
			const timbre = SOUND_TIMBRES[layer];
			const input = keep(new GainNode(context)), floor = keep(new BiquadFilterNode(context, { type: 'highpass', frequency: timbre.floor, Q: 0.6 }));
			const open = keep(new BiquadFilterNode(context, { type: 'lowpass', frequency: timbre.open[0], Q: 0.4 })), level = keep(new GainNode(context, { gain: 0 }));
			open.frequency.automationRate = 'k-rate';
			input.connect(floor).connect(open).connect(level);
			level.connect(this.output);
			level.connect(keep(new GainNode(context, { gain: timbre.room }))).connect(this.send);
			return { input, open, level };
		};
		const strips = Object.fromEntries(SOUND_LAYERS.map(layer => [layer, strip(layer)])) as Record<SoundLayer, ReturnType<typeof strip>>;
		const of = <K extends 'input' | 'open' | 'level'>(key: K) => Object.fromEntries(SOUND_LAYERS.map(layer => [layer, strips[layer][key]])) as Record<SoundLayer, ReturnType<typeof strip>[K]>;
		this.inputs = of('input');
		this.filters = of('open');
		this.levels = of('level');
	}

	/** Where an agent's tone goes in: its place in the room and its own level. */
	seat(seat: number): GainNode {
		let input = this.seats.get(seat);
		if (!input) {
			const { context } = this.mix;
			input = new GainNode(context, { gain: 0 });
			const place = new StereoPannerNode(context, { pan: SOUND_IDENTITY.seats[seat % SOUND_IDENTITY.seats.length] });
			input.connect(place).connect(this.inputs.voices);
			this.nodes.push(input, place);
			this.seats.set(seat, input);
		}
		return input;
	}

	setPresent(present: boolean, now: number, seconds: number): void {
		for (const node of [this.output, this.send]) { glideTo(node.gain, present ? 1 : 0, now, seconds / 3.5); }
	}

	private ask(param: AudioParam, value: number, now: number, glide: number): void {
		const before = this.asked.get(param);
		if (before === undefined || Math.abs(value - before) > Math.max(0.002, Math.abs(before) * 0.03) || (value === 0 && before !== 0)) {
			this.asked.set(param, value);
			glideTo(param, value, now, glide);
		}
	}

	/** Whether a layer is heard under `target`: silent ones are not rendered at all. */
	hears(layer: SoundLayer, target: ISoundTarget): boolean {
		return this.scape.mix[layer] > -60 && target.mix[layer] > -40 && (layer !== 'voices' || target.voices.some(voice => voice.level > 0));
	}

	follow(target: ISoundTarget, now: number): void {
		const light = clamp(target.brightness + this.scape.light, 0, 1);
		for (const layer of SOUND_LAYERS) {
			const { level, open, glide } = SOUND_TIMBRES[layer];
			const db = this.hears(layer, target) ? level + this.scape.mix[layer] + target.mix[layer] : -60;
			this.ask(this.levels[layer].gain, gainOf(db), now, glide);
			this.ask(this.filters[layer].frequency, open[0] * Math.pow(open[1] / open[0], light), now, glide);
		}
		for (const [seat, input] of this.seats) {
			this.ask(input.gain, target.voices.find(voice => voice.seat === seat)?.level ?? 0, now, SOUND_TIMBRES.voices.glide);
		}
	}

	dispose(): void {
		for (const node of this.nodes) { node.disconnect(); }
	}
}
