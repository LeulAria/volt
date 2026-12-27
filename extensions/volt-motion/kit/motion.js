/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Time. A film is a function of time: seek(t) draws second t and nothing else, so any frame can be
// drawn alone, in any order, and picture and sound read the same marks.

import { editable } from 'volt/edits.js';

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, k) => a + (b - a) * k;
/** Where x is between a and b, 0 to 1, clamped. */
export const span = (x, a, b) => a === b ? (x < a ? 0 : 1) : clamp((x - a) / (b - a));
/** x from [a, b] to [c, d], clamped, through an ease. */
export const remap = (x, a, b, c, d, e = linear) => lerp(c, d, e(span(x, a, b)));

const linear = x => x;
const out = power => x => 1 - Math.pow(1 - clamp(x), power);
const into = power => x => Math.pow(clamp(x), power);
const both = power => x => (x = clamp(x)) < 0.5 ? Math.pow(2 * x, power) / 2 : 1 - Math.pow(2 - 2 * x, power) / 2;

/** A CSS cubic-bezier as a function. */
export function bezier(x1, y1, x2, y2) {
	const at = (a, b, s) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
	return x => {
		if (x <= 0) { return 0; }
		if (x >= 1) { return 1; }
		let low = 0, high = 1, s = x;
		for (let i = 0; i < 24; i++) {
			const value = at(x1, x2, s);
			if (Math.abs(value - x) < 1e-5) { break; }
			if (value < x) { low = s; } else { high = s; }
			s = (low + high) / 2;
		}
		return at(y1, y2, s);
	};
}

export const ease = {
	linear,
	/** Leaves the frame: starts slow, ends fast. */
	in: into(3), inQuint: into(5), inExpo: x => x <= 0 ? 0 : Math.pow(2, 10 * clamp(x) - 10),
	/** Arrives: starts fast, settles. */
	out: out(3), outQuint: out(5), outExpo: x => x >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp(x)),
	/** Moves from one rest to another. */
	inOut: both(3), inOutQuint: both(5), inOutSine: x => 0.5 - Math.cos(Math.PI * clamp(x)) / 2,
	/** Overshoots by about 10% and comes back. */
	outBack: x => 1 + 2.70158 * Math.pow(clamp(x) - 1, 3) + 1.70158 * Math.pow(clamp(x) - 1, 2),
	/** The house curves: `glide` for things that arrive, `swing` for a camera, `whip` for a cut on motion. */
	glide: bezier(0.16, 1, 0.3, 1), swing: bezier(0.65, 0, 0.35, 1), whip: bezier(0.85, 0, 0.1, 1),
	hold: x => x >= 1 ? 1 : 0,
};

const mix = (a, b, k) => Array.isArray(a) ? a.map((value, i) => lerp(value, b[i], k)) : lerp(a, b, k);

/**
 * The value of a keyframed number (or list of numbers) at t. `keys` is [[time, value, ease?], ...];
 * the ease of a key shapes the way INTO it. Before the first key it is the first value, after the last the last.
 */
export function key(t, keys) {
	if (t <= keys[0][0]) { return keys[0][1]; }
	for (let i = 1; i < keys.length; i++) {
		const [time, value, curve = ease.inOut] = keys[i];
		if (t < time) {
			return mix(keys[i - 1][1], value, curve(span(t, keys[i - 1][0], time)));
		}
	}
	return keys[keys.length - 1][1];
}

/**
 * A spring released at 0 toward 1, `t` seconds later (closed form, so any frame can be asked for).
 * `bounce` 0 settles without overshoot, 0.3 is lively, 0.6 is rubber. `speed` is swings per second.
 */
export function spring(t, { speed = 2.4, bounce = 0.25 } = {}) {
	if (t <= 0) { return 0; }
	const damping = clamp(1 - bounce, 0.05, 1);
	const w = speed * 2 * Math.PI;
	if (damping >= 1) { return 1 - Math.exp(-w * t) * (1 + w * t); }
	const wd = w * Math.sqrt(1 - damping * damping);
	return 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + (damping * w / wd) * Math.sin(wd * t));
}

/** Rises in `attack` seconds from `at`, then falls over `release`: flashes, hits, recoil. */
export const pulse = (t, at, attack = 0.05, release = 0.4) => t < at ? 0 : t < at + attack ? (t - at) / attack : Math.exp(-(t - at - attack) / release * 4);

/** A body in flight: from y0 to y1 with its top `height` above the start, x along the way 0..1. */
export const arc = (x, y0, y1, height) => lerp(y0, y1, x) + 4 * height * x * (1 - x);
/** Keep the volume when something is squashed: the width that goes with a height. */
export const squash = height => 1 / Math.sqrt(Math.max(0.05, height));

/** A number 0..1 that is always the same for the same seed(s). Use it instead of Math.random. */
export function rand(...seeds) {
	let h = 2166136261;
	for (const seed of seeds) {
		h = Math.imul(h ^ Math.floor(seed * 1013 + 17), 16777619);
		h ^= h >>> 13;
	}
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise, -1 to 1, in one, two or three dimensions. */
export function noise(x, y = 0, z = 0) {
	const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
	const f = v => v * v * v * (v * (v * 6 - 15) + 10);
	const u = f(x - xi), v = f(y - yi), w = f(z - zi);
	const c = (a, b, d) => rand(xi + a, yi + b, zi + d) * 2 - 1;
	return lerp(
		lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
		lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v), w);
}

/** Noise with detail, -1 to 1. */
export function fbm(x, y = 0, z = 0, octaves = 5) {
	let sum = 0, size = 0.5, scale = 1;
	for (let i = 0; i < octaves; i++) {
		sum += size * noise(x * scale + i * 19.1, y * scale - i * 7.7, z * scale);
		size *= 0.5;
		scale *= 2.03;
	}
	return sum;
}

/** Sharp crests: mountains, cracks. 0 to 1. */
export function ridge(x, y = 0, octaves = 6) {
	let sum = 0, size = 0.5, scale = 1, last = 1;
	for (let i = 0; i < octaves; i++) {
		let n = 1 - Math.abs(noise(x * scale + i * 31.7, y * scale + i * 11.3));
		n *= n;
		sum += n * size * last;
		last = n;
		size *= 0.5;
		scale *= 2.07;
	}
	return clamp(sum);
}

/** A hand on the camera: a small [x, y, z] drift that never repeats soon. */
export const handheld = (t, amount = 1, speed = 0.6, seed = 0) => [0, 1, 2].map(i => amount * (noise(t * speed + seed, i * 9.3) + 0.35 * noise(t * speed * 3.1 + seed, i * 4.1 + 50)));

/**
 * Declares the film. `seek(t)` draws second t. Volt's player, renderer and checks all use this object.
 * @param {{
 *   stage?: import('./stage.js').Stage, width?: number, height?: number, fps?: number, duration: number, canvas?: HTMLCanvasElement,
 *   loop?: boolean, marks?: Record<string, number>, ready?: Promise<unknown>,
 *   seek(t: number): void, score?(sound: import('./sound.js').Sound): void | Promise<void>,
 *   words?(t: number): { text: string, x: number, y: number, width: number, height: number, size: number }[],
 * }} definition
 */
export function film(definition) {
	const { stage } = definition;
	const made = { width: stage?.width ?? 1920, height: stage?.height ?? 1080, fps: 60, marks: {}, canvas: stage?.canvas, ...definition };
	editable(made);
	window.film = made;
	window.dispatchEvent(new CustomEvent('volt-film', { detail: made }));
	return made;
}
