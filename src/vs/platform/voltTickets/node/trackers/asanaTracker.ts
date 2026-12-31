/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, ticketLabel, ticketUrl, VoltTicketError, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerActivity, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';
import { trelloListCategory } from './trelloTracker.js';

const HOST = 'app.asana.com';
/** Asana's own page size limit. */
const PAGE = 100;
/** The most pages one call reads. */
const MAX_PAGES = 5;
/** Sections, workspaces and projects change rarely, and most reads need them. */
const NAMES_MAX_AGE = 60_000;

const PHOTO = 'photo.image_60x60';
const PROJECT_FIELDS = 'name,notes,archived,permalink_url,workspace.gid';
const TASK_FIELDS = [
	'name', 'completed', 'created_at', 'modified_at', 'due_on', 'due_at', 'permalink_url', 'resource_subtype',
	'assignee.name', 'assignee.email', `assignee.${PHOTO}`, 'tags.name', 'tags.color', 'parent.name',
	'memberships.project.name', 'memberships.section.name',
].join(',');

/** The two states of a task that stands in no section: a subtask, or a task in no project. */
const INCOMPLETE: IVoltTrackerStatus = { id: 'incomplete', name: 'Incomplete', category: 'open' };
const COMPLETED: IVoltTrackerStatus = { id: 'completed', name: 'Completed', category: 'done' };

/** Asana names its tag colors (`dark-pink`, `light-teal`); these stand close to them. */
const TAG_COLORS: Readonly<Record<string, string>> = {
	pink: '#e774bb', green: '#4bce97', blue: '#579dff', red: '#f87168', teal: '#6cc3e0',
	brown: '#b38b6d', orange: '#fea362', purple: '#9f8fef', 'warm-gray': '#8590a2',
};

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;
const task = (id: string): string => `/tasks/${encodeURIComponent(id)}`;

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/**
 * Which of Volt's kinds a section comes down to, by its name, as a Trello list does. Here the
 * answer also completes tasks, so "Not done" and "Not started" must not read as their opposite.
 */
export function asanaSectionCategory(name: string): VoltTicketState {
	return /\bnot\b/i.test(name) ? 'open' : trelloListCategory(name);
}

function user(json: unknown): IVoltTrackerUser | undefined {
	const item = record(json);
	const id = text(item.gid);
	return id ? defined({ id, name: text(item.name) || text(item.email) || id, login: text(item.email) || undefined, avatarUrl: text(record(item.photo).image_60x60) || undefined }) : undefined;
}

function tag(json: unknown): IVoltTrackerLabel | undefined {
	const item = record(json);
	const id = text(item.gid);
	const name = text(item.name);
	const color = text(item.color);
	return id && name ? defined({ id, name, color: TAG_COLORS[color.replace(/^(dark|light)-/, '')] ?? hexColor(color) }) : undefined;
}

function sectionStatus(json: unknown, position?: number): IVoltTrackerStatus | undefined {
	const section = record(json);
	const id = text(section.gid);
	const name = text(section.name);
	return id ? defined({ id, name, category: asanaSectionCategory(name), position }) : undefined;
}

/** One place a page of tasks is read from, and where in it the page starts. */
interface ITaskSource {
	readonly id: string;
	readonly url: string;
	readonly query: Readonly<Record<string, string | undefined>>;
}

/** `<source>:<offset>`: a workspace (or project) and Asana's own page token within it. */
function parseCursor(cursor: string | undefined): { readonly source?: string; readonly offset?: string } {
	const at = cursor?.indexOf(':') ?? -1;
	return cursor && at > 0 ? defined({ source: cursor.slice(0, at), offset: cursor.slice(at + 1) || undefined }) : {};
}

/**
 * Asana: Workspace > Project > Section > Task. The section a task stands in is its status, in the
 * board's order; apart from it a task is completed or not, and completed wins. Moving a task to a
 * section that reads as done completes it, and moving it to any other reopens it. There are no
 * priorities, epics or sprints of Asana's own, and none are made up here.
 */
export class AsanaTracker implements ITrackerAdapter {

	readonly provider = 'asana' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const { data } = await session.request({ url: '/users/me', query: { opt_fields: `name,email,${PHOTO}` } });
		const me = record(record(data).data);
		const id = text(me.gid);
		if (!id) {
			throw new VoltTicketError('failed', 'Asana did not say whose token this is.');
		}
		const email = text(me.email) || undefined;
		return defined({ id, name: text(me.name) || email || id, email, avatarUrl: text(record(me.photo).image_60x60) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const items = await this.all(session, '/workspaces', { opt_fields: 'name' }, NAMES_MAX_AGE);
		return items.map(record).filter(item => text(item.gid)).map(item => ({ id: text(item.gid), name: text(item.name) || text(item.gid) }));
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		// Projects are listed per workspace: with none named, the pages go through them one after another.
		const ids = workspaceId ? [workspaceId] : (await this.workspaces(session)).map(item => item.id);
		const from = parseCursor(cursor);
		const at = from.source ? ids.indexOf(from.source) : 0;
		const workspace = ids[at];
		if (!workspace) {
			return { items: [] };
		}
		const { data } = await session.request({ url: '/projects', query: { workspace, archived: false, limit: PAGE, offset: from.offset, opt_fields: PROJECT_FIELDS } });
		const items = list(record(data).data).map(record).filter(item => text(item.gid)).map((project): IVoltTrackerContainer => defined({
			id: text(project.gid),
			workspaceId: text(record(project.workspace).gid) || workspace,
			name: text(project.name) || text(project.gid),
			url: text(project.permalink_url) || undefined,
			description: text(project.notes) || undefined,
			groupingKinds: ['list'] as const,
			archived: project.archived === true ? true : undefined,
		}));
		const offset = text(record(record(data).next_page).offset);
		return defined({ items, cursor: offset ? `${workspace}:${offset}` : ids[at + 1] ? `${ids[at + 1]}:` : undefined });
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind !== 'list') {
			throw new VoltTicketError('unsupported', `An Asana project has sections, not ${kind}s.`);
		}
		const sections = await this.sections(session, containerId, 0);
		return sections.map(item => ({ kind: 'list' as const, id: item.id, name: item.name, state: item.category, raw: { position: item.position } }));
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const [statuses, answer] = await Promise.all([
			this.sections(session, containerId, 0),
			session.request({ url: `/projects/${encodeURIComponent(containerId)}`, query: { opt_fields: `workspace.gid,members.name,members.email,members.${PHOTO}` } }),
		]);
		const project = record(record(answer.data).data);
		const workspace = text(record(project.workspace).gid);
		const projectMembers = list(project.members);
		const [tags, members] = await Promise.all([
			workspace ? this.all(session, `/workspaces/${encodeURIComponent(workspace)}/tags`, { opt_fields: 'name,color' }) : [],
			// A project shared with a whole team may name no members of its own: anyone in the workspace can be assigned.
			projectMembers.length || !workspace ? projectMembers : this.all(session, '/users', { workspace, opt_fields: `name,email,${PHOTO}` }),
		]);
		return { statuses, labels: tags.map(tag).filter(isPresent), members: members.map(user).filter(isPresent), priorities: [] };
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		if (query.grouping && (query.grouping.kind !== 'list' || query.grouping.id === null)) {
			// Every task of a project stands in a section, so "in no section" is nothing, and so is a kind Asana lacks.
			return { items: [] };
		}
		if (!query.containerId && query.assignee === 'none') {
			throw new VoltTicketError('unsupported', 'Asana lists unassigned tasks only within a project.');
		}
		const limit = Math.max(1, Math.min(PAGE, Math.floor(query.limit ?? 50)));
		const [sources, sections, assigneeId] = await Promise.all([
			this.sources(session, query, states.includes('done')),
			query.containerId ? this.sections(session, query.containerId, NAMES_MAX_AGE) : [],
			query.assignee === 'me' && query.containerId ? this.me(session) : typeof query.assignee === 'object' ? query.assignee.id : undefined,
		]);
		const byId = new Map(sections.map(item => [item.id, item]));
		const search = query.search?.trim().toLowerCase();
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());
		const matches = (issue: IVoltTrackerIssue): boolean => {
			if (!states.includes(issue.state) || (query.grouping && issue.status.id !== query.grouping.id)) {
				return false;
			}
			if (query.assignee === 'none' ? issue.assigneeUsers.length : assigneeId && !issue.assigneeUsers.some(item => item.id === assigneeId)) {
				return false;
			}
			if (query.updatedSince !== undefined && (issue.updatedAt ?? 0) < query.updatedSince) {
				return false;
			}
			const have = issue.labels.map(name => name.toLowerCase());
			// Asana's text search needs a paid plan and has no pages, so a title is looked for in the page read.
			return wanted.every(name => have.includes(name)) && (!search || issue.title.toLowerCase().includes(search));
		};

		// What Asana does not filter is filtered here, so a page can come out short: reading goes on
		// while nothing matched, or into the next workspace while there is room, for a few pages.
		const items: IVoltTrackerIssue[] = [];
		const from = parseCursor(query.cursor);
		let at = from.source ? sources.findIndex(source => source.id === from.source) : 0;
		let offset = from.offset;
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const source = sources[at];
			if (!source) {
				break;
			}
			const { data } = await session.request({ url: source.url, query: { ...source.query, limit: limit - items.length, offset, opt_fields: TASK_FIELDS } });
			items.push(...list(record(data).data).map(item => this.task(session, record(item), query.containerId, byId)).filter(isPresent).filter(matches));
			offset = text(record(record(data).next_page).offset) || undefined;
			if (!offset) {
				at++;
			}
			cursor = sources[at] ? `${sources[at].id}:${offset ?? ''}` : undefined;
			if (!cursor || items.length >= limit || (offset && items.length)) {
				break;
			}
		}

		// Asana gives tasks in the project's order and takes no other: a page is sorted within itself.
		const sort = query.sort ?? 'updated';
		items.sort((a, b) => sort === 'priority'
			// No priority in Asana: the nearest thing is the order the board itself shows.
			? (a.status.position ?? Number.MAX_SAFE_INTEGER) - (b.status.position ?? Number.MAX_SAFE_INTEGER)
			: sort === 'created' ? (b.createdAt ?? 0) - (a.createdAt ?? 0) : (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
		return defined({ items, cursor });
	}

	issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		return this.detail(session, ref.id, undefined);
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Asana tasks have no priority.');
		}
		this.checkGrouping(change.grouping?.kind);
		if (change.grouping && change.grouping.id === null && change.statusId === undefined) {
			throw new VoltTicketError('unsupported', 'A task in an Asana project is always in a section.');
		}
		this.checkAssignees(change.assigneeIds);

		const url = task(ref.id);
		const data: Json = defined({ name: change.title, notes: change.description });
		if (change.assigneeIds) {
			data.assignee = change.assigneeIds[0] ?? null;
		}
		if (change.dueAt !== undefined) {
			data.due_on = change.dueAt === null ? null : new Date(change.dueAt).toISOString().slice(0, 10);
		}
		// The section is the status: either way of naming it moves the task.
		const statusId = change.statusId ?? change.grouping?.id ?? undefined;
		let projectId: string | undefined;
		if (statusId === COMPLETED.id || statusId === INCOMPLETE.id) {
			data.completed = statusId === COMPLETED.id;
		} else if (statusId !== undefined) {
			const section = await this.section(session, statusId);
			projectId = section.projectId;
			await session.request({ method: 'POST', url: `/sections/${encodeURIComponent(statusId)}/addTask`, body: { data: { task: ref.id } } });
			data.completed = section.done;
		}
		if (Object.keys(data).length) {
			await session.request({ method: 'PUT', url, body: { data } });
		}

		const add = new Set(change.addLabelIds);
		const remove = new Set(change.removeLabelIds);
		if (add.size || remove.size) {
			const current = await session.request({ url, query: { opt_fields: 'tags' } });
			const have = new Set(list(record(record(current.data).data).tags).map(item => text(record(item).gid)));
			for (const id of add) {
				if (!have.has(id)) {
					await session.request({ method: 'POST', url: `${url}/addTag`, body: { data: { tag: id } } });
				}
			}
			for (const id of remove) {
				if (have.has(id) && !add.has(id)) {
					await session.request({ method: 'POST', url: `${url}/removeTag`, body: { data: { tag: id } } });
				}
			}
		}
		return this.detail(session, ref.id, projectId);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `${task(ref.id)}/stories`, body: { data: { text: body } } });
	}

	async linkPullRequest(_session: ITrackerSession, _ref: IVoltTicketRef, _pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		throw new VoltTicketError('unsupported', 'Asana has no place for a pull request on a task. Comment its address instead.');
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Asana tasks have no priority.');
		}
		this.checkGrouping(draft.grouping?.kind);
		this.checkAssignees(draft.assigneeIds);
		// With no section named, Asana puts the task in the project's first.
		const sectionId = draft.statusId ?? draft.grouping?.id;
		const done = sectionId ? (await this.section(session, sectionId)).done : false;
		const { data } = await session.request({
			method: 'POST', url: '/tasks',
			body: {
				data: defined({
					name: draft.title,
					notes: draft.description,
					assignee: draft.assigneeIds?.[0],
					tags: draft.labelIds?.length ? [...draft.labelIds] : undefined,
					projects: sectionId ? undefined : [containerId],
					memberships: sectionId ? [{ project: containerId, section: sectionId }] : undefined,
					completed: done || undefined,
				}),
			},
		});
		const id = text(record(record(data).data).gid);
		if (!id) {
			throw new VoltTicketError('failed', 'Asana did not answer with the new task.');
		}
		return this.detail(session, id, containerId);
	}

	/** Asana moves the task to the user's trash, where it can be restored for 30 days. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: task(ref.id) });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		switch (kind) {
			case 'blocks':
				await session.request({ method: 'POST', url: `${task(ref.id)}/addDependents`, body: { data: { dependents: [target.id] } } });
				return;
			case 'blockedBy':
				await session.request({ method: 'POST', url: `${task(ref.id)}/addDependencies`, body: { data: { dependencies: [target.id] } } });
				return;
			case 'relates':
				throw new VoltTicketError('unsupported', 'Asana tasks can block each other, but have no "relates to" relation.');
			case 'duplicates':
				throw new VoltTicketError('unsupported', 'Asana\'s API cannot mark a task as a duplicate of another.');
		}
	}

	//#region Asana's shapes

	private checkGrouping(kind: VoltTrackerGroupingKind | undefined): void {
		if (kind && kind !== 'list') {
			throw new VoltTicketError('unsupported', `An Asana project has sections, not ${kind}s.`);
		}
	}

	private checkAssignees(ids: readonly string[] | undefined): void {
		if (ids && ids.length > 1) {
			throw new VoltTicketError('unsupported', 'An Asana task has one assignee at most.');
		}
	}

	/** Every page of a list, up to a few hundred items. */
	private async all(session: ITrackerSession, url: string, query: Readonly<Record<string, string>>, maxAgeMs = 0): Promise<unknown[]> {
		const out: unknown[] = [];
		let offset: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const { data } = await session.request({ url, query: { ...query, limit: PAGE, offset }, ...(maxAgeMs ? { maxAgeMs } : {}) });
			out.push(...list(record(data).data));
			offset = text(record(record(data).next_page).offset) || undefined;
			if (!offset) {
				break;
			}
		}
		return out;
	}

	/** A project's sections, in the board's order, as statuses. */
	private async sections(session: ITrackerSession, projectId: string, maxAgeMs: number): Promise<IVoltTrackerStatus[]> {
		const items = await this.all(session, `/projects/${encodeURIComponent(projectId)}/sections`, { opt_fields: 'name' }, maxAgeMs);
		return items.map((item, index) => sectionStatus(item, index)).filter(isPresent);
	}

	private async section(session: ITrackerSession, id: string): Promise<{ readonly projectId?: string; readonly done: boolean }> {
		const { data } = await session.request({ url: `/sections/${encodeURIComponent(id)}`, query: { opt_fields: 'name,project.gid' }, maxAgeMs: NAMES_MAX_AGE });
		const section = record(record(data).data);
		return defined({ projectId: text(record(section.project).gid) || undefined, done: asanaSectionCategory(text(section.name)) === 'done' });
	}

	private async me(session: ITrackerSession): Promise<string> {
		return session.account?.id ?? (await this.account(session)).id;
	}

	/** Where a query's tasks are read: a section, a project, or an assignee's tasks in each workspace. */
	private async sources(session: ITrackerSession, query: IVoltTrackerIssueQuery, withCompleted: boolean): Promise<ITaskSource[]> {
		// `completed_since: now` leaves completed tasks out.
		const completed = defined({ completed_since: withCompleted ? undefined : 'now' });
		if (query.grouping?.id) {
			return [{ id: query.grouping.id, url: `/sections/${encodeURIComponent(query.grouping.id)}/tasks`, query: completed }];
		}
		const shared = { ...completed, ...(query.updatedSince !== undefined ? { modified_since: new Date(query.updatedSince).toISOString() } : {}) };
		if (query.containerId) {
			return [{ id: query.containerId, url: '/tasks', query: { ...shared, project: query.containerId } }];
		}
		const assignee = typeof query.assignee === 'object' ? query.assignee.id : 'me';
		const workspaces = query.workspaceId ? [query.workspaceId] : (await this.workspaces(session)).map(item => item.id);
		return workspaces.map(workspace => ({ id: workspace, url: '/tasks', query: { ...shared, assignee, workspace } }));
	}

	/** The task in full, seen from `projectId` when it stands in several projects. */
	private async detail(session: ITrackerSession, id: string, projectId: string | undefined): Promise<IVoltTrackerIssueDetail> {
		const [answer, subtasks, stories] = await Promise.all([
			session.request({ url: task(id), query: { opt_fields: `${TASK_FIELDS},notes,created_by.name` } }),
			session.request({ url: `${task(id)}/subtasks`, query: { limit: PAGE, opt_fields: 'name,completed' } }),
			// Newest first, so a long history gives its latest comments.
			session.request({ url: `${task(id)}/stories`, query: { limit: PAGE, sort_ascending: false, opt_fields: 'created_at,created_by.name,resource_subtype,text' } }),
		]);
		const json = record(record(answer.data).data);
		const container = projectId ?? text(record(record(list(json.memberships)[0]).project).gid);
		const sections = container ? await this.sections(session, container, NAMES_MAX_AGE) : [];
		const base = this.task(session, json, container || undefined, new Map(sections.map(item => [item.id, item])));
		if (!base) {
			throw new VoltTicketError('notFound', 'Asana has no such task.');
		}

		const comments: IVoltTicketComment[] = [];
		const activity: IVoltTrackerActivity[] = [];
		for (const item of list(record(stories.data).data)) {
			const story = record(item);
			const actor = text(record(story.created_by).name);
			const at = time(story.created_at) ?? 0;
			const body = text(story.text);
			if (!body) {
				continue;
			}
			if (story.resource_subtype === 'comment_added') {
				comments.push({ author: actor || 'unknown', at, body: clip(body, TICKET_COMMENT_CHARS) });
			} else if (/^(section_changed|marked_complete|marked_incomplete)$/.test(text(story.resource_subtype))) {
				activity.push({ at, text: body, ...(actor ? { actor } : {}) });
			}
		}
		comments.sort((a, b) => a.at - b.at);
		activity.sort((a, b) => a.at - b.at);

		const author = text(record(json.created_by).name);
		return {
			...base,
			body: clip(text(json.notes), TICKET_BODY_CHARS),
			...(author ? { author } : {}),
			comments: comments.slice(-TICKET_COMMENTS),
			// Of the newest stories read: a longer history has at least this many.
			commentCount: comments.length,
			pullRequests: [],
			children: list(record(subtasks.data).data).map(record).filter(item => text(item.gid)).map(item => {
				const ref = this.ref(text(item.gid));
				return { label: ticketLabel(ref), title: text(item.name), ref, state: item.completed === true ? 'done' as const : 'open' as const };
			}),
			// A project may have no section that reads as done: its tasks can still be completed where they stand.
			transitions: !sections.length ? [INCOMPLETE, COMPLETED] : sections.some(item => item.category === 'done') ? sections : [...sections, COMPLETED],
			activity,
		};
	}

	private ref(id: string): IVoltTicketRef {
		return { provider: 'asana', host: HOST, id };
	}

	private task(session: ITrackerSession, json: Json, projectId: string | undefined, sections: ReadonlyMap<string, IVoltTrackerStatus>): IVoltTrackerIssue | undefined {
		const id = text(json.gid);
		// Old list projects kept their sections as tasks.
		if (!id || json.resource_subtype === 'section') {
			return undefined;
		}
		const ref = this.ref(id);
		const memberships = list(json.memberships).map(record);
		// A task can stand in several projects, in a section of each: the one asked about counts.
		const membership = memberships.find(item => text(record(item.project).gid) === projectId) ?? memberships[0];
		const project = record(membership?.project);
		const own = sectionStatus(membership?.section);
		const section = own && (sections.get(own.id) ?? own);
		const completed = json.completed === true;
		const status = section ?? (completed ? COMPLETED : INCOMPLETE);
		const assignee = user(json.assignee);
		const labelItems = list(json.tags).map(tag).filter(isPresent);
		const parent = record(json.parent);
		const parentId = text(parent.gid);
		const type = text(json.resource_subtype);
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: ticketLabel(ref),
			title: text(json.name),
			url: text(json.permalink_url) || ticketUrl(ref),
			state: completed ? 'done' as const : status.category,
			stateName: completed && status.category !== 'done' ? COMPLETED.name : status.name || 'Open',
			status,
			assignees: assignee ? [assignee.name] : [],
			assigneeUsers: assignee ? [assignee] : [],
			labels: labelItems.map(item => item.name),
			labelItems,
			container: text(project.gid) ? { id: text(project.gid), name: text(project.name) } : undefined,
			groupings: section ? [{ kind: 'list' as const, id: section.id, name: section.name }] : [],
			parent: parentId ? { label: ticketLabel(this.ref(parentId)), title: text(parent.name), ref: this.ref(parentId) } : undefined,
			type: type && type !== 'default_task' ? type : undefined,
			dueAt: time(json.due_at) ?? time(json.due_on),
			createdAt: time(json.created_at),
			updatedAt: time(json.modified_at),
			raw: { completed, projects: memberships.map(item => text(record(item.project).gid)).filter(Boolean) },
		});
	}

	//#endregion
}
