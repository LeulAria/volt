/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IVoltTicketRef, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';
import { TrelloTracker, trelloLabelColor, trelloListCategory, trelloPullRequest } from '../../node/trackers/trelloTracker.js';

const KEY = 'k3y-do-not-leak';
const TOKEN = 't0ken-do-not-leak';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** A session that answers by `METHOD path` and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'trello:trello.com';
	readonly host = 'trello.com';
	readonly apiBase = 'https://api.trello.com/1';
	readonly account = { id: 'm-me', name: 'Ada' };
	readonly calls: ITrackerRequest[] = [];

	constructor(private readonly answers: Record<string, Answer>) { }

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		this.calls.push(request);
		const key = `${request.method ?? 'GET'} ${request.url}`;
		if (!(key in this.answers)) {
			throw new VoltTicketError('notFound', `No canned answer for ${key}`);
		}
		const answer = this.answers[key];
		return { status: 200, headers: {}, data: (typeof answer === 'function' ? answer(request) : answer) as T };
	}

	async graphql<T = unknown>(): Promise<T> {
		throw new Error('Trello has no GraphQL');
	}

	sent(method: string): string[] {
		return this.calls.filter(call => (call.method ?? 'GET') === method).map(call => call.url);
	}
}

// Card ids carry their creation time in the first 8 hex characters.
const id = (seconds: number, tail: string) => seconds.toString(16).padStart(8, '0') + tail.padStart(16, '0');
const CARD_1 = id(1_700_000_000, '1');
const CARD_2 = id(1_700_000_100, '2');
const CARD_3 = id(1_700_000_200, '3');
const CARD_4 = id(1_700_000_300, '4');

const LISTS = [
	{ id: 'l-done', name: 'Done', pos: 300, closed: false },
	{ id: 'l-todo', name: 'To Do', pos: 100, closed: false },
	{ id: 'l-doing', name: 'In Progress', pos: 200, closed: false },
];

const ada = { id: 'm-me', fullName: 'Ada Lovelace', username: 'ada', avatarUrl: 'https://trello-members.example/ada' };
const bob = { id: 'm-bob', fullName: 'Bob', username: 'bob', avatarUrl: null };

const CARDS = [
	{ id: CARD_1, name: 'Fix the login', desc: 'Safari loses the cookie', shortLink: 'aaa111', shortUrl: 'https://trello.com/c/aaa111', idShort: 7, closed: false, due: '2026-12-24T10:00:00.000Z', dueComplete: false, start: null, dateLastActivity: '2026-12-01T00:00:00.000Z', idList: 'l-todo', idMembers: ['m-me'], members: [ada], labels: [{ id: 'lb-bug', name: 'bug', color: 'red' }], badges: { comments: 3 }, pos: 2 },
	{ id: CARD_2, name: 'Write the docs', desc: '', shortLink: 'bbb222', shortUrl: 'https://trello.com/c/bbb222', idShort: 8, closed: false, due: null, dueComplete: false, dateLastActivity: '2026-12-03T00:00:00.000Z', idList: 'l-doing', idMembers: ['m-bob'], members: [bob], labels: [{ id: 'lb-sky', name: '', color: 'sky_dark' }], badges: { comments: 0 }, pos: 1 },
	{ id: CARD_3, name: 'Ship it', desc: '', shortLink: 'ccc333', shortUrl: 'https://trello.com/c/ccc333', idShort: 9, closed: false, due: null, dueComplete: false, dateLastActivity: '2026-12-02T00:00:00.000Z', idList: 'l-done', idMembers: [], members: [], labels: [], badges: { comments: 0 }, pos: 1 },
	{ id: CARD_4, name: 'Tidy the backlog', desc: '', shortLink: 'ddd444', shortUrl: 'https://trello.com/c/ddd444', idShort: 10, closed: false, due: null, dueComplete: false, dateLastActivity: '2026-12-04T00:00:00.000Z', idList: 'l-todo', idMembers: [], members: [], labels: [{ id: 'lb-bug', name: 'bug', color: 'red' }], badges: { comments: 0 }, pos: 1 },
];

const ARCHIVED = { id: id(1_600_000_000, '5'), name: 'Old idea', desc: '', shortLink: 'eee555', idShort: 2, closed: true, dateLastActivity: '2026-01-01T00:00:00.000Z', idList: 'l-todo', idMembers: [], members: [], labels: [], badges: {}, pos: 9 };

const ref: IVoltTicketRef = { provider: 'trello', host: 'trello.com', id: 'aaa111' };

function detail(extra: Record<string, unknown> = {}) {
	return {
		...CARDS[0], idBoard: 'b-1',
		list: { id: 'l-todo', name: 'To Do' },
		board: { id: 'b-1', name: 'Web', shortLink: 'brd1' },
		actions: [
			{ type: 'commentCard', date: '2026-12-02T10:00:00.000Z', data: { text: 'Second' }, memberCreator: bob },
			{ type: 'updateCard', date: '2026-12-02T09:00:00.000Z', data: { listBefore: { id: 'l-doing', name: 'In Progress' }, listAfter: { id: 'l-todo', name: 'To Do' } }, memberCreator: ada },
			{ type: 'commentCard', date: '2026-12-01T10:00:00.000Z', data: { text: 'First' }, memberCreator: ada },
		],
		attachments: [
			{ id: 'at-1', name: 'Fix login (#45)', url: 'https://github.com/acme/app/pull/45' },
			{ id: 'at-2', name: 'mockup.png', url: 'https://trello.com/1/cards/x/attachments/y/download/mockup.png' },
			{ id: 'at-3', name: 'MR', url: 'https://gitlab.com/acme/app/-/merge_requests/12' },
		],
		checklists: [{ id: 'ch-1', name: 'Steps', checkItems: [{ id: 'ci-1', name: 'Reproduce', state: 'complete' }] }],
		...extra,
	};
}

function board(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({
		'GET /boards/b-1/lists': LISTS,
		'GET /boards/b-1/cards/open': CARDS,
		'GET /boards/b-1/cards/all': [...CARDS, ARCHIVED],
		'GET /cards/aaa111': (request: ITrackerRequest) => request.query?.fields === 'idLabels' ? { id: CARD_1, idLabels: ['lb-bug', 'lb-old'] } : detail(),
		...extra,
	});
}

suite('Volt trackers: Trello', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const trello = new TrelloTracker();

	test('names a list\'s category, a label\'s color and a pull request URL', () => {
		assert.strictEqual(trelloListCategory('Done'), 'done');
		assert.strictEqual(trelloListCategory('In Review'), 'started');
		assert.strictEqual(trelloListCategory('Backlog'), 'open');
		assert.strictEqual(trelloLabelColor('green'), '#4bce97');
		assert.strictEqual(trelloLabelColor('sky_dark'), '#6cc3e0');
		assert.strictEqual(trelloLabelColor('pink_light'), '#e774bb');
		assert.strictEqual(trelloLabelColor(null), undefined);
		assert.deepStrictEqual(trelloPullRequest('https://github.com/acme/app/pull/45', 'Fix'), { url: 'https://github.com/acme/app/pull/45', label: '#45', title: 'Fix' });
		assert.strictEqual(trelloPullRequest('https://gitlab.com/g/sub/app/-/merge_requests/12')?.label, '!12');
		assert.strictEqual(trelloPullRequest('https://bitbucket.org/acme/app/pull-requests/3/diff')?.label, '#3');
		assert.strictEqual(trelloPullRequest('https://github.com/acme/app/issues/45'), undefined);
	});

	test('reads the account, the workspaces and a personal place for boards in none', async () => {
		const session = new FakeSession({
			'GET /members/me': { id: 'm-me', fullName: 'Ada Lovelace', username: 'ada', email: 'ada@example.com', avatarUrl: 'https://trello-members.example/ada' },
			'GET /members/me/organizations': [{ id: 'o-1', displayName: 'Acme Inc', name: 'acme', url: 'https://trello.com/w/acme', logoUrl: null }],
		});
		assert.deepStrictEqual(await trello.account(session), { id: 'm-me', name: 'Ada Lovelace', login: 'ada', email: 'ada@example.com', avatarUrl: 'https://trello-members.example/ada/50.png' });
		assert.deepStrictEqual(await trello.workspaces(session), [
			{ id: 'o-1', name: 'Acme Inc', url: 'https://trello.com/w/acme' },
			{ id: 'me', name: 'Personal boards', personal: true },
		]);
	});

	test('lists a workspace\'s boards, and only unowned boards as personal', async () => {
		const mine = [
			{ id: 'b-1', name: 'Web', desc: 'The site', url: 'https://trello.com/b/brd1/web', shortLink: 'brd1', closed: false, idOrganization: 'o-1', prefs: { backgroundColor: '#0079bf' } },
			{ id: 'b-2', name: 'Home', desc: '', url: 'https://trello.com/b/brd2/home', shortLink: 'brd2', closed: false, idOrganization: null, prefs: {} },
		];
		const session = new FakeSession({ 'GET /organizations/o-1/boards': [mine[0]], 'GET /members/me/boards': mine });
		const inWorkspace = await trello.containers(session, 'o-1', undefined);
		assert.deepStrictEqual(inWorkspace, {
			items: [{ id: 'b-1', workspaceId: 'o-1', name: 'Web', key: 'brd1', url: 'https://trello.com/b/brd1/web', description: 'The site', groupingKinds: ['list'], raw: { backgroundColor: '#0079bf' } }],
			total: 1,
		});
		assert.strictEqual(session.calls[0].query?.filter, 'open');
		assert.deepStrictEqual((await trello.containers(session, 'me', undefined)).items.map(item => item.id), ['b-2']);
		assert.deepStrictEqual((await trello.containers(session, undefined, undefined)).items.map(item => item.id), ['b-1', 'b-2']);
	});

	test('a board\'s lists are its groupings and its statuses, left to right', async () => {
		const session = board({
			'GET /boards/b-1/labels': [{ id: 'lb-bug', name: 'bug', color: 'red' }, { id: 'lb-sky', name: '', color: 'sky_dark' }, { id: 'lb-none', name: '', color: null }],
			'GET /boards/b-1/members': [ada, bob],
		});
		assert.deepStrictEqual((await trello.groupings(session, 'b-1', 'list')).map(item => [item.kind, item.id, item.name]), [['list', 'l-todo', 'To Do'], ['list', 'l-doing', 'In Progress'], ['list', 'l-done', 'Done']]);
		await assert.rejects(trello.groupings(session, 'b-1', 'sprint'), err => voltTicketErrorCode(err) === 'unsupported');

		const meta = await trello.containerMeta(session, 'b-1');
		assert.deepStrictEqual(meta.statuses, [
			{ id: 'l-todo', name: 'To Do', category: 'open', position: 0 },
			{ id: 'l-doing', name: 'In Progress', category: 'started', position: 1 },
			{ id: 'l-done', name: 'Done', category: 'done', position: 2 },
		]);
		assert.deepStrictEqual(meta.labels, [{ id: 'lb-bug', name: 'bug', color: '#f87168' }, { id: 'lb-sky', name: 'sky_dark', color: '#6cc3e0' }]);
		assert.deepStrictEqual(meta.members, [
			{ id: 'm-me', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://trello-members.example/ada/50.png' },
			{ id: 'm-bob', name: 'Bob', login: 'bob' },
		]);
		assert.deepStrictEqual(meta.priorities, []);
	});

	test('maps a card: its list is its status', async () => {
		const session = board();
		const page = await trello.issues(session, { connectionId: session.connectionId, containerId: 'b-1', search: 'login' });
		assert.strictEqual(page.total, 1);
		assert.deepStrictEqual(page.items[0], {
			key: ticketKey(ref),
			ref,
			id: CARD_1,
			connectionId: 'trello:trello.com',
			label: '#7',
			title: 'Fix the login',
			url: 'https://trello.com/c/aaa111',
			state: 'open',
			stateName: 'To Do',
			status: { id: 'l-todo', name: 'To Do', category: 'open', position: 0 },
			assignees: ['Ada Lovelace'],
			assigneeUsers: [{ id: 'm-me', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://trello-members.example/ada/50.png' }],
			labels: ['bug'],
			labelItems: [{ id: 'lb-bug', name: 'bug', color: '#f87168' }],
			groupings: [{ kind: 'list', id: 'l-todo', name: 'To Do' }],
			updatedAt: Date.parse('2026-12-01T00:00:00.000Z'),
			createdAt: 1_700_000_000_000,
			dueAt: Date.parse('2026-12-24T10:00:00.000Z'),
			commentCount: 3,
			raw: { idList: 'l-todo', pos: 2, dueComplete: false, start: null, idMembers: ['m-me'] },
		});
	});

	test('filters, sorts and pages a board\'s cards itself', async () => {
		const session = board();
		const ask = async (query: Partial<Parameters<TrelloTracker['issues']>[1]>) => (await trello.issues(session, { connectionId: session.connectionId, containerId: 'b-1', ...query }));
		const links = async (query: Partial<Parameters<TrelloTracker['issues']>[1]>) => (await ask(query)).items.map(item => item.ref.id);

		// Open and started by default, newest activity first; the Done list is left out.
		assert.deepStrictEqual(await links({}), ['ddd444', 'bbb222', 'aaa111']);
		assert.ok(session.sent('GET').includes('/boards/b-1/cards/open') && !session.sent('GET').includes('/boards/b-1/cards/all'));

		assert.deepStrictEqual(await links({ grouping: { kind: 'list', id: 'l-todo' } }), ['ddd444', 'aaa111']);
		assert.deepStrictEqual(await links({ grouping: { kind: 'list', id: null } }), []);
		assert.deepStrictEqual(await links({ assignee: 'me' }), ['aaa111']);
		assert.deepStrictEqual(await links({ assignee: 'none' }), ['ddd444']);
		assert.deepStrictEqual(await links({ assignee: { id: 'm-bob' } }), ['bbb222']);
		assert.deepStrictEqual(await links({ labels: ['BUG'] }), ['ddd444', 'aaa111']);
		assert.deepStrictEqual(await links({ labels: ['sky_dark'] }), ['bbb222']);
		assert.deepStrictEqual(await links({ updatedSince: Date.parse('2026-12-03T00:00:00.000Z') }), ['ddd444', 'bbb222']);
		assert.deepStrictEqual(await links({ search: 'cookie' }), ['aaa111']);
		assert.deepStrictEqual(await links({ search: '#8' }), ['bbb222']);
		assert.deepStrictEqual(await links({ states: ['started'] }), ['bbb222']);
		assert.deepStrictEqual(await links({ sort: 'created' }), ['ddd444', 'bbb222', 'aaa111']);
		// The board's own order: lists left to right, cards top to bottom.
		assert.deepStrictEqual(await links({ sort: 'priority' }), ['ddd444', 'aaa111', 'bbb222']);

		// Done takes in archived cards, which only the `all` read has.
		assert.deepStrictEqual(await links({ states: ['done'] }), ['ccc333', 'eee555']);
		assert.ok(session.sent('GET').includes('/boards/b-1/cards/all'));
		assert.strictEqual((await ask({ states: ['done'] })).items[1].stateName, 'Archived');

		const first = await ask({ limit: 2 });
		assert.deepStrictEqual([first.items.map(item => item.ref.id), first.cursor, first.total], [['ddd444', 'bbb222'], '2', 3]);
		const second = await ask({ limit: 2, cursor: first.cursor });
		assert.deepStrictEqual([second.items.map(item => item.ref.id), second.cursor, second.total], [['aaa111'], undefined, 3]);
	});

	test('with no board, lists the user\'s cards across boards with each list named', async () => {
		const session = new FakeSession({
			'GET /members/me/boards': [{ id: 'b-1', name: 'Web', shortLink: 'brd1', lists: LISTS }],
			'GET /members/me/cards': [{ ...CARDS[0], idBoard: 'b-1' }],
		});
		const page = await trello.issues(session, { connectionId: session.connectionId, assignee: 'me' });
		assert.strictEqual(page.items.length, 1);
		assert.deepStrictEqual(page.items[0].container, { id: 'b-1', name: 'Web', key: 'brd1' });
		assert.deepStrictEqual(page.items[0].status, { id: 'l-todo', name: 'To Do', category: 'open', position: 0 });
	});

	test('reads a card in full: comments, moves, pull requests and where it can go', async () => {
		const session = board();
		const card = await trello.issue(session, ref);
		assert.strictEqual(card.body, 'Safari loses the cookie');
		assert.deepStrictEqual(card.container, { id: 'b-1', name: 'Web', key: 'brd1' });
		assert.deepStrictEqual(card.comments.map(comment => [comment.author, comment.body]), [['Ada Lovelace', 'First'], ['Bob', 'Second']]);
		assert.strictEqual(card.commentCount, 3);
		assert.deepStrictEqual(card.activity, [{ at: Date.parse('2026-12-02T09:00:00.000Z'), text: 'moved this from In Progress to To Do', actor: 'Ada Lovelace' }]);
		assert.deepStrictEqual(card.pullRequests, [
			{ url: 'https://github.com/acme/app/pull/45', label: '#45', title: 'Fix login (#45)' },
			{ url: 'https://gitlab.com/acme/app/-/merge_requests/12', label: '!12', title: 'MR' },
		]);
		assert.deepStrictEqual(card.children, []);
		assert.deepStrictEqual(card.transitions.map(status => status.id), ['l-todo', 'l-doing', 'l-done']);
		assert.strictEqual(card.status.id, 'l-todo');
		assert.strictEqual(card.priority, undefined);
	});

	test('a status change moves the card to that list', async () => {
		const session = board({ 'PUT /cards/aaa111': {} });
		await trello.updateIssue(session, ref, { statusId: 'l-doing', title: 'Fix the login now', assigneeIds: ['m-me', 'm-bob'], dueAt: null });
		const put = session.calls.find(call => call.method === 'PUT');
		assert.deepStrictEqual(put?.body, { name: 'Fix the login now', idList: 'l-doing', idMembers: 'm-me,m-bob', due: null });
		assert.strictEqual(put?.query, undefined);

		const viaList = board({ 'PUT /cards/aaa111': {} });
		await trello.updateIssue(viaList, ref, { grouping: { kind: 'list', id: 'l-done' }, dueAt: Date.parse('2026-12-25T00:00:00.000Z') });
		assert.deepStrictEqual(viaList.calls.find(call => call.method === 'PUT')?.body, { idList: 'l-done', due: '2026-12-25T00:00:00.000Z' });

		await assert.rejects(trello.updateIssue(session, ref, { priorityId: 'high' }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(trello.updateIssue(session, ref, { grouping: { kind: 'list', id: null } }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(trello.updateIssue(session, ref, { grouping: { kind: 'epic', id: 'e-1' } }), err => voltTicketErrorCode(err) === 'unsupported');
	});

	test('adds and removes labels one call each, skipping what is already so', async () => {
		const session = board({ 'POST /cards/aaa111/idLabels': [], 'DELETE /cards/aaa111/idLabels/lb-old': {} });
		await trello.updateIssue(session, ref, { addLabelIds: ['lb-new', 'lb-bug'], removeLabelIds: ['lb-old', 'lb-absent'] });
		assert.deepStrictEqual(session.calls.filter(call => call.method === 'POST').map(call => [call.url, call.body]), [['/cards/aaa111/idLabels', { value: 'lb-new' }]]);
		assert.deepStrictEqual(session.sent('DELETE'), ['/cards/aaa111/idLabels/lb-old']);
		assert.deepStrictEqual(session.sent('PUT'), []);
	});

	test('comments go in the body, and a pull request is attached once', async () => {
		const session = board({
			'POST /cards/aaa111/actions/comments': {},
			'GET /cards/aaa111/attachments': [{ id: 'at-1', url: 'https://github.com/acme/app/pull/45' }],
			'POST /cards/aaa111/attachments': {},
		});
		await trello.addComment(session, ref, 'On it');
		const comment = session.calls[0];
		assert.deepStrictEqual([comment.method, comment.url, comment.query, comment.body], ['POST', '/cards/aaa111/actions/comments', undefined, { text: 'On it' }]);

		await trello.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/45/', title: 'Fix login' });
		assert.deepStrictEqual(session.sent('POST'), ['/cards/aaa111/actions/comments']);

		await trello.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/46', title: 'Follow-up' });
		assert.deepStrictEqual(session.calls[session.calls.length - 1].body, { url: 'https://github.com/acme/app/pull/46', name: 'Follow-up' });
	});

	test('creates a card in the named list, or the board\'s first', async () => {
		const session = board({ 'POST /cards': { id: CARD_1, shortLink: 'aaa111' } });
		const created = await trello.createIssue(session, 'b-1', { title: 'New card', description: 'Body', assigneeIds: ['m-me'], labelIds: ['lb-bug', 'lb-sky'] });
		assert.deepStrictEqual(session.calls.find(call => call.method === 'POST')?.body, { idList: 'l-todo', name: 'New card', desc: 'Body', idMembers: 'm-me', idLabels: 'lb-bug,lb-sky' });
		assert.strictEqual(created.ref.id, 'aaa111');

		const named = board({ 'POST /cards': { id: CARD_1, shortLink: 'aaa111' } });
		await trello.createIssue(named, 'b-1', { title: 'New card', statusId: 'l-doing' });
		assert.deepStrictEqual(named.calls[0].body, { idList: 'l-doing', name: 'New card' });
		await assert.rejects(trello.createIssue(named, 'b-1', { title: 'x', priorityId: 'p' }), err => voltTicketErrorCode(err) === 'unsupported');
	});

	test('never puts a key or a token in a URL, a query or a header', async () => {
		const session = board({
			'GET /members/me': { id: 'm-me', fullName: 'Ada' },
			'GET /members/me/organizations': [],
			'GET /members/me/boards': [],
			'GET /members/me/cards': [],
			'GET /boards/b-1/labels': [],
			'GET /boards/b-1/members': [],
			'PUT /cards/aaa111': {},
			'POST /cards/aaa111/idLabels': [],
			'POST /cards/aaa111/actions/comments': {},
			'GET /cards/aaa111/attachments': [],
			'POST /cards/aaa111/attachments': {},
			'POST /cards': { shortLink: 'aaa111' },
		});
		await trello.account(session);
		await trello.workspaces(session);
		await trello.containers(session, 'me', undefined);
		await trello.groupings(session, 'b-1', 'list');
		await trello.containerMeta(session, 'b-1');
		await trello.issues(session, { connectionId: session.connectionId, containerId: 'b-1' });
		await trello.issues(session, { connectionId: session.connectionId });
		await trello.issue(session, ref);
		await trello.updateIssue(session, ref, { statusId: 'l-doing', addLabelIds: ['lb-new'] });
		await trello.addComment(session, ref, 'Hi');
		await trello.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' });
		await trello.createIssue(session, 'b-1', { title: 'New' });

		assert.ok(session.calls.length > 15);
		for (const call of session.calls) {
			const sent = JSON.stringify({ url: call.url, query: call.query, headers: call.headers });
			assert.ok(call.url.startsWith('/'), call.url);
			assert.ok(!/[?&](key|token)=/.test(call.url) && !sent.includes(KEY) && !sent.includes(TOKEN), sent);
			assert.ok(!Object.keys(call.query ?? {}).some(name => name === 'key' || name === 'token'), sent);
			assert.strictEqual(call.headers, undefined);
		}
	});

	test('deleting deletes the card; cards have no relations', async () => {
		const session = new FakeSession({ 'DELETE /cards/aaa111': {} });
		await trello.deleteIssue(session, ref);
		assert.deepStrictEqual(session.sent('DELETE'), ['/cards/aaa111']);
		await assert.rejects(trello.linkIssues(session, ref, { ...ref, id: 'bbb222' }, 'blocks'), err => voltTicketErrorCode(err) === 'unsupported');
		assert.strictEqual(session.calls.length, 1);
	});
});
