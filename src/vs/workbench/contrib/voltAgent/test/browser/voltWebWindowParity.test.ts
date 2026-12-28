/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltCaptureSource } from '../../../../../platform/voltCapture/common/voltCapture.js';
import { IVoltTabAttached, TAB_SCOPE_ATTACH, TAB_SCOPE_OPEN } from '../../../../../platform/voltWindowScope/common/voltTabScopes.js';
import { IVoltWindowRevealedSession, IVoltWindowScopes } from '../../../../../platform/voltWindowScope/common/voltWindowScope.js';
import { forgetWebWindowSnapshot, IWebSnapshotWindow, readWebWindowSnapshot, saveWebWindowSnapshot, WEB_SNAPSHOT_MAX_CHARS, webSnapshotSlot } from '../../../../../platform/voltWindowSnapshot/browser/webWindowSnapshot.js';
import { VoltWindowScopeService } from '../../../../services/voltWindowScope/common/voltWindowScopeService.js';
import { IFinishedRecording, invokeWindowCaptureTool, IVoltWindowCaptureService, recordingFile } from '../../browser/capture/windowCapture.js';
import { badgeTitle } from '../../browser/web/voltWebBadge.js';
import { displayMediaOptions, needsUserGesture, resolveWebCaptureSource, WEB_PICK_SOURCE_ID, WEB_TAB_SOURCE_ID, webCaptureSources } from '../../browser/web/voltWebCapture.js';
import { ServerRestartDetector } from '../../browser/web/voltWebWindowParts.js';
import { IWebScopeWindow, readStoredScope, readWebScope, WebVoltWindowScopesService, webScopeUrl } from '../../browser/web/voltWebWindows.js';

class MemoryStorage {
	readonly items = new Map<string, string>();
	getItem(key: string): string | null { return this.items.get(key) ?? null; }
	setItem(key: string, value: string): void { this.items.set(key, value); }
	removeItem(key: string): void { this.items.delete(key); }
}

function tab(href: string, name = ''): IWebScopeWindow & IWebSnapshotWindow & { readonly sessionStorage: MemoryStorage; readonly localStorage: MemoryStorage } {
	const url = new URL(href);
	return { location: { href, pathname: url.pathname, search: url.search }, name, sessionStorage: new MemoryStorage(), localStorage: new MemoryStorage() };
}

suite('Volt in a browser: what a desktop window gets from Electron', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('window capture', () => {

		test('a tab offers itself and the browser\'s picker, resolved as the desktop resolves windows', () => {
			const sources = webCaptureSources('Fix the login bug - Volt');
			assert.deepStrictEqual(sources.map(source => [source.id, source.own]), [[WEB_TAB_SOURCE_ID, true], [WEB_PICK_SOURCE_ID, false]]);
			assert.strictEqual(resolveWebCaptureSource(sources, undefined).id, WEB_TAB_SOURCE_ID, 'nothing named: this tab');
			assert.strictEqual(resolveWebCaptureSource(sources, '  ').id, WEB_TAB_SOURCE_ID);
			assert.strictEqual(resolveWebCaptureSource(sources, 'login').id, WEB_TAB_SOURCE_ID, 'by text in the title');
			assert.strictEqual(resolveWebCaptureSource(sources, WEB_PICK_SOURCE_ID).id, WEB_PICK_SOURCE_ID);
			assert.throws(() => resolveWebCaptureSource(sources, 'Safari'), /browser tab/);
			assert.strictEqual(webCaptureSources('  ')[0].name, 'Volt');
		});

		test('the tab is offered first for itself, and left out of the picker for another window', () => {
			const [own, pick] = webCaptureSources('Volt');
			assert.deepStrictEqual([displayMediaOptions(own).preferCurrentTab, displayMediaOptions(own).selfBrowserSurface], [true, 'include']);
			assert.deepStrictEqual([displayMediaOptions(pick).preferCurrentTab, displayMediaOptions(pick).selfBrowserSurface], [undefined, 'exclude']);
			assert.strictEqual(displayMediaOptions(own).audio, false);
		});

		test('a refusal for want of a click is told from the user saying no', () => {
			assert.strictEqual(needsUserGesture({ name: 'InvalidStateError' }, true), true);
			assert.strictEqual(needsUserGesture({ name: 'InvalidAccessError' }, undefined), true);
			assert.strictEqual(needsUserGesture({ name: 'NotAllowedError' }, false), true, 'no click was active: ask with a button');
			assert.strictEqual(needsUserGesture({ name: 'NotAllowedError' }, true), false, 'the user said no');
			assert.strictEqual(needsUserGesture(new Error('boom'), false), false);
		});

		test('the window_* tools answer as on the desktop, over any capture service', async () => {
			const source: IVoltCaptureSource = webCaptureSources('Volt')[0];
			const done: IFinishedRecording = { id: 'abc12345', path: '/Users/me/Movies/Volt Recordings/clip.webm', label: 'Volt', durationMs: 2500, bytes: 3 * 1024 * 1024 };
			const calls: string[] = [];
			const windows: IVoltWindowCaptureService = {
				_serviceBrand: undefined,
				listSources: async () => webCaptureSources('Volt'),
				resolveSource: async query => resolveWebCaptureSource(webCaptureSources('Volt'), query),
				capture: async () => { throw new Error('not in this test'); },
				startRecording: async (recorded, options) => {
					calls.push(`start ${recorded.id} ${options.maxSeconds}s by ${options.by} for ${options.sessionId}`);
					return { id: done.id, label: recorded.name, startedAt: 0, by: options.by, sessionId: options.sessionId, ownWindow: recorded.own, stop: async () => { } };
				},
				stopRecording: async id => { calls.push(`stop ${id}`); return done; },
				whenFinished: async () => done,
				latestRecording: sessionId => sessionId === 'chat' ? done.id : undefined,
				sourcesNote: () => 'the browser asks first.',
				revealLabel: 'Open Recording',
				reveal: async () => { },
			};

			const list = await invokeWindowCaptureTool(windows, 'window_list', {}, undefined);
			assert.strictEqual(list.text, `### Windows and screens\n- Volt (id: tab) · Volt\n- ${webCaptureSources('Volt')[1].name} (id: pick) · screen\n- Note: the browser asks first.`);

			const started = await invokeWindowCaptureTool(windows, 'window_record_start', { max_seconds: 5 }, { sessionId: 'chat' });
			assert.ok(started.text?.includes(`recording_id: ${done.id}`) && started.text.includes('after 5s'), started.text);
			const stopped = await invokeWindowCaptureTool(windows, 'window_record_stop', {}, { sessionId: 'chat' });
			assert.ok(stopped.text?.includes(`Path: ${done.path}`) && stopped.text.includes('2.5s, 3.0 MB (WebM)'), stopped.text);
			assert.deepStrictEqual(calls, [`start ${source.id} 5s by agent for chat`, `stop ${done.id}`]);
			assert.deepStrictEqual(await invokeWindowCaptureTool(windows, 'window_record_stop', {}, { sessionId: 'other' }), { error: 'No recording to stop. Start one with window_record_start.' });
		});

		test('a recording is saved under the desktop\'s name, on the computer', () => {
			const folder = URI.from({ scheme: 'vscode-remote', authority: 'host:9944', path: '/Users/me/Movies/Volt Recordings' });
			const file = recordingFile(folder, new Date(2026, 0, 5, 9, 3, 7).getTime(), 'Fix: the login bug / Volt');
			assert.strictEqual(file.scheme, 'vscode-remote');
			assert.strictEqual(file.path, '/Users/me/Movies/Volt Recordings/2026-01-05 09.03.07 Fix-the-login-bug-Volt.webm');
		});
	});

	suite('badge', () => {
		test('the count leads the tab\'s title and leaves with it', () => {
			assert.strictEqual(badgeTitle('Chat - Volt', 2), '(2) Chat - Volt');
			assert.strictEqual(badgeTitle('(2) Chat - Volt', 3), '(3) Chat - Volt', 'no count on a count');
			assert.strictEqual(badgeTitle('(3) Chat - Volt', 0), 'Chat - Volt');
			assert.strictEqual(badgeTitle('Chat - Volt', 0), 'Chat - Volt');
			assert.strictEqual(badgeTitle('Chat', 250), '(99+) Chat');
			assert.strictEqual(badgeTitle('(99+) Chat', 1), '(1) Chat');
		});
	});

	suite('Open in New Window', () => {

		const SCOPE = '0b0c7c2e-58a4-4b5e-9d0b-0f6f3c1d2e3f';

		test('a tab knows its scope from its address, and keeps it when the address loses it', () => {
			const opened = tab(`http://127.0.0.1:9944/code/?folder=%2Fwork&voltScope=${SCOPE}`);
			assert.strictEqual(readWebScope(opened), SCOPE);
			assert.strictEqual(readWebScope({ ...opened, location: { href: 'http://127.0.0.1:9944/code/?folder=%2Fother' } }), SCOPE, 'the tab\'s name holds it');
			assert.strictEqual(readWebScope(tab('http://127.0.0.1:9944/code/')), undefined, 'a tab on the plain address is a main window');
			assert.strictEqual(readWebScope(tab('http://127.0.0.1:9944/code/?voltScope=<script>')), undefined);
		});

		test('the new tab is this page with the scope: same server, same folder', () => {
			assert.strictEqual(webScopeUrl('http://127.0.0.1:9944/code/?folder=%2Fwork#x', SCOPE), `http://127.0.0.1:9944/code/?folder=%2Fwork&voltScope=${SCOPE}`);
			assert.strictEqual(webScopeUrl(`http://h/code/?voltScope=old`, SCOPE), `http://h/code/?voltScope=${SCOPE}`);
		});

		/** A fake agent server channel: records calls, answers attach and open. */
		function serverChannel(scopes: IVoltWindowScopes, windowId: number) {
			const calls: { command: string; arg: unknown }[] = [];
			const onDidChangeScopes = store.add(new Emitter<IVoltWindowScopes>());
			const onDidRevealSession = store.add(new Emitter<IVoltWindowRevealedSession>());
			const never = store.add(new Emitter<never>());
			return {
				calls, onDidChangeScopes, onDidRevealSession,
				channel: {
					call: async <T>(command: string, arg?: unknown): Promise<T> => {
						calls.push({ command, arg });
						switch (command) {
							case TAB_SCOPE_ATTACH: return { windowId, scopes } satisfies IVoltTabAttached as T;
							case TAB_SCOPE_OPEN: return 'new-scope-id' as T;
							case 'revealSession': return true as T;
						}
						return undefined as T;
					},
					listen: <T>(event: string) => (event === 'onDidChangeScopes' ? onDidChangeScopes.event : event === 'onDidRevealSession' ? onDidRevealSession.event : never.event) as unknown as import('../../../../../base/common/event.js').Event<T>,
				},
			};
		}

		test('a scoped tab lists only its chats from the first frame, says which scope it is, and remembers what it holds', async () => {
			const win = tab(`http://h/code/?voltScope=${SCOPE}`);
			const server = serverChannel({ [SCOPE]: { sessions: ['chat', 'side'], projects: ['p'], createdProjects: [] } }, 7);
			const host = store.add(new WebVoltWindowScopesService(server.channel, win));
			const service = store.add(new VoltWindowScopeService(host.scope, host.initial, host, 0));

			assert.strictEqual(service.scope, SCOPE);
			assert.strictEqual(service.showsSession('chat'), false, 'nothing is listed until the server says what the scope holds');
			await host.getScopes();
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(server.calls[0], { command: TAB_SCOPE_ATTACH, arg: [SCOPE, { sessions: [], projects: [], createdProjects: [] }] });
			assert.strictEqual(service.showsSession('chat'), true);
			assert.strictEqual(service.showsSession('side'), true, 'its side chat came along');
			assert.strictEqual(service.showsSession('elsewhere'), false, 'the rest stays in the main tab');
			assert.deepStrictEqual(readStoredScope(win, SCOPE)?.sessions, ['chat', 'side']);

			// A chat started here is this tab's, and a reload (or a restarted server) gets it back.
			service.claimSession('started-here');
			server.onDidChangeScopes.fire({ [SCOPE]: { sessions: ['chat', 'side', 'started-here'], projects: ['p'], createdProjects: [] } });
			const reloaded = store.add(new WebVoltWindowScopesService(serverChannel({}, 8).channel, win));
			assert.deepStrictEqual(reloaded.initial[SCOPE].sessions, ['chat', 'side', 'started-here']);

			// Only this tab's reveals reach it.
			const revealed: string[] = [];
			store.add(service.onDidRevealSession(session => revealed.push(session)));
			server.onDidRevealSession.fire({ windowId: 99, session: 'not-mine' });
			server.onDidRevealSession.fire({ windowId: 7, session: 'chat' });
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(revealed, ['chat']);
		});

		test('a main tab leaves out what a scoped tab holds, and a chat it opens that another tab owns goes there', async () => {
			const server = serverChannel({ [SCOPE]: { sessions: ['moved'], projects: [], createdProjects: [] } }, 1);
			const host = store.add(new WebVoltWindowScopesService(server.channel, tab('http://h/code/')));
			const service = store.add(new VoltWindowScopeService(host.scope, host.initial, host, 0));
			assert.strictEqual(service.showsSession('moved'), true, 'before the server answered');
			await host.getScopes();
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.strictEqual(service.isMain, true);
			assert.strictEqual(service.showsSession('moved'), false);
			assert.strictEqual(service.heldElsewhere('moved'), true);
			assert.strictEqual(service.showsSession('mine'), true);
			assert.strictEqual(await service.revealElsewhere('moved'), true);
			assert.strictEqual(await host.openScope({ openSession: 'a', sessions: ['a'] }), 'new-scope-id');
			assert.deepStrictEqual(server.calls.at(-1), { command: TAB_SCOPE_OPEN, arg: [{ openSession: 'a', sessions: ['a'] }] });
		});
	});

	suite('window snapshot', () => {

		test('a scoped tab keeps its own for the tab\'s life; the others share one per address', () => {
			const win = tab('http://h/code/?voltSettings=devices&folder=%2Fwork');
			assert.strictEqual(webSnapshotSlot(win, 'abc').storage, win.sessionStorage);
			assert.strictEqual(webSnapshotSlot(win, 'abc').key, 'volt.windowSnapshot:scope:abc');
			const main = webSnapshotSlot(win, undefined);
			assert.strictEqual(main.storage, win.localStorage);
			assert.strictEqual(main.key, 'volt.windowSnapshot:main:/code/?folder=%2Fwork');
			assert.strictEqual(webSnapshotSlot(tab('http://h/code/?folder=%2Fother'), undefined).key === main.key, false, 'another folder, another picture');
		});

		test('saved, read back, forgotten; one too large is not kept', () => {
			const win = tab('http://h/code/');
			assert.strictEqual(saveWebWindowSnapshot(win, undefined, JSON.stringify({ version: 1, key: 'workspace:x' })), true);
			assert.deepStrictEqual(readWebWindowSnapshot(win, undefined), { version: 1, key: 'workspace:x' });
			assert.strictEqual(saveWebWindowSnapshot(win, undefined, 'x'.repeat(WEB_SNAPSHOT_MAX_CHARS + 1)), false);
			assert.strictEqual(readWebWindowSnapshot(win, undefined), undefined, 'the old picture went too');
			saveWebWindowSnapshot(win, undefined, '{}');
			forgetWebWindowSnapshot(win, undefined);
			assert.strictEqual(win.localStorage.items.size, 0);
			win.localStorage.setItem(webSnapshotSlot(win, undefined).key, 'not json');
			assert.strictEqual(readWebWindowSnapshot(win, undefined), undefined);
		});

		test('a full store drops the picture instead of keeping an old one', () => {
			const win = tab('http://h/code/');
			win.localStorage.setItem(webSnapshotSlot(win, undefined).key, '{"old":true}');
			win.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
			assert.strictEqual(saveWebWindowSnapshot(win, undefined, '{}'), false);
			assert.strictEqual(readWebWindowSnapshot(win, undefined), undefined);
		});
	});

	suite('dev reload', () => {
		test('the page reloads for a restarted server, not for its first connection or one that came back', () => {
			const fresh = new ServerRestartDetector(false);
			assert.strictEqual(fresh.didWelcome({ newEpoch: true }), false, 'the first connection');
			assert.strictEqual(fresh.didWelcome({ newEpoch: false }), false, 'the same server again (the tab slept)');
			assert.strictEqual(fresh.didWelcome({ newEpoch: true }), true, 'the server came back with new code');
			assert.strictEqual(new ServerRestartDetector(true).didWelcome({ newEpoch: true }), true, 'connected before the page listened');
		});
	});
});
