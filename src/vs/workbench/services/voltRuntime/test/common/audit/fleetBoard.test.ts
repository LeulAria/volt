/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildFleetRows, checkoutKey, findFleetOverlaps, fleetCheckouts, IFleetBoardChat, IFleetBoardRow, isLiveFleetState, isWorkingFleetState, overlapsByChat } from '../../../common/audit/fleetBoard.js';

suite('Volt fleet board', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const HOUR = 3_600_000;
	const NOW = 1_000 * HOUR;

	const chat = (id: string, extra: Partial<IFleetBoardChat> = {}): IFleetBoardChat => ({ id, title: `Chat ${id}`, state: 'idle', project: 'volt', repo: 'repo', at: NOW - HOUR, ...extra });
	const row = (id: string, extra: Partial<IFleetBoardRow> = {}): IFleetBoardRow => ({ id, title: `Chat ${id}`, state: 'idle', project: 'volt', repo: 'repo', task: '', at: NOW, ...extra });

	test('states', () => {
		assert.strictEqual(isWorkingFleetState('working'), true);
		assert.strictEqual(isWorkingFleetState('needsInput'), false);
		assert.strictEqual(isLiveFleetState('needsInput'), true);
		assert.strictEqual(isLiveFleetState('queued'), true);
		assert.strictEqual(isLiveFleetState('failed'), false);
		assert.strictEqual(isLiveFleetState('idle'), false);
	});

	test('checkout keys fold macOS aliases and trailing slashes', () => {
		assert.strictEqual(checkoutKey('/private/tmp/repo/'), '/tmp/repo');
		assert.strictEqual(checkoutKey('/Users/me/repo'), '/Users/me/repo');
	});

	test('working first, then waiting, then the rest by last activity', () => {
		const rows = buildFleetRows([
			chat('idle-new', { at: NOW - HOUR }),
			chat('idle-old', { at: NOW - 5 * HOUR }),
			chat('waiting', { state: 'needsInput', at: NOW - 30 * HOUR }),
			chat('working-old', { state: 'working', at: NOW - 3 * HOUR }),
			chat('working-new', { state: 'starting', at: NOW - 2 * HOUR }),
			chat('queued', { state: 'queued', at: NOW - 2 * HOUR }),
		], { now: NOW });
		assert.deepStrictEqual(rows.map(item => item.id), ['working-new', 'working-old', 'queued', 'waiting', 'idle-new', 'idle-old']);
	});

	test('idle chats drop out when not recent; subagents and archived chats are never listed', () => {
		const rows = buildFleetRows([
			chat('stale', { at: NOW - 25 * HOUR }),
			chat('stale-failed', { state: 'failed', at: NOW - 25 * HOUR }),
			chat('recent-failed', { state: 'failed', at: NOW - 2 * HOUR }),
			chat('sub', { state: 'working', subagent: true }),
			chat('archived', { state: 'working', archived: true }),
			chat('live-old', { state: 'paused', at: NOW - 90 * HOUR }),
		], { now: NOW });
		assert.deepStrictEqual(rows.map(item => item.id), ['live-old', 'recent-failed']);
	});

	test('the list is capped after sorting', () => {
		const chats = Array.from({ length: 50 }, (_, index) => chat(`c${index}`, { at: NOW - index * 1000 }));
		assert.strictEqual(buildFleetRows(chats, { now: NOW }).length, 40);
		const rows = buildFleetRows([...chats, chat('busy', { state: 'working', at: NOW - 20 * HOUR })], { now: NOW, limit: 3 });
		assert.deepStrictEqual(rows.map(item => item.id), ['busy', 'c0', 'c1']);
	});

	test('rows carry the task in one line, the branch and the checkout\'s changed files', () => {
		const [first, second] = buildFleetRows([
			chat('a', { state: 'working', task: 'Fix the\n  login bug', checkout: '/private/tmp/wt-a/', branch: 'fix/login' }),
			chat('b', { checkout: '/repo' }),
		], { now: NOW, changed: new Map([['/tmp/wt-a', 3]]) });
		assert.deepStrictEqual(first, { id: 'a', title: 'Chat a', state: 'working', project: 'volt', repo: 'repo', checkout: '/private/tmp/wt-a/', branch: 'fix/login', task: 'Fix the login bug', at: NOW - HOUR, changed: 3 });
		assert.strictEqual(second.changed, undefined);
		assert.strictEqual(second.branch, undefined);
		assert.strictEqual(second.task, '');
	});

	test('checkouts are listed once, in row order, up to the cap', () => {
		const rows = [row('a', { checkout: '/repo' }), row('b', { checkout: '/wt/b' }), row('c', { checkout: '/repo/' }), row('d'), row('e', { checkout: '/wt/e' })];
		assert.deepStrictEqual(fleetCheckouts(rows, 16), ['/repo', '/wt/b', '/wt/e']);
		assert.deepStrictEqual(fleetCheckouts(rows, 2), ['/repo', '/wt/b']);
	});

	test('the same file changed in two checkouts of one repository', () => {
		const rows = [row('a', { checkout: '/wt/a' }), row('b', { checkout: '/wt/b' }), row('c', { checkout: '/wt/b' }), row('other', { repo: 'elsewhere', checkout: '/other' })];
		const files = new Map([
			['/wt/a', ['src/a.ts', 'src/shared.ts', 'README.md']],
			['/wt/b', ['src/shared.ts', 'README.md', 'src/b.ts']],
			['/other', ['README.md']],
		]);
		const overlaps = findFleetOverlaps(rows, files);
		assert.deepStrictEqual(overlaps, [{
			kind: 'sameFile', repo: 'repo', paths: ['/wt/a', '/wt/b'],
			sides: [[{ id: 'a', title: 'Chat a' }], [{ id: 'b', title: 'Chat b' }, { id: 'c', title: 'Chat c' }]],
			files: ['src/shared.ts', 'README.md'], more: 0,
		}]);
		assert.deepStrictEqual([...overlapsByChat(overlaps).keys()], ['a', 'b', 'c']);
	});

	test('more shared files than fit are counted', () => {
		const shared = ['1', '2', '3', '4'];
		const [overlap] = findFleetOverlaps([row('a', { checkout: '/a' }), row('b', { checkout: '/b' })], new Map([['/a', shared], ['/b', shared]]), 3);
		assert.ok(overlap.kind === 'sameFile');
		assert.deepStrictEqual(overlap.files, ['1', '2', '3']);
		assert.strictEqual(overlap.more, 1);
	});

	test('two chats working at once in one checkout', () => {
		const rows = [
			row('a', { state: 'working', checkout: '/private/tmp/repo' }),
			row('b', { state: 'queued', checkout: '/tmp/repo/' }),
			row('c', { state: 'idle', checkout: '/tmp/repo' }),
			row('d', { state: 'needsInput', checkout: '/tmp/repo' }),
		];
		const overlaps = findFleetOverlaps(rows, new Map());
		assert.deepStrictEqual(overlaps, [{ kind: 'sameCheckout', repo: 'repo', path: '/tmp/repo', chats: [{ id: 'a', title: 'Chat a' }, { id: 'b', title: 'Chat b' }] }]);
		const byChat = overlapsByChat(overlaps);
		assert.strictEqual(byChat.get('a')?.length, 1);
		assert.strictEqual(byChat.has('c'), false);
	});

	test('no overlap: one chat per checkout with different files, or unread checkouts', () => {
		const rows = [row('a', { state: 'working', checkout: '/a' }), row('b', { state: 'working', checkout: '/b' }), row('c', { state: 'working' })];
		assert.deepStrictEqual(findFleetOverlaps(rows, new Map([['/a', ['x']], ['/b', ['y']]])), []);
		assert.deepStrictEqual(findFleetOverlaps(rows, new Map()), []);
	});
});
