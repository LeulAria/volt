/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import '../media/agentFleetPage.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { FleetBoardState, IFleetBoardRow, IFleetOverlap, overlapsByChat } from '../../../../services/voltRuntime/common/audit/fleetBoard.js';
import { INeedsYouItem, INeedsYouOption, NeedsYouKind, waitText } from '../../../../services/voltRuntime/common/audit/needsYou.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { IAgentFleetBoardService } from './agentFleetBoardService.js';
import { AGENT_FLEET_PAGE_EDITOR_ID } from './agentFleetPageInput.js';

/** Customize's row height (.volt-customize-row min-height). */
const ROW_HEIGHT = 50;
/** Waits and "5 min ago" move on while the page is open. */
const CLOCK_MS = 30_000;
const MAX_WARNINGS = 4;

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

interface IAgentRow {
	readonly row: IFleetBoardRow;
	/** The overlaps this chat is part of, one sentence each. */
	readonly warning: string | undefined;
}

interface IAgentTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly warning: HTMLElement;
	readonly description: HTMLElement;
	readonly project: HTMLElement;
	readonly branch: HTMLElement;
	readonly changed: HTMLElement;
	readonly when: HTMLElement;
}

/** A chat: its state, title and task, then where it works (project, branch, changed files) and when it was last active. */
class AgentRenderer implements IListRenderer<IAgentRow, IAgentTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetAgentRow';
	readonly templateId = AgentRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IAgentTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge'));
		const warning = append(line, $('span.volt-fleet-warning-icon'));
		warning.appendChild(renderIcon(Codicon.warning));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing.volt-fleet-where'));
		const project = append(trailing, $('span.volt-fleet-project'));
		const branch = append(trailing, $('span.volt-fleet-branch'));
		const changed = append(trailing, $('span.volt-fleet-changed'));
		const when = append(trailing, $('span.volt-fleet-when'));
		return { tile, title, state, warning, description, project, branch, changed, when };
	}

	renderElement(element: IAgentRow, _index: number, t: IAgentTemplate): void {
		const { row, warning } = element;
		clearNode(t.tile);
		t.tile.className = `volt-customize-tile volt-fleet-state-${row.state}`;
		t.tile.appendChild(renderIcon(stateIcon(row.state)));
		t.title.textContent = row.title || untitled();
		t.state.textContent = stateLabel(row.state);
		t.warning.style.display = warning ? '' : 'none';
		setAgentTooltip(t.warning, warning);
		t.description.textContent = row.task || localize('voltFleet.noTask', "No prompt yet");
		setAgentTooltip(t.description, row.task || undefined);
		t.project.textContent = row.project;
		t.branch.textContent = row.branch ?? '';
		t.branch.style.display = row.branch ? '' : 'none';
		setAgentTooltip(t.branch, row.branch ? `${row.branch}${row.checkout ? `\n${row.checkout}` : ''}` : undefined);
		t.changed.style.display = row.changed === undefined ? 'none' : '';
		t.changed.textContent = row.changed === undefined ? ''
			: row.changed === 1 ? localize('voltFleet.changedOne', "1 file")
				: localize('voltFleet.changedMany', "{0} files", row.changed);
		setAgentTooltip(t.changed, row.changed === undefined ? undefined : localize('voltFleet.changedTip', "Uncommitted changed files in {0}", row.checkout ?? ''));
		t.when.textContent = row.at ? fromNow(row.at, true) : '';
	}

	disposeTemplate(): void { }
}

/**
 * Fleet: one scrolling page with what waits on the user ("Needs you", answerable in place) and
 * what every chat is doing ("Agents": state, task, project, branch, changed files), with a warning
 * where chats step on each other. Opened from the sidebar footer; laid out like Customize.
 */
export class AgentFleetPage extends EditorPane {

	static readonly ID = AGENT_FLEET_PAGE_EDITOR_ID;

	private rootEl!: HTMLElement;
	private scroll!: DomScrollableElement;
	private needsCount!: HTMLElement;
	private needsCard!: HTMLElement;
	private needsHost!: HTMLElement;
	private needsEmpty!: HTMLElement;
	private agentsCount!: HTMLElement;
	private agentsCard!: HTMLElement;
	private agentsHost!: HTMLElement;
	private agentsEmpty!: HTMLElement;
	private warningsEl!: HTMLElement;
	private syncedEl!: HTMLElement;
	private refreshButton!: HTMLButtonElement;
	private needsList!: WorkbenchList<INeedsYouItem>;
	private agentsList!: WorkbenchList<IAgentRow>;
	private needsHeight = 0;
	private agentsHeight = 0;
	private shown = false;
	/** What each list last drew, to skip redraws that would change nothing. */
	private needsShown: string | undefined;
	private agentsShown: string | undefined;

	private readonly watching = this._register(new MutableDisposable());
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 0));
	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint();
		this.clock.schedule();
	}, CLOCK_MS));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentFleetBoardService private readonly board: IAgentFleetBoardService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super(AgentFleetPage.ID, group, telemetryService, themeService, storageService);
		this._register(this.board.onDidChange(() => {
			if (this.shown) {
				this.repaint.schedule();
			}
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		this.rootEl = append(parent, $('.volt-customize-root.volt-fleet-page'));
		this.rootEl.tabIndex = -1;
		const main = append(this.rootEl, $('.volt-customize-main'));
		const page = append(main, $('.volt-customize'));

		const header = append(page, $('.volt-customize-header-area'));
		const top = append(header, $('.volt-customize-top.volt-fleet-top'));
		append(top, $('h2.volt-fleet-title')).textContent = localize('voltFleet.title', "Fleet");
		this.syncedEl = append(top, $('span.volt-fleet-synced'));
		this.refreshButton = append(top, $('button.volt-customize-icon-button')) as HTMLButtonElement;
		this.refreshButton.type = 'button';
		this.refreshButton.setAttribute('aria-label', localize('voltFleet.refresh', "Refresh"));
		setAgentTooltip(this.refreshButton, localize('voltFleet.refreshTip', "Read each checkout's changed files again"));
		this._register(addDisposableListener(this.refreshButton, EventType.CLICK, () => {
			void this.board.refresh(true);
			this.paintHeader();
		}));

		const body = $('.volt-customize-body');
		const listEl = append(body, $('.volt-customize-list'));
		this.scroll = this._register(createAgentScrollable(body));
		append(page, this.scroll.getDomNode()).classList.add('volt-customize-scroll');

		const section = (title: string) => {
			const el = append(listEl, $('.volt-customize-section'));
			const head = append(el, $('.volt-customize-section-header'));
			const heading = append(head, $('h3.volt-customize-section-title'));
			append(heading, $('span')).textContent = title;
			const count = append(heading, $('span.count'));
			return { el, count };
		};

		const needs = section(localize('voltFleet.needsYou', "Needs you"));
		this.needsCount = needs.count;
		this.needsEmpty = append(needs.el, $('.volt-customize-message.volt-fleet-empty'));
		this.needsEmpty.textContent = localize('voltFleet.needsEmpty', "Nothing is waiting on you");
		this.needsCard = append(needs.el, $('.volt-customize-card'));
		this.needsHost = append(this.needsCard, $('.volt-fleet-list'));

		const agents = section(localize('voltFleet.agents', "Agents"));
		this.agentsCount = agents.count;
		this.warningsEl = append(agents.el, $('.volt-fleet-warnings'));
		this.agentsEmpty = append(agents.el, $('.volt-customize-message.volt-fleet-empty'));
		this.agentsEmpty.textContent = localize('voltFleet.agentsEmpty', "No chat is working or was active in the last day");
		this.agentsCard = append(agents.el, $('.volt-customize-card'));
		this.agentsHost = append(this.agentsCard, $('.volt-fleet-list'));

		this.createLists();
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

		this.agentsList = this._register(this.instantiationService.createInstance(WorkbenchList<IAgentRow>, 'voltFleetAgents', this.agentsHost, new RowDelegate<IAgentRow>(AgentRenderer.TEMPLATE_ID), [new AgentRenderer()], {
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
	}

	private openChat(chatId: string): void {
		void this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, chatId);
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.shown = visible;
		if (visible) {
			// Changed files are read only while the page is on screen.
			this.watching.value = this.board.watch();
			this.clock.schedule();
			this.paint();
		} else {
			this.watching.clear();
			this.clock.cancel();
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

	private paint(): void {
		if (!this.rootEl) {
			return;
		}
		this.paintHeader();

		const needs = this.board.needsYou();
		this.needsCount.textContent = needs.length ? String(needs.length) : '';
		this.needsEmpty.style.display = needs.length ? 'none' : '';
		this.needsCard.style.display = needs.length ? '' : 'none';
		// Rows are redrawn only when what they show changed: a redraw under the pointer would eat a click on Allow.
		const now = Date.now();
		const needsShown = JSON.stringify(needs.map(item => [item, waitText(item.since, now)]));
		if (needsShown !== this.needsShown) {
			this.needsShown = needsShown;
			this.needsHeight = this.setRows(this.needsList, this.needsHost, needs);
		}

		const overlaps = this.board.overlaps();
		const byChat = overlapsByChat(overlaps);
		const rows = this.board.rows().map((row): IAgentRow => ({ row, warning: byChat.get(row.id)?.map(overlapText).join('\n') }));
		this.agentsCount.textContent = rows.length ? String(rows.length) : '';
		this.agentsEmpty.style.display = rows.length ? 'none' : '';
		this.agentsCard.style.display = rows.length ? '' : 'none';
		const agentsShown = JSON.stringify(rows.map(element => [{ ...element.row, at: 0 }, element.warning, element.row.at ? fromNow(element.row.at, true) : '']));
		if (agentsShown !== this.agentsShown) {
			this.agentsShown = agentsShown;
			this.agentsHeight = this.setRows(this.agentsList, this.agentsHost, rows);
		}

		clearNode(this.warningsEl);
		this.warningsEl.style.display = overlaps.length ? '' : 'none';
		for (const overlap of overlaps.slice(0, MAX_WARNINGS)) {
			const line = append(this.warningsEl, $('.volt-fleet-warning'));
			line.appendChild(renderIcon(Codicon.warning));
			append(line, $('span')).textContent = overlapText(overlap);
		}
		if (overlaps.length > MAX_WARNINGS) {
			append(this.warningsEl, $('.volt-fleet-warning.more')).textContent = localize('voltFleet.overlap.more', "and {0} more; the marked rows say which", overlaps.length - MAX_WARNINGS);
		}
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
		this.rootEl.style.height = `${dimension.height}px`;
		this.rootEl.style.width = `${dimension.width}px`;
		this.needsList.layout(this.needsHeight, this.needsHost.clientWidth || undefined);
		this.agentsList.layout(this.agentsHeight, this.agentsHost.clientWidth || undefined);
		this.scroll.scanDomNode();
	}

	override focus(): void {
		super.focus();
		if (this.needsList?.length) {
			this.needsList.domFocus();
		} else if (this.agentsList?.length) {
			this.agentsList.domFocus();
		} else {
			this.rootEl?.focus();
		}
	}
}
