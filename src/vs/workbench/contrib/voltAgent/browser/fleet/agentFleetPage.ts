/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import '../media/agentFleetPage.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { fromNow } from '../../../../../base/common/date.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { FLEET_AGENTS_GROUPS, FleetAgentsChip, FleetAgentsGroup, FleetAgentsView, fleetChipsMatch, fleetFinishedSince, fleetViewShows, IFleetRowFacts, parseFleetAgentsView, parseFleetGroups, startOfDay } from '../../../../services/voltRuntime/common/audit/fleetAgentsView.js';
import { FleetBoardState, IFleetBoardRow, IFleetOverlap, isWorkingFleetState, overlapsByChat } from '../../../../services/voltRuntime/common/audit/fleetBoard.js';
import { fleetProcessCounts, fleetProcessQuietMs, fleetStats, IFleetProcess, IFleetStats, isFleetProcessLive } from '../../../../services/voltRuntime/common/audit/fleetProcesses.js';
import { buildFleetQueue, buildFleetTasks, fleetMatches, IFleetQueueRow, IFleetTaskRow } from '../../../../services/voltRuntime/common/audit/fleetTasks.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { formatElapsed } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { INeedsYouItem, INeedsYouOption, NeedsYouKind, waitText } from '../../../../services/voltRuntime/common/audit/needsYou.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { createHomeChatBubbleIcon, createHomeChatsIcon, createHomeStatusIcon } from '../home/agentHomeIcons.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltCrumb, IVoltCrumbChoice, IVoltCrumbSource } from '../chrome/voltBreadcrumbs.js';
import { agentPageChoices, agentPageCrumb } from '../chrome/voltPageCrumbs.js';
import { FleetIssueCrumbs } from '../tickets/agentFleetIssueCrumbs.js';
import { AgentFleetIssues } from '../tickets/agentFleetIssues.js';
import { IAgentTicketPageTarget } from '../tickets/agentTicketPageInput.js';
import { IAgentTicketService } from '../tickets/agentTicketService.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { IAgentFleetBoardService } from './agentFleetBoardService.js';
import { AgentFleetMachines } from './agentFleetMachines.js';
import { AGENT_FLEET_PAGE_EDITOR_ID } from './agentFleetPageInput.js';
import { IProcessActions, IProcessRow, processClock, ProcessDetailPanel, processIcon, processKindLabel, processStateLabel, processStopLabel, processTone, urlLabel } from './agentFleetProcessDetail.js';
import { IAgentFleetProcessesService } from './agentFleetProcesses.js';
import { createFleetGroup, createFleetSearch, createFleetToolButton, FleetLineList, FleetLineTone, IFleetGroup, IFleetSearch, IFleetLineAction, IFleetLineButton } from './agentFleetRows.js';
import { FleetAskPanel } from './fleetAskPanel.js';
import { createFleetBar, createFleetChipBar, createFleetStatStrip, createFleetViewTabs, IFleetChipBar, IFleetStatStrip, IFleetViewTabs } from './fleetKit.js';

/** Agents: what the chats are doing. Issues (`tickets`): where work starts and how far each ticket got. Machines: the cloud machines Volt launched and what they cost. */
type FleetTab = 'agents' | 'tickets' | 'machines';
/** Waits and "5 min ago" move on while the page is open. */
const CLOCK_MS = 30_000;
/** The tab Fleet was last left on. */
const FLEET_TAB_KEY = 'volt.fleet.tab';
/** The Agents tab's view, and the groups folded in it. */
const AGENTS_VIEW_KEY = 'volt.fleet.agents.view';
const AGENTS_FOLDED_KEY = 'volt.fleet.agents.folded';
/** Running clocks and countdowns. */
const TICK_MS = 1_000;
/** The open row's output is read again this often while it runs. */
const TAIL_MS = 2_000;
/** A question with more options than this is answered in its chat: they would not fit on its row. */
const MAX_ROW_OPTIONS = 3;

type AgentsStat = 'working' | 'needs' | 'background' | 'finished' | 'changed';

const untitled = () => localize('voltFleet.untitled', "Untitled chat");

function kindLabel(item: INeedsYouItem): string {
	switch (item.kind) {
		case 'approval': return localize('voltFleet.kind.approval', "Approval");
		case 'question': return localize('voltFleet.kind.question', "Question");
		case 'failed': return item.interrupted ? localize('voltFleet.kind.interrupted', "Interrupted") : localize('voltFleet.kind.failed', "Failed");
	}
}

function kindIcon(kind: NeedsYouKind): ThemeIcon {
	switch (kind) {
		case 'approval': return Codicon.shield;
		case 'question': return Codicon.question;
		case 'failed': return Codicon.error;
	}
}

/** What a row says when the request itself is not at hand. */
function fallbackDetail(item: INeedsYouItem): string {
	switch (item.kind) {
		case 'approval': return localize('voltFleet.detail.approval', "Waiting for your approval");
		case 'question': return localize('voltFleet.detail.question', "Waiting for your answer");
		case 'failed': return item.interrupted ? localize('voltFleet.detail.interrupted', "The last run was interrupted") : localize('voltFleet.detail.failed', "The last run failed");
	}
}

function stateLabel(state: FleetBoardState): string {
	switch (state) {
		case 'working': return localize('voltFleet.state.working', "Working");
		case 'starting': return localize('voltFleet.state.starting', "Starting");
		case 'stopping': return localize('voltFleet.state.stopping', "Stopping");
		case 'needsInput': return localize('voltFleet.state.needsInput', "Needs input");
		case 'delegating': return localize('voltFleet.state.delegating', "Subagents working");
		case 'queued': return localize('voltFleet.state.queued', "Queued");
		case 'paused': return localize('voltFleet.state.paused', "Paused");
		case 'blocked': return localize('voltFleet.state.blocked', "Getting ready");
		case 'moving': return localize('voltFleet.state.moving', "Moving");
		case 'limited': return localize('voltFleet.state.limited', "At usage limit");
		case 'failed': return localize('voltFleet.state.failed', "Failed");
		case 'interrupted': return localize('voltFleet.state.interrupted', "Interrupted");
		case 'idle': return localize('voltFleet.state.idle', "Idle");
	}
}

function stateIcon(state: FleetBoardState): ThemeIcon {
	switch (state) {
		case 'working':
		case 'starting':
		case 'stopping':
		case 'delegating':
		case 'moving':
			return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'needsInput': return Codicon.question;
		case 'queued': return Codicon.clock;
		case 'paused': return Codicon.debugPause;
		case 'blocked': return Codicon.sync;
		case 'limited': return Codicon.watch;
		case 'failed': return Codicon.error;
		case 'interrupted': return Codicon.debugDisconnect;
		case 'idle': return Codicon.circleOutline;
	}
}

function stateTone(state: FleetBoardState): FleetLineTone {
	if (isWorkingFleetState(state)) {
		return 'active';
	}
	switch (state) {
		case 'needsInput':
		case 'limited':
			return 'warn';
		case 'failed': return 'bad';
		default: return 'muted';
	}
}

function taskIcon(row: IFleetTaskRow): ThemeIcon {
	switch (row.state) {
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'waiting': return Codicon.bell;
		case 'queued': return Codicon.clock;
		case 'completed': return Codicon.passFilled;
		case 'failed': return Codicon.error;
		case 'cancelled': return Codicon.circleSlash;
		case 'interrupted': return Codicon.debugDisconnect;
	}
}

function taskTone(row: IFleetTaskRow): FleetLineTone {
	switch (row.state) {
		case 'running': return 'active';
		case 'waiting': return 'warn';
		case 'completed': return 'good';
		case 'failed': return 'bad';
		default: return 'muted';
	}
}

function chatNames(chats: readonly { readonly title: string }[]): string {
	const names = chats.map(chat => `"${chat.title || untitled()}"`);
	return names.length > 1 ? localize('voltFleet.overlap.and', "{0} and {1}", names.slice(0, -1).join(', '), names[names.length - 1]) : names[0] ?? '';
}

function folderName(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** One overlap as a sentence naming the chats and the files. */
function overlapText(overlap: IFleetOverlap): string {
	if (overlap.kind === 'sameCheckout') {
		return localize('voltFleet.overlap.sameCheckout', "{0} are working in the same checkout ({1}): their edits land in the same files.", chatNames(overlap.chats), folderName(overlap.path));
	}
	const files = overlap.more
		? localize('voltFleet.overlap.filesMore', "{0} and {1} more", overlap.files.join(', '), overlap.more)
		: overlap.files.join(', ');
	return localize('voltFleet.overlap.sameFile', "{0} and {1} both changed {2}: merging the two will conflict there.", chatNames(overlap.sides[0]), chatNames(overlap.sides[1]), files);
}

function filesText(files: number | undefined): string {
	return !files ? '' : files === 1 ? localize('voltFleet.changedOne', "1 file") : localize('voltFleet.changedMany', "{0} files", files);
}

/** 0 to 1 for a process's hairline: how far a job says it is, or how much of a timer's wait has passed. */
function processFraction(process: IFleetProcess, now: number): number | undefined {
	if (!isFleetProcessLive(process.state)) {
		return undefined;
	}
	if (process.state === 'scheduled' && process.nextAt !== undefined && process.waitFrom !== undefined) {
		return Math.min(1, Math.max(0, (now - process.waitFrom) / Math.max(1, process.nextAt - process.waitFrom)));
	}
	return process.progress;
}

interface IAgentRow {
	readonly row: IFleetBoardRow;
	/** The overlaps this chat is part of, one sentence each. */
	readonly warning: string | undefined;
	/** Its background processes that run now. */
	readonly processes: number;
}

interface ITaskItem {
	readonly task: IFleetTaskRow;
	/** The chat that started it. */
	readonly parent: string;
}

interface IQueueItem {
	readonly entry: IFleetQueueRow;
	readonly chat: string;
}

function queueStateLabel(entry: IFleetQueueRow): string {
	return entry.held ? localize('voltFleet.queue.held', "Editing")
		: entry.position > 1 ? localize('voltFleet.queue.position', "{0} of {1}", entry.position, entry.of)
			: entry.paused ? localize('voltFleet.queue.paused', "Paused")
				: localize('voltFleet.queue.next', "Next");
}

/**
 * Fleet: the control panel for everything the user's agents are doing. One header row holds the
 * tabs (Issues, Agents, Machines). The Agents tab is a bar (views, search, stop everything), a
 * strip of numbers that each lead to their view, one-click filters, then the groups across the
 * page: what waits on the user ("Needs you", answerable in place), every chat ("Agents", with a
 * warning where chats step on each other), every subagent any chat started ("Subagents"), every
 * message waiting in a chat's queue ("Queue": send it now or drop it) and what runs without an
 * agent's turn ("Background": terminals, builds, watched jobs, timers, each opening to its output,
 * a finished one staying until looked at). A group with nothing in it is left out. Opened from the
 * sidebar footer.
 */
export class AgentFleetPage extends EditorPane implements IVoltCrumbSource {

	static readonly ID = AGENT_FLEET_PAGE_EDITOR_ID;

	private readonly _onDidChangeCrumbs = this._register(new Emitter<void>());
	readonly onDidChangeCrumbs = this._onDidChangeCrumbs.event;

	private rootEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private scroll!: DomScrollableElement;
	private syncedEl!: HTMLElement;
	private refreshButton!: HTMLButtonElement;

	private views!: IFleetViewTabs<FleetAgentsView>;
	private stats!: IFleetStatStrip<AgentsStat>;
	private chipBar!: IFleetChipBar<FleetAgentsChip>;
	/** One search in the header for every tab: it narrows whichever tab shows, and the other tabs' counts say what matches there. */
	private search!: IFleetSearch;
	/** What the Agents tab's search matched, as last painted. */
	private agentsMatchCount = 0;
	private stopAgentsButton!: HTMLElement;
	private stopBackgroundButton!: HTMLElement;
	private clearFinished!: HTMLElement;
	private emptyEl!: HTMLElement;
	private readonly groups = new Map<FleetAgentsGroup, IFleetGroup>();
	private needsList!: FleetLineList<INeedsYouItem>;
	private agentsList!: FleetLineList<IAgentRow>;
	private taskList!: FleetLineList<ITaskItem>;
	private queueList!: FleetLineList<IQueueItem>;
	private processList!: FleetLineList<IProcessRow>;
	private query = '';
	private view: FleetAgentsView;
	private readonly chips = new Set<FleetAgentsChip>();
	private readonly folded: Set<FleetAgentsGroup>;

	private issues: AgentFleetIssues | undefined;
	private issueCrumbs: FleetIssueCrumbs | undefined;
	/** The Machines tab; undefined where there are no cloud machines (the browser workbench). */
	private machines: AgentFleetMachines | undefined;
	private ask: FleetAskPanel | undefined;
	private askButton!: HTMLButtonElement;
	private readonly fleetStorage: IStorageService;
	/** Which tab the page shows. */
	private tab: FleetTab = 'agents';
	/** The user picked a tab on this page: the default no longer moves it. */
	private tabPicked = false;
	private readonly tabButtons = new Map<FleetTab, { readonly chip: HTMLButtonElement; readonly count: HTMLElement }>();
	private tabIndicator!: HTMLElement;
	private lastDimension: Dimension | undefined;
	/** What the bulk actions act on, as last painted. */
	private workingIds: string[] = [];
	private runningProcessIds: string[] = [];
	private shown = false;
	private processDetail: ProcessDetailPanel | undefined;
	/** The background row opened to its details. */
	private expandedId: string | undefined;

	private readonly store = this._register(new DisposableStore());
	private readonly watching = this._register(new MutableDisposable());
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 0));
	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint();
		this.clock.schedule();
	}, CLOCK_MS));
	private readonly ticker = this._register(new RunOnceScheduler(() => {
		const now = Date.now();
		if (this.tab === 'agents') {
			this.processList.tick(now);
			this.processDetail?.tick(now);
			this.agentsList.tick(now);
			this.taskList.tick(now);
		}
		this.ticker.schedule();
	}, TICK_MS));
	private readonly tailReader = this._register(new RunOnceScheduler(() => this.readTail(), TAIL_MS));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentFleetBoardService private readonly board: IAgentFleetBoardService,
		@IAgentFleetProcessesService private readonly processes: IAgentFleetProcessesService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly opener: IOpenerService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentCloudMachinesService private readonly cloudMachines: IAgentCloudMachinesService,
		@IVoltSessionContextService private readonly session: IVoltSessionContextService,
	) {
		super(AgentFleetPage.ID, group, telemetryService, themeService, storageService);
		this.fleetStorage = storageService;
		this.view = parseFleetAgentsView(storageService.get(AGENTS_VIEW_KEY, StorageScope.PROFILE));
		this.folded = parseFleetGroups(storageService.get(AGENTS_FOLDED_KEY, StorageScope.PROFILE));
		const changed = () => {
			if (this.shown) {
				this.repaint.schedule();
			}
		};
		this._register(this.board.onDidChange(changed));
		this._register(this.processes.onDidChange(changed));
		// Subagents and queues are the orchestrator's: the board's own events do not cover every change to them.
		this._register(this.orchestrator.onDidChange(changed));
		this._register(this.orchestrator.onDidChangeTasks(changed));
		this._register(this.session.onDidChangeActiveProject(changed));
		// The Machines tab's count.
		this._register(this.cloudMachines.onDidChange(changed));
	}

	protected override createEditor(parent: HTMLElement): void {
		this.rootEl = append(parent, $('.volt-customize-root.volt-fleet-page'));
		this.rootEl.tabIndex = -1;
		const main = append(this.rootEl, $('.volt-customize-main'));
		const page = append(main, $('.volt-customize'));
		const ticketsAvailable = !!this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentTicketService));
		const machinesAvailable = this.cloudMachines.available;
		this.createHeader(page, ticketsAvailable, machinesAvailable);

		// What stays in view above each tab's rows: its bar, its numbers and its filters.
		this.createAgentsTop(append(page, $('.volt-fleet-tab-top.agents')));
		const machinesTop = append(page, $('.volt-fleet-tab-top.machines'));

		// Where work starts: every ticket by where it stands, Linear-style, edge to edge under the tabs.
		if (ticketsAvailable) {
			const issuesHost = append(page, $('.volt-fleet-issues-host'));
			this.issues = this._register(this.instantiationService.createInstance(AgentFleetIssues, issuesHost));
			this._register(this.issues.onDidChangeCounts(() => this.paintTabs()));
			this._register(this.issues.onDidChangePlace(() => this._onDidChangeCrumbs.fire()));
			this.issueCrumbs = this.instantiationService.createInstance(FleetIssueCrumbs, this.issues);
			// The Tracker tab's filter row has its own search: what it holds is the page's query too.
			this._register(this.issues.onDidChangeQuery(query => {
				if (this.search.value.trim() !== query) {
					this.search.value = query;
				}
			}));
			// Which trackers the Issues tab shows, at the header's right end (that tab only).
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- the header is built by the page's template
			const platforms = page.querySelector<HTMLElement>('.volt-fleet-platforms');
			if (platforms) {
				this.issues.attachPlatformPicker(platforms);
			}
		}

		// The rows scroll; the details of the picked one stay beside them.
		const content = append(page, $('.volt-fleet-content'));
		this.bodyEl = $('.volt-customize-body');
		this.scroll = this._register(createAgentScrollable(this.bodyEl));
		append(content, this.scroll.getDomNode()).classList.add('volt-customize-scroll');
		this.createAgentsGroups(append(this.bodyEl, $('.volt-fleet-tab-rows.agents')), content);
		if (machinesAvailable) {
			this.machines = this._register(this.instantiationService.createInstance(AgentFleetMachines, { top: machinesTop, rows: append(this.bodyEl, $('.volt-fleet-tab-rows.machines')), detail: content }, {
				hasChat: chatId => !!this.history.get(chatId),
				openChat: chatId => this.openChat(chatId),
			}));
			this._register(this.machines.onDidPaint(() => this.scroll.scanDomNode()));
		}

		// Cmd/Ctrl+F or / anywhere on the page goes to the header's search; the Tracker tab handles its own keys.
		this._register(addDisposableListener(this.rootEl, EventType.KEY_DOWN, e => {
			const target = e.target as HTMLElement | null;
			const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || !!target?.isContentEditable;
			if (this.tab !== 'tickets' && (((e.metaKey || e.ctrlKey) && e.key === 'f') || (e.key === '/' && !typing))) {
				EventHelper.stop(e, true);
				this.search.focus();
			}
		}));

		this.ask = this._register(this.instantiationService.createInstance(FleetAskPanel, this.rootEl, this.group));
		const syncAsk = () => {
			this.askButton.classList.toggle('open', !!this.ask?.isOpen);
			this.askButton.setAttribute('aria-pressed', String(!!this.ask?.isOpen));
		};
		// The page beside the panel got wider or narrower: its lists take the new width.
		this._register(this.ask.onDidChangeLayout(() => {
			syncAsk();
			this.relayout();
		}));
		syncAsk();
		this.applyTab();
		this.paint();
	}

	/** One row: the page's name, its tabs with their counts, when it was read, refresh and Ask. */
	private createHeader(page: HTMLElement, ticketsAvailable: boolean, machinesAvailable: boolean): void {
		const header = append(page, $('.volt-customize-header-area'));
		const top = append(header, $('.volt-customize-top.volt-fleet-top'));
		append(top, $('h2.volt-fleet-title')).textContent = localize('voltFleet.title', "Fleet");
		this.syncedEl = append(top, $('span.volt-fleet-synced'));
		this.search = createFleetSearch(append(top, $('.volt-fleet-header-search')), this.store, this.contextViewService, {
			placeholder: localize('voltFleet.search', "Search Fleet"),
			ariaLabel: localize('voltFleet.searchAria', "Search issues, agents and machines"),
			onChange: query => this.setQuery(query),
		});
		// Down or Enter goes to the shown tab's rows.
		this._register(addDisposableListener(this.search.inputElement, EventType.KEY_DOWN, e => {
			if ((e.key === 'ArrowDown' || e.key === 'Enter') && this.tab === 'tickets' && this.issues) {
				EventHelper.stop(e, true);
				this.issues.focus();
			}
		}));
		this.refreshButton = append(top, $('button.volt-customize-icon-button')) as HTMLButtonElement;
		this.refreshButton.type = 'button';
		this.refreshButton.setAttribute('aria-label', localize('voltFleet.refresh', "Refresh"));
		setAgentTooltip(this.refreshButton, localize('voltFleet.refreshTip', "Read every chat's background work and each checkout's changed files again"));
		this._register(addDisposableListener(this.refreshButton, EventType.CLICK, () => {
			this.processes.rescan();
			void this.board.refresh(true);
			void this.machines?.refresh();
			this.paintHeader();
		}));
		// A chat about the fleet, on the page's right edge (every tab).
		this.askButton = append(top, $('button.volt-customize-icon-button.volt-fleet-ask-toggle')) as HTMLButtonElement;
		this.askButton.type = 'button';
		this.askButton.setAttribute('aria-label', localize('voltFleet.ask', "Ask about the Fleet"));
		this.askButton.appendChild(createHomeChatBubbleIcon());
		setAgentTooltip(this.askButton, localize('voltFleet.ask', "Ask about the Fleet"));
		this._register(addDisposableListener(this.askButton, EventType.CLICK, () => this.ask?.toggle()));

		// Underlined tabs on the header's hairline. One bar slides under the shown tab.
		const tabsRow = append(header, $('.volt-fleet-tabs'));
		if (ticketsAvailable) {
			append(header, $('.volt-fleet-platforms'));
		}
		tabsRow.setAttribute('role', 'tablist');
		tabsRow.setAttribute('aria-label', localize('voltFleet.tabsAria', "Fleet"));
		this.tabIndicator = append(tabsRow, $('.volt-fleet-tabs-indicator'));
		this.tabIndicator.setAttribute('aria-hidden', 'true');
		// A tab's width follows its count, and is only known once the page shows.
		const tabsObserver = new (getWindow(tabsRow).ResizeObserver)(() => this.placeTabIndicator());
		this._register(toDisposable(() => tabsObserver.disconnect()));
		const tab = (id: FleetTab, label: string, icon: HTMLElement) => {
			const chip = append(tabsRow, $('button.volt-fleet-tabs-tab')) as HTMLButtonElement;
			tabsObserver.observe(chip);
			chip.type = 'button';
			chip.setAttribute('role', 'tab');
			chip.appendChild(icon);
			append(chip, $('span.label')).textContent = label;
			const count = append(chip, $('span.volt-fleet-tab-count'));
			this._register(addDisposableListener(chip, EventType.CLICK, () => {
				this.tabPicked = true;
				this.showTab(id);
			}));
			this.tabButtons.set(id, { chip, count });
		};
		if (ticketsAvailable) {
			tab('tickets', localize('voltFleet.tab.tracker', "Tracker"), createHomeStatusIcon());
		}
		tab('agents', localize('voltFleet.tab.agents', "Agents"), createHomeChatsIcon());
		if (machinesAvailable) {
			const icon = $('span.volt-fleet-tab-icon');
			icon.appendChild(renderIcon(Codicon.vm));
			tab('machines', localize('voltFleet.tab.machines', "Machines"), icon);
		}
		this.tab = this.defaultTab();
	}

	private createAgentsTop(parent: HTMLElement): void {
		const bar = createFleetBar(parent);
		this.views = createFleetViewTabs<FleetAgentsView>(bar.start, this.store, {
			views: [
				{ id: 'all', label: localize('voltFleet.view.all', "All") },
				{ id: 'needs', label: localize('voltFleet.needsYou', "Needs you") },
				{ id: 'working', label: localize('voltFleet.stat.working', "Working") },
				{ id: 'subagents', label: localize('voltFleet.subagents', "Subagents") },
				{ id: 'queue', label: localize('voltFleet.queue', "Queue") },
				{ id: 'background', label: localize('voltFleet.background', "Background") },
			],
			value: this.view,
			ariaLabel: localize('voltFleet.viewsAria', "What the Agents tab shows"),
			onChange: view => this.setView(view),
		});
		this.stopAgentsButton = createFleetToolButton(bar.end, this.store, Codicon.debugStop, localize('voltFleet.stopAll', "Stop All Agents"),
			localize('voltFleet.stopAllTip', "Stop every chat that is running a turn"), () => void this.stopAllAgents());
		this.stopBackgroundButton = createFleetToolButton(bar.end, this.store, Codicon.debugStop, localize('voltFleet.stopBackground', "Stop Background"),
			localize('voltFleet.stopBackgroundTip', "Stop every process running in the background (timers keep going)"), () => void this.stopAllBackground());

		this.stats = createFleetStatStrip<AgentsStat>(parent, this.store, {
			ariaLabel: localize('voltFleet.overview', "Overview"),
			cells: [
				{ id: 'working', label: localize('voltFleet.stat.working', "Working") },
				{ id: 'needs', label: localize('voltFleet.stat.needsYou', "Needs you") },
				{ id: 'background', label: localize('voltFleet.stat.background', "Background") },
				{ id: 'finished', label: localize('voltFleet.stat.finishedToday', "Finished today"), tooltip: localize('voltFleet.stat.finishedTodayTip', "Chats whose last run ended since midnight") },
				{ id: 'changed', label: localize('voltFleet.stat.changed', "Changed files"), tooltip: localize('voltFleet.stat.changedTip', "Uncommitted changed files. Shows the rows that have some.") },
			],
			onClick: id => this.openStat(id),
		});

		this.chipBar = createFleetChipBar<FleetAgentsChip>(parent, this.store, {
			ariaLabel: localize('voltFleet.chipsAria', "Filter the rows"),
			chips: [
				{ id: 'project', label: localize('voltFleet.chip.project', "This project"), icon: Codicon.folder, tooltip: localize('voltFleet.chip.projectTip', "Only what works in the open project") },
				{ id: 'changed', label: localize('voltFleet.chip.changed', "Has changes"), icon: Codicon.diffMultiple, tooltip: localize('voltFleet.chip.changedTip', "Only chats with uncommitted changed files, and what they run") },
				{ id: 'failed', label: localize('voltFleet.chip.failed', "Failed"), icon: Codicon.error, tooltip: localize('voltFleet.chip.failedTip', "Only what failed or was interrupted") },
			],
			onToggle: id => {
				if (!this.chips.delete(id)) {
					this.chips.add(id);
				}
				this.paint();
			},
			onClear: () => {
				this.chips.clear();
				this.paint();
			},
		});
	}

	private setView(view: FleetAgentsView): void {
		this.view = view;
		this.views.setValue(view);
		this.fleetStorage.store(AGENTS_VIEW_KEY, view, StorageScope.PROFILE, StorageTarget.USER);
		this.paint();
		// A group shown just now had no width while hidden.
		this.relayout();
		this.scroll.setScrollPosition({ scrollTop: 0 });
	}

	/** A number leads to the rows it counts. */
	private openStat(id: AgentsStat): void {
		if (id === 'changed') {
			this.chips.add('changed');
		}
		this.setView(id === 'finished' || id === 'changed' ? 'all' : id);
	}

	private createAgentsGroups(parent: HTMLElement, detailParent: HTMLElement): void {
		this.emptyEl = append(parent, $('.volt-fleet-empty'));
		const titles: Record<FleetAgentsGroup, string> = {
			needs: localize('voltFleet.needsYou', "Needs you"),
			agents: localize('voltFleet.agents', "Agents"),
			subagents: localize('voltFleet.subagents', "Subagents"),
			queue: localize('voltFleet.queue', "Queue"),
			background: localize('voltFleet.background', "Background"),
		};
		for (const id of FLEET_AGENTS_GROUPS) {
			const group = createFleetGroup(parent, this.store, {
				title: titles[id],
				folded: this.folded.has(id),
				onFold: folded => {
					if (folded) {
						this.folded.add(id);
					} else {
						this.folded.delete(id);
					}
					this.fleetStorage.store(AGENTS_FOLDED_KEY, JSON.stringify([...this.folded]), StorageScope.PROFILE, StorageTarget.USER);
					this.relayout();
				},
			});
			this.groups.set(id, group);
		}
		this.clearFinished = createFleetToolButton(this.groups.get('background')!.actions, this.store, Codicon.clearAll, localize('voltFleet.clearFinished', "Clear Finished"),
			localize('voltFleet.clearFinishedTip', "Take every finished process off this page"), () => this.dismissFinished());

		const host = (id: FleetAgentsGroup) => this.groups.get(id)!.host;
		this.createNeedsList(host('needs'));
		this.createAgentsList(host('agents'));
		this.createTaskList(host('subagents'));
		this.createQueueList(host('queue'));
		this.createProcessList(host('background'), detailParent);
	}

	private createNeedsList(host: HTMLElement): void {
		const buttons = (item: INeedsYouItem): IFleetLineButton[] => {
			const openChat: IFleetLineButton = { label: localize('voltFleet.openChat', "Open Chat"), icon: Codicon.commentDiscussion, kind: 'secondary', run: () => this.openChat(item.chatId) };
			const { requestId, questionId } = item;
			if (item.kind === 'approval' && requestId) {
				return [
					{ label: localize('voltFleet.deny', "Deny"), icon: Codicon.close, kind: 'outline', run: () => this.runtime.respondToAccessRequest(requestId, 'deny') },
					{ label: localize('voltFleet.allow', "Allow"), icon: Codicon.check, kind: 'secondary', run: () => this.runtime.respondToAccessRequest(requestId, 'allow') },
				];
			}
			if (item.kind === 'question' && requestId && questionId && item.options?.length && item.options.length <= MAX_ROW_OPTIONS) {
				return item.options.map((option): IFleetLineButton => ({ label: option.label, tip: option.label, kind: 'secondary', run: () => this.answer(item, requestId, questionId, option) }));
			}
			return [openChat];
		};
		this.needsList = this._register(this.instantiationService.createInstance(FleetLineList<INeedsYouItem>, host, {
			id: 'voltFleetNeedsYou',
			ariaLabel: localize('voltFleet.needsAria', "Chats waiting on you"),
			getId: item => item.key,
			getAriaLabel: item => `${kindLabel(item)}, ${item.title || untitled()}, ${item.project}, ${item.detail || fallbackDetail(item)}, ${waitText(item.since, Date.now())}`,
			open: item => this.openChat(item.chatId),
			describe: item => {
				const detail = item.detail || fallbackDetail(item);
				return {
					icon: kindIcon(item.kind),
					tone: item.kind === 'failed' ? 'bad' : 'warn',
					state: kindLabel(item),
					title: item.title || untitled(),
					detail,
					detailTip: detail,
					columns: [{ id: 'project', text: item.project, tip: item.project || undefined }],
					buttons: buttons(item),
				};
			},
			clock: (item, now) => ({
				status: kindLabel(item),
				clock: waitText(item.since, now),
				clockTip: localize('voltFleet.waitTip', "Waiting since {0}", new Date(item.since).toLocaleTimeString()),
			}),
		}));
	}

	private answer(item: INeedsYouItem, requestId: string, questionId: string, option: INeedsYouOption): void {
		const sent = this.runtime.respondToQuestions(requestId, { outcome: 'answered', answers: [{ questionId, optionIds: [option.id] }] });
		// Its turn ended: no agent waits for the answer any more, so the chat takes it as a message.
		if (!sent) {
			this.openChat(item.chatId);
		}
	}

	private createAgentsList(host: HTMLElement): void {
		this.agentsList = this._register(this.instantiationService.createInstance(FleetLineList<IAgentRow>, host, {
			id: 'voltFleetAgents',
			ariaLabel: localize('voltFleet.agentsAria', "Agents"),
			getId: element => element.row.id,
			getAriaLabel: element => [stateLabel(element.row.state), element.row.title || untitled(), element.row.task, element.row.project, element.row.branch, element.row.model, element.warning].filter(Boolean).join(', '),
			open: element => this.openChat(element.row.id),
			describe: ({ row, warning, processes }) => {
				const badges = [
					row.subagents ? { icon: Codicon.typeHierarchySub, count: row.subagents, tip: row.subagents === 1 ? localize('voltFleet.chip.subagent', "1 subagent at work") : localize('voltFleet.chip.subagents', "{0} subagents at work", row.subagents) } : undefined,
					row.queued ? { icon: Codicon.listOrdered, count: row.queued, tip: row.queued === 1 ? localize('voltFleet.chip.queuedOne', "1 message waiting in its queue") : localize('voltFleet.chip.queued', "{0} messages waiting in its queue", row.queued) } : undefined,
					processes ? { icon: Codicon.terminal, count: processes, tip: processes === 1 ? localize('voltFleet.chip.processOne', "1 background process running") : localize('voltFleet.chip.processes', "{0} background processes running", processes) } : undefined,
				];
				return {
					icon: stateIcon(row.state),
					tone: stateTone(row.state),
					state: stateLabel(row.state),
					title: row.title || untitled(),
					warning,
					detail: row.task || localize('voltFleet.noTask', "No prompt yet"),
					detailTip: row.task || undefined,
					badges: badges.filter(badge => badge !== undefined),
					columns: [
						{ id: 'changed', text: filesText(row.changed), tip: row.changed ? localize('voltFleet.changedTip', "Uncommitted changed files in {0}", row.checkout ?? '') : undefined },
						{ id: 'branch', text: row.branch ?? '', tip: row.branch ? `${row.branch}${row.checkout ? `\n${row.checkout}` : ''}` : undefined },
						{ id: 'project', text: row.project, tip: row.project || undefined },
						{ id: 'model', text: row.model ?? '', tip: row.model },
					],
					actions: isWorkingFleetState(row.state) && row.state !== 'stopping'
						? [{ icon: Codicon.debugStop, label: localize('voltFleet.stopAgent', "Stop This Agent"), run: () => void this.orchestrator.cancel(row.id) }]
						: undefined,
				};
			},
			clock: ({ row }, now) => {
				const working = isWorkingFleetState(row.state) && row.since !== undefined;
				return {
					status: row.state === 'idle' ? undefined : stateLabel(row.state),
					clock: working ? formatElapsed(now - row.since!) : row.at ? fromNow(row.at, true) : '',
					clockTip: working ? localize('voltFleet.startedTip', "Started {0}", new Date(row.since!).toLocaleTimeString())
						: row.at ? localize('voltFleet.activeTip', "Last active {0}", new Date(row.at).toLocaleString()) : undefined,
				};
			},
		}));
	}

	private createTaskList(host: HTMLElement): void {
		this.taskList = this._register(this.instantiationService.createInstance(FleetLineList<ITaskItem>, host, {
			id: 'voltFleetSubagents',
			ariaLabel: localize('voltFleet.subagentsAria', "Subagents"),
			getId: item => item.task.taskId,
			getAriaLabel: item => [item.task.title, item.task.stateLabel, item.parent, item.task.detail, item.task.modelLabel].filter(Boolean).join(', '),
			open: item => this.openChat(item.task.openable ? item.task.chatId : item.task.parentId),
			describe: ({ task, parent }) => ({
				icon: taskIcon(task),
				tone: taskTone(task),
				state: task.stateLabel,
				title: task.iteration ? localize('voltFleet.task.round', "{0} (round {1})", task.title, task.iteration) : task.title,
				detail: task.detail,
				detailTip: task.detail || undefined,
				columns: [
					{ id: 'cost', text: task.usd !== undefined && task.usd >= 0.005 ? `$${task.usd.toFixed(2)}` : '' },
					{ id: 'changed', text: filesText(task.files) },
					{ id: 'chat', text: parent, tip: localize('voltFleet.startedBy', "Started by {0}", parent) },
					{ id: 'model', text: task.modelLabel ?? task.kind ?? '', tip: task.modelLabel ?? task.kind },
				],
				actions: task.cancellable || task.stopsTurn
					? [{ icon: Codicon.debugStop, label: task.stopsTurn ? localize('voltFleet.task.stopTurn', "Stop (stops the turn that runs it)") : localize('voltFleet.task.stop', "Stop This Subagent"), run: () => this.stopTask(task) }]
					: undefined,
			}),
			clock: ({ task }, now) => ({
				status: task.stateLabel,
				clock: task.endedAt !== undefined ? fromNow(task.endedAt, true) : task.startedAt !== undefined ? formatElapsed(now - task.startedAt) : '',
				clockTip: task.endedAt !== undefined ? localize('voltFleet.endedAtTip', "Ended {0}", new Date(task.endedAt).toLocaleTimeString())
					: task.startedAt !== undefined ? localize('voltFleet.startedTip', "Started {0}", new Date(task.startedAt).toLocaleTimeString()) : undefined,
			}),
		}));
	}

	private createQueueList(host: HTMLElement): void {
		this.queueList = this._register(this.instantiationService.createInstance(FleetLineList<IQueueItem>, host, {
			id: 'voltFleetQueue',
			ariaLabel: localize('voltFleet.queueAria', "Queued messages"),
			getId: item => item.entry.id,
			getAriaLabel: item => localize('voltFleet.queueRowAria', "{0}, {1}, {2} of {3}", item.entry.text, item.chat, item.entry.position, item.entry.of),
			open: item => this.openChat(item.entry.chatId),
			describe: ({ entry, chat }) => {
				const actions: IFleetLineAction[] = [];
				if (!entry.held) {
					actions.push({ icon: Codicon.send, label: localize('voltFleet.queue.sendNow', "Send Now"), run: () => void this.sendNow(entry) });
				}
				actions.push({ icon: Codicon.trash, label: localize('voltFleet.queue.remove', "Remove from Queue"), run: () => void this.orchestrator.dispatch({ type: 'queue.remove', threadId: entry.chatId, itemId: entry.itemId }) });
				return {
					icon: entry.held ? Codicon.edit : entry.paused && entry.position === 1 ? Codicon.debugPause : Codicon.listOrdered,
					state: queueStateLabel(entry),
					title: entry.text || localize('voltFleet.queue.empty', "(an attachment)"),
					titleTip: entry.text || undefined,
					detail: entry.position > 1 ? undefined
						: entry.paused ? localize('voltFleet.queue.pausedTip', "The queue is paused")
							: entry.behindTurn ? localize('voltFleet.queue.behind', "Goes when the running turn ends") : undefined,
					columns: [{ id: 'chat', text: chat, tip: chat }],
					actions,
				};
			},
			clock: ({ entry }) => ({
				status: queueStateLabel(entry),
				clock: fromNow(entry.at, true),
				clockTip: localize('voltFleet.queue.queuedAt', "Queued {0}", new Date(entry.at).toLocaleTimeString()),
			}),
		}));
	}

	private createProcessList(host: HTMLElement, detailParent: HTMLElement): void {
		const actions: IProcessActions = {
			stop: process => void this.processes.stop(process.id),
			restart: process => void this.processes.restart(process.id),
			reveal: process => {
				this.seen(process);
				void this.processes.reveal(process.id);
			},
			dismiss: process => this.dismiss(process),
			fix: process => void this.askToFix(process),
			openChat: process => {
				this.seen(process);
				this.openChat(process.chatId);
			},
			openUrl: url => void this.opener.open(URI.parse(url)),
			copy: text => void this.clipboard.writeText(text),
			tail: id => this.processes.tail(id),
		};
		this.processDetail = this._register(new ProcessDetailPanel(detailParent, actions, () => {
			const id = this.expandedId;
			this.collapse();
			this.paint();
			this.processList.focus(id);
		}, this.contextViewService));
		this._register(addDisposableListener(host, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.expandedId) {
				EventHelper.stop(e, true);
				this.collapse();
				this.paint();
			}
		}));
		this.processList = this._register(this.instantiationService.createInstance(FleetLineList<IProcessRow>, host, {
			id: 'voltFleetBackground',
			ariaLabel: localize('voltFleet.backgroundAria', "Background processes"),
			getId: row => row.process.id,
			getAriaLabel: row => [processKindLabel(row.process.kind), row.process.title, processStateLabel(row.process), row.chat, row.process.line, processClock(row.process, Date.now())].filter(Boolean).join(', '),
			open: row => this.toggle(row.process.id),
			describe: ({ process, chat, canStop }) => {
				const live = isFleetProcessLive(process.state);
				const said = process.state === 'failed' ? process.error ?? process.line : process.line ?? process.note ?? process.error;
				const fallback = process.kind === 'timer' ? process.schedule : process.command !== process.title ? process.command : processKindLabel(process.kind);
				const address = live ? process.urls[0] : undefined;
				const rowActions: IFleetLineAction[] = [];
				if (canStop) {
					rowActions.push({ icon: Codicon.debugStop, label: process.kind === 'watch' ? localize('voltFleet.stopWatching', "Stop Watching (the job keeps running)") : processStopLabel(process), run: () => actions.stop(process) });
				}
				if (!live) {
					rowActions.push({ icon: Codicon.close, label: localize('voltFleet.dismiss', "Dismiss"), run: () => actions.dismiss(process) });
				}
				return {
					icon: processIcon(process),
					tone: processTone(process),
					state: processStateLabel(process),
					title: process.title,
					titleTip: process.command && process.command !== process.title ? process.command : undefined,
					// A finished one stays on the page until it was looked at.
					unseen: !live,
					detail: said || fallback,
					detailTip: said || undefined,
					link: address ? { label: urlLabel(address), tip: localize('voltFleet.openUrl', "Open {0}", address), run: () => actions.openUrl(address) } : undefined,
					columns: [{ id: 'chat', text: chat, tip: chat }],
					actions: rowActions,
				};
			},
			clock: ({ process }, now) => {
				const live = isFleetProcessLive(process.state);
				const quiet = fleetProcessQuietMs(process, now);
				return {
					status: live && process.progress !== undefined ? `${processStateLabel(process)} · ${Math.round(process.progress * 100)}%` : processStateLabel(process),
					clock: processClock(process, now),
					clockTip: live
						? localize('voltFleet.startedTip', "Started {0}", new Date(process.startedAt).toLocaleTimeString())
						: process.endedAt ? localize('voltFleet.endedTip', "Ran for {0}, ended {1}", formatElapsed(process.endedAt - process.startedAt), new Date(process.endedAt).toLocaleTimeString()) : undefined,
					fraction: processFraction(process, now),
					...(quiet !== undefined ? {
						quiet: localize('voltFleet.quiet', "quiet {0}", fromNow(now - quiet, false).replace(/ ago$/, '')),
						quietTip: localize('voltFleet.quietTip', "It printed nothing since {0}. It may be stuck, or waiting on something.", new Date(now - quiet).toLocaleTimeString()),
					} : {}),
				};
			},
		}));
	}

	//#region Actions on many

	private stopTask(task: IFleetTaskRow): void {
		if (task.stopsTurn) {
			// The harness owns its own subagents: stopping one stops the turn that runs it.
			void this.orchestrator.cancel(task.parentId, { cascade: 'turn' });
		} else {
			void this.orchestrator.dispatch({ type: 'task.cancel', taskId: task.taskId, reason: 'The user stopped it.' });
		}
	}

	private async sendNow(entry: IFleetQueueRow): Promise<void> {
		const thread = this.orchestrator.getThread(entry.chatId);
		const canSteer = !!thread?.active?.steerable || this.runtime.canSteer(entry.chatId);
		await this.orchestrator.dispatch({ type: 'queue.sendNow', threadId: entry.chatId, itemId: entry.itemId, canSteer });
	}

	private async stopAllAgents(): Promise<void> {
		const ids = [...this.workingIds];
		if (!ids.length) {
			return;
		}
		if (ids.length > 1) {
			const { confirmed } = await this.dialogs.confirm({
				message: localize('voltFleet.stopAllConfirm', "Stop {0} agents?", ids.length),
				detail: localize('voltFleet.stopAllDetail', "Every chat running a turn stops, with its subagents. Queued messages stay queued."),
				primaryButton: localize('voltFleet.stopAllButton', "Stop All"),
			});
			if (!confirmed) {
				return;
			}
		}
		await Promise.all(ids.map(id => this.orchestrator.cancel(id, { cascade: 'all' }).catch(() => undefined)));
	}

	private async stopAllBackground(): Promise<void> {
		const ids = [...this.runningProcessIds];
		if (!ids.length) {
			return;
		}
		if (ids.length > 1) {
			const { confirmed } = await this.dialogs.confirm({
				message: localize('voltFleet.stopBackgroundConfirm', "Stop {0} background processes?", ids.length),
				detail: localize('voltFleet.stopBackgroundDetail', "Dev servers, builds and watched jobs stop. Timers keep going."),
				primaryButton: localize('voltFleet.stopBackgroundButton', "Stop All"),
			});
			if (!confirmed) {
				return;
			}
		}
		await Promise.all(ids.map(id => this.processes.stop(id).catch(() => undefined)));
	}

	//#endregion

	private openChat(chatId: string): void {
		void this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, chatId);
	}

	//#region Tabs

	/** Agents, unless the user last left Fleet on another tab. */
	private defaultTab(): FleetTab {
		const last = this.fleetStorage.get(FLEET_TAB_KEY, StorageScope.PROFILE);
		return (last === 'machines' || last === 'tickets') && this.tabButtons.has(last) ? last : 'agents';
	}

	/** Shows the Tracker tab, on one issue when named. */
	showIssues(issue?: IAgentTicketPageTarget, list = false): void {
		if (!this.issues) {
			return;
		}
		this.tabPicked = true;
		this.showTab('tickets');
		if (issue) {
			void this.issues.openRef(issue);
		} else if (list) {
			this.issues.showList();
		}
	}

	private showTab(tab: FleetTab): void {
		if (tab === this.tab && this.rootEl.classList.contains(`volt-fleet-tab-${tab}`)) {
			return;
		}
		this.tab = tab;
		this.fleetStorage.store(FLEET_TAB_KEY, tab, StorageScope.PROFILE, StorageTarget.USER);
		this.applyTab();
		this.paint();
		// Lists shown just now had no width while hidden.
		this.relayout();
		this.scroll.setScrollPosition({ scrollTop: 0 });
	}

	/** The tab's content shows, the others' hides (classes, so paint keeps setting each group's own display). */
	private applyTab(): void {
		this.rootEl.classList.toggle('volt-fleet-tab-agents', this.tab === 'agents');
		this.rootEl.classList.toggle('volt-fleet-tab-tickets', this.tab === 'tickets');
		this.rootEl.classList.toggle('volt-fleet-tab-machines', this.tab === 'machines');
		this.issues?.setVisible(this.shown && this.tab === 'tickets');
		this.machines?.setVisible(this.shown && this.tab === 'machines');
		this.ask?.setScope(this.tab === 'tickets' ? 'tickets' : 'agents');
		for (const [id, { chip }] of this.tabButtons) {
			chip.classList.toggle('active', id === this.tab);
			chip.setAttribute('aria-selected', String(id === this.tab));
		}
		this.placeTabIndicator();
		this._onDidChangeCrumbs.fire();
	}

	/** Slides the bar under the shown tab; the first time it appears in place. */
	private placeTabIndicator(): void {
		const chip = this.tabButtons.get(this.tab)?.chip;
		if (!chip?.offsetWidth) {
			return;
		}
		this.tabIndicator.style.width = `${chip.offsetWidth}px`;
		this.tabIndicator.style.transform = `translateX(${chip.offsetLeft}px)`;
		if (!this.tabIndicator.classList.contains('placed')) {
			void this.tabIndicator.offsetWidth;
			this.tabIndicator.classList.add('placed');
		}
	}

	/** Each tab's count: what waits on the user there, in the review colour, else how much is in it. */
	private paintTabs(): void {
		const set = (id: FleetTab, count: number, needs = 0) => {
			const el = this.tabButtons.get(id)?.count;
			if (el) {
				el.textContent = needs ? String(needs) : count ? String(count) : '';
				el.classList.toggle('needs-you', needs > 0);
			}
		};
		const searching = !!this.query;
		if (searching) {
			// Each tab says how many of its rows match, so a search finds its way to the right tab.
			set('tickets', this.issues?.matchCount ?? 0);
			set('agents', this.agentsMatchCount);
			set('machines', this.machines?.matchCount ?? 0);
		} else {
			for (const id of this.tabButtons.keys()) {
				const { count, needs } = this.tabTotals(id);
				set(id, count, needs);
			}
		}
		if (!this.tabPicked && this.tab !== this.defaultTab()) {
			this.showTab(this.defaultTab());
		}
	}

	/** How much a tab holds, and how much of it waits on the user. */
	private tabTotals(tab: FleetTab): { readonly count: number; readonly needs: number } {
		switch (tab) {
			case 'tickets': return { count: this.issues?.openCount ?? 0, needs: this.issues?.needsYouCount ?? 0 };
			case 'agents': return { count: this.board.rows().length, needs: this.board.needsYou().length };
			case 'machines': return { count: this.machines?.liveCount ?? 0, needs: 0 };
		}
	}

	//#endregion

	//#region Breadcrumbs

	/** Fleet, its tab, then the issue open in the Tracker. No project: the page is about all of them. */
	voltCrumbs(): readonly IVoltCrumb[] {
		const home = () => this.issues?.showList();
		const { label, icon } = this.tabFace(this.tab);
		return [
			{
				...agentPageCrumb(this.commands, 'fleet', home),
				// Fleet is open already, so its command would do nothing: picking it leaves the open issue.
				choices: () => agentPageChoices(this.commands, 'fleet').map(choice => choice.current ? { ...choice, run: home } : choice),
			},
			{ id: `tab:${this.tab}`, label, icon, choices: () => this.tabChoices() },
			...(this.tab === 'tickets' ? this.issueCrumbs?.trail() ?? [] : []),
		];
	}

	private tabFace(tab: FleetTab): { readonly label: string; readonly icon: ThemeIcon } {
		switch (tab) {
			case 'tickets': return { label: localize('voltFleet.tab.tracker', "Tracker"), icon: Codicon.issues };
			case 'agents': return { label: localize('voltFleet.tab.agents', "Agents"), icon: Codicon.commentDiscussion };
			case 'machines': return { label: localize('voltFleet.tab.machines', "Machines"), icon: Codicon.vm };
		}
	}

	private tabChoices(): IVoltCrumbChoice[] {
		return [...this.tabButtons.keys()].map(tab => {
			const { count, needs } = this.tabTotals(tab);
			return {
				id: `tab:${tab}`,
				...this.tabFace(tab),
				description: [count ? String(count) : '', needs ? localize('voltFleet.crumb.needsYou', "{0} waiting on you", needs) : ''].filter(Boolean).join(' \u00b7 '),
				current: tab === this.tab,
				run: () => {
					this.tabPicked = true;
					this.showTab(tab);
					if (tab === 'tickets') {
						this.issues?.showList();
					}
				},
			};
		});
	}

	//#endregion

	//#region Background

	/** Shows a row in the details panel, or closes the panel. A finished one that was looked at leaves the page when closed. */
	private toggle(id: string): void {
		const open = this.expandedId !== id;
		this.collapse();
		if (open && this.processes.get(id)) {
			this.expandedId = id;
			this.tailReader.cancel();
			this.readTail();
		}
		this.paint();
	}

	private collapse(): void {
		const id = this.expandedId;
		if (!id) {
			return;
		}
		this.expandedId = undefined;
		this.tailReader.cancel();
		const process = this.processes.get(id);
		if (process) {
			this.seen(process);
		}
	}

	/** The user looked at how a finished process went. */
	private seen(process: IFleetProcess): void {
		if (!isFleetProcessLive(process.state)) {
			if (this.expandedId === process.id) {
				this.expandedId = undefined;
				this.tailReader.cancel();
			}
			this.processes.markSeen([process.id]);
		}
	}

	private dismiss(process: IFleetProcess): void {
		this.seen(process);
		this.paint();
	}

	private dismissFinished(): void {
		const finished = this.processes.board().finished;
		if (this.expandedId && finished.some(process => process.id === this.expandedId)) {
			this.expandedId = undefined;
			this.tailReader.cancel();
		}
		this.processes.markSeen(finished.map(process => process.id));
		this.paint();
	}

	private async askToFix(process: IFleetProcess): Promise<void> {
		const sent = await this.processes.askToFix(process.id);
		if (!sent) {
			this.notifications.warn(localize('voltFleet.fixNotSent', "Could not send \"{0}\" to its chat. Open the chat and ask there.", process.title));
		}
	}

	/** Reads the open row's output, and again in a moment while it still runs. */
	private readTail(): void {
		const id = this.expandedId;
		if (!id || !this.shown) {
			return;
		}
		void this.processes.readTail(id).then(tail => {
			if (this.expandedId !== id) {
				return;
			}
			this.processDetail?.setOutput(tail);
			const process = this.processes.get(id);
			if (process && isFleetProcessLive(process.state)) {
				this.tailReader.schedule();
			}
		}, () => undefined);
	}

	//#endregion

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.shown = visible;
		this.ask?.setPageVisible(visible);
		if (visible) {
			// Changed files are read only while the page is on screen.
			this.watching.value = this.board.watch();
			this.processes.rescan();
			this.clock.schedule();
			this.ticker.schedule();
			this.issues?.setVisible(this.tab === 'tickets');
			this.machines?.setVisible(this.tab === 'machines');
			this.paint();
		} else {
			// Leaving the page closes the open row: a finished one was seen.
			this.collapse();
			this.issues?.setVisible(false);
			this.machines?.setVisible(false);
			this.watching.clear();
			this.clock.cancel();
			this.ticker.cancel();
			this.tailReader.cancel();
			this.repaint.cancel();
		}
	}

	private paintHeader(): void {
		const reading = this.board.readingCheckouts;
		const at = this.board.checkoutsReadAt;
		this.syncedEl.textContent = reading
			? localize('voltFleet.reading', "Reading changes")
			: at ? localize('voltFleet.readAt', "Changes read {0}", fromNow(at, true)) : '';
		clearNode(this.refreshButton);
		this.refreshButton.appendChild(renderIcon(reading ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.refresh));
	}

	private paintStats(stats: IFleetStats, processes: { readonly running: number; readonly finished: number }, today: { readonly finished: number; readonly failed: number }): void {
		this.stats.update('working', {
			value: String(stats.working),
			sub: stats.agents === 1 ? localize('voltFleet.stat.ofAgent', "of 1 agent") : localize('voltFleet.stat.ofAgents', "of {0} agents", stats.agents),
			tone: stats.working ? 'active' : undefined,
		});
		this.stats.update('needs', {
			value: String(stats.needsYou),
			sub: stats.needsYou ? localize('voltFleet.stat.waiting', "waiting on you") : localize('voltFleet.stat.clear', "all clear"),
			tone: stats.needsYou ? 'bad' : undefined,
		});
		this.stats.update('background', {
			value: String(processes.running + processes.finished),
			sub: localize('voltFleet.stat.backgroundSub', "{0} running · {1} finished", processes.running, processes.finished),
		});
		this.stats.update('finished', {
			value: String(today.finished),
			sub: today.failed ? localize('voltFleet.stat.failed', "{0} failed", today.failed) : today.finished ? localize('voltFleet.stat.noneFailed', "none failed") : localize('voltFleet.stat.nothingYet', "nothing yet"),
		});
		this.stats.update('changed', {
			value: stats.changed === undefined ? '-' : String(stats.changed),
			sub: stats.changed === undefined ? localize('voltFleet.stat.notRead', "not read yet")
				: stats.checkouts === 1 ? localize('voltFleet.stat.checkout', "in 1 checkout")
					: stats.checkouts ? localize('voltFleet.stat.checkouts', "in {0} checkouts", stats.checkouts) : localize('voltFleet.stat.clean', "all clean"),
		});
		this.stats.setPressed(this.view === 'working' || this.view === 'needs' || this.view === 'background' ? this.view
			: this.view === 'all' && this.chips.has('changed') ? 'changed' : undefined);
	}

	private chatTitle(chatId: string): string {
		return this.history.get(chatId)?.title || this.orchestrator.getThread(chatId)?.title || untitled();
	}

	private setQuery(query: string): void {
		this.query = query;
		this.issues?.setQuery(query);
		this.machines?.setQuery(query);
		this.paint();
	}

	private paint(): void {
		if (!this.rootEl) {
			return;
		}
		this.paintHeader();
		const now = Date.now();
		const q = this.query;

		const boardRows = this.board.rows();
		const byChat = new Map(boardRows.map(row => [row.id, row]));
		const activeRepo = this.session.activeProject?.id;
		// With no project open there is nothing to narrow to.
		this.chipBar.setChipHidden('project', !activeRepo);
		const chips = new Set([...this.chips].filter(chip => chip !== 'project' || activeRepo));
		const passes = (facts: IFleetRowFacts) => fleetChipsMatch(facts, chips, activeRepo);
		/** Work is where its chat is, and has the changes its chat's checkout has. */
		const ofChat = (chatId: string, failed: boolean): IFleetRowFacts => {
			const row = byChat.get(chatId);
			return { repo: row?.repo ?? this.history.get(chatId)?.workspaceId, changed: row?.changed, failed };
		};

		const allNeeds = this.board.needsYou();
		const needs = allNeeds.filter(item => (!q || fleetMatches(q, item.title, item.project, item.detail, kindLabel(item))) && passes(ofChat(item.chatId, item.kind === 'failed')));

		// Subagents and queued messages of the chats this window lists.
		const state = this.orchestrator.getState();
		const listedChats = new Set(this.history.list({ inWindow: true }).map(meta => meta.id));
		for (const id of Object.keys(state.threads)) {
			if (!this.history.get(id)) {
				listedChats.add(id);
			}
		}
		const allTasks = buildFleetTasks(state, now, { chats: listedChats }).map((task): ITaskItem => ({ task, parent: this.chatTitle(task.parentId) }));
		const tasks = allTasks.filter(item => (!q || fleetMatches(q, item.task.title, item.task.detail, item.parent, item.task.modelLabel, item.task.stateLabel))
			&& passes(ofChat(item.task.parentId, item.task.state === 'failed' || item.task.state === 'interrupted')));
		const allQueue = buildFleetQueue(state, { chats: listedChats }).map((entry): IQueueItem => ({ entry, chat: this.chatTitle(entry.chatId) }));
		const queue = allQueue.filter(item => (!q || fleetMatches(q, item.entry.text, item.chat)) && passes(ofChat(item.entry.chatId, false)));

		const background = this.processes.board();
		const allProcesses = [...background.running, ...background.finished];
		const processes = allProcesses.filter(process => (!q || fleetMatches(q, process.title, process.command, process.line, process.error, this.chatTitle(process.chatId), processKindLabel(process.kind)))
			&& passes(ofChat(process.chatId, process.state === 'failed')));

		const working = boardRows.filter(row => isWorkingFleetState(row.state));
		const agentsOfView = this.view === 'working' ? working : boardRows;
		const warnings = overlapsByChat(this.board.overlaps());
		const counts = fleetProcessCounts(background);
		const agents = agentsOfView
			.filter(row => (!q || fleetMatches(q, row.title, row.task, row.project, row.branch, row.model, stateLabel(row.state)))
				&& passes({ repo: row.repo, changed: row.changed, failed: row.state === 'failed' || row.state === 'interrupted' }))
			.map((row): IAgentRow => ({ row, warning: warnings.get(row.id)?.map(overlapText).join('\n'), processes: counts.get(row.id) ?? 0 }));

		this.agentsMatchCount = q ? agents.length + tasks.length + queue.length + processes.length : 0;

		// What the bulk actions stop does not depend on what is filtered out of view.
		this.workingIds = working.filter(row => row.state !== 'stopping').map(row => row.id);
		this.runningProcessIds = background.running.filter(process => process.state !== 'scheduled' && this.processes.canStop(process)).map(process => process.id);
		this.stopAgentsButton.style.display = this.workingIds.length ? '' : 'none';
		this.stopBackgroundButton.style.display = this.runningProcessIds.length ? '' : 'none';

		// Each group: its rows of how many, and what its header says.
		const liveTasks = allTasks.filter(item => item.task.state === 'running' || item.task.state === 'waiting' || item.task.state === 'queued').length;
		const queueChats = new Set(allQueue.map(item => item.entry.chatId)).size;
		const groups: Record<FleetAgentsGroup, { readonly shown: number; readonly total: number; readonly count: string }> = {
			needs: { shown: needs.length, total: allNeeds.length, count: String(needs.length) },
			agents: { shown: agents.length, total: agentsOfView.length, count: String(agents.length) },
			subagents: { shown: tasks.length, total: allTasks.length, count: liveTasks ? localize('voltFleet.count.live', "{0} at work", liveTasks) : String(tasks.length) },
			queue: { shown: queue.length, total: allQueue.length, count: queueChats > 1 ? localize('voltFleet.count.queue', "{0} in {1} chats", allQueue.length, queueChats) : String(queue.length) },
			background: {
				shown: processes.length, total: allProcesses.length, count: [
					background.running.length ? localize('voltFleet.count.running', "{0} running", background.running.length) : '',
					background.finished.length ? localize('voltFleet.count.finished', "{0} finished", background.finished.length) : '',
				].filter(Boolean).join(' · '),
			},
		};
		let shown = 0;
		let total = 0;
		for (const id of FLEET_AGENTS_GROUPS) {
			const group = this.groups.get(id)!;
			const inView = fleetViewShows(this.view, id);
			if (inView) {
				shown += groups[id].shown;
				total += groups[id].total;
			}
			group.setShown(inView && groups[id].shown > 0);
			group.setCount(groups[id].count);
			group.setFoldable(this.view === 'all');
		}
		this.clearFinished.style.display = background.finished.length ? '' : 'none';

		// Rows are drawn again only when what they show changed.
		this.needsList.setRows(needs, needs.map(item => [item, waitText(item.since, now)]));
		this.agentsList.setRows(agents, agents.map(element => [{ ...element.row, at: 0 }, element.warning, element.processes, element.row.at ? fromNow(element.row.at, true) : '']));
		this.taskList.setRows(tasks, tasks.map(item => [{ ...item.task, startedAt: 0 }, item.parent, item.task.endedAt ? fromNow(item.task.endedAt, true) : '']));
		this.queueList.setRows(queue, queue.map(item => [item, fromNow(item.entry.at, true)]));
		const processRows = processes.map((process): IProcessRow => ({
			process,
			chat: this.chatTitle(process.chatId),
			canStop: this.processes.canStop(process),
			canRestart: this.processes.canRestart(process),
			canReveal: this.processes.canReveal(process),
		}));
		this.processList.setRows(processRows, processRows);

		// The picked row shows in the details panel and stays marked in the list; filtered out, it closes.
		const picked = fleetViewShows(this.view, 'background') ? processRows.find(row => row.process.id === this.expandedId) : undefined;
		if (this.expandedId && !picked) {
			this.expandedId = undefined;
			this.tailReader.cancel();
		}
		this.processList.select(this.expandedId);
		const panelMoved = !!this.processDetail?.show(picked);

		this.views.setCount('all', boardRows.length + allNeeds.length + allTasks.length + allQueue.length + allProcesses.length);
		this.views.setCount('needs', allNeeds.length);
		this.views.setCount('working', working.length);
		this.views.setCount('subagents', allTasks.length);
		this.views.setCount('queue', allQueue.length);
		this.views.setCount('background', allProcesses.length);
		this.chipBar.setPressed(chips);
		this.chipBar.setCount(localize('voltFleet.nOfM', "{0} of {1}", shown, total));
		this.paintStats(fleetStats(boardRows, allNeeds.length, background), { running: background.running.length, finished: background.finished.length }, fleetFinishedSince(boardRows, startOfDay(now)));
		this.emptyEl.style.display = shown ? 'none' : '';
		this.emptyEl.textContent = shown ? '' : this.emptyText(total);
		this.paintTabs();

		// The rows' column just changed width: the lists measure again.
		if (panelMoved) {
			this.relayout();
		}
		this.scroll.scanDomNode();
	}

	private emptyText(total: number): string {
		if (total) {
			return this.query
				? localize('voltFleet.noMatches', "Nothing matches \"{0}\"", this.query)
				: localize('voltFleet.noChipMatches', "Nothing here passes the filters");
		}
		switch (this.view) {
			case 'needs': return localize('voltFleet.empty.needs', "Nothing waits on you");
			case 'working': return localize('voltFleet.empty.working', "No agent is working");
			case 'subagents': return localize('voltFleet.empty.subagents', "No subagents. The ones your chats start show here.");
			case 'queue': return localize('voltFleet.empty.queue', "No message waits in a chat's queue");
			case 'background': return localize('voltFleet.backgroundEmpty', "Nothing runs in the background. Terminals, builds, watched jobs and timers your agents start show here, and stay until you have seen how they ended.");
			case 'all': return localize('voltFleet.agentsEmpty', "No chat is working or was active in the last day");
		}
	}

	private relayout(): void {
		if (this.lastDimension) {
			this.layout(this.lastDimension);
		}
	}

	override layout(dimension: Dimension): void {
		this.lastDimension = dimension;
		this.rootEl.style.height = `${dimension.height}px`;
		this.rootEl.style.width = `${dimension.width}px`;
		for (const list of [this.needsList, this.agentsList, this.taskList, this.queueList, this.processList]) {
			list.layout();
		}
		this.issues?.layout();
		this.machines?.layout();
		this.ask?.layout();
		this.scroll.scanDomNode();
	}

	override focus(): void {
		super.focus();
		if (this.tab === 'tickets' && this.issues) {
			this.issues.focus();
			return;
		}
		if (this.tab === 'machines' && this.machines) {
			if (!this.machines.focus()) {
				this.rootEl?.focus();
			}
			return;
		}
		const lists: readonly [FleetAgentsGroup, { readonly length: number; focus(): void } | undefined][] = [
			['needs', this.needsList], ['agents', this.agentsList], ['subagents', this.taskList], ['queue', this.queueList], ['background', this.processList],
		];
		const first = lists.find(([id, list]) => list?.length && fleetViewShows(this.view, id) && !(this.view === 'all' && this.folded.has(id)));
		if (first?.[1]) {
			first[1].focus();
		} else {
			this.rootEl?.focus();
		}
	}
}
