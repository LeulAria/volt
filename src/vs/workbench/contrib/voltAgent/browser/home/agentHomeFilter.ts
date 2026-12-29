/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import type { IAgentHomeFolder } from './agentHomeModel.js';

/** `group`: the groups the user made, each with its chats, then the chats in none. */
export type AgentHomeGrouping = 'group' | 'repository' | 'workspace' | 'updated' | 'status' | 'environment';
/** The second level, inside each group of the first: none, or one of the groupings that list chats under fixed headers. */
export type AgentHomeSubGrouping = 'none' | 'group' | 'updated' | 'status' | 'environment';
export const AGENT_HOME_SUB_GROUPINGS: readonly AgentHomeSubGrouping[] = ['none', 'group', 'status', 'updated', 'environment'];
/** `manual`: the order chats were dragged into (see {@link placeChatInOrder}). */
export type AgentHomeChatOrder = 'updated' | 'status' | 'manual';
export type AgentHomeGroupOrder = 'updated' | 'manual';
/** `details`: each row's second line (project, branch, age; a ticket's chats) at all, whatever else is shown on it. */
export type AgentHomeShowField = 'status' | 'updated' | 'environment' | 'pr' | 'workspace' | 'branch' | 'machine' | 'model' | 'summary' | 'details';
export type AgentHomeStatusFilter = 'needsAttention' | 'unread' | 'working' | 'draft' | 'done';
export type AgentHomePrFilter = 'draft' | 'open' | 'merged' | 'closed' | 'none';
export type AgentHomeEnvironmentFilter = 'cloud' | 'local';
export type AgentHomeSourceFilter = 'folder' | 'workspaceFile';
export type AgentHomeArchivedFilter = 'hide' | 'show';

export interface IAgentHomeViewState {
	readonly grouping: AgentHomeGrouping;
	/** "Then by": how the chats inside each group are split again. The same as `grouping` counts as none. */
	readonly subGrouping: AgentHomeSubGrouping;
	readonly chatOrder: AgentHomeChatOrder;
	readonly groupOrder: AgentHomeGroupOrder;
	readonly show: ReadonlySet<AgentHomeShowField>;
	readonly status: ReadonlySet<AgentHomeStatusFilter>;
	readonly pr: ReadonlySet<AgentHomePrFilter>;
	readonly environment: ReadonlySet<AgentHomeEnvironmentFilter>;
	/**
	 * Cloud machines whose chats are hidden, by machine id. The ones left out, not the ones shown, so a
	 * machine launched later shows without being asked for. Only read while `environment` has `cloud`.
	 */
	readonly hiddenMachines: ReadonlySet<string>;
	readonly source: ReadonlySet<AgentHomeSourceFilter>;
	readonly archived: AgentHomeArchivedFilter;
}

export interface IAgentHomeViewStateJson {
	readonly grouping: AgentHomeGrouping;
	readonly subGrouping?: AgentHomeSubGrouping;
	readonly chatOrder: AgentHomeChatOrder;
	readonly groupOrder: AgentHomeGroupOrder;
	readonly show: readonly AgentHomeShowField[];
	readonly status: readonly AgentHomeStatusFilter[];
	readonly pr: readonly AgentHomePrFilter[];
	readonly environment: readonly AgentHomeEnvironmentFilter[];
	/** Absent in views stored before chats could be filtered by machine. */
	readonly hiddenMachines?: readonly string[];
	readonly source: readonly AgentHomeSourceFilter[];
	readonly archived: AgentHomeArchivedFilter;
	/** Show fields this state knows about; a field added later starts on for stored states. */
	readonly showRevision?: number;
}

export const AGENT_HOME_VIEW_STORAGE_KEY = 'volt.agent.home.view';
/** The Inbox's own grouping, order and filters: changing them leaves Tasks as it was. */
export const AGENT_INBOX_VIEW_STORAGE_KEY = 'volt.agent.inbox.view';

/** Where the agent list keeps its view while it shows `section`. */
export function agentHomeViewStorageKey(section: string | undefined): string {
	return section === 'inbox' ? AGENT_INBOX_VIEW_STORAGE_KEY : AGENT_HOME_VIEW_STORAGE_KEY;
}

export const DEFAULT_AGENT_HOME_SHOW: readonly AgentHomeShowField[] = ['status', 'updated', 'environment', 'pr', 'workspace', 'branch', 'model', 'summary'];
/**
 * Bumped when a Show field is added. Revision 2 added the status line; 3 the second line (branch, model); 4 the summary;
 * 6 Show Details, off until the user turns it on (5 had it on for a day: those views have it turned off once);
 * 7 the project name beside the branch.
 */
const AGENT_HOME_SHOW_REVISION = 7;
export const DEFAULT_AGENT_HOME_STATUS: readonly AgentHomeStatusFilter[] = ['needsAttention', 'working', 'draft', 'done'];
export const DEFAULT_AGENT_HOME_PR: readonly AgentHomePrFilter[] = ['draft', 'open', 'merged', 'closed', 'none'];
export const DEFAULT_AGENT_HOME_ENVIRONMENT: readonly AgentHomeEnvironmentFilter[] = ['cloud', 'local'];
/** Most hidden machines a stored view keeps: ids of machines long gone pile up otherwise. */
const AGENT_HOME_HIDDEN_MACHINES_LIMIT = 200;
export const DEFAULT_AGENT_HOME_SOURCE: readonly AgentHomeSourceFilter[] = ['folder', 'workspaceFile'];

export function defaultAgentHomeViewState(): IAgentHomeViewState {
	return {
		grouping: 'status',
		subGrouping: 'none',
		chatOrder: 'updated',
		groupOrder: 'manual',
		show: new Set(DEFAULT_AGENT_HOME_SHOW),
		status: new Set(DEFAULT_AGENT_HOME_STATUS),
		pr: new Set(DEFAULT_AGENT_HOME_PR),
		environment: new Set(DEFAULT_AGENT_HOME_ENVIRONMENT),
		hiddenMachines: new Set(),
		source: new Set(DEFAULT_AGENT_HOME_SOURCE),
		archived: 'hide',
	};
}

export function serializeAgentHomeViewState(state: IAgentHomeViewState): IAgentHomeViewStateJson {
	return {
		grouping: state.grouping,
		subGrouping: state.subGrouping,
		chatOrder: state.chatOrder,
		groupOrder: state.groupOrder,
		show: [...state.show],
		status: [...state.status],
		pr: [...state.pr],
		environment: [...state.environment],
		hiddenMachines: [...state.hiddenMachines],
		source: [...state.source],
		archived: state.archived,
		showRevision: AGENT_HOME_SHOW_REVISION,
	};
}

export function reviveAgentHomeViewState(raw: unknown): IAgentHomeViewState {
	const defaults = defaultAgentHomeViewState();
	if (!raw || typeof raw !== 'object') {
		return defaults;
	}
	const value = raw as Partial<IAgentHomeViewStateJson>;
	return {
		grouping: isGrouping(value.grouping) ? value.grouping : defaults.grouping,
		subGrouping: isSubGrouping(value.subGrouping) ? value.subGrouping : defaults.subGrouping,
		chatOrder: isChatOrder(value.chatOrder) ? value.chatOrder : defaults.chatOrder,
		groupOrder: isGroupOrder(value.groupOrder) ? value.groupOrder : defaults.groupOrder,
		show: reviveShow(value),
		status: reviveSet(value.status, isStatusFilter, defaults.status),
		pr: reviveSet(value.pr, isPrFilter, defaults.pr),
		environment: reviveSet(value.environment, isEnvironmentFilter, defaults.environment),
		hiddenMachines: new Set(Array.isArray(value.hiddenMachines) ? value.hiddenMachines.filter((id): id is string => typeof id === 'string').slice(0, AGENT_HOME_HIDDEN_MACHINES_LIMIT) : []),
		source: reviveSet(value.source, isSourceFilter, defaults.source),
		archived: value.archived === 'show' || value.archived === 'hide' ? value.archived : defaults.archived,
	};
}

/** The second level in effect: none when it repeats the first. */
export function effectiveSubGrouping(state: Pick<IAgentHomeViewState, 'grouping' | 'subGrouping'>): AgentHomeSubGrouping {
	return state.subGrouping === state.grouping ? 'none' : state.subGrouping;
}

/** `grouping` as the first level; a second level that would repeat it becomes the level it replaced, when that can be one. */
export function withGrouping(state: IAgentHomeViewState, grouping: AgentHomeGrouping): IAgentHomeViewState {
	const previous = state.grouping;
	const subGrouping = state.subGrouping === grouping ? (isSubGrouping(previous) ? previous : 'none') : state.subGrouping;
	return { ...state, grouping, subGrouping };
}

export function subGroupingLabel(grouping: AgentHomeSubGrouping): string {
	return grouping === 'none' ? localize('voltAgent.home.filter.thenByNone', "None") : groupingLabel(grouping);
}

export function groupingLabel(grouping: AgentHomeGrouping): string {
	switch (grouping) {
		case 'group': return localize('voltAgent.home.filter.group', "Group");
		case 'repository': return 'Repository';
		case 'workspace': return 'Workspace';
		case 'updated': return 'Updated';
		case 'status': return 'Status';
		case 'environment': return 'Environment';
		default: {
			const unexpected: never = grouping;
			return unexpected;
		}
	}
}

export function isStatusFilterActive(state: IAgentHomeViewState): boolean {
	return !sameSet(state.status, DEFAULT_AGENT_HOME_STATUS);
}

export function isPrFilterActive(state: IAgentHomeViewState): boolean {
	return !sameSet(state.pr, DEFAULT_AGENT_HOME_PR);
}

export function isEnvironmentFilterActive(state: IAgentHomeViewState): boolean {
	return !sameSet(state.environment, DEFAULT_AGENT_HOME_ENVIRONMENT) || (state.environment.has('cloud') && state.hiddenMachines.size > 0);
}

export function isSourceFilterActive(state: IAgentHomeViewState): boolean {
	return !sameSet(state.source, DEFAULT_AGENT_HOME_SOURCE);
}

export function isArchivedFilterActive(state: IAgentHomeViewState): boolean {
	return state.archived !== 'hide';
}

export function anyHomeFilterActive(state: IAgentHomeViewState): boolean {
	return isStatusFilterActive(state)
		|| isPrFilterActive(state)
		|| isEnvironmentFilterActive(state)
		|| isSourceFilterActive(state)
		|| isArchivedFilterActive(state);
}

export type AgentHomeSessionStatus = Exclude<AgentHomeStatusFilter, 'unread'>;

/** Groupings that list agent tabs directly under fixed headers instead of under their project. */
export function isFlatGrouping(grouping: AgentHomeGrouping): boolean {
	return grouping === 'group' || grouping === 'updated' || grouping === 'status' || grouping === 'environment';
}

/**
 * Where a session stands, from the harness's point of view. A pending
 * approval or question outranks a live run; a failed or interrupted run needs
 * the user too. A stopped run is finished: the user chose to end it.
 */
export function sessionPrimaryStatus(session: IAgentSessionMeta): AgentHomeSessionStatus {
	if (session.attention) {
		return 'needsAttention';
	}
	switch (session.status) {
		case 'running':
			return 'working';
		case 'error':
		case 'interrupted':
			return 'needsAttention';
		case 'done':
		case 'cancelled':
			return 'done';
		case 'idle':
			return session.turnCount === 0 || session.hasDraft ? 'draft' : 'done';
		default: {
			const unexpected: never = session.status;
			return unexpected;
		}
	}
}

/**
 * Whether a chat belongs in the Inbox: it waits on the user (an approval, a question, a failed or
 * interrupted run) or has something new to read. `unread` adds what this window knows before history
 * does. Subagent chats answer to their parent. Archived and snoozed chats were put away; a settled
 * one comes back only to ask something.
 */
export function isInboxSession(session: IAgentSessionMeta, unread = false): boolean {
	if (session.archived || session.subagent || session.snoozed) {
		return false;
	}
	if (session.attention) {
		return true;
	}
	if (session.settled) {
		return false;
	}
	return unread || !!session.unread || sessionPrimaryStatus(session) === 'needsAttention';
}

export interface IInboxLookup {
	isUnread(id: string): boolean;
	/** The chat a side chat or subagent belongs to. */
	parentOf(session: IAgentSessionMeta): string | undefined;
	isSubagent(session: IAgentSessionMeta): boolean;
}

/**
 * The rows the Inbox lists: top-level chats that belong there, and the ones whose side chat does or
 * whose subagent is asking something (both are drawn under their chat).
 */
export function inboxChatIds(sessions: readonly IAgentSessionMeta[], lookup: IInboxLookup): Set<string> {
	const byId = new Map(sessions.map(session => [session.id, session]));
	const parentOf = (session: IAgentSessionMeta) => {
		const parent = lookup.parentOf(session);
		return parent && parent !== session.id ? byId.get(parent) : undefined;
	};
	const ids = new Set<string>();
	for (const session of sessions) {
		const subagent = lookup.isSubagent(session);
		const belongs = subagent ? !!session.attention && !session.archived : isInboxSession(session, lookup.isUnread(session.id));
		if (!belongs) {
			continue;
		}
		let root = session;
		const seen = new Set([session.id]);
		for (let parent = parentOf(root); parent && !seen.has(parent.id); parent = parentOf(root)) {
			seen.add(parent.id);
			root = parent;
		}
		if (root === session) {
			if (!subagent) {
				ids.add(session.id);
			}
		} else if (!lookup.isSubagent(root) && !root.archived && !root.snoozed && (!root.settled || session.attention)) {
			ids.add(root.id);
		}
	}
	return ids;
}

/** Opening a chat reads it; its Inbox row stays until the user leaves the chat or puts it away. */
export function keepsInboxRow(session: IAgentSessionMeta, shownChatId: string | undefined, previous: ReadonlySet<string>): boolean {
	return session.id === shownChatId && previous.has(session.id) && !session.archived && !session.snoozed && !session.settled;
}

/** The chat after `current` among those that need the user (longest wait first), going round; undefined when no other does. */
export function nextNeedsYouChat(chatIds: readonly string[], current: string | undefined): string | undefined {
	const ids = [...new Set(chatIds)];
	const next = ids[(current === undefined ? 0 : ids.indexOf(current) + 1) % Math.max(ids.length, 1)];
	return next === current ? undefined : next;
}

/** Every status filter a session answers to: its primary status, an unsent draft, unread. */
export function sessionStatusTags(session: IAgentSessionMeta): readonly AgentHomeStatusFilter[] {
	const primary = sessionPrimaryStatus(session);
	const tags: AgentHomeStatusFilter[] = [primary];
	if (session.hasDraft && primary !== 'draft') {
		tags.push('draft');
	}
	if (session.unread) {
		tags.push('unread');
	}
	return tags;
}

/** What a session's linked pull requests add up to (see agentPullRequests.ts sessionPrFilterTag), or "No PR". */
export function sessionPrTag(_session: IAgentSessionMeta, tags?: ReadonlyMap<string, AgentHomePrFilter>): AgentHomePrFilter {
	return tags?.get(_session.id) ?? 'none';
}

/**
 * The cloud machine a chat belongs to: the one it was copied here from, else the one `chatMachines`
 * (chat id to machine id) names for it, e.g. the machine the chat launched. Undefined for a chat of
 * this computer.
 */
export function sessionMachineId(session: IAgentSessionMeta, chatMachines?: ReadonlyMap<string, string>): string | undefined {
	return session.machine?.id ?? chatMachines?.get(session.id);
}

/** Cloud for a chat of a cloud machine (see {@link sessionMachineId}), else this computer. */
export function sessionEnvironmentTag(session: IAgentSessionMeta, chatMachines?: ReadonlyMap<string, string>): AgentHomeEnvironmentFilter {
	return sessionMachineId(session, chatMachines) ? 'cloud' : 'local';
}

/** Whether the Environment filter lets a chat through: its environment, then its own machine. */
export function sessionPassesEnvironmentFilter(session: IAgentSessionMeta, state: Pick<IAgentHomeViewState, 'environment' | 'hiddenMachines'>, chatMachines?: ReadonlyMap<string, string>): boolean {
	const machine = sessionMachineId(session, chatMachines);
	if (!machine) {
		return state.environment.has('local');
	}
	return state.environment.has('cloud') && !state.hiddenMachines.has(machine);
}

/** A machine's row in the Environment filter is checked: Cloud is on and the machine is not hidden. */
export function isMachineShown(state: Pick<IAgentHomeViewState, 'environment' | 'hiddenMachines'>, machineId: string): boolean {
	return state.environment.has('cloud') && !state.hiddenMachines.has(machineId);
}

/** The Cloud row is checked: every machine in `listed` shows. */
export function isCloudShown(state: Pick<IAgentHomeViewState, 'environment' | 'hiddenMachines'>, listed: readonly string[]): boolean {
	return state.environment.has('cloud') && listed.every(id => !state.hiddenMachines.has(id));
}

/** The Cloud row: every machine on, or (when they all show already) cloud chats off. */
export function toggleCloudFilter(state: IAgentHomeViewState, listed: readonly string[]): IAgentHomeViewState {
	const environment = new Set(state.environment);
	if (isCloudShown(state, listed)) {
		environment.delete('cloud');
	} else {
		environment.add('cloud');
	}
	return { ...state, environment, hiddenMachines: new Set() };
}

/**
 * One machine's row, given every machine the menu lists. Checking one while Cloud is off shows that
 * machine alone; unchecking the last one that shows turns Cloud off, which is what that means.
 */
export function toggleMachineFilter(state: IAgentHomeViewState, machineId: string, listed: readonly string[]): IAgentHomeViewState {
	const environment = new Set(state.environment);
	let hidden: Set<string>;
	if (!environment.has('cloud')) {
		environment.add('cloud');
		hidden = new Set(listed.filter(id => id !== machineId));
	} else {
		hidden = new Set(state.hiddenMachines);
		if (hidden.has(machineId)) {
			hidden.delete(machineId);
		} else {
			hidden.add(machineId);
		}
		if (listed.length && listed.every(id => hidden.has(id))) {
			environment.delete('cloud');
			hidden = new Set();
		}
	}
	return { ...state, environment, hiddenMachines: hidden };
}

/** Name of this machine in the Environment grouping and filter. */
export function localEnvironmentLabel(): string {
	if (isMacintosh) {
		return localize('voltAgent.home.thisMac', "This Mac");
	}
	if (isWindows) {
		return localize('voltAgent.home.thisPc', "This PC");
	}
	return localize('voltAgent.home.thisComputer', "This Computer");
}

export function environmentLabel(tag: AgentHomeEnvironmentFilter): string {
	switch (tag) {
		case 'cloud': return localize('voltAgent.home.cloud', "Cloud");
		case 'local': return localEnvironmentLabel();
		default: {
			const unexpected: never = tag;
			return unexpected;
		}
	}
}

/** Every folder the session works in; the first is its primary folder. */
export function sessionFolders(session: IAgentSessionMeta): readonly string[] {
	if (session.workspaceFolders?.length) {
		return session.workspaceFolders;
	}
	return session.workspaceFolder ? [session.workspaceFolder] : [];
}

export function folderSourceTag(folder: IAgentHomeFolder): AgentHomeSourceFilter {
	return folder.workspace ? 'workspaceFile' : 'folder';
}

/** A session from a `.code-workspace` or with several folders came from a workspace, not a folder. */
export function sessionSourceTag(session: IAgentSessionMeta, workspaceFileIds: ReadonlySet<string> = new Set()): AgentHomeSourceFilter {
	return sessionFolders(session).length > 1 || workspaceFileIds.has(session.workspaceId) ? 'workspaceFile' : 'folder';
}

export function sessionPassesHomeFilters(session: IAgentSessionMeta, state: IAgentHomeViewState, workspaceFileIds?: ReadonlySet<string>, prTags?: ReadonlyMap<string, AgentHomePrFilter>, chatMachines?: ReadonlyMap<string, string>): boolean {
	if (session.archived && state.archived !== 'show') {
		return false;
	}
	if (!sessionStatusTags(session).some(tag => state.status.has(tag))) {
		return false;
	}
	if (!state.pr.has(sessionPrTag(session, prTags))) {
		return false;
	}
	if (!sessionPassesEnvironmentFilter(session, state, chatMachines)) {
		return false;
	}
	return state.source.has(sessionSourceTag(session, workspaceFileIds));
}

/**
 * `manual` is the dragged order (chat ids, see {@link placeChatInOrder}). Under Manual order, chats it does not
 * list yet (new ones) lead, newest first; the rest keep their places, so activity no longer moves them.
 */
export function sortSessionsForHome(sessions: readonly IAgentSessionMeta[], order: AgentHomeChatOrder, manual: readonly string[] = []): IAgentSessionMeta[] {
	const copy = [...sessions];
	switch (order) {
		case 'updated':
			return copy.sort((a, b) => sessionStamp(b) - sessionStamp(a));
		case 'status':
			return copy.sort((a, b) => statusRank(sessionPrimaryStatus(a)) - statusRank(sessionPrimaryStatus(b)) || sessionStamp(b) - sessionStamp(a));
		case 'manual': {
			const rank = new Map(manual.map((id, index) => [id, index]));
			const at = (session: IAgentSessionMeta) => rank.get(session.id) ?? -1;
			return copy.sort((a, b) => at(a) - at(b) || sessionStamp(b) - sessionStamp(a));
		}
		default: {
			const unexpected: never = order;
			return unexpected;
		}
	}
}

/** Most chats the Manual order remembers; the oldest arrangement goes first. */
export const AGENT_HOME_MANUAL_ORDER_LIMIT = 2000;

/**
 * The Manual order after `moved` is dropped before or after `target` in a group that lists `group` (every chat of
 * the group, in the order it shows). The whole group is written down, so its chats hold their places from now on;
 * it takes the place of the first of them in `order`, leaving other groups' chats where they were.
 */
export function placeChatInOrder(order: readonly string[], group: readonly string[], moved: string, target: string, after: boolean): string[] {
	const block = group.filter(id => id !== moved);
	const at = block.indexOf(target);
	if (at < 0 || moved === target) {
		return [...order];
	}
	block.splice(after ? at + 1 : at, 0, moved);
	const members = new Set(block);
	const next: string[] = [];
	let placed = false;
	for (const id of order) {
		if (!members.has(id)) {
			next.push(id);
		} else if (!placed) {
			next.push(...block);
			placed = true;
		}
	}
	return (placed ? next : [...block, ...next]).slice(0, AGENT_HOME_MANUAL_ORDER_LIMIT);
}

/** The Manual order as stored: chat ids, or nothing for a damaged entry. */
export function reviveManualChatOrder(raw: unknown): string[] {
	return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string').slice(0, AGENT_HOME_MANUAL_ORDER_LIMIT) : [];
}

/** When the session last came to the user's attention: its last change, or the end of its snooze. */
export function sessionStamp(session: IAgentSessionMeta): number {
	// A thread back from snooze returns to the top of the inbox, the way snoozed mail does.
	const changed = session.updatedAt || session.createdAt;
	return session.wokeAt === undefined ? changed : Math.max(changed, session.wokeAt);
}

export const STATUS_BUCKET_ORDER: readonly AgentHomeSessionStatus[] = ['needsAttention', 'working', 'draft', 'done'];

function statusRank(status: AgentHomeSessionStatus): number {
	return STATUS_BUCKET_ORDER.indexOf(status);
}

export type AgentHomeUpdatedBucket = 'today' | 'yesterday' | 'week' | 'month' | 'older';

export const UPDATED_BUCKET_ORDER: readonly AgentHomeUpdatedBucket[] = ['today', 'yesterday', 'week', 'month', 'older'];

/** Calendar days in local time, like VS Code's history: Today, Yesterday, Last 7 Days, Last 30 Days, Older. */
export function updatedBucketId(stamp: number, now: number): AgentHomeUpdatedBucket {
	if (!stamp) {
		return 'older';
	}
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	const today = start.getTime();
	const day = 86_400_000;
	if (stamp >= today) {
		return 'today';
	}
	if (stamp >= today - day) {
		return 'yesterday';
	}
	if (stamp >= today - 7 * day) {
		return 'week';
	}
	if (stamp >= today - 30 * day) {
		return 'month';
	}
	return 'older';
}

export function updatedBucketLabel(id: AgentHomeUpdatedBucket): string {
	switch (id) {
		case 'today': return localize('voltAgent.home.today', "Today");
		case 'yesterday': return localize('voltAgent.home.yesterday', "Yesterday");
		case 'week': return localize('voltAgent.home.last7', "Last 7 Days");
		case 'month': return localize('voltAgent.home.last30', "Last 30 Days");
		case 'older': return localize('voltAgent.home.older', "Older");
		default: {
			const unexpected: never = id;
			return unexpected;
		}
	}
}

export function statusBucketLabel(id: AgentHomeStatusFilter): string {
	switch (id) {
		case 'needsAttention': return localize('voltAgent.home.filter.needsAttention', "Needs Attention");
		case 'unread': return localize('voltAgent.home.filter.unread', "Unread");
		case 'working': return localize('voltAgent.home.filter.working', "Working");
		case 'draft': return localize('voltAgent.home.filter.draft', "Draft");
		case 'done': return localize('voltAgent.home.filter.done', "Done");
		default: {
			const unexpected: never = id;
			return unexpected;
		}
	}
}

function sameSet<T>(actual: ReadonlySet<T>, expected: readonly T[]): boolean {
	if (actual.size !== expected.length) {
		return false;
	}
	return expected.every(item => actual.has(item));
}

function reviveShow(value: Partial<IAgentHomeViewStateJson>): Set<AgentHomeShowField> {
	const show = reviveSet(value.show, isShowField, new Set(DEFAULT_AGENT_HOME_SHOW));
	const revision = Array.isArray(value.show) ? value.showRevision ?? 1 : AGENT_HOME_SHOW_REVISION;
	if (revision < 2) {
		show.add('status');
	}
	if (revision < 3) {
		show.add('branch');
		show.add('model');
	}
	if (revision < 4) {
		show.add('summary');
	}
	if (revision === 5) {
		show.delete('details');
	}
	if (revision < 7) {
		show.add('workspace');
	}
	return show;
}

function reviveSet<T>(raw: readonly T[] | undefined, guard: (value: unknown) => value is T, fallback: ReadonlySet<T>): Set<T> {
	if (!Array.isArray(raw)) {
		return new Set(fallback);
	}
	const next = raw.filter(guard);
	return next.length ? new Set(next) : new Set(fallback);
}

function isGrouping(value: unknown): value is AgentHomeGrouping {
	return value === 'group' || value === 'repository' || value === 'workspace' || value === 'updated' || value === 'status' || value === 'environment';
}

function isSubGrouping(value: unknown): value is AgentHomeSubGrouping {
	return value === 'none' || value === 'group' || value === 'updated' || value === 'status' || value === 'environment';
}

function isChatOrder(value: unknown): value is AgentHomeChatOrder {
	return value === 'updated' || value === 'status' || value === 'manual';
}

function isGroupOrder(value: unknown): value is AgentHomeGroupOrder {
	return value === 'updated' || value === 'manual';
}

function isShowField(value: unknown): value is AgentHomeShowField {
	return value === 'status' || value === 'updated' || value === 'environment' || value === 'pr' || value === 'workspace' || value === 'branch' || value === 'machine' || value === 'model' || value === 'summary' || value === 'details';
}

function isStatusFilter(value: unknown): value is AgentHomeStatusFilter {
	return value === 'needsAttention' || value === 'unread' || value === 'working' || value === 'draft' || value === 'done';
}

function isPrFilter(value: unknown): value is AgentHomePrFilter {
	return value === 'draft' || value === 'open' || value === 'merged' || value === 'closed' || value === 'none';
}

function isEnvironmentFilter(value: unknown): value is AgentHomeEnvironmentFilter {
	return value === 'cloud' || value === 'local';
}

function isSourceFilter(value: unknown): value is AgentHomeSourceFilter {
	return value === 'folder' || value === 'workspaceFile';
}
