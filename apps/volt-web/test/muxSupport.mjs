/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Two muxes joined by a link that carries a fixed number of bytes per second, on a clock the test
// moves itself: what a stream waits for is then a number, the same on every run. A link is what a
// data channel is to the mux: frames queue in it, `bufferedAmount` is what has not left yet, and it
// calls back when that falls under the low mark it was given.

import { CHANNEL_LOW_WATER_BYTES, Mux as CurrentMux } from '../src/shared/mux.mjs';

/** A clock and the events on it, run in order. */
export class Sim {

	constructor() {
		this.time = 0;
		this.seq = 0;
		/** @type {{ at: number, seq: number, run: () => void }[]} */
		this.events = [];
	}

	now = () => this.time;

	/** @param {number} ms from now @param {() => void} run */
	after(ms, run) {
		const event = { at: this.time + Math.max(0, ms), seq: this.seq++, run };
		let at = this.events.length;
		while (at > 0 && (this.events[at - 1].at > event.at)) {
			at--;
		}
		this.events.splice(at, 0, event);
	}

	/** Runs events until none is left, `done()` says so, or the clock passes `untilMs`. */
	async run({ untilMs = Infinity, done = () => false } = {}) {
		await settle();
		while (this.events.length && !done()) {
			if (this.events[0].at > untilMs) {
				this.time = untilMs;
				return;
			}
			const event = this.events.shift();
			this.time = event.at;
			event.run();
			await settle();
		}
		if (untilMs !== Infinity && !this.events.length && !done()) {
			// Nothing left to happen before then: the time passes all the same.
			this.time = Math.max(this.time, untilMs);
		}
	}
}

/** Lets what the mux put off to a microtask (`ondrain`) run. */
async function settle() {
	for (let i = 0; i < 4; i++) {
		await Promise.resolve();
	}
}

/** One direction of a connection: a queue that empties at `bytesPerSecond`. */
export class SimLink {

	/**
	 * @param {Sim} sim
	 * @param {{ bytesPerSecond: number, lowWater?: number, hiddenBytes?: number }} options
	 *   `hiddenBytes`: this much of the queue is not in `bufferedAmount` (a send buffer under the
	 *   one the channel reports, which the mux cannot see)
	 */
	constructor(sim, options) {
		this.sim = sim;
		this.bytesPerSecond = options.bytesPerSecond;
		this.low = options.lowWater ?? CHANNEL_LOW_WATER_BYTES;
		this.hidden = options.hiddenBytes ?? 0;
		/** @type {Uint8Array[]} */
		this.queue = [];
		this.queued = 0;
		this.busy = false;
		this.peak = 0;
		this.sent = 0;
		/** @type {((frame: Uint8Array) => void) | undefined} */
		this.ondeliver = undefined;
		/** @type {(() => void) | undefined} */
		this.onlow = undefined;
	}

	/** @param {Uint8Array} frame */
	send(frame) {
		this.queue.push(frame.slice());
		this.queued += frame.length;
		this.peak = Math.max(this.peak, this.bufferedAmount());
		this.pump();
	}

	bufferedAmount() {
		return Math.max(0, this.queued - this.hidden);
	}

	pump() {
		if (this.busy || !this.queue.length) {
			return;
		}
		this.busy = true;
		const frame = this.queue[0];
		this.sim.after(frame.length / this.bytesPerSecond * 1000, () => {
			this.queue.shift();
			const before = this.bufferedAmount();
			this.queued -= frame.length;
			this.sent += frame.length;
			this.busy = false;
			this.ondeliver?.(frame);
			if (before > this.low && this.bufferedAmount() <= this.low) {
				this.onlow?.();
			}
			this.pump();
		});
	}
}

/**
 * A page and a computer, each with its mux, joined by a link in each direction.
 * @param {Sim} sim
 * @param {{
 *   Mux?: typeof CurrentMux, bytesPerSecond: number, hiddenBytes?: number, adjustable?: boolean,
 *   onStream?: (stream: import('../src/shared/mux.mjs').MuxStream, header: Record<string, unknown>) => void,
 * }} options  `adjustable: false`: a channel that cannot be told another low mark
 */
export function pair(sim, options) {
	const Mux = options.Mux ?? CurrentMux;
	const down = new SimLink(sim, options);
	const up = new SimLink(sim, options);
	const channel = link => ({
		send: frame => link.send(frame),
		bufferedAmount: () => link.bufferedAmount(),
		...(options.adjustable === false ? {} : { setLowWater: bytes => { link.low = bytes; } }),
	});
	const server = new Mux(channel(down), { role: 'server', now: sim.now, onStream: (stream, header) => options.onStream?.(stream, header) });
	const client = new Mux(channel(up), { role: 'client', now: sim.now });
	down.ondeliver = frame => client.receive(frame);
	down.onlow = () => server.drained();
	up.ondeliver = frame => server.receive(frame);
	up.onlow = () => client.drained();
	return { client, server, down, up };
}

/** Writes `total` bytes to a stream the way the bridge passes a file on: waiting when told to. */
export function pour(stream, total, { chunk = 64 * 1024, end = true, fill = 7 } = {}) {
	const state = { written: 0, peakQueued: 0, done: false };
	const more = () => {
		while (state.written < total && !stream.closed) {
			const size = Math.min(chunk, total - state.written);
			state.written += size;
			const ok = stream.write(new Uint8Array(size).fill(fill));
			state.peakQueued = Math.max(state.peakQueued, stream.queuedBytes);
			if (!ok) {
				return;
			}
		}
		if (!state.done) {
			state.done = true;
			if (end) {
				stream.end();
			}
		}
	};
	stream.ondrain = more;
	more();
	return state;
}

/** Reads a stream to its end, granting the window as it goes. @param {import('../src/shared/mux.mjs').MuxStream} stream @param {Sim} sim */
export function drink(stream, sim) {
	const state = { bytes: 0, ended: false, endedAt: NaN };
	stream.ondata = payload => {
		state.bytes += payload.length;
		stream.consumed(payload.length);
	};
	stream.onend = () => {
		state.ended = true;
		state.endedAt = sim.time;
	};
	return state;
}

/** @param {number[]} values @param {number} p 0..1 */
export function percentile(values, p) {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : NaN;
}

/**
 * Typing in a terminal while a file comes down: the page sends a key every `everyMs`, the
 * computer echoes it on the same socket, and a `bulkBytes` answer to an HTTP request shares the
 * link. Gives how long each echo took, and how long the file did.
 * @param {{
 *   Mux?: typeof CurrentMux, bytesPerSecond: number, bulkBytes: number, bulkPath?: string,
 *   everyMs?: number, keyBytes?: number, hiddenBytes?: number, adjustable?: boolean, typing?: boolean, socketFirst?: boolean,
 * }} options
 */
export async function typeWhileDownloading(options) {
	const sim = new Sim();
	const { everyMs = 100, keyBytes = 64, bulkPath = '/api/bytes?n=big' } = options;
	/** @type {ReturnType<typeof pour> | undefined} */
	let poured;
	const world = pair(sim, {
		...options,
		onStream: (stream, header) => {
			if (header.k === 'ws') {
				stream.head({ ok: true });
				stream.ondata = (payload, info) => {
					stream.consumed(payload.length);
					stream.write(payload.slice(), { text: info.text, fin: info.fin });
				};
				return;
			}
			stream.head({ s: 200, h: {} });
			poured = pour(stream, options.bulkBytes);
		},
	});
	// The socket is there before the file is asked for, as a workbench's are; `socketFirst: false`
	// is a page that asks for the file first and opens its socket once the computer is sending.
	const socket = options.typing === false || options.socketFirst === false ? undefined : world.client.open({ k: 'ws', p: '/ws' });
	const download = world.client.open({ k: 'http', m: 'GET', p: bulkPath, h: {} });
	download.end();
	const file = drink(download, sim);

	/** @type {number[]} */
	const delays = [];
	/** @type {Map<number, number>} */
	const sentAt = new Map();
	if (options.typing !== false) {
		let key = 0;
		let typist = socket;
		const type = () => {
			if (file.ended) {
				return;
			}
			if (!typist) {
				typist = world.client.open({ k: 'ws', p: '/ws' });
			}
			if (!typist.ondata) {
				const stream = typist;
				stream.ondata = payload => {
					stream.consumed(payload.length);
					const echoed = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);
					delays.push(sim.time - sentAt.get(echoed));
					sentAt.delete(echoed);
				};
			}
			const bytes = new Uint8Array(keyBytes);
			new DataView(bytes.buffer).setUint32(0, ++key);
			sentAt.set(key, sim.time);
			typist.write(bytes);
			sim.after(everyMs, type);
		};
		// The first key a second in: the file has filled what the channel lets it fill.
		sim.after(1000, type);
	}
	await sim.run({ done: () => file.ended && !sentAt.size });
	return {
		delays,
		p50: percentile(delays, 0.5),
		p95: percentile(delays, 0.95),
		max: Math.max(...delays),
		fileMs: file.endedAt,
		fileBytes: file.bytes,
		peakBuffered: world.down.peak,
		peakQueued: poured?.peakQueued ?? 0,
		unanswered: sentAt.size,
		openStreams: world.client.streams.size + world.server.streams.size,
	};
}
