/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { localize } from '../../../../nls.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue } from '../../../../platform/voltTickets/common/voltTrackers.js';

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
