/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { VoltTicketProvider, VoltTicketState } from '../../../../platform/voltTickets/common/voltTickets.js';
import {
	IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueQuery, IVoltTrackerStatus, VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_SHAPES,
	VoltTrackerGroupingKind, VoltTrackerIssueSort,
} from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * The pure rules of the issue explorer's list: what issues can be grouped by in one tracker, the
 * groups in the tracker's own order, the sort, the instant text filter and the query a scope asks
 * the tracker. No services and no DOM, so the list and the board agree and the rules are tested.
 */

export type IssueGroupBy = 'none' | 'status' | 'assignee' | 'priority' | VoltTrackerGroupingKind;

export interface IIssueGroupChoice {
	readonly id: IssueGroupBy;
	readonly label: string;
}

export interface IIssueGroup {
	readonly id: string;
	readonly name: string;
	/** `#rrggbb`, when the tracker colours the thing (a status). */
	readonly color?: string;
	/** Set on status groups, for the header's icon. */
	readonly status?: IVoltTrackerStatus;
	readonly issues: readonly IVoltTrackerIssue[];
}

export interface IIssueGroupMeta {
	/** The container's statuses in the tracker's order (board columns left to right). */
	readonly statuses?: readonly IVoltTrackerStatus[];
	/** The container's groupings of the kind grouped by, in the tracker's order. */
	readonly groupings?: readonly IVoltTrackerGrouping[];
	/** Names the "No <thing>" group in the tracker's own word. */
	readonly provider?: VoltTicketProvider;
}

export type IssueAssigneeFilter = 'anyone' | 'me' | 'unassigned';
export type IssueStateFilter = 'open' | 'all';

export interface IIssueScopeFilters {
	readonly search?: string;
	readonly assignee?: IssueAssigneeFilter;
	readonly states?: IssueStateFilter;
	readonly sort?: VoltTrackerIssueSort;
}

/** What {@link scopeQuery} needs of an `IIssueScope` (which lives in the browser layer). */
export interface IIssueScopeLike {
	readonly kind: 'mine' | 'volt' | 'container' | 'backlog' | 'grouping';
	readonly connectionId: string;
	readonly container?: { readonly id: string; readonly workspaceId?: string };
	readonly grouping?: { readonly kind: VoltTrackerGroupingKind; readonly id: string };
	readonly backlogOf?: VoltTrackerGroupingKind;
}

const ALL_STATES: readonly VoltTicketState[] = ['open', 'started', 'done', 'canceled'];
const NONE_ID = '\u0000none';

/** A grouping kind in the tracker's own word ("Cycle", "Sprint"), or Volt's when the tracker is not known. */
export function groupingKindLabel(kind: VoltTrackerGroupingKind, provider?: VoltTicketProvider): string {
	const own = provider && VOLT_TRACKER_SHAPES[provider].groupings.find(level => level.kind === kind)?.singular;
	if (own) {
		return own;
	}
	switch (kind) {
		case 'epic': return localize('voltIssue.kind.epic', "Epic");
		case 'sprint': return localize('voltIssue.kind.sprint', "Sprint");
		case 'cycle': return localize('voltIssue.kind.cycle', "Cycle");
		case 'iteration': return localize('voltIssue.kind.iteration', "Iteration");
		case 'milestone': return localize('voltIssue.kind.milestone', "Milestone");
		case 'project': return localize('voltIssue.kind.project', "Project");
		case 'list': return localize('voltIssue.kind.list', "List");
	}
}

/**
 * What a tracker's issues can be grouped by, and nothing it lacks. A Trello card's list is its
 * status, so it is offered once, under the tracker's word.
 */
export function groupByChoices(provider: VoltTicketProvider, container?: { readonly groupingKinds: readonly VoltTrackerGroupingKind[] }): IIssueGroupChoice[] {
	const capabilities = VOLT_TRACKER_CAPABILITIES[provider];
	const choices: IIssueGroupChoice[] = [
		{ id: 'none', label: localize('voltIssue.group.none', "No Grouping") },
		{ id: 'status', label: provider === 'trello' ? groupingKindLabel('list', provider) : localize('voltIssue.group.status', "Status") },
	];
	if (capabilities.supportsAssignees) {
		choices.push({ id: 'assignee', label: localize('voltIssue.group.assignee', "Assignee") });
	}
	if (capabilities.supportsPriorities) {
		choices.push({ id: 'priority', label: localize('voltIssue.group.priority', "Priority") });
	}
	const seen = new Set<VoltTrackerGroupingKind>();
	for (const kind of container?.groupingKinds ?? []) {
		if (kind === 'list' || seen.has(kind)) {
			continue;
		}
		seen.add(kind);
		choices.push({ id: kind, label: groupingKindLabel(kind, provider) });
	}
	return choices;
}

interface IBucket {
	id: string;
	name: string;
	color?: string;
	status?: IVoltTrackerStatus;
	order: number;
	issues: IVoltTrackerIssue[];
}

/**
 * Issues in ordered groups. Only groups that hold an issue are returned, in the tracker's order
 * (statuses as its board shows them, never by name), with the "No <thing>" group last.
 */
export function groupIssues(issues: readonly IVoltTrackerIssue[], by: IssueGroupBy, meta: IIssueGroupMeta = {}): IIssueGroup[] {
	if (by === 'none') {
		return issues.length ? [{ id: 'all', name: '', issues }] : [];
	}
	const buckets = new Map<string, IBucket>();
	let none: IBucket | undefined;
	const put = (id: string, name: string, order: number, issue: IVoltTrackerIssue, extra?: Pick<IBucket, 'color' | 'status'>) => {
		let bucket = buckets.get(id);
		if (!bucket) {
			bucket = { id, name, order, issues: [], ...extra };
			buckets.set(id, bucket);
		}
		bucket.issues.push(issue);
	};
	const putNone = (name: string, issue: IVoltTrackerIssue) => {
		none ??= { id: NONE_ID, name, order: Number.MAX_SAFE_INTEGER, issues: [] };
		none.issues.push(issue);
	};

	if (by === 'status') {
		const known = new Map((meta.statuses ?? []).map((status, index) => [status.id, { status, index }]));
		for (const issue of issues) {
			const entry = known.get(issue.status.id);
			const status = entry?.status ?? issue.status;
			// A status the container's list does not name goes after the known ones, by its own place.
			const order = entry ? entry.index : known.size + (issue.status.position ?? Number.MAX_SAFE_INTEGER / 2);
			put(status.id, status.name, order, issue, { color: status.color ?? issue.status.color, status });
		}
	} else if (by === 'assignee') {
		for (const issue of issues) {
			if (!issue.assigneeUsers.length) {
				putNone(localize('voltIssue.group.noAssignee', "No assignee"), issue);
			}
			for (const user of issue.assigneeUsers) {
				put(user.id, user.name, 0, issue);
			}
		}
	} else if (by === 'priority') {
		for (const issue of issues) {
			const priority = issue.priority;
			if (!priority || priority.rank === undefined) {
				// Linear names its own "No priority"; that name is kept.
				putNone(priority?.name || localize('voltIssue.group.noPriority', "No priority"), issue);
			} else {
				put(priority.id, priority.name, priority.rank, issue);
			}
		}
	} else {
		const order = new Map((meta.groupings ?? []).filter(grouping => grouping.kind === by).map((grouping, index) => [grouping.id, index]));
		const word = groupingKindLabel(by, meta.provider).toLowerCase();
		let next = order.size;
		for (const issue of issues) {
			const refs = issue.groupings.filter(grouping => grouping.kind === by);
			if (!refs.length) {
				putNone(localize('voltIssue.group.noThing', "No {0}", word), issue);
			}
			for (const ref of refs) {
				put(ref.id, ref.name, order.get(ref.id) ?? next++, issue);
			}
		}
	}

	const sorted = [...buckets.values()].sort((a, b) => a.order - b.order || (by === 'assignee' ? a.name.localeCompare(b.name) : 0));
	if (none) {
		sorted.push(none);
	}
	return sorted.map(({ id, name, color, status, issues }) => ({ id, name, color, status, issues }));
}

export function sortIssues(issues: readonly IVoltTrackerIssue[], sort: VoltTrackerIssueSort): IVoltTrackerIssue[] {
	const updated = (a: IVoltTrackerIssue, b: IVoltTrackerIssue) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
	const rank = (issue: IVoltTrackerIssue) => issue.priority?.rank ?? Number.MAX_SAFE_INTEGER;
	switch (sort) {
		case 'created': return [...issues].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || updated(a, b));
		case 'priority': return [...issues].sort((a, b) => rank(a) - rank(b) || updated(a, b));
		default: return [...issues].sort(updated);
	}
}

/** What typing matches at once, before the tracker answers: every word, in the label, title, labels or assignees. */
export function filterIssues(issues: readonly IVoltTrackerIssue[], text: string): readonly IVoltTrackerIssue[] {
	const words = text.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) {
		return issues;
	}
	return issues.filter(issue => {
		const haystack = [
			issue.label, issue.title,
			...issue.labelItems.map(label => label.name), ...issue.labels,
			...issue.assigneeUsers.flatMap(user => [user.name, user.login ?? '']), ...issue.assignees,
		].join('\n').toLowerCase();
		return words.every(word => haystack.includes(word));
	});
}

/**
 * The tracker query behind a scope. `volt` (the tickets Volt's chats work on) is no tracker query:
 * the view gathers those itself, so it answers undefined.
 */
export function scopeQuery(scope: IIssueScopeLike, filters: IIssueScopeFilters = {}): IVoltTrackerIssueQuery | undefined {
	if (scope.kind === 'volt') {
		return undefined;
	}
	const search = filters.search?.trim();
	// "My Issues" is the user's whatever the assignee filter says.
	const assignee = scope.kind === 'mine' || filters.assignee === 'me' ? 'me' as const : filters.assignee === 'unassigned' ? 'none' as const : undefined;
	const grouping = scope.kind === 'grouping' && scope.grouping ? { kind: scope.grouping.kind, id: scope.grouping.id }
		: scope.kind === 'backlog' && scope.backlogOf ? { kind: scope.backlogOf, id: null }
			: undefined;
	return {
		connectionId: scope.connectionId,
		...(scope.container?.workspaceId ? { workspaceId: scope.container.workspaceId } : {}),
		...(scope.kind !== 'mine' && scope.container ? { containerId: scope.container.id } : {}),
		...(grouping ? { grouping } : {}),
		...(assignee ? { assignee } : {}),
		...(filters.states === 'all' ? { states: ALL_STATES } : {}),
		...(search ? { search } : {}),
		...(filters.sort ? { sort: filters.sort } : {}),
	};
}
