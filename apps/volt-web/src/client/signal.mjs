/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A device's signaling socket to the control plane: proves the device's key, then carries
// offers, answers and candidates for the connections the device opens. Reconnects on its own.

import { b64u } from '../shared/bytes.mjs';
import { controlPlaneProof, sign } from '../shared/identity.mjs';

const PING_MS = 20_000;
const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 20_000;

/**
 * @typedef {object} ISignalOptions
 * @property {string} url                         `wss://host/api/signal`
 * @property {{ id: string, privateKey: CryptoKey }} identity
 * @property {(url: string) => any} [createSocket]  default: `new WebSocket(url)` (the page's cookie signs it in)
 * @property {() => Promise<boolean>} [checkSession]  whether the account's session still stands (asked after repeated refusals)
 * @property {(message: string) => void} [log]
 */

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
		this.socket?.close();
		this.socket = undefined;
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
		if (this.socket?.readyState === 1 && this.state === 'online') {
			this.socket.send(JSON.stringify({ t: 'signal', to, sid, data }));
			return true;
		}
		return false;
	}

	open() {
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
