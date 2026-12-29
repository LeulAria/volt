/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Orientation, Sash } from '../../../../../base/browser/ui/sash/sash.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { MarkdownRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/markdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltTicket, VOLT_TICKET_PROVIDER_LABELS } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssueDetail, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { createHomeNewChatIcon } from '../home/agentHomeIcons.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { changeIssues } from './agentIssueChangeNotice.js';
import { AgentIssueCommentBox } from './agentIssueCommentBox.js';
import { AgentIssueFields } from './agentIssueFields.js';
import { AgentFleetIssueActions, BAD_WAITS, chatStateIcon, drawGlyph, IFleetIssue, issueMeta, issuePlace, modelName, shortTime, stageName } from './agentFleetIssueModel.js';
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
	/** The way back, in words ("Issues"). */
	readonly backLabel: string;
	/** The list narrowed to the issue's team, project, repository or board (the breadcrumb's place). */
	showPlace?(issue: IFleetIssue): void;
}

type LinkRow =
	| { readonly kind: 'chat'; readonly id: string; readonly title: string; readonly status: string; readonly attention?: string; readonly sub: string }
	| { readonly kind: 'pr'; readonly id: string; readonly title: string; readonly url: string; readonly merged: boolean; readonly sub: string; readonly chatId?: string };

const LINK_ROW_HEIGHT = 44;
const PROPS_WIDTH_KEY = 'volt.fleetIssue.propsWidth';
const PROPS_DEFAULT_WIDTH = 300;
const PROPS_MIN_WIDTH = 220;
const PROPS_MAX_WIDTH = 400;
/** The issue column keeps at least this much when the right column is dragged wide. */
const PROPS_MIN_CONTENT = 380;

class LinkDelegate implements IListVirtualDelegate<LinkRow> {
	getHeight(): number {
		return LINK_ROW_HEIGHT;
	}
	getTemplateId(): string {
		return LinkRenderer.ID;
	}
}

interface ILinkTemplate {
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly sub: HTMLElement;
}

class LinkRenderer implements IListRenderer<LinkRow, ILinkTemplate> {
	static readonly ID = 'voltFleetIssueLink';
	readonly templateId = LinkRenderer.ID;

	renderTemplate(container: HTMLElement): ILinkTemplate {
		const row = append(container, $('.volt-fleet-issue-link'));
		const icon = append(row, $('span.icon'));
		const copy = append(row, $('.copy'));
		return { icon, title: append(copy, $('.title')), sub: append(copy, $('.sub')) };
	}

	renderElement(row: LinkRow, _index: number, t: ILinkTemplate): void {
		const icon = row.kind === 'chat' ? chatStateIcon({ status: row.status as never, attention: row.attention as never }) : row.merged ? Codicon.gitMerge : Codicon.gitPullRequest;
		t.icon.className = `icon ${row.kind === 'chat' ? `chat-${row.attention ? 'waits' : row.status}` : row.merged ? 'pr-merged' : 'pr-open'}`;
		t.icon.replaceChildren(renderIcon(icon));
		t.title.textContent = row.title;
		t.sub.textContent = row.sub;
	}

	disposeTemplate(): void { }
}

/**
 * An issue on its own page, Linear's way with what the ticket page knew: the place it lives in the
 * breadcrumb, the tracker and repository above a title to edit in place, who opened it, where the
 * work stands in Volt with the one decision it waits on, the activity as a timeline with a comment
 * box, and the tracker's fields, the branch, the project and the chats down the right. What was read
 * before shows at once; what is still on its way shows as its own shape.
 */
export class AgentFleetIssuePage extends Disposable {

	private readonly root: HTMLElement;
	private readonly bar: HTMLElement;
	private readonly scrollHost: HTMLElement;
	private readonly inner: HTMLElement;
	private readonly props: HTMLElement;
	private readonly split: HTMLElement;
	private readonly propsSash: Sash;
	private propsWidth = PROPS_DEFAULT_WIDTH;
	private readonly scroll;
	private readonly fields: AgentIssueFields;
	private readonly linksSection: HTMLElement;
	private readonly linksCount: HTMLElement;
	private readonly linksHost: HTMLElement;
	private readonly links: WorkbenchList<LinkRow>;
	private readonly commentHost: HTMLElement;
	private readonly commentBox: AgentIssueCommentBox;
	private readonly barStore = this._register(new DisposableStore());
	private readonly docStore = this._register(new DisposableStore());
	private readonly linkActions = this._register(new DisposableStore());
	private readonly editing = this._register(new MutableDisposable<DisposableStore>());
	private readonly markdownRenderer: MarkdownRenderer;

	private key: string | undefined;
	private shown: string | undefined;
	private linksShown: string | undefined;
	private readonly plain = new Map<string, IVoltTicket>();

	get currentKey(): string | undefined {
		return this.key;
	}

	get visible(): boolean {
		return !this.root.hidden;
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
		const split = append(this.root, $('.volt-fleet-issue-page-split'));
		// The scrollable wraps a box of fixed height; the column inside it is centered and capped.
		this.scrollHost = $('.volt-fleet-issue-page-scroll');
		this.inner = append(this.scrollHost, $('.volt-fleet-issue-page-inner'));
		// A slim scrollbar: the page is reading, the bar only says where you are.
		this.scroll = this._register(createAgentScrollable(this.scrollHost, { verticalScrollbarSize: 6 }));
		append(split, this.scroll.getDomNode()).classList.add('volt-fleet-issue-page-content');
		// Code blocks, images and markdown settle after they are drawn: the scroll range follows the content's real height.
		const resize = new ResizeObserver(() => this.scroll.scanDomNode());
		resize.observe(this.inner);
		this._register({ dispose: () => resize.disconnect() });

		this.props = append(split, $('.volt-fleet-issue-page-props'));
		this.split = split;
		// The right column's width is dragged on its edge (VS Code's sash; double-click resets it).
		this.propsWidth = this.clampProps(this.storage.getNumber(PROPS_WIDTH_KEY, StorageScope.PROFILE, PROPS_DEFAULT_WIDTH));
		this.props.style.width = `${this.propsWidth}px`;
		this.propsSash = this._register(new Sash(split, { getVerticalSashLeft: () => split.clientWidth - this.propsWidth }, { orientation: Orientation.VERTICAL }));
		let startWidth = this.propsWidth;
		this._register(this.propsSash.onDidStart(() => startWidth = this.propsWidth));
		this._register(this.propsSash.onDidChange(e => this.setPropsWidth(startWidth - (e.currentX - e.startX))));
		this._register(this.propsSash.onDidReset(() => {
			this.setPropsWidth(PROPS_DEFAULT_WIDTH);
			this.storage.remove(PROPS_WIDTH_KEY, StorageScope.PROFILE);
		}));
		this._register(this.propsSash.onDidEnd(() => this.storage.store(PROPS_WIDTH_KEY, this.propsWidth, StorageScope.PROFILE, StorageTarget.USER)));
		const details = append(this.props, $('.volt-fleet-issue-page-section'));
		append(append(details, $('.section-head')), $('span.section-title')).textContent = localize('voltFleetIssue.details', "Details");
		this.fields = this._register(this.instantiationService.createInstance(AgentIssueFields, details));

		this.linksSection = append(this.props, $('.volt-fleet-issue-page-section.links'));
		const linksHead = append(this.linksSection, $('.section-head'));
		const linksTitle = append(linksHead, $('span.section-title'));
		linksTitle.textContent = localize('voltFleetIssue.chats', "Chats");
		this.linksCount = append(linksHead, $('span.section-count'));
		const linksActions = append(linksHead, $('.section-actions'));
		this.sectionButton(linksActions, Codicon.link, localize('voltFleetIssue.linkChat', "Link Chat"), () => { const issue = this.current(); if (issue) { void this.actions.linkChats(issue); } });
		this.sectionButton(linksActions, createHomeNewChatIcon(), localize('voltFleetIssue.startAnother', "Start Agent"), () => { const issue = this.current(); if (issue) { void this.actions.start(issue); } });
		this.linksHost = append(this.linksSection, $('.volt-fleet-issue-page-links'));
		this.links = this._register(this.instantiationService.createInstance(WorkbenchList<LinkRow>, 'VoltFleetIssueLinks', this.linksHost, new LinkDelegate(), [new LinkRenderer()], {
			identityProvider: { getId: (row: LinkRow) => `${row.kind}:${row.id}` },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetIssue.chatsAria', "Chats and pull requests"),
				getAriaLabel: (row: LinkRow) => `${row.title}, ${row.sub}`,
			},
		}));
		this._register(this.links.onDidOpen(e => {
			const row = e.element;
			if (row?.kind === 'chat') {
				this.actions.openChat(row.id);
			} else if (row?.kind === 'pr') {
				void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, row.url, row.chatId);
			}
		}));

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
			case 's': return run(() => void this.actions.pickStatus([issue]));
			case 'p': return run(() => void this.actions.pickPriority([issue]));
			case 'a': return run(() => void this.actions.pickAssignee([issue]));
			case 'i': return run(() => this.actions.assignToMe([issue]));
			case 'l': return run(() => void this.actions.pickLabels([issue]));
		}
	}

	private clampProps(width: number): number {
		const room = this.split?.clientWidth ? this.split.clientWidth - PROPS_MIN_CONTENT : PROPS_MAX_WIDTH;
		return Math.round(Math.max(PROPS_MIN_WIDTH, Math.min(width, PROPS_MAX_WIDTH, Math.max(PROPS_MIN_WIDTH, room))));
	}

	private setPropsWidth(width: number): void {
		this.propsWidth = this.clampProps(width);
		this.props.style.width = `${this.propsWidth}px`;
		this.propsSash.layout();
		this.links.layout(this.links.length * LINK_ROW_HEIGHT, this.linksHost.clientWidth || undefined);
		this.scroll.scanDomNode();
	}

	private sectionButton(parent: HTMLElement, icon: ThemeIcon | HTMLElement, label: string, run: () => void): void {
		const button = append(parent, $('button.volt-fleet-issue-page-icon.small')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(ThemeIcon.isThemeIcon(icon) ? renderIcon(icon) : icon);
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		this._register(addDisposableListener(button, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			run();
		}));
	}

	//#region Showing

	show(key: string): void {
		const changed = key !== this.key;
		this.key = key;
		this.root.hidden = false;
		if (changed) {
			this.shown = undefined;
			this.linksShown = undefined;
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
		if (this.split.clientWidth) {
			const width = this.clampProps(this.propsWidth);
			if (width !== this.propsWidth) {
				this.propsWidth = width;
				this.props.style.width = `${width}px`;
			}
		}
		this.propsSash.layout();
		this.links.layout(this.links.length * LINK_ROW_HEIGHT, this.linksHost.clientWidth || undefined);
		this.scroll.scanDomNode();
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
		const { tracker, ticket } = this.detail(issue);
		this.paintLinks(issue);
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
		this.iconButton(this.bar, Codicon.arrowLeft, localize('voltFleetIssue.back', "Back to {0}", this.host.backLabel), () => this.host.back(), 'Esc').classList.add('back');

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
		const place = issuePlace(issue);
		if (place) {
			sep();
			crumb(place.label, this.host.showPlace ? () => this.host.showPlace!(issue) : undefined, trackerIcon(issue.ref.provider), this.host.showPlace ? localize('voltFleetIssue.placeTip', "The issues of {0}", place.label) : undefined);
		}
		sep();
		const here = crumb(issue.label, undefined);
		here.classList.add('here');
		const title = append(here, $('span.title'));
		title.textContent = issue.title;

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
		this.iconButton(this.bar, Codicon.ellipsis, localize('voltFleetIssue.more', "More actions"), anchor => this.actions.menu([issue], anchor));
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
		const place = issuePlace(issue);

		// Where it lives, then the title with its number, then who opened it.
		const where = append(this.inner, $('.volt-fleet-issue-page-where'));
		where.appendChild(trackerIcon(issue.ref.provider));
		append(where, $('span')).textContent = [VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider], place?.label].filter(Boolean).join(' \u00b7 ');

		const heading = append(this.inner, $('.volt-fleet-issue-page-heading'));
		const title = append(heading, $('h1.volt-fleet-issue-page-title'));
		title.textContent = tracker?.title ?? issue.title;
		append(heading, $('span.number')).textContent = issue.label;
		if (editable) {
			title.tabIndex = 0;
			title.classList.add('editable');
			setAgentTooltip(title, localize('voltFleetIssue.editTitleTip', "Click to edit the title"));
			this.docStore.add(addDisposableListener(title, EventType.CLICK, () => this.editTitle(issue, title)));
			this.docStore.add(addDisposableListener(title, EventType.KEY_DOWN, e => e.key === 'Enter' && (EventHelper.stop(e, true), this.editTitle(issue, title))));
		}

		const byline = append(this.inner, $('.volt-fleet-issue-page-byline'));
		const pill = append(byline, $(`span.state-pill.state-${issue.state}`));
		const glyph = append(pill, $('span'));
		drawGlyph(glyph, issue.state === 'done' ? 'done' : issue.state === 'started' ? 'agent' : issue.state === 'canceled' ? 'done' : 'backlog');
		append(pill, $('span')).textContent = issue.stateName;
		if (this.canEdit(issue)) {
			// The pill is the status control: click (or Enter) opens the same picker as S.
			pill.classList.add('editable');
			pill.tabIndex = 0;
			pill.setAttribute('role', 'button');
			const change = localize('voltFleetIssue.changeStatus', "Change Status");
			pill.setAttribute('aria-label', `${change}: ${issue.stateName}`);
			setAgentTooltip(pill, change, 'S');
			append(pill, $('span.chevron')).appendChild(renderIcon(Codicon.chevronDown));
			this.docStore.add(addDisposableListener(pill, EventType.CLICK, () => void this.actions.pickStatus([issue])));
			this.docStore.add(addDisposableListener(pill, EventType.KEY_DOWN, e => (e.key === 'Enter' || e.key === ' ') && (EventHelper.stop(e, true), void this.actions.pickStatus([issue]))));
		}
		if (ticket) {
			const who = ticket.author || localize('voltFleetIssue.someone', "Someone");
			append(byline, $('span.by')).textContent = [
				ticket.createdAt ? localize('voltFleetIssue.openedAgo', "{0} opened this {1}", who, fromNow(ticket.createdAt, true, true)) : localize('voltFleetIssue.opened', "{0} opened this", who),
				ticket.commentCount === 1 ? localize('voltFleetIssue.oneComment', "1 comment") : localize('voltFleetIssue.comments', "{0} comments", ticket.commentCount),
			].join(' \u00b7 ');
		} else {
			this.skeleton(byline, ['220px']);
		}

		const body = (ticket?.body ?? '').trim();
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

		this.paintAgent(issue);
		this.paintActivity(issue, tracker, ticket);
		this.scroll.scanDomNode();
	}

	/** Where the work stands in Volt: the six steps, what the current one means, and the decision it waits on. */
	private paintAgent(issue: IFleetIssue): void {
		const bad = !!issue.workflow.wait && BAD_WAITS.has(issue.workflow.wait);
		const card = append(this.inner, $(`.volt-fleet-issue-page-agent.stage-${issue.workflow.stage}${bad ? '.bad' : ''}${issue.workflow.group === 'needsYou' ? '.waits' : ''}`));
		const head = append(card, $('.head'));
		const glyph = append(head, $('span'));
		drawGlyph(glyph, issue.workflow.stage, issue.workflow.wait as never);
		append(head, $('span.name')).textContent = stageName(issue.workflow.stage);
		append(head, $('span.meta')).textContent = issueMeta(issue, Date.now());
		append(head, $('span.spacer'));
		const running = issue.chats.find(chat => chat.status === 'running');
		if (running?.lastPromptAt) {
			const live = append(head, $('span.live'));
			append(live, $('span.pulse'));
			append(live, $('span')).textContent = shortTime(Date.now() - running.lastPromptAt);
		}

		// The track: a node per step, joined; done ones filled, the current one ringed.
		const track = append(card, $('.track'));
		issue.workflow.steps.forEach((step, index) => {
			const node = append(track, $(`.node.${step.state}${step.state === 'current' && bad ? '.bad' : ''}`));
			if (index > 0) {
				append(node, $(`span.join.${issue.workflow.steps[index - 1].state === 'done' && step.state !== 'todo' ? 'done' : 'todo'}`));
			}
			const dot = append(node, $('span.dot'));
			if (step.state === 'done') {
				dot.appendChild(renderIcon(Codicon.check));
			}
			append(node, $('span.label')).textContent = stageName(step.stage);
			const line = this.actions.stepLine(issue, step.stage, step.state, Date.now());
			if (line) {
				setAgentTooltip(node, line);
			}
		});

		const current = issue.workflow.steps.find(step => step.state === 'current');
		const line = current ? this.actions.stepLine(issue, current.stage, current.state, Date.now()) : undefined;
		if (line) {
			// The notice sits under the card, outside its border; the card keeps the track and the actions.
			const holder = append(this.inner, $(`.volt-fleet-issue-page-callout.stage-${issue.workflow.stage}${bad ? '.bad' : ''}`));
			const callout = append(holder, $('.callout'));
			callout.appendChild(renderIcon(bad ? Codicon.warning : issue.workflow.group === 'needsYou' ? Codicon.bellDot : running ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.info));
			append(callout, $('span')).textContent = line;
		}

		// The decision leads on its own; the rest sit together in one quiet segmented group.
		const bar = append(card, $('.actions'));
		const primary = this.actions.primaryAction(issue);
		if (primary) {
			const button = this.docStore.add(createVoltButton(bar, 'primary', { supportIcons: true }));
			if (primary.icon === Codicon.send) {
				// Starting or opening the drafted chat: the New Chat paper plane.
				button.label = primary.label;
				button.element.prepend(createHomeNewChatIcon());
			} else {
				button.label = `$(${primary.icon.id}) ${primary.label}`;
			}
			setAgentTooltip(button.element, primary.label, isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter');
			this.docStore.add(button.onDidClick(primary.run));
		}
		const secondary = this.actions.secondaryActions(issue);
		if (secondary.length) {
			const group = append(bar, $('.group'));
			group.setAttribute('role', 'group');
			for (const action of secondary) {
				const button = this.docStore.add(createVoltButton(group, 'ghost', { supportIcons: true }));
				if (action.id === 'another') {
					// A new agent is a new chat: the same glyph as New Chat.
					button.label = action.label;
					button.element.prepend(createHomeNewChatIcon());
				} else {
					button.label = `$(${action.icon.id}) ${action.label}`;
				}
				setAgentTooltip(button.element, action.label);
				this.docStore.add(button.onDidClick(action.run));
			}
		}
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
			this.linkActions.add(addDisposableListener(link, EventType.CLICK, () => void this.commands.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref: issue.ref, ...(issue.root ? { root: issue.root } : {}) })));
		});
		const project = issue.projectName ?? issue.chats[0]?.workspaceLabel;
		if (project) {
			addRow(localize('voltFleetIssue.project', "Project"), cell => {
				append(cell, $('span')).textContent = project;
			});
		}
	}

	private paintLinks(issue: IFleetIssue): void {
		const now = Date.now();
		const rows: LinkRow[] = [
			...issue.chats.map((chat): LinkRow => ({
				kind: 'chat',
				id: chat.id,
				title: chat.title || localize('voltFleetIssue.untitled', "Untitled chat"),
				status: chat.status,
				...(chat.attention ? { attention: chat.attention } : {}),
				sub: [modelName(chat.model), chat.worktreeBranch, shortTime(now - chat.updatedAt)].filter(Boolean).join(' \u00b7 '),
			})),
			...issue.pullRequests.map((pr): LinkRow => ({
				kind: 'pr',
				id: pr.key,
				title: `#${pr.number} ${pr.snapshot?.title ?? ''}`.trim(),
				url: pr.url,
				merged: pr.snapshot?.state === 'merged',
				sub: [pr.snapshot?.state, pr.snapshot && pr.snapshot.checks.state !== 'none' ? localize('voltFleetIssue.checks', "checks {0}", pr.snapshot.checks.state) : undefined].filter(Boolean).join(' \u00b7 '),
				...(issue.chats[0] ? { chatId: issue.chats[0].id } : {}),
			})),
		];
		const signature = JSON.stringify(rows);
		if (signature === this.linksShown) {
			return;
		}
		this.linksShown = signature;
		this.linksCount.textContent = issue.chats.length ? String(issue.chats.length) : '';
		this.linksSection.classList.toggle('empty', !rows.length);
		this.linksHost.style.height = `${rows.length * LINK_ROW_HEIGHT}px`;
		this.links.splice(0, this.links.length, rows);
		this.links.layout(rows.length * LINK_ROW_HEIGHT, this.linksHost.clientWidth || undefined);
		if (!rows.length) {
			clearNode(this.linksHost);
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
		const save = store.add(createVoltButton(foot, 'primary'));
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
