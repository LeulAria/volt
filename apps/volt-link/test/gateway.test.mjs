/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The gateway end to end on one machine, without a network: a fake "computer" endpoint registers,
// then plain HTTP and a WebSocket-style upgrade go browser -> gateway -> iroh stream -> local server.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
	ALPN_GATEWAY, alpnBytes, openEndpoint, parseTicket, pipeStreamToSocket, readJsonLine, ticketAddr, writeJsonLine,
} from '../src/endpoint.mjs';
import { base32, parseGatewayArgs, slugOf, startGateway } from '../src/gateway.mjs';

const DOMAIN = 'gw.test';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volt-link-gateway-'));
let gateway;
let origin; // the "Volt server" on the computer
let originPort;
const computers = [];
const seenByOrigin = [];

/** A computer: dials the gateway, registers, and serves the gateway's tcp streams to `originPort`. */
async function startComputer(name, dirName = name) {
	const endpoint = await openEndpoint({ dir: path.join(tmp, dirName), relays: 'none' });
	const conn = await endpoint.connect(ticketAddr(parseTicket(gateway.ticket)), alpnBytes(ALPN_GATEWAY));
	assert.equal(conn.remoteId().toString(), gateway.id);
	const reg = await conn.openBi();
	await writeJsonLine(reg.send, { t: 'register', name });
	const answer = await readJsonLine(reg.recv);
	await reg.send.finish();
	(async () => {
		for (; ;) {
			const stream = await conn.acceptBi();
			(async () => {
				const header = await readJsonLine(stream.recv);
				if (header.t !== 'tcp' || header.target !== 'volt') {
					await writeJsonLine(stream.send, { ok: false, error: 'not served' });
					await stream.send.finish();
					return;
				}
				const socket = net.connect({ host: '127.0.0.1', port: originPort, allowHalfOpen: true });
				await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
				await writeJsonLine(stream.send, { ok: true });
				await pipeStreamToSocket(stream, socket);
			})().catch(() => { });
		}
	})().catch(() => { });
	const computer = { endpoint, conn, answer, slug: slugOf(endpoint.id().toBytes()), close: () => endpoint.close() };
	computers.push(computer);
	return computer;
}

/** Sends raw bytes to the gateway and resolves everything it answered once the gateway ends the connection. */
function rawRequest(text) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: '127.0.0.1', port: gateway.port });
		const chunks = [];
		socket.on('data', c => chunks.push(c));
		socket.on('end', () => { socket.destroy(); resolve(Buffer.concat(chunks).toString('latin1')); });
		socket.on('error', reject);
		socket.on('connect', () => socket.write(text));
	});
}

const get = (host, target) => rawRequest(`GET ${target} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: test\r\n\r\n`);
const statusOf = response => Number(response.slice(9, 12));
const bodyOf = response => response.slice(response.indexOf('\r\n\r\n') + 4);

async function until(check, ms = 5000) {
	const start = Date.now();
	while (!check()) {
		if (Date.now() - start > ms) { throw new Error('timed out waiting'); }
		await new Promise(r => setTimeout(r, 20));
	}
}

before(async () => {
	origin = http.createServer((req, res) => {
		seenByOrigin.push({ url: req.url, host: req.headers.host, connection: req.headers.connection });
		let size = 0;
		req.on('data', c => { size += c.length; });
		req.on('end', () => {
			res.setHeader('content-type', 'text/plain');
			res.end(`hello from ${req.headers.host} ${req.method} ${req.url} body=${size}`);
		});
	});
	origin.on('upgrade', (req, socket, head) => {
		socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n');
		if (head.length) { socket.write(head); }
		socket.pipe(socket);
		socket.on('error', () => { });
	});
	await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
	originPort = origin.address().port;
	fs.writeFileSync(path.join(tmp, 'pack.tgz'), 'not really a tarball');
	gateway = await startGateway({
		dir: path.join(tmp, 'gateway'), listen: '127.0.0.1:0', domain: DOMAIN, relays: 'none',
		serveFile: path.join(tmp, 'pack.tgz'),
	});
});

after(async () => {
	for (const computer of computers) { await computer.close().catch(() => { }); }
	await gateway?.close();
	origin?.closeAllConnections();
	await new Promise(resolve => origin.close(resolve));
	fs.rmSync(tmp, { recursive: true, force: true });
});

test('slug is 20 chars of lowercase base32(sha256(id))', () => {
	// RFC 4648 test vectors, lowercased and unpadded.
	assert.equal(base32(Buffer.from('')), '');
	assert.equal(base32(Buffer.from('f')), 'my');
	assert.equal(base32(Buffer.from('fo')), 'mzxq');
	assert.equal(base32(Buffer.from('foob')), 'mzxw6yq');
	assert.equal(base32(Buffer.from('foobar')), 'mzxw6ytboi');
	const id = Buffer.alloc(32, 7);
	const slug = slugOf(id);
	assert.match(slug, /^[a-z2-7]{20}$/);
	assert.equal(slug, base32(crypto.createHash('sha256').update(id).digest()).slice(0, 20));
});

test('gateway ticket carries the id and the public base url', () => {
	const ticket = parseTicket(gateway.ticket);
	assert.equal(ticket.id, gateway.id);
	assert.equal(ticket.gw, `https://${DOMAIN}`);
});

test('a computer registers and gets its url', async () => {
	const computer = await startComputer('desk');
	assert.deepEqual(computer.answer, { ok: true, url: `https://${computer.slug}.${DOMAIN}` });
	assert.deepEqual(gateway.registrations().map(r => [r.slug, r.name]), [[computer.slug, 'desk']]);
});

test('an HTTP request reaches the computer, one request per connection', async () => {
	const { slug } = computers[0];
	const response = await rawRequest(`GET /hello?x=1 HTTP/1.1\r\nHost: ${slug}.${DOMAIN}:443\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\n`);
	assert.equal(statusOf(response), 200);
	assert.equal(bodyOf(response), `hello from ${slug}.${DOMAIN}:443 GET /hello?x=1 body=0`);
	assert.match(response, /\r\nconnection: close\r\n/i);
	assert.equal(seenByOrigin.at(-1).url, '/hello?x=1');
	assert.equal(seenByOrigin.at(-1).connection, 'close');
});

test('a second request on the same connection is never served', async () => {
	// A proxy that reuses a connection for another host must not reach anything with it.
	const { slug } = computers[0];
	const before = seenByOrigin.length;
	const socket = net.connect({ host: '127.0.0.1', port: gateway.port });
	const chunks = [];
	socket.on('data', c => chunks.push(c));
	socket.on('error', () => { });
	const ended = new Promise(resolve => socket.on('close', resolve));
	socket.write(`GET /first HTTP/1.1\r\nHost: ${slug}.${DOMAIN}\r\n\r\n`);
	await until(() => Buffer.concat(chunks).includes('GET /first body=0'));
	socket.write(`GET /second HTTP/1.1\r\nHost: ${'c'.repeat(20)}.${DOMAIN}\r\n\r\n`);
	socket.end();
	await ended;
	assert.equal(Buffer.concat(chunks).toString('latin1').split('HTTP/1.1 ').length - 1, 1);
	assert.deepEqual(seenByOrigin.slice(before).map(r => r.url), ['/first']);
});

test('a request body split across packets arrives whole', async () => {
	const { slug } = computers[0];
	const body = 'x'.repeat(200_000);
	const response = await rawRequest(`POST /upload HTTP/1.1\r\nHost: ${slug}.${DOMAIN}\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
	assert.equal(statusOf(response), 200);
	assert.match(bodyOf(response), /POST \/upload body=200000$/);
});

test('a WebSocket-style upgrade echoes 1 MiB both ways', async () => {
	const { slug } = computers[0];
	const socket = net.connect({ host: '127.0.0.1', port: gateway.port });
	await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
	const payload = crypto.randomBytes(1 << 20);
	const expectHead = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n';
	const got = [];
	let size = 0;
	const all = new Promise((resolve, reject) => {
		socket.on('data', c => {
			got.push(c);
			size += c.length;
			if (size >= expectHead.length + payload.length) { resolve(); }
		});
		socket.on('error', reject);
		socket.on('close', () => reject(new Error(`closed after ${size} bytes`)));
	});
	// The head and the first payload bytes go out together: bytes read with the head must not be lost.
	socket.write(Buffer.concat([
		Buffer.from(`GET /socket HTTP/1.1\r\nHost: ${slug}.${DOMAIN}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`),
		payload.subarray(0, 1000),
	]));
	for (let at = 1000; at < payload.length; at += 65536) { socket.write(payload.subarray(at, at + 65536)); }
	await all;
	const answer = Buffer.concat(got);
	assert.equal(answer.subarray(0, expectHead.length).toString('latin1'), expectHead);
	assert.ok(answer.subarray(expectHead.length).equals(payload), 'the echo matches the payload');
	assert.equal(gateway.registrations()[0].streams, 1);
	socket.destroy();
	await until(() => gateway.registrations()[0].streams === 0);
});

test('unknown slug, foreign host and bad requests', async () => {
	const unknown = await get(`${'a'.repeat(20)}.${DOMAIN}`, '/');
	assert.equal(statusOf(unknown), 502);
	assert.equal(bodyOf(unknown), 'This computer is not connected to Volt Link.\n');
	assert.equal(statusOf(await get(`UPPER-not-a-slug.${DOMAIN}`, '/')), 502);
	assert.equal(statusOf(await get('example.com', '/')), 404);
	assert.equal(statusOf(await rawRequest('hello\r\n\r\n')), 400);
	assert.equal(statusOf(await rawRequest(`GET / HTTP/1.1\r\nHost: a.${DOMAIN}\r\nHost: b.${DOMAIN}\r\n\r\n`)), 400);
	assert.equal(statusOf(await rawRequest(`GET / HTTP/1.1\r\nHost: ${DOMAIN}\r\nX-Big: ${'y'.repeat(17_000)}\r\n\r\n`)), 431);
});

test('the bare domain: healthz, ask, ticket and the served file', async () => {
	const { slug } = computers[0];
	const health = await get(DOMAIN, '/healthz');
	assert.equal(statusOf(health), 200);
	assert.equal(bodyOf(health), 'ok');
	// Caddy asks from loopback with the listener's own address as Host.
	assert.equal(statusOf(await get(`127.0.0.1:${gateway.port}`, `/ask?domain=${slug}.${DOMAIN}`)), 200);
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=${slug.toUpperCase()}.${DOMAIN}.`)), 200);
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=${'b'.repeat(20)}.${DOMAIN}`)), 404);
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=${DOMAIN}`)), 404);
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=${slug}.evil.example`)), 404);
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=x.${slug}.${DOMAIN}`)), 404);
	assert.equal(statusOf(await get(DOMAIN, '/ask')), 404);
	assert.equal(bodyOf(await get(DOMAIN, '/ticket')), gateway.ticket + '\n');
	assert.equal(bodyOf(await get(DOMAIN, '/volt-link.tgz')), 'not really a tarball');
	const sha = crypto.createHash('sha256').update('not really a tarball').digest('hex');
	assert.equal(bodyOf(await get(DOMAIN, '/volt-link.tgz.sha256')), `${sha}  volt-link.tgz\n`);
	assert.equal(statusOf(await get(DOMAIN, '/nothing')), 404);
	// A computer's own name never reaches the gateway's pages.
	assert.match(bodyOf(await get(`${slug}.${DOMAIN}`, '/healthz')), /^hello from /);
});

test('a newer connection of the same computer replaces the older one', async () => {
	const older = computers[0];
	const newer = await startComputer('desk again', 'desk'); // same key folder = same endpoint id
	assert.equal(newer.slug, older.slug);
	assert.match(await older.conn.closed(), /replaced/);
	assert.deepEqual(gateway.registrations().map(r => [r.slug, r.name]), [[newer.slug, 'desk again']]);
	assert.equal(statusOf(await get(`${newer.slug}.${DOMAIN}`, '/after')), 200);
});

test('an offline computer gets 502, and /ask still allows its name for 24 h', async () => {
	const { slug } = computers[1];
	await computers[1].close();
	await until(() => gateway.registrations().length === 0);
	const response = await get(`${slug}.${DOMAIN}`, '/');
	assert.equal(statusOf(response), 502);
	assert.equal(bodyOf(response), 'This computer is not connected to Volt Link.\n');
	assert.equal(statusOf(await get(DOMAIN, `/ask?domain=${slug}.${DOMAIN}`)), 200);
	const stored = JSON.parse(fs.readFileSync(path.join(tmp, 'gateway', 'gateway-seen.json'), 'utf8'));
	assert.equal(typeof stored.seen[slug], 'number');
});

test('a peer that does not register is dropped; registrations are rate-limited', async () => {
	const endpoint = await openEndpoint({ dir: path.join(tmp, 'stranger'), relays: 'none' });
	try {
		const addr = ticketAddr(parseTicket(gateway.ticket));
		const conn = await endpoint.connect(addr, alpnBytes(ALPN_GATEWAY));
		const stream = await conn.openBi();
		await writeJsonLine(stream.send, { t: 'tcp', target: 'volt' });
		assert.equal((await readJsonLine(stream.recv)).ok, false);
		await conn.closed();
		assert.equal(gateway.registrations().length, 0);
		// 10 connections per endpoint id per minute: the rest are closed without a registration.
		let refused = 0;
		for (let i = 0; i < 12; i++) {
			try {
				const c = await endpoint.connect(addr, alpnBytes(ALPN_GATEWAY));
				const s = await c.openBi();
				await writeJsonLine(s.send, { t: 'register', name: 'flood' });
				const answer = await readJsonLine(s.recv);
				if (answer.ok !== true) { refused++; }
				c.close(0n, new Uint8Array());
			} catch {
				refused++;
			}
		}
		assert.ok(refused >= 3, `refused ${refused}`);
	} finally {
		await endpoint.close();
	}
});

test('gateway arguments', () => {
	const parsed = parseGatewayArgs(['gateway', '--dir', 'd', '--listen', '127.0.0.1:8787', '--domain', 'gw.example.com',
		'--relay', 'https://relay.example.com/', '--relay-quic-port', '7842', '--public-url-scheme=https']);
	assert.deepEqual(parsed, { relays: ['https://relay.example.com/'], dir: 'd', listen: '127.0.0.1:8787', domain: 'gw.example.com', relayQuicPort: 7842, scheme: 'https' });
	assert.throws(() => parseGatewayArgs(['--dir', 'd']), /usage/);
	assert.throws(() => parseGatewayArgs(['--dir', 'd', '--listen', 'x:1', '--domain', 'a.b', '--relay', 'ftp://x']), /http/);
	assert.throws(() => parseGatewayArgs(['--dir', 'd', '--listen', 'x:1', '--domain', 'a.b', '--secret', 's']), /unknown option/);
});
