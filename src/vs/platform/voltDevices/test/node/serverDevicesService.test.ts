/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createServer, IncomingHttpHeaders, request, Server } from 'http';
import { AddressInfo, connect } from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { jpegSize } from '../../common/deviceCommands.js';
import { IVoltDevicesService, withPageStreamOrigin } from '../../common/voltDevices.js';
import { DEVICE_HUB_WINDOW_ORIGIN } from '../../node/deviceHub.js';
import { SERVER_DEVICE_STREAM_PATH, ServerVoltDevicesService } from '../../node/serverDevicesService.js';

class TestDevicesService extends ServerVoltDevicesService {
	exposeHub(origin: string): string {
		return this.expose(origin);
	}
	encoder() {
		return (this as unknown as { encodeJpeg: (frame: { width: number; height: number; rgba: Uint8Array }, width: number, height: number) => Buffer }).encodeJpeg;
	}
}

suite('Volt devices: the agent server\'s service', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const SECRET = 'a'.repeat(43);
	const servers: Server[] = [];

	teardown(async () => {
		await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
			server.closeAllConnections();
			server.close(resolve);
		})));
	});

	function listen(server: Server): Promise<number> {
		servers.push(server);
		return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
	}

	function service(): TestDevicesService {
		return new TestDevicesService(async () => process.env, new NullLogService(), '/tmp/volt-devices-test');
	}

	/** A stand-in for the hub's proxy, and the agent server's route in front of it. */
	async function setup() {
		const seen: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
		const hub = createServer((req, res) => {
			let body = '';
			req.on('data', chunk => body += chunk);
			req.on('end', () => {
				seen.push({ method: req.method, url: req.url, headers: req.headers, body });
				res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': String(req.headers.origin) }).end('frame');
			});
		});
		hub.on('upgrade', (req, socket) => {
			seen.push({ method: req.method, url: req.url, headers: req.headers, body: '' });
			socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello');
		});
		const hubPort = await listen(hub);
		const devices = service();
		const front = createServer((req, res) => devices.forward(req, res));
		front.on('upgrade', (req, socket) => devices.forwardUpgrade(req, socket));
		const frontPort = await listen(front);
		return { seen, hubPort, frontPort, devices };
	}

	function get(port: number, path: string, method = 'GET', headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
		return new Promise((resolve, reject) => {
			const req = request({ host: '127.0.0.1', port, path, method, headers }, res => {
				let text = '';
				res.on('data', chunk => text += chunk);
				res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
			});
			req.on('error', reject);
			req.end(body);
		});
	}

	test('it shrinks frames to JPEGs without a native encoder', () => {
		const devices = service();
		const jpeg = devices.encoder()({ width: 40, height: 80, rgba: new Uint8Array(40 * 80 * 4).fill(90) }, 20, 40);
		assert.deepStrictEqual(jpegSize(jpeg), { width: 20, height: 40 });
	});

	test('a stream is exposed as a path on the server, never the hub\'s address', async () => {
		const devices = service();
		assert.strictEqual(devices.exposeHub(`http://127.0.0.1:4567/${SECRET}`), `${SERVER_DEVICE_STREAM_PATH}/${SECRET}`);
	});

	test('requests reach the hub as its own window, without the page\'s cookies', async () => {
		const { seen, hubPort, frontPort, devices } = await setup();
		const path = devices.exposeHub(`http://127.0.0.1:${hubPort}/${SECRET}`);
		const answer = await get(frontPort, `${path}/vendor/serve-sim/api?x=1`, 'POST', { cookie: 'volt-session=secret', origin: 'http://volt.example', authorization: 'Bearer t' }, 'tap');
		assert.strictEqual(answer.status, 200);
		assert.strictEqual(answer.body, 'frame');
		assert.strictEqual(answer.headers['access-control-allow-origin'], undefined);
		assert.strictEqual(seen.length, 1);
		assert.strictEqual(seen[0].url, `/${SECRET}/vendor/serve-sim/api?x=1`);
		assert.strictEqual(seen[0].body, 'tap');
		assert.strictEqual(seen[0].headers.host, `127.0.0.1:${hubPort}`);
		assert.strictEqual(seen[0].headers.origin, DEVICE_HUB_WINDOW_ORIGIN);
		assert.strictEqual(seen[0].headers.cookie, undefined);
		assert.strictEqual(seen[0].headers.authorization, undefined);
	});

	test('an unknown secret, or a path outside the stream route, goes nowhere', async () => {
		const { seen, hubPort, frontPort, devices } = await setup();
		devices.exposeHub(`http://127.0.0.1:${hubPort}/${SECRET}`);
		assert.strictEqual((await get(frontPort, `${SERVER_DEVICE_STREAM_PATH}/${'b'.repeat(43)}/x`)).status, 404);
		assert.strictEqual((await get(frontPort, `${SERVER_DEVICE_STREAM_PATH}/${SECRET}`)).status, 404);
		assert.strictEqual((await get(frontPort, `/code/other/${SECRET}/x`)).status, 404);
		assert.strictEqual(seen.length, 0);
	});

	test('a WebSocket upgrade is passed through', async () => {
		const { seen, hubPort, frontPort, devices } = await setup();
		const path = devices.exposeHub(`http://127.0.0.1:${hubPort}/${SECRET}`);
		const upgrade = (target: string) => new Promise<string>((resolve, reject) => {
			const socket = connect(frontPort, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: volt.example\r\nOrigin: http://volt.example\r\nCookie: volt-session=secret\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`));
			let text = '';
			socket.on('data', chunk => text += chunk);
			socket.on('close', () => resolve(text));
			socket.on('error', reject);
		});
		const answer = await upgrade(`${path}/vendor/serve-sim/ws`);
		assert.ok(answer.startsWith('HTTP/1.1 101'), answer);
		assert.ok(answer.endsWith('hello'));
		assert.strictEqual(seen[0].url, `/${SECRET}/vendor/serve-sim/ws`);
		assert.strictEqual(seen[0].headers.origin, DEVICE_HUB_WINDOW_ORIGIN);
		assert.strictEqual(seen[0].headers.cookie, undefined);
		assert.strictEqual(seen[0].headers.upgrade, 'websocket');
		assert.ok((await upgrade(`${SERVER_DEVICE_STREAM_PATH}/${'b'.repeat(43)}/ws`)).startsWith('HTTP/1.1 404'));
	});

	test('the page turns the server\'s stream path into a URL of its own origin', async () => {
		const calls: string[] = [];
		const remote = {
			attachStream: async () => ({ origin: `${SERVER_DEVICE_STREAM_PATH}/${SECRET}`, streamId: 'udid' }),
			hideSimulatorApp: async () => { calls.push('hide'); },
		} as unknown as IVoltDevicesService;
		const page = withPageStreamOrigin(remote, 'https://volt.example:9949');
		assert.deepStrictEqual(await page.attachStream({ id: 'local', label: 'This Mac' }, { platform: 'ios', id: 'udid' }), { origin: `https://volt.example:9949${SERVER_DEVICE_STREAM_PATH}/${SECRET}`, streamId: 'udid' });
		await page.hideSimulatorApp();
		assert.deepStrictEqual(calls, ['hide']);
		// The desktop's absolute loopback address is left alone.
		const desktop = withPageStreamOrigin({ attachStream: async () => ({ origin: 'http://127.0.0.1:1/x', streamId: 'u' }) } as unknown as IVoltDevicesService, 'https://volt.example');
		assert.strictEqual((await desktop.attachStream({ id: 'local', label: 'This Mac' }, { platform: 'ios', id: 'u' })).origin, 'http://127.0.0.1:1/x');
	});
});
