/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { githubIssue, githubIssueSummary, IVoltTicketRef, TICKET_COMMENTS, VoltTicketError, voltTicketErrorCode, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerGroupingRef, IVoltTrackerIssue, IVoltTrackerIssueChange,
	IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPullRequest, IVoltTrackerStatus,
	IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/**
 * GitHub Issues over REST (linked pull requests over GraphQL, the only place GitHub tells them).
 * Organization > Repository > Milestone > Issue. An issue is open or closed; closing has a reason,
 * which is all the "status" there is. No priorities, sprints or due dates.
 */

const OPEN: IVoltTrackerStatus = { id: 'open', name: 'Open', category: 'open', position: 0 };
const COMPLETED: IVoltTrackerStatus = { id: 'closed:completed', name: 'Closed as completed', category: 'done', position: 1 };
const NOT_PLANNED: IVoltTrackerStatus = { id: 'closed:not_planned', name: 'Closed as not planned', category: 'canceled', position: 2 };
// GitHub's third closing reason. Shown when an issue has it; not offered as a move.
const DUPLICATE: IVoltTrackerStatus = { id: 'closed:duplicate', name: 'Closed as duplicate', category: 'canceled', position: 3 };
const STATUSES: readonly IVoltTrackerStatus[] = [OPEN, COMPLETED, NOT_PLANNED];

/** Lists that change rarely and are asked for on every filter or picker. */
const META_MAX_AGE = 60_000;

const PULL_REQUEST_FIELDS = 'number title url state isDraft merged';
const PULL_REQUESTS_QUERY = `query VoltIssuePullRequests($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { ${PULL_REQUEST_FIELDS} } } timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], last: 30) { nodes { ... on CrossReferencedEvent { source { ... on PullRequest { ${PULL_REQUEST_FIELDS} } } } } } } } }`;

/** The page after this one, from `Link: <...&page=3>; rel="next"`. */
function nextPage(headers: Readonly<Record<string, string>>): string | undefined {
	const next = /<([^>]+)>\s*;\s*rel="next"/.exec(headers['link'] ?? '')?.[1];
	return next ? /[?&]page=(\d+)/.exec(next)?.[1] : undefined;
}

function user(value: unknown): IVoltTrackerUser | undefined {
	const item = record(value);
	const login = text(item.login);
	return login ? defined({ id: login, name: text(item.name) || login, login, avatarUrl: text(item.avatar_url) || undefined }) : undefined;
}

function label(value: unknown): IVoltTrackerLabel | undefined {
	// An issue's label is an object, or a bare name on old servers.
	const name = typeof value === 'string' ? value : text(record(value).name);
	return name ? defined({ id: name, name, color: hexColor(record(value).color) }) : undefined;
}

function status(issue: Json): IVoltTrackerStatus {
	if (issue.state !== 'closed') {
		return OPEN;
	}
	return issue.state_reason === 'not_planned' ? NOT_PLANNED : issue.state_reason === 'duplicate' ? DUPLICATE : COMPLETED;
}

function repoOf(scope: string | undefined): string {
	if (!scope || !/^[\w.-]+\/[\w.-]+$/.test(scope)) {
		throw new VoltTicketError('notFound', `"${scope ?? ''}" is not a GitHub repository (owner/repo).`);
	}
	return scope;
}

/** `owner/repo` of an issue that came without its repository (search results, the cross-repository list). */
function scopeOf(issue: Json): string | undefined {
	return text(record(issue.repository).full_name) || /\/repos\/([^/]+\/[^/]+)$/.exec(text(issue.repository_url))?.[1];
}

function sameUrl(a: string, b: string): boolean {
	const clean = (url: string) => url.trim().replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
	return clean(a) === clean(b);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
	const left = new Set(a.map(item => item.toLowerCase()));
	const right = new Set(b.map(item => item.toLowerCase()));
	return left.size === right.size && [...left].every(item => right.has(item));
}

/** A read that adds to an issue but is not the issue: a server without the feature or a token without the right must not fail the whole read. */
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

function pullRequest(value: unknown): IVoltTrackerPullRequest | undefined {
	const item = record(value);
	const url = text(item.url);
	if (!url) {
		return undefined;
	}
	const state: IVoltTrackerPullRequest['state'] = item.merged === true || item.state === 'MERGED' ? 'merged' : item.state === 'CLOSED' ? 'closed' : item.isDraft === true ? 'draft' : 'open';
	return defined({ url, title: text(item.title) || undefined, label: text(item.number) ? `#${text(item.number)}` : undefined, state });
}

export class GithubTracker implements ITrackerAdapter {

	readonly provider = 'github' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const me = record((await session.request({ url: '/user' })).data);
		const login = text(me.login);
		return defined({ id: login, name: text(me.name) || login, login, email: text(me.email) || undefined, avatarUrl: text(me.avatar_url) || undefined });
	}

	private async login(session: ITrackerSession): Promise<string> {
		return session.account?.login || (await this.account(session)).login || '';
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const [me, orgs] = await Promise.all([
			session.request({ url: '/user', maxAgeMs: META_MAX_AGE }),
			session.request({ url: '/user/orgs', query: { per_page: 100 }, maxAgeMs: META_MAX_AGE }),
		]);
		const self = record(me.data);
		const out: IVoltTrackerWorkspace[] = [];
		if (text(self.login)) {
			out.push(defined({ id: text(self.login), name: text(self.name) || text(self.login), url: text(self.html_url) || undefined, avatarUrl: text(self.avatar_url) || undefined, personal: true }));
		}
		for (const item of list(orgs.data)) {
			const org = record(item);
			const login = text(org.login);
			if (login) {
				// The list gives the API's URL, not the page's.
				out.push(defined({ id: login, name: login, url: `https://${session.host}/${login}`, avatarUrl: text(org.avatar_url) || undefined }));
			}
		}
		return out;
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const page = { sort: 'pushed', per_page: 50, page: Number(cursor) || 1 };
		let response;
		if (!workspaceId) {
			response = await session.request({ url: '/user/repos', query: page });
		} else if (workspaceId.toLowerCase() === (await this.login(session)).toLowerCase()) {
			// Collaborator too: repositories of other people the user works in belong nowhere else.
			response = await session.request({ url: '/user/repos', query: { affiliation: 'owner,collaborator', ...page } });
		} else {
			response = await session.request({ url: `/orgs/${encodeURIComponent(workspaceId)}/repos`, query: page });
		}
		const items: IVoltTrackerContainer[] = [];
		for (const item of list(response.data)) {
			const repo = record(item);
			const fullName = text(repo.full_name);
			if (!fullName || repo.has_issues === false) {
				continue;
			}
			const owner = record(repo.owner);
			items.push(defined({
				id: fullName,
				workspaceId: workspaceId ?? (text(owner.login) || undefined),
				name: text(repo.name) || fullName,
				key: fullName,
				url: text(repo.html_url) || undefined,
				description: text(repo.description) || undefined,
				avatarUrl: text(owner.avatar_url) || undefined,
				groupingKinds: ['milestone'] as const,
				archived: repo.archived === true ? true : undefined,
				raw: defined({ id: repo.id, private: repo.private, default_branch: repo.default_branch, open_issues_count: repo.open_issues_count }),
			}));
		}
		return defined({ items, cursor: nextPage(response.headers) });
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind !== 'milestone') {
			return [];
		}
		const response = await session.request({ url: `/repos/${repoOf(containerId)}/milestones`, query: { state: 'all', sort: 'due_on', per_page: 100 }, maxAgeMs: META_MAX_AGE });
		const out: IVoltTrackerGrouping[] = [];
		for (const item of list(response.data)) {
			const milestone = record(item);
			const number = text(milestone.number);
			if (!number) {
				continue;
			}
			const open = Number(milestone.open_issues) || 0;
			const closed = Number(milestone.closed_issues) || 0;
			out.push(defined({
				kind: 'milestone' as const,
				id: number,
				name: text(milestone.title) || `#${number}`,
				label: `#${number}`,
				state: text(milestone.state) || undefined,
				// A milestone has no start: open is under way, even past its due date.
				phase: milestone.state === 'closed' ? 'past' as const : 'current' as const,
				endsAt: time(milestone.due_on),
				progress: open + closed > 0 ? closed / (open + closed) : undefined,
				url: text(milestone.html_url) || undefined,
			}));
		}
		return out;
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const repo = repoOf(containerId);
		const [labels, members] = await Promise.all([
			session.request({ url: `/repos/${repo}/labels`, query: { per_page: 100 }, maxAgeMs: META_MAX_AGE }),
			// Who can be assigned. A token that may not ask still gets the rest.
			optional(session.request({ url: `/repos/${repo}/assignees`, query: { per_page: 100 }, maxAgeMs: META_MAX_AGE }).then(response => response.data), []),
		]);
		return {
			statuses: STATUSES,
			labels: list(labels.data).map(label).filter(item => !!item),
			members: list(members).map(user).filter(item => !!item),
			priorities: [],
		};
	}

	//#region Reading issues

	private toIssue(session: ITrackerSession, json: unknown, scope: string | undefined): IVoltTrackerIssue | undefined {
		const issue = record(json);
		const repo = scope ?? scopeOf(issue);
		const base = repo ? githubIssueSummary(issue, session.host, repo) : undefined;
		if (!base || !repo) {
			return undefined;
		}
		const state = status(issue);
		const milestone = record(issue.milestone);
		const groupings: IVoltTrackerGroupingRef[] = text(milestone.number) ? [{ kind: 'milestone', id: text(milestone.number), name: text(milestone.title) }] : [];
		const parent = record(issue.parent);
		const parentScope = scopeOf(parent) ?? repo;
		const labelItems = list(issue.labels).map(label).filter(item => !!item);
		return defined({
			...base,
			stateName: state.name,
			labels: labelItems.map(item => item.name),
			id: text(issue.id) || base.ref.id,
			connectionId: session.connectionId,
			status: state,
			assigneeUsers: list(issue.assignees).map(user).filter(item => !!item),
			creator: user(issue.user),
			labelItems,
			container: { id: repo, name: repo.slice(repo.indexOf('/') + 1), key: repo },
			groupings,
			parent: text(parent.number) ? { label: `#${text(parent.number)}`, title: text(parent.title), ref: { provider: 'github' as const, host: session.host, scope: parentScope, id: text(parent.number) } } : undefined,
			type: text(record(issue.type).name) || undefined,
			createdAt: time(issue.created_at),
			commentCount: typeof issue.comments === 'number' ? issue.comments : undefined,
			raw: defined({ node_id: issue.node_id, state_reason: issue.state_reason ?? undefined, locked: issue.locked === true ? true : undefined }),
		});
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states: readonly VoltTicketState[] = query.states?.length ? query.states : ['open', 'started'];
		const wantOpen = states.includes('open') || states.includes('started');
		const wantDone = states.includes('done');
		const wantCanceled = states.includes('canceled');
		const wantClosed = wantDone || wantCanceled;
		const state = wantOpen && wantClosed ? 'all' : wantOpen ? 'open' : 'closed';
		// GitHub lists closed issues whatever the reason: one reason alone is picked here.
		const keep = (issue: IVoltTrackerIssue) => issue.state === 'open' || (wantDone && wantCanceled) || (wantDone ? issue.state === 'done' : issue.state === 'canceled');
		const perPage = Math.max(1, Math.min(100, query.limit ?? 50));
		const page = Number(query.cursor) || 1;
		const sort = query.sort === 'created' ? 'created' : 'updated';
		const repo = query.containerId ? repoOf(query.containerId) : undefined;
		const since = query.updatedSince !== undefined ? new Date(query.updatedSince).toISOString() : undefined;

		if (query.search?.trim()) {
			const quote = (value: string) => `"${value.replace(/"/g, '')}"`;
			const terms = [query.search.trim(), 'is:issue'];
			if (repo) {
				terms.push(`repo:${repo}`);
			}
			if (state !== 'all') {
				terms.push(`is:${state}`);
				if (state === 'closed' && wantDone !== wantCanceled) {
					terms.push(wantDone ? 'reason:completed' : 'reason:"not planned"');
				}
			}
			// Across repositories the list is the user's own, as it is without a search.
			const assignee = query.assignee ?? (repo ? undefined : 'me');
			if (assignee) {
				terms.push(assignee === 'me' ? 'assignee:@me' : assignee === 'none' ? 'no:assignee' : `assignee:${assignee.id}`);
			}
			if (query.grouping?.kind === 'milestone' && repo) {
				if (query.grouping.id === null) {
					terms.push('no:milestone');
				} else {
					// Search knows a milestone by its title only.
					const milestone = (await this.groupings(session, repo, 'milestone')).find(item => item.id === query.grouping!.id);
					if (!milestone) {
						return { items: [], total: 0 };
					}
					terms.push(`milestone:${quote(milestone.name)}`);
				}
			}
			for (const name of query.labels ?? []) {
				terms.push(`label:${quote(name)}`);
			}
			if (since) {
				terms.push(`updated:>=${since}`);
			}
			const response = await session.request({ url: '/search/issues', query: { q: terms.join(' '), sort, order: 'desc', per_page: perPage, page } });
			const data = record(response.data);
			const items = list(data.items).map(item => this.toIssue(session, item, repo)).filter(item => !!item).filter(keep);
			return defined({ items, cursor: nextPage(response.headers), total: typeof data.total_count === 'number' ? data.total_count : undefined });
		}

		const common = { state, labels: query.labels?.length ? query.labels.join(',') : undefined, since, sort, direction: 'desc', per_page: perPage, page };
		let response;
		if (repo) {
			const grouping = query.grouping?.kind === 'milestone' ? query.grouping : undefined;
			const assignee = query.assignee === 'me' ? await this.login(session) : query.assignee === 'none' ? 'none' : query.assignee?.id;
			response = await session.request({
				url: `/repos/${repo}/issues`,
				query: { ...common, milestone: grouping ? grouping.id ?? 'none' : undefined, assignee: assignee || undefined },
			});
		} else {
			response = await session.request({ url: '/issues', query: { filter: 'assigned', ...common } });
		}
		// The issues API lists pull requests too: toIssue leaves them out.
		const items = list(response.data).map(item => this.toIssue(session, item, repo)).filter(item => !!item).filter(keep);
		return defined({ items, cursor: nextPage(response.headers) });
	}

	private async pullRequests(session: ITrackerSession, repo: string, number: number): Promise<IVoltTrackerPullRequest[]> {
		const [owner, name] = repo.split('/');
		const url = session.host === 'github.com' ? 'https://api.github.com/graphql' : `https://${session.host}/api/graphql`;
		let data: unknown;
		try {
			data = await session.graphql(PULL_REQUESTS_QUERY, { owner, name, number }, url);
		} catch {
			// GraphQL needs a token where REST reads a public repository without one.
			return [];
		}
		const issue = record(record(record(data).repository).issue);
		const out = new Map<string, IVoltTrackerPullRequest>();
		const nodes = [
			...list(record(issue.closedByPullRequestsReferences).nodes),
			...list(record(issue.timelineItems).nodes).map(item => record(item).source),
		];
		for (const node of nodes) {
			const item = pullRequest(node);
			if (item && !out.has(item.url.toLowerCase())) {
				out.set(item.url.toLowerCase(), item);
			}
		}
		return [...out.values()];
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const repo = repoOf(ref.scope);
		const api = `/repos/${repo}/issues/${encodeURIComponent(ref.id)}`;
		const json = record((await session.request({ url: api })).data);
		const base = this.toIssue(session, json, repo);
		if (!base) {
			throw new VoltTicketError('notFound', `${repo}#${ref.id} is a pull request, not an issue.`);
		}
		const count = Number(json.comments) || 0;
		const subIssues = record(json.sub_issues_summary);
		// Servers that tell say when there is nothing to ask for; the others are asked.
		const mayHaveParent = !base.parent && !('parent_issue_url' in json && !json.parent_issue_url);
		const mayHaveChildren = !('sub_issues_summary' in json) || (Number(subIssues.total) || 0) > 0;
		const [comments, pullRequests, parentJson, childrenJson] = await Promise.all([
			// The newest page: comments list oldest first.
			count ? optional(session.request({ url: `${api}/comments`, query: { per_page: TICKET_COMMENTS, page: Math.max(1, Math.ceil(count / TICKET_COMMENTS)) } }).then(response => response.data), []) : [],
			this.pullRequests(session, repo, Number(ref.id)),
			mayHaveParent ? optional(session.request({ url: `${api}/parent`, maxAgeMs: META_MAX_AGE }).then(response => response.data), undefined) : undefined,
			mayHaveChildren ? optional(session.request({ url: `${api}/sub_issues`, query: { per_page: 100 } }).then(response => response.data), []) : [],
		]);
		const ticket = githubIssue(json, comments, session.host, repo)!;
		const parent = record(parentJson);
		const children: IVoltTrackerIssueDetail['children'][number][] = [];
		for (const item of list(childrenJson)) {
			const child = record(item);
			const number = text(child.number);
			if (number) {
				// A sub-issue may live in another repository.
				const scope = scopeOf(child) ?? repo;
				children.push({ label: scope === repo ? `#${number}` : `${scope}#${number}`, title: text(child.title), ref: { provider: 'github', host: session.host, scope, id: number }, state: status(child).category });
			}
		}
		return defined({
			...ticket,
			...base,
			parent: base.parent ?? (text(parent.number) ? { label: `#${text(parent.number)}`, title: text(parent.title), ref: { provider: 'github' as const, host: session.host, scope: scopeOf(parent) ?? repo, id: text(parent.number) } } : undefined),
			commentCount: ticket.commentCount,
			pullRequests,
			children,
			transitions: STATUSES,
			activity: [],
		});
	}

	//#endregion

	//#region Changing issues

	private milestoneNumber(grouping: { readonly kind: VoltTrackerGroupingKind; readonly id: string | null }): number | null {
		if (grouping.kind !== 'milestone') {
			throw new VoltTicketError('unsupported', `GitHub issues have milestones, not ${grouping.kind}s.`);
		}
		if (grouping.id === null) {
			return null;
		}
		const number = Number(grouping.id);
		if (!Number.isInteger(number) || number <= 0) {
			throw new VoltTicketError('failed', `"${grouping.id}" is not a milestone of this repository.`);
		}
		return number;
	}

	/** GitHub drops these three without push access and still answers 200: say so instead of pretending. */
	private checkApplied(repo: string, asked: Json, answer: Json): void {
		const dropped: string[] = [];
		if (asked.milestone !== undefined && (text(record(answer.milestone).number) || null) !== (asked.milestone === null ? null : text(asked.milestone))) {
			dropped.push('the milestone');
		}
		if (Array.isArray(asked.labels) && !sameSet(asked.labels as string[], list(answer.labels).map(item => label(item)?.name ?? ''))) {
			dropped.push('labels');
		}
		if (Array.isArray(asked.assignees) && !sameSet(asked.assignees as string[], list(answer.assignees).map(item => text(record(item).login)))) {
			dropped.push('assignees');
		}
		if (dropped.length) {
			const fields = dropped.length > 1 ? `${dropped.slice(0, -1).join(', ')} and ${dropped[dropped.length - 1]}` : dropped[0];
			throw new VoltTicketError('auth', `GitHub ignored the change: your account needs write access to ${repo} to set ${fields}.`);
		}
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		const repo = repoOf(ref.scope);
		if (change.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'GitHub issues have no priority.');
		}
		if (change.dueAt !== undefined) {
			throw new VoltTicketError('unsupported', 'GitHub issues have no due date.');
		}
		const api = `/repos/${repo}/issues/${encodeURIComponent(ref.id)}`;
		const body: Json = {};
		if (change.title !== undefined) {
			body.title = change.title;
		}
		if (change.description !== undefined) {
			body.body = change.description;
		}
		const labelsChange = !!change.addLabelIds?.length || !!change.removeLabelIds?.length;
		// The state it is in decides whether opening is a reopening; labels are set as a whole list.
		const current = change.statusId !== undefined || labelsChange ? record((await session.request({ url: api })).data) : {};
		if (change.statusId !== undefined) {
			if (change.statusId === OPEN.id) {
				body.state = 'open';
				if (current.state === 'closed') {
					body.state_reason = 'reopened';
				}
			} else if (change.statusId === COMPLETED.id || change.statusId === NOT_PLANNED.id) {
				body.state = 'closed';
				body.state_reason = change.statusId === COMPLETED.id ? 'completed' : 'not_planned';
			} else {
				throw new VoltTicketError('failed', `"${change.statusId}" is not a state a GitHub issue can move to.`);
			}
		}
		if (change.assigneeIds !== undefined) {
			body.assignees = [...change.assigneeIds];
		}
		if (labelsChange) {
			const remove = new Set((change.removeLabelIds ?? []).map(name => name.toLowerCase()));
			const names = list(current.labels).map(item => label(item)?.name ?? '').filter(name => name && !remove.has(name.toLowerCase()));
			for (const name of change.addLabelIds ?? []) {
				if (!names.some(item => item.toLowerCase() === name.toLowerCase())) {
					names.push(name);
				}
			}
			body.labels = names;
		}
		if (change.grouping !== undefined) {
			body.milestone = this.milestoneNumber(change.grouping);
		}
		if (Object.keys(body).length) {
			const answer = record((await session.request({ method: 'PATCH', url: api, body })).data);
			this.checkApplied(repo, body, answer);
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `/repos/${repoOf(ref.scope)}/issues/${encodeURIComponent(ref.id)}/comments`, body: { body } });
	}

	/**
	 * GitHub links a pull request to an issue from a closing keyword in the pull request, which is
	 * not Volt's to write here. A comment on the issue naming the pull request is the tracker's own
	 * other way: both pages then show the reference.
	 */
	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		const repo = repoOf(ref.scope);
		const api = `/repos/${repo}/issues/${encodeURIComponent(ref.id)}`;
		const [linked, issue] = await Promise.all([
			this.pullRequests(session, repo, Number(ref.id)),
			session.request({ url: api }),
		]);
		if (linked.some(item => sameUrl(item.url, pullRequest.url))) {
			return;
		}
		// An earlier link is a comment: look from the newest back, a few pages at most.
		const count = Number(record(issue.data).comments) || 0;
		const last = Math.ceil(count / 100);
		const needle = pullRequest.url.trim().replace(/\/+$/, '').toLowerCase();
		for (let page = last; page >= 1 && page > last - 3; page--) {
			const comments = list((await session.request({ url: `${api}/comments`, query: { per_page: 100, page } })).data);
			if (comments.some(item => text(record(item).body).toLowerCase().includes(needle))) {
				return;
			}
		}
		await this.addComment(session, ref, `Pull request: ${pullRequest.url.trim()}`);
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		const repo = repoOf(containerId);
		if (draft.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'GitHub issues have no priority.');
		}
		const body = defined({
			title: draft.title,
			body: draft.description,
			assignees: draft.assigneeIds?.length ? [...draft.assigneeIds] : undefined,
			labels: draft.labelIds?.length ? [...draft.labelIds] : undefined,
			milestone: draft.grouping ? this.milestoneNumber(draft.grouping) ?? undefined : undefined,
		});
		const answer = record((await session.request({ method: 'POST', url: `/repos/${repo}/issues`, body })).data);
		const number = text(answer.number);
		if (!number) {
			throw new VoltTicketError('failed', 'GitHub did not answer with the new issue.');
		}
		if (draft.parent) {
			// GitHub's sub-issues: the parent (by number) adopts the child by its database id.
			const parentNumber = draft.parent.label.replace(/^#/, '');
			await session.request({ method: 'POST', url: `/repos/${repo}/issues/${parentNumber}/sub_issues`, body: { sub_issue_id: Number(answer.id) } });
		}
		// Without push access GitHub drops the milestone, labels and assignees here too. The issue exists
		// all the same, so it is answered as it is rather than as a failure.
		return this.issue(session, { provider: 'github', host: session.host, scope: repo, id: number });
	}

	/** GitHub's REST API deletes no issue: closing it as not planned is what it offers for "this is not to be done". */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'PATCH', url: `/repos/${repoOf(ref.scope)}/issues/${encodeURIComponent(ref.id)}`, body: { state: 'closed', state_reason: 'not_planned' } });
	}

	/**
	 * GitHub's REST API has no relation between issues: a comment naming the other issue is its own
	 * way, and both pages then show the reference. "Duplicate of #12" is the wording GitHub itself
	 * reads as a duplicate.
	 */
	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		const repo = repoOf(ref.scope);
		const other = repoOf(target.scope);
		const mention = `${other.toLowerCase() === repo.toLowerCase() ? '' : other}#${target.id}`;
		const says = kind === 'blocks' ? 'Blocks' : kind === 'blockedBy' ? 'Blocked by' : kind === 'duplicates' ? 'Duplicate of' : 'Related to';
		await this.addComment(session, ref, `${says} ${mention}`);
	}

	//#endregion
}
