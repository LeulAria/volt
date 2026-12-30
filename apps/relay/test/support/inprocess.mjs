/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Readable, Writable } from 'node:stream';

/**
 * Calls a `(req, res)` handler without a socket, the way a serverless host does, and returns a
 * `Response`: resolved once the handler writes its head, its body streaming as the handler writes.
 * Aborting `signal` closes the response under the handler, like a caller that went away.
 */
export function dispatch(serve, { method = 'GET', url = '/', headers = {}, body, signal, remoteAddress = '127.0.0.1' } = {}) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
			return;
		}
		const chunks = body === undefined || body === null ? [] : typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array ? [Buffer.from(body)] : body;
		const req = Readable.from(chunks, { objectMode: false });
		req.method = method;
		req.url = url;
		req.headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
		req.headers.host ??= 'relay.test';
		req.socket = { remoteAddress };

		let controller;
		const stream = new ReadableStream({
			start(value) {
				controller = value;
			},
			cancel() {
				res.destroy();
			},
		});
		let finished = false;
		const res = new Writable({
			write(chunk, _encoding, done) {
				controller.enqueue(new Uint8Array(chunk));
				done();
			},
			final(done) {
				finished = true;
				controller.close();
				done();
			},
			destroy(err, done) {
				if (!finished) {
					finished = true;
					try {
						controller.error(err ?? new DOMException('Aborted', 'AbortError'));
					} catch {
						// Already closed.
					}
				}
				done(null);
			},
		});
		res.headersSent = false;
		res.writeHead = (status, head = {}) => {
			res.headersSent = true;
			res.statusCode = status;
			resolve(new Response(stream, { status, headers: Object.fromEntries(Object.entries(head).map(([name, value]) => [name, String(value)])) }));
			return res;
		};
		signal?.addEventListener('abort', () => {
			reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
			res.destroy();
		}, { once: true });
		Promise.resolve(serve(req, res)).catch(reject);
	});
}

/** A `call(method, route, body, token)` for one handler: the status and the parsed JSON body. */
export function caller(serve) {
	return async (method, route, body, token, headers = {}) => {
		const json = body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body);
		const response = await dispatch(serve, {
			method,
			url: route,
			headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}), ...headers },
			body: body === undefined ? undefined : json ? JSON.stringify(body) : body,
		});
		const text = await response.text();
		let parsed;
		try {
			parsed = text ? JSON.parse(text) : undefined;
		} catch {
			parsed = text;
		}
		return { status: response.status, body: parsed, headers: response.headers };
	};
}
