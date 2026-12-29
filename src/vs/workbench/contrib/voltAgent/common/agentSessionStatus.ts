/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentSessionMeta } from '../../../services/voltRuntime/common/history/agentHistory.js';

/**
 * Where a chat stands, read from its history record alone. The agent home list, the Inbox, the task
 * projection and the agent server all use these, so they cannot disagree.
 */

export type AgentHomeStatusFilter = 'needsAttention' | 'unread' | 'working' | 'draft' | 'done';
export type AgentHomeSessionStatus = Exclude<AgentHomeStatusFilter, 'unread'>;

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

/** When the session last came to the user's attention: its last change, or the end of its snooze. */
export function sessionStamp(session: IAgentSessionMeta): number {
	// A thread back from snooze returns to the top of the inbox, the way snoozed mail does.
	const changed = session.updatedAt || session.createdAt;
	return session.wokeAt === undefined ? changed : Math.max(changed, session.wokeAt);
}

export type AgentHomeSessionShelf = 'active' | 'settled' | 'snooze';

/** Where a session lives in the agent home list. Snooze wins over settled. */
export function sessionHomeShelf(session: IAgentSessionMeta): AgentHomeSessionShelf {
	if (session.snoozed) {
		return 'snooze';
	}
	if (session.settled) {
		return 'settled';
	}
	return 'active';
}
