/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Streams over one data channel. The client opens a stream per HTTP request or WebSocket; the
// desktop answers on the same stream. Frames are small (16 KiB), so a large download never holds
// a keystroke behind it, and each stream has its own window, so a slow reader stalls only itself.
//
//   frame = type u8, flags u8, stream u32 (big endian), payload
//
//   OPEN    client -> desktop   JSON: { k: 'http', m, p, h } or { k: 'ws', p, pr? }
//   HEAD    desktop -> client   JSON: { s, h } for HTTP, { ok: true, pr? } for a WebSocket
//   DATA    both                bytes: an HTTP body chunk, or a fragment of a binary message
//   TEXT    both                bytes: a fragment of a UTF-8 text message
//   END     both                the sender has no more data (the other direction stays open)
//   RESET   both                JSON: { code, reason }; the stream is over in both directions
//   WINDOW  both                u32: the receiver consumed this many bytes and takes that many more
//   PING / PONG                 stream 0, 8 bytes echoed back
//
// DATA and TEXT carry FIN in `flags` on the last fragment of a message.

import { fromUtf8, utf8 } from './bytes.mjs';

export const FRAME_OPEN = 1;
export const FRAME_HEAD = 2;
export const FRAME_DATA = 3;
export const FRAME_TEXT = 4;
export const FRAME_END = 5;
export const FRAME_RESET = 6;
export const FRAME_WINDOW = 7;
export const FRAME_PING = 8;
export const FRAME_PONG = 9;

export const FLAG_FIN = 1;
export const FRAME_HEADER_BYTES = 6;
export const MAX_FRAME_BYTES = 16 * 1024;
export const MAX_PAYLOAD_BYTES = MAX_FRAME_BYTES - FRAME_HEADER_BYTES;
/** Bytes a stream may send before the receiver has to grant more. */
export const STREAM_WINDOW_BYTES = 1 << 20;
/** The data channel's own buffer is kept under this, so control frames and other streams get in. */
export const CHANNEL_HIGH_WATER_BYTES = 1 << 20;
export const CHANNEL_LOW_WATER_BYTES = 256 * 1024;
/** A stream with this much queued tells its writer to wait for `ondrain`. */
const STREAM_QUEUE_HIGH_BYTES = 256 * 1024;
const STREAM_QUEUE_LOW_BYTES = 64 * 1024;
const MAX_JSON_BYTES = MAX_PAYLOAD_BYTES;
const DEFAULT_MAX_STREAMS = 256;

/**
 * @typedef {object} IMuxChannel  What the mux needs from a data channel.
 * @property {(frame: Uint8Array) => void} send
 * @property {() => number} bufferedAmount
 */

/**
 * @typedef {object} IMuxOptions
 * @property {'client' | 'server'} role
 * @property {number} [maxStreams]
 * @property {(stream: MuxStream, header: Record<string, unknown>) => void} [onStream]  server: a stream was opened
 * @property {(error: Error) => void} [onFatal]  the other end broke the protocol: close the channel
 */

function frame(type, flags, streamId, payload) {
	const out = new Uint8Array(FRAME_HEADER_BYTES + (payload ? payload.length : 0));
	out[0] = type;
	out[1] = flags;
	out[2] = (streamId >>> 24) & 0xff;
	out[3] = (streamId >>> 16) & 0xff;
	out[4] = (streamId >>> 8) & 0xff;
	out[5] = streamId & 0xff;
	if (payload) {
		out.set(payload, FRAME_HEADER_BYTES);
	}
	return out;
}

function jsonFrame(type, streamId, value) {
	const payload = utf8(JSON.stringify(value));
	if (payload.length > MAX_JSON_BYTES) {
		throw new Error('header too large');
	}
	return frame(type, 0, streamId, payload);
}

function parseJson(payload) {
	const value = JSON.parse(fromUtf8(payload));
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('not an object');
	}
	return value;
}

export class MuxStream {

	/** @type {((head: Record<string, unknown>) => void) | undefined} */
	onhead;
	/** @type {((payload: Uint8Array, info: { text: boolean, fin: boolean }) => void) | undefined} */
	ondata;
	/** The other end sent END. @type {(() => void) | undefined} */
	onend;
	/** The stream is over: reset by the other end, by this end, or the channel went away. @type {((info: { code: string, reason: string, remote: boolean }) => void) | undefined} */
	onreset;
	/** The send queue emptied enough to write again. @type {(() => void) | undefined} */
	ondrain;

	/** @param {Mux} mux @param {number} id */
	constructor(mux, id) {
		this.mux = mux;
		this.id = id;
		/** @type {{ type: number, bytes: Uint8Array | undefined, at: number, fin: boolean }[]} */
		this.queue = [];
		this.queuedBytes = 0;
		this.sendCredit = STREAM_WINDOW_BYTES;
		this.recvCredit = STREAM_WINDOW_BYTES;
		this.ungranted = 0;
		this.localEnded = false;
		this.remoteEnded = false;
		this.closed = false;
		this.scheduled = false;
		this.wantDrain = false;
	}

	/** Sends the response head (desktop). @param {Record<string, unknown>} head */
	head(head) {
		if (!this.closed) {
			this.mux.sendControl(jsonFrame(FRAME_HEAD, this.id, head));
		}
	}

	/**
	 * Queues bytes. Returns false when the writer should wait for `ondrain` before writing more
	 * (nothing is dropped either way).
	 * @param {Uint8Array} bytes @param {{ text?: boolean, fin?: boolean }} [options] `fin` defaults to true: one whole message
	 */
	write(bytes, options) {
		if (this.closed || this.localEnded) {
			return false;
		}
		this.queue.push({ type: options?.text ? FRAME_TEXT : FRAME_DATA, bytes, at: 0, fin: options?.fin !== false });
		this.queuedBytes += bytes.length;
		this.mux.schedule(this);
		if (this.queuedBytes >= STREAM_QUEUE_HIGH_BYTES) {
			this.wantDrain = true;
			return false;
		}
		return true;
	}

	/** No more data from this end. */
	end() {
		if (this.closed || this.localEnded) {
			return;
		}
		this.localEnded = true;
		this.queue.push({ type: FRAME_END, bytes: undefined, at: 0, fin: true });
		this.mux.schedule(this);
	}

	/** Ends the stream in both directions. @param {string} code @param {string} [reason] */
	reset(code, reason = '') {
		if (this.closed) {
			return;
		}
		this.mux.sendControl(jsonFrame(FRAME_RESET, this.id, { code, reason: reason.slice(0, 200) }));
		this.finish({ code, reason, remote: false });
	}

	/** The reader took `size` bytes: the sender may send as many more. @param {number} size */
	consumed(size) {
		if (this.closed || this.remoteEnded || size <= 0) {
			return;
		}
		this.ungranted += size;
		if (this.ungranted >= STREAM_WINDOW_BYTES / 4) {
			const grant = this.ungranted;
			this.ungranted = 0;
			this.recvCredit += grant;
			const payload = new Uint8Array(4);
			new DataView(payload.buffer).setUint32(0, grant);
			this.mux.sendControl(frame(FRAME_WINDOW, 0, this.id, payload));
		}
	}

	/** Whether a frame could go out now. */
	sendable() {
		const next = this.queue[0];
		return !!next && (next.type === FRAME_END || next.bytes.length === next.at || this.sendCredit > 0);
	}

	/** The next frame to put on the channel, or undefined when blocked on the window. */
	nextFrame() {
		const next = this.queue[0];
		if (!next) {
			return undefined;
		}
		if (next.type === FRAME_END) {
			this.queue.shift();
			this.afterLocalEnd();
			return frame(FRAME_END, 0, this.id, undefined);
		}
		const left = next.bytes.length - next.at;
		const size = Math.min(left, MAX_PAYLOAD_BYTES, this.sendCredit);
		if (size <= 0 && left > 0) {
			return undefined;
		}
		const last = next.at + size >= next.bytes.length;
		const out = frame(next.type, last && next.fin ? FLAG_FIN : 0, this.id, next.bytes.subarray(next.at, next.at + size));
		next.at += size;
		this.sendCredit -= size;
		this.queuedBytes -= size;
		if (last) {
			this.queue.shift();
		}
		if (this.wantDrain && this.queuedBytes <= STREAM_QUEUE_LOW_BYTES) {
			this.wantDrain = false;
			queueMicrotask(() => !this.closed && this.ondrain?.());
		}
		return out;
	}

	afterLocalEnd() {
		if (this.remoteEnded) {
			this.finish(undefined);
		}
	}

	/** @param {{ code: string, reason: string, remote: boolean } | undefined} reset */
	finish(reset) {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.queue.length = 0;
		this.queuedBytes = 0;
		this.mux.forget(this);
		if (reset) {
			this.onreset?.(reset);
		}
	}
}

export class Mux {

	/** @param {IMuxChannel} channel @param {IMuxOptions} options */
	constructor(channel, options) {
		this.channel = channel;
		this.options = options;
		/** @type {Map<number, MuxStream>} */
		this.streams = new Map();
		/** @type {Uint8Array[]} */
		this.control = [];
		/** @type {MuxStream[]} */
		this.ready = [];
		this.nextId = 1;
		this.lastRemoteId = 0;
		this.closed = false;
		/** @type {Map<number, { at: number, resolve: (ms: number) => void, reject: (err: Error) => void }>} */
		this.pings = new Map();
		this.pingSeq = 0;
		this.stats = { framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0, streamsOpened: 0 };
	}

	/** Opens a stream (client). @param {Record<string, unknown>} header */
	open(header) {
		if (this.closed) {
			throw new Error('the connection is closed');
		}
		if (this.options.role !== 'client') {
			throw new Error('only the client opens streams');
		}
		const stream = new MuxStream(this, this.nextId);
		this.nextId += 2;
		this.streams.set(stream.id, stream);
		this.stats.streamsOpened++;
		this.sendControl(jsonFrame(FRAME_OPEN, stream.id, header));
		return stream;
	}

	/** Round trip of one small frame, in milliseconds. @param {number} [timeoutMs] @returns {Promise<number>} */
	ping(timeoutMs = 10_000) {
		if (this.closed) {
			return Promise.reject(new Error('the connection is closed'));
		}
		const id = ++this.pingSeq;
		const payload = new Uint8Array(8);
		new DataView(payload.buffer).setUint32(4, id);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pings.delete(id);
				reject(new Error('no answer to a ping'));
			}, timeoutMs);
			this.pings.set(id, {
				at: performance.now(),
				resolve: ms => { clearTimeout(timer); resolve(ms); },
				reject: err => { clearTimeout(timer); reject(err); },
			});
			this.sendControl(frame(FRAME_PING, 0, 0, payload));
		});
	}

	/** A binary message arrived on the channel. @param {Uint8Array} data */
	receive(data) {
		if (this.closed) {
			return;
		}
		this.stats.framesIn++;
		this.stats.bytesIn += data.length;
		try {
			this.dispatch(data);
		} catch (err) {
			this.fatal(err instanceof Error ? err : new Error(String(err)));
		}
	}

	/** The channel can take more (its buffer fell under the low-water mark). */
	drained() {
		this.flush();
	}

	/** The channel is gone: every stream ends. @param {string} [reason] */
	close(reason = 'the connection closed') {
		if (this.closed) {
			return;
		}
		this.closed = true;
		for (const stream of [...this.streams.values()]) {
			stream.finish({ code: 'disconnected', reason, remote: true });
		}
		for (const ping of this.pings.values()) {
			ping.reject(new Error(reason));
		}
		this.pings.clear();
		this.control.length = 0;
		this.ready.length = 0;
	}

	//#region Internals

	/** @param {Uint8Array} data */
	dispatch(data) {
		if (data.length < FRAME_HEADER_BYTES || data.length > MAX_FRAME_BYTES) {
			throw new Error('bad frame size');
		}
		const type = data[0];
		const flags = data[1];
		const id = ((data[2] << 24) | (data[3] << 16) | (data[4] << 8) | data[5]) >>> 0;
		const payload = data.subarray(FRAME_HEADER_BYTES);
		if (type === FRAME_PING) {
			this.sendControl(frame(FRAME_PONG, 0, 0, payload.slice(0, 8)));
			return;
		}
		if (type === FRAME_PONG) {
			if (payload.length === 8) {
				const seq = new DataView(payload.buffer, payload.byteOffset, 8).getUint32(4);
				const ping = this.pings.get(seq);
				if (ping) {
					this.pings.delete(seq);
					ping.resolve(performance.now() - ping.at);
				}
			}
			return;
		}
		if (type === FRAME_OPEN) {
			this.accept(id, payload);
			return;
		}
		const stream = this.streams.get(id);
		if (!stream) {
			// Frames for a stream this end already reset are expected; anything else is ignored too.
			return;
		}
		switch (type) {
			case FRAME_HEAD:
				if (this.options.role !== 'client') {
					throw new Error('unexpected HEAD');
				}
				stream.onhead?.(parseJson(payload));
				return;
			case FRAME_DATA:
			case FRAME_TEXT:
				if (stream.remoteEnded) {
					throw new Error('data after END');
				}
				stream.recvCredit -= payload.length;
				if (stream.recvCredit < 0) {
					stream.reset('flow_control', 'sent more than the window allows');
					return;
				}
				stream.ondata?.(payload, { text: type === FRAME_TEXT, fin: (flags & FLAG_FIN) !== 0 });
				return;
			case FRAME_END:
				if (stream.remoteEnded) {
					return;
				}
				stream.remoteEnded = true;
				stream.onend?.();
				if (stream.localEnded && !stream.queue.length) {
					stream.finish(undefined);
				}
				return;
			case FRAME_RESET: {
				let info = { code: 'reset', reason: '' };
				try {
					const parsed = parseJson(payload);
					info = { code: String(parsed.code ?? 'reset').slice(0, 40), reason: String(parsed.reason ?? '').slice(0, 200) };
				} catch {
					// a bare reset
				}
				stream.finish({ ...info, remote: true });
				return;
			}
			case FRAME_WINDOW:
				if (payload.length !== 4) {
					throw new Error('bad WINDOW');
				}
				stream.sendCredit += new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);
				if (stream.sendCredit > STREAM_WINDOW_BYTES * 4) {
					throw new Error('window overflow');
				}
				this.schedule(stream);
				return;
			default:
				throw new Error(`unknown frame type ${type}`);
		}
	}

	/** @param {number} id @param {Uint8Array} payload */
	accept(id, payload) {
		if (this.options.role !== 'server') {
			throw new Error('unexpected OPEN');
		}
		if (id % 2 !== 1 || id <= this.lastRemoteId) {
			throw new Error('bad stream id');
		}
		this.lastRemoteId = id;
		const stream = new MuxStream(this, id);
		if (this.streams.size >= (this.options.maxStreams ?? DEFAULT_MAX_STREAMS)) {
			this.sendControl(jsonFrame(FRAME_RESET, id, { code: 'too_many_streams', reason: 'too many open streams' }));
			return;
		}
		let header;
		try {
			header = parseJson(payload);
		} catch {
			this.sendControl(jsonFrame(FRAME_RESET, id, { code: 'bad_request', reason: 'the stream header is not JSON' }));
			return;
		}
		this.streams.set(id, stream);
		this.stats.streamsOpened++;
		this.options.onStream?.(stream, header);
	}

	/** @param {Uint8Array} bytes */
	sendControl(bytes) {
		if (this.closed) {
			return;
		}
		this.control.push(bytes);
		this.flush();
	}

	/** @param {MuxStream} stream */
	schedule(stream) {
		if (!stream.scheduled && !stream.closed && stream.sendable()) {
			stream.scheduled = true;
			this.ready.push(stream);
		}
		this.flush();
	}

	/** @param {MuxStream} stream */
	forget(stream) {
		this.streams.delete(stream.id);
	}

	flush() {
		if (this.closed || this.flushing) {
			return;
		}
		this.flushing = true;
		try {
			// Control frames are tiny and must not wait behind a full buffer: a WINDOW held back
			// here would stall the very stream whose data fills it.
			while (this.control.length) {
				this.put(this.control.shift());
			}
			while (this.ready.length && this.channel.bufferedAmount() < CHANNEL_HIGH_WATER_BYTES) {
				const stream = this.ready.shift();
				stream.scheduled = false;
				if (stream.closed) {
					continue;
				}
				const next = stream.nextFrame();
				if (next) {
					this.put(next);
				}
				if (!stream.closed && stream.sendable()) {
					stream.scheduled = true;
					this.ready.push(stream);
				}
				while (this.control.length) {
					this.put(this.control.shift());
				}
			}
		} catch (err) {
			this.fatal(err instanceof Error ? err : new Error(String(err)));
		} finally {
			this.flushing = false;
		}
	}

	/** @param {Uint8Array} bytes */
	put(bytes) {
		this.stats.framesOut++;
		this.stats.bytesOut += bytes.length;
		this.channel.send(bytes);
	}

	/** @param {Error} error */
	fatal(error) {
		if (this.closed) {
			return;
		}
		this.close(error.message);
		this.options.onFatal?.(error);
	}

	//#endregion
}

/**
 * Joins the fragments of one message. Returns the whole message at FIN, undefined before.
 * Throws when a message grows past `maxBytes`.
 */
export class MessageAssembler {

	/** @param {number} maxBytes */
	constructor(maxBytes) {
		this.maxBytes = maxBytes;
		/** @type {Uint8Array[]} */
		this.parts = [];
		this.size = 0;
	}

	/** @param {Uint8Array} payload @param {boolean} fin @returns {Uint8Array | undefined} */
	push(payload, fin) {
		this.size += payload.length;
		if (this.size > this.maxBytes) {
			this.parts.length = 0;
			this.size = 0;
			throw new Error('message too large');
		}
		if (fin && !this.parts.length) {
			this.size = 0;
			return payload;
		}
		// The payload is a view of the frame the channel delivered: keep a copy.
		this.parts.push(payload.slice());
		if (!fin) {
			return undefined;
		}
		const out = new Uint8Array(this.size);
		let at = 0;
		for (const part of this.parts) {
			out.set(part, at);
			at += part.length;
		}
		this.parts.length = 0;
		this.size = 0;
		return out;
	}
}
