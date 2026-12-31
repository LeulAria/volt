/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { localize } from '../../../../nls.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueQuery } from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * Tracker triggers: Volt asks a tracker on a timer for the issues that match a filter, and starts
 * an agent on each one that is new. One trigger per tracker, kept in the user's settings (never a
 * workspace's: a repository must not be able to make Volt start agents).
 *
 * This file is the setting's shape and its pure rules: reading what the user wrote into a trigger
 * that is always whole and within bounds, saying it in a line, and whether an issue matches.
 */

export const TRACKER_TRIGGERS_SETTING = 'volt.tickets.triggers';

/** Whose issues a trigger takes. */
export type TrackerTriggerAssignee = 'me' | 'anyone' | 'unassigned';

/** `run`: the agent starts working. `draft`: the chat is made with the task waiting in its composer. */
export type TrackerTriggerStart = 'run' | 'draft';

export interface ITrackerTriggerFilter {
	readonly assignee: TrackerTriggerAssignee;
	/** Every one of these labels is on the issue. */
	readonly labels: readonly string[];
	/** The issue's priority is one of these, by its name in the tracker. Empty: any priority. */
	readonly priorities: readonly string[];
	/** The issue's type is one of these ("Bug"). Empty: any type. */
	readonly types: readonly string[];
	/** Every word of this is in the issue's title. */
	readonly text: string;
}

export interface ITrackerTrigger {
	readonly enabled: boolean;
	/** Seconds between two polls. */
	readonly pollInterval: number;
	readonly filter: ITrackerTriggerFilter;
	readonly start: TrackerTriggerStart;
	/** No more agents are started while this many started by the trigger are still working. */
	readonly maxRunning: number;
	/** Also start on issues that already matched when the trigger was turned on. */
	readonly startExisting: boolean;
	/** The folder of the project to work in, for a tracker whose issues say nothing about a repository. */
	readonly project?: string;
}

export const TRACKER_TRIGGER_MIN_INTERVAL = 60;
export const TRACKER_TRIGGER_MAX_INTERVAL = 24 * 60 * 60;
export const TRACKER_TRIGGER_MAX_RUNNING = 10;
/** The intervals the form offers, in seconds. Any whole number of seconds within bounds may be written by hand. */
export const TRACKER_TRIGGER_INTERVALS: readonly number[] = [60, 120, 300, 900, 1800, 3600];

export const DEFAULT_TRACKER_TRIGGER: ITrackerTrigger = {
	enabled: false,
	pollInterval: 300,
	filter: { assignee: 'me', labels: [], priorities: [], types: [], text: '' },
	start: 'run',
	maxRunning: 2,
	startExisting: false,
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Names as people write them: trimmed, none empty, none twice (whatever their case). */
function names(value: unknown): string[] {
	const out: string[] = [];
	for (const item of Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []) {
		const name = typeof item === 'string' ? item.trim() : '';
		if (name && !out.some(other => other.toLowerCase() === name.toLowerCase())) {
			out.push(name);
		}
	}
	return out;
}

function whole(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

/** One tracker's trigger as the user wrote it, made whole: what is missing or wrong takes its default. */
export function readTrackerTrigger(value: unknown): ITrackerTrigger {
	const raw = isRecord(value) ? value : {};
	const filter = isRecord(raw.filter) ? raw.filter : {};
	const project = typeof raw.project === 'string' ? raw.project.trim() : '';
	return {
		enabled: raw.enabled === true,
		pollInterval: whole(raw.pollInterval, DEFAULT_TRACKER_TRIGGER.pollInterval, TRACKER_TRIGGER_MIN_INTERVAL, TRACKER_TRIGGER_MAX_INTERVAL),
		filter: {
			assignee: filter.assignee === 'anyone' || filter.assignee === 'unassigned' ? filter.assignee : 'me',
			labels: names(filter.labels),
			priorities: names(filter.priorities),
			types: names(filter.types),
			text: typeof filter.text === 'string' ? filter.text.trim() : '',
		},
		start: raw.start === 'draft' ? 'draft' : 'run',
		maxRunning: whole(raw.maxRunning, DEFAULT_TRACKER_TRIGGER.maxRunning, 1, TRACKER_TRIGGER_MAX_RUNNING),
		startExisting: raw.startExisting === true,
		...(project ? { project } : {}),
	};
}

/** Every tracker's trigger from the setting's value. A tracker the setting does not name has the default, which is off. */
export function readTrackerTriggers(value: unknown): Record<VoltTicketProvider, ITrackerTrigger> {
	const raw = isRecord(value) ? value : {};
	const out = {} as Record<VoltTicketProvider, ITrackerTrigger>;
	for (const provider of VOLT_TICKET_PROVIDERS) {
		out[provider] = readTrackerTrigger(raw[provider]);
	}
	return out;
}

/**
 * The setting's new value with one tracker's trigger changed. It is written the way a person would
 * write it: only what differs from the default, so settings.json stays short. Other trackers'
 * entries, and anything else in the value, stay as they are.
 */
export function writeTrackerTrigger(value: unknown, provider: VoltTicketProvider, trigger: ITrackerTrigger): Record<string, unknown> {
	const next = readTrackerTrigger(trigger);
	const filter: Record<string, unknown> = {};
	if (next.filter.assignee !== DEFAULT_TRACKER_TRIGGER.filter.assignee) {
		filter.assignee = next.filter.assignee;
	}
	for (const key of ['labels', 'priorities', 'types'] as const) {
		if (next.filter[key].length) {
			filter[key] = [...next.filter[key]];
		}
	}
	if (next.filter.text) {
		filter.text = next.filter.text;
	}
	const entry: Record<string, unknown> = { enabled: next.enabled };
	if (next.pollInterval !== DEFAULT_TRACKER_TRIGGER.pollInterval) {
		entry.pollInterval = next.pollInterval;
	}
	if (Object.keys(filter).length) {
		entry.filter = filter;
	}
	if (next.start !== DEFAULT_TRACKER_TRIGGER.start) {
		entry.start = next.start;
	}
	if (next.maxRunning !== DEFAULT_TRACKER_TRIGGER.maxRunning) {
		entry.maxRunning = next.maxRunning;
	}
	if (next.startExisting) {
		entry.startExisting = true;
	}
	if (next.project) {
		entry.project = next.project;
	}
	const out: Record<string, unknown> = { ...(isRecord(value) ? value : {}) };
	// A trigger that is off and says nothing else is the default: it need not be written at all.
	if (Object.keys(entry).length === 1 && !next.enabled) {
		delete out[provider];
	} else {
		out[provider] = entry;
	}
	return out;
}

/** "5 min", "1 hr", "90 sec": an interval as a person says it. */
export function trackerTriggerIntervalLabel(seconds: number): string {
	if (seconds % 3600 === 0) {
		return localize('voltTriggers.hours', "{0} hr", seconds / 3600);
	}
	if (seconds % 60 === 0) {
		return localize('voltTriggers.minutes', "{0} min", seconds / 60);
	}
	return localize('voltTriggers.seconds', "{0} sec", seconds);
}

/** What a filter takes, in a few words: "Assigned to me, labelled agent, Urgent or High". */
export function trackerTriggerFilterSummary(filter: ITrackerTriggerFilter): string {
	const or = (items: readonly string[]) => items.length > 1 ? localize('voltTriggers.or', "{0} or {1}", items.slice(0, -1).join(', '), items[items.length - 1]) : items[0];
	return [
		filter.assignee === 'me' ? localize('voltTriggers.mine', "Assigned to me") : filter.assignee === 'unassigned' ? localize('voltTriggers.unassigned', "Unassigned") : localize('voltTriggers.anyone', "Assigned to anyone"),
		filter.labels.length ? localize('voltTriggers.labelled', "labelled {0}", filter.labels.join(' + ')) : '',
		filter.priorities.length ? localize('voltTriggers.priority', "priority {0}", or(filter.priorities)) : '',
		filter.types.length ? localize('voltTriggers.type', "type {0}", or(filter.types)) : '',
		filter.text ? localize('voltTriggers.titled', "title has \"{0}\"", filter.text) : '',
	].filter(Boolean).join(', ');
}

/** A trigger in one line, for a row that lists it. */
export function trackerTriggerSummary(trigger: ITrackerTrigger): string {
	return [
		trackerTriggerFilterSummary(trigger.filter),
		localize('voltTriggers.every', "every {0}", trackerTriggerIntervalLabel(trigger.pollInterval)),
		trigger.start === 'draft' ? localize('voltTriggers.drafts', "drafts the chat") : localize('voltTriggers.upTo', "up to {0} at a time", trigger.maxRunning),
	].join(' · ');
}

/**
 * Whether an issue is one the filter takes. The tracker is asked for as much of the filter as its
 * API can answer, and every answer is still checked here: trackers differ in what they filter.
 * `me` is the connection's own account, by id and by login. Only open issues match: one already
 * under way, done or canceled is somebody's, or nobody's, work already.
 */
export function matchesTrackerTrigger(issue: IVoltTrackerIssue, filter: ITrackerTriggerFilter, me?: { readonly id?: string; readonly login?: string; readonly name?: string }): boolean {
	if (issue.state !== 'open') {
		return false;
	}
	const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
	if (filter.assignee === 'unassigned' && issue.assigneeUsers.length) {
		return false;
	}
	if (filter.assignee === 'me' && !issue.assigneeUsers.some(user => same(user.id, me?.id) || same(user.login, me?.login) || same(user.name, me?.name))) {
		return false;
	}
	const labels = [...issue.labelItems.map(label => label.name), ...issue.labels].map(label => label.toLowerCase());
	if (!filter.labels.every(label => labels.includes(label.toLowerCase()))) {
		return false;
	}
	if (filter.priorities.length && !filter.priorities.some(priority => same(priority, issue.priority?.name))) {
		return false;
	}
	if (filter.types.length && !filter.types.some(type => same(type, issue.type))) {
		return false;
	}
	const title = issue.title.toLowerCase();
	return filter.text.toLowerCase().split(/\s+/).filter(Boolean).every(word => title.includes(word));
}

//#region What a poll asks, and what it starts

/** Issues one query of a poll reads. */
export const TRACKER_TRIGGER_POLL_LIMIT = 50;
/** Issues remembered as handled; the oldest are forgotten first. */
export const TRACKER_TRIGGER_HANDLED_MAX = 2_000;
/** How long a chat that was just started counts as working before its run shows. */
export const TRACKER_TRIGGER_START_GRACE_MS = 2 * 60_000;
/** A window's right to poll lasts this long unless it renews it. */
export const TRACKER_TRIGGER_LEASE_MS = 3 * 60_000;

/** What one poll asks of a connection: each place the user pinned, or what is assigned to them when nothing is pinned. */
export function trackerTriggerQueries(connectionId: string, pinned: readonly { readonly id: string; readonly workspaceId?: string }[], filter: ITrackerTriggerFilter): IVoltTrackerIssueQuery[] {
	const shared: IVoltTrackerIssueQuery = {
		connectionId,
		states: ['open'],
		sort: 'created',
		limit: TRACKER_TRIGGER_POLL_LIMIT,
		...(filter.labels.length ? { labels: filter.labels } : {}),
	};
	if (!pinned.length) {
		return [{ ...shared, assignee: 'me' }];
	}
	return pinned.map(container => ({
		...shared,
		containerId: container.id,
		...(container.workspaceId ? { workspaceId: container.workspaceId } : {}),
		...(filter.assignee === 'me' ? { assignee: 'me' as const } : filter.assignee === 'unassigned' ? { assignee: 'none' as const } : {}),
	}));
}

/**
 * What a query watches, by name: the place and the filter. A scope read for the first time (the
 * trigger was turned on, its filter changed, a place was pinned) has only issues that already matched.
 */
export function trackerTriggerScope(query: IVoltTrackerIssueQuery, filter: ITrackerTriggerFilter): string {
	const list = (items: readonly string[]) => items.map(item => item.toLowerCase()).sort();
	return JSON.stringify([query.connectionId, query.containerId ?? '', filter.assignee, list(filter.labels), list(filter.priorities), list(filter.types), filter.text.toLowerCase()]);
}

/** The issues one scope answered that match the filter. */
export interface ITrackerTriggerAnswer<T extends { readonly key: string }> {
	readonly scope: string;
	readonly matches: readonly T[];
}

/**
 * A poll's answers together: every match once, and the keys that matched already when their scope
 * was first read. An issue that a scope known before also has is news there, so it is not one of those.
 */
export function mergeTrackerTriggerAnswers<T extends { readonly key: string }>(answers: readonly ITrackerTriggerAnswer<T>[], knownScopes: readonly string[]): { readonly matches: readonly T[]; readonly existing: readonly string[] } {
	const matches = new Map<string, T>();
	const news = new Set<string>();
	for (const answer of answers) {
		for (const issue of answer.matches) {
			matches.set(issue.key, issue);
			if (knownScopes.includes(answer.scope)) {
				news.add(issue.key);
			}
		}
	}
	return { matches: [...matches.values()], existing: [...matches.keys()].filter(key => !news.has(key)) };
}

/** The keys no agent is started on: those handled and, unless the trigger starts existing issues, those that matched from the start. */
export function trackerTriggerSkips(handled: readonly string[], existing: readonly string[], startExisting: boolean): Set<string> {
	return new Set(startExisting ? handled : [...handled, ...existing]);
}

/** Adds keys to a remembered list, newest last. Past `max` the oldest are forgotten. */
export function addTrackerTriggerKeys(known: readonly string[], keys: readonly string[], max = TRACKER_TRIGGER_HANDLED_MAX): string[] {
	const added = new Set(keys);
	return [...known.filter(key => !added.has(key)), ...added].slice(-max);
}

export interface ITrackerTriggerSelection<T> {
	/** Start these now, in this order. */
	readonly start: readonly T[];
	/** Matches that wait for an agent to finish. */
	readonly waiting: number;
}

/** Which matches to start now: the most urgent first, then the oldest, as many as may still run. */
export function selectTrackerTriggerStarts<T extends Pick<IVoltTrackerIssue, 'key' | 'priority' | 'createdAt'>>(input: {
	readonly matches: readonly T[];
	/** See {@link trackerTriggerSkips}. */
	readonly handled: ReadonlySet<string>;
	/** Keys of issues that already have a chat. */
	readonly withChat: ReadonlySet<string>;
	/** Agents the trigger started that are still working. */
	readonly running: number;
	readonly maxRunning: number;
}): ITrackerTriggerSelection<T> {
	const compare = (a: number | undefined, b: number | undefined) => a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a - b;
	const due = input.matches
		.filter(issue => !input.handled.has(issue.key) && !input.withChat.has(issue.key))
		.sort((a, b) => compare(a.priority?.rank, b.priority?.rank) || compare(a.createdAt, b.createdAt));
	const start = due.slice(0, Math.max(0, input.maxRunning - input.running));
	return { start, waiting: due.length - start.length };
}

/** Whether a chat the trigger started still counts against its limit. One just started has no run to show yet. */
export function isTrackerTriggerChatWorking(startedAt: number, status: string | undefined, now: number): boolean {
	return status === 'running' || ((status === undefined || status === 'idle') && now - startedAt < TRACKER_TRIGGER_START_GRACE_MS);
}

/** The window that polls, and until when. */
export interface ITrackerTriggerLease {
	readonly owner: string;
	readonly until: number;
}

/** Whether `owner` may take the lease: nobody has it, it ran out, or it is theirs. One that ends too far ahead is from a clock that was wrong. */
export function isTrackerTriggerLeaseFree(lease: ITrackerTriggerLease | undefined, owner: string, now: number): boolean {
	return !lease || lease.owner === owner || lease.until <= now || lease.until > now + 2 * TRACKER_TRIGGER_LEASE_MS;
}

//#endregion

/**
 * The setting's schema: one entry per tracker, each field with its meaning, bounds and default, so
 * settings.json completes and checks it as it does any other setting.
 */
export function trackerTriggersSchema(): IJSONSchema {
	const trigger: IJSONSchema = {
		type: 'object',
		additionalProperties: false,
		default: { enabled: true, pollInterval: DEFAULT_TRACKER_TRIGGER.pollInterval, filter: { assignee: 'me', labels: [] } },
		defaultSnippets: [{ body: { enabled: true, pollInterval: DEFAULT_TRACKER_TRIGGER.pollInterval, filter: { assignee: 'me', labels: ['${1:agent}'] }, maxRunning: DEFAULT_TRACKER_TRIGGER.maxRunning } }],
		properties: {
			enabled: { type: 'boolean', default: false, description: localize('voltTriggers.schema.enabled', "Poll this tracker and start agents on the issues that match.") },
			pollInterval: {
				type: 'integer', default: DEFAULT_TRACKER_TRIGGER.pollInterval, minimum: TRACKER_TRIGGER_MIN_INTERVAL, maximum: TRACKER_TRIGGER_MAX_INTERVAL,
				description: localize('voltTriggers.schema.pollInterval', "Seconds between two polls. Volt polls only while it is open."),
			},
			filter: {
				type: 'object',
				additionalProperties: false,
				description: localize('voltTriggers.schema.filter', "Which open issues the trigger takes. An issue must pass every part that is set."),
				properties: {
					assignee: {
						type: 'string', enum: ['me', 'anyone', 'unassigned'], default: 'me',
						enumDescriptions: [
							localize('voltTriggers.schema.assignee.me', "Issues assigned to the account the tracker is connected with."),
							localize('voltTriggers.schema.assignee.anyone', "Issues whoever they are assigned to, and unassigned ones."),
							localize('voltTriggers.schema.assignee.unassigned', "Issues nobody is assigned to."),
						],
						description: localize('voltTriggers.schema.assignee', "Whose issues to take."),
					},
					labels: { type: 'array', items: { type: 'string' }, default: [], uniqueItems: true, description: localize('voltTriggers.schema.labels', "Labels the issue must all have, by name. Labelling an issue is then how you hand it to an agent.") },
					priorities: { type: 'array', items: { type: 'string' }, default: [], uniqueItems: true, description: localize('voltTriggers.schema.priorities', "Take only these priorities, by their name in the tracker (\"Urgent\", \"High\"). Empty: any priority.") },
					types: { type: 'array', items: { type: 'string' }, default: [], uniqueItems: true, description: localize('voltTriggers.schema.types', "Take only these issue types, by name (\"Bug\"). Empty: any type.") },
					text: { type: 'string', default: '', description: localize('voltTriggers.schema.text', "Words that must all be in the issue's title.") },
				},
			},
			start: {
				type: 'string', enum: ['run', 'draft'], default: 'run',
				enumDescriptions: [
					localize('voltTriggers.schema.start.run', "Start the agent: a chat is made in the issue's project and begins work at once."),
					localize('voltTriggers.schema.start.draft', "Make the chat with the task waiting in its composer. Nothing runs until you send it."),
				],
				description: localize('voltTriggers.schema.start', "What happens to an issue that matches."),
			},
			maxRunning: {
				type: 'integer', default: DEFAULT_TRACKER_TRIGGER.maxRunning, minimum: 1, maximum: TRACKER_TRIGGER_MAX_RUNNING,
				description: localize('voltTriggers.schema.maxRunning', "No more agents are started while this many started by this trigger are still working. The rest wait for the next poll."),
			},
			startExisting: {
				type: 'boolean', default: false,
				description: localize('voltTriggers.schema.startExisting', "Also start on issues that already matched when the trigger was turned on. Off: only issues that come to match afterwards."),
			},
			project: {
				type: 'string',
				description: localize('voltTriggers.schema.project', "The folder of the Volt project to work in, for a tracker whose issues do not belong to a repository. Without it Volt uses the project it remembers for the issue's team, project or board."),
			},
		},
	};
	const properties: Record<string, IJSONSchema> = {};
	for (const provider of VOLT_TICKET_PROVIDERS) {
		properties[provider] = { ...trigger, description: localize('voltTriggers.schema.provider', "The trigger for {0}.", VOLT_TICKET_PROVIDER_LABELS[provider]) };
	}
	return {
		type: 'object',
		default: {},
		additionalProperties: false,
		properties,
		markdownDescription: localize('voltTriggers.schema.description', "Start agents by themselves on tracker issues, one trigger per tracker. Volt polls the tracker on a timer while it is open, and starts an agent on each open issue that newly matches the trigger's `filter`. Each issue is started once. Example: `\"linear\": { \"enabled\": true, \"filter\": { \"labels\": [\"agent\"] } }`."),
	};
}
