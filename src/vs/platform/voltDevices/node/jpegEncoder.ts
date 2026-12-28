/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IRawFrame } from '../common/deviceCommands.js';

// A baseline JPEG encoder (4:2:0, the standard tables) in plain JavaScript, for processes with no
// native one: the agent server runs as Node and has no `nativeImage`. A phone screen shrunk for
// the preview takes a few milliseconds.

/** Natural index of each coefficient in zigzag order. */
const ZIGZAG = [
	0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const LUMA_QUANT = [
	16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
	18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const CHROMA_QUANT = [
	17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

interface IHuffmanSpec {
	/** How many codes there are of each length, 1 to 16 bits. */
	readonly bits: readonly number[];
	readonly values: Uint8Array;
}

const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], pair => parseInt(pair, 16));

const DC_LUMA: IHuffmanSpec = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], values: hex('000102030405060708090a0b') };
const DC_CHROMA: IHuffmanSpec = { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], values: hex('000102030405060708090a0b') };
const AC_LUMA: IHuffmanSpec = {
	bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
	values: hex('01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a'
		+ '535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca'
		+ 'd2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa'),
};
const AC_CHROMA: IHuffmanSpec = {
	bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
	values: hex('0001020311040521310612415107617113223281081442' + '91a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a'
		+ '535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca'
		+ 'd2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa'),
};

/** Each symbol's code and its length, as `code << 5 | length`. */
function huffmanCodes(spec: IHuffmanSpec): Uint32Array {
	const table = new Uint32Array(256);
	let code = 0;
	let index = 0;
	for (let length = 1; length <= 16; length++) {
		for (let i = 0; i < spec.bits[length - 1]; i++) {
			table[spec.values[index++]] = code << 5 | length;
			code++;
		}
		code <<= 1;
	}
	return table;
}

const DC_LUMA_CODES = huffmanCodes(DC_LUMA);
const DC_CHROMA_CODES = huffmanCodes(DC_CHROMA);
const AC_LUMA_CODES = huffmanCodes(AC_LUMA);
const AC_CHROMA_CODES = huffmanCodes(AC_CHROMA);

/** `COSINES[u * 8 + x]`: the 1D DCT-II basis, scaled so two passes give the JPEG transform. */
const COSINES = (() => {
	const table = new Float32Array(64);
	for (let u = 0; u < 8; u++) {
		for (let x = 0; x < 8; x++) {
			table[u * 8 + x] = 0.5 * (u === 0 ? Math.SQRT1_2 : 1) * Math.cos((2 * x + 1) * u * Math.PI / 16);
		}
	}
	return table;
})();

/** The table for a quality of 1 to 100, in natural order (the usual libjpeg scaling). */
function quantTable(base: readonly number[], quality: number): Uint8Array {
	const scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
	return Uint8Array.from(base, value => Math.min(255, Math.max(1, Math.floor((value * scale + 50) / 100))));
}

/**
 * The frame as Y, Cb and Cr planes of `width` x `height`, each pixel the average of the source
 * pixels it covers (a box filter: nearest-neighbour makes text on a shrunk screen unreadable).
 */
function toPlanes(frame: IRawFrame, width: number, height: number): { y: Uint8Array; cb: Uint8Array; cr: Uint8Array } {
	const y = new Uint8Array(width * height);
	const cb = new Uint8Array(width * height);
	const cr = new Uint8Array(width * height);
	const { rgba } = frame;
	const xStarts = new Int32Array(width + 1);
	for (let x = 0; x <= width; x++) {
		xStarts[x] = Math.min(frame.width, Math.floor(x * frame.width / width));
	}
	for (let row = 0; row < height; row++) {
		const top = Math.min(frame.height - 1, Math.floor(row * frame.height / height));
		const bottom = Math.max(top + 1, Math.min(frame.height, Math.floor((row + 1) * frame.height / height)));
		for (let column = 0; column < width; column++) {
			const left = Math.min(frame.width - 1, xStarts[column]);
			const right = Math.max(left + 1, xStarts[column + 1]);
			let r = 0;
			let g = 0;
			let b = 0;
			for (let sy = top; sy < bottom; sy++) {
				let offset = (sy * frame.width + left) * 4;
				for (let sx = left; sx < right; sx++, offset += 4) {
					r += rgba[offset];
					g += rgba[offset + 1];
					b += rgba[offset + 2];
				}
			}
			const count = (bottom - top) * (right - left);
			r /= count;
			g /= count;
			b /= count;
			const at = row * width + column;
			// Uint8Array stores clamp nothing: these stay within 0..255 for inputs of 0..255.
			y[at] = 0.299 * r + 0.587 * g + 0.114 * b + 0.5;
			cb[at] = -0.168736 * r - 0.331264 * g + 0.5 * b + 128.5;
			cr[at] = 0.5 * r - 0.418688 * g - 0.081312 * b + 128.5;
		}
	}
	return { y, cb, cr };
}

function segment(marker: number, body: Uint8Array | readonly number[]): Buffer {
	const out = Buffer.alloc(4 + body.length);
	out[0] = 0xff;
	out[1] = marker;
	out.writeUInt16BE(body.length + 2, 2);
	out.set(body, 4);
	return out;
}

/**
 * The frame's RGBA pixels as a JPEG of `width` x `height` (shrunk with a box filter when smaller
 * than the frame). Alpha is ignored: a device's screen is opaque.
 */
export function encodeJpeg(frame: IRawFrame, width: number, height: number, quality = 82): Buffer {
	width = Math.max(1, Math.min(0xffff, Math.round(width)));
	height = Math.max(1, Math.min(0xffff, Math.round(height)));
	const planes = toPlanes(frame, width, height);
	const lumaQuant = quantTable(LUMA_QUANT, quality);
	const chromaQuant = quantTable(CHROMA_QUANT, quality);
	const lumaDivide = Float32Array.from(lumaQuant, value => 1 / value);
	const chromaDivide = Float32Array.from(chromaQuant, value => 1 / value);

	let out = new Uint8Array(Math.max(8192, width * height >> 1));
	let position = 0;
	let accumulator = 0;
	let pending = 0;
	const put = (code: number, length: number) => {
		accumulator = accumulator << length | code;
		pending += length;
		while (pending >= 8) {
			const byte = accumulator >>> pending - 8 & 0xff;
			out[position++] = byte;
			if (byte === 0xff) {
				out[position++] = 0;
			}
			pending -= 8;
		}
		accumulator &= (1 << pending) - 1;
	};

	const block = new Float32Array(64);
	const pass = new Float32Array(64);
	const quantized = new Int32Array(64);
	/** Transforms, quantizes and entropy-codes `block`; returns its DC value for the next block's difference. */
	const encodeBlock = (divide: Float32Array, dcCodes: Uint32Array, acCodes: Uint32Array, previousDc: number): number => {
		for (let row = 0; row < 8; row++) {
			for (let u = 0; u < 8; u++) {
				let sum = 0;
				for (let x = 0; x < 8; x++) {
					sum += block[row * 8 + x] * COSINES[u * 8 + x];
				}
				pass[row * 8 + u] = sum;
			}
		}
		for (let u = 0; u < 8; u++) {
			for (let v = 0; v < 8; v++) {
				let sum = 0;
				for (let row = 0; row < 8; row++) {
					sum += pass[row * 8 + u] * COSINES[v * 8 + row];
				}
				quantized[v * 8 + u] = Math.round(sum * divide[v * 8 + u]);
			}
		}
		const magnitude = (value: number, code: number) => {
			const absolute = value < 0 ? -value : value;
			const category = 32 - Math.clz32(absolute);
			put(code >>> 5, code & 31);
			if (category) {
				put(value < 0 ? value + (1 << category) - 1 : value, category);
			}
		};
		const dc = quantized[0];
		const difference = dc - previousDc;
		magnitude(difference, dcCodes[32 - Math.clz32(Math.abs(difference))]);
		let last = 63;
		while (last > 0 && quantized[ZIGZAG[last]] === 0) {
			last--;
		}
		let run = 0;
		for (let i = 1; i <= last; i++) {
			const value = quantized[ZIGZAG[i]];
			if (value === 0) {
				run++;
				continue;
			}
			while (run > 15) {
				put(acCodes[0xf0] >>> 5, acCodes[0xf0] & 31);
				run -= 16;
			}
			magnitude(value, acCodes[run << 4 | 32 - Math.clz32(Math.abs(value))]);
			run = 0;
		}
		if (last < 63) {
			put(acCodes[0] >>> 5, acCodes[0] & 31);
		}
		return dc;
	};

	let dcY = 0;
	let dcCb = 0;
	let dcCr = 0;
	const maxX = width - 1;
	const maxY = height - 1;
	/** A chroma block: each sample the average of 2 x 2 pixels (pixels past the edge repeat the edge). */
	const loadChroma = (plane: Uint8Array, left: number, top: number) => {
		for (let by = 0; by < 8; by++) {
			const row0 = Math.min(maxY, top + by * 2) * width;
			const row1 = Math.min(maxY, top + by * 2 + 1) * width;
			for (let bx = 0; bx < 8; bx++) {
				const x0 = Math.min(maxX, left + bx * 2);
				const x1 = Math.min(maxX, left + bx * 2 + 1);
				block[by * 8 + bx] = (plane[row0 + x0] + plane[row0 + x1] + plane[row1 + x0] + plane[row1 + x1]) / 4 - 128;
			}
		}
	};
	for (let top = 0; top < height; top += 16) {
		for (let left = 0; left < width; left += 16) {
			// Six blocks of at most 64 coefficients, each at most 27 bits with byte stuffing.
			if (position + 4096 > out.length) {
				const grown = new Uint8Array(out.length * 2 + 4096);
				grown.set(out.subarray(0, position));
				out = grown;
			}
			for (let part = 0; part < 4; part++) {
				const blockLeft = left + (part & 1) * 8;
				const blockTop = top + (part >> 1) * 8;
				for (let by = 0; by < 8; by++) {
					const row = Math.min(maxY, blockTop + by) * width;
					for (let bx = 0; bx < 8; bx++) {
						block[by * 8 + bx] = planes.y[row + Math.min(maxX, blockLeft + bx)] - 128;
					}
				}
				dcY = encodeBlock(lumaDivide, DC_LUMA_CODES, AC_LUMA_CODES, dcY);
			}
			loadChroma(planes.cb, left, top);
			dcCb = encodeBlock(chromaDivide, DC_CHROMA_CODES, AC_CHROMA_CODES, dcCb);
			loadChroma(planes.cr, left, top);
			dcCr = encodeBlock(chromaDivide, DC_CHROMA_CODES, AC_CHROMA_CODES, dcCr);
		}
	}
	// The last byte is filled with ones.
	if (pending) {
		put((1 << 8 - pending) - 1, 8 - pending);
	}

	const zigzagged = (table: Uint8Array) => ZIGZAG.map(index => table[index]);
	const huffman = (id: number, spec: IHuffmanSpec) => segment(0xc4, [id, ...spec.bits, ...spec.values]);
	return Buffer.concat([
		Buffer.from([0xff, 0xd8]),
		// JFIF 1.1, no density, no thumbnail.
		segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
		segment(0xdb, [0, ...zigzagged(lumaQuant)]),
		segment(0xdb, [1, ...zigzagged(chromaQuant)]),
		// Baseline, 8 bits, three components: Y at 2x2 sampling with table 0, Cb and Cr at 1x1 with table 1.
		segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
		huffman(0x00, DC_LUMA),
		huffman(0x10, AC_LUMA),
		huffman(0x01, DC_CHROMA),
		huffman(0x11, AC_CHROMA),
		segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]),
		out.subarray(0, position),
		Buffer.from([0xff, 0xd9]),
	]);
}
