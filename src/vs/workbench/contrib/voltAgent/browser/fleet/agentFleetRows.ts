/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { createHomeSearchIcon } from '../home/agentHomeIcons.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';

/** Every row of Fleet's Agents and Machines tabs, whatever it lists. */
export const FLEET_LINE_HEIGHT = 36;

export type FleetLineTone = 'active' | 'warn' | 'bad' | 'good' | 'muted';

export interface IFleetLineAction {
	readonly icon: ThemeIcon;
	readonly label: string;
	run(): void;
}

export interface IFleetLineButton extends Omit<IFleetLineAction, 'icon'> {
	readonly icon?: ThemeIcon;
	readonly kind: VoltButtonKind;
	readonly tip?: string;
}

/**
 * What one row says. Left: how it stands, its name and a quieter line. Right: its figures in
 * columns that line up down the group, then its clock, which its actions replace on hover.
 */
export interface IFleetLine {
	/** Its state: an icon, or a plain dot when left out. */
	readonly icon?: ThemeIcon;
	readonly tone?: FleetLineTone;
	readonly state: string;
	readonly title: string;
	readonly titleTip?: string;
	readonly detail?: string;
	readonly detailTip?: string;
	/** A row under the one above it (a machine's chats). */
	readonly indent?: boolean;
	/** Finished and not looked at yet. */
	readonly unseen?: boolean;
	readonly warning?: string;
	readonly badges?: readonly { readonly icon: ThemeIcon; readonly count: number; readonly tip: string }[];
	readonly link?: { readonly label: string; readonly tip: string; run(): void };
	/** Every row of a group gives the same columns, empty or not, so they line up. */
	readonly columns?: readonly { readonly id: string; readonly text: string; readonly tip?: string }[];
	readonly meters?: readonly { readonly label: string; readonly fraction: number; readonly tip: string }[];
	/** Always in view: the answer a row waits for. */
	readonly buttons?: readonly IFleetLineButton[];
	/** On hover. */
	readonly actions?: readonly IFleetLineAction[];
}

/** The parts of a row that move on while nothing else changes. */
export interface IFleetLineClock {
	/** "Working", next to the name. */
	readonly status?: string;
	readonly clock?: string;
	readonly clockTip?: string;
	readonly quiet?: string;
	readonly quietTip?: string;
	/** How far along it is, 0..1: a hairline under the row. */
	readonly fraction?: number;
}

export interface IFleetLineSource<T> {
	describe(element: T): IFleetLine;
	clock(element: T, now: number): IFleetLineClock;
}

interface IFleetLineTemplate<T> {
	readonly root: HTMLElement;
	readonly glyph: HTMLElement;
	readonly title: HTMLElement;
	readonly status: HTMLElement;
	readonly quiet: HTMLElement;
	readonly warning: HTMLElement;
	readonly detail: HTMLElement;
	readonly extras: HTMLElement;
	readonly columns: HTMLElement;
	readonly buttons: HTMLElement;
	readonly end: HTMLElement;
	readonly clock: HTMLElement;
	readonly actions: HTMLElement;
	readonly fill: HTMLElement;
	readonly store: DisposableStore;
	element: T | undefined;
}

/** The row is the list's: a control in it keeps its pointer and key events to itself. */
function ownEvents(el: HTMLElement, store: DisposableStore): void {
	for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick', 'keydown']) {
		store.add(addDisposableListener(el, type, e => e.stopPropagation()));
	}
}

function clickable(el: HTMLElement, store: DisposableStore, run: () => void): void {
	ownEvents(el, store);
	store.add(addDisposableListener(el, EventType.CLICK, e => {
		EventHelper.stop(e, true);
		run();
	}));
}

function setText(el: HTMLElement, text: string | undefined): void {
	const next = text ?? '';
	if (el.textContent !== next) {
		el.textContent = next;
	}
	el.style.display = next ? '' : 'none';
}

const TEMPLATE_ID = 'voltFleetLine';

class FleetLineRenderer<T> implements IListRenderer<T, IFleetLineTemplate<T>> {
	readonly templateId = TEMPLATE_ID;
	private readonly templates = new Set<IFleetLineTemplate<T>>();

	constructor(private readonly source: IFleetLineSource<T>) { }

	renderTemplate(container: HTMLElement): IFleetLineTemplate<T> {
		const root = append(container, $('.volt-fleet-line'));
		const glyph = append(root, $('span.volt-fleet-line-glyph'));
		const main = append(root, $('.volt-fleet-line-main'));
		const title = append(main, $('span.volt-fleet-line-title'));
		const status = append(main, $('span.volt-fleet-line-status'));
		const quiet = append(main, $('span.volt-fleet-line-quiet'));
		const warning = append(main, $('span.volt-fleet-line-warning'));
		warning.appendChild(renderIcon(Codicon.warning));
		const detail = append(main, $('span.volt-fleet-line-detail'));
		const extras = append(root, $('.volt-fleet-line-extras'));
		const columns = append(root, $('.volt-fleet-line-columns'));
		const buttons = append(root, $('.volt-fleet-line-buttons'));
		const end = append(root, $('.volt-fleet-line-end'));
		const clock = append(end, $('span.volt-fleet-line-clock'));
		const actions = append(end, $('.volt-fleet-line-actions'));
		const fill = append(append(root, $('span.volt-fleet-line-progress')), $('i'));
		const template: IFleetLineTemplate<T> = { root, glyph, title, status, quiet, warning, detail, extras, columns, buttons, end, clock, actions, fill, store: new DisposableStore(), element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(element: T, _index: number, t: IFleetLineTemplate<T>): void {
		t.store.clear();
		t.element = element;
		const line = this.source.describe(element);
		t.root.classList.toggle('indent', !!line.indent);
		t.root.classList.toggle('unseen', !!line.unseen);

		t.glyph.className = `volt-fleet-line-glyph ${line.tone ?? 'muted'}`;
		clearNode(t.glyph);
		if (line.icon) {
			t.glyph.appendChild(renderIcon(line.icon));
		} else {
			append(t.glyph, $('span.dot'));
		}
		setAgentTooltip(t.glyph, line.state);
		t.title.textContent = line.title;
		setAgentTooltip(t.title, line.titleTip);
		t.warning.style.display = line.warning ? '' : 'none';
		setAgentTooltip(t.warning, line.warning);
		setText(t.detail, line.detail);
		setAgentTooltip(t.detail, line.detailTip);

		clearNode(t.extras);
		for (const badge of line.badges ?? []) {
			const el = append(t.extras, $('span.volt-fleet-line-badge'));
			el.appendChild(renderIcon(badge.icon));
			append(el, $('span')).textContent = String(badge.count);
			setAgentTooltip(el, badge.tip);
		}
		for (const meter of line.meters ?? []) {
			const el = append(t.extras, $('span.volt-fleet-line-meter'));
			append(el, $('span')).textContent = meter.label;
			const fill = append(append(el, $('span.track')), $('i'));
			fill.style.width = `${Math.round(meter.fraction * 100)}%`;
			el.classList.toggle('high', meter.fraction >= 0.9);
			setAgentTooltip(el, meter.tip);
		}
		const link = line.link;
		if (link) {
			const el = append(t.extras, $('span.volt-fleet-line-link'));
			el.setAttribute('role', 'link');
			el.appendChild(renderIcon(Codicon.globe));
			append(el, $('span')).textContent = link.label;
			setAgentTooltip(el, link.tip);
			clickable(el, t.store, () => link.run());
		}
		t.extras.style.display = t.extras.childElementCount ? '' : 'none';

		clearNode(t.columns);
		for (const column of line.columns ?? []) {
			const el = append(t.columns, $(`span.volt-fleet-line-column.${column.id}`));
			el.textContent = column.text;
			setAgentTooltip(el, column.tip);
		}

		clearNode(t.buttons);
		for (const button of line.buttons ?? []) {
			const control = t.store.add(createVoltButton(t.buttons, button.kind, { supportIcons: true }));
			control.label = button.icon ? `$(${button.icon.id}) ${button.label}` : button.label;
			control.element.classList.add('volt-fleet-button');
			setAgentTooltip(control.element, button.tip);
			ownEvents(control.element, t.store);
			t.store.add(control.onDidClick(e => {
				if (e) {
					EventHelper.stop(e, true);
				}
				button.run();
			}));
		}
		t.buttons.style.display = line.buttons?.length ? '' : 'none';

		clearNode(t.actions);
		for (const action of line.actions ?? []) {
			const el = append(t.actions, $('span.volt-fleet-line-action'));
			el.setAttribute('role', 'button');
			el.setAttribute('aria-label', action.label);
			el.appendChild(renderIcon(action.icon));
			setAgentTooltip(el, action.label);
			clickable(el, t.store, () => action.run());
		}
		t.root.classList.toggle('has-actions', !!line.actions?.length);
		this.tickOne(t, Date.now());
	}

	disposeElement(_element: T, _index: number, t: IFleetLineTemplate<T>): void {
		t.store.clear();
		t.element = undefined;
	}

	disposeTemplate(t: IFleetLineTemplate<T>): void {
		t.store.dispose();
		this.templates.delete(t);
	}

	tick(now: number): void {
		for (const t of this.templates) {
			this.tickOne(t, now);
		}
	}

	private tickOne(t: IFleetLineTemplate<T>, now: number): void {
		if (t.element === undefined) {
			return;
		}
		const clock = this.source.clock(t.element, now);
		setText(t.status, clock.status);
		setText(t.quiet, clock.quiet);
		setAgentTooltip(t.quiet, clock.quietTip);
		// The clock keeps its column while it is empty.
		if (t.clock.textContent !== (clock.clock ?? '')) {
			t.clock.textContent = clock.clock ?? '';
		}
		setAgentTooltip(t.clock, clock.clockTip);
		t.root.classList.toggle('has-progress', clock.fraction !== undefined);
		t.fill.style.transform = `scaleX(${clock.fraction ?? 0})`;
	}
}

export interface IFleetLineListOptions<T> extends IFleetLineSource<T> {
	/** The WorkbenchList's id. */
	readonly id: string;
	readonly ariaLabel: string;
	getId(element: T): string;
	getAriaLabel(element: T): string;
	open(element: T): void;
}

/**
 * One group's rows: a WorkbenchList as tall as its rows (the page scrolls, not the list), drawn
 * again only when what it shows changed. A redraw under the pointer would eat a click on Allow.
 */
export class FleetLineList<T> extends Disposable {
	readonly list: WorkbenchList<T>;
	private readonly renderer: FleetLineRenderer<T>;
	private shown: string | undefined;

	constructor(
		private readonly host: HTMLElement,
		private readonly options: IFleetLineListOptions<T>,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		host.classList.add('volt-fleet-line-list');
		this.renderer = new FleetLineRenderer(options);
		this.list = this._register(instantiationService.createInstance(WorkbenchList<T>, options.id, host, {
			getHeight: () => FLEET_LINE_HEIGHT,
			getTemplateId: () => TEMPLATE_ID,
		}, [this.renderer], {
			identityProvider: { getId: (element: T) => options.getId(element) },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => options.ariaLabel,
				getAriaLabel: (element: T) => options.getAriaLabel(element),
			},
		}));
		this._register(this.list.onDidOpen(e => e.element !== undefined && options.open(e.element)));
	}

	get length(): number {
		return this.list.length;
	}

	/** `signature` is everything the rows show besides their running clocks. */
	setRows(rows: readonly T[], signature: unknown): void {
		const shown = JSON.stringify(signature);
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		const focused = this.list.getFocusedElements()[0];
		const focusedId = focused !== undefined ? this.options.getId(focused) : undefined;
		this.host.style.height = `${rows.length * FLEET_LINE_HEIGHT}px`;
		this.list.layout(rows.length * FLEET_LINE_HEIGHT, this.host.clientWidth || undefined);
		this.list.splice(0, this.list.length, rows);
		const index = focusedId !== undefined ? rows.findIndex(row => this.options.getId(row) === focusedId) : -1;
		if (index >= 0) {
			this.list.setFocus([index]);
		}
	}

	/** Marks the row the details panel shows. */
	select(id: string | undefined): void {
		const index = id === undefined ? -1 : this.indexOf(id);
		const next = index >= 0 ? [index] : [];
		if (this.list.getSelection().join() !== next.join()) {
			this.list.setSelection(next);
		}
	}

	/** Focuses the list, on this row when it is still there. */
	focus(id?: string): void {
		const index = id === undefined ? -1 : this.indexOf(id);
		if (index >= 0) {
			this.list.setFocus([index]);
		}
		this.list.domFocus();
	}

	private indexOf(id: string): number {
		for (let i = 0; i < this.list.length; i++) {
			if (this.options.getId(this.list.element(i)) === id) {
				return i;
			}
		}
		return -1;
	}

	layout(): void {
		this.list.layout(this.list.length * FLEET_LINE_HEIGHT, this.host.clientWidth || undefined);
	}

	tick(now: number): void {
		this.renderer.tick(now);
	}
}

export interface IFleetGroup {
	readonly element: HTMLElement;
	/** Where the group's list goes. */
	readonly host: HTMLElement;
	/** Buttons on the header's right. */
	readonly actions: HTMLElement;
	setCount(text: string): void;
	setShown(shown: boolean): void;
	/** A group shown on its own stays open: folding it would leave an empty page. */
	setFoldable(foldable: boolean): void;
}

/** A group of rows across the page: a 32px header that folds it, then its list. */
export function createFleetGroup(parent: HTMLElement, store: DisposableStore, options: { readonly title: string; readonly folded?: boolean; readonly onFold: (folded: boolean) => void }): IFleetGroup {
	const element = append(parent, $('section.volt-fleet-group'));
	element.setAttribute('aria-label', options.title);
	const head = append(element, $('.volt-fleet-group-head'));
	const toggle = append(head, $('button.volt-fleet-group-toggle')) as HTMLButtonElement;
	toggle.type = 'button';
	const chevron = append(toggle, $('span.volt-fleet-group-chevron'));
	append(toggle, $('span.name')).textContent = options.title;
	const count = append(toggle, $('span.count'));
	const actions = append(head, $('.volt-fleet-group-actions'));
	const host = append(element, $('.volt-fleet-group-rows'));
	let folded = !!options.folded;
	let foldable = true;
	const paint = () => {
		const closed = folded && foldable;
		element.classList.toggle('folded', closed);
		toggle.disabled = !foldable;
		toggle.setAttribute('aria-expanded', String(!closed));
		chevron.style.display = foldable ? '' : 'none';
		clearNode(chevron);
		chevron.appendChild(renderIcon(closed ? Codicon.chevronRight : Codicon.chevronDown));
	};
	paint();
	store.add(addDisposableListener(toggle, EventType.CLICK, () => {
		folded = !folded;
		paint();
		options.onFold(folded);
	}));
	return {
		element,
		host,
		actions,
		setCount: text => { count.textContent = text; },
		setShown: shown => { element.style.display = shown ? '' : 'none'; },
		setFoldable: next => {
			if (next !== foldable) {
				foldable = next;
				paint();
			}
		},
	};
}

/** A button of the bar or a group's header: its icon stays when a narrow page hides its label. */
export function createFleetToolButton(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, label: string, tip: string | undefined, run: (anchor: HTMLElement) => void): HTMLElement {
	const button = store.add(createVoltButton(parent, 'secondary', { supportIcons: true, ariaLabel: label }));
	button.label = `$(${icon.id}) ${label}`;
	button.element.classList.add('volt-fleet-button', 'volt-fleet-tool');
	setAgentTooltip(button.element, tip);
	store.add(button.onDidClick(() => run(button.element)));
	return button.element;
}

/** A search field a tab reads and drives: setting `value` runs its change handler. */
export interface IFleetSearch {
	value: string;
	readonly inputElement: HTMLInputElement;
	focus(): void;
	select(): void;
}

/** The bar's compact search. Escape clears it. */
export function createFleetSearch(parent: HTMLElement, store: DisposableStore, contextViewService: IContextViewService, options: { readonly placeholder: string; readonly ariaLabel: string; readonly onChange: (query: string) => void }): IFleetSearch {
	// The agent sidebar's Search, as on the Issues tab: its own glyph and a borderless field, the text centred.
	const host = append(parent, $('.volt-fleet-search.volt-fleet-issues-search'));
	append(host, $('span.lead')).appendChild(createHomeSearchIcon());
	const box = store.add(new InputBox(host, contextViewService, {
		placeholder: options.placeholder,
		ariaLabel: options.ariaLabel,
		// The placeholder says it already: no hover repeating it.
		tooltip: '',
		inputBoxStyles: defaultInputBoxStyles,
	}));
	store.add(box.onDidChange(value => options.onChange(value.trim())));
	store.add(addDisposableListener(box.inputElement, EventType.KEY_DOWN, e => {
		if (e.key === 'Escape' && box.value) {
			EventHelper.stop(e, true);
			box.value = '';
		}
	}));
	return {
		get value() { return box.value; },
		set value(value: string) { box.value = value; },
		inputElement: box.inputElement,
		focus: () => {
			box.focus();
			box.select();
		},
		select: () => box.select(),
	};
}

export interface IFleetPanelAction {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly disabled?: boolean;
	readonly tip?: string;
	run(): void;
}

/** A details panel's actions on one row: the first `visible` as buttons, the rest under a More menu. */
export function appendFleetActions(parent: HTMLElement, store: DisposableStore, contextViewService: IContextViewService, actions: readonly IFleetPanelAction[], visible = 2): void {
	clearNode(parent);
	// A menu of one is a detour: show the last action itself.
	const direct = actions.length === visible + 1 ? actions.length : visible;
	for (const action of actions.slice(0, direct)) {
		const button = store.add(createVoltButton(parent, 'secondary', { supportIcons: true }));
		button.label = `$(${action.icon.id}) ${action.label}`;
		button.enabled = !action.disabled;
		button.element.classList.add('volt-fleet-button');
		setAgentTooltip(button.element, action.tip);
		store.add(button.onDidClick(() => action.run()));
	}
	const rest = actions.slice(direct);
	if (rest.length) {
		const label = localize('voltFleet.moreActions', "More Actions");
		const more = append(parent, $('button.volt-customize-icon-button.volt-fleet-more')) as HTMLButtonElement;
		more.type = 'button';
		more.setAttribute('aria-label', label);
		more.setAttribute('aria-haspopup', 'menu');
		more.appendChild(renderIcon(Codicon.ellipsis));
		setAgentTooltip(more, label);
		store.add(addDisposableListener(more, EventType.CLICK, () => showVoltMenu<IFleetPanelAction>(contextViewService, {
			anchor: more,
			ariaLabel: label,
			sections: [{ id: 'actions', items: rest.map(action => ({ id: action.id, label: action.label, icon: action.icon, disabled: action.disabled, tooltip: action.tip, data: action })) }],
			onPick: item => item.data?.run(),
		})));
	}
}
