/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTicketRef } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerStatus } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { automationFor, ITrackerRuleSwitches, matchTicketForText, ticketBranchFromTemplate, ticketIdsIn } from '../../common/agentTrackerRules.js';

suite('agentTrackerRules', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const linear = (id: string): IVoltTicketRef => ({ provider: 'linear', host: 'linear.app', id });
	const todo: IVoltTrackerStatus = { id: 's1', name: 'Todo', category: 'open' };
	const doing: IVoltTrackerStatus = { id: 's2', name: 'In Progress', category: 'started' };
	const review: IVoltTrackerStatus = { id: 's3', name: 'In Review', category: 'started' };
	const done: IVoltTrackerStatus = { id: 's4', name: 'Done', category: 'done' };
	const all = [todo, doing, review, done];
	const on: ITrackerRuleSwitches = { startMovesToStarted: true, pullRequestLinksToTicket: true, mergeMovesToDone: true, failureComments: true };
	const off: ITrackerRuleSwitches = { startMovesToStarted: false, pullRequestLinksToTicket: false, mergeMovesToDone: false, failureComments: false };

	test('ticketIdsIn reads keys and numbers', () => {
		assert.deepStrictEqual(ticketIdsIn('VOLT-142 Add session management'), [{ key: 'VOLT-142' }]);
		assert.deepStrictEqual(ticketIdsIn('feature/volt-142-add-x'), [{ key: 'VOLT-142' }]);
		assert.deepStrictEqual(ticketIdsIn('Fix the header (#123), see GH-7 and ENG-9, ENG-9 again'), [{ number: '123' }, { number: '7' }, { key: 'ENG-9' }]);
		assert.deepStrictEqual(ticketIdsIn('fix/12-pin-header'), []);
	});

	test('ticketIdsIn leaves versions and prose alone', () => {
		assert.deepStrictEqual(ticketIdsIn('Decode utf-8 and UTF-16 for v1-2'), []);
		assert.deepStrictEqual(ticketIdsIn('do step-2 of the plan'), []);
		assert.deepStrictEqual(ticketIdsIn('chore/sha-256-and-iso-8601'), []);
		assert.deepStrictEqual(ticketIdsIn('color &#123; and a#5'), []);
	});

	test('matchTicketForText picks the named ticket', () => {
		const candidates = [{ ref: linear('ENG-1') }, { ref: { provider: 'github', host: 'github.com', scope: 'a/b', id: '12' } as IVoltTicketRef }, { ref: linear('ENG-9') }];
		assert.strictEqual(matchTicketForText(ticketIdsIn('feature/eng-9-x'), candidates), candidates[2]);
		assert.strictEqual(matchTicketForText(ticketIdsIn('Fix (#12)'), candidates), candidates[1]);
		assert.strictEqual(matchTicketForText(ticketIdsIn('ENG-12'), candidates), undefined);
	});

	test('ticketBranchFromTemplate', () => {
		const ticket = { ref: linear('VOLT-142'), title: 'Add session management!', labels: [] as string[] };
		assert.strictEqual(ticketBranchFromTemplate('{type}/{id}-{title}', ticket), 'feature/VOLT-142-add-session-management');
		assert.strictEqual(ticketBranchFromTemplate('{type}/{id}-{title}', { ...ticket, labels: ['Bug'] }), 'fix/VOLT-142-add-session-management');
		assert.strictEqual(ticketBranchFromTemplate('{type}/{id}-{title}', { ...ticket, type: 'Bug' }), 'fix/VOLT-142-add-session-management');
		assert.strictEqual(ticketBranchFromTemplate('{type}/{id}-{title}', { ...ticket, branchName: 'leul/volt-142-sessions' }), 'leul/volt-142-sessions');
		assert.strictEqual(ticketBranchFromTemplate('{id} {title}..x', ticket, 'me/'), 'me/VOLT-142-add-session-management.x');
		const long = ticketBranchFromTemplate('{type}/{id}-{title}-{title}-{title}', ticket);
		assert.ok(long.length <= 80 && /^[\w./-]+$/.test(long) && !/[-./]$/.test(long), long);
		assert.strictEqual(ticketBranchFromTemplate('{id}', { ref: { provider: 'trello', host: 'trello.com', id: 'abc' }, title: '', labels: [] }), 'ticket');
	});

	test('automationFor moves forward only, through the issue\'s transitions', () => {
		assert.deepStrictEqual(automationFor('agentStarted', on, { status: todo, transitions: all }), [{ kind: 'status', status: doing }]);
		assert.deepStrictEqual(automationFor('agentStarted', on, { status: review, transitions: all }), []);
		assert.deepStrictEqual(automationFor('agentStarted', on, { status: done, transitions: all }), []);
		assert.deepStrictEqual(automationFor('agentStarted', on, { status: todo, transitions: [done] }), []);
		assert.deepStrictEqual(automationFor('agentStarted', off, { status: todo, transitions: all }), []);
		assert.deepStrictEqual(automationFor('pullRequestMerged', on, { status: doing, transitions: all }), [{ kind: 'status', status: done }]);
		assert.deepStrictEqual(automationFor('pullRequestMerged', on, { status: { id: 'c', name: 'Canceled', category: 'canceled' }, transitions: all }), []);
		assert.deepStrictEqual(automationFor('pullRequestOpened', on, { status: todo, transitions: all }), [{ kind: 'linkPullRequest' }]);
		assert.deepStrictEqual(automationFor('pullRequestOpened', off, { status: todo, transitions: all }), []);
	});

	test('automationFor only comments on a failed run', () => {
		assert.deepStrictEqual(automationFor('agentFailed', on, { status: doing, transitions: all }), [{ kind: 'comment' }]);
		assert.deepStrictEqual(automationFor('agentFailed', off, { status: doing, transitions: all }), []);
	});
});
