/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Signaling over HTTP long polling (what getvolt.dev runs, since its functions cannot hold a
// WebSocket): the control plane's four routes, then the desktop's bridge and a browser's client
// pairing and connecting through them, with the control plane under a base path (`/p2p`).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { b64u } from '../src/shared/bytes.mjs';
import { controlPlaneProof, sign } from '../src/shared/identity.mjs';
import { cleanupRtc } from '../src/peer/bridge.mjs';
import { asAccount } from './fakeGoogle.mjs';
import { startMockAgent } from './mockAgent.mjs';
import { ready, startPrefixProxy, startWorld, waitFor } from './p2pSupport.mjs';
import { account, Browser, connectSignal, Desktop, newDevice, registerDevice, startPlane } from './support.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'volt-peer.mjs');

after(async () => {
	await new Promise(resolve => setTimeout(resolve, 500));
	cleanupRtc();
});

/** Opens HTTP signaling for a device: challenge, signature, token. */
async function openSignal(client, device) {
	const challenge = await client.post('/api/signal/challenge', { deviceId: device.id });
	assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
	const sig = b64u(await sign(device.keys.privateKey, controlPlaneProof('signal', device.id, challenge.body.nonce)));
	return client.post('/api/signal/open', { deviceId: device.id, nonce: challenge.body.nonce, sig });
}

function poll(url, token, after = 0, wait = 0) {
	return fetch(`${url}/api/signal/poll?after=${after}&wait=${wait}`, { headers: { 'X-Volt-Signal': token } }).then(async res => ({ status: res.status, body: await res.json() }));
}

function send(url, token, messages) {
	return fetch(`${url}/api/signal/send`, { method: 'POST', headers: { 'X-Volt-Signal': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }) }).then(async res => ({ status: res.status, body: await res.json() }));
}

describe('HTTP signaling on the control plane', () => {
	let ctx, ada, adaDesktop, bob, phone, desktopDevice, bobPhone;
	before(async () => {
		ctx = await startPlane({ signal: 'http' });
		ada = new Browser(ctx.url);
		await ada.signIn(account('ada@example.com'));
		adaDesktop = new Desktop(ctx.url);
		await adaDesktop.signIn(account('ada@example.com'));
		bob = new Browser(ctx.url);
		await bob.signIn(account('bob@example.com'));
		phone = await newDevice();
		desktopDevice = await newDevice();
		bobPhone = await newDevice();
		await registerDevice(ada, phone, { kind: 'phone' });
		await registerDevice(adaDesktop, desktopDevice);
		await registerDevice(bob, bobPhone, { kind: 'phone' });
	});
	after(() => ctx.plane.stop());

	test('the configuration names the transport and the page pairing links open', async () => {
		const config = await (await fetch(`${ctx.url}/api/config`)).json();
		assert.equal(config.signal, 'http');
		assert.equal(config.pairUrl, `${ctx.url}/pair`);
		const plain = await startPlane();
		try {
			const other = await (await fetch(`${plain.url}/api/config`)).json();
			assert.equal(other.signal, 'ws', 'the WebSocket stays the default');
		} finally {
			await plain.plane.stop();
		}
		const pairing = await adaDesktop.post('/api/pairings');
		assert.equal(pairing.body.pairUrl, `${ctx.url}/pair`);
	});

	test('opening takes the account, the device\'s own key and a fresh nonce', async () => {
		assert.equal((await fetch(`${ctx.url}/api/signal/challenge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId: phone.id }) })).status, 401, 'signed out');
		assert.equal((await ada.post('/api/signal/challenge', { deviceId: phone.id }, { Origin: 'https://evil.example' })).body.error, 'bad_origin');
		assert.equal((await bob.post('/api/signal/challenge', { deviceId: phone.id })).status, 401, 'not Bob\'s device');
		const { body } = await ada.post('/api/signal/challenge', { deviceId: phone.id });
		const forged = b64u(await sign(bobPhone.keys.privateKey, controlPlaneProof('signal', phone.id, body.nonce)));
		assert.equal((await ada.post('/api/signal/open', { deviceId: phone.id, nonce: body.nonce, sig: forged })).body.error, 'bad_signature');
		const sig = b64u(await sign(phone.keys.privateKey, controlPlaneProof('signal', phone.id, body.nonce)));
		assert.equal((await ada.post('/api/signal/open', { deviceId: phone.id, nonce: body.nonce, sig })).body.error, 'bad_challenge', 'a nonce is used once');
		const opened = await openSignal(ada, phone);
		assert.equal(opened.status, 200);
		assert.match(opened.body.token, /^[A-Za-z0-9_-]{43}$/);
		assert.ok(opened.body.expiresAt > Date.now() + 11 * 3600_000);
		assert.deepEqual(opened.body.online, []);
		assert.equal((await poll(ctx.url, 'not-a-token')).status, 401);
	});

	test('passes messages between two devices of one account, in order, and tells who is online', async () => {
		const phoneToken = (await openSignal(ada, phone)).body.token;
		const desktopOpened = await openSignal(adaDesktop, desktopDevice);
		assert.deepEqual(desktopOpened.body.online, [phone.id], 'the phone polled, or opened, moments ago');
		const desktopToken = desktopOpened.body.token;
		// The desktop waits; the phone's offer wakes it at once.
		const started = Date.now();
		const waiting = poll(ctx.url, desktopToken, 0, 10);
		await new Promise(resolve => setTimeout(resolve, 100));
		const sent = await send(ctx.url, phoneToken, [
			{ to: desktopDevice.id, sid: 'session-0001', data: { type: 'offer', sdp: 'v=0' } },
			{ to: desktopDevice.id, sid: 'session-0001', data: { type: 'candidate', candidate: 'a', mid: '0' } },
		]);
		assert.deepEqual(sent.body.results, [{ ok: true }, { ok: true }]);
		const got = await waiting;
		assert.ok(Date.now() - started < 3000, 'the wait ended when the message came');
		assert.deepEqual(got.body.messages, [
			{ t: 'signal', from: phone.id, sid: 'session-0001', data: { type: 'offer', sdp: 'v=0' } },
			{ t: 'signal', from: phone.id, sid: 'session-0001', data: { type: 'candidate', candidate: 'a', mid: '0' } },
		]);
		assert.ok(got.body.online.includes(phone.id));
		// What was seen is acknowledged by the next poll, and gone.
		const next = await poll(ctx.url, desktopToken, got.body.cursor);
		assert.deepEqual(next.body.messages, []);
		assert.equal(next.body.cursor, got.body.cursor);
		assert.deepEqual((await poll(ctx.url, desktopToken, 0)).body.messages, [], 'acknowledged messages are deleted');
		const listed = (await ada.get('/api/devices')).body.devices.find(d => d.id === desktopDevice.id);
		assert.equal(listed.online, true);
	});

	test('the same "unavailable" for a device of another account, an offline one and an unknown id', async () => {
		const bobToken = (await openSignal(bob, bobPhone)).body.token;
		const phoneToken = (await openSignal(ada, phone)).body.token;
		const offline = await newDevice();
		await registerDevice(ada, offline, { kind: 'phone' });
		const { body } = await send(ctx.url, bobToken, [
			{ to: desktopDevice.id, sid: 'session-0002', data: { type: 'offer', sdp: 'v=0' } },
		]);
		assert.deepEqual(body.results, [{ ok: false, code: 'unavailable' }]);
		const mine = await send(ctx.url, phoneToken, [
			{ to: offline.id, sid: 'session-0003', data: { type: 'offer', sdp: 'v=0' } },
			{ to: 'AAAAAAAAAAAAAAAAAAAAAA', sid: 'session-0003', data: { type: 'offer', sdp: 'v=0' } },
		]);
		assert.deepEqual(mine.body.results, [{ ok: false, code: 'unavailable' }, { ok: false, code: 'unavailable' }]);
	});

	test('refuses malformed batches', async () => {
		const token = (await openSignal(ada, phone)).body.token;
		assert.equal((await send(ctx.url, token, [])).status, 400);
		assert.equal((await send(ctx.url, token, Array.from({ length: 65 }, () => ({ to: desktopDevice.id, sid: 'session-0004', data: { type: 'candidate' } })))).status, 400);
		assert.equal((await send(ctx.url, token, [{ to: desktopDevice.id, sid: 'bad sid!', data: { type: 'offer' } }])).status, 400);
		assert.equal((await send(ctx.url, token, [{ to: desktopDevice.id, sid: 'session-0005', data: { sdp: 'x'.repeat(17 * 1024) } }])).status, 413);
	});

	test('opening again replaces the older token', async () => {
		const first = (await openSignal(ada, phone)).body.token;
		const second = (await openSignal(ada, phone)).body.token;
		assert.equal((await poll(ctx.url, first)).status, 401);
		assert.equal((await poll(ctx.url, second)).status, 200);
	});

	test('reaches WebSocket devices and is reached by them', async () => {
		const phoneToken = (await openSignal(ada, phone)).body.token;
		const desktop = await connectSignal(ctx.url, { token: adaDesktop.token }, desktopDevice);
		assert.ok(desktop.welcome.online.includes(phone.id), 'the socket\'s welcome counts HTTP devices online');
		assert.deepEqual((await send(ctx.url, phoneToken, [{ to: desktopDevice.id, sid: 'session-0006', data: { type: 'offer', sdp: 'v=0' } }])).body.results, [{ ok: true }]);
		assert.deepEqual(await desktop.next('signal'), { t: 'signal', from: phone.id, sid: 'session-0006', data: { type: 'offer', sdp: 'v=0' } });
		const before = (await poll(ctx.url, phoneToken)).body.cursor;
		desktop.ws.send(JSON.stringify({ t: 'signal', to: phone.id, sid: 'session-0006', data: { type: 'answer', sdp: 'v=0' } }));
		const got = await poll(ctx.url, phoneToken, before, 5);
		assert.deepEqual(got.body.messages, [{ t: 'signal', from: desktopDevice.id, sid: 'session-0006', data: { type: 'answer', sdp: 'v=0' } }]);
		desktop.ws.close();
	});

	test('a claimed ticket is told to the desktop, and a removed device is refused and told to the others', async () => {
		const desktopToken = (await openSignal(adaDesktop, desktopDevice)).body.token;
		const pairing = await adaDesktop.post('/api/pairings');
		assert.equal((await ada.post(`/api/pairings/${pairing.body.pairId}/claim`, { deviceId: phone.id })).body.online, true);
		const claimed = await poll(ctx.url, desktopToken, 0, 2);
		assert.ok(claimed.body.messages.some(m => m.t === 'pairing-claimed' && m.pairId === pairing.body.pairId && m.deviceId === phone.id));
		const tablet = await newDevice();
		await registerDevice(ada, tablet, { kind: 'tablet' });
		const tabletToken = (await openSignal(ada, tablet)).body.token;
		const waiting = poll(ctx.url, tabletToken, 0, 10);
		await new Promise(resolve => setTimeout(resolve, 100));
		assert.equal((await ada.delete(`/api/devices/${tablet.id}`)).status, 200);
		const refused = await waiting;
		assert.equal(refused.status, 403);
		assert.equal(refused.body.error, 'device_revoked');
		const told = await poll(ctx.url, desktopToken, claimed.body.cursor, 2);
		assert.ok(told.body.messages.some(m => m.t === 'revoked' && m.deviceId === tablet.id));
		assert.equal((await ada.post('/api/signal/challenge', { deviceId: tablet.id })).body.error, 'device_revoked');
	});

	test('a desktop that signs out loses its signal token', async () => {
		const desktopToken = (await openSignal(adaDesktop, desktopDevice)).body.token;
		assert.equal((await adaDesktop.post('/api/auth/logout')).status, 200);
		assert.equal((await poll(ctx.url, desktopToken)).status, 401);
	});
});

describe('the bridge and a browser over HTTP signaling, under a base path', () => {
	let world, phone, link;
	before(async () => { world = await startWorld({ plane: { signal: 'http' }, basePath: '/p2p' }); });
	after(() => world.stop());

	test('the bridge signals over HTTP and reports the account', () => {
		assert.equal(world.bridge.signalMode, 'http');
		assert.equal(world.bridge.signalState, 'online');
		const status = world.bridge.status();
		assert.equal(status.transport, 'http');
		assert.deepEqual(status.account, { url: `${world.base}`, email: 'ada@example.com', name: 'Ada', image: null });
		assert.match(world.base, /\/p2p$/);
	});

	test('a device pairs and connects, and nothing goes over the WebSocket hub', async () => {
		const pairing = await world.bridge.createPairing();
		assert.ok(pairing.link.startsWith(`${world.url}/pair#v=1&d=${world.bridge.identity.id}&`), pairing.link);
		phone = await world.device();
		let sends = 0;
		let messages = 0;
		const inner = phone.signal.options.fetch;
		phone.signal.options.fetch = (url, init) => {
			if (url.endsWith('/api/signal/send')) {
				sends++;
				messages += JSON.parse(init.body).messages.length;
			}
			return inner(url, init);
		};
		assert.equal((await phone.claim(pairing.link)).status, 200);
		link = await ready(phone.link(pairing.link));
		assert.equal(phone.signal.transport, 'http');
		assert.equal(link.desktopName, 'Ada\'s Mac');
		assert.ok(phone.grant?.token);
		assert.equal((await link.fetch('/api/echo', { headers: { authorization: `Bearer ${phone.grant.token}` } })).status, 200);
		assert.equal(world.plane.hub.snapshot().relayedMessages, 0, 'the WebSocket hub carried nothing');
		assert.ok(world.plane.httpSignal.stats.relayedMessages >= 2);
		assert.ok(sends >= 1 && sends <= messages);
		// Candidates that trickle within ~100 ms of each other go in one request.
		const [sendsBefore, messagesBefore] = [sends, messages];
		for (let i = 0; i < 3; i++) {
			assert.equal(phone.signal.send(world.bridge.identity.id, 'batch-test-0001', { type: 'candidate', candidate: `candidate:${i} 1 udp 1 192.0.2.1 9 typ host`, mid: '0' }), true);
		}
		// (The connection's own last candidates may still be waiting: they go in the same request.)
		await waitFor(() => messages >= messagesBefore + 3 && phone.signal.outbox.length === 0, 'the candidates to be sent');
		assert.equal(sends, sendsBefore + 1, 'the candidates went in one request');
	});

	test('presence comes from the polls: the device sees the computer online', async () => {
		await waitFor(() => phone.signal.online.has(world.bridge.identity.id), 'the computer to be online for the device');
		const listed = (await world.owner.get('/api/devices')).body.devices.find(d => d.id === world.bridge.identity.id);
		assert.equal(listed.online, true);
	});

	test('a dropped connection comes back through HTTP signaling', async () => {
		// The link reconnects at once: what it went through is kept, so the drop is seen however soon it is over.
		const states = [];
		const off = link.onState(state => states.push(state));
		[...world.bridge.sessions.values()][0].close('test', 'dropped for the test');
		await waitFor(() => states.includes('waiting'), 'the link to notice the drop');
		off();
		await waitFor(() => link.state === 'ready' && link.connects === 2, 'the link to reconnect', 20_000);
	});

	test('removing the device at the account ends its signaling and its session', async () => {
		assert.equal((await world.owner.delete(`/api/devices/${phone.identity.id}`)).status, 200);
		await waitFor(() => phone.signal.state === 'revoked', 'the device\'s signaling to be refused');
		await waitFor(() => !!world.state.device(phone.identity.id)?.revokedAt, 'the bridge to hear of it');
		await waitFor(() => link.state !== 'ready', 'the session to close');
	});

	test('the computer signed out at the account: the bridge stops as signed out', async () => {
		const signedOut = new Promise(resolve => world.bridge.once('signed-out', resolve));
		assert.equal((await world.desktop.post('/api/auth/logout')).status, 200);
		await signedOut;
		assert.equal(world.bridge.signalState, 'signed-out');
	});
});

/** Runs volt-peer; `onStderr` sees what it tells a person. */
function runCli(args, { onStderr, env } = {}) {
	const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
	let stdout = '';
	let stderr = '';
	child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
	child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; onStderr?.(stderr); });
	const done = new Promise(resolve => child.on('close', code => resolve({ code, stdout, stderr })));
	return { child, done, get stdout() { return stdout; } };
}

describe('volt-peer with a control plane under a base path', () => {
	let ctx, proxy, agent, dir, userData, state, base;
	before(async () => {
		ctx = await startPlane({ signal: 'http' });
		proxy = await startPrefixProxy(ctx.url, '/p2p');
		base = `${proxy.url}/p2p`;
		agent = await startMockAgent();
		dir = mkdtempSync(join(tmpdir(), 'volt-peer-cli-'));
		userData = join(dir, 'profile');
		state = join(dir, 'peer');
		// Where Volt's agent server of a profile says it listens.
		mkdirSync(join(userData, 'agentServer'), { recursive: true });
		writeFileSync(join(userData, 'agentServer', 'runtime.json'), JSON.stringify({ port: agent.port }));
		writeFileSync(join(userData, 'agentServer', 'token'), agent.token);
	});
	after(async () => {
		await agent.stop();
		await proxy.stop();
		await ctx.plane.stop();
		rmSync(dir, { recursive: true, force: true });
	});

	test('whoami before signing in', async () => {
		const { code, stdout } = await runCli(['whoami', '--state', state, '--json']).done;
		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(stdout), { account: null });
	});

	test('login --json signs in through the browser and prints the account', async () => {
		let started;
		const startLink = new Promise(resolve => { started = resolve; });
		const run = runCli(['login', '--url', base, '--state', state, '--json', '--no-browser'], {
			onStderr: text => {
				const match = /(http:\/\/\S+\/api\/auth\/google\/start\?\S+)/.exec(text);
				if (match) {
					started(match[1]);
				}
			},
		});
		const start = await startLink;
		assert.ok(start.startsWith(`${base}/api/auth/google/start?client=desktop&`), start);
		// The browser's part: the site, Google as Ada, the site's callback, then the computer's loopback.
		const first = await fetch(start, { redirect: 'manual' });
		const flowCookie = first.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
		const provider = new URL(first.headers.get('location'));
		provider.searchParams.set('as', asAccount(account('ada@example.com', { name: 'Ada' })));
		const back = await fetch(provider, { redirect: 'manual' });
		const callback = new URL(back.headers.get('location'));
		const done = await fetch(`${ctx.url}${callback.pathname}${callback.search}`, { redirect: 'manual', headers: { Cookie: flowCookie } });
		const loopback = done.headers.get('location');
		assert.match(loopback, /^http:\/\/127\.0\.0\.1:\d+\/callback\?code=/);
		assert.equal((await fetch(loopback)).status, 200);
		const { code, stdout } = await run.done;
		assert.equal(code, 0);
		const printed = JSON.parse(stdout);
		assert.equal(printed.user.email, 'ada@example.com');
		assert.equal(printed.user.name, 'Ada');
		assert.ok('image' in printed.user);
		assert.ok(printed.expiresAt > Date.now());
		const who = JSON.parse((await runCli(['whoami', '--state', state, '--json']).done).stdout);
		assert.deepEqual({ ...who.account, expiresAt: undefined }, { url: base, email: 'ada@example.com', name: 'Ada', image: null, expiresAt: undefined });
	});

	test('serve signals over HTTP; status and pair answer with the account and the pairing page', async () => {
		const serve = runCli(['serve', '--user-data-dir', userData, '--state', state, '--name', 'Ada\'s Mac', '--json']);
		try {
			await waitFor(() => serve.stdout.split('\n').some(line => line.includes('"signal-state"') && line.includes('"online"')), 'the bridge to be online', 20_000);
			const status = JSON.parse((await runCli(['status', '--state', state, '--json']).done).stdout);
			assert.deepEqual(status.account, { url: base, email: 'ada@example.com', name: 'Ada', image: null });
			assert.equal(status.transport, 'http');
			assert.equal(status.signaling, 'online');
			assert.equal(status.name, 'Ada\'s Mac');
			const pairing = JSON.parse((await runCli(['pair', '--state', state, '--json']).done).stdout);
			assert.ok(pairing.link.startsWith(`${ctx.url}/pair#v=1&d=${status.deviceId}&`), pairing.link);
			assert.match(pairing.pairId, /^[A-Za-z0-9_-]{24}$/);
		} finally {
			serve.child.kill('SIGTERM');
			await serve.done;
		}
	});
});
