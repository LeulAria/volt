/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Signaling: passes offers, answers and candidates between two devices of the same account that
// are both online. It stores nothing and reads nothing: once the two devices have found each
// other, their traffic no longer comes through here.

import { WebSocketServer } from 'ws';
import { unb64u } from '../shared/bytes.mjs';
import { controlPlaneProof, DEVICE_ID_PATTERN, verify } from '../shared/identity.mjs';
import { newToken, RateLimiter } from './security.mjs';

/** One signaling message. An offer for a data channel is about 1 KiB. */
export const SIGNAL_MAX_BYTES = 16 * 1024;
const HELLO_TIMEOUT_MS = 10_000;
const PING_EVERY_MS = 25_000;
/** Messages a socket may send in ten seconds (a connection attempt trickles a few dozen). */
const SIGNAL_BURST = 240;
const SID_PATTERN = /^[A-Za-z0-9_-]{8,40}$/;
/** Session counters kept for the stats endpoint. */
const MAX_TRACKED_SESSIONS = 512;

export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_REVOKED = 4403;
export const CLOSE_REPLACED = 4409;
export const CLOSE_PROTOCOL = 4400;
export const CLOSE_RATE = 4429;

/**
 * @typedef {object} IPeerSocket
 * @property {import('ws').WebSocket} ws
 * @property {string} userId
 * @property {string} deviceId
 * @property {string} kind
 * @property {string} address
 * @property {boolean} alive
 */

export class SignalHub {

	/**
	 * @param {object} options
	 * @param {import('./store.mjs').Store} options.store
	 * @param {(message: string) => void} [options.log]
	 */
	constructor(options) {
		this.store = options.store;
		this.log = options.log ?? (() => { });
		this.wss = new WebSocketServer({ noServer: true, maxPayload: SIGNAL_MAX_BYTES, perMessageDeflate: false });
		/** @type {Map<string, IPeerSocket>} by device id */
		this.sockets = new Map();
		this.rate = new RateLimiter({ limit: SIGNAL_BURST, windowMs: 10_000 });
		this.stats = { connections: 0, relayedMessages: 0, relayedBytes: 0, refused: 0 };
		/** @type {Map<string, { from: string, to: string, messages: number, bytes: number, firstAt: number, lastAt: number }>} */
		this.sessions = new Map();
		this.timer = setInterval(() => this.sweep(), PING_EVERY_MS);
		this.timer.unref?.();
		/**
		 * The other transport (HTTP signaling): devices there are reached through it, and counted online.
		 * @type {{ relay(from: { userId: string, deviceId: string }, to: string, sid: string, data: object): boolean, onlineOf(userId: string): string[] } | undefined}
		 */
		this.external = undefined;
	}

	/**
	 * Takes over an upgrade the HTTP layer has authenticated.
	 * @param {import('http').IncomingMessage} req @param {import('stream').Duplex} socket @param {Buffer} head
	 * @param {{ userId: string, address: string }} who
	 */
	accept(req, socket, head, who) {
		this.wss.handleUpgrade(req, socket, head, ws => this.greet(ws, who));
	}

	/** @param {import('ws').WebSocket} ws @param {{ userId: string, address: string }} who */
	greet(ws, who) {
		const nonce = newToken(24);
		let peer;
		const timer = setTimeout(() => ws.close(CLOSE_PROTOCOL, 'no hello'), HELLO_TIMEOUT_MS);
		ws.on('error', () => { /* the close handler cleans up */ });
		ws.on('close', () => {
			clearTimeout(timer);
			// While shutting down the store is already closed: nothing to record, nobody to tell.
			if (!this.closed && peer && this.sockets.get(peer.deviceId) === peer) {
				this.sockets.delete(peer.deviceId);
				this.store.touchDevice(peer.deviceId);
				this.broadcast(peer.userId, { t: 'presence', deviceId: peer.deviceId, online: false }, peer.deviceId);
			}
		});
		ws.on('pong', () => {
			if (peer) {
				peer.alive = true;
			}
		});
		ws.on('message', (data, isBinary) => {
			if (isBinary) {
				ws.close(CLOSE_PROTOCOL, 'text only');
				return;
			}
			let message;
			try {
				message = JSON.parse(data.toString('utf8'));
			} catch {
				ws.close(CLOSE_PROTOCOL, 'not JSON');
				return;
			}
			if (this.closed) {
				return;
			}
			if (!peer) {
				void this.hello(ws, who, nonce, message).then(result => {
					clearTimeout(timer);
					peer = result;
				}, () => ws.close(CLOSE_PROTOCOL, 'bad hello'));
				return;
			}
			this.onMessage(peer, message, data.length);
		});
		ws.send(JSON.stringify({ t: 'challenge', nonce }));
	}

	/**
	 * The device proves it holds the key registered under its id, for this connection's nonce.
	 * @returns {Promise<IPeerSocket | undefined>}
	 */
	async hello(ws, who, nonce, message) {
		const deviceId = typeof message?.deviceId === 'string' && DEVICE_ID_PATTERN.test(message.deviceId) ? message.deviceId : undefined;
		const device = deviceId ? this.store.device(deviceId) : undefined;
		if (message?.t !== 'hello' || !device || device.userId !== who.userId) {
			this.stats.refused++;
			ws.close(CLOSE_UNAUTHORIZED, 'unknown device');
			return undefined;
		}
		if (device.revokedAt) {
			this.stats.refused++;
			ws.close(CLOSE_REVOKED, 'device revoked');
			return undefined;
		}
		let ok = false;
		try {
			ok = await verify(unb64u(device.publicKey), unb64u(String(message.sig ?? '')), controlPlaneProof('signal', device.id, nonce));
		} catch {
			ok = false;
		}
		if (!ok) {
			this.stats.refused++;
			this.store.audit({ userId: who.userId, deviceId: device.id, source: who.address, event: 'signal.bad_signature' });
			ws.close(CLOSE_UNAUTHORIZED, 'bad signature');
			return undefined;
		}
		const previous = this.sockets.get(device.id);
		if (previous) {
			previous.ws.close(CLOSE_REPLACED, 'connected elsewhere');
		}
		/** @type {IPeerSocket} */
		const peer = { ws, userId: who.userId, deviceId: device.id, kind: device.kind, address: who.address, alive: true };
		this.sockets.set(device.id, peer);
		this.stats.connections++;
		this.store.touchDevice(device.id);
		ws.send(JSON.stringify({ t: 'welcome', deviceId: device.id, online: (this.external ?? this).onlineOf(who.userId).filter(id => id !== device.id) }));
		this.broadcast(who.userId, { t: 'presence', deviceId: device.id, online: true }, device.id);
		return peer;
	}

	/** @param {IPeerSocket} peer @param {any} message @param {number} size */
	onMessage(peer, message, size) {
		if (message?.t === 'ping') {
			peer.ws.send('{"t":"pong"}');
			return;
		}
		if (message?.t !== 'signal') {
			return;
		}
		if (!this.rate.take(peer.deviceId)) {
			peer.ws.close(CLOSE_RATE, 'too many messages');
			return;
		}
		const to = typeof message.to === 'string' ? message.to : '';
		const sid = typeof message.sid === 'string' && SID_PATTERN.test(message.sid) ? message.sid : undefined;
		if (!sid || !message.data || typeof message.data !== 'object') {
			return;
		}
		const target = this.sockets.get(to);
		if (!target && this.external?.relay({ userId: peer.userId, deviceId: peer.deviceId }, to, sid, message.data)) {
			this.stats.relayedMessages++;
			this.stats.relayedBytes += size;
			this.track(sid, peer.deviceId, to, size);
			return;
		}
		// Only between two devices of one account, and never to or from a revoked one. The same
		// answer for "not yours" and "not online": this is not a way to learn which ids exist.
		const device = target ? this.store.device(to) : undefined;
		if (!target || !device || target.userId !== peer.userId || device.revokedAt || this.store.device(peer.deviceId)?.revokedAt) {
			this.stats.refused++;
			peer.ws.send(JSON.stringify({ t: 'signal-error', sid, to, code: 'unavailable' }));
			return;
		}
		this.stats.relayedMessages++;
		this.stats.relayedBytes += size;
		this.track(sid, peer.deviceId, to, size);
		target.ws.send(JSON.stringify({ t: 'signal', from: peer.deviceId, sid, data: message.data }));
	}

	track(sid, from, to, size) {
		const now = Date.now();
		let session = this.sessions.get(sid);
		if (!session) {
			session = { from, to, messages: 0, bytes: 0, firstAt: now, lastAt: now };
			this.sessions.set(sid, session);
			while (this.sessions.size > MAX_TRACKED_SESSIONS) {
				this.sessions.delete(this.sessions.keys().next().value);
			}
		}
		session.messages++;
		session.bytes += size;
		session.lastAt = now;
	}

	/** @param {string} userId @returns {string[]} */
	onlineOf(userId) {
		const out = [];
		for (const peer of this.sockets.values()) {
			if (peer.userId === userId) {
				out.push(peer.deviceId);
			}
		}
		return out;
	}

	/** @param {string} deviceId */
	addressOf(deviceId) {
		return this.sockets.get(deviceId)?.address;
	}

	/** @param {string} userId @param {object} message @param {string} [except] */
	broadcast(userId, message, except) {
		const text = JSON.stringify(message);
		for (const peer of this.sockets.values()) {
			if (peer.userId === userId && peer.deviceId !== except && peer.ws.readyState === 1) {
				peer.ws.send(text);
			}
		}
	}

	/** @param {string} deviceId @param {object} message */
	sendTo(deviceId, message) {
		const peer = this.sockets.get(deviceId);
		if (peer?.ws.readyState === 1) {
			peer.ws.send(JSON.stringify(message));
			return true;
		}
		return false;
	}

	/** A revoked device is disconnected at once, and its account's other devices are told. */
	revoke(userId, deviceId) {
		this.sockets.get(deviceId)?.ws.close(CLOSE_REVOKED, 'device revoked');
		this.broadcast(userId, { t: 'revoked', deviceId }, deviceId);
	}

	/** Closes every socket of an account (its password changed, or it signed out everywhere). */
	dropUser(userId) {
		for (const peer of [...this.sockets.values()]) {
			if (peer.userId === userId) {
				peer.ws.close(CLOSE_UNAUTHORIZED, 'signed out');
			}
		}
	}

	sweep() {
		for (const peer of this.sockets.values()) {
			if (!peer.alive) {
				peer.ws.terminate();
				continue;
			}
			peer.alive = false;
			try {
				peer.ws.ping();
			} catch {
				// closing
			}
		}
	}

	snapshot() {
		return {
			online: this.sockets.size,
			...this.stats,
			sessions: Object.fromEntries([...this.sessions].map(([sid, s]) => [sid, { ...s }])),
		};
	}

	close() {
		this.closed = true;
		clearInterval(this.timer);
		for (const peer of this.sockets.values()) {
			peer.ws.close(1001, 'shutting down');
		}
		this.sockets.clear();
		this.wss.close();
	}
}
