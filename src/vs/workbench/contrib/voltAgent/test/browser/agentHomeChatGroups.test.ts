/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { moveChatGroup, addChatGroup, chatGroupBucketId, chatGroupIdOfBucket, chatGroupOf, moveChatToGroup, removeChatGroup, renameChatGroup, reviveChatGroups } from '../../browser/home/agentHomeChatGroups.js';
import { defaultAgentHomeViewState } from '../../browser/home/agentHomeFilter.js';
import { buildAgentHomeTree, IAgentHomeNode } from '../../browser/home/agentHomeModel.js';

function session(id: string, extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id, title: id, createdAt: 1, updatedAt: 1, workspaceId: 'w', workspaceLabel: 'volt', turnCount: 1, preview: id, status: 'done', ...extra };
}

/** Each top-level group as "label: chat ids". */
function groups(nodes: readonly IAgentHomeNode[]): string[] {
	return nodes.map(node => {
		const label = node.element.type === 'bucket' ? node.element.label : node.element.type;
		const chats = (node.children ?? []).flatMap(child => child.element.type === 'session' ? [child.element.session.id] : []);
		return `${label}: ${chats.join(',')}`;
	});
}

suite('Agent home chat groups', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a chat is in one group at most', () => {
		let state = addChatGroup(addChatGroup([], 'a', 'matt work'), 'b', '  Later  ');
		assert.deepStrictEqual(state.map(group => group.name), ['matt work', 'Later']);
		state = moveChatToGroup(state, 'c1', 'a');
		state = moveChatToGroup(state, 'c2', 'a');
		state = moveChatToGroup(state, 'c1', 'b');
		assert.deepStrictEqual(state.map(group => group.chats), [['c2'], ['c1']]);
		assert.strictEqual(chatGroupOf(state, 'c1')?.id, 'b');
		state = moveChatToGroup(state, 'c1', undefined);
		assert.strictEqual(chatGroupOf(state, 'c1'), undefined);
		assert.deepStrictEqual(addChatGroup(state, 'a', 'again'), state, 'an id in use adds nothing');
	});

	test('rename keeps the old name for an empty one; delete drops the group', () => {
		let state = addChatGroup([], 'a', 'matt work');
		state = renameChatGroup(state, 'a', '   ');
		assert.strictEqual(state[0].name, 'matt work');
		state = renameChatGroup(state, 'a', 'reviews');
		assert.strictEqual(state[0].name, 'reviews');
		assert.deepStrictEqual(removeChatGroup(state, 'a'), []);
	});

	test('stored groups are read back without damaged entries or a chat listed twice', () => {
		assert.deepStrictEqual(reviveChatGroups('nope'), []);
		assert.deepStrictEqual(reviveChatGroups([
			{ id: 'a', name: 'one', chats: ['c1', 7, 'c2'] },
			{ id: 'a', name: 'same id', chats: [] },
			{ id: 'b', name: '', chats: [] },
			{ id: 'c', name: 'two', chats: ['c2', 'c3'] },
			null,
		]), [{ id: 'a', name: 'one', chats: ['c1', 'c2'] }, { id: 'c', name: 'two', chats: ['c3'] }]);
	});

	test('a group moves next to another, before or after it', () => {
		const state = [{ id: 'a', name: 'A', chats: ['c1'] }, { id: 'b', name: 'B', chats: [] }, { id: 'c', name: 'C', chats: [] }];
		const order = (groups: readonly { id: string }[]) => groups.map(group => group.id).join('');
		assert.strictEqual(order(moveChatGroup(state, 'a', 'c', true)), 'bca');
		assert.strictEqual(order(moveChatGroup(state, 'c', 'a', false)), 'cab');
		assert.strictEqual(order(moveChatGroup(state, 'a', 'b', true)), 'bac');
		assert.strictEqual(order(moveChatGroup(state, 'a', 'a', true)), 'abc');
		assert.strictEqual(order(moveChatGroup(state, 'x', 'a', true)), 'abc');
		assert.deepStrictEqual(moveChatGroup(state, 'a', 'c', true)[2].chats, ['c1'], 'its chats go with it');
	});

	test('a header id names its group', () => {
		assert.strictEqual(chatGroupIdOfBucket(chatGroupBucketId('a')), 'a');
		assert.strictEqual(chatGroupIdOfBucket('pinned'), undefined);
	});

	test('grouped by Group, a chat lists under its group, pinned or not; an empty group and No Group keep their headers', () => {
		const sessions = [session('done1'), session('done2'), session('pin1', { pinned: true }), session('pin2', { pinned: true }), session('settled1', { settled: true })];
		const chatGroups = [{ id: 'a', name: 'matt work', chats: ['done1', 'pin1', 'settled1', 'gone'] }, { id: 'b', name: 'empty', chats: [] }];
		const tree = buildAgentHomeTree([], sessions, { ...defaultAgentHomeViewState(), grouping: 'group' }, { chatGroups });
		assert.deepStrictEqual(groups(tree), ['matt work: done1,pin1', 'empty: ', 'No Group: done2,pin2', 'group: settled1']);
		// Grouped by status alone, the user's groups are not a level: every chat is under its status.
		assert.deepStrictEqual(groups(buildAgentHomeTree([], sessions, defaultAgentHomeViewState(), { chatGroups })), ['Pinned: pin1,pin2', 'Done: done1,done2', 'Settled: settled1']);
		const header = tree[0].element;
		assert.strictEqual(header.type === 'bucket' && header.count, 2);
	});

	test('grouped by Group with no group made, there is no No Group header: the chats list by status', () => {
		const sessions = [session('done1'), session('pin1', { pinned: true }), session('settled1', { settled: true })];
		const byStatus = groups(buildAgentHomeTree([], sessions, defaultAgentHomeViewState(), {}));
		assert.deepStrictEqual(byStatus, ['Pinned: pin1', 'Done: done1', 'Settled: settled1']);
		for (const subGrouping of ['none', 'status'] as const) {
			assert.deepStrictEqual(groups(buildAgentHomeTree([], sessions, { ...defaultAgentHomeViewState(), grouping: 'group', subGrouping }, { chatGroups: [] })), byStatus, subGrouping);
		}
	});
});
