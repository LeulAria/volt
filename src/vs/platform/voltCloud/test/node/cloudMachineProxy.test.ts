/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import * as http from 'http';
import { connect, type AddressInfo, type Socket } from 'net';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createTlsListenerServer } from '../../../voltListeners/node/listenerAuth.js';
import { loadOrCreateListenerIdentity } from '../../../voltListeners/node/listenerTls.js';
import { CloudMachineProxy, machineProxyRoute } from '../../node/cloudMachineProxy.js';

interface ISeen {
	readonly url: string;
	readonly host?: string;
	readonly origin?: string;
	readonly cookie?: string;
	readonly prefix?: string;
	readonly forwardedHost?: string;
}

const OWNER = 'volt-session=owner';
const ID = 'w0a1b2c';

function request(port: number, path: string, options: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
	return new Promise((resolve, reject) => {
		http.request({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers }, res => {
			let body = '';
			res.setEncoding('utf8').on('data', chunk => body += chunk).on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
		}).on('error', reject).end();
	});
}

/** A raw upgrade request; resolves with everything that came back. */
function upgrade(port: number, path: string, headers: string[], send?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, '127.0.0.1');
		let received = '';
		let sent = false;
		socket.setEncoding('utf8');
		socket.on('data', chunk => {
			received += chunk;
			if (send && !sent && received.includes('\r\n\r\n')) {
				sent = true;
				socket.write(send);
			} else if (!send || received.endsWith(`echo:${send}`)) {
				socket.end();
			}
		});
		socket.on('close', () => resolve(received));
		socket.on('error', reject);
		socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers.map(header => `${header}\r\n`).join('')}Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
	});
}

suite('Volt cloud machine proxy', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let machine: http.Server;
	let machinePort: number;
	let devServer: http.Server;
	let devPort: number;
	let front: http.Server;
	let port: number;
	let proxy: CloudMachineProxy;
	let seen: ISeen[];
	let devSeen: { url: string; host?: string; cookie?: string }[];
	let running: boolean;
	let forwarded: string[];

	setup(async () => {
		dir = join(tmpdir(), `volt-machine-proxy-${generateUuid()}`);
		const identity = await loadOrCreateListenerIdentity(dir, 'Volt test');
		seen = [];
		devSeen = [];
		forwarded = [];
		running = true;
		const note = (req: http.IncomingMessage) => seen.push({ url: req.url ?? '', host: req.headers.host, origin: req.headers.origin, cookie: req.headers.cookie, prefix: req.headers['x-forwarded-prefix'] as string | undefined, forwardedHost: req.headers['x-forwarded-host'] as string | undefined });
		// Stands in for the machine's Volt server: TLS with its own certificate.
		machine = createTlsListenerServer(identity, (req, res) => {
			note(req);
			if (req.url === '/redirect') {
				res.writeHead(302, { Location: '/code/next' }).end();
				return;
			}
			res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'volt-session=renewed; Path=/' }).end(`machine ${req.url}`);
		});
		machine.on('upgrade', (req: http.IncomingMessage, socket: Socket) => {
			note(req);
			socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
			socket.on('data', chunk => socket.write(`echo:${chunk.toString()}`));
			socket.on('error', () => undefined);
		});
		await new Promise<void>(resolve => machine.listen(0, '127.0.0.1', resolve));
		machinePort = (machine.address() as AddressInfo).port;
		// Stands in for the local end of a forwarded port (a dev server on the machine).
		devServer = http.createServer((req, res) => {
			devSeen.push({ url: req.url ?? '', host: req.headers.host, cookie: req.headers.cookie });
			res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`dev ${req.url}`);
		});
		await new Promise<void>(resolve => devServer.listen(0, '127.0.0.1', resolve));
		devPort = (devServer.address() as AddressInfo).port;

		proxy = new CloudMachineProxy({
			isOwner: req => (req.headers.cookie ?? '').split(';').map(part => part.trim()).includes(OWNER),
			target: async id => running && id === ID ? { host: '127.0.0.1', port: machinePort, pin: identity.fingerprint, deviceToken: 'machine-device-token' } : undefined,
			forwardPort: async (id, remotePort) => {
				forwarded.push(`${id}:${remotePort}`);
				return devPort;
			},
		});
		front = http.createServer((req, res) => {
			if (!proxy.handleHttp(req, res)) {
				res.writeHead(418).end('not the proxy');
			}
		});
		front.on('upgrade', (req: http.IncomingMessage, socket: Socket, head: Buffer) => {
			if (!proxy.handleUpgrade(req, socket, head)) {
				socket.end('HTTP/1.1 418 Teapot\r\n\r\n');
			}
		});
		await new Promise<void>(resolve => front.listen(0, '127.0.0.1', resolve));
		port = (front.address() as AddressInfo).port;
	});

	teardown(async () => {
		proxy.dispose();
		for (const server of [front, machine, devServer]) {
			server.closeAllConnections();
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
		await fs.rm(dir, { recursive: true, force: true });
	});

	test('routes: the machine, its path and its ports', () => {
		assert.deepStrictEqual(machineProxyRoute(`/machine/${ID}/code/a?b=1`), { id: ID, path: '/code/a?b=1' });
		assert.deepStrictEqual(machineProxyRoute(`/machine/${ID}`), { id: ID, path: '' });
		assert.deepStrictEqual(machineProxyRoute(`/machine/${ID}/port/3000/app?x=1`), { id: ID, port: 3000, path: '/app?x=1' });
		assert.deepStrictEqual(machineProxyRoute(`/machine/${ID}/port/3000`), { id: ID, port: 3000, path: '/' });
		assert.strictEqual(machineProxyRoute(`/machine/${ID}/port/70000/`), undefined);
		assert.strictEqual(machineProxyRoute('/machine/../etc'), undefined);
		assert.strictEqual(machineProxyRoute('/machine/notamachine/code/'), undefined);
		assert.strictEqual(machineProxyRoute('/code/'), undefined);
	});

	test('the owner reaches the machine, signed in by the server, under the machine\'s prefix', async () => {
		const answer = await request(port, `/machine/${ID}/code/thing?a=1`, { headers: { Cookie: `${OWNER}; other=1`, 'X-Forwarded-Prefix': '/evil' } });
		assert.deepStrictEqual({ status: answer.status, body: answer.body }, { status: 200, body: 'machine /code/thing?a=1' });
		assert.deepStrictEqual(seen, [{
			url: '/code/thing?a=1',
			host: `127.0.0.1:${machinePort}`,
			origin: undefined,
			// The home session and the page's other cookies stay here; the machine gets this computer's session with it.
			cookie: 'volt-session=machine-device-token',
			prefix: `/machine/${ID}/code`,
			forwardedHost: `127.0.0.1:${port}`,
		}]);
		assert.strictEqual(answer.headers['set-cookie'], undefined, 'the machine\'s session never reaches the browser');
	});

	test('anyone else is refused before the machine is asked', async () => {
		assert.strictEqual((await request(port, `/machine/${ID}/code/`)).status, 401);
		assert.strictEqual((await request(port, `/machine/${ID}/code/`, { headers: { Cookie: 'volt-session=a-paired-device' } })).status, 401);
		const page = await request(port, `/machine/${ID}/code/`, { headers: { Accept: 'text/html' } });
		assert.deepStrictEqual({ status: page.status, location: page.headers.location }, { status: 302, location: `/?next=${encodeURIComponent(`/machine/${ID}/code/`)}` });
		// A POST from another site's page carries no proof it is this server's page.
		assert.strictEqual((await request(port, `/machine/${ID}/code/x`, { method: 'POST', headers: { Cookie: OWNER, Origin: 'https://evil.example' } })).status, 401);
		assert.strictEqual((await request(port, `/machine/${ID}/code/x`, { method: 'POST', headers: { Cookie: OWNER } })).status, 401);
		assert.strictEqual((await request(port, `/machine/${ID}/code/x`, { method: 'POST', headers: { Cookie: OWNER, Origin: `http://127.0.0.1:${port}` } })).status, 200);
		assert.strictEqual((await request(port, `/machine/${ID}/port/3000/`)).status, 401);
		assert.strictEqual(seen.length, 1);
		assert.deepStrictEqual(forwarded, []);
		assert.strictEqual((await request(port, '/machine/bad-id/')).status, 404);
		assert.strictEqual((await request(port, '/other')).status, 418);
	});

	test('the front page and redirects stay under the machine\'s path; a stopped machine says so', async () => {
		const root = await request(port, `/machine/${ID}/?folder=%2Fhome%2Fvolt%2Fwork`, { headers: { Cookie: OWNER } });
		assert.deepStrictEqual({ status: root.status, location: root.headers.location }, { status: 302, location: `/machine/${ID}/code/?folder=%2Fhome%2Fvolt%2Fwork` });
		const redirect = await request(port, `/machine/${ID}/redirect`, { headers: { Cookie: OWNER } });
		assert.deepStrictEqual({ status: redirect.status, location: redirect.headers.location }, { status: 302, location: `/machine/${ID}/code/next` });
		running = false;
		assert.strictEqual((await request(port, `/machine/${ID}/code/`, { headers: { Cookie: OWNER } })).status, 503);
	});

	test('a socket needs the owner and this server\'s own page', async () => {
		const origin = `Origin: http://127.0.0.1:${port}`;
		assert.match(await upgrade(port, `/machine/${ID}/ws`, [origin]), /^HTTP\/1\.1 401/);
		assert.match(await upgrade(port, `/machine/${ID}/ws`, [`Cookie: ${OWNER}`, 'Origin: https://evil.example']), /^HTTP\/1\.1 401/);
		assert.match(await upgrade(port, `/machine/${ID}/ws`, [`Cookie: ${OWNER}`]), /^HTTP\/1\.1 401/);
		assert.strictEqual(seen.length, 0);

		const answer = await upgrade(port, `/machine/${ID}/ws?x=1`, [`Cookie: ${OWNER}`, origin], 'ping');
		assert.match(answer, /^HTTP\/1\.1 101/);
		assert.ok(answer.endsWith('echo:ping'));
		assert.deepStrictEqual(seen, [{ url: '/ws?x=1', host: `127.0.0.1:${machinePort}`, origin: `https://127.0.0.1:${machinePort}`, cookie: 'volt-session=machine-device-token', prefix: `/machine/${ID}/code`, forwardedHost: `127.0.0.1:${port}` }]);
	});

	test('a machine\'s port: forwarded without this server\'s cookies', async () => {
		const answer = await request(port, `/machine/${ID}/port/3000/app?x=1`, { headers: { Cookie: `${OWNER}; vscode-tkn=t; theme=dark` } });
		assert.deepStrictEqual({ status: answer.status, body: answer.body }, { status: 200, body: 'dev /app?x=1' });
		assert.deepStrictEqual(forwarded, [`${ID}:3000`]);
		assert.deepStrictEqual(devSeen, [{ url: '/app?x=1', host: `localhost:${devPort}`, cookie: 'theme=dark' }]);
		assert.strictEqual(seen.length, 0);
	});
});
