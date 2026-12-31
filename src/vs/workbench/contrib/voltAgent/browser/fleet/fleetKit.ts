/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/fleetKit.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';

/*
 * The pieces every Fleet tab is made of, top to bottom:
 *
 *   bar        views on the left (List, Board...), the tab's tools on the right
 *   stat strip one flat row of numbers, each a label, the number and a quieter line
 *   chip bar   one-click filters, the filters in force as removable pills, and "8 of 12"
 *   list       VS Code lists, edge to edge
 *
 * and, in a detail panel: section labels, property rows (icon, name, value), meters and a stepper.
 * Everything here is plain DOM with the workbench's colours; no backgrounds behind the strip.
 */

//#region Bar

export interface IFleetBar {
	readonly element: HTMLElement;
	/** The views and anything that belongs with them. */
	readonly start: HTMLElement;
	/** The tab's tools: filter, group, search, the main action. */
	readonly end: HTMLElement;
}

export function createFleetBar(parent: HTMLElement): IFleetBar {
	const element = append(parent, $('.volt-fleet-kit-bar'));
	const start = append(element, $('.volt-fleet-kit-bar-start'));
	const end = append(element, $('.volt-fleet-kit-bar-end'));
	return { element, start, end };
}

/** A square icon button for the bar (search, shortcuts, refresh). */
export function createFleetIconButton(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, label: string, onClick: (anchor: HTMLElement) => void, keybinding?: string): HTMLButtonElement {
	const button = append(parent, $('button.volt-fleet-kit-icon')) as HTMLButtonElement;
	button.type = 'button';
	button.setAttribute('aria-label', label);
	button.appendChild(renderIcon(icon));
	setAgentTooltip(button, label, keybinding);
	store.add(addDisposableListener(button, EventType.CLICK, () => onClick(button)));
	return button;
}

//#endregion

//#region View tabs

export interface IFleetView<T extends string = string> {
	readonly id: T;
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly tooltip?: string;
}

export interface IFleetViewTabs<T extends string = string> {
	readonly element: HTMLElement;
	readonly value: T;
	setValue(id: T): void;
	/** A count after the label; undefined or 0 hides it. */
	setCount(id: T, count: number | undefined): void;
}

/** The views of one tab as quiet tabs: the shown one sits on a soft fill. Arrow keys move between them. */
export function createFleetViewTabs<T extends string>(parent: HTMLElement, store: DisposableStore, options: { readonly views: readonly IFleetView<T>[]; readonly value: T; readonly ariaLabel: string; readonly onChange: (id: T) => void }): IFleetViewTabs<T> {
	const element = append(parent, $('.volt-fleet-kit-views'));
	element.setAttribute('role', 'tablist');
	element.setAttribute('aria-label', options.ariaLabel);
	const tabs = new Map<T, { readonly button: HTMLButtonElement; readonly count: HTMLElement }>();
	let value = options.value;
	const paint = () => {
		for (const [id, { button }] of tabs) {
			const selected = id === value;
			button.classList.toggle('selected', selected);
			button.setAttribute('aria-selected', String(selected));
			button.tabIndex = selected ? 0 : -1;
		}
	};
	const pick = (id: T, focus: boolean) => {
		const tab = tabs.get(id);
		if (focus) {
			tab?.button.focus();
		}
		if (id !== value) {
			value = id;
			paint();
			options.onChange(id);
		}
	};
	for (const view of options.views) {
		const button = append(element, $('button.volt-fleet-kit-view')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('role', 'tab');
		if (view.icon) {
			button.appendChild(renderIcon(view.icon));
		}
		append(button, $('span.label')).textContent = view.label;
		const count = append(button, $('span.count'));
		count.hidden = true;
		if (view.tooltip) {
			setAgentTooltip(button, view.tooltip);
		}
		store.add(addDisposableListener(button, EventType.CLICK, () => pick(view.id, false)));
		store.add(addDisposableListener(button, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			const ids = options.views.map(v => v.id);
			const at = ids.indexOf(view.id);
			if (event.equals(KeyCode.RightArrow) || event.equals(KeyCode.LeftArrow)) {
				EventHelper.stop(e, true);
				const next = ids[(at + (event.equals(KeyCode.RightArrow) ? 1 : ids.length - 1)) % ids.length];
				pick(next, true);
			}
		}));
		tabs.set(view.id, { button, count });
	}
	paint();
	return {
		element,
		get value() { return value; },
		setValue: id => {
			if (id !== value && tabs.has(id)) {
				value = id;
				paint();
			}
		},
		setCount: (id, n) => {
			const tab = tabs.get(id);
			if (tab) {
				// A row of zeros says nothing: only views with something in them show a count.
				tab.count.hidden = !n;
				tab.count.textContent = n ? String(n) : '';
			}
		},
	};
}

//#endregion

//#region Stat strip

export interface IFleetStatCell<T extends string = string> {
	readonly id: T;
	readonly label: string;
	/** What a click does, read out and shown on hover. Without onClick on the strip, cells are readouts. */
	readonly tooltip?: string;
}

export type FleetStatTone = 'bad' | 'warn' | 'good' | 'active';

export interface IFleetStatValue {
	readonly value: string;
	readonly sub?: string;
	readonly tone?: FleetStatTone;
}

export interface IFleetStatStrip<T extends string = string> {
	readonly element: HTMLElement;
	update(id: T, value: IFleetStatValue): void;
	/** Marks the cell whose filter is in force. */
	setPressed(id: T | undefined): void;
}

/**
 * One flat row of numbers split by hairlines, as many cells as fit (they wrap two or three to a row on a
 * narrow page). A cell is a label, the number, and a quieter line under it. With onClick, each cell is a
 * button that applies the filter it counts.
 */
export function createFleetStatStrip<T extends string>(parent: HTMLElement, store: DisposableStore, options: { readonly cells: readonly IFleetStatCell<T>[]; readonly ariaLabel: string; readonly onClick?: (id: T) => void }): IFleetStatStrip<T> {
	const element = append(parent, $('.volt-fleet-kit-stats'));
	element.setAttribute('role', 'group');
	element.setAttribute('aria-label', options.ariaLabel);
	const cells = new Map<T, { readonly el: HTMLElement; readonly value: HTMLElement; readonly sub: HTMLElement; readonly label: string; last?: IFleetStatValue }>();
	for (const cell of options.cells) {
		const el = append(element, $(options.onClick ? 'button.volt-fleet-kit-stat.clickable' : 'div.volt-fleet-kit-stat'));
		if (options.onClick) {
			(el as HTMLButtonElement).type = 'button';
			const onClick = options.onClick;
			store.add(addDisposableListener(el, EventType.CLICK, () => onClick(cell.id)));
		}
		append(el, $('span.label')).textContent = cell.label;
		const value = append(el, $('span.value'));
		const sub = append(el, $('span.sub'));
		if (cell.tooltip) {
			setAgentTooltip(el, cell.tooltip);
		}
		cells.set(cell.id, { el, value, sub, label: cell.label });
	}
	return {
		element,
		update: (id, next) => {
			const cell = cells.get(id);
			if (!cell || (cell.last && cell.last.value === next.value && cell.last.sub === next.sub && cell.last.tone === next.tone)) {
				return;
			}
			cell.last = next;
			cell.value.textContent = next.value;
			cell.sub.textContent = next.sub ?? '';
			cell.sub.hidden = !next.sub;
			for (const tone of ['bad', 'warn', 'good', 'active'] as const) {
				cell.el.classList.toggle(tone, next.tone === tone);
			}
			cell.el.classList.toggle('zero', next.value === '0');
			cell.el.setAttribute('aria-label', [cell.label, next.value, next.sub].filter(Boolean).join(', '));
		},
		setPressed: id => {
			for (const [cellId, cell] of cells) {
				cell.el.classList.toggle('pressed', cellId === id);
				if (options.onClick) {
					cell.el.setAttribute('aria-pressed', String(cellId === id));
				}
			}
		},
	};
}

//#endregion

//#region Chip bar

export interface IFleetChip<T extends string = string> {
	readonly id: T;
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly tooltip?: string;
}

export interface IFleetFilterPill {
	readonly id: string;
	/** Says the whole rule: "Tracker is GitHub", "Label is bug". */
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly onRemove: () => void;
}

export interface IFleetChipBar<T extends string = string> {
	readonly element: HTMLElement;
	setPressed(ids: ReadonlySet<T>): void;
	setPills(pills: readonly IFleetFilterPill[]): void;
	/** The right-hand count: "8 of 12 issues". */
	setCount(text: string): void;
	/** Hides a chip that has nothing to show (no PRs, no machines). */
	setChipHidden(id: T, hidden: boolean): void;
}

/** One-click filters as quiet pills, the rules in force as removable pills after them, Clear, and the count on the right. */
export function createFleetChipBar<T extends string>(parent: HTMLElement, store: DisposableStore, options: { readonly chips: readonly IFleetChip<T>[]; readonly ariaLabel: string; readonly onToggle: (id: T) => void; readonly onClear: () => void }): IFleetChipBar<T> {
	const element = append(parent, $('.volt-fleet-kit-chips'));
	element.setAttribute('role', 'toolbar');
	element.setAttribute('aria-label', options.ariaLabel);
	const row = append(element, $('.volt-fleet-kit-chips-row'));
	const chips = new Map<T, HTMLButtonElement>();
	for (const chip of options.chips) {
		const button = append(row, $('button.volt-fleet-kit-chip')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-pressed', 'false');
		if (chip.icon) {
			button.appendChild(renderIcon(chip.icon));
		}
		append(button, $('span.label')).textContent = chip.label;
		if (chip.tooltip) {
			setAgentTooltip(button, chip.tooltip);
		}
		store.add(addDisposableListener(button, EventType.CLICK, () => options.onToggle(chip.id)));
		chips.set(chip.id, button);
	}
	const divider = append(row, $('span.volt-fleet-kit-chips-divider'));
	const pillsHost = append(row, $('span.volt-fleet-kit-pills'));
	const clear = append(row, $('button.volt-fleet-kit-clear')) as HTMLButtonElement;
	clear.type = 'button';
	clear.appendChild(renderIcon(Codicon.close));
	append(clear, $('span.label')).textContent = localize('voltFleetKit.clear', "Clear");
	store.add(addDisposableListener(clear, EventType.CLICK, () => options.onClear()));
	const count = append(element, $('span.volt-fleet-kit-count'));
	const pillStore = store.add(new DisposableStore());
	let pressed = 0;
	let pills = 0;
	const sync = () => {
		clear.hidden = !pressed && !pills;
		divider.hidden = !pills;
	};
	sync();
	return {
		element,
		setPressed: ids => {
			pressed = 0;
			for (const [id, button] of chips) {
				const on = ids.has(id);
				pressed += on ? 1 : 0;
				button.classList.toggle('pressed', on);
				button.setAttribute('aria-pressed', String(on));
			}
			sync();
		},
		setPills: next => {
			pillStore.clear();
			clearNode(pillsHost);
			pills = next.length;
			for (const pill of next) {
				const el = append(pillsHost, $('span.volt-fleet-kit-pill'));
				if (pill.icon) {
					el.appendChild(renderIcon(pill.icon));
				}
				append(el, $('span.label')).textContent = pill.label;
				const remove = append(el, $('button.remove')) as HTMLButtonElement;
				remove.type = 'button';
				remove.setAttribute('aria-label', localize('voltFleetKit.removeFilter', "Remove filter: {0}", pill.label));
				remove.appendChild(renderIcon(Codicon.close));
				pillStore.add(addDisposableListener(remove, EventType.CLICK, () => pill.onRemove()));
			}
			sync();
		},
		setCount: text => {
			if (count.textContent !== text) {
				count.textContent = text;
			}
		},
		setChipHidden: (id, hidden) => {
			const button = chips.get(id);
			if (button) {
				button.hidden = hidden;
			}
		},
	};
}

//#endregion

//#region Detail panel parts

/** A small section label with an optional count or note after it: "Agents · 1 running". */
export function appendFleetSection(parent: HTMLElement, label: string, meta?: string): HTMLElement {
	const el = append(parent, $('.volt-fleet-kit-section'));
	append(el, $('span.label')).textContent = label;
	if (meta) {
		append(el, $('span.meta')).textContent = meta;
	}
	return el;
}

/** One property row: icon, name, then the value element the caller fills. */
export function appendFleetProp(parent: HTMLElement, icon: ThemeIcon, name: string): HTMLElement {
	const row = append(parent, $('.volt-fleet-kit-prop'));
	const key = append(row, $('span.key'));
	key.appendChild(renderIcon(icon));
	append(key, $('span')).textContent = name;
	return append(row, $('span.value'));
}

/** A labelled bar: CPU, memory, disk, context, usage. fraction is 0..1; past 0.85 it turns to the warning colour. */
export function appendFleetMeter(parent: HTMLElement, icon: ThemeIcon | undefined, name: string, fraction: number, text: string): HTMLElement {
	const row = append(parent, $('.volt-fleet-kit-meter'));
	const key = append(row, $('span.key'));
	if (icon) {
		key.appendChild(renderIcon(icon));
	}
	append(key, $('span')).textContent = name;
	const track = append(row, $('span.track'));
	const fill = append(track, $('span.fill'));
	const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
	fill.style.width = `${Math.round(clamped * 100)}%`;
	row.classList.toggle('high', clamped > 0.85);
	append(row, $('span.text')).textContent = text;
	row.setAttribute('role', 'meter');
	row.setAttribute('aria-label', `${name} ${text}`);
	row.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
	row.setAttribute('aria-valuemin', '0');
	row.setAttribute('aria-valuemax', '100');
	return row;
}

export type FleetStepState = 'done' | 'current' | 'todo' | 'bad';

export interface IFleetStep {
	readonly id: string;
	readonly label: string;
	readonly state: FleetStepState;
	readonly tooltip?: string;
}

/** Stops on a line, a label under each: where something stands among its steps. Clicking a stop calls onPick. */
export function appendFleetStepper(parent: HTMLElement, store: DisposableStore, steps: readonly IFleetStep[], onPick?: (id: string) => void, picked?: string): HTMLElement {
	const el = append(parent, $('.volt-fleet-kit-stepper'));
	el.setAttribute('role', 'list');
	el.style.setProperty('--volt-fleet-kit-steps', String(steps.length));
	const reached = steps.reduce((last, step, i) => step.state === 'todo' ? last : i, 0);
	el.style.setProperty('--volt-fleet-kit-reached', String(steps.length > 1 ? reached / (steps.length - 1) : 0));
	append(el, $('span.line'));
	append(el, $('span.line.reached'));
	for (const step of steps) {
		const stop = append(el, $(onPick ? 'button.stop' : 'span.stop')) as HTMLElement;
		stop.classList.add(step.state);
		stop.classList.toggle('picked', step.id === picked);
		stop.setAttribute('role', 'listitem');
		if (onPick) {
			(stop as HTMLButtonElement).type = 'button';
			store.add(addDisposableListener(stop, EventType.CLICK, () => onPick(step.id)));
		}
		const dot = append(stop, $('span.dot'));
		if (step.state === 'done') {
			dot.appendChild(renderIcon(Codicon.check));
		} else if (step.state === 'bad') {
			dot.appendChild(renderIcon(Codicon.close));
		}
		append(stop, $('span.name')).textContent = step.label;
		stop.setAttribute('aria-label', step.tooltip ?? step.label);
		if (step.state === 'current') {
			stop.setAttribute('aria-current', 'step');
		}
		if (step.tooltip) {
			setAgentTooltip(stop, step.tooltip);
		}
	}
	return el;
}

//#endregion
