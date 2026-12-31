/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IVoltTicketRef, TICKET_BODY_CHARS, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery } from '../../common/voltTrackers.js';
import { asanaSectionCategory, AsanaTracker } from '../../node/trackers/asanaTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';
import { createTrackerSession } from '../../node/trackers/trackerSession.js';

const TOKEN = 't0ken-do-not-leak';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** A session that answers by `METHOD path` and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'asana:app.asana.com';
	readonly host = 'app.asana.com';
	readonly apiBase = 'https://app.asana.com/api/1.0';
	readonly account = { id: '1', name: 'Ada' };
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
		throw new Error('Asana has no GraphQL');
	}

	/** The writes, as `[method, url, body]`. */
	writes(): unknown[] {
		return this.calls.filter(call => call.method && call.method !== 'GET').map(call => [call.method, call.url, call.body]);
	}

	last(url: string): ITrackerRequest | undefined {
		return this.calls.filter(call => call.url === url).pop();
	}
}

const answer = (data: unknown, offset?: string) => ({ data, next_page: offset ? { offset, path: '/x', uri: 'https://app.asana.com/x' } : null });

const SECTIONS = [{ gid: '10', name: 'To do' }, { gid: '20', name: 'Doing' }, { gid: '30', name: 'Done' }];
const ada = { gid: '1', name: 'Ada Lovelace', email: 'ada@acme.dev', photo: { image_60x60: 'https://photos.example/ada.png' } };
const bob = { gid: '2', name: 'Bob', email: 'bob@acme.dev', photo: null };
const inSection = (index: number) => [{ project: { gid: '900', name: 'Web' }, section: SECTIONS[index] }];

const TASKS = [
	{ gid: '101', name: 'Fix the login', completed: false, created_at: '2026-12-01T00:00:00.000Z', modified_at: '2026-12-02T00:00:00.000Z', due_on: '2026-12-24', due_at: null, permalink_url: 'https://app.asana.com/1/5/project/900/task/101', resource_subtype: 'default_task', assignee: ada, tags: [{ gid: '71', name: 'Bug', color: 'dark-red' }], parent: null, memberships: [{ project: { gid: '901', name: 'Other' }, section: { gid: '99', name: 'Done' } }, ...inSection(0)] },
	{ gid: '102', name: 'Write the docs', completed: false, created_at: '2026-12-03T00:00:00.000Z', modified_at: '2026-12-04T00:00:00.000Z', due_on: null, due_at: null, permalink_url: 'https://app.asana.com/1/5/project/900/task/102', resource_subtype: 'milestone', assignee: bob, tags: [], parent: { gid: '101', name: 'Fix the login' }, memberships: inSection(1) },
	{ gid: '103', name: 'Triage', completed: false, created_at: '2026-12-02T00:00:00.000Z', modified_at: '2026-12-03T00:00:00.000Z', due_on: null, assignee: null, tags: [{ gid: '71', name: 'Bug', color: 'dark-red' }], memberships: inSection(0) },
];
const COMPLETED_TASK = { gid: '104', name: 'Old one', completed: true, created_at: '2026-11-01T00:00:00.000Z', modified_at: '2026-11-02T00:00:00.000Z', assignee: null, tags: [], memberships: inSection(1) };

const ref: IVoltTicketRef = { provider: 'asana', host: 'app.asana.com', id: '101' };
const target: IVoltTicketRef = { ...ref, id: '102' };

function project(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({
		'GET /projects/900/sections': answer(SECTIONS),
		'GET /projects/901/sections': answer([{ gid: '99', name: 'Done' }]),
		'GET /tasks': (request: ITrackerRequest) => answer(request.query?.completed_since === 'now' ? TASKS : [...TASKS, COMPLETED_TASK]),
		'GET /tasks/101': { data: { ...TASKS[0], memberships: inSection(0), parent: { gid: '100', name: 'Epic work' }, notes: 'Safari loses the cookie', created_by: { gid: '2', name: 'Bob' } } },
		'GET /tasks/101/subtasks': answer([{ gid: '111', name: 'Reproduce', completed: true }, { gid: '112', name: 'Fix', completed: false }]),
		'GET /tasks/101/stories': answer([
			{ gid: 's3', created_at: '2026-12-02T12:00:00.000Z', created_by: { name: 'Bob' }, resource_subtype: 'comment_added', text: 'Second' },
			{ gid: 's2', created_at: '2026-12-02T11:00:00.000Z', created_by: { name: 'Ada Lovelace' }, resource_subtype: 'section_changed', text: 'moved this task from "Doing" to "To do"' },
			{ gid: 's1', created_at: '2026-12-02T10:00:00.000Z', created_by: { name: 'Ada Lovelace' }, resource_subtype: 'comment_added', text: 'First' },
		]),
		'GET /sections/10': { data: { gid: '10', name: 'To do', project: { gid: '900' } } },
		'GET /sections/30': { data: { gid: '30', name: 'Done', project: { gid: '900' } } },
		'PUT /tasks/101': { data: {} },
		'POST /sections/10/addTask': { data: {} },
		'POST /sections/30/addTask': { data: {} },
		...extra,
	});
}

const unsupported = (promise: Promise<unknown>) => assert.rejects(promise, err => voltTicketErrorCode(err) === 'unsupported');

suite('Volt trackers: Asana', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const asana = new AsanaTracker();

	test('reads the account and the workspaces', async () => {
		const session = new FakeSession({ 'GET /users/me': { data: ada }, 'GET /workspaces': answer([{ gid: '5', name: 'Acme' }]) });
		assert.deepStrictEqual(await asana.account(session), { id: '1', name: 'Ada Lovelace', email: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' });
		assert.deepStrictEqual(await asana.workspaces(session), [{ id: '5', name: 'Acme' }]);
		await assert.rejects(asana.account(new FakeSession({ 'GET /users/me': { data: {} } })), err => voltTicketErrorCode(err) === 'failed');
	});

	test('pages a workspace\'s projects, and goes on to the next workspace when none is named', async () => {
		const session = new FakeSession({
			'GET /workspaces': answer([{ gid: '5', name: 'Acme' }, { gid: '6', name: 'Home' }]),
			'GET /projects': (request: ITrackerRequest) => request.query?.workspace === '6' ? answer([{ gid: '950', name: 'Garden', workspace: { gid: '6' } }])
				: request.query?.offset ? answer([{ gid: '901', name: 'Other', workspace: { gid: '5' } }])
					: answer([{ gid: '900', name: 'Web', notes: 'The site', permalink_url: 'https://app.asana.com/0/900', workspace: { gid: '5' } }], 'tok:2'),
		});
		const first = await asana.containers(session, '5', undefined);
		assert.deepStrictEqual(first, { items: [{ id: '900', workspaceId: '5', name: 'Web', url: 'https://app.asana.com/0/900', description: 'The site', groupingKinds: ['list'] }], cursor: '5:tok:2' });
		const second = await asana.containers(session, '5', first.cursor);
		assert.strictEqual(session.last('/projects')?.query?.offset, 'tok:2');
		assert.deepStrictEqual([second.items.map(item => item.id), second.cursor], [['901'], undefined]);

		const rest = await asana.containers(session, undefined, '5:tok:2');
		assert.strictEqual(rest.cursor, '6:');
		assert.deepStrictEqual((await asana.containers(session, undefined, rest.cursor)).items.map(item => item.id), ['950']);
	});

	test('sections are groupings and statuses, in order', async () => {
		assert.deepStrictEqual(['Done', 'In progress', 'Backlog', 'Not started', 'Not done'].map(asanaSectionCategory), ['done', 'started', 'open', 'open', 'open']);
		const session = project({
			'GET /projects/900': { data: { gid: '900', workspace: { gid: '5' }, members: [ada, bob] } },
			'GET /workspaces/5/tags': answer([{ gid: '71', name: 'Bug', color: 'dark-red' }, { gid: '72', name: 'Later', color: null }]),
		});
		assert.deepStrictEqual((await asana.groupings(session, '900', 'list')).map(item => [item.kind, item.id, item.name, item.state]), [['list', '10', 'To do', 'open'], ['list', '20', 'Doing', 'started'], ['list', '30', 'Done', 'done']]);
		await unsupported(asana.groupings(session, '900', 'sprint'));
		assert.deepStrictEqual(await asana.containerMeta(session, '900'), {
			statuses: [
				{ id: '10', name: 'To do', category: 'open', position: 0 },
				{ id: '20', name: 'Doing', category: 'started', position: 1 },
				{ id: '30', name: 'Done', category: 'done', position: 2 },
			],
			labels: [{ id: '71', name: 'Bug', color: '#f87168' }, { id: '72', name: 'Later' }],
			members: [{ id: '1', name: 'Ada Lovelace', login: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' }, { id: '2', name: 'Bob', login: 'bob@acme.dev' }],
			priorities: [],
		});
		const shared = project({
			'GET /projects/900': { data: { gid: '900', workspace: { gid: '5' }, members: [] } },
			'GET /workspaces/5/tags': answer([]),
			'GET /users': answer([bob]),
		});
		assert.deepStrictEqual((await asana.containerMeta(shared, '900')).members.map(item => item.id), ['2']);
		assert.strictEqual(shared.last('/users')?.query?.workspace, '5');
	});

	test('maps a task: its section in the project asked about is its status', async () => {
		const page = await asana.issues(project(), { connectionId: 'c', containerId: '900', search: 'LOGIN' });
		assert.deepStrictEqual(page.items, [{
			key: ticketKey(ref), ref, id: '101', connectionId: 'asana:app.asana.com', label: 'Task', title: 'Fix the login', url: 'https://app.asana.com/1/5/project/900/task/101',
			state: 'open', stateName: 'To do', status: { id: '10', name: 'To do', category: 'open', position: 0 },
			assignees: ['Ada Lovelace'], assigneeUsers: [{ id: '1', name: 'Ada Lovelace', login: 'ada@acme.dev', avatarUrl: 'https://photos.example/ada.png' }],
			labels: ['Bug'], labelItems: [{ id: '71', name: 'Bug', color: '#f87168' }],
			container: { id: '900', name: 'Web' }, groupings: [{ kind: 'list', id: '10', name: 'To do' }],
			dueAt: Date.parse('2026-12-24'), createdAt: Date.parse('2026-12-01T00:00:00.000Z'), updatedAt: Date.parse('2026-12-02T00:00:00.000Z'),
			raw: { completed: false, projects: ['901', '900'] },
		}]);
	});

	test('filters and sorts a project\'s tasks', async () => {
		const session = project({ 'GET /sections/10/tasks': answer([TASKS[0], TASKS[2]]) });
		const ids = async (query: Partial<IVoltTrackerIssueQuery>) => (await asana.issues(session, { connectionId: 'c', containerId: '900', ...query })).items.map(item => item.id);

		assert.deepStrictEqual(await ids({}), ['102', '103', '101']);
		assert.deepStrictEqual([session.last('/tasks')?.query?.project, session.last('/tasks')?.query?.completed_since, session.last('/tasks')?.query?.limit], ['900', 'now', 50]);
		assert.deepStrictEqual(await ids({ grouping: { kind: 'list', id: '10' } }), ['103', '101']);
		assert.deepStrictEqual(await ids({ grouping: { kind: 'list', id: null } }), []);
		assert.deepStrictEqual(await ids({ grouping: { kind: 'epic', id: 'e' } }), []);
		assert.deepStrictEqual(await ids({ assignee: 'me' }), ['101']);
		assert.deepStrictEqual(await ids({ assignee: 'none' }), ['103']);
		assert.deepStrictEqual(await ids({ assignee: { id: '2' } }), ['102']);
		assert.deepStrictEqual(await ids({ labels: ['bug'] }), ['103', '101']);
		assert.deepStrictEqual(await ids({ updatedSince: Date.parse('2026-12-03T00:00:00.000Z') }), ['102', '103']);
		assert.strictEqual(session.last('/tasks')?.query?.modified_since, '2026-12-03T00:00:00.000Z');
		assert.deepStrictEqual(await ids({ states: ['started'] }), ['102']);
		assert.deepStrictEqual(await ids({ sort: 'created' }), ['102', '103', '101']);
		assert.deepStrictEqual(await ids({ sort: 'priority' }), ['101', '103', '102']);

		// Completed is done wherever the task stands.
		const done = await asana.issues(session, { connectionId: 'c', containerId: '900', states: ['done'], limit: 500 });
		assert.deepStrictEqual(done.items.map(item => [item.id, item.state, item.stateName, item.status.id]), [['104', 'done', 'Completed', '20']]);
		assert.deepStrictEqual([session.last('/tasks')?.query?.completed_since, session.last('/tasks')?.query?.limit], [undefined, 100]);
	});

	test('pages with Asana\'s token, reading on only while nothing matched', async () => {
		const session = project({
			'GET /tasks': (request: ITrackerRequest) => request.query?.offset === 'b' ? answer([TASKS[1]], 'c') : request.query?.offset === 'c' ? answer([TASKS[2]]) : answer([TASKS[0]], 'b'),
		});
		const first = await asana.issues(session, { connectionId: 'c', containerId: '900', limit: 1 });
		assert.deepStrictEqual([first.items.map(item => item.id), first.cursor], [['101'], '900:b']);
		const second = await asana.issues(session, { connectionId: 'c', containerId: '900', limit: 1, cursor: first.cursor });
		assert.deepStrictEqual([second.items.map(item => item.id), second.cursor], [['102'], '900:c']);
		const found = await asana.issues(session, { connectionId: 'c', containerId: '900', search: 'triage' });
		assert.deepStrictEqual([found.items.map(item => item.id), found.cursor], [['103'], undefined]);

		const endless = project({ 'GET /tasks': answer([], 'more') });
		assert.strictEqual((await asana.issues(endless, { connectionId: 'c', containerId: '900' })).cursor, '900:more');
		assert.strictEqual(endless.calls.filter(call => call.url === '/tasks').length, 5);
	});

	test('with no project, lists what is assigned to the user in every workspace', async () => {
		const session = new FakeSession({
			'GET /workspaces': answer([{ gid: '5', name: 'Acme' }, { gid: '6', name: 'Home' }]),
			'GET /tasks': (request: ITrackerRequest) => answer(request.query?.workspace === '5' ? [TASKS[1]] : [{ ...TASKS[2], memberships: [] }]),
		});
		const page = await asana.issues(session, { connectionId: 'c' });
		assert.deepStrictEqual(page.items.map(item => [item.id, item.stateName, item.container?.name]), [['102', 'Doing', 'Web'], ['103', 'Incomplete', undefined]]);
		assert.deepStrictEqual(session.calls.filter(call => call.url === '/tasks').map(call => [call.query?.assignee, call.query?.workspace]), [['me', '5'], ['me', '6']]);

		await asana.issues(session, { connectionId: 'c', workspaceId: '6', assignee: { id: '2' } });
		assert.deepStrictEqual([session.last('/tasks')?.query?.assignee, session.last('/tasks')?.query?.workspace], ['2', '6']);
		await unsupported(asana.issues(session, { connectionId: 'c', assignee: 'none' }));
	});

	test('reads a task in full', async () => {
		const session = project();
		const issue = await asana.issue(session, ref);
		assert.strictEqual(issue.body, 'Safari loses the cookie');
		assert.strictEqual(issue.author, 'Bob');
		assert.deepStrictEqual(issue.comments.map(comment => [comment.author, comment.body]), [['Ada Lovelace', 'First'], ['Bob', 'Second']]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.activity, [{ at: Date.parse('2026-12-02T11:00:00.000Z'), text: 'moved this task from "Doing" to "To do"', actor: 'Ada Lovelace' }]);
		assert.deepStrictEqual(issue.parent, { label: 'Task', title: 'Epic work', ref: { ...ref, id: '100' } });
		assert.deepStrictEqual(issue.children, [
			{ label: 'Task', title: 'Reproduce', ref: { ...ref, id: '111' }, state: 'done' },
			{ label: 'Task', title: 'Fix', ref: { ...ref, id: '112' }, state: 'open' },
		]);
		assert.deepStrictEqual(issue.transitions.map(item => item.id), ['10', '20', '30']);
		assert.deepStrictEqual(issue.pullRequests, []);

		const long = await asana.issue(project({ 'GET /tasks/101': { data: { ...TASKS[0], notes: 'x'.repeat(TICKET_BODY_CHARS + 50) } } }), ref);
		assert.strictEqual(long.body.length, TICKET_BODY_CHARS + 3);
		await assert.rejects(asana.issue(project({ 'GET /tasks/101': { data: {} } }), ref), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('a task with no section, or no done section, can still be completed', async () => {
		const loose = project({ 'GET /tasks/101': { data: { ...TASKS[0], memberships: [] } } });
		assert.deepStrictEqual((await asana.issue(loose, ref)).transitions.map(item => item.id), ['incomplete', 'completed']);
		await asana.updateIssue(loose, ref, { statusId: 'completed' });
		await asana.updateIssue(loose, ref, { statusId: 'incomplete' });
		assert.deepStrictEqual(loose.writes(), [['PUT', '/tasks/101', { data: { completed: true } }], ['PUT', '/tasks/101', { data: { completed: false } }]]);

		const noDone = project({ 'GET /projects/900/sections': answer(SECTIONS.slice(0, 2)) });
		assert.deepStrictEqual((await asana.issue(noDone, ref)).transitions.map(item => item.id), ['10', '20', 'completed']);
	});

	test('changes the fields in one call', async () => {
		const session = project();
		await asana.updateIssue(session, ref, { title: 'New', description: 'Text', assigneeIds: ['2'], dueAt: Date.parse('2026-12-25T00:00:00.000Z') });
		await asana.updateIssue(session, ref, { assigneeIds: [], dueAt: null });
		assert.deepStrictEqual(session.writes(), [
			['PUT', '/tasks/101', { data: { name: 'New', notes: 'Text', assignee: '2', due_on: '2026-12-25' } }],
			['PUT', '/tasks/101', { data: { assignee: null, due_on: null } }],
		]);
	});

	test('moving to a done section completes the task, moving to another reopens it', async () => {
		const session = project();
		await asana.updateIssue(session, ref, { statusId: '30' });
		await asana.updateIssue(session, ref, { grouping: { kind: 'list', id: '10' } });
		assert.deepStrictEqual(session.writes(), [
			['POST', '/sections/30/addTask', { data: { task: '101' } }],
			['PUT', '/tasks/101', { data: { completed: true } }],
			['POST', '/sections/10/addTask', { data: { task: '101' } }],
			['PUT', '/tasks/101', { data: { completed: false } }],
		]);
	});

	test('adds and removes tags, skipping what is already so', async () => {
		const session = project({ 'POST /tasks/101/addTag': { data: {} }, 'POST /tasks/101/removeTag': { data: {} } });
		await asana.updateIssue(session, ref, { addLabelIds: ['71', '72'], removeLabelIds: ['73'] });
		await asana.updateIssue(session, ref, { removeLabelIds: ['71'] });
		assert.deepStrictEqual(session.writes(), [['POST', '/tasks/101/addTag', { data: { tag: '72' } }], ['POST', '/tasks/101/removeTag', { data: { tag: '71' } }]]);
	});

	test('comments, creates and deletes', async () => {
		const session = project({ 'POST /tasks/101/stories': { data: {} }, 'POST /tasks': { data: { gid: '101' } }, 'DELETE /tasks/101': { data: {} } });
		await asana.addComment(session, ref, 'On it');
		const created = await asana.createIssue(session, '900', { title: 'New', description: 'Body', assigneeIds: ['1'], labelIds: ['71'] });
		assert.strictEqual(created.ref.id, '101');
		await asana.createIssue(session, '900', { title: 'New', statusId: '10' });
		await asana.createIssue(session, '900', { title: 'New', grouping: { kind: 'list', id: '30' } });
		await asana.deleteIssue(session, ref);
		assert.deepStrictEqual(session.writes(), [
			['POST', '/tasks/101/stories', { data: { text: 'On it' } }],
			['POST', '/tasks', { data: { name: 'New', notes: 'Body', assignee: '1', tags: ['71'], projects: ['900'] } }],
			['POST', '/tasks', { data: { name: 'New', memberships: [{ project: '900', section: '10' }] } }],
			['POST', '/tasks', { data: { name: 'New', memberships: [{ project: '900', section: '30' }], completed: true } }],
			['DELETE', '/tasks/101', undefined],
		]);
	});

	test('relates tasks as dependencies', async () => {
		const session = new FakeSession({ 'POST /tasks/101/addDependents': { data: {} }, 'POST /tasks/101/addDependencies': { data: {} } });
		await asana.linkIssues(session, ref, target, 'blocks');
		await asana.linkIssues(session, ref, target, 'blockedBy');
		await unsupported(asana.linkIssues(session, ref, target, 'relates'));
		await unsupported(asana.linkIssues(session, ref, target, 'duplicates'));
		assert.deepStrictEqual(session.writes(), [
			['POST', '/tasks/101/addDependents', { data: { dependents: ['102'] } }],
			['POST', '/tasks/101/addDependencies', { data: { dependencies: ['102'] } }],
		]);
	});

	test('refuses what Asana lacks before sending anything', async () => {
		const session = new FakeSession({});
		await unsupported(asana.updateIssue(session, ref, { priorityId: '1' }));
		await unsupported(asana.updateIssue(session, ref, { grouping: { kind: 'epic', id: 'e' } }));
		await unsupported(asana.updateIssue(session, ref, { grouping: { kind: 'list', id: null } }));
		await unsupported(asana.updateIssue(session, ref, { assigneeIds: ['1', '2'] }));
		await unsupported(asana.createIssue(session, '900', { title: 'x', priorityId: '1' }));
		await unsupported(asana.createIssue(session, '900', { title: 'x', grouping: { kind: 'sprint', id: 's' } }));
		await unsupported(asana.createIssue(session, '900', { title: 'x', assigneeIds: ['1', '2'] }));
		await unsupported(asana.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' }));
		assert.deepStrictEqual(session.calls, []);
	});

	test('never puts the token in a URL', async () => {
		// The real session, so the URLs are the ones that would be sent.
		const sent: { url: string; authorization: string | undefined }[] = [];
		const session = createTrackerSession({
			connectionId: 'asana:app.asana.com', provider: 'asana', host: 'app.asana.com', apiBase: 'https://app.asana.com/api/1.0', logService: new NullLogService(),
			authorize: async () => ({ 'Authorization': `Bearer ${TOKEN}` }),
			fetch: async (url, init) => {
				sent.push({ url, authorization: (init.headers as Record<string, string>).Authorization });
				const path = new URL(url).pathname.replace('/api/1.0', '');
				const one = { gid: '101', name: 'Done', workspace: { gid: '5' }, memberships: inSection(0) };
				return new Response(JSON.stringify(/^\/(users\/me|(tasks|projects|sections)\/\d+)$/.test(path) || init.method !== 'GET' ? { data: one } : answer([one])), { status: 200 });
			},
		});
		await asana.account(session);
		await asana.workspaces(session);
		await asana.containers(session, undefined, undefined);
		await asana.groupings(session, '900', 'list');
		await asana.containerMeta(session, '900');
		await asana.issues(session, { connectionId: 'c' });
		await asana.issues(session, { connectionId: 'c', containerId: '900', assignee: 'me' });
		await asana.updateIssue(session, ref, { title: 'x', statusId: '10', addLabelIds: ['72'] });
		await asana.addComment(session, ref, 'Hi');
		await asana.createIssue(session, '900', { title: 'New' });
		await asana.linkIssues(session, ref, target, 'blocks');
		await asana.deleteIssue(session, ref);
		assert.ok(sent.length > 15);
		for (const call of sent) {
			assert.ok(call.url.startsWith('https://app.asana.com/api/1.0/') && !call.url.includes(TOKEN), call.url);
			assert.strictEqual(call.authorization, `Bearer ${TOKEN}`);
		}
	});
});
