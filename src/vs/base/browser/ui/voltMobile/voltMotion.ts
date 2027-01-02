/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's motion: one set of springs, and a way to move an element on one that the compositor
// runs. motion's spring() (vendor/motion.js) gives the physics, including the speed a finger let go
// at; the curve is sampled at 120 Hz into Web Animations keyframes, so a settle costs nothing on the
// main thread per frame and keeps its pace while the page is busy. Only transform and opacity move.

import { animate, spring } from './vendor/motion.js';
import { getVoltViewport } from './voltViewport.js';

export interface IVoltSpring {
	readonly stiffness: number;
	readonly damping: number;
	readonly mass: number;
}

/**
 * The springs, by what they move. Critically damped or close to it: things arrive without a wobble
 * a finger would have to wait out.
 */
export const VoltSprings = {
	/** A page the finger let go of, going back into place or away: quick, no overshoot. */
	settle: { stiffness: 520, damping: 48, mass: 1 },
	/** A page arriving after a swipe: a little slower than the one leaving, so the eye follows it in. */
	arrive: { stiffness: 360, damping: 36, mass: 1 },
	/** Small things under a finger (a pull's spinner, a button springing back). */
	snappy: { stiffness: 700, damping: 42, mass: 1 },
} as const satisfies Record<string, IVoltSpring>;

/** The rate the curve is sampled at: a keyframe per frame of a 120 Hz screen. */
const SAMPLE_MS = 1000 / 120;
/** No settle runs longer than this, whatever the spring: a cap, not a target. */
const MAX_MS = 1200;

/** The user asked for less motion: settles jump to their end, or fade. */
export function voltReducedMotion(): boolean {
	return getVoltViewport()?.state.reducedMotion ?? false;
}

export interface IVoltSpringMotion {
	/** Resolves when the element is at rest at the target (or the motion was stopped). */
	readonly finished: Promise<void>;
	/** Stops where it is now, leaves the element there, and returns that offset in px. */
	stop(): number;
}

export interface IVoltSpringTranslateOptions {
	/** Speed at the start in px/s, in the direction of travel or against it (a finger's release speed). */
	readonly velocity?: number;
	readonly spring?: IVoltSpring;
	/** Opacity from and to, moved on the same curve. */
	readonly opacity?: readonly [number, number];
	/** Leave the transform (and opacity) at the target after the end instead of clearing it. */
	readonly keep?: boolean;
}

function translate(axis: 'x' | 'y', px: number): string {
	return axis === 'x' ? `translate3d(${px}px, 0, 0)` : `translate3d(0, ${px}px, 0)`;
}

/**
 * Moves `element` along `axis` from `from` to `to` (px, as a translate) on a spring. The samples are
 * kept, so `stop()` knows where the element is without reading the page. At the end the animation
 * is dropped and the element's inline transform is cleared when `to` is 0 (or set to `to` with `keep`).
 */
export function springTranslate(element: HTMLElement, axis: 'x' | 'y', from: number, to: number, options: IVoltSpringTranslateOptions = {}): IVoltSpringMotion {
	const physics = options.spring ?? VoltSprings.settle;
	const values: number[] = [];
	if (voltReducedMotion() || from === to) {
		values.push(to);
	} else {
		const curve = spring({ keyframes: [from, to], velocity: options.velocity ?? 0, ...physics, restDelta: 0.5, restSpeed: 10 });
		for (let t = 0; t <= MAX_MS; t += SAMPLE_MS) {
			const step = curve.next(t);
			values.push(step.value);
			if (step.done) {
				break;
			}
		}
		values[values.length - 1] = to;
	}
	const [opacityFrom, opacityTo] = options.opacity ?? [1, 1];
	const fade = !!options.opacity;
	const range = to - from;
	const frames: Keyframe[] = values.map(value => {
		const frame: Keyframe = { transform: translate(axis, value) };
		if (fade) {
			const progress = range === 0 ? 1 : (value - from) / range;
			frame.opacity = opacityFrom + (opacityTo - opacityFrom) * Math.min(1, Math.max(0, progress));
		}
		return frame;
	});
	const commit = (value: number, opacity: number | undefined) => {
		const rest = !options.keep && value === 0;
		element.style.transform = rest ? '' : translate(axis, value);
		if (fade) {
			element.style.opacity = rest && opacity === 1 ? '' : String(opacity);
		}
	};
	if (frames.length < 2) {
		commit(to, fade ? opacityTo : undefined);
		return { finished: Promise.resolve(), stop: () => to };
	}
	const duration = (frames.length - 1) * SAMPLE_MS;
	const animation = element.animate(frames, { duration, easing: 'linear', fill: 'both' });
	let done = false;
	/** Where it came to rest: the target, or where a stop left it. */
	let restedAt = to;
	const finished = animation.finished.then(() => {
		if (!done) {
			done = true;
			commit(to, fade ? opacityTo : undefined);
			animation.cancel();
		}
	}, () => { /* stopped */ });
	return {
		finished,
		stop: () => {
			if (done) {
				return restedAt;
			}
			done = true;
			const time = typeof animation.currentTime === 'number' ? animation.currentTime : 0;
			const index = Math.min(values.length - 1, Math.max(0, Math.round(time / SAMPLE_MS)));
			const value = values[index];
			restedAt = value;
			const progress = range === 0 ? 1 : (value - from) / range;
			commit(value, fade ? opacityFrom + (opacityTo - opacityFrom) * Math.min(1, Math.max(0, progress)) : undefined);
			animation.cancel();
			return value;
		},
	};
}

/**
 * A short fade (and optional rise) for something that appears where a finger cannot drag it: motion's
 * compositor animate(). Nothing under reduced motion.
 */
export function voltAppear(element: HTMLElement, rise = 0): void {
	if (voltReducedMotion()) {
		return;
	}
	const keyframes: Record<string, readonly (string | number)[]> = { opacity: [0, 1] };
	if (rise) {
		keyframes.transform = [`translate3d(0, ${rise}px, 0)`, 'translate3d(0, 0, 0)'];
	}
	animate(element, keyframes, { duration: 0.18, ease: [0.2, 0.8, 0.2, 1] });
}
