/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { jpegSize } from '../../common/deviceCommands.js';
import { encodePng } from '../../node/frameEncoding.js';
import { encodeJpeg } from '../../node/jpegEncoder.js';

suite('Volt devices: JPEG encoder', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function gradient(width: number, height: number) {
		const rgba = new Uint8Array(width * height * 4);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				rgba.set([x * 255 / width, y * 255 / height, (x * 7 + y * 13) & 0xff, 255], (y * width + x) * 4);
			}
		}
		return { width, height, rgba };
	}

	/** The marker segments before the scan data, by marker byte. */
	function segments(jpeg: Buffer): Map<number, Buffer[]> {
		const found = new Map<number, Buffer[]>();
		let offset = 2;
		while (offset < jpeg.length) {
			assert.strictEqual(jpeg[offset], 0xff, `a marker at ${offset}`);
			const marker = jpeg[offset + 1];
			const length = jpeg.readUInt16BE(offset + 2);
			found.set(marker, [...(found.get(marker) ?? []), jpeg.subarray(offset + 4, offset + 2 + length)]);
			offset += 2 + length;
			if (marker === 0xda) {
				break;
			}
		}
		return found;
	}

	test('a shrunk frame is a baseline JPEG of the asked size', () => {
		const jpeg = encodeJpeg(gradient(200, 120), 100, 60);
		assert.deepStrictEqual([jpeg[0], jpeg[1], jpeg[2], jpeg[3]], [0xff, 0xd8, 0xff, 0xe0], 'SOI, then JFIF');
		assert.strictEqual(jpeg.toString('latin1', 6, 10), 'JFIF');
		assert.deepStrictEqual([jpeg[jpeg.length - 2], jpeg[jpeg.length - 1]], [0xff, 0xd9], 'EOI');
		assert.deepStrictEqual(jpegSize(jpeg), { width: 100, height: 60 });
		const found = segments(jpeg);
		assert.strictEqual(found.get(0xdb)?.length, 2, 'two quantization tables');
		assert.ok(found.get(0xdb)!.every(table => table.length === 65));
		assert.strictEqual(found.get(0xc0)?.length, 1, 'one baseline frame');
		assert.strictEqual(found.get(0xc0)![0][5], 3, 'three components');
		// Each Huffman table lists as many symbols as its code counts add up to.
		const tables = found.get(0xc4) ?? [];
		assert.deepStrictEqual(tables.map(table => table[0]), [0x00, 0x10, 0x01, 0x11]);
		for (const table of tables) {
			const symbols = table.subarray(1, 17).reduce((sum, count) => sum + count, 0);
			assert.strictEqual(table.length, 17 + symbols);
		}
		assert.deepStrictEqual(tables.map(table => table.length - 17), [12, 162, 12, 162]);
	});

	test('sizes that are not a multiple of the block size, down to one pixel', () => {
		for (const [width, height] of [[1, 1], [7, 9], [17, 33], [450, 1000]]) {
			const jpeg = encodeJpeg(gradient(64, 64), width, height);
			assert.deepStrictEqual(jpegSize(jpeg), { width, height });
			assert.deepStrictEqual([jpeg[jpeg.length - 2], jpeg[jpeg.length - 1]], [0xff, 0xd9]);
		}
	});

	test('no marker appears inside the scan data', () => {
		// Noise fills the scan with every byte value: each 0xff in it must be followed by a zero.
		const frame = gradient(96, 96);
		let seed = 1;
		for (let i = 0; i < frame.rgba.length; i++) {
			seed = seed * 1103515245 + 12345 & 0x7fffffff;
			frame.rgba[i] = seed >> 16;
		}
		const jpeg = encodeJpeg(frame, 96, 96, 100);
		const scan = jpeg.indexOf(Buffer.from([0xff, 0xda]));
		const start = scan + 2 + jpeg.readUInt16BE(scan + 2);
		let stuffed = 0;
		for (let i = start; i < jpeg.length - 2; i++) {
			if (jpeg[i] === 0xff) {
				assert.strictEqual(jpeg[i + 1], 0, `a stuffed zero after 0xff at ${i}`);
				stuffed++;
			}
		}
		assert.ok(stuffed > 0, 'the noise produced 0xff bytes');
	});

	test('a flat screen is tiny, and a JPEG is far smaller than the PNG', () => {
		const flat = { width: 320, height: 640, rgba: new Uint8Array(320 * 640 * 4).fill(200) };
		assert.ok(encodeJpeg(flat, 160, 320).length < 2500);
		const frame = gradient(320, 640);
		assert.ok(encodeJpeg(frame, 320, 640).length < encodePng(frame).length / 2);
	});

	test('quality changes the size', () => {
		const frame = gradient(160, 160);
		assert.ok(encodeJpeg(frame, 160, 160, 30).length < encodeJpeg(frame, 160, 160, 95).length);
	});
});
