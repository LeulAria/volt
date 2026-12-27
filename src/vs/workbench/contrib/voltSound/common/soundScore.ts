/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { clamp, ISoundscape, SOUND_IDENTITY, SoundLayer, seededRandom } from './soundIdentity.js';

/**
 * The composer. Music comes in sections of one chord each, 15 to 25 seconds long, whose sounds
 * reach into the next one. Nothing is a loop: each section is written from the seed, its number
 * and the chord before it.
 *
 * Harmony is kept consonant by construction. A key here is six notes of the major scale (the
 * seventh, the only note that would grind against the root, is left out), and the fourth is
 * played in the bass only, where the third above it makes an open major seventh.
 */

export interface ISoundNote {
	readonly layer: SoundLayer;
	readonly midi: number;
	/** Seconds from the start of the section, and how long it is held. */
	readonly at: number;
	readonly length: number;
	/** 0-1. */
	readonly level: number;
	/** -1 to 1. */
	readonly pan: number;
	/** Which agent's voice it is (`voices` only). */
	readonly seat?: number;
}

/** Where the music stands between two sections. */
export interface ISoundHarmony {
	readonly index: number;
	/** The key, in semitones from the identity's centre: 0, a fifth up or a fifth down. */
	readonly region: number;
	/** The chord's root as semitones above the key note. */
	readonly degree: number;
	/** This chord leads to another key: its tones belong to both. */
	readonly pivotTo?: number;
	/** The chord's notes as last voiced, so the next chord moves as little as it can. */
	readonly voicing: readonly number[];
	readonly bass: number;
	readonly sinceRegion: number;
}

export interface ISoundSection {
	readonly harmony: ISoundHarmony;
	readonly bpm: number;
	/** Seconds to the next section. The stems ring past it by {@link SECTION_TAIL}. */
	readonly length: number;
	readonly notes: readonly ISoundNote[];
	/** Pitch classes the chord's melody and cues may use. */
	readonly tones: readonly number[];
}

export interface ISoundWish {
	/** 0-1: how much happens within a section. */
	readonly density: number;
	readonly intensity: number;
	/** Agent seats in use. */
	readonly seats: readonly number[];
}

/** Seconds a section's sounds may ring into the next one. */
export const SECTION_TAIL = 7;

/** Chords by the degree of their root: the tones over it, in order of importance. */
const CHORDS: Readonly<Record<number, readonly number[]>> = {
	0: [0, 7, 2, 4, 9],
	2: [2, 9, 0, 7, 4],
	5: [0, 9, 4, 7],
	7: [7, 2, 9, 0],
	9: [9, 4, 0, 2, 7],
};

/** Where each chord likes to go, with weights. */
const MOVES: Readonly<Record<number, readonly (readonly [number, number])[]>> = {
	0: [[5, 3], [9, 3], [2, 2], [7, 1]],
	2: [[5, 2], [7, 2], [0, 1.5], [9, 1.5]],
	5: [[0, 3], [9, 2], [2, 1.5], [7, 1]],
	7: [[5, 2], [0, 2], [9, 2]],
	9: [[5, 3], [0, 2], [2, 2], [7, 1]],
};

/** A key change comes after this many sections at the earliest (five minutes or so). */
const REGION_SECTIONS = 16;

function pick<T>(random: () => number, options: readonly (readonly [T, number])[]): T {
	let at = random() * options.reduce((sum, option) => sum + option[1], 0);
	for (const [value, weight] of options) {
		at -= weight;
		if (at <= 0) {
			return value;
		}
	}
	return options[options.length - 1][0];
}

/** The chord's tones as pitch classes of the key (0 is the key note). */
function tonesOf(harmony: Pick<ISoundHarmony, 'degree' | 'pivotTo' | 'region'>): readonly number[] {
	const tones = CHORDS[harmony.degree];
	if (harmony.pivotTo === undefined) {
		return tones;
	}
	// Going up a fifth, the note the new key does not know is the key note itself; going down, the third.
	const foreign = isUp(harmony.region, harmony.pivotTo) ? 0 : 4;
	return tones.filter(tone => tone !== foreign);
}

/** Keys as distances from home, a fifth up (7) or down (-7); a fourth is the same key an octave apart. */
function keyRegion(semitones: number): number {
	const within = ((semitones % 12) + 12) % 12;
	return within === 5 ? -7 : within;
}

function isUp(from: number, to: number): boolean {
	return ((to - from) % 12 + 12) % 12 === 7;
}

function rootOf(region: number, scape: ISoundscape): number {
	return SOUND_IDENTITY.keyCentre + region + scape.transpose;
}

/** Pitch classes (0 is C) a chord's melody and cues may use. */
export function chordPitchClasses(harmony: ISoundHarmony, scape: ISoundscape): number[] {
	return tonesOf(harmony).map(tone => (((rootOf(harmony.region, scape) + tone) % 12) + 12) % 12);
}

/** Every pitch class of the key, bass-only fourth included: what a listener hears as "in tune". */
export function keyPitchClasses(harmony: ISoundHarmony, scape: ISoundscape): number[] {
	return [0, 2, 4, 5, 7, 9].map(tone => (((rootOf(harmony.region, scape) + tone) % 12) + 12) % 12);
}

function voice(random: () => number, pitchClasses: readonly number[], before: readonly number[]): number[] {
	const [low, high] = SOUND_IDENTITY.chord;
	const candidates: number[] = [];
	for (let midi = low; midi <= high; midi++) {
		if (pitchClasses.includes(midi % 12)) {
			candidates.push(midi);
		}
	}
	const size = Math.min(pitchClasses.length, 4);
	let best: number[] = [];
	let bestCost = Infinity;
	for (let attempt = 0; attempt < 60; attempt++) {
		const chosen: number[] = [];
		for (const pitchClass of pitchClasses.slice(0, size)) {
			const options = candidates.filter(midi => midi % 12 === pitchClass);
			chosen.push(options[Math.floor(random() * options.length)]);
		}
		chosen.sort((a, b) => a - b);
		let cost = random() * 2;
		let seconds = 0;
		for (let i = 1; i < chosen.length; i++) {
			const gap = chosen[i] - chosen[i - 1];
			if (gap < 2 || (gap < 3 && chosen[i - 1] < SOUND_IDENTITY.mudBelow)) {
				cost += 100;
			}
			seconds += gap === 2 ? 1 : 0;
			// Open chords breathe: fourths and fifths between neighbours, not a stack of thirds, no holes.
			cost += gap >= 4 && gap <= 9 ? 0 : 1.2;
		}
		cost += seconds > 1 ? 6 : seconds;
		if (before.length) {
			for (const midi of chosen) {
				cost += Math.min(...before.map(other => Math.abs(other - midi))) * 0.7;
			}
		} else {
			cost += Math.abs(chosen.reduce((sum, midi) => sum + midi, 0) / chosen.length - 65) * 0.4;
		}
		// Voicings drift upwards or downwards if nothing holds them.
		cost += Math.abs(chosen.reduce((sum, midi) => sum + midi, 0) / chosen.length - 65.5) * 0.35;
		if (cost < bestCost) {
			bestCost = cost;
			best = chosen;
		}
	}
	return best;
}

function bassOf(region: number, degree: number, scape: ISoundscape, before: number | undefined): number {
	const [low, high] = SOUND_IDENTITY.bass;
	const pitchClass = (rootOf(region, scape) + degree) % 12;
	const options: number[] = [];
	for (let midi = low; midi <= high; midi++) {
		if (midi % 12 === pitchClass) {
			options.push(midi);
		}
	}
	const near = before ?? 43;
	return options.reduce((a, b) => Math.abs(b - near) < Math.abs(a - near) ? b : a);
}

export function firstHarmony(seed: number, scape: ISoundscape): ISoundHarmony {
	const random = seededRandom(seed, 0, 11);
	const base = { index: 0, region: 0, degree: scape.home, sinceRegion: 0 };
	return { ...base, bass: bassOf(0, scape.home, scape, undefined), voicing: voice(random, tonesOf(base).map(tone => (rootOf(0, scape) + tone) % 12), []) };
}

/** The same chord as another soundscape would play it, so two of them can cross without a clash. */
export function carryHarmony(from: ISoundHarmony, fromScape: ISoundscape, to: ISoundscape, seed: number): ISoundHarmony {
	if (fromScape.transpose === to.transpose) {
		return { ...from, sinceRegion: 0 };
	}
	// Their keys are a fourth apart: usually the other one has the same key as a neighbour of its own.
	const region = keyRegion(from.region + fromScape.transpose - to.transpose);
	if (region === 0 || region === 7 || region === -7) {
		const { pivotTo: _pivotTo, ...rest } = from;
		return { ...rest, region, sinceRegion: 0 };
	}
	return { ...firstHarmony(seed, to), index: from.index };
}

/** The next chord, and now and then the turn into a neighbouring key. */
export function nextHarmony(from: ISoundHarmony, seed: number, scape: ISoundscape): ISoundHarmony {
	const index = from.index + 1;
	const random = seededRandom(seed, index, 11);
	let region = from.region;
	let degree: number;
	let pivotTo: number | undefined;
	let sinceRegion = from.sinceRegion + 1;
	if (from.pivotTo !== undefined) {
		region = from.pivotTo;
		sinceRegion = 0;
		// Arrive on a chord both ears already know.
		degree = 0;
	} else {
		degree = pick(random, MOVES[from.degree].map(([to, weight]) => [to, to === scape.home ? weight * scape.pull : weight] as const));
		if (sinceRegion >= REGION_SECTIONS && random() < 0.3) {
			// Up a fifth and home again, or down a fifth and home again: never further from D.
			pivotTo = region === 0 ? (random() < 0.5 ? 7 : -7) : 0;
			degree = isUp(region, pivotTo) ? 7 : 0;
		}
	}
	const next = { index, region, degree, sinceRegion, ...(pivotTo !== undefined ? { pivotTo } : {}) };
	const pitchClasses = tonesOf(next).map(tone => (((rootOf(region, scape) + tone) % 12) + 12) % 12);
	return { ...next, bass: bassOf(region, degree, scape, from.bass), voicing: voice(random, pitchClasses, from.voicing) };
}

export function sectionLength(harmony: ISoundHarmony, seed: number, scape: ISoundscape): { readonly bpm: number; readonly length: number } {
	const random = seededRandom(seed, harmony.index, 13);
	const [slow, fast] = SOUND_IDENTITY.tempo;
	const bpm = clamp(scape.tempo + (random() - 0.5) * 2, slow, fast);
	const beats = pick(random, [[16, 3], [20, 2], [24, 1]]);
	return { bpm, length: beats * 60 / bpm };
}

/** Writes one section. The same arguments always give the same notes. */
export function composeSection(harmony: ISoundHarmony, seed: number, scape: ISoundscape, wish: ISoundWish): ISoundSection {
	const { bpm, length } = sectionLength(harmony, seed, scape);
	const random = seededRandom(seed, harmony.index, 17);
	const beat = 60 / bpm;
	const notes: ISoundNote[] = [];
	const { voicing, bass } = harmony;
	const tones = chordPitchClasses(harmony, scape);

	// The bed: root, fifth-ish middle and one colour, held from edge to edge.
	notes.push({ layer: 'bed', midi: bass, at: 0, length: length + 5, level: 0.8, pan: 0 });
	voicing.slice(0, 3).forEach((midi, i) => notes.push({ layer: 'bed', midi, at: i * 0.35 * random(), length: length + 4.4 + random(), level: 0.62 - i * 0.08, pan: (i - 1) * 0.3 }));

	// Strings: the upper voices, swelling in after the chord has settled and gone before it leaves.
	voicing.slice(-2).forEach((midi, i) => {
		const at = length * (0.08 + 0.16 * random()) + i * 1.2;
		notes.push({ layer: 'strings', midi, at, length: length - at + 1.5 * random(), level: 0.7 - i * 0.12, pan: i ? 0.32 : -0.28 });
	});
	// A low string under the busier moments, a fifth over the bass; an octave where that fifth would lean on the next chord's root.
	notes.push({ layer: 'strings', midi: bass + (harmony.degree === 9 ? 12 : 7), at: length * 0.2, length: length * 0.8, level: 0.35 + wish.intensity * 0.3, pan: -0.05 });

	composePiano(notes, random, harmony, tones, length, beat, wish.density * scape.speech);

	// Glow: one or two high tones, each a slow breath.
	const high = tones.map(pitchClass => 84 + ((pitchClass - 84) % 12 + 12) % 12).filter(midi => midi <= 93);
	const breaths = 1 + Math.round(random() + wish.density * 0.6);
	for (let i = 0; i < breaths && high.length; i++) {
		const at = length * ((i + 0.15 + 0.5 * random()) / breaths) * 0.8;
		notes.push({ layer: 'glow', midi: high[Math.floor(random() * high.length)], at, length: 6 + 5 * random(), level: 0.55 + 0.35 * random(), pan: (random() - 0.5) * 1.3 });
	}

	// Pulse: the root felt rather than heard, every other beat, never quite even.
	for (let at = 0, i = 0; at < length - beat; at += beat * 2, i++) {
		notes.push({ layer: 'pulse', midi: bass, at: Math.max(0, at + (random() - 0.5) * 0.03), length: beat * 1.7, level: (i % 2 ? 0.55 : 0.8) * (0.88 + 0.24 * random()), pan: 0 });
	}

	notes.push({ layer: 'air', midi: 60, at: 0, length: length + 4, level: 1, pan: 0 });

	// One tone per agent, in the register its seat gives it.
	for (const seat of wish.seats) {
		notes.push(voiceNote(harmony, seed, seat, tones, length));
	}
	return { harmony, bpm, length, notes, tones };
}

/** An agent's tone in this chord: seats spread over the chord instead of doubling each other. */
export function voiceNote(harmony: ISoundHarmony, seed: number, seat: number, tones: readonly number[], length: number): ISoundNote {
	const random = seededRandom(seed, harmony.index, 19, seat);
	const pitchClass = tones[(seat + Math.floor(random() * 2)) % tones.length];
	const register = [60, 67, 57, 72, 64, 69][seat % 6];
	const midi = register + ((pitchClass - register) % 12 + 12) % 12;
	const at = 0.5 + random() * 2.5;
	return { layer: 'voices', midi: midi > 78 ? midi - 12 : midi, at, length: length - at + 1.5, level: 0.7 + 0.2 * random(), pan: SOUND_IDENTITY.seats[seat % SOUND_IDENTITY.seats.length], seat };
}

/**
 * The piano speaks in short gestures with silence around them. Notes in a gesture are never
 * evenly spaced and never faster than a slow walk, so it cannot turn into a ringtone.
 */
function composePiano(notes: ISoundNote[], random: () => number, harmony: ISoundHarmony, tones: readonly number[], length: number, beat: number, density: number): void {
	if (density <= 0.02) {
		return;
	}
	const range: number[] = [];
	for (let midi = 60; midi <= 81; midi++) {
		if (tones.includes(midi % 12)) {
			range.push(midi);
		}
	}
	const gestures = Math.round(density * 2.4 + random() * 0.9);
	let at = beat * (1 + 2 * random());
	let last = harmony.voicing[harmony.voicing.length - 1];
	for (let i = 0; i < gestures && at < length - 2.5; i++) {
		const kind = pick(random, [['single', 2], ['pair', 3], ['fall', 1.6], ['open', 1.6]] as const);
		const soft = 0.42 + 0.3 * random();
		const near = (reach: number, below = false) => {
			const options = range.filter(midi => midi !== last && Math.abs(midi - last) <= reach && (!below || midi < last));
			const chosen = options.length ? options[Math.floor(random() * options.length)] : range[Math.floor(random() * range.length)];
			last = chosen;
			return chosen;
		};
		const play = (midi: number, level: number) => notes.push({ layer: 'piano', midi, at, length: 5.5, level, pan: clamp((midi - 69) / 40, -0.35, 0.35) });
		if (kind === 'open') {
			// Two hands, a fifth or more apart, rolled by hand.
			const top = near(7);
			const under = [...range].reverse().find(midi => midi <= top - 7) ?? harmony.voicing[0];
			play(under, soft * 0.8);
			at += 0.05 + 0.06 * random();
			play(top, soft);
		} else {
			const count = kind === 'single' ? 1 : kind === 'pair' ? 2 : 3;
			for (let k = 0; k < count && at < length - 1.5; k++) {
				play(near(kind === 'fall' ? 5 : 9, kind === 'fall' && k > 0), soft * (1 - k * 0.12));
				if (k < count - 1) {
					at += beat * (1.05 + 0.75 * random() + k * 0.35);
				}
			}
		}
		at += beat * (3.2 + 4 * random()) * (1.4 - density * 0.6);
	}
}

//#region Cues

/** The only three things that speak up. Each is a phrase in the chord that is sounding. */
export type SoundCueKind = 'approval' | 'finished' | 'failure';

export interface ISoundCueNote {
	readonly voice: 'piano' | 'strings';
	readonly midi: number;
	readonly at: number;
	readonly length: number;
	readonly level: number;
	readonly pan: number;
}

/**
 * Writes a cue over `harmony`, avoiding tones the coming chord would argue with.
 * Approval asks: it climbs and stays open. Finished answers: it opens wide and comes to rest on
 * the root. Failure sinks, low and dark, without alarm.
 */
export function composeCue(kind: SoundCueKind, harmony: ISoundHarmony, scape: ISoundscape, seed: number, next?: ISoundHarmony): ISoundCueNote[] {
	const random = seededRandom(seed, harmony.index, 23, kind.length);
	const here = chordPitchClasses(harmony, scape);
	const there = next ? keyPitchClasses(next, scape) : here;
	const shared = here.filter(tone => there.includes(tone));
	const tones = shared.length >= 3 ? shared : here;
	const root = here[0];
	const at = (pitchClass: number, above: number) => above + ((pitchClass - above) % 12 + 12) % 12;
	const ladder = (low: number, high: number) => {
		const notes: number[] = [];
		for (let midi = low; midi <= high; midi++) {
			if (tones.includes(midi % 12)) {
				notes.push(midi);
			}
		}
		return notes;
	};
	const hand = () => (random() - 0.5) * 0.05;
	switch (kind) {
		case 'approval': {
			const low = at(root, 62);
			const steps = ladder(low, low + 16);
			const middle = steps.find(midi => midi >= low + 5) ?? low + 7;
			const top = steps.find(midi => midi >= middle + 4) ?? middle;
			return [
				{ voice: 'piano', midi: low, at: 0, length: 4.5, level: 0.55, pan: -0.1 },
				{ voice: 'piano', midi: middle, at: 0.62 + hand(), length: 4.5, level: 0.6, pan: 0.02 },
				...(top !== middle ? [{ voice: 'piano' as const, midi: top, at: 1.5 + hand(), length: 5, level: 0.52, pan: 0.12 }] : []),
				{ voice: 'strings', midi: middle, at: 0.3, length: 4.6, level: 0.5, pan: 0.15 },
			];
		}
		case 'finished': {
			const low = at(root, 50);
			const steps = ladder(64, 81);
			const rest = at(root, 67);
			const before = steps.filter(midi => midi > rest && midi <= rest + 5)[0] ?? steps.filter(midi => midi < rest).pop() ?? rest;
			const fifth = ladder(low + 5, low + 12)[0] ?? low + 12;
			return [
				{ voice: 'piano', midi: low, at: 0, length: 6, level: 0.6, pan: -0.18 },
				{ voice: 'piano', midi: fifth, at: 0.07, length: 6, level: 0.46, pan: -0.05 },
				{ voice: 'piano', midi: before, at: 0.16 + hand() * 0.5, length: 5, level: 0.62, pan: 0.1 },
				...(rest !== before ? [{ voice: 'piano' as const, midi: rest, at: 1.32 + hand(), length: 6, level: 0.54, pan: 0.05 }] : []),
				{ voice: 'strings', midi: at(root, 60), at: 0.1, length: 5.6, level: 0.55, pan: -0.2 },
				{ voice: 'strings', midi: fifth + 12, at: 0.4, length: 5.2, level: 0.42, pan: 0.22 },
			];
		}
		case 'failure': {
			const low = at(root, 45);
			const from = ladder(low + 2, low + 9).pop() ?? low + 7;
			return [
				{ voice: 'piano', midi: from, at: 0, length: 4.5, level: 0.5, pan: 0.05 },
				{ voice: 'piano', midi: low, at: 0.95 + hand(), length: 6, level: 0.56, pan: -0.08 },
				{ voice: 'strings', midi: low, at: 0.5, length: 5, level: 0.5, pan: 0 },
			];
		}
	}
}

//#endregion

/** Two notes that grind: a semitone or a minor ninth apart. */
export function grinds(a: number, b: number): boolean {
	const gap = Math.abs(a - b);
	return gap === 1 || gap === 13;
}

export function noteFrequency(midi: number): number {
	return 440 * Math.pow(2, (midi - 69) / 12);
}
