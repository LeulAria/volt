/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Sound without samples, made the way things sound: a struck object rings at its own few frequencies
// that die at different speeds, a piano string is not quite in tune with itself, air is noise that moves.
// All of it lands at a time of the film's own clock and stands in one room.

import { editSound, toEdited } from 'volt/edits.js';
import { rand } from 'volt/motion.js';

export const RATE = 48000;
const NAMES = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** 'A4', 'C#3' or 'Eb5' (or a MIDI number) as Hz. */
export function hz(note) {
	if (typeof note === 'number') { return 440 * Math.pow(2, (note - 69) / 12); }
	const match = /^([a-g])([#b]?)(-?\d)$/i.exec(note);
	if (!match) { throw new Error(`"${note}" is not a note: write it like A4, C#3 or Eb5.`); }
	const midi = 12 * (Number(match[3]) + 1) + NAMES[match[1].toLowerCase()] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
	return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * What things are made of: [frequency, loudness, seconds to die] of their loudest resonances, and the
 * noise of the touch: [centre Hz, seconds, loudness]. Measured objects are never harmonic: a bell is.
 */
const MATTER = {
	wood: { modes: [[172, 1, .11], [391, .62, .075], [718, .38, .05], [1240, .2, .032], [2130, .1, .02]], touch: [1500, .012, .5] },
	metal: { modes: [[523, .5, .5], [1187, .42, .42], [2091, .34, .3], [3364, .24, .2], [5120, .14, .12], [7330, .08, .07]], touch: [4200, .006, .5] },
	glass: { modes: [[1480, .5, .26], [2960, .3, .19], [4710, .24, .13], [7020, .12, .07]], touch: [6400, .004, .4] },
	plastic: { modes: [[640, .55, .03], [1420, .5, .022], [2650, .34, .015], [4300, .16, .01]], touch: [3000, .006, .8] },
	cloth: { modes: [[96, .6, .07]], touch: [620, .06, 1.1] },
	stone: { modes: [[118, .9, .1], [263, .6, .07], [540, .42, .045], [1010, .3, .028], [1890, .16, .018]], touch: [900, .02, .9] },
	body: { modes: [[54, 1, .34], [83, .55, .2], [147, .26, .1]], touch: [240, .03, .5] },
};

export class Sound {
	/** @param {BaseAudioContext} context @param {number} duration */
	constructor(context, duration) {
		this.context = context;
		this.duration = duration;
		/** Where something is heard to start: the checks compare it with the film's marks. */
		this.events = [];
		this.count = 0;
		this.kept = new Map();
		this.out = context.createGain();
		// A little of what tape does: loud moments round off instead of standing out.
		const warm = context.createWaveShaper();
		warm.curve = Float32Array.from({ length: 1025 }, (_, i) => { const x = i / 512 - 1; return Math.tanh(x * 1.25) / Math.tanh(1.25); });
		warm.oversample = '2x';
		const glue = context.createDynamicsCompressor();
		glue.threshold.value = -16;
		glue.ratio.value = 2.2;
		glue.knee.value = 18;
		glue.attack.value = 0.02;
		glue.release.value = 0.22;
		this.out.connect(glue).connect(warm).connect(context.destination);
		this.room = context.createGain();
		const space = context.createConvolver();
		space.buffer = this.space(2.3);
		this.room.connect(space).connect(this.out);
		this.music = context.createGain();
		this.music.connect(this.out);
		this.air1 = this.buffer(4, () => rand(++this.count) * 2 - 1, 2);
	}

	buffer(seconds, sample, channels = 1) {
		const buffer = this.context.createBuffer(channels, Math.max(1, Math.ceil(seconds * RATE)), RATE);
		for (let c = 0; c < channels; c++) {
			const data = buffer.getChannelData(c);
			for (let i = 0; i < data.length; i++) { data[i] = sample(i / RATE, c); }
		}
		return buffer;
	}

	/** A medium wooden room: a few early walls, then a tail whose top dies first, different in each ear. */
	space(seconds) {
		const buffer = this.context.createBuffer(2, Math.ceil(seconds * RATE), RATE);
		for (let c = 0; c < 2; c++) {
			const data = buffer.getChannelData(c);
			for (const [i, at] of [0.0113, 0.0171, 0.0237, 0.0291, 0.0383, 0.0467].entries()) { data[Math.round((at + c * 0.0019 * (i % 3)) * RATE)] = (0.5 - i * 0.06) * (i % 2 ? -1 : 1); }
			let low = 0, lower = 0;
			for (let i = Math.round(0.03 * RATE); i < data.length; i++) {
				const t = i / RATE, open = 0.5 * Math.exp(-t * 2.6) + 0.045;
				low += open * (rand(i, c, 7) * 2 - 1 - low);
				lower += 0.012 * (low - lower);
				data[i] += (low - lower) * Math.exp(-t * 3.1) * Math.min(1, (t - 0.03) * 40) * 0.55;
			}
		}
		return buffer;
	}

	/** Plays a buffer at `at`, placed left to right and sent to the room. */
	put(buffer, at, { level = 1, pan = 0, room = 0.12, bus = this.out, rate = 1 } = {}) {
		const source = this.context.createBufferSource(), gain = this.context.createGain(), side = this.context.createStereoPanner();
		source.buffer = buffer;
		source.playbackRate.value = rate;
		gain.gain.value = level;
		side.pan.value = pan;
		source.connect(gain).connect(side).connect(bus);
		if (room) {
			const send = this.context.createGain();
			send.gain.value = room;
			side.connect(send).connect(this.room);
		}
		source.start(Math.max(0, at));
	}

	/** Noise through a moving filter, with its loudness drawn as [[seconds, level], ...]. */
	wind(at, shape, { type = 'bandpass', path, q = 0.7, pan = [0, 0], room = 0.15, bus = this.out }) {
		const start = Math.max(0, at), long = shape[shape.length - 1][0];
		const source = this.context.createBufferSource(), filter = this.context.createBiquadFilter(), gain = this.context.createGain(), side = this.context.createStereoPanner();
		source.buffer = this.air1;
		source.loop = true;
		filter.type = type;
		filter.Q.value = q;
		const points = 48;
		const read = (list, x) => { for (let i = 1; i < list.length; i++) { if (x <= list[i][0]) { const [a, u] = list[i - 1], [b, v] = list[i]; const k = (x - a) / (b - a || 1), s = k * k * (3 - 2 * k); return u + (v - u) * s; } } return list[list.length - 1][1]; };
		gain.gain.setValueCurveAtTime(Float32Array.from({ length: points }, (_, i) => read(shape, i / (points - 1) * long)), start, long);
		filter.frequency.setValueCurveAtTime(Float32Array.from({ length: points }, (_, i) => read(path, i / (points - 1) * long)), start, long);
		side.pan.setValueAtTime(pan[0], start);
		side.pan.linearRampToValueAtTime(pan[1], start + long);
		source.connect(filter).connect(gain).connect(side).connect(bus);
		if (room) {
			const send = this.context.createGain();
			send.gain.value = room;
			side.connect(send).connect(this.room);
		}
		source.start(start, rand(at, long, ++this.count) * 3);
		source.stop(start + long + 0.02);
	}

	heard(at, name) { this.events.push({ at, name }); }

	//#region Things that touch

	/** One object struck once, as a buffer: its resonances and the noise of the touch. */
	struck(of, size, hard, seed) {
		const { modes, touch } = MATTER[of] ?? MATTER.wood;
		const pitch = 1.35 - size * 0.7, long = Math.max(...modes.map(mode => mode[2])) * (0.6 + size * 1.1) * 6 + 0.05;
		const own = modes.map(([f, level, die], i) => ({ f: f * pitch * (0.96 + 0.08 * rand(seed, i)), level: level * Math.pow(0.35 + 0.65 * hard, i * 0.7) * (0.75 + 0.5 * rand(seed, i, 1)), die: die * (0.6 + size * 1.1), phase: rand(seed, i, 2) * 6.28 }));
		let low = 0, band = 0, n = seed * 7919;
		const k = 2 * Math.sin(Math.PI * Math.min(0.24, touch[0] * pitch / RATE));
		return this.buffer(long, t => {
			let y = 0;
			// Struck things sag a little in pitch as they settle.
			for (const { f, level, die, phase } of own) { y += level * Math.exp(-t / die) * Math.sin(6.2832 * f * (t + 0.0009 * (1 - Math.exp(-t * 90))) + phase); }
			const white = (rand(++n) * 2 - 1) * Math.exp(-t / touch[1]);
			low += k * band;
			band += k * (white - low - 0.7 * band);
			return (y * 0.42 + band * touch[2] * (0.5 + hard)) * Math.min(1, t * (900 + hard * 3000));
		});
	}

	/**
	 * Something lands, knocks or is set down. `of`: wood, metal, glass, plastic, cloth, stone, body (a soft deep thump).
	 * `weight` 0-1 is how large it is, `hard` 0-1 how sharply it meets.
	 */
	hit(at, { of = 'body', weight = 0.6, hard = 0.45, level = 0.7, pan = 0, room = 0.18 } = {}) {
		this.heard(at, 'hit');
		this.put(this.struck(of, weight, hard, ++this.count), at, { level, pan, room });
		// What it stands on answers: large things move the floor.
		if (weight > 0.35 && of !== 'body') { this.put(this.struck('body', weight, 0.2, ++this.count), at + 0.004, { level: level * weight * 0.6, pan, room: room * 0.5 }); }
	}

	/** A switch or button: down, and a softer up 60-90 ms later. `bright` 0-1. */
	click(at, { bright = 0.5, level = 0.3, pan = 0, room = 0.05 } = {}) {
		this.heard(at, 'click');
		this.put(this.struck('plastic', 0.75 - bright * 0.5, 0.4 + bright * 0.4, ++this.count), at, { level, pan, room });
		this.put(this.struck('plastic', 0.55 - bright * 0.4, 0.2, ++this.count), at + 0.06 + 0.03 * rand(this.count), { level: level * 0.4, pan, room });
	}

	/** Something passes: a body of air, the hiss of its edge, loudest in the middle, where the fastest frame should be. */
	whoosh(at, { dur = 0.5, level = 0.3, low = 180, high = 1900, pan = [-0.45, 0.45], room = 0.16 } = {}) {
		this.heard(at + dur * 0.5, 'whoosh');
		const m = dur * 0.5, end = dur * 1.25;
		this.wind(at, [[0, 0], [m * 0.6, level * 0.4], [m, level * 1.5], [m * 1.35, level * 0.5], [end, 0]], { path: [[0, low], [m, low * 3.2], [end, low * 0.8]], q: 0.5, pan, room });
		this.wind(at, [[0, 0], [m * 0.75, level * 0.1], [m, level * 0.52], [m * 1.25, level * 0.14], [end, 0]], { path: [[0, high * 0.5], [m, high * 1.6], [end, high * 0.4]], q: 0.35, pan, room });
	}

	/** Air drawn in toward a cut at `at + dur`, then cut off. */
	riser(at, { dur = 1.6, level = 0.16, from = 160, to = 2600 } = {}) {
		this.wind(at, [[0, 0], [dur * 0.6, level * 0.35], [dur * 0.97, level * 1.4], [dur, 0]], { path: [[0, from], [dur, to]], q: 0.6, pan: [0, 0], room: 0.25 });
		this.wind(at, [[0, 0], [dur * 0.7, level * 0.2], [dur * 0.97, level * 0.8], [dur, 0]], { type: 'lowpass', path: [[0, 90], [dur, 260]], q: 0.3, room: 0.1 });
	}

	/** Paper, a sleeve, a card sliding: short uneven strokes. */
	rustle(at, { dur = 0.35, level = 0.12, pan = 0 } = {}) {
		this.heard(at, 'rustle');
		for (let t = 0, i = 0; t < dur; i++) {
			const long = 0.03 + 0.07 * rand(at, i), top = level * (0.3 + 0.9 * rand(at, i, 1)) * Math.sin(Math.PI * Math.min(1, (t + 0.03) / dur));
			this.wind(at + t, [[0, 0], [long * 0.3, top], [long, 0]], { path: [[0, 2600 + 2600 * rand(at, i, 2)], [long, 1900]], q: 0.5, pan: [pan, pan], room: 0.08 });
			t += long * 0.7;
		}
	}

	/** A place: air that never stands still. `tone` is its centre in Hz: 200 a room, 500 wind, 900 sea or leaves. */
	air(at = 0, { dur = this.duration - at, level = 0.03, tone = 500, sway = 0.5 } = {}) {
		const steps = Math.max(4, Math.ceil(dur / 0.9)), moving = (seed, base, amount) => Array.from({ length: steps + 1 }, (_, i) => [i / steps * dur, base * (1 + amount * (rand(seed, i) * 2 - 1))]);
		const fade = list => list.map(([t, v]) => [t, v * Math.min(1, t / Math.min(1, dur * 0.2), (dur - t) / Math.min(1.2, dur * 0.2))]);
		this.wind(at, fade(moving(1, level, sway)), { type: 'lowpass', path: moving(2, tone, 0.3), q: 0.2, pan: [-0.35, -0.1], room: 0 });
		this.wind(at, fade(moving(3, level * 0.8, sway)), { type: 'lowpass', path: moving(4, tone * 0.8, 0.3), q: 0.2, pan: [0.35, 0.1], room: 0 });
	}

	//#endregion
	//#region Music, for films that have some

	/**
	 * A felted piano. `soft` 0-1 is how gently it is played. Use it in phrases with room between notes and
	 * chords: evenly repeated short notes are a ringtone, and Volt's check says so.
	 */
	piano(at, notes, { level = 0.3, dur = 3, soft = 0.6, pan = 0, room = 0.3 } = {}) {
		const chord = [notes].flat();
		this.events.push({ at, name: 'note', count: chord.length });
		chord.forEach((note, i) => {
			const f = hz(note), key = `piano:${note}:${soft.toFixed(2)}:${dur.toFixed(2)}`;
			let buffer = this.kept.get(key);
			if (!buffer) {
				// Partials run sharp of whole multiples, high ones die first, and each key has strings that beat.
				const stiff = 0.00028 * Math.pow(f / 262, 1.2), partials = [], most = Math.min(22, Math.floor(9000 / f));
				for (let n = 1; n <= most; n++) {
					const own = f * n * Math.sqrt(1 + stiff * n * n), level1 = Math.abs(Math.sin(Math.PI * n * 0.127)) / Math.pow(n, 0.9 + soft * 0.9) * Math.exp(-own / (1500 + (1 - soft) * 5200));
					const life = 3.4 * Math.pow(262 / f, 0.55) / (1 + 0.42 * (n - 1));
					for (const cents of [-0.7, 0.8]) { partials.push([6.2832 * own * Math.pow(2, cents / 1200), level1, life * (cents < 0 ? 1 : 0.62), rand(n, f) * 6.28]); }
				}
				let felt = 0, n = Math.round(f);
				buffer = this.buffer(Math.min(dur, 6), t => {
					let y = 0;
					for (const [w, a, life, phase] of partials) { y += a * Math.exp(-t / life) * Math.sin(w * t + phase); }
					felt += 0.09 * ((rand(++n, 5) * 2 - 1) - felt);
					return (y * 0.5 + felt * Math.exp(-t / 0.018) * 0.5) * Math.min(1, t * (180 + 900 * (1 - soft))) * Math.min(1, Math.max(0, dur - t) / Math.min(0.5, dur * 0.3));
				});
				this.kept.set(key, buffer);
			}
			// Hands are not machines: a chord rolls by a few milliseconds.
			this.put(buffer, at + i * (0.006 + 0.012 * rand(at, i)), { level: level * (0.85 + 0.25 * rand(at, i, 1)) / Math.sqrt(chord.length), pan: pan + (i - (chord.length - 1) / 2) * 0.12, room, bus: this.music });
		});
	}

	/** A small string section holding a chord: each player with a vibrato and a bow of their own. `bright` 0-1. */
	strings(at, notes, { dur = 4, level = 0.1, bright = 0.35, attack = Math.min(1.1, dur * 0.35), release = Math.min(1.6, dur * 0.4), room = 0.45 } = {}) {
		const start = Math.max(0, at), end = start + dur;
		[notes].flat().forEach((note, i, all) => {
			const f = hz(note);
			for (let player = 0; player < 4; player++) {
				const wave = this.context.createOscillator(), sway = this.context.createOscillator(), depth = this.context.createGain(), body = this.context.createBiquadFilter(), top = this.context.createBiquadFilter(), gain = this.context.createGain(), side = this.context.createStereoPanner();
				const r = k => rand(f, player, k);
				wave.type = 'sawtooth';
				wave.frequency.value = f;
				wave.detune.value = (r(1) - 0.5) * 15;
				sway.frequency.value = 4.6 + r(2) * 1.3;
				depth.gain.setValueAtTime(0, start);
				depth.gain.linearRampToValueAtTime(5 + r(3) * 5, start + attack + 0.6);
				sway.connect(depth).connect(wave.detune);
				body.type = 'peaking';
				body.frequency.value = 420 + r(4) * 260;
				body.gain.value = 5;
				top.type = 'lowpass';
				top.Q.value = 0.3;
				top.frequency.setValueAtTime(f * 1.6 + 200, start);
				top.frequency.linearRampToValueAtTime(f * 1.8 + 500 + bright * 3200, start + dur * 0.55);
				top.frequency.linearRampToValueAtTime(f * 1.5 + 220, end);
				const late = attack * (0.75 + r(5) * 0.5), loud = level / Math.sqrt(all.length * 4) * (0.8 + 0.4 * r(6));
				gain.gain.setValueCurveAtTime(Float32Array.from({ length: 24 }, (_, k) => loud * Math.pow(Math.sin(k / 23 * Math.PI / 2), 1.6)), start, late);
				gain.gain.setValueAtTime(loud, Math.max(start + late, end - release));
				gain.gain.linearRampToValueAtTime(0, end + 0.02);
				side.pan.value = (player - 1.5) * 0.32 + (i - all.length / 2) * 0.06;
				wave.connect(body).connect(top).connect(gain).connect(side).connect(this.music);
				const send = this.context.createGain();
				send.gain.value = room;
				side.connect(send).connect(this.room);
				for (const source of [wave, sway]) { source.start(start); source.stop(end + 0.05); }
			}
		});
	}

	/** Drums played on real skins: `of` is kick, tom, snare, rim, shaker or hat. */
	drum(at, of = 'kick', { level = 0.5, pan = 0, room = 0.1 } = {}) {
		if (of !== 'shaker' && of !== 'hat') { this.heard(at, of); }
		const seed = 1 + Math.floor(rand(at * 31) * 4), key = `drum:${of}:${seed}`;
		let buffer = this.kept.get(key);
		if (!buffer) {
			const skin = { kick: [52, 2.1, 0.2, 0.05], tom: [94, 1.5, 0.24, 0.1], snare: [186, 1.25, 0.07, 0.9], rim: [420, 1.02, 0.02, 0.35] }[of];
			let n = seed * 4001, low = 0, last = 0;
			buffer = !skin ? this.buffer(of === 'hat' ? 0.09 : 0.12, t => {
				const white = rand(++n) * 2 - 1, high = white - low;
				low += 0.55 * high;
				return high * (of === 'hat' ? Math.exp(-t / 0.018) : Math.sin(Math.PI * Math.min(1, t / 0.1)) ** 2 * 0.5);
			}) : this.buffer(skin[2] * 5 + 0.08, t => {
				const [f, bend, die, rattle] = skin;
				let y = 0;
				for (const [i, k] of [1, 1.59, 2.14, 2.65].entries()) { y += Math.exp(-t / (die / (1 + i * 0.9))) / (1 + i * 1.6) * Math.sin(6.2832 * f * k * (t + (bend - 1) * 0.022 * (1 - Math.exp(-t / 0.022))) + i); }
				const white = rand(++n) * 2 - 1;
				low += 0.3 * (white - low);
				last += 0.05 * (low - last);
				return Math.tanh((y * 0.8 + (low - last) * (rattle * 1.4 * Math.exp(-t / 0.075) + 0.6 * Math.exp(-t / 0.004))) * 1.2) * Math.min(1, t * 1600);
			});
			this.kept.set(key, buffer);
		}
		this.put(buffer, at, { level: level * (0.88 + 0.2 * rand(at, 3)), pan, room });
	}

	/** A plucked double bass. */
	bass(at, note, { dur = 0.9, level = 0.4 } = {}) {
		const f = hz(note), key = `bass:${note}:${dur}`;
		let buffer = this.kept.get(key);
		if (!buffer) {
			// A string as it is: a burst that runs round a loop and loses its top on every pass.
			const length = Math.round(RATE / f), line = Float32Array.from({ length }, (_, i) => (rand(i, f) * 2 - 1) * 0.6 + Math.sin(i / length * 6.2832) * 0.7);
			let i = 0, held = 0;
			buffer = this.buffer(dur + 0.1, t => {
				const now = line[i], next = line[(i + 1) % length];
				held += 0.45 * ((now + next) * 0.4985 - held);
				line[i] = held;
				i = (i + 1) % length;
				return now * Math.min(1, t * 500) * Math.min(1, Math.max(0, dur - t) / 0.12);
			});
			this.kept.set(key, buffer);
		}
		this.put(buffer, at, { level, room: 0.05, bus: this.music });
	}

	/** A sound file, from `start` seconds into it. */
	async file(src, at = 0, { level = 1, start = 0, dur, fade = 0.02 } = {}) {
		const bytes = await fetch(new URL(src, document.baseURI)).then(response => {
			if (!response.ok) { throw new Error(`${src}: ${response.status}`); }
			return response.arrayBuffer();
		});
		const buffer = await this.context.decodeAudioData(bytes);
		this.heard(at, 'file');
		const long = Math.min(dur ?? buffer.duration - start, this.duration - at);
		const source = this.context.createBufferSource();
		const gain = this.context.createGain();
		source.buffer = buffer;
		gain.gain.setValueAtTime(0, at);
		gain.gain.linearRampToValueAtTime(level, at + fade);
		gain.gain.setValueAtTime(level, Math.max(at + fade, at + long - fade));
		gain.gain.linearRampToValueAtTime(0, at + long);
		source.connect(gain).connect(this.out);
		source.start(at, start, long);
	}

	/** Pulls the music down while something matters: a voice, silence before the big moment. */
	duck(at, dur, { to = 0.25, fade = 0.2 } = {}) {
		this.music.gain.setValueAtTime(1, Math.max(0, at - fade));
		this.music.gain.linearRampToValueAtTime(to, Math.max(0.001, at));
		this.music.gain.setValueAtTime(to, at + dur);
		this.music.gain.linearRampToValueAtTime(1, at + dur + fade * 2);
	}

	/** Beat times between two moments: `for (const { at, bar, beat } of s.beats({ bpm: 120 }))`. */
	beats({ bpm = 120, from = 0, to = this.duration, per = 1 } = {}) {
		const step = 60 / bpm / per;
		return Array.from({ length: Math.max(0, Math.ceil((to - from) / step - 1e-6)) }, (_, i) => ({ at: from + i * step, index: i, beat: Math.floor(i / per) % 4, bar: Math.floor(i / per / 4) }));
	}

	//#endregion
}

/** The film's sound as a finished stereo buffer at `loudness` LUFS, peaks held under -1 dB. */
export async function mix(film, loudness = -14) {
	const score = film.source?.score ?? film.score;
	if (!score) { return undefined; }
	// Played as the film was written: what a person cut out of it comes out of the finished mix.
	const duration = film.source?.duration ?? film.duration;
	const context = new OfflineAudioContext(2, Math.ceil(duration * RATE), RATE);
	const sound = new Sound(context, duration);
	await score.call(film, sound);
	const played = await context.startRendering();
	const { cuts = [], volume = 1 } = film.edits ?? {};
	const buffer = editSound(played, { cuts }, (channels, length, rate) => new AudioBuffer({ numberOfChannels: channels, length, sampleRate: rate }));
	const before = await measure(buffer);
	if (before.loudness > -60) { limit(buffer, Math.pow(10, (loudness - before.loudness) / 20)); }
	if (volume !== 1) { for (let c = 0; c < buffer.numberOfChannels; c++) { const data = buffer.getChannelData(c); for (let i = 0; i < data.length; i++) { data[i] *= volume; } } }
	const events = sound.events.filter(event => !cuts.some(([a, b]) => event.at >= a && event.at < b)).map(event => cuts.length ? { ...event, at: toEdited(event.at, cuts) } : event);
	return { buffer, events: events.sort((a, b) => a.at - b.at), ...await measure(buffer) };
}

/** Gain with a short look-ahead, so peaks bend instead of clipping. */
function limit(buffer, gain) {
	const ceiling = 0.89, ahead = 240, channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
	const length = buffer.length;
	const need = new Float32Array(length);
	for (let i = 0; i < length; i++) {
		const peak = Math.max(Math.abs(channels[0][i]), Math.abs(channels[1][i])) * gain;
		need[i] = peak > ceiling ? ceiling / peak : 1;
	}
	let now = 1;
	const release = Math.exp(-1 / (0.09 * RATE));
	const line = [];
	let head = 0;
	for (let i = 0; i < length + ahead; i++) {
		if (i < length) {
			while (line.length > head && need[line[line.length - 1]] >= need[i]) { line.pop(); }
			line.push(i);
		}
		const at = i - ahead;
		if (at < 0) { continue; }
		while (line[head] < at) { head++; }
		const target = need[line[head]] ?? 1;
		now = target < now ? now + (target - now) * 0.06 : 1 - (1 - now) * release;
		const k = Math.min(now, need[at]) * gain;
		channels[0][at] *= k;
		channels[1][at] *= k;
	}
}

/** Integrated loudness (BS.1770, gated), peak, and where it is silent. */
export async function measure(buffer) {
	const context = new OfflineAudioContext(2, buffer.length, RATE);
	const source = context.createBufferSource();
	source.buffer = buffer;
	const shelf = context.createBiquadFilter();
	shelf.type = 'highshelf';
	shelf.frequency.value = 1500;
	shelf.gain.value = 4;
	const pass = context.createBiquadFilter();
	pass.type = 'highpass';
	pass.frequency.value = 38;
	pass.Q.value = 0.5;
	source.connect(shelf).connect(pass).connect(context.destination);
	source.start();
	const weighed = await context.startRendering();
	const block = Math.round(0.4 * RATE), hop = block / 4;
	const powers = [];
	const a = weighed.getChannelData(0), b = weighed.getChannelData(1);
	for (let start = 0; start + block <= weighed.length || start === 0; start += hop) {
		let sum = 0;
		const end = Math.min(weighed.length, start + block);
		for (let i = start; i < end; i++) { sum += a[i] * a[i] + b[i] * b[i]; }
		powers.push(sum / Math.max(1, end - start));
		if (end === weighed.length) { break; }
	}
	const lufs = power => power > 0 ? -0.691 + 10 * Math.log10(power) : -100;
	const mean = list => list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);
	const open = powers.filter(power => lufs(power) > -70);
	const gated = open.filter(power => lufs(power) > lufs(mean(open)) - 10);
	let peak = 0;
	for (let c = 0; c < buffer.numberOfChannels; c++) {
		for (const value of buffer.getChannelData(c)) { peak = Math.max(peak, Math.abs(value)); }
	}
	const silences = [];
	powers.forEach((power, i) => {
		const at = i * hop / RATE;
		if (lufs(power) > -48) { return; }
		const last = silences[silences.length - 1];
		if (last && at - last[1] < 0.25) { last[1] = at; } else { silences.push([at, at]); }
	});
	return { loudness: gated.length ? lufs(mean(gated)) : -100, peak: 20 * Math.log10(peak || 1e-5), silences: silences.map(([from, to]) => [from, to + 0.4]).filter(([from, to]) => to - from > 0.6) };
}
