/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ICloudInstanceType, ICloudMachine, ICloudMachineChat } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { formatHourly, formatHours, formatRemaining, formatRunDuration, formatUsd, isEndedMachine, isMachineStarting, isMachineUsable, machineLabel, machineRunCost, machineRunEnd, machineRunStart, machineStateLabel, machineTotals } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IAgentCloudMachinesService, instanceSections, MachinePick } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';

/** Fleet's row height (.volt-fleet-row). */
const ROW_HEIGHT = 50;
/** A chat in the details panel. */
const CHAT_ROW_HEIGHT = 36;
/** Time left and cost so far move on while the tab is open. */
const CLOCK_MS = 30_000;

/** What the Machines tab needs from the Fleet page. */
export interface IFleetMachinesHost {
	/** Whether the chat still exists here, so the chat a machine was launched from is only listed when it opens. */
	hasChat(chatId: string): boolean;
	openChat(chatId: string): void;
}

interface IMachineAction {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly tooltip?: string;
	run(): void;
}

/** One row of any of the tab's lists, with everything it shows already worked out. */
interface IMachineRow {
	readonly kind: 'machine';
	readonly id: string;
	/** `aws` draws the AWS mark; anything else is a codicon. */
	readonly icon: 'aws' | ThemeIcon;
	readonly name: string;
	readonly badge?: string;
	readonly badgeTip?: string;
	readonly tone?: 'active' | 'error';
	readonly description: string;
	/** Quiet readouts on the right, e.g. duration and cost. */
	readonly meta: readonly { readonly text: string; readonly tip?: string }[];
	readonly actions: readonly IMachineAction[];
	/** `anchor` is the row's element, for a menu that drops from it. */
	open?(anchor: HTMLElement): void;
}

/** A chat that ran on the machine shown in the details panel. */
interface IChatRow {
	readonly id: string;
	readonly title: string;
	/** "On this Mac" when the chat was brought home. */
	readonly note?: string;
	readonly when?: string;
	readonly whenTip?: string;
	open(): void;
}

type IRow = IMachineRow;

interface IMachineTemplate {
	readonly tile: HTMLElement;
	readonly name: HTMLElement;
	readonly badge: HTMLElement;
	readonly description: HTMLElement;
	readonly meta: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

class MachineDelegate implements IListVirtualDelegate<IRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return MachineRenderer.TEMPLATE_ID;
	}
}

class ChatDelegate implements IListVirtualDelegate<IChatRow> {
	getHeight(): number {
		return CHAT_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return ChatRenderer.TEMPLATE_ID;
	}
}

function rowAriaLabel(row: IRow): string {
	return [row.name, row.badge, row.description, ...row.meta.map(item => item.text)].filter(Boolean).join(', ');
}

interface IChatTemplate {
	readonly row: HTMLElement;
	readonly title: HTMLElement;
	readonly note: HTMLElement;
	readonly when: HTMLElement;
}

class ChatRenderer implements IListRenderer<IChatRow, IChatTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetMachineChatRow';
	readonly templateId = ChatRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IChatTemplate {
		const row = append(container, $('.volt-fleet-machine-chat'));
		append(row, $('span.volt-fleet-machine-chat-icon')).appendChild(renderIcon(Codicon.comment));
		const title = append(row, $('span.title'));
		const note = append(row, $('span.volt-fleet-machine-chat-note'));
		const when = append(row, $('span.volt-fleet-when'));
		return { row, title, note, when };
	}

	renderElement(row: IChatRow, _index: number, t: IChatTemplate): void {
		t.title.textContent = row.title;
		t.note.textContent = row.note ?? '';
		t.note.style.display = row.note ? '' : 'none';
		t.when.textContent = row.when ?? '';
		t.when.style.display = row.when ? '' : 'none';
		setAgentTooltip(t.when, row.whenTip);
	}

	disposeTemplate(): void { }
}

class MachineRenderer implements IListRenderer<IMachineRow, IMachineTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetMachineRow';
	readonly templateId = MachineRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IMachineTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row.volt-fleet-machine-row'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const name = append(line, $('span.name'));
		const badge = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing'));
		const meta = append(trailing, $('span.volt-fleet-machine-meta'));
		const actions = append(trailing, $('.volt-fleet-actions'));
		return { tile, name, badge, description, meta, actions, store: new DisposableStore() };
	}

	renderElement(row: IMachineRow, _index: number, t: IMachineTemplate): void {
		t.store.clear();
		clearNode(t.tile);
		t.tile.className = `volt-customize-tile${row.tone ? ` volt-fleet-machine-${row.tone}` : ''}`;
		t.tile.appendChild(row.icon === 'aws' ? createAwsIcon(16) : renderIcon(row.icon));
		t.name.textContent = row.name;
		t.badge.textContent = row.badge ?? '';
		t.badge.style.display = row.badge ? '' : 'none';
		setAgentTooltip(t.badge, row.badgeTip);
		t.description.textContent = row.description;

		clearNode(t.meta);
		for (const item of row.meta) {
			const el = append(t.meta, $('span.volt-fleet-when'));
			el.textContent = item.text;
			setAgentTooltip(el, item.tip);
		}
		t.meta.style.display = row.meta.length ? '' : 'none';

		clearNode(t.actions);
		for (const action of row.actions) {
			const control = t.store.add(createVoltButton(t.actions, 'outline', { supportIcons: true }));
			control.label = `$(${action.icon.id}) ${action.label}`;
			control.element.classList.add('volt-fleet-button');
			setAgentTooltip(control.element, action.tooltip);
			// The list opens a row on its own click; a button in it must not.
			t.store.add(addDisposableListener(control.element, EventType.MOUSE_DOWN, e => e.stopPropagation()));
			t.store.add(addDisposableListener(control.element, EventType.DBLCLICK, e => EventHelper.stop(e, true)));
			t.store.add(addDisposableListener(control.element, EventType.KEY_DOWN, e => e.stopPropagation()));
			t.store.add(control.onDidClick(e => {
				if (e) {
					EventHelper.stop(e, true);
				}
				action.run();
			}));
		}
		t.actions.style.display = row.actions.length ? '' : 'none';
	}

	disposeElement(_row: IMachineRow, _index: number, t: IMachineTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: IMachineTemplate): void {
		t.store.dispose();
	}
}

interface IStatCell {
	readonly el: HTMLElement;
	readonly label: string;
	readonly value: HTMLElement;
	readonly sub: HTMLElement;
}

interface IGroup {
	readonly title: HTMLElement;
	readonly count: HTMLElement;
	readonly empty: HTMLElement;
	readonly card: HTMLElement;
	readonly host: HTMLElement;
	readonly list: WorkbenchList<IRow>;
	/** A button on the title's line, e.g. Remove All. */
	action?: HTMLElement;
	rows: readonly IRow[];
	height: number;
	shown: string | undefined;
}

/** The details panel's parts, built once and refilled when what they show changes. */
interface IDetail {
	readonly el: HTMLElement;
	readonly mark: HTMLElement;
	readonly name: HTMLElement;
	readonly state: HTMLElement;
	readonly stateText: HTMLElement;
	readonly facts: HTMLElement;
	readonly chatCount: HTMLElement;
	readonly chatsEmpty: HTMLElement;
	readonly chatsHost: HTMLElement;
	readonly chats: WorkbenchList<IChatRow>;
	readonly actions: HTMLElement;
	readonly actionStore: DisposableStore;
	shown: string | undefined;
}

interface IFact {
	readonly label: string;
	readonly value: string;
	/** An id or a host name: monospace, and selectable to copy. */
	readonly mono?: boolean;
}

type StatKey = 'running' | 'spent' | 'hours' | 'month' | 'machines';

/**
 * Fleet's Machines tab: the machines Volt launched and what they cost. Across the top the numbers
 * (running now, spent in all, machine hours, spent this month, machines used); then what runs now
 * (open a window on it, remove it, remove them all), every run that ended (when, how long, what it
 * cost; launch the same size again), the user's own computers and the rows that add a machine. A cloud
 * machine's row opens a details panel on the right: its facts, the chats that ran on it and its
 * actions. Costs are hours times the hourly price the machine was launched at: an estimate, not
 * AWS's bill.
 */
export class AgentFleetMachines extends Disposable {

	private readonly stats = new Map<StatKey, IStatCell>();
	private readonly running: IGroup;
	private readonly history: IGroup;
	private readonly computers: IGroup;
	private visible = false;
	/** Machines with a launch or a removal under way from this page. */
	private readonly busy = new Set<string>();
	/** The machine in the details panel. */
	private selected: string | undefined;
	private readonly detail: IDetail;
	/** The page's root: carries the class that makes room for the panel. */
	private readonly rootEl: HTMLElement | null;
	/** Sizes by name, for a machine's vCPU and memory and a new machine's price; asked for once. */
	private types: ReadonlyMap<string, ICloudInstanceType> | undefined;
	private typesAsked = false;
	private removingAll = false;

	private readonly _onDidPaint = this._register(new Emitter<void>());
	/** Its height may have changed: the page measures its scroll area again. */
	readonly onDidPaint: Event<void> = this._onDidPaint.event;

	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint();
		this.clock.schedule();
	}, CLOCK_MS));

	constructor(
		parent: HTMLElement,
		private readonly host: IFleetMachinesHost,
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.rootEl = parent.closest<HTMLElement>('.volt-fleet-page');

		const statsEl = append(parent, $('.volt-fleet-stats.volt-fleet-machines-stats'));
		statsEl.setAttribute('role', 'group');
		statsEl.setAttribute('aria-label', localize('voltFleet.machines.overview', "Machines overview"));
		const grid = append(statsEl, $('.volt-fleet-stats-grid'));
		const stat = (key: StatKey, icon: ThemeIcon, label: string) => {
			const el = append(grid, $('.volt-fleet-stat'));
			const head = append(el, $('span.head'));
			const value = append(head, $('span.value'));
			append(head, $('span.icon')).appendChild(renderIcon(icon));
			const copy = append(el, $('span.copy'));
			append(copy, $('span.label')).textContent = label;
			const sub = append(copy, $('span.sub'));
			this.stats.set(key, { el, label, value, sub });
		};
		stat('running', Codicon.pulse, localize('voltFleet.machines.stat.running', "Running"));
		stat('spent', Codicon.creditCard, localize('voltFleet.machines.stat.spent', "Spent"));
		stat('hours', Codicon.watch, localize('voltFleet.machines.stat.hours', "Hours"));
		stat('month', Codicon.calendar, localize('voltFleet.machines.stat.month', "This Month"));
		stat('machines', Codicon.vm, localize('voltFleet.machines.stat.machines', "Machines"));

		this.running = this.group(parent, localize('voltFleet.machines.running', "Running"), localize('voltFleet.machines.runningEmpty', "No machine is running."), {
			icon: Codicon.trash,
			label: localize('voltFleet.machines.removeAll', "Remove All"),
			tooltip: localize('voltFleet.machines.removeAllTip', "Remove every machine that is running or stopped"),
			run: () => void this.removeAll(),
		});
		this.history = this.group(parent, localize('voltFleet.machines.history', "History"), localize('voltFleet.machines.historyEmpty', "Machines you launch show here with what they cost."));
		this.computers = this.group(parent, localize('voltFleet.machines.add', "Add a Machine"), '');
		// Beside the scrolling column, under the header: the page's own box, not the column's.
		this.detail = this.createDetail(parent.closest<HTMLElement>('.volt-customize') ?? parent);

		this._register(this.machines.onDidChange(() => {
			if (this.visible) {
				this.paint();
			}
		}));
	}

	private group(parent: HTMLElement, title: string, emptyText: string, action?: IMachineAction): IGroup {
		const el = append(parent, $('.volt-customize-section.volt-fleet-machines-section'));
		const head = append(el, $('.volt-customize-section-header'));
		const heading = append(head, $('h3.volt-customize-section-title'));
		const titleEl = append(heading, $('span'));
		titleEl.textContent = title;
		const count = append(heading, $('span.count'));
		let actionEl: HTMLElement | undefined;
		if (action) {
			const control = this._register(createVoltButton(head, 'outline', { supportIcons: true }));
			control.label = `$(${action.icon.id}) ${action.label}`;
			control.element.classList.add('volt-fleet-button', 'volt-fleet-machines-header-button');
			setAgentTooltip(control.element, action.tooltip);
			this._register(control.onDidClick(() => action.run()));
			actionEl = control.element;
			actionEl.style.display = 'none';
		}
		const empty = append(el, $('.volt-customize-message.volt-fleet-empty'));
		empty.textContent = emptyText;
		const card = append(el, $('.volt-customize-card'));
		const host = append(card, $('.volt-fleet-list'));
		const list = this._register(this.instantiationService.createInstance(WorkbenchList<IRow>, 'voltFleetMachines', host, new MachineDelegate(), [new MachineRenderer()], {
			identityProvider: { getId: (row: IRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => titleEl.textContent ?? title,
				getAriaLabel: (row: IRow) => rowAriaLabel(row),
			},
		}));
		this._register(list.onDidOpen(e => {
			const index = e.element ? list.indexOf(e.element) : -1;
			const rowEl = index < 0 ? null : host.querySelector<HTMLElement>(`.monaco-list-row[data-index="${index}"]`);
			e.element?.open?.(rowEl ?? host);
			// A click selects the row it lands on; only the machine in the panel stays selected.
			this.syncSelection();
		}));
		this._register(addDisposableListener(host, EventType.KEY_DOWN, e => this.onEscape(e)));
		return { title: titleEl, count, empty, card, host, list, action: actionEl, rows: [], height: 0, shown: undefined };
	}

	private createDetail(parent: HTMLElement): IDetail {
		const el = append(parent, $('.volt-fleet-machines-detail'));
		el.setAttribute('role', 'complementary');
		el.setAttribute('aria-label', localize('voltFleet.machines.details', "Machine details"));
		const body = append(el, $('.volt-fleet-machines-detail-body'));
		const head = append(body, $('.head'));
		const mark = append(head, $('span.mark'));
		const name = append(head, $('span.name'));
		const state = append(head, $('span.state'));
		append(state, $('span.dot'));
		const stateText = append(state, $('span'));
		append(head, $('span.spacer'));
		const close = append(head, $('button.volt-customize-icon-button.close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltFleet.machines.closeDetails', "Close Details"));
		close.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(close, EventType.CLICK, () => this.select(undefined, true)));

		const facts = append(body, $('.facts'));
		const chatsTitle = append(body, $('h4.section'));
		append(chatsTitle, $('span')).textContent = localize('voltFleet.machines.chats', "Chats");
		const chatCount = append(chatsTitle, $('span.count'));
		const chatsEmpty = append(body, $('p.none'));
		chatsEmpty.textContent = localize('voltFleet.machines.noChats', "No chats recorded");
		const chatsHost = append(body, $('.volt-fleet-machines-detail-chats'));
		const chats = this._register(this.instantiationService.createInstance(WorkbenchList<IChatRow>, 'voltFleetMachineChats', chatsHost, new ChatDelegate(), [new ChatRenderer()], {
			identityProvider: { getId: (row: IChatRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.machines.chatsAria', "Chats on this machine"),
				getAriaLabel: (row: IChatRow) => [row.title, row.note, row.when].filter(Boolean).join(', '),
			},
		}));
		this._register(chats.onDidOpen(e => e.element?.open()));

		const actions = append(el, $('.volt-fleet-machines-detail-actions'));
		this._register(addDisposableListener(el, EventType.KEY_DOWN, e => this.onEscape(e)));
		return { el, mark, name, state, stateText, facts, chatCount, chatsEmpty, chatsHost, chats, actions, actionStore: this._register(new DisposableStore()), shown: undefined };
	}

	private onEscape(e: KeyboardEvent): void {
		if (e.key === 'Escape' && this.selected) {
			EventHelper.stop(e, true);
			this.select(undefined, true);
		}
	}

	/** Shows a machine in the details panel, or closes the panel. `refocus`: the row it was opened from takes the focus back. */
	private select(id: string | undefined, refocus = false): void {
		const before = this.selected;
		this.selected = id;
		if (id && !this.typesAsked) {
			void this.loadTypes();
		}
		this.paint();
		if (!id && refocus && before) {
			for (const group of [this.running, this.history]) {
				const index = group.rows.findIndex(row => row.id === before);
				if (index >= 0) {
					group.list.setFocus([index]);
					group.list.domFocus();
				}
			}
		}
	}

	/** The lists' own selection marks the machine in the panel, and nothing else. */
	private syncSelection(): void {
		for (const group of [this.running, this.history, this.computers]) {
			const index = this.selected && group !== this.computers ? group.rows.findIndex(row => row.id === this.selected) : -1;
			const current = group.list.getSelection();
			if (index < 0 ? current.length : current.length !== 1 || current[0] !== index) {
				group.list.setSelection(index < 0 ? [] : [index]);
			}
		}
	}

	private async loadTypes(): Promise<ReadonlyMap<string, ICloudInstanceType> | undefined> {
		this.typesAsked = true;
		try {
			const types = await this.machines.instanceTypes();
			if (types.length) {
				this.types = new Map(types.map(type => [type.type, type]));
			} else {
				this.typesAsked = false;
			}
		} catch {
			// Asked again the next time a size or a price is needed.
			this.typesAsked = false;
		}
		if (this.visible && this.selected) {
			this.paintDetail(Date.now());
		}
		return this.types;
	}

	/** Shown or hidden with its tab; asks the main process for the machines again when shown. */
	setVisible(visible: boolean): void {
		if (this.visible === visible) {
			return;
		}
		this.visible = visible;
		if (visible) {
			this.clock.schedule();
			this.paint();
			void this.refresh();
		} else {
			this.clock.cancel();
			// The panel sits outside the tab's column: it leaves with the tab and comes back with it.
			this.showDetail(false);
		}
	}

	/** Reads the machines again; the service's change event repaints. */
	async refresh(): Promise<void> {
		try {
			await this.machines.refresh();
		} catch {
			// The last known machines stay on the page.
		}
		if (this.visible) {
			this.paint();
		}
	}

	layout(): void {
		for (const group of [this.running, this.history, this.computers]) {
			group.list.layout(group.height, group.host.clientWidth || undefined);
		}
		this.detail.chats.layout(this.detail.chats.length * CHAT_ROW_HEIGHT, this.detail.chatsHost.clientWidth || undefined);
	}

	focus(): boolean {
		for (const group of [this.running, this.history, this.computers]) {
			if (group.list.length) {
				group.list.domFocus();
				return true;
			}
		}
		return false;
	}

	paint(): void {
		const now = Date.now();
		const all = this.machines.machines();
		const cloud = all.filter(machine => machine.provider !== 'device');
		const devices = all.filter(machine => machine.provider === 'device' && !isEndedMachine(machine.state));
		const live = cloud.filter(machine => !isEndedMachine(machine.state));
		const ended = cloud.filter(machine => isEndedMachine(machine.state))
			.sort((a, b) => machineRunEnd(b, now) - machineRunEnd(a, now));

		this.paintStats(cloud, live, now);
		if (this.running.action) {
			this.running.action.style.display = live.length && !this.removingAll ? '' : 'none';
		}
		this.setGroup(this.running, live.map(machine => this.runningRow(machine, now)));
		this.setGroup(this.history, ended.map(machine => this.historyRow(machine, now)));
		this.computers.title.textContent = devices.length
			? localize('voltFleet.machines.computers', "Connected Computers")
			: localize('voltFleet.machines.add', "Add a Machine");
		this.setGroup(this.computers, [...devices.map(machine => this.computerRow(machine)), this.newAwsRow(), this.connectRow()], devices.length);
		this.paintDetail(now);
		this.syncSelection();
		this._onDidPaint.fire();
	}

	/** Shows or hides the panel and gives the column the room that is left. */
	private showDetail(show: boolean): void {
		if (this.detail.el.classList.contains('shown') === show) {
			return;
		}
		this.detail.el.classList.toggle('shown', show);
		this.rootEl?.classList.toggle('volt-fleet-machines-detail-open', show);
		// The column just changed width: the lists measure again.
		this.layout();
	}

	private paintDetail(now: number): void {
		const d = this.detail;
		const machine = this.selected ? this.machines.machine(this.selected) : undefined;
		if (!machine || machine.provider === 'device') {
			// Closed, or the machine is gone from the record.
			this.selected = undefined;
			d.shown = undefined;
			this.showDetail(false);
			return;
		}
		const ended = isEndedMachine(machine.state);
		const usable = isMachineUsable(machine.state);
		const tone = machine.state === 'failed' ? 'error' : !ended && (usable || isMachineStarting(machine.state)) ? 'active' : '';
		const facts = this.facts(machine, ended, now);
		const chats = this.chatRows(machine);
		const busy = this.busy.has(machine.id);
		const type = machine.provider === 'aws' ? machine.instanceType : undefined;
		const actions: (IMachineAction & { readonly primary?: boolean })[] = [];
		if (ended) {
			if (type && !busy) {
				actions.push({ icon: Codicon.debugRerun, label: localize('voltFleet.machines.launchAgain', "Launch Again"), primary: true, run: () => void this.launchAgain(machine, type) });
			}
		} else {
			if (usable) {
				actions.push({ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), primary: true, run: () => void this.open(machine) });
			}
			if (machine.state !== 'terminating' && !busy) {
				actions.push({ icon: Codicon.trash, label: localize('voltFleet.machines.removeEllipsis', "Remove…"), run: () => void this.remove(machine) });
			}
		}

		const shown = JSON.stringify([machine.id, machineLabel(machine), machine.state, tone, facts, chats.map(chat => [chat.id, chat.title, chat.note, chat.when]), actions.map(action => action.label)]);
		if (shown !== d.shown) {
			d.shown = shown;
			clearNode(d.mark);
			d.mark.appendChild(createAwsIcon(16));
			d.name.textContent = machineLabel(machine);
			d.state.className = `state${tone ? ` ${tone}` : ''}`;
			d.stateText.textContent = machineStateLabel(machine.state);

			clearNode(d.facts);
			for (const fact of facts) {
				append(d.facts, $('span.label')).textContent = fact.label;
				append(d.facts, $(`span.value${fact.mono ? '.mono' : ''}`)).textContent = fact.value;
			}

			d.chatCount.textContent = chats.length ? String(chats.length) : '';
			d.chatsEmpty.style.display = chats.length ? 'none' : '';
			d.chatsHost.style.display = chats.length ? '' : 'none';
			const height = chats.length * CHAT_ROW_HEIGHT;
			d.chatsHost.style.height = `${height}px`;
			d.chats.layout(height, d.chatsHost.clientWidth || undefined);
			d.chats.splice(0, d.chats.length, chats);

			d.actionStore.clear();
			clearNode(d.actions);
			for (const action of actions) {
				const control = d.actionStore.add(createVoltButton(d.actions, action.primary ? 'primary' : 'outline', { supportIcons: true }));
				control.label = `$(${action.icon.id}) ${action.label}`;
				control.element.classList.add('volt-fleet-button');
				d.actionStore.add(control.onDidClick(() => action.run()));
			}
			d.actions.style.display = actions.length ? '' : 'none';
		}
		const wasShown = d.el.classList.contains('shown');
		this.showDetail(true);
		if (!wasShown) {
			// Its host had no width while hidden.
			d.chats.layout(d.chats.length * CHAT_ROW_HEIGHT, d.chatsHost.clientWidth || undefined);
		}
	}

	private facts(machine: ICloudMachine, ended: boolean, now: number): IFact[] {
		const facts: IFact[] = [{ label: localize('voltFleet.machines.fact.state', "State"), value: machineStateLabel(machine.state) }];
		const add = (label: string, value: string | undefined, mono?: boolean) => {
			if (value) {
				facts.push({ label, value, mono });
			}
		};
		add(localize('voltFleet.machines.fact.error', "Error"), machine.error);
		add(localize('voltFleet.machines.fact.region', "Region"), machine.region);
		const size = machine.instanceType ? this.types?.get(machine.instanceType) : undefined;
		add(localize('voltFleet.machines.fact.size', "Size"), size ? localize('voltFleet.machines.fact.sizeValue', "{0} vCPU · {1} GiB", size.vcpus, size.memoryGiB) : undefined);
		add(localize('voltFleet.machines.fact.price', "Price"), formatHourly(machine.pricePerHour));
		const start = machineRunStart(machine);
		add(localize('voltFleet.machines.fact.launched', "Launched"), new Date(start).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
		const duration = formatRunDuration(machineRunEnd(machine, now) - start);
		if (ended) {
			add(localize('voltFleet.machines.fact.ranFor', "Ran for"), duration);
		} else {
			add(localize('voltFleet.machines.fact.runningFor', "Running for"), duration);
			add(localize('voltFleet.machines.fact.timeLeft', "Time left"), machine.expiresAt ? formatRemaining(machine.expiresAt - now) : undefined);
		}
		const cost = machineRunCost(machine, now);
		add(localize('voltFleet.machines.fact.cost', "Estimated cost"), cost.usd === undefined ? undefined : formatUsd(cost.usd));
		add(localize('voltFleet.machines.fact.instance', "Instance ID"), machine.instanceId, true);
		add(localize('voltFleet.machines.fact.host', "Host name"), machine.tailnetHost, true);
		return facts;
	}

	private paintStats(cloud: readonly ICloudMachine[], live: readonly ICloudMachine[], now: number): void {
		const today = new Date(now);
		const totals = machineTotals(cloud, now, new Date(today.getFullYear(), today.getMonth(), 1).getTime());
		const set = (key: StatKey, value: string, sub: string, zero: boolean, tone?: 'active') => {
			const cell = this.stats.get(key);
			if (!cell) {
				return;
			}
			cell.value.textContent = value;
			cell.sub.textContent = sub;
			cell.el.className = `volt-fleet-stat${tone ? ` ${tone}` : ''}${zero ? ' zero' : ''}`;
			cell.el.setAttribute('aria-label', `${cell.label}: ${value}, ${sub}`);
		};
		const rate = live.reduce((sum, machine) => sum + (machine.pricePerHour ?? 0), 0);
		set('running', String(totals.running), totals.running ? (formatHourly(rate) ?? localize('voltFleet.machines.stat.now', "now")) : localize('voltFleet.machines.stat.none', "none"), !totals.running, totals.running ? 'active' : undefined);
		set('spent', formatUsd(totals.usd), localize('voltFleet.machines.stat.estimated', "estimated"), totals.usd <= 0);
		set('hours', formatHours(totals.hours), localize('voltFleet.machines.stat.machineHours', "machine hours"), totals.hours <= 0);
		set('month', formatUsd(totals.monthUsd), today.toLocaleDateString(undefined, { month: 'long' }), totals.monthUsd <= 0);
		set('machines', String(totals.count), localize('voltFleet.machines.stat.used', "used"), !totals.count);
		const estimate = totals.unpriced
			? localize('voltFleet.machines.estimateTipUnpriced', "Hours × hourly price. An estimate, not your AWS bill. {0} without a price are left out.", totals.unpriced)
			: localize('voltFleet.machines.estimateTip', "Hours × hourly price. An estimate, not your AWS bill.");
		for (const key of ['spent', 'month'] as const) {
			const cell = this.stats.get(key);
			if (cell) {
				setAgentTooltip(cell.el, estimate);
			}
		}
	}

	private costText(machine: ICloudMachine, now: number): { readonly text: string; readonly tip: string } | undefined {
		const cost = machineRunCost(machine, now);
		return cost.usd === undefined ? undefined : {
			text: formatUsd(cost.usd),
			tip: localize('voltFleet.machines.costTip', "{0} × {1}, estimated", formatRunDuration(cost.hours * 3_600_000), formatHourly(machine.pricePerHour) ?? ''),
		};
	}

	private runningRow(machine: ICloudMachine, now: number): IMachineRow {
		const starting = isMachineStarting(machine.state);
		const usable = isMachineUsable(machine.state);
		const left = machine.expiresAt ? localize('voltFleet.machines.left', "{0} left", formatRemaining(machine.expiresAt - now)) : undefined;
		const cost = this.costText(machine, now);
		const actions: IMachineAction[] = [];
		if (usable) {
			actions.push({ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), run: () => void this.open(machine) });
		}
		if (machine.state !== 'terminating' && !this.busy.has(machine.id)) {
			actions.push({ icon: Codicon.trash, label: localize('voltFleet.machines.remove', "Remove"), run: () => void this.remove(machine) });
		}
		return {
			kind: 'machine',
			id: machine.id,
			icon: 'aws',
			name: machineLabel(machine),
			badge: machineStateLabel(machine.state),
			tone: starting || usable ? 'active' : undefined,
			description: [left, formatHourly(machine.pricePerHour), machine.region].filter(Boolean).join(' · '),
			meta: [...this.chatCount(machine), ...(cost ? [cost] : [])],
			actions,
			open: () => this.select(machine.id),
		};
	}

	private historyRow(machine: ICloudMachine, now: number): IMachineRow {
		const start = machineRunStart(machine);
		const duration = formatRunDuration(machineRunEnd(machine, now) - start);
		const cost = this.costText(machine, now);
		const type = machine.instanceType;
		const actions: IMachineAction[] = [];
		if (type && machine.provider === 'aws' && !this.busy.has(machine.id)) {
			actions.push({
				icon: Codicon.debugRerun,
				label: localize('voltFleet.machines.launchAgain', "Launch Again"),
				tooltip: localize('voltFleet.machines.launchAgainTip', "Launch a new {0}", type),
				run: () => void this.launchAgain(machine, type),
			});
		}
		const when = new Date(start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
		return {
			kind: 'machine',
			id: machine.id,
			icon: 'aws',
			name: machineLabel(machine),
			badge: machine.state === 'terminated' ? undefined : machineStateLabel(machine.state),
			badgeTip: machine.error,
			tone: machine.state === 'failed' ? 'error' : undefined,
			description: [when, machine.region].filter(Boolean).join(' · '),
			meta: [...this.chatCount(machine), { text: duration, tip: localize('voltFleet.machines.durationTip', "Ran for {0}", duration) }, ...(cost ? [cost] : [])],
			actions,
			open: () => this.select(machine.id),
		};
	}

	private chatCount(machine: ICloudMachine): { readonly text: string }[] {
		const count = machine.chats?.length ?? 0;
		if (!count) {
			return [];
		}
		return [{ text: count === 1 ? localize('voltFleet.machines.oneChat', "1 chat") : localize('voltFleet.machines.chatCount', "{0} chats", count) }];
	}

	/** The chats that ran on a machine, for the details panel. */
	private chatRows(machine: ICloudMachine): IChatRow[] {
		const chats: IChatRow[] = (machine.chats ?? []).map(chat => this.chatRow(machine, chat));
		const launchedFrom = machine.chatId;
		if (!chats.length && launchedFrom && this.host.hasChat(launchedFrom)) {
			// Nothing recorded on the machine, but the chat it was launched for is still here.
			chats.push({ id: `${machine.id}/from`, title: localize('voltFleet.machines.launchChat', "Chat it was launched from"), open: () => this.host.openChat(launchedFrom) });
		}
		return chats;
	}

	private chatRow(machine: ICloudMachine, chat: ICloudMachineChat): IChatRow {
		return {
			id: `${machine.id}/chat/${chat.id}`,
			title: chat.title || localize('voltFleet.machines.untitledChat', "Untitled chat"),
			note: chat.broughtHomeAt ? localize('voltFleet.machines.onThisMac', "On this Mac") : undefined,
			when: fromNow(chat.updatedAt, true),
			whenTip: new Date(chat.updatedAt).toLocaleString(),
			open: () => void this.openChat(machine, chat),
		};
	}

	private async openChat(machine: ICloudMachine, chat: ICloudMachineChat): Promise<void> {
		try {
			await this.machines.openMachineChat(machine.id, chat.id);
		} catch (error) {
			this.notifications.error(toErrorMessage(error));
		}
	}

	private computerRow(machine: ICloudMachine): IMachineRow {
		const usable = isMachineUsable(machine.state);
		return {
			kind: 'machine',
			id: machine.id,
			icon: Codicon.deviceDesktop,
			name: machine.name,
			badge: machineStateLabel(machine.state),
			tone: usable ? 'active' : undefined,
			description: localize('voltFleet.machines.yourComputer', "Your computer · no cost"),
			meta: [],
			actions: usable ? [{ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), run: () => void this.open(machine) }] : [],
			open: usable ? () => void this.open(machine) : undefined,
		};
	}

	private newAwsRow(): IMachineRow {
		return {
			kind: 'machine',
			id: 'new-aws',
			icon: 'aws',
			name: localize('voltFleet.machines.newAws', "New AWS Machine…"),
			description: localize('voltFleet.machines.newAwsDetail', "Launch a machine in your AWS account, billed by the hour"),
			meta: [],
			actions: [],
			open: anchor => void this.newAws(anchor),
		};
	}

	/** The Run on menu's size picker, dropped from the row; AWS Setup instead when AWS is not ready. */
	private async newAws(anchor: HTMLElement): Promise<void> {
		const setup = await this.machines.setup().catch(() => undefined);
		if (setup && !setup.ready) {
			await this.machines.openSetup();
			return;
		}
		if (!anchor.isConnected) {
			anchor = this.computers.host;
		}
		showVoltMenu<MachinePick>(this.contextViewService, {
			anchor,
			ariaLabel: localize('voltFleet.machines.pickSize', "New AWS Machine"),
			width: 340,
			maxListHeight: 420,
			search: { placeholder: localize('voltFleet.machines.searchSizes', "Search sizes (t4g.large, 8 GiB, gpu…)") },
			sections: () => instanceSections<MachinePick>(this.machines, '', pick => pick),
			emptyMessage: localize('voltFleet.machines.noSizes', "No sizes. Check your AWS setup."),
			footer: [{ id: 'setup', label: localize('voltFleet.machines.setupLink', "AWS Setup…"), icon: Codicon.settingsGear, data: { kind: 'setup' } }],
			onPick: item => {
				if (item.data.kind === 'launch') {
					void this.launchNew(item.data.instanceType);
				} else if (item.data.kind === 'setup') {
					void this.machines.openSetup();
				}
			},
		});
	}

	private async launchNew(instanceType: string): Promise<void> {
		const types = this.types ?? await this.loadTypes();
		const label = machineLabel({ provider: 'aws', instanceType, name: instanceType });
		const confirmed = await this.confirmLaunch(localize('voltFleet.machines.launchNewConfirm', "Launch {0}?", label), formatHourly(types?.get(instanceType)?.pricePerHour));
		if (confirmed) {
			await this.launch('new-aws', instanceType, label);
		}
	}

	private connectRow(): IMachineRow {
		return {
			kind: 'machine',
			id: 'connect',
			icon: Codicon.plus,
			name: localize('voltFleet.machines.connect', "Connect a Computer…"),
			description: localize('voltFleet.machines.connectDetail', "Run chats on your own Mac, PC or server"),
			meta: [],
			actions: [],
			open: () => void this.machines.openSetup(),
		};
	}

	/** Replaces a group's rows, only when what they show changed: a redraw under the pointer would eat a click. */
	private setGroup(group: IGroup, rows: readonly IRow[], count = rows.length): void {
		group.count.textContent = count ? String(count) : '';
		group.empty.style.display = rows.length || !group.empty.textContent ? 'none' : '';
		group.card.style.display = rows.length ? '' : 'none';
		const shown = JSON.stringify(rows.map(row => [row.id, row.name, row.badge, row.badgeTip, row.tone, row.description, row.meta, row.actions.map(action => action.label), !!row.open]));
		if (shown === group.shown) {
			return;
		}
		group.shown = shown;
		group.rows = rows;
		const focused = group.list.getFocus()[0];
		group.height = rows.length * ROW_HEIGHT;
		group.host.style.height = `${group.height}px`;
		group.list.layout(group.height, group.host.clientWidth || undefined);
		group.list.splice(0, group.list.length, rows);
		if (focused !== undefined && focused < rows.length) {
			group.list.setFocus([focused]);
		}
	}

	private async open(machine: ICloudMachine): Promise<void> {
		try {
			await this.machines.openMachine(machine.id);
		} catch (error) {
			this.notifications.error(toErrorMessage(error));
		}
	}

	/** The service asks first: it names the machine's chats and offers to bring its work here. */
	private async remove(machine: ICloudMachine): Promise<void> {
		await this.during(machine.id, async () => {
			try {
				await this.machines.remove(machine.id);
			} catch (error) {
				this.notifications.error(localize('voltFleet.machines.removeFailed', "Could not remove {0}: {1}", machineLabel(machine), toErrorMessage(error)));
			}
		});
	}

	private async removeAll(): Promise<void> {
		if (this.removingAll) {
			return;
		}
		this.removingAll = true;
		this.paint();
		try {
			await this.machines.removeAll();
		} catch (error) {
			this.notifications.error(localize('voltFleet.machines.removeAllFailed', "Could not remove the machines: {0}", toErrorMessage(error)));
		} finally {
			this.removingAll = false;
			if (this.visible) {
				this.paint();
			}
		}
	}

	/** A new machine of the same size. It costs money, so the price is said first. */
	private async launchAgain(machine: ICloudMachine, instanceType: string): Promise<void> {
		const label = machineLabel(machine);
		if (await this.confirmLaunch(localize('voltFleet.machines.launchConfirm', "Launch {0} again?", label), formatHourly(machine.pricePerHour))) {
			await this.launch(machine.id, instanceType, label);
		}
	}

	private async confirmLaunch(message: string, hourly: string | undefined): Promise<boolean> {
		const { confirmed } = await this.dialogs.confirm({
			message,
			detail: hourly
				? localize('voltFleet.machines.launchDetail', "A new machine starts in your AWS account. It costs about {0} until it is terminated or expires.", hourly)
				: localize('voltFleet.machines.launchDetailNoPrice', "A new machine starts in your AWS account. AWS bills it by the hour until it is terminated or expires."),
			primaryButton: localize('voltFleet.machines.launch', "Launch"),
		});
		return confirmed;
	}

	/** `busyId`: the row whose action started it. */
	private async launch(busyId: string, instanceType: string, label: string): Promise<void> {
		await this.during(busyId, async () => {
			try {
				const launched = await this.machines.launch(instanceType, undefined);
				if (launched) {
					this.notifications.info(localize('voltFleet.machines.launched', "{0} is starting. It shows under Running.", machineLabel(launched)));
				}
			} catch (error) {
				this.notifications.error(localize('voltFleet.machines.launchFailed', "Could not launch {0}: {1}", label, toErrorMessage(error)));
			}
		});
	}

	/** Hides the row's own action while it runs, so a second click cannot start a second machine. */
	private async during(id: string, run: () => Promise<void>): Promise<void> {
		if (this.busy.has(id)) {
			return;
		}
		this.busy.add(id);
		this.paint();
		try {
			await run();
		} finally {
			this.busy.delete(id);
			if (this.visible) {
				this.paint();
			}
		}
	}
}
