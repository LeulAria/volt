/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { createVoltDropdown, IVoltDropdown, IVoltDropdownOption } from '../../ui/dropdown/voltDropdown.js';

/** What a field shows for several clips whose values differ. */
export const STUDIO_MIXED = String.fromCharCode(0x2014);
export const STUDIO_TIMES = String.fromCharCode(0xd7);
export const STUDIO_DEGREES = String.fromCharCode(0xb0);
export const STUDIO_DOT = ` ${String.fromCharCode(0xb7)} `;

/** A small drawn glyph (where the codicon set has none): paths on a 16 by 16 grid, in the text colour. */
export function studioGlyph(paths: readonly string[], filled = false): () => SVGElement {
	// The class goes in as an attribute: an SVG element's className cannot be assigned.
	return () => $.SVG<SVGElement>('svg', { class: 'volt-st-glyph', viewBox: '0 0 16 16', width: '14', height: '14', 'aria-hidden': 'true' },
		...paths.map(d => $.SVG<SVGElement>('path', filled
			? { d, fill: 'currentColor', stroke: 'none' }
			: { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.25', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })));
}

export const STUDIO_GLYPHS = {
	alignLeft: studioGlyph(['M2.5 4h11', 'M2.5 8h7', 'M2.5 12h9']),
	alignCenter: studioGlyph(['M2.5 4h11', 'M4.5 8h7', 'M3.5 12h9']),
	alignRight: studioGlyph(['M2.5 4h11', 'M6.5 8h7', 'M4.5 12h9']),
	flipH: studioGlyph(['M8 2v12', 'M6 4.5 2.5 8 6 11.5z', 'M10 4.5 13.5 8 10 11.5z']),
	flipV: studioGlyph(['M2 8h12', 'M4.5 6 8 2.5 11.5 6z', 'M4.5 10 8 13.5 11.5 10z']),
	keyOff: studioGlyph(['M8 3.5 12.5 8 8 12.5 3.5 8z']),
	keyOn: studioGlyph(['M8 3 13 8 8 13 3 8z'], true),
	bold: studioGlyph(['M5 3.5h3.6a2.2 2.2 0 0 1 0 4.4H5z', 'M5 7.9h4.2a2.3 2.3 0 0 1 0 4.6H5z']),
	bypass: studioGlyph(['M8 2.5v5', 'M4.6 4.6a4.8 4.8 0 1 0 6.8 0']),
} as const;

export type StudioIcon = string | (() => SVGElement);

/** What the controls need from the panel they are in. */
export interface IStudioControlHost {
	/** A control is held (a slider, a scrubbed field, a wheel): the panel must not be rebuilt under the pointer. */
	hold(): void;
	release(): void;
	/** A gesture ended where it began: whatever the preview was shown is taken back. */
	cancelLive(): void;
	isCollapsed(section: string): boolean;
	setCollapsed(section: string, collapsed: boolean): void;
}

export interface IStudioNumberOptions {
	readonly min?: number;
	readonly max?: number;
	readonly step?: number;
	/** Digits after the point shown. */
	readonly digits?: number;
	readonly readOnly?: boolean;
	/** A short tag before the number (X, W); dragging it sideways scrubs the value. */
	readonly tag?: string;
	/** A unit after the number, inside the field. */
	readonly unit?: string;
	/** The field shows the value times this (100 for a share shown as percent). */
	readonly factor?: number;
	/** The value as the field writes it, and what was typed back to a value (a gain shown in decibels). */
	readonly format?: (value: number) => string;
	readonly parse?: (text: string) => number | undefined;
	/** Shown in the preview while the tag is scrubbed. */
	readonly live?: (value: number) => void;
	/** Several things with different values: the field shows a dash until a value is typed. */
	readonly mixed?: boolean;
	readonly title?: string;
	/** A fixed 56px field (beside a slider). */
	readonly narrow?: boolean;
}

export interface IStudioNumberHandle {
	readonly field: HTMLElement;
	readonly input: HTMLInputElement;
	/** Shows another value (the playhead moved over an animated property), without committing anything. */
	set(value: number): void;
}

export interface IStudioSliderOptions extends Omit<IStudioNumberOptions, 'tag' | 'readOnly' | 'narrow'> {
	readonly min: number;
	readonly max: number;
	/** The value a double click goes back to; marked on the rail, and the thumb catches on it. */
	readonly origin?: number;
	/** Where the filled part starts (default: the low end). */
	readonly from?: number;
	/** A frequency: the rail is logarithmic. */
	readonly log?: boolean;
}

export interface IStudioSliderHandle {
	readonly track: HTMLElement;
	readonly number: IStudioNumberHandle;
	set(value: number): void;
}

export interface IStudioSection {
	readonly element: HTMLElement;
	readonly head: HTMLElement;
	/** Small buttons at the header's right end (reset, bypass, add). */
	readonly actions: HTMLElement;
	readonly body: HTMLElement;
}

export interface IStudioRow {
	readonly row: HTMLElement;
	readonly label: HTMLElement;
	readonly value: HTMLElement;
}

function rounded(value: number, digits = 2): string {
	const scale = Math.pow(10, digits);
	const result = Math.round(value * scale) / scale;
	return String(result === 0 ? 0 : result);
}

function micro(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

/**
 * The inspector's controls, made into one render's store: collapsible sections, rows on a fixed
 * label column, filled number fields (unit inside, a tag that scrubs), 2px sliders with a default
 * tick, colour swatches, icon toggles in a well, switches and dropdowns. A control shows its value
 * in the preview while it is dragged (`live`) and calls `commit` once, when it is let go.
 */
export class StudioControls {

	constructor(
		readonly store: DisposableStore,
		readonly contextViewService: IContextViewService,
		private readonly host: IStudioControlHost,
	) { }

	//#region Layout

	/** A titled group of rows that folds away; whether it is folded is remembered by `id`. */
	section(parent: HTMLElement, id: string, title: string): IStudioSection {
		const element = append(parent, $('.volt-st-sec'));
		const head = append(element, $('.volt-st-sec-head'));
		head.tabIndex = 0;
		head.setAttribute('role', 'button');
		append(head, $('span.volt-st-sec-twistie.codicon.codicon-chevron-down'));
		append(head, $('span.volt-st-sec-title')).textContent = title;
		const actions = append(head, $('.volt-st-sec-actions'));
		const body = append(element, $('.volt-st-sec-body'));
		const show = (collapsed: boolean) => {
			element.classList.toggle('collapsed', collapsed);
			body.hidden = collapsed;
			head.setAttribute('aria-expanded', String(!collapsed));
		};
		show(this.host.isCollapsed(id));
		const flip = () => {
			const next = !element.classList.contains('collapsed');
			this.host.setCollapsed(id, next);
			show(next);
		};
		this.store.add(addDisposableListener(head, EventType.CLICK, e => {
			// The header's own buttons do their own thing.
			if (!actions.contains(e.target as Node)) {
				flip();
			}
		}));
		this.store.add(addDisposableListener(head, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.target === head && (e.key === 'Enter' || e.key === ' ')) {
				e.preventDefault();
				flip();
			}
		}));
		return { element, head, actions, body };
	}

	row(parent: HTMLElement, label: string, tip?: string): IStudioRow {
		const row = append(parent, $('.volt-st-insp-row'));
		const name = append(row, $('label.volt-st-insp-label'));
		name.textContent = label;
		if (tip) {
			setAgentTooltip(name, tip);
		}
		return { row, label: name, value: append(row, $('.volt-st-insp-value')) };
	}

	note(parent: HTMLElement, text: string): HTMLElement {
		const note = append(parent, $('.volt-st-insp-note'));
		note.textContent = text;
		return note;
	}

	//#endregion

	//#region Buttons

	/** An icon-only button: a codicon by name, or a drawn glyph. */
	iconButton(parent: HTMLElement, icon: StudioIcon, tip: string, run: (e: Event | undefined) => void): Button {
		const button = this.store.add(createVoltButton(parent, 'ghost', { supportIcons: true, ariaLabel: tip }));
		if (typeof icon === 'string') {
			button.label = `$(${icon})`;
		} else {
			button.element.appendChild(icon());
		}
		button.element.classList.add('volt-st-icon', 'volt-st-mini');
		setAgentTooltip(button.element, tip);
		this.store.add(button.onDidClick(e => run(e)));
		return button;
	}

	/** One well that holds icon toggles side by side. */
	well(parent: HTMLElement): HTMLElement {
		return append(parent, $('.volt-st-seg'));
	}

	/** An icon toggle inside a well. */
	toggle(well: HTMLElement, icon: StudioIcon, tip: string, on: boolean, run: (next: boolean) => void): Button {
		const button = this.iconButton(well, icon, tip, () => run(!on));
		button.element.classList.remove('volt-st-mini');
		button.element.classList.add('volt-st-toggle');
		button.element.classList.toggle('active', on);
		button.element.setAttribute('aria-pressed', String(on));
		return button;
	}

	/** On or off, as a small switch. */
	switch(parent: HTMLElement, on: boolean, tip: string, run: (next: boolean) => void): HTMLElement {
		const element = append(parent, $('button.volt-st-switch')) as HTMLButtonElement;
		element.type = 'button';
		element.setAttribute('role', 'switch');
		element.setAttribute('aria-checked', String(on));
		element.setAttribute('aria-label', tip);
		element.classList.toggle('on', on);
		append(element, $('span.volt-st-switch-knob'));
		setAgentTooltip(element, tip);
		this.store.add(addDisposableListener(element, EventType.CLICK, () => run(!on)));
		return element;
	}

	/** A choice, drawn as a field. */
	dropdown<T extends string>(parent: HTMLElement, options: readonly IVoltDropdownOption<T>[], value: T, ariaLabel: string, onChange: (value: T) => void, width = 200): IVoltDropdown<T> {
		const dropdown = createVoltDropdown<T>(parent, this.contextViewService, { options, value, ariaLabel, width, onChange }, this.store);
		dropdown.element.classList.add('volt-st-drop');
		return dropdown;
	}

	//#endregion

	//#region Fields

	/**
	 * A number in a field: an optional tag before it (drag the tag sideways to scrub: 2px a step,
	 * Shift ten steps, Alt a tenth) and a unit after it. `commit` gets the value itself.
	 */
	number(parent: HTMLElement, value: number, options: IStudioNumberOptions, commit: (value: number) => void): IStudioNumberHandle {
		const factor = options.factor ?? 1;
		const show = (next: number) => options.format ? options.format(next) : rounded(next * factor, options.digits);
		const read = (text: string): number | undefined => {
			if (options.parse) {
				return options.parse(text);
			}
			const typed = Number(text.trim());
			return text.trim() !== '' && Number.isFinite(typed) ? typed / factor : undefined;
		};
		const clamp = (next: number) => Math.min(options.max ?? Infinity, Math.max(options.min ?? -Infinity, micro(next)));
		let base = options.mixed ? NaN : value;
		const written = () => Number.isNaN(base) ? STUDIO_MIXED : show(base);

		const field = append(parent, $('.volt-st-field'));
		field.classList.toggle('readonly', !!options.readOnly);
		field.classList.toggle('narrow', !!options.narrow);
		field.classList.toggle('mixed', !!options.mixed);
		const tag = options.tag ? append(field, $('span.volt-st-field-tag')) : undefined;
		if (tag) {
			tag.textContent = options.tag!;
		}
		const input = append(field, $('input.volt-st-input')) as HTMLInputElement;
		input.type = 'text';
		input.inputMode = 'decimal';
		input.spellcheck = false;
		input.value = written();
		input.readOnly = !!options.readOnly;
		if (options.unit) {
			append(field, $('span.volt-st-field-unit')).textContent = options.unit;
		}
		if (options.title) {
			input.setAttribute('aria-label', options.title);
			setAgentTooltip(field, options.title);
		}
		const settle = (next: number) => {
			if (Number.isNaN(base) || Math.abs(next - base) > 1e-9) {
				base = next;
				field.classList.remove('mixed');
				input.value = written();
				commit(next);
			} else {
				input.value = written();
			}
		};
		const done = () => {
			const typed = read(input.value);
			if (typed === undefined || Number.isNaN(typed)) {
				input.value = written();
				return;
			}
			settle(clamp(typed));
		};
		this.store.add(addDisposableListener(input, EventType.FOCUS, () => input.select()));
		this.store.add(addDisposableListener(input, EventType.CHANGE, done));
		this.store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			// Arrow keys nudge by a step (Shift: ten, Alt: a tenth); Enter commits; Escape takes the typing back.
			if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !options.readOnly) {
				e.preventDefault();
				const from = read(input.value) ?? (Number.isNaN(base) ? 0 : base);
				const step = (options.step ?? 1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
				settle(clamp((Number.isFinite(from) ? from : options.min ?? 0) + step));
				input.select();
			} else if (e.key === 'Enter') {
				input.blur();
			} else if (e.key === 'Escape') {
				input.value = written();
				input.blur();
			}
			e.stopPropagation();
		}));
		if (tag && !options.readOnly && !options.mixed) {
			tag.classList.add('scrub');
			const drag = this.store.add(new MutableDisposable<DisposableStore>());
			this.store.add(addDisposableListener(tag, EventType.POINTER_DOWN, (down: PointerEvent) => {
				if (down.button !== 0) {
					return;
				}
				down.preventDefault();
				tag.setPointerCapture(down.pointerId);
				const store = drag.value = new DisposableStore();
				const start = base;
				let current = base;
				this.host.hold();
				field.classList.add('scrubbing');
				store.add(addDisposableListener(tag, EventType.POINTER_MOVE, (move: PointerEvent) => {
					const step = (options.step ?? 1) * (move.shiftKey ? 10 : move.altKey ? 0.1 : 1);
					current = clamp(start + Math.round((move.clientX - down.clientX) / 2) * step);
					input.value = show(current);
					options.live?.(current);
				}));
				const up = () => {
					drag.clear();
					field.classList.remove('scrubbing');
					if (Math.abs(current - start) > 1e-9) {
						base = current;
						commit(current);
					} else {
						this.host.cancelLive();
					}
					this.host.release();
				};
				store.add(addDisposableListener(tag, EventType.POINTER_UP, up));
				store.add(addDisposableListener(tag, 'pointercancel', up));
			}));
		}
		return {
			field, input,
			set: next => {
				base = next;
				if (input.ownerDocument.activeElement !== input) {
					input.value = written();
				}
			},
		};
	}

	/**
	 * A slider with its number. Dragging shows `live` in the preview and changes nothing; letting go
	 * commits once. Taking the thumb moves it from where it is; a press on the rail jumps there. A
	 * double click goes back to `origin`.
	 */
	slider(parent: HTMLElement, value: number, options: IStudioSliderOptions, commit: (value: number) => void): IStudioSliderHandle {
		const { min, max, origin } = options;
		const step = options.step ?? (max - min) / 200;
		const toUnit = (next: number) => {
			const held = Math.min(max, Math.max(min, next));
			return options.log ? Math.log(held / min) / Math.log(max / min) : (held - min) / (max - min);
		};
		const fromUnit = (unit: number) => options.log ? min * Math.pow(max / min, unit) : min + unit * (max - min);
		const snap = (next: number) => {
			// A frequency steps finer at the low end than a fixed step would.
			const size = options.log ? Math.pow(10, Math.floor(Math.log10(Math.max(1, next))) - 2) : step;
			return Math.min(max, Math.max(min, micro(Math.round(next / size) * size)));
		};
		let base = options.mixed ? NaN : value;

		const track = append(parent, $('.volt-st-slider'));
		track.tabIndex = 0;
		track.setAttribute('role', 'slider');
		track.setAttribute('aria-valuemin', String(min));
		track.setAttribute('aria-valuemax', String(max));
		if (options.title) {
			track.setAttribute('aria-label', options.title);
		}
		track.classList.toggle('mixed', !!options.mixed);
		const rail = append(track, $('.volt-st-slider-rail'));
		const fill = append(rail, $('.volt-st-slider-fill'));
		if (origin !== undefined && origin > min && origin < max) {
			append(rail, $('.volt-st-slider-tick')).style.left = `${toUnit(origin) * 100}%`;
		}
		const thumb = append(rail, $('.volt-st-slider-thumb'));
		const from = options.from ?? min;
		const place = (next: number) => {
			if (Number.isNaN(next)) {
				return;
			}
			const a = toUnit(from) * 100;
			const b = toUnit(next) * 100;
			fill.style.left = `${Math.min(a, b)}%`;
			fill.style.width = `${Math.abs(b - a)}%`;
			thumb.style.left = `${b}%`;
			track.setAttribute('aria-valuenow', String(next));
		};
		place(base);
		const settle = (next: number) => {
			if (Number.isNaN(base) || Math.abs(next - base) > 1e-9) {
				base = next;
				track.classList.remove('mixed');
				place(next);
				number.set(next);
				commit(next);
			} else {
				this.host.cancelLive();
			}
		};
		const number = this.number(parent, value, {
			min, max, step, digits: options.digits, unit: options.unit, factor: options.factor, format: options.format, parse: options.parse, mixed: options.mixed, title: options.title, narrow: true,
		}, next => {
			base = next;
			track.classList.remove('mixed');
			place(next);
			commit(next);
		});

		const drag = this.store.add(new MutableDisposable<DisposableStore>());
		this.store.add(addDisposableListener(track, EventType.POINTER_DOWN, (down: PointerEvent) => {
			if (down.button !== 0) {
				return;
			}
			down.preventDefault();
			track.focus();
			if (down.detail >= 2 && origin !== undefined) {
				// The second press of a double click: back to the default, nothing to drag.
				settle(origin);
				return;
			}
			track.setPointerCapture(down.pointerId);
			const store = drag.value = new DisposableStore();
			const box = rail.getBoundingClientRect();
			const width = Math.max(1, box.width);
			const start = Number.isNaN(base) ? fromUnit((down.clientX - box.left) / width) : base;
			// On the thumb: it moves from where it is. On the rail: it comes to the pointer.
			const onThumb = !Number.isNaN(base) && Math.abs(down.clientX - (box.left + toUnit(base) * width)) <= 8;
			const offset = onThumb ? down.clientX - (box.left + toUnit(base) * width) : 0;
			let current = start;
			this.host.hold();
			track.classList.add('held');
			track.classList.remove('mixed');
			const at = (e: PointerEvent) => {
				let next = snap(fromUnit(Math.min(1, Math.max(0, (e.clientX - offset - box.left) / width))));
				if (origin !== undefined && Math.abs(toUnit(next) - toUnit(origin)) * width < 4) {
					next = origin;
				}
				if (next === current && e !== down) {
					return;
				}
				current = next;
				place(current);
				number.input.value = options.format ? options.format(current) : rounded(current * (options.factor ?? 1), options.digits);
				options.live?.(current);
			};
			if (!onThumb) {
				at(down);
			}
			store.add(addDisposableListener(track, EventType.POINTER_MOVE, at));
			const up = () => {
				drag.clear();
				track.classList.remove('held');
				settle(current);
				this.host.release();
			};
			store.add(addDisposableListener(track, EventType.POINTER_UP, up));
			store.add(addDisposableListener(track, 'pointercancel', up));
		}));
		this.store.add(addDisposableListener(track, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
			if (sign) {
				e.preventDefault();
				e.stopPropagation();
				const from = Number.isNaN(base) ? origin ?? min : base;
				const size = options.log ? from * 0.02 : step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
				settle(snap(from + sign * size));
			} else if ((e.key === 'Backspace' || e.key === 'Delete') && origin !== undefined) {
				e.preventDefault();
				e.stopPropagation();
				settle(origin);
			}
		}));
		return {
			track, number,
			set: next => {
				base = next;
				place(next);
				number.set(next);
			},
		};
	}

	/** A colour: its swatch (opens the system picker) and its value as text. */
	color(parent: HTMLElement, value: string, commit: (value: string) => void, live?: (value: string) => void): void {
		const field = append(parent, $('.volt-st-field.wide'));
		const swatch = append(field, $('label.volt-st-swatch'));
		const chip = append(swatch, $('span.volt-st-swatch-chip'));
		chip.classList.toggle('empty', !value);
		chip.style.background = value || '';
		const picker = append(swatch, $('input')) as HTMLInputElement;
		picker.type = 'color';
		picker.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
		picker.setAttribute('aria-label', localize('voltStudio.pickColor', "Pick a Color"));
		const input = append(field, $('input.volt-st-input.volt-st-mono')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.value = value;
		input.placeholder = localize('voltStudio.noColor', "None");
		let base = value;
		this.store.add(addDisposableListener(picker, EventType.INPUT, () => {
			chip.classList.remove('empty');
			chip.style.background = picker.value;
			input.value = picker.value;
			live?.(picker.value);
		}));
		this.store.add(addDisposableListener(picker, EventType.CHANGE, () => {
			if (picker.value !== base) {
				base = picker.value;
				commit(picker.value);
			}
		}));
		this.store.add(addDisposableListener(input, EventType.CHANGE, () => {
			const typed = input.value.trim();
			if (typed !== base) {
				base = typed;
				chip.classList.toggle('empty', !typed);
				chip.style.background = typed;
				commit(typed);
			}
		}));
		this.store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				input.blur();
			} else if (e.key === 'Escape') {
				input.value = base;
				input.blur();
			}
			e.stopPropagation();
		}));
	}

	/** Words: one line, or several (Cmd+Enter commits those). */
	text(parent: HTMLElement, value: string, commit: (value: string) => void, options: { readonly multiline?: boolean; readonly placeholder?: string; readonly ariaLabel?: string } = {}): HTMLInputElement | HTMLTextAreaElement {
		const field = append(parent, $(options.multiline ? '.volt-st-field.wide.tall' : '.volt-st-field.wide'));
		const input = append(field, $(options.multiline ? 'textarea.volt-st-input.volt-st-textarea' : 'input.volt-st-input')) as HTMLInputElement | HTMLTextAreaElement;
		if (options.multiline) {
			(input as HTMLTextAreaElement).rows = 3;
		} else {
			(input as HTMLInputElement).type = 'text';
		}
		input.spellcheck = false;
		input.value = value;
		if (options.placeholder) {
			input.placeholder = options.placeholder;
		}
		if (options.ariaLabel) {
			input.setAttribute('aria-label', options.ariaLabel);
		}
		let base = value;
		this.store.add(addDisposableListener(input, EventType.CHANGE, () => {
			if (input.value !== base) {
				base = input.value;
				commit(input.value);
			}
		}));
		this.store.add(addDisposableListener(input, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter' && (!options.multiline || e.metaKey || e.ctrlKey)) {
				input.blur();
			} else if (e.key === 'Escape') {
				input.value = base;
				input.blur();
			}
			e.stopPropagation();
		}));
		return input;
	}

	//#endregion
}
