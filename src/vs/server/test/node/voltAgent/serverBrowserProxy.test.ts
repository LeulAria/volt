/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as http from 'http';
import { connect, type AddressInfo, type Socket } from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseProxyTarget, proxyRequestHeaders, proxyResponseHeaders, rewriteLocation, ServerBrowserProxy } from '../../../node/voltAgent/serverBrowserProxy.js';

const OWN_COOKIES = new Set(['volt-session', 'vscode-tkn']);

function listen(server: http.Server): Promise<number> {
	return new Promise(resolve => server.listen(0, 'localhost', () => resolve((server.address() as AddressInfo).port)));
}

function get(port: number, path: string, headers: http.OutgoingHttpHeaders = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		http.get({ host: 'localhost', port, path, headers, agent: false }, res => {
			let body = '';
			res.setEncoding('utf8');
			res.on('data', chunk => body += chunk);
			res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
		}).on('error', reject);
	});
}

suite('Volt browser proxy (local ports through the agent server)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let upstream: http.Server;
	let front: http.Server;
	let upstreamPort: number;
	let frontPort: number;
	let seen: { url?: string; headers: http.IncomingHttpHeaders }[];
	const sockets = new Set<Socket>();

	setup(async () => {
		seen = [];
		upstream = http.createServer((req, res) => {
			seen.push({ url: req.url, headers: req.headers });
			if (req.url === '/redirect') {
				res.writeHead(302, { Location: `http://127.0.0.1:${upstreamPort}/landed?x=1` }).end();
				return;
			}
			res.writeHead(200, {
				'Content-Type': 'text/html',
				'X-Frame-Options': 'DENY',
				'Content-Security-Policy': 'default-src \'self\'; frame-ancestors \'none\'',
				'Set-Cookie': ['sid=abc; Path=/; HttpOnly', 'volt-session=stolen; Path=/', 'theme=dark; Domain=localhost'],
			}).end(`hello from ${req.url}`);
		});
		upstream.on('upgrade', (req, socket) => {
			seen.push({ url: req.url, headers: req.headers });
			socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
			socket.on('data', chunk => socket.write(`echo:${chunk.toString()}`));
			socket.on('error', () => undefined);
		});
		upstreamPort = await listen(upstream);

		const proxy = new ServerBrowserProxy({
			isOwner: req => /(^|;\s*)volt-session=owner(;|$)/.test(req.headers.cookie ?? ''),
			sameOrigin: req => !!req.headers.origin && new URL(req.headers.origin).host === req.headers.host,
			ownPorts: () => [frontPort],
			ownCookies: [...OWN_COOKIES],
		});
		front = http.createServer((req, res) => {
			if (!proxy.handleHttp(req, res)) {
				res.writeHead(418).end('not the proxy');
			}
		});
		front.on('upgrade', (req, socket) => {
			if (!proxy.handleUpgrade(req, socket as Socket)) {
				socket.destroy();
			}
		});
		for (const server of [upstream, front]) {
			server.on('connection', socket => {
				sockets.add(socket);
				socket.on('close', () => sockets.delete(socket));
			});
		}
		frontPort = await listen(front);
	});

	teardown(async () => {
		for (const socket of sockets) {
			socket.destroy();
		}
		await Promise.all([upstream, front].map(server => new Promise(resolve => server.close(resolve))));
	});

	test('only the owner reaches a local port; other paths are not the proxy\'s', async () => {
		const path = `/proxy/${upstreamPort}/app?x=1`;
		assert.strictEqual((await get(frontPort, path)).status, 401);
		assert.strictEqual((await get(frontPort, path, { Cookie: 'volt-session=someone-else' })).status, 401);
		assert.strictEqual(seen.length, 0, 'an unsigned request never reaches the local server');

		const ok = await get(frontPort, path, { Cookie: 'volt-session=owner' });
		assert.strictEqual(ok.status, 200);
		assert.strictEqual(ok.body, 'hello from /app?x=1');
		assert.strictEqual((await get(frontPort, '/code/', { Cookie: 'volt-session=owner' })).status, 418);
		assert.strictEqual((await get(frontPort, '/proxyish', { Cookie: 'volt-session=owner' })).status, 418);
	});

	test('the agent server\'s own ports and bad ports are refused; a closed port says so', async () => {
		const owner = { Cookie: 'volt-session=owner' };
		assert.strictEqual((await get(frontPort, `/proxy/${frontPort}/`, owner)).status, 404);
		assert.strictEqual((await get(frontPort, '/proxy/0/', owner)).status, 404);
		assert.strictEqual((await get(frontPort, '/proxy/70000/', owner)).status, 404);
		assert.strictEqual((await get(frontPort, '/proxy/example.com/', owner)).status, 404);
		const closed = await get(frontPort, '/proxy/1/', owner);
		assert.strictEqual(closed.status, 502);
		assert.match(closed.body, /Nothing is listening on port 1/);
	});

	test('the local server sees its own address and never Volt\'s cookies', async () => {
		await get(frontPort, `/proxy/${upstreamPort}/`, {
			Cookie: 'volt-session=owner; sid=abc; vscode-tkn=secret',
			Origin: `http://localhost:${frontPort}`,
			Referer: `http://localhost:${frontPort}/proxy/${upstreamPort}/from?y=2`,
			'X-Forwarded-For': '10.0.0.9',
		});
		const headers = seen[0].headers;
		assert.strictEqual(headers.host, `localhost:${upstreamPort}`);
		assert.strictEqual(headers.cookie, 'sid=abc');
		assert.strictEqual(headers.origin, `http://localhost:${upstreamPort}`);
		assert.strictEqual(headers.referer, `http://localhost:${upstreamPort}/from?y=2`);
		assert.strictEqual(headers['x-forwarded-for'], undefined);
	});

	test('answers come back framable, with redirects and cookies kept under the proxied port', async () => {
		const owner = { Cookie: 'volt-session=owner' };
		const page = await get(frontPort, `/proxy/${upstreamPort}/`, owner);
		assert.strictEqual(page.headers['x-frame-options'], undefined);
		assert.strictEqual(page.headers['content-security-policy'], 'default-src \'self\'');
		assert.deepStrictEqual(page.headers['set-cookie'], [
			`sid=abc; Path=/proxy/${upstreamPort}/; HttpOnly`,
			`theme=dark; Path=/proxy/${upstreamPort}/`,
		]);
		const redirect = await get(frontPort, `/proxy/${upstreamPort}/redirect`, owner);
		assert.strictEqual(redirect.status, 302);
		assert.strictEqual(redirect.headers.location, `/proxy/${upstreamPort}/landed?x=1`);
	});

	test('header rewriting, case by case', () => {
		assert.strictEqual(rewriteLocation('/login', 3000), '/proxy/3000/login');
		assert.strictEqual(rewriteLocation('http://localhost:3000/a#b', 3000), '/proxy/3000/a#b');
		assert.strictEqual(rewriteLocation('http://localhost:4000/other', 3000), '/proxy/4000/other');
		assert.strictEqual(rewriteLocation('next?page=2', 3000), 'next?page=2');
		assert.strictEqual(rewriteLocation('https://example.com/', 3000), 'https://example.com/');
		assert.strictEqual(rewriteLocation('//example.com/x', 3000), '//example.com/x');
		assert.deepStrictEqual(parseProxyTarget('/proxy/3000'), { port: 3000, path: '/' });
		assert.deepStrictEqual(parseProxyTarget('/proxy/3000?a=1'), { port: 3000, path: '/?a=1' });
		assert.strictEqual(parseProxyTarget('/proxy/3000x/'), undefined);
		assert.strictEqual(parseProxyTarget('/proxy/../etc'), undefined);
		assert.deepStrictEqual(proxyRequestHeaders({ host: 'volt.example', cookie: 'volt-session=t', connection: 'keep-alive', accept: '*/*' }, 3000, OWN_COOKIES), { accept: '*/*', host: 'localhost:3000' });
		assert.deepStrictEqual(proxyResponseHeaders({ 'content-security-policy': 'frame-ancestors \'self\'', 'transfer-encoding': 'chunked', etag: 'W/"1"' }, 3000, OWN_COOKIES), { etag: 'W/"1"' });
	});

	test('a socket upgrade is passed through for the owner from this server\'s own page only', async () => {
		const upgrade = (headers: Record<string, string>) => new Promise<{ head: string; echoed?: string }>((resolve, reject) => {
			const socket = connect(frontPort, 'localhost');
			let text = '';
			socket.on('connect', () => {
				socket.write(`GET /proxy/${upstreamPort}/hmr?token=1 HTTP/1.1\r\nHost: localhost:${frontPort}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`);
			});
			socket.on('data', chunk => {
				const first = !text;
				text += chunk.toString();
				if (first && text.startsWith('HTTP/1.1 101')) {
					socket.write('ping');
				} else if (text.includes('echo:ping')) {
					socket.destroy();
					resolve({ head: text.split('\r\n')[0], echoed: 'echo:ping' });
				}
			});
			socket.on('close', () => resolve({ head: text.split('\r\n')[0] }));
			socket.on('error', reject);
		});
		const origin = `http://localhost:${frontPort}`;
		assert.deepStrictEqual(await upgrade({ Origin: origin }), { head: 'HTTP/1.1 401 Unauthorized' });
		assert.deepStrictEqual(await upgrade({ Cookie: 'volt-session=owner', Origin: 'http://evil.example' }), { head: 'HTTP/1.1 403 Forbidden' });
		assert.deepStrictEqual(await upgrade({ Cookie: 'volt-session=owner' }), { head: 'HTTP/1.1 403 Forbidden' });
		assert.strictEqual(seen.length, 0);

		assert.deepStrictEqual(await upgrade({ Cookie: 'volt-session=owner; sid=abc', Origin: origin }), { head: 'HTTP/1.1 101 Switching Protocols', echoed: 'echo:ping' });
		assert.strictEqual(seen[0].url, '/hmr?token=1');
		assert.strictEqual(seen[0].headers.host, `localhost:${upstreamPort}`);
		assert.strictEqual(seen[0].headers.origin, `http://localhost:${upstreamPort}`);
		assert.strictEqual(seen[0].headers.cookie, 'sid=abc');
		assert.strictEqual(seen[0].headers.upgrade, 'websocket');
		assert.strictEqual(seen[0].headers['sec-websocket-key'], 'dGhlIHNhbXBsZSBub25jZQ==');
	});
});
