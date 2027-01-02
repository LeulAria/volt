/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's Home and Inbox: the agent list's chats (home/agentHomePane.ts) drawn the way the
// phone app draws them. Home is what the list's Chats place shows first: four counts, a grouped
// card into the full list, usage, and the latest chats. The full list of chats (tabs with counts,
// a search field, a row per chat) is a page pushed over Home, with a chevron back to it. The Inbox
// lists what waits on the user, each row with its status as an icon and a word in its colour. The
// desktop's list stays underneath and still does the work: opening a chat, the row menu, the
// Inbox's rules. Phones only; tablets and the desktop keep the agent list as it is.

import './media/voltMobileHome.css';
import { $, addDisposableListener, append, getWindow, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../../base/browser/ui/list/list.js';
import { voltFocusForUser } from '../../../../../../base/browser/ui/voltMobile/voltFocusGuard.js';
import { getVoltHost } from '../../../../../../base/browser/ui/voltMobile/voltHost.js';
import { setVoltSegment, VOLT_SEGMENT_LIST_CLASS } from '../../../../../../base/browser/ui/voltMobile/voltSegment.js';
import { VoltSegmentPosition } from '../../../../../../base/browser/ui/voltMobile/voltSegmentModel.js';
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
import { PersistentConnectionEventType } from '../../../../../../platform/remote/common/remoteAgentConnection.js';
import { IVoltUsageLimitGroup, IVoltUsageService, IVoltUsageSnapshot } from '../../../../../../platform/voltUsage/common/voltUsage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { IRemoteAgentService } from '../../../../../services/remote/common/remoteAgentService.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRunGroupService } from '../../../../../services/voltRuntime/common/runGroups/runGroups.js';
import { uriFromStoredRoot } from '../../../../../services/voltRuntime/common/sessionContext.js';
import { OPEN_AGENT_USAGE_COMMAND_ID } from '../../../../voltUsage/common/voltUsage.js';
import { sessionStamp } from '../../../common/agentSessionStatus.js';
import { IAgentThreadAttentionService } from '../../attention/agentThreadAttention.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID } from '../../editor/agentEditorInput.js';
import { sessionFolders } from '../../home/agentHomeFilter.js';
import { agentHomeLiveWork, AgentHomeStatusBadgeKind, AgentHomeWorkState, compactSessionAge, sameLiveWork, sessionStatusBadge } from '../../home/agentHomeModel.js';
import { agentHomeList, AgentHomePane, onDidChangeAgentHomePlace, OPEN_CHATS_COMMAND_ID } from '../../home/agentHomePane.js';
import { isScratchSession } from '../../home/agentHomeWorkspace.js';
import { IAgentInboxService } from '../../home/agentInboxService.js';
import { IAgentThreadLifecycleService } from '../../home/agentThreadLifecycle.js';
import { OPEN_RUN_GROUP_COMMAND_ID } from '../../runGroups/agentRunGroupCommands.js';
import { avatarToneOf, createMobileAvatar, createNewChatMark, IVoltMobileAvatarElement } from './voltMobileAvatar.js';
import { renderStrokeIcon, VoltMobileStrokeIcon } from './voltMobileNavigation.js';
import {
	chatCarriesLine, chatModelName, chatPlaceLine, chatPreview, chatsRows, chatsTabCounts, chatsTabLabel, chatWaitingCount, chatWhereLine, homeRows, homeRowSegments, homeUsage, inboxBadge, inboxEmptyText, inboxPreview, inboxRowMatches, inboxStatus, inboxTabChats,
	inboxTabCounts, inboxTabLabel, inboxTitleLines, isWorkingChat, IVoltMobileChatProject, IVoltMobileChatView, IVoltMobileHomeContext, IVoltMobileRunGroup, listedChats, mobileAvatar, mobileHomeRowHeight, modelHue, reconnectNotice,
	runGroupSummary, VOLT_MOBILE_CHATS_TABS, VOLT_MOBILE_HOME_STATS, VOLT_MOBILE_INBOX_TABS, VoltMobileChatsTab, VoltMobileHomeGroupTab, VoltMobileHomeRow, VoltMobileHomeStatTab, VoltMobileInboxStatusIcon, VoltMobileInboxTab,
} from './voltMobileHomeModel.js';
import { VOLT_MOBILE_STATUS_PILL_ROOM } from './voltMobilePresenceModel.js';

/** The two places of the agent list the phone draws itself. */
type VoltMobileHomePlace = 'inbox' | 'chats';
/** The Chats place is Home; the full list of chats is a page pushed over it. */
type VoltMobileChatsPage = 'home' | 'list';

/** Changes that land together (a chat switch fires several) share one rebuild. */
const REFRESH_DELAY_MS = 50;
/** Typing narrows the list once the fingers rest, so every key shows in the field at once. */
const SEARCH_DELAY_MS = 90;
/** Ages ("2m") and working clocks move on. */
const CLOCK_TICK_MS = 30_000;
/** Usage is read again this long after the last reading, while Home is on screen. */
const USAGE_RELOAD_MS = 60_000;
/** A page coming in or going back (voltMobileHome.css runs it this long), and a beat to be sure it ended. */
const PAGE_MOTION_MS = 240 + 40;
/**
 * What an Inbox row's title does not get of the row's width: the row's surface stands 16px from each
 * edge of the screen and pads 12px before and 16px after, and the status tile (40px) and the gap
 * after it (12px) lead the title.
 */
const INBOX_TITLE_INSET = 16 + 12 + 40 + 12 + 16 + 16;
/** Titles measured for the Inbox are kept, up to this many. */
const MEASURED_TITLES = 400;
const RELOAD_WINDOW_COMMAND_ID = 'workbench.action.reloadWindow';

/** What a tap on a part of a row does, by the part's `data-home-action`. */
const STAT_ACTION = 'tab:';
const SEE_ALL_ACTION = 'seeAll';

type ChatRow = Extract<VoltMobileHomeRow, { type: 'chat' }>;
type SectionRow = Extract<VoltMobileHomeRow, { type: 'section' }>;
type ProjectRow = Extract<VoltMobileHomeRow, { type: 'project' }>;
type RunGroupRow = Extract<VoltMobileHomeRow, { type: 'runGroup' }>;
type InboxRow = Extract<VoltMobileHomeRow, { type: 'inbox' }>;
type RecentRow = Extract<VoltMobileHomeRow, { type: 'recent' }>;
type NoticeRow = Extract<VoltMobileHomeRow, { type: 'notice' }>;
type StatsRow = Extract<VoltMobileHomeRow, { type: 'stats' }>;
type NavRow = Extract<VoltMobileHomeRow, { type: 'nav' }>;
type UsageRow = Extract<VoltMobileHomeRow, { type: 'usage' }>;
type HeadingRow = Extract<VoltMobileHomeRow, { type: 'heading' }>;

function setIcon(slot: HTMLElement, icon: ThemeIcon): void {
	slot.replaceChildren(renderIcon(icon));
}

/** The chat of a row that stands for one. */
function sessionOf(row: VoltMobileHomeRow | undefined): IAgentSessionMeta | undefined {
	return row?.type === 'chat' || row?.type === 'inbox' || row?.type === 'recent' ? row.session : undefined;
}

/**
 * The part of a row a tap landed on (a count's card, "See all"), by its `data-home-action`. The
 * list takes a finger's tap as its own gesture and no click follows it, so the parts of a row are
 * found from the list's open event: the finger's element is the gesture's `initialTarget`.
 */
function tappedAction(event: UIEvent | undefined): string | undefined {
	const target = (event as (UIEvent & { readonly initialTarget?: EventTarget | null }) | undefined)?.initialTarget ?? event?.target;
	return isHTMLElement(target) ? target.closest<HTMLElement>('[data-home-action]')?.dataset.homeAction : undefined;
}

/**
 * A row that frames cards and is not itself pressed: the list paints no hover, press or selection
 * on it (voltMobileHome.css), and the touch ripple gets a host without a size, so only the cards
 * in the row answer a finger.
 */
function frameRow(container: HTMLElement): void {
	container.classList.add('volt-mobile-home-frame-row');
	append(container, $('span.volt-ripple-host.volt-mobile-home-no-ripple'));
}

class HomeDelegate implements IListVirtualDelegate<VoltMobileHomeRow> {
	getHeight(row: VoltMobileHomeRow): number {
		return mobileHomeRowHeight(row);
	}
	getTemplateId(row: VoltMobileHomeRow): string {
		return row.type;
	}
}

//#region The list of chats: a row per chat, project and comparison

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
 * Every row kind of the list shares the chat row's frame: a round avatar, the title with its time
 * at the row's end, then the quiet lines and a count. The list's own row element is left alone.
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

/** Where a row stands in its group of segments (voltMobileHomeModel.ts `homeRowSegments`); none for a row that is no segment. */
type SegmentOf = (row: VoltMobileHomeRow) => VoltSegmentPosition | undefined;

class ChatRenderer implements IListRenderer<VoltMobileHomeRow, IChatTemplate> {
	readonly templateId = 'chat';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): IChatTemplate {
		return chatTemplate(container);
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IChatTemplate): void {
		const { view } = element as ChatRow;
		const kind = view.badge?.kind;
		template.row.className = `volt-mobile-home-row chat${kind ? ` kind-${kind}` : ''}${view.dim ? ' dim' : ''}${view.unread ? ' is-unread' : ''}${view.preview ? ' has-preview' : ''}`;
		setVoltSegment(template.row, this.segmentOf(element));
		// The chat's model leads the row, as on the desktop; the project is in the line under the title.
		template.avatar.setModel(view.provider, avatarToneOf(kind, view.unread));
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

	constructor(private readonly segmentOf: SegmentOf) { }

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
		setVoltSegment(template.row, this.segmentOf(element));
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
		// A title over rows, not one of them.
		frameRow(container);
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
	readonly row: HTMLElement;
	readonly avatar: IVoltMobileAvatarElement;
	readonly name: HTMLElement;
	readonly path: HTMLElement;
	readonly count: HTMLElement;
}

class ProjectRenderer implements IListRenderer<VoltMobileHomeRow, IProjectTemplate> {
	readonly templateId = 'project';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): IProjectTemplate {
		const row = append(container, $('.volt-mobile-home-row.project'));
		const avatar = createMobileAvatar(row);
		const body = append(row, $('.body'));
		const name = append(body, $('.title'));
		const path = append(body, $('.path'));
		const count = append(row, $('span.tally'));
		append(row, $('span.chevron')).appendChild(renderIcon(Codicon.chevronRight));
		return { row, avatar, name, path, count };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IProjectTemplate): void {
		const { project } = element as ProjectRow;
		setVoltSegment(template.row, this.segmentOf(element));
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

//#endregion

//#region Home's "Recent" and the Inbox: where a chat works, its title, its latest words, its model

interface IDetailTemplate {
	readonly row: HTMLElement;
	/** Before the lines, on a tile: the Inbox's status icon, or on Home the project's initial. */
	readonly lead: HTMLElement;
	readonly where: HTMLElement;
	readonly pin: HTMLElement;
	readonly state: HTMLElement;
	readonly title: HTMLElement;
	readonly preview: HTMLElement;
	readonly model: HTMLElement;
	readonly dot: HTMLElement;
	readonly modelName: HTMLElement;
	readonly carries: HTMLElement;
	/** The icon drawn in `lead`, so the same one is not drawn again. */
	leadIcon: string;
}

function detailTemplate(container: HTMLElement): IDetailTemplate {
	const row = append(container, $('.volt-mobile-home-detail'));
	const lead = append(row, $('span.lead'));
	lead.setAttribute('aria-hidden', 'true');
	const body = append(row, $('.body'));
	const meta = append(body, $('.meta'));
	const where = append(meta, $('span.where'));
	const pin = append(meta, $('span.pin'));
	pin.appendChild(renderIcon(Codicon.pinned));
	const state = append(meta, $('span.state'));
	const title = append(body, $('.title'));
	const preview = append(body, $('.preview'));
	const model = append(body, $('.model'));
	const dot = append(model, $('span.dot'));
	const modelName = append(model, $('span.name'));
	const carries = append(model, $('span.carries'));
	return { row, lead, where, pin, state, title, preview, model, dot, modelName, carries, leadIcon: '' };
}

/** One part of the line over the title: an icon and its words, as the desktop row's second line draws them. */
function placePart(parent: HTMLElement, icon: ThemeIcon, text: string, className: string): void {
	const part = append(parent, $(`span.part.${className}`));
	part.appendChild(renderIcon(icon));
	append(part, $('span.text')).textContent = text;
}

/**
 * Where the chat works, over its title: the project, its branch and its pull request, each with the
 * desktop row's icon (folder, branch, pull request). A chat with none of them says it has no project.
 */
function renderPlace(where: HTMLElement, view: IVoltMobileChatView): void {
	where.replaceChildren();
	if (view.project) {
		placePart(where, Codicon.folder, view.project, 'project');
	}
	if (view.branch) {
		placePart(where, Codicon.gitBranch, view.branch, 'branch');
	}
	if (view.pr) {
		placePart(where, view.pr.state === 'merged' ? Codicon.gitMerge : Codicon.gitPullRequest, `#${view.pr.number}${view.pr.more ? ` +${view.pr.more}` : ''}`, `pr state-${view.pr.state}`);
	}
	if (!where.childElementCount) {
		where.textContent = localize('voltMobile.home.noProject', "No project");
	}
	where.setAttribute('aria-label', chatPlaceLine(view) || localize('voltMobile.home.noProject', "No project"));
}

/**
 * The lines both kinds of row share. Which of them a chat has also decides the row's height (detailRowHeight).
 * `modelInAvatar`: the row's picture is the model's mark already, so its line drops the coloured dot.
 */
function renderDetail(template: IDetailTemplate, view: IVoltMobileChatView, preview: { readonly text: string; readonly error: boolean } | undefined, modelInAvatar = false): void {
	renderPlace(template.where, view);
	template.pin.hidden = !view.pinned;
	template.title.textContent = view.title;
	template.preview.hidden = !preview;
	template.preview.textContent = preview?.text ?? '';
	template.preview.classList.toggle('error', !!preview?.error);
	const model = chatModelName(view);
	const carries = chatCarriesLine(view);
	template.model.hidden = !model && !carries;
	template.dot.hidden = !model || modelInAvatar;
	if (model) {
		template.dot.style.background = `hsl(${modelHue(model)} 70% 56%)`;
	}
	template.modelName.textContent = model ?? '';
	// allow-any-unicode-next-line
	template.carries.textContent = model && carries ? ` · ${carries}` : carries;
}

function statusIcon(icon: VoltMobileInboxStatusIcon): ThemeIcon {
	switch (icon) {
		case 'limit': return Codicon.clock;
		case 'question': return Codicon.question;
		case 'approval': return Codicon.shield;
		case 'working': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'failed': return Codicon.error;
		case 'stopped': return Codicon.stopCircle;
		case 'done': return Codicon.pass;
		case 'other': return Codicon.circleLargeOutline;
	}
}

class InboxRenderer implements IListRenderer<VoltMobileHomeRow, IDetailTemplate> {
	readonly templateId = 'inbox';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): IDetailTemplate {
		return detailTemplate(container);
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IDetailTemplate): void {
		const { view, status } = element as InboxRow;
		template.row.className = `volt-mobile-home-detail inbox tone-${status?.tone ?? 'neutral'}${view.unread ? ' is-unread' : ''}${view.titleLines === 2 ? ' two-line' : ''}`;
		setVoltSegment(template.row, this.segmentOf(element));
		const icon = status?.icon ?? 'other';
		if (template.leadIcon !== icon) {
			template.leadIcon = icon;
			setIcon(template.lead, statusIcon(icon));
		}
		// What the chat waits on, in its colour; a chat with nothing to say shows its age.
		template.state.textContent = status?.label ?? view.age;
		template.state.classList.toggle('is-status', !!status);
		renderDetail(template, view, inboxPreview(view));
	}

	disposeTemplate(): void { }
}

interface IRecentTemplate extends IDetailTemplate {
	readonly avatar: IVoltMobileAvatarElement;
}

class RecentRenderer implements IListRenderer<VoltMobileHomeRow, IRecentTemplate> {
	readonly templateId = 'recent';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): IRecentTemplate {
		const template = detailTemplate(container);
		return { ...template, avatar: createMobileAvatar(template.lead) };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IRecentTemplate): void {
		const { view } = element as RecentRow;
		const kind = view.badge?.kind;
		template.row.className = `volt-mobile-home-detail recent${kind ? ` kind-${kind}` : ''}${view.unread ? ' is-unread' : ''}${view.dim ? ' dim' : ''}`;
		setVoltSegment(template.row, this.segmentOf(element));
		// The round picture before the lines: the chat's model, as the desktop's row leads with it, with a dot
		// for what the chat is doing or a reply not read yet. The model's dot on the last line would say it twice.
		template.avatar.setModel(view.provider, avatarToneOf(kind, view.unread));
		template.state.textContent = view.age;
		template.state.classList.remove('is-status');
		renderDetail(template, view, view.preview, !!view.provider);
	}

	disposeTemplate(): void { }
}

//#endregion

//#region Home's cards

interface IStatCard {
	readonly card: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
}

/**
 * Home's tiles draw the bottom bar's kind of icon: strokes on the 24px grid (Lucide's shapes), which
 * hold up at 20px on a tile where the editor's thin glyphs did not.
 */
const strokes = (...shapes: VoltMobileStrokeIcon): VoltMobileStrokeIcon => shapes;
const line = (d: string) => ['path', { d }] as const;

/** A bell with a dot, eight spokes, an envelope and a pin. */
const STAT_ICONS: Readonly<Record<VoltMobileHomeStatTab, VoltMobileStrokeIcon>> = {
	needs: strokes(
		line('M10.268 21a2 2 0 0 0 3.464 0'),
		line('M13.916 2.314A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.74 7.327A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673 9 9 0 0 1-.585-.665'),
		['circle', { cx: '18', cy: '8', r: '3' }],
	),
	working: strokes(line('M12 2v4'), line('m16.2 7.8 2.9-2.9'), line('M18 12h4'), line('m16.2 16.2 2.9 2.9'), line('M12 18v4'), line('m4.9 19.1 2.9-2.9'), line('M2 12h4'), line('m4.9 4.9 2.9 2.9')),
	unread: strokes(
		line('m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7'),
		['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2' }],
	),
	pinned: strokes(
		line('M12 17v5'),
		line('M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'),
	),
};

class StatsRenderer implements IListRenderer<VoltMobileHomeRow, ReadonlyMap<VoltMobileHomeStatTab, IStatCard>> {
	readonly templateId = 'stats';

	renderTemplate(container: HTMLElement): ReadonlyMap<VoltMobileHomeStatTab, IStatCard> {
		frameRow(container);
		const grid = append(container, $('.volt-mobile-home-stats'));
		const cards = new Map<VoltMobileHomeStatTab, IStatCard>();
		for (const tab of VOLT_MOBILE_HOME_STATS) {
			const card = append(grid, $('.volt-mobile-home-stat.volt-touch-card'));
			card.setAttribute('role', 'button');
			card.dataset.homeAction = `${STAT_ACTION}${tab}`;
			card.dataset.stat = tab;
			const icon = append(card, $('span.icon.volt-seg-tile'));
			icon.setAttribute('aria-hidden', 'true');
			// In a span of its own: Working's turns while a chat works, and an SVG that turns repaints every frame.
			append(icon, $('span.glyph')).appendChild(renderStrokeIcon(icon.ownerDocument, STAT_ICONS[tab], 'volt-mobile-home-glyph'));
			cards.set(tab, { card, label: append(card, $('span.label')), count: append(card, $('span.count')) });
		}
		return cards;
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: ReadonlyMap<VoltMobileHomeStatTab, IStatCard>): void {
		for (const stat of (element as StatsRow).stats) {
			const card = template.get(stat.tab);
			if (!card) {
				continue;
			}
			card.label.textContent = stat.label;
			card.count.textContent = stat.count > 999 ? '999+' : String(stat.count);
			card.card.classList.toggle('attention', stat.attention);
			card.card.classList.toggle('none', stat.count === 0);
			card.card.setAttribute('aria-label', `${stat.label}, ${stat.count}`);
		}
	}

	disposeTemplate(): void { }
}

/** Two speech bubbles, a folder, two checks and an archive box. */
const GROUP_ICONS: Readonly<Record<VoltMobileHomeGroupTab, VoltMobileStrokeIcon>> = {
	all: strokes(
		line('M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'),
		line('M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1'),
	),
	projects: strokes(line('M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z')),
	settled: strokes(line('M18 6 7 17l-5-5'), line('m22 10-7.5 7.5L13 16')),
	archived: strokes(
		['rect', { width: '20', height: '5', x: '2', y: '3', rx: '1' }],
		line('M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8'),
		line('M10 12h4'),
	),
};

interface INavTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
	drawn: string;
}

class NavRenderer implements IListRenderer<VoltMobileHomeRow, INavTemplate> {
	readonly templateId = 'nav';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): INavTemplate {
		// The list's row is what a finger presses; its surface in it takes the tint and the ripple.
		container.classList.add('volt-mobile-home-frame-row');
		const row = append(container, $('.volt-mobile-home-nav'));
		const icon = append(row, $('span.icon.volt-seg-tile'));
		icon.setAttribute('aria-hidden', 'true');
		const label = append(row, $('span.label'));
		const count = append(row, $('span.count'));
		append(row, $('span.chevron')).appendChild(renderIcon(Codicon.chevronRight));
		return { row, icon, label, count, drawn: '' };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: INavTemplate): void {
		const { group, first, last } = element as NavRow;
		// A segment of the grouped card; without the page's segments, by what the row says of itself.
		setVoltSegment(template.row, this.segmentOf(element) ?? (first ? (last ? 'only' : 'first') : last ? 'last' : 'middle'));
		if (template.drawn !== group.tab) {
			template.drawn = group.tab;
			// The tile's hue is its group's (voltMobileHome.css).
			template.row.dataset.group = group.tab;
			template.icon.replaceChildren(renderStrokeIcon(template.icon.ownerDocument, GROUP_ICONS[group.tab], 'volt-mobile-home-glyph'));
		}
		template.label.textContent = group.label;
		template.count.textContent = String(group.count);
	}

	disposeTemplate(): void { }
}

/** Three bars on a corner (Lucide's chart-column): Usage's tile. */
const USAGE_ICON: VoltMobileStrokeIcon = strokes(line('M3 3v16a2 2 0 0 0 2 2h16'), line('M18 17V9'), line('M13 17V5'), line('M8 17v-3'));

interface IUsageTemplate {
	readonly row: HTMLElement;
	readonly spend: HTMLElement;
	readonly meter: HTMLElement;
	readonly fill: HTMLElement;
	readonly caption: HTMLElement;
	readonly limit: HTMLElement;
	readonly resets: HTMLElement;
}

/**
 * Usage, the grouped card's last segment: its tile, "Usage", today's spend and the chevron on one
 * line as the rows above have theirs; with a limit, its bar and captions under that line.
 */
class UsageRenderer implements IListRenderer<VoltMobileHomeRow, IUsageTemplate> {
	readonly templateId = 'usage';

	constructor(private readonly segmentOf: SegmentOf) { }

	renderTemplate(container: HTMLElement): IUsageTemplate {
		// As the rows above: the list's row is what a finger presses; its surface takes the tint and the ripple.
		container.classList.add('volt-mobile-home-frame-row');
		const row = append(container, $('.volt-mobile-home-usage'));
		const top = append(row, $('.top'));
		const icon = append(top, $('span.icon.volt-seg-tile'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(renderStrokeIcon(icon.ownerDocument, USAGE_ICON, 'volt-mobile-home-glyph'));
		append(top, $('span.label')).textContent = localize('voltMobile.home.usage', "Usage");
		const spend = append(top, $('span.count'));
		append(top, $('span.chevron')).appendChild(renderIcon(Codicon.chevronRight));
		const meter = append(row, $('.meter'));
		const fill = append(meter, $('span.fill'));
		const caption = append(row, $('.caption'));
		return { row, spend, meter, fill, caption, limit: append(caption, $('span.limit')), resets: append(caption, $('span.resets')) };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IUsageTemplate): void {
		const { card } = element as UsageRow;
		const limit = card.limit;
		template.row.classList.toggle('has-limit', !!limit);
		for (const tone of ['normal', 'warning', 'danger'] as const) {
			template.row.classList.toggle(`tone-${tone}`, limit?.tone === tone);
		}
		// The grouped card's last segment; without the page's segments, by where Usage always stands.
		setVoltSegment(template.row, this.segmentOf(element) ?? 'last');
		template.spend.textContent = card.spend ?? '';
		template.spend.hidden = !card.spend;
		template.meter.hidden = !limit;
		template.caption.hidden = !limit;
		if (limit) {
			template.fill.style.width = `${limit.percent}%`;
			template.limit.textContent = usageLimitLine(limit);
			template.resets.textContent = limit.resets ?? '';
		}
	}

	disposeTemplate(): void { }
}

/** The limit's caption under Usage's bar: the window's name and how full it is ("Codex 5h limit 42%"). */
function usageLimitLine(limit: NonNullable<UsageRow['card']['limit']>): string {
	return localize('voltMobile.home.usage.limit', "{0} {1}%", limit.label, limit.percent);
}

interface IHeadingTemplate {
	readonly label: HTMLElement;
	readonly action: HTMLElement;
}

class HeadingRenderer implements IListRenderer<VoltMobileHomeRow, IHeadingTemplate> {
	readonly templateId = 'heading';

	renderTemplate(container: HTMLElement): IHeadingTemplate {
		frameRow(container);
		const heading = append(container, $('.volt-mobile-home-heading'));
		const label = append(heading, $('span.label'));
		const action = append(heading, $('span.see-all'));
		action.setAttribute('role', 'button');
		action.dataset.homeAction = SEE_ALL_ACTION;
		return { label, action };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: IHeadingTemplate): void {
		const row = element as HeadingRow;
		template.label.textContent = row.label;
		template.action.textContent = row.action;
	}

	disposeTemplate(): void { }
}

interface INoticeTemplate {
	readonly title: HTMLElement;
	readonly body: HTMLElement;
	readonly button: Button;
	readonly store: DisposableStore;
}

class NoticeRenderer implements IListRenderer<VoltMobileHomeRow, INoticeTemplate> {
	readonly templateId = 'notice';

	constructor(private readonly onAction: () => void) { }

	renderTemplate(container: HTMLElement): INoticeTemplate {
		frameRow(container);
		const card = append(container, $('.volt-mobile-home-notice'));
		card.setAttribute('role', 'status');
		append(card, $('span.icon')).appendChild(renderIcon(Codicon.debugDisconnect));
		const text = append(card, $('.text'));
		const title = append(text, $('.title'));
		const body = append(text, $('.body'));
		const store = new DisposableStore();
		const button = store.add(createVoltButton(append(card, $('.action')), 'secondary'));
		button.element.classList.add('volt-mobile-home-pill');
		store.add(button.onDidClick(() => this.onAction()));
		return { title, body, button, store };
	}

	renderElement(element: VoltMobileHomeRow, _index: number, template: INoticeTemplate): void {
		const { notice } = element as NoticeRow;
		template.title.textContent = notice.title;
		template.body.textContent = notice.body;
		template.button.label = notice.action;
	}

	disposeTemplate(template: INoticeTemplate): void {
		template.store.dispose();
	}
}

interface IEmptyState {
	set(icon: ThemeIcon, title: string, body: string | undefined, offerNewChat: boolean): void;
}

/**
 * What an empty page says, under its icon on a quiet tile with the lists' large corners: a title, a
 * line, and New Chat as a pill where there is nothing to list yet.
 */
function createEmptyState(parent: HTMLElement, store: DisposableStore, onNewChat: () => void): IEmptyState {
	const element = append(parent, $('.volt-mobile-home-empty-state'));
	const badge = append(element, $('span.badge'));
	badge.setAttribute('aria-hidden', 'true');
	const title = append(element, $('.title'));
	const body = append(element, $('.body'));
	const action = append(element, $('.action'));
	const button = store.add(createVoltButton(action, 'secondary', { supportIcons: true }));
	button.element.classList.add('volt-mobile-home-pill', 'with-icon');
	button.label = `$(${Codicon.add.id}) ${localize('voltMobile.home.newChat', "New Chat")}`;
	store.add(button.onDidClick(() => onNewChat()));
	return {
		set(icon, titleText, bodyText, offerNewChat) {
			setIcon(badge, icon);
			title.textContent = titleText;
			body.textContent = bodyText ?? '';
			body.hidden = !bodyText;
			action.hidden = !offerNewChat;
		},
	};
}

class BlankRenderer implements IListRenderer<VoltMobileHomeRow, DisposableStore> {
	readonly templateId = 'blank';

	constructor(private readonly onNewChat: () => void) { }

	renderTemplate(container: HTMLElement): DisposableStore {
		frameRow(container);
		const store = new DisposableStore();
		createEmptyState(append(container, $('.volt-mobile-home-blank')), store, this.onNewChat).set(
			Codicon.commentDiscussion,
			localize('voltMobile.home.empty.chats', "No chats yet"),
			localize('voltMobile.home.empty.chatsBody', "Start one here, or in Volt on your computer."),
			true,
		);
		return store;
	}

	renderElement(): void { }

	disposeTemplate(store: DisposableStore): void {
		store.dispose();
	}
}

//#endregion

function rowAriaLabel(row: VoltMobileHomeRow): string {
	switch (row.type) {
		case 'section': return row.label;
		case 'project': return localize('voltMobile.home.project.aria', "Project {0}, {1} chats", row.project.name, row.project.chats);
		case 'runGroup': return `${row.group.title}, ${runGroupSummary(row.group)}`;
		case 'chat':
		case 'recent': return [row.view.title, row.view.badge?.label, row.view.project, row.view.unread ? localize('voltMobile.home.unread', "unread") : undefined].filter(Boolean).join(', ');
		case 'inbox': return [row.view.title, row.status?.label, row.view.project, row.view.unread ? localize('voltMobile.home.unread', "unread") : undefined].filter(Boolean).join(', ');
		case 'notice': return `${row.notice.title}. ${row.notice.body}`;
		case 'stats': return row.stats.map(stat => `${stat.label} ${stat.count}`).join(', ');
		case 'nav': return `${row.group.label}, ${row.group.count}`;
		case 'usage': return [localize('voltMobile.home.usage', "Usage"), row.card.spend ?? row.card.subtitle, row.card.limit ? usageLimitLine(row.card.limit) : undefined, row.card.limit?.resets].filter(Boolean).join(', ');
		case 'heading': return row.label;
		case 'blank': return localize('voltMobile.home.empty.chats', "No chats yet");
	}
}

/** What a rebuilt list is compared by: the same rows saying the same things are not set again. */
function rowSignature(row: VoltMobileHomeRow): string {
	switch (row.type) {
		case 'chat':
		case 'recent': return `${row.id}|${JSON.stringify(row.view)}`;
		case 'inbox': return `${row.id}|${JSON.stringify(row.view)}|${JSON.stringify(row.status)}`;
		// The rest carry nothing but what they draw.
		default: return JSON.stringify(row);
	}
}

interface ITab {
	readonly id: string;
	readonly button: HTMLButtonElement;
	readonly count: HTMLElement;
}

/** The connection to the computer, while it is down. */
interface IVoltMobileConnectionLoss {
	readonly state: 'reconnecting' | 'failed';
	/** Tries again now instead of after the wait. */
	readonly retry?: () => void;
}

export class VoltMobileHome extends Disposable {

	private readonly element: HTMLElement;
	/** Back to Home from the list of chats, and to the projects from one project's chats. */
	private readonly backButton: HTMLButtonElement;
	private readonly header: HTMLElement;
	private readonly title: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly search: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly searchClear: HTMLButtonElement;
	private readonly tabsBar: HTMLElement;
	/** The pill the tabs sit in: one control, the picked tab a lighter pill inside it. */
	private readonly tabsTrack: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly emptyState: IEmptyState;
	private readonly list: WorkbenchList<VoltMobileHomeRow>;

	private readonly placeStore = this._register(new DisposableStore());
	private tabs: ITab[] = [];
	private markRead: HTMLButtonElement | undefined;

	private place: VoltMobileHomePlace | undefined;
	private chatsPage: VoltMobileChatsPage = 'home';
	/** Where Home was scrolled to when the list was pushed over it. */
	private homeScrollTop = 0;
	private inboxTab: VoltMobileInboxTab = 'all';
	private chatsTab: VoltMobileChatsTab = 'all';
	private query = '';
	/** The project opened from the Projects tab. */
	private project: IVoltMobileChatProject | undefined;
	private live: Map<string, AgentHomeWorkState>;
	private signature: string | undefined;
	/** Where each row drawn stands in its group of segments, by the row's id. */
	private segments: ReadonlyMap<string, VoltSegmentPosition> = new Map();

	private connection: IVoltMobileConnectionLoss | undefined;
	private usage: { readonly snapshot: IVoltUsageSnapshot | undefined; readonly limits: readonly IVoltUsageLimitGroup[] | undefined } | undefined;
	private usageReadAt = 0;
	private usageLoading = false;

	/** The list's width, as last laid out: the Inbox's titles are measured against it. */
	private listWidth = 0;
	private measure: CanvasRenderingContext2D | null | undefined;
	private readonly titleWidths = new Map<string, number>();

	private readonly refreshSoon = this._register(new RunOnceScheduler(() => this.refresh(), REFRESH_DELAY_MS));
	private readonly searchSoon = this._register(new RunOnceScheduler(() => this.refresh(true), SEARCH_DELAY_MS));
	private readonly clock = this._register(new RunOnceScheduler(() => this.refresh(), CLOCK_TICK_MS));
	private readonly motionDone = this._register(new RunOnceScheduler(() => this.element.classList.remove('nav-push', 'nav-pop'), PAGE_MOTION_MS));

	private readonly inboxService: IAgentInboxService | undefined;
	private readonly runGroups: IAgentRunGroupService | undefined;
	private readonly usageService: IVoltUsageService | undefined;

	constructor(
		readonly host: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ILabelService private readonly labelService: ILabelService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@IAgentThreadLifecycleService private readonly lifecycle: IAgentThreadLifecycleService,
	) {
		super();
		this.inboxService = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentInboxService));
		this.runGroups = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunGroupService));
		this.usageService = instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltUsageService));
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

		const header = this.header = append(this.element, $('header.volt-mobile-home-header'));
		this.backButton = append(header, $('button.volt-mobile-home-back')) as HTMLButtonElement;
		this.backButton.type = 'button';
		this.backButton.hidden = true;
		this.backButton.appendChild(renderIcon(Codicon.chevronLeft));
		this._register(addDisposableListener(this.backButton, 'click', () => this.back()));
		this.title = append(header, $('h1.title'));

		// The search field: an outlined pill in the header of Threads and of the list of chats, always
		// there, never focused by the page: only a tap on it (or Home's magnifier) gives it the keyboard.
		// Home has none: its magnifier opens the list with the field ready to type in.
		this.search = append(header, $('.volt-mobile-home-search'));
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
		this.searchClear.setAttribute('aria-label', localize('voltMobile.home.search.clear', "Clear Search"));
		this.searchClear.appendChild(renderIcon(Codicon.close));
		// After the field in the header: the page's buttons end the row.
		this.actions = append(header, $('.actions'));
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
		// The cross shows only while something is typed (voltMobileHome.css), and empties the field.
		this._register(addDisposableListener(this.searchClear, 'click', () => this.setQuery('')));
		this.syncSearchClear();

		this.tabsBar = append(this.element, $('.volt-mobile-home-tabs'));
		this.tabsBar.hidden = true;
		this.tabsTrack = append(this.tabsBar, $('.track'));
		this.tabsTrack.setAttribute('role', 'tablist');

		this.listHost = append(this.element, $('.volt-mobile-home-list'));
		// The rows are segments of their groups: their surfaces paint, not the list's own rows.
		this.listHost.classList.add(VOLT_SEGMENT_LIST_CLASS);
		const segmentOf: SegmentOf = row => this.segments.get(row.id);
		const renderers = [
			new ChatRenderer(segmentOf), new RunGroupRenderer(segmentOf), new SectionRenderer(), new ProjectRenderer(segmentOf), new InboxRenderer(segmentOf), new RecentRenderer(segmentOf),
			new StatsRenderer(), new NavRenderer(segmentOf), new UsageRenderer(segmentOf), new HeadingRenderer(), new NoticeRenderer(() => this.retryConnection()), new BlankRenderer(() => this.newChat()),
		];
		this.list = this._register(instantiationService.createInstance(WorkbenchList<VoltMobileHomeRow>, 'VoltMobileHome', this.listHost, new HomeDelegate(), renderers, {
			identityProvider: { getId: (row: VoltMobileHomeRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			// The status pill floats over the list's foot: the last row scrolls clear of it.
			paddingBottom: VOLT_MOBILE_STATUS_PILL_ROOM,
			accessibilityProvider: {
				getWidgetAriaLabel: () => this.place === 'inbox'
					? localize('voltMobile.nav.threads', "Threads")
					: this.chatsPage === 'home' ? localize('voltMobile.nav.home', "Home") : localize('voltMobile.nav.chats', "Chats"),
				getAriaLabel: rowAriaLabel,
			},
		}));
		this._register(this.list.onDidOpen(e => e.element && this.openRow(e.element, e.browserEvent)));
		// A long press: the chat's own menu (pin, settle, snooze, archive...), as a sheet on a phone.
		this._register(this.list.onContextMenu(e => {
			const session = sessionOf(e.element);
			if (!session) {
				return;
			}
			e.browserEvent.preventDefault();
			e.browserEvent.stopPropagation();
			voltHaptic('press');
			agentHomeList()?.showSessionMenu(session, isHTMLElement(e.anchor) ? e.anchor : { x: e.anchor.posx, y: e.anchor.posy });
		}));

		this.empty = append(this.element, $('.volt-mobile-home-empty'));
		this.empty.hidden = true;
		this.emptyState = createEmptyState(this.empty, this._store, () => this.newChat());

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

		// The computer this page works on, lost and found again: Home says so while it is gone.
		const connection = remoteAgentService.getConnection();
		if (connection) {
			this._register(connection.onDidStateChange(e => {
				switch (e.type) {
					case PersistentConnectionEventType.ConnectionGain:
						this.setConnection(undefined);
						break;
					case PersistentConnectionEventType.ReconnectionWait: {
						// The wait before the next try can be cut short: that is Retry.
						const wait = e;
						this.setConnection({ state: 'reconnecting', retry: () => wait.skipWait() });
						break;
					}
					case PersistentConnectionEventType.ReconnectionPermanentFailure:
						this.setConnection({ state: 'failed' });
						break;
					default:
						this.setConnection({ state: 'reconnecting' });
				}
			}));
		}

		// Home's tab in the bar, tapped while the list of chats is on screen over Home: back to Home
		// itself, as a second tap on a tab goes to its start. Coming from anywhere else (a chat,
		// another tab) the page is as it was left.
		this._register(commandService.onWillExecuteCommand(e => {
			if (e.commandId === OPEN_CHATS_COMMAND_ID && this.place === 'chats' && this.chatsPage === 'list' && this.isShown() && this.element.offsetWidth > 0) {
				this.showPage('home', 'pop');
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
			this.chatsPage = 'home';
			this.homeScrollTop = 0;
			this.project = undefined;
			this.resetSearch(false);
			this.renderChrome();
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
		if (height <= 0 || width <= 0) {
			return;
		}
		this.list.layout(height, width);
		if (width !== this.listWidth) {
			this.listWidth = width;
			// The Inbox's titles wrap by the row's width: its rows are measured again.
			if (this.place === 'inbox' && this.isShown()) {
				this.refreshSoon.schedule();
			}
		}
	}

	private get onHome(): boolean {
		return this.place === 'chats' && this.chatsPage === 'home';
	}

	/** The header's actions and the tabs of the page on screen. */
	private renderChrome(): void {
		this.placeStore.clear();
		this.actions.replaceChildren();
		this.tabsTrack.replaceChildren();
		this.tabs = [];
		this.markRead = undefined;
		const inbox = this.place === 'inbox';
		this.element.dataset.place = this.place;
		this.element.dataset.page = inbox ? 'inbox' : this.chatsPage;

		// Threads' header is the Pull Requests page's: the search field always there, New Thread beside
		// it, the filters as chips under them. The list of chats has the same field between its chevron
		// and New Chat. Home has a title and its two buttons instead.
		this.search.hidden = this.onHome;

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
			// A leading plus on its own 16px square, the words after it (voltMobileHome.css).
			const newThread = append(this.actions, $('button.volt-mobile-home-new')) as HTMLButtonElement;
			newThread.type = 'button';
			append(newThread, $('span.plus')).appendChild(renderIcon(Codicon.add));
			append(newThread, $('span.text')).textContent = localize('voltMobile.inbox.newThread', "New Thread");
			this.placeStore.add(addDisposableListener(newThread, 'click', () => this.newChat()));
		} else {
			if (this.onHome) {
				// Search is the list's: every chat comes on with its field ready to type in, as this tap asked.
				const search = this.action(Codicon.search, localize('voltMobile.home.search', "Search"));
				this.placeStore.add(addDisposableListener(search, 'click', () => this.pushList('all', true)));
			}
			// New Chat's paper plane, the one the title bar's New Agent button and the desktop's New Chat row draw.
			const compose = this.action(undefined, localize('voltMobile.home.newChat', "New Chat"));
			compose.appendChild(createNewChatMark(compose.ownerDocument, 'volt-mobile-home-action-svg'));
			this.placeStore.add(addDisposableListener(compose, 'click', () => this.newChat()));
		}

		// Home has no tabs: its cards are the way into the list's.
		const ids: readonly string[] = inbox ? VOLT_MOBILE_INBOX_TABS : this.onHome ? [] : VOLT_MOBILE_CHATS_TABS;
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

	/** A segment of the header's group of icon buttons; a card to the touch, so its ripple keeps the segment's corners. */
	private action(icon: ThemeIcon | undefined, label: string): HTMLButtonElement {
		const button = append(this.actions, $('button.volt-mobile-home-action.volt-touch-card')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		if (icon) {
			button.appendChild(renderIcon(icon));
		}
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

	/** The title, the way back and the tabs, for the page and the tab on screen. */
	private syncTabs(): void {
		const inbox = this.place === 'inbox';
		const home = this.onHome;
		// One project's chats, opened from Projects: its name is the title and the chevron goes back to the projects.
		const project = !inbox && !home && this.chatsTab === 'projects' ? this.project : undefined;
		this.tabsBar.hidden = home || !!project;
		this.backButton.hidden = inbox || home;
		this.backButton.setAttribute('aria-label', project ? localize('voltMobile.home.back.projects', "Back to Projects") : localize('voltMobile.home.back.home', "Back to Home"));
		this.element.classList.toggle('is-pushed', !inbox && !home);
		this.title.textContent = inbox
			? localize('voltMobile.nav.threads', "Threads")
			: home ? localize('voltMobile.nav.home', "Home")
				: project ? project.name || localize('voltMobile.home.project', "Project")
					: localize('voltMobile.nav.chats', "Chats");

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
		// The list of chats has no title: the field's words say what the page is.
		this.searchInput.placeholder = inbox ? localize('voltMobile.threads.search', "Search threads")
			: project ? localize('voltMobile.home.search.project', "Search {0}", project.name || localize('voltMobile.home.project', "Project"))
				: this.chatsTab === 'projects' ? localize('voltMobile.home.search.projects', "Find a project")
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

	/** The cross shows while something is typed. */
	private syncSearchClear(): void {
		this.search.classList.toggle('has-query', !!this.query);
	}

	/** Empties the field and lets go of the keyboard: another page or place starts with every row. */
	private resetSearch(refresh = true): void {
		const had = this.query;
		this.searchInput.blur();
		this.setQuery('', refresh && !!had);
	}

	//#region Home and the list pushed over it

	/**
	 * The full list of chats on `tab`, over Home; with `search` (Home's magnifier), its field takes the
	 * keyboard: that tap asked to type. Nothing else focuses it.
	 */
	private pushList(tab: VoltMobileChatsTab, search = false): void {
		voltHaptic('tick');
		this.homeScrollTop = this.list.scrollTop;
		this.chatsTab = tab;
		this.showPage('list', 'push');
		if (search) {
			voltFocusForUser(this.searchInput);
		}
	}

	private showPage(page: VoltMobileChatsPage, motion: 'push' | 'pop'): void {
		this.chatsPage = page;
		this.project = undefined;
		this.resetSearch(false);
		this.clearPicked();
		this.renderChrome();
		this.refresh(true);
		this.list.scrollTop = page === 'home' ? this.homeScrollTop : 0;
		this.playMotion(motion);
	}

	/** The chevron: from one project's chats to the projects, from the list to Home. */
	private back(): void {
		if (this.project) {
			this.openProject(undefined);
			return;
		}
		voltHaptic('tick');
		this.showPage('home', 'pop');
	}

	/** The page that came on slides in from the side it came from (voltMobileHome.css); with reduced motion it is simply there. */
	private playMotion(motion: 'push' | 'pop'): void {
		this.element.classList.remove('nav-push', 'nav-pop');
		this.element.classList.add(`nav-${motion}`);
		this.motionDone.schedule();
	}

	/** Back on the page later, no row reads as picked. */
	private clearPicked(): void {
		this.list.setSelection([]);
		this.list.setFocus([]);
	}

	private setConnection(connection: IVoltMobileConnectionLoss | undefined): void {
		const changed = this.connection?.state !== connection?.state;
		this.connection = connection;
		if (changed && this.isShown()) {
			this.refreshSoon.schedule();
		}
	}

	/** The card's button: tries again now, or loads the page again once the connection gave up. */
	private retryConnection(): void {
		voltHaptic('tick');
		const connection = this.connection;
		if (connection?.state === 'failed') {
			void this.commandService.executeCommand(RELOAD_WINDOW_COMMAND_ID);
			return;
		}
		connection?.retry?.();
	}

	/**
	 * Reads what the usage service has at hand (it never waits on a scan while it has something,
	 * however old) and draws Home again with it. Without a service, or when it fails, the card stays
	 * the compact one.
	 */
	private async loadUsage(): Promise<void> {
		const service = this.usageService;
		if (!service || this.usageLoading || Date.now() - this.usageReadAt < USAGE_RELOAD_MS) {
			return;
		}
		this.usageLoading = true;
		const read = async <T>(peek: () => Promise<T | undefined>, load: () => Promise<T>): Promise<T | undefined> => {
			try {
				return await peek() ?? await load();
			} catch {
				return undefined;
			}
		};
		const [snapshot, limits] = await Promise.all([
			read(() => service.peekUsage(), () => service.getUsage()),
			read(() => service.peekLimits(), () => service.getLimits()),
		]);
		this.usageLoading = false;
		this.usageReadAt = Date.now();
		if (this._store.isDisposed) {
			return;
		}
		this.usage = { snapshot, limits };
		if (this.isShown()) {
			this.refreshSoon.schedule();
		}
	}

	//#endregion

	private openProject(project: IVoltMobileChatProject | undefined): void {
		voltHaptic('tick');
		this.project = project;
		this.setQuery('', false);
		this.clearPicked();
		this.syncTabs();
		this.refresh(true);
		this.list.scrollTop = 0;
		this.playMotion(project ? 'push' : 'pop');
	}

	private newChat(): void {
		voltHaptic('tick');
		void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
	}

	private openRow(row: VoltMobileHomeRow, event: UIEvent | undefined): void {
		switch (row.type) {
			case 'section':
			case 'notice':
			case 'blank':
				// A frame for cards is never the picked row.
				this.clearPicked();
				return;
			case 'stats': {
				// One row, four cards: the one under the finger says which tab.
				const action = tappedAction(event);
				const tab = VOLT_MOBILE_HOME_STATS.find(candidate => action === `${STAT_ACTION}${candidate}`);
				if (tab) {
					this.pushList(tab);
				} else {
					this.clearPicked();
				}
				return;
			}
			case 'nav':
				this.pushList(row.group.tab);
				return;
			case 'heading':
				if (tappedAction(event) === SEE_ALL_ACTION) {
					this.pushList('all');
				} else {
					this.clearPicked();
				}
				return;
			case 'usage':
				// A segment of the grouped card: the whole row opens it, as the rows above open theirs.
				this.clearPicked();
				voltHaptic('tick');
				// Usage takes the chat's place: the list gives way to it.
				void Promise.resolve(this.commandService.executeCommand(OPEN_AGENT_USAGE_COMMAND_ID)).finally(() => this.leave());
				return;
			case 'project':
				this.openProject(row.project);
				return;
			case 'runGroup':
				voltHaptic('tick');
				void Promise.resolve(this.commandService.executeCommand(OPEN_RUN_GROUP_COMMAND_ID, row.group.id)).finally(() => this.leave());
				return;
			case 'chat':
			case 'inbox':
			case 'recent': {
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
		this.clearPicked();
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

	/**
	 * One line or two for an Inbox row's title, measured in the row's own type: the list is told
	 * every row's height before it draws it. The row clamps its title to the lines it was given.
	 */
	private titleLines(title: string): 1 | 2 {
		const available = this.listWidth - INBOX_TITLE_INSET;
		if (available <= 0) {
			return 1;
		}
		let width = this.titleWidths.get(title);
		if (width === undefined) {
			if (this.measure === undefined) {
				this.measure = $<HTMLCanvasElement>('canvas').getContext('2d');
				if (this.measure) {
					this.measure.font = `600 16px ${getWindow(this.element).getComputedStyle(this.element).fontFamily}`;
				}
			}
			// Without a canvas: a letter of this size is about half as wide as it is tall.
			width = this.measure ? this.measure.measureText(title).width : title.length * 8.5;
			if (this.titleWidths.size >= MEASURED_TITLES) {
				this.titleWidths.clear();
			}
			this.titleWidths.set(title, width);
		}
		return inboxTitleLines(width, available);
	}

	private viewOf(session: IAgentSessionMeta, pane: AgentHomePane | undefined, context: IVoltMobileHomeContext, now: number): IVoltMobileChatView {
		const title = (pane?.titleOf(session) ?? session.title) || localize('voltMobile.home.untitled', "New Chat");
		const where = pane?.sessionContext(session);
		const unread = context.isUnread(session);
		const status = pane?.limitBadge(session.id) ?? sessionStatusBadge(session, now, context.live.get(session.id), !unread);
		const inbox = this.place === 'inbox';
		const badge = inbox ? inboxBadge(status, context.inbox.get(session.id)) : status;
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
		const pr = pane?.prBadge(session.id);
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
			provider: model ? pane?.modelProvider(session, model) : session.importedFrom?.providerId,
			...(pr ? { pr: { number: pr.number, more: pr.kind === 'single' ? 0 : Math.max(0, pr.count - 1), state: pr.state } } : {}),
			count: chatWaitingCount(session, unread),
			attention: session.attention,
			...(inbox ? { titleLines: this.titleLines(title) } : {}),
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
		// The list's size first: the Inbox measures its titles against its width.
		this.layout();
		this.refreshSoon.cancel();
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
			rows = inboxTabChats(this.inboxTab, sessions, context).filter(session => inboxRowMatches(viewOf(session), this.query)).map((session): VoltMobileHomeRow => {
				const view = viewOf(session);
				return { type: 'inbox', id: `chat:${session.id}`, session, view, status: inboxStatus(view.badge, view.attention) };
			});
		} else if (this.chatsPage === 'home') {
			const connection = this.connection;
			rows = homeRows({
				sessions,
				context,
				projectOf,
				viewOf,
				notice: connection ? reconnectNotice(connection.state, getVoltHost(getWindow(this.element))?.account?.computer) : undefined,
				usage: homeUsage(this.usage?.snapshot, this.usage?.limits, now, new Date(now).setHours(0, 0, 0, 0)),
				now,
			});
			void this.loadUsage();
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

		// A row's corners are its place in its group: a neighbour that came or went draws it again.
		const segments = homeRowSegments(rows);
		const signature = `${this.place}|${this.place === 'chats' ? this.chatsPage : ''}|${this.tab}|${this.project?.key ?? ''}\n${rows.map(row => `${segments.get(row.id) ?? ''}|${rowSignature(row)}`).join('\n')}`;
		if (signature !== this.signature) {
			this.signature = signature;
			// Before the rows are set: a row reads where it stands as it renders.
			this.segments = segments;
			const scrollTop = this.list.scrollTop;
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
		let icon = Codicon.commentDiscussion;
		let offerNewChat = false;
		if (this.place === 'inbox') {
			text = inboxEmptyText(this.inboxTab);
			icon = INBOX_EMPTY_ICONS[this.inboxTab];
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
		this.emptyState.set(icon, text.title, text.body, offerNewChat);
	}
}

/** The badge over an empty Inbox tab's words. */
const INBOX_EMPTY_ICONS: Readonly<Record<VoltMobileInboxTab, ThemeIcon>> = {
	all: Codicon.checkAll,
	needs: Codicon.shield,
	unread: Codicon.bell,
	working: Codicon.circleLargeOutline,
	failed: Codicon.pass,
};

/**
 * Puts {@link VoltMobileHome} over the agent list while a phone shows its Inbox or its Home, and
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
