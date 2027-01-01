/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A device's signaling link to the control plane: proves the device's key, then carries offers,
// answers and candidates for the connections the device opens. Reconnects on its own.
//
// Two transports with one interface: a WebSocket to `/api/signal` (a Volt Web server), or HTTP
// long polling at `/api/signal/{challenge,open,poll,send}` (getvolt.dev, whose functions cannot
// hold a socket). The control plane's `/api/config` says which (`signal: 'http'`).

import { b64u } from '../shared/bytes.mjs';
import { controlPlaneProof, sign } from '../shared/identity.mjs';

const PING_MS = 20_000;
const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 20_000;
const POLL_WAIT_S = 20;
/** Candidates that arrive within this long of each other go in one request. */
const BATCH_MS = 100;
const MAX_BATCH = 64;

/**
 * @typedef {object} ISignalOptions
 * @property {string} [url]                       `wss://host/api/signal` (the WebSocket transport)
 * @property {string} [base]                      the control plane's base URL (`https://getvolt.dev/p2p`, or `''` for this page's origin): asked for its transport, used for HTTP signaling
 * @property {'ws' | 'http' | 'auto'} [transport] default: `auto` with `base` (ask `/api/config`), `ws` without
 * @property {{ id: string, privateKey: CryptoKey }} identity
 * @property {(url: string) => any} [createSocket]  default: `new WebSocket(url)` (the page's cookie signs it in)
 * @property {(url: string, init: RequestInit) => Promise<Response>} [fetch]  default: the page's `fetch` with its cookies
 * @property {() => Promise<boolean>} [checkSession]  whether the account's session still stands (asked after repeated refusals)
 * @property {(message: string) => void} [log]
 */

class HttpStatusError extends Error {
	/** @param {number} status @param {string} code @param {string} message */
	constructor(status, code, message) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export class SignalClient {

	/** @param {ISignalOptions} options */
	constructor(options) {
		this.options = options;
		/** `connecting`, `online`, `waiting` (between attempts), `unauthorized` (sign in again), `revoked` (this device was removed). */
		this.state = 'idle';
		/** @type {Set<string>} the account's other devices that are online */
		this.online = new Set();
		/** @type {Map<string, (data: any, from: string) => void>} by session id */
		this.handlers = new Map();
		/** @type {Set<(state: string) => void>} */
		this.stateListeners = new Set();
		/** @type {Set<(deviceId: string, online: boolean) => void>} */
		this.presenceListeners = new Set();
		/** @type {Set<(deviceId: string) => void>} */
		this.revokedListeners = new Set();
		this.attempt = 0;
		this.failures = 0;
		this.stopped = true;
		/** `ws` or `http`, once known. */
		this.transport = options.transport && options.transport !== 'auto' ? options.transport : options.base === undefined ? 'ws' : undefined;
		/** HTTP signaling: the current run, its token and what waits to be sent. */
		this.http = undefined;
		/** @type {{ to: string, sid: string, data: object }[]} */
		this.outbox = [];
	}

	start() {
		if (!this.stopped) {
			return;
		}
		this.stopped = false;
		this.open();
	}

	stop() {
		this.stopped = true;
		clearTimeout(this.retryTimer);
		clearInterval(this.pingTimer);
		clearTimeout(this.flushTimer);
		this.socket?.close();
		this.socket = undefined;
		this.http?.abort.abort();
		this.http = undefined;
		this.outbox = [];
		this.setState('idle');
	}

	/** Tries again now (the network came back, the page became visible). */
	nudge() {
		if (!this.stopped && this.state === 'waiting') {
			clearTimeout(this.retryTimer);
			this.open();
		}
	}

	/** Resolves when the socket is online; rejects when it cannot be (signed out, removed) or after `timeoutMs`. */
	whenOnline(timeoutMs = 15_000) {
		if (this.state === 'online') {
			return Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { off(); reject(Object.assign(new Error('Can\'t reach Volt Web.'), { code: 'signal_offline' })); }, timeoutMs);
			const listener = state => {
				if (state === 'online') {
					clearTimeout(timer); off(); resolve();
				} else if (state === 'unauthorized' || state === 'revoked') {
					clearTimeout(timer); off(); reject(Object.assign(new Error(state === 'revoked' ? 'This device was removed from your account.' : 'Sign in again.'), { code: state }));
				}
			};
			const off = () => this.stateListeners.delete(listener);
			this.stateListeners.add(listener);
		});
	}

	/** @param {string} to @param {string} sid @param {object} data */
	send(to, sid, data) {
		if (this.http) {
			if (this.state !== 'online') {
				return false;
			}
			this.outbox.push({ to, sid, data });
			// Candidates trickle: collect them for a moment. Anything else goes now, with what waited.
			if (data?.type !== 'candidate' || this.outbox.length >= MAX_BATCH) {
				clearTimeout(this.flushTimer);
				this.flushTimer = undefined;
				queueMicrotask(() => this.flush());
			} else if (!this.flushTimer) {
				this.flushTimer = setTimeout(() => { this.flushTimer = undefined; this.flush(); }, BATCH_MS);
			}
			return true;
		}
		if (this.socket?.readyState === 1 && this.state === 'online') {
			this.socket.send(JSON.stringify({ t: 'signal', to, sid, data }));
			return true;
		}
		return false;
	}

	open() {
		if (this.stopped) {
			return;
		}
		if (this.transport === 'http') {
			void this.runHttp();
			return;
		}
		if (this.transport !== 'ws') {
			this.setState('connecting');
			void this.request('GET', '/api/config').then(config => {
				this.transport = config?.signal === 'http' ? 'http' : 'ws';
				this.open();
			}, () => this.retry());
			return;
		}
		this.openSocket();
	}

	//#region HTTP

	/** @param {string} method @param {string} path @param {unknown} [body] @param {Record<string, string>} [headers] @param {AbortSignal} [abort] */
	async request(method, path, body, headers = {}, abort) {
		const doFetch = this.options.fetch ?? ((url, init) => globalThis.fetch(url, init));
		const res = await doFetch(`${this.options.base ?? ''}${path}`, {
			method,
			credentials: 'same-origin',
			headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			...(abort ? { signal: abort } : {}),
		});
		const data = await res.json().catch(() => undefined);
		if (!res.ok) {
			throw new HttpStatusError(res.status, data?.error ?? `http_${res.status}`, data?.message ?? `The control plane answered ${res.status}.`);
		}
		return data;
	}

	/** Proves the key for a signal token, then long-polls until stopped or refused. */
	async runHttp() {
		this.http?.abort.abort();
		const run = this.http = { token: '', abort: new AbortController() };
		const current = () => this.http === run && !this.stopped;
		this.setState('connecting');
		const { identity } = this.options;
		let reopened = false;
		try {
			for (; ;) {
				const { nonce } = await this.request('POST', '/api/signal/challenge', { deviceId: identity.id }, {}, run.abort.signal);
				const sig = b64u(await sign(identity.privateKey, controlPlaneProof('signal', identity.id, String(nonce))));
				const opened = await this.request('POST', '/api/signal/open', { deviceId: identity.id, nonce, sig }, {}, run.abort.signal);
				if (!current()) {
					return;
				}
				run.token = String(opened.token);
				this.attempt = 0;
				this.failures = 0;
				this.setState('online');
				this.setOnline(opened.online);
				this.flush();
				let cursor = 0;
				for (; ;) {
					let answer;
					try {
						answer = await this.request('GET', `/api/signal/poll?after=${cursor}&wait=${POLL_WAIT_S}`, undefined, { 'X-Volt-Signal': run.token }, run.abort.signal);
					} catch (err) {
						if (err instanceof HttpStatusError && err.status === 401 && current()) {
							// The signal token is gone: open again (the account's session decides). A fresh
							// token refused at once is a fault of the control plane: wait and try again.
							if (reopened) {
								throw new Error('The control plane refused a fresh signal token.');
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
					cursor = Number(answer.cursor) || cursor;
					this.setOnline(answer.online);
					for (const message of Array.isArray(answer.messages) ? answer.messages : []) {
						void this.onMessage(undefined, message);
					}
				}
				this.setState('connecting');
			}
		} catch (err) {
			if (!current()) {
				return;
			}
			this.http = undefined;
			this.dropOnline();
			const status = err instanceof HttpStatusError ? err.status : 0;
			if (status === 403 && err.code === 'device_revoked') {
				this.stopped = true;
				this.setState('revoked');
			} else if (status === 401) {
				this.stopped = true;
				this.setState('unauthorized');
			} else {
				this.retry();
			}
		}
	}

	/** Sends what waits, in order, in batches. */
	flush() {
		const run = this.http;
		if (!run?.token || this.state !== 'online' || !this.outbox.length) {
			return;
		}
		const batch = this.outbox.splice(0, MAX_BATCH);
		void this.request('POST', '/api/signal/send', { messages: batch }, { 'X-Volt-Signal': run.token }, run.abort.signal).then(answer => {
			const results = Array.isArray(answer?.results) ? answer.results : [];
			batch.forEach((message, i) => {
				if (results[i] && !results[i].ok) {
					this.handlers.get(message.sid)?.({ type: 'unavailable' }, message.to);
				}
			});
		}, err => {
			if (err instanceof HttpStatusError && err.status === 401 && this.http === run) {
				// The token went while these were on the way: they go with the next one.
				this.outbox.unshift(...batch);
			}
		});
		if (this.outbox.length) {
			queueMicrotask(() => this.flush());
		}
	}

	/** The account's online devices from a poll, told as presence changes. @param {unknown} list */
	setOnline(list) {
		const next = new Set(Array.isArray(list) ? list.map(String) : []);
		const before = this.online;
		this.online = next;
		for (const id of next) {
			if (!before.has(id)) {
				this.presenceListeners.forEach(listener => listener(id, true));
			}
		}
		for (const id of before) {
			if (!next.has(id)) {
				this.presenceListeners.forEach(listener => listener(id, false));
			}
		}
	}

	dropOnline() {
		this.online = new Set();
	}

	//#endregion

	openSocket() {
		this.setState('connecting');
		let socket;
		try {
			socket = this.options.createSocket ? this.options.createSocket(this.options.url) : new WebSocket(this.options.url);
		} catch {
			this.retry();
			return;
		}
		this.socket = socket;
		let alive = true;
		socket.onmessage = event => {
			alive = true;
			let message;
			try {
				message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
			} catch {
				return;
			}
			void this.onMessage(socket, message);
		};
		socket.onerror = () => { /* close follows */ };
		socket.onclose = event => {
			clearInterval(this.pingTimer);
			if (this.socket !== socket) {
				return;
			}
			this.socket = undefined;
			this.online.clear();
			if (event.code === 4403) {
				this.stopped = true;
				this.setState('revoked');
			} else if (event.code === 4401) {
				this.stopped = true;
				this.setState('unauthorized');
			} else if (!this.stopped) {
				// A browser hides why an upgrade was refused (it reports 1006 for a 401 too): after a
				// second failure in a row, ask whether the session still stands before trying again.
				this.failures++;
				if (this.failures >= 2 && this.options.checkSession) {
					this.setState('waiting');
					void this.options.checkSession().then(signedIn => {
						if (this.stopped) {
							return;
						}
						if (signedIn) {
							this.retry();
						} else {
							this.stopped = true;
							this.setState('unauthorized');
						}
					}, () => this.retry());
				} else {
					this.retry();
				}
			}
		};
		clearInterval(this.pingTimer);
		this.pingTimer = setInterval(() => {
			if (!alive) {
				socket.close();
				return;
			}
			alive = false;
			if (socket.readyState === 1) {
				socket.send('{"t":"ping"}');
			}
		}, PING_MS);
	}

	retry() {
		const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** Math.min(this.attempt++, 10));
		this.setState('waiting');
		this.retryTimer = setTimeout(() => this.open(), Math.round(ceiling / 2 + Math.random() * ceiling / 2));
	}

	async onMessage(socket, message) {
		switch (message.t) {
			case 'challenge': {
				const { identity } = this.options;
				const sig = b64u(await sign(identity.privateKey, controlPlaneProof('signal', identity.id, String(message.nonce))));
				socket.send(JSON.stringify({ t: 'hello', deviceId: identity.id, sig }));
				return;
			}
			case 'welcome':
				this.attempt = 0;
				this.failures = 0;
				this.online = new Set(Array.isArray(message.online) ? message.online : []);
				this.setState('online');
				for (const id of this.online) {
					this.presenceListeners.forEach(listener => listener(id, true));
				}
				return;
			case 'presence':
				if (message.online) {
					this.online.add(message.deviceId);
				} else {
					this.online.delete(message.deviceId);
				}
				this.presenceListeners.forEach(listener => listener(message.deviceId, !!message.online));
				return;
			case 'revoked':
				this.revokedListeners.forEach(listener => listener(String(message.deviceId)));
				return;
			case 'signal':
				this.handlers.get(message.sid)?.(message.data, message.from);
				return;
			case 'signal-error':
				this.handlers.get(message.sid)?.({ type: 'unavailable' }, message.to);
				return;
		}
	}

	setState(state) {
		if (this.state !== state) {
			this.state = state;
			this.stateListeners.forEach(listener => listener(state));
		}
	}
}
