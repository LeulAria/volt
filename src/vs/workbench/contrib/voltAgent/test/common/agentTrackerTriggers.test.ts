/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerIssue } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { addTrackerTriggerKeys, DEFAULT_TRACKER_TRIGGER, isTrackerTriggerChatWorking, isTrackerTriggerLeaseFree, ITrackerTrigger, ITrackerTriggerFilter, matchesTrackerTrigger, mergeTrackerTriggerAnswers, readTrackerTrigger, readTrackerTriggers, selectTrackerTriggerStarts, TRACKER_TRIGGER_HANDLED_MAX, TRACKER_TRIGGER_LEASE_MS, TRACKER_TRIGGER_START_GRACE_MS, trackerTriggerFilterSummary, trackerTriggerIntervalLabel, trackerTriggerQueries, trackerTriggerScope, trackerTriggerSkips, trackerTriggerSummary, writeTrackerTrigger } from '../../common/agentTrackerTriggers.js';

suite('Volt - tracker triggers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const filter = (change: Partial<ITrackerTriggerFilter> = {}): ITrackerTriggerFilter => ({ ...DEFAULT_TRACKER_TRIGGER.filter, ...change });
	const trigger = (change: Partial<ITrackerTrigger> = {}): ITrackerTrigger => ({ ...DEFAULT_TRACKER_TRIGGER, ...change });
	const me = { id: 'u1', login: 'ada', name: 'Ada' };

	function issue(id: string, change: Partial<IVoltTrackerIssue> = {}): IVoltTrackerIssue {
		return {
			key: `linear:${id}`,
			ref: { provider: 'linear', host: 'linear.app', id },
			label: id,
			title: 'Login page crashes',
			url: `https://linear.app/x/issue/${id}`,
			state: 'open',
			stateName: 'Todo',
			assignees: ['Ada'],
			labels: [],
			id,
			connectionId: 'c1',
			status: { id: 's1', name: 'Todo', category: 'open' },
			assigneeUsers: [{ id: 'u1', name: 'Ada' }],
			labelItems: [],
			groupings: [],
			...change,
		};
	}

	suite('the setting', () => {

		test('what is missing or wrong takes its default', () => {
			for (const value of [undefined, null, 'on', [], {}, { enabled: 'yes', pollInterval: 'fast', filter: [], start: 'later', maxRunning: NaN, startExisting: 1, project: '  ' }]) {
				assert.deepStrictEqual(readTrackerTrigger(value), DEFAULT_TRACKER_TRIGGER);
			}
		});

		test('numbers stay within bounds and names are cleaned', () => {
			assert.deepStrictEqual(readTrackerTrigger({
				enabled: true, pollInterval: 5, maxRunning: 99, start: 'draft', startExisting: true, project: ' /code/app ',
				filter: { assignee: 'anyone', labels: [' agent ', 'Agent', '', 3], priorities: 'Urgent, High', types: ['Bug'], text: ' crash ' },
			}), {
				enabled: true, pollInterval: 60, maxRunning: 10, start: 'draft', startExisting: true, project: '/code/app',
				filter: { assignee: 'anyone', labels: ['agent'], priorities: ['Urgent', 'High'], types: ['Bug'], text: 'crash' },
			});
			assert.strictEqual(readTrackerTrigger({ pollInterval: 1e9 }).pollInterval, 86_400);
			assert.strictEqual(readTrackerTrigger({ maxRunning: 0 }).maxRunning, 1);
		});

		test('every tracker has a trigger, off unless named', () => {
			const all = readTrackerTriggers({ linear: { enabled: true } });
			assert.strictEqual(all.linear.enabled, true);
			assert.deepStrictEqual(all.github, DEFAULT_TRACKER_TRIGGER);
		});

		test('only what differs from the default is written, and the rest of the value stays', () => {
			const before = { jira: { enabled: true }, other: 1 };
			assert.deepStrictEqual(writeTrackerTrigger(before, 'linear', trigger({ enabled: true })), { ...before, linear: { enabled: true } });
			assert.deepStrictEqual(before, { jira: { enabled: true }, other: 1 });
			assert.deepStrictEqual(writeTrackerTrigger(before, 'jira', trigger()), { other: 1 });
			assert.deepStrictEqual(writeTrackerTrigger(undefined, 'linear', trigger({ filter: filter({ labels: ['agent'] }) })), { linear: { enabled: false, filter: { labels: ['agent'] } } });
		});

		test('a trigger reads back as it was written', () => {
			const written = trigger({ enabled: true, pollInterval: 90, start: 'draft', maxRunning: 4, startExisting: true, project: '/code/app', filter: { assignee: 'unassigned', labels: ['a'], priorities: ['High'], types: ['Bug'], text: 'crash' } });
			assert.deepStrictEqual(readTrackerTriggers(writeTrackerTrigger({}, 'jira', written)).jira, written);
		});
	});

	suite('said in a line', () => {

		test('intervals', () => {
			assert.deepStrictEqual([60, 300, 3600, 90].map(trackerTriggerIntervalLabel), ['1 min', '5 min', '1 hr', '90 sec']);
		});

		test('filters', () => {
			assert.strictEqual(trackerTriggerFilterSummary(filter()), 'Assigned to me');
			assert.strictEqual(trackerTriggerFilterSummary(filter({ assignee: 'anyone', labels: ['a', 'b'], priorities: ['Urgent', 'High'], types: ['Bug'], text: 'x' })), 'Assigned to anyone, labelled a + b, priority Urgent or High, type Bug, title has "x"');
			assert.strictEqual(trackerTriggerFilterSummary(filter({ assignee: 'unassigned', types: ['Bug', 'Task', 'Epic'] })), 'Unassigned, type Bug, Task or Epic');
		});

		test('triggers', () => {
			const dot = ` ${String.fromCharCode(0xb7)} `;
			assert.strictEqual(trackerTriggerSummary(trigger()), ['Assigned to me', 'every 5 min', 'up to 2 at a time'].join(dot));
			assert.strictEqual(trackerTriggerSummary(trigger({ start: 'draft', pollInterval: 3600 })), ['Assigned to me', 'every 1 hr', 'drafts the chat'].join(dot));
		});
	});

	suite('what matches', () => {

		test('only open issues', () => {
			assert.strictEqual(matchesTrackerTrigger(issue('ENG-1'), filter(), me), true);
			assert.strictEqual(matchesTrackerTrigger(issue('ENG-1', { state: 'done' }), filter(), me), false);
		});

		test('assignees', () => {
			const other = issue('ENG-1', { assigneeUsers: [{ id: 'u2', name: 'Grace' }] });
			const nobody = issue('ENG-1', { assigneeUsers: [] });
			assert.deepStrictEqual([other, nobody].map(item => matchesTrackerTrigger(item, filter(), me)), [false, false]);
			assert.deepStrictEqual([other, nobody].map(item => matchesTrackerTrigger(item, filter({ assignee: 'anyone' }), me)), [true, true]);
			assert.deepStrictEqual([other, nobody].map(item => matchesTrackerTrigger(item, filter({ assignee: 'unassigned' }), me)), [false, true]);
			// An account that is not known is nobody.
			assert.strictEqual(matchesTrackerTrigger(issue('ENG-1'), filter(), undefined), false);
		});

		test('labels, priority, type and title, whatever their case', () => {
			const item = issue('ENG-1', { labels: ['Agent'], labelItems: [{ id: 'l2', name: 'Web' }], priority: { id: '1', name: 'Urgent', rank: 0 }, type: 'Bug' });
			assert.strictEqual(matchesTrackerTrigger(item, filter({ labels: ['agent', 'web'], priorities: ['high', 'urgent'], types: ['bug'], text: 'CRASHES login' }), me), true);
			for (const change of [{ labels: ['agent', 'api'] }, { priorities: ['High'] }, { types: ['Task'] }, { text: 'login slow' }]) {
				assert.strictEqual(matchesTrackerTrigger(item, filter(change), me), false, JSON.stringify(change));
			}
		});
	});

	suite('what a poll asks', () => {
		const shared = { connectionId: 'c1', states: ['open'], sort: 'created', limit: 50 };

		test('nothing pinned: what is assigned to the user', () => {
			for (const assignee of ['me', 'anyone', 'unassigned'] as const) {
				assert.deepStrictEqual(trackerTriggerQueries('c1', [], filter({ assignee })), [{ ...shared, assignee: 'me' }]);
			}
		});

		test('one query for each pinned place', () => {
			const pinned = [{ id: 'p1' }, { id: 'p2', workspaceId: 'w' }];
			assert.deepStrictEqual(trackerTriggerQueries('c1', pinned, filter({ labels: ['agent'] })), [
				{ ...shared, labels: ['agent'], containerId: 'p1', assignee: 'me' },
				{ ...shared, labels: ['agent'], containerId: 'p2', workspaceId: 'w', assignee: 'me' },
			]);
			assert.deepStrictEqual(trackerTriggerQueries('c1', [{ id: 'p1' }], filter({ assignee: 'unassigned' })), [{ ...shared, containerId: 'p1', assignee: 'none' }]);
			assert.deepStrictEqual(trackerTriggerQueries('c1', [{ id: 'p1' }], filter({ assignee: 'anyone' })), [{ ...shared, containerId: 'p1' }]);
		});

		test('a scope changes with the place and the filter, not with how the filter is written', () => {
			const scope = (id: string, change: Partial<ITrackerTriggerFilter>) => trackerTriggerScope(trackerTriggerQueries('c1', [{ id }], filter(change))[0], filter(change));
			assert.strictEqual(scope('p1', { labels: ['a', 'B'] }), scope('p1', { labels: ['b', 'A'] }));
			assert.notStrictEqual(scope('p1', {}), scope('p2', {}));
			assert.notStrictEqual(scope('p1', {}), scope('p1', { priorities: ['High'] }));
			assert.notStrictEqual(scope('p1', {}), scope('p1', { assignee: 'anyone' }));
		});
	});

	suite('the first poll', () => {
		const a = issue('ENG-1');
		const b = issue('ENG-2');

		test('what matches then is not started, unless the trigger starts existing issues', () => {
			const { matches, existing } = mergeTrackerTriggerAnswers([{ scope: 's1', matches: [a, b] }], []);
			assert.deepStrictEqual(existing, [a.key, b.key]);
			const start = (startExisting: boolean) => selectTrackerTriggerStarts({ matches, handled: trackerTriggerSkips([], existing, startExisting), withChat: new Set(), running: 0, maxRunning: 5 });
			assert.deepStrictEqual(start(false), { start: [], waiting: 0 });
			assert.deepStrictEqual(start(true).start.map(item => item.key), [a.key, b.key]);
		});

		test('handled issues are skipped either way', () => {
			assert.deepStrictEqual([...trackerTriggerSkips(['x'], ['y'], true)], ['x']);
			assert.deepStrictEqual([...trackerTriggerSkips(['x'], ['y'], false)], ['x', 'y']);
		});

		test('a place read before has news, one read for the first time does not', () => {
			const { matches, existing } = mergeTrackerTriggerAnswers([{ scope: 'old', matches: [a] }, { scope: 'new', matches: [a, b] }], ['old']);
			assert.deepStrictEqual(matches.map(item => item.key), [a.key, b.key]);
			assert.deepStrictEqual(existing, [b.key]);
		});
	});

	suite('what is started', () => {
		const select = (matches: readonly IVoltTrackerIssue[], change: { handled?: string[]; withChat?: string[]; running?: number; maxRunning?: number } = {}) => {
			const result = selectTrackerTriggerStarts({ matches, handled: new Set(change.handled), withChat: new Set(change.withChat), running: change.running ?? 0, maxRunning: change.maxRunning ?? 10 });
			return { start: result.start.map(item => item.label), waiting: result.waiting };
		};

		test('the most urgent first, then the oldest', () => {
			assert.deepStrictEqual(select([
				issue('none', { createdAt: 1 }),
				issue('low', { priority: { id: '3', name: 'Low', rank: 3 }, createdAt: 1 }),
				issue('urgent-new', { priority: { id: '0', name: 'Urgent', rank: 0 }, createdAt: 9 }),
				issue('urgent-undated', { priority: { id: '0', name: 'Urgent', rank: 0 } }),
				issue('urgent-old', { priority: { id: '0', name: 'Urgent', rank: 0 }, createdAt: 2 }),
			]), { start: ['urgent-old', 'urgent-new', 'urgent-undated', 'low', 'none'], waiting: 0 });
		});

		test('handled issues and those with a chat neither start nor wait', () => {
			assert.deepStrictEqual(select([issue('a'), issue('b'), issue('c')], { handled: ['linear:a'], withChat: ['linear:b'] }), { start: ['c'], waiting: 0 });
		});

		test('no more than may run; the rest wait', () => {
			const three = [issue('a', { createdAt: 1 }), issue('b', { createdAt: 2 }), issue('c', { createdAt: 3 })];
			assert.deepStrictEqual(select(three, { running: 1, maxRunning: 2 }), { start: ['a'], waiting: 2 });
			assert.deepStrictEqual(select(three, { running: 2, maxRunning: 2 }), { start: [], waiting: 3 });
			// The limit was lowered while more were working.
			assert.deepStrictEqual(select(three, { running: 4, maxRunning: 2 }), { start: [], waiting: 3 });
		});

		test('a started chat counts while it works, and for a moment before its run shows', () => {
			const late = TRACKER_TRIGGER_START_GRACE_MS;
			assert.strictEqual(isTrackerTriggerChatWorking(0, 'running', late * 10), true);
			assert.deepStrictEqual([undefined, 'idle', 'done', 'error'].map(status => isTrackerTriggerChatWorking(0, status, 1)), [true, true, false, false]);
			assert.deepStrictEqual([undefined, 'idle'].map(status => isTrackerTriggerChatWorking(0, status, late)), [false, false]);
		});
	});

	suite('what is remembered', () => {

		test('keys are added once, newest last', () => {
			assert.deepStrictEqual(addTrackerTriggerKeys(['a', 'b'], ['a', 'c', 'c']), ['b', 'a', 'c']);
		});

		test('past the limit the oldest are forgotten', () => {
			assert.deepStrictEqual(addTrackerTriggerKeys(['a', 'b'], ['c'], 2), ['b', 'c']);
			const full = Array.from({ length: TRACKER_TRIGGER_HANDLED_MAX }, (_, index) => `k${index}`);
			const next = addTrackerTriggerKeys(full, ['new']);
			assert.deepStrictEqual([next.length, next[0], next[next.length - 1]], [2_000, 'k1', 'new']);
		});

		test('the lease is taken when nobody holds it', () => {
			const now = 1_000_000;
			assert.strictEqual(isTrackerTriggerLeaseFree(undefined, 'a', now), true);
			assert.strictEqual(isTrackerTriggerLeaseFree({ owner: 'a', until: now + 1 }, 'a', now), true);
			assert.strictEqual(isTrackerTriggerLeaseFree({ owner: 'b', until: now + TRACKER_TRIGGER_LEASE_MS }, 'a', now), false);
			assert.strictEqual(isTrackerTriggerLeaseFree({ owner: 'b', until: now }, 'a', now), true);
			assert.strictEqual(isTrackerTriggerLeaseFree({ owner: 'b', until: now + TRACKER_TRIGGER_LEASE_MS * 10 }, 'a', now), true);
		});
	});
});
