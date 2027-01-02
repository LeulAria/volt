/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a finger feels on a phone: every button, row and card answers a touch at once with a pressed
// state and a ripple from where it was touched (round and centered on icon buttons), and a long
// press opens the element's context menu where the browser does not (iOS Safari never fires
// `contextmenu`). One listener on the workbench covers every control, existing ones included: no
// widget is changed to get it. The ripple is drawn in a layer over the control, so the control's
// own layout, overflow and positioning are never touched.
//
// A control that wants the ripple Android draws on a navigation bar (a circle that grows from the
// finger inside a round clip, whatever the control's own shape) asks for it with `attachVoltRipple`
// and opts out of the shared one with `.volt-no-ripple`.

import './voltMobile.css';
import { $, addDisposableListener, getWindow, isHTMLElement } from '../../dom.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { isIOS } from '../../../common/platform.js';

/** What answers a touch: buttons, menu items, list rows, tabs, toggles, and cards marked for it. */
export const VOLT_TOUCH_INTERACTIVE = [
	'button', 'a[href]', '[role="button"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
	'[role="option"]', '[role="tab"]', '[role="treeitem"]', '[role="checkbox"]', '[role="switch"]', '[role="link"]',
	'.monaco-button', '.action-label', '.monaco-list-row', '.monaco-custom-toggle', '.volt-touch-card', '.volt-touch-icon',
].join(', ');

/** Never: text, code and terminals keep the platform's own touch behavior. */
export const VOLT_TOUCH_EXCLUDED = [
	'input', 'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]', '[contenteditable="plaintext-only"]', '.monaco-editor .view-lines', '.monaco-editor .inputarea',
	'.xterm-screen', '.monaco-sash', '.volt-no-ripple',
].join(', ');

/**
 * Areas whose widgets already turn a long press into a context menu (VS Code's Gesture: lists, tabs, view
 * headers), and controls where holding means something else (`.volt-no-long-press`: keys that repeat).
 */
const GESTURE_CONTEXT_MENU_AREAS = '.monaco-list, .tabs-container, .composite-bar, .part.statusbar, .monaco-pane-view, .monaco-editor, .volt-no-long-press';

const PRESS_DELAY_MS = 50;
const LONG_PRESS_MS = 480;
const MOVE_SLOP = 10;
/** A press shows at least this long, so a quick tap still reads. */
const MIN_PRESS_MS = 140;
/** Icon buttons at most this big get a round ripple from their center. */
const ICON_MAX_SIZE = 48;

interface IPress {
	readonly pointerId: number;
	readonly target: HTMLElement;
	readonly origin: Element;
	readonly x: number;
	readonly y: number;
	readonly start: number;
	shown: boolean;
	ripple: HTMLElement | undefined;
	timer: ReturnType<typeof setTimeout> | undefined;
	longPress: ReturnType<typeof setTimeout> | undefined;
}

export interface IVoltTouchFeedbackOptions {
	/** Opens context menus on a long press where the browser does not. Defaults to iOS only. */
	readonly longPressContextMenu?: boolean;
	/** Reduced motion: a flat tint instead of a spreading ripple, and no scaling. */
	readonly reducedMotion?: () => boolean;
	/** A mouse gets the press and ripple too (a phone-sized window on a desktop). Touch always does. */
	readonly acceptMouse?: () => boolean;
}

/** A short tick where the platform has one (Android); nothing elsewhere. */
export function voltHaptic(kind: 'tick' | 'press' = 'tick'): void {
	const nav = navigator as Navigator & { vibrate?: (pattern: number) => boolean; userActivation?: { readonly hasBeenActive: boolean } };
	// Before the first tap the browser refuses and logs an error.
	if (nav.userActivation && !nav.userActivation.hasBeenActive) {
		return;
	}
	try {
		nav.vibrate?.(kind === 'press' ? 12 : 6);
	} catch {
		// Not allowed before a user gesture; feedback is optional.
	}
}

export class VoltTouchFeedback extends Disposable {

	private press: IPress | undefined;
	private readonly layer: HTMLElement;
	/** The click a long press would still send to the element: swallowed, the menu already opened. */
	private swallowClickUntil = 0;

	constructor(private readonly root: HTMLElement, private readonly options: IVoltTouchFeedbackOptions = {}) {
		super();
		this.layer = $('.volt-ripple-layer');
		this.layer.setAttribute('aria-hidden', 'true');
		root.appendChild(this.layer);
		this._register(toDisposable(() => this.layer.remove()));

		const win = getWindow(root);
		this._register(addDisposableListener(root, 'pointerdown', (e: PointerEvent) => this.onDown(e), { capture: true, passive: true }));
		this._register(addDisposableListener(win, 'pointermove', (e: PointerEvent) => this.onMove(e), { capture: true, passive: true }));
		this._register(addDisposableListener(win, 'pointerup', (e: PointerEvent) => this.onUp(e), { capture: true, passive: true }));
		this._register(addDisposableListener(win, 'pointercancel', (e: PointerEvent) => this.onCancel(e), { capture: true, passive: true }));
		// Scrolling the content under the finger cancels the press.
		this._register(addDisposableListener(root, 'scroll', () => this.cancel(), { capture: true, passive: true }));
		this._register(addDisposableListener(root, 'click', (e: MouseEvent) => {
			if (Date.now() < this.swallowClickUntil) {
				this.swallowClickUntil = 0;
				e.preventDefault();
				e.stopPropagation();
			}
		}, true));
		this._register(toDisposable(() => this.cancel()));
	}

	private onDown(e: PointerEvent): void {
		if (!e.isPrimary || (e.pointerType === 'mouse' && (e.button !== 0 || !this.options.acceptMouse?.()))) {
			return;
		}
		this.cancel();
		const origin = e.target instanceof Element ? e.target : undefined;
		const target = origin ? findTouchTarget(origin, this.root) : undefined;
		if (!origin || !target) {
			return;
		}
		const press: IPress = {
			pointerId: e.pointerId, target, origin, x: e.clientX, y: e.clientY, start: Date.now(),
			shown: false, ripple: undefined, timer: undefined, longPress: undefined,
		};
		this.press = press;
		// A beat before showing, so a finger that starts a scroll does not light up what it passed over.
		press.timer = setTimeout(() => this.show(press), PRESS_DELAY_MS);
		const longPress = this.options.longPressContextMenu ?? isIOS;
		if (longPress && e.pointerType !== 'mouse' && !origin.closest(GESTURE_CONTEXT_MENU_AREAS)) {
			press.longPress = setTimeout(() => this.onLongPress(press), LONG_PRESS_MS);
		}
	}

	private onMove(e: PointerEvent): void {
		const press = this.press;
		if (press && e.pointerId === press.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_SLOP) {
			this.cancel();
		}
	}

	private onUp(e: PointerEvent): void {
		const press = this.press;
		if (!press || e.pointerId !== press.pointerId) {
			return;
		}
		this.press = undefined;
		clearTimeout(press.longPress);
		clearTimeout(press.timer);
		// A quick tap released before the press showed still gets its ripple.
		this.show(press);
		const remaining = Math.max(0, MIN_PRESS_MS - (Date.now() - press.start));
		setTimeout(() => this.release(press, false), remaining);
	}

	private onCancel(e: PointerEvent): void {
		if (this.press && e.pointerId === this.press.pointerId) {
			this.cancel();
		}
	}

	private cancel(): void {
		const press = this.press;
		if (!press) {
			return;
		}
		this.press = undefined;
		clearTimeout(press.timer);
		clearTimeout(press.longPress);
		this.release(press, true);
	}

	private show(press: IPress): void {
		if (press.shown || !press.target.isConnected) {
			return;
		}
		press.shown = true;
		const target = press.target;
		// A control can confine its ripple to a part of itself (`.volt-ripple-host`).
		const host = target.querySelector<HTMLElement>('.volt-ripple-host') ?? target;
		const rect = host.getBoundingClientRect();
		const icon = host === target ? isIconButton(target, rect) : host.classList.contains('volt-ripple-round');
		target.classList.add('volt-pressed');
		target.classList.toggle('volt-pressed-icon', icon);
		if (rect.width <= 0 || rect.height <= 0) {
			return;
		}
		// A round ripple centers on the glyph, not the box: padding or an oversized icon can leave the two apart.
		const glyph = icon ? host.querySelector<Element>('svg, .codicon')?.getBoundingClientRect() : undefined;
		const center = glyph && glyph.width > 0 && glyph.height > 0
			? { x: glyph.left + glyph.width / 2, y: glyph.top + glyph.height / 2 }
			: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
		press.ripple = this.drawRipple(host, rect, icon, press.x, press.y, center);
	}

	private release(press: IPress, cancelled: boolean): void {
		press.target.classList.remove('volt-pressed', 'volt-pressed-icon');
		const ripple = press.ripple;
		press.ripple = undefined;
		if (!ripple) {
			return;
		}
		ripple.classList.add(cancelled ? 'cancelled' : 'fading');
		// As long as the fade in voltMobile.css, and a little more.
		setTimeout(() => ripple.remove(), cancelled ? 120 : 300);
	}

	private drawRipple(target: HTMLElement, rect: DOMRect, icon: boolean, x: number, y: number, center: { readonly x: number; readonly y: number }): HTMLElement {
		const win = getWindow(target);
		const style = win.getComputedStyle(target);
		const host = $('.volt-ripple');
		host.style.color = style.color;
		host.classList.toggle('round', icon);
		const reduced = this.options.reducedMotion?.() ?? false;
		host.classList.toggle('reduced', reduced);
		let left = rect.left;
		let top = rect.top;
		let width = rect.width;
		let height = rect.height;
		if (icon) {
			// Round, a little larger than the glyph, centered on it; a host can ask for more (`data-ripple-size`).
			const size = Number(target.dataset.rippleSize) || Math.max(36, Math.max(rect.width, rect.height) + 8);
			left = center.x - size / 2;
			top = center.y - size / 2;
			width = height = size;
			host.style.borderRadius = '50%';
		} else {
			host.style.borderRadius = style.borderRadius;
		}
		host.style.left = `${left}px`;
		host.style.top = `${top}px`;
		host.style.width = `${width}px`;
		host.style.height = `${height}px`;
		const wave = host.appendChild($('.volt-ripple-wave'));
		const cx = icon ? width / 2 : Math.min(Math.max(x - left, 0), width);
		const cy = icon ? height / 2 : Math.min(Math.max(y - top, 0), height);
		// Big enough to reach the farthest corner from where it starts.
		const radius = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));
		wave.style.left = `${cx - radius}px`;
		wave.style.top = `${cy - radius}px`;
		wave.style.width = wave.style.height = `${radius * 2}px`;
		this.layer.appendChild(host);
		void wave.offsetWidth;
		host.classList.add('spreading');
		return host;
	}

	private onLongPress(press: IPress): void {
		if (this.press !== press || !press.origin.isConnected) {
			return;
		}
		const event = new MouseEvent('contextmenu', {
			bubbles: true,
			cancelable: true,
			clientX: press.x,
			clientY: press.y,
			view: getWindow(press.origin),
			button: 2,
			buttons: 0,
		});
		press.origin.dispatchEvent(event);
		if (event.defaultPrevented) {
			// Something opened a menu: let go of the press, and drop the click the lift would send.
			voltHaptic('press');
			this.swallowClickUntil = Date.now() + 800;
			this.cancel();
		}
	}
}

export interface IVoltRippleOptions {
	/** The diameter of the round clip the ripple grows in, centered on the element. 64 by default. */
	readonly size?: number;
	/** A pill instead of a circle: the clip is this wide and `size` tall, with round ends. */
	readonly width?: number;
	/**
	 * The part of the element the clip is drawn in and centered on (a tab's icon, not the whole tab).
	 * The element still takes the press. It must be positioned; the element itself by default.
	 */
	readonly host?: HTMLElement;
	/** Reduced motion: a highlight that fades in and out, and nothing that grows. */
	readonly reducedMotion?: () => boolean;
	/** A mouse gets the ripple too (a phone-sized window on a desktop). A finger and a pen always do. */
	readonly acceptMouse?: () => boolean;
}

const RIPPLE_SIZE = 64;
/** As long as the fades in voltMobile.css (`.volt-touch-ripple`), and a little more. */
const RIPPLE_FADE_MS = 260;
const RIPPLE_CANCEL_MS = 140;

/**
 * The ripple of Android's navigation bar, on one control: on a press a circle grows from where the
 * finger landed, inside a round clip (or a pill, with `width`) centered on the element or on the
 * part of it given as `host`, and fades when the finger lifts or the press is cancelled. Only
 * transform and opacity change, and the clip is out of the flow (set here, not left to a
 * stylesheet), so nothing in the control moves. What holds the clip must be positioned (the clip is
 * its first child, under its content); the element carries `volt-pressed` while it is held. Mark it
 * `.volt-no-ripple` so the workbench's shared ripple leaves it alone.
 */
export function attachVoltRipple(element: HTMLElement, options: IVoltRippleOptions = {}): IDisposable {
	const store = new DisposableStore();
	const win = getWindow(element);
	const host = options.host ?? element;
	const radius = (options.size ?? RIPPLE_SIZE) / 2;
	/** Half the clip's width: the radius for a circle, more for a pill. */
	const halfWidth = Math.max(radius, (options.width ?? radius * 2) / 2);
	const pill = halfWidth > radius;
	const clips = new Set<HTMLElement>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let press: { readonly pointerId: number; readonly x: number; readonly y: number; readonly start: number; readonly clip: HTMLElement } | undefined;

	const later = (run: () => void, ms: number) => {
		const timer = setTimeout(() => {
			timers.delete(timer);
			run();
		}, ms);
		timers.add(timer);
	};

	const end = (cancelled: boolean) => {
		const ended = press;
		if (!ended) {
			return;
		}
		press = undefined;
		element.classList.remove('volt-pressed');
		const fade = () => {
			ended.clip.classList.add(cancelled ? 'cancelled' : 'fading');
			later(() => {
				ended.clip.remove();
				clips.delete(ended.clip);
			}, cancelled ? RIPPLE_CANCEL_MS : RIPPLE_FADE_MS);
		};
		// A quick tap still shows its ripple.
		const remaining = cancelled ? 0 : Math.max(0, MIN_PRESS_MS - (Date.now() - ended.start));
		if (remaining > 0) {
			later(fade, remaining);
		} else {
			fade();
		}
	};

	store.add(addDisposableListener(element, 'pointerdown', (e: PointerEvent) => {
		if (!e.isPrimary || (e.pointerType === 'mouse' && (e.button !== 0 || !options.acceptMouse?.())) || isDisabled(element)) {
			return;
		}
		end(true);
		const rect = host.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) {
			return;
		}
		const reduced = options.reducedMotion?.() ?? false;
		const clip = $('span.volt-touch-ripple');
		clip.setAttribute('aria-hidden', 'true');
		clip.classList.toggle('reduced', reduced);
		clip.classList.toggle('pill', pill);
		// Out of the flow whatever the stylesheets say: in it, the clip pushed the control's icon and label aside.
		clip.style.position = 'absolute';
		clip.style.left = clip.style.top = '50%';
		clip.style.pointerEvents = 'none';
		clip.style.width = `${halfWidth * 2}px`;
		clip.style.height = `${radius * 2}px`;
		clip.style.marginLeft = `${-halfWidth}px`;
		clip.style.marginTop = `${-radius}px`;
		// Where the finger is, from the clip's center (the host's own); a touch outside the clip starts on its rim.
		let dx = reduced ? 0 : e.clientX - (rect.left + rect.width / 2);
		let dy = reduced ? 0 : e.clientY - (rect.top + rect.height / 2);
		let reach: number;
		if (pill) {
			dx = Math.min(Math.max(dx, -halfWidth), halfWidth);
			dy = Math.min(Math.max(dy, -radius), radius);
			// Big enough to reach the pill's farthest corner from where it starts.
			reach = Math.hypot(halfWidth + Math.abs(dx), radius + Math.abs(dy));
		} else {
			const distance = Math.hypot(dx, dy);
			if (distance > radius) {
				dx *= radius / distance;
				dy *= radius / distance;
			}
			// Big enough to reach the clip's far rim from where it starts.
			reach = radius + Math.min(distance, radius);
		}
		const wave = clip.appendChild($('span.volt-touch-ripple-wave'));
		wave.style.width = wave.style.height = `${reach * 2}px`;
		wave.style.left = `${halfWidth + dx - reach}px`;
		wave.style.top = `${radius + dy - reach}px`;
		host.prepend(clip);
		clips.add(clip);
		element.classList.add('volt-pressed');
		// The small circle is laid out before the class that grows it, so the transition runs.
		void wave.offsetWidth;
		clip.classList.add('spreading');
		press = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, start: Date.now(), clip };
	}, { passive: true }));
	store.add(addDisposableListener(win, 'pointermove', (e: PointerEvent) => {
		if (press && e.pointerId === press.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_SLOP) {
			end(true);
		}
	}, { capture: true, passive: true }));
	store.add(addDisposableListener(win, 'pointerup', (e: PointerEvent) => {
		if (press && e.pointerId === press.pointerId) {
			end(false);
		}
	}, { capture: true, passive: true }));
	store.add(addDisposableListener(win, 'pointercancel', (e: PointerEvent) => {
		if (press && e.pointerId === press.pointerId) {
			end(true);
		}
	}, { capture: true, passive: true }));
	store.add(toDisposable(() => {
		press = undefined;
		for (const timer of timers) {
			clearTimeout(timer);
		}
		timers.clear();
		for (const clip of clips) {
			clip.remove();
		}
		clips.clear();
		element.classList.remove('volt-pressed');
	}));
	return store;
}

/** The control a touch on `origin` lands on, or undefined (text, code, disabled controls, nothing). */
export function findTouchTarget(origin: Element, root: HTMLElement): HTMLElement | undefined {
	if (origin.closest(VOLT_TOUCH_EXCLUDED)) {
		return undefined;
	}
	const target = origin.closest(VOLT_TOUCH_INTERACTIVE);
	if (!isHTMLElement(target) || !root.contains(target) || isDisabled(target)) {
		return undefined;
	}
	return target;
}

function isDisabled(el: HTMLElement): boolean {
	return el.matches(':disabled, [aria-disabled="true"], .disabled, .is-disabled');
}

/** Small and square-ish with no text of its own: an icon button. */
export function isIconButton(el: HTMLElement, rect: { readonly width: number; readonly height: number }): boolean {
	if (el.classList.contains('volt-touch-icon')) {
		return true;
	}
	if (el.classList.contains('volt-touch-card') || el.classList.contains('monaco-list-row')) {
		return false;
	}
	return rect.width <= ICON_MAX_SIZE && rect.height <= ICON_MAX_SIZE && Math.abs(rect.width - rect.height) <= 14 && !el.textContent?.trim();
}
