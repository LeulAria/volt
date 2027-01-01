/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A connection that drops: how soon it is made again, what wakes it early, what becomes of the
// requests that were on it, and the one thing the page says meanwhile. The link and the signaling
// client run here as they do in the browser, against a stand-in computer and a stand-in control
// plane in this process (no sockets), so a drop can be staged to the millisecond.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PeerLink } from '../src/client/link.mjs';
import { FINAL_CODES, linkStatus, RECONNECT_MAX_MS, reconnectDelay, STATUS_BAR_AFTER_MS, STATUS_PILL_AFTER_MS, STATUS_STEPS_MS, TRY_NOW_AFTER_MS, watchWake } from '../src/client/reconnect.mjs';
import { SignalClient } from '../src/client/signal.mjs';
import { tunnelFetch } from '../src/client/tunnel.mjs';
import { b64u, randomBytes, unb64u } from '../src/shared/bytes.mjs';
import { desktopSigned, NONCE_BYTES, sdpFingerprint, transcriptHash } from '../src/shared/handshake.mjs';
import { deviceIdOf, exportPublicKey, generateIdentity, sign } from '../src/shared/identity.mjs';
import { Mux } from '../src/shared/mux.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, timeoutMs = 4_000) {
	const started = performance.now();
	while (!check()) {
		if (performance.now() - started > timeoutMs) {
			assert.fail(`timed out waiting for ${what}`);
		}
		await sleep(5);
	}
}

async function newDevice() {
	const keys = await generateIdentity(true);
	const raw = await exportPublicKey(keys.publicKey);
	return { keys, raw, id: await deviceIdOf(raw), publicKey: b64u(raw) };
}

//#region The waits

describe('the waits between attempts', () => {
	test('at once, then 250 ms, 1 s, 2 s, 4 s, 8 s, and 15 s from there on', () => {
		const middle = () => 0.5;
		assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 40].map(attempt => reconnectDelay(attempt, middle)), [0, 250, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
	});

	test('the first attempt after a drop never waits, whatever the jitter', () => {
		for (const random of [() => 0, () => 0.5, () => 0.999]) {
			assert.equal(reconnectDelay(0, random), 0);
		}
	});

	test('jitter moves a wait by a fifth at most, and never past the cap', () => {
		assert.equal(reconnectDelay(2, () => 0), 800);
		assert.equal(reconnectDelay(2, () => 1), 1_200);
		assert.equal(reconnectDelay(6, () => 0), 12_000);
		assert.equal(reconnectDelay(6, () => 1), RECONNECT_MAX_MS);
		for (let attempt = 0; attempt < 30; attempt++) {
			const delay = reconnectDelay(attempt);
			assert.ok(delay >= 0 && delay <= RECONNECT_MAX_MS, `attempt ${attempt} waits ${delay} ms`);
		}
	});

	test('the first five seconds after a drop hold four attempts', () => {
		let at = 0;
		const times = [];
		for (let attempt = 0; at <= 5_000; attempt++) {
			at += reconnectDelay(attempt, () => 0.5);
			times.push(at);
		}
		assert.deepEqual(times.filter(time => time <= 5_000), [0, 250, 1_250, 3_250]);
	});

	test('a nonsense attempt number waits the longest, never forever', () => {
		assert.equal(reconnectDelay(Number.NaN, () => 0.5), RECONNECT_MAX_MS);
		assert.equal(reconnectDelay(-3, () => 0.5), 0);
	});
});

//#endregion

//#region What wakes a connection

function fakeWindow() {
	const win = new EventTarget();
	win.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	win.navigator = { connection: new EventTarget() };
	return win;
}

describe('what wakes a connection early', () => {
	test('the network coming back, the tab looked at again, a thawed page, the back/forward cache, another network', () => {
		const win = fakeWindow();
		const reasons = [];
		const stop = watchWake(reason => reasons.push(reason), win);

		win.dispatchEvent(new Event('online'));
		win.document.dispatchEvent(new Event('visibilitychange'));
		win.document.dispatchEvent(new Event('resume'));
		win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
		win.navigator.connection.dispatchEvent(new Event('change'));
		assert.deepEqual(reasons, ['online', 'visible', 'resume', 'pageshow', 'network']);

		stop();
		win.dispatchEvent(new Event('online'));
		win.document.dispatchEvent(new Event('visibilitychange'));
		win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
		win.navigator.connection.dispatchEvent(new Event('change'));
		assert.equal(reasons.length, 5, 'nothing after it was stopped');
	});

	test('a tab going to the background wakes nothing, and neither does a first load', () => {
		const win = fakeWindow();
		const reasons = [];
		watchWake(reason => reasons.push(reason), win);
		win.document.visibilityState = 'hidden';
		win.document.dispatchEvent(new Event('visibilitychange'));
		win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
		win.dispatchEvent(new Event('offline'));
		assert.deepEqual(reasons, []);
	});

	test('a browser without the network information API, or no page at all, is fine', () => {
		const win = new EventTarget();
		win.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
		const reasons = [];
		watchWake(reason => reasons.push(reason), win)();
		watchWake(reason => reasons.push(reason), {})();
		assert.deepEqual(reasons, []);
	});
});

//#endregion

//#region One status

describe('the one thing the page says about the connection', () => {
	const STATES = ['idle', 'connecting', 'handshake', 'ready', 'waiting', 'failed', 'closed'];
	const CODES = [undefined, 'disconnected', 'timeout', 'offline', 'signal_offline', 'rate_limited', ...FINAL_CODES];
	const TIMES = [0, STATUS_BAR_AFTER_MS - 1, STATUS_BAR_AFTER_MS, STATUS_PILL_AFTER_MS - 1, STATUS_PILL_AFTER_MS, TRY_NOW_AFTER_MS - 1, TRY_NOW_AFTER_MS, 60_000];

	test('never a card and a status together, in any state', () => {
		for (const state of STATES) {
			for (const errorCode of CODES) {
				for (const online of [true, false]) {
					for (const downForMs of TIMES) {
						const status = linkStatus({ state, errorCode, errorMessage: errorCode && `(${errorCode})`, online, downForMs, name: 'Work Mac' });
						const where = `${state}/${errorCode}/${online ? 'online' : 'offline'}/${downForMs}`;
						assert.ok(['none', 'status', 'card'].includes(status.surface), where);
						// One surface, and only its own fields: a card has no line or "Try now", a status has no card text or buttons.
						if (status.surface === 'card') {
							assert.equal(state, 'failed', where);
							assert.deepEqual(Object.keys(status).sort(), ['retry', 'surface', 'text'], where);
						} else if (status.surface === 'status') {
							assert.notEqual(state, 'failed', where);
							assert.deepEqual(Object.keys(status).sort(), ['pill', 'surface', 'text', 'tryNow'], where);
							assert.ok(status.text, where);
						} else {
							assert.deepEqual(status, { surface: 'none' }, where);
						}
					}
				}
			}
		}
	});

	test('a short drop shows nothing; then the bar, then the line with it, and "Try now" only after seconds of failing', () => {
		const at = downForMs => linkStatus({ state: 'waiting', errorCode: 'disconnected', downForMs, name: 'Work Mac' });
		assert.deepEqual(at(0), { surface: 'none' });
		assert.deepEqual(at(STATUS_BAR_AFTER_MS - 1), { surface: 'none' });
		assert.deepEqual(at(STATUS_BAR_AFTER_MS), { surface: 'status', pill: false, text: 'Reconnecting to Work Mac…', tryNow: false });
		assert.deepEqual(at(STATUS_PILL_AFTER_MS), { surface: 'status', pill: true, text: 'Reconnecting to Work Mac…', tryNow: false });
		assert.deepEqual(at(TRY_NOW_AFTER_MS - 1), { surface: 'status', pill: true, text: 'Reconnecting to Work Mac…', tryNow: false });
		assert.deepEqual(at(TRY_NOW_AFTER_MS), { surface: 'status', pill: true, text: 'Reconnecting to Work Mac…', tryNow: true });
		assert.deepEqual(STATUS_STEPS_MS, [STATUS_BAR_AFTER_MS, STATUS_PILL_AFTER_MS, TRY_NOW_AFTER_MS]);
		assert.ok(TRY_NOW_AFTER_MS >= 3_000, '"Try now" is not offered in the first seconds');
	});

	test('the same for an attempt in progress as for the wait between two', () => {
		for (const state of ['connecting', 'handshake', 'waiting']) {
			assert.equal(linkStatus({ state, downForMs: 2_000, name: 'Work Mac' }).surface, 'status', state);
		}
	});

	test('it says what is waited for: the network, the site, the computer', () => {
		const text = input => linkStatus({ state: 'waiting', downForMs: 5_000, name: 'Work Mac', ...input }).text;
		assert.equal(text({ online: false }), 'You\'re offline. Volt reconnects when the network is back.');
		assert.equal(text({ errorCode: 'signal_offline', site: 'getvolt.dev' }), 'Can\'t reach getvolt.dev. Trying again…');
		assert.equal(text({ errorCode: 'offline' }), 'Work Mac is not online. Volt reconnects when it is.');
		assert.equal(text({ errorCode: 'timeout' }), 'Reconnecting to Work Mac…');
		assert.equal(text({ errorCode: 'timeout', wasReady: false }), 'Connecting to Work Mac…');
	});

	test('offline, there is nothing to try now', () => {
		assert.equal(linkStatus({ state: 'waiting', online: false, downForMs: 60_000, name: 'Work Mac' }).tryNow, false);
	});

	test('a link that gave up is a card at once, with no way to retry what cannot be retried', () => {
		assert.deepEqual(linkStatus({ state: 'failed', errorCode: 'revoked', errorMessage: 'This device was removed.', downForMs: 0, name: 'Work Mac' }), { surface: 'card', text: 'This device was removed.', retry: false });
		assert.deepEqual(linkStatus({ state: 'failed', errorCode: 'not_paired', errorMessage: 'Not paired.', downForMs: 9_000, name: 'Work Mac' }), { surface: 'card', text: 'Not paired.', retry: false });
		assert.deepEqual(linkStatus({ state: 'failed', errorCode: 'untrusted', downForMs: 0, name: 'Work Mac' }), { surface: 'card', text: 'The connection to your computer was lost.', retry: true });
	});

	test('a link that is up, or not started, or closed, says nothing', () => {
		for (const state of ['ready', 'idle', 'closed']) {
			assert.deepEqual(linkStatus({ state, errorCode: 'timeout', downForMs: 60_000, name: 'Work Mac' }), { surface: 'none' });
		}
	});
});

//#endregion

//#region A stand-in computer

const CLIENT_CERT = Array(32).fill('AA').join(':');
const DESKTOP_CERT = Array(32).fill('BB').join(':');
const sdpOf = cert => `v=0\r\na=fingerprint:sha-256 ${cert}\r\n`;

/**
 * Signaling and a computer, in this process. Offers are answered (or refused, as the test sets),
 * the channel opens, and the computer's side of the handshake is run for real: its key signs the
 * transcript, and a mux on its end answers the link's heartbeat until told to go `silent`.
 */
async function startWorld(t) {
	const desktop = await newDevice();
	const client = await newDevice();
	const world = {
		desktop,
		/** @type {{ sid: string, at: number }[]} */
		offers: [],
		byes: [],
		hellos: 0,
		repolls: 0,
		nudges: 0,
		/** @type {FakePc[]} */
		pcs: [],
		/** What the next offer gets instead of an answer: `unavailable`, `undelivered`, `rate_limited`. */
		refuse: undefined,
		silent: false,
		/** Streams the link opened on the computer's mux. */
		streams: [],
	};

	class FakeChannel {
		constructor(pc) {
			this.pc = pc;
			this.readyState = 'connecting';
			this.bufferedAmount = 0;
			this.onopen = this.onclose = this.onerror = this.onmessage = null;
		}
		send(data) {
			if (typeof data === 'string') {
				void world.control(this, JSON.parse(data));
			} else if (!world.silent) {
				this.mux?.receive(new Uint8Array(data));
			}
		}
		close() {
			this.readyState = 'closed';
		}
		/** The computer's end goes away. */
		drop() {
			this.readyState = 'closed';
			this.onclose?.();
		}
	}

	class FakePc {
		constructor() {
			this.connectionState = 'new';
			this.iceConnectionState = 'new';
			this.localDescription = null;
			this.remoteDescription = null;
			this.onicecandidate = this.onconnectionstatechange = this.oniceconnectionstatechange = null;
			world.pcs.push(this);
		}
		createDataChannel() {
			return this.channel = new FakeChannel(this);
		}
		async createOffer() {
			return { type: 'offer', sdp: sdpOf(CLIENT_CERT) };
		}
		async setLocalDescription(description) {
			this.localDescription = description;
		}
		async setRemoteDescription(description) {
			this.remoteDescription = description;
			this.connectionState = this.iceConnectionState = 'connected';
			queueMicrotask(() => {
				if (this.channel.readyState === 'connecting') {
					this.channel.readyState = 'open';
					this.channel.onopen?.();
				}
			});
		}
		async addIceCandidate() { }
		close() {
			this.connectionState = this.iceConnectionState = 'closed';
		}
		/** The browser says so about the path. */
		say(connectionState, iceConnectionState = connectionState) {
			this.connectionState = connectionState;
			this.iceConnectionState = iceConnectionState;
			this.onconnectionstatechange?.();
		}
	}

	world.signal = {
		handlers: new Map(),
		presenceListeners: new Set(),
		whenOnline: async () => { },
		repoll: () => { world.repolls++; },
		nudge: () => { world.nudges++; },
		send(to, sid, data) {
			assert.equal(to, desktop.id);
			if (data.type === 'bye') {
				world.byes.push(sid);
			} else if (data.type === 'offer') {
				world.offers.push({ sid, at: performance.now() });
				const refuse = world.refuse;
				queueMicrotask(() => {
					const handler = world.signal.handlers.get(sid);
					if (refuse === 'rate_limited') {
						handler?.({ type: 'refused', code: 'rate_limited' });
					} else if (refuse) {
						handler?.({ type: refuse });
					} else {
						handler?.({ type: 'answer', sdp: sdpOf(DESKTOP_CERT) });
					}
				});
			}
			return true;
		},
	};

	world.control = async (channel, message) => {
		const say = reply => channel.onmessage?.({ data: JSON.stringify(reply) });
		if (message.t === 'hello') {
			world.hellos++;
			const nonce = randomBytes(NONCE_BYTES);
			const transcript = await transcriptHash({
				desktopId: desktop.id, clientId: message.deviceId, desktopKey: desktop.raw, clientKey: unb64u(message.publicKey),
				desktopFingerprint: sdpFingerprint(sdpOf(DESKTOP_CERT)), clientFingerprint: sdpFingerprint(sdpOf(CLIENT_CERT)),
				clientNonce: unb64u(message.nonce), desktopNonce: nonce,
			});
			say({ t: 'challenge', deviceId: desktop.id, publicKey: desktop.publicKey, nonce: b64u(nonce), sig: b64u(await sign(desktop.keys.privateKey, desktopSigned(transcript))) });
		} else if (message.t === 'auth') {
			channel.mux = new Mux({
				send: frame => {
					if (!world.silent && channel.readyState === 'open') {
						channel.onmessage?.({ data: frame.slice().buffer });
					}
				},
				bufferedAmount: () => 0,
			}, { role: 'server', onStream: (stream, header) => world.streams.push({ stream, header }) });
			say({ t: 'ready', name: 'Work Mac' });
		}
	};

	world.link = (options = {}) => {
		const link = new PeerLink({
			signal: world.signal,
			identity: { id: client.id, publicKey: client.raw, privateKey: client.keys.privateKey },
			desktop: { id: desktop.id, publicKey: desktop.publicKey, name: 'Work Mac' },
			iceServers: async () => [],
			RTCPeerConnection: FakePc,
			name: 'Test browser',
			...options,
		});
		// Every state the link went through: a reconnect can be over before a test looks again.
		const states = [];
		link.onState(state => states.push(state));
		links.push(link);
		return Object.assign(link, { states, dropped: () => states.filter(state => state === 'waiting').length });
	};
	// A test that fails must not leave a link's timers running.
	const links = [];
	t.after(() => links.forEach(link => link.close()));
	return world;
}

//#endregion

describe('a connection that drops', () => {
	test('is made again at once, with the whole handshake and the device\'s own key', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		await link.whenReady(2_000);
		assert.equal(world.offers.length, 1);
		assert.equal(world.hellos, 1);
		assert.equal(world.repolls, 0, 'a first connection has no older poll to doubt');

		const droppedAt = performance.now();
		world.pcs[0].channel.drop();
		assert.equal(link.state, 'waiting');
		assert.equal(link.error.code, 'disconnected');
		await link.whenReady(2_000);

		assert.equal(world.offers.length, 2, 'one new offer');
		assert.ok(world.offers[1].at - droppedAt < 150, `the new offer left ${Math.round(world.offers[1].at - droppedAt)} ms after the drop`);
		assert.notEqual(world.offers[1].sid, world.offers[0].sid, 'a connection of its own');
		assert.equal(world.hellos, 2, 'the handshake ran again: nothing of the old connection is taken on trust');
		assert.equal(link.connects, 2);
		assert.equal(link.error, undefined);
		assert.deepEqual(world.byes, [world.offers[0].sid], 'the computer is told the old connection is over');
		assert.ok(world.repolls >= 1, 'signaling asks again, so the answer does not wait behind an old poll');
		assert.equal(world.pcs[0].connectionState, 'closed');
		link.close();
	});

	test('fails what was on its way cleanly, and carries what was waiting', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		const first = await link.whenReady(2_000);

		// A request the computer has not answered yet when the connection goes.
		const inFlight = tunnelFetch(first, '/api/slow', { method: 'POST', body: 'x' });
		await until(() => world.streams.length === 1, 'the request to reach the computer');
		world.pcs[0].channel.drop();
		await assert.rejects(inFlight, error => error.code === 'disconnected', 'told it failed, with why: never left hanging');

		// What is asked while the link is down waits for the next connection, and gets it.
		assert.notEqual(link.state, 'ready');
		const next = await link.whenReady(2_000);
		assert.notEqual(next, first);
		const again = tunnelFetch(next, '/api/slow', { method: 'GET' });
		await until(() => world.streams.length === 2, 'the next request to reach the computer');
		assert.equal(world.streams[1].header.p, '/api/slow');
		again.catch(() => undefined);
		link.close();
	});

	test('is noticed in under two seconds when the browser loses the path and the computer stops answering', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		await link.whenReady(2_000);

		world.silent = true;
		const lostAt = performance.now();
		world.pcs[0].say('disconnected');
		assert.equal(link.state, 'ready', 'not dropped on the browser\'s word alone: it may find the path again');
		await until(() => link.dropped() === 1, 'the link to notice', 3_000);
		const noticedAfter = performance.now() - lostAt;
		assert.ok(noticedAfter >= 1_000 && noticedAfter < 2_000, `noticed after ${Math.round(noticedAfter)} ms`);

		world.silent = false;
		await link.whenReady(2_000);
		assert.equal(world.offers.length, 2);
		assert.ok(world.offers[1].at - lostAt < 2_100, 'and the new connection was on its way at once');
		link.close();
	});

	test('is not made again when the browser loses the path and the computer still answers', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		await link.whenReady(2_000);
		world.pcs[0].say('connected', 'disconnected');
		await until(() => link.rttMs !== undefined, 'the computer\'s answer');
		await sleep(50);
		assert.equal(link.state, 'ready');
		assert.equal(link.dropped(), 0);
		assert.equal(world.offers.length, 1);
		link.close();
	});

	test('is made again at once when the browser says the path failed', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		await link.whenReady(2_000);
		const failedAt = performance.now();
		world.pcs[0].say('connected', 'failed');
		await link.whenReady(2_000);
		assert.ok(world.offers[1].at - failedAt < 150);
		link.close();
	});

	test('a page that wakes up asks a connection that looks up, and drops one that does not answer', async t => {
		const world = await startWorld(t);
		let hidden = false;
		const link = world.link({ hidden: () => hidden });
		link.start();
		await link.whenReady(2_000);

		// Alive: asked, answered, left alone.
		link.nudge('online');
		await until(() => link.rttMs !== undefined, 'the answer');
		assert.equal(link.state, 'ready');

		// In the background nothing is proved by a timer: the link is not dropped there.
		hidden = true;
		world.silent = true;
		await sleep(1_100);
		link.nudge('network');
		await sleep(1_700);
		assert.equal(link.dropped(), 0, 'a tab in the background keeps its link until it can tell');

		// Looked at again: asked at once, and made again when nothing answers.
		hidden = false;
		const wokeAt = performance.now();
		link.nudge('visible');
		await until(() => link.dropped() === 1, 'the link to notice', 4_500);
		assert.ok(performance.now() - wokeAt < 4_000, `noticed ${Math.round(performance.now() - wokeAt)} ms after waking`);
		world.silent = false;
		await link.whenReady(2_000);
		assert.equal(world.offers.length, 2);
		link.close();
	});
});

describe('attempts that fail', () => {
	test('are made at once, then after about 250 ms and 1 s, and a wake-up cuts the wait short', async t => {
		const world = await startWorld(t);
		world.refuse = 'unavailable';
		const link = world.link();
		link.start();
		await until(() => world.offers.length === 4, 'four attempts', 3_000);
		const gaps = world.offers.slice(1).map((offer, i) => Math.round(offer.at - world.offers[i].at));
		assert.ok(gaps[0] < 120, `the second attempt came ${gaps[0]} ms after the first`);
		assert.ok(gaps[1] >= 190 && gaps[1] <= 420, `the third came after ${gaps[1]} ms`);
		assert.ok(gaps[2] >= 780 && gaps[2] <= 1_400, `the fourth came after ${gaps[2]} ms`);
		assert.equal(link.state, 'waiting');
		assert.equal(link.error.code, 'offline');
		assert.ok(link.retryAt - Date.now() > 1_000, 'the next wait is about two seconds');

		// The computer is back and the network says so: no sitting out the rest of the wait.
		world.refuse = undefined;
		const wokeAt = performance.now();
		link.nudge('online');
		await link.whenReady(2_000);
		assert.ok(world.offers[4].at - wokeAt < 100);
		link.close();
	});

	test('wake-ups in a row are one attempt, not one each', async t => {
		const world = await startWorld(t);
		world.refuse = 'unavailable';
		const link = world.link();
		link.start();
		await until(() => world.offers.length === 4, 'four attempts', 3_000);
		for (const reason of ['online', 'visible', 'network', 'pageshow', 'resume']) {
			link.nudge(reason);
		}
		await sleep(150);
		assert.equal(world.offers.length, 5, 'one attempt for the burst');
		link.close();
	});

	test('the computer appearing cuts the wait short too', async t => {
		const world = await startWorld(t);
		world.refuse = 'unavailable';
		const link = world.link();
		link.start();
		await until(() => world.offers.length === 4, 'four attempts', 3_000);
		world.refuse = undefined;
		for (const listener of world.signal.presenceListeners) {
			listener(world.desktop.id, true);
		}
		await link.whenReady(1_000);
		link.close();
		assert.equal(world.signal.presenceListeners.size, 0);
	});

	test('signaling that could not send the offer fails the attempt now, not after its timeout', async t => {
		const world = await startWorld(t);
		world.refuse = 'undelivered';
		const link = world.link();
		const started = performance.now();
		link.start();
		await until(() => link.error?.code === 'signal_offline', 'the attempt to fail');
		assert.ok(performance.now() - started < 500);
		assert.notEqual(link.state, 'failed', 'and it is tried again');
		link.close();
	});

	test('"wait a few minutes" from the computer is kept, whatever wakes the page', async t => {
		const world = await startWorld(t);
		world.refuse = 'rate_limited';
		const link = world.link();
		link.start();
		await until(() => link.state === 'waiting', 'the refusal');
		assert.equal(link.error.code, 'rate_limited');
		assert.ok(link.retryAt - Date.now() > 25_000, 'not asked again for half a minute');
		link.nudge('visible');
		for (const listener of world.signal.presenceListeners) {
			listener(world.desktop.id, true);
		}
		await sleep(100);
		assert.equal(world.offers.length, 1);
		// The person asking is another matter.
		world.refuse = undefined;
		link.nudge('user');
		await link.whenReady(1_000);
		assert.equal(world.nudges, 1, '"Try now" wakes signaling as well');
		link.close();
	});

	test('a link that is closed stays closed', async t => {
		const world = await startWorld(t);
		const link = world.link();
		link.start();
		await link.whenReady(2_000);
		link.close();
		link.nudge('online');
		link.nudge('user');
		await sleep(50);
		assert.equal(link.state, 'closed');
		assert.equal(world.offers.length, 1);
		await assert.rejects(link.whenReady(100), error => error.code === 'closed');
	});
});

//#region A stand-in control plane

/** HTTP signaling's four routes, answered by the test: polls wait until it resolves or fails them. */
function startPlane() {
	const plane = { calls: [], polls: [], opened: 0, sendFails: false };
	const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
	plane.fetch = (url, init) => {
		const { pathname, searchParams } = new URL(url);
		const token = init.headers['X-Volt-Signal'];
		plane.calls.push({ path: pathname, token });
		if (pathname === '/p2p/api/signal/challenge') {
			return Promise.resolve(json({ nonce: `nonce-${plane.calls.length}` }));
		}
		if (pathname === '/p2p/api/signal/open') {
			return Promise.resolve(json({ token: `token-${++plane.opened}`, expiresAt: Date.now() + 12 * 60 * 60_000, online: ['desk'] }));
		}
		if (pathname === '/p2p/api/signal/send') {
			const { messages } = JSON.parse(init.body);
			plane.sent = (plane.sent ?? []).concat(messages);
			return plane.sendFails ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve(json({ results: messages.map(() => ({ ok: true })) }));
		}
		return new Promise((resolve, reject) => {
			const poll = {
				token, after: Number(searchParams.get('after')), wait: Number(searchParams.get('wait')), aborted: false,
				answer: (messages = [], cursor = poll.after) => resolve(json({ messages, cursor, online: ['desk'] })),
				refuse: status => resolve(json({ error: 'unauthorized' }, status)),
				fail: () => reject(new TypeError('fetch failed')),
			};
			init.signal?.addEventListener('abort', () => {
				poll.aborted = true;
				reject(new DOMException('The request was cancelled.', 'AbortError'));
			});
			plane.polls.push(poll);
		});
	};
	plane.count = path => plane.calls.filter(call => call.path === `/p2p/api/signal/${path}`).length;
	plane.poll = async n => {
		await until(() => plane.polls.length >= n, `poll ${n}`);
		return plane.polls[n - 1];
	};
	return plane;
}

async function startSignal(plane) {
	const device = await newDevice();
	const client = new SignalClient({ base: 'http://site.test/p2p', transport: 'http', identity: { id: device.id, privateKey: device.keys.privateKey }, fetch: plane.fetch });
	client.start();
	await client.whenOnline(2_000);
	return client;
}

//#endregion

describe('signaling that drops', () => {
	test('is back in one request, with the token it already proved its key for', async t => {
		const plane = startPlane();
		const client = await startSignal(plane);
		t.after(() => client.stop());
		const first = await plane.poll(1);
		assert.deepEqual({ token: first.token, wait: first.wait }, { token: 'token-1', wait: 20 });

		first.fail();
		const check = await plane.poll(2);
		assert.notEqual(client.state, 'online', 'not called online before the control plane answered');
		assert.deepEqual({ token: check.token, wait: check.wait }, { token: 'token-1', wait: 0 }, 'the kept token, and a poll that does not wait');
		check.answer();
		await client.whenOnline(1_000);
		const long = await plane.poll(3);
		assert.equal(long.wait, 20);
		assert.equal(plane.count('challenge'), 1, 'the key was proved once');
		assert.equal(plane.count('open'), 1);
	});

	test('proves its key again when the control plane no longer takes the token', async t => {
		const plane = startPlane();
		const client = await startSignal(plane);
		t.after(() => client.stop());
		(await plane.poll(1)).refuse(401);
		const next = await plane.poll(2);
		assert.equal(next.token, 'token-2');
		assert.equal(plane.count('open'), 2);
		assert.equal(next.after, 0, 'a new token starts from the beginning');
		await client.whenOnline(1_000);
	});

	test('a wake-up asks again at once, and nothing on the way is lost', async t => {
		const plane = startPlane();
		const client = await startSignal(plane);
		t.after(() => client.stop());
		const got = [];
		client.handlers.set('session-1', data => got.push(data));

		const first = await plane.poll(1);
		first.answer([{ t: 'signal', sid: 'session-1', from: 'desk', data: { type: 'candidate', candidate: 'a' } }], 7);
		const stale = await plane.poll(2);
		assert.equal(stale.after, 7);

		// The network changed: this poll may never be answered.
		client.nudge();
		assert.equal(stale.aborted, true);
		const fresh = await plane.poll(3);
		assert.deepEqual({ token: fresh.token, after: fresh.after, wait: fresh.wait }, { token: 'token-1', after: 7, wait: 20 }, 'the same token and the same place');
		assert.equal(client.state, 'online', 'signaling never went down for it');
		fresh.answer([{ t: 'signal', sid: 'session-1', from: 'desk', data: { type: 'answer', sdp: 'v=0' } }], 8);
		await until(() => got.length === 2, 'the answer');
		assert.deepEqual(got.map(data => data.type), ['candidate', 'answer']);
		assert.equal(plane.count('open'), 1);
	});

	test('tells whoever waits for an answer that its message was not sent', async t => {
		const plane = startPlane();
		const client = await startSignal(plane);
		t.after(() => client.stop());
		await plane.poll(1);
		const got = [];
		client.handlers.set('session-1', data => got.push(data));
		plane.sendFails = true;
		assert.equal(client.send('desk', 'session-1', { type: 'offer', sdp: 'v=0' }), true);
		await until(() => got.length === 1, 'the word that it was not sent');
		assert.deepEqual(got, [{ type: 'undelivered' }]);
	});

	test('a poll refused while a message was on its way sends the message with the next token', async t => {
		const plane = startPlane();
		const client = await startSignal(plane);
		t.after(() => client.stop());
		const first = await plane.poll(1);
		// The send is refused (the token is gone): the long poll is not left to find out in its own time.
		const send = plane.fetch;
		let refused = false;
		plane.fetch = (url, init) => {
			if (!refused && new URL(url).pathname.endsWith('/signal/send')) {
				refused = true;
				plane.calls.push({ path: '/p2p/api/signal/send', token: init.headers['X-Volt-Signal'] });
				return Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }));
			}
			return send(url, init);
		};
		client.options.fetch = plane.fetch;
		client.send('desk', 'session-1', { type: 'offer', sdp: 'v=0' });
		await until(() => first.aborted, 'the poll to be asked again');
		(await plane.poll(2)).refuse(401);
		await plane.poll(3);
		await until(() => plane.sent?.length === 1, 'the offer to go out');
		assert.equal(plane.calls.filter(call => call.path.endsWith('/send')).at(-1).token, 'token-2');
		assert.equal(plane.sent[0].sid, 'session-1');
	});

	test('stopped, it forgets its token', async () => {
		const plane = startPlane();
		const client = await startSignal(plane);
		const first = await plane.poll(1);
		client.stop();
		assert.equal(first.aborted, true);
		assert.equal(client.kept, undefined);
		assert.equal(client.state, 'idle');
	});
});
