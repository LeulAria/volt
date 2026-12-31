/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// VS Code's scrollbar on every element of the window that scrolls natively (`overflow: auto` or
// `scroll`): cards, popups, panels, text areas, code blocks. The element keeps scrolling the
// browser's way (wheel, touch, keys, scrollIntoView, scrollTop), so nothing about a component
// changes; its native bar is hidden by voltScrollbars.css and VS Code's own scrollbar widget is
// laid over it, shown on hover and while it scrolls, as on a list. One widget per element, made
// the first time the pointer is over it or it scrolls, dropped when it leaves the page.
//
// An element opts out by hiding its bar itself (`scrollbar-width: none`) or with
// `--volt-scrollbar: none`, and asks for a thinner bar with `--volt-scrollbar-size: 6px`.

import '../media/voltScrollbars.css';
import { $, addDisposableListener, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { SmoothScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { CodeWindow } from '../../../../../base/browser/window.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Scrollable, ScrollbarVisibility } from '../../../../../base/common/scrollable.js';

/** The class the window's container takes while its native bars are replaced. */
export const OVERLAY_SCROLLBARS_CLASS = 'volt-overlay-scrollbars';

const SCROLLBAR_SIZE = 10;
/** Smaller boxes than this are not worth a bar (a hidden input, a one-line field). */
const MIN_VIEWPORT = 24;
/** How long a bar is kept in step after the pointer left it or it stopped scrolling: the widget's own fade. */
const ACTIVE_MS = 1600;
/** An untouched bar is dropped after this long, with its listeners. */
const IDLE_MS = 20_000;
/** What an element's style said is trusted this long before it is read again. */
const STYLE_TTL_MS = 3000;
/** Frames without a change before a hovered bar is measured only now and then. */
const QUIET_FRAMES = 30;
const QUIET_EVERY = 8;
/** Frames between checks that nothing covers the bar and its box is still clipped the same way. */
const RECHECK_FRAMES = 20;
/**
 * The frame priority the bars are read and moved at: after everything else in the frame has
 * written (a streaming reply, the thread's own scroll), so reading a box's place costs the one
 * layout the frame needed anyway, and what is written after touches only the bars' own nodes.
 */
const LATE = -15000;

/** The axes an element scrolls on by its own style. */
export interface IScrollAxes {
	readonly x: boolean;
	readonly y: boolean;
}

/** What {@link scrollAxesOf} reads from a computed style. */
export interface IScrollStyle {
	readonly overflowX: string;
	readonly overflowY: string;
	/** `scrollbar-width`; undefined where the engine cannot tell an element's own `none` from the stylesheet's. */
	readonly scrollbarWidth: string | undefined;
	/** `--volt-scrollbar`. */
	readonly marker: string;
}

function scrolls(overflow: string): boolean {
	return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

/**
 * The axes a style scrolls on with a bar of ours, or undefined: it does not scroll natively, or
 * it hides its bar on purpose (a tab strip, a row of chips).
 */
export function scrollAxesOf(style: IScrollStyle): IScrollAxes | undefined {
	if (style.marker.trim() === 'none' || style.scrollbarWidth === 'none') {
		return undefined;
	}
	const x = scrolls(style.overflowX);
	const y = scrolls(style.overflowY);
	return x || y ? { x, y } : undefined;
}

/** A rectangle in viewport pixels. */
export interface IBox {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** The part of `box` inside every one of `clips`; undefined when nothing of it shows. */
export function visibleBox(box: IBox, clips: readonly IBox[]): IBox | undefined {
	let { left, top, right, bottom } = box;
	for (const clip of clips) {
		left = Math.max(left, clip.left);
		top = Math.max(top, clip.top);
		right = Math.min(right, clip.right);
		bottom = Math.min(bottom, clip.bottom);
	}
	return right - left >= 1 && bottom - top >= 1 ? { left, top, right, bottom } : undefined;
}

interface IMeasure {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
	readonly scrollWidth: number;
	readonly scrollHeight: number;
	readonly scrollLeft: number;
	readonly scrollTop: number;
	/** Insets of the part that shows, from the box's own edges; undefined when none of it shows. */
	readonly clip: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number } | undefined;
	/** The element's corners, so a bar never pokes out of a rounded card. */
	readonly radius: string;
}

function sameMeasure(a: IMeasure | undefined, b: IMeasure): boolean {
	return !!a && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height
		&& a.scrollWidth === b.scrollWidth && a.scrollHeight === b.scrollHeight && a.scrollLeft === b.scrollLeft && a.scrollTop === b.scrollTop
		&& a.radius === b.radius
		&& a.clip?.top === b.clip?.top && a.clip?.right === b.clip?.right && a.clip?.bottom === b.clip?.bottom && a.clip?.left === b.clip?.left
		&& !a.clip === !b.clip;
}

/** One element's scrollbar: VS Code's widget, laid over the element's scroll box from the window's layer. */
class OverlayScrollbar extends Disposable {

	private readonly widget: SmoothScrollableElement;
	private readonly host: HTMLElement;
	/** True while our own write moves the widget: its scroll event is not the user dragging the slider. */
	private syncing = false;
	private overElement = false;
	private overBar = false;
	private dragging = false;
	private touched = Date.now();
	private last: IMeasure | undefined;
	private changedAt = 0;
	private clips: HTMLElement[] | undefined;
	private radius = '';
	private covered = false;
	private checkedAt = -RECHECK_FRAMES;
	private readonly released = this._register(new MutableDisposable());

	constructor(
		readonly element: HTMLElement,
		readonly axes: IScrollAxes,
		layer: HTMLElement,
		private readonly wake: () => void,
	) {
		super();
		const targetWindow = getWindow(element);
		const scrollable = this._register(new Scrollable({
			forceIntegerValues: false,
			smoothScrollDuration: 0,
			scheduleAtNextAnimationFrame: callback => scheduleAtNextAnimationFrame(targetWindow, callback),
		}));
		// A narrow panel may ask for a thinner bar (`--volt-scrollbar-size`), read once when the bar is made.
		const asked = parseFloat(targetWindow.getComputedStyle(element).getPropertyValue('--volt-scrollbar-size'));
		const size = asked > 0 && asked <= SCROLLBAR_SIZE ? asked : SCROLLBAR_SIZE;
		// The widget wraps a content node; the real content stays where its component put it.
		this.widget = this._register(new SmoothScrollableElement($('.volt-overlay-scrollbar-content'), {
			className: 'volt-overlay-scrollbar',
			vertical: axes.y ? ScrollbarVisibility.Auto : ScrollbarVisibility.Hidden,
			horizontal: axes.x ? ScrollbarVisibility.Auto : ScrollbarVisibility.Hidden,
			verticalScrollbarSize: size,
			horizontalScrollbarSize: size,
			useShadows: false,
			// The element scrolls itself: wheel, touch and keys stay the browser's.
			handleMouseWheel: false,
		}, scrollable));
		this.host = this.widget.getDomNode();
		this.host.style.position = 'fixed';
		this.host.style.display = 'none';
		layer.appendChild(this.host);
		this._register(toDisposable(() => this.host.remove()));

		// The slider dragged, or its track pressed: the element follows.
		this._register(this.widget.onScroll(e => {
			if (this.syncing) {
				return;
			}
			if (e.scrollTopChanged) {
				element.scrollTop = e.scrollTop;
			}
			if (e.scrollLeftChanged) {
				element.scrollLeft = e.scrollLeft;
			}
			this.touch();
		}));
		// A wheel over the bar itself would scroll nothing: the bar is not inside the element.
		this._register(addDisposableListener(this.host, 'wheel', e => {
			const line = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1;
			element.scrollBy(e.deltaX * line, e.deltaY * line);
		}, { passive: true }));

		// The widget shows its bars while the pointer is over its own node, which here is only the
		// bars. Over the element counts too, so it is told with the events it listens for.
		this._register(addDisposableListener(element, 'mouseenter', () => this.setOver(true)));
		this._register(addDisposableListener(element, 'mouseleave', e => {
			this.overElement = false;
			this.touch();
			if (!isHTMLElement(e.relatedTarget) || !this.host.contains(e.relatedTarget)) {
				this.host.dispatchEvent(new MouseEvent('mouseleave'));
			}
		}));
		this._register(addDisposableListener(this.host, 'mouseenter', () => {
			this.overBar = true;
			this.touch();
		}));
		this._register(addDisposableListener(this.host, 'mouseleave', e => {
			this.overBar = false;
			this.touch();
			// From the bar back onto the content: still over the element.
			if (isHTMLElement(e.relatedTarget) && element.contains(e.relatedTarget)) {
				this.overElement = false;
				this.setOver(true);
			}
		}));
		// The slider held: the pointer may be anywhere until it is let go.
		this._register(addDisposableListener(this.host, 'pointerdown', () => {
			this.dragging = true;
			this.touch();
			const release = new DisposableStore();
			const done = () => {
				this.dragging = false;
				this.touch();
				release.dispose();
			};
			release.add(addDisposableListener(targetWindow, 'pointerup', done, true));
			release.add(addDisposableListener(targetWindow, 'pointercancel', done, true));
			this.released.value = release;
		}));
	}

	/** The pointer is over the element: the bars show until it leaves. */
	setOver(over: boolean): void {
		if (over === this.overElement) {
			return;
		}
		this.overElement = over;
		this.touch();
		if (over) {
			this.host.dispatchEvent(new MouseEvent('mouseover'));
		}
	}

	/** Something happened to it (it scrolled, the pointer moved in or out): keep it in step for a while. */
	touch(): void {
		this.touched = Date.now();
		this.changedAt = -1;
		this.wake();
	}

	get active(): boolean {
		return this.overElement || this.overBar || this.dragging || Date.now() - this.touched < ACTIVE_MS;
	}

	get idle(): boolean {
		return !this.active && Date.now() - this.touched > IDLE_MS;
	}

	/** True while it changes or was just touched; a bar that sits still under the pointer is measured less often. */
	due(frame: number): boolean {
		return this.changedAt < 0 || frame - this.changedAt < QUIET_FRAMES || frame % QUIET_EVERY === 0;
	}

	/** Reads the element's place and scroll state. No writes: every bar is read before any is moved. */
	read(frame: number, origin: { readonly left: number; readonly top: number }): IMeasure | undefined {
		const element = this.element;
		const recheck = frame - this.checkedAt >= RECHECK_FRAMES || !this.clips;
		if (recheck) {
			this.checkedAt = frame;
			this.clips = clippingAncestors(element);
			this.radius = cornerRadii(element, this.clips);
		}
		const box = scrollBoxOf(element);
		const { left, top } = box;
		const width = element.clientWidth;
		const height = element.clientHeight;
		const shown = width >= 1 && height >= 1 ? visibleBox(box, this.clips!.map(scrollBoxOf)) : undefined;
		if (recheck) {
			this.covered = !!shown && isCovered(element, this.host, shown, this.axes);
		}
		return {
			left: left - origin.left,
			top: top - origin.top,
			width,
			height,
			scrollWidth: element.scrollWidth,
			scrollHeight: element.scrollHeight,
			scrollLeft: element.scrollLeft,
			scrollTop: element.scrollTop,
			clip: shown && !this.covered ? { top: shown.top - top, right: box.right - shown.right, bottom: box.bottom - shown.bottom, left: shown.left - left } : undefined,
			radius: this.radius,
		};
	}

	/** Moves the bars to what {@link read} found. */
	write(frame: number, m: IMeasure): void {
		if (sameMeasure(this.last, m)) {
			if (this.changedAt < 0) {
				this.changedAt = frame;
			}
			return;
		}
		this.last = m;
		this.changedAt = frame;
		const style = this.host.style;
		if (!m.clip) {
			style.display = 'none';
			return;
		}
		style.display = '';
		style.left = `${m.left}px`;
		style.top = `${m.top}px`;
		style.width = `${m.width}px`;
		style.height = `${m.height}px`;
		const { top, right, bottom, left } = m.clip;
		style.clipPath = top || right || bottom || left ? `inset(${top}px ${right}px ${bottom}px ${left}px)` : '';
		style.borderRadius = m.radius;
		this.syncing = true;
		try {
			this.widget.setScrollDimensions({ width: m.width, height: m.height, scrollWidth: m.scrollWidth, scrollHeight: m.scrollHeight });
			this.widget.setScrollPosition({ scrollLeft: m.scrollLeft, scrollTop: m.scrollTop });
		} finally {
			this.syncing = false;
		}
	}

	/** Out of step for good until touched again: hidden, so a stale bar never floats over the page. */
	rest(): void {
		this.last = undefined;
		this.host.style.display = 'none';
	}
}

/** An element's scroll box (its padding box) in viewport pixels. */
function scrollBoxOf(element: HTMLElement): IBox {
	const rect = element.getBoundingClientRect();
	const left = rect.left + element.clientLeft;
	const top = rect.top + element.clientTop;
	return { left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
}

/**
 * The corners the bars must stay inside: the element's own, and those of a rounded box that clips
 * it where their corners meet (a list that ends at its card's rounded bottom edge). Clockwise from
 * the top left, as `border-radius` takes them.
 */
function cornerRadii(element: HTMLElement, clips: readonly HTMLElement[]): string {
	const targetWindow = getWindow(element);
	const box = scrollBoxOf(element);
	const radii = [0, 0, 0, 0];
	for (const node of [element, ...clips]) {
		const style = targetWindow.getComputedStyle(node);
		const px = (value: string) => value.endsWith('%') ? 0 : parseFloat(value) || 0;
		const own = [
			px(style.borderTopLeftRadius) - px(style.borderTopWidth),
			px(style.borderTopRightRadius) - px(style.borderTopWidth),
			px(style.borderBottomRightRadius) - px(style.borderBottomWidth),
			px(style.borderBottomLeftRadius) - px(style.borderBottomWidth),
		];
		if (!own.some(radius => radius > 0)) {
			continue;
		}
		const outer = node === element ? box : scrollBoxOf(node);
		const meets = [
			Math.abs(box.left - outer.left) <= 1.5 && Math.abs(box.top - outer.top) <= 1.5,
			Math.abs(box.right - outer.right) <= 1.5 && Math.abs(box.top - outer.top) <= 1.5,
			Math.abs(box.right - outer.right) <= 1.5 && Math.abs(box.bottom - outer.bottom) <= 1.5,
			Math.abs(box.left - outer.left) <= 1.5 && Math.abs(box.bottom - outer.bottom) <= 1.5,
		];
		meets.forEach((met, corner) => {
			if (met) {
				radii[corner] = Math.max(radii[corner], own[corner]);
			}
		});
	}
	return radii.some(radius => radius > 0) ? radii.map(radius => `${radius}px`).join(' ') : '';
}

/**
 * The ancestors that cut an element's box off: those that do not let their content overflow and
 * are in its chain of containing blocks. An absolutely placed box (a card's panel that opens over
 * the chat) is not clipped by a static ancestor between it and the box it is placed in, and a fixed
 * one only by an ancestor with a transform.
 */
function clippingAncestors(element: HTMLElement): HTMLElement[] {
	const clips: HTMLElement[] = [];
	const targetWindow = getWindow(element);
	let position = targetWindow.getComputedStyle(element).position;
	for (let node = element.parentElement; node && node !== node.ownerDocument.body; node = node.parentElement) {
		const style = targetWindow.getComputedStyle(node);
		const transformed = style.transform !== 'none';
		if (position === 'fixed' ? !transformed : position === 'absolute' && style.position === 'static' && !transformed) {
			continue;
		}
		if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
			clips.push(node);
		}
		position = style.position;
	}
	return clips;
}

/**
 * Whether something else sits over where the bar goes (a popup over a chat that scrolls under it).
 * The layer is above everything, so a covered element's bar would show through whatever covers it.
 */
function isCovered(element: HTMLElement, host: HTMLElement, shown: IBox, axes: IScrollAxes): boolean {
	const x = axes.y ? shown.right - SCROLLBAR_SIZE / 2 : (shown.left + shown.right) / 2;
	const y = axes.y ? (shown.top + shown.bottom) / 2 : shown.bottom - SCROLLBAR_SIZE / 2;
	for (const hit of element.ownerDocument.elementsFromPoint(x, y)) {
		if (host.contains(hit)) {
			continue;
		}
		// Its own content, or what it sits in (an ancestor is behind it, not over it).
		return !element.contains(hit) && !hit.contains(element);
	}
	// Nothing takes the pointer there (a box with `pointer-events: none`): cannot tell, so show it.
	return false;
}

/**
 * One window's scrollbars. Finds the elements that scroll natively as the pointer reaches them or
 * as they scroll, and keeps a bar over each while it is in use.
 */
export class VoltScrollbars extends Disposable {

	private readonly layer: HTMLElement;
	private readonly bars = new Map<HTMLElement, OverlayScrollbar>();
	/** What an element's style said: its axes, or null when it gets no bar of ours. */
	private readonly styles = new WeakMap<Element, { readonly axes: IScrollAxes | null; readonly until: number }>();
	/** Elements whose own thin native bar we turned off: their `scrollbar-width: none` is ours, not an opt-out. */
	private readonly thinned = new WeakSet<Element>();
	private readonly targetWindow: CodeWindow;
	/** `::-webkit-scrollbar` hides the native bars here, so an element's own `scrollbar-width: none` still reads as its choice. */
	private readonly ownNoneReadable: boolean;
	private hoverTarget: Element | undefined;
	private hoverFrame: IDisposable | undefined;
	private loop: IDisposable | undefined;
	private sweep: number | undefined;
	private frame = 0;

	constructor(private readonly container: HTMLElement) {
		super();
		this.targetWindow = getWindow(container);
		this.ownNoneReadable = this.targetWindow.CSS.supports('selector(::-webkit-scrollbar)');
		this.layer = $('.volt-overlay-scrollbar-layer');
		this.layer.setAttribute('aria-hidden', 'true');
		container.appendChild(this.layer);
		container.classList.add(OVERLAY_SCROLLBARS_CLASS);
		this._register(toDisposable(() => {
			container.classList.remove(OVERLAY_SCROLLBARS_CLASS);
			this.layer.remove();
			for (const bar of this.bars.values()) {
				bar.dispose();
			}
			this.bars.clear();
			this.hoverFrame?.dispose();
			this.loop?.dispose();
			if (this.sweep !== undefined) {
				this.targetWindow.clearInterval(this.sweep);
			}
		}));

		const doc = container.ownerDocument;
		// Scroll events do not bubble; captured, every element's reach here.
		this._register(addDisposableListener(doc, 'scroll', e => this.onScroll(e.target), { capture: true, passive: true }));
		this._register(addDisposableListener(doc, 'mouseover', e => this.onMouseOver(e.target), { capture: true, passive: true }));
	}

	private onScroll(target: EventTarget | null): void {
		if (!isHTMLElement(target)) {
			return;
		}
		const bar = this.bars.get(target) ?? this.adopt(target, true);
		bar?.touch();
	}

	private onMouseOver(target: EventTarget | null): void {
		if (!isHTMLElement(target) || target === this.hoverTarget || this.layer.contains(target)) {
			return;
		}
		// Looked at once a frame, late in it: the walk reads layout.
		this.hoverTarget = target;
		this.hoverFrame ??= scheduleAtNextAnimationFrame(this.targetWindow, () => {
			this.hoverFrame = undefined;
			const from = this.hoverTarget;
			if (!from || !from.isConnected) {
				return;
			}
			for (let node: Element | null = from; node && node !== this.container; node = node.parentElement) {
				if (!isHTMLElement(node)) {
					continue;
				}
				const bar = this.bars.get(node) ?? this.adopt(node, false);
				bar?.setOver(true);
			}
		}, LATE);
	}

	/** A bar for an element that scrolls natively and has more than it shows; undefined for any other. */
	private adopt(element: HTMLElement, scrolled: boolean): OverlayScrollbar | undefined {
		// A VS Code scrollable's content: it has its scrollbar already (and scrolls on every streamed line, so this goes first).
		if (element.parentElement?.classList.contains('monaco-scrollable-element')) {
			return undefined;
		}
		const now = Date.now();
		let known = this.styles.get(element);
		if (!known || known.until < now) {
			known = { axes: this.axesOf(element), until: now + STYLE_TTL_MS };
			this.styles.set(element, known);
		}
		const axes = known.axes;
		if (!axes) {
			return undefined;
		}
		if (element.clientWidth < MIN_VIEWPORT || element.clientHeight < MIN_VIEWPORT) {
			return undefined;
		}
		// Hovered with nothing to scroll: no bar until there is. One that scrolled has, by definition.
		if (!scrolled && !(axes.y && element.scrollHeight > element.clientHeight + 1) && !(axes.x && element.scrollWidth > element.clientWidth + 1)) {
			return undefined;
		}
		const bar = new OverlayScrollbar(element, axes, this.layer, () => this.wake());
		this.bars.set(element, bar);
		return bar;
	}

	private axesOf(element: HTMLElement): IScrollAxes | null {
		if (!this.container.contains(element) || this.layer.contains(element)) {
			return null;
		}
		// The code editor and the terminal draw their own; their inner boxes are not ours to dress.
		if (element.closest('.monaco-editor, .xterm')) {
			return null;
		}
		const style = this.targetWindow.getComputedStyle(element);
		const axes = scrollAxesOf({
			overflowX: style.overflowX,
			overflowY: style.overflowY,
			scrollbarWidth: this.ownNoneReadable && !this.thinned.has(element) ? style.scrollbarWidth : undefined,
			marker: style.getPropertyValue('--volt-scrollbar'),
		});
		if (axes && style.scrollbarWidth === 'thin') {
			// A component's own thin native bar outranks the stylesheet's hiding: ours replaces it.
			this.thinned.add(element);
			element.style.scrollbarWidth = 'none';
		}
		return axes ?? null;
	}

	private wake(): void {
		this.loop ??= scheduleAtNextAnimationFrame(this.targetWindow, () => this.tick(), LATE);
		this.sweep ??= this.targetWindow.setInterval(() => this.dropIdle(), IDLE_MS);
	}

	private tick(): void {
		this.loop = undefined;
		this.frame++;
		const layerRect = this.layer.getBoundingClientRect();
		const origin = { left: layerRect.left, top: layerRect.top };
		const writes: [OverlayScrollbar, IMeasure][] = [];
		let more = false;
		for (const [element, bar] of this.bars) {
			if (!element.isConnected) {
				this.bars.delete(element);
				bar.dispose();
				continue;
			}
			if (!bar.active) {
				bar.rest();
				continue;
			}
			more = true;
			if (bar.due(this.frame)) {
				const m = bar.read(this.frame, origin);
				if (m) {
					writes.push([bar, m]);
				}
			}
		}
		// Every bar read before any is moved: a write between two reads would cost a layout each.
		for (const [bar, m] of writes) {
			bar.write(this.frame, m);
		}
		if (more) {
			this.loop = scheduleAtNextAnimationFrame(this.targetWindow, () => this.tick(), LATE);
		}
	}

	private dropIdle(): void {
		for (const [element, bar] of this.bars) {
			if (!element.isConnected || bar.idle) {
				this.bars.delete(element);
				bar.dispose();
			}
		}
		if (!this.bars.size && this.sweep !== undefined) {
			this.targetWindow.clearInterval(this.sweep);
			this.sweep = undefined;
		}
	}
}

/** Installs the window's scrollbars on its workbench container. */
export function installVoltScrollbars(container: HTMLElement): IDisposable {
	const store = new DisposableStore();
	store.add(new VoltScrollbars(container));
	return store;
}
