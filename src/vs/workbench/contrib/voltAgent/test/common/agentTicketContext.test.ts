/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { compileTicketContext, filterTicketContext, ITicketContextChat, ITicketContextInputs, ITicketLogEntry, parseTicketLog, parseTicketLogInput, TICKET_LOG_DETAIL_MAX, TICKET_LOG_FILES_MAX, TICKET_LOG_TITLE_MAX, ticketLogDigest } from '../../common/agentTicketContext.js';

suite('Volt ticket context', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const entry = (id: string, at: number, more: Partial<ITicketLogEntry> = {}): ITicketLogEntry => ({ id, ticketKey: 'WEB-1', chatId: 'a', at, kind: 'decision', title: `Entry ${id}`, ...more });
	const chat = (id: string, more: Partial<ITicketContextChat> = {}): ITicketContextChat => ({ id, title: `Chat ${id}`, createdAt: 10, updatedAt: 20, status: 'idle', turnCount: 1, ...more });
	const inputs = (more: Partial<ITicketContextInputs>): ITicketContextInputs => ({ log: [], chats: [], pullRequests: [], artifacts: [], ...more });
	const ids = (items: readonly { readonly id: string }[]) => items.map(item => item.id);

	suite('parseTicketLogInput', () => {

		test('a title alone is a decision, on one line', () => {
			assert.deepStrictEqual(parseTicketLogInput({ title: '  Keep the\n old   route ' }), { kind: 'decision', title: 'Keep the old route' });
		});

		test('every field is kept, trimmed', () => {
			assert.deepStrictEqual(
				parseTicketLogInput({ kind: 'blocker', title: 'No staging key', detail: ' Asked the user. ', files: ['src/a.ts'], ticket: ' ENG-12 ' }),
				{ kind: 'blocker', title: 'No staging key', detail: 'Asked the user.', files: ['src/a.ts'], ticket: 'ENG-12' });
		});

		test('an unknown kind, a missing title and a non-object say what is wrong', () => {
			assert.match(String(parseTicketLogInput({ kind: 'diary', title: 'x' })), /^kind must be one of decision, step/);
			assert.match(String(parseTicketLogInput({ kind: 'step' })), /^title is required/);
			assert.match(String(parseTicketLogInput({ title: ' \n ' })), /^title is required/);
			assert.match(String(parseTicketLogInput(undefined)), /^log_ticket takes an object/);
		});

		test('a long title and detail are clipped to their limits', () => {
			const parsed = parseTicketLogInput({ title: 't'.repeat(TICKET_LOG_TITLE_MAX + 1), detail: 'd'.repeat(TICKET_LOG_DETAIL_MAX + 1) });
			assert.ok(typeof parsed !== 'string');
			assert.strictEqual(parsed.title, `${'t'.repeat(TICKET_LOG_TITLE_MAX - 1)}\u2026`);
			assert.strictEqual(parsed.detail, `${'d'.repeat(TICKET_LOG_DETAIL_MAX - 1)}\u2026`);
			assert.deepStrictEqual(parseTicketLogInput({ title: 't'.repeat(TICKET_LOG_TITLE_MAX) }), { kind: 'decision', title: 't'.repeat(TICKET_LOG_TITLE_MAX) });
		});

		test('files keep only paths, up to the limit', () => {
			assert.deepStrictEqual(parseTicketLogInput({ title: 'x', files: [' src/a.ts ', '', 3, null, 'src/b.ts'] }), { kind: 'decision', title: 'x', files: ['src/a.ts', 'src/b.ts'] });
			assert.deepStrictEqual(parseTicketLogInput({ title: 'x', files: ['  '] }), { kind: 'decision', title: 'x' });
			const many = parseTicketLogInput({ title: 'x', files: Array.from({ length: TICKET_LOG_FILES_MAX + 5 }, (_, i) => `f${i}`) });
			assert.ok(typeof many !== 'string');
			assert.strictEqual(many.files?.length, TICKET_LOG_FILES_MAX);
		});
	});

	test('parseTicketLog skips torn and incomplete lines and keeps the rest', () => {
		const first = entry('1', 1, { detail: 'why', files: ['src/a.ts'] });
		const last = entry('2', 2, { kind: 'handoff' });
		const content = [
			JSON.stringify(first),
			JSON.stringify(entry('torn', 3)).slice(0, 40),
			'',
			'null',
			JSON.stringify({ ...entry('kind', 4), kind: 'diary' }),
			JSON.stringify({ ...entry('time', 5), at: 'today' }),
			JSON.stringify(last),
		].join('\n');
		assert.deepStrictEqual(parseTicketLog(content), [first, last]);
		assert.deepStrictEqual(parseTicketLog(''), []);
	});

	suite('compileTicketContext', () => {

		test('the log, chats, pull requests and artifacts become one history, newest first', () => {
			const items = compileTicketContext(inputs({
				log: [entry('1', 15, { detail: 'why', files: ['src/a.ts'] })],
				chats: [chat('a', { model: 'opus', summary: 'Done.' })],
				pullRequests: [{ key: 'p', number: 7, url: 'https://example.com/7', title: 'Fix dates', state: 'merged', linkedAt: 18, createdAt: 17, mergedAt: 30, chatId: 'a' }],
				artifacts: [{ id: 'v', name: 'demo.webm', kind: 'video', path: '/tmp/demo.webm', createdAt: 16, chatId: 'a' }],
			}));
			assert.deepStrictEqual(items.map(({ id, at, kind, title, source }) => ({ id, at, kind, title, source })), [
				{ id: 'merged:p', at: 30, kind: 'merged', title: '#7 Fix dates', source: 'volt' },
				{ id: 'end:a', at: 20, kind: 'finished', title: 'Chat a', source: 'volt' },
				{ id: 'pr:p', at: 17, kind: 'pr', title: '#7 Fix dates', source: 'volt' },
				{ id: 'artifact:v', at: 16, kind: 'artifact', title: 'demo.webm', source: 'volt' },
				{ id: 'log:1', at: 15, kind: 'decision', title: 'Entry 1', source: 'agent' },
				{ id: 'start:a', at: 10, kind: 'started', title: 'Chat a', source: 'volt' },
			]);
			assert.deepStrictEqual(items[4].files, ['src/a.ts']);
			assert.strictEqual(items[1].detail, 'Done.');
			assert.strictEqual(items[3].url, '/tmp/demo.webm');
		});

		test('a chat that failed says so; one still running or never run has no end', () => {
			const items = compileTicketContext(inputs({
				chats: [chat('failed', { status: 'failed' }), chat('running', { status: 'running' }), chat('unsent', { turnCount: 0 })],
			}));
			assert.deepStrictEqual(items.map(item => [item.id, item.kind]), [
				['end:failed', 'failed'],
				['start:failed', 'started'],
				['start:running', 'started'],
				['start:unsent', 'started'],
			]);
		});

		test('an open pull request is one item, at its link time when its own is unknown', () => {
			const items = compileTicketContext(inputs({ pullRequests: [{ key: 'p', number: 7, url: 'https://example.com/7', state: 'open', linkedAt: 18 }] }));
			assert.deepStrictEqual(items.map(item => [item.id, item.at, item.title]), [['pr:p', 18, '#7']]);
		});

		test('at the same time, what an agent recorded comes before what Volt saw', () => {
			assert.deepStrictEqual(ids(compileTicketContext(inputs({ log: [entry('1', 10)], chats: [chat('a', { turnCount: 0 })] }))), ['log:1', 'start:a']);
		});
	});

	suite('filterTicketContext', () => {

		const items = compileTicketContext(inputs({
			log: [
				entry('1', 5, { title: 'Stream the CSV', detail: 'Memory ran out', files: ['src/export.ts'] }),
				entry('2', 15, { chatId: 'b', kind: 'blocker', title: 'No staging key' }),
			],
			pullRequests: [{ key: 'p', number: 7, url: 'https://example.com/7', title: 'Export', linkedAt: 25 }],
		}));

		test('no filter, or an empty one, keeps everything', () => {
			assert.deepStrictEqual(ids(filterTicketContext(items, {})), ['pr:p', 'log:2', 'log:1']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { chats: new Set(), kinds: new Set(), text: ' ' })), ['pr:p', 'log:2', 'log:1']);
		});

		test('by chat (an item of no chat stays out), by kind and by time', () => {
			assert.deepStrictEqual(ids(filterTicketContext(items, { chats: new Set(['a']) })), ['log:1']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { kinds: new Set(['blocker', 'pr']) })), ['pr:p', 'log:2']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { since: 15 })), ['pr:p', 'log:2']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { since: 15, chats: new Set(['a']) })), []);
		});

		test('by text: every word, in the title, detail or files', () => {
			assert.deepStrictEqual(ids(filterTicketContext(items, { text: 'csv MEMORY export.ts' })), ['log:1']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { text: 'export' })), ['pr:p', 'log:1']);
			assert.deepStrictEqual(ids(filterTicketContext(items, { text: 'csv staging' })), []);
		});
	});

	suite('ticketLogDigest', () => {

		const at = Date.UTC(2026, 0, 2, 3, 4);

		test('nothing recorded gives nothing', () => {
			assert.strictEqual(ticketLogDigest([], () => undefined), undefined);
		});

		test('the lines read oldest first, with their detail and chat', () => {
			const digest = ticketLogDigest([
				entry('2', at + 60_000, { chatId: 'gone', kind: 'finding', title: 'Dates are UTC' }),
				entry('1', at, { title: 'Stream the CSV', detail: 'Memory\nran out' }),
			], id => id === 'a' ? 'Export API' : undefined);
			assert.deepStrictEqual(digest?.split('\n'), [
				'What agents recorded on this ticket (log_ticket), oldest first:',
				'- 2026-01-02 03:04 decision: Stream the CSV (Memory ran out) [Export API]',
				'- 2026-01-02 03:05 finding: Dates are UTC',
			]);
		});

		test('past the limit the oldest are left out', () => {
			const digest = ticketLogDigest([entry('1', at), entry('2', at + 1), entry('3', at + 2)], () => undefined, 2);
			assert.deepStrictEqual(digest?.split('\n').slice(1).map(line => line.slice(-7)), ['Entry 2', 'Entry 3']);
		});
	});
});
