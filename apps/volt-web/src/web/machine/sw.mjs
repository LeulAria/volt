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
//   worker -> host     { type: 'fetch', method, path, headers, body, document } + a port per request
//   host   -> request  accepted | head { status, statusText, headers } | chunk { data } | end | error { message }
//   request-> host     pull | cancel
//   worker -> windows  { type: 'volt-machine-need-host', machine }    (after the worker restarted)

import { CACHE_PREFIX, cacheableRequest, cacheName, MACHINE_ID, machineRequest, rootTarget } from '../../client/machine.mjs';

const ACCEPT_TIMEOUT_MS = 4_000;
const HOST_WAIT_MS = 10_000;
/** A dev build's kept files are checked again once the page has been quiet this long. */
const REVALIDATE_IDLE_MS = 4_000;
const REVALIDATE_CONCURRENCY = 6;

/** The host page's port, by machine. @type {Map<string, MessagePort>} */
const hosts = new Map();
/** Requests waiting for a host. @type {Map<string, Set<(port: MessagePort) => void>>} */
const waiting = new Map();
/** The Volt build each machine's workbench is, as its page said (the host tells). @type {Map<string, { id: string, immutable: boolean }>} */
const builds = new Map();

// A first install takes over at once. A newer version waits: the page offers Reload, and asks for it.
self.addEventListener('install', () => {
	if (!self.registration.active) {
		void self.skipWaiting();
	}
});
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });

self.addEventListener('message', event => {
	const data = event.data;
	if (data?.type === 'skip-waiting') {
		void self.skipWaiting();
		return;
	}
	if ((data?.type === 'volt-machine-build' || data?.type === 'volt-machine-host') && MACHINE_ID.test(String(data.machine)) && data.build?.id) {
		void setBuild(data.machine, { id: String(data.build.id), immutable: !!data.build.immutable });
	}
	if (data?.type === 'volt-machine-host' && MACHINE_ID.test(String(data.machine)) && event.ports[0]) {
		const port = event.ports[0];
		hosts.set(data.machine, port);
		port.postMessage({ type: 'ack' });
		for (const resolve of waiting.get(data.machine) ?? []) {
			resolve(port);
		}
		waiting.delete(data.machine);
	}
});

/** A machine's build is known: older builds' files go. */
async function setBuild(machine, build) {
	if (builds.get(machine)?.id === build.id) {
		return;
	}
	builds.set(machine, build);
	const keep = cacheName(machine, build.id);
	for (const name of await caches.keys()) {
		if (name.startsWith(`${CACHE_PREFIX}${machine}-`) && name !== keep) {
			await caches.delete(name);
		}
	}
}

self.addEventListener('fetch', event => {
	const url = new URL(event.request.url);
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
	const build = builds.get(target.machine);
	if (build && cacheableRequest(event.request.method, target.path, event.request.headers)) {
		event.respondWith(fromCache(event, target.machine, target.path, build));
		return;
	}
	event.respondWith(forward(event.request, target.machine, target.path));
});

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

/**
 * The workbench's static files: from the browser's cache when they are there (no trip over the
 * connection at all), else through the computer, kept for next time.
 * @param {FetchEvent} event @param {string} machine @param {string} path @param {{ id: string, immutable: boolean }} build
 */
async function fromCache(event, machine, path, build) {
	const request = event.request;
	const cache = await caches.open(cacheName(machine, build.id));
	const hit = await cache.match(request.url);
	if (hit) {
		if (!build.immutable) {
			queueRevalidation(machine, path, request.url, build, hit);
		}
		return hit;
	}
	const answer = await forward(request, machine, path);
	if (answer.status === 200 && !answer.headers.get('content-range')) {
		event.waitUntil(cache.put(request.url, answer.clone()).catch(() => undefined));
	}
	return answer;
}

//#region Checking a dev build's kept files again

/** @type {{ machine: string, path: string, url: string, build: { id: string }, etag: string | null, modified: string | null }[]} */
const revalidations = [];
/** Files checked since this worker started: once each. @type {Set<string>} */
const revalidated = new Set();
let revalidateTimer;
let revalidating = 0;

function queueRevalidation(machine, path, url, build, hit) {
	const key = `${build.id}|${url}`;
	if (revalidated.has(key)) {
		return;
	}
	revalidated.add(key);
	revalidations.push({ machine, path, url, build, etag: hit.headers.get('etag'), modified: hit.headers.get('last-modified') });
	// Only once the page has settled: checking competes with loading it.
	clearTimeout(revalidateTimer);
	revalidateTimer = setTimeout(drainRevalidations, REVALIDATE_IDLE_MS);
}

function drainRevalidations() {
	while (revalidating < REVALIDATE_CONCURRENCY && revalidations.length) {
		const item = revalidations.shift();
		revalidating++;
		void revalidate(item).finally(() => {
			revalidating--;
			drainRevalidations();
		});
	}
}

async function revalidate(item) {
	if (builds.get(item.machine)?.id !== item.build.id) {
		return;
	}
	const headers = new Headers();
	if (item.etag) {
		headers.set('If-None-Match', item.etag);
	}
	if (item.modified) {
		headers.set('If-Modified-Since', item.modified);
	}
	const answer = await forward(new Request(item.url, { headers }), item.machine, item.path).catch(() => undefined);
	if (answer?.status === 200) {
		const cache = await caches.open(cacheName(item.machine, item.build.id));
		await cache.put(item.url, answer).catch(() => undefined);
	} else {
		await answer?.body?.cancel().catch(() => undefined);
	}
}

//#endregion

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
		const done = port => {
			clearTimeout(timer);
			set.delete(done);
			if (!set.size && waiting.get(machine) === set) {
				waiting.delete(machine);
			}
			resolve(port);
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

/** @param {Request} request @param {string} machine @param {string} path */
async function forward(request, machine, path) {
	const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer();
	const document = request.mode === 'navigate' || request.destination === 'document' || request.destination === 'iframe';
	for (const fresh of [false, true]) {
		const host = await hostFor(machine, fresh);
		if (!host) {
			break;
		}
		const answer = await ask(host, {
			type: 'fetch', method: request.method, path, headers: [...request.headers], document,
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
		/** @type {{ controller: ReadableStreamDefaultController<Uint8Array>, resolve: () => void } | undefined} */
		let pulling;
		const acceptTimer = setTimeout(() => {
			if (!accepted) {
				settled = true;
				port.close();
				resolve(undefined);
			}
		}, ACCEPT_TIMEOUT_MS);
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
		host.postMessage({ ...message, port: channel.port2 }, transfer);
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
