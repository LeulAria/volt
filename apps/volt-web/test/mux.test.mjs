/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	BULK_BODY_BYTES, CHANNEL_HIGH_WATER_BYTES, CHANNEL_INTERACTIVE_WATER_BYTES, FRAME_END, FRAME_OPEN, INTERACTIVE_HOLD_MS, MAX_FRAME_BYTES,
	MAX_PAYLOAD_BYTES, MessageAssembler, PRIORITY_BULK, PRIORITY_INTERACTIVE, PRIORITY_NORMAL, streamPriority
} from '../src/shared/mux.mjs';
import { drink, pair, percentile, pour, Sim, typeWhileDownloading } from './muxSupport.mjs';

const MIB = 1 << 20;
/** 2 Mbit/s, the slow link of the examples: a megabyte takes 4.2 s on it. */
const SLOW = 250_000;
const ms = value => `${Math.round(value)} ms`;

describe('the class of a stream', () => {
	test('sockets are interactive, requests normal, static files and partial reads bulk', () => {
		assert.equal(streamPriority({ k: 'ws', p: '/machine/wabc123/code/oss-dev' }), PRIORITY_INTERACTIVE);
		assert.equal(streamPriority({ k: 'ws', p: '/ws' }), PRIORITY_INTERACTIVE);
		assert.equal(streamPriority({ k: 'http', m: 'GET', p: '/api/sessions?limit=20', h: {} }), PRIORITY_NORMAL);
		assert.equal(streamPriority({ k: 'http', m: 'POST', p: '/code/static-check', h: {} }), PRIORITY_NORMAL);
		assert.equal(streamPriority({ k: 'http', m: 'POST', p: '/api/upload/app.js', h: {} }), PRIORITY_NORMAL, 'what the page sends is not a file it reads');
		assert.equal(streamPriority({ k: 'http', m: 'GET', p: '/code/oss-dev/static/out/vs/workbench/workbench.web.main.js', h: {} }), PRIORITY_BULK);
		assert.equal(streamPriority({ k: 'http', m: 'GET', p: '/code/oss-dev/static/out/nls.messages.json?v=2', h: {} }), PRIORITY_BULK);
		assert.equal(streamPriority({ k: 'http', m: 'get', p: '/proxy/5173/assets/logo.PNG', h: {} }), PRIORITY_BULK);
		assert.equal(streamPriority({ k: 'http', m: 'GET', p: '/api/file?path=a.bin', h: { Range: 'bytes=0-1023' } }), PRIORITY_BULK);
		assert.equal(streamPriority({ k: 'http', p: '/code/' }), PRIORITY_NORMAL, 'a page is not a static file');
		assert.equal(streamPriority({ k: 'other' }), PRIORITY_NORMAL);
	});

	test('a stream takes the class its opener names, on both ends', async () => {
		const sim = new Sim();
		const seen = [];
		const world = pair(sim, { bytesPerSecond: SLOW, onStream: stream => seen.push(stream.priority) });
		const opened = [
			world.client.open({ k: 'ws', p: '/ws' }),
			world.client.open({ k: 'http', m: 'GET', p: '/api/echo', h: {} }),
			world.client.open({ k: 'http', m: 'GET', p: '/code/oss-dev/static/a.js', h: {} }),
		];
		await sim.run();
		assert.deepEqual(opened.map(stream => stream.priority), [PRIORITY_INTERACTIVE, PRIORITY_NORMAL, PRIORITY_BULK]);
		assert.deepEqual(seen, [PRIORITY_INTERACTIVE, PRIORITY_NORMAL, PRIORITY_BULK]);
	});

	test('a stream that sends a lot in one go is served a class lower, and has its class back after a quiet time', async () => {
		const sim = new Sim();
		const world = pair(sim, { bytesPerSecond: 1e9 });
		const socket = world.client.open({ k: 'ws', p: '/ws' });
		assert.equal(socket.level(sim.time), PRIORITY_INTERACTIVE);
		socket.write(new Uint8Array(200 * 1024));
		assert.equal(socket.level(sim.time), PRIORITY_NORMAL, 'a socket carrying a file is not typing');
		await sim.run({ untilMs: 1000 });
		assert.equal(socket.queuedBytes, 0);
		assert.equal(socket.level(sim.time), PRIORITY_NORMAL);
		await sim.run({ untilMs: 2500 });
		assert.equal(socket.level(sim.time), PRIORITY_INTERACTIVE);

		const request = world.client.open({ k: 'http', m: 'POST', p: '/api/save', h: {} });
		request.write(new Uint8Array(BULK_BODY_BYTES - 1024));
		await sim.run({ untilMs: 2510 });
		assert.equal(request.level(sim.time), PRIORITY_NORMAL);
		request.write(new Uint8Array(4096));
		await sim.run({ untilMs: 2520 });
		assert.equal(request.queuedBytes, 0);
		assert.equal(request.level(sim.time), PRIORITY_BULK, 'a long body goes behind the short ones');
		request.setPriority(PRIORITY_INTERACTIVE);
		assert.equal(request.level(sim.time), PRIORITY_INTERACTIVE);
		request.setPriority(PRIORITY_BULK);
		await sim.run({ untilMs: 60_000 });
		assert.equal(request.level(sim.time), PRIORITY_BULK, 'a stream named bulk stays bulk');
	});

	test('a steady trickle keeps its class however long it runs', async () => {
		const sim = new Sim();
		const world = pair(sim, { bytesPerSecond: SLOW });
		const socket = world.client.open({ k: 'ws', p: '/ws' });
		let lowest = PRIORITY_INTERACTIVE;
		// An agent's words for five minutes: 400 bytes every 50 ms, 2.4 MB in all.
		for (let i = 0; i < 6000; i++) {
			sim.after(i * 50, () => {
				socket.write(new Uint8Array(400));
				lowest = Math.max(lowest, socket.level(sim.time));
			});
		}
		await sim.run();
		assert.equal(lowest, PRIORITY_INTERACTIVE);
	});
});

describe('interactive traffic next to a transfer', () => {
	test('keys typed during a 5 MiB download at 2 Mbit/s are echoed in a fraction of what a megabyte takes, and the download loses nothing', async t => {
		const megabyteMs = CHANNEL_HIGH_WATER_BYTES / SLOW * 1000;
		const alone = await typeWhileDownloading({ bytesPerSecond: SLOW, bulkBytes: 5 * MIB, typing: false });
		for (const [name, bulkPath] of [['a download', '/api/bytes?n=5242880'], ['a static file', '/code/oss-dev/static/out/big.js']]) {
			const run = await typeWhileDownloading({ bytesPerSecond: SLOW, bulkBytes: 5 * MIB, bulkPath });
			t.diagnostic(`${name}: echo p50 ${ms(run.p50)}, p95 ${ms(run.p95)}, max ${ms(run.max)} over ${run.delays.length} keys; the file took ${ms(run.fileMs)} (alone ${ms(alone.fileMs)}); a megabyte takes ${ms(megabyteMs)}`);
			assert.ok(run.delays.length >= 150, `${run.delays.length} keys were echoed`);
			assert.equal(run.unanswered, 0);
			// 64 KiB of the file, the frame that got in last, the key itself, and the way there.
			const bound = (CHANNEL_INTERACTIVE_WATER_BYTES + 2 * MAX_FRAME_BYTES) / SLOW * 1000;
			assert.ok(run.max <= bound, `${name}: the slowest echo took ${ms(run.max)}, over ${ms(bound)}`);
			assert.ok(run.p95 < megabyteMs / 10, `${name}: p95 ${ms(run.p95)}`);
			assert.ok(run.p50 < megabyteMs / 20, `${name}: p50 ${ms(run.p50)}`);
			assert.ok(run.peakBuffered <= CHANNEL_INTERACTIVE_WATER_BYTES + MAX_FRAME_BYTES, `the channel held ${run.peakBuffered} bytes`);
			assert.equal(run.fileBytes, 5 * MIB);
			assert.ok(run.fileMs <= alone.fileMs * 1.01, `${name} took ${ms(run.fileMs)}, ${ms(alone.fileMs)} alone`);
			assert.ok(run.peakQueued <= 256 * 1024 + 64 * 1024, `the writer was let to queue ${run.peakQueued} bytes`);
			assert.equal(run.openStreams, 2, 'only the socket is still open, on each end');
		}
	});

	test('the same on faster links', async t => {
		for (const [mbit, bulkBytes] of [[10, 10 * MIB], [50, 20 * MIB]]) {
			const bytesPerSecond = mbit * 125_000;
			const run = await typeWhileDownloading({ bytesPerSecond, bulkBytes });
			t.diagnostic(`${mbit} Mbit/s: echo p50 ${ms(run.p50)}, p95 ${ms(run.p95)}, max ${ms(run.max)}`);
			assert.ok(run.max <= (CHANNEL_INTERACTIVE_WATER_BYTES + 2 * MAX_FRAME_BYTES) / bytesPerSecond * 1000, `${mbit} Mbit/s: max ${ms(run.max)}`);
			assert.equal(run.fileBytes, bulkBytes);
		}
	});

	test('a transfer alone fills the channel as before, and again once the sockets have been quiet', async () => {
		const alone = await typeWhileDownloading({ bytesPerSecond: SLOW, bulkBytes: 3 * MIB, typing: false });
		assert.ok(alone.peakBuffered > CHANNEL_HIGH_WATER_BYTES - MAX_FRAME_BYTES, `alone the channel held ${alone.peakBuffered} bytes`);

		const sim = new Sim();
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: (stream, header) => {
				if (header.k === 'http') {
					stream.head({ s: 200, h: {} });
					pour(stream, 3 * MIB);
				}
			},
		});
		const socket = world.client.open({ k: 'ws', p: '/ws' });
		socket.write(new Uint8Array(32));
		const download = () => {
			const stream = world.client.open({ k: 'http', m: 'GET', p: '/api/bytes', h: {} });
			stream.end();
			return drink(stream, sim);
		};
		const first = download();
		await sim.run({ done: () => first.ended });
		assert.ok(world.down.peak <= CHANNEL_INTERACTIVE_WATER_BYTES + MAX_FRAME_BYTES, `with a socket about, the channel held ${world.down.peak} bytes`);
		// The socket says nothing for longer than the hold: the next transfer has the channel to itself.
		await sim.run({ untilMs: sim.time + INTERACTIVE_HOLD_MS + 1000 });
		const second = download();
		await sim.run({ done: () => second.ended });
		assert.equal(second.bytes, 3 * MIB);
		assert.ok(world.down.peak > CHANNEL_HIGH_WATER_BYTES - MAX_FRAME_BYTES, `after the quiet the channel held ${world.down.peak} bytes`);
	});

	test('a socket pouring out a log does not hold up the keys of another', async t => {
		const sim = new Sim();
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: (stream, header) => {
				stream.head({ ok: true });
				if (header.p === '/log') {
					pour(stream, 3 * MIB, { end: false, chunk: 8 * 1024 });
				} else {
					stream.ondata = payload => {
						stream.consumed(payload.length);
						stream.write(payload.slice());
					};
				}
			},
		});
		const log = drink(world.client.open({ k: 'ws', p: '/log' }), sim);
		const terminal = world.client.open({ k: 'ws', p: '/terminal' });
		const delays = [];
		const sentAt = [];
		terminal.ondata = payload => {
			terminal.consumed(payload.length);
			delays.push(sim.time - sentAt[payload[0]]);
		};
		for (let key = 0; key < 100; key++) {
			sim.after(1000 + key * 100, () => {
				sentAt[key] = sim.time;
				terminal.write(new Uint8Array(16).fill(key));
			});
		}
		await sim.run({ done: () => log.bytes === 3 * MIB && delays.length === 100 });
		t.diagnostic(`echo next to a pouring socket: p50 ${ms(percentile(delays, 0.5))}, p95 ${ms(percentile(delays, 0.95))}, max ${ms(Math.max(...delays))}`);
		assert.equal(delays.length, 100);
		assert.ok(Math.max(...delays) <= (CHANNEL_INTERACTIVE_WATER_BYTES + 2 * MAX_FRAME_BYTES) / SLOW * 1000, `max ${ms(Math.max(...delays))}`);
		assert.equal(log.bytes, 3 * MIB, 'the log came through whole');
	});

	test('a channel that cannot be told a lower mark is filled as before and never stalls', async () => {
		const run = await typeWhileDownloading({ bytesPerSecond: SLOW, bulkBytes: 3 * MIB, adjustable: false });
		assert.equal(run.fileBytes, 3 * MIB);
		assert.equal(run.unanswered, 0);
		assert.ok(run.peakBuffered > CHANNEL_HIGH_WATER_BYTES - MAX_FRAME_BYTES);
	});
});

describe('order and fairness', () => {
	test('messages of one stream arrive whole and in order, whatever class each part went in', async () => {
		const sim = new Sim();
		const sizes = [1, 40_000, 3, 300_000, 17, 16_378, 16_379, 0, 120_000, 5, 700_000, 9];
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: (stream, header) => {
				if (header.k === 'http') {
					stream.head({ s: 200, h: {} });
					pour(stream, 2 * MIB);
					return;
				}
				stream.head({ ok: true });
				sizes.forEach((size, index) => stream.write(new Uint8Array(size).map((_, at) => (index * 31 + at) & 0xff), { text: index % 2 === 1 }));
				stream.end();
			},
		});
		const file = drink(world.client.open({ k: 'http', m: 'GET', p: '/code/oss-dev/static/big.js', h: {} }), sim);
		const socket = world.client.open({ k: 'ws', p: '/ws' });
		const assembler = new MessageAssembler(8 * MIB);
		const got = [];
		let ended = false;
		socket.ondata = (payload, info) => {
			socket.consumed(payload.length);
			const message = assembler.push(payload, info.fin);
			if (message) {
				got.push({ bytes: message.slice(), text: info.text });
			}
		};
		socket.onend = () => { ended = true; };
		await sim.run({ done: () => ended && file.ended });
		assert.deepEqual(got.map(message => message.bytes.length), sizes);
		got.forEach((message, index) => {
			assert.equal(message.text, index % 2 === 1, `message ${index} kept its kind`);
			assert.ok(message.bytes.every((byte, at) => byte === ((index * 31 + at) & 0xff)), `message ${index} arrived as it was sent`);
		});
		assert.equal(file.bytes, 2 * MIB);
	});

	test('streams of one class take turns: two downloads advance together', async () => {
		const sim = new Sim();
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: stream => {
				stream.head({ s: 200, h: {} });
				pour(stream, MIB);
			},
		});
		world.client.open({ k: 'ws', p: '/ws' });
		const files = ['/code/s/static/a.js', '/code/s/static/b.js'].map(path => {
			const stream = world.client.open({ k: 'http', m: 'GET', p: path, h: {} });
			stream.end();
			return drink(stream, sim);
		});
		let apart = 0;
		const watch = () => {
			if (!files[0].ended && !files[1].ended) {
				apart = Math.max(apart, Math.abs(files[0].bytes - files[1].bytes));
				sim.after(20, watch);
			}
		};
		watch();
		await sim.run({ done: () => files.every(file => file.ended) });
		assert.deepEqual(files.map(file => file.bytes), [MIB, MIB]);
		assert.ok(apart <= 2 * MAX_PAYLOAD_BYTES, `one was ${apart} bytes ahead of the other`);
		assert.ok(Math.abs(files[0].endedAt - files[1].endedAt) <= 2 * MAX_FRAME_BYTES / SLOW * 1000);
	});

	test('a short answer passes a long one, and a normal stream that never stops leaves bulk its share', async () => {
		const sim = new Sim();
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: (stream, header) => {
				if (header.k === 'ws') {
					stream.head({ ok: true });
					pour(stream, 2 * MIB, { end: false });
					return;
				}
				stream.head({ s: 200, h: {} });
				pour(stream, header.p === '/api/small' ? 20_000 : 2 * MIB);
			},
		});
		const get = path => {
			const stream = world.client.open({ k: 'http', m: 'GET', p: path, h: {} });
			stream.end();
			return drink(stream, sim);
		};
		// A socket pouring out data is served as normal: before the file, but not instead of it.
		const flood = drink(world.client.open({ k: 'ws', p: '/log' }), sim);
		const file = get('/code/s/static/big.js');
		await sim.run({ untilMs: 2000 });
		const asked = sim.time;
		const small = get('/api/small');
		await sim.run({ done: () => small.ended });
		assert.ok(small.endedAt - asked < 1000, `the short answer took ${ms(small.endedAt - asked)} next to two megabytes each way`);
		await sim.run({ done: () => flood.bytes === 2 * MIB });
		assert.ok(file.bytes >= 2 * MIB / 8 * 0.9, `the file got ${file.bytes} bytes while the socket sent two megabytes`);
		assert.ok(file.bytes <= 2 * MIB / 4, `the file got ${file.bytes} bytes: the socket did not go first`);
		await sim.run({ done: () => file.ended });
		assert.equal(file.bytes, 2 * MIB, 'and the file finishes once the socket is quiet');
	});

	test('the END of a request without a body goes out at once, behind nothing of another stream', async () => {
		const sim = new Sim();
		const world = pair(sim, { bytesPerSecond: SLOW });
		const upload = world.client.open({ k: 'http', m: 'POST', p: '/api/upload', h: {} });
		pour(upload, 4 * MIB);
		await sim.run({ untilMs: 500 });
		assert.ok(upload.queuedBytes > 0 && world.up.bufferedAmount() > CHANNEL_HIGH_WATER_BYTES / 2, 'the channel holds most of a megabyte of the upload');
		const request = world.client.open({ k: 'http', m: 'GET', p: '/api/echo', h: {} });
		const before = world.up.queue.length;
		request.end();
		const frames = world.up.queue.map(frame => [frame[0], new DataView(frame.buffer, frame.byteOffset).getUint32(2)]);
		assert.equal(frames.length, before + 1);
		assert.deepEqual(frames.at(-1), [FRAME_END, request.id]);
		assert.ok(frames.some(([type, id]) => type === FRAME_OPEN && id === request.id));
		assert.equal(request.localEnded, true);
	});
});

describe('disposal', () => {
	const threeDownloads = () => {
		const sim = new Sim();
		const served = [];
		const world = pair(sim, {
			bytesPerSecond: SLOW,
			onStream: stream => {
				stream.head({ s: 200, h: {} });
				served.push({ stream, poured: pour(stream, MIB) });
			},
		});
		const files = ['a', 'b', 'c'].map(name => {
			const stream = world.client.open({ k: 'http', m: 'GET', p: `/code/s/static/${name}.js`, h: {} });
			stream.end();
			return { stream, read: drink(stream, sim) };
		});
		return { sim, world, served, files };
	};
	const waiting = mux => mux.ready.reduce((sum, queue) => sum + queue.length, 0);

	test('a stream that is reset leaves the queues at once, and the others go on', async () => {
		const { sim, world, served, files } = threeDownloads();
		await sim.run({ untilMs: 800 });
		assert.equal(waiting(world.server), 3, 'all three wait for the channel');
		let reset;
		served[1].stream.onreset = info => { reset = info; };
		files[1].stream.reset('cancelled', 'the reader stopped');
		await sim.run({ untilMs: 900 });
		assert.deepEqual(reset, { code: 'cancelled', reason: 'the reader stopped', remote: true });
		assert.equal(world.server.streams.size, 2);
		assert.equal(waiting(world.server), 2);
		assert.ok(!world.server.ready.some(queue => queue.includes(served[1].stream)));
		assert.equal(served[1].stream.queuedBytes, 0);
		assert.equal(served[1].stream.queue.length, 0);
		assert.equal(served[1].stream.write(new Uint8Array(10)), false, 'nothing more is taken for it');
		const gotBefore = files[1].read.bytes;
		await sim.run({ done: () => files[0].read.ended && files[2].read.ended });
		assert.equal(files[1].read.bytes, gotBefore, 'nothing more of it is delivered');
		assert.deepEqual([files[0].read.bytes, files[2].read.bytes], [MIB, MIB]);
		assert.equal(world.server.streams.size, 0);
		assert.equal(world.client.streams.size, 0);
		assert.equal(waiting(world.server), 0);
	});

	test('closing the mux ends every stream and sends nothing more', async () => {
		const { sim, world, served } = threeDownloads();
		const socket = world.client.open({ k: 'ws', p: '/ws' });
		await sim.run({ untilMs: 800 });
		const resets = [];
		for (const { stream } of served) {
			stream.onreset = info => resets.push(info.code);
		}
		const framesOut = world.server.stats.framesOut;
		world.server.close('gone');
		assert.equal(served.length, 4, 'three downloads and the socket');
		assert.deepEqual(resets, ['disconnected', 'disconnected', 'disconnected', 'disconnected']);
		assert.equal(world.server.streams.size, 0);
		assert.equal(waiting(world.server), 0);
		assert.equal(world.server.control.length, 0);
		for (const { stream } of served) {
			assert.equal(stream.queuedBytes, 0);
			assert.equal(stream.write(new Uint8Array(10)), false);
		}
		world.server.drained();
		await sim.run({ untilMs: 5000 });
		assert.equal(world.server.stats.framesOut, framesOut);
		await assert.rejects(world.server.ping(), /closed/);
		world.client.close();
		assert.equal(socket.closed, true);
		assert.throws(() => world.client.open({ k: 'ws', p: '/ws' }), /closed/);
	});
});
