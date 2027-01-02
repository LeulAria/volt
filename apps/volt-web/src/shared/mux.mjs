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
//
// Who goes first is each sender's own decision, and nothing of it is on the wire, so the two ends
// may run different versions. A stream has a class: interactive (a WebSocket: the workbench's
// sockets, a terminal, the agent's), normal (an HTTP request and its answer) or bulk (a static
// file, a partial read, a long body). The sender serves interactive streams first, and while one
// was active lately it lets the other classes fill the channel's buffer only a little, so a
// keystroke waits behind 64 KiB at most, not behind the megabyte a download may queue. A stream
// that sends a lot in one go is served one class lower until it calms down: a stream is as urgent
// as it is light.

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
/**
 * The same two marks while interactive traffic is about: normal and bulk streams fill the channel
 * only this far, so an interactive frame has at most this much in front of it (a third of a
 * second at 2 Mbit/s, where the megabyte above takes four).
 */
export const CHANNEL_INTERACTIVE_WATER_BYTES = 64 * 1024;
export const CHANNEL_INTERACTIVE_LOW_BYTES = 32 * 1024;
/**
 * Interactive traffic is "about" for this long after a socket opened or a frame of one came or
 * went. Well over the 5 s keep-alive of the workbench's sockets: with a workbench open, the first
 * keystroke after a pause does not find a megabyte in front of it either.
 */
export const INTERACTIVE_HOLD_MS = 30_000;

/** The classes a stream is served in, first to last. */
export const PRIORITY_INTERACTIVE = 0;
export const PRIORITY_NORMAL = 1;
export const PRIORITY_BULK = 2;
/** An HTTP body known to be this long is bulk from its first byte. */
export const BULK_BODY_BYTES = 256 * 1024;
/**
 * What a stream may send in one go and keep its class, by class: past it, the stream is served
 * one class lower (a socket carrying a whole file, a long answer). The count runs off at
 * `BURST_FORGET_BYTES_PER_MS`, so a steady trickle (typing, an agent's words) never gets there.
 */
const BURST_BYTES = [64 * 1024, BULK_BODY_BYTES];
const BURST_FORGET_BYTES_PER_MS = 16;
/** The count stops this far past the limit: two seconds of quiet and the stream has its class back. */
const BURST_OVERSHOOT_BYTES = 32 * 1024;
/** With normal streams always ready, a bulk stream still gets one frame in this many. */
const BULK_TURN_EVERY = 8;
/** A plain read of a file that does not change with who asks: code, styles, fonts, images, archives. */
const STATIC_PATH = /\/static\/|\.(?:m?js|css|map|wasm|woff2?|ttf|otf|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|zip|gz|tgz|vsix)$/i;
/** A stream with this much queued tells its writer to wait for `ondrain`. */
const STREAM_QUEUE_HIGH_BYTES = 256 * 1024;
const STREAM_QUEUE_LOW_BYTES = 64 * 1024;
const MAX_JSON_BYTES = MAX_PAYLOAD_BYTES;
const DEFAULT_MAX_STREAMS = 256;

/**
 * @typedef {object} IMuxChannel  What the mux needs from a data channel.
 * @property {(frame: Uint8Array) => void} send
 * @property {() => number} bufferedAmount
 * @property {(bytes: number) => void} [setLowWater]  sets the buffered amount under which the channel
 *   calls `drained()`. Without it the mux cannot ask to be called sooner, and keeps the channel's
 *   buffer under `CHANNEL_HIGH_WATER_BYTES` at all times (the order of the classes still holds).
 */

/**
 * @typedef {object} IMuxOptions
 * @property {'client' | 'server'} role
 * @property {number} [maxStreams]
 * @property {(stream: MuxStream, header: Record<string, unknown>) => void} [onStream]  server: a stream was opened
 * @property {(error: Error) => void} [onFatal]  the other end broke the protocol: close the channel
 * @property {(header: Record<string, unknown>) => number} [priorityOf]  the class of a new stream (default: {@link streamPriority})
 * @property {() => number} [now]  milliseconds, for tests (default: `performance.now()`)
 */

/**
 * The class of a stream, from the header it is opened with. Both ends see the same header, and
 * each decides for what it sends itself.
 * @param {Record<string, unknown>} header @returns {number}
 */
export function streamPriority(header) {
	if (header.k === 'ws') {
		return PRIORITY_INTERACTIVE;
	}
	if (header.k !== 'http') {
		return PRIORITY_NORMAL;
	}
	const method = String(header.m ?? 'GET').toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') {
		return PRIORITY_NORMAL;
	}
	const headers = header.h && typeof header.h === 'object' ? /** @type {Record<string, unknown>} */ (header.h) : {};
	if (Object.keys(headers).some(name => name.toLowerCase() === 'range')) {
		return PRIORITY_BULK;
	}
	return typeof header.p === 'string' && STATIC_PATH.test(header.p.split(/[?#]/)[0]) ? PRIORITY_BULK : PRIORITY_NORMAL;
}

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

	/** @param {Mux} mux @param {number} id @param {number} [priority] */
	constructor(mux, id, priority = PRIORITY_NORMAL) {
		this.mux = mux;
		this.id = id;
		/** The class this stream is served in while it is light. */
		this.priority = priority;
		/** Bytes sent lately (see `BURST_BYTES`), as of `burstAt`. */
		this.burst = 0;
		this.burstAt = 0;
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
		if (this.priority === PRIORITY_INTERACTIVE) {
			this.mux.interactive();
		}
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
		if (!this.queue.length) {
			// Nothing of this stream is waiting: the END is as small as a control frame and goes like
			// one, so a request without a body is not held behind the bodies of other streams.
			this.mux.sendControl(frame(FRAME_END, 0, this.id, undefined));
			this.afterLocalEnd();
			return;
		}
		this.queue.push({ type: FRAME_END, bytes: undefined, at: 0, fin: true });
		this.mux.schedule(this);
	}

	/**
	 * Changes the class this stream is served in, once more is known than its header said (the
	 * length of the answer). Takes effect with the stream's next frame.
	 * @param {number} priority
	 */
	setPriority(priority) {
		this.priority = priority === PRIORITY_INTERACTIVE || priority === PRIORITY_BULK ? priority : PRIORITY_NORMAL;
		this.burst = 0;
	}

	/** Bytes sent lately: what was counted, less what time forgave. @param {number} now */
	recent(now) {
		return Math.max(0, this.burst - Math.max(0, now - this.burstAt) * BURST_FORGET_BYTES_PER_MS);
	}

	/** The class to serve this stream in now: its own, or one lower while it is in a burst. @param {number} now */
	level(now) {
		if (this.priority >= PRIORITY_BULK) {
			return PRIORITY_BULK;
		}
		return this.recent(now) >= BURST_BYTES[this.priority] ? this.priority + 1 : this.priority;
	}

	/** Counts a frame's payload that went out. @param {number} size @param {number} now */
	sent(size, now) {
		if (this.priority < PRIORITY_BULK) {
			this.burst = Math.min(this.recent(now) + size, BURST_BYTES[this.priority] + BURST_OVERSHOOT_BYTES);
			this.burstAt = now;
		}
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
		/** Streams with a frame to send, by the class they are served in: each a round-robin queue. @type {MuxStream[][]} */
		this.ready = [[], [], []];
		/** Frames of normal streams sent in a row while a bulk stream waited. */
		this.normalRun = 0;
		/** When a frame of an interactive stream last came or went. */
		this.interactiveAt = -Infinity;
		/** What the channel was last told to call back under. @type {number | undefined} */
		this.lowWater = undefined;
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
		const stream = new MuxStream(this, this.nextId, this.priorityOf(header));
		this.nextId += 2;
		this.streams.set(stream.id, stream);
		this.stats.streamsOpened++;
		if (stream.priority === PRIORITY_INTERACTIVE) {
			this.interactive();
		}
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
		for (const queue of this.ready) {
			queue.length = 0;
		}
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
				if (stream.priority === PRIORITY_INTERACTIVE) {
					// What comes in on a socket is soon answered on it: make room before the answer is there.
					this.interactive();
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
		const stream = new MuxStream(this, id, this.priorityOf(header));
		this.streams.set(id, stream);
		this.stats.streamsOpened++;
		if (stream.priority === PRIORITY_INTERACTIVE) {
			this.interactive();
		}
		this.options.onStream?.(stream, header);
	}

	/** @param {Record<string, unknown>} header @returns {number} */
	priorityOf(header) {
		const priority = Math.trunc(Number((this.options.priorityOf ?? streamPriority)(header)));
		return priority >= PRIORITY_INTERACTIVE && priority <= PRIORITY_BULK ? priority : PRIORITY_NORMAL;
	}

	/** @returns {number} milliseconds */
	now() {
		return this.options.now ? this.options.now() : performance.now();
	}

	/**
	 * A frame of an interactive stream came or is about to go: from the next flush on, the other
	 * classes make room (the flush is where the channel is told, and where it may fail).
	 */
	interactive() {
		this.interactiveAt = this.now();
	}

	/**
	 * How far normal and bulk streams may fill the channel now. Tells the channel to call back
	 * under the matching low mark: a buffer filled to 64 KiB never falls through a mark at 256 KiB.
	 * @param {number} now
	 */
	tune(now) {
		const setLowWater = this.channel.setLowWater;
		const calm = !setLowWater || now - this.interactiveAt >= INTERACTIVE_HOLD_MS;
		const low = calm ? CHANNEL_LOW_WATER_BYTES : CHANNEL_INTERACTIVE_LOW_BYTES;
		if (setLowWater && low !== this.lowWater) {
			this.lowWater = low;
			setLowWater.call(this.channel, low);
		}
		return calm ? CHANNEL_HIGH_WATER_BYTES : CHANNEL_INTERACTIVE_WATER_BYTES;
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
			this.enqueue(stream, this.now());
		}
		this.flush();
	}

	/** Puts a stream at the end of the queue of the class it is served in now. @param {MuxStream} stream @param {number} now */
	enqueue(stream, now) {
		stream.scheduled = true;
		this.ready[stream.level(now)].push(stream);
	}

	/** @param {MuxStream} stream */
	forget(stream) {
		this.streams.delete(stream.id);
		if (stream.scheduled) {
			stream.scheduled = false;
			for (const queue of this.ready) {
				const at = queue.indexOf(stream);
				if (at >= 0) {
					queue.splice(at, 1);
					break;
				}
			}
		}
	}

	/**
	 * The stream to send a frame of next: the first interactive one; else, under `mark`, a normal
	 * one before a bulk one. Undefined when the channel holds enough.
	 * @param {number} mark @returns {MuxStream | undefined}
	 */
	pick(mark) {
		const [interactive, normal, bulk] = this.ready;
		if (!interactive.length && !normal.length && !bulk.length) {
			return undefined;
		}
		const buffered = this.channel.bufferedAmount();
		if (buffered >= CHANNEL_HIGH_WATER_BYTES) {
			return undefined;
		}
		if (interactive.length) {
			return interactive.shift();
		}
		if (buffered >= mark) {
			return undefined;
		}
		// A normal stream that never stops (a socket pouring out a log) does not shut bulk out.
		if (normal.length && !(bulk.length && this.normalRun >= BULK_TURN_EVERY - 1)) {
			this.normalRun = bulk.length ? this.normalRun + 1 : 0;
			return normal.shift();
		}
		this.normalRun = 0;
		return bulk.shift();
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
			const now = this.now();
			const mark = this.tune(now);
			for (let stream = this.pick(mark); stream; stream = this.pick(mark)) {
				stream.scheduled = false;
				if (stream.closed) {
					continue;
				}
				const next = stream.nextFrame();
				if (next) {
					stream.sent(next.length - FRAME_HEADER_BYTES, now);
					this.put(next);
				}
				if (!stream.closed && stream.sendable()) {
					this.enqueue(stream, now);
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
