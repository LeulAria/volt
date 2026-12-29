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
