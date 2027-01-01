/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The workbench's service worker (`/machine/sw.js`, scope `/machine/`). Every request under
// `/machine/w<6 hex>/` (the page, its scripts, its resources, navigations) is answered by the
// getvolt.dev page that holds the peer connection to that computer: the request goes to it over a
// MessageChannel, it sends it through the connection, and the answer streams back. Nothing under
// a machine's path ever reaches the site. The worker holds no secret: the device's token stays in
// the host page, which adds it.
//
//   host   -> worker   { type: 'volt-machine-host', machine }  + a port: "I hold this machine"
//   worker -> host     { type: 'fetch', method, path, headers, body, document, patient } + a port per request
//   host   -> request  accepted | head { status, statusText, headers } | chunk { data } | end | error { message }
//   request-> host     pull | cancel
//   worker -> windows  { type: 'volt-machine-need-host', machine }    (after the worker restarted)
//
// What it keeps (client/machine.mjs, "The workbench, kept in the browser"): the workbench's page
// and its static files, one generation per computer and Volt build. A kept page is served at once,
// before the connection is up, and the computer is asked for the page as it is now behind it:
//
//   page   -> worker   { type: 'volt-machine-kept', machine } + a port    -> { page, build }
//   page   -> worker   { type: 'volt-machine-stats', machine } + a port   -> { kept, link, ... }
//   page   -> worker   { type: 'volt-forget', what: 'pages' | 'all' } + a port -> { ok }
//   worker -> windows  { type: 'volt-machine-update', machine, reason }   reason: build | page | files | gone
//   worker -> windows  { type: 'volt-storage-full' }                      the browser took no more

import { buildIdOf, CACHE_PREFIX, cacheableRequest, cacheMachine, cacheName, isHtml, isWorkbenchPage, MACHINE_ID, machineRequest, META_CACHE, pageSignature, refusedByComputer, rootTarget, STATIC_CHECK_BATCH, STATIC_CHECK_PATH, staticSegment, WORKBENCH_PATH, workbenchUrl } from '../../client/machine.mjs';

const ACCEPT_TIMEOUT_MS = 4_000;
/** A host page that is still open but busy (it shares its thread with the workbench it loads) is waited for this long. */
const ACCEPT_PATIENCE_MS = 45_000;
const HOST_WAIT_MS = 10_000;
/** A dev build's changed files are fetched this many at a time. */
const REFETCH_CONCURRENCY = 8;
/** Old generations are cleared this long after a page was served (the page it replaced is gone by then). */
const COLLECT_AFTER_MS = 20_000;
/** The computer is not asked for its page more often than this. */
const REFRESH_EVERY_MS = 5_000;

/** The host page's port and window, by machine. @type {Map<string, { port: MessagePort, client: string | undefined }>} */
const hosts = new Map();
/** Requests waiting for a host. @type {Map<string, Set<(host: { port: MessagePort, client: string | undefined } | undefined) => void>>} */
const waiting = new Map();

// A first install takes over at once. A newer version waits: the page offers Reload, and asks for it.
self.addEventListener('install', () => {
	if (!self.registration.active) {
		void self.skipWaiting();
	}
});
self.addEventListener('activate', event => {
	event.waitUntil((async () => {
		await dropOrphans().catch(() => undefined);
		await self.clients.claim();
	})());
});

self.addEventListener('message', event => {
	const data = event.data;
	const reply = event.ports[0];
	switch (data?.type) {
		case 'skip-waiting':
			void self.skipWaiting();
			return;
		case 'volt-machine-host':
			if (MACHINE_ID.test(String(data.machine)) && reply) {
				const host = { port: reply, client: event.source && 'id' in event.source ? event.source.id : undefined };
				hosts.set(data.machine, host);
				reply.postMessage({ type: 'ack' });
				for (const resolve of waiting.get(data.machine) ?? []) {
					resolve(host);
				}
				waiting.delete(data.machine);
			}
			return;
		case 'volt-machine-kept':
			if (MACHINE_ID.test(String(data.machine)) && reply) {
				event.waitUntil(keptPage(data.machine).then(kept => reply.postMessage(kept), () => reply.postMessage({ page: false })));
			}
			return;
		case 'volt-machine-stats':
			reply?.postMessage(statsOf(String(data.machine)));
			return;
		case 'volt-forget':
			if (reply) {
				event.waitUntil(forget(data.what === 'all' ? 'all' : 'pages').then(() => reply.postMessage({ ok: true }), () => reply.postMessage({ ok: false })));
			}
			return;
	}
});

self.addEventListener('fetch', event => {
	const request = event.request;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) {
		return;
	}
	const target = machineRequest(url.pathname, url.search);
	if (!target) {
		// A page of a machine asking for a path at the site's root (`/code/…`, `/api/…`, or a
		// previewed app's `/assets/…`): it means the machine's, so it goes there.
		if (!url.pathname.startsWith('/machine/') && event.clientId) {
			event.respondWith(rootRequest(event, url));
		}
		// `/machine/sw.js`, `/machine/ws-shim.js` and anything else of the site's own.
		return;
	}
	if (request.method === 'GET' && isWorkbenchPage(target.path) && isDocument(request)) {
		event.respondWith(page(event, target.machine, target.path));
	} else if (cacheableRequest(request.method, target.path, request.headers)) {
		event.respondWith(staticFile(event, target.machine, target.path));
	} else {
		event.respondWith(forward(request, target.machine, target.path));
	}
});

/** @param {Request} request */
function isDocument(request) {
	return request.mode === 'navigate' || request.destination === 'document' || request.destination === 'iframe';
}

/**
 * A request at the site's root from one of a machine's pages. The workbench addresses some of the
 * computer's routes from the root (`/api/workbench/session`, `/code/device-stream/…`), and a page
 * previewed through the computer's proxy (`/proxy/<port>/`) loads its own files from the root
 * (`/assets/index.js`, `/@vite/client`). Both mean the computer: the request goes under the
 * machine's path (or the previewed page's port). Anything else is the site's.
 * @param {FetchEvent} event @param {URL} url
 */
async function rootRequest(event, url) {
	const client = await self.clients.get(event.clientId).catch(() => undefined);
	const where = client ? rootTarget(new URL(client.url).pathname, url.pathname) : undefined;
	if (!where) {
		return fetch(event.request);
	}
	const target = machineRequest(`${where}${url.pathname}`, url.search);
	return target ? forward(event.request, target.machine, target.path) : fetch(event.request);
}

//#region What is kept: generations

/**
 * A computer's current generation: its Volt build and what its page looked like when it was kept.
 * @typedef {{ build: import('../../client/machine.mjs').IBuild, signature: string, savedAt: number }} IMeta
 */

/** Read once from the browser, then held. @type {Map<string, Promise<IMeta | undefined>>} */
const metas = new Map();
/** Opened caches, by name: opening one asks the browser each time. @type {Map<string, Promise<Cache>>} */
const opened = new Map();
/** Which generation each open workbench page was served from, by client id. @type {Map<string, string>} */
const servedTo = new Map();
/** What this worker did for a machine since it started (`keptMs`: time spent answering from the browser's copy). @type {Map<string, { kept: number, keptMs: number, link: number, stored: number, pageKept: boolean, refreshed: boolean }>} */
const stats = new Map();
let storageFullTold = false;

const metaKey = (/** @type {string} */ machine) => `${self.location.origin}/machine/__meta/${machine}`;
const pageKey = (/** @type {string} */ machine) => `${self.location.origin}${workbenchUrl(machine)}`;

function statsOf(/** @type {string} */ machine) {
	let known = stats.get(machine);
	if (!known) {
		stats.set(machine, known = { kept: 0, keptMs: 0, link: 0, stored: 0, pageKept: false, refreshed: false });
	}
	return known;
}

/** @param {string} machine @returns {Promise<IMeta | undefined>} */
function metaOf(machine) {
	let known = metas.get(machine);
	if (!known) {
		known = (async () => {
			try {
				const saved = await (await caches.open(META_CACHE)).match(metaKey(machine));
				const meta = saved ? await saved.json() : undefined;
				return meta?.build?.id && meta.build.segment ? meta : undefined;
			} catch {
				return undefined;
			}
		})();
		metas.set(machine, known);
	}
	return known;
}

/** @param {string} machine @param {IMeta} meta */
async function writeMeta(machine, meta) {
	metas.set(machine, Promise.resolve(meta));
	try {
		await (await caches.open(META_CACHE)).put(metaKey(machine), new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
	} catch {
		// The browser took no more: known until this worker stops, found out again after.
	}
}

/** @param {string} machine @param {string} buildId @returns {Promise<Cache>} */
function generation(machine, buildId) {
	const name = cacheName(machine, buildId);
	let cache = opened.get(name);
	if (!cache) {
		cache = caches.open(name);
		opened.set(name, cache);
		cache.catch(() => opened.delete(name));
	}
	return cache;
}

async function dropCache(/** @type {string} */ name) {
	opened.delete(name);
	await caches.delete(name);
}

/** Whether a launch can start from what is kept. @param {string} machine */
async function keptPage(machine) {
	const meta = await metaOf(machine);
	if (!meta) {
		return { page: false };
	}
	const kept = await (await generation(machine, meta.build.id)).match(pageKey(machine));
	return { page: !!kept, build: meta.build };
}

/** Generations no computer is on: what an interrupted update or an older version of this worker left. */
async function dropOrphans() {
	for (const name of await caches.keys()) {
		const machine = cacheMachine(name);
		if (machine && name !== cacheName(machine, (await metaOf(machine))?.build.id ?? '')) {
			await dropCache(name);
		}
	}
}

/**
 * Sign-out forgets the pages (they carry the computer's settings and its connection token); the
 * program files stay, so signing in again downloads nothing. "Clear kept files" forgets all of it.
 * @param {'pages' | 'all'} what
 */
async function forget(what) {
	for (const name of await caches.keys()) {
		const machine = cacheMachine(name);
		if (!machine) {
			continue;
		}
		if (what === 'all') {
			await dropCache(name);
		} else {
			await (await caches.open(name)).delete(pageKey(machine));
		}
	}
	if (what === 'all') {
		await caches.delete(META_CACHE);
		metas.clear();
		stats.clear();
	}
}

//#endregion

//#region The workbench's page

/**
 * The workbench's page. Kept: served at once, and the computer is asked for the page as it is now
 * behind it. Not kept: through the computer, and kept for next time.
 * @param {FetchEvent} event @param {string} machine @param {string} path
 */
async function page(event, machine, path) {
	const meta = await metaOf(machine);
	if (meta) {
		const kept = await (await generation(machine, meta.build.id)).match(pageKey(machine)).catch(() => undefined);
		if (kept) {
			statsOf(machine).pageKept = true;
			servedTo.set(event.resultingClientId || event.clientId, meta.build.id);
			event.waitUntil(refresh(machine, meta));
			collectLater(machine);
			return kept;
		}
	}
	const answer = await forward(event.request, machine, path);
	if (answer.status !== 200 || !isHtml(answer.headers.get('content-type'))) {
		return answer;
	}
	const text = await answer.clone().text().catch(() => undefined);
	const build = text ? buildIdOf(text) : undefined;
	if (!text || !build) {
		return answer;
	}
	// Known at once: the page's files are asked for next, and belong to this generation.
	const next = { build, signature: '', savedAt: Date.now() };
	metas.set(machine, Promise.resolve(next));
	statsOf(machine).pageKept = false;
	statsOf(machine).refreshed = true;
	servedTo.set(event.resultingClientId || event.clientId, build.id);
	event.waitUntil(keepPage(machine, next, text, answer.headers).then(() => collectLater(machine)));
	return answer;
}

/** @param {string} machine @param {IMeta} meta @param {string} text @param {Headers} headers */
async function keepPage(machine, meta, text, headers) {
	meta.signature = await pageSignature(text);
	const kept = new Headers(headers);
	kept.delete('content-length');
	// The page first: a generation is only named once its page is there.
	if (!await store(await generation(machine, meta.build.id), pageKey(machine), text, kept, machine)) {
		return false;
	}
	await writeMeta(machine, meta);
	return true;
}

/** One at a time per machine. @type {Map<string, Promise<void>>} */
const refreshing = new Map();
/** When each machine's page was last asked for, by this worker. @type {Map<string, number>} */
const refreshedAt = new Map();

/** @param {string} machine @param {IMeta} served */
function refresh(machine, served) {
	let running = refreshing.get(machine);
	// A page loaded again moments after the computer was asked (the page restarts a workbench for
	// what the answer said) does not ask again: the answer is the one it restarted for.
	if (!running && Date.now() - (refreshedAt.get(machine) ?? 0) < REFRESH_EVERY_MS) {
		return Promise.resolve();
	}
	if (!running) {
		running = refreshNow(machine, served).catch(() => undefined).finally(() => {
			refreshing.delete(machine);
			collectLater(machine);
		});
		refreshing.set(machine, running);
	}
	return running;
}

/**
 * The computer's page as it is now, once the connection is up. Another build: a new generation,
 * beside the one the open page runs on. The same build with another page (its settings changed)
 * or, for a dev build, changed files: kept, and the page is told. The page decides what to do
 * with it (restart a workbench that is still loading, offer "Reload" to one in use).
 * @param {string} machine @param {IMeta} served
 */
async function refreshNow(machine, served) {
	const url = pageKey(machine);
	const answer = await forward(new Request(url, { headers: { Accept: 'text/html' } }), machine, WORKBENCH_PATH, { document: true, patient: true });
	if (refusedByComputer(answer.status)) {
		// The computer's own "no" (this browser is signed out of it): the kept page must not stand in for it.
		await answer.body?.cancel().catch(() => undefined);
		await (await generation(machine, served.build.id)).delete(url);
		tell(machine, 'gone');
		return;
	}
	if (answer.status !== 200 || !isHtml(answer.headers.get('content-type'))) {
		// The link did not answer: that says nothing about the page.
		await answer.body?.cancel().catch(() => undefined);
		return;
	}
	const text = await answer.text();
	const build = buildIdOf(text);
	if (!build) {
		return;
	}
	statsOf(machine).refreshed = true;
	refreshedAt.set(machine, Date.now());
	if (build.id !== served.build.id) {
		if (await keepPage(machine, { build, signature: '', savedAt: Date.now() }, text, answer.headers)) {
			tell(machine, 'build');
		}
		return;
	}
	let reason;
	if (await pageSignature(text) !== served.signature) {
		if (await keepPage(machine, { build, signature: '', savedAt: Date.now() }, text, answer.headers)) {
			reason = 'page';
		}
	}
	if (!build.immutable && await checkFiles(machine, build)) {
		reason ??= 'files';
	}
	if (reason) {
		tell(machine, reason);
	}
}

/** @param {string} machine @param {'build' | 'page' | 'files' | 'gone'} reason */
function tell(machine, reason) {
	void self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
		for (const client of windows) {
			client.postMessage({ type: 'volt-machine-update', machine, reason });
		}
	});
}

//#endregion

//#region The workbench's files

/**
 * A static file: from the browser when it is kept (no trip over the connection at all), else
 * through the computer, and kept once it arrived whole.
 * @param {FetchEvent} event @param {string} machine @param {string} path
 */
async function staticFile(event, machine, path) {
	const request = event.request;
	const began = performance.now();
	const meta = await metaOf(machine);
	if (!meta) {
		return forward(request, machine, path);
	}
	const counts = statsOf(machine);
	// A file is one file whatever is asked after its name (the extension host's frame adds a random
	// id to its own): kept once, under its path.
	const key = request.url.split(/[?#]/)[0];
	if (staticSegment(path) !== meta.build.segment) {
		// A page of another build is still open (the computer was updated under it): its own files,
		// while they are still here. What the computer answers now is another build's, and is not kept.
		return await otherGeneration(machine, meta, key) ?? forward(request, machine, path);
	}
	const cache = await generation(machine, meta.build.id);
	const hit = await cache.match(key).catch(() => undefined);
	if (hit) {
		counts.kept++;
		counts.keptMs += performance.now() - began;
		return hit;
	}
	counts.link++;
	const answer = await forward(request, machine, path);
	if (storable(answer)) {
		event.waitUntil(commit(cache, key, answer.clone(), machine));
	}
	return answer;
}

/** @param {string} machine @param {IMeta} meta @param {string} url */
async function otherGeneration(machine, meta, url) {
	const current = cacheName(machine, meta.build.id);
	for (const name of await caches.keys()) {
		if (name !== current && cacheMachine(name) === machine) {
			const hit = await (await caches.open(name)).match(url);
			if (hit) {
				return hit;
			}
		}
	}
	return undefined;
}

/** @param {Response} answer */
function storable(answer) {
	return answer.status === 200 && !answer.headers.get('content-range') && !/\bno-store\b/i.test(answer.headers.get('cache-control') ?? '');
}

/**
 * Keeps an answer only once all of it is here: a file cut short by a dropped connection is not
 * kept (the body then fails, or is shorter than the computer said).
 * @param {Cache} cache @param {string} url @param {Response} answer @param {string} machine
 */
async function commit(cache, url, answer, machine) {
	let body;
	try {
		body = await answer.arrayBuffer();
	} catch {
		return false;
	}
	const declared = answer.headers.get('content-length');
	if (declared !== null && Number(declared) !== body.byteLength) {
		return false;
	}
	if (await store(cache, url, body, new Headers(answer.headers), machine)) {
		statsOf(machine).stored++;
		return true;
	}
	return false;
}

/**
 * Writes one entry. When the browser has no room, what other computers and older builds left is
 * cleared and the write is tried once more; after that the file is simply not kept.
 * @param {Cache} cache @param {string} key @param {ArrayBuffer | string} body @param {Headers} headers @param {string} machine
 */
async function store(cache, key, body, headers, machine) {
	for (const again of [false, true]) {
		try {
			await cache.put(key, new Response(body, { status: 200, headers }));
			return true;
		} catch (err) {
			const full = err && typeof err === 'object' && 'name' in err && err.name === 'QuotaExceededError';
			if (!full) {
				return false;
			}
			if (again || !await makeRoom(machine)) {
				if (!storageFullTold) {
					storageFullTold = true;
					void self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => windows.forEach(client => client.postMessage({ type: 'volt-storage-full' })));
				}
				return false;
			}
		}
	}
	return false;
}

/** Clears every generation but this computer's current one. True when something went. @param {string} machine */
async function makeRoom(machine) {
	const keep = cacheName(machine, (await metaOf(machine))?.build.id ?? '');
	let freed = false;
	for (const name of await caches.keys()) {
		if (cacheMachine(name) && name !== keep) {
			await dropCache(name);
			freed = true;
		}
	}
	return freed;
}

/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const collecting = new Map();

/** Older generations of a computer go once no open page runs on them. @param {string} machine */
function collectLater(machine) {
	clearTimeout(collecting.get(machine));
	collecting.set(machine, setTimeout(() => {
		collecting.delete(machine);
		void collect(machine).catch(() => undefined);
	}, COLLECT_AFTER_MS));
}

async function collect(/** @type {string} */ machine) {
	const meta = await metaOf(machine);
	if (!meta) {
		return;
	}
	const inUse = new Set([meta.build.id]);
	const open = new Set();
	for (const client of await self.clients.matchAll({ type: 'window' })) {
		const target = machineRequest(new URL(client.url).pathname);
		if (target?.machine !== machine || !isWorkbenchPage(target.path)) {
			continue;
		}
		open.add(client.id);
		const build = servedTo.get(client.id);
		if (!build) {
			// A page from before this worker restarted: which build it runs is not known, so nothing goes yet.
			return;
		}
		inUse.add(build);
	}
	for (const id of [...servedTo.keys()]) {
		if (!open.has(id)) {
			servedTo.delete(id);
		}
	}
	for (const name of await caches.keys()) {
		if (cacheMachine(name) === machine && ![...inUse].some(build => name === cacheName(machine, build))) {
			await dropCache(name);
		}
	}
}

//#endregion

//#region A dev build's files, which change in place

/**
 * Asks the computer which of a dev build's kept files changed: one request names them all with
 * what was kept (their ETags), and only the changed ones are fetched again. True when any did.
 * @param {string} machine @param {import('../../client/machine.mjs').IBuild} build
 */
async function checkFiles(machine, build) {
	const cache = await generation(machine, build.id);
	const base = `/code/${build.segment}/static/`;
	const prefix = `${self.location.origin}/machine/${machine}${base}`;
	const urls = (await cache.keys()).map(request => request.url).filter(url => url.startsWith(prefix));
	/** @type {[string, string][]} */
	const kept = [];
	for (let at = 0; at < urls.length; at += 200) {
		await Promise.all(urls.slice(at, at + 200).map(async url => {
			const hit = await cache.match(url);
			if (hit) {
				kept.push([url.slice(prefix.length), hit.headers.get('etag') ?? '']);
			}
		}));
	}
	let changed = 0;
	for (let at = 0; at < kept.length; at += STATIC_CHECK_BATCH) {
		const files = kept.slice(at, at + STATIC_CHECK_BATCH);
		const answer = await forward(new Request(`${self.location.origin}/machine/${machine}${STATIC_CHECK_PATH}`, {
			method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ segment: build.segment, files }),
		}), machine, STATIC_CHECK_PATH, { patient: true });
		if (answer.status === 404 || answer.status === 405) {
			// A Volt from before it could say: each file is asked after on its own.
			await answer.body?.cancel().catch(() => undefined);
			return await recheckEach(machine, cache, prefix, base, kept) > 0;
		}
		if (answer.status !== 200) {
			await answer.body?.cancel().catch(() => undefined);
			break;
		}
		const told = await answer.json().catch(() => undefined);
		const stale = Array.isArray(told?.changed) ? told.changed.filter(file => typeof file === 'string') : [];
		const gone = Array.isArray(told?.gone) ? told.gone.filter(file => typeof file === 'string') : [];
		await Promise.all(gone.map(file => cache.delete(prefix + file)));
		await pool(stale, REFETCH_CONCURRENCY, async file => {
			const fresh = await forward(new Request(prefix + file), machine, base + file);
			if (fresh.status !== 200 || !await commit(cache, prefix + file, fresh, machine)) {
				await fresh.body?.cancel().catch(() => undefined);
				// Not the kept one any more, and no new one: asked for again when the page wants it.
				await cache.delete(prefix + file);
			}
		});
		changed += stale.length + gone.length;
	}
	return changed > 0;
}

/** @param {string} machine @param {Cache} cache @param {string} prefix @param {string} base @param {[string, string][]} kept */
async function recheckEach(machine, cache, prefix, base, kept) {
	let changed = 0;
	await pool(kept, REFETCH_CONCURRENCY, async ([file, etag]) => {
		const answer = await forward(new Request(prefix + file, { headers: etag ? { 'If-None-Match': etag } : {} }), machine, base + file);
		if (answer.status === 200 && await commit(cache, prefix + file, answer, machine)) {
			changed++;
		} else {
			await answer.body?.cancel().catch(() => undefined);
		}
	});
	return changed;
}

/** @template T @param {T[]} items @param {number} width @param {(item: T) => Promise<void>} work */
async function pool(items, width, work) {
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
		while (next < items.length) {
			await work(items[next++]).catch(() => undefined);
		}
	}));
}

//#endregion

//#region Through the host page

/** A host page for the machine: the one that said so, or one that answers the call. @param {string} machine @param {boolean} fresh */
async function hostFor(machine, fresh) {
	if (!fresh && hosts.has(machine)) {
		return hosts.get(machine);
	}
	hosts.delete(machine);
	return new Promise(resolve => {
		let set = waiting.get(machine);
		// Requests that arrive while the windows are being asked wait for the same answer: asking
		// again per request would make the host replace its port over and over.
		const ask = !set;
		if (!set) {
			waiting.set(machine, set = new Set());
		}
		const done = host => {
			clearTimeout(timer);
			set.delete(done);
			if (!set.size && waiting.get(machine) === set) {
				waiting.delete(machine);
			}
			resolve(host);
		};
		const timer = setTimeout(() => done(undefined), HOST_WAIT_MS);
		set.add(done);
		if (ask) {
			void self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
				for (const client of windows) {
					client.postMessage({ type: 'volt-machine-need-host', machine });
				}
			});
		}
	});
}

/**
 * @param {Request} request @param {string} machine @param {string} path
 * @param {{ document?: boolean, patient?: boolean }} [options] `document`: a page load (the host renews the session for it); `patient`: the worker's own question, which waits for the connection however long it takes to come up
 */
async function forward(request, machine, path, options = {}) {
	const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer();
	const document = options.document ?? isDocument(request);
	for (const fresh of [false, true]) {
		const host = await hostFor(machine, fresh);
		if (!host) {
			break;
		}
		const answer = await ask(host, {
			type: 'fetch', method: request.method, path, headers: [...request.headers], document, patient: !!options.patient,
			body: body ? body.slice(0) : null,
		});
		if (answer) {
			return answer;
		}
		// That page is gone (closed, reloaded): ask the open ones.
		if (hosts.get(machine) === host) {
			hosts.delete(machine);
		}
	}
	return unavailable(document);
}

/** One request through the host page. Undefined when the page does not take it. */
function ask(host, message) {
	const channel = new MessageChannel();
	const port = channel.port1;
	return new Promise(resolve => {
		let accepted = false;
		let settled = false;
		const asked = Date.now();
		/** @type {{ controller: ReadableStreamDefaultController<Uint8Array>, resolve: () => void } | undefined} */
		let pulling;
		let acceptTimer;
		const giveUp = () => {
			settled = true;
			port.close();
			resolve(undefined);
		};
		// No "accepted" yet: the page is gone, or only busy. A page that is still open is busy (it
		// loads the workbench on the thread that answers here), and sending its request to it a
		// second time would run it twice, so it is waited for.
		const onQuiet = async () => {
			if (accepted || settled) {
				return;
			}
			const alive = host.client ? await self.clients.get(host.client).catch(() => undefined) : undefined;
			if (accepted || settled) {
				return;
			}
			if (alive && Date.now() - asked < ACCEPT_PATIENCE_MS) {
				acceptTimer = setTimeout(onQuiet, ACCEPT_TIMEOUT_MS);
			} else {
				giveUp();
			}
		};
		acceptTimer = setTimeout(onQuiet, ACCEPT_TIMEOUT_MS);
		port.onmessage = event => {
			const data = event.data;
			switch (data?.type) {
				case 'accepted':
					accepted = true;
					clearTimeout(acceptTimer);
					return;
				case 'head': {
					if (settled) {
						return;
					}
					settled = true;
					clearTimeout(acceptTimer);
					resolve(respond(data, message, port, next => { pulling = next; }));
					return;
				}
				case 'chunk':
					pulling?.controller.enqueue(new Uint8Array(data.data));
					pulling?.resolve();
					pulling = undefined;
					return;
				case 'end':
					try { pulling?.controller.close(); } catch { /* cancelled */ }
					pulling?.resolve();
					pulling = undefined;
					port.close();
					return;
				case 'error':
					if (!settled) {
						settled = true;
						clearTimeout(acceptTimer);
						port.close();
						resolve(failure(String(data.message ?? 'The computer did not answer.'), message.document, Number(data.status) || 502));
						return;
					}
					try { pulling?.controller.error(new TypeError(String(data.message ?? 'The connection to the computer was lost.'))); } catch { /* cancelled */ }
					pulling?.resolve();
					pulling = undefined;
					port.close();
					return;
			}
		};
		const transfer = message.body ? [channel.port2, message.body] : [channel.port2];
		host.port.postMessage({ ...message, port: channel.port2 }, transfer);
	});
}

function respond(head, message, port, setPulling) {
	const status = Number(head.status) || 502;
	const headers = new Headers();
	for (const [name, value] of head.headers ?? []) {
		try {
			headers.append(name, value);
		} catch {
			// a header the browser does not let a worker set
		}
	}
	const location = headers.get('location');
	if (location && [301, 302, 303, 307, 308].includes(status)) {
		port.postMessage({ type: 'cancel' });
		port.close();
		return Response.redirect(new URL(location, self.location.origin).href, status);
	}
	const noBody = message.method === 'HEAD' || status === 204 || status === 205 || status === 304;
	if (noBody) {
		port.postMessage({ type: 'cancel' });
		port.close();
	}
	const body = noBody ? null : new ReadableStream({
		pull(controller) {
			return new Promise(resolve => {
				setPulling({ controller, resolve });
				port.postMessage({ type: 'pull' });
			});
		},
		cancel() {
			port.postMessage({ type: 'cancel' });
			port.close();
		},
	});
	return new Response(body, { status: status < 200 || status > 599 ? 502 : status, statusText: String(head.statusText ?? ''), headers });
}

function unavailable(document) {
	return failure('This computer is not open in this browser. Open it from getvolt.dev/connect.', document, 503);
}

function failure(text, document, status) {
	if (!document) {
		return new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
	}
	const safe = text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
	return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Volt</title><body style="font:15px system-ui;margin:0;display:grid;place-items:center;min-height:100vh;background:#141414;color:#ddd"><main style="max-width:28rem;padding:2rem;text-align:center"><h1 style="font-size:1.2rem">Can't open this computer</h1><p>${safe}</p><p><a style="color:#8ab4ff" href="/connect" target="_top">Go to getvolt.dev/connect</a></p></main>`, {
		status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
	});
}

//#endregion
