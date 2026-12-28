/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import '../media/agentFleetPage.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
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
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { FleetBoardState, IFleetBoardRow, IFleetOverlap, isWorkingFleetState, overlapsByChat } from '../../../../services/voltRuntime/common/audit/fleetBoard.js';
import { fleetProcessCounts, fleetProcessQuietMs, fleetStats, FleetProcessKind, IFleetProcess, IFleetStats, isFleetProcessLive } from '../../../../services/voltRuntime/common/audit/fleetProcesses.js';
import { buildFleetQueue, buildFleetTasks, fleetMatches, IFleetQueueRow, IFleetTaskRow } from '../../../../services/voltRuntime/common/audit/fleetTasks.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { formatTimerCountdown } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { formatElapsed } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { INeedsYouItem, INeedsYouOption, NeedsYouKind, waitText } from '../../../../services/voltRuntime/common/audit/needsYou.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { createHomeChatsIcon, createHomeStatusIcon } from '../home/agentHomeIcons.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { AgentFleetIssues } from '../tickets/agentFleetIssues.js';
import { IAgentTicketService } from '../tickets/agentTicketService.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { IAgentFleetBoardService } from './agentFleetBoardService.js';
import { AgentFleetMachines } from './agentFleetMachines.js';
import { AGENT_FLEET_PAGE_EDITOR_ID } from './agentFleetPageInput.js';
import { IAgentFleetProcessesService } from './agentFleetProcesses.js';
import { FleetAskPanel } from './fleetAskPanel.js';

/** Customize's row height (.volt-customize-row min-height). */
const ROW_HEIGHT = 50;

/** Agents: what the chats are doing (the stats, the filter and every group). Issues (`tickets`): where work starts and how far each ticket got. Machines: the cloud machines Volt launched and what they cost. */
type FleetTab = 'agents' | 'tickets' | 'machines';
/** A row opened to its details, before the list measured it. */
/** Waits and "5 min ago" move on while the page is open. */
const CLOCK_MS = 30_000;
/** The tab Fleet was last left on. */
const FLEET_TAB_KEY = 'volt.fleet.tab';
/** Running clocks and countdowns. */
const TICK_MS = 1_000;
/** The open row's output is read again this often while it runs. */
const TAIL_MS = 2_000;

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

function chatNames(chats: readonly { readonly title: string }[]): string {
	const names = chats.map(chat => `\u201c${chat.title || untitled()}\u201d`);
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

interface INeedsActions {
	open(item: INeedsYouItem): void;
	respond(item: INeedsYouItem, effect: 'allow' | 'deny'): void;
	answer(item: INeedsYouItem, option: INeedsYouOption): void;
}

interface INeedsTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly kind: HTMLElement;
	readonly description: HTMLElement;
	readonly wait: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

class RowDelegate<T> implements IListVirtualDelegate<T> {
	constructor(private readonly templateId: string) { }
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return this.templateId;
	}
}

/** Something waiting on the user: what it is, whose it is, how long it has waited, and its answer. */
class NeedsRenderer implements IListRenderer<INeedsYouItem, INeedsTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetNeedsRow';
	readonly templateId = NeedsRenderer.TEMPLATE_ID;

	constructor(private readonly actions: INeedsActions) { }

	renderTemplate(container: HTMLElement): INeedsTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const kind = append(line, $('span.volt-customize-badge'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing'));
		const wait = append(trailing, $('span.volt-fleet-wait'));
		const actions = append(trailing, $('.volt-fleet-actions'));
		return { tile, title, kind, description, wait, actions, store: new DisposableStore() };
	}

	renderElement(item: INeedsYouItem, _index: number, t: INeedsTemplate): void {
		t.store.clear();
		clearNode(t.tile);
		t.tile.className = `volt-customize-tile volt-fleet-kind-${item.kind}`;
		t.tile.appendChild(renderIcon(kindIcon(item.kind)));
		t.title.textContent = item.title || untitled();
		t.kind.textContent = kindLabel(item);
		const detail = item.detail || fallbackDetail(item);
		t.description.textContent = item.project ? `${item.project} \u00b7 ${detail}` : detail;
		setAgentTooltip(t.description, detail);
		t.wait.textContent = waitText(item.since, Date.now());
		setAgentTooltip(t.wait, localize('voltFleet.waitTip', "Waiting since {0}", new Date(item.since).toLocaleTimeString()));

		clearNode(t.actions);
		const button = (label: string, kind: VoltButtonKind, run: () => void) => {
			const control = t.store.add(createVoltButton(t.actions, kind));
			control.label = label;
			control.element.classList.add('volt-fleet-button');
			// The list opens a row on its own click; a button in it must not.
			t.store.add(addDisposableListener(control.element, EventType.MOUSE_DOWN, e => e.stopPropagation()));
			t.store.add(addDisposableListener(control.element, EventType.DBLCLICK, e => EventHelper.stop(e, true)));
			t.store.add(addDisposableListener(control.element, EventType.KEY_DOWN, e => e.stopPropagation()));
			t.store.add(control.onDidClick(e => {
				if (e) {
					EventHelper.stop(e, true);
				}
				run();
			}));
		};
		if (item.kind === 'approval' && item.requestId) {
			button(localize('voltFleet.deny', "Deny"), 'secondary', () => this.actions.respond(item, 'deny'));
			button(localize('voltFleet.allow', "Allow"), 'primary', () => this.actions.respond(item, 'allow'));
		} else if (item.kind === 'question' && item.requestId && item.questionId && item.options?.length) {
			for (const option of item.options) {
				button(option.label, 'secondary', () => this.actions.answer(item, option));
			}
		} else {
			button(localize('voltFleet.openChat', "Open Chat"), 'secondary', () => this.actions.open(item));
		}
	}

	disposeElement(_item: INeedsYouItem, _index: number, t: INeedsTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: INeedsTemplate): void {
		t.store.dispose();
	}
}

/** A small icon button inside a list row: the row is the list's, so the button keeps its pointer events to itself. */
function rowAction(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, label: string, run: () => void): HTMLElement {
	const el = append(parent, $('span.volt-fleet-row-action'));
	el.setAttribute('role', 'button');
	el.setAttribute('aria-label', label);
	el.appendChild(renderIcon(icon));
	setAgentTooltip(el, label);
	for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
		store.add(addDisposableListener(el, type, e => e.stopPropagation()));
	}
	store.add(addDisposableListener(el, EventType.CLICK, e => {
		EventHelper.stop(e, true);
		run();
	}));
	return el;
}

//#region Background rows

function processKindLabel(kind: FleetProcessKind): string {
	switch (kind) {
		case 'terminal': return localize('voltFleet.kind.terminal', "Terminal");
		case 'command': return localize('voltFleet.kind.command', "Background command");
		case 'watch': return localize('voltFleet.kind.watch', "Watched job");
		case 'task': return localize('voltFleet.kind.task', "Watched task");
		case 'timer': return localize('voltFleet.kind.timer', "Timer");
	}
}

function processStateLabel(process: IFleetProcess): string {
	switch (process.state) {
		case 'starting': return localize('voltFleet.process.starting', "Starting");
		case 'running': return localize('voltFleet.process.running', "Running");
		case 'ready': return localize('voltFleet.process.ready', "Ready");
		case 'attention': return localize('voltFleet.process.attention', "Needs input");
		case 'fixing': return localize('voltFleet.process.fixing', "Agent is fixing it");
		case 'stopping': return localize('voltFleet.process.stopping', "Stopping");
		case 'scheduled': return localize('voltFleet.process.scheduled', "Scheduled");
		case 'done': return localize('voltFleet.process.done', "Finished");
		case 'stopped': return localize('voltFleet.process.stopped', "Stopped");
		case 'failed': return process.exitCode !== undefined && process.exitCode !== 0
			? localize('voltFleet.process.failedCode', "Failed, exit {0}", process.exitCode)
			: localize('voltFleet.process.failed', "Failed");
	}
}

function processIcon(process: IFleetProcess): ThemeIcon {
	switch (process.state) {
		case 'starting':
		case 'running':
		case 'fixing':
		case 'stopping':
			return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'ready': return Codicon.broadcast;
		case 'attention': return Codicon.bell;
		case 'scheduled': return Codicon.watch;
		case 'done': return Codicon.passFilled;
		case 'failed': return Codicon.error;
		case 'stopped': return Codicon.circleSlash;
	}
}

/** "localhost:5173" of a URL, for a chip. */
function urlLabel(url: string): string {
	try {
		return URI.parse(url).authority || url;
	} catch {
		return url;
	}
}

/** What the row says on its right: a countdown, a running clock, or when it ended. */
function processClock(process: IFleetProcess, now: number): string {
	if (process.state === 'scheduled' && process.nextAt !== undefined) {
		return localize('voltFleet.process.in', "in {0}", formatTimerCountdown(process.nextAt - now));
	}
	if (isFleetProcessLive(process.state)) {
		return formatElapsed(now - process.startedAt);
	}
	return process.endedAt ? fromNow(process.endedAt, true) : '';
}

/** 0 to 1 for the row's bar: how far a job says it is, or how much of a timer's wait has passed. */
function processFraction(process: IFleetProcess, now: number): number | undefined {
	if (!isFleetProcessLive(process.state)) {
		return undefined;
	}
	if (process.state === 'scheduled' && process.nextAt !== undefined && process.waitFrom !== undefined) {
		return Math.min(1, Math.max(0, (now - process.waitFrom) / Math.max(1, process.nextAt - process.waitFrom)));
	}
	return process.progress;
}

interface IProcessRow {
	readonly process: IFleetProcess;
	/** Its chat's title. */
	readonly chat: string;
	readonly canStop: boolean;
	readonly canRestart: boolean;
	readonly canReveal: boolean;
}

interface IProcessActions {
	stop(process: IFleetProcess): void;
	restart(process: IFleetProcess): void;
	reveal(process: IFleetProcess): void;
	dismiss(process: IFleetProcess): void;
	fix(process: IFleetProcess): void;
	openChat(process: IFleetProcess): void;
	openUrl(url: string): void;
	copy(text: string): void;
	/** The end of what it printed, as last read. */
	tail(id: string): string | undefined;
}

interface IProcessTemplate {
	readonly root: HTMLElement;
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly quiet: HTMLElement;
	readonly description: HTMLElement;
	readonly url: HTMLElement;
	readonly percent: HTMLElement;
	readonly clock: HTMLElement;
	readonly actions: HTMLElement;
	readonly chevron: HTMLElement;
	readonly fill: HTMLElement;
	readonly store: DisposableStore;
	element: IProcessRow | undefined;
}

/**
 * Something running in the background: what it is and how it stands, whose it is and what it last
 * printed, then its address, how far along it is and its clock. A click shows the rest of it in
 * the details panel ({@link ProcessDetailPanel}).
 */
class ProcessRenderer implements IListRenderer<IProcessRow, IProcessTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetProcessRow';
	readonly templateId = ProcessRenderer.TEMPLATE_ID;
	private readonly templates = new Set<IProcessTemplate>();

	constructor(private readonly actions: IProcessActions) { }

	renderTemplate(container: HTMLElement): IProcessTemplate {
		const root = append(container, $('.volt-fleet-process'));
		const row = append(root, $('.volt-customize-row.volt-fleet-row'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const quiet = append(line, $('span.volt-fleet-quiet'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing'));
		const url = append(trailing, $('span.volt-fleet-url'));
		url.setAttribute('role', 'link');
		const percent = append(trailing, $('span.volt-fleet-percent'));
		const clock = append(trailing, $('span.volt-fleet-clock'));
		const actions = append(trailing, $('.volt-fleet-row-actions'));
		const chevron = append(trailing, $('span.volt-fleet-chevron'));
		const fill = append(append(row, $('span.volt-fleet-bar')), $('i'));
		const template: IProcessTemplate = { root, tile, title, state, quiet, description, url, percent, clock, actions, chevron, fill, store: new DisposableStore(), element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(row: IProcessRow, _index: number, t: IProcessTemplate): void {
		t.store.clear();
		t.element = row;
		const { process } = row;
		const live = isFleetProcessLive(process.state);
		t.root.className = `volt-fleet-process volt-fleet-process-${process.state}${live ? ' live' : ' ended'}`;
		clearNode(t.tile);
		t.tile.appendChild(renderIcon(processIcon(process)));
		t.title.textContent = process.title;
		setAgentTooltip(t.title, process.command && process.command !== process.title ? process.command : undefined);
		t.state.textContent = processStateLabel(process);
		const said = process.state === 'failed' ? process.error ?? process.line : process.line ?? process.note ?? process.error;
		const fallback = process.kind === 'timer' ? process.schedule : process.command !== process.title ? process.command : processKindLabel(process.kind);
		t.description.textContent = [row.chat, said || fallback].filter(Boolean).join(' \u00b7 ');
		setAgentTooltip(t.description, said || undefined);

		const address = live ? process.urls[0] : undefined;
		t.url.style.display = address ? '' : 'none';
		clearNode(t.url);
		if (address) {
			t.url.appendChild(renderIcon(Codicon.globe));
			append(t.url, $('span')).textContent = urlLabel(address);
			setAgentTooltip(t.url, localize('voltFleet.openUrl', "Open {0}", address));
			for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
				t.store.add(addDisposableListener(t.url, type, e => e.stopPropagation()));
			}
			t.store.add(addDisposableListener(t.url, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				this.actions.openUrl(address);
			}));
		}

		clearNode(t.actions);
		if (row.canStop) {
			rowAction(t.actions, t.store, Codicon.debugStop, process.kind === 'timer' ? localize('voltFleet.cancelTimer', "Cancel Timer") : process.kind === 'watch' ? localize('voltFleet.stopWatching', "Stop Watching (the job keeps running)") : localize('voltFleet.stop', "Stop"), () => this.actions.stop(process));
		}
		if (!live) {
			rowAction(t.actions, t.store, Codicon.close, localize('voltFleet.dismiss', "Dismiss"), () => this.actions.dismiss(process));
		}
		t.actions.parentElement?.classList.toggle('has-actions', t.actions.childElementCount > 0);
		clearNode(t.chevron);
		t.chevron.appendChild(renderIcon(Codicon.chevronRight));
		this.tickOne(t, Date.now());
	}

	disposeElement(_row: IProcessRow, _index: number, t: IProcessTemplate): void {
		t.store.clear();
		t.element = undefined;
	}

	disposeTemplate(t: IProcessTemplate): void {
		t.store.dispose();
		this.templates.delete(t);
	}

	tick(now: number): void {
		for (const t of this.templates) {
			this.tickOne(t, now);
		}
	}

	private tickOne(t: IProcessTemplate, now: number): void {
		const process = t.element?.process;
		if (!process) {
			return;
		}
		t.clock.textContent = processClock(process, now);
		setAgentTooltip(t.clock, isFleetProcessLive(process.state)
			? localize('voltFleet.startedTip', "Started {0}", new Date(process.startedAt).toLocaleTimeString())
			: process.endedAt ? localize('voltFleet.endedTip', "Ran for {0}, ended {1}", formatElapsed(process.endedAt - process.startedAt), new Date(process.endedAt).toLocaleTimeString()) : undefined);
		const fraction = processFraction(process, now);
		t.root.classList.toggle('has-bar', fraction !== undefined);
		t.fill.style.transform = `scaleX(${fraction ?? 0})`;
		t.percent.textContent = process.progress !== undefined && isFleetProcessLive(process.state) ? `${Math.round(process.progress * 100)}%` : '';
		const quiet = fleetProcessQuietMs(process, now);
		t.quiet.style.display = quiet === undefined ? 'none' : '';
		if (quiet !== undefined) {
			t.quiet.textContent = localize('voltFleet.quiet', "quiet {0}", fromNow(now - quiet, false).replace(/ ago$/, ''));
			setAgentTooltip(t.quiet, localize('voltFleet.quietTip', "It printed nothing since {0}. It may be stuck, or waiting on something.", new Date(now - quiet).toLocaleTimeString()));
		}
	}
}

/**
 * The details of the background process picked on the Agents tab: a panel on the page's right
 * edge with its facts, its command, the end of its output and what can be done with it.
 */
class ProcessDetailPanel {
	readonly el: HTMLElement;
	private readonly mark: HTMLElement;
	private readonly name: HTMLElement;
	private readonly state: HTMLElement;
	private readonly stateText: HTMLElement;
	private readonly facts: HTMLElement;
	private readonly commandTitle: HTMLElement;
	private readonly commandName: HTMLElement;
	private readonly command: HTMLElement;
	private readonly output: HTMLElement;
	private readonly buttons: HTMLElement;
	private readonly store = new DisposableStore();
	private row: IProcessRow | undefined;
	private shown: string | undefined;
	/** The "Running for" value, which ticks. */
	private elapsed: HTMLElement | undefined;

	constructor(parent: HTMLElement, private readonly actions: IProcessActions, private readonly close: () => void) {
		this.el = append(parent, $('.volt-fleet-machines-detail.volt-fleet-process-detail'));
		this.el.setAttribute('role', 'complementary');
		this.el.setAttribute('aria-label', localize('voltFleet.processDetails', "Background process details"));
		const body = append(this.el, $('.volt-fleet-machines-detail-body'));
		const head = append(body, $('.head'));
		this.mark = append(head, $('span.mark'));
		this.name = append(head, $('span.name'));
		this.state = append(head, $('span.state'));
		append(this.state, $('span.dot'));
		this.stateText = append(this.state, $('span'));
		append(head, $('span.spacer'));
		const closeButton = append(head, $('button.volt-customize-icon-button.close')) as HTMLButtonElement;
		closeButton.type = 'button';
		closeButton.setAttribute('aria-label', localize('voltFleet.closeDetails', "Close Details"));
		closeButton.appendChild(renderIcon(Codicon.close));
		closeButton.addEventListener('click', () => this.close());
		this.facts = append(body, $('.facts'));
		this.commandTitle = append(body, $('h4.section'));
		this.commandName = append(this.commandTitle, $('span'));
		append(this.commandTitle, $('span.spacer'));
		const copy = append(this.commandTitle, $('button.volt-customize-icon-button.copy')) as HTMLButtonElement;
		copy.type = 'button';
		copy.setAttribute('aria-label', localize('voltFleet.copyCommand', "Copy Command"));
		copy.appendChild(renderIcon(Codicon.copy));
		copy.addEventListener('click', () => {
			const command = this.row?.process.command;
			if (command) {
				this.actions.copy(command);
			}
		});
		this.command = append(body, $('pre.volt-fleet-command'));
		this.command.tabIndex = 0;
		append(body, $('h4.section')).textContent = localize('voltFleet.output', "Output");
		this.output = append(body, $('pre.volt-fleet-output'));
		this.output.tabIndex = 0;
		this.buttons = append(this.el, $('.volt-fleet-machines-detail-actions'));
		this.el.addEventListener('keydown', e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.close();
			}
		});
	}

	get processId(): string | undefined {
		return this.row?.process.id;
	}

	/** Shows a process, or hides the panel. Returns whether the panel opened or closed (the page lays out again). */
	show(row: IProcessRow | undefined): boolean {
		const was = this.el.classList.contains('shown');
		this.row = row;
		this.el.classList.toggle('shown', !!row);
		if (!row) {
			this.shown = undefined;
			this.elapsed = undefined;
			this.store.clear();
			return was;
		}
		const signature = JSON.stringify(row);
		if (signature !== this.shown) {
			this.shown = signature;
			this.paint(row);
		}
		return !was;
	}

	private paint(row: IProcessRow): void {
		const { process } = row;
		const live = isFleetProcessLive(process.state);
		this.store.clear();
		this.elapsed = undefined;
		clearNode(this.mark);
		this.mark.appendChild(renderIcon(processIcon(process)));
		this.name.textContent = process.title;
		this.stateText.textContent = processStateLabel(process);
		this.state.className = `state${live ? ' active' : process.state === 'failed' ? ' error' : ''}`;

		clearNode(this.facts);
		const fact = (label: string, value: string | undefined, options: { readonly mono?: boolean; readonly run?: () => void; readonly elapsed?: boolean } = {}) => {
			if (!value) {
				return;
			}
			append(this.facts, $('span.label')).textContent = label;
			const text = append(this.facts, $(`span.value${options.mono ? '.mono' : ''}${options.run ? '.link' : ''}`));
			text.textContent = value;
			if (options.elapsed) {
				this.elapsed = text;
			}
			if (options.run) {
				text.setAttribute('role', 'link');
				text.tabIndex = 0;
				this.store.add(addDisposableListener(text, EventType.CLICK, () => options.run!()));
				this.store.add(addDisposableListener(text, EventType.KEY_DOWN, e => e.key === 'Enter' && options.run!()));
			}
		};
		const now = Date.now();
		fact(localize('voltFleet.fact.chat', "Chat"), row.chat, { run: () => this.actions.openChat(process) });
		fact(localize('voltFleet.fact.kind', "Kind"), processKindLabel(process.kind));
		if (live) {
			fact(localize('voltFleet.fact.running', "Running for"), formatElapsed(now - process.startedAt), { elapsed: true });
		} else {
			fact(localize('voltFleet.fact.ran', "Ran for"), formatElapsed((process.endedAt ?? now) - process.startedAt));
		}
		fact(localize('voltFleet.fact.started', "Started"), new Date(process.startedAt).toLocaleTimeString());
		if (process.endedAt && !live) {
			fact(localize('voltFleet.fact.ended', "Ended"), new Date(process.endedAt).toLocaleTimeString());
		}
		if (process.exitCode !== undefined && !live) {
			fact(localize('voltFleet.fact.exit', "Exit code"), String(process.exitCode));
		}
		if (process.attempt !== undefined && process.maxAttempts !== undefined) {
			fact(localize('voltFleet.fact.attempt', "Attempt"), localize('voltFleet.fact.attemptOf', "{0} of {1}", process.attempt, process.maxAttempts));
		}
		fact(localize('voltFleet.fact.schedule', "Schedule"), process.schedule);
		if (process.progress !== undefined && live) {
			fact(localize('voltFleet.fact.progress', "Progress"), `${Math.round(process.progress * 100)}%`);
		}
		for (const url of live ? process.urls.slice(0, 2) : []) {
			fact(localize('voltFleet.fact.address', "Address"), urlLabel(url), { run: () => this.actions.openUrl(url) });
		}
		fact(localize('voltFleet.fact.folder', "Folder"), process.cwd, { mono: true });
		fact(localize('voltFleet.fact.note', "Status"), process.note ?? (process.state === 'failed' ? process.error : undefined));

		this.commandName.textContent = process.kind === 'watch' ? localize('voltFleet.fact.check', "Check") : localize('voltFleet.fact.command', "Command");
		this.commandTitle.style.display = this.command.style.display = process.command ? '' : 'none';
		this.command.textContent = process.command ?? '';
		this.setOutput(this.actions.tail(process.id));

		clearNode(this.buttons);
		const button = (label: string, icon: ThemeIcon, kind: VoltButtonKind, run: () => void) => {
			const control = this.store.add(createVoltButton(this.buttons, kind, { supportIcons: true }));
			control.label = `$(${icon.id}) ${label}`;
			this.store.add(control.onDidClick(() => run()));
		};
		const failed = process.state === 'failed';
		if (failed) {
			button(localize('voltFleet.askFix', "Ask Agent to Fix"), Codicon.wrench, 'primary', () => this.actions.fix(process));
		}
		if (row.canReveal) {
			button(localize('voltFleet.openTerminal', "Open Terminal"), Codicon.terminal, failed ? 'secondary' : 'primary', () => this.actions.reveal(process));
		}
		button(localize('voltFleet.openChat', "Open Chat"), Codicon.commentDiscussion, failed || row.canReveal ? 'secondary' : 'primary', () => this.actions.openChat(process));
		if (row.canRestart) {
			button(live ? localize('voltFleet.restart', "Restart") : localize('voltFleet.runAgain', "Run Again"), Codicon.debugRestart, 'secondary', () => this.actions.restart(process));
		}
		if (row.canStop) {
			button(process.kind === 'timer' ? localize('voltFleet.cancelTimer', "Cancel Timer") : process.kind === 'watch' ? localize('voltFleet.stopWatchingShort', "Stop Watching") : localize('voltFleet.stop', "Stop"), Codicon.debugStop, 'secondary', () => this.actions.stop(process));
		}
		if (!live) {
			button(localize('voltFleet.dismiss', "Dismiss"), Codicon.close, 'secondary', () => this.actions.dismiss(process));
		}
	}

	/** The end of what the shown process printed, as last read. */
	setOutput(tail: string | undefined): void {
		const process = this.row?.process;
		const text = tail?.trim() ? tail : '';
		const empty = !text;
		this.output.classList.toggle('empty', empty);
		const next = empty
			? (process && isFleetProcessLive(process.state)
				? process.kind === 'timer' ? localize('voltFleet.output.timer', "A timer prints nothing until it fires.") : localize('voltFleet.output.none', "Nothing printed yet.")
				: process?.line ?? localize('voltFleet.output.gone', "Its output is no longer at hand."))
			: text;
		if (this.output.textContent === next) {
			return;
		}
		// Following the end, as a terminal does, unless the user scrolled up to read.
		const follow = this.output.scrollTop + this.output.clientHeight >= this.output.scrollHeight - 12;
		this.output.textContent = next;
		if (follow) {
			this.output.scrollTop = this.output.scrollHeight;
		}
	}

	tick(now: number): void {
		if (this.elapsed && this.row) {
			this.elapsed.textContent = formatElapsed(now - this.row.process.startedAt);
		}
	}

	dispose(): void {
		this.store.dispose();
	}
}

//#endregion

interface IAgentRow {
	readonly row: IFleetBoardRow;
	/** The overlaps this chat is part of, one sentence each. */
	readonly warning: string | undefined;
	/** Its background processes that run now. */
	readonly processes: number;
}

interface IAgentActions {
	stop(row: IFleetBoardRow): void;
}

interface IAgentTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly warning: HTMLElement;
	readonly description: HTMLElement;
	readonly chips: HTMLElement;
	readonly project: HTMLElement;
	readonly branch: HTMLElement;
	readonly changed: HTMLElement;
	readonly when: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
	element: IAgentRow | undefined;
}

/** A chat: its state, title and task, then what it has going (subagents, queue, background work), where it works and when it was last active. */
class AgentRenderer implements IListRenderer<IAgentRow, IAgentTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetAgentRow';
	readonly templateId = AgentRenderer.TEMPLATE_ID;
	private readonly templates = new Set<IAgentTemplate>();

	constructor(private readonly actions: IAgentActions) { }

	renderTemplate(container: HTMLElement): IAgentTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const warning = append(line, $('span.volt-fleet-warning-icon'));
		warning.appendChild(renderIcon(Codicon.warning));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing.volt-fleet-where'));
		const chips = append(trailing, $('span.volt-fleet-chips'));
		const project = append(trailing, $('span.volt-fleet-project'));
		const branch = append(trailing, $('span.volt-fleet-branch'));
		const changed = append(trailing, $('span.volt-fleet-changed'));
		const when = append(trailing, $('span.volt-fleet-when.volt-fleet-clock'));
		const actions = append(trailing, $('.volt-fleet-row-actions'));
		const template: IAgentTemplate = { tile, title, state, warning, description, chips, project, branch, changed, when, actions, store: new DisposableStore(), element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(element: IAgentRow, _index: number, t: IAgentTemplate): void {
		t.store.clear();
		t.element = element;
		const { row, warning } = element;
		clearNode(t.tile);
		t.tile.className = `volt-customize-tile volt-fleet-state-${row.state}`;
		t.tile.appendChild(renderIcon(stateIcon(row.state)));
		t.title.textContent = row.title || untitled();
		setAgentTooltip(t.title, row.model ? localize('voltFleet.modelTip', "{0}\nModel: {1}", row.title || untitled(), row.model) : undefined);
		t.warning.style.display = warning ? '' : 'none';
		setAgentTooltip(t.warning, warning);
		t.description.textContent = row.task || localize('voltFleet.noTask', "No prompt yet");
		setAgentTooltip(t.description, row.task || undefined);

		clearNode(t.chips);
		const chip = (icon: ThemeIcon, count: number, tip: string) => {
			const el = append(t.chips, $('span.volt-fleet-chip'));
			el.appendChild(renderIcon(icon));
			append(el, $('span')).textContent = String(count);
			setAgentTooltip(el, tip);
		};
		if (row.subagents) {
			chip(Codicon.typeHierarchySub, row.subagents, row.subagents === 1 ? localize('voltFleet.chip.subagent', "1 subagent at work") : localize('voltFleet.chip.subagents', "{0} subagents at work", row.subagents));
		}
		if (row.queued) {
			chip(Codicon.listOrdered, row.queued, row.queued === 1 ? localize('voltFleet.chip.queuedOne', "1 message waiting in its queue") : localize('voltFleet.chip.queued', "{0} messages waiting in its queue", row.queued));
		}
		if (element.processes) {
			chip(Codicon.terminal, element.processes, element.processes === 1 ? localize('voltFleet.chip.processOne', "1 background process running") : localize('voltFleet.chip.processes', "{0} background processes running", element.processes));
		}
		t.chips.style.display = t.chips.childElementCount ? '' : 'none';

		t.project.textContent = row.project;
		t.branch.textContent = row.branch ?? '';
		t.branch.style.display = row.branch ? '' : 'none';
		setAgentTooltip(t.branch, row.branch ? `${row.branch}${row.checkout ? `\n${row.checkout}` : ''}` : undefined);
		t.changed.style.display = row.changed ? '' : 'none';
		t.changed.textContent = !row.changed ? ''
			: row.changed === 1 ? localize('voltFleet.changedOne', "1 file")
				: localize('voltFleet.changedMany', "{0} files", row.changed);
		setAgentTooltip(t.changed, row.changed === undefined ? undefined : localize('voltFleet.changedTip', "Uncommitted changed files in {0}", row.checkout ?? ''));

		clearNode(t.actions);
		if (isWorkingFleetState(row.state) && row.state !== 'stopping') {
			rowAction(t.actions, t.store, Codicon.debugStop, localize('voltFleet.stopAgent', "Stop This Agent"), () => this.actions.stop(row));
		}
		t.actions.parentElement?.classList.toggle('has-actions', t.actions.childElementCount > 0);
		this.tickOne(t, Date.now());
	}

	disposeElement(_element: IAgentRow, _index: number, t: IAgentTemplate): void {
		t.store.clear();
		t.element = undefined;
	}

	disposeTemplate(t: IAgentTemplate): void {
		t.store.dispose();
		this.templates.delete(t);
	}

	tick(now: number): void {
		for (const t of this.templates) {
			this.tickOne(t, now);
		}
	}

	/** A working chat's badge carries how long its turn has run. */
	private tickOne(t: IAgentTemplate, now: number): void {
		const row = t.element?.row;
		if (!row) {
			return;
		}
		const label = stateLabel(row.state);
		t.state.textContent = row.since !== undefined && isWorkingFleetState(row.state) ? `${label} \u00b7 ${formatElapsed(now - row.since)}` : label;
		t.when.textContent = row.at ? fromNow(row.at, true) : '';
	}
}

//#region Subagent rows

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

interface ITaskItem {
	readonly task: IFleetTaskRow;
	/** The chat that started it. */
	readonly parent: string;
}

interface ITaskActions {
	stop(task: IFleetTaskRow): void;
}

interface ITaskTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly description: HTMLElement;
	readonly model: HTMLElement;
	readonly files: HTMLElement;
	readonly cost: HTMLElement;
	readonly clock: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
	element: ITaskItem | undefined;
}

/** A subagent: what it is doing and for which chat, its model, the files it touched, what it spent and how long it has run. */
class TaskRenderer implements IListRenderer<ITaskItem, ITaskTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetTaskRow';
	readonly templateId = TaskRenderer.TEMPLATE_ID;
	private readonly templates = new Set<ITaskTemplate>();

	constructor(private readonly actions: ITaskActions) { }

	renderTemplate(container: HTMLElement): ITaskTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row.volt-fleet-task'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing.volt-fleet-where'));
		const model = append(trailing, $('span.volt-fleet-project'));
		const files = append(trailing, $('span.volt-fleet-changed'));
		const cost = append(trailing, $('span.volt-fleet-changed'));
		const clock = append(trailing, $('span.volt-fleet-clock'));
		const actions = append(trailing, $('.volt-fleet-row-actions'));
		const template: ITaskTemplate = { tile, title, state, description, model, files, cost, clock, actions, store: new DisposableStore(), element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(item: ITaskItem, _index: number, t: ITaskTemplate): void {
		t.store.clear();
		t.element = item;
		const { task } = item;
		t.tile.parentElement!.className = `volt-customize-row volt-fleet-row volt-fleet-task volt-fleet-task-${task.state}`;
		clearNode(t.tile);
		t.tile.appendChild(renderIcon(taskIcon(task)));
		t.title.textContent = task.iteration ? localize('voltFleet.task.round', "{0} (round {1})", task.title, task.iteration) : task.title;
		t.state.textContent = task.stateLabel;
		t.description.textContent = [item.parent, task.detail].filter(Boolean).join(' \u00b7 ');
		setAgentTooltip(t.description, task.detail);
		t.model.textContent = task.modelLabel ?? task.kind ?? '';
		t.model.style.display = t.model.textContent ? '' : 'none';
		t.files.textContent = task.files ? (task.files === 1 ? localize('voltFleet.changedOne', "1 file") : localize('voltFleet.changedMany', "{0} files", task.files)) : '';
		t.files.style.display = task.files ? '' : 'none';
		t.cost.textContent = task.usd !== undefined && task.usd >= 0.005 ? `$${task.usd.toFixed(2)}` : '';
		t.cost.style.display = t.cost.textContent ? '' : 'none';
		clearNode(t.actions);
		if (task.cancellable || task.stopsTurn) {
			rowAction(t.actions, t.store, Codicon.debugStop, task.stopsTurn
				? localize('voltFleet.task.stopTurn', "Stop (stops the turn that runs it)")
				: localize('voltFleet.task.stop', "Stop This Subagent"), () => this.actions.stop(task));
		}
		t.actions.parentElement?.classList.toggle('has-actions', t.actions.childElementCount > 0);
		this.tickOne(t, Date.now());
	}

	disposeElement(_item: ITaskItem, _index: number, t: ITaskTemplate): void {
		t.store.clear();
		t.element = undefined;
	}

	disposeTemplate(t: ITaskTemplate): void {
		t.store.dispose();
		this.templates.delete(t);
	}

	tick(now: number): void {
		for (const t of this.templates) {
			this.tickOne(t, now);
		}
	}

	private tickOne(t: ITaskTemplate, now: number): void {
		const task = t.element?.task;
		if (!task) {
			return;
		}
		t.clock.textContent = task.endedAt !== undefined ? fromNow(task.endedAt, true) : task.startedAt !== undefined ? formatElapsed(now - task.startedAt) : '';
	}
}

//#endregion

//#region Queue rows

interface IQueueItem {
	readonly entry: IFleetQueueRow;
	readonly chat: string;
}

interface IQueueActions {
	sendNow(entry: IFleetQueueRow): void;
	remove(entry: IFleetQueueRow): void;
}

interface IQueueTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly description: HTMLElement;
	readonly clock: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

/** A message waiting in a chat's queue: what it says, whose queue and where in it, and how long it has waited. */
class QueueRenderer implements IListRenderer<IQueueItem, IQueueTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetQueueRow';
	readonly templateId = QueueRenderer.TEMPLATE_ID;

	constructor(private readonly actions: IQueueActions) { }

	renderTemplate(container: HTMLElement): IQueueTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row.volt-fleet-queue'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing'));
		const clock = append(trailing, $('span.volt-fleet-clock'));
		const actions = append(trailing, $('.volt-fleet-row-actions'));
		return { tile, title, state, description, clock, actions, store: new DisposableStore() };
	}

	renderElement(item: IQueueItem, _index: number, t: IQueueTemplate): void {
		t.store.clear();
		const { entry } = item;
		clearNode(t.tile);
		t.tile.appendChild(renderIcon(entry.held ? Codicon.edit : entry.paused && entry.position === 1 ? Codicon.debugPause : Codicon.listOrdered));
		t.title.textContent = entry.text || localize('voltFleet.queue.empty', "(an attachment)");
		setAgentTooltip(t.title, entry.text);
		const badge = entry.held ? localize('voltFleet.queue.held', "Editing")
			: entry.position > 1 ? localize('voltFleet.queue.position', "{0} of {1}", entry.position, entry.of)
				: entry.paused ? localize('voltFleet.queue.paused', "Paused")
					: localize('voltFleet.queue.next', "Next");
		t.state.textContent = badge;
		const why = entry.position > 1 ? undefined
			: entry.paused ? localize('voltFleet.queue.pausedTip', "The queue is paused")
				: entry.behindTurn ? localize('voltFleet.queue.behind', "Goes when the running turn ends") : undefined;
		t.description.textContent = [item.chat, why].filter(Boolean).join(' \u00b7 ');
		t.clock.textContent = fromNow(entry.at, true);
		setAgentTooltip(t.clock, localize('voltFleet.queue.queuedAt', "Queued {0}", new Date(entry.at).toLocaleTimeString()));
		clearNode(t.actions);
		if (!entry.held) {
			rowAction(t.actions, t.store, Codicon.send, localize('voltFleet.queue.sendNow', "Send Now"), () => this.actions.sendNow(entry));
		}
		rowAction(t.actions, t.store, Codicon.trash, localize('voltFleet.queue.remove', "Remove from Queue"), () => this.actions.remove(entry));
		t.actions.parentElement?.classList.toggle('has-actions', true);
	}

	disposeElement(_item: IQueueItem, _index: number, t: IQueueTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: IQueueTemplate): void {
		t.store.dispose();
	}
}

//#endregion

interface IStatCell {
	readonly button: HTMLElement;
	readonly label: string;
	readonly value: HTMLElement;
	readonly sub: HTMLElement;
}

type StatKey = 'working' | 'needsYou' | 'background' | 'finished' | 'subagents' | 'changed';

/**
 * Fleet: the control panel for everything the user's agents are doing. Across the top, the numbers
 * (working, waiting on you, in the background, finished, subagents, changed files), then a filter
 * that narrows every group and the actions that act on all of them at once (stop every agent, stop
 * everything in the background). Then the groups, each hidden while it is empty: what waits on
 * the user ("Needs you", answerable in place), every subagent any chat started ("Subagents",
 * stoppable), every message waiting in a chat's queue ("Queue": send it now or drop it), what
 * runs without an agent's turn ("Background": terminals, builds, watched jobs, timers, each
 * opening to its output, a finished one staying until looked at), and what every chat is doing
 * ("Agents"), with a warning where chats step on each other. Opened from the sidebar footer;
 * laid out like Customize.
 */
export class AgentFleetPage extends EditorPane {

	static readonly ID = AGENT_FLEET_PAGE_EDITOR_ID;

	private rootEl!: HTMLElement;
	private bodyEl!: HTMLElement;
	private scroll!: DomScrollableElement;
	private readonly stats = new Map<StatKey, IStatCell>();
	private needsSection!: HTMLElement;
	private needsCount!: HTMLElement;
	private needsCard!: HTMLElement;
	private needsHost!: HTMLElement;
	private taskSection!: HTMLElement;
	private taskCount!: HTMLElement;
	private taskHost!: HTMLElement;
	private queueSection!: HTMLElement;
	private queueCount!: HTMLElement;
	private queueHost!: HTMLElement;
	private filterBox!: InputBox;
	private query = '';
	private noMatches!: HTMLElement;
	private stopAgentsButton!: HTMLElement;
	private stopBackgroundButton!: HTMLElement;
	private processSection!: HTMLElement;
	private processCount!: HTMLElement;
	private processCard!: HTMLElement;
	private processHost!: HTMLElement;
	private processEmpty!: HTMLElement;
	private clearFinished!: HTMLElement;
	private agentsSection!: HTMLElement;
	private agentsCount!: HTMLElement;
	private agentsCard!: HTMLElement;
	private agentsHost!: HTMLElement;
	private agentsEmpty!: HTMLElement;
	private syncedEl!: HTMLElement;
	private refreshButton!: HTMLButtonElement;
	private needsList!: WorkbenchList<INeedsYouItem>;
	private processList!: WorkbenchList<IProcessRow>;
	private agentsList!: WorkbenchList<IAgentRow>;
	private taskList!: WorkbenchList<ITaskItem>;
	private queueList!: WorkbenchList<IQueueItem>;
	private issues: AgentFleetIssues | undefined;
	/** The Machines tab; undefined where there are no cloud machines (the browser workbench). */
	private machines: AgentFleetMachines | undefined;
	private ask: FleetAskPanel | undefined;
	private askButton!: HTMLButtonElement;
	private readonly fleetStorage: IStorageService;
	/** Which group the page shows: all of them, or one. */
	private tab: FleetTab = 'agents';
	/** The user picked a tab on this page: the default no longer moves it. */
	private tabPicked = false;
	private readonly tabButtons = new Map<FleetTab, HTMLButtonElement>();
	private tabIndicator!: HTMLElement;
	private ticketsCountEl: HTMLElement | undefined;
	private tabEmpty!: HTMLElement;
	private lastDimension: Dimension | undefined;
	private taskRenderer!: TaskRenderer;
	private taskHeight = 0;
	private queueHeight = 0;
	private tasksShown: string | undefined;
	private queueShown: string | undefined;
	/** What the bulk actions act on, as last painted. */
	private workingIds: string[] = [];
	private runningProcessIds: string[] = [];
	private processRenderer!: ProcessRenderer;
	private agentRenderer!: AgentRenderer;
	private needsHeight = 0;
	private agentsHeight = 0;
	private shown = false;
	private processDetail: ProcessDetailPanel | undefined;
	private pageEl!: HTMLElement;
	/** The background row opened to its details. */
	private expandedId: string | undefined;
	/** What each list last drew, to skip redraws that would change nothing. */
	private needsShown: string | undefined;
	private processesShown: string | undefined;
	private agentsShown: string | undefined;

	private readonly watching = this._register(new MutableDisposable());
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 0));
	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint();
		this.clock.schedule();
	}, CLOCK_MS));
	private readonly ticker = this._register(new RunOnceScheduler(() => {
		const now = Date.now();
		this.processRenderer.tick(now);
		this.processDetail?.tick(now);
		this.agentRenderer.tick(now);
		this.taskRenderer.tick(now);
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
	) {
		super(AgentFleetPage.ID, group, telemetryService, themeService, storageService);
		this.fleetStorage = storageService;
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
	}

	protected override createEditor(parent: HTMLElement): void {
		this.rootEl = append(parent, $('.volt-customize-root.volt-fleet-page'));
		this.rootEl.tabIndex = -1;
		const main = append(this.rootEl, $('.volt-customize-main'));
		const page = this.pageEl = append(main, $('.volt-customize'));

		const header = append(page, $('.volt-customize-header-area'));
		const top = append(header, $('.volt-customize-top.volt-fleet-top'));
		append(top, $('h2.volt-fleet-title')).textContent = localize('voltFleet.title', "Fleet");
		this.syncedEl = append(top, $('span.volt-fleet-synced'));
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
		// A chat about the fleet, on the page's right edge (both tabs).
		this.askButton = append(top, $('button.volt-customize-icon-button.volt-fleet-ask-toggle')) as HTMLButtonElement;
		this.askButton.type = 'button';
		this.askButton.setAttribute('aria-label', localize('voltFleet.ask', "Ask about the Fleet"));
		this.askButton.appendChild(renderIcon(Codicon.commentDiscussion));
		setAgentTooltip(this.askButton, localize('voltFleet.ask', "Ask about the Fleet"));
		this._register(addDisposableListener(this.askButton, EventType.CLICK, () => this.ask?.toggle()));

		// Two underlined tabs on the header's hairline: Issues, then Agents (the stats, the filter and the groups).
		// One bar slides under the shown tab.
		const ticketsAvailable = !!this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentTicketService));
		const tabsRow = append(header, $('.volt-fleet-tabs'));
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
			this._register(addDisposableListener(chip, EventType.CLICK, () => {
				this.tabPicked = true;
				this.showTab(id);
			}));
			this.tabButtons.set(id, chip);
			return chip;
		};
		if (ticketsAvailable) {
			this.ticketsCountEl = append(tab('tickets', localize('voltFleet.tab.issues', "Issues"), createHomeStatusIcon()), $('span.volt-fleet-tab-count'));
		}
		tab('agents', localize('voltFleet.tab.agents', "Agents"), createHomeChatsIcon());
		const machinesAvailable = this.cloudMachines.available;
		if (machinesAvailable) {
			const icon = $('span.volt-fleet-tab-icon');
			icon.appendChild(renderIcon(Codicon.vm));
			tab('machines', localize('voltFleet.tab.machines', "Machines"), icon);
		}
		this.tab = this.defaultTab();

		this.bodyEl = $('.volt-customize-body');
		const listEl = append(this.bodyEl, $('.volt-customize-list'));
		this.scroll = this._register(createAgentScrollable(this.bodyEl));
		append(page, this.scroll.getDomNode()).classList.add('volt-customize-scroll');

		const statsEl = append(listEl, $('.volt-fleet-stats'));
		statsEl.setAttribute('role', 'group');
		statsEl.setAttribute('aria-label', localize('voltFleet.overview', "Overview"));
		const grid = append(statsEl, $('.volt-fleet-stats-grid'));

		// The filter narrows every group; the buttons act on everything at once.
		const toolbar = append(listEl, $('.volt-fleet-toolbar'));
		const filterHost = append(toolbar, $('.volt-fleet-filter'));
		append(filterHost, $('span.volt-fleet-filter-icon')).appendChild(renderIcon(Codicon.filter));
		this.filterBox = this._register(new InputBox(filterHost, this.contextViewService, {
			placeholder: localize('voltFleet.filter', "Filter chats, subagents, queued messages and processes"),
			ariaLabel: localize('voltFleet.filterAria', "Filter Fleet"),
			// The placeholder says it already: no hover repeating it.
			tooltip: '',
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this.filterBox.onDidChange(value => {
			this.query = value.trim();
			this.paint();
		}));
		this._register(addDisposableListener(this.filterBox.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.filterBox.value) {
				EventHelper.stop(e, true);
				this.filterBox.value = '';
			}
		}));
		const stopAgents = this._register(createVoltButton(toolbar, 'secondary'));
		stopAgents.label = localize('voltFleet.stopAll', "Stop All Agents");
		stopAgents.element.classList.add('volt-fleet-button');
		setAgentTooltip(stopAgents.element, localize('voltFleet.stopAllTip', "Stop every chat that is running a turn"));
		this._register(stopAgents.onDidClick(() => void this.stopAllAgents()));
		this.stopAgentsButton = stopAgents.element;
		const stopBackground = this._register(createVoltButton(toolbar, 'secondary'));
		stopBackground.label = localize('voltFleet.stopBackground', "Stop Background");
		stopBackground.element.classList.add('volt-fleet-button');
		setAgentTooltip(stopBackground.element, localize('voltFleet.stopBackgroundTip', "Stop every process running in the background (timers keep going)"));
		this._register(stopBackground.onDidClick(() => void this.stopAllBackground()));
		this.stopBackgroundButton = stopBackground.element;
		// Cmd/Ctrl+F or / anywhere on the page goes to the filter.
		this._register(addDisposableListener(this.rootEl, EventType.KEY_DOWN, e => {
			const target = e.target as HTMLElement | null;
			const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
			// The Issues tab has its own filter and keys; Machines has no filter.
			if (this.tab !== 'agents') {
				return;
			}
			if (((e.metaKey || e.ctrlKey) && e.key === 'f') || (e.key === '/' && !typing)) {
				EventHelper.stop(e, true);
				this.filterBox.focus();
				this.filterBox.select();
			}
		}));
		this.tabEmpty = append(listEl, $('.volt-customize-message.volt-fleet-empty.volt-fleet-tab-empty'));
		this.noMatches = append(listEl, $('.volt-customize-message.volt-fleet-empty.volt-fleet-no-matches'));

		const section = (title: string) => {
			const el = append(listEl, $('.volt-customize-section'));
			const head = append(el, $('.volt-customize-section-header'));
			const heading = append(head, $('h3.volt-customize-section-title'));
			append(heading, $('span')).textContent = title;
			const count = append(heading, $('span.count'));
			const actions = append(head, $('.volt-customize-section-actions'));
			return { el, count, actions };
		};

		const needs = section(localize('voltFleet.needsYou', "Needs you"));
		this.needsSection = needs.el;
		this.needsCount = needs.count;
		this.needsCard = append(needs.el, $('.volt-customize-card'));
		this.needsHost = append(this.needsCard, $('.volt-fleet-list'));

		// Where work starts: every ticket by where it stands, Linear-style, edge to edge under the tabs.
		if (ticketsAvailable) {
			const issuesHost = append(page, $('.volt-fleet-issues-host'));
			this.issues = this._register(this.instantiationService.createInstance(AgentFleetIssues, issuesHost));
			this._register(this.issues.onDidChangeCounts(() => this.paintTabs()));
		}

		const tasks = section(localize('voltFleet.subagents', "Subagents"));
		this.taskSection = tasks.el;
		this.taskCount = tasks.count;
		this.taskHost = append(append(tasks.el, $('.volt-customize-card')), $('.volt-fleet-list'));

		const queue = section(localize('voltFleet.queue', "Queue"));
		this.queueSection = queue.el;
		this.queueCount = queue.count;
		this.queueHost = append(append(queue.el, $('.volt-customize-card')), $('.volt-fleet-list'));

		const background = section(localize('voltFleet.background', "Background"));
		this.processSection = background.el;
		this.processCount = background.count;
		const clear = this._register(createVoltButton(background.actions, 'ghost'));
		clear.label = localize('voltFleet.clearFinished', "Clear Finished");
		clear.element.classList.add('volt-fleet-button');
		setAgentTooltip(clear.element, localize('voltFleet.clearFinishedTip', "Take every finished process off this page"));
		this._register(clear.onDidClick(() => this.dismissFinished()));
		this.clearFinished = clear.element;
		this.processEmpty = append(background.el, $('.volt-customize-message.volt-fleet-empty'));
		this.processEmpty.textContent = localize('voltFleet.backgroundEmpty', "Nothing runs in the background. Terminals, builds, watched jobs and timers your agents start show here, and stay until you have seen how they ended.");
		this.processCard = append(background.el, $('.volt-customize-card'));
		this.processHost = append(this.processCard, $('.volt-fleet-list.volt-fleet-process-list'));

		const agents = section(localize('voltFleet.agents', "Agents"));
		this.agentsSection = agents.el;
		this.agentsCount = agents.count;
		this.agentsEmpty = append(agents.el, $('.volt-customize-message.volt-fleet-empty'));
		this.agentsEmpty.textContent = localize('voltFleet.agentsEmpty', "No chat is working or was active in the last day");
		this.agentsCard = append(agents.el, $('.volt-customize-card'));
		this.agentsHost = append(this.agentsCard, $('.volt-fleet-list'));

		// Readouts, not buttons: the groups they count are on this tab already.
		const stat = (key: StatKey, icon: ThemeIcon, label: string) => {
			const button = append(grid, $('.volt-fleet-stat'));
			// The count and its icon on top, then what it counts and a quieter line under it.
			const head = append(button, $('span.head'));
			const value = append(head, $('span.value'));
			append(head, $('span.icon')).appendChild(renderIcon(icon));
			const copy = append(button, $('span.copy'));
			append(copy, $('span.label')).textContent = label;
			const sub = append(copy, $('span.sub'));
			this.stats.set(key, { button, label, value, sub });
		};
		stat('working', Codicon.pulse, localize('voltFleet.stat.working', "Working"));
		stat('needsYou', Codicon.bell, localize('voltFleet.stat.needsYou', "Needs you"));
		stat('background', Codicon.terminal, localize('voltFleet.stat.background', "Background"));
		stat('finished', Codicon.checkAll, localize('voltFleet.stat.finished', "Finished"));
		stat('subagents', Codicon.typeHierarchySub, localize('voltFleet.stat.subagents', "Subagents"));
		stat('changed', Codicon.diffMultiple, localize('voltFleet.stat.changed', "Changed files"));

		// Machines: its own stats and groups, in the same column as the Agents tab's.
		if (machinesAvailable) {
			this.machines = this._register(this.instantiationService.createInstance(AgentFleetMachines, listEl, {
				hasChat: chatId => !!this.history.get(chatId),
				openChat: chatId => this.openChat(chatId),
			}));
			this._register(this.machines.onDidPaint(() => this.scroll.scanDomNode()));
		}

		this.createLists();
		this.ask = this._register(this.instantiationService.createInstance(FleetAskPanel, this.rootEl, this.group));
		const syncAsk = () => {
			this.askButton.classList.toggle('open', !!this.ask?.isOpen);
			this.askButton.setAttribute('aria-pressed', String(!!this.ask?.isOpen));
		};
		// The page beside the panel got wider or narrower: its lists take the new width.
		this._register(this.ask.onDidChangeLayout(() => {
			syncAsk();
			if (this.lastDimension) {
				this.layout(this.lastDimension);
			}
		}));
		syncAsk();
		this.applyTab();
		this.paint();
	}

	private createLists(): void {
		const actions: INeedsActions = {
			open: item => this.openChat(item.chatId),
			respond: (item, effect) => {
				if (item.requestId) {
					this.runtime.respondToAccessRequest(item.requestId, effect);
				}
			},
			answer: (item, option) => {
				if (!item.requestId || !item.questionId) {
					return;
				}
				const sent = this.runtime.respondToQuestions(item.requestId, { outcome: 'answered', answers: [{ questionId: item.questionId, optionIds: [option.id] }] });
				// Its turn ended: no agent waits for the answer any more, so the chat takes it as a message.
				if (!sent) {
					this.openChat(item.chatId);
				}
			},
		};
		this.needsList = this._register(this.instantiationService.createInstance(WorkbenchList<INeedsYouItem>, 'voltFleetNeedsYou', this.needsHost, new RowDelegate<INeedsYouItem>(NeedsRenderer.TEMPLATE_ID), [new NeedsRenderer(actions)], {
			identityProvider: { getId: (item: INeedsYouItem) => item.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.needsAria', "Chats waiting on you"),
				getAriaLabel: (item: INeedsYouItem) => `${kindLabel(item)}, ${item.title || untitled()}, ${item.project}, ${item.detail || fallbackDetail(item)}, ${waitText(item.since, Date.now())}`,
			},
		}));
		this._register(this.needsList.onDidOpen(e => e.element && this.openChat(e.element.chatId)));

		const processActions: IProcessActions = {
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
		this.processRenderer = new ProcessRenderer(processActions);
		// Its details: a panel on the page's right edge, like the Machines tab's.
		this.processDetail = this._register(new ProcessDetailPanel(this.pageEl, processActions, () => {
			this.collapse();
			this.paint();
			this.processList.domFocus();
		}));
		this._register(addDisposableListener(this.processHost, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.expandedId) {
				EventHelper.stop(e, true);
				this.collapse();
				this.paint();
			}
		}));
		this.processList = this._register(this.instantiationService.createInstance(WorkbenchList<IProcessRow>, 'voltFleetBackground', this.processHost, new RowDelegate<IProcessRow>(ProcessRenderer.TEMPLATE_ID), [this.processRenderer], {
			identityProvider: { getId: (row: IProcessRow) => row.process.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.backgroundAria', "Background processes"),
				getAriaLabel: (row: IProcessRow) => [processKindLabel(row.process.kind), row.process.title, processStateLabel(row.process), row.chat, row.process.line, processClock(row.process, Date.now())].filter(Boolean).join(', '),
			},
		}));
		this._register(this.processList.onDidOpen(e => e.element && this.toggle(e.element.process.id)));

		this.agentRenderer = new AgentRenderer({ stop: row => void this.orchestrator.cancel(row.id) });
		this.agentsList = this._register(this.instantiationService.createInstance(WorkbenchList<IAgentRow>, 'voltFleetAgents', this.agentsHost, new RowDelegate<IAgentRow>(AgentRenderer.TEMPLATE_ID), [this.agentRenderer], {
			identityProvider: { getId: (element: IAgentRow) => element.row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.agentsAria', "Agents"),
				getAriaLabel: (element: IAgentRow) => [stateLabel(element.row.state), element.row.title || untitled(), element.row.task, element.row.project, element.row.branch, element.warning].filter(Boolean).join(', '),
			},
		}));
		this._register(this.agentsList.onDidOpen(e => e.element && this.openChat(e.element.row.id)));

		this.taskRenderer = new TaskRenderer({ stop: task => this.stopTask(task) });
		this.taskList = this._register(this.instantiationService.createInstance(WorkbenchList<ITaskItem>, 'voltFleetSubagents', this.taskHost, new RowDelegate<ITaskItem>(TaskRenderer.TEMPLATE_ID), [this.taskRenderer], {
			identityProvider: { getId: (item: ITaskItem) => item.task.taskId },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.subagentsAria', "Subagents"),
				getAriaLabel: (item: ITaskItem) => [item.task.title, item.task.stateLabel, item.parent, item.task.detail, item.task.modelLabel].filter(Boolean).join(', '),
			},
		}));
		this._register(this.taskList.onDidOpen(e => e.element && this.openChat(e.element.task.openable ? e.element.task.chatId : e.element.task.parentId)));

		this.queueList = this._register(this.instantiationService.createInstance(WorkbenchList<IQueueItem>, 'voltFleetQueue', this.queueHost, new RowDelegate<IQueueItem>(QueueRenderer.TEMPLATE_ID), [new QueueRenderer({
			sendNow: entry => void this.sendNow(entry),
			remove: entry => void this.orchestrator.dispatch({ type: 'queue.remove', threadId: entry.chatId, itemId: entry.itemId }),
		})], {
			identityProvider: { getId: (item: IQueueItem) => item.entry.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleet.queueAria', "Queued messages"),
				getAriaLabel: (item: IQueueItem) => `${item.entry.text}, ${item.chat}, ${item.entry.position} of ${item.entry.of}`,
			},
		}));
		this._register(this.queueList.onDidOpen(e => e.element && this.openChat(e.element.entry.chatId)));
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

	/** Agents, unless the user last left Fleet on Issues. */
	private defaultTab(): FleetTab {
		const last = this.fleetStorage.get(FLEET_TAB_KEY, StorageScope.PROFILE);
		if (last === 'machines' && this.cloudMachines.available) {
			return 'machines';
		}
		return this.ticketsCountEl && last === 'tickets' ? 'tickets' : 'agents';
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
		if (this.lastDimension) {
			this.layout(this.lastDimension);
		}
		this.scroll.setScrollPosition({ scrollTop: 0 });
	}

	/** The tab's content shows, the other's hides (classes, so paint keeps setting each group's own display). */
	private applyTab(): void {
		this.rootEl.classList.toggle('volt-fleet-tab-agents', this.tab === 'agents');
		this.rootEl.classList.toggle('volt-fleet-tab-tickets', this.tab === 'tickets');
		this.rootEl.classList.toggle('volt-fleet-tab-machines', this.tab === 'machines');
		this.issues?.setVisible(this.shown && this.tab === 'tickets');
		this.machines?.setVisible(this.shown && this.tab === 'machines');
		this.ask?.setScope(this.tab === 'tickets' ? 'tickets' : 'agents');
		for (const [id, chip] of this.tabButtons) {
			chip.classList.toggle('active', id === this.tab);
			chip.setAttribute('aria-selected', String(id === this.tab));
		}
		this.placeTabIndicator();
	}

	/** Slides the bar under the shown tab; the first time it appears in place. */
	private placeTabIndicator(): void {
		const chip = this.tabButtons.get(this.tab);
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

	/** The Tickets tab's count; until the user picks a tab, a tracker found later moves the page to Tickets. */
	private paintTabs(): void {
		const count = this.issues?.openCount ?? 0;
		const needs = this.issues?.needsYouCount ?? 0;
		if (this.ticketsCountEl) {
			this.ticketsCountEl.textContent = needs ? String(needs) : count ? String(count) : '';
			this.ticketsCountEl.classList.toggle('needs-you', needs > 0);
		}
		if (!this.tabPicked && this.tab !== this.defaultTab()) {
			this.showTab(this.defaultTab());
			return;
		}
		// The Issues tab says itself when it is empty.
		this.tabEmpty.style.display = 'none';
	}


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

	private fitProcessList(): void {
		const height = this.processList.contentHeight;
		this.processHost.style.height = `${height}px`;
		this.processList.layout(height, this.processHost.clientWidth || undefined);
		this.scroll?.scanDomNode();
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

	private paintStats(stats: IFleetStats): void {
		const set = (key: StatKey, value: string, sub: string, tone?: 'active' | 'warning' | 'error' | 'success') => {
			const cell = this.stats.get(key);
			if (!cell) {
				return;
			}
			cell.value.textContent = value;
			cell.sub.textContent = sub;
			cell.button.className = `volt-fleet-stat${tone ? ` ${tone}` : ''}${value === '0' || value === '\u2013' ? ' zero' : ''}`;
			cell.button.setAttribute('aria-label', `${cell.label}: ${value}, ${sub}`);
		};
		set('working', String(stats.working),
			stats.agents === 1 ? localize('voltFleet.stat.ofAgent', "of 1 agent") : localize('voltFleet.stat.ofAgents', "of {0} agents", stats.agents),
			stats.working ? 'active' : undefined);
		set('needsYou', String(stats.needsYou),
			stats.needsYou ? localize('voltFleet.stat.waiting', "waiting on you") : localize('voltFleet.stat.clear', "all clear"),
			stats.needsYou ? 'warning' : undefined);
		set('background', String(stats.background),
			stats.timers ? (stats.timers === 1 ? localize('voltFleet.stat.timer', "running, 1 timer") : localize('voltFleet.stat.timers', "running, {0} timers", stats.timers)) : localize('voltFleet.stat.running', "running"),
			stats.background ? 'active' : undefined);
		set('finished', String(stats.finished),
			stats.finishedFailed ? localize('voltFleet.stat.failed', "{0} failed", stats.finishedFailed) : stats.finished ? localize('voltFleet.stat.toSee', "to look at") : localize('voltFleet.stat.nothingNew', "nothing new"),
			stats.finishedFailed ? 'error' : stats.finished ? 'success' : undefined);
		set('subagents', String(stats.subagents),
			stats.queued ? (stats.queued === 1 ? localize('voltFleet.stat.queuedOne', "1 message queued") : localize('voltFleet.stat.queued', "{0} messages queued", stats.queued)) : localize('voltFleet.stat.atWork', "at work"),
			stats.subagents ? 'active' : undefined);
		set('changed', stats.changed === undefined ? '\u2013' : String(stats.changed),
			stats.changed === undefined ? localize('voltFleet.stat.notRead', "not read yet")
				: stats.checkouts === 1 ? localize('voltFleet.stat.checkout', "in 1 checkout")
					: stats.checkouts ? localize('voltFleet.stat.checkouts', "in {0} checkouts", stats.checkouts) : localize('voltFleet.stat.clean', "all clean"));
	}

	private chatTitle(chatId: string): string {
		return this.history.get(chatId)?.title || this.orchestrator.getThread(chatId)?.title || untitled();
	}

	private paint(): void {
		if (!this.rootEl) {
			return;
		}
		this.paintHeader();

		const q = this.query;
		const allNeeds = this.board.needsYou();
		const needs = q ? allNeeds.filter(item => fleetMatches(q, item.title, item.project, item.detail, kindLabel(item))) : allNeeds;
		this.needsCount.textContent = needs.length ? String(needs.length) : '';
		// With nothing waiting the section is left out: the overview says "all clear".
		this.needsSection.style.display = needs.length ? '' : 'none';
		// Rows are redrawn only when what they show changed: a redraw under the pointer would eat a click on Allow.
		const now = Date.now();

		// Subagents and queued messages of the chats this window lists.
		const listedChats = new Set(this.history.list({ inWindow: true }).map(meta => meta.id));
		for (const id of Object.keys(this.orchestrator.getState().threads)) {
			if (!this.history.get(id)) {
				listedChats.add(id);
			}
		}
		const state = this.orchestrator.getState();
		const allTasks = buildFleetTasks(state, now, { chats: listedChats }).map((task): ITaskItem => ({ task, parent: this.chatTitle(task.parentId) }));
		const taskItems = q ? allTasks.filter(item => fleetMatches(q, item.task.title, item.task.detail, item.parent, item.task.modelLabel, item.task.stateLabel)) : allTasks;
		const liveTasks = allTasks.filter(item => item.task.state === 'running' || item.task.state === 'waiting' || item.task.state === 'queued').length;
		this.taskSection.style.display = taskItems.length ? '' : 'none';
		this.taskCount.textContent = liveTasks ? localize('voltFleet.count.live', "{0} at work", liveTasks) : '';
		const tasksShown = JSON.stringify(taskItems.map(item => [{ ...item.task, startedAt: 0 }, item.parent, item.task.endedAt ? fromNow(item.task.endedAt, true) : '']));
		if (tasksShown !== this.tasksShown) {
			this.tasksShown = tasksShown;
			this.taskHeight = this.setRows(this.taskList, this.taskHost, taskItems);
		}

		const allQueue = buildFleetQueue(state, { chats: listedChats }).map((entry): IQueueItem => ({ entry, chat: this.chatTitle(entry.chatId) }));
		const queueItems = q ? allQueue.filter(item => fleetMatches(q, item.entry.text, item.chat)) : allQueue;
		this.queueSection.style.display = queueItems.length ? '' : 'none';
		const queueChats = new Set(allQueue.map(item => item.entry.chatId)).size;
		this.queueCount.textContent = allQueue.length ? (queueChats > 1 ? localize('voltFleet.count.queue', "{0} in {1} chats", allQueue.length, queueChats) : String(allQueue.length)) : '';
		const queueShown = JSON.stringify(queueItems.map(item => [item, fromNow(item.entry.at, true)]));
		if (queueShown !== this.queueShown) {
			this.queueShown = queueShown;
			this.queueHeight = this.setRows(this.queueList, this.queueHost, queueItems);
		}

		const needsShown = JSON.stringify(needs.map(item => [item, waitText(item.since, now)]));
		if (needsShown !== this.needsShown) {
			this.needsShown = needsShown;
			this.needsHeight = this.setRows(this.needsList, this.needsHost, needs);
		}

		const background = this.processes.board();
		const allListed = [...background.running, ...background.finished];
		const listed = q ? allListed.filter(process => fleetMatches(q, process.title, process.command, process.line, process.error, this.chatTitle(process.chatId), processKindLabel(process.kind))) : allListed;
		this.runningProcessIds = background.running.filter(process => process.state !== 'scheduled' && this.processes.canStop(process)).map(process => process.id);
		if (this.expandedId && !listed.some(process => process.id === this.expandedId)) {
			this.expandedId = undefined;
			this.tailReader.cancel();
		}
		const processRows = listed.map((process): IProcessRow => ({
			process,
			chat: this.chatTitle(process.chatId),
			canStop: this.processes.canStop(process),
			canRestart: this.processes.canRestart(process),
			canReveal: this.processes.canReveal(process),
		}));
		const running = background.running.length;
		const finished = background.finished.length;
		this.processCount.textContent = [
			running ? localize('voltFleet.count.running', "{0} running", running) : '',
			finished ? localize('voltFleet.count.finished', "{0} finished", finished) : '',
		].filter(Boolean).join(' \u00b7 ');
		this.clearFinished.style.display = finished ? '' : 'none';
		this.processEmpty.style.display = listed.length || q ? 'none' : '';
		this.processCard.style.display = listed.length ? '' : 'none';
		// While filtering, a group with nothing that matches is left out.
		this.processSection.style.display = !listed.length && q ? 'none' : '';
		const processesShown = JSON.stringify(processRows);
		if (processesShown !== this.processesShown) {
			this.processesShown = processesShown;
			const focused = this.processList.getFocus()[0];
			this.processList.splice(0, this.processList.length, processRows);
			if (focused !== undefined && focused < processRows.length) {
				this.processList.setFocus([focused]);
			}
			this.fitProcessList();
		}
		// The picked row shows in the details panel and stays marked in the list.
		const pickedAt = this.expandedId ? processRows.findIndex(row => row.process.id === this.expandedId) : -1;
		this.processList.setSelection(pickedAt >= 0 ? [pickedAt] : []);
		if (this.processDetail?.show(pickedAt >= 0 ? processRows[pickedAt] : undefined)) {
			this.rootEl.classList.toggle('volt-fleet-process-detail-open', pickedAt >= 0);
			// The column just changed width: the lists measure again.
			if (this.lastDimension) {
				this.layout(this.lastDimension);
			}
		}

		const byChat = overlapsByChat(this.board.overlaps());
		const counts = fleetProcessCounts(background);
		const boardRows = this.board.rows();
		const matchingRows = q ? boardRows.filter(row => fleetMatches(q, row.title, row.task, row.project, row.branch, row.model, stateLabel(row.state))) : boardRows;
		const rows = matchingRows.map((row): IAgentRow => ({ row, warning: byChat.get(row.id)?.map(overlapText).join('\n'), processes: counts.get(row.id) ?? 0 }));
		this.workingIds = boardRows.filter(row => isWorkingFleetState(row.state) && row.state !== 'stopping').map(row => row.id);
		this.agentsCount.textContent = rows.length ? String(rows.length) : '';
		this.agentsEmpty.style.display = rows.length || q ? 'none' : '';
		this.agentsSection.style.display = !rows.length && q ? 'none' : '';
		this.agentsCard.style.display = rows.length ? '' : 'none';
		const agentsShown = JSON.stringify(rows.map(element => [{ ...element.row, at: 0 }, element.warning, element.processes, element.row.at ? fromNow(element.row.at, true) : '']));
		if (agentsShown !== this.agentsShown) {
			this.agentsShown = agentsShown;
			this.agentsHeight = this.setRows(this.agentsList, this.agentsHost, rows);
		}

		this.paintStats(fleetStats(boardRows, allNeeds.length, background));
		this.stopAgentsButton.style.display = this.workingIds.length ? '' : 'none';
		this.stopBackgroundButton.style.display = this.runningProcessIds.length ? '' : 'none';
		const nothing = !!q && !needs.length && !taskItems.length && !queueItems.length && !listed.length && !rows.length;
		this.noMatches.style.display = nothing ? '' : 'none';
		this.noMatches.textContent = nothing ? localize('voltFleet.noMatches', "Nothing matches \u201c{0}\u201d", q) : '';
		this.paintTabs();

		this.scroll.scanDomNode();
	}

	/** Replaces a list's rows, keeping the focused row where it still exists. */
	private setRows<T>(list: WorkbenchList<T>, host: HTMLElement, rows: readonly T[]): number {
		const focused = list.getFocus()[0];
		const height = rows.length * ROW_HEIGHT;
		host.style.height = `${height}px`;
		list.layout(height, host.clientWidth || undefined);
		list.splice(0, list.length, rows);
		if (focused !== undefined && focused < rows.length) {
			list.setFocus([focused]);
		}
		return height;
	}

	override layout(dimension: Dimension): void {
		this.lastDimension = dimension;
		this.rootEl.style.height = `${dimension.height}px`;
		this.rootEl.style.width = `${dimension.width}px`;
		this.needsList.layout(this.needsHeight, this.needsHost.clientWidth || undefined);
		this.fitProcessList();
		this.agentsList.layout(this.agentsHeight, this.agentsHost.clientWidth || undefined);
		this.taskList.layout(this.taskHeight, this.taskHost.clientWidth || undefined);
		this.queueList.layout(this.queueHeight, this.queueHost.clientWidth || undefined);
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
		if (this.needsList?.length) {
			this.needsList.domFocus();
		} else if (this.processList?.length) {
			this.processList.domFocus();
		} else if (this.agentsList?.length) {
			this.agentsList.domFocus();
		} else {
			this.rootEl?.focus();
		}
	}
}
