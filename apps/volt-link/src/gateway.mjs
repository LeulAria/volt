/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Volt Link gateway: gives a computer a public https address without an account.
//
// A computer dials this gateway over iroh (ALPN volt/gateway/1) and registers. Browsers reach
// `https://<slug>.<domain>`; TLS ends at Caddy in front, which forwards plain HTTP/1.1 to this
// listener. For each incoming TCP connection the gateway reads the request head, finds the
// computer by the Host header, opens a `{"t":"tcp","target":"volt"}` stream on that computer's
// connection and splices bytes both ways (so WebSocket upgrades and long streams just work).
//
// One TCP connection serves ONE computer for its whole life. A proxy that reuses upstream
// connections for different hosts would cross computers, so: the front proxy must turn upstream
// keep-alive off (deploy/ does), and as a second lock this gateway sets `Connection: close` on
// every first request that is not an upgrade. Nothing else of the request is changed.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
	ALPN_GATEWAY, formatTicket, loopbackAddrs, openEndpoint, pipeStreamToSocket, readJsonLine, writeJsonLine, writePrivateFile,
} from './endpoint.mjs';

export const MAX_STREAMS_PER_COMPUTER = 256;
export const HTTP_HEADER_DEADLINE_MS = 10_000;
export const HTTP_HEADER_CAP = 16 * 1024;
export const SEEN_TTL_MS = 24 * 60 * 60 * 1000;
const REGISTER_DEADLINE_MS = 10_000;
const STREAM_OPEN_DEADLINE_MS = 10_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_SOURCE = 20;
const RATE_MAX_PER_ID = 10;
const MAX_REGISTRATIONS = 10_000;
const MAX_SEEN = 50_000;
const MAX_TCP_CONNECTIONS = 8192;
const SLUG_RE = /^[a-z2-7]{20}$/;
const NOT_CONNECTED = 'This computer is not connected to Volt Link.';

const noop = () => { };
const encoder = new TextEncoder();

// ---------------------------------------------------------------------------------------------
// Slug
// ---------------------------------------------------------------------------------------------

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** Lowercase RFC 4648 base32 without padding. */
export function base32(bytes) {
	let out = '';
	let bits = 0;
	let value = 0;
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += B32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) { out += B32[(value << (5 - bits)) & 31]; }
	return out;
}

/** The public name of a computer: first 20 chars of base32(sha256(its 32 endpoint id bytes)). */
export function slugOf(idBytes) {
	return base32(crypto.createHash('sha256').update(idBytes).digest()).slice(0, 20);
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/** A sliding-window counter: `hit(key)` is false once `max` hits happened in the last `windowMs`. */
function rateLimiter(max, windowMs) {
	const hits = new Map();
	return {
		hit(key) {
			const now = Date.now();
			const list = (hits.get(key) ?? []).filter(t => now - t < windowMs);
			if (list.length >= max) { hits.set(key, list); return false; }
			list.push(now);
			hits.set(key, list);
			return true;
		},
		sweep() {
			const now = Date.now();
			for (const [key, list] of hits) {
				if (!list.some(t => now - t < windowMs)) { hits.delete(key); }
			}
		},
	};
}

function withDeadline(promise, ms, message) {
	let timer;
	const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
	promise.catch(noop);
	return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function splitHostPort(text) {
	const i = text.lastIndexOf(':');
	if (i <= 0) { throw new Error('--listen must be host:port'); }
	const port = Number(text.slice(i + 1));
	if (!Number.isInteger(port) || port < 0 || port > 65535) { throw new Error('--listen has a bad port'); }
	return { host: text.slice(0, i).replace(/^\[|\]$/g, ''), port };
}

/** The host of a Host header: lowercase, without port and trailing dot. */
function hostName(value) {
	let host = String(value ?? '').trim().toLowerCase();
	if (host.startsWith('[')) {
		const end = host.indexOf(']');
		return end === -1 ? host : host.slice(1, end);
	}
	const colon = host.lastIndexOf(':');
	if (colon !== -1 && /^\d*$/.test(host.slice(colon + 1))) { host = host.slice(0, colon); }
	return host.replace(/\.$/, '');
}

function normalizeDomain(domain) {
	const value = String(domain ?? '').trim().toLowerCase().replace(/\.$/, '');
	if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(value)) {
		throw new Error('--domain is not a host name');
	}
	return value;
}

/**
 * Parses a request head (everything up to and including the blank line).
 * Returns `{ method, target, host, upgrade, lines }` or undefined when it is not HTTP/1.x.
 */
function parseHead(head) {
	const lines = head.toString('latin1').split('\r\n');
	const first = /^([A-Z]{1,16}) (\S{1,8192}) HTTP\/1\.[01]$/.exec(lines[0] ?? '');
	if (!first) { return undefined; }
	let host;
	let hosts = 0;
	let upgrade = false;
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (line === '') { break; }
		const colon = line.indexOf(':');
		if (colon <= 0) { return undefined; }
		const name = line.slice(0, colon).toLowerCase();
		if (name === 'host') { host = hostName(line.slice(colon + 1)); hosts++; }
		if (name === 'upgrade') { upgrade = true; }
	}
	if (hosts !== 1 || !host) { return undefined; }
	return { method: first[1], target: first[2], host, upgrade, lines };
}

/** The head again with `Connection: close` in place of any Connection / Keep-Alive headers. */
function closeAfterThisRequest(lines) {
	const out = [lines[0]];
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (line === '') { break; }
		const name = line.slice(0, line.indexOf(':')).toLowerCase();
		if (name === 'connection' || name === 'keep-alive' || name === 'proxy-connection') { continue; }
		out.push(line);
	}
	out.push('Connection: close', '', '');
	return Buffer.from(out.join('\r\n'), 'latin1');
}

function reply(socket, status, reason, body, headers = {}) {
	if (socket.destroyed) { return; }
	const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
	const head = [
		`HTTP/1.1 ${status} ${reason}`,
		`Content-Type: ${headers['content-type'] ?? 'text/plain; charset=utf-8'}`,
		`Content-Length: ${payload.length}`,
		'Cache-Control: no-store',
		'X-Content-Type-Options: nosniff',
		'Connection: close',
		'', '',
	].join('\r\n');
	socket.on('error', noop);
	socket.end(Buffer.concat([Buffer.from(head, 'latin1'), payload]));
	// A client that never reads must not hold the socket open.
	setTimeout(() => socket.destroy(), 5000).unref();
}

// ---------------------------------------------------------------------------------------------
// The gateway
// ---------------------------------------------------------------------------------------------

/**
 * Starts a gateway.
 *
 * - `dir`: state folder (key, and `gateway-seen.json`: which slugs registered in the last 24 h).
 * - `listen`: `host:port` of the plain HTTP listener (port 0 picks one).
 * - `domain`: computers get `<slug>.<domain>`.
 * - `relays`, `relayQuicPort`: as in `openEndpoint` (`'none'` for tests without a network).
 * - `scheme`: scheme of the public URLs, `https` by default.
 * - `serveFile`: a file served as `/volt-link.tgz` (and its `.sha256`) on the bare domain.
 * - `log`: `(obj) => void` for events, `logError`: `(text) => void`.
 *
 * Returns `{ id, ticket, host, port, url(slug), registrations(), close() }`.
 */
export async function startGateway({ dir, keyFile, listen, domain, relays, relayQuicPort, scheme = 'https', serveFile, log = noop, logError = noop } = {}) {
	if (!dir) { throw new Error('--dir is required'); }
	if (!listen) { throw new Error('--listen is required'); }
	if (scheme !== 'https' && scheme !== 'http') { throw new Error('--public-url-scheme must be https or http'); }
	const zone = normalizeDomain(domain);
	const bind = splitHostPort(listen);

	const endpoint = await openEndpoint({ dir, keyFile, relays, relayQuicPort, alpns: [ALPN_GATEWAY] });
	const gatewayId = endpoint.id().toString();
	if (relays !== 'none') {
		await withDeadline(endpoint.online(), 15_000, 'relay not reachable yet').catch(err => logError(String(err.message)));
	}

	/** slug -> { conn, id, name, streams, since } */
	const live = new Map();
	/** slug -> last time (ms) it was registered; kept 24 h so certificate renewals are still allowed. */
	const seen = new Map();
	const seenFile = path.join(dir, 'gateway-seen.json');
	try {
		const stored = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
		const now = Date.now();
		for (const [slug, at] of Object.entries(stored?.seen ?? {})) {
			if (SLUG_RE.test(slug) && typeof at === 'number' && now - at < SEEN_TTL_MS) { seen.set(slug, at); }
		}
	} catch { /* first run, or unreadable: start empty */ }
	let seenDirty = false;
	const saveSeen = () => {
		if (!seenDirty) { return; }
		seenDirty = false;
		try { writePrivateFile(seenFile, JSON.stringify({ seen: Object.fromEntries(seen) })); } catch (err) { logError(`cannot save gateway-seen.json: ${err.code ?? 'error'}`); }
	};
	const markSeen = slug => {
		seen.delete(slug); // keep insertion order = age order
		seen.set(slug, Date.now());
		while (seen.size > MAX_SEEN) { seen.delete(seen.keys().next().value); }
		seenDirty = true;
	};
	const wasSeen = slug => {
		if (live.has(slug)) { return true; }
		const at = seen.get(slug);
		return at !== undefined && Date.now() - at < SEEN_TTL_MS;
	};

	const perSource = rateLimiter(RATE_MAX_PER_SOURCE, RATE_WINDOW_MS);
	const perId = rateLimiter(RATE_MAX_PER_ID, RATE_WINDOW_MS);
	const housekeeping = setInterval(() => {
		perSource.sweep();
		perId.sweep();
		const now = Date.now();
		for (const [slug, at] of seen) {
			if (now - at >= SEEN_TTL_MS && !live.has(slug)) { seen.delete(slug); seenDirty = true; }
		}
		for (const slug of live.keys()) { markSeen(slug); }
		saveSeen();
	}, 60_000);
	housekeeping.unref();

	const urlOf = slug => `${scheme}://${slug}.${zone}`;
	let closed = false;

	// ---- computers ----

	const closeConn = (conn, code, reason) => {
		try { conn.close(BigInt(code), encoder.encode(reason)); } catch { /* already closed */ }
	};

	async function serveComputer(incoming) {
		let source = 'unknown';
		try {
			const from = await incoming.remoteAddr();
			if (from.kind === 'ip' && from.addr) {
				source = from.addr.slice(0, from.addr.lastIndexOf(':'));
			} else {
				source = `${from.kind}:${from.endpointId ?? from.addr ?? ''}`;
			}
		} catch { /* keep 'unknown' */ }
		if (!perSource.hit(source)) {
			await incoming.refuse().catch(noop);
			return;
		}
		const conn = await (await incoming.accept()).connect();
		const id = conn.remoteId();
		const idText = id.toString();
		const slug = slugOf(id.toBytes());
		if (!perId.hit(idText)) {
			closeConn(conn, 429, 'too many registrations');
			return;
		}
		try { conn.setMaxConcurrentBiStreams(2n); conn.setMaxConcurrentUniStreams(0n); } catch { /* older binding */ }

		let entry;
		try {
			// The computer opens one stream to register; it may open it again later to refresh.
			for (let first = true; ; first = false) {
				const stream = first
					? await withDeadline(conn.acceptBi(), REGISTER_DEADLINE_MS, 'no registration')
					: await conn.acceptBi();
				if (!first && !perId.hit(idText)) { throw new Error('too many registrations'); }
				const header = await readJsonLine(stream.recv);
				if (header.t !== 'register') {
					await writeJsonLine(stream.send, { ok: false, error: 'only register is served here' });
					await stream.send.finish().catch(noop);
					if (!entry) { throw new Error('not a registration'); }
					continue;
				}
				if (!entry) {
					if (live.size >= MAX_REGISTRATIONS && !live.has(slug)) {
						await writeJsonLine(stream.send, { ok: false, error: 'the gateway is full' });
						await stream.send.finish().catch(noop);
						throw new Error('gateway full');
					}
					entry = { conn, id: idText, name: '', streams: 0, since: Date.now() };
					const older = live.get(slug);
					live.set(slug, entry);
					markSeen(slug);
					saveSeen();
					if (older && older.conn !== conn) { closeConn(older.conn, 0, 'replaced by a newer connection'); }
					log({ event: 'registered', slug, replaced: Boolean(older) });
				}
				entry.name = typeof header.name === 'string' ? header.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 64) : '';
				await writeJsonLine(stream.send, { ok: true, url: urlOf(slug) });
				await stream.send.finish().catch(noop);
			}
		} catch (err) {
			closeConn(conn, 0, String(err?.message ?? 'closed').slice(0, 60));
		} finally {
			if (entry && live.get(slug) === entry) {
				live.delete(slug);
				markSeen(slug);
				log({ event: 'unregistered', slug });
			}
		}
	}

	(async () => {
		for (; ;) {
			let incoming;
			try { incoming = await endpoint.acceptNext(); } catch { break; }
			if (!incoming) { break; }
			serveComputer(incoming).catch(noop);
		}
	})();

	// ---- browsers ----

	let fileHash; // { key, hex }
	const sha256OfServeFile = () => {
		const stat = fs.statSync(serveFile);
		const key = `${stat.size}:${stat.mtimeMs}`;
		if (fileHash?.key !== key) {
			fileHash = { key, hex: crypto.createHash('sha256').update(fs.readFileSync(serveFile)).digest('hex') };
		}
		return fileHash.hex;
	};

	function serveOwn(socket, request) {
		if (request.method !== 'GET' && request.method !== 'HEAD') { return reply(socket, 405, 'Method Not Allowed', 'method not allowed\n'); }
		let url;
		try { url = new URL(request.target, 'http://gateway.invalid'); } catch { return reply(socket, 400, 'Bad Request', 'bad request\n'); }
		switch (url.pathname) {
			case '/healthz':
				return reply(socket, 200, 'OK', 'ok');
			case '/ask': {
				// Caddy's on-demand TLS asks before it gets a certificate for a name.
				const name = hostName(url.searchParams.get('domain') ?? '');
				const slug = name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : '';
				return SLUG_RE.test(slug) && wasSeen(slug) ? reply(socket, 200, 'OK', 'ok') : reply(socket, 404, 'Not Found', 'unknown\n');
			}
			case '/ticket':
				// Public by design: the gateway's id, its relay and its base URL. No secret in it.
				return reply(socket, 200, 'OK', ticket() + '\n');
			case '/volt-link.tgz':
			case '/volt-link.tgz.sha256': {
				if (!serveFile) { break; }
				try {
					if (url.pathname.endsWith('.sha256')) { return reply(socket, 200, 'OK', `${sha256OfServeFile()}  volt-link.tgz\n`); }
					return reply(socket, 200, 'OK', fs.readFileSync(serveFile), { 'content-type': 'application/gzip' });
				} catch {
					break;
				}
			}
		}
		return reply(socket, 404, 'Not Found', 'not found\n');
	}

	async function serveBrowser(socket, request, head, rest) {
		const slug = request.host.slice(0, -zone.length - 1);
		const entry = SLUG_RE.test(slug) ? live.get(slug) : undefined;
		if (!entry) { return reply(socket, 502, 'Bad Gateway', NOT_CONNECTED + '\n'); }
		if (entry.streams >= MAX_STREAMS_PER_COMPUTER) { return reply(socket, 503, 'Service Unavailable', 'This computer has too many open connections.\n'); }
		entry.streams++;
		try {
			let stream;
			try {
				stream = await withDeadline(entry.conn.openBi(), STREAM_OPEN_DEADLINE_MS, 'stream open timed out');
				await writeJsonLine(stream.send, { t: 'tcp', target: 'volt' });
				const answer = await readJsonLine(stream.recv, undefined, STREAM_OPEN_DEADLINE_MS);
				if (answer.ok !== true) { throw new Error('refused'); }
			} catch {
				if (stream) {
					Promise.resolve().then(() => stream.send.reset(0n)).catch(noop);
					Promise.resolve().then(() => stream.recv.stop(0n)).catch(noop);
				}
				return reply(socket, 502, 'Bad Gateway', NOT_CONNECTED + '\n');
			}
			if (socket.destroyed) {
				Promise.resolve().then(() => stream.send.reset(0n)).catch(noop);
				return;
			}
			// An upgrade keeps its Connection header; any other request is the only one on this connection.
			const first = request.upgrade ? head : closeAfterThisRequest(request.lines);
			await stream.send.writeAll(rest.length ? Buffer.concat([first, rest]) : first);
			const done = pipeStreamToSocket(stream, socket);
			socket.resume();
			await done;
		} catch {
			socket.destroy();
		} finally {
			entry.streams--;
		}
	}

	const sockets = new Set();
	const ownHosts = new Set([zone, 'localhost', '127.0.0.1', '::1', bind.host.toLowerCase()]);
	const server = net.createServer({ allowHalfOpen: true, noDelay: true }, socket => {
		sockets.add(socket);
		socket.once('close', () => sockets.delete(socket));
		socket.on('error', noop);
		const chunks = [];
		let size = 0;
		const timer = setTimeout(() => { cleanup(); reply(socket, 408, 'Request Timeout', 'request timed out\n'); }, HTTP_HEADER_DEADLINE_MS);
		const cleanup = () => {
			clearTimeout(timer);
			socket.off('data', onData);
			socket.off('end', onEnd);
		};
		const onEnd = () => { cleanup(); socket.destroy(); };
		const onData = chunk => {
			chunks.push(chunk);
			size += chunk.length;
			const all = chunks.length === 1 ? chunk : Buffer.concat(chunks, size);
			const end = all.indexOf('\r\n\r\n');
			if (end === -1 || end + 4 > HTTP_HEADER_CAP) {
				if (size >= HTTP_HEADER_CAP || end !== -1) { cleanup(); reply(socket, 431, 'Request Header Fields Too Large', 'request header too large\n'); }
				return;
			}
			socket.pause();
			cleanup();
			const head = all.subarray(0, end + 4);
			const rest = all.subarray(end + 4);
			const request = parseHead(head);
			if (!request) { socket.resume(); return reply(socket, 400, 'Bad Request', 'bad request\n'); }
			if (request.host.endsWith(`.${zone}`)) {
				serveBrowser(socket, request, head, rest).catch(() => socket.destroy());
			} else if (ownHosts.has(request.host)) {
				socket.resume();
				serveOwn(socket, request);
			} else {
				socket.resume();
				reply(socket, 404, 'Not Found', 'not found\n');
			}
		};
		socket.on('data', onData);
		socket.on('end', onEnd);
	});
	server.maxConnections = MAX_TCP_CONNECTIONS;
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(bind.port, bind.host, () => { server.off('error', reject); resolve(); });
	});
	server.on('error', err => logError(`listener: ${err.code ?? err.message}`));

	function ticket() {
		const relayList = Array.isArray(relays) ? relays.filter(Boolean) : [];
		let relay = relayList[0];
		if (!relay && relays !== 'none') {
			try { relay = endpoint.addr().relayUrl() ?? undefined; } catch { /* closed */ }
		}
		return formatTicket({
			id: gatewayId,
			relay,
			gw: `${scheme}://${zone}`,
			addrs: relays === 'none' ? loopbackAddrs(endpoint) : [],
		});
	}

	return {
		id: gatewayId,
		get ticket() { return ticket(); },
		host: server.address().address,
		port: server.address().port,
		url: urlOf,
		registrations: () => [...live].map(([slug, e]) => ({ slug, id: e.id, name: e.name, streams: e.streams, since: e.since })),
		async close() {
			if (closed) { return; }
			closed = true;
			clearInterval(housekeeping);
			for (const slug of live.keys()) { markSeen(slug); }
			saveSeen();
			for (const socket of sockets) { socket.destroy(); }
			await new Promise(resolve => server.close(() => resolve()));
			for (const entry of live.values()) { closeConn(entry.conn, 0, 'gateway stopping'); }
			await withDeadline(endpoint.close(), 3000, 'close timed out').catch(noop);
		},
	};
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

const USAGE = 'usage: volt-link gateway --dir D --listen 127.0.0.1:PORT --domain DOMAIN [--relay URL]... [--relay-quic-port N] [--public-url-scheme https] [--serve-file PATH] [--key-file PATH]';

export function parseGatewayArgs(argv) {
	const args = [...argv];
	if (args[0] === 'gateway') { args.shift(); }
	const out = { relays: [] };
	const names = {
		'--dir': 'dir', '--listen': 'listen', '--domain': 'domain', '--relay-quic-port': 'relayQuicPort',
		'--public-url-scheme': 'scheme', '--serve-file': 'serveFile', '--key-file': 'keyFile',
	};
	for (let i = 0; i < args.length; i++) {
		let flag = args[i];
		let value;
		const eq = flag.indexOf('=');
		if (flag.startsWith('--') && eq !== -1) { value = flag.slice(eq + 1); flag = flag.slice(0, eq); }
		if (flag !== '--relay' && !names[flag]) { throw new Error(`unknown option ${flag}\n${USAGE}`); }
		if (value === undefined) { value = args[++i]; }
		if (value === undefined) { throw new Error(`${flag} needs a value\n${USAGE}`); }
		if (flag === '--relay') { out.relays.push(value); } else { out[names[flag]] = value; }
	}
	if (!out.dir || !out.listen || !out.domain) { throw new Error(USAGE); }
	if (out.relayQuicPort !== undefined) {
		const port = Number(out.relayQuicPort);
		if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error('--relay-quic-port must be a port number'); }
		out.relayQuicPort = port;
	}
	if (out.relays.length === 1 && out.relays[0] === 'none') {
		out.relays = 'none';
	} else {
		for (const url of out.relays) {
			if (!/^https?:\/\//i.test(url)) { throw new Error('--relay must be an http(s) url'); }
		}
	}
	return out;
}

/** `volt-link gateway ...`: runs until SIGINT/SIGTERM. Events are JSON lines on stdout, logs on stderr. */
export async function runGateway(argv) {
	const options = parseGatewayArgs(argv);
	const log = obj => process.stdout.write(JSON.stringify(obj) + '\n');
	const logError = text => process.stderr.write(`[volt-link gateway] ${text}\n`);
	const gateway = await startGateway({ ...options, log, logError });
	log({ event: 'ready', id: gateway.id, ticket: gateway.ticket, listen: `${gateway.host}:${gateway.port}` });
	await new Promise(resolve => {
		const stop = () => resolve();
		process.once('SIGINT', stop);
		process.once('SIGTERM', stop);
	});
	await gateway.close();
}
