/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { CloudMachineState, ICloudInstanceType, ICloudMachine, ICloudMachineChat } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { IVoltRelayService, IVoltRelayState } from '../../../../../platform/voltRelay/common/voltRelay.js';
import { IAgentCloudTasksService } from '../../../../services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { fleetMachineLoad, IFleetMachineLoad, startOfDay } from '../../../../services/voltRuntime/common/audit/fleetAgentsView.js';
import { fleetMatches } from '../../../../services/voltRuntime/common/audit/fleetTasks.js';
import { connectViaLabel, describeInstanceType, formatHourly, formatRemaining, formatRunDuration, formatUsd, isEndedMachine, isMachineStarting, isMachineUsable, machineLabel, machineRunCost, machineRunEnd, machineRunStart, machineStateLabel, machineTotals } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { cloudMachineOfRunner } from '../home/agentLandingModel.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { appendFleetActions, createFleetGroup, createFleetToolButton, FleetLineList, FleetLineTone, IFleetGroup, IFleetLine, IFleetLineAction, IFleetLineClock, IFleetPanelAction } from './agentFleetRows.js';
import { appendFleetMeter, appendFleetProp, appendFleetSection, createFleetBar, createFleetChipBar, createFleetStatStrip, createFleetViewTabs, IFleetChipBar, IFleetStatStrip, IFleetViewTabs } from './fleetKit.js';

/** Time left, load and cost so far move on while the tab is open. */
const CLOCK_MS = 30_000;
/** Profile storage: the status the lists are filtered by, kept between windows and restarts. */
const STATUS_FILTER_STORAGE_KEY = 'volt.fleet.machines.statusFilter';
/** How long a copy button shows its check. */
const COPIED_MS = 1200;

function machineTone(state: CloudMachineState): FleetLineTone {
	if (state === 'failed') {
		return 'bad';
	}
	if (state === 'terminated' || state === 'stopped' || state === 'idle') {
		return 'muted';
	}
	if (state === 'terminating' || state === 'stopping') {
		return 'warn';
	}
	return isMachineStarting(state) ? 'active' : 'good';
}

/** The views. Active is every machine still running: starting, ready, working, idle, or on its way down. */
type MachineStatusFilter = 'all' | 'active' | 'stopped' | 'terminated' | 'failed';
const STATUS_FILTERS: readonly MachineStatusFilter[] = ['all', 'active', 'stopped', 'terminated', 'failed'];

function machineStatus(state: CloudMachineState): Exclude<MachineStatusFilter, 'all'> {
	return state === 'failed' || state === 'terminated' || state === 'stopped' ? state : 'active';
}

function statusFilterLabel(filter: MachineStatusFilter): string {
	switch (filter) {
		case 'all': return localize('voltFleet.machines.filter.all', "All");
		case 'active': return localize('voltFleet.machines.filter.running', "Running");
		case 'stopped': return localize('voltFleet.machines.filter.stopped', "Stopped");
		case 'terminated': return localize('voltFleet.machines.filter.terminated', "Terminated");
		case 'failed': return localize('voltFleet.machines.filter.failed', "Failed");
	}
}

type MachineProvider = ICloudMachine['provider'];
type MachineStat = 'running' | 'agents' | 'starting' | 'spend' | 'computer';

/** What the Machines tab needs from the Fleet page. */
export interface IFleetMachinesHost {
	/** Whether the chat still exists here, so the chat a machine was launched from is only listed when it opens. */
	hasChat(chatId: string): boolean;
	openChat(chatId: string): void;
}

/** Where the tab's parts go: above the rows, among them, and beside them. */
export interface IFleetMachinesParents {
	readonly top: HTMLElement;
	readonly rows: HTMLElement;
	readonly detail: HTMLElement;
}

/** A row with everything it shows already worked out. */
interface IMachineRow {
	readonly id: string;
	readonly line: IFleetLine;
	readonly clock: IFleetLineClock;
	open?(): void;
}

interface IGroup {
	readonly group: IFleetGroup;
	readonly list: FleetLineList<IMachineRow>;
}

/** The details panel's parts, built once and refilled when what they show changes. */
interface IDetail {
	readonly el: HTMLElement;
	readonly mark: HTMLElement;
	readonly name: HTMLElement;
	readonly state: HTMLElement;
	readonly actions: HTMLElement;
	readonly facts: HTMLElement;
	readonly chatsTitle: HTMLElement;
	readonly chats: FleetLineList<IMachineRow>;
	readonly store: DisposableStore;
	shown: string | undefined;
}

interface IFact {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly value: string | undefined;
	/** An id or a host name: a button copies it. */
	readonly copy?: boolean;
	readonly bad?: boolean;
}

/**
 * Fleet's Machines tab: the machines Volt launched and what they cost. A bar (views by status,
 * search, New Machine), the numbers (running, agents on them, starting, spent today, this
 * computer), then what runs now, the user's own computers and every run that ended. A cloud
 * machine's row opens a details panel on the right: its actions, facts, load and the chats that ran
 * on it. Costs are hours times the hourly price the machine was launched at: an estimate, not AWS's
 * bill. Load is what the machine's runner last told Volt Relay; without it no bar is drawn.
 */
export class AgentFleetMachines extends Disposable {

	private readonly store = this._register(new DisposableStore());
	private readonly views: IFleetViewTabs<MachineStatusFilter>;
	private readonly stats: IFleetStatStrip<MachineStat>;
	private readonly providerChips: IFleetChipBar<MachineProvider>;
	private readonly running: IGroup;
	private readonly computers: IGroup;
	private readonly ended: IGroup;
	private readonly removeAllButton: HTMLElement;
	private readonly emptyEl: HTMLElement;
	private readonly detail: IDetail;
	private visible = false;
	private query = '';
	/** Machines with a launch or a removal under way from this page. */
	private readonly busy = new Set<string>();
	/** The machine in the details panel. */
	private selected: string | undefined;
	/** Sizes by name, for a machine's vCPU and memory; asked for once. */
	private types: ReadonlyMap<string, ICloudInstanceType> | undefined;
	private typesAsked = false;
	private removingAll = false;
	/** The status the lists are filtered by; stored, so it is the same the next time the tab opens. */
	private statusFilter: MachineStatusFilter;
	private readonly providers = new Set<MachineProvider>();
	/** What each machine's runner says about it, by machine id. */
	private loads: ReadonlyMap<string, IFleetMachineLoad> = new Map();
	private relayState: IVoltRelayState | undefined;

	private readonly _onDidPaint = this._register(new Emitter<void>());
	/** Its height may have changed: the page measures its scroll area again. */
	readonly onDidPaint: Event<void> = this._onDidPaint.event;

	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint();
		void this.readLoads();
		this.clock.schedule();
	}, CLOCK_MS));

	constructor(
		parents: IFleetMachinesParents,
		private readonly host: IFleetMachinesHost,
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAgentCloudTasksService private readonly tasks: IAgentCloudTasksService,
		@IVoltRelayService private readonly relay: IVoltRelayService,
	) {
		super();
		const stored = this.storage.get(STATUS_FILTER_STORAGE_KEY, StorageScope.PROFILE);
		this.statusFilter = STATUS_FILTERS.find(filter => filter === stored) ?? 'all';

		const bar = createFleetBar(parents.top);
		this.views = createFleetViewTabs<MachineStatusFilter>(bar.start, this.store, {
			views: STATUS_FILTERS.map(id => ({ id, label: statusFilterLabel(id) })),
			value: this.statusFilter,
			ariaLabel: localize('voltFleet.machines.filter', "Filter machines by status"),
			onChange: filter => this.setStatusFilter(filter),
		});
		createFleetToolButton(bar.end, this.store, Codicon.add, localize('voltFleet.machines.new', "New Machine"), undefined, anchor => this.showNewMenu(anchor));

		const estimate = localize('voltFleet.machines.estimateTip', "Hours × hourly price. An estimate, not your AWS bill.");
		this.stats = createFleetStatStrip<MachineStat>(parents.top, this.store, {
			ariaLabel: localize('voltFleet.machines.overview', "Machines overview"),
			cells: [
				{ id: 'running', label: localize('voltFleet.machines.stat.running', "Running") },
				{ id: 'agents', label: localize('voltFleet.machines.stat.agents', "Agents on machines"), tooltip: localize('voltFleet.machines.stat.agentsTip', "Chats on machines that still run, less the ones brought home") },
				{ id: 'starting', label: localize('voltFleet.machines.stat.starting', "Starting") },
				{ id: 'spend', label: localize('voltFleet.machines.stat.spend', "Spend today"), tooltip: estimate },
				{ id: 'computer', label: localize('voltFleet.machines.stat.computer', "This computer"), tooltip: localize('voltFleet.machines.stat.computerTip', "Whether this computer is connected to Volt Relay, so your other devices and machines can reach it") },
			],
		});

		this.providerChips = createFleetChipBar<MachineProvider>(parents.top, this.store, {
			ariaLabel: localize('voltFleet.machines.providers', "Filter machines by provider"),
			chips: [
				{ id: 'aws', label: localize('voltFleet.machines.provider.aws', "AWS"), icon: Codicon.cloud },
				{ id: 'device', label: localize('voltFleet.machines.provider.device', "Your computers"), icon: Codicon.deviceDesktop },
			],
			onToggle: id => {
				if (!this.providers.delete(id)) {
					this.providers.clear();
					this.providers.add(id);
				}
				this.paint();
			},
			onClear: () => {
				this.providers.clear();
				this.paint();
			},
		});

		this.emptyEl = append(parents.rows, $('.volt-fleet-empty'));
		this.running = this.createGroup(parents.rows, localize('voltFleet.machines.running', "Running"));
		this.computers = this.createGroup(parents.rows, localize('voltFleet.machines.computers', "Connected Computers"));
		this.ended = this.createGroup(parents.rows, localize('voltFleet.machines.history', "History"));
		this.removeAllButton = createFleetToolButton(this.running.group.actions, this.store, Codicon.trash, localize('voltFleet.machines.removeAll', "Remove All"),
			localize('voltFleet.machines.removeAllTip', "Remove every machine that is running or stopped"), () => void this.removeAll());
		this.detail = this.createDetail(parents.detail);

		this._register(this.machines.onDidChange(() => {
			if (this.visible) {
				this.paint();
			}
		}));
		this._register(this.relay.onDidChangeState(state => {
			this.relayState = state;
			if (this.visible) {
				this.paint();
			}
		}));
	}

	/** What the Fleet page's search narrows the rows to. */
	setQuery(query: string): void {
		if (this.query !== query) {
			this.query = query;
			this.paint();
		}
	}

	/** Machines the search matches, for the tab's count while searching. */
	get matchCount(): number {
		const q = this.query;
		return q ? this.machines.machines().filter(machine => fleetMatches(q, machineLabel(machine), machine.name, machine.instanceType, machine.region, machineStateLabel(machine.state, machine.via))).length : 0;
	}

	/** Cloud machines that have not ended, for the tab's count. */
	get liveCount(): number {
		return this.machines.machines().filter(machine => machine.provider !== 'device' && !isEndedMachine(machine.state)).length;
	}

	private setStatusFilter(filter: MachineStatusFilter): void {
		this.statusFilter = filter;
		this.storage.store(STATUS_FILTER_STORAGE_KEY, filter, StorageScope.PROFILE, StorageTarget.USER);
		this.paint();
		// A group shown just now had no width while hidden.
		this.layout();
	}

	private showNewMenu(anchor: HTMLElement): void {
		showVoltMenu<() => void>(this.contextViewService, {
			anchor,
			ariaLabel: localize('voltFleet.machines.new', "New Machine"),
			align: 'right',
			sections: [{
				id: 'new',
				items: [
					{ id: 'aws', icon: Codicon.cloud, label: localize('voltFleet.machines.newAws', "New AWS Machine…"), description: localize('voltFleet.machines.newAwsDetail', "Launch a machine in your AWS account, billed by the hour"), disabled: this.busy.has('new-aws'), data: () => void this.newAws() },
					{ id: 'connect', icon: Codicon.deviceDesktop, label: localize('voltFleet.machines.connect', "Connect a Computer…"), description: localize('voltFleet.machines.connectDetail', "Run chats on your own Mac, PC or server"), data: () => void this.machines.connectComputer() },
				],
			}],
			onPick: item => item.data?.(),
		});
	}

	private createGroup(parent: HTMLElement, title: string): IGroup {
		const group = createFleetGroup(parent, this.store, { title, onFold: () => this.layout() });
		const list = this._register(this.instantiationService.createInstance(FleetLineList<IMachineRow>, group.host, {
			id: 'voltFleetMachines',
			ariaLabel: title,
			getId: row => row.id,
			getAriaLabel: row => rowAriaLabel(row),
			open: row => {
				row.open?.();
				// A click selects the row it lands on; only the machine in the panel stays selected.
				this.syncSelection();
			},
			describe: row => row.line,
			clock: row => row.clock,
		}));
		this._register(addDisposableListener(group.host, EventType.KEY_DOWN, e => this.onEscape(e)));
		return { group, list };
	}

	private createDetail(parent: HTMLElement): IDetail {
		const el = append(parent, $('.volt-fleet-detail.volt-fleet-machine-detail'));
		el.setAttribute('role', 'complementary');
		el.setAttribute('aria-label', localize('voltFleet.machines.details', "Machine details"));
		const head = append(el, $('.volt-fleet-detail-head'));
		const mark = append(head, $('span.volt-fleet-line-glyph'));
		const name = append(head, $('span.name'));
		const state = append(head, $('span.state'));
		const close = append(head, $('button.volt-customize-icon-button')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltFleet.machines.closeDetails', "Close Details"));
		close.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(close, EventType.CLICK, () => this.select(undefined, true)));

		const actions = append(el, $('.volt-fleet-detail-actions'));
		actions.setAttribute('role', 'toolbar');
		actions.setAttribute('aria-label', localize('voltFleet.machines.actions', "Machine actions"));
		const body = append(el, $('.volt-fleet-detail-body'));
		const facts = append(body, $('div'));
		const chatsTitle = append(body, $('div'));
		const chatsHost = append(body, $('.volt-fleet-detail-rows'));
		const chats = this._register(this.instantiationService.createInstance(FleetLineList<IMachineRow>, chatsHost, {
			id: 'voltFleetMachineChats',
			ariaLabel: localize('voltFleet.machines.chatsAria', "Chats on this machine"),
			getId: row => row.id,
			getAriaLabel: row => rowAriaLabel(row),
			open: row => row.open?.(),
			describe: row => row.line,
			clock: row => row.clock,
		}));
		this._register(addDisposableListener(el, EventType.KEY_DOWN, e => this.onEscape(e)));
		return { el, mark, name, state, actions, facts, chatsTitle, chats, store: this._register(new DisposableStore()), shown: undefined };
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
			const machine = this.machines.machine(before);
			(machine && isEndedMachine(machine.state) ? this.ended : this.running).list.focus(before);
		}
	}

	/** The lists' own selection marks the machine in the panel, and nothing else. */
	private syncSelection(): void {
		for (const { list } of [this.running, this.computers, this.ended]) {
			list.select(this.selected);
		}
	}

	private async loadTypes(): Promise<void> {
		this.typesAsked = true;
		try {
			const types = await this.machines.instanceTypes();
			if (types.length) {
				this.types = new Map(types.map(type => [type.type, type]));
			} else {
				this.typesAsked = false;
			}
		} catch {
			// Asked again the next time a size is needed.
			this.typesAsked = false;
		}
		if (this.visible && this.types) {
			this.paint();
		}
	}

	/** What each runner says about its machine. Without Volt Relay nothing is known, and no bar is drawn. */
	private async readLoads(): Promise<void> {
		let loads = new Map<string, IFleetMachineLoad>();
		try {
			const machines = this.machines.machines();
			for (const runner of await this.tasks.runners()) {
				const machine = cloudMachineOfRunner(runner.name, machines);
				const load = machine && fleetMachineLoad(runner);
				if (machine && load) {
					loads.set(machine.id, load);
				}
			}
		} catch {
			loads = new Map();
		}
		this.loads = loads;
		if (this.visible) {
			this.paint();
		}
	}

	private async readRelay(): Promise<void> {
		try {
			this.relayState = await this.relay.getState();
		} catch {
			this.relayState = undefined;
		}
		if (this.visible) {
			this.paint();
		}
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
			// The panel sits beside every tab's rows: it leaves with the tab and comes back with it.
			this.showDetail(false);
		}
	}

	/** Reads the machines again; the service's change event repaints. */
	async refresh(): Promise<void> {
		void this.readRelay();
		try {
			await this.machines.refresh();
		} catch {
			// The last known machines stay on the page.
		}
		if (this.visible) {
			this.paint();
			void this.readLoads();
		}
	}

	layout(): void {
		for (const { list } of [this.running, this.computers, this.ended]) {
			list.layout();
		}
		this.detail.chats.layout();
		this._onDidPaint.fire();
	}

	focus(): boolean {
		const first = [this.running, this.computers, this.ended].find(({ list }) => list.length);
		first?.list.focus();
		return !!first;
	}

	private paint(): void {
		const now = Date.now();
		const all = this.machines.machines().filter(machine => machine.provider !== 'device' || !isEndedMachine(machine.state));
		const cloud = all.filter(machine => machine.provider !== 'device');
		if (cloud.length && !this.types && !this.typesAsked) {
			// For each row's vCPUs and memory; the rows paint again when the sizes arrive.
			void this.loadTypes();
		}

		// A provider filter earns its place with a second provider; with one it would only take room.
		const providers = new Set(all.map(machine => machine.provider));
		if (providers.size < 2) {
			this.providers.clear();
		}
		this.providerChips.element.style.display = providers.size > 1 ? '' : 'none';
		const ofProvider = this.providers.size ? all.filter(machine => this.providers.has(machine.provider)) : all;
		for (const id of STATUS_FILTERS) {
			this.views.setCount(id, id === 'all' ? ofProvider.length : ofProvider.filter(machine => machineStatus(machine.state) === id).length);
		}
		const inView = this.statusFilter === 'all' ? ofProvider : ofProvider.filter(machine => machineStatus(machine.state) === this.statusFilter);
		const q = this.query;
		const listed = q ? inView.filter(machine => fleetMatches(q, machineLabel(machine), machine.name, machine.instanceType, machine.region, machineStateLabel(machine.state, machine.via))) : inView;
		this.providerChips.setPressed(this.providers);
		this.providerChips.setCount(localize('voltFleet.nOfM', "{0} of {1}", listed.length, all.length));

		this.paintStats(cloud, now);
		const live = listed.filter(machine => machine.provider !== 'device' && !isEndedMachine(machine.state));
		const ended = listed.filter(machine => isEndedMachine(machine.state)).sort((a, b) => machineRunEnd(b, now) - machineRunEnd(a, now));
		this.setGroup(this.running, live.map(machine => this.runningRow(machine, now)));
		this.setGroup(this.computers, listed.filter(machine => machine.provider === 'device').map(machine => this.computerRow(machine)));
		this.setGroup(this.ended, ended.map(machine => this.endedRow(machine, now)));
		this.removeAllButton.style.display = this.removingAll ? 'none' : '';
		this.emptyEl.style.display = listed.length ? 'none' : '';
		this.emptyEl.textContent = listed.length ? '' : this.emptyText(all.length > 0);
		this.paintDetail(now);
		this.syncSelection();
		this._onDidPaint.fire();
	}

	private emptyText(any: boolean): string {
		if (!any) {
			return localize('voltFleet.machines.empty', "No machines yet. New Machine launches one in your AWS account or connects a computer of yours; it shows here with its chats and what it cost.");
		}
		if (this.query) {
			return localize('voltFleet.noMatches', "Nothing matches \"{0}\"", this.query);
		}
		switch (this.statusFilter) {
			case 'active': return localize('voltFleet.machines.runningEmpty', "No machine is running.");
			case 'stopped': return localize('voltFleet.machines.none.stopped', "No machine is stopped.");
			case 'terminated': return localize('voltFleet.machines.none.terminated', "No machine was terminated.");
			case 'failed': return localize('voltFleet.machines.none.failed', "No machine failed.");
			case 'all': return localize('voltFleet.machines.none.all', "No machines.");
		}
	}

	private setGroup({ group, list }: IGroup, rows: readonly IMachineRow[]): void {
		group.setShown(rows.length > 0);
		group.setCount(String(rows.length));
		// Everything a row shows is in it already; its functions fall away.
		list.setRows(rows, rows);
	}

	private paintStats(cloud: readonly ICloudMachine[], now: number): void {
		const live = cloud.filter(machine => !isEndedMachine(machine.state));
		const starting = live.filter(machine => isMachineStarting(machine.state)).length;
		const running = live.length - starting;
		const rate = live.reduce((sum, machine) => sum + (machine.pricePerHour ?? 0), 0);
		this.stats.update('running', {
			value: String(running),
			sub: live.length ? formatHourly(rate || undefined) ?? localize('voltFleet.machines.stat.now', "now") : localize('voltFleet.machines.stat.none', "none"),
			tone: running ? 'good' : undefined,
		});
		const agents = live.reduce((sum, machine) => sum + (machine.chats ?? []).filter(chat => !chat.broughtHomeAt).length, 0);
		const reported = live.map(machine => this.loads.get(machine.id)?.running).filter(count => count !== undefined);
		this.stats.update('agents', {
			value: String(agents),
			sub: reported.length ? localize('voltFleet.machines.stat.atWork', "{0} running now", reported.reduce((sum, count) => sum + count, 0)) : undefined,
		});
		this.stats.update('starting', { value: String(starting), tone: starting ? 'active' : undefined });

		// Without a single price there is no figure to give.
		const priced = cloud.some(machine => machine.pricePerHour !== undefined);
		(this.stats.element.children[3] as HTMLElement).style.display = priced ? '' : 'none';
		const totals = machineTotals(cloud, now, startOfDay(now));
		this.stats.update('spend', {
			value: formatUsd(totals.monthUsd),
			sub: totals.unpriced ? localize('voltFleet.machines.stat.unpriced', "estimated, {0} without a price", totals.unpriced) : localize('voltFleet.machines.stat.estimated', "estimated"),
		});

		const relay = this.relayState;
		const online = relay?.status === 'online';
		this.stats.update('computer', {
			value: !relay ? '-' : online ? localize('voltFleet.machines.online', "Online")
				: relay.status === 'connecting' ? localize('voltFleet.machines.connecting', "Connecting") : localize('voltFleet.machines.offline', "Offline"),
			sub: relay?.status === 'off' ? localize('voltFleet.machines.relayOff', "Volt Relay is off") : relay?.deviceName,
			tone: online ? 'good' : undefined,
		});
	}

	//#region Rows

	/** "2 vCPU · 4 GiB", once the sizes are known. */
	private sizeText(machine: ICloudMachine): string | undefined {
		const size = machine.instanceType ? this.types?.get(machine.instanceType) : undefined;
		// The size's own line, less its price: the price has its own place.
		return size ? describeInstanceType({ ...size, pricePerHour: undefined }) : undefined;
	}

	/** The same columns on a running row and an ended one, so they line up down the page. */
	private columns(machine: ICloudMachine, now: number): IFleetLine['columns'] {
		const chats = machine.chats?.length ?? 0;
		const cost = machineRunCost(machine, now);
		return [
			{ id: 'type', text: machine.instanceType ?? '', tip: this.sizeText(machine) },
			{ id: 'region', text: machine.region ?? '', tip: machine.region ? localize('voltFleet.machines.regionTip', "Region") : undefined },
			{ id: 'agents', text: !chats ? '' : chats === 1 ? localize('voltFleet.machines.oneChat', "1 chat") : localize('voltFleet.machines.chatCount', "{0} chats", chats) },
			{
				id: 'cost',
				text: cost.usd === undefined ? '' : formatUsd(cost.usd),
				tip: cost.usd === undefined ? undefined : localize('voltFleet.machines.costTip', "{0} × {1}, estimated", formatRunDuration(cost.hours * 3_600_000), formatHourly(machine.pricePerHour) ?? ''),
			},
		];
	}

	private runningRow(machine: ICloudMachine, now: number): IMachineRow {
		const state = machineStateLabel(machine.state, machine.via);
		const start = machineRunStart(machine);
		return {
			id: machine.id,
			line: {
				tone: machineTone(machine.state),
				state,
				title: machineLabel(machine),
				titleTip: machine.name === machineLabel(machine) ? undefined : machine.name,
				detail: machine.error ?? (machine.expiresAt ? localize('voltFleet.machines.left', "{0} left", formatRemaining(machine.expiresAt - now)) : undefined),
				detailTip: machine.error ?? (machine.expiresAt ? localize('voltFleet.machines.leftTip', "It is terminated when this runs out") : undefined),
				meters: this.meters(machine),
				columns: this.columns(machine, now),
				actions: this.machineActions(machine),
			},
			clock: { status: state, clock: formatRunDuration(now - start), clockTip: localize('voltFleet.machines.upSince', "Up since {0}", new Date(start).toLocaleString()) },
			open: () => this.select(machine.id),
		};
	}

	private meters(machine: ICloudMachine): IFleetLine['meters'] {
		const load = this.loads.get(machine.id);
		return [
			...(load?.cpu !== undefined ? [{ label: localize('voltFleet.machines.cpu', "CPU"), fraction: load.cpu, tip: localize('voltFleet.machines.cpuTip', "CPU {0}", this.cpuText(load)) }] : []),
			...(load?.memory !== undefined ? [{ label: localize('voltFleet.machines.mem', "Mem"), fraction: load.memory, tip: localize('voltFleet.machines.memTip', "Memory {0}", this.memoryText(load)) }] : []),
		];
	}

	private cpuText(load: IFleetMachineLoad): string {
		return `${Math.round((load.cpu ?? 0) * 100)}%`;
	}

	private memoryText(load: IFleetMachineLoad): string {
		return localize('voltFleet.machines.memoryOf', "{0} of {1} GB", (load.memoryUsedGb ?? 0).toFixed(1), (load.memoryTotalGb ?? 0).toFixed(1));
	}

	private endedRow(machine: ICloudMachine, now: number): IMachineRow {
		const state = machineStateLabel(machine.state, machine.via);
		const duration = formatRunDuration(machineRunEnd(machine, now) - machineRunStart(machine));
		return {
			id: machine.id,
			line: {
				tone: machineTone(machine.state),
				state,
				title: machineLabel(machine),
				titleTip: machine.name === machineLabel(machine) ? undefined : machine.name,
				detail: machine.error ?? new Date(machineRunStart(machine)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
				detailTip: machine.error ?? localize('voltFleet.machines.launchedTip', "Launched"),
				columns: this.columns(machine, now),
				actions: this.machineActions(machine),
			},
			clock: { status: state, clock: duration, clockTip: localize('voltFleet.machines.durationTip', "Ran for {0}", duration) },
			open: () => this.select(machine.id),
		};
	}

	private computerRow(machine: ICloudMachine): IMachineRow {
		const state = machineStateLabel(machine.state, machine.via);
		const open = isMachineUsable(machine.state) ? () => void this.open(machine) : undefined;
		return {
			id: machine.id,
			line: {
				tone: machineTone(machine.state),
				state,
				title: machine.name,
				detail: localize('voltFleet.machines.yourComputer', "Your computer · no cost"),
				meters: this.meters(machine),
				actions: open ? [{ icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), run: open }] : undefined,
			},
			clock: { status: state },
			open,
		};
	}

	/** What can be done with a cloud machine: a row's hover icons and the panel's buttons. */
	private machineActions(machine: ICloudMachine): (IFleetLineAction & IFleetPanelAction)[] {
		const actions: (IFleetLineAction & IFleetPanelAction)[] = [];
		const busy = this.busy.has(machine.id);
		if (isEndedMachine(machine.state)) {
			const type = machine.provider === 'aws' ? machine.instanceType : undefined;
			if (type && !busy) {
				actions.push({ id: 'again', icon: Codicon.debugRerun, label: localize('voltFleet.machines.launchAgain', "Launch Again"), tip: localize('voltFleet.machines.launchAgainTip', "Launch a new {0}", type), run: () => void this.launchAgain(machine, type) });
			}
			return actions;
		}
		const usable = isMachineUsable(machine.state);
		// A Volt Relay machine has no window: it only takes Run on tasks.
		if (usable && machine.via !== 'relay') {
			actions.push({ id: 'window', icon: Codicon.linkExternal, label: localize('voltFleet.machines.openWindow', "Open Window"), tip: localize('voltFleet.machines.openWindowTip', "Open a window connected to this machine"), run: () => void this.open(machine) });
		}
		if (usable && machine.desktop) {
			actions.push({ id: 'desktop', icon: Codicon.vm, label: localize('voltFleet.machines.openDesktop', "Open Desktop"), tip: localize('voltFleet.machines.openDesktopTip', "See and control this machine's desktop in the browser (TailRemote). Needs Tailscale connected on this computer, on the same tailnet"), run: () => void this.openDesktop(machine) });
		}
		if (machine.state !== 'terminating' && !busy) {
			actions.push({ id: 'remove', icon: Codicon.trash, label: localize('voltFleet.machines.removeEllipsis', "Remove…"), tip: localize('voltFleet.machines.removeTip', "Bring its work here if you want it, then terminate it"), run: () => void this.remove(machine) });
		}
		return actions;
	}

	/** The chats that ran on a machine, for the details panel. */
	private chatRows(machine: ICloudMachine): IMachineRow[] {
		const row = (id: string, title: string, clock: IFleetLineClock, open: () => void): IMachineRow => ({
			id, clock, open,
			line: { icon: Codicon.comment, state: localize('voltFleet.machines.chat', "Chat"), title },
		});
		const chats = (machine.chats ?? []).map(chat => row(`${machine.id}/chat/${chat.id}`, chat.title || localize('voltFleet.machines.untitledChat', "Untitled chat"), {
			status: chat.broughtHomeAt ? localize('voltFleet.machines.onThisMac', "On this Mac") : undefined,
			clock: fromNow(chat.updatedAt, true),
			clockTip: new Date(chat.updatedAt).toLocaleString(),
		}, () => void this.openChat(machine, chat)));
		const launchedFrom = machine.chatId;
		if (!chats.length && launchedFrom && this.host.hasChat(launchedFrom)) {
			// Nothing recorded on the machine, but the chat it was launched for is still here.
			chats.push(row(`${machine.id}/from`, localize('voltFleet.machines.launchChat', "Chat it was launched from"), {}, () => this.host.openChat(launchedFrom)));
		}
		return chats;
	}

	//#endregion

	//#region Details

	/** Shows or hides the panel; the rows beside it take the room that is left. */
	private showDetail(show: boolean): void {
		if (this.detail.el.classList.contains('shown') !== show) {
			this.detail.el.classList.toggle('shown', show);
			this.layout();
		}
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
		const facts = this.facts(machine, now);
		const load = this.loads.get(machine.id);
		const chats = this.chatRows(machine);
		const actions = this.machineActions(machine);
		const state = machineStateLabel(machine.state, machine.via);
		const shown = JSON.stringify([machine.id, machineLabel(machine), state, facts, load, chats.length, actions.map(action => action.id)]);
		if (shown !== d.shown) {
			d.shown = shown;
			d.store.clear();
			clearNode(d.mark);
			d.mark.appendChild(createAwsIcon(16));
			d.name.textContent = machineLabel(machine);
			setAgentTooltip(d.name, machine.name === machineLabel(machine) ? undefined : machine.name);
			d.state.textContent = state;
			d.state.className = `state ${machineTone(machine.state)}`;
			setAgentTooltip(d.state, machine.error);

			appendFleetActions(d.actions, d.store, this.contextViewService, actions);
			d.actions.style.display = actions.length ? '' : 'none';

			clearNode(d.facts);
			for (const fact of facts) {
				if (!fact.value) {
					continue;
				}
				const value = appendFleetProp(d.facts, fact.icon, fact.label);
				const text = append(value, $(`span.volt-fleet-detail-text${fact.bad ? '.bad' : ''}`));
				text.textContent = fact.value;
				setAgentTooltip(text, fact.value);
				if (fact.copy) {
					this.copyButton(value, fact.label, fact.value, d.store);
				}
			}
			if (load?.cpu !== undefined) {
				appendFleetMeter(d.facts, Codicon.dashboard, localize('voltFleet.machines.cpu', "CPU"), load.cpu, this.cpuText(load));
			}
			if (load?.memory !== undefined) {
				appendFleetMeter(d.facts, Codicon.chip, localize('voltFleet.machines.memory', "Memory"), load.memory, this.memoryText(load));
			}
			clearNode(d.chatsTitle);
			appendFleetSection(d.chatsTitle, localize('voltFleet.machines.chats', "Chats"), chats.length ? String(chats.length) : localize('voltFleet.machines.noChatsShort', "none recorded"));
		}
		d.chats.setRows(chats, chats);
		this.showDetail(true);
	}

	/** A small button after an id or a host name: copies it, and shows a check for a moment. */
	private copyButton(parent: HTMLElement, label: string, value: string, store: DisposableStore): void {
		const button = append(parent, $('button.volt-customize-icon-button.volt-fleet-detail-copy')) as HTMLButtonElement;
		button.type = 'button';
		const title = localize('voltFleet.machines.copy', "Copy {0}", label);
		button.setAttribute('aria-label', title);
		setAgentTooltip(button, title);
		button.appendChild(renderIcon(Codicon.copy));
		const reset = store.add(new RunOnceScheduler(() => {
			clearNode(button);
			button.appendChild(renderIcon(Codicon.copy));
		}, COPIED_MS));
		store.add(addDisposableListener(button, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			void this.clipboard.writeText(value).then(() => {
				clearNode(button);
				button.appendChild(renderIcon(Codicon.check));
				reset.schedule();
			});
		}));
	}

	private facts(machine: ICloudMachine, now: number): IFact[] {
		const ended = isEndedMachine(machine.state);
		const start = machineRunStart(machine);
		const duration = formatRunDuration(machineRunEnd(machine, now) - start);
		const cost = machineRunCost(machine, now);
		return [
			{ icon: Codicon.error, label: localize('voltFleet.machines.fact.error', "Error"), value: machine.error, bad: true },
			{ icon: Codicon.vm, label: localize('voltFleet.machines.fact.type', "Type"), value: [machine.instanceType, this.sizeText(machine)].filter(Boolean).join(' · ') },
			{ icon: Codicon.globe, label: localize('voltFleet.machines.fact.region', "Region"), value: machine.region },
			{ icon: Codicon.plug, label: localize('voltFleet.machines.fact.connection', "Connection"), value: machine.via ? connectViaLabel(machine.via) : undefined },
			{ icon: Codicon.calendar, label: localize('voltFleet.machines.fact.launched', "Launched"), value: new Date(start).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) },
			{ icon: Codicon.clock, label: ended ? localize('voltFleet.machines.fact.ranFor', "Ran for") : localize('voltFleet.machines.fact.runningFor', "Running for"), value: duration },
			{ icon: Codicon.watch, label: localize('voltFleet.machines.fact.timeLeft', "Time left"), value: !ended && machine.expiresAt ? formatRemaining(machine.expiresAt - now) : undefined },
			{ icon: Codicon.tag, label: localize('voltFleet.machines.fact.price', "Price"), value: formatHourly(machine.pricePerHour) },
			{ icon: Codicon.creditCard, label: localize('voltFleet.machines.fact.cost', "Estimated cost"), value: cost.usd === undefined ? undefined : formatUsd(cost.usd) },
			{ icon: Codicon.symbolNumeric, label: localize('voltFleet.machines.fact.instance', "Instance ID"), value: machine.instanceId, copy: true },
			{ icon: Codicon.server, label: localize('voltFleet.machines.fact.host', "Host name"), value: machine.tailnetHost, copy: true },
			{ icon: Codicon.deviceDesktop, label: localize('voltFleet.machines.fact.desktop', "Desktop view"), value: machine.desktop ? localize('voltFleet.machines.fact.desktopOn', "TailRemote, on your tailnet") : undefined },
		];
	}

	//#endregion

	//#region Actions

	private async openChat(machine: ICloudMachine, chat: ICloudMachineChat): Promise<void> {
		try {
			await this.machines.openMachineChat(machine.id, chat.id);
		} catch (error) {
			this.notifications.error(toErrorMessage(error));
		}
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

	/** The service asks first here too. */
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
		const hourly = formatHourly(machine.pricePerHour);
		const { confirmed } = await this.dialogs.confirm({
			message: localize('voltFleet.machines.launchConfirm', "Launch {0} again?", label),
			detail: hourly
				? localize('voltFleet.machines.launchDetail', "A new machine starts in your AWS account. It costs about {0} until it is terminated or expires.", hourly)
				: localize('voltFleet.machines.launchDetailNoPrice', "A new machine starts in your AWS account. AWS bills it by the hour until it is terminated or expires."),
			primaryButton: localize('voltFleet.machines.launch', "Launch"),
		});
		if (!confirmed) {
			return;
		}
		await this.during(machine.id, async () => {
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

	//#endregion
}

function rowAriaLabel(row: IMachineRow): string {
	return [row.line.title, row.clock.status, row.line.detail, ...(row.line.columns ?? []).map(column => column.text), row.clock.clock].filter(Boolean).join(', ');
}
