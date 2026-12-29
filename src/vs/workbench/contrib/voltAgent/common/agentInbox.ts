/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentSessionMeta } from '../../../services/voltRuntime/common/history/agentHistory.js';
import { sessionHomeShelf, sessionPrimaryStatus, sessionStamp } from './agentSessionStatus.js';

/** `needsYou`: an approval, a question, a failed or interrupted run. `done`: a finished reply not read yet. */
export type AgentInboxGroup = 'needsYou' | 'done';

export const AGENT_INBOX_GROUPS: readonly AgentInboxGroup[] = ['needsYou', 'done'];

export interface IAgentInboxOptions {
	/** Rows that stay although they no longer qualify: the one the user opened, until they move on. */
	readonly held?: ReadonlySet<string>;
	/** Subagent chats history does not mark (`IAgentSessionMeta.subagent` is always respected). */
	readonly isSubagent?: (session: IAgentSessionMeta) => boolean;
	/** Busy in the orchestrator's view (a turn starting, subagents still running) before history says so. */
	readonly isBusy?: (session: IAgentSessionMeta) => boolean;
}

/**
 * The Inbox group a chat is listed in, or undefined when it is not in the Inbox. `isUnread` adds what
 * this window knows before history does. Subagents answer to their parent; archived and snoozed chats
 * were put away, also while held. A settled chat was put away too: it comes back only to ask something.
 */
export function inboxGroupOf(session: IAgentSessionMeta, isUnread: (chatId: string) => boolean, options: IAgentInboxOptions = {}): AgentInboxGroup | undefined {
	const shelf = sessionHomeShelf(session);
	if (session.archived || shelf === 'snooze' || session.subagent || options.isSubagent?.(session)) {
		return undefined;
	}
	if (session.attention) {
		return 'needsYou';
	}
	if (shelf === 'settled') {
		return undefined;
	}
	if (!options.isBusy?.(session)) {
		const status = sessionPrimaryStatus(session);
		if (status === 'needsAttention') {
			return 'needsYou';
		}
		if (status === 'done' && (session.unread || isUnread(session.id))) {
			return 'done';
		}
	}
	// Read, answered or working again while it is on screen: it waits on nobody, so it is not in "needs you".
	return options.held?.has(session.id) ? 'done' : undefined;
}

/** A chat the Inbox lists: its group and the time it is ordered by (for a subagent's question, when that was asked). */
export interface IAgentInboxEntry {
	readonly group: AgentInboxGroup;
	readonly stamp: number;
}

export interface IAgentInboxLookup extends Omit<IAgentInboxOptions, 'held'> {
	/** The chat a side chat or subagent belongs to. */
	readonly parentOf: (session: IAgentSessionMeta) => string | undefined;
}

/**
 * The Inbox by top-level chat, one pass over `sessions`. A subagent that asks something and a side
 * chat that belongs in the Inbox put the chat they were started from there: that is the row the list
 * has for them. A chat with both needs the user.
 */
export function buildInbox(sessions: readonly IAgentSessionMeta[], isUnread: (chatId: string) => boolean, lookup: IAgentInboxLookup): Map<string, IAgentInboxEntry> {
	const byId = new Map(sessions.map(session => [session.id, session]));
	const inbox = new Map<string, IAgentInboxEntry>();
	const add = (id: string, entry: IAgentInboxEntry) => {
		const known = inbox.get(id);
		const wins = !known
			|| (entry.group !== known.group ? entry.group === 'needsYou'
				// The longest wait counts among the ones that need the user, the latest reply among the finished.
				: entry.group === 'needsYou' ? entry.stamp < known.stamp : entry.stamp > known.stamp);
		if (wins) {
			inbox.set(id, entry);
		}
	};
	for (const session of sessions) {
		const subagent = !!session.subagent || !!lookup.isSubagent?.(session);
		const group = subagent
			? session.attention && !session.archived ? 'needsYou' : undefined
			: inboxGroupOf(session, isUnread, lookup);
		if (!group) {
			continue;
		}
		let root = session;
		const seen = new Set([session.id]);
		for (let parentId = lookup.parentOf(root); parentId && !seen.has(parentId); parentId = lookup.parentOf(root)) {
			const parent = byId.get(parentId);
			if (!parent) {
				break;
			}
			seen.add(parentId);
			root = parent;
		}
		if (root !== session) {
			// The chat it belongs to was put away: it stays there, unless something under a settled one asks.
			const shelf = sessionHomeShelf(root);
			if (root.archived || shelf === 'snooze' || (shelf === 'settled' && !session.attention)) {
				continue;
			}
		}
		if (root === session ? !subagent : !root.subagent && !lookup.isSubagent?.(root)) {
			add(root.id, { group, stamp: sessionStamp(session) });
		}
	}
	return inbox;
}

/** The Inbox's chats that need the user, the longest wait first. */
export function chatsThatNeedYou(inbox: ReadonlyMap<string, IAgentInboxEntry>): string[] {
	return [...inbox].filter(([, entry]) => entry.group === 'needsYou')
		.sort(([a, x], [b, y]) => x.stamp - y.stamp || a.localeCompare(b))
		.map(([id]) => id);
}

/**
 * Opening a chat reads it; its row stays until the user leaves the chat, puts it away, or it works
 * again. `isBusy` is what the orchestrator knows before history does.
 */
export function keepsInboxRow(session: IAgentSessionMeta, isBusy = false): boolean {
	return !session.archived && sessionHomeShelf(session) === 'active' && !isBusy && sessionPrimaryStatus(session) !== 'working';
}

/** The chat after `current` among those that need the user, going round; undefined when no other does. */
export function nextNeedsYouChat(chatIds: readonly string[], current: string | undefined): string | undefined {
	if (!chatIds.length) {
		return undefined;
	}
	const next = chatIds[((current === undefined ? -1 : chatIds.indexOf(current)) + 1) % chatIds.length];
	return next === current ? undefined : next;
}

export function isInboxSession(session: IAgentSessionMeta, isUnread: (chatId: string) => boolean, options?: IAgentInboxOptions): boolean {
	return inboxGroupOf(session, isUnread, options) !== undefined;
}

/** The Inbox's rows in order: what needs the user, the longest wait on top, then finished chats, newest first. */
export function sortInboxSessions(sessions: readonly IAgentSessionMeta[], isUnread: (chatId: string) => boolean, options?: IAgentInboxOptions): IAgentSessionMeta[] {
	const groups: Record<AgentInboxGroup, IAgentSessionMeta[]> = { needsYou: [], done: [] };
	for (const session of sessions) {
		const group = inboxGroupOf(session, isUnread, options);
		if (group) {
			groups[group].push(session);
		}
	}
	groups.needsYou.sort((a, b) => sessionStamp(a) - sessionStamp(b) || a.id.localeCompare(b.id));
	groups.done.sort((a, b) => sessionStamp(b) - sessionStamp(a) || a.id.localeCompare(b.id));
	return AGENT_INBOX_GROUPS.flatMap(group => groups[group]);
}
