/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { approvalDetail, buildNeedsYou, INeedsYouChat, INeedsYouQuestionRequest, oneLine, questionDetail, quickAnswer, sortNeedsYou, waitText } from '../../../common/audit/needsYou.js';

suite('Volt needs you', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const MIN = 60_000;
	const NOW = 1_000 * MIN;

	const chat = (id: string, extra: Partial<INeedsYouChat> = {}): INeedsYouChat => ({ id, title: `Chat ${id}`, project: 'volt', ...extra });
	const single: INeedsYouQuestionRequest = {
		id: 'q1', chatId: 'b',
		questions: [{ id: 'which', prompt: 'Which  database\nshould I use?', multiple: false, options: [{ id: 'pg', label: 'Postgres' }, { id: 'sqlite', label: 'SQLite' }] }],
	};

	test('wait text', () => {
		assert.strictEqual(waitText(NOW - 20_000, NOW), '<1m');
		assert.strictEqual(waitText(NOW - 12 * MIN, NOW), '12m');
		assert.strictEqual(waitText(NOW - 60 * MIN, NOW), '1h');
		assert.strictEqual(waitText(NOW - 185 * MIN, NOW), '3h 5m');
		assert.strictEqual(waitText(NOW - 49 * 60 * MIN, NOW), '2d');
		// A clock that runs behind never shows a negative wait.
		assert.strictEqual(waitText(NOW + 5 * MIN, NOW), '<1m');
	});

	test('one line', () => {
		assert.strictEqual(oneLine('  a\n\tb  '), 'a b');
		assert.strictEqual(oneLine(undefined), '');
		assert.strictEqual(oneLine('abcdefghij', 5), 'abcd\u2026');
	});

	test('approval and question details', () => {
		assert.strictEqual(approvalDetail({ id: 'a1', chatId: 'a', action: 'shell', resource: 'npm install\n lodash', createdAt: 1 }), 'shell: npm install lodash');
		assert.strictEqual(approvalDetail({ id: 'a1', chatId: 'a', action: 'edit', resource: 'src/a.ts', reason: 'outside the project', createdAt: 1 }), 'edit: src/a.ts (outside the project)');
		assert.strictEqual(approvalDetail({ id: 'a1', chatId: 'a', action: 'edit', resource: 'src/a.ts', reason: 'preset:edit:*', createdAt: 1 }), 'edit: src/a.ts', 'a policy rule id is not shown');
		assert.strictEqual(approvalDetail({ id: 'a1', chatId: 'a', action: 'shell', resource: 'git push -f', reason: 'Force push: overwrites history on the remote', createdAt: 1 }), 'shell: git push -f (Force push: overwrites history on the remote)');
		assert.strictEqual(questionDetail(single), 'Which database should I use?');
		assert.strictEqual(questionDetail({ ...single, questions: [...single.questions, ...single.questions, ...single.questions] }), 'Which database should I use? (+2 more)');
	});

	test('only one single-choice question with a few options is answered in place', () => {
		assert.deepStrictEqual(quickAnswer(single), { questionId: 'which', options: [{ id: 'pg', label: 'Postgres' }, { id: 'sqlite', label: 'SQLite' }] });
		assert.strictEqual(quickAnswer({ ...single, questions: [...single.questions, ...single.questions] }), undefined);
		assert.strictEqual(quickAnswer({ ...single, questions: [{ ...single.questions[0], multiple: true }] }), undefined);
		assert.strictEqual(quickAnswer({ ...single, questions: [{ ...single.questions[0], options: [] }] }), undefined);
		const many = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id }));
		assert.strictEqual(quickAnswer({ ...single, questions: [{ ...single.questions[0], options: many }] }), undefined);
	});

	test('requests become items that can be answered, longest wait first', () => {
		const items = buildNeedsYou({
			now: NOW,
			chats: [
				chat('a', { inputs: [{ id: 'a1', kind: 'approval', at: NOW - 5 * MIN }], attention: 'approval' }),
				chat('b', { inputs: [{ id: 'q1', kind: 'question', at: NOW - 40 * MIN }], attention: 'question' }),
			],
			approvals: [{ id: 'a1', chatId: 'a', action: 'shell', resource: 'rm -rf dist', risk: 'high', createdAt: NOW - 5 * MIN }],
			questions: [single],
		});
		assert.deepStrictEqual(items.map(item => item.key), ['question:q1', 'approval:a1']);
		assert.deepStrictEqual(items[0], {
			key: 'question:q1', kind: 'question', chatId: 'b', title: 'Chat b', project: 'volt', detail: 'Which database should I use?',
			since: NOW - 40 * MIN, requestId: 'q1', questionId: 'which', options: [{ id: 'pg', label: 'Postgres' }, { id: 'sqlite', label: 'SQLite' }],
		});
		assert.deepStrictEqual(items[1], {
			key: 'approval:a1', kind: 'approval', chatId: 'a', title: 'Chat a', project: 'volt', detail: 'shell: rm -rf dist',
			since: NOW - 5 * MIN, requestId: 'a1', risk: 'high',
		});
	});

	test('a multi-question request has no options', () => {
		const [item] = buildNeedsYou({ now: NOW, chats: [chat('b')], approvals: [], questions: [{ ...single, questions: [...single.questions, ...single.questions] }] });
		assert.strictEqual(item.requestId, 'q1');
		assert.strictEqual(item.options, undefined);
		assert.strictEqual(item.questionId, undefined);
	});

	test('a chat known to wait without its request opens the chat', () => {
		const items = buildNeedsYou({ now: NOW, chats: [chat('a', { attention: 'approval', lastAt: NOW - 9 * MIN })], approvals: [], questions: [] });
		assert.deepStrictEqual(items, [{ key: 'approval:chat:a', kind: 'approval', chatId: 'a', title: 'Chat a', project: 'volt', detail: '', since: NOW - 9 * MIN }]);
	});

	test('a subagent\'s request is not listed again under its parent', () => {
		const items = buildNeedsYou({
			now: NOW,
			chats: [chat('parent', { attention: 'approval' }), chat('child', { subagent: true, parentId: 'parent' })],
			approvals: [{ id: 'a1', chatId: 'child', action: 'shell', resource: 'make', createdAt: NOW - MIN }],
			questions: [],
		});
		assert.deepStrictEqual(items.map(item => item.key), ['approval:a1']);
	});

	test('failed and interrupted runs are listed while recent', () => {
		const items = buildNeedsYou({
			now: NOW,
			chats: [
				chat('f', { state: 'failed', error: 'Rate  limited', lastAt: NOW - 30 * MIN }),
				chat('i', { state: 'interrupted', lastAt: NOW - 10 * MIN }),
				chat('old', { state: 'failed', lastAt: NOW - 25 * 60 * MIN }),
				chat('sub', { state: 'failed', subagent: true, lastAt: NOW - MIN }),
				chat('put-away', { state: 'failed', dismissed: true, lastAt: NOW - MIN }),
				chat('archived', { state: 'failed', archived: true, lastAt: NOW - MIN }),
				chat('fine', { state: 'idle', lastAt: NOW - MIN }),
			],
			approvals: [],
			questions: [],
		});
		assert.deepStrictEqual(items, [
			{ key: 'failed:f', kind: 'failed', chatId: 'f', title: 'Chat f', project: 'volt', detail: 'Rate limited', since: NOW - 30 * MIN },
			{ key: 'failed:i', kind: 'failed', chatId: 'i', title: 'Chat i', project: 'volt', detail: '', since: NOW - 10 * MIN, interrupted: true },
		]);
	});

	test('archived chats and empty requests are left out', () => {
		const items = buildNeedsYou({
			now: NOW,
			chats: [chat('a', { archived: true, attention: 'question' })],
			approvals: [{ id: 'a1', chatId: 'a', action: 'shell', resource: 'ls', createdAt: NOW }],
			questions: [{ id: 'q0', chatId: 'z', questions: [] }],
		});
		assert.deepStrictEqual(items, []);
	});

	test('a request of an unknown chat is still listed', () => {
		const [item] = buildNeedsYou({ now: NOW, chats: [], approvals: [{ id: 'a1', chatId: 'ghost', action: 'web', resource: 'https://example.com', createdAt: NOW - MIN }], questions: [] });
		assert.strictEqual(item.chatId, 'ghost');
		assert.strictEqual(item.title, '');
		assert.strictEqual(item.since, NOW - MIN);
	});

	test('sorting is stable for equal waits', () => {
		const base = { kind: 'failed' as const, chatId: 'x', title: '', project: '', detail: '' };
		const sorted = sortNeedsYou([{ ...base, key: 'b', since: 5 }, { ...base, key: 'a', since: 5 }, { ...base, key: 'c', since: 1 }]);
		assert.deepStrictEqual(sorted.map(item => item.key), ['c', 'a', 'b']);
	});
});
