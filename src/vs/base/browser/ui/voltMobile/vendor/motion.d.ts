/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Types for the vendored motion bundle (only what Volt uses). Reference: https://motion.dev/docs/animate
// and https://motion.dev/docs/spring.

export interface SpringOptions {
	/** From and to, in the value's own units. */
	readonly keyframes: readonly number[];
	/** Speed at the start, in the value's units per second (a finger's release speed hands off here). */
	readonly velocity?: number;
	readonly stiffness?: number;
	readonly damping?: number;
	readonly mass?: number;
	/** Distance from the target under which the spring may stop. */
	readonly restDelta?: number;
	/** Speed (units per second) under which the spring may stop. */
	readonly restSpeed?: number;
}

export interface KeyframeGenerator<V> {
	/** The value at `t` ms, and whether the spring has come to rest. */
	next(t: number): { done: boolean; value: V };
	calculatedDuration: number | null;
}

/** motion's spring physics as a generator of values over time. */
export declare function spring(options: SpringOptions): KeyframeGenerator<number>;

export interface AnimationControls extends PromiseLike<void> {
	readonly finished: Promise<unknown>;
	stop(): void;
	cancel(): void;
	complete(): void;
}

export interface AnimateOptions {
	/** Seconds. */
	readonly duration?: number;
	/** Seconds. */
	readonly delay?: number;
	readonly ease?: string | readonly number[];
	readonly type?: typeof spring;
	readonly stiffness?: number;
	readonly damping?: number;
	readonly mass?: number;
	readonly bounce?: number;
	/** Seconds the spring takes to look settled. */
	readonly visualDuration?: number;
}

/** motion/mini's animate(): Web Animations on the compositor, no work on the main thread per frame. */
export declare function animate(element: Element | readonly Element[], keyframes: Record<string, string | number | readonly (string | number)[]>, options?: AnimateOptions): AnimationControls;
