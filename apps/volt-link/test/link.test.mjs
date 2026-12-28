/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Two endpoints in one process, no relay and no discovery: tickets carry `addr=127.0.0.1:port`.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { ALPN_LINK, alpnBytes, endpointIdOf, formatTicket, openEndpoint, parseTicket, pathOf, readJsonLine, ticketAddr, writeJsonLine } from '../src/endpoint.mjs';
import { pairOver, startConnect } from '../src/connect.mjs';
import { startServe } from '../src/serve.mjs';
import { echoHandler, freeUdpPort, newSecret, recorder, roundTrip, sha256, sleep, spawnServeProcess, tcpServer, tmpDir } from './support.mjs';

const cleanup = [];
after(async () => {
	for (const fn of cleanup.reverse()) { await Promise.resolve().then(fn).catch(() => { }); }
});
const track = thing => { cleanup.push(() => (thing.stop ?? thing.close).call(thing)); return thing; };

async function serveWith(extra = {}) {
	const rec = recorder();
	const backend = track(await tcpServer(extra.handler ?? echoHandler));
	const dir = extra.dir ?? tmpDir('vl-serve');
	const server = track(await startServe({ dir, forward: `127.0.0.1:${backend.port}`, relays: 'none', name: 'Test Mac', emit: rec.emit, ...extra.opts }));
	return { server, rec, backend, dir };
}

async function clientWith(ticket, extra = {}) {
	const rec = recorder();
	const dir = extra.dir ?? tmpDir('vl-client');
	const client = track(await startConnect({ ticket: formatTicket(ticket), dir, relays: 'none', label: 'Test Phone', emit: rec.emit, backoffMinMs: 100, ...extra.opts }));
	return { client, rec, dir };
}

/** A raw dialer: its own endpoint and one connection to `ticket`. */
async function dial(ticket, dir = tmpDir('vl-raw')) {
	const endpoint = track(await openEndpoint({ dir, relays: 'none' }));
	const conn = await endpoint.connect(ticketAddr(ticket), alpnBytes(ALPN_LINK));
	return { endpoint, conn, id: endpoint.id().toString() };
}

async function openStream(conn, header) {
	const bi = await conn.openBi();
	const pair = { send: bi.send, recv: bi.recv };
	await writeJsonLine(pair.send, header);
	return { ...pair, reply: await readJsonLine(pair.recv) };
}

const invite = (server, extra = {}) => {
	const secret = newSecret();
	server.command({ cmd: 'invite', secret, expiresAt: Date.now() + 60000, ...extra });
	return secret;
};

describe('pairing', () => {
	test('a good secret pairs once and is written to trust.json (0600)', async () => {
		const { server, rec, dir } = await serveWith();
		assert.equal((await rec.wait(e => e.event === 'ready')).id, server.id);
		const secret = invite(server, { grants: ['volt', 'ssh'] });

		const a = await dial(server.ticket());
		assert.equal(await pairOver(a.conn, secret, 'Phone A'), 'Test Mac');
		assert.deepEqual(await rec.wait(e => e.event === 'paired'), { event: 'paired', id: a.id, label: 'Phone A' });
		const file = path.join(dir, 'trust.json');
		const stored = JSON.parse(fs.readFileSync(file, 'utf8')).peers;
		assert.deepEqual(stored.map(p => [p.id, p.label, p.grants]), [[a.id, 'Phone A', ['volt', 'ssh']]]);
		assert.equal(fs.statSync(file).mode & 0o777, 0o600);
		assert.ok(!fs.readFileSync(file, 'utf8').includes(secret), 'the secret is never stored');
		assert.ok(!JSON.stringify(rec.events).includes(secret), 'the secret is never in an event');
		// The same connection is now served.
		assert.deepEqual((await openStream(a.conn, { t: 'echo' })).reply, { ok: true });

		// Reused: another device presenting the same secret is refused and its connection closed.
		const b = await dial(server.ticket());
		await assert.rejects(pairOver(b.conn, secret, 'Phone B'), /invite not valid|closed|connection/i);
		await b.conn.closed();
		assert.equal(server.trust.get(b.id), undefined);
	});

	test('a wrong secret and an expired secret are refused', async () => {
		const { server } = await serveWith();
		invite(server);
		const a = await dial(server.ticket());
		await assert.rejects(pairOver(a.conn, newSecret(), 'Phone'), /invite not valid|closed|connection/i);
		await a.conn.closed();

		const secret = newSecret();
		server.command({ cmd: 'invite', secret, expiresAt: Date.now() + 150 });
		await sleep(250);
		const b = await dial(server.ticket());
		await assert.rejects(pairOver(b.conn, secret, 'Phone'), /invite not valid|closed|connection/i);
		await b.conn.closed();
		assert.deepEqual(server.trust.list(), []);
	});

	test('5 bad secrets from one source lock pairing out, even with the right secret', async () => {
		const { server } = await serveWith();
		const secret = invite(server);
		for (let i = 0; i < 5; i++) {
			const bad = await dial(server.ticket());
			await assert.rejects(pairOver(bad.conn, newSecret(), 'x'));
			await bad.conn.closed();
		}
		const good = await dial(server.ticket());
		await assert.rejects(pairOver(good.conn, secret, 'x'), /too many attempts|closed|connection/i);
		await good.conn.closed();
		assert.deepEqual(server.trust.list(), []);
	});

	test('a weak invite is rejected with an error event', async () => {
		const { server, rec } = await serveWith();
		server.command({ cmd: 'invite', secret: 'tooshort', expiresAt: Date.now() + 60000 });
		assert.match((await rec.wait(e => e.event === 'error')).message, /at least 22/);
	});
});

describe('trust', () => {
	test('an untrusted peer gets no stream and is closed', async () => {
		let hits = 0;
		const { server } = await serveWith({ handler: s => { hits++; s.destroy(); } });
		const stranger = await dial(server.ticket());
		let served = false;
		try {
			const s = await openStream(stranger.conn, { t: 'tcp', target: 'volt' });
			served = s.reply?.ok === true;
		} catch { /* refused */ }
		assert.equal(served, false);
		const reason = await stranger.conn.closed();
		assert.match(String(reason), /403|unknown device/);
		assert.equal(hits, 0, 'the forward target was never contacted');

		// A second stream type, same result.
		const other = await dial(server.ticket());
		await assert.rejects(openStream(other.conn, { t: 'echo' }).then(s => { if (!s.reply.ok) { throw new Error('refused'); } }));
		await other.conn.closed();
	});

	test('--trust entries work for the run and are not written', async () => {
		const clientDir = tmpDir('vl-client');
		const clientId = endpointIdOf({ dir: clientDir });
		const { server, dir } = await serveWith({ opts: { trust: [clientId] } });
		const a = await dial(server.ticket(), clientDir);
		assert.deepEqual((await openStream(a.conn, { t: 'tcp', target: 'volt' })).reply, { ok: true });
		assert.equal(fs.existsSync(path.join(dir, 'trust.json')), false);
	});

	test('grants: volt only cannot reach ssh or ports; ports grant reaches a loopback port', async () => {
		const other = track(await tcpServer(s => s.end('other-service')));
		const clientDir = tmpDir('vl-client');
		const portsDir = tmpDir('vl-client');
		const { server } = await serveWith({ opts: { trust: [endpointIdOf({ dir: clientDir }), `${endpointIdOf({ dir: portsDir })}:ports`] } });

		const voltOnly = await dial(server.ticket(), clientDir);
		assert.deepEqual((await openStream(voltOnly.conn, { t: 'tcp', target: 'ssh' })).reply, { ok: false, error: 'not allowed: ssh' });
		assert.deepEqual((await openStream(voltOnly.conn, { t: 'tcp', target: `port:${other.port}` })).reply, { ok: false, error: 'not allowed: ports' });
		assert.deepEqual((await openStream(voltOnly.conn, { t: 'tcp', target: 'volt' })).reply, { ok: true });
		for (const target of ['10.0.0.1:22', 'port:0', 'port:99999', 'example.com:80', 'volt/../x', undefined]) {
			const { reply } = await openStream(voltOnly.conn, { t: 'tcp', target });
			assert.equal(reply.ok, false, `target ${target}`);
			assert.match(reply.error, /target must be/);
		}
		assert.deepEqual((await openStream(voltOnly.conn, { t: 'exec', cmd: 'id' })).reply, { ok: false, error: 'unknown stream type' });

		const ports = await dial(server.ticket(), portsDir);
		assert.deepEqual((await openStream(ports.conn, { t: 'tcp', target: 'volt' })).reply, { ok: false, error: 'not allowed: volt' });
		assert.deepEqual((await openStream(ports.conn, { t: 'tcp', target: 'ssh' })).reply, { ok: false, error: 'not allowed: ssh' });
		const s = await openStream(ports.conn, { t: 'tcp', target: `port:${other.port}` });
		assert.deepEqual(s.reply, { ok: true });
		await s.send.finish();
		assert.equal(Buffer.from(await s.recv.readToEnd(1024)).toString(), 'other-service');
	});

	test('serve refuses a non-loopback --forward', async () => {
		await assert.rejects(startServe({ dir: tmpDir(), forward: '10.0.0.5:22', relays: 'none' }), /127\.0\.0\.1:PORT/);
		await assert.rejects(startServe({ dir: tmpDir(), forward: 'example.com:443', relays: 'none' }), /127\.0\.0\.1:PORT/);
	});
});

describe('forwarding', () => {
	test('connect pairs from the ticket, then 8 MiB each way arrives intact', async () => {
		const { server, rec: serverRec } = await serveWith();
		const secret = invite(server);
		const { client, rec } = await clientWith(server.ticket({ secret }));
		assert.equal((await rec.wait(e => e.event === 'ready')).id, client.id);
		const listening = await rec.wait(e => e.event === 'listening');
		assert.deepEqual({ ...listening, port: 0 }, { event: 'listening', target: 'volt', host: '127.0.0.1', port: 0 });
		assert.deepEqual(await rec.wait(e => e.event === 'paired'), { event: 'paired', peer: server.id, name: 'Test Mac' });
		const p = await rec.wait(e => e.event === 'path');
		assert.equal(p.path, 'direct');
		assert.match(p.remote, /^127\.0\.0\.1:\d+$/);
		assert.ok(!JSON.stringify(rec.events).includes(secret));

		const data = crypto.randomBytes(8 << 20);
		const back = await roundTrip(listening.port, data);
		assert.equal(back.length, data.length);
		assert.equal(sha256(back), sha256(data));

		const peer = await serverRec.wait(e => e.event === 'peer' && e.connected);
		assert.deepEqual([peer.id, peer.label, peer.path], [client.id, 'Test Phone', 'direct']);
		server.command({ cmd: 'peers' });
		const { peers } = await serverRec.wait(e => e.event === 'peers');
		assert.deepEqual(peers.map(x => [x.id, x.grants, x.connected, x.path]), [[client.id, ['volt'], true, 'direct']]);

		client.command({ cmd: 'stats' });
		const stats = await rec.wait(e => e.event === 'stats');
		assert.equal(stats.path, 'direct');
		assert.ok(stats.tx > 8 << 20 && stats.rx > 8 << 20);
	});

	test('8 MiB one way in each direction, with a slow reader (back-pressure)', async () => {
		const up = crypto.randomBytes(8 << 20);
		const down = crypto.randomBytes(8 << 20);
		let received;
		const got = new Promise(resolve => { received = resolve; });
		const handler = socket => {
			// Upload: a slow consumer. Download: a different 8 MiB, sent at once.
			const hash = crypto.createHash('sha256');
			let n = 0;
			socket.on('data', chunk => { hash.update(chunk); n += chunk.length; socket.pause(); setTimeout(() => socket.resume(), 1); });
			socket.on('end', () => received({ n, hash: hash.digest('hex') }));
			socket.end(down);
		};
		const { server } = await serveWith({ handler });
		const { rec } = await clientWith(server.ticket({ secret: invite(server) }));
		const { port } = await rec.wait(e => e.event === 'listening');
		const back = await roundTrip(port, up);
		assert.equal(sha256(back), sha256(down));
		assert.deepEqual(await got, { n: up.length, hash: sha256(up) });
	});

	test('one connection over 1, 2 and 8 streams arrives intact, with small and empty payloads too', async () => {
		for (const lanes of [1, 2, 8]) {
			const { server } = await serveWith();
			const { rec } = await clientWith(server.ticket({ secret: invite(server) }), { opts: { lanes } });
			const { port } = await rec.wait(e => e.event === 'listening');
			for (const size of [0, 1, 70000, 3 << 20]) {
				const payload = crypto.randomBytes(size);
				assert.equal(sha256(await roundTrip(port, payload)), sha256(payload), `${lanes} lanes, ${size} bytes`);
			}
		}
	});

	test('64 concurrent connections, and a forward added over the command channel', async () => {
		const { server } = await serveWith();
		const { client, rec } = await clientWith(server.ticket({ secret: invite(server, { grants: ['volt', 'ports'] }) }));
		const { port } = await rec.wait(e => e.event === 'listening');
		const payloads = Array.from({ length: 64 }, (_, i) => crypto.randomBytes(20000 + i * 997));
		const backs = await Promise.all(payloads.map(p => roundTrip(port, p)));
		backs.forEach((b, i) => assert.equal(sha256(b), sha256(payloads[i]), `connection ${i}`));

		const other = track(await tcpServer(s => s.end('hello from another port')));
		client.command({ cmd: 'forward', target: `port:${other.port}` });
		const second = await rec.wait(e => e.event === 'listening' && e.target === `port:${other.port}`);
		assert.equal((await roundTrip(second.port, Buffer.alloc(0))).toString(), 'hello from another port');
		await assert.rejects(client.forward('volt', '0.0.0.0:0'), /127\.0\.0\.1:PORT/);
	});

	test('a target the grants do not allow closes the local socket and reports an error', async () => {
		const { server } = await serveWith();
		const { rec } = await clientWith(server.ticket({ secret: invite(server) }), { opts: { targets: ['ssh'] } });
		const { port } = await rec.wait(e => e.event === 'listening' && e.target === 'ssh');
		await assert.rejects(roundTrip(port, Buffer.from('SSH-2.0-x\r\n')));
		assert.match((await rec.wait(e => e.event === 'error')).message, /ssh: not allowed: ssh/);
	});

	test('serve survives a peer that vanishes mid-stream', async () => {
		let backendClosed;
		const closed = new Promise(resolve => { backendClosed = resolve; });
		const { server } = await serveWith({ handler: s => { s.on('close', backendClosed); s.resume(); } });
		const a = await dial(server.ticket({}), undefined).catch(() => undefined);
		assert.ok(a);
		a.conn.close(0n, new Uint8Array());
		// A trusted peer with an open tcp stream, whose endpoint then goes away.
		const secret = invite(server);
		const b = await dial(server.ticket());
		await pairOver(b.conn, secret, 'Vanisher');
		const s = await openStream(b.conn, { t: 'tcp', target: 'volt' });
		assert.deepEqual(s.reply, { ok: true });
		await s.send.writeAll(crypto.randomBytes(100000));
		await b.endpoint.close();
		await closed; // the loopback socket of the dead stream was released

		const { rec } = await clientWith(server.ticket({ secret: invite(server) }));
		const { port } = await rec.wait(e => e.event === 'listening');
		const socket = net.connect(port, '127.0.0.1');
		await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('error', reject); });
		socket.destroy();
	});
});

describe('revocation and reconnect', () => {
	test('revoke closes the live connection at once and removes the peer', async () => {
		const { server, rec: serverRec, dir } = await serveWith({ handler: s => s.pipe(s) });
		const { client, rec } = await clientWith(server.ticket({ secret: invite(server) }));
		const { port } = await rec.wait(e => e.event === 'listening');
		await rec.wait(e => e.event === 'path');

		const socket = net.connect(port, '127.0.0.1');
		socket.on('error', () => { });
		socket.write('ping');
		await new Promise(resolve => socket.once('data', resolve));
		const socketClosed = new Promise(resolve => socket.once('close', resolve));

		const t0 = Date.now();
		server.command({ cmd: 'revoke', id: client.id });
		const closed = await rec.wait(e => e.event === 'closed');
		assert.match(closed.reason, /403|revoked/);
		await socketClosed; // the in-flight TCP socket was destroyed
		assert.ok(Date.now() - t0 < 2000, 'revocation is immediate');
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'trust.json'), 'utf8')).peers, []);
		await serverRec.wait(e => e.event === 'peer' && e.connected === false);

		// The client retries by itself and is refused: no stream is served any more.
		const from = rec.events.length;
		await rec.wait(e => e.event === 'closed', 15000, from);
		await assert.rejects(roundTrip(port, Buffer.from('x'), { timeoutMs: 20000 }));
		server.command({ cmd: 'peers' });
		assert.deepEqual((await serverRec.wait(e => e.event === 'peers')).peers, []);
	});

	test('connect keeps its listener and reconnects after the server process exits and starts again', async () => {
		const udpPort = await freeUdpPort();
		const dir = tmpDir('vl-serve');
		const backend = track(await tcpServer(echoHandler));
		const spawnServe = async () => {
			const child = spawnServeProcess(['--dir', dir, '--forward', `127.0.0.1:${backend.port}`, '--relay', 'none', '--bind', `0.0.0.0:${udpPort}`, '--name', 'Child Mac']);
			cleanup.push(() => child.kill());
			const ready = await child.rec.wait(e => e.event === 'ready');
			return { child, id: ready.id };
		};
		const first = await spawnServe();
		const secret = newSecret();
		first.child.send({ cmd: 'invite', secret, expiresAt: Date.now() + 60000 });
		const { rec } = await clientWith({ id: first.id, addrs: [`127.0.0.1:${udpPort}`], secret });
		const { port } = await rec.wait(e => e.event === 'listening');
		assert.equal((await rec.wait(e => e.event === 'paired')).name, 'Child Mac');
		assert.equal((await roundTrip(port, Buffer.from('one'))).toString(), 'one');
		assert.equal((await first.child.rec.wait(e => e.event === 'paired')).label, 'Test Phone');
		assert.ok(!first.child.output().includes(secret), 'the secret is never printed');

		// An open TCP connection when the link drops is destroyed.
		const held = net.connect(port, '127.0.0.1');
		held.on('error', () => { });
		held.write('held');
		await new Promise(resolve => held.once('data', resolve));
		const heldClosed = new Promise(resolve => held.once('close', resolve));

		first.child.send({ cmd: 'stop' });
		assert.equal(await first.child.exited, 0);
		await rec.wait(e => e.event === 'closed');
		await heldClosed;

		// While the server is away the listener still accepts; the connection waits for the link.
		const during = roundTrip(port, Buffer.from('queued'));
		await sleep(700);

		const second = await spawnServe();
		assert.equal(second.id, first.id, 'same key, same id');
		assert.equal((await during).toString(), 'queued');
		const from = rec.events.findIndex(e => e.event === 'closed');
		await rec.wait(e => e.event === 'path', 15000, from);
		const data = crypto.randomBytes(1 << 20);
		assert.equal(sha256(await roundTrip(port, data)), sha256(data));
		assert.equal(rec.events.filter(e => e.event === 'paired').length, 1, 'the invite was sent once');
		assert.equal(rec.events.filter(e => e.event === 'listening').length, 1, 'the listener was never re-made');
		second.child.send({ cmd: 'peers' });
		const { peers } = await second.child.rec.wait(e => e.event === 'peers');
		assert.deepEqual(peers.map(x => [x.label, x.connected, x.path]), [['Test Phone', true, 'direct']]);
		second.child.send({ cmd: 'stop' });
		assert.equal(await second.child.exited, 0);
	});

	test('pathOf reports the selected path', async () => {
		const { server } = await serveWith();
		const a = await dial(server.ticket());
		const p = pathOf(a.conn);
		assert.equal(p.path, 'direct');
		assert.equal(typeof p.rttMs, 'number');
		assert.equal(parseTicket(formatTicket(server.ticket())).addrs.length >= 1, true);
	});
});
