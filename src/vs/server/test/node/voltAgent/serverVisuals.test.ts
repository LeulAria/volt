/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync } from 'fs';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'http';
import type { AddressInfo } from 'net';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parsePlaygroundServerPath, playgroundServerPath, VOLT_PLAYGROUNDS_CHANNEL_NAME } from '../../../../platform/voltBrowser/common/playgrounds.js';
import { VOLT_MOTION_CHANNEL_NAME } from '../../../../platform/voltMotion/common/voltMotion.js';
import { VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../../../platform/voltVisualPreview/common/voltVisualPreview.js';
import { ServerVisuals } from '../../../node/voltAgent/serverVisuals.js';

function call(url: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
	return new Promise((resolve, reject) => {
		const req = httpRequest(url, { method: init.method ?? 'GET', headers: init.headers }, res => {
			let text = '';
			res.setEncoding('utf8');
			res.on('data', chunk => text += chunk);
			res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
		});
		req.on('error', reject);
		req.end();
	});
}

suite('Volt agent server: visual tools for the browser workbench', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function visuals(): { visuals: ServerVisuals; helperStarts: () => number } {
		let starts = 0;
		const made = store.add(new ServerVisuals({
			execPath: '/nowhere/electron',
			appRoot: '/nowhere/app',
			userDataDir: '/nowhere/data',
			log: () => { },
			startHelper: () => {
				starts++;
				return { send: () => { }, onMessage: Event.None, onExit: Event.None, kill: () => { } };
			},
		}));
		return { visuals: made, helperStarts: () => starts };
	}

	/** The agent server's listener, as far as playgrounds go: `signedIn` is the owner's session cookie. */
	async function listen(target: ServerVisuals, signedIn: { value: boolean }): Promise<{ base: string; server: Server }> {
		const server = createServer((req, res) => {
			const url = new URL(req.url ?? '/', 'http://localhost');
			void target.handleHttp(req, res, url.pathname, () => signedIn.value).then(handled => {
				if (!handled) {
					res.writeHead(418).end('not a playground');
				}
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
	}

	test('playground paths: id, secret and file, and nothing else', () => {
		const secret = 'A'.repeat(43);
		assert.strictEqual(playgroundServerPath({ id: 'pg-0123abcd', secret }), `/code/volt-playground/pg-0123abcd/${secret}/`);
		assert.strictEqual(playgroundServerPath({ id: 'pg-0123abcd', secret }, '/about.html'), `/code/volt-playground/pg-0123abcd/${secret}/about.html`);
		assert.deepStrictEqual(parsePlaygroundServerPath(`/code/volt-playground/pg-0123abcd/${secret}/js/app.js`), { id: 'pg-0123abcd', secret, file: '/js/app.js' });
		assert.deepStrictEqual(parsePlaygroundServerPath(`/code/volt-playground/pg-0123abcd/${secret}`), { id: 'pg-0123abcd', secret, file: '/' });
		assert.strictEqual(parsePlaygroundServerPath('/code/volt-playground/pg-0123abcd/short/'), undefined);
		assert.strictEqual(parsePlaygroundServerPath(`/code/volt-playground/../${secret}/`), undefined);
		assert.strictEqual(parsePlaygroundServerPath(`/code/other/pg-0123abcd/${secret}/`), undefined);
		assert.strictEqual(parsePlaygroundServerPath('/code/'), undefined);
	});

	test('the channels the browser workbench calls are registered, and registering starts no helper', () => {
		const { visuals: target, helperStarts } = visuals();
		const names: string[] = [];
		const channels = store.add(new DisposableStore());
		target.registerChannels({ registerChannel: (name: string, _channel: IServerChannel<never>) => names.push(name) }, channels);
		assert.deepStrictEqual(names.sort(), [VOLT_MOTION_CHANNEL_NAME, VOLT_PLAYGROUNDS_CHANNEL_NAME, VOLT_VISUAL_PREVIEW_CHANNEL_NAME].sort());
		assert.strictEqual(helperStarts(), 0);
		assert.strictEqual(target.helperRunning, false);
	});

	test('the film player\'s theme alone does not start the helper', async () => {
		const { visuals: target, helperStarts } = visuals();
		const registered = new Map<string, IServerChannel<never>>();
		const channels = store.add(new DisposableStore());
		target.registerChannels({ registerChannel: (name, channel) => registered.set(name, channel) }, channels);
		const motion = registered.get(VOLT_MOTION_CHANNEL_NAME)!;
		await motion.call(undefined as never, 'setTheme', [{ '--volt-font': 'x' }]);
		assert.strictEqual(helperStarts(), 0);
		assert.strictEqual(target.helperRunning, false);
	});

	test('a playground is served under its secret path, sandboxed, and only the owner opens the page', async () => {
		const { visuals: target } = visuals();
		const signedIn = { value: true };
		const { base, server } = await listen(target, signedIn);
		try {
			// Nothing made yet: the path is still a playground's, and there is none.
			assert.strictEqual((await call(`${base}/code/volt-playground/pg-0123abcd/${'A'.repeat(43)}/`)).status, 404);
			assert.strictEqual((await call(`${base}/code/static/x.js`)).status, 418, 'other paths are not handled here');

			const created = await target.createPlayground({
				sessionId: 'chat-1',
				title: 'Counter',
				files: { 'index.html': '<h1>hi</h1><script type="module" src="app.js"></script>', 'app.js': 'export {}' },
				mocks: [{ path: '/api/stats', status: 200, body: '{"n":42}', contentType: 'application/json', delayMs: 0 }],
			});
			const page = `${base}${playgroundServerPath(created)}`;

			const html = await call(page, { headers: { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' } });
			assert.strictEqual(html.status, 200);
			assert.ok(html.text.includes('<h1>hi</h1>'));
			// Its own origin: the page cannot act as the signed-in user on this server.
			const csp = String(html.headers['content-security-policy']);
			assert.ok(/^sandbox /.test(csp) && csp.includes('allow-scripts') && !csp.includes('allow-same-origin'), csp);
			assert.strictEqual(html.headers['set-cookie'], undefined);

			// The page's own files and fetches come from that opaque origin, without the session cookie.
			signedIn.value = false;
			const script = await call(`${page}app.js`, { headers: { 'Sec-Fetch-Dest': 'script', Origin: 'null' } });
			assert.strictEqual(script.status, 200);
			assert.strictEqual(script.headers['access-control-allow-origin'], '*');
			const mock = await call(`${page}api/stats`, { headers: { 'Sec-Fetch-Dest': 'empty', Origin: 'null' } });
			assert.deepStrictEqual([mock.status, mock.text], [200, '{"n":42}']);
			assert.strictEqual((await call(`${page}api/stats`, { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST' } })).status, 204);

			// Opening the page takes the owner's session; the secret alone is not enough for that.
			assert.strictEqual((await call(page, { headers: { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' } })).status, 401);
			assert.strictEqual((await call(page, { headers: { Accept: 'text/html,application/xhtml+xml' } })).status, 401, 'a client that does not say what it fetches, asking for a page');

			// A wrong secret, another playground's id, or a path out of the folder get nothing of it.
			const wrong = page.replace(created.secret!, 'B'.repeat(43));
			assert.strictEqual((await call(`${wrong}app.js`)).status, 404);
			assert.strictEqual((await call(`${page.replace(created.id, 'pg-ffffffff')}app.js`)).status, 404);
			assert.strictEqual((await call(`${page}%2e%2e/%2e%2e/etc/passwd`)).status, 418, 'a path that climbs out is no playground path');
			assert.strictEqual((await call(`${page}.git/config`)).status, 404);
			assert.strictEqual((await call(`${page}missing.js`)).status, 404);

			assert.deepStrictEqual((await target.listPlaygrounds('chat-1')).map(pg => pg.id), [created.id]);
			assert.deepStrictEqual(await target.listPlaygrounds('chat-2'), []);
			await target.deletePlaygrounds({ sessionId: 'chat-1' });
			assert.strictEqual(existsSync(created.dir), false);
			assert.strictEqual((await call(`${page}app.js`)).status, 404);
		} finally {
			await target.deletePlaygrounds({ sessionId: 'chat-1' });
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
	});
});
