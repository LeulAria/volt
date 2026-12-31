/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IVoltTicketRef, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { GitlabTracker } from '../../node/trackers/gitlabTracker.js';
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
	readonly connectionId = 'gitlab:gitlab.com';
	readonly host = 'gitlab.com';
	readonly apiBase = 'https://gitlab.com/api/v4';
	readonly calls: ICall[] = [];

	constructor(private readonly routes: Record<string, Answer>, readonly account?: { id: string; name: string; login: string }) { }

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

	async graphql<T = unknown>(): Promise<T> {
		throw new VoltTicketError('unsupported', 'GitLab is read over REST here.');
	}

	sent(method: string, path?: string): ICall[] {
		return this.calls.filter(call => call.method === method && (path === undefined || call.path === path));
	}
}

const PATH = 'acme/web/app';
const PROJECT = '/projects/acme%2Fweb%2Fapp';
const ISSUE = `${PROJECT}/issues/12`;
const ref: IVoltTicketRef = { provider: 'gitlab', host: 'gitlab.com', scope: PATH, id: '12' };

const fullIssue = {
	id: 9001, iid: 12, project_id: 77, title: 'Pin the header', description: 'The header scrolls away.', state: 'opened',
	web_url: 'https://gitlab.com/acme/web/app/-/issues/12', references: { short: '#12', relative: '#12', full: 'acme/web/app#12' },
	author: { id: 1, username: 'ada', name: 'Ada' }, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-03T00:00:00Z',
	assignees: [{ id: 5, username: 'octo', name: 'Octo Cat', avatar_url: 'https://a/o.png' }, { id: 6, username: 'grace', name: 'Grace' }],
	labels: [{ id: 1, name: 'bug', color: '#D73A4A' }, 'ui'],
	milestone: { id: 300, iid: 3, title: 'v1.0' },
	iteration: { id: 40, iid: 4, title: null, start_date: '2026-01-01', due_date: '2026-01-14' },
	epic: { id: 500, iid: 5, title: 'Header work' },
	due_date: '2026-02-01', weight: 3, issue_type: 'incident', user_notes_count: 2, confidential: false,
};

const mr = (iid: number, extra: object = {}) => ({ iid, title: `MR ${iid}`, web_url: `https://gitlab.com/acme/web/app/-/merge_requests/${iid}`, state: 'opened', ...extra });

suite('GitLab tracker', () => {

	const tracker = new GitlabTracker();

	test('account, workspaces: the user first, then top-level groups', async () => {
		const session = new FakeSession({
			'GET /user': { id: 5, username: 'octo', name: 'Octo Cat', email: 'o@x.dev', avatar_url: 'https://a/o.png', web_url: 'https://gitlab.com/octo' },
			'GET /groups': [{ id: 9, full_path: 'acme', full_name: 'Acme Inc', web_url: 'https://gitlab.com/groups/acme' }],
		});
		assert.deepStrictEqual(await tracker.account(session), { id: '5', name: 'Octo Cat', login: 'octo', email: 'o@x.dev', avatarUrl: 'https://a/o.png' });
		assert.deepStrictEqual(await tracker.workspaces(session), [
			{ id: 'user:octo', name: 'Octo Cat', url: 'https://gitlab.com/octo', avatarUrl: 'https://a/o.png', personal: true },
			{ id: 'acme', name: 'Acme Inc', url: 'https://gitlab.com/groups/acme', raw: { id: 9 } },
		]);
		assert.deepStrictEqual(session.sent('GET', '/groups')[0].query, { min_access_level: 10, top_level_only: true, per_page: 100 });
	});

	test('containers: group, personal and all; cursor from x-next-page', async () => {
		const session = new FakeSession({
			'GET /groups/acme/projects': {
				data: [
					{ id: 77, path_with_namespace: PATH, name: 'App', web_url: 'https://gitlab.com/acme/web/app', description: 'The app', archived: true, default_branch: 'main', visibility: 'private', namespace: { kind: 'group', full_path: 'acme/web' } },
					{ id: 78, path_with_namespace: 'acme/mirror', name: 'Mirror', issues_enabled: false },
				],
				headers: { 'x-next-page': '3' },
			},
			'GET /users/octo/projects': { data: [], headers: { 'x-next-page': '' } },
			'GET /projects': [{ id: 80, path_with_namespace: 'octo/notes', name: 'Notes', namespace: { kind: 'user', path: 'octo' } }],
		});
		const page = await tracker.containers(session, 'acme', '2');
		assert.deepStrictEqual(session.calls[0].query, { include_subgroups: true, with_issues_enabled: true, order_by: 'last_activity_at', per_page: 50, page: 2 });
		assert.strictEqual(page.cursor, '3');
		assert.deepStrictEqual(page.items, [{
			id: PATH, workspaceId: 'acme', name: 'App', key: PATH, url: 'https://gitlab.com/acme/web/app', description: 'The app',
			groupingKinds: ['milestone'], archived: true, raw: { id: 77, default_branch: 'main', visibility: 'private' },
		}]);

		const personal = await tracker.containers(session, 'user:octo', undefined);
		assert.deepStrictEqual(session.calls[1].query, { with_issues_enabled: true, order_by: 'last_activity_at', per_page: 50, page: 1 });
		assert.strictEqual(personal.cursor, undefined);

		const all = await tracker.containers(session, undefined, undefined);
		assert.strictEqual(session.calls[2].query.membership, true);
		assert.strictEqual(all.items[0].workspaceId, 'user:octo');
	});

	test('milestones: by id, with the phase their dates give', async () => {
		const far = `${new Date().getUTCFullYear() + 2}-01-01`;
		const session = new FakeSession({
			[`GET ${PROJECT}/milestones`]: [
				{ id: 300, iid: 3, project_id: 77, title: 'v1.0', state: 'active', start_date: '2020-01-01', due_date: far, web_url: 'https://gitlab.com/acme/web/app/-/milestones/3' },
				{ id: 301, iid: 1, group_id: 9, title: 'Next', state: 'active', start_date: far },
				{ id: 302, iid: 2, project_id: 77, title: 'Late', state: 'active', due_date: '2020-01-01', expired: true },
				{ id: 303, iid: 4, project_id: 77, title: 'Old', state: 'closed' },
			],
		});
		const milestones = await tracker.groupings(session, PATH, 'milestone');
		assert.deepStrictEqual(session.calls[0].query, { include_ancestors: true, per_page: 100 });
		assert.deepStrictEqual(milestones[0], {
			kind: 'milestone', id: '300', name: 'v1.0', state: 'active', phase: 'current', startsAt: Date.parse('2020-01-01'), endsAt: Date.parse(far),
			url: 'https://gitlab.com/acme/web/app/-/milestones/3', raw: { iid: 3, project_id: 77 },
		});
		assert.deepStrictEqual(milestones.map(item => item.phase), ['current', 'upcoming', 'past', 'past']);
	});

	test('iterations and epics: read where the tier has them, none on 403 or 404', async () => {
		const session = new FakeSession({
			[`GET ${PROJECT}/iterations`]: [
				{ id: 40, iid: 4, title: null, state: 2, start_date: '2026-01-01', due_date: '2026-01-14', web_url: 'https://gitlab.com/groups/acme/-/iterations/40' },
				{ id: 41, iid: 5, title: 'Polish', state: 1 },
				{ id: 39, iid: 3, title: 'Done', state: 3 },
			],
			'GET /groups/acme/epics': [{ id: 500, iid: 5, group_id: 9, title: 'Header work', state: 'opened', start_date: '2026-01-01', due_date: '2026-03-01', web_url: 'https://gitlab.com/groups/acme/-/epics/5' }],
		});
		const iterations = await tracker.groupings(session, PATH, 'iteration');
		assert.deepStrictEqual(session.calls[0].query, { state: 'all', per_page: 100 });
		assert.deepStrictEqual(iterations[0], { kind: 'iteration', id: '40', name: '2026-01-01 - 2026-01-14', state: 'current', phase: 'current', startsAt: Date.parse('2026-01-01'), endsAt: Date.parse('2026-01-14'), url: 'https://gitlab.com/groups/acme/-/iterations/40' });
		assert.deepStrictEqual(iterations.map(item => [item.name, item.state, item.phase]).slice(1), [['Polish', 'upcoming', 'upcoming'], ['Done', 'closed', 'past']]);
		assert.deepStrictEqual(await tracker.groupings(session, PATH, 'epic'), [{
			kind: 'epic', id: '500', name: 'Header work', label: '&5', state: 'opened', startsAt: Date.parse('2026-01-01'), endsAt: Date.parse('2026-03-01'),
			url: 'https://gitlab.com/groups/acme/-/epics/5', raw: { iid: 5, group_id: 9 },
		}]);
		assert.deepStrictEqual(session.sent('GET', '/groups/acme/epics')[0].query, { state: 'opened', per_page: 100 });

		const free = new FakeSession({ [`GET ${PROJECT}/iterations`]: new VoltTicketError('auth', '403 Forbidden') });
		assert.deepStrictEqual(await tracker.groupings(free, PATH, 'iteration'), []);
		assert.deepStrictEqual(await tracker.groupings(free, PATH, 'epic'), []);
		assert.deepStrictEqual(await tracker.groupings(free, PATH, 'sprint'), []);
		// Anything else is still a failure.
		const down = new FakeSession({ 'GET /groups/acme/epics': new VoltTicketError('network', 'offline') });
		await assert.rejects(tracker.groupings(down, PATH, 'epic'), err => voltTicketErrorCode(err) === 'network');
	});

	test('container meta: two states, labels by name, members by id, no priorities', async () => {
		const session = new FakeSession({
			[`GET ${PROJECT}/labels`]: [{ id: 1, name: 'bug', color: '#D73A4A' }],
			[`GET ${PROJECT}/members/all`]: [{ id: 6, username: 'grace', name: 'Grace', avatar_url: 'https://a/g.png' }],
		});
		const meta = await tracker.containerMeta(session, PATH);
		assert.deepStrictEqual(meta.statuses.map(status => [status.id, status.name, status.category]), [['opened', 'Open', 'open'], ['closed', 'Closed', 'done']]);
		assert.deepStrictEqual(meta.labels, [{ id: 'bug', name: 'bug', color: '#d73a4a' }]);
		assert.deepStrictEqual(meta.members, [{ id: '6', name: 'Grace', login: 'grace', avatarUrl: 'https://a/g.png' }]);
		assert.deepStrictEqual(meta.priorities, []);
	});

	test('issues: every field mapped, total and cursor from the headers', async () => {
		const session = new FakeSession({ [`GET ${PROJECT}/issues`]: { data: [fullIssue], headers: { 'x-next-page': '2', 'x-total': '31' } } });
		const page = await tracker.issues(session, { connectionId: 'gitlab:gitlab.com', containerId: PATH });
		assert.strictEqual(page.cursor, '2');
		assert.strictEqual(page.total, 31);
		assert.deepStrictEqual(page.items, [{
			key: 'gitlab:gitlab.com/acme/web/app#12',
			ref,
			label: '#12',
			title: 'Pin the header',
			url: 'https://gitlab.com/acme/web/app/-/issues/12',
			state: 'open',
			stateName: 'Open',
			assignees: ['octo', 'grace'],
			labels: ['bug', 'ui'],
			updatedAt: Date.parse('2026-01-03T00:00:00Z'),
			id: '9001',
			connectionId: 'gitlab:gitlab.com',
			status: { id: 'opened', name: 'Open', category: 'open', position: 0 },
			assigneeUsers: [{ id: '5', name: 'Octo Cat', login: 'octo', avatarUrl: 'https://a/o.png' }, { id: '6', name: 'Grace', login: 'grace' }],
			creator: { id: '1', name: 'Ada', login: 'ada' },
			labelItems: [{ id: 'bug', name: 'bug', color: '#d73a4a' }, { id: 'ui', name: 'ui' }],
			container: { id: PATH, name: 'app', key: PATH },
			groupings: [{ kind: 'milestone', id: '300', name: 'v1.0' }, { kind: 'iteration', id: '40', name: '2026-01-01 - 2026-01-14' }, { kind: 'epic', id: '500', name: 'Header work' }],
			type: 'incident',
			dueAt: Date.parse('2026-02-01'),
			createdAt: Date.parse('2026-01-02T00:00:00Z'),
			estimate: 3,
			commentCount: 2,
			raw: { project_id: 77, id: 9001, weight: 3, confidential: false },
		}]);
	});

	test('issues: each filter becomes the right parameter', async () => {
		const session = new FakeSession({
			[`GET ${PROJECT}/issues`]: [],
			[`GET ${PROJECT}/milestones`]: [{ id: 300, title: 'v1.0', state: 'active' }],
			'GET /issues': { data: [{ ...fullIssue, references: undefined }], headers: { 'x-next-page': '' } },
		}, { id: '5', name: 'Octo', login: 'octo' });
		const base = { connectionId: 'c', containerId: PATH };
		const issues = () => session.sent('GET', `${PROJECT}/issues`);

		await tracker.issues(session, base);
		assert.deepStrictEqual(issues()[0].query, { state: 'opened', order_by: 'updated_at', sort: 'desc', with_labels_details: true, per_page: 50, page: 1 });

		await tracker.issues(session, {
			...base, states: ['done'], grouping: { kind: 'milestone', id: '300' }, assignee: 'me', labels: ['bug', 'ui'], search: ' header ',
			updatedSince: Date.parse('2026-02-01T00:00:00Z'), sort: 'created', cursor: '4', limit: 500,
		});
		assert.deepStrictEqual(issues()[1].query, {
			state: 'closed', order_by: 'created_at', sort: 'desc', with_labels_details: true, per_page: 100, page: 4, assignee_username: 'octo', milestone: 'v1.0',
			labels: 'bug,ui', search: 'header', in: 'title,description', updated_after: '2026-02-01T00:00:00.000Z',
		});

		await tracker.issues(session, { ...base, states: ['started', 'canceled'], grouping: { kind: 'milestone', id: null }, assignee: 'none', sort: 'priority' });
		assert.deepStrictEqual([issues()[2].query.state, issues()[2].query.milestone, issues()[2].query.assignee_id, issues()[2].query.order_by], ['all', 'None', 'None', 'priority']);

		await tracker.issues(session, { ...base, grouping: { kind: 'iteration', id: '40' }, assignee: { id: '6' } });
		assert.deepStrictEqual([issues()[3].query.iteration_id, issues()[3].query.assignee_id], ['40', '6']);
		await tracker.issues(session, { ...base, grouping: { kind: 'iteration', id: null } });
		assert.strictEqual(issues()[4].query.iteration_id, 'None');
		await tracker.issues(session, { ...base, grouping: { kind: 'epic', id: '500' } });
		assert.strictEqual(issues()[5].query.epic_id, '500');

		// A milestone that is gone has no issues, and none are asked for.
		assert.deepStrictEqual(await tracker.issues(session, { ...base, grouping: { kind: 'milestone', id: '999' } }), { items: [], total: 0 });
		assert.strictEqual(issues().length, 6);

		// No container: what is assigned to the user; the project comes from the issue's own address.
		const mine = await tracker.issues(session, { connectionId: 'c' });
		assert.strictEqual(session.sent('GET', '/issues')[0].query.scope, 'assigned_to_me');
		assert.strictEqual(mine.items[0].ref.scope, PATH);
		assert.strictEqual(mine.cursor, undefined);
		assert.strictEqual(mine.total, undefined);
	});

	test('issue: comments and activity apart, merge requests de-duplicated', async () => {
		const session = new FakeSession({
			[`GET ${ISSUE}`]: { ...fullIssue, state: 'closed' },
			// Newest first, as asked.
			[`GET ${ISSUE}/notes`]: [
				{ system: true, body: 'closed', author: { name: 'Grace', username: 'grace' }, created_at: '2026-01-05T00:00:00Z' },
				{ system: false, body: 'Fixed in !45.', author: { name: 'Grace', username: 'grace' }, created_at: '2026-01-04T00:00:00Z' },
				{ system: false, body: 'On it.', author: { name: 'Octo Cat', username: 'octo' }, created_at: '2026-01-03T00:00:00Z' },
				{ system: true, body: 'assigned to @octo', author: { name: 'Ada', username: 'ada' }, created_at: '2026-01-02T00:00:00Z' },
			],
			[`GET ${ISSUE}/related_merge_requests`]: [mr(45, { state: 'merged' }), mr(46, { draft: true }), mr(47, { work_in_progress: true }), mr(48, { state: 'closed' }), mr(49)],
			[`GET ${ISSUE}/closed_by`]: [mr(45, { state: 'merged' })],
		});
		const issue = await tracker.issue(session, ref);
		assert.deepStrictEqual(session.sent('GET', `${ISSUE}/notes`)[0].query, { sort: 'desc', order_by: 'created_at', per_page: 100 });
		assert.strictEqual(issue.body, 'The header scrolls away.');
		assert.strictEqual(issue.author, 'ada');
		assert.deepStrictEqual([issue.state, issue.stateName, issue.status.id], ['done', 'Closed', 'closed']);
		assert.deepStrictEqual(issue.comments, [
			{ author: 'octo', at: Date.parse('2026-01-03T00:00:00Z'), body: 'On it.' },
			{ author: 'grace', at: Date.parse('2026-01-04T00:00:00Z'), body: 'Fixed in !45.' },
		]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.activity, [
			{ at: Date.parse('2026-01-02T00:00:00Z'), actor: 'Ada', text: 'assigned to @octo' },
			{ at: Date.parse('2026-01-05T00:00:00Z'), actor: 'Grace', text: 'closed' },
		]);
		assert.deepStrictEqual(issue.pullRequests.map(item => [item.label, item.state]), [['!45', 'merged'], ['!46', 'draft'], ['!47', 'draft'], ['!48', 'closed'], ['!49', 'open']]);
		assert.deepStrictEqual(issue.pullRequests[0], { url: 'https://gitlab.com/acme/web/app/-/merge_requests/45', title: 'MR 45', label: '!45', state: 'merged' });
		assert.deepStrictEqual(issue.children, []);
		assert.deepStrictEqual(issue.transitions.map(status => status.id), ['opened', 'closed']);
	});

	test('issue: merge requests and notes the token may not read are none, not a failure', async () => {
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`GET ${ISSUE}/notes`]: new VoltTicketError('auth', '403 Forbidden') });
		const issue = await tracker.issue(session, ref);
		assert.deepStrictEqual([issue.comments, issue.activity, issue.pullRequests], [[], [], []]);
		await assert.rejects(tracker.issue(session, { ...ref, id: '13' }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('update: the right body for each field', async () => {
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`PUT ${ISSUE}`]: fullIssue });
		await tracker.updateIssue(session, ref, {
			title: 'New', description: 'Text', statusId: 'closed', assigneeIds: ['6', '5'], addLabelIds: ['p1', 'ui'], removeLabelIds: ['bug'],
			grouping: { kind: 'milestone', id: '301' }, dueAt: Date.parse('2026-03-04T12:00:00Z'),
		});
		assert.deepStrictEqual(session.sent('PUT')[0].body, { title: 'New', description: 'Text', state_event: 'close', assignee_ids: [6, 5], add_labels: 'p1,ui', remove_labels: 'bug', milestone_id: 301, due_date: '2026-03-04' });

		await tracker.updateIssue(session, ref, { statusId: 'opened', assigneeIds: [], grouping: { kind: 'milestone', id: null }, dueAt: null });
		assert.deepStrictEqual(session.sent('PUT')[1].body, { state_event: 'reopen', assignee_ids: [0], milestone_id: 0, due_date: '' });

		await tracker.updateIssue(session, ref, { grouping: { kind: 'epic', id: '500' } });
		assert.deepStrictEqual(session.sent('PUT')[2].body, { epic_id: 500 });
	});

	test('update: what GitLab cannot set is unsupported, and nothing is sent', async () => {
		const session = new FakeSession({ [`GET ${ISSUE}`]: fullIssue, [`PUT ${ISSUE}`]: fullIssue });
		for (const change of [{ priorityId: 'high' }, { grouping: { kind: 'iteration' as const, id: '40' } }, { grouping: { kind: 'sprint' as const, id: '1' } }]) {
			await assert.rejects(tracker.updateIssue(session, ref, change), err => voltTicketErrorCode(err) === 'unsupported');
		}
		await assert.rejects(tracker.updateIssue(session, ref, { statusId: 'started' }), err => voltTicketErrorCode(err) === 'failed');
		await assert.rejects(tracker.updateIssue(session, ref, { assigneeIds: ['grace'] }), err => voltTicketErrorCode(err) === 'failed');
		assert.strictEqual(session.sent('PUT').length, 0);
	});

	test('comment, and a merge request linked once', async () => {
		const url = 'https://gitlab.com/acme/web/app/-/merge_requests/45';
		let notes: unknown[] = [{ body: 'unrelated' }];
		const session = new FakeSession({
			[`GET ${ISSUE}/related_merge_requests`]: [mr(44)],
			[`GET ${ISSUE}/notes`]: () => notes,
			[`POST ${ISSUE}/notes`]: (call: ICall) => { notes = [call.body, ...notes]; return {}; },
		});
		await tracker.linkPullRequest(session, ref, { url });
		assert.deepStrictEqual(session.sent('POST').map(call => call.body), [{ body: `Merge request: ${url}` }]);
		// Again: the note is found, nothing is posted.
		await tracker.linkPullRequest(session, ref, { url: `${url}/` });
		assert.strictEqual(session.sent('POST').length, 1);

		// Already related by GitLab: the notes are not read.
		const linked = new FakeSession({ [`GET ${ISSUE}/closed_by`]: [mr(45)] });
		await tracker.linkPullRequest(linked, ref, { url });
		assert.deepStrictEqual(linked.calls.map(call => call.path).sort(), [`${ISSUE}/closed_by`, `${ISSUE}/related_merge_requests`]);

		await tracker.addComment(session, ref, 'Hello');
		assert.deepStrictEqual(session.sent('POST')[1].body, { body: 'Hello' });
	});

	test('create: posts the draft and answers the new issue', async () => {
		const session = new FakeSession({ [`POST ${PROJECT}/issues`]: { iid: 12 }, [`GET ${ISSUE}`]: fullIssue });
		const issue = await tracker.createIssue(session, PATH, { title: 'New', description: 'Text', assigneeIds: ['6'], labelIds: ['bug', 'ui'], grouping: { kind: 'milestone', id: '300' } });
		assert.deepStrictEqual(session.sent('POST')[0].body, { title: 'New', description: 'Text', assignee_ids: [6], labels: 'bug,ui', milestone_id: 300 });
		assert.strictEqual(issue.label, '#12');
		await assert.rejects(tracker.createIssue(session, PATH, { title: 'x', priorityId: 'p' }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.createIssue(session, PATH, { title: 'x', grouping: { kind: 'iteration', id: '40' } }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.createIssue(session, 'app', { title: 'x' }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('deleting sends DELETE and passes on a refusal; links carry the target and GitLab\'s link type', async () => {
		const session = new FakeSession({ [`DELETE ${PROJECT}/issues/12`]: {}, [`POST ${PROJECT}/issues/12/links`]: {} });
		await tracker.deleteIssue(session, ref);
		assert.strictEqual(session.sent('DELETE', `${PROJECT}/issues/12`).length, 1);

		const target: IVoltTicketRef = { ...ref, scope: 'acme/web/api', id: '30' };
		await tracker.linkIssues(session, ref, target, 'blocks');
		await tracker.linkIssues(session, ref, target, 'blockedBy');
		await tracker.linkIssues(session, ref, target, 'relates');
		assert.deepStrictEqual(session.sent('POST').map(call => call.body), [
			{ target_project_id: 'acme/web/api', target_issue_iid: '30', link_type: 'blocks' },
			{ target_project_id: 'acme/web/api', target_issue_iid: '30', link_type: 'is_blocked_by' },
			{ target_project_id: 'acme/web/api', target_issue_iid: '30', link_type: 'relates_to' },
		]);
		await assert.rejects(tracker.linkIssues(session, ref, target, 'duplicates'), err => voltTicketErrorCode(err) === 'unsupported');

		// Not the project's owner: GitLab's own refusal is what the caller gets.
		const guest = new FakeSession({ [`DELETE ${PROJECT}/issues/12`]: new VoltTicketError('auth', 'GitLab does not let the connected account do that.') });
		await assert.rejects(tracker.deleteIssue(guest, ref), err => voltTicketErrorCode(err) === 'auth');
	});
});
