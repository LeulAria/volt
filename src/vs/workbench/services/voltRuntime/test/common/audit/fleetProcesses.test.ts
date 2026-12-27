/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IFleetBoardRow } from '../../../common/audit/fleetBoard.js';
import {
	buildFleetProcesses, fleetFixPrompt, fleetProcessBoard, fleetProcessCounts, fleetProcessQuietMs, fleetStats, FLEET_PROCESS_KEEP_MS, FLEET_PROCESS_QUIET_MS, IFleetJobInput, IFleetProcess, IFleetProcessMemo,
	IFleetTerminalInput, IFleetTimerInput, IFleetWatchedTaskInput, isFleetProcessLive, markFleetProcessesSeen, outputTail, rememberFleetProcesses,
} from '../../../common/audit/fleetProcesses.js';

suite('Volt fleet processes', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const MIN = 60_000;
	const NOW = 1_000 * 3_600_000;

	const terminal = (id: string, extra: Partial<IFleetTerminalInput> = {}): IFleetTerminalInput => ({
		id, chatId: 'a', command: `npm run ${id}`, label: id, cwd: '/repo', status: 'running', startedAt: NOW - 5 * MIN, lastActivity: NOW - 1_000, urls: [], kind: 'terminal', ...extra,
	});
	const job = (id: string, extra: Partial<IFleetJobInput> = {}): IFleetJobInput => ({ id, chatId: 'a', title: `Job ${id}`, source: 'watch', state: 'running', startedAt: NOW - 2 * MIN, ...extra });
	const timer = (id: string, extra: Partial<IFleetTimerInput> = {}): IFleetTimerInput => ({ id, chatId: 'a', title: `Timer ${id}`, state: 'waiting', schedule: 'every 1h', setAt: NOW - 10 * MIN, nextAt: NOW + 50 * MIN, waitFrom: NOW - 10 * MIN, ...extra });
	const task = (id: string, extra: Partial<IFleetWatchedTaskInput> = {}): IFleetWatchedTaskInput => ({
		id, chatId: 'a', title: 'Android build', command: './gradlew assembleDebug', state: 'running', attempts: [{ number: 1, terminalId: 'term-9' }], maxAttempts: 5, startedAt: NOW - 3 * MIN, snapshot: ['> Task :app:compile', ''], terminalId: 'term-9', ...extra,
	});
	const process = (id: string, extra: Partial<IFleetProcess> = {}): IFleetProcess => ({ id, kind: 'terminal', sourceId: id, chatId: 'a', title: id, state: 'running', startedAt: NOW - 5 * MIN, urls: [], ...extra });
	const ids = (list: readonly IFleetProcess[]) => list.map(item => item.id);

	test('one row per terminal, with its state, address and exit code', () => {
		const rows = buildFleetProcesses({
			terminals: [
				terminal('dev', { status: 'ready', urls: ['http://localhost:5173'] }),
				terminal('build', { status: 'completed', endedAt: NOW - MIN, exitCode: 0 }),
				terminal('test', { status: 'failed', endedAt: NOW, exitCode: 2, error: 'Error:   2 tests\n failed' }),
			],
		});
		assert.deepStrictEqual(rows.map(row => [row.id, row.kind, row.state]), [['terminal:dev', 'terminal', 'ready'], ['terminal:build', 'terminal', 'done'], ['terminal:test', 'terminal', 'failed']]);
		assert.deepStrictEqual(rows[0].urls, ['http://localhost:5173']);
		assert.strictEqual(rows[0].terminalId, 'dev');
		assert.strictEqual(rows[2].exitCode, 2);
		assert.strictEqual(rows[2].error, 'Error: 2 tests failed');
		assert.strictEqual(isFleetProcessLive(rows[0].state), true);
		// Not said to be up yet, but printing: running.
		assert.deepStrictEqual(buildFleetProcesses({ terminals: [terminal('a', { status: 'starting' }), terminal('b', { status: 'starting', lastActivity: NOW - 5 * MIN })] }).map(row => row.state), ['running', 'starting']);
		assert.strictEqual(isFleetProcessLive(rows[1].state), false);
	});

	test('an agent\'s background command takes its job row\'s last line and progress, and is listed once', () => {
		const rows = buildFleetProcesses({
			terminals: [terminal('bg-1', { kind: 'agent-task', command: 'eas build -p android', label: 'eas', outputFile: '/tmp/out.log' })],
			jobs: [job('task:bg-1', { source: 'agent-task', terminalId: 'bg-1', line: 'Uploading 40%', progress: 0.4 })],
		});
		assert.strictEqual(rows.length, 1);
		assert.strictEqual(rows[0].id, 'command:bg-1');
		assert.strictEqual(rows[0].kind, 'command');
		assert.strictEqual(rows[0].line, 'Uploading 40%');
		assert.strictEqual(rows[0].progress, 0.4);
		assert.strictEqual(rows[0].outputFile, '/tmp/out.log');
	});

	test('a watched task hides the terminals of its attempts and reports where it stands', () => {
		const rows = buildFleetProcesses({
			terminals: [terminal('term-8', { status: 'failed' }), terminal('term-9', { urls: ['http://localhost:8081'], cwd: '/app' }), terminal('other')],
			tasks: [task('w1', { state: 'fixing', attempts: [{ number: 1, terminalId: 'term-8', reason: 'boom' }, { number: 2, terminalId: 'term-9' }], note: 'Asked the agent to fix it' })],
		});
		assert.deepStrictEqual(ids(rows), ['task:w1', 'terminal:other']);
		assert.strictEqual(rows[0].state, 'fixing');
		assert.strictEqual(rows[0].attempt, 2);
		assert.strictEqual(rows[0].maxAttempts, 5);
		assert.strictEqual(rows[0].line, '> Task :app:compile');
		assert.strictEqual(rows[0].cwd, '/app');
		assert.deepStrictEqual(rows[0].urls, ['http://localhost:8081']);
		assert.strictEqual(rows[0].note, 'Asked the agent to fix it');

		const ended = buildFleetProcesses({ tasks: [task('w2', { state: 'stuck', attempts: [{ number: 3, terminalId: undefined, reason: 'Same error' }], endedAt: NOW }), task('w3', { state: 'passed', endedAt: NOW })] });
		assert.deepStrictEqual(ended.map(row => [row.state, row.error]), [['failed', 'Same error'], ['done', undefined]]);
	});

	test('watched jobs and timers', () => {
		const rows = buildFleetProcesses({
			jobs: [job('j1', { check: 'gh run view 1', progress: 0.5 }), job('j2', { state: 'timedOut', endedAt: NOW }), job('j3', { state: 'broken', endedAt: NOW })],
			timers: [timer('t1'), timer('t2', { state: 'running', command: 'curl -s localhost' })],
		});
		assert.deepStrictEqual(rows.map(row => [row.id, row.kind, row.state]), [
			['watch:j1', 'watch', 'running'], ['watch:j2', 'watch', 'failed'], ['watch:j3', 'watch', 'failed'], ['timer:t1', 'timer', 'scheduled'], ['timer:t2', 'timer', 'running'],
		]);
		assert.strictEqual(rows[0].command, 'gh run view 1');
		assert.strictEqual(rows[1].error, 'Timed out');
		assert.strictEqual(rows[3].nextAt, NOW + 50 * MIN);
		assert.strictEqual(rows[3].schedule, 'every 1h');
	});

	test('a finished process is remembered until it is seen, also after its service forgets it', () => {
		const done = process('b', { state: 'done', endedAt: NOW - MIN });
		let memo = rememberFleetProcesses(new Map(), [process('a'), done], NOW);
		assert.deepStrictEqual([...memo.keys()], ['b']);
		assert.deepStrictEqual(ids(fleetProcessBoard([process('a'), done], memo).finished), ['b']);

		// Its service forgot it (the agent was told): still listed.
		memo = rememberFleetProcesses(memo, [process('a')], NOW);
		assert.deepStrictEqual(ids(fleetProcessBoard([process('a')], memo).finished), ['b']);

		// Seen: gone, and it does not come back.
		memo = rememberFleetProcesses(markFleetProcessesSeen(memo, ['b']), [process('a')], NOW);
		assert.strictEqual(memo.size, 0);
	});

	test('a seen one stays hidden while its service still lists it', () => {
		const done = process('b', { state: 'failed', endedAt: NOW });
		let memo = markFleetProcessesSeen(rememberFleetProcesses(new Map(), [done], NOW), ['b']);
		memo = rememberFleetProcesses(memo, [done], NOW + MIN);
		assert.strictEqual(memo.get('b')?.seen, true);
		assert.deepStrictEqual(fleetProcessBoard([done], memo).finished, []);
	});

	test('stopped and old ones are no news; one that runs again or vanished while running is forgotten', () => {
		const memo = rememberFleetProcesses(new Map(), [
			process('stopped', { state: 'stopped', endedAt: NOW }),
			process('old', { state: 'done', endedAt: NOW - FLEET_PROCESS_KEEP_MS - 1 }),
			process('fresh', { state: 'done', endedAt: NOW - 1 }),
		], NOW);
		assert.deepStrictEqual([...memo.values()].filter(entry => !entry.seen).map(entry => entry.process.id), ['fresh']);

		// Restarted: the same id runs again.
		const again = rememberFleetProcesses(memo, [process('fresh')], NOW);
		assert.strictEqual(again.has('fresh'), false);

		// Unseen, forgotten by its service, then older than the keep time.
		const later = rememberFleetProcesses(memo, [], NOW + FLEET_PROCESS_KEEP_MS);
		assert.strictEqual(later.size, 0);
	});

	test('the memory keeps the output it had and only so many unseen ones', () => {
		const first: ReadonlyMap<string, IFleetProcessMemo> = new Map([['a', { process: process('a', { state: 'done', endedAt: NOW - 5 }), tail: 'BUILD SUCCESSFUL' }]]);
		const kept = rememberFleetProcesses(first, [process('a', { state: 'done', endedAt: NOW - 5 })], NOW);
		assert.strictEqual(kept.get('a')?.tail, 'BUILD SUCCESSFUL');

		const many = [1, 2, 3, 4].map(n => process(`p${n}`, { state: 'done', endedAt: NOW - n }));
		const capped = rememberFleetProcesses(new Map(), many, NOW, { keep: 2 });
		assert.deepStrictEqual(ids(fleetProcessBoard(many, capped).finished), ['p1', 'p2']);
		// Unlisted ones beyond the cap are dropped.
		const dropped = rememberFleetProcesses(rememberFleetProcesses(new Map(), many, NOW), [], NOW, { keep: 2 });
		assert.deepStrictEqual([...dropped.keys()].sort(), ['p1', 'p2']);
	});

	test('the board: input first, the newest next, timers last by when they fire; finished by when they ended', () => {
		const current = [
			process('old', { startedAt: NOW - 60 * MIN }),
			process('timer-late', { kind: 'timer', state: 'scheduled', nextAt: NOW + 30 * MIN }),
			process('ask', { state: 'attention', startedAt: NOW - 90 * MIN }),
			process('timer-soon', { kind: 'timer', state: 'scheduled', nextAt: NOW + MIN }),
			process('new', { startedAt: NOW - MIN }),
			process('done-early', { state: 'done', endedAt: NOW - 10 * MIN }),
			process('done-late', { state: 'failed', endedAt: NOW - MIN }),
		];
		const board = fleetProcessBoard(current, rememberFleetProcesses(new Map(), current, NOW));
		assert.deepStrictEqual(ids(board.running), ['ask', 'new', 'old', 'timer-soon', 'timer-late']);
		assert.deepStrictEqual(ids(board.finished), ['done-late', 'done-early']);
		assert.deepStrictEqual([...fleetProcessCounts(board)], [['a', 5]]);
	});

	test('a running command that prints nothing for a while is called quiet', () => {
		assert.strictEqual(fleetProcessQuietMs(process('a', { lastActivity: NOW - 1_000 }), NOW), undefined);
		assert.strictEqual(fleetProcessQuietMs(process('a', { lastActivity: NOW - FLEET_PROCESS_QUIET_MS - 5 }), NOW), FLEET_PROCESS_QUIET_MS + 5);
		// A server that is up, a timer and a job Volt polls are quiet by nature.
		assert.strictEqual(fleetProcessQuietMs(process('a', { state: 'ready', lastActivity: 0 }), NOW), undefined);
		assert.strictEqual(fleetProcessQuietMs(process('a', { kind: 'timer', lastActivity: 0 }), NOW), undefined);
		assert.strictEqual(fleetProcessQuietMs(process('a', { kind: 'watch', lastActivity: 0 }), NOW), undefined);
		assert.strictEqual(fleetProcessQuietMs(process('a'), NOW), undefined);
	});

	test('output tails', () => {
		assert.strictEqual(outputTail('a\r\nb  \n\n\n'), 'a\nb');
		assert.strictEqual(outputTail(['1', '2', '3', '4'].join('\n'), 2), '3\n4');
		assert.strictEqual(outputTail('x'.repeat(50), 40, 10).length, 10);
		assert.strictEqual(outputTail(''), '');
	});

	test('the fix request names the command, how it failed and the end of its output', () => {
		const text = fleetFixPrompt(process('a', { title: 'Android build', command: './gradlew assembleDebug', state: 'failed', exitCode: 1, error: 'Compilation failed' }), 'e: Unresolved reference\nFAILED\n');
		assert.match(text, /"Android build" \(`\.\/gradlew assembleDebug`\) exited with code 1: Compilation failed\./);
		assert.match(text, /```\ne: Unresolved reference\nFAILED\n```/);
		assert.match(text, /fix the cause and run it again/);
		const bare = fleetFixPrompt(process('a', { title: 'npm test', command: 'npm test', state: 'failed' }), undefined);
		assert.match(bare, /^The background command `npm test` failed\./);
		assert.doesNotMatch(bare, /```/);
	});

	test('stats count each checkout once and keep timers apart', () => {
		const row = (id: string, extra: Partial<IFleetBoardRow> = {}): IFleetBoardRow => ({ id, title: id, state: 'idle', project: 'volt', repo: 'repo', task: '', at: NOW, ...extra });
		const rows = [
			row('a', { state: 'working', checkout: '/repo', changed: 4, subagents: 2, queued: 1 }),
			row('b', { state: 'delegating', checkout: '/repo/', changed: 4 }),
			row('c', { state: 'needsInput', checkout: '/wt', changed: 0 }),
			row('d', { checkout: '/unread' }),
		];
		const current = [process('p1'), process('t', { kind: 'timer', state: 'scheduled', nextAt: NOW + 1 }), process('f', { state: 'failed', endedAt: NOW }), process('g', { state: 'done', endedAt: NOW })];
		const stats = fleetStats(rows, 3, fleetProcessBoard(current, rememberFleetProcesses(new Map(), current, NOW)));
		assert.deepStrictEqual(stats, { agents: 4, working: 2, needsYou: 3, subagents: 2, queued: 1, background: 1, timers: 1, finished: 2, finishedFailed: 1, changed: 4, checkouts: 1 });
		assert.strictEqual(fleetStats([row('d', { checkout: '/unread' })], 0, { running: [], finished: [] }).changed, undefined);
	});
});
