/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { derivePromptLine, deriveTitle } from '../../../../services/voltRuntime/common/history/agentHistoryLog.js';
import { isLiveTaskState } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import type { IOrchState } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { canonicalProjectRoot, uriFromStoredRoot } from '../../../../services/voltRuntime/common/sessionContext.js';
import { isUsageLimitText } from '../../../../services/voltRuntime/common/acpNotices.js';
import { AGENT_INBOX_GROUPS, AgentInboxGroup, IAgentInboxEntry } from '../../common/agentInbox.js';
import { agentSourceLabel } from '../../../../../platform/voltEditorImport/common/agentSessions.js';
import { AgentHomeSessionShelf, sessionHomeShelf } from '../../common/agentSessionStatus.js';
import { combineDayAndTime, MINUTES_PER_DAY } from '../ui/dateTime/voltDateTime.js';
import dayjs from '../ui/vendor/dayjs.js';
import {
	AgentHomeEnvironmentFilter,
	AgentHomeGrouping,
	AgentHomePrFilter,
	AgentHomeSessionStatus,
	AgentHomeSubGrouping,
	AgentHomeUpdatedBucket,
	anyHomeFilterActive,
	environmentLabel,
	folderSourceTag,
	IAgentHomeViewState,
	isFlatGrouping,
	sessionEnvironmentTag,
	sessionFolders,
	effectiveSubGrouping,
	sessionPassesHomeFilters,
	sessionPrimaryStatus,
	sessionStamp,
	sortSessionsForHome,
	STATUS_BUCKET_ORDER,
	statusBucketLabel,
	UPDATED_BUCKET_ORDER,
	updatedBucketId,
	updatedBucketLabel,
} from './agentHomeFilter.js';
import { dominantRepoOwner, IAgentRepoInfo, repoDisplayName } from './agentRepoInfo.js';
import { isScratchSession, scratchProjectLabel } from './agentHomeWorkspace.js';
import { chatGroupBucketId, childChatGroups, IAgentHomeChatGroup } from './agentHomeChatGroups.js';
import { ICloudTask } from '../../../../services/voltRuntime/common/cloud/cloudTasks.js';

export { sessionHomeShelf };
export type { AgentHomeSessionShelf };

export interface IAgentHomeFolder {
	readonly uri: URI;
	readonly name: string;
	readonly current: boolean;
	readonly workspace: boolean;
	/** Workspace identity of a `.code-workspace` entry; sessions created in it carry the same id. */
	readonly workspaceId?: string;
}

/** A project row in Repository or Workspace grouping. It holds agent tabs, never other projects. */
export interface IAgentHomeProject {
	readonly key: string;
	readonly label: string;
	readonly kind: 'repository' | 'workspace';
	/** Two or more folders (or repositories) in one agent tab. */
	readonly multi: boolean;
	/** Folder a click or a new chat opens. Absent when the row spans several folders or none was recorded. */
	readonly folder?: IAgentHomeFolder;
	readonly current: boolean;
}

export type AgentHomeSectionKey = 'repositories' | 'workspaces' | 'agents';
export type AgentHomeGroupId = 'working' | 'settled' | 'snooze';
export type AgentHomeActionId = 'search' | 'automations' | 'customize';

export type AgentHomeElement =
	| { readonly type: 'newChat' }
	| { readonly type: 'action'; readonly id: AgentHomeActionId }
	| { readonly type: 'section'; readonly key: AgentHomeSectionKey; readonly add?: boolean }
	| { readonly type: 'folder'; readonly project: IAgentHomeProject }
	/** `count` is shown on headers that fold busy rows away (Working). */
	| { readonly type: 'bucket'; readonly id: string; readonly label: string; readonly add?: boolean; readonly count?: number }
	| { readonly type: 'group'; readonly id: AgentHomeGroupId; readonly count?: number }
	/**
	 * `nested` sessions sit under their project; the others name it on their second line.
	 * `sideDepth` is set on a run listed under its run group. Side chats are rows like any other chat.
	 */
	| { readonly type: 'session'; readonly session: IAgentSessionMeta; readonly folderKey: string; readonly nested: boolean; readonly sideDepth?: number; readonly runMember?: IAgentHomeRunMember; /** The last row of its group or "then by" header: its tree line ends there. */ readonly tail?: boolean; /** In none of the user's groups, in a list that shows those as headers: it hangs on no header's line. */ readonly loose?: boolean; /** Indent steps past its usual place, inside folders in folders (see {@link AgentHomeElement} `subgroup`). */ readonly shift?: number; /** Listed under its parent chat's Subagents or Side Chats row: hangs on that row's guide. */ readonly inFold?: boolean }
	/** One prompt sent to several models: a row that opens the compare view and folds out into its runs. */
	| { readonly type: 'runGroup'; readonly group: IAgentHomeRunGroup; readonly folderKey: string; readonly nested: boolean }
	/** A "then by" header inside a group: the chats of one status, date range, environment or user group there. `key` is its rows' group key. */
	| { readonly type: 'subgroup'; readonly key: string; readonly label: string; readonly count: number; readonly nested: boolean; /** Its id in the level (`done`, a user group's id, {@link AGENT_HOME_NO_GROUP_ID}), and the level. */ readonly id: string; readonly by: Exclude<AgentHomeSubGrouping, 'none'>; /** Indent steps (8px each) past a group's own rows: a folder in a folder, and what is inside it. */ readonly shift?: number; /** On a ticket's row among a status group's chats: what its second line says. */ readonly ticket?: { readonly project?: string; readonly updatedAt: number } }
	| { readonly type: 'more'; readonly groupKey: string; readonly hidden: number; readonly nested: boolean; readonly tail?: boolean; readonly loose?: boolean; readonly shift?: number }
	/** A ticket's group: the ticket itself, first in the group; opens the ticket in Fleet through one of its chats (`sessionId`). */
	/**
	 * Under a chat's row, what it has to open (folded until the user opens the chat's row): each pull request,
	 * opening its page; its changes waiting for review, opening the review.
	 */
	| { readonly type: 'sessionItem'; readonly key: string; readonly sessionId: string; /** `subagents` / `sideChats`: a folded row listing those chats of this one; `scriptsRoot`: Scripts, one row holding a `scripts` row per tool its project can run (npm, Go, Cargo, …), by `scriptPackage` when a tool has several files, each `script` a row. */ readonly kind: 'pr' | 'changes' | 'subagents' | 'sideChats' | 'scriptsRoot' | 'scripts' | 'scriptPackage' | 'script' | 'artifactsRoot' | 'artifactFolder' | 'artifact' | 'artifactVersion' | 'surfaceRoot' | 'surface'; /** `surfaceRoot` / `surface`: a group of what the chat made or has open (Designs, Browser, …) and one row of it; `id` is the canvas, the board or the tab. */ readonly surface?: { readonly group: AgentHomeSurfaceGroup; readonly id?: string }; /** `artifact` / `artifactVersion`: which one; `at` is when it last changed, `current` marks the version the file is at. */ readonly artifact?: { readonly id: string; readonly versionId?: string; readonly at: number; readonly current?: boolean }; /** `script`: the shell command that runs it (`npm run dev`). */ readonly run?: string; /** `scripts` / `scriptPackage`: the file that defines them, for its file icon. */ readonly resource?: string; /** Rows inside Scripts: how many folds in from it (a tool 1, its package.json 2, a script 2 or 3), for the indent and guides. */ readonly depth?: number; /** `script`: not one of the project's own (npm's install). */ readonly extra?: boolean; readonly label: string; readonly detail?: string; /** Changes: the line counts, drawn as git colors them. */ readonly lines?: { readonly added: number; readonly removed: number }; readonly state?: string; readonly pr?: { readonly host: string; readonly owner: string; readonly name: string; readonly number: number }; readonly shift?: number; /** `subagents` / `sideChats`: the providers of its chats, newest first, drawn as stacked avatars. */ readonly providers?: readonly string[] }
	| { readonly type: 'ticket'; readonly groupId: string; readonly sessionId: string; readonly label: string; /** Indent steps, as its group's chats (a ticket's row among a status group's). */ readonly shift?: number }
	| { readonly type: 'empty'; readonly key: string; readonly filtered: boolean }
	/** Cloud tasks this Volt sent: a header with the tasks under it (see {@link buildCloudHomeNodes}). */
	| { readonly type: 'cloudHeader'; readonly count: number }
	| { readonly type: 'cloud'; readonly task: ICloudTask };

/** A run of a group as its row shows it: the model instead of the chat's title. */
export interface IAgentHomeRunMember {
	readonly sessionId: string;
	readonly label: string;
	readonly family: string;
	readonly branch: string;
	readonly statusLabel: string;
	readonly badge?: IAgentHomeStatusBadge;
	readonly winner?: boolean;
	readonly discarded?: boolean;
}

export interface IAgentHomeRunGroup {
	readonly id: string;
	/** Stands in for the group wherever the list sorts, filters and groups chats: dates, project, status. */
	readonly session: IAgentSessionMeta;
	readonly families: readonly string[];
	/** "3 models · 2 working". */
	readonly summary: string;
	readonly badge?: IAgentHomeStatusBadge;
	readonly members: readonly IAgentHomeRunMember[];
	/** The runs' own history entries, for those that have one yet. */
	readonly metas: ReadonlyMap<string, IAgentSessionMeta>;
}

export interface IAgentHomeNode {
	readonly element: AgentHomeElement;
	readonly children?: readonly IAgentHomeNode[];
	readonly collapsed?: boolean;
}

/** What a chat made or has open beside it, each a fold under its row: in this order. */
export type AgentHomeSurfaceGroup = 'designs' | 'browser' | 'scratch' | 'terminals' | 'tabs';

export interface IAgentHomeSurfaceGroup {
	readonly group: AgentHomeSurfaceGroup;
	readonly label: string;
	readonly rows: readonly { readonly id: string; readonly label: string; readonly detail?: string; /** A file's tab: its resource, for the file icon. */ readonly resource?: string }[];
}

/**
 * The folds under a chat for what it made or has open (Designs, Browser, Scratch, Terminals, Open Tabs),
 * like Artifacts: the group's name and count, folded, its rows one fold in. A group with no rows has no fold.
 */
export function chatSurfaceNodes(sessionId: string, shift: number, groups: readonly IAgentHomeSurfaceGroup[]): IAgentHomeNode[] {
	return groups.filter(group => group.rows.length).map(group => ({
		element: { type: 'sessionItem', key: `${sessionId}:surfaceRoot:${group.group}`, sessionId, kind: 'surfaceRoot', surface: { group: group.group }, label: group.label, detail: String(group.rows.length), shift },
		collapsed: true,
		children: group.rows.map(row => ({
			element: {
				type: 'sessionItem' as const, key: `${sessionId}:surface:${group.group}:${row.id}`, sessionId, kind: 'surface' as const, surface: { group: group.group, id: row.id },
				label: row.label, ...(row.detail ? { detail: row.detail } : {}), ...(row.resource ? { resource: row.resource } : {}), depth: 1, shift: shift + 1,
			},
		})),
	}));
}

export interface IAgentHomeTreeOptions {
	readonly now?: number;
	/** Repository facts by folder path, as sessions store it (see {@link folderPath}). */
	readonly repos?: ReadonlyMap<string, IAgentRepoInfo>;
	/** Rows shown per group, by group key; groups start at {@link AGENT_HOME_GROUP_LIMIT}. */
	readonly limits?: ReadonlyMap<string, number>;
	/** The chat on screen: its row shows even past its group's Show more, so its highlight is always there. */
	readonly keep?: string;
	/** What each session's linked pull requests add up to, for the PR filter. Absent: "No PR". */
	readonly prTags?: ReadonlyMap<string, AgentHomePrFilter>;
	/** Chat id to the cloud machine it launched, for the Environment filter's machines. Chats copied from a machine name theirs. */
	readonly chatMachines?: ReadonlyMap<string, string>;
	/** Run groups: each replaces its runs' rows with one row that folds out into them. */
	readonly runGroups?: readonly IAgentHomeRunGroup[];
	/** Fold busy chats into a collapsed Working shelf below the active list (`volt.agent.home.workingSection`). */
	readonly workingShelf?: boolean;
	/** What the orchestrator knows that history does not: a turn starting, or subagents still running. See {@link agentHomeLiveWork}. */
	readonly live?: ReadonlyMap<string, AgentHomeWorkState>;
	/** Chat ids in the order they were dragged into, for Manual chat order. */
	readonly manualOrder?: readonly string[];
	/**
	 * Filled while building: every chat id of each group whose rows can be dragged into order, by group key (a
	 * session row's `folderKey`), in the order shown, rows behind "More" included.
	 */
	readonly groupMembers?: Map<string, readonly string[]>;
	/** Groups the user made: each lists its chats under its own header, out of their status groups. */
	readonly chatGroups?: readonly IAgentHomeChatGroup[];
	/** The Inbox: only these chats, before the view's own filters, under Needs You and Done when grouped by status. */
	readonly inbox?: ReadonlyMap<string, IAgentInboxEntry>;
}

/** Agent tabs shown in a group before a "Show more" row. */
export const AGENT_HOME_GROUP_LIMIT = 20;
/** Initial tabs in the Updated "Last 7 Days" bucket before Show more. */
export const AGENT_HOME_WEEK_LIMIT = 7;
/** Sentinel limit after Show more: reveal every remaining tab in that group. */
export const AGENT_HOME_GROUP_EXPAND_ALL = Number.MAX_SAFE_INTEGER;

/** Parking shelves below the active list (and below Working), in display order. */
export const AGENT_HOME_SHELVES: readonly Exclude<AgentHomeSessionShelf, 'active'>[] = ['settled', 'snooze'];

/**
 * Why a chat is busy without needing the user: its own turn runs (`working`), or it stopped while
 * the subagents it started still run and will wake it with their reports (`delegating`).
 */
export type AgentHomeWorkState = 'working' | 'delegating';

/**
 * Busy chats as the orchestrator sees them. A chat waiting on an approval or answer is not busy, and
 * neither is one whose subagent waits on the user: both need the user, so they stay in the inbox.
 */
export function agentHomeLiveWork(state: Pick<IOrchState, 'threads' | 'tasks'>): Map<string, AgentHomeWorkState> {
	const delegating = new Set<string>();
	const blocked = new Set<string>();
	for (const task of Object.values(state.tasks)) {
		if (task.source !== 'volt' || !isLiveTaskState(task.state)) {
			continue;
		}
		(task.state === 'waiting' ? blocked : delegating).add(task.parentId);
	}
	const live = new Map<string, AgentHomeWorkState>();
	for (const thread of Object.values(state.threads)) {
		if (thread.inputs.length) {
			continue;
		}
		if (thread.active) {
			live.set(thread.id, 'working');
		} else if (delegating.has(thread.id) && !blocked.has(thread.id)) {
			live.set(thread.id, 'delegating');
		}
	}
	return live;
}

export function sameLiveWork(a: ReadonlyMap<string, AgentHomeWorkState>, b: ReadonlyMap<string, AgentHomeWorkState>): boolean {
	return a.size === b.size && [...a].every(([id, state]) => b.get(id) === state);
}

/**
 * Whether a chat is busy with work that does not need the user, from its history and the
 * orchestrator's view (`live`). Pending approvals and questions, failures and interruptions need the
 * user; a turn the orchestrator is starting again (a retry, a queued prompt) is work.
 */
export function sessionWorkState(session: IAgentSessionMeta, live?: AgentHomeWorkState): AgentHomeWorkState | undefined {
	if (session.attention) {
		return undefined;
	}
	if (session.status === 'running' || live === 'working') {
		return 'working';
	}
	if (session.status === 'error' || session.status === 'interrupted') {
		return undefined;
	}
	return live;
}

/** Working shelf: busy inbox chats. Pinned chats stay pinned; Settled and Snoozed keep their own shelves. */
export function sessionInWorkingShelf(session: IAgentSessionMeta, live?: AgentHomeWorkState): boolean {
	return !session.pinned && sessionHomeShelf(session) === 'active' && sessionWorkState(session, live) !== undefined;
}

/**
 * The Working shelf lists the chat the user last sent work to first. Runs ending and Volt's own
 * wake-ups (subagent reports, pull request news) do not move a row, so the order holds while agents work.
 */
export function sortWorkingSessions(sessions: readonly IAgentSessionMeta[]): IAgentSessionMeta[] {
	const sent = (session: IAgentSessionMeta) => Math.max(session.createdAt, session.lastUserPromptAt ?? session.lastPromptAt ?? 0);
	return [...sessions].sort((a, b) => sent(b) - sent(a) || a.id.localeCompare(b.id));
}

export function compactSessionAge(updatedAt: number, now: number): string {
	return compactDuration(now - updatedAt);
}

/**
 * Time left on a snooze: whole minutes rounded up, then the nearest hour, day or week, so a
 * fresh 2 hour snooze reads "2h" rather than "1h" a second after it starts.
 */
export function compactCountdown(ms: number): string {
	const minutes = Math.max(1, Math.ceil(ms / 60_000));
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.round(minutes / 60);
	if (hours < 24) {
		return `${hours}h`;
	}
	const days = Math.round(hours / 24);
	if (days < 7) {
		return `${days}d`;
	}
	return `${Math.round(days / 7)}w`;
}

/** "45s", "12m", "3h", "2d", "1w": the age slot of a row. */
export function compactDuration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) {
		return `${Math.max(1, seconds)}s`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return `${hours}h`;
	}
	const days = Math.floor(hours / 24);
	if (days < 7) {
		return `${days}d`;
	}
	return `${Math.floor(days / 7)}w`;
}

/**
 * Agent layout has no tab strip: one agent fills the main panel and the left
 * menu switches between them. A non-agent editor (file, browser, changes)
 * gets a single title bar so it can still be told apart and closed.
 */
export function agentPanelTabsMode(nonAgentEditors: number): 'none' | 'single' {
	return nonAgentEditors > 0 ? 'single' : 'none';
}

export function sessionsForFolder(folder: IAgentHomeFolder, sessions: readonly IAgentSessionMeta[]): IAgentSessionMeta[] {
	const folderUri = folder.uri.toString();
	const folderPathValue = folder.uri.fsPath;
	return sessions
		.filter(session => sessionMatchesFolder(session, folderUri, folderPathValue, folder.name))
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** A chat of `root`'s project: one of its folders is the project's (a chat in a worktree records its project's folder). */
export function sessionInProject(session: IAgentSessionMeta, root: URI): boolean {
	const key = canonicalProjectRoot(root).toString();
	return sessionFolders(session).some(path => {
		try {
			return canonicalProjectRoot(uriFromStoredRoot(path)).toString() === key;
		} catch {
			return false;
		}
	});
}

export function latestSessionForFolder(folder: IAgentHomeFolder, sessions: readonly IAgentSessionMeta[]): IAgentSessionMeta | undefined {
	return sessionsForFolder(folder, sessions)[0];
}

/**
 * The folder's newest chat that holds only text never sent. A new chat reopens it rather than
 * starting another empty one; `exceptId` (the chat on screen) never counts, so New still gives a blank chat there.
 */
export function unsentDraftForFolder(folder: IAgentHomeFolder, sessions: readonly IAgentSessionMeta[], exceptId?: string): IAgentSessionMeta | undefined {
	return sessionsForFolder(folder, sessions).find(session => session.turnCount === 0 && session.hasDraft && !session.archived && session.id !== exceptId);
}

/**
 * A new chat open in the window that history does not list yet.
 * Nothing has been sent, and there is no saved unsent text, so the row lives
 * only as long as that editor does.
 */
export interface IAgentOpenDraft {
	readonly id: string;
	/** Newest open chat first when several new chats are open. */
	readonly createdAt: number;
	readonly title?: string;
	readonly workspaceId: string;
	readonly workspaceLabel: string;
	readonly workspaceFolder?: string;
	readonly workspaceFolders?: readonly string[];
	/** Set when the new chat is a side chat in another chat's tools. */
	readonly parentId?: string;
}

/**
 * Adds open new chats to the sidebar list. A session history already lists
 * (saved unsent text, or the chat after its first send) keeps that record,
 * so the draft row becomes the real chat instead of sitting beside it.
 */
/** A chat's own chats: the subagents it started and the side chats opened beside it, newest first. */
export interface IAgentChildChats {
	readonly subagents: readonly IAgentSessionMeta[];
	readonly sideChats: readonly IAgentSessionMeta[];
}

/**
 * Splits the list into the chats it shows at the top and each chat's own chats, which go under it.
 * A subagent is never a top-level row; a side chat is, only when its parent is not in the list (so
 * it is not lost).
 */
export function splitChildChats(
	sessions: readonly IAgentSessionMeta[],
	isSubagent: (session: IAgentSessionMeta) => boolean,
	parentOf: (session: IAgentSessionMeta) => string | undefined,
): { readonly top: IAgentSessionMeta[]; readonly children: ReadonlyMap<string, IAgentChildChats> } {
	const ids = new Set(sessions.map(session => session.id));
	const top: IAgentSessionMeta[] = [];
	const subagents = new Map<string, IAgentSessionMeta[]>();
	const sideChats = new Map<string, IAgentSessionMeta[]>();
	const add = (map: Map<string, IAgentSessionMeta[]>, parent: string, session: IAgentSessionMeta) => {
		const list = map.get(parent);
		if (list) {
			list.push(session);
		} else {
			map.set(parent, [session]);
		}
	};
	for (const session of sessions) {
		const parent = parentOf(session);
		const hasParent = !!parent && parent !== session.id && ids.has(parent);
		if (isSubagent(session)) {
			if (hasParent) {
				add(subagents, parent!, session);
			}
		} else if (hasParent) {
			add(sideChats, parent!, session);
		} else {
			top.push(session);
		}
	}
	const newest = (list: IAgentSessionMeta[] | undefined) => (list ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
	const children = new Map<string, IAgentChildChats>();
	for (const parent of new Set([...subagents.keys(), ...sideChats.keys()])) {
		children.set(parent, { subagents: newest(subagents.get(parent)), sideChats: newest(sideChats.get(parent)) });
	}
	return { top, children };
}

export function sessionsWithOpenDrafts(sessions: readonly IAgentSessionMeta[], openDrafts: readonly IAgentOpenDraft[]): IAgentSessionMeta[] {
	if (!openDrafts.length) {
		return sessions as IAgentSessionMeta[];
	}
	const listed = new Set(sessions.map(session => session.id));
	const extras: IAgentSessionMeta[] = [];
	for (const draft of openDrafts) {
		if (!draft.id || listed.has(draft.id)) {
			continue;
		}
		listed.add(draft.id);
		const folders = draft.workspaceFolders?.filter(folder => folder.length > 0);
		extras.push({
			id: draft.id,
			title: draft.title?.trim() ?? '',
			createdAt: draft.createdAt,
			updatedAt: draft.createdAt,
			workspaceId: draft.workspaceId,
			workspaceLabel: draft.workspaceLabel,
			workspaceFolder: draft.workspaceFolder || folders?.[0],
			workspaceFolders: folders && folders.length > 1 ? folders : undefined,
			turnCount: 0,
			preview: '',
			status: 'idle',
			parentId: draft.parentId,
		});
	}
	return extras.length ? [...extras, ...sessions] : sessions as IAgentSessionMeta[];
}

/**
 * Chats whose prompt is on its way to the orchestrator (`sending`: id → prompt) read as they will once
 * the turn is recorded: running, attention and unread cleared, and a draft named by its prompt. So the
 * row moves to Working on the keypress instead of after the agent server's answer.
 */
export function sessionsWithSendingChats(sessions: readonly IAgentSessionMeta[], sending: ReadonlyMap<string, string>, now = Date.now()): IAgentSessionMeta[] {
	if (!sending.size) {
		return sessions as IAgentSessionMeta[];
	}
	return sessions.map(session => {
		const prompt = sending.get(session.id);
		if (prompt === undefined) {
			return session;
		}
		const draft = session.turnCount === 0;
		const title = draft && !session.customTitle ? deriveTitle(prompt) || session.title : session.title;
		return {
			...session,
			title,
			status: 'running',
			unread: undefined,
			attention: undefined,
			wokeAt: undefined,
			hasDraft: false,
			// The reply before this prompt is old news: the row says what was just asked.
			summary: undefined,
			lastPrompt: derivePromptLine(prompt) || session.lastPrompt,
			turnCount: draft ? 1 : session.turnCount,
			updatedAt: Math.max(session.updatedAt, now),
		};
	});
}

/**
 * A new chat with nothing sent and nothing typed. Leaving it throws the row
 * away. Typed text, a mention, or a queued prompt keeps it as a draft.
 */
export function isBlankNewChat(
	chat: { readonly messages: number; readonly draft: string; readonly mentions: number; readonly queued: number },
	saved: { readonly turnCount: number; readonly hasDraft?: boolean } | undefined,
): boolean {
	if (chat.messages > 0 || chat.mentions > 0 || chat.queued > 0 || chat.draft.trim().length > 0) {
		return false;
	}
	if (saved && (saved.turnCount > 0 || saved.hasDraft)) {
		return false;
	}
	return true;
}

export function homeFolderKey(folder: IAgentHomeFolder): string {
	return folder.uri.toString();
}

/** A folder in the form sessions record it: a file system path, or the URI for remote folders. */
export function folderPath(uri: URI): string {
	return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}

/**
 * Recents and the current workspace can name the same folder twice after a
 * park-and-switch. One row per URI keeps the sidebar from stacking copies.
 */
export function uniqueHomeFolders(folders: readonly IAgentHomeFolder[]): IAgentHomeFolder[] {
	const byKey = new Map<string, IAgentHomeFolder>();
	for (const folder of folders) {
		const key = homeFolderKey(folder);
		const existing = byKey.get(key);
		if (!existing) {
			byKey.set(key, folder);
			continue;
		}
		if (folder.current && !existing.current) {
			byKey.set(key, { ...existing, current: true, name: folder.name || existing.name });
		}
	}
	return [...byKey.values()];
}

/**
 * Heights for the open groups: each gets its rows if they fit its fair share of `space`; the rest
 * split what is left evenly. What no group needs is returned as `left`.
 */
export function fairPaneShares(content: readonly number[], space: number): { readonly sizes: number[]; readonly left: number } {
	const sizes = content.map(() => 0);
	const order = content.map((_, index) => index).sort((a, b) => content[a] - content[b]);
	let left = Math.max(0, space);
	order.forEach((index, n) => {
		sizes[index] = Math.min(content[index], Math.floor(left / (order.length - n)));
		left -= sizes[index];
	});
	return { sizes, left };
}

/** Section title for the project groupings. */
export function agentHomeSectionLabel(key: AgentHomeSectionKey): string {
	switch (key) {
		case 'repositories': return localize('voltAgent.home.repositories', "Repositories");
		case 'workspaces': return localize('voltAgent.home.workspaces', "Workspaces");
		case 'agents': return localize('voltAgent.home.agents', "Agents");
		default: {
			const unexpected: never = key;
			return unexpected;
		}
	}
}

/** Cloud tasks, newest first, under a Cloud header above the chats. None: no header. */
export function buildCloudHomeNodes(tasks: readonly ICloudTask[]): IAgentHomeNode[] {
	if (!tasks.length) {
		return [];
	}
	return [{
		element: { type: 'cloudHeader', count: tasks.length },
		children: tasks.map(task => ({ element: { type: 'cloud' as const, task } })),
	}];
}

export function buildAgentHomeTree(
	folders: readonly IAgentHomeFolder[],
	allSessions: readonly IAgentSessionMeta[],
	view: IAgentHomeViewState,
	options: IAgentHomeTreeOptions = {},
): IAgentHomeNode[] {
	const runGroups = new Map((options.runGroups ?? []).map(group => [group.id, group]));
	const sessions = runGroups.size ? withRunGroupRows(allSessions, [...runGroups.values()]) : allSessions;
	const built = buildHomeTree(folders, sessions, view, options);
	return runGroups.size ? foldRunGroups(built, runGroups) : built;
}

/** The runs leave the list; their group stands in for them. */
function withRunGroupRows(sessions: readonly IAgentSessionMeta[], groups: readonly IAgentHomeRunGroup[]): IAgentSessionMeta[] {
	const members = new Set(groups.flatMap(group => group.members.map(member => member.sessionId)));
	return [...sessions.filter(session => !members.has(session.id)), ...groups.map(group => group.session)];
}

/** Turns each group's stand-in row into the group row with its runs under it (folded until opened). */
function foldRunGroups(nodes: readonly IAgentHomeNode[], groups: ReadonlyMap<string, IAgentHomeRunGroup>): IAgentHomeNode[] {
	return nodes.map(node => {
		const element = node.element;
		if (element.type === 'session') {
			const group = groups.get(element.session.id);
			if (group) {
				return {
					element: { type: 'runGroup', group, folderKey: element.folderKey, nested: element.nested },
					collapsed: true,
					children: group.members.map(member => ({
						element: { type: 'session' as const, session: group.metas.get(member.sessionId) ?? runMemberMeta(group, member), folderKey: element.folderKey, nested: element.nested, sideDepth: 1, runMember: member },
					})),
				};
			}
		}
		return node.children ? { ...node, children: foldRunGroups(node.children, groups) } : node;
	});
}

/** A run whose chat has no history yet (its worktree is still being made). */
function runMemberMeta(group: IAgentHomeRunGroup, member: IAgentHomeRunMember): IAgentSessionMeta {
	return {
		...group.session,
		id: member.sessionId,
		title: member.label,
		turnCount: 0,
		preview: '',
		summary: undefined,
		model: member.label,
		worktreeBranch: member.branch,
		pinned: false,
	};
}

function buildHomeTree(
	folders: readonly IAgentHomeFolder[],
	sessions: readonly IAgentSessionMeta[],
	view: IAgentHomeViewState,
	options: IAgentHomeTreeOptions,
): IAgentHomeNode[] {
	const now = options.now ?? Date.now();
	// Grouped by the user's groups with none made: every chat would sit under one "No Group" header.
	// The list is grouped by its second level instead (by status when there is none).
	if (view.grouping === 'group' && !options.chatGroups?.length) {
		const sub = effectiveSubGrouping(view);
		view = { ...view, grouping: sub === 'none' || sub === 'group' ? 'status' : sub, subGrouping: 'none' };
	}
	const unique = uniqueHomeFolders(folders);
	const workspaceFileIds = new Set(unique.flatMap(folder => folder.workspace && folder.workspaceId ? [folder.workspaceId] : []));
	const inbox = options.inbox;
	const visible = sessions.filter(session => (!inbox || inbox.has(session.id)) && sessionPassesHomeFilters(session, view, workspaceFileIds, options.prTags, options.chatMachines));
	if (inbox && !visible.length) {
		return [];
	}
	if (inbox && view.grouping === 'status') {
		return inboxGroupNodes(visible, inbox, view, options);
	}
	// The Inbox has no shelves: a settled chat in it is asking something.
	const active = inbox ? visible : visible.filter(session => sessionHomeShelf(session) === 'active');
	const sort = (list: readonly IAgentSessionMeta[]) => sortSessionsForHome(list, view.chatOrder, options.manualOrder);
	const chatGroups = options.chatGroups ?? [];
	const groupOfChat = new Map<string, string>();
	for (const group of chatGroups) {
		for (const id of group.chats) {
			groupOfChat.set(id, group.id);
		}
	}
	// The groups the user made are one more way to group: the first level, the second ("then by"), or not shown.
	const byGroup = view.grouping === 'group';
	const subGrouping = effectiveSubGrouping(view);
	const sub: IAgentHomeSubLevel | undefined = subGrouping === 'none' ? undefined : { grouping: subGrouping, now, chatGroups, groupOfChat };
	const unsplit: IAgentHomeTreeOptions = options;
	const split: IAgentHomeTreeOptions & AgentHomePaging = { ...options, sub };
	options = split;
	// Grouped by the user's groups, a chat stays in its group pinned or busy: it was put there by hand.
	const pinned = byGroup || inbox ? [] : sort(active.filter(session => session.pinned));
	// Busy chats fold into Working and come back to the inbox when they finish, fail or need the user.
	const busy = options.workingShelf && !byGroup
		? active.filter(session => sessionInWorkingShelf(session, options.live?.get(session.id)))
		: [];
	// By status, a ticket moves as one: every chat on it lists where the ticket stands (see ticketStatusHomes).
	const ticketHomes = view.grouping === 'status' ? ticketStatusHomes(chatGroups, visible, new Set(options.workingShelf ? busy : active.filter(session => !session.pinned && sessionPrimaryStatus(session) === 'working'))) : new Map<IAgentSessionMeta, 'working' | 'done'>();
	// With the Working shelf, the chats joining Working list on it; the rest join their status header.
	const working = sortWorkingSessions([...busy, ...(options.workingShelf ? [...ticketHomes].filter(([, home]) => home === 'working').map(([session]) => session) : [])]);
	const folded = new Set(working);
	// Group, then Status: each group keeps its settled and snoozed chats, under those headers.
	const shelvesInGroups = byGroup && subGrouping === 'status';
	const unpinned = shelvesInGroups ? visible : byGroup || inbox ? active : active.filter(session => !session.pinned && !folded.has(session));
	const filtered = anyHomeFilterActive(view);

	const body: IAgentHomeNode[] = [];
	const flat = isFlatGrouping(view.grouping);
	if (pinned.length) {
		// Split by status, every chat here would sit under one "Pinned" header again.
		body.push(bucketNode('pinned', localize('voltAgent.home.pinned', "Pinned"), pinned, subGrouping === 'status' ? unsplit : options, { add: flat }));
	}
	if (byGroup) {
		// An empty group keeps its header: chats are dragged onto it. The chats in none list after them in a
		// No Group pane drawn without its header (AgentHomeSectionPane); dropped on its rows, a chat leaves its group.
		// Folders inside folders: a top-level folder is a pane; its folders list first inside it, as the
		// Explorer lists a folder's folders before its files, each holding its own chats and folders.
		const membersOf = (groupId: string) => sort(unpinned.filter(session => groupOfChat.get(session.id) === groupId));
		const countOf = (groupId: string): number => membersOf(groupId).length + childChatGroups(chatGroups, groupId).reduce((sum, child) => sum + countOf(child.id), 0);
		// Rows draw a header's chats one step in from it: a header nested in a folder is one step further
		// in than the folder, and its chats follow it.
		const shifted = (nodes: readonly IAgentHomeNode[], shift: number): IAgentHomeNode[] => nodes.map(node => {
			const element = node.element;
			if (element.type === 'subgroup') {
				return { ...node, element: { ...element, shift: shift + 1 }, children: shifted(node.children ?? [], shift + 1) };
			}
			return element.type === 'session' || element.type === 'more' ? { ...node, element: { ...element, shift } } : node;
		});
		const folderNodes = (parentId: string, shift: number): IAgentHomeNode[] => childChatGroups(chatGroups, parentId).map(child => {
			const key = `bucket:${chatGroupBucketId(child.id)}`;
			return {
				element: { type: 'subgroup' as const, key, label: child.name, count: countOf(child.id), nested: false, id: child.id, by: 'group' as const, shift },
				collapsed: false,
				children: [...folderNodes(child.id, shift + 1), ...shifted(pagedSessionNodes(key, membersOf(child.id), false, options), shift)],
			};
		});
		for (const group of childChatGroups(chatGroups, undefined)) {
			const node = bucketNode(chatGroupBucketId(group.id), group.name, membersOf(group.id), options, { count: countOf(group.id) });
			const folders = folderNodes(group.id, 0);
			body.push(folders.length ? { ...node, children: [...folders, ...(node.children ?? [])] } : node);
		}
		const rest = sort(unpinned.filter(session => !groupOfChat.has(session.id)));
		body.push(bucketNode(AGENT_HOME_NO_GROUP_ID, localize('voltAgent.home.noGroup', "No Group"), rest, options, { add: true, count: rest.length }));
	}
	const shelved = (shelf: Exclude<AgentHomeSessionShelf, 'active'>) => inbox ? [] : sort(visible.filter(session => sessionHomeShelf(session) === shelf && !ticketHomes.has(session)));
	// Status grouping lists Settled and Snooze as status headers after Done; elsewhere they fold at the bottom.
	const shelvesAsBuckets = view.grouping === 'status';
	if (byGroup) {
		// Its groups are listed above.
	} else if (flat) {
		// The chats that list where their ticket stands, from the shelves too (those on the Working shelf are listed there).
		const atTicket = [...ticketHomes.keys()].filter(session => !folded.has(session) && !unpinned.includes(session));
		const buckets = flatBucketNodes(view.grouping, sort([...unpinned, ...atTicket]), now, options, ticketHomes);
		// Status order: Draft, Pinned, Needs Attention, Working, Done, then Settled and Snooze. Unsent drafts lead,
		// above Pinned: they are what the user is in the middle of writing.
		const bucketWithId = (id: string) => shelvesAsBuckets ? buckets.filter(node => node.element.type === 'bucket' && node.element.id === id) : [];
		const drafts = bucketWithId('draft');
		const done = bucketWithId('done');
		body.unshift(...drafts);
		body.push(...buckets.filter(node => !done.includes(node) && !drafts.includes(node)));
		if (shelvesAsBuckets) {
			if (working.length) {
				// Working keeps the order work was sent in; its rows do not drag into another order.
				body.push(bucketNode('working', statusBucketLabel('working'), working, { limits: options.limits, keep: options.keep }, { add: true, collapsed: true, count: working.length }));
			}
			body.push(...done);
			for (const shelf of AGENT_HOME_SHELVES) {
				const members = shelved(shelf);
				if (members.length) {
					body.push(bucketNode(shelf, agentHomeGroupLabel(shelf), members, options, { add: true }));
				}
			}
		}
		if (!body.length) {
			// Every chat busy: an Agents header, without "No agents yet" over the Working shelf.
			body.push({
				element: { type: 'section', key: 'agents' },
				collapsed: false,
				children: working.length ? [] : [{ element: { type: 'empty', key: 'agents', filtered } }],
			});
		}
	} else {
		const key: AgentHomeSectionKey = view.grouping === 'repository' ? 'repositories' : 'workspaces';
		const projects = projectNodes(unique, unpinned, view, workspaceFileIds, options);
		body.push({
			element: { type: 'section', key },
			collapsed: false,
			children: projects.length ? projects : [{ element: { type: 'empty', key, filtered } }],
		});
	}

	/* Top nav (New Chat … Customize) lives outside the tree so it can pin while this body scrolls. */
	const tree: IAgentHomeNode[] = [...body];

	if (!shelvesAsBuckets && !shelvesInGroups) {
		if (working.length) {
			tree.push({
				element: { type: 'group', id: 'working', count: working.length },
				collapsed: true,
				children: working.map(session => ({ element: { type: 'session' as const, session, folderKey: 'group:working', nested: false } })),
			});
		}
		for (const shelf of AGENT_HOME_SHELVES) {
			const members = shelved(shelf);
			if (members.length) {
				options.groupMembers?.set(`group:${shelf}`, members.map(session => session.id));
				tree.push({
					element: { type: 'group', id: shelf },
					// Snoozed tabs come back on their own, so the countdown stays in view.
					collapsed: shelf !== 'snooze',
					children: members.map(session => ({ element: { type: 'session' as const, session, folderKey: `group:${shelf}`, nested: false } })),
				});
			}
		}
	}

	// Grouped by Group, a ticket's chats are its own group already; any other way, they still list under their ticket.
	return byGroup ? tree : nestTicketChats(tree, chatGroups);
}

/** The Inbox by status: Needs You with the longest wait first, then Done with the newest first, unless the view picks another order. */
function inboxGroupNodes(visible: readonly IAgentSessionMeta[], inbox: ReadonlyMap<string, IAgentInboxEntry>, view: IAgentHomeViewState, options: IAgentHomeTreeOptions): IAgentHomeNode[] {
	const labels: Record<AgentInboxGroup, string> = {
		needsYou: localize('voltAgent.home.inbox.needsYou', "Needs You"),
		done: statusBucketLabel('done'),
	};
	const stamp = (session: IAgentSessionMeta) => inbox.get(session.id)?.stamp ?? sessionStamp(session);
	return AGENT_INBOX_GROUPS.flatMap(group => {
		const members = visible.filter(session => inbox.get(session.id)?.group === group);
		if (!members.length) {
			return [];
		}
		const sorted = view.chatOrder === 'updated'
			? members.sort((a, b) => (group === 'needsYou' ? stamp(a) - stamp(b) : stamp(b) - stamp(a)) || a.id.localeCompare(b.id))
			: sortSessionsForHome(members, view.chatOrder, options.manualOrder);
		return [bucketNode(`inbox:${group}`, labels[group], sorted, { limits: options.limits, keep: options.keep }, {})];
	});
}

/**
 * Grouped by status, a ticket stands in one place with all its chats: Working while any of them
 * works, Done once none works and one is done, Settled when every one is settled. Returns the chats
 * that list away from their own status for that (a done, settled or draft chat into Working, a settled or
 * draft one into Done). Pinned and snoozed chats and chats that need the user stay where they are.
 */
function ticketStatusHomes(chatGroups: readonly IAgentHomeChatGroup[], visible: readonly IAgentSessionMeta[], busy: ReadonlySet<IAgentSessionMeta>): Map<IAgentSessionMeta, 'working' | 'done'> {
	const homes = new Map<IAgentSessionMeta, 'working' | 'done'>();
	const byId = new Map(visible.map(session => [session.id, session]));
	for (const ticket of chatGroups.filter(isTicketChatGroup)) {
		const chats = ticket.chats.flatMap(id => byId.get(id) ?? []).filter(session => !session.pinned && !session.snoozed);
		const settled = chats.filter(session => session.settled);
		const done = chats.filter(session => !session.settled && !busy.has(session) && sessionPrimaryStatus(session) === 'done');
		// A chat just spun off the ticket (a draft) lists inside it, wherever the ticket is.
		const drafts = chats.filter(session => !session.settled && !busy.has(session) && sessionPrimaryStatus(session) === 'draft');
		if (chats.some(session => busy.has(session))) {
			for (const session of [...done, ...settled, ...drafts]) {
				homes.set(session, 'working');
			}
		} else if (done.length) {
			for (const session of [...settled, ...drafts]) {
				homes.set(session, 'done');
			}
		}
	}
	return homes;
}

/** A ticket's group of chats (made by the ticket links): `ticket:<key>`. */
function isTicketChatGroup(group: IAgentHomeChatGroup): boolean {
	return group.id.startsWith('ticket:');
}

/**
 * The chats on a ticket list under that ticket wherever they fall (Done > #23 Add GET… > its chats),
 * as a folder of the list's tree, at the place of the first of them. Other rows stay as they are.
 */
function nestTicketChats(nodes: readonly IAgentHomeNode[], chatGroups: readonly IAgentHomeChatGroup[]): IAgentHomeNode[] {
	const tickets = chatGroups.filter(isTicketChatGroup);
	if (!tickets.length) {
		return [...nodes];
	}
	const ticketOf = new Map<string, IAgentHomeChatGroup>();
	for (const ticket of tickets) {
		for (const id of ticket.chats) {
			ticketOf.set(id, ticket);
		}
	}
	const keyOf = (element: AgentHomeElement): string | undefined => {
		switch (element.type) {
			case 'bucket': return `bucket:${element.id}`;
			case 'group': return `group:${element.id}`;
			case 'folder': return `folder:${element.project.key}`;
			case 'subgroup': return element.by === 'group' && element.id.startsWith('ticket:') ? undefined : element.key;
			default: return undefined;
		}
	};
	const nest = (children: readonly IAgentHomeNode[], parentKey: string): IAgentHomeNode[] => {
		const out: IAgentHomeNode[] = [];
		const folders = new Map<string, { node: IAgentHomeNode; members: IAgentHomeNode[] }>();
		for (const child of children) {
			const element = child.element;
			const ticket = element.type === 'session' && !element.runMember ? ticketOf.get(element.session.id) : undefined;
			if (!ticket) {
				const key = keyOf(element);
				out.push(key && child.children?.length ? { ...child, children: nest(child.children, key) } : child);
				continue;
			}
			let folder = folders.get(ticket.id);
			if (!folder) {
				const node: IAgentHomeNode = { element: element, collapsed: false, children: [] };
				folder = { node, members: [] };
				folders.set(ticket.id, folder);
				out.push(node);
			}
			folder.members.push(child);
		}
		return out.map(node => {
			const entry = [...folders.entries()].find(([, folder]) => folder.node === node);
			if (!entry) {
				return node;
			}
			const [id, folder] = entry;
			const ticket = tickets.find(candidate => candidate.id === id)!;
			const first = folder.members[0].element;
			const sessions = folder.members.flatMap(member => member.element.type === 'session' ? [member.element.session] : []);
			// The ticket's row lines up with its group's chats; its own chats a step in from it.
			const members = folder.members.map((member, index) => member.element.type === 'session' ? { ...member, element: { ...member.element, tail: index === folder.members.length - 1, shift: (member.element.shift ?? 0) + 1 } } : member);
			// The ticket's detail leads its chats: "Issue #23", opening the ticket in place (as in a ticket's own group).
			const ref = /^(#\d+|[A-Za-z][\w]*-\d+)\b/.exec(ticket.name)?.[1];
			const firstMember = members.find(member => member.element.type === 'session');
			const detail: IAgentHomeNode[] = firstMember?.element.type === 'session' ? [{
				element: {
					type: 'ticket' as const,
					groupId: id,
					sessionId: firstMember.element.session.id,
					label: ref ? localize('voltAgent.home.ticketDetails', "Ticket details") : ticket.name,
					shift: firstMember.element.shift,
				},
			}] : [];
			return {
				element: { type: 'subgroup' as const, key: `${parentKey}/${id}`, label: ticket.name, count: members.length, nested: first.type === 'session' && first.nested, id, by: 'group' as const, ticket: { project: sessions.find(session => session.workspaceLabel)?.workspaceLabel, updatedAt: Math.max(0, ...sessions.map(session => session.updatedAt)) } },
				collapsed: false,
				children: [...detail, ...members],
			};
		});
	};
	return nodes.map(node => {
		const key = keyOf(node.element);
		return key && node.children?.length ? { ...node, children: nest(node.children, key) } : node;
	});
}

interface IBucketNodeOptions {
	readonly collapsed?: boolean;
	readonly add?: boolean;
	readonly defaultLimit?: number;
	readonly count?: number;
}

/** How a group pages its rows, the row that shows regardless, and where it notes its whole list for dragging (see {@link IAgentHomeTreeOptions}). */
type AgentHomePaging = Pick<IAgentHomeTreeOptions, 'limits' | 'keep' | 'groupMembers'> & { readonly sub?: IAgentHomeSubLevel };

/** The "then by" level: what splits the chats inside each group, and what that needs to know. */
interface IAgentHomeSubLevel {
	readonly grouping: Exclude<AgentHomeSubGrouping, 'none'>;
	readonly now: number;
	readonly chatGroups: readonly IAgentHomeChatGroup[];
	readonly groupOfChat: ReadonlyMap<string, string>;
}

/** The bucket id of the chats in no group the user made, as a first level (`bucket:noGroup`) and a second. */
export const AGENT_HOME_NO_GROUP_ID = 'noGroup';

/** Where the "then by" level puts a chat: the id of its header inside a group. */
export function subGroupIdOf(session: IAgentSessionMeta, grouping: Exclude<AgentHomeSubGrouping, 'none'>, groupOfChat: ReadonlyMap<string, string>, now = Date.now()): string {
	switch (grouping) {
		case 'group': return groupOfChat.get(session.id) ?? AGENT_HOME_NO_GROUP_ID;
		// Settled and snoozed chats are statuses of their own, after Done. Pinned leads: as a second
		// level there is no Pinned group above the list.
		case 'status': {
			const shelf = sessionHomeShelf(session);
			return shelf !== 'active' ? shelf : session.pinned ? 'pinned' : sessionPrimaryStatus(session);
		}
		case 'updated': return updatedBucketId(sessionStamp(session), now);
		case 'environment': return sessionEnvironmentTag(session);
	}
}

/**
 * `sessions` split by the "then by" level, in that level's fixed order, input order kept inside each.
 * Undefined when the split says nothing: by user group, with no chat here in one.
 */
function subGroups(sessions: readonly IAgentSessionMeta[], sub: IAgentHomeSubLevel): { readonly id: string; readonly label: string; readonly members: IAgentSessionMeta[] }[] | undefined {
	const idOf = (session: IAgentSessionMeta) => subGroupIdOf(session, sub.grouping, sub.groupOfChat, sub.now);
	let order: { readonly id: string; readonly label: string }[];
	switch (sub.grouping) {
		case 'group':
			// Chats in no group need no "No Group" header of their own: it shows only beside a real group, to set them apart.
			if (!sessions.some(session => sub.groupOfChat.has(session.id))) {
				return undefined;
			}
			order = [...sub.chatGroups.map(group => ({ id: group.id, label: group.name })), { id: AGENT_HOME_NO_GROUP_ID, label: localize('voltAgent.home.noGroup', "No Group") }];
			break;
		case 'status':
			order = [
				{ id: 'pinned', label: localize('voltAgent.home.pinned', "Pinned") },
				...STATUS_BUCKET_ORDER.map(id => ({ id, label: statusBucketLabel(id) })),
				...AGENT_HOME_SHELVES.map(id => ({ id, label: agentHomeGroupLabel(id) })),
			];
			break;
		case 'updated':
			order = UPDATED_BUCKET_ORDER.map(id => ({ id, label: updatedBucketLabel(id) }));
			break;
		case 'environment':
			order = (['cloud', 'local'] as const).map(id => ({ id, label: environmentLabel(id) }));
			break;
	}
	const members = new Map<string, IAgentSessionMeta[]>();
	for (const session of sessions) {
		const id = idOf(session);
		const list = members.get(id) ?? [];
		list.push(session);
		members.set(id, list);
	}
	return order.filter(entry => members.has(entry.id)).map(entry => ({ ...entry, members: members.get(entry.id)! }));
}

function bucketNode(
	id: string,
	label: string,
	sessions: readonly IAgentSessionMeta[],
	paging: AgentHomePaging,
	options: IBucketNodeOptions = {},
): IAgentHomeNode {
	const groupKey = `bucket:${id}`;
	return {
		element: { type: 'bucket', id, label, add: options.add, ...(options.count !== undefined ? { count: options.count } : {}) },
		collapsed: options.collapsed ?? false,
		children: pagedSessionNodes(groupKey, sessions, false, paging, options.defaultLimit),
	};
}

/** Updated buckets past Last 7 Days start folded; Today / Yesterday / Last 7 Days stay open. */
function updatedBucketCollapsed(id: AgentHomeUpdatedBucket): boolean {
	switch (id) {
		case 'today':
		case 'yesterday':
		case 'week':
			return false;
		case 'month':
		case 'older':
			return true;
		default: {
			const unexpected: never = id;
			return unexpected;
		}
	}
}

function flatBucketNodes(
	grouping: AgentHomeGrouping,
	sessions: readonly IAgentSessionMeta[],
	now: number,
	paging: AgentHomePaging,
	homes?: ReadonlyMap<IAgentSessionMeta, AgentHomeSessionStatus>,
): IAgentHomeNode[] {
	switch (grouping) {
		case 'updated':
			return orderedBuckets<AgentHomeUpdatedBucket>(UPDATED_BUCKET_ORDER, sessions, session => updatedBucketId(sessionStamp(session), now))
				.map(([id, members]) => bucketNode(id, updatedBucketLabel(id), members, paging, {
					collapsed: updatedBucketCollapsed(id),
					add: true,
					defaultLimit: id === 'week' ? AGENT_HOME_WEEK_LIMIT : undefined,
				}));
		case 'status':
			return orderedBuckets<AgentHomeSessionStatus>(STATUS_BUCKET_ORDER, sessions, session => homes?.get(session) ?? sessionPrimaryStatus(session))
				.map(([id, members]) => bucketNode(id, statusBucketLabel(id), members, paging, { add: true }));
		case 'environment':
			return orderedBuckets<AgentHomeEnvironmentFilter>(['cloud', 'local'], sessions, sessionEnvironmentTag)
				.map(([id, members]) => bucketNode(id, environmentLabel(id), members, paging, { add: true }));
		case 'group':
		case 'repository':
		case 'workspace':
			return [];
		default: {
			const unexpected: never = grouping;
			return unexpected;
		}
	}
}

/** Non-empty buckets in their fixed order; input order is kept inside each. */
function orderedBuckets<T extends string>(order: readonly T[], sessions: readonly IAgentSessionMeta[], bucketOf: (session: IAgentSessionMeta) => T): [T, IAgentSessionMeta[]][] {
	const buckets = new Map<T, IAgentSessionMeta[]>();
	for (const session of sessions) {
		const id = bucketOf(session);
		const members = buckets.get(id) ?? [];
		members.push(session);
		buckets.set(id, members);
	}
	return order.filter(id => buckets.has(id)).map(id => [id, buckets.get(id)!]);
}

/** A group's rows: its chats, paged, or with a "then by" level the headers of that level with the chats under each. */
function pagedSessionNodes(
	groupKey: string,
	sessions: readonly IAgentSessionMeta[],
	nested: boolean,
	paging: AgentHomePaging,
	defaultLimit: number = AGENT_HOME_GROUP_LIMIT,
): IAgentHomeNode[] {
	const split = paging.sub ? subGroups(sessions, paging.sub) : undefined;
	if (!split) {
		return pagedRows(groupKey, sessions, nested, paging, defaultLimit);
	}
	return split.flatMap(group => {
		const key = `${groupKey}/${group.id}`;
		// Chats in none of the user's groups get no header: they list plainly after the groups.
		if (paging.sub?.grouping === 'group' && group.id === AGENT_HOME_NO_GROUP_ID) {
			return pagedRows(key, group.members, nested, paging, defaultLimit, true);
		}
		return {
			element: { type: 'subgroup' as const, key, label: group.label, count: group.members.length, nested, id: group.id, by: paging.sub!.grouping },
			// Settled chats are out of the way, as in their own group at the bottom of the list.
			collapsed: paging.sub?.grouping === 'status' && group.id === 'settled',
			children: pagedRows(key, group.members, nested, paging, defaultLimit),
		};
	});
}

function pagedRows(
	groupKey: string,
	sessions: readonly IAgentSessionMeta[],
	nested: boolean,
	paging: AgentHomePaging,
	defaultLimit: number = AGENT_HOME_GROUP_LIMIT,
	loose = false,
): IAgentHomeNode[] {
	paging.groupMembers?.set(groupKey, sessions.map(session => session.id));
	const max = paging.limits?.get(groupKey) ?? defaultLimit;
	const shown = sessions.slice(0, max);
	// The chat on screen keeps its row past Show more: it goes last, above the Show more row.
	const kept = paging.keep !== undefined && sessions.length > max ? sessions.slice(max).find(session => session.id === paging.keep) : undefined;
	if (kept) {
		shown.push(kept);
	}
	const more = sessions.length > shown.length;
	const nodes: IAgentHomeNode[] = shown.map((session, index) => ({ element: { type: 'session' as const, session, folderKey: groupKey, nested, ...(!more && index === shown.length - 1 ? { tail: true } : {}), ...(loose ? { loose: true } : {}) } }));
	if (more) {
		nodes.push({ element: { type: 'more', groupKey, hidden: sessions.length - shown.length, nested, tail: true, ...(loose ? { loose: true } : {}) } });
	}
	return nodes;
}

interface IProjectDraft {
	readonly key: string;
	readonly label: string;
	readonly multi: boolean;
	folder?: IAgentHomeFolder;
	current: boolean;
	/** Position of the project's first registered folder, for Manual order. */
	rank: number;
	readonly sessions: IAgentSessionMeta[];
}

interface IProjectIdentity {
	readonly key: string;
	readonly label: string;
	readonly multi: boolean;
	readonly folder?: IAgentHomeFolder;
}

/**
 * Repository and Workspace rows. A multi-folder agent tab gets one row for
 * its whole set of folders. Repository grouping also merges clones and
 * worktrees of one repository, using the folders' git remotes.
 */
function projectNodes(
	folders: readonly IAgentHomeFolder[],
	sessions: readonly IAgentSessionMeta[],
	view: IAgentHomeViewState,
	workspaceFileIds: ReadonlySet<string>,
	options: IAgentHomeTreeOptions,
): IAgentHomeNode[] {
	const kind = view.grouping === 'repository' ? 'repository' : 'workspace';
	const repos = options.repos ?? new Map<string, IAgentRepoInfo>();
	const selfOwner = dominantRepoOwner(repos.values());
	const identify = (paths: readonly string[], fallback: IAgentHomeFolder | undefined): IProjectIdentity | undefined => {
		if (!paths.length) {
			return fallback ? { key: homeFolderKey(fallback), label: fallback.name, multi: false, folder: fallback } : undefined;
		}
		const parts = paths.map(path => {
			const folder = knownFolder(folders, path) ?? syntheticFolder(path);
			const repo = kind === 'repository' ? repos.get(path) : undefined;
			return {
				key: repo ? `repo:${repo.id}` : homeFolderKey(folder),
				label: repo ? repoDisplayName(repo, selfOwner) : folder.name,
				folder,
			};
		});
		const distinct = [...new Map(parts.map(part => [part.key, part])).values()];
		if (distinct.length === 1) {
			return { key: distinct[0].key, label: distinct[0].label, multi: false, folder: distinct[0].folder };
		}
		return {
			key: `multi:${distinct.map(part => part.key).sort().join('|')}`,
			label: distinct.map(part => part.label).join(', '),
			multi: true,
		};
	};

	const drafts = new Map<string, IProjectDraft>();
	const draftFor = (identity: IProjectIdentity): IProjectDraft => {
		let draft = drafts.get(identity.key);
		if (!draft) {
			draft = { ...identity, current: false, rank: Number.MAX_SAFE_INTEGER, sessions: [] };
			drafts.set(identity.key, draft);
		}
		return draft;
	};

	for (const session of sessions) {
		const workspaceFile = workspaceFileIds.has(session.workspaceId)
			? folders.find(folder => folder.workspace && folder.workspaceId === session.workspaceId)
			: undefined;
		// Chats without a project share one group; each has a scratch folder no one picks as a project.
		if (isScratchSession(session)) {
			draftFor({ key: 'scratch', label: scratchProjectLabel(), multi: false }).sessions.push(session);
			continue;
		}
		const identity = workspaceFile && kind === 'workspace'
			? { key: homeFolderKey(workspaceFile), label: workspaceFile.name, multi: true, folder: workspaceFile }
			: identify(sessionFolders(session), folders.find(folder => !folder.workspace && folder.name === session.workspaceLabel)) ?? {
				key: `label:${session.workspaceLabel}`,
				label: session.workspaceLabel || localize('voltAgent.home.noFolder', "No Folder"),
				multi: false,
			};
		draftFor(identity).sessions.push(session);
	}

	// Registered folders give Manual order, and the open project always has a row.
	folders.forEach((folder, index) => {
		if (!view.source.has(folderSourceTag(folder))) {
			return;
		}
		const identity = folder.workspace
			? { key: homeFolderKey(folder), label: folder.name, multi: true, folder }
			: identify([folderPath(folder.uri)], folder);
		if (!identity) {
			return;
		}
		const existing = drafts.get(identity.key);
		if (!existing && !folder.current) {
			return;
		}
		const draft = existing ?? draftFor(identity);
		draft.rank = Math.min(draft.rank, index);
		draft.current = draft.current || folder.current;
		// New chats land in the open folder, else a registered one rather than a clone only a session named.
		if (!draft.multi && (folder.current || !draft.folder || !folders.includes(draft.folder))) {
			draft.folder = folder;
		}
	});

	const ordered = [...drafts.values()].map(draft => ({ draft, latest: draft.sessions.reduce((max, session) => Math.max(max, sessionStamp(session)), 0) }));
	switch (view.groupOrder) {
		case 'updated':
			ordered.sort((a, b) => b.latest - a.latest || a.draft.rank - b.draft.rank);
			break;
		case 'manual':
			ordered.sort((a, b) => a.draft.rank - b.draft.rank || b.latest - a.latest);
			break;
		default: {
			const unexpected: never = view.groupOrder;
			return unexpected;
		}
	}

	return ordered.map(({ draft }) => {
		const project: IAgentHomeProject = {
			key: draft.key,
			label: draft.label,
			kind,
			multi: draft.multi,
			folder: draft.folder,
			current: draft.current,
		};
		const children = pagedSessionNodes(`folder:${draft.key}`, sortSessionsForHome(draft.sessions, view.chatOrder, options.manualOrder), true, options);
		return {
			element: { type: 'folder' as const, project },
			collapsed: !project.current,
			children: children.length ? children : undefined,
		};
	});
}

function knownFolder(folders: readonly IAgentHomeFolder[], path: string): IAgentHomeFolder | undefined {
	return folders.find(folder => !folder.workspace && (folderPath(folder.uri) === path || folder.uri.toString() === path));
}

/** A session can name a folder the sidebar does not list (not registered, dropped from recents). */
function syntheticFolder(path: string): IAgentHomeFolder {
	const uri = uriFromStoredRoot(path);
	return { uri, name: basename(uri) || path, current: false, workspace: false };
}

function sessionMatchesFolder(session: IAgentSessionMeta, folderUri: string, folderPathValue: string, name: string): boolean {
	if (session.workspaceFolder && (session.workspaceFolder === folderPathValue || session.workspaceFolder === folderUri)) {
		return true;
	}
	return !session.workspaceFolder && session.workspaceLabel === name;
}

/** What the session row shows after its title, per the Show menu. */
export interface IAgentHomeSessionContext {
	/** Project the session belongs to: repository or folder name. */
	readonly workspace?: string;
	readonly branch?: string;
}

export function sessionMetaParts(session: IAgentSessionMeta, context: IAgentHomeSessionContext, view: IAgentHomeViewState, now: number): string[] {
	const parts: string[] = [];
	if (view.show.has('workspace') && context.workspace) {
		parts.push(context.workspace);
	}
	if (view.show.has('branch') && context.branch) {
		parts.push(context.branch);
	}
	const environment = sessionEnvironmentTag(session);
	if (view.show.has('machine')) {
		parts.push(environmentLabel(environment));
	}
	// Local is the default; only an agent running elsewhere is called out.
	if (view.show.has('environment') && environment !== 'local' && !view.show.has('machine')) {
		parts.push(environmentLabel(environment));
	}
	// PR metadata is not recorded yet, so there is never a PR to show.
	// A snoozed tab counts down to its return instead of up from its last change.
	if (session.snoozed) {
		if (session.snoozedUntil !== undefined) {
			parts.push(compactCountdown(session.snoozedUntil - now));
		}
		return parts;
	}
	// Nothing sent yet: the age slot says Draft, unless the badge already does. The first message drops it for the usual age.
	if (session.turnCount === 0) {
		if (!sessionShowsStatusBadge(session, view)) {
			parts.push(localize('voltAgent.home.draft', "Draft"));
		}
	} else if (view.show.has('updated')) {
		parts.push(compactSessionAge(sessionStamp(session), now));
	}
	return parts;
}

/** Agent tabs take more than one line while the Show menu puts anything under the title (summary, branch, PR, model). */
export function isTwoLineView(view: IAgentHomeViewState): boolean {
	return view.show.has('details') && (view.show.has('branch') || view.show.has('pr') || view.show.has('model') || view.show.has('summary'));
}

export interface IAgentHomeSecondLine {
	/** The chat's branch: its worktree's, else the checkout's. */
	readonly branch?: string;
	/** Where it lives when there is no branch to show (a folder outside git). */
	readonly place?: string;
	readonly model?: string;
}

/**
 * The second line of an agent tab: the branch on the left (the PR badge follows it), the model it
 * last ran on at the right. A chat with no branch names its project instead, so the line still
 * says where the chat works.
 */
export function sessionSecondLine(session: IAgentSessionMeta, context: IAgentHomeSessionContext, view: IAgentHomeViewState, modelLabel?: string): IAgentHomeSecondLine {
	const branch = view.show.has('branch') ? (session.worktreeBranch || context.branch) : undefined;
	const model = view.show.has('model') ? (modelLabel || session.model) : undefined;
	return {
		...(branch ? { branch } : {}),
		...(!branch && context.workspace ? { place: context.workspace } : {}),
		...(model ? { model } : {}),
	};
}

/**
 * How a chat's summary reads:
 * - `ask`: the prompt just sent, until the agent says anything.
 * - `live`: what the agent says it is doing now.
 * - `input`: it waits on the user (an approval, a question).
 * - `done`: how its last reply starts, not looked at yet. `seen` once it was.
 * - `failed`: why the run failed.
 * - `paused`: stopped or interrupted; what it last said.
 */
export type AgentHomeSummaryTone = 'ask' | 'live' | 'input' | 'done' | 'seen' | 'failed' | 'paused';

export interface IAgentHomeSummary {
	readonly text: string;
	readonly tone: AgentHomeSummaryTone;
}

/**
 * The lines under an agent tab's title: one summary that follows the chat. Sending a prompt shows the
 * prompt; the agent's own words replace it while it works; its final message replaces those when it
 * ends. A chat with nothing sent has none.
 */
export function sessionSummary(session: IAgentSessionMeta, live?: AgentHomeWorkState, seen = false): IAgentHomeSummary | undefined {
	if (session.turnCount === 0) {
		return undefined;
	}
	const said = session.summary?.trim();
	switch (session.attention) {
		case 'approval':
			return { tone: 'input', text: said ? localize('voltAgent.home.summary.approvalAfter', "Needs your approval \u00b7 {0}", said) : localize('voltAgent.home.summary.approval', "Needs your approval to continue") };
		case 'question':
			return { tone: 'input', text: said ? localize('voltAgent.home.summary.questionAfter', "Has a question for you \u00b7 {0}", said) : localize('voltAgent.home.summary.question', "Has a question for you") };
		case undefined: break;
		default: {
			const unexpected: never = session.attention;
			return unexpected;
		}
	}
	const work = sessionWorkState(session, live);
	if (work === 'delegating') {
		return { tone: 'live', text: said ? localize('voltAgent.home.summary.delegatingAfter', "Waiting on its subagents \u00b7 {0}", said) : localize('voltAgent.home.summary.delegating', "Waiting on its subagents") };
	}
	if (work === 'working') {
		// History still holds the last reply while a new turn starts: only a running record speaks for this turn.
		if (said && session.status === 'running') {
			return { tone: 'live', text: said };
		}
		return session.lastPrompt ? { tone: 'ask', text: session.lastPrompt } : said ? { tone: 'live', text: said } : undefined;
	}
	switch (session.status) {
		case 'error':
			return { tone: 'failed', text: said || localize('voltAgent.home.summary.failed', "The run failed before it replied") };
		case 'interrupted':
		case 'cancelled': {
			const text = said || session.lastPrompt;
			return text ? { tone: 'paused', text } : undefined;
		}
		case 'running':
		case 'done':
		case 'idle':
			return said ? { tone: seen ? 'seen' : 'done', text: said } : undefined;
		default: {
			const unexpected: never = session.status;
			return unexpected;
		}
	}
}

export function agentHomeGroupLabel(id: AgentHomeGroupId): string {
	switch (id) {
		case 'working':
			return localize('voltAgent.home.working', "Working");
		case 'settled':
			return localize('voltAgent.home.settled', "Settled");
		case 'snooze':
			return localize('voltAgent.home.snoozed', "Snoozed");
		default: {
			const unexpected: never = id;
			return unexpected;
		}
	}
}

/**
 * What the row's + control starts: a folder/project for repository/workspace
 * rows, or an empty (no-project) chat for flat group headers.
 */
export function agentHomeAddStart(element: AgentHomeElement):
	| { readonly kind: 'folder'; readonly root: URI; readonly name: string }
	| { readonly kind: 'none' }
	| undefined {
	switch (element.type) {
		case 'folder': {
			const folder = element.project.folder;
			if (!folder || folder.workspace) {
				return undefined;
			}
			return { kind: 'folder', root: folder.uri, name: folder.name };
		}
		case 'bucket':
			return element.add ? { kind: 'none' } : undefined;
		case 'newChat':
		case 'action':
		case 'section':
		case 'group':
		case 'session':
		case 'runGroup':
		case 'subgroup':
		case 'more':
		case 'empty':
		case 'cloudHeader':
		case 'cloud':
		case 'ticket':
		case 'sessionItem':
			return undefined;
		default: {
			const unexpected: never = element;
			return unexpected;
		}
	}
}

export type AgentHomeStatusBadgeKind = 'input' | 'working' | 'woke' | 'done' | 'draft' | 'limited' | 'failed' | 'interrupted' | 'stopped' | 'imported';

export interface IAgentHomeStatusBadge {
	readonly kind: AgentHomeStatusBadgeKind;
	readonly label: string;
}

/** Active tabs carry a status badge after their age; Settled and Snoozed tabs do not, until an imported one was opened once. */
export function sessionShowsStatusBadge(session: IAgentSessionMeta, view: IAgentHomeViewState): boolean {
	return view.show.has('status') && (sessionHomeShelf(session) === 'active' || !!session.importNew);
}

/**
 * The badge after an agent tab's age: "Input", "Working 2m", "Waiting", "Woke", "Done", "Draft", "Limit reached",
 * "Failed", "Interrupted", "Stopped". Idle tabs have none. `live` is the orchestrator's view (see {@link agentHomeLiveWork}).
 * Read from the persisted session meta (status, summary), so it survives a reload. `seen`: the reply was looked at,
 * so "Done" is no longer news and the tab reads like an idle one.
 */
export function sessionStatusBadge(session: IAgentSessionMeta, now: number, live?: AgentHomeWorkState, seen = false): IAgentHomeStatusBadge | undefined {
	switch (session.attention) {
		case 'approval':
		case 'question':
			return { kind: 'input', label: localize('voltAgent.home.badge.input', "Input") };
		case undefined: break;
		default: {
			const unexpected: never = session.attention;
			return unexpected;
		}
	}
	if (session.status !== 'running') {
		// History has not caught up with a turn that is starting, or the chat waits on its subagents.
		switch (sessionWorkState(session, live)) {
			case 'working': return { kind: 'working', label: localize('voltAgent.home.badge.working', "Working") };
			case 'delegating': return { kind: 'working', label: localize('voltAgent.home.badge.waiting', "Waiting") };
			case undefined: break;
		}
	}
	// Back from a timed snooze and not opened yet. A run that started since says Working instead.
	if (session.wokeAt !== undefined && session.status !== 'running') {
		return { kind: 'woke', label: localize('voltAgent.home.badge.woke', "Woke") };
	}
	// Imported and not opened yet: the app it came from, instead of a state it had there.
	if (session.importNew && session.importedFrom && session.status !== 'running') {
		return { kind: 'imported', label: agentSourceLabel(session.importedFrom.source) ?? localize('voltAgent.home.badge.imported', "Imported") };
	}
	switch (session.status) {
		case 'running':
			return {
				kind: 'working',
				label: session.lastPromptAt
					? localize('voltAgent.home.badge.workingFor', "Working {0}", compactDuration(now - session.lastPromptAt))
					: localize('voltAgent.home.badge.working', "Working"),
			};
		case 'error':
			// A failed run's summary is its error (assistantSummary), so a usage limit reads apart from other failures.
			return isUsageLimitText(session.summary)
				? limitReachedBadge()
				: { kind: 'failed', label: localize('voltAgent.home.badge.failed', "Failed") };
		case 'interrupted':
			return { kind: 'interrupted', label: localize('voltAgent.home.badge.interrupted', "Interrupted") };
		case 'done':
			// Some CLIs end the turn normally with the limit message as the whole reply.
			if (LIMIT_REPLY.test(session.summary ?? '')) {
				return limitReachedBadge();
			}
			return seen ? undefined : { kind: 'done', label: localize('voltAgent.home.badge.done', "Done") };
		case 'idle':
			return session.turnCount === 0 ? { kind: 'draft', label: localize('voltAgent.home.badge.draft', "Draft") } : undefined;
		case 'cancelled':
			// The transcript ends such a turn with "Stopped · Resume · Try again".
			return { kind: 'stopped', label: localize('voltAgent.home.badge.stopped', "Stopped") };
		default: {
			const unexpected: never = session.status;
			return unexpected;
		}
	}
}

/** A reply that is only a provider's limit notice ("You've hit your limit · resets 3pm"), not prose about limits. */
const LIMIT_REPLY = /^(?:you(?:'|\u2019)ve hit your|you have hit your|(?:claude ai )?usage limit reached)\b/i;

function limitReachedBadge(): IAgentHomeStatusBadge {
	return { kind: 'limited', label: localize('voltAgent.home.badge.limitReached', "Limit reached") };
}

export type AgentSnoozePresetId = 'hour' | 'threeHours' | 'evening' | 'tomorrow';

export interface IAgentSnoozePreset {
	readonly id: AgentSnoozePresetId;
	readonly label: string;
	/** When the tab comes back, ms since epoch. */
	readonly until: number;
}

/** Hour this evening starts; "This evening" is offered until an hour before it. */
const SNOOZE_EVENING_HOUR = 18;
const SNOOZE_MORNING_HOUR = 9;

/** The snooze menu's quick picks, in local time. */
export function agentSnoozePresets(now: number): IAgentSnoozePreset[] {
	const hour = 3_600_000;
	const presets: IAgentSnoozePreset[] = [
		{ id: 'hour', label: localize('voltAgent.snooze.hour', "In 1 hour"), until: now + hour },
		{ id: 'threeHours', label: localize('voltAgent.snooze.threeHours', "In 3 hours"), until: now + 3 * hour },
	];
	const evening = new Date(now);
	evening.setHours(SNOOZE_EVENING_HOUR, 0, 0, 0);
	if (evening.getTime() - now >= hour) {
		presets.push({ id: 'evening', label: localize('voltAgent.snooze.evening', "This evening"), until: evening.getTime() });
	}
	const tomorrow = new Date(now);
	tomorrow.setDate(tomorrow.getDate() + 1);
	tomorrow.setHours(SNOOZE_MORNING_HOUR, 0, 0, 0);
	presets.push({ id: 'tomorrow', label: localize('voltAgent.snooze.tomorrow', "Tomorrow"), until: tomorrow.getTime() });
	return presets;
}

export type AgentSnoozeUnit = 'minutes' | 'hours' | 'days' | 'weeks';

export const AGENT_SNOOZE_UNITS: readonly AgentSnoozeUnit[] = ['minutes', 'hours', 'days', 'weeks'];

const SNOOZE_UNIT: Record<AgentSnoozeUnit, 'minute' | 'hour' | 'day' | 'week'> = {
	minutes: 'minute',
	hours: 'hour',
	days: 'day',
	weeks: 'week',
};

/**
 * End of a "Snooze for N units" pick; undefined unless N is a whole number from 1 up. Days and weeks
 * are calendar days, so "1 day" at 9:00 comes back at 9:00 across a DST change.
 */
export function agentSnoozeAfter(now: number, amount: number, unit: AgentSnoozeUnit): number | undefined {
	return Number.isInteger(amount) && amount > 0 ? dayjs(now).add(amount, SNOOZE_UNIT[unit]).valueOf() : undefined;
}

/** End of a "Date and time" pick: `minutes` after midnight on `day`, local time. Undefined once that moment has passed. */
export function agentSnoozeAt(now: number, day: number, minutes: number): number | undefined {
	if (!Number.isFinite(day) || !Number.isInteger(minutes) || minutes < 0 || minutes >= MINUTES_PER_DAY) {
		return undefined;
	}
	const at = combineDayAndTime(day, minutes);
	return at > now ? at : undefined;
}
