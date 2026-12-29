/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentFleetIssues.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getActiveElement, getWindow, isHTMLElement, isMouseEvent } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Orientation, Sash, SashState } from '../../../../../base/browser/ui/sash/sash.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IDragAndDropData } from '../../../../../base/browser/dnd.js';
import { ElementsDragAndDropData } from '../../../../../base/browser/ui/list/listView.js';
import { ITreeDragAndDrop, ITreeElement, ITreeNode, ITreeRenderer, TreeDragOverReactions } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList, WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IVoltTicketSummary, ticketKey, VOLT_TICKET_PROVIDER_LABELS, VoltTicketProvider, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueQuery, IVoltTrackerStatus, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { ICloudMachine } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { describeMachine, isLiveMachine, machineLabel, machineStateLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IIssueOption, issueDropAction, startOfDay } from '../../common/agentIssueChanges.js';
import { groupRowsByAssignee, groupRowsByStatus, IssueChatIndex } from '../../common/agentIssueRows.js';
import { statusBucketLabel } from '../home/agentHomeFilter.js';
import { TICKET_WAIT_RANK, TICKET_WORKFLOW_GROUPS, TICKET_WORKFLOW_STAGES, TicketWorkflowGroup, TicketWorkflowStage } from '../../common/agentTickets.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { createVoltDropdown, IVoltDropdownOption } from '../ui/dropdown/voltDropdown.js';
import { IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { FleetIssueCommand, FleetIssuesVisibleContext, setShownFleetIssues } from './agentFleetIssueCommands.js';
import { AgentFleetIssuePage, IFleetIssuePageHost } from './agentFleetIssuePage.js';
import { AgentFleetIssueActions, avatarHue, prLabel, BAD_WAITS, drawAvatars, drawGlyph, drawPipe, drawPriority, fleetIssueFor, IFleetIssue, initials, issueMeta, issuePlace, issueResultLine, modelName, openPullRequests, shortDate, shortTime, stageName, taskStateIcon } from './agentFleetIssueModel.js';
import { IAgentTicketService } from './agentTicketService.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { createHomeFilterIcon, createHomeFolderIcon, createHomeNewChatIcon, createHomeNewIssueIcon, createHomeStatusIcon } from '../home/agentHomeIcons.js';
import { IAgentTrackerService, ITrackerIssueList, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';

/**
 * Fleet's Issues tab: every ticket Volt can see (assigned to the user in each connected tracker,
 * the open issues of the projects' repositories, and whatever a chat is linked to), grouped by
 * where it stands in Volt's workflow (needs you, agent working, in a pull request, backlog, done)
 * and drawn Linear-style: one dense row per ticket with its stage glyph, key, title, what is
 * happening and a six-step pipe. The ticket picked shows on the right with its stage timeline and
 * the one decision it waits on (start, approve, fix, merge). A board puts the stages in columns.
 *
 * Keyboard, after Linear: J/K or arrows move, Enter opens, Space shows or hides the details,
 * Cmd+Enter takes the primary action, C creates, S/P/A/L change status, priority, assignee and
 * labels (of every issue selected: Shift or Cmd click gathers them), I assigns to you, Cmd+B switches list and board, Cmd+. copies the key, / filters.
 */

const GROUP_HEIGHT = 32;
const ROW_HEIGHT = 36;
/** A card with a two-line title (106px) and the gap under it; see `.volt-fleet-issue-card` and `.make-room`. */
const CARD_HEIGHT = 114;
const PREFS_KEY = 'volt.fleet.issues.prefs';
const DETAIL_WIDTH_KEY = 'volt.fleet.issues.detailWidth';
const DETAIL_DEFAULT_WIDTH = 340;
const DETAIL_MIN_WIDTH = 260;
const DETAIL_MAX_WIDTH = 400;
const LAST_CONTAINER_KEY = 'volt.fleet.issues.lastContainer';
const CLOCK_MS = 30_000;
const DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_FOLDED: readonly string[] = ['done'];
/** Chats a row shows a mark for; the rest are a count. */
const ROW_MARKS = 3;

/** A status in a menu, in GitHub's colours: open green, in progress blue, done purple, not planned grey. */
function statusMenuIcon(category: string, name: string): HTMLElement {
	const notPlanned = category === 'canceled' || /not planned/i.test(name);
	const icon = renderIcon(notPlanned ? Codicon.circleSlash : category === 'done' ? Codicon.issueClosed : category === 'started' ? Codicon.circleLargeFilled : Codicon.issues);
	icon.classList.add('volt-fleet-status-icon', notPlanned ? 'not-planned' : `state-${category}`);
	return icon;
}

/** A label's colour as a small dot before its name (GitHub hands `#rrggbb`). */
function labelDot(color: string | undefined): HTMLElement {
	const dot = $('span.volt-fleet-label-dot');
	if (color && /^#?[0-9a-f]{6}$/i.test(color)) {
		dot.style.setProperty('--volt-label-color', color.startsWith('#') ? color : `#${color}`);
	}
	return dot;
}

interface IPrefs {
	readonly board?: boolean;
	readonly details?: boolean;
	/** The board shows the details only when asked (Space): its columns want the width. */
	readonly boardDetails?: boolean;
	readonly scope?: string;
	/** The list's groups: where the work stands in Volt, or the tracker's status or assignee. */
	readonly groupBy?: IssueGroupBy;
	/** The folded groups: Volt's own by name, the others by their row id. */
	readonly folded?: readonly string[];
}

type IssueGroupBy = 'workflow' | 'status' | 'assignee';

/** A group of the list, and what a drop on it does. */
interface IShownGroup {
	readonly id: string;
	readonly name: string;
	/** The mark before its name: a stage, or a person. */
	readonly mark: { readonly stage: TicketWorkflowStage; readonly needsYou?: boolean } | { readonly person: string | undefined };
	readonly drop: { readonly workflow: TicketWorkflowGroup } | { readonly field: 'status' | 'assignee'; readonly option: IIssueOption | null };
	readonly issues: readonly IFleetIssue[];
}

type Row =
	| { readonly kind: 'group'; readonly id: string; readonly group: IShownGroup }
	/** The row stays while its issue changes under it, so a live chat does not rebuild the list. */
	| { readonly kind: 'issue'; readonly id: string; issue: IFleetIssue };

//#region Words

/** The glyph's look for a group header. */
const GROUP_STAGE: Record<TicketWorkflowGroup, TicketWorkflowStage> = { needsYou: 'review', working: 'agent', inPr: 'pr', backlog: 'backlog', done: 'done' };

function groupName(group: TicketWorkflowGroup): string {
	switch (group) {
		case 'needsYou': return localize('voltFleetIssues.group.needsYou', "Needs you");
		case 'working': return localize('voltFleetIssues.group.working', "Agent working");
		case 'inPr': return localize('voltFleetIssues.group.inPr', "In PR");
		case 'backlog': return localize('voltFleetIssues.group.backlog', "Backlog");
		case 'done': return localize('voltFleetIssues.group.done', "Done this week");
	}
}

//#endregion

//#region List rows

class RowDelegate implements IListVirtualDelegate<Row> {
	getHeight(row: Row): number {
		return row.kind === 'group' ? GROUP_HEIGHT : ROW_HEIGHT;
	}
	getTemplateId(row: Row): string {
		return row.kind === 'group' ? GroupRenderer.ID : IssueRenderer.ID;
	}
}

interface IGroupTemplate {
	readonly chevron: HTMLElement;
	readonly glyph: HTMLElement;
	readonly name: HTMLElement;
	readonly count: HTMLElement;
}

class GroupRenderer implements ITreeRenderer<Row, void, IGroupTemplate> {
	static readonly ID = 'voltFleetIssueGroup';
	readonly templateId = GroupRenderer.ID;

	renderTemplate(container: HTMLElement): IGroupTemplate {
		const row = append(container, $('.volt-fleet-issue-group'));
		return {
			chevron: append(row, $('span.chevron')),
			glyph: append(row, $('span')),
			name: append(row, $('span.name')),
			count: append(row, $('span.count')),
		};
	}

	renderElement(node: ITreeNode<Row, void>, _index: number, t: IGroupTemplate): void {
		const row = node.element;
		if (row.kind !== 'group') {
			return;
		}
		t.chevron.replaceChildren(renderIcon(node.collapsed ? Codicon.chevronRight : Codicon.chevronDown));
		const { mark, name, issues } = row.group;
		clearNode(t.glyph);
		if ('stage' in mark) {
			drawGlyph(t.glyph, mark.stage);
			t.glyph.classList.toggle('needs-you', !!mark.needsYou);
		} else {
			t.glyph.className = 'person';
			if (mark.person) {
				drawAvatars(t.glyph, [mark.person]);
			} else {
				t.glyph.appendChild(renderIcon(Codicon.account));
			}
		}
		t.name.textContent = name;
		t.count.textContent = String(issues.length);
	}

	disposeTemplate(): void { }
}

interface IRowActions {
	/** The machine the issue's chat runs on (or last ran on), if any. */
	machine(issue: IFleetIssue): ICloudMachine | undefined;
	now(): number;
	start(issue: IFleetIssue): void;
	openChat(chatId: string): void;
	/** The status offered now that the issue's chats have finished, if any. */
	offered(issue: IFleetIssue): IVoltTrackerStatus | undefined;
	move(issue: IFleetIssue, status: IVoltTrackerStatus): void;
}

interface IIssueTemplate {
	readonly result: HTMLElement;
	readonly marks: HTMLElement;
	readonly move: HTMLElement;
	readonly moveLabel: HTMLElement;
	readonly priority: HTMLElement;
	readonly key: HTMLElement;
	readonly glyph: HTMLElement;
	readonly title: HTMLElement;
	readonly labels: HTMLElement;
	readonly machine: HTMLElement;
	readonly meta: HTMLElement;
	readonly start: HTMLElement;
	readonly pipe: HTMLElement;
	readonly people: HTMLElement;
	readonly when: HTMLElement;
	readonly store: DisposableStore;
	current: IFleetIssue | undefined;
}

/** One ticket on one line, Linear's columns: priority, key, status, title and labels, then what is happening, the pipe, people and date. */
class IssueRenderer implements ITreeRenderer<Row, void, IIssueTemplate> {
	static readonly ID = 'voltFleetIssueRow';
	readonly templateId = IssueRenderer.ID;

	constructor(private readonly actions: IRowActions) { }

	renderTemplate(container: HTMLElement): IIssueTemplate {
		const row = append(container, $('.volt-fleet-issue-row'));
		const priority = append(row, $('span'));
		const key = append(row, $('span.key'));
		const glyph = append(row, $('span'));
		const main = append(row, $('span.main'));
		const title = append(main, $('span.title'));
		const labels = append(main, $('span.labels'));
		const result = append(main, $('span.result'));
		const marks = append(row, $('span.marks'));
		const status = append(row, $('span.status-cell'));
		const machine = append(status, $('span.machine'));
		const meta = append(status, $('span.meta'));
		const start = append(status, $('span.start'));
		const move = append(status, $('span.start.move'));
		move.setAttribute('role', 'button');
		move.appendChild(renderIcon(Codicon.arrowRight));
		const moveLabel = append(move, $('span.label'));
		const template: IIssueTemplate = {
			priority, key, glyph, title, labels, result, marks, machine, meta, start, move, moveLabel,
			pipe: append(row, $('span.volt-fleet-pipe')),
			people: append(row, $('span.people')),
			when: append(row, $('span.when')),
			store: new DisposableStore(),
			current: undefined,
		};
		start.setAttribute('role', 'button');
		start.append(createHomeNewChatIcon(), document.createTextNode(localize('voltFleetIssues.startAgent', "Start agent")));
		setAgentTooltip(start, localize('voltFleetIssues.startTip', "Open a chat with this issue drafted in its composer"), isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter');
		for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
			for (const button of [start, move, marks]) {
				template.store.add(addDisposableListener(button, type, e => e.stopPropagation()));
			}
		}
		template.store.add(addDisposableListener(marks, EventType.CLICK, e => {
			const chat = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.mark')?.dataset.chat : undefined;
			if (chat) {
				EventHelper.stop(e, true);
				this.actions.openChat(chat);
			}
		}));
		template.store.add(addDisposableListener(move, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			const offered = template.current && this.actions.offered(template.current);
			if (template.current && offered) {
				this.actions.move(template.current, offered);
			}
		}));
		template.store.add(addDisposableListener(start, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			if (template.current) {
				this.actions.start(template.current);
			}
		}));
		return template;
	}

	renderElement(node: ITreeNode<Row, void>, _index: number, t: IIssueTemplate): void {
		const row = node.element;
		if (row.kind !== 'issue') {
			return;
		}
		const issue = row.issue;
		t.current = issue;
		drawPriority(t.priority, issue.tracker?.priority?.rank, issue.tracker?.priority?.name);
		t.key.textContent = issue.label;
		drawGlyph(t.glyph, issue.workflow.stage, issue.workflow.wait);
		t.glyph.title = stageName(issue.workflow.stage);
		t.title.textContent = issue.title;
		clearNode(t.labels);
		const labels = issue.tracker?.labelItems ?? issue.labels.map(name => ({ id: name, name, color: undefined }));
		for (const label of labels.slice(0, 2)) {
			const chip = append(t.labels, $('span.label-chip'));
			const dot = append(chip, $('span.dot'));
			if (label.color && /^#[0-9a-f]{3,8}$/i.test(label.color)) {
				dot.style.background = label.color;
			}
			append(chip, $('span')).textContent = label.name;
		}
		if (labels.length > 2) {
			append(t.labels, $('span.label-chip.more')).textContent = `+${labels.length - 2}`;
		}
		// Where the work runs, when that is not this computer: the machine's mark and size before the words.
		const machine = this.actions.machine(issue);
		clearNode(t.machine);
		t.machine.hidden = !machine;
		if (machine) {
			t.machine.appendChild(createAwsIcon(13));
			append(t.machine, $('span')).textContent = machine.instanceType ?? machineLabel(machine);
			t.machine.classList.toggle('live', isLiveMachine(machine.state));
		}
		// The chats on it, one mark each, and the newest line of their work.
		const line = issueResultLine(issue);
		t.result.textContent = line ?? '';
		clearNode(t.marks);
		for (const task of issue.tasks.slice(0, ROW_MARKS)) {
			const mark = append(t.marks, $(`span.mark.${task.state}`));
			mark.dataset.chat = task.id;
			mark.setAttribute('role', 'button');
			mark.setAttribute('aria-label', localize('voltFleetIssues.openMark', "Open chat {0}, {1}", task.title, statusBucketLabel(task.state)));
			mark.appendChild(renderIcon(taskStateIcon(task.state)));
			setAgentTooltip(mark, [task.title, statusBucketLabel(task.state), task.detail?.slice(0, 160)].filter(Boolean).join(' · '));
		}
		if (issue.tasks.length > ROW_MARKS) {
			append(t.marks, $('span.more')).textContent = `+${issue.tasks.length - ROW_MARKS}`;
		}
		const meta = issueMeta(issue, this.actions.now());
		const pr = openPullRequests(issue)[0] ?? issue.pullRequests[0];
		t.meta.textContent = pr && !meta.includes(prLabel(pr)) ? `${prLabel(pr)} · ${meta}` : meta;
		const bad = !!issue.workflow.wait && BAD_WAITS.has(issue.workflow.wait);
		t.meta.classList.toggle('bad', bad);
		const backlog = issue.workflow.stage === 'backlog';
		t.start.hidden = !backlog;
		// The offer stands where the words were, and waits for the pointer when they say something is wrong.
		const offered = this.actions.offered(issue);
		t.move.hidden = !offered || backlog;
		t.move.classList.toggle('offer', !bad);
		if (offered) {
			t.moveLabel.textContent = localize('voltFleetIssues.moveTo', "Move to {0}", offered.name);
			setAgentTooltip(t.move, localize('voltFleetIssues.moveTip', "The work on {0} finished ({1}). Move it to {2} in its tracker", issue.label, meta, offered.name));
		}
		t.meta.classList.toggle('backlog', backlog || (!!offered && bad));
		t.meta.hidden = !!offered && !bad && !backlog;
		drawPipe(t.pipe, issue.workflow);
		drawAvatars(t.people, issue.assignees);
		t.when.textContent = shortDate(issue.updatedAt);
	}

	disposeTemplate(t: IIssueTemplate): void {
		t.store.dispose();
	}
}

//#endregion

//#region Detail connections

const LINK_HEIGHT = 32;

/** One thing an issue is connected to: its tracker, a chat, the machine, the branch, a pull request. */
interface ILinkRow {
	readonly id: string;
	readonly icon: () => HTMLElement | SVGElement;
	readonly tone?: 'running' | 'waits' | 'bad';
	readonly name: string;
	readonly detail?: string;
	/** What Enter or a click does; a row without it only states a fact. */
	readonly open?: () => void;
}

class LinkDelegate implements IListVirtualDelegate<ILinkRow> {
	getHeight(): number { return LINK_HEIGHT; }
	getTemplateId(): string { return LinkRenderer.ID; }
}

interface ILinkTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly detail: HTMLElement;
}

class LinkRenderer implements IListRenderer<ILinkRow, ILinkTemplate> {
	static readonly ID = 'voltFleetIssueLink';
	readonly templateId = LinkRenderer.ID;

	renderTemplate(container: HTMLElement): ILinkTemplate {
		const row = append(container, $('.volt-fleet-issue-link'));
		const icon = append(row, $('span.icon'));
		const name = append(row, $('span.name'));
		const detail = append(row, $('span.detail'));
		append(row, $('span.go')).appendChild(renderIcon(Codicon.chevronRight));
		return { row, icon, name, detail };
	}

	renderElement(link: ILinkRow, _index: number, t: ILinkTemplate): void {
		clearNode(t.icon);
		t.icon.appendChild(link.icon());
		t.icon.className = `icon${link.tone ? ` ${link.tone}` : ''}`;
		t.name.textContent = link.name;
		t.detail.textContent = link.detail ?? '';
		t.row.classList.toggle('opens', !!link.open);
	}

	disposeTemplate(): void { }
}

//#endregion

//#region Board cards

class CardDelegate implements IListVirtualDelegate<IFleetIssue> {
	getHeight(): number {
		return CARD_HEIGHT;
	}
	getTemplateId(): string {
		return CardRenderer.ID;
	}
}

interface ICardTemplate {
	readonly card: HTMLElement;
	readonly key: HTMLElement;
	readonly people: HTMLElement;
	readonly title: HTMLElement;
	readonly meta: HTMLElement;
	current: IFleetIssue | undefined;
}

const CARD_DRAG_TYPE = 'application/vnd.volt.fleet-issue';

/** The card being dragged, which the board needs while it is over a column (a drag's data is unreadable until the drop). */
interface ICardDrag {
	readonly key: string | undefined;
	begin(issue: IFleetIssue, card: HTMLElement, e: DragEvent): void;
	end(): void;
}

class CardRenderer implements IListRenderer<IFleetIssue, ICardTemplate> {
	static readonly ID = 'voltFleetIssueCard';
	readonly templateId = CardRenderer.ID;

	constructor(private readonly actions: IRowActions, private readonly drag: ICardDrag) { }

	renderTemplate(container: HTMLElement): ICardTemplate {
		const card = append(container, $('.volt-fleet-issue-card'));
		card.draggable = true;
		const top = append(card, $('.top'));
		const template: ICardTemplate = {
			card,
			key: append(top, $('span.key')),
			people: append(top, $('span.people')),
			title: append(card, $('.title')),
			meta: append(card, $('.meta')),
			current: undefined,
		};
		card.addEventListener('dragstart', e => {
			if (template.current && e.dataTransfer) {
				e.dataTransfer.setData(CARD_DRAG_TYPE, template.current.key);
				e.dataTransfer.effectAllowed = 'move';
				this.drag.begin(template.current, card, e);
			}
		});
		card.addEventListener('dragend', () => this.drag.end());
		return template;
	}

	renderElement(issue: IFleetIssue, _index: number, t: ICardTemplate): void {
		t.current = issue;
		t.key.textContent = issue.label;
		drawAvatars(t.people, issue.assignees);
		t.title.textContent = issue.title;
		const bad = !!issue.workflow.wait && BAD_WAITS.has(issue.workflow.wait);
		t.card.classList.toggle('bad', bad);
		t.card.classList.toggle('waits', issue.workflow.group === 'needsYou' && !bad);
		t.card.classList.toggle('done', issue.workflow.stage === 'done');
		t.card.classList.toggle('dragging', this.drag.key === issue.key);
		clearNode(t.meta);
		if (issue.chats.some(chat => chat.status === 'running')) {
			append(t.meta, $('span.live'));
		}
		append(t.meta, $('span')).textContent = issueMeta(issue, this.actions.now());
	}

	disposeTemplate(): void { }
}

interface IBoardColumn {
	readonly stage: TicketWorkflowStage;
	readonly element: HTMLElement;
	readonly count: HTMLElement;
	readonly host: HTMLElement;
	readonly list: WorkbenchList<IFleetIssue>;
	/** Where a dragged card would land: the gap the column opens for it. */
	readonly slot: HTMLElement | undefined;
}

//#endregion

/**
 * The Issues tab. Reads only while shown ({@link setVisible}); everything it shows comes from the
 * tracker, ticket, history and pull request services, so a change anywhere (a status picked here,
 * an agent's tool call, a pull request merged) moves the ticket at once.
 */
export class AgentFleetIssues extends Disposable {

	private readonly _onDidChangeCounts = this._register(new Emitter<void>());
	readonly onDidChangeCounts = this._onDidChangeCounts.event;

	private readonly root: HTMLElement;
	private readonly toolbarStore = this._register(new DisposableStore());
	private readonly projectStore = this._register(new DisposableStore());
	private projectHost: HTMLElement | undefined;
	/** The project list the project filter was drawn with: it is redrawn only when that changes. */
	private projectShown: string | undefined;
	private readonly toolbar: HTMLElement;
	private readonly body: HTMLElement;
	private readonly main: HTMLElement;
	private readonly treeHost: HTMLElement;
	private readonly boardHost: HTMLElement;
	private readonly boardScroll: DomScrollableElement;
	/** The card being dragged on the board. */
	private cardDrag: { readonly key: string; readonly stage: TicketWorkflowStage; readonly left: number; readonly right: number } | undefined;
	/** The gap open for it, so a dragover that changes nothing touches nothing. */
	private cardDrop: { readonly column: IBoardColumn; readonly top: number; index: number; scrollTop: number } | undefined;
	private edgeScroll = 0;
	private edgeScrollFrame: number | undefined;
	private readonly emptyEl: HTMLElement;
	private readonly detail: HTMLElement;
	private readonly detailSash: Sash;
	/** The detail's Connections: a VS Code list, made once and moved into each repaint. */
	private readonly linksHost: HTMLElement;
	private readonly links: WorkbenchList<ILinkRow>;
	private linkCount = 0;
	/** Chat id to the machine it runs on, rebuilt each paint. */
	private machineByChat = new Map<string, ICloudMachine>();
	private detailWidth = DETAIL_DEFAULT_WIDTH;
	private readonly page: AgentFleetIssuePage;
	private readonly actions: AgentFleetIssueActions;
	/** The breadcrumb's place: only that team's, project's, repository's or board's issues. */
	/** The repositories (teams, projects, boards) the list is narrowed to; empty shows them all. */
	private readonly places = new Map<string, { readonly id: string; readonly label: string }>();
	/** The keys in the order the list or board shows them: the issue page's "3 / 7" and J/K. */
	private order: string[] = [];
	/** The rows the tree holds, by key: the tree finds elements by these very objects. */
	private readonly rowByKey = new Map<string, Row>();
	private readonly emptyStore = this._register(new DisposableStore());
	private emptyShown: string | undefined;
	private readonly detailStore = this._register(new DisposableStore());
	private readonly composerStore = this._register(new DisposableStore());
	private readonly tree: WorkbenchObjectTree<Row>;
	private readonly columns: IBoardColumn[] = [];
	private readonly lists = new Map<string, ITrackerIssueList>();
	private readonly listStore = this._register(new DisposableStore());
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 120));
	private readonly clock = this._register(new RunOnceScheduler(() => {
		this.paint(true);
		this.clock.schedule();
	}, CLOCK_MS));

	private readonly visibleContext: IContextKey<boolean>;
	/** Makes the "Volt:" issue commands act on this tab while it shows. */
	private readonly commandTarget = this._register(new MutableDisposable());
	private search!: InputBox;
	private syncedEl!: HTMLElement;
	private prefs: IPrefs;
	private filter = '';
	private visible = false;
	private issues: IFleetIssue[] = [];
	/** Every chat by its ticket, read once per change of the chats or their links, not once per row. */
	private readonly chatIndex = new IssueChatIndex<IAgentSessionMeta>(
		() => this.history.list({ includeArchived: false }).filter(chat => !chat.subagent),
		chat => this.tickets.ticketOf(chat.id)?.key);
	/** The list's groups as last painted. */
	private groups: readonly IShownGroup[] = [];
	/** What each row last showed, by key. */
	private readonly rowShown = new Map<string, string>();
	/** Containers whose statuses were asked for, so a tracker that fails is asked once until a refresh. */
	private readonly askedMeta = new Set<string>();
	/** The tracker connections were read; before that, none of them means nothing. */
	private ready = false;
	private selectedKey: string | undefined;
	private detailShown: string | undefined;
	private treeShown: string | undefined;
	private boardShown: string | undefined;
	private height = 0;
	private composerEl: HTMLElement | undefined;

	/** Tickets not done. */
	get openCount(): number {
		return this.issues.filter(issue => issue.workflow.group !== 'done').length;
	}

	/** Tickets waiting on the user. */
	get needsYouCount(): number {
		return this.issues.filter(issue => issue.workflow.group === 'needsYou').length;
	}

	constructor(
		parent: HTMLElement,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly opener: IOpenerService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IStorageService private readonly storage: IStorageService,
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.visibleContext = FleetIssuesVisibleContext.bindTo(contextKeyService);
		this._register(toDisposable(() => this.visibleContext.reset()));
		this.prefs = this.readPrefs();
		this.root = append(parent, $('.volt-fleet-issues'));
		this.root.tabIndex = -1;
		this.toolbar = append(this.root, $('.volt-fleet-issues-toolbar'));
		this.body = append(this.root, $('.volt-fleet-issues-body'));
		this.main = append(this.body, $('.volt-fleet-issues-main'));
		this.treeHost = append(this.main, $('.volt-fleet-issues-tree'));
		this.boardHost = $('.volt-fleet-issues-board');
		this.boardScroll = this._register(new DomScrollableElement(this.boardHost, {
			className: 'volt-fleet-issues-board-scroll',
			horizontal: ScrollbarVisibility.Auto,
			vertical: ScrollbarVisibility.Hidden,
			horizontalScrollbarSize: 10,
			useShadows: false,
			// A plain wheel pans the board too; a column with more cards than fit keeps it (see `column`).
			scrollYToX: true,
			alwaysConsumeMouseWheel: false,
			consumeMouseWheelIfScrollbarIsNeeded: false,
		}));
		this.main.appendChild(this.boardScroll.getDomNode());
		this._register(addDisposableListener(this.boardScroll.getDomNode(), 'dragover', e => this.scrollBoardAtEdge(e.clientX)));
		this._register(toDisposable(() => this.endCardDrag()));
		this.emptyEl = append(this.main, $('.volt-fleet-issues-empty'));
		this.detail = append(this.body, $('.volt-fleet-issue-detail'));
		// The details' width is dragged on their left edge (VS Code's sash; double-click resets it).
		this.detailWidth = this.clampDetail(this.storage.getNumber(DETAIL_WIDTH_KEY, StorageScope.PROFILE, DETAIL_DEFAULT_WIDTH));
		this.detail.style.width = `${this.detailWidth}px`;
		this.detailSash = this._register(new Sash(this.body, { getVerticalSashLeft: () => this.body.clientWidth - this.detailWidth }, { orientation: Orientation.VERTICAL }));
		let detailStart = this.detailWidth;
		this._register(this.detailSash.onDidStart(() => detailStart = this.detailWidth));
		this._register(this.detailSash.onDidChange(e => this.setDetailWidth(detailStart - (e.currentX - e.startX))));
		this._register(this.detailSash.onDidReset(() => {
			this.setDetailWidth(DETAIL_DEFAULT_WIDTH);
			this.storage.remove(DETAIL_WIDTH_KEY, StorageScope.PROFILE);
		}));
		this._register(this.detailSash.onDidEnd(() => this.storage.store(DETAIL_WIDTH_KEY, this.detailWidth, StorageScope.PROFILE, StorageTarget.USER)));
		this.actions = this.instantiationService.createInstance(AgentFleetIssueActions, { openIssue: (issue: IFleetIssue) => this.open(issue) });
		this.page = this._register(this.instantiationService.createInstance(AgentFleetIssuePage, this.body, this.pageHost(), this.actions));

		this.linksHost = $('.volt-fleet-issue-links');
		this.links = this._register(this.instantiationService.createInstance(WorkbenchList<ILinkRow>, 'VoltFleetIssueLinks', this.linksHost, new LinkDelegate(), [new LinkRenderer()], {
			identityProvider: { getId: (link: ILinkRow) => link.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetIssues.connections', "Connections"),
				getAriaLabel: (link: ILinkRow) => [link.name, link.detail].filter(Boolean).join(', '),
			},
		}));
		this._register(this.links.onDidOpen(e => e.element?.open?.()));

		const actions: IRowActions = {
			now: () => Date.now(),
			start: issue => void this.actions.start(issue),
			machine: issue => this.machineOf(issue),
			openChat: id => this.actions.openChat(id),
			offered: issue => this.actions.offeredStatus(issue),
			move: (issue, status) => void this.actions.setField([issue], 'status', status),
		};
		this.tree = this._register(this.instantiationService.createInstance(WorkbenchObjectTree<Row>, 'VoltFleetIssues', this.treeHost, new RowDelegate(), [new GroupRenderer(), new IssueRenderer(actions)], {
			identityProvider: { getId: (row: Row) => row.id },
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetIssues.aria', "Issues"),
				getAriaLabel: (row: Row) => row.kind === 'issue'
					? [row.issue.label, row.issue.title, stageName(row.issue.workflow.stage), issueMeta(row.issue, Date.now()), ...row.issue.tasks.slice(0, ROW_MARKS).map(task => `${task.title}: ${statusBucketLabel(task.state)}`)].join(', ')
					: `${row.group.name}, ${row.group.issues.length}`,
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (row: Row) => row.kind === 'issue' ? `${row.issue.label} ${row.issue.title}` : row.group.name },
			dnd: this.dragAndDrop(),
			multipleSelectionSupport: true,
			horizontalScrolling: false,
			renderIndentGuides: RenderIndentGuides.None,
			indent: 0,
			findWidgetEnabled: false,
			setRowLineHeight: false,
			// A click shows the issue beside the list; Enter or a double click opens its page.
			openOnSingleClick: false,
		}));
		this._register(this.tree.onDidChangeSelection(e => {
			// Shift and Cmd or Ctrl clicks gather issues; only a plain click asks for the details.
			if (isMouseEvent(e.browserEvent) && !e.browserEvent.shiftKey && !e.browserEvent.metaKey && !e.browserEvent.ctrlKey && e.elements[0]?.kind === 'issue' && this.root.classList.contains('details-hidden')) {
				this.toggleDetails();
			}
		}));
		this._register(this.tree.onDidChangeFocus(e => {
			const row = e.elements[0];
			if (row?.kind === 'issue') {
				this.select(row.issue.key);
			}
		}));
		this._register(this.tree.onDidOpen(e => {
			if (e.element?.kind === 'issue') {
				this.open(e.element.issue);
			}
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const row = e.node.element;
			if (row?.kind === 'group') {
				const folded = new Set(this.prefs.folded ?? DEFAULT_FOLDED);
				if (e.node.collapsed) {
					folded.add(row.group.id);
				} else {
					folded.delete(row.group.id);
				}
				this.savePrefs({ folded: [...folded] });
				this.tree.rerender(row);
			}
		}));
		this._register(this.tree.onContextMenu(e => {
			if (e.element?.kind === 'issue') {
				const { issue } = e.element;
				const selected = this.selectedIssues();
				this.actions.menu(selected.some(item => item.key === issue.key) ? selected : [issue], isHTMLElement(e.anchor) ? e.anchor : this.treeHost);
			}
		}));

		for (const stage of TICKET_WORKFLOW_STAGES) {
			this.columns.push(this.column(stage, actions));
		}

		this.paintToolbar();
		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(this.trackers.onDidChangeConnections(() => {
			this.paintToolbar();
			this.bind();
		}));
		this._register(this.trackers.onDidChangeIssues(() => this.repaint.schedule()));
		this._register(this.trackers.onDidChangeSyncing(() => this.paintSynced()));
		this._register(this.tickets.onDidChange(() => {
			this.chatIndex.invalidate();
			this.repaint.schedule();
		}));
		this._register(this.history.onDidChange(() => {
			this.chatIndex.invalidate();
			// A chat that streams changes faster than the delay: the repaint already on its way is kept, so marks stay live.
			if (!this.repaint.isScheduled()) {
				this.repaint.schedule();
			}
		}));
		const targetWindow = getWindow(parent);
		this._register(addDisposableListener(targetWindow, 'offline', () => this.repaint.schedule()));
		this._register(addDisposableListener(targetWindow, 'online', () => this.visible && this.retry()));
		void this.trackers.whenReady.then(() => {
			this.ready = true;
			if (!this._store.isDisposed) {
				this.repaint.schedule();
			}
		});
		this._register(this.pullRequests.onDidChange(() => this.repaint.schedule()));
		this._register(this.machines.onDidChange(() => this.repaint.schedule()));
		this._register(toDisposable(() => this.disposeLists()));
		this.applyMode();
		this.paint();
	}

	//#region Outside

	/** Reads while shown; stops reading when hidden. */
	setVisible(visible: boolean): void {
		if (visible === this.visible) {
			return;
		}
		this.visible = visible;
		if (visible) {
			this.bind();
			void this.tickets.projectTickets().then(() => this.repaint.schedule(), () => undefined);
			this.clock.schedule();
			this.visibleContext.set(true);
			this.commandTarget.value = setShownFleetIssues(this);
		} else {
			this.visibleContext.set(false);
			this.commandTarget.clear();
			this.clock.cancel();
			this.disposeLists();
		}
	}

	/** Reads everything again, the connections too: after an error, or when the network is back. */
	private retry(): void {
		void this.trackers.reloadConnections().catch(() => undefined);
		this.refresh();
		this.repaint.schedule();
	}

	refresh(): void {
		this.askedMeta.clear();
		for (const list of this.lists.values()) {
			void list.refresh();
		}
		void this.tickets.projectTickets(true).then(() => this.repaint.schedule(), () => undefined);
	}

	private clampDetail(width: number): number {
		return Math.round(Math.max(DETAIL_MIN_WIDTH, Math.min(DETAIL_MAX_WIDTH, width)));
	}

	private setDetailWidth(width: number): void {
		this.detailWidth = this.clampDetail(width);
		this.detail.style.width = `${this.detailWidth}px`;
		this.layout();
	}

	layout(): void {
		// The sash only works while the details show (not hidden, not behind the issue page).
		this.detailSash.state = this.detail.offsetWidth > 0 ? SashState.Enabled : SashState.Disabled;
		this.detailSash.layout();
		this.height = this.body.clientHeight;
		const mainWidth = this.main.clientWidth;
		this.tree.layout(this.height, mainWidth || undefined);
		const columnHeight = Math.max(0, this.height - 58);
		for (const column of this.columns) {
			column.list.layout(column.host.clientHeight || columnHeight, column.list.getHTMLElement().clientWidth || undefined);
		}
		this.boardScroll.scanDomNode();
		this.layoutLinks();
		this.page.layout(this.height);
	}

	focus(): void {
		if (this.page.visible) {
			this.page.focus();
			return;
		}
		if (this.prefs.board) {
			const column = this.columns.find(item => item.list.length) ?? this.columns[0];
			column.list.domFocus();
			if (!column.list.getFocus().length && column.list.length) {
				column.list.setFocus([0]);
			}
			return;
		}
		this.tree.domFocus();
		if (!this.tree.getFocus().length) {
			const first = this.firstIssueRow();
			if (first) {
				this.tree.setFocus([first]);
			}
		}
	}

	//#endregion

	//#region Toolbar

	private paintToolbar(): void {
		this.toolbarStore.clear();
		clearNode(this.toolbar);
		const searchHost = append(this.toolbar, $('.volt-fleet-issues-search'));
		append(searchHost, $('span.lead')).appendChild(createHomeFilterIcon());
		this.search = this.toolbarStore.add(new InputBox(searchHost, this.contextViewService, {
			placeholder: localize('voltFleetIssues.filter', "Filter issues"),
			ariaLabel: localize('voltFleetIssues.filter', "Filter issues"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this.search.value = this.filter;
		this.toolbarStore.add(this.search.onDidChange(value => {
			this.filter = value;
			this.paint();
		}));
		this.toolbarStore.add(addDisposableListener(this.search.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				if (this.search.value) {
					this.search.value = '';
				} else {
					this.focus();
				}
			} else if (e.key === 'ArrowDown' || e.key === 'Enter') {
				EventHelper.stop(e, true);
				this.focus();
			}
		}));

		const connections = this.trackers.connections;
		const scopes: IVoltDropdownOption<string>[] = [
			{ id: 'all', label: localize('voltFleetIssues.scope.all', "All trackers"), description: localize('voltFleetIssues.scope.allHint', "Assigned to you, your projects' issues and every linked chat"), icon: Codicon.issues },
			...connections.map(connection => ({
				id: connection.id,
				label: VOLT_TICKET_PROVIDER_LABELS[connection.provider],
				description: connection.account?.login ?? connection.account?.name ?? connection.host,
				icon: () => trackerIcon(connection.provider),
			})),
		];
		const scope = scopes.some(item => item.id === this.prefs.scope) ? this.prefs.scope! : 'all';
		createVoltDropdown(this.toolbar, this.contextViewService, {
			options: scopes,
			value: scope,
			ariaLabel: localize('voltFleetIssues.scopeAria', "Which tracker"),
			onChange: value => {
				this.savePrefs({ scope: value });
				this.paint();
			},
		}, this.toolbarStore);

		createVoltDropdown(this.toolbar, this.contextViewService, {
			options: [
				{ id: 'list', label: localize('voltFleetIssues.list', "List"), icon: Codicon.listFlat },
				{ id: 'board', label: localize('voltFleetIssues.board', "Board"), icon: Codicon.layoutPanelJustify },
			],
			value: this.prefs.board ? 'board' : 'list',
			ariaLabel: localize('voltFleetIssues.viewAria', "Show as"),
			onChange: value => this.setBoard(value === 'board'),
		}, this.toolbarStore);

		if (!this.prefs.board) {
			createVoltDropdown<IssueGroupBy>(this.toolbar, this.contextViewService, {
				options: [
					{ id: 'workflow', label: localize('voltFleetIssues.by.workflow', "By progress"), description: localize('voltFleetIssues.by.workflowHint', "Needs you, agent working, in a pull request, backlog, done"), icon: Codicon.listTree },
					{ id: 'status', label: localize('voltFleetIssues.by.status', "By status"), description: localize('voltFleetIssues.by.statusHint', "The tracker's statuses. Drag issues onto one to move them"), icon: Codicon.issues },
					{ id: 'assignee', label: localize('voltFleetIssues.by.assignee', "By assignee"), description: localize('voltFleetIssues.by.assigneeHint', "Drag issues onto a person to assign them"), icon: Codicon.account },
				],
				value: this.prefs.groupBy ?? 'workflow',
				ariaLabel: localize('voltFleetIssues.byAria', "Group by"),
				onChange: groupBy => {
					this.savePrefs({ groupBy });
					this.treeShown = undefined;
					this.paint();
				},
			}, this.toolbarStore);
		}

		this.projectHost = append(this.toolbar, $('span.volt-fleet-issues-project'));
		this.projectShown = undefined;
		this.paintProjectFilter();

		append(this.toolbar, $('.volt-fleet-issues-spacer'));
		// Connections: each tracker's mark and when they last answered; a click lists them with their account and issues.
		const conn = append(this.toolbar, $('button.volt-fleet-issues-conn')) as HTMLButtonElement;
		conn.type = 'button';
		conn.setAttribute('aria-label', localize('voltFleetIssues.connections', "Connections"));
		conn.hidden = !connections.length;
		const marks = append(conn, $('span.marks'));
		for (const provider of [...new Set(connections.map(connection => connection.provider))].slice(0, 4)) {
			marks.appendChild(trackerIcon(provider));
		}
		this.syncedEl = append(conn, $('span.volt-fleet-issues-synced'));
		this.paintSynced();
		const connMenu = this.toolbarStore.add(new MutableDisposable());
		this.toolbarStore.add(addDisposableListener(conn, EventType.CLICK, () => {
			conn.classList.add('open');
			connMenu.value = this.showConnections(conn, () => conn.classList.remove('open'));
		}));

		const keys = append(this.toolbar, $('button.volt-fleet-issues-icon')) as HTMLButtonElement;
		keys.type = 'button';
		keys.appendChild(renderIcon(Codicon.keyboard));
		keys.setAttribute('aria-label', localize('voltFleetIssues.keys', "Keyboard shortcuts"));
		setAgentTooltip(keys, localize('voltFleetIssues.keysTip', "Keyboard shortcuts"), '?');
		this.toolbarStore.add(addDisposableListener(keys, EventType.CLICK, () => this.showShortcuts(keys)));

		if (!connections.length) {
			const connect = this.toolbarStore.add(createVoltButton(this.toolbar, 'secondary'));
			connect.label = localize('voltFleetIssues.connect', "Connect a Tracker");
			this.toolbarStore.add(connect.onDidClick(() => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID)));
		}
		const create = this.toolbarStore.add(createVoltButton(this.toolbar, 'secondary'));
		create.label = localize('voltFleetIssues.new', "New Issue");
		create.element.prepend(createHomeNewIssueIcon());
		create.element.classList.add('volt-fleet-issues-new');
		setAgentTooltip(create.element, localize('voltFleetIssues.newTip', "Create an issue in a tracker, and start an agent on it if you like"), 'C');
		this.toolbarStore.add(create.onDidClick(() => this.openComposer()));
	}

	/** Every connected tracker with its account, how many issues show from it and when it last answered. */
	private showConnections(anchor: HTMLElement, onHide: () => void) {
		type Pick = { readonly run: () => void };
		const now = Date.now();
		const sep = ' \u00b7 ';
		const manage = () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID);
		const items = this.trackers.connections.map((connection): IVoltMenuItem<Pick> => {
			const count = this.issues.filter(issue => this.trackers.connectionFor(issue.ref)?.id === connection.id).length;
			const synced = this.trackers.lastSyncedAt(connection.id);
			const healthy = connection.health === 'ok' || connection.health === 'unknown';
			return {
				id: connection.id,
				label: VOLT_TICKET_PROVIDER_LABELS[connection.provider],
				description: connection.account?.login ?? connection.account?.name ?? connection.host,
				subtitle: healthy
					? [
						count === 1 ? localize('voltFleetIssues.conn.oneIssue', "1 issue") : localize('voltFleetIssues.conn.issues', "{0} issues", count),
						synced ? (now - synced < 60_000 ? localize('voltFleetIssues.conn.syncedNow', "synced just now") : localize('voltFleetIssues.conn.synced', "synced {0} ago", shortTime(now - synced))) : undefined,
						connection.rateLimit ? localize('voltFleetIssues.conn.rate', "{0} requests left", connection.rateLimit.remaining) : undefined,
					].filter(Boolean).join(sep)
					: connection.problem ?? localize('voltFleetIssues.conn.problem', "Not answering. Check it in Integrations."),
				icon: () => trackerIcon(connection.provider),
				checked: this.prefs.scope === connection.id,
				data: {
					run: () => {
						this.savePrefs({ scope: this.prefs.scope === connection.id ? 'all' : connection.id });
						this.paintToolbar();
						this.paint();
					},
				},
			};
		});
		const working = this.issues.filter(issue => issue.chats.some(chat => chat.status === 'running')).length;
		const onMachines = this.issues.filter(issue => { const machine = this.machineOf(issue); return !!machine && isLiveMachine(machine.state); }).length;
		const sections: IVoltMenuSection<Pick>[] = [{ id: 'trackers', title: localize('voltFleetIssues.conn.trackers', "Trackers"), items }];
		sections.push({
			id: 'work',
			title: localize('voltFleetIssues.conn.work', "Work"),
			items: [
				{ id: 'agents', label: localize('voltFleetIssues.conn.agents', "Agents at Work"), icon: () => createHomeNewChatIcon(), badge: String(working), disabled: true, data: { run: () => undefined } },
				...(this.machines.available ? [{ id: 'machines', label: localize('voltFleetIssues.conn.machines', "Issues on Cloud Machines"), icon: () => createAwsIcon(14), badge: String(onMachines), disabled: true, data: { run: () => undefined } }] : []),
			],
		});
		return showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: 320,
			ariaLabel: localize('voltFleetIssues.connections', "Connections"),
			sections: () => sections,
			footer: [
				{ id: 'sync', label: localize('voltFleetIssues.conn.sync', "Sync Now"), icon: Codicon.refresh, data: { run: () => this.refresh() } },
				{ id: 'manage', label: localize('voltFleetIssues.conn.manage', "Manage Integrations…"), icon: Codicon.settingsGear, data: { run: manage } },
			],
			onPick: picked => picked.data?.run(),
			onHide,
		});
	}

	private get offline(): boolean {
		return !getWindow(this.root).navigator.onLine;
	}

	private paintSynced(): void {
		if (!this.syncedEl) {
			return;
		}
		// Rows from before a failed read stay, marked with their age: the one time the tab says it is behind.
		const failed = [...this.lists.values()].filter(list => list.problem);
		const stale = failed.length > 0 && !this.trackers.syncing;
		this.syncedEl.classList.toggle('stale', stale || this.offline);
		if (this.offline) {
			this.syncedEl.textContent = localize('voltFleetIssues.offlineShort', "Offline");
			return;
		}
		if (this.trackers.syncing) {
			this.syncedEl.textContent = localize('voltFleetIssues.syncing', "Syncing");
			return;
		}
		if (stale) {
			const from = Math.min(...failed.map(list => list.at ?? 0));
			this.syncedEl.textContent = from ? localize('voltFleetIssues.staleSince', "Not refreshed for {0}", shortTime(Date.now() - from)) : localize('voltFleetIssues.stale', "Not refreshed");
			return;
		}
		const last = Math.max(0, ...this.trackers.connections.map(connection => this.trackers.lastSyncedAt(connection.id) ?? 0));
		const age = Date.now() - last;
		this.syncedEl.textContent = !last ? '' : age < 60_000 ? localize('voltFleetIssues.syncedNow', "Synced just now") : localize('voltFleetIssues.synced', "Synced {0} ago", shortTime(age));
	}

	/** Every key of the tab, grouped and searchable like Linear's shortcut sheet; picking one does it. */
	private showShortcuts(anchor: HTMLElement): void {
		const mod = isMacintosh ? '\u2318' : 'Ctrl+';
		const shift = isMacintosh ? '\u21e7' : 'Shift+';
		const enter = isMacintosh ? '\u21b5' : 'Enter';
		type Pick = { readonly run: () => void };
		const issue = () => this.focusedIssue();
		const onIssue = (action: (issue: IFleetIssue) => void) => () => { const target = issue(); if (target) { action(target); } };
		const command = (id: FleetIssueCommand) => () => this.runCommand(id);
		const item = (id: string, label: string, keybinding: string, run: () => void, icon?: ThemeIcon): IVoltMenuItem<Pick> => ({ id, label, keybinding, ...(icon ? { icon } : {}), data: { run } });
		const sections: IVoltMenuSection<Pick>[] = [
			{
				id: 'navigate', title: localize('voltFleetIssues.keys.navigate', "Navigate"), items: [
					item('move', localize('voltFleetIssues.keys.move', "Next or previous issue"), 'J  K', () => this.move(1), Codicon.arrowSwap),
					item('open', localize('voltFleetIssues.keys.open', "Open issue"), enter, onIssue(target => this.open(target)), Codicon.goToFile),
					item('back', localize('voltFleetIssues.keys.back', "Back to the list"), 'Esc', () => this.page.visible && this.back(), Codicon.arrowLeft),
					item('peek', localize('voltFleetIssues.keys.peek', "Show or hide details"), 'Space', () => this.toggleDetails(), Codicon.layoutSidebarRight),
					item('board', localize('voltFleetIssues.keys.board', "Switch list and board"), `${mod}B`, () => this.setBoard(!this.prefs.board), Codicon.layoutPanelJustify),
					item('filter', localize('voltFleetIssues.keys.filter', "Filter"), '/', () => { this.search.focus(); this.search.select(); }, Codicon.filter),
				],
			},
			{
				id: 'work', title: localize('voltFleetIssues.keys.work', "Agents"), items: [
					item('primary', localize('voltFleetIssues.keys.primary', "Start agent, approve, fix or merge"), `${mod}${enter}`, command('primary'), Codicon.play),
					item('create', localize('voltFleetIssues.keys.create', "New issue"), 'C', () => this.openComposer(), Codicon.add),
				],
			},
			{
				id: 'edit', title: localize('voltFleetIssues.keys.edit', "Change the issue"), items: [
					item('status', localize('voltFleetIssues.status', "Change Status"), 'S', command('status'), Codicon.circleLarge),
					item('priority', localize('voltFleetIssues.priority', "Change Priority"), 'P', command('priority'), Codicon.flame),
					item('assignee', localize('voltFleetIssues.assignee', "Assign"), 'A', command('assignee'), Codicon.account),
					item('me', localize('voltFleetIssues.keys.me', "Assign to me"), 'I', command('assignToMe'), Codicon.person),
					item('labels', localize('voltFleetIssues.labels', "Labels"), 'L', command('labels'), Codicon.tag),
					item('delete', localize('voltFleetIssues.keys.delete', "Delete or close"), `${mod}${isMacintosh ? '\u232b' : 'Backspace'}`, onIssue(target => void this.actions.deleteIssue(target)), Codicon.trash),
				],
			},
			{
				id: 'copy', title: localize('voltFleetIssues.keys.copy', "Copy"), items: [
					item('key', localize('voltFleetIssues.copyKey', "Copy Key"), `${mod}.`, onIssue(target => void this.clipboard.writeText(target.label)), Codicon.copy),
					item('branch', localize('voltFleetIssues.keys.branch', "Copy branch name"), `${mod}${shift}.`, onIssue(target => this.actions.copyBranch(target)), Codicon.gitBranch),
					item('link', localize('voltFleetIssues.copyLink', "Copy Link"), `${mod}${shift},`, onIssue(target => void this.clipboard.writeText(target.url)), Codicon.link),
				],
			},
		];
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 340,
			maxListHeight: 520,
			ariaLabel: localize('voltFleetIssues.keys', "Keyboard shortcuts"),
			className: 'volt-fleet-shortcuts',
			search: { placeholder: localize('voltFleetIssues.keys.search', "Search shortcuts"), icon: true },
			sections,
			onPick: picked => picked.data?.run(),
		});
	}

	//#endregion

	//#region Data

	private disposeLists(): void {
		this.listStore.clear();
		for (const list of this.lists.values()) {
			list.dispose();
		}
		this.lists.clear();
	}

	/** One live list per connection for what is assigned to the user, and one for what they finished this week. */
	private bind(): void {
		this.disposeLists();
		if (!this.visible) {
			return;
		}
		// Whole days: the same query all day, so the list read last (also by an earlier run) shows at once.
		const doneSince = startOfDay(Date.now() - DONE_WINDOW_MS);
		for (const connection of this.trackers.connections) {
			const queries: IVoltTrackerIssueQuery[] = [
				{ connectionId: connection.id, assignee: 'me', states: ['open', 'started'], sort: 'updated', limit: 50 },
				{ connectionId: connection.id, assignee: 'me', states: ['done'], sort: 'updated', updatedSince: doneSince, limit: 20 },
			];
			queries.forEach((query, index) => {
				const list = this.trackers.query(query);
				this.lists.set(`${connection.id}#${index}`, list);
				this.listStore.add(list.onDidChange(() => this.repaint.schedule()));
			});
		}
		this.paint();
	}

	private collect(): IFleetIssue[] {
		interface ISource { summary: IVoltTicketSummary; tracker?: IVoltTrackerIssue; root?: URI; projectName?: string }
		const sources = new Map<string, ISource>();
		for (const list of this.lists.values()) {
			for (const issue of list.issues) {
				sources.set(issue.key, { summary: issue, tracker: issue });
			}
		}
		for (const project of this.tickets.knownProjectTickets) {
			for (const ticket of project.tickets) {
				const known = sources.get(ticket.key);
				if (known) {
					known.root ??= project.root;
					known.projectName ??= project.projectName;
				} else {
					sources.set(ticket.key, { summary: ticket, root: project.root, projectName: project.projectName });
				}
			}
		}
		// Whatever a chat works on shows, assigned to the user or not.
		for (const meta of this.history.list({ includeArchived: false, inWindow: true })) {
			const link = this.tickets.ticketOf(meta.id);
			if (link?.snapshot && !sources.has(link.key)) {
				sources.set(link.key, { summary: link.snapshot });
			}
		}
		const scope = this.prefs.scope && this.prefs.scope !== 'all' ? this.prefs.scope : undefined;
		const now = Date.now();
		const out: IFleetIssue[] = [];
		for (const source of sources.values()) {
			const { summary } = source;
			if (scope && this.trackers.connectionFor(summary.ref)?.id !== scope) {
				continue;
			}
			const issue = fleetIssueFor(source, this.tickets, this.history, this.pullRequests, this.chatIndex.get(summary.key));
			// Done shows for a week: the board is about what is still moving.
			if (issue.workflow.group === 'done' && summary.updatedAt && now - summary.updatedAt > DONE_WINDOW_MS && !issue.chats.some(chat => now - chat.updatedAt < DONE_WINDOW_MS)) {
				continue;
			}
			out.push(issue);
		}
		return out;
	}

	private matches(issue: IFleetIssue): boolean {
		if (this.places.size && !this.places.has(issuePlace(issue)?.id ?? '')) {
			return false;
		}
		const q = this.filter.trim().toLowerCase();
		if (!q) {
			return true;
		}
		return [issue.label, issue.title, issue.stateName, stageName(issue.workflow.stage), ...issue.labels, ...issue.assignees, ...issue.chats.map(chat => chat.title)].join(' ').toLowerCase().includes(q);
	}

	private sorted(issues: readonly IFleetIssue[]): IFleetIssue[] {
		const activity = (issue: IFleetIssue) => Math.max(issue.updatedAt ?? 0, ...issue.chats.map(chat => chat.updatedAt));
		return [...issues].sort((a, b) =>
			(a.workflow.wait ? TICKET_WAIT_RANK[a.workflow.wait] : 99) - (b.workflow.wait ? TICKET_WAIT_RANK[b.workflow.wait] : 99)
			|| TICKET_WORKFLOW_STAGES.indexOf(b.workflow.stage) - TICKET_WORKFLOW_STAGES.indexOf(a.workflow.stage)
			|| activity(b) - activity(a));
	}

	//#endregion

	//#region Painting

	/**
	 * Every repository (or team, project, board) the issues come from; any number can be ticked. The
	 * trigger is drawn like Volt's dropdown; the menu stays open while ticking. Redrawn only when the
	 * set of places or the choice changes.
	 */
	private paintProjectFilter(): void {
		const host = this.projectHost;
		if (!host) {
			return;
		}
		type Place = { readonly id: string; readonly label: string; readonly provider?: IFleetIssue['ref']['provider'] };
		const places = new Map<string, Place>();
		for (const issue of this.issues) {
			const place = issuePlace(issue);
			if (place && !places.has(place.id)) {
				places.set(place.id, { ...place, provider: place.id.startsWith('project:') ? undefined : issue.ref.provider });
			}
		}
		for (const chosen of this.places.values()) {
			if (!places.has(chosen.id)) {
				places.set(chosen.id, chosen);
			}
		}
		const sorted = [...places.values()].sort((a, b) => a.label.localeCompare(b.label));
		const signature = JSON.stringify([sorted.map(place => place.id), [...this.places.keys()]]);
		if (signature === this.projectShown) {
			return;
		}
		this.projectShown = signature;
		this.projectStore.clear();
		clearNode(host);
		const iconOf = (place: Place | undefined): HTMLElement => place?.provider ? trackerIcon(place.provider) : place ? createHomeFolderIcon() : renderIcon(Codicon.repo);

		const trigger = append(host, $('button.volt-dropdown')) as HTMLButtonElement;
		trigger.type = 'button';
		trigger.setAttribute('aria-haspopup', 'menu');
		trigger.setAttribute('aria-label', localize('voltFleetIssues.placeAria', "Which repositories"));
		const chosen = [...this.places.values()];
		const first = chosen.length ? places.get(chosen[0].id) ?? chosen[0] : undefined;
		const icon = iconOf(first);
		icon.classList.add('volt-dropdown-icon');
		trigger.appendChild(icon);
		append(trigger, $('span.volt-dropdown-label')).textContent = !chosen.length
			? localize('voltFleetIssues.place.all', "All repositories")
			: chosen.length === 1 ? chosen[0].label : localize('voltFleetIssues.place.some', "{0} +{1}", chosen[0].label, chosen.length - 1);
		const chevron = renderIcon(Codicon.chevronDown);
		chevron.classList.add('volt-dropdown-chevron');
		trigger.appendChild(chevron);

		type Pick = { readonly id: string | undefined };
		const menu = this.projectStore.add(new MutableDisposable());
		this.projectStore.add(addDisposableListener(trigger, EventType.CLICK, () => {
			trigger.classList.add('open');
			const items = (): IVoltMenuItem<Pick>[] => [
				{ id: '\u0000all', label: localize('voltFleetIssues.place.all', "All repositories"), icon: Codicon.repo, checked: !this.places.size, data: { id: undefined } },
				...sorted.map(place => ({ id: place.id, label: place.label, icon: () => iconOf(place), checked: this.places.has(place.id), keepOpen: true, data: { id: place.id } })),
			];
			const handle = showVoltMenu<Pick>(this.contextViewService, {
				anchor: trigger,
				width: Math.max(260, trigger.offsetWidth),
				ariaLabel: localize('voltFleetIssues.placeAria', "Which repositories"),
				...(sorted.length >= 8 ? { search: { placeholder: localize('voltFleetIssues.placeSearch', "Repositories") } } : {}),
				sections: () => [{ id: 'all', items: items() }],
				onPick: picked => {
					const id = picked.data?.id;
					if (!id) {
						this.places.clear();
					} else if (this.places.has(id)) {
						this.places.delete(id);
					} else {
						const place = places.get(id);
						if (place) {
							this.places.set(id, { id: place.id, label: place.label });
						}
					}
					handle.refresh();
					this.treeShown = undefined;
					this.boardShown = undefined;
					this.paint();
					this.layout();
				},
				onHide: () => {
					trigger.classList.remove('open');
					this.projectShown = undefined;
					this.paintProjectFilter();
				},
			});
			menu.value = handle;
		}));
	}

	private paint(clockOnly = false): void {
		if (!clockOnly) {
			this.indexMachines();
			this.issues = this.collect();
			this._onDidChangeCounts.fire();
			this.paintProjectFilter();
		}
		const shown = this.sorted(this.issues.filter(issue => this.matches(issue)));
		if (this.visible) {
			this.askMeta();
		}
		this.groups = this.prefs.board ? [] : this.group(shown);
		this.order = this.prefs.board
			? TICKET_WORKFLOW_STAGES.flatMap(stage => shown.filter(issue => issue.workflow.stage === stage).map(issue => issue.key))
			: this.groups.flatMap(group => group.issues.map(issue => issue.key));
		this.paintSynced();
		this.paintEmpty(shown.length);
		if (this.prefs.board) {
			this.paintBoard(shown);
		} else {
			this.paintList();
		}
		if (this.selectedKey && !this.issues.some(issue => issue.key === this.selectedKey)) {
			this.selectedKey = undefined;
		}
		if (!this.selectedKey) {
			this.selectedKey = shown[0]?.key;
		}
		this.paintDetail();
		if (this.page.visible) {
			this.page.paint();
		}
	}

	/** No row to show: say why, and offer the one thing that helps. Rows already there are never replaced by this. */
	private paintEmpty(count: number): void {
		this.emptyEl.hidden = count > 0;
		const { text, action, run } = count ? { text: '' } : this.emptyState();
		// A repaint that says the same leaves the button under the pointer and the keyboard.
		const shown = `${text}\n${action ?? ''}`;
		if (shown === this.emptyShown) {
			return;
		}
		this.emptyShown = shown;
		this.emptyStore.clear();
		clearNode(this.emptyEl);
		append(this.emptyEl, $('p')).textContent = text;
		if (action && run) {
			const button = this.emptyStore.add(createVoltButton(this.emptyEl, 'secondary'));
			button.label = action;
			this.emptyStore.add(button.onDidClick(run));
		}
	}

	private emptyState(): { readonly text: string; readonly action?: string; readonly run?: () => void } {
		const lists = [...this.lists.values()];
		const problem = lists.find(list => list.problem)?.problem ?? this.trackers.connectionsProblem;
		const retry = { action: localize('voltFleetIssues.retry', "Retry"), run: () => this.retry() };
		if (this.issues.length) {
			return this.filter.trim()
				? { text: localize('voltFleetIssues.noMatch', "No issue matches \u201c{0}\u201d.", this.filter.trim()) }
				: { text: localize('voltFleetIssues.noneInPlace', "No open issue in the repositories you picked."), action: localize('voltFleetIssues.showAll', "Show All Repositories"), run: () => this.setPlace(undefined) };
		}
		if (this.offline) {
			return { text: localize('voltFleetIssues.offline', "You are offline. Your issues load when the connection is back."), ...retry };
		}
		if (!this.ready || lists.some(list => list.loading)) {
			return { text: localize('voltFleetIssues.loading', "Reading your trackers\u2026") };
		}
		if (problem) {
			return { text: localize('voltFleetIssues.failed', "Your issues could not be read: {0}", problem), ...retry };
		}
		if (!this.trackers.connections.length && !this.tickets.knownProjectTickets.some(project => project.tickets.length)) {
			return { text: localize('voltFleetIssues.none', "Connect Linear, Jira, GitHub, GitLab, Trello or a unified API account and the issues assigned to you show here, ready to hand to an agent.") };
		}
		return { text: localize('voltFleetIssues.allClear', "Nothing assigned to you is open. Press C to create an issue.") };
	}

	private firstIssueRow(): Row | undefined {
		for (const group of this.groups) {
			const row = group.issues.length ? this.rowByKey.get(group.issues[0].key) : undefined;
			if (row && !(this.prefs.folded ?? DEFAULT_FOLDED).includes(group.id) && this.tree.hasElement(row)) {
				return row;
			}
		}
		return undefined;
	}

	/** The list's groups. While nothing narrows it, statuses and you are there without an issue too: somewhere to drop. */
	private group(shown: readonly IFleetIssue[]): IShownGroup[] {
		if (!shown.length) {
			return [];
		}
		const open = !this.filter.trim() && !this.places.size;
		switch (this.prefs.groupBy) {
			case 'status': {
				const known = open ? [...this.containers().values()].flatMap(({ connectionId, containerId }) => this.trackers.knownContainerMeta(connectionId, containerId)?.statuses ?? []) : [];
				return groupRowsByStatus(shown, known).map(({ id, name, category, option, issues }): IShownGroup => ({
					id, name, issues,
					mark: { stage: category === 'done' ? 'done' : category === 'started' ? 'agent' : 'backlog' },
					drop: { field: 'status', option },
				}));
			}
			case 'assignee': {
				const scope = this.prefs.scope && this.prefs.scope !== 'all' ? this.prefs.scope : undefined;
				const people = open ? this.trackers.connections.flatMap(connection => connection.account && (!scope || scope === connection.id) ? [connection.account] : []) : [];
				return groupRowsByAssignee(shown, people).map(({ id, name, option, issues }): IShownGroup => ({
					id, name, issues, mark: { person: option?.name }, drop: { field: 'assignee', option },
				}));
			}
			default:
				return TICKET_WORKFLOW_GROUPS.map((group): IShownGroup => ({
					id: group, name: groupName(group), mark: { stage: GROUP_STAGE[group], needsYou: group === 'needsYou' }, drop: { workflow: group },
					issues: shown.filter(issue => issue.workflow.group === group),
				})).filter(group => group.issues.length);
		}
	}

	/** The teams, projects or repositories of the issues shown, each once. */
	private containers(): Map<string, { readonly connectionId: string; readonly containerId: string; readonly worked: boolean }> {
		const found = new Map<string, { readonly connectionId: string; readonly containerId: string; readonly worked: boolean }>();
		for (const { tracker, tasks } of this.issues) {
			if (tracker?.container) {
				const id = `${tracker.connectionId}\n${tracker.container.id}`;
				found.set(id, { connectionId: tracker.connectionId, containerId: tracker.container.id, worked: !!found.get(id)?.worked || tasks.some(task => task.state === 'done') });
			}
		}
		return found;
	}

	/** Reads the statuses that are needed and not known yet: to group by them, or to offer one after a chat finished. */
	private askMeta(): void {
		for (const [id, { connectionId, containerId, worked }] of this.containers()) {
			if ((worked || this.prefs.groupBy === 'status') && !this.askedMeta.has(id) && !this.trackers.knownContainerMeta(connectionId, containerId)) {
				this.askedMeta.add(id);
				this.trackers.containerMeta(connectionId, containerId).then(() => {
					if (!this._store.isDisposed) {
						this.repaint.schedule();
					}
				}, () => undefined);
			}
		}
	}

	/** What a drop of these issues on the row's group would change; undefined when it takes none of them. */
	private dropOn(dragged: readonly IFleetIssue[], target: Row | undefined): (() => void) | undefined {
		const group = target?.kind === 'group' ? target.group : this.groups.find(item => item.issues.some(issue => issue.key === target?.id));
		if (!group) {
			return undefined;
		}
		const { drop } = group;
		if ('workflow' in drop) {
			const moves = dragged.flatMap(issue => {
				const action = issueDropAction(issue.workflow.stage, drop.workflow);
				return action && (action === 'start' || this.actions.canSet(issue, 'status')) ? [{ issue, action }] : [];
			});
			return moves.length ? () => void this.actions.drop(moves.map(move => move.issue), moves[0].action) : undefined;
		}
		const inside = new Set(group.issues.map(issue => issue.key));
		const moves = dragged.filter(issue => !inside.has(issue.key) && this.actions.canSet(issue, drop.field));
		return moves.length ? () => void this.actions.setField(moves, drop.field, drop.option) : undefined;
	}

	/** One row, or the whole selection it is part of, onto another group: anywhere in it. The group lights up only when it would change something. */
	private dragAndDrop(): ITreeDragAndDrop<Row> {
		const dragged = (data: IDragAndDropData) => data instanceof ElementsDragAndDropData
			? (data as ElementsDragAndDropData<Row>).elements.flatMap(row => row.kind === 'issue' ? [row.issue] : []) : [];
		return {
			getDragURI: row => row.kind === 'issue' ? `volt-issue:${row.id}` : null,
			getDragLabel: rows => {
				const issues = rows.flatMap(row => row.kind === 'issue' ? [row.issue] : []);
				return issues.length === 1 ? `${issues[0].label} ${issues[0].title}` : localize('voltFleetIssues.count', "{0} issues", issues.length);
			},
			onDragOver: (data, target) => this.dropOn(dragged(data), target)
				? target?.kind === 'issue' ? TreeDragOverReactions.acceptBubbleUp() : TreeDragOverReactions.acceptBubbleDown(true)
				: false,
			drop: (data, target) => this.dropOn(dragged(data), target)?.(),
			dispose: () => undefined,
		};
	}

	/** Everything a row draws, so it is drawn again only when that changed. */
	private rowSignature(issue: IFleetIssue, now: number): string {
		const machine = this.machineOf(issue);
		return JSON.stringify([
			issue.title, issue.label, issue.stateName, issue.workflow, issueMeta(issue, now), issue.assignees, issue.updatedAt, machine?.id, machine?.state,
			issue.tracker?.priority, issue.tracker?.labelItems ?? issue.labels, issueResultLine(issue), this.actions.offeredStatus(issue)?.name,
			issue.tasks.map(task => [task.id, task.title, task.state, task.detail]), issue.pullRequests.map(link => [link.key, link.snapshot?.state]),
		]);
	}

	private paintList(): void {
		const now = Date.now();
		const structure = JSON.stringify(this.groups.map(group => [group.id, group.name, group.issues.map(issue => issue.key)]));
		const unmoved = structure === this.treeShown;
		this.treeShown = structure;
		if (!unmoved) {
			this.rowShown.clear();
		}
		for (const issue of this.groups.flatMap(group => group.issues)) {
			const signature = this.rowSignature(issue, now);
			const row = unmoved ? this.rowByKey.get(issue.key) : undefined;
			if (row?.kind === 'issue') {
				row.issue = issue;
				if (this.rowShown.get(issue.key) !== signature && this.tree.hasElement(row)) {
					this.tree.rerender(row);
				}
			}
			this.rowShown.set(issue.key, signature);
		}
		if (unmoved) {
			return;
		}
		const folded = new Set(this.prefs.folded ?? DEFAULT_FOLDED);
		const children: ITreeElement<Row>[] = [];
		this.rowByKey.clear();
		for (const group of this.groups) {
			children.push({
				element: { kind: 'group', id: `group:${group.id}`, group },
				collapsible: true,
				collapsed: folded.has(group.id),
				children: group.issues.map(issue => {
					const element: Row = { kind: 'issue', id: issue.key, issue };
					this.rowByKey.set(issue.key, element);
					return { element };
				}),
			});
		}
		const focusedKey = this.tree.getFocus()[0]?.id;
		const selectedKeys = this.selectedIssues().map(issue => issue.key);
		this.tree.setChildren(null, children);
		// The rows are new objects: focus and the whole selection go back to the same issues.
		const rows = (keys: readonly (string | undefined)[]) => keys.flatMap(key => {
			const row = key === undefined ? undefined : this.rowByKey.get(key);
			return row && this.tree.hasElement(row) ? [row] : [];
		});
		const focused = rows([focusedKey ?? this.selectedKey]);
		if (focused.length) {
			this.tree.setFocus(focused);
		}
		const selected = rows(selectedKeys);
		this.tree.setSelection(selected.length ? selected : focused);
	}

	private column(stage: TicketWorkflowStage, actions: IRowActions): IBoardColumn {
		const element = append(this.boardHost, $('.volt-fleet-issue-column'));
		const head = append(element, $('.head'));
		drawGlyph(append(head, $('span')), stage);
		append(head, $('span.name')).textContent = stageName(stage);
		const count = append(head, $('span.count'));
		const host = append(element, $('.cards'));
		const dragKey = () => this.cardDrag?.key;
		const drag: ICardDrag = {
			get key() { return dragKey(); },
			begin: (issue, card, e) => this.beginCardDrag(issue, card, e),
			end: () => this.endCardDrag(),
		};
		const list = this._register(this.instantiationService.createInstance(WorkbenchList<IFleetIssue>, `VoltFleetIssueColumn-${stage}`, host, new CardDelegate(), [new CardRenderer(actions, drag)], {
			identityProvider: { getId: (issue: IFleetIssue) => issue.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			setRowLineHeight: false,
			// A sideways swipe over a column belongs to the board.
			alwaysConsumeMouseWheel: false,
			// A click opens the issue's page; a drag ends in no click, so it opens nothing.
			openOnSingleClick: true,
			accessibilityProvider: {
				getWidgetAriaLabel: () => stageName(stage),
				getAriaLabel: (issue: IFleetIssue) => `${issue.label} ${issue.title}, ${issueMeta(issue, Date.now())}`,
			},
		}));
		// A column that scrolls keeps up and down to itself, so reaching its end doesn't pan the board.
		this._register(addDisposableListener(host, 'wheel', e => {
			if (Math.abs(e.deltaY) >= Math.abs(e.deltaX) && !e.shiftKey && list.scrollHeight > list.renderHeight) {
				e.stopPropagation();
			}
		}, { passive: true }));
		this._register(list.onDidChangeFocus(e => e.elements[0] && this.select(e.elements[0].key)));
		this._register(list.onDidOpen(e => e.element && this.open(e.element)));
		this._register(list.onContextMenu(e => e.element && this.actions.menu([e.element], isHTMLElement(e.anchor) ? e.anchor : host)));
		// A backlog card dropped on Agent starts an agent on it: the only move the board makes. Nothing
		// happens before the drop, and the other columns take no drop at all.
		if (stage !== 'agent') {
			return { stage, element, count, host, list, slot: undefined };
		}
		const hint = append(element, $('.drop-hint'));
		hint.textContent = localize('voltFleetIssues.dropHint', "Drop a ticket here to start an agent");
		const column: IBoardColumn = { stage, element, count, host, list, slot: append(host, $('.drop-slot')) };
		this._register(addDisposableListener(element, 'dragover', e => {
			if (this.cardDrag?.stage !== 'backlog' || !e.dataTransfer) {
				return;
			}
			e.preventDefault();
			e.dataTransfer.dropEffect = 'move';
			this.showCardDrop(column, e.clientY);
		}));
		this._register(addDisposableListener(element, 'dragleave', e => {
			if (!element.contains(e.relatedTarget as Node | null)) {
				this.clearCardDrop();
			}
		}));
		this._register(addDisposableListener(element, 'drop', e => {
			const key = e.dataTransfer?.getData(CARD_DRAG_TYPE) || this.cardDrag?.key;
			this.endCardDrag();
			const issue = this.issues.find(item => item.key === key);
			if (issue && issue.workflow.stage === 'backlog') {
				e.preventDefault();
				// The chat is made quietly: the card lands in Agent and the user opens the chat from it when ready.
				void this.actions.start(issue, { background: true });
			}
		}));
		return column;
	}

	/** The drag image is the card itself, held where it was grabbed; the card left behind dims to a placeholder. */
	private beginCardDrag(issue: IFleetIssue, card: HTMLElement, e: DragEvent): void {
		this.endCardDrag();
		const rect = card.getBoundingClientRect();
		const ghost = card.cloneNode(true) as HTMLElement;
		ghost.classList.remove('dragging');
		ghost.classList.add('drag-image');
		ghost.style.width = `${rect.width}px`;
		ghost.style.height = `${rect.height}px`;
		this.root.appendChild(ghost);
		e.dataTransfer?.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
		const targetWindow = getWindow(this.root);
		const bounds = this.boardScroll.getDomNode().getBoundingClientRect();
		this.cardDrag = { key: issue.key, stage: issue.workflow.stage, left: bounds.left, right: bounds.right };
		// After the browser has taken its picture of the card.
		targetWindow.setTimeout(() => {
			ghost.remove();
			if (this.cardDrag?.key === issue.key) {
				card.classList.add('dragging');
				this.root.classList.add('dragging-card');
			}
		}, 0);
	}

	/** Drop, a drag let go elsewhere, and Escape all end here. */
	private endCardDrag(): void {
		if (!this.cardDrag) {
			return;
		}
		this.cardDrag = undefined;
		this.clearCardDrop();
		this.edgeScroll = 0;
		if (this.edgeScrollFrame !== undefined) {
			getWindow(this.root).cancelAnimationFrame(this.edgeScrollFrame);
			this.edgeScrollFrame = undefined;
		}
		this.root.classList.remove('dragging-card');
		for (const card of this.boardHost.querySelectorAll('.volt-fleet-issue-card.dragging')) {
			card.classList.remove('dragging');
		}
	}

	/** Opens the gap where the card would land: the cards from there down make room for it. */
	private showCardDrop(column: IBoardColumn, clientY: number): void {
		if (this.cardDrop?.column !== column) {
			this.clearCardDrop();
			this.cardDrop = { column, top: column.host.getBoundingClientRect().top, index: -1, scrollTop: -1 };
			column.element.classList.add('drop');
		}
		const drop = this.cardDrop;
		const scrollTop = column.list.scrollTop;
		// Every card is as tall as the next, so the midpoints need no measuring.
		const index = Math.max(0, Math.min(column.list.length, Math.round((clientY - drop.top + scrollTop) / CARD_HEIGHT)));
		if (index === drop.index && scrollTop === drop.scrollTop) {
			return;
		}
		drop.index = index;
		drop.scrollTop = scrollTop;
		if (column.slot) {
			column.slot.style.transform = `translateY(${index * CARD_HEIGHT - scrollTop}px)`;
		}
		for (const row of column.host.querySelectorAll<HTMLElement>('.monaco-list-row')) {
			row.classList.toggle('make-room', Number(row.dataset.index) >= index);
		}
	}

	private clearCardDrop(): void {
		const drop = this.cardDrop;
		if (!drop) {
			return;
		}
		this.cardDrop = undefined;
		drop.column.element.classList.remove('drop');
		for (const row of drop.column.host.querySelectorAll('.monaco-list-row.make-room')) {
			row.classList.remove('make-room');
		}
	}

	/** A card held near the board's left or right edge scrolls the board that way. */
	private scrollBoardAtEdge(clientX: number): void {
		const drag = this.cardDrag;
		if (!drag) {
			return;
		}
		const EDGE = 56;
		const fromLeft = clientX - drag.left;
		const fromRight = drag.right - clientX;
		this.edgeScroll = fromLeft < EDGE ? -Math.ceil((EDGE - Math.max(0, fromLeft)) / 4) : fromRight < EDGE ? Math.ceil((EDGE - Math.max(0, fromRight)) / 4) : 0;
		if (!this.edgeScroll || this.edgeScrollFrame !== undefined) {
			return;
		}
		const targetWindow = getWindow(this.root);
		const step = () => {
			this.edgeScrollFrame = undefined;
			if (!this.cardDrag || !this.edgeScroll) {
				return;
			}
			const before = this.boardScroll.getScrollPosition().scrollLeft;
			this.boardScroll.setScrollPosition({ scrollLeft: before + this.edgeScroll });
			if (this.boardScroll.getScrollPosition().scrollLeft !== before) {
				this.edgeScrollFrame = targetWindow.requestAnimationFrame(step);
			}
		};
		this.edgeScrollFrame = targetWindow.requestAnimationFrame(step);
	}

	private paintBoard(issues: readonly IFleetIssue[]): void {
		const now = Date.now();
		const signature = JSON.stringify(issues.map(issue => [issue.key, issue.title, issue.workflow, issueMeta(issue, now), issue.assignees]));
		if (signature === this.boardShown) {
			return;
		}
		this.boardShown = signature;
		for (const column of this.columns) {
			const members = issues.filter(issue => issue.workflow.stage === column.stage);
			column.count.textContent = String(members.length);
			column.element.classList.toggle('empty', !members.length);
			const focused = column.list.getFocusedElements()[0]?.key;
			column.list.splice(0, column.list.length, members);
			const at = focused ? members.findIndex(issue => issue.key === focused) : -1;
			if (at >= 0) {
				column.list.setFocus([at]);
			}
		}
		this.boardScroll.scanDomNode();
	}

	private applyMode(): void {
		this.root.classList.toggle('board', !!this.prefs.board);
		this.root.classList.toggle('details-hidden', this.prefs.board ? !this.prefs.boardDetails : this.prefs.details === false);
		this.treeHost.hidden = !!this.prefs.board;
		this.boardHost.hidden = !this.prefs.board;
		this.boardScroll.getDomNode().hidden = !this.prefs.board;
	}

	private setBoard(board: boolean): void {
		if (!!this.prefs.board === board) {
			return;
		}
		this.savePrefs({ board });
		this.treeShown = undefined;
		this.boardShown = undefined;
		this.applyMode();
		this.paintToolbar();
		this.paint();
		this.layout();
		this.focus();
	}

	private toggleDetails(): void {
		this.savePrefs(this.prefs.board ? { boardDetails: !this.prefs.boardDetails } : { details: this.prefs.details === false });
		this.applyMode();
		this.layout();
	}

	//#endregion

	//#region Details

	private select(key: string): void {
		if (key === this.selectedKey) {
			return;
		}
		this.selectedKey = key;
		this.paintDetail();
	}

	private selected(): IFleetIssue | undefined {
		return this.issues.find(issue => issue.key === this.selectedKey);
	}

	/** The machine an issue's work runs on: a live one first, else the last one used. */
	private machineOf(issue: IFleetIssue): ICloudMachine | undefined {
		for (const chat of issue.chats) {
			const machine = this.machineByChat.get(chat.id);
			if (machine) {
				return machine;
			}
		}
		return undefined;
	}

	private indexMachines(): void {
		this.machineByChat = new Map();
		if (!this.machines.available) {
			return;
		}
		const put = (chatId: string | undefined, machine: ICloudMachine) => {
			if (!chatId) {
				return;
			}
			const known = this.machineByChat.get(chatId);
			const better = !known || (isLiveMachine(machine.state) && !isLiveMachine(known.state)) || (isLiveMachine(machine.state) === isLiveMachine(known.state) && machine.updatedAt > known.updatedAt);
			if (better) {
				this.machineByChat.set(chatId, machine);
			}
		};
		for (const machine of this.machines.machines()) {
			put(machine.chatId, machine);
			for (const chat of machine.chats ?? []) {
				put(chat.id, machine);
			}
		}
	}

	private layoutLinks(): void {
		if (!this.linksHost.isConnected) {
			return;
		}
		const height = this.linkCount * LINK_HEIGHT;
		this.linksHost.style.height = `${height}px`;
		this.links.layout(height, this.linksHost.clientWidth || undefined);
	}

	/** What the issue is connected to, in the order work flows: tracker, chats, machine, branch, pull requests. */
	private linkRows(issue: IFleetIssue, now: number): ILinkRow[] {
		const sep = ' · ';
		const rows: ILinkRow[] = [];
		const provider = issue.ref.provider;
		const connection = this.trackers.connectionFor(issue.ref);
		rows.push({
			id: 'tracker',
			icon: () => trackerIcon(provider),
			tone: connection && connection.health !== 'ok' && connection.health !== 'unknown' ? 'bad' : undefined,
			name: VOLT_TICKET_PROVIDER_LABELS[provider],
			detail: connection?.problem ?? connection?.account?.login ?? connection?.account?.name ?? connection?.host,
			open: () => void this.opener.open(URI.parse(issue.url), { openExternal: true }),
		});
		const chats = issue.chats.slice(0, 3);
		for (const chat of chats) {
			rows.push({
				id: `chat:${chat.id}`,
				icon: () => createHomeNewChatIcon(),
				tone: chat.attention ? 'waits' : chat.status === 'running' ? 'running' : undefined,
				name: chat.title || localize('voltFleetIssues.untitled', "Untitled chat"),
				detail: [modelName(chat.model), shortTime(now - chat.updatedAt)].filter(Boolean).join(sep),
				open: () => this.actions.openChat(chat.id),
			});
		}
		const machine = this.machineOf(issue);
		if (machine) {
			const live = isLiveMachine(machine.state);
			rows.push({
				id: `machine:${machine.id}`,
				icon: () => createAwsIcon(14),
				tone: live ? 'running' : undefined,
				name: machineLabel(machine),
				detail: live ? [describeMachine(machine, now), machine.region].filter(Boolean).join(sep) : [machineStateLabel(machine.state), machine.region].filter(Boolean).join(sep),
				...(live ? { open: () => void this.machines.openMachine(machine.id) } : {}),
			});
		}
		const branch = chats.find(chat => chat.worktreeBranch)?.worktreeBranch;
		if (branch) {
			rows.push({
				id: `branch:${branch}`,
				icon: () => renderIcon(Codicon.gitBranch),
				name: branch,
				detail: machine ? localize('voltFleetIssues.onMachine', "on the machine") : localize('voltFleetIssues.onThisComputer', "on this computer"),
			});
		}
		for (const link of issue.pullRequests.slice(0, 2)) {
			const checks = link.snapshot?.checks.state;
			rows.push({
				id: `pr:${link.key}`,
				icon: () => renderIcon(link.snapshot?.state === 'merged' ? Codicon.gitMerge : Codicon.gitPullRequest),
				tone: checks === 'failure' ? 'bad' : undefined,
				name: `${prLabel(link)} ${link.snapshot?.title ?? ''}`.trim(),
				detail: checks && checks !== 'none' ? localize('voltFleetIssues.checks', "checks {0}", checks) : link.snapshot?.state ?? '',
				open: () => void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, link.url, issue.chats[0]?.id),
			});
		}
		return rows;
	}

	private paintDetail(): void {
		const issue = this.selected();
		const now = Date.now();
		const machine = issue ? this.machineOf(issue) : undefined;
		const connection = issue ? this.trackers.connectionFor(issue.ref) : undefined;
		const signature = issue ? JSON.stringify([issue.key, issue.title, issue.stateName, issue.workflow, issue.assignees, issue.labels, issue.updatedAt, issue.chats.map(chat => [chat.id, chat.status, chat.title, chat.model, chat.worktreeBranch, chat.attention]), issue.pullRequests.map(link => [link.key, link.snapshot?.state, link.snapshot?.checks.state, link.snapshot?.title]), [machine?.id, machine?.state], [connection?.health, connection?.account?.login], Math.floor(now / CLOCK_MS)]) : '';
		if (signature === this.detailShown) {
			return;
		}
		this.detailShown = signature;
		this.detailStore.clear();
		clearNode(this.detail);
		if (!issue) {
			append(this.detail, $('p.volt-fleet-issue-detail-empty')).textContent = localize('voltFleetIssues.pick', "Pick an issue to see where it stands.");
			return;
		}
		const provider = issue.ref.provider;
		const scroll = append(this.detail, $('.scroll'));
		const head = append(scroll, $('.head'));
		head.appendChild(trackerIcon(provider));
		append(head, $('span.key')).textContent = issue.label;
		append(head, $('span.spacer'));
		const external = append(head, $('button.volt-fleet-issues-icon')) as HTMLButtonElement;
		external.type = 'button';
		external.appendChild(renderIcon(Codicon.linkExternal));
		external.setAttribute('aria-label', localize('voltFleetIssues.openIn', "Open in {0}", VOLT_TICKET_PROVIDER_LABELS[provider]));
		this.detailStore.add(addDisposableListener(external, EventType.CLICK, () => void this.opener.open(URI.parse(issue.url), { openExternal: true })));

		const title = append(scroll, $('h3.title'));
		title.textContent = issue.title;
		title.tabIndex = 0;
		title.setAttribute('role', 'link');
		this.detailStore.add(addDisposableListener(title, EventType.CLICK, () => this.open(issue)));

		// Properties, Linear's way: a quiet name, then the value with its own mark.
		const props = append(scroll, $('.props'));
		const prop = (name: string): HTMLElement => {
			append(props, $('span.k')).textContent = name;
			return append(props, $('span.v'));
		};
		const status = prop(localize('voltFleetIssues.prop.status', "Status"));
		drawGlyph(append(status, $('span')), issue.workflow.stage, issue.workflow.wait);
		append(status, $('span')).textContent = stageName(issue.workflow.stage);
		if (issue.stateName && issue.stateName.toLowerCase() !== stageName(issue.workflow.stage).toLowerCase()) {
			append(status, $('span.muted')).textContent = issue.stateName;
		}
		const priority = issue.tracker?.priority;
		if (priority) {
			const value = prop(localize('voltFleetIssues.prop.priority', "Priority"));
			drawPriority(append(value, $('span')), priority.rank, priority.name);
			append(value, $('span')).textContent = priority.name;
		}
		const assignee = prop(localize('voltFleetIssues.prop.assignee', "Assignee"));
		if (issue.assignees.length) {
			drawAvatars(append(assignee, $('span.people')), issue.assignees);
			append(assignee, $('span.text')).textContent = issue.assignees.join(', ');
		} else {
			append(assignee, $('span.muted')).textContent = localize('voltFleetIssues.prop.unassigned', "Unassigned");
		}
		const labels = issue.tracker?.labelItems ?? issue.labels.map(name => ({ id: name, name, color: undefined }));
		if (labels.length) {
			const value = prop(localize('voltFleetIssues.prop.labels', "Labels"));
			value.classList.add('wrap');
			for (const label of labels.slice(0, 6)) {
				const chip = append(value, $('span.label-chip'));
				const dot = append(chip, $('span.dot'));
				if (label.color && /^#[0-9a-f]{3,8}$/i.test(label.color)) {
					dot.style.background = label.color;
				}
				append(chip, $('span')).textContent = label.name;
			}
		}
		const place = issue.projectName ?? issue.tracker?.container?.name;
		if (place) {
			append(prop(localize('voltFleetIssues.prop.project', "Project")), $('span.text')).textContent = place;
		}
		if (issue.tracker?.type) {
			append(prop(localize('voltFleetIssues.prop.type', "Type")), $('span.text')).textContent = issue.tracker.type;
		}
		if (issue.updatedAt) {
			const value = prop(localize('voltFleetIssues.prop.updated', "Updated"));
			append(value, $('span')).textContent = shortDate(issue.updatedAt);
			append(value, $('span.muted')).textContent = localize('voltFleetIssues.ago', "{0} ago", shortTime(now - issue.updatedAt));
		}

		// Progress: the six stages, with words only where the issue is now.
		const progress = append(scroll, $('.section'));
		append(progress, $('span')).textContent = localize('voltFleetIssues.progress', "Progress");
		drawPipe(append(progress, $('span.volt-fleet-pipe')), issue.workflow);
		const timeline = append(scroll, $('.timeline'));
		for (const step of issue.workflow.steps) {
			const item = append(timeline, $(`.step.${step.state}`));
			const icon = append(item, $('span.icon'));
			if (step.state === 'done') {
				icon.appendChild(renderIcon(Codicon.check));
			}
			if (step.state === 'current' && issue.workflow.wait && BAD_WAITS.has(issue.workflow.wait)) {
				item.classList.add('bad');
			}
			const copy = append(item, $('.copy'));
			append(copy, $('.name')).textContent = stageName(step.stage);
			const line = step.state === 'current' ? this.actions.stepLine(issue, step.stage, step.state, now) : undefined;
			if (line) {
				append(copy, $('.line')).textContent = line;
			}
			const when = this.stepWhen(issue, step.stage, step.state, now);
			if (when) {
				append(item, $('span.when')).textContent = when;
			}
		}

		// Connections: everything the issue is tied to, one row each.
		const rows = this.linkRows(issue, now);
		const connections = append(scroll, $('.section'));
		append(connections, $('span')).textContent = localize('voltFleetIssues.connections', "Connections");
		append(connections, $('span.count')).textContent = String(rows.length);
		scroll.appendChild(this.linksHost);
		this.linkCount = rows.length;
		this.links.splice(0, this.links.length, rows);
		this.layoutLinks();
		if (!issue.chats.length) {
			append(scroll, $('p.hint')).textContent = localize('voltFleetIssues.noAgentYet', "No agent yet. Start one and its chat, machine, branch and pull request show here.");
		}

		this.paintActions(issue);
	}

	private stepWhen(issue: IFleetIssue, stage: TicketWorkflowStage, state: 'done' | 'current' | 'todo', now: number): string | undefined {
		if (state === 'todo') {
			return undefined;
		}
		const chat = issue.chats[0];
		if ((stage === 'agent' || stage === 'test') && chat?.lastPromptAt) {
			return shortTime(now - chat.lastPromptAt);
		}
		if (stage === 'backlog' && issue.updatedAt && state === 'current') {
			return shortTime(now - issue.updatedAt);
		}
		return undefined;
	}

	/**
	 * The decision the ticket waits on fills the row; a square ticket button beside it opens the issue page.
	 * The chat's own row above opens the chat, so it gets no button here.
	 */
	private paintActions(issue: IFleetIssue): void {
		const bar = append(this.detail, $('.actions'));
		const primary = this.actions.primaryAction(issue);
		if (primary) {
			const button = this.detailStore.add(createVoltButton(bar, 'primary', { supportIcons: true }));
			if (primary.icon === Codicon.send) {
				button.label = primary.label;
				button.element.prepend(createHomeNewChatIcon());
			} else {
				button.label = `$(${primary.icon.id}) ${primary.label}`;
			}
			button.element.classList.add('lead');
			setAgentTooltip(button.element, primary.label, isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter');
			this.detailStore.add(button.onDidClick(primary.run));
		}
		const ticket = this.detailStore.add(createVoltButton(bar, 'secondary', { supportIcons: true }));
		const showDetail = localize('voltFleetIssues.showDetail', "Show Detail");
		ticket.label = showDetail;
		ticket.element.prepend(createHomeStatusIcon());
		ticket.element.classList.add('detail');
		setAgentTooltip(ticket.element, localize('voltFleetIssues.showDetailTip', "Open the issue's page"), 'Enter');
		this.detailStore.add(ticket.onDidClick(() => this.open(issue)));
	}

	//#endregion

	//#region Actions

	/** Opens the issue on its own page in the tab, as Linear does; Esc comes back. */
	private open(issue: IFleetIssue): void {
		this.select(issue.key);
		this.root.classList.add('page-open');
		this.page.show(issue.key);
		this.page.focus();
		this.layout();
	}

	private back(): void {
		const key = this.page.currentKey;
		this.page.hide();
		this.root.classList.remove('page-open');
		this.treeShown = undefined;
		this.boardShown = undefined;
		this.paint();
		this.layout();
		if (key) {
			this.selectedKey = key;
			const issue = this.issues.find(item => item.key === key);
			if (issue && !this.prefs.board) {
				const row = this.rowByKey.get(issue.key);
				if (row && this.tree.hasElement(row)) {
					this.tree.setFocus([row]);
					this.tree.setSelection([row]);
					this.tree.reveal(row);
				}
			}
		}
		this.focus();
	}

	private stepPage(delta: number): void {
		const key = this.page.currentKey;
		const at = key ? this.order.indexOf(key) : -1;
		const next = this.order[at + delta];
		if (next) {
			this.selectedKey = next;
			this.page.show(next);
			this.page.focus();
		}
	}

	private pageHost(): IFleetIssuePageHost {
		const find = (key: string) => this.issues.find(issue => issue.key === key);
		return {
			issue: key => find(key),
			position: key => ({ index: this.order.indexOf(key), total: this.order.length }),
			neighbors: key => { const at = this.order.indexOf(key); return at < 0 ? [] : [this.order[at - 1], this.order[at + 1]].filter((item): item is string => !!item); },
			step: delta => this.stepPage(delta),
			back: () => this.back(),
			backLabel: localize('voltFleetIssues.issues', "Issues"),
			showPlace: issue => {
				const place = issuePlace(issue);
				this.back();
				this.setPlace(place);
			},
		};
	}

	/** Narrows the list to one place (from the breadcrumb); undefined shows every place again. */
	private setPlace(place: { readonly id: string; readonly label: string } | undefined): void {
		this.places.clear();
		if (place) {
			this.places.set(place.id, place);
		}
		this.treeShown = undefined;
		this.boardShown = undefined;
		this.paintToolbar();
		this.paint();
		this.layout();
	}

	//#endregion

	//#region Keyboard

	private focusedIssue(): IFleetIssue | undefined {
		if (this.page.visible) {
			return this.page.currentKey ? this.issues.find(issue => issue.key === this.page.currentKey) : undefined;
		}
		if (this.prefs.board) {
			for (const column of this.columns) {
				if (column.list.getHTMLElement().contains(getActiveElement())) {
					return column.list.getFocusedElements()[0];
				}
			}
			return this.selected();
		}
		const row = this.tree.getFocus()[0];
		return row?.kind === 'issue' ? row.issue : this.selected();
	}

	/** The issues selected in the list, as it shows them. */
	private selectedIssues(): IFleetIssue[] {
		return this.tree.getSelection().flatMap(row => row?.kind === 'issue' ? [row.issue] : []);
	}

	/** What a key or command acts on: the selection when the focused issue is part of it, else the focused issue. */
	private targets(): IFleetIssue[] {
		const focused = this.focusedIssue();
		if (!focused) {
			return [];
		}
		const selected = this.page.visible || this.prefs.board ? [] : this.selectedIssues();
		return selected.some(issue => issue.key === focused.key) ? selected : [focused];
	}

	private onKeyDown(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (target?.closest('.volt-fleet-issue-composer') || (target && this.linksHost.contains(target))) {
			return;
		}
		const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || !!target?.isContentEditable;
		const mod = isMacintosh ? e.metaKey : e.ctrlKey;
		const key = e.key.toLowerCase();
		if (mod && key === 'b') {
			EventHelper.stop(e, true);
			this.setBoard(!this.prefs.board);
			return;
		}
		if (mod && key === 'f') {
			EventHelper.stop(e, true);
			this.search.focus();
			this.search.select();
			return;
		}
		if (typing) {
			return;
		}
		const issue = this.focusedIssue();
		if (mod && e.key === 'Enter') {
			EventHelper.stop(e, true);
			this.runCommand('primary');
			return;
		}
		if (mod && (e.key === 'Backspace' || e.key === 'Delete')) {
			EventHelper.stop(e, true);
			if (issue) {
				void this.actions.deleteIssue(issue);
			}
			return;
		}
		if (mod && e.shiftKey && (e.key === ',' || e.key === '<')) {
			EventHelper.stop(e, true);
			if (issue) {
				void this.clipboard.writeText(issue.url);
			}
			return;
		}
		if (mod && (e.key === '.' || e.key === '>')) {
			EventHelper.stop(e, true);
			if (issue) {
				if (e.shiftKey) {
					this.actions.copyBranch(issue);
				} else {
					void this.clipboard.writeText(issue.label);
				}
			}
			return;
		}
		if (mod || e.altKey) {
			return;
		}
		const run = (action: () => void) => {
			EventHelper.stop(e, true);
			action();
		};
		switch (e.key) {
			case 'j': return run(() => this.runCommand('next'));
			case 'k': return run(() => this.runCommand('previous'));
			case ' ': return run(() => this.runCommand('details'));
			case '/': return run(() => this.runCommand('filter'));
			case 'c': return run(() => this.runCommand('create'));
			case '?':
				return run(() => this.showShortcuts(this.toolbar.querySelector<HTMLElement>('.volt-fleet-issues-icon') ?? this.toolbar));
			case 'Escape':
				if (this.filter) {
					return run(() => {
						this.search.value = '';
					});
				}
				return;
		}
		if (!issue) {
			return;
		}
		switch (e.key) {
			case 's': return run(() => this.runCommand('status'));
			case 'p': return run(() => this.runCommand('priority'));
			case 'a': return run(() => this.runCommand('assignee'));
			case 'i': return run(() => this.runCommand('assignToMe'));
			case 'l': return run(() => this.runCommand('labels'));
		}
	}

	/** A key or a "Volt:" command: what it changes, it changes on every issue selected. */
	runCommand(command: FleetIssueCommand): void {
		const targets = this.targets();
		switch (command) {
			case 'status': void this.actions.pickStatus(targets); break;
			case 'priority': void this.actions.pickPriority(targets); break;
			case 'assignee': void this.actions.pickAssignee(targets); break;
			case 'assignToMe': this.actions.assignToMe(targets); break;
			case 'labels': void this.actions.pickLabels(targets); break;
			case 'primary': void this.actions.runPrimary(targets); break;
			case 'open': {
				const issue = this.focusedIssue();
				if (issue) {
					this.open(issue);
				}
				break;
			}
			case 'next':
			case 'previous': {
				const step = command === 'next' ? 1 : -1;
				if (this.page.visible) {
					this.stepPage(step);
				} else {
					this.move(step);
				}
				break;
			}
			case 'details': this.toggleDetails(); break;
			case 'filter':
				if (this.page.visible) {
					this.back();
				}
				this.search.focus();
				this.search.select();
				break;
			case 'create': this.openComposer(); break;
		}
	}

	private move(step: number): void {
		if (this.prefs.board) {
			const column = this.columns.find(item => item.list.getHTMLElement().contains(getActiveElement())) ?? this.columns[0];
			if (step > 0) {
				column.list.focusNext();
			} else {
				column.list.focusPrevious();
			}
			column.list.reveal(column.list.getFocus()[0] ?? 0);
			return;
		}
		this.tree.domFocus();
		if (step > 0) {
			this.tree.focusNext();
		} else {
			this.tree.focusPrevious();
		}
		const focused = this.tree.getFocus()[0];
		if (focused) {
			this.tree.reveal(focused);
			this.tree.setSelection([focused]);
		}
	}

	//#endregion

	//#region New issue

	/**
	 * Linear's create box: where it goes, a title, a description, the properties as chips, and an
	 * agent started on it in the same go (its chat opens with the issue drafted, nothing sent).
	 */
	private openComposer(): void {
		if (this.composerEl) {
			this.composerEl.querySelector<HTMLInputElement>('.title-input')?.focus();
			return;
		}
		this.composerStore.clear();
		const store = this.composerStore;
		const overlay = append(this.root, $('.volt-fleet-issue-composer-overlay'));
		const box = append(overlay, $('.volt-fleet-issue-composer'));
		box.setAttribute('role', 'dialog');
		box.setAttribute('aria-label', localize('voltFleetIssues.newAria', "New issue"));
		this.composerEl = overlay;
		const close = () => {
			this.composerStore.clear();
			overlay.remove();
			this.composerEl = undefined;
			this.focus();
		};
		store.add(toDisposable(() => overlay.remove()));

		const head = append(box, $('.head'));
		const whereHost = append(head, $('.where'));
		append(head, $('span.sep')).appendChild(renderIcon(Codicon.chevronRight));
		append(head, $('span.crumb')).textContent = localize('voltFleetIssues.newTitle', "New issue");
		append(head, $('span.spacer'));
		const closeButton = append(head, $('button.volt-fleet-issues-icon')) as HTMLButtonElement;
		closeButton.type = 'button';
		closeButton.appendChild(renderIcon(Codicon.close));
		closeButton.setAttribute('aria-label', localize('voltFleetIssues.close2', "Close"));
		setAgentTooltip(closeButton, localize('voltFleetIssues.close2', "Close"), 'Esc');
		store.add(addDisposableListener(closeButton, EventType.CLICK, close));

		const title = append(box, $('input.title-input')) as HTMLInputElement;
		title.type = 'text';
		title.placeholder = localize('voltFleetIssues.titlePlaceholder', "Issue title");
		title.setAttribute('aria-label', localize('voltFleetIssues.titleAria', "Issue title"));
		const description = append(box, $('textarea.description')) as HTMLTextAreaElement;
		description.placeholder = localize('voltFleetIssues.descriptionPlaceholder2', "Add description\u2026");
		description.setAttribute('aria-label', localize('voltFleetIssues.descriptionAria', "Description"));
		description.rows = 3;
		store.add(addDisposableListener(description, EventType.INPUT, () => {
			description.style.height = 'auto';
			description.style.height = `${Math.min(320, Math.max(64, description.scrollHeight))}px`;
		}));
		const chips = append(box, $('.chips'));

		const foot = append(box, $('.foot'));
		const toggle = (label: string, tip: string, on: boolean, icon?: ThemeIcon) => {
			const button = append(foot, $('button.volt-fleet-switch')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('role', 'switch');
			append(button, $('span.track')).appendChild($('span.knob'));
			if (icon) {
				button.appendChild(renderIcon(icon));
			}
			append(button, $('span.label')).textContent = label;
			setAgentTooltip(button, tip);
			const state = { on };
			const sync = () => {
				button.classList.toggle('on', state.on);
				button.setAttribute('aria-checked', String(state.on));
			};
			sync();
			store.add(addDisposableListener(button, EventType.CLICK, () => {
				state.on = !state.on;
				sync();
			}));
			return state;
		};
		const startAgent = toggle(localize('voltFleetIssues.startToggle', "Start agent"), localize('voltFleetIssues.startToggleTip', "Open a chat with the new issue drafted in its composer"), this.storage.getBoolean('volt.fleet.issues.startOnCreate', StorageScope.PROFILE, true));
		const more = toggle(localize('voltFleetIssues.createMore', "Create more"), localize('voltFleetIssues.createMoreTip', "Keep this open for the next issue"), false);
		const problem = append(foot, $('span.problem'));
		problem.setAttribute('role', 'alert');
		append(foot, $('span.spacer'));
		const createButton = store.add(createVoltButton(foot, 'primary'));
		createButton.label = localize('voltFleetIssues.create2', "Create issue");
		createButton.element.classList.add('create');
		append(createButton.element, $('span.kbd')).textContent = isMacintosh ? '\u2318\u21b5' : 'Ctrl+\u21b5';

		// Where it goes: every team, project, repository or board shown from each tracker.
		interface IWhere { readonly connectionId: string; readonly containerId: string; readonly provider: VoltTicketProvider; readonly name: string }
		const places = new Map<string, IWhere>();
		const placeId = (where: IWhere) => `${where.connectionId}|${where.containerId}`;
		const addPlace = (connectionId: string, provider: VoltTicketProvider, container: { readonly id: string; readonly name: string; readonly key?: string }) => {
			const where = { connectionId, containerId: container.id, provider, name: container.key && container.key !== container.name && !container.key.includes('/') ? `${container.name} \u00b7 ${container.key}` : container.name };
			places.set(placeId(where), where);
		};
		for (const connection of this.trackers.connections) {
			if (VOLT_TRACKER_CAPABILITIES[connection.provider].supportsCreate) {
				for (const container of this.trackers.pinned(connection.id)) {
					addPlace(connection.id, connection.provider, container);
				}
			}
		}
		let chosen = this.storage.get(LAST_CONTAINER_KEY, StorageScope.PROFILE);

		// What the chips set, read from the chosen place's statuses, priorities, people and labels.
		interface IDraft { statusId?: string; priorityId?: string; assigneeIds?: string[]; labelIds?: string[] }
		let draft: IDraft = {};
		const chipStore = store.add(new DisposableStore());
		const paintChips = () => {
			chipStore.clear();
			clearNode(chips);
			const where = chosen ? places.get(chosen) : undefined;
			if (!where) {
				return;
			}
			const capabilities = VOLT_TRACKER_CAPABILITIES[where.provider];
			const meta = this.trackers.knownContainerMeta(where.connectionId, where.containerId);
			const chip = (icon: () => HTMLElement, text: string, set: boolean, tip: string, open: (anchor: HTMLElement) => void) => {
				const button = append(chips, $('button.volt-fleet-chip')) as HTMLButtonElement;
				button.type = 'button';
				button.classList.toggle('set', set);
				button.disabled = !meta;
				button.appendChild(icon());
				append(button, $('span')).textContent = text;
				setAgentTooltip(button, tip);
				chipStore.add(addDisposableListener(button, EventType.CLICK, () => open(button)));
			};
			type MenuPick = { readonly run: () => void };
			const menu = (anchor: HTMLElement, label: string, items: IVoltMenuItem<MenuPick>[], searchable: boolean, keepOpen = false) => showVoltMenu<MenuPick>(this.contextViewService, {
				anchor, width: 240, ariaLabel: label, sections: [{ id: 'all', items }],
				...(searchable ? { search: { placeholder: label } } : {}),
				onPick: picked => {
					picked.data?.run();
					if (!keepOpen) {
						paintChips();
					}
				},
			});
			if (capabilities.supportsStatusUpdates) {
				const status = meta?.statuses.find(item => item.id === draft.statusId);
				chip(() => { const g = $('span'); drawGlyph(g, status?.category === 'started' ? 'agent' : status?.category === 'done' ? 'done' : 'backlog'); return g; },
					status?.name ?? localize('voltFleetIssues.chip.status', "Status"), !!status, localize('voltFleetIssues.status', "Change Status"),
					anchor => menu(anchor, localize('voltFleetIssues.chip.status', "Status"), (meta?.statuses ?? []).map(item => ({ id: item.id, label: item.name, icon: () => statusMenuIcon(item.category, item.name), checked: item.id === draft.statusId, data: { run: () => { draft.statusId = item.id; } } })), false));
			}
			if (capabilities.supportsPriorities && meta?.priorities.length) {
				const priority = meta.priorities.find(item => item.id === draft.priorityId);
				chip(() => { const g = $('span'); drawPriority(g, priority?.rank, priority?.name); return g; },
					priority?.name ?? localize('voltFleetIssues.chip.priority', "Priority"), !!priority, localize('voltFleetIssues.priority', "Change Priority"),
					anchor => menu(anchor, localize('voltFleetIssues.chip.priority', "Priority"), [
						{ id: 'none', label: localize('voltFleetIssues.noPriority', "No priority"), checked: !draft.priorityId, data: { run: () => { draft.priorityId = undefined; } } },
						...meta.priorities.map(item => ({ id: item.id, label: item.name, checked: item.id === draft.priorityId, data: { run: () => { draft.priorityId = item.id; } } })),
					], false));
			}
			if (capabilities.supportsAssignees) {
				const me = this.trackers.connection(where.connectionId)?.account;
				const assignee = meta?.members.find(item => item.id === draft.assigneeIds?.[0]);
				chip(() => { if (assignee) { const face = $('span.volt-fleet-avatar'); face.textContent = initials(assignee.name); face.style.setProperty('--volt-avatar-hue', String(avatarHue(assignee.name))); return face; } return renderIcon(Codicon.account); },
					assignee?.name ?? localize('voltFleetIssues.chip.assignee', "Assignee"), !!assignee, localize('voltFleetIssues.assignee', "Assign"),
					anchor => menu(anchor, localize('voltFleetIssues.chip.assignee', "Assignee"), [
						{ id: 'none', label: localize('voltFleetIssues.unassigned', "No assignee"), icon: Codicon.circleSlash, checked: !draft.assigneeIds?.length, data: { run: () => { draft.assigneeIds = undefined; } } },
						...(meta?.members ?? []).map(item => ({ id: item.id, label: item.name, ...(item.id === me?.id ? { description: localize('voltFleetIssues.you', "you") } : item.login ? { description: item.login } : {}), checked: item.id === draft.assigneeIds?.[0], data: { run: () => { draft.assigneeIds = [item.id]; } } })),
					], (meta?.members.length ?? 0) > 6));
			}
			if (capabilities.supportsLabels && meta?.labels.length) {
				const chosenLabels = meta.labels.filter(item => draft.labelIds?.includes(item.id));
				chip(() => renderIcon(Codicon.tag),
					chosenLabels.length ? chosenLabels.map(item => item.name).slice(0, 2).join(', ') + (chosenLabels.length > 2 ? ` +${chosenLabels.length - 2}` : '') : localize('voltFleetIssues.chip.labels', "Labels"),
					chosenLabels.length > 0, localize('voltFleetIssues.labels', "Labels"),
					anchor => {
						const items = () => meta.labels.map(item => ({
							id: item.id, label: item.name, icon: () => labelDot(item.color), checked: !!draft.labelIds?.includes(item.id), keepOpen: true, data: {
								run: () => {
									const next = new Set(draft.labelIds ?? []);
									if (next.has(item.id)) { next.delete(item.id); } else { next.add(item.id); }
									draft.labelIds = [...next];
									handle.refresh();
								}
							}
						}));
						const handle = showVoltMenu<MenuPick>(this.contextViewService, {
							anchor, width: 240, ariaLabel: localize('voltFleetIssues.chip.labels', "Labels"),
							search: { placeholder: localize('voltFleetIssues.chip.labels', "Labels") },
							sections: () => [{ id: 'all', items: items() }],
							onPick: picked => picked.data?.run(),
							onHide: () => paintChips(),
						});
					});
			}
		};

		const whereStore = store.add(new DisposableStore());
		const choose = (id: string) => {
			chosen = id;
			draft = {};
			const where = places.get(id);
			paintChips();
			if (where && !this.trackers.knownContainerMeta(where.connectionId, where.containerId)) {
				void this.trackers.containerMeta(where.connectionId, where.containerId).then(() => this.composerEl && chosen === id && paintChips(), () => undefined);
			}
		};
		const paintWhere = () => {
			whereStore.clear();
			clearNode(whereHost);
			const options = [...places.values()].map(where => ({ id: placeId(where), label: where.name, description: VOLT_TICKET_PROVIDER_LABELS[where.provider], icon: () => trackerIcon(where.provider) }));
			if (!options.length) {
				append(whereHost, $('span.none')).textContent = this.trackers.connections.length ? localize('voltFleetIssues.loadingPlaces', "Reading your teams and projects\u2026") : localize('voltFleetIssues.noPlaces', "Connect a tracker first");
				return;
			}
			if (!chosen || !places.has(chosen)) {
				chosen = options[0].id;
			}
			createVoltDropdown(whereHost, this.contextViewService, {
				options,
				value: chosen,
				searchFrom: 8,
				ariaLabel: localize('voltFleetIssues.whereAria', "Create in"),
				onChange: value => choose(value),
			}, whereStore);
			choose(chosen);
		};
		paintWhere();
		for (const connection of this.trackers.connections) {
			if (!VOLT_TRACKER_CAPABILITIES[connection.provider].supportsCreate || this.trackers.pinned(connection.id).length) {
				continue;
			}
			void this.trackers.containers(connection.id).then(containers => {
				if (!this.composerEl) {
					return;
				}
				for (const container of containers.filter(item => !item.archived).slice(0, 40)) {
					addPlace(connection.id, connection.provider, container);
				}
				paintWhere();
			}, () => undefined);
		}

		const submit = async () => {
			const text = title.value.trim();
			const where = chosen ? places.get(chosen) : undefined;
			if (!text) {
				title.focus();
				box.classList.add('shake');
				setTimeout(() => box.classList.remove('shake'), 300);
				return;
			}
			if (!where) {
				problem.textContent = localize('voltFleetIssues.pickWhere', "Pick where it goes");
				return;
			}
			createButton.enabled = false;
			problem.textContent = '';
			this.storage.store(LAST_CONTAINER_KEY, placeId(where), StorageScope.PROFILE, StorageTarget.USER);
			this.storage.store('volt.fleet.issues.startOnCreate', startAgent.on, StorageScope.PROFILE, StorageTarget.USER);
			try {
				const created = await this.trackers.createIssue(where.connectionId, where.containerId, {
					title: text,
					...(description.value.trim() ? { description: description.value.trim() } : {}),
					...(draft.statusId ? { statusId: draft.statusId } : {}),
					...(draft.priorityId ? { priorityId: draft.priorityId } : {}),
					...(draft.assigneeIds?.length ? { assigneeIds: draft.assigneeIds } : {}),
					...(draft.labelIds?.length ? { labelIds: draft.labelIds } : {}),
				}, 'user');
				this.selectedKey = ticketKey(created.ref);
				this.refresh();
				if (startAgent.on) {
					void this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, { ref: created.ref, draft: true });
				}
				if (more.on) {
					createButton.enabled = true;
					title.value = '';
					description.value = '';
					problem.textContent = localize('voltFleetIssues.created', "Created {0} {1}", created.label, created.title);
					problem.classList.add('ok');
					title.focus();
				} else {
					close();
					if (!startAgent.on) {
						this.notifications.info(localize('voltFleetIssues.created', "Created {0} {1}", created.label, created.title));
					}
				}
			} catch (err) {
				createButton.enabled = true;
				problem.classList.remove('ok');
				problem.textContent = voltTicketErrorMessage(err);
			}
		};
		store.add(createButton.onDidClick(() => void submit()));
		store.add(addDisposableListener(overlay, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				close();
			} else if (e.key === 'Enter' && (isMacintosh ? e.metaKey : e.ctrlKey)) {
				EventHelper.stop(e, true);
				void submit();
			} else if (e.key === 'Enter' && e.target === title) {
				// Enter in the title moves on to the description, as in Linear.
				EventHelper.stop(e, true);
				description.focus();
			}
		}));
		store.add(addDisposableListener(overlay, EventType.MOUSE_DOWN, e => {
			if (e.target === overlay) {
				close();
			}
		}));
		title.focus();
	}

	//#endregion

	//#region Prefs

	private readPrefs(): IPrefs {
		try {
			const raw = JSON.parse(this.storage.get(PREFS_KEY, StorageScope.PROFILE, '{}'));
			return raw && typeof raw === 'object' ? raw as IPrefs : {};
		} catch {
			return {};
		}
	}

	private savePrefs(change: Partial<IPrefs>): void {
		this.prefs = { ...this.prefs, ...change };
		this.storage.store(PREFS_KEY, JSON.stringify(this.prefs), StorageScope.PROFILE, StorageTarget.USER);
	}

	//#endregion
}

