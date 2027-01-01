/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A ruler of thin vertical ticks for a short ordered choice (a model's effort), like a camera's
// exposure dial: every value is a tall tick with its name under it, the picked one taller still
// and in the accent colour, with short ticks between them. Drag along it or tap a tick to pick;
// each value passed gives a haptic tick. It is a slider to assistive technology (arrow keys,
// Home and End, the value read by name).

import './voltMobile.css';
import { $, addDisposableListener, append, getWindow } from '../../dom.js';
import { Disposable } from '../../../common/lifecycle.js';
import { voltHaptic } from './voltTouchFeedback.js';

export interface IVoltTickRulerChoice {
	readonly value: string;
	readonly label: string;
}

export interface IVoltTickRulerOptions {
	/** In order, lowest first. */
	readonly choices: readonly IVoltTickRulerChoice[];
	readonly value: string | undefined;
	readonly ariaLabel: string;
	/** A value was picked: a tap, the end of a drag, or a key. Not fired for the value it already had. */
	readonly onDidPick: (value: string) => void;
	/** Short ticks drawn between two values. Defaults to 4. */
	readonly minorTicks?: number;
}

/** Room kept at each end of the ruler so the first and last tick (and a finger on them) are not on its edge, in px. */
export const VOLT_RULER_EDGE = 18;

/** Names fit under every tick up to this many values; past it, under every other one (and always the ends). */
const VOLT_RULER_LABEL_ALL_MAX = 5;

/** Travel up or down, in px, after which a touch that has not gone sideways is the sheet's, not the ruler's. */
const VERTICAL_SLOP = 8;
/** Travel along the ruler, in px, after which the touch is a drag along it whatever it does next. */
const SIDEWAYS_SLOP = 4;

/** Where value `index` of `count` sits, as a share of the room between the ruler's edges (0 to 1). */
export function voltRulerPosition(index: number, count: number): number {
	return count <= 1 ? 0.5 : Math.min(1, Math.max(0, index / (count - 1)));
}

/**
 * The value nearest to `x` (px from the ruler's left edge) in a ruler `width` px wide holding
 * `count` values, the first and the last `edge` px in from its ends. A point outside the ruler
 * picks the end it is past.
 */
export function voltRulerIndexAt(x: number, width: number, count: number, edge = VOLT_RULER_EDGE): number {
	if (count <= 1) {
		return 0;
	}
	const room = Math.max(1, width - 2 * edge);
	const share = (x - edge) / room;
	return Math.min(count - 1, Math.max(0, Math.round(share * (count - 1))));
}

/**
 * The value a key moves to from `index`, or undefined when the key is not the slider's. Right and
 * Up raise it, Left and Down lower it (mirrored in a right-to-left layout for Left and Right),
 * Home and End go to the ends; it stops at the ends rather than wrapping.
 */
export function voltRulerKeyIndex(index: number, key: string, count: number, rtl = false): number | undefined {
	const last = Math.max(0, count - 1);
	const clamp = (value: number) => Math.min(last, Math.max(0, value));
	switch (key) {
		case 'ArrowRight': return clamp(index + (rtl ? -1 : 1));
		case 'ArrowLeft': return clamp(index + (rtl ? 1 : -1));
		case 'ArrowUp': return clamp(index + 1);
		case 'ArrowDown': return clamp(index - 1);
		case 'PageUp': return clamp(index + 2);
		case 'PageDown': return clamp(index - 2);
		case 'Home': return 0;
		case 'End': return last;
		default: return undefined;
	}
}

/** Whether value `index` of `count` shows its name under its tick: all of a few, else every other one and both ends. */
export function voltRulerShowsLabel(index: number, count: number): boolean {
	return count <= VOLT_RULER_LABEL_ALL_MAX || index === 0 || index === count - 1 || (index % 2 === 0 && index !== count - 2);
}

export class VoltTickRuler extends Disposable {

	readonly element: HTMLElement;
	private readonly track: HTMLElement;
	private readonly majors: HTMLElement[] = [];
	private readonly labels: (HTMLElement | undefined)[] = [];
	private readonly choices: readonly IVoltTickRulerChoice[];
	/** The picked value's index; -1 when the current value is none of the choices. */
	private index: number;
	/** The value under the finger during a drag, not picked until it lifts. */
	private preview: number | undefined;
	private pointerId: number | undefined;
	/** Where the finger went down, and whether it has moved along the ruler since. */
	private start: { readonly x: number; readonly y: number; sideways: boolean } | undefined;

	constructor(private readonly options: IVoltTickRulerOptions) {
		super();
		this.choices = options.choices;
		this.index = this.choices.findIndex(choice => choice.value === options.value);
		const count = this.choices.length;

		this.element = $('.volt-tick-ruler');
		this.element.setAttribute('role', 'slider');
		this.element.setAttribute('aria-label', options.ariaLabel);
		this.element.setAttribute('aria-orientation', 'horizontal');
		this.element.setAttribute('aria-valuemin', '0');
		this.element.setAttribute('aria-valuemax', String(Math.max(0, count - 1)));
		this.element.tabIndex = 0;

		this.track = append(this.element, $('.volt-tick-ruler-track'));
		const labels = append(this.element, $('.volt-tick-ruler-labels'));
		labels.setAttribute('aria-hidden', 'true');
		const minor = Math.max(0, options.minorTicks ?? 4);
		for (let i = 0; i < count; i++) {
			const at = voltRulerPosition(i, count);
			const tick = append(this.track, $('span.volt-tick-ruler-tick.major'));
			tick.style.left = percent(at);
			this.majors.push(tick);
			if (i < count - 1) {
				const next = voltRulerPosition(i + 1, count);
				for (let m = 1; m <= minor; m++) {
					append(this.track, $('span.volt-tick-ruler-tick')).style.left = percent(at + (next - at) * (m / (minor + 1)));
				}
			}
			if (voltRulerShowsLabel(i, count)) {
				const label = append(labels, $('span.volt-tick-ruler-label'));
				label.textContent = this.choices[i].label;
				label.style.left = percent(at);
				// The end names line up with the ruler's ends instead of hanging past them.
				label.classList.toggle('first', i === 0 && count > 1);
				label.classList.toggle('last', i === count - 1 && count > 1);
				this.labels.push(label);
			} else {
				this.labels.push(undefined);
			}
		}

		this._register(addDisposableListener(this.element, 'pointerdown', (e: PointerEvent) => this.onPointerDown(e)));
		this._register(addDisposableListener(this.element, 'pointermove', (e: PointerEvent) => this.onPointerMove(e)));
		this._register(addDisposableListener(this.element, 'pointerup', (e: PointerEvent) => this.onPointerUp(e, true)));
		this._register(addDisposableListener(this.element, 'pointercancel', (e: PointerEvent) => this.onPointerUp(e, false)));
		this._register(addDisposableListener(this.element, 'keydown', (e: KeyboardEvent) => this.onKeyDown(e)));
		this.paint();
	}

	get value(): string | undefined {
		return this.choices[this.index]?.value;
	}

	/** Shows `value` as picked, without firing `onDidPick`. */
	setValue(value: string | undefined): void {
		this.index = this.choices.findIndex(choice => choice.value === value);
		this.preview = undefined;
		this.paint();
	}

	private indexAt(clientX: number): number {
		const rect = this.track.getBoundingClientRect();
		// The track is already inset by the ruler's edge (voltMobile.css), so its own box is the room.
		return voltRulerIndexAt(clientX - rect.left, rect.width, this.choices.length, 0);
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.pointerType === 'mouse' && e.button !== 0) {
			return;
		}
		this.pointerId = e.pointerId;
		this.start = { x: e.clientX, y: e.clientY, sideways: false };
		try {
			this.element.setPointerCapture(e.pointerId);
		} catch {
			// A pointer that is already gone: the tap still picks on pointerup.
		}
		this.setPreview(this.indexAt(e.clientX));
	}

	private onPointerMove(e: PointerEvent): void {
		const start = this.start;
		if (this.pointerId !== e.pointerId || !start) {
			return;
		}
		if (!start.sideways) {
			const dx = Math.abs(e.clientX - start.x);
			const dy = Math.abs(e.clientY - start.y);
			// A pull up or down from the ruler moves the sheet it sits in: it is not a pick.
			if (dy > VERTICAL_SLOP && dy > dx) {
				this.endGesture(false);
				return;
			}
			start.sideways = dx > SIDEWAYS_SLOP;
		}
		this.setPreview(this.indexAt(e.clientX));
	}

	private onPointerUp(e: PointerEvent, pick: boolean): void {
		if (this.pointerId === e.pointerId) {
			this.endGesture(pick);
		}
	}

	/** `pick` false: a cancelled touch (the sheet or the page took the drag) picks nothing. */
	private endGesture(pick: boolean): void {
		const pointerId = this.pointerId;
		this.pointerId = undefined;
		this.start = undefined;
		const preview = this.preview;
		this.preview = undefined;
		this.element.classList.remove('dragging');
		if (pointerId !== undefined) {
			try {
				this.element.releasePointerCapture(pointerId);
			} catch {
				// Already released.
			}
		}
		if (pick && preview !== undefined) {
			this.pick(preview);
		} else {
			this.paint();
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		const rtl = getWindow(this.element).getComputedStyle(this.element).direction === 'rtl';
		const next = voltRulerKeyIndex(Math.max(0, this.index), e.key, this.choices.length, rtl);
		if (next === undefined) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		// With nothing picked yet, the first key picks the lowest value (End the highest).
		this.pick(this.index < 0 && e.key !== 'End' ? 0 : next);
	}

	private setPreview(index: number): void {
		this.element.classList.add('dragging');
		if (this.preview === index) {
			return;
		}
		const first = this.preview === undefined;
		this.preview = index;
		// One tick per value passed; none for landing on the value already picked.
		if (!first || index !== this.index) {
			voltHaptic('tick');
		}
		this.paint();
	}

	private pick(index: number): void {
		const choice = this.choices[index];
		if (!choice || index === this.index) {
			this.paint();
			return;
		}
		this.index = index;
		this.paint();
		this.options.onDidPick(choice.value);
	}

	private paint(): void {
		const shown = this.preview ?? this.index;
		this.majors.forEach((tick, at) => tick.classList.toggle('selected', at === shown));
		this.labels.forEach((label, at) => label?.classList.toggle('selected', at === shown));
		const choice = this.choices[shown];
		if (choice) {
			this.element.setAttribute('aria-valuenow', String(shown));
			this.element.setAttribute('aria-valuetext', choice.label);
		} else {
			this.element.removeAttribute('aria-valuenow');
			this.element.removeAttribute('aria-valuetext');
		}
	}
}

function percent(share: number): string {
	return `${Math.round(share * 10000) / 100}%`;
}
