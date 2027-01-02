/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's gestures: recognisers from @use-gesture (vendor/useGesture.js) wrapped as disposables,
// and the rules that keep them out of each other's way and out of what a finger already does:
//
//   - one owner per touch: the first gesture that claims a touch has it until the finger lifts;
//   - a horizontal swipe never starts in text (fields, the editor, the terminal) or in something that
//     scrolls sideways and still can in the finger's direction (a row of chips, a wide table);
//   - nothing starts while a sheet, a menu or a dialog is open (voltSurfaces.ts);
//   - the screen's left edge is left to Back (the system's, and a chat's own edge swipe).
//
// Vertical movement stays the browser's: the recognisers listen passively, so native scrolling and its
// momentum are untouched, and a drag on an axis only fires once the finger has taken that axis.
//
// Touch events, in the capture phase (checked with real touches on an Android phone):
//   - pointer events are cancelled as soon as the browser takes the touch for scrolling, which a page
//     that scrolls up and down does for a sideways move too (`touch-action` on an ancestor does not
//     reach past the nearest scroller);
//   - VS Code's Gesture (touch.ts) stops touchmove at the document, so touch listeners on the window in
//     the bubble phase never hear a move; in the capture phase they run before it.

import { getWindow, isHTMLElement, isSVGElement } from '../../dom.js';
import { IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { DragConfig, DragGesture, DragState, PinchConfig, PinchGesture, PinchState } from './vendor/useGesture.js';
import { openVoltSurfaceCount } from './voltSurfaces.js';

export type { DragState, PinchState } from './vendor/useGesture.js';

/** Where a sideways drag belongs to the element itself. */
const OWNS_HORIZONTAL = 'input, textarea, select, [contenteditable="true"], .monaco-editor, .xterm, .monaco-sash, .minimap, canvas, .volt-no-swipe, .volt-sheet, .context-view, .monaco-dialog-box, .quick-input-widget';

/** The strip at the screen's left edge that belongs to Back, in px. */
export const VOLT_BACK_EDGE = 20;

let owner: string | undefined;

/** Claims the current touch for `name`. False when another gesture has it. */
export function claimVoltGesture(name: string): boolean {
	if (owner && owner !== name) {
		return false;
	}
	owner = name;
	return true;
}

/** Gives the touch back (the finger lifted, or the gesture let it go). */
export function releaseVoltGesture(name: string): void {
	if (owner === name) {
		owner = undefined;
	}
}

/** The gesture that has the current touch, if any. */
export function voltGestureOwner(): string | undefined {
	return owner;
}

/** A sheet, menu or dialog is open: page gestures wait. */
export function voltSurfaceOpen(): boolean {
	return openVoltSurfaceCount() > 0;
}

/**
 * Whether a horizontal drag starting at `target` belongs to something under the finger rather than
 * to the page: text, a canvas, or an element that scrolls sideways and can still scroll the way the
 * finger moves (`direction` -1: the finger goes left, the content would scroll to its right).
 * Reads styles, so call it once, when the drag starts.
 */
export function ownsHorizontalDrag(target: EventTarget | null, direction: number, stopAt: Element): boolean {
	// An icon's shape under the finger stands for the element around it.
	let element: HTMLElement | null = isHTMLElement(target) ? target : isSVGElement(target) ? target.parentElement : null;
	while (element && element !== stopAt) {
		if (element.matches(OWNS_HORIZONTAL)) {
			return true;
		}
		if (element.scrollWidth > element.clientWidth + 1) {
			const overflow = getWindow(element).getComputedStyle(element).overflowX;
			if (overflow === 'auto' || overflow === 'scroll') {
				const max = element.scrollWidth - element.clientWidth;
				if (direction < 0 ? element.scrollLeft < max - 1 : element.scrollLeft > 1) {
					return true;
				}
			}
		}
		element = element.parentElement;
	}
	return false;
}

/** Text is selected: a drag extends the selection, it does not move the page. */
export function voltSelectionActive(win: Window): boolean {
	const selection = win.getSelection();
	return !!selection && !selection.isCollapsed && selection.toString().length > 0;
}

/** Passive touch listeners in the capture phase (see above). */
const TOUCH_EVENTS: AddEventListenerOptions = { capture: true, passive: true };

/**
 * A drag recogniser as a disposable, on touch events (see above). Taps are left to clicks
 * (`filterTaps`); the arrow keys do not drag.
 */
export function voltDrag(target: EventTarget, handler: (state: DragState) => unknown, config: DragConfig = {}): IDisposable {
	const gesture = new DragGesture(target, handler, { filterTaps: true, eventOptions: TOUCH_EVENTS, ...config, pointer: { touch: true, keys: false, ...config.pointer } });
	return toDisposable(() => gesture.destroy());
}

/** A two-finger pinch recogniser as a disposable, on touch events. */
export function voltPinch(target: EventTarget, handler: (state: PinchState) => unknown, config: PinchConfig = {}): IDisposable {
	const gesture = new PinchGesture(target, handler, { eventOptions: TOUCH_EVENTS, ...config, pointer: { touch: true, ...config.pointer } });
	return toDisposable(() => gesture.destroy());
}

/**
 * Finger travel past a limit, as iOS resists it: it keeps moving but slower the further it goes.
 * `limit` is the room before resistance starts (0 at the first and last tab), `dimension` the width.
 */
export function voltRubberBand(travel: number, limit: number, dimension: number, coefficient = 0.55): number {
	const sign = Math.sign(travel);
	const distance = Math.abs(travel);
	if (distance <= limit) {
		return travel;
	}
	const over = distance - limit;
	return sign * (limit + (1 - 1 / (over * coefficient / dimension + 1)) * dimension);
}
