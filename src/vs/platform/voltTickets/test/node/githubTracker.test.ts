/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IVoltTicketRef, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { GithubTracker } from '../../node/trackers/githubTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';

interface ICall {
	readonly method: string;
	readonly path: string;
	readonly query: Record<string, unknown>;
	readonly body: unknown;
}

type Answer = unknown | ((call: ICall) => unknown);

/** A session answering canned JSON by `METHOD path`. `{ data, headers }` sets headers; an Error is thrown. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'github:github.com';
	readonly host = 'github.com';
	readonly apiBase = 'https://api.github.com';
	readonly account = { id: 'octo', name: 'Octo', login: 'octo' };
	readonly calls: ICall[] = [];
	readonly graphqlCalls: { query: string; variables: unknown; url: string | undefined }[] = [];
	graphqlAnswer: unknown = new VoltTicketError('auth', 'no token');

	constructor(private readonly routes: Record<string, Answer>) { }

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		const call: ICall = { method: request.method ?? 'GET', path: request.url, query: { ...request.query }, body: request.body };
		this.calls.push(call);
		const route = this.routes[`${call.method} ${call.path}`];
		if (route === undefined) {
			throw new VoltTicketError('notFound', `${call.method} ${call.path}`);
		}
		const answer = typeof route === 'function' ? route(call) : route;
		if (answer instanceof Error) {
			throw answer;
		}
		const wrapped = answer as { data?: unknown; headers?: Record<string, string> };
		if (wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped) && 'headers' in wrapped) {
			return { status: 200, data: wrapped.data as T, headers: wrapped.headers ?? {} };
		}
		return { status: 200, data: answer as T, headers: {} };
	}

	async graphql<T = unknown>(query: string, variables?: Readonly<Record<string, unknown>>, url?: string): Promise<T> {
		this.graphqlCalls.push({ query, variables, url });
		if (this.graphqlAnswer instanceof Error) {
			throw this.graphqlAnswer;
		}
		return this.graphqlAnswer as T;
	}

	sent(method: string, path?: string): ICall[] {
		return this.calls.filter(call => call.method === method && (path === undefined || call.path === path));
	}
}

const ref: IVoltTicketRef = { provider: 'github', host: 'github.com', scope: 'acme/app', id: '12' };
const ISSUE = '/repos/acme/app/issues/12';

const fullIssue = {
	id: 9001, node_id: 'I_abc', number: 12, title: 'Pin the header', html_url: 'https://github.com/acme/app/issues/12',
	state: 'closed', state_reason: 'not_planned', body: 'The header scrolls away.', comments: 45,
	user: { login: 'ada' }, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-03T00:00:00Z',
	assignees: [{ login: 'octo', avatar_url: 'https://a/octo.png' }, { login: 'grace' }],
	labels: [{ name: 'bug', color: 'D73A4A' }, 'ui'],
	milestone: { number: 3, title: 'v1.0' },
	type: { name: 'Bug' },
	parent_issue_url: 'https://api.github.com/repos/acme/app/issues/5',
	sub_issues_summary: { total: 1, completed: 1, percent_completed: 100 },
};

const pr = (number: number, extra: object = {}) => ({ number, title: `PR ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: 'OPEN', isDraft: false, merged: false, ...extra });

suite('GitHub tracker', () => {

	const tracker = new GithubTracker();

	test('account, workspaces: the user first, then organizations', async () => {
		const session = new FakeSession({
			'GET /user': { login: 'octo', name: 'Octo Cat', email: 'o@x.dev', avatar_url: 'https://a/o.png', html_url: 'https://github.com/octo' },
			'GET /user/orgs': [{ login: 'acme', avatar_url: 'https://a/acme.png' }],
		});
		assert.deepStrictEqual(await tracker.account(session), { id: 'octo', name: 'Octo Cat', login: 'octo', email: 'o@x.dev', avatarUrl: 'https://a/o.png' });
		assert.deepStrictEqual(await tracker.workspaces(session), [
			{ id: 'octo', name: 'Octo Cat', url: 'https://github.com/octo', avatarUrl: 'https://a/o.png', personal: true },
			{ id: 'acme', name: 'acme', url: 'https://github.com/acme', avatarUrl: 'https://a/acme.png' },
		]);
		assert.strictEqual(session.sent('GET', '/user/orgs')[0].query.per_page, 100);
	});

	test('containers: personal, organization and all; cursor from Link; repositories without issues left out', async () => {
		const repos = {
			data: [
				{ id: 1, full_name: 'acme/app', name: 'app', html_url: 'https://github.com/acme/app', description: 'The app', archived: true, has_issues: true, owner: { login: 'acme', avatar_url: 'https://a/acme.png' }, private: true, default_branch: 'main', open_issues_count: 4 },
				{ id: 2, full_name: 'acme/mirror', name: 'mirror', has_issues: false, owner: { login: 'acme' } },
			],
			headers: { link: '<https://api.github.com/orgs/acme/repos?sort=pushed&per_page=50&page=3>; rel="next", <https://api.github.com/orgs/acme/repos?page=9>; rel="last"' },
		};
		const session = new FakeSession({ 'GET /orgs/acme/repos': repos, 'GET /user/repos': [] });
		const page = await tracker.containers(session, 'acme', '2');
		assert.deepStrictEqual(session.calls[0].query, { sort: 'pushed', per_page: 50, page: 2 });
		assert.strictEqual(page.cursor, '3');
		assert.deepStrictEqual(page.items, [{
			id: 'acme/app', workspaceId: 'acme', name: 'app', key: 'acme/app', url: 'https://github.com/acme/app', description: 'The app', avatarUrl: 'https://a/acme.png',
			groupingKinds: ['milestone'], archived: true, raw: { id: 1, private: true, default_branch: 'main', open_issues_count: 4 },
		}]);

		const personal = await tracker.containers(session, 'Octo', undefined);
		assert.deepStrictEqual(session.calls[1], { method: 'GET', path: '/user/repos', query: { affiliation: 'owner,collaborator', sort: 'pushed', per_page: 50, page: 1 }, body: undefined });
		assert.strictEqual(personal.cursor, undefined);

		await tracker.containers(session, undefined, undefined);
		assert.deepStrictEqual(session.calls[2].query, { sort: 'pushed', per_page: 50, page: 1 });
	});

	test('milestones: state, phase, due date and progress', async () => {
		const session = new FakeSession({
			'GET /repos/acme/app/milestones': [
				{ number: 3, title: 'v1.0', state: 'open', due_on: '2020-01-01T00:00:00Z', open_issues: 1, closed_issues: 3, html_url: 'https://github.com/acme/app/milestone/3' },
				{ number: 4, title: 'v0.9', state: 'closed', due_on: null, open_issues: 0, closed_issues: 0 },
			],
		});
		assert.deepStrictEqual(await tracker.groupings(session, 'acme/app', 'milestone'), [
			{ kind: 'milestone', id: '3', name: 'v1.0', label: '#3', state: 'open', phase: 'current', endsAt: Date.parse('2020-01-01T00:00:00Z'), progress: 0.75, url: 'https://github.com/acme/app/milestone/3' },
			{ kind: 'milestone', id: '4', name: 'v0.9', label: '#4', state: 'closed', phase: 'past' },
		]);
		assert.deepStrictEqual(session.calls[0].query, { state: 'all', sort: 'due_on', per_page: 100 });
		assert.deepStrictEqual(await tracker.groupings(session, 'acme/app', 'sprint'), []);
	});

	test('container meta: the three states, labels by name, assignable users, no priorities', async () => {
		const session = new FakeSession({
			'GET /repos/acme/app/labels': [{ id: 7, name: 'bug', color: 'd73a4a' }],
			'GET /repos/acme/app/assignees': [{ login: 'grace', avatar_url: 'https://a/g.png' }],
		});
		const meta = await tracker.containerMeta(session, 'acme/app');
		assert.deepStrictEqual(meta.statuses.map(status => [status.id, status.name, status.category]), [['open', 'Open', 'open'], ['closed:completed', 'Closed as completed', 'done'], ['closed:not_planned', 'Closed as not planned', 'canceled']]);
		assert.deepStrictEqual(meta.labels, [{ id: 'bug', name: 'bug', color: '#d73a4a' }]);
		assert.deepStrictEqual(meta.members, [{ id: 'grace', name: 'grace', login: 'grace', avatarUrl: 'https://a/g.png' }]);
		assert.deepStrictEqual(meta.priorities, []);
	});

	test('issues: every field mapped, pull requests left out, cursor from Link', async () => {
		const session = new FakeSession({
			'GET /repos/acme/app/issues': {
				data: [fullIssue, { number: 13, title: 'A pull request', pull_request: { url: 'x' }, state: 'open' }],
				headers: { link: '<https://api.github.com/repositories/1/issues?state=open&page=2>; rel="next"' },
			},
		});
		const page = await tracker.issues(session, { connectionId: 'github:github.com', containerId: 'acme/app', states: ['open', 'done', 'canceled'] });
		assert.strictEqual(page.cursor, '2');
		assert.deepStrictEqual(page.items, [{
			key: 'github:github.com/acme/app#12',
			ref,
			label: '#12',
			title: 'Pin the header',
			url: 'https://github.com/acme/app/issues/12',
			state: 'canceled',
			stateName: 'Closed as not planned',
			assignees: ['octo', 'grace'],
			labels: ['bug', 'ui'],
			updatedAt: Date.parse('2026-01-03T00:00:00Z'),
			id: '9001',
			connectionId: 'github:github.com',
			status: { id: 'closed:not_planned', name: 'Closed as not planned', category: 'canceled', position: 2 },
			assigneeUsers: [{ id: 'octo', name: 'octo', login: 'octo', avatarUrl: 'https://a/octo.png' }, { id: 'grace', name: 'grace', login: 'grace' }],
			creator: { id: 'ada', name: 'ada', login: 'ada' },
			labelItems: [{ id: 'bug', name: 'bug', color: '#d73a4a' }, { id: 'ui', name: 'ui' }],
			container: { id: 'acme/app', name: 'app', key: 'acme/app' },
			groupings: [{ kind: 'milestone', id: '3', name: 'v1.0' }],
			type: 'Bug',
			createdAt: Date.parse('2026-01-02T00:00:00Z'),
			commentCount: 45,
			raw: { node_id: 'I_abc', state_reason: 'not_planned' },
		}]);
	});

	test('issues: each filter becomes the right parameter', async () => {
		const session = new FakeSession({ 'GET /repos/acme/app/issues': [], 'GET /issues': [{ ...fullIssue, state: 'open', state_reason: null, repository: { full_name: 'other/repo' } }] });
		const base = { connectionId: 'c', containerId: 'acme/app' };

		await tracker.issues(session, base);
		assert.deepStrictEqual(session.calls[0].query, { state: 'open', labels: undefined, since: undefined, sort: 'updated', direction: 'desc', per_page: 50, page: 1, milestone: undefined, assignee: undefined });

		await tracker.issues(session, {
			...base, states: ['done'], grouping: { kind: 'milestone', id: '3' }, assignee: 'me', labels: ['bug', 'ui'], updatedSince: Date.parse('2026-02-01T00:00:00Z'),
			sort: 'created', cursor: '4', limit: 500,
		});
		assert.deepStrictEqual(session.calls[1].query, { state: 'closed', labels: 'bug,ui', since: '2026-02-01T00:00:00.000Z', sort: 'created', direction: 'desc', per_page: 100, page: 4, milestone: '3', assignee: 'octo' });

		await tracker.issues(session, { ...base, states: ['started', 'canceled'], grouping: { kind: 'milestone', id: null }, assignee: 'none', sort: 'priority' });
		assert.deepStrictEqual([session.calls[2].query.state, session.calls[2].query.milestone, session.calls[2].query.assignee, session.calls[2].query.sort], ['all', 'none', 'none', 'updated']);

		await tracker.issues(session, { ...base, assignee: { id: 'grace' } });
		assert.strictEqual(session.calls[3].query.assignee, 'grace');

		// No container: what is assigned to the user, each issue in its own repository.
		const mine = await tracker.issues(session, { connectionId: 'c' });
		assert.strictEqual(session.calls[4].path, '/issues');
		assert.strictEqual(session.calls[4].query.filter, 'assigned');
		assert.strictEqual(mine.items[0].ref.scope, 'other/repo');
		assert.deepStrictEqual(mine.items[0].container, { id: 'other/repo', name: 'repo', key: 'other/repo' });
	});

	test('issues: one closing reason alone is picked from the closed ones', async () => {
		const session = new FakeSession({
			'GET /repos/acme/app/issues': [
				{ number: 1, title: 'a', state: 'closed', state_reason: 'completed' },
				{ number: 2, title: 'b', state: 'closed', state_reason: 'not_planned' },
				{ number: 3, title: 'c', state: 'closed', state_reason: 'duplicate' },
			],
		});
		const query = { connectionId: 'c', containerId: 'acme/app' };
		assert.deepStrictEqual((await tracker.issues(session, { ...query, states: ['done'] })).items.map(issue => issue.label), ['#1']);
		const canceled = (await tracker.issues(session, { ...query, states: ['canceled'] })).items;
		assert.deepStrictEqual(canceled.map(issue => [issue.label, issue.stateName]), [['#2', 'Closed as not planned'], ['#3', 'Closed as duplicate']]);
		assert.strictEqual((await tracker.issues(session, { ...query, states: ['done', 'canceled'] })).items.length, 3);
	});

	test('issues: a search goes to the search API with qualifiers', async () => {
		const session = new FakeSession({
			'GET /search/issues': { total_count: 31, items: [{ ...fullIssue, repository_url: 'https://api.github.com/repos/acme/app' }] },
			'GET /repos/acme/app/milestones': [{ number: 3, title: 'v1.0 "final"', state: 'open' }],
		});
		const page = await tracker.issues(session, { connectionId: 'c', containerId: 'acme/app', search: ' header ', states: ['canceled'], assignee: 'none', grouping: { kind: 'milestone', id: '3' }, labels: ['good first issue'], limit: 20 });
		const call = session.sent('GET', '/search/issues')[0];
		assert.deepStrictEqual(call.query, { q: 'header is:issue repo:acme/app is:closed reason:"not planned" no:assignee milestone:"v1.0 final" label:"good first issue"', sort: 'updated', order: 'desc', per_page: 20, page: 1 });
		assert.strictEqual(page.total, 31);
		assert.strictEqual(page.items[0].ref.scope, 'acme/app');

		await tracker.issues(session, { connectionId: 'c', containerId: 'acme/app', search: 'x', grouping: { kind: 'milestone', id: null }, assignee: 'me' });
		assert.strictEqual(session.sent('GET', '/search/issues')[1].query.q, 'x is:issue repo:acme/app is:open assignee:@me no:milestone');

		// Across repositories a search stays within what is assigned to the user.
		const all = await tracker.issues(session, { connectionId: 'c', search: 'x', states: ['open', 'done', 'canceled'] });
		assert.strictEqual(session.sent('GET', '/search/issues')[2].query.q, 'x is:issue assignee:@me');
		assert.strictEqual(all.items[0].ref.scope, 'acme/app');
	});

	test('issue: comments from the newest page, pull requests de-duplicated, parent and sub-issues', async () => {
		const session = new FakeSession({
			[`GET ${ISSUE}`]: fullIssue,
			[`GET ${ISSUE}/comments`]: [{ user: { login: 'grace' }, created_at: '2026-01-02T10:00:00Z', body: 'On it.' }],
			[`GET ${ISSUE}/parent`]: { number: 5, title: 'Header work', repository: { full_name: 'acme/app' } },
			[`GET ${ISSUE}/sub_issues`]: [{ number: 20, title: 'Measure', state: 'closed', state_reason: 'completed', repository_url: 'https://api.github.com/repos/acme/design' }],
		});
		session.graphqlAnswer = {
			repository: {
				issue: {
					closedByPullRequestsReferences: { nodes: [pr(45, { state: 'MERGED', merged: true })] },
					timelineItems: { nodes: [{ source: pr(45) }, { source: pr(46, { isDraft: true }) }, { source: {} }, {}, { source: pr(47, { state: 'CLOSED' }) }] },
				},
			},
		};
		const issue = await tracker.issue(session, ref);
		assert.deepStrictEqual(session.sent('GET', `${ISSUE}/comments`)[0].query, { per_page: 20, page: 3 });
		assert.deepStrictEqual(session.graphqlCalls[0].variables, { owner: 'acme', name: 'app', number: 12 });
		assert.strictEqual(session.graphqlCalls[0].url, 'https://api.github.com/graphql');
		assert.strictEqual(issue.body, 'The header scrolls away.');
		assert.strictEqual(issue.author, 'ada');
		assert.strictEqual(issue.commentCount, 45);
		assert.deepStrictEqual(issue.comments, [{ author: 'grace', at: Date.parse('2026-01-02T10:00:00Z'), body: 'On it.' }]);
		assert.deepStrictEqual(issue.pullRequests, [
			{ url: 'https://github.com/acme/app/pull/45', title: 'PR 45', label: '#45', state: 'merged' },
			{ url: 'https://github.com/acme/app/pull/46', title: 'PR 46', label: '#46', state: 'draft' },
			{ url: 'https://github.com/acme/app/pull/47', title: 'PR 47', label: '#47', state: 'closed' },
		]);
		assert.deepStrictEqual(issue.parent, { label: '#5', title: 'Header work', ref: { provider: 'github', host: 'github.com', scope: 'acme/app', id: '5' } });
		assert.deepStrictEqual(issue.children, [{ label: 'acme/design#20', title: 'Measure', ref: { provider: 'github', host: 'github.com', scope: 'acme/design', id: '20' }, state: 'done' }]);
		assert.deepStrictEqual(issue.transitions.map(status => status.id), ['open', 'closed:completed', 'closed:not_planned']);
		assert.deepStrictEqual(issue.activity, []);
		assert.strictEqual(issue.stateName, 'Closed as not planned');
	});

	test('issue: no GraphQL, no sub-issue API and no comments still read; a pull request is not an issue', async () => {
		const bare = { number: 12, title: 'Bare', state: 'open', comments: 0 };
		const session = new FakeSession({ [`GET ${ISSUE}`]: bare, 'GET /repos/acme/app/issues/13': { number: 13, pull_request: {} } });
		const issue = await tracker.issue(session, ref);
		assert.deepStrictEqual([issue.pullRequests, issue.children, issue.comments, issue.parent], [[], [], [], undefined]);
		assert.strictEqual(session.sent('GET', `${ISSUE}/comments`).length, 0);
		// An old server says nothing of parents: it is asked, and its 404 is "none".
		assert.strictEqual(session.sent('GET', `${ISSUE}/parent`).length, 1);

		// A server that says there is no parent and no sub-issue is not asked.
		const told = new FakeSession({ [`GET ${ISSUE}`]: { ...bare, parent_issue_url: null, sub_issues_summary: { total: 0 } } });
		await tracker.issue(told, ref);
		assert.deepStrictEqual(told.calls.map(call => call.path), [ISSUE]);

		await assert.rejects(tracker.issue(session, { ...ref, id: '13' }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('update: the right body for each field', async () => {
		const answer = { ...fullIssue, assignees: [{ login: 'grace' }], labels: [{ name: 'ui' }, { name: 'p1' }], milestone: { number: 4, title: 'v2' } };
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`PATCH ${ISSUE}`]: answer });
		await tracker.updateIssue(session, ref, { title: 'New', description: 'Text', statusId: 'open', assigneeIds: ['grace'], addLabelIds: ['p1', 'UI'], removeLabelIds: ['Bug'], grouping: { kind: 'milestone', id: '4' } });
		assert.deepStrictEqual(session.sent('PATCH')[0].body, { title: 'New', body: 'Text', state: 'open', state_reason: 'reopened', assignees: ['grace'], labels: ['ui', 'p1'], milestone: 4 });

		const closing = new FakeSession({ [`GET ${ISSUE}`]: { ...fullIssue, state: 'open', state_reason: null }, [`PATCH ${ISSUE}`]: { ...fullIssue, milestone: null } });
		await tracker.updateIssue(closing, ref, { statusId: 'closed:completed', grouping: { kind: 'milestone', id: null } });
		assert.deepStrictEqual(closing.sent('PATCH')[0].body, { state: 'closed', state_reason: 'completed', milestone: null });
		await tracker.updateIssue(closing, ref, { statusId: 'closed:not_planned' });
		assert.deepStrictEqual(closing.sent('PATCH')[1].body, { state: 'closed', state_reason: 'not_planned' });
		// Opening an open issue is not a reopening.
		await tracker.updateIssue(closing, ref, { statusId: 'open' });
		assert.deepStrictEqual(closing.sent('PATCH')[2].body, { state: 'open' });
	});

	test('update: what GitHub has not is unsupported, and nothing is sent', async () => {
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue });
		for (const change of [{ priorityId: 'high' }, { priorityId: null }, { dueAt: 1 }, { grouping: { kind: 'sprint' as const, id: '1' } }]) {
			await assert.rejects(tracker.updateIssue(session, ref, change), err => voltTicketErrorCode(err) === 'unsupported');
		}
		assert.strictEqual(session.sent('PATCH').length, 0);
	});

	test('update: a change GitHub silently dropped is an error naming the fields', async () => {
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`PATCH ${ISSUE}`]: { ...fullIssue, assignees: [], labels: [{ name: 'bug' }, { name: 'ui' }] } });
		await assert.rejects(
			tracker.updateIssue(session, ref, { assigneeIds: ['grace'], addLabelIds: ['p1'], grouping: { kind: 'milestone', id: '4' } }),
			(err: Error) => voltTicketErrorCode(err) === 'auth' && err.message === '[auth] GitHub ignored the change: your account needs write access to acme/app to set the milestone, labels and assignees.',
		);
		// A title change is anyone's who may edit: nothing to compare.
		const plain = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`PATCH ${ISSUE}`]: fullIssue });
		assert.strictEqual((await tracker.updateIssue(plain, ref, { title: 'New' })).title, 'Pin the header');
	});

	test('comment, and a pull request linked once', async () => {
		const url = 'https://github.com/acme/app/pull/45';
		let comments: unknown[] = [{ body: 'unrelated' }];
		const session = new FakeSession({
			[`GET ${ISSUE}`]: () => ({ ...fullIssue, comments: comments.length }),
			[`GET ${ISSUE}/comments`]: () => comments,
			[`POST ${ISSUE}/comments`]: (call: ICall) => { comments = [...comments, call.body]; return {}; },
		});
		await tracker.linkPullRequest(session, ref, { url });
		assert.deepStrictEqual(session.sent('POST').map(call => call.body), [{ body: `Pull request: ${url}` }]);
		// Again: the comment is found, nothing is posted.
		await tracker.linkPullRequest(session, ref, { url: `${url}/` });
		assert.strictEqual(session.sent('POST').length, 1);

		// Already cross-referenced by GitHub: not even the comments are read.
		const linked = new FakeSession({ [`GET ${ISSUE}`]: fullIssue });
		linked.graphqlAnswer = { repository: { issue: { closedByPullRequestsReferences: { nodes: [pr(45)] } } } };
		await tracker.linkPullRequest(linked, ref, { url });
		assert.deepStrictEqual(linked.calls.map(call => call.path), [ISSUE]);

		await tracker.addComment(session, ref, 'Hello');
		assert.deepStrictEqual(session.sent('POST')[1].body, { body: 'Hello' });
	});

	test('create: posts the draft and answers the new issue', async () => {
		const session = new FakeSession({ 'POST /repos/acme/app/issues': { number: 12 }, [`GET ${ISSUE}`]: { ...fullIssue, comments: 0, parent_issue_url: null, sub_issues_summary: { total: 0 } } });
		const issue = await tracker.createIssue(session, 'acme/app', { title: 'New', description: 'Text', assigneeIds: ['grace'], labelIds: ['bug'], grouping: { kind: 'milestone', id: '3' } });
		assert.deepStrictEqual(session.sent('POST')[0].body, { title: 'New', body: 'Text', assignees: ['grace'], labels: ['bug'], milestone: 3 });
		assert.strictEqual(issue.label, '#12');
		await assert.rejects(tracker.createIssue(session, 'acme/app', { title: 'x', priorityId: 'p' }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.createIssue(session, 'not a repo', { title: 'x' }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('deleting closes as not planned; a relation is a comment naming the other issue', async () => {
		const session = new FakeSession({ 'PATCH /repos/acme/app/issues/12': {}, 'POST /repos/acme/app/issues/12/comments': {} });
		await tracker.deleteIssue(session, ref);
		assert.deepStrictEqual(session.sent('PATCH')[0].body, { state: 'closed', state_reason: 'not_planned' });
		assert.strictEqual(session.sent('DELETE').length, 0);

		await tracker.linkIssues(session, ref, { ...ref, id: '30' }, 'blocks');
		await tracker.linkIssues(session, ref, { ...ref, id: '30' }, 'blockedBy');
		await tracker.linkIssues(session, ref, { ...ref, id: '30' }, 'relates');
		await tracker.linkIssues(session, ref, { ...ref, scope: 'acme/other', id: '7' }, 'duplicates');
		assert.deepStrictEqual(session.sent('POST').map(call => call.body), [
			{ body: 'Blocks #30' }, { body: 'Blocked by #30' }, { body: 'Related to #30' }, { body: 'Duplicate of acme/other#7' },
		]);
	});
});
