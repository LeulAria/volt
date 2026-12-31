/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketRef, linearIssue, linearIssueSummary, TICKET_COMMENTS, VoltTicketError, VoltTicketProvider, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerActivity, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerGroupingRef, IVoltTrackerIssue, IVoltTrackerIssueChange,
	IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerPullRequest, IVoltTrackerStatus,
	IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/**
 * Linear's limit is on a query's complexity (10,000 points), and a nested connection multiplies
 * by its `first`: 50 issues with 10 labels each stays far below it, 100 would not reliably.
 */
const LINEAR_ISSUES_PAGE = 50;

const STATE_FIELDS = 'id name type color position';
const USER_FIELDS = 'id name displayName avatarUrl';
const ISSUE_FIELDS = `id identifier title url branchName priority priorityLabel estimate dueDate createdAt updatedAt state { ${STATE_FIELDS} } assignee { ${USER_FIELDS} } creator { ${USER_FIELDS} } labels(first: 10) { nodes { id name color } } project { id name } cycle { id number name } parent { identifier title } team { id name key }`;

const ISSUES_QUERY = `query VoltTrackerIssues($first: Int!, $after: String, $orderBy: PaginationOrderBy, $filter: IssueFilter) { issues(first: $first, after: $after, orderBy: $orderBy, filter: $filter) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`;

// The team's states ride along: any of them is where the issue can go next.
const ISSUE_QUERY = `query VoltTrackerIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description creator { name displayName } team { id name key states { nodes { ${STATE_FIELDS} } } } comments(first: ${TICKET_COMMENTS}) { nodes { id body createdAt user { name displayName } } } children(first: 50) { nodes { identifier title state { type } } } attachments(first: 30) { nodes { id title subtitle url sourceType metadata } } history(first: 15) { nodes { id createdAt actor { name displayName } fromState { name } toState { name } } } } }`;

const ISSUE_ID_QUERY = 'query VoltTrackerIssueId($id: String!) { issue(id: $id) { id } }';

/** Linear's own priorities: the number is the id, and 0 means none was set. */
const LINEAR_PRIORITIES: readonly IVoltTrackerPriority[] = [
	{ id: '1', name: 'Urgent', rank: 0 },
	{ id: '2', name: 'High', rank: 1 },
	{ id: '3', name: 'Medium', rank: 2 },
	{ id: '4', name: 'Low', rank: 3 },
	{ id: '0', name: 'No priority' },
];

/** The state types behind each of Volt's four kinds. */
const STATE_TYPES: Record<VoltTicketState, readonly string[]> = {
	open: ['triage', 'backlog', 'unstarted'],
	started: ['started'],
	done: ['completed'],
	canceled: ['canceled', 'duplicate'],
};

const STATE_TYPE_ORDER = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled', 'duplicate'];

function stateCategory(type: unknown): VoltTicketState {
	for (const category of ['started', 'done', 'canceled'] as const) {
		if (STATE_TYPES[category].includes(text(type))) {
			return category;
		}
	}
	return 'open';
}

function status(value: unknown): IVoltTrackerStatus {
	const state = record(value);
	return defined({
		id: text(state.id),
		name: text(state.name) || 'Open',
		category: stateCategory(state.type),
		color: hexColor(state.color),
		position: typeof state.position === 'number' ? state.position : undefined,
	});
}

/** A team's states in board order: by type, then by the place the team gave each. */
function statuses(nodes: unknown): IVoltTrackerStatus[] {
	const order = (item: unknown) => {
		const at = STATE_TYPE_ORDER.indexOf(text(record(item).type));
		return at < 0 ? STATE_TYPE_ORDER.length : at;
	};
	return list(nodes)
		.filter(item => text(record(item).id))
		.sort((a, b) => order(a) - order(b) || (Number(record(a).position) || 0) - (Number(record(b).position) || 0))
		.map(status);
}

function user(value: unknown): IVoltTrackerUser | undefined {
	const person = record(value);
	const id = text(person.id);
	if (!id) {
		return undefined;
	}
	// `displayName` is Linear's short handle, `name` the full name.
	return defined({ id, name: text(person.name) || text(person.displayName), login: text(person.displayName) || undefined, avatarUrl: text(person.avatarUrl) || undefined });
}

function label(value: unknown): IVoltTrackerLabel {
	const item = record(value);
	return defined({ id: text(item.id), name: text(item.name), color: hexColor(item.color) });
}

function priority(issue: Json): IVoltTrackerPriority | undefined {
	if (typeof issue.priority !== 'number') {
		return undefined;
	}
	const known = LINEAR_PRIORITIES.find(item => item.id === String(issue.priority));
	const name = text(issue.priorityLabel) || known?.name;
	return name ? defined({ id: String(issue.priority), name, rank: known?.rank }) : undefined;
}

function cycleName(cycle: Json): string {
	return text(cycle.name) || `Cycle ${text(cycle.number)}`;
}

function trackerIssue(session: ITrackerSession, json: unknown): IVoltTrackerIssue | undefined {
	const base = linearIssueSummary(json);
	if (!base) {
		return undefined;
	}
	const issue = record(json);
	const state = status(issue.state);
	const assignee = user(issue.assignee);
	const team = record(issue.team);
	const project = record(issue.project);
	const cycle = record(issue.cycle);
	const parent = record(issue.parent);
	const groupings: IVoltTrackerGroupingRef[] = [];
	if (text(project.id)) {
		groupings.push({ kind: 'project', id: text(project.id), name: text(project.name) });
	}
	if (text(cycle.id)) {
		groupings.push({ kind: 'cycle', id: text(cycle.id), name: cycleName(cycle) });
	}
	const parentId = text(parent.identifier).toUpperCase();
	return {
		...base,
		// The shared reader knows three kinds; a duplicate is canceled too.
		state: state.category,
		id: text(issue.id),
		connectionId: session.connectionId,
		status: state,
		assigneeUsers: assignee ? [assignee] : [],
		labelItems: list(record(issue.labels).nodes).map(label).filter(item => item.id),
		groupings,
		...defined({ creator: user(issue.creator) }),
		...defined({
			priority: priority(issue),
			container: text(team.id) ? defined({ id: text(team.id), name: text(team.name), key: text(team.key) || undefined }) : undefined,
			parent: parentId ? { label: parentId, title: text(parent.title), ref: { ...base.ref, id: parentId } } : undefined,
			dueAt: time(issue.dueDate),
			createdAt: time(issue.createdAt),
			estimate: typeof issue.estimate === 'number' ? issue.estimate : undefined,
			branchName: text(issue.branchName) || undefined,
		}),
	};
}

/** `#45` or `!12` when the URL is a pull or merge request on GitHub, GitLab or Bitbucket. */
function pullRequestLabel(url: string): string | undefined {
	const match = /^https?:\/\/[^/]+\/.+?\/(pull|pulls|pull-requests|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url);
	return match ? `${match[1] === 'merge_requests' ? '!' : '#'}${match[2]}` : undefined;
}

function pullRequests(attachments: unknown): IVoltTrackerPullRequest[] {
	const out: IVoltTrackerPullRequest[] = [];
	for (const item of list(attachments)) {
		const attachment = record(item);
		const url = text(attachment.url);
		const prLabel = pullRequestLabel(url);
		if (!prLabel || out.some(pr => pr.url === url)) {
			continue;
		}
		// Linear's GitHub and GitLab integrations keep the request's state in the attachment's metadata.
		const metadata = record(attachment.metadata);
		const raw = text(metadata.status).toLowerCase();
		const state = metadata.draft === true && raw === 'open' ? 'draft' : raw === 'open' || raw === 'draft' || raw === 'merged' || raw === 'closed' ? raw : undefined;
		out.push(defined({ url, title: text(attachment.title) || undefined, label: prLabel, state }));
	}
	return out;
}

function activity(history: unknown): IVoltTrackerActivity[] {
	const out: IVoltTrackerActivity[] = [];
	for (const item of list(history)) {
		const entry = record(item);
		const to = text(record(entry.toState).name);
		const at = time(entry.createdAt);
		if (!to || at === undefined) {
			continue;
		}
		const from = text(record(entry.fromState).name);
		const actor = record(entry.actor);
		out.push(defined({ at, actor: text(actor.displayName) || text(actor.name) || undefined, text: from ? `moved this from ${from} to ${to}` : `moved this to ${to}` }));
	}
	return out;
}

/** `YYYY-MM-DD`, which is how Linear keeps a due date (no time, no zone). */
function day(at: number): string {
	return new Date(at).toISOString().slice(0, 10);
}

export class LinearTracker implements ITrackerAdapter {

	readonly provider: VoltTicketProvider = 'linear';

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const data = record(await session.graphql('query VoltTrackerViewer { viewer { id name displayName email avatarUrl } }'));
		const viewer = record(data.viewer);
		const id = text(viewer.id);
		if (!id) {
			throw new VoltTicketError('auth', 'Linear did not say whose key this is.');
		}
		return defined({ id, name: text(viewer.name) || text(viewer.displayName), login: text(viewer.displayName) || undefined, email: text(viewer.email) || undefined, avatarUrl: text(viewer.avatarUrl) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		// A Linear credential belongs to exactly one workspace.
		const data = record(await session.graphql('query VoltTrackerOrganization { organization { id name urlKey logoUrl } }'));
		const organization = record(data.organization);
		const id = text(organization.id);
		if (!id) {
			return [];
		}
		const urlKey = text(organization.urlKey);
		return [defined({ id, name: text(organization.name), url: urlKey ? `https://linear.app/${urlKey}` : undefined, avatarUrl: text(organization.logoUrl) || undefined, raw: urlKey ? { urlKey } : undefined })];
	}

	async containers(session: ITrackerSession, _workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const data = record(await session.graphql(
			'query VoltTrackerTeams($after: String) { organization { id urlKey } teams(first: 50, after: $after) { nodes { id name key description icon color cyclesEnabled } pageInfo { hasNextPage endCursor } } }',
			{ after: cursor ?? null }));
		const organization = record(data.organization);
		const urlKey = text(organization.urlKey);
		const teams = record(data.teams);
		const items = list(teams.nodes).map((item): IVoltTrackerContainer => {
			const team = record(item);
			const key = text(team.key);
			// Every team has projects; cycles are a setting the team turns on.
			const groupingKinds: VoltTrackerGroupingKind[] = team.cyclesEnabled === true ? ['project', 'cycle'] : ['project'];
			return defined({
				id: text(team.id),
				workspaceId: text(organization.id) || undefined,
				name: text(team.name),
				key: key || undefined,
				url: urlKey && key ? `https://linear.app/${urlKey}/team/${key}` : undefined,
				description: text(team.description) || undefined,
				groupingKinds,
				raw: defined({ icon: text(team.icon) || undefined, color: hexColor(team.color) }),
			});
		}).filter(team => team.id);
		const pageInfo = record(teams.pageInfo);
		return defined({ items, cursor: pageInfo.hasNextPage === true ? text(pageInfo.endCursor) || undefined : undefined });
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind === 'cycle') {
			return this.cycles(session, containerId);
		}
		if (kind === 'project') {
			return this.projects(session, containerId);
		}
		return [];
	}

	private async cycles(session: ITrackerSession, teamId: string): Promise<IVoltTrackerGrouping[]> {
		const data = record(await session.graphql(
			'query VoltTrackerCycles($id: String!) { team(id: $id) { cycles(first: 30, orderBy: createdAt) { nodes { id number name startsAt endsAt progress completedAt } } activeCycle { id } } }',
			{ id: teamId }));
		const team = record(data.team);
		const activeId = text(record(team.activeCycle).id);
		const now = Date.now();
		const all = list(record(team.cycles).nodes).map((item): IVoltTrackerGrouping => {
			const cycle = record(item);
			const id = text(cycle.id);
			const startsAt = time(cycle.startsAt);
			const phase = id === activeId ? 'current' : startsAt !== undefined && startsAt > now ? 'upcoming' : 'past';
			return defined({
				kind: 'cycle' as const, id, name: cycleName(cycle), label: text(cycle.number) ? `Cycle ${text(cycle.number)}` : undefined, phase,
				startsAt, endsAt: time(cycle.endsAt), progress: typeof cycle.progress === 'number' ? cycle.progress : undefined,
			});
		}).filter(cycle => cycle.id);
		const byStart = (a: IVoltTrackerGrouping, b: IVoltTrackerGrouping) => (a.startsAt ?? 0) - (b.startsAt ?? 0);
		// What is under way, what comes next in order, then the last few that ended, newest first.
		return [
			...all.filter(cycle => cycle.phase === 'current'),
			...all.filter(cycle => cycle.phase === 'upcoming').sort(byStart),
			...all.filter(cycle => cycle.phase === 'past').sort((a, b) => byStart(b, a)).slice(0, 5),
		];
	}

	private async projects(session: ITrackerSession, teamId: string): Promise<IVoltTrackerGrouping[]> {
		const data = record(await session.graphql(
			'query VoltTrackerProjects($id: String!) { team(id: $id) { projects(first: 50) { nodes { id name state progress startDate targetDate url } } } }',
			{ id: teamId }));
		return list(record(record(data.team).projects).nodes).map((item): IVoltTrackerGrouping => {
			const project = record(item);
			const state = text(project.state);
			const phase = state === 'started' ? 'current' : state === 'planned' || state === 'backlog' ? 'upcoming' : state === 'completed' || state === 'canceled' ? 'past' : undefined;
			return defined({
				kind: 'project' as const, id: text(project.id), name: text(project.name), state: state || undefined, phase,
				startsAt: time(project.startDate), endsAt: time(project.targetDate), progress: typeof project.progress === 'number' ? project.progress : undefined,
				url: text(project.url) || undefined,
			});
		}).filter(project => project.id);
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		// A team picks from its own labels and from the workspace's (those with no team).
		const data = record(await session.graphql(
			`query VoltTrackerTeamMeta($id: String!) { team(id: $id) { states { nodes { ${STATE_FIELDS} } } labels(first: 100) { nodes { id name color } } members(first: 100) { nodes { ${USER_FIELDS} } } } issueLabels(first: 100, filter: { team: { null: true } }) { nodes { id name color } } }`,
			{ id: containerId }));
		const team = record(data.team);
		const labels = new Map<string, IVoltTrackerLabel>();
		for (const item of [...list(record(team.labels).nodes), ...list(record(data.issueLabels).nodes)]) {
			const entry = label(item);
			if (entry.id && !labels.has(entry.id)) {
				labels.set(entry.id, entry);
			}
		}
		return {
			statuses: statuses(record(team.states).nodes),
			labels: [...labels.values()].sort((a, b) => a.name.localeCompare(b.name)),
			members: list(record(team.members).nodes).map(user).filter((member): member is IVoltTrackerUser => !!member),
			priorities: LINEAR_PRIORITIES,
		};
	}

	/** The `IssueFilter` a query comes down to. Public for the tests: it is the whole of the query's meaning. */
	issueFilter(query: IVoltTrackerIssueQuery): Json {
		const filter: Json = {};
		if (query.containerId) {
			filter.team = { id: { eq: query.containerId } };
		}
		if (query.grouping?.kind === 'project' || query.grouping?.kind === 'cycle') {
			filter[query.grouping.kind] = query.grouping.id === null ? { null: true } : { id: { eq: query.grouping.id } };
		}
		// With no team, the list is the user's own work across the workspace.
		const assignee = query.assignee ?? (query.containerId ? undefined : 'me');
		if (assignee === 'me') {
			filter.assignee = { isMe: { eq: true } };
		} else if (assignee === 'none') {
			filter.assignee = { null: true };
		} else if (assignee) {
			filter.assignee = { id: { eq: assignee.id } };
		}
		const types = [...new Set((query.states ?? ['open', 'started']).flatMap(state => STATE_TYPES[state] ?? []))];
		if (types.length) {
			filter.state = { type: { in: types } };
		}
		if (query.labels?.length) {
			filter.labels = { some: { name: { in: [...query.labels] } } };
		}
		if (query.updatedSince !== undefined) {
			filter.updatedAt = { gt: new Date(query.updatedSince).toISOString() };
		}
		const search = query.search?.trim();
		if (search) {
			const or: Json[] = [{ title: { containsIgnoreCase: search } }, { description: { containsIgnoreCase: search } }];
			// `ENG-12` is not text Linear searches for: it is a team's key and a number.
			const identifier = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(search);
			if (identifier) {
				or.push({ number: { eq: Number(identifier[2]) }, team: { key: { eq: identifier[1].toUpperCase() } } });
			}
			filter.or = or;
		}
		return filter;
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const first = Math.max(1, Math.min(query.limit ?? LINEAR_ISSUES_PAGE, LINEAR_ISSUES_PAGE));
		const data = record(await session.graphql(ISSUES_QUERY, {
			first,
			after: query.cursor ?? null,
			// Linear orders by one of two dates only; priority is sorted within the page below.
			orderBy: query.sort === 'created' ? 'createdAt' : 'updatedAt',
			filter: this.issueFilter(query),
		}));
		const issues = record(data.issues);
		const items = list(issues.nodes).map(item => trackerIssue(session, item)).filter((item): item is IVoltTrackerIssue => !!item);
		if (query.sort === 'priority') {
			// Urgent (1) to low (4), then those with none (0).
			const rank = (issue: IVoltTrackerIssue) => issue.priority?.rank ?? Number.MAX_SAFE_INTEGER;
			items.sort((a, b) => rank(a) - rank(b));
		}
		const pageInfo = record(issues.pageInfo);
		return defined({ items, cursor: pageInfo.hasNextPage === true ? text(pageInfo.endCursor) || undefined : undefined });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const data = record(await session.graphql(ISSUE_QUERY, { id: ref.id }));
		const base = trackerIssue(session, data.issue);
		const ticket = linearIssue(data.issue);
		if (!base || !ticket) {
			throw new VoltTicketError('notFound', `Linear has no issue ${ref.id}.`);
		}
		const issue = record(data.issue);
		return {
			...base,
			body: ticket.body,
			...defined({ author: ticket.author }),
			comments: ticket.comments,
			commentCount: ticket.commentCount,
			pullRequests: pullRequests(record(issue.attachments).nodes),
			children: list(record(issue.children).nodes).map(item => {
				const child = record(item);
				const id = text(child.identifier).toUpperCase();
				return { label: id, title: text(child.title), ref: { ...base.ref, id }, state: stateCategory(record(child.state).type) };
			}).filter(child => child.label),
			transitions: statuses(record(record(issue.team).states).nodes),
			activity: activity(record(issue.history).nodes),
		};
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		const input: Json = {};
		if (change.title !== undefined) {
			input.title = change.title;
		}
		if (change.description !== undefined) {
			input.description = change.description;
		}
		if (change.statusId !== undefined) {
			input.stateId = change.statusId;
		}
		if (change.assigneeIds !== undefined) {
			// One assignee per issue in Linear.
			input.assigneeId = change.assigneeIds[0] ?? null;
		}
		if (change.addLabelIds?.length) {
			input.addedLabelIds = [...change.addLabelIds];
		}
		if (change.removeLabelIds?.length) {
			input.removedLabelIds = [...change.removeLabelIds];
		}
		if (change.priorityId !== undefined) {
			input.priority = this.priorityNumber(change.priorityId);
		}
		if (change.grouping) {
			input[this.groupingField(change.grouping.kind)] = change.grouping.id;
		}
		if (change.dueAt !== undefined) {
			input.dueDate = change.dueAt === null ? null : day(change.dueAt);
		}
		if (Object.keys(input).length) {
			const data = record(await session.graphql(
				'mutation VoltTrackerIssueUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
				{ id: ref.id, input }));
			if (record(data.issueUpdate).success !== true) {
				throw new VoltTicketError('failed', `Linear did not change ${ref.id}.`);
			}
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		const issueId = await this.issueId(session, ref);
		const data = record(await session.graphql(
			'mutation VoltTrackerCommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success } }',
			{ input: { issueId, body } }));
		if (record(data.commentCreate).success !== true) {
			throw new VoltTicketError('failed', `Linear did not take the comment on ${ref.id}.`);
		}
	}

	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		const issueId = await this.issueId(session, ref);
		if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(pullRequest.url)) {
			// Linear's own GitHub link follows the pull request's state. It needs the workspace's
			// GitHub integration; without it this fails and a plain link is what Linear can hold.
			try {
				const data = record(await session.graphql(
					'mutation VoltTrackerLinkGitHubPR($issueId: String!, $url: String!) { attachmentLinkGitHubPR(issueId: $issueId, url: $url) { success } }',
					{ issueId, url: pullRequest.url }));
				if (record(data.attachmentLinkGitHubPR).success === true) {
					return;
				}
			} catch {
				// Falls through to the plain link.
			}
		}
		const data = record(await session.graphql(
			'mutation VoltTrackerLinkURL($issueId: String!, $url: String!, $title: String) { attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success } }',
			{ issueId, url: pullRequest.url, title: pullRequest.title ?? null }));
		if (record(data.attachmentLinkURL).success !== true) {
			throw new VoltTicketError('failed', `Linear did not link the pull request to ${ref.id}.`);
		}
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		const input: Json = defined({
			teamId: containerId,
			title: draft.title,
			description: draft.description,
			stateId: draft.statusId,
			assigneeId: draft.assigneeIds?.[0],
			labelIds: draft.labelIds?.length ? [...draft.labelIds] : undefined,
			priority: draft.priorityId !== undefined ? this.priorityNumber(draft.priorityId) : undefined,
		});
		if (draft.grouping) {
			input[this.groupingField(draft.grouping.kind)] = draft.grouping.id;
		}
		if (draft.parent) {
			// Linear takes the parent's UUID; a sub-issue lives in its parent's team.
			input.parentId = draft.parent.id;
		}
		const data = record(await session.graphql(
			'mutation VoltTrackerIssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }',
			{ input }));
		const payload = record(data.issueCreate);
		const created = record(payload.issue);
		const id = text(created.identifier).toUpperCase();
		if (payload.success !== true || !id) {
			throw new VoltTicketError('failed', 'Linear did not create the issue.');
		}
		const scope = /linear\.app\/([^/]+)\/issue\//.exec(text(created.url))?.[1]?.toLowerCase();
		return this.issue(session, { provider: 'linear', host: 'linear.app', ...(scope ? { scope } : {}), id });
	}

	/** Linear moves a deleted issue to its trash, where it can be restored for a while. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		const id = await this.issueId(session, ref);
		const data = record(await session.graphql(
			'mutation VoltTrackerIssueDelete($id: String!) { issueDelete(id: $id) { success } }',
			{ id }));
		if (record(data.issueDelete).success !== true) {
			throw new VoltTicketError('failed', `Linear did not delete ${ref.id}.`);
		}
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		const [own, other] = await Promise.all([this.issueId(session, ref), this.issueId(session, target)]);
		// Linear has "blocks" one way only: being blocked is the other issue blocking this one.
		const input = kind === 'blockedBy'
			? { issueId: other, relatedIssueId: own, type: 'blocks' }
			: { issueId: own, relatedIssueId: other, type: kind === 'blocks' ? 'blocks' : kind === 'duplicates' ? 'duplicate' : 'related' };
		const data = record(await session.graphql(
			'mutation VoltTrackerIssueRelationCreate($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }',
			{ input }));
		if (record(data.issueRelationCreate).success !== true) {
			throw new VoltTicketError('failed', `Linear did not relate ${ref.id} to ${target.id}.`);
		}
	}

	/** Mutations that attach to an issue want its UUID, not `ENG-12`. */
	private async issueId(session: ITrackerSession, ref: IVoltTicketRef): Promise<string> {
		const data = record(await session.graphql(ISSUE_ID_QUERY, { id: ref.id }));
		const id = text(record(data.issue).id);
		if (!id) {
			throw new VoltTicketError('notFound', `Linear has no issue ${ref.id}.`);
		}
		return id;
	}

	private priorityNumber(priorityId: string | null): number {
		if (priorityId === null) {
			return 0;
		}
		const value = Number(priorityId);
		if (!Number.isInteger(value) || value < 0 || value > 4) {
			throw new VoltTicketError('unsupported', `Linear has no priority "${priorityId}".`);
		}
		return value;
	}

	private groupingField(kind: VoltTrackerGroupingKind): 'projectId' | 'cycleId' {
		if (kind === 'project') {
			return 'projectId';
		}
		if (kind === 'cycle') {
			return 'cycleId';
		}
		throw new VoltTicketError('unsupported', `Linear issues have no ${kind}.`);
	}
}
