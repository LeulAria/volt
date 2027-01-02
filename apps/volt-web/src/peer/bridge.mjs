/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's peer bridge. It keeps one signaling socket to the control plane, answers offers
// from devices of the same account, runs the handshake on each new data channel and, once a
// device has proved itself, forwards its streams to Volt's agent server on this computer.
//
// The control plane decides who may send an offer. It does not decide who is let in: that is the
// handshake's job, against the keys in this computer's own trust list and the secret of a QR code
// this computer made. A control plane that lied could stop devices from connecting; it could not
// connect one.

import { EventEmitter } from 'node:events';
import { hostname } from 'node:os';
import nodeDataChannel from 'node-datachannel';
import { WebSocket } from 'ws';
import { b64u, equalBytes, randomBytes, unb64u } from '../shared/bytes.mjs';
import {
	cleanName, clientSigned, desktopSigned, fingerprintBytes, HANDSHAKE_TIMEOUT_MS, NONCE_BYTES, PAIR_SECRET_BYTES, PAIRING_TTL_MS, pairingLink, pairProofInput,
	parseHello, PEER_CHANNEL_LABEL, sdpFingerprint, transcriptHash
} from '../shared/handshake.mjs';
import { controlPlaneProof, deviceIdOf, hmacMatches, sign, verify } from '../shared/identity.mjs';
import { CHANNEL_LOW_WATER_BYTES, Mux } from '../shared/mux.mjs';
import { RateLimiter } from '../server/security.mjs';
import { forwardStream } from './forward.mjs';

const MAX_SESSIONS = 16;
const MAX_OPEN_TICKETS = 5;
const CONNECT_TIMEOUT_MS = 30_000;
const PING_EVERY_MS = 15_000;
const SIGNAL_PING_MS = 20_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const HTTP_POLL_WAIT_S = 20;
const HTTP_BATCH_MS = 100;
const HTTP_MAX_BATCH = 64;

/** The W3C `iceServers` the control plane hands out, as libdatachannel takes them. */
export function toNativeIceServers(iceServers, rewrite = {}) {
	const out = [];
	for (const server of iceServers ?? []) {
		for (const url of [].concat(server.urls ?? [])) {
			const match = /^(stun|turn|turns):(\[[^\]]+\]|[^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/i.exec(String(url));
			if (!match) {
				continue;
			}
			const scheme = match[1].toLowerCase();
			const host = rewrite[match[2]] ?? match[2];
			const port = Number(match[3] ?? (scheme === 'turns' ? 5349 : 3478));
			if (scheme === 'stun') {
				out.push(`stun:${host}:${port}`);
			} else if (server.username && server.credential) {
				out.push({ hostname: host, port, username: String(server.username), password: String(server.credential), relayType: scheme === 'turns' ? 'TurnTls' : match[4] === 'tcp' ? 'TurnTcp' : 'TurnUdp' });
			}
		}
	}
	return out;
}

function backoff(attempt) {
	const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(attempt, 10));
	return Math.round(ceiling / 2 + Math.random() * ceiling / 2);
}

/**
 * @typedef {object} IBridgeOptions
 * @property {import('./state.mjs').PeerState} state
 * @property {import('./agent.mjs').AgentLink} agent
 * @property {string} [name]                       this computer's name in device lists
 * @property {(message: string) => void} [log]
 * @property {{ portRangeBegin?: number, portRangeEnd?: number, bindAddress?: string, relayOnly?: boolean, iceRewrite?: Record<string, string> }} [rtc]
 */

export class PeerBridge extends EventEmitter {

	/** @param {IBridgeOptions} options */
	constructor(options) {
		super();
		this.state = options.state;
		this.agent = options.agent;
		this.name = cleanName(options.name, hostname().replace(/\.(local|lan|home)$/i, '').replace(/-/g, ' ') || 'Computer');
		this.log = options.log ?? (() => { });
		this.rtc = options.rtc ?? {};
		/** @type {Map<string, PeerSession>} by signaling session id */
		this.sessions = new Map();
		/** Pairing tickets this computer made: the secret never leaves this map and the QR code. @type {Map<string, { secret: Uint8Array, expiresAt: number, claimedBy?: string }>} */
		this.tickets = new Map();
		this.handshakeFailures = new RateLimiter({ limit: 5, windowMs: 10 * 60_000 });
		this.pairFailures = new RateLimiter({ limit: 10, windowMs: 10 * 60_000 });
		this.grants = new RateLimiter({ limit: 6, windowMs: 60 * 60_000 });
		this.signal = undefined;
		this.signalState = 'offline';
		this.attempt = 0;
		this.stopped = true;
		this.ice = undefined;
		this.totals = { accepted: 0, refused: 0, paired: 0 };
	}

	//#region Control plane

	/**
	 * A request to the control plane, under its base URL (which may have a path: `https://getvolt.dev/p2p`).
	 * @param {string} path
	 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, bearer?: boolean, timeoutMs?: number, abort?: AbortSignal }} [init]
	 */
	async api(path, init = {}) {
		const account = this.state.account();
		if (!account) {
			throw new Error('Not signed in. Run `volt-peer login` first.');
		}
		const timeout = AbortSignal.timeout(init.timeoutMs ?? 15_000);
		const res = await fetch(account.url + path, {
			method: init.method ?? 'GET',
			headers: {
				...(init.bearer === false ? {} : { Authorization: `Bearer ${account.token}` }),
				...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
				...init.headers,
			},
			...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
			signal: init.abort ? AbortSignal.any([timeout, init.abort]) : timeout,
		});
		const body = await res.json().catch(() => undefined);
		if (!res.ok) {
			throw Object.assign(new Error(body?.message ?? `The control plane answered ${res.status}.`), { status: res.status, code: body?.error });
		}
		return body;
	}

	/** Makes sure this computer is on the account's device list, under its own key. */
	async register() {
		const identity = this.identity ??= await this.state.identity();
		const { nonce } = await this.api('/api/devices/challenge');
		const sig = b64u(await sign(identity.privateKey, controlPlaneProof('register', identity.id, nonce)));
		await this.api('/api/devices', { method: 'POST', body: { id: identity.id, publicKey: identity.publicKeyText, name: this.name, kind: 'desktop', platform: `${process.platform} ${process.arch}`, nonce, sig } });
		const config = await this.api('/api/config');
		this.publicUrl = String(config.publicUrl);
		// The page a pairing link opens: `<site>/connect` on getvolt.dev, `<origin>/pair` on a Volt Web server.
		this.pairUrl = typeof config.pairUrl === 'string' && /^https?:\/\//.test(config.pairUrl) ? config.pairUrl : `${this.publicUrl.replace(/\/+$/, '')}/pair`;
		this.signalMode = config.signal === 'http' ? 'http' : 'ws';
		return identity;
	}

	async iceServers() {
		if (this.ice && this.ice.until > Date.now()) {
			return this.ice.servers;
		}
		try {
			const body = await this.api('/api/ice');
			this.ice = { servers: toNativeIceServers(body.iceServers, this.rtc.iceRewrite), until: Date.now() + Math.max(30, Number(body.ttl ?? 600) / 2) * 1000 };
		} catch (err) {
			this.log(`[volt-peer] could not get ICE servers: ${err.message}`);
			this.ice = { servers: [], until: Date.now() + 15_000 };
		}
		return this.ice.servers;
	}

	//#endregion

	//#region Lifecycle

	async start() {
		this.stopped = false;
		await this.agent.tunnelPort();
		await this.register();
		this.state.audit('bridge.started', { deviceId: this.identity.id });
		this.connect();
	}

	async stop() {
		this.stopped = true;
		clearTimeout(this.retryTimer);
		clearInterval(this.signalPing);
		for (const session of [...this.sessions.values()]) {
			session.close('shutting_down', 'Volt is closing on the computer.');
		}
		// What the sessions said last (their `bye`s) goes out before signaling stops.
		await this.flushSignals()?.catch(() => undefined);
		clearTimeout(this.flushTimer);
		this.httpRun?.abort.abort();
		this.httpRun = undefined;
		this.signal?.close();
		this.agent.close();
		this.state.audit('bridge.stopped');
	}

	connect() {
		if (this.stopped) {
			return;
		}
		if (this.signalMode === 'http') {
			void this.connectHttp();
			return;
		}
		const account = this.state.account();
		this.setSignalState('connecting');
		const ws = this.signal = new WebSocket(account.url.replace(/^http/, 'ws') + '/api/signal', { headers: { Authorization: `Bearer ${account.token}` }, perMessageDeflate: false, handshakeTimeout: 15_000 });
		let alive = true;
		ws.on('message', data => {
			alive = true;
			let message;
			try {
				message = JSON.parse(data.toString('utf8'));
			} catch {
				return;
			}
			void this.onSignal(ws, message).catch(err => this.log(`[volt-peer] signaling: ${err.message}`));
		});
		ws.on('unexpected-response', (_req, res) => {
			if (res.statusCode === 401) {
				this.signedOut('The control plane no longer accepts this computer\'s session. Sign in again.');
			}
			ws.terminate();
		});
		ws.on('error', () => { /* close follows */ });
		ws.on('close', code => {
			clearInterval(this.signalPing);
			if (this.signal !== ws) {
				return;
			}
			this.signal = undefined;
			if (code === 4403) {
				this.signedOut('This computer was removed from the account.');
				return;
			}
			if (code === 4401) {
				this.signedOut('This computer was signed out.');
				return;
			}
			if (!this.stopped) {
				const delay = backoff(this.attempt++);
				this.setSignalState('waiting');
				this.retryTimer = setTimeout(() => this.connect(), delay);
			}
		});
		clearInterval(this.signalPing);
		this.signalPing = setInterval(() => {
			if (!alive) {
				ws.terminate();
				return;
			}
			alive = false;
			if (ws.readyState === WebSocket.OPEN) {
				ws.send('{"t":"ping"}');
			}
		}, SIGNAL_PING_MS);
	}

	/**
	 * HTTP signaling (getvolt.dev): proves this computer's key for a signal token, then long-polls.
	 * Online while it polls. A refused token is opened again once; refused again, or an account
	 * session the control plane no longer takes, means signed out.
	 */
	async connectHttp() {
		this.httpRun?.abort.abort();
		const run = this.httpRun = { token: '', abort: new AbortController() };
		const current = () => this.httpRun === run && !this.stopped;
		this.setSignalState('connecting');
		let reopened = false;
		try {
			for (; ;) {
				const identity = this.identity;
				const { nonce } = await this.api('/api/signal/challenge', { method: 'POST', body: { deviceId: identity.id }, abort: run.abort.signal });
				const sig = b64u(await sign(identity.privateKey, controlPlaneProof('signal', identity.id, String(nonce))));
				const opened = await this.api('/api/signal/open', { method: 'POST', body: { deviceId: identity.id, nonce, sig }, abort: run.abort.signal });
				if (!current()) {
					return;
				}
				run.token = String(opened.token);
				this.attempt = 0;
				this.setSignalState('online');
				void this.flushSignals();
				let cursor = 0;
				for (; ;) {
					let answer;
					try {
						answer = await this.api(`/api/signal/poll?after=${cursor}&wait=${HTTP_POLL_WAIT_S}`, { bearer: false, headers: { 'X-Volt-Signal': run.token }, timeoutMs: (HTTP_POLL_WAIT_S + 15) * 1000, abort: run.abort.signal });
					} catch (err) {
						if (err?.status === 401 && current()) {
							if (reopened) {
								this.signedOut('The control plane no longer accepts this computer\'s session. Sign in again.');
								return;
							}
							reopened = true;
							break;
						}
						throw err;
					}
					if (!current()) {
						return;
					}
					reopened = false;
					cursor = Number(answer?.cursor) || cursor;
					for (const message of Array.isArray(answer?.messages) ? answer.messages : []) {
						void this.onSignal(undefined, message).catch(err => this.log(`[volt-peer] signaling: ${err.message}`));
					}
				}
				this.setSignalState('connecting');
			}
		} catch (err) {
			if (!current()) {
				return;
			}
			this.httpRun = undefined;
			if (err?.status === 401) {
				this.signedOut('The control plane no longer accepts this computer\'s session. Sign in again.');
			} else if (err?.status === 403 && err.code === 'device_revoked') {
				this.signedOut('This computer was removed from the account.');
			} else {
				const delay = backoff(this.attempt++);
				this.setSignalState('waiting');
				this.retryTimer = setTimeout(() => this.connect(), delay);
			}
		}
	}

	/** Sends what waits for HTTP signaling, in batches; resolves when it went. */
	flushSignals() {
		const run = this.httpRun;
		if (!run?.token || !this.outbox?.length) {
			return undefined;
		}
		clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
		const sends = [];
		while (this.outbox.length) {
			const batch = this.outbox.splice(0, HTTP_MAX_BATCH);
			sends.push(this.api('/api/signal/send', { method: 'POST', bearer: false, headers: { 'X-Volt-Signal': run.token }, body: { messages: batch } }).catch(err => {
				if (err?.status === 401 && this.httpRun === run) {
					// The token went while these were on the way: they go with the next one.
					this.outbox.unshift(...batch);
				} else {
					this.log(`[volt-peer] could not send signaling messages: ${err.message}`);
				}
			}));
		}
		return Promise.all(sends);
	}

	signedOut(reason) {
		this.stopped = true;
		this.setSignalState('signed-out');
		this.state.audit('bridge.signed_out', { reason });
		this.log(`[volt-peer] ${reason}`);
		this.emit('signed-out', reason);
	}

	setSignalState(state) {
		if (this.signalState !== state) {
			this.signalState = state;
			this.emit('signal-state', state);
		}
	}

	async onSignal(ws, message) {
		switch (message.t) {
			case 'challenge': {
				const sig = b64u(await sign(this.identity.privateKey, controlPlaneProof('signal', this.identity.id, String(message.nonce))));
				ws.send(JSON.stringify({ t: 'hello', deviceId: this.identity.id, sig }));
				return;
			}
			case 'welcome':
				this.attempt = 0;
				this.setSignalState('online');
				return;
			case 'signal':
				return this.onPeerSignal(String(message.from), String(message.sid), message.data);
			case 'revoked':
				// The account removed a device: it is no longer welcome here either.
				await this.revoke(String(message.deviceId), 'removed from the account');
				return;
			case 'pairing-claimed': {
				const ticket = this.tickets.get(String(message.pairId));
				if (ticket) {
					ticket.claimedBy = String(message.deviceId);
				}
				this.emit('pairing-claimed', { pairId: message.pairId, deviceId: message.deviceId, name: cleanName(message.name, 'Device') });
				return;
			}
		}
	}

	sendSignal(to, sid, data) {
		if (this.signalMode === 'http') {
			(this.outbox ??= []).push({ to, sid, data });
			// Candidates trickle: collect them for a moment. An answer goes now, with what waited.
			if (data?.type !== 'candidate' || this.outbox.length >= HTTP_MAX_BATCH) {
				queueMicrotask(() => void this.flushSignals());
			} else if (!this.flushTimer) {
				this.flushTimer = setTimeout(() => { this.flushTimer = undefined; void this.flushSignals(); }, HTTP_BATCH_MS);
			}
			return;
		}
		if (this.signal?.readyState === WebSocket.OPEN) {
			this.signal.send(JSON.stringify({ t: 'signal', to, sid, data }));
		}
	}

	async onPeerSignal(from, sid, data) {
		const existing = this.sessions.get(sid);
		if (data?.type === 'offer' && typeof data.sdp === 'string') {
			if (existing) {
				return;
			}
			if (this.sessions.size >= MAX_SESSIONS) {
				this.sendSignal(from, sid, { type: 'refused', code: 'busy' });
				return;
			}
			// A device that keeps failing the handshake is not answered at all for a while.
			if (this.handshakeFailures.blocked(from)) {
				this.totals.refused++;
				this.sendSignal(from, sid, { type: 'refused', code: 'rate_limited' });
				return;
			}
			const session = new PeerSession(this, sid, from);
			this.sessions.set(sid, session);
			await session.start(data.sdp);
		} else if (existing && existing.from === from) {
			if (data?.type === 'candidate') {
				existing.addCandidate(data);
			} else if (data?.type === 'bye') {
				existing.close('bye', 'The device closed the connection.');
			}
		}
	}

	//#endregion

	//#region Pairing and trust

	/** A new pairing ticket: registered with the control plane, its secret kept here and in the link only. */
	async createPairing() {
		const now = Date.now();
		for (const [id, ticket] of this.tickets) {
			if (ticket.expiresAt <= now) {
				this.tickets.delete(id);
			}
		}
		if (this.tickets.size >= MAX_OPEN_TICKETS) {
			throw new Error('Too many pairing codes are open. Wait for one to run out.');
		}
		const { pairId, expiresAt, pairUrl } = await this.api('/api/pairings', { method: 'POST', body: {} });
		const secret = randomBytes(PAIR_SECRET_BYTES);
		this.tickets.set(pairId, { secret, expiresAt: Math.min(expiresAt, now + PAIRING_TTL_MS) });
		this.state.audit('pairing.created', { pairId });
		const page = typeof pairUrl === 'string' && /^https?:\/\//.test(pairUrl) ? pairUrl : this.pairUrl;
		return { pairId, expiresAt, link: pairingLink(page, { desktopId: this.identity.id, desktopKey: this.identity.publicKeyText, pairId, secret: b64u(secret), name: this.name }) };
	}

	/** Removes a device: its session ends now, its key is refused from here on, and its Volt device token is revoked. */
	async revoke(deviceId, reason = 'removed on this computer', except = undefined) {
		const device = this.state.device(deviceId);
		const changed = this.state.revoke(deviceId);
		for (const session of [...this.sessions.values()]) {
			if (session !== except && (session.deviceId === deviceId || session.from === deviceId)) {
				session.close('revoked', 'This device was removed.');
			}
		}
		if (device?.agentDeviceId) {
			await this.agent.revokeDevice(device.agentDeviceId).catch(() => false);
		}
		if (changed) {
			this.state.audit('device.revoked', { deviceId, name: device?.name, reason });
			this.emit('devices');
		}
		return changed;
	}

	/** The agent server stopped answering: find it again (Volt restarts it when it updates) and point the sessions at it. */
	async refreshAgent() {
		this.refreshing ??= (async () => {
			try {
				await new Promise(resolve => setTimeout(resolve, 500));
				this.agent.close();
				this.agent.tunnel = 0;
				const port = await this.agent.tunnelPort();
				for (const session of this.sessions.values()) {
					if (session.forward) {
						session.forward.port = port;
					}
				}
				this.log(`[volt-peer] Volt's agent server answers on port ${port} now`);
			} catch (err) {
				this.log(`[volt-peer] Volt's agent server is not answering: ${err.message}`);
			} finally {
				this.refreshing = undefined;
			}
		})();
		return this.refreshing;
	}

	/** Whether Volt's own Devices list still has the entry made for this device. Removing it there removes it here. */
	async stillListed(device) {
		if (!device.agentDeviceId) {
			return true;
		}
		try {
			return (await this.agent.deviceIds()).has(device.agentDeviceId);
		} catch {
			// The agent server is not answering: the forwarder will fail on its own.
			return true;
		}
	}

	//#endregion

	status() {
		const account = this.state.account();
		return {
			account: account ? { url: account.url, email: account.email, name: account.name ?? null, image: account.image ?? null } : null,
			deviceId: this.identity?.id,
			name: this.name,
			signaling: this.signalState,
			transport: this.signalMode ?? 'ws',
			publicUrl: this.publicUrl,
			pairUrl: this.pairUrl,
			totals: { ...this.totals },
			sessions: [...this.sessions.values()].map(session => session.describe()),
			devices: this.state.devices().map(device => ({ id: device.id, name: device.name, kind: device.kind, pairedAt: device.pairedAt, lastSeenAt: device.lastSeenAt, revoked: !!device.revokedAt })),
		};
	}
}

class PeerSession {

	/** @param {PeerBridge} bridge @param {string} sid @param {string} from the device the control plane authenticated */
	constructor(bridge, sid, from) {
		this.bridge = bridge;
		this.sid = sid;
		this.from = from;
		this.phase = 'connecting';
		this.startedAt = Date.now();
		this.counters = { httpRequests: 0, sockets: 0 };
		this.closed = false;
	}

	async start(offerSdp) {
		const { bridge } = this;
		this.timer = setTimeout(() => this.close('timeout', 'The device did not connect in time.'), CONNECT_TIMEOUT_MS);
		try {
			this.offerFingerprint = sdpFingerprint(offerSdp);
			const pc = this.pc = new nodeDataChannel.PeerConnection(`volt-peer-${this.sid}`, {
				iceServers: await bridge.iceServers(),
				...(bridge.rtc.relayOnly ? { iceTransportPolicy: 'relay' } : {}),
				...(bridge.rtc.portRangeBegin ? { portRangeBegin: bridge.rtc.portRangeBegin, portRangeEnd: bridge.rtc.portRangeEnd ?? bridge.rtc.portRangeBegin + 100 } : {}),
				...(bridge.rtc.bindAddress ? { bindAddress: bridge.rtc.bindAddress } : {}),
			});
			pc.onLocalDescription((sdp, type) => bridge.sendSignal(this.from, this.sid, { type, sdp }));
			pc.onLocalCandidate((candidate, mid) => bridge.sendSignal(this.from, this.sid, { type: 'candidate', candidate, mid }));
			pc.onStateChange(state => {
				if (state === 'failed' || state === 'closed') {
					this.close('disconnected', 'The connection was lost.');
				}
			});
			pc.onDataChannel(channel => this.onChannel(channel));
			pc.setRemoteDescription(offerSdp, 'offer');
		} catch (err) {
			bridge.log(`[volt-peer] could not answer ${this.from}: ${err.message}`);
			this.close('bad_offer', 'The offer could not be answered.');
		}
	}

	addCandidate(data) {
		if (this.closed || typeof data.candidate !== 'string' || !data.candidate) {
			return;
		}
		try {
			this.pc.addRemoteCandidate(data.candidate, String(data.mid ?? data.sdpMid ?? '0'));
		} catch {
			// a candidate this stack cannot use (an mDNS name of another network, IPv6 without a route)
		}
	}

	onChannel(channel) {
		if (this.channel || channel.getLabel() !== PEER_CHANNEL_LABEL) {
			channel.close();
			return;
		}
		this.channel = channel;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.deny('timeout', 'The handshake took too long.'), HANDSHAKE_TIMEOUT_MS);
		this.phase = 'handshake';
		channel.onClosed(() => this.close('disconnected', 'The connection was lost.'));
		channel.onError(() => this.close('disconnected', 'The connection failed.'));
		channel.onMessage(message => {
			if (typeof message === 'string') {
				void this.onControl(message).catch(err => {
					this.bridge.log(`[volt-peer] handshake with ${this.from} failed: ${err.message}`);
					this.deny('bad_handshake', 'The handshake failed.');
				});
			} else if (this.mux) {
				this.mux.receive(message instanceof Uint8Array ? message : new Uint8Array(message));
			} else {
				// Nothing but the handshake is read from a device that has not proved itself.
				this.deny('bad_handshake', 'Sent data before the handshake.');
			}
		});
	}

	send(message) {
		if (!this.closed && this.channel?.isOpen()) {
			this.channel.sendMessage(JSON.stringify(message));
		}
	}

	async onControl(text) {
		if (text.length > 4096) {
			throw new Error('control message too large');
		}
		const message = JSON.parse(text);
		if (this.phase === 'handshake' && message.t === 'hello') {
			return this.onHello(message);
		}
		if (this.phase === 'challenged' && message.t === 'auth') {
			return this.onAuth(message);
		}
		if (this.phase === 'ready' && message.t === 'grant') {
			// The device's Volt token ran out or was lost: it is still trusted here, so it gets another.
			return this.send({ t: 'grant', grant: await this.grant() });
		}
		if (this.phase === 'ready' && message.t === 'bye') {
			return this.close('bye', 'The device closed the connection.');
		}
		throw new Error(`unexpected "${String(message.t)}" in phase ${this.phase}`);
	}

	async onHello(message) {
		const { bridge } = this;
		const hello = parseHello(message);
		// The id is the key's hash, and it is the device the control plane authenticated for this offer.
		if (hello.deviceId !== await deviceIdOf(hello.publicKey) || hello.deviceId !== this.from) {
			throw new Error('the device id does not match');
		}
		this.hello = hello;
		this.deviceId = hello.deviceId;
		// The certificate the DTLS layer actually verified, which must be the one the offer named.
		const remoteFingerprint = fingerprintBytes(this.pc.remoteFingerprint().value);
		if (!equalBytes(remoteFingerprint, this.offerFingerprint)) {
			throw new Error('the certificate is not the offer\'s');
		}
		const desktopNonce = randomBytes(NONCE_BYTES);
		this.transcript = await transcriptHash({
			desktopId: bridge.identity.id, clientId: hello.deviceId, desktopKey: bridge.identity.publicKey, clientKey: hello.publicKey,
			desktopFingerprint: sdpFingerprint(this.pc.localDescription().sdp), clientFingerprint: remoteFingerprint,
			clientNonce: hello.nonce, desktopNonce,
		});
		this.phase = 'challenged';
		this.send({ t: 'challenge', deviceId: bridge.identity.id, publicKey: bridge.identity.publicKeyText, nonce: b64u(desktopNonce), sig: b64u(await sign(bridge.identity.privateKey, desktopSigned(this.transcript))) });
	}

	async onAuth(message) {
		const { bridge, hello } = this;
		const { state } = bridge;
		if (!await verify(hello.publicKey, unb64u(String(message.sig ?? '')), clientSigned(this.transcript))) {
			return this.deny('bad_signature', 'The device could not prove its identity.');
		}
		let device = state.device(hello.deviceId);
		if (device && device.publicKey !== b64u(hello.publicKey)) {
			return this.deny('bad_signature', 'The device could not prove its identity.');
		}
		// A removed device comes back only the way it first came: with a new QR code made here.
		const hasTicket = !!hello.pairId && bridge.tickets.has(hello.pairId);
		if (device?.revokedAt && !hasTicket) {
			return this.deny('revoked', 'This device was removed. Pair it again with a new code from the computer.', false);
		}
		if (device && !device.revokedAt && !await bridge.stillListed(device)) {
			// This session is told why before it is closed; the device's other sessions end now.
			await bridge.revoke(device.id, 'removed in Volt\'s Devices list', this);
			return this.deny('revoked', 'This device was removed. Pair it again with a new code from the computer.', false);
		}
		let paired = false;
		if (!device || device.revokedAt) {
			// A key this computer has never seen: it must hold the secret of a QR code made here,
			// still valid and not yet used.
			if (bridge.pairFailures.blocked('all')) {
				return this.deny('rate_limited', 'Too many failed pairings. Wait a few minutes.');
			}
			const ticket = hello.pairId ? bridge.tickets.get(hello.pairId) : undefined;
			let proven = false;
			if (ticket && ticket.expiresAt > Date.now() && (!ticket.claimedBy || ticket.claimedBy === hello.deviceId)) {
				try {
					proven = await hmacMatches(ticket.secret, pairProofInput(this.transcript, hello.pairId), unb64u(String(message.pairProof ?? '')));
				} catch {
					proven = false;
				}
			}
			if (!proven) {
				bridge.pairFailures.hit('all');
				state.audit('pairing.refused', { deviceId: hello.deviceId, name: hello.name, reason: ticket ? (ticket.expiresAt <= Date.now() ? 'expired' : 'bad proof') : 'unknown or used ticket' });
				return this.deny('not_paired', 'This device is not paired with the computer. Scan a new QR code from the computer.');
			}
			// Single use: the ticket is gone before anything else happens.
			bridge.tickets.delete(hello.pairId);
			device = { id: hello.deviceId, publicKey: b64u(hello.publicKey), name: hello.name, kind: hello.kind, pairedAt: Date.now() };
			state.trust(device);
			state.audit('device.paired', { deviceId: device.id, name: device.name, kind: device.kind, pairId: hello.pairId });
			bridge.totals.paired++;
			bridge.emit('devices');
			paired = true;
		}
		let grant;
		if (paired || message.wantGrant === true) {
			grant = await this.grant();
		}
		clearTimeout(this.timer);
		this.phase = 'ready';
		this.readyAt = Date.now();
		state.update(device.id, { lastSeenAt: this.readyAt, name: hello.name });
		bridge.totals.accepted++;
		const channel = this.channel;
		// One object for the session's lifetime: its port follows the agent server.
		const forward = this.forward = {
			port: await bridge.agent.tunnelPort(),
			source: `peer-${device.id}`,
			counters: this.counters,
			onUnreachable: () => void bridge.refreshAgent(),
			onSocketClosed: code => {
				// 4401: the agent server no longer accepts this device's token.
				if (code === 4401) {
					void this.recheck();
				}
			},
		};
		this.mux = new Mux({ send: frame => { channel.sendMessageBinary(frame); }, bufferedAmount: () => channel.bufferedAmount(), setLowWater: bytes => channel.setBufferedAmountLowThreshold(bytes) }, {
			role: 'server',
			onStream: (stream, header) => forwardStream(stream, header, forward),
			onFatal: err => {
				bridge.log(`[volt-peer] ${device.id} broke the protocol: ${err.message}`);
				this.close('protocol', 'The connection was closed after a protocol error.');
			},
		});
		channel.setBufferedAmountLowThreshold(CHANNEL_LOW_WATER_BYTES);
		channel.onBufferedAmountLow(() => this.mux?.drained());
		this.pinger = setInterval(() => {
			this.mux?.ping(10_000).then(ms => { this.rttMs = ms; }, () => this.close('timeout', 'The device stopped answering.'));
		}, PING_EVERY_MS);
		const pair = this.pc.getSelectedCandidatePair();
		state.audit('session.opened', { deviceId: device.id, name: device.name, sid: this.sid, paired, path: pair ? `${pair.local.type}/${pair.remote.type}` : 'unknown', remote: pair ? `${pair.remote.address}:${pair.remote.port}` : undefined });
		this.send({ t: 'ready', name: bridge.name, ...(grant ? { grant } : {}) });
		bridge.emit('session', this.describe());
	}

	/** A Volt device token for this device, replacing the one it had. */
	async grant() {
		const { bridge } = this;
		const device = bridge.state.device(this.deviceId);
		if (!bridge.grants.take(device.id)) {
			throw new Error('too many token requests');
		}
		if (device.agentDeviceId) {
			await bridge.agent.revokeDevice(device.agentDeviceId).catch(() => false);
		}
		const issued = await bridge.agent.issueDeviceToken({ label: device.name, kind: device.kind === 'phone' ? 'mobile' : device.kind === 'tablet' ? 'tablet' : 'web', source: `peer-${device.id}` });
		bridge.state.update(device.id, { agentDeviceId: issued.deviceId });
		bridge.state.audit('device.token_issued', { deviceId: device.id, agentDeviceId: issued.deviceId });
		return issued;
	}

	async recheck() {
		const device = this.bridge.state.device(this.deviceId);
		if (device && !await this.bridge.stillListed(device)) {
			await this.bridge.revoke(device.id, 'removed in Volt\'s Devices list');
		}
	}

	/** Refuses the device and counts the failure against it. */
	deny(code, message, count = true) {
		if (this.closed) {
			return;
		}
		if (count) {
			this.bridge.handshakeFailures.hit(this.from);
		}
		this.bridge.totals.refused++;
		this.bridge.state.audit('session.refused', { deviceId: this.from, sid: this.sid, code });
		this.send({ t: 'denied', code, message });
		// Let the refusal reach the device before the channel goes.
		setTimeout(() => this.close(code, message), 150);
	}

	describe() {
		let pair;
		let rtt;
		let bytes;
		try {
			pair = this.closed ? undefined : this.pc?.getSelectedCandidatePair();
			rtt = this.closed ? undefined : this.pc?.rtt();
			bytes = this.closed ? undefined : { sent: this.pc.bytesSent(), received: this.pc.bytesReceived() };
		} catch {
			// the connection is closing
		}
		return {
			sid: this.sid,
			deviceId: this.deviceId ?? this.from,
			name: this.hello?.name,
			phase: this.phase,
			startedAt: this.startedAt,
			...(this.readyAt ? { readyAt: this.readyAt, setupMs: this.readyAt - this.startedAt } : {}),
			...(pair ? { local: { type: pair.local.type, address: pair.local.address, port: pair.local.port, transport: pair.local.transportType }, remote: { type: pair.remote.type, address: pair.remote.address, port: pair.remote.port, transport: pair.remote.transportType }, relayed: pair.local.type === 'relay' || pair.remote.type === 'relay' } : {}),
			...(typeof rtt === 'number' && rtt >= 0 ? { iceRttMs: rtt } : {}),
			...(this.rttMs !== undefined ? { rttMs: Math.round(this.rttMs * 10) / 10 } : {}),
			...(bytes ? { bytes } : {}),
			...(this.mux ? { mux: { ...this.mux.stats, open: this.mux.streams.size } } : {}),
			requests: { ...this.counters },
		};
	}

	close(code, reason) {
		if (this.closed) {
			return;
		}
		const summary = this.describe();
		this.closed = true;
		this.phase = 'closed';
		clearTimeout(this.timer);
		clearInterval(this.pinger);
		this.mux?.close(reason);
		this.bridge.sessions.delete(this.sid);
		if (this.readyAt) {
			this.bridge.state.audit('session.closed', { deviceId: this.deviceId, sid: this.sid, code, seconds: Math.round((Date.now() - this.readyAt) / 1000), requests: this.counters, bytes: summary.bytes });
		}
		const { channel, pc } = this;
		this.channel = undefined;
		this.pc = undefined;
		// libdatachannel calls back from its own threads: close on a later tick, outside any callback.
		setImmediate(() => {
			try { channel?.close(); } catch { /* already closed */ }
			try { pc?.close(); } catch { /* already closed */ }
		});
		this.bridge.emit('session-closed', { sid: this.sid, deviceId: this.deviceId ?? this.from, code });
	}
}

/** Frees libdatachannel's threads so the process can exit. */
export function cleanupRtc() {
	try {
		nodeDataChannel.cleanup();
	} catch {
		// nothing was started
	}
}
