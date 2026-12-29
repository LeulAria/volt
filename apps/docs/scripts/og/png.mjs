/**
 * A small PNG writer for opaque images: RGB, each row stored as its difference from the one above.
 * Run-length matching suits smooth gradients: as small as zlib's default here, and far faster.
 */

import { constants, crc32, deflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const BPP = 3;
const UP = 2;

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

/** `rgb`: width × height × 3 bytes. */
export function encodePng(rgb, width, height) {
  const stride = width * BPP;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const target = y * (stride + 1);
    raw[target] = UP;
    for (let x = 0; x < stride; x++) {
      raw[target + 1 + x] = rgb[row + x] - (y > 0 ? rgb[row + x - stride] : 0);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { strategy: constants.Z_RLE })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
