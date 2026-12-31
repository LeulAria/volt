/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { VOLT_TICKET_PROVIDER_LABELS, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerContainerMeta, IVoltTrackerUser, VoltTrackerGroupingKind } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IFleetIssue, issuePlace, modelName, stageName } from './agentFleetIssueModel.js';

/**
 * Every way the Issues tab can be filtered, one facet each: what the issues' trackers say (status,
 * author, labels, milestone, sprint, cycle, epic, component, due date and the rest, each only when a
 * tracker fills it) and what Volt knows (the agent on it, stalled work, the pull request, its checks,
 * the model, the machine, the branch). One definition per facet gives the menu its values and
 * counts, the chips their words, the search its `key:value` terms, and the list its matching.
 */

/** A value of a facet. `''` is the facet's "none" ("No label", "No assignee"). */
export interface IFleetFacetOption {
	readonly id: string;
	readonly label: string;
	readonly icon?: ThemeIcon | (() => HTMLElement);
	readonly description?: string;
	readonly subtitle?: string;
	/** Issues that have it, among those read (filters aside). */
	readonly count: number;
}

export type FleetFacetGroup = 'quick' | 'volt' | 'tracker';

export interface IFleetFacet {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly group: FleetFacetGroup;
	/** Words a search term can start with: `label:bug`, `author:me`, `milestone:"v1.2"`. */
	readonly aliases: readonly string[];
	readonly options: readonly IFleetFacetOption[];
	/** The values this issue has (option ids); `['']` when it has none. */
	values(issue: IFleetIssue): readonly string[];
}

/** What the facets read beyond the issues themselves. */
export interface IFleetFacetContext {
	readonly now: number;
	readonly connections: readonly { readonly id: string; readonly provider: VoltTicketProvider; readonly label: string; readonly subtitle?: string; readonly icon: () => HTMLElement }[];
	connectionOf(issue: IFleetIssue): string | undefined;
	/** The labels, people, statuses and priorities the tracker said it has (read before; never fetched here). */
	knownMeta(issue: IFleetIssue): IVoltTrackerContainerMeta | undefined;
	machineOf(issue: IFleetIssue): string | undefined;
	/** The user's own account names, for `me`. */
	readonly me: readonly string[];
	/** Values picked before, kept in the menu when no issue has them any more. */
	readonly picked: Readonly<Record<string, readonly string[]>>;
	readonly placeName: (id: string) => string | undefined;
	readonly icons: {
		person(user: IVoltTrackerUser, issue: IFleetIssue): HTMLElement;
		label(color: string | undefined): HTMLElement;
		priority(rank: number | undefined, name: string | undefined): HTMLElement;
		status(category: string, name: string): HTMLElement;
		stage(stage: IFleetIssue['workflow']['stage']): HTMLElement;
		folder(): HTMLElement;
		tracker(provider: VoltTicketProvider): HTMLElement;
	};
}

const DAY = 24 * 60 * 60 * 1000;
/** A chat that has not moved for this long, on an issue not done, is stalled. */
export const FLEET_STALLED_AFTER_MS = DAY;

const GROUPING_WORDS: Record<VoltTrackerGroupingKind, { readonly label: string; readonly none: string; readonly icon: ThemeIcon; readonly aliases: readonly string[] }> = {
	milestone: { label: localize('voltFacets.milestone', "Milestone"), none: localize('voltFacets.noMilestone', "No milestone"), icon: Codicon.milestone, aliases: ['milestone'] },
	sprint: { label: localize('voltFacets.sprint', "Sprint"), none: localize('voltFacets.noSprint', "No sprint"), icon: Codicon.history, aliases: ['sprint'] },
	cycle: { label: localize('voltFacets.cycle', "Cycle"), none: localize('voltFacets.noCycle', "No cycle"), icon: Codicon.sync, aliases: ['cycle'] },
	iteration: { label: localize('voltFacets.iteration', "Iteration"), none: localize('voltFacets.noIteration', "No iteration"), icon: Codicon.sync, aliases: ['iteration'] },
	epic: { label: localize('voltFacets.epic', "Epic"), none: localize('voltFacets.noEpic', "No epic"), icon: Codicon.symbolEvent, aliases: ['epic'] },
	project: { label: localize('voltFacets.project', "Project"), none: localize('voltFacets.noProject', "No project"), icon: Codicon.project, aliases: ['project'] },
	list: { label: localize('voltFacets.list', "List"), none: localize('voltFacets.noList', "No list"), icon: Codicon.listFlat, aliases: ['list'] },
};

function lower(value: string): string {
	return value.trim().toLowerCase();
}

/** When the issue last changed, in buckets: today, this week, this month, older. */
function ageBucket(at: number | undefined, now: number): string {
	if (!at) {
		return '';
	}
	const age = now - at;
	return age < DAY ? 'day' : age < 7 * DAY ? 'week' : age < 30 * DAY ? 'month' : 'older';
}

function ageOptions(): readonly { readonly id: string; readonly label: string }[] {
	return [
		{ id: 'day', label: localize('voltFacets.age.day', "Last 24 hours") },
		{ id: 'week', label: localize('voltFacets.age.week', "Last 7 days") },
		{ id: 'month', label: localize('voltFacets.age.month', "Last 30 days") },
		{ id: 'older', label: localize('voltFacets.age.older', "Older") },
	];
}

/** The newest moment anything happened on the issue: the tracker's update or a chat's. */
function lastActivity(issue: IFleetIssue): number {
	return Math.max(issue.updatedAt ?? 0, ...issue.chats.map(chat => chat.updatedAt));
}

/** What Volt says about the agents on an issue; several can hold at once. */
export function agentStates(issue: IFleetIssue, now: number): string[] {
	const states: string[] = [];
	const { workflow, chats } = issue;
	const running = chats.some(chat => chat.status === 'running');
	if (!chats.length) {
		states.push('none');
	}
	if (running) {
		states.push('working');
	}
	if (workflow.group === 'needsYou') {
		states.push('needsYou');
	}
	if (workflow.wait === 'review') {
		states.push('review');
	}
	if (workflow.wait === 'stopped') {
		states.push('stopped');
	}
	if (chats.length && !running && workflow.stage !== 'done' && workflow.wait !== 'review' && now - Math.max(...chats.map(chat => chat.updatedAt)) > FLEET_STALLED_AFTER_MS) {
		states.push('stalled');
	}
	if (workflow.wait === 'checksFailed' || workflow.wait === 'conflicts' || workflow.wait === 'changesRequested') {
		states.push('blocked');
	}
	if (workflow.wait === 'mergeable') {
		states.push('mergeable');
	}
	if (chats.length && workflow.stage === 'done') {
		states.push('done');
	}
	return states;
}

interface IFacetSpec {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly group: FleetFacetGroup;
	readonly aliases: readonly string[];
	values(issue: IFleetIssue): readonly string[];
	/** The fixed values, in order (state, due date). Without them the values found are listed. */
	readonly fixed?: readonly { readonly id: string; readonly label: string; readonly icon?: ThemeIcon | (() => HTMLElement) }[];
	/** How a value found reads, and its icon. */
	describe?(id: string, issue: IFleetIssue): Omit<IFleetFacetOption, 'id' | 'count'>;
	/** Values the tracker has that no issue shows yet (all of a repository's labels). */
	known?(issues: readonly IFleetIssue[]): readonly Omit<IFleetFacetOption, 'count'>[];
	/** The "none" value's words; without it, issues lacking the field are not offered as a value. */
	readonly none?: string;
	readonly sort?: (a: IFleetFacetOption, b: IFleetFacetOption) => number;
	/** Listed even when no issue has it (the facet always applies). */
	readonly always?: boolean;
}

/**
 * The facets for these issues, each with its values and counts. A facet no issue has a value for
 * (no milestones anywhere) is left out, unless something in it is picked.
 */
export function buildFleetFacets(issues: readonly IFleetIssue[], ctx: IFleetFacetContext): IFleetFacet[] {
	const { now, icons } = ctx;
	const name = (user: IVoltTrackerUser) => user.name || user.login || user.id;
	const providers = new Set(issues.map(issue => issue.ref.provider));
	const onlyJira = providers.size === 1 && providers.has('jira');

	const specs: IFacetSpec[] = [
		// Volt's own
		{
			id: 'agent', label: localize('voltFacets.agent', "Agent"), icon: Codicon.hubot, group: 'volt', aliases: ['agent', 'is', 'has'], always: true,
			values: issue => agentStates(issue, now),
			fixed: [
				{ id: 'none', label: localize('voltFacets.agent.none', "No agent yet"), icon: Codicon.circleSlash },
				{ id: 'working', label: localize('voltFacets.agent.working', "Working"), icon: Codicon.pulse },
				{ id: 'needsYou', label: localize('voltFacets.agent.needsYou', "Needs you"), icon: Codicon.bell },
				{ id: 'review', label: localize('voltFacets.agent.review', "Ready for review"), icon: Codicon.eye },
				{ id: 'stalled', label: localize('voltFacets.agent.stalled', "Stalled for a day or more"), icon: Codicon.watch },
				{ id: 'stopped', label: localize('voltFacets.agent.stopped', "Stopped"), icon: Codicon.debugStop },
				{ id: 'blocked', label: localize('voltFacets.agent.blocked', "Blocked: checks, conflicts or changes asked"), icon: Codicon.warning },
				{ id: 'mergeable', label: localize('voltFacets.agent.mergeable', "Ready to merge"), icon: Codicon.gitMerge },
				{ id: 'done', label: localize('voltFacets.agent.done', "Done"), icon: Codicon.passFilled },
			],
		},
		{
			id: 'step', label: localize('voltFacets.step', "Step"), icon: Codicon.listOrdered, group: 'volt', aliases: ['step', 'stage'], always: true,
			values: issue => [issue.workflow.stage],
			fixed: (['backlog', 'agent', 'test', 'review', 'pr', 'done'] as const).map(stage => ({ id: stage, label: stageName(stage), icon: () => icons.stage(stage) })),
		},
		{
			id: 'pr', label: localize('voltFacets.pr', "Pull request"), icon: Codicon.gitPullRequest, group: 'volt', aliases: ['pr', 'pull'], always: true,
			values: issue => issue.pullRequests.length ? [...new Set(issue.pullRequests.map(link => link.snapshot?.state ?? 'open'))] : [''],
			none: localize('voltFacets.pr.none', "No pull request"),
			fixed: [
				{ id: 'open', label: localize('voltFacets.pr.open', "Open"), icon: Codicon.gitPullRequest },
				{ id: 'draft', label: localize('voltFacets.pr.draft', "Draft"), icon: Codicon.gitPullRequestDraft },
				{ id: 'merged', label: localize('voltFacets.pr.merged', "Merged"), icon: Codicon.gitMerge },
				{ id: 'closed', label: localize('voltFacets.pr.closed', "Closed"), icon: Codicon.gitPullRequestClosed },
			],
		},
		{
			id: 'checks', label: localize('voltFacets.checks', "Checks"), icon: Codicon.checklist, group: 'volt', aliases: ['checks', 'ci'],
			values: issue => {
				const states = issue.pullRequests.map(link => link.snapshot?.checks.state as string | undefined).filter((state): state is string => !!state && state !== 'none');
				return states.length ? [...new Set(states)] : [''];
			},
			fixed: [
				{ id: 'success', label: localize('voltFacets.checks.success', "Passing"), icon: Codicon.passFilled },
				{ id: 'failure', label: localize('voltFacets.checks.failure', "Failing"), icon: Codicon.error },
				{ id: 'pending', label: localize('voltFacets.checks.pending', "Running"), icon: Codicon.loading },
			],
		},
		{
			id: 'model', label: localize('voltFacets.model', "Model"), icon: Codicon.sparkle, group: 'volt', aliases: ['model'],
			values: issue => {
				const models = issue.chats.map(chat => modelName(chat.model)).filter((model): model is string => !!model);
				return models.length ? [...new Set(models)] : [''];
			},
			describe: id => ({ label: id }),
		},
		{
			id: 'machine', label: localize('voltFacets.machine', "Machine"), icon: Codicon.vm, group: 'volt', aliases: ['machine', 'on'],
			values: issue => issue.chats.length ? [ctx.machineOf(issue) ?? 'local'] : [''],
			describe: id => id === 'local' ? { label: localize('voltFacets.machine.local', "This computer"), icon: Codicon.deviceDesktop } : { label: id, icon: Codicon.vm },
		},
		{
			id: 'branch', label: localize('voltFacets.branch', "Branch"), icon: Codicon.gitBranch, group: 'volt', aliases: ['branch', 'head'],
			values: issue => {
				const branches = issue.chats.map(chat => chat.worktreeBranch).filter((branch): branch is string => !!branch);
				return branches.length ? [...new Set(branches)] : [''];
			},
			describe: id => ({ label: id }),
		},

		// The trackers'
		{
			// Always listed: "from Jira" or "from GitHub" is the first thing asked of a list of issues.
			id: 'trackers', label: localize('voltFacets.platform', "Platform"), icon: Codicon.issues, group: 'tracker', aliases: ['platform', 'tracker', 'provider', 'source', 'from'], always: true,
			values: issue => [ctx.connectionOf(issue) ?? ''],
			fixed: ctx.connections.map(connection => ({ id: connection.id, label: connection.label, icon: connection.icon })),
			describe: id => {
				const connection = ctx.connections.find(item => item.id === id);
				return { label: connection?.label ?? id, ...(connection?.subtitle ? { subtitle: connection.subtitle } : {}) };
			},
		},
		{
			id: 'places', label: localize('voltFacets.repository', "Repository"), icon: Codicon.repo, group: 'tracker', aliases: ['repo', 'repository', 'team', 'board', 'in'],
			values: issue => [issuePlace(issue)?.id ?? ''],
			describe: (id, issue) => {
				const place = issuePlace(issue);
				const provider = id.startsWith('project:') ? undefined : issue.ref.provider;
				return { label: place?.label ?? ctx.placeName(id) ?? id, icon: () => provider ? icons.tracker(provider) : icons.folder() };
			},
		},
		{
			id: 'state', label: localize('voltFacets.state', "State"), icon: Codicon.issues, group: 'tracker', aliases: ['state', 'is'], always: true,
			values: issue => [issue.state === 'canceled' ? 'done' : issue.state],
			fixed: [
				{ id: 'open', label: localize('voltFacets.state.open', "Open"), icon: () => icons.status('open', '') },
				{ id: 'started', label: localize('voltFacets.state.started', "In progress"), icon: () => icons.status('started', '') },
				{ id: 'done', label: localize('voltFacets.state.done', "Closed"), icon: () => icons.status('done', '') },
			],
		},
		{
			id: 'status', label: localize('voltFacets.status', "Status"), icon: Codicon.circleLarge, group: 'tracker', aliases: ['status', 'column'],
			values: issue => [lower(issue.tracker?.status.name ?? issue.stateName)],
			describe: (_id, issue) => ({
				label: issue.tracker?.status.name ?? issue.stateName,
				icon: () => icons.status(issue.tracker?.status.category ?? issue.state, issue.tracker?.status.name ?? issue.stateName),
			}),
			known: list => uniqueMeta(list, ctx, meta => meta.statuses.map(status => ({ id: lower(status.name), label: status.name, icon: () => icons.status(status.category, status.name) }))),
		},
		{
			id: 'creator', label: onlyJira ? localize('voltFacets.reporter', "Reporter") : localize('voltFacets.author', "Author"), icon: Codicon.person, group: 'tracker', aliases: ['author', 'creator', 'reporter', 'by', 'opened-by'],
			values: issue => issue.tracker?.creator ? [lower(name(issue.tracker.creator))] : [],
			describe: (_id, issue) => ({ label: name(issue.tracker!.creator!), icon: () => icons.person(issue.tracker!.creator!, issue), ...(issue.tracker!.creator!.login && issue.tracker!.creator!.login !== name(issue.tracker!.creator!) ? { description: issue.tracker!.creator!.login } : {}) }),
		},
		{
			id: 'assignees', label: localize('voltFacets.assignee', "Assignee"), icon: Codicon.account, group: 'tracker', aliases: ['assignee', 'assigned', 'owner'], always: true,
			values: issue => issue.assignees.length ? issue.assignees.map(lower) : [''],
			none: localize('voltFacets.assignee.none', "No assignee"),
			describe: (id, issue) => {
				const user = issue.tracker?.assigneeUsers.find(item => lower(name(item)) === id || lower(item.login ?? '') === id);
				const label = user ? name(user) : issue.assignees.find(item => lower(item) === id) ?? id;
				return { label, icon: () => icons.person(user ?? { id, name: label, login: label }, issue) };
			},
			known: list => uniqueMeta(list, ctx, (meta, issue) => meta.members.map(member => ({ id: lower(name(member)), label: name(member), icon: () => icons.person(member, issue) }))),
		},
		{
			id: 'labels', label: localize('voltFacets.label', "Label"), icon: Codicon.tag, group: 'tracker', aliases: ['label', 'tag'],
			values: issue => {
				const labels = issue.tracker?.labelItems.map(item => item.name) ?? issue.labels;
				return labels.length ? labels.map(lower) : [''];
			},
			none: localize('voltFacets.label.none', "No label"),
			describe: (id, issue) => {
				const label = issue.tracker?.labelItems.find(item => lower(item.name) === id);
				return { label: label?.name ?? issue.labels.find(item => lower(item) === id) ?? id, icon: () => icons.label(label?.color) };
			},
			known: list => uniqueMeta(list, ctx, meta => meta.labels.map(label => ({ id: lower(label.name), label: label.name, icon: () => icons.label(label.color) }))),
		},
		{
			id: 'priorities', label: localize('voltFacets.priority', "Priority"), icon: Codicon.flame, group: 'tracker', aliases: ['priority', 'p'], always: true,
			values: issue => issue.priority?.rank !== undefined ? [lower(issue.priority.name)] : [''],
			none: localize('voltFacets.priority.none', "No priority"),
			describe: (_id, issue) => ({ label: issue.priority!.name, icon: () => icons.priority(issue.priority!.rank, issue.priority!.name) }),
			sort: (a, b) => (a.id ? rankOf(a, issues) : 99) - (b.id ? rankOf(b, issues) : 99),
		},
		{
			id: 'type', label: localize('voltFacets.type', "Type"), icon: Codicon.symbolClass, group: 'tracker', aliases: ['type', 'kind'],
			values: issue => issue.tracker?.type ? [lower(issue.tracker.type)] : [],
			describe: (_id, issue) => ({ label: issue.tracker!.type! }),
		},
		...(Object.keys(GROUPING_WORDS) as VoltTrackerGroupingKind[]).map((kind): IFacetSpec => ({
			id: `grouping:${kind}`, label: GROUPING_WORDS[kind].label, icon: GROUPING_WORDS[kind].icon, group: 'tracker', aliases: GROUPING_WORDS[kind].aliases,
			values: issue => {
				if (!issue.tracker) {
					return [];
				}
				const names = issue.tracker.groupings.filter(grouping => grouping.kind === kind).map(grouping => lower(grouping.name));
				return names.length ? names : [''];
			},
			none: GROUPING_WORDS[kind].none,
			describe: (id, issue) => ({ label: issue.tracker?.groupings.find(grouping => grouping.kind === kind && lower(grouping.name) === id)?.name ?? id }),
		})),
		{
			id: 'components', label: localize('voltFacets.component', "Component"), icon: Codicon.symbolModule, group: 'tracker', aliases: ['component'],
			values: issue => issue.tracker?.components?.length ? issue.tracker.components.map(lower) : issue.tracker?.connectionId.startsWith('jira:') ? [''] : [],
			none: localize('voltFacets.component.none', "No component"),
			describe: (id, issue) => ({ label: issue.tracker?.components?.find(item => lower(item) === id) ?? id }),
		},
		{
			id: 'fixVersions', label: localize('voltFacets.fixVersion', "Fix version"), icon: Codicon.versions, group: 'tracker', aliases: ['fixversion', 'version', 'release'],
			values: issue => issue.tracker?.fixVersions?.length ? issue.tracker.fixVersions.map(lower) : issue.tracker?.connectionId.startsWith('jira:') ? [''] : [],
			none: localize('voltFacets.fixVersion.none', "No fix version"),
			describe: (id, issue) => ({ label: issue.tracker?.fixVersions?.find(item => lower(item) === id) ?? id }),
		},
		{
			id: 'parent', label: localize('voltFacets.parent', "Parent"), icon: Codicon.typeHierarchySuper, group: 'tracker', aliases: ['parent'],
			values: issue => issue.tracker ? [issue.tracker.parent ? lower(issue.tracker.parent.label) : ''] : [],
			none: localize('voltFacets.parent.none', "No parent"),
			describe: (_id, issue) => ({ label: issue.tracker!.parent!.label, description: issue.tracker!.parent!.title }),
		},
		{
			id: 'due', label: localize('voltFacets.due', "Due date"), icon: Codicon.calendar, group: 'tracker', aliases: ['due'],
			values: issue => {
				const due = issue.tracker?.dueAt;
				if (!issue.tracker) {
					return [];
				}
				return [!due ? '' : due < now - DAY && issue.workflow.stage !== 'done' ? 'overdue' : due < now + 7 * DAY ? 'week' : 'later'];
			},
			none: localize('voltFacets.due.none', "No due date"),
			fixed: [
				{ id: 'overdue', label: localize('voltFacets.due.overdue', "Overdue"), icon: Codicon.warning },
				{ id: 'week', label: localize('voltFacets.due.week', "Due within 7 days") },
				{ id: 'later', label: localize('voltFacets.due.later', "Due later") },
			],
		},
		{
			id: 'estimate', label: localize('voltFacets.estimate', "Estimate"), icon: Codicon.dashboard, group: 'tracker', aliases: ['estimate', 'points', 'weight'],
			values: issue => issue.tracker ? [issue.tracker.estimate === undefined ? '' : String(issue.tracker.estimate)] : [],
			none: localize('voltFacets.estimate.none', "No estimate"),
			describe: id => ({ label: id }),
			sort: (a, b) => (a.id === '' ? Infinity : Number(a.id)) - (b.id === '' ? Infinity : Number(b.id)),
		},
		{
			id: 'comments', label: localize('voltFacets.comments', "Comments"), icon: Codicon.comment, group: 'tracker', aliases: ['comments'],
			values: issue => issue.tracker?.commentCount === undefined ? [] : [issue.tracker.commentCount ? 'some' : 'none'],
			fixed: [
				{ id: 'some', label: localize('voltFacets.comments.some', "Has comments") },
				{ id: 'none', label: localize('voltFacets.comments.none', "No comments") },
			],
		},
		{
			id: 'updated', label: localize('voltFacets.updated', "Updated"), icon: Codicon.history, group: 'tracker', aliases: ['updated', 'active'],
			values: issue => [ageBucket(lastActivity(issue), now)],
			fixed: ageOptions(),
		},
		{
			id: 'created', label: localize('voltFacets.created', "Created"), icon: Codicon.add, group: 'tracker', aliases: ['created', 'opened'],
			values: issue => issue.tracker?.createdAt ? [ageBucket(issue.tracker.createdAt, now)] : [],
			fixed: ageOptions(),
		},
	];

	return specs.flatMap(spec => facetFrom(spec, issues, ctx));
}

function rankOf(option: IFleetFacetOption, issues: readonly IFleetIssue[]): number {
	return issues.find(issue => issue.priority && lower(issue.priority.name) === option.id)?.priority?.rank ?? 98;
}

/** Each container's known values once, keyed by id. */
function uniqueMeta(issues: readonly IFleetIssue[], ctx: IFleetFacetContext, read: (meta: IVoltTrackerContainerMeta, issue: IFleetIssue) => readonly Omit<IFleetFacetOption, 'count'>[]): Omit<IFleetFacetOption, 'count'>[] {
	const seen = new Set<IVoltTrackerContainerMeta>();
	const out = new Map<string, Omit<IFleetFacetOption, 'count'>>();
	for (const issue of issues) {
		const meta = ctx.knownMeta(issue);
		if (!meta || seen.has(meta)) {
			continue;
		}
		seen.add(meta);
		for (const option of read(meta, issue)) {
			if (option.id && !out.has(option.id)) {
				out.set(option.id, option);
			}
		}
	}
	return [...out.values()];
}

function facetFrom(spec: IFacetSpec, issues: readonly IFleetIssue[], ctx: IFleetFacetContext): IFleetFacet[] {
	const counts = new Map<string, number>();
	const example = new Map<string, IFleetIssue>();
	for (const issue of issues) {
		for (const value of new Set(spec.values(issue))) {
			counts.set(value, (counts.get(value) ?? 0) + 1);
			if (!example.has(value)) {
				example.set(value, issue);
			}
		}
	}
	const picked = ctx.picked[spec.id] ?? [];
	const hasValue = [...counts.keys()].some(id => id !== '');
	if (!spec.always && !hasValue && !picked.length) {
		return [];
	}
	const options = new Map<string, IFleetFacetOption>();
	const add = (option: Omit<IFleetFacetOption, 'count'>) => {
		if (!options.has(option.id)) {
			options.set(option.id, { ...option, count: counts.get(option.id) ?? 0 });
		}
	};
	if (spec.fixed) {
		for (const option of spec.fixed) {
			add(option);
		}
	}
	for (const id of counts.keys()) {
		if (id === '' || options.has(id)) {
			continue;
		}
		const issue = example.get(id)!;
		add({ id, ...(spec.describe ? spec.describe(id, issue) : { label: id }) });
	}
	for (const option of spec.known?.(issues) ?? []) {
		add(option);
	}
	for (const id of picked) {
		if (id && !options.has(id)) {
			add({ id, label: ctx.placeName(id) ?? id });
		}
	}
	const found = [...options.values()];
	// Fixed values keep their order; the rest go by how many issues have them, then by name.
	if (!spec.fixed) {
		found.sort(spec.sort ?? ((a, b) => b.count - a.count || a.label.localeCompare(b.label)));
	}
	if (spec.none && (counts.has('') || picked.includes(''))) {
		found.push({ id: '', label: spec.none, icon: Codicon.circleSlash, count: counts.get('') ?? 0 });
	}
	return [{ id: spec.id, label: spec.label, icon: spec.icon, group: spec.group, aliases: spec.aliases, options: found, values: spec.values }];
}

//#region Matching

/** Whether the issue has one of the picked values of every facet with something picked. */
export function matchesFleetFacets(issue: IFleetIssue, facets: readonly IFleetFacet[], picked: Readonly<Record<string, readonly string[]>>): boolean {
	for (const facet of facets) {
		const wanted = picked[facet.id];
		if (!wanted?.length) {
			continue;
		}
		const has = facet.values(issue);
		if (!wanted.some(value => has.includes(value) || (value === '' && !has.length))) {
			return false;
		}
	}
	return true;
}

/** A `key:value` term of the search: `label:bug`, `-author:me`, `milestone:"v1 beta"`, `no:assignee`. */
export interface IFleetSearchTerm {
	readonly key: string;
	readonly value: string;
	readonly negate: boolean;
}

/** Splits a search into terms and the free text left over. Quotes keep spaces in a value. */
export function parseFleetSearch(query: string): { readonly text: string; readonly terms: readonly IFleetSearchTerm[] } {
	const terms: IFleetSearchTerm[] = [];
	const rest: string[] = [];
	const pattern = /(-?)([a-z][a-z-]*):("([^"]*)"?|\S*)|"([^"]*)"?|(\S+)/gi;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(query))) {
		if (match[2] !== undefined) {
			const value = match[4] ?? match[3] ?? '';
			terms.push({ key: match[2].toLowerCase(), value: value.toLowerCase(), negate: match[1] === '-' });
		} else {
			rest.push((match[5] ?? match[6] ?? '').toLowerCase());
		}
	}
	return { text: rest.filter(Boolean).join(' '), terms };
}

/** The facet a term's key names: its alias, its id, or a word of its label. */
export function facetForKey(key: string, facets: readonly IFleetFacet[]): readonly IFleetFacet[] {
	return facets.filter(facet => facet.aliases.includes(key) || facet.id.toLowerCase() === key || facet.label.toLowerCase().replace(/\s+/g, '') === key);
}

/** Whether the issue passes a term. `me` is the user; `none` (or `no:<facet>`) is the facet's empty value. */
export function matchesFleetTerm(issue: IFleetIssue, term: IFleetSearchTerm, facets: readonly IFleetFacet[], me: readonly string[]): boolean {
	const key = term.key === 'no' ? term.value : term.key;
	const value = term.key === 'no' ? 'none' : term.value;
	const candidates = facetForKey(key, facets);
	if (!candidates.length) {
		// An unknown key is plain text: "fix:login" still finds "fix: login".
		return fleetSearchText(issue).includes(`${term.key}:${term.value}`) !== term.negate;
	}
	const hit = candidates.some(facet => {
		const values = facet.values(issue);
		if (value === 'none' || value === '') {
			return !values.length || values.includes('');
		}
		const words = value === 'me' ? me.map(lower) : [value];
		return values.some(id => {
			if (!id) {
				return false;
			}
			const label = lower(facet.options.find(option => option.id === id)?.label ?? id);
			return words.some(word => id === word || label === word || label.includes(word) || id.includes(word));
		});
	});
	return hit !== term.negate;
}

/** Every attribute of an issue as one lower-case string, for the free-text search. */
export function fleetSearchText(issue: IFleetIssue): string {
	const tracker = issue.tracker;
	return [
		issue.label, issue.title, issue.url, issue.stateName, stageName(issue.workflow.stage), issue.projectName,
		VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider], issue.ref.scope, issuePlace(issue)?.label,
		...issue.labels, ...issue.assignees, issue.priority?.name,
		tracker?.type, tracker?.creator?.name, tracker?.creator?.login, tracker?.branchName, tracker?.parent?.label, tracker?.parent?.title,
		...(tracker?.assigneeUsers.map(user => user.login) ?? []), ...(tracker?.groupings.map(grouping => grouping.name) ?? []),
		...(tracker?.components ?? []), ...(tracker?.fixVersions ?? []),
		...issue.chats.flatMap(chat => [chat.title, chat.worktreeBranch, modelName(chat.model)]),
		...issue.pullRequests.flatMap(link => [`#${link.number}`, link.snapshot?.title, link.url]),
	].filter(Boolean).join('\n').toLowerCase();
}

//#endregion
