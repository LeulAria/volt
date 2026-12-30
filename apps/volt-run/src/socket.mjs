/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The agent server's socket, as Volt's windows use it (src/vs/platform/voltAgentServer/common/protocol.ts):
// one WebSocket on /ws that takes a hello with the profile's token, then calls. Tunnels and paired
// devices are only offered there, so `npx volt-run tunnel` and `devices` speak it. Text frames
// only, no extensions, loopback only: small enough to write here and keep volt-run dependency free.

import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

/** AGENT_SERVER_PROTOCOL_VERSION */
export const PROTOCOL_VERSION = 1;

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** One client frame: FIN, masked (clients must mask), `opcode` 1 text, 8 close, 10 pong. */
export function encodeFrame(payload, opcode = 1) {
	const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
	const mask = randomBytes(4);
	let header;
	if (data.length < 126) {
		header = Buffer.from([0x80 | opcode, 0x80 | data.length]);
	} else if (data.length < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 0x80 | 126;
		header.writeUInt16BE(data.length, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 0x80 | 127;
		header.writeBigUInt64BE(BigInt(data.length), 2);
	}
	const masked = Buffer.alloc(data.length);
	for (let i = 0; i < data.length; i++) {
		masked[i] = data[i] ^ mask[i % 4];
	}
	return Buffer.concat([header, mask, masked]);
}

/**
 * Takes the server's bytes as they arrive and gives whole messages (continuation frames joined).
 * @param {(message: { opcode: number, data: Buffer }) => void} onMessage
 */
export function frameReader(onMessage) {
	let pending = Buffer.alloc(0);
	let parts = [];
	let partsOpcode = 0;
	return chunk => {
		pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
		for (; ;) {
			if (pending.length < 2) {
				return;
			}
			const fin = (pending[0] & 0x80) !== 0;
			const opcode = pending[0] & 0x0f;
			const masked = (pending[1] & 0x80) !== 0;
			let length = pending[1] & 0x7f;
			let offset = 2;
			if (length === 126) {
				if (pending.length < 4) {
					return;
				}
				length = pending.readUInt16BE(2);
				offset = 4;
			} else if (length === 127) {
				if (pending.length < 10) {
					return;
				}
				length = Number(pending.readBigUInt64BE(2));
				offset = 10;
			}
			const maskOffset = offset;
			offset += masked ? 4 : 0;
			if (pending.length < offset + length) {
				return;
			}
			let data = pending.subarray(offset, offset + length);
			if (masked) {
				const mask = pending.subarray(maskOffset, maskOffset + 4);
				data = Buffer.from(data.map((byte, i) => byte ^ mask[i % 4]));
			}
			pending = pending.subarray(offset + length);
			if (opcode >= 8) {
				onMessage({ opcode, data });
				continue;
			}
			parts.push(data);
			partsOpcode = opcode || partsOpcode;
			if (fin) {
				onMessage({ opcode: partsOpcode, data: parts.length === 1 ? parts[0] : Buffer.concat(parts) });
				parts = [];
				partsOpcode = 0;
			}
		}
	};
}

/**
 * Connects to a running server as this computer's owner.
 * @param {string} base `http://127.0.0.1:<port>`
 * @param {string} token the profile's server token
 * @returns {Promise<{ call: (method: string, ...params: unknown[]) => Promise<any>, close: () => void }>}
 */
export function connectServer(base, token, { timeout = 10_000 } = {}) {
	return new Promise((resolve, reject) => {
		const key = randomBytes(16).toString('base64');
		const req = http.request(`${base}/ws`, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key }, timeout });
		const fail = message => reject(new Error(message));
		req.once('error', err => fail(`Could not reach Volt's agent server (${err.code ?? err.message}).`));
		req.once('timeout', () => req.destroy(new Error('timeout')));
		req.once('response', res => {
			res.resume();
			fail(`Volt's agent server refused the connection (${res.statusCode}).`);
		});
		req.once('upgrade', (res, socket, head) => {
			if (res.headers['sec-websocket-accept'] !== createHash('sha1').update(key + GUID).digest('base64')) {
				socket.destroy();
				fail('Volt\'s agent server answered with a bad handshake.');
				return;
			}
			socket.setTimeout(0);
			let nextId = 1;
			let welcomed = false;
			let closed = false;
			/** @type {Map<number, { resolve: (value: unknown) => void, reject: (err: Error) => void }>} */
			const calls = new Map();
			const end = message => {
				if (closed) {
					return;
				}
				closed = true;
				for (const call of calls.values()) {
					call.reject(new Error(message));
				}
				calls.clear();
				if (!welcomed) {
					fail(message);
				}
			};
			const close = () => {
				if (!closed) {
					socket.write(encodeFrame(Buffer.alloc(0), 8));
					socket.end();
					end('closed');
				}
			};
			const api = {
				call: (method, ...params) => new Promise((ok, ko) => {
					if (closed) {
						ko(new Error('Volt\'s agent server closed the connection.'));
						return;
					}
					const id = nextId++;
					calls.set(id, { resolve: ok, reject: ko });
					socket.write(encodeFrame(JSON.stringify({ t: 'call', id, method, params })));
				}),
				close,
			};
			const read = frameReader(({ opcode, data }) => {
				if (opcode === 9) {
					socket.write(encodeFrame(data, 10));
					return;
				}
				if (opcode === 8) {
					const code = data.length >= 2 ? data.readUInt16BE(0) : 0;
					socket.end();
					end(code === 4401 ? 'Volt\'s agent server did not accept this profile\'s token.'
						: code === 4426 ? 'This Volt speaks another version of the agent server protocol. Update volt-run (npx volt-run@latest) or Volt.'
							: `Volt's agent server closed the connection${data.length > 2 ? ` (${data.subarray(2).toString('utf8')})` : ''}.`);
					return;
				}
				if (opcode !== 1) {
					return;
				}
				let frame;
				try {
					frame = JSON.parse(data.toString('utf8'));
				} catch {
					return;
				}
				if (frame?.t === 'welcome') {
					welcomed = true;
					resolve(api);
				} else if (frame?.t === 'ret') {
					const call = calls.get(frame.id);
					calls.delete(frame.id);
					if (frame.ok) {
						call?.resolve(frame.result);
					} else {
						call?.reject(Object.assign(new Error(frame.error?.message ?? 'The call failed.'), { code: frame.error?.code }));
					}
				} else if (frame?.t === 'call') {
					// The server asks windows to do things for it; this client offers nothing.
					socket.write(encodeFrame(JSON.stringify({ t: 'ret', id: frame.id, ok: false, error: { code: 'NotSupported', message: 'volt-run does not handle calls.' } })));
				}
			});
			socket.on('data', read);
			socket.once('error', () => end('The connection to Volt\'s agent server broke.'));
			socket.once('close', () => end('Volt\'s agent server closed the connection.'));
			if (head?.length) {
				read(head);
			}
			// No topics: this client makes calls and hears no events. It is not a window, so the
			// server's idle timer treats it like a browser that came and went.
			socket.write(encodeFrame(JSON.stringify({ t: 'hello', protocol: PROTOCOL_VERSION, token, client: { kind: 'test', id: `volt-run-${process.pid}`, topics: [] } })));
		});
		req.end();
	});
}

/**
 * Runs `fn` with a connection and closes it after.
 * @template T
 * @param {string} base
 * @param {string} token
 * @param {(server: Awaited<ReturnType<typeof connectServer>>) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withServer(base, token, fn) {
	const server = await connectServer(base, token);
	try {
		return await fn(server);
	} finally {
		server.close();
	}
}
