/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// VS Code's Gesture takes a touch over as soon as it starts inside one of its targets (a view, a
// list, a button, a part's title): it cancels the touch, so the browser neither scrolls, nor
// focuses, nor selects, nor clicks, and the widgets answer Gesture's own events instead. That is
// right for what scrolls itself (lists, the code editor). It is wrong for a text field, which then
// cannot be focused by a tap, shows no selection handles and no long-press menu; and for content
// that scrolls natively, which then does not follow the finger. This decides per touch, before
// Gesture sees it: a touch on a field, or on content whose nearest scroller is a native one, stays
// the browser's (Gesture is told to ignore it, and the tap arrives as an ordinary click).

import { addDisposableListener, getWindow, isHTMLElement } from '../../dom.js';
import { Gesture } from '../../touch.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../common/lifecycle.js';

/** Fields the browser edits itself. The code editor and the terminal draw their own text and selection. */
const NATIVE_FIELDS = 'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
const OWN_TEXT = '.monaco-editor, .xterm';

/**
 * Widgets that scroll from Gesture's events or their own touch handling, or that a finger drags:
 * a touch on them is theirs. `.volt-gesture-touch` opts anything else in. A list counts only while
 * it has more rows than it shows (see `listScrolls`).
 */
const GESTURE_OWNERS = '.monaco-list, .monaco-editor, .xterm, .monaco-sash, .minimap, .monaco-scrollable-element.touch-scrolling, .volt-sheet-grabber, .volt-gesture-touch';

export const enum VoltNativeTouch {
	/** A text field: the tap focuses it, a long press selects, the handles and the selection menu are the platform's. */
	Field = 'field',
	/** Content in a natively scrolling container: the browser pans it. */
	Scroll = 'scroll',
}

/** True for a field the browser edits itself (not the code editor's or the terminal's hidden one). */
export function isVoltNativeField(origin: Element): boolean {
	return !!origin.closest(NATIVE_FIELDS) && !origin.closest(OWN_TEXT);
}

/**
 * What the browser should keep of a touch that starts on `origin`, or undefined when VS Code's
 * Gesture handles it as before. `root` is the workbench; the walk stops there.
 */
export function voltNativeTouch(origin: Element, root: HTMLElement): VoltNativeTouch | undefined {
	if (isVoltNativeField(origin)) {
		return VoltNativeTouch.Field;
	}
	const win = getWindow(root);
	for (let el: Element | null = origin; el && root.contains(el); el = el.parentElement) {
		if (!isHTMLElement(el)) {
			continue;
		}
		if (el.classList.contains('monaco-list') && !listScrolls(el)) {
			// A list as tall as its rows (a section of a page) does not scroll: the page around it does.
			continue;
		}
		if (el.matches(GESTURE_OWNERS)) {
			return undefined;
		}
		const tall = el.scrollHeight > el.clientHeight + 1;
		const wide = el.scrollWidth > el.clientWidth + 1;
		if (tall || wide) {
			const style = win.getComputedStyle(el);
			if ((tall && scrolls(style.overflowY)) || (wide && scrolls(style.overflowX))) {
				return VoltNativeTouch.Scroll;
			}
		}
	}
	return undefined;
}

function scrolls(overflow: string): boolean {
	return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

/** A VS Code list with more rows (or wider rows) than it shows: it scrolls itself, from Gesture's events. */
function listScrolls(list: HTMLElement): boolean {
	// eslint-disable-next-line eslint-js/no-restricted-syntax -- the rows element of any VS Code list under the finger, drawn by listView
	const rows = list.querySelector<HTMLElement>(':scope > .monaco-scrollable-element > .monaco-list-rows');
	return !rows || rows.offsetHeight > list.clientHeight + 1 || rows.offsetWidth > list.clientWidth + 1;
}

/**
 * While `enabled()`: touches on text fields and natively scrolling content stay the browser's, and
 * a long press in a field opens the platform's selection menu rather than a menu of ours.
 */
export function installVoltNativeTouch(root: HTMLElement, enabled: () => boolean): IDisposable {
	const store = new DisposableStore();
	const win = getWindow(root);
	/** What Gesture ignores for the touches now on the screen; replaced when the next gesture starts. */
	const ignored = store.add(new DisposableStore());

	// On the window, in the capture phase: Gesture listens on the document and decides at `touchstart`.
	store.add(addDisposableListener(win, 'touchstart', (e: TouchEvent) => {
		if (e.touches.length <= 1) {
			ignored.clear();
		}
		// The finger can land on an icon's SVG: the element that holds it stands for it.
		let target: Node | null = e.target instanceof win.Node ? e.target : null;
		while (target && !isHTMLElement(target)) {
			target = target.parentNode;
		}
		if (enabled() && target && root.contains(target) && voltNativeTouch(target, root)) {
			ignored.add(Gesture.ignoreTarget(target));
		}
	}, { capture: true, passive: true }));

	// A long press in a field: the workbench would put its own Cut/Copy/Paste menu there (and cancel
	// the selection the press started). The event stops here, unprevented, so the platform's shows.
	store.add(addDisposableListener(win, 'contextmenu', (e: MouseEvent) => {
		if (enabled() && isHTMLElement(e.target) && root.contains(e.target) && isVoltNativeField(e.target)) {
			e.stopPropagation();
		}
	}, { capture: true }));

	store.add(toDisposable(() => ignored.clear()));
	return store;
}
