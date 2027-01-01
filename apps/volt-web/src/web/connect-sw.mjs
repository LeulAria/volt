/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// getvolt.dev/connect's own service worker (`/connect-sw.js`, scope `/connect`). It keeps the
// page and its files in the browser, so /connect opens at once, without the network too, and is
// not fetched again and again. The workbench's files are the other worker's (`/machine/sw.js`);
// the control plane (`/p2p/api`) is never kept.
//
// A deploy is a new version of this file. It installs beside the old one:
//   - each file is named with the hash of its content (`__VOLT_PRECACHE__`). A file the old
//     version already keeps with that hash is copied, not downloaded; one the browser's HTTP cache
//     still has is confirmed with the site, not downloaded;
//   - what was downloaded is checked against that hash. A deploy that is only half out (this
//     worker new, a file still old) fails the install: the old version keeps serving, whole, and
//     the install is tried again at the next check. What was already fetched stays for it;
//   - installed, it waits. The page shows "Reload", which asks it to take over (`skip-waiting`):
//     a page in use is never switched under its user.

/* global __VOLT_SHELL_VERSION__, __VOLT_PRECACHE__ */
const VERSION = __VOLT_SHELL_VERSION__;
/** The page and the files it loads: their addresses and the SHA-256 of their content. @type {{ url: string, revision: string }[]} */
const PRECACHE = __VOLT_PRECACHE__;
const PREFIX = 'volt-connect-';
const CACHE = `${PREFIX}${VERSION}`;
const PAGE = '/connect';
/** Kept with each file: which content it is. */
const REVISION = 'x-volt-revision';
const KEPT = new Set(PRECACHE.map(entry => entry.url));

async function sha256Hex(/** @type {ArrayBuffer} */ bytes) {
	return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {Cache} cache @param {string[]} older @param {{ url: string, revision: string }} entry */
async function keep(cache, older, entry) {
	// Here already: an install that was interrupted got this far.
	if ((await cache.match(entry.url))?.headers.get(REVISION) === entry.revision) {
		return;
	}
	for (const name of older) {
		const had = await (await caches.open(name)).match(entry.url);
		if (had?.headers.get(REVISION) === entry.revision) {
			await cache.put(entry.url, had);
			return;
		}
	}
	// `no-cache`: the browser's own copy is used when the site confirms it, and fetched when not.
	const answer = await fetch(new Request(new URL(entry.url, self.location.origin).href, { cache: 'no-cache', credentials: 'same-origin' }));
	if (!answer.ok) {
		throw new Error(`${entry.url} answered ${answer.status}`);
	}
	const bytes = await answer.arrayBuffer();
	if (await sha256Hex(bytes) !== entry.revision) {
		throw new Error(`${entry.url} is not the file this version was built with`);
	}
	const headers = new Headers(answer.headers);
	headers.set(REVISION, entry.revision);
	headers.delete('content-encoding');
	headers.delete('content-length');
	await cache.put(entry.url, new Response(bytes, { status: 200, headers }));
}

self.addEventListener('install', event => {
	event.waitUntil((async () => {
		const older = (await caches.keys()).filter(name => name.startsWith(PREFIX) && name !== CACHE);
		const cache = await caches.open(CACHE);
		// Every file is tried before the install fails for one of them: what did arrive is kept, so
		// the next try fetches only what is still missing.
		const failed = (await Promise.allSettled(PRECACHE.map(entry => keep(cache, older, entry)))).find(result => result.status === 'rejected');
		if (failed) {
			throw failed.reason;
		}
		// A first install takes over at once; an update waits for the page to ask.
		if (!self.registration.active) {
			await self.skipWaiting();
		}
	})());
});

self.addEventListener('activate', event => {
	event.waitUntil((async () => {
		for (const name of await caches.keys()) {
			if (name.startsWith(PREFIX) && name !== CACHE) {
				await caches.delete(name);
			}
		}
		await self.clients.claim();
	})());
});

self.addEventListener('message', event => {
	if (event.data?.type === 'skip-waiting') {
		void self.skipWaiting();
	}
});

/** Nothing kept and no network: only before the first visit finished, or after the browser cleared this site. */
function noPage() {
	return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Volt</title><body style="font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh;background:#141414;color:#ddd"><main style="max-width:26rem;padding:2rem;text-align:center"><h1 style="font-size:1.2rem">Volt needs a connection to open</h1><p>This browser has no copy of Volt yet. Connect to the internet and open this page again.</p></main>', {
		status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
	});
}

self.addEventListener('fetch', event => {
	const request = event.request;
	if (request.method !== 'GET') {
		return;
	}
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) {
		return;
	}
	// The page itself, whatever its query and fragment: the kept copy, at once. A deploy reaches
	// the page through the worker update above, not through this answer.
	if (request.mode === 'navigate' && (url.pathname === PAGE || url.pathname === `${PAGE}/`)) {
		event.respondWith(caches.match(PAGE, { cacheName: CACHE }).then(hit => hit ?? fetch(request)).catch(noPage));
		return;
	}
	if (KEPT.has(url.pathname)) {
		event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then(hit => hit ?? fetch(request)));
	}
});
