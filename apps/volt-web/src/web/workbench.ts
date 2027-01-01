/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The computer's real Volt workbench (the agent server's `/code/`), in a full-window frame of
// this page, served over the peer connection:
//
//   frame    /machine/w<6 hex>/code/   same origin as this page; every request under it goes to
//   worker   /machine/sw.js            which hands it to this page over a MessageChannel;
//   here     tunnelFetch               this page sends it through the connection to the agent server,
//                                      with what Volt's machine proxy sends (prefix, host, session cookie)
//   shim     /machine/ws-shim.js       the frame's sockets to its machine become streams of the connection
//
// The device's token never reaches the frame or the worker: it is added here, to each request.

import { tunnelFetch } from '../client/tunnel.mjs';
import { buildIdOf, injectShim, isHtml, machineIdOf, machineRequest, SERVICE_WORKER_SCOPE, SERVICE_WORKER_URL, workbenchAnswerHeaders, workbenchRequestHeaders, workbenchUrl } from '../client/machine.mjs';
import { utf8 } from '../shared/bytes.mjs';
import { h } from './dom';
import type { RemoteSession } from './session';

interface IFetchMessage {
	readonly type: 'fetch';
	readonly method: string;
	readonly path: string;
	readonly headers: [string, string][];
	readonly body: ArrayBuffer | null;
	readonly document: boolean;
	readonly port: MessagePort;
}

interface ITunnelSocket {
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null;
	onerror: ((event: unknown) => void) | null;
	readonly readyState: number;
	readonly protocol?: string;
	readonly bufferedAmount: number;
	send(data: string | Uint8Array): void;
	close(code?: number, reason?: string): void;
}

/** What the frame's socket shim finds on `parent.__voltMachine`. */
interface IMachineBridge {
	readonly machine: string;
	openSocket(url: string, protocols: string[]): unknown;
}

/** How long the link may be down before the frame is covered with a notice. */
const OVERLAY_AFTER_MS = 2_500;
/** Requests through the link at once; the rest wait. Leaves room under the mux's 256 streams for sockets. */
const MAX_CONCURRENT_REQUESTS = 96;

function activated(registration: ServiceWorkerRegistration): Promise<ServiceWorker> {
	const worker = registration.active ?? registration.installing ?? registration.waiting;
	if (!worker) {
		return Promise.reject(new Error('The service worker did not install.'));
	}
	if (worker.state === 'activated') {
		return Promise.resolve(worker);
	}
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('The service worker did not start.')), 15_000);
		worker.addEventListener('statechange', () => {
			if (worker.state === 'activated') {
				clearTimeout(timer);
				resolve(worker);
			} else if (worker.state === 'redundant') {
				clearTimeout(timer);
				reject(new Error('The service worker was replaced.'));
			}
		});
	});
}

export interface IWorkbenchView {
	readonly element: HTMLElement;
	dispose(): void;
}

/**
 * Shows the computer's workbench for `session` (its link started, or starting). `onLeave` goes
 * back to the list of computers.
 */
export interface IWorkbenchOptions {
	/** The page shows its own progress until the workbench has loaded: no overlay before then. */
	readonly embedded?: boolean;
	/** The workbench's page has loaded in the frame (once). */
	readonly onLoaded?: () => void;
	/** The workbench could not be started (no service worker, no access): for an embedding page to show. */
	readonly onError?: (message: string) => void;
	/** A newer service worker is waiting; `apply` activates it and reloads the page. */
	readonly onUpdateReady?: (apply: () => void) => void;
}

export function mountWorkbench(session: RemoteSession, onLeave: () => void, options: IWorkbenchOptions = {}): IWorkbenchView {
	const frame = h('iframe', { class: 'workbench-frame', title: `Volt on ${session.computer.name}`, allow: 'clipboard-read; clipboard-write; fullscreen', 'data-testid': 'workbench' });
	const message = h('p', { class: 'workbench-message', role: 'status' });
	const actions = h('div', { class: 'workbench-actions' });
	const overlay = h('div', { class: 'workbench-overlay', hidden: true }, h('div', { class: 'card workbench-card' }, h('h1', null, session.computer.name), message, actions));
	const element = h('div', { class: 'workbench', 'data-state': 'starting' }, frame, overlay);
	let disposed = false;
	let machine = '';
	let hostPort: MessagePort | undefined;
	/** Every port this page gave the worker: requests already on an older one keep going. */
	const hostPorts = new Set<MessagePort>();
	let offering: Promise<void> | undefined;
	/** The worker answering for this machine, and the Volt build its page said it is. */
	let currentWorker: ServiceWorker | undefined;
	let knownBuild: { id: string; immutable: boolean } | undefined;
	/** A newer worker that finished installing waits for the page: it is offered, then applied on request. */
	const watchForUpdate = (registration: ServiceWorkerRegistration) => {
		const offer = (worker: ServiceWorker | null) => {
			if (worker && navigator.serviceWorker.controller) {
				options.onUpdateReady?.(() => {
					navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
					worker.postMessage({ type: 'skip-waiting' });
				});
			}
		};
		offer(registration.waiting);
		registration.addEventListener('updatefound', () => {
			const next = registration.installing;
			next?.addEventListener('statechange', () => {
				if (next.state === 'installed') {
					offer(next);
				}
			});
		});
	};
	let overlayTimer: ReturnType<typeof setTimeout> | undefined;
	const inflight = new Set<AbortController>();
	// A dev workbench asks for hundreds of modules at once, more than the link's open streams
	// allow (the mux refuses past 256): requests wait for a slot, held until their body is read.
	let activeRequests = 0;
	const slotQueue: (() => void)[] = [];
	const acquireSlot = (): Promise<void> => {
		if (activeRequests < MAX_CONCURRENT_REQUESTS) {
			activeRequests++;
			return Promise.resolve();
		}
		return new Promise(resolve => slotQueue.push(resolve));
	};
	const releaseSlot = () => {
		const next = slotQueue.shift();
		if (next) {
			next();
		} else {
			activeRequests--;
		}
	};

	const show = (text: string, buttons: { label: string; primary?: boolean; run: () => void }[] = []) => {
		message.textContent = text;
		actions.replaceChildren(...buttons.map(button => h('button', { class: button.primary ? 'primary small' : 'small', onclick: button.run }, button.label)));
		overlay.hidden = false;
	};
	const hide = () => {
		clearTimeout(overlayTimer);
		overlayTimer = undefined;
		overlay.hidden = true;
	};
	const back = { label: 'Your computers', run: onLeave };

	//#region Requests from the worker

	const headersFor = (asked: Iterable<[string, string]>) => workbenchRequestHeaders({ machine, host: location.host, token: session.token }, asked);

	async function onFetch(request: IFetchMessage): Promise<void> {
		const port = request.port;
		port.postMessage({ type: 'accepted' });
		const abort = new AbortController();
		inflight.add(abort);
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		let cancelled = false;
		let holdsSlot = false;
		const done = () => {
			if (holdsSlot) {
				holdsSlot = false;
				releaseSlot();
			}
		};
		port.onmessage = event => {
			if (event.data?.type === 'pull') {
				void pump();
			} else if (event.data?.type === 'cancel') {
				cancelled = true;
				abort.abort();
				void reader?.cancel().catch(() => undefined);
				port.close();
				done();
			}
		};
		let queued: Uint8Array[] = [];
		let ended = false;
		const pump = async () => {
			if (queued.length) {
				const chunk = queued.shift()!;
				port.postMessage({ type: 'chunk', data: chunk.buffer }, [chunk.buffer]);
				return;
			}
			if (ended || !reader) {
				port.postMessage({ type: 'end' });
				done();
				return;
			}
			try {
				const { done: finished, value } = await reader.read();
				if (finished) {
					port.postMessage({ type: 'end' });
					done();
				} else {
					const copy = value.slice();
					port.postMessage({ type: 'chunk', data: copy.buffer }, [copy.buffer]);
				}
			} catch (err) {
				port.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
				done();
			}
		};
		await acquireSlot();
		holdsSlot = true;
		if (cancelled) {
			done();
			return;
		}
		try {
			const send = async () => tunnelFetch(await session.link.whenReady(30_000), request.path, {
				method: request.method,
				headers: headersFor(request.headers),
				body: request.body ? new Uint8Array(request.body) : undefined,
				signal: abort.signal,
			});
			let res = await send();
			// The computer no longer takes this browser's token (it ran out or was replaced): a browser it
			// still trusts gets a new one, and the page asks again. Page loads only, one at a time: the
			// computer hands out few tokens an hour.
			if (request.document && isSignedOut(res) && await regrant()) {
				await res.body?.cancel().catch(() => undefined);
				res = await send();
			}
			const renewed = res.headers.get('x-volt-session');
			if (renewed) {
				await session.setToken(renewed);
			}
			const headers = workbenchAnswerHeaders(res.headers as unknown as Iterable<[string, string]>, machine, [location.host]);
			if (cancelled) {
				return;
			}
			if (request.document && isHtml(res.headers.get('content-type')) && res.body) {
				const text = await res.text();
				// Which Volt build this is decides which of the browser's kept files are good for it.
				knownBuild = buildIdOf(text);
				currentWorker?.postMessage({ type: 'volt-machine-build', machine, build: knownBuild });
				const page = utf8(injectShim(text));
				done();
				queued = [page];
				ended = true;
				port.postMessage({ type: 'head', status: res.status, statusText: res.statusText, headers: headers.filter(([name]) => name !== 'content-length').concat([['content-length', String(page.length)]]) });
				return;
			}
			reader = res.body?.getReader();
			ended = !reader;
			if (ended) {
				done();
			}
			port.postMessage({ type: 'head', status: res.status, statusText: res.statusText, headers });
		} catch (err) {
			done();
			if (!cancelled) {
				port.postMessage({ type: 'error', status: 502, message: session.link.state === 'failed' ? session.link.error?.message ?? 'The connection to your computer was lost.' : err instanceof Error ? err.message : String(err) });
			}
		} finally {
			inflight.delete(abort);
		}
	}

	let regranting: Promise<boolean> | undefined;
	let regrantedAt = 0;
	function regrant(): Promise<boolean> {
		if (!regranting && Date.now() - regrantedAt > 60_000) {
			regrantedAt = Date.now();
			regranting = session.regrant().finally(() => { regranting = undefined; });
		}
		return regranting ?? Promise.resolve(false);
	}

	/** The agent server sends an unsigned page load to its sign-in page, and answers anything else 401. */
	function isSignedOut(res: Response): boolean {
		const location = res.headers.get('location') ?? '';
		return res.status === 401 || (res.status === 302 && /^\/\?next=/.test(location));
	}

	//#endregion

	//#region Sockets for the frame

	const bridge: IMachineBridge = {
		get machine() { return machine; },
		openSocket(url: string, protocols: string[]) {
			// `/machine/<id>/ws?…` in the frame is `/ws?…` on the agent server.
			const at = url.indexOf('?');
			const target = machineRequest(at < 0 ? url : url.slice(0, at), at < 0 ? '' : url.slice(at));
			if (!target || target.machine !== machine) {
				throw new Error('Not a socket of this machine.');
			}
			const socket = session.link.socket(target.path, protocols, headersFor([])) as unknown as ITunnelSocket;
			return {
				get readyState() { return socket.readyState; },
				get protocol() { return socket.protocol ?? ''; },
				get bufferedAmount() { return socket.bufferedAmount; },
				set onopen(listener: ITunnelSocket['onopen']) { socket.onopen = listener; },
				set onmessage(listener: ITunnelSocket['onmessage']) { socket.onmessage = listener; },
				set onclose(listener: ITunnelSocket['onclose']) { socket.onclose = listener; },
				set onerror(listener: ITunnelSocket['onerror']) { socket.onerror = listener; },
				send: (text: string) => socket.send(String(text)),
				// Bytes of the frame's realm: wrapped as this page's own.
				sendBytes: (buffer: ArrayBuffer) => socket.send(new Uint8Array(buffer)),
				close: (code?: number, reason?: string) => socket.close(code, reason),
			};
		},
	};

	//#endregion

	//#region The worker

	const onWorkerMessage = (event: MessageEvent) => {
		if (event.data?.type === 'volt-machine-need-host' && event.data.machine === machine && event.source && 'postMessage' in event.source) {
			offerHost(event.source as ServiceWorker).catch(() => { /* the worker asks again when a request needs a host */ });
		}
	};

	/**
	 * Gives the worker a port for this machine. Requests waiting for a host each ask for one, so
	 * offers made while one is pending share it, and an older port is not closed: requests the
	 * worker already sent on it finish there.
	 */
	function offerHost(worker: ServiceWorker): Promise<void> {
		if (offering) {
			return offering;
		}
		const channel = new MessageChannel();
		hostPort = channel.port1;
		hostPorts.add(channel.port1);
		return offering = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('The service worker did not answer.')), 10_000);
			channel.port1.onmessage = event => {
				const data = event.data;
				if (data?.type === 'ack') {
					clearTimeout(timer);
					resolve();
				} else if (data?.type === 'fetch' && data.port) {
					void onFetch(data as IFetchMessage);
				}
			};
			currentWorker = worker;
			worker.postMessage({ type: 'volt-machine-host', machine, ...(knownBuild ? { build: knownBuild } : {}) }, [channel.port2]);
		}).finally(() => { offering = undefined; });
	}

	const closeHostPorts = () => {
		for (const port of hostPorts) {
			port.close();
		}
		hostPorts.clear();
		hostPort = undefined;
	};

	// A page kept in the back/forward cache must not answer for the machine; back again, it offers itself again.
	const onPageHide = () => closeHostPorts();
	const onPageShow = (event: PageTransitionEvent) => {
		if (!event.persisted || !machine || disposed) {
			return;
		}
		void navigator.serviceWorker?.getRegistration(SERVICE_WORKER_SCOPE).then(registration => {
			if (registration?.active && !disposed) {
				void offerHost(registration.active).catch(() => undefined);
			}
		});
	};
	addEventListener('pagehide', onPageHide);
	addEventListener('pageshow', onPageShow);

	async function start(): Promise<void> {
		if (!('serviceWorker' in navigator)) {
			throw new Error('This browser does not run service workers here (a private window may not). Open getvolt.dev/connect in a normal window.');
		}
		machine = await machineIdOf(session.computer.id);
		(window as unknown as { __voltMachine?: IMachineBridge }).__voltMachine = bridge;
		navigator.serviceWorker.addEventListener('message', onWorkerMessage);
		navigator.serviceWorker.startMessages();
		const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE });
		watchForUpdate(registration);
		const worker = await activated(registration);
		await offerHost(worker);
		if (disposed) {
			return;
		}
		// The workbench needs this browser's Volt device token: the first connection brings it.
		await session.link.whenReady(60_000);
		// A first connection hands the token over with its `ready`: it is being saved.
		for (let waited = 0; !session.token && waited < 3000; waited += 100) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		if (!session.token && !await regrant()) {
			throw new Error('Your computer did not give this browser access. Pair it again with a new code.');
		}
		if (disposed) {
			return;
		}
		element.dataset.state = 'ready';
		let loaded = false;
		frame.addEventListener('load', () => {
			if (!loaded && !disposed && element.dataset.state === 'ready') {
				loaded = true;
				options.onLoaded?.();
			}
		});
		frame.src = workbenchUrl(machine);
	}

	//#endregion

	const onLink = () => {
		const { link } = session;
		if (link.state === 'ready') {
			hide();
			return;
		}
		// Embedded: until the workbench is in the frame, the page around it says how it is going.
		if (options.embedded && element.dataset.state !== 'ready') {
			return;
		}
		if (link.state === 'failed') {
			const final = link.error && ['revoked', 'not_paired'].includes(link.error.code);
			show(link.error?.message ?? 'The connection to your computer was lost.', final ? [back] : [{ label: 'Try again', primary: true, run: () => link.restart() }, back]);
			return;
		}
		// Reconnecting: the frame stays. Say so only when it takes a while.
		if (overlay.hidden && !overlayTimer) {
			overlayTimer = setTimeout(() => {
				overlayTimer = undefined;
				if (session.link.state !== 'ready') {
					show(`${element.dataset.state === 'ready' ? 'Reconnecting' : 'Connecting'} to ${session.computer.name}…`, [{ label: 'Try now', run: () => session.link.nudge() }, back]);
				}
			}, element.dataset.state === 'ready' ? OVERLAY_AFTER_MS : 0);
		}
	};
	const offLink = session.link.onState(onLink);
	onLink();

	start().catch(err => {
		if (disposed) {
			return;
		}
		const message = err instanceof Error ? err.message : String(err);
		if (options.onError) {
			options.onError(message);
			return;
		}
		show(message, [{ label: 'Try again', primary: true, run: () => location.reload() }, back]);
	});

	return {
		element,
		dispose() {
			disposed = true;
			offLink();
			removeEventListener('pagehide', onPageHide);
			removeEventListener('pageshow', onPageShow);
			clearTimeout(overlayTimer);
			navigator.serviceWorker?.removeEventListener('message', onWorkerMessage);
			closeHostPorts();
			for (const abort of inflight) {
				abort.abort();
			}
			frame.src = 'about:blank';
			const global = window as unknown as { __voltMachine?: IMachineBridge };
			if (global.__voltMachine === bridge) {
				delete global.__voltMachine;
			}
		},
	};
}
