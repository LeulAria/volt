/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { LibsqlStore } from '../src/libsqlStore.mjs';
import { createRelayHandler } from '../src/server.mjs';
import { caller, dispatch } from './support/inprocess.mjs';

// The libSQL store against a real database (Turso), with two instances that share only it.
// Skipped unless a database is named:
//
//     VOLT_RELAY_TEST_DB_URL=libsql://… VOLT_RELAY_TEST_DB_TOKEN=… node --test test/libsql.remote.test.mjs
//
// It refuses a database that already holds a relay (a `meta` table), and drops the tables it
// made when it is done, so the database is left as it was found: empty.

const url = process.env.VOLT_RELAY_TEST_DB_URL;
const authToken = process.env.VOLT_RELAY_TEST_DB_TOKEN;
const ADMIN = 'vra_remote-test-admin';
const TABLES = ['meta', 'events', 'chunks', 'kv'];

describe('relay on a remote libSQL database', { skip: url ? false : 'VOLT_RELAY_TEST_DB_URL is not set' }, () => {
	let a;
	let b;
	let token;
	let previousAdmin;
	const handlers = [];

	async function instance(extra = {}) {
		const handler = await createRelayHandler({ store: new LibsqlStore({ url, authToken }), enrollKey: 'enroll-secret', trustProxy: true, pollIntervalMs: 250, maxWaitMs: 25_000, maxBlobBytes: 4 * 1024 * 1024, ...extra });
		handlers.push(handler);
		return { handler, call: caller(handler.serve) };
	}

	before(async () => {
		const { createClient } = url.startsWith('file:') ? await import('@libsql/client') : await import('@libsql/client/web');
		const probe = createClient({ url, authToken });
		const found = await probe.execute(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'events', 'chunks', 'kv')`);
		probe.close();
		assert.equal(found.rows.length, 0, `The test database already holds relay tables (${found.rows.map(row => row.name).join(', ')}): this test only runs on an empty database, and drops its tables afterwards.`);
		previousAdmin = process.env.VOLT_RELAY_ADMIN_TOKEN;
		process.env.VOLT_RELAY_ADMIN_TOKEN = ADMIN;
		[a, b] = await Promise.all([instance(), instance()]);
	});

	after(async () => {
		if (a) {
			const client = a.handler.relay.store.client;
			await client.batch([...TABLES.map(table => `DROP TABLE IF EXISTS ${table}`), 'DROP INDEX IF EXISTS chunks_path'], 'write');
		}
		for (const handler of handlers) {
			handler.close();
		}
		if (previousAdmin === undefined) {
			delete process.env.VOLT_RELAY_ADMIN_TOKEN;
		} else {
			process.env.VOLT_RELAY_ADMIN_TOKEN = previousAdmin;
		}
	});

	test('two cold instances agree on one relay; a token from one works on the other', async () => {
		const [infoA, infoB] = [await a.call('GET', '/healthz'), await b.call('GET', '/healthz')];
		assert.match(infoA.body.relayId, /^relay_/);
		assert.equal(infoA.body.relayId, infoB.body.relayId);
		const pairing = await a.call('POST', '/api/pairings', { kind: 'client', name: 'Volt' }, ADMIN);
		assert.equal(pairing.status, 200, JSON.stringify(pairing.body));
		const paired = await b.call('POST', '/api/pair', { code: pairing.body.code, name: 'Volt' });
		assert.equal(paired.status, 200, JSON.stringify(paired.body));
		token = paired.body.token;
		assert.equal((await a.call('GET', '/api/me', undefined, token)).body.device.kind, 'client');
		assert.equal((await a.call('POST', '/api/pair', { code: pairing.body.code })).status, 403);
	});

	test('a webhook taken by one instance is claimed with its body on the other', async () => {
		const hook = await a.call('PUT', '/api/hooks/remote-hook', { name: 'Remote' }, token);
		const hookPath = new URL(hook.body.url).pathname;
		const payload = JSON.stringify({ action: 'opened', n: 1 });
		const sent = await b.call('POST', hookPath, payload, undefined, { 'content-type': 'application/json', 'x-github-delivery': 'remote-1' });
		assert.equal(sent.status, 202, JSON.stringify(sent.body));
		assert.equal((await a.call('POST', hookPath, payload, undefined, { 'x-github-delivery': 'remote-1' })).body.duplicate, true);
		const claimed = await a.call('POST', `/api/deliveries/${sent.body.id}/claim`, {}, token);
		assert.equal(claimed.body.body, payload);
		assert.equal((await b.call('POST', `/api/deliveries/${sent.body.id}/ack`, { status: 'ran' }, token)).body.status, 'ran');
	});

	test('a long poll and an event stream on one instance see what the other writes', async () => {
		const start = (await b.call('GET', `/api/events/poll?after=${Number.MAX_SAFE_INTEGER}&timeout=0`, undefined, token)).body.seq;
		const waiting = b.call('GET', `/api/events/poll?after=${start}&timeout=15`, undefined, token);
		await new Promise(resolve => setTimeout(resolve, 300));
		await a.call('PUT', '/api/hooks/poll-hook', {}, token);
		const polled = await waiting;
		assert.equal(polled.body.events[0].id, 'poll-hook');
		assert.equal(polled.body.events[0].seq, start + 1);

		const short = await instance({ streamMaxMs: 3000 });
		const response = await dispatch(short.handler.serve, { url: `/api/events?after=${start}`, headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } });
		setTimeout(() => void a.call('PUT', '/api/hooks/stream-hook', {}, token), 500);
		const ids = [...(await response.text()).matchAll(/^data: (.*)$/gm)].map(match => JSON.parse(match[1])).filter(event => event.type === 'hook').map(event => event.id);
		assert.deepEqual(ids, ['poll-hook', 'stream-hook']);
	});

	test('a blob written in chunks on one instance is read back whole on the other; a larger one is refused', async () => {
		const bytes = crypto.randomBytes(2_600_000);
		const put = await a.call('PUT', '/api/blobs?kind=source-bundle', bytes, token);
		assert.equal(put.status, 200, JSON.stringify(put.body));
		assert.equal(put.body.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
		const got = await dispatch(b.handler.serve, { url: `/api/blobs/${put.body.id}`, headers: { authorization: `Bearer ${token}` } });
		assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes));
		const whole = await a.call('PUT', '/api/blobs', crypto.randomBytes(4 * 1024 * 1024), token);
		assert.equal(whole.status, 200, JSON.stringify(whole.body));
		assert.equal((await a.call('PUT', '/api/blobs', Buffer.alloc(4 * 1024 * 1024 + 1), token)).status, 413);
	});

	test('a runner waiting on one instance claims a task made on the other; its log is shared', async () => {
		const runner = await b.call('POST', '/api/pair', { enrollKey: 'enroll-secret', name: 'box', machineId: 'machine-remote' });
		await b.call('POST', '/api/heartbeat', { name: 'box', load: { cpus: 8, running: 0 }, caps: { agents: { claude: { installed: true, credentials: true } } } }, runner.body.token);
		const waiting = b.call('POST', '/api/runner/claim?wait=20', { agents: { claude: true } }, runner.body.token);
		await new Promise(resolve => setTimeout(resolve, 400));
		const created = await a.call('POST', '/api/tasks', { prompt: 'Fix the bug', source: { repoUrl: 'https://example.com/repo.git' } }, token);
		const claim = await waiting;
		assert.equal(claim.body.task?.id, created.body.id);
		await a.call('POST', `/api/runner/tasks/${created.body.id}/events`, { events: [{ t: 'status', status: 'running' }, { t: 'log', text: 'line 1' }] }, runner.body.token);
		await b.call('POST', `/api/runner/tasks/${created.body.id}/events`, { events: [{ t: 'log', text: 'line 2' }] }, runner.body.token);
		assert.deepEqual((await b.call('GET', `/api/tasks/${created.body.id}/log`, undefined, token)).body.lines.map(line => line.i), [1, 2, 3]);
		const done = await b.call('POST', `/api/runner/tasks/${created.body.id}/complete`, { status: 'succeeded', result: { summary: 'Fixed.' } }, runner.body.token);
		assert.equal(done.body.status, 'succeeded');
		assert.equal((await a.call('GET', `/api/tasks/${created.body.id}`, undefined, token)).body.result.summary, 'Fixed.');
	});

	test('writes racing on two instances all land, with event numbers unique and in order', async () => {
		const before = (await a.call('GET', `/api/events/poll?after=${Number.MAX_SAFE_INTEGER}&timeout=0`, undefined, token)).body.seq;
		const results = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).call('PUT', `/api/hooks/race-${String(i).padStart(2, '0')}`, { name: `Race ${i}` }, token)));
		assert.deepEqual(results.map(result => result.status), Array(12).fill(200));
		for (const relay of [a, b]) {
			assert.equal((await relay.call('GET', '/api/hooks', undefined, token)).body.hooks.filter(hook => hook.id.startsWith('race-')).length, 12);
		}
		const events = (await b.call('GET', `/api/events/poll?after=${before}&timeout=0`, undefined, token)).body;
		assert.deepEqual(events.events.map(event => event.seq), Array.from({ length: events.events.length }, (_, i) => before + 1 + i));
		assert.equal(events.events.filter(event => event.type === 'hook').length, 12);
	});
});
