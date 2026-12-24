/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { agoText, matchChat, nextRunText, shortSchedule, shortSpan, standingOrderRows, wantsStandingOrder } from '../../../common/audit/standingOrders.js';
import { IAutomation, IAutomationRun, IAutomationTrigger } from '../../../common/automations/automations.js';

const MINUTE = 60_000;
const NOW = new Date(2026, 10, 4, 12, 0).getTime();

function every(minutes: number, id = 't'): IAutomationTrigger {
	return { id, provider: 'schedule', event: 'minutes', schedule: { type: 'interval', everyMs: minutes * MINUTE } };
}

function automation(id: string, over: Partial<IAutomation> = {}): IAutomation {
	return { id, name: id, instructions: 'say hello', enabled: true, triggers: [every(10)], repositories: [], tools: [], createdAt: 0, updatedAt: 0, createdBy: 'You', nextRuns: { t: NOW + 4 * MINUTE }, runs: [], runCount: 0, ...over };
}

function run(id: string, at: number, status: IAutomationRun['status'], over: Partial<IAutomationRun> = {}): IAutomationRun {
	return { id, at, status, provider: 'schedule', label: 'Every 10 minutes', ...over };
}

suite('Volt standing orders', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('hears orders that outlive the turn', () => {
		for (const text of [
			'send hello to that chat every 10 minutes',
			'check the deploy every hour and tell me',
			'each hour, post the queue depth',
			'summarise my inbox every morning',
			'run the link checker daily at 9',
			'check the status page hourly',
			'whenever the build fails, ping me',
			'every time a PR opens let me know',
			'keep checking the migration and tell me when it is done',
			'remind me in 20 minutes to stretch',
			'remind me at 5 to call the bank',
			'say hi until I say stop',
			'ping the server once a minute',
			'every other day send me the open issues',
			'Every Monday post the changelog',
		]) {
			assert.strictEqual(wantsStandingOrder(text), true, text);
		}
	});

	test('one-off phrasing is not an order', () => {
		for (const text of [
			'',
			'update every file in src to use the new import',
			'make every test pass',
			'run every test in the suite',
			'How do I run it every time before commit?',
			'how can I make a cron job that runs every 10 minutes',
			'what does "every 5 minutes" mean in this cron line',
			'it crashes every time I open the settings page',
			'the page reloads whenever I save',
			'do it whenever you can',
			'remind me what this function does',
			'the daily build is red, fix it',
			'rename every hour-related variable',
			'add a weekly report page',
			'fix the bug and keep the server running',
		]) {
			assert.strictEqual(wantsStandingOrder(text), false, text);
		}
	});

	test('rows: only the chat\'s orders, active first by next run, paused last', () => {
		const rows = standingOrderRows([
			automation('later', { threadId: 'chat', nextRuns: { t: NOW + 30 * MINUTE } }),
			automation('other', { threadId: 'someone-else' }),
			automation('paused', { threadId: 'chat', enabled: false }),
			automation('soon', { sourceThreadId: 'chat', nextRuns: { t: NOW + 4 * MINUTE } }),
			automation('elsewhere', { sourceThreadId: 'chat', threadId: 'b', nextRuns: { t: NOW + 10 * MINUTE } }),
		], 'chat', NOW, id => id === 'b' ? 'Release notes' : undefined);
		assert.deepStrictEqual(rows.map(row => row.id), ['soon', 'elsewhere', 'later', 'paused']);
		assert.deepStrictEqual(rows.map(row => row.target), ['new', 'elsewhere', 'here', 'here']);
		assert.strictEqual(rows[1].targetTitle, 'Release notes');
		assert.strictEqual(rows[0].nextRunAt, NOW + 4 * MINUTE);
		assert.strictEqual(rows[3].nextRunAt, undefined, 'a paused order has no next run');
		assert.strictEqual(rows[0].schedule, 'every 10 min');
		assert.deepStrictEqual(standingOrderRows([automation('a', { threadId: 'chat' })], undefined, NOW), []);
	});

	test('rows: last run and the five newest runs, skipped ones left out', () => {
		const runs = [
			run('r1', NOW - 60 * MINUTE, 'succeeded'),
			run('r2', NOW - 50 * MINUTE, 'succeeded'),
			run('r3', NOW - 40 * MINUTE, 'failed', { error: 'The chat refused the prompt.' }),
			run('r4', NOW - 30 * MINUTE, 'succeeded', { threadId: 'chat', turnId: 'turn-4' }),
			run('r5', NOW - 20 * MINUTE, 'succeeded'),
			run('r6', NOW - 10 * MINUTE, 'failed', { error: 'Its chat was deleted.', finishedAt: NOW - 9 * MINUTE }),
			run('s1', NOW - 5 * MINUTE, 'skipped'),
		];
		const [row] = standingOrderRows([automation('a', { threadId: 'chat', runs, runCount: 6 })], 'chat', NOW);
		assert.deepStrictEqual(row.lastRun, { status: 'failed', at: NOW - 9 * MINUTE, error: 'Its chat was deleted.' });
		assert.strictEqual(row.runCount, 6);
		assert.deepStrictEqual(row.recent.map(entry => entry.at), [10, 20, 30, 40, 50].map(minutes => NOW - minutes * MINUTE));
		assert.deepStrictEqual(row.recent[2], { status: 'succeeded', at: NOW - 30 * MINUTE, threadId: 'chat', turnId: 'turn-4' });
		assert.deepStrictEqual(row.recent[3], { status: 'failed', at: NOW - 40 * MINUTE, error: 'The chat refused the prompt.' });
		assert.strictEqual(standingOrderRows([automation('b', { threadId: 'chat' })], 'chat', NOW)[0].lastRun, undefined);
	});

	test('schedules in a few words', () => {
		assert.strictEqual(shortSchedule([every(1)]), 'every minute');
		assert.strictEqual(shortSchedule([every(10)]), 'every 10 min');
		assert.strictEqual(shortSchedule([every(60)]), 'every hour');
		assert.strictEqual(shortSchedule([every(120)]), 'every 2 hr');
		assert.strictEqual(shortSchedule([every(1440)]), 'every day');
		assert.strictEqual(shortSchedule([every(2880)]), 'every 2 days');
		assert.strictEqual(shortSchedule([{ id: 'd', provider: 'schedule', event: 'daily', schedule: { type: 'daily', time: '09:00' } }]), 'every day at 09:00');
		assert.strictEqual(shortSchedule([{ id: 'w', provider: 'schedule', event: 'weekly', schedule: { type: 'weekly', weekdays: [1, 2, 3, 4, 5], time: '18:30' } }]), 'weekdays at 18:30');
		assert.strictEqual(shortSchedule([{ id: 'g', provider: 'github', event: 'pull_request.opened' }, every(15)]), 'every 15 min +1', 'the schedule leads');
		assert.strictEqual(shortSchedule([]), 'no schedule');
	});

	test('spans and when', () => {
		assert.strictEqual(shortSpan(40_000), '40s');
		assert.strictEqual(shortSpan(4 * MINUTE), '4m');
		assert.strictEqual(shortSpan(3 * 60 * MINUTE), '3h');
		assert.strictEqual(shortSpan(72 * 60 * MINUTE), '3d');
		assert.strictEqual(nextRunText(NOW + 4 * MINUTE, NOW), 'next in 4m');
		assert.strictEqual(nextRunText(NOW - 1000, NOW), 'due now');
		assert.strictEqual(agoText(NOW - 3 * MINUTE, NOW), '3m ago');
		assert.strictEqual(agoText(NOW - 2000, NOW), 'just now');
	});

	test('a chat by id or exact title; unknown and shared titles say what is close', () => {
		const chats = [
			{ id: 'agent-1', title: 'Release notes' },
			{ id: 'agent-2', title: 'Deploy watch' },
			{ id: 'agent-3', title: 'Deploy watch' },
			{ id: 'agent-4', title: 'Release checklist' },
		];
		assert.deepStrictEqual(matchChat('agent-2', chats), { id: 'agent-2', title: 'Deploy watch' });
		assert.deepStrictEqual(matchChat('  release NOTES ', chats), { id: 'agent-1', title: 'Release notes' });
		const shared = matchChat('Deploy watch', chats);
		assert.ok('error' in shared && shared.error.startsWith('2 chats are titled "Deploy watch"') && shared.error.includes('agent-2') && shared.error.includes('agent-3'));
		const unknown = matchChat('release', chats);
		assert.ok('error' in unknown && unknown.error.includes('"Release notes" (agent-1)') && unknown.error.includes('"Release checklist" (agent-4)') && !unknown.error.includes('agent-2'));
		const none = matchChat('zzz', chats);
		assert.ok('error' in none && !none.error.includes('Close:'));
	});
});
