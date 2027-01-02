/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `fetch` and `WebSocket` for a computer reached over a peer connection. A peer has no URL to
// fetch from, so each request and each socket is a stream on the connection's mux; the desktop
// turns it back into a request to Volt's agent server.

import { fromUtf8, utf8 } from '../shared/bytes.mjs';
import { BULK_BODY_BYTES, MessageAssembler, PRIORITY_BULK } from '../shared/mux.mjs';

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const HEAD_TIMEOUT_MS = 30_000;

/**
 * @param {import('../shared/mux.mjs').Mux} mux
 * @param {string} path  a path on the agent server (`/api/auth/pair`)
 * @param {{ method?: string, headers?: Record<string, string>, body?: string | Uint8Array | ArrayBuffer | null, signal?: AbortSignal }} [init]
 * @returns {Promise<Response>}
 */
export function tunnelFetch(mux, path, init = {}) {
	return new Promise((resolve, reject) => {
		if (init.signal?.aborted) {
			reject(abortError());
			return;
		}
		const method = (init.method ?? 'GET').toUpperCase();
		const headers = {};
		for (const [name, value] of Object.entries(init.headers ?? {})) {
			headers[name.toLowerCase()] = String(value);
		}
		const body = init.body === undefined || init.body === null ? undefined : typeof init.body === 'string' ? utf8(init.body) : init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body);
		if (body) {
			headers['content-length'] = String(body.length);
		}
		let stream;
		try {
			stream = mux.open({ k: 'http', m: method, p: path, h: headers });
		} catch (err) {
			reject(err);
			return;
		}
		let settled = false;
		/** @type {ReadableStreamDefaultController<Uint8Array> | undefined} */
		let controller;
		let pulled = 0;
		const timer = setTimeout(() => {
			if (!settled) {
				stream.reset('timeout', 'no answer');
			}
		}, HEAD_TIMEOUT_MS);
		const onAbort = () => stream.reset('aborted', 'the request was cancelled');
		init.signal?.addEventListener('abort', onAbort, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			init.signal?.removeEventListener('abort', onAbort);
		};

		stream.onhead = head => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			const status = Number(head.s) || 502;
			const noBody = method === 'HEAD' || status === 204 || status === 304 || (status >= 100 && status < 200);
			const responseBody = noBody ? null : new ReadableStream({
				start(c) { controller = c; },
				// The reader took what was queued: tell the desktop it may send as much again.
				pull() {
					if (pulled) {
						stream.consumed(pulled);
						pulled = 0;
					}
				},
				cancel() { stream.reset('cancelled', 'the reader stopped'); },
			}, { highWaterMark: 4 });
			const responseHeaders = new Headers();
			for (const [name, value] of Object.entries(/** @type {Record<string, string>} */(head.h ?? {}))) {
				try {
					responseHeaders.set(name, String(value));
				} catch {
					// a header this runtime refuses to construct
				}
			}
			resolve(new Response(responseBody, { status: status < 200 ? 200 : status, headers: responseHeaders }));
		};
		stream.ondata = payload => {
			if (controller) {
				pulled += payload.length;
				// The payload is a view of the channel's message: the reader gets its own copy.
				controller.enqueue(payload.slice());
				if ((controller.desiredSize ?? 0) > 0) {
					stream.consumed(pulled);
					pulled = 0;
				}
			} else {
				stream.consumed(payload.length);
			}
		};
		stream.onend = () => {
			cleanup();
			try { controller?.close(); } catch { /* already closed */ }
		};
		stream.onreset = info => {
			cleanup();
			const error = info.code === 'aborted' ? abortError() : Object.assign(new Error(info.reason || 'The request failed.'), { code: info.code });
			if (!settled) {
				settled = true;
				reject(error);
			} else {
				try { controller?.error(error); } catch { /* already closed */ }
			}
		};
		if (body?.length) {
			// An upload goes behind what the page sends while it runs.
			if (body.length >= BULK_BODY_BYTES) {
				stream.setPriority(PRIORITY_BULK);
			}
			stream.write(body);
		}
		stream.end();
	});
}

function abortError() {
	return typeof DOMException === 'function' ? new DOMException('The request was cancelled.', 'AbortError') : Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' });
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/**
 * A WebSocket to the agent server through the mux, with the part of the `WebSocket` interface
 * Volt's client uses. `mux` may be a promise: the socket opens when the peer connection is ready.
 */
export class TunnelSocket {

	/** @type {((event: unknown) => void) | null} */ onopen = null;
	/** @type {((event: { data: unknown }) => void) | null} */ onmessage = null;
	/** @type {((event: { code: number, reason: string, wasClean: boolean }) => void) | null} */ onclose = null;
	/** @type {((event: unknown) => void) | null} */ onerror = null;
	readyState = CONNECTING;
	binaryType = 'arraybuffer';

	/**
	 * @param {import('../shared/mux.mjs').Mux | Promise<import('../shared/mux.mjs').Mux>} mux @param {string} path @param {string[]} [protocols]
	 * @param {Record<string, string>} [headers]  for the upgrade (the desktop keeps only the workbench's: its prefix, host and session cookie)
	 */
	constructor(mux, path, protocols = [], headers = undefined) {
		this.assembler = new MessageAssembler(MAX_MESSAGE_BYTES);
		this.url = path;
		Promise.resolve(mux).then(ready => this.start(ready, path, protocols, headers), err => this.finish(1006, err instanceof Error ? err.message : 'not connected'));
	}

	start(mux, path, protocols, headers) {
		if (this.readyState !== CONNECTING) {
			return;
		}
		let stream;
		try {
			stream = this.stream = mux.open({ k: 'ws', p: path, ...(protocols.length ? { pr: protocols } : {}), ...(headers && Object.keys(headers).length ? { h: headers } : {}) });
		} catch (err) {
			this.finish(1006, err instanceof Error ? err.message : 'not connected');
			return;
		}
		stream.onhead = head => {
			if (this.readyState !== CONNECTING) {
				return;
			}
			this.readyState = OPEN;
			this.protocol = typeof head.pr === 'string' ? head.pr : '';
			this.onopen?.({ type: 'open' });
		};
		stream.ondata = (payload, info) => {
			stream.consumed(payload.length);
			let message;
			try {
				message = this.assembler.push(payload, info.fin);
			} catch {
				stream.reset('ws:1009', 'message too large');
				return;
			}
			if (message) {
				this.onmessage?.({ data: info.text ? fromUtf8(message) : message.slice().buffer });
			}
		};
		stream.onend = () => this.finish(1000, '');
		stream.onreset = info => {
			const code = Number(/^ws:(\d{4})$/.exec(info.code)?.[1] ?? 0);
			this.finish(code || 1006, info.reason);
		};
	}

	/** @param {string | ArrayBuffer | Uint8Array} data */
	send(data) {
		if (this.readyState !== OPEN) {
			throw new Error('The socket is not open.');
		}
		if (typeof data === 'string') {
			this.stream.write(utf8(data), { text: true });
		} else {
			this.stream.write(data instanceof Uint8Array ? data : new Uint8Array(data));
		}
	}

	get bufferedAmount() {
		return this.stream?.queuedBytes ?? 0;
	}

	/** @param {number} [code] @param {string} [reason] */
	close(code = 1000, reason = '') {
		if (this.readyState === CLOSED || this.readyState === CLOSING) {
			return;
		}
		this.readyState = CLOSING;
		this.stream?.reset(`ws:${code}`, reason);
		this.finish(code, reason, true);
	}

	finish(code, reason, clean = code === 1000) {
		if (this.readyState === CLOSED) {
			return;
		}
		const wasOpen = this.readyState !== CONNECTING;
		this.readyState = CLOSED;
		if (!wasOpen) {
			this.onerror?.({ type: 'error' });
		}
		this.onclose?.({ code, reason, wasClean: clean });
	}
}
