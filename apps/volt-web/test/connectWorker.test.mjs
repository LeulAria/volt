/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// getvolt.dev/connect's own service worker (src/web/connect-sw.mjs), run as it is in a small
// browser (workerSupport.mjs): what an install and an update download, what happens when a deploy
// is only half out, and what the page gets without a network.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { FakeCacheStorage, ORIGIN, startWorker } from './workerSupport.mjs';

const sha256 = text => createHash('sha256').update(text).digest('hex');

/** The site, as far as the worker can tell: files by path, and every request it got. */
function site(files) {
	const state = { files: new Map(Object.entries(files)), requests: [], online: true };
	state.fetch = async input => {
		const url = new URL(typeof input === 'string' ? input : input.url, ORIGIN);
		if (!state.online) {
			throw new TypeError('Failed to fetch');
		}
		state.requests.push(url.pathname);
		const body = state.files.get(url.pathname);
		return body === undefined
			? new Response('Not found', { status: 404 })
			: new Response(body, { status: 200, headers: { 'Content-Type': url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html' } });
	};
	return state;
}

/** A deploy: its files, and the worker built for them (its list names each file's content). */
function deploy(files) {
	const precache = Object.entries(files).map(([url, body]) => ({ url, revision: sha256(body) }));
	return { files, precache, version: sha256(JSON.stringify(precache)).slice(0, 12) };
}

const start = (storage, built, fetch, active = false) => startWorker('connect-sw.mjs', storage, {
	active, fetch, define: { __VOLT_SHELL_VERSION__: built.version, __VOLT_PRECACHE__: built.precache },
});

const V1 = deploy({ '/connect': '<html>v1</html>', '/connect/assets/app-AAAA.js': 'console.log(1)', '/connect/assets/styles-AAAA.css': 'body{}', '/connect/favicon.svg': '<svg/>' });
// The script changed; the page names it, so the page changed too. Styles and the icon did not.
const V2 = deploy({ '/connect': '<html>v2</html>', '/connect/assets/app-BBBB.js': 'console.log(2)', '/connect/assets/styles-AAAA.css': 'body{}', '/connect/favicon.svg': '<svg/>' });

test('a first install keeps the page and its files, and takes over at once', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	const worker = await start(storage, V1, web.fetch);
	assert.equal(await worker.install(), true);
	assert.deepEqual(web.requests.sort(), Object.keys(V1.files).sort());
	assert.deepEqual(storage.urls(`volt-connect-${V1.version}`), Object.keys(V1.files).sort());
	assert.equal(worker.scope.skippedWaiting, true);
	worker.stop();
});

test('the page opens from the browser\'s copy: no network, and no request when there is one', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	const worker = await start(storage, V1, web.fetch);
	await worker.install();
	await worker.activate();
	web.requests.length = 0;

	for (const online of [true, false]) {
		web.online = online;
		const page = await worker.fetch('/connect?auth=1#d=abc', { navigate: true });
		assert.equal(await page.response.text(), '<html>v1</html>');
		const script = await worker.fetch('/connect/assets/app-AAAA.js');
		assert.equal(await script.response.text(), 'console.log(1)');
	}
	assert.deepEqual(web.requests, []);
	worker.stop();
});

test('an update downloads only what changed, checks it, and waits for the page to ask', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	const first = await start(storage, V1, web.fetch);
	await first.install();
	await first.activate();
	first.stop();

	web.files = new Map(Object.entries(V2.files));
	web.requests.length = 0;
	const next = await start(storage, V2, web.fetch, true);
	assert.equal(await next.install(), true);
	assert.deepEqual(web.requests.sort(), ['/connect', '/connect/assets/app-BBBB.js'], 'the styles and the icon were copied, not downloaded');
	assert.equal(next.scope.skippedWaiting, false, 'a page in use is not switched under its user');
	// Both versions are whole, side by side, until the new one takes over.
	assert.deepEqual(storage.urls(`volt-connect-${V1.version}`), Object.keys(V1.files).sort());
	assert.deepEqual(storage.urls(`volt-connect-${V2.version}`), Object.keys(V2.files).sort());

	await next.message({ type: 'skip-waiting' }, undefined, { reply: false });
	assert.equal(next.scope.skippedWaiting, true);
	await next.activate();
	assert.deepEqual([...storage.caches.keys()], [`volt-connect-${V2.version}`]);
	const page = await next.fetch('/connect', { navigate: true });
	assert.equal(await page.response.text(), '<html>v2</html>');
	next.stop();
});

test('a deploy that is only half out fails the install: the old version stays whole, and the update resumes', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	const first = await start(storage, V1, web.fetch);
	await first.install();
	await first.activate();

	// The new worker is out, the new script too, but the page is still the old one.
	web.files = new Map(Object.entries({ ...V2.files, '/connect': V1.files['/connect'] }));
	const next = await start(storage, V2, web.fetch, true);
	assert.equal(await next.install(), false);
	assert.deepEqual(storage.urls(`volt-connect-${V1.version}`), Object.keys(V1.files).sort(), 'the version in use is untouched');
	assert.equal(await (await storage.open(`volt-connect-${V2.version}`)).match('/connect'), undefined, 'a file that is not the one it was built with is not kept');

	// The deploy finished: the next try fetches only what is still missing.
	web.files = new Map(Object.entries(V2.files));
	web.requests.length = 0;
	const retry = await start(storage, V2, web.fetch, true);
	assert.equal(await retry.install(), true);
	assert.deepEqual(web.requests, ['/connect']);
	retry.stop();
});

test('an install with no network fails and leaves nothing half done for the page', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	web.online = false;
	const worker = await start(storage, V1, web.fetch);
	assert.equal(await worker.install(), false);
	// Nothing is kept and there is no network: the page is told so, plainly.
	const page = await worker.fetch('/connect', { navigate: true });
	assert.equal(page.response.status, 503);
	assert.match(await page.response.text(), /needs a connection/);
	worker.stop();
});

test('only the page\'s own files are answered: the control plane, writes and other sites are not', async () => {
	const storage = new FakeCacheStorage();
	const web = site(V1.files);
	const worker = await start(storage, V1, web.fetch);
	await worker.install();
	assert.equal((await worker.fetch('/p2p/api/auth/session')).response, undefined);
	assert.equal((await worker.fetch('/connect/assets/app-AAAA.js', { method: 'POST' })).response, undefined);
	assert.equal((await worker.fetch('/account', { navigate: true })).response, undefined);
	assert.equal((await worker.fetch('https://example.com/connect', { navigate: true })).response, undefined);
	worker.stop();
});

test('taking over clears older versions of the page and nothing else', async () => {
	const storage = new FakeCacheStorage();
	await (await storage.open('volt-connect-000000000000')).put('/connect', new Response('old'));
	await (await storage.open('volt-wb-w1a2b3c-dev-0.0.9')).put('/machine/w1a2b3c/code/', new Response('the workbench worker keeps this'));
	const web = site(V1.files);
	const worker = await start(storage, V1, web.fetch);
	await worker.install();
	await worker.activate();
	assert.deepEqual([...storage.caches.keys()].sort(), [`volt-connect-${V1.version}`, 'volt-wb-w1a2b3c-dev-0.0.9']);
	worker.stop();
});
