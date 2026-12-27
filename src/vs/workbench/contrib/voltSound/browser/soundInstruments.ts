/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { clamp, seededRandom, SOUND_IDENTITY, SOUND_TIMBRES, SoundLayer } from '../common/soundIdentity.js';
import { ISoundCueNote, ISoundNote, noteFrequency } from '../common/soundScore.js';

/**
 * Volt's instruments, built from what makes real ones sound real: strings slightly out of tune
 * with themselves, partials that die at their own speeds, bows and breath, and nothing that holds
 * perfectly still. Each phrase is rendered off the audio thread into a stem, then only played.
 */

type Random = () => number;

/** Points of a slow curve, as [seconds, value], read with a smooth step between them. */
type Path = readonly (readonly [number, number])[];

function readPath(path: Path, at: number): number {
	for (let i = 1; i < path.length; i++) {
		if (at <= path[i][0]) {
			const [t0, v0] = path[i - 1], [t1, v1] = path[i];
			const k = clamp((at - t0) / (t1 - t0 || 1), 0, 1);
			return v0 + (v1 - v0) * k * k * (3 - 2 * k);
		}
	}
	return path[path.length - 1][1];
}

/** Draws `path` on `param` from `start`, optionally breathing by `drift` (a share of the value). */
function draw(param: AudioParam, start: number, path: Path, random?: Random, drift = 0): void {
	const length = path[path.length - 1][0];
	const points = Math.max(8, Math.ceil(length * 24));
	const sway = random && drift ? Array.from({ length: Math.ceil(length / 1.7) + 2 }, (_, i): readonly [number, number] => [i * 1.7, 1 + (random() * 2 - 1) * drift]) : undefined;
	param.setValueCurveAtTime(Float32Array.from({ length: points }, (_, i) => {
		const at = i / (points - 1) * length;
		return readPath(path, at) * (sway ? readPath(sway, at) : 1);
	}), start, length);
}

/** From silence to `level` with no corner at either end. */
function rounded(level: number): Float32Array {
	return Float32Array.from({ length: 33 }, (_, i) => level * (0.5 - 0.5 * Math.cos(Math.PI * i / 32)));
}

/** Equal-power fades: two sections crossing keep the same loudness. */
function swell(level: number, attack: number, length: number, release: number): Path {
	const rise = Array.from({ length: 9 }, (_, i): readonly [number, number] => [attack * i / 8, level * Math.sin(i / 8 * Math.PI / 2)]);
	const fall = Array.from({ length: 9 }, (_, i): readonly [number, number] => [length - release + release * i / 8, level * Math.cos(i / 8 * Math.PI / 2)]);
	return [...rise, ...fall.map(([at, value]): readonly [number, number] => [at, Math.max(0, value)])];
}

let noiseBuffer: AudioBuffer | undefined;

/** Eight seconds of soft noise, different in each ear, made once. */
function noise(context: BaseAudioContext): AudioBuffer {
	if (!noiseBuffer) {
		const rate = 48000, length = rate * 8;
		noiseBuffer = context.createBuffer(2, length, rate);
		for (let channel = 0; channel < 2; channel++) {
			const random = seededRandom(71, channel);
			const data = noiseBuffer.getChannelData(channel);
			let slow = 0, slower = 0;
			for (let i = 0; i < length; i++) {
				const white = random() * 2 - 1;
				slow += 0.12 * (white - slow);
				slower += 0.015 * (white - slower);
				data[i] = white * 0.18 + slow * 0.9 + slower * 1.6;
			}
			// The end runs into the beginning, so it can be read round and round.
			const seam = rate / 2;
			for (let i = 0; i < seam; i++) {
				const k = i / seam;
				data[length - seam + i] = data[length - seam + i] * Math.cos(k * Math.PI / 2) + data[i] * Math.sin(k * Math.PI / 2);
			}
			noiseBuffer.copyToChannel(data.slice(seam), channel, 0);
			noiseBuffer.copyToChannel(data.slice(seam, seam * 2), channel, length - seam);
		}
	}
	return noiseBuffer;
}

function noiseSource(context: BaseAudioContext, random: Random, start: number, length: number): AudioBufferSourceNode {
	const source = context.createBufferSource();
	source.buffer = noise(context);
	source.loop = true;
	source.loopEnd = 7.5;
	source.start(start, random() * 7);
	source.stop(start + length);
	return source;
}

function oscillator(context: BaseAudioContext, type: OscillatorType, frequency: number, start: number, length: number, detune = 0): OscillatorNode {
	const node = context.createOscillator();
	node.type = type;
	node.frequency.value = frequency;
	node.detune.value = detune;
	// Pitch and filters move slowly: 375 steps a second are smooth, and far cheaper than one per sample.
	node.detune.automationRate = 'k-rate';
	node.frequency.automationRate = 'k-rate';
	node.start(start);
	node.stop(start + length + 0.02);
	return node;
}

function filter(context: BaseAudioContext, type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
	const node = context.createBiquadFilter();
	node.type = type;
	node.frequency.value = Math.min(frequency, context.sampleRate * 0.45);
	node.Q.value = q;
	for (const param of [node.frequency, node.Q, node.gain, node.detune]) { param.automationRate = 'k-rate'; }
	return node;
}

function gain(context: BaseAudioContext, value: number): GainNode {
	const node = context.createGain();
	node.gain.value = value;
	return node;
}

function panner(context: BaseAudioContext, pan: number): StereoPannerNode {
	const node = context.createStereoPanner();
	node.pan.value = clamp(pan, -1, 1);
	return node;
}

/**
 * A place for one instrument, always fed in mono. The panning law for mono and stereo differs by
 * 3 dB, so an instrument whose stereo noise ends before its tone would jump in level: a click.
 */
function place(context: BaseAudioContext, pan: number): StereoPannerNode {
	const node = panner(context, pan);
	node.channelCount = 1;
	node.channelCountMode = 'explicit';
	return node;
}

/** A warm analog pad note: two saws and a triangle that never quite agree, through a slow dark filter. */
function pad(context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random): void {
	const frequency = noteFrequency(note.midi), { at, length } = note;
	const low = note.midi < 52;
	const first = filter(context, 'lowpass', 400, 0.3), second = filter(context, 'lowpass', 400, 0.3);
	const rest = Math.min(1500, frequency * (low ? 2.6 : 2) + 160), peak = rest * (1.35 + 0.5 * random());
	for (const stage of [first, second]) {
		draw(stage.frequency, at, [[0, rest * 0.7], [length * (0.35 + 0.25 * random()), peak], [length, rest * 0.75]], random, 0.1);
	}
	const body = gain(context, 0);
	draw(body.gain, at, swell(note.level * 0.2, 4.4, length, 5), random, 0.14);
	const spread = low ? 0 : 0.35;
	for (const [type, share, cents, side] of [['sawtooth', 0.5, -5.5, -1], ['sawtooth', 0.5, 5, 1], ['triangle', 0.9, 0.8, 0]] as const) {
		const voice = oscillator(context, type, frequency, at, length, cents * (0.8 + 0.4 * random()));
		// Old oscillators wander.
		const wander = oscillator(context, 'sine', 0.06 + 0.11 * random(), at, length), depth = gain(context, 2.4);
		wander.connect(depth).connect(voice.detune);
		voice.connect(gain(context, share)).connect(panner(context, side * spread)).connect(first);
	}
	if (low) {
		oscillator(context, 'sine', frequency, at, length).connect(gain(context, 0.9)).connect(first);
	}
	first.connect(second).connect(body).connect(panner(context, note.pan)).connect(out);
}

/** A few players on one note, each with a bow and a vibrato of their own. */
function strings(context: BaseAudioContext, out: AudioNode, note: { readonly midi: number; readonly at: number; readonly length: number; readonly level: number; readonly pan: number }, random: Random, attack = Math.min(4.2, note.length * 0.4)): void {
	const frequency = noteFrequency(note.midi), { at, length } = note;
	const players = 3;
	// Hair on the string: one breath for the section.
	const hair = gain(context, 0.22);
	noiseSource(context, random, at, length).connect(filter(context, 'bandpass', frequency * 2.02, 9)).connect(hair);
	hair.channelCount = 1;
	hair.channelCountMode = 'explicit';
	for (let i = 0; i < players; i++) {
		const late = random() * 0.5, own = length - late;
		const voice = oscillator(context, 'sawtooth', frequency, at + late, own, (random() - 0.5) * 13);
		const vibrato = oscillator(context, 'sine', 4.4 + random() * 1.2, at + late, own), depth = gain(context, 0);
		draw(depth.gain, at + late, [[0, 0], [own * 0.4, 2.5 + 3 * random()], [own, 1]]);
		vibrato.connect(depth).connect(voice.detune);
		const body = filter(context, 'peaking', 380 + random() * 260, 0.9);
		body.gain.value = 4;
		const top = filter(context, 'lowpass', 1200, 0.2), soft = filter(context, 'lowpass', 5200, 0.2);
		draw(top.frequency, at + late, [[0, frequency * 1.3 + 150], [own * 0.55, frequency * 2.2 + 900 + random() * 700], [own, frequency * 1.2 + 120]], random, 0.08);
		const bow = gain(context, 0);
		draw(bow.gain, at + late, swell(note.level * 0.12 / Math.sqrt(players), attack, own, Math.min(4.5, own * 0.45)), random, 0.16);
		hair.connect(top);
		voice.connect(body).connect(top).connect(soft).connect(bow).connect(place(context, note.pan + (i - (players - 1) / 2) * 0.3)).connect(out);
	}
}

/** A felted upright: soft hammers, stiff strings in pairs, high partials gone first. */
function piano(context: BaseAudioContext, out: AudioNode, note: { readonly midi: number; readonly at: number; readonly length: number; readonly level: number; readonly pan: number }, random: Random): void {
	const frequency = noteFrequency(note.midi), { at, level } = note;
	const stiff = 0.00026 * Math.pow(frequency / 262, 1.2);
	const count = Math.min(14, Math.floor(7500 / frequency));
	// Played harder, a felt hammer brightens more than it gets louder.
	const tilt = 1.75 - level * 0.55, reach = 1300 + level * 3400;
	const side = place(context, note.pan), damp = gain(context, 1);
	damp.gain.setValueAtTime(1, at + note.length);
	damp.gain.setTargetAtTime(0, at + note.length, 0.35);
	damp.connect(side).connect(out);
	const end = note.length + 1.6;
	for (let n = 1; n <= count; n++) {
		const own = frequency * n * Math.sqrt(1 + stiff * n * n);
		const loud = level * 0.17 * (0.25 + Math.abs(Math.sin(Math.PI * n * 0.127))) / Math.pow(n, tilt) * Math.exp(-own / reach);
		const life = 2.6 * Math.pow(262 / frequency, 0.5) / (1 + 0.5 * (n - 1));
		for (const [cents, share, last] of n <= 5 ? [[-0.6, 0.6, 1], [0.75, 0.4, 0.55]] : [[0, 1, 1]]) {
			const partial = oscillator(context, 'sine', own, at, end, cents + (random() - 0.5) * 0.3), envelope = gain(context, 0);
			// Felt takes the string gently: a rounded rise, longer for soft and low notes, so nothing starts with an edge.
			const rise = 0.018 + 0.012 * random() + (1 - level) * 0.012 + 2 / frequency;
			envelope.gain.setValueCurveAtTime(rounded(loud * share), at, rise);
			envelope.gain.setTargetAtTime(0, at + rise, life * last * (0.9 + 0.2 * random()));
			partial.connect(envelope).connect(damp);
		}
	}
	// The felt meeting the string, and the key's wood under it.
	const touch = noiseSource(context, random, at, 0.3), cloth = filter(context, 'lowpass', 380 + level * 420, 0.3), press = gain(context, 0);
	press.gain.setValueCurveAtTime(rounded(level * 0.05), at, 0.022);
	press.gain.setTargetAtTime(0, at + 0.022, 0.03);
	touch.connect(cloth).connect(press).connect(damp);
}

/** Glass stroked with a wet finger: a few pure tones that come and go on their own. */
function glow(context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random): void {
	const frequency = noteFrequency(note.midi), { at, length } = note;
	const spot = place(context, note.pan);
	spot.connect(out);
	for (const [ratio, share] of [[1, 1], [2.002, 0.16], [0.5, 0.5]] as const) {
		const tone = oscillator(context, 'sine', frequency * ratio, at, length, (random() - 0.5) * 4), body = gain(context, 0);
		draw(body.gain, at, swell(note.level * share * 0.14, length * (0.4 + 0.12 * random()), length, length * 0.42), random, 0.3);
		tone.connect(body).connect(spot);
	}
	const breath = noiseSource(context, random, at, length), ring = filter(context, 'bandpass', frequency, 38), body = gain(context, 0);
	draw(body.gain, at, swell(note.level * 0.22, length * 0.45, length, length * 0.45), random, 0.3);
	breath.connect(ring).connect(body).connect(spot);
}

/** A low push of air on the root, felt more than heard. */
function pulse(context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random): void {
	const frequency = noteFrequency(note.midi), { at, length } = note;
	const body = gain(context, 0);
	draw(body.gain, at, [[0, 0], [0.16 + 0.04 * random(), note.level * 0.4], [length * 0.45, note.level * 0.17], [length, 0]]);
	oscillator(context, 'sine', frequency, at, length).connect(body);
	oscillator(context, 'triangle', frequency * 2, at, length, 3).connect(gain(context, 0.14)).connect(body);
	body.connect(out);
}

/** The room itself: air that is never still, a different way in each ear. */
function air(context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random): void {
	const { at, length } = note;
	for (const [centre, q, share] of [[430, 0.5, 1], [1500, 0.45, 0.6], [3600, 0.5, 0.28]] as const) {
		const source = noiseSource(context, random, at, length), band = filter(context, 'bandpass', centre, q), body = gain(context, 0), side = panner(context, 0);
		draw(band.frequency, at, [[0, centre], [length * 0.5, centre * (0.75 + 0.6 * random())], [length, centre]], random, 0.25);
		draw(side.pan, at, [[0, 0], [length * 0.5, (random() - 0.5) * 0.7], [length, 0]]);
		draw(body.gain, at, swell(note.level * share * 0.7, 4, length, 4), random, 0.35);
		source.connect(band).connect(body).connect(side).connect(out);
	}
}

/** An agent's tone: a breathy reed with a little vibrato, swelling and resting like someone at work. */
function voice(context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random): void {
	const frequency = noteFrequency(note.midi), { at, length } = note;
	const top = filter(context, 'lowpass', frequency * 2 + 300, 0.3), body = gain(context, 0);
	const level = note.level * 0.2, attack = 2.6 + random(), release = Math.min(4, length * 0.35);
	const middle = attack + (length - attack - release) * (0.35 + 0.3 * random());
	draw(body.gain, at, [[0, 0], [attack, level], [middle, level * (0.35 + 0.25 * random())], [length - release, level * 0.9], [length, 0]], random, 0.12);
	const reed = oscillator(context, 'triangle', frequency, at, length, (random() - 0.5) * 5);
	const vibrato = oscillator(context, 'sine', 4.6 + random() * 0.6, at, length), depth = gain(context, 0);
	draw(depth.gain, at, [[0, 0], [length * 0.35, 4], [length, 2]]);
	vibrato.connect(depth).connect(reed.detune);
	reed.connect(top);
	oscillator(context, 'sine', frequency * 2, at, length, 2).connect(gain(context, 0.12)).connect(top);
	noiseSource(context, random, at, length).connect(filter(context, 'bandpass', frequency * 1.5, 5)).connect(gain(context, 0.16)).connect(top);
	// The mixer places each seat; the note stays in the middle of its own stem.
	top.connect(body).connect(out);
}

/** Two slow short delays, one in each ear: the ensemble effect of old string machines. */
function ensemble(context: BaseAudioContext, input: AudioNode, out: AudioNode, seconds: number): void {
	input.connect(gain(context, 0.8)).connect(out);
	for (const [delay, speed, side] of [[0.013, 0.13, -0.8], [0.019, 0.19, 0.8]] as const) {
		const line = context.createDelay(0.05), sway = oscillator(context, 'sine', speed, 0, seconds), depth = gain(context, 0.0022);
		line.delayTime.value = delay;
		sway.connect(depth).connect(line.delayTime);
		input.connect(line).connect(gain(context, 0.42)).connect(panner(context, side)).connect(out);
	}
}

const PLAYERS: Readonly<Record<SoundLayer, (context: BaseAudioContext, out: AudioNode, note: ISoundNote, random: Random) => void>> = {
	bed: pad, strings: (context, out, note, random) => strings(context, out, note, random), piano, glow, pulse, air, voices: voice,
};

/** Renders one layer's notes to a stem, off the audio thread. */
export async function renderStem(layer: SoundLayer, notes: readonly ISoundNote[], seconds: number, seed: readonly number[]): Promise<AudioBuffer> {
	const { rate } = SOUND_TIMBRES[layer];
	const channels = layer === 'pulse' || layer === 'voices' ? 1 : 2;
	const context = new OfflineAudioContext(channels, Math.ceil(seconds * rate), rate);
	const random = seededRandom(...seed);
	const end = context.createGain();
	end.connect(context.destination);
	// Whatever still sounds at the end of the stem leaves without a step.
	end.gain.setValueAtTime(1, Math.max(0, seconds - 0.6));
	end.gain.linearRampToValueAtTime(0, seconds - 0.02);
	let out: AudioNode = end;
	if (layer === 'bed') {
		out = context.createGain();
		ensemble(context, out, end, seconds);
	}
	for (const note of notes) {
		PLAYERS[layer](context, layer === 'bed' && note.midi < 52 ? end : out, note, random);
	}
	return context.startRendering();
}

/** Renders a cue's phrase. */
export async function renderCue(notes: readonly ISoundCueNote[], seed: readonly number[]): Promise<AudioBuffer> {
	const seconds = Math.max(...notes.map(note => note.at + note.length)) + 1.8;
	const context = new OfflineAudioContext(2, Math.ceil(seconds * 48000), 48000);
	const random = seededRandom(...seed);
	for (const note of notes) {
		if (note.voice === 'piano') {
			piano(context, context.destination, note, random);
		} else {
			strings(context, context.destination, note, random, note.length * 0.4);
		}
	}
	return context.startRendering();
}

/** The hall: a few soft walls, then a tail that darkens as it dies, different in each ear. */
export function createRoom(context: BaseAudioContext): AudioBuffer {
	const { seconds, early, darkenPerSecond } = SOUND_IDENTITY.room;
	const rate = context.sampleRate;
	const buffer = context.createBuffer(2, Math.ceil(seconds * rate), rate);
	let energy = 0;
	for (let channel = 0; channel < 2; channel++) {
		const random = seededRandom(37, channel);
		const data = buffer.getChannelData(channel);
		let a = 0, b = 0, low = 0;
		for (let i = Math.round(early * rate); i < data.length; i++) {
			const t = i / rate - early;
			// Two one-pole filters that close as the tail goes on.
			const open = clamp(0.6 * Math.exp(-t * darkenPerSecond) + 0.06, 0, 1) * 48000 / rate;
			a += open * (random() * 2 - 1 - a);
			b += open * (a - b);
			low += 0.016 * (b - low);
			data[i] = (b - low) * Math.exp(-t * 6.9 / seconds) * Math.min(1, t * 22) * (1 - i / data.length);
		}
		for (let wall = 0; wall < 5; wall++) {
			const at = Math.round((early * 0.5 + 0.011 * wall + 0.006 * random()) * rate);
			// A wall answers with a soft bump, not a click.
			for (let k = -24; k <= 24; k++) {
				data[at + k] += (wall % 2 ? -1 : 1) * 0.02 * (1 - wall * 0.14) * (0.5 + 0.5 * Math.cos(Math.PI * k / 24));
			}
		}
		for (const value of data) { energy += value * value; }
	}
	const scale = 1 / Math.sqrt(energy / 2);
	for (let channel = 0; channel < 2; channel++) {
		const data = buffer.getChannelData(channel);
		for (let i = 0; i < data.length; i++) { data[i] *= scale; }
	}
	return buffer;
}
