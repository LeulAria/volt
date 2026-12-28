/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export function tmpDir(name = 'vl') {
	return fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
}

export function newSecret() {
	return crypto.randomBytes(24).toString('base64url');
}

/** Collects events; `wait(pred)` resolves the first (past or future) event matching `pred`. */
export function recorder() {
	const events = [];
	const waiters = [];
	const emit = event => {
		events.push(event);
		for (const w of [...waiters]) {
			if (w.pred(event)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(event); }
		}
	};
	const wait = (pred, ms = 15000, from = 0) => {
		const past = events.slice(from).find(pred);
		if (past) { return Promise.resolve(past); }
		return new Promise((resolve, reject) => {
			const w = { pred, resolve: e => { clearTimeout(timer); resolve(e); } };
			const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`no matching event; saw ${JSON.stringify(events.map(e => e.event))}`)); }, ms);
			waiters.push(w);
		});
	};
	return { events, emit, wait };
}

/** A TCP server on 127.0.0.1 that answers each connection with `handler(socket)`. */
export function tcpServer(handler) {
	return new Promise(resolve => {
		const sockets = new Set();
		const server = net.createServer({ allowHalfOpen: true }, socket => {
			sockets.add(socket);
			socket.on('close', () => sockets.delete(socket));
			socket.on('error', () => { });
			handler(socket);
		});
		server.listen(0, '127.0.0.1', () => resolve({
			port: server.address().port,
			close: () => { for (const s of sockets) { s.destroy(); } return new Promise(r => server.close(r)); },
		}));
	});
}

/** Echoes every byte back and ends when the client ends. */
export const echoHandler = socket => socket.pipe(socket);

/** A free UDP port on this machine. */
export function freeUdpPort() {
	return new Promise((resolve, reject) => {
		const sock = dgram.createSocket('udp4');
		sock.once('error', reject);
		sock.bind(0, '127.0.0.1', () => { const { port } = sock.address(); sock.close(() => resolve(port)); });
	});
}

/** Sends `data`, half-closes, and resolves everything received until the peer ends. Rejects when the socket fails. */
export function roundTrip(port, data, { timeoutMs = 30000 } = {}) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: '127.0.0.1', port, allowHalfOpen: true });
		const chunks = [];
		const timer = setTimeout(() => { socket.destroy(); reject(new Error('round trip timed out')); }, timeoutMs);
		socket.on('data', c => chunks.push(c));
		socket.on('end', () => { clearTimeout(timer); socket.end(); resolve(Buffer.concat(chunks)); });
		socket.on('error', err => { clearTimeout(timer); reject(err); });
		socket.on('close', () => { clearTimeout(timer); reject(new Error('closed before the end')); });
		socket.on('connect', () => socket.end(data));
	});
}

export const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const BIN = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'bin', 'volt-link.mjs');

/** Runs `volt-link <args>` as a child. `rec` records its stdout events; `send(obj)` writes a stdin command. */
export function spawnLink(args) {
	const child = spawn(process.execPath, [BIN, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
	const rec = recorder();
	let out = '';
	let buf = '';
	child.stdout.setEncoding('utf8');
	child.stdout.on('data', chunk => {
		out += chunk;
		buf += chunk;
		for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
			const line = buf.slice(0, nl);
			buf = buf.slice(nl + 1);
			try { rec.emit(JSON.parse(line)); } catch { rec.emit({ event: 'not-json', line }); }
		}
	});
	child.stderr.setEncoding('utf8');
	child.stderr.on('data', chunk => { out += chunk; });
	const exited = new Promise(resolve => child.on('exit', code => resolve(code)));
	return {
		rec, exited,
		send: obj => child.stdin.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'),
		output: () => out,
		kill: () => child.kill('SIGKILL'),
	};
}

export const spawnServeProcess = args => spawnLink(['serve', ...args]);
