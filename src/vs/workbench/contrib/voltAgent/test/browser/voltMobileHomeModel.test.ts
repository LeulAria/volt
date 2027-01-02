/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { AgentHomeWorkState } from '../../browser/home/agentHomeModel.js';
import {
	chatCarriesLine, chatMatchesQuery, chatModelName, chatPlaceLine, chatPreview, chatRowHeight, chatsRows, chatsTabCounts, chatWaitingCount, chatWhereLine, detailRowHeight, homeGroups, homeRows, homeRowSegments, homeStats, homeUsage, homeUsageCard, inboxBadge,
	inboxPreview, inboxRowMatches, inboxStatus, inboxTabChats, inboxTabCounts, inboxTitleLines, IVoltMobileChatView, IVoltMobileHomeContext, IVoltMobileRunGroup, listedChats, mobileAvatar, mobileHomeRowHeight, mobileProjects, modelHue, recentChats,
	reconnectNotice, runGroupSummary, usageResetLabel, usageSpendLabel, VOLT_MOBILE_CHAT_ROW_HEIGHT, VOLT_MOBILE_CHAT_ROW_TALL, VOLT_MOBILE_DETAIL_ROW_HEIGHT, VOLT_MOBILE_DETAIL_ROW_LINE, VOLT_MOBILE_HOME_BLANK_HEIGHT,
	VOLT_MOBILE_HOME_HEADING_HEIGHT, VOLT_MOBILE_HOME_NAV_HEIGHT, VOLT_MOBILE_HOME_NOTICE_HEIGHT, VOLT_MOBILE_HOME_RECENT, VOLT_MOBILE_HOME_STATS_HEIGHT, VOLT_MOBILE_HOME_USAGE_HEIGHT, VOLT_MOBILE_HOME_USAGE_TALL, VOLT_MOBILE_PROJECT_HEIGHT,
	VOLT_MOBILE_SECTION_HEIGHT, VoltMobileHomeRow,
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

	test('Home: the four counts, the grouped card, usage, then the five latest chats', () => {
		const sessions = [
			chat('old', { updatedAt: 10 }),
			chat('new', { updatedAt: 90 }),
			chat('pin', { pinned: true, updatedAt: 20 }),
			chat('settled', { settled: true, updatedAt: 95 }),
			chat('snoozed', { snoozed: true, updatedAt: 99 }),
			chat('archived', { archived: true, updatedAt: 100 }),
			chat('running', { status: 'running', updatedAt: 50 }),
			chat('unread', { unread: true, updatedAt: 40 }),
			chat('asks', { attention: 'question', updatedAt: 30, workspaceFolder: '/code/shopfront', workspaceLabel: 'shopfront' }),
		];
		const context = contextOf(sessions);
		const counts = chatsTabCounts(sessions, context);
		assert.deepStrictEqual(counts, { all: 7, needs: 1, working: 1, unread: 1, pinned: 1, settled: 1, archived: 1 });

		// Only what waits on the user is drawn in colour.
		assert.deepStrictEqual(homeStats(counts), [
			{ tab: 'needs', label: 'Needs you', count: 1, attention: true },
			{ tab: 'working', label: 'Working', count: 1, attention: false },
			{ tab: 'unread', label: 'Unread', count: 1, attention: false },
			{ tab: 'pinned', label: 'Pinned', count: 1, attention: false },
		]);
		assert.strictEqual(homeStats({ needs: 0, working: 0, unread: 0, pinned: 0 })[0].attention, false);
		assert.deepStrictEqual(homeGroups(counts, 2), [
			{ tab: 'all', label: 'All chats', count: 7 },
			{ tab: 'projects', label: 'Projects', count: 2 },
			{ tab: 'settled', label: 'Settled', count: 1 },
			{ tab: 'archived', label: 'Archived', count: 1 },
		]);

		// The latest chats of the All tab: nothing snoozed or archived, and no more than five.
		assert.strictEqual(VOLT_MOBILE_HOME_RECENT, 5);
		assert.deepStrictEqual(recentChats(sessions, context).map(session => session.id), ['settled', 'new', 'running', 'unread', 'asks']);
		assert.deepStrictEqual(recentChats(sessions, context, 2).map(session => session.id), ['settled', 'new']);

		const rows = homeRows({ sessions, context, projectOf, viewOf, usage: undefined, now: 1_000 });
		assert.deepStrictEqual(ids(rows), [
			'home:stats',
			'home:nav:all', 'home:nav:projects', 'home:nav:settled', 'home:nav:archived',
			'home:usage',
			'home:recent', 'recent:settled', 'recent:new', 'recent:running', 'recent:unread', 'recent:asks',
		]);
		// The grouped card's top corners are on its first row; Usage, under Archived, carries its bottom ones. Projects counts folders.
		const nav = rows.flatMap(row => row.type === 'nav' ? [[row.group.count, row.first, row.last]] : []);
		assert.deepStrictEqual(nav, [[7, true, false], [2, false, false], [1, false, false], [1, false, false]]);
		// Two groups of segments, the grouped card with Usage as its last segment, and Recent; the cards and the title between them are none.
		assert.deepStrictEqual([...homeRowSegments(rows)], [
			['home:nav:all', 'first'], ['home:nav:projects', 'middle'], ['home:nav:settled', 'middle'], ['home:nav:archived', 'middle'], ['home:usage', 'last'],
			['recent:settled', 'first'], ['recent:new', 'middle'], ['recent:running', 'middle'], ['recent:unread', 'middle'], ['recent:asks', 'last'],
		]);

		// The connection's card leads while it is down; without a chat the words for it take Recent's place.
		const notice = reconnectNotice('reconnecting', 'Work Mac');
		assert.strictEqual(ids(homeRows({ sessions, context, projectOf, viewOf, notice, usage: undefined, now: 1_000 }))[0], 'home:notice');
		assert.deepStrictEqual(ids(homeRows({ sessions: [], context: contextOf([]), projectOf, viewOf, usage: undefined, now: 1_000 })), [
			'home:stats', 'home:nav:all', 'home:nav:projects', 'home:nav:settled', 'home:nav:archived', 'home:usage', 'home:blank',
		]);
	});

	test('Home\'s usage: today\'s spend and the fullest window that has not reset', () => {
		const hour = 3_600_000;
		const dayStart = 100 * hour;
		const now = dayStart + 5 * hour;
		const snapshot = { buckets: [{ hour: dayStart - hour, costUsd: 9 }, { hour: dayStart, costUsd: 1.25 }, { hour: dayStart + 2 * hour, costUsd: 2.5 }] };
		const resetsAt = now + 130 * 60_000;
		const limits = [
			{ provider: 'claude', windows: [{ id: 's', label: 'Current session', usedPercent: 41.6, resetsAt }, { id: 'w', label: 'Weekly', usedPercent: 80, resetsAt: now - 1 }] },
			{ provider: 'codex', windows: [{ id: 's', label: '5h limit', usedPercent: 12 }] },
			{ provider: 'cursor', error: 'Signed out', windows: [{ id: 'm', label: 'Monthly', usedPercent: 99 }] },
		] as const;

		// A window whose reset has passed and an account that could not be read are left out.
		// allow-any-unicode-next-line
		const fullest = { label: 'Claude · Current session', usedPercent: 42, resetsAt };
		assert.deepStrictEqual(homeUsage(snapshot, limits, now, dayStart), { spendTodayUsd: 3.75, limit: fullest });
		assert.deepStrictEqual(homeUsage(snapshot, [], now, dayStart), { spendTodayUsd: 3.75 });
		// allow-any-unicode-next-line
		assert.deepStrictEqual(homeUsage(undefined, [limits[1]], now, dayStart), { limit: { label: 'Codex · 5h limit', usedPercent: 12 } });
		assert.strictEqual(homeUsage(undefined, undefined, now, dayStart), undefined);
		assert.strictEqual(homeUsage(undefined, [limits[2]], now, dayStart), undefined);

		// Nothing known: one line with no figure at its end. A spend is at the line's end, with a limit or without.
		assert.deepStrictEqual(homeUsageCard(undefined, now), { subtitle: 'Spend and limits across your agents' });
		assert.deepStrictEqual(homeUsageCard({ spendTodayUsd: 3.75 }, now), { subtitle: '$3.75 today', spend: '$3.75 today' });
		assert.deepStrictEqual(homeUsageCard({ spendTodayUsd: 3.75, limit: fullest }, now), {
			subtitle: '$3.75 today',
			spend: '$3.75 today',
			limit: { label: fullest.label, percent: 42, tone: 'normal', resets: 'Resets in 2h 10m' },
		});
		assert.deepStrictEqual(homeUsageCard({ limit: { label: 'Codex', usedPercent: 75 } }, now).limit, { label: 'Codex', percent: 75, tone: 'warning' });
		assert.strictEqual(homeUsageCard({ limit: { label: 'Codex', usedPercent: 90 } }, now).limit?.tone, 'danger');

		assert.strictEqual(usageSpendLabel(0), '$0.00 today');
		assert.strictEqual(usageSpendLabel(0.004), '<$0.01 today');
		assert.strictEqual(usageSpendLabel(123.6), '$124 today');
		assert.strictEqual(usageResetLabel(undefined, now), undefined);
		assert.strictEqual(usageResetLabel(now + 20_000, now), 'Resets in 1m');
		assert.strictEqual(usageResetLabel(now + 45 * 60_000, now), 'Resets in 45m');
		assert.strictEqual(usageResetLabel(now + 3 * hour, now), 'Resets in 3h');
		assert.strictEqual(usageResetLabel(now + 50 * hour, now), 'Resets in 2d');
	});

	test('the card for a lost connection names the computer and what its button does', () => {
		assert.deepStrictEqual(reconnectNotice('reconnecting', 'Work Mac'), { title: 'Reconnecting to Work Mac', body: 'Chats update again once it is back.', action: 'Retry' });
		assert.strictEqual(reconnectNotice('reconnecting', '  ').title, 'Reconnecting to your computer');
		assert.deepStrictEqual(reconnectNotice('failed', undefined), { title: 'Disconnected from your computer', body: 'Reload to connect again.', action: 'Reload' });
	});

	test('an Inbox row says what the chat waits on, with an icon and a word', () => {
		assert.deepStrictEqual(inboxStatus({ kind: 'limited', label: 'Resumes in 2h' }, undefined), { icon: 'limit', label: 'Usage', tone: 'warning' });
		assert.deepStrictEqual(inboxStatus({ kind: 'input', label: 'Input' }, 'question'), { icon: 'question', label: 'Has a question', tone: 'warning' });
		assert.deepStrictEqual(inboxStatus({ kind: 'input', label: 'Input' }, 'approval'), { icon: 'approval', label: 'Needs approval', tone: 'warning' });
		// A subagent asks and the chat itself waits on nothing: the badge's own words stay.
		assert.deepStrictEqual(inboxStatus({ kind: 'input', label: 'Needs you' }, undefined), { icon: 'question', label: 'Needs you', tone: 'warning' });
		assert.deepStrictEqual(inboxStatus({ kind: 'working', label: 'Working 2m' }, undefined), { icon: 'working', label: 'Working', tone: 'info' });
		assert.deepStrictEqual(inboxStatus({ kind: 'failed', label: 'Failed' }, undefined), { icon: 'failed', label: 'Failed', tone: 'danger' });
		assert.deepStrictEqual(inboxStatus({ kind: 'interrupted', label: 'Interrupted' }, undefined), { icon: 'stopped', label: 'Interrupted', tone: 'warning' });
		assert.deepStrictEqual(inboxStatus({ kind: 'done', label: 'Done 5m' }, undefined), { icon: 'done', label: 'Done', tone: 'success' });
		assert.deepStrictEqual(inboxStatus({ kind: 'woke', label: 'Woke' }, undefined), { icon: 'done', label: 'Done', tone: 'success' });
		assert.deepStrictEqual(inboxStatus({ kind: 'draft', label: 'Draft' }, undefined), { icon: 'other', label: 'Draft', tone: 'neutral' });
		assert.strictEqual(inboxStatus(undefined, 'question'), undefined);

		// A chat parked at a limit with nothing else to say says when it resumes: its status reads only "Usage".
		const preview = { text: 'Rate limit reached', error: true };
		assert.deepStrictEqual(inboxPreview({ preview, badge: { kind: 'limited', label: 'Resumes in 2h' } }), preview);
		assert.deepStrictEqual(inboxPreview({ preview: undefined, badge: { kind: 'limited', label: 'Resumes in 2h' } }), { text: 'Resumes in 2h', error: false });
		assert.strictEqual(inboxPreview({ preview: undefined, badge: { kind: 'done', label: 'Done' } }), undefined);
		assert.strictEqual(inboxPreview({ preview: undefined, badge: undefined }), undefined);

		// A title wider than its row gets the second line; before the list has a width, one.
		assert.strictEqual(inboxTitleLines(200, 300), 1);
		assert.strictEqual(inboxTitleLines(300, 300), 1);
		assert.strictEqual(inboxTitleLines(301, 300), 2);
		assert.strictEqual(inboxTitleLines(500, 0), 1);
	});

	test('a row of Home\'s Recent and of the Inbox: its quiet lines, its model\'s dot and its height', () => {
		const tags = [{ icon: 'draft' as const, text: 'Draft' }, { icon: 'queue' as const, text: '2 queued' }, { icon: 'model' as const, text: 'Fable 5.2' }];
		// allow-any-unicode-next-line
		assert.strictEqual(chatPlaceLine({ project: 'shopfront', branch: 'fix/ci' }), 'shopfront · fix/ci');
		assert.strictEqual(chatPlaceLine({ project: 'shopfront', branch: undefined }), 'shopfront');
		assert.strictEqual(chatPlaceLine({ project: undefined, branch: undefined }), '');
		assert.strictEqual(chatModelName({ tags }), 'Fable 5.2');
		assert.strictEqual(chatModelName({ tags: [tags[0]] }), undefined);
		// allow-any-unicode-next-line
		assert.strictEqual(chatCarriesLine({ tags }), 'Draft · 2 queued');
		assert.strictEqual(chatCarriesLine({ tags: [tags[2]] }), '');

		// A family people know keeps its colour; any other model gets a hue of its own, always the same.
		assert.strictEqual(modelHue('Claude Fable 5.2'), modelHue('claude-opus-5'));
		assert.strictEqual(modelHue('GPT-6 Sol'), modelHue('o3'));
		assert.notStrictEqual(modelHue('Claude Fable 5.2'), modelHue('GPT-6 Sol'));
		assert.notStrictEqual(modelHue('Gemini 4 Pro'), modelHue('Grok 5'));
		const hue = modelHue('Llama 4');
		assert.strictEqual(hue, modelHue('Llama 4'));
		assert.ok(Number.isInteger(hue) && hue >= 0 && hue < 360);

		// 72px with the place and the title alone; a line more for the latest words, the model, and a title's second line.
		assert.strictEqual(VOLT_MOBILE_DETAIL_ROW_HEIGHT, 72);
		assert.strictEqual(detailRowHeight({ tags: [] }, false), 72);
		assert.strictEqual(detailRowHeight({ tags: [] }, true), 72 + VOLT_MOBILE_DETAIL_ROW_LINE);
		assert.strictEqual(detailRowHeight({ tags }, true), 72 + 2 * VOLT_MOBILE_DETAIL_ROW_LINE);
		assert.strictEqual(detailRowHeight({ tags }, true, 2), 72 + 3 * VOLT_MOBILE_DETAIL_ROW_LINE);

		const view = (extra: Partial<IVoltMobileChatView>): IVoltMobileChatView => ({ title: 't', age: '1m', unread: false, pinned: false, dim: false, tags: [], ...extra });
		const session = chat('c');
		const preview = { text: 'x', error: false };
		assert.strictEqual(mobileHomeRowHeight({ type: 'recent', id: 'r', session, view: view({ preview, tags }) }), 72 + 2 * VOLT_MOBILE_DETAIL_ROW_LINE);
		// Home's titles stay on one line, whatever the Inbox measured.
		assert.strictEqual(mobileHomeRowHeight({ type: 'recent', id: 'r', session, view: view({ titleLines: 2 }) }), 72);
		assert.strictEqual(mobileHomeRowHeight({ type: 'inbox', id: 'i', session, view: view({ titleLines: 2 }), status: undefined }), 72 + VOLT_MOBILE_DETAIL_ROW_LINE);
		// The line a parked chat gets for when it resumes counts as its latest words.
		assert.strictEqual(mobileHomeRowHeight({ type: 'inbox', id: 'i', session, view: view({ badge: { kind: 'limited', label: 'Resumes in 2h' } }), status: undefined }), 72 + VOLT_MOBILE_DETAIL_ROW_LINE);

		assert.strictEqual(mobileHomeRowHeight({ type: 'notice', id: 'n', notice: reconnectNotice('reconnecting', undefined) }), VOLT_MOBILE_HOME_NOTICE_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'stats', id: 's', stats: [] }), VOLT_MOBILE_HOME_STATS_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'nav', id: 'n', group: { tab: 'all', label: 'All chats', count: 1 }, first: true, last: false }), VOLT_MOBILE_HOME_NAV_HEIGHT);
		// A one-line segment of a phone's lists (56px) and the 2px under it.
		assert.strictEqual(VOLT_MOBILE_HOME_NAV_HEIGHT, 58);
		assert.strictEqual(mobileHomeRowHeight({ type: 'usage', id: 'u', card: { subtitle: 's' } }), VOLT_MOBILE_HOME_USAGE_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'usage', id: 'u', card: { subtitle: 's', limit: { label: 'l', percent: 1, tone: 'normal' } } }), VOLT_MOBILE_HOME_USAGE_TALL);
		// Usage is a segment of the grouped card: its line is as tall as the rows above it; the limit's bar and captions add 44px.
		assert.strictEqual(VOLT_MOBILE_HOME_USAGE_HEIGHT, VOLT_MOBILE_HOME_NAV_HEIGHT);
		assert.strictEqual(VOLT_MOBILE_HOME_USAGE_TALL, VOLT_MOBILE_HOME_NAV_HEIGHT + 44);
		assert.strictEqual(mobileHomeRowHeight({ type: 'heading', id: 'h', label: 'Recent', action: 'See all' }), VOLT_MOBILE_HOME_HEADING_HEIGHT);
		assert.strictEqual(mobileHomeRowHeight({ type: 'blank', id: 'b' }), VOLT_MOBILE_HOME_BLANK_HEIGHT);
	});

	test('the Inbox search keeps rows holding every typed word, in any order, case aside', () => {
		const view = { title: 'Fix the login redirect', project: 'shopfront', branch: 'feat/auth', preview: { text: 'Tests pass now', error: false } };
		assert.strictEqual(inboxRowMatches(view, ''), true);
		assert.strictEqual(inboxRowMatches(view, '   '), true);
		assert.strictEqual(inboxRowMatches(view, 'LOGIN'), true);
		assert.strictEqual(inboxRowMatches(view, 'redirect shop'), true);
		assert.strictEqual(inboxRowMatches(view, 'auth tests'), true);
		assert.strictEqual(inboxRowMatches(view, 'login billing'), false);
		assert.strictEqual(inboxRowMatches({ title: 'Untitled' }, 'shopfront'), false);
	});
});
