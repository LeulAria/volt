/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// For scenes someone plays: keys and mouse, a loop with a steady physics step, and a camera that follows
// like an operator would. Sound uses the same instruments as films, played live.

import { clamp, lerp } from 'volt/motion.js';
import { Sound } from 'volt/sound.js';

/** What is held down, and what the mouse did. `keys.axis('a', 'd')` is -1, 0 or 1. */
export class Keys {
	constructor(target = window) {
		this.held = new Set();
		this.hit = new Set();
		this.mouse = { x: 0, y: 0, dx: 0, dy: 0, down: false };
		const name = event => event.key === ' ' ? 'space' : event.key.toLowerCase();
		target.addEventListener('keydown', event => {
			if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(event.key)) { event.preventDefault(); }
			if (!event.repeat) { this.hit.add(name(event)); }
			this.held.add(name(event));
		});
		target.addEventListener('keyup', event => this.held.delete(name(event)));
		target.addEventListener('blur', () => this.held.clear());
		target.addEventListener('pointermove', event => {
			this.mouse.x = event.clientX / innerWidth * 2 - 1;
			this.mouse.y = 1 - event.clientY / innerHeight * 2;
			this.mouse.dx += event.movementX;
			this.mouse.dy += event.movementY;
		});
		target.addEventListener('pointerdown', () => { this.mouse.down = true; this.hit.add('mouse'); });
		target.addEventListener('pointerup', () => { this.mouse.down = false; });
	}
	is(...names) { return names.some(name => this.held.has(name)); }
	/** Pressed since the last frame. */
	pressed(name) { return this.hit.has(name); }
	axis(less, more) {
		const on = names => [names].flat().some(name => this.held.has(name)) ? 1 : 0;
		return on(more) - on(less);
	}
	end() { this.hit.clear(); this.mouse.dx = this.mouse.dy = 0; }
}

/**
 * Runs a scene. `step(dt)` moves things in equal steps, so it plays the same on every machine;
 * `draw(t, dt)` draws once per frame.
 */
export function run({ step = () => { }, draw, keys, rate = 120 }) {
	let last = performance.now(), saved = 0, t = 0, going = true;
	const frame = now => {
		if (!going) { return; }
		const dt = Math.min(0.1, (now - last) / 1000);
		last = now;
		saved += dt;
		while (saved >= 1 / rate) { step(1 / rate, t); saved -= 1 / rate; t += 1 / rate; }
		draw(t, dt);
		keys?.end();
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
	return { stop() { going = false; }, get time() { return t; } };
}

/** Moves a value toward another, faster the further it is; the same at any frame rate. */
export const follow = (now, to, speed, dt) => Array.isArray(now) ? now.map((value, i) => follow(value, to[i], speed, dt)) : lerp(now, to, 1 - Math.exp(-speed * dt));

/** A camera behind something that moves: it trails, looks ahead, widens with speed and shakes on impact. */
export class Chase {
	/** @param {import('./view.js').View} view */
	constructor(view, { back = 7, up = 2.6, ahead = 6, lag = 5, mm = 32, widest = 20 } = {}) {
		Object.assign(this, { view, back, up, ahead, lag, mm, widest, eye: undefined, aim: undefined, jolt: 0, fast: 0 });
	}
	/** `at` where it is, `heading` the way it faces in radians (0 is -z), `speed` 0-1. `floor(x, z)` keeps the camera above ground. */
	update(dt, { at, heading, speed = 0, floor }) {
		const sin = Math.sin(heading), cos = Math.cos(heading), back = this.back * (1 + speed * 0.22);
		const eye = [at[0] + sin * back, at[1] + this.up, at[2] + cos * back], aim = [at[0] - sin * this.ahead, at[1] + this.up * 0.35, at[2] - cos * this.ahead];
		if (floor) { eye[1] = Math.max(eye[1], floor(eye[0], eye[2]) + 1.1); }
		this.eye = this.eye ? follow(this.eye, eye, this.lag, dt) : eye;
		this.aim = this.aim ? follow(this.aim, aim, this.lag * 1.8, dt) : aim;
		this.fast = follow(this.fast, speed, 3, dt);
		this.jolt *= Math.exp(-6 * dt);
		const t = performance.now() / 1000, shake = this.jolt + this.fast * this.fast * 0.02;
		const s = i => (Math.sin(t * 31 + i * 2) + Math.sin(t * 47 + i * 5)) * 0.5 * shake;
		this.view.shoot([this.eye[0] + s(0), this.eye[1] + s(1), this.eye[2]], [this.aim[0], this.aim[1] + s(2), this.aim[2]], { mm: lerp(this.mm, this.widest, clamp(this.fast)), roll: s(3) * 8 });
	}
	/** An impact: 0.2 a bump, 1 a crash. */
	hit(amount) { this.jolt = Math.max(this.jolt, amount * 0.5); }
}

/** The film instruments, live: `const s = live(); s.play(sound => sound.hit(0, { weight: 0.9 }))`. Starts on the first key or click. */
export function live() {
	let context, sound;
	const wake = () => {
		context ??= new AudioContext();
		void context.resume();
		sound ??= new Sound(context, 1);
	};
	for (const name of ['pointerdown', 'keydown']) { addEventListener(name, wake, { once: true }); }
	return {
		play(make) {
			if (!sound) { return; }
			// The instruments count from 0: hand them the present moment.
			const now = context.currentTime + 0.01;
			make(new Proxy(sound, { get: (target, name) => typeof target[name] !== 'function' ? target[name] : (at, ...rest) => target[name](now + (at ?? 0), ...rest) }));
		},
		get context() { return context; },
	};
}
