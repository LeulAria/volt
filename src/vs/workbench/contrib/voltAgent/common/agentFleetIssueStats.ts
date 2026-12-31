/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the Issues tab counts and filters by: the stat strip, the quick chips, the Filter menu and the summaries on the
// group headers. Plain data in, plain data out, so it is tested without a list or a tracker.

import { ITicketWorkflow } from './agentTickets.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a done issue stays in the list, and the length of the window the Done stat compares. */
export const FLEET_DONE_WINDOW_MS = 7 * DAY_MS;

/** The parts of an issue the counts and filters read. */
export interface IFleetIssueFacts {
	/** Open, started or done, in the tracker's own words. */
	readonly state: string;
	/** Display names. */
	readonly assignees: readonly string[];
	readonly labels: readonly string[];
	readonly updatedAt?: number;
	/** The tracker's priority, or the one kept on this computer where the tracker has none. */
	readonly priority?: { readonly id: string; readonly name: string };
	readonly tracker?: {
		readonly assigneeUsers: readonly { readonly id: string; readonly name: string; readonly login?: string }[];
		readonly priority?: { readonly id: string; readonly name: string };
	};
	readonly pullRequests: readonly { readonly snapshot?: { readonly state?: string; readonly checks?: { readonly state?: string } } }[];
	readonly workflow: Pick<ITicketWorkflow, 'stage' | 'group'>;
}

/** The person signed in to a tracker. */
export interface IFleetIssueAccount {
	readonly id?: string;
	readonly login?: string;
	readonly name?: string;
}

/** `working` has no permanent chip: it is pressed by the "Agents working" stat. */
export type FleetIssueChip = 'mine' | 'needsYou' | 'working' | 'noAgent' | 'hasPr' | 'bugs';

export const FLEET_ISSUE_CHIPS: readonly FleetIssueChip[] = ['mine', 'needsYou', 'working', 'noAgent', 'hasPr', 'bugs'];

/** What the Filter menu holds. An empty list means "any". */
export interface IFleetIssueFilters {
	/** Tracker connection ids. */
	readonly trackers: readonly string[];
	/** Place ids: a repository, a team or a project. */
	readonly places: readonly string[];
	readonly labels: readonly string[];
	/** Display names; `''` is "nobody". */
	readonly assignees: readonly string[];
	/** Priority names, which read the same across connections of one tracker. */
	readonly priorities: readonly string[];
}

export const NO_FLEET_ISSUE_FILTERS: IFleetIssueFilters = { trackers: [], places: [], labels: [], assignees: [], priorities: [] };

function same(a: string | undefined, b: string | undefined): boolean {
	return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Whether a label marks a bug: "bug", "Defect", "type: bug", "kind/bug". Not "debugging". */
export function isBugLabel(label: string): boolean {
	return /(^|[^a-z])(bugs?|defects?)($|[^a-z])/i.test(label);
}

/** Whether the issue is assigned to the person signed in to its tracker. */
export function isFleetIssueMine(issue: IFleetIssueFacts, me: IFleetIssueAccount | undefined): boolean {
	if (!me) {
		return false;
	}
	if (issue.tracker?.assigneeUsers.some(user => same(user.id, me.id) || same(user.login, me.login))) {
		return true;
	}
	return issue.assignees.some(name => same(name, me.login) || same(name, me.name));
}

/** Whether an agent has the issue, now or still in review: anything between Backlog and Done. */
function withAgent(issue: IFleetIssueFacts): boolean {
	return issue.workflow.stage !== 'backlog' && issue.workflow.stage !== 'done';
}

export function hasOpenPullRequest(issue: IFleetIssueFacts): boolean {
	return issue.pullRequests.some(pr => !pr.snapshot?.state || pr.snapshot.state === 'open' || pr.snapshot.state === 'draft');
}

export function matchesFleetIssueChip(issue: IFleetIssueFacts, chip: FleetIssueChip, me: IFleetIssueAccount | undefined): boolean {
	switch (chip) {
		case 'mine': return isFleetIssueMine(issue, me);
		case 'needsYou': return issue.workflow.group === 'needsYou';
		case 'working': return issue.workflow.group === 'working';
		case 'noAgent': return issue.workflow.stage === 'backlog';
		case 'hasPr': return hasOpenPullRequest(issue);
		case 'bugs': return issue.labels.some(isBugLabel);
	}
}

/**
 * Choices of one kind widen the list, kinds narrow it: (GitHub or Linear) and (label bug).
 * `where` is passed in because an issue that came from a project's tickets does not carry its connection.
 */
export function matchesFleetIssueFilters(issue: IFleetIssueFacts, where: { readonly tracker?: string; readonly place?: string }, filters: IFleetIssueFilters): boolean {
	const any = (wanted: readonly string[], has: readonly (string | undefined)[]) => !wanted.length || wanted.some(one => has.includes(one));
	return any(filters.trackers, [where.tracker])
		&& any(filters.places, [where.place])
		&& any(filters.labels, issue.labels)
		&& any(filters.assignees, issue.assignees.length ? issue.assignees : [''])
		&& any(filters.priorities, [(issue.priority ?? issue.tracker?.priority)?.name]);
}

/** Whether a done issue still belongs in the list. The week before is loaded only to be counted. */
export function isFleetIssueListed(issue: IFleetIssueFacts, now: number): boolean {
	return issue.workflow.stage !== 'done' || !issue.updatedAt || now - issue.updatedAt <= FLEET_DONE_WINDOW_MS;
}

export interface IFleetIssueStats {
	readonly open: number;
	/** Of the open ones, how many an agent has. */
	readonly openWithAgent: number;
	readonly needsYou: number;
	readonly working: number;
	/** In how many repositories those agents work. */
	readonly workingPlaces: number;
	/** Open pull requests, not issues. */
	readonly inReview: number;
	readonly checksPassing: number;
	readonly done: number;
	readonly doneBefore: number;
}

export function fleetIssueStats<T extends IFleetIssueFacts>(issues: readonly T[], placeOf: (issue: T) => string | undefined, now: number): IFleetIssueStats {
	let open = 0, openWithAgent = 0, needsYou = 0, working = 0, inReview = 0, checksPassing = 0, done = 0, doneBefore = 0;
	const places = new Set<string>();
	for (const issue of issues) {
		if (issue.workflow.stage === 'done') {
			const age = now - (issue.updatedAt ?? now);
			if (age <= FLEET_DONE_WINDOW_MS) {
				done++;
			} else if (age <= 2 * FLEET_DONE_WINDOW_MS) {
				doneBefore++;
			}
			continue;
		}
		open++;
		if (withAgent(issue)) {
			openWithAgent++;
		}
		if (issue.workflow.group === 'needsYou') {
			needsYou++;
		}
		if (issue.workflow.group === 'working') {
			working++;
			places.add(placeOf(issue) ?? '');
		}
		for (const pr of issue.pullRequests) {
			if (hasOpenPullRequest({ ...issue, pullRequests: [pr] })) {
				inReview++;
				if (pr.snapshot?.checks?.state === 'success') {
					checksPassing++;
				}
			}
		}
	}
	return { open, openWithAgent, needsYou, working, workingPlaces: places.size, inReview, checksPassing, done, doneBefore };
}

export interface IFleetGroupSummary {
	readonly total: number;
	readonly working: number;
	readonly needsYou: number;
	readonly inReview: number;
	/** Has no agent and is not done. */
	readonly idle: number;
}

/** What the right side of a group header says. */
export function fleetGroupSummary(issues: readonly IFleetIssueFacts[]): IFleetGroupSummary {
	const count = (test: (issue: IFleetIssueFacts) => boolean) => issues.filter(test).length;
	return {
		total: issues.length,
		working: count(issue => issue.workflow.group === 'working'),
		needsYou: count(issue => issue.workflow.group === 'needsYou'),
		inReview: count(issue => issue.workflow.group === 'inPr'),
		idle: count(issue => issue.workflow.stage === 'backlog'),
	};
}
