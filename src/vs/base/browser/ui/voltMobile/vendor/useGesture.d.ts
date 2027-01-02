/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Types for the vendored @use-gesture/vanilla bundle (only what Volt uses). The full option and state
// reference is https://use-gesture.netlify.app/docs/options and /docs/state.

export type Vector2 = [number, number];

interface CommonState {
	/** The event that moved the gesture. */
	readonly event: UIEvent;
	readonly target: EventTarget;
	/** First event of the active gesture. */
	readonly first: boolean;
	/** Last event of the active gesture (the finger left, or the gesture was cancelled). */
	readonly last: boolean;
	readonly active: boolean;
	/** The finger (or button) is down. */
	readonly down: boolean;
	/** Number of fingers on the screen. */
	readonly touches: number;
	/** The movement passed the threshold. */
	readonly intentional: boolean;
	/** Elapsed time of the gesture, in ms. */
	readonly elapsedTime: number;
	/** Whatever the handler returned on the previous event of this gesture. */
	readonly memo: unknown;
	/** Ends the gesture now: the handler gets one last event with `canceled` true. */
	cancel(): void;
	readonly canceled: boolean;
}

export interface DragState extends CommonState {
	/** Pointer position now. */
	readonly xy: Vector2;
	/** Pointer position when the gesture started. */
	readonly initial: Vector2;
	/** Displacement since the gesture started (after `axis` and `rubberband`). */
	readonly movement: Vector2;
	/** Cumulative displacement of every gesture, from `from`. */
	readonly offset: Vector2;
	/** Absolute speed per axis, in px/ms. */
	readonly velocity: Vector2;
	/** -1, 0 or 1 per axis. */
	readonly direction: Vector2;
	/** -1, 0 or 1 per axis when the release was a swipe (fast and far enough). */
	readonly swipe: Vector2;
	/** The axis the gesture locked to, once known. */
	readonly axis: 'x' | 'y' | undefined;
	/** The finger barely moved: a tap. */
	readonly tap: boolean;
}

export interface PinchState extends CommonState {
	/** [scale, angle] since the first pinch, from `from`. */
	readonly offset: Vector2;
	/** [scale, angle] change during this pinch. */
	readonly movement: Vector2;
	/** [distance between the fingers, angle]. */
	readonly da: Vector2;
	/** The point between the fingers. */
	readonly origin: Vector2;
}

interface CommonConfig {
	readonly enabled?: boolean;
	readonly eventOptions?: AddEventListenerOptions;
	/** Displacement (px) before the handler fires. */
	readonly threshold?: number | Vector2;
	readonly preventDefault?: boolean;
	/** Elasticity past `bounds`; true is 0.15. */
	readonly rubberband?: boolean | number | Vector2;
}

export interface DragConfig extends CommonConfig {
	/** Only moves on this axis fire; 'lock' keeps the first axis the finger takes. */
	readonly axis?: 'x' | 'y' | 'lock';
	/** Pixels in one direction before the axis is decided, per pointer type. */
	readonly axisThreshold?: Partial<Record<'mouse' | 'touch' | 'pen', number>>;
	/** A tap does not run the drag. */
	readonly filterTaps?: boolean;
	readonly tapsThreshold?: number;
	readonly bounds?: { top?: number; bottom?: number; left?: number; right?: number };
	readonly from?: Vector2 | (() => Vector2);
	readonly pointer?: {
		readonly touch?: boolean;
		readonly mouse?: boolean;
		readonly capture?: boolean;
		readonly keys?: boolean;
		readonly buttons?: number | number[];
	};
	readonly swipe?: {
		/** Minimum release speed per axis, px/ms. */
		readonly velocity?: number | Vector2;
		/** Minimum distance per axis, px. */
		readonly distance?: number | Vector2;
		/** Maximum duration of a swipe, ms. */
		readonly duration?: number;
	};
	readonly delay?: boolean | number;
}

export interface PinchConfig extends CommonConfig {
	readonly scaleBounds?: { min?: number; max?: number };
	readonly from?: Vector2 | (() => Vector2);
	readonly pinchOnWheel?: boolean;
	readonly pointer?: { readonly touch?: boolean };
}

export declare class DragGesture {
	constructor(target: EventTarget, handler: (state: DragState) => unknown, config?: DragConfig);
	destroy(): void;
	setConfig(config: DragConfig): void;
}

export declare class PinchGesture {
	constructor(target: EventTarget, handler: (state: PinchState) => unknown, config?: PinchConfig);
	destroy(): void;
	setConfig(config: PinchConfig): void;
}
