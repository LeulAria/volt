/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IVoltTicketRef, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueQuery } from '../../common/voltTrackers.js';
import { LinearTracker } from '../../node/trackers/linearTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';

interface ICall {
	readonly query: string;
	readonly variables: Record<string, unknown>;
}

type Answer = unknown | ((variables: Record<string, unknown>) => unknown);

/** Answers a GraphQL call by the first key found in its query, and keeps what was sent. */
class FakeLinear implements ITrackerSession {
	readonly connectionId = 'linear:linear.app';
	readonly host = 'linear.app';
	readonly apiBase = 'https://api.linear.app/graphql';
	readonly calls: ICall[] = [];

	constructor(private readonly answers: Record<string, Answer>) { }

	async request<T>(_request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		throw new Error('Linear is GraphQL only');
	}

	async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
		this.calls.push({ query, variables });
		for (const [key, answer] of Object.entries(this.answers)) {
			if (query.includes(key)) {
				return (typeof answer === 'function' ? answer(variables) : answer) as T;
			}
		}
		throw new Error(`no answer for ${query.slice(0, 60)}`);
	}

	sent(key: string): ICall[] {
		return this.calls.filter(call => call.query.includes(key));
	}
}

const todo = { id: 's-todo', name: 'Todo', type: 'unstarted', color: '#e2e2e2', position: 1 };
const backlog = { id: 's-backlog', name: 'Backlog', type: 'backlog', color: '#bec2c8', position: 0 };
const doing = { id: 's-doing', name: 'In Progress', type: 'started', color: '#F2C94C', position: 2 };
const review = { id: 's-review', name: 'In Review', type: 'started', color: '#0f783c', position: 3 };
const done = { id: 's-done', name: 'Done', type: 'completed', color: '#5e6ad2', position: 4 };
const duplicate = { id: 's-dup', name: 'Duplicate', type: 'duplicate', color: '#95a2b3', position: 6 };
const canceled = { id: 's-cancel', name: 'Canceled', type: 'canceled', color: '#95a2b3', position: 5 };

const ada = { id: 'u-ada', name: 'Ada Lovelace', displayName: 'ada', avatarUrl: 'https://img/ada.png' };

function issueNode(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: 'uuid-12', identifier: 'ENG-12', title: 'Fix the login', url: 'https://linear.app/acme/issue/ENG-12/fix-the-login', branchName: 'ada/eng-12-fix-the-login',
		priority: 2, priorityLabel: 'High', estimate: 3, dueDate: '2026-12-24', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z',
		state: doing, assignee: ada, labels: { nodes: [{ id: 'l-bug', name: 'Bug', color: '#EB5757' }] },
		project: { id: 'p-1', name: 'Login revamp' }, cycle: { id: 'c-7', number: 7, name: null }, parent: { identifier: 'ENG-1', title: 'Auth' },
		team: { id: 't-eng', name: 'Engineering', key: 'ENG' },
		...overrides,
	};
}

const ref: IVoltTicketRef = { provider: 'linear', host: 'linear.app', scope: 'acme', id: 'ENG-12' };

suite('Volt trackers: Linear', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const tracker = new LinearTracker();
	const query = (extra: Partial<IVoltTrackerIssueQuery> = {}): IVoltTrackerIssueQuery => ({ connectionId: 'linear:linear.app', ...extra });

	test('account, workspace and teams in Linear\'s words', async () => {
		const session = new FakeLinear({
			'viewer {': { viewer: { id: 'u-ada', name: 'Ada Lovelace', displayName: 'ada', email: 'ada@acme.dev', avatarUrl: 'https://img/ada.png' } },
			'teams(': {
				organization: { id: 'org-1', urlKey: 'acme' },
				teams: {
					nodes: [
						{ id: 't-eng', name: 'Engineering', key: 'ENG', description: 'Builds it', icon: 'Robot', color: '#5E6AD2', cyclesEnabled: true },
						{ id: 't-ops', name: 'Ops', key: 'OPS', description: null, icon: null, color: null, cyclesEnabled: false },
					],
					pageInfo: { hasNextPage: true, endCursor: 'cur-2' },
				},
			},
			'organization {': { organization: { id: 'org-1', name: 'Acme', urlKey: 'acme', logoUrl: 'https://img/acme.png' } },
		});
		assert.deepStrictEqual(await tracker.account(session), { id: 'u-ada', name: 'Ada Lovelace', login: 'ada', email: 'ada@acme.dev', avatarUrl: 'https://img/ada.png' });
		assert.deepStrictEqual(await tracker.workspaces(session), [{ id: 'org-1', name: 'Acme', url: 'https://linear.app/acme', avatarUrl: 'https://img/acme.png', raw: { urlKey: 'acme' } }]);

		const page = await tracker.containers(session, undefined, 'cur-1');
		assert.strictEqual(session.sent('teams(')[0].variables.after, 'cur-1');
		assert.strictEqual(page.cursor, 'cur-2');
		assert.deepStrictEqual(page.items[0], {
			id: 't-eng', workspaceId: 'org-1', name: 'Engineering', key: 'ENG', url: 'https://linear.app/acme/team/ENG', description: 'Builds it',
			groupingKinds: ['project', 'cycle'], raw: { icon: 'Robot', color: '#5e6ad2' },
		});
		// A team that turned cycles off has none to offer.
		assert.deepStrictEqual(page.items[1].groupingKinds, ['project']);
	});

	test('an account Linear does not name is a bad credential', async () => {
		const session = new FakeLinear({ 'viewer {': { viewer: null } });
		await assert.rejects(tracker.account(session), err => voltTicketErrorCode(err) === 'auth');
	});

	test('cycles: current, upcoming, then the five newest past', async () => {
		const dayMs = 24 * 60 * 60 * 1000;
		const at = (days: number) => new Date(Date.now() + days * dayMs).toISOString();
		const past = Array.from({ length: 7 }, (_, index) => ({ id: `c-${index + 1}`, number: index + 1, name: null, startsAt: at(-100 + index * 10), endsAt: at(-91 + index * 10), progress: 1, completedAt: at(-91 + index * 10) }));
		const session = new FakeLinear({
			'cycles(': {
				team: {
					cycles: {
						nodes: [
							{ id: 'c-10', number: 10, name: 'Launch', startsAt: at(20), endsAt: at(34), progress: 0, completedAt: null },
							...past,
							{ id: 'c-8', number: 8, name: null, startsAt: at(-5), endsAt: at(9), progress: 0.4, completedAt: null },
							{ id: 'c-9', number: 9, name: null, startsAt: at(9), endsAt: at(20), progress: 0, completedAt: null },
						],
					},
					activeCycle: { id: 'c-8' },
				},
			},
		});
		const cycles = await tracker.groupings(session, 't-eng', 'cycle');
		assert.deepStrictEqual(session.sent('cycles(')[0].variables, { id: 't-eng' });
		assert.deepStrictEqual(cycles.map(cycle => `${cycle.id}:${cycle.phase}`), ['c-8:current', 'c-9:upcoming', 'c-10:upcoming', 'c-7:past', 'c-6:past', 'c-5:past', 'c-4:past', 'c-3:past']);
		assert.strictEqual(cycles[0].name, 'Cycle 8');
		assert.strictEqual(cycles[0].progress, 0.4);
		assert.strictEqual(cycles[2].name, 'Launch');
		assert.strictEqual(cycles[2].label, 'Cycle 10');
		assert.deepStrictEqual(await tracker.groupings(session, 't-eng', 'milestone'), []);
	});

	test('projects keep their own status and say where they stand', async () => {
		const session = new FakeLinear({
			'projects(': {
				team: {
					projects: {
						nodes: [
							{ id: 'p-1', name: 'Login revamp', state: 'started', progress: 0.5, startDate: '2026-11-01', targetDate: '2027-01-15', url: 'https://linear.app/acme/project/login-1' },
							{ id: 'p-2', name: 'Billing', state: 'planned', progress: 0, startDate: null, targetDate: null, url: 'https://linear.app/acme/project/billing-2' },
							{ id: 'p-3', name: 'Old', state: 'canceled', progress: 0.1 },
							{ id: 'p-4', name: 'Parked', state: 'paused', progress: 0.2 },
						],
					},
				},
			},
		});
		const projects = await tracker.groupings(session, 't-eng', 'project');
		assert.deepStrictEqual(projects.map(project => [project.id, project.state, project.phase]), [['p-1', 'started', 'current'], ['p-2', 'planned', 'upcoming'], ['p-3', 'canceled', 'past'], ['p-4', 'paused', undefined]]);
		assert.deepStrictEqual(projects[0], {
			kind: 'project', id: 'p-1', name: 'Login revamp', state: 'started', phase: 'current',
			startsAt: Date.parse('2026-11-01'), endsAt: Date.parse('2027-01-15'), progress: 0.5, url: 'https://linear.app/acme/project/login-1',
		});
	});

	test('a team\'s states in board order, its and the workspace\'s labels, Linear\'s priorities', async () => {
		const session = new FakeLinear({
			'states {': {
				team: {
					states: { nodes: [done, canceled, review, doing, todo, duplicate, backlog] },
					labels: { nodes: [{ id: 'l-ui', name: 'UI', color: '#4EA7FC' }] },
					members: { nodes: [ada, { id: '', name: 'ghost' }] },
				},
				issueLabels: { nodes: [{ id: 'l-bug', name: 'Bug', color: '#EB5757' }, { id: 'l-ui', name: 'UI', color: '#4EA7FC' }] },
			},
		});
		const meta = await tracker.containerMeta(session, 't-eng');
		assert.ok(session.sent('states {')[0].query.includes('issueLabels(first: 100, filter: { team: { null: true } })'));
		assert.deepStrictEqual(meta.statuses.map(status => `${status.name}:${status.category}`), ['Backlog:open', 'Todo:open', 'In Progress:started', 'In Review:started', 'Done:done', 'Canceled:canceled', 'Duplicate:canceled']);
		assert.deepStrictEqual(meta.statuses[2], { id: 's-doing', name: 'In Progress', category: 'started', color: '#f2c94c', position: 2 });
		assert.deepStrictEqual(meta.labels, [{ id: 'l-bug', name: 'Bug', color: '#eb5757' }, { id: 'l-ui', name: 'UI', color: '#4ea7fc' }]);
		assert.deepStrictEqual(meta.members, [{ id: 'u-ada', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://img/ada.png' }]);
		assert.deepStrictEqual(meta.priorities, [
			{ id: '1', name: 'Urgent', rank: 0 }, { id: '2', name: 'High', rank: 1 }, { id: '3', name: 'Medium', rank: 2 }, { id: '4', name: 'Low', rank: 3 }, { id: '0', name: 'No priority' },
		]);
	});

	test('the filter for every query option', () => {
		// Nothing named: the user's own open and started work.
		assert.deepStrictEqual(tracker.issueFilter(query()), {
			assignee: { isMe: { eq: true } },
			state: { type: { in: ['triage', 'backlog', 'unstarted', 'started'] } },
		});
		// A team lists everyone's.
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng' })), {
			team: { id: { eq: 't-eng' } },
			state: { type: { in: ['triage', 'backlog', 'unstarted', 'started'] } },
		});
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', grouping: { kind: 'project', id: 'p-1' } })).project, { id: { eq: 'p-1' } });
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', grouping: { kind: 'project', id: null } })).project, { null: true });
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', grouping: { kind: 'cycle', id: 'c-7' } })).cycle, { id: { eq: 'c-7' } });
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', grouping: { kind: 'cycle', id: null } })).cycle, { null: true });
		// A grouping Linear does not have filters nothing.
		assert.deepStrictEqual(Object.keys(tracker.issueFilter(query({ containerId: 't-eng', grouping: { kind: 'epic', id: 'x' } }))), ['team', 'state']);

		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', assignee: 'me' })).assignee, { isMe: { eq: true } });
		assert.deepStrictEqual(tracker.issueFilter(query({ containerId: 't-eng', assignee: 'none' })).assignee, { null: true });
		assert.deepStrictEqual(tracker.issueFilter(query({ assignee: { id: 'u-ada' } })).assignee, { id: { eq: 'u-ada' } });

		assert.deepStrictEqual(tracker.issueFilter(query({ states: ['done'] })).state, { type: { in: ['completed'] } });
		assert.deepStrictEqual(tracker.issueFilter(query({ states: ['canceled', 'open'] })).state, { type: { in: ['canceled', 'duplicate', 'triage', 'backlog', 'unstarted'] } });
		assert.strictEqual(tracker.issueFilter(query({ states: [] })).state, undefined);

		assert.deepStrictEqual(tracker.issueFilter(query({ labels: ['Bug', 'UI'] })).labels, { some: { name: { in: ['Bug', 'UI'] } } });
		assert.deepStrictEqual(tracker.issueFilter(query({ updatedSince: Date.parse('2026-12-01T00:00:00.000Z') })).updatedAt, { gt: '2026-12-01T00:00:00.000Z' });

		assert.deepStrictEqual(tracker.issueFilter(query({ search: '  log "in"  ' })).or, [{ title: { containsIgnoreCase: 'log "in"' } }, { description: { containsIgnoreCase: 'log "in"' } }]);
		assert.deepStrictEqual(tracker.issueFilter(query({ search: 'eng-12' })).or, [
			{ title: { containsIgnoreCase: 'eng-12' } }, { description: { containsIgnoreCase: 'eng-12' } },
			{ number: { eq: 12 }, team: { key: { eq: 'ENG' } } },
		]);
	});

	test('issues: the whole mapping, cursors and the order', async () => {
		const session = new FakeLinear({
			'issues(': {
				issues: {
					nodes: [
						issueNode({ id: 'uuid-13', identifier: 'ENG-13', title: 'No priority', priority: 0, priorityLabel: 'No priority', state: duplicate, assignee: null, labels: { nodes: [] }, project: null, cycle: null, parent: null, estimate: null, dueDate: null }),
						issueNode({ id: 'uuid-14', identifier: 'ENG-14', title: 'Low', priority: 4, priorityLabel: 'Low' }),
						issueNode(),
						{ title: 'no identifier' },
					],
					pageInfo: { hasNextPage: true, endCursor: 'next-1' },
				},
			},
		});
		const page = await tracker.issues(session, query({ containerId: 't-eng', sort: 'priority', cursor: 'here', limit: 500 }));
		const sent = session.sent('issues(')[0];
		// The text is a variable, never part of the query.
		assert.deepStrictEqual(sent.variables, { first: 50, after: 'here', orderBy: 'updatedAt', filter: tracker.issueFilter(query({ containerId: 't-eng' })) });
		assert.ok(sent.query.includes('labels(first: 10)'));
		assert.strictEqual(page.cursor, 'next-1');
		assert.strictEqual(page.total, undefined);
		// High, low, then the one with none.
		assert.deepStrictEqual(page.items.map(issue => issue.label), ['ENG-12', 'ENG-14', 'ENG-13']);
		assert.deepStrictEqual(page.items[0], {
			key: 'linear:linear.app#eng-12',
			ref,
			label: 'ENG-12',
			title: 'Fix the login',
			url: 'https://linear.app/acme/issue/ENG-12/fix-the-login',
			state: 'started',
			stateName: 'In Progress',
			assignees: ['ada'],
			labels: ['Bug'],
			updatedAt: Date.parse('2026-12-02T10:00:00.000Z'),
			id: 'uuid-12',
			connectionId: 'linear:linear.app',
			status: { id: 's-doing', name: 'In Progress', category: 'started', color: '#f2c94c', position: 2 },
			assigneeUsers: [{ id: 'u-ada', name: 'Ada Lovelace', login: 'ada', avatarUrl: 'https://img/ada.png' }],
			labelItems: [{ id: 'l-bug', name: 'Bug', color: '#eb5757' }],
			groupings: [{ kind: 'project', id: 'p-1', name: 'Login revamp' }, { kind: 'cycle', id: 'c-7', name: 'Cycle 7' }],
			priority: { id: '2', name: 'High', rank: 1 },
			container: { id: 't-eng', name: 'Engineering', key: 'ENG' },
			parent: { label: 'ENG-1', title: 'Auth', ref: { ...ref, id: 'ENG-1' } },
			dueAt: Date.parse('2026-12-24'),
			createdAt: Date.parse('2026-12-01T10:00:00.000Z'),
			estimate: 3,
			branchName: 'ada/eng-12-fix-the-login',
		});
		const bare = page.items[2];
		assert.deepStrictEqual(bare.priority, { id: '0', name: 'No priority' });
		assert.strictEqual(bare.state, 'canceled');
		assert.deepStrictEqual([bare.assigneeUsers, bare.groupings, bare.parent, bare.dueAt, bare.estimate], [[], [], undefined, undefined, undefined]);

		const last = new FakeLinear({ 'issues(': { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: 'x' } } } });
		assert.deepStrictEqual(await tracker.issues(last, query({ sort: 'created', limit: 20 })), { items: [] });
		assert.deepStrictEqual([last.calls[0].variables.first, last.calls[0].variables.orderBy, last.calls[0].variables.after], [20, 'createdAt', null]);
	});

	const detail = () => issueNode({
		description: 'It **fails** on Safari.',
		creator: { name: 'Grace Hopper', displayName: 'grace' },
		team: { id: 't-eng', name: 'Engineering', key: 'ENG', states: { nodes: [done, doing, todo] } },
		comments: { nodes: [{ id: 'cm-2', body: 'Second', createdAt: '2026-12-03T10:00:00.000Z', user: { name: 'Ada Lovelace', displayName: 'ada' } }, { id: 'cm-1', body: 'First', createdAt: '2026-12-02T10:00:00.000Z', user: null }] },
		children: { nodes: [{ identifier: 'ENG-20', title: 'Safari', state: { type: 'completed' } }, { identifier: 'ENG-21', title: 'Firefox', state: { type: 'triage' } }] },
		attachments: {
			nodes: [
				{ id: 'a-1', title: 'Fix login #45', subtitle: null, url: 'https://github.com/acme/app/pull/45', sourceType: 'github', metadata: { status: 'merged' } },
				{ id: 'a-2', title: 'MR', url: 'https://gitlab.com/acme/app/-/merge_requests/12', sourceType: 'gitlab', metadata: { status: 'open', draft: true } },
				{ id: 'a-3', title: 'BB', url: 'https://bitbucket.org/acme/app/pull-requests/3', sourceType: 'url', metadata: {} },
				{ id: 'a-4', title: 'Design', url: 'https://figma.com/file/abc', sourceType: 'figma', metadata: null },
				{ id: 'a-5', title: 'An issue', url: 'https://github.com/acme/app/issues/45', sourceType: 'github', metadata: {} },
			],
		},
		history: {
			nodes: [
				{ id: 'h-2', createdAt: '2026-12-02T09:00:00.000Z', actor: { name: 'Ada Lovelace', displayName: 'ada' }, fromState: { name: 'Todo' }, toState: { name: 'In Progress' } },
				{ id: 'h-1', createdAt: '2026-12-01T10:00:00.000Z', actor: null, fromState: null, toState: null },
			],
		},
	});

	test('an issue in full', async () => {
		const session = new FakeLinear({ 'issue(id: $id)': { issue: detail() } });
		const issue = await tracker.issue(session, ref);
		assert.deepStrictEqual(session.calls[0].variables, { id: 'ENG-12' });
		assert.strictEqual(issue.body, 'It **fails** on Safari.');
		assert.strictEqual(issue.author, 'grace');
		assert.deepStrictEqual(issue.comments, [{ author: 'unknown', at: Date.parse('2026-12-02T10:00:00.000Z'), body: 'First' }, { author: 'ada', at: Date.parse('2026-12-03T10:00:00.000Z'), body: 'Second' }]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.pullRequests, [
			{ url: 'https://github.com/acme/app/pull/45', title: 'Fix login #45', label: '#45', state: 'merged' },
			{ url: 'https://gitlab.com/acme/app/-/merge_requests/12', title: 'MR', label: '!12', state: 'draft' },
			{ url: 'https://bitbucket.org/acme/app/pull-requests/3', title: 'BB', label: '#3' },
		]);
		assert.deepStrictEqual(issue.children, [
			{ label: 'ENG-20', title: 'Safari', ref: { ...ref, id: 'ENG-20' }, state: 'done' },
			{ label: 'ENG-21', title: 'Firefox', ref: { ...ref, id: 'ENG-21' }, state: 'open' },
		]);
		// Any of the team's states, in board order.
		assert.deepStrictEqual(issue.transitions.map(status => status.id), ['s-todo', 's-doing', 's-done']);
		assert.deepStrictEqual(issue.activity, [{ at: Date.parse('2026-12-02T09:00:00.000Z'), actor: 'ada', text: 'moved this from Todo to In Progress' }]);
		assert.deepStrictEqual(issue.container, { id: 't-eng', name: 'Engineering', key: 'ENG' });

		const missing = new FakeLinear({ 'issue(id: $id)': { issue: null } });
		await assert.rejects(tracker.issue(missing, ref), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('a change becomes one issueUpdate with Linear\'s own input', async () => {
		const session = new FakeLinear({ 'issueUpdate(': { issueUpdate: { success: true } }, 'issue(id: $id)': { issue: detail() } });
		const issue = await tracker.updateIssue(session, ref, {
			title: 'New "title"', description: 'Body', statusId: 's-done', assigneeIds: ['u-ada', 'u-other'], addLabelIds: ['l-ui'], removeLabelIds: ['l-bug'],
			priorityId: '1', grouping: { kind: 'cycle', id: 'c-8' }, dueAt: Date.parse('2026-12-31T00:00:00.000Z'),
		});
		assert.strictEqual(issue.label, 'ENG-12');
		assert.deepStrictEqual(session.sent('issueUpdate(')[0].variables, {
			id: 'ENG-12',
			input: { title: 'New "title"', description: 'Body', stateId: 's-done', assigneeId: 'u-ada', addedLabelIds: ['l-ui'], removedLabelIds: ['l-bug'], priority: 1, cycleId: 'c-8', dueDate: '2026-12-31' },
		});

		// Clearing: no assignee, no priority (0 in Linear), out of the project, no due date.
		const clearing = new FakeLinear({ 'issueUpdate(': { issueUpdate: { success: true } }, 'issue(id: $id)': { issue: detail() } });
		await tracker.updateIssue(clearing, ref, { assigneeIds: [], priorityId: null, grouping: { kind: 'project', id: null }, dueAt: null });
		assert.deepStrictEqual(clearing.sent('issueUpdate(')[0].variables.input, { assigneeId: null, priority: 0, projectId: null, dueDate: null });

		// Nothing to change is no mutation.
		const idle = new FakeLinear({ 'issue(id: $id)': { issue: detail() } });
		await tracker.updateIssue(idle, ref, {});
		assert.strictEqual(idle.sent('issueUpdate(').length, 0);
	});

	test('what Linear refuses or lacks is said so', async () => {
		const refused = new FakeLinear({ 'issueUpdate(': { issueUpdate: { success: false } }, 'issue(id: $id)': { issue: detail() } });
		await assert.rejects(tracker.updateIssue(refused, ref, { title: 'x' }), err => err instanceof VoltTicketError && err.code === 'failed');
		await assert.rejects(tracker.updateIssue(refused, ref, { grouping: { kind: 'sprint', id: '1' } }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.updateIssue(refused, ref, { priorityId: 'Highest' }), err => voltTicketErrorCode(err) === 'unsupported');
	});

	test('a comment goes to the issue\'s UUID', async () => {
		const session = new FakeLinear({ 'commentCreate(': { commentCreate: { success: true } }, 'issue(id: $id) { id }': { issue: { id: 'uuid-12' } } });
		await tracker.addComment(session, ref, 'Opened a PR.');
		assert.deepStrictEqual(session.sent('issue(id: $id) { id }')[0].variables, { id: 'ENG-12' });
		assert.deepStrictEqual(session.sent('commentCreate(')[0].variables, { input: { issueId: 'uuid-12', body: 'Opened a PR.' } });
	});

	test('a GitHub pull request links Linear\'s way, and falls back to a plain link', async () => {
		const url = 'https://github.com/acme/app/pull/45';
		const integrated = new FakeLinear({ 'attachmentLinkGitHubPR(': { attachmentLinkGitHubPR: { success: true } }, 'issue(id: $id) { id }': { issue: { id: 'uuid-12' } } });
		await tracker.linkPullRequest(integrated, ref, { url, title: 'Fix login' });
		assert.deepStrictEqual(integrated.sent('attachmentLinkGitHubPR(')[0].variables, { issueId: 'uuid-12', url });
		assert.strictEqual(integrated.sent('attachmentLinkURL(').length, 0);

		// No GitHub integration in the workspace: the mutation fails.
		const plain = new FakeLinear({
			'attachmentLinkGitHubPR(': () => { throw new VoltTicketError('failed', 'GitHub integration not found'); },
			'attachmentLinkURL(': { attachmentLinkURL: { success: true } },
			'issue(id: $id) { id }': { issue: { id: 'uuid-12' } },
		});
		await tracker.linkPullRequest(plain, ref, { url, title: 'Fix login' });
		assert.strictEqual(plain.sent('attachmentLinkGitHubPR(').length, 1);
		assert.deepStrictEqual(plain.sent('attachmentLinkURL(')[0].variables, { issueId: 'uuid-12', url, title: 'Fix login' });

		// Another host never tries the GitHub link.
		const gitlab = new FakeLinear({ 'attachmentLinkURL(': { attachmentLinkURL: { success: true } }, 'issue(id: $id) { id }': { issue: { id: 'uuid-12' } } });
		await tracker.linkPullRequest(gitlab, ref, { url: 'https://gitlab.com/acme/app/-/merge_requests/12' });
		assert.deepStrictEqual(gitlab.calls.map(call => Object.keys(call.variables).join()), ['id', 'issueId,url,title']);
		assert.strictEqual(gitlab.sent('attachmentLinkURL(')[0].variables.title, null);

		const refused = new FakeLinear({ 'attachmentLinkURL(': { attachmentLinkURL: { success: false } }, 'issue(id: $id) { id }': { issue: { id: 'uuid-12' } } });
		await assert.rejects(tracker.linkPullRequest(refused, ref, { url: 'https://gitlab.com/acme/app/-/merge_requests/12' }), err => voltTicketErrorCode(err) === 'failed');
	});

	test('creating an issue, then reading it back', async () => {
		const session = new FakeLinear({
			'issueCreate(': { issueCreate: { success: true, issue: { identifier: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12/fix' } } },
			'issue(id: $id)': { issue: detail() },
		});
		const issue = await tracker.createIssue(session, 't-eng', { title: 'Fix the login', description: 'Body', statusId: 's-todo', assigneeIds: ['u-ada'], labelIds: ['l-bug'], priorityId: '2', grouping: { kind: 'project', id: 'p-1' } });
		assert.deepStrictEqual(session.sent('issueCreate(')[0].variables, {
			input: { teamId: 't-eng', title: 'Fix the login', description: 'Body', stateId: 's-todo', assigneeId: 'u-ada', labelIds: ['l-bug'], priority: 2, projectId: 'p-1' },
		});
		assert.deepStrictEqual(issue.ref, ref);

		const bare = new FakeLinear({ 'issueCreate(': { issueCreate: { success: false } } });
		await assert.rejects(tracker.createIssue(bare, 't-eng', { title: 'x' }), err => voltTicketErrorCode(err) === 'failed');
		assert.deepStrictEqual(bare.calls[0].variables, { input: { teamId: 't-eng', title: 'x' } });
	});

	test('deleting trashes the issue by its UUID; relations read from the blocking side', async () => {
		const ids = (variables: Record<string, unknown>) => ({ issue: { id: variables.id === 'ENG-12' ? 'uuid-12' : 'uuid-30' } });
		const session = new FakeLinear({ 'issueDelete(': { issueDelete: { success: true } }, 'issueRelationCreate(': { issueRelationCreate: { success: true } }, 'issue(id: $id) { id }': ids });
		await tracker.deleteIssue(session, ref);
		assert.deepStrictEqual(session.sent('issueDelete(')[0].variables, { id: 'uuid-12' });

		const target: IVoltTicketRef = { ...ref, id: 'ENG-30' };
		await tracker.linkIssues(session, ref, target, 'blocks');
		await tracker.linkIssues(session, ref, target, 'blockedBy');
		await tracker.linkIssues(session, ref, target, 'relates');
		await tracker.linkIssues(session, ref, target, 'duplicates');
		assert.deepStrictEqual(session.sent('issueRelationCreate(').map(call => call.variables.input), [
			{ issueId: 'uuid-12', relatedIssueId: 'uuid-30', type: 'blocks' },
			{ issueId: 'uuid-30', relatedIssueId: 'uuid-12', type: 'blocks' },
			{ issueId: 'uuid-12', relatedIssueId: 'uuid-30', type: 'related' },
			{ issueId: 'uuid-12', relatedIssueId: 'uuid-30', type: 'duplicate' },
		]);

		const refused = new FakeLinear({ 'issueDelete(': { issueDelete: { success: false } }, 'issue(id: $id) { id }': ids });
		await assert.rejects(tracker.deleteIssue(refused, ref), err => voltTicketErrorCode(err) === 'failed');
	});
});
