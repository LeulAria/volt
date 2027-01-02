/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Carries one stream of a remote device to Volt's agent server. There is exactly one place a
// stream can go: the agent server's tunnel listener on 127.0.0.1. A device chooses a path, never
// a host or a port, so a paired device gets what a paired device gets from Volt today (its own
// scoped token, the server's own checks on every request) and nothing else on this computer.

import http from 'node:http';
import { WebSocket } from 'ws';
import { BULK_BODY_BYTES, MessageAssembler, PRIORITY_BULK } from '../shared/mux.mjs';

const LOOPBACK = '127.0.0.1';
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const MAX_PATH_CHARS = 8 * 1024;
const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 120_000;

/** Request headers a device may set. Everything else (Host, Origin, Cookie, forwarding headers) is the bridge's to decide. */
const REQUEST_HEADERS = new Set(['accept', 'accept-encoding', 'accept-language', 'authorization', 'cache-control', 'content-type', 'content-length', 'if-match', 'if-modified-since', 'if-none-match', 'range']);
/** Response headers that describe the hop to the agent server, or would set state in the device's browser for the control plane's origin. */
const DROPPED_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'set-cookie', 'strict-transport-security', 'alt-svc']);

/**
 * The computer's workbench shown in a getvolt.dev tab (`/machine/w<6 hex>/code/`). The page's
 * requests carry what Volt's own machine proxy sends (cloudMachineProxy.ts): the path the
 * workbench is under, the host the browser sees, and the device's session cookie. Only these
 * pass, and only in these shapes; the Origin is made to match the Host the bridge sets, since the
 * only page these requests can come from is the device's own, which proved itself in the handshake.
 */
const WORKBENCH_PREFIX = /^\/machine\/w[0-9a-f]{6}\/code$/;
const SESSION_COOKIE = /(?:^|;\s*)volt-session=([A-Za-z0-9_-]{16,256})(?=;|\s*$)/;
const FORWARDED_HOST = /^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/;

/** @param {unknown} headers @returns {Record<string, string>} lower-cased, string values only */
function lowerHeaders(headers) {
	const out = {};
	if (headers && typeof headers === 'object') {
		for (const [name, value] of Object.entries(headers)) {
			if (typeof value === 'string' && value.length <= 8192 && !/[\r\n]/.test(value)) {
				out[name.toLowerCase()] = value;
			}
		}
	}
	return out;
}

/**
 * The headers of a workbench request, or undefined for any other request.
 * @param {Record<string, string>} headers lower-cased @param {number} port
 */
export function workbenchHeaders(headers, port) {
	const prefix = headers['x-forwarded-prefix'];
	if (!prefix || !WORKBENCH_PREFIX.test(prefix)) {
		return undefined;
	}
	const out = { 'x-forwarded-prefix': prefix, origin: `http://${LOOPBACK}:${port}` };
	const host = headers['x-forwarded-host'];
	if (host && FORWARDED_HOST.test(host)) {
		out['x-forwarded-host'] = host;
	}
	const proto = headers['x-forwarded-proto'];
	if (proto === 'https' || proto === 'http') {
		out['x-forwarded-proto'] = proto;
	}
	const session = SESSION_COOKIE.exec(headers.cookie ?? '')?.[1];
	if (session) {
		out.cookie = `volt-session=${session}`;
	}
	return out;
}

/** A path on the agent server: absolute, one line, no authority. @param {unknown} value */
export function cleanPath(value) {
	if (typeof value !== 'string' || value.length > MAX_PATH_CHARS || !value.startsWith('/') || value.startsWith('//') || /[\x00-\x20\x7f\\]/.test(value)) {
		return undefined;
	}
	return value;
}

/** @param {Record<string, string>} headers lower-cased @param {number} port @param {string} source */
function upstreamHeaders(headers, port, source) {
	const out = { host: `${LOOPBACK}:${port}`, 'cf-connecting-ip': source };
	for (const [key, value] of Object.entries(headers)) {
		if (REQUEST_HEADERS.has(key) || key.startsWith('x-volt-')) {
			out[key] = value;
		}
	}
	return Object.assign(out, workbenchHeaders(headers, port));
}

/**
 * @typedef {object} IForwardContext
 * @property {number} port     the tunnel listener (updated when the agent server comes back on another port)
 * @property {() => void} [onUnreachable]  nothing answers on `port`
 * @property {string} source   who the agent server should count failures against (`peer-<device id>`)
 * @property {(code: number) => void} [onSocketClosed]  a forwarded WebSocket closed with this code
 * @property {{ httpRequests: number, sockets: number }} counters
 */

/** @param {import('../shared/mux.mjs').MuxStream} stream @param {Record<string, unknown>} header @param {IForwardContext} ctx */
export function forwardStream(stream, header, ctx) {
	const path = cleanPath(header.p);
	if (!path) {
		stream.reset('bad_request', 'bad path');
		return;
	}
	if (header.k === 'http') {
		forwardHttp(stream, header, path, ctx);
	} else if (header.k === 'ws') {
		forwardSocket(stream, header, path, ctx);
	} else {
		stream.reset('bad_request', 'unknown stream kind');
	}
}

function forwardHttp(stream, header, path, ctx) {
	const method = String(header.m ?? 'GET').toUpperCase();
	if (!METHODS.has(method)) {
		stream.reset('bad_request', 'method not allowed');
		return;
	}
	ctx.counters.httpRequests++;
	const asked = lowerHeaders(header.h);
	const workbench = !!workbenchHeaders(asked, ctx.port);
	const request = http.request({ host: LOOPBACK, port: ctx.port, method, path, headers: upstreamHeaders(asked, ctx.port, ctx.source), timeout: UPSTREAM_TIMEOUT_MS });
	let done = false;
	const fail = (code, reason) => {
		if (!done) {
			done = true;
			stream.reset(code, reason);
			request.destroy();
		}
	};
	request.on('timeout', () => fail('timeout', 'Volt did not answer in time'));
	request.on('error', err => {
		if (err.code === 'ECONNREFUSED') {
			ctx.onUnreachable?.();
		}
		fail('unreachable', `Volt's agent server is not answering (${err.code ?? 'error'})`);
	});
	request.on('response', response => {
		const headers = {};
		for (const [name, value] of Object.entries(response.headers)) {
			if (!DROPPED_RESPONSE_HEADERS.has(name) && typeof value === 'string') {
				headers[name] = value;
			}
		}
		// The workbench renews its session cookie on a page load: the browser never gets the cookie
		// (it would be the site's), the device's page takes the new token from this header instead.
		if (workbench) {
			for (const line of [].concat(response.headers['set-cookie'] ?? [])) {
				const renewed = /^volt-session=([A-Za-z0-9_-]{16,256});/.exec(line)?.[1];
				if (renewed && !/Max-Age=0\b/i.test(line)) {
					headers['x-volt-session'] = renewed;
				}
			}
		}
		stream.head({ s: response.statusCode ?? 502, h: headers });
		// A long answer (a download, a large file) goes behind the short ones from its first byte.
		if (Number(response.headers['content-length']) >= BULK_BODY_BYTES) {
			stream.setPriority(PRIORITY_BULK);
		}
		response.on('data', chunk => {
			if (!stream.write(chunk)) {
				response.pause();
			}
		});
		stream.ondrain = () => response.resume();
		response.on('end', () => {
			done = true;
			stream.end();
		});
		response.on('error', () => fail('unreachable', 'the answer was cut short'));
	});
	stream.ondata = payload => {
		const size = payload.length;
		// The payload is a view of the channel's frame: copy before the write is queued.
		request.write(Buffer.from(payload), () => stream.consumed(size));
	};
	stream.onend = () => request.end();
	stream.onreset = () => {
		done = true;
		request.destroy();
	};
}

function forwardSocket(stream, header, path, ctx) {
	ctx.counters.sockets++;
	const protocols = Array.isArray(header.pr) ? header.pr.filter(p => typeof p === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(p)).slice(0, 8) : [];
	// No Origin: to the agent server this is a remote client that must show its device token,
	// never a page of this computer's own browser. The workbench's sockets are the exception: they
	// carry the device's session cookie, with an Origin that matches the Host set here.
	const socket = new WebSocket(`ws://${LOOPBACK}:${ctx.port}${path}`, protocols, {
		headers: { host: `${LOOPBACK}:${ctx.port}`, 'cf-connecting-ip': ctx.source, ...workbenchHeaders(lowerHeaders(header.h), ctx.port) },
		perMessageDeflate: false,
		maxPayload: MAX_WS_MESSAGE_BYTES,
		handshakeTimeout: 15_000,
	});
	const assembler = new MessageAssembler(MAX_WS_MESSAGE_BYTES);
	/** Messages that arrived from the device before the socket to the agent server opened. */
	let early = [];
	let open = false;
	let over = false;

	const finish = (code, reason) => {
		if (!over) {
			over = true;
			stream.reset(code, reason);
		}
	};
	const deliver = (message, text, size) => socket.send(text ? Buffer.from(message).toString('utf8') : message, { binary: !text }, () => stream.consumed(size));

	socket.on('open', () => {
		open = true;
		stream.head({ ok: true, ...(socket.protocol ? { pr: socket.protocol } : {}) });
		for (const item of early) {
			deliver(item.message, item.text, item.size);
		}
		early = [];
	});
	socket.on('message', (data, isBinary) => {
		const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
		if (!stream.write(bytes, { text: !isBinary })) {
			socket.pause();
		}
	});
	stream.ondrain = () => socket.resume();
	socket.on('unexpected-response', (_request, response) => finish(`http_${response.statusCode}`, 'the agent server refused the socket'));
	socket.on('error', err => {
		if (err.code === 'ECONNREFUSED') {
			ctx.onUnreachable?.();
		}
		finish('ws:1006', 'the socket failed');
	});
	socket.on('close', (code, reason) => {
		ctx.onSocketClosed?.(code);
		finish(`ws:${code || 1005}`, reason.toString('utf8').slice(0, 120));
	});

	stream.ondata = (payload, info) => {
		let message;
		try {
			message = assembler.push(payload, info.fin);
		} catch {
			finish('ws:1009', 'message too large');
			socket.close(1009);
			return;
		}
		if (!message) {
			// More fragments follow: let them come, the whole message is bounded by the assembler.
			stream.consumed(payload.length);
			return;
		}
		// `message` may be a view of the frame when it came in one piece: copy it.
		const copy = info.fin && message === payload ? Buffer.from(message) : message;
		if (open) {
			deliver(copy, info.text, payload.length);
		} else {
			early.push({ message: copy, text: info.text, size: payload.length });
		}
	};
	stream.onend = () => socket.close(1000);
	stream.onreset = info => {
		over = true;
		const code = /^ws:(\d{4})$/.exec(info.code)?.[1];
		try {
			socket.close(code && Number(code) >= 3000 ? Number(code) : 1000, info.reason.slice(0, 100));
		} catch {
			socket.terminate();
		}
	};
}
