/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerStatus } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { groupRowsByAssignee, groupRowsByStatus, IGroupableIssue, IssueChatIndex } from '../../common/agentIssueRows.js';

const TODO: IVoltTrackerStatus = { id: 'todo', name: 'Todo', category: 'open', position: 1 };
const DOING: IVoltTrackerStatus = { id: 'doing', name: 'In Progress', category: 'started', position: 2 };
const REVIEW: IVoltTrackerStatus = { id: 'review', name: 'In Review', category: 'started', position: 3 };
const DONE: IVoltTrackerStatus = { id: 'done', name: 'Done', category: 'done', position: 4 };
const CANCELED: IVoltTrackerStatus = { id: 'no', name: 'Canceled', category: 'canceled', position: 5 };
const ANA = { id: 'u1', name: 'Ana' };
const BO = { id: 'u2', name: 'Bo', login: 'bo' };

interface IIssue extends IGroupableIssue { readonly key: string }

function issue(key: string, status: IVoltTrackerStatus, ...assigneeUsers: { readonly id: string; readonly name: string }[]): IIssue {
	return { key, state: status.category, stateName: status.name, assignees: assigneeUsers.map(user => user.name), tracker: { status, assigneeUsers } };
}

suite('Agent issue rows', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the chat index reads the chats once until something changes, working chats first, then the newest', () => {
		let chats = [
			{ id: 'old', status: 'done', updatedAt: 1, ticket: 'A' },
			{ id: 'new', status: 'done', updatedAt: 3, ticket: 'A' },
			{ id: 'busy', status: 'running', updatedAt: 2, ticket: 'A' },
			{ id: 'loose', status: 'done', updatedAt: 9, ticket: undefined },
		];
		let reads = 0;
		const index = new IssueChatIndex(() => { reads++; return chats; }, chat => chat.ticket);
		assert.deepStrictEqual([index.get('A').map(chat => chat.id), index.get('B'), reads], [['busy', 'new', 'old'], [], 1]);
		chats = [];
		assert.strictEqual(index.get('A').length, 3);
		index.invalidate();
		assert.deepStrictEqual([index.get('A'), reads], [[], 2]);
	});

	test('status groups follow the tracker\'s order, one per name, with empty ones to drop on', () => {
		const theirs: IVoltTrackerStatus = { id: 'x', name: 'todo', category: 'open' };
		const groups = groupRowsByStatus([issue('A', DOING), issue('B', TODO), issue('C', theirs)], [DONE, REVIEW, DOING, TODO, CANCELED]);
		assert.deepStrictEqual(groups.map(group => [group.name, group.issues.map(item => item.key)]), [['Todo', ['B', 'C']], ['In Progress', ['A']], ['In Review', []], ['Done', []]]);
		assert.deepStrictEqual(groups[2].option, { id: 'review', name: 'In Review', category: 'started' });
	});

	test('an issue no tracker list gave goes by what it says of itself', () => {
		const { tracker: _tracker, ...plain } = issue('A', TODO);
		assert.deepStrictEqual(groupRowsByStatus([plain], []).map(group => group.id), ['status:todo']);
		assert.deepStrictEqual(groupRowsByAssignee([{ ...plain, assignees: ['Ana'] }], []).map(group => group.issues.length), [1, 0]);
	});

	test('assignee groups go by name, "No assignee" is last and clears', () => {
		const groups = groupRowsByAssignee([issue('A', TODO, BO, ANA), issue('B', TODO)], [ANA]);
		assert.deepStrictEqual(groups.map(group => [group.id, group.issues.map(item => item.key)]), [['assignee:ana', []], ['assignee:bo', ['A']], ['assignee:', ['B']]]);
		assert.strictEqual(groups[2].option, null);
		const named = groupRowsByAssignee([issue('A', TODO, { id: 'u2', name: 'bo' })], [{ id: 'u2', name: 'Bo Berg', login: 'bo' }]);
		assert.deepStrictEqual(named.map(group => [group.name, group.issues.length]), [['Bo Berg', 1], ['No assignee', 0]], 'the same person by login');
	});
});
