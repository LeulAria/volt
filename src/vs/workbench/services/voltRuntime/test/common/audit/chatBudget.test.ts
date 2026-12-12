/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { chatBudgetGate, nextChatBudgetAsk } from '../../../common/audit/chatBudget.js';

suite('Chat budget gate', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('no budget is off and never asks', () => {
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 100, budgetUsd: 0 }), { state: 'off', ask: false });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 100, budgetUsd: undefined }), { state: 'off', ask: false });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 100, budgetUsd: -3 }), { state: 'off', ask: false });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 100, budgetUsd: Number.NaN }), { state: 'off', ask: false });
	});

	test('ok under 80%, near from 80%, over from the budget', () => {
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 3.99, budgetUsd: 5 }), { state: 'ok', ask: false, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 4, budgetUsd: 5 }), { state: 'near', ask: false, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 4.99, budgetUsd: 5 }), { state: 'near', ask: false, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 5, budgetUsd: 5 }), { state: 'over', ask: true, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 5.2, budgetUsd: 5 }), { state: 'over', ask: true, nextAskAtUsd: 5 });
	});

	test('after Continue it asks again at the next multiple of the budget above that spend', () => {
		const continued = { budgetUsd: 5, acknowledgedUsd: 5.2 };
		assert.deepStrictEqual(chatBudgetGate({ ...continued, spentUsd: 5.2 }), { state: 'over', ask: false, nextAskAtUsd: 10 });
		assert.deepStrictEqual(chatBudgetGate({ ...continued, spentUsd: 9.99 }), { state: 'over', ask: false, nextAskAtUsd: 10 });
		assert.deepStrictEqual(chatBudgetGate({ ...continued, spentUsd: 10 }), { state: 'over', ask: true, nextAskAtUsd: 10 });
		// One long turn took it past two multiples: continuing at 16 asks next at 20.
		assert.strictEqual(nextChatBudgetAsk(5, 16), 20);
		// Continued exactly on a multiple: the next one.
		assert.strictEqual(nextChatBudgetAsk(5, 10), 15);
		assert.strictEqual(nextChatBudgetAsk(0.1, 0.3), 0.4);
	});

	test('raising the budget above the spend clears the ask', () => {
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 5.2, budgetUsd: 20 }), { state: 'ok', ask: false, nextAskAtUsd: 20 });
		// What was agreed to under the old budget does not move the new one's first ask.
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 5.2, budgetUsd: 20, acknowledgedUsd: 5.2 }), { state: 'ok', ask: false, nextAskAtUsd: 20 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 20.5, budgetUsd: 20, acknowledgedUsd: 5.2 }), { state: 'over', ask: true, nextAskAtUsd: 20 });
	});

	test('a lowered budget asks at its next multiple above what was agreed to', () => {
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 5.3, budgetUsd: 2, acknowledgedUsd: 5.2 }), { state: 'over', ask: false, nextAskAtUsd: 6 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 6.1, budgetUsd: 2, acknowledgedUsd: 5.2 }), { state: 'over', ask: true, nextAskAtUsd: 6 });
	});

	test('an unknown cost never asks', () => {
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: undefined, budgetUsd: 5 }), { state: 'ok', ask: false, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: 0, budgetUsd: 5 }), { state: 'ok', ask: false, nextAskAtUsd: 5 });
		assert.deepStrictEqual(chatBudgetGate({ spentUsd: Number.NaN, budgetUsd: 5 }), { state: 'ok', ask: false, nextAskAtUsd: 5 });
	});
});
