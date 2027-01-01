/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A browser small enough to run a service worker's real code in a test: Cache Storage (with a
// quota), the worker's scope and its clients, a host page that answers the workbench worker's
// requests the way src/web/workbench.ts does, and a computer behind it. The workers are loaded
// from src/web as they are; nothing in them is replaced.

import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'https://volt.test';

//#region Cache Storage

class QuotaError extends Error {
	constructor() {
		super('The quota has been exceeded.');
		this.name = 'QuotaExceededError';
	}
}

class FakeCache {
	/** @param {FakeCacheStorage} storage */
	constructor(storage) {
		this.storage = storage;
		/** @type {Map<string, { status: number, headers: [string, string][], body: Uint8Array }>} */
		this.entries = new Map();
	}

	key(request) {
		return new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;
	}

	async match(request) {
		const entry = this.entries.get(this.key(request));
		return entry ? new Response(entry.body.slice(), { status: entry.status, headers: entry.headers }) : undefined;
	}

	async put(request, response) {
		// A body that fails (the connection dropped) fails the put, as in a browser.
		const body = new Uint8Array(await response.arrayBuffer());
		const key = this.key(request);
		const before = this.entries.get(key)?.body.length ?? 0;
		if (this.storage.used() - before + body.length > this.storage.quota) {
			throw new QuotaError();
		}
		this.storage.puts++;
		this.entries.set(key, { status: response.status, headers: [...response.headers], body });
	}

	async delete(request) {
		return this.entries.delete(this.key(request));
	}

	async keys() {
		return [...this.entries.keys()].map(url => ({ url }));
	}
}

export class FakeCacheStorage {
	constructor(quota = Infinity) {
		this.quota = quota;
		this.puts = 0;
		/** @type {Map<string, FakeCache>} */
		this.caches = new Map();
	}

	used() {
		let total = 0;
		for (const cache of this.caches.values()) {
			for (const entry of cache.entries.values()) {
				total += entry.body.length;
			}
		}
		return total;
	}

	async open(name) {
		let cache = this.caches.get(name);
		if (!cache) {
			this.caches.set(name, cache = new FakeCache(this));
		}
		return cache;
	}

	async keys() {
		return [...this.caches.keys()];
	}

	async delete(name) {
		return this.caches.delete(name);
	}

	async match(request, options = {}) {
		for (const [name, cache] of this.caches) {
			if (!options.cacheName || options.cacheName === name) {
				const hit = await cache.match(request);
				if (hit) {
					return hit;
				}
			}
		}
		return undefined;
	}

	/** Every kept address of a cache, without the origin. */
	urls(name) {
		return [...(this.caches.get(name)?.entries.keys() ?? [])].map(url => url.slice(ORIGIN.length)).sort();
	}
}

//#endregion

//#region The worker's scope

let instances = 0;

/**
 * Loads a worker's source into a scope of its own, as a browser starting the worker does. The
 * same `storage` again is the browser starting the worker again later: nothing in memory, all
 * that was kept.
 * @param {string} file path under src/web
 * @param {FakeCacheStorage} storage
 * @param {{ active?: boolean, fetch?: typeof fetch, define?: Record<string, unknown> }} [options]
 */
export async function startWorker(file, storage, options = {}) {
	/** @type {Map<string, Set<(event: any) => void>>} */
	const listeners = new Map();
	/** @type {Map<string, { id: string, url: string, type: string, messages: any[], postMessage(message: any): void }>} */
	const windows = new Map();
	const scope = {
		location: { origin: ORIGIN },
		registration: { active: options.active ? {} : null },
		skippedWaiting: false,
		skipWaiting: async () => { scope.skippedWaiting = true; },
		addEventListener: (type, listener) => {
			if (!listeners.has(type)) {
				listeners.set(type, new Set());
			}
			listeners.get(type).add(listener);
		},
		clients: {
			claim: async () => undefined,
			get: async id => windows.get(id),
			matchAll: async () => [...windows.values()],
		},
	};
	globalThis.self = scope;
	globalThis.caches = storage;
	for (const [name, value] of Object.entries(options.define ?? {})) {
		globalThis[name] = value;
	}
	const realFetch = globalThis.fetch;
	if (options.fetch) {
		globalThis.fetch = options.fetch;
	}
	await import(`${pathToFileURL(new URL(`../src/web/${file}`, import.meta.url).pathname).href}?instance=${++instances}`);

	/** Runs an event's listeners; resolves with what `respondWith` was given and a promise of all `waitUntil` work. */
	const dispatch = (type, init) => {
		/** @type {Promise<unknown>[]} */
		const waits = [];
		let responded;
		const event = { ...init, waitUntil: promise => { waits.push(Promise.resolve(promise)); }, respondWith: answer => { responded = Promise.resolve(answer); } };
		for (const listener of listeners.get(type) ?? []) {
			listener(event);
		}
		/** Resolves once all `waitUntil` work is done: true when none of it failed. */
		const settle = async () => {
			let ok = true;
			// Work may add more work while it runs.
			for (let seen = 0; seen < waits.length;) {
				seen = waits.length;
				ok = (await Promise.allSettled(waits)).every(result => result.status === 'fulfilled');
			}
			return ok;
		};
		return { responded, settle };
	};

	return {
		scope,
		storage,
		/** A window of the site: the host page, or a workbench frame. */
		openWindow(id, path) {
			const client = { id, url: `${ORIGIN}${path}`, type: 'window', messages: [], postMessage(message) { client.messages.push(message); client.onmessage?.(message); } };
			windows.set(id, client);
			return client;
		},
		closeWindow(id) {
			windows.delete(id);
		},
		/** True when the install succeeded (a browser keeps the old worker when it did not). */
		async install() {
			return dispatch('install', {}).settle();
		},
		async activate() {
			return dispatch('activate', {}).settle();
		},
		/** A message to the worker; the reply on the port, if it sends one. */
		async message(data, source, { reply = true } = {}) {
			const channel = reply ? new MessageChannel() : undefined;
			const answered = channel ? new Promise(resolve => { channel.port1.onmessage = event => resolve(event.data); }) : undefined;
			const { settle } = dispatch('message', { data, ports: channel ? [channel.port2] : [], source });
			const giveUp = new AbortController();
			const answer = channel ? await Promise.race([answered, delay(2000, undefined, { signal: giveUp.signal }).catch(() => undefined)]) : undefined;
			giveUp.abort();
			channel?.port1.close();
			await settle();
			return answer;
		},
		/** Posts a message with a port the caller keeps (the host page's offer). */
		post(data, port, source) {
			dispatch('message', { data, ports: [port], source });
		},
		/**
		 * A request of a page the worker controls. Undefined `response` when the worker leaves it to the network.
		 * @param {string} path
		 * @param {{ method?: string, headers?: Record<string, string>, body?: string, navigate?: boolean, clientId?: string, resultingClientId?: string }} [init]
		 */
		async fetch(path, init = {}) {
			const url = new URL(path, ORIGIN).href;
			const request = {
				url,
				method: init.method ?? 'GET',
				headers: new Headers(init.headers ?? {}),
				mode: init.navigate ? 'navigate' : 'cors',
				destination: init.navigate ? 'iframe' : '',
				arrayBuffer: async () => new TextEncoder().encode(init.body ?? '').buffer,
			};
			const { responded, settle } = dispatch('fetch', { request, clientId: init.clientId ?? '', resultingClientId: init.resultingClientId ?? '' });
			return { response: responded ? await responded : undefined, settle };
		},
		stop() {
			globalThis.fetch = realFetch;
		},
	};
}

//#endregion

//#region The computer, and the page that reaches it

/** A workbench page as the agent server writes it: the configuration says which build it is, and every load has a new nonce. */
export function workbenchPage({ version = '0.0.9', commit, quality, machine = 'w1a2b3c', settings = {} } = {}) {
	const segment = `${quality ?? 'oss'}-${commit ?? 'dev'}`;
	const nonce = Math.random().toString(36).slice(2);
	const configuration = JSON.stringify({ productConfiguration: { version, ...(commit ? { commit } : {}), ...(quality ? { quality } : {}) }, configurationDefaults: settings }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
	return `<!doctype html><html><head><script nonce="${nonce}">performance.mark('code/didStartRenderer');</script><meta id="vscode-workbench-web-configuration" data-settings="${configuration}"><script type="module" nonce="${nonce}" src="/machine/${machine}/code/${segment}/static/out/vs/code/browser/workbench/workbench.js"></script></head><body></body></html>`;
}

/**
 * The computer's agent server, as far as the worker can tell: the workbench's page, its static
 * files with their tags, "which of these changed", and anything else answered as an API would.
 */
export class FakeComputer {
	constructor({ machine = 'w1a2b3c', version = '0.0.9', commit, quality } = {}) {
		this.machine = machine;
		this.build = { version, commit, quality };
		this.settings = {};
		/** Static files by their path under the static folder. @type {Map<string, { body: string, tag: string }>} */
		this.files = new Map();
		/** Every request that reached the computer: what went over the connection. @type {string[]} */
		this.requests = [];
		this.signedOut = false;
		/** Cut a static file's body short after this many bytes, as a connection that drops does. */
		this.dropAfter = undefined;
		/** Say a longer Content-Length than is sent. */
		this.shortBy = 0;
		/** Answer "which changed" as a Volt from before it could. */
		this.noCheck = false;
		this.generation = 0;
	}

	get segment() {
		return `${this.build.quality ?? 'oss'}-${this.build.commit ?? 'dev'}`;
	}

	write(path, body) {
		this.files.set(path, { body, tag: `W/"${body.length.toString(36)}-${(++this.generation).toString(36)}"` });
	}

	/** @returns {{ status: number, headers: [string, string][], body: Uint8Array, drop?: number }} */
	answer(method, path, headers, body) {
		this.requests.push(`${method} ${path}`);
		const text = (status, type, content, more = []) => ({ status, headers: [['content-type', type], ...more], body: new TextEncoder().encode(content) });
		const bare = path.split('?')[0];
		if (bare === '/code/' || bare === '/code') {
			if (this.signedOut) {
				return text(302, 'text/plain', '', [['location', `/?next=${encodeURIComponent(path)}`]]);
			}
			return text(200, 'text/html', workbenchPage({ ...this.build, machine: this.machine, settings: this.settings }));
		}
		if (bare === '/code/static-check') {
			if (this.noCheck) {
				return text(404, 'text/plain', 'Not found');
			}
			const asked = JSON.parse(new TextDecoder().decode(body)).files;
			const changed = [];
			const gone = [];
			for (const [file, tag] of asked) {
				const have = this.files.get(file);
				if (!have) {
					gone.push(file);
				} else if (have.tag !== tag) {
					changed.push(file);
				}
			}
			return text(200, 'application/json', JSON.stringify({ changed, gone }));
		}
		const file = /^\/code\/[^/]+\/static\/(.+)$/.exec(bare);
		if (file) {
			const have = this.files.get(file[1]);
			if (!have) {
				return text(404, 'text/plain', 'Not found');
			}
			const sent = { 'cache-control': this.build.commit ? 'public, max-age=31536000, immutable' : 'no-cache', etag: have.tag };
			if (headers.get('if-none-match') === have.tag) {
				return { status: 304, headers: Object.entries(sent), body: new Uint8Array() };
			}
			const bytes = new TextEncoder().encode(have.body);
			return {
				status: 200,
				headers: [['content-type', file[1].endsWith('.html') ? 'text/html' : 'text/javascript'], ['content-length', String(bytes.length + this.shortBy)], ...Object.entries(sent)],
				body: bytes,
				...(this.dropAfter !== undefined ? { drop: this.dropAfter } : {}),
			};
		}
		return text(200, 'application/json', JSON.stringify({ ok: true, path }));
	}
}

/**
 * The getvolt.dev page that holds the connection (src/web/workbench.ts, the part the worker
 * talks to): it takes each request on a port, sends it to the computer once the connection is
 * up, and streams the answer back as it is asked for.
 */
export class HostPage {
	/** Every page opened and not closed: a test that fails half way still lets go of their ports ({@link closeHostPages}). @type {Set<HostPage>} */
	static open = new Set();

	/** @param {Awaited<ReturnType<typeof startWorker>>} worker @param {FakeComputer} computer @param {string} [id] */
	constructor(worker, computer, id = 'host') {
		HostPage.open.add(this);
		this.worker = worker;
		this.computer = computer;
		this.client = worker.openWindow(id, '/connect');
		/** The connection to the computer is up. */
		this.connected = true;
		/** The page's thread is busy until this resolves: it takes no request before. @type {Promise<void> | undefined} */
		this.busy = undefined;
		this.taken = 0;
		/** @type {MessagePort[]} */
		this.ports = [];
		/** @type {(() => void)[]} */
		this.waiters = [];
		// A worker that restarted asks its windows who holds the machine.
		this.client.onmessage = message => {
			if (message?.type === 'volt-machine-need-host' && message.machine === computer.machine) {
				this.offer();
			}
		};
	}

	/** Messages the worker sent to its windows (updates, a full browser). */
	get told() {
		return this.client.messages.filter(message => message?.type !== 'volt-machine-need-host');
	}

	offer() {
		const channel = new MessageChannel();
		this.ports.push(channel.port1);
		channel.port1.onmessage = event => {
			if (event.data?.type === 'fetch') {
				void this.take(event.data);
			}
		};
		this.worker.post({ type: 'volt-machine-host', machine: this.computer.machine }, channel.port2, this.client);
	}

	connect() {
		this.connected = true;
		this.waiters.splice(0).forEach(resolve => resolve());
	}

	async take(request) {
		const port = request.port;
		if (this.busy) {
			await this.busy;
		}
		this.taken++;
		port.postMessage({ type: 'accepted' });
		if (!this.connected) {
			await new Promise(resolve => this.waiters.push(resolve));
		}
		const answer = this.computer.answer(request.method, request.path, new Headers(request.headers), request.body ? new Uint8Array(request.body) : undefined);
		let sent = 0;
		port.onmessage = event => {
			if (event.data?.type === 'cancel') {
				port.close();
				return;
			}
			if (event.data?.type !== 'pull') {
				return;
			}
			if (answer.drop !== undefined && sent >= answer.drop) {
				port.postMessage({ type: 'error', message: 'The connection to your computer was lost.' });
				return;
			}
			if (sent >= answer.body.length) {
				port.postMessage({ type: 'end' });
				return;
			}
			// A few bytes at a time, so a body can be cut between chunks.
			const chunk = answer.body.slice(sent, sent + (answer.drop ?? 16384));
			sent += chunk.length;
			port.postMessage({ type: 'chunk', data: chunk.buffer }, [chunk.buffer]);
		};
		port.postMessage({ type: 'head', status: answer.status, statusText: '', headers: answer.headers });
	}

	/** The page closed (or was loaded again): its ports are gone, and so is its window. */
	close() {
		HostPage.open.delete(this);
		this.ports.forEach(port => port.close());
		this.ports = [];
		this.waiters.splice(0).forEach(resolve => resolve());
		this.worker.closeWindow(this.client.id);
	}
}

/** Closes every host page a test left open (an open port keeps the test process running). */
export function closeHostPages() {
	for (const page of [...HostPage.open]) {
		page.close();
	}
}

/**
 * Lets queued port messages and promise work run, without a clock: a test may hold the timers
 * still (node:test's mock timers) and this still moves on.
 */
export async function settled(turns = 40) {
	for (let turn = 0; turn < turns; turn++) {
		await new Promise(resolve => setImmediate(resolve));
	}
}

// The workers' own timers (a generation cleared 20 s after a launch, a host waited for) must not
// keep a test process open after its last test: a timer started while a worker is loaded here
// does not hold the process.
const nativeSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = Object.assign((callback, ms, ...args) => {
	const timer = nativeSetTimeout(callback, ms, ...args);
	timer.unref?.();
	return timer;
}, nativeSetTimeout);

//#endregion
