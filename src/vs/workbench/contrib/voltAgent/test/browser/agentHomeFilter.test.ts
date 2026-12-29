/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import {
	AGENT_HOME_VIEW_STORAGE_KEY,
	agentHomeViewStorageKey,
	anyHomeFilterActive,
	defaultAgentHomeViewState,
	groupingLabel,
	IAgentHomeViewState,
	isCloudShown,
	isEnvironmentFilterActive,
	isMachineShown,
	isStatusFilterActive,
	placeChatInOrder,
	reviveAgentHomeViewState,
	reviveManualChatOrder,
	serializeAgentHomeViewState,
	sessionEnvironmentTag,
	sessionMachineId,
	sessionPassesHomeFilters,
	sessionPrimaryStatus,
	sessionSourceTag,
	sessionStatusTags,
	sortSessionsForHome,
	toggleCloudFilter,
	toggleMachineFilter,
	updatedBucketId,
} from '../../browser/home/agentHomeFilter.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';

function session(extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return {
		id: 's',
		title: 's',
		createdAt: 1,
		updatedAt: 1,
		workspaceId: 'w',
		workspaceLabel: 'volt',
		turnCount: 1,
		preview: 's',
		status: 'done',
		...extra,
	};
}

suite('Agent home filter model', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('defaults match the screenshot defaults', () => {
		const state = defaultAgentHomeViewState();
		assert.strictEqual(state.grouping, 'status', 'the sidebar groups by status by default');
		assert.strictEqual(state.chatOrder, 'updated');
		assert.strictEqual(state.groupOrder, 'manual');
		assert.deepStrictEqual([...state.show], ['status', 'updated', 'environment', 'pr', 'workspace', 'branch', 'model', 'summary']);
		assert.ok(!state.show.has('details'), 'Show Details starts off: rows are one line until the user asks for more');
		assert.deepStrictEqual([...state.status].sort(), ['done', 'draft', 'needsAttention', 'working'].sort());
		assert.ok(state.pr.has('none'));
		assert.ok(state.environment.has('cloud') && state.environment.has('local'));
		assert.strictEqual(state.archived, 'hide');
		assert.strictEqual(groupingLabel(state.grouping), 'Status');
	});

	test('the Inbox and Tasks keep separate views across a reload', () => {
		const storage = store.add(new InMemoryStorageService());
		const write = (section: string, view: IAgentHomeViewState) => storage.store(agentHomeViewStorageKey(section), JSON.stringify(serializeAgentHomeViewState(view)), StorageScope.PROFILE, StorageTarget.USER);
		const read = (section: string) => reviveAgentHomeViewState(JSON.parse(storage.get(agentHomeViewStorageKey(section), StorageScope.PROFILE, '{}')));
		write('chats', { ...defaultAgentHomeViewState(), grouping: 'updated' });
		const tasks = storage.get(AGENT_HOME_VIEW_STORAGE_KEY, StorageScope.PROFILE);
		write('inbox', { ...defaultAgentHomeViewState(), status: new Set(['done' as const]) });
		assert.strictEqual(storage.get(AGENT_HOME_VIEW_STORAGE_KEY, StorageScope.PROFILE), tasks, 'the Inbox never writes the Tasks view');
		assert.strictEqual(read('chats').grouping, 'updated');
		assert.strictEqual(read('chats').status.size, defaultAgentHomeViewState().status.size);
		assert.deepStrictEqual([...read('inbox').status], ['done']);
		assert.strictEqual(read('inbox').grouping, defaultAgentHomeViewState().grouping);
	});

	test('round-trips through storage json', () => {
		const state = defaultAgentHomeViewState();
		const next = { ...state, grouping: 'status' as const, status: new Set(['working' as const]) };
		const revived = reviveAgentHomeViewState(serializeAgentHomeViewState(next));
		assert.strictEqual(revived.grouping, 'status');
		assert.deepStrictEqual([...revived.status], ['working']);
		assert.ok(isStatusFilterActive(revived));
		assert.ok(anyHomeFilterActive(revived));
		assert.ok(!anyHomeFilterActive(defaultAgentHomeViewState()));
	});

	test('maps session status onto filter tags', () => {
		assert.deepStrictEqual([...sessionStatusTags(session({ status: 'running' }))], ['working']);
		assert.deepStrictEqual([...sessionStatusTags(session({ status: 'error' }))], ['needsAttention']);
		assert.deepStrictEqual([...sessionStatusTags(session({ status: 'idle', hasDraft: true }))], ['draft']);
		assert.ok(sessionPassesHomeFilters(session({ status: 'done' }), defaultAgentHomeViewState()));
		assert.ok(!sessionPassesHomeFilters(session({ status: 'done', archived: true }), defaultAgentHomeViewState()));
		assert.ok(sessionPassesHomeFilters(
			session({ status: 'done', archived: true }),
			{ ...defaultAgentHomeViewState(), archived: 'show' },
		));
	});

	test('harness attention outranks the run status', () => {
		assert.strictEqual(sessionPrimaryStatus(session({ status: 'running', attention: 'approval' })), 'needsAttention');
		assert.strictEqual(sessionPrimaryStatus(session({ status: 'done', attention: 'question' })), 'needsAttention');
		assert.strictEqual(sessionPrimaryStatus(session({ status: 'interrupted' })), 'needsAttention');
		assert.strictEqual(sessionPrimaryStatus(session({ status: 'cancelled' })), 'done', 'a stopped run was ended on purpose');
		assert.strictEqual(sessionPrimaryStatus(session({ status: 'idle', turnCount: 0, hasDraft: true })), 'draft');
	});

	test('unread and unsent drafts are extra tags, not a different status', () => {
		assert.deepStrictEqual([...sessionStatusTags(session({ status: 'done', unread: true, hasDraft: true }))], ['done', 'draft', 'unread']);
		const onlyUnread = { ...defaultAgentHomeViewState(), status: new Set(['unread' as const]) };
		assert.ok(sessionPassesHomeFilters(session({ unread: true }), onlyUnread));
		assert.ok(!sessionPassesHomeFilters(session({}), onlyUnread));
	});

	test('archived sessions still answer to the other filters', () => {
		const state = { ...defaultAgentHomeViewState(), archived: 'show' as const, status: new Set(['working' as const]) };
		assert.ok(!sessionPassesHomeFilters(session({ archived: true, status: 'done' }), state));
		assert.ok(sessionPassesHomeFilters(session({ archived: true, status: 'running' }), state));
	});

	test('source tells folder sessions from workspace sessions', () => {
		assert.strictEqual(sessionSourceTag(session({ workspaceFolder: '/a' })), 'folder');
		assert.strictEqual(sessionSourceTag(session({ workspaceFolder: '/a', workspaceFolders: ['/a', '/b'] })), 'workspaceFile');
		assert.strictEqual(sessionSourceTag(session({ workspaceId: 'ws-file' }), new Set(['ws-file'])), 'workspaceFile');
		const foldersOnly = { ...defaultAgentHomeViewState(), source: new Set(['folder' as const]) };
		assert.ok(!sessionPassesHomeFilters(session({ workspaceFolders: ['/a', '/b'] }), foldersOnly));
	});

	test('orders by status, then most recent', () => {
		const sorted = sortSessionsForHome([
			session({ id: 'done', status: 'done', updatedAt: 9 }),
			session({ id: 'run', status: 'running', updatedAt: 1 }),
			session({ id: 'ask', status: 'running', attention: 'approval', updatedAt: 2 }),
			session({ id: 'draft', status: 'idle', turnCount: 0, hasDraft: true, updatedAt: 3 }),
		], 'status');
		assert.deepStrictEqual(sorted.map(item => item.id), ['ask', 'run', 'draft', 'done']);
	});

	test('buckets by calendar day', () => {
		const now = new Date(2026, 8, 27, 15, 0).getTime();
		assert.strictEqual(updatedBucketId(new Date(2026, 8, 27, 0, 5).getTime(), now), 'today');
		assert.strictEqual(updatedBucketId(new Date(2026, 8, 26, 23, 59).getTime(), now), 'yesterday');
		assert.strictEqual(updatedBucketId(new Date(2026, 8, 21, 12).getTime(), now), 'week');
		assert.strictEqual(updatedBucketId(new Date(2026, 8, 1, 12).getTime(), now), 'month');
		assert.strictEqual(updatedBucketId(new Date(2026, 6, 1).getTime(), now), 'older');
		assert.strictEqual(updatedBucketId(0, now), 'older');
	});

	test('a stored view from before the status line gets it switched on once', () => {
		const old = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), show: ['updated'], showRevision: undefined });
		assert.deepStrictEqual([...old.show], ['updated', 'status', 'branch', 'model', 'summary', 'workspace']);
		const off = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), show: new Set(['updated' as const]) }));
		assert.deepStrictEqual([...off.show], ['updated'], 'turning it off sticks');
	});

	test('a stored view from before the second line gets branch and model once, and keeps its grouping', () => {
		const stored = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), grouping: 'workspace', show: ['status', 'updated', 'pr'], showRevision: 2 });
		assert.deepStrictEqual([...stored.show], ['status', 'updated', 'pr', 'branch', 'model', 'summary', 'workspace']);
		assert.strictEqual(stored.grouping, 'workspace', 'a grouping the user picked is not reset');
		const off = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), show: new Set(['status' as const]) }));
		assert.deepStrictEqual([...off.show], ['status'], 'turning the second line off sticks');
		assert.ok(reviveAgentHomeViewState({ show: ['model', 'bogus'] }).show.has('model'));
	});

	test('Show Details is off unless the user turns it on; on, it stays on', () => {
		const before = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), show: ['status', 'branch', 'summary'], showRevision: 4 });
		assert.ok(!before.show.has('details'));
		const dayOne = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), show: ['status', 'branch', 'details'], showRevision: 5 });
		assert.deepStrictEqual([...dayOne.show], ['status', 'branch', 'workspace'], 'the day it started on, it is turned off once');
		const on = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), show: new Set(['status' as const, 'details' as const]) }));
		assert.deepStrictEqual([...on.show], ['status', 'details']);
	});

	test('a stored view from before the summary gets it once', () => {
		const stored = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), show: ['status', 'branch'], showRevision: 3 });
		assert.deepStrictEqual([...stored.show], ['status', 'branch', 'summary', 'workspace']);
		const off = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), show: new Set(['status' as const, 'branch' as const]) }));
		assert.deepStrictEqual([...off.show], ['status', 'branch'], 'turning the summary off sticks');
	});

	test('a stored view from before the project name gets it once', () => {
		const stored = reviveAgentHomeViewState({ ...serializeAgentHomeViewState(defaultAgentHomeViewState()), show: ['status', 'branch'], showRevision: 6 });
		assert.deepStrictEqual([...stored.show], ['status', 'branch', 'workspace']);
		const off = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), show: new Set(['status' as const, 'branch' as const]) }));
		assert.deepStrictEqual([...off.show], ['status', 'branch'], 'turning the project name off sticks');
	});

	test('a thread back from snooze sorts by when it woke', () => {
		const older = session({ id: 'old', updatedAt: 100 });
		const woken = session({ id: 'woken', updatedAt: 10, wokeAt: 500 });
		assert.deepStrictEqual(sortSessionsForHome([older, woken], 'updated').map(s => s.id), ['woken', 'old']);
	});

	test('manual order keeps dragged chats in place; chats it does not list lead, newest first', () => {
		const sorted = sortSessionsForHome([
			session({ id: 'a', updatedAt: 1 }),
			session({ id: 'b', updatedAt: 9 }),
			session({ id: 'new', updatedAt: 2 }),
			session({ id: 'newer', updatedAt: 5 }),
			session({ id: 'c', updatedAt: 5 }),
		], 'manual', ['c', 'a', 'b']);
		assert.deepStrictEqual(sorted.map(item => item.id), ['newer', 'new', 'c', 'a', 'b']);
	});

	test('a dragged chat takes its place before or after the target, and its group holds that order', () => {
		assert.deepStrictEqual(placeChatInOrder([], ['a', 'b', 'c'], 'c', 'a', false), ['c', 'a', 'b']);
		assert.deepStrictEqual(placeChatInOrder([], ['a', 'b', 'c'], 'a', 'b', true), ['b', 'a', 'c']);
		assert.deepStrictEqual(placeChatInOrder([], ['a', 'b', 'c'], 'a', 'c', true), ['b', 'c', 'a']);
		// Other groups' chats keep their places; the group sits where its first chat was.
		assert.deepStrictEqual(placeChatInOrder(['x', 'b', 'y', 'a'], ['a', 'b'], 'b', 'a', true), ['x', 'a', 'b', 'y']);
		// A chat from another group joins this one at the drop.
		assert.deepStrictEqual(placeChatInOrder(['x', 'a', 'b'], ['a', 'b'], 'x', 'b', false), ['a', 'x', 'b']);
		// Dropping on itself, or on a chat the group does not list, changes nothing.
		assert.deepStrictEqual(placeChatInOrder(['a', 'b'], ['a', 'b'], 'a', 'a', true), ['a', 'b']);
		assert.deepStrictEqual(placeChatInOrder(['a', 'b'], ['a', 'b'], 'a', 'z', true), ['a', 'b']);
	});

	test('the manual order revives from storage, and Manual is a stored chat order', () => {
		assert.deepStrictEqual(reviveManualChatOrder(['a', 3, 'b']), ['a', 'b']);
		assert.deepStrictEqual(reviveManualChatOrder({ a: 1 }), []);
		const state = reviveAgentHomeViewState(serializeAgentHomeViewState({ ...defaultAgentHomeViewState(), chatOrder: 'manual' }));
		assert.strictEqual(state.chatOrder, 'manual');
	});

	test('a chat belongs to the machine it was copied from, or the one it launched', () => {
		const copied = session({ id: 'copied', machine: { id: 'w111111', label: 'AWS · t4g.medium' } });
		const launcher = session({ id: 'launcher' });
		const chatMachines = new Map([['launcher', 'w222222']]);
		assert.strictEqual(sessionMachineId(copied, chatMachines), 'w111111');
		assert.strictEqual(sessionMachineId(launcher, chatMachines), 'w222222');
		assert.strictEqual(sessionMachineId(launcher), undefined);
		assert.strictEqual(sessionEnvironmentTag(copied), 'cloud');
		assert.strictEqual(sessionEnvironmentTag(launcher, chatMachines), 'cloud');
		assert.strictEqual(sessionEnvironmentTag(session()), 'local');
	});

	test('the Environment filter hides one machine and leaves the rest', () => {
		const a = session({ id: 'a', machine: { id: 'w111111', label: 'a' } });
		const b = session({ id: 'b', machine: { id: 'w222222', label: 'b' } });
		const local = session({ id: 'local' });
		const listed = ['w111111', 'w222222'];
		const all = defaultAgentHomeViewState();
		assert.ok([a, b, local].every(item => sessionPassesHomeFilters(item, all)));
		assert.ok(isCloudShown(all, listed) && !isEnvironmentFilterActive(all));

		const withoutA = toggleMachineFilter(all, 'w111111', listed);
		assert.ok(!sessionPassesHomeFilters(a, withoutA));
		assert.ok(sessionPassesHomeFilters(b, withoutA) && sessionPassesHomeFilters(local, withoutA));
		assert.ok(!isMachineShown(withoutA, 'w111111') && isMachineShown(withoutA, 'w222222'));
		assert.ok(!isCloudShown(withoutA, listed), 'Cloud (All) reads unchecked with a machine hidden');
		assert.ok(isEnvironmentFilterActive(withoutA) && anyHomeFilterActive(withoutA));
		assert.deepStrictEqual(toggleMachineFilter(withoutA, 'w111111', listed).hiddenMachines.size, 0, 'checking it again shows it');

		// Unchecking the last machine that shows is Cloud off, with nothing left hidden for later.
		const none = toggleMachineFilter(withoutA, 'w222222', listed);
		assert.ok(!none.environment.has('cloud') && none.hiddenMachines.size === 0);
		assert.ok(!sessionPassesHomeFilters(a, none) && !sessionPassesHomeFilters(b, none) && sessionPassesHomeFilters(local, none));

		// From Cloud off, checking one machine shows that machine alone.
		const onlyB = toggleMachineFilter(none, 'w222222', listed);
		assert.ok(sessionPassesHomeFilters(b, onlyB) && !sessionPassesHomeFilters(a, onlyB));

		// Cloud (All) turns every machine back on, then cloud chats off.
		const everything = toggleCloudFilter(onlyB, listed);
		assert.ok(sessionPassesHomeFilters(a, everything) && sessionPassesHomeFilters(b, everything));
		const off = toggleCloudFilter(everything, listed);
		assert.ok(!off.environment.has('cloud') && sessionPassesHomeFilters(local, off) && !sessionPassesHomeFilters(a, off));
	});

	test('a chat that launched a machine is filtered with that machine', () => {
		const launcher = session({ id: 'launcher' });
		const chatMachines = new Map([['launcher', 'w222222']]);
		const hidden = toggleMachineFilter(defaultAgentHomeViewState(), 'w222222', ['w111111', 'w222222']);
		assert.ok(!sessionPassesHomeFilters(launcher, hidden, undefined, undefined, chatMachines));
		assert.ok(sessionPassesHomeFilters(launcher, hidden), 'without the map it is a chat of this computer');
		const localOff = { ...defaultAgentHomeViewState(), environment: new Set(['cloud' as const]) };
		assert.ok(sessionPassesHomeFilters(launcher, localOff, undefined, undefined, chatMachines));
		assert.ok(!sessionPassesHomeFilters(launcher, localOff));
	});

	test('hidden machines are stored with the view, and an older view hides none', () => {
		const hidden = toggleMachineFilter(defaultAgentHomeViewState(), 'w111111', ['w111111', 'w222222']);
		const json = JSON.parse(JSON.stringify(serializeAgentHomeViewState(hidden)));
		assert.deepStrictEqual(json.hiddenMachines, ['w111111']);
		assert.deepStrictEqual([...reviveAgentHomeViewState(json).hiddenMachines], ['w111111']);
		const { hiddenMachines: _dropped, ...older } = json;
		assert.strictEqual(reviveAgentHomeViewState(older).hiddenMachines.size, 0);
		assert.deepStrictEqual([...reviveAgentHomeViewState({ ...json, hiddenMachines: ['w1', 7, null] }).hiddenMachines], ['w1']);
		assert.strictEqual(defaultAgentHomeViewState().hiddenMachines.size, 0);
	});
});
