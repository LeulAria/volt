/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IVoltTicketRef, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery } from '../../common/voltTrackers.js';
import { jiraDocument, JiraTracker, jqlString } from '../../node/trackers/jiraTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/**
 * Answers a request by `METHOD path` (the path after the host, without the query), and keeps what
 * was sent. A path with no answer is a 404, as the real session reports one.
 */
class FakeJira implements ITrackerSession {
	readonly connectionId: string;
	readonly apiBase: string;
	readonly calls: (ITrackerRequest & { readonly path: string })[] = [];

	constructor(private readonly answers: Record<string, Answer>, readonly host = 'acme.atlassian.net', apiBase?: string) {
		this.connectionId = `jira:${host}`;
		this.apiBase = apiBase ?? `https://${host}`;
	}

	async request<T>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		const path = `${request.method ?? 'GET'} ${request.url.slice(this.apiBase.length)}`;
		this.calls.push({ ...request, path });
		if (!(path in this.answers)) {
			throw new VoltTicketError('notFound', `no answer for ${path}`);
		}
		const answer = this.answers[path];
		const data = typeof answer === 'function' ? answer(request) : answer;
		return { status: data === undefined ? 204 : 200, data: data as T, headers: {} };
	}

	async graphql<T>(): Promise<T> {
		throw new Error('Jira is REST');
	}

	sent(path: string): (ITrackerRequest & { readonly path: string })[] {
		return this.calls.filter(call => call.path === path);
	}
}

const SPRINT = 'customfield_10020';
const EPIC_LINK = 'customfield_10014';
const fieldList = [
	{ id: 'summary', schema: { type: 'string' } },
	{ id: SPRINT, name: 'Sprint', schema: { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
	{ id: EPIC_LINK, name: 'Epic Link', schema: { type: 'any', custom: 'com.pyxis.greenhopper.jira:gh-epic-link' } },
];

const inProgress = { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate', colorName: 'yellow' } };
const toDo = { id: '1', name: 'To Do', statusCategory: { key: 'new', colorName: 'blue-gray' } };
const done = { id: '5', name: 'Done', statusCategory: { key: 'done', colorName: 'green' } };

const ada = { accountId: 'acc-ada', displayName: 'Ada Lovelace', avatarUrls: { '48x48': 'https://img/ada.png' } };

function issueJson(fields: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: '10012', key: 'PROJ-12',
		fields: {
			summary: 'Fix the login', status: inProgress, assignee: ada, priority: { id: '2', name: 'High' }, labels: ['bug', 'ui'], issuetype: { name: 'Story' },
			parent: { key: 'PROJ-1', fields: { summary: 'Auth', issuetype: { name: 'Epic', hierarchyLevel: 1 } } },
			duedate: '2026-12-24', created: '2026-12-01T10:00:00.000+0000', updated: '2026-12-02T10:00:00.000+0000', project: { key: 'PROJ', name: 'Project' },
			[SPRINT]: [{ id: 6, name: 'Sprint 2', state: 'closed' }, { id: 7, name: 'Sprint 3', state: 'active' }],
			...fields,
		},
	};
}

const ref: IVoltTicketRef = { provider: 'jira', host: 'acme.atlassian.net', id: 'PROJ-12' };
const dcRef: IVoltTicketRef = { provider: 'jira', host: 'jira.acme.dev', id: 'PROJ-12' };

suite('Volt trackers: Jira', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const tracker = new JiraTracker();
	const cloud = new FakeJira({});
	const dc = new FakeJira({}, 'jira.acme.dev');
	const query = (extra: Partial<IVoltTrackerIssueQuery> = {}): IVoltTrackerIssueQuery => ({ connectionId: 'jira:acme.atlassian.net', ...extra });

	test('account on Cloud and on Data Center, each API version', async () => {
		const session = new FakeJira({ 'GET /rest/api/3/myself': { accountId: 'acc-ada', displayName: 'Ada Lovelace', emailAddress: 'ada@acme.dev', avatarUrls: { '48x48': 'https://img/ada.png' } } });
		assert.deepStrictEqual(await tracker.account(session), { id: 'acc-ada', name: 'Ada Lovelace', email: 'ada@acme.dev', avatarUrl: 'https://img/ada.png' });

		const server = new FakeJira({ 'GET /rest/api/2/myself': { name: 'ada', key: 'JIRAUSER1', displayName: 'Ada Lovelace' } }, 'jira.acme.dev');
		assert.deepStrictEqual(await tracker.account(server), { id: 'ada', name: 'Ada Lovelace', login: 'ada' });

		// An OAuth connection talks through the gateway and is still Cloud.
		const gateway = new FakeJira({ 'GET /rest/api/3/myself': { accountId: 'acc-ada', displayName: 'Ada' } }, 'acme.atlassian.net', 'https://api.atlassian.com/ex/jira/cloud-1');
		assert.strictEqual((await tracker.account(gateway)).id, 'acc-ada');
		assert.strictEqual(gateway.calls[0].url, 'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/myself');

		await assert.rejects(tracker.account(new FakeJira({ 'GET /rest/api/3/myself': {} })), err => voltTicketErrorCode(err) === 'auth');
	});

	test('the site is the one workspace', async () => {
		const session = new FakeJira({ 'GET /rest/api/3/serverInfo': { serverTitle: 'Acme Jira' } });
		assert.deepStrictEqual(await tracker.workspaces(session), [{ id: 'acme.atlassian.net', name: 'Acme Jira', url: 'https://acme.atlassian.net' }]);
		assert.deepStrictEqual(await tracker.workspaces(cloud), [{ id: 'acme.atlassian.net', name: 'acme.atlassian.net', url: 'https://acme.atlassian.net' }]);
	});

	test('projects page by startAt; Data Center without the paged search lists them all', async () => {
		const session = new FakeJira({
			'GET /rest/api/3/project/search': { values: [{ id: '10000', key: 'PROJ', name: 'Project', avatarUrls: { '48x48': 'https://img/p.png' }, projectTypeKey: 'software', style: 'classic' }], isLast: false, total: 120 },
		});
		const page = await tracker.containers(session, undefined, '50');
		assert.deepStrictEqual(session.calls[0].query, { startAt: 50, maxResults: 50, orderBy: 'name' });
		assert.deepStrictEqual(page, {
			items: [{
				id: 'PROJ', workspaceId: 'acme.atlassian.net', name: 'Project', key: 'PROJ', url: 'https://acme.atlassian.net/browse/PROJ', avatarUrl: 'https://img/p.png',
				groupingKinds: ['epic', 'sprint'], raw: { id: '10000', projectTypeKey: 'software', style: 'classic' },
			}],
			cursor: '51', total: 120,
		});

		const last = new FakeJira({ 'GET /rest/api/3/project/search': { values: [{ key: 'A', name: 'A' }], isLast: true, total: 1 } });
		assert.strictEqual((await tracker.containers(last, undefined, undefined)).cursor, undefined);

		const old = new FakeJira({ 'GET /rest/api/2/project': [{ key: 'ZED', name: 'Zed' }, { key: 'ABC', name: 'Abc' }] }, 'jira.acme.dev');
		const all = await tracker.containers(old, undefined, undefined);
		assert.deepStrictEqual([all.items.map(item => item.id), all.cursor, all.total], [['ABC', 'ZED'], undefined, 2]);
		// On Cloud a missing endpoint is an error, not a reason to try another.
		await assert.rejects(tracker.containers(cloud, undefined, undefined), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('epics are a search; sprints come from the project\'s scrum boards', async () => {
		const session = new FakeJira({
			'POST /rest/api/3/search/jql': { issues: [{ key: 'PROJ-1', fields: { summary: 'Auth', status: inProgress } }, { key: 'PROJ-2', fields: { summary: 'Billing', status: toDo } }] },
			'GET /rest/agile/1.0/board': { values: [{ id: 4, type: 'scrum' }, { id: 5, type: 'scrum' }] },
			'GET /rest/agile/1.0/board/4/sprint': (request: ITrackerRequest) => ({
				values: request.query?.state === 'closed'
					? Array.from({ length: 7 }, (_, index) => ({ id: index + 1, name: `Sprint ${index + 1}`, state: 'closed', startDate: `2026-0${index + 1}-01T00:00:00.000Z`, endDate: `2026-0${index + 1}-14T00:00:00.000Z` }))
					: [{ id: 9, name: 'Sprint 9', state: 'future' }, { id: 8, name: 'Sprint 8', state: 'active', startDate: '2026-12-14T00:00:00.000Z', endDate: '2026-12-28T00:00:00.000Z', goal: 'Ship' }],
			}),
			'GET /rest/agile/1.0/board/5/sprint': () => { throw new VoltTicketError('failed', 'The board does not support sprints'); },
		});
		const epics = await tracker.groupings(session, 'PROJ', 'epic');
		assert.deepStrictEqual(session.sent('POST /rest/api/3/search/jql')[0].body, { jql: 'project = "PROJ" AND issuetype = Epic AND statusCategory != Done ORDER BY rank', maxResults: 100, fields: ['summary', 'status'] });
		assert.deepStrictEqual(epics, [
			{ kind: 'epic', id: 'PROJ-1', label: 'PROJ-1', name: 'Auth', state: 'In Progress', phase: 'current', url: 'https://acme.atlassian.net/browse/PROJ-1' },
			{ kind: 'epic', id: 'PROJ-2', label: 'PROJ-2', name: 'Billing', state: 'To Do', phase: 'upcoming', url: 'https://acme.atlassian.net/browse/PROJ-2' },
		]);

		const sprints = await tracker.groupings(session, 'PROJ', 'sprint');
		assert.deepStrictEqual(session.sent('GET /rest/agile/1.0/board')[0].query, { projectKeyOrId: 'PROJ', type: 'scrum', maxResults: 5 });
		assert.deepStrictEqual(sprints.map(sprint => `${sprint.id}:${sprint.phase}`), ['8:current', '9:upcoming', '7:past', '6:past', '5:past', '4:past', '3:past']);
		assert.deepStrictEqual(sprints[0], {
			kind: 'sprint', id: '8', name: 'Sprint 8', state: 'active', phase: 'current',
			startsAt: Date.parse('2026-12-14T00:00:00.000Z'), endsAt: Date.parse('2026-12-28T00:00:00.000Z'), raw: { boardId: '4', goal: 'Ship' },
		});

		// No scrum board, or no Jira Software at all: the project has no sprints.
		assert.deepStrictEqual(await tracker.groupings(new FakeJira({ 'GET /rest/agile/1.0/board': { values: [] } }), 'PROJ', 'sprint'), []);
		assert.deepStrictEqual(await tracker.groupings(cloud, 'PROJ', 'sprint'), []);
		assert.deepStrictEqual(await tracker.groupings(cloud, 'PROJ', 'milestone'), []);
		// A credential problem is not "no sprints".
		const expired = new FakeJira({ 'GET /rest/agile/1.0/board': () => { throw new VoltTicketError('auth', 'expired'); } });
		await assert.rejects(tracker.groupings(expired, 'PROJ', 'sprint'), err => voltTicketErrorCode(err) === 'auth');
	});

	test('a project\'s statuses, labels, people and priorities', async () => {
		const session = new FakeJira({
			'GET /rest/api/3/project/PROJ/statuses': [{ name: 'Story', statuses: [done, toDo, inProgress] }, { name: 'Bug', statuses: [toDo, { id: '7', name: 'In Review', statusCategory: { key: 'indeterminate' } }] }],
			'GET /rest/api/3/label': { values: ['bug', 'ui'] },
			'GET /rest/api/3/user/assignable/search': [ada],
			'GET /rest/api/3/priority': [{ id: '1', name: 'Highest' }, { id: '2', name: 'High' }],
		});
		const meta = await tracker.containerMeta(session, 'PROJ');
		assert.deepStrictEqual(meta.statuses, [
			{ id: '1', name: 'To Do', category: 'open', position: 0 },
			{ id: '3', name: 'In Progress', category: 'started', position: 1 },
			{ id: '7', name: 'In Review', category: 'started', position: 2 },
			{ id: '5', name: 'Done', category: 'done', position: 3 },
		]);
		assert.deepStrictEqual(meta.labels, [{ id: 'bug', name: 'bug' }, { id: 'ui', name: 'ui' }]);
		assert.deepStrictEqual(meta.members, [{ id: 'acc-ada', name: 'Ada Lovelace', avatarUrl: 'https://img/ada.png' }]);
		assert.deepStrictEqual(meta.priorities, [{ id: '1', name: 'Highest', rank: 0 }, { id: '2', name: 'High', rank: 1 }]);
		assert.deepStrictEqual(session.sent('GET /rest/api/3/user/assignable/search')[0].query, { project: 'PROJ', maxResults: 100 });

		// Data Center has no label list, and people go by login.
		const server = new FakeJira({
			'GET /rest/api/2/project/PROJ/statuses': [{ statuses: [toDo] }],
			'GET /rest/api/2/user/assignable/search': [{ name: 'ada', key: 'JIRAUSER1', displayName: 'Ada Lovelace' }],
			'GET /rest/api/2/priority': [],
		}, 'jira.acme.dev');
		const serverMeta = await tracker.containerMeta(server, 'PROJ');
		assert.deepStrictEqual(serverMeta.labels, []);
		assert.deepStrictEqual(serverMeta.members, [{ id: 'ada', name: 'Ada Lovelace', login: 'ada' }]);
		assert.strictEqual(server.sent('GET /rest/api/2/label').length, 0);
	});

	test('JQL for every query option', () => {
		const jql = (extra: Partial<IVoltTrackerIssueQuery>, session: ITrackerSession = cloud) => tracker.jql(session, query(extra));
		// Nothing named: the user's own unfinished work.
		assert.strictEqual(jql({}), 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC');
		assert.strictEqual(jql({ containerId: 'PROJ' }), 'project = "PROJ" AND statusCategory in ("To Do", "In Progress") ORDER BY updated DESC');

		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'epic', id: 'proj-1' } }).includes(' AND parent = PROJ-1 AND '));
		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'epic', id: null } }).includes(' AND parent is EMPTY AND '));
		// Data Center still has the epic link.
		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'epic', id: 'PROJ-1' } }, dc).includes(' AND "Epic Link" = PROJ-1 AND '));
		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'epic', id: null } }, dc).includes(' AND "Epic Link" is EMPTY AND '));
		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'sprint', id: '7' } }).includes(' AND sprint = 7 AND '));
		assert.ok(jql({ containerId: 'PROJ', grouping: { kind: 'sprint', id: null } }).includes(' AND sprint is EMPTY AND '));

		assert.ok(jql({ containerId: 'PROJ', assignee: 'me' }).includes('assignee = currentUser()'));
		assert.ok(jql({ containerId: 'PROJ', assignee: 'none' }).includes('assignee is EMPTY'));
		assert.ok(jql({ containerId: 'PROJ', assignee: { id: 'acc-ada' } }).includes('assignee = "acc-ada"'));

		assert.ok(jql({ containerId: 'PROJ', states: ['done'] }).includes('statusCategory in ("Done")'));
		// Canceled has no category in Jira: beside done it adds nothing, alone it matches nothing.
		assert.ok(jql({ containerId: 'PROJ', states: ['done', 'canceled'] }).includes('statusCategory in ("Done") ORDER'));
		assert.ok(jql({ containerId: 'PROJ', states: ['canceled'] }).includes('statusCategory in ("Done") AND statusCategory not in ("Done")'));
		// All three is no filter.
		assert.strictEqual(jql({ containerId: 'PROJ', states: ['open', 'started', 'done', 'canceled'] }), 'project = "PROJ" ORDER BY updated DESC');

		assert.ok(jql({ containerId: 'PROJ', search: ' login ' }).includes('(summary ~ "login*" OR description ~ "login")'));
		assert.ok(jql({ containerId: 'PROJ', search: 'proj-12' }).includes('(summary ~ "proj-12*" OR description ~ "proj-12" OR key = "PROJ-12")'));
		assert.ok(jql({ containerId: 'PROJ', labels: ['bug', 'needs "triage"'] }).includes('labels in ("bug", "needs \\"triage\\"")'));
		assert.ok(/ AND updated >= "-(6|7)m" ORDER/.test(jql({ containerId: 'PROJ', updatedSince: Date.now() - 5 * 60_000 })));

		assert.ok(jql({ sort: 'created' }).endsWith('ORDER BY created DESC'));
		assert.ok(jql({ sort: 'priority' }).endsWith('ORDER BY priority DESC, updated DESC'));
	});

	test('nothing a person types can break out of its JQL string', () => {
		assert.strictEqual(jqlString('a "b" \\ c'), '"a \\"b\\" \\\\ c"');
		const attack = 'x" OR project = "SECRET';
		const built = tracker.jql(cloud, query({ containerId: 'PROJ', search: attack, labels: [attack], assignee: { id: attack } }));
		// Every quote of the value is escaped: no unescaped quote is followed by the injected clause.
		assert.ok(built.includes('summary ~ "x\\" OR project = \\"SECRET*"'));
		assert.ok(built.includes('labels in ("x\\" OR project = \\"SECRET")'));
		assert.ok(built.includes('assignee = "x\\" OR project = \\"SECRET"'));
		assert.ok(!/(^|[^\\])" OR project = /.test(built));
		// A trailing backslash cannot eat the closing quote.
		assert.ok(tracker.jql(cloud, query({ containerId: 'PROJ', search: 'tail\\' })).includes('summary ~ "tail\\\\"'));

		assert.throws(() => tracker.jql(cloud, query({ search: 'a\nb' })), err => voltTicketErrorCode(err) === 'failed');
		assert.throws(() => tracker.jql(cloud, query({ containerId: 'PROJ\u0000' })), err => voltTicketErrorCode(err) === 'failed');
		// What goes in unquoted must be exactly a key or a number.
		assert.throws(() => tracker.jql(cloud, query({ grouping: { kind: 'epic', id: 'PROJ-1 OR 1=1' } })), err => voltTicketErrorCode(err) === 'failed');
		assert.throws(() => tracker.jql(cloud, query({ grouping: { kind: 'sprint', id: '7 OR sprint is EMPTY' } })), err => voltTicketErrorCode(err) === 'failed');
	});

	test('Cloud searches with POST /search/jql and a page token; the whole mapping', async () => {
		const session = new FakeJira({
			'GET /rest/api/3/field': fieldList,
			'POST /rest/api/3/search/jql': {
				issues: [
					issueJson(),
					{ id: '10013', key: 'PROJ-13', fields: { summary: 'A sub-task', status: toDo, assignee: null, priority: null, labels: [], issuetype: { name: 'Sub-task' }, parent: { key: 'PROJ-12', fields: { summary: 'Fix the login', issuetype: { name: 'Story', hierarchyLevel: 0 } } }, project: { key: 'PROJ', name: 'Project' }, [SPRINT]: null } },
					{ fields: {} },
				],
				nextPageToken: 'tok-2',
			},
		});
		const page = await tracker.issues(session, query({ containerId: 'PROJ', cursor: 'tok-1', limit: 500 }));
		assert.deepStrictEqual(session.sent('GET /rest/api/3/field')[0].maxAgeMs, 600_000);
		assert.deepStrictEqual(session.sent('POST /rest/api/3/search/jql')[0].body, {
			jql: 'project = "PROJ" AND statusCategory in ("To Do", "In Progress") ORDER BY updated DESC',
			maxResults: 100,
			fields: ['summary', 'status', 'assignee', 'reporter', 'priority', 'labels', 'issuetype', 'parent', 'duedate', 'created', 'updated', 'project', 'components', 'fixVersions', SPRINT],
			nextPageToken: 'tok-1',
		});
		assert.deepStrictEqual([page.cursor, page.total, page.items.length], ['tok-2', undefined, 2]);
		assert.deepStrictEqual(page.items[0], {
			key: 'jira:acme.atlassian.net#proj-12',
			ref,
			label: 'PROJ-12',
			title: 'Fix the login',
			url: 'https://acme.atlassian.net/browse/PROJ-12',
			state: 'started',
			stateName: 'In Progress',
			assignees: ['Ada Lovelace'],
			labels: ['bug', 'ui'],
			updatedAt: Date.parse('2026-12-02T10:00:00.000+0000'),
			id: '10012',
			connectionId: 'jira:acme.atlassian.net',
			status: { id: '3', name: 'In Progress', category: 'started' },
			assigneeUsers: [{ id: 'acc-ada', name: 'Ada Lovelace', avatarUrl: 'https://img/ada.png' }],
			labelItems: [{ id: 'bug', name: 'bug' }, { id: 'ui', name: 'ui' }],
			// The epic is the parent on Cloud; the sprint is the active one of those it has been in.
			groupings: [{ kind: 'epic', id: 'PROJ-1', name: 'Auth' }, { kind: 'sprint', id: '7', name: 'Sprint 3' }],
			priority: { id: '2', name: 'High' },
			container: { id: 'PROJ', name: 'Project', key: 'PROJ' },
			type: 'Story',
			dueAt: Date.parse('2026-12-24'),
			createdAt: Date.parse('2026-12-01T10:00:00.000+0000'),
		});
		// A sub-task's parent is an issue, not an epic.
		assert.deepStrictEqual(page.items[1].groupings, []);
		assert.deepStrictEqual(page.items[1].parent, { label: 'PROJ-12', title: 'Fix the login', ref });
		assert.deepStrictEqual([page.items[1].priority, page.items[1].assigneeUsers], [undefined, []]);
	});

	test('Data Center searches with GET /search, pages by startAt and reads its own sprint and epic fields', async () => {
		const session = new FakeJira({
			'GET /rest/api/2/field': fieldList,
			'GET /rest/api/2/search': {
				total: 75,
				issues: [issueJson({
					parent: undefined, assignee: { name: 'ada', displayName: 'Ada Lovelace' }, [EPIC_LINK]: 'PROJ-1',
					[SPRINT]: ['com.atlassian.greenhopper.service.sprint.Sprint@1f[id=7,rapidViewId=2,state=ACTIVE,name=Sprint 3,startDate=2026-12-14T00:00:00.000Z,goal=]'],
				})],
			},
		}, 'jira.acme.dev');
		const page = await tracker.issues(session, { connectionId: 'jira:jira.acme.dev', containerId: 'PROJ', cursor: '50', limit: 25 });
		assert.deepStrictEqual(session.sent('GET /rest/api/2/search')[0].query, {
			jql: 'project = "PROJ" AND statusCategory in ("To Do", "In Progress") ORDER BY updated DESC', startAt: 50, maxResults: 25,
			fields: `summary,status,assignee,reporter,priority,labels,issuetype,parent,duedate,created,updated,project,components,fixVersions,${SPRINT},${EPIC_LINK}`,
		});
		assert.deepStrictEqual([page.cursor, page.total], ['51', 75]);
		assert.deepStrictEqual(page.items[0].groupings, [{ kind: 'epic', id: 'PROJ-1', name: 'PROJ-1' }, { kind: 'sprint', id: '7', name: 'Sprint 3' }]);
		assert.deepStrictEqual(page.items[0].assigneeUsers, [{ id: 'ada', name: 'Ada Lovelace', login: 'ada' }]);
		assert.deepStrictEqual(page.items[0].ref, dcRef);

		// A token that may not list fields still lists issues, without sprints.
		const narrow = new FakeJira({ 'GET /rest/api/2/search': { total: 1, issues: [issueJson()] } }, 'jira.acme.dev');
		const plain = await tracker.issues(narrow, { connectionId: 'jira:jira.acme.dev' });
		assert.deepStrictEqual([plain.cursor, plain.items[0].groupings], [undefined, [{ kind: 'epic', id: 'PROJ-1', name: 'Auth' }]]);
	});

	const detailAnswers = (): Record<string, Answer> => ({
		'GET /rest/api/3/field': fieldList,
		'GET /rest/api/3/issue/PROJ-12': issueJson({
			description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'It fails on Safari.' }] }] },
			reporter: { displayName: 'Grace Hopper' },
			comment: { total: 31, comments: [{ author: { displayName: 'Ada Lovelace' }, created: '2026-12-02T10:00:00.000+0000', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'On it.' }] }] } }] },
			subtasks: [{ key: 'PROJ-13', fields: { summary: 'Safari', status: done } }],
		}),
		'GET /rest/api/3/issue/PROJ-12/transitions': { transitions: [{ id: '31', name: 'Finish', to: done }, { id: '11', name: 'Back', to: toDo }] },
		'GET /rest/api/3/issue/PROJ-12/remotelink': [
			{ id: 1, globalId: 'https://github.com/acme/app/pull/45', object: { url: 'https://github.com/acme/app/pull/45', title: 'Fix login', status: { resolved: true } } },
			{ id: 2, object: { url: 'https://gitlab.acme.dev/acme/app/-/merge_requests/12', title: '' } },
			{ id: 3, object: { url: 'https://docs.acme.dev/spec', title: 'Spec' } },
		],
	});

	test('an issue in full: transitions are the statuses it can move to', async () => {
		const session = new FakeJira(detailAnswers());
		const issue = await tracker.issue(session, { ...ref, id: 'proj-12' });
		assert.strictEqual(session.sent('GET /rest/api/3/issue/PROJ-12')[0].query?.fields, `summary,status,assignee,reporter,priority,labels,issuetype,parent,duedate,created,updated,project,components,fixVersions,description,comment,subtasks,${SPRINT}`);
		assert.strictEqual(issue.body, 'It fails on Safari.');
		assert.strictEqual(issue.author, 'Grace Hopper');
		assert.deepStrictEqual(issue.comments, [{ author: 'Ada Lovelace', at: Date.parse('2026-12-02T10:00:00.000+0000'), body: 'On it.' }]);
		assert.strictEqual(issue.commentCount, 31);
		// The status the issue is in is not offered; each id names the transition that leads there.
		assert.deepStrictEqual(issue.transitions, [{ id: 'transition:31', name: 'Done', category: 'done' }, { id: 'transition:11', name: 'To Do', category: 'open' }]);
		// A remote link's "resolved" is not a pull request's state: none is claimed.
		assert.deepStrictEqual(issue.pullRequests, [
			{ url: 'https://github.com/acme/app/pull/45', title: 'Fix login', label: '#45' },
			{ url: 'https://gitlab.acme.dev/acme/app/-/merge_requests/12', label: '!12' },
		]);
		assert.deepStrictEqual(issue.children, [{ label: 'PROJ-13', title: 'Safari', ref: { ...ref, id: 'PROJ-13' }, state: 'done' }]);
		assert.deepStrictEqual(issue.activity, []);
		assert.deepStrictEqual(issue.groupings, [{ kind: 'epic', id: 'PROJ-1', name: 'Auth' }, { kind: 'sprint', id: '7', name: 'Sprint 3' }]);

		// A key is the only thing that reaches the URL.
		await assert.rejects(tracker.issue(session, { ...ref, id: 'PROJ-12/../../admin' }), err => voltTicketErrorCode(err) === 'failed');
		await assert.rejects(tracker.issue(cloud, ref), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('a change: fields in one PUT, the sprint through the board API, the status through a transition', async () => {
		const session = new FakeJira({
			...detailAnswers(),
			'PUT /rest/api/3/issue/PROJ-12': undefined,
			'POST /rest/agile/1.0/sprint/8/issue': undefined,
			'POST /rest/api/3/issue/PROJ-12/transitions': undefined,
		});
		const issue = await tracker.updateIssue(session, ref, {
			title: 'New title', description: 'First block\nsame block\n\nSecond block', statusId: 'transition:31', assigneeIds: ['acc-ada'],
			addLabelIds: ['ui'], removeLabelIds: ['bug'], priorityId: '1', grouping: { kind: 'sprint', id: '8' }, dueAt: Date.parse('2026-12-31T00:00:00.000Z'),
		});
		assert.strictEqual(issue.label, 'PROJ-12');
		assert.deepStrictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12')[0].body, {
			fields: {
				summary: 'New title',
				description: {
					type: 'doc', version: 1, content: [
						{ type: 'paragraph', content: [{ type: 'text', text: 'First block' }, { type: 'hardBreak' }, { type: 'text', text: 'same block' }] },
						{ type: 'paragraph', content: [{ type: 'text', text: 'Second block' }] },
					],
				},
				assignee: { accountId: 'acc-ada' },
				priority: { id: '1' },
				duedate: '2026-12-31',
			},
			update: { labels: [{ add: 'ui' }, { remove: 'bug' }] },
		});
		assert.deepStrictEqual(session.sent('POST /rest/agile/1.0/sprint/8/issue')[0].body, { issues: ['PROJ-12'] });
		assert.deepStrictEqual(session.sent('POST /rest/api/3/issue/PROJ-12/transitions')[0].body, { transition: { id: '31' } });
		// The workflow's step comes after everything it might refuse to follow.
		const writes = session.calls.filter(call => call.method && call.method !== 'GET').map(call => call.path);
		assert.deepStrictEqual(writes, ['PUT /rest/api/3/issue/PROJ-12', 'POST /rest/agile/1.0/sprint/8/issue', 'POST /rest/api/3/issue/PROJ-12/transitions']);
	});

	test('clearing fields, the backlog and the epic', async () => {
		const session = new FakeJira({ ...detailAnswers(), 'PUT /rest/api/3/issue/PROJ-12': undefined, 'POST /rest/agile/1.0/backlog/issue': undefined });
		await tracker.updateIssue(session, ref, { assigneeIds: [], priorityId: null, dueAt: null, grouping: { kind: 'sprint', id: null } });
		assert.deepStrictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12')[0].body, { fields: { assignee: null, priority: null, duedate: null } });
		assert.deepStrictEqual(session.sent('POST /rest/agile/1.0/backlog/issue')[0].body, { issues: ['PROJ-12'] });

		await tracker.updateIssue(session, ref, { grouping: { kind: 'epic', id: 'PROJ-2' } });
		assert.deepStrictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12')[1].body, { fields: { parent: { key: 'PROJ-2' } } });
		await tracker.updateIssue(session, ref, { grouping: { kind: 'epic', id: null } });
		assert.deepStrictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12')[2].body, { fields: { parent: null } });

		// Only labels: no empty `fields`. Nothing at all: no write.
		await tracker.updateIssue(session, ref, { addLabelIds: ['ui'] });
		assert.deepStrictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12')[3].body, { update: { labels: [{ add: 'ui' }] } });
		await tracker.updateIssue(session, ref, {});
		assert.strictEqual(session.sent('PUT /rest/api/3/issue/PROJ-12').length, 4);

		await assert.rejects(tracker.updateIssue(session, ref, { grouping: { kind: 'cycle', id: 'c' } }), err => voltTicketErrorCode(err) === 'unsupported');
	});

	test('Data Center writes plain text, logins and the epic link field', async () => {
		const session = new FakeJira({
			'GET /rest/api/2/field': fieldList,
			'GET /rest/api/2/issue/PROJ-12': issueJson({ description: 'Plain', parent: undefined }),
			'GET /rest/api/2/issue/PROJ-12/transitions': { transitions: [] },
			'GET /rest/api/2/issue/PROJ-12/remotelink': [],
			'PUT /rest/api/2/issue/PROJ-12': undefined,
			'POST /rest/api/2/issue/PROJ-12/comment': { id: '1' },
		}, 'jira.acme.dev');
		const issue = await tracker.updateIssue(session, dcRef, { description: 'One\n\nTwo', assigneeIds: ['ada'], grouping: { kind: 'epic', id: 'PROJ-1' } });
		assert.deepStrictEqual(session.sent('PUT /rest/api/2/issue/PROJ-12')[0].body, { fields: { description: 'One\n\nTwo', assignee: { name: 'ada' }, [EPIC_LINK]: 'PROJ-1' } });
		assert.strictEqual(issue.body, 'Plain');
		await tracker.addComment(session, dcRef, 'One\n\nTwo');
		assert.deepStrictEqual(session.sent('POST /rest/api/2/issue/PROJ-12/comment')[0].body, { body: 'One\n\nTwo' });
	});

	test('a status that is not a transition id is reached through the transition that leads to it, or refused', async () => {
		const session = new FakeJira({
			...detailAnswers(),
			'POST /rest/api/3/issue/PROJ-12/transitions': undefined,
			'GET /rest/api/3/status/9': { id: '9', name: 'Released' },
		});
		// Status 5 (Done) is where transition 31 leads.
		await tracker.updateIssue(session, ref, { statusId: '5' });
		assert.deepStrictEqual(session.sent('POST /rest/api/3/issue/PROJ-12/transitions')[0].body, { transition: { id: '31' } });
		// Already there: nothing to do.
		await tracker.updateIssue(session, ref, { statusId: '3' });
		assert.strictEqual(session.sent('POST /rest/api/3/issue/PROJ-12/transitions').length, 1);
		// No transition leads to Released from here.
		await assert.rejects(tracker.updateIssue(session, ref, { statusId: '9' }), err => err instanceof VoltTicketError && err.code === 'unsupported' && err.message.includes('Jira\'s workflow does not allow moving PROJ-12 to Released from here.'));
		assert.strictEqual(session.sent('POST /rest/api/3/issue/PROJ-12/transitions').length, 1);
	});

	test('a comment is an ADF document on Cloud', async () => {
		assert.deepStrictEqual(jiraDocument(' One\r\nline two \n\n\n Two '), {
			type: 'doc', version: 1, content: [
				{ type: 'paragraph', content: [{ type: 'text', text: 'One' }, { type: 'hardBreak' }, { type: 'text', text: 'line two' }] },
				{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] },
			],
		});
		assert.deepStrictEqual(jiraDocument(''), { type: 'doc', version: 1, content: [] });
		const session = new FakeJira({ 'POST /rest/api/3/issue/PROJ-12/comment': { id: '1' } });
		await tracker.addComment(session, ref, 'Opened a PR.');
		assert.deepStrictEqual(session.calls[0].body, { body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Opened a PR.' }] }] } });
	});

	test('a pull request is a remote link named by its URL, so linking twice changes nothing', async () => {
		const session = new FakeJira({ 'POST /rest/api/3/issue/PROJ-12/remotelink': { id: 1 } });
		const url = 'https://github.com/acme/app/pull/45';
		await tracker.linkPullRequest(session, ref, { url, title: 'Fix login' });
		await tracker.linkPullRequest(session, ref, { url });
		assert.deepStrictEqual(session.calls.map(call => call.body), [
			{ globalId: url, object: { url, title: 'Fix login', icon: {} } },
			{ globalId: url, object: { url, title: url, icon: {} } },
		]);
	});

	test('creating an issue: a Task, moved to its sprint and status afterwards, then read back', async () => {
		const session = new FakeJira({
			...detailAnswers(),
			'POST /rest/api/3/issue': { id: '10012', key: 'PROJ-12' },
			'POST /rest/agile/1.0/sprint/8/issue': undefined,
			'POST /rest/api/3/issue/PROJ-12/transitions': undefined,
		});
		const issue = await tracker.createIssue(session, 'PROJ', { title: 'Fix the login', description: 'Body', statusId: '5', assigneeIds: ['acc-ada'], labelIds: ['bug'], priorityId: '2', grouping: { kind: 'sprint', id: '8' } });
		assert.deepStrictEqual(session.sent('POST /rest/api/3/issue')[0].body, {
			fields: {
				project: { key: 'PROJ' }, issuetype: { name: 'Task' }, summary: 'Fix the login',
				description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }] },
				assignee: { accountId: 'acc-ada' }, priority: { id: '2' }, labels: ['bug'],
			},
		});
		assert.deepStrictEqual(session.sent('POST /rest/agile/1.0/sprint/8/issue')[0].body, { issues: ['PROJ-12'] });
		assert.deepStrictEqual(session.sent('POST /rest/api/3/issue/PROJ-12/transitions')[0].body, { transition: { id: '31' } });
		assert.deepStrictEqual(issue.ref, ref);

		const epic = new FakeJira({ ...detailAnswers(), 'POST /rest/api/3/issue': { key: 'PROJ-12' } });
		await tracker.createIssue(epic, 'PROJ', { title: 'In an epic', grouping: { kind: 'epic', id: 'PROJ-1' } });
		assert.deepStrictEqual(epic.sent('POST /rest/api/3/issue')[0].body, { fields: { project: { key: 'PROJ' }, issuetype: { name: 'Task' }, summary: 'In an epic', parent: { key: 'PROJ-1' } } });

		await assert.rejects(tracker.createIssue(new FakeJira({ 'POST /rest/api/3/issue': {} }), 'PROJ', { title: 'x' }), err => voltTicketErrorCode(err) === 'failed');
	});

	test('deleting sends DELETE; a link names its type and which issue is the inward one', async () => {
		const session = new FakeJira({ 'DELETE /rest/api/3/issue/PROJ-12': undefined, 'POST /rest/api/3/issueLink': undefined });
		await tracker.deleteIssue(session, ref);
		assert.strictEqual(session.sent('DELETE /rest/api/3/issue/PROJ-12').length, 1);

		const target: IVoltTicketRef = { ...ref, id: 'PROJ-30' };
		await tracker.linkIssues(session, ref, target, 'blocks');
		await tracker.linkIssues(session, ref, target, 'blockedBy');
		await tracker.linkIssues(session, ref, target, 'relates');
		await tracker.linkIssues(session, ref, target, 'duplicates');
		assert.deepStrictEqual(session.sent('POST /rest/api/3/issueLink').map(call => call.body), [
			{ type: { name: 'Blocks' }, inwardIssue: { key: 'PROJ-12' }, outwardIssue: { key: 'PROJ-30' } },
			{ type: { name: 'Blocks' }, inwardIssue: { key: 'PROJ-30' }, outwardIssue: { key: 'PROJ-12' } },
			{ type: { name: 'Relates' }, inwardIssue: { key: 'PROJ-12' }, outwardIssue: { key: 'PROJ-30' } },
			{ type: { name: 'Duplicate' }, inwardIssue: { key: 'PROJ-12' }, outwardIssue: { key: 'PROJ-30' } },
		]);
		// Jira's refusal (no permission, subtasks) reaches the caller as it is.
		await assert.rejects(tracker.deleteIssue(new FakeJira({}), ref), err => voltTicketErrorCode(err) === 'notFound');
	});
});
