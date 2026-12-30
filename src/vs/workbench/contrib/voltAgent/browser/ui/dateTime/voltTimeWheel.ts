/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './voltDateTime.css';
import { $, addDisposableListener, append, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { combineDayAndTime, dateTimeFormat, startOfDay } from './voltDateTime.js';

/** Height of one row in a wheel column; the CSS uses the same number. */
const ROW = 32;
/** Rows visible in a column: the picked one in the middle, two above and two below. */
const VISIBLE = 5;
const MINUTES_PER_DAY = 24 * 60;

/** "9:00 AM": a time of day on a 12-hour clock, whatever the locale's own clock. */
export function formatTime12(minutes: number, locale?: string): string {
	return dateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true }).format(combineDayAndTime(startOfDay(Date.now()), minutes));
}

/** The locale's names for the morning and the afternoon ("AM", "PM"). */
function dayPeriods(locale?: string): readonly [string, string] {
	const format = dateTimeFormat(locale, { hour: 'numeric', hour12: true });
	const name = (hour: number) => format.formatToParts(combineDayAndTime(startOfDay(Date.now()), hour * 60)).find(part => part.type === 'dayPeriod')?.value;
	return [name(9) ?? 'AM', name(21) ?? 'PM'];
}

interface IColumn {
	readonly kind: 'hour' | 'minute' | 'period';
	readonly element: HTMLElement;
	readonly values: readonly number[];
	readonly labels: readonly string[];
	readonly wrap: boolean;
	/** Index of the picked row. */
	index: number;
	/** Digits typed into the column in the last second ("1", then "1" for 11). */
	typed: string;
	typedAt: number;
}

export interface IVoltTimeWheelOptions {
	/** Minutes after midnight. */
	readonly value: number;
	readonly ariaLabel: string;
	/** Minutes between the rows of the minute column (1 by default); a value off the step is listed too. */
	readonly minuteStep?: number;
	readonly locale?: string;
}

/**
 * A time picker of three scroll wheels, as on iOS and macOS: hours 1-12, minutes and AM/PM. Each
 * column snaps to its rows; the picked row sits in a band across the middle. Every column is a
 * spin button: Up / Down step it (wrapping), Page Up / Page Down step five, Home / End go to its
 * ends, Left / Right move between columns, digits type an hour or minute and A / P pick the half
 * of the day. A click on a row scrolls it into the band.
 */
export class VoltTimeWheel extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<number>());
	/** Fires once a column settles on another value. */
	readonly onDidChange: Event<number> = this._onDidChange.event;

	private readonly _onDidSubmit = this._register(new Emitter<void>());
	/** Enter in a column. */
	readonly onDidSubmit: Event<void> = this._onDidSubmit.event;

	readonly element: HTMLElement;
	private readonly columns: IColumn[] = [];
	private minutes: number;

	constructor(parent: HTMLElement, options: IVoltTimeWheelOptions) {
		super();
		this.minutes = clampMinutes(options.value);
		this.element = append(parent, $('.volt-tw'));
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', options.ariaLabel);
		this._register(toDisposable(() => this.element.remove()));
		append(this.element, $('.volt-tw-band')).setAttribute('aria-hidden', 'true');

		const step = Math.max(1, Math.min(30, options.minuteStep ?? 1));
		const minutes = new Set<number>();
		for (let minute = 0; minute < 60; minute += step) {
			minutes.add(minute);
		}
		minutes.add(this.minutes % 60);
		const minuteValues = [...minutes].sort((a, b) => a - b);
		const [am, pm] = dayPeriods(options.locale);

		this.addColumn('hour', localize('voltTimeWheel.hour', "Hour"), Array.from({ length: 12 }, (_, i) => i + 1), value => String(value), true);
		append(this.element, $('span.volt-tw-colon')).textContent = ':';
		this.addColumn('minute', localize('voltTimeWheel.minute', "Minute"), minuteValues, value => String(value).padStart(2, '0'), true);
		this.addColumn('period', localize('voltTimeWheel.period', "AM or PM"), [0, 1], value => value ? pm : am, false);
		this.syncColumns(false);
	}

	get value(): number {
		return this.minutes;
	}

	/** Moves the wheels to `minutes` without firing {@link onDidChange}. */
	setValue(minutes: number): void {
		this.minutes = clampMinutes(minutes);
		const minuteColumn = this.columns[1];
		if (!minuteColumn.values.includes(this.minutes % 60)) {
			// Off the minute column's step: put the nearest listed minute in the band.
			this.minutes -= this.minutes % 60;
			this.minutes += minuteColumn.values.reduce((best, value) => Math.abs(value - minutes % 60) < Math.abs(best - minutes % 60) ? value : best, 0);
		}
		this.syncColumns(false);
	}

	/** Focuses the hour column (or `kind`). */
	focus(kind: IColumn['kind'] = 'hour'): void {
		this.columns.find(column => column.kind === kind)?.element.focus();
	}

	private addColumn(kind: IColumn['kind'], label: string, values: readonly number[], format: (value: number) => string, wrap: boolean): void {
		const element = append(this.element, $(`.volt-tw-column.${kind}`));
		element.tabIndex = 0;
		element.setAttribute('role', 'spinbutton');
		element.setAttribute('aria-label', label);
		const track = append(element, $('.volt-tw-track'));
		const labels = values.map(format);
		const column: IColumn = { kind, element, values, labels, wrap, index: 0, typed: '', typedAt: 0 };
		this.columns.push(column);
		values.forEach((_, index) => {
			const item = append(track, $('.volt-tw-item'));
			item.textContent = labels[index];
			item.setAttribute('aria-hidden', 'true');
			this._register(addDisposableListener(item, EventType.MOUSE_DOWN, e => {
				// Keep the press from starting a text selection; focus the column for the keyboard.
				e.preventDefault();
				element.focus({ preventScroll: true });
			}));
			this._register(addDisposableListener(item, EventType.CLICK, () => this.pick(column, index, true)));
		});
		if (kind === 'period') {
			element.style.setProperty('--volt-tw-rows', String(values.length));
		}

		// Settle on the row in the band when scrolling stops (a wheel, a trackpad, a drag).
		let settle: number | undefined;
		const window = getWindow(element);
		this._register(addDisposableListener(element, 'scroll', () => {
			this.markRow(column, Math.round(element.scrollTop / ROW));
			window.clearTimeout(settle);
			settle = window.setTimeout(() => this.settle(column), 120);
		}, { passive: true }));
		this._register(addDisposableListener(element, 'scrollend', () => {
			window.clearTimeout(settle);
			this.settle(column);
		}));
		this._register(toDisposable(() => window.clearTimeout(settle)));
		this._register(addDisposableListener(element, EventType.KEY_DOWN, e => this.onKey(column, e)));
	}

	private settle(column: IColumn): void {
		const index = Math.max(0, Math.min(column.values.length - 1, Math.round(column.element.scrollTop / ROW)));
		if (index !== column.index) {
			this.pick(column, index, false);
		}
	}

	/** Picks row `index` of a column and fires the new time. */
	private pick(column: IColumn, index: number, scroll: boolean): void {
		column.index = index;
		this.markRow(column, index);
		this.syncAria(column);
		if (scroll) {
			column.element.scrollTo({ top: index * ROW, behavior: 'smooth' });
		}
		const value = this.fromColumns();
		if (value !== this.minutes) {
			this.minutes = value;
			this._onDidChange.fire(value);
		}
	}

	private fromColumns(): number {
		const [hour, minute, period] = this.columns;
		const hour12 = hour.values[hour.index];
		return ((hour12 % 12) + (period.values[period.index] ? 12 : 0)) * 60 + minute.values[minute.index];
	}

	/** Puts every column on the current time; `smooth` animates the move. */
	private syncColumns(smooth: boolean): void {
		const hours = Math.floor(this.minutes / 60);
		const [hour, minute, period] = this.columns;
		hour.index = hour.values.indexOf(hours % 12 === 0 ? 12 : hours % 12);
		minute.index = Math.max(0, minute.values.indexOf(this.minutes % 60));
		period.index = hours >= 12 ? 1 : 0;
		for (const column of this.columns) {
			this.markRow(column, column.index);
			this.syncAria(column);
			column.element.scrollTo({ top: column.index * ROW, behavior: smooth ? 'smooth' : 'instant' });
		}
	}

	private markRow(column: IColumn, index: number): void {
		const items = column.element.firstElementChild?.children ?? [];
		for (let i = 0; i < items.length; i++) {
			items[i].classList.toggle('selected', i === index);
		}
	}

	private syncAria(column: IColumn): void {
		const element = column.element;
		element.setAttribute('aria-valuenow', String(column.values[column.index]));
		element.setAttribute('aria-valuetext', column.labels[column.index]);
		element.setAttribute('aria-valuemin', String(column.values[0]));
		element.setAttribute('aria-valuemax', String(column.values[column.values.length - 1]));
	}

	private step(column: IColumn, by: number): void {
		const count = column.values.length;
		const next = column.wrap ? ((column.index + by) % count + count) % count : Math.max(0, Math.min(count - 1, column.index + by));
		if (next !== column.index) {
			this.pick(column, next, true);
		}
	}

	private onKey(column: IColumn, e: KeyboardEvent): void {
		const at = this.columns.indexOf(column);
		switch (e.key) {
			case 'ArrowUp': this.step(column, -1); break;
			case 'ArrowDown': this.step(column, 1); break;
			case 'PageUp': this.step(column, -5); break;
			case 'PageDown': this.step(column, 5); break;
			case 'Home': this.pick(column, 0, true); break;
			case 'End': this.pick(column, column.values.length - 1, true); break;
			case 'ArrowLeft': this.columns[Math.max(0, at - 1)].element.focus(); break;
			case 'ArrowRight': this.columns[Math.min(this.columns.length - 1, at + 1)].element.focus(); break;
			case 'Enter':
				this._onDidSubmit.fire();
				break;
			default:
				if (!this.onType(column, e.key)) {
					return;
				}
		}
		e.preventDefault();
		e.stopPropagation();
	}

	/** Digits type an hour or a minute ("1" then "1" is 11); A and P pick the half of the day. */
	private onType(column: IColumn, key: string): boolean {
		if (column.kind === 'period') {
			const lower = key.toLowerCase();
			if (lower !== 'a' && lower !== 'p') {
				return false;
			}
			this.pick(column, lower === 'p' ? 1 : 0, true);
			return true;
		}
		if (!/^\d$/.test(key)) {
			return false;
		}
		const now = Date.now();
		const typed = now - column.typedAt < 1000 ? column.typed + key : key;
		column.typedAt = now;
		let value = Number(typed);
		const max = column.kind === 'hour' ? 12 : 59;
		if (value > max || typed.length > 2) {
			value = Number(key);
			column.typed = key;
		} else {
			column.typed = typed;
		}
		const index = column.values.indexOf(value);
		const target = index >= 0 ? index : column.values.findIndex(entry => entry >= value);
		if (target >= 0) {
			this.pick(column, target, true);
		}
		return true;
	}
}

function clampMinutes(minutes: number): number {
	return Math.max(0, Math.min(MINUTES_PER_DAY - 1, Math.round(minutes)));
}

/** The column's height in pixels, for hosts that size a panel around the wheel. */
export const TIME_WHEEL_HEIGHT = ROW * VISIBLE;
