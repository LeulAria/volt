/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentIssueView.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ITreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList, WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IVoltTicketRef, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorCode, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerStatus, VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_SHAPES, VoltTrackerIssueSort } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { filterIssues, groupByChoices, groupIssues, IIssueGroup, IssueAssigneeFilter, IssueGroupBy, IssueStateFilter, scopeQuery, sortIssues } from '../../common/agentIssueGroups.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { ticketStateIcon } from './agentTicketActions.js';
import { IAgentTicketService } from './agentTicketService.js';
import { CREATE_TICKET_BRANCH_COMMAND_ID, IAgentTrackerService, IIssueScope, issueScopeId, ITrackerIssueList, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';

const TOOLBAR_HEIGHT = 35;
const GROUP_HEIGHT = 28;
const ISSUE_HEIGHT = 30;
const CARD_HEIGHT = 62;
const COLUMN_WIDTH = 272;
const COLUMN_HEADER = 30;
/** What each kind of place was last shown as: grouping, order, filters, list or board. */
const PREFS_KEY = 'volt.tickets.viewPrefs';

export interface IIssueOpenEvent {
	readonly ref: IVoltTicketRef;
	readonly issue: IVoltTrackerIssue;
}

interface IViewPrefs {
	readonly group?: IssueGroupBy;
	readonly sort?: VoltTrackerIssueSort;
	readonly assignee?: IssueAssigneeFilter;
	readonly states?: IssueStateFilter;
	readonly board?: boolean;
	readonly folded?: readonly string[];
}

type Row =
	| { readonly kind: 'group'; readonly id: string; readonly group: IIssueGroup }
	| { readonly kind: 'issue'; readonly id: string; readonly issue: IVoltTrackerIssue }
	| { readonly kind: 'more'; readonly id: string };

/** What the rows need from the view: the agents on an issue and how wide the label column is. */
interface IRowContext {
	labelWidth(): number;
	agents(issue: IVoltTrackerIssue): { readonly count: number; readonly running: boolean; readonly needsYou: boolean };
	showGrouping(): boolean;
	showContainer(): boolean;
}

function statusIcon(parent: HTMLElement, status: IVoltTrackerStatus): void {
	parent.className = `volt-issue-status volt-ticket-state-${status.category}`;
	const icon = renderIcon(ticketStateIcon(status.category));
	// The tracker's own colour for the status, when it has one.
	if (status.color) {
		icon.style.color = status.color;
	}
	parent.replaceChildren(icon);
}

function priorityIcon(rank: number | undefined): ThemeIcon | undefined {
	return rank === undefined ? undefined : rank <= 0 ? Codicon.flame : rank === 1 ? Codicon.chevronUp : rank === 2 ? Codicon.dash : Codicon.chevronDown;
}

function initials(name: string): string {
	const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
	return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function avatars(parent: HTMLElement, issue: IVoltTrackerIssue): void {
	clearNode(parent);
	for (const user of issue.assigneeUsers.slice(0, 2)) {
		const face = append(parent, $('span.volt-issue-avatar'));
		face.textContent = initials(user.name);
		face.title = user.name;
	}
}

class RowDelegate implements IListVirtualDelegate<Row> {
	getHeight(row: Row): number {
		return row.kind === 'group' ? GROUP_HEIGHT : ISSUE_HEIGHT;
	}
	getTemplateId(row: Row): string {
		return row.kind === 'issue' ? IssueRenderer.ID : GroupRenderer.ID;
	}
}

interface IGroupTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly count: HTMLElement;
}

class GroupRenderer implements ITreeRenderer<Row, void, IGroupTemplate> {
	static readonly ID = 'voltIssueGroup';
	readonly templateId = GroupRenderer.ID;

	renderTemplate(container: HTMLElement): IGroupTemplate {
		const row = append(container, $('.volt-issue-group'));
		return { row, icon: append(row, $('span.volt-issue-status')), name: append(row, $('span.name')), count: append(row, $('span.count')) };
	}

	renderElement(element: ITreeNode<Row, void>, _index: number, t: IGroupTemplate): void {
		const row = element.element;
		if (row.kind === 'more') {
			t.row.className = 'volt-issue-group more';
			t.icon.hidden = true;
			t.name.textContent = localize('voltIssues.loadingMore', "Loading more");
			t.count.textContent = '';
			return;
		}
		if (row.kind !== 'group') {
			return;
		}
		t.row.className = 'volt-issue-group';
		t.icon.hidden = !row.group.status;
		if (row.group.status) {
			statusIcon(t.icon, row.group.status);
		}
		t.name.textContent = row.group.name;
		t.count.textContent = String(row.group.issues.length);
	}

	disposeTemplate(): void { }
}

interface IIssueTemplate {
	readonly status: HTMLElement;
	readonly label: HTMLElement;
	readonly title: HTMLElement;
	readonly chips: HTMLElement;
	readonly grouping: HTMLElement;
	readonly priority: HTMLElement;
	readonly people: HTMLElement;
	readonly agent: HTMLElement;
	readonly when: HTMLElement;
}

/** One issue on one line; every column has a fixed place, so rows never shift against each other. */
class IssueRenderer implements ITreeRenderer<Row, void, IIssueTemplate> {
	static readonly ID = 'voltIssueRow';
	readonly templateId = IssueRenderer.ID;

	constructor(private readonly context: IRowContext) { }

	renderTemplate(container: HTMLElement): IIssueTemplate {
		const row = append(container, $('.volt-issue-row'));
		return {
			status: append(row, $('span.volt-issue-status')),
			label: append(row, $('span.volt-issue-label')),
			title: append(row, $('span.volt-issue-title')),
			chips: append(row, $('span.volt-issue-chips')),
			grouping: append(row, $('span.volt-issue-grouping')),
			priority: append(row, $('span.volt-issue-priority')),
			people: append(row, $('span.volt-issue-people')),
			agent: append(row, $('span.volt-issue-agent')),
			when: append(row, $('span.volt-issue-when')),
		};
	}

	renderElement(element: ITreeNode<Row, void>, _index: number, t: IIssueTemplate): void {
		const row = element.element;
		if (row.kind !== 'issue') {
			return;
		}
		const issue = row.issue;
		statusIcon(t.status, issue.status);
		t.status.title = issue.status.name;
		t.label.textContent = issue.label;
		t.label.style.width = `${this.context.labelWidth()}px`;
		t.title.textContent = issue.title;
		clearNode(t.chips);
		for (const label of issue.labelItems.slice(0, 2)) {
			const chip = append(t.chips, $('span.volt-issue-chip'));
			const dot = append(chip, $('span.dot'));
			if (label.color) {
				dot.style.background = label.color;
			}
			append(chip, $('span')).textContent = label.name;
		}
		if (issue.labelItems.length > 2) {
			append(t.chips, $('span.volt-issue-chip.more')).textContent = `+${issue.labelItems.length - 2}`;
		}
		const grouping = this.context.showGrouping() ? issue.groupings.find(item => item.kind !== 'list') : undefined;
		// Across a whole connection (My Issues) the row says where the issue lives.
		t.grouping.textContent = this.context.showContainer() ? issue.container?.key ?? issue.container?.name ?? '' : grouping?.name ?? '';
		t.priority.replaceChildren();
		const icon = priorityIcon(issue.priority?.rank);
		if (issue.priority && icon) {
			t.priority.className = `volt-issue-priority rank-${Math.min(3, issue.priority.rank ?? 3)}`;
			t.priority.appendChild(renderIcon(icon));
			t.priority.title = issue.priority.name;
		}
		avatars(t.people, issue);
		const agents = this.context.agents(issue);
		t.agent.className = `volt-issue-agent${agents.needsYou ? ' needs-you' : agents.running ? ' running' : ''}`;
		t.agent.replaceChildren();
		if (agents.running) {
			t.agent.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
		} else if (agents.count) {
			t.agent.appendChild(renderIcon(agents.needsYou ? Codicon.bellDot : Codicon.commentDiscussion));
			append(t.agent, $('span')).textContent = String(agents.count);
		}
		t.agent.title = agents.count ? (agents.needsYou ? localize('voltIssues.agentNeeds', "An agent is waiting on you") : agents.running ? localize('voltIssues.agentRunning', "An agent is working on it") : localize('voltIssues.agentCount', "{0} agent sessions", agents.count)) : '';
		t.when.textContent = issue.updatedAt ? fromNow(issue.updatedAt, false) : '';
	}

	disposeTemplate(): void { }
}

interface ICardTemplate {
	readonly card: HTMLElement;
	readonly label: HTMLElement;
	readonly priority: HTMLElement;
	readonly people: HTMLElement;
	readonly title: HTMLElement;
	current: IVoltTrackerIssue | undefined;
}

class CardDelegate implements IListVirtualDelegate<IVoltTrackerIssue> {
	getHeight(): number {
		return CARD_HEIGHT;
	}
	getTemplateId(): string {
		return CardRenderer.ID;
	}
}

class CardRenderer implements IListRenderer<IVoltTrackerIssue, ICardTemplate> {
	static readonly ID = 'voltIssueCard';
	readonly templateId = CardRenderer.ID;

	renderTemplate(container: HTMLElement): ICardTemplate {
		const card = append(container, $('.volt-issue-card'));
		card.draggable = true;
		const top = append(card, $('.top'));
		const template: ICardTemplate = { card, label: append(top, $('span.volt-issue-label')), priority: append(top, $('span.volt-issue-priority')), people: append(top, $('span.volt-issue-people')), title: append(card, $('.title')), current: undefined };
		// The ticket's key rides the drag: the column it is dropped on moves it.
		card.addEventListener('dragstart', e => {
			if (template.current && e.dataTransfer) {
				e.dataTransfer.setData('application/vnd.volt.issue', template.current.key);
				e.dataTransfer.effectAllowed = 'move';
			}
		});
		return template;
	}

	renderElement(issue: IVoltTrackerIssue, _index: number, t: ICardTemplate): void {
		t.current = issue;
		t.label.textContent = issue.label;
		t.priority.replaceChildren();
		const icon = priorityIcon(issue.priority?.rank);
		if (issue.priority && icon) {
			t.priority.className = `volt-issue-priority rank-${Math.min(3, issue.priority.rank ?? 3)}`;
			t.priority.appendChild(renderIcon(icon));
			t.priority.title = issue.priority.name;
		}
		avatars(t.people, issue);
		t.title.textContent = issue.title;
	}

	disposeTemplate(): void { }
}

interface IBoardColumn {
	readonly status: IVoltTrackerStatus;
	readonly element: HTMLElement;
	readonly count: HTMLElement;
	readonly host: HTMLElement;
	readonly list: WorkbenchList<IVoltTrackerIssue>;
	issues: readonly IVoltTrackerIssue[];
}

/**
 * The middle of the explorer: the issues of the place picked on the left, as a grouped list or as
 * the tracker's board. It shows what was read before at once and catches up behind it; filtering
 * narrows what is loaded as you type and asks the tracker a moment later. Grouping, columns and
 * actions are only the ones the tracker has.
 */
export class AgentIssueView extends Disposable {

	private readonly _onDidOpenIssue = this._register(new Emitter<IIssueOpenEvent>());
	readonly onDidOpenIssue = this._onDidOpenIssue.event;

	private readonly root: HTMLElement;
	private readonly crumbs: HTMLElement;
	private readonly countEl: HTMLElement;
	private readonly controls: HTMLElement;
	private readonly body: HTMLElement;
	private readonly treeHost: HTMLElement;
	private readonly boardHost: HTMLElement;
	private readonly boardInner: HTMLElement;
	private readonly stateEl: HTMLElement;
	private readonly newRow: HTMLElement;
	private readonly search: InputBox;
	private readonly tree: WorkbenchObjectTree<Row>;
	private readonly controlsStore = this._register(new DisposableStore());
	private readonly boardStore = this._register(new DisposableStore());
	private readonly listListener = this._register(new MutableDisposable());
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 120));
	private readonly requery = this._register(new RunOnceScheduler(() => this.bind(), 250));

	private scope: IIssueScope | undefined;
	private list: ITrackerIssueList | undefined;
	private prefs: IViewPrefs = {};
	private filter = '';
	private active: string | undefined;
	private shown: readonly IVoltTrackerIssue[] = [];
	private columns: IBoardColumn[] = [];
	private labelColumn = 64;
	private width = 0;
	private height = 0;
	private refreshButton: HTMLElement | undefined;

	constructor(
		parent: HTMLElement,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IStorageService private readonly storageService: IStorageService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService private readonly commandService: ICommandService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IOpenerService private readonly openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.root = append(parent, $('.volt-issue-view'));
		const toolbar = append(this.root, $('.volt-issue-toolbar'));
		this.crumbs = append(toolbar, $('.volt-issue-crumbs'));
		this.countEl = append(toolbar, $('span.volt-issue-count'));
		append(toolbar, $('.volt-issue-spacer'));
		this.search = this._register(new InputBox(append(toolbar, $('.volt-issue-search')), this.contextViewService, {
			placeholder: localize('voltIssues.filter', "Filter issues"),
			ariaLabel: localize('voltIssues.filter', "Filter issues"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this.search.onDidChange(value => {
			this.filter = value;
			// What is loaded narrows at once; the tracker is asked when the typing pauses.
			this.paint();
			this.requery.schedule();
		}));
		this._register(addDisposableListener(this.search.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				if (this.search.value) {
					this.search.value = '';
				} else {
					this.focus();
				}
			} else if (e.key === 'ArrowDown' || e.key === 'Enter') {
				e.preventDefault();
				this.focus();
			}
		}));
		this.controls = append(toolbar, $('.volt-issue-controls'));

		this.body = append(this.root, $('.volt-issue-body'));
		this.newRow = append(this.body, $('.volt-issue-new'));
		this.newRow.hidden = true;
		this.treeHost = append(this.body, $('.volt-issue-list'));
		this.tree = this._register(this.instantiationService.createInstance(WorkbenchObjectTree<Row>, 'VoltIssueList', this.treeHost, new RowDelegate(), [new GroupRenderer(), new IssueRenderer({
			labelWidth: () => this.labelColumn,
			agents: issue => this.agentsOf(issue),
			showGrouping: () => this.scope?.kind !== 'grouping',
			showContainer: () => this.scope?.kind === 'mine',
		})], {
			identityProvider: { getId: (row: Row) => row.id },
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltIssues.aria', "Issues"),
				getAriaLabel: (row: Row) => row.kind === 'issue'
					? [row.issue.label, row.issue.title, row.issue.status.name, row.issue.priority?.name, row.issue.assignees.join(', ')].filter(Boolean).join(', ')
					: row.kind === 'group' ? `${row.group.name}, ${row.group.issues.length}` : localize('voltIssues.loadingMore', "Loading more"),
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (row: Row) => row.kind === 'issue' ? `${row.issue.label} ${row.issue.title}` : row.kind === 'group' ? row.group.name : undefined },
			multipleSelectionSupport: true,
			horizontalScrolling: false,
			renderIndentGuides: RenderIndentGuides.None,
			indent: 0,
			findWidgetEnabled: false,
			setRowLineHeight: false,
		}));
		this._register(this.tree.onDidOpen(e => {
			if (e.element?.kind === 'issue') {
				this._onDidOpenIssue.fire({ ref: e.element.issue.ref, issue: e.element.issue });
			}
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const row = e.node.element;
			if (row?.kind === 'group') {
				const folded = new Set(this.prefs.folded ?? []);
				if (e.node.collapsed) {
					folded.add(row.group.id);
				} else {
					folded.delete(row.group.id);
				}
				this.savePrefs({ folded: [...folded] });
			}
		}));
		this._register(this.tree.onContextMenu(e => {
			if (e.element?.kind === 'issue') {
				const selected = this.tree.getSelection().filter((row): row is Extract<Row, { kind: 'issue' }> => row?.kind === 'issue').map(row => row.issue);
				this.menu(selected.some(issue => issue.key === e.element!.id) ? selected : [e.element.issue], e.anchor instanceof HTMLElement ? e.anchor : this.treeHost);
			}
		}));
		// The next page is read as the end comes into view.
		this._register(this.tree.onDidScroll(e => {
			if (this.list?.hasMore && !this.list.refreshing && e.scrollTop + e.height > e.scrollHeight - 6 * ISSUE_HEIGHT) {
				void this.list.loadMore();
			}
		}));

		this.boardInner = $('.volt-issue-board-inner');
		const scrollable = this._register(createAgentScrollable(this.boardInner));
		this.boardHost = append(this.body, scrollable.getDomNode());
		this.boardHost.classList.add('volt-issue-board');
		this.boardHost.hidden = true;
		this.stateEl = append(this.body, $('.volt-issue-state'));

		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				e.stopPropagation();
				this.search.focus();
				this.search.select();
			}
		}));
		this._register(this.trackers.onDidChangeIssues(() => this.repaint.schedule()));
		this._register(this.tickets.onDidChange(() => this.repaint.schedule()));
		this._register(this.history.onDidChange(() => this.repaint.schedule()));
		this._register({ dispose: () => this.list?.dispose() });
		this.paint();
	}

	setScope(scope: IIssueScope | undefined): void {
		if ((scope ? issueScopeId(scope) : '') === (this.scope ? issueScopeId(this.scope) : '')) {
			return;
		}
		this.scope = scope;
		this.prefs = scope ? this.readPrefs()[this.prefsKey(scope)] ?? {} : {};
		this.filter = '';
		this.search.value = '';
		this.newRow.hidden = true;
		this.paintToolbar();
		this.bind();
	}

	setActive(ticketKey: string | undefined): void {
		this.active = ticketKey;
		this.markActive();
	}

	focus(): void {
		if (this.prefs.board && this.columns.length) {
			(this.columns.find(column => column.issues.length) ?? this.columns[0]).list.domFocus();
		} else {
			this.tree.domFocus();
		}
	}

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.root.style.width = `${width}px`;
		this.root.style.height = `${height}px`;
		const bodyHeight = Math.max(0, height - TOOLBAR_HEIGHT - (this.newRow.hidden ? 0 : ISSUE_HEIGHT));
		this.treeHost.style.height = `${bodyHeight}px`;
		this.tree.layout(bodyHeight, width);
		this.boardHost.style.height = `${bodyHeight}px`;
		for (const column of this.columns) {
			const listHeight = Math.max(0, bodyHeight - COLUMN_HEADER - 10);
			column.host.style.height = `${listHeight}px`;
			column.list.layout(listHeight, COLUMN_WIDTH);
		}
	}

	//#region Preferences

	private prefsKey(scope: IIssueScope): string {
		return `${scope.connectionId}|${scope.kind === 'grouping' ? scope.grouping?.kind : scope.kind}`;
	}

	private readPrefs(): Record<string, IViewPrefs> {
		try {
			return JSON.parse(this.storageService.get(PREFS_KEY, StorageScope.PROFILE, '{}')) as Record<string, IViewPrefs>;
		} catch {
			return {};
		}
	}

	private savePrefs(change: IViewPrefs): void {
		this.prefs = { ...this.prefs, ...change };
		if (this.scope) {
			this.storageService.store(PREFS_KEY, JSON.stringify({ ...this.readPrefs(), [this.prefsKey(this.scope)]: this.prefs }), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	private provider() {
		return this.scope ? this.trackers.connection(this.scope.connectionId)?.provider : undefined;
	}

	private groupBy(): IssueGroupBy {
		const provider = this.provider();
		const choices = provider ? groupByChoices(provider, this.scope?.container) : [];
		const wanted = this.prefs.group ?? 'status';
		return choices.some(choice => choice.id === wanted) ? wanted : 'none';
	}

	private boardShown(): boolean {
		const provider = this.provider();
		return !!this.prefs.board && !!provider && VOLT_TRACKER_CAPABILITIES[provider].supportsBoards && !!this.scope?.container;
	}

	//#endregion

	//#region Toolbar

	private paintToolbar(): void {
		const scope = this.scope;
		this.controlsStore.clear();
		clearNode(this.controls);
		clearNode(this.crumbs);
		this.refreshButton = undefined;
		this.search.element.parentElement!.hidden = !scope;
		if (!scope) {
			return;
		}
		for (const part of scope.trail) {
			append(this.crumbs, $('span.part')).textContent = part;
			append(this.crumbs, $('span.sep')).appendChild(renderIcon(Codicon.chevronRight));
		}
		append(this.crumbs, $('span.here')).textContent = scope.label;
		const provider = this.provider();
		if (!provider) {
			return;
		}
		const capabilities = VOLT_TRACKER_CAPABILITIES[provider];
		const choices = groupByChoices(provider, scope.container);
		createVoltDropdown<IssueGroupBy>(this.controls, this.contextViewService, {
			options: choices.map(choice => ({ id: choice.id, label: choice.label })),
			value: this.groupBy(),
			ariaLabel: localize('voltIssues.groupBy', "Group by"),
			leadingIcon: Codicon.listTree,
			align: 'right',
			onChange: group => {
				this.savePrefs({ group });
				this.paint();
			},
		}, this.controlsStore);
		const sorts: { id: VoltTrackerIssueSort; label: string }[] = [
			{ id: 'updated', label: localize('voltIssues.sortUpdated', "Updated") },
			{ id: 'created', label: localize('voltIssues.sortCreated', "Created") },
			...(capabilities.supportsPriorities ? [{ id: 'priority' as const, label: localize('voltIssues.sortPriority', "Priority") }] : []),
		];
		createVoltDropdown<VoltTrackerIssueSort>(this.controls, this.contextViewService, {
			options: sorts,
			value: sorts.some(sort => sort.id === this.prefs.sort) ? this.prefs.sort! : 'updated',
			ariaLabel: localize('voltIssues.sort', "Sort by"),
			leadingIcon: Codicon.arrowSwap,
			align: 'right',
			onChange: sort => {
				this.savePrefs({ sort });
				this.bind();
			},
		}, this.controlsStore);
		const filtered = (this.prefs.assignee ?? 'anyone') !== 'anyone' || this.prefs.states === 'all';
		const filter = this.button(Codicon.filter, localize('voltIssues.filters', "Filters"), () => this.filterMenu(filter));
		filter.classList.toggle('on', filtered);
		if (capabilities.supportsBoards && scope.container) {
			const toggle = append(this.controls, $('.volt-issue-toggle'));
			const mode = (icon: ThemeIcon, label: string, board: boolean) => {
				const el = this.button(icon, label, () => {
					this.savePrefs({ board });
					this.paintToolbar();
					this.paint();
				}, toggle);
				el.classList.toggle('on', !!this.prefs.board === board);
				el.setAttribute('aria-pressed', String(!!this.prefs.board === board));
			};
			mode(Codicon.listFlat, localize('voltIssues.asList', "List"), false);
			mode(Codicon.layout, localize('voltIssues.asBoard', "Board"), true);
		}
		if (capabilities.supportsCreate && scope.container) {
			this.button(Codicon.add, localize('voltIssues.new', "New {0}", VOLT_TRACKER_SHAPES[provider].issue.singular), () => this.startNew());
		}
		this.refreshButton = this.button(Codicon.refresh, localize('voltIssues.refresh', "Refresh"), () => void this.list?.refresh());
	}

	private button(icon: ThemeIcon, label: string, run: () => void, parent = this.controls): HTMLElement {
		const el = append(parent, $('button.volt-issue-button')) as HTMLButtonElement;
		el.type = 'button';
		el.setAttribute('aria-label', label);
		el.appendChild(renderIcon(icon));
		setAgentTooltip(el, label);
		this.controlsStore.add(addDisposableListener(el, EventType.CLICK, run));
		return el;
	}

	private filterMenu(anchor: HTMLElement): void {
		type Pick = IssueAssigneeFilter | IssueStateFilter;
		const assignee = this.prefs.assignee ?? 'anyone';
		const states = this.prefs.states ?? 'open';
		const item = (id: Pick, label: string, checked: boolean): IVoltMenuItem<Pick> => ({ id, label, checked, data: id });
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 200,
			ariaLabel: localize('voltIssues.filters', "Filters"),
			sections: [
				...(this.scope?.kind === 'mine' ? [] : [{
					id: 'assignee', items: [
						item('anyone', localize('voltIssues.anyone', "Anyone"), assignee === 'anyone'),
						item('me', localize('voltIssues.me', "Assigned to Me"), assignee === 'me'),
						item('unassigned', localize('voltIssues.unassigned', "Unassigned"), assignee === 'unassigned'),
					],
				}]),
				{ id: 'state', items: [item('open', localize('voltIssues.openOnly', "Open"), states === 'open'), item('all', localize('voltIssues.all', "All, Including Closed"), states === 'all')] },
			],
			onPick: picked => {
				if (picked.data === 'open' || picked.data === 'all') {
					this.savePrefs({ states: picked.data });
				} else if (picked.data) {
					this.savePrefs({ assignee: picked.data });
				}
				this.paintToolbar();
				this.bind();
			},
		});
	}

	/** A title typed at the top of the list becomes an issue: Enter creates, Escape leaves. */
	private startNew(): void {
		const scope = this.scope;
		if (!scope?.container) {
			return;
		}
		clearNode(this.newRow);
		this.newRow.hidden = false;
		this.layout(this.width, this.height);
		const store = new DisposableStore();
		const box = store.add(new InputBox(this.newRow, this.contextViewService, {
			placeholder: localize('voltIssues.newPlaceholder', "Title, then Enter to create in {0}", scope.container.name),
			ariaLabel: localize('voltIssues.newAria', "New issue title"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		const close = () => {
			store.dispose();
			this.newRow.hidden = true;
			this.layout(this.width, this.height);
		};
		store.add(addDisposableListener(box.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				close();
				this.focus();
			} else if (e.key === 'Enter' && box.value.trim()) {
				const title = box.value.trim();
				box.disable();
				const grouping = scope.kind === 'grouping' && scope.grouping ? { kind: scope.grouping.kind, id: scope.grouping.id } : undefined;
				this.trackers.createIssue(scope.connectionId, scope.container!.id, { title, ...(grouping ? { grouping } : {}) }, 'user').then(() => {
					close();
					void this.list?.refresh();
				}, err => {
					box.enable();
					box.showMessage({ type: 3 /* MessageType.ERROR */, content: voltTicketErrorMessage(err) });
				});
			}
		}));
		box.focus();
	}

	//#endregion

	//#region Data

	private bind(): void {
		const scope = this.scope;
		const query = scope ? scopeQuery(scope, { search: this.filter, sort: this.prefs.sort ?? 'updated', assignee: this.prefs.assignee ?? 'anyone', states: this.prefs.states ?? 'open' }) : undefined;
		const before = this.list;
		this.list = query ? this.trackers.query(query) : undefined;
		this.listListener.value = this.list?.onDidChange(() => this.repaint.schedule());
		before?.dispose();
		const container = scope?.container;
		if (scope && container) {
			// The tracker's own status order and names: the board's columns and the status groups.
			void this.trackers.containerMeta(scope.connectionId, container.id).then(() => this.repaint.schedule(), () => undefined);
		}
		this.paint();
	}

	private agentsOf(issue: IVoltTrackerIssue): { readonly count: number; readonly running: boolean; readonly needsYou: boolean } {
		const chats = this.tickets.sessionsFor(issue.key).map(id => this.history.get(id)).filter(meta => !!meta && !meta.archived);
		return { count: chats.length, running: chats.some(meta => meta!.status === 'running'), needsYou: chats.some(meta => !!meta!.attention) };
	}

	//#endregion

	//#region Painting

	private paint(): void {
		const scope = this.scope;
		const list = this.list;
		this.refreshButton?.classList.toggle('spinning', !!list?.refreshing || !!list?.loading);
		const issues = list ? sortIssues(filterIssues(list.issues, this.filter), this.prefs.sort ?? 'updated') : [];
		this.shown = issues;
		this.countEl.textContent = list && !list.loading ? `${issues.length}${list.hasMore ? '+' : ''}` : '';
		this.labelColumn = Math.min(120, Math.max(24, ...issues.slice(0, 200).map(issue => issue.label.length * 7.3 + 6)));
		const board = this.boardShown();
		const state = this.stateOf(scope, list, issues.length);
		this.stateEl.hidden = !state;
		this.treeHost.hidden = !!state || board;
		this.boardHost.hidden = !!state || !board;
		if (state) {
			this.paintState(state);
			return;
		}
		if (board) {
			this.paintBoard(issues);
		} else {
			this.paintList(issues);
		}
		this.layout(this.width, this.height);
		this.markActive();
	}

	private stateOf(scope: IIssueScope | undefined, list: ITrackerIssueList | undefined, count: number): 'none' | 'loading' | 'problem' | 'empty' | undefined {
		if (!scope || !list) {
			return 'none';
		}
		if (count) {
			return undefined;
		}
		return list.loading ? 'loading' : list.problem ? 'problem' : 'empty';
	}

	private paintState(state: 'none' | 'loading' | 'problem' | 'empty'): void {
		clearNode(this.stateEl);
		this.stateEl.className = `volt-issue-state ${state}`;
		const link = (label: string, run: () => void) => {
			const a = append(this.stateEl, $('a')) as HTMLAnchorElement;
			a.textContent = label;
			a.tabIndex = 0;
			a.role = 'button';
			a.addEventListener('click', run);
			a.addEventListener('keydown', e => (e.key === 'Enter' || e.key === ' ') && run());
		};
		switch (state) {
			case 'none':
				append(this.stateEl, $('span')).textContent = localize('voltIssues.pick', "Pick a place on the left to list its issues.");
				break;
			case 'loading':
				// Quiet placeholders in the rows' own height: no spinner, nothing moves when the issues arrive.
				for (let i = 0; i < 6; i++) {
					append(this.stateEl, $('.skeleton'));
				}
				break;
			case 'problem':
				append(this.stateEl, $('span')).textContent = this.list?.problem ?? '';
				link(localize('voltIssues.retry', "Retry"), () => void this.list?.refresh());
				if (/sign|connect|credential|token|expired/i.test(this.list?.problem ?? '') || voltTicketErrorCode(new Error(this.list?.problem)) === 'auth') {
					link(localize('voltIssues.reconnect', "Reconnect"), () => void this.commandService.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID));
				}
				break;
			case 'empty': {
				const provider = this.provider();
				const noun = provider ? VOLT_TRACKER_SHAPES[provider].issue.plural.toLowerCase() : 'issues';
				append(this.stateEl, $('span')).textContent = this.filter
					? localize('voltIssues.noMatch', "No {0} match \u201c{1}\u201d in {2}.", noun, this.filter, this.scope!.label)
					: this.prefs.states === 'all' ? localize('voltIssues.emptyAll', "No {0} in {1}.", noun, this.scope!.label) : localize('voltIssues.emptyOpen', "No open {0} in {1}.", noun, this.scope!.label);
				if (!this.filter && this.prefs.states !== 'all') {
					link(localize('voltIssues.showClosed', "Show closed"), () => {
						this.savePrefs({ states: 'all' });
						this.paintToolbar();
						this.bind();
					});
				}
				break;
			}
		}
	}

	private meta() {
		const scope = this.scope;
		return scope?.container ? this.trackers.knownContainerMeta(scope.connectionId, scope.container.id) : undefined;
	}

	private paintList(issues: readonly IVoltTrackerIssue[]): void {
		const by = this.groupBy();
		const scope = this.scope!;
		const provider = this.provider();
		const groupings = by !== 'none' && by !== 'status' && by !== 'assignee' && by !== 'priority' && scope.container ? this.trackers.knownGroupings(scope.connectionId, scope.container.id, by) : undefined;
		const leafs = (items: readonly IVoltTrackerIssue[]): ITreeElement<Row>[] => items.map(issue => ({ element: { kind: 'issue', id: issue.key, issue } as Row }));
		const folded = new Set(this.prefs.folded ?? []);
		const children: ITreeElement<Row>[] = by === 'none'
			? leafs(issues)
			: groupIssues(issues, by, { ...(this.meta() ? { statuses: this.meta()!.statuses } : {}), ...(groupings ? { groupings } : {}), ...(provider ? { provider } : {}) })
				// A group heads its own copy of an issue (several assignees), so ids carry the group.
				.map(group => ({
					element: { kind: 'group', id: `group:${group.id}`, group } as Row,
					collapsible: true,
					collapsed: folded.has(group.id),
					children: group.issues.map(issue => ({ element: { kind: 'issue', id: by === 'assignee' ? `${group.id}:${issue.key}` : issue.key, issue } as Row })),
				}));
		if (this.list?.hasMore) {
			children.push({ element: { kind: 'more', id: 'more' } });
		}
		this.treeHost.classList.toggle('flat', by === 'none');
		this.tree.setChildren(null, children);
	}

	private paintBoard(issues: readonly IVoltTrackerIssue[]): void {
		const known = this.meta()?.statuses;
		// Until the tracker answers with its columns, the statuses seen on the issues stand in.
		const statuses = known?.length ? known : [...new Map(issues.map(issue => [issue.status.id, issue.status])).values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
		if (statuses.map(status => status.id).join('|') !== this.columns.map(column => column.status.id).join('|')) {
			this.boardStore.clear();
			clearNode(this.boardInner);
			this.columns = statuses.map(status => this.column(status));
		}
		for (const column of this.columns) {
			column.issues = issues.filter(issue => issue.status.id === column.status.id);
			column.count.textContent = String(column.issues.length);
			column.list.splice(0, column.list.length, [...column.issues]);
		}
	}

	private column(status: IVoltTrackerStatus): IBoardColumn {
		// Finished columns start as a strip: the board is about what is still moving.
		const element = append(this.boardInner, $(`.volt-issue-column${status.category === 'done' || status.category === 'canceled' ? '.folded' : ''}`));
		const head = append(element, $('.head'));
		head.tabIndex = 0;
		head.setAttribute('role', 'button');
		statusIcon(append(head, $('span.volt-issue-status')), status);
		append(head, $('span.name')).textContent = status.name;
		const count = append(head, $('span.count'));
		const toggle = () => {
			element.classList.toggle('folded');
			this.layout(this.width, this.height);
		};
		this.boardStore.add(addDisposableListener(head, EventType.CLICK, toggle));
		this.boardStore.add(addDisposableListener(head, EventType.KEY_DOWN, e => (e.key === 'Enter' || e.key === ' ') && toggle()));
		const host = append(element, $('.cards'));
		const list = this.boardStore.add(this.instantiationService.createInstance(WorkbenchList<IVoltTrackerIssue>, 'VoltIssueBoardColumn', host, new CardDelegate(), [new CardRenderer()], {
			identityProvider: { getId: (issue: IVoltTrackerIssue) => issue.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => status.name,
				getAriaLabel: (issue: IVoltTrackerIssue) => `${issue.label} ${issue.title}`,
			},
		}));
		this.boardStore.add(list.onDidOpen(e => e.element && this._onDidOpenIssue.fire({ ref: e.element.ref, issue: e.element })));
		this.boardStore.add(list.onContextMenu(e => e.element && this.menu([e.element], e.anchor instanceof HTMLElement ? e.anchor : host)));
		// Cmd/Ctrl with an arrow moves the focused card one column over.
		this.boardStore.add(addDisposableListener(host, EventType.KEY_DOWN, e => {
			const step = (e.metaKey || e.ctrlKey) ? (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) : 0;
			const issue = list.getFocusedElements()[0];
			const at = this.columns.findIndex(item => item.status.id === status.id);
			const to = this.columns[at + step];
			if (step && issue && to) {
				e.preventDefault();
				e.stopPropagation();
				this.change([issue], { statusId: to.status.id });
			}
		}));
		this.boardStore.add(addDisposableListener(element, 'dragover', e => {
			if (e.dataTransfer?.types.includes('application/vnd.volt.issue')) {
				e.preventDefault();
				e.dataTransfer.dropEffect = 'move';
				element.classList.add('drop');
			}
		}));
		this.boardStore.add(addDisposableListener(element, 'dragleave', e => !element.contains(e.relatedTarget as Node | null) && element.classList.remove('drop')));
		this.boardStore.add(addDisposableListener(element, 'drop', e => {
			element.classList.remove('drop');
			const key = e.dataTransfer?.getData('application/vnd.volt.issue');
			const issue = this.shown.find(item => item.key === key);
			if (issue && issue.status.id !== status.id) {
				e.preventDefault();
				this.change([issue], { statusId: status.id });
			}
		}));
		return { status, element, count, host, list, issues: [] };
	}

	private markActive(): void {
		if (this.boardShown() || !this.active) {
			return;
		}
		const row: Row | undefined = this.shown.some(issue => issue.key === this.active) ? { kind: 'issue', id: this.active, issue: this.shown.find(issue => issue.key === this.active)! } : undefined;
		if (row && this.tree.hasElement(row)) {
			this.tree.setSelection([row]);
			this.tree.setFocus([row]);
		}
	}

	//#endregion

	//#region Actions

	/** Applies one change to every issue given; refusals are told once, together. */
	private change(issues: readonly IVoltTrackerIssue[], change: IVoltTrackerIssueChange | ((issue: IVoltTrackerIssue) => IVoltTrackerIssueChange)): void {
		void Promise.allSettled(issues.map(issue => this.trackers.updateIssue(issue.ref, typeof change === 'function' ? change(issue) : change, 'user'))).then(results => {
			const failed = results.flatMap((result, index) => result.status === 'rejected' ? [`${issues[index].label}: ${voltTicketErrorMessage(result.reason)}`] : []);
			if (failed.length) {
				this.notificationService.error(failed.length === 1 ? failed[0] : localize('voltIssues.someFailed', "{0} issues were not changed. {1}", failed.length, failed[0]));
			}
		});
	}

	private menu(issues: readonly IVoltTrackerIssue[], anchor: HTMLElement): void {
		const first = issues[0];
		const connection = this.trackers.connectionFor(first.ref);
		if (!connection) {
			return;
		}
		const one = issues.length === 1;
		const capabilities = VOLT_TRACKER_CAPABILITIES[connection.provider];
		const tracker = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
		type Pick = { readonly run: () => void };
		const item = (id: string, label: string, icon: ThemeIcon | undefined, run: () => void): IVoltMenuItem<Pick> => ({ id, label, ...(icon ? { icon } : {}), data: { run } });
		const statuses = (first.container ? this.trackers.knownContainerMeta(connection.id, first.container.id)?.statuses : undefined) ?? this.meta()?.statuses ?? [];
		const me = connection.account;
		const sections: IVoltMenuSection<Pick>[] = [
				...(one ? [{
					id: 'open', items: [
						item('agent', localize('voltIssues.startAgent', "Start Agent"), Codicon.play, () => void this.commandService.executeCommand(START_TICKET_AGENT_COMMAND_ID, { ref: first.ref })),
						item('open', localize('voltIssues.open', "Open"), Codicon.goToFile, () => this._onDidOpenIssue.fire({ ref: first.ref, issue: first })),
					],
				}] : []),
				...(capabilities.supportsStatusUpdates && statuses.length ? [{
					id: 'status',
					title: one ? localize('voltIssues.moveTo', "Move to") : localize('voltIssues.moveAllTo', "Move {0} to", issues.length),
					items: statuses.map(status => ({ ...item(`status:${status.id}`, status.name, ticketStateIcon(status.category), () => this.change(issues, { statusId: status.id })), checked: one && first.status.id === status.id })),
				}] : []),
				...(capabilities.supportsAssignees && me ? [{ id: 'assign', items: [item('me', localize('voltIssues.assignMe', "Assign to Me"), Codicon.account, () => this.change(issues, { assigneeIds: [me.id] }))] }] : []),
				...(one ? [{
					id: 'copy', items: [
						item('link', localize('voltIssues.copyLink', "Copy Link"), Codicon.link, () => void this.clipboardService.writeText(first.url)),
						...(first.branchName ? [item('branchName', localize('voltIssues.copyBranch', "Copy Branch Name"), Codicon.gitBranch, () => void this.clipboardService.writeText(first.branchName!))] : []),
						item('branch', localize('voltIssues.createBranch', "Create Branch"), Codicon.gitBranch, () => void this.commandService.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref: first.ref })),
						item('external', localize('voltIssues.openIn', "Open in {0}", tracker), Codicon.linkExternal, () => void this.openerService.open(URI.parse(first.url), { openExternal: true })),
					],
				}] : []),
			];
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: 250,
			ariaLabel: one ? `${first.label} ${first.title}` : localize('voltIssues.selected', "{0} issues", issues.length),
			sections,
			onPick: picked => picked.data?.run(),
		});
	}

	//#endregion
}
