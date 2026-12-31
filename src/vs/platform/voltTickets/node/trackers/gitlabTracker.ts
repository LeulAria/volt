/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, VoltTicketError, voltTicketErrorCode, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerActivity, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerGroupingRef, IVoltTrackerIssue,
	IVoltTrackerIssueChange, IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPullRequest,
	IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/**
 * GitLab Issues over REST v4. Group > Project > Milestone > Issue, with iterations and epics on
 * the tiers that have them (Premium): asking for those elsewhere answers 403 or 404, which reads
 * here as "none". An issue is opened or closed, nothing between. No priorities.
 *
 * A project is named by its full path (`group/sub/project`), which is also what an issue's
 * reference carries, so nothing has to be looked up to go from one to the other.
 */

const OPEN: IVoltTrackerStatus = { id: 'opened', name: 'Open', category: 'open', position: 0 };
const CLOSED: IVoltTrackerStatus = { id: 'closed', name: 'Closed', category: 'done', position: 1 };
const STATUSES: readonly IVoltTrackerStatus[] = [OPEN, CLOSED];

/** Lists that change rarely and are asked for on every filter or picker. */
const META_MAX_AGE = 60_000;
const ACTIVITY = 20;
const DAY = 24 * 60 * 60 * 1000;

const project = (path: string) => `/projects/${encodeURIComponent(path)}`;

function projectOf(scope: string | undefined): string {
	if (!scope || !/^[\w.-]+(\/[\w.-]+)+$/.test(scope)) {
		throw new VoltTicketError('notFound', `"${scope ?? ''}" is not a GitLab project (group/project).`);
	}
	return scope;
}

function clip(value: string, max: number): string {
	const trimmed = value.trim();
	return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}\u2026` : trimmed;
}

function user(value: unknown): IVoltTrackerUser | undefined {
	const item = record(value);
	const id = text(item.id);
	const login = text(item.username);
	return id ? defined({ id, name: text(item.name) || login || id, login: login || undefined, avatarUrl: text(item.avatar_url) || undefined }) : undefined;
}

function label(value: unknown): IVoltTrackerLabel | undefined {
	// Names alone, or objects when the list was asked `with_labels_details`.
	const name = typeof value === 'string' ? value : text(record(value).name);
	return name ? defined({ id: name, name, color: hexColor(record(value).color) }) : undefined;
}

/** The page after this one. GitLab sends the header empty on the last page. */
function nextPage(headers: Readonly<Record<string, string>>): string | undefined {
	return /^\d+$/.test(headers['x-next-page'] ?? '') ? headers['x-next-page'] : undefined;
}

/** A part of an issue's page that a tier, a setting or the token's rights can take away: none, not a failure. */
async function optional<T>(promise: Promise<T>, fallback: T): Promise<T> {
	try {
		return await promise;
	} catch (err) {
		const code = voltTicketErrorCode(err);
		if (code === 'notFound' || code === 'auth' || code === 'unsupported') {
			return fallback;
		}
		throw err;
	}
}

function sameUrl(a: string, b: string): boolean {
	const clean = (url: string) => url.trim().replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
	return clean(a) === clean(b);
}

/** Where a time box stands. GitLab's dates are days: the last one counts until it is over. */
function phaseOf(startsAt: number | undefined, endsAt: number | undefined, closed: boolean, now: number): 'current' | 'upcoming' | 'past' {
	if (closed || (endsAt !== undefined && endsAt + DAY <= now)) {
		return 'past';
	}
	return startsAt !== undefined && startsAt > now ? 'upcoming' : 'current';
}

function iterationName(iteration: Json): string {
	// An iteration in a cadence often has no title: GitLab shows its dates.
	return text(iteration.title) || [text(iteration.start_date), text(iteration.due_date)].filter(Boolean).join(' - ') || `Iteration ${text(iteration.iid) || text(iteration.id)}`;
}

function mergeRequest(value: unknown): IVoltTrackerPullRequest | undefined {
	const item = record(value);
	const url = text(item.web_url);
	if (!url) {
		return undefined;
	}
	const state: IVoltTrackerPullRequest['state'] = item.state === 'merged' ? 'merged' : item.state === 'closed' ? 'closed' : item.draft === true || item.work_in_progress === true ? 'draft' : 'open';
	return defined({ url, title: text(item.title) || undefined, label: text(item.iid) ? `!${text(item.iid)}` : undefined, state });
}

export class GitlabTracker implements ITrackerAdapter {

	readonly provider = 'gitlab' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const me = record((await session.request({ url: '/user' })).data);
		const login = text(me.username);
		return defined({ id: text(me.id), name: text(me.name) || login, login: login || undefined, email: text(me.email) || undefined, avatarUrl: text(me.avatar_url) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const [me, groups] = await Promise.all([
			session.request({ url: '/user', maxAgeMs: META_MAX_AGE }),
			session.request({ url: '/groups', query: { min_access_level: 10, top_level_only: true, per_page: 100 }, maxAgeMs: META_MAX_AGE }),
		]);
		const self = record(me.data);
		const out: IVoltTrackerWorkspace[] = [];
		if (text(self.username)) {
			out.push(defined({ id: `user:${text(self.username)}`, name: text(self.name) || text(self.username), url: text(self.web_url) || undefined, avatarUrl: text(self.avatar_url) || undefined, personal: true }));
		}
		for (const item of list(groups.data)) {
			const group = record(item);
			const path = text(group.full_path);
			if (path) {
				out.push(defined({ id: path, name: text(group.full_name) || text(group.name) || path, url: text(group.web_url) || undefined, avatarUrl: text(group.avatar_url) || undefined, raw: defined({ id: group.id }) }));
			}
		}
		return out;
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const page = { with_issues_enabled: true, order_by: 'last_activity_at', per_page: 50, page: Number(cursor) || 1 };
		let response;
		if (!workspaceId) {
			response = await session.request({ url: '/projects', query: { membership: true, ...page } });
		} else if (workspaceId.startsWith('user:')) {
			response = await session.request({ url: `/users/${encodeURIComponent(workspaceId.slice('user:'.length))}/projects`, query: page });
		} else {
			response = await session.request({ url: `/groups/${encodeURIComponent(workspaceId)}/projects`, query: { include_subgroups: true, ...page } });
		}
		const items: IVoltTrackerContainer[] = [];
		for (const item of list(response.data)) {
			const repo = record(item);
			const path = text(repo.path_with_namespace);
			if (!path || repo.issues_enabled === false) {
				continue;
			}
			const namespace = record(repo.namespace);
			const owner = namespace.kind === 'user' ? `user:${text(namespace.path)}` : path.split('/')[0];
			items.push(defined({
				id: path,
				workspaceId: workspaceId ?? owner,
				name: text(repo.name) || path,
				key: path,
				url: text(repo.web_url) || undefined,
				description: text(repo.description) || undefined,
				avatarUrl: text(repo.avatar_url) || undefined,
				// Iterations and epics depend on the group's tier. Asking per project would cost a call
				// each: groupings() answers none where the tier has none.
				groupingKinds: ['milestone'] as const,
				archived: repo.archived === true ? true : undefined,
				raw: defined({ id: repo.id, default_branch: repo.default_branch, visibility: repo.visibility }),
			}));
		}
		return defined({ items, cursor: nextPage(response.headers) });
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		const path = projectOf(containerId);
		const now = Date.now();
		if (kind === 'milestone') {
			const response = await session.request({ url: `${project(path)}/milestones`, query: { include_ancestors: true, per_page: 100 }, maxAgeMs: META_MAX_AGE });
			return list(response.data).map(record).filter(item => text(item.id)).map(item => {
				const startsAt = time(item.start_date);
				const endsAt = time(item.due_date);
				return defined({
					kind: 'milestone' as const,
					id: text(item.id),
					name: text(item.title),
					state: text(item.state) || undefined,
					phase: phaseOf(startsAt, endsAt, item.state === 'closed' || item.expired === true, now),
					startsAt,
					endsAt,
					url: text(item.web_url) || undefined,
					raw: defined({ iid: item.iid, group_id: item.group_id ?? undefined, project_id: item.project_id ?? undefined }),
				});
			});
		}
		if (kind === 'iteration') {
			const data = await optional(session.request({ url: `${project(path)}/iterations`, query: { state: 'all', per_page: 100 }, maxAgeMs: META_MAX_AGE }).then(response => response.data), []);
			// The API numbers the states: 1 upcoming, 2 current, 3 closed.
			const states: Record<string, { state: string; phase: 'current' | 'upcoming' | 'past' }> = { '1': { state: 'upcoming', phase: 'upcoming' }, '2': { state: 'current', phase: 'current' }, '3': { state: 'closed', phase: 'past' } };
			return list(data).map(record).filter(item => text(item.id)).map(item => {
				const startsAt = time(item.start_date);
				const endsAt = time(item.due_date);
				const known = states[text(item.state)];
				return defined({
					kind: 'iteration' as const,
					id: text(item.id),
					name: iterationName(item),
					state: known?.state,
					phase: known?.phase ?? phaseOf(startsAt, endsAt, false, now),
					startsAt,
					endsAt,
					url: text(item.web_url) || undefined,
				});
			});
		}
		if (kind === 'epic') {
			// Epics belong to groups; a project sees those of the groups above it.
			const group = path.split('/')[0];
			const data = await optional(session.request({ url: `/groups/${encodeURIComponent(group)}/epics`, query: { state: 'opened', per_page: 100 }, maxAgeMs: META_MAX_AGE }).then(response => response.data), []);
			return list(data).map(record).filter(item => text(item.id)).map(item => {
				const startsAt = time(item.start_date);
				const endsAt = time(item.due_date ?? item.end_date);
				return defined({
					kind: 'epic' as const,
					id: text(item.id),
					name: text(item.title),
					label: text(item.iid) ? `&${text(item.iid)}` : undefined,
					state: text(item.state) || undefined,
					startsAt,
					endsAt,
					url: text(item.web_url) || undefined,
					raw: defined({ iid: item.iid, group_id: item.group_id }),
				});
			});
		}
		return [];
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const path = projectOf(containerId);
		const [labels, members] = await Promise.all([
			session.request({ url: `${project(path)}/labels`, query: { per_page: 100 }, maxAgeMs: META_MAX_AGE }),
			optional(session.request({ url: `${project(path)}/members/all`, query: { per_page: 100 }, maxAgeMs: META_MAX_AGE }).then(response => response.data), []),
		]);
		return {
			statuses: STATUSES,
			labels: list(labels.data).map(label).filter(item => !!item),
			members: list(members).map(user).filter(item => !!item),
			priorities: [],
		};
	}

	//#region Reading issues

	private toIssue(session: ITrackerSession, json: unknown, containerId: string | undefined): IVoltTrackerIssue | undefined {
		const issue = record(json);
		const iid = text(issue.iid);
		const url = text(issue.web_url);
		// `group/sub/project#12`; the page's address says the same on servers that send no reference.
		const full = text(record(issue.references).full);
		const scope = (full.includes('#') ? full.slice(0, full.lastIndexOf('#')) : '') || containerId || /^https?:\/\/[^/]+\/(.+?)\/-\/(?:issues|work_items)\/\d+/.exec(url)?.[1];
		if (!iid || !scope) {
			return undefined;
		}
		const ref: IVoltTicketRef = { provider: 'gitlab', host: session.host, scope, id: iid };
		const state = issue.state === 'closed' ? CLOSED : OPEN;
		const assigneeUsers = list(issue.assignees).map(user).filter(item => !!item);
		const labelItems = list(issue.labels).map(label).filter(item => !!item);
		const groupings: IVoltTrackerGroupingRef[] = [];
		const milestone = record(issue.milestone);
		if (text(milestone.id)) {
			groupings.push({ kind: 'milestone', id: text(milestone.id), name: text(milestone.title) });
		}
		const iteration = record(issue.iteration);
		if (text(iteration.id)) {
			groupings.push({ kind: 'iteration', id: text(iteration.id), name: iterationName(iteration) });
		}
		const epic = record(issue.epic);
		if (text(epic.id)) {
			groupings.push({ kind: 'epic', id: text(epic.id), name: text(epic.title) });
		}
		return defined({
			key: ticketKey(ref),
			ref,
			label: `#${iid}`,
			title: text(issue.title),
			url: url || `https://${session.host}/${scope}/-/issues/${iid}`,
			state: state.category,
			stateName: state.name,
			assignees: assigneeUsers.map(item => item.login ?? item.name),
			labels: labelItems.map(item => item.name),
			updatedAt: time(issue.updated_at),
			id: text(issue.id) || iid,
			connectionId: session.connectionId,
			status: state,
			assigneeUsers,
			creator: user(issue.author),
			labelItems,
			container: { id: scope, name: scope.slice(scope.lastIndexOf('/') + 1), key: scope },
			groupings,
			type: text(issue.issue_type) || undefined,
			dueAt: time(issue.due_date),
			createdAt: time(issue.created_at),
			estimate: typeof issue.weight === 'number' ? issue.weight : undefined,
			commentCount: typeof issue.user_notes_count === 'number' ? issue.user_notes_count : undefined,
			raw: defined({ project_id: issue.project_id, id: issue.id, weight: issue.weight ?? undefined, confidential: issue.confidential }),
		});
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states: readonly VoltTicketState[] = query.states?.length ? query.states : ['open', 'started'];
		const wantOpen = states.includes('open') || states.includes('started');
		// GitLab has one way to be closed.
		const wantClosed = states.includes('done') || states.includes('canceled');
		const path = query.containerId ? projectOf(query.containerId) : undefined;
		const params: Record<string, string | number | boolean | undefined> = {
			state: wantOpen && wantClosed ? 'all' : wantOpen ? 'opened' : 'closed',
			order_by: query.sort === 'created' ? 'created_at' : query.sort === 'priority' ? 'priority' : 'updated_at',
			sort: 'desc',
			with_labels_details: true,
			per_page: Math.max(1, Math.min(100, query.limit ?? 50)),
			page: Number(query.cursor) || 1,
		};
		// Across projects the list is the user's own; without a scope GitLab would answer what they created.
		const assignee = query.assignee ?? (path ? undefined : 'me');
		if (assignee === 'me') {
			const login = session.account?.login;
			if (path && login) {
				params.assignee_username = login;
			} else {
				params.scope = 'assigned_to_me';
			}
		} else if (assignee) {
			params.assignee_id = assignee === 'none' ? 'None' : assignee.id;
			if (!path) {
				params.scope = 'all';
			}
		}
		const grouping = query.grouping;
		if (grouping?.kind === 'milestone') {
			if (grouping.id === null) {
				params.milestone = 'None';
			} else if (path) {
				// The filter takes the title, and a title is not an identity: it is looked up.
				const milestone = (await this.groupings(session, path, 'milestone')).find(item => item.id === grouping.id);
				if (!milestone) {
					return { items: [], total: 0 };
				}
				params.milestone = milestone.name;
			}
		} else if (grouping?.kind === 'iteration') {
			params.iteration_id = grouping.id ?? 'None';
		} else if (grouping?.kind === 'epic') {
			params.epic_id = grouping.id ?? 'None';
		}
		if (query.labels?.length) {
			params.labels = query.labels.join(',');
		}
		if (query.search?.trim()) {
			params.search = query.search.trim();
			params.in = 'title,description';
		}
		if (query.updatedSince !== undefined) {
			params.updated_after = new Date(query.updatedSince).toISOString();
		}
		const response = await session.request({ url: path ? `${project(path)}/issues` : '/issues', query: params });
		const total = Number(response.headers['x-total']);
		return defined({
			items: list(response.data).map(item => this.toIssue(session, item, path)).filter(item => !!item),
			cursor: nextPage(response.headers),
			// Left out by GitLab past ten thousand.
			total: response.headers['x-total'] && Number.isFinite(total) ? total : undefined,
		});
	}

	private async mergeRequests(session: ITrackerSession, api: string): Promise<IVoltTrackerPullRequest[]> {
		const [related, closing] = await Promise.all([
			optional(session.request({ url: `${api}/related_merge_requests`, query: { per_page: 100 } }).then(response => response.data), []),
			optional(session.request({ url: `${api}/closed_by`, query: { per_page: 100 } }).then(response => response.data), []),
		]);
		const out = new Map<string, IVoltTrackerPullRequest>();
		for (const node of [...list(closing), ...list(related)]) {
			const item = mergeRequest(node);
			if (item && !out.has(item.url.toLowerCase())) {
				out.set(item.url.toLowerCase(), item);
			}
		}
		return [...out.values()];
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const path = projectOf(ref.scope);
		const api = `${project(path)}/issues/${encodeURIComponent(ref.id)}`;
		const [issueResponse, notes, pullRequests] = await Promise.all([
			session.request({ url: api }),
			// Newest first, so a long thread still gives its latest page; turned around below.
			optional(session.request({ url: `${api}/notes`, query: { sort: 'desc', order_by: 'created_at', per_page: 100 } }).then(response => response.data), []),
			this.mergeRequests(session, api),
		]);
		const json = record(issueResponse.data);
		const base = this.toIssue(session, json, path);
		if (!base) {
			throw new VoltTicketError('notFound', `${path}#${ref.id} was not found on ${session.host}.`);
		}
		const comments: IVoltTicketComment[] = [];
		const activity: IVoltTrackerActivity[] = [];
		for (const item of list(notes).map(record).reverse()) {
			const author = record(item.author);
			const body = text(item.body);
			if (!body.trim()) {
				continue;
			}
			if (item.system === true) {
				// "changed the description", "added ~bug label": GitLab's own sentence, said after the actor's name.
				activity.push(defined({ at: time(item.created_at) ?? 0, actor: text(author.name) || text(author.username) || undefined, text: clip(body, 300) }));
			} else {
				comments.push({ author: text(author.username) || text(author.name) || 'unknown', at: time(item.created_at) ?? 0, body: clip(body, TICKET_COMMENT_CHARS) });
			}
		}
		const author = text(record(json.author).username);
		return defined({
			...base,
			body: clip(text(json.description), TICKET_BODY_CHARS),
			author: author || undefined,
			comments: comments.slice(-TICKET_COMMENTS),
			commentCount: base.commentCount ?? comments.length,
			pullRequests,
			children: [],
			transitions: STATUSES,
			activity: activity.slice(-ACTIVITY),
		});
	}

	//#endregion

	//#region Changing issues

	private userIds(ids: readonly string[]): number[] {
		return ids.map(id => {
			const value = Number(id);
			if (!Number.isInteger(value) || value <= 0) {
				throw new VoltTicketError('failed', `"${id}" is not a GitLab user id.`);
			}
			return value;
		});
	}

	/** `milestone_id` or `epic_id` for a grouping; 0 takes the issue out. */
	private groupingField(grouping: { readonly kind: VoltTrackerGroupingKind; readonly id: string | null }): Json {
		if (grouping.kind !== 'milestone' && grouping.kind !== 'epic') {
			throw new VoltTicketError('unsupported', grouping.kind === 'iteration'
				? 'GitLab\'s REST API cannot move an issue into an iteration.'
				: `GitLab issues have milestones, iterations and epics, not ${grouping.kind}s.`);
		}
		const id = grouping.id === null ? 0 : Number(grouping.id);
		if (!Number.isInteger(id) || id < 0) {
			throw new VoltTicketError('failed', `"${grouping.id}" is not a GitLab ${grouping.kind} id.`);
		}
		return { [grouping.kind === 'milestone' ? 'milestone_id' : 'epic_id']: id };
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		const path = projectOf(ref.scope);
		if (change.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'GitLab issues have no priority.');
		}
		const body: Json = {};
		if (change.title !== undefined) {
			body.title = change.title;
		}
		if (change.description !== undefined) {
			body.description = change.description;
		}
		if (change.statusId !== undefined) {
			if (change.statusId !== OPEN.id && change.statusId !== CLOSED.id) {
				throw new VoltTicketError('failed', `"${change.statusId}" is not a state a GitLab issue can move to.`);
			}
			body.state_event = change.statusId === CLOSED.id ? 'close' : 'reopen';
		}
		if (change.assigneeIds !== undefined) {
			// GitLab unassigns everyone on the id 0.
			body.assignee_ids = change.assigneeIds.length ? this.userIds(change.assigneeIds) : [0];
		}
		if (change.addLabelIds?.length) {
			body.add_labels = change.addLabelIds.join(',');
		}
		if (change.removeLabelIds?.length) {
			body.remove_labels = change.removeLabelIds.join(',');
		}
		if (change.grouping !== undefined) {
			Object.assign(body, this.groupingField(change.grouping));
		}
		if (change.dueAt !== undefined) {
			// A day, not a moment. Empty clears it.
			body.due_date = change.dueAt === null ? '' : new Date(change.dueAt).toISOString().slice(0, 10);
		}
		if (Object.keys(body).length) {
			await session.request({ method: 'PUT', url: `${project(path)}/issues/${encodeURIComponent(ref.id)}`, body });
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `${project(projectOf(ref.scope))}/issues/${encodeURIComponent(ref.id)}/notes`, body: { body } });
	}

	/**
	 * GitLab relates a merge request and an issue when either mentions the other: a note on the
	 * issue with the merge request's address is that mention, and GitLab shows it on both pages.
	 */
	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		const api = `${project(projectOf(ref.scope))}/issues/${encodeURIComponent(ref.id)}`;
		const url = pullRequest.url.trim();
		if ((await this.mergeRequests(session, api)).some(item => sameUrl(item.url, url))) {
			return;
		}
		// A mention made from the issue's side is a note here, not yet a related merge request.
		const needle = url.replace(/\/+$/, '').toLowerCase();
		const notes = list((await session.request({ url: `${api}/notes`, query: { sort: 'desc', order_by: 'created_at', per_page: 100 } })).data);
		if (notes.some(item => text(record(item).body).toLowerCase().includes(needle))) {
			return;
		}
		await this.addComment(session, ref, `Merge request: ${url}`);
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		const path = projectOf(containerId);
		if (draft.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'GitLab issues have no priority.');
		}
		const body = defined({
			title: draft.title,
			description: draft.description,
			assignee_ids: draft.assigneeIds?.length ? this.userIds(draft.assigneeIds) : undefined,
			labels: draft.labelIds?.length ? draft.labelIds.join(',') : undefined,
			...(draft.grouping ? this.groupingField(draft.grouping) : {}),
		});
		const answer = record((await session.request({ method: 'POST', url: `${project(path)}/issues`, body })).data);
		const iid = text(answer.iid);
		if (!iid) {
			throw new VoltTicketError('failed', 'GitLab did not answer with the new issue.');
		}
		const ref: IVoltTicketRef = { provider: 'gitlab', host: session.host, scope: path, id: iid };
		// A new issue is open; one asked for closed is closed in a second step, the only way there is.
		return draft.statusId === CLOSED.id ? this.updateIssue(session, ref, { statusId: CLOSED.id }) : this.issue(session, ref);
	}

	/** Only a project's owner (or an administrator) may delete an issue: for anyone else GitLab refuses, and its refusal is passed on. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: `${project(projectOf(ref.scope))}/issues/${encodeURIComponent(ref.id)}` });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		if (kind === 'duplicates') {
			throw new VoltTicketError('unsupported', 'GitLab links issues as related or blocking, not as duplicates.');
		}
		await session.request({
			method: 'POST', url: `${project(projectOf(ref.scope))}/issues/${encodeURIComponent(ref.id)}/links`,
			// Blocking links need a paid tier: on a free one GitLab refuses them and says so.
			body: { target_project_id: projectOf(target.scope), target_issue_iid: target.id, link_type: kind === 'blocks' ? 'blocks' : kind === 'blockedBy' ? 'is_blocked_by' : 'relates_to' },
		});
	}

	//#endregion
}
