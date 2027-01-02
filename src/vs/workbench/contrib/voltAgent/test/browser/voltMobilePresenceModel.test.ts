/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { AgentHomeWorkState } from '../../browser/home/agentHomeModel.js';
import { IVoltMobileHomeContext, mobileAvatar } from '../../browser/web/mobile/voltMobileHomeModel.js';
import { mobileNavBackTarget, mobileNavBadgeText, mobileNavMetrics, mobileNavState } from '../../browser/web/mobile/voltMobileNavigationModel.js';
import {
	activeChatLine, activeChats, agentNameOf, bannerGesture, bannerKindFor, bannerSnapshot, IVoltMobileActiveChat, IVoltMobileBanner, railChats, railPeekAfter, railTap, statusPill,
	VOLT_MOBILE_BANNER_WAITING, VoltMobileBannerKind, VoltMobileBannerQueue,
} from '../../browser/web/mobile/voltMobilePresenceModel.js';
import { buildInbox } from '../../common/agentInbox.js';

function chat(id: string, extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id, title: id, createdAt: 1, updatedAt: 10, workspaceId: 'w', workspaceLabel: 'shopfront', workspaceFolder: '/code/shopfront', turnCount: 2, preview: `${id} preview`, status: 'done', ...extra };
}

function contextOf(sessions: readonly IAgentSessionMeta[], live: Readonly<Record<string, AgentHomeWorkState>> = {}): IVoltMobileHomeContext {
	const liveMap = new Map(Object.entries(live));
	return {
		inbox: buildInbox(sessions, () => false, { parentOf: session => session.parentId, isBusy: session => liveMap.has(session.id) }),
		live: liveMap,
		isUnread: session => !!session.unread,
	};
}

const factsOf = (session: IAgentSessionMeta) => ({ title: session.title, project: session.workspaceLabel, model: session.model });

function active(id: string, tone: IVoltMobileActiveChat['tone'], extra: Partial<IVoltMobileActiveChat> = {}): IVoltMobileActiveChat {
	return { id, title: id, project: 'shopfront', agent: 'Claude', tone, stamp: 1, avatar: mobileAvatar('shopfront'), ...extra };
}

function banner(chatId: string, kind: VoltMobileBannerKind = 'done', line = 'line'): IVoltMobileBanner {
	return { chatId, kind, title: chatId, line, avatar: mobileAvatar(chatId) };
}

suite('Volt mobile presence: the bar, the status pill, banners and the rail', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the bottom bar: one item is lit, a tap lights its tab at once, an action never lights', () => {
		const entries = [
			{ id: 'home', label: 'Home' },
			{ id: 'inbox', label: 'Inbox', badge: 3 },
			{ id: 'new', label: 'New Chat', primary: true },
			{ id: 'settings', label: 'Settings', badge: 0 },
		];
		const lit = (states: ReturnType<typeof mobileNavState>) => states.filter(state => state.active).map(state => state.id);

		const atHome = mobileNavState(entries, 'home');
		assert.deepStrictEqual(lit(atHome), ['home']);
		assert.deepStrictEqual(atHome.map(state => state.badge), [undefined, '3', undefined, undefined]);
		assert.strictEqual(atHome[0].ariaLabel, 'Home');
		assert.strictEqual(atHome[1].ariaLabel, 'Inbox, 3 waiting on you');

		// The tapped tab, before the workbench says its place is on screen.
		assert.deepStrictEqual(lit(mobileNavState(entries, 'home', 'settings')), ['settings']);
		// An action lights nothing, tapped or not; nor does a place the bar does not list.
		assert.deepStrictEqual(lit(mobileNavState(entries, 'new')), []);
		assert.deepStrictEqual(lit(mobileNavState(entries, 'home', 'new')), []);
		assert.deepStrictEqual(lit(mobileNavState(entries, 'gone')), []);
		// A chat is no tab: while one has the screen nothing is lit.
		assert.deepStrictEqual(lit(mobileNavState(entries, undefined)), []);
	});

	test('the bottom bar: badges and the room the bar takes', () => {
		assert.strictEqual(mobileNavBadgeText(0), undefined);
		assert.strictEqual(mobileNavBadgeText(undefined), undefined);
		assert.strictEqual(mobileNavBadgeText(-2), undefined);
		assert.strictEqual(mobileNavBadgeText(7), '7');
		assert.strictEqual(mobileNavBadgeText(99), '99');
		assert.strictEqual(mobileNavBadgeText(140), '99+');

		// No safe area: the row of tabs alone.
		assert.deepStrictEqual(mobileNavMetrics(false, 0), { bar: 56, safe: 0, total: 56 });
		// A home indicator: the bar fills the safe area under its tabs.
		assert.deepStrictEqual(mobileNavMetrics(false, 34), { bar: 56, safe: 34, total: 90 });
		// Part of a pixel (a zoomed page) becomes a whole one, and an inset is never negative.
		assert.deepStrictEqual(mobileNavMetrics(false, 33.6), { bar: 56, safe: 34, total: 90 });
		assert.deepStrictEqual(mobileNavMetrics(false, -3), { bar: 56, safe: 0, total: 56 });
		// On its side the row is lower, and still as tall as a finger needs.
		const sideways = mobileNavMetrics(true, 21);
		assert.deepStrictEqual(sideways, { bar: 48, safe: 21, total: 69 });
		assert.ok(sideways.bar >= 44);
	});

	test('a chat\'s Back: the tab the chat was opened from, Home when there is none', () => {
		const entries = [
			{ id: 'home', label: 'Home' },
			{ id: 'inbox', label: 'Inbox' },
			{ id: 'new', label: 'New Chat', primary: true },
			{ id: 'pullRequests', label: 'Pull Requests' },
		];
		assert.strictEqual(mobileNavBackTarget('inbox', entries), 'inbox');
		assert.strictEqual(mobileNavBackTarget('pullRequests', entries), 'pullRequests');
		// No tab was on screen before the chat (a reload that lands in one).
		assert.strictEqual(mobileNavBackTarget(undefined, entries), 'home');
		// A tab the bar no longer lists, and an action, are nowhere to go back to.
		assert.strictEqual(mobileNavBackTarget('automations', entries), 'home');
		assert.strictEqual(mobileNavBackTarget('new', entries), 'home');
		// A bar without Home: its first place. An empty bar: nowhere.
		assert.strictEqual(mobileNavBackTarget(undefined, entries.slice(1)), 'inbox');
		assert.strictEqual(mobileNavBackTarget('inbox', []), undefined);
	});

	test('who works: the agent\'s name from the model a chat runs on', () => {
		assert.strictEqual(agentNameOf('Claude Opus 5.5'), 'Claude');
		assert.strictEqual(agentNameOf('claude-fable-5-2'), 'Claude');
		assert.strictEqual(agentNameOf('Sonnet 5.5'), 'Claude');
		assert.strictEqual(agentNameOf('GPT-5 Codex'), 'Codex');
		assert.strictEqual(agentNameOf('o3'), 'Codex');
		assert.strictEqual(agentNameOf('Gemini 3 Pro'), 'Gemini');
		assert.strictEqual(agentNameOf('Local Llama'), 'Local Llama');
		assert.strictEqual(agentNameOf(''), undefined);
		assert.strictEqual(agentNameOf(undefined), undefined);
	});

	test('active chats: what waits on you first, then what works; failed, snoozed and archived chats are left out', () => {
		const sessions = [
			chat('running', { status: 'running', updatedAt: 50, model: 'Claude Opus 5.5' }),
			chat('runningLater', { status: 'running', updatedAt: 90 }),
			chat('starting', { status: 'idle', updatedAt: 20 }),
			chat('asks', { status: 'running', attention: 'approval', updatedAt: 70 }),
			chat('asksEarlier', { attention: 'question', updatedAt: 30 }),
			chat('failed', { status: 'error', updatedAt: 95 }),
			chat('done', { updatedAt: 99 }),
			chat('snoozed', { status: 'running', snoozed: true }),
			chat('archived', { status: 'running', archived: true }),
		];
		const chats = activeChats(sessions, contextOf(sessions, { starting: 'working' }), factsOf);
		assert.deepStrictEqual(chats.map(entry => `${entry.id}:${entry.tone}`), ['asksEarlier:input', 'asks:input', 'runningLater:working', 'running:working', 'starting:working']);
		const running = chats.find(entry => entry.id === 'running')!;
		assert.strictEqual(running.agent, 'Claude');
		assert.strictEqual(running.project, 'shopfront');
		assert.deepStrictEqual(running.avatar, mobileAvatar('shopfront'));
		// allow-any-unicode-next-line
		assert.strictEqual(activeChatLine(running), 'shopfront · Working');
		assert.strictEqual(activeChatLine({ tone: 'input', project: undefined }), 'Needs you');
	});

	test('the status pill: one chat by who works and where, several as a count, never the chat on screen', () => {
		assert.deepStrictEqual(statusPill([], undefined), { kind: 'hidden' });
		// A chat that waits on you is the Inbox's and the banner's, not the pill's.
		assert.deepStrictEqual(statusPill([active('asks', 'input')], undefined), { kind: 'hidden' });

		const one = statusPill([active('asks', 'input'), active('a', 'working')], undefined);
		assert.strictEqual(one.kind, 'one');
		assert.strictEqual(one.kind === 'one' && one.chat.id, 'a');
		// allow-any-unicode-next-line
		assert.strictEqual(one.kind === 'one' && one.text, 'Claude is working · shopfront');

		const plain = statusPill([active('a', 'working', { agent: undefined, project: undefined })], undefined);
		assert.strictEqual(plain.kind === 'one' && plain.text, 'An agent is working');

		const many = statusPill([active('a', 'working'), active('b', 'working'), active('c', 'working')], undefined);
		assert.strictEqual(many.kind, 'many');
		assert.strictEqual(many.kind === 'many' && many.text, '3 agents working');
		assert.deepStrictEqual(many.kind === 'many' && many.chats.map(entry => entry.id), ['a', 'b', 'c']);

		// The chat on screen says it works in its own transcript.
		assert.deepStrictEqual(statusPill([active('a', 'working')], 'a'), { kind: 'hidden' });
		const rest = statusPill([active('a', 'working'), active('b', 'working')], 'a');
		assert.strictEqual(rest.kind === 'one' && rest.chat.id, 'b');
	});

	test('banners: only a change while the phone looks on is worth one', () => {
		const idle = { status: 'done' as const, busy: false };
		const busy = { status: 'running' as const, busy: true };
		// First sight of a chat: the page has just loaded.
		assert.strictEqual(bannerKindFor(undefined, { status: 'running', attention: 'question', busy: true }), undefined);
		// It asks something it did not ask before.
		assert.strictEqual(bannerKindFor(busy, { status: 'running', attention: 'approval', busy: true }), 'needs');
		assert.strictEqual(bannerKindFor({ ...busy, attention: 'approval' }, { status: 'running', attention: 'question', busy: true }), 'needs');
		assert.strictEqual(bannerKindFor({ ...busy, attention: 'approval' }, { status: 'running', attention: 'approval', busy: true }), undefined);
		// It was at work and is done, or broke.
		assert.strictEqual(bannerKindFor(busy, idle), 'done');
		assert.strictEqual(bannerKindFor(busy, { status: 'error', busy: false }), 'failed');
		// Stopped by hand, or still going: nothing to say.
		assert.strictEqual(bannerKindFor(busy, { status: 'cancelled', busy: false }), undefined);
		assert.strictEqual(bannerKindFor(busy, busy), undefined);
		assert.strictEqual(bannerKindFor(idle, idle), undefined);

		// The orchestrator sees a turn before history does: that chat counts as at work.
		const sessions = [chat('a', { status: 'idle' })];
		assert.deepStrictEqual(bannerSnapshot(sessions[0], contextOf(sessions, { a: 'working' })), { status: 'idle', attention: undefined, busy: true });
		assert.deepStrictEqual(bannerSnapshot(sessions[0], contextOf(sessions)), { status: 'idle', attention: undefined, busy: false });
	});

	test('the banner queue: one at a time, one per chat, what needs you ahead of what finished', () => {
		const queue = new VoltMobileBannerQueue();
		// Read through a function: an assertion on the property itself would pin its type for the rest of the test.
		const shown = () => queue.current?.chatId;
		assert.strictEqual(shown(), undefined);
		assert.strictEqual(queue.push(banner('a')), true, 'the first banner shows at once');
		assert.strictEqual(queue.push(banner('b')), false, 'the next one waits');
		assert.strictEqual(queue.push(banner('c', 'needs')), false);
		assert.strictEqual(queue.push(banner('d', 'failed')), false);
		assert.strictEqual(shown(), 'a', 'the banner being read is never cut off');
		assert.strictEqual(queue.size, 4);

		// The same chat again: its banner is replaced where it stands, not added.
		assert.strictEqual(queue.push(banner('a')), false, 'the same words: nothing to draw');
		assert.strictEqual(queue.push(banner('a', 'needs', 'Delete the branch?')), true, 'new words on the one on screen');
		assert.strictEqual(queue.push(banner('b', 'done', 'newer')), false);
		assert.strictEqual(queue.size, 4);

		// What needs you first, in the order it came; then what finished.
		const order: string[] = [];
		for (let next = queue.next(); next; next = queue.next()) {
			order.push(`${next.chatId}:${next.line}`);
		}
		assert.deepStrictEqual(order, ['c:line', 'd:line', 'b:newer']);
		assert.strictEqual(shown(), undefined);
		assert.strictEqual(queue.size, 0);
	});

	test('the banner queue: a chat that came on screen drops its banners; a long line sheds finished ones first', () => {
		const queue = new VoltMobileBannerQueue();
		queue.push(banner('a'));
		queue.push(banner('b'));
		queue.push(banner('c', 'needs'));
		assert.strictEqual(queue.forget('b'), false, 'a waiting banner goes quietly');
		assert.strictEqual(queue.forget('nobody'), false);
		assert.strictEqual(queue.forget('a'), true, 'the one on screen was its');
		assert.strictEqual(queue.current?.chatId, undefined);
		assert.strictEqual(queue.next()?.chatId, 'c');
		assert.strictEqual(queue.next(), undefined);

		queue.push(banner('shown'));
		for (let i = 0; i < VOLT_MOBILE_BANNER_WAITING; i++) {
			queue.push(banner(`done${i}`));
		}
		queue.push(banner('needs', 'needs'));
		assert.strictEqual(queue.size, VOLT_MOBILE_BANNER_WAITING + 1);
		const waiting: string[] = [];
		for (let next = queue.next(); next; next = queue.next()) {
			waiting.push(next.chatId);
		}
		assert.deepStrictEqual(waiting, ['needs', 'done1', 'done2', 'done3'], 'the oldest finished banner gave way, not the one that needs you');

		queue.push(banner('x'));
		queue.clear();
		assert.strictEqual(queue.size, 0);
	});

	test('the banner\'s swipe: up puts it away, down opens the reply, a still finger is a tap', () => {
		assert.strictEqual(bannerGesture(0, 0), 'tap');
		assert.strictEqual(bannerGesture(4, 0.1), 'tap');
		assert.strictEqual(bannerGesture(-30, 0), 'dismiss');
		assert.strictEqual(bannerGesture(-8, -0.6), 'dismiss', 'a quick flick up');
		assert.strictEqual(bannerGesture(40, 0), 'expand');
		assert.strictEqual(bannerGesture(10, 0.7), 'expand', 'a quick flick down');
		assert.strictEqual(bannerGesture(14, 0.1), 'none', 'a small drag that went nowhere');
		assert.strictEqual(bannerGesture(-12, 0), 'none');
	});

	test('the rail: the other active chats of an open chat, a few avatars and a count', () => {
		const chats = [active('asks', 'input'), active('a', 'working'), active('b', 'working')];
		// No chat on screen: the pill has the screen, not the rail.
		assert.deepStrictEqual(railChats(chats, undefined), { chats: [], more: 0 });
		// The open chat is not in its own rail.
		assert.deepStrictEqual(railChats(chats, 'a').chats.map(entry => entry.id), ['asks', 'b']);
		// Alone with the open chat there is nobody to switch to: the rail is empty, and hidden.
		assert.deepStrictEqual(railChats([active('a', 'working')], 'a'), { chats: [], more: 0 });
		// An idle chat on screen still gets the others.
		assert.deepStrictEqual(railChats(chats, 'idle').chats.map(entry => entry.id), ['asks', 'a', 'b']);

		const many = Array.from({ length: 8 }, (_, i) => active(`c${i}`, 'working'));
		const rail = railChats(many, 'c0', 3);
		assert.deepStrictEqual(rail.chats.map(entry => entry.id), ['c1', 'c2', 'c3']);
		assert.strictEqual(rail.more, 4);
	});

	test('the rail: the first tap shows who it is, the second on the same one goes there', () => {
		assert.deepStrictEqual(railTap(undefined, 'a'), { peek: 'a' });
		assert.deepStrictEqual(railTap('a', 'a'), { open: 'a' });
		assert.deepStrictEqual(railTap('a', 'b'), { peek: 'b' }, 'another avatar: its name first');

		const rail = railChats([active('a', 'working'), active('b', 'working')], 'open');
		assert.strictEqual(railPeekAfter('a', rail), 'a');
		assert.strictEqual(railPeekAfter('gone', rail), undefined, 'a chat that left the rail takes its name with it');
		assert.strictEqual(railPeekAfter(undefined, rail), undefined);
	});
});
