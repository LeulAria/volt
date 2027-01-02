/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the phone's Home, Inbox and list of chats show (voltMobileHome.ts), worked out from the same
// chats, Inbox and live work the agent list uses on the desktop. No DOM here: Home's counts, groups,
// usage and latest chats, the tabs and their counts, the rows in order and each row's height.

import { segmentPositionsById, segmentRowHeight, VoltSegmentPosition } from '../../../../../../base/browser/ui/voltMobile/voltSegmentModel.js';
import { localize } from '../../../../../../nls.js';
import type { IVoltUsageLimitGroup, IVoltUsageSnapshot, VoltUsageProvider } from '../../../../../../platform/voltUsage/common/voltUsage.js';
import { AgentSessionAttention, IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentInboxEntry } from '../../../common/agentInbox.js';
import type { AgentPrBadgeState } from '../../../common/agentPullRequests.js';
import { sessionHomeShelf, sessionStamp } from '../../../common/agentSessionStatus.js';
import { AgentHomeStatusBadgeKind, AgentHomeWorkState, IAgentHomeStatusBadge, sessionWorkState } from '../../home/agentHomeModel.js';

/** The Inbox's tabs, as the phone app has them: everything that wants a look, or one kind of it. */
export type VoltMobileInboxTab = 'all' | 'needs' | 'unread' | 'working' | 'failed';
export const VOLT_MOBILE_INBOX_TABS: readonly VoltMobileInboxTab[] = ['all', 'needs', 'unread', 'working', 'failed'];

/** Chats' tabs: every chat, one kind of them, or the projects they belong to. */
export type VoltMobileChatsTab = 'all' | 'needs' | 'working' | 'unread' | 'pinned' | 'projects' | 'settled' | 'archived';
export const VOLT_MOBILE_CHATS_TABS: readonly VoltMobileChatsTab[] = ['all', 'needs', 'working', 'unread', 'pinned', 'projects', 'settled', 'archived'];

export function inboxTabLabel(tab: VoltMobileInboxTab): string {
	switch (tab) {
		case 'all': return localize('voltMobile.home.tab.all', "All");
		case 'needs': return localize('voltMobile.home.tab.needs', "Needs you");
		case 'unread': return localize('voltMobile.home.tab.unread', "Unread");
		case 'working': return localize('voltMobile.home.tab.working', "Working");
		case 'failed': return localize('voltMobile.home.tab.failed', "Failed");
	}
}

export function chatsTabLabel(tab: VoltMobileChatsTab): string {
	switch (tab) {
		case 'all':
		case 'needs':
		case 'working':
		case 'unread': return inboxTabLabel(tab);
		case 'pinned': return localize('voltMobile.home.tab.pinned', "Pinned");
		case 'projects': return localize('voltMobile.home.tab.projects', "Projects");
		case 'settled': return localize('voltMobile.home.tab.settled', "Settled");
		case 'archived': return localize('voltMobile.home.tab.archived', "Archived");
	}
}

/** What an empty list says, per tab. */
export function inboxEmptyText(tab: VoltMobileInboxTab): { readonly title: string; readonly body: string } {
	switch (tab) {
		case 'all': return { title: localize('voltMobile.inbox.empty.all', "All caught up"), body: localize('voltMobile.inbox.empty.allBody', "Chats that need you, finish or fail show up here.") };
		case 'needs': return { title: localize('voltMobile.inbox.empty.needs', "Nothing needs you"), body: localize('voltMobile.inbox.empty.needsBody', "Approvals and questions from your agents show up here.") };
		case 'unread': return { title: localize('voltMobile.inbox.empty.unread', "No unread chats"), body: localize('voltMobile.inbox.empty.unreadBody', "Replies that finished while you were away show up here.") };
		case 'working': return { title: localize('voltMobile.inbox.empty.working', "Nothing running"), body: localize('voltMobile.inbox.empty.workingBody', "Chats show up here while their agents work.") };
		case 'failed': return { title: localize('voltMobile.inbox.empty.failed', "No failures"), body: localize('voltMobile.inbox.empty.failedBody', "Chats whose last run failed show up here.") };
	}
}

/** What the lists are worked out from, beside the chats themselves. */
export interface IVoltMobileHomeContext {
	/** The Inbox by chat (agentInboxService.ts). */
	readonly inbox: ReadonlyMap<string, IAgentInboxEntry>;
	/** Chats the orchestrator sees busy before history says so. */
	readonly live: ReadonlyMap<string, AgentHomeWorkState>;
	/** Finished and not looked at, as history or this window knows it. */
	readonly isUnread: (session: IAgentSessionMeta) => boolean;
}

/**
 * The chats a list has a row for. Subagents and side chats are reached from the chat they belong
 * to, and a new chat nobody typed in is not a chat yet.
 */
export function listedChats(sessions: readonly IAgentSessionMeta[], isChild: (session: IAgentSessionMeta) => boolean): IAgentSessionMeta[] {
	return sessions.filter(session => !isChild(session) && !(session.turnCount === 0 && !session.hasDraft && session.status === 'idle'));
}

export function isWorkingChat(session: IAgentSessionMeta, context: Pick<IVoltMobileHomeContext, 'live'>): boolean {
	return sessionWorkState(session, context.live.get(session.id)) !== undefined;
}

/** The last run failed or was cut off, and nothing is being asked: the user decides what happens next. */
export function isFailedChat(session: IAgentSessionMeta): boolean {
	return !session.attention && (session.status === 'error' || session.status === 'interrupted');
}

export function inboxTabHas(tab: VoltMobileInboxTab, session: IAgentSessionMeta, context: IVoltMobileHomeContext): boolean {
	const entry = context.inbox.get(session.id);
	switch (tab) {
		case 'all': return !!entry;
		case 'needs': return entry?.group === 'needsYou' && !isFailedChat(session);
		case 'unread': return entry?.group === 'done';
		case 'failed': return entry?.group === 'needsYou' && isFailedChat(session);
		// Working chats are not in the Inbox (they wait on nobody): the tab lists them from every chat.
		case 'working': return !session.archived && sessionHomeShelf(session) !== 'snooze' && isWorkingChat(session, context);
	}
}

/**
 * A tab's chats in order. The Inbox's own order where it applies: what needs the user first, the
 * longest wait on top, then finished chats, newest first. Working chats, the latest change first.
 */
export function inboxTabChats(tab: VoltMobileInboxTab, sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext): IAgentSessionMeta[] {
	const stamp = (session: IAgentSessionMeta) => context.inbox.get(session.id)?.stamp ?? sessionStamp(session);
	const needs = (session: IAgentSessionMeta) => context.inbox.get(session.id)?.group === 'needsYou';
	return sessions.filter(session => inboxTabHas(tab, session, context)).sort((a, b) => {
		if (needs(a) !== needs(b)) {
			return needs(a) ? -1 : 1;
		}
		return (needs(a) ? stamp(a) - stamp(b) : stamp(b) - stamp(a)) || a.id.localeCompare(b.id);
	});
}

/**
 * Whether a chat's row answers what is typed in the Inbox's search: every word of it, in any order,
 * somewhere in the title, the project, the branch or the latest reply, case aside. Nothing typed: every row.
 */
export function inboxRowMatches(view: Pick<IVoltMobileChatView, 'title' | 'project' | 'branch' | 'preview'>, query: string): boolean {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) {
		return true;
	}
	const haystack = [view.title, view.project, view.branch, view.preview?.text].filter(Boolean).join('\n').toLowerCase();
	return words.every(word => haystack.includes(word));
}

export function inboxTabCounts(sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext): Record<VoltMobileInboxTab, number> {
	const counts: Record<VoltMobileInboxTab, number> = { all: 0, needs: 0, unread: 0, working: 0, failed: 0 };
	for (const session of sessions) {
		for (const tab of VOLT_MOBILE_INBOX_TABS) {
			if (inboxTabHas(tab, session, context)) {
				counts[tab]++;
			}
		}
	}
	return counts;
}

export function chatsTabHas(tab: VoltMobileChatsTab, session: IAgentSessionMeta, context: IVoltMobileHomeContext): boolean {
	if (tab === 'archived') {
		return !!session.archived;
	}
	if (session.archived) {
		return false;
	}
	switch (tab) {
		case 'all': return sessionHomeShelf(session) !== 'snooze';
		case 'needs': return context.inbox.get(session.id)?.group === 'needsYou';
		case 'working': return isWorkingChat(session, context);
		case 'unread': return context.isUnread(session);
		case 'pinned': return !!session.pinned;
		case 'settled': return sessionHomeShelf(session) === 'settled';
		case 'projects': return false;
	}
}

/** How many chats each of the list's tabs has. Projects are counted by {@link mobileProjects}. */
export type VoltMobileChatsCounts = Record<Exclude<VoltMobileChatsTab, 'projects'>, number>;

export function chatsTabCounts(sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext): VoltMobileChatsCounts {
	const counts = { all: 0, needs: 0, working: 0, unread: 0, pinned: 0, settled: 0, archived: 0 };
	for (const session of sessions) {
		for (const tab of Object.keys(counts) as (keyof typeof counts)[]) {
			if (chatsTabHas(tab, session, context)) {
				counts[tab]++;
			}
		}
	}
	return counts;
}

/** A chat's project as a list groups it: the folder it works in. */
export interface IVoltMobileChatProject {
	/** The same for every chat of one project; empty for a chat without one. */
	readonly key: string;
	readonly name: string;
	/** The folder, shortened for reading. */
	readonly path?: string;
}

export interface IVoltMobileProject extends IVoltMobileChatProject {
	readonly chats: number;
	readonly working: number;
	readonly lastActiveAt: number;
}

/** The projects of the chats that are not archived, the one touched last first. */
export function mobileProjects(sessions: readonly IAgentSessionMeta[], projectOf: (session: IAgentSessionMeta) => IVoltMobileChatProject, context: Pick<IVoltMobileHomeContext, 'live'>): IVoltMobileProject[] {
	const byKey = new Map<string, { project: IVoltMobileChatProject; chats: number; working: number; lastActiveAt: number }>();
	for (const session of sessions) {
		if (session.archived) {
			continue;
		}
		const project = projectOf(session);
		if (!project.key) {
			continue;
		}
		const known = byKey.get(project.key) ?? { project, chats: 0, working: 0, lastActiveAt: 0 };
		known.chats++;
		known.working += isWorkingChat(session, context) ? 1 : 0;
		known.lastActiveAt = Math.max(known.lastActiveAt, sessionStamp(session));
		byKey.set(project.key, known);
	}
	return [...byKey.values()]
		.map(({ project, chats, working, lastActiveAt }) => ({ ...project, chats, working, lastActiveAt }))
		.sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.name.localeCompare(b.name));
}

/** A model comparison (a prompt sent to several models), as a row shows it. */
export interface IVoltMobileRunGroup {
	readonly id: string;
	readonly title: string;
	readonly createdAt: number;
	readonly models: number;
	readonly status: 'needsInput' | 'running' | 'failed' | 'done' | 'stopped';
	readonly live: number;
	readonly done: number;
	readonly failed: number;
}

/** "3 models · 1 running · 2 done": how far a comparison's runs got. */
export function runGroupSummary(group: IVoltMobileRunGroup): string {
	const parts = [group.models === 1 ? localize('voltMobile.home.runGroup.model', "1 model") : localize('voltMobile.home.runGroup.models', "{0} models", group.models)];
	if (group.live) {
		parts.push(localize('voltMobile.home.runGroup.running', "{0} running", group.live));
	}
	if (group.done) {
		parts.push(localize('voltMobile.home.runGroup.done', "{0} done", group.done));
	}
	if (group.failed) {
		parts.push(localize('voltMobile.home.runGroup.failed', "{0} failed", group.failed));
	}
	// allow-any-unicode-next-line
	return parts.join(' · ');
}

/** A chat's round picture: its project's initial on a circle tinted by the project's name. */
export interface IVoltMobileAvatar {
	readonly initial: string;
	/** 0 to 359: the same name always gets the same hue. */
	readonly hue: number;
}

/** The avatar of `name` (a project, else a chat's title): its first letter or digit, and a hue of its own. */
export function mobileAvatar(name: string | undefined): IVoltMobileAvatar {
	const text = (name ?? '').trim();
	const first = /[\p{L}\p{N}]/u.exec(text)?.[0] ?? '';
	let hash = 0;
	for (let i = 0; i < text.length; i++) {
		hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
	}
	return { initial: first ? first.toUpperCase() : 'V', hue: text ? hash % 360 : 210 };
}

/** What a chat's row draws. Worked out once per refresh, so drawing and measuring a row reads nothing else. */
export interface IVoltMobileChatView {
	readonly title: string;
	readonly project?: string;
	readonly branch?: string;
	/** The status beside the title ("Working 2m", "Failed"); its age takes the place when there is none. */
	readonly badge?: IAgentHomeStatusBadge;
	readonly age: string;
	readonly unread: boolean;
	readonly pinned: boolean;
	/** Put away (settled, snoozed, archived): drawn quieter. */
	readonly dim: boolean;
	/** The lines under the title: the latest reply, or why the run failed. */
	readonly preview?: { readonly text: string; readonly error: boolean };
	/** Small labels: a draft, queued prompts, subagents, a comparison, the model. */
	readonly tags: readonly { readonly icon?: 'draft' | 'queue' | 'agents' | 'compare' | 'model'; readonly text: string }[];
	/** The round picture before the row; the project's when the row gives none. */
	readonly avatar?: IVoltMobileAvatar;
	/** The provider behind the chat's model, whose mark the row's avatar shows (the desktop row leads with it too). */
	readonly provider?: string;
	/** The chat's pull request, as the desktop row's chip shows it: its number, and how many more the chat has. */
	readonly pr?: { readonly number: number; readonly more: number; readonly state: AgentPrBadgeState };
	/** How many things in the chat wait on the user (a reply not read, a question): the count at the row's end. */
	readonly count?: number;
	/** What the chat asks of the user: the Inbox tells a question from an approval by it. */
	readonly attention?: AgentSessionAttention;
	/** The lines the title takes in the Inbox, measured against the row's width; one when not given. */
	readonly titleLines?: 1 | 2;
}

/** What waits on the user in a chat: a finished reply not read yet, and an approval or a question. */
export function chatWaitingCount(session: Pick<IAgentSessionMeta, 'attention'>, unread: boolean): number {
	return (unread ? 1 : 0) + (session.attention ? 1 : 0);
}

/**
 * The quiet words before a row's preview: where the chat works and what it carries (the project,
 * the branch, "2 queued"), with a middle dot between them. The model closes the line only when the
 * chat has no preview to make room for.
 */
export function chatWhereLine(view: Pick<IVoltMobileChatView, 'project' | 'branch' | 'tags' | 'preview'>): string {
	const parts = [view.project, view.branch, ...view.tags.filter(tag => tag.icon !== 'model' || !view.preview).map(tag => tag.text)].filter(Boolean);
	// allow-any-unicode-next-line
	return parts.join(' · ');
}

/** The model a chat last ran on, from its labels. */
export function chatModelName(view: Pick<IVoltMobileChatView, 'tags'>): string | undefined {
	return view.tags.find(tag => tag.icon === 'model')?.text;
}

/** Where a chat works, for the quiet line over its title on Home and in the Inbox: the project, then the branch. */
export function chatPlaceLine(view: Pick<IVoltMobileChatView, 'project' | 'branch'>): string {
	// allow-any-unicode-next-line
	return [view.project, view.branch].filter(Boolean).join(' · ');
}

/** What a chat carries beside its model ("Draft", "2 queued", "1 subagent"), after the model's name. */
export function chatCarriesLine(view: Pick<IVoltMobileChatView, 'tags'>): string {
	// allow-any-unicode-next-line
	return view.tags.filter(tag => tag.icon !== 'model').map(tag => tag.text).join(' · ');
}

/** Model families with a colour people know them by; any other model gets a hue of its own from its name. */
const MODEL_HUES: readonly (readonly [RegExp, number])[] = [
	[/claude|opus|sonnet|haiku|fable|mythos/i, 18],
	[/gpt|codex|openai|\bo\d/i, 160],
	[/gemini|antigravity/i, 217],
	[/grok/i, 268],
	[/deepseek/i, 232],
	[/kimi|moonshot/i, 196],
];

/** The hue (0 to 359) of the dot before a model's name: the same model always gets the same one. */
export function modelHue(model: string | undefined): number {
	const name = (model ?? '').trim();
	for (const [family, hue] of MODEL_HUES) {
		if (family.test(name)) {
			return hue;
		}
	}
	return mobileAvatar(name).hue;
}

//#region The Inbox's rows: what a chat waits on, as an icon and a word in its colour

export type VoltMobileInboxStatusIcon = 'limit' | 'question' | 'approval' | 'working' | 'failed' | 'stopped' | 'done' | 'other';
export type VoltMobileStatusTone = 'warning' | 'info' | 'danger' | 'success' | 'neutral';

export interface IVoltMobileInboxStatus {
	readonly icon: VoltMobileInboxStatusIcon;
	/** The word at the row's top right ("Has a question", "Failed"). */
	readonly label: string;
	readonly tone: VoltMobileStatusTone;
}

/**
 * A chat's status as the Inbox draws it: a clock at a usage limit, a question mark for a question,
 * a shield for an approval, a spinner while it works, a cross when it failed and a check when it is
 * done. A chat whose subagent asks keeps the badge's own words ("Needs you").
 */
export function inboxStatus(badge: IAgentHomeStatusBadge | undefined, attention: AgentSessionAttention | undefined): IVoltMobileInboxStatus | undefined {
	if (!badge) {
		return undefined;
	}
	switch (badge.kind) {
		case 'limited': return { icon: 'limit', label: localize('voltMobile.inbox.status.usage', "Usage"), tone: 'warning' };
		case 'input':
			if (attention === 'question') {
				return { icon: 'question', label: localize('voltMobile.inbox.status.question', "Has a question"), tone: 'warning' };
			}
			if (attention === 'approval') {
				return { icon: 'approval', label: localize('voltMobile.inbox.status.approval', "Needs approval"), tone: 'warning' };
			}
			return { icon: 'question', label: badge.label, tone: 'warning' };
		case 'working': return { icon: 'working', label: localize('voltMobile.inbox.status.working', "Working"), tone: 'info' };
		case 'failed': return { icon: 'failed', label: localize('voltMobile.inbox.status.failed', "Failed"), tone: 'danger' };
		case 'interrupted':
		case 'stopped': return { icon: 'stopped', label: badge.label, tone: 'warning' };
		case 'done':
		case 'woke': return { icon: 'done', label: localize('voltMobile.inbox.status.done', "Done"), tone: 'success' };
		default: return { icon: 'other', label: badge.label, tone: 'neutral' };
	}
}

/**
 * The line under an Inbox row's title. A chat parked at a usage limit with nothing else to say
 * says when it resumes (the badge's own words), since its status reads only "Usage".
 */
export function inboxPreview(view: Pick<IVoltMobileChatView, 'preview' | 'badge'>): { readonly text: string; readonly error: boolean } | undefined {
	if (view.preview) {
		return view.preview;
	}
	return view.badge?.kind === 'limited' && view.badge.label ? { text: view.badge.label, error: false } : undefined;
}

/** Whether a title of `textWidth` pixels needs the second line a row `available` pixels wide allows it. */
export function inboxTitleLines(textWidth: number, available: number): 1 | 2 {
	return available > 0 && textWidth > available ? 2 : 1;
}

//#endregion

//#region Home: the counts, the groups, usage and the latest chats over the full list

/** The four counts at the top of Home. Each opens the list of chats on its tab. */
export type VoltMobileHomeStatTab = 'needs' | 'working' | 'unread' | 'pinned';
export const VOLT_MOBILE_HOME_STATS: readonly VoltMobileHomeStatTab[] = ['needs', 'working', 'unread', 'pinned'];

export interface IVoltMobileHomeStat {
	readonly tab: VoltMobileHomeStatTab;
	readonly label: string;
	readonly count: number;
	/** Something waits on the user: the count is drawn in the warning colour. */
	readonly attention: boolean;
}

export function homeStats(counts: Pick<VoltMobileChatsCounts, VoltMobileHomeStatTab>): IVoltMobileHomeStat[] {
	return VOLT_MOBILE_HOME_STATS.map(tab => ({ tab, label: chatsTabLabel(tab), count: counts[tab], attention: tab === 'needs' && counts[tab] > 0 }));
}

/** The rows of Home's grouped card: every chat, and the three ways chats are put together or away. */
export type VoltMobileHomeGroupTab = 'all' | 'projects' | 'settled' | 'archived';
export const VOLT_MOBILE_HOME_GROUPS: readonly VoltMobileHomeGroupTab[] = ['all', 'projects', 'settled', 'archived'];

export interface IVoltMobileHomeGroup {
	readonly tab: VoltMobileHomeGroupTab;
	readonly label: string;
	readonly count: number;
}

export function homeGroups(counts: Pick<VoltMobileChatsCounts, 'all' | 'settled' | 'archived'>, projects: number): IVoltMobileHomeGroup[] {
	return VOLT_MOBILE_HOME_GROUPS.map(tab => ({
		tab,
		label: tab === 'all' ? localize('voltMobile.home.group.all', "All chats") : chatsTabLabel(tab),
		count: tab === 'projects' ? projects : counts[tab],
	}));
}

/** Chats under Home's "Recent". */
export const VOLT_MOBILE_HOME_RECENT = 5;

/** The chats touched last, of the ones the list's All tab has (not snoozed, not archived). */
export function recentChats(sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext, limit = VOLT_MOBILE_HOME_RECENT): IAgentSessionMeta[] {
	return newestFirst(sessions.filter(session => chatsTabHas('all', session, context))).slice(0, limit);
}

/** What Home knows of the user's usage: today's spend and the subscription window nearest its limit. */
export interface IVoltMobileHomeUsage {
	readonly spendTodayUsd?: number;
	readonly limit?: { readonly label: string; readonly usedPercent: number; readonly resetsAt?: number };
}

const USAGE_PROVIDER_NAMES: Readonly<Record<VoltUsageProvider, string>> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode', grok: 'Grok' };

/**
 * Usage for Home's card, from what the usage service has at hand. The spend is what the hours since
 * `dayStart` cost; the limit is the window that is fullest now (one whose reset has passed is stale
 * and left out). Undefined when neither is known.
 */
export function homeUsage(
	snapshot: { readonly buckets: readonly Pick<IVoltUsageSnapshot['buckets'][number], 'hour' | 'costUsd'>[] } | undefined,
	limits: readonly Pick<IVoltUsageLimitGroup, 'provider' | 'windows' | 'error'>[] | undefined,
	now: number,
	dayStart: number,
): IVoltMobileHomeUsage | undefined {
	let spendTodayUsd: number | undefined;
	if (snapshot) {
		spendTodayUsd = 0;
		for (const bucket of snapshot.buckets) {
			if (bucket.hour >= dayStart) {
				spendTodayUsd += bucket.costUsd;
			}
		}
	}
	let limit: IVoltMobileHomeUsage['limit'];
	for (const group of limits ?? []) {
		if (group.error) {
			continue;
		}
		for (const window of group.windows) {
			if (window.resetsAt !== undefined && window.resetsAt <= now) {
				continue;
			}
			const usedPercent = Math.min(100, Math.max(0, Math.round(window.usedPercent)));
			if (!limit || usedPercent > limit.usedPercent) {
				// allow-any-unicode-next-line
				limit = { label: `${USAGE_PROVIDER_NAMES[group.provider]} · ${window.label}`, usedPercent, ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}) };
			}
		}
	}
	if (spendTodayUsd === undefined && !limit) {
		return undefined;
	}
	return { ...(spendTodayUsd !== undefined ? { spendTodayUsd } : {}), ...(limit ? { limit } : {}) };
}

/** "$4.20 today": under a cent still reads as something spent, and large sums drop their cents. */
export function usageSpendLabel(usd: number): string {
	const amount = usd > 0 && usd < 0.01 ? '<$0.01' : usd >= 100 ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`;
	return localize('voltMobile.home.usage.today', "{0} today", amount);
}

/** "Resets in 2h 10m", for a window that says when it starts over. */
export function usageResetLabel(resetsAt: number | undefined, now: number): string | undefined {
	if (resetsAt === undefined) {
		return undefined;
	}
	const minutes = Math.max(1, Math.round((resetsAt - now) / 60_000));
	if (minutes < 60) {
		return localize('voltMobile.home.usage.resetsMinutes', "Resets in {0}m", minutes);
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		const rest = minutes % 60;
		return rest ? localize('voltMobile.home.usage.resetsHoursMinutes', "Resets in {0}h {1}m", hours, rest) : localize('voltMobile.home.usage.resetsHours', "Resets in {0}h", hours);
	}
	return localize('voltMobile.home.usage.resetsDays', "Resets in {0}d", Math.round(hours / 24));
}

/**
 * Home's Usage, the last segment of the grouped card, in the words it shows. Without a limit it is
 * one line, as the rows above it are; with one, the limit's bar and captions go under that line.
 */
export interface IVoltMobileHomeUsageCard {
	/** What the segment says of itself when read out: today's spend, else what Usage is for. */
	readonly subtitle: string;
	/** "$4.20 today", at the line's end where the rows above have their counts; none while unknown. */
	readonly spend?: string;
	readonly limit?: { readonly label: string; readonly percent: number; readonly tone: 'normal' | 'warning' | 'danger'; readonly resets?: string };
}

/** A window this full is about to stop the agents; this full, it is worth a look. */
const USAGE_DANGER_PERCENT = 90;
const USAGE_WARNING_PERCENT = 75;

export function homeUsageCard(usage: IVoltMobileHomeUsage | undefined, now: number): IVoltMobileHomeUsageCard {
	const spend = usage?.spendTodayUsd === undefined ? undefined : usageSpendLabel(usage.spendTodayUsd);
	const subtitle = spend ?? localize('voltMobile.home.usage.subtitle', "Spend and limits across your agents");
	if (!usage?.limit) {
		return { subtitle, ...(spend ? { spend } : {}) };
	}
	const percent = usage.limit.usedPercent;
	const tone = percent >= USAGE_DANGER_PERCENT ? 'danger' : percent >= USAGE_WARNING_PERCENT ? 'warning' : 'normal';
	const resets = usageResetLabel(usage.limit.resetsAt, now);
	return { subtitle, ...(spend ? { spend } : {}), limit: { label: usage.limit.label, percent, tone, ...(resets ? { resets } : {}) } };
}

/** The card Home leads with while the page has lost the computer it works on. */
export interface IVoltMobileHomeNotice {
	readonly title: string;
	readonly body: string;
	/** The button's word. */
	readonly action: string;
}

/**
 * `reconnecting`: the connection dropped and is being tried again (Retry tries now). `failed`: it
 * gave up, and only loading the page again connects.
 */
export function reconnectNotice(state: 'reconnecting' | 'failed', computer: string | undefined): IVoltMobileHomeNotice {
	const name = computer?.trim() || localize('voltMobile.home.notice.computer', "your computer");
	if (state === 'failed') {
		return {
			title: localize('voltMobile.home.notice.failed', "Disconnected from {0}", name),
			body: localize('voltMobile.home.notice.failedBody', "Reload to connect again."),
			action: localize('voltMobile.home.notice.reload', "Reload"),
		};
	}
	return {
		title: localize('voltMobile.home.notice.reconnecting', "Reconnecting to {0}", name),
		body: localize('voltMobile.home.notice.reconnectingBody', "Chats update again once it is back."),
		action: localize('voltMobile.home.notice.retry', "Retry"),
	};
}

//#endregion

export type VoltMobileHomeRow =
	| { readonly type: 'section'; readonly id: string; readonly label: string; readonly count?: number }
	| { readonly type: 'chat'; readonly id: string; readonly session: IAgentSessionMeta; readonly view: IVoltMobileChatView }
	| { readonly type: 'project'; readonly id: string; readonly project: IVoltMobileProject }
	| { readonly type: 'runGroup'; readonly id: string; readonly group: IVoltMobileRunGroup; readonly age: string }
	/** The Inbox: a chat with what it waits on. */
	| { readonly type: 'inbox'; readonly id: string; readonly session: IAgentSessionMeta; readonly view: IVoltMobileChatView; readonly status: IVoltMobileInboxStatus | undefined }
	/** Home: the connection is down. */
	| { readonly type: 'notice'; readonly id: string; readonly notice: IVoltMobileHomeNotice }
	/** Home: the four counts, two by two. */
	| { readonly type: 'stats'; readonly id: string; readonly stats: readonly IVoltMobileHomeStat[] }
	/** Home: one row of the grouped card. */
	| { readonly type: 'nav'; readonly id: string; readonly group: IVoltMobileHomeGroup; readonly first: boolean; readonly last: boolean }
	/** Home: usage, the grouped card's last segment. */
	| { readonly type: 'usage'; readonly id: string; readonly card: IVoltMobileHomeUsageCard }
	/** Home: "Recent", with the words that open the full list at its end. */
	| { readonly type: 'heading'; readonly id: string; readonly label: string; readonly action: string }
	/** Home: one of the latest chats. */
	| { readonly type: 'recent'; readonly id: string; readonly session: IAgentSessionMeta; readonly view: IVoltMobileChatView }
	/** Home: no chat to list yet. */
	| { readonly type: 'blank'; readonly id: string };

/** The line under a chat's title: its failure, else its latest reply, unless that only repeats the title. */
export function chatPreview(session: IAgentSessionMeta, title: string): { readonly text: string; readonly error: boolean } | undefined {
	const oneLine = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
	if (session.status === 'error' && oneLine(session.summary)) {
		return { text: oneLine(session.summary), error: true };
	}
	const text = oneLine(session.summary) || oneLine(session.preview);
	return text && text !== oneLine(title) ? { text, error: false } : undefined;
}

/** In the Inbox a chat whose subagent asks something reads "Needs you", whatever the chat itself is doing. */
export function inboxBadge(badge: IAgentHomeStatusBadge | undefined, entry: IAgentInboxEntry | undefined): IAgentHomeStatusBadge | undefined {
	const asks: readonly AgentHomeStatusBadgeKind[] = ['input', 'failed', 'interrupted', 'limited'];
	if (entry?.group === 'needsYou' && (!badge || !asks.includes(badge.kind))) {
		return { kind: 'input', label: localize('voltMobile.home.badge.needsYou', "Needs you") };
	}
	return badge;
}

/** Whether a chat answers a search: every word typed is in its title, project, branch or latest lines. */
export function chatMatchesQuery(session: IAgentSessionMeta, view: Pick<IVoltMobileChatView, 'title' | 'project' | 'branch'>, query: string): boolean {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) {
		return true;
	}
	const text = [view.title, view.project, view.branch, session.preview, session.summary, session.lastPrompt, session.model].filter(Boolean).join('\n').toLowerCase();
	return words.every(word => text.includes(word));
}

/** Newest first, by when each chat last came to the user's attention. */
export function newestFirst(sessions: readonly IAgentSessionMeta[]): IAgentSessionMeta[] {
	return [...sessions].sort((a, b) => sessionStamp(b) - sessionStamp(a) || a.id.localeCompare(b.id));
}

/** Comparisons shown above the chats before "the rest" would push them off the first screen. */
export const VOLT_MOBILE_RUN_GROUPS_SHOWN = 3;

export interface IVoltMobileChatsInput {
	readonly tab: VoltMobileChatsTab;
	readonly query: string;
	/** The project the user opened from the Projects tab: only its chats. */
	readonly projectKey?: string;
	/** {@link listedChats}. */
	readonly sessions: readonly IAgentSessionMeta[];
	readonly context: IVoltMobileHomeContext;
	readonly projectOf: (session: IAgentSessionMeta) => IVoltMobileChatProject;
	readonly viewOf: (session: IAgentSessionMeta) => IVoltMobileChatView;
	readonly runGroups: readonly IVoltMobileRunGroup[];
	readonly ageOf: (at: number) => string;
}

/**
 * Chats' rows. Every chat: model comparisons, pinned chats, then the rest, newest first. A search
 * or one kind of chat: those chats alone. Projects: the projects, and one project's chats once it
 * is opened.
 */
export function chatsRows(input: IVoltMobileChatsInput): VoltMobileHomeRow[] {
	const { tab, context, sessions } = input;
	const query = input.query.trim();
	const chat = (session: IAgentSessionMeta): VoltMobileHomeRow => ({ type: 'chat', id: `chat:${session.id}`, session, view: input.viewOf(session) });
	const matching = (list: readonly IAgentSessionMeta[]) => newestFirst(list)
		.map(chat)
		.filter(row => row.type === 'chat' && chatMatchesQuery(row.session, row.view, query));

	if (tab === 'projects') {
		if (input.projectKey !== undefined) {
			return matching(sessions.filter(session => !session.archived && input.projectOf(session).key === input.projectKey));
		}
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		return mobileProjects(sessions, input.projectOf, context)
			.filter(project => words.every(word => `${project.name}\n${project.path ?? ''}`.toLowerCase().includes(word)))
			.map(project => ({ type: 'project', id: `project:${project.key}`, project }));
	}

	const listed = sessions.filter(session => chatsTabHas(tab, session, context));
	if (tab !== 'all' || query) {
		return matching(listed);
	}

	const rows: VoltMobileHomeRow[] = [];
	if (input.runGroups.length) {
		rows.push({ type: 'section', id: 'section:compare', label: localize('voltMobile.home.section.compare', "Compare models"), count: input.runGroups.length > VOLT_MOBILE_RUN_GROUPS_SHOWN ? input.runGroups.length : undefined });
		for (const group of input.runGroups.slice(0, VOLT_MOBILE_RUN_GROUPS_SHOWN)) {
			rows.push({ type: 'runGroup', id: `group:${group.id}`, group, age: input.ageOf(group.createdAt) });
		}
	}
	const pinned = listed.filter(session => session.pinned);
	if (pinned.length) {
		rows.push({ type: 'section', id: 'section:pinned', label: localize('voltMobile.home.section.pinned', "Pinned") });
		rows.push(...newestFirst(pinned).map(chat));
	}
	const rest = listed.filter(session => !session.pinned);
	if (rest.length) {
		// Alone, the chats need no title over them.
		if (rows.length) {
			rows.push({ type: 'section', id: 'section:recent', label: localize('voltMobile.home.section.recent', "Recent") });
		}
		rows.push(...newestFirst(rest).map(chat));
	}
	return rows;
}

export interface IVoltMobileHomeInput {
	/** {@link listedChats}. */
	readonly sessions: readonly IAgentSessionMeta[];
	readonly context: IVoltMobileHomeContext;
	readonly projectOf: (session: IAgentSessionMeta) => IVoltMobileChatProject;
	readonly viewOf: (session: IAgentSessionMeta) => IVoltMobileChatView;
	/** Set while the page has lost its computer. */
	readonly notice?: IVoltMobileHomeNotice;
	readonly usage: IVoltMobileHomeUsage | undefined;
	readonly now: number;
}

/**
 * Home's rows, top to bottom: the connection's card while it is down, the four counts, the grouped
 * card (every chat, projects, settled, archived, then usage as its last segment), then the latest
 * chats under "Recent".
 */
export function homeRows(input: IVoltMobileHomeInput): VoltMobileHomeRow[] {
	const { sessions, context } = input;
	const counts = chatsTabCounts(sessions, context);
	const rows: VoltMobileHomeRow[] = [];
	if (input.notice) {
		rows.push({ type: 'notice', id: 'home:notice', notice: input.notice });
	}
	rows.push({ type: 'stats', id: 'home:stats', stats: homeStats(counts) });
	const groups = homeGroups(counts, mobileProjects(sessions, input.projectOf, context).length);
	// Usage closes the card: no group row carries its bottom corners.
	groups.forEach((group, index) => rows.push({ type: 'nav', id: `home:nav:${group.tab}`, group, first: index === 0, last: false }));
	rows.push({ type: 'usage', id: 'home:usage', card: homeUsageCard(input.usage, input.now) });
	const recent = recentChats(sessions, context);
	if (!recent.length) {
		rows.push({ type: 'blank', id: 'home:blank' });
		return rows;
	}
	rows.push({ type: 'heading', id: 'home:recent', label: localize('voltMobile.home.section.recent', "Recent"), action: localize('voltMobile.home.seeAll', "See all") });
	rows.push(...recent.map((session): VoltMobileHomeRow => ({ type: 'recent', id: `recent:${session.id}`, session, view: input.viewOf(session) })));
	return rows;
}

/**
 * Which of a page's rows are segments of a group, and where each stands in its group (the corners
 * it carries), by the row's id. Chats, projects, comparisons and the Inbox's rows that follow one
 * another are one group, and so are the grouped card's rows with Usage under them; a title, a card
 * or a notice is no segment and parts the groups around it.
 */
export function homeRowSegments(rows: readonly VoltMobileHomeRow[]): Map<string, VoltSegmentPosition> {
	return segmentPositionsById(rows, row => row.id, row => {
		switch (row.type) {
			case 'nav':
			case 'usage': return 'nav';
			case 'chat':
			case 'project':
			case 'runGroup':
			case 'inbox':
			case 'recent': return 'chats';
			default: return undefined;
		}
	});
}

//#region Row heights (the list is virtual: every row's height is known before it is drawn)

/** A chat's row: a 48px avatar, the title, then one line (where it works) or two (its latest lines). */
export const VOLT_MOBILE_CHAT_ROW_HEIGHT = 72;
export const VOLT_MOBILE_CHAT_ROW_TALL = 88;
export const VOLT_MOBILE_SECTION_HEIGHT = 44;
export const VOLT_MOBILE_PROJECT_HEIGHT = 72;

export function chatRowHeight(view: Pick<IVoltMobileChatView, 'preview'>): number {
	return view.preview ? VOLT_MOBILE_CHAT_ROW_TALL : VOLT_MOBILE_CHAT_ROW_HEIGHT;
}

/**
 * A row of Home's "Recent" and of the Inbox: where the chat works over its title, then a line each
 * for its latest words and for its model, when it has them. The Inbox's title may take two lines.
 */
export const VOLT_MOBILE_DETAIL_ROW_HEIGHT = 72;
export const VOLT_MOBILE_DETAIL_ROW_LINE = 22;

export function detailRowHeight(view: Pick<IVoltMobileChatView, 'tags'>, hasPreview: boolean, titleLines: 1 | 2 = 1): number {
	return VOLT_MOBILE_DETAIL_ROW_HEIGHT + (titleLines - 1 + (hasPreview ? 1 : 0) + (view.tags.length ? 1 : 0)) * VOLT_MOBILE_DETAIL_ROW_LINE;
}

/** Home's blocks: the card's own height with the room over or under it. */
export const VOLT_MOBILE_HOME_NOTICE_HEIGHT = 104;
/** Two rows of 64px cards, 8px between them, 8px over and 16px under. */
export const VOLT_MOBILE_HOME_STATS_HEIGHT = 160;
/** A row of the grouped card: a one-line segment (56px) and the gap under it. */
export const VOLT_MOBILE_HOME_NAV_HEIGHT = segmentRowHeight();
/**
 * Usage, a segment of the grouped card: one line as tall as the rows above it, or that line (56px)
 * with the limit's bar and captions under it (44px more), each with the gap under it.
 */
export const VOLT_MOBILE_HOME_USAGE_HEIGHT = segmentRowHeight();
export const VOLT_MOBILE_HOME_USAGE_TALL = segmentRowHeight(56 + 44);
export const VOLT_MOBILE_HOME_HEADING_HEIGHT = 60;
export const VOLT_MOBILE_HOME_BLANK_HEIGHT = 296;

export function mobileHomeRowHeight(row: VoltMobileHomeRow): number {
	switch (row.type) {
		case 'section': return VOLT_MOBILE_SECTION_HEIGHT;
		case 'project': return VOLT_MOBILE_PROJECT_HEIGHT;
		case 'runGroup': return VOLT_MOBILE_CHAT_ROW_HEIGHT;
		case 'chat': return chatRowHeight(row.view);
		case 'inbox': return detailRowHeight(row.view, !!inboxPreview(row.view), row.view.titleLines);
		case 'recent': return detailRowHeight(row.view, !!row.view.preview);
		case 'notice': return VOLT_MOBILE_HOME_NOTICE_HEIGHT;
		case 'stats': return VOLT_MOBILE_HOME_STATS_HEIGHT;
		case 'nav': return VOLT_MOBILE_HOME_NAV_HEIGHT;
		case 'usage': return row.card.limit ? VOLT_MOBILE_HOME_USAGE_TALL : VOLT_MOBILE_HOME_USAGE_HEIGHT;
		case 'heading': return VOLT_MOBILE_HOME_HEADING_HEIGHT;
		case 'blank': return VOLT_MOBILE_HOME_BLANK_HEIGHT;
	}
}

//#endregion
