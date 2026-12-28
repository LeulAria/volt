/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeFrame, frameReader } from '../src/socket.mjs';

/** A server frame (unmasked), cut where the test says. */
function serverFrame(text, { fin = true, opcode = 1 } = {}) {
	const data = Buffer.from(text);
	const header = data.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, data.length])
		: data.length < 65536 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 126, data.length >> 8, data.length & 0xff])
			: Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode, 127]), (() => {
				const size = Buffer.alloc(8);
				size.writeBigUInt64BE(BigInt(data.length));
				return size;
			})()]);
	return Buffer.concat([header, data]);
}

test('frames: every length form, split across chunks, continuation frames joined', () => {
	const messages = [];
	const read = frameReader(message => messages.push([message.opcode, message.data.toString('utf8')]));
	const long = 'x'.repeat(70_000);
	const bytes = Buffer.concat([serverFrame('short'), serverFrame('m'.repeat(300)), serverFrame(long), serverFrame('one ', { fin: false }), serverFrame('', { opcode: 9 }), serverFrame('message', { opcode: 0 })]);
	// Fed a few bytes at a time, as a socket may deliver them.
	for (let i = 0; i < bytes.length; i += 1000) {
		read(bytes.subarray(i, i + 1000));
	}
	assert.deepEqual(messages, [[1, 'short'], [1, 'm'.repeat(300)], [1, long], [9, ''], [1, 'one message']]);
});

test('client frames are masked and read back to the same text', () => {
	for (const text of ['{"t":"hello"}', 'é'.repeat(200), 'y'.repeat(66_000)]) {
		const frame = encodeFrame(text);
		assert.equal(frame[0], 0x81);
		assert.equal(frame[1] & 0x80, 0x80);
		const messages = [];
		frameReader(message => messages.push(message.data.toString('utf8')))(frame);
		assert.deepEqual(messages, [text]);
	}
});
