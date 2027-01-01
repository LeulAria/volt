/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What getvolt.dev/connect costs to open the first time: the page's script and styles, as built
// for the site (`npm run build:site`, committed under apps/docs/public/connect). A launch after
// that takes them from the browser, so this is the price of a first visit and of each update.
// The budgets have room above today's sizes (170 KiB and 24 KiB); growing past them is a choice
// to make on purpose, here.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const site = new URL('../../docs/public/', import.meta.url);
const assets = new URL('connect/assets/', site);
const KiB = 1024;

test('the page\'s script and styles stay inside their budgets', () => {
	const files = readdirSync(assets);
	const scripts = files.filter(file => /^app-.*\.js$/.test(file));
	const styles = files.filter(file => /^styles-.*\.css$/.test(file));
	assert.equal(scripts.length, 1, 'one script (an older build\'s was left behind)');
	assert.equal(styles.length, 1, 'one stylesheet');
	assert.ok(statSync(new URL(scripts[0], assets)).size <= 200 * KiB, `the script is ${Math.round(statSync(new URL(scripts[0], assets)).size / KiB)} KiB`);
	assert.ok(statSync(new URL(styles[0], assets)).size <= 32 * KiB, `the styles are ${Math.round(statSync(new URL(styles[0], assets)).size / KiB)} KiB`);
});

test('the workers stay small: they start before anything else does', () => {
	assert.ok(statSync(new URL('machine/sw.js', site)).size <= 24 * KiB);
	assert.ok(statSync(new URL('connect-sw.js', site)).size <= 6 * KiB);
});

test('the built page loads exactly the files its worker keeps', () => {
	const page = readFileSync(new URL('connect/index.html', site), 'utf8');
	const worker = readFileSync(new URL('connect-sw.js', site), 'utf8');
	for (const file of readdirSync(assets)) {
		assert.ok(page.includes(`/connect/assets/${file}`), `${file} is loaded by the page`);
		assert.ok(worker.includes(`/connect/assets/${file}`), `${file} is kept by the worker`);
	}
	assert.ok(worker.includes('/connect/manifest.webmanifest'));
});

test('the manifest makes an installable app of the page', () => {
	const manifest = JSON.parse(readFileSync(new URL('connect/manifest.webmanifest', site), 'utf8'));
	assert.equal(manifest.start_url, '/connect');
	assert.equal(manifest.id, '/connect');
	assert.equal(manifest.display, 'standalone');
	for (const size of ['192x192', '512x512']) {
		const icon = manifest.icons.find(entry => entry.sizes === size && entry.type === 'image/png');
		assert.ok(icon, `a ${size} PNG icon`);
		assert.ok(statSync(new URL(icon.src.replace(/^\//, ''), site)).size > 0, `${icon.src} is there`);
	}
	assert.ok(manifest.icons.some(entry => entry.purpose === 'maskable'));
});
