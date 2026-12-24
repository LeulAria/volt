/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildFleetQueue, buildFleetTasks, FLEET_TASK_RECENT_MS, fleetMatches } from '../../../common/audit/fleetTasks.js';
import { IOrchQueueItem, IOrchState, IOrchTask, IOrchThread } from '../../../common/orchestration/orchestrator.js';

suite('Volt fleet tasks and queue', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const MIN = 60_000;
	const NOW = 1_000 * 3_600_000;

	const task = (id: string, extra: Partial<IOrchTask> = {}): IOrchTask => ({
		id, source: 'volt', parentId: 'p', rootId: 'p', title: `Task ${id}`, role: 'general', origin: 'agent', brief: '', isolation: 'shared', depth: 1,
		createdAt: NOW - 10 * MIN, state: 'running', startedAt: NOW - 5 * MIN, steps: 0, files: [], delivery: 'report', rounds: 0, childId: `c-${id}`, ...extra,
	} as IOrchTask);
	const tasks = (...list: IOrchTask[]): Pick<IOrchState, 'tasks'> => ({ tasks: Object.fromEntries(list.map(item => [item.id, item])) });

	const item = (id: string, text: string, extra: Partial<IOrchQueueItem> = {}): IOrchQueueItem => ({ id, prompt: { text }, at: NOW - MIN, ...extra });
	const thread = (id: string, queue: IOrchQueueItem[], extra: Partial<IOrchThread> = {}): IOrchThread => ({ id, rootId: id, depth: 0, createdAt: 0, queue, inputs: [], turns: 0, handoffs: [], ...extra } as IOrchThread);

	test('subagents: waiting first, then running, then queued, then the ones that ended lately', () => {
		const rows = buildFleetTasks(tasks(
			task('run-old', { startedAt: NOW - 50 * MIN }),
			task('done', { state: 'completed', endedAt: NOW - MIN, result: '## Outcome\nAll tests pass.' }),
			task('ask', { state: 'waiting', waitingOn: 'approval' }),
			task('stale', { state: 'failed', endedAt: NOW - FLEET_TASK_RECENT_MS - 1 }),
			task('run-new', { startedAt: NOW - MIN }),
			task('wait-slot', { state: 'queued', startedAt: undefined }),
		), NOW);
		assert.deepStrictEqual(rows.map(row => row.taskId), ['ask', 'run-new', 'run-old', 'wait-slot', 'done']);
		assert.strictEqual(rows[0].stateLabel, 'Needs approval');
		assert.strictEqual(rows[4].detail, 'All tests pass.');
		assert.strictEqual(rows[1].cancellable, true);
		assert.strictEqual(rows[4].cancellable, false);
	});

	test('a row opens the subagent\'s own chat; a harness subagent opens the chat Volt keeps for it', () => {
		const rows = buildFleetTasks(tasks(
			task('v'),
			task('h', { source: 'harness', childId: undefined, usage: { tokens: 10, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.42 } }),
		), NOW);
		assert.strictEqual(rows.find(row => row.taskId === 'v')?.chatId, 'c-v');
		const harness = rows.find(row => row.taskId === 'h')!;
		assert.strictEqual(harness.chatId, 'agent-h');
		assert.strictEqual(harness.stopsTurn, true);
		assert.strictEqual(harness.usd, 0.42);
	});

	test('only subagents of listed chats, and at most the limit', () => {
		const state = tasks(task('a', { parentId: 'x', rootId: 'x' }), task('b', { parentId: 'y', rootId: 'y' }), task('c', { parentId: 'z', rootId: 'x' }));
		assert.deepStrictEqual(buildFleetTasks(state, NOW, { chats: new Set(['x']) }).map(row => row.taskId).sort(), ['a', 'c']);
		assert.strictEqual(buildFleetTasks(state, NOW, { limit: 2 }).length, 2);
	});

	test('queue: the user\'s messages of every chat, in each chat\'s order, oldest chat first', () => {
		const rows = buildFleetQueue({
			threads: {
				late: thread('late', [item('l1', 'Then deploy', { at: NOW - MIN })], { active: { id: 't', kind: 'prompt', prompt: { text: '' }, at: NOW, phase: 'running' } }),
				early: thread('early', [
					item('e1', 'Add   a\n test', { at: NOW - 9 * MIN, held: true }),
					item('n', 'Report from a subagent', { kind: 'notification' }),
					item('e2', 'Ship it', { at: NOW - 8 * MIN, prompt: { text: 'raw', display: { text: 'Ship it' } } }),
				], { pause: 'user' }),
			},
		});
		assert.deepStrictEqual(rows.map(row => [row.id, row.text, row.position, row.of]), [
			['early/e1', 'Add a test', 1, 2],
			['early/e2', 'Ship it', 2, 2],
			['late/l1', 'Then deploy', 1, 1],
		]);
		assert.strictEqual(rows[0].held, true);
		assert.strictEqual(rows[0].paused, 'user');
		assert.strictEqual(rows[2].behindTurn, true);
		assert.deepStrictEqual(buildFleetQueue({ threads: { early: thread('early', [item('e', 'x')]) } }, { chats: new Set(['other']) }), []);
	});

	test('the filter needs every word somewhere, ignoring case and accents', () => {
		assert.strictEqual(fleetMatches('', 'anything'), true);
		assert.strictEqual(fleetMatches('android BUILD', 'Android build', 'sh build.sh'), true);
		assert.strictEqual(fleetMatches('android deploy', 'Android build'), false);
		assert.strictEqual(fleetMatches('cafe', undefined, 'Caf\u00e9 menu'), true);
	});
});
