/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { LibsqlStore } from '../src/libsqlStore.mjs';
import { createRelayHandler } from '../src/server.mjs';
import { caller, dispatch } from './support/inprocess.mjs';

// The relay on a libSQL database, as on Vercel: no listening server (the handler is called per
// request) and two instances, A and B, that share nothing but the database.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volt-relay-libsql-'));
const ADMIN = 'vra_test-admin-token';
process.env.VOLT_RELAY_ADMIN_TOKEN = ADMIN;
const open = [];

async function instance(url, extra = {}) {
	const handler = await createRelayHandler({ store: new LibsqlStore({ url }), enrollKey: 'enroll-secret', trustProxy: true, pollIntervalMs: 40, maxWaitMs: 25_000, maxBlobBytes: 4 * 1024 * 1024, ...extra });
	open.push(handler);
	return { handler, call: caller(handler.serve) };
}

async function pair(database) {
	const [a, b] = await Promise.all([instance(database), instance(database)]);
	return { a, b };
}

const database = name => `file:${path.join(tmp, `${name}.db`)}`;

async function pairClient(relay, name = 'Volt test') {
	const pairing = await relay.call('POST', '/api/pairings', { kind: 'client', name }, ADMIN);
	assert.equal(pairing.status, 200, JSON.stringify(pairing.body));
	const paired = await relay.call('POST', '/api/pair', { code: pairing.body.code, name });
	assert.equal(paired.status, 200, JSON.stringify(paired.body));
	return paired.body.token;
}

async function enrollRunner(relay, name) {
	const paired = await relay.call('POST', '/api/pair', { enrollKey: 'enroll-secret', name, machineId: `machine-${name}` });
	assert.equal(paired.status, 200, JSON.stringify(paired.body));
	const beat = await relay.call('POST', '/api/heartbeat', { name, load: { cpus: 8, load1: 0.5, running: 0 }, caps: { agents: { claude: { installed: true, credentials: true } }, maxParallel: 2 } }, paired.body.token);
	assert.equal(beat.status, 200);
	return { token: paired.body.token, id: paired.body.device.id };
}

describe('relay on libSQL (two instances, one database)', () => {
	after(() => {
		for (const handler of open) {
			handler.close();
		}
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	test('one relay identity; a token made on one instance works on the other; a cold start keeps it', async () => {
		const url = database('identity');
		const { a, b } = await pair(url);
		const [infoA, infoB] = [await a.call('GET', '/healthz'), await b.call('GET', '/healthz')];
		assert.equal(infoA.status, 200);
		assert.match(infoA.body.relayId, /^relay_/);
		assert.equal(infoA.body.relayId, infoB.body.relayId);
		assert.equal(infoA.body.publicUrl, 'http://relay.test');

		const token = await pairClient(a);
		const me = await b.call('GET', '/api/me', undefined, token);
		assert.equal(me.status, 200);
		assert.equal(me.body.device.kind, 'client');
		assert.equal((await b.call('GET', '/api/me', undefined, 'nope')).status, 401);
		assert.equal((await b.call('GET', '/api/devices', undefined, token)).status, 403);
		assert.equal((await b.call('GET', '/api/devices', undefined, ADMIN)).body.devices.length, 1);

		const cold = await instance(url);
		assert.equal((await cold.call('GET', '/api/me', undefined, token)).status, 200);
		assert.equal((await cold.call('GET', '/healthz')).body.relayId, infoA.body.relayId);
	});

	test('pairing codes are one-time across instances, and wrong tries count on every instance', async () => {
		const { a, b } = await pair(database('pairing'));
		const pairing = await a.call('POST', '/api/pairings', { kind: 'client' }, ADMIN);
		assert.equal((await b.call('POST', '/api/pair', { code: pairing.body.code })).status, 200);
		assert.equal((await a.call('POST', '/api/pair', { code: pairing.body.code })).status, 403);

		const locked = await a.call('POST', '/api/pairings', { kind: 'client' }, ADMIN);
		for (let i = 0; i < 10; i++) {
			const wrong = await (i % 2 ? a : b).call('POST', '/api/pair', { code: `WRNG-${String(i).padStart(4, '0')}` }, undefined, { 'x-forwarded-for': `10.0.0.${i}` });
			assert.equal(wrong.status, 403);
		}
		const refused = await b.call('POST', '/api/pair', { code: locked.body.code }, undefined, { 'x-forwarded-for': '10.0.1.1' });
		assert.equal(refused.status, 403);
		assert.match(refused.body.error, /locked/);
	});

	test('chat app hooks: the signature reaches Volt whole, the app gets an empty 200, Meta can check the address', async () => {
		const { a, b } = await pair(database('channels'));
		const token = await pairClient(a);
		const verifyTokenHash = crypto.createHash('sha256').update('my-word').digest('hex');
		const hook = await a.call('PUT', '/api/hooks/channel-whatsapp-1', { name: 'WhatsApp', signature: { kind: 'none' }, channel: { forwardHeaders: ['x-hub-signature-256', 'cookie', 'Bad Name'], verifyTokenHash } }, token);
		assert.deepEqual(hook.body.channel, { forwardHeaders: ['x-hub-signature-256'], verifies: true });
		const hookPath = new URL(hook.body.url).pathname;

		const check = (word, path = hookPath) => b.call('GET', `${path}?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=${word}`);
		const good = await check('my-word');
		assert.deepEqual([good.status, String(good.body)], [200, '12345']);
		assert.equal((await check('other')).status, 403);
		assert.equal((await b.call('GET', hookPath)).status, 405);
		// Other hooks answer no address check.
		const plain = await a.call('PUT', '/api/hooks/hk-plain', {}, token);
		assert.equal(plain.body.channel, undefined);
		assert.equal((await check('', new URL(plain.body.url).pathname)).status, 403);

		const sent = await b.call('POST', hookPath, '{"entry":[]}', undefined, { 'x-hub-signature-256': 'sha256=abc', authorization: 'Bearer private' });
		assert.deepEqual([sent.status, sent.body], [200, {}]);
		const [held] = (await a.call('GET', '/api/deliveries?hook=channel-whatsapp-1', undefined, token)).body.deliveries;
		const claimed = (await a.call('POST', `/api/deliveries/${held.id}/claim`, {}, token)).body;
		assert.equal(claimed.headers['x-hub-signature-256'], 'sha256=abc');
		assert.match(claimed.headers.authorization, /redacted/);
		assert.equal(claimed.body, '{"entry":[]}');
	});

	test('webhooks: held, deduped, claimed with their body, acked and redelivered across instances', async () => {
		const { a, b } = await pair(database('hooks'));
		const token = await pairClient(a);
		const hook = await a.call('PUT', '/api/hooks/github-main', { name: 'GitHub' }, token);
		assert.equal(hook.status, 200);
		const hookPath = new URL(hook.body.url).pathname;

		const payload = JSON.stringify({ action: 'opened', number: 7 });
		const sent = await b.call('POST', hookPath, payload, undefined, { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': 'd-1' });
		assert.equal(sent.status, 202, JSON.stringify(sent.body));
		const again = await a.call('POST', hookPath, payload, undefined, { 'content-type': 'application/json', 'x-github-delivery': 'd-1' });
		assert.equal(again.body.duplicate, true);
		assert.equal((await a.call('POST', '/h/unknown-token', payload)).status, 404);

		const held = await a.call('GET', '/api/deliveries?status=held', undefined, token);
		assert.deepEqual(held.body.deliveries.map(delivery => delivery.id), [sent.body.id]);
		const claimed = await a.call('POST', `/api/deliveries/${sent.body.id}/claim`, {}, token);
		assert.equal(claimed.body.status, 'delivered');
		assert.equal(claimed.body.body, payload);
		assert.equal(claimed.body.headers['x-github-event'], 'pull_request');
		const acked = await b.call('POST', `/api/deliveries/${sent.body.id}/ack`, { status: 'ran', threadId: 't1' }, token);
		assert.equal(acked.body.status, 'ran');
		const copy = await a.call('POST', `/api/deliveries/${sent.body.id}/redeliver`, {}, token);
		assert.equal(copy.body.status, 'held');
		assert.equal((await b.call('GET', `/api/deliveries/${copy.body.id}`, undefined, token)).body.body, payload);

		assert.equal((await b.call('DELETE', '/api/hooks/github-main', undefined, token)).status, 200);
		assert.equal((await a.call('POST', hookPath, payload)).status, 404);
		assert.equal((await a.call('GET', '/api/hooks', undefined, token)).body.hooks.length, 0);
	});

	test('events: a long poll and an event stream on one instance see what the other writes', async () => {
		const { a, b } = await pair(database('events'));
		const token = await pairClient(a);
		const start = (await b.call('GET', `/api/events/poll?after=${Number.MAX_SAFE_INTEGER}&timeout=0`, undefined, token)).body.seq;
		assert.ok(start > 0);

		const waiting = b.call('GET', `/api/events/poll?after=${start}&timeout=10`, undefined, token);
		await new Promise(resolve => setTimeout(resolve, 120));
		await a.call('PUT', '/api/hooks/first-hook', { name: 'One' }, token);
		const polled = await waiting;
		assert.equal(polled.body.events[0].type, 'hook');
		assert.equal(polled.body.events[0].id, 'first-hook');
		assert.equal(polled.body.events[0].seq, start + 1);
		assert.equal(polled.body.seq, start + 1);

		const began = Date.now();
		const idle = await b.call('GET', `/api/events/poll?after=${polled.body.seq}&timeout=1`, undefined, token);
		assert.deepEqual(idle.body.events, []);
		assert.ok(Date.now() - began >= 900);

		// The stream replays what the cursor missed, then follows the other instance, then ends at its time limit.
		const short = await instance(database('events'), { streamMaxMs: 700 });
		const response = await dispatch(short.handler.serve, { url: `/api/events?after=${start}`, headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } });
		assert.equal(response.status, 200);
		assert.match(response.headers.get('content-type'), /text\/event-stream/);
		setTimeout(() => void a.call('PUT', '/api/hooks/second-hook', { name: 'Two' }, token), 150);
		const text = await response.text();
		const ids = [...text.matchAll(/^data: (.*)$/gm)].map(match => JSON.parse(match[1])).filter(event => event.type === 'hook').map(event => event.id);
		assert.deepEqual(ids, ['first-hook', 'second-hook']);
		assert.ok(Date.now() - began < 10_000);

		assert.equal((await b.call('GET', '/api/events/poll?after=0&timeout=0', undefined, token)).body.events.length, polled.body.seq + 1);
	});

	test('a cursor older than the kept events gets a resync', async () => {
		const { a, b } = await pair(database('resync'));
		const token = await pairClient(a);
		await a.handler.relay.store.client.execute('DELETE FROM events WHERE seq <= 1');
		await a.call('PUT', '/api/hooks/some-hook', {}, token);
		const polled = await b.call('GET', '/api/events/poll?after=0&timeout=0', undefined, token);
		assert.equal(polled.body.events[0].type, 'resync');
		assert.equal(polled.body.events[0].seq, polled.body.seq);
	});

	test('blobs are stored in the database in chunks, read back on another instance, and limited', async () => {
		const { a, b } = await pair(database('blobs'));
		const token = await pairClient(a);
		const bytes = crypto.randomBytes(2_600_000);
		const put = await a.call('PUT', '/api/blobs?kind=source-bundle', bytes, token);
		assert.equal(put.status, 200, JSON.stringify(put.body));
		assert.equal(put.body.size, bytes.length);
		assert.equal(put.body.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
		const rows = await a.handler.relay.store.client.execute({ sql: 'SELECT COUNT(*) AS count FROM chunks WHERE path = ?', args: [`blobs/${put.body.id}`] });
		assert.equal(Number(rows.rows[0].count), 3);

		const got = await dispatch(b.handler.serve, { url: `/api/blobs/${put.body.id}`, headers: { authorization: `Bearer ${token}` } });
		assert.equal(got.status, 200);
		assert.equal(got.headers.get('x-sha256'), put.body.sha256);
		assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes));

		const empty = await a.call('PUT', '/api/blobs', Buffer.alloc(0), token);
		assert.equal(empty.body.size, 0);
		assert.equal((await (await dispatch(b.handler.serve, { url: `/api/blobs/${empty.body.id}`, headers: { authorization: `Bearer ${token}` } })).arrayBuffer()).byteLength, 0);

		const big = await a.call('PUT', '/api/blobs', Buffer.alloc(4 * 1024 * 1024 + 1), token);
		assert.equal(big.status, 413);
		assert.match(big.body.error, /Blobs are limited to 4194304 bytes/);
		assert.equal((await b.call('GET', '/api/blobs/blob_missing00000', undefined, token)).status, 404);
	});

	test('tasks: a runner waiting on one instance claims a task made on the other; log and result are shared', async () => {
		const { a, b } = await pair(database('tasks'));
		const token = await pairClient(a);
		const runner = await enrollRunner(b, 'box');
		const machines = await a.call('GET', '/api/machines', undefined, token);
		assert.deepEqual(machines.body.machines.map(machine => [machine.name, machine.online]), [['box', true]]);

		const idle = await b.call('POST', '/api/runner/claim?wait=0', { agents: { claude: true } }, runner.token);
		assert.equal(idle.body.task, null);
		assert.equal((await a.call('POST', '/api/runner/claim?wait=0', {}, token)).status, 403);

		const began = Date.now();
		const waiting = b.call('POST', '/api/runner/claim?wait=20', { agents: { claude: true } }, runner.token);
		await new Promise(resolve => setTimeout(resolve, 150));
		const created = await a.call('POST', '/api/tasks', { prompt: 'Fix the bug', source: { repoUrl: 'https://example.com/repo.git' } }, token);
		assert.equal(created.status, 200, JSON.stringify(created.body));
		const claim = await waiting;
		assert.equal(claim.body.task.id, created.body.id);
		assert.equal(claim.body.task.status, 'claimed');
		assert.ok(Date.now() - began < 5000);
		// Claimed once: a second runner on the other instance gets nothing.
		const other = await enrollRunner(a, 'box-2');
		assert.equal((await a.call('POST', '/api/runner/claim?wait=0', { agents: { claude: true } }, other.token)).body.task, null);

		const id = created.body.id;
		const progress = await a.call('POST', `/api/runner/tasks/${id}/events`, { events: [{ t: 'status', status: 'running' }, { t: 'message', text: 'Looking at it' }, { t: 'log', text: 'line 1' }] }, runner.token);
		assert.deepEqual(progress.body, { cancel: false });
		await b.call('POST', `/api/runner/tasks/${id}/events`, { events: [{ t: 'log', text: 'line 2' }] }, runner.token);
		assert.equal((await a.call('POST', `/api/runner/tasks/${id}/events`, { events: [] }, other.token)).status, 409);
		const log = await b.call('GET', `/api/tasks/${id}/log`, undefined, token);
		assert.deepEqual(log.body.lines.map(line => line.i), [1, 2, 3, 4]);
		assert.equal(log.body.lines.at(-1).text, 'line 2');
		assert.equal((await a.call('GET', `/api/tasks/${id}/log?after=3`, undefined, token)).body.lines.length, 1);

		assert.equal((await b.call('POST', `/api/tasks/${id}/cancel`, {}, token)).body.cancelRequested, true);
		assert.deepEqual((await a.call('POST', '/api/heartbeat', { name: 'box' }, runner.token)).body.cancel, [id]);
		const done = await a.call('POST', `/api/runner/tasks/${id}/complete`, { status: 'succeeded', result: { branch: 'volt/fix', summary: 'Fixed.' } }, runner.token);
		assert.equal(done.body.status, 'succeeded');
		const task = await b.call('GET', `/api/tasks/${id}`, undefined, token);
		assert.equal(task.body.result.summary, 'Fixed.');
		assert.equal(task.body.lastMessage, 'Looking at it');
		assert.equal((await a.call('DELETE', `/api/tasks/${id}`, undefined, token)).status, 200);
		assert.equal((await b.call('GET', '/api/tasks', undefined, token)).body.tasks.length, 0);
	});

	test('a waiting claim answers null within the capped wait', async () => {
		const quick = await instance(database('claim-cap'), { maxWaitMs: 1000 });
		const runner = await enrollRunner(quick, 'box');
		const began = Date.now();
		const claim = await quick.call('POST', '/api/runner/claim?wait=25', { agents: { claude: true } }, runner.token);
		assert.equal(claim.body.task, null);
		assert.ok(Date.now() - began >= 900 && Date.now() - began < 4000, `${Date.now() - began} ms`);
	});

	test('writes racing on two instances all land, and event numbers stay unique and in order', async () => {
		const { a, b } = await pair(database('race'));
		const token = await pairClient(a);
		const results = await Promise.all(Array.from({ length: 24 }, (_, i) => (i % 2 ? a : b).call('PUT', `/api/hooks/hook-${String(i).padStart(2, '0')}`, { name: `Hook ${i}` }, token)));
		assert.deepEqual(results.map(result => result.status), Array(24).fill(200));
		assert.equal(new Set(results.map(result => result.body.url)).size, 24);
		for (const relay of [a, b]) {
			const hooks = await relay.call('GET', '/api/hooks', undefined, token);
			assert.equal(hooks.body.hooks.length, 24);
		}
		const events = (await a.call('GET', '/api/events/poll?after=0&timeout=0', undefined, token)).body;
		const seqs = events.events.map(event => event.seq);
		assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, i) => i + 1));
		assert.equal(events.seq, seqs.length);
		assert.equal(events.events.filter(event => event.type === 'hook').length, 24);
	});

	test('the runner bundle and the status page are served without a disk', async () => {
		const relay = await instance(database('public'));
		const bundle = await relay.call('GET', '/runner.json');
		assert.equal(bundle.status, 200);
		assert.match(bundle.body.files['bin/volt-runner.mjs'], /volt-runner/);
		assert.ok(bundle.body.files['src/runner/runner.mjs'].length > 1000);
		const page = await relay.call('GET', '/');
		assert.equal(page.status, 200);
		assert.match(page.body, /Volt Relay/);
		assert.equal((await relay.call('GET', '/nope')).status, 404);
		assert.equal((await relay.call('POST', '/api/tasks', 'not json', ADMIN)).status, 400);
	});

	test('the Vercel entry routes the rewritten path and takes its settings from the environment', async () => {
		process.env.TURSO_DATABASE_URL = database('vercel');
		process.env.VOLT_RELAY_PUBLIC_URL = 'https://relay.example.com/';
		process.env.VOLT_RELAY_MAX_WAIT_SEC = '1';
		const { default: entry } = await import('../api/index.mjs');
		const call = caller(entry);
		const health = await call('GET', '/api/index?__path=/healthz');
		assert.equal(health.status, 200, JSON.stringify(health.body));
		assert.equal(health.body.publicUrl, 'https://relay.example.com');
		const pairing = await call('POST', '/api/index?__path=/api/pairings', { kind: 'client' }, ADMIN);
		assert.equal(pairing.body.link, `https://relay.example.com/#pair=${pairing.body.code}`);
		const paired = await call('POST', '/api/pair', { code: pairing.body.code, name: 'Volt' });
		const polled = await call('GET', '/api/index?__path=/api/events/poll&after=0&timeout=0', undefined, paired.body.token);
		assert.equal(polled.status, 200);
		assert.ok(polled.body.events.some(event => event.type === 'device'));
		const began = Date.now();
		assert.deepEqual((await call('GET', `/api/events/poll?after=${polled.body.seq}&timeout=30`, undefined, paired.body.token)).body.events, []);
		assert.ok(Date.now() - began < 4000);
		assert.equal((await call('GET', '/api/index?__path=/runner.json')).status, 200);
	});
});
