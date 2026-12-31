/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Orientation, Sash, SashState } from '../../../../../base/browser/ui/sash/sash.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { MarkdownRenderer } from '../blocks/voltMarkdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltTicket, VOLT_TICKET_PROVIDER_LABELS } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssueDetail, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { appendFleetSection } from '../fleet/fleetKit.js';
import { TicketWorkflowStage } from '../../common/agentTickets.js';
import { changeIssues } from './agentIssueChangeNotice.js';
import { AgentIssueCommentBox } from './agentIssueCommentBox.js';
import { AgentIssueFields } from './agentIssueFields.js';
import { AgentFleetIssueActions, IFleetIssue, issueMeta, issuePlace } from './agentFleetIssueModel.js';
import { appendIssueActions, appendIssueProgress } from './agentFleetIssueParts.js';
import { AgentFleetIssueSidePanel, SidePanelTab } from './agentFleetIssueSidePanel.js';
import { FleetIssueChildren } from './agentFleetIssueChildren.js';
import { IAgentTicketService } from './agentTicketService.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { CREATE_TICKET_BRANCH_COMMAND_ID, IAgentTrackerService } from './agentTrackers.js';

/** What the page asks of the view around it. */
export interface IFleetIssuePageHost {
	issue(key: string): IFleetIssue | undefined;
	/** Where the issue is in the list the user came from, for "3 / 7" and J/K; index -1 when it is not in one. */
	position(key: string): { readonly index: number; readonly total: number };
	/** The keys before and after, read ahead so stepping is instant. */
	neighbors(key: string): readonly string[];
	step(delta: number): void;
	back(): void;
	/** The way back, in words ("Tracker"). */
	readonly backLabel: string;
	/** The list narrowed to the issue's team, project, repository or board (the breadcrumb's place). */
	showPlace?(issue: IFleetIssue): void;
}

const PANEL_SHOWN_KEY = 'volt.fleet.issuePage.sidePanel.shown';
const PANEL_WIDTH_KEY = 'volt.fleet.issuePage.sidePanel.width';
const PANEL_DEFAULT_WIDTH = 380;
const PANEL_MIN_WIDTH = 340;
/** What the issue's own column keeps beside the panel. */
const PAGE_MIN_WIDTH = 320;
/** Under this the panel hides until it is asked for. */
const PANEL_NARROW_WIDTH = 900;

/**
 * An issue on its own page. One centered column has a title to edit in place, where the work stands
 * with the one decision it waits on, the tracker's fields, the description, then the activity with a
 * comment box. The panel at its right has the work done on it: the agents, the history they left, and
 * the pull requests and files (AgentFleetIssueSidePanel). What was read before shows at once; what is
 * still on its way shows as its own shape.
 */
export class AgentFleetIssuePage extends Disposable {

	private readonly _onDidChangePlace = this._register(new Emitter<void>());
	/** Another issue, another tab of the work panel, or the page or panel shown or hidden: what the breadcrumbs say. */
	readonly onDidChangePlace = this._onDidChangePlace.event;
	private place = '';

	private readonly root: HTMLElement;
	private readonly bar: HTMLElement;
	private readonly scrollHost: HTMLElement;
	private readonly inner: HTMLElement;
	private readonly scroll;
	private readonly fieldsHost: HTMLElement;
	private readonly fields: AgentIssueFields;
	private readonly columns: HTMLElement;
	private readonly panel: AgentFleetIssueSidePanel;
	private readonly sash: Sash;
	private panelToggle: HTMLButtonElement | undefined;
	/** The user's choice, kept across windows. */
	private panelWanted: boolean;
	/** Asked for on a page too narrow for it; forgotten once the page is wide again. */
	private panelWantedNarrow = false;
	private panelShown = false;
	private panelWidth: number;
	private readonly children: FleetIssueChildren;
	private readonly commentHost: HTMLElement;
	private readonly commentBox: AgentIssueCommentBox;
	private readonly barStore = this._register(new DisposableStore());
	private readonly docStore = this._register(new DisposableStore());
	private readonly linkActions = this._register(new DisposableStore());
	private readonly editing = this._register(new MutableDisposable<DisposableStore>());
	private readonly markdownRenderer: MarkdownRenderer;

	private key: string | undefined;
	private shown: string | undefined;
	/** The step of the stepper the user asked about, until another issue shows. */
	private pickedStep: TicketWorkflowStage | undefined;
	private readonly plain = new Map<string, IVoltTicket>();

	get currentKey(): string | undefined {
		return this.key;
	}

	get visible(): boolean {
		return !this.root.hidden;
	}

	/** The work panel's tab, while the panel shows. */
	get panelTab(): SidePanelTab | undefined {
		return this.panelShown ? this.panel.shownTab : undefined;
	}

	/** Tells the breadcrumbs when what they say of this page changed, and only then. */
	private notePlace(): void {
		const issue = this.visible ? this.current() : undefined;
		const place = issue ? JSON.stringify([issue.key, issue.label, issue.title, issue.chats.length, this.panelTab]) : '';
		if (place !== this.place) {
			this.place = place;
			this._onDidChangePlace.fire();
		}
	}

	constructor(
		parent: HTMLElement,
		private readonly host: IFleetIssuePageHost,
		private readonly actions: AgentFleetIssueActions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly opener: IOpenerService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.markdownRenderer = this.instantiationService.createInstance(MarkdownRenderer, {});
		this.root = append(parent, $('.volt-fleet-issue-page'));
		this.root.tabIndex = -1;
		this.root.hidden = true;
		this.bar = append(this.root, $('.volt-fleet-issue-page-bar'));
		// The scrollable wraps a box of fixed height; the column inside it is centered and capped.
		this.scrollHost = $('.volt-fleet-issue-page-scroll');
		this.inner = append(this.scrollHost, $('.volt-fleet-issue-page-inner'));
		// A slim scrollbar: the page is reading, the bar only says where you are.
		this.scroll = this._register(createAgentScrollable(this.scrollHost, { verticalScrollbarSize: 6 }));
		this.columns = append(this.root, $('.volt-fleet-issue-page-columns'));
		append(this.columns, this.scroll.getDomNode()).classList.add('volt-fleet-issue-page-content');
		// Code blocks, images and markdown settle after they are drawn: the scroll range follows the content's real height.
		const resize = new ResizeObserver(() => {
			this.children.layout();
			this.scroll.scanDomNode();
		});
		resize.observe(this.inner);
		this._register({ dispose: () => resize.disconnect() });

		// The work done on the issue, in a column of its own whose width is the user's.
		this.panelWanted = this.storage.getBoolean(PANEL_SHOWN_KEY, StorageScope.PROFILE, true);
		this.panelWidth = this.storage.getNumber(PANEL_WIDTH_KEY, StorageScope.PROFILE, PANEL_DEFAULT_WIDTH);
		this.panel = this._register(this.instantiationService.createInstance(AgentFleetIssueSidePanel, this.actions));
		this.panel.element.hidden = true;
		this.columns.appendChild(this.panel.element);
		this._register(this.panel.onDidChangeTab(() => this.notePlace()));
		this._register(this.panel.onDidRequestRefresh(() => this.load(this.key, true)));
		this.sash = this._register(new Sash(this.columns, { getVerticalSashLeft: () => this.columns.clientWidth - this.shownPanelWidth() }, { orientation: Orientation.VERTICAL }));
		this.sash.state = SashState.Disabled;
		let startWidth = 0;
		this._register(this.sash.onDidStart(() => startWidth = this.shownPanelWidth()));
		this._register(this.sash.onDidChange(e => {
			this.panelWidth = startWidth - (e.currentX - e.startX);
			this.panelWidth = this.shownPanelWidth();
			this.layoutPanel();
		}));
		const storeWidth = () => this.storage.store(PANEL_WIDTH_KEY, this.panelWidth, StorageScope.PROFILE, StorageTarget.USER);
		this._register(this.sash.onDidEnd(storeWidth));
		this._register(this.sash.onDidReset(() => {
			this.panelWidth = PANEL_DEFAULT_WIDTH;
			this.layoutPanel();
			storeWidth();
		}));
		const columnsResize = new ResizeObserver(() => this.layoutPanel());
		columnsResize.observe(this.columns);
		this._register({ dispose: () => columnsResize.disconnect() });

		// Made once and moved into each repaint, as the comment box is.
		this.fieldsHost = $('.volt-fleet-issue-page-fields');
		this.fields = this._register(this.instantiationService.createInstance(AgentIssueFields, this.fieldsHost));
		this.children = this._register(this.instantiationService.createInstance(FleetIssueChildren, this.actions));

		this.commentHost = $('.volt-fleet-issue-page-comment');
		this.commentBox = this._register(this.instantiationService.createInstance(AgentIssueCommentBox, this.commentHost));
		this._register(this.commentBox.onDidPost(() => this.load(this.key, true)));
		this._register(this.trackers.onDidChangeIssues(keys => this.key && keys.includes(this.key) && this.paint()));
		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => this.onKeyDown(e)));
	}

	/** Linear's keys on an open issue: Esc back, J/K next and previous, S/P/A/I/L its fields, Cmd+Enter the decision. */
	private onKeyDown(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (target?.closest('input, textarea, [contenteditable="true"], .monaco-inputbox, .volt-issue-comment')) {
			return;
		}
		const issue = this.current();
		if (!issue) {
			return;
		}
		const mod = isMacintosh ? e.metaKey : e.ctrlKey;
		const run = (action: () => void) => {
			EventHelper.stop(e, true);
			action();
		};
		if (mod && e.key === 'Enter') {
			return run(() => this.actions.primaryAction(issue)?.run());
		}
		if (mod && (e.key === 'Backspace' || e.key === 'Delete')) {
			return run(() => void this.actions.deleteIssue(issue));
		}
		if (mod && e.shiftKey && (e.key === ',' || e.key === '<')) {
			return run(() => void this.clipboard.writeText(issue.url));
		}
		if (mod && (e.key === '.' || e.key === '>')) {
			return run(() => e.shiftKey ? this.actions.copyBranch(issue) : void this.clipboard.writeText(issue.label));
		}
		if (mod || e.altKey) {
			return;
		}
		switch (e.key) {
			case 'Escape': return run(() => this.host.back());
			case 'j': return run(() => this.host.step(1));
			case 'k': return run(() => this.host.step(-1));
			// Each picker drops down from its field on the page, as a click on it does.
			case 's': return run(() => void this.actions.pickStatus([issue], this.fieldAnchor('status')));
			case 'p': return run(() => void this.actions.pickPriority([issue], this.fieldAnchor('priority')));
			case 'a': return run(() => void this.actions.pickAssignee([issue], this.fieldAnchor('assignee')));
			case 'i': return run(() => this.actions.assignToMe([issue]));
			case 'l': return run(() => void this.actions.pickLabels([issue], this.fieldAnchor('labels')));
		}
	}

	private fieldAnchor(field: string): HTMLElement | undefined {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- a property button the field renderer drew
		return this.root.querySelector<HTMLElement>(`.volt-fleet-issue-prop-button[data-prop="${field}"]`) ?? undefined;
	}

	//#region Showing

	show(key: string): void {
		const changed = key !== this.key;
		this.key = key;
		this.root.hidden = false;
		if (changed) {
			this.shown = undefined;
			this.pickedStep = undefined;
			this.editing.clear();
			const issue = this.host.issue(key);
			const connected = !!issue && !!this.trackers.connectionFor(issue.ref);
			this.fields.setIssue(connected ? issue!.ref : undefined, addRow => this.extraRows(addRow));
			this.commentBox.setIssue(connected ? issue!.ref : undefined);
			this.load(key, false);
			// The issues on either side are read now, so J and K show them at once.
			for (const next of this.host.neighbors(key)) {
				this.load(next, false);
			}
			this.scroll.setScrollPosition({ scrollTop: 0 });
		}
		this.paint();
	}

	hide(): void {
		this.root.hidden = true;
		this.editing.clear();
		this.notePlace();
	}

	focus(): void {
		this.root.focus();
	}

	layout(height?: number): void {
		const barHeight = this.bar.offsetHeight || 44;
		const total = height ?? this.root.clientHeight;
		if (total > 0) {
			this.scroll.getDomNode().style.height = `${total - barHeight}px`;
			this.scrollHost.style.height = `${total - barHeight}px`;
		}
		this.layoutPanel();
		this.scroll.scanDomNode();
	}

	/** The panel's width within what the page can give; the column of the issue keeps enough to read. */
	private shownPanelWidth(): number {
		return Math.max(PANEL_MIN_WIDTH, Math.min(this.panelWidth, this.columns.clientWidth - PAGE_MIN_WIDTH));
	}

	private layoutPanel(): void {
		const width = this.columns.clientWidth;
		if (!width) {
			// Not on screen: nothing to measure, and no reason to forget what was asked for.
			return;
		}
		const narrow = width < PANEL_NARROW_WIDTH;
		if (!narrow) {
			this.panelWantedNarrow = false;
		}
		this.panelShown = narrow ? this.panelWantedNarrow : this.panelWanted;
		this.panel.element.style.width = `${this.shownPanelWidth()}px`;
		this.panel.setVisible(this.panelShown);
		this.panel.layout();
		this.sash.state = this.panelShown ? SashState.Enabled : SashState.Disabled;
		this.sash.layout();
		this.paintPanelToggle();
		this.notePlace();
	}

	/** Shows the work panel (if hidden) on one of its tabs: what the list's View Context and Artifacts buttons open. */
	revealPanel(tab: SidePanelTab): void {
		if (!this.panelShown) {
			this.togglePanel();
		}
		this.panel.showTab(tab);
	}

	private togglePanel(): void {
		const show = !this.panelShown;
		const narrow = this.columns.clientWidth < PANEL_NARROW_WIDTH;
		this.panelWantedNarrow = narrow && show;
		// Closing it for room on a narrow page says nothing about a wide one.
		if (show || !narrow) {
			this.panelWanted = show;
			this.storage.store(PANEL_SHOWN_KEY, show, StorageScope.PROFILE, StorageTarget.USER);
		}
		this.layoutPanel();
	}

	private paintPanelToggle(): void {
		if (this.panelToggle && this.panelToggle.getAttribute('aria-pressed') !== String(this.panelShown)) {
			this.panelToggle.setAttribute('aria-pressed', String(this.panelShown));
			this.panelToggle.replaceChildren(renderIcon(this.panelShown ? Codicon.layoutSidebarRight : Codicon.layoutSidebarRightOff));
		}
	}

	private current(): IFleetIssue | undefined {
		return this.key ? this.host.issue(this.key) : undefined;
	}

	/** Reads an issue in full: through its tracker when connected, else as Volt reads a ticket. Cached reads answer at once. */
	private load(key: string | undefined, force: boolean): void {
		const issue = key ? this.host.issue(key) : undefined;
		if (!issue) {
			return;
		}
		if (this.trackers.connectionFor(issue.ref)) {
			const known = this.trackers.issue(issue.ref);
			if (force || !known.value || !known.loading) {
				void this.trackers.readIssue(issue.ref, force).then(() => key === this.key && this.paint(), () => key === this.key && this.paint());
			}
		} else if (force || !this.plain.has(issue.key)) {
			void this.tickets.read(issue.ref).then(ticket => {
				this.plain.set(issue.key, ticket);
				if (key === this.key) {
					this.paint();
				}
			}, () => undefined);
		}
	}

	private detail(issue: IFleetIssue): { readonly tracker?: IVoltTrackerIssueDetail; readonly ticket?: IVoltTicket } {
		const tracker = this.trackers.connectionFor(issue.ref) ? this.trackers.issue(issue.ref).value : undefined;
		if (tracker) {
			return { tracker, ticket: tracker };
		}
		const plain = this.plain.get(issue.key);
		return plain ? { ticket: plain } : {};
	}

	//#endregion

	//#region Painting

	paint(): void {
		const issue = this.current();
		if (!issue || this.root.hidden) {
			return;
		}
		this.notePlace();
		const { tracker, ticket } = this.detail(issue);
		this.panel.show(issue);
		const signature = JSON.stringify([issue, this.actions.offeredStatus(issue)?.id, issueMeta(issue, 0), this.cut(issue), tracker?.title, tracker?.body, tracker?.updatedAt, tracker?.commentCount, ticket?.body, ticket?.comments.length, ticket?.author, this.host.position(issue.key), Math.floor(Date.now() / 60_000)]);
		if (signature === this.shown) {
			return;
		}
		this.shown = signature;
		this.paintBar(issue);
		if (this.editing.value) {
			// A title or description being typed is not wiped by a refresh.
			return;
		}
		this.paintDoc(issue, tracker, ticket);
	}

	private iconButton(parent: HTMLElement, icon: ThemeIcon, label: string, run: (anchor: HTMLElement) => void, shortcut?: string): HTMLButtonElement {
		const button = append(parent, $('button.volt-fleet-issue-page-icon')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label, shortcut);
		this.barStore.add(addDisposableListener(button, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			run(button);
		}));
		return button;
	}

	private paintBar(issue: IFleetIssue): void {
		this.barStore.clear();
		clearNode(this.bar);
		const crumbs = append(this.bar, $('nav.crumbs'));
		crumbs.setAttribute('aria-label', localize('voltFleetIssue.breadcrumb', "Breadcrumb"));
		const crumb = (label: string, run: (() => void) | undefined, icon?: HTMLElement, tip?: string) => {
			const el = append(crumbs, $(run ? 'button.crumb.link' : 'span.crumb'));
			if (icon) {
				el.appendChild(icon);
			}
			append(el, $('span.label')).textContent = label;
			if (run) {
				(el as HTMLButtonElement).type = 'button';
				this.barStore.add(addDisposableListener(el, EventType.CLICK, run));
			}
			if (tip) {
				setAgentTooltip(el, tip);
			}
			return el;
		};
		const sep = () => append(crumbs, $('span.sep')).textContent = '/';
		crumb(this.host.backLabel, () => this.host.back(), undefined, localize('voltFleetIssue.backTip', "Every issue"));
		sep();
		crumb(issue.label, undefined, trackerIcon(issue.ref.provider)).classList.add('here');
		const place = issuePlace(issue);
		if (place) {
			crumb(place.label, this.host.showPlace ? () => this.host.showPlace!(issue) : undefined, undefined, this.host.showPlace ? localize('voltFleetIssue.placeTip', "The issues of {0}", place.label) : undefined).classList.add('place');
		}

		append(this.bar, $('.spacer'));
		const { index, total } = this.host.position(issue.key);
		if (total > 1 && index >= 0) {
			append(this.bar, $('span.position')).textContent = localize('voltFleetIssue.position', "{0} of {1}", index + 1, total);
			const up = this.iconButton(this.bar, Codicon.chevronUp, localize('voltFleetIssue.previous', "Previous issue"), () => this.host.step(-1), 'K');
			up.disabled = index <= 0;
			const down = this.iconButton(this.bar, Codicon.chevronDown, localize('voltFleetIssue.next', "Next issue"), () => this.host.step(1), 'J');
			down.disabled = index >= total - 1;
			append(this.bar, $('span.divider'));
		}
		this.iconButton(this.bar, Codicon.link, localize('voltFleetIssue.copyLink', "Copy link"), () => void this.clipboard.writeText(issue.url), isMacintosh ? '\u2318\u21e7,' : 'Ctrl+Shift+,');
		this.iconButton(this.bar, Codicon.linkExternal, localize('voltFleetIssue.openIn', "Open in {0}", VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider]), () => void this.opener.open(URI.parse(issue.url), { openExternal: true }));
		this.panelToggle = this.iconButton(this.bar, Codicon.layoutSidebarRight, localize('voltFleetIssue.togglePanel', "Toggle Work Panel"), () => this.togglePanel());
		this.paintPanelToggle();
		this.iconButton(this.bar, Codicon.close, localize('voltFleetIssue.back', "Back to {0}", this.host.backLabel), () => this.host.back(), 'Esc');
	}

	private markdown(parent: HTMLElement, body: string): void {
		renderMarkdownInto(parent, body, {
			markdownRenderer: this.markdownRenderer,
			store: this.docStore,
			blockState: {},
			onToggle: () => undefined,
			onScroll: () => this.scroll.scanDomNode(),
			instantiationService: this.instantiationService,
			languageService: this.languageService,
			onOpenUrl: url => void this.opener.open(url),
		});
	}

	private cut(issue: IFleetIssue): boolean {
		return !!this.trackers.connectionFor(issue.ref) && !!this.trackers.issue(issue.ref).cut;
	}

	private canEdit(issue: IFleetIssue): boolean {
		const connection = this.trackers.connectionFor(issue.ref);
		return !!connection && VOLT_TRACKER_CAPABILITIES[connection.provider].supportsStatusUpdates;
	}

	private skeleton(parent: HTMLElement, widths: readonly string[], kind = 'line'): void {
		for (const width of widths) {
			append(parent, $(`span.volt-skeleton.${kind}`)).style.width = width;
		}
	}

	private paintDoc(issue: IFleetIssue, tracker: IVoltTrackerIssueDetail | undefined, ticket: IVoltTicket | undefined): void {
		this.docStore.clear();
		clearNode(this.inner);
		const editable = this.canEdit(issue);

		// The same parts in the same order as the panel beside the list, then the activity.
		const title = append(this.inner, $('h1.volt-fleet-issue-page-title'));
		title.textContent = tracker?.title ?? issue.title;
		if (editable) {
			title.tabIndex = 0;
			title.classList.add('editable');
			setAgentTooltip(title, localize('voltFleetIssue.editTitleTip', "Click to edit the title"));
			this.docStore.add(addDisposableListener(title, EventType.CLICK, () => this.editTitle(issue, title)));
			this.docStore.add(addDisposableListener(title, EventType.KEY_DOWN, e => e.key === 'Enter' && (EventHelper.stop(e, true), this.editTitle(issue, title))));
		}

		const byline = append(this.inner, $('.volt-fleet-issue-page-byline'));
		if (ticket) {
			const who = ticket.author || localize('voltFleetIssue.someone', "Someone");
			append(byline, $('span.by')).textContent = [
				// The status is a property below, but only a connected tracker has those.
				...(this.trackers.connectionFor(issue.ref) ? [] : [issue.stateName]),
				ticket.createdAt ? localize('voltFleetIssue.openedAgo', "{0} opened this {1}", who, fromNow(ticket.createdAt, true, true)) : localize('voltFleetIssue.opened', "{0} opened this", who),
				ticket.commentCount === 1 ? localize('voltFleetIssue.oneComment', "1 comment") : localize('voltFleetIssue.comments', "{0} comments", ticket.commentCount),
			].join(' \u00b7 ');
		} else {
			this.skeleton(byline, ['220px']);
		}

		appendIssueProgress(this.inner, this.docStore, issue, this.actions, {
			picked: this.pickedStep,
			onPick: stage => {
				this.pickedStep = stage;
				this.shown = undefined;
				this.paint();
			},
		});
		appendIssueActions(this.inner, this.docStore, issue, this.actions);
		this.inner.appendChild(this.fieldsHost);

		const body = (ticket?.body ?? '').trim();
		appendFleetSection(this.inner, localize('voltFleetIssues.description', "Description"));
		const desc = append(this.inner, $('.volt-fleet-issue-page-desc'));
		if (!ticket) {
			desc.classList.add('loading');
			this.skeleton(desc, ['94%', '88%', '72%', '0', '40%', '84%', '66%']);
		} else if (body) {
			this.markdown(desc, body);
		} else {
			append(desc, $('p.placeholder')).textContent = editable ? localize('voltFleetIssue.addDescription', "Add description\u2026") : localize('voltFleetIssue.noDescription', "No description.");
		}
		// A description kept from an earlier run may be cut: saving it back would lose the rest, so it is edited once read again.
		if (editable && ticket && !this.cut(issue)) {
			desc.classList.add('editable');
			desc.tabIndex = 0;
			this.docStore.add(addDisposableListener(desc, EventType.DBLCLICK, () => this.editDescription(issue, desc, body)));
			this.docStore.add(addDisposableListener(desc, EventType.CLICK, e => {
				if (!body && !(e.target as HTMLElement).closest('a')) {
					this.editDescription(issue, desc, body);
				}
			}));
			this.docStore.add(addDisposableListener(desc, EventType.KEY_DOWN, e => e.key === 'Enter' && (EventHelper.stop(e, true), this.editDescription(issue, desc, body))));
			if (body) {
				setAgentTooltip(desc, localize('voltFleetIssue.editDescriptionTip', "Double-click to edit"));
			}
		}

		this.inner.appendChild(this.children.element);
		this.children.show(issue);
		this.children.layout();
		this.paintActivity(issue, tracker, ticket);
		this.scroll.scanDomNode();
	}

	private avatar(parent: HTMLElement, issue: IFleetIssue, author: string): void {
		const face = append(parent, $('span.avatar'));
		face.textContent = (author || '?').slice(0, 1).toUpperCase();
		if (issue.ref.provider === 'github' && /^[A-Za-z0-9-]+$/.test(author)) {
			const img = $('img') as HTMLImageElement;
			img.alt = '';
			img.src = `https://${issue.ref.host === 'github.com' ? 'github.com' : issue.ref.host}/${author}.png?size=64`;
			this.docStore.add(addDisposableListener(img, 'load', () => face.replaceChildren(img)));
		}
	}

	private paintActivity(issue: IFleetIssue, tracker: IVoltTrackerIssueDetail | undefined, ticket: IVoltTicket | undefined): void {
		const section = append(this.inner, $('.volt-fleet-issue-page-activity'));
		append(section, $('h2')).textContent = localize('voltFleetIssue.activity', "Activity");
		const list = append(section, $('.timeline'));
		if (!ticket) {
			for (const width of ['46%', '62%']) {
				const row = append(list, $('.event.loading'));
				append(row, $('span.volt-skeleton.circle'));
				this.skeleton(row, [width]);
			}
			const card = append(list, $('.comment.loading'));
			append(card, $('span.volt-skeleton.circle.big'));
			const lines = append(card, $('.lines'));
			this.skeleton(lines, ['30%', '90%', '70%']);
			return;
		}
		type Item = { readonly at: number; readonly comment?: IVoltTicket['comments'][number]; readonly text?: string; readonly icon?: ThemeIcon; readonly chatId?: string; readonly chatTitle?: string };
		const items: Item[] = [];
		if (ticket.createdAt) {
			items.push({ at: ticket.createdAt, text: localize('voltFleetIssue.created', "{0} created the issue", ticket.author ?? localize('voltFleetIssue.someone', "Someone")), icon: Codicon.issues });
		}
		for (const activity of tracker?.activity ?? []) {
			items.push({ at: activity.at, text: [activity.actor, activity.text].filter(Boolean).join(' '), icon: Codicon.arrowRight });
		}
		const who = { user: localize('voltFleetIssue.you', "You"), agent: localize('voltFleetIssue.agent', "An agent"), automation: localize('voltFleetIssue.rule', "Your automation rule") };
		for (const change of this.trackers.recentChanges) {
			if (change.ticketKey === issue.key) {
				items.push({ at: change.at, text: change.failed ? `${who[change.source]}: ${change.what}. ${change.failed}` : `${who[change.source]} ${change.what}`, icon: change.source === 'agent' ? Codicon.robot : Codicon.edit });
			}
		}
		for (const chat of issue.chats) {
			const link = this.tickets.ticketOf(chat.id);
			items.push({ at: link?.linkedAt || chat.createdAt, text: localize('voltFleetIssue.chatLinked', "linked to the ticket"), icon: Codicon.commentDiscussion, chatId: chat.id, chatTitle: chat.title });
		}
		for (const comment of ticket.comments) {
			items.push({ at: comment.at, comment });
		}
		items.sort((a, b) => a.at - b.at);
		for (const item of items) {
			if (item.comment) {
				const row = append(list, $('.comment'));
				this.avatar(row, issue, item.comment.author);
				const card = append(row, $('.card'));
				const top = append(card, $('.top'));
				append(top, $('span.author')).textContent = item.comment.author || localize('voltFleetIssue.someone', "Someone");
				append(top, $('span.when')).textContent = item.comment.at ? fromNow(item.comment.at, true, true) : '';
				this.markdown(append(card, $('.body')), item.comment.body);
			} else {
				const row = append(list, $('.event'));
				append(row, $('span.icon')).appendChild(renderIcon(item.icon ?? Codicon.circleSmallFilled));
				const text = append(row, $('span.text'));
				if (item.chatId) {
					const chat = append(text, $('a.chat')) as HTMLAnchorElement;
					chat.textContent = item.chatTitle || localize('voltFleetIssue.untitled', "Untitled chat");
					chat.tabIndex = 0;
					const id = item.chatId;
					this.docStore.add(addDisposableListener(chat, EventType.CLICK, () => this.actions.openChat(id)));
					append(text, $('span')).textContent = ` ${item.text}`;
				} else {
					text.textContent = item.text ?? '';
				}
				append(row, $('span.when')).textContent = item.at ? fromNow(item.at, true) : '';
			}
		}
		if (ticket.commentCount > ticket.comments.length) {
			const more = append(list, $('a.more'));
			more.textContent = localize('voltFleetIssue.olderComments', "{0} older comments in {1}", ticket.commentCount - ticket.comments.length, VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider]);
			more.tabIndex = 0;
			this.docStore.add(addDisposableListener(more, EventType.CLICK, () => void this.opener.open(URI.parse(issue.url), { openExternal: true })));
		}
		section.appendChild(this.commentHost);
		this.commentHost.hidden = !this.trackers.connectionFor(issue.ref);
	}

	/** The rows the tracker does not have: the branch work on it would use, and the Volt project it is worked in. */
	private extraRows(addRow: (label: string, fill: (cell: HTMLElement) => void) => void): void {
		this.linkActions.clear();
		const issue = this.current();
		if (!issue) {
			return;
		}
		const branch = issue.chats.find(chat => chat.worktreeBranch)?.worktreeBranch ?? issue.tracker?.branchName;
		addRow(localize('voltFleetIssue.branch', "Branch"), cell => {
			if (branch && issue.chats.some(chat => chat.worktreeBranch === branch)) {
				const value = append(cell, $('span.volt-fleet-issue-page-branch'));
				value.appendChild(renderIcon(Codicon.gitBranch));
				append(value, $('span')).textContent = branch;
				return;
			}
			const link = append(cell, $('a.volt-fleet-issue-page-action')) as HTMLAnchorElement;
			link.textContent = localize('voltFleetIssue.createBranch', "Create Branch");
			link.tabIndex = 0;
			link.role = 'button';
			const create = () => void this.commands.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref: issue.ref, ...(issue.root ? { root: issue.root } : {}) });
			this.linkActions.add(addDisposableListener(link, EventType.CLICK, create));
			this.linkActions.add(addDisposableListener(link, EventType.KEY_DOWN, e => (e.key === 'Enter' || e.key === ' ') && (EventHelper.stop(e, true), create())));
		});
		const project = issue.projectName ?? issue.chats[0]?.workspaceLabel;
		if (project) {
			addRow(localize('voltFleetIssue.project', "Project"), cell => {
				append(cell, $('span')).textContent = project;
			});
		}
	}

	//#endregion

	//#region Editing in place

	private editTitle(issue: IFleetIssue, title: HTMLElement): void {
		if (this.editing.value) {
			return;
		}
		const store = new DisposableStore();
		this.editing.value = store;
		const before = title.textContent ?? '';
		const input = $('textarea.volt-fleet-issue-page-title-input') as HTMLTextAreaElement;
		input.value = before;
		input.rows = 1;
		input.setAttribute('aria-label', localize('voltFleetIssue.titleAria', "Issue title"));
		title.replaceWith(input);
		const fit = () => {
			input.style.height = 'auto';
			input.style.height = `${input.scrollHeight}px`;
		};
		fit();
		input.focus();
		input.select();
		let done = false;
		const finish = (save: boolean) => {
			if (done) {
				return;
			}
			done = true;
			const value = input.value.replace(/\s+/g, ' ').trim();
			this.editing.clear();
			this.shown = undefined;
			if (save && value && value !== before) {
				void changeIssues(this.trackers, this.notifications, [{ ref: issue.ref, label: issue.label, change: { title: value } }]);
			}
			this.paint();
		};
		store.add(addDisposableListener(input, EventType.INPUT, fit));
		store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				e.preventDefault();
				finish(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(false);
			}
		}));
		store.add(addDisposableListener(input, EventType.BLUR, () => finish(true)));
	}

	private editDescription(issue: IFleetIssue, desc: HTMLElement, before: string): void {
		if (this.editing.value) {
			return;
		}
		const store = new DisposableStore();
		this.editing.value = store;
		const box = $('.volt-fleet-issue-page-desc-editor');
		const input = append(box, $('textarea')) as HTMLTextAreaElement;
		input.value = before;
		input.placeholder = localize('voltFleetIssue.descriptionPlaceholder', "Add description\u2026 Markdown works.");
		input.setAttribute('aria-label', localize('voltFleetIssue.descriptionAria', "Issue description"));
		const foot = append(box, $('.foot'));
		append(foot, $('span.hint')).textContent = localize('voltFleetIssue.saveHint', "{0} to save, Esc to cancel", isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter');
		append(foot, $('span.spacer'));
		const cancel = store.add(createVoltButton(foot, 'ghost'));
		cancel.label = localize('voltFleetIssue.cancel', "Cancel");
		const save = store.add(createVoltButton(foot, 'secondary'));
		save.label = localize('voltFleetIssue.save', "Save");
		desc.replaceWith(box);
		const fit = () => {
			input.style.height = 'auto';
			input.style.height = `${Math.max(140, input.scrollHeight)}px`;
			this.scroll.scanDomNode();
		};
		fit();
		input.focus();
		const finish = (keep: boolean) => {
			const value = input.value;
			this.editing.clear();
			this.shown = undefined;
			if (keep && value.trim() !== before.trim()) {
				void changeIssues(this.trackers, this.notifications, [{ ref: issue.ref, label: issue.label, change: { description: value } }]);
			}
			this.paint();
		};
		store.add(addDisposableListener(input, EventType.INPUT, fit));
		store.add(addDisposableListener(input, EventType.KEY_DOWN, e => {
			e.stopPropagation();
			if (e.key === 'Enter' && (isMacintosh ? e.metaKey : e.ctrlKey)) {
				e.preventDefault();
				finish(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(false);
			}
		}));
		store.add(cancel.onDidClick(() => finish(false)));
		store.add(save.onDidClick(() => finish(true)));
	}

	//#endregion
}
