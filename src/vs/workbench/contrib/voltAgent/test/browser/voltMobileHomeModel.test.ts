/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { AgentHomeWorkState } from '../../browser/home/agentHomeModel.js';
import {
	chatMatchesQuery, chatPreview, chatRowHeight, chatsRows, chatsTabCounts, chatWaitingCount, chatWhereLine, inboxBadge, inboxTabChats, inboxTabCounts, IVoltMobileChatView, IVoltMobileHomeContext, IVoltMobileRunGroup, listedChats,
	mobileAvatar, mobileHomeRowHeight, mobileProjects, runGroupSummary, VOLT_MOBILE_CHAT_ROW_HEIGHT, VOLT_MOBILE_CHAT_ROW_TALL, VOLT_MOBILE_PROJECT_HEIGHT, VOLT_MOBILE_SECTION_HEIGHT, VoltMobileHomeRow,
} from '../../browser/web/mobile/voltMobileHomeModel.js';
import { buildInbox } from '../../common/agentInbox.js';

function chat(id: string, extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id, title: id, createdAt: 1, updatedAt: 10, workspaceId: 'w', workspaceLabel: 'volt', workspaceFolder: '/code/volt', turnCount: 2, preview: `${id} preview`, status: 'done', ...extra };
}

/** The context the phone's lists get: the real Inbox over `sessions`, with `unread` and `live` as this window knows them. */
function contextOf(sessions: readonly IAgentSessionMeta[], options: { readonly unread?: readonly string[]; readonly live?: Readonly<Record<string, AgentHomeWorkState>> } = {}): IVoltMobileHomeContext {
	const unread = new Set(options.unread);
	const live = new Map(Object.entries(options.live ?? {}));
	const isUnread = (session: IAgentSessionMeta) => !!session.unread || unread.has(session.id);
	return {
		inbox: buildInbox(sessions, id => unread.has(id), { parentOf: session => session.parentId, isBusy: session => live.has(session.id) }),
		live,
		isUnread,
	};
}

const viewOf = (session: IAgentSessionMeta): IVoltMobileChatView => ({
	title: session.title, project: session.workspaceLabel, age: '1m', unread: !!session.unread, pinned: !!session.pinned, dim: !!session.settled, preview: chatPreview(session, session.title), tags: [],
});
const projectOf = (session: IAgentSessionMeta) => ({ key: session.workspaceFolder ?? '', name: session.workspaceLabel, path: session.workspaceFolder });
const ids = (rows: readonly VoltMobileHomeRow[]) => rows.map(row => row.id);

suite('Volt mobile home: what the phone\'s Inbox and Chats list', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('subagents, side chats and untouched new chats get no row', () => {
		const sessions = [
			chat('a'),
			chat('sub', { subagent: true, parentId: 'a' }),
			chat('side', { parentId: 'a' }),
			chat('blank', { status: 'idle', turnCount: 0 }),
			chat('draft', { status: 'idle', turnCount: 0, hasDraft: true }),
			chat('starting', { status: 'running', turnCount: 0 }),
		];
		assert.deepStrictEqual(listedChats(sessions, session => !!session.subagent || !!session.parentId).map(session => session.id), ['a', 'draft', 'starting']);
	});

	test('the Inbox tabs: what needs you, finished unread, working and failed, with their counts', () => {
		const sessions = [
			chat('asks', { status: 'running', attention: 'approval', updatedAt: 50 }),
			chat('question', { attention: 'question', updatedAt: 20 }),
			chat('failed', { status: 'error', summary: 'The build broke', updatedAt: 30 }),
			chat('cut', { status: 'interrupted', updatedAt: 40 }),
			chat('finished', { unread: true, updatedAt: 60 }),
			chat('finishedLater', { unread: true, updatedAt: 70 }),
			chat('read', { updatedAt: 80 }),
			chat('running', { status: 'running', updatedAt: 90 }),
			chat('starting', { status: 'idle', updatedAt: 95 }),
			chat('snoozedRun', { status: 'running', snoozed: true }),
			chat('archivedRun', { status: 'running', archived: true }),
			chat('settledFail', { status: 'error', settled: true }),
		];
		const context = contextOf(sessions, { live: { starting: 'working' } });

		assert.deepStrictEqual(inboxTabCounts(sessions, context), { all: 6, needs: 2, unread: 2, working: 2, failed: 2 });
		// What needs you first, the longest wait on top; then finished chats, newest first.
		assert.deepStrictEqual(inboxTabChats('all', sessions, context).map(session => session.id), ['question', 'failed', 'cut', 'asks', 'finishedLater', 'finished']);
		assert.deepStrictEqual(inboxTabChats('needs', sessions, context).map(session => session.id), ['question', 'asks']);
		assert.deepStrictEqual(inboxTabChats('failed', sessions, context).map(session => session.id), ['failed', 'cut']);
		assert.deepStrictEqual(inboxTabChats('unread', sessions, context).map(session => session.id), ['finishedLater', 'finished']);
		// Working chats wait on nobody, so they are not in the Inbox: the tab reads every chat.
		assert.deepStrictEqual(inboxTabChats('working', sessions, context).map(session => session.id), ['starting', 'running']);
	});

	test('in the Inbox a chat whose subagent asks reads "Needs you"; its own question or failure keeps its word', () => {
		const needs = { group: 'needsYou', stamp: 1 } as const;
		assert.deepStrictEqual(inboxBadge({ kind: 'working', label: 'Working' }, needs)?.kind, 'input');
		assert.deepStrictEqual(inboxBadge(undefined, needs)?.kind, 'input');
		assert.deepStrictEqual(inboxBadge({ kind: 'failed', label: 'Failed' }, needs), { kind: 'failed', label: 'Failed' });
		assert.deepStrictEqual(inboxBadge({ kind: 'input', label: 'Input' }, needs), { kind: 'input', label: 'Input' });
		assert.deepStrictEqual(inboxBadge({ kind: 'done', label: 'Done' }, { group: 'done', stamp: 1 }), { kind: 'done', label: 'Done' });
		assert.strictEqual(inboxBadge(undefined, undefined), undefined);
	});

	test('Chats: comparisons, pinned chats, then the rest, newest first; put-away chats under their own tabs', () => {
		const sessions = [
			chat('old', { updatedAt: 10 }),
			chat('new', { updatedAt: 90 }),
			chat('pin', { pinned: true, updatedAt: 20 }),
			chat('settled', { settled: true, updatedAt: 95 }),
			chat('snoozed', { snoozed: true, updatedAt: 99 }),
			chat('archived', { archived: true, updatedAt: 100 }),
			chat('running', { status: 'running', updatedAt: 50 }),
			chat('unread', { unread: true, updatedAt: 40 }),
		];
		const context = contextOf(sessions);
		const group: IVoltMobileRunGroup = { id: 'g', title: 'Compare', createdAt: 5, models: 3, status: 'running', live: 1, done: 2, failed: 0 };
		const rows = (tab: Parameters<typeof chatsRows>[0]['tab'], query = '', runGroups: readonly IVoltMobileRunGroup[] = [], projectKey?: string) =>
			chatsRows({ tab, query, projectKey, sessions, context, projectOf, viewOf, runGroups, ageOf: () => '2h' });

		assert.deepStrictEqual(chatsTabCounts(sessions, context), { all: 6, needs: 0, working: 1, unread: 1, pinned: 1, settled: 1, archived: 1 });
		assert.deepStrictEqual(ids(rows('all', '', [group])), [
			'section:compare', 'group:g',
			'section:pinned', 'chat:pin',
			'section:recent', 'chat:settled', 'chat:new', 'chat:running', 'chat:unread', 'chat:old',
		]);
		// Nothing above them: the chats need no title.
		assert.deepStrictEqual(ids(chatsRows({ tab: 'all', query: '', sessions: sessions.filter(session => !session.pinned), context, projectOf, viewOf, runGroups: [], ageOf: () => '' })), ['chat:settled', 'chat:new', 'chat:running', 'chat:unread', 'chat:old']);
		assert.deepStrictEqual(ids(rows('working')), ['chat:running']);
		assert.deepStrictEqual(ids(rows('unread')), ['chat:unread']);
		assert.deepStrictEqual(ids(rows('pinned')), ['chat:pin']);
		assert.deepStrictEqual(ids(rows('settled')), ['chat:settled']);
		assert.deepStrictEqual(ids(rows('archived')), ['chat:archived']);
		// A search is a flat list of what matches, without sections or comparisons.
		assert.deepStrictEqual(ids(rows('all', 'RUN', [group])), ['chat:running']);
		assert.deepStrictEqual(ids(rows('all', 'nothing-like-this')), []);
	});

	test('Projects: one row per folder, the one touched last first, and a project\'s chats once it is opened', () => {
		const sessions = [
			chat('a', { updatedAt: 10 }),
			chat('b', { updatedAt: 30, status: 'running' }),
			chat('c', { workspaceFolder: '/code/shopfront', workspaceLabel: 'shopfront', updatedAt: 50 }),
			chat('gone', { workspaceFolder: '/code/old', workspaceLabel: 'old', archived: true }),
			chat('none', { workspaceFolder: undefined, workspaceLabel: '' }),
		];
		const context = contextOf(sessions);
		assert.deepStrictEqual(mobileProjects(sessions, projectOf, context), [
			{ key: '/code/shopfront', name: 'shopfront', path: '/code/shopfront', chats: 1, working: 0, lastActiveAt: 50 },
			{ key: '/code/volt', name: 'volt', path: '/code/volt', chats: 2, working: 1, lastActiveAt: 30 },
		]);
		const rows = (query: string, projectKey?: string) => chatsRows({ tab: 'projects', query, projectKey, sessions, context, projectOf, viewOf, runGroups: [], ageOf: () => '' });
		assert.deepStrictEqual(ids(rows('')), ['project:/code/shopfront', 'project:/code/volt']);
		assert.deepStrictEqual(ids(rows('shop')), ['project:/code/shopfront']);
		assert.deepStrictEqual(ids(rows('', '/code/volt')), ['chat:b', 'chat:a']);
		assert.deepStrictEqual(ids(rows('b', '/code/volt')), ['chat:b']);
	});

	test('the line under a title is the failure, else the latest reply, unless it only repeats the title', () => {
		assert.deepStrictEqual(chatPreview(chat('a', { status: 'error', summary: 'Rate limit\n reached' }), 'a'), { text: 'Rate limit reached', error: true });
		assert.deepStrictEqual(chatPreview(chat('a', { summary: 'Done: 3 files' }), 'a'), { text: 'Done: 3 files', error: false });
		assert.deepStrictEqual(chatPreview(chat('a', { summary: undefined, preview: 'Fix the build' }), 'a'), { text: 'Fix the build', error: false });
		assert.strictEqual(chatPreview(chat('a', { preview: 'Fix  the build' }), 'Fix the build'), undefined);
		assert.strictEqual(chatPreview(chat('a', { preview: '' }), 'a'), undefined);
	});

	test('a search matches every word typed, in the title, project, branch or latest lines', () => {
		const session = chat('a', { preview: 'Fix the flaky test', lastPrompt: 'please rerun CI', model: 'Fable 5.2' });
		const view = { title: 'Flaky test', project: 'shopfront', branch: 'fix/ci' };
		assert.strictEqual(chatMatchesQuery(session, view, ''), true);
		assert.strictEqual(chatMatchesQuery(session, view, '  SHOP  flaky '), true);
		assert.strictEqual(chatMatchesQuery(session, view, 'fix/ci rerun'), true);
		assert.strictEqual(chatMatchesQuery(session, view, 'fable'), true);
		assert.strictEqual(chatMatchesQuery(session, view, 'shop missing'), false);
	});

	test('every row\'s height is known from what it shows', () => {
		const view = (extra: Partial<IVoltMobileChatView>): IVoltMobileChatView => ({ title: 't', age: '1m', unread: false, pinned: false, dim: false, tags: [], ...extra });
		// A 48px avatar with the title and one quiet line; a chat with a preview gets a second line.
		const bare = chatRowHeight(view({}));
		assert.strictEqual(bare, VOLT_MOBILE_CHAT_ROW_HEIGHT);
		assert.strictEqual(bare, 72);
		assert.strictEqual(chatRowHeight(view({ preview: { text: 'x', error: false } })), VOLT_MOBILE_CHAT_ROW_TALL);
		assert.strictEqual(VOLT_MOBILE_CHAT_ROW_TALL, 88);
		// Its labels ride on the quiet line: they add no height.
		assert.strictEqual(chatRowHeight(view({ tags: [{ text: 'Fable' }] })), bare);
		assert.strictEqual(chatRowHeight(view({ preview: { text: 'x', error: true }, tags: [{ text: 'Fable' }] })), VOLT_MOBILE_CHAT_ROW_TALL);
		const group: IVoltMobileRunGroup = { id: 'g', title: 'Compare', createdAt: 5, models: 1, status: 'done', live: 0, done: 1, failed: 0 };
		assert.strictEqual(mobileHomeRowHeight({ type: 'section', id: 's', label: 'Pinned' }), VOLT_MOBILE_SECTION_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'project', id: 'p', project: { key: 'k', name: 'n', chats: 1, working: 0, lastActiveAt: 1 } }), VOLT_MOBILE_PROJECT_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'runGroup', id: 'g', group, age: '1m' }), bare);
		assert.strictEqual(mobileHomeRowHeight({ type: 'chat', id: 'c', session: chat('c'), view: view({ preview: { text: 'x', error: false } }) }), VOLT_MOBILE_CHAT_ROW_TALL);
	});

	test('a row\'s avatar, its quiet line and its count', () => {
		// The same name always gets the same picture; its first letter or digit, whatever leads it.
		assert.deepStrictEqual(mobileAvatar('shopfront'), mobileAvatar('shopfront'));
		assert.strictEqual(mobileAvatar('shopfront').initial, 'S');
		assert.strictEqual(mobileAvatar('  @volt/web').initial, 'V');
		assert.strictEqual(mobileAvatar('42-things').initial, '4');
		assert.notStrictEqual(mobileAvatar('shopfront').hue, mobileAvatar('volt').hue);
		const hue = mobileAvatar('shopfront').hue;
		assert.ok(Number.isInteger(hue) && hue >= 0 && hue < 360);
		assert.deepStrictEqual(mobileAvatar(undefined), mobileAvatar(''));
		assert.strictEqual(mobileAvatar('').initial, 'V');

		const tags = [{ icon: 'queue' as const, text: '2 queued' }, { icon: 'model' as const, text: 'Fable 5.2' }];
		// allow-any-unicode-next-line
		assert.strictEqual(chatWhereLine({ project: 'shopfront', branch: 'main', tags, preview: undefined }), 'shopfront · main · 2 queued · Fable 5.2');
		// The model gives way to the preview it would crowd.
		// allow-any-unicode-next-line
		assert.strictEqual(chatWhereLine({ project: 'shopfront', branch: undefined, tags, preview: { text: 'Done', error: false } }), 'shopfront · 2 queued');
		assert.strictEqual(chatWhereLine({ project: undefined, branch: undefined, tags: [], preview: undefined }), '');

		assert.strictEqual(chatWaitingCount({ attention: undefined }, false), 0);
		assert.strictEqual(chatWaitingCount({ attention: undefined }, true), 1);
		assert.strictEqual(chatWaitingCount({ attention: 'question' }, false), 1);
		assert.strictEqual(chatWaitingCount({ attention: 'approval' }, true), 2);
	});

	test('a comparison says how far its runs got', () => {
		// allow-any-unicode-next-line
		assert.strictEqual(runGroupSummary({ id: 'g', title: 't', createdAt: 1, models: 3, status: 'running', live: 1, done: 1, failed: 1 }), '3 models · 1 running · 1 done · 1 failed');
		assert.strictEqual(runGroupSummary({ id: 'g', title: 't', createdAt: 1, models: 1, status: 'done', live: 0, done: 0, failed: 0 }), '1 model');
	});
});
