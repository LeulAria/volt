/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `volt-link bench`: connect time, path, echo latency and raw stream throughput to a served computer.

import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { ALPN_LINK, READ_CHUNK, alpnBytes, openEndpoint, pathOf, readJsonLine, ticketAddr, writeJsonLine } from './endpoint.mjs';
import { closeConn, pairOver, ticketFromArg } from './connect.mjs';
import { cleanLabel } from './trust.mjs';
import { emitStdout, parseArgs, sleep, withTimeout } from './util.mjs';

const round = (n, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const mbit = (bytes, seconds) => seconds > 0 ? round((bytes * 8) / 1e6 / seconds, 1) : 0;

async function open(conn, header) {
	const bi = await conn.openBi();
	const pair = { send: bi.send, recv: bi.recv };
	await writeJsonLine(pair.send, header);
	const reply = await readJsonLine(pair.recv, 1024, 15000);
	if (!reply.ok) { throw new Error(String(reply.error ?? 'refused')); }
	return pair;
}

/** Runs the benchmark. `ticket` is parsed; `mb` and `seconds` bound each throughput run. */
export async function bench({ ticket, dir, keyFile, relays, relayQuicPort, mb = 64, seconds = 10, echoes = 200, settleMs = 3000, label }) {
	const endpoint = await openEndpoint({ dir, keyFile, relays, relayQuicPort, alpns: [] });
	try {
		const t0 = performance.now();
		const conn = await withTimeout(endpoint.connect(ticketAddr(ticket), alpnBytes(ALPN_LINK)), 30000, 'connect timed out');
		const connectMs = round(performance.now() - t0);
		const firstPath = pathOf(conn).path;
		let directAfterMs = firstPath === 'direct' ? connectMs : null;
		const watch = conn.watchPaths(() => {
			try {
				if (directAfterMs === null && pathOf(conn).path === 'direct') { directAfterMs = round(performance.now() - t0); }
			} catch { /* closed */ }
		});
		if (ticket.secret) { await pairOver(conn, ticket.secret, cleanLabel(label, os.hostname())); }

		// Latency: 64-byte echo round trips on one stream.
		const echo = await open(conn, { t: 'echo' });
		const payload = new Uint8Array(64);
		const lat = [];
		for (let i = 0; i < echoes; i++) {
			const s = performance.now();
			await echo.send.writeAll(payload);
			await echo.recv.readExact(64);
			lat.push(performance.now() - s);
		}
		await echo.send.finish();
		lat.sort((a, b) => a - b);
		const pct = p => round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))], 3);

		// Give hole punching a moment before the throughput runs.
		const waitUntil = performance.now() + settleMs;
		while (directAfterMs === null && performance.now() < waitUntil) { await sleep(50); }
		const settledPath = pathOf(conn).path;

		const total = Math.max(1, Math.floor(mb)) * (1 << 20);
		const limitMs = seconds * 1000;

		// Up: this side writes, the server counts.
		const sink = await open(conn, { t: 'sink' });
		const chunk = new Uint8Array(READ_CHUNK);
		let sent = 0;
		const upStart = performance.now();
		while (sent < total && performance.now() - upStart < limitMs) {
			await sink.send.writeAll(chunk);
			sent += chunk.length;
		}
		await sink.send.finish();
		const ack = await sink.recv.readExact(8);
		const upSeconds = (performance.now() - upStart) / 1000;
		const counted = Number(Buffer.from(ack).readBigUInt64BE());

		// Down: the server writes, this side counts.
		const source = await open(conn, { t: 'source', bytes: total });
		let got = 0;
		const downStart = performance.now();
		let cut = false;
		for (; ;) {
			const buf = await source.recv.read(READ_CHUNK);
			if (!buf || buf.length === 0) { break; }
			got += buf.length;
			if (performance.now() - downStart >= limitMs) { cut = true; break; }
		}
		const downSeconds = (performance.now() - downStart) / 1000;
		if (cut) { await source.recv.stop(0n).catch(() => { }); }

		const stats = conn.stats();
		const end = pathOf(conn);
		await Promise.resolve().then(() => watch.stop()).catch(() => { });
		closeConn(conn);
		return {
			connectMs, firstPath, settledPath, directAfterMs,
			rtt: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), echoes },
			pathRttMs: end.rttMs,
			upMbit: mbit(counted, upSeconds), downMbit: mbit(got, downSeconds),
			upBytes: counted, downBytes: got, upOk: counted === sent,
			lost: stats.lostPackets,
		};
	} finally {
		await endpoint.close().catch(() => { });
	}
}

export async function runBench(argv) {
	const { flags, positional } = parseArgs(argv, {
		'dir': 'string', 'key-file': 'string', 'relay': 'list', 'relay-quic-port': 'string', 'mb': 'string', 'seconds': 'string', 'label': 'string',
	});
	if (!flags.dir) { throw new Error('--dir is required'); }
	const ticket = await ticketFromArg(positional[0]);
	const result = await bench({
		ticket, dir: flags.dir, keyFile: flags['key-file'],
		relays: flags.relay.includes('none') ? 'none' : flags.relay,
		relayQuicPort: flags['relay-quic-port'] ? Number(flags['relay-quic-port']) : undefined,
		mb: Number(flags.mb ?? 64), seconds: Number(flags.seconds ?? 10), label: flags.label,
	});
	emitStdout(result);
}
