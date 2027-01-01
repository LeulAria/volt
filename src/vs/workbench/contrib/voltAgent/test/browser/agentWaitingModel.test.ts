/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IAgentJobWait } from '../../browser/jobs/agentJobWaits.js';
import type { IAgentTimer } from '../../browser/jobs/agentTimers.js';
import { agentWaitStatus, agentWaitStopLabel, agentWaitSummary, collectAgentWaits, IAgentWaitSources, jobProgressText } from '../../browser/jobs/agentWaitingModel.js';
import type { IWatchedTaskView } from '../../browser/terminals/agentWatchedTasks.js';
import type { IAgentPrLink } from '../../common/agentPullRequests.js';

const NOW = 1_000_000;

function job(id: string, over: Partial<IAgentJobWait> = {}): IAgentJobWait {
	return { id, chatId: 'chat', title: `Job ${id}`, source: 'watch', state: 'running', startedAt: NOW - 60_000, ...over };
}

function timer(id: string, over: Partial<IAgentTimer> = {}): IAgentTimer {
	return { source: 'timer', id, chatId: 'chat', title: `Timer ${id}`, state: 'waiting', schedule: 'every 1h', setAt: NOW - 10_000, nextAt: NOW + 272_000, waitFrom: NOW - 10_000, fired: 0, maxFires: undefined, wakes: true, ...over };
}

function task(id: string, over: Partial<IWatchedTaskView> = {}): IWatchedTaskView {
	return { id, chatId: 'chat', title: `Task ${id}`, command: 'npm test', state: 'running', attempts: [], maxAttempts: 5, startedAt: NOW - 30_000, checkEveryMs: 10_000, snapshot: [], ...over };
}

function pullRequest(number: number, watched: boolean, checks?: { total: number; pending: number }): IAgentPrLink {
	return {
		key: `github.com/volt/volt#${number}`,
		number,
		...(watched ? { watch: { startedAt: NOW - 120_000 } } : {}),
		...(checks ? { snapshot: { checks } } : {}),
	} as unknown as IAgentPrLink;
}

const nothing: IAgentWaitSources = { jobs: [], tasks: [], pullRequests: [], timers: [] };

suite('Agent waiting chip model', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('nothing waits: nothing to show', () => {
		assert.deepStrictEqual(collectAgentWaits(nothing), []);
		assert.strictEqual(agentWaitSummary([], NOW), '');
	});

	test('a job shows its own progress when its check prints one, else how long it has run', () => {
		assert.strictEqual(jobProgressText({ line: '3/16 jobs', progress: 3 / 16 }), '3/16 jobs');
		assert.strictEqual(jobProgressText({ line: '40%', progress: 0.4 }), '40%');
		assert.strictEqual(jobProgressText({ line: 'Compiling the whole workspace, package 3 of 16, please wait', progress: 3 / 16 }), '19%', 'a long line gives way to the share it names');
		assert.strictEqual(jobProgressText({ line: 'still queued' }), undefined, 'a line with no progress in it is not progress');
		const [counted, quiet] = collectAgentWaits({ ...nothing, jobs: [job('a', { line: '3/16 jobs', progress: 3 / 16, startedAt: NOW - 90_000 }), job('b', { line: 'still queued' })] });
		assert.strictEqual(agentWaitStatus(counted, NOW), '3/16 jobs');
		assert.strictEqual(agentWaitStatus(quiet, NOW), '1:00');
	});

	test('only what still runs is a wait', () => {
		const waits = collectAgentWaits({
			jobs: [job('done', { state: 'done' }), job('failed', { state: 'failed' }), job('broken', { state: 'broken' }), job('timedOut', { state: 'timedOut' }), job('live')],
			tasks: [task('passed', { state: 'passed' }), task('stuck', { state: 'stuck' }), task('fixing', { state: 'fixing', attempts: [{}, {}] as unknown as IWatchedTaskView['attempts'] })],
			pullRequests: [pullRequest(7, false), pullRequest(12, true, { total: 5, pending: 3 })],
			timers: [timer('t')],
		});
		assert.deepStrictEqual(waits.map(wait => `${wait.kind}:${wait.id}`), ['job:live', 'task:fixing', 'pullRequest:github.com/volt/volt#12', 'timer:t']);
		assert.deepStrictEqual(waits.map(wait => agentWaitStatus(wait, NOW)), ['1:00', 'fixing, attempt 2/5', '2/5 checks', 'in 4:32']);
	});

	test('work in progress comes first, oldest first; then pull requests; then timers, the next to fire first', () => {
		const waits = collectAgentWaits({
			jobs: [job('new', { startedAt: NOW - 5_000 }), job('old', { startedAt: NOW - 500_000, source: 'agent-task' })],
			tasks: [task('mid', { startedAt: NOW - 50_000, terminalId: 'term-1' })],
			pullRequests: [pullRequest(3, true)],
			timers: [timer('later', { nextAt: NOW + 900_000 }), timer('soon', { nextAt: NOW + 5_000 }), timer('now', { nextAt: NOW, state: 'running' })],
		});
		assert.deepStrictEqual(waits.map(wait => wait.id), ['old', 'mid', 'new', 'github.com/volt/volt#3', 'now', 'soon', 'later']);
		assert.deepStrictEqual(waits.filter(wait => wait.openable).map(wait => wait.id), ['old', 'mid'], 'a background command and a task with a terminal have output to open');
		assert.strictEqual(agentWaitStatus(waits[3], NOW), '', 'a pull request with no checks running is watched until it merges: no clock');
		assert.strictEqual(agentWaitSummary(waits.slice(3, 4), NOW), 'Waiting: Watching pull request #3');
		assert.strictEqual(agentWaitStatus(waits[4], NOW), 'running');
		assert.strictEqual(agentWaitStatus(waits[5], NOW), 'in 0:05');
	});

	test('the chip says the first wait and how many more; each kind says what its stop does', () => {
		const waits = collectAgentWaits({ ...nothing, jobs: [job('ci', { title: 'Waiting for CI on main', line: '3/16 jobs', progress: 3 / 16 })], timers: [timer('a'), timer('b')] });
		assert.strictEqual(agentWaitSummary(waits, NOW), 'Waiting: Waiting for CI on main, 3/16 jobs, and 2 more');
		assert.strictEqual(agentWaitSummary(waits.slice(0, 1), NOW), 'Waiting: Waiting for CI on main, 3/16 jobs');
		const labels = collectAgentWaits({ jobs: [job('j')], tasks: [task('t')], pullRequests: [pullRequest(1, true)], timers: [timer('x')] }).map(agentWaitStopLabel);
		assert.strictEqual(new Set(labels).size, 4);
		assert.ok(labels[0].includes('keeps running'), labels[0]);
		assert.ok(labels[3].includes('never fires again'), labels[3]);
	});
});
