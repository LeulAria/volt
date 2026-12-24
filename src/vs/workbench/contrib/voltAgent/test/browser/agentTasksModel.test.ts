/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentTaskMeta } from '../../../../services/voltRuntime/common/jobs/agentTaskMeta.js';
import { tasksCard } from '../../browser/chrome/agentTimeline.js';
import { applyTaskOrder, canDelegateTask, delegatedTaskBrief, delegatedTaskNote, dropTaskLabel, ITaskDelegation, layerTasksCard, moveTaskLabel, reorderableLabels, reorderedTasksNote, reportLine } from '../../browser/composer/agentTasksModel.js';

suite('Agent Tasks card layer', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const card = tasksCard([
		{ label: 'Plan the change', state: 'done', startedAt: 0, endedAt: 1_000 },
		{ label: 'Fix the login page', state: 'current', startedAt: 1_000 },
		{ label: 'Update the README', state: 'pending' },
		{ label: 'Add a test', state: 'pending' },
		{ label: 'Write the release notes', state: 'pending' },
	], true)!;

	const meta: IAgentTaskMeta = {
		order: 'free',
		tasks: { 'update the readme': { independent: true }, 'add a test': { independent: true }, 'write the release notes': { independent: false, dependsOn: ['Add a test'] } },
		updatedAt: 1,
	};

	const delegation = (label: string, state: ITaskDelegation['state'], at = 1): ITaskDelegation => ({ key: label.toLowerCase(), label, taskId: `t-${label}`, kind: 'subagent', title: label, state, at });

	test('only pending tasks the agent marked independent offer a hand-over', () => {
		const layered = layerTasksCard(card, { meta });
		assert.deepStrictEqual(layered.items.map(canDelegateTask), [false, false, true, true, false], 'not done, in progress or dependent ones');
		assert.deepStrictEqual(layered.items.map(item => item.index), [1, 2, 3, 4, 5]);
		assert.deepStrictEqual(layerTasksCard(card, {}).items.map(canDelegateTask), [false, false, false, false, false], 'nothing marked: no actions');
	});

	test('a handed-over task shows its agent; done there reads done here even while the agent\'s list says pending', () => {
		const running = layerTasksCard(card, { meta, delegations: [delegation('Update the README', 'running')] });
		assert.strictEqual(running.items[2].delegate?.state, 'running');
		assert.strictEqual(running.items[2].state, 'pending');
		assert.strictEqual(canDelegateTask(running.items[2]), false);
		assert.deepStrictEqual(reorderableLabels(running.items), ['Add a test', 'Write the release notes'], 'with another agent: not movable');
		const done = layerTasksCard(card, { meta, delegations: [delegation('Update the README', 'running', 1), delegation('Update the README', 'done', 2)] });
		assert.strictEqual(done.items[2].state, 'done', 'the latest hand-over wins');
		assert.strictEqual(done.done, 2);
		assert.strictEqual(done.current, 'Fix the login page');
		const failed = layerTasksCard(card, { meta, delegations: [delegation('Update the README', 'failed')] });
		assert.strictEqual(failed.items[2].state, 'pending');
		assert.strictEqual(canDelegateTask(failed.items[2]), true, 'a failed hand-over can be tried again');
	});

	test('the user\'s order moves only the open tasks, and a sequential list ignores it', () => {
		const order = ['Write the release notes', 'Update the README'];
		const layered = layerTasksCard(card, { meta, order });
		assert.deepStrictEqual(layered.items.map(item => item.label), ['Plan the change', 'Fix the login page', 'Write the release notes', 'Update the README', 'Add a test']);
		assert.deepStrictEqual(layered.items.map(item => item.index), [1, 2, 5, 3, 4], 'the agent\'s own numbers stay');
		assert.strictEqual(layered.reorderable, true);
		const sequential = layerTasksCard(card, { meta: { ...meta, order: 'sequential' }, order });
		assert.deepStrictEqual(sequential.items.map(item => item.label), card.items.map(item => item.label));
		assert.strictEqual(sequential.reorderable, false);
		assert.strictEqual(sequential.order, 'sequential');
		assert.strictEqual(layerTasksCard({ ...card, live: false }, { meta }).reorderable, false, 'only while the agent works');
		assert.deepStrictEqual(applyTaskOrder(card.items, ['Gone', 'Add a test']).map(item => item.label).slice(2), ['Add a test', 'Update the README', 'Write the release notes'], 'names it does not know are skipped');
	});

	test('moves and drops', () => {
		const labels = ['A', 'B', 'C'];
		assert.deepStrictEqual(moveTaskLabel(labels, 'B', -1), ['B', 'A', 'C']);
		assert.deepStrictEqual(moveTaskLabel(labels, 'C', 1), undefined);
		assert.deepStrictEqual(dropTaskLabel(labels, 'A', 'C'), ['B', 'A', 'C']);
		assert.deepStrictEqual(dropTaskLabel(labels, 'A', undefined), ['B', 'C', 'A']);
		assert.deepStrictEqual(dropTaskLabel(labels, 'A', 'B'), undefined, 'dropped where it was');
		assert.deepStrictEqual(dropTaskLabel(labels, 'Z', 'B'), undefined);
	});

	test('what the agents read', () => {
		assert.strictEqual(reorderedTasksNote(['Write the release notes', 'Update  the README']), '[Volt] The user reordered the remaining tasks: 1. Write the release notes 2. Update the README. Work in this order.');
		const note = delegatedTaskNote(3, 'Update the README', 'Update the README', 'chat');
		assert.ok(note.startsWith('[Volt] The user handed task 3 "Update the README" from your task list to a new chat ("Update the README"), working in this same checkout. Do not work on it'));
		assert.ok(note.includes('mark that task completed with TaskUpdate'));
		assert.ok(delegatedTaskNote(undefined, 'X', 'Agent', 'subagent').includes('the task "X" from your task list to a subagent ("Agent")'));
		const brief = delegatedTaskBrief(3, 'Update the README', card.items);
		assert.ok(brief.startsWith('Do task 3 of the main agent\'s task list: Update the README\n'));
		assert.ok(brief.includes('same checkout'));
		assert.ok(brief.includes('- [x] Plan the change\n- [~] Fix the login page\n- [ ] Add a test'), 'the other tasks, not this one');
		assert.ok(!brief.includes('- [ ] Update the README'));
		assert.strictEqual(reportLine('\n  Updated README.md with the new flags.\nMore.'), 'Updated README.md with the new flags.');
		assert.strictEqual(reportLine(undefined), undefined);
	});
});
