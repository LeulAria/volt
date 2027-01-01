/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the phone's Inbox and Chats list (voltMobileHome.ts), worked out from the same chats, Inbox
// and live work the agent list uses on the desktop. No DOM here: the tabs, their counts, the rows
// in order and each row's height.

import { localize } from '../../../../../../nls.js';
import { IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentInboxEntry } from '../../../common/agentInbox.js';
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

export function chatsTabCounts(sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext): Record<Exclude<VoltMobileChatsTab, 'projects'>, number> {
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

/** What a chat's row draws. Worked out once per refresh, so drawing and measuring a row reads nothing else. */
export interface IVoltMobileChatView {
	readonly title: string;
	readonly project?: string;
	readonly branch?: string;
	/** The status after the project ("Working 2m", "Failed"); its age takes the place when there is none. */
	readonly badge?: IAgentHomeStatusBadge;
	readonly age: string;
	readonly unread: boolean;
	readonly pinned: boolean;
	/** Put away (settled, snoozed, archived): drawn quieter. */
	readonly dim: boolean;
	/** The line under the title: the latest reply, or why the run failed. */
	readonly preview?: { readonly text: string; readonly error: boolean };
	/** Small labels under that: a draft, queued prompts, subagents, a comparison, the model. */
	readonly tags: readonly { readonly icon?: 'draft' | 'queue' | 'agents' | 'compare' | 'model'; readonly text: string }[];
}

export type VoltMobileHomeRow =
	| { readonly type: 'section'; readonly id: string; readonly label: string; readonly count?: number }
	| { readonly type: 'chat'; readonly id: string; readonly session: IAgentSessionMeta; readonly view: IVoltMobileChatView }
	| { readonly type: 'project'; readonly id: string; readonly project: IVoltMobileProject }
	| { readonly type: 'runGroup'; readonly id: string; readonly group: IVoltMobileRunGroup; readonly age: string };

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

//#region Row heights (the list is virtual: every row's height is known before it is drawn)

/** The phone app's chat row: 14px above and below, the project line, the title, then what the chat has. */
const ROW_PAD = 14;
const META_LINE = 18;
const TITLE_LINE = 22;
const PREVIEW_LINE = 21;
const TAGS_LINE = 23;
export const VOLT_MOBILE_SECTION_HEIGHT = 44;
export const VOLT_MOBILE_PROJECT_HEIGHT = 64;

export function chatRowHeight(view: Pick<IVoltMobileChatView, 'preview' | 'tags'>): number {
	return ROW_PAD + META_LINE + 2 + TITLE_LINE + (view.preview ? PREVIEW_LINE : 0) + (view.tags.length ? TAGS_LINE : 0) + ROW_PAD;
}

export function mobileHomeRowHeight(row: VoltMobileHomeRow): number {
	switch (row.type) {
		case 'section': return VOLT_MOBILE_SECTION_HEIGHT;
		case 'project': return VOLT_MOBILE_PROJECT_HEIGHT;
		case 'runGroup': return chatRowHeight({ preview: { text: '', error: false }, tags: [] });
		case 'chat': return chatRowHeight(row.view);
	}
}

//#endregion
