/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `volt-link serve`: accepts trusted devices on ALPN volt/link/1 and forwards their streams to
// loopback TCP ports of this computer. Optionally registers with a gateway.

import net from 'node:net';
import os from 'node:os';
import {
	ALPN_GATEWAY, ALPN_LINK, READ_CHUNK, alpnBytes, loopbackAddrs, openEndpoint, parseTicket, pathOf,
	pipeStreamToSocket, pipeLanesToSocket, laneCount, MAX_LANES, readJsonLine, ticketAddr, watchPath, writeJsonLine,
} from './endpoint.mjs';
import { Invites, PairLimiter, TrustStore, cleanLabel, parseTrustFlag } from './trust.mjs';
import { checkTarget, emitStdout, errorText, log, parseArgs, parseLoopback, readCommands, sleep, withTimeout } from './util.mjs';

const encoder = new TextEncoder();
const noop = () => { };
/** The only host this program ever opens a TCP connection to. */
const LOOPBACK = '127.0.0.1';
const MAX_STREAMS = 1024n;
const MAX_SOURCE_BYTES = 1 << 30;
/** How long the streams of one flow may take to all arrive, and how many flows may be gathering at once. */
const LANE_WAIT_MS = 5000;
const MAX_OPEN_FLOWS = 256;

function closeConn(conn, code, reason) {
	try { conn.close(BigInt(code), encoder.encode(reason)); } catch { /* already closed */ }
}

/** Opens a TCP connection to a port on 127.0.0.1. There is no host parameter on purpose. */
function dialLoopback(port) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: LOOPBACK, port, allowHalfOpen: true });
		socket.setNoDelay(true);
		const onError = err => reject(new Error(`cannot reach 127.0.0.1:${port} (${err.code ?? 'error'})`));
		socket.once('error', onError);
		socket.once('connect', () => { socket.off('error', onError); resolve(socket); });
	});
}

/**
 * Starts serving. Options: `dir`, `keyFile`, `forward` ('127.0.0.1:PORT'), `relays`,
 * `relayQuicPort`, `trust` (list of `ID[:grants]`), `gateway` (ticket), `name`, `bindAddr`,
 * `emit(event)`. Resolves a handle `{ id, endpoint, command(obj), stop(), ticket(extra) }`.
 */
export async function startServe(opts) {
	const emit = opts.emit ?? noop;
	const forward = opts.forward ? parseLoopback(opts.forward) : undefined;
	const name = cleanLabel(opts.name, os.hostname());
	const trust = new TrustStore(opts.dir, (opts.trust ?? []).map(parseTrustFlag));
	const invites = new Invites();
	const limiter = new PairLimiter();
	/** Live connections by peer id. */
	const live = new Map();
	let stopped = false;

	const endpoint = await openEndpoint({
		dir: opts.dir, keyFile: opts.keyFile, relays: opts.relays, relayQuicPort: opts.relayQuicPort,
		alpns: [ALPN_LINK], bindAddr: opts.bindAddr,
	});
	const id = endpoint.id().toString();

	const portOf = (target, entry) => {
		const checked = checkTarget(target);
		if (checked === 'volt') {
			if (!entry.grants.includes('volt')) { throw new Error('not allowed: volt'); }
			if (!forward) { throw new Error('no forward address'); }
			return forward.port;
		}
		if (checked === 'ssh') {
			if (!entry.grants.includes('ssh')) { throw new Error('not allowed: ssh'); }
			return 22;
		}
		if (!entry.grants.includes('ports')) { throw new Error('not allowed: ports'); }
		return Number(checked.slice(5));
	};

	// Lanes (see pipeLanesToSocket): a `tcp` stream may name a flow and a lane count; the other
	// streams of that flow arrive as `lane` streams on the same connection, in any order.
	const laneWaiter = (flows, flow) => {
		let slot = flows.get(flow);
		if (!slot) {
			slot = { lanes: new Map(), wake: noop };
			flows.set(flow, slot);
		}
		return slot;
	};
	const collectLanes = async (flows, flow, count) => {
		const slot = laneWaiter(flows, flow);
		const deadline = Date.now() + LANE_WAIT_MS;
		try {
			while (slot.lanes.size < count - 1) {
				const left = deadline - Date.now();
				if (left <= 0) { throw new Error('lanes did not arrive'); }
				await Promise.race([new Promise(resolve => { slot.wake = resolve; }), sleep(left)]);
			}
			return Array.from({ length: count - 1 }, (_, i) => slot.lanes.get(i + 1));
		} finally {
			flows.delete(flow);
		}
	};

	const serveTcp = async (send, bi, header, entry, flows) => {
		let socket;
		try {
			socket = await dialLoopback(portOf(header.target, entry));
		} catch (err) {
			await writeJsonLine(send, { ok: false, error: errorText(err) });
			await send.finish();
			return;
		}
		const lanes = flows && typeof header.flow === 'string' && /^[0-9a-f]{16}$/.test(header.flow) ? laneCount(header.lanes) : 1;
		try {
			await writeJsonLine(send, lanes > 1 ? { ok: true, lanes } : { ok: true });
		} catch (err) {
			socket.destroy();
			throw err;
		}
		if (lanes === 1) { return pipeStreamToSocket(bi, socket); }
		let extras;
		try {
			extras = await collectLanes(flows, header.flow, lanes);
		} catch (err) {
			socket.destroy();
			throw err;
		}
		await pipeLanesToSocket([bi, ...extras], socket);
	};

	const serveStream = async (bi, header, entry, flows) => {
		const send = bi.send;
		const recv = bi.recv;
		switch (header.t) {
			case 'tcp':
				return serveTcp(send, { send, recv }, header, entry, flows);
			case 'lane': {
				const n = Number(header.n);
				if (!flows || typeof header.flow !== 'string' || !/^[0-9a-f]{16}$/.test(header.flow) || !Number.isInteger(n) || n < 1 || n >= MAX_LANES || flows.size > MAX_OPEN_FLOWS) {
					throw new Error('bad lane');
				}
				const slot = laneWaiter(flows, header.flow);
				slot.lanes.set(n, { send, recv });
				slot.wake();
				// The stream now belongs to its flow; a flow that never starts is dropped below.
				setTimeout(() => {
					if (flows.get(header.flow) === slot && slot.wake === noop) {
						flows.delete(header.flow);
						Promise.resolve().then(() => send.reset(0n)).catch(noop);
						Promise.resolve().then(() => recv.stop(0n)).catch(noop);
					}
				}, LANE_WAIT_MS).unref?.();
				return;
			}
			case 'echo': {
				await writeJsonLine(send, { ok: true });
				for (; ;) {
					const buf = await recv.read(65536);
					if (!buf || buf.length === 0) { break; }
					await send.writeAll(buf);
				}
				return send.finish();
			}
			case 'sink': {
				await writeJsonLine(send, { ok: true });
				let n = 0;
				for (; ;) {
					const buf = await recv.read(READ_CHUNK);
					if (!buf || buf.length === 0) { break; }
					n += buf.length;
				}
				const out = Buffer.alloc(8);
				out.writeBigUInt64BE(BigInt(n));
				await send.writeAll(out);
				return send.finish();
			}
			case 'source': {
				const bytes = Number(header.bytes);
				if (!Number.isInteger(bytes) || bytes < 0 || bytes > MAX_SOURCE_BYTES) {
					await writeJsonLine(send, { ok: false, error: 'bad byte count' });
					return send.finish();
				}
				await writeJsonLine(send, { ok: true });
				const chunk = new Uint8Array(READ_CHUNK);
				for (let left = bytes; left > 0;) {
					const part = left >= chunk.length ? chunk : chunk.subarray(0, left);
					await send.writeAll(part);
					left -= part.length;
				}
				return send.finish();
			}
			default:
				await writeJsonLine(send, { ok: false, error: 'unknown stream type' });
				return send.finish();
		}
	};

	/** Handles a `pair` stream. Returns true when the peer is now trusted. */
	const servePair = async (bi, header, peerId, source) => {
		const send = bi.send;
		if (limiter.blocked(source)) {
			await writeJsonLine(send, { ok: false, error: 'too many attempts, try again later' }).catch(noop);
			await send.finish().catch(noop);
			return false;
		}
		const invite = invites.redeem(header.secret);
		if (!invite) {
			limiter.fail(source);
			await writeJsonLine(send, { ok: false, error: 'invite not valid' }).catch(noop);
			await send.finish().catch(noop);
			return false;
		}
		const known = trust.peers.get(peerId);
		const grants = known ? [...new Set([...known.grants, ...invite.grants])] : invite.grants;
		const entry = trust.add(peerId, invite.label || cleanLabel(header.label, 'device'), grants);
		emit({ event: 'paired', id: peerId, label: entry.label });
		await writeJsonLine(send, { ok: true, name });
		await send.finish();
		return true;
	};

	const handleConnection = async (conn, source) => {
		const peerId = conn.remoteId().toString();
		conn.setMaxConcurrentBiStreams(MAX_STREAMS);

		if (!trust.get(peerId)) {
			// An unknown device gets exactly one stream, and it must be a valid pairing.
			let paired = false;
			try {
				const bi = await withTimeout(conn.acceptBi(), 10000, 'no stream');
				const header = await readJsonLine(bi.recv);
				if (header.t === 'pair') { paired = await servePair(bi, header, peerId, source); }
			} catch { /* refused below */ }
			if (!paired) {
				// Let the refusal line reach the peer before the close (best effort).
				await sleep(50);
				closeConn(conn, 403, 'unknown device');
				return;
			}
		}

		const set = live.get(peerId) ?? new Set();
		set.add(conn);
		live.set(peerId, set);
		const peerEvent = connected => {
			const entry = trust.get(peerId);
			emit({ event: 'peer', id: peerId, label: entry?.label ?? '', connected, ...(({ path, rttMs }) => ({ path, rttMs }))(pathOf(conn)) });
		};
		const stopWatch = watchPath(conn, () => peerEvent(true));

		const flows = new Map();
		try {
			for (; ;) {
				const bi = await conn.acceptBi();
				(async () => {
					const pair = { send: bi.send, recv: bi.recv };
					try {
						const header = await readJsonLine(pair.recv);
						const entry = trust.get(peerId);
						if (!entry) { closeConn(conn, 403, 'unknown device'); return; }
						if (header.t === 'pair') { await servePair(pair, header, peerId, source); return; }
						await serveStream(pair, header, entry, flows);
					} catch {
						Promise.resolve().then(() => pair.send.reset(0n)).catch(noop);
						Promise.resolve().then(() => pair.recv.stop(0n)).catch(noop);
					}
				})();
			}
		} catch { /* the connection ended */ } finally {
			stopWatch();
			set.delete(conn);
			if (set.size === 0) { live.delete(peerId); }
			if (!stopped) {
				const entry = trust.get(peerId);
				emit({ event: 'peer', id: peerId, label: entry?.label ?? '', connected: set.size > 0, path: 'relay', rttMs: 0 });
			}
		}
	};

	const acceptLoop = async () => {
		for (; ;) {
			let incoming;
			try { incoming = await endpoint.acceptNext(); } catch { break; }
			if (!incoming) { break; }
			(async () => {
				try {
					const from = await incoming.remoteAddr();
					const accepting = await incoming.accept();
					const conn = await accepting.connect();
					// Pairing failures are counted per network source: the IP for a direct
					// connection, the relayed device otherwise.
					const source = from.kind === 'ip' && from.addr
						? `ip:${from.addr.slice(0, from.addr.lastIndexOf(':'))}`
						: `relay:${from.endpointId ?? conn.remoteId().toString()}`;
					await handleConnection(conn, source);
				} catch { /* a failed handshake */ }
			})();
		}
	};

	// ---- gateway: dial out, register, then serve the streams the gateway opens to us ----
	let gatewayConn;
	const gatewayLoop = async ticketText => {
		let ticket;
		try {
			ticket = parseTicket(ticketText);
		} catch (err) {
			emit({ event: 'gateway', state: 'off', error: errorText(err) });
			return;
		}
		const gatewayEntry = { id: ticket.id, label: 'gateway', grants: ['volt'] };
		let delay = 1000;
		while (!stopped) {
			let conn;
			try {
				conn = await endpoint.connect(ticketAddr(ticket), alpnBytes(ALPN_GATEWAY));
				gatewayConn = conn;
				conn.setMaxConcurrentBiStreams(MAX_STREAMS);
				const bi = await conn.openBi();
				const send = bi.send;
				const recv = bi.recv;
				await writeJsonLine(send, { t: 'register', name });
				const reply = await readJsonLine(recv);
				if (!reply.ok) { throw new Error(reply.error ?? 'gateway refused'); }
				emit({ event: 'gateway', state: 'on', url: String(reply.url ?? '') });
				delay = 1000;
				for (; ;) {
					const stream = await conn.acceptBi();
					(async () => {
						const pair = { send: stream.send, recv: stream.recv };
						try {
							const header = await readJsonLine(pair.recv);
							if (header.t !== 'tcp' || header.target !== 'volt') {
								await writeJsonLine(pair.send, { ok: false, error: 'not allowed' });
								await pair.send.finish();
								return;
							}
							await serveTcp(pair.send, pair, header, gatewayEntry);
						} catch {
							Promise.resolve().then(() => pair.send.reset(0n)).catch(noop);
							Promise.resolve().then(() => pair.recv.stop(0n)).catch(noop);
						}
					})();
				}
			} catch (err) {
				if (stopped) { break; }
				emit({ event: 'gateway', state: 'off', error: errorText(err) });
			} finally {
				if (conn) { closeConn(conn, 0, 'bye'); }
				gatewayConn = undefined;
			}
			await sleep(delay);
			delay = Math.min(delay * 2, 30000);
			if (!stopped) { await endpoint.networkChange().catch(noop); }
		}
	};

	const peersSnapshot = () => trust.list().map(peer => {
		const conns = [...(live.get(peer.id) ?? [])];
		const p = conns.length ? pathOf(conns[0]) : { path: 'relay', rttMs: 0 };
		return { id: peer.id, label: peer.label, grants: peer.grants, connected: conns.length > 0, path: p.path, rttMs: p.rttMs };
	});

	const stop = async () => {
		if (stopped) { return; }
		stopped = true;
		for (const set of live.values()) { for (const conn of set) { closeConn(conn, 0, 'stopped'); } }
		if (gatewayConn) { closeConn(gatewayConn, 0, 'stopped'); }
		await endpoint.close().catch(noop);
	};

	const command = obj => {
		try {
			switch (obj?.cmd) {
				case 'invite':
					invites.add(obj);
					return;
				case 'revoke': {
					const peerId = parseTrustFlag(String(obj.id)).id;
					trust.remove(peerId);
					for (const conn of [...(live.get(peerId) ?? [])]) { closeConn(conn, 403, 'revoked'); }
					return;
				}
				case 'peers':
					emit({ event: 'peers', peers: peersSnapshot() });
					return;
				case 'stop':
					return stop();
				default:
					emit({ event: 'error', message: 'unknown command' });
			}
		} catch (err) {
			emit({ event: 'error', message: errorText(err) });
		}
	};

	if (opts.relays !== 'none') {
		await withTimeout(endpoint.online(), 10000, 'offline').catch(() => log('no relay reachable yet; continuing'));
	}
	const addr = endpoint.addr();
	emit({ event: 'ready', id, relay: addr.relayUrl() ?? null, addrs: addr.directAddresses() });
	acceptLoop();
	if (opts.gateway) { gatewayLoop(opts.gateway); }

	return {
		id, endpoint, command, stop, trust,
		/** A ticket for this server reachable on this machine (loopback addresses included). */
		ticket: (extra = {}) => ({ id, relay: endpoint.addr().relayUrl() ?? undefined, addrs: loopbackAddrs(endpoint), ...extra }),
	};
}

export async function runServe(argv) {
	const { flags } = parseArgs(argv, {
		'dir': 'string', 'key-file': 'string', 'forward': 'string', 'relay': 'list', 'relay-quic-port': 'string',
		'trust': 'list', 'gateway': 'string', 'name': 'string', 'bind': 'string', 'exit-on-stdin-close': 'bool',
	});
	if (!flags.dir) { throw new Error('--dir is required'); }
	if (!flags.forward) { throw new Error('--forward 127.0.0.1:PORT is required'); }
	const relays = flags.relay.includes('none') ? 'none' : flags.relay;
	const handle = await startServe({
		dir: flags.dir, keyFile: flags['key-file'], forward: flags.forward, relays,
		relayQuicPort: flags['relay-quic-port'] ? Number(flags['relay-quic-port']) : undefined,
		trust: flags.trust, gateway: flags.gateway, name: flags.name, bindAddr: flags.bind, emit: emitStdout,
	});
	const quit = async () => { await handle.stop(); process.exit(0); };
	readCommands(
		obj => { if (obj.cmd === 'stop') { quit(); } else { handle.command(obj); } },
		() => { if (flags['exit-on-stdin-close']) { quit(); } },
		message => emitStdout({ event: 'error', message }),
	);
	process.on('SIGTERM', quit);
	process.on('SIGINT', quit);
}
