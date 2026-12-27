/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What Volt sounds like, as data. The score, the director, the mixer and the quality checks all
 * read their numbers from here, so the identity is changed in one place.
 */

/** Raised when the same seed would no longer give the same music; every log entry and asset carries it. */
export const SOUND_ENGINE_VERSION = '1.0.0';

export type SoundLayer = 'bed' | 'strings' | 'piano' | 'glow' | 'pulse' | 'air' | 'voices';
export const SOUND_LAYERS: readonly SoundLayer[] = ['bed', 'strings', 'piano', 'glow', 'pulse', 'air', 'voices'];

export interface ISoundTimbre {
	/** Where the layer is allowed to live, in Hz. The mixer cuts below; `open` is how far the filter opens. */
	readonly floor: number;
	readonly open: readonly [dark: number, bright: number];
	/** Level in the mix, dB. */
	readonly level: number;
	/** How much goes to the room, 0-1. */
	readonly room: number;
	/** Seconds the level takes to follow the director (a time constant). */
	readonly glide: number;
	/** Layers without content above 10 kHz are rendered at half rate, for half the memory and half the work. */
	readonly rate: 24000 | 48000;
}

export const SOUND_TIMBRES: Readonly<Record<SoundLayer, ISoundTimbre>> = {
	bed: { floor: 48, open: [520, 2400], level: -9, room: 0.34, glide: 2.6, rate: 24000 },
	strings: { floor: 140, open: [1300, 5600], level: -11, room: 0.5, glide: 3.2, rate: 24000 },
	piano: { floor: 90, open: [2200, 8500], level: -6, room: 0.42, glide: 1.6, rate: 48000 },
	glow: { floor: 420, open: [2200, 6500], level: -17, room: 0.7, glide: 3.6, rate: 24000 },
	pulse: { floor: 38, open: [150, 320], level: -13, room: 0.1, glide: 2.8, rate: 24000 },
	air: { floor: 160, open: [2600, 9500], level: -20, room: 0.2, glide: 4, rate: 24000 },
	voices: { floor: 170, open: [800, 2600], level: -16, room: 0.55, glide: 2.2, rate: 24000 },
};

export const SOUND_IDENTITY = {
	/** D and its neighbours a fifth away. Everything ever heard belongs to this family. */
	keyCentre: 62,
	/** Beats per minute. Slow enough that nothing counts for you. */
	tempo: [50, 64] as const,
	/** Where the bass and everything above it may sit, as MIDI notes. */
	bass: [36, 50] as const,
	chord: [54, 77] as const,
	/** Below this note, chord tones stand at least a minor third apart; close low notes turn to mud. */
	mudBelow: 62,
	/** The room: a warm hall, darker as it dies. */
	room: { seconds: 4.2, early: 0.022, darkenPerSecond: 2.1 },
	/** Lows below this are the same in both ears, so a phone or one speaker loses nothing. */
	monoBelow: 170,
	/** Seconds. */
	fade: { open: 5, stop: 0.9, pause: 1.4, soundscape: 7, duckDown: 0.35, duckUp: 2.4 },
	/** LUFS at full volume, and the peak nothing passes (dBTP). */
	loudness: { target: -24, shortTermMax: -19, ceiling: -2 },
	/** How far a voice pulls the music down, dB. */
	duck: -16,
	/** Where agents sit, left to right, in the order they arrive. */
	seats: [-0.36, 0.38, -0.66, 0.68, 0.1, -0.16],
	/** The balance a finished mix must show: each band's share of the whole, dB. */
	balance: {
		sub: { from: 20, to: 60, range: [-60, -8] },
		low: { from: 60, to: 250, range: [-10, 0] },
		lowMid: { from: 250, to: 800, range: [-14, -0.5] },
		mid: { from: 800, to: 2000, range: [-34, -6] },
		presence: { from: 2000, to: 5000, range: [-60, -16] },
		air: { from: 5000, to: 16000, range: [-90, -24] },
	} as const satisfies Record<string, { from: number; to: number; range: readonly [number, number] }>,
} as const;

export type SoundscapeId = 'daylight' | 'dusk' | 'openAir' | 'deepFocus' | 'cinema';

/** The same identity in another light: its own balance of layers, home chord and pace. */
export interface ISoundscape {
	readonly id: SoundscapeId;
	/** dB added to each layer; -60 leaves it out. */
	readonly mix: Readonly<Record<SoundLayer, number>>;
	/** The chord the music comes home to (a degree of the key, in semitones) and how strongly. */
	readonly home: 0 | 2 | 5 | 9;
	readonly pull: number;
	readonly tempo: number;
	/** -1 to 1, added to the director's brightness. */
	readonly light: number;
	/** Scales how often the piano speaks. */
	readonly speech: number;
	/** Semitones: a darker soundscape sits lower. Always a member of the key family. */
	readonly transpose: 0 | -5;
}

export const SOUNDSCAPES: readonly ISoundscape[] = [
	{ id: 'daylight', mix: { bed: 0, strings: -4, piano: 0, glow: -2, pulse: -3, air: -2, voices: 0 }, home: 0, pull: 1.6, tempo: 60, light: 0.12, speech: 1, transpose: 0 },
	{ id: 'dusk', mix: { bed: 1, strings: 0, piano: -3, glow: -6, pulse: -2, air: -4, voices: 0 }, home: 9, pull: 1.8, tempo: 54, light: -0.22, speech: 0.7, transpose: -5 },
	{ id: 'openAir', mix: { bed: -2, strings: -7, piano: -2, glow: 1, pulse: -60, air: 3, voices: 0 }, home: 5, pull: 1.5, tempo: 52, light: -0.04, speech: 0.6, transpose: 0 },
	{ id: 'deepFocus', mix: { bed: 2, strings: -10, piano: -60, glow: -5, pulse: 0, air: 0, voices: -3 }, home: 2, pull: 1.4, tempo: 50, light: -0.12, speech: 0, transpose: 0 },
	{ id: 'cinema', mix: { bed: 0, strings: 4, piano: -2, glow: 0, pulse: 1, air: -5, voices: 1 }, home: 9, pull: 1.3, tempo: 56, light: 0.02, speech: 0.8, transpose: 0 },
];

export const DEFAULT_SOUNDSCAPE: SoundscapeId = 'daylight';

export function soundscape(id: string | undefined): ISoundscape {
	return SOUNDSCAPES.find(entry => entry.id === id) ?? SOUNDSCAPES.find(entry => entry.id === DEFAULT_SOUNDSCAPE)!;
}

export function decibels(gain: number): number {
	return gain > 0 ? 20 * Math.log10(gain) : -Infinity;
}

export function gainOf(db: number): number {
	return db <= -60 ? 0 : Math.pow(10, db / 20);
}

/** A slider's 0-100 as a gain that feels even along its whole length. */
export function volumeGain(percent: number): number {
	const position = Math.min(1, Math.max(0, percent / 100));
	return Number.isFinite(position) ? Math.pow(position, 1.8) : 0;
}

export function clamp(value: number, low: number, high: number): number {
	return Math.min(high, Math.max(low, value));
}

/** A small seeded generator (mulberry32): the same words always give the same music. */
export function seededRandom(...seed: readonly number[]): () => number {
	let state = 0x9e3779b9;
	for (const part of seed) {
		state = Math.imul(state ^ (part | 0), 0x85ebca6b);
		state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35);
		state ^= state >>> 16;
	}
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
