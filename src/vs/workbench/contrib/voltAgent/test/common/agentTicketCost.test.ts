/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChatCost, ITicketCostNode, ticketCost } from '../../common/agentTicketCost.js';

suite('Volt ticket cost', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const tree = (nodes: Record<string, Partial<ITicketCostNode>>) => (key: string): ITicketCostNode | undefined =>
		Object.hasOwn(nodes, key) ? { chats: nodes[key].chats ?? [], children: nodes[key].children ?? [] } : undefined;
	const costs = (spent: Record<string, number | IChatCost>) => (chat: string): IChatCost | undefined => {
		const value = spent[chat];
		return value === undefined ? undefined : typeof value === 'number' ? { costUsd: value } : value;
	};
	const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

	test('a ticket is the sum of its agents', () => {
		const cost = ticketCost('WEB-1', tree({ 'WEB-1': { chats: ['a', 'b'] } }), costs({ a: 2.85, b: 0.25 }));
		near(cost.own, 3.1);
		near(cost.total, 3.1);
		assert.deepStrictEqual([cost.ownAgents, cost.agents, cost.unpriced], [2, 2, false]);
	});

	test('a parent adds its sub-issues, all the way down', () => {
		const cost = ticketCost('WEB-1', tree({
			'WEB-1': { chats: ['a'], children: ['WEB-2', 'WEB-3'] },
			'WEB-2': { chats: ['b', 'c'], children: ['WEB-4'] },
			'WEB-3': {},
			'WEB-4': { chats: ['d'] },
		}), costs({ a: 1, b: 2, c: 3, d: 4 }));
		near(cost.own, 1);
		near(cost.total, 10);
		assert.deepStrictEqual([cost.ownAgents, cost.agents], [1, 4]);
		// A sub-issue on its own is its agents and what is under it, not its parent's.
		near(ticketCost('WEB-2', tree({ 'WEB-2': { chats: ['b', 'c'], children: ['WEB-4'] }, 'WEB-4': { chats: ['d'] } }), costs({ b: 2, c: 3, d: 4 })).total, 9);
	});

	test('a chat linked to a parent and its sub-issue is counted once, at the parent', () => {
		const cost = ticketCost('WEB-1', tree({ 'WEB-1': { chats: ['a'], children: ['WEB-2'] }, 'WEB-2': { chats: ['a', 'b'] } }), costs({ a: 5, b: 1 }));
		near(cost.own, 5);
		near(cost.total, 6);
		assert.strictEqual(cost.agents, 2);
	});

	test('a loop in the sub-issues ends, and each ticket counts once', () => {
		const cost = ticketCost('WEB-1', tree({ 'WEB-1': { chats: ['a'], children: ['WEB-2'] }, 'WEB-2': { chats: ['b'], children: ['WEB-1', 'WEB-2'] } }), costs({ a: 1, b: 2 }));
		near(cost.total, 3);
	});

	test('an agent that has not spent, or whose spend is not known, adds nothing but is still an agent', () => {
		const cost = ticketCost('WEB-1', tree({ 'WEB-1': { chats: ['new', 'odd', 'paid'] } }), costs({ odd: Number.NaN, paid: 0.4 }));
		near(cost.total, 0.4);
		assert.strictEqual(cost.agents, 3);
	});

	test('tokens without a price make the sum a minimum', () => {
		const cost = ticketCost('WEB-1', tree({ 'WEB-1': { chats: ['a'], children: ['WEB-2'] }, 'WEB-2': { chats: ['b'] } }), costs({ a: 1, b: { costUsd: 0, unpriced: true } }));
		assert.strictEqual(cost.unpriced, true);
		near(cost.total, 1);
	});

	test('a ticket nobody knows costs nothing', () => {
		assert.deepStrictEqual(ticketCost('WEB-9', tree({}), costs({})), { own: 0, total: 0, ownAgents: 0, agents: 0, unpriced: false });
	});
});
