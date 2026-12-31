/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, ticketUrl, VoltTicketError, voltTicketErrorCode, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerActivity, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerIssueSort, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/** Sentry's own page size limit. */
const PAGE = 100;
/** Organizations and members change rarely. */
const NAMES_MAX_AGE = 60_000;
/** The most pages read to gather every organization or member. */
const MAX_PAGES = 5;
/** The most organizations asked for what is assigned to the user. */
const MAX_ORGANIZATIONS = 5;
/** Stack frames shown per error, and errors shown of a chain of causes. */
const MAX_FRAMES = 10;
const MAX_ERRORS = 5;
/** An error's message can be a whole document: enough of it to know the error by, so the stack still fits. */
const MAX_MESSAGE_CHARS = 2_000;

export const SENTRY_STATUSES: readonly IVoltTrackerStatus[] = [
	{ id: 'unresolved', name: 'Unresolved', category: 'open', position: 0 },
	{ id: 'resolved', name: 'Resolved', category: 'done', position: 1 },
	// Sentry's page says "Archived"; its API still says "ignored".
	{ id: 'ignored', name: 'Archived', category: 'canceled', position: 2 },
];

export const SENTRY_PRIORITIES: readonly IVoltTrackerPriority[] = [
	{ id: 'high', name: 'High', rank: 0 },
	{ id: 'medium', name: 'Medium', rank: 1 },
	{ id: 'low', name: 'Low', rank: 2 },
];

const SORTS: Record<VoltTrackerIssueSort, string> = { updated: 'date', created: 'new', priority: 'recommended' };

const ACTIVITY: Readonly<Record<string, string>> = {
	first_seen: 'first saw this',
	set_resolved: 'resolved this',
	set_resolved_in_release: 'resolved this in a release',
	set_resolved_in_commit: 'resolved this in a commit',
	set_unresolved: 'marked this as unresolved',
	set_regression: 'saw this again after it was resolved',
	set_ignored: 'archived this',
	assigned: 'assigned this',
	unassigned: 'unassigned this',
};

/** Clipped to at most `max` characters, the dots included. */
const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max - 3)}...` : value;

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/** The next page's cursor in Sentry's `Link` header. It names a next page even on the last one, with `results="false"`. */
export function sentryNextCursor(link: string | undefined): string | undefined {
	for (const part of (link ?? '').split(/,\s*(?=<)/)) {
		if (/;\s*rel="next"/.test(part) && /;\s*results="true"/.test(part)) {
			return /;\s*cursor="([^"]+)"/.exec(part)?.[1];
		}
	}
	return undefined;
}

/**
 * The search term for a set of states; undefined when nothing can match. `is` takes one value and
 * issue search has no OR, so two of the three statuses are asked for as "not the third".
 */
function statesTerm(states: readonly VoltTicketState[]): string | undefined {
	const wanted = SENTRY_STATUSES.filter(item => states.includes(item.category));
	const word = (item: IVoltTrackerStatus) => item.id === 'ignored' ? 'archived' : item.id;
	switch (wanted.length) {
		case 0: return undefined;
		case 1: return `is:${word(wanted[0])}`;
		case 2: return `!is:${word(SENTRY_STATUSES.find(item => !wanted.includes(item))!)}`;
		default: return '';
	}
}

function status(value: unknown): IVoltTrackerStatus {
	const id = text(value);
	if (id === 'resolvedInNextRelease') {
		return SENTRY_STATUSES[1];
	}
	if (id === 'muted') {
		return SENTRY_STATUSES[2];
	}
	return SENTRY_STATUSES.find(item => item.id === id) ?? (id ? { id, name: id, category: 'open' } : SENTRY_STATUSES[0]);
}

/** Who an issue is assigned to: a person, or a team (`team:2`, as Sentry's own API names it back). */
function assignee(json: unknown): IVoltTrackerUser | undefined {
	const item = record(json);
	const id = text(item.id);
	if (!id) {
		return undefined;
	}
	const team = item.type === 'team';
	return defined({ id: team ? `team:${id}` : id, name: text(item.name) || text(item.email) || id, login: text(item.email) || undefined });
}

/** A member with an account. An invitation nobody accepted yet has none, and cannot be assigned. */
function member(json: unknown): IVoltTrackerUser | undefined {
	const item = record(json);
	const user = record(item.user);
	const id = text(user.id);
	if (!id || item.pending === true) {
		return undefined;
	}
	const email = text(user.email) || text(item.email);
	return defined({ id, name: text(user.name) || text(item.name) || email || id, login: email || undefined, avatarUrl: text(user.avatarUrl) || undefined });
}

//#region The text of an issue

function frameLine(json: unknown): string {
	const frame = record(json);
	const file = text(frame.filename) || text(frame.module) || text(frame.absPath) || text(frame.package) || 'unknown file';
	const line = text(frame.lineNo);
	const name = text(frame.function);
	return `- ${file}${line ? `:${line}` : ''}${name ? ` in ${name}` : ''}`;
}

/** The frames of a stack, the one that failed first: Sentry sends them outermost first. */
function stackLines(stacktrace: unknown): string[] {
	const frames = list(record(stacktrace).frames);
	const own = frames.filter(frame => record(frame).inApp === true);
	const shown = (own.length ? own : frames).slice(-MAX_FRAMES).reverse();
	if (!shown.length) {
		return [];
	}
	return [own.length ? 'Stack (the app\'s own frames, most recent call first):' : 'Stack (most recent call first):', ...shown.map(frameLine)];
}

function errorTitle(type: unknown, value: unknown): string {
	return clip([text(type), text(value)].filter(Boolean).join(': '), MAX_MESSAGE_CHARS);
}

function eventLines(event: Json): string[] {
	const entries = list(event.entries).map(record);
	const data = (type: string) => record(entries.find(entry => entry.type === type)?.data);
	// The error that surfaced comes last in a chain; what caused it comes before.
	const errors = list(data('exception').values).map(record).reverse();
	const blocks = errors.slice(0, MAX_ERRORS).map((error, index) => {
		const title = errorTitle(error.type, error.value) || 'Unknown error';
		return [index ? `Caused by ${title}` : title, ...stackLines(error.stacktrace)].join('\n');
	});
	if (!errors.length) {
		const message = text(data('message').formatted) || text(data('message').message) || text(event.message);
		if (message) {
			blocks.push(clip(message, MAX_MESSAGE_CHARS));
		}
		const threads = list(data('threads').values).map(record);
		const thread = threads.find(item => item.crashed === true) ?? threads.find(item => item.current === true);
		const stack = stackLines(entries.some(entry => entry.type === 'stacktrace') ? data('stacktrace') : thread?.stacktrace);
		if (stack.length) {
			blocks.push(stack.join('\n'));
		}
	}
	return blocks;
}

/** An issue as an agent reads it: what failed, where, how often and since when. The event's user and request stay out. */
function issueBody(issue: Json, event: Json | undefined): string {
	const metadata = record(issue.metadata);
	const errors = event ? eventLines(event) : [];
	const title = errorTitle(metadata.type, metadata.value) || clip(text(issue.title), MAX_MESSAGE_CHARS);
	const tags = list(event?.tags).map(record);
	const releases = [text(record(event?.release).version), text(record(issue.lastRelease).version), text(record(issue.firstRelease).version)];
	const facts: [string, string][] = [
		['Culprit', clip(text(issue.culprit), 500)],
		['Level', text(issue.level)],
		['Events', text(issue.count)],
		['Users affected', text(issue.userCount)],
		['First seen', text(issue.firstSeen)],
		['Last seen', text(issue.lastSeen)],
		['Release', releases.find(Boolean) ?? ''],
		['Environment', text(tags.find(tag => tag.key === 'environment')?.value)],
		['Platform', text(issue.platform)],
	];
	return clip([
		...(errors.length ? [] : [title]),
		facts.filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`).join('\n'),
		...errors,
		...(event ? [] : ['Sentry no longer has an event of this issue, so there is no stack.']),
	].filter(Boolean).join('\n\n'), TICKET_BODY_CHARS);
}

//#endregion

/**
 * Sentry: Organization > Project > Issue. An issue is a group of errors Sentry made by itself, so
 * it cannot be created or reworded here; it is triaged: resolved, archived, assigned, given a
 * priority, commented on. A container's id is `<organization>/<project>`, both slugs.
 */
export class SentryTracker implements ITrackerAdapter {

	readonly provider = 'sentry' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		// The API's root says who the token belongs to, whatever the token's scopes.
		const { data } = await session.request({ url: '/' });
		const user = record(record(data).user);
		const id = text(user.id);
		if (!id) {
			// An organization's token has no person behind it: nothing would be "assigned to me".
			throw new VoltTicketError('auth', 'Sentry did not say whose token this is. Use a personal token, not an organization\'s.');
		}
		const email = text(user.email);
		const login = text(user.username);
		return defined({ id, name: text(user.name) || login || email || id, login: login || undefined, email: email || undefined, avatarUrl: text(user.avatarUrl) || undefined });
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const organizations = await this.all(session, '/organizations/', { per_page: PAGE });
		return organizations.map((item): IVoltTrackerWorkspace | undefined => {
			const organization = record(item);
			const slug = text(organization.slug);
			const state = text(record(organization.status).id);
			if (!slug || (state && state !== 'active')) {
				return undefined;
			}
			return defined({
				id: slug,
				name: text(organization.name) || slug,
				url: text(record(organization.links).organizationUrl) || undefined,
				avatarUrl: text(record(organization.avatar).avatarUrl) || undefined,
				raw: { id: text(organization.id) },
			});
		}).filter(isPresent);
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const organization = workspaceId ?? (await this.workspaces(session))[0]?.id;
		if (!organization) {
			return { items: [] };
		}
		const { data, headers } = await session.request({ url: `/organizations/${encodeURIComponent(organization)}/projects/`, query: { per_page: PAGE, cursor } });
		const items = list(data).map((item): IVoltTrackerContainer | undefined => {
			const project = record(item);
			const slug = text(project.slug);
			return slug ? defined({
				id: `${organization}/${slug}`,
				workspaceId: organization,
				name: text(project.name) || slug,
				key: slug,
				groupingKinds: [] as VoltTrackerGroupingKind[],
				raw: defined({ id: text(project.id), platform: text(project.platform) || undefined }),
			}) : undefined;
		}).filter(isPresent);
		return defined({ items, cursor: sentryNextCursor(headers.link) });
	}

	async groupings(_session: ITrackerSession, _containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		throw new VoltTicketError('unsupported', `A Sentry project has no ${kind}s.`);
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const { organization, project } = this.container(containerId);
		return {
			statuses: [...SENTRY_STATUSES],
			labels: [],
			members: await this.members(session, organization, project),
			priorities: [...SENTRY_PRIORITIES],
		};
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const term = statesTerm(query.states?.length ? query.states : ['open', 'started']);
		// Sentry has no labels and no groupings, and no issue of it is ever "started".
		if (term === undefined || query.labels?.length || query.grouping) {
			return { items: [] };
		}
		const limit = Math.max(1, Math.min(PAGE, Math.floor(query.limit ?? 50)));
		if (query.containerId) {
			const { organization, project } = this.container(query.containerId);
			// A short id (`SHOPFRONT-3F`) names one issue, which text search would not find.
			const shortId = query.search?.trim() ?? '';
			if (!query.cursor && /^[\w-]+-[0-9a-z]+$/i.test(shortId)) {
				const found = await this.byShortId(session, organization, shortId);
				if (found?.container?.key === project) {
					return { items: [found] };
				}
			}
			return this.organizationIssues(session, organization, project, query, term, limit, query.cursor);
		}

		// What the user is on, across organizations. The cursor holds each organization's own.
		const cursors = query.cursor ? this.cursors(query.cursor) : undefined;
		const organizations = cursors
			? [...cursors.keys()]
			: query.workspaceId ? [query.workspaceId] : (await this.organizations(session)).slice(0, MAX_ORGANIZATIONS);
		if (!organizations.length) {
			return { items: [] };
		}
		const mine: IVoltTrackerIssueQuery = { ...query, assignee: query.assignee ?? 'me' };
		const share = Math.ceil(limit / organizations.length);
		const answers = await Promise.allSettled(organizations.map(organization => this.organizationIssues(session, organization, undefined, mine, term, share, cursors?.get(organization))));
		const items: IVoltTrackerIssue[] = [];
		const next: Record<string, string> = {};
		let failure: PromiseRejectedResult | undefined;
		answers.forEach((answer, index) => {
			if (answer.status === 'rejected') {
				failure ??= answer;
				return;
			}
			items.push(...answer.value.items);
			if (answer.value.cursor) {
				next[organizations[index]] = answer.value.cursor;
			}
		});
		// One organization may refuse the token (its single sign-on, say) while the others answer.
		if (failure && answers.every(answer => answer.status === 'rejected')) {
			throw failure.reason;
		}
		return defined({ items: this.sorted(items, query.sort), cursor: Object.keys(next).length ? JSON.stringify(next) : undefined });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const url = this.issueUrl(ref);
		const [answer, event, notes] = await Promise.all([
			session.request({ url }),
			// The issue outlives its events: Sentry drops those after the plan's retention.
			session.request({ url: `${url}events/latest/` }).then(result => record(result.data), err => {
				if (voltTicketErrorCode(err) === 'notFound') {
					return undefined;
				}
				throw err;
			}),
			session.request({ url: `${url}notes/` }),
		]);
		const issue = record(answer.data);
		const base = this.row(session, ref.scope!, issue);
		if (!base) {
			throw new VoltTicketError('notFound', 'Sentry has no such issue.');
		}
		// Sentry lists notes newest first; a ticket reads oldest first.
		const comments = list(notes.data).map((item): IVoltTicketComment => {
			const note = record(item);
			const user = record(note.user);
			const author = text(user.name) || text(user.username) || text(user.email) || text(record(note.sentry_app).name);
			return { author: author || 'unknown', at: time(note.dateCreated) ?? 0, body: clip(text(record(note.data).text), TICKET_COMMENT_CHARS) };
		}).filter(comment => comment.body).sort((a, b) => a.at - b.at);
		const activity = list(issue.activity).map((item): IVoltTrackerActivity | undefined => {
			const entry = record(item);
			const said = ACTIVITY[text(entry.type)];
			const at = time(entry.dateCreated);
			const actor = text(record(entry.user).name) || 'Sentry';
			return said && at !== undefined ? { at, actor, text: said } : undefined;
		}).filter(isPresent).sort((a, b) => a.at - b.at);
		return {
			...base,
			body: issueBody(issue, event),
			comments: comments.slice(-TICKET_COMMENTS),
			commentCount: Math.max(base.commentCount ?? 0, comments.length),
			pullRequests: [],
			children: [],
			transitions: [...SENTRY_STATUSES],
			activity,
		};
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.title !== undefined || change.description !== undefined) {
			throw new VoltTicketError('unsupported', 'Sentry writes an issue\'s title and description from the error itself. Add a comment instead.');
		}
		if (change.addLabelIds?.length || change.removeLabelIds?.length) {
			throw new VoltTicketError('unsupported', 'Sentry\'s issues have no labels.');
		}
		if (change.dueAt !== undefined) {
			throw new VoltTicketError('unsupported', 'Sentry\'s issues have no due date.');
		}
		if (change.grouping) {
			throw new VoltTicketError('unsupported', `A Sentry project has no ${change.grouping.kind}s.`);
		}
		if (change.priorityId === null) {
			throw new VoltTicketError('unsupported', 'A Sentry issue always has a priority. Set it to low instead.');
		}
		if (change.assigneeIds && change.assigneeIds.length > 1) {
			throw new VoltTicketError('unsupported', 'A Sentry issue has one assignee.');
		}
		if (change.statusId !== undefined && !SENTRY_STATUSES.some(item => item.id === change.statusId)) {
			throw new VoltTicketError('failed', 'Sentry has no such status.');
		}
		const who = change.assigneeIds?.[0];
		const body = defined({
			status: change.statusId,
			// What Sentry's own Archive button does: the issue comes back when it gets much worse.
			substatus: change.statusId === 'ignored' ? 'archived_until_escalating' : undefined,
			assignedTo: change.assigneeIds ? (who ? (who.includes(':') ? who : `user:${who}`) : '') : undefined,
			priority: change.priorityId,
		});
		if (Object.keys(body).length) {
			await session.request({ method: 'PUT', url: this.issueUrl(ref), body });
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: `${this.issueUrl(ref)}notes/`, body: { text: body } });
	}

	async linkPullRequest(_session: ITrackerSession, _ref: IVoltTicketRef, _pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		throw new VoltTicketError('unsupported', 'Volt cannot link a pull request to a Sentry issue. Comment its address instead.');
	}

	async createIssue(_session: ITrackerSession, _containerId: string, _draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		throw new VoltTicketError('unsupported', 'Sentry makes its issues from the errors an app sends. Create the issue in another tracker instead.');
	}

	/** Removes the issue and its events for good. Sentry does it in the background; the same error makes a new issue. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: this.issueUrl(ref) });
	}

	async linkIssues(_session: ITrackerSession, _ref: IVoltTicketRef, _target: IVoltTicketRef, _kind: VoltTrackerRelationKind): Promise<void> {
		throw new VoltTicketError('unsupported', 'Sentry\'s issues have no relations to each other. Comment the other issue\'s address instead.');
	}

	//#region Sentry's shapes

	private container(containerId: string): { readonly organization: string; readonly project: string } {
		const [organization, project, ...rest] = containerId.split('/');
		if (!organization || !project || rest.length) {
			throw new VoltTicketError('notFound', 'That is not a Sentry project. Name it as organization/project.');
		}
		return { organization, project };
	}

	private issueUrl(ref: IVoltTicketRef): string {
		if (!ref.scope) {
			throw new VoltTicketError('notFound', 'A Sentry issue needs its organization. Use the issue\'s full address.');
		}
		return `/organizations/${encodeURIComponent(ref.scope)}/issues/${encodeURIComponent(ref.id)}/`;
	}

	private cursors(cursor: string): Map<string, string> {
		try {
			return new Map(Object.entries(record(JSON.parse(cursor))).map(([organization, value]): [string, string] => [organization, text(value)]).filter(([, value]) => value));
		} catch {
			return new Map();
		}
	}

	/** Every page of a list, up to a few hundred items. */
	private async all(session: ITrackerSession, url: string, query: Readonly<Record<string, string | number>> = {}): Promise<unknown[]> {
		const out: unknown[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const { data, headers } = await session.request({ url, query: { ...query, cursor }, maxAgeMs: NAMES_MAX_AGE });
			out.push(...list(data));
			cursor = sentryNextCursor(headers.link);
			if (!cursor) {
				break;
			}
		}
		return out;
	}

	private async organizations(session: ITrackerSession): Promise<string[]> {
		return (await this.workspaces(session)).map(item => item.id);
	}

	private async members(session: ITrackerSession, organization: string, project: string): Promise<IVoltTrackerUser[]> {
		try {
			const members = await this.all(session, `/projects/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/members/`);
			return members.map(member).filter(isPresent);
		} catch (err) {
			// A token without `project:read` can still set a status and a priority.
			if (voltTicketErrorCode(err) === 'auth') {
				return [];
			}
			throw err;
		}
	}

	/** The issue a short id names, whatever its status; undefined when there is none. */
	private async byShortId(session: ITrackerSession, organization: string, shortId: string): Promise<IVoltTrackerIssue | undefined> {
		try {
			const { data } = await session.request({ url: `/organizations/${encodeURIComponent(organization)}/shortids/${encodeURIComponent(shortId.toUpperCase())}/` });
			return this.row(session, organization, record(record(data).group));
		} catch (err) {
			if (voltTicketErrorCode(err) === 'notFound') {
				return undefined;
			}
			throw err;
		}
	}

	/** Issue search names a person by email or username, never by id. */
	private async assigneeTerm(session: ITrackerSession, organization: string, who: NonNullable<IVoltTrackerIssueQuery['assignee']>): Promise<string | undefined> {
		if (typeof who === 'string') {
			return `assigned:${who}`;
		}
		if (who.id === session.account?.id) {
			return 'assigned:me';
		}
		if (!/^\d+$/.test(who.id)) {
			throw new VoltTicketError('unsupported', 'Volt lists Sentry issues by person, not by team.');
		}
		const { data } = await session.request({ url: `/organizations/${encodeURIComponent(organization)}/members/`, query: { query: `user.id:${who.id}` }, maxAgeMs: NAMES_MAX_AGE });
		const login = list(data).map(member).find(item => item?.id === who.id)?.login;
		return login ? `assigned:${login}` : undefined;
	}

	private async organizationIssues(session: ITrackerSession, organization: string, project: string | undefined, query: IVoltTrackerIssueQuery, states: string, limit: number, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const terms = [states];
		if (query.assignee) {
			const term = await this.assigneeTerm(session, organization, query.assignee);
			if (!term) {
				return { items: [] };
			}
			terms.push(term);
		}
		if (query.updatedSince !== undefined) {
			// The nearest Sentry has to "changed since": when the error last happened.
			terms.push(`lastSeen:>=${new Date(query.updatedSince).toISOString().replace(/\.\d+Z$/, 'Z')}`);
		}
		const search = query.search?.replace(/\s+/g, ' ').trim();
		if (search) {
			// Quoted, so "TypeError: x is undefined" is text and not a search field.
			terms.push(`"${search.replace(/["\\]/g, '\\$&')}"`);
		}
		const { data, headers } = await session.request({
			url: `/organizations/${encodeURIComponent(organization)}/issues/`,
			// An empty query is sent as such: without one Sentry answers unresolved issues only.
			query: { query: terms.filter(Boolean).join(' '), project, sort: SORTS[query.sort ?? 'updated'], limit, cursor },
		});
		const items = list(data).map(item => this.row(session, organization, record(item))).filter(isPresent);
		return defined({ items: this.sorted(items, query.sort), cursor: sentryNextCursor(headers.link) });
	}

	/** Orders a page. Sentry has no sort by priority: its recommended order is asked for, and ranked here within the page. */
	private sorted(items: IVoltTrackerIssue[], sort: VoltTrackerIssueSort = 'updated'): IVoltTrackerIssue[] {
		return items.sort((a, b) => sort === 'priority'
			? (a.priority?.rank ?? Number.MAX_SAFE_INTEGER) - (b.priority?.rank ?? Number.MAX_SAFE_INTEGER)
			: sort === 'created' ? (b.createdAt ?? 0) - (a.createdAt ?? 0) : (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
	}

	private row(session: ITrackerSession, organization: string, issue: Json): IVoltTrackerIssue | undefined {
		const id = text(issue.id);
		if (!id) {
			return undefined;
		}
		const ref: IVoltTicketRef = { provider: 'sentry', host: session.host, scope: organization, id };
		const state = status(issue.status);
		const user = assignee(issue.assignedTo);
		const project = record(issue.project);
		const slug = text(project.slug);
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: text(issue.shortId) || id,
			title: text(issue.title),
			url: text(issue.permalink) || ticketUrl(ref),
			state: state.category,
			stateName: state.name,
			status: state,
			priority: SENTRY_PRIORITIES.find(item => item.id === issue.priority),
			assignees: user ? [user.name] : [],
			assigneeUsers: user ? [user] : [],
			labels: [],
			labelItems: [],
			container: slug ? { id: `${organization}/${slug}`, name: text(project.name) || slug, key: slug } : undefined,
			groupings: [],
			type: text(issue.issueCategory) || undefined,
			createdAt: time(issue.firstSeen),
			updatedAt: time(issue.lastSeen),
			commentCount: typeof issue.numComments === 'number' ? issue.numComments : undefined,
			raw: defined({
				projectId: text(project.id) || undefined,
				level: text(issue.level) || undefined,
				substatus: text(issue.substatus) || undefined,
				count: text(issue.count) || undefined,
				userCount: text(issue.userCount) || undefined,
			}),
		});
	}

	//#endregion
}
