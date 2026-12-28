/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { endpointIdOf, formatTicket, parseTicket, readJsonLine } from '../src/endpoint.mjs';
import { Invites, PairLimiter, TrustStore, cleanGrants, parseTrustFlag } from '../src/trust.mjs';
import { checkTarget, parseArgs, parseLoopback } from '../src/util.mjs';
import { newSecret, tmpDir } from './support.mjs';

const BIN = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'volt-link.mjs');
const mode = file => fs.statSync(file).mode & 0o777;

describe('tickets', () => {
	const id = endpointIdOf({ dir: tmpDir() });

	test('round trip with every part', () => {
		const parts = {
			id, relay: 'https://relay.example.com:8443/', secret: newSecret(), code: 'AB12-CD34', name: 'Leul’s Mac & co',
			gw: 'https://gw.example.com', addrs: ['127.0.0.1:4433', '192.168.0.10:51820', '[fe80::1]:9000'],
		};
		const text = formatTicket(parts);
		assert.ok(text.startsWith(`voltlink://${id}?`));
		assert.deepEqual(parseTicket(text), parts);
		assert.equal(formatTicket(parseTicket(text)), text);
	});

	test('a bare id and an id-only ticket', () => {
		assert.deepEqual(parseTicket(id), { id, addrs: [] });
		assert.deepEqual(parseTicket(` voltlink://${id} `), { id, addrs: [] });
		assert.equal(formatTicket({ id }), `voltlink://${id}`);
	});

	test('rejects junk', () => {
		assert.throws(() => parseTicket(''), /empty/);
		assert.throws(() => parseTicket('voltlink://not-an-id?secret=x'), /endpoint id/);
		assert.throws(() => parseTicket('abc'), /endpoint id/);
		assert.throws(() => parseTicket(`voltlink://${id}?relay=javascript:alert(1)`), /http/);
		assert.deepEqual(parseTicket(`voltlink://${id}?addr=evil.example.com:1&addr=10.0.0.1:5`).addrs, ['10.0.0.1:5']);
	});
});

describe('key and trust store', () => {
	test('id creates link.key 0600 in a 0700 folder and is stable', () => {
		const dir = path.join(tmpDir(), 'state');
		const out = JSON.parse(execFileSync(process.execPath, [BIN, 'id', '--dir', dir], { encoding: 'utf8' }));
		assert.match(out.id, /^[0-9a-f]{64}$/);
		assert.equal(mode(dir), 0o700);
		assert.equal(mode(path.join(dir, 'link.key')), 0o600);
		assert.equal(fs.statSync(path.join(dir, 'link.key')).size, 32);
		assert.equal(endpointIdOf({ dir }), out.id);
	});

	test('a key file left readable by others is tightened', () => {
		const dir = tmpDir();
		const id = endpointIdOf({ dir });
		fs.chmodSync(path.join(dir, 'link.key'), 0o644);
		assert.equal(endpointIdOf({ dir }), id);
		assert.equal(mode(path.join(dir, 'link.key')), 0o600);
	});

	test('trust.json is 0600, survives a reload, and forgets a removed peer', () => {
		const dir = path.join(tmpDir(), 'state');
		const peer = endpointIdOf({ dir: tmpDir() });
		const runOnly = endpointIdOf({ dir: tmpDir() });
		const store = new TrustStore(dir, [parseTrustFlag(`${runOnly}:ssh,ports,bogus`)]);
		store.add(peer, 'Phone', ['volt', 'ssh']);
		const file = path.join(dir, 'trust.json');
		assert.equal(mode(file), 0o600);
		assert.equal(mode(dir), 0o700);
		const data = JSON.parse(fs.readFileSync(file, 'utf8'));
		assert.equal(data.peers.length, 1, 'run-only entries are not written');
		assert.deepEqual({ ...data.peers[0], addedAt: 0 }, { id: peer, label: 'Phone', grants: ['volt', 'ssh'], addedAt: 0 });
		assert.deepEqual(store.get(runOnly).grants, ['ssh', 'ports']);

		const again = new TrustStore(dir);
		assert.deepEqual(again.get(peer).grants, ['volt', 'ssh']);
		assert.equal(again.get(runOnly), undefined);
		assert.equal(again.remove(peer), true);
		assert.equal(new TrustStore(dir).get(peer), undefined);
		assert.equal(mode(file), 0o600);
	});

	test('grants default to volt and drop unknown names', () => {
		assert.deepEqual(cleanGrants(undefined), ['volt']);
		assert.deepEqual(cleanGrants(['ports', 'root', 'ssh']), ['ssh', 'ports']);
	});
});

describe('invites and rate limit', () => {
	test('single use, expiry, weak secrets', () => {
		const invites = new Invites();
		const secret = newSecret();
		const now = 1_000_000;
		assert.throws(() => invites.add({ secret: 'short', expiresAt: now + 1000 }, now), /at least 22/);
		assert.throws(() => invites.add({ secret, expiresAt: now - 1 }, now), /future/);
		invites.add({ secret, expiresAt: now + 1000, label: 'Phone', grants: ['ssh'] }, now);
		assert.equal(invites.redeem(newSecret(), now), undefined);
		assert.equal(invites.redeem(undefined, now), undefined);
		assert.deepEqual(invites.redeem(secret, now).grants, ['ssh']);
		assert.equal(invites.redeem(secret, now), undefined, 'reused');

		invites.add({ secret, expiresAt: now + 1000 }, now);
		assert.equal(invites.redeem(secret, now + 1000), undefined, 'expired');
		assert.equal(invites.items.length, 0);
	});

	test('5 failures in 10 minutes block the source for 10 minutes', () => {
		const limiter = new PairLimiter();
		const t = 1_000_000;
		for (let i = 0; i < 4; i++) { limiter.fail('ip:1.2.3.4', t + i); }
		assert.equal(limiter.blocked('ip:1.2.3.4', t + 10), false);
		limiter.fail('ip:1.2.3.4', t + 10);
		assert.equal(limiter.blocked('ip:1.2.3.4', t + 11), true);
		assert.equal(limiter.blocked('ip:5.6.7.8', t + 11), false);
		assert.equal(limiter.blocked('ip:1.2.3.4', t + 10 + 10 * 60 * 1000 - 1), true);
		assert.equal(limiter.blocked('ip:1.2.3.4', t + 10 + 10 * 60 * 1000), false);
		// Failures spread wider than the window never add up.
		for (let i = 0; i < 8; i++) { limiter.fail('ip:9.9.9.9', t + i * 3 * 60 * 1000); }
		assert.equal(limiter.blocked('ip:9.9.9.9', t + 8 * 3 * 60 * 1000), false);
	});
});

describe('arguments and headers', () => {
	test('targets and loopback addresses', () => {
		assert.equal(checkTarget('volt'), 'volt');
		assert.equal(checkTarget('port:08000'), 'port:8000');
		for (const bad of ['port:0', 'port:70000', 'port:', 'host:1', '10.0.0.1:22', undefined]) {
			assert.throws(() => checkTarget(bad), /target/);
		}
		assert.deepEqual(parseLoopback('127.0.0.1:8080'), { host: '127.0.0.1', port: 8080 });
		assert.deepEqual(parseLoopback('localhost:8080'), { host: '127.0.0.1', port: 8080 });
		for (const bad of ['0.0.0.0:80', '10.0.0.5:80', 'example.com:80', '127.0.0.1', '127.0.0.1:0', '[::1]:80']) {
			assert.throws(() => parseLoopback(bad));
		}
	});

	test('parseArgs', () => {
		const { flags, positional } = parseArgs(['tkt', '--dir', 'd', '--relay', 'a', '--relay=b', '--x'], { dir: 'string', relay: 'list', x: 'bool' });
		assert.deepEqual(positional, ['tkt']);
		assert.deepEqual({ ...flags }, { relay: ['a', 'b'], dir: 'd', x: true });
		assert.throws(() => parseArgs(['--nope'], {}), /unknown option/);
	});

	const fakeRecv = (bytes, delayMs = 0) => {
		let i = 0;
		return {
			read: async () => {
				if (delayMs) { await new Promise(r => setTimeout(r, delayMs)); }
				return i < bytes.length ? bytes.subarray(i, ++i) : new Uint8Array(0);
			},
			taken: () => i,
		};
	};

	test('readJsonLine stops at the newline, caps the length and has a deadline', async () => {
		const recv = fakeRecv(Buffer.from('{"t":"tcp","target":"volt"}\nRAW'));
		assert.deepEqual(await readJsonLine(recv), { t: 'tcp', target: 'volt' });
		assert.equal(recv.taken(), 28, 'the raw bytes after the line are left in the stream');

		await assert.rejects(readJsonLine(fakeRecv(Buffer.from(`{"t":"${'a'.repeat(1100)}"}\n`))), /too long/);
		assert.deepEqual(await readJsonLine(fakeRecv(Buffer.from(`{"t":"${'a'.repeat(1015)}"}\n`))), { t: 'a'.repeat(1015) });
		await assert.rejects(readJsonLine(fakeRecv(Buffer.from('{"t":"tcp"'))), /ended before/);
		await assert.rejects(readJsonLine(fakeRecv(Buffer.from('[1]\n'))), /not a JSON object/);
		await assert.rejects(readJsonLine(fakeRecv(Buffer.from('nope\n'))), /not JSON/);
		await assert.rejects(readJsonLine(fakeRecv(Buffer.from('{"t":"tcp"}\n'), 40), 1024, 100), /timed out/);
	});
});
