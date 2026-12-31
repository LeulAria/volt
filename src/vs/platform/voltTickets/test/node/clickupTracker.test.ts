/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IVoltTicketRef, TICKET_BODY_CHARS, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery } from '../../common/voltTrackers.js';
import { ClickupTracker } from '../../node/trackers/clickupTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';
import { createTrackerSession } from '../../node/trackers/trackerSession.js';

const TOKEN = 'pk_do-not-leak';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** A session that answers by `METHOD path` (array filters, which travel in the path, left off) and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'clickup:app.clickup.com';
	readonly host = 'app.clickup.com';
	readonly apiBase = 'https://api.clickup.com/api/v2';
	readonly account = { id: '1', name: 'Ada' };
	readonly calls: ITrackerRequest[] = [];

	constructor(private readonly answers: Record<string, Answer>) { }

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		this.calls.push(request);
		const key = `${request.method ?? 'GET'} ${request.url.split('?')[0]}`;
		if (!Object.hasOwn(this.answers, key)) {
			throw new VoltTicketError('notFound', `No canned answer for ${key}`);
		}
		const answer = this.answers[key];
		return { status: 200, headers: {}, data: (typeof answer === 'function' ? answer(request) : answer) as T };
	}

	async graphql<T = unknown>(): Promise<T> {
		throw new Error('ClickUp has no GraphQL');
	}

	/** The writes, as `[method, url, body]`. */
	writes(): unknown[] {
		return this.calls.filter(call => call.method && call.method !== 'GET').map(call => [call.method, call.url, call.body]);
	}

	/** The reads of tasks lists: the path, the array filters decoded, and the query. */
	lists(): { readonly path: string; readonly filters: string; readonly query: ITrackerRequest['query'] }[] {
		return this.calls.filter(call => /^\/(list|team)\/[^/]+\/task/.test(call.url) && !call.method).map(call => {
			const [path, filters = ''] = call.url.split('?');
			return { path, filters: decodeURIComponent(filters), query: call.query };
		});
	}
}

const LIST = {
	id: '900', name: 'Backlog', space: { id: '50', name: 'Product' }, folder: { id: '60', name: 'Web', hidden: false },
	statuses: [
		{ status: 'complete', orderindex: 3, color: '#008844', type: 'closed' },
		{ status: 'to do', orderindex: 0, color: '#87909e', type: 'open' },
		{ status: 'in progress', orderindex: 1, color: '#5f55ee', type: 'custom' },
		{ status: 'shipped', orderindex: 2, color: '#aabbcc', type: 'done' },
	],
};
const ada = { id: 1, username: 'Ada Lovelace', email: 'ada@acme.dev', profilePicture: 'https://photos.example/ada.png' };
const bob = { id: 2, username: 'Bob', email: 'bob@acme.dev', profilePicture: null };
const at = (day: number) => String(Date.UTC(2026, 11, day));
const home = { list: { id: '900', name: 'Backlog' }, folder: { id: '60', name: 'Web', hidden: false }, space: { id: '50' }, team_id: '5' };
const bug = { name: 'bug', tag_fg: '#ffffff', tag_bg: '#FF0000' };

const TASKS = [
	{ id: 'aaa1', custom_id: 'WEB-7', name: 'Fix the login', status: { status: 'to do', color: '#87909e', type: 'open' }, date_created: at(1), date_updated: at(2), due_date: at(24), assignees: [ada], tags: [bug], parent: null, priority: { id: '3', priority: 'normal' }, points: 3, url: 'https://app.clickup.com/t/aaa1', ...home },
	{ id: 'bbb2', custom_id: null, name: 'Write the docs', status: { status: 'in progress', color: '#5f55ee', type: 'custom' }, date_created: at(3), date_updated: at(4), due_date: null, assignees: [ada, bob], tags: [], parent: 'aaa1', priority: { id: '1', priority: 'urgent' }, url: 'https://app.clickup.com/t/bbb2', ...home },
	{ id: 'ccc3', custom_id: null, name: 'Triage', status: { status: 'to do', color: '#87909e', type: 'open' }, date_created: at(2), date_updated: at(3), due_date: null, assignees: [], tags: [bug], parent: null, priority: null, url: 'https://app.clickup.com/t/ccc3', ...home },
	{ id: 'ddd4', custom_id: null, name: 'Old one', status: { status: 'complete', color: '#008844', type: 'closed' }, date_created: at(1), date_updated: at(1), due_date: null, assignees: [], tags: [], parent: null, priority: null, url: 'https://app.clickup.com/t/ddd4', ...home },
];

const ref: IVoltTicketRef = { provider: 'clickup', host: 'app.clickup.com', id: 'aaa1' };
const target: IVoltTicketRef = { ...ref, id: 'bbb2' };

const DETAIL = {
	...TASKS[0], parent: 'ppp0', creator: bob, description: 'Safari loses the cookie', markdown_description: 'Safari **loses** the cookie',
	subtasks: [
		{ id: 'sss1', custom_id: null, name: 'Reproduce', parent: 'aaa1', status: { status: 'complete', type: 'closed' } },
		{ id: 'sss2', custom_id: 'WEB-9', name: 'Fix', parent: 'aaa1', status: { status: 'in progress', type: 'custom' } },
		{ id: 'sss3', custom_id: null, name: 'Deeper', parent: 'sss1', status: { status: 'to do', type: 'open' } },
	],
};

function space(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({
		'GET /list/900': LIST,
		'GET /list/900/task': { tasks: TASKS, last_page: true },
		'GET /task/aaa1': DETAIL,
		'GET /task/ppp0': { id: 'ppp0', custom_id: 'WEB-1', name: 'Sign-in' },
		'GET /task/aaa1/comment': { comments: [{ id: 'c2', comment_text: 'Second\n', user: bob, date: at(5) }, { id: 'c1', comment_text: 'First', user: ada, date: at(4) }] },
		'PUT /task/aaa1': {},
		...extra,
	});
}

const unsupported = (promise: Promise<unknown>) => assert.rejects(promise, err => voltTicketErrorCode(err) === 'unsupported');

suite('Volt trackers: ClickUp', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const clickup = new ClickupTracker();

	test('reads the account and the workspaces', async () => {
		const session = new FakeSession({ 'GET /user': { user: ada }, 'GET /team': { teams: [{ id: '5', name: 'Acme', avatar: null }] } });
		assert.deepStrictEqual(await clickup.account(session), { id: '1', name: 'Ada Lovelace', email: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' });
		assert.deepStrictEqual(await clickup.workspaces(session), [{ id: '5', name: 'Acme', url: 'https://app.clickup.com/5' }]);
		await assert.rejects(clickup.account(new FakeSession({ 'GET /user': {} })), err => voltTicketErrorCode(err) === 'failed');
	});

	test('lists are containers, named with the path to them, a few spaces a page', async () => {
		const spaces = Array.from({ length: 11 }, (_, i) => ({ id: String(50 + i), name: `Space ${i}` }));
		const answers: Record<string, Answer> = { 'GET /team': { teams: [{ id: '5', name: 'Acme' }] }, 'GET /team/5/space': { spaces } };
		for (const { id } of spaces) {
			answers[`GET /space/${id}/folder`] = { folders: [] };
			answers[`GET /space/${id}/list`] = { lists: [] };
		}
		answers['GET /space/50/list'] = { lists: [{ id: '901', name: 'Backlog', content: 'Later' }] };
		answers['GET /space/50/folder'] = { folders: [{ id: '60', name: 'Web', hidden: false, lists: [{ id: '900', name: 'Backlog' }] }] };
		answers['GET /space/60/list'] = { lists: [{ id: '902', name: 'Ideas' }] };
		const session = new FakeSession(answers);

		const first = await clickup.containers(session, '5', undefined);
		assert.deepStrictEqual(first, {
			items: [
				{ id: '901', workspaceId: '5', name: 'Backlog', key: 'Space 0', url: 'https://app.clickup.com/5/v/li/901', description: 'Later', groupingKinds: [] },
				{ id: '900', workspaceId: '5', name: 'Backlog', key: 'Space 0 / Web', url: 'https://app.clickup.com/5/v/li/900', groupingKinds: [] },
			],
			cursor: '10',
		});
		const second = await clickup.containers(session, undefined, first.cursor);
		assert.deepStrictEqual([second.items.map(item => [item.id, item.key]), second.cursor], [[['902', 'Space 10']], undefined]);
	});

	test('reads a list\'s statuses in order, its space\'s tags, its people and the four priorities', async () => {
		const session = space({ 'GET /space/50/tag': { tags: [bug] }, 'GET /list/900/member': { members: [ada, bob] } });
		assert.deepStrictEqual(await clickup.containerMeta(session, '900'), {
			statuses: [
				{ id: 'to do', name: 'to do', category: 'open', color: '#87909e', position: 0 },
				{ id: 'in progress', name: 'in progress', category: 'started', color: '#5f55ee', position: 1 },
				{ id: 'shipped', name: 'shipped', category: 'done', color: '#aabbcc', position: 2 },
				{ id: 'complete', name: 'complete', category: 'done', color: '#008844', position: 3 },
			],
			labels: [{ id: 'bug', name: 'bug', color: '#ff0000' }],
			members: [{ id: '1', name: 'Ada Lovelace', login: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' }, { id: '2', name: 'Bob', login: 'bob@acme.dev' }],
			priorities: [{ id: '1', name: 'Urgent', rank: 0 }, { id: '2', name: 'High', rank: 1 }, { id: '3', name: 'Normal', rank: 2 }, { id: '4', name: 'Low', rank: 3 }],
		});
		await unsupported(clickup.groupings(session, '900', 'sprint'));
	});

	test('maps a task', async () => {
		const page = await clickup.issues(space(), { connectionId: 'c', containerId: '900', search: 'LOGIN' });
		assert.deepStrictEqual(page.items, [{
			key: ticketKey(ref), ref, id: 'aaa1', connectionId: 'clickup:app.clickup.com', label: 'WEB-7', title: 'Fix the login', url: 'https://app.clickup.com/t/aaa1',
			state: 'open', stateName: 'to do', status: { id: 'to do', name: 'to do', category: 'open', color: '#87909e', position: 0 },
			priority: { id: '3', name: 'Normal', rank: 2 },
			assignees: ['Ada Lovelace'], assigneeUsers: [{ id: '1', name: 'Ada Lovelace', login: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' }],
			labels: ['bug'], labelItems: [{ id: 'bug', name: 'bug', color: '#ff0000' }],
			container: { id: '900', name: 'Backlog', key: 'Product / Web' }, groupings: [],
			dueAt: Date.UTC(2026, 11, 24), createdAt: Date.UTC(2026, 11, 1), updatedAt: Date.UTC(2026, 11, 2), estimate: 3,
			raw: { teamId: '5', spaceId: '50', folderId: '60' },
		}]);
	});

	test('filters and sorts a list\'s tasks', async () => {
		const session = space();
		const ids = async (query: Partial<IVoltTrackerIssueQuery>) => (await clickup.issues(session, { connectionId: 'c', containerId: '900', ...query })).items.map(item => item.id);
		const asked = () => session.lists().pop()!;

		assert.deepStrictEqual(await ids({}), ['bbb2', 'ccc3', 'aaa1']);
		assert.deepStrictEqual(asked(), { path: '/list/900/task', filters: 'statuses[]=to do&statuses[]=in progress', query: { page: 0, archived: false, order_by: 'updated', subtasks: true, include_closed: false, date_updated_gt: undefined } });

		assert.deepStrictEqual(await ids({ states: ['done'] }), ['ddd4']);
		assert.deepStrictEqual([asked().filters, asked().query?.include_closed], ['statuses[]=shipped&statuses[]=complete', true]);
		assert.deepStrictEqual(await ids({ states: ['open', 'started', 'done'] }), ['bbb2', 'ccc3', 'aaa1', 'ddd4']);
		assert.strictEqual(asked().filters, '');

		assert.deepStrictEqual(await ids({ assignee: 'me' }), ['bbb2', 'aaa1']);
		assert.ok(asked().filters.startsWith('assignees[]=1&'));
		assert.deepStrictEqual(await ids({ assignee: { id: '2' } }), ['bbb2']);
		assert.ok(asked().filters.startsWith('assignees[]=2&'));
		assert.deepStrictEqual(await ids({ assignee: 'none' }), ['ccc3']);
		assert.deepStrictEqual(await ids({ labels: ['bug'] }), ['ccc3', 'aaa1']);
		assert.ok(asked().filters.startsWith('tags[]=bug&'));
		assert.deepStrictEqual(await ids({ updatedSince: Number(at(3)) }), ['bbb2', 'ccc3']);
		assert.strictEqual(asked().query?.date_updated_gt, Number(at(3)) - 1);
		assert.deepStrictEqual(await ids({ search: 'web-7' }), ['aaa1']);
		assert.deepStrictEqual(await ids({ sort: 'priority' }), ['bbb2', 'aaa1', 'ccc3']);
		assert.deepStrictEqual(await ids({ sort: 'created' }), ['bbb2', 'ccc3', 'aaa1']);
		assert.strictEqual(asked().query?.order_by, 'created');

		const before = session.lists().length;
		assert.deepStrictEqual(await ids({ states: ['canceled'] }), []);
		assert.deepStrictEqual(await ids({ grouping: { kind: 'sprint', id: 's' } }), []);
		assert.strictEqual(session.lists().length, before);
	});

	test('pages inside ClickUp\'s fixed pages and across them', async () => {
		const session = space({ 'GET /list/900/task': (request: ITrackerRequest) => request.query?.page === 0 ? { tasks: TASKS.slice(0, 2), last_page: false } : { tasks: TASKS.slice(2), last_page: true } });
		const ask = async (cursor?: string) => {
			const page = await clickup.issues(session, { connectionId: 'c', containerId: '900', limit: 1, cursor });
			return [page.items.map(item => item.id), page.cursor];
		};
		assert.deepStrictEqual(await ask(), [['aaa1'], '900:0:1']);
		assert.deepStrictEqual(await ask('900:0:1'), [['bbb2'], '900:1:0']);
		assert.deepStrictEqual(await ask('900:1:0'), [['ccc3'], '900:1:1']);
		assert.deepStrictEqual(await ask('900:1:1'), [[], undefined]);
		// A search reads on past pages with nothing in them, but not for ever.
		assert.deepStrictEqual((await clickup.issues(session, { connectionId: 'c', containerId: '900', search: 'triage' })).items.map(item => item.id), ['ccc3']);
		const endless = space({ 'GET /list/900/task': { tasks: TASKS, last_page: false } });
		assert.strictEqual((await clickup.issues(endless, { connectionId: 'c', containerId: '900', search: 'nowhere' })).cursor, '900:5:0');
		assert.strictEqual(endless.lists().length, 5);
	});

	test('with no list, lists what is assigned to the user in every workspace', async () => {
		const session = new FakeSession({
			'GET /team': { teams: [{ id: '5', name: 'Acme' }, { id: '6', name: 'Home' }] },
			'GET /team/5/space': { spaces: [{ id: '50', name: 'Product' }] },
			'GET /team/6/space': { spaces: [{ id: '51', name: 'House' }] },
			'GET /team/5/task': { tasks: [TASKS[0], TASKS[3]], last_page: true },
			'GET /team/6/task': { tasks: [{ ...TASKS[1], list: { id: '910', name: 'Chores' }, folder: { id: '61', name: 'hidden', hidden: true }, space: { id: '51' } }], last_page: true },
		});
		const page = await clickup.issues(session, { connectionId: 'c' });
		assert.deepStrictEqual(page.items.map(item => [item.id, item.container?.key]), [['bbb2', 'House'], ['aaa1', 'Product / Web']]);
		assert.deepStrictEqual(session.lists().map(call => [call.path, call.filters]), [['/team/5/task', 'assignees[]=1'], ['/team/6/task', 'assignees[]=1']]);
		// The parent is not on the page: its id is all that is known.
		assert.deepStrictEqual(page.items[0].parent, { label: '#aaa1', title: '', ref });

		await clickup.issues(session, { connectionId: 'c', workspaceId: '6' });
		assert.strictEqual(session.lists().pop()?.path, '/team/6/task');
	});

	test('reads a task in full', async () => {
		const session = space();
		const issue = await clickup.issue(session, ref);
		assert.strictEqual(issue.body, 'Safari **loses** the cookie');
		assert.strictEqual(issue.author, 'Bob');
		assert.strictEqual(issue.label, 'WEB-7');
		assert.deepStrictEqual(issue.comments.map(comment => [comment.author, comment.body]), [['Ada Lovelace', 'First'], ['Bob', 'Second']]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.parent, { label: 'WEB-1', title: 'Sign-in', ref: { ...ref, id: 'ppp0' } });
		assert.deepStrictEqual(issue.children, [
			{ label: '#sss1', title: 'Reproduce', ref: { ...ref, id: 'sss1' }, state: 'done' },
			{ label: 'WEB-9', title: 'Fix', ref: { ...ref, id: 'sss2' }, state: 'started' },
		]);
		assert.deepStrictEqual(issue.transitions.map(item => [item.id, item.category]), [['to do', 'open'], ['in progress', 'started'], ['shipped', 'done'], ['complete', 'done']]);
		assert.deepStrictEqual(issue.pullRequests, []);

		const long = await clickup.issue(space({ 'GET /task/aaa1': { ...TASKS[0], description: 'x'.repeat(TICKET_BODY_CHARS + 50) } }), ref);
		assert.strictEqual(long.body.length, TICKET_BODY_CHARS + 3);
		await assert.rejects(clickup.issue(space({ 'GET /task/aaa1': {} }), ref), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('changes the fields in one call, people as who joins and who leaves', async () => {
		const session = space();
		await clickup.updateIssue(session, ref, { title: 'New', description: 'Text', statusId: 'in progress', priorityId: '1', dueAt: 1_800_000_000_000, assigneeIds: ['2'] });
		await clickup.updateIssue(session, ref, { description: '', priorityId: null, dueAt: null });
		await clickup.updateIssue(session, ref, { assigneeIds: [] });
		await clickup.updateIssue(session, ref, { assigneeIds: ['1'] });
		assert.deepStrictEqual(session.writes(), [
			['PUT', '/task/aaa1', { name: 'New', markdown_content: 'Text', status: 'in progress', priority: 1, due_date: 1_800_000_000_000, assignees: { add: [2], rem: [1] } }],
			['PUT', '/task/aaa1', { markdown_content: ' ', priority: null, due_date: null }],
			['PUT', '/task/aaa1', { assignees: { add: [], rem: [1] } }],
		]);
		await assert.rejects(clickup.updateIssue(session, ref, { priorityId: '9' }), err => voltTicketErrorCode(err) === 'failed');
		await assert.rejects(clickup.updateIssue(session, ref, { assigneeIds: ['ada'] }), err => voltTicketErrorCode(err) === 'failed');
	});

	test('adds and removes tags by name, skipping what is already so', async () => {
		const session = space({ 'POST /task/aaa1/tag/needs%20design': {}, 'DELETE /task/aaa1/tag/bug': {} });
		await clickup.updateIssue(session, ref, { addLabelIds: ['needs design', 'bug'], removeLabelIds: ['absent'] });
		await clickup.updateIssue(session, ref, { removeLabelIds: ['bug'] });
		assert.deepStrictEqual(session.writes(), [['POST', '/task/aaa1/tag/needs%20design', undefined], ['DELETE', '/task/aaa1/tag/bug', undefined]]);
	});

	test('comments, creates and deletes', async () => {
		const session = space({ 'POST /task/aaa1/comment': {}, 'POST /list/900/task': { id: 'aaa1' }, 'DELETE /task/aaa1': undefined });
		await clickup.addComment(session, ref, 'On it');
		const created = await clickup.createIssue(session, '900', { title: 'New', description: 'Body', statusId: 'to do', priorityId: '2', assigneeIds: ['1', '2'], labelIds: ['bug'] });
		assert.strictEqual(created.ref.id, 'aaa1');
		await clickup.createIssue(session, '900', { title: 'Bare' });
		await clickup.deleteIssue(session, ref);
		assert.deepStrictEqual(session.writes(), [
			['POST', '/task/aaa1/comment', { comment_text: 'On it', notify_all: false }],
			['POST', '/list/900/task', { name: 'New', markdown_content: 'Body', status: 'to do', priority: 2, assignees: [1, 2], tags: ['bug'] }],
			['POST', '/list/900/task', { name: 'Bare' }],
			['DELETE', '/task/aaa1', undefined],
		]);
	});

	test('relates tasks as dependencies and links', async () => {
		const session = new FakeSession({ 'POST /task/aaa1/dependency': {}, 'POST /task/aaa1/link/bbb2': {} });
		await clickup.linkIssues(session, ref, target, 'blocks');
		await clickup.linkIssues(session, ref, target, 'blockedBy');
		await clickup.linkIssues(session, ref, target, 'relates');
		await unsupported(clickup.linkIssues(session, ref, target, 'duplicates'));
		assert.deepStrictEqual(session.writes(), [
			['POST', '/task/aaa1/dependency', { dependency_of: 'bbb2' }],
			['POST', '/task/aaa1/dependency', { depends_on: 'bbb2' }],
			['POST', '/task/aaa1/link/bbb2', undefined],
		]);
	});

	test('refuses what ClickUp lacks before sending anything', async () => {
		const session = new FakeSession({});
		await unsupported(clickup.groupings(session, '900', 'epic'));
		await unsupported(clickup.updateIssue(session, ref, { grouping: { kind: 'sprint', id: 's' } }));
		await unsupported(clickup.createIssue(session, '900', { title: 'x', grouping: { kind: 'epic', id: 'e' } }));
		await unsupported(clickup.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' }));
		assert.deepStrictEqual(session.calls, []);
	});

	test('never puts the token in a URL', async () => {
		// The real session, so the URLs are the ones that would be sent.
		const sent: { url: string; authorization: string | undefined }[] = [];
		const session = createTrackerSession({
			connectionId: 'clickup:app.clickup.com', provider: 'clickup', host: 'app.clickup.com', apiBase: 'https://api.clickup.com/api/v2', logService: new NullLogService(),
			authorize: async () => ({ 'Authorization': TOKEN }),
			fetch: async (url, init) => {
				sent.push({ url, authorization: (init.headers as Record<string, string>).Authorization });
				// One answer with every field any of the calls reads.
				const everything = { ...LIST, ...TASKS[0], user: ada, teams: [{ id: '5' }], spaces: [{ id: '50', name: 'Product' }], folders: [], lists: [], tags: [bug], members: [ada], tasks: [TASKS[0]], last_page: true, comments: [] };
				return new Response(JSON.stringify(everything), { status: 200 });
			},
		});
		await clickup.account(session);
		await clickup.workspaces(session);
		await clickup.containers(session, undefined, undefined);
		await clickup.containerMeta(session, '900');
		await clickup.issues(session, { connectionId: 'c' });
		await clickup.issues(session, { connectionId: 'c', containerId: '900', assignee: 'me', labels: ['needs design'] });
		await clickup.updateIssue(session, ref, { title: 'x', assigneeIds: ['2'], addLabelIds: ['new'] });
		await clickup.addComment(session, ref, 'Hi');
		await clickup.createIssue(session, '900', { title: 'New' });
		await clickup.linkIssues(session, ref, target, 'relates');
		await clickup.deleteIssue(session, ref);
		assert.ok(sent.length > 15);
		assert.ok(sent.some(call => new URL(call.url).searchParams.get('tags[]') === 'needs design' && new URL(call.url).searchParams.get('page') === '0'));
		for (const call of sent) {
			assert.ok(call.url.startsWith('https://api.clickup.com/api/v2/') && !call.url.includes(TOKEN), call.url);
			assert.strictEqual(call.authorization, TOKEN);
		}
	});
});
