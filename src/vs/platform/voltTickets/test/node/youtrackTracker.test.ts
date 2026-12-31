/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isTicketRef, IVoltTicketRef, TICKET_BODY_CHARS, ticketKey, ticketUrl, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery, VoltTrackerRelationKind } from '../../common/voltTrackers.js';
import { YoutrackTracker } from '../../node/trackers/youtrackTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession, Json } from '../../node/trackers/trackerAdapter.js';

const TOKEN = 'perm-do-not-leak';
const HOST = 'acme.youtrack.cloud';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** A session that answers by `METHOD path` and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = `youtrack:${HOST}`;
	readonly host = HOST;
	readonly apiBase = `https://${HOST}/api`;
	readonly token = TOKEN;
	readonly calls: ITrackerRequest[] = [];

	constructor(private readonly answers: Record<string, Answer>) { }

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		this.calls.push(request);
		const key = `${request.method ?? 'GET'} ${request.url}`;
		if (!Object.hasOwn(this.answers, key)) {
			throw new VoltTicketError('notFound', `No canned answer for ${key}`);
		}
		const answer = this.answers[key];
		return { status: 200, headers: {}, data: (typeof answer === 'function' ? answer(request) : answer) as T };
	}

	async graphql<T = unknown>(): Promise<T> {
		throw new Error('YouTrack has no GraphQL');
	}

	writes(): [string, string, unknown][] {
		return this.calls.filter(call => call.method).map(call => [call.method!, call.url, call.body]);
	}
}

const ME = { id: '1-1', login: 'ada', fullName: 'Ada Lovelace', email: 'ada@acme.test', avatarUrl: '/hub/api/rest/avatar/1', guest: false };
const BOB = { id: '1-2', login: 'bob', fullName: 'Bob', avatarUrl: 'https://cdn.example/bob.png' };
const STATES = [
	{ id: 's-3', name: 'Fixed', ordinal: 3, isResolved: true, archived: false },
	{ id: 's-1', name: 'Submitted', ordinal: 0, isResolved: false, archived: false },
	{ id: 's-2', name: 'In Progress', ordinal: 1, isResolved: false, archived: false, color: { background: '#00aaff' } },
	{ id: 's-9', name: 'Ancient', ordinal: 2, isResolved: false, archived: true },
];
const PRIORITIES = [{ id: 'p-2', name: 'Normal', ordinal: 3 }, { id: 'p-1', name: 'Critical', ordinal: 1 }];
const FIELDS = [
	{ id: 'f-1', $type: 'EnumProjectCustomField', field: { name: 'Priority', fieldType: { id: 'enum[1]' } }, bundle: { values: PRIORITIES } },
	{ id: 'f-2', $type: 'StateProjectCustomField', field: { name: 'State', fieldType: { id: 'state[1]' } }, bundle: { values: STATES } },
	{ id: 'f-3', $type: 'UserProjectCustomField', field: { name: 'Assignee', fieldType: { id: 'user[1]' } }, bundle: { aggregatedUsers: [ME, BOB, { id: '1-3', login: 'gone', banned: true }] } },
];
const TAGS = [{ id: 't-1', name: 'bug', color: { background: '#ff0000' } }, { id: 't-2', name: 'ux', color: { background: '#fff' } }];
const PROJECT = { id: '0-1', shortName: 'WEB', name: 'Website' };

const issue = (number: number, stateId: string, extra: Json = {}): Json => ({
	id: `2-${number}`, idReadable: `WEB-${number}`, summary: `Issue ${number}`, created: 1000 + number, updated: Date.parse(`2026-12-1${number}T12:00:00Z`), resolved: stateId === 's-3' ? 5000 : null, commentsCount: 0, project: PROJECT, tags: [], parent: { issues: [] },
	customFields: [
		{ name: 'State', $type: 'StateIssueCustomField', value: STATES.find(item => item.id === stateId) },
		{ name: 'Priority', $type: 'SingleEnumIssueCustomField', value: PRIORITIES[1] },
		{ name: 'Assignee', $type: 'SingleUserIssueCustomField', value: number === 1 ? ME : null },
		{ name: 'Type', $type: 'SingleEnumIssueCustomField', value: { id: 'y-1', name: 'Bug' } },
	],
	...extra,
});
const DETAIL = issue(1, 's-2', {
	summary: 'Fix the login', description: 'Safari loses the cookie', commentsCount: 2, tags: [TAGS[0]], reporter: BOB,
	parent: { issues: [{ idReadable: 'WEB-9', summary: 'Sign in' }] },
	subtasks: { issues: [issue(5, 's-3'), issue(6, 's-1')] },
	comments: [
		{ id: 'c-2', text: 'Second', created: 200, deleted: false, author: BOB },
		{ id: 'c-1', text: 'First', created: 100, deleted: false, author: ME },
		{ id: 'c-3', text: 'Taken back', created: 300, deleted: true, author: ME },
	],
});

const ref: IVoltTicketRef = { provider: 'youtrack', host: HOST, id: 'WEB-1' };
const target: IVoltTicketRef = { ...ref, id: 'API-7' };

function site(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({
		'GET /users/me': ME, 'GET /users/1-2': { login: 'bob' }, 'GET /tags': TAGS,
		'GET /admin/projects': [{ ...PROJECT, description: 'The site', archived: false, iconUrl: '/icons/web.png' }, { id: '0-2', shortName: 'OLD', name: 'Old', archived: true }],
		'GET /admin/projects/0-1': PROJECT, 'GET /admin/projects/0-1/customFields': FIELDS, 'GET /admin/projects/WEB/customFields': FIELDS,
		'GET /issues': [issue(3, 's-2'), issue(2, 's-1'), DETAIL], 'GET /issues/WEB-1': DETAIL,
		'POST /issues': { idReadable: 'WEB-1' }, 'POST /issues/WEB-1': { id: '2-1' }, 'DELETE /issues/WEB-1': undefined,
		'POST /issues/WEB-1/comments': {}, 'POST /issues/WEB-1/tags': {}, 'DELETE /issues/WEB-1/tags/t-1': undefined, 'POST /commands': {},
		...extra,
	});
}

/** A project whose status is a state machine called "Stage". */
function machine(): FakeSession {
	const fields = [{ id: 'f-2', $type: 'StateMachineProjectCustomField', field: { name: 'Stage', fieldType: { id: 'state[1]' } }, bundle: { values: STATES } }];
	return site({
		'GET /admin/projects/0-1/customFields': fields, 'GET /admin/projects/WEB/customFields': fields,
		'GET /issues/WEB-1': { ...DETAIL, customFields: [{ name: 'Stage', $type: 'StateMachineIssueCustomField', value: STATES[1], possibleEvents: [{ id: 'start', presentation: 'In Progress' }, { id: 'drop', presentation: 'Reject' }] }] },
	});
}

const unsupported = (promise: Promise<unknown>, message?: RegExp) => assert.rejects(promise, (err: Error) => voltTicketErrorCode(err) === 'unsupported' && (!message || message.test(err.message)));

suite('Volt trackers: YouTrack', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const youtrack = new YoutrackTracker();

	test('reads the account, and takes a guest for a bad token', async () => {
		assert.deepStrictEqual(await youtrack.account(site()), { id: '1-1', name: 'Ada Lovelace', login: 'ada', avatarUrl: `https://${HOST}/hub/api/rest/avatar/1`, email: 'ada@acme.test' });
		await assert.rejects(youtrack.account(site({ 'GET /users/me': { id: '1-0', login: 'guest', guest: true } })), err => voltTicketErrorCode(err) === 'auth');
	});

	test('a site has no workspaces to choose from', async () => {
		assert.deepStrictEqual(await youtrack.workspaces(site()), []);
	});

	test('lists the projects in use, page by page', async () => {
		assert.deepStrictEqual(await youtrack.containers(site(), undefined, undefined), { items: [{ id: '0-1', name: 'Website', key: 'WEB', description: 'The site', avatarUrl: `https://${HOST}/icons/web.png`, groupingKinds: [] }] });
		const many = site({ 'GET /admin/projects': (request: ITrackerRequest) => Array.from({ length: 60 }, (_, i) => ({ id: `0-${i}`, shortName: `P${i}`, name: `Project ${i}` })).slice(Number(request.query!.$skip), Number(request.query!.$skip) + Number(request.query!.$top)) });
		const first = await youtrack.containers(many, undefined, undefined);
		const second = await youtrack.containers(many, undefined, first.cursor);
		assert.deepStrictEqual([first.items.length, first.cursor, second.items.length, second.items[0].id, second.cursor], [50, '50', 10, '0-50', undefined]);
	});

	test('reads statuses, priorities, people and tags from the project\'s fields', async () => {
		assert.deepStrictEqual(await youtrack.containerMeta(site(), '0-1'), {
			statuses: [
				{ id: 's-1', name: 'Submitted', category: 'open', position: 0 },
				{ id: 's-2', name: 'In Progress', category: 'started', color: '#00aaff', position: 1 },
				{ id: 's-3', name: 'Fixed', category: 'done', position: 2 },
			],
			labels: [{ id: 't-1', name: 'bug', color: '#ff0000' }, { id: 't-2', name: 'ux' }],
			members: [{ id: '1-1', name: 'Ada Lovelace', login: 'ada', avatarUrl: `https://${HOST}/hub/api/rest/avatar/1` }, { id: '1-2', name: 'Bob', login: 'bob', avatarUrl: 'https://cdn.example/bob.png' }],
			priorities: [{ id: 'p-1', name: 'Critical', rank: 0 }, { id: 'p-2', name: 'Normal', rank: 1 }],
		});
		const bare = await youtrack.containerMeta(site({ 'GET /admin/projects/0-1/customFields': [] }), '0-1');
		assert.deepStrictEqual([bare.statuses, bare.priorities, bare.members], [[], [], []]);
	});

	test('maps an issue as a row', async () => {
		const session = site({ 'GET /issues': [DETAIL] });
		const { items } = await youtrack.issues(session, { connectionId: session.connectionId, containerId: '0-1' });
		assert.deepStrictEqual(items, [{
			key: ticketKey(ref), ref, id: 'WEB-1', connectionId: session.connectionId, label: 'WEB-1', title: 'Fix the login', url: ticketUrl(ref),
			state: 'started', stateName: 'In Progress', status: { id: 's-2', name: 'In Progress', category: 'started', color: '#00aaff', position: 1 }, priority: { id: 'p-1', name: 'Critical', rank: 1 },
			assignees: ['Ada Lovelace'], assigneeUsers: [{ id: '1-1', name: 'Ada Lovelace', login: 'ada', avatarUrl: `https://${HOST}/hub/api/rest/avatar/1` }],
			labels: ['bug'], labelItems: [{ id: 't-1', name: 'bug', color: '#ff0000' }], container: { id: '0-1', name: 'Website', key: 'WEB' }, groupings: [],
			parent: { label: 'WEB-9', title: 'Sign in', ref: { ...ref, id: 'WEB-9' } }, type: 'Bug', createdAt: 1001, updatedAt: Date.parse('2026-12-11T12:00:00Z'), commentCount: 2, raw: { id: '2-1' },
		}]);
		assert.ok(isTicketRef(items[0].ref));
	});

	test('asks for issues in YouTrack\'s query language', async () => {
		const session = site();
		const ask = async (query: Partial<IVoltTrackerIssueQuery>) => {
			const page = await youtrack.issues(session, { connectionId: session.connectionId, containerId: '0-1', ...query });
			return { ids: page.items.map(item => item.id), page, sent: session.calls.filter(call => call.url === '/issues').pop()!.query! };
		};
		const all = await ask({});
		assert.deepStrictEqual([all.ids, all.sent.query, all.sent.$top, all.sent.$skip], [['WEB-3', 'WEB-2', 'WEB-1'], 'project: {WEB} #Unresolved sort by: updated desc', 51, 0]);
		assert.ok(String(all.sent.fields).includes('idReadable'));
		const started = await ask({ states: ['started'] });
		assert.deepStrictEqual([started.ids, started.sent.query], [['WEB-3', 'WEB-1'], 'project: {WEB} State: {In Progress} sort by: updated desc']);
		assert.strictEqual((await ask({ states: ['open', 'done'] })).sent.query, 'project: {WEB} State: {Submitted}, {Fixed} sort by: updated desc');
		assert.strictEqual((await ask({ states: ['done'] })).sent.query, 'project: {WEB} #Resolved sort by: updated desc');
		assert.strictEqual((await ask({ states: ['open', 'started', 'done'] })).sent.query, 'project: {WEB} sort by: updated desc');
		assert.strictEqual((await ask({ assignee: 'me' })).sent.query, 'project: {WEB} for: me #Unresolved sort by: updated desc');
		assert.strictEqual((await ask({ assignee: 'none' })).sent.query, 'project: {WEB} has: -Assignee #Unresolved sort by: updated desc');
		assert.strictEqual((await ask({ assignee: { id: '1-2' } })).sent.query, 'project: {WEB} Assignee: bob #Unresolved sort by: updated desc');
		const labelled = await ask({ labels: ['BUG'] });
		assert.deepStrictEqual([labelled.ids, labelled.sent.query], [['WEB-1'], 'project: {WEB} #Unresolved tag: {BUG} sort by: updated desc']);
		assert.strictEqual((await ask({ labels: ['bug', 'ux'] })).sent.query, 'project: {WEB} #Unresolved tag: {bug} and tag: {ux} sort by: updated desc');
		const since = await ask({ updatedSince: Date.parse('2026-12-12T00:00:00Z') });
		assert.deepStrictEqual([since.ids, since.sent.query], [['WEB-3', 'WEB-2'], 'project: {WEB} #Unresolved updated: 2026-12-11 .. * sort by: updated desc']);
		assert.strictEqual((await ask({ search: 'login -#Resolved State: {x}' })).sent.query, 'project: {WEB} #Unresolved login Resolved State x sort by: updated desc');
		assert.strictEqual((await ask({ search: 'WEB-1' })).sent.query, 'project: {WEB} #Unresolved issue id: WEB-1 sort by: updated desc');
		assert.strictEqual((await ask({ sort: 'created' })).sent.query, 'project: {WEB} #Unresolved sort by: created desc');
		assert.strictEqual((await ask({ sort: 'priority' })).sent.query, 'project: {WEB} #Unresolved sort by: Priority asc, updated desc');
		const page = await ask({ limit: 2, cursor: '4' });
		assert.deepStrictEqual([page.ids, page.page.cursor, page.sent.$top, page.sent.$skip], [['WEB-3', 'WEB-2'], '6', 3, 4]);
		await unsupported(ask({ labels: ['a}b'] }));
	});

	test('answers nothing without asking for what YouTrack never has', async () => {
		const session = site();
		assert.deepStrictEqual((await youtrack.issues(session, { connectionId: session.connectionId, states: ['canceled'] })).items, []);
		assert.deepStrictEqual((await youtrack.issues(session, { connectionId: session.connectionId, grouping: { kind: 'sprint', id: '1' } })).items, []);
		assert.strictEqual(session.calls.length, 0);
	});

	test('with no project, lists the user\'s own issues', async () => {
		const session = site();
		await youtrack.issues(session, { connectionId: session.connectionId });
		assert.deepStrictEqual(session.calls.map(call => [call.url, call.query?.query]), [['/issues', 'for: me #Unresolved sort by: updated desc']]);
	});

	test('reads an issue in full', async () => {
		const detail = await youtrack.issue(site(), ref);
		assert.deepStrictEqual([detail.label, detail.state, detail.author, detail.body, detail.commentCount], ['WEB-1', 'started', 'Bob', 'Safari loses the cookie', 2]);
		assert.deepStrictEqual(detail.comments, [{ author: 'Ada Lovelace', at: 100, body: 'First' }, { author: 'Bob', at: 200, body: 'Second' }]);
		assert.deepStrictEqual(detail.parent, { label: 'WEB-9', title: 'Sign in', ref: { ...ref, id: 'WEB-9' } });
		assert.deepStrictEqual(detail.children, [
			{ label: 'WEB-5', title: 'Issue 5', ref: { ...ref, id: 'WEB-5' }, state: 'done' },
			{ label: 'WEB-6', title: 'Issue 6', ref: { ...ref, id: 'WEB-6' }, state: 'open' },
		]);
		assert.deepStrictEqual(detail.transitions.map(item => item.id), ['s-1', 's-2', 's-3']);
		assert.deepStrictEqual(detail.pullRequests, []);
	});

	test('caps a long body, and reads an issue whose project settings are closed to the user', async () => {
		const session = site({ 'GET /issues/WEB-1': { ...DETAIL, description: 'x'.repeat(TICKET_BODY_CHARS + 50) }, 'GET /admin/projects/0-1/customFields': () => { throw new VoltTicketError('auth', 'Forbidden'); } });
		const detail = await youtrack.issue(session, ref);
		assert.deepStrictEqual([detail.body.length, detail.transitions], [TICKET_BODY_CHARS + 3, []]);
	});

	test('names decide what is under way, and resolved decides what is done', async () => {
		const stateOf = async (name: string | undefined, resolved: number | null) => (await youtrack.issue(site({
			'GET /issues/WEB-1': { ...DETAIL, resolved, customFields: name ? [{ name: 'State', $type: 'StateIssueCustomField', value: { id: 's', name, isResolved: false } }] : [] },
		}), ref)).state;
		assert.deepStrictEqual(await Promise.all([stateOf('In Review', null), stateOf('Open', null), stateOf('Not started', null), stateOf('In Progress', 5), stateOf(undefined, 5), stateOf(undefined, null)]), ['started', 'open', 'open', 'done', 'done', 'open']);
	});

	test('changes each field an issue has', async () => {
		const sent = async (change: Parameters<YoutrackTracker['updateIssue']>[2], session = site()) => {
			await youtrack.updateIssue(session, ref, change);
			return session.writes();
		};
		const post = (body: unknown) => [['POST', '/issues/WEB-1', body]];
		const field = (name: string, $type: string, value: unknown) => post({ customFields: [{ name, $type, value }] });
		assert.deepStrictEqual(await sent({ title: 'New' }), post({ summary: 'New' }));
		assert.deepStrictEqual(await sent({ description: '' }), post({ description: '' }));
		assert.deepStrictEqual(await sent({ statusId: 's-3' }), field('State', 'StateIssueCustomField', { name: 'Fixed' }));
		assert.deepStrictEqual(await sent({ priorityId: 'p-2' }), field('Priority', 'SingleEnumIssueCustomField', { name: 'Normal' }));
		assert.deepStrictEqual(await sent({ priorityId: null }), field('Priority', 'SingleEnumIssueCustomField', null));
		assert.deepStrictEqual(await sent({ assigneeIds: ['1-2'] }), field('Assignee', 'SingleUserIssueCustomField', { login: 'bob' }));
		assert.deepStrictEqual(await sent({ assigneeIds: [] }), field('Assignee', 'SingleUserIssueCustomField', null));
		// Tags already there, or already gone, are left alone.
		assert.deepStrictEqual(await sent({ addLabelIds: ['t-1', 't-2'] }), [['POST', '/issues/WEB-1/tags', { id: 't-2' }]]);
		assert.deepStrictEqual(await sent({ removeLabelIds: ['t-1', 't-2'] }), [['DELETE', '/issues/WEB-1/tags/t-1', undefined]]);
		assert.deepStrictEqual(await sent({}), []);
		await assert.rejects(sent({ statusId: 'nope' }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('moves a state machine by its events', async () => {
		const event = (id: string) => [['POST', '/issues/WEB-1', { customFields: [{ name: 'Stage', $type: 'StateMachineIssueCustomField', event: { id, $type: 'Event' } }] }]];
		const session = machine();
		assert.deepStrictEqual((await youtrack.issue(session, ref)).transitions, [{ id: 'event:start', name: 'In Progress', category: 'started' }, { id: 'event:drop', name: 'Reject', category: 'open' }]);
		await youtrack.updateIssue(session, ref, { statusId: 'event:drop' });
		assert.deepStrictEqual(session.writes(), event('drop'));
		// A board column names a state: the event of that name leads there.
		const board = machine();
		await youtrack.updateIssue(board, ref, { statusId: 's-2' });
		assert.deepStrictEqual(board.writes(), event('start'));
		const blocked = machine();
		await unsupported(youtrack.updateIssue(blocked, ref, { statusId: 's-3' }), /In Progress, Reject/);
		// It is there already.
		await youtrack.updateIssue(blocked, ref, { statusId: 's-1' });
		assert.deepStrictEqual(blocked.writes(), []);
	});

	test('comments, deletes and relates', async () => {
		const session = site();
		await youtrack.addComment(session, ref, 'On it');
		await youtrack.deleteIssue(session, ref);
		for (const kind of ['blocks', 'blockedBy', 'relates', 'duplicates'] as VoltTrackerRelationKind[]) {
			await youtrack.linkIssues(session, ref, target, kind);
		}
		const command = (query: string) => ['POST', '/commands', { query, issues: [{ idReadable: 'WEB-1' }] }];
		assert.deepStrictEqual(session.writes(), [
			['POST', '/issues/WEB-1/comments', { text: 'On it' }],
			['DELETE', '/issues/WEB-1', undefined],
			command('is required for API-7'), command('depends on API-7'), command('relates to API-7'), command('duplicates API-7'),
		]);
	});

	test('creates an issue with its fields and tags', async () => {
		const session = site();
		const created = await youtrack.createIssue(session, '0-1', { title: 'New', description: 'Body', statusId: 's-2', priorityId: 'p-1', assigneeIds: ['1-1'], labelIds: ['t-2'] });
		assert.deepStrictEqual(created.ref, ref);
		assert.deepStrictEqual(session.writes(), [
			['POST', '/issues', {
				project: { id: '0-1' }, summary: 'New', description: 'Body', customFields: [
					{ name: 'State', $type: 'StateIssueCustomField', value: { name: 'In Progress' } },
					{ name: 'Priority', $type: 'SingleEnumIssueCustomField', value: { name: 'Critical' } },
					{ name: 'Assignee', $type: 'SingleUserIssueCustomField', value: { login: 'ada' } },
				],
			}],
			['POST', '/issues/WEB-1/tags', { id: 't-2' }],
		]);
		const plain = site();
		await youtrack.createIssue(plain, '0-1', { title: 'New' });
		assert.deepStrictEqual(plain.writes(), [['POST', '/issues', { project: { id: '0-1' }, summary: 'New' }]]);
	});

	test('says an issue was created when the rest of it fails', async () => {
		const staged = machine();
		await youtrack.createIssue(staged, '0-1', { title: 'New', statusId: 's-2' });
		assert.deepStrictEqual(staged.writes().map(([, url]) => url), ['/issues', '/issues/WEB-1']);
		await unsupported(youtrack.createIssue(machine(), '0-1', { title: 'New', statusId: 's-3' }), /^\[unsupported\] WEB-1 was created, but not everything could be set on it\. This project's workflow/);
	});

	test('refuses what issues do not have, before writing anything', async () => {
		const session = site({ 'GET /admin/projects/WEB/customFields': [], 'GET /admin/projects/0-1/customFields': [] });
		await unsupported(youtrack.groupings(session, '0-1', 'epic'));
		await unsupported(youtrack.updateIssue(session, ref, { title: 'x', dueAt: 1 }));
		await unsupported(youtrack.updateIssue(session, ref, { title: 'x', grouping: { kind: 'sprint', id: '1' } }));
		await unsupported(youtrack.updateIssue(session, ref, { title: 'x', statusId: 's-1' }), /no State field/);
		await unsupported(youtrack.updateIssue(session, ref, { title: 'x', priorityId: 'p-1' }), /no Priority field/);
		await unsupported(youtrack.updateIssue(session, ref, { title: 'x', assigneeIds: ['1-1'] }), /no Assignee field/);
		await unsupported(youtrack.createIssue(session, '0-1', { title: 'x', grouping: { kind: 'milestone', id: '1' } }));
		await unsupported(youtrack.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' }), /[Cc]omment/);
		await assert.rejects(youtrack.linkIssues(session, ref, { ...ref, id: 'WEB-1 delete' }, 'relates'), err => voltTicketErrorCode(err) === 'failed');
		assert.deepStrictEqual(session.writes(), []);
		const single = site();
		await unsupported(youtrack.updateIssue(single, ref, { title: 'x', assigneeIds: ['1-1', '1-2'] }), /one assignee/);
		assert.deepStrictEqual(single.writes(), []);
	});

	test('never puts the token in a request, and always names the fields it reads', async () => {
		const session = site();
		await youtrack.account(session);
		await youtrack.containers(session, undefined, undefined);
		await youtrack.containerMeta(session, '0-1');
		await youtrack.issues(session, { connectionId: session.connectionId, containerId: '0-1', states: ['open'] });
		await youtrack.updateIssue(session, ref, { title: 'x', statusId: 's-3', addLabelIds: ['t-2'], removeLabelIds: ['t-1'] });
		await youtrack.addComment(session, ref, 'Hi');
		await youtrack.createIssue(session, '0-1', { title: 'x' });
		await youtrack.linkIssues(session, ref, target, 'blocks');
		await youtrack.deleteIssue(session, ref);
		for (const call of session.calls) {
			assert.ok(call.url.startsWith('/') && !call.url.includes('?'), call.url);
			assert.ok(!JSON.stringify(call).includes(TOKEN), call.url);
			assert.strictEqual(call.headers, undefined);
			assert.ok(call.method === 'DELETE' || call.query?.fields, call.url);
		}
	});
});
