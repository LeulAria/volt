/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { bulkToggleTarget, CHAT_DRAG_TYPE, chatRange, chatsFromDrop, draggedChats, inListOrder, isChatDrag, setDraggedChats } from '../../browser/home/agentChatSelection.js';

/** The part of a DataTransfer a drop reads. */
function transfer(entries: Record<string, string>): DataTransfer {
	return { types: Object.keys(entries), getData: (type: string) => entries[type] ?? '' } as unknown as DataTransfer;
}

suite('Agent chat selection', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const order = ['a', 'b', 'c', 'd', 'e'];

	test('a Shift-click takes every row from the anchor to the clicked one, in either direction', () => {
		assert.deepStrictEqual(chatRange(order, 'b', 'd'), ['b', 'c', 'd']);
		assert.deepStrictEqual(chatRange(order, 'd', 'b'), ['b', 'c', 'd'], 'upward keeps the list order');
		assert.deepStrictEqual(chatRange(order, 'c', 'c'), ['c']);
		assert.deepStrictEqual(chatRange(order, 'a', 'e'), order);
	});

	test('without an anchor in the list only the clicked chat is taken; a chat not listed takes nothing', () => {
		assert.deepStrictEqual(chatRange(order, undefined, 'c'), ['c']);
		assert.deepStrictEqual(chatRange(order, 'gone', 'c'), ['c'], 'the anchor was filtered out');
		assert.deepStrictEqual(chatRange(order, 'a', 'gone'), []);
	});

	test('a selection reads in the list order, whatever order it was picked in', () => {
		assert.deepStrictEqual(inListOrder(new Set(['d', 'a', 'c']), order), ['a', 'c', 'd']);
		assert.deepStrictEqual(inListOrder(['e', 'gone', 'b'], order), ['b', 'e', 'gone'], 'a chat that left the list comes last');
		assert.deepStrictEqual(inListOrder([], order), []);
	});

	test('a bulk toggle turns the state on while any chat lacks it, off only when all have it', () => {
		assert.strictEqual(bulkToggleTarget([false, false]), true);
		assert.strictEqual(bulkToggleTarget([true, false, true]), true, 'a mixed selection is pinned, not unpinned');
		assert.strictEqual(bulkToggleTarget([true, true]), false);
	});

	test('dragged chats are read back from the drop, and other drags are not chats', () => {
		const chats = [{ id: 'a', title: 'Fix OAuth' }, { id: 'b', title: 'Rate limit' }];
		const drop = transfer({ [CHAT_DRAG_TYPE]: JSON.stringify(chats), 'text/plain': 'x' });
		assert.ok(isChatDrag(drop));
		assert.deepStrictEqual(chatsFromDrop(drop), chats);
		assert.ok(!isChatDrag(transfer({ Files: '' })));
		assert.strictEqual(chatsFromDrop(transfer({ Files: '' })), undefined);
		assert.strictEqual(chatsFromDrop(undefined), undefined);
	});

	test('a damaged or foreign payload yields no chats instead of throwing', () => {
		assert.strictEqual(chatsFromDrop(transfer({ [CHAT_DRAG_TYPE]: '{not json' })), undefined);
		assert.strictEqual(chatsFromDrop(transfer({ [CHAT_DRAG_TYPE]: '{"id":"a"}' })), undefined, 'not a list');
		assert.strictEqual(chatsFromDrop(transfer({ [CHAT_DRAG_TYPE]: '[{"id":1,"title":"x"},{"title":"y"}]' })), undefined);
		assert.deepStrictEqual(chatsFromDrop(transfer({ [CHAT_DRAG_TYPE]: '[{"id":"a","title":"A","extra":true},null,{"id":7}]' })), [{ id: 'a', title: 'A', extra: true }]);
	});

	test('the drag in progress is known while it lasts', () => {
		assert.strictEqual(draggedChats(), undefined);
		setDraggedChats([{ id: 'a', title: 'A' }]);
		assert.deepStrictEqual(draggedChats(), [{ id: 'a', title: 'A' }]);
		setDraggedChats([]);
		assert.strictEqual(draggedChats(), undefined, 'an empty drag is no drag');
		setDraggedChats([{ id: 'a', title: 'A' }]);
		setDraggedChats(undefined);
		assert.strictEqual(draggedChats(), undefined);
	});
});
