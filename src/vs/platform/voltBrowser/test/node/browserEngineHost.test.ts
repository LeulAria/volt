/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { connect, type Socket } from 'net';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { BROWSER_ENGINE_DATA_ENV, BROWSER_ENGINE_PIPE_ENV, BROWSER_ENGINE_TOKEN_ENV, BrowserEnginePeer, IBrowserEngineViewEvent } from '../../common/browserEngine.js';
import { BrowserEngineHost } from '../../node/browserEngineHost.js';

interface IFakeEngine {
	readonly calls: string[];
	readonly started: number;
	peer?: BrowserEnginePeer;
	socket?: Socket;
	exit?: (reason: string) => void;
}

/** An engine that connects to the host's pipe like the real one, saying `hello(env)` first. */
function fakeEngine(hello: (env: NodeJS.ProcessEnv) => string | undefined): { spawn: (env: NodeJS.ProcessEnv) => { pid: number; kill(): void; onExit(listener: (reason: string) => void): void }; engine: IFakeEngine & { started: number } } {
	const engine = { calls: [] as string[], started: 0 } as IFakeEngine & { started: number };
	return {
		engine,
		spawn: env => {
			engine.started++;
			assert.strictEqual(env['ELECTRON_RUN_AS_NODE'], undefined, 'the engine is a real Electron process');
			assert.ok(env[BROWSER_ENGINE_DATA_ENV]);
			const socket = connect(env[BROWSER_ENGINE_PIPE_ENV]!);
			engine.socket = socket;
			const peer: BrowserEnginePeer = new BrowserEnginePeer({ send: bytes => socket.write(bytes) }, {
				call: (method, args) => {
					engine.calls.push(`${method} ${JSON.stringify(args)}`);
					return method === 'view.create' ? 42 : method === 'pids' ? [4242] : method === 'page' ? { page: args } : 'done';
				},
			});
			engine.peer = peer;
			socket.on('data', chunk => peer.receive(chunk));
			socket.on('error', () => undefined);
			socket.on('connect', () => {
				const token = hello(env);
				if (token !== undefined) {
					peer.emit('hello', token, 4242);
				}
			});
			return {
				pid: 4242,
				kill: () => socket.destroy(),
				onExit: listener => { engine.exit = listener; },
			};
		},
	};
}

suite('Volt browser engine host', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let dir: string;

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-engine-'));
	});
	teardown(() => fs.rm(dir, { recursive: true, force: true }));

	test('starts the engine on the first page, drives it, and passes its events to that page only', async () => {
		const { spawn, engine } = fakeEngine(env => env[BROWSER_ENGINE_TOKEN_ENV]);
		const host = store.add(new BrowserEngineHost({ execPath: 'volt', execArgs: [], dataDir: join(dir, 'data'), log: () => undefined, spawn }));
		assert.strictEqual(engine.started, 0);

		const seen: IBrowserEngineViewEvent[] = [];
		const other: IBrowserEngineViewEvent[] = [];
		// Listening comes first, so the page's first events are not missed.
		store.add(host.onViewEvent('view-one')(event => seen.push(event)));
		store.add(host.onViewEvent('view-two')(event => other.push(event)));
		assert.strictEqual(await host.createView('view-one', { width: 800, height: 600 }), 42);
		assert.strictEqual(engine.started, 1);
		assert.deepStrictEqual(await host.status(), { available: true });
		assert.strictEqual(engine.started, 1, 'one engine for every page');

		engine.peer!.emit('view', 'view-one', { type: 'did-navigate', detail: { url: 'http://localhost:3000/' } });
		assert.strictEqual(await host.callView('view-one', 'executeJavaScript', ['1+1', false]), 'done');
		assert.deepStrictEqual(await host.callPage('emulate', [42, { colorScheme: 'dark' }]), { page: ['emulate', [42, { colorScheme: 'dark' }]] });
		assert.deepStrictEqual(await host.pids(), [4242]);
		assert.deepStrictEqual(seen, [{ type: 'did-navigate', detail: { url: 'http://localhost:3000/' } }]);
		assert.deepStrictEqual(other, []);
		assert.deepStrictEqual(engine.calls, [
			'view.create ["view-one",{"width":800,"height":600}]',
			'view.call ["view-one","executeJavaScript",["1+1",false]]',
			'page ["emulate",[42,{"colorScheme":"dark"}]]',
			'pids []',
		]);

		// Only what a `<webview>` does, and only on pages that are open.
		await assert.rejects(host.callView('view-one', 'openDevTools', []), /has no openDevTools/);
		await assert.rejects(host.callView('view-two', 'reload', []), /closed/);

		await host.destroyView('view-one');
		assert.ok(engine.calls.includes('view.destroy ["view-one"]'));
		await assert.rejects(host.callView('view-one', 'reload', []), /closed/);
	});

	test('a process that does not know the secret is not the engine', async () => {
		const { spawn, engine } = fakeEngine(() => 'not-the-token');
		const host = store.add(new BrowserEngineHost({ execPath: 'volt', execArgs: [], dataDir: join(dir, 'data'), log: () => undefined, spawn }));
		const status = host.status();
		// The impostor is cut off; with nothing else connecting, the start fails when the process ends.
		while (!engine.socket?.destroyed) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		engine.exit!('code 1');
		assert.deepStrictEqual(await status, { available: false, reason: 'The browser engine ended (code 1).' });
		assert.strictEqual(host.lastFailure, 'The browser engine ended (code 1).');
	});

	test('when the engine ends its pages hear it, and the next page starts a new one', async () => {
		const { spawn, engine } = fakeEngine(env => env[BROWSER_ENGINE_TOKEN_ENV]);
		const host = store.add(new BrowserEngineHost({ execPath: 'volt', execArgs: [], dataDir: join(dir, 'data'), log: () => undefined, spawn }));
		const seen: IBrowserEngineViewEvent[] = [];
		store.add(host.onViewEvent('view-one')(event => seen.push(event)));
		await host.createView('view-one', { width: 800, height: 600 });
		const waiting = host.callView('view-one', 'capturePage', []);
		engine.peer = undefined;
		engine.socket!.destroy();
		engine.exit!('signal SIGKILL');
		await waiting.then(() => undefined, () => undefined);
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.deepStrictEqual(seen.map(event => event.type), ['engine-gone']);
		await assert.rejects(host.callView('view-one', 'reload', []), /closed/);

		assert.strictEqual(await host.createView('view-three', { width: 800, height: 600 }), 42);
		assert.strictEqual(engine.started, 2);
	});
});
