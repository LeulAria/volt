/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, VoltTicketError, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace,
	VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/** Merge's own page size limit. */
const PAGE = 100;
/** Users, collections and tags change rarely, and most reads need them to put names on ids. */
const NAMES_MAX_AGE = 60_000;
/** The most pages read to gather every user, collection or tag of a linked account. */
const MAX_PAGES = 5;
const TICKET_EXPAND = 'assignees,collections,tags';

/** Merge's four statuses, the same for every tracker behind it. On hold is work begun and waiting. */
export const MERGE_STATUSES: readonly IVoltTrackerStatus[] = [
	{ id: 'OPEN', name: 'Open', category: 'open', position: 0 },
	{ id: 'IN_PROGRESS', name: 'In Progress', category: 'started', position: 1 },
	{ id: 'ON_HOLD', name: 'On Hold', category: 'started', position: 2 },
	{ id: 'CLOSED', name: 'Closed', category: 'done', position: 3 },
];

export const MERGE_PRIORITIES: readonly IVoltTrackerPriority[] = [
	{ id: 'URGENT', name: 'Urgent', rank: 0 },
	{ id: 'HIGH', name: 'High', rank: 1 },
	{ id: 'NORMAL', name: 'Normal', rank: 2 },
	{ id: 'LOW', name: 'Low', rank: 3 },
];

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

/** A status Merge could not fit into its four arrives as the tracker's own word: shown as it is, counted as open. */
function status(value: unknown): IVoltTrackerStatus {
	const raw = text(value).trim();
	return MERGE_STATUSES.find(item => item.id === raw.toUpperCase()) ?? { id: raw || 'OPEN', name: raw || 'Open', category: 'open' };
}

function priority(value: unknown): IVoltTrackerPriority | undefined {
	const raw = text(value).trim();
	return raw ? MERGE_PRIORITIES.find(item => item.id === raw.toUpperCase()) ?? { id: raw, name: raw } : undefined;
}

/** A relation Merge sends as an id, or as the object itself when it was asked to expand it. */
function idOf(value: unknown): string {
	return typeof value === 'string' ? value : text(record(value).id);
}

function user(json: unknown): IVoltTrackerUser | undefined {
	const item = record(json);
	const id = text(item.id);
	if (!id) {
		return undefined;
	}
	const email = text(item.email_address) || text(item.email);
	return defined({ id, name: text(item.name) || email || id, login: email || undefined, avatarUrl: text(item.avatar) || undefined });
}

function tag(json: unknown): IVoltTrackerLabel | undefined {
	// Some integrations answer a ticket's tags as plain names.
	if (typeof json === 'string') {
		return json ? { id: json, name: json } : undefined;
	}
	const item = record(json);
	const name = text(item.name);
	const id = text(item.id) || name;
	return id && name ? { id, name } : undefined;
}

interface INames {
	readonly users: ReadonlyMap<string, IVoltTrackerUser>;
	readonly collections: ReadonlyMap<string, { readonly id: string; readonly name: string }>;
}

/**
 * Merge's unified Ticketing API: one model (ticket, collection, user, comment, tag) over the
 * trackers a Merge account links (Asana, ClickUp, Zendesk and more). A connection is one linked
 * account: the Merge API key and that account's token sign every request. What the common model
 * lacks is not made up: no sprints, boards, pull requests or relations, and tags are read only.
 */
export class MergeTracker implements ITrackerAdapter {

	readonly provider = 'merge' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const { data } = await session.request({ url: '/account-details' });
		const details = record(data);
		const id = text(details.id);
		if (!id) {
			throw new VoltTicketError('failed', 'Merge did not say which linked account this token is for.');
		}
		const integration = text(details.integration) || text(details.integration_slug);
		const organization = text(details.end_user_organization_name);
		const email = text(details.end_user_email_address);
		return defined({
			id,
			name: (integration && organization ? `${integration} (${organization})` : integration || organization) || email || id,
			login: text(details.integration_slug) || undefined,
			email: email || undefined,
		});
	}

	/** A linked account is the whole of what a connection sees: it is its one workspace. */
	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const account = session.account ?? await this.account(session);
		return [{ id: account.id, name: account.name }];
	}

	async containers(session: ITrackerSession, _workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const { data } = await session.request({ url: '/collections', query: { page_size: PAGE, cursor } });
		const page = record(data);
		const items = list(page.results).map((item): IVoltTrackerContainer | undefined => {
			const collection = record(item);
			const id = text(collection.id);
			if (!id || collection.remote_was_deleted === true) {
				return undefined;
			}
			return defined({
				id,
				workspaceId: session.account?.id,
				name: text(collection.name) || id,
				description: text(collection.description) || undefined,
				groupingKinds: [] as VoltTrackerGroupingKind[],
				raw: defined({ collectionType: text(collection.collection_type) || undefined, parent: idOf(collection.parent_collection) || undefined, remoteId: text(collection.remote_id) || undefined }),
			});
		}).filter(isPresent);
		return defined({ items, cursor: text(page.next) || undefined });
	}

	async groupings(_session: ITrackerSession, _containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		throw new VoltTicketError('unsupported', `Merge's tickets have no ${kind}s.`);
	}

	async containerMeta(session: ITrackerSession, _containerId: string): Promise<IVoltTrackerContainerMeta> {
		// Merge lists users and tags per linked account, not per collection.
		const [users, tags] = await Promise.all([this.all(session, '/users'), this.all(session, '/tags')]);
		return {
			statuses: [...MERGE_STATUSES],
			labels: tags.map(tag).filter(isPresent),
			members: users.filter(item => record(item).is_active !== false).map(user).filter(isPresent),
			priorities: [...MERGE_PRIORITIES],
		};
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		// Merge filters on one status at a time: only a read for done alone can ask for it.
		const onlyClosed = states.length === 1 && states[0] === 'done';
		const assignee = query.assignee ?? (query.containerId ? undefined : 'me');
		// Merge has no "me": the linked account's end user, found among its users by email, stands in.
		// When there is no such user the list is every open ticket rather than nothing.
		const assigneeId = assignee === 'me' ? await this.me(session) : typeof assignee === 'object' ? assignee.id : undefined;
		const limit = Math.max(1, Math.min(PAGE, Math.floor(query.limit ?? 50)));
		const [answer, names] = await Promise.all([
			session.request({
				url: '/tickets',
				query: {
					page_size: limit,
					cursor: query.cursor,
					expand: TICKET_EXPAND,
					collection_ids: query.containerId,
					assignee_ids: assigneeId,
					status: onlyClosed ? 'CLOSED' : undefined,
					modified_after: query.updatedSince !== undefined ? new Date(query.updatedSince).toISOString() : undefined,
				},
			}),
			this.names(session),
		]);
		const page = record(answer.data);
		const search = query.search?.trim().toLowerCase();
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());
		// What Merge does not filter is filtered here, within the page it sent.
		const items = list(page.results).map(item => this.ticket(session, record(item), names)).filter(isPresent).filter(ticket => {
			if (!states.includes(ticket.state)) {
				return false;
			}
			if (assignee === 'none' && ticket.assigneeUsers.length) {
				return false;
			}
			if (query.grouping) {
				return false;
			}
			if (wanted.length) {
				const have = ticket.labels.map(name => name.toLowerCase());
				if (!wanted.every(name => have.includes(name))) {
					return false;
				}
			}
			return !search || `${ticket.title}\n${ticket.label}`.toLowerCase().includes(search);
		});
		const sort = query.sort ?? 'updated';
		items.sort((a, b) => sort === 'priority'
			? (a.priority?.rank ?? Number.MAX_SAFE_INTEGER) - (b.priority?.rank ?? Number.MAX_SAFE_INTEGER)
			: sort === 'created' ? (b.createdAt ?? 0) - (a.createdAt ?? 0) : (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
		return defined({ items, cursor: text(page.next) || undefined });
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const id = encodeURIComponent(ref.id);
		const [answer, commentsAnswer, names] = await Promise.all([
			session.request({ url: `/tickets/${id}`, query: { expand: TICKET_EXPAND } }),
			session.request({ url: '/comments', query: { ticket_id: ref.id, page_size: PAGE } }),
			this.names(session),
		]);
		const json = record(answer.data);
		const base = this.ticket(session, json, names);
		if (!base) {
			throw new VoltTicketError('notFound', 'Merge has no such ticket.');
		}
		const commentsPage = record(commentsAnswer.data);
		const comments = list(commentsPage.results).map((item): IVoltTicketComment => {
			const comment = record(item);
			const author = names.users.get(idOf(comment.user))?.name ?? text(record(comment.user).name);
			return { author: author || 'unknown', at: time(comment.remote_created_at) ?? time(comment.created_at) ?? 0, body: clip(text(comment.body) || text(comment.html_body), TICKET_COMMENT_CHARS) };
		}).filter(comment => comment.body).sort((a, b) => a.at - b.at);
		const author = names.users.get(idOf(json.creator))?.name ?? text(record(json.creator).name);
		return {
			...base,
			body: clip(text(json.description), TICKET_BODY_CHARS),
			...(author ? { author } : {}),
			comments: comments.slice(-TICKET_COMMENTS),
			// More comments than one page holds: the count is at least what was read.
			commentCount: comments.length,
			pullRequests: [],
			children: [],
			transitions: [...MERGE_STATUSES],
			activity: [],
		};
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.grouping) {
			throw new VoltTicketError('unsupported', `Merge's tickets have no ${change.grouping.kind}s.`);
		}
		if (change.addLabelIds?.length || change.removeLabelIds?.length) {
			throw new VoltTicketError('unsupported', 'Merge reads a ticket\'s tags but does not change them. Change them in the tracker itself.');
		}
		const model: Json = defined({
			name: change.title,
			description: change.description,
			status: change.statusId,
			assignees: change.assigneeIds ? [...change.assigneeIds] : undefined,
		});
		if (change.priorityId !== undefined) {
			model.priority = change.priorityId;
		}
		if (change.dueAt !== undefined) {
			model.due_date = change.dueAt === null ? null : new Date(change.dueAt).toISOString();
		}
		if (Object.keys(model).length) {
			await session.request({ method: 'PATCH', url: `/tickets/${encodeURIComponent(ref.id)}`, body: { model } });
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		await session.request({ method: 'POST', url: '/comments', body: { model: { ticket: ref.id, body } } });
	}

	async linkPullRequest(_session: ITrackerSession, _ref: IVoltTicketRef, _pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		throw new VoltTicketError('unsupported', 'Merge has no place for a pull request on a ticket. Comment its address instead.');
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.grouping) {
			throw new VoltTicketError('unsupported', `Merge's tickets have no ${draft.grouping.kind}s.`);
		}
		if (draft.labelIds?.length) {
			throw new VoltTicketError('unsupported', 'Merge reads a ticket\'s tags but does not set them. Add them in the tracker itself.');
		}
		const model = defined({
			name: draft.title,
			description: draft.description,
			collections: containerId ? [containerId] : undefined,
			assignees: draft.assigneeIds?.length ? [...draft.assigneeIds] : undefined,
			status: draft.statusId,
			priority: draft.priorityId,
		});
		const { data } = await session.request({ method: 'POST', url: '/tickets', body: { model } });
		// Merge answers `{ model, warnings, errors }`; a tracker written to asynchronously may answer no id yet.
		const created = record(data);
		const id = text(record(created.model).id) || text(created.id);
		if (!id) {
			throw new VoltTicketError('failed', 'Merge did not answer with the new ticket.');
		}
		return this.issue(session, this.ref(session, id));
	}

	/** Merge deletes nothing in the tracker behind it: closing the ticket is what it can do. */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'PATCH', url: `/tickets/${encodeURIComponent(ref.id)}`, body: { model: { status: 'CLOSED' } } });
	}

	async linkIssues(_session: ITrackerSession, _ref: IVoltTicketRef, _target: IVoltTicketRef, _kind: VoltTrackerRelationKind): Promise<void> {
		throw new VoltTicketError('unsupported', 'Merge\'s tickets have no relations to each other.');
	}

	//#region Merge's shapes

	/** The linked account's id is the last part of the connection's id, and a ref's scope. */
	private ref(session: ITrackerSession, id: string): IVoltTicketRef {
		const at = session.connectionId.indexOf('/');
		const scope = at >= 0 ? session.connectionId.slice(at + 1) : session.account?.id ?? '';
		return { provider: 'merge', host: session.host, scope, id };
	}

	/** Every page of a list (up to a few hundred items). */
	private async all(session: ITrackerSession, url: string): Promise<unknown[]> {
		const out: unknown[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const { data } = await session.request({ url, query: { page_size: PAGE, cursor }, maxAgeMs: NAMES_MAX_AGE });
			const answer = record(data);
			out.push(...list(answer.results));
			cursor = text(answer.next) || undefined;
			if (!cursor) {
				break;
			}
		}
		return out;
	}

	/** Names for the ids a ticket carries when Merge did not expand them. */
	private async names(session: ITrackerSession): Promise<INames> {
		const [users, collections] = await Promise.all([this.all(session, '/users'), this.all(session, '/collections')]);
		return {
			users: new Map(users.map(user).filter(isPresent).map(item => [item.id, item])),
			collections: new Map(collections.map(item => ({ id: text(record(item).id), name: text(record(item).name) })).filter(item => item.id).map(item => [item.id, item])),
		};
	}

	/** The id, among the linked account's users, of the person the account was linked by. */
	private async me(session: ITrackerSession): Promise<string | undefined> {
		const email = (session.account?.email ?? (await this.account(session)).email)?.toLowerCase();
		if (!email) {
			return undefined;
		}
		const users = await this.all(session, '/users');
		return text(record(users.find(item => (text(record(item).email_address) || text(record(item).email)).toLowerCase() === email)).id) || undefined;
	}

	private ticket(session: ITrackerSession, ticket: Json, names: INames): IVoltTrackerIssue | undefined {
		const id = text(ticket.id);
		if (!id || ticket.remote_was_deleted === true) {
			return undefined;
		}
		const ref = this.ref(session, id);
		const state = status(ticket.status);
		const assigneeUsers = list(ticket.assignees).map(item => user(item) ?? names.users.get(idOf(item)) ?? (idOf(item) ? { id: idOf(item), name: idOf(item) } : undefined)).filter(isPresent);
		const labelItems = list(ticket.tags).map(tag).filter(isPresent);
		const first = list(ticket.collections)[0];
		const collectionId = idOf(first);
		const container = collectionId ? { id: collectionId, name: text(record(first).name) || names.collections.get(collectionId)?.name || collectionId } : undefined;
		const parent = record(ticket.parent_ticket);
		const parentId = idOf(ticket.parent_ticket);
		// The tracker's own number where it has one people say; else the start of Merge's id.
		const number = text(ticket.ticket_number) || text(ticket.remote_id);
		const closed: VoltTicketState = state.category;
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: number ? (/^\d+$/.test(number) ? `#${number}` : number) : id.slice(0, 8),
			title: text(ticket.name),
			url: text(ticket.ticket_url) || 'https://app.merge.dev',
			state: closed,
			stateName: state.name,
			status: state,
			priority: priority(ticket.priority),
			assignees: assigneeUsers.map(item => item.name),
			assigneeUsers,
			...defined({ creator: user(ticket.creator) ?? names.users.get(idOf(ticket.creator)) }),
			labels: labelItems.map(item => item.name),
			labelItems,
			container,
			groupings: [],
			parent: parentId ? { label: text(parent.ticket_number) || text(parent.remote_id) || parentId.slice(0, 8), title: text(parent.name), ref: this.ref(session, parentId) } : undefined,
			type: text(ticket.ticket_type) || undefined,
			dueAt: time(ticket.due_date),
			createdAt: time(ticket.remote_created_at) ?? time(ticket.created_at),
			updatedAt: time(ticket.remote_updated_at) ?? time(ticket.modified_at),
			raw: defined({ remoteId: text(ticket.remote_id) || undefined, completedAt: text(ticket.completed_at) || undefined, collections: list(ticket.collections).map(idOf).filter(Boolean) }),
		});
	}

	//#endregion
}
