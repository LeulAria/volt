/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import '../media/agentTicketPage.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { MarkdownRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/markdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Orientation, Sash } from '../../../../../base/browser/ui/sash/sash.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { VoltPrState } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IVoltTicket, IVoltTicketSummary, ticketKey, ticketLabel, ticketUrl, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorMessage, VoltTicketState } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { AgentSessionStatus, IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { ITicketProgress, TicketStepState, TICKET_ACTIVITY_RANK, TicketActivity, ticketActivity, ticketProgress, TicketStage } from '../../common/agentTickets.js';
import { visibleLinks } from '../../common/agentPullRequests.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { AgentEditorInput, OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { AgentPullRequestView } from '../pullRequests/agentPullRequestView.js';
import { AgentPullRequestEditorInput } from '../pullRequests/agentPullRequestEditorInput.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { SPIN_OFF_CHAT_COMMAND_ID, START_TICKET_CHAT_COMMAND_ID, ticketStateIcon } from './agentTicketActions.js';
import { AGENT_TICKET_PAGE_EDITOR_ID, AgentTicketPageInput, IAgentTicketPageTarget } from './agentTicketPageInput.js';
import { IAgentTicketService } from './agentTicketService.js';
import { changeIssues } from './agentIssueChangeNotice.js';
import { AgentIssueCommentBox } from './agentIssueCommentBox.js';
import { AgentIssueFields } from './agentIssueFields.js';
import { AgentIssueNavigator } from './agentIssueNavigator.js';
import { AgentIssueView } from './agentIssueView.js';
import { renderTrackerOnboarding } from './agentTrackerOnboarding.js';
import { CREATE_TICKET_BRANCH_COMMAND_ID, IAgentTrackerService, IIssueScope, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, PICK_TRACKER_CONTAINERS_COMMAND_ID, START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';
import { IVoltTrackerIssue, IVoltTrackerIssueDetail } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { AgentFleetIssuePage } from './agentFleetIssuePage.js';
import { AgentFleetIssueActions, fleetIssueFor, IFleetIssue } from './agentFleetIssueModel.js';

const ROW_HEIGHT = 44;
/** The tickets pane's width: dragged on its edge, kept per profile. */
const LEFT_WIDTH_KEY = 'volt.ticketPage.ticketsWidth';
const LEFT_DEFAULT_WIDTH = 280;
const LEFT_MIN_WIDTH = 200;
const LEFT_MAX_WIDTH = 560;
const PR_ROW_HEIGHT = 30;
/** A view's title bar, as in VS Code. */
const PANE_HEADER_HEIGHT = 35;

function stateClass(state: VoltTicketState | undefined): string {
	return `volt-ticket-state-${state ?? 'open'}`;
}

function stateWord(state: VoltTicketState): string {
	switch (state) {
		case 'started': return localize('voltTicket.page.started', "In progress");
		case 'done': return localize('voltTicket.page.done', "Done");
		case 'canceled': return localize('voltTicket.page.canceled', "Canceled");
		default: return localize('voltTicket.page.open', "Open");
	}
}

function activityLabel(activity: TicketActivity): string {
	switch (activity) {
		case 'needsYou': return localize('voltTicket.activity.needsYou', "Needs you");
		case 'review': return localize('voltTicket.activity.review', "Reply to read");
		case 'working': return localize('voltTicket.activity.working', "Working");
		case 'idle': return localize('voltTicket.activity.idle', "Idle");
		default: return '';
	}
}

/** A row action (unlink, open): drawn on hover and focus, its click kept from the list. */
function rowAction(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, label: string, run: () => void): void {
	const el = append(parent, $('span.volt-ticket-page-row-action'));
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
}

//#region Tickets (left): every ticket, one list, the ones waiting on you first

interface ITicketRow {
	readonly ticket: IVoltTicketSummary;
	readonly root?: URI;
	readonly projectName?: string;
	readonly where: string;
	readonly chats: number;
	readonly activity: TicketActivity;
}

class TicketDelegate implements IListVirtualDelegate<ITicketRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return TicketRenderer.TEMPLATE_ID;
	}
}

interface ITicketTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly title: HTMLElement;
	readonly detail: HTMLElement;
	readonly signal: HTMLElement;
}

/** A ticket: its state, number and title, then where it lives and when it changed; whose turn on the right. */
class TicketRenderer implements IListRenderer<ITicketRow, ITicketTemplate> {
	static readonly TEMPLATE_ID = 'voltTicketPageTicket';
	readonly templateId = TicketRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): ITicketTemplate {
		const row = append(container, $('.volt-ticket-page-row.kind-ticket'));
		const icon = append(row, $('span.volt-ticket-page-row-icon'));
		const copy = append(row, $('.volt-ticket-page-row-copy'));
		const line = append(copy, $('.volt-ticket-page-row-line'));
		const label = append(line, $('span.volt-ticket-page-row-label'));
		const title = append(line, $('span.volt-ticket-page-row-title'));
		const detail = append(copy, $('span.volt-ticket-page-row-detail'));
		const signal = append(row, $('span.volt-ticket-page-signal'));
		return { icon, label, title, detail, signal };
	}

	renderElement(row: ITicketRow, _index: number, t: ITicketTemplate): void {
		t.icon.className = `volt-ticket-page-row-icon ${stateClass(row.ticket.state)}`;
		t.icon.replaceChildren(renderIcon(ticketStateIcon(row.ticket.state)));
		t.label.textContent = row.ticket.label;
		t.title.textContent = row.ticket.title;
		const activity = activityLabel(row.activity);
		t.detail.textContent = [activity && row.activity !== 'idle' ? activity : '', row.where, row.ticket.updatedAt ? fromNow(row.ticket.updatedAt, true) : ''].filter(Boolean).join(' \u00b7 ');
		t.signal.className = `volt-ticket-page-signal activity-${row.activity}`;
		t.signal.replaceChildren();
		if (row.activity === 'working') {
			t.signal.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
		} else if (row.activity === 'needsYou' || row.activity === 'review') {
			t.signal.textContent = '\u25cf';
		}
	}

	disposeTemplate(): void { }
}

//#endregion

function pullRequestIcon(state: VoltPrState | undefined): ThemeIcon {
	return state === 'merged' ? Codicon.gitMerge : state === 'closed' ? Codicon.gitPullRequestClosed : state === 'draft' ? Codicon.gitPullRequestDraft : Codicon.gitPullRequest;
}

//#region Chats (right)

interface IChatRow {
	readonly id: string;
	readonly title: string;
	readonly status: AgentSessionStatus;
	readonly needsYou: boolean;
	readonly detail: string;
}

interface IChatActions {
	goTo(row: IChatRow): void;
	unlink(row: IChatRow): void;
}

interface IChatTemplate {
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly detail: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

class ChatDelegate implements IListVirtualDelegate<IChatRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return ChatRenderer.TEMPLATE_ID;
	}
}

function chatStatusIcon(row: IChatRow): ThemeIcon {
	if (row.needsYou) {
		return Codicon.bellDot;
	}
	switch (row.status) {
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'error': return Codicon.error;
		case 'done': return Codicon.check;
		case 'cancelled':
		case 'interrupted': return Codicon.debugStop;
		default: return Codicon.commentDiscussion;
	}
}

/** A chat on the ticket: whether it needs the user or is working, its title, model, branch and age; Unlink on hover. */
class ChatRenderer implements IListRenderer<IChatRow, IChatTemplate> {
	static readonly TEMPLATE_ID = 'voltTicketPageChat';
	readonly templateId = ChatRenderer.TEMPLATE_ID;

	constructor(private readonly actions: IChatActions) { }

	renderTemplate(container: HTMLElement): IChatTemplate {
		const row = append(container, $('.volt-ticket-page-row'));
		const icon = append(row, $('span.volt-ticket-page-row-icon'));
		const copy = append(row, $('.volt-ticket-page-row-copy'));
		const title = append(append(copy, $('.volt-ticket-page-row-line')), $('span.volt-ticket-page-row-title'));
		const detail = append(copy, $('span.volt-ticket-page-row-detail'));
		const actions = append(row, $('.volt-ticket-page-row-actions'));
		return { icon, title, detail, actions, store: new DisposableStore() };
	}

	renderElement(row: IChatRow, _index: number, t: IChatTemplate): void {
		t.store.clear();
		t.icon.className = `volt-ticket-page-row-icon volt-ticket-chat-${row.needsYou ? 'needsYou' : row.status}`;
		t.icon.replaceChildren(renderIcon(chatStatusIcon(row)));
		t.title.textContent = row.title;
		t.detail.textContent = row.detail;
		clearNode(t.actions);
		rowAction(t.actions, t.store, Codicon.arrowRight, localize('voltTicket.page.goToChat', "Go to Chat"), () => this.actions.goTo(row));
		rowAction(t.actions, t.store, Codicon.close, localize('voltTicket.page.unlinkChat', "Unlink from Ticket"), () => this.actions.unlink(row));
	}

	disposeElement(_row: IChatRow, _index: number, t: IChatTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: IChatTemplate): void {
		t.store.dispose();
	}
}

//#endregion

//#region Pull requests (right)

interface IPullRequestRow {
	readonly key: string;
	readonly number: number;
	readonly title: string;
	readonly state: VoltPrState | undefined;
	readonly chatId: string;
	readonly target: { readonly host: string; readonly owner: string; readonly name: string; readonly number: number };
}

interface IPullRequestTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
}

class PullRequestDelegate implements IListVirtualDelegate<IPullRequestRow> {
	getHeight(): number {
		return PR_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return PullRequestRenderer.TEMPLATE_ID;
	}
}

class PullRequestRenderer implements IListRenderer<IPullRequestRow, IPullRequestTemplate> {
	static readonly TEMPLATE_ID = 'voltTicketPagePullRequest';
	readonly templateId = PullRequestRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IPullRequestTemplate {
		const row = append(container, $('.volt-ticket-page-row.compact'));
		const icon = append(row, $('span.volt-ticket-page-row-icon'));
		const label = append(row, $('span.volt-ticket-page-row-title'));
		return { icon, label };
	}

	renderElement(row: IPullRequestRow, _index: number, t: IPullRequestTemplate): void {
		t.icon.className = `volt-ticket-page-row-icon volt-ticket-pr-${row.state ?? 'open'}`;
		t.icon.replaceChildren(renderIcon(pullRequestIcon(row.state)));
		t.label.textContent = `#${row.number} ${row.title}`;
	}

	disposeTemplate(): void { }
}

//#endregion

/** Something that happened to the ticket in Volt, told in the timeline between the tracker's comments. */
interface ITimelineEvent {
	readonly at: number;
	readonly icon: ThemeIcon;
	readonly text: string;
	readonly chatId?: string;
	readonly chatTitle?: string;
	readonly pr?: IPullRequestRow;
	/** A pull request Volt has no chat for: opened where it lives. */
	readonly url?: string;
}

/**
 * The ticket page, built like a VS Code editor between two views. Left: every ticket, the ones
 * that need you first (Symphony's "orange means it is your turn"). Middle: the ticket as one
 * timeline, the tracker's description and comments woven with what happened in Volt (chats
 * started, linked, spun off; pull requests opened). Right: its details, its chats (link, unlink,
 * start) and the pull requests those chats opened, so the ticket is the hub of its work.
 */
export class AgentTicketPage extends EditorPane {

	static readonly ID = AGENT_TICKET_PAGE_EDITOR_ID;

	private rootEl!: HTMLElement;
	private ticketsHost!: HTMLElement;
	private ticketsCount!: HTMLElement;
	private ticketsList!: WorkbenchList<ITicketRow>;
	private rightEl!: HTMLElement;
	private detailsEl!: HTMLElement;
	private chatsHost!: HTMLElement;
	private chatsCount!: HTMLElement;
	private chatsEmpty!: HTMLElement;
	private chatsList!: WorkbenchList<IChatRow>;
	private prsSection!: HTMLElement;
	private prsHost!: HTMLElement;
	private prsCount!: HTMLElement;
	private prsList!: WorkbenchList<IPullRequestRow>;
	private docEl!: HTMLElement;
	private leftEl!: HTMLElement;
	private leftSash!: Sash;
	private leftWidth = LEFT_DEFAULT_WIDTH;
	private workEl!: HTMLElement;
	private chatView!: HTMLElement;
	private chatHost!: HTMLElement;
	private prView!: HTMLElement;
	/** The pull request shown in the page (Volt's PR view, as on the Pull Requests page). */
	private pr: AgentPullRequestView | undefined;
	private prRow: IPullRequestRow | undefined;
	private readonly prInput = this._register(new MutableDisposable<AgentPullRequestEditorInput>());
	/** The chat shown in the page (the live chat editor, embedded like the PR Deep Dive's). */
	private chat: AgentEditor | undefined;
	private chatSessionId: string | undefined;
	private chatBinding = 0;
	private readonly chatStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly chatInputListener = this._register(new MutableDisposable());
	private scroll!: DomScrollableElement;
	private dimension: Dimension | undefined;
	private ticketRows: ITicketRow[] = [];
	/** The ticket on screen, drawn by the same issue view as Fleet's Issues tab. */
	private issueHost!: HTMLElement;
	private issuePage!: AgentFleetIssuePage;
	private chatRows: IChatRow[] = [];
	private prRows: IPullRequestRow[] = [];

	private target: IAgentTicketPageTarget | undefined;
	/** The navigator (tracker tabs and the tracker's hierarchy) and what it has picked. */
	private navigator!: AgentIssueNavigator;
	private scope: IIssueScope | undefined;
	/** The middle while no ticket is open: the picked place's issues, or Volt's own ranked list. */
	private browseEl!: HTMLElement;
	private issueViewHost!: HTMLElement;
	private issueView!: AgentIssueView;
	private voltListEl!: HTMLElement;
	private onboardEl!: HTMLElement;
	private readonly onboardStore = this._register(new DisposableStore());
	private fieldsEl!: HTMLElement;
	private fields!: AgentIssueFields;
	private commentBox: AgentIssueCommentBox | undefined;
	private commentHost: HTMLElement | undefined;
	/** Full reads by ticket key: a ticket seen before shows at once while it is read again. */
	private readonly reads = new Map<string, IVoltTicket>();
	private readonly problems = new Map<string, string>();
	private readonly readThisVisit = new Set<string>();
	private readSeq = 0;
	private readonly docStore = this._register(new DisposableStore());
	private readonly inputListener = this._register(new MutableDisposable());
	private readonly markdownRenderer: MarkdownRenderer;
	/** Chats and links change in bursts (a turn streams): one repaint per burst. */
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paintAll(false), 120));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
	) {
		super(AgentTicketPage.ID, group, telemetryService, themeService, storageService);
		this.markdownRenderer = this.instantiationService.createInstance(MarkdownRenderer, {});
		this._register(this.tickets.onDidChange(() => this.repaint.schedule()));
		this._register(this.history.onDidChange(() => this.repaint.schedule()));
		this._register(this.pullRequests.onDidChange(() => this.repaint.schedule()));
		// A status picked in Details, a card dragged on the board, an agent's tool call: one source, every view follows.
		this._register(this.trackers.onDidChangeIssues(keys => {
			const target = this.target;
			if (target && keys.includes(ticketKey(target.ref))) {
				const known = this.trackers.issue(target.ref).value;
				if (known) {
					this.reads.set(known.key, known);
				}
				this.repaint.schedule();
			}
		}));
		this._register(this.trackers.onDidRecordChange(() => this.repaint.schedule()));
		this._register(this.trackers.onDidChangeConnections(() => this.syncOnboarding()));
	}

	protected createEditor(parent: HTMLElement): void {
		this.rootEl = append(parent, $('.volt-customize-root.volt-ticket-page'));

		// Left: every ticket, its width dragged on its edge (VS Code's sash; double-click resets it).
		const left = this.leftEl = append(this.rootEl, $('.volt-ticket-page-pane.left'));
		this.leftWidth = this.storageService.getNumber(LEFT_WIDTH_KEY, StorageScope.PROFILE, LEFT_DEFAULT_WIDTH);
		left.style.width = `${this.leftWidth}px`;
		const sash = this.leftSash = this._register(new Sash(this.rootEl, { getVerticalSashLeft: () => this.leftWidth }, { orientation: Orientation.VERTICAL }));
		let startWidth = this.leftWidth;
		this._register(sash.onDidStart(() => startWidth = this.leftWidth));
		this._register(sash.onDidChange(e => this.setLeftWidth(startWidth + e.currentX - e.startX)));
		this._register(sash.onDidReset(() => {
			this.setLeftWidth(LEFT_DEFAULT_WIDTH);
			this.storageService.remove(LEFT_WIDTH_KEY, StorageScope.PROFILE);
		}));
		this._register(sash.onDidEnd(() => this.storageService.store(LEFT_WIDTH_KEY, this.leftWidth, StorageScope.PROFILE, StorageTarget.USER)));
		const leftHead = append(left, $('.volt-ticket-page-pane-header'));
		append(leftHead, $('span.title')).textContent = localize('voltTicket.page.issues', "Issues");
		append(leftHead, $('span.count'));
		this.headerAction(leftHead, Codicon.plug, localize('voltTicket.page.integrations', "Connect and Manage Issue Trackers"), () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID));
		this.headerAction(leftHead, Codicon.listSelection, localize('voltTicket.page.choose', "Choose What to Show"), () => void this.commands.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, this.scope?.connectionId));
		this.headerAction(leftHead, Codicon.refresh, localize('voltTicket.page.refreshNav', "Refresh"), () => {
			this.navigator.refreshAll();
			void this.tickets.projectTickets(true).then(() => this.paintTickets(), () => undefined);
		});
		this.navigator = this._register(this.instantiationService.createInstance(AgentIssueNavigator, left));
		this._register(this.navigator.onDidChangeScope(scope => this.setScope(scope)));

		// The middle while no ticket is open: the picked place's issues (list or board), or Volt's own ranked list.
		this.browseEl = append(this.rootEl, $('.volt-ticket-page-browse'));
		this.issueViewHost = append(this.browseEl, $('.volt-ticket-page-issues'));
		this.issueView = this._register(this.instantiationService.createInstance(AgentIssueView, this.issueViewHost));
		this._register(this.issueView.onDidOpenIssue(e => this.show({ ref: e.ref })));
		this.voltListEl = append(this.browseEl, $('.volt-ticket-page-volt'));
		const voltHead = append(this.voltListEl, $('.volt-ticket-page-pane-header'));
		append(voltHead, $('span.title')).textContent = localize('voltTicket.page.inVolt', "In Volt");
		this.ticketsCount = append(voltHead, $('span.count'));
		this.ticketsHost = append(this.voltListEl, $('.volt-ticket-page-list'));
		// Nothing connected: one calm place to connect a tracker, in place of the whole explorer.
		this.onboardEl = append(this.rootEl, $('.volt-ticket-page-onboard'));
		// Back to the list from a ticket: Escape outside inputs and menus, or Alt+Left.
		this._register(addDisposableListener(this.rootEl, EventType.KEY_DOWN, e => {
			if (!this.target || this.target.detailOnly || this.chatSessionId || this.prRow || e.defaultPrevented) {
				return;
			}
			const inField = isHTMLElement(e.target) && !!e.target.closest('input, textarea, [contenteditable="true"], .monaco-inputbox');
			if ((e.key === 'Escape' && !inField) || (e.key === 'ArrowLeft' && e.altKey)) {
				EventHelper.stop(e, true);
				this.browse();
			}
		}));
		this.ticketsList = this._register(this.instantiationService.createInstance(WorkbenchList<ITicketRow>, 'VoltTicketPageTickets', this.ticketsHost, new TicketDelegate(), [new TicketRenderer()], {
			identityProvider: { getId: (row: ITicketRow) => row.ticket.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTicket.page.ticketsAria', "Tickets"),
				getAriaLabel: (row: ITicketRow) => [`${row.ticket.label} ${row.ticket.title}`, row.ticket.stateName, activityLabel(row.activity), row.where].filter(Boolean).join(', '),
			},
			keyboardNavigationLabelProvider: {
				getKeyboardNavigationLabel: (row: ITicketRow) => `${row.ticket.label} ${row.ticket.title}`,
			},
		}));
		this._register(this.ticketsList.onDidOpen(e => {
			const row = e.element;
			if (row) {
				this.show({ ref: row.ticket.ref, ...(row.root ? { root: row.root } : {}), ...(row.projectName ? { projectName: row.projectName } : {}) });
			}
		}));

		// Right of the tree: the ticket (middle and right panes), or one of its chats in their place.
		this.workEl = append(this.rootEl, $('.volt-ticket-page-work'));
		this.chatView = append(this.rootEl, $('.volt-ticket-page-chat'));
		// No bar of its own: the title bar's trail names the ticket and the chat, and its ticket crumb leads back.
		this.chatHost = append(this.chatView, $('.volt-ticket-page-chat-host'));
		this.prView = append(this.rootEl, $('.volt-ticket-page-pr.volt-pr-editor'));
		for (const view of [this.chatView, this.prView]) {
			this._register(addDisposableListener(view, EventType.KEY_DOWN, e => {
				if (e.key === 'Escape' && e.altKey) {
					EventHelper.stop(e, true);
					this.closeChat();
					this.closePullRequest();
				}
			}));
		}

		// Middle: the ticket.
		const center = append(this.workEl, $('.volt-ticket-page-center'));
		this.docEl = $('.volt-ticket-page-detail');
		this.scroll = this._register(createAgentScrollable(this.docEl));
		append(center, this.scroll.getDomNode()).classList.add('volt-ticket-page-scroll');

		// Right: details, chats, pull requests.
		this.rightEl = append(this.workEl, $('.volt-ticket-page-pane.right'));
		const detailsHead = append(this.rightEl, $('.volt-ticket-page-pane-header'));
		append(detailsHead, $('span.title')).textContent = localize('voltTicket.page.details', "Details");
		this.fieldsEl = append(this.rightEl, $('.volt-ticket-page-details.fields'));
		this.fields = this._register(this.instantiationService.createInstance(AgentIssueFields, this.fieldsEl));
		this.detailsEl = append(this.rightEl, $('.volt-ticket-page-details'));

		const chatsHead = append(this.rightEl, $('.volt-ticket-page-pane-header.section'));
		append(chatsHead, $('span.title')).textContent = localize('voltTicket.page.chats', "Chats");
		this.chatsCount = append(chatsHead, $('span.count'));
		this.headerAction(chatsHead, Codicon.link, localize('voltTicket.page.linkChats', "Link Chats to Ticket"), () => void this.linkChats());
		this.headerAction(chatsHead, Codicon.add, localize('voltTicket.page.newChat', "Start Agent on Ticket"), () => this.startChat());
		this.chatsHost = append(this.rightEl, $('.volt-ticket-page-list'));
		this.chatsList = this._register(this.instantiationService.createInstance(WorkbenchList<IChatRow>, 'VoltTicketPageChats', this.chatsHost, new ChatDelegate(), [new ChatRenderer({ goTo: row => this.goToChat(row.id), unlink: row => this.unlinkChat(row) })], {
			identityProvider: { getId: (row: IChatRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTicket.page.chatsAria', "Chats on this ticket"),
				getAriaLabel: (row: IChatRow) => `${row.title}, ${row.detail}`,
			},
		}));
		// A chat here goes to its own thread; Show Here on its menu opens it inside the page instead.
		this._register(this.chatsList.onDidOpen(e => e.element && this.goToChat(e.element.id)));
		this._register(this.chatsList.onContextMenu(e => e.element && this.chatMenu(e.element, isHTMLElement(e.anchor) ? e.anchor : this.chatsHost)));
		this.chatsEmpty = append(this.rightEl, $('.volt-ticket-page-pane-empty'));
		append(this.chatsEmpty, $('span')).textContent = localize('voltTicket.page.noChats', "No agent works on this ticket yet.");
		const emptyActions = append(this.chatsEmpty, $('.volt-ticket-page-empty-actions'));
		const startEmpty = this._register(createVoltButton(emptyActions, 'secondary', { supportIcons: true }));
		startEmpty.label = localize('voltTicket.page.startChatIcon', "$(add) Start Agent");
		this._register(startEmpty.onDidClick(() => this.startChat()));
		const linkEmpty = this._register(createVoltButton(emptyActions, 'ghost', { supportIcons: true }));
		linkEmpty.label = localize('voltTicket.page.linkChatIcon', "$(link) Link Chat");
		this._register(linkEmpty.onDidClick(() => void this.linkChats()));

		this.prsSection = append(this.rightEl, $('.volt-ticket-page-prs'));
		const prsHead = append(this.prsSection, $('.volt-ticket-page-pane-header.section'));
		append(prsHead, $('span.title')).textContent = localize('voltTicket.page.prs', "Pull Requests");
		this.prsCount = append(prsHead, $('span.count'));
		this.prsHost = append(this.prsSection, $('.volt-ticket-page-list'));
		this.prsList = this._register(this.instantiationService.createInstance(WorkbenchList<IPullRequestRow>, 'VoltTicketPagePullRequests', this.prsHost, new PullRequestDelegate(), [new PullRequestRenderer()], {
			identityProvider: { getId: (row: IPullRequestRow) => row.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTicket.page.prsAria', "Pull requests of this ticket's chats"),
				getAriaLabel: (row: IPullRequestRow) => `#${row.number} ${row.title}`,
			},
		}));
		this._register(this.prsList.onDidOpen(e => e.element && this.openPullRequest(e.element)));
		this._register(this.prsList.onContextMenu(e => e.element && this.prMenu(e.element, isHTMLElement(e.anchor) ? e.anchor : this.prsHost)));
		this.createIssuePage();
	}

	/** The ticket on screen as an issue view sees it: the fullest read Volt has, its chats and their pull requests. */
	private issueFor(key: string): IFleetIssue | undefined {
		const target = this.target;
		if (!target || ticketKey(target.ref) !== key) {
			return undefined;
		}
		const row = this.ticketRows.find(item => item.ticket.key === key);
		const tracker = this.trackers.connectionFor(target.ref) ? this.trackers.issue(target.ref).value : undefined;
		const linked = this.tickets.sessionsFor(key).map(id => this.tickets.ticketOf(id)?.snapshot).find(snapshot => !!snapshot);
		const summary = tracker ?? this.reads.get(key) ?? row?.ticket ?? linked ?? {
			key, ref: target.ref, label: ticketLabel(target.ref), title: '', url: ticketUrl(target.ref), state: 'open' as const, stateName: '', assignees: [], labels: [],
		};
		const root = target.root ?? row?.root;
		const projectName = target.projectName ?? row?.projectName;
		return fleetIssueFor({ summary, ...(tracker ? { tracker: tracker as IVoltTrackerIssue } : {}), ...(root ? { root } : {}), ...(projectName ? { projectName } : {}) }, this.tickets, this.history, this.pullRequests);
	}

	private createIssuePage(): void {
		this.issueHost = append(this.rootEl, $('.volt-ticket-page-issue.volt-fleet-issues'));
		const actions = this.instantiationService.createInstance(AgentFleetIssueActions, { openIssue: (issue: IFleetIssue) => this.show({ ref: issue.ref }) });
		this.issuePage = this._register(this.instantiationService.createInstance(AgentFleetIssuePage, this.issueHost, {
			issue: key => this.issueFor(key),
			position: () => ({ index: -1, total: 0 }),
			neighbors: () => [],
			step: () => undefined,
			back: () => this.browse(),
			backLabel: localize('voltTicket.page.issues', "Issues"),
			showPlace: () => this.browse(),
		}, actions));
	}

	private headerAction(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => void): void {
		const button = append(parent, $('button.volt-ticket-page-pane-action')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		this._register(addDisposableListener(button, EventType.CLICK, () => run()));
	}

	override async setInput(input: AgentTicketPageInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.inputListener.value = input.onDidChangeTarget(() => input.target ? this.show(input.target, false) : this.browse(false));
		this.syncOnboarding();
		if (input.target) {
			this.show(input.target, false);
		} else {
			this.browse(false);
		}
		void this.tickets.projectTickets().then(() => this.paintTickets(), () => undefined);
	}

	override clearInput(): void {
		this.inputListener.clear();
		super.clearInput();
	}

	/** Shows a ticket: what was read before at once, then a fresh read from the tracker. */
	private show(target: IAgentTicketPageTarget, updateInput = true): void {
		const changed = !this.target || ticketKey(this.target.ref) !== ticketKey(target.ref);
		this.target = target;
		// From a ticket's group in the chat sidebar: the ticket alone, the sidebar beside it is the list.
		this.rootEl.classList.toggle('detail-only', !!target.detailOnly);
		this.rootEl.classList.remove('browsing');
		this.issueView.setActive(ticketKey(target.ref));
		// What the list already knows of the issue shows at once, before the full read.
		const known = this.trackers.issue(target.ref).value;
		if (known && !this.reads.has(known.key)) {
			this.reads.set(known.key, known);
		}
		if (this.dimension) {
			this.layout(this.dimension);
		}
		if (updateInput && this.input instanceof AgentTicketPageInput && (!this.input.target || ticketKey(this.input.target.ref) !== ticketKey(target.ref))) {
			// The tab's name and what a restart reopens follow; the change comes back here as a no-op.
			this.input.setTarget(target);
		}
		if (this.chatSessionId) {
			this.closeChat(false);
		}
		this.closePullRequest(false);
		this.rootEl.classList.add('issue-open');
		this.issuePage.show(ticketKey(target.ref));
		this.paintAll(changed);
		void this.read(false);
	}

	private async read(force: boolean): Promise<void> {
		const target = this.target;
		if (!target) {
			return;
		}
		const key = ticketKey(target.ref);
		if (!force && this.readThisVisit.has(key)) {
			return;
		}
		const seq = ++this.readSeq;
		try {
			// Through the tracker's connection when there is one (the fuller issue); a public issue reads without.
			this.reads.set(key, this.trackers.connectionFor(target.ref) ? await this.trackers.readIssue(target.ref, force) : await this.tickets.read(target.ref));
			this.problems.delete(key);
			this.readThisVisit.add(key);
		} catch (err) {
			this.problems.set(key, voltTicketErrorMessage(err));
		}
		if (seq === this.readSeq && this.target && ticketKey(this.target.ref) === key) {
			this.paintAll(false);
		}
	}

	/** Back to the list: the ticket closes and the place picked on the left shows again, where it was left. */
	private browse(updateInput = true): void {
		this.target = undefined;
		if (this.chatSessionId) {
			this.closeChat(false);
		}
		this.closePullRequest(false);
		this.rootEl.classList.remove('detail-only', 'issue-open');
		this.issuePage.hide();
		this.rootEl.classList.add('browsing');
		if (updateInput && this.input instanceof AgentTicketPageInput && this.input.target) {
			this.input.setTarget(undefined);
		}
		this.setScope(this.navigator.scope);
		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.syncTrail();
		if (this.scope?.kind === 'volt') {
			this.ticketsList.domFocus();
		} else {
			this.issueView.focus();
		}
	}

	private setScope(scope: IIssueScope | undefined): void {
		this.scope = scope;
		const volt = scope?.kind === 'volt';
		this.voltListEl.style.display = volt ? '' : 'none';
		this.issueViewHost.style.display = volt ? 'none' : '';
		this.issueView.setScope(volt ? undefined : scope);
		if (volt) {
			this.paintTickets();
		}
		if (this.dimension) {
			this.layout(this.dimension);
		}
		this.syncTrail();
	}

	private syncOnboarding(): void {
		if (!this.rootEl) {
			return;
		}
		void this.trackers.whenReady.then(() => {
			const none = this.trackers.connections.length === 0 && !this.target;
			if (none === this.rootEl.classList.contains('onboarding')) {
				return;
			}
			this.rootEl.classList.toggle('onboarding', none);
			this.onboardStore.clear();
			clearNode(this.onboardEl);
			if (none) {
				renderTrackerOnboarding(this.onboardEl, this.onboardStore, this.instantiationService);
			} else if (this.dimension) {
				this.layout(this.dimension);
			}
		});
	}

	private paintAll(scrollTop: boolean): void {
		if (this.target && this.issuePage?.visible) {
			this.issuePage.paint();
		}
		this.paintTickets();
		this.paintChats();
		this.paintPullRequests();
		this.paintDetails();
		this.paintDoc();
		if (scrollTop) {
			this.scroll.setScrollPosition({ scrollTop: 0 });
		}
		this.syncTrail();
	}

	/**
	 * The title bar's trail: Tickets (to Fleet's Tickets tab) \u203a the ticket \u203a the chat open in the page.
	 * The ticket's crumb leads back to it from the chat.
	 */
	private syncTrail(): void {
		if (!(this.input instanceof AgentTicketPageInput)) {
			return;
		}
		const summary = this.current()?.summary;
		const ticket = summary ? `${summary.label} ${summary.title}` : this.target ? this.target.ref.id : '';
		const short = ticket.length > 56 ? `${ticket.slice(0, 55).trimEnd()}\u2026` : ticket;
		const crumbs: { label: string; run?: () => void }[] = [];
		// Where the list is: the place picked on the left. From a ticket it leads back there.
		if (this.scope && !this.target?.detailOnly) {
			const place = [...this.scope.trail, this.scope.label].join(' \u203a ');
			crumbs.push(this.target ? { label: place, run: () => this.browse() } : { label: place });
		}
		if (short) {
			crumbs.push(this.chatSessionId ? { label: short, run: () => this.closeChat() } : this.prRow ? { label: short, run: () => this.closePullRequest() } : { label: short });
		}
		if (this.prRow) {
			const pr = `#${this.prRow.number} ${this.prRow.title}`;
			crumbs.push({ label: pr.length > 48 ? `${pr.slice(0, 47).trimEnd()}\u2026` : pr });
		}
		if (this.chatSessionId) {
			const title = this.history.get(this.chatSessionId)?.title || localize('voltTicket.untitled', "Untitled chat");
			// A chat started from the ticket is named after it: the crumb would say the ticket twice.
			const named = summary && title.trim() === `${summary.label} ${summary.title}`.trim() ? localize('voltTicket.chat.crumb', "Chat") : title;
			crumbs.push({ label: named.length > 48 ? `${named.slice(0, 47).trimEnd()}\u2026` : named });
		}
		this.input.setTrail(crumbs, this.target && !this.target.detailOnly ? () => this.browse() : undefined);
	}

	//#region Data

	private chatsOf(key: string): IAgentSessionMeta[] {
		return this.tickets.sessionsFor(key).map(id => this.history.get(id)).filter((meta): meta is IAgentSessionMeta => !!meta && !meta.archived);
	}

	private activityOf(key: string): TicketActivity {
		return ticketActivity(this.chatsOf(key).map(meta => ({ status: meta.status, attention: meta.attention, unread: meta.unread, turnCount: meta.turnCount })));
	}

	private current(): { readonly key: string; readonly ticket?: IVoltTicket; readonly summary?: IVoltTicketSummary } | undefined {
		if (!this.target) {
			return undefined;
		}
		const key = ticketKey(this.target.ref);
		const ticket = this.reads.get(key);
		return { key, ticket, summary: ticket ?? this.ticketRows.find(row => row.ticket.key === key)?.ticket };
	}

	//#endregion

	//#region Left: tickets

	private paintTickets(): void {
		if (!this.ticketsList) {
			return;
		}
		const rows: ITicketRow[] = [];
		const seen = new Set<string>();
		for (const project of this.tickets.knownProjectTickets) {
			for (const ticket of project.tickets) {
				if (seen.has(ticket.key)) {
					continue;
				}
				seen.add(ticket.key);
				rows.push({
					ticket,
					root: project.root,
					projectName: project.projectName,
					where: project.source ? `${project.source} \u00b7 ${project.projectName}` : project.projectName,
					chats: this.chatsOf(ticket.key).length,
					activity: this.activityOf(ticket.key),
				});
			}
		}
		// The ticket on screen is listed even when it is closed or from another list.
		const current = this.current();
		if (current?.summary && this.target && !seen.has(current.key)) {
			rows.push({
				ticket: current.summary,
				...(this.target.root ? { root: this.target.root } : {}),
				...(this.target.projectName ? { projectName: this.target.projectName } : {}),
				where: this.target.projectName ?? VOLT_TICKET_PROVIDER_LABELS[current.summary.ref.provider],
				chats: this.chatsOf(current.key).length,
				activity: this.activityOf(current.key),
			});
		}
		// Whose turn it is first, then the ones being worked on, then by when they last changed.
		rows.sort((a, b) => TICKET_ACTIVITY_RANK[a.activity] - TICKET_ACTIVITY_RANK[b.activity] || (b.ticket.updatedAt ?? 0) - (a.ticket.updatedAt ?? 0));
		this.ticketRows = rows;
		this.ticketsCount.textContent = rows.length ? String(rows.length) : '';
		this.layoutLists();
		this.ticketsList.splice(0, this.ticketsList.length, rows);
		// The ticket on screen stays selected, whether the ticket, one of its chats or a PR is shown.
		const selected = current ? rows.findIndex(row => row.ticket.key === current.key) : -1;
		if (selected >= 0) {
			this.ticketsList.setSelection([selected]);
			this.ticketsList.setFocus([selected]);
		}
	}

	//#endregion

	//#region Right: details, chats, pull requests

	private paintDetails(): void {
		if (!this.detailsEl) {
			return;
		}
		clearNode(this.detailsEl);
		const current = this.current();
		const ticket = current?.ticket;
		// A connected tracker's issue is edited in place; without a connection it is only shown.
		const editable = !!this.target && !!this.trackers.connectionFor(this.target.ref);
		this.fieldsEl.style.display = editable ? '' : 'none';
		this.detailsEl.style.display = editable ? 'none' : '';
		if (editable) {
			const chats = this.chatsOf(current?.key ?? '');
			const branches = [...new Set(chats.map(meta => meta.worktreeBranch).filter((branch): branch is string => !!branch))];
			const root = this.target!.root;
			const ref = this.target!.ref;
			this.fields.setIssue(ref, addRow => {
				if (branches.length || ticket?.branchName) {
					addRow(branches.length > 1 ? localize('voltTicket.page.branches', "Branches") : localize('voltTicket.page.branch', "Branch"), cell => {
						for (const branch of branches.length ? branches : [ticket!.branchName!]) {
							const code = append(cell, $('code.volt-ticket-page-branch')) as HTMLElement;
							code.textContent = branch;
							setAgentTooltip(code, localize('voltTicket.page.copyBranch', "Copy branch name"));
							code.addEventListener('click', () => void this.clipboardService.writeText(branch));
						}
					});
				}
				if (!branches.length) {
					addRow(localize('voltTicket.page.branch', "Branch"), cell => {
						const make = append(cell, $('a.volt-ticket-page-link')) as HTMLAnchorElement;
						make.textContent = localize('voltTicket.page.createBranch', "Create Branch");
						make.tabIndex = 0;
						make.role = 'button';
						const run = () => void this.commands.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref, ...(root ? { root } : {}) });
						make.addEventListener('click', run);
						make.addEventListener('keydown', e => (e.key === 'Enter' || e.key === ' ') && run());
					});
				}
				if (this.target?.projectName) {
					addRow(localize('voltTicket.page.project', "Project"), cell => cell.textContent = this.target!.projectName!);
				}
			});
			return;
		}
		this.fields.setIssue(undefined);
		const prop = (label: string, fill: (cell: HTMLElement) => void) => {
			const row = append(this.detailsEl, $('.volt-ticket-page-prop'));
			append(row, $('span.key')).textContent = label;
			fill(append(row, $('span.value')));
		};
		const summary = current?.summary;
		if (summary) {
			prop(localize('voltTicket.page.status', "Status"), cell => {
				const pill = append(cell, $(`span.volt-ticket-page-state.small.${stateClass(summary.state)}`));
				pill.appendChild(renderIcon(ticketStateIcon(summary.state)));
				append(pill, $('span')).textContent = summary.stateName || stateWord(summary.state);
			});
		}
		prop(localize('voltTicket.page.assignees', "Assignees"), cell => {
			const people = ticket?.assignees ?? summary?.assignees ?? [];
			cell.textContent = people.length ? people.join(', ') : localize('voltTicket.page.none', "No one");
			cell.classList.toggle('muted', !people.length);
		});
		prop(localize('voltTicket.page.labels', "Labels"), cell => {
			const labels = ticket?.labels ?? summary?.labels ?? [];
			if (!labels.length) {
				cell.textContent = localize('voltTicket.page.noLabels', "None");
				cell.classList.add('muted');
			}
			for (const label of labels) {
				append(cell, $('span.volt-ticket-page-label')).textContent = label;
			}
		});
		if (ticket?.parent) {
			prop(localize('voltTicket.page.parent', "Part of"), cell => cell.textContent = `${ticket.parent!.label} ${ticket.parent!.title}`);
		}
		// Where the work happens: the branches of its chats (the tracker's suggestion before there are any).
		const branches = [...new Set(this.chatsOf(current?.key ?? '').map(meta => meta.worktreeBranch).filter((branch): branch is string => !!branch))];
		const suggested = ticket?.branchName;
		if (branches.length || suggested) {
			prop(branches.length > 1 ? localize('voltTicket.page.branches', "Branches") : localize('voltTicket.page.branch', "Branch"), cell => {
				for (const branch of branches.length ? branches : [suggested!]) {
					const code = append(cell, $('code.volt-ticket-page-branch')) as HTMLElement;
					code.textContent = branch;
					setAgentTooltip(code, localize('voltTicket.page.copyBranch', "Copy branch name"));
					this.docStore.add(addDisposableListener(code, EventType.CLICK, () => void this.clipboardService.writeText(branch)));
				}
			});
		}
		if (this.target?.projectName) {
			prop(localize('voltTicket.page.project', "Project"), cell => cell.textContent = this.target!.projectName!);
		}
	}

	private paintChats(): void {
		if (!this.chatsList || !this.target) {
			return;
		}
		const key = ticketKey(this.target.ref);
		const rows = this.chatsOf(key).map((meta): IChatRow => {
			const needsYou = !!meta.attention;
			const state = needsYou ? localize('voltTicket.page.chatNeedsYou', "Needs you")
				: meta.status === 'running' ? localize('voltTicket.page.working', "Working")
					: meta.status === 'error' ? localize('voltTicket.page.failed', "Failed")
						: meta.unread && meta.turnCount ? localize('voltTicket.page.unread', "Reply to read")
							: !meta.turnCount ? localize('voltTicket.page.draft', "Draft") : '';
			return {
				id: meta.id,
				title: meta.title || localize('voltTicket.untitled', "Untitled chat"),
				status: meta.status,
				needsYou,
				detail: [state, meta.model, meta.worktreeBranch, fromNow(meta.updatedAt, true)].filter(Boolean).join(' \u00b7 '),
			};
		}).sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || Number(b.status === 'running') - Number(a.status === 'running'));
		this.chatRows = rows;
		this.chatsCount.textContent = rows.length ? String(rows.length) : '';
		this.chatsEmpty.style.display = rows.length ? 'none' : '';
		this.chatsHost.style.display = rows.length ? '' : 'none';
		this.layoutLists();
		this.chatsList.splice(0, this.chatsList.length, rows);
	}

	private pullRequestsOf(key: string): IPullRequestRow[] {
		const rows: IPullRequestRow[] = [];
		const seen = new Set<string>();
		for (const meta of this.chatsOf(key)) {
			for (const link of visibleLinks(this.pullRequests.links(meta.id))) {
				if (!seen.has(link.key)) {
					seen.add(link.key);
					rows.push({
						key: link.key,
						number: link.number,
						title: link.snapshot?.title ?? link.url,
						state: link.snapshot?.state,
						chatId: meta.id,
						target: { host: link.repo.host, owner: link.repo.owner, name: link.repo.name, number: link.number },
					});
				}
			}
		}
		return rows;
	}

	private paintPullRequests(): void {
		if (!this.prsList || !this.target) {
			return;
		}
		const rows = this.pullRequestsOf(ticketKey(this.target.ref));
		this.prRows = rows;
		this.prsCount.textContent = rows.length ? String(rows.length) : '';
		this.prsSection.style.display = rows.length ? '' : 'none';
		this.layoutLists();
		this.prsList.splice(0, this.prsList.length, rows);
	}

	/** Shows a pull request where the ticket was: Volt's full PR view (summary, code, timeline, checks, Deep Dive). */
	private openPullRequest(row: IPullRequestRow): void {
		if (this.chatSessionId) {
			this.closeChat(false);
		}
		this.pr ??= this._register(this.instantiationService.createInstance(AgentPullRequestView, this.prView));
		const input = this.instantiationService.createInstance(AgentPullRequestEditorInput, { kind: 'pr', repo: { host: row.target.host, owner: row.target.owner, name: row.target.name }, number: row.number }, row.chatId);
		this.pr.setInput(input);
		this.prInput.value = input;
		this.prRow = row;
		this.rootEl.classList.add('pr-open');
		this.pr.setVisible(true);
		this.syncTrail();
		this.paintTickets();
		this.pr.focus();
	}

	/** Opens the pull request in the window's own PR tab (the PR view's every tool, the page left behind). */
	private openPullRequestTab(row: IPullRequestRow): void {
		void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, row.target, row.chatId);
	}

	private closePullRequest(repaint = true): void {
		if (!this.prRow) {
			return;
		}
		this.prRow = undefined;
		this.rootEl.classList.remove('pr-open');
		this.pr?.setVisible(false);
		this.pr?.setInput(undefined);
		this.prInput.clear();
		this.syncTrail();
		if (repaint) {
			this.paintTickets();
		}
	}

	//#endregion

	//#region Middle: the ticket

	private paintDoc(): void {
		if (!this.docEl) {
			return;
		}
		this.docStore.clear();
		clearNode(this.docEl);
		const current = this.current();
		const target = this.target;
		if (!current || !target) {
			return;
		}
		const { ticket, summary } = current;
		const problem = this.problems.get(current.key);
		const doc = append(this.docEl, $('.volt-ticket-page-doc'));

		// Where it lives, with the page's quiet actions on the right of the same line.
		const top = append(doc, $('.volt-ticket-page-crumbs'));
		top.appendChild(renderIcon(Codicon.issues));
		append(top, $('span.where')).textContent = [VOLT_TICKET_PROVIDER_LABELS[target.ref.provider], target.ref.scope ?? target.ref.host].filter(Boolean).join(' \u00b7 ');
		const tools = append(top, $('.volt-ticket-page-tools'));
		const detail = this.detailOf(ticket);
		const done = detail && detail.status.category !== 'done' && detail.status.category !== 'canceled' ? detail.transitions.find(status => status.category === 'done') : undefined;
		if (done && this.trackers.connectionFor(target.ref)) {
			// The tracker's own done status, one click: optimistic, and nothing is deleted.
			this.tool(tools, Codicon.check, localize('voltTicket.page.markDone', "Move to {0} in {1}", done.name, VOLT_TICKET_PROVIDER_LABELS[target.ref.provider]),
				() => void changeIssues(this.trackers, this.notificationService, [{ ref: target.ref, label: ticketLabel(target.ref), change: { statusId: done.id } }]));
		}
		this.tool(tools, Codicon.linkExternal, localize('voltTicket.page.openTracker', "Open in {0}", VOLT_TICKET_PROVIDER_LABELS[target.ref.provider]), () => summary?.url && void this.openerService.open(URI.parse(summary.url), { openExternal: true }));
		this.tool(tools, Codicon.copy, localize('voltTicket.page.copyLink', "Copy Link"), () => summary?.url && void this.clipboardService.writeText(summary.url));
		this.tool(tools, Codicon.refresh, localize('voltTicket.page.refresh', "Read Again"), () => void this.read(true));

		const title = append(doc, $('h1.volt-ticket-page-title'));
		append(title, $('span')).textContent = summary?.title ?? '';
		append(title, $('span.number')).textContent = summary?.label ?? target.ref.id;

		const meta = append(doc, $('.volt-ticket-page-meta'));
		if (summary) {
			const pill = append(meta, $(`span.volt-ticket-page-state.${stateClass(summary.state)}`));
			pill.appendChild(renderIcon(ticketStateIcon(summary.state)));
			append(pill, $('span')).textContent = summary.stateName || stateWord(summary.state);
		}
		const opened = ticket?.author ? (ticket.createdAt ? localize('voltTicket.page.opened', "{0} opened this {1}", ticket.author, fromNow(ticket.createdAt, true, true)) : ticket.author) : '';
		const comments = ticket ? (ticket.commentCount === 1 ? localize('voltTicket.page.oneComment', "1 comment") : localize('voltTicket.page.comments', "{0} comments", ticket.commentCount)) : '';
		append(meta, $('span.volt-ticket-page-meta-text')).textContent = [opened, comments].filter(Boolean).join(' \u00b7 ');

		// Done or not: where the work stands, from its chats, their pull requests and the tracker.
		if (summary) {
			const prs = this.pullRequestsOf(current.key);
			const progress = ticketProgress({ state: summary.state, chats: this.chatsOf(current.key).length, pullRequests: prs.map(pr => pr.state ?? 'open') });
			const box = append(doc, $(`.volt-ticket-page-progress.stage-${progress.stage}`));
			const head = append(box, $('.volt-ticket-page-progress-head'));
			append(head, $('span.label')).textContent = localize('voltTicket.progress.title', "Progress");
			append(head, $('span.volt-ticket-page-progress-text')).textContent = this.progressText(progress.stage, prs);
			const track = append(box, $('.volt-ticket-page-progress-track'));
			track.setAttribute('role', 'list');
			track.setAttribute('aria-label', localize('voltTicket.progress.aria', "Progress"));
			const names: Record<ITicketProgress['steps'][number]['id'], string> = {
				chat: localize('voltTicket.progress.chat', "Chat"),
				pullRequest: localize('voltTicket.progress.pr', "Pull request"),
				merged: localize('voltTicket.progress.merged', "Merged"),
				closed: localize('voltTicket.progress.closed', "Closed"),
			};
			const stateWords: Record<TicketStepState, string> = {
				done: localize('voltTicket.progress.stepDone', "done"),
				current: localize('voltTicket.progress.stepCurrent', "current"),
				todo: localize('voltTicket.progress.stepTodo', "to do"),
			};
			for (const step of progress.steps) {
				const item = append(track, $(`.volt-ticket-page-step.${step.state}`));
				item.setAttribute('role', 'listitem');
				item.setAttribute('aria-label', `${names[step.id]}, ${stateWords[step.state]}`);
				append(item, $('span.bar'));
				const label = append(item, $('span.name'));
				if (step.state === 'done') {
					label.appendChild(renderIcon(Codicon.check));
				}
				append(label, $('span')).textContent = names[step.id];
			}
		}

		// The two things you do here: start the work, or tie a chat that already does it.
		const actions = append(doc, $('.volt-ticket-page-actions'));
		const start = this.docStore.add(createVoltButton(actions, 'primary', { supportIcons: true }));
		const sessions = this.chatsOf(current.key);
		const newest = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)[0];
		// With a session on the ticket the first thing to do is go to it; another agent is one click over.
		start.label = !newest ? localize('voltTicket.page.startAgent', "$(play) Start Agent")
			: newest.status === 'running' || newest.attention ? localize('voltTicket.page.openAgent', "$(comment-discussion) Open Agent")
				: localize('voltTicket.page.resumeAgent', "$(debug-continue) Resume Agent");
		start.element.classList.add('compact');
		setAgentTooltip(start.element, localize('voltTicket.page.startChatTip', "A new chat on this ticket, in its project, told the ticket"));
		this.docStore.add(start.onDidClick(() => newest ? this.goToChat(newest.id) : this.startChat()));
		if (newest) {
			const another = this.docStore.add(createVoltButton(actions, 'secondary', { supportIcons: true }));
			another.label = localize('voltTicket.page.startAnother', "$(add) Start Another Agent");
			another.element.classList.add('compact');
			this.docStore.add(another.onDidClick(() => this.startChat()));
		}
		const link = this.docStore.add(createVoltButton(actions, 'secondary', { supportIcons: true }));
		link.label = localize('voltTicket.page.linkChat', "$(link) Link Chat");
		link.element.classList.add('compact');
		setAgentTooltip(link.element, localize('voltTicket.page.linkChatTip', "Tie chats that already work on this to the ticket"));
		this.docStore.add(link.onDidClick(() => void this.linkChats()));

		// Your turn: the chat waiting on you, one click away (Symphony's orange).
		const waiting = this.chatsOf(current.key).find(chat => chat.attention) ?? this.chatsOf(current.key).find(chat => chat.unread && chat.turnCount && chat.status !== 'running');
		if (waiting) {
			const banner = append(doc, $(`.volt-ticket-page-turn${waiting.attention ? '.needs-you' : ''}`));
			banner.appendChild(renderIcon(waiting.attention ? Codicon.bellDot : Codicon.mailRead));
			append(banner, $('span')).textContent = waiting.attention
				? localize('voltTicket.page.turnNeeds', "\u201c{0}\u201d is waiting on you", waiting.title)
				: localize('voltTicket.page.turnReply', "\u201c{0}\u201d finished with a reply you have not read", waiting.title);
			const go = this.docStore.add(createVoltButton(banner, 'secondary'));
			go.label = localize('voltTicket.page.openChat', "Open Chat");
			go.element.classList.add('compact');
			this.docStore.add(go.onDidClick(() => void this.openChat(waiting.id)));
		}

		if (problem && !ticket) {
			const box = append(doc, $('.volt-ticket-page-problem'));
			box.appendChild(renderIcon(Codicon.warning));
			append(box, $('span')).textContent = problem;
			this.scroll.scanDomNode();
			return;
		}
		if (!ticket) {
			append(doc, $('.volt-ticket-page-loading')).textContent = localize('voltTicket.page.loading', "Reading the ticket\u2026");
			this.scroll.scanDomNode();
			return;
		}

		// One timeline: the description, then the tracker's comments and Volt's events by time.
		const timeline = append(doc, $('.volt-ticket-page-timeline'));
		this.card(timeline, ticket.author ?? '', ticket.createdAt, ticket.body || localize('voltTicket.page.noDescription', "_No description._"), true, ticket.author);
		type Item = { readonly at: number; readonly comment?: IVoltTicket['comments'][number]; readonly event?: ITimelineEvent };
		const items: Item[] = [
			...ticket.comments.map(comment => ({ at: comment.at, comment })),
			...this.events(current.key).map(event => ({ at: event.at, event })),
			...this.trackerEvents(current.key, detail).map(event => ({ at: event.at, event })),
		].sort((a, b) => a.at - b.at);
		if (ticket.commentCount > ticket.comments.length) {
			append(timeline, $('.volt-ticket-page-event.muted')).textContent = localize('voltTicket.page.earlier', "{0} earlier comments are on the tracker", ticket.commentCount - ticket.comments.length);
		}
		for (const item of items) {
			if (item.comment) {
				this.card(timeline, item.comment.author, item.comment.at || undefined, item.comment.body, false, ticket.author);
			} else if (item.event) {
				this.event(timeline, item.event);
			}
		}
		if (!items.length) {
			append(timeline, $('.volt-ticket-page-event.muted')).textContent = localize('voltTicket.page.quiet', "No comments or agents yet. Start an agent to begin the work.");
		}
		// One long-lived comment box, moved under each repaint's timeline so a draft survives it.
		if (this.trackers.connectionFor(target.ref)) {
			this.commentHost ??= $('.volt-ticket-page-comment');
			if (!this.commentBox) {
				this.commentBox = this._register(this.instantiationService.createInstance(AgentIssueCommentBox, this.commentHost));
				this._register(this.commentBox.onDidPost(() => void this.read(true)));
			}
			doc.appendChild(this.commentHost);
			this.commentBox.setIssue(target.ref);
		}
		this.scroll.scanDomNode();
	}

	private detailOf(ticket: IVoltTicket | undefined): IVoltTrackerIssueDetail | undefined {
		return ticket && 'transitions' in ticket && 'status' in ticket ? ticket as IVoltTrackerIssueDetail : undefined;
	}

	/** What the tracker itself recorded (status moves, pull requests linked there) and what Volt changed on it. */
	private trackerEvents(key: string, detail: IVoltTrackerIssueDetail | undefined): ITimelineEvent[] {
		const events: ITimelineEvent[] = [];
		for (const activity of detail?.activity ?? []) {
			events.push({ at: activity.at, icon: Codicon.arrowRight, text: [activity.actor, activity.text].filter(Boolean).join(' ') });
		}
		const mine = new Set(this.prRows.map(row => `${row.target.owner}/${row.target.name}/${row.number}`.toLowerCase()));
		for (const pr of detail?.pullRequests ?? []) {
			// A pull request one of the ticket's chats opened is already told with its chat.
			const match = /([\w.-]+\/[\w.-]+)\/(?:pull|-\/merge_requests|pull-requests)\/(\d+)/.exec(pr.url);
			if (match && mine.has(`${match[1]}/${match[2]}`.toLowerCase())) {
				continue;
			}
			events.push({ at: detail?.updatedAt ?? 0, icon: pullRequestIcon(pr.state === 'merged' ? 'merged' : pr.state === 'closed' ? 'closed' : pr.state === 'draft' ? 'draft' : 'open'), text: localize('voltTicket.event.trackerPr', "pull request {0} {1} is linked on the ticket", pr.label ?? '', pr.title ?? pr.url), url: pr.url });
		}
		const who = { user: localize('voltTicket.event.you', "You"), agent: localize('voltTicket.event.agent', "An agent"), automation: localize('voltTicket.event.rule', "Your automation rule") };
		for (const change of this.trackers.recentChanges) {
			if (change.ticketKey === key) {
				events.push({ at: change.at, icon: change.failed ? Codicon.warning : Codicon.edit, text: change.failed ? localize('voltTicket.event.changeFailed', "{0} tried: {1}. {2}", who[change.source], change.what, change.failed) : `${who[change.source]}: ${change.what}` });
			}
		}
		return events;
	}

	/** What happened in Volt: chats started or linked on the ticket, spun off, and the pull requests they opened. */
	private events(key: string): ITimelineEvent[] {
		const events: ITimelineEvent[] = [];
		for (const meta of this.chatsOf(key)) {
			const link = this.tickets.ticketOf(meta.id);
			if (link) {
				const from = link.from ? this.history.get(link.from)?.title : undefined;
				events.push({
					at: link.linkedAt || meta.createdAt,
					icon: link.source === 'inherited' ? Codicon.repoForked : link.source === 'agent' ? Codicon.robot : Codicon.commentDiscussion,
					text: link.source === 'inherited' && from ? localize('voltTicket.event.spunOff', "spun off from \u201c{0}\u201d", from)
						: link.source === 'agent' ? localize('voltTicket.event.agentLinked', "linked by its agent")
							: localize('voltTicket.event.linked', "linked to the ticket"),
					chatId: meta.id,
					chatTitle: meta.title,
				});
			}
			for (const pr of visibleLinks(this.pullRequests.links(meta.id))) {
				const row = this.prRows.find(item => item.key === pr.key);
				events.push({
					at: pr.snapshot?.createdAt ? Date.parse(String(pr.snapshot.createdAt)) || pr.linkedAt : pr.linkedAt,
					icon: Codicon.gitPullRequest,
					text: localize('voltTicket.event.pr', "opened pull request #{0} {1}", pr.number, pr.snapshot?.title ?? ''),
					chatId: meta.id,
					chatTitle: meta.title,
					...(row ? { pr: row } : {}),
				});
			}
		}
		return events;
	}

	private event(parent: HTMLElement, event: ITimelineEvent): void {
		const item = append(parent, $('.volt-ticket-page-tl.event'));
		append(append(item, $('.gutter')), $('span.dot')).appendChild(renderIcon(event.icon));
		const row = append(item, $('.volt-ticket-page-event'));
		const text = append(row, $('span.text'));
		if (event.chatId) {
			const chat = append(text, $('a.chat')) as HTMLAnchorElement;
			chat.textContent = event.chatTitle || localize('voltTicket.untitled', "Untitled chat");
			chat.tabIndex = 0;
			this.docStore.add(addDisposableListener(chat, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				void this.openChat(event.chatId!);
			}));
			append(text, $('span.what')).textContent = event.text;
		} else {
			text.textContent = event.text;
		}
		if (event.pr) {
			const pr = event.pr;
			const open = append(row, $('a.open')) as HTMLAnchorElement;
			open.textContent = localize('voltTicket.event.openPr', "Open");
			open.tabIndex = 0;
			this.docStore.add(addDisposableListener(open, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				this.openPullRequest(pr);
			}));
		}
		if (event.url) {
			const url = event.url;
			const open = append(row, $('a.open')) as HTMLAnchorElement;
			open.textContent = localize('voltTicket.event.openPr', "Open");
			open.tabIndex = 0;
			this.docStore.add(addDisposableListener(open, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				void this.openerService.open(URI.parse(url), { openExternal: true });
			}));
		}
		append(row, $('span.when')).textContent = event.at ? fromNow(event.at, true) : '';
	}

	/** A comment as an issue shows it: the author's avatar on the rail, then a card with who, when, and the text. */
	private card(parent: HTMLElement, author: string, at: number | undefined, body: string, description: boolean, opener: string | undefined): void {
		const item = append(parent, $('.volt-ticket-page-tl.comment'));
		this.avatar(append(item, $('.gutter')), author);
		const card = append(item, $(`.volt-ticket-page-card${description ? '.description' : ''}`));
		const head = append(card, $('.volt-ticket-page-card-head'));
		append(head, $('span.author')).textContent = author || localize('voltTicket.page.someone', "Someone");
		append(head, $('span.when')).textContent = [description ? localize('voltTicket.page.wrote', "opened this") : localize('voltTicket.page.commented', "commented"), at ? fromNow(at, true, true) : ''].filter(Boolean).join(' ');
		if (!description && opener && author === opener) {
			append(head, $('span.badge')).textContent = localize('voltTicket.page.authorBadge', "Author");
		}
		const content = append(card, $('.volt-ticket-page-card-body'));
		renderMarkdownInto(content, body, {
			markdownRenderer: this.markdownRenderer,
			store: this.docStore,
			blockState: {},
			onToggle: () => undefined,
			onScroll: () => this.scroll.scanDomNode(),
			instantiationService: this.instantiationService,
			languageService: this.languageService,
			onOpenUrl: url => void this.openerService.open(url),
		});
	}

	/** A GitHub author's picture (its initial until it loads, or when the tracker has none). */
	private avatar(parent: HTMLElement, author: string): void {
		const box = append(parent, $('span.volt-ticket-page-avatar'));
		box.textContent = (author || '?').slice(0, 1).toUpperCase();
		if (this.target?.ref.provider === 'github' && /^[A-Za-z0-9-]+$/.test(author)) {
			const img = $('img') as HTMLImageElement;
			img.alt = '';
			img.src = `https://${this.target.ref.host === 'github.com' ? 'github.com' : this.target.ref.host}/${author}.png?size=64`;
			this.docStore.add(addDisposableListener(img, 'load', () => box.replaceChildren(img)));
		}
	}

	private progressText(stage: TicketStage, prs: readonly IPullRequestRow[]): string {
		const open = prs.find(pr => pr.state === 'open' || pr.state === 'draft');
		switch (stage) {
			case 'todo': return localize('voltTicket.progress.todo', "Not started: no agent works on it");
			case 'working': return localize('voltTicket.progress.working', "In progress: no pull request yet");
			case 'review': return open ? localize('voltTicket.progress.review', "In review: #{0} is open", open.number) : localize('voltTicket.progress.reviewAny', "In review");
			case 'merged': return localize('voltTicket.progress.mergedText', "Merged: close the ticket when it is shipped");
			case 'done': return localize('voltTicket.progress.done', "Done");
		}
	}

	private tool(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => unknown): void {
		const button = append(parent, $('button.volt-ticket-page-pane-action')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		this.docStore.add(addDisposableListener(button, EventType.CLICK, () => void run()));
	}

	//#endregion

	//#region Actions

	private startChat(): void {
		const target = this.target;
		if (!target) {
			return;
		}
		const row = this.ticketRows.find(item => item.ticket.key === ticketKey(target.ref));
		const root = target.root ?? row?.root;
		const projectName = target.projectName ?? row?.projectName;
		if (root && projectName) {
			void this.commands.executeCommand(START_TICKET_CHAT_COMMAND_ID, { root, projectName, ref: target.ref });
		} else if (this.chatRows[0]) {
			// Not from a project's list: a new chat beside one of its chats, in that chat's project.
			void this.commands.executeCommand(SPIN_OFF_CHAT_COMMAND_ID, this.chatRows[0].id);
		} else {
			// From a tracker's own list: the project is the ticket's repository, the one remembered, or asked.
			void this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, { ref: target.ref });
		}
	}

	/** Picks chats to tie to the ticket: the project's recent chats first; one on another ticket says so. */
	private async linkChats(): Promise<void> {
		const target = this.target;
		if (!target) {
			return;
		}
		const key = ticketKey(target.ref);
		const linked = new Set(this.tickets.sessionsFor(key));
		const root = target.root?.fsPath ?? this.ticketRows.find(row => row.ticket.key === key)?.root?.fsPath;
		interface IChatPick extends IQuickPickItem { readonly id: string }
		const chats = this.history.list({ includeArchived: false, inWindow: true })
			.filter(meta => !linked.has(meta.id) && !meta.subagent && meta.turnCount > 0)
			.sort((a, b) => Number(!!root && b.workspaceFolder === root) - Number(!!root && a.workspaceFolder === root) || b.updatedAt - a.updatedAt)
			.slice(0, 200);
		const picks: IChatPick[] = chats.map(meta => {
			const other = this.tickets.ticketOf(meta.id)?.snapshot;
			return {
				id: meta.id,
				label: meta.title || localize('voltTicket.untitled', "Untitled chat"),
				description: [meta.workspaceLabel, meta.worktreeBranch].filter(Boolean).join(' \u00b7 '),
				detail: other ? localize('voltTicket.page.onOther', "On {0} {1}: linking moves it here", other.label, other.title) : fromNow(meta.updatedAt, true, true),
			};
		});
		const picked = await this.quickInputService.pick(picks, {
			canPickMany: true,
			title: localize('voltTicket.page.linkTitle', "Link Chats to {0}", this.current()?.summary?.label ?? target.ref.id),
			placeHolder: localize('voltTicket.page.linkPlaceholder', "Pick the chats that work on this ticket"),
			matchOnDescription: true,
		});
		if (!picked?.length) {
			return;
		}
		let failed: string | undefined;
		for (const pick of picked) {
			try {
				await this.tickets.link(pick.id, target.ref, 'user');
			} catch (err) {
				failed = voltTicketErrorMessage(err);
			}
		}
		if (failed) {
			this.notificationService.error(localize('voltTicket.page.linkFailed', "Some chats were not linked: {0}", failed));
		}
	}

	private unlinkChat(row: IChatRow): void {
		this.tickets.unlink(row.id);
	}

	private prMenu(row: IPullRequestRow, anchor: HTMLElement): void {
		type Pick = 'open' | 'tab' | 'chat';
		const item = (id: Pick, label: string, icon: ThemeIcon): IVoltMenuItem<Pick> => ({ id, label, icon, data: id });
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			ariaLabel: `#${row.number} ${row.title}`,
			width: 230,
			sections: [{ id: 'pr', items: [item('open', localize('voltTicket.pr.open', "Open Pull Request"), Codicon.gitPullRequest), item('tab', localize('voltTicket.pr.tab', "Open in Pull Request Tab"), Codicon.screenFull), item('chat', localize('voltTicket.pr.chat', "Open Its Chat"), Codicon.commentDiscussion)] }],
			onPick: picked => {
				switch (picked.data) {
					case 'open': this.openPullRequest(row); break;
					case 'tab': this.openPullRequestTab(row); break;
					case 'chat': void this.openChat(row.chatId); break;
				}
			},
		});
	}

	/** The chat's own thread, in the window's chat panel: the ticket page stays one Back away. */
	private goToChat(sessionId: string): void {
		void this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, sessionId);
	}

	private chatMenu(row: IChatRow, anchor: HTMLElement): void {
		type Pick = 'goTo' | 'here' | 'spinOff' | 'unlink';
		const item = (id: Pick, label: string, icon: ThemeIcon): IVoltMenuItem<Pick> => ({ id, label, icon, data: id });
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			ariaLabel: row.title,
			width: 220,
			sections: [
				{ id: 'chat', items: [item('goTo', localize('voltTicket.page.goToChat', "Go to Chat"), Codicon.arrowRight), item('here', localize('voltTicket.page.menuShowHere', "Show Here"), Codicon.commentDiscussion), item('spinOff', localize('voltTicket.page.menuSpinOff', "Spin Off from Chat"), Codicon.repoForked)] },
				{ id: 'link', items: [item('unlink', localize('voltTicket.page.unlinkChat', "Unlink from Ticket"), Codicon.close)] },
			],
			onPick: picked => {
				switch (picked.data) {
					case 'goTo': this.goToChat(row.id); break;
					case 'here': void this.openChat(row.id); break;
					case 'spinOff': void this.commands.executeCommand(SPIN_OFF_CHAT_COMMAND_ID, row.id); break;
					case 'unlink': this.unlinkChat(row); break;
				}
			},
		});
	}

	//#endregion

	//#region A chat in the page

	/**
	 * Shows a chat where the ticket was (the tree stays, to go to another ticket or chat): the live
	 * chat, composer and all, with a breadcrumb back to its ticket. Escape with Alt, the back arrow
	 * or the ticket's name returns; Open in Chat Panel takes the chat to the window's main panel.
	 */
	private async openChat(sessionId: string): Promise<void> {
		const seq = ++this.chatBinding;
		const editor = this.chat ?? this.createChat();
		this.chatSessionId = sessionId;
		this.closePullRequest(false);
		this.rootEl.classList.add('chat-open');
		this.syncTrail();
		// The chat's own input: never ours to dispose; a panel that opens the chat takes it over, and it comes back here after.
		const input = AgentEditorInput.acquire(sessionId, this.instantiationService);
		this.chatInputListener.value = input.onWillDispose(() => {
			if (this.chatSessionId === sessionId && this.chat === editor) {
				getWindow(this.rootEl).setTimeout(() => this.chatSessionId === sessionId && void this.openChat(sessionId), 0);
			}
		});
		try {
			await editor.setInput(input, { preserveFocus: true }, {}, CancellationToken.None);
		} catch {
			if (seq === this.chatBinding) {
				this.closeChat();
			}
			return;
		}
		if (seq !== this.chatBinding) {
			return;
		}
		editor.setVisible(true);
		this.layoutChat();
		this.paintTickets();
		editor.focus();
	}

	private createChat(): AgentEditor {
		const store = new DisposableStore();
		const editor = store.add(this.instantiationService.createInstance(AgentEditor, this.group));
		editor.create(this.chatHost);
		// The ticket decides where the chat works: its project and branch pickers stay out, the composer sits at the bottom.
		editor.setEmbeddedLayout({ bottomComposer: true, hideProjectPicker: true, hideBranchPicker: true, hideToolsStrip: true });
		store.add(toDisposable(() => {
			if (this.chat === editor) {
				this.chat = undefined;
			}
			this.chatHost.replaceChildren();
		}));
		this.chatStore.value = store;
		this.chat = editor;
		return editor;
	}

	/** Back to the ticket: the chat lets go of its input (it keeps running where it runs). */
	private closeChat(repaint = true): void {
		this.chatBinding++;
		this.chatSessionId = undefined;
		this.chatInputListener.clear();
		this.rootEl.classList.remove('chat-open');
		this.syncTrail();
		const editor = this.chat;
		if (editor) {
			editor.setVisible(false);
			editor.clearInput();
		}
		if (repaint) {
			this.paintTickets();
			if (this.dimension) {
				this.layout(this.dimension);
			}
		}
	}

	private layoutChat(): void {
		const editor = this.chat;
		if (!editor || !this.chatSessionId) {
			return;
		}
		const width = this.chatHost.clientWidth;
		const height = this.chatHost.clientHeight;
		if (width > 0 && height > 0) {
			editor.layout(new Dimension(width, height));
		}
	}

	//#endregion

	private setLeftWidth(width: number): void {
		const max = Math.max(LEFT_MIN_WIDTH, Math.min(LEFT_MAX_WIDTH, (this.dimension?.width ?? 1200) - 480));
		this.leftWidth = Math.round(Math.max(LEFT_MIN_WIDTH, Math.min(max, width)));
		this.leftEl.style.width = `${this.leftWidth}px`;
		this.leftSash.layout();
		if (this.dimension) {
			this.layout(this.dimension);
		}
	}

	private layoutLists(): void {
		if (!this.dimension) {
			return;
		}
		const height = Math.max(0, this.dimension.height - PANE_HEADER_HEIGHT);
		this.ticketsHost.style.height = `${height}px`;
		this.ticketsList.layout(height, this.ticketsHost.clientWidth || undefined);
		this.navigator.layout(this.leftWidth, height);
		if (!this.target) {
			this.issueView.layout(Math.max(0, this.dimension.width - this.leftWidth - 1), this.dimension.height);
		}
		const chatsHeight = this.chatRows.length * ROW_HEIGHT;
		this.chatsHost.style.height = `${chatsHeight}px`;
		this.chatsList.layout(chatsHeight, this.chatsHost.clientWidth || undefined);
		const prsHeight = this.prRows.length * PR_ROW_HEIGHT;
		this.prsHost.style.height = `${prsHeight}px`;
		this.prsList.layout(prsHeight, this.prsHost.clientWidth || undefined);
	}

	override layout(dimension: Dimension): void {
		this.dimension = dimension;
		this.rootEl.style.height = `${dimension.height}px`;
		this.rootEl.style.width = `${dimension.width}px`;
		this.layoutLists();
		this.scroll.scanDomNode();
		this.layoutChat();
		this.leftSash?.layout();
		this.issuePage?.layout(dimension.height);
	}

	override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.chat?.setVisible(visible && !!this.chatSessionId);
		this.pr?.setVisible(visible && !!this.prRow);
	}

	override focus(): void {
		super.focus();
		if (this.target) {
			this.issuePage?.focus();
		} else if (this.scope?.kind === 'volt') {
			this.ticketsList?.domFocus();
		} else {
			this.issueView?.focus();
		}
	}
}
