/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, ticketLabel, ticketUrl, VoltTicketError, voltTicketErrorCode, voltTicketErrorMessage, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace,
	VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/** Projects and their fields change rarely, and most calls need them. */
const NAMES_MAX_AGE = 60_000;
const PROJECTS_PAGE = 50;
const TAGS_MAX = 500;
const DAY = 24 * 60 * 60 * 1000;

// YouTrack answers only ids unless it is told which fields to send.
const USER_FIELDS = 'id,login,fullName,avatarUrl';
const VALUE_FIELDS = 'id,name,login,fullName,avatarUrl,isResolved,ordinal,color(background)';
const ISSUE_FIELDS = `id,idReadable,summary,created,updated,resolved,commentsCount,project(id,shortName,name),tags(id,name,color(background)),customFields(id,name,$type,value(${VALUE_FIELDS})),parent(issues(idReadable,summary))`;
const DETAIL_FIELDS = `${ISSUE_FIELDS},description,reporter(login,fullName),subtasks(issues(idReadable,summary,resolved,customFields(name,$type,value(id,name,isResolved)))),comments(id,text,created,deleted,author(login,fullName))`;
const PROJECT_FIELDS = `id,$type,field(name,fieldType(id)),bundle(id,values(id,name,ordinal,isResolved,archived,color(background)),aggregatedUsers(${USER_FIELDS},banned))`;

/** An event of a state machine, offered where another tracker offers a status. */
const EVENT_PREFIX = 'event:';

/** YouTrack's command for each relation, before the other issue's id. */
const RELATIONS: Record<VoltTrackerRelationKind, string> = { blocks: 'is required for', blockedBy: 'depends on', relates: 'relates to', duplicates: 'duplicates' };

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/** A readable id (`KEY-12`): the only thing that goes into a path or a command as an issue. */
function issueId(ref: IVoltTicketRef): string {
	if (!/^\w+-\d+$/.test(ref.id)) {
		throw new VoltTicketError('failed', `"${ref.id}" is not a YouTrack issue id.`);
	}
	return ref.id;
}

/** A value inside a search query's braces, which have no escape. */
function braced(value: string): string {
	if (/[{}]/.test(value)) {
		throw new VoltTicketError('unsupported', `YouTrack cannot search for "${value}": a search has no way to write braces.`);
	}
	return `{${value}}`;
}

/** YouTrack only tells resolved from unresolved: whether work is under way is read from the name. */
function category(name: string, resolved: boolean): VoltTicketState {
	if (resolved) {
		return 'done';
	}
	return /progress|review|develop|doing|testing|verif|working|under ?way|\bstarted|\bwip\b/i.test(name) && !/\bnot\b|\bto be\b/i.test(name) ? 'started' : 'open';
}

function status(json: Json): IVoltTrackerStatus {
	const name = text(json.name) || text(json.id);
	return defined({ id: text(json.id), name, category: category(name, json.isResolved === true), color: hexColor(record(json.color).background), position: typeof json.ordinal === 'number' ? json.ordinal : undefined });
}

function priority(json: Json): IVoltTrackerPriority {
	return defined({ id: text(json.id), name: text(json.name) || text(json.id), rank: typeof json.ordinal === 'number' ? json.ordinal : undefined });
}

function label(json: unknown): IVoltTrackerLabel | undefined {
	const tag = record(json);
	const id = text(tag.id);
	const name = text(tag.name);
	return id && name ? defined({ id, name, color: hexColor(record(tag.color).background) }) : undefined;
}

const isState = (type: string): boolean => /^State(Machine)?(Issue|Project)CustomField$/.test(type);

/** The field an issue's status is in: "State", or the first field of that kind under another name ("Stage"). */
function stateField(fields: readonly Json[]): Json | undefined {
	return fields.find(field => text(field.name) === 'State') ?? fields.find(field => isState(text(field.$type)));
}

/** One custom field as a project sets it up. */
interface IProjectField {
	readonly name: string;
	/** The type its value has on an issue: YouTrack refuses a value sent under the project's own type. */
	readonly issueType: string;
	readonly machine: boolean;
	/** In the project's order, without the archived ones. */
	readonly values: readonly Json[];
	readonly users: readonly Json[];
}

interface IProjectFields {
	readonly state: IProjectField | undefined;
	readonly priority: IProjectField | undefined;
	readonly assignee: IProjectField | undefined;
}

/**
 * YouTrack: Site > Project > Issue. Status, priority and assignee are custom fields a project may
 * rename or do without, so they are read from the project's own settings. A status field can be a
 * state machine, which moves by events rather than by setting a value.
 */
export class YoutrackTracker implements ITrackerAdapter {

	readonly provider = 'youtrack' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const me = record((await session.request({ url: '/users/me', query: { fields: `${USER_FIELDS},email,guest` } })).data);
		const id = text(me.id);
		// A site open to guests answers a request it does not recognize as the guest.
		if (!id || me.guest === true) {
			throw new VoltTicketError('auth', 'YouTrack did not accept this token.');
		}
		return defined({ ...this.user(session, me)!, email: text(me.email) || undefined });
	}

	/** A site is one workspace, so there is nothing to choose. */
	async workspaces(_session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		return [];
	}

	async containers(session: ITrackerSession, _workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const skip = Math.max(0, parseInt(cursor ?? '', 10) || 0);
		const { data } = await session.request({ url: '/admin/projects', query: { fields: 'id,name,shortName,description,archived,iconUrl', $top: PROJECTS_PAGE + 1, $skip: skip } });
		const projects = list(data).map(record);
		const items = projects.slice(0, PROJECTS_PAGE).filter(project => text(project.id) && project.archived !== true).map((project): IVoltTrackerContainer => defined({
			id: text(project.id),
			name: text(project.name) || text(project.shortName),
			key: text(project.shortName) || undefined,
			description: text(project.description) || undefined,
			avatarUrl: this.address(session, project.iconUrl),
			groupingKinds: [] as VoltTrackerGroupingKind[],
		}));
		return defined({ items, cursor: projects.length > PROJECTS_PAGE ? String(skip + PROJECTS_PAGE) : undefined });
	}

	async groupings(_session: ITrackerSession, _containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		throw new VoltTicketError('unsupported', `YouTrack's projects have no ${kind}s in Volt.`);
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const [fields, tags] = await Promise.all([
			this.fields(session, containerId, 0),
			// Tags belong to people, not to projects: these are all the ones the user can see.
			session.request({ url: '/tags', query: { fields: 'id,name,color(background)', $top: TAGS_MAX } }),
		]);
		return {
			statuses: (fields.state?.values ?? []).map((value, position) => ({ ...status(value), position })),
			labels: list(tags.data).map(label).filter(isPresent),
			members: (fields.assignee?.users ?? []).map(item => this.user(session, item)).filter(isPresent),
			priorities: (fields.priority?.values ?? []).map((value, rank) => ({ ...priority(value), rank })),
		};
	}

	//#region Reading issues

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		const [open, started, done] = [states.includes('open'), states.includes('started'), states.includes('done')];
		// Nothing here is canceled, and nothing is in a grouping.
		if ((!open && !started && !done) || (query.grouping && query.grouping.id !== null)) {
			return { items: [], total: 0 };
		}
		const sort = query.sort ?? 'updated';
		const partial = open !== started;
		const [project, fields] = query.containerId ? await Promise.all([
			this.project(session, query.containerId),
			partial || sort === 'priority' ? this.fields(session, query.containerId, NAMES_MAX_AGE) : undefined,
		]) : [undefined, undefined];

		const terms: string[] = [];
		if (project) {
			terms.push(`project: ${braced(project.key)}`);
		}
		const assignee = query.assignee ?? (project ? undefined : 'me');
		if (assignee === 'me') {
			terms.push('for: me');
		} else if (assignee === 'none') {
			terms.push('has: -Assignee');
		} else if (assignee) {
			terms.push(`Assignee: ${await this.login(session, assignee.id)}`);
		}
		if (partial && fields?.state) {
			const names = fields.state.values.map(status).filter(value => states.includes(value.category)).map(value => braced(value.name));
			if (!names.length) {
				return { items: [], total: 0 };
			}
			terms.push(`${fields.state.name}: ${names.join(', ')}`);
		} else if (!done) {
			terms.push('#Unresolved');
		} else if (!open && !started) {
			terms.push('#Resolved');
		}
		if (query.labels?.length) {
			terms.push(query.labels.map(name => `tag: ${braced(name)}`).join(' and '));
		}
		if (query.updatedSince !== undefined) {
			// Dates are whole days in the user's own time zone: ask from the day before, and cut precisely below.
			terms.push(`updated: ${new Date(query.updatedSince - DAY).toISOString().slice(0, 10)} .. *`);
		}
		const search = query.search?.trim() ?? '';
		if (/^\w+-\d+$/.test(search)) {
			terms.push(`issue id: ${search}`);
		} else {
			// Words only: the characters of YouTrack's query language would turn text into a filter.
			const words = search.replace(/[{}"#:()*,]/g, ' ').split(/\s+/).map(word => word.replace(/^-+/, '')).filter(Boolean);
			if (words.length) {
				terms.push(words.join(' '));
			}
		}
		terms.push(sort === 'created' ? 'sort by: created desc'
			: sort === 'priority' && (!fields || fields.priority) ? 'sort by: Priority asc, updated desc'
				: 'sort by: updated desc');

		const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 50)));
		const skip = Math.max(0, parseInt(query.cursor ?? '', 10) || 0);
		const { data } = await session.request({ url: '/issues', query: { query: terms.join(' '), fields: ISSUE_FIELDS, $top: limit + 1, $skip: skip } });
		const found = list(data);
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());
		const items = found.slice(0, limit).map(item => this.toIssue(session, record(item))).filter(isPresent).filter(issue => {
			const have = issue.labels.map(name => name.toLowerCase());
			return states.includes(issue.state)
				&& wanted.every(name => have.includes(name))
				&& (query.updatedSince === undefined || (issue.updatedAt ?? 0) >= query.updatedSince);
		});
		return defined({ items, cursor: found.length > limit ? String(skip + limit) : undefined });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const id = issueId(ref);
		const json = record((await session.request({ url: `/issues/${id}`, query: { fields: DETAIL_FIELDS } })).data);
		const base = this.toIssue(session, json);
		if (!base) {
			throw new VoltTicketError('notFound', `YouTrack has no issue ${id}.`);
		}
		const comments = list(json.comments).map(record).filter(comment => comment.deleted !== true && text(comment.text)).map((comment): IVoltTicketComment => ({
			author: this.author(comment.author) ?? 'unknown',
			at: time(comment.created) ?? 0,
			body: clip(text(comment.text), TICKET_COMMENT_CHARS),
		})).sort((a, b) => a.at - b.at);
		return {
			...base,
			...defined({ author: this.author(json.reporter) }),
			body: clip(text(json.description), TICKET_BODY_CHARS),
			comments: comments.slice(-TICKET_COMMENTS),
			commentCount: comments.length,
			pullRequests: [],
			children: list(record(json.subtasks).issues).map(record).filter(child => text(child.idReadable)).map(child => ({
				label: text(child.idReadable), title: text(child.summary), ref: this.ref(session, text(child.idReadable)), state: this.statusOf(child).category,
			})),
			transitions: await this.transitions(session, id, json),
			activity: [],
		};
	}

	/** Where the issue can go: its project's states, or the events its state machine offers now. */
	private async transitions(session: ITrackerSession, id: string, json: Json): Promise<IVoltTrackerStatus[]> {
		const field = stateField(list(json.customFields).map(record));
		const projectId = text(record(json.project).id);
		if (!field || !projectId) {
			return [];
		}
		try {
			if (text(field.$type) === 'StateMachineIssueCustomField') {
				return this.events(await this.issueFields(session, id)).map((event): IVoltTrackerStatus => ({ id: `${EVENT_PREFIX}${event.id}`, name: event.name, category: category(event.name, false) }));
			}
			return ((await this.fields(session, projectId, NAMES_MAX_AGE)).state?.values ?? []).map((value, position) => ({ ...status(value), position }));
		} catch (err) {
			// Someone who may read an issue may not be allowed to read its project's settings.
			const code = voltTicketErrorCode(err);
			if (code === 'network' || code === 'rateLimit') {
				throw err;
			}
			return [];
		}
	}

	//#endregion

	//#region Changing issues

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		const id = issueId(ref);
		if (change.dueAt !== undefined) {
			throw new VoltTicketError('unsupported', 'YouTrack issues have no due date in Volt.');
		}
		if (change.grouping) {
			throw new VoltTicketError('unsupported', `YouTrack issues have no ${change.grouping.kind}s in Volt.`);
		}
		// Everything is looked up before anything is written.
		const customFields = await this.changedFields(session, id.slice(0, id.lastIndexOf('-')), change, () => this.issueFields(session, id));
		const add = [...new Set(change.addLabelIds ?? [])];
		const remove = [...new Set(change.removeLabelIds ?? [])].filter(tag => !add.includes(tag));
		const have = add.length || remove.length
			? list(record((await session.request({ url: `/issues/${id}`, query: { fields: 'id,tags(id)' } })).data).tags).map(tag => text(record(tag).id))
			: [];

		const body: Json = defined({ summary: change.title, description: change.description, customFields: customFields.length ? customFields : undefined });
		if (Object.keys(body).length) {
			await session.request({ method: 'POST', url: `/issues/${id}`, query: { fields: 'id' }, body });
		}
		for (const tag of add.filter(tag => !have.includes(tag))) {
			await this.addTag(session, id, tag);
		}
		for (const tag of remove.filter(tag => have.includes(tag))) {
			await session.request({ method: 'DELETE', url: `/issues/${id}/tags/${encodeURIComponent(tag)}` });
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `/issues/${issueId(ref)}/comments`, query: { fields: 'id' }, body: { text: body } });
	}

	async linkPullRequest(_session: ITrackerSession, _ref: IVoltTicketRef, _pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		throw new VoltTicketError('unsupported', 'YouTrack has no place for a pull request on an issue. Comment its address instead.');
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.grouping) {
			throw new VoltTicketError('unsupported', `YouTrack issues have no ${draft.grouping.kind}s in Volt.`);
		}
		const project = await this.project(session, containerId);
		// A state machine starts where it starts: the wanted state is reached by an event afterwards.
		const later = draft.statusId !== undefined && !!(await this.fields(session, project.id, NAMES_MAX_AGE)).state?.machine ? draft.statusId : undefined;
		const customFields = await this.changedFields(session, project.id, defined({
			statusId: later === undefined ? draft.statusId : undefined,
			priorityId: draft.priorityId,
			assigneeIds: draft.assigneeIds?.length ? draft.assigneeIds : undefined,
		}), async () => []);
		const { data } = await session.request({
			method: 'POST', url: '/issues', query: { fields: 'idReadable' },
			body: defined({ project: { id: project.id }, summary: draft.title, description: draft.description, customFields: customFields.length ? customFields : undefined }),
		});
		const id = text(record(data).idReadable);
		if (!id) {
			throw new VoltTicketError('failed', 'YouTrack did not answer with the new issue.');
		}
		const ref = this.ref(session, id);
		try {
			for (const tag of new Set(draft.labelIds ?? [])) {
				await this.addTag(session, id, tag);
			}
			return later === undefined ? await this.issue(session, ref) : await this.updateIssue(session, ref, { statusId: later });
		} catch (err) {
			// Without this, a retry would make a second issue.
			throw new VoltTicketError(voltTicketErrorCode(err), `${id} was created, but not everything could be set on it. ${voltTicketErrorMessage(err)}`);
		}
	}

	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: `/issues/${issueId(ref)}` });
	}

	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void> {
		await session.request({ method: 'POST', url: '/commands', query: { fields: 'id' }, body: { query: `${RELATIONS[kind]} ${issueId(target)}`, issues: [{ idReadable: issueId(ref) }] } });
	}

	private async addTag(session: ITrackerSession, id: string, tag: string): Promise<void> {
		await session.request({ method: 'POST', url: `/issues/${id}/tags`, query: { fields: 'id' }, body: { id: tag } });
	}

	/** The custom field values a change comes down to. `current` answers the issue's own fields; none for a new issue. */
	private async changedFields(session: ITrackerSession, projectId: string, change: IVoltTrackerIssueChange, current: () => Promise<Json[]>): Promise<Json[]> {
		if (change.statusId === undefined && change.priorityId === undefined && change.assigneeIds === undefined) {
			return [];
		}
		const [fields, own] = await Promise.all([this.fields(session, projectId, NAMES_MAX_AGE), current()]);
		const typeOf = (field: IProjectField): string => text(own.find(item => text(item.name) === field.name)?.$type) || field.issueType;
		const out: Json[] = [];
		if (change.statusId !== undefined) {
			const field = this.need(fields.state, 'State');
			const value = this.statusValue(field, change.statusId, own);
			if (value) {
				out.push({ name: field.name, $type: typeOf(field), ...value });
			}
		}
		if (change.priorityId !== undefined) {
			const field = this.need(fields.priority, 'Priority');
			out.push({ name: field.name, $type: typeOf(field), value: change.priorityId === null ? null : { name: this.valueName(field, change.priorityId) } });
		}
		if (change.assigneeIds !== undefined) {
			const field = this.need(fields.assignee, 'Assignee');
			const type = typeOf(field);
			const many = type.startsWith('Multi');
			if (!many && change.assigneeIds.length > 1) {
				throw new VoltTicketError('unsupported', 'A YouTrack issue has one assignee.');
			}
			const people: Json[] = [];
			for (const userId of change.assigneeIds) {
				people.push({ login: text(field.users.find(item => text(item.id) === userId)?.login) || await this.login(session, userId) });
			}
			out.push({ name: field.name, $type: type, value: many ? people : people[0] ?? null });
		}
		return out;
	}

	/** A plain field takes the state; a state machine takes the event that leads there, when it offers one now. */
	private statusValue(field: IProjectField, statusId: string, own: readonly Json[]): Json | undefined {
		if (!field.machine) {
			return { value: { name: this.valueName(field, statusId) } };
		}
		const events = this.events(own);
		let event = events.find(item => `${EVENT_PREFIX}${item.id}` === statusId);
		if (!event && !statusId.startsWith(EVENT_PREFIX)) {
			if (text(record(stateField(own)?.value).id) === statusId) {
				return undefined;
			}
			const name = this.valueName(field, statusId).toLowerCase();
			event = events.find(item => item.name.toLowerCase() === name);
		}
		if (!event) {
			throw new VoltTicketError('unsupported', `This project's workflow does not allow that move now.${events.length ? ` It allows: ${events.map(item => item.name).join(', ')}.` : ''}`);
		}
		return { event: { id: event.id, $type: 'Event' } };
	}

	private need(field: IProjectField | undefined, name: string): IProjectField {
		if (!field) {
			throw new VoltTicketError('unsupported', `This YouTrack project has no ${name} field.`);
		}
		return field;
	}

	private valueName(field: IProjectField, id: string): string {
		const name = text(field.values.find(value => text(value.id) === id)?.name);
		if (!name) {
			throw new VoltTicketError('notFound', `The ${field.name} field has no value with the id ${id}.`);
		}
		return name;
	}

	//#endregion

	//#region YouTrack's shapes

	private ref(session: ITrackerSession, id: string): IVoltTicketRef {
		return { provider: 'youtrack', host: session.host, id };
	}

	/** Pictures come as a path on the site. */
	private address(session: ITrackerSession, value: unknown): string | undefined {
		const url = text(value);
		return url.startsWith('/') ? `https://${session.host}${url}` : url || undefined;
	}

	private author(json: unknown): string | undefined {
		const user = record(json);
		return text(user.fullName) || text(user.login) || undefined;
	}

	private user(session: ITrackerSession, json: Json): IVoltTrackerUser | undefined {
		const id = text(json.id);
		return id ? defined({ id, name: this.author(json) ?? id, login: text(json.login) || undefined, avatarUrl: this.address(session, json.avatarUrl) }) : undefined;
	}

	private async login(session: ITrackerSession, userId: string): Promise<string> {
		const login = text(record((await session.request({ url: `/users/${encodeURIComponent(userId)}`, query: { fields: 'login' }, maxAgeMs: NAMES_MAX_AGE })).data).login);
		if (!login) {
			throw new VoltTicketError('notFound', 'YouTrack has no such user.');
		}
		return login;
	}

	/** A project by its id or its key. */
	private async project(session: ITrackerSession, id: string): Promise<{ readonly id: string; readonly key: string }> {
		const project = record((await session.request({ url: `/admin/projects/${encodeURIComponent(id)}`, query: { fields: 'id,shortName' }, maxAgeMs: NAMES_MAX_AGE })).data);
		const key = text(project.shortName);
		if (!text(project.id) || !key) {
			throw new VoltTicketError('notFound', 'YouTrack has no such project.');
		}
		return { id: text(project.id), key };
	}

	private async fields(session: ITrackerSession, projectId: string, maxAgeMs: number): Promise<IProjectFields> {
		const { data } = await session.request({ url: `/admin/projects/${encodeURIComponent(projectId)}/customFields`, query: { fields: PROJECT_FIELDS, $top: 100 }, ...(maxAgeMs ? { maxAgeMs } : {}) });
		const all = list(data).map(record).map((item): Json => ({ ...item, name: text(record(item.field).name) }));
		const read = (field: Json | undefined): IProjectField | undefined => {
			if (!field) {
				return undefined;
			}
			const type = text(field.$type);
			const many = text(record(record(field.field).fieldType).id).endsWith('[*]');
			const bundle = record(field.bundle);
			const kind = type.replace(/ProjectCustomField$/, '');
			return {
				name: text(field.name),
				issueType: isState(type) ? `${kind}IssueCustomField` : `${many ? 'Multi' : 'Single'}${kind}IssueCustomField`,
				machine: kind === 'StateMachine',
				values: list(bundle.values).map(record).filter(value => text(value.id) && value.archived !== true).sort((a, b) => Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0)),
				users: list(bundle.aggregatedUsers).map(record).filter(user => user.banned !== true),
			};
		};
		return { state: read(stateField(all)), priority: read(all.find(field => field.name === 'Priority')), assignee: read(all.find(field => field.name === 'Assignee')) };
	}

	/** The issue's own fields, with the events a state machine offers now. */
	private async issueFields(session: ITrackerSession, id: string): Promise<Json[]> {
		const { data } = await session.request({ url: `/issues/${id}`, query: { fields: 'id,customFields(name,$type,value(id,name),possibleEvents(id,presentation))' } });
		return list(record(data).customFields).map(record);
	}

	private events(fields: readonly Json[]): { readonly id: string; readonly name: string }[] {
		return list(stateField(fields)?.possibleEvents).map(record).filter(event => text(event.id)).map(event => ({ id: text(event.id), name: text(event.presentation) || text(event.id) }));
	}

	/** An issue's status. `resolved` decides: a project may have no State field, or one that is empty. */
	private statusOf(json: Json): IVoltTrackerStatus {
		const resolved = typeof json.resolved === 'number';
		const value = record(stateField(list(json.customFields).map(record))?.value);
		if (!text(value.id)) {
			return { id: '', name: resolved ? 'Resolved' : 'Open', category: resolved ? 'done' : 'open' };
		}
		const read = status(value);
		return resolved ? { ...read, category: 'done' } : read;
	}

	private toIssue(session: ITrackerSession, json: Json): IVoltTrackerIssue | undefined {
		const id = text(json.idReadable);
		if (!id) {
			return undefined;
		}
		const ref = this.ref(session, id);
		const fields = list(json.customFields).map(record);
		const valueOf = (name: string): unknown => fields.find(field => text(field.name) === name)?.value;
		const state = this.statusOf(json);
		const level = record(valueOf('Priority'));
		const assigned = valueOf('Assignee');
		const assigneeUsers = (Array.isArray(assigned) ? assigned : [assigned]).map(item => this.user(session, record(item))).filter(isPresent);
		const labelItems = list(json.tags).map(label).filter(isPresent);
		const project = record(json.project);
		const parent = record(list(record(json.parent).issues)[0]);
		const parentId = text(parent.idReadable);
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: ticketLabel(ref),
			title: text(json.summary),
			url: ticketUrl(ref),
			state: state.category,
			stateName: state.name,
			status: state,
			priority: text(level.id) ? priority(level) : undefined,
			assignees: assigneeUsers.map(item => item.name),
			assigneeUsers,
			labels: labelItems.map(item => item.name),
			labelItems,
			container: text(project.id) ? defined({ id: text(project.id), name: text(project.name) || text(project.shortName), key: text(project.shortName) || undefined }) : undefined,
			groupings: [],
			parent: parentId ? { label: parentId, title: text(parent.summary), ref: this.ref(session, parentId) } : undefined,
			type: text(record(valueOf('Type')).name) || undefined,
			createdAt: time(json.created),
			updatedAt: time(json.updated),
			commentCount: typeof json.commentsCount === 'number' ? json.commentsCount : undefined,
			raw: { id: text(json.id) },
		});
	}

	//#endregion
}
