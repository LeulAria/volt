/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketComment, IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, VoltTicketError, VoltTicketState } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerActivity, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerLabel, IVoltTrackerPage, IVoltTrackerPullRequest, IVoltTrackerStatus, IVoltTrackerUser, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';
import { defined, hexColor, ITrackerAdapter, ITrackerSession, Json, list, record, text, time } from './trackerAdapter.js';

/** The workspace id that stands for boards outside any Trello workspace. */
export const TRELLO_PERSONAL_WORKSPACE = 'me';

const HOST = 'trello.com';
const BOARD_FIELDS = 'id,name,desc,url,shortLink,closed,idOrganization,prefs';
const LIST_FIELDS = 'id,name,pos,closed';
const MEMBER_FIELDS = 'fullName,username,avatarUrl';
const CARD_FIELDS = 'name,desc,url,shortUrl,shortLink,idShort,closed,due,dueComplete,start,dateLastActivity,idList,idBoard,idMembers,labels,badges,pos';
/** Lists change rarely, and every card read needs them to name its status. */
const LISTS_MAX_AGE = 60_000;

/** Trello's label colors as its own UI paints them. `_dark` and `_light` variants fall back to the base. */
const LABEL_COLORS: Readonly<Record<string, string>> = {
	green: '#4bce97', yellow: '#f5cd47', orange: '#fea362', red: '#f87168', purple: '#9f8fef',
	blue: '#579dff', sky: '#6cc3e0', lime: '#94c748', pink: '#e774bb', black: '#8590a2',
};

/**
 * Which of Volt's kinds a list comes down to, by its name: Trello has no status field, so the
 * name is all there is. The same rule voltTickets.ts applies to a single card.
 */
export function trelloListCategory(listName: string): VoltTicketState {
	if (/\b(done|complete|completed|shipped|released|closed)\b/i.test(listName)) {
		return 'done';
	}
	return /\b(doing|progress|review|testing|qa|started)\b/i.test(listName) ? 'started' : 'open';
}

/** `#rrggbb` for a Trello color name (`green`, `sky_dark`) or a hex value. */
export function trelloLabelColor(color: unknown): string | undefined {
	const name = text(color).trim().toLowerCase();
	return LABEL_COLORS[name] ?? LABEL_COLORS[name.replace(/_(dark|light)$/, '')] ?? hexColor(name);
}

/** A pull or merge request behind a URL attached to a card, when the URL is one. */
export function trelloPullRequest(url: string, title?: string): IVoltTrackerPullRequest | undefined {
	const match = /^https?:\/\/[^/\s]+\/.+?\/(pull|-\/merge_requests|merge_requests|pull-requests)\/(\d+)(?:[/?#].*)?$/i.exec(url.trim());
	if (!match) {
		return undefined;
	}
	const label = match[1].toLowerCase().includes('merge_requests') ? `!${match[2]}` : `#${match[2]}`;
	return { url: url.trim(), label, ...(title && title !== url ? { title } : {}) };
}

/** A Trello id is a Mongo ObjectId: its first 8 hex characters are when it was made, in seconds. */
function createdAtOf(id: string): number | undefined {
	const seconds = /^[0-9a-f]{24}$/i.test(id) ? parseInt(id.slice(0, 8), 16) : NaN;
	return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max)}...` : value;
const position = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const sameUrl = (a: string, b: string): boolean => a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase();

/** Trello sends a member's avatar without its size; the image lives one segment further. */
function avatar(value: unknown, size: number): string | undefined {
	const url = text(value);
	return url ? (/\.(png|jpe?g|gif)$/i.test(url) ? url : `${url}/${size}.png`) : undefined;
}

function user(json: unknown): IVoltTrackerUser | undefined {
	const member = record(json);
	const id = text(member.id);
	if (!id) {
		return undefined;
	}
	return defined({ id, name: text(member.fullName) || text(member.username) || id, login: text(member.username) || undefined, avatarUrl: avatar(member.avatarUrl, 50) });
}

function label(json: unknown): IVoltTrackerLabel | undefined {
	const item = record(json);
	const id = text(item.id);
	// A label may have no name: Trello then shows its color alone, so the color is its name.
	const name = text(item.name) || text(item.color);
	return id && name ? defined({ id, name, color: trelloLabelColor(item.color) }) : undefined;
}

function isPresent<T>(value: T | undefined): value is T {
	return value !== undefined;
}

interface IBoardRef {
	readonly id: string;
	readonly name: string;
	readonly key?: string;
}

/**
 * Trello: Workspace > Board > List > Card. A card has no status of its own: the list it stands
 * in is its status, and moving it to another list is the status change. There are no epics,
 * sprints or priorities, and none are made up here.
 */
export class TrelloTracker implements ITrackerAdapter {

	readonly provider = 'trello' as const;

	async account(session: ITrackerSession): Promise<IVoltTrackerAccount> {
		const { data } = await session.request({ url: '/members/me', query: { fields: 'id,fullName,username,avatarUrl,email' } });
		const member = record(data);
		const id = text(member.id);
		if (!id) {
			throw new VoltTicketError('failed', 'Trello did not say whose token this is.');
		}
		return defined({
			id,
			name: text(member.fullName) || text(member.username) || id,
			login: text(member.username) || undefined,
			email: text(member.email) || undefined,
			avatarUrl: avatar(member.avatarUrl, 50),
		});
	}

	async workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]> {
		const { data } = await session.request({ url: '/members/me/organizations', query: { fields: 'id,displayName,name,url,logoUrl' } });
		const workspaces = list(data).map((item): IVoltTrackerWorkspace | undefined => {
			const organization = record(item);
			const id = text(organization.id);
			return id ? defined({
				id,
				name: text(organization.displayName) || text(organization.name) || id,
				url: text(organization.url) || undefined,
				avatarUrl: avatar(organization.logoUrl, 170),
			}) : undefined;
		}).filter(isPresent);
		// Boards can live outside every workspace; they get a place of their own.
		workspaces.push({ id: TRELLO_PERSONAL_WORKSPACE, name: 'Personal boards', personal: true });
		return workspaces;
	}

	async containers(session: ITrackerSession, workspaceId: string | undefined, _cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>> {
		const personal = workspaceId === TRELLO_PERSONAL_WORKSPACE;
		const url = workspaceId && !personal ? `/organizations/${encodeURIComponent(workspaceId)}/boards` : '/members/me/boards';
		// Trello answers every board at once: one page, no cursor.
		const { data } = await session.request({ url, query: { filter: 'open', fields: BOARD_FIELDS } });
		const items = list(data)
			.filter(item => !personal || !text(record(item).idOrganization))
			.map(item => this.board(record(item)))
			.filter(isPresent);
		return { items, total: items.length };
	}

	async groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]> {
		if (kind !== 'list') {
			throw new VoltTicketError('unsupported', `A Trello board has lists, not ${kind}s.`);
		}
		const lists = await this.lists(session, containerId, 0);
		return lists.map(item => ({ kind: 'list' as const, id: item.id, name: item.name, state: item.category, raw: { position: item.position } }));
	}

	async containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta> {
		const board = encodeURIComponent(containerId);
		const [statuses, labels, members] = await Promise.all([
			this.lists(session, containerId, 0),
			session.request({ url: `/boards/${board}/labels`, query: { limit: 100, fields: 'id,name,color' } }),
			session.request({ url: `/boards/${board}/members`, query: { fields: `id,${MEMBER_FIELDS}` } }),
		]);
		return {
			statuses,
			labels: list(labels.data).map(label).filter(isPresent),
			members: list(members.data).map(user).filter(isPresent),
			priorities: [],
		};
	}

	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>> {
		const states = query.states?.length ? query.states : ['open', 'started'] as const;
		// An archived card counts as done, so only a read that wants those asks for closed cards.
		const withClosed = states.includes('done') || states.includes('canceled');
		const cardQuery = { fields: CARD_FIELDS, members: true, member_fields: MEMBER_FIELDS };

		let cards: IVoltTrackerIssue[];
		if (query.containerId) {
			const board = encodeURIComponent(query.containerId);
			const [lists, answer] = await Promise.all([
				this.lists(session, query.containerId, LISTS_MAX_AGE),
				session.request({ url: `/boards/${board}/cards/${withClosed ? 'all' : 'open'}`, query: cardQuery }),
			]);
			const byId = new Map(lists.map(item => [item.id, item]));
			cards = list(answer.data).map(item => this.card(session, record(item), byId, undefined)).filter(isPresent);
		} else {
			// What the user is on, across every open board. The boards come with their lists so
			// each card's status has a name without a request per board.
			const [boards, answer] = await Promise.all([
				session.request({ url: '/members/me/boards', query: { filter: 'open', fields: 'id,name,shortLink', lists: 'open', list_fields: LIST_FIELDS }, maxAgeMs: LISTS_MAX_AGE }),
				session.request({ url: '/members/me/cards', query: { filter: withClosed ? 'all' : 'visible', ...cardQuery } }),
			]);
			const byId = new Map<string, IVoltTrackerStatus>();
			const boardsById = new Map<string, IBoardRef>();
			for (const item of list(boards.data)) {
				const board = record(item);
				boardsById.set(text(board.id), defined({ id: text(board.id), name: text(board.name), key: text(board.shortLink) || undefined }));
				for (const status of this.statuses(board.lists)) {
					byId.set(status.id, status);
				}
			}
			cards = list(answer.data).map(item => this.card(session, record(item), byId, boardsById.get(text(record(item).idBoard)))).filter(isPresent);
		}

		// Trello neither filters nor pages a board's cards: both happen here.
		const me = query.assignee === 'me' && query.containerId ? await this.me(session) : undefined;
		const search = query.search?.trim().toLowerCase();
		const wanted = (query.labels ?? []).map(name => name.toLowerCase());
		const filtered = cards.filter(card => {
			if (!states.includes(card.state)) {
				return false;
			}
			if (query.grouping) {
				// Every card stands in a list, so "in no list" is nothing, and so is a kind Trello lacks.
				if (query.grouping.kind !== 'list' || query.grouping.id === null || card.status.id !== query.grouping.id) {
					return false;
				}
			}
			const memberIds = list(card.raw?.idMembers).map(text);
			if (query.assignee === 'none' && memberIds.length) {
				return false;
			}
			if (me && !memberIds.includes(me)) {
				return false;
			}
			if (typeof query.assignee === 'object' && !memberIds.includes(query.assignee.id)) {
				return false;
			}
			if (wanted.length) {
				const have = card.labels.map(name => name.toLowerCase());
				if (!wanted.every(name => have.includes(name))) {
					return false;
				}
			}
			if (query.updatedSince !== undefined && (card.updatedAt ?? 0) < query.updatedSince) {
				return false;
			}
			if (search && !`${card.title}\n${text(card.raw?.desc)}\n${card.label}`.toLowerCase().includes(search)) {
				return false;
			}
			return true;
		});

		const sort = query.sort ?? 'updated';
		filtered.sort((a, b) => {
			if (sort === 'created') {
				return (b.createdAt ?? 0) - (a.createdAt ?? 0);
			}
			if (sort === 'priority') {
				// Trello has no priority: the nearest thing is the order the board itself shows.
				return (a.container?.id ?? '').localeCompare(b.container?.id ?? '')
					|| (a.status.position ?? Number.MAX_SAFE_INTEGER) - (b.status.position ?? Number.MAX_SAFE_INTEGER)
					|| position(a.raw?.pos) - position(b.raw?.pos);
			}
			return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
		});

		const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 50)));
		const parsed = query.cursor ? parseInt(query.cursor, 10) : 0;
		const offset = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
		// The description was only kept for the search: a list row does not carry it.
		const items = filtered.slice(offset, offset + limit).map(card => {
			const { desc: _desc, ...raw } = card.raw ?? {};
			return { ...card, raw };
		});
		return { items, total: filtered.length, ...(offset + limit < filtered.length ? { cursor: String(offset + limit) } : {}) };
	}

	async issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail> {
		const { data } = await session.request({
			url: `/cards/${encodeURIComponent(ref.id)}`,
			query: {
				fields: CARD_FIELDS, list: true, list_fields: LIST_FIELDS, board: true, board_fields: 'name,shortLink',
				members: true, member_fields: MEMBER_FIELDS,
				actions: 'commentCard,updateCard:idList', actions_limit: 40,
				attachments: true, attachment_fields: 'name,url,date', checklists: 'all',
			},
		});
		const card = record(data);
		const boardJson = record(card.board);
		const boardId = text(boardJson.id) || text(card.idBoard);
		const transitions = boardId ? await this.lists(session, boardId, LISTS_MAX_AGE) : [];
		const board: IBoardRef | undefined = boardId ? defined({ id: boardId, name: text(boardJson.name), key: text(boardJson.shortLink) || undefined }) : undefined;
		const base = this.card(session, card, new Map(transitions.map(item => [item.id, item])), board);
		if (!base) {
			throw new VoltTicketError('notFound', 'Trello has no such card.');
		}

		const comments: IVoltTicketComment[] = [];
		const activity: IVoltTrackerActivity[] = [];
		for (const item of list(card.actions)) {
			const action = record(item);
			const actionData = record(action.data);
			const member = record(action.memberCreator);
			const actor = text(member.fullName) || text(member.username);
			const at = time(action.date) ?? 0;
			if (action.type === 'commentCard') {
				const body = clip(text(actionData.text), TICKET_COMMENT_CHARS);
				if (body) {
					comments.push({ author: actor || 'unknown', at, body });
				}
			} else if (action.type === 'updateCard') {
				const from = text(record(actionData.listBefore).name);
				const to = text(record(actionData.listAfter).name);
				if (from && to) {
					activity.push({ at, text: `moved this from ${from} to ${to}`, ...(actor ? { actor } : {}) });
				}
			}
		}
		// Trello lists actions newest first; a ticket reads oldest first.
		comments.sort((a, b) => a.at - b.at);
		activity.sort((a, b) => a.at - b.at);

		const pullRequests: IVoltTrackerPullRequest[] = [];
		for (const item of list(card.attachments)) {
			const attachment = record(item);
			const pullRequest = trelloPullRequest(text(attachment.url), text(attachment.name) || undefined);
			if (pullRequest && !pullRequests.some(other => sameUrl(other.url, pullRequest.url))) {
				pullRequests.push(pullRequest);
			}
		}

		const { desc: _desc, ...raw } = base.raw ?? {};
		return {
			...base,
			raw,
			body: clip(text(card.desc), TICKET_BODY_CHARS),
			comments: comments.slice(-TICKET_COMMENTS),
			commentCount: base.commentCount ?? comments.length,
			pullRequests,
			// A checklist item is not a card, so a card has no children.
			children: [],
			transitions,
			activity,
		};
	}

	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail> {
		if (change.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Trello cards have no priority.');
		}
		if (change.grouping && change.grouping.kind !== 'list') {
			throw new VoltTicketError('unsupported', `A Trello board has lists, not ${change.grouping.kind}s.`);
		}
		if (change.grouping && change.grouping.id === null && change.statusId === undefined) {
			throw new VoltTicketError('unsupported', 'A Trello card is always in a list.');
		}
		const card = `/cards/${encodeURIComponent(ref.id)}`;
		// The list is the status: either way of naming it moves the card.
		const idList = change.statusId ?? change.grouping?.id ?? undefined;
		const body = defined({
			name: change.title,
			desc: change.description,
			idList,
			idMembers: change.assigneeIds ? change.assigneeIds.join(',') : undefined,
		}) as Record<string, unknown>;
		if (change.dueAt !== undefined) {
			body.due = change.dueAt === null ? null : new Date(change.dueAt).toISOString();
		}
		if (Object.keys(body).length) {
			await session.request({ method: 'PUT', url: card, body });
		}

		const add = change.addLabelIds ?? [];
		const remove = change.removeLabelIds ?? [];
		if (add.length || remove.length) {
			// Trello refuses to add a label the card has, or to take off one it lacks.
			const current = await session.request({ url: card, query: { fields: 'idLabels' } });
			const have = new Set(list(record(current.data).idLabels).map(text));
			for (const id of new Set(add)) {
				if (!have.has(id)) {
					await session.request({ method: 'POST', url: `${card}/idLabels`, body: { value: id } });
				}
			}
			for (const id of new Set(remove)) {
				if (have.has(id) && !add.includes(id)) {
					await session.request({ method: 'DELETE', url: `${card}/idLabels/${encodeURIComponent(id)}` });
				}
			}
		}
		return this.issue(session, ref);
	}

	async addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void> {
		// In the body, not the query: a comment can be far longer than a URL may be.
		await session.request({ method: 'POST', url: `/cards/${encodeURIComponent(ref.id)}/actions/comments`, body: { text: body } });
	}

	async linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void> {
		const attachments = `/cards/${encodeURIComponent(ref.id)}/attachments`;
		const { data } = await session.request({ url: attachments, query: { fields: 'url' } });
		if (list(data).some(item => sameUrl(text(record(item).url), pullRequest.url))) {
			return;
		}
		await session.request({ method: 'POST', url: attachments, body: defined({ url: pullRequest.url, name: pullRequest.title || undefined }) });
	}

	async createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail> {
		if (draft.priorityId !== undefined) {
			throw new VoltTicketError('unsupported', 'Trello cards have no priority.');
		}
		if (draft.grouping && draft.grouping.kind !== 'list') {
			throw new VoltTicketError('unsupported', `A Trello board has lists, not ${draft.grouping.kind}s.`);
		}
		// A card is made in a list; with none named it goes where the board starts.
		const idList = draft.statusId ?? draft.grouping?.id ?? (await this.lists(session, containerId, 0))[0]?.id;
		if (!idList) {
			throw new VoltTicketError('failed', 'This Trello board has no list to put a card in.');
		}
		const { data } = await session.request({
			method: 'POST', url: '/cards',
			body: defined({
				idList,
				name: draft.title,
				desc: draft.description,
				idMembers: draft.assigneeIds?.length ? draft.assigneeIds.join(',') : undefined,
				idLabels: draft.labelIds?.length ? draft.labelIds.join(',') : undefined,
			}),
		});
		const id = text(record(data).shortLink) || text(record(data).id);
		if (!id) {
			throw new VoltTicketError('failed', 'Trello did not answer with the new card.');
		}
		return this.issue(session, { provider: 'trello', host: HOST, id });
	}

	/** Deletes the card for good: Trello keeps no trash for a deleted card (archiving is `closed`). */
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void> {
		await session.request({ method: 'DELETE', url: `/cards/${encodeURIComponent(ref.id)}` });
	}

	async linkIssues(_session: ITrackerSession, _ref: IVoltTicketRef, _target: IVoltTicketRef, _kind: VoltTrackerRelationKind): Promise<void> {
		throw new VoltTicketError('unsupported', 'Trello cards have no relations to each other.');
	}

	//#region Trello's shapes

	private board(board: Json): IVoltTrackerContainer | undefined {
		const id = text(board.id);
		if (!id) {
			return undefined;
		}
		const background = text(record(board.prefs).backgroundColor);
		return defined({
			id,
			workspaceId: text(board.idOrganization) || TRELLO_PERSONAL_WORKSPACE,
			name: text(board.name) || id,
			key: text(board.shortLink) || undefined,
			url: text(board.url) || undefined,
			description: text(board.desc) || undefined,
			groupingKinds: ['list'] as const,
			archived: board.closed === true ? true : undefined,
			raw: background ? { backgroundColor: background } : undefined,
		});
	}

	/** Open lists, left to right, as statuses. */
	private statuses(json: unknown): IVoltTrackerStatus[] {
		return list(json).map(record)
			.filter(item => text(item.id) && item.closed !== true)
			.sort((a, b) => position(a.pos) - position(b.pos))
			.map((item, index) => ({ id: text(item.id), name: text(item.name), category: trelloListCategory(text(item.name)), position: index }));
	}

	private async lists(session: ITrackerSession, boardId: string, maxAgeMs: number): Promise<IVoltTrackerStatus[]> {
		const { data } = await session.request({ url: `/boards/${encodeURIComponent(boardId)}/lists`, query: { filter: 'open', fields: LIST_FIELDS }, ...(maxAgeMs ? { maxAgeMs } : {}) });
		return this.statuses(data);
	}

	private async me(session: ITrackerSession): Promise<string> {
		if (session.account?.id) {
			return session.account.id;
		}
		const { data } = await session.request({ url: '/members/me', query: { fields: 'id' }, maxAgeMs: LISTS_MAX_AGE });
		return text(record(data).id);
	}

	/** A card as a row. `raw.desc` rides along for the search and is dropped before the row leaves. */
	private card(session: ITrackerSession, card: Json, lists: ReadonlyMap<string, IVoltTrackerStatus>, board: IBoardRef | undefined): IVoltTrackerIssue | undefined {
		const id = text(card.id);
		const shortLink = text(card.shortLink);
		if (!id || !shortLink) {
			return undefined;
		}
		const ref: IVoltTicketRef = { provider: 'trello', host: HOST, id: shortLink };
		const idList = text(card.idList);
		const own = record(card.list);
		// The card's list may be archived, and then it is not among the board's open ones.
		const status: IVoltTrackerStatus = lists.get(idList) ?? { id: idList, name: text(own.name) || 'Archived list', category: trelloListCategory(text(own.name)) };
		const closed = card.closed === true;
		const state: VoltTicketState = closed || card.dueComplete === true ? 'done' : status.category;
		const assigneeUsers = list(card.members).map(user).filter(isPresent);
		const labelItems = list(card.labels).map(label).filter(isPresent);
		const ownBoard = record(card.board);
		const container: IBoardRef | undefined = board ?? (text(ownBoard.id) ? defined({ id: text(ownBoard.id), name: text(ownBoard.name), key: text(ownBoard.shortLink) || undefined }) : undefined);
		const badges = record(card.badges);
		return defined({
			key: ticketKey(ref),
			ref,
			id,
			connectionId: session.connectionId,
			label: text(card.idShort) ? `#${text(card.idShort)}` : 'Card',
			title: text(card.name),
			url: text(card.shortUrl) || text(card.url) || `https://trello.com/c/${shortLink}`,
			state,
			stateName: closed ? 'Archived' : status.name || 'Open',
			status,
			assignees: assigneeUsers.map(member => member.name),
			assigneeUsers,
			labels: labelItems.map(item => item.name),
			labelItems,
			container,
			groupings: idList ? [{ kind: 'list' as const, id: idList, name: status.name }] : [],
			updatedAt: time(card.dateLastActivity),
			createdAt: createdAtOf(id),
			dueAt: time(card.due),
			commentCount: typeof badges.comments === 'number' ? badges.comments : undefined,
			raw: {
				idList,
				pos: position(card.pos),
				dueComplete: card.dueComplete === true,
				start: text(card.start) || null,
				idMembers: list(card.idMembers).map(text),
				desc: text(card.desc),
			},
		});
	}

	//#endregion
}
