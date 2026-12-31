/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isTicketRef, IVoltTicketRef, TICKET_BODY_CHARS, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery, VoltTrackerRelationKind } from '../../common/voltTrackers.js';
import { ShortcutTracker } from '../../node/trackers/shortcutTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession, Json } from '../../node/trackers/trackerAdapter.js';

const TOKEN = 't0ken-do-not-leak';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** A session that answers by `METHOD path` and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'shortcut:app.shortcut.com';
	readonly host = 'app.shortcut.com';
	readonly apiBase = 'https://api.app.shortcut.com/api/v3';
	readonly token = TOKEN;
	readonly account = { id: 'u-ada', name: 'Ada' };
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
		throw new Error('Shortcut has no GraphQL');
	}

	writes(): [string, string, unknown][] {
		return this.calls.filter(call => call.method && call.url !== '/stories/search').map(call => [call.method!, call.url, call.body]);
	}
}

const MEMBER = { id: 'u-ada', name: 'Ada Lovelace', mention_name: 'ada', workspace2: { name: 'Acme Inc', url_slug: 'acme' } };
const MEMBERS = [
	{ id: 'u-ada', disabled: false, profile: { name: 'Ada Lovelace', mention_name: 'ada', display_icon: { url: 'https://cdn.example/ada.png' } } },
	{ id: 'u-bob', disabled: false, profile: { name: 'Bob', mention_name: 'bob', display_icon: null } },
	{ id: 'u-gone', disabled: true, profile: { name: 'Gone', mention_name: 'gone' } },
];
const TEAM = { id: 'g-web', name: 'Web', mention_name: 'web', description: 'The site', archived: false, app_url: 'https://app.shortcut.com/acme/team/g-web', member_ids: ['u-ada', 'u-gone'], workflow_ids: [500] };
const TEAMS = [TEAM, { id: 'g-api', name: 'API', mention_name: 'api', archived: false, member_ids: [], workflow_ids: [] }, { id: 'g-old', name: 'Old', archived: true }];
const WORKFLOWS = [
	{
		id: 500, name: 'Dev', default_state_id: 12, states: [
			{ id: 14, name: 'Shipped', type: 'done', position: 4 },
			{ id: 11, name: 'Backlog', type: 'backlog', position: 1 },
			{ id: 13, name: 'In Dev', type: 'started', position: 3, color: '#00aaff' },
			{ id: 12, name: 'Ready', type: 'unstarted', position: 2 },
		],
	},
	{ id: 600, name: 'Design', default_state_id: 21, states: [{ id: 21, name: 'Ideas', type: 'unstarted', position: 1 }] },
];
const LABELS = [{ id: 1, name: 'bug', color: '#ff0000', archived: false }, { id: 2, name: 'ux', color: null, archived: false }, { id: 3, name: 'old', archived: true }];
const EPICS = [
	{ id: 70, name: 'Checkout', state: 'in progress', started: true, completed: false, archived: false, position: 2, group_ids: ['g-web'], app_url: 'https://app.shortcut.com/acme/epic/70', deadline: '2026-12-31T00:00:00Z', stats: { num_stories_total: 4, num_stories_done: 1 } },
	{ id: 71, name: 'Anyone', state: 'to do', started: false, completed: false, archived: false, position: 1, group_ids: [] },
	{ id: 72, name: 'Other team', state: 'to do', started: false, completed: false, archived: false, position: 3, group_ids: ['g-api'] },
	{ id: 73, name: 'Finished', state: 'done', started: true, completed: true, archived: false, position: 4, group_ids: ['g-web'] },
];
const ITERATIONS = [
	{ id: 80, name: 'Week 1', status: 'done', start_date: '2026-11-01', end_date: '2026-11-07', group_ids: ['g-web'] },
	{ id: 82, name: 'Week 3', status: 'unstarted', start_date: '2026-11-15', end_date: '2026-11-21', group_ids: ['g-web'] },
	{ id: 81, name: 'Week 2', status: 'started', start_date: '2026-11-08', end_date: '2026-11-14', group_ids: ['g-web'] },
	{ id: 83, name: 'Theirs', status: 'started', start_date: '2026-11-08', end_date: '2026-11-14', group_ids: ['g-api'] },
];

const story = (id: number, extra: Json = {}): Json => ({
	id, name: `Story ${id}`, app_url: `https://app.shortcut.com/acme/story/${id}`, workflow_state_id: 12, workflow_id: 500, group_id: 'g-web', archived: false, story_type: 'feature',
	owner_ids: [], labels: [], epic_id: null, iteration_id: null, deadline: null, estimate: null, comment_ids: [], position: id, created_at: `2026-12-0${id}T00:00:00Z`, updated_at: `2026-12-1${id}T00:00:00Z`, ...extra,
});
const STORIES = [
	story(1, { name: 'Fix the login', description: 'Safari loses the cookie', owner_ids: ['u-ada'], labels: [LABELS[0]], epic_id: 70, iteration_id: 81, deadline: '2026-12-24T10:00:00Z', estimate: 3, comment_ids: [1, 2] }),
	story(2, { workflow_state_id: 13, owner_ids: ['u-bob'], labels: [LABELS[0], LABELS[1]] }),
	story(3, { workflow_state_id: 14 }),
	story(4, { workflow_state_id: 11 }),
];
const DETAIL = {
	...STORIES[0], comment_ids: undefined, requested_by_id: 'u-bob',
	comments: [
		{ id: 2, author_id: 'u-bob', text: 'Second', created_at: '2026-12-03T00:00:00Z', deleted: false },
		{ id: 1, author_id: 'u-ada', text: 'First', created_at: '2026-12-02T00:00:00Z', deleted: false },
		{ id: 3, author_id: 'u-ada', text: null, created_at: '2026-12-04T00:00:00Z', deleted: true },
	],
	pull_requests: [
		{ id: 9, number: 45, title: 'Fix login', url: 'https://github.com/acme/app/pull/45', merged: true, closed: true, draft: false },
		{ id: 10, number: 46, title: 'More', url: 'https://github.com/acme/app/pull/46', merged: false, closed: false, draft: true },
	],
	external_links: ['https://github.com/acme/app/pull/45/', 'https://gitlab.com/acme/app/-/merge_requests/12', 'https://example.com/spec'],
};

/** Applies the filters of POST /stories/search that the adapter leaves to Shortcut. */
function search(request: ITrackerRequest): Json[] {
	const body = request.body as Json;
	const types: Record<string, string> = { 11: 'backlog', 12: 'unstarted', 13: 'started', 14: 'done' };
	return STORIES.filter(item => (body.workflow_state_types as string[]).includes(types[String(item.workflow_state_id)])
		&& (typeof body.owner_id !== 'string' || (item.owner_ids as string[]).includes(body.owner_id))
		&& (!Object.hasOwn(body, 'epic_id') || item.epic_id === body.epic_id)
		&& (!Object.hasOwn(body, 'iteration_id') || item.iteration_id === body.iteration_id));
}

const ref: IVoltTicketRef = { provider: 'shortcut', host: 'app.shortcut.com', scope: 'acme', id: '1' };
const target: IVoltTicketRef = { ...ref, id: '2' };

function workspace(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({
		'GET /member': MEMBER, 'GET /members': MEMBERS, 'GET /groups': TEAMS, 'GET /groups/g-web': TEAM, 'GET /groups/g-api': TEAMS[1], 'GET /workflows': WORKFLOWS,
		'GET /labels': LABELS, 'GET /epics': EPICS, 'GET /iterations': ITERATIONS, 'POST /stories/search': search,
		'GET /stories/1': DETAIL, 'PUT /stories/1': {}, 'DELETE /stories/1': undefined, 'POST /stories/1/comments': {}, 'POST /stories': { id: 1, app_url: STORIES[0].app_url }, 'POST /story-links': {},
		...extra,
	});
}

const unsupported = (promise: Promise<unknown>) => assert.rejects(promise, err => voltTicketErrorCode(err) === 'unsupported');

suite('Volt trackers: Shortcut', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const shortcut = new ShortcutTracker();

	test('reads the account and the token\'s one workspace', async () => {
		const session = workspace();
		assert.deepStrictEqual(await shortcut.account(session), { id: 'u-ada', name: 'Ada Lovelace', login: 'ada' });
		assert.deepStrictEqual(await shortcut.workspaces(session), [{ id: 'acme', name: 'Acme Inc', url: 'https://app.shortcut.com/acme' }]);
		await assert.rejects(shortcut.account(new FakeSession({ 'GET /member': {} })), err => voltTicketErrorCode(err) === 'auth');
	});

	test('lists the teams in use', async () => {
		const page = await shortcut.containers(workspace(), undefined, undefined);
		assert.deepStrictEqual([page.items.map(item => item.name), page.total, page.cursor], [['API', 'Web'], 2, undefined]);
		assert.deepStrictEqual(page.items[1], {
			id: 'g-web', workspaceId: 'acme', name: 'Web', key: 'web', url: 'https://app.shortcut.com/acme/team/g-web', description: 'The site', groupingKinds: ['epic', 'iteration'], raw: { workflowIds: ['500'] },
		});
	});

	test('lists a team\'s epics and iterations, with those open to every team', async () => {
		const session = workspace();
		const epics = await shortcut.groupings(session, 'g-web', 'epic');
		assert.deepStrictEqual(epics.map(item => [item.id, item.phase]), [['71', 'upcoming'], ['70', 'current']]);
		assert.deepStrictEqual(epics[1], { kind: 'epic', id: '70', name: 'Checkout', state: 'in progress', phase: 'current', endsAt: Date.parse('2026-12-31T00:00:00Z'), progress: 0.25, url: 'https://app.shortcut.com/acme/epic/70' });
		assert.deepStrictEqual((await shortcut.groupings(session, 'g-web', 'iteration')).map(item => [item.id, item.phase]), [['81', 'current'], ['82', 'upcoming'], ['80', 'past']]);
		await unsupported(shortcut.groupings(session, 'g-web', 'milestone'));
	});

	test('a team\'s statuses are its workflows\' states in order', async () => {
		const session = workspace();
		const meta = await shortcut.containerMeta(session, 'g-web');
		assert.deepStrictEqual(meta.statuses, [
			{ id: '11', name: 'Backlog', category: 'open', position: 0 },
			{ id: '12', name: 'Ready', category: 'open', position: 1 },
			{ id: '13', name: 'In Dev', category: 'started', color: '#00aaff', position: 2 },
			{ id: '14', name: 'Shipped', category: 'done', position: 3 },
		]);
		assert.deepStrictEqual(meta.labels, [{ id: '1', name: 'bug', color: '#ff0000' }, { id: '2', name: 'ux' }]);
		assert.deepStrictEqual(meta.members, [{ id: 'u-ada', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://cdn.example/ada.png' }]);
		assert.deepStrictEqual(meta.priorities, []);
		// A team that names no workflow and no members may use them all.
		const open = await shortcut.containerMeta(session, 'g-api');
		assert.deepStrictEqual([open.statuses.length, open.members.map(item => item.id)], [5, ['u-ada', 'u-bob']]);
	});

	test('maps a story as a row', async () => {
		const session = workspace();
		const { items } = await shortcut.issues(session, { connectionId: session.connectionId, containerId: 'g-web', search: 'login' });
		assert.deepStrictEqual(items, [{
			key: ticketKey(ref), ref, id: '1', connectionId: session.connectionId, label: 'sc-1', title: 'Fix the login', url: 'https://app.shortcut.com/acme/story/1',
			state: 'open', stateName: 'Ready', status: { id: '12', name: 'Ready', category: 'open', position: 1 },
			assignees: ['Ada Lovelace'], assigneeUsers: [{ id: 'u-ada', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://cdn.example/ada.png' }],
			labels: ['bug'], labelItems: [{ id: '1', name: 'bug', color: '#ff0000' }], container: { id: 'g-web', name: 'Web', key: 'web' },
			groupings: [{ kind: 'epic', id: '70', name: 'Checkout' }, { kind: 'iteration', id: '81', name: 'Week 2' }],
			type: 'feature', dueAt: Date.parse('2026-12-24T10:00:00Z'), createdAt: Date.parse('2026-12-01T00:00:00Z'), updatedAt: Date.parse('2026-12-11T00:00:00Z'), estimate: 3, commentCount: 2, raw: { workflowId: '500' },
		}]);
	});

	test('filters, sorts and pages the stories', async () => {
		const session = workspace();
		const ask = async (query: Partial<IVoltTrackerIssueQuery>) => {
			const page = await shortcut.issues(session, { connectionId: session.connectionId, containerId: 'g-web', ...query });
			const body = session.calls.filter(call => call.url === '/stories/search').pop()!.body as Json;
			return { ids: page.items.map(item => item.id), page, body };
		};
		const all = await ask({});
		assert.deepStrictEqual([all.ids, all.body], [['4', '2', '1'], { archived: false, workflow_state_types: ['backlog', 'unstarted', 'started'], group_id: 'g-web' }]);
		assert.deepStrictEqual((await ask({ states: ['done'] })).ids, ['3']);
		assert.deepStrictEqual((await ask({ states: ['started'] })).ids, ['2']);
		const before = session.calls.length;
		assert.deepStrictEqual((await shortcut.issues(session, { connectionId: session.connectionId, containerId: 'g-web', states: ['canceled'] })).items, []);
		assert.strictEqual(session.calls.length, before);

		const mine = await ask({ assignee: 'me' });
		assert.deepStrictEqual([mine.ids, mine.body.owner_id], [['1'], 'u-ada']);
		assert.deepStrictEqual((await ask({ assignee: { id: 'u-bob' } })).ids, ['2']);
		const nobody = await ask({ assignee: 'none' });
		assert.deepStrictEqual([nobody.ids, nobody.body.owner_id], [['4'], null]);

		const epic = await ask({ grouping: { kind: 'epic', id: '70' } });
		assert.deepStrictEqual([epic.ids, epic.body.epic_id], [['1'], 70]);
		const loose = await ask({ grouping: { kind: 'iteration', id: null } });
		assert.deepStrictEqual([loose.ids, loose.body.iteration_id], [['4', '2'], null]);

		const labelled = await ask({ labels: ['BUG', 'ux'] });
		assert.deepStrictEqual([labelled.ids, labelled.body.label_name], [['2'], 'BUG']);
		const since = await ask({ updatedSince: Date.parse('2026-12-12T00:00:00Z') });
		assert.deepStrictEqual([since.ids, since.body.updated_at_start], [['4', '2'], '2026-12-12T00:00:00.000Z']);
		const found = await ask({ search: 'cookie' });
		assert.deepStrictEqual([found.ids, found.body.includes_description], [['1'], true]);
		assert.deepStrictEqual((await ask({ search: 'sc-2' })).ids, ['2']);
		assert.deepStrictEqual((await ask({ sort: 'created' })).ids, ['4', '2', '1']);
		// The board's own order: columns left to right.
		assert.deepStrictEqual((await ask({ sort: 'priority' })).ids, ['4', '1', '2']);

		const first = await ask({ limit: 2 });
		assert.deepStrictEqual([first.ids, first.page.cursor, first.page.total], [['4', '2'], '2', 3]);
		const second = await ask({ limit: 2, cursor: first.page.cursor });
		assert.deepStrictEqual([second.ids, second.page.cursor], [['1'], undefined]);
	});

	test('with no team, lists the user\'s own stories', async () => {
		const session = workspace();
		const page = await shortcut.issues(session, { connectionId: session.connectionId });
		assert.deepStrictEqual(page.items.map(item => item.id), ['1']);
		assert.deepStrictEqual(session.calls.find(call => call.method === 'POST')?.body, { archived: false, workflow_state_types: ['backlog', 'unstarted', 'started'], owner_id: 'u-ada' });
	});

	test('reads a story in full', async () => {
		const detail = await shortcut.issue(workspace(), ref);
		assert.deepStrictEqual([detail.label, detail.state, detail.author, detail.body], ['sc-1', 'open', 'Bob', 'Safari loses the cookie']);
		assert.deepStrictEqual(detail.comments.map(comment => [comment.author, comment.body]), [['Ada Lovelace', 'First'], ['Bob', 'Second']]);
		assert.strictEqual(detail.commentCount, 2);
		assert.deepStrictEqual(detail.pullRequests, [
			{ url: 'https://github.com/acme/app/pull/45', title: 'Fix login', label: '#45', state: 'merged' },
			{ url: 'https://github.com/acme/app/pull/46', title: 'More', label: '#46', state: 'draft' },
			{ url: 'https://gitlab.com/acme/app/-/merge_requests/12', label: '!12' },
		]);
		assert.deepStrictEqual(detail.transitions.map(status => status.id), ['11', '12', '13', '14']);
		assert.deepStrictEqual([detail.children, detail.parent], [[], undefined]);
	});

	test('caps a long body, and always names the workspace', async () => {
		const detail = await shortcut.issue(workspace({ 'GET /stories/1': { ...DETAIL, app_url: undefined, group_id: null, workflow_state_id: 21, description: 'x'.repeat(TICKET_BODY_CHARS + 50) } }), ref);
		assert.strictEqual(detail.body.length, TICKET_BODY_CHARS + 3);
		assert.ok(isTicketRef(detail.ref) && detail.ref.scope === 'acme');
		assert.strictEqual(detail.url, 'https://app.shortcut.com/acme/story/1');
		assert.deepStrictEqual(detail.transitions.map(status => status.id), ['21']);
	});

	test('changes each field a story has', async () => {
		const sent = async (change: Parameters<ShortcutTracker['updateIssue']>[2]) => {
			const session = workspace();
			await shortcut.updateIssue(session, ref, change);
			return session.writes();
		};
		const put = (body: unknown) => [['PUT', '/stories/1', body]];
		assert.deepStrictEqual(await sent({ title: 'New' }), put({ name: 'New' }));
		assert.deepStrictEqual(await sent({ description: '' }), put({ description: '' }));
		assert.deepStrictEqual(await sent({ statusId: '13' }), put({ workflow_state_id: 13 }));
		assert.deepStrictEqual(await sent({ assigneeIds: ['u-ada', 'u-bob'] }), put({ owner_ids: ['u-ada', 'u-bob'] }));
		assert.deepStrictEqual(await sent({ assigneeIds: [] }), put({ owner_ids: [] }));
		assert.deepStrictEqual(await sent({ dueAt: Date.parse('2026-12-25T00:00:00Z') }), put({ deadline: '2026-12-25T00:00:00.000Z' }));
		assert.deepStrictEqual(await sent({ dueAt: null }), put({ deadline: null }));
		assert.deepStrictEqual(await sent({ grouping: { kind: 'epic', id: '71' } }), put({ epic_id: 71 }));
		assert.deepStrictEqual(await sent({ grouping: { kind: 'iteration', id: null } }), put({ iteration_id: null }));
		assert.deepStrictEqual(await sent({ addLabelIds: ['2', '1'] }), put({ labels: [{ name: 'bug' }, { name: 'ux' }] }));
		assert.deepStrictEqual(await sent({ removeLabelIds: ['1'] }), put({ labels: [] }));
		// What is already so is not written.
		assert.deepStrictEqual(await sent({ addLabelIds: ['1'], removeLabelIds: ['2'] }), []);
		assert.deepStrictEqual(await sent({}), []);
		await assert.rejects(sent({ addLabelIds: ['99'] }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('comments, deletes and relates', async () => {
		const session = workspace();
		await shortcut.addComment(session, ref, 'On it');
		await shortcut.deleteIssue(session, ref);
		for (const kind of ['blocks', 'blockedBy', 'relates', 'duplicates'] as VoltTrackerRelationKind[]) {
			await shortcut.linkIssues(session, ref, target, kind);
		}
		assert.deepStrictEqual(session.writes(), [
			['POST', '/stories/1/comments', { text: 'On it' }],
			['DELETE', '/stories/1', undefined],
			['POST', '/story-links', { subject_id: 1, object_id: 2, verb: 'blocks' }],
			['POST', '/story-links', { subject_id: 2, object_id: 1, verb: 'blocks' }],
			['POST', '/story-links', { subject_id: 1, object_id: 2, verb: 'relates to' }],
			['POST', '/story-links', { subject_id: 1, object_id: 2, verb: 'duplicates' }],
		]);
	});

	test('links a pull request once', async () => {
		let links = ['https://example.com/spec'];
		const session = workspace({
			'GET /stories/1': () => ({ ...DETAIL, external_links: links }),
			'PUT /stories/1': (request: ITrackerRequest) => { links = (request.body as { external_links: string[] }).external_links; },
		});
		const url = 'https://github.com/acme/app/pull/50';
		await shortcut.linkPullRequest(session, ref, { url, title: 'Fix' });
		await shortcut.linkPullRequest(session, ref, { url: `${url}/` });
		// The GitHub integration already recorded this one.
		await shortcut.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/45' });
		assert.deepStrictEqual(session.writes(), [['PUT', '/stories/1', { external_links: ['https://example.com/spec', url] }]]);
	});

	test('creates a story, where the team\'s workflow starts unless told', async () => {
		const session = workspace();
		const created = await shortcut.createIssue(session, 'g-web', { title: 'New', description: 'Body', assigneeIds: ['u-ada'], labelIds: ['2'], grouping: { kind: 'epic', id: '70' } });
		assert.deepStrictEqual(created.ref, ref);
		assert.deepStrictEqual(session.writes(), [['POST', '/stories', { name: 'New', group_id: 'g-web', workflow_state_id: 12, description: 'Body', owner_ids: ['u-ada'], labels: [{ name: 'ux' }], epic_id: 70 }]]);
		const named = workspace();
		await shortcut.createIssue(named, 'g-web', { title: 'New', statusId: '13' });
		assert.deepStrictEqual(named.writes(), [['POST', '/stories', { name: 'New', group_id: 'g-web', workflow_state_id: 13 }]]);
	});

	test('refuses what stories do not have, before writing anything', async () => {
		const session = workspace();
		await unsupported(shortcut.updateIssue(session, ref, { title: 'x', priorityId: 'high' }));
		await unsupported(shortcut.updateIssue(session, ref, { title: 'x', grouping: { kind: 'sprint', id: '1' } }));
		await unsupported(shortcut.createIssue(session, 'g-web', { title: 'x', priorityId: 'high' }));
		await unsupported(shortcut.createIssue(session, 'g-web', { title: 'x', grouping: { kind: 'milestone', id: '1' } }));
		await assert.rejects(shortcut.issue(session, { ...ref, id: '../member' }), err => voltTicketErrorCode(err) === 'failed');
		assert.deepStrictEqual(session.writes(), []);
	});

	test('never puts the token in a request', async () => {
		const session = workspace();
		await shortcut.account(session);
		await shortcut.workspaces(session);
		await shortcut.containers(session, undefined, undefined);
		await shortcut.groupings(session, 'g-web', 'epic');
		await shortcut.containerMeta(session, 'g-web');
		await shortcut.issues(session, { connectionId: session.connectionId, containerId: 'g-web' });
		await shortcut.updateIssue(session, ref, { title: 'x', addLabelIds: ['2'] });
		await shortcut.addComment(session, ref, 'Hi');
		await shortcut.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/9' });
		await shortcut.createIssue(session, 'g-web', { title: 'x' });
		await shortcut.linkIssues(session, ref, target, 'blocks');
		await shortcut.deleteIssue(session, ref);
		for (const call of session.calls) {
			assert.ok(call.url.startsWith('/') && !call.url.includes('?'), call.url);
			assert.ok(!JSON.stringify(call).includes(TOKEN), call.url);
			assert.strictEqual(call.headers, undefined);
		}
	});
});
