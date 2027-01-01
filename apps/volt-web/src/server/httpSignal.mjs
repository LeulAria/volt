/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Signaling over plain HTTP, for hosts that cannot hold a WebSocket (getvolt.dev runs on
// serverless functions). The frames are the WebSocket's; a device proves its key once for a
// signal token, then long-polls for what is addressed to it and posts what it sends:
//
//   POST /api/signal/challenge { deviceId }                 -> { nonce }
//   POST /api/signal/open      { deviceId, nonce, sig }     -> { token, expiresAt, online }
//   GET  /api/signal/poll?after=<cursor>&wait=<0-20>        -> { messages, cursor, online }   (X-Volt-Signal: token)
//   POST /api/signal/send      { messages: [{ to, sid, data }] } -> { results }              (X-Volt-Signal: token)
//
// This copy keeps everything in memory, next to the WebSocket hub, so a device on either
// transport reaches a device on the other. It stores no more than the hub does: messages wait
// here for at most two minutes, for a device that is polling.

import { createHash } from 'node:crypto';
import { unb64u } from '../shared/bytes.mjs';
import { controlPlaneProof, DEVICE_ID_PATTERN, verify } from '../shared/identity.mjs';
import { newToken, RateLimiter } from './security.mjs';
import { SIGNAL_MAX_BYTES } from './signal.mjs';

export const SIGNAL_TOKEN_TTL_MS = 12 * 60 * 60_000;
const CHALLENGE_TTL_MS = 2 * 60_000;
/** A device that polled this recently is online. */
export const ONLINE_WINDOW_MS = 35_000;
const MESSAGE_TTL_MS = 2 * 60_000;
const MAX_WAIT_S = 20;
const MAX_BATCH = 64;
const MAX_QUEUED = 512;
const SIGNAL_BURST = 240;
const SID_PATTERN = /^[A-Za-z0-9_-]{8,40}$/;

const hash = token => createHash('sha256').update(token).digest('hex');

export class SignalError extends Error {
	/** @param {number} status @param {string} code @param {string} message @param {Record<string, string>} [headers] */
	constructor(status, code, message, headers) {
		super(message);
		this.status = status;
		this.code = code;
		this.headers = headers;
	}
}

/**
 * @typedef {object} IHttpSignalOptions
 * @property {import('./store.mjs').Store} store
 * @property {import('./signal.mjs').SignalHub} hub   the WebSocket side: devices there are reached through it
 * @property {() => number} [now]
 */

export class HttpSignal {

	/** @param {IHttpSignalOptions} options */
	constructor(options) {
		this.store = options.store;
		this.hub = options.hub;
		this.now = options.now ?? Date.now;
		/** @type {Map<string, { userId: string, deviceId: string, expiresAt: number }>} */
		this.challenges = new Map();
		/** Signal tokens by hash. @type {Map<string, { userId: string, deviceId: string, expiresAt: number }>} */
		this.tokens = new Map();
		/** What waits for each device. @type {Map<string, { id: number, body: object, at: number }[]>} */
		this.queues = new Map();
		/** When each device last polled (or is polling now). @type {Map<string, { userId: string, at: number, polling: number }>} */
		this.seen = new Map();
		/** Polls waiting for a message. @type {Map<string, Set<() => void>>} */
		this.waiters = new Map();
		this.nextId = 1;
		this.rate = new RateLimiter({ limit: SIGNAL_BURST, windowMs: 10_000 });
		this.stats = { opened: 0, relayedMessages: 0, refused: 0 };
		this.timer = setInterval(() => this.sweep(), 10_000);
		this.timer.unref?.();
	}

	//#region Routes

	/** @param {{ id: string }} user @param {unknown} body */
	challenge(user, body) {
		const deviceId = this.ownDevice(user, body).id;
		const nonce = newToken(24);
		this.challenges.set(nonce, { userId: user.id, deviceId, expiresAt: this.now() + CHALLENGE_TTL_MS });
		return { nonce };
	}

	/** @param {{ id: string }} user @param {any} body */
	async open(user, body) {
		const device = this.ownDevice(user, body);
		const nonce = String(body?.nonce ?? '');
		const challenge = this.challenges.get(nonce);
		this.challenges.delete(nonce);
		if (!challenge || challenge.userId !== user.id || challenge.deviceId !== device.id || challenge.expiresAt <= this.now()) {
			throw new SignalError(400, 'bad_challenge', 'Ask for a new challenge and try again.');
		}
		let ok = false;
		try {
			ok = await verify(unb64u(device.publicKey), unb64u(String(body.sig ?? '')), controlPlaneProof('signal', device.id, nonce));
		} catch {
			ok = false;
		}
		if (!ok) {
			this.stats.refused++;
			this.store.audit({ userId: user.id, deviceId: device.id, event: 'signal.bad_signature' });
			throw new SignalError(401, 'bad_signature', 'The device could not prove it holds its key.');
		}
		// One signal token per device: opening again replaces the older ones.
		for (const [key, entry] of this.tokens) {
			if (entry.deviceId === device.id) {
				this.tokens.delete(key);
			}
		}
		const token = newToken(32);
		const expiresAt = this.now() + SIGNAL_TOKEN_TTL_MS;
		this.tokens.set(hash(token), { userId: user.id, deviceId: device.id, expiresAt });
		this.stats.opened++;
		this.markSeen(user.id, device.id);
		this.store.touchDevice(device.id);
		return { token, expiresAt, online: this.onlineOf(user.id).filter(id => id !== device.id) };
	}

	/**
	 * @param {string | undefined} token @param {URLSearchParams} params
	 * @param {AbortSignal} [abort]  the caller went away
	 */
	async poll(token, params, abort) {
		const entry = this.authorize(token);
		const after = Math.max(0, Math.floor(Number(params.get('after')) || 0));
		const wait = Math.min(MAX_WAIT_S, Math.max(0, Number(params.get('wait')) || 0));
		const queue = this.queues.get(entry.deviceId);
		if (queue) {
			// What the device has seen is acknowledged, and gone.
			const kept = queue.filter(message => message.id > after);
			if (kept.length) {
				this.queues.set(entry.deviceId, kept);
			} else {
				this.queues.delete(entry.deviceId);
			}
		}
		const seen = this.markSeen(entry.userId, entry.deviceId);
		seen.polling++;
		try {
			if (!this.pending(entry.deviceId, after) && wait > 0 && !abort?.aborted) {
				await new Promise(resolve => {
					const done = () => {
						clearTimeout(timer);
						abort?.removeEventListener('abort', done);
						this.waiters.get(entry.deviceId)?.delete(done);
						resolve(undefined);
					};
					const timer = setTimeout(done, wait * 1000);
					abort?.addEventListener('abort', done, { once: true });
					let set = this.waiters.get(entry.deviceId);
					if (!set) {
						this.waiters.set(entry.deviceId, set = new Set());
					}
					set.add(done);
				});
			}
		} finally {
			seen.polling--;
			this.markSeen(entry.userId, entry.deviceId);
		}
		// The device may have been removed, or signed out, while it waited.
		this.authorize(token);
		const messages = (this.queues.get(entry.deviceId) ?? []).filter(message => message.id > after);
		return {
			messages: messages.map(message => message.body),
			cursor: messages.length ? messages[messages.length - 1].id : after,
			online: this.onlineOf(entry.userId).filter(id => id !== entry.deviceId),
		};
	}

	/** @param {string | undefined} token @param {any} body */
	send(token, body) {
		const entry = this.authorize(token);
		const messages = Array.isArray(body?.messages) ? body.messages : undefined;
		if (!messages || messages.length < 1 || messages.length > MAX_BATCH) {
			throw new SignalError(400, 'bad_request', `Send 1 to ${MAX_BATCH} messages.`);
		}
		for (const message of messages) {
			if (!message || typeof message !== 'object' || typeof message.to !== 'string' || typeof message.sid !== 'string' || !SID_PATTERN.test(message.sid) || !message.data || typeof message.data !== 'object') {
				throw new SignalError(400, 'bad_request', 'Each message needs `to`, `sid` and `data`.');
			}
			if (JSON.stringify(message).length > SIGNAL_MAX_BYTES) {
				throw new SignalError(413, 'too_large', 'A signaling message is too large.');
			}
		}
		if (this.rate.recent(entry.deviceId).length + messages.length > SIGNAL_BURST) {
			throw new SignalError(429, 'rate_limited', 'Too many signaling messages.', { 'Retry-After': String(Math.max(1, this.rate.retryAfter(entry.deviceId))) });
		}
		for (let i = 0; i < messages.length; i++) {
			this.rate.hit(entry.deviceId);
		}
		this.markSeen(entry.userId, entry.deviceId);
		const results = messages.map(message => this.relay(entry, message.to, message.sid, message.data) ? { ok: true } : { ok: false, code: 'unavailable' });
		return { results };
	}

	//#endregion

	//#region Delivery

	/** A message from a device of this transport to any device of the same account. */
	relay(from, to, sid, data) {
		const sender = this.store.device(from.deviceId);
		const target = DEVICE_ID_PATTERN.test(to) ? this.store.device(to) : undefined;
		// The same answer for "not yours" and "not online": this is not a way to learn which ids exist.
		if (!target || !sender || target.userId !== from.userId || target.revokedAt || sender.revokedAt) {
			this.stats.refused++;
			return false;
		}
		const frame = { t: 'signal', from: from.deviceId, sid, data };
		if (this.hub.sockets.get(to)?.userId === from.userId) {
			this.stats.relayedMessages++;
			return this.hub.sendTo(to, frame);
		}
		if (!this.isOnline(to)) {
			this.stats.refused++;
			return false;
		}
		this.stats.relayedMessages++;
		this.enqueue(to, frame);
		return true;
	}

	/** Queues a frame for a device that signals over HTTP. False when it is not online here. @param {string} deviceId @param {object} frame */
	sendTo(deviceId, frame) {
		if (!this.isOnline(deviceId)) {
			return false;
		}
		this.enqueue(deviceId, frame);
		return true;
	}

	/** A frame for every HTTP device of an account (but `except`). */
	broadcast(userId, frame, except) {
		for (const [deviceId, seen] of this.seen) {
			if (seen.userId === userId && deviceId !== except && this.isOnline(deviceId)) {
				this.enqueue(deviceId, frame);
			}
		}
	}

	enqueue(deviceId, body) {
		let queue = this.queues.get(deviceId);
		if (!queue) {
			this.queues.set(deviceId, queue = []);
		}
		queue.push({ id: this.nextId++, body, at: Date.now() });
		if (queue.length > MAX_QUEUED) {
			queue.splice(0, queue.length - MAX_QUEUED);
		}
		this.wake(deviceId);
	}

	wake(deviceId) {
		for (const done of [...(this.waiters.get(deviceId) ?? [])]) {
			done();
		}
	}

	pending(deviceId, after) {
		return (this.queues.get(deviceId) ?? []).some(message => message.id > after);
	}

	//#endregion

	//#region Presence

	markSeen(userId, deviceId) {
		let seen = this.seen.get(deviceId);
		const wasOnline = this.isOnline(deviceId);
		if (!seen) {
			this.seen.set(deviceId, seen = { userId, at: Date.now(), polling: 0 });
		}
		seen.at = Date.now();
		seen.userId = userId;
		if (!wasOnline) {
			// WebSocket devices of the account hear of it as they hear of each other.
			this.hub.broadcast(userId, { t: 'presence', deviceId, online: true }, deviceId);
		}
		return seen;
	}

	/** Polling now, or polled within the online window, with a live token. @param {string} deviceId */
	isOnline(deviceId) {
		const seen = this.seen.get(deviceId);
		if (!seen || (seen.polling <= 0 && Date.now() - seen.at > ONLINE_WINDOW_MS)) {
			return false;
		}
		for (const entry of this.tokens.values()) {
			if (entry.deviceId === deviceId) {
				return true;
			}
		}
		return false;
	}

	/** The account's devices online on either transport. @param {string} userId */
	onlineOf(userId) {
		const out = new Set(this.hub.onlineOf(userId));
		for (const [deviceId, seen] of this.seen) {
			if (seen.userId === userId && this.isOnline(deviceId)) {
				out.add(deviceId);
			}
		}
		return [...out];
	}

	//#endregion

	//#region Sessions

	/** @param {string | undefined} token */
	authorize(token) {
		const entry = token ? this.tokens.get(hash(token)) : undefined;
		if (!entry || entry.expiresAt <= this.now()) {
			throw new SignalError(401, 'unauthorized', 'Open signaling again.');
		}
		const device = this.store.device(entry.deviceId);
		if (!device || device.userId !== entry.userId) {
			throw new SignalError(401, 'unauthorized', 'Open signaling again.');
		}
		if (device.revokedAt) {
			throw new SignalError(403, 'device_revoked', 'This device was removed from your account.');
		}
		return entry;
	}

	/** @param {{ id: string }} user @param {any} body */
	ownDevice(user, body) {
		const deviceId = typeof body?.deviceId === 'string' && DEVICE_ID_PATTERN.test(body.deviceId) ? body.deviceId : '';
		const device = deviceId ? this.store.device(deviceId) : undefined;
		if (!device || device.userId !== user.id) {
			this.stats.refused++;
			throw new SignalError(401, 'unknown_device', 'Register this device first.');
		}
		if (device.revokedAt) {
			this.stats.refused++;
			throw new SignalError(403, 'device_revoked', 'This device was removed from your account.');
		}
		return device;
	}

	/** A device was removed: its polls end now (with 403), and its account's other devices are told. */
	revoke(userId, deviceId) {
		this.wake(deviceId);
		this.queues.delete(deviceId);
		this.broadcast(userId, { t: 'revoked', deviceId }, deviceId);
	}

	/** A device signed out: its signal tokens go (its next poll gets 401). */
	dropDevice(deviceId) {
		for (const [key, entry] of this.tokens) {
			if (entry.deviceId === deviceId) {
				this.tokens.delete(key);
			}
		}
		this.wake(deviceId);
	}

	dropUser(userId) {
		for (const [key, entry] of this.tokens) {
			if (entry.userId === userId) {
				this.tokens.delete(key);
				this.wake(entry.deviceId);
			}
		}
	}

	sweep() {
		const now = this.now();
		const wall = Date.now();
		for (const [key, entry] of this.challenges) {
			if (entry.expiresAt <= now) {
				this.challenges.delete(key);
			}
		}
		for (const [key, entry] of this.tokens) {
			if (entry.expiresAt <= now) {
				this.tokens.delete(key);
			}
		}
		for (const [deviceId, queue] of this.queues) {
			const kept = queue.filter(message => wall - message.at < MESSAGE_TTL_MS);
			if (kept.length) {
				this.queues.set(deviceId, kept);
			} else {
				this.queues.delete(deviceId);
			}
		}
		for (const [deviceId, seen] of this.seen) {
			if (seen.polling <= 0 && wall - seen.at > ONLINE_WINDOW_MS) {
				this.seen.delete(deviceId);
				this.store.touchDevice(deviceId);
				this.hub.broadcast(seen.userId, { t: 'presence', deviceId, online: false }, deviceId);
			}
		}
	}

	//#endregion

	close() {
		clearInterval(this.timer);
		for (const set of this.waiters.values()) {
			for (const done of [...set]) {
				done();
			}
		}
	}
}
