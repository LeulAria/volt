/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { deflateSync } from 'zlib';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRgbaImage } from '../../common/tools/imageAnalysis.js';
import { decodePng, encodePng, nodeImageCodec } from '../../node/imageCodecNode.js';

/** A PNG written by hand (filter 0, or Adam7 interlaced) from rows of samples already packed for the colour type. */
function png(width: number, height: number, depth: number, colorType: number, packRow: (y: number, xs: readonly number[]) => number[], extra: [string, number[]][] = [], interlaced = false): Uint8Array {
	const chunk = (type: string, body: number[]) => {
		const out = Buffer.alloc(12 + body.length);
		out.writeUInt32BE(body.length, 0);
		out.write(type, 4, 'latin1');
		Buffer.from(body).copy(out, 8);
		return out; // decoders here do not check CRCs
	};
	const raw: number[] = [];
	const passes = interlaced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
	for (const [x0, y0, dx, dy] of passes) {
		const xs: number[] = [];
		for (let x = x0; x < width; x += dx) { xs.push(x); }
		if (!xs.length) { continue; }
		for (let y = y0; y < height; y += dy) {
			raw.push(0, ...packRow(y, xs));
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = depth;
	header[9] = colorType;
	header[12] = interlaced ? 1 : 0;
	return new Uint8Array(Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', [...header]),
		...extra.map(([type, body]) => chunk(type, body)),
		chunk('IDAT', [...deflateSync(Buffer.from(raw))]),
		chunk('IEND', []),
	]));
}

function pixel(image: IRgbaImage, x: number, y: number): number[] {
	const i = (y * image.width + x) * 4;
	return [...image.data.subarray(i, i + 4)];
}

suite('Image codec in the agent server (PNG with zlib)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads 8-bit RGBA and RGB', () => {
		const rgba = decodePng(png(3, 2, 8, 6, (y, xs) => xs.flatMap(x => [x * 10, y * 20, 7, 200])));
		assert.deepStrictEqual([rgba.width, rgba.height], [3, 2]);
		assert.deepStrictEqual(pixel(rgba, 2, 1), [20, 20, 7, 200]);
		const rgb = decodePng(png(2, 2, 8, 2, (y, xs) => xs.flatMap(x => [x, y, 9])));
		assert.deepStrictEqual(pixel(rgb, 1, 1), [1, 1, 9, 255]);
	});

	test('reads palettes with transparency, 16-bit samples and 1-bit grey', () => {
		const palette = decodePng(png(4, 1, 2, 3, (_y, xs) => [xs.reduce((byte, x) => byte | (x << (6 - x * 2)), 0)], [['PLTE', [255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]], ['tRNS', [255, 128]]]));
		assert.deepStrictEqual([0, 1, 2, 3].map(x => pixel(palette, x, 0)), [[255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 255], [9, 9, 9, 255]]);
		const deep = decodePng(png(1, 1, 16, 2, () => [0x12, 0x34, 0xab, 0xcd, 0xff, 0xff]));
		assert.deepStrictEqual(pixel(deep, 0, 0), [0x12, 0xab, 0xff, 255]);
		const bits = decodePng(png(9, 1, 1, 0, () => [0b10100000, 0b10000000]));
		assert.deepStrictEqual([0, 1, 2, 8].map(x => pixel(bits, x, 0)[0]), [255, 0, 255, 255]);
	});

	test('reads interlaced images the same as plain ones', () => {
		const pack = (y: number, xs: readonly number[]) => xs.flatMap(x => [x * 30, y * 30, (x + y) * 10]);
		const plain = decodePng(png(7, 5, 8, 2, pack));
		const interlaced = decodePng(png(7, 5, 8, 2, pack, [], true));
		assert.deepStrictEqual([...interlaced.data], [...plain.data]);
	});

	test('writes PNG that reads back exactly', () => {
		const image = { width: 5, height: 4, data: new Uint8ClampedArray(5 * 4 * 4).map((_, i) => (i * 37) & 0xff) };
		assert.deepStrictEqual([...decodePng(encodePng(image)).data], [...image.data]);
	});

	test('other formats say how to convert them', () => {
		assert.throws(() => nodeImageCodec.decode(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'), /JPEG.*PNG only.*sips/);
		assert.deepStrictEqual(pixel(nodeImageCodec.decode(png(1, 1, 8, 2, () => [1, 2, 3]), 'image/png'), 0, 0), [1, 2, 3, 255]);
	});
});
