/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's Inbox and Chats: the agent list's chats (home/agentHomePane.ts) drawn the way the
// phone app draws them. A large title, tabs with counts, a search field, and rows that say what a
// chat is doing: its project, its status in the status' colour, its title and latest line. The
// desktop's list stays underneath and still does the work: opening a chat, the row menu, the
// Inbox's rules. Phones only; tablets and the desktop keep the agent list as it is.

import './media/voltMobileHome.css';
import { $, addDisposableListener, append, getWindow, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../../base/browser/ui/list/list.js';
import { voltFocusForUser } from '../../../../../../base/browser/ui/voltMobile/voltFocusGuard.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { getVoltViewport, VoltFormFactor } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRunGroupService } from '../../../../../services/voltRuntime/common/runGroups/runGroups.js';
import { uriFromStoredRoot } from '../../../../../services/voltRuntime/common/sessionContext.js';
import { sessionStamp } from '../../../common/agentSessionStatus.js';
import { IAgentThreadAttentionService } from '../../attention/agentThreadAttention.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID } from '../../editor/agentEditorInput.js';
import { sessionFolders } from '../../home/agentHomeFilter.js';
import { agentHomeLiveWork, AgentHomeStatusBadgeKind, AgentHomeWorkState, compactSessionAge, sameLiveWork, sessionStatusBadge } from '../../home/agentHomeModel.js';
import { agentHomeList, AgentHomePane, onDidChangeAgentHomePlace } from '../../home/agentHomePane.js';
import { isScratchSession } from '../../home/agentHomeWorkspace.js';
import { IAgentInboxService } from '../../home/agentInboxService.js';
import { IAgentThreadLifecycleService } from '../../home/agentThreadLifecycle.js';
import { OPEN_RUN_GROUP_COMMAND_ID } from '../../runGroups/agentRunGroupCommands.js';
import { avatarToneOf, createMobileAvatar, IVoltMobileAvatarElement } from './voltMobileAvatar.js';
import {
	chatPreview, chatsRows, chatsTabCounts, chatsTabLabel, chatWaitingCount, chatWhereLine, inboxBadge, inboxEmptyText, inboxTabChats, inboxTabCounts, inboxTabLabel, isWorkingChat, IVoltMobileChatProject, IVoltMobileChatView,
	IVoltMobileHomeContext, IVoltMobileRunGroup, listedChats, mobileAvatar, mobileHomeRowHeight, runGroupSummary, VOLT_MOBILE_CHATS_TABS, VOLT_MOBILE_INBOX_TABS, VoltMobileChatsTab, VoltMobileHomeRow, VoltMobileInboxTab,
} from './voltMobileHomeModel.js';
import { VOLT_MOBILE_STATUS_PILL_ROOM } from './voltMobilePresenceModel.js';

/** The two places of the agent list the phone draws itself. */
type VoltMobileHomePlace = 'inbox' | 'chats';

/** Changes that land together (a chat switch fires several) share one rebuild. */
const REFRESH_DELAY_MS = 50;
/** Typing narrows the list once the fingers rest, so every key shows in the field at once. */
const SEARCH_DELAY_MS = 90;
/** Ages ("2m") and working clocks move on. */
const CLOCK_TICK_MS = 30_000;

type ChatRow = Extract<VoltMobileHomeRow, { type: 'chat' }>;
type SectionRow = Extract<VoltMobileHomeRow, { type: 'section' }>;
type ProjectRow = Extract<VoltMobileHomeRow, { type: 'project' }>;
type RunGroupRow = Extract<VoltMobileHomeRow, { type: 'runGroup' }>;

function setIcon(slot: HTMLElement, icon: ThemeIcon): void {
	slot.replaceChildren(renderIcon(icon));
}

class HomeDelegate implements IListVirtualDelegate<VoltMobileHomeRow> {
	getHeight(row: VoltMobileHomeRow): number {
		return mobileHomeRowHeight(row);
	}
	getTemplateId(row: VoltMobileHomeRow): string {
		return row.type;
	}
}

interface IChatTemplate {
	readonly row: HTMLElement;
	readonly avatar: IVoltMobileAvatarElement;
	readonly title: HTMLElement;
	readonly pin: HTMLElement;
	readonly state: HTMLElement;
	readonly where: HTMLElement;
	readonly preview: HTMLElement;
	readonly count: HTMLElement;
}

/**
 * Every row kind shares the chat row's frame: a round avatar, the title with its time at the row's
 * end, then the quiet lines and a count. The list's own row element is left alone.
 */
function chatTemplate(container: HTMLElement): IChatTemplate {
	const row = append(container, $('.volt-mobile-home-row'));
	const avatar = createMobileAvatar(row);
	const body = append(row, $('.body'));
	const top = append(body, $('.top'));
	const title = append(top, $('span.title'));
	const pin = append(top, $('span.pin'));
	pin.appendChild(renderIcon(Codicon.pinned));
	const state = append(top, $('span.state'));
	const bottom = append(body, $('.bottom'));
	const sub = append(bottom, $('.sub'));
	const where = append(sub, $('span.where'));
	const preview = append(sub, $('span.preview'));
	const count = append(bottom, $('span.count'));
	return { row, avatar, title, pin, state, where, preview, count };
}

/** The dot on a comparison's avatar, by how far its runs got. */
function runGroupKind(status: IVoltMobileRunGroup['status']): AgentHomeStatusBadgeKind {
	switch (status) {
		case 'needsInput': return 'input';
		case 'running': return 'working';
		case 'failed': return 'failed';
		case 'stopped': return 'stopped';
		case 'done': return 'done';
	}
}

class ChatRenderer implements IListRenderer<VoltMobileHomeRow, IChatTemplate> {
	readonly templateId = 'chat';

	renderTemplate(container: HTMLElement): IChatTemplate {
		return chatTemplate(container);
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IChatTemplate): void {
		const { view } = element as ChatRow;
		const kind = view.badge?.kind;
		template.row.className = `volt-mobile-home-row chat${kind ? ` kind-${kind}` : ''}${view.dim ? ' dim' : ''}${view.unread ? ' is-unread' : ''}${view.preview ? ' has-preview' : ''}`;
		template.avatar.set(view.avatar ?? mobileAvatar(view.project || view.title), avatarToneOf(kind, view.unread));
		template.title.textContent = view.title;
		template.pin.hidden = !view.pinned;
		template.state.textContent = view.badge?.label ?? view.age;
		template.state.classList.toggle('is-status', !!view.badge);
		// Where the chat works leads its latest lines, quieter than them; alone, it is the whole line.
		const where = chatWhereLine(view);
		// allow-any-unicode-next-line
		template.where.textContent = view.preview ? (where ? `${where} · ` : '') : where || localize('voltMobile.home.noProject', "No project");
		template.preview.textContent = view.preview?.text ?? '';
		template.preview.classList.toggle('error', !!view.preview?.error);
		const count = view.count ?? 0;
		template.count.hidden = count <= 0;
		template.count.textContent = count > 99 ? '99+' : String(count);
		template.count.classList.toggle('attention', kind === 'input');
	}

	disposeTemplate(): void { }
}

class RunGroupRenderer implements IListRenderer<VoltMobileHomeRow, IChatTemplate> {
	readonly templateId = 'runGroup';

	renderTemplate(container: HTMLElement): IChatTemplate {
		const template = chatTemplate(container);
		append(template.row, $('span.chevron')).appendChild(renderIcon(Codicon.chevronRight));
		template.pin.hidden = true;
		template.count.hidden = true;
		return template;
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IChatTemplate): void {
		const { group, age } = element as RunGroupRow;
		const kind = runGroupKind(group.status);
		template.row.className = `volt-mobile-home-row run-group kind-${kind}`;
		// A comparison is several chats: the stack stands where one chat's initial would.
		template.avatar.set(mobileAvatar(group.title), avatarToneOf(kind, false), Codicon.layers);
		template.title.textContent = group.title;
		template.state.textContent = age;
		template.state.classList.remove('is-status');
		template.where.textContent = runGroupSummary(group);
		template.preview.textContent = '';
	}

	disposeTemplate(): void { }
}

interface ISectionTemplate {
	readonly label: HTMLElement;
	readonly count: HTMLElement;
}

class SectionRenderer implements IListRenderer<VoltMobileHomeRow, ISectionTemplate> {
	readonly templateId = 'section';

	renderTemplate(container: HTMLElement): ISectionTemplate {
		// A title over rows, not one of them: it takes no hover or press (see voltMobileHome.css).
		container.classList.add('volt-mobile-home-section-row');
		const section = append(container, $('.volt-mobile-home-section'));
		return { label: append(section, $('span.label')), count: append(section, $('span.count')) };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: ISectionTemplate): void {
		const row = element as SectionRow;
		template.label.textContent = row.label;
		template.count.textContent = row.count === undefined ? '' : String(row.count);
	}

	disposeTemplate(): void { }
}

interface IProjectTemplate {
	readonly avatar: IVoltMobileAvatarElement;
	readonly name: HTMLElement;
	readonly path: HTMLElement;
	readonly count: HTMLElement;
}

class ProjectRenderer implements IListRenderer<VoltMobileHomeRow, IProjectTemplate> {
	readonly templateId = 'project';

	renderTemplate(container: HTMLElement): IProjectTemplate {
		const row = append(container, $('.volt-mobile-home-row.project'));
		const avatar = createMobileAvatar(row);
		const body = append(row, $('.body'));
		const name = append(body, $('.title'));
		const path = append(body, $('.path'));
		const count = append(row, $('span.tally'));
		append(row, $('span.chevron')).appendChild(renderIcon(Codicon.chevronRight));
		return { avatar, name, path, count };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IProjectTemplate): void {
		const { project } = element as ProjectRow;
		// The same picture its chats carry in the other tabs.
		template.avatar.set(mobileAvatar(project.name), project.working ? 'working' : undefined);
		template.name.textContent = project.name;
		template.path.textContent = project.path ?? '';
		template.count.textContent = project.working
			? localize('voltMobile.home.project.working', "{0} working", project.working)
			: String(project.chats);
		template.count.classList.toggle('working', project.working > 0);
	}

	disposeTemplate(): void { }
}

function rowAriaLabel(row: VoltMobileHomeRow): string {
	switch (row.type) {
		case 'section': return row.label;
		case 'project': return localize('voltMobile.home.project.aria', "Project {0}, {1} chats", row.project.name, row.project.chats);
		case 'runGroup': return `${row.group.title}, ${runGroupSummary(row.group)}`;
		case 'chat': return [row.view.title, row.view.badge?.label, row.view.project, row.view.unread ? localize('voltMobile.home.unread', "unread") : undefined].filter(Boolean).join(', ');
	}
}

/** What a rebuilt list is compared by: the same rows saying the same things are not set again. */
function rowSignature(row: VoltMobileHomeRow): string {
	switch (row.type) {
		case 'section': return `${row.id}|${row.label}|${row.count ?? ''}`;
		case 'project': return `${row.id}|${JSON.stringify(row.project)}`;
		case 'runGroup': return `${row.id}|${row.age}|${JSON.stringify(row.group)}`;
		case 'chat': return `${row.id}|${JSON.stringify(row.view)}`;
	}
}

interface ITab {
	readonly id: string;
	readonly button: HTMLButtonElement;
	readonly count: HTMLElement;
}

export class VoltMobileHome extends Disposable {

	private readonly element: HTMLElement;
	private readonly title: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly search: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly searchClear: HTMLButtonElement;
	private readonly tabsBar: HTMLElement;
	/** The pill the tabs sit in: one control, the picked tab a lighter pill inside it. */
	private readonly tabsTrack: HTMLElement;
	private readonly crumb: HTMLElement;
	private readonly crumbName: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly emptyIcon: HTMLElement;
	private readonly emptyTitle: HTMLElement;
	private readonly emptyBody: HTMLElement;
	private readonly emptyAction: HTMLElement;
	private readonly list: WorkbenchList<VoltMobileHomeRow>;

	private readonly placeStore = this._register(new DisposableStore());
	private tabs: ITab[] = [];
	private markRead: HTMLButtonElement | undefined;
	/** The header's magnifier: the search field is on the page only after a tap on it. */
	private searchButton: HTMLButtonElement | undefined;
	private searchOpen = false;

	private place: VoltMobileHomePlace | undefined;
	private inboxTab: VoltMobileInboxTab = 'all';
	private chatsTab: VoltMobileChatsTab = 'all';
	private query = '';
	/** The project opened from the Projects tab. */
	private project: IVoltMobileChatProject | undefined;
	private live: Map<string, AgentHomeWorkState>;
	private signature: string | undefined;

	private readonly refreshSoon = this._register(new RunOnceScheduler(() => this.refresh(), REFRESH_DELAY_MS));
	private readonly searchSoon = this._register(new RunOnceScheduler(() => this.refresh(true), SEARCH_DELAY_MS));
	private readonly clock = this._register(new RunOnceScheduler(() => this.refresh(), CLOCK_TICK_MS));

	private readonly inboxService: IAgentInboxService | undefined;
	private readonly runGroups: IAgentRunGroupService | undefined;

	constructor(
		readonly host: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ILabelService private readonly labelService: ILabelService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@IAgentThreadLifecycleService private readonly lifecycle: IAgentThreadLifecycleService,
	) {
		super();
		this.inboxService = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentInboxService));
		this.runGroups = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunGroupService));
		this.live = agentHomeLiveWork(orchestrator.getState());

		// The part becomes the page: the desktop's list stays in it, out of sight, and does the work.
		if (getWindow(host).getComputedStyle(host).position === 'static') {
			host.classList.add('volt-mobile-home-host');
		}
		this.element = append(host, $('.volt-mobile-home.hidden'));
		this._register(toDisposable(() => {
			this.element.remove();
			host.classList.remove('volt-mobile-home-host', 'volt-mobile-home-shown');
		}));

		const header = append(this.element, $('header.volt-mobile-home-header'));
		this.title = append(header, $('h1.title'));
		this.actions = append(header, $('.actions'));

		// The search field: a pill under the title, there only once the header's magnifier is tapped.
		// That tap is the user asking to type, so it alone gives the field the keyboard.
		this.search = append(this.element, $('.volt-mobile-home-search'));
		this.search.hidden = true;
		append(this.search, $('span.glass')).appendChild(renderIcon(Codicon.search));
		this.searchInput = append(this.search, $('input')) as HTMLInputElement;
		this.searchInput.type = 'search';
		this.searchInput.autocapitalize = 'none';
		this.searchInput.autocomplete = 'off';
		this.searchInput.spellcheck = false;
		this.searchInput.enterKeyHint = 'search';
		this.searchInput.setAttribute('autocorrect', 'off');
		this.searchClear = append(this.search, $('button.clear')) as HTMLButtonElement;
		this.searchClear.type = 'button';
		this.searchClear.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(this.searchInput, 'input', () => {
			this.query = this.searchInput.value;
			this.syncSearchClear();
			this.searchSoon.schedule();
		}));
		this._register(addDisposableListener(this.searchInput, 'keydown', e => {
			// Search on the keyboard puts it away: the list is what the user wants to see next.
			if (e.key === 'Enter') {
				this.searchInput.blur();
			}
		}));
		// The cross empties the field first; on an empty field it puts the search away.
		this._register(addDisposableListener(this.searchClear, 'click', () => {
			if (this.query) {
				this.setQuery('');
			} else {
				this.setSearchOpen(false);
			}
		}));
		this.syncSearchClear();

		this.tabsBar = append(this.element, $('.volt-mobile-home-tabs'));
		this.tabsTrack = append(this.tabsBar, $('.track'));
		this.tabsTrack.setAttribute('role', 'tablist');

		// One project's chats, opened from Projects: back to the projects from here.
		this.crumb = append(this.element, $('.volt-mobile-home-crumb'));
		this.crumb.hidden = true;
		const back = append(this.crumb, $('button.back')) as HTMLButtonElement;
		back.type = 'button';
		back.appendChild(renderIcon(Codicon.chevronLeft));
		append(back, $('span')).textContent = localize('voltMobile.home.tab.projects', "Projects");
		this.crumbName = append(this.crumb, $('span.name'));
		this._register(addDisposableListener(back, 'click', () => this.openProject(undefined)));

		this.listHost = append(this.element, $('.volt-mobile-home-list'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<VoltMobileHomeRow>, 'VoltMobileHome', this.listHost, new HomeDelegate(), [new ChatRenderer(), new RunGroupRenderer(), new SectionRenderer(), new ProjectRenderer()], {
			identityProvider: { getId: (row: VoltMobileHomeRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			// The status pill floats over the list's foot: the last row scrolls clear of it.
			paddingBottom: VOLT_MOBILE_STATUS_PILL_ROOM,
			accessibilityProvider: {
				getWidgetAriaLabel: () => this.place === 'inbox' ? localize('voltMobile.nav.inbox', "Inbox") : localize('voltMobile.nav.chats', "Chats"),
				getAriaLabel: rowAriaLabel,
			},
		}));
		this._register(this.list.onDidOpen(e => e.element && this.openRow(e.element)));
		// A long press: the chat's own menu (pin, settle, snooze, archive...), as a sheet on a phone.
		this._register(this.list.onContextMenu(e => {
			if (e.element?.type !== 'chat') {
				return;
			}
			e.browserEvent.preventDefault();
			e.browserEvent.stopPropagation();
			voltHaptic('press');
			agentHomeList()?.showSessionMenu(e.element.session, isHTMLElement(e.anchor) ? e.anchor : { x: e.anchor.posx, y: e.anchor.posy });
		}));

		this.empty = append(this.element, $('.volt-mobile-home-empty'));
		this.empty.hidden = true;
		this.emptyIcon = append(this.empty, $('span.glyph'));
		this.emptyTitle = append(this.empty, $('.title'));
		this.emptyBody = append(this.empty, $('.body'));
		this.emptyAction = append(this.empty, $('.action'));
		const newChat = this._register(createVoltButton(this.emptyAction, 'secondary'));
		newChat.label = localize('voltMobile.home.newChat', "New Chat");
		this._register(newChat.onDidClick(() => this.newChat()));

		// The list fills what the header, the search and the tabs leave.
		const observer = new ResizeObserver(() => this.layout());
		observer.observe(this.listHost);
		this._register(toDisposable(() => observer.disconnect()));

		const changed = () => this.isShown() && this.refreshSoon.schedule();
		this._register(history.onDidChange(changed));
		this._register(attention.onDidChange(changed));
		if (this.inboxService) {
			this._register(this.inboxService.onDidChange(changed));
		}
		if (this.runGroups) {
			this._register(this.runGroups.onDidChange(changed));
		}
		// A turn starting or subagents finishing moves a chat in or out of Working before history says so.
		this._register(orchestrator.onDidChange(() => {
			const live = agentHomeLiveWork(orchestrator.getState());
			if (!sameLiveWork(this.live, live)) {
				this.live = live;
				changed();
			}
		}));
	}

	/**
	 * Shows the page on `place`. Called again whenever the window changes (the drawer opening, the
	 * keyboard, a turn of the phone): the rows are worked out again, since nothing was while the
	 * page was out of sight.
	 */
	show(place: VoltMobileHomePlace): void {
		const wasHidden = this.element.classList.contains('hidden');
		this.element.classList.remove('hidden');
		this.host.classList.add('volt-mobile-home-shown');
		if (place === this.place && !wasHidden) {
			this.refreshSoon.schedule();
			return;
		}
		if (place !== this.place) {
			this.place = place;
			this.project = undefined;
			this.setSearchOpen(false, false);
			this.renderPlace();
			this.list.scrollTop = 0;
		}
		this.live = agentHomeLiveWork(this.orchestrator.getState());
		this.refresh(true);
	}

	hide(): void {
		this.element.classList.add('hidden');
		this.host.classList.remove('volt-mobile-home-shown');
		this.refreshSoon.cancel();
		this.clock.cancel();
	}

	private isShown(): boolean {
		return !this.element.classList.contains('hidden');
	}

	private layout(): void {
		const height = this.listHost.clientHeight;
		const width = this.listHost.clientWidth;
		if (height > 0 && width > 0) {
			this.list.layout(height, width);
		}
	}

	/** The header, its actions and the tabs of the place on screen. */
	private renderPlace(): void {
		this.placeStore.clear();
		this.actions.replaceChildren();
		this.tabsTrack.replaceChildren();
		this.tabs = [];
		this.markRead = undefined;
		this.searchButton = undefined;
		const inbox = this.place === 'inbox';
		this.element.dataset.place = this.place;
		this.title.textContent = inbox ? localize('voltMobile.nav.inbox', "Inbox") : localize('voltMobile.nav.chats', "Chats");

		if (!inbox) {
			const search = this.searchButton = this.action(Codicon.search, localize('voltMobile.home.search', "Search"));
			search.setAttribute('aria-expanded', String(this.searchOpen));
			this.placeStore.add(addDisposableListener(search, 'click', () => {
				voltHaptic('tick');
				this.setSearchOpen(!this.searchOpen);
			}));
		}
		if (inbox) {
			const label = localize('voltMobile.inbox.markAllRead', "Mark All as Read");
			const button = this.markRead = this.action(Codicon.checkAll, label);
			button.hidden = true;
			this.placeStore.add(addDisposableListener(button, 'click', () => {
				voltHaptic('tick');
				// Gone from the header at once; the chats follow when the computer answers.
				button.hidden = true;
				void this.lifecycle.markAllRead();
			}));
		} else {
			const button = this.action(Codicon.add, localize('voltMobile.home.newChat', "New Chat"));
			this.placeStore.add(addDisposableListener(button, 'click', () => this.newChat()));
		}

		const ids: readonly string[] = inbox ? VOLT_MOBILE_INBOX_TABS : VOLT_MOBILE_CHATS_TABS;
		for (const id of ids) {
			const button = append(this.tabsTrack, $('button.volt-mobile-home-tab')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('role', 'tab');
			button.dataset.tab = id;
			append(button, $('span.label')).textContent = inbox ? inboxTabLabel(id as VoltMobileInboxTab) : chatsTabLabel(id as VoltMobileChatsTab);
			const count = append(button, $('span.count'));
			count.hidden = true;
			this.placeStore.add(addDisposableListener(button, 'click', () => this.pickTab(id)));
			this.tabs.push({ id, button, count });
		}
		this.syncTabs();
	}

	private action(icon: ThemeIcon, label: string): HTMLButtonElement {
		const button = append(this.actions, $('button.volt-mobile-home-action')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		button.appendChild(renderIcon(icon));
		return button;
	}

	private get tab(): string {
		return this.place === 'inbox' ? this.inboxTab : this.chatsTab;
	}

	private pickTab(id: string): void {
		if (id === this.tab && !this.project) {
			// The tab you are on, again: back to its top.
			this.list.scrollTop = 0;
			return;
		}
		voltHaptic('tick');
		if (this.place === 'inbox') {
			this.inboxTab = id as VoltMobileInboxTab;
		} else {
			this.chatsTab = id as VoltMobileChatsTab;
		}
		this.project = undefined;
		// The tab lights and the rows change in the same frame: nothing waits on the computer.
		this.syncTabs();
		this.refresh(true);
		this.list.scrollTop = 0;
	}

	private syncTabs(): void {
		for (const tab of this.tabs) {
			const on = tab.id === this.tab;
			tab.button.classList.toggle('selected', on);
			tab.button.setAttribute('aria-selected', String(on));
			if (on) {
				// The picked tab stays in view. Not scrollIntoView: that also scrolls the workbench's own boxes.
				const bar = this.tabsBar;
				const left = tab.button.offsetLeft - 16;
				const right = tab.button.offsetLeft + tab.button.offsetWidth + 16;
				if (left < bar.scrollLeft) {
					bar.scrollLeft = Math.max(0, left);
				} else if (right > bar.scrollLeft + bar.clientWidth) {
					bar.scrollLeft = right - bar.clientWidth;
				}
			}
		}
		const inProject = this.place === 'chats' && this.chatsTab === 'projects' && !!this.project;
		this.tabsBar.hidden = inProject;
		this.crumb.hidden = !inProject;
		this.crumbName.textContent = this.project?.name ?? '';
		this.searchInput.placeholder = this.chatsTab === 'projects' && !this.project
			? localize('voltMobile.home.search.projects', "Find a project")
			: localize('voltMobile.home.search.chats', "Search chats");
		this.searchInput.setAttribute('aria-label', this.searchInput.placeholder);
	}

	private setCounts(counts: Readonly<Record<string, number | undefined>>): void {
		for (const tab of this.tabs) {
			const n = counts[tab.id] ?? 0;
			tab.count.hidden = n <= 0;
			tab.count.textContent = n > 99 ? '99+' : String(n);
			tab.button.classList.toggle('attention', tab.id === 'needs' && n > 0);
		}
	}

	private setQuery(query: string, refresh = true): void {
		this.query = query;
		this.searchInput.value = query;
		this.syncSearchClear();
		if (refresh) {
			this.refresh(true);
		}
	}

	private syncSearchClear(): void {
		this.searchClear.setAttribute('aria-label', this.query
			? localize('voltMobile.home.search.clear', "Clear Search")
			: localize('voltMobile.home.search.close', "Close Search"));
	}

	/**
	 * Shows the search field under the title, or puts it away with what was typed in it. Opened by
	 * the magnifier, the field takes the keyboard: that tap asked for it. Nothing else focuses it.
	 */
	private setSearchOpen(open: boolean, refresh = true): void {
		const had = this.query;
		this.searchOpen = open;
		this.search.hidden = !open;
		this.searchButton?.classList.toggle('active', open);
		this.searchButton?.setAttribute('aria-expanded', String(open));
		if (open) {
			voltFocusForUser(this.searchInput);
			return;
		}
		this.searchInput.blur();
		this.setQuery('', refresh && !!had);
	}

	private openProject(project: IVoltMobileChatProject | undefined): void {
		voltHaptic('tick');
		this.project = project;
		this.setQuery('', false);
		this.syncTabs();
		this.refresh(true);
		this.list.scrollTop = 0;
	}

	private newChat(): void {
		voltHaptic('tick');
		void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
	}

	private openRow(row: VoltMobileHomeRow): void {
		switch (row.type) {
			case 'section':
				return;
			case 'project':
				this.openProject(row.project);
				return;
			case 'runGroup':
				voltHaptic('tick');
				void Promise.resolve(this.commandService.executeCommand(OPEN_RUN_GROUP_COMMAND_ID, row.group.id)).finally(() => this.leave());
				return;
			case 'chat': {
				voltHaptic('tick');
				const pane = agentHomeList();
				// The desktop's list opens it (a Scratch board's chat opens on its board); leaving the
				// list for the chat is the layout's doing, unless that chat was on screen already.
				void Promise.resolve(pane ? pane.showChat(row.session.id) : this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, row.session.id, { preserveFocus: true })).finally(() => this.leave());
				return;
			}
		}
	}

	/** Out of the list and onto what was picked, when picking it changed no editor (the chat was the one open). */
	private leave(): void {
		// Back in the list later, no row reads as picked.
		this.list.setSelection([]);
		this.list.setFocus([]);
		if (this.isShown() && this.layoutService.mainContainer.classList.contains('volt-agent-drawer-open')) {
			this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		}
	}

	private projectOf(session: IAgentSessionMeta, pane: AgentHomePane | undefined): IVoltMobileChatProject {
		if (isScratchSession(session)) {
			return { key: '', name: '' };
		}
		const folder = sessionFolders(session)[0];
		const uri = folder ? uriFromStoredRoot(folder) : undefined;
		const name = pane?.sessionContext(session).project || (uri ? basename(uri) : undefined) || session.workspaceLabel || '';
		return { key: folder ?? session.workspaceLabel ?? '', name, path: uri ? this.labelService.getUriLabel(uri) : undefined };
	}

	private viewOf(session: IAgentSessionMeta, pane: AgentHomePane | undefined, context: IVoltMobileHomeContext, now: number): IVoltMobileChatView {
		const title = (pane?.titleOf(session) ?? session.title) || localize('voltMobile.home.untitled', "New Chat");
		const where = pane?.sessionContext(session);
		const unread = context.isUnread(session);
		const status = pane?.limitBadge(session.id) ?? sessionStatusBadge(session, now, context.live.get(session.id), !unread);
		const badge = this.place === 'inbox' ? inboxBadge(status, context.inbox.get(session.id)) : status;
		const tags: IVoltMobileChatView['tags'][number][] = [];
		if (session.hasDraft && badge?.kind !== 'draft') {
			tags.push({ icon: 'draft', text: localize('voltMobile.home.tag.draft', "Draft") });
		}
		// Queued prompts and subagents are read only for a chat at work: they are the orchestrator's to count.
		if (pane && isWorkingChat(session, context)) {
			const load = pane.sessionLoad(session.id);
			if (load.queued) {
				tags.push({ icon: 'queue', text: localize('voltMobile.home.tag.queued', "{0} queued", load.queued) });
			}
			if (load.agents) {
				tags.push({ icon: 'agents', text: load.agents === 1 ? localize('voltMobile.home.tag.subagent', "1 subagent") : localize('voltMobile.home.tag.subagents', "{0} subagents", load.agents) });
			}
		}
		const group = this.runGroups?.groupOf(session.id);
		if (group) {
			// allow-any-unicode-next-line
			tags.push({ icon: 'compare', text: localize('voltMobile.home.tag.compare', "Compare · {0} models", group.runs.length) });
		}
		const model = pane?.modelLabel(session) ?? session.model;
		if (model) {
			tags.push({ icon: 'model', text: model });
		}
		return {
			title,
			project: where?.project ?? (session.workspaceLabel || undefined),
			branch: where?.branch,
			badge,
			age: compactSessionAge(sessionStamp(session), now),
			unread,
			pinned: !!session.pinned,
			dim: !!session.settled || !!session.snoozed || !!session.archived,
			preview: chatPreview(session, title),
			tags,
			avatar: mobileAvatar(where?.project || session.workspaceLabel || title),
			count: chatWaitingCount(session, unread),
		};
	}

	private runGroupViews(): IVoltMobileRunGroup[] {
		if (!this.runGroups) {
			return [];
		}
		const service = this.runGroups;
		return service.list()
			.filter(group => !group.archived)
			.sort((a, b) => b.createdAt - a.createdAt)
			.map(group => {
				const rollup = service.rollup(group.id);
				return { id: group.id, title: group.title, createdAt: group.createdAt, models: group.runs.length, status: rollup.status, live: rollup.live, done: rollup.done, failed: rollup.failed };
			});
	}

	/** Works the rows out again and sets them when they differ from the ones drawn. `now`: not on the next tick. */
	private refresh(force = false): void {
		this.refreshSoon.cancel();
		this.searchSoon.cancel();
		if (!this.place || !this.isShown()) {
			return;
		}
		// Out of sight (the drawer is closed): the next show rebuilds.
		if (!force && this.element.offsetWidth === 0) {
			return;
		}
		const pane = agentHomeList();
		const now = Date.now();
		const all = this.history.list({ includeArchived: true, inWindow: true });
		const known = new Set(all.map(session => session.id));
		const sessions = listedChats(all, session => {
			if (session.subagent || this.history.isSubagentSession?.(session.id)) {
				return true;
			}
			// A side chat is reached from its chat, while that chat is still there.
			const parent = session.parentId ?? this.history.sessionParent(session.id);
			return !!parent && known.has(parent);
		});
		const context: IVoltMobileHomeContext = {
			inbox: this.inboxService?.model.entries ?? new Map(),
			live: this.live,
			isUnread: session => !!session.unread || this.attention.isUnread(session.id),
		};
		const views = new Map<string, IVoltMobileChatView>();
		const viewOf = (session: IAgentSessionMeta) => {
			let view = views.get(session.id);
			if (!view) {
				view = this.viewOf(session, pane, context, now);
				views.set(session.id, view);
			}
			return view;
		};
		const projects = new Map<string, IVoltMobileChatProject>();
		const projectOf = (session: IAgentSessionMeta) => {
			let project = projects.get(session.id);
			if (!project) {
				project = this.projectOf(session, pane);
				projects.set(session.id, project);
			}
			return project;
		};

		let rows: VoltMobileHomeRow[];
		if (this.place === 'inbox') {
			const counts = inboxTabCounts(sessions, context);
			// "All" is the page itself: its count is the badge on the bar's Inbox.
			this.setCounts({ ...counts, all: 0 });
			if (this.markRead) {
				this.markRead.hidden = !sessions.some(session => !session.archived && context.isUnread(session));
			}
			rows = inboxTabChats(this.inboxTab, sessions, context).map(session => ({ type: 'chat', id: `chat:${session.id}`, session, view: viewOf(session) }));
		} else {
			const counts = chatsTabCounts(sessions, context);
			this.setCounts({ needs: counts.needs, working: counts.working, unread: counts.unread, pinned: counts.pinned });
			rows = chatsRows({
				tab: this.chatsTab,
				query: this.query,
				projectKey: this.project?.key,
				sessions,
				context,
				projectOf,
				viewOf,
				runGroups: this.runGroupViews(),
				ageOf: at => compactSessionAge(at, now),
			});
		}

		const signature = `${this.place}|${this.tab}|${this.project?.key ?? ''}\n${rows.map(rowSignature).join('\n')}`;
		if (signature !== this.signature) {
			this.signature = signature;
			const scrollTop = this.list.scrollTop;
			this.layout();
			this.list.splice(0, this.list.length, rows);
			this.list.scrollTop = scrollTop;
		}
		this.renderEmpty(rows.length === 0);
		this.clock.schedule();
	}

	private renderEmpty(empty: boolean): void {
		this.empty.hidden = !empty;
		this.listHost.classList.toggle('is-empty', empty);
		if (!empty) {
			return;
		}
		let text: { readonly title: string; readonly body?: string };
		let icon = Codicon.comment;
		let offerNewChat = false;
		if (this.place === 'inbox') {
			text = inboxEmptyText(this.inboxTab);
			icon = Codicon.inbox;
		} else if (this.query.trim()) {
			text = { title: this.chatsTab === 'projects' && !this.project ? localize('voltMobile.home.empty.noProjectsMatch', "No projects match") : localize('voltMobile.home.empty.noChatsMatch', "No chats match") };
			icon = Codicon.search;
		} else if (this.chatsTab === 'projects' && !this.project) {
			text = { title: localize('voltMobile.home.empty.projects', "No projects yet"), body: localize('voltMobile.home.empty.projectsBody', "Chats you start in a folder on your computer group under it here.") };
			icon = Codicon.folder;
		} else if (this.chatsTab === 'all') {
			text = { title: localize('voltMobile.home.empty.chats', "No chats yet"), body: localize('voltMobile.home.empty.chatsBody', "Start one here, or in Volt on your computer.") };
			offerNewChat = true;
		} else {
			text = { title: localize('voltMobile.home.empty.none', "Nothing here"), body: localize('voltMobile.home.empty.noneBody', "No chat is {0} right now.", chatsTabLabel(this.chatsTab).toLowerCase()) };
		}
		setIcon(this.emptyIcon, icon);
		this.emptyTitle.textContent = text.title;
		this.emptyBody.textContent = text.body ?? '';
		this.emptyBody.hidden = !text.body;
		this.emptyAction.hidden = !offerNewChat;
	}
}

/**
 * Puts {@link VoltMobileHome} over the agent list while a phone shows its Inbox or its chats, and
 * takes it away everywhere else: the Library and the other places, a tablet, a desktop browser.
 */
class VoltMobileHomeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMobileHome';

	private readonly view = this._register(new MutableDisposable<VoltMobileHome>());
	private readonly retry: RunOnceScheduler;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
	) {
		super();
		const viewport = getVoltViewport();
		const sync = () => this.sync(viewport?.state.formFactor === VoltFormFactor.Phone);
		this.retry = this._register(new RunOnceScheduler(sync, 100));
		if (!viewport) {
			return;
		}
		this._register(viewport.onDidChange(sync));
		this._register(onDidChangeAgentHomePlace(sync));
		// The drawer opening is the page coming on screen.
		this._register(layoutService.onDidChangePartVisibility(sync));
		sync();
	}

	private sync(phone: boolean): void {
		const pane = phone ? agentHomeList() : undefined;
		const place = pane?.place === 'inbox' || pane?.place === 'chats' ? pane.place : undefined;
		// The workbench part the list is in: the page covers all of it.
		const host = place ? pane?.element.closest<HTMLElement>('.part') : undefined;
		if (!place || !host) {
			// The list says where it is while it is being built, before it is in the window: look again.
			if (place && !this.retry.isScheduled()) {
				this.retry.schedule();
			}
			if (phone) {
				this.view.value?.hide();
			} else {
				this.view.clear();
			}
			return;
		}
		if (this.view.value?.host !== host) {
			this.view.value = this.instantiationService.createInstance(VoltMobileHome, host);
		}
		this.view.value.show(place);
	}
}

registerWorkbenchContribution2(VoltMobileHomeContribution.ID, VoltMobileHomeContribution, WorkbenchPhase.AfterRestored);
