/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// getvolt.dev/connect's own service worker (`/connect-sw.js`, scope `/connect`). It keeps the
// page and its files in the browser, so /connect opens at once, offline too, and is not fetched
// again and again. A new deploy installs beside the old one and waits: the page shows "Reload",
// which asks this worker to take over (`skip-waiting`). The workbench's files are the other
// worker's (`/machine/sw.js`); the control plane (`/p2p/api`) is never kept.

/* global __VOLT_SHELL_VERSION__, __VOLT_PRECACHE__ */
const VERSION = __VOLT_SHELL_VERSION__;
/** The page and the files it loads, with their built (hashed) names. */
const PRECACHE = __VOLT_PRECACHE__;
const CACHE = `volt-connect-${VERSION}`;
const PAGE = '/connect';

self.addEventListener('install', event => {
	event.waitUntil((async () => {
		const cache = await caches.open(CACHE);
		await cache.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' })));
		// A first install takes over at once; an update waits for the page to ask.
		if (!self.registration.active) {
			await self.skipWaiting();
		}
	})());
});

self.addEventListener('activate', event => {
	event.waitUntil((async () => {
		for (const name of await caches.keys()) {
			if (name.startsWith('volt-connect-') && name !== CACHE) {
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
		event.respondWith(caches.match(PAGE, { cacheName: CACHE }).then(hit => hit ?? fetch(request)));
		return;
	}
	if (PRECACHE.includes(url.pathname)) {
		event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then(hit => hit ?? fetch(request)));
	}
});
