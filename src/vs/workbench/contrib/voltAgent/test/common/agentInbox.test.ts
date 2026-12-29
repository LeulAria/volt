/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { inboxGroupOf, isInboxSession, sortInboxSessions } from '../../common/agentInbox.js';

const read = () => false;
const unread = () => true;

function chat(extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id: 'c', title: 'c', createdAt: 1, updatedAt: 10, workspaceId: 'w', workspaceLabel: 'volt', turnCount: 2, preview: 'c', status: 'done', ...extra };
}

suite('Agent inbox', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('every status, read and unread', () => {
		const group = (extra: Partial<IAgentSessionMeta>) => [inboxGroupOf(chat(extra), read), inboxGroupOf(chat(extra), unread)];
		assert.deepStrictEqual({
			approval: group({ status: 'running', attention: 'approval' }),
			question: group({ attention: 'question' }),
			error: group({ status: 'error' }),
			interrupted: group({ status: 'interrupted' }),
			running: group({ status: 'running' }),
			done: group({ status: 'done' }),
			cancelled: group({ status: 'cancelled' }),
			idle: group({ status: 'idle' }),
			neverSent: group({ status: 'idle', turnCount: 0 }),
			draft: group({ status: 'idle', hasDraft: true }),
		}, {
			approval: ['needsYou', 'needsYou'],
			question: ['needsYou', 'needsYou'],
			error: ['needsYou', 'needsYou'],
			interrupted: ['needsYou', 'needsYou'],
			running: [undefined, undefined],
			done: [undefined, 'done'],
			cancelled: [undefined, 'done'],
			idle: [undefined, 'done'],
			neverSent: [undefined, undefined],
			draft: [undefined, undefined],
		});
	});

	test('history\'s own unread mark counts, and the lookup is asked about the chat', () => {
		assert.strictEqual(inboxGroupOf(chat({ unread: true }), read), 'done');
		assert.strictEqual(isInboxSession(chat({ id: 'a' }), id => id === 'a'), true);
		assert.strictEqual(isInboxSession(chat({ id: 'b' }), id => id === 'a'), false);
	});

	test('archived, snoozed and subagent chats are out, whatever they wait on and even when held', () => {
		const held = new Set(['c']);
		for (const extra of [{ archived: true }, { snoozed: true }, { subagent: true }]) {
			assert.strictEqual(isInboxSession(chat({ ...extra, attention: 'approval' }), unread, { held }), false, JSON.stringify(extra));
			assert.strictEqual(isInboxSession(chat({ ...extra, unread: true }), unread, { held }), false, JSON.stringify(extra));
		}
		assert.strictEqual(isInboxSession(chat({ attention: 'question' }), unread, { isSubagent: () => true }), false);
	});

	test('a settled chat comes back only to ask something', () => {
		assert.strictEqual(isInboxSession(chat({ settled: true, status: 'error' }), unread), false);
		assert.strictEqual(isInboxSession(chat({ settled: true }), unread, { held: new Set(['c']) }), false);
		assert.strictEqual(inboxGroupOf(chat({ settled: true, attention: 'question' }), read), 'needsYou');
	});

	test('a chat the orchestrator still works on is not finished; one that asks still needs the user', () => {
		assert.strictEqual(isInboxSession(chat(), unread, { isBusy: () => true }), false);
		assert.strictEqual(isInboxSession(chat({ status: 'error' }), read, { isBusy: () => true }), false, 'a retry is starting');
		assert.strictEqual(inboxGroupOf(chat({ attention: 'approval' }), read, { isBusy: () => true }), 'needsYou');
	});

	test('an opened row stays while held, and leaves when it is let go', () => {
		const held = new Set(['c']);
		assert.strictEqual(inboxGroupOf(chat(), read, { held }), 'done', 'read');
		assert.strictEqual(inboxGroupOf(chat({ status: 'running' }), read, { held }), 'done', 'answered');
		assert.strictEqual(inboxGroupOf(chat({ attention: 'approval' }), read, { held }), 'needsYou', 'still waiting');
		assert.strictEqual(isInboxSession(chat(), read, { held: new Set(['other']) }), false);
		assert.strictEqual(isInboxSession(chat(), read, { held: new Set() }), false);
	});

	test('needs you first, longest wait on top; then finished, newest first', () => {
		const sessions = [
			chat({ id: 'done-old', updatedAt: 1 }),
			chat({ id: 'ask-new', updatedAt: 9, attention: 'question' }),
			chat({ id: 'working', updatedAt: 8, status: 'running' }),
			chat({ id: 'done-woke', updatedAt: 2, wokeAt: 20 }),
			chat({ id: 'failed-old', updatedAt: 3, status: 'error' }),
			chat({ id: 'done-new', updatedAt: 7 }),
		];
		const before = [...sessions];
		assert.deepStrictEqual(sortInboxSessions(sessions, unread).map(session => session.id), ['failed-old', 'ask-new', 'done-woke', 'done-new', 'done-old']);
		assert.deepStrictEqual(sessions, before, 'the input is left alone');
	});
});
