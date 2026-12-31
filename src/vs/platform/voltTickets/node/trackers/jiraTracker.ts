/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketRef, jiraIssue, jiraIssueSummary, VoltTicketError, VoltTicketProvider, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerGroupingRef, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerPullRequest, IVoltTrackerStatus, IVoltTrackerUser,
	IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

const LIST_FIELDS = ['summary', 'status', 'assignee', 'reporter', 'priority', 'labels', 'issuetype', 'parent', 'duedate', 'created', 'updated', 'project', 'components', 'fixVersions'];
const DETAIL_FIELDS = [...LIST_FIELDS, 'description', 'comment', 'subtasks'];

/** Sprints and (on Data Center) the epic link are custom fields whose ids differ per site. */
const SPRINT_FIELD_TYPE = 'com.pyxis.greenhopper.jira:gh-sprint';
const EPIC_LINK_FIELD_TYPE = 'com.pyxis.greenhopper.jira:gh-epic-link';
const FIELDS_MAX_AGE = 10 * 60 * 1000;

/** A status id that names a workflow transition rather than a status: see {@link JiraTracker.issue}. */
const TRANSITION_PREFIX = 'transition:';

/** Jira's status categories by the names JQL knows them by. */
const CATEGORY_NAMES: Record<Exclude<VoltTicketState, 'canceled'>, string> = { open: 'To Do', started: 'In Progress', done: 'Done' };

interface IJiraFields {
	readonly sprint?: string;
	readonly epicLink?: string;
}

function statusCategory(value: unknown): VoltTicketState {
	const key = text(record(record(value).statusCategory).key);
	return key === 'done' ? 'done' : key === 'indeterminate' ? 'started' : 'open';
}

/** A status in Jira's words. Its category's color is a name ("blue-gray"), not a color Volt can paint, so none is given. */
function status(value: unknown, id?: string): IVoltTrackerStatus {
	const item = record(value);
	return { id: id ?? text(item.id), name: text(item.name) || 'Open', category: statusCategory(item) };
}

/** The names of a list of named things (components, versions), or undefined when it has none. */
function names(value: unknown): string[] | undefined {
	const found = list(value).map(item => text(record(item).name)).filter(Boolean);
	return found.length ? found : undefined;
}

function user(value: unknown): IVoltTrackerUser | undefined {
	const person = record(value);
	// Cloud names people by `accountId`; Data Center by `name` (the login) and `key`.
	const id = text(person.accountId) || text(person.name) || text(person.key);
	if (!id) {
		return undefined;
	}
	return defined({
		id,
		name: text(person.displayName) || text(person.name) || id,
		login: text(person.name) || undefined,
		avatarUrl: text(record(person.avatarUrls)['48x48']) || undefined,
	});
}

/**
 * A JQL string literal. Quotes and backslashes are escaped so a value can never end the string
 * and add clauses of its own; control characters have no place in a value and are refused.
 */
export function jqlString(value: string): string {
	if (/[\u0000-\u001f\u007f]/.test(value)) {
		throw new VoltTicketError('failed', 'That text has characters Jira cannot search for.');
	}
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** An issue key (`PROJ-12`) or a numeric id: the only things that go into JQL and URLs unquoted. */
function issueKey(value: string): string {
	const key = value.trim().toUpperCase();
	if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key) && !/^\d+$/.test(key)) {
		throw new VoltTicketError('failed', `"${value}" is not a Jira issue key.`);
	}
	return key;
}

function numericId(value: string, what: string): string {
	if (!/^\d+$/.test(value)) {
		throw new VoltTicketError('failed', `"${value}" is not a Jira ${what} id.`);
	}
	return value;
}

/**
 * Rich text for Jira Cloud (ADF): one paragraph per block separated by a blank line, with single
 * line breaks kept inside it. Data Center takes the string as it is.
 */
export function jiraDocument(body: string): Json {
	const content = body.replace(/\r\n?/g, '\n').split(/\n{2,}/).map(block => block.trim()).filter(Boolean).map(block => {
		const inline: Json[] = [];
		for (const [index, line] of block.split('\n').entries()) {
			if (index > 0) {
				inline.push({ type: 'hardBreak' });
			}
			if (line) {
				inline.push({ type: 'text', text: line });
			}
		}
		return { type: 'paragraph', content: inline };
	});
	return { type: 'doc', version: 1, content };
}

/** `#45` or `!12` when the URL is a pull or merge request on GitHub, GitLab or Bitbucket. */
function pullRequestLabel(url: string): string | undefined {
	const match = /^https?:\/\/[^/]+\/.+?\/(pull|pulls|pull-requests|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url);
	return match ? `${match[1] === 'merge_requests' ? '!' : '#'}${match[2]}` : undefined;
}

/**
 * The sprint an issue is in, from the sprint field: the active one, else the last it was put in.
 * Cloud sends objects; older Data Center sends
 * `com.atlassian.greenhopper.service.sprint.Sprint@1f[id=7,rapidViewId=2,state=ACTIVE,name=Sprint 3,...]`.
 */
function sprintOf(value: unknown): IVoltTrackerGroupingRef | undefined {
	const sprints = list(value).map(item => {
		if (typeof item === 'string') {
			const inner = /\[(.*)\]\s*$/.exec(item)?.[1] ?? '';
			return { id: /(?:^|,)id=(\d+)/.exec(inner)?.[1] ?? '', name: /(?:^|,)name=([^,]*)/.exec(inner)?.[1] ?? '', state: (/(?:^|,)state=([A-Za-z]+)/.exec(inner)?.[1] ?? '').toLowerCase() };
		}
		const sprint = record(item);
		return { id: text(sprint.id), name: text(sprint.name), state: text(sprint.state).toLowerCase() };
	}).filter(sprint => sprint.id);
	const sprint = sprints.find(item => item.state === 'active') ?? sprints[sprints.length - 1];
	return sprint ? { kind: 'sprint', id: sprint.id, name: sprint.name || `Sprint ${sprint.id}` } : undefined;
}

export class JiraTracker implements ITrackerAdapter {

	readonly provider: VoltTicketProvider = 'jira';

	//#region Where things are

	/** Cloud speaks REST v3 (rich text as ADF, people by account id); Data Center v2. The gateway of an OAuth connection is Cloud too. */
	private cloud(session: ITrackerSession): boolean {
		return session.host.toLowerCase().endsWith('.atlassian.net');
	}

	private api(session: ITrackerSession, path: string): string {
		return `${session.apiBase}/rest/api/${this.cloud(session) ? '3' : '2'}${path}`;
	}

	private agile(session: ITrackerSession, path: string): string {
		return `${session.apiBase}/rest/agile/1.0${path}`;
	}

	private ref(session: ITrackerSession, key: string): IVoltTicketRef {
		return { provider: 'jira', host: session.host, id: key };
	}

	private richText(session: ITrackerSession, body: string): unknown {
		return this.cloud(session) ? jiraDocument(body) : body;
	}

	/** The ids of the site's sprint and epic-link fields. A credential that may not list fields gets issues without sprints. */
	private async fields(session: ITrackerSession): Promise<IJiraFields> {
		let all: unknown[];
		try {
			all = list((await session.request({ url: this.api(session, '/field'), maxAgeMs: FIELDS_MAX_AGE })).data);
		} catch {
			return {};
		}
		const byType = (type: string) => text(record(all.find(item => record(record(item).schema).custom === type)).id) || undefined;
		return defined({ sprint: byType(SPRINT_FIELD_TYPE), epicLink: byType(EPIC_LINK_FIELD_TYPE) });
	}

	//#endregion

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const me = record((await session.request({ url: this.api(session, '/myself') })).data);
		const id = text(me.accountId) || text(me.name) || text(me.key);
		if (!id) {
			throw new VoltTicketError('auth', 'Jira did not say whose token this is.');
		}
		return defined({
			id,
			name: text(me.displayName) || text(me.name) || id,
			login: text(me.name) || undefined,
			email: text(me.emailAddress) || undefined,
			avatarUrl: text(record(me.avatarUrls)['48x48']) || undefined,
		});
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		// A connection is one site. Its title is a nicety: a token that cannot read it still has a site.
		let name = '';
		try {
			name = text(record((await session.request({ url: this.api(session, '/serverInfo'), maxAgeMs: FIELDS_MAX_AGE })).data).serverTitle);
		} catch {
			// The host names it.
		}
		return [{ id: session.host, name: name || session.host, url: `https://${session.host}` }];
	}

	async containers(session: ITrackerSession, _workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const startAt = Number(cursor) || 0;
		const container = (item: unknown): IVoltTrackerContainer => {
			const project = record(item);
			const key = text(project.key);
			return defined({
				id: key,
				workspaceId: session.host,
				name: text(project.name) || key,
				key,
				url: `https://${session.host}/browse/${key}`,
				description: text(project.description) || undefined,
				avatarUrl: text(record(project.avatarUrls)['48x48']) || undefined,
				// Whether the project has sprints takes a board lookup; `groupings('sprint')` answers [] when it has none.
				groupingKinds: ['epic', 'sprint'] as VoltTrackerGroupingKind[],
				archived: project.archived === true ? true : undefined,
				raw: defined({ id: text(project.id) || undefined, projectTypeKey: text(project.projectTypeKey) || undefined, style: text(project.style) || undefined }),
			});
		};
		try {
			const page = record((await session.request({ url: this.api(session, '/project/search'), query: { startAt, maxResults: 50, orderBy: 'name' } })).data);
			const values = list(page.values);
			const next = startAt + values.length;
			const more = page.isLast === false || (typeof page.total === 'number' && next < page.total && values.length > 0);
			return defined({ items: values.map(container).filter(item => item.id), cursor: more ? String(next) : undefined, total: typeof page.total === 'number' ? page.total : undefined });
		} catch (err) {
			if (this.cloud(session) || !(err instanceof VoltTicketError) || err.code !== 'notFound') {
				throw err;
			}
		}
		// Data Center before 9: no paged search, the whole list at once.
		const all = list((await session.request({ url: this.api(session, '/project') })).data).map(container).filter(item => item.id);
		return { items: all.sort((a, b) => a.name.localeCompare(b.name)), total: all.length };
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind === 'epic') {
			return this.epics(session, containerId);
		}
		if (kind === 'sprint') {
			return this.sprints(session, containerId);
		}
		return [];
	}

	private async epics(session: ITrackerSession, projectKey: string): Promise<IVoltTrackerGrouping[]> {
		const jql = `project = ${jqlString(projectKey)} AND issuetype = Epic AND statusCategory != Done ORDER BY rank`;
		const page = await this.search(session, jql, ['summary', 'status'], 100, undefined);
		return page.issues.map((item): IVoltTrackerGrouping => {
			const issue = record(item);
			const fields = record(issue.fields);
			const key = text(issue.key);
			return defined({
				kind: 'epic' as const, id: key, label: key, name: text(fields.summary) || key,
				state: text(record(fields.status).name) || undefined,
				phase: statusCategory(fields.status) === 'started' ? 'current' as const : 'upcoming' as const,
				url: `https://${session.host}/browse/${key}`,
			});
		}).filter(epic => epic.id);
	}

	private async sprints(session: ITrackerSession, projectKey: string): Promise<IVoltTrackerGrouping[]> {
		let boards: unknown[];
		try {
			boards = list(record((await session.request({ url: this.agile(session, '/board'), query: { projectKeyOrId: projectKey, type: 'scrum', maxResults: 5 } })).data).values);
		} catch (err) {
			// Jira without Jira Software has no boards at all.
			if (err instanceof VoltTicketError && (err.code === 'notFound' || err.code === 'unsupported')) {
				return [];
			}
			throw err;
		}
		const seen = new Map<string, IVoltTrackerGrouping>();
		const read = async (boardId: string, state: string): Promise<unknown[]> => {
			try {
				return list(record((await session.request({ url: this.agile(session, `/board/${encodeURIComponent(boardId)}/sprint`), query: { state, maxResults: 50 } })).data).values);
			} catch (err) {
				// A board that has no sprints (kanban, or a team-managed board with them off) answers 400.
				if (err instanceof VoltTicketError && err.code !== 'auth' && err.code !== 'network' && err.code !== 'rateLimit') {
					return [];
				}
				throw err;
			}
		};
		for (const board of boards.slice(0, 2)) {
			const boardId = text(record(board).id);
			if (!boardId) {
				continue;
			}
			const [open, closed] = await Promise.all([read(boardId, 'active,future'), read(boardId, 'closed')]);
			// Closed sprints come oldest first: the last five are the newest.
			for (const item of [...open, ...closed.slice(-5)]) {
				const sprint = record(item);
				const id = text(sprint.id);
				const state = text(sprint.state).toLowerCase();
				if (!id || seen.has(id)) {
					continue;
				}
				seen.set(id, defined({
					kind: 'sprint' as const, id, name: text(sprint.name) || `Sprint ${id}`, state: state || undefined,
					phase: state === 'active' ? 'current' as const : state === 'future' ? 'upcoming' as const : state === 'closed' ? 'past' as const : undefined,
					startsAt: time(sprint.startDate), endsAt: time(sprint.endDate),
					raw: defined({ boardId, goal: text(sprint.goal) || undefined }),
				}));
			}
		}
		const order = { current: 0, upcoming: 1, past: 2 };
		return [...seen.values()].sort((a, b) => (order[a.phase ?? 'past'] - order[b.phase ?? 'past'])
			|| (a.phase === 'past' ? (b.endsAt ?? 0) - (a.endsAt ?? 0) : (a.startsAt ?? Number.MAX_SAFE_INTEGER) - (b.startsAt ?? Number.MAX_SAFE_INTEGER)));
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const project = encodeURIComponent(containerId);
		const optional = async <T>(read: Promise<T>, fallback: T): Promise<T> => {
			try {
				return await read;
			} catch (err) {
				if (err instanceof VoltTicketError && (err.code === 'auth' || err.code === 'network' || err.code === 'rateLimit')) {
					throw err;
				}
				return fallback;
			}
		};
		const [byType, labelPage, people, priorityList] = await Promise.all([
			session.request({ url: this.api(session, `/project/${project}/statuses`) }).then(answer => list(answer.data)),
			// Only Cloud lists a site's labels.
			this.cloud(session) ? optional(session.request({ url: this.api(session, '/label'), query: { maxResults: 200 } }).then(answer => list(record(answer.data).values)), []) : Promise.resolve([]),
			optional(session.request({ url: this.api(session, '/user/assignable/search'), query: { project: containerId, maxResults: 100 } }).then(answer => list(answer.data)), []),
			optional(session.request({ url: this.api(session, '/priority'), maxAgeMs: FIELDS_MAX_AGE }).then(answer => list(answer.data)), []),
		]);
		// Statuses come per issue type; the project's set is their union, in the order first met.
		const statuses = new Map<string, IVoltTrackerStatus>();
		for (const type of byType) {
			for (const item of list(record(type).statuses)) {
				const entry = status(item);
				if (entry.id && !statuses.has(entry.id)) {
					statuses.set(entry.id, entry);
				}
			}
		}
		const order: Record<VoltTicketState, number> = { open: 0, started: 1, done: 2, canceled: 3 };
		return {
			statuses: [...statuses.values()].sort((a, b) => order[a.category] - order[b.category]).map((entry, position) => ({ ...entry, position })),
			labels: labelPage.map(text).filter(Boolean).map((name): IVoltTrackerLabel => ({ id: name, name })),
			members: people.map(user).filter((member): member is IVoltTrackerUser => !!member),
			priorities: priorityList.map((item, rank): IVoltTrackerPriority => ({ id: text(record(item).id), name: text(record(item).name), rank })).filter(item => item.id),
		};
	}

	//#region Reading issues

	/** The JQL a query comes down to. Public for the tests. */
	jql(session: ITrackerSession, query: IVoltTrackerIssueQuery): string {
		const clauses: string[] = [];
		if (query.containerId) {
			clauses.push(`project = ${jqlString(query.containerId)}`);
		}
		const grouping = query.grouping;
		if (grouping?.kind === 'epic') {
			// Cloud folded the epic link into `parent`; Data Center still has the field.
			const field = this.cloud(session) ? 'parent' : '"Epic Link"';
			clauses.push(grouping.id === null ? `${field} is EMPTY` : `${field} = ${issueKey(grouping.id)}`);
		} else if (grouping?.kind === 'sprint') {
			clauses.push(grouping.id === null ? 'sprint is EMPTY' : `sprint = ${numericId(grouping.id, 'sprint')}`);
		}
		// With no project, the list is the user's own unfinished work across the site.
		const assignee = query.assignee ?? (query.containerId ? undefined : 'me');
		if (assignee === 'me') {
			clauses.push('assignee = currentUser()');
		} else if (assignee === 'none') {
			clauses.push('assignee is EMPTY');
		} else if (assignee) {
			clauses.push(`assignee = ${jqlString(assignee.id)}`);
		}
		// Jira has three categories and none for "canceled": asking for it adds nothing of its own.
		const states = query.states ?? ['open', 'started'];
		const categories = (['open', 'started', 'done'] as const).filter(state => states.includes(state));
		if (!query.containerId && !query.states) {
			clauses.push('statusCategory != Done');
		} else if (categories.length > 0 && categories.length < 3) {
			clauses.push(`statusCategory in (${categories.map(state => jqlString(CATEGORY_NAMES[state])).join(', ')})`);
		} else if (categories.length === 0) {
			// Only canceled was asked for, which Jira cannot tell from done: nothing matches rather than everything.
			clauses.push('statusCategory in ("Done") AND statusCategory not in ("Done")');
		}
		const search = query.search?.trim();
		if (search) {
			// A trailing `*` makes the last word a prefix; it only means that after a word character.
			const prefix = /[\p{L}\p{N}]$/u.test(search) ? `${search}*` : search;
			const arms = [`summary ~ ${jqlString(prefix)}`, `description ~ ${jqlString(search)}`];
			if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(search)) {
				arms.push(`key = ${jqlString(search.toUpperCase())}`);
			}
			clauses.push(`(${arms.join(' OR ')})`);
		}
		if (query.labels?.length) {
			clauses.push(`labels in (${query.labels.map(jqlString).join(', ')})`);
		}
		if (query.updatedSince !== undefined) {
			// A written date is read in the account's time zone, which Volt does not know. Minutes
			// back from now mean the same everywhere; one more covers the rounding.
			const minutes = Math.max(1, Math.ceil((Date.now() - query.updatedSince) / 60_000) + 1);
			clauses.push(`updated >= "-${minutes}m"`);
		}
		const order = query.sort === 'created' ? 'created DESC' : query.sort === 'priority' ? 'priority DESC, updated DESC' : 'updated DESC';
		return `${clauses.join(' AND ')}${clauses.length ? ' ' : ''}ORDER BY ${order}`;
	}

	/** One page of a JQL search, in each edition's own way. */
	private async search(session: ITrackerSession, jql: string, fields: readonly string[], maxResults: number, cursor: string | undefined): Promise<{ issues: unknown[]; cursor?: string; total?: number }> {
		if (this.cloud(session)) {
			// Cloud removed `/search`; `/search/jql` pages by token and gives no total.
			const page = record((await session.request({ method: 'POST', url: this.api(session, '/search/jql'), body: defined({ jql, maxResults, fields: [...fields], nextPageToken: cursor }) })).data);
			return defined({ issues: list(page.issues), cursor: text(page.nextPageToken) || undefined });
		}
		const startAt = Number(cursor) || 0;
		const page = record((await session.request({ url: this.api(session, '/search'), query: { jql, startAt, maxResults, fields: fields.join(',') } })).data);
		const issues = list(page.issues);
		const total = typeof page.total === 'number' ? page.total : undefined;
		const next = startAt + issues.length;
		return defined({ issues, cursor: total !== undefined && issues.length > 0 && next < total ? String(next) : undefined, total });
	}

	private trackerIssue(session: ITrackerSession, json: unknown, fieldIds: IJiraFields): IVoltTrackerIssue | undefined {
		const base = jiraIssueSummary(json, session.host);
		if (!base) {
			return undefined;
		}
		const issue = record(json);
		const fields = record(issue.fields);
		const assignee = user(fields.assignee);
		const project = record(fields.project);
		const parent = record(fields.parent);
		const parentKey = text(parent.key).toUpperCase();
		const parentFields = record(parent.fields);
		const parentType = record(parentFields.issuetype);
		const groupings: IVoltTrackerGroupingRef[] = [];
		// On Cloud an epic is the issue's parent; a sub-task's parent is an ordinary issue.
		const parentIsEpic = !!parentKey && (text(parentType.name) === 'Epic' || parentType.hierarchyLevel === 1);
		if (parentIsEpic) {
			groupings.push({ kind: 'epic', id: parentKey, name: text(parentFields.summary) || parentKey });
		} else if (fieldIds.epicLink && text(fields[fieldIds.epicLink])) {
			const epicKey = text(fields[fieldIds.epicLink]).toUpperCase();
			groupings.push({ kind: 'epic', id: epicKey, name: epicKey });
		}
		const sprint = fieldIds.sprint ? sprintOf(fields[fieldIds.sprint]) : undefined;
		if (sprint) {
			groupings.push(sprint);
		}
		const priority = record(fields.priority);
		const due = text(fields.duedate);
		return {
			...base,
			id: text(issue.id) || base.ref.id,
			connectionId: session.connectionId,
			status: status(fields.status),
			assigneeUsers: assignee ? [assignee] : [],
			labelItems: base.labels.map(name => ({ id: name, name })),
			groupings,
			...defined({
				creator: user(fields.reporter),
				components: names(fields.components),
				fixVersions: names(fields.fixVersions),
			}),
			...defined({
				priority: text(priority.id) ? { id: text(priority.id), name: text(priority.name) } : undefined,
				container: text(project.key) ? { id: text(project.key), name: text(project.name) || text(project.key), key: text(project.key) } : undefined,
				parent: parentKey && !parentIsEpic ? { label: parentKey, title: text(parentFields.summary), ref: this.ref(session, parentKey) } : undefined,
				type: text(record(fields.issuetype).name) || undefined,
				dueAt: due ? time(due) : undefined,
				createdAt: time(fields.created),
			}),
		};
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const fieldIds = await this.fields(session);
		const names = [...LIST_FIELDS, ...(fieldIds.sprint ? [fieldIds.sprint] : []), ...(fieldIds.epicLink && !this.cloud(session) ? [fieldIds.epicLink] : [])];
		const limit = Math.max(1, Math.min(query.limit ?? 50, 100));
		const page = await this.search(session, this.jql(session, query), names, limit, query.cursor);
		const items = page.issues.map(item => this.trackerIssue(session, item, fieldIds)).filter((item): item is IVoltTrackerIssue => !!item);
		return defined({ items, cursor: page.cursor, total: page.total });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const key = issueKey(ref.id);
		const fieldIds = await this.fields(session);
		const names = [...DETAIL_FIELDS, ...(fieldIds.sprint ? [fieldIds.sprint] : []), ...(fieldIds.epicLink && !this.cloud(session) ? [fieldIds.epicLink] : [])];
		const [issueAnswer, transitions, links] = await Promise.all([
			session.request({ url: this.api(session, `/issue/${key}`), query: { fields: names.join(',') } }),
			this.transitions(session, key),
			session.request({ url: this.api(session, `/issue/${key}/remotelink`) }).then(answer => list(answer.data)),
		]);
		const base = this.trackerIssue(session, issueAnswer.data, fieldIds);
		const ticket = jiraIssue(issueAnswer.data, session.host);
		if (!base || !ticket) {
			throw new VoltTicketError('notFound', `Jira has no issue ${key}.`);
		}
		const pullRequests: IVoltTrackerPullRequest[] = [];
		for (const item of links) {
			const object = record(record(item).object);
			const url = text(object.url);
			const label = pullRequestLabel(url);
			// A remote link says whether it is "resolved", not whether a pull request merged: no state is claimed.
			if (label && !pullRequests.some(pr => pr.url === url)) {
				pullRequests.push(defined({ url, title: text(object.title) || undefined, label }));
			}
		}
		return {
			...base,
			body: ticket.body,
			...defined({ author: ticket.author }),
			comments: ticket.comments,
			commentCount: ticket.commentCount,
			pullRequests,
			children: list(record(record(issueAnswer.data).fields).subtasks).map(item => {
				const child = record(item);
				const childKey = text(child.key).toUpperCase();
				const childFields = record(child.fields);
				return { label: childKey, title: text(childFields.summary), ref: this.ref(session, childKey), state: statusCategory(childFields.status) };
			}).filter(child => child.label),
			// Jira moves an issue only along its workflow: each way out is a transition, and its id
			// is what a status change must name. The status the issue is in is not among them.
			transitions: transitions.map(transition => status(transition.to, `${TRANSITION_PREFIX}${transition.id}`)),
			// The changelog is a separate, heavy read.
			activity: [],
		};
	}

	private async transitions(session: ITrackerSession, key: string): Promise<{ id: string; to: Json }[]> {
		const data = record((await session.request({ url: this.api(session, `/issue/${key}/transitions`) })).data);
		return list(data.transitions).map(item => ({ id: text(record(item).id), to: record(record(item).to) })).filter(item => item.id);
	}

	//#endregion

	//#region Changing issues

	/** The `fields` of a create or an edit that both share. */
	private writeFields(session: ITrackerSession, change: Pick<IVoltTrackerIssueChange, 'title' | 'description' | 'assigneeIds' | 'priorityId' | 'dueAt'>, epic: { readonly id: string | null } | undefined, fieldIds: IJiraFields): Json {
		const fields: Json = {};
		if (change.title !== undefined) {
			fields.summary = change.title;
		}
		if (change.description !== undefined) {
			fields.description = this.richText(session, change.description);
		}
		if (change.assigneeIds !== undefined) {
			const id = change.assigneeIds[0];
			fields.assignee = id === undefined ? null : this.cloud(session) ? { accountId: id } : { name: id };
		}
		if (change.priorityId !== undefined) {
			fields.priority = change.priorityId === null ? null : { id: change.priorityId };
		}
		if (change.dueAt !== undefined) {
			fields.duedate = change.dueAt === null ? null : new Date(change.dueAt).toISOString().slice(0, 10);
		}
		if (epic) {
			const key = epic.id === null ? null : issueKey(epic.id);
			if (this.cloud(session)) {
				fields.parent = key === null ? null : { key };
			} else if (fieldIds.epicLink) {
				fields[fieldIds.epicLink] = key;
			} else {
				throw new VoltTicketError('unsupported', 'This Jira has no epic link field.');
			}
		}
		return fields;
	}

	private async moveToSprint(session: ITrackerSession, key: string, sprintId: string | null): Promise<void> {
		if (sprintId === null) {
			await session.request({ method: 'POST', url: this.agile(session, '/backlog/issue'), body: { issues: [key] } });
		} else {
			await session.request({ method: 'POST', url: this.agile(session, `/sprint/${numericId(sprintId, 'sprint')}/issue`), body: { issues: [key] } });
		}
	}

	private async moveToStatus(session: ITrackerSession, key: string, statusId: string): Promise<void> {
		let transitionId = statusId.startsWith(TRANSITION_PREFIX) ? statusId.slice(TRANSITION_PREFIX.length) : undefined;
		if (transitionId === undefined) {
			// A status from the project's list: it is reachable only if a transition leads there now.
			const transitions = await this.transitions(session, key);
			transitionId = transitions.find(transition => text(transition.to.id) === statusId)?.id;
			if (transitionId === undefined) {
				const current = record((await session.request({ url: this.api(session, `/issue/${key}`), query: { fields: 'status' } })).data);
				if (text(record(record(current.fields).status).id) === statusId) {
					return;
				}
				let name = statusId;
				try {
					name = text(record((await session.request({ url: this.api(session, `/status/${encodeURIComponent(statusId)}`) })).data).name) || statusId;
				} catch {
					// The id names it.
				}
				throw new VoltTicketError('unsupported', `Jira's workflow does not allow moving ${key} to ${name} from here.`);
			}
		}
		await session.request({ method: 'POST', url: this.api(session, `/issue/${key}/transitions`), body: { transition: { id: transitionId } } });
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		const key = issueKey(ref.id);
		const grouping = change.grouping;
		if (grouping && grouping.kind !== 'epic' && grouping.kind !== 'sprint') {
			throw new VoltTicketError('unsupported', `Jira issues have no ${grouping.kind}.`);
		}
		const epic = grouping?.kind === 'epic' ? grouping : undefined;
		const fields = this.writeFields(session, change, epic, epic && !this.cloud(session) ? await this.fields(session) : {});
		const labels = [...(change.addLabelIds ?? []).map(add => ({ add })), ...(change.removeLabelIds ?? []).map(remove => ({ remove }))];
		if (Object.keys(fields).length || labels.length) {
			await session.request({ method: 'PUT', url: this.api(session, `/issue/${key}`), body: defined({ fields: Object.keys(fields).length ? fields : undefined, update: labels.length ? { labels } : undefined }) });
		}
		if (grouping?.kind === 'sprint') {
			await this.moveToSprint(session, key, grouping.id);
		}
		// Last: it is the one step the workflow may refuse, and the rest should stand when it does.
		if (change.statusId !== undefined) {
			await this.moveToStatus(session, key, change.statusId);
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: this.api(session, `/issue/${issueKey(ref.id)}/comment`), body: { body: this.richText(session, body) } });
	}

	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		// The global id is the link's identity: sending the same one again updates it instead of adding another.
		await session.request({
			method: 'POST', url: this.api(session, `/issue/${issueKey(ref.id)}/remotelink`),
			body: { globalId: pullRequest.url, object: { url: pullRequest.url, title: pullRequest.title ?? pullRequest.url, icon: {} } },
		});
	}

	/** The project's sub-task issue type ("Subtask" on Cloud, "Sub-task" on older sites), by id. */
	private async subtaskType(session: ITrackerSession, projectKey: string): Promise<string> {
		const answer = record((await session.request({ url: this.api(session, `/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`), maxAgeMs: FIELDS_MAX_AGE })).data);
		const types = list(answer.issueTypes ?? answer.values);
		const found = types.map(record).find(type => type.subtask === true);
		if (!found || !text(found.id)) {
			throw new VoltTicketError('unsupported', `Project ${projectKey} has no sub-task issue type.`);
		}
		return text(found.id);
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		const grouping = draft.grouping;
		if (grouping && grouping.kind !== 'epic' && grouping.kind !== 'sprint') {
			throw new VoltTicketError('unsupported', `Jira issues have no ${grouping.kind}.`);
		}
		const epic = grouping?.kind === 'epic' ? grouping : undefined;
		// Under an epic a child is a plain task with the epic as parent; under anything else it is a sub-task.
		const subtask = draft.parent && !draft.parent.epic ? await this.subtaskType(session, containerId) : undefined;
		const fields: Json = {
			project: { key: containerId },
			issuetype: subtask ? { id: subtask } : { name: 'Task' },
			...(draft.parent ? { parent: { key: draft.parent.label } } : {}),
			...this.writeFields(session, defined({ title: draft.title, description: draft.description, assigneeIds: draft.assigneeIds?.length ? draft.assigneeIds : undefined, priorityId: draft.priorityId }), epic, epic && !this.cloud(session) ? await this.fields(session) : {}),
			...(draft.labelIds?.length ? { labels: [...draft.labelIds] } : {}),
		};
		const created = record((await session.request({ method: 'POST', url: this.api(session, '/issue'), body: { fields } })).data);
		const key = text(created.key).toUpperCase();
		if (!key) {
			throw new VoltTicketError('failed', 'Jira did not create the issue.');
		}
		// A new issue starts where its workflow starts; a sprint and another status are moves made after.
		if (grouping?.kind === 'sprint') {
			await this.moveToSprint(session, key, grouping.id);
		}
		if (draft.statusId !== undefined) {
			await this.moveToStatus(session, key, draft.statusId);
		}
		return this.issue(session, this.ref(session, key));
	}

	/** Jira refuses an issue that has subtasks, and an account without the project's delete permission: its answer is passed on. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: this.api(session, `/issue/${issueKey(ref.id)}`) });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		const own = { key: issueKey(ref.id) };
		const other = { key: issueKey(target.id) };
		// Jira's link reads from the inward issue: "inward blocks outward", "inward duplicates outward".
		const [inwardIssue, outwardIssue] = kind === 'blockedBy' ? [other, own] : [own, other];
		const name = kind === 'relates' ? 'Relates' : kind === 'duplicates' ? 'Duplicate' : 'Blocks';
		await session.request({ method: 'POST', url: this.api(session, '/issueLink'), body: { type: { name }, inwardIssue, outwardIssue } });
	}

	//#endregion
}
