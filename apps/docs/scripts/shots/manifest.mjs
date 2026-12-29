#!/usr/bin/env node
// Lists every docs screenshot under public/docs/shots with its pixel size, into
// src/lib/docShots.json. <Screenshot> reads it: it reserves the frame before the image loads, and a
// src that is not in the list renders nothing, so a page can name a shot before it is captured.
// Run after adding or replacing shots: node scripts/shots/manifest.mjs
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "public/docs/shots");

/** Width and height of a WebP or PNG file, read from its header. */
function size(file) {
  const b = readFileSync(file);
  if (b.toString("ascii", 1, 4) === "PNG")
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (
    b.toString("ascii", 0, 4) !== "RIFF" ||
    b.toString("ascii", 8, 12) !== "WEBP"
  )
    return null;
  const kind = b.toString("ascii", 12, 16);
  if (kind === "VP8 ")
    return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === "VP8L") {
    const n = b.readUInt32LE(21);
    return [(n & 0x3fff) + 1, ((n >> 14) & 0x3fff) + 1];
  }
  if (kind === "VP8X")
    return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  return null;
}

function walk(d) {
  return readdirSync(d).flatMap((name) => {
    const p = join(d, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const out = {};
for (const file of walk(dir).sort()) {
  if (!/\.(webp|png)$/.test(file)) continue;
  const s = size(file);
  if (s) out[`/${relative(join(root, "public"), file)}`] = s;
}
writeFileSync(
  join(root, "src/lib/docShots.json"),
  `${JSON.stringify(out, null, 2)}\n`,
);
console.log(`${Object.keys(out).length} docs screenshots`);
