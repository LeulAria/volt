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
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { CloudMachineState, ICloudInstanceType, ICloudMachine, ICloudMachineChat } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { connectViaLabel, describeInstanceType, formatHourly, formatHours, formatRemaining, formatRunDuration, formatUsd, isEndedMachine, isMachineStarting, isMachineUsable, machineLabel, machineRunCost, machineRunEnd, machineRunStart, machineStateLabel, machineTotals } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';

/** A machine's row (.volt-fleet-machine-row): a name line and a line of facts. */
const ROW_HEIGHT = 56;
/** A chat in the details panel. */
const CHAT_ROW_HEIGHT = 36;
/** Time left and cost so far move on while the tab is open. */
const CLOCK_MS = 30_000;
/** Profile storage: the status the lists are filtered by, kept between windows and restarts. */
const STATUS_FILTER_STORAGE_KEY = 'volt.fleet.machines.statusFilter';
/** How long a copy button shows its check. */
const COPIED_MS = 1200;

/** What a state pill's dot says: its colour, and whether it turns. */
type MachineTone = 'starting' | 'ready' | 'idle' | 'stopping' | 'failed' | 'ended';

function machineTone(state: CloudMachineState): MachineTone {
	if (state === 'failed') {
		return 'failed';
	}
	if (state === 'terminated' || state === 'stopped') {
		return 'ended';
	}
	if (state === 'terminating' || state === 'stopping') {
		return 'stopping';
	}
	if (isMachineStarting(state)) {
		return 'starting';
	}
	return state === 'idle' ? 'idle' : 'ready';
}

/** The filter above the lists. Active is every machine still running: starting, ready, working, idle, or on its way down. */
type MachineStatusFilter = 'all' | 'active' | 'stopped' | 'terminated' | 'failed';
const STATUS_FILTERS: readonly MachineStatusFilter[] = ['all', 'active', 'stopped', 'terminated', 'failed'];

function machineStatus(state: CloudMachineState): Exclude<MachineStatusFilter, 'all'> {
	return state === 'failed' || state === 'terminated' || state === 'stopped' ? state : 'active';
}

function statusFilterLabel(filter: MachineStatusFilter): string {
	switch (filter) {
		case 'all': return localize('voltFleet.machines.filter.all', "All");
		case 'active': return localize('voltFleet.machines.filter.active', "Active");
		case 'stopped': return localize('voltFleet.machines.filter.stopped', "Stopped");
		case 'terminated': return localize('voltFleet.machines.filter.terminated', "Terminated");
		case 'failed': return localize('voltFleet.machines.filter.failed', "Failed");
	}
}

interface IStatePill {
	readonly el: HTMLElement;
	readonly text: HTMLElement;
}

/** A state with its dot: the same pill in a row and in the details panel. The dot is an element, so it can turn. */
function createStatePill(parent: HTMLElement): IStatePill {
	const el = append(parent, $('span.volt-fleet-machine-pill'));
	append(el, $('span.dot'));
	return { el, text: append(el, $('span.text')) };
}

function setStatePill(pill: IStatePill, state: { readonly label: string; readonly tone: MachineTone; readonly tip?: string } | undefined): void {
	pill.el.className = `volt-fleet-machine-pill${state ? ` ${state.tone}` : ''}`;
	pill.el.style.display = state ? '' : 'none';
	pill.text.textContent = state?.label ?? '';
	setAgentTooltip(pill.el, state?.tip);
}

/** The provider's mark: AWS today. A second provider gets its mark here, and every list and panel follows. */
function providerMark(provider: ICloudMachine['provider'], size = 16): Element {
	return provider === 'aws' ? createAwsIcon(size) : renderIcon(Codicon.deviceDesktop);
}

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
	readonly pill?: { readonly label: string; readonly tone: MachineTone; readonly tip?: string };
	/** The second line as a sentence, for the rows that add a machine. */
	readonly description?: string;
	/** The second line as facts, each behind its icon: region, time left, price, size. */
	readonly facts: readonly IRowFact[];
	/** Figures on the right; `strong` is the one the row is read for (what it cost). */
	readonly figures: readonly { readonly text: string; readonly tip?: string; readonly strong?: boolean }[];
	readonly actions: readonly IMachineAction[];
	/** The actions show with the pointer or the focus on the row, not all the time (History). */
	readonly quietActions?: boolean;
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

interface IRowFact {
	readonly icon: ThemeIcon;
	readonly text: string;
	readonly tip?: string;
}

type IRow = IMachineRow;

interface IMachineTemplate {
	readonly tile: HTMLElement;
	readonly row: HTMLElement;
	readonly name: HTMLElement;
	readonly pill: IStatePill;
	readonly facts: HTMLElement;
	readonly figures: HTMLElement;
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
	return [row.name, row.pill?.label, row.description, ...row.facts.map(item => item.text), ...row.figures.map(item => item.text)].filter(Boolean).join(', ');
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
		const pill = createStatePill(line);
		const facts = append(copy, $('span.volt-fleet-machine-facts'));
		const trailing = append(row, $('.volt-fleet-trailing'));
		const figures = append(trailing, $('span.volt-fleet-machine-meta'));
		const actions = append(trailing, $('.volt-fleet-actions'));
		return { row, tile, name, pill, facts, figures, actions, store: new DisposableStore() };
	}

	renderElement(row: IMachineRow, _index: number, t: IMachineTemplate): void {
		t.store.clear();
		clearNode(t.tile);
		t.tile.appendChild(row.icon === 'aws' ? providerMark('aws') : renderIcon(row.icon));
		t.row.classList.toggle('quiet-actions', !!row.quietActions);
		t.name.textContent = row.name;
		setStatePill(t.pill, row.pill);

		clearNode(t.facts);
		if (row.description) {
			t.facts.textContent = row.description;
		}
		for (const fact of row.facts) {
			const el = append(t.facts, $('span.fact'));
			el.appendChild(renderIcon(fact.icon));
			append(el, $('span')).textContent = fact.text;
			setAgentTooltip(el, fact.tip);
		}

		clearNode(t.figures);
		for (const item of row.figures) {
			const el = append(t.figures, $(`span.volt-fleet-when${item.strong ? '.strong' : ''}`));
			el.textContent = item.text;
			setAgentTooltip(el, item.tip);
		}
		t.figures.style.display = row.figures.length ? '' : 'none';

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
	readonly el: HTMLElement;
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
	readonly pill: IStatePill;
	readonly facts: HTMLElement;
	readonly factStore: DisposableStore;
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
	/** An id or a host name: monospace, selectable, with a button that copies it. */
	readonly mono?: boolean;
	readonly tone?: 'error';
}

/** The panel's facts under one heading: Overview, Time, Cost, Identity. */
interface IFactSection {
	readonly title: string;
	readonly icon: ThemeIcon;
	readonly facts: readonly IFact[];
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
	/** The status the lists are filtered by; stored, so it is the same the next time the tab opens. */
	private statusFilter: MachineStatusFilter;
	/**
	 * The provider the lists are filtered by. Nothing sets it yet: every machine is AWS. A control for
	 * it belongs beside the status filter once `providers` (see paint) holds more than one.
	 */
	private providerFilter: ICloudMachine['provider'] | undefined;
	private readonly filterBar: HTMLElement;
	private readonly filterChips = new Map<MachineStatusFilter, HTMLButtonElement>();
	private readonly filterCounts = new Map<MachineStatusFilter, HTMLElement>();
	private filterShown: string | undefined;
	/** Shown in place of both lists when the filter leaves them empty. */
	private readonly noMatch: HTMLElement;
	private readonly noMatchText: HTMLElement;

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
		@IStorageService private readonly storage: IStorageService,
		@IClipboardService private readonly clipboard: IClipboardService,
	) {
		super();
		this.rootEl = parent.closest<HTMLElement>('.volt-fleet-page');
		const stored = this.storage.get(STATUS_FILTER_STORAGE_KEY, StorageScope.PROFILE);
		this.statusFilter = STATUS_FILTERS.find(filter => filter === stored) ?? 'all';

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

		// Status filter: one choice, over Running and History both.
		this.filterBar = append(parent, $('.volt-fleet-machines-filter'));
		this.filterBar.setAttribute('role', 'group');
		this.filterBar.setAttribute('aria-label', localize('voltFleet.machines.filter', "Filter machines by status"));
		// The pull requests page's chips: one per status, each with how many machines it would list.
		const chips = append(this.filterBar, $('.volt-customize-chips'));
		for (const id of STATUS_FILTERS) {
			const chip = append(chips, $('button.volt-customize-chip')) as HTMLButtonElement;
			chip.type = 'button';
			append(chip, $('span.label')).textContent = statusFilterLabel(id);
			this.filterCounts.set(id, append(chip, $('span.count')));
			chip.classList.toggle('active', id === this.statusFilter);
			chip.setAttribute('aria-pressed', String(id === this.statusFilter));
			this._register(addDisposableListener(chip, EventType.CLICK, () => this.setStatusFilter(id)));
			this.filterChips.set(id, chip);
		}

		this.running = this.group(parent, localize('voltFleet.machines.running', "Running"), Codicon.vm, localize('voltFleet.machines.runningEmpty', "No machine is running."), {
			icon: Codicon.trash,
			label: localize('voltFleet.machines.removeAll', "Remove All"),
			tooltip: localize('voltFleet.machines.removeAllTip', "Remove every machine that is running or stopped"),
			run: () => void this.removeAll(),
		});
		this.history = this.group(parent, localize('voltFleet.machines.history', "History"), Codicon.history, localize('voltFleet.machines.historyEmpty', "Machines you launch show here with what they cost."));
		this.noMatch = append(parent, $('.volt-customize-section.volt-fleet-machines-section.volt-fleet-machines-empty.no-match'));
		append(this.noMatch, $('span.icon')).appendChild(renderIcon(Codicon.filter));
		this.noMatchText = append(this.noMatch, $('span.text'));
		this.noMatch.style.display = 'none';
		this.computers = this.group(parent, localize('voltFleet.machines.add', "Add a Machine"), undefined, '');
		// Beside the scrolling column, under the header: the page's own box, not the column's.
		this.detail = this.createDetail(parent.closest<HTMLElement>('.volt-customize') ?? parent);

		this._register(this.machines.onDidChange(() => {
			if (this.visible) {
				this.paint();
			}
		}));
	}

	private setStatusFilter(filter: MachineStatusFilter): void {
		if (this.statusFilter === filter) {
			return;
		}
		this.statusFilter = filter;
		this.storage.store(STATUS_FILTER_STORAGE_KEY, filter, StorageScope.PROFILE, StorageTarget.USER);
		this.paint();
	}

	private group(parent: HTMLElement, title: string, emptyIcon: ThemeIcon | undefined, emptyText: string, action?: IMachineAction): IGroup {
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
		// An icon and one line, in the card's place.
		const empty = append(el, $('.volt-fleet-machines-empty'));
		if (emptyIcon) {
			append(empty, $('span.icon')).appendChild(renderIcon(emptyIcon));
		}
		append(empty, $('span.text')).textContent = emptyText;
		empty.style.display = 'none';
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
		return { el, title: titleEl, count, empty, card, host, list, action: actionEl, rows: [], height: 0, shown: undefined };
	}

	private createDetail(parent: HTMLElement): IDetail {
		const el = append(parent, $('.volt-fleet-machines-detail.volt-fleet-machine-detail'));
		el.setAttribute('role', 'complementary');
		el.setAttribute('aria-label', localize('voltFleet.machines.details', "Machine details"));
		const body = append(el, $('.volt-fleet-machines-detail-body'));
		const head = append(body, $('.head'));
		const mark = append(head, $('span.mark'));
		const name = append(head, $('span.name'));
		const pill = createStatePill(head);
		append(head, $('span.spacer'));
		const close = append(head, $('button.volt-customize-icon-button.close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltFleet.machines.closeDetails', "Close Details"));
		close.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(close, EventType.CLICK, () => this.select(undefined, true)));

		// What can be done with it, under its name: found before the facts, whatever their length.
		const actions = append(body, $('.volt-fleet-machines-detail-actions'));
		actions.setAttribute('role', 'toolbar');
		actions.setAttribute('aria-label', localize('voltFleet.machines.actions', "Machine actions"));
		const facts = append(body, $('.facts'));
		const chatsTitle = append(body, $('h4.section'));
		append(chatsTitle, $('span.icon')).appendChild(renderIcon(Codicon.commentDiscussion));
		append(chatsTitle, $('span')).textContent = localize('voltFleet.machines.chats', "Chats");
		const chatCount = append(chatsTitle, $('span.count'));
		const chatsEmpty = append(body, $('.volt-fleet-machines-empty.none'));
		append(chatsEmpty, $('span.icon')).appendChild(renderIcon(Codicon.comment));
		append(chatsEmpty, $('span.text')).textContent = localize('voltFleet.machines.noChats', "No chats recorded");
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

		this._register(addDisposableListener(el, EventType.KEY_DOWN, e => this.onEscape(e)));
		return { el, mark, name, pill, facts, factStore: this._register(new DisposableStore()), chatCount, chatsEmpty, chatsHost, chats, actions, actionStore: this._register(new DisposableStore()), shown: undefined };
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
		if (this.visible && this.types) {
			// Rows and the panel both show a size's vCPUs and memory.
			this.paint();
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
		if (cloud.length && !this.types && !this.typesAsked) {
			// For each row's vCPUs and memory; the rows paint again when the sizes arrive.
			void this.loadTypes();
		}

		// More than one provider is when a provider filter earns its place; with one it would only take room.
		const providers = new Set(cloud.map(machine => machine.provider));
		if (this.providerFilter && !providers.has(this.providerFilter)) {
			this.providerFilter = undefined;
		}
		const ofProvider = this.providerFilter ? cloud.filter(machine => machine.provider === this.providerFilter) : cloud;
		this.paintFilter(ofProvider);
		const filter = this.statusFilter;
		const listed = filter === 'all' ? ofProvider : ofProvider.filter(machine => machineStatus(machine.state) === filter);
		const shownLive = listed.filter(machine => !isEndedMachine(machine.state));
		const shownEnded = listed.filter(machine => isEndedMachine(machine.state))
			.sort((a, b) => machineRunEnd(b, now) - machineRunEnd(a, now));

		this.paintStats(cloud, live, now);
		if (this.running.action) {
			this.running.action.style.display = live.length && !this.removingAll ? '' : 'none';
		}
		this.setGroup(this.running, shownLive.map(machine => this.runningRow(machine, now)));
		this.setGroup(this.history, shownEnded.map(machine => this.historyRow(machine, now)));
		// Filtered: a list with nothing in it leaves, and one line says so when both are empty.
		const filtered = filter !== 'all' || !!this.providerFilter;
		this.running.el.style.display = filtered && !shownLive.length ? 'none' : '';
		this.history.el.style.display = filtered && !shownEnded.length ? 'none' : '';
		this.noMatch.style.display = filtered && !listed.length ? '' : 'none';
		this.noMatchText.textContent = this.noMatchLabel(filter);
		// Nothing launched yet: there is nothing to filter.
		this.filterBar.style.display = cloud.length ? '' : 'none';
		this.computers.title.textContent = devices.length
			? localize('voltFleet.machines.computers', "Connected Computers")
			: localize('voltFleet.machines.add', "Add a Machine");
		this.setGroup(this.computers, [...devices.map(machine => this.computerRow(machine)), this.newAwsRow(), this.connectRow()], devices.length);
		this.paintDetail(now);
		this.syncSelection();
		this._onDidPaint.fire();
	}

	/** Each status with how many machines are in it; the labels are rewritten only when a count changes. */
	private paintFilter(machines: readonly ICloudMachine[]): void {
		const counts = new Map<MachineStatusFilter, number>([['all', machines.length]]);
		for (const machine of machines) {
			const status = machineStatus(machine.state);
			counts.set(status, (counts.get(status) ?? 0) + 1);
		}
		const shown = STATUS_FILTERS.map(id => counts.get(id) ?? 0).join(',');
		if (shown !== this.filterShown) {
			this.filterShown = shown;
			for (const [id, el] of this.filterCounts) {
				const count = counts.get(id) ?? 0;
				el.textContent = String(count);
				el.classList.toggle('zero', !count);
				el.parentElement?.setAttribute('aria-label', localize('voltFleet.machines.filter.aria', "{0}, {1}", statusFilterLabel(id), count));
			}
		}
		for (const [id, chip] of this.filterChips) {
			chip.classList.toggle('active', id === this.statusFilter);
			chip.setAttribute('aria-pressed', String(id === this.statusFilter));
		}
	}

	private noMatchLabel(filter: MachineStatusFilter): string {
		switch (filter) {
			case 'active': return localize('voltFleet.machines.none.active', "No machine is active.");
			case 'stopped': return localize('voltFleet.machines.none.stopped', "No machine is stopped.");
			case 'terminated': return localize('voltFleet.machines.none.terminated', "No machine was terminated.");
			case 'failed': return localize('voltFleet.machines.none.failed', "No machine failed.");
			case 'all': return localize('voltFleet.machines.none.all', "No machines.");
		}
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
		const tone = machineTone(machine.state);
		const sections = this.factSections(machine, ended, now);
		const chats = this.chatRows(machine);
		const busy = this.busy.has(machine.id);
		const type = machine.provider === 'aws' ? machine.instanceType : undefined;
		const actions: IMachineAction[] = [];
		if (ended) {
			if (type && !busy) {
				actions.push({ icon: Codicon.debugRerun, label: localize('voltFleet.machines.launchAgain', "Launch Again"), tooltip: localize('voltFleet.machines.launchAgainTip', "Launch a new {0}", type), run: () => void this.launchAgain(machine, type) });
			}
		} else {
			// A Volt Relay machine has no window: it only takes Run on tasks.
			if (usable && machine.via !== 'relay') {
				actions.push({ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), tooltip: localize('voltFleet.machines.openWindowTip', "Open a window connected to this machine"), run: () => void this.open(machine) });
			}
			if (usable && machine.desktop) {
				actions.push(this.desktopAction(machine));
			}
			if (machine.state !== 'terminating' && !busy) {
				actions.push({ icon: Codicon.trash, label: localize('voltFleet.machines.removeEllipsis', "Remove…"), tooltip: localize('voltFleet.machines.removeTip', "Bring its work here if you want it, then terminate it"), run: () => void this.remove(machine) });
			}
		}

		const stateLabel = machineStateLabel(machine.state, machine.via);
		const shown = JSON.stringify([machine.id, machine.provider, machineLabel(machine), stateLabel, tone, sections, chats.map(chat => [chat.id, chat.title, chat.note, chat.when]), actions.map(action => action.label)]);
		if (shown !== d.shown) {
			d.shown = shown;
			clearNode(d.mark);
			d.mark.appendChild(providerMark(machine.provider));
			d.name.textContent = machineLabel(machine);
			setAgentTooltip(d.name, machine.name === machineLabel(machine) ? undefined : machine.name);
			setStatePill(d.pill, { label: stateLabel, tone, tip: machine.error });

			d.factStore.clear();
			clearNode(d.facts);
			for (const section of sections) {
				const title = append(d.facts, $('h4.section'));
				append(title, $('span.icon')).appendChild(renderIcon(section.icon));
				append(title, $('span')).textContent = section.title;
				const grid = append(d.facts, $('.grid'));
				for (const fact of section.facts) {
					append(grid, $('span.label')).textContent = fact.label;
					const value = append(grid, $(`span.value${fact.mono ? '.mono' : ''}${fact.tone ? `.${fact.tone}` : ''}`));
					append(value, $('span.text')).textContent = fact.value;
					if (fact.mono) {
						this.copyButton(value, fact.label, fact.value, d.factStore);
					}
				}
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
				const control = d.actionStore.add(createVoltButton(d.actions, 'outline', { supportIcons: true }));
				control.label = `$(${action.icon.id}) ${action.label}`;
				control.element.classList.add('volt-fleet-button');
				setAgentTooltip(control.element, action.tooltip);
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

	/** A small button after an id or a host name: copies it, and shows a check for a moment. */
	private copyButton(parent: HTMLElement, label: string, value: string, store: DisposableStore): void {
		const button = append(parent, $('button.volt-customize-icon-button.copy')) as HTMLButtonElement;
		button.type = 'button';
		const title = localize('voltFleet.machines.copy', "Copy {0}", label);
		button.setAttribute('aria-label', title);
		setAgentTooltip(button, title);
		button.appendChild(renderIcon(Codicon.copy));
		const reset = store.add(new RunOnceScheduler(() => {
			clearNode(button);
			button.appendChild(renderIcon(Codicon.copy));
			button.classList.remove('copied');
		}, COPIED_MS));
		store.add(addDisposableListener(button, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			void this.clipboard.writeText(value).then(() => {
				clearNode(button);
				button.appendChild(renderIcon(Codicon.check));
				button.classList.add('copied');
				reset.schedule();
			});
		}));
	}

	/** "2 vCPU · 4 GiB", once the sizes are known. */
	private sizeText(machine: ICloudMachine): string | undefined {
		const size = machine.instanceType ? this.types?.get(machine.instanceType) : undefined;
		// The size's own line, less its price: the price has its own place.
		return size ? describeInstanceType({ ...size, pricePerHour: undefined }) : undefined;
	}

	private factSections(machine: ICloudMachine, ended: boolean, now: number): IFactSection[] {
		const sections: IFactSection[] = [];
		const section = (title: string, icon: ThemeIcon, entries: readonly (IFact | { readonly label: string; readonly value: string | undefined })[]) => {
			const facts = entries.filter((fact): fact is IFact => !!fact.value);
			if (facts.length) {
				sections.push({ title, icon, facts });
			}
		};
		const start = machineRunStart(machine);
		const duration = formatRunDuration(machineRunEnd(machine, now) - start);
		const cost = machineRunCost(machine, now);
		section(localize('voltFleet.machines.section.overview', "Overview"), Codicon.info, [
			{ label: localize('voltFleet.machines.fact.state', "State"), value: machineStateLabel(machine.state, machine.via) },
			{ label: localize('voltFleet.machines.fact.error', "Error"), value: machine.error, tone: 'error' },
			{ label: localize('voltFleet.machines.fact.region', "Region"), value: machine.region },
			{ label: localize('voltFleet.machines.fact.size', "Size"), value: this.sizeText(machine) },
			{ label: localize('voltFleet.machines.fact.price', "Price"), value: formatHourly(machine.pricePerHour) },
			{ label: localize('voltFleet.machines.fact.connection', "Connection"), value: machine.via ? connectViaLabel(machine.via) : undefined },
		]);
		section(localize('voltFleet.machines.section.time', "Time"), Codicon.watch, [
			{ label: localize('voltFleet.machines.fact.launched', "Launched"), value: new Date(start).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) },
			ended
				? { label: localize('voltFleet.machines.fact.ranFor', "Ran for"), value: duration }
				: { label: localize('voltFleet.machines.fact.runningFor', "Running for"), value: duration },
			{ label: localize('voltFleet.machines.fact.timeLeft', "Time left"), value: !ended && machine.expiresAt ? formatRemaining(machine.expiresAt - now) : undefined },
		]);
		section(localize('voltFleet.machines.section.cost', "Cost"), Codicon.creditCard, [
			{ label: localize('voltFleet.machines.fact.cost', "Estimated cost"), value: cost.usd === undefined ? undefined : formatUsd(cost.usd) },
		]);
		section(localize('voltFleet.machines.section.identity', "Identity"), Codicon.tag, [
			{ label: localize('voltFleet.machines.fact.instance', "Instance ID"), value: machine.instanceId, mono: true },
			{ label: localize('voltFleet.machines.fact.host', "Host name"), value: machine.tailnetHost, mono: true },
			{ label: localize('voltFleet.machines.fact.desktop', "Desktop view"), value: machine.desktop ? localize('voltFleet.machines.fact.desktopOn', "TailRemote, on your tailnet") : undefined },
		]);
		return sections;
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

	/** Region and size: the same two facts on a running row and a history row. */
	private placeFacts(machine: ICloudMachine): IRowFact[] {
		const facts: IRowFact[] = [];
		if (machine.region) {
			facts.push({ icon: Codicon.globe, text: machine.region, tip: localize('voltFleet.machines.regionTip', "Region") });
		}
		const size = this.sizeText(machine);
		if (size) {
			facts.push({ icon: Codicon.vm, text: size, tip: localize('voltFleet.machines.sizeTip', "Size") });
		}
		return facts;
	}

	private runningRow(machine: ICloudMachine, now: number): IMachineRow {
		const usable = isMachineUsable(machine.state);
		const cost = this.costText(machine, now);
		const hourly = formatHourly(machine.pricePerHour);
		const facts: IRowFact[] = [];
		if (machine.expiresAt) {
			facts.push({ icon: Codicon.watch, text: localize('voltFleet.machines.left', "{0} left", formatRemaining(machine.expiresAt - now)), tip: localize('voltFleet.machines.leftTip', "It is terminated when this runs out") });
		}
		if (hourly) {
			facts.push({ icon: Codicon.creditCard, text: hourly, tip: localize('voltFleet.machines.priceTip', "Price per hour") });
		}
		const actions: IMachineAction[] = [];
		if (usable && machine.via !== 'relay') {
			actions.push({ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), tooltip: localize('voltFleet.machines.openWindowTip', "Open a window connected to this machine"), run: () => void this.open(machine) });
		}
		if (usable && machine.desktop) {
			actions.push(this.desktopAction(machine));
		}
		if (machine.state !== 'terminating' && !this.busy.has(machine.id)) {
			actions.push({ icon: Codicon.trash, label: localize('voltFleet.machines.remove', "Remove"), tooltip: localize('voltFleet.machines.removeTip', "Bring its work here if you want it, then terminate it"), run: () => void this.remove(machine) });
		}
		return {
			kind: 'machine',
			id: machine.id,
			icon: 'aws',
			name: machineLabel(machine),
			pill: { label: machineStateLabel(machine.state, machine.via), tone: machineTone(machine.state) },
			facts: [...facts, ...this.placeFacts(machine)],
			figures: [...this.chatCount(machine), ...(cost ? [{ ...cost, strong: true }] : [])],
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
			pill: { label: machineStateLabel(machine.state, machine.via), tone: machineTone(machine.state), tip: machine.error },
			facts: [
				{ icon: Codicon.calendar, text: when, tip: localize('voltFleet.machines.launchedTip', "Launched") },
				{ icon: Codicon.watch, text: duration, tip: localize('voltFleet.machines.durationTip', "Ran for {0}", duration) },
				...this.placeFacts(machine),
			],
			figures: [...this.chatCount(machine), ...(cost ? [{ ...cost, strong: true }] : [])],
			actions,
			quietActions: true,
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
			pill: { label: machineStateLabel(machine.state, machine.via), tone: machineTone(machine.state) },
			description: localize('voltFleet.machines.yourComputer', "Your computer · no cost"),
			facts: [],
			figures: [],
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
			facts: [],
			figures: [],
			actions: [],
			open: () => void this.newAws(),
		};
	}

	/** The New AWS Machine popover: setup when AWS is not ready, then size, region and lifetime, then the launch. */
	private async newAws(): Promise<void> {
		await this.during('new-aws', async () => {
			try {
				const launched = await this.machines.newMachine();
				if (launched) {
					this.notifications.info(localize('voltFleet.machines.launched', "{0} is starting. It shows under Running.", machineLabel(launched)));
				}
			} catch (error) {
				this.notifications.error(localize('voltFleet.machines.newFailed', "Could not launch the AWS machine: {0}", toErrorMessage(error)));
			}
		});
	}

	private connectRow(): IMachineRow {
		return {
			kind: 'machine',
			id: 'connect',
			icon: Codicon.plus,
			name: localize('voltFleet.machines.connect', "Connect a Computer…"),
			description: localize('voltFleet.machines.connectDetail', "Run chats on your own Mac, PC or server"),
			facts: [],
			figures: [],
			actions: [],
			open: () => void this.machines.connectComputer(),
		};
	}

	/** Replaces a group's rows, only when what they show changed: a redraw under the pointer would eat a click. */
	private setGroup(group: IGroup, rows: readonly IRow[], count = rows.length): void {
		group.count.textContent = count ? String(count) : '';
		group.empty.style.display = rows.length || !group.empty.textContent ? 'none' : '';
		group.card.style.display = rows.length ? '' : 'none';
		const shown = JSON.stringify(rows.map(row => [row.id, row.name, row.pill, row.description, row.facts.map(fact => [fact.icon.id, fact.text, fact.tip]), row.figures, row.actions.map(action => action.label), !!row.open]));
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

	private desktopAction(machine: ICloudMachine): IMachineAction {
		return {
			icon: Codicon.vm,
			label: localize('voltFleet.machines.openDesktop', "Open Desktop"),
			tooltip: localize('voltFleet.machines.openDesktopTip', "See and control this machine's desktop in the browser (TailRemote). Needs Tailscale connected on this computer, on the same tailnet"),
			run: () => void this.openDesktop(machine),
		};
	}

	private async openDesktop(machine: ICloudMachine): Promise<void> {
		await this.during(machine.id, async () => {
			try {
				await this.machines.openDesktop(machine.id);
			} catch (error) {
				this.notifications.error(localize('voltFleet.machines.openDesktopFailed', "Could not open the desktop of {0}: {1}", machineLabel(machine), toErrorMessage(error)));
			}
		});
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
