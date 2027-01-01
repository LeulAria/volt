/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A stand-in for Volt's agent server with the parts the peer bridge touches: pairing codes on
// loopback with the server's own token, device tokens, the Devices list, a WebSocket that closes
// with 4401 for a removed device, and a few routes to push bytes through.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { WebSocketServer } from 'ws';

export async function startMockAgent() {
	const serverToken = randomBytes(32).toString('hex');
	/** @type {Map<string, { id: string, label: string }>} device token -> device */
	const tokens = new Map();
	const codes = new Set();
	/** @type {Set<{ ws: import('ws').WebSocket, deviceId?: string }>} */
	const clients = new Set();
	const seen = { requests: [], sockets: 0 };

	const bearer = req => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
	const sessionCookie = req => /(?:^|;\s*)volt-session=([^;]+)/.exec(String(req.headers.cookie ?? ''))?.[1];
	const sameOrigin = req => {
		try {
			return !!req.headers.origin && new URL(req.headers.origin).host === req.headers.host;
		} catch {
			return false;
		}
	};
	const send = (res, status, body, headers = {}) => {
		res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
		res.end(JSON.stringify(body));
	};
	const readBody = async req => {
		const chunks = [];
		for await (const chunk of req) {
			chunks.push(chunk);
		}
		return Buffer.concat(chunks);
	};

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url, 'http://localhost');
		seen.requests.push({ method: req.method, path: url.pathname, headers: { ...req.headers } });
		if (url.pathname === '/api/auth/code' && req.method === 'POST') {
			if (bearer(req) !== serverToken) {
				return send(res, 401, { error: 'unauthorized' });
			}
			const code = randomBytes(4).toString('hex').toUpperCase();
			codes.add(code);
			return send(res, 200, { code, expiresAt: Date.now() + 600_000 });
		}
		if (url.pathname === '/api/auth/pair' && req.method === 'POST') {
			const body = JSON.parse((await readBody(req)).toString() || '{}');
			if (!codes.delete(body.code)) {
				return send(res, 401, { error: 'invalid_code' });
			}
			const token = randomBytes(32).toString('base64url');
			const device = { id: randomUUID(), label: String(body.client?.label ?? 'Device') };
			tokens.set(token, device);
			return send(res, 200, { token, deviceId: device.id, environmentId: 'env-test', label: 'Mock Mac', role: 'device', expiresAt: Date.now() + 30 * 86400_000 });
		}
		// The workbench, as serverWorkbench.ts serves it: signed in by the session cookie, under the
		// prefix a machine proxy names, renewing the cookie on a page load when asked to.
		if (url.pathname === '/code' || url.pathname.startsWith('/code/')) {
			const token = sessionCookie(req);
			if (!token || !tokens.has(token)) {
				if (req.method === 'GET' && /text\/html/.test(req.headers.accept ?? '')) {
					res.writeHead(302, { Location: `/?next=${encodeURIComponent(url.pathname)}` });
					return res.end();
				}
				return send(res, 401, { error: 'unauthorized' });
			}
			const prefix = /^\/machine\/w[0-9a-f]{6}\/code$/.test(req.headers['x-forwarded-prefix'] ?? '') ? req.headers['x-forwarded-prefix'].replace(/\/code$/, '') : '';
			const headers = { 'Content-Type': 'text/html; charset=utf-8', 'X-Prefix': prefix, 'X-Same-Origin': String(sameOrigin(req)) };
			if (url.searchParams.get('renew') === '1') {
				const next = randomBytes(32).toString('base64url');
				tokens.set(next, tokens.get(token));
				tokens.delete(token);
				headers['Set-Cookie'] = `volt-session=${next}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`;
			}
			if (url.pathname === '/code/redirect') {
				res.writeHead(302, { Location: '/code/' });
				return res.end();
			}
			res.writeHead(200, headers);
			return res.end(`<!doctype html><html><head><title>Volt</title></head><body data-ws="${prefix}/ws" data-host="${req.headers['x-forwarded-host'] ?? ''}" data-proto="${req.headers['x-forwarded-proto'] ?? ''}"></body></html>`);
		}
		if (!tokens.has(bearer(req))) {
			return send(res, 401, { error: 'unauthorized', message: 'This device is not paired.' }, { 'Set-Cookie': 'leak=1', 'X-Custom': 'kept' });
		}
		if (url.pathname === '/api/echo' && req.method === 'GET') {
			return send(res, 200, { method: req.method, path: req.url, headers: req.headers });
		}
		if (url.pathname === '/api/echo') {
			const body = await readBody(req);
			res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Sha256': createHash('sha256').update(body).digest('hex'), 'X-Bytes': String(body.length) });
			return res.end(body);
		}
		if (url.pathname === '/api/bytes') {
			// A deterministic stream of `n` bytes, written as fast as the reader takes it.
			let left = Number(url.searchParams.get('n')) || 0;
			res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
			let counter = 0;
			const pump = () => {
				while (left > 0) {
					const size = Math.min(64 * 1024, left);
					const chunk = Buffer.alloc(size);
					for (let i = 0; i < size; i++) {
						chunk[i] = (counter++ * 31 + 7) & 0xff;
					}
					left -= size;
					if (!res.write(chunk)) {
						res.once('drain', pump);
						return;
					}
				}
				res.end();
			};
			return pump();
		}
		send(res, 404, { error: 'not_found' });
	});

	const wss = new WebSocketServer({ noServer: true });
	server.on('upgrade', (req, socket, head) => {
		// As agentServerMain.ts: a page's socket (with an Origin) must be of this host, and is known by its session cookie.
		const cookieDevice = req.headers.origin && sameOrigin(req) ? tokens.get(sessionCookie(req) ?? '') : undefined;
		if (new URL(req.url, 'http://localhost').pathname !== '/ws' || (req.headers.origin && !cookieDevice)) {
			socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
			return;
		}
		seen.upgrades = [...(seen.upgrades ?? []), { ...req.headers }];
		wss.handleUpgrade(req, socket, head, ws => {
			seen.sockets++;
			const client = { ws, deviceId: undefined, role: undefined, cookieDevice };
			ws.on('close', () => clients.delete(client));
			ws.on('message', (data, isBinary) => {
				if (isBinary) {
					ws.send(data, { binary: true });
					return;
				}
				const frame = JSON.parse(data.toString());
				if (frame.t === 'hello') {
					const device = frame.token === 'volt-session-cookie' ? client.cookieDevice : tokens.get(frame.token);
					if (frame.token !== serverToken && !device) {
						ws.close(4401, 'unauthorized');
						return;
					}
					client.role = device ? 'device' : 'owner';
					client.deviceId = device?.id;
					clients.add(client);
					ws.send(JSON.stringify({ t: 'welcome', epoch: 'epoch-1', seq: 0, resumed: false, serverVersion: 'mock', pid: process.pid }));
					return;
				}
				if (frame.t !== 'call') {
					return;
				}
				const reply = (ok, result) => ws.send(JSON.stringify({ t: 'ret', id: frame.id, ok, ...(ok ? { result } : { error: { code: 'Forbidden', message: String(result) } }) }));
				const ownerOnly = () => client.role === 'owner' || (reply(false, 'owner only'), false);
				switch (frame.method) {
					case 'connect.listener': return ownerOnly() && reply(true, server.address().port);
					case 'pairing.devices': return reply(true, [...tokens.values()].map(device => ({ id: device.id, label: device.label })));
					case 'pairing.revoke': return ownerOnly() && reply(true, api.removeDevice(frame.params[0]));
					case 'server.info': return reply(true, { pid: process.pid });
					case 'whoami': return reply(true, { role: client.role, deviceId: client.deviceId });
					case 'echo': return reply(true, frame.params);
					case 'big': return reply(true, 'x'.repeat(frame.params[0]));
					default: return reply(false, `unknown method ${frame.method}`);
				}
			});
		});
	});

	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const api = {
		port: server.address().port,
		token: serverToken,
		seen,
		devices: () => [...tokens.values()],
		/** What the user does in Volt's Devices list: the token stops and its sockets close with 4401. */
		removeDevice(id) {
			let removed = false;
			for (const [token, device] of tokens) {
				if (device.id === id) {
					tokens.delete(token);
					removed = true;
				}
			}
			for (const client of clients) {
				if (client.deviceId === id) {
					client.ws.close(4401, 'device removed');
				}
			}
			return removed;
		},
		async stop() {
			for (const client of clients) {
				client.ws.terminate();
			}
			wss.close();
			server.closeAllConnections();
			await new Promise(resolve => server.close(resolve));
		},
	};
	return api;
}
