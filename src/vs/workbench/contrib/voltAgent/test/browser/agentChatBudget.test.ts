/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { CHAT_BUDGET_USD_SETTING, chatBudgetGate } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import { AgentChatBudget, IAgentChatBudgetQueue } from '../../browser/context/agentChatBudget.js';
import type { IAgentChatSpend } from '../../browser/context/agentContextUsageView.js';

suite('Volt chat budget', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(budgetUsd: number, queued = false) {
		const config = new TestConfigurationService({ volt: { agent: { chatBudgetUsd: budgetUsd } } });
		assert.strictEqual(config.getValue(CHAT_BUDGET_USD_SETTING), budgetUsd);
		const budget = store.add(new AgentChatBudget(config, store.add(new InMemoryStorageService())));
		const calls: string[] = [];
		const queue: IAgentChatBudgetQueue = { hasQueuedBehindRun: () => queued && calls.at(-1) !== 'pause', pause: () => calls.push('pause'), resume: () => calls.push('resume') };
		const spend = (spentUsd: number): IAgentChatSpend => ({ spentUsd, budgetUsd, gate: chatBudgetGate({ spentUsd, ...budget.budgetOf('c') }) });
		return { budget, calls, queue, spend };
	}

	test('no budget: nothing is held or asked', () => {
		const { budget, spend, queue } = setup(0);
		assert.strictEqual(budget.holdSend('c', spend(500), () => { }), false);
		budget.onSpend('c', spend(500), queue);
		assert.strictEqual(budget.question('c'), undefined);
	});

	test('a running turn past the budget asks and holds only the queue; Continue lets it go on', () => {
		const { budget, spend, queue, calls } = setup(5, true);
		budget.onSpend('c', spend(4), queue);
		assert.strictEqual(budget.question('c'), undefined);
		budget.onSpend('c', spend(5.2), queue);
		budget.onSpend('c', spend(5.6), queue);
		assert.deepStrictEqual(budget.question('c'), { spentUsd: 5.6, capUsd: 5, raised: false, nextUsd: 10, holdsDraft: false, holdsQueue: true, dismissed: false });
		assert.deepStrictEqual(calls, ['pause']);
		budget.continue('c');
		assert.deepStrictEqual(calls, ['pause', 'resume']);
		budget.onSpend('c', spend(6), queue);
		assert.strictEqual(budget.question('c'), undefined);
	});

	test('a message past the budget waits; dismissed, the next send asks again; Continue sends it', () => {
		const { budget, spend } = setup(5);
		let sent = 0;
		const send = () => { if (!budget.holdSend('c', spend(6), send)) { sent++; } };
		send();
		budget.dismiss('c');
		assert.strictEqual(budget.question('c')?.dismissed, true);
		send();
		assert.strictEqual(budget.question('c')?.dismissed, false);
		assert.strictEqual(sent, 0);
		budget.continue('c');
		assert.strictEqual(sent, 1);
		assert.strictEqual(budget.question('c'), undefined);
	});
});
