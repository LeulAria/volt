/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deflateSync, inflateSync } from 'zlib';
import { IImageCodecFallback, IRgbaImage } from '../common/tools/imageAnalysis.js';

/**
 * The image tools' codec where there is no canvas: the agent server runs the host tools under
 * Node, which has no `createImageBitmap` or `OffscreenCanvas`. PNG only (every bit depth, colour
 * type, palette transparency and interlacing), which is what screenshots, renders and design
 * exports are; other formats get a message that says how to convert them.
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Adam7: column start, row start, column step, row step of each pass. */
const ADAM7: readonly (readonly [number, number, number, number])[] = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

const FORMAT_NAMES: Record<string, string> = { 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'image/bmp': 'BMP' };

interface IHeader {
	readonly width: number;
	readonly height: number;
	readonly depth: number;
	readonly colorType: number;
	readonly interlaced: boolean;
}

function u32(bytes: Uint8Array, at: number): number {
	return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undoes the row filters of one (sub)image in place; returns the unfiltered rows without their filter bytes. */
function unfilter(data: Uint8Array, offset: number, rows: number, rowBytes: number, bpp: number): Uint8Array {
	const out = new Uint8Array(rows * rowBytes);
	for (let y = 0; y < rows; y++) {
		const at = offset + y * (rowBytes + 1);
		if (at + rowBytes >= data.length + 1) {
			throw new Error('The PNG image data is cut short.');
		}
		const filter = data[at];
		const row = y * rowBytes;
		const prior = row - rowBytes;
		for (let x = 0; x < rowBytes; x++) {
			const raw = data[at + 1 + x];
			const left = x >= bpp ? out[row + x - bpp] : 0;
			const up = y > 0 ? out[prior + x] : 0;
			const upLeft = y > 0 && x >= bpp ? out[prior + x - bpp] : 0;
			let value: number;
			switch (filter) {
				case 0: value = raw; break;
				case 1: value = raw + left; break;
				case 2: value = raw + up; break;
				case 3: value = raw + ((left + up) >> 1); break;
				case 4: value = raw + paeth(left, up, upLeft); break;
				default: throw new Error(`The PNG image has an unknown row filter (${filter}).`);
			}
			out[row + x] = value & 0xff;
		}
	}
	return out;
}

/** Reads sample `index` (0-based across the row) of `depth` bits from a row. */
function sample(rows: Uint8Array, rowStart: number, index: number, depth: number): number {
	if (depth === 8) {
		return rows[rowStart + index];
	}
	if (depth === 16) {
		return (rows[rowStart + index * 2] << 8) | rows[rowStart + index * 2 + 1];
	}
	const bit = index * depth;
	const byte = rows[rowStart + (bit >> 3)];
	return (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

export function decodePng(bytes: Uint8Array): IRgbaImage {
	if (bytes.length < 8 || SIGNATURE.some((value, i) => bytes[i] !== value)) {
		throw new Error('The file is not a PNG image.');
	}
	let header: IHeader | undefined;
	let palette: Uint8Array | undefined;
	let transparency: Uint8Array | undefined;
	const data: Uint8Array[] = [];
	for (let at = 8; at + 8 <= bytes.length;) {
		const length = u32(bytes, at);
		const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
		const body = bytes.subarray(at + 8, at + 8 + length);
		if (body.length < length) {
			throw new Error('The PNG image is cut short.');
		}
		if (type === 'IHDR') {
			header = { width: u32(body, 0), height: u32(body, 4), depth: body[8], colorType: body[9], interlaced: body[12] === 1 };
		} else if (type === 'PLTE') {
			palette = body;
		} else if (type === 'tRNS') {
			transparency = body;
		} else if (type === 'IDAT') {
			data.push(body);
		} else if (type === 'IEND') {
			break;
		}
		at += 12 + length;
	}
	if (!header || !data.length) {
		throw new Error('The PNG image has no header or no image data.');
	}
	const { width, height, depth, colorType } = header;
	const channels = CHANNELS[colorType];
	if (!channels || ![1, 2, 4, 8, 16].includes(depth) || width < 1 || height < 1) {
		throw new Error('The PNG image uses a colour type or bit depth that is not valid.');
	}
	if (colorType === 3 && !palette) {
		throw new Error('The PNG image has no palette.');
	}
	const inflated = new Uint8Array(inflateSync(Buffer.concat(data)));
	const bpp = Math.max(1, (channels * depth) >> 3);
	const max = (1 << depth) - 1;
	const scale = (value: number) => depth === 16 ? value >> 8 : depth === 8 ? value : Math.round(value * 255 / max);
	// tRNS for grey and RGB names one colour (in the image's own depth) that is fully transparent.
	const key = transparency && colorType === 0 ? [(transparency[0] << 8) | transparency[1]]
		: transparency && colorType === 2 ? [(transparency[0] << 8) | transparency[1], (transparency[2] << 8) | transparency[3], (transparency[4] << 8) | transparency[5]]
			: undefined;
	const out = new Uint8ClampedArray(width * height * 4);
	const put = (rows: Uint8Array, rowStart: number, column: number, target: number) => {
		const s = column * channels;
		let r: number, g: number, b: number, a = 255;
		switch (colorType) {
			case 0: {
				const v = sample(rows, rowStart, s, depth);
				r = g = b = scale(v);
				if (key && v === key[0]) { a = 0; }
				break;
			}
			case 2: {
				const vr = sample(rows, rowStart, s, depth), vg = sample(rows, rowStart, s + 1, depth), vb = sample(rows, rowStart, s + 2, depth);
				r = scale(vr); g = scale(vg); b = scale(vb);
				if (key && vr === key[0] && vg === key[1] && vb === key[2]) { a = 0; }
				break;
			}
			case 3: {
				const index = sample(rows, rowStart, s, depth);
				r = palette![index * 3] ?? 0; g = palette![index * 3 + 1] ?? 0; b = palette![index * 3 + 2] ?? 0;
				a = transparency && index < transparency.length ? transparency[index] : 255;
				break;
			}
			case 4:
				r = g = b = scale(sample(rows, rowStart, s, depth));
				a = scale(sample(rows, rowStart, s + 1, depth));
				break;
			default:
				r = scale(sample(rows, rowStart, s, depth)); g = scale(sample(rows, rowStart, s + 1, depth)); b = scale(sample(rows, rowStart, s + 2, depth));
				a = scale(sample(rows, rowStart, s + 3, depth));
		}
		out[target] = r; out[target + 1] = g; out[target + 2] = b; out[target + 3] = a;
	};
	const passes = header.interlaced ? ADAM7 : [[0, 0, 1, 1] as const];
	let offset = 0;
	for (const [x0, y0, dx, dy] of passes) {
		const columns = Math.ceil((width - x0) / dx);
		const rows = Math.ceil((height - y0) / dy);
		if (columns <= 0 || rows <= 0) {
			continue;
		}
		const rowBytes = Math.ceil(columns * channels * depth / 8);
		const pixels = unfilter(inflated, offset, rows, rowBytes, bpp);
		offset += rows * (rowBytes + 1);
		for (let y = 0; y < rows; y++) {
			for (let x = 0; x < columns; x++) {
				put(pixels, y * rowBytes, x, ((y0 + y * dy) * width + x0 + x * dx) * 4);
			}
		}
	}
	return { width, height, data: out };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(parts: readonly Uint8Array[]): number {
	let c = 0xffffffff;
	for (const part of parts) {
		for (let i = 0; i < part.length; i++) {
			c = CRC_TABLE[(c ^ part[i]) & 0xff] ^ (c >>> 8);
		}
	}
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + body.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, body.length);
	const name = new Uint8Array([...type].map(ch => ch.charCodeAt(0)));
	out.set(name, 4);
	out.set(body, 8);
	view.setUint32(8 + body.length, crc32([name, body]));
	return out;
}

/** RGBA to an 8-bit RGBA PNG, every row Paeth-filtered (good for screenshots and renders alike). */
export function encodePng(image: IRgbaImage): Uint8Array {
	const { width, height, data } = image;
	const stride = width * 4;
	const raw = new Uint8Array(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const at = y * (stride + 1);
		raw[at] = 4;
		const row = y * stride;
		for (let x = 0; x < stride; x++) {
			const left = x >= 4 ? data[row + x - 4] : 0;
			const up = y > 0 ? data[row - stride + x] : 0;
			const upLeft = y > 0 && x >= 4 ? data[row - stride + x - 4] : 0;
			raw[at + 1 + x] = (data[row + x] - paeth(left, up, upLeft)) & 0xff;
		}
	}
	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	header[8] = 8;
	header[9] = 6;
	const parts = [new Uint8Array(SIGNATURE), chunk('IHDR', header), chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 6 }))), chunk('IEND', new Uint8Array(0))];
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

export const nodeImageCodec: IImageCodecFallback = {
	decode(bytes, type) {
		if (type !== 'image/png') {
			const name = FORMAT_NAMES[type] ?? type;
			throw new Error(`This image is ${name}; the image tools in Volt's agent server read PNG only. Convert it to PNG first (macOS: sips -s format png in.jpg --out out.png; anywhere: ffmpeg -i in.jpg out.png), then read the PNG.`);
		}
		return decodePng(bytes);
	},
	encodePng,
};
