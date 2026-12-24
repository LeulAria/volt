/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { tasksCard } from '../../browser/chrome/agentTimeline.js';
import { AgentTasksCard, ITasksCardActions, TaskOutcomeTarget } from '../../browser/composer/agentTasksCard.js';
import { layerTasksCard } from '../../browser/composer/agentTasksModel.js';

suite('Agent Tasks card', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const card = tasksCard([
		{ label: 'Verify the saved benchmark setup', state: 'done', startedAt: 0, endedAt: 92_000 },
		{ label: 'Run matched tasks', state: 'current', startedAt: 92_000 },
		{ label: 'Implement improvements', state: 'pending' },
		{ label: 'Rerun benchmarks', state: 'pending' },
	], true);

	test('one line with the current to-do, the count and a segment per to-do', () => {
		const view = store.add(new AgentTasksCard(() => { }));
		view.set(card);
		const el = view.element;
		assert.strictEqual(el.classList.contains('hidden'), false);
		assert.strictEqual(el.querySelector('.volt-agent-tasks-title')?.textContent, 'Tasks');
		assert.strictEqual(el.querySelector('.volt-agent-tasks-current')?.textContent, 'Run matched tasks');
		assert.strictEqual(el.querySelector('.volt-agent-tasks-count')?.textContent, '1/4');
		assert.deepStrictEqual([...el.querySelectorAll('.volt-agent-tasks-seg')].map(seg => seg.classList[1]), ['done', 'current', 'pending', 'pending']);
		assert.strictEqual(el.querySelector('.volt-agent-tasks-list'), null, 'starts folded');
	});

	test('opens into the list with states and times', () => {
		const view = store.add(new AgentTasksCard(() => { }));
		view.set(card);
		const head = view.element.querySelector<HTMLButtonElement>('.volt-agent-tasks-head')!;
		head.click();
		assert.strictEqual(head.isConnected, false, 'redrawn');
		const rows = [...view.element.querySelectorAll('.volt-agent-tasks-item')];
		assert.deepStrictEqual(rows.map(row => row.classList[1]), ['done', 'current', 'pending', 'pending']);
		assert.deepStrictEqual(rows.map(row => row.querySelector('.volt-agent-tasks-time')?.textContent), ['1m 32s', 'now', undefined, undefined]);
		assert.strictEqual(view.element.querySelector('.volt-agent-tasks-head')?.getAttribute('aria-expanded'), 'true');
		// The same list again keeps the card open and untouched.
		const list = view.element.querySelector('.volt-agent-tasks-list');
		view.set(tasksCard(card!.items.map(item => ({ label: item.label, state: item.state, ...(item.state === 'done' ? { startedAt: 0, endedAt: 92_000 } : {}) })), true));
		assert.strictEqual(view.element.querySelector('.volt-agent-tasks-list'), list);
	});

	test('a finished to-do shows what it produced, and a single file or canvas opens', () => {
		const opened: TaskOutcomeTarget[] = [];
		const view = store.add(new AgentTasksCard(() => { }, target => opened.push(target)));
		view.set(tasksCard([
			{ label: 'Design the flow', state: 'done', outcome: { files: 0, additions: 0, deletions: 0, canvas: { id: 'c1', title: 'Onboarding', created: true } } },
			{ label: 'Build it', state: 'done', outcome: { files: 1, additions: 120, deletions: 8, file: { path: '/w/src/app.ts', created: false } } },
			{ label: 'Wire the rest', state: 'done', outcome: { files: 3, additions: 40, deletions: 0 } },
			{ label: 'Rerun', state: 'current', startedAt: 0 },
		], true));
		view.element.querySelector<HTMLButtonElement>('.volt-agent-tasks-head')!.click();
		const rows = [...view.element.querySelectorAll('.volt-agent-tasks-item')];
		assert.deepStrictEqual(rows.map(row => row.querySelector('.volt-agent-tasks-outcome')?.textContent), ['New design: Onboarding', 'app.ts+120-8', '3 files+40', undefined]);
		assert.strictEqual(rows[2].querySelector('.volt-agent-tasks-outcome-link'), null, 'several files: nothing single to open');
		const links = [...view.element.querySelectorAll<HTMLButtonElement>('.volt-agent-tasks-outcome-link')];
		links.forEach(link => link.click());
		assert.deepStrictEqual(opened, [{ kind: 'canvas', id: 'c1' }, { kind: 'file', path: '/w/src/app.ts' }]);
		assert.ok(view.element.querySelector('.volt-agent-tasks-list'), 'opening an outcome leaves the card open');
		// The to-do in progress shimmers.
		assert.deepStrictEqual(rows.map(row => row.querySelector('.volt-agent-tasks-label')!.classList.contains('shimmer')), [false, false, false, true]);
	});

	test('reads "Updating tasks…" with pulsing dashes while a steer waits for the agent\'s update', () => {
		const view = store.add(new AgentTasksCard(() => { }));
		view.set({ ...card!, updating: true });
		const el = view.element;
		assert.strictEqual(el.classList.contains('updating'), true);
		const current = el.querySelector('.volt-agent-tasks-current')!;
		assert.strictEqual(current.textContent, 'Updating tasks…');
		assert.strictEqual(current.classList.contains('shimmer'), true);
		assert.strictEqual(el.querySelector('.volt-agent-tasks-count')?.textContent, '1/4', 'the count stays');
		assert.ok(el.querySelector('.volt-agent-tasks-head')?.getAttribute('aria-label')?.startsWith('Tasks: Updating tasks'));
		// The agent's update: the same list, back to the to-do in progress.
		view.set(card);
		assert.strictEqual(el.classList.contains('updating'), false);
		assert.strictEqual(el.querySelector('.volt-agent-tasks-current')?.textContent, 'Run matched tasks');
	});

	test('an independent open task offers a hand-over; a handed-over one shows its agent and opens its chat', async () => {
		const calls: string[] = [];
		const actions: ITasksCardActions = {
			delegate: async (item, kind) => { calls.push(`${kind}:${item.label}`); return true; },
			openDelegate: taskId => calls.push(`open:${taskId}`),
			reorder: labels => calls.push(`order:${labels.join('|')}`),
		};
		const meta = { order: 'free' as const, tasks: { 'implement improvements': { independent: true } }, updatedAt: 1 };
		const view = store.add(new AgentTasksCard(() => { }, undefined, actions));
		view.set(layerTasksCard(card!, { meta }));
		view.element.querySelector<HTMLButtonElement>('.volt-agent-tasks-head')!.click();
		const rows = () => [...view.element.querySelectorAll<HTMLElement>('.volt-agent-tasks-item')];
		assert.deepStrictEqual(rows().map(row => row.querySelectorAll('.volt-agent-tasks-action').length), [0, 0, 2, 0], 'only the independent open task');
		rows()[2].querySelector<HTMLElement>('.volt-agent-tasks-action')!.click();
		await Promise.resolve();
		assert.deepStrictEqual(calls, ['subagent:Implement improvements']);
		assert.strictEqual(rows()[2].querySelector('.volt-agent-tasks-action')?.classList.contains('disabled'), true, 'waits for the agent to start');
		view.set(layerTasksCard(card!, { meta, delegations: [{ key: 'implement improvements', label: 'Implement improvements', taskId: 't1', kind: 'subagent', title: 'Implement improvements', state: 'running', at: 1 }] }));
		assert.strictEqual(rows()[2].querySelectorAll('.volt-agent-tasks-action').length, 0);
		const link = rows()[2].querySelector<HTMLButtonElement>('.volt-agent-tasks-delegate.running .volt-agent-tasks-outcome-link')!;
		assert.strictEqual(link.textContent, 'Running in Implement improvements');
		link.click();
		assert.deepStrictEqual(calls.at(-1), 'open:t1');
	});

	test('a free list reorders with Alt+Down; a sequential one says so and does not move', () => {
		const orders: string[][] = [];
		const actions: ITasksCardActions = { delegate: async () => true, openDelegate: () => { }, reorder: labels => orders.push([...labels]) };
		const view = store.add(new AgentTasksCard(() => { }, undefined, actions));
		view.set(layerTasksCard(card!, { meta: { order: 'free', tasks: {}, updatedAt: 1 } }));
		assert.ok(view.element.querySelector('.volt-agent-tasks-order.reorder'), 'the header says the list can be reordered');
		view.element.querySelector<HTMLButtonElement>('.volt-agent-tasks-head')!.click();
		const movable = [...view.element.querySelectorAll<HTMLElement>('.volt-agent-tasks-item.movable')];
		assert.deepStrictEqual(movable.map(row => row.dataset.label), ['Implement improvements', 'Rerun benchmarks']);
		movable[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
		assert.deepStrictEqual(orders, [['Rerun benchmarks', 'Implement improvements']]);
		view.set(layerTasksCard(card!, { meta: { order: 'sequential', tasks: {}, updatedAt: 1 } }));
		assert.strictEqual(view.element.querySelector('.volt-agent-tasks-order')?.textContent, 'Sequential');
		assert.strictEqual(view.element.querySelectorAll('.volt-agent-tasks-item.movable').length, 0);
	});

	test('hides with no to-dos and reports the change', () => {
		let changes = 0;
		const view = store.add(new AgentTasksCard(() => changes++));
		view.set(card);
		view.set(undefined);
		assert.strictEqual(view.visible, false);
		assert.strictEqual(view.element.classList.contains('hidden'), true);
		assert.strictEqual(changes, 2);
	});
});
