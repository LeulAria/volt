/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IVoltTabAttached, TAB_SCOPE_ATTACH, TAB_SCOPE_GRACE_MS, TAB_SCOPE_OPEN, TAB_SCOPE_OPEN_MS, VoltTabScopes } from '../../common/voltTabScopes.js';
import { IVoltWindowRevealedSession, IVoltWindowScopes } from '../../common/voltWindowScope.js';

suite('Volt tab scopes (Open in New Window in a browser)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A clock and timers the test moves by hand. */
	function setup() {
		let now = 1000;
		const timers: { at: number; run: () => void }[] = [];
		const tabs = store.add(new VoltTabScopes<object>(new NullLogService(), () => now, (run, ms) => {
			timers.push({ at: now + ms, run });
			return 0 as unknown as ReturnType<typeof setTimeout>;
		}));
		const advance = (ms: number) => {
			now += ms;
			for (const timer of timers.splice(0).filter(timer => timer.at <= now || (timers.push(timer), false))) {
				timer.run();
			}
		};
		return { tabs, advance };
	}

	test('a tab opened for a chat owns it and its side chats; the main tab leaves them out', async () => {
		const { tabs } = setup();
		const main = {}, opened = {};
		assert.deepStrictEqual(tabs.attach(main, undefined), { windowId: 1, scopes: {} });

		const scope = tabs.open({ openSession: 'chat', sessions: ['chat', 'side'], projects: ['p'], layoutMode: 'agent' });
		assert.deepStrictEqual(tabs.host.scopes[scope], { sessions: ['chat', 'side'], projects: ['p'], createdProjects: [], layoutMode: 'agent' });

		const attached = tabs.attach(opened, scope);
		assert.strictEqual(attached.windowId, 2);
		assert.strictEqual(await tabs.host.takeWindowStart(scope), 'chat', 'the tab opens on the chat');
		assert.strictEqual(await tabs.host.takeWindowStart(scope), undefined, 'once: a reload does not open it again');
		assert.strictEqual(tabs.host.scopes[scope].main, undefined, 'a tab on the plain address is the main window, never a scoped one');
	});

	test('a scope survives its tab reloading, and ends when the tab stays away', () => {
		const { tabs, advance } = setup();
		const first = {}, reloaded = {};
		const scope = tabs.open({ sessions: ['chat'] });
		tabs.attach(first, scope);

		tabs.detach(first);
		advance(TAB_SCOPE_GRACE_MS / 2);
		assert.ok(tabs.host.scopes[scope], 'kept while the tab reloads');
		tabs.attach(reloaded, scope);
		advance(TAB_SCOPE_GRACE_MS * 2);
		assert.deepStrictEqual(tabs.host.scopes[scope]?.sessions, ['chat'], 'the reloaded tab holds it');

		tabs.detach(reloaded);
		advance(TAB_SCOPE_GRACE_MS + 10);
		assert.deepStrictEqual(tabs.host.scopes, {}, 'the tab closed: its chats are the main tab\'s again');
	});

	test('a scope whose tab never opens (a blocked pop-up) ends', () => {
		const { tabs, advance } = setup();
		const scope = tabs.open({ sessions: ['chat'] });
		advance(TAB_SCOPE_OPEN_MS - 10);
		assert.ok(tabs.host.scopes[scope]);
		advance(20);
		assert.deepStrictEqual(tabs.host.scopes, {});
	});

	test('after a server restart a tab gets back what it held, less what another tab took', () => {
		const { tabs } = setup();
		const other = tabs.open({ sessions: ['taken'] });
		tabs.attach({}, other);
		const { scopes } = tabs.attach({}, 'restored-scope', { sessions: ['mine', 'taken'], projects: ['p'] });
		assert.deepStrictEqual(scopes['restored-scope'], { sessions: ['mine'], projects: ['p'], createdProjects: [] });
		assert.deepStrictEqual(scopes[other].sessions, ['taken']);
	});

	test('opening a chat another tab owns shows it there', async () => {
		const { tabs } = setup();
		const main = {}, opened = {};
		tabs.attach(main, undefined);
		const scope = tabs.open({ sessions: ['chat'] });
		const { windowId } = tabs.attach(opened, scope);
		const revealed: IVoltWindowRevealedSession[] = [];
		store.add(tabs.host.onDidRevealSession(e => revealed.push(e)));

		assert.strictEqual(await tabs.host.revealSession('chat', undefined), true, 'the main tab does not open it too');
		assert.deepStrictEqual(revealed, [{ windowId, session: 'chat' }]);
		assert.strictEqual(await tabs.host.revealSession('chat', scope), false, 'its own tab opens it');
		assert.strictEqual(await tabs.host.revealSession('other', scope), true, 'a main tab\'s chat goes to the main tab');
		assert.strictEqual(revealed[1].windowId, 1);
	});

	test('the channel serves attach and open beside the scopes service, and takes only what a claim holds', async () => {
		const { tabs } = setup();
		const channel = tabs.channel();
		const tab = {};
		const scope = await channel.call<string>(tab, TAB_SCOPE_OPEN, [{ openSession: 'chat', sessions: ['chat', 7, ''], main: true, layoutMode: 'other' }]);
		assert.deepStrictEqual(tabs.host.scopes[scope], { sessions: ['chat'], projects: [], createdProjects: [] });
		const attached = await channel.call<IVoltTabAttached>(tab, TAB_SCOPE_ATTACH, [scope]);
		assert.deepStrictEqual(Object.keys(attached.scopes), [scope]);

		const changes: IVoltWindowScopes[] = [];
		store.add(channel.listen<IVoltWindowScopes>(tab, 'onDidChangeScopes')(scopes => changes.push(scopes)));
		await channel.call(tab, 'claim', [scope, { sessions: ['started-here'] }]);
		await new Promise(resolve => setTimeout(resolve, 0)); // the channel hands a new listener its first events after a tick
		assert.deepStrictEqual(changes.at(-1)?.[scope].sessions, ['chat', 'started-here']);
		assert.deepStrictEqual(await channel.call(tab, 'getScopes'), tabs.host.scopes);
	});
});
