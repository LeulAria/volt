/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentFleetIssues.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getActiveElement, getWindow, isHTMLElement, isMouseEvent } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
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
import { IVoltTicketSummary, ticketKey, ticketLabel, VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { CONNECT_TRACKER_COMMAND_ID } from './agentTrackers.contribution.js';
import { IVoltTrackerIssue, IVoltTrackerIssueQuery, IVoltTrackerStatus, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { ICloudMachine } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { describeMachine, isLiveMachine, machineLabel, machineStateLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IIssueOption, issueDropAction, startOfDay } from '../../common/agentIssueChanges.js';
import { groupRowsByAssignee, groupRowsByStatus, IssueChatIndex } from '../../common/agentIssueRows.js';
import { TICKET_WAIT_RANK, TICKET_WORKFLOW_GROUPS, TICKET_WORKFLOW_STAGES, TicketWorkflowGroup, TicketWorkflowStage } from '../../common/agentTickets.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IVoltMenuHandle, IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { FleetIssueCommand, FleetIssuesVisibleContext, setShownFleetIssues } from './agentFleetIssueCommands.js';
import { IFleetIssueCrumbHost } from './agentFleetIssueCrumbs.js';
import { AgentFleetIssuePage, IFleetIssuePageHost } from './agentFleetIssuePage.js';
import { AgentFleetIssueActions, drawAvatars, drawGlyph, drawPriority, fleetIssueFor, IFleetIssue, issueMeta, issueNow, issuePlace, rowDate, shortTime, stageName } from './agentFleetIssueModel.js';
import { appendIssueActions, appendIssueProgress, appendIssueProperties, drawLabels, FleetIssueBody, FleetIssueWork, issueLabels } from './agentFleetIssueParts.js';
import { appendFleetSection, createFleetBar, createFleetIconButton, createFleetStatStrip, createFleetViewTabs } from '../fleet/fleetKit.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { createHomeSearchIcon } from '../home/agentHomeIcons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { TicketLogKind } from '../../common/agentTicketContext.js';
import { SidePanelTab } from './agentFleetIssueSidePanel.js';
import { IAgentTicketLogService } from './agentTicketLog.js';
import { FLEET_DONE_WINDOW_MS, FLEET_ISSUE_CHIPS, fleetGroupSummary, FleetIssueChip, fleetIssueStats, isBugLabel, isFleetIssueListed, matchesFleetIssueChip } from '../../common/agentFleetIssueStats.js';
import { AgentFleetIssueComposer, IFleetIssueCreated } from './agentFleetIssueComposer.js';
import { FleetIssueChildren } from './agentFleetIssueChildren.js';
import { buildFleetFacets, fleetSearchText, IFleetFacet, matchesFleetFacets, matchesFleetTerm, parseFleetSearch } from './agentFleetIssueFacets.js';
import { AgentFleetIssueTable } from './agentFleetIssueTable.js';
import { IAgentTicketPageTarget } from './agentTicketPageInput.js';
import { IAgentIssueLocalPriorityService } from './agentIssueLocalPriority.js';
import { personAvatar } from './agentIssuePeople.js';
import { IAgentTicketService } from './agentTicketService.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { createHomeFolderIcon, createHomeNewChatIcon, createHomeNewIssueIcon } from '../home/agentHomeIcons.js';
import { IAgentTrackerService, ITrackerIssueList, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';

/**
 * Fleet's Issues tab: every ticket Volt can see (assigned to the user in each connected tracker,
 * the open issues of the projects' repositories, and whatever a chat is linked to), grouped by
 * where it stands in Volt's workflow (needs you, agent working, in review, backlog, done), one dense
 * row each. Counts and quick filters sit above the list. The ticket picked shows on the right with
 * its six steps and the one decision it waits on (start, approve, fix, merge). A board puts the
 * stages in columns.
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
const CLOCK_MS = 30_000;
const DEFAULT_FOLDED: readonly string[] = ['done'];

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

type IssueView = 'table' | 'list' | 'board';

interface IPrefs {
	/** The view shown; before the table came, only `board` was kept (true for the board, else the list). */
	readonly view?: IssueView;
	readonly board?: boolean;
	/** The table shows the details once a row is clicked, and hides them with Space or the close button. */
	readonly tableDetails?: boolean;
	readonly details?: boolean;
	/** The board shows the details only when asked (Space): its columns want the width. */
	readonly boardDetails?: boolean;
	/** The tracker shown when only one is, else 'all'. `trackers` holds the whole choice. */
	readonly scope?: string;
	readonly trackers?: readonly string[];
	/** The list's groups: where the work stands in Volt, or the tracker's status or assignee. */
	readonly groupBy?: IssueGroupBy;
	/** The folded groups: Volt's own by name, the others by their row id. */
	readonly folded?: readonly string[];
}

type IssueGroupBy = 'workflow' | 'status' | 'assignee';

/** A facet's id (agentFleetIssueFacets.ts): `labels`, `creator`, `grouping:milestone`, `agent`… */
type FilterKind = string;

/** The values picked per facet; `trackers` is also kept in the prefs. */
type FleetFilters = Readonly<Record<FilterKind, readonly string[]>>;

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
	/** A row stays while its group or issue changes under it, so a live chat does not rebuild the list. */
	| { readonly kind: 'group'; readonly id: string; group: IShownGroup }
	| { readonly kind: 'issue'; readonly id: string; issue: IFleetIssue };

//#region Words

/** The glyph's look for a group header. */
const GROUP_STAGE: Record<TicketWorkflowGroup, TicketWorkflowStage> = { needsYou: 'review', working: 'agent', inPr: 'pr', backlog: 'backlog', done: 'done' };

function groupName(group: TicketWorkflowGroup): string {
	switch (group) {
		case 'needsYou': return localize('voltFleetIssues.group.needsYou', "Needs you");
		case 'working': return localize('voltFleetIssues.group.working', "Agent working");
		case 'inPr': return localize('voltFleetIssues.group.inPr', "In review");
		case 'backlog': return localize('voltFleetIssues.group.backlog', "Backlog");
		case 'done': return localize('voltFleetIssues.group.done', "Done this week");
	}
}

/** What goes on in a group, on the right of its header; nothing when its name already says it. */
function groupSummary({ issues, drop }: IShownGroup): string {
	const { total, working, needsYou, inReview, idle } = fleetGroupSummary(issues);
	const group = 'workflow' in drop ? drop.workflow : undefined;
	const parts = [
		needsYou && group !== 'needsYou' ? localize('voltFleetIssues.sum.needsYou', "{0} waiting on you", needsYou) : undefined,
		!working ? undefined : working === 1 ? localize('voltFleetIssues.sum.oneWorking', "1 agent working") : localize('voltFleetIssues.sum.working', "{0} agents working", working),
		inReview ? localize('voltFleetIssues.sum.review', "{0} waiting on review", inReview) : undefined,
	].filter((part): part is string => !!part);
	if (!parts.length && idle && idle === total) {
		return localize('voltFleetIssues.sum.idle', "{0} open · none with an agent", idle);
	}
	return parts.join(' · ');
}

function chipName(chip: FleetIssueChip): string {
	switch (chip) {
		case 'mine': return localize('voltFleetIssues.chip.mine', "Mine");
		case 'needsYou': return localize('voltFleetIssues.chip.needsYou', "Needs you");
		case 'working': return localize('voltFleetIssues.chip.working', "Agent working");
		case 'noAgent': return localize('voltFleetIssues.chip.noAgent', "No agent yet");
		case 'hasPr': return localize('voltFleetIssues.chip.hasPr', "Has a pull request");
		case 'bugs': return localize('voltFleetIssues.chip.bugs', "Bugs");
	}
}

/** The chip's glyph, as on the Agents tab's chips. */
function chipIcon(chip: FleetIssueChip): ThemeIcon {
	switch (chip) {
		case 'mine': return Codicon.account;
		case 'needsYou': return Codicon.bell;
		case 'working': return Codicon.pulse;
		case 'noAgent': return Codicon.circleSlash;
		case 'hasPr': return Codicon.gitPullRequest;
		case 'bugs': return Codicon.bug;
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
	readonly summary: HTMLElement;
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
			summary: append(row, $('span.summary')),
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
		t.summary.textContent = groupSummary(row.group);
	}

	disposeTemplate(): void { }
}

interface IRowActions {
	now(): number;
	start(issue: IFleetIssue): void;
	/** The status offered now that the issue's chats have finished, if any. */
	offered(issue: IFleetIssue): IVoltTrackerStatus | undefined;
	move(issue: IFleetIssue, status: IVoltTrackerStatus): void;
}

interface IIssueTemplate {
	readonly row: HTMLElement;
	readonly glyph: HTMLElement;
	readonly priority: HTMLElement;
	readonly key: HTMLElement;
	readonly title: HTMLElement;
	readonly labels: HTMLElement;
	readonly now: HTMLElement;
	readonly start: HTMLElement;
	readonly move: HTMLElement;
	readonly moveLabel: HTMLElement;
	readonly place: HTMLElement;
	readonly people: HTMLElement;
	readonly when: HTMLElement;
	readonly store: DisposableStore;
	current: IFleetIssue | undefined;
}

/** One ticket on one line: status, priority, key, title and labels, then what is happening, the place, people and date. */
class IssueRenderer implements ITreeRenderer<Row, void, IIssueTemplate> {
	static readonly ID = 'voltFleetIssueRow';
	readonly templateId = IssueRenderer.ID;

	constructor(private readonly actions: IRowActions) { }

	renderTemplate(container: HTMLElement): IIssueTemplate {
		const row = append(container, $('.volt-fleet-issue-row'));
		const glyph = append(row, $('span'));
		// Its own cell: the priority drawer sets the class of what it draws in.
		const priority = append(append(row, $('span.priority-cell')), $('span'));
		const key = append(row, $('span.key'));
		const title = append(row, $('span.title'));
		const labels = append(row, $('span.labels'));
		const now = append(row, $('span.now'));
		const start = append(row, $('span.start'));
		const move = append(row, $('span.start.move'));
		move.setAttribute('role', 'button');
		move.appendChild(renderIcon(Codicon.arrowRight));
		const moveLabel = append(move, $('span.label'));
		const template: IIssueTemplate = {
			row, priority, key, glyph, title, labels, now, start, move, moveLabel,
			place: append(row, $('span.place')),
			people: append(row, $('span.people')),
			when: append(row, $('span.when')),
			store: new DisposableStore(),
			current: undefined,
		};
		start.setAttribute('role', 'button');
		start.append(createHomeNewChatIcon(), document.createTextNode(localize('voltFleetIssues.startAgent', "Start agent")));
		setAgentTooltip(start, localize('voltFleetIssues.startTip', "Open a chat with this issue drafted in its composer"), isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter');
		for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
			for (const button of [start, move]) {
				template.store.add(addDisposableListener(button, type, e => e.stopPropagation()));
			}
		}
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
		// No priority leaves the cell empty, not "no priority" dashes.
		drawPriority(t.priority, issue.priority?.rank, issue.priority?.name);
		t.priority.classList.toggle('absent', issue.priority?.rank === undefined);
		t.key.textContent = issue.label;
		drawGlyph(t.glyph, issue.workflow.stage, issue.workflow.wait);
		t.glyph.title = stageName(issue.workflow.stage);
		t.title.textContent = issue.title;
		t.title.title = issue.title;
		drawLabels(t.labels, issue, 2);
		// Only what is happening: a row where nothing is stays quiet.
		const now = this.actions.now();
		const state = issueNow(issue, now);
		const meta = issueMeta(issue, now);
		t.now.className = `now ${state?.tone ?? ''}`;
		t.now.textContent = state?.text ?? '';
		t.now.title = state ? meta : '';
		const backlog = issue.workflow.stage === 'backlog';
		t.start.hidden = !backlog;
		const offered = this.actions.offered(issue);
		t.move.hidden = !offered || backlog;
		if (offered) {
			t.moveLabel.textContent = localize('voltFleetIssues.moveTo', "Move to {0}", offered.name);
			setAgentTooltip(t.move, localize('voltFleetIssues.moveTip', "The work on {0} finished ({1}). Move it to {2} in its tracker", issue.label, meta, offered.name));
		}
		// Either button takes the place of the words while the pointer or the keyboard is on the row.
		t.row.classList.toggle('acts', backlog || !!offered);
		const place = issuePlace(issue)?.label ?? '';
		t.place.textContent = place;
		t.place.title = place;
		drawAvatars(t.people, issue.assignees, issue);
		t.when.textContent = rowDate(issue.updatedAt, now);
	}

	disposeTemplate(t: IIssueTemplate): void {
		t.store.dispose();
	}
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
	readonly title: HTMLElement;
	readonly key: HTMLElement;
	readonly labels: HTMLElement;
	readonly now: HTMLElement;
	readonly people: HTMLElement;
	readonly when: HTMLElement;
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
		const title = append(card, $('.title'));
		const key = append(card, $('.key'));
		const foot = append(card, $('.foot'));
		const template: ICardTemplate = {
			card, title, key,
			labels: append(foot, $('span.labels')),
			now: append(foot, $('span.now')),
			people: append(foot, $('span.people')),
			when: append(foot, $('span.when')),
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
		t.title.textContent = issue.title;
		t.title.title = issue.title;
		t.key.textContent = [issue.label, issuePlace(issue)?.label].filter(Boolean).join(' · ');
		t.card.classList.toggle('done', issue.workflow.stage === 'done');
		t.card.classList.toggle('dragging', this.drag.key === issue.key);
		const now = this.actions.now();
		// The agent's state takes the room of the second label.
		const state = issueNow(issue, now);
		drawLabels(t.labels, issue, state ? 1 : 2);
		t.now.className = `now ${state?.tone ?? ''}`;
		t.now.textContent = state?.text ?? '';
		t.now.title = state ? issueMeta(issue, now) : '';
		drawAvatars(t.people, issue.assignees, issue);
		t.when.textContent = rowDate(issue.updatedAt, now);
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

/** The icon of each kind an agent records, as the work panel's Context tab shows it. */
const WORK_KIND_ICONS: Readonly<Record<TicketLogKind, ThemeIcon>> = {
	decision: Codicon.law,
	step: Codicon.debugStepOver,
	finding: Codicon.eye,
	blocker: Codicon.warning,
	handoff: Codicon.arrowSwap,
};

export class AgentFleetIssues extends Disposable implements IFleetIssueCrumbHost {

	private readonly _onDidChangeCounts = this._register(new Emitter<void>());
	readonly onDidChangeCounts = this._onDidChangeCounts.event;

	private readonly _onDidChangePlace = this._register(new Emitter<void>());
	/** An issue was opened, left or changed, or its work panel moved: the breadcrumbs follow. */
	readonly onDidChangePlace = this._onDidChangePlace.event;

	private readonly root: HTMLElement;
	private readonly toolbarStore = this._register(new DisposableStore());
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
	/** Made once and moved into each repaint of the details. */
	private readonly detailBody: FleetIssueBody;
	private readonly detailWork: FleetIssueWork;
	private readonly detailChildren: FleetIssueChildren;
	private detailKey: string | undefined;
	/** The step of the details' stepper the user asked about, until another issue is picked. */
	private pickedStep: TicketWorkflowStage | undefined;
	/** Chat id to the machine it runs on, rebuilt each paint. */
	private machineByChat = new Map<string, ICloudMachine>();
	private detailWidth = DETAIL_DEFAULT_WIDTH;
	private readonly page: AgentFleetIssuePage;
	private readonly actions: AgentFleetIssueActions;
	/** The keys in the order the list or board shows them: the issue page's "3 / 7" and J/K. */
	private order: string[] = [];
	/** The rows the tree holds, by key: the tree finds elements by these very objects. */
	private readonly rowByKey = new Map<string, Row>();
	private readonly emptyStore = this._register(new DisposableStore());
	private emptyShown: string | undefined;
	private readonly detailStore = this._register(new DisposableStore());
	private readonly composer = this._register(new MutableDisposable<AgentFleetIssueComposer>());
	private readonly toast = this._register(new MutableDisposable<DisposableStore>());
	private readonly tree: WorkbenchObjectTree<Row>;
	private readonly table: AgentFleetIssueTable;
	private tableShown: string | undefined;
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
	/** The Fleet page's search, which every tab shares (attached by the page). */
	/** The tab's own search, in its filter row (on the Tracker tab it stands in for the Fleet page's). */
	private search!: InputBox;
	private readonly _onDidChangeQuery = this._register(new Emitter<string>());
	/** What the filter row's search holds, for the Fleet page's other tabs and their counts. */
	readonly onDidChangeQuery = this._onDidChangeQuery.event;
	private keysButton!: HTMLElement;
	private scopeButton: HTMLButtonElement | undefined;
	private platformButton: HTMLButtonElement | undefined;
	private readonly filterMenu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private readonly groupMenu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private readonly stats: ReturnType<typeof createFleetStatStrip>;
	/** Search, the Filter menu, and a chip per filter in force (Linear's filter row). */
	private readonly filterBar: { readonly chips: HTMLElement; readonly clear: HTMLButtonElement; readonly count: HTMLElement; readonly filterButton: HTMLElement };
	private readonly chipStore = this._register(new DisposableStore());
	private readonly valuesMenu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private pillsShown: string | undefined;
	private chipIds = new Set<string>();
	/** Each chip's button and remove button, to refill in place when only its values change. */
	private readonly chipEls = new Map<string, { readonly main: HTMLElement; readonly remove: HTMLButtonElement }>();
	private prefs: IPrefs;
	private filter = '';
	private filters: FleetFilters = {};
	/** The facets of the issues as last painted; any change to the issues or the picks drops it. */
	private facetsCache: readonly IFleetFacet[] | undefined;
	private readonly chips = new Set<FleetIssueChip>();
	/** The names of the places picked, for when none of the issues is there any more. */
	private readonly placeNames = new Map<string, string>();
	private visible = false;
	/** Everything read, with the done issues of the week before: what the stats count. */
	private all: IFleetIssue[] = [];
	/** What the list and the board show before any filter. */
	private issues: IFleetIssue[] = [];
	/** The trackers' issues as last read while the tab showed. */
	private lastListed: readonly IVoltTrackerIssue[] = [];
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
	/** The issue last opened by its reference ({@link openRef}). */
	private asked: { readonly summary: IVoltTicketSummary; readonly root?: URI; readonly projectName?: string } | undefined;
	/** Moves on with every issue opened, so a slow read never replaces a later one. */
	private askedSeq = 0;
	private selectedKey: string | undefined;
	private detailShown: string | undefined;
	private treeShown: string | undefined;
	private boardShown: string | undefined;
	private height = 0;

	/** Tickets not done. While another tab shows, the count from when this one last did. */
	get openCount(): number {
		return this.hiddenCounts?.open ?? this.issues.filter(issue => issue.workflow.group !== 'done').length;
	}

	/** Tickets waiting on the user. */
	get needsYouCount(): number {
		return this.hiddenCounts?.needsYou ?? this.issues.filter(issue => issue.workflow.group === 'needsYou').length;
	}

	get openedIssue(): IFleetIssue | undefined {
		return this.page.visible ? this.focusedIssue() : undefined;
	}

	get orderedIssues(): readonly IFleetIssue[] {
		const byKey = new Map(this.issues.map(issue => [issue.key, issue]));
		return this.order.map(key => byKey.get(key)).filter((issue): issue is IFleetIssue => !!issue);
	}

	get openedPanelTab(): SidePanelTab | undefined {
		return this.page.visible ? this.page.panelTab : undefined;
	}

	showPanelTab(tab: SidePanelTab): void {
		this.page.revealPanel(tab);
	}

	startAgent(issue: IFleetIssue): void {
		void this.actions.start(issue);
	}

	/** Leaves the open issue's page for the list it came from. */
	showList(): void {
		// An issue still being read for its page no longer opens over the list.
		this.askedSeq++;
		if (this.page.visible) {
			this.back();
		}
	}

	/**
	 * The counts kept while the tab is hidden: it stops reading its trackers then, and a repaint
	 * without their lists would count only the projects' tickets (the tab's chip would go blank).
	 */
	private hiddenCounts: { readonly open: number; readonly needsYou: number } | undefined;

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
		@IAgentIssueLocalPriorityService private readonly localPriorities: IAgentIssueLocalPriorityService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentTicketLogService private readonly ticketLog: IAgentTicketLogService,
	) {
		super();
		this.visibleContext = FleetIssuesVisibleContext.bindTo(contextKeyService);
		this._register(toDisposable(() => this.visibleContext.reset()));
		this.prefs = this.readPrefs();
		this.root = append(parent, $('.volt-fleet-issues'));
		this.root.tabIndex = -1;
		this.toolbar = append(this.root, $('.volt-fleet-issues-toolbar'));
		const strips = append(this.root, $('.volt-fleet-issues-strips'));
		this.stats = createFleetStatStrip(strips, this._store, {
			cells: [
				{ id: 'open', label: localize('voltFleetIssues.stat.open', "Open") },
				{ id: 'needsYou', label: localize('voltFleetIssues.stat.needsYou', "Needs you") },
				{ id: 'working', label: localize('voltFleetIssues.stat.working', "Agents working") },
				{ id: 'inReview', label: localize('voltFleetIssues.stat.inReview', "In review") },
				{ id: 'done', label: localize('voltFleetIssues.stat.done', "Done, last 7 days") },
			],
			ariaLabel: localize('voltFleetIssues.stats', "Issues at a glance"),
			onClick: id => this.onStat(id),
		});
		this.filterBar = this.createFilterBar(strips);
		this.body = append(this.root, $('.volt-fleet-issues-body'));
		this.main = append(this.body, $('.volt-fleet-issues-main'));
		append(this.main, $('p.volt-fleet-board-hint')).textContent = localize('voltFleetIssues.boardHint', "Drop a card on Agent to start one.");
		this.treeHost = append(this.main, $('.volt-fleet-issues-tree'));
		this.table = this._register(this.instantiationService.createInstance(AgentFleetIssueTable, this.main, {
			select: issue => this.select(issue.key),
			peek: () => {
				if (this.root.classList.contains('details-hidden')) {
					this.toggleDetails();
				}
			},
			open: issue => this.open(issue),
			menu: (issues, anchor) => this.actions.menu(issues, anchor),
			edit: (issue, field, anchor) => {
				const selected = this.table.selectedIssues();
				const targets = selected.some(item => item.key === issue.key) ? selected : [issue];
				void (field === 'priority' ? this.actions.pickPriority(targets, anchor) : this.actions.pickAssignee(targets, anchor));
			},
		}));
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
		this._register(this.page.onDidChangePlace(() => this._onDidChangePlace.fire()));

		this.detailBody = this._register(this.instantiationService.createInstance(FleetIssueBody));
		this.detailWork = this._register(this.instantiationService.createInstance(FleetIssueWork, this.actions, { pullRequests: true, started: false }));
		this.detailChildren = this._register(this.instantiationService.createInstance(FleetIssueChildren, this.actions));

		const actions: IRowActions = {
			now: () => Date.now(),
			start: issue => void this.actions.start(issue),
			offered: issue => this.actions.offeredStatus(issue),
			move: (issue, status) => void this.actions.setField([issue], 'status', status),
		};
		this.tree = this._register(this.instantiationService.createInstance(WorkbenchObjectTree<Row>, 'VoltFleetIssues', this.treeHost, new RowDelegate(), [new GroupRenderer(), new IssueRenderer(actions)], {
			identityProvider: { getId: (row: Row) => row.id },
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetIssues.aria', "Issues"),
				getAriaLabel: (row: Row) => row.kind === 'issue'
					? [row.issue.label, row.issue.title, stageName(row.issue.workflow.stage), issueMeta(row.issue, Date.now())].join(', ')
					: [row.group.name, String(row.group.issues.length), groupSummary(row.group)].filter(Boolean).join(', '),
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
		this.filters = { ...this.filters, trackers: this.readTrackerFilter() };
		this._register(this.trackers.onDidChangeConnections(() => {
			this.filters = { ...this.filters, trackers: this.readTrackerFilter() };
			this.paintToolbar();
			this.bind();
		}));
		this._register(this.trackers.onDidChangeIssues(() => this.repaint.schedule()));
		// A line an agent recorded changes the Work card of the issue beside the list.
		this._register(this.ticketLog.onDidChange(() => this.repaint.schedule()));
		this._register(this.trackers.onDidChangeSyncing(() => this.filterMenu.value?.refresh()));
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
		// A priority kept on this computer shows at once, as a tracker's change does.
		this._register(this.localPriorities.onDidChange(() => this.paint()));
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
		if (!visible && this.issues.length) {
			this.hiddenCounts = { open: this.openCount, needsYou: this.needsYouCount };
		}
		this.visible = visible;
		if (visible) {
			this.hiddenCounts = undefined;
			this.bind();
			void this.tickets.projectTickets().then(() => this.repaint.schedule(), () => undefined);
			this.clock.schedule();
			this.visibleContext.set(true);
			this.commandTarget.value = setShownFleetIssues(this);
		} else {
			this.visibleContext.set(false);
			this.commandTarget.clear();
			this.clock.cancel();
			this.filterMenu.clear();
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
		if (this.view === 'table') {
			this.table.layout(this.table.element.clientHeight || this.height, mainWidth);
		}
		const columnHeight = Math.max(0, this.height - 58);
		for (const column of this.columns) {
			column.list.layout(column.host.clientHeight || columnHeight, column.list.getHTMLElement().clientWidth || undefined);
		}
		this.boardScroll.scanDomNode();
		this.detailWork.layout();
		this.page.layout(this.height);
	}

	focus(): void {
		if (this.page.visible) {
			this.page.focus();
			return;
		}
		if (this.view === 'table') {
			this.table.focus();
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
		const store = this.toolbarStore;
		store.clear();
		clearNode(this.toolbar);
		const { start, end } = createFleetBar(this.toolbar);
		// Where the issues come from, first, in each tracker's own word (repository, project, team, board).
		const scope = append(start, $('button.volt-fleet-issues-scope')) as HTMLButtonElement;
		scope.type = 'button';
		scope.setAttribute('aria-haspopup', 'menu');
		this.scopeButton = scope;
		store.add(addDisposableListener(scope, EventType.CLICK, () => this.showScopeMenu(scope)));
		this.paintScope();
		createFleetViewTabs(start, store, {
			views: [
				{ id: 'table', label: localize('voltFleetIssues.table', "Table"), icon: Codicon.table },
				{ id: 'list', label: localize('voltFleetIssues.list', "List"), icon: Codicon.listFlat },
				{ id: 'board', label: localize('voltFleetIssues.board', "Board"), icon: Codicon.layoutPanelJustify },
			],
			value: this.view,
			ariaLabel: localize('voltFleetIssues.viewAria', "Show as"),
			onChange: value => this.setView(value),
		});

		const menuButton = (icon: ThemeIcon, label: string, tooltip: string, open: (anchor: HTMLElement) => void) => {
			const button = store.add(createVoltButton(end, 'ghost', { supportIcons: true }));
			button.label = `$(${icon.id}) ${label}`;
			button.element.classList.add('volt-fleet-issues-menu');
			button.element.setAttribute('aria-haspopup', 'menu');
			setAgentTooltip(button.element, tooltip);
			store.add(button.onDidClick(() => open(button.element)));
		};
		if (this.view === 'table') {
			menuButton(Codicon.layoutPanelLeft, localize('voltFleetIssues.columns', "Columns"), localize('voltFleetIssues.columnsTip', "Show or hide the table's columns"), anchor => this.table.showColumnsMenu(anchor));
		}
		if (this.view === 'list') {
			menuButton(Codicon.listTree, this.groupings().find(item => item.id === this.groupBy)?.label ?? '', localize('voltFleetIssues.byAria', "Group by"), anchor => this.showGroupMenu(anchor));
		}
		this.keysButton = createFleetIconButton(end, store, Codicon.keyboard, localize('voltFleetIssues.keys', "Keyboard shortcuts"), anchor => this.showShortcuts(anchor), '?');

		if (!this.trackers.connections.length) {
			const connect = store.add(createVoltButton(end, 'secondary', { supportIcons: true }));
			connect.label = `$(${Codicon.plug.id}) ${localize('voltFleetIssues.connect', "Connect a Tracker")}`;
			store.add(connect.onDidClick(() => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID)));
		}
		const create = store.add(createVoltButton(end, 'secondary'));
		create.label = localize('voltFleetIssues.new', "New Issue");
		create.element.prepend(createHomeNewIssueIcon());
		create.element.classList.add('volt-fleet-issues-new');
		setAgentTooltip(create.element, localize('voltFleetIssues.newTip', "Create an issue in a tracker, and start an agent on it if you like"), 'C');
		this.toolbarStore.add(create.onDidClick(() => this.openComposer()));
	}

	/**
	 * The filter row, after Linear: a borderless search on the left, the Filter menu beside it, then a
	 * chip per filter in force ("Label is bug", "Needs you"), each removable; Clear, and the count on the right.
	 */
	private createFilterBar(parent: HTMLElement): AgentFleetIssues['filterBar'] {
		const store = this._store;
		const element = append(parent, $('.volt-fleet-issues-filterbar'));
		element.setAttribute('role', 'toolbar');
		element.setAttribute('aria-label', localize('voltFleetIssues.filters', "Search and filters"));

		// The agent sidebar's Search: its own glyph and a borderless field.
		const searchHost = append(element, $('.volt-fleet-issues-search'));
		append(searchHost, $('span.lead')).appendChild(createHomeSearchIcon());
		this.search = store.add(new InputBox(searchHost, this.contextViewService, {
			placeholder: localize('voltFleetIssues.search', "Search issues"),
			ariaLabel: localize('voltFleetIssues.searchAria', "Search issues. Words match any attribute; key:value terms filter, such as label:bug, author:me, milestone:v1, is:stalled, no:assignee, and a leading minus excludes."),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		store.add(this.search.onDidChange(value => {
			this.filter = value;
			this.paint();
			this._onDidChangeQuery.fire(value.trim());
		}));
		store.add(addDisposableListener(this.search.inputElement, EventType.KEY_DOWN, e => {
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

		const filter = store.add(createVoltButton(element, 'ghost', { supportIcons: true }));
		filter.label = `$(${Codicon.filter.id}) ${localize('voltFleetIssues.filterButton', "Filter")}`;
		filter.element.classList.add('volt-fleet-issues-menu');
		filter.element.setAttribute('aria-haspopup', 'menu');
		setAgentTooltip(filter.element, localize('voltFleetIssues.filterTip2', "Filter by status, tracker, repository, label, assignee or priority"), 'F');
		store.add(filter.onDidClick(() => this.showFilterMenu(filter.element)));

		const chips = append(element, $('.chips'));
		chips.setAttribute('role', 'list');
		chips.setAttribute('aria-label', localize('voltFleetIssues.activeFilters', "Filters in force"));
		const clear = append(element, $('button.clear')) as HTMLButtonElement;
		clear.type = 'button';
		clear.textContent = localize('voltFleetIssues.clear', "Clear");
		clear.hidden = true;
		store.add(addDisposableListener(clear, EventType.CLICK, () => this.clearFilters()));
		const count = append(element, $('span.count'));
		return { chips, clear, count, filterButton: filter.element };
	}

	/**
	 * The platforms button at the Fleet header's right end: which connected trackers the tab shows
	 * (one, several, or all), and every other tracker to connect from the same menu.
	 */
	attachPlatformPicker(host: HTMLElement): void {
		const button = append(host, $('button.volt-fleet-platforms-button')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-haspopup', 'menu');
		this.platformButton = button;
		this._register(addDisposableListener(button, EventType.CLICK, () => this.showPlatformMenu(button)));
		this._register(this.trackers.onDidChangeConnections(() => this.paintPlatforms()));
		this.paintPlatforms();
	}

	/** The button: the marks of the trackers shown, and their name, how many, or "All platforms". */
	private paintPlatforms(): void {
		const button = this.platformButton;
		if (!button) {
			return;
		}
		const connections = this.trackers.connections;
		const picked = (this.filters.trackers ?? []).filter(id => connections.some(connection => connection.id === id));
		const shown = picked.length ? connections.filter(connection => picked.includes(connection.id)) : connections;
		const text = !connections.length ? localize('voltFleetIssues.platforms.connect', "Connect a Platform")
			: shown.length === 1 ? VOLT_TICKET_PROVIDER_LABELS[shown[0].provider]
				: picked.length ? localize('voltFleetIssues.platforms.some', "{0} platforms", picked.length)
					: localize('voltFleetIssues.platforms.all', "All platforms");
		const signature = `${text}\n${shown.map(connection => connection.id).join(',')}`;
		if (button.dataset.shown === signature) {
			return;
		}
		button.dataset.shown = signature;
		clearNode(button);
		const marks = append(button, $('span.marks'));
		const providers = [...new Set(shown.map(connection => connection.provider))].slice(0, 3);
		if (providers.length) {
			for (const provider of providers) {
				append(marks, $('span.mark')).appendChild(trackerIcon(provider));
			}
		} else {
			marks.appendChild(renderIcon(Codicon.plug));
		}
		append(button, $('span.label')).textContent = text;
		button.appendChild(renderIcon(Codicon.chevronDown)).classList.add('chevron');
		button.setAttribute('aria-label', localize('voltFleetIssues.platforms.aria', "Platforms: {0}. Change or connect another", text));
		setAgentTooltip(button, localize('voltFleetIssues.platforms.tip', "Pick which trackers to show, or connect another"));
	}

	private showPlatformMenu(anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 320,
			maxListHeight: 440,
			ariaLabel: localize('voltFleetIssues.platforms.menu', "Platforms"),
			heading: { title: () => this.syncedText(), action: { label: localize('voltFleetIssues.conn.sync', "Sync Now"), run: () => this.refresh() } },
			sections: () => {
				const picked = this.filters.trackers ?? [];
				const options = this.filterKinds().find(kind => kind.id === 'trackers')?.options ?? [];
				const connected = new Set(this.trackers.connections.map(connection => connection.provider));
				const shown: IVoltMenuItem<Pick>[] = this.trackers.connections.length ? [
					{ id: 'all', label: localize('voltFleetIssues.platforms.all', "All platforms"), icon: Codicon.layers, checked: !picked.length, data: { run: () => this.setFilters({ trackers: [] }) } },
					...this.trackers.connections.map((connection): IVoltMenuItem<Pick> => {
						const option = options.find(item => item.id === connection.id);
						return {
							id: connection.id,
							label: option?.label ?? VOLT_TICKET_PROVIDER_LABELS[connection.provider],
							icon: () => trackerIcon(connection.provider),
							...(option?.subtitle ? { subtitle: option.subtitle } : {}),
							checked: picked.includes(connection.id),
							keepOpen: true,
							data: { run: () => this.toggleFilter('trackers', connection.id) },
						};
					}),
				] : [];
				// Every tracker not connected yet, one click from its sign-in; a second account of one already
				// connected goes through Integrations.
				const others = VOLT_TICKET_PROVIDERS.filter(provider => !connected.has(provider)).map((provider): IVoltMenuItem<Pick> => ({
					id: `connect:${provider}`,
					label: localize('voltFleetIssues.platforms.connectOne', "Connect {0}", VOLT_TICKET_PROVIDER_LABELS[provider]),
					icon: () => trackerIcon(provider),
					trailingIcon: Codicon.arrowRight,
					trailingOnHover: true,
					data: { run: () => void this.commands.executeCommand(CONNECT_TRACKER_COMMAND_ID, provider) },
				}));
				return [
					...(shown.length ? [{ id: 'shown', title: localize('voltFleetIssues.platforms.showing', "Show issues from"), items: shown }] : []),
					...(others.length ? [{ id: 'connect', title: localize('voltFleetIssues.platforms.another', "Connect another"), items: others }] : []),
				];
			},
			footer: [{ id: 'manage', label: localize('voltFleetIssues.conn.manage', "Manage Integrations"), icon: Codicon.settingsGear, data: { run: () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID) } }],
			onPick: picked => {
				picked.data?.run();
				if (picked.keepOpen) {
					handle.refresh();
				}
			},
			onHide: () => anchor.classList.remove('open'),
		});
	}

	/** The tracker word for where issues live, shared by all the issues' trackers, else a neutral one. */
	private placeWords(): { readonly singular: string; readonly plural: string } {
		const providers = new Set(this.issues.map(issue => issue.ref.provider));
		const words = new Set([...providers].map(provider => VOLT_TRACKER_SHAPES[provider].container.singular));
		if (providers.size && words.size === 1) {
			const container = VOLT_TRACKER_SHAPES[[...providers][0]].container;
			return { singular: container.singular, plural: container.plural };
		}
		return { singular: localize('voltFleetIssues.place', "Place"), plural: localize('voltFleetIssues.places', "Places") };
	}

	/** The scope button: the one place picked, how many, or all of them, with the tracker's mark. */
	private paintScope(): void {
		const button = this.scopeButton;
		if (!button?.isConnected) {
			return;
		}
		const kind = this.filterKinds().find(item => item.id === 'places');
		const picked = this.filters.places ?? [];
		const words = this.placeWords();
		const one = picked.length === 1 ? kind?.options.find(option => option.id === picked[0]) : undefined;
		const text = one ? one.label
			: picked.length > 1 ? localize('voltFleetIssues.scopeSome', "{0} {1}", picked.length, words.plural.toLowerCase())
				: localize('voltFleetIssues.scopeAll', "All {0}", words.plural.toLowerCase());
		const signature = `${text}\n${one?.id ?? ''}\n${kind?.options.length ?? 0}`;
		if (button.dataset.shown === signature) {
			return;
		}
		button.dataset.shown = signature;
		clearNode(button);
		const providers = [...new Set(this.issues.map(issue => issue.ref.provider))];
		const mark = append(button, $('span.mark'));
		const icon = one?.icon ?? (providers.length === 1 ? () => trackerIcon(providers[0]) : Codicon.repo);
		mark.appendChild(ThemeIcon.isThemeIcon(icon) ? renderIcon(icon) : icon());
		append(button, $('span.label')).textContent = text;
		button.appendChild(renderIcon(Codicon.chevronDown)).classList.add('chevron');
		button.setAttribute('aria-label', localize('voltFleetIssues.scopeAria', "{0}: {1}. Change", words.singular, text));
		setAgentTooltip(button, localize('voltFleetIssues.scopeTip', "Show the issues of one {0} or several", words.singular.toLowerCase()));
	}

	/** Every place, under its tracker, ticked to show; "All" lets go of the choice. */
	private showScopeMenu(anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const words = this.placeWords();
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'left',
			width: 320,
			maxListHeight: 420,
			ariaLabel: words.plural,
			search: { placeholder: localize('voltFleetIssues.scopeSearch', "Find a {0}…", words.singular.toLowerCase()), icon: true },
			sections: () => {
				const picked = this.filters.places ?? [];
				const options = this.filterKinds().find(item => item.id === 'places')?.options ?? [];
				const byTracker = new Map<string, IVoltMenuItem<Pick>[]>();
				for (const option of options) {
					const issue = this.issues.find(item => issuePlace(item)?.id === option.id);
					const group = issue ? VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider] : localize('voltFleetIssues.scopeProjects', "Projects in Volt");
					const items = byTracker.get(group) ?? [];
					items.push({
						id: option.id, label: option.label, ...(option.icon ? { icon: option.icon } : {}),
						keybinding: String(option.count), checked: picked.includes(option.id), keepOpen: true,
						data: { run: () => this.toggleFilter('places', option.id) },
					});
					byTracker.set(group, items);
				}
				return [
					{ id: 'all', items: [{ id: 'all', label: localize('voltFleetIssues.scopeAll', "All {0}", words.plural.toLowerCase()), icon: Codicon.layers, checked: !picked.length, alwaysShow: true, data: { run: () => this.setFilters({ places: [] }) } }] },
					...[...byTracker].map(([title, items]) => ({ id: `tracker:${title}`, title, items })),
				];
			},
			footer: [{ id: 'manage', label: localize('voltFleetIssues.conn.manage', "Manage Integrations"), icon: Codicon.settingsGear, data: { run: () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID) } }],
			onPick: picked => {
				picked.data?.run();
				if (picked.keepOpen) {
					handle.refresh();
				}
			},
			onHide: () => anchor.classList.remove('open'),
		});
	}

	/** The one-click filters the menu offers: those that can match something here, and any already on. */
	private quickChips(): FleetIssueChip[] {
		return FLEET_ISSUE_CHIPS.filter(chip => this.chips.has(chip)
			|| (chip === 'mine' ? this.trackers.connections.some(connection => connection.account)
				: chip === 'bugs' ? this.issues.some(issue => issue.labels.some(isBugLabel))
					: true));
	}

	/** A kind's values as menu rows with ticks, kept open while they are ticked. */
	private filterOptions(id: FilterKind): IVoltMenuItem<{ readonly run: () => void }>[] {
		const picked = this.filters[id] ?? [];
		return (this.filterKinds().find(kind => kind.id === id)?.options ?? []).map(option => ({
			id: `${id}:${option.id}`,
			label: option.label,
			...(option.icon ? { icon: option.icon } : {}),
			...(option.description ? { description: option.description } : {}),
			...(option.subtitle ? { subtitle: option.subtitle } : {}),
			// How many issues have it, right-aligned like a key hint; a value the tracker has that none shows is quieter.
			keybinding: String(option.count),
			...(option.count ? {} : { className: 'volt-fleet-facet-empty' }),
			checked: picked.includes(option.id),
			keepOpen: true,
			data: { run: () => this.toggleFilter(id, option.id) },
		}));
	}

	/** A chip's values, dropped down from the chip: tick more, untick some, as in the Filter menu's flyout. */
	private showFilterValues(id: FilterKind, anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const kind = this.filterKinds().find(item => item.id === id);
		if (!kind) {
			return;
		}
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: id === 'trackers' ? 320 : 260,
			ariaLabel: kind.label,
			...(kind.options.length >= 8 ? { search: { placeholder: kind.label, icon: true } } : {}),
			sections: () => [{ id, items: this.filterOptions(id) }],
			onPick: picked => {
				picked.data?.run();
				// The chip goes when its last value is unticked; the menu goes with it.
				if (!this.filters[id]?.length) {
					handle.dispose();
				} else {
					handle.refresh();
				}
			},
			onHide: () => anchor.classList.remove('open'),
		});
		this.valuesMenu.value = handle;
	}

	/** What the Filter menu offers: each kind with the values the issues have. A tracker says how it is doing. */
	/**
	 * Every facet the issues read have, the trackers' and Volt's, with their values and counts. Built
	 * once per paint (the menu, the chips, the search and the matching all read the same set).
	 */
	private filterKinds(): readonly IFleetFacet[] {
		if (this.facetsCache) {
			return this.facetsCache;
		}
		const now = Date.now();
		const connections = this.trackers.connections.map(connection => {
			const count = this.issues.filter(issue => this.trackers.connectionFor(issue.ref)?.id === connection.id).length;
			const synced = this.trackers.lastSyncedAt(connection.id);
			const healthy = connection.health === 'ok' || connection.health === 'unknown';
			const who = connection.account?.login ?? connection.account?.name ?? connection.host;
			return {
				id: connection.id,
				provider: connection.provider,
				label: `${VOLT_TICKET_PROVIDER_LABELS[connection.provider]} · ${who}`,
				subtitle: healthy
					? [
						count === 1 ? localize('voltFleetIssues.conn.oneIssue', "1 issue") : localize('voltFleetIssues.conn.issues', "{0} issues", count),
						synced ? (now - synced < 60_000 ? localize('voltFleetIssues.conn.syncedNow', "synced just now") : localize('voltFleetIssues.conn.synced', "synced {0} ago", shortTime(now - synced))) : undefined,
						connection.rateLimit ? localize('voltFleetIssues.conn.rate', "{0} requests left", connection.rateLimit.remaining) : undefined,
					].filter(Boolean).join(' · ')
					: connection.problem ?? localize('voltFleetIssues.conn.problem', "Not answering. Check it in Integrations."),
				icon: () => trackerIcon(connection.provider),
			};
		});
		this.facetsCache = buildFleetFacets(this.issues, {
			now,
			connections,
			connectionOf: issue => this.trackers.connectionFor(issue.ref)?.id,
			knownMeta: issue => issue.tracker?.container ? this.trackers.knownContainerMeta(issue.tracker.connectionId, issue.tracker.container.id) : undefined,
			machineOf: issue => {
				const machine = this.machineOf(issue);
				return machine ? machineLabel(machine) : undefined;
			},
			me: this.myNames(),
			picked: this.filters,
			placeName: id => this.placeNames.get(id),
			icons: {
				person: (user, issue) => personAvatar(user, issue.ref),
				label: color => labelDot(color),
				priority: (rank, name) => {
					const el = $('span');
					drawPriority(el, rank, name);
					return el;
				},
				status: (category, name) => statusMenuIcon(category, name),
				stage: stage => {
					const el = $('span');
					drawGlyph(el, stage);
					return el;
				},
				folder: () => createHomeFolderIcon(),
				tracker: provider => trackerIcon(provider),
			},
		});
		return this.facetsCache;
	}

	/** The user's names in each connected tracker, for "Mine", `me` and the search. */
	private myNames(): string[] {
		return this.trackers.connections.flatMap(connection => [connection.account?.name, connection.account?.login].filter((name): name is string => !!name));
	}

	/** One menu for every filter; each kind is a flyout that stays open while values are ticked. */
	private showFilterMenu(anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const kinds = (group: 'volt' | 'tracker') => this.filterKinds().filter(kind => kind.group === group && kind.options.length);
		const facetItem = (kind: IFleetFacet): IVoltMenuItem<Pick> => {
			const picked = this.filters[kind.id]?.length ?? 0;
			return {
				id: kind.id,
				label: kind.label,
				icon: kind.icon,
				// Its values and their words are searched too: typing "bug" finds Label.
				keywords: [...kind.aliases, ...kind.options.slice(0, 60).map(option => option.label)].join(' '),
				...(picked ? { badge: String(picked) } : {}),
				submenu: {
					width: kind.id === 'trackers' ? 340 : 280,
					maxListHeight: 360,
					...(kind.options.length >= 8 ? { search: { placeholder: localize('voltFleetIssues.facetSearch', "Filter {0}…", kind.label.toLowerCase()), icon: true } } : {}),
					sections: () => [{ id: kind.id, items: this.filterOptions(kind.id) }],
				},
				data: { run: () => undefined },
			};
		};
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'left',
			width: 272,
			maxListHeight: 480,
			ariaLabel: localize('voltFleetIssues.filterMenu', "Filter issues by"),
			search: { placeholder: localize('voltFleetIssues.filterSearch', "Filter by…"), icon: true },
			heading: { title: () => this.syncedText(), action: { label: localize('voltFleetIssues.conn.sync', "Sync Now"), run: () => this.refresh() } },
			sections: () => [{
				// One click each: a tick here puts its chip in the row.
				id: 'quick',
				items: this.quickChips().map((chip): IVoltMenuItem<Pick> => ({
					id: `chip:${chip}`, label: chipName(chip), icon: chipIcon(chip), checked: this.chips.has(chip), keepOpen: true,
					data: { run: () => this.toggleChip(chip) },
				})),
			}, {
				id: 'volt',
				title: localize('voltFleetIssues.group.agents', "Agents"),
				items: kinds('volt').map(facetItem),
			}, {
				id: 'tracker',
				title: localize('voltFleetIssues.group.issues', "Issues"),
				items: kinds('tracker').map(facetItem),
			}],
			footer: [{ id: 'manage', label: localize('voltFleetIssues.conn.manage', "Manage Integrations"), icon: Codicon.settingsGear, data: { run: () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID) } }],
			onPick: picked => {
				picked.data?.run();
				if (picked.keepOpen) {
					handle.refresh();
				}
			},
			onHide: () => anchor.classList.remove('open'),
		});
		this.filterMenu.value = handle;
	}

	private showGroupMenu(anchor: HTMLElement): void {
		anchor.classList.add('open');
		this.groupMenu.value = showVoltMenu<IssueGroupBy>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 300,
			ariaLabel: localize('voltFleetIssues.byAria', "Group by"),
			sections: [{ id: 'by', items: this.groupings().map(item => ({ ...item, checked: item.id === this.groupBy, data: item.id })) }],
			onPick: picked => {
				if (picked.data && picked.data !== this.groupBy) {
					this.savePrefs({ groupBy: picked.data });
					this.treeShown = undefined;
					this.paintToolbar();
					this.paint();
				}
			},
			onHide: () => anchor.classList.remove('open'),
		});
	}

	private get groupBy(): IssueGroupBy {
		return this.prefs.groupBy ?? 'workflow';
	}

	private groupings(): readonly { readonly id: IssueGroupBy; readonly label: string; readonly subtitle: string; readonly icon: ThemeIcon }[] {
		return [
			{ id: 'workflow', label: localize('voltFleetIssues.by.progress', "Progress"), subtitle: localize('voltFleetIssues.by.progressHint', "Needs you, working, in review, backlog, done"), icon: Codicon.listTree },
			{ id: 'status', label: localize('voltFleetIssues.by.statusName', "Status"), subtitle: localize('voltFleetIssues.by.statusHint', "The tracker's statuses. Drag issues onto one to move them"), icon: Codicon.issues },
			{ id: 'assignee', label: localize('voltFleetIssues.by.assigneeName', "Assignee"), subtitle: localize('voltFleetIssues.by.assigneeHint', "Drag issues onto a person to assign them"), icon: Codicon.account },
		];
	}

	/** Whether a chip or a filter hides issues (the search is separate). */
	private get narrowed(): boolean {
		return this.chips.size > 0 || Object.values(this.filters).some((values: readonly string[]) => values.length > 0);
	}

	private toggleFilter(kind: FilterKind, value: string): void {
		const values = this.filters[kind] ?? [];
		this.setFilters({ [kind]: values.includes(value) ? values.filter(item => item !== value) : [...values, value] });
	}

	private setFilters(change: FleetFilters): void {
		this.facetsCache = undefined;
		for (const issue of this.issues) {
			const place = issuePlace(issue);
			if (place && change.places?.includes(place.id)) {
				this.placeNames.set(place.id, place.label);
			}
		}
		this.filters = { ...this.filters, ...change };
		if (change.trackers) {
			// `scope` is what earlier versions of Volt read: one tracker, or all of them.
			this.savePrefs({ trackers: change.trackers, scope: change.trackers.length === 1 ? change.trackers[0] : 'all' });
		}
		this.paint();
		this.layout();
	}

	private clearFilters(): void {
		this.chips.clear();
		this.setFilters({ ...Object.fromEntries(Object.keys(this.filters).map(kind => [kind, []])), trackers: [] });
	}

	private toggleChip(chip: FleetIssueChip): void {
		if (!this.chips.delete(chip)) {
			this.chips.add(chip);
		}
		this.paint();
		this.layout();
	}

	/** A stat shows the issues it counts: it presses the matching chip, or lets go of them all. */
	private onStat(id: string): void {
		switch (id) {
			case 'needsYou': return this.toggleChip('needsYou');
			case 'working': return this.toggleChip('working');
			case 'inReview': return this.toggleChip('hasPr');
			case 'done':
				this.savePrefs({ folded: (this.prefs.folded ?? DEFAULT_FOLDED).filter(group => group !== 'done') });
				this.treeShown = undefined;
		}
		this.chips.clear();
		this.paint();
		this.layout();
	}

	/** The trackers chosen before, without those that are gone. An older Volt kept one, as `scope`. */
	private readTrackerFilter(): readonly string[] {
		const { trackers, scope } = this.prefs;
		const chosen = Array.isArray(trackers) ? trackers : scope && scope !== 'all' ? [scope] : [];
		return chosen.filter(id => this.trackers.connections.some(connection => connection.id === id));
	}

	private get offline(): boolean {
		return !getWindow(this.root).navigator.onLine;
	}

	/** When the trackers last answered, or that they did not. */
	private syncedText(): string {
		if (this.offline) {
			return localize('voltFleetIssues.offlineShort', "Offline");
		}
		if (this.trackers.syncing) {
			return localize('voltFleetIssues.syncing', "Syncing");
		}
		// Rows from before a failed read stay, so their age is said.
		const failed = [...this.lists.values()].filter(list => list.problem);
		if (failed.length) {
			const from = Math.min(...failed.map(list => list.at ?? 0));
			return from ? localize('voltFleetIssues.staleSince', "Not refreshed for {0}", shortTime(Date.now() - from)) : localize('voltFleetIssues.stale', "Not refreshed");
		}
		const last = Math.max(0, ...this.trackers.connections.map(connection => this.trackers.lastSyncedAt(connection.id) ?? 0));
		const age = Date.now() - last;
		return !last ? localize('voltFleetIssues.notSynced', "Not synced yet") : age < 60_000 ? localize('voltFleetIssues.syncedNow', "Synced just now") : localize('voltFleetIssues.synced', "Synced {0} ago", shortTime(age));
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
					item('board', localize('voltFleetIssues.keys.board2', "Switch between the table and the board"), `${mod}B`, () => this.setView(this.prefs.board ? 'table' : 'board'), Codicon.layoutPanelJustify),
					item('search', localize('voltFleetIssues.keys.search2', "Search issues"), '/', () => { this.search.focus(); this.search.select(); }, Codicon.search),
					item('filter', localize('voltFleetIssues.keys.filter', "Filter"), 'F', () => this.showFilterMenu(this.filterBar.filterButton), Codicon.filter),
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
		// Two weeks of done issues: the week shown, and the one before it for the Done stat.
		const doneSince = startOfDay(Date.now() - 2 * FLEET_DONE_WINDOW_MS);
		for (const connection of this.trackers.connections) {
			const queries: IVoltTrackerIssueQuery[] = [
				{ connectionId: connection.id, assignee: 'me', states: ['open', 'started'], sort: 'updated', limit: 50 },
				{ connectionId: connection.id, assignee: 'me', states: ['done'], sort: 'updated', updatedSince: doneSince, limit: 50 },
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
		// Hidden, the tab stops reading its trackers: what they last said still counts (the tab's count, the Fleet search).
		if (this.lists.size) {
			this.lastListed = [...this.lists.values()].flatMap(list => list.issues);
		}
		for (const issue of this.lastListed) {
			sources.set(issue.key, { summary: issue, tracker: issue });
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
		return [...sources.values()].map(source => {
			const localPriority = this.localPriorities.get(source.summary.key);
			return fleetIssueFor(localPriority ? { ...source, localPriority } : source, this.tickets, this.history, this.pullRequests, this.chatIndex.get(source.summary.key));
		});
	}

	private matches(issue: IFleetIssue): boolean {
		const connection = this.trackers.connectionFor(issue.ref);
		const facets = this.filterKinds();
		if (!matchesFleetFacets(issue, facets, this.filters)) {
			return false;
		}
		for (const chip of this.chips) {
			if (!matchesFleetIssueChip(issue, chip, connection?.account)) {
				return false;
			}
		}
		// The search: `key:value` terms (label:bug, author:me, -milestone:v1, no:assignee, is:stalled), then every word
		// of what is left, in any attribute (title, key, people, labels, milestone, chats, branches, pull requests…).
		const { text, terms } = this.searchQuery;
		if (terms.length) {
			const me = this.myNames();
			if (!terms.every(term => matchesFleetTerm(issue, term, facets, me))) {
				return false;
			}
		}
		if (!text) {
			return true;
		}
		const haystack = fleetSearchText(issue);
		return text.split(/\s+/).every(word => haystack.includes(word));
	}

	/** What the Fleet page's search narrows the issues to: it goes into the filter row's field, so both say the same. */
	setQuery(query: string): void {
		if (this.search && this.search.value.trim() !== query) {
			this.search.value = query;
		} else if (!this.search && this.filter !== query) {
			this.filter = query;
			this.paint();
		}
	}

	/** Issues the search matches (with the tab's filters), for the tab's count while searching. */
	get matchCount(): number {
		return this.filter.trim() ? this.issues.filter(issue => this.matches(issue)).length : 0;
	}

	/** The search box parsed once per change, not once per issue. */
	private get searchQuery(): ReturnType<typeof parseFleetSearch> {
		if (this.parsedSearch?.source !== this.filter) {
			this.parsedSearch = { source: this.filter, ...parseFleetSearch(this.filter) };
		}
		return this.parsedSearch;
	}

	private parsedSearch: (ReturnType<typeof parseFleetSearch> & { readonly source: string }) | undefined;

	private sorted(issues: readonly IFleetIssue[]): IFleetIssue[] {
		const activity = (issue: IFleetIssue) => Math.max(issue.updatedAt ?? 0, ...issue.chats.map(chat => chat.updatedAt));
		return [...issues].sort((a, b) =>
			(a.workflow.wait ? TICKET_WAIT_RANK[a.workflow.wait] : 99) - (b.workflow.wait ? TICKET_WAIT_RANK[b.workflow.wait] : 99)
			|| TICKET_WORKFLOW_STAGES.indexOf(b.workflow.stage) - TICKET_WORKFLOW_STAGES.indexOf(a.workflow.stage)
			|| activity(b) - activity(a));
	}

	//#endregion

	//#region Painting

	/** What is going on, over every issue Volt can see: filters narrow the list, not these. */
	private paintStats(): void {
		const stats = fleetIssueStats(this.all, issue => issuePlace(issue)?.id, Date.now());
		const strip = this.stats;
		strip.update('open', { value: String(stats.open), sub: localize('voltFleetIssues.stat.withAgent', "{0} with an agent", stats.openWithAgent) });
		strip.update('needsYou', {
			value: String(stats.needsYou),
			sub: stats.needsYou ? localize('voltFleetIssues.stat.waits', "waiting on your answer") : localize('voltFleetIssues.stat.nothingWaits', "nothing waits on you"),
			tone: stats.needsYou ? 'bad' : undefined,
		});
		strip.update('working', {
			value: String(stats.working),
			sub: !stats.working ? localize('voltFleetIssues.stat.noneWorking', "none right now")
				: stats.workingPlaces === 1 ? localize('voltFleetIssues.stat.oneRepository', "in 1 repository") : localize('voltFleetIssues.stat.repositories', "across {0} repositories", stats.workingPlaces),
			tone: stats.working ? 'active' : undefined,
		});
		strip.update('inReview', {
			value: String(stats.inReview),
			sub: stats.inReview ? localize('voltFleetIssues.stat.checks', "checks passing on {0}", stats.checksPassing) : localize('voltFleetIssues.stat.noPr', "no open pull request"),
		});
		strip.update('done', { value: String(stats.done), sub: localize('voltFleetIssues.stat.before', "{0} the week before", stats.doneBefore) });
	}

	/** A chip per filter in force, and how many issues are left. */
	private paintChips(shown: number): void {
		const bar = this.filterBar;
		this.paintScope();
		this.paintPlatforms();
		this.stats.setPressed(this.chips.has('needsYou') ? 'needsYou' : this.chips.has('working') ? 'working' : this.chips.has('hasPr') ? 'inReview' : undefined);
		bar.count.textContent = shown === this.issues.length
			? shown === 1 ? localize('voltFleetIssues.oneIssue', "1 issue") : localize('voltFleetIssues.count', "{0} issues", shown)
			: localize('voltFleetIssues.countOf', "{0} of {1} issues", shown, this.issues.length);

		interface IChip {
			readonly id: string;
			readonly icon: ThemeIcon;
			readonly name: string;
			/** "is" or "is any of", then the values; none for a one-click filter, whose name says it all. */
			readonly rule?: { readonly op: string; readonly values: readonly string[]; readonly valueIcon?: ThemeIcon | (() => HTMLElement); readonly kind: FilterKind };
			readonly remove: () => void;
		}
		const chips: IChip[] = [...this.chips].map(chip => ({ id: `chip:${chip}`, icon: chipIcon(chip), name: chipName(chip), remove: () => this.toggleChip(chip) }));
		for (const kind of this.filterKinds()) {
			const picked = this.filters[kind.id] ?? [];
			if (!picked.length) {
				continue;
			}
			const options = picked.map(value => kind.options.find(option => option.id === value));
			const values = picked.map((value, i) => options[i]?.label ?? this.placeNames.get(value) ?? value);
			chips.push({
				id: `kind:${kind.id}`, icon: kind.icon, name: kind.label,
				rule: {
					op: values.length > 1 ? localize('voltFleetIssues.chip.isAnyOf', "is any of") : localize('voltFleetIssues.chip.is', "is"),
					values, kind: kind.id,
					...(values.length === 1 && options[0]?.icon ? { valueIcon: options[0].icon } : {}),
				},
				remove: () => this.setFilters({ [kind.id]: [] }),
			});
		}
		bar.clear.hidden = !chips.length;
		const signature = JSON.stringify(chips.map(chip => [chip.id, chip.rule?.values]));
		if (signature === this.pillsShown) {
			return;
		}
		this.pillsShown = signature;
		// What a chip says: its name, and for a rule the operator and the values. Written into the chip's
		// own elements, so the same chip can say something new without being rebuilt.
		const fill = (main: HTMLElement, remove: HTMLButtonElement, chip: IChip) => {
			const said = chip.rule ? `${chip.name} ${chip.rule.op} ${chip.rule.values.join(', ')}` : chip.name;
			clearNode(main);
			const name = append(main, $('span.name'));
			name.appendChild(renderIcon(chip.icon));
			append(name, $('span')).textContent = chip.name;
			if (chip.rule) {
				const rule = chip.rule;
				main.setAttribute('aria-label', localize('voltFleetIssues.chip.change', "{0}. Change", said));
				append(main, $('span.sep'));
				append(main, $('span.op')).textContent = rule.op;
				append(main, $('span.sep'));
				const value = append(main, $('span.value'));
				const icon = rule.valueIcon;
				if (icon) {
					value.appendChild(ThemeIcon.isThemeIcon(icon) ? renderIcon(icon) : icon()).classList.add('value-icon');
				}
				// Two values read in full; past that, the first and how many more.
				append(value, $('span.text')).textContent = rule.values.length > 2
					? localize('voltFleetIssues.chip.more', "{0} +{1}", rule.values[0], rule.values.length - 1)
					: rule.values.join(', ');
				setAgentTooltip(main, said);
			}
			remove.setAttribute('aria-label', localize('voltFleetIssues.chip.remove', "Remove filter: {0}", said));
		};
		// The same chips with other values (a value ticked in a chip's own menu): refill them in place.
		// Rebuilding would take the menu's button out of the page, and the open menu would jump to the
		// window's top-left corner.
		if (chips.length === this.chipIds.size && chips.every(chip => this.chipIds.has(chip.id))) {
			for (const chip of chips) {
				const shown = this.chipEls.get(chip.id);
				if (shown) {
					fill(shown.main, shown.remove, chip);
				}
			}
			return;
		}
		this.chipStore.clear();
		clearNode(bar.chips);
		this.chipEls.clear();
		const before = this.chipIds;
		this.chipIds = new Set(chips.map(chip => chip.id));
		for (const chip of chips) {
			const el = append(bar.chips, $('span.volt-fleet-filter-chip'));
			el.classList.toggle('enter', !before.has(chip.id));
			el.setAttribute('role', 'listitem');
			// The name, the rule and the values are one button: it drops down the values to change them.
			const main = append(el, $(chip.rule ? 'button.main' : 'span.main')) as HTMLElement;
			if (chip.rule) {
				const kind = chip.rule.kind;
				(main as HTMLButtonElement).type = 'button';
				main.setAttribute('aria-haspopup', 'menu');
				this.chipStore.add(addDisposableListener(main, EventType.CLICK, () => this.showFilterValues(kind, main)));
			}
			append(el, $('span.sep'));
			const remove = append(el, $('button.remove')) as HTMLButtonElement;
			remove.type = 'button';
			fill(main, remove, chip);
			this.chipEls.set(chip.id, { main, remove });
			remove.appendChild(renderIcon(Codicon.close));
			setAgentTooltip(remove, localize('voltFleetIssues.chip.removeTip', "Remove filter"));
			this.chipStore.add(addDisposableListener(remove, EventType.CLICK, () => {
				chip.remove();
				// The keyboard stays in the row: on the Filter button once the chips are gone.
				// eslint-disable-next-line eslint-js/no-restricted-syntax -- the next chip's remove button, drawn by the chip renderer
				(bar.chips.querySelector<HTMLElement>('.volt-fleet-filter-chip .remove') ?? bar.filterButton).focus();
			}));
		}
	}

	private paint(clockOnly = false): void {
		if (!clockOnly) {
			this.indexMachines();
			this.all = this.collect();
			this.facetsCache = undefined;
			const now = Date.now();
			// Done shows for a week, or while a chat on it still moves: the tab is about what is going on.
			this.issues = this.all.filter(issue => isFleetIssueListed(issue, now) || issue.chats.some(chat => now - chat.updatedAt < FLEET_DONE_WINDOW_MS));
			this._onDidChangeCounts.fire();
		}
		this.paintStats();
		const shown = this.sorted(this.issues.filter(issue => this.matches(issue)));
		if (this.visible) {
			this.askMeta();
		}
		const view = this.view;
		this.groups = view === 'list' ? this.group(shown) : [];
		if (view === 'table') {
			this.paintTable(shown);
		}
		this.order = view === 'board'
			? TICKET_WORKFLOW_STAGES.flatMap(stage => shown.filter(issue => issue.workflow.stage === stage).map(issue => issue.key))
			: view === 'table' ? this.table.order.map(issue => issue.key)
				: this.groups.flatMap(group => group.issues.map(issue => issue.key));
		this.paintChips(shown.length);
		this.paintEmpty(shown.length);
		if (view === 'board') {
			this.paintBoard(shown);
		} else if (view === 'list') {
			this.paintList();
		}
		// A search or filter that hides the picked issue moves the panel to the first one shown.
		if (this.selectedKey && !shown.some(issue => issue.key === this.selectedKey)) {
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
			return {
				text: this.filter.trim() ? localize('voltFleetIssues.noMatch', "No issue matches \u201c{0}\u201d.", this.filter.trim()) : localize('voltFleetIssues.noneMatch', "No issue matches these filters."),
				action: localize('voltFleetIssues.clearFilters', "Clear Filters"),
				run: () => {
					this.search.value = '';
					this.clearFilters();
				},
			};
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
			return { text: localize('voltFleetIssues.none', "Connect a tracker and the issues assigned to you show here, ready to hand to an agent.") };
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
		const open = !this.filter.trim() && !this.chips.size && !Object.entries(this.filters).some(([kind, values]) => kind !== 'trackers' && values.length);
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
				const trackers = this.filters.trackers ?? [];
				const people = open ? this.trackers.connections.flatMap(connection => connection.account && (!trackers.length || trackers.includes(connection.id)) ? [connection.account] : []) : [];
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
		return JSON.stringify([
			issue.title, issue.label, issue.stateName, issue.workflow, issueNow(issue, now), issueMeta(issue, now), issue.assignees, rowDate(issue.updatedAt, now),
			issue.priority, issueLabels(issue), issuePlace(issue)?.label, this.actions.offeredStatus(issue)?.name,
		]);
	}

	/** A column nothing on screen needs takes no room: priority when none is set, the place when all share one. */
	private fitColumns(): void {
		const shown = this.groups.flatMap(group => group.issues);
		// Rank 0 is the most urgent: test for a rank, not a truthy one.
		this.treeHost.classList.toggle('no-priority', !shown.some(issue => issue.priority?.rank !== undefined));
		this.treeHost.classList.toggle('no-place', new Set(shown.map(issue => issuePlace(issue)?.id)).size <= 1);
		// Keys are in the UI font, where "WEB-38" is far wider than 6ch: measure them.
		this.treeHost.style.setProperty('--volt-fi-key-width', `${this.keyWidth(shown.map(issue => issue.label))}px`);
	}

	private measure: CanvasRenderingContext2D | null | undefined;

	/** The widest key as the row draws it (12px UI font), within 28-120px. */
	private keyWidth(labels: readonly string[]): number {
		if (this.measure === undefined) {
			this.measure = ($('canvas') as HTMLCanvasElement).getContext('2d');
		}
		const ctx = this.measure;
		if (!ctx) {
			return Math.min(120, 8 * Math.max(4, ...labels.map(label => label.length)));
		}
		ctx.font = `12px ${getWindow(this.treeHost).getComputedStyle(this.treeHost).fontFamily}`;
		return Math.min(120, Math.max(28, Math.ceil(Math.max(0, ...labels.map(label => ctx.measureText(label).width))) + 2));
	}

	private paintList(): void {
		const now = Date.now();
		this.fitColumns();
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
		for (const group of this.groups) {
			const id = `group:${group.id}`;
			const summary = groupSummary(group);
			const row = unmoved ? this.rowByKey.get(id) : undefined;
			if (row?.kind === 'group') {
				row.group = group;
				if (this.rowShown.get(id) !== summary && this.tree.hasElement(row)) {
					this.tree.rerender(row);
				}
			}
			this.rowShown.set(id, summary);
		}
		if (unmoved) {
			return;
		}
		const folded = new Set(this.prefs.folded ?? DEFAULT_FOLDED);
		const children: ITreeElement<Row>[] = [];
		this.rowByKey.clear();
		for (const group of this.groups) {
			const header: Row = { kind: 'group', id: `group:${group.id}`, group };
			this.rowByKey.set(header.id, header);
			children.push({
				element: header,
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

	/** The table's rows, drawn again only when what they show changed. */
	private paintTable(shown: readonly IFleetIssue[]): void {
		const now = Date.now();
		const signature = JSON.stringify([this.issues.length, shown.map(issue => this.rowSignature(issue, now) + issue.key)]);
		if (signature === this.tableShown) {
			return;
		}
		this.tableShown = signature;
		this.table.setIssues(shown, this.issues.length);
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
		const signature = JSON.stringify(issues.map(issue => [issue.key, issue.title, issue.workflow, issueNow(issue, now), issueMeta(issue, now), issue.assignees, issueLabels(issue), issuePlace(issue)?.label, rowDate(issue.updatedAt, now)]));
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

	/** The table, unless the list or the board was picked (an older Volt kept only `board`). */
	private get view(): IssueView {
		return this.prefs.view ?? (this.prefs.board ? 'board' : 'table');
	}

	private applyMode(): void {
		const view = this.view;
		this.root.classList.toggle('board', view === 'board');
		this.root.classList.toggle('table', view === 'table');
		this.root.classList.toggle('details-hidden', view === 'board' ? !this.prefs.boardDetails : view === 'table' ? !this.prefs.tableDetails : this.prefs.details === false);
		this.treeHost.hidden = view !== 'list';
		this.table.element.hidden = view !== 'table';
		this.boardHost.hidden = view !== 'board';
		this.boardScroll.getDomNode().hidden = view !== 'board';
	}

	private setView(view: IssueView): void {
		if (this.view === view) {
			return;
		}
		this.savePrefs({ view, board: view === 'board' });
		this.treeShown = undefined;
		this.boardShown = undefined;
		this.tableShown = undefined;
		this.applyMode();
		this.paintToolbar();
		this.paint();
		this.layout();
		this.focus();
	}

	private toggleDetails(): void {
		const view = this.view;
		this.savePrefs(view === 'board' ? { boardDetails: !this.prefs.boardDetails } : view === 'table' ? { tableDetails: !this.prefs.tableDetails } : { details: this.prefs.details === false });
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

	private paintDetail(): void {
		const issue = this.selected();
		if (issue?.key !== this.detailKey) {
			this.pickedStep = undefined;
		}
		const now = Date.now();
		const machine = issue ? this.machineOf(issue) : undefined;
		const connection = issue ? this.trackers.connectionFor(issue.ref) : undefined;
		const statuses = issue ? this.statusPills(issue) : undefined;
		const signature = issue ? JSON.stringify([statuses?.map(status => status.id), issue.key, issue.title, issue.stateName, issue.workflow, issue.assignees, issue.labels, issue.updatedAt, issue.chats.map(chat => [chat.id, chat.status, chat.title, chat.model, chat.worktreeBranch, chat.attention]), issue.pullRequests.map(link => [link.key, link.snapshot?.state, link.snapshot?.checks.state, link.snapshot?.title, link.snapshot?.autoMerge]), issue.priority?.id, this.pickedStep, [machine?.id, machine?.state], [connection?.health, connection?.problem, connection?.account?.login], this.ticketLog.entries(issue.key).length, Math.floor(now / CLOCK_MS)]) : '';
		if (signature === this.detailShown) {
			return;
		}
		this.detailShown = signature;
		// A repaint of the same issue (a chat moved on) keeps the place the user scrolled to.
		const scrollTop = this.detailKey === issue?.key ? this.detail.querySelector('.scroll')?.scrollTop ?? 0 : 0;
		this.detailKey = issue?.key;
		this.detailStore.clear();
		clearNode(this.detail);
		if (!issue) {
			append(this.detail, $('p.volt-fleet-issue-detail-empty')).textContent = localize('voltFleetIssues.pick', "Pick an issue to see where it stands.");
			return;
		}
		const provider = issue.ref.provider;
		const store = this.detailStore;
		const head = append(this.detail, $('.head'));
		head.appendChild(trackerIcon(provider));
		append(head, $('span.key')).textContent = issue.label;
		const place = issuePlace(issue);
		if (place) {
			const where = append(head, $('span.place'));
			where.textContent = place.label;
			where.title = place.label;
		}
		append(head, $('span.spacer'));
		createFleetIconButton(head, store, Codicon.history, localize('voltFleetIssues.viewContext', "View Context"), () => this.open(issue, 'context'));
		createFleetIconButton(head, store, Codicon.screenFull, localize('voltFleetIssues.openAsPage', "Open as Page"), () => this.open(issue), 'Enter');
		createFleetIconButton(head, store, Codicon.linkExternal, localize('voltFleetIssues.openIn', "Open in {0}", VOLT_TICKET_PROVIDER_LABELS[provider]), () => void this.opener.open(URI.parse(issue.url), { openExternal: true }));
		createFleetIconButton(head, store, Codicon.close, localize('voltFleetIssues.closeDetails', "Close Details"), () => {
			this.toggleDetails();
			this.focus();
		}, 'Space');

		const scroll = append(this.detail, $('.scroll'));
		append(scroll, $('h3.title')).textContent = issue.title;
		if (connection?.problem) {
			append(scroll, $('p.problem')).textContent = connection.problem;
		}
		if (statuses?.length) {
			this.appendStatusPills(scroll, store, issue, statuses);
		}
		appendIssueProgress(scroll, store, issue, this.actions, {
			picked: this.pickedStep, compact: true, onPick: stage => {
				this.pickedStep = stage;
				this.paintDetail();
			}
		});
		appendIssueActions(scroll, store, issue, this.actions);
		this.appendWorkSummary(scroll, store, issue);
		const live = !!machine && isLiveMachine(machine.state);
		appendIssueProperties(scroll, store, issue, this.actions, machine && {
			label: machineLabel(machine),
			detail: [live ? describeMachine(machine, now) : machineStateLabel(machine.state), machine.region].filter(Boolean).join(' · '),
			live,
			...(live ? { open: () => void this.machines.openMachine(machine.id) } : {}),
		});
		scroll.appendChild(this.detailBody.element);
		this.detailBody.show(issue);
		// What it is part of, and its sub-issues (or an epic's issues), each one a click from an agent.
		scroll.appendChild(this.detailChildren.element);
		this.detailChildren.show(issue);
		this.detailChildren.layout();
		// The issue above, its agents and pull requests below: a rule across the whole panel.
		append(scroll, $('.volt-fleet-issue-divider')).setAttribute('role', 'separator');
		scroll.appendChild(this.detailWork.element);
		this.detailWork.show(issue);
		this.detailWork.layout();
		scroll.scrollTop = scrollTop;
	}

	/**
	 * What the agents did on the issue, in short: how many worked on it, what they decided and touched,
	 * the newest line one of them recorded, and the way into the full history (the page's work panel).
	 * Left out while nothing has happened on the issue.
	 */
	private appendWorkSummary(parent: HTMLElement, store: DisposableStore, issue: IFleetIssue): void {
		const entries = this.ticketLog.entries(issue.key);
		const agents = issue.chats.length;
		const prs = issue.pullRequests.length;
		if (!agents && !prs && !entries.length) {
			return;
		}
		const decisions = entries.filter(entry => entry.kind === 'decision').length;
		const files = new Set(entries.flatMap(entry => entry.files ?? [])).size;
		const parts = [
			agents && (agents === 1 ? localize('voltFleetIssues.work.oneAgent', "1 agent") : localize('voltFleetIssues.work.agents', "{0} agents", agents)),
			prs && (prs === 1 ? localize('voltFleetIssues.work.onePr', "1 pull request") : localize('voltFleetIssues.work.prs', "{0} pull requests", prs)),
			decisions && (decisions === 1 ? localize('voltFleetIssues.work.oneDecision', "1 decision") : localize('voltFleetIssues.work.decisions', "{0} decisions", decisions)),
			files && (files === 1 ? localize('voltFleetIssues.work.oneFile', "1 file") : localize('voltFleetIssues.work.files', "{0} files", files)),
		].filter((part): part is string => !!part);
		const card = append(parent, $('.volt-fleet-issue-work-summary'));
		appendFleetSection(card, localize('voltFleetIssues.work', "Work"), parts.join(' \u00b7 '));
		const latest = [...entries].sort((a, b) => b.at - a.at)[0];
		if (latest) {
			const line = append(card, $('.latest'));
			line.appendChild(renderIcon(WORK_KIND_ICONS[latest.kind]));
			append(line, $('span.title')).textContent = latest.title;
			append(line, $('span.when')).textContent = fromNow(latest.at, true);
			setAgentTooltip(line, [latest.title, latest.detail].filter(Boolean).join('\n\n'));
		} else {
			append(card, $('p.none')).textContent = localize('voltFleetIssues.work.noneRecorded', "Nothing recorded yet. Agents record decisions as they work.");
		}
		const buttons = append(card, $('.actions'));
		const context = store.add(createVoltButton(buttons, 'secondary', { supportIcons: true }));
		context.label = `$(${Codicon.history.id}) ${localize('voltFleetIssues.work.viewContext', "View Context")}`;
		setAgentTooltip(context.element, localize('voltFleetIssues.work.viewContextTip', "Open the issue with every agent's decisions, steps and runs"));
		store.add(context.onDidClick(() => this.open(issue, 'context')));
		const artifacts = store.add(createVoltButton(buttons, 'secondary', { supportIcons: true }));
		artifacts.label = `$(${Codicon.files.id}) ${localize('voltFleetIssues.work.viewArtifacts', "Artifacts")}`;
		setAgentTooltip(artifacts.element, localize('voltFleetIssues.work.viewArtifactsTip', "Open the issue with its pull requests, code changes and media"));
		store.add(artifacts.onDidClick(() => this.open(issue, 'artifacts')));
	}

	/**
	 * The tracker's statuses for the panel's pills, the current one among them, in the tracker's order;
	 * undefined while they are read or when the issue's status cannot be changed from here.
	 */
	private statusPills(issue: IFleetIssue): readonly IVoltTrackerStatus[] | undefined {
		const tracker = issue.tracker;
		if (!tracker?.container || !this.actions.canSet(issue, 'status')) {
			return undefined;
		}
		const meta = this.trackers.knownContainerMeta(tracker.connectionId, tracker.container.id);
		if (!meta) {
			const id = `${tracker.connectionId}\n${tracker.container.id}`;
			if (!this.askedMeta.has(id)) {
				this.askedMeta.add(id);
				this.trackers.containerMeta(tracker.connectionId, tracker.container.id).then(() => !this._store.isDisposed && this.paintDetail(), () => undefined);
			}
			return undefined;
		}
		const ordered = [...meta.statuses].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
		const shown = ordered.slice(0, 5);
		const current = ordered.find(status => status.id === tracker.status.id);
		if (current && !shown.includes(current)) {
			shown[shown.length - 1] = current;
		}
		return shown;
	}

	/** The statuses as pills under the title, the current one pressed: one click moves the issue in its tracker. */
	private appendStatusPills(parent: HTMLElement, store: DisposableStore, issue: IFleetIssue, statuses: readonly IVoltTrackerStatus[]): void {
		const row = append(parent, $('.volt-fleet-status-pills'));
		// A mouse wheel turns the one row sideways when it runs past the panel.
		store.add(addDisposableListener(row, EventType.MOUSE_WHEEL, (e: WheelEvent) => {
			if (row.scrollWidth > row.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
				row.scrollLeft += e.deltaY;
				e.preventDefault();
			}
		}, { passive: false }));
		row.setAttribute('role', 'radiogroup');
		row.setAttribute('aria-label', localize('voltFleetIssues.statusPills', "Status in {0}", VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider]));
		for (const status of statuses) {
			const on = status.id === issue.tracker?.status.id;
			const pill = append(row, $('button.pill')) as HTMLButtonElement;
			pill.type = 'button';
			pill.setAttribute('role', 'radio');
			pill.setAttribute('aria-checked', String(on));
			pill.classList.toggle('on', on);
			pill.appendChild(statusMenuIcon(status.category, status.name));
			append(pill, $('span')).textContent = status.name;
			store.add(addDisposableListener(pill, EventType.CLICK, () => {
				if (!on) {
					void this.actions.setField([issue], 'status', status);
				}
			}));
		}
	}

	//#endregion

	//#region Actions

	/** Opens an issue by its reference (a link, a chat's ticket), also one the list does not have. */
	async openRef(target: IAgentTicketPageTarget): Promise<void> {
		const { ref, root, projectName } = target;
		const seq = ++this.askedSeq;
		try {
			await this.trackers.whenReady;
			const key = ticketKey(ref);
			const listed = this.issues.find(issue => issue.key === key);
			const summary = listed ? undefined : this.trackers.knownIssue(ref) ?? await (this.trackers.connectionFor(ref) ? this.trackers.readIssue(ref) : this.tickets.read(ref));
			// Another issue was opened while this one was read.
			if (this._store.isDisposed || seq !== this.askedSeq) {
				return;
			}
			if (summary) {
				this.asked = { summary, root, projectName };
			}
			const issue = listed ?? this.askedIssue(summary!.key);
			if (issue) {
				this.open(issue);
			}
		} catch (err) {
			if (!this._store.isDisposed && seq === this.askedSeq) {
				this.notifications.error(`${ticketLabel(ref)}: ${voltTicketErrorMessage(err)}`);
			}
		}
	}

	/** The issue opened by its reference, as it is now; it is on its page only, never in the list. */
	private askedIssue(key: string): IFleetIssue | undefined {
		if (this.asked?.summary.key !== key) {
			return undefined;
		}
		const { summary, root, projectName } = this.asked;
		const tracker = this.trackers.knownIssue(summary.ref);
		return fleetIssueFor({ summary: tracker ?? summary, tracker, root, projectName }, this.tickets, this.history, this.pullRequests);
	}

	/** Opens the issue on its own page in the tab, as Linear does; Esc comes back. With `tab`, its work panel opens there. */
	open(issue: IFleetIssue, tab?: SidePanelTab): void {
		this.askedSeq++;
		// A menu anchored to the list's bar would float over the page once the bar hides.
		this.filterMenu.clear();
		this.select(issue.key);
		this.root.classList.add('page-open');
		this.page.show(issue.key);
		if (tab) {
			this.page.revealPanel(tab);
		}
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
			if (issue && this.view === 'table') {
				this.table.reveal(issue.key);
			} else if (issue && !this.prefs.board) {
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
		const find = (key: string) => this.issues.find(issue => issue.key === key) ?? this.askedIssue(key);
		return {
			issue: key => find(key),
			position: key => ({ index: this.order.indexOf(key), total: this.order.length }),
			neighbors: key => { const at = this.order.indexOf(key); return at < 0 ? [] : [this.order[at - 1], this.order[at + 1]].filter((item): item is string => !!item); },
			step: delta => this.stepPage(delta),
			back: () => this.back(),
			backLabel: localize('voltFleetIssues.tracker', "Tracker"),
			showPlace: issue => {
				const place = issuePlace(issue);
				this.back();
				this.setPlace(place);
			},
		};
	}

	/** Narrows the list to one place (from the breadcrumb); undefined shows every place again. */
	private setPlace(place: { readonly id: string; readonly label: string } | undefined): void {
		this.setFilters({ places: place ? [place.id] : [] });
	}

	//#endregion

	//#region Keyboard

	private focusedIssue(): IFleetIssue | undefined {
		if (this.page.visible) {
			const key = this.page.currentKey;
			return key ? this.issues.find(issue => issue.key === key) ?? this.askedIssue(key) : undefined;
		}
		if (this.view === 'table') {
			return this.table.focusedIssue() ?? this.selected();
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
		if (this.view === 'table') {
			return this.table.selectedIssues();
		}
		return this.tree.getSelection().flatMap(row => row?.kind === 'issue' ? [row.issue] : []);
	}

	/**
	 * Where a field's picker drops down when a key opens it: the field in the side panel when it shows,
	 * else the focused row (its cell in the table). Nothing on the issue page, which has its own fields.
	 */
	private fieldAnchor(field: 'status' | 'priority' | 'assignee' | 'labels'): HTMLElement | undefined {
		if (this.page.visible) {
			return undefined;
		}
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the focused row and its cells are drawn by the list widgets
		const inPanel = this.detail.offsetWidth > 0 ? this.detail.querySelector<HTMLElement>(`.volt-fleet-issue-prop-button[data-prop="${field}"]`) : null;
		if (inPanel) {
			return inPanel;
		}
		if (this.view === 'table') {
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- the list widget's focused row
			const row = this.table.element.querySelector<HTMLElement>('.monaco-list-row.focused');
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- the cell the table renderer drew
			return row?.querySelector<HTMLElement>(`.volt-fit-cell.col-${field}`) ?? row ?? undefined;
		}
		const host = this.view === 'board' ? this.boardHost : this.treeHost;
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the list widget's focused row
		return host.querySelector<HTMLElement>('.monaco-list-row.focused') ?? undefined;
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
		if (target?.closest('.volt-fleet-issue-composer') || (target && this.detailWork.element.contains(target))) {
			return;
		}
		const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || !!target?.isContentEditable;
		const mod = isMacintosh ? e.metaKey : e.ctrlKey;
		const key = e.key.toLowerCase();
		if (mod && key === 'b') {
			EventHelper.stop(e, true);
			this.setView(this.prefs.board ? 'table' : 'board');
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
			case 'f':
				if (this.page.visible) {
					return;
				}
				return run(() => this.showFilterMenu(this.filterBar.filterButton));
			case 'c': return run(() => this.runCommand('create'));
			case '?':
				return run(() => this.showShortcuts(this.page.visible ? this.root : this.keysButton));
			case 'Escape':
				if (this.filter) {
					return run(() => {
						this.search.value = '';
					});
				}
				if (this.narrowed && !this.page.visible) {
					return run(() => this.clearFilters());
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
			case 'status': void this.actions.pickStatus(targets, this.fieldAnchor('status')); break;
			case 'priority': void this.actions.pickPriority(targets, this.fieldAnchor('priority')); break;
			case 'assignee': void this.actions.pickAssignee(targets, this.fieldAnchor('assignee')); break;
			case 'assignToMe': this.actions.assignToMe(targets); break;
			case 'labels': void this.actions.pickLabels(targets, this.fieldAnchor('labels')); break;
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
		if (this.view === 'table') {
			this.table.move(step);
			return;
		}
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

	/** The two-step create box over the tab (see {@link AgentFleetIssueComposer}); C or New Issue opens it. */
	private openComposer(): void {
		if (this.composer.value) {
			this.composer.value.focus();
			return;
		}
		this.filterMenu.clear();
		const composer = this.instantiationService.createInstance(AgentFleetIssueComposer, this.root, (created: IFleetIssueCreated) => {
			this.composer.clear();
			this.onCreated(created);
		}, () => {
			this.composer.clear();
			this.focus();
		});
		this.composer.value = composer;
		composer.focus();
	}

	/** After a create: the new issue is picked, its agent started if asked, and a toast offers Open and Undo. */
	private onCreated({ issue, startAgent, canDelete }: IFleetIssueCreated): void {
		this.selectedKey = ticketKey(issue.ref);
		this.refresh();
		if (startAgent) {
			void this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, { ref: issue.ref, draft: true });
		}
		const open = () => {
			const shown = this.issues.find(item => item.key === ticketKey(issue.ref));
			if (shown) {
				this.open(shown);
			} else {
				void this.opener.open(URI.parse(issue.url), { openExternal: true });
			}
		};
		// Undo deletes what was just made; a tracker that can only close (GitHub) gets no Undo, and
		// neither does an issue an agent was already started on.
		const undo = canDelete && !startAgent ? () => {
			this.trackers.deleteIssue(issue.ref, 'user').then(() => this.refresh(), err => this.notifications.error(`${issue.label}: ${voltTicketErrorMessage(err)}`));
		} : undefined;
		this.showToast(localize('voltFleetIssues.added', "Added \u201c{0}\u201d", issue.title), open, undo);
		this.focus();
	}

	/** A note at the bottom right of the tab for a few seconds, with its actions. */
	private showToast(message: string, open: () => void, undo: (() => void) | undefined): void {
		const store = new DisposableStore();
		this.toast.value = store;
		const toast = append(this.root, $('.volt-fleet-issues-toast'));
		toast.setAttribute('role', 'status');
		store.add(toDisposable(() => toast.remove()));
		toast.appendChild(renderIcon(Codicon.passFilled));
		const text = append(toast, $('span.message'));
		text.textContent = message;
		text.title = message;
		const action = (label: string, icon: ThemeIcon | undefined, run: () => void) => {
			const button = append(toast, $('button.action')) as HTMLButtonElement;
			button.type = 'button';
			if (icon) {
				button.appendChild(renderIcon(icon));
			}
			append(button, $('span')).textContent = label;
			store.add(addDisposableListener(button, EventType.CLICK, () => {
				this.toast.clear();
				run();
			}));
		};
		action(localize('voltFleetIssues.toastOpen', "Open"), undefined, open);
		if (undo) {
			action(localize('voltFleetIssues.toastUndo', "Undo"), Codicon.discard, undo);
		}
		let timer = getWindow(this.root).setTimeout(() => this.toast.clear(), 8000);
		store.add(addDisposableListener(toast, EventType.MOUSE_ENTER, () => getWindow(this.root).clearTimeout(timer)));
		store.add(addDisposableListener(toast, EventType.MOUSE_LEAVE, () => { timer = getWindow(this.root).setTimeout(() => this.toast.clear(), 4000); }));
		store.add(toDisposable(() => getWindow(this.root).clearTimeout(timer)));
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

