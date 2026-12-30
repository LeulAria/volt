/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `volt-link connect`: local TCP listeners on 127.0.0.1 whose connections travel as QUIC streams
// to a served computer. The listeners stay open while the connection is re-made.

import { randomBytes } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import {
	ALPN_LINK, abortSocket, alpnBytes, openEndpoint, parseTicket, pathOf, pipeLanesToSocket, laneCount, DEFAULT_LANES, readJsonLine,
	ticketAddr, watchPath, writeJsonLine,
} from './endpoint.mjs';
import { cleanLabel } from './trust.mjs';
import { checkTarget, emitStdout, errorText, parseArgs, parseLoopback, readCommands, readFirstStdinLine, sleep, withTimeout } from './util.mjs';

const encoder = new TextEncoder();
const noop = () => { };
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const CONNECT_TIMEOUT_MS = 30000;
/** How long a new local TCP connection waits for the link while it is being re-made. */
const WAIT_FOR_LINK_MS = 10000;

export function closeConn(conn, code = 0, reason = 'bye') {
	try { conn.close(BigInt(code), encoder.encode(reason)); } catch { /* already closed */ }
}

/** Sends the invite of a ticket on a `pair` stream. Resolves the server's name; throws when refused. */
export async function pairOver(conn, secret, label) {
	const bi = await conn.openBi();
	const send = bi.send;
	const recv = bi.recv;
	await writeJsonLine(send, { t: 'pair', secret, label });
	await send.finish().catch(noop);
	const reply = await readJsonLine(recv, 1024, 10000);
	if (!reply.ok) { throw new Error(String(reply.error ?? 'pairing refused')); }
	return String(reply.name ?? '');
}

/**
 * Starts the client. Options: `ticket` (text or parsed), `dir`, `keyFile`, `relays`,
 * `relayQuicPort`, `listen`, `targets`, `label`, `emit(event)`, `backoffMinMs` (tests).
 * Resolves a handle `{ id, command(obj), forward(target, listen), stop(), conn() }`.
 */
export async function startConnect(opts) {
	const emit = opts.emit ?? noop;
	const ticket = typeof opts.ticket === 'string' ? parseTicket(opts.ticket) : opts.ticket;
	const label = cleanLabel(opts.label ?? ticket.name, os.hostname());
	const targets = (opts.targets?.length ? opts.targets : ['volt']).map(checkTarget);
	const wantLanes = laneCount(opts.lanes ?? process.env.VOLT_LINK_LANES ?? DEFAULT_LANES);
	const backoffMin = opts.backoffMinMs ?? BACKOFF_MIN_MS;
	// A relay named by the ticket must be one this endpoint can use.
	let relays = opts.relays;
	if (relays !== 'none' && ticket.relay && Array.isArray(relays) && relays.length && !relays.includes(ticket.relay)) {
		relays = [...relays, ticket.relay];
	}

	const endpoint = await openEndpoint({ dir: opts.dir, keyFile: opts.keyFile, relays, relayQuicPort: opts.relayQuicPort, alpns: [] });
	const id = endpoint.id().toString();
	emit({ event: 'ready', id });

	let stopped = false;
	let conn;
	let secret = ticket.secret;
	let waiters = [];
	const servers = new Set();
	const sockets = new Set();
	let wake = noop;

	const linkReady = () => {
		if (conn) { return Promise.resolve(conn); }
		return withTimeout(new Promise(resolve => waiters.push(resolve)), WAIT_FOR_LINK_MS, 'link is down');
	};

	const onSocket = async (socket, target) => {
		sockets.add(socket);
		socket.setNoDelay(true);
		socket.on('error', noop);
		socket.once('close', () => sockets.delete(socket));
		try {
			const link = await linkReady();
			if (socket.destroyed) { return; }
			const bi = await link.openBi();
			const pair = { send: bi.send, recv: bi.recv };
			// Ask for lanes: several streams for this one connection (see pipeLanesToSocket). The
			// extra streams are opened in the same flight, so this adds no round trip.
			const flow = randomBytes(8).toString('hex');
			await writeJsonLine(pair.send, { t: 'tcp', target, lanes: wantLanes, flow });
			const extras = [];
			for (let i = 1; i < wantLanes; i++) {
				const lane = await link.openBi();
				const extra = { send: lane.send, recv: lane.recv };
				await writeJsonLine(extra.send, { t: 'lane', flow, n: i });
				extras.push(extra);
			}
			const reply = await readJsonLine(pair.recv, 1024, 15000);
			if (!reply.ok) {
				emit({ event: 'error', message: `${target}: ${errorText(reply.error ?? 'refused')}` });
				abortSocket(socket);
				return;
			}
			const granted = laneCount(reply.lanes);
			if (granted !== wantLanes) {
				// An older peer (or one that grants fewer): it never reads the extra streams.
				for (const extra of extras.splice(Math.max(0, granted - 1))) {
					Promise.resolve().then(() => extra.send.reset(0n)).catch(noop);
					Promise.resolve().then(() => extra.recv.stop(0n)).catch(noop);
				}
			}
			await pipeLanesToSocket([pair, ...extras], socket);
		} catch {
			abortSocket(socket);
		}
	};

	const forward = (target, listen) => new Promise((resolve, reject) => {
		const checked = checkTarget(target);
		const at = parseLoopback(listen ?? '127.0.0.1:0', { allowZero: true });
		const server = net.createServer({ allowHalfOpen: true, noDelay: true }, socket => onSocket(socket, checked));
		server.once('error', err => reject(new Error(`cannot listen on 127.0.0.1:${at.port} (${err.code ?? 'error'})`)));
		server.listen(at.port, at.host, () => {
			servers.add(server);
			const event = { event: 'listening', target: checked, host: at.host, port: server.address().port };
			emit(event);
			resolve(event);
		});
	});

	const dropSockets = () => { for (const socket of sockets) { abortSocket(socket); } };

	const connectLoop = async () => {
		let delay = backoffMin;
		let first = true;
		while (!stopped) {
			if (!first) {
				await new Promise(resolve => { wake = resolve; setTimeout(resolve, delay); });
				wake = noop;
				if (stopped) { break; }
				delay = Math.min(delay * 2, BACKOFF_MAX_MS);
				await endpoint.networkChange().catch(noop);
			}
			first = false;
			let link;
			try {
				link = await withTimeout(endpoint.connect(ticketAddr(ticket), alpnBytes(ALPN_LINK)), CONNECT_TIMEOUT_MS, 'connect timed out');
				if (stopped) { closeConn(link); break; }
				link.setMaxConcurrentBiStreams(1024n);
				if (secret) {
					const name = await pairOver(link, secret, label);
					secret = undefined; // single use: never sent again
					emit({ event: 'paired', peer: ticket.id, name });
				}
			} catch (err) {
				if (link) { closeConn(link); }
				if (stopped) { break; }
				if (secret && link) {
					// The invite was refused: retrying would only burn attempts.
					emit({ event: 'error', message: `pairing failed: ${errorText(err)}` });
					emit({ event: 'closed', reason: 'pairing failed' });
					handle.failed = true;
					await stop();
					break;
				}
				emit({ event: 'error', message: errorText(err) });
				continue;
			}
			conn = link;
			delay = backoffMin;
			for (const resolve of waiters) { resolve(link); }
			waiters = [];
			const stopWatch = watchPath(link, p => emit({ event: 'path', ...p }));
			let reason = '';
			try { reason = await link.closed(); } catch (err) { reason = errorText(err); }
			stopWatch();
			conn = undefined;
			dropSockets();
			if (!stopped) { emit({ event: 'closed', reason: errorText(reason) }); }
		}
	};

	const stop = async () => {
		if (stopped) { return; }
		stopped = true;
		wake();
		for (const server of servers) { server.close(); }
		dropSockets();
		if (conn) { closeConn(conn); }
		await endpoint.close().catch(noop);
	};

	const command = obj => {
		try {
			switch (obj?.cmd) {
				case 'forward':
					return forward(obj.target, obj.listen).catch(err => emit({ event: 'error', message: errorText(err) }));
				case 'stats': {
					if (!conn) { emit({ event: 'stats', path: 'none', rttMs: 0, tx: 0, rx: 0, lost: 0 }); return; }
					const stats = conn.stats();
					const p = pathOf(conn);
					emit({ event: 'stats', path: p.path, rttMs: p.rttMs, tx: stats.udpTxBytes, rx: stats.udpRxBytes, lost: stats.lostPackets });
					return;
				}
				case 'stop':
					return stop();
				default:
					emit({ event: 'error', message: 'unknown command' });
			}
		} catch (err) {
			emit({ event: 'error', message: errorText(err) });
		}
	};

	const handle = { id, endpoint, command, forward, stop, conn: () => conn, failed: false };
	try {
		for (let i = 0; i < targets.length; i++) {
			await forward(targets[i], i === 0 ? opts.listen : undefined);
		}
	} catch (err) {
		await stop();
		throw err;
	}
	handle.done = connectLoop();
	return handle;
}

/** The ticket named on argv, or read from the first stdin line when it is `-` (tickets with a secret). */
export async function ticketFromArg(arg) {
	if (!arg) { throw new Error('a ticket or endpoint id is required (use - to read it from stdin)'); }
	return parseTicket(arg === '-' ? await readFirstStdinLine() : arg);
}

export async function runConnect(argv) {
	const { flags, positional } = parseArgs(argv, {
		'dir': 'string', 'key-file': 'string', 'listen': 'string', 'target': 'list', 'relay': 'list',
		'relay-quic-port': 'string', 'label': 'string', 'lanes': 'string', 'exit-on-stdin-close': 'bool',
	});
	if (!flags.dir) { throw new Error('--dir is required'); }
	const ticket = await ticketFromArg(positional[0]);
	const handle = await startConnect({
		ticket, dir: flags.dir, keyFile: flags['key-file'], listen: flags.listen, targets: flags.target,
		relays: flags.relay.includes('none') ? 'none' : flags.relay,
		relayQuicPort: flags['relay-quic-port'] ? Number(flags['relay-quic-port']) : undefined,
		label: flags.label, lanes: flags.lanes ? Number(flags.lanes) : undefined, emit: emitStdout,
	});
	const quit = async code => { await handle.stop(); await sleep(20); process.exit(code); };
	readCommands(
		obj => { if (obj.cmd === 'stop') { quit(0); } else { handle.command(obj); } },
		() => { if (flags['exit-on-stdin-close']) { quit(0); } },
		message => emitStdout({ event: 'error', message }),
	);
	process.on('SIGTERM', () => quit(0));
	process.on('SIGINT', () => quit(0));
	handle.done.then(() => { if (handle.failed) { quit(1); } });
}
