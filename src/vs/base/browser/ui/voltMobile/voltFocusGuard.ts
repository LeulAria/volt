/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A phone opens its keyboard whenever a text field takes focus, whoever gave it. The workbench gives
// it freely: a picker focuses its search box, a page its first field, a closing menu hands focus
// back to the editor. Each one covers half the screen with a keyboard nobody asked for. On a touch
// screen this stands between every such `focus()` and the field: the field takes focus only when
// the person just touched it (or the widget around it), is already typing in it, or pressed a key.
// A finger on a field never comes through here: the browser focuses it itself.

import { addDisposableListener, isHTMLElement } from '../../dom.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../common/lifecycle.js';

/** How long after a touch, a key or a field losing focus a `focus()` still counts as the person's own. */
export const VOLT_FOCUS_INTENT_MS = 700;

/** `<input>` types that open no keyboard. */
const NO_KEYBOARD_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/**
 * Widgets that focus their own hidden or inner field when touched anywhere inside: the code editor
 * and the terminal (a textarea off screen), an input box's frame, the chat composer. Anything else
 * that wraps a field marks itself with `data-volt-focus-scope`.
 */
const EDITABLE_WIDGETS = '.monaco-editor, .monaco-inputbox, .monaco-findInput, .xterm, .volt-agent-composer, [data-volt-focus-scope]';

/** A control beside a field, inside the same widget (Send next to the composer): touching it is not touching the field. */
const CONTROLS = 'button, a[href], select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="switch"], [role="checkbox"], .monaco-button, .action-item, .monaco-custom-toggle';

/** What rises over the page. Focus a field inside one would have taken from a field under it goes to the surface instead. */
const SURFACES = '.volt-sheet, .volt-page, .quick-input-widget, .context-view, .monaco-dialog-box, [role="dialog"]';

export interface IVoltFocusIntent {
	/** Where the last press landed, and when a finger or the mouse last touched down or lifted. */
	readonly pointer?: { readonly target: Element; readonly time: number };
	/** The last key press: a hardware keyboard, or the on-screen one that is already open. */
	readonly keyTime?: number;
	/** The field focus last left, and when: a tap on a control beside a field takes focus for a moment. */
	readonly blur?: { readonly target: Element; readonly time: number };
}

/** True when focusing `element` opens the on-screen keyboard. */
export function voltOpensKeyboard(element: Element): boolean {
	if (!isHTMLElement(element)) {
		return false;
	}
	const tag = element.tagName;
	if (tag === 'INPUT') {
		const input = element as HTMLInputElement;
		return !NO_KEYBOARD_INPUTS.has(input.type) && !input.readOnly && !input.disabled && input.inputMode !== 'none';
	}
	if (tag === 'TEXTAREA') {
		const area = element as HTMLTextAreaElement;
		return !area.readOnly && !area.disabled && area.inputMode !== 'none';
	}
	const editable = element.getAttribute('contenteditable');
	// The code editor's EditContext element takes text without being a field.
	return element.isContentEditable || editable === '' || editable === 'true' || editable === 'plaintext-only'
		|| !!element.editContext || element.classList.contains('native-edit-context');
}

/** The editable widgets `field` is part of, nearest first (an input box in the editor's find bar: the box, then the editor). */
function* widgetsAround(field: Element): Iterable<Element> {
	for (let widget = field.closest(EDITABLE_WIDGETS); widget; widget = widget.parentElement?.closest(EDITABLE_WIDGETS) ?? null) {
		yield widget;
	}
}

/** The two are one field, or parts of one editable widget. */
function sameEditableWidget(a: Element, b: Element): boolean {
	if (a === b || a.contains(b) || b.contains(a)) {
		return true;
	}
	for (const widget of widgetsAround(b)) {
		if (widget.contains(a)) {
			return true;
		}
	}
	return false;
}

/** A press on `pressed` asked for the keyboard of `field`: it landed on the field, its label, or a widget that holds it. */
function pressAsksFor(pressed: Element, field: Element): boolean {
	if (pressed === field || field.contains(pressed)) {
		return true;
	}
	const label = pressed.closest('label');
	if (label && (label.contains(field) || (!!field.id && label.htmlFor === field.id))) {
		return true;
	}
	const control = pressed.closest(CONTROLS);
	for (const widget of widgetsAround(field)) {
		// A control inside the widget is not the field, unless the field is inside the control.
		if (widget.contains(pressed) && (!control || !widget.contains(control) || control.contains(field))) {
			return true;
		}
	}
	return false;
}

/**
 * Whether `target` may take focus now. Anything that opens no keyboard always may. A field may when
 * it (or its own widget) already has focus, when the person pressed a key or touched it within
 * `VOLT_FOCUS_INTENT_MS`, or when focus left it that recently (a tap on Send beside the composer).
 */
export function voltAllowsFocus(target: Element, active: Element | null, intent: IVoltFocusIntent, now: number): boolean {
	if (!voltOpensKeyboard(target)) {
		return true;
	}
	if (active && (active === target || (voltOpensKeyboard(active) && sameEditableWidget(active, target)))) {
		return true;
	}
	const recent = (time: number | undefined) => time !== undefined && now >= time && now - time <= VOLT_FOCUS_INTENT_MS;
	if (recent(intent.keyTime)) {
		return true;
	}
	if (intent.blur && recent(intent.blur.time) && sameEditableWidget(intent.blur.target, target)) {
		return true;
	}
	return !!intent.pointer && recent(intent.pointer.time) && pressAsksFor(intent.pointer.target, target);
}

let bypass = 0;

/**
 * Focuses a field because the person asked to type in it (Rename, New File, Reply), whatever they
 * touched to say so. Everywhere else call `focus()`: on a touch screen the guard decides.
 */
export function voltFocusForUser(element: HTMLElement, options?: FocusOptions): void {
	bypass++;
	try {
		element.focus(options);
	} finally {
		bypass--;
	}
}

/**
 * While `enabled()`, a `focus()` or `select()` on a field in `targetWindow` that the person did not
 * ask for does nothing (see `voltAllowsFocus`). Off, and once disposed, both are the browser's own.
 */
export function installVoltFocusGuard(targetWindow: Window & typeof globalThis, enabled: () => boolean): IDisposable {
	const store = new DisposableStore();
	const doc = targetWindow.document;
	let pointer: { target: Element; time: number } | undefined;
	let keyTime: number | undefined;
	let blur: { target: Element; time: number } | undefined;

	const passive = { capture: true, passive: true };
	store.add(addDisposableListener(targetWindow, 'pointerdown', (e: PointerEvent) => {
		pointer = e.target instanceof targetWindow.Element ? { target: e.target, time: Date.now() } : undefined;
	}, passive));
	// A press held on a field for a moment is still that press when it lifts.
	const lifted = () => {
		if (pointer) {
			pointer.time = Date.now();
		}
	};
	store.add(addDisposableListener(targetWindow, 'pointerup', lifted, passive));
	store.add(addDisposableListener(targetWindow, 'touchend', lifted, passive));
	store.add(addDisposableListener(targetWindow, 'keydown', () => keyTime = Date.now(), passive));
	store.add(addDisposableListener(targetWindow, 'focusout', (e: FocusEvent) => {
		if (e.target instanceof targetWindow.Element && voltOpensKeyboard(e.target)) {
			blur = { target: e.target, time: Date.now() };
		}
	}, passive));

	const blocks = (element: HTMLElement) => bypass === 0 && enabled() && element.ownerDocument === doc
		&& !voltAllowsFocus(element, doc.activeElement, { pointer, keyTime, blur }, Date.now());

	const elementProto = targetWindow.HTMLElement.prototype;
	const nativeFocus = elementProto.focus;
	const guardedFocus = function (this: HTMLElement, options?: FocusOptions): void {
		if (!blocks(this)) {
			nativeFocus.call(this, options);
			return;
		}
		// A field under what just opened still has the keyboard: the surface takes focus from it, so
		// the keyboard goes down and keys reach the surface.
		const active = doc.activeElement;
		const surface = this.closest<HTMLElement>(SURFACES);
		if (isHTMLElement(active) && voltOpensKeyboard(active) && surface && !surface.contains(active)) {
			if (surface.hasAttribute('tabindex')) {
				nativeFocus.call(surface, { preventScroll: true });
			} else {
				active.blur();
			}
		}
	};
	elementProto.focus = guardedFocus;
	store.add(toDisposable(() => {
		if (elementProto.focus === guardedFocus) {
			elementProto.focus = nativeFocus;
		}
	}));

	// Chromium's `select()` focuses the field as well as selecting its text.
	for (const proto of [targetWindow.HTMLInputElement.prototype, targetWindow.HTMLTextAreaElement.prototype]) {
		const nativeSelect = proto.select;
		const guardedSelect = function (this: HTMLInputElement | HTMLTextAreaElement): void {
			if (this === doc.activeElement || !blocks(this)) {
				nativeSelect.call(this);
			}
		};
		proto.select = guardedSelect;
		store.add(toDisposable(() => {
			if (proto.select === guardedSelect) {
				proto.select = nativeSelect;
			}
		}));
	}

	return store;
}
