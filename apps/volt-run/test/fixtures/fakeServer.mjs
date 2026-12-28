/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Stands in for out/volt-agent-server-main.js in tests: the same files (token, runtime.json), the
// same routes volt-run uses, and a clean stop on SIGTERM. FAKE_SERVER_OLD=1 acts like Volt 0.0.5
// (no sign-in page, no pairing codes); FAKE_SERVER_CRASH=1 exits while starting. SIGUSR2 stops it
// the way a checkout's server stops to load its recompiled code. /ws speaks the agent server's
// socket (hello, then calls) for tunnels and paired devices; FAKE_SERVER_NO_CLOUDFLARED=1 has no cloudflared.

import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = process.argv.slice(2);
const value = name => {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
};
const userDataDir = value('--user-data-dir');
const host = value('--host') ?? '127.0.0.1';
const old = process.env.FAKE_SERVER_OLD === '1';
if (process.env.FAKE_SERVER_CRASH === '1') {
	console.error('fake server: crashing on purpose');
	process.exit(3);
}
const dir = path.join(userDataDir, 'agentServer');
fs.mkdirSync(dir, { recursive: true });
const tokenFile = path.join(dir, 'token');
const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : randomBytes(32).toString('hex');
fs.writeFileSync(tokenFile, token);
const preferred = 47_100 + (createHash('sha256').update(userDataDir).digest().readUInt16BE(0) % 800);
const appRoot = path.resolve(import.meta.dirname, '..');

// What the socket's calls read and change.
const tunnels = { cloudflare: { kind: 'cloudflare', state: 'off' }, ssh: { kind: 'ssh', state: 'off' } };
let devices = [
	{ id: 'aaaa1111-0000-4000-8000-000000000001', label: 'Pixel 9', kind: 'mobile', role: 'device', os: 'Android 16', createdAt: 1, lastSeenAt: Date.now() - 120_000, connected: false },
	{ id: 'bbbb2222-0000-4000-8000-000000000002', label: 'Work laptop', kind: 'web', role: 'device', model: 'Chrome', createdAt: 2, connected: true },
	{ id: 'cccc3333-0000-4000-8000-000000000003', label: 'Browser on Test', kind: 'web', role: 'owner', createdAt: 3, connected: true },
];
const methods = {
	'connect.status': () => ({ network: host !== '127.0.0.1', port: server.address().port, tailscale: { installed: false, running: false }, cloudflared: { installed: process.env.FAKE_SERVER_NO_CLOUDFLARED !== '1', canInstall: false }, remoteLogin: false, user: 'me', hostname: 'test', sshHosts: [], tunnels: Object.values(tunnels) }),
	'connect.start': (kind, ssh) => {
		if (kind === 'ssh' && !ssh?.target) {
			throw new Error('Enter the server to connect to.');
		}
		// Up on the second status call, as a real tunnel takes a moment.
		tunnels[kind] = { kind, state: 'starting', ...(ssh ? { ssh } : {}) };
		setTimeout(() => tunnels[kind] = { ...tunnels[kind], state: 'on', url: kind === 'ssh' ? ssh.publicUrl ?? `http://${ssh.target.split('@').pop()}:${ssh.remotePort}` : 'https://quick-fake-words.trycloudflare.com', reachable: true }, 50);
		return tunnels[kind];
	},
	'connect.stop': kind => {
		tunnels[kind] = { kind, state: 'off' };
		return true;
	},
	'pairing.devices': () => devices,
	'pairing.revoke': id => {
		const before = devices.length;
		devices = devices.filter(device => device.id !== id);
		return devices.length < before;
	},
};

/** The server side of a WebSocket, text frames only: enough for hello and calls. */
function acceptSocket(req, socket) {
	const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
	socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
	const send = (value, opcode = 1) => {
		const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
		const header = data.length < 126 ? Buffer.from([0x80 | opcode, data.length]) : Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff]);
		socket.write(Buffer.concat([header, data]));
	};
	let pending = Buffer.alloc(0);
	let greeted = false;
	socket.on('data', chunk => {
		pending = Buffer.concat([pending, chunk]);
		while (pending.length >= 6) {
			const opcode = pending[0] & 0x0f;
			let length = pending[1] & 0x7f;
			let offset = 2;
			if (length === 126) {
				length = pending.readUInt16BE(2);
				offset = 4;
			}
			if (pending.length < offset + 4 + length) {
				return;
			}
			const mask = pending.subarray(offset, offset + 4);
			const data = Buffer.from(pending.subarray(offset + 4, offset + 4 + length).map((byte, i) => byte ^ mask[i % 4]));
			pending = pending.subarray(offset + 4 + length);
			if (opcode === 8) {
				socket.end();
				return;
			}
			const frame = JSON.parse(data.toString('utf8'));
			if (!greeted) {
				if (frame.t !== 'hello' || frame.token !== token) {
					const reason = Buffer.from('bad token');
					send(Buffer.concat([Buffer.from([4401 >> 8, 4401 & 0xff]), reason]), 8);
					socket.end();
					return;
				}
				greeted = true;
				send({ t: 'welcome', epoch: 'test', seq: 0, resumed: false, serverVersion: '1', pid: process.pid });
			} else if (frame.t === 'call') {
				try {
					if (!methods[frame.method] || old) {
						throw Object.assign(new Error(`Unknown method ${frame.method}.`), { code: 'NoMethod' });
					}
					send({ t: 'ret', id: frame.id, ok: true, result: methods[frame.method](...(frame.params ?? [])) });
				} catch (err) {
					send({ t: 'ret', id: frame.id, ok: false, error: { code: err.code ?? 'Error', message: err.message } });
				}
			}
		}
	});
	socket.on('error', () => undefined);
}

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname === '/health') {
		const ok = req.headers.authorization === `Bearer ${token}`;
		res.writeHead(ok ? 200 : 401).end(JSON.stringify({ ok }));
	} else if (url.pathname === '/.well-known/volt/environment') {
		res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ environmentId: 'env-test', label: 'Test', capabilities: { pairing: true, workbench: true }, network: host !== '127.0.0.1' }));
	} else if (url.pathname === '/' && !old) {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><script>const BOOT = {"session":"/api/workbench/session"}</script>');
	} else if (url.pathname === '/api/auth/code' && !old && req.method === 'POST' && req.headers.authorization === `Bearer ${token}`) {
		res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'ABCDEFGH', expiresAt: Date.now() + 600_000, network: host !== '127.0.0.1', urls: [...(host !== '127.0.0.1' ? [{ kind: 'lan', url: `http://192.168.1.2:${server.address().port}/pair#code=ABCDEFGH` }] : []), ...Object.values(tunnels).filter(tunnel => tunnel.state === 'on').map(tunnel => ({ kind: 'public', via: tunnel.kind, url: `${tunnel.url}/pair#code=ABCDEFGH` })), { kind: 'loopback', url: `http://127.0.0.1:${server.address().port}/pair#code=ABCDEFGH` }] }));
	} else {
		res.writeHead(404).end('Not found');
	}
});

server.on('upgrade', (req, socket) => req.url === '/ws' ? acceptSocket(req, socket) : socket.destroy());

const listen = port => server.listen(port, host, () => {
	const info = { version: 1, pid: process.pid, host, port: server.address().port, epoch: 'test', serverVersion: '1', startedAt: Date.now(), appRoot, argv: process.argv.slice(2), execArgv: process.execArgv, env: { compileCache: process.env.NODE_COMPILE_CACHE ?? null, idleExit: process.env.VOLT_AGENT_SERVER_IDLE_EXIT ?? null, runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null } };
	fs.writeFileSync(path.join(dir, 'runtime.json'), JSON.stringify(info));
});
server.once('error', err => err.code === 'EADDRINUSE' && !value('--port') ? listen(0) : process.exit(4));
listen(value('--port') ? Number(value('--port')) : preferred);

const stop = (code = 0) => {
	fs.rmSync(path.join(dir, 'runtime.json'), { force: true });
	fs.writeFileSync(path.join(dir, 'stopped'), String(process.pid));
	process.exit(code);
};
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
process.on('SIGUSR2', () => stop(75));
