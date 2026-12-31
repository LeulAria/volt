/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, ticketLabel, ticketUrl, VoltTicketError, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerGroupingRef, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPullRequest, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace,
	VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

const HOST = 'app.shortcut.com';
/** Teams, workflows, members, epics and iterations change rarely, and most reads need them to put names on ids. */
const NAMES_MAX_AGE = 60_000;
/** Finished iterations a team shows besides the ones under way and to come. */
const PAST_ITERATIONS = 5;

/** Shortcut's own types of workflow state, by what they come down to. It has none for "canceled". */
const STATE_TYPES: Record<VoltTicketState, readonly string[]> = { open: ['backlog', 'unstarted'], started: ['started'], done: ['done'], canceled: [] };

const VERBS: Record<VoltTrackerRelationKind, string> = { blocks: 'blocks', blockedBy: 'blocks', relates: 'relates to', duplicates: 'duplicates' };

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;
const sameUrl = (a: string, b: string): boolean => a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase();
const place = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/** Shortcut numbers stories, epics, iterations and workflow states: nothing else goes into a path or a body as an id. */
function numericId(value: string, what: string): number {
	if (!/^\d{1,15}$/.test(value)) {
		throw new VoltTicketError('failed', `"${value}" is not a Shortcut ${what} id.`);
	}
	return Number(value);
}

function storyPath(ref: IVoltTicketRef): string {
	return `/stories/${numericId(ref.id, 'story')}`;
}

function user(json: unknown): IVoltTrackerUser | undefined {
	const member = record(json);
	const profile = record(member.profile);
	const id = text(member.id);
	return id ? defined({
		id,
		name: text(profile.name) || text(profile.mention_name) || id,
		login: text(profile.mention_name) || undefined,
		avatarUrl: text(record(profile.display_icon).url) || undefined,
	}) : undefined;
}

function label(json: unknown): IVoltTrackerLabel | undefined {
	const item = record(json);
	const id = text(item.id);
	const name = text(item.name);
	return id && name ? defined({ id, name, color: hexColor(item.color) }) : undefined;
}

/** A pull or merge request behind an external link, when the link is one. */
function linkedPullRequest(url: string): IVoltTrackerPullRequest | undefined {
	const match = /^https?:\/\/[^/\s]+\/.+?\/(pull|pulls|merge_requests|pull-requests)\/(\d+)(?:[/?#].*)?$/i.exec(url.trim());
	return match ? { url: url.trim(), label: `${match[1].toLowerCase() === 'merge_requests' ? '!' : '#'}${match[2]}` } : undefined;
}

/** A pull request one of Shortcut's own integrations recorded. */
function recordedPullRequest(json: unknown): IVoltTrackerPullRequest | undefined {
	const item = record(json);
	const url = text(item.url);
	if (!url) {
		return undefined;
	}
	const number = text(item.number);
	return defined({
		url,
		title: text(item.title) || undefined,
		label: linkedPullRequest(url)?.label ?? (number ? `#${number}` : undefined),
		state: item.merged === true ? 'merged' as const : item.closed === true ? 'closed' as const : item.draft === true ? 'draft' as const : 'open' as const,
	});
}

function pullRequests(story: Json): IVoltTrackerPullRequest[] {
	const found: IVoltTrackerPullRequest[] = [];
	// The recorded ones first: they know their title and state.
	for (const item of [...list(story.pull_requests).map(recordedPullRequest), ...list(story.external_links).map(link => linkedPullRequest(text(link)))]) {
		if (item && !found.some(other => sameUrl(other.url, item.url))) {
			found.push(item);
		}
	}
	return found;
}

interface IWorkflow {
	readonly id: string;
	readonly defaultStateId: string;
	readonly states: readonly IVoltTrackerStatus[];
}

/** What puts names on the ids a story carries. */
interface INames {
	readonly statuses: ReadonlyMap<string, IVoltTrackerStatus>;
	readonly users: ReadonlyMap<string, IVoltTrackerUser>;
	readonly teams: ReadonlyMap<string, Json>;
	readonly epics: ReadonlyMap<string, string>;
	readonly iterations: ReadonlyMap<string, string>;
	readonly scope: string;
}

/**
 * Shortcut: Workspace > Team > Epic and Iteration > Story. A token belongs to one workspace. The
 * API calls a team a group, and a story stands in a state of a workflow; a team uses one or more
 * workflows, and their states together are its statuses. Stories have no priority.
 */
export class ShortcutTracker implements ITrackerAdapter {

	readonly provider = 'shortcut' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const me = record((await session.request({ url: '/member' })).data);
		const id = text(me.id);
		if (!id) {
			throw new VoltTicketError('auth', 'Shortcut did not say whose token this is.');
		}
		return defined({ id, name: text(me.name) || text(me.mention_name) || id, login: text(me.mention_name) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const workspace = await this.workspace(session);
		return [{ id: workspace.slug, name: workspace.name, url: `https://${HOST}/${workspace.slug}` }];
	}

	async containers(session: ITrackerSession, _workspaceId: string | undefined, _cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const [workspace, answer] = await Promise.all([this.workspace(session), session.request({ url: '/groups' })]);
		// Shortcut answers every team at once: one page, no cursor.
		const items = list(answer.data).map((item): IVoltTrackerContainer | undefined => {
			const team = record(item);
			const id = text(team.id);
			return id && team.archived !== true ? defined({
				id,
				workspaceId: workspace.slug,
				name: text(team.name) || id,
				key: text(team.mention_name) || undefined,
				url: text(team.app_url) || undefined,
				description: text(team.description) || undefined,
				avatarUrl: text(record(team.display_icon).url) || undefined,
				groupingKinds: ['epic', 'iteration'] as const,
				raw: { workflowIds: list(team.workflow_ids).map(text) },
			}) : undefined;
		}).filter(isPresent).sort((a, b) => a.name.localeCompare(b.name));
		return { items, total: items.length };
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind !== 'epic' && kind !== 'iteration') {
			throw new VoltTicketError('unsupported', `A Shortcut team has epics and iterations, not ${kind}s.`);
		}
		// One that names no team is open to every team.
		const ofTeam = (item: Json): boolean => {
			const teams = [...list(item.group_ids).map(text), text(item.group_id)].filter(Boolean);
			return !teams.length || teams.includes(containerId);
		};
		if (kind === 'epic') {
			return (await this.read(session, '/epics', 0)).map(record)
				.filter(epic => text(epic.id) && epic.archived !== true && epic.completed !== true && ofTeam(epic))
				.sort((a, b) => place(a.position) - place(b.position))
				.map((epic): IVoltTrackerGrouping => {
					const stats = record(epic.stats);
					const total = Number(stats.num_stories_total) || 0;
					return defined({
						kind: 'epic' as const, id: text(epic.id), name: text(epic.name) || text(epic.id),
						state: text(epic.state) || undefined,
						phase: epic.started === true ? 'current' as const : 'upcoming' as const,
						startsAt: time(epic.planned_start_date), endsAt: time(epic.deadline),
						progress: total > 0 ? Math.min(1, (Number(stats.num_stories_done) || 0) / total) : undefined,
						url: text(epic.app_url) || undefined,
					});
				});
		}
		const iterations = (await this.read(session, '/iterations', 0)).map(record).filter(item => text(item.id) && ofTeam(item)).map((item): IVoltTrackerGrouping => {
			const state = text(item.status);
			return defined({
				kind: 'iteration' as const, id: text(item.id), name: text(item.name) || text(item.id),
				state: state || undefined,
				phase: state === 'started' ? 'current' as const : state === 'done' ? 'past' as const : 'upcoming' as const,
				startsAt: time(item.start_date), endsAt: time(item.end_date),
				url: text(item.app_url) || undefined,
			});
		});
		const inPhase = (phase: IVoltTrackerGrouping['phase']) => iterations.filter(item => item.phase === phase);
		const soonest = (a: IVoltTrackerGrouping, b: IVoltTrackerGrouping) => (a.startsAt ?? Number.MAX_SAFE_INTEGER) - (b.startsAt ?? Number.MAX_SAFE_INTEGER);
		return [
			...inPhase('current').sort(soonest),
			...inPhase('upcoming').sort(soonest),
			...inPhase('past').sort((a, b) => (b.endsAt ?? 0) - (a.endsAt ?? 0)).slice(0, PAST_ITERATIONS),
		];
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const [team, workflows, labels, members] = await Promise.all([
			this.team(session, containerId, 0), this.workflows(session, 0), this.read(session, '/labels', 0), this.read(session, '/members', 0),
		]);
		const own = new Set(list(team.member_ids).map(text));
		return {
			statuses: this.teamStatuses(team, workflows),
			labels: labels.filter(item => record(item).archived !== true).map(label).filter(isPresent),
			members: members.filter(item => {
				const member = record(item);
				return member.disabled !== true && (!own.size || own.has(text(member.id)));
			}).map(user).filter(isPresent),
			priorities: [],
		};
	}

	//#region Reading stories

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		const types = states.flatMap(state => STATE_TYPES[state]);
		const grouping = query.grouping;
		if (!types.length || (grouping && grouping.kind !== 'epic' && grouping.kind !== 'iteration' && grouping.id !== null)) {
			return { items: [], total: 0 };
		}
		const assignee = query.assignee ?? (query.containerId ? undefined : 'me');
		const ownerId = assignee === 'me' ? await this.me(session) : assignee === 'none' ? null : assignee?.id;
		const search = query.search?.trim().toLowerCase();
		const groupingId = grouping ? (grouping.id === null ? null : numericId(grouping.id, grouping.kind)) : undefined;
		const body = defined({
			archived: false,
			workflow_state_types: types,
			group_id: query.containerId,
			owner_id: ownerId,
			epic_id: grouping?.kind === 'epic' ? groupingId : undefined,
			iteration_id: grouping?.kind === 'iteration' ? groupingId : undefined,
			// It takes one label; the others are checked below.
			label_name: query.labels?.[0],
			updated_at_start: query.updatedSince !== undefined ? new Date(query.updatedSince).toISOString() : undefined,
			includes_description: search ? true : undefined,
		});
		const [answer, names] = await Promise.all([session.request({ method: 'POST', url: '/stories/search', body }), this.names(session)]);
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());

		// Shortcut answers every match at once and searches no text here: that, the order and the pages are made here.
		const found = list(answer.data).map(record).filter(story => {
			const have = list(story.labels).map(item => text(record(item).name).toLowerCase());
			return story.archived !== true
				&& (assignee !== 'none' || !list(story.owner_ids).length)
				&& wanted.every(name => have.includes(name))
				&& (query.updatedSince === undefined || (time(story.updated_at) ?? 0) >= query.updatedSince)
				&& (!search || `${text(story.name)}\n${text(story.description)}\nsc-${text(story.id)}`.toLowerCase().includes(search));
		}).map(story => ({ issue: this.story(session, story, names), position: place(story.position) }))
			.filter((item): item is { issue: IVoltTrackerIssue; position: number } => !!item.issue && states.includes(item.issue.state));
		const sort = query.sort ?? 'updated';
		found.sort((a, b) => sort === 'created' ? (b.issue.createdAt ?? 0) - (a.issue.createdAt ?? 0)
			// Stories have no priority: the nearest thing is the order the team keeps them in on its board.
			: sort === 'priority' ? place(a.issue.status.position) - place(b.issue.status.position) || a.position - b.position
				: (b.issue.updatedAt ?? 0) - (a.issue.updatedAt ?? 0));

		const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 50)));
		const offset = Math.max(0, parseInt(query.cursor ?? '', 10) || 0);
		return defined({
			items: found.slice(offset, offset + limit).map(item => item.issue),
			total: found.length,
			cursor: offset + limit < found.length ? String(offset + limit) : undefined,
		});
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const [answer, names, workflows] = await Promise.all([session.request({ url: storyPath(ref) }), this.names(session), this.workflows(session, NAMES_MAX_AGE)]);
		const story = record(answer.data);
		const base = this.story(session, story, names);
		if (!base) {
			throw new VoltTicketError('notFound', `Shortcut has no story ${ref.id}.`);
		}
		const comments = list(story.comments).map(record).filter(comment => comment.deleted !== true && text(comment.text)).map((comment): IVoltTicketComment => ({
			author: names.users.get(text(comment.author_id))?.name ?? 'unknown',
			at: time(comment.created_at) ?? 0,
			body: clip(text(comment.text), TICKET_COMMENT_CHARS),
		})).sort((a, b) => a.at - b.at);

		const team = names.teams.get(text(story.group_id));
		const own = workflows.find(workflow => workflow.states.some(state => state.id === base.status.id));
		const ofTeam = team ? this.teamStatuses(team, workflows) : [];
		return {
			...base,
			...defined({ author: names.users.get(text(story.requested_by_id))?.name }),
			body: clip(text(story.description), TICKET_BODY_CHARS),
			comments: comments.slice(-TICKET_COMMENTS),
			commentCount: comments.length,
			pullRequests: pullRequests(story),
			children: [],
			// A story with no team, or in a workflow its team does not use, moves within that workflow.
			transitions: ofTeam.some(state => state.id === base.status.id) || !own ? ofTeam : own.states,
			activity: [],
		};
	}

	//#endregion

	//#region Changing stories

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Shortcut stories have no priority.');
		}
		const body: Json = {
			...defined({
				name: change.title,
				description: change.description,
				workflow_state_id: change.statusId === undefined ? undefined : numericId(change.statusId, 'workflow state'),
				owner_ids: change.assigneeIds ? [...change.assigneeIds] : undefined,
				deadline: change.dueAt === undefined ? undefined : change.dueAt === null ? null : new Date(change.dueAt).toISOString(),
			}),
			...this.groupingField(change.grouping),
		};
		const add = new Set(change.addLabelIds ?? []);
		const remove = new Set((change.removeLabelIds ?? []).filter(id => !add.has(id)));
		if (add.size || remove.size) {
			// A story's labels are written as the whole set, each by its name.
			const have = list(record((await session.request({ url: storyPath(ref) })).data).labels).map(label).filter(isPresent);
			const missing = [...add].filter(id => !have.some(item => item.id === id));
			const next = [...have.filter(item => !remove.has(item.id)).map(item => item.name), ...await this.labelNames(session, missing)];
			if (missing.length || next.length !== have.length) {
				body.labels = next.map(name => ({ name }));
			}
		}
		if (Object.keys(body).length) {
			await session.request({ method: 'PUT', url: storyPath(ref), body });
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `${storyPath(ref)}/comments`, body: { text: body } });
	}

	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		const story = record((await session.request({ url: storyPath(ref) })).data);
		const links = list(story.external_links).map(text).filter(Boolean);
		// One that Shortcut's own integration recorded is on the story already.
		if ([...links, ...list(story.pull_requests).map(item => text(record(item).url))].some(url => sameUrl(url, pullRequest.url))) {
			return;
		}
		await session.request({ method: 'PUT', url: storyPath(ref), body: { external_links: [...links, pullRequest.url] } });
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Shortcut stories have no priority.');
		}
		const body: Json = {
			name: draft.title,
			group_id: containerId,
			workflow_state_id: numericId(draft.statusId ?? await this.firstStateId(session, containerId), 'workflow state'),
			...defined({
				description: draft.description,
				owner_ids: draft.assigneeIds?.length ? [...draft.assigneeIds] : undefined,
				labels: draft.labelIds?.length ? (await this.labelNames(session, draft.labelIds)).map(name => ({ name })) : undefined,
			}),
			...this.groupingField(draft.grouping),
		};
		const story = record((await session.request({ method: 'POST', url: '/stories', body })).data);
		const id = text(story.id);
		if (!id) {
			throw new VoltTicketError('failed', 'Shortcut did not answer with the new story.');
		}
		return this.issue(session, { provider: 'shortcut', host: HOST, scope: this.scopeOf(story) ?? (await this.workspace(session)).slug, id });
	}

	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: storyPath(ref) });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		const own = numericId(ref.id, 'story');
		const other = numericId(target.id, 'story');
		// A link reads "subject verb object": blocked by is the other story blocking this one.
		const [subject_id, object_id] = kind === 'blockedBy' ? [other, own] : [own, other];
		await session.request({ method: 'POST', url: '/story-links', body: { subject_id, object_id, verb: VERBS[kind] } });
	}

	private groupingField(grouping: { readonly kind: VoltTrackerGroupingKind; readonly id: string | null } | undefined): Json {
		if (!grouping) {
			return {};
		}
		if (grouping.kind !== 'epic' && grouping.kind !== 'iteration') {
			throw new VoltTicketError('unsupported', `Shortcut stories have an epic and an iteration, not a ${grouping.kind}.`);
		}
		return { [`${grouping.kind}_id`]: grouping.id === null ? null : numericId(grouping.id, grouping.kind) };
	}

	private async labelNames(session: ITrackerSession, ids: readonly string[]): Promise<string[]> {
		if (!ids.length) {
			return [];
		}
		const known = new Map((await this.read(session, '/labels', 0)).map(label).filter(isPresent).map(item => [item.id, item.name]));
		return [...new Set(ids)].map(id => {
			const name = known.get(id);
			if (name === undefined) {
				throw new VoltTicketError('notFound', `Shortcut has no label with the id ${id}.`);
			}
			return name;
		});
	}

	/** Where a new story of the team starts: its default workflow's default state. */
	private async firstStateId(session: ITrackerSession, containerId: string): Promise<string> {
		const [team, all] = await Promise.all([this.team(session, containerId, NAMES_MAX_AGE), this.workflows(session, NAMES_MAX_AGE)]);
		const workflows = this.teamWorkflows(team, all);
		const workflow = workflows.find(item => item.id === text(team.default_workflow_id)) ?? workflows[0];
		const id = workflow?.defaultStateId || workflow?.states[0]?.id;
		if (!id) {
			throw new VoltTicketError('failed', 'This Shortcut team has no workflow to put a story in.');
		}
		return id;
	}

	//#endregion

	//#region Shortcut's shapes

	private async read(session: ITrackerSession, url: string, maxAgeMs: number): Promise<unknown[]> {
		return list((await session.request({ url, ...(maxAgeMs ? { maxAgeMs } : {}) })).data);
	}

	private async workspace(session: ITrackerSession): Promise<{ readonly slug: string; readonly name: string }> {
		const me = record((await session.request({ url: '/member', maxAgeMs: NAMES_MAX_AGE })).data);
		const workspace = record(me.workspace2);
		const slug = text(workspace.url_slug).toLowerCase();
		if (!slug) {
			throw new VoltTicketError('failed', 'Shortcut did not say which workspace this token is for.');
		}
		return { slug, name: text(workspace.name) || slug };
	}

	private async me(session: ITrackerSession): Promise<string> {
		return session.account?.id ?? (await this.account(session)).id;
	}

	private async team(session: ITrackerSession, id: string, maxAgeMs: number): Promise<Json> {
		return record((await session.request({ url: `/groups/${encodeURIComponent(id)}`, ...(maxAgeMs ? { maxAgeMs } : {}) })).data);
	}

	private async workflows(session: ITrackerSession, maxAgeMs: number): Promise<IWorkflow[]> {
		return (await this.read(session, '/workflows', maxAgeMs)).map(record).map(workflow => ({
			id: text(workflow.id),
			defaultStateId: text(workflow.default_state_id),
			states: list(workflow.states).map(record).filter(state => text(state.id)).sort((a, b) => place(a.position) - place(b.position)).map((state, position): IVoltTrackerStatus => defined({
				id: text(state.id), name: text(state.name) || text(state.id),
				category: state.type === 'done' ? 'done' as const : state.type === 'started' ? 'started' as const : 'open' as const,
				color: hexColor(state.color), position,
			})),
		}));
	}

	/** A team that names no workflow may use any of them. */
	private teamWorkflows(team: Json, workflows: readonly IWorkflow[]): readonly IWorkflow[] {
		const ids = list(team.workflow_ids).map(text);
		const own = workflows.filter(workflow => ids.includes(workflow.id));
		return own.length ? own : workflows;
	}

	private teamStatuses(team: Json, workflows: readonly IWorkflow[]): IVoltTrackerStatus[] {
		return this.teamWorkflows(team, workflows).flatMap(workflow => workflow.states).map((state, position) => ({ ...state, position }));
	}

	private async names(session: ITrackerSession): Promise<INames> {
		const [workspace, workflows, members, teams, epics, iterations] = await Promise.all([
			this.workspace(session),
			this.workflows(session, NAMES_MAX_AGE),
			...['/members', '/groups', '/epics', '/iterations'].map(url => this.read(session, url, NAMES_MAX_AGE)),
		] as const);
		const byId = (items: unknown[]) => new Map(items.map(item => [text(record(item).id), text(record(item).name)]));
		return {
			scope: workspace.slug,
			statuses: new Map(workflows.flatMap(workflow => workflow.states).map(state => [state.id, state])),
			users: new Map(members.map(user).filter(isPresent).map(item => [item.id, item])),
			teams: new Map(teams.map(item => [text(record(item).id), record(item)])),
			epics: byId(epics),
			iterations: byId(iterations),
		};
	}

	/** The workspace's URL name, from the story's own address. */
	private scopeOf(story: Json): string | undefined {
		return /^https?:\/\/[^/]+\/([\w-]+)\/story\//.exec(text(story.app_url))?.[1].toLowerCase();
	}

	private story(session: ITrackerSession, story: Json, names: INames): IVoltTrackerIssue | undefined {
		const id = text(story.id);
		if (!id) {
			return undefined;
		}
		const ref: IVoltTicketRef = { provider: 'shortcut', host: HOST, scope: this.scopeOf(story) ?? names.scope, id };
		const stateId = text(story.workflow_state_id);
		const status: IVoltTrackerStatus = names.statuses.get(stateId)
			?? { id: stateId, name: story.completed === true ? 'Done' : story.started === true ? 'Started' : 'Open', category: story.completed === true ? 'done' : story.started === true ? 'started' : 'open' };
		const assigneeUsers = list(story.owner_ids).map(text).filter(Boolean).map(owner => names.users.get(owner) ?? { id: owner, name: owner });
		const labelItems = list(story.labels).map(label).filter(isPresent);
		const teamId = text(story.group_id);
		const team = names.teams.get(teamId);
		const groupings: IVoltTrackerGroupingRef[] = [];
		const epicId = text(story.epic_id);
		if (epicId) {
			groupings.push({ kind: 'epic', id: epicId, name: names.epics.get(epicId) || `Epic ${epicId}` });
		}
		const iterationId = text(story.iteration_id);
		if (iterationId) {
			groupings.push({ kind: 'iteration', id: iterationId, name: names.iterations.get(iterationId) || `Iteration ${iterationId}` });
		}
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: ticketLabel(ref),
			title: text(story.name),
			url: text(story.app_url) || ticketUrl(ref),
			state: status.category,
			stateName: status.name,
			status,
			assignees: assigneeUsers.map(item => item.name),
			assigneeUsers,
			labels: labelItems.map(item => item.name),
			labelItems,
			container: teamId ? defined({ id: teamId, name: text(team?.name) || teamId, key: text(team?.mention_name) || undefined }) : undefined,
			groupings,
			type: text(story.story_type) || undefined,
			dueAt: time(story.deadline),
			createdAt: time(story.created_at),
			updatedAt: time(story.updated_at),
			estimate: typeof story.estimate === 'number' ? story.estimate : undefined,
			// The search answers comments as ids, the story itself in full.
			commentCount: Array.isArray(story.comment_ids) ? story.comment_ids.length : Array.isArray(story.comments) ? story.comments.filter(item => record(item).deleted !== true).length : undefined,
			raw: defined({ workflowId: text(story.workflow_id) || undefined, blocked: story.blocked === true ? true : undefined, blocker: story.blocker === true ? true : undefined }),
		});
	}

	//#endregion
}
