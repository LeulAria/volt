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
import { CloudTunnel, TUNNEL_TICKET_TTL_MS } from '../../node/cloudTunnel.js';

interface ISeen {
	readonly url: string;
	readonly host?: string;
	readonly origin?: string;
	readonly cookie?: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}, agent?: http.Agent): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
	return new Promise((resolve, reject) => {
		http.get({ host: '127.0.0.1', port, path, headers, agent }, res => {
			let body = '';
			res.setEncoding('utf8').on('data', chunk => body += chunk).on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
		}).on('error', reject);
	});
}

/** A raw upgrade request; resolves with what came back until the socket went quiet or closed. */
function upgrade(port: number, path: string, send?: string): Promise<string> {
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
		socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: volt-session=theirs; other=1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
	});
}

suite('Volt cloud tunnel', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let upstream: http.Server;
	let upstreamPort: number;
	let pin: string;
	let seen: ISeen[];
	let tunnel: CloudTunnel | undefined;
	let now: number;

	setup(async () => {
		dir = join(tmpdir(), `volt-cloud-tunnel-${generateUuid()}`);
		const identity = await loadOrCreateListenerIdentity(dir, 'Volt test');
		pin = identity.fingerprint;
		seen = [];
		now = 1_000_000;
		const note = (req: http.IncomingMessage) => seen.push({ url: req.url ?? '', host: req.headers.host, origin: req.headers.origin, cookie: req.headers.cookie });
		// Stands in for the machine's Volt server: TLS with its own certificate.
		upstream = createTlsListenerServer(identity, (req, res) => {
			note(req);
			res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'volt-session=renewed; Path=/' }).end(`hello ${req.url}`);
		});
		upstream.on('upgrade', (req: http.IncomingMessage, socket: Socket) => {
			note(req);
			socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
			socket.on('data', chunk => socket.write(`echo:${chunk.toString()}`));
			socket.on('error', () => undefined);
		});
		await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
		upstreamPort = (upstream.address() as AddressInfo).port;
	});

	teardown(async () => {
		tunnel?.dispose();
		tunnel = undefined;
		upstream.closeAllConnections();
		await new Promise<void>(resolve => upstream.close(() => resolve()));
		await fs.rm(dir, { recursive: true, force: true });
	});

	let mismatches = 0;
	const open = async (fingerprint: string = pin) => {
		mismatches = 0;
		tunnel = new CloudTunnel({ host: '127.0.0.1', port: upstreamPort, pin: fingerprint, deviceToken: 'device-token' }, () => now, () => mismatches++);
		return { tunnel, port: await tunnel.listen() };
	};

	test('a request with a ticket is signed in and forwarded without it', async () => {
		const { tunnel, port } = await open();
		const answer = await get(port, `/code/thing?a=1&voltTicket=${tunnel.issueTicket()}&b=2`, { Origin: `http://127.0.0.1:${port}`, Cookie: 'volt-session=theirs; other=1' });
		assert.deepStrictEqual({ status: answer.status, body: answer.body }, { status: 200, body: 'hello /code/thing?a=1&b=2' });
		assert.deepStrictEqual(seen, [{ url: '/code/thing?a=1&b=2', host: `127.0.0.1:${upstreamPort}`, origin: `https://127.0.0.1:${upstreamPort}`, cookie: 'volt-session=device-token' }]);
		assert.strictEqual(answer.headers['set-cookie'], undefined, 'the session never reaches the client');
	});

	test('a ticket works once, for a minute, and nothing passes without one', async () => {
		const { tunnel, port } = await open();
		assert.strictEqual((await get(port, '/health')).status, 401);
		assert.strictEqual((await get(port, '/health?voltTicket=guess')).status, 401);

		const ticket = tunnel.issueTicket();
		assert.strictEqual((await get(port, `/a?voltTicket=${ticket}`)).status, 200);
		assert.strictEqual((await get(port, `/a?voltTicket=${ticket}`)).status, 401, 'spent');

		const late = tunnel.issueTicket();
		now += TUNNEL_TICKET_TTL_MS + 1;
		assert.strictEqual((await get(port, `/a?voltTicket=${late}`)).status, 401, 'expired');

		const two = `voltTicket=${tunnel.issueTicket()}&voltTicket=${tunnel.issueTicket()}`;
		assert.strictEqual((await get(port, `/a?${two}`)).status, 401, 'two tickets in one request');
		assert.strictEqual(seen.length, 1);
	});

	test('later requests on an admitted connection pass; another connection does not', async () => {
		const { tunnel, port } = await open();
		const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
		try {
			assert.strictEqual((await get(port, `/one?voltTicket=${tunnel.issueTicket()}`, {}, agent)).status, 200);
			assert.strictEqual((await get(port, '/two', {}, agent)).status, 200);
			assert.strictEqual((await get(port, '/three')).status, 401);
			assert.deepStrictEqual(seen.map(request => request.url), ['/one', '/two']);
			assert.ok(seen.every(request => request.cookie === 'volt-session=device-token'));
		} finally {
			agent.destroy();
		}
	});

	test('a request for another host is refused (a page that guessed the port)', async () => {
		const { tunnel, port } = await open();
		assert.strictEqual((await get(port, `/a?voltTicket=${tunnel.issueTicket()}`, { Host: 'evil.example' })).status, 401);
		assert.strictEqual(seen.length, 0);
	});

	test('an upgrade is carried both ways, signed in', async () => {
		const { tunnel, port } = await open();
		const answer = await upgrade(port, `/ws?voltTicket=${tunnel.issueTicket()}`, 'ping');
		assert.ok(answer.startsWith('HTTP/1.1 101 Switching Protocols\r\n'), answer);
		assert.ok(answer.endsWith('echo:ping'), answer);
		assert.deepStrictEqual(seen, [{ url: '/ws', host: `127.0.0.1:${upstreamPort}`, origin: `https://127.0.0.1:${upstreamPort}`, cookie: 'volt-session=device-token' }]);

		assert.ok((await upgrade(port, '/ws')).startsWith('HTTP/1.1 401 '));
		assert.strictEqual(seen.length, 1);
	});

	test('a server with another certificate gets nothing', async () => {
		const other = await loadOrCreateListenerIdentity(join(dir, 'other'), 'Someone else');
		const { tunnel, port } = await open(other.fingerprint);
		assert.strictEqual((await get(port, `/a?voltTicket=${tunnel.issueTicket()}`)).status, 502);
		assert.ok((await upgrade(port, `/ws?voltTicket=${tunnel.issueTicket()}`)).startsWith('HTTP/1.1 502 '));
		assert.strictEqual(seen.length, 0, 'no request, and no session cookie, was sent to it');
		assert.strictEqual(mismatches, 2, 'each refused connection is reported');
	});

	test('a request head over 16 KiB is refused', async () => {
		const { tunnel, port } = await open();
		const answer = await get(port, `/a?voltTicket=${tunnel.issueTicket()}`, { 'X-Big': 'x'.repeat(17 * 1024) }).then(result => result.status, () => 0);
		assert.ok(answer === 431 || answer === 0, String(answer));
		assert.strictEqual(seen.length, 0);
	});

	test('a disposed tunnel serves nothing', async () => {
		const { tunnel, port } = await open();
		const ticket = tunnel.issueTicket();
		tunnel.dispose();
		await assert.rejects(get(port, `/a?voltTicket=${ticket}`));
	});
});
