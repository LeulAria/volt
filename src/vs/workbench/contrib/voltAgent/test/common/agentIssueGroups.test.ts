/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerIssue, IVoltTrackerStatus } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { filterIssues, groupByChoices, groupIssues, scopeQuery, sortIssues } from '../../common/agentIssueGroups.js';

const TODO: IVoltTrackerStatus = { id: 's-todo', name: 'Todo', category: 'open', position: 1 };
const DOING: IVoltTrackerStatus = { id: 's-doing', name: 'In Progress', category: 'started', position: 2 };
const BACKLOG: IVoltTrackerStatus = { id: 's-backlog', name: 'Backlog', category: 'open', position: 0 };

function issue(id: string, extra: Partial<IVoltTrackerIssue> = {}): IVoltTrackerIssue {
	const status = extra.status ?? TODO;
	return {
		key: `linear:linear.app#${id}`.toLowerCase(),
		ref: { provider: 'linear', host: 'linear.app', id },
		label: id,
		title: `Title of ${id}`,
		url: `https://linear.app/acme/issue/${id}`,
		state: status.category,
		stateName: status.name,
		assignees: [],
		labels: [],
		id: `uuid-${id}`,
		connectionId: 'linear:linear.app',
		status,
		assigneeUsers: [],
		labelItems: [],
		groupings: [],
		...extra,
	};
}

suite('Agent issue groups', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('offers only what the tracker and the container have', () => {
		assert.deepStrictEqual(groupByChoices('linear', { groupingKinds: ['project', 'cycle'] }).map(c => c.id), ['none', 'status', 'assignee', 'priority', 'project', 'cycle']);
		assert.deepStrictEqual(groupByChoices('github', { groupingKinds: ['milestone'] }).map(c => c.id), ['none', 'status', 'assignee', 'milestone'], 'GitHub has no priorities');
		assert.deepStrictEqual(groupByChoices('jira', { groupingKinds: ['epic'] }).map(c => c.id), ['none', 'status', 'assignee', 'priority', 'epic'], 'a project with no scrum board has no sprint');
		assert.deepStrictEqual(groupByChoices('linear').map(c => c.id), ['none', 'status', 'assignee', 'priority'], 'no container, no groupings');
	});

	test('a Trello list is its status, offered once as "List"', () => {
		const choices = groupByChoices('trello', { groupingKinds: ['list'] });
		assert.deepStrictEqual(choices.map(c => c.id), ['none', 'status', 'assignee']);
		assert.strictEqual(choices[1].label, 'List');
	});

	test('status groups keep the tracker\'s order, not the alphabet', () => {
		const issues = [issue('A-1', { status: TODO }), issue('A-2', { status: BACKLOG }), issue('A-3', { status: DOING })];
		assert.deepStrictEqual(groupIssues(issues, 'status').map(g => g.name), ['Backlog', 'Todo', 'In Progress'], 'by each status\'s position');
		assert.deepStrictEqual(groupIssues(issues, 'status', { statuses: [DOING, TODO, BACKLOG] }).map(g => g.name), ['In Progress', 'Todo', 'Backlog'], 'by the container\'s list');
		const unknown: IVoltTrackerStatus = { id: 's-x', name: 'Aaa', category: 'open', position: 9 };
		assert.deepStrictEqual(groupIssues([issue('A-4', { status: unknown }), ...issues], 'status', { statuses: [TODO, DOING] }).map(g => g.name), ['Todo', 'In Progress', 'Backlog', 'Aaa'], 'statuses the list lacks come after it');
		assert.strictEqual(groupIssues(issues, 'status')[0].status?.id, BACKLOG.id);
	});

	test('no grouping is one flat group, and nothing is no group', () => {
		const issues = [issue('A-1'), issue('A-2')];
		assert.deepStrictEqual(groupIssues(issues, 'none').map(g => g.issues.length), [2]);
		assert.deepStrictEqual(groupIssues([], 'none'), []);
		assert.deepStrictEqual(groupIssues([], 'status'), []);
	});

	test('an issue shows under each assignee; unassigned is last', () => {
		const zed = { id: 'u-z', name: 'Zed' };
		const amy = { id: 'u-a', name: 'Amy' };
		const groups = groupIssues([issue('A-1'), issue('A-2', { assigneeUsers: [zed, amy] }), issue('A-3', { assigneeUsers: [zed] })], 'assignee');
		assert.deepStrictEqual(groups.map(g => [g.name, g.issues.map(i => i.label)]), [['Amy', ['A-2']], ['Zed', ['A-2', 'A-3']], ['No assignee', ['A-1']]]);
	});

	test('priority groups run most urgent first, no priority last under the tracker\'s name', () => {
		const groups = groupIssues([
			issue('A-1', { priority: { id: 'p0', name: 'No priority' } }),
			issue('A-2', { priority: { id: 'p3', name: 'Low', rank: 3 } }),
			issue('A-3', { priority: { id: 'p1', name: 'Urgent', rank: 0 } }),
			issue('A-4'),
		], 'priority');
		assert.deepStrictEqual(groups.map(g => [g.name, g.issues.length]), [['Urgent', 1], ['Low', 1], ['No priority', 2]]);
	});

	test('grouping kinds follow the tracker\'s order and name the rest in its word', () => {
		const c12 = { kind: 'cycle' as const, id: 'c12', name: 'Cycle 12' };
		const c13 = { kind: 'cycle' as const, id: 'c13', name: 'Cycle 13' };
		const issues = [issue('A-1', { groupings: [c13] }), issue('A-2'), issue('A-3', { groupings: [c12, { kind: 'project', id: 'p', name: 'Web' }] })];
		assert.deepStrictEqual(groupIssues(issues, 'cycle', { provider: 'linear' }).map(g => g.name), ['Cycle 13', 'Cycle 12', 'No cycle'], 'as first met when the order is not known');
		assert.deepStrictEqual(groupIssues(issues, 'cycle', { provider: 'linear', groupings: [c12, c13] }).map(g => g.name), ['Cycle 12', 'Cycle 13', 'No cycle']);
		assert.deepStrictEqual(groupIssues(issues, 'project', { provider: 'linear' }).map(g => [g.name, g.issues.length]), [['Web', 1], ['No project', 2]]);
	});

	test('sorts by updated, created and priority', () => {
		const issues = [
			issue('A-1', { updatedAt: 10, createdAt: 3, priority: { id: 'p2', name: 'Medium', rank: 2 } }),
			issue('A-2', { updatedAt: 30, createdAt: 1 }),
			issue('A-3', { updatedAt: 20, createdAt: 2, priority: { id: 'p1', name: 'High', rank: 1 } }),
		];
		assert.deepStrictEqual(sortIssues(issues, 'updated').map(i => i.label), ['A-2', 'A-3', 'A-1']);
		assert.deepStrictEqual(sortIssues(issues, 'created').map(i => i.label), ['A-1', 'A-3', 'A-2']);
		assert.deepStrictEqual(sortIssues(issues, 'priority').map(i => i.label), ['A-3', 'A-1', 'A-2'], 'no priority last');
		assert.strictEqual(issues[0].label, 'A-1', 'the input is not reordered');
	});

	test('the text filter matches every word in label, title, labels and assignees', () => {
		const issues = [
			issue('ENG-12', { title: 'Fix login redirect', labelItems: [{ id: 'l', name: 'Bug' }] }),
			issue('ENG-13', { title: 'Dark theme', assigneeUsers: [{ id: 'u', name: 'Amy Chen', login: 'amyc' }] }),
		];
		assert.strictEqual(filterIssues(issues, '  '), issues);
		assert.deepStrictEqual(filterIssues(issues, 'eng-12').map(i => i.label), ['ENG-12']);
		assert.deepStrictEqual(filterIssues(issues, 'bug login').map(i => i.label), ['ENG-12']);
		assert.deepStrictEqual(filterIssues(issues, 'amyc').map(i => i.label), ['ENG-13']);
		assert.deepStrictEqual(filterIssues(issues, 'theme bug'), []);
	});

	test('a scope becomes the tracker query', () => {
		const container = { id: 'team-1', workspaceId: 'ws' };
		assert.deepStrictEqual(scopeQuery({ kind: 'mine', connectionId: 'c' }, { assignee: 'unassigned' }), { connectionId: 'c', assignee: 'me' }, 'My Issues stays the user\'s');
		assert.deepStrictEqual(scopeQuery({ kind: 'container', connectionId: 'c', container }, { search: ' crash ', sort: 'priority' }), { connectionId: 'c', workspaceId: 'ws', containerId: 'team-1', search: 'crash', sort: 'priority' });
		assert.deepStrictEqual(scopeQuery({ kind: 'backlog', connectionId: 'c', container, backlogOf: 'sprint' }, { assignee: 'unassigned' }), { connectionId: 'c', workspaceId: 'ws', containerId: 'team-1', grouping: { kind: 'sprint', id: null }, assignee: 'none' });
		assert.deepStrictEqual(scopeQuery({ kind: 'grouping', connectionId: 'c', container, grouping: { kind: 'cycle', id: 'c12' } }, { states: 'all', assignee: 'me' }), {
			connectionId: 'c', workspaceId: 'ws', containerId: 'team-1', grouping: { kind: 'cycle', id: 'c12' }, assignee: 'me', states: ['open', 'started', 'done', 'canceled'],
		});
		assert.strictEqual(scopeQuery({ kind: 'volt', connectionId: 'c' }), undefined, 'Volt\'s own tickets are no tracker query');
	});
});
