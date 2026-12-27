/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { dataUrlBytes, decodeImage, encodeImage, resampleImage, scaleScreenshot, setImageCodecFallback, zoomImage } from '../../browser/host/imageCodec.js';
import { IImageCodecFallback, IRgbaImage } from '../../common/tools/imageAnalysis.js';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A stand-in for the agent server's codec: pixels as JSON after a PNG signature. */
const fakeCodec: IImageCodecFallback = {
	decode(bytes, type) {
		if (type !== 'image/png') {
			throw new Error(`PNG only, not ${type}`);
		}
		const { width, height, data } = JSON.parse(new TextDecoder().decode(bytes.subarray(8)));
		return { width, height, data: new Uint8ClampedArray(data) };
	},
	encodePng(image) {
		const json = new TextEncoder().encode(JSON.stringify({ width: image.width, height: image.height, data: [...image.data] }));
		const out = new Uint8Array(8 + json.length);
		out.set(SIGNATURE);
		out.set(json, 8);
		return out;
	},
};

function halves(width: number, height: number): IRgbaImage {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		data.set(i % width < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
	}
	return { width, height, data };
}

function pixel(image: IRgbaImage, x: number, y: number): number[] {
	const i = (y * image.width + x) * 4;
	return [...image.data.subarray(i, i + 4)];
}

suite('Image codec without a canvas', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// The test runs with a canvas (Electron); hide it so the codec runs as in the agent server.
	const scope = globalThis as { createImageBitmap?: unknown };
	let bitmap: unknown;
	setup(() => {
		bitmap = scope.createImageBitmap;
		delete scope.createImageBitmap;
		setImageCodecFallback(fakeCodec);
	});
	teardown(() => {
		if (bitmap) {
			scope.createImageBitmap = bitmap;
		}
		setImageCodecFallback(undefined);
	});

	test('decodes, resamples and encodes through the codec it was given', async () => {
		const bytes = fakeCodec.encodePng(halves(40, 20));
		assert.deepStrictEqual(pixel(await decodeImage(bytes), 0, 0), [255, 0, 0, 255]);
		const half = await decodeImage(bytes, undefined, { width: 20, height: 10 });
		assert.deepStrictEqual([half.width, half.height, pixel(half, 19, 9)], [20, 10, [0, 0, 255, 255]]);
		// Asked for JPEG, it says PNG: the data URL names what it holds.
		assert.strictEqual(dataUrlBytes(await encodeImage(halves(4, 4), 'jpeg')).mime, 'image/png');
	});

	test('zooms and scales screenshots without a canvas', async () => {
		const zoomed = fakeCodec.decode(dataUrlBytes(await zoomImage(halves(2, 2))).bytes, 'image/png');
		assert.deepStrictEqual([zoomed.width, pixel(zoomed, 0, 0), pixel(zoomed, zoomed.width - 1, 0)], [8, [255, 0, 0, 255], [0, 0, 255, 255]]);
		const url = `data:image/png;base64,${btoa(String.fromCharCode(...fakeCodec.encodePng(halves(40, 20))))}`;
		const shot = await scaleScreenshot(url, { maxSide: 10 });
		assert.deepStrictEqual([shot.width, shot.height, shot.sourceWidth, shot.sourceHeight], [10, 5, 40, 20]);
		const crop = await scaleScreenshot(url, { maxSide: 100, crop: { x: 20, y: 0, w: 20, h: 20 } });
		assert.deepStrictEqual(pixel(fakeCodec.decode(dataUrlBytes(crop.dataUrl).bytes, 'image/png'), 0, 0), [0, 0, 255, 255]);
	});

	test('reports what the codec refuses, and says so when there is none', async () => {
		await assert.rejects(decodeImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), /PNG only, not image\/jpeg/);
		setImageCodecFallback(undefined);
		await assert.rejects(decodeImage(fakeCodec.encodePng(halves(2, 2))), /No image decoder/);
	});

	test('resampling averages what each pixel covers', () => {
		const stripes = { width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255, 200, 100, 50, 255]) };
		assert.deepStrictEqual(pixel(resampleImage(stripes, 1, 1), 0, 0), [100, 50, 25, 255]);
	});
});
