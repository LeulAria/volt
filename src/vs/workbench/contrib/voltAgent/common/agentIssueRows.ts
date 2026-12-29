/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { VoltTicketState } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerStatus } from '../../../../platform/voltTickets/common/voltTrackers.js';
import { IIssueOption } from './agentIssueChanges.js';

/**
 * The Issues tab's groups when it is grouped by status or by assignee, over issues of any number of
 * trackers. No services and no DOM.
 */

/** Finds a chat's issue, and an issue's chats, in one pass over the chats; built again only after {@link invalidate}. */
export class IssueChatIndex<T extends { readonly id: string; readonly status: string; readonly updatedAt: number }> {

	private index: Map<string, readonly T[]> | undefined;

	constructor(
		private readonly chats: () => readonly T[],
		/** The ticket key a chat works on. */
		private readonly keyOf: (chat: T) => string | undefined,
	) { }

	invalidate(): void {
		this.index = undefined;
	}

	/** The issue's chats, the working ones first, then the newest. */
	get(key: string): readonly T[] {
		return (this.index ??= this.build()).get(key) ?? [];
	}

	private build(): Map<string, readonly T[]> {
		const index = new Map<string, T[]>();
		for (const chat of this.chats()) {
			const key = this.keyOf(chat);
			if (key) {
				const known = index.get(key);
				if (known) {
					known.push(chat);
				} else {
					index.set(key, [chat]);
				}
			}
		}
		for (const chats of index.values()) {
			chats.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.updatedAt - a.updatedAt);
		}
		return index;
	}
}

export interface IGroupableIssue {
	readonly state: VoltTicketState;
	readonly stateName: string;
	readonly assignees: readonly string[];
	readonly tracker?: {
		readonly status: IVoltTrackerStatus;
		readonly assigneeUsers: readonly { readonly id: string; readonly name: string; readonly login?: string }[];
	};
}

export interface IIssueRowGroup<T> {
	readonly id: string;
	readonly name: string;
	readonly category?: VoltTicketState;
	/** What a drop on the group sets; `null` clears it (No assignee). */
	readonly option: IIssueOption | null;
	readonly issues: readonly T[];
}

const CATEGORY_ORDER: readonly VoltTicketState[] = ['open', 'started', 'done', 'canceled'];

/**
 * Issues by status, in the order trackers show them. The same name in two trackers is one group.
 * `known` statuses without an issue are groups too, so there is somewhere to drop; canceled ones are not.
 */
export function groupRowsByStatus<T extends IGroupableIssue>(issues: readonly T[], known: readonly IVoltTrackerStatus[]): IIssueRowGroup<T>[] {
	interface IBucket { readonly status: IVoltTrackerStatus; readonly issues: T[] }
	const buckets = new Map<string, IBucket>();
	const bucket = (status: IVoltTrackerStatus): IBucket => {
		const id = status.name.trim().toLowerCase();
		let found = buckets.get(id);
		if (!found) {
			found = { status, issues: [] };
			buckets.set(id, found);
		}
		return found;
	};
	for (const status of known) {
		if (status.category !== 'canceled') {
			bucket(status);
		}
	}
	for (const issue of issues) {
		bucket(issue.tracker?.status ?? { id: issue.stateName, name: issue.stateName, category: issue.state }).issues.push(issue);
	}
	const position = (status: IVoltTrackerStatus) => status.position ?? Number.MAX_SAFE_INTEGER;
	return [...buckets].sort(([, a], [, b]) => CATEGORY_ORDER.indexOf(a.status.category) - CATEGORY_ORDER.indexOf(b.status.category) || position(a.status) - position(b.status))
		.map(([id, { status, issues }]) => ({ id: `status:${id}`, name: status.name, category: status.category, option: { id: status.id, name: status.name, category: status.category }, issues }));
}

/** Issues by who has them; one with two assignees shows under the first. `people` without an issue are groups too, and "No assignee" comes last. */
export function groupRowsByAssignee<T extends IGroupableIssue>(issues: readonly T[], people: readonly { readonly id: string; readonly name: string; readonly login?: string }[]): IIssueRowGroup<T>[] {
	const buckets = new Map<string, { readonly option: IIssueOption; readonly issues: T[] }>();
	const none: T[] = [];
	// An account says "Ana Lee" where GitHub's assignees say "ana": the login makes them one person. Ids are only unique per tracker.
	const known = new Map<string, { readonly option: IIssueOption; readonly issues: T[] }>();
	const bucket = (user: { readonly id: string; readonly name: string; readonly login?: string }) => {
		const id = user.name.trim().toLowerCase();
		const login = user.login?.trim().toLowerCase();
		let found = known.get(id) ?? (login ? known.get(login) : undefined);
		if (!found) {
			found = { option: { id: user.id, name: user.name, ...(user.login ? { login: user.login } : {}) }, issues: [] };
			buckets.set(id, found);
		}
		known.set(id, found);
		if (login) {
			known.set(login, found);
		}
		return found;
	};
	people.forEach(bucket);
	for (const issue of issues) {
		const user = issue.tracker?.assigneeUsers[0] ?? (issue.assignees[0] ? { id: issue.assignees[0], name: issue.assignees[0] } : undefined);
		if (user) {
			bucket(user).issues.push(issue);
		} else {
			none.push(issue);
		}
	}
	return [
		...[...buckets].sort(([, a], [, b]) => a.option.name.localeCompare(b.option.name)).map(([id, { option, issues }]) => ({ id: `assignee:${id}`, name: option.name, option, issues })),
		{ id: 'assignee:', name: localize('voltIssue.group.noAssignee', "No assignee"), option: null, issues: none },
	];
}
