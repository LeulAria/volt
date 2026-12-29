/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail, IVoltTrackerLabel, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, VoltTrackerGroupingKind,
} from '../../../../platform/voltTickets/common/voltTrackers.js';
import { ITicketWorkflow, TICKET_WAIT_RANK, TICKET_WORKFLOW_GROUPS, TICKET_WORKFLOW_STAGES, TicketWorkflowGroup, TicketWorkflowStage } from './agentTickets.js';

/**
 * The pure rules of changing issues quickly: what an issue looks like before its tracker answers,
 * what takes a change back, how one choice applies to many issues, where a dragged issue may land,
 * and which rows a repaint has to touch. No services and no DOM, so every rule is tested.
 */

//#region One change

/** What Volt knows of an issue's container, to name what a change points at. */
export interface IKnownIssueFields {
	readonly statuses?: readonly IVoltTrackerStatus[];
	readonly labels?: readonly IVoltTrackerLabel[];
	readonly members?: readonly IVoltTrackerUser[];
	readonly priorities?: readonly IVoltTrackerPriority[];
	readonly groupings?: (kind: VoltTrackerGroupingKind) => readonly Pick<IVoltTrackerGrouping, 'id' | 'name'>[] | undefined;
}

/** The issue as the change will leave it. What cannot be named yet (an unknown status) stays as it was. */
export function applyIssueChange<T extends IVoltTrackerIssue>(issue: T, change: IVoltTrackerIssueChange, known: IKnownIssueFields = {}): T {
	let next: T = issue;
	if (change.title !== undefined) {
		next = { ...next, title: change.title };
	}
	if (change.description !== undefined && 'body' in next) {
		next = { ...next, body: change.description };
	}
	if (change.statusId !== undefined) {
		const status = known.statuses?.find(item => item.id === change.statusId);
		if (status) {
			next = { ...next, status, state: status.category, stateName: status.name };
		}
	}
	if (change.assigneeIds) {
		const users = change.assigneeIds.map(id => known.members?.find(user => user.id === id) ?? issue.assigneeUsers.find(user => user.id === id) ?? { id, name: id });
		next = { ...next, assigneeUsers: users, assignees: users.map(user => user.name) };
	}
	if (change.addLabelIds?.length || change.removeLabelIds?.length) {
		const removed = new Set(change.removeLabelIds ?? []);
		const items = next.labelItems.filter(label => !removed.has(label.id));
		for (const id of change.addLabelIds ?? []) {
			const label = known.labels?.find(item => item.id === id);
			if (label && !items.some(item => item.id === id)) {
				items.push(label);
			}
		}
		next = { ...next, labelItems: items, labels: items.map(label => label.name) };
	}
	if (change.priorityId !== undefined) {
		const priority = change.priorityId === null ? undefined : known.priorities?.find(item => item.id === change.priorityId);
		if (change.priorityId === null || priority) {
			next = withField(next, 'priority', priority);
		}
	}
	if (change.grouping) {
		const { kind, id } = change.grouping;
		const others = next.groupings.filter(item => item.kind !== kind);
		const named = id === null ? undefined : known.groupings?.(kind)?.find(item => item.id === id);
		next = { ...next, groupings: id === null ? others : [...others, { kind, id, name: named?.name ?? id }] };
	}
	if (change.dueAt !== undefined) {
		next = withField(next, 'dueAt', change.dueAt ?? undefined);
	}
	return next;
}

/** A field that is cleared is gone, as trackers leave it out: an issue put back equals the one before. */
function withField<T extends IVoltTrackerIssue, K extends 'priority' | 'dueAt'>(issue: T, field: K, value: IVoltTrackerIssue[K]): T {
	const next = { ...issue, [field]: value };
	if (value === undefined) {
		delete (next as Partial<Record<K, unknown>>)[field];
	}
	return next;
}

/** The change that puts back what `change` replaces on `before`; undefined when there is nothing to put back. */
export function inverseIssueChange(before: IVoltTrackerIssue | IVoltTrackerIssueDetail, change: IVoltTrackerIssueChange): IVoltTrackerIssueChange | undefined {
	const had = new Set(before.labelItems.map(label => label.id));
	const addLabelIds = (change.removeLabelIds ?? []).filter(id => had.has(id));
	const removeLabelIds = (change.addLabelIds ?? []).filter(id => !had.has(id));
	const kind = change.grouping?.kind;
	const inverse: IVoltTrackerIssueChange = {
		...(change.title !== undefined && change.title !== before.title ? { title: before.title } : {}),
		...(change.description !== undefined && 'body' in before && change.description !== before.body ? { description: before.body } : {}),
		...(change.statusId !== undefined && change.statusId !== before.status.id ? { statusId: before.status.id } : {}),
		...(change.assigneeIds && !sameIds(change.assigneeIds, before.assigneeUsers.map(user => user.id)) ? { assigneeIds: before.assigneeUsers.map(user => user.id) } : {}),
		...(addLabelIds.length ? { addLabelIds } : {}),
		...(removeLabelIds.length ? { removeLabelIds } : {}),
		...(change.priorityId !== undefined && change.priorityId !== (before.priority?.id ?? null) ? { priorityId: before.priority?.id ?? null } : {}),
		...(kind && change.grouping!.id !== (before.groupings.find(item => item.kind === kind)?.id ?? null) ? { grouping: { kind, id: before.groupings.find(item => item.kind === kind)?.id ?? null } } : {}),
		...(change.dueAt !== undefined && change.dueAt !== (before.dueAt ?? null) ? { dueAt: before.dueAt ?? null } : {}),
	};
	return Object.keys(inverse).length ? inverse : undefined;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every(id => b.includes(id));
}

//#endregion

//#region Changes under way

/** Two changes to one issue as one, the second made after the first. Undefined: they move it in two different groupings and stay two. */
export function mergeIssueChanges(first: IVoltTrackerIssueChange, second: IVoltTrackerIssueChange): IVoltTrackerIssueChange | undefined {
	if (first.grouping && second.grouping && first.grouping.kind !== second.grouping.kind) {
		return undefined;
	}
	const { addLabelIds: addedFirst = [], removeLabelIds: removedFirst = [], ...before } = first;
	const { addLabelIds: addedSecond = [], removeLabelIds: removedSecond = [], ...after } = second;
	const addLabelIds = [...new Set([...addedFirst.filter(id => !removedSecond.includes(id)), ...addedSecond])];
	const removeLabelIds = [...new Set([...removedFirst.filter(id => !addedSecond.includes(id)), ...removedSecond])];
	return {
		...before,
		...after,
		...(addLabelIds.length ? { addLabelIds } : {}),
		...(removeLabelIds.length ? { removeLabelIds } : {}),
	};
}

export interface IPendingIssueChange {
	readonly id: number;
	/** Who makes it: only changes of one author become one. */
	readonly author: string;
	readonly change: IVoltTrackerIssueChange;
	readonly sending: boolean;
}

const SETTLED_MAX = 500;

/**
 * The changes made and not answered yet, by issue, in the order they were made. One is sent at a
 * time; those made while it is on its way become one change behind it. A view shows the tracker's
 * last answer with these on top, so a refused change takes only itself back: a later change, or a
 * newer read of the issue, stays.
 */
export class PendingIssueChanges {

	private readonly byKey = new Map<string, IPendingIssueChange[]>();
	private next = 1;
	private revision = 0;
	/** When each issue's last change was answered, so a read asked before it cannot undo it. */
	private readonly settled = new Map<string, number>();

	/** Shows the change at once. `merged`: it joined one still waiting, which is sent for both. */
	add(key: string, change: IVoltTrackerIssueChange, author: string): { readonly id: number; readonly merged: boolean } {
		const list = this.byKey.get(key) ?? [];
		const last = list[list.length - 1];
		const merged = last && !last.sending && last.author === author ? mergeIssueChanges(last.change, change) : undefined;
		if (merged) {
			this.byKey.set(key, [...list.slice(0, -1), { ...last, change: merged }]);
			return { id: last.id, merged: true };
		}
		const id = this.next++;
		this.byKey.set(key, [...list, { id, author, change, sending: false }]);
		return { id, merged: false };
	}

	/** The change to send, with everything that joined it; nothing joins it from here on. */
	send(key: string, id: number): IVoltTrackerIssueChange | undefined {
		const list = this.byKey.get(key);
		const entry = list?.find(item => item.id === id);
		if (list && entry) {
			this.byKey.set(key, list.map(item => item === entry ? { ...item, sending: true } : item));
		}
		return entry?.change;
	}

	/** Answered or refused: it no longer shows on top. An `answered` one also outranks every read asked before now. */
	settle(key: string, id: number, answered: boolean): void {
		const rest = this.byKey.get(key)?.filter(item => item.id !== id);
		if (rest?.length) {
			this.byKey.set(key, rest);
		} else {
			this.byKey.delete(key);
		}
		if (answered) {
			this.outdate(key);
		}
	}

	/** Every read of the issue asked before now is older than what the tracker last said. */
	outdate(key: string): void {
		this.settled.delete(key);
		this.settled.set(key, ++this.revision);
		for (const oldest of this.settled.keys()) {
			if (this.settled.size <= SETTLED_MAX) {
				break;
			}
			this.settled.delete(oldest);
		}
	}

	/** Taken before a read is asked, for {@link outdated} when it answers. */
	mark(): number {
		return this.revision;
	}

	/** A read asked at `mark` may show the issue as it was before a change answered since. */
	outdated(key: string, mark: number): boolean {
		return (this.settled.get(key) ?? 0) > mark;
	}

	has(key: string): boolean {
		return this.byKey.has(key);
	}

	/** `issue` itself when nothing is under way on it. */
	overlay<T extends IVoltTrackerIssue>(issue: T, known: (issue: T) => IKnownIssueFields): T {
		const list = this.byKey.get(issue.key);
		if (!list) {
			return issue;
		}
		const fields = known(issue);
		return list.reduce((shown, item) => applyIssueChange(shown, item.change, fields), issue);
	}

	overlayAll<T extends IVoltTrackerIssue>(issues: readonly T[], known: (issue: T) => IKnownIssueFields): readonly T[] {
		return this.byKey.size && issues.some(issue => this.byKey.has(issue.key)) ? issues.map(issue => this.overlay(issue, known)) : issues;
	}
}

//#endregion

//#region One choice, many issues

export interface IIssueOption {
	readonly id: string;
	readonly name: string;
	/** What makes two options the same thing in two trackers: a login, a status category. */
	readonly login?: string;
	readonly category?: string;
	readonly rank?: number;
}

/**
 * The option of one issue that means what was picked on another: issues picked together may come from
 * different teams, repositories or trackers. The same id, else the same name, login, or kind of
 * status or priority. Undefined: this issue has no such thing, and is left as it is.
 */
export function matchIssueOption<T extends IIssueOption>(options: readonly T[], picked: IIssueOption): T | undefined {
	const name = picked.name.trim().toLowerCase();
	return options.find(item => item.id === picked.id)
		?? options.find(item => item.name.trim().toLowerCase() === name)
		?? (picked.login ? options.find(item => item.login?.toLowerCase() === picked.login!.toLowerCase()) : undefined)
		?? (picked.category ? options.find(item => item.category === picked.category) : undefined)
		?? (picked.rank !== undefined ? options.find(item => item.rank === picked.rank) : undefined);
}

/** The options of several issues in one menu: the same id or name in two trackers is one entry. */
export function mergeIssueOptions<T extends IIssueOption>(lists: readonly (readonly T[])[]): T[] {
	const ids = new Set<string>();
	const names = new Set<string>();
	const merged: T[] = [];
	for (const option of lists.flat()) {
		const name = option.name.trim().toLowerCase();
		if (!ids.has(option.id) && !names.has(name)) {
			merged.push(option);
		}
		ids.add(option.id);
		names.add(name);
	}
	return merged;
}

/** What `value` is on every issue, or undefined when they differ (a menu then checks nothing). */
export function commonValue<T, V>(items: readonly T[], value: (item: T) => V): V | undefined {
	if (!items.length) {
		return undefined;
	}
	const first = value(items[0]);
	return items.every(item => value(item) === first) ? first : undefined;
}

/** The keys from `anchor` to `target` as the list shows them, both included. An anchor no longer shown picks only the target. */
export function issueRange(order: readonly string[], anchor: string | undefined, target: string): string[] {
	const to = order.indexOf(target);
	const from = anchor === undefined ? to : order.indexOf(anchor);
	if (to < 0) {
		return [];
	}
	return from < 0 ? [target] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

//#endregion

//#region Drag and drop

/**
 * - `start`: a chat on the issue, drafted and not sent.
 * - `complete`: the tracker's first done status.
 * - `reopen`: the tracker's first open status.
 */
export type IssueDropAction = 'start' | 'complete' | 'reopen';

/**
 * What dropping an issue on a list group or board column does. Only places a user can decide take a
 * drop: "Needs you", "In PR" and the like follow from what the agent and the pull request do.
 */
export function issueDropAction(from: TicketWorkflowStage, to: TicketWorkflowGroup | TicketWorkflowStage): IssueDropAction | undefined {
	switch (to) {
		case 'working':
		case 'agent': return from === 'backlog' ? 'start' : undefined;
		case 'done': return from !== 'done' ? 'complete' : undefined;
		case 'backlog': return from === 'done' ? 'reopen' : undefined;
		default: return undefined;
	}
}

/**
 * The status to offer once an issue's chats have finished: done when a pull request merged, else the
 * tracker's review status. Undefined while a chat still works or waits, when the issue is closed or
 * already there, and when the tracker has no such status. Only ever offered: the user makes the move.
 */
export function offeredIssueStatus(
	current: Pick<IVoltTrackerStatus, 'id' | 'category'>,
	chats: readonly { readonly state: string; readonly started: boolean }[],
	merged: boolean,
	statuses: readonly IVoltTrackerStatus[],
): IVoltTrackerStatus | undefined {
	const started = chats.filter(chat => chat.started);
	if (!started.length || started.some(chat => chat.state !== 'done') || current.category === 'done' || current.category === 'canceled') {
		return undefined;
	}
	const target = merged ? statuses.find(status => status.category === 'done') : statuses.find(status => status.category !== 'done' && status.category !== 'canceled' && /review/i.test(status.name));
	return target?.id === current.id ? undefined : target;
}

/** The status a drop moves an issue to: the first of its kind the tracker allows from where it is. */
export function issueDropStatus(action: IssueDropAction, statuses: readonly IVoltTrackerStatus[]): IVoltTrackerStatus | undefined {
	return action === 'start' ? undefined : statuses.find(status => status.category === (action === 'complete' ? 'done' : 'open'));
}

//#endregion

//#region What a repaint touches

export interface IArrangeableIssue {
	readonly key: string;
	readonly updatedAt?: number;
	readonly workflow: ITicketWorkflow;
	readonly chats: readonly { readonly updatedAt: number }[];
}

export interface IArrangedIssues<T> {
	readonly issues: readonly T[];
	readonly buckets: ReadonlyMap<string, readonly T[]>;
	/** The keys as the view shows them, top to bottom, group after group. */
	readonly order: readonly string[];
}

const STAGE_RANK = new Map(TICKET_WORKFLOW_STAGES.map((stage, index) => [stage, index]));

/** Issues sorted by whose turn it is and put in their groups (or stages), in one pass over the issues. */
export function arrangeIssues<T extends IArrangeableIssue>(issues: readonly T[], by: 'group' | 'stage'): IArrangedIssues<T> {
	const ranked = issues.map(issue => {
		let activity = issue.updatedAt ?? 0;
		for (const chat of issue.chats) {
			activity = Math.max(activity, chat.updatedAt);
		}
		return { issue, wait: issue.workflow.wait ? TICKET_WAIT_RANK[issue.workflow.wait] : 99, stage: STAGE_RANK.get(issue.workflow.stage) ?? -1, activity };
	});
	ranked.sort((a, b) => a.wait - b.wait || b.stage - a.stage || b.activity - a.activity);
	const buckets = new Map<string, T[]>((by === 'group' ? TICKET_WORKFLOW_GROUPS : TICKET_WORKFLOW_STAGES).map(id => [id, []]));
	for (const { issue } of ranked) {
		buckets.get(by === 'group' ? issue.workflow.group : issue.workflow.stage)?.push(issue);
	}
	return { issues: ranked.map(item => item.issue), buckets, order: [...buckets.values()].flatMap(bucket => bucket.map(issue => issue.key)) };
}

export interface IListSplice {
	readonly start: number;
	readonly deleteCount: number;
	/** The part of the new list to put there: `next.slice(start, start + insertCount)`. */
	readonly insertCount: number;
}

/** The smallest single splice that turns `before` into `after`; undefined when they are the same. */
export function listSplice(before: readonly string[], after: readonly string[]): IListSplice | undefined {
	const shorter = Math.min(before.length, after.length);
	let start = 0;
	while (start < shorter && before[start] === after[start]) {
		start++;
	}
	if (start === before.length && start === after.length) {
		return undefined;
	}
	let end = 0;
	while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
		end++;
	}
	return { start, deleteCount: before.length - start - end, insertCount: after.length - start - end };
}

/** Whole days, so a "done this week" list is the same query all day and is served from the cache. */
export function startOfDay(at: number): number {
	const date = new Date(at);
	date.setHours(0, 0, 0, 0);
	return date.getTime();
}

//#endregion
