/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Loopback benchmark of the real CLI: `volt-link serve` and `volt-link connect` as two child
// processes on this machine, no relay. This process is the TCP client and the TCP services.
//
//     node test/loopback-bench.mjs [MiB=512] [echoes=2000]
//
// Prints one JSON line: TCP throughput up and down through the link, echo round-trip times,
// the same numbers for plain loopback TCP (the ceiling), and the raw QUIC numbers of `bench`.

import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { endpointIdOf, formatTicket } from '../src/endpoint.mjs';
import { freeUdpPort, spawnLink, tcpServer, tmpDir } from './support.mjs';

const MIB = Number(process.argv[2] ?? 512);
const ECHOES = Number(process.argv[3] ?? 2000);
const CHUNK = Buffer.alloc(1 << 20, 7);
const mbit = (bytes, ms) => Math.round((bytes * 8) / 1e6 / (ms / 1000));

/** Uploads `mib` MiB to `port`; the service answers with the byte count when it has read everything. */
function upload(port, mib) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: '127.0.0.1', port, allowHalfOpen: true });
		socket.setNoDelay(true);
		let left = mib;
		let start;
		let answer = '';
		const pump = () => {
			while (left > 0) {
				left--;
				if (!socket.write(CHUNK)) { socket.once('drain', pump); return; }
			}
			socket.end();
		};
		socket.on('connect', () => { start = performance.now(); pump(); });
		socket.on('data', c => { answer += c; });
		socket.on('end', () => {
			const ms = performance.now() - start;
			if (Number(answer) !== mib * (1 << 20)) { reject(new Error(`sink counted ${answer}`)); return; }
			resolve(mbit(mib * (1 << 20), ms));
		});
		socket.on('error', reject);
	});
}

/** Downloads from a service that writes `mib` MiB and ends. */
function download(port, mib) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: '127.0.0.1', port });
		let got = 0;
		let start;
		socket.on('connect', () => { start = performance.now(); });
		socket.on('data', c => { got += c.length; });
		socket.on('end', () => {
			if (got !== mib * (1 << 20)) { reject(new Error(`got ${got} bytes`)); return; }
			resolve(mbit(got, performance.now() - start));
		});
		socket.on('error', reject);
	});
}

/** `count` 64-byte echo round trips on one connection. */
async function echoRtt(port, count) {
	const socket = net.connect({ host: '127.0.0.1', port });
	socket.setNoDelay(true);
	await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('error', reject); });
	const payload = Buffer.alloc(64, 1);
	const once = () => new Promise(resolve => {
		let got = 0;
		const onData = c => { got += c.length; if (got >= 64) { socket.off('data', onData); resolve(); } };
		socket.on('data', onData);
		socket.write(payload);
	});
	for (let i = 0; i < 50; i++) { await once(); } // warm up
	const lat = [];
	for (let i = 0; i < count; i++) {
		const s = performance.now();
		await once();
		lat.push(performance.now() - s);
	}
	socket.destroy();
	lat.sort((a, b) => a - b);
	const pct = p => Math.round(lat[Math.floor(lat.length * p)] * 1000) / 1000;
	return { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99) };
}

/** Time from TCP connect to the first echoed byte: the cost of opening a forwarded stream. */
async function connectToFirstByte(port, count = 100) {
	const lat = [];
	for (let i = 0; i < count; i++) {
		const s = performance.now();
		await new Promise((resolve, reject) => {
			const socket = net.connect({ host: '127.0.0.1', port });
			socket.setNoDelay(true);
			socket.on('connect', () => socket.write('x'));
			socket.on('data', () => { socket.destroy(); resolve(); });
			socket.on('error', reject);
		});
		lat.push(performance.now() - s);
	}
	lat.sort((a, b) => a - b);
	return { p50: Math.round(lat[count >> 1] * 1000) / 1000, p95: Math.round(lat[Math.floor(count * 0.95)] * 1000) / 1000 };
}

const sink = await tcpServer(socket => {
	let n = 0;
	socket.on('data', c => { n += c.length; });
	socket.on('end', () => socket.end(String(n)));
});
const echo = await tcpServer(socket => { socket.setNoDelay(true); socket.pipe(socket); });
const source = await tcpServer(socket => {
	let left = MIB;
	const pump = () => {
		while (left > 0) {
			left--;
			if (!socket.write(CHUNK)) { socket.once('drain', pump); return; }
		}
		socket.end();
	};
	pump();
});

const serveDir = tmpDir('vl-bench-serve');
const clientDir = tmpDir('vl-bench-client');
const benchDir = tmpDir('vl-bench-raw');
const udpPort = await freeUdpPort();
const serve = spawnLink([
	'serve', '--dir', serveDir, '--forward', `127.0.0.1:${sink.port}`, '--relay', 'none', '--bind', `0.0.0.0:${udpPort}`,
	'--trust', `${endpointIdOf({ dir: clientDir })}:volt,ports`, '--trust', endpointIdOf({ dir: benchDir }),
]);
const ready = await serve.rec.wait(e => e.event === 'ready');
const ticket = formatTicket({ id: ready.id, addrs: [`127.0.0.1:${udpPort}`] });
const connect = spawnLink([
	'connect', ticket, '--dir', clientDir, '--relay', 'none',
	'--target', 'volt', '--target', `port:${echo.port}`, '--target', `port:${source.port}`,
]);
const listening = async target => (await connect.rec.wait(e => e.event === 'listening' && e.target === target)).port;
const sinkPort = await listening('volt');
const echoPort = await listening(`port:${echo.port}`);
const sourcePort = await listening(`port:${source.port}`);
const path = await connect.rec.wait(e => e.event === 'path');

const result = { mib: MIB, path: path.path, link: {}, plainTcp: {} };
await upload(sinkPort, 32); // warm up
result.link.upMbit = await upload(sinkPort, MIB);
result.link.downMbit = await download(sourcePort, MIB);
result.link.echoRttMs = await echoRtt(echoPort, ECHOES);
result.link.newConnectionMs = await connectToFirstByte(echoPort);
result.plainTcp.upMbit = await upload(sink.port, MIB);
result.plainTcp.downMbit = await download(source.port, MIB);
result.plainTcp.echoRttMs = await echoRtt(echo.port, ECHOES);
result.plainTcp.newConnectionMs = await connectToFirstByte(echo.port);

connect.send({ cmd: 'stats' });
const stats = await connect.rec.wait(e => e.event === 'stats');
result.link.lostPackets = stats.lost;

// The raw QUIC stream numbers, without the two TCP hops.
const bench = spawnLink(['bench', ticket, '--dir', benchDir, '--relay', 'none', '--mb', String(MIB), '--seconds', '20']);
result.bench = await bench.rec.wait(e => e.connectMs !== undefined || e.event === 'error', 120000);

process.stdout.write(JSON.stringify(result) + '\n');
connect.send({ cmd: 'stop' });
serve.send({ cmd: 'stop' });
await Promise.all([connect.exited, serve.exited]);
await Promise.all([sink.close(), echo.close(), source.close()]);
process.exit(0);
