/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The shared library of the sidecar: the endpoint (key, relays, post-quantum key exchange),
// the one-line JSON stream header, the stream <-> TCP socket pump, tickets and path summaries.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/** The iroh binding (CommonJS, N-API). Re-exported so every module shares one copy. */
export const iroh = require('@number0/iroh');
const { Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode } = iroh;

export const ALPN_LINK = 'volt/link/1';
export const ALPN_GATEWAY = 'volt/gateway/1';
export const MAX_HEADER_BYTES = 1024;
export const HEADER_DEADLINE_MS = 5000;
/** Bytes asked of a QUIC stream per read, and the most socket data held while one write is in flight. */
export const READ_CHUNK = 1 << 20;

const encoder = new TextEncoder();
const noop = () => { };

export function alpnBytes(name) {
	return encoder.encode(name);
}

// ---------------------------------------------------------------------------------------------
// State folder and key
// ---------------------------------------------------------------------------------------------

/** Creates the state folder 0700 when it is missing. An existing folder is left as it is. */
export function ensureDir(dir) {
	if (!dir) { throw new Error('--dir is required'); }
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		fs.chmodSync(dir, 0o700); // mkdir's mode is cut by the umask
	}
	return dir;
}

/** Writes `data` to `file` with mode 0600, atomically (temp file in the same folder, then rename). */
export function writePrivateFile(file, data) {
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
	fs.writeFileSync(tmp, data, { mode: 0o600 });
	fs.chmodSync(tmp, 0o600);
	fs.renameSync(tmp, file);
}

/** The 32 raw key bytes of `keyFile`, created (0600) when missing. Never logged. */
export function loadOrCreateKey(keyFile) {
	let bytes;
	try {
		bytes = fs.readFileSync(keyFile);
	} catch (err) {
		if (err.code !== 'ENOENT') { throw new Error(`cannot read the key file: ${err.code ?? 'error'}`); }
	}
	if (bytes) {
		if (bytes.length !== 32) { throw new Error('the key file is not 32 bytes'); }
		if ((fs.statSync(keyFile).mode & 0o077) !== 0) { fs.chmodSync(keyFile, 0o600); }
		return new Uint8Array(bytes);
	}
	const fresh = iroh.SecretKey.generate().toBytes();
	fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
	try {
		// 'wx': never overwrite a key another process created in the meantime.
		fs.writeFileSync(keyFile, fresh, { mode: 0o600, flag: 'wx' });
		fs.chmodSync(keyFile, 0o600);
	} catch (err) {
		if (err.code === 'EEXIST') { return loadOrCreateKey(keyFile); }
		throw new Error(`cannot write the key file: ${err.code ?? 'error'}`);
	}
	return new Uint8Array(fresh);
}

/**
 * Binds the endpoint of this device.
 *
 * - `dir`: state folder (created 0700); `keyFile` defaults to `<dir>/link.key` (32 raw bytes, 0600).
 * - `relays`: a list of relay URLs, or empty/undefined for iroh's default relays, or `'none'`
 *   for no relay and no discovery at all (tests, loopback benchmarks).
 * - `relayQuicPort`: the QUIC address-discovery port of the custom relays.
 * - `alpns`: the protocols this endpoint accepts (strings or bytes); empty for a dial-only endpoint.
 * - `bindAddr`: optional `host:port` for the UDP socket.
 *
 * Returns the iroh `Endpoint`. Key exchange is `PreferPostQuantum` (X25519MLKEM768 first).
 */
export async function openEndpoint({ dir, keyFile, relays, relayQuicPort, alpns = [], bindAddr } = {}) {
	if (dir) { ensureDir(dir); }
	const file = keyFile ?? (dir ? path.join(dir, 'link.key') : undefined);
	if (!file) { throw new Error('openEndpoint needs dir or keyFile'); }
	const key = loadOrCreateKey(file);

	const builder = Endpoint.builder();
	const list = Array.isArray(relays) ? relays.filter(Boolean) : [];
	if (relays === 'none') {
		builder.applyMinimal();
		builder.relayMode(RelayMode.disabled());
	} else {
		builder.applyN0();
		if (list.length) {
			if (relayQuicPort) {
				const map = RelayMap.empty();
				for (const url of list) { map.insert({ url, quicPort: Number(relayQuicPort) }); }
				builder.relayMode(RelayMode.custom(map));
			} else {
				builder.relayMode(RelayMode.customFromUrls(list));
			}
		}
	}
	builder.secretKey(key);
	builder.alpns(alpns.map(a => typeof a === 'string' ? alpnBytes(a) : a));
	if (bindAddr) { builder.bindAddr(bindAddr); }
	builder.keyExchange('PreferPostQuantum'); // KeyExchange.PreferPostQuantum (a const enum in the typings)
	return builder.bind();
}

/** The endpoint id stored in `dir`, creating the key when missing, without binding a socket. */
export function endpointIdOf({ dir, keyFile }) {
	if (dir) { ensureDir(dir); }
	const key = loadOrCreateKey(keyFile ?? path.join(dir, 'link.key'));
	return iroh.SecretKey.fromBytes(key).public().toString();
}

/** `127.0.0.1:<port>` for each UDP socket the endpoint is bound to (same-machine dialing). */
export function loopbackAddrs(endpoint) {
	const out = new Set();
	for (const sock of endpoint.boundSockets()) {
		const port = Number(sock.slice(sock.lastIndexOf(':') + 1));
		if (port > 0 && !sock.startsWith('[')) { out.add(`127.0.0.1:${port}`); }
	}
	return [...out];
}

// ---------------------------------------------------------------------------------------------
// Stream header: one JSON line each way
// ---------------------------------------------------------------------------------------------

/**
 * Reads ONE `\n`-ended JSON line of at most `max` bytes, within `deadlineMs`.
 * It reads byte by byte so it never takes bytes that follow the line (raw data comes next).
 * Throws on a long line, a slow sender, an early end or bad JSON.
 */
export async function readJsonLine(recvStream, max = MAX_HEADER_BYTES, deadlineMs = HEADER_DEADLINE_MS) {
	let timer;
	const deadline = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error('header read timed out')), deadlineMs);
	});
	const read = (async () => {
		const buf = Buffer.allocUnsafe(max);
		let n = 0;
		for (; ;) {
			const chunk = await recvStream.read(1);
			if (!chunk || chunk.length === 0) { throw new Error('stream ended before the header line'); }
			if (chunk[0] === 0x0a) { break; }
			if (n >= max - 1) { throw new Error('header line too long'); }
			buf[n++] = chunk[0];
		}
		let value;
		try { value = JSON.parse(buf.subarray(0, n).toString('utf8')); } catch { throw new Error('header is not JSON'); }
		if (value === null || typeof value !== 'object' || Array.isArray(value)) { throw new Error('header is not a JSON object'); }
		return value;
	})();
	read.catch(noop); // a late failure after the deadline is not an unhandled rejection
	try {
		return await Promise.race([read, deadline]);
	} finally {
		clearTimeout(timer);
	}
}

/** Writes `obj` as ONE JSON line. */
export async function writeJsonLine(sendStream, obj) {
	const line = Buffer.from(JSON.stringify(obj) + '\n', 'utf8');
	if (line.length > MAX_HEADER_BYTES) { throw new Error('header line too long'); }
	await sendStream.writeAll(line);
}

// ---------------------------------------------------------------------------------------------
// Stream <-> socket pump
// ---------------------------------------------------------------------------------------------

/** Closes a socket so its peer sees a reset, not a clean end: the data was cut short. */
export function abortSocket(socket) {
	try {
		if (typeof socket.resetAndDestroy === 'function' && !socket.destroyed) { socket.resetAndDestroy(); } else { socket.destroy(); }
	} catch {
		socket.destroy();
	}
}

/**
 * Forwards bytes both ways between a QUIC bi-stream and a TCP socket until both directions are
 * done. The socket should be created with `allowHalfOpen: true` so each direction ends on its own.
 *
 * - stream -> socket: reads of up to 1 MiB; waits for `drain` when the socket buffer is full.
 * - socket -> stream: chunks that arrive while a stream write is in flight are joined into the
 *   next write; the socket is paused once 1 MiB waits, and resumed when the write is through.
 * - a failure on either side resets the stream and destroys the socket.
 *
 * Never rejects. Resolves `{ tx, rx, error? }`: bytes socket->stream, bytes stream->socket.
 */
export function pipeStreamToSocket(biStream, socket) {
	const send = biStream.send;
	const recv = biStream.recv;
	try { socket.setNoDelay(true); } catch { /* not a TCP socket */ }

	return new Promise(resolve => {
		let tx = 0;
		let rx = 0;
		let upDone = false;
		let downDone = false;
		let settled = false;

		const settle = error => {
			if (settled) { return; }
			settled = true;
			socket.off('data', onData);
			socket.off('end', onEnd);
			socket.off('error', onError);
			socket.off('close', onClose);
			if (error) {
				socket.on('error', noop);
				abortSocket(socket);
				Promise.resolve().then(() => send.reset(0n)).catch(noop);
				Promise.resolve().then(() => recv.stop(0n)).catch(noop);
				resolve({ tx, rx, error: String(error?.message ?? error) });
			} else {
				if (!socket.destroyed) { socket.destroySoon?.(); }
				resolve({ tx, rx });
			}
		};
		const maybeDone = () => { if (upDone && downDone) { settle(); } };

		// socket -> stream
		let queue = [];
		let queued = 0;
		let writing = false;
		let ended = false;
		let paused = false;
		const flush = async () => {
			if (writing) { return; }
			writing = true;
			try {
				while (queue.length && !settled) {
					const batch = queue.length === 1 ? queue[0] : Buffer.concat(queue, queued);
					queue = [];
					queued = 0;
					await send.writeAll(batch);
					tx += batch.length;
					if (paused && !settled) { paused = false; socket.resume(); }
				}
				if (ended && !settled) {
					await send.finish();
					upDone = true;
					maybeDone();
				}
			} catch (err) {
				settle(err);
			} finally {
				writing = false;
			}
		};
		const onData = chunk => {
			queue.push(chunk);
			queued += chunk.length;
			if (queued >= READ_CHUNK && !paused) { paused = true; socket.pause(); }
			flush();
		};
		const onEnd = () => { ended = true; flush(); };
		const onError = err => settle(err);
		// A close after a clean end in both directions is normal: the last bytes read from the
		// socket may still be on their way into the stream, so let that write finish.
		const onClose = () => { if (!(ended && downDone)) { settle(new Error('socket closed')); } };
		socket.on('data', onData);
		socket.on('end', onEnd);
		socket.on('error', onError);
		socket.on('close', onClose);
		if (socket.destroyed) { settle(new Error('socket closed')); return; }
		if (socket.readableEnded) { onEnd(); }

		// stream -> socket
		(async () => {
			try {
				for (; ;) {
					const buf = await recv.read(READ_CHUNK);
					if (settled) { return; }
					if (!buf || buf.length === 0) { break; }
					rx += buf.length;
					if (!socket.write(buf)) {
						await new Promise(next => {
							const done = () => { socket.off('drain', done); socket.off('close', done); next(); };
							socket.on('drain', done);
							socket.on('close', done);
						});
						if (settled) { return; }
					}
				}
				socket.end();
				downDone = true;
				maybeDone();
			} catch (err) {
				settle(err);
			}
		})();
	});
}

// ---------------------------------------------------------------------------------------------
// Lanes: one TCP connection over several streams
// ---------------------------------------------------------------------------------------------

/** How many streams carry one TCP connection by default, and the most a peer may ask for. */
export const DEFAULT_LANES = 4;
export const MAX_LANES = 8;
const LANE_FRAME = 128 * 1024;
const LANE_END = 0xffffffff;
/** Frames a lane may hold ahead of the next one due before its reader waits. */
const LANE_AHEAD = 64;

/** The lane count both sides use: what was asked, within 1..MAX_LANES. */
export function laneCount(asked) {
	const n = Number(asked);
	return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_LANES) : 1;
}

/**
 * Like `pipeStreamToSocket`, over several bi-streams ("lanes") at once. A QUIC stream may only
 * have about 1.25 MB in flight, which caps one stream near 50 Mbit/s on a 200 ms path; lanes each
 * have their own allowance, so one TCP connection gets the sum.
 *
 * Each direction cuts the bytes into frames `[u32 seq][u32 len][payload]`, sent on whichever lane
 * has the least waiting, and put back in order on arrival. The end of a direction is a frame with
 * len 0xffffffff whose seq is the number of frames sent.
 *
 * Never rejects. Resolves `{ tx, rx, error? }`.
 */
export function pipeLanesToSocket(lanes, socket) {
	if (lanes.length === 1) { return pipeStreamToSocket(lanes[0], socket); }
	try { socket.setNoDelay(true); } catch { /* not a TCP socket */ }
	const sends = lanes.map(lane => lane.send);
	const recvs = lanes.map(lane => lane.recv);

	return new Promise(resolve => {
		let tx = 0;
		let rx = 0;
		let upDone = false;
		let downDone = false;
		let settled = false;
		const wakers = new Set();
		const wakeAll = () => { for (const wake of [...wakers]) { wake(); } };

		const settle = error => {
			if (settled) { return; }
			settled = true;
			socket.off('data', onData);
			socket.off('end', onEnd);
			socket.off('error', onError);
			socket.off('close', onClose);
			wakeAll();
			if (error) {
				socket.on('error', noop);
				abortSocket(socket);
				for (const send of sends) { Promise.resolve().then(() => send.reset(0n)).catch(noop); }
				for (const recv of recvs) { Promise.resolve().then(() => recv.stop(0n)).catch(noop); }
				resolve({ tx, rx, error: String(error?.message ?? error) });
			} else {
				if (!socket.destroyed) { socket.destroySoon?.(); }
				resolve({ tx, rx });
			}
		};
		const maybeDone = () => { if (upDone && downDone) { settle(); } };

		// socket -> lanes
		const queues = sends.map(() => ({ frames: [], bytes: 0, writing: false, finished: false }));
		let seq = 0;
		let waiting = 0;
		let ended = false;
		let paused = false;
		let pending = [];
		let pendingBytes = 0;
		const header = (n, len) => { const h = Buffer.allocUnsafe(8); h.writeUInt32BE(n, 0); h.writeUInt32BE(len, 4); return h; };
		const drainLane = async index => {
			const queue = queues[index];
			if (queue.writing) { return; }
			queue.writing = true;
			try {
				while (queue.frames.length && !settled) {
					const batch = queue.frames.length === 1 ? queue.frames[0] : Buffer.concat(queue.frames);
					const size = queue.bytes;
					queue.frames = [];
					queue.bytes = 0;
					await sends[index].writeAll(batch);
					waiting -= size;
					if (paused && waiting < READ_CHUNK * sends.length && !settled) { paused = false; socket.resume(); }
				}
				if (ended && !queue.finished && !settled && !queue.frames.length) {
					queue.finished = true;
					await sends[index].finish();
					if (queues.every(q => q.finished)) { upDone = true; maybeDone(); }
				}
			} catch (err) {
				settle(err);
			} finally {
				queue.writing = false;
			}
		};
		const enqueue = (head, payload) => {
			let index = 0;
			for (let i = 1; i < queues.length; i++) { if (queues[i].bytes < queues[index].bytes) { index = i; } }
			const queue = queues[index];
			queue.frames.push(head);
			if (payload) { queue.frames.push(payload); }
			const size = 8 + (payload ? payload.length : 0);
			queue.bytes += size;
			waiting += size;
			drainLane(index);
		};
		const cut = final => {
			while (pendingBytes >= LANE_FRAME || (final && pendingBytes > 0)) {
				const all = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingBytes);
				const frame = all.subarray(0, LANE_FRAME);
				const rest = all.subarray(frame.length);
				pending = rest.length ? [rest] : [];
				pendingBytes = rest.length;
				tx += frame.length;
				enqueue(header(seq++, frame.length), frame);
			}
		};
		// Bytes below one frame go out at once when nothing else is waiting: a small request must
		// not sit until 128 KiB have gathered.
		const onData = chunk => {
			pending.push(chunk);
			pendingBytes += chunk.length;
			cut(waiting === 0);
			if (waiting + pendingBytes >= READ_CHUNK * sends.length && !paused) { paused = true; socket.pause(); }
			if (pendingBytes > 0) { setImmediate(() => { if (!settled && pendingBytes > 0) { cut(true); } }); }
		};
		const onEnd = () => {
			if (ended) { return; }
			cut(true);
			ended = true;
			enqueue(header(seq, LANE_END));
			for (let i = 0; i < queues.length; i++) { drainLane(i); }
		};
		const onError = err => settle(err);
		const onClose = () => { if (!(ended && downDone)) { settle(new Error('socket closed')); } };
		socket.on('data', onData);
		socket.on('end', onEnd);
		socket.on('error', onError);
		socket.on('close', onClose);
		if (socket.destroyed) { settle(new Error('socket closed')); return; }
		if (socket.readableEnded) { onEnd(); }

		// lanes -> socket
		const held = new Map();
		let next = 0;
		let last = -1;
		let writingOut = false;
		const deliver = async () => {
			if (writingOut) { return; }
			writingOut = true;
			try {
				while (held.has(next) && !settled) {
					const buf = held.get(next);
					held.delete(next);
					next++;
					rx += buf.length;
					wakeAll();
					if (!socket.write(buf)) {
						await new Promise(go => {
							const done = () => { socket.off('drain', done); socket.off('close', done); go(); };
							socket.on('drain', done);
							socket.on('close', done);
						});
					}
				}
				if (last >= 0 && next === last && !downDone && !settled) {
					socket.end();
					downDone = true;
					maybeDone();
				}
			} catch (err) {
				settle(err);
			} finally {
				writingOut = false;
			}
		};
		const readLane = async recv => {
			try {
				for (; ;) {
					let head;
					try { head = Buffer.from(await recv.readExact(8)); } catch { return; }
					if (settled) { return; }
					const n = head.readUInt32BE(0);
					const len = head.readUInt32BE(4);
					if (len === LANE_END) { last = n; deliver(); continue; }
					if (len > LANE_FRAME) { throw new Error('bad lane frame'); }
					const payload = len ? Buffer.from(await recv.readExact(len)) : Buffer.alloc(0);
					if (settled) { return; }
					held.set(n, payload);
					deliver();
					// This lane is far ahead of the one holding the next frame: wait for it.
					while (n > next + LANE_AHEAD && !settled) {
						await new Promise(go => { const wake = () => { wakers.delete(wake); go(); }; wakers.add(wake); });
					}
				}
			} catch (err) {
				settle(err);
			}
		};
		Promise.all(recvs.map(readLane)).then(() => {
			// Every lane ended. Frames may still wait for a slow socket; that is fine as long as the
			// end frame came and every frame before it is here.
			if (!downDone && !settled && (last < 0 || next + held.size !== last)) { settle(new Error('lanes ended early')); }
		});
	});
}

// ---------------------------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------------------------

const TICKET_SCHEME = 'voltlink://';

/** The canonical (lowercase hex) form of an endpoint id given in hex or base32. Throws when it is neither. */
export function normalizeId(text) {
	const value = String(text ?? '').trim();
	if (!/^[A-Za-z0-9]{32,80}$/.test(value)) { throw new Error('not an endpoint id'); }
	try {
		return EndpointId.fromString(value).toString();
	} catch {
		throw new Error('not an endpoint id');
	}
}

/**
 * Parses `voltlink://<id>?relay=&secret=&code=&name=&gw=&addr=` or a bare endpoint id.
 * Returns `{ id, relay?, secret?, code?, name?, gw?, addrs: [] }`. Unknown query parts are ignored.
 */
export function parseTicket(text) {
	const raw = String(text ?? '').trim();
	if (!raw) { throw new Error('empty ticket'); }
	if (raw.length > 4096) { throw new Error('ticket too long'); }
	if (!raw.toLowerCase().startsWith(TICKET_SCHEME)) {
		return { id: normalizeId(raw), addrs: [] };
	}
	const rest = raw.slice(TICKET_SCHEME.length);
	const q = rest.indexOf('?');
	const idPart = (q === -1 ? rest : rest.slice(0, q)).replace(/\/+$/, '');
	const out = { id: normalizeId(idPart), addrs: [] };
	if (q === -1) { return out; }
	const params = new URLSearchParams(rest.slice(q + 1));
	for (const key of ['relay', 'secret', 'code', 'name', 'gw']) {
		const value = params.get(key);
		if (value) { out[key] = value; }
	}
	for (const addr of params.getAll('addr')) {
		if (/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}$/.test(addr)) { out.addrs.push(addr); }
	}
	for (const key of ['relay', 'gw']) {
		if (out[key] && !/^https?:\/\//i.test(out[key])) { throw new Error(`ticket ${key} is not an http(s) url`); }
	}
	return out;
}

/** The ticket text of `{ id, relay?, secret?, code?, name?, gw?, addrs? }`. */
export function formatTicket(parts) {
	const id = normalizeId(parts?.id);
	const params = new URLSearchParams();
	for (const key of ['relay', 'secret', 'code', 'name', 'gw']) {
		if (parts[key]) { params.append(key, String(parts[key])); }
	}
	for (const addr of parts.addrs ?? []) { params.append('addr', addr); }
	const query = params.toString();
	return `${TICKET_SCHEME}${id}${query ? `?${query}` : ''}`;
}

/** The dialable address of a parsed ticket: id, relay and any direct addresses it carries. */
export function ticketAddr(ticket, fallbackRelay) {
	const relay = ticket.relay ?? fallbackRelay ?? undefined;
	return new EndpointAddr(EndpointId.fromString(ticket.id), relay, ticket.addrs?.length ? ticket.addrs : undefined);
}

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

/** The selected path of a connection: `{ path: 'direct'|'relay', rttMs, remote }`. */
export function pathOf(conn) {
	let paths = [];
	try { paths = conn.paths(); } catch { /* closed */ }
	const selected = paths.find(p => p.isSelected) ?? paths[0];
	if (!selected) {
		let rtt = null;
		try { rtt = conn.rtt(); } catch { /* closed */ }
		return { path: 'relay', rttMs: rtt === null ? 0 : round2(rtt), remote: '' };
	}
	return {
		path: selected.isRelay ? 'relay' : 'direct',
		rttMs: round2(selected.rttMs),
		remote: selected.remoteAddr,
	};
}

function round2(n) {
	return Math.round(Number(n) * 100) / 100;
}

/** Calls `onChange(pathOf(conn))` when the selected path's kind or remote changes. Returns a stop function. */
export function watchPath(conn, onChange) {
	let last = '';
	const check = () => {
		const now = pathOf(conn);
		const key = `${now.path}|${now.remote}`;
		if (key !== last && now.remote !== '') { last = key; onChange(now); }
	};
	let handle;
	try { handle = conn.watchPaths(() => { try { check(); } catch { /* closed */ } }); } catch { /* closed */ }
	check();
	return () => { Promise.resolve().then(() => handle?.stop()).catch(noop); };
}
