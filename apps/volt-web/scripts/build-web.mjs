/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Builds the browser client into dist/web: one script and one stylesheet with hashed names (the
// page's Content-Security-Policy allows no inline code), and the document that loads them.

import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const out = join(root, 'dist', 'web');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });

const result = await build({
	entryPoints: { app: join(root, 'src', 'web', 'main.ts'), styles: join(root, 'src', 'web', 'styles.css') },
	bundle: true,
	format: 'esm',
	target: ['es2022', 'chrome110', 'safari16', 'firefox115'],
	outdir: join(out, 'assets'),
	entryNames: '[name]-[hash]',
	minify: process.argv.includes('--minify'),
	sourcemap: process.argv.includes('--sourcemap') ? 'linked' : false,
	metafile: true,
	logLevel: 'warning',
	define: { 'process.env.NODE_ENV': '"production"' },
});

const files = Object.keys(result.metafile.outputs).map(file => basename(file));
const script = files.find(file => /^app-.*\.js$/.test(file));
const styles = files.find(file => /^styles-.*\.css$/.test(file));
const html = readFileSync(join(root, 'src', 'web', 'index.html'), 'utf8').replace('%SCRIPT%', `/assets/${script}`).replace('%STYLES%', `/assets/${styles}`);
writeFileSync(join(out, 'index.html'), html);
for (const file of readdirSync(join(root, 'src', 'web', 'public'))) {
	copyFileSync(join(root, 'src', 'web', 'public', file), join(out, file));
}
const bytes = Object.entries(result.metafile.outputs).map(([file, info]) => `${basename(file)} ${(info.bytes / 1024).toFixed(1)} KiB`).join(', ');
console.log(`[volt-web] built dist/web: ${bytes}`);
