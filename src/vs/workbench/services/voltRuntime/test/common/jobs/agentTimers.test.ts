/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import {
	describeTimer, formatTimerCountdown, formatTimerSpan, IAgentTimerSpec, MAX_TIMER_FIRES, nextTimerDelay, parseTimerArgs, parseTimerDuration, timerRunLabel, timerRunLine, timerWakeMessage,
} from '../../../common/jobs/agentTimers.js';

function spec(args: Record<string, unknown>): IAgentTimerSpec {
	const parsed = parseTimerArgs({ title: 'Check deploy', message: 'Look at the deploy.', ...args });
	assert.ok(!('error' in parsed), 'error' in parsed ? parsed.error : '');
	return parsed;
}

function error(args: Record<string, unknown>): string {
	const parsed = parseTimerArgs(args);
	assert.ok('error' in parsed, 'expected an error');
	return parsed.error;
}

/** Every wait of the timer, in order (the first `limit` of a timer that never ends). */
function waits(timer: IAgentTimerSpec, limit = 8): number[] {
	const all: number[] = [];
	for (let fired = 0; fired < limit; fired++) {
		const next = nextTimerDelay(timer, fired);
		if (next === undefined) {
			break;
		}
		all.push(next);
	}
	return all;
}

suite('Volt agent timers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads durations the way agents and people write them', () => {
		assert.strictEqual(parseTimerDuration('5m'), 300_000);
		assert.strictEqual(parseTimerDuration('90s'), 90_000);
		assert.strictEqual(parseTimerDuration('1h30m'), 5_400_000);
		assert.strictEqual(parseTimerDuration('1.5 hours'), 5_400_000);
		assert.strictEqual(parseTimerDuration('2 hours 5 minutes'), 7_500_000);
		assert.strictEqual(parseTimerDuration('2 hours and 5 minutes'), 7_500_000);
		assert.strictEqual(parseTimerDuration('every 10 min'), 600_000);
		assert.strictEqual(parseTimerDuration('in 5 minutes'), 300_000);
		assert.strictEqual(parseTimerDuration('1 day'), 86_400_000);
		assert.strictEqual(parseTimerDuration(30), 30_000, 'a bare number is seconds');
		assert.strictEqual(parseTimerDuration('45'), 45_000);
		assert.strictEqual(parseTimerDuration('soon'), undefined);
		assert.strictEqual(parseTimerDuration('5 parsecs'), undefined);
		assert.strictEqual(parseTimerDuration('5m later'), undefined);
		assert.strictEqual(parseTimerDuration(''), undefined);
		assert.strictEqual(parseTimerDuration(0), undefined);
	});

	test('a single wait fires once', () => {
		const timer = spec({ after: '5m' });
		assert.deepStrictEqual(waits(timer), [300_000]);
		assert.strictEqual(timer.maxFires, 1);
		assert.strictEqual(describeTimer(timer), 'once, in 5m');
	});

	test('every repeats until cancelled, or a number of times', () => {
		const hourly = spec({ every: '1h' });
		assert.deepStrictEqual(waits(hourly, 3), [3_600_000, 3_600_000, 3_600_000]);
		assert.strictEqual(hourly.maxFires, undefined);
		assert.strictEqual(describeTimer(hourly), 'every 1h');
		assert.ok(nextTimerDelay(hourly, MAX_TIMER_FIRES) === undefined, 'even a timer without an end has a last fire');
		const thrice = spec({ every: '10m', times: 3 });
		assert.deepStrictEqual(waits(thrice), [600_000, 600_000, 600_000]);
		assert.strictEqual(describeTimer(thrice), 'every 10m, 3 times');
	});

	test('a first wait, then a repeat', () => {
		const timer = spec({ after: '30s', every: '5m', times: 3 });
		assert.deepStrictEqual(waits(timer), [30_000, 300_000, 300_000]);
		assert.strictEqual(describeTimer(timer), 'after 30s, then every 5m, 3 times');
	});

	test('a list of waits: five minutes, then twenty-five, then ten', () => {
		const timer = spec({ delays: ['5m', '25m', '10m'] });
		assert.deepStrictEqual(waits(timer), [300_000, 1_500_000, 600_000]);
		assert.strictEqual(timer.maxFires, 3);
		assert.strictEqual(describeTimer(timer), 'after 5m, then 25m, then 10m');
	});

	test('refuses what it cannot keep', () => {
		assert.match(error({ message: 'x', after: '5m' }), /title/);
		assert.match(error({ title: 'T', after: '5m' }), /message/);
		assert.match(error({ title: 'T', message: 'x' }), /Say when/);
		assert.match(error({ title: 'T', message: 'x', after: 'soon' }), /not a duration/);
		assert.match(error({ title: 'T', message: 'x', after: '1s' }), /too short/);
		assert.match(error({ title: 'T', message: 'x', every: '5s' }), /too short/);
		assert.match(error({ title: 'T', message: 'x', after: '30 days' }), /automation/);
		assert.match(error({ title: 'T', message: 'x', every: '1h', times: 0 }), /times/);
		assert.match(error({ title: 'T', after: '5m', wake: false }), /command/);
	});

	test('a command alone is enough, with or without a call back', () => {
		assert.strictEqual(spec({ message: undefined, after: '5m', command: 'npm test' }).command, 'npm test');
		assert.strictEqual(spec({ message: undefined, every: '1h', command: 'curl -s localhost', wake: false }).wake, false);
	});

	test('spans, countdowns and run labels', () => {
		assert.strictEqual(formatTimerSpan(45_000), '45s');
		assert.strictEqual(formatTimerSpan(300_000), '5m');
		assert.strictEqual(formatTimerSpan(330_000), '5m 30s');
		assert.strictEqual(formatTimerSpan(5_400_000), '1h 30m');
		assert.strictEqual(formatTimerSpan(7 * 86_400_000), '7d');
		assert.strictEqual(formatTimerCountdown(42_000), '0:42');
		assert.strictEqual(formatTimerCountdown(272_000), '4:32');
		assert.strictEqual(formatTimerCountdown(3_723_000), '1:02:03');
		assert.strictEqual(formatTimerCountdown(-5), '0:00');
		assert.strictEqual(timerRunLabel(2, 5), 'run 2 of 5');
		assert.strictEqual(timerRunLabel(7, undefined), 'run 7');
		assert.strictEqual(timerRunLabel(1, 1), 'fired');
	});

	test('the call back carries the note, what the command printed, and what comes next', () => {
		const timer = spec({ delays: ['5m', '25m'], command: 'npm test' });
		const first = timerWakeMessage({ id: 'timer-1', spec: timer, fired: 1, nextMs: 1_500_000, run: { output: 'a\n\n12 passing\n', exitCode: 0 } });
		assert.ok(first.text.startsWith('[Volt] Timer "Check deploy" fired (run 1 of 2, timer-1; set after 5m, then 25m).'));
		assert.ok(first.text.includes('note to yourself: Look at the deploy.'));
		assert.ok(first.text.includes('Volt ran `npm test` for you; it exited 0.'));
		assert.ok(first.text.includes('12 passing'));
		assert.ok(first.text.includes('It fires again in 25m'));
		assert.strictEqual(first.summary, 'Check deploy · run 1 of 2');
		const last = timerWakeMessage({ id: 'timer-1', spec: timer, fired: 2, nextMs: undefined, run: { output: '', exitCode: 1 } });
		assert.ok(last.text.includes('it exited 1. It printed nothing.'));
		assert.ok(last.text.includes('That was its last run.'));
		const refused = timerWakeMessage({ id: 'timer-1', spec: timer, fired: 1, nextMs: 5, run: { output: '', exitCode: undefined, refused: 'outside the sandbox' } });
		assert.ok(refused.text.includes('Volt could not run `npm test`: outside the sandbox.'));
	});

	test('what a command did, in a line', () => {
		assert.strictEqual(timerRunLine({ output: 'x\n12 passing\n', exitCode: 0 }), 'ok · 12 passing');
		assert.strictEqual(timerRunLine({ output: '', exitCode: 2 }), 'exit 2');
		assert.strictEqual(timerRunLine({ output: 'x', exitCode: undefined, timedOut: true }), 'Stopped: took too long');
	});
});
