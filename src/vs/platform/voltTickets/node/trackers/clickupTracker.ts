/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, ticketLabel, ticketUrl, VoltTicketError, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace,
	VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text } from './trackerAdapter.js';

const HOST = 'app.clickup.com';
/** ClickUp's page of tasks: it has this many and no other size can be asked for. */
const PAGE = 100;
/** The most pages of tasks one call reads. */
const MAX_PAGES = 5;
/** Lists come a space at a time, in two requests each: this many spaces make one page. */
const SPACES_PER_PAGE = 10;
/** Workspaces, spaces and a list's statuses change rarely, and most reads need them. */
const NAMES_MAX_AGE = 60_000;

/** ClickUp's four priorities, the same in every list. */
export const CLICKUP_PRIORITIES: readonly IVoltTrackerPriority[] = [
	{ id: '1', name: 'Urgent', rank: 0 },
	{ id: '2', name: 'High', rank: 1 },
	{ id: '3', name: 'Normal', rank: 2 },
	{ id: '4', name: 'Low', rank: 3 },
];

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;
const task = (id: string): string => `/task/${encodeURIComponent(id)}`;
const listUrl = (id: string): string => `/list/${encodeURIComponent(id)}`;

/** ClickUp writes a time as milliseconds in a string. */
function millis(value: unknown): number | undefined {
	const at = text(value) ? Number(text(value)) : NaN;
	return Number.isFinite(at) ? at : undefined;
}

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/** From a status's `type`: `unstarted` is what ClickUp calls the "Not started" group beyond the first status. */
function category(type: unknown): VoltTicketState {
	const value = text(type).toLowerCase();
	return value === 'done' || value === 'closed' ? 'done' : value === 'custom' ? 'started' : 'open';
}

/** A task takes a status by its name, so the name is its id. */
function status(json: unknown, position?: number): IVoltTrackerStatus | undefined {
	const item = record(json);
	const name = text(item.status);
	return name ? defined({ id: name, name, category: category(item.type), color: hexColor(item.color), position }) : undefined;
}

function user(json: unknown): IVoltTrackerUser | undefined {
	const item = record(json);
	const id = text(item.id);
	return id ? defined({ id, name: text(item.username) || text(item.email) || id, login: text(item.email) || undefined, avatarUrl: text(item.profilePicture) || undefined }) : undefined;
}

/** A tag has no id: tasks take it and lose it by name. */
function tag(json: unknown): IVoltTrackerLabel | undefined {
	const item = record(json);
	const name = text(item.name);
	return name ? defined({ id: name, name, color: hexColor(item.tag_bg) }) : undefined;
}

function priorityNumber(id: string): number {
	if (!CLICKUP_PRIORITIES.some(item => item.id === id)) {
		throw new VoltTicketError('failed', 'A ClickUp priority is 1 (urgent) to 4 (low).');
	}
	return Number(id);
}

/** People are numbers in ClickUp's API. */
function userNumbers(ids: readonly string[]): number[] {
	return ids.map(id => {
		if (!/^-?\d+$/.test(id)) {
			throw new VoltTicketError('failed', 'ClickUp has no such person.');
		}
		return Number(id);
	});
}

/** `a[]=1&a[]=2`: ClickUp takes an array as a repeated name, which a query record cannot hold. */
function repeated(name: string, values: readonly string[]): string {
	return values.map(value => `${encodeURIComponent(`${name}[]`)}=${encodeURIComponent(value)}`).join('&');
}

/** "Space / Folder": the path to a list. ClickUp puts a list with no folder in a hidden one. */
function pathOf(space: string, ...folders: readonly string[]): string | undefined {
	return [space, ...folders].filter(Boolean).join(' / ') || undefined;
}

const folderName = (json: unknown): string => record(json).hidden === true ? '' : text(record(json).name);

interface IListInfo {
	readonly id: string;
	readonly name: string;
	readonly key?: string;
	readonly spaceId: string;
	readonly statuses: readonly IVoltTrackerStatus[];
}

/** What puts names on a task's list: the list itself, or the spaces of the workspace. */
interface INames {
	readonly list?: IListInfo;
	readonly spaces?: ReadonlyMap<string, string>;
}

/**
 * ClickUp: Workspace (its API says team) > Space > Folder > List > Task. Tasks live in lists, so a
 * list is the container and the path to it is its key. Statuses are each list's own and are named,
 * not numbered; tags belong to the space. There are no epics, sprints or milestones in the API.
 */
export class ClickupTracker implements ITrackerAdapter {

	readonly provider = 'clickup' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const { data } = await session.request({ url: '/user' });
		const me = record(record(data).user);
		const id = text(me.id);
		if (!id) {
			throw new VoltTicketError('failed', 'ClickUp did not say whose token this is.');
		}
		const email = text(me.email) || undefined;
		return defined({ id, name: text(me.username) || email || id, email, avatarUrl: text(me.profilePicture) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const { data } = await session.request({ url: '/team', maxAgeMs: NAMES_MAX_AGE });
		return list(record(data).teams).map(record).filter(item => text(item.id)).map(team => defined({
			id: text(team.id),
			name: text(team.name) || text(team.id),
			url: `https://${HOST}/${text(team.id)}`,
			avatarUrl: text(team.avatar) || undefined,
		}));
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const teams = await this.teams(session, workspaceId);
		const spaces = (await Promise.all(teams.map(async team => [...await this.spaces(session, team)].map(([id, name]) => ({ team, id, name }))))).flat();
		const parsed = cursor ? parseInt(cursor, 10) : 0;
		const from = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
		const pages = await Promise.all(spaces.slice(from, from + SPACES_PER_PAGE).map(async space => {
			const url = `/space/${encodeURIComponent(space.id)}`;
			const [folders, loose] = await Promise.all([
				session.request({ url: `${url}/folder`, query: { archived: false } }),
				session.request({ url: `${url}/list`, query: { archived: false } }),
			]);
			return [
				...list(record(loose.data).lists).map(item => this.container(item, space.team, pathOf(space.name))),
				...list(record(folders.data).folders).map(record).flatMap(folder => list(folder.lists).map(item => this.container(item, space.team, pathOf(space.name, folderName(folder))))),
			].filter(isPresent);
		}));
		const next = from + SPACES_PER_PAGE;
		return defined({ items: pages.flat(), cursor: next < spaces.length ? String(next) : undefined });
	}

	async groupings(_session: ITrackerSession, _containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		throw new VoltTicketError('unsupported', `A ClickUp list has no ${kind}s.`);
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const [info, members] = await Promise.all([
			this.list(session, containerId, 0),
			session.request({ url: `${listUrl(containerId)}/member` }),
		]);
		const tags = info.spaceId ? await session.request({ url: `/space/${encodeURIComponent(info.spaceId)}/tag` }) : undefined;
		return {
			statuses: info.statuses,
			labels: list(record(tags?.data).tags).map(tag).filter(isPresent),
			members: list(record(members.data).members).map(user).filter(isPresent),
			priorities: [...CLICKUP_PRIORITIES],
		};
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		if (query.grouping) {
			return { items: [] };
		}
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		const assignee = query.assignee ?? (query.containerId ? undefined : 'me');
		const [info, teams, assigneeId] = await Promise.all([
			query.containerId ? this.list(session, query.containerId, NAMES_MAX_AGE) : undefined,
			query.containerId ? [] : this.teams(session, query.workspaceId),
			assignee === 'me' ? this.me(session) : typeof assignee === 'object' ? assignee.id : undefined,
		]);

		const filters: string[] = [];
		if (assigneeId) {
			filters.push(repeated('assignees', [assigneeId]));
		}
		if (query.labels?.length) {
			filters.push(repeated('tags', query.labels));
		}
		if (info?.statuses.length) {
			// ClickUp filters by status name, and a list says which names it has.
			const wantedStatuses = info.statuses.filter(item => states.includes(item.category));
			if (!wantedStatuses.length) {
				return { items: [] };
			}
			if (wantedStatuses.length < info.statuses.length) {
				filters.push(repeated('statuses', wantedStatuses.map(item => item.name)));
			}
		}
		const suffix = filters.length ? `?${filters.join('&')}` : '';
		const sources = query.containerId
			? [{ id: query.containerId, url: `${listUrl(query.containerId)}/task${suffix}`, archived: false }]
			: teams.map(team => ({ id: team, url: `/team/${encodeURIComponent(team)}/task${suffix}`, archived: undefined }));

		const search = query.search?.trim().toLowerCase();
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());
		const matches = (issue: IVoltTrackerIssue): boolean => {
			if (!states.includes(issue.state)) {
				return false;
			}
			if (assignee === 'none' ? issue.assigneeUsers.length : assigneeId && !issue.assigneeUsers.some(item => item.id === assigneeId)) {
				return false;
			}
			if (query.updatedSince !== undefined && (issue.updatedAt ?? 0) < query.updatedSince) {
				return false;
			}
			const have = issue.labels.map(name => name.toLowerCase());
			// The API has no text search: a title (or an id) is looked for among the tasks read.
			return wanted.every(name => have.includes(name)) && (!search || `${issue.title}\n${issue.label}`.toLowerCase().includes(search));
		};

		// `<source>:<page>:<index>`: ClickUp's pages have a fixed size, so a smaller limit stops inside one.
		const limit = Math.max(1, Math.min(PAGE, Math.floor(query.limit ?? 50)));
		const resume = /^([^:]+):(\d+):(\d+)$/.exec(query.cursor ?? '');
		let at = resume ? sources.findIndex(source => source.id === resume[1]) : 0;
		let page = resume ? Number(resume[2]) : 0;
		let index = resume ? Number(resume[3]) : 0;
		const items: IVoltTrackerIssue[] = [];
		for (let read = 0; read < MAX_PAGES && items.length < limit && sources[at]; read++) {
			const source = sources[at];
			const { data } = await session.request({
				url: source.url,
				query: {
					page,
					archived: source.archived,
					order_by: query.sort === 'created' ? 'created' : 'updated',
					subtasks: true,
					include_closed: states.includes('done'),
					// "Greater than", and the change made at that very moment counts.
					date_updated_gt: query.updatedSince !== undefined ? query.updatedSince - 1 : undefined,
				},
			});
			const tasks = list(record(data).tasks).map(record);
			const names: INames = info ? { list: info } : { spaces: tasks.length ? await this.spaces(session, source.id) : undefined };
			const titles = new Map(tasks.map(item => [text(item.id), item]));
			while (index < tasks.length && items.length < limit) {
				const issue = this.task(session, tasks[index++], names, titles);
				if (issue && matches(issue)) {
					items.push(issue);
				}
			}
			if (index >= tasks.length) {
				index = 0;
				const last = record(data).last_page;
				if (tasks.length && (typeof last === 'boolean' ? !last : tasks.length >= PAGE)) {
					page++;
				} else {
					page = 0;
					at++;
				}
			}
		}

		// ClickUp cannot order by priority: that order is within the tasks read.
		items.sort((a, b) => query.sort === 'priority'
			? (a.priority?.rank ?? Number.MAX_SAFE_INTEGER) - (b.priority?.rank ?? Number.MAX_SAFE_INTEGER)
			: query.sort === 'created' ? (b.createdAt ?? 0) - (a.createdAt ?? 0) : (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
		return defined({ items, cursor: sources[at] ? `${sources[at].id}:${page}:${index}` : undefined });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const [answer, commentsAnswer] = await Promise.all([
			session.request({ url: task(ref.id), query: { include_subtasks: true, include_markdown_description: true } }),
			// The newest 25, newest first.
			session.request({ url: `${task(ref.id)}/comment` }),
		]);
		const json = record(answer.data);
		const listId = text(record(json.list).id);
		const parentId = text(json.parent);
		const [info, parent] = await Promise.all([
			listId ? this.list(session, listId, NAMES_MAX_AGE) : undefined,
			// A task names its parent by id alone.
			parentId ? session.request({ url: task(parentId), maxAgeMs: NAMES_MAX_AGE }) : undefined,
		]);
		const base = this.task(session, json, { list: info }, new Map(parent ? [[parentId, record(parent.data)]] : []));
		if (!base) {
			throw new VoltTicketError('notFound', 'ClickUp has no such task.');
		}
		const comments = list(record(commentsAnswer.data).comments).map((item): IVoltTicketComment => {
			const comment = record(item);
			return { author: user(comment.user)?.name ?? 'unknown', at: millis(comment.date) ?? 0, body: clip(text(comment.comment_text).trim(), TICKET_COMMENT_CHARS) };
		}).filter(comment => comment.body).sort((a, b) => a.at - b.at);
		const author = user(json.creator)?.name;
		return {
			...base,
			body: clip(text(json.markdown_description) || text(json.description), TICKET_BODY_CHARS),
			...(author ? { author } : {}),
			comments: comments.slice(-TICKET_COMMENTS),
			// Of the newest page: a longer discussion has at least this many.
			commentCount: comments.length,
			pullRequests: [],
			// Subtasks of subtasks come along too: only the task's own are its children.
			children: list(json.subtasks).map(record).filter(item => text(item.id) && (!text(item.parent) || text(item.parent) === base.id)).map(item => defined({
				label: this.label(item), title: text(item.name), ref: this.ref(text(item.id)), state: status(item.status)?.category,
			})),
			transitions: info?.statuses ?? [],
			activity: [],
		};
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.grouping) {
			throw new VoltTicketError('unsupported', `ClickUp tasks have no ${change.grouping.kind}s.`);
		}
		const body: Json = defined({
			name: change.title,
			// ClickUp ignores an empty description; one space clears it.
			markdown_content: change.description === undefined ? undefined : change.description || ' ',
			status: change.statusId,
		});
		if (change.priorityId !== undefined) {
			body.priority = change.priorityId === null ? null : priorityNumber(change.priorityId);
		}
		if (change.dueAt !== undefined) {
			body.due_date = change.dueAt;
		}
		const wanted = change.assigneeIds ? userNumbers(change.assigneeIds) : undefined;
		const add = new Set(change.addLabelIds);
		const remove = new Set(change.removeLabelIds);

		const url = task(ref.id);
		// People and tags are added and removed one by one: what the task has now says which.
		const current = wanted || add.size || remove.size ? record((await session.request({ url })).data) : {};
		if (wanted) {
			const have = list(current.assignees).map(item => Number(text(record(item).id)));
			const assignees = { add: wanted.filter(id => !have.includes(id)), rem: have.filter(id => !wanted.includes(id)) };
			if (assignees.add.length || assignees.rem.length) {
				body.assignees = assignees;
			}
		}
		if (Object.keys(body).length) {
			await session.request({ method: 'PUT', url, body });
		}
		const tags = new Set(list(current.tags).map(item => text(record(item).name).toLowerCase()));
		for (const name of add) {
			if (!tags.has(name.toLowerCase())) {
				await session.request({ method: 'POST', url: `${url}/tag/${encodeURIComponent(name)}` });
			}
		}
		for (const name of remove) {
			if (tags.has(name.toLowerCase()) && !add.has(name)) {
				await session.request({ method: 'DELETE', url: `${url}/tag/${encodeURIComponent(name)}` });
			}
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `${task(ref.id)}/comment`, body: { comment_text: body, notify_all: false } });
	}

	async linkPullRequest(_session: ITrackerSession, _ref: IVoltTicketRef, _pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		throw new VoltTicketError('unsupported', 'ClickUp\'s API has no place for a pull request on a task. Comment its address instead.');
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.grouping) {
			throw new VoltTicketError('unsupported', `ClickUp tasks have no ${draft.grouping.kind}s.`);
		}
		const { data } = await session.request({
			method: 'POST', url: `${listUrl(containerId)}/task`,
			body: defined({
				name: draft.title,
				markdown_content: draft.description || undefined,
				// With none named, the task gets the list's first status.
				status: draft.statusId,
				priority: draft.priorityId === undefined ? undefined : priorityNumber(draft.priorityId),
				assignees: draft.assigneeIds?.length ? userNumbers(draft.assigneeIds) : undefined,
				tags: draft.labelIds?.length ? [...draft.labelIds] : undefined,
			}),
		});
		const id = text(record(data).id);
		if (!id) {
			throw new VoltTicketError('failed', 'ClickUp did not answer with the new task.');
		}
		return this.issue(session, this.ref(id));
	}

	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: task(ref.id) });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		switch (kind) {
			case 'blocks':
				await session.request({ method: 'POST', url: `${task(ref.id)}/dependency`, body: { dependency_of: target.id } });
				return;
			case 'blockedBy':
				await session.request({ method: 'POST', url: `${task(ref.id)}/dependency`, body: { depends_on: target.id } });
				return;
			case 'relates':
				await session.request({ method: 'POST', url: `${task(ref.id)}/link/${encodeURIComponent(target.id)}` });
				return;
			case 'duplicates':
				throw new VoltTicketError('unsupported', 'ClickUp tasks can block or link to each other, but have no "duplicates" relation.');
		}
	}

	//#region ClickUp's shapes

	private ref(id: string): IVoltTicketRef {
		return { provider: 'clickup', host: HOST, id };
	}

	private label(json: Json): string {
		return text(json.custom_id) || ticketLabel(this.ref(text(json.id)));
	}

	private async me(session: ITrackerSession): Promise<string> {
		return session.account?.id ?? (await this.account(session)).id;
	}

	private async teams(session: ITrackerSession, workspaceId: string | undefined): Promise<string[]> {
		return workspaceId ? [workspaceId] : (await this.workspaces(session)).map(item => item.id);
	}

	/** A workspace's spaces, name by id, in its own order. */
	private async spaces(session: ITrackerSession, teamId: string): Promise<ReadonlyMap<string, string>> {
		const { data } = await session.request({ url: `/team/${encodeURIComponent(teamId)}/space`, query: { archived: false }, maxAgeMs: NAMES_MAX_AGE });
		return new Map(list(record(data).spaces).map(record).filter(item => text(item.id)).map(item => [text(item.id), text(item.name)]));
	}

	private container(json: unknown, workspaceId: string, key: string | undefined): IVoltTrackerContainer | undefined {
		const item = record(json);
		const id = text(item.id);
		return id ? defined({
			id,
			workspaceId,
			name: text(item.name) || id,
			key,
			url: `https://${HOST}/${workspaceId}/v/li/${id}`,
			description: text(item.content) || undefined,
			groupingKinds: [] as VoltTrackerGroupingKind[],
			archived: item.archived === true ? true : undefined,
		}) : undefined;
	}

	private async list(session: ITrackerSession, id: string, maxAgeMs: number): Promise<IListInfo> {
		const { data } = await session.request({ url: listUrl(id), ...(maxAgeMs ? { maxAgeMs } : {}) });
		const json = record(data);
		const order = (item: unknown) => Number(text(record(item).orderindex)) || 0;
		return defined({
			id: text(json.id) || id,
			name: text(json.name),
			key: pathOf(text(record(json.space).name), folderName(json.folder)),
			spaceId: text(record(json.space).id),
			statuses: [...list(json.statuses)].sort((a, b) => order(a) - order(b)).map((item, index) => status(item, index)).filter(isPresent),
		});
	}

	private task(session: ITrackerSession, json: Json, names: INames, parents: ReadonlyMap<string, Json>): IVoltTrackerIssue | undefined {
		const id = text(json.id);
		if (!id) {
			return undefined;
		}
		const ref = this.ref(id);
		const own = status(json.status) ?? { id: 'Open', name: 'Open', category: 'open' as const };
		// The list knows the status's place among the others.
		const state = names.list?.statuses.find(item => item.name.toLowerCase() === own.name.toLowerCase()) ?? own;
		const home = record(json.list);
		const homeId = text(home.id);
		const priority = record(json.priority);
		const priorityId = text(priority.id);
		const assigneeUsers = list(json.assignees).map(user).filter(isPresent);
		const labelItems = list(json.tags).map(tag).filter(isPresent);
		const parentId = text(json.parent);
		const parent = parents.get(parentId);
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: this.label(json),
			title: text(json.name),
			url: text(json.url) || ticketUrl(ref),
			state: state.category,
			stateName: state.name,
			status: state,
			priority: priorityId ? CLICKUP_PRIORITIES.find(item => item.id === priorityId) ?? { id: priorityId, name: text(priority.priority) || priorityId } : undefined,
			assignees: assigneeUsers.map(item => item.name),
			assigneeUsers,
			labels: labelItems.map(item => item.name),
			labelItems,
			container: homeId ? defined({
				id: homeId,
				name: text(home.name),
				key: names.list?.id === homeId ? names.list.key : pathOf(names.spaces?.get(text(record(json.space).id)) ?? '', folderName(json.folder)),
			}) : undefined,
			groupings: [],
			parent: parentId ? { label: parent ? this.label(parent) : ticketLabel(this.ref(parentId)), title: text(parent?.name), ref: this.ref(parentId) } : undefined,
			dueAt: millis(json.due_date),
			createdAt: millis(json.date_created),
			updatedAt: millis(json.date_updated),
			estimate: typeof json.points === 'number' ? json.points : undefined,
			raw: defined({ teamId: text(json.team_id) || undefined, spaceId: text(record(json.space).id) || undefined, folderId: text(record(json.folder).id) || undefined }),
		});
	}

	//#endregion
}
