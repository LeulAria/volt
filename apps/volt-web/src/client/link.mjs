/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// One device's connection to one computer: a WebRTC data channel negotiated through the control
// plane, the handshake that proves both ends, and the mux that carries requests and sockets. When
// the connection drops it is made again at once, then with a growing wait between attempts; what
// ran on top of it (Volt's client, the workbench's sockets) resumes by itself.
//
// A drop is found fast (the browser's own connection states, the channel closing, a heartbeat the
// computer stops answering) and answered with a new connection and the full handshake, with this
// device's own key: the computer's WebRTC library does not restart ICE on a connection it has
// ("ICE restart is not supported", libdatachannel), so there is no shorter way back, and none
// that proves less.

import { b64u, randomBytes, unb64u } from '../shared/bytes.mjs';
import { clientSigned, desktopSigned, HANDSHAKE_TIMEOUT_MS, NONCE_BYTES, pairProofInput, PEER_CHANNEL_LABEL, PEER_PROTOCOL_VERSION, sdpFingerprint, transcriptHash } from '../shared/handshake.mjs';
import { deviceIdOf, hmacSha256, sign, verify } from '../shared/identity.mjs';
import { CHANNEL_LOW_WATER_BYTES, Mux } from '../shared/mux.mjs';
import { FINAL_CODES, reconnectDelay } from './reconnect.mjs';
import { TunnelSocket, tunnelFetch } from './tunnel.mjs';

const CONNECT_TIMEOUT_MS = 20_000;
/** The heartbeat of a ready connection: a computer that stops answering is noticed within these two together. */
const PING_EVERY_MS = 4_000;
const PING_TIMEOUT_MS = 3_000;
/** A connection there is reason to doubt (the browser lost the path, the page woke up) is asked at once, and not waited on for long. */
const PROBE_TIMEOUT_MS = 1_500;
/** A connection that stayed up this long was a good one: the waits after its drop start over. */
const STABLE_AFTER_MS = 5_000;
/** An attempt older than this when the network changes was begun on a path that is gone: it starts over. */
const STALLED_ATTEMPT_MS = 3_000;
/** A heartbeat's timer that ran this much past its time says the page was not running, not that the computer is gone. */
const LATE_TIMER_MS = 400;
/** Wake-ups closer together than this count as one. */
const NUDGE_GAP_MS = 1_000;
/** The computer said this device failed too often: not asked again before this. */
const RATE_LIMITED_WAIT_MS = 30_000;

export class PeerError extends Error {
	/** @param {string} code @param {string} message */
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

/**
 * @typedef {object} ILinkOptions
 * @property {import('./signal.mjs').SignalClient} signal
 * @property {{ id: string, publicKey: Uint8Array, privateKey: CryptoKey }} identity   this device
 * @property {{ id: string, publicKey: string, name?: string }} desktop  the computer: its key comes from the QR code, never from the network
 * @property {{ pairId: string, secret: string }} [pairing]   first connection only
 * @property {() => boolean} [wantGrant]   whether this device needs a Volt device token (it has none, or Volt refused it)
 * @property {() => Promise<RTCIceServer[]>} iceServers
 * @property {new (config: RTCConfiguration) => RTCPeerConnection} [RTCPeerConnection]
 * @property {string} name     this device's name in the computer's lists
 * @property {'browser' | 'phone' | 'tablet'} [kind]
 * @property {boolean} [relayOnly]   only through the TURN relay (to test the fallback)
 * @property {() => boolean} [hidden]   whether the page is in the background (default: the document's visibility)
 * @property {(message: string) => void} [log]
 */

/** `idle`, `connecting`, `handshake`, `ready`, `waiting` (between attempts), `failed` (will not retry), `closed`. */
export class PeerLink {

	/** @param {ILinkOptions} options */
	constructor(options) {
		this.options = options;
		this.state = 'idle';
		/** @type {PeerError | undefined} */
		this.error = undefined;
		/** @type {Mux | undefined} */
		this.mux = undefined;
		this.attempt = 0;
		this.connects = 0;
		this.pairing = options.pairing;
		/** @type {Set<(state: string) => void>} */
		this.listeners = new Set();
		/** @type {Set<(grant: any) => void>} */
		this.grantListeners = new Set();
		/** @type {{ resolve: (mux: Mux) => void, reject: (err: Error) => void }[]} */
		this.waiters = [];
		this.closed = false;
		this.timings = {};
		/** When the page last woke up (`performance.now()`): a heartbeat that ran out around then proves nothing. */
		this.wokeAt = -Infinity;
		this.nudgedAt = -Infinity;
		this.onPresence = (deviceId, online) => {
			// The computer came back: do not sit out the rest of the wait.
			if (online && deviceId === options.desktop.id && this.state === 'waiting' && this.error?.code !== 'rate_limited') {
				clearTimeout(this.retryTimer);
				void this.connect();
			}
		};
		options.signal.presenceListeners.add(this.onPresence);
	}

	/** @param {(state: string) => void} listener */
	onState(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** The computer handed this device a Volt device token. @param {(grant: any) => void} listener */
	onGrant(listener) {
		this.grantListeners.add(listener);
		return () => this.grantListeners.delete(listener);
	}

	/** Starts connecting and keeps the connection up until {@link close}. */
	start() {
		if (this.state === 'idle') {
			void this.connect();
		}
	}

	/** The mux of a ready connection; waits for one (rejects when the link gives up or after `timeoutMs`). */
	whenReady(timeoutMs = 30_000) {
		if (this.mux && this.state === 'ready') {
			return Promise.resolve(this.mux);
		}
		if (this.state === 'failed' || this.closed) {
			return Promise.reject(this.error ?? new PeerError('closed', 'The connection is closed.'));
		}
		return new Promise((resolve, reject) => {
			const waiter = {
				resolve: mux => { clearTimeout(timer); resolve(mux); },
				reject: err => { clearTimeout(timer); reject(err); },
			};
			const timer = setTimeout(() => {
				this.waiters = this.waiters.filter(w => w !== waiter);
				reject(new PeerError('timeout', 'Can\'t reach your computer.'));
			}, timeoutMs);
			this.waiters.push(waiter);
		});
	}

	/** @param {string} path @param {Parameters<typeof tunnelFetch>[2]} [init] */
	async fetch(path, init) {
		return tunnelFetch(await this.whenReady(), path, init);
	}

	/**
	 * A socket to the computer's agent server; it opens when the connection is ready.
	 * @param {string} path @param {string[]} [protocols] @param {Record<string, string>} [headers] @param {number} [timeoutMs] how long it waits for the connection
	 */
	socket(path, protocols, headers, timeoutMs = 15_000) {
		return new TunnelSocket(this.whenReady(timeoutMs), path, protocols, headers);
	}

	/** Asks the computer for a fresh Volt device token (the old one ran out or was refused). */
	requestGrant() {
		this.sendControl({ t: 'grant' });
	}

	/**
	 * Something changed that a connection depends on (see `watchWake`), or the person asked (`user`):
	 * a link that waits tries now, a link that looks up is asked whether it still is, and an attempt
	 * begun before the change starts over.
	 * @param {'online' | 'visible' | 'resume' | 'pageshow' | 'network' | 'user'} [reason]
	 */
	nudge(reason = 'user') {
		if (this.closed) {
			return;
		}
		const now = performance.now();
		if (reason === 'visible' || reason === 'resume' || reason === 'pageshow') {
			this.wokeAt = now;
		}
		if (reason !== 'user' && now - this.nudgedAt < NUDGE_GAP_MS) {
			return;
		}
		this.nudgedAt = now;
		if (reason === 'user') {
			// "Try now" is for signaling too: the page's own watcher only hears the browser's events.
			this.options.signal.nudge?.();
		}
		const attempt = this.current;
		if (this.state === 'waiting') {
			// The computer's own "wait a few minutes" is not cut short by a tab coming to the front.
			if (this.error?.code === 'rate_limited' && reason !== 'user') {
				return;
			}
			this.reconnectNow();
		} else if (this.state === 'ready' && attempt) {
			this.probe(attempt, PROBE_TIMEOUT_MS);
		} else if ((this.state === 'connecting' || this.state === 'handshake') && attempt && now - attempt.startedAt >= STALLED_ATTEMPT_MS) {
			this.reconnectNow();
		}
	}

	/** Drops the current connection and makes a new one (used by tests and by "Reconnect"). */
	restart() {
		this.attempt = 0;
		this.reconnectNow();
	}

	/** Drops what there is and connects now. The waits go on from their short end, not from none: wake-ups in a row must not become attempts in a row. */
	reconnectNow() {
		this.teardown();
		clearTimeout(this.retryTimer);
		this.attempt = Math.min(this.attempt, 1);
		this.setState('waiting');
		void this.connect();
	}

	/** Whether the page is in the background, where timers run late and a heartbeat proves nothing. */
	hidden() {
		return this.options.hidden ? this.options.hidden() : globalThis.document?.visibilityState === 'hidden';
	}

	/**
	 * Asks the computer for a sign of life on a ready connection, and drops the connection when
	 * none comes in `timeoutMs`. One at a time.
	 */
	probe(attempt, timeoutMs) {
		if (attempt.done || attempt.probing || !attempt.mux) {
			return;
		}
		attempt.probing = true;
		const hiddenAtStart = this.hidden();
		const asked = performance.now();
		attempt.mux.ping(timeoutMs).then(ms => {
			attempt.probing = false;
			this.rttMs = ms;
		}, () => {
			attempt.probing = false;
			if (attempt.done) {
				return;
			}
			// A timer that ran late (the page was in the background or just came out of it, or its
			// thread was busy loading the workbench) ran before the page could read the answer: that is
			// no proof. Asked once more, now that the page runs.
			if (performance.now() - asked > timeoutMs + LATE_TIMER_MS || hiddenAtStart || this.hidden() || performance.now() - this.wokeAt < timeoutMs) {
				if (!this.hidden()) {
					this.probe(attempt, PROBE_TIMEOUT_MS);
				}
				return;
			}
			this.dropAttempt(attempt, new PeerError('timeout', 'Your computer stopped answering.'));
		});
	}

	close() {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.options.signal.presenceListeners.delete(this.onPresence);
		clearTimeout(this.retryTimer);
		this.sendControl({ t: 'bye' });
		this.teardown();
		this.setState('closed');
		this.settle(new PeerError('closed', 'The connection is closed.'));
	}

	//#region One attempt

	async connect() {
		if (this.closed || this.state === 'connecting' || this.state === 'handshake') {
			return;
		}
		const { options } = this;
		const started = performance.now();
		this.setState('connecting');
		const sid = b64u(randomBytes(12));
		const attempt = this.current = { sid, done: false, startedAt: started };
		const failAttempt = error => {
			if (attempt.done) {
				return;
			}
			attempt.done = true;
			this.afterFailure(error);
		};
		attempt.timer = setTimeout(() => failAttempt(new PeerError('timeout', 'Your computer did not answer in time.')), CONNECT_TIMEOUT_MS);
		try {
			// The relay's addresses are asked for while signaling comes up, not after it.
			const iceServers = Promise.resolve().then(() => options.iceServers()).catch(() => []);
			await options.signal.whenOnline();
			if (attempt.done) {
				return;
			}
			// After a drop, the answer to this offer must not sit behind a long poll begun before it,
			// on a network that may be gone.
			if (this.connects || this.error) {
				options.signal.repoll?.();
			}
			const Ctor = options.RTCPeerConnection ?? globalThis.RTCPeerConnection;
			const pc = attempt.pc = new Ctor({ iceServers: await iceServers, ...(options.relayOnly ? { iceTransportPolicy: 'relay' } : {}) });
			if (attempt.done) {
				pc.close();
				return;
			}
			const channel = attempt.channel = pc.createDataChannel(PEER_CHANNEL_LABEL, { ordered: true });
			channel.binaryType = 'arraybuffer';
			options.signal.handlers.set(sid, data => void this.onSignal(attempt, data).catch(err => failAttempt(err instanceof PeerError ? err : new PeerError('signaling', err.message))));
			pc.onicecandidate = event => {
				if (event.candidate?.candidate) {
					options.signal.send(options.desktop.id, sid, { type: 'candidate', candidate: event.candidate.candidate, mid: event.candidate.sdpMid ?? '0' });
				}
			};
			pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
				const states = [pc.connectionState, pc.iceConnectionState];
				if (states.includes('failed') || states.includes('closed')) {
					failAttempt(new PeerError('disconnected', 'The connection to your computer was lost.'));
				} else if (states.includes('disconnected')) {
					// The browser lost the path and may find it again by itself, or take half a minute to
					// give up: the computer is asked now, and the connection made again if it does not answer.
					this.probe(attempt, PROBE_TIMEOUT_MS);
				}
			};
			channel.onopen = () => {
				this.timings.channelMs = Math.round(performance.now() - started);
				this.setState('handshake');
				clearTimeout(attempt.timer);
				attempt.timer = setTimeout(() => failAttempt(new PeerError('timeout', 'The handshake took too long.')), HANDSHAKE_TIMEOUT_MS);
				void this.hello(attempt).catch(err => failAttempt(err instanceof PeerError ? err : new PeerError('handshake', err.message)));
			};
			channel.onclose = () => failAttempt(new PeerError('disconnected', 'The connection to your computer was lost.'));
			channel.onerror = () => failAttempt(new PeerError('disconnected', 'The connection to your computer failed.'));
			channel.onmessage = event => {
				if (typeof event.data === 'string') {
					void this.onControl(attempt, event.data, started).catch(err => failAttempt(err instanceof PeerError ? err : new PeerError('handshake', err.message)));
				} else if (attempt.mux) {
					attempt.mux.receive(new Uint8Array(event.data));
				}
			};
			const offer = await pc.createOffer();
			await pc.setLocalDescription(offer);
			if (attempt.done) {
				return;
			}
			if (!options.signal.send(options.desktop.id, sid, { type: 'offer', sdp: pc.localDescription.sdp })) {
				throw new PeerError('signal_offline', 'Can\'t reach Volt Web.');
			}
			attempt.offered = true;
		} catch (err) {
			failAttempt(err instanceof PeerError ? err : new PeerError(err?.code ?? 'failed', err?.message ?? 'Could not connect.'));
		}
	}

	async onSignal(attempt, data) {
		if (attempt.done) {
			return;
		}
		const { pc } = attempt;
		if (data.type === 'answer' && typeof data.sdp === 'string') {
			await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
		} else if (data.type === 'candidate' && typeof data.candidate === 'string') {
			await pc.addIceCandidate({ candidate: data.candidate, sdpMid: String(data.mid ?? '0') }).catch(() => undefined);
		} else if (data.type === 'undelivered') {
			// Signaling could not send what this attempt said: nothing will answer it.
			throw new PeerError('signal_offline', 'Can\'t reach Volt Web.');
		} else if (data.type === 'unavailable') {
			throw new PeerError('offline', 'Your computer is not connected to Volt Web. Start volt-peer serve on it.');
		} else if (data.type === 'refused') {
			throw new PeerError(data.code === 'rate_limited' ? 'rate_limited' : 'refused', data.code === 'rate_limited' ? 'Too many failed attempts. Wait a few minutes.' : 'Your computer is busy. Try again.');
		}
	}

	async hello(attempt) {
		const { options } = this;
		attempt.nonce = randomBytes(NONCE_BYTES);
		attempt.channel.send(JSON.stringify({
			t: 'hello', v: PEER_PROTOCOL_VERSION, deviceId: options.identity.id, publicKey: b64u(options.identity.publicKey), nonce: b64u(attempt.nonce),
			name: options.name, kind: options.kind ?? 'browser', ...(this.pairing ? { pairId: this.pairing.pairId } : {}),
		}));
	}

	async onControl(attempt, text, started) {
		if (attempt.done) {
			return;
		}
		const { options } = this;
		const message = JSON.parse(text);
		if (message.t === 'challenge' && !attempt.transcript) {
			// The computer must be the one whose key this device learned from the QR code.
			const desktopKey = unb64u(String(message.publicKey ?? ''));
			if (message.deviceId !== options.desktop.id || message.publicKey !== options.desktop.publicKey || await deviceIdOf(desktopKey) !== options.desktop.id) {
				throw new PeerError('untrusted', 'This is not the computer you paired with. Nothing was sent to it.');
			}
			attempt.transcript = await transcriptHash({
				desktopId: options.desktop.id, clientId: options.identity.id, desktopKey, clientKey: options.identity.publicKey,
				desktopFingerprint: sdpFingerprint(attempt.pc.remoteDescription.sdp), clientFingerprint: sdpFingerprint(attempt.pc.localDescription.sdp),
				clientNonce: attempt.nonce, desktopNonce: unb64u(String(message.nonce ?? '')),
			});
			// A signature that does not verify means the two ends see different certificates:
			// someone sits between them.
			if (!await verify(desktopKey, unb64u(String(message.sig ?? '')), desktopSigned(attempt.transcript))) {
				throw new PeerError('untrusted', 'The connection to your computer could not be verified. Nothing was sent over it.');
			}
			const pairing = this.pairing;
			attempt.channel.send(JSON.stringify({
				t: 'auth',
				sig: b64u(await sign(options.identity.privateKey, clientSigned(attempt.transcript))),
				...(pairing ? { pairProof: b64u(await hmacSha256(unb64u(pairing.secret), pairProofInput(attempt.transcript, pairing.pairId))) } : {}),
				...(options.wantGrant?.() ? { wantGrant: true } : {}),
			}));
			return;
		}
		if (message.t === 'ready' && attempt.transcript && !attempt.mux) {
			clearTimeout(attempt.timer);
			// The pairing secret has done its work: it is single use on the computer too.
			this.pairing = undefined;
			this.desktopName = typeof message.name === 'string' ? message.name : options.desktop.name;
			const channel = attempt.channel;
			const mux = attempt.mux = new Mux({ send: frame => channel.send(frame), bufferedAmount: () => channel.bufferedAmount, setLowWater: bytes => { channel.bufferedAmountLowThreshold = bytes; } }, {
				role: 'client',
				onFatal: () => this.dropAttempt(attempt, new PeerError('protocol', 'The connection was closed after a protocol error.')),
			});
			channel.bufferedAmountLowThreshold = CHANNEL_LOW_WATER_BYTES;
			channel.onbufferedamountlow = () => mux.drained();
			// In the background the browser runs timers late or not at all: no heartbeat there. The page
			// coming back asks at once (`nudge`).
			attempt.pinger = setInterval(() => {
				if (!this.hidden()) {
					this.probe(attempt, PING_TIMEOUT_MS);
				}
			}, PING_EVERY_MS);
			attempt.readyAt = performance.now();
			this.mux = mux;
			this.connects++;
			this.error = undefined;
			this.timings.readyMs = Math.round(performance.now() - started);
			if (message.grant) {
				this.grantListeners.forEach(listener => listener(message.grant));
			}
			this.setState('ready');
			this.settle(undefined, mux);
			return;
		}
		if (message.t === 'grant' && attempt.mux && message.grant) {
			this.grantListeners.forEach(listener => listener(message.grant));
			return;
		}
		if (message.t === 'denied') {
			throw new PeerError(String(message.code ?? 'denied'), String(message.message ?? 'Your computer refused the connection.'));
		}
	}

	dropAttempt(attempt, error) {
		if (this.current === attempt && !attempt.done) {
			attempt.done = true;
			this.afterFailure(error);
		}
	}

	//#endregion

	afterFailure(error) {
		const readyAt = this.current?.readyAt;
		this.teardown();
		this.error = error;
		this.options.log?.(`[volt-peer] ${error.code}: ${error.message}`);
		if (this.closed) {
			return;
		}
		if (FINAL_CODES.has(error.code)) {
			this.setState('failed');
			this.settle(error);
			return;
		}
		// A connection that held is made again at once. One that never came up, or fell right after
		// it did, goes on down the waits: a computer that keeps dropping this device is not hammered.
		if (readyAt !== undefined && performance.now() - readyAt >= STABLE_AFTER_MS) {
			this.attempt = 0;
		}
		const delay = Math.max(error.code === 'rate_limited' ? RATE_LIMITED_WAIT_MS : 0, reconnectDelay(this.attempt++));
		this.retryAt = Date.now() + delay;
		this.setState('waiting');
		this.retryTimer = setTimeout(() => void this.connect(), delay);
	}

	teardown() {
		const attempt = this.current;
		this.current = undefined;
		this.mux = undefined;
		if (!attempt) {
			return;
		}
		attempt.done = true;
		clearTimeout(attempt.timer);
		clearInterval(attempt.pinger);
		this.options.signal.handlers.delete(attempt.sid);
		// The computer is told this connection is over, where signaling can still say so: it frees
		// what it held for it now, not when its own heartbeat runs out.
		if (attempt.offered) {
			this.options.signal.send(this.options.desktop.id, attempt.sid, { type: 'bye' });
		}
		attempt.mux?.close('The connection to your computer was lost.');
		if (attempt.channel) {
			attempt.channel.onopen = attempt.channel.onclose = attempt.channel.onerror = attempt.channel.onmessage = null;
			try { attempt.channel.close(); } catch { /* already closed */ }
		}
		if (attempt.pc) {
			attempt.pc.onicecandidate = attempt.pc.onconnectionstatechange = attempt.pc.oniceconnectionstatechange = null;
			try { attempt.pc.close(); } catch { /* already closed */ }
		}
	}

	sendControl(message) {
		const channel = this.current?.channel;
		if (channel?.readyState === 'open') {
			try { channel.send(JSON.stringify(message)); } catch { /* closing */ }
		}
	}

	settle(error, mux) {
		const waiters = this.waiters;
		this.waiters = [];
		for (const waiter of waiters) {
			if (error) {
				waiter.reject(error);
			} else {
				waiter.resolve(mux);
			}
		}
	}

	setState(state) {
		if (this.state !== state) {
			this.state = state;
			this.listeners.forEach(listener => listener(state));
		}
	}

	/**
	 * How the two devices are connected right now: the kind of each end's address (`host`, `srflx`,
	 * `prflx` are direct; `relay` goes through TURN), round trip and bytes, from the browser's own
	 * statistics.
	 */
	async stats() {
		const pc = this.current?.pc;
		if (!pc?.getStats) {
			return undefined;
		}
		const report = await pc.getStats();
		const byId = new Map();
		let transport;
		let pair;
		report.forEach(entry => {
			byId.set(entry.id, entry);
			if (entry.type === 'transport') {
				transport = entry;
			}
		});
		if (transport?.selectedCandidatePairId) {
			pair = byId.get(transport.selectedCandidatePairId);
		}
		if (!pair) {
			report.forEach(entry => {
				if (entry.type === 'candidate-pair' && (entry.selected || (entry.nominated && entry.state === 'succeeded'))) {
					pair = entry;
				}
			});
		}
		if (!pair) {
			return { state: this.state, rttMs: this.rttMs };
		}
		const local = byId.get(pair.localCandidateId) ?? {};
		const remote = byId.get(pair.remoteCandidateId) ?? {};
		const end = c => ({ type: c.candidateType, address: c.address ?? c.ip, port: c.port, protocol: c.protocol, ...(c.relayProtocol ? { relayProtocol: c.relayProtocol } : {}) });
		return {
			state: this.state,
			local: end(local),
			remote: end(remote),
			// A candidate found through the TURN server keeps `relayProtocol`, also when the other end
			// answered on an address the relay's own network changed (then its type reads `prflx`).
			relayed: local.candidateType === 'relay' || !!local.relayProtocol || remote.candidateType === 'relay',
			iceRttMs: typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 10000) / 10 : undefined,
			rttMs: this.rttMs !== undefined ? Math.round(this.rttMs * 10) / 10 : undefined,
			bytesSent: transport?.bytesSent ?? pair.bytesSent,
			bytesReceived: transport?.bytesReceived ?? pair.bytesReceived,
			dtls: transport ? { state: transport.dtlsState, cipher: transport.dtlsCipher, version: transport.tlsVersion } : undefined,
			timings: { ...this.timings },
			connects: this.connects,
			mux: this.mux ? { ...this.mux.stats, open: this.mux.streams.size } : undefined,
		};
	}
}
