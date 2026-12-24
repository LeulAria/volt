/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { applyTaskMeta, IAgentTaskMeta, isAgentTaskMeta, taskMetaKey, tasksMetaReply } from '../../../common/jobs/agentTaskMeta.js';

function ok(value: IAgentTaskMeta | { readonly error: string }): IAgentTaskMeta {
	assert.ok(!('error' in value), 'error' in value ? value.error : '');
	return value as IAgentTaskMeta;
}

suite('Volt agent task meta', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('marks tasks by their text and keeps the order', () => {
		const meta = ok(applyTaskMeta(undefined, {
			order: 'free',
			tasks: [
				{ task: 'Fix the login page', independent: true },
				{ task: 'Write the release notes', depends_on: ['Fix the login page'] },
				{ task: 'Update  the README.', depends_on: [] },
			],
		}, 5));
		assert.strictEqual(meta.order, 'free');
		assert.deepStrictEqual(meta.tasks[taskMetaKey('fix the login page')], { independent: true });
		assert.deepStrictEqual(meta.tasks[taskMetaKey('Write the release notes')], { independent: false, dependsOn: ['Fix the login page'] });
		assert.deepStrictEqual(meta.tasks[taskMetaKey('Update the README')], { independent: true }, 'no dependencies means independent; spacing and the full stop do not matter');
		assert.strictEqual(tasksMetaReply(meta), 'Noted. 2 of 3 described tasks are independent. The user may reorder the open tasks.');
		assert.ok(isAgentTaskMeta(meta));
	});

	test('a later call merges by task and keeps an order it does not give', () => {
		const first = ok(applyTaskMeta(undefined, { order: 'sequential', tasks: [{ task: 'A', independent: false }] }, 1));
		const next = ok(applyTaskMeta(first, { tasks: [{ task: 'B', independent: true }] }, 2));
		assert.strictEqual(next.order, 'sequential');
		assert.deepStrictEqual(Object.keys(next.tasks), ['a', 'b']);
		assert.strictEqual(tasksMetaReply(next), 'Noted. 1 of 2 described tasks are independent. The list runs in order.');
	});

	test('refuses what it cannot use', () => {
		assert.ok('error' in applyTaskMeta(undefined, {}, 0));
		assert.ok('error' in applyTaskMeta(undefined, { order: 'any' }, 0));
		assert.ok('error' in applyTaskMeta(undefined, { tasks: 'A' }, 0));
		assert.ok('error' in applyTaskMeta(undefined, { tasks: [{ independent: true }] }, 0));
		assert.strictEqual(isAgentTaskMeta({ tasks: {}, updatedAt: 1, order: 'any' }), false);
	});
});
