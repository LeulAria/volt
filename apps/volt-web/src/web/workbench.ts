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
import { injectShim, isHtml, isWorkbenchPage, LINK_ENCODING, machineIdOf, machineRequest, SERVICE_WORKER_SCOPE, SERVICE_WORKER_URL, workbenchAnswerHeaders, workbenchRequestHeaders, workbenchUrl } from '../client/machine.mjs';
import { linkStatus, STATUS_STEPS_MS } from '../client/reconnect.mjs';
import { utf8 } from '../shared/bytes.mjs';
import { h } from './dom';
import { SITE } from './env';
import type { RemoteSession } from './session';

interface IFetchMessage {
	readonly type: 'fetch';
	readonly method: string;
	readonly path: string;
	readonly headers: [string, string][];
	readonly body: ArrayBuffer | null;
	readonly document: boolean;
	/** The worker's own question (the page as it is now, which files changed): it waits for the connection. */
	readonly patient?: boolean;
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

/** How often a request that changes nothing on the computer is asked again when the connection went under it. */
const LINK_RETRIES = 2;
/** How long a request waits for the connection: one of a running workbench, one of a workbench started from kept files before the connection was ever up, and the worker's own. */
const LINK_WAIT_MS = 30_000;
const FIRST_LINK_WAIT_MS = 90_000;
const PATIENT_LINK_WAIT_MS = 180_000;
/** How long the worker has to say whether it keeps this computer's page (an older worker never answers). */
const KEPT_ANSWER_MS = 500;
/** A workbench that loaded but drew nothing in this long is shown anyway. */
const PAINT_WAIT_MS = 60_000;
/** How often a starting workbench is looked at for signs of life, and how many quiet looks in a row mean it is stuck. */
const STALL_LOOK_MS = 2_000;
const STALL_LOOKS = 8;
/** After it was started again for being stuck, it is given much longer before the page says it did not start. */
const STALL_LOOKS_AGAIN = 30;
/** The link's bodies arrive gzipped where this browser can undo it. */
const CAN_INFLATE = typeof DecompressionStream === 'function';

/** Where a launch stands, for the page around it and for measurements (`performance.getEntriesByType('mark')`). */
export function mark(name: string, detail?: unknown): void {
	try {
		performance.mark(`volt:${name}`, detail === undefined ? undefined : { detail });
	} catch {
		// marks are a convenience
	}
}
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

/** One question to a worker, answered on a port of its own; undefined when it does not answer in time (an older worker never does). */
function askWorker<T>(worker: ServiceWorker, message: object, timeoutMs: number): Promise<T | undefined> {
	return new Promise(resolve => {
		const channel = new MessageChannel();
		const timer = setTimeout(() => { channel.port1.close(); resolve(undefined); }, timeoutMs);
		channel.port1.onmessage = event => {
			clearTimeout(timer);
			channel.port1.close();
			resolve(event.data as T);
		};
		worker.postMessage(message, [channel.port2]);
	});
}

/**
 * Clears what the workbench's worker keeps in this browser. `pages`: the computers' pages (they
 * carry a computer's settings and its connection token), as sign-out does; Volt's program files
 * stay, so signing in again downloads nothing. `all`: everything ("Clear kept files").
 */
export async function forgetKept(what: 'pages' | 'all'): Promise<boolean> {
	const registration = await navigator.serviceWorker?.getRegistration(SERVICE_WORKER_SCOPE).catch(() => undefined);
	if (!registration?.active) {
		return false;
	}
	return !!(await askWorker<{ ok?: boolean }>(registration.active, { type: 'volt-forget', what }, 8_000))?.ok;
}

/** Why the computer's workbench is not what the browser kept any more. */
export type MachineUpdate = 'build' | 'page' | 'files';

/**
 * Shows the computer's workbench for `session` (its link started, or starting). `onLeave` goes
 * back to the list of computers.
 */
export interface IWorkbenchOptions {
	/** The page shows its own progress until the workbench has loaded: no overlay before then. */
	readonly embedded?: boolean;
	/** The workbench has drawn itself in the frame (once per load; again after a restart). */
	readonly onLoaded?: () => void;
	/** The workbench started from what this browser keeps, before the connection was up. */
	readonly onKeptLaunch?: () => void;
	/** The computer's Volt changed under a workbench in use; `apply` loads the new one. */
	readonly onMachineUpdate?: (reason: MachineUpdate, apply: () => void) => void;
	/** The browser took no more kept files. */
	readonly onStorageFull?: () => void;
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
	// The connection's quiet status over a workbench in use: a thin bar along the top, then a small
	// line with it. The workbench under it stays as it is, and stays usable.
	const statusBar = h('div', { class: 'link-bar', 'aria-hidden': 'true', hidden: true });
	const statusText = h('span', { class: 'link-text' });
	const statusTry = h('button', { class: 'link-try', type: 'button', hidden: true, onclick: () => session.link.nudge('user') }, 'Try now');
	const statusPill = h('div', { class: 'link-pill', role: 'status', hidden: true }, h('span', { class: 'link-spin', 'aria-hidden': 'true' }), statusText, statusTry);
	const element = h('div', { class: 'workbench', 'data-state': 'starting' }, frame, statusBar, statusPill, overlay);
	let disposed = false;
	let machine = '';
	let hostPort: MessagePort | undefined;
	/** Every port this page gave the worker: requests already on an older one keep going. */
	const hostPorts = new Set<MessagePort>();
	let offering: Promise<void> | undefined;
	/** The worker answering for this machine. */
	let currentWorker: ServiceWorker | undefined;
	/** The connection was up at least once: until then a workbench started from kept files waits longer. */
	let everReady = session.link.state === 'ready';
	/** Something the workbench asked for failed before the connection was ever up: it starts over once it is. */
	let failedBeforeReady = false;
	/** The frame has a workbench in it that drew itself. */
	let shown = false;
	let launched = false;
	let paintTimer: ReturnType<typeof setInterval> | undefined;
	/** A workbench that is still starting was restarted for the computer's changes, or for being stuck: once each per launch. */
	let restartedForUpdate = false;
	let restartedForStall = false;
	/** Requests and sockets the frame asked this page for: a workbench that talks to its computer is alive. */
	let asked = 0;
	/** A newer worker that finished installing waits for the page: it is offered, then applied on request. */
	const watchForUpdate = (registration: ServiceWorkerRegistration) => {
		const offer = (worker: ServiceWorker | null) => {
			// Only a worker that replaces one: a first install is not an update.
			if (worker && registration.active && worker !== registration.active) {
				options.onUpdateReady?.(() => {
					// This page is not that worker's own (its frames are): it is loaded again once the worker took over.
					const reload = () => location.reload();
					const timer = setTimeout(reload, 4_000);
					worker.addEventListener('statechange', () => {
						if (worker.state === 'activated') {
							clearTimeout(timer);
							reload();
						}
					});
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
	/** What the card over the frame is up for: the link having given up, or the workbench not starting. */
	let cardFor: 'link' | 'start' | undefined;
	/** Since when the link is not ready; undefined while it is. */
	let downSince: number | undefined = session.link.state === 'ready' ? undefined : Date.now();
	let statusTimer: ReturnType<typeof setTimeout> | undefined;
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
		cardFor = undefined;
		overlay.hidden = true;
	};
	const back = { label: 'Your computers', run: onLeave };

	//#region Requests from the worker

	const headersFor = (asked: Iterable<[string, string]>) => workbenchRequestHeaders({ machine, host: location.host, token: session.token }, asked);

	/** A gzipped answer, undone here: the bytes over the connection are a quarter of the file. */
	const inflate = (res: Response): Response => {
		if (!res.body || res.headers.get('content-encoding') !== LINK_ENCODING || !CAN_INFLATE) {
			return res;
		}
		const headers = new Headers(res.headers);
		headers.delete('content-encoding');
		headers.delete('content-length');
		return new Response(res.body.pipeThrough(new DecompressionStream(LINK_ENCODING)), { status: res.status, statusText: res.statusText, headers });
	};

	async function onFetch(request: IFetchMessage): Promise<void> {
		const port = request.port;
		port.postMessage({ type: 'accepted' });
		asked++;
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
			const wait = request.patient ? PATIENT_LINK_WAIT_MS : everReady ? LINK_WAIT_MS : FIRST_LINK_WAIT_MS;
			const sendOnce = async () => {
				const headers = headersFor(request.headers);
				if (CAN_INFLATE && request.method === 'GET' && !headers.range) {
					headers['accept-encoding'] = LINK_ENCODING;
				}
				return inflate(await tunnelFetch(await session.link.whenReady(wait), request.path, {
					method: request.method,
					headers,
					body: request.body ? new Uint8Array(request.body) : undefined,
					signal: abort.signal,
				}));
			};
			// A request waits here for the connection, however it comes back. One that was already on
			// its way when the connection went is asked again on the next one only if asking twice
			// changes nothing on the computer (a read). Anything else is answered as failed: the
			// computer may have done it, and it is never sent a second time behind the person's back.
			const repeatable = request.method === 'GET' || request.method === 'HEAD';
			const send = async () => {
				for (let tries = 0; ; tries++) {
					try {
						return await sendOnce();
					} catch (err) {
						if (!repeatable || cancelled || tries >= LINK_RETRIES || (err as { code?: string } | undefined)?.code !== 'disconnected') {
							throw err;
						}
					}
				}
			};
			let res = await send();
			// The computer no longer takes this browser's token (it ran out or was replaced): a browser it
			// still trusts gets a new one, and the page asks again. Page loads only, one at a time: the
			// computer hands out few tokens an hour.
			let regranted = false;
			if (request.document && isSignedOut(res) && await regrant()) {
				await res.body?.cancel().catch(() => undefined);
				res = await send();
				regranted = true;
			}
			const renewed = res.headers.get('x-volt-session');
			if (renewed) {
				await session.setToken(renewed);
			}
			// The worker asking for the page as it is now, answered with "come back with the new
			// session" (the computer renewed it): asked once more, as a browser following it would.
			if (request.patient && renewed && res.status === 302 && isWorkbenchPage(machineRequest(new URL(res.headers.get('location') ?? '', location.origin).pathname)?.path ?? res.headers.get('location') ?? '')) {
				await res.body?.cancel().catch(() => undefined);
				res = await send();
			}
			// A workbench started from kept files ran on a session the computer no longer took: now
			// that there is a new one, it starts over.
			if (request.patient && regranted && res.status === 200) {
				failedBeforeReady = true;
				queueMicrotask(restartIfStale);
			}
			const headers = workbenchAnswerHeaders(res.headers as unknown as Iterable<[string, string]>, machine, [location.host]);
			if (cancelled) {
				return;
			}
			if (request.document && isHtml(res.headers.get('content-type')) && res.body) {
				const page = utf8(injectShim(await res.text()));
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
			if (!everReady && !request.patient) {
				failedBeforeReady = true;
			}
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
			asked++;
			// Before the connection was ever up (a workbench started from kept files), a socket waits
			// for it as long as a person would; one that gives up makes the workbench start over.
			const ready = everReady ? undefined : session.link.whenReady(FIRST_LINK_WAIT_MS);
			ready?.catch(() => { failedBeforeReady = true; });
			const socket = (ready ? session.link.socket(target.path, protocols, headersFor([]), FIRST_LINK_WAIT_MS) : session.link.socket(target.path, protocols, headersFor([]))) as unknown as ITunnelSocket;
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
		const data = event.data;
		if (data?.type === 'volt-machine-need-host' && data.machine === machine && event.source && 'postMessage' in event.source) {
			offerHost(event.source as ServiceWorker).catch(() => { /* the worker asks again when a request needs a host */ });
		} else if (data?.type === 'volt-machine-update' && data.machine === machine) {
			onMachineUpdate(String(data.reason));
		} else if (data?.type === 'volt-storage-full') {
			options.onStorageFull?.();
		}
	};

	/** Loads the workbench's page into the frame again (from what the worker keeps now, or the computer). */
	function restartFrame(): void {
		if (disposed || !launched) {
			return;
		}
		failedBeforeReady = false;
		shown = false;
		mark('frame-restart');
		let leaving: Document | null = null;
		try {
			leaving = frame.contentDocument;
			frame.contentWindow?.location.replace(workbenchUrl(machine));
		} catch {
			frame.src = workbenchUrl(machine);
		}
		watchPaint(leaving);
	}

	function restartIfStale(): void {
		if (failedBeforeReady && session.link.state === 'ready') {
			restartFrame();
		}
	}

	/**
	 * The worker found the computer's Volt is not what this browser kept. A workbench nobody has
	 * used yet (it is still starting behind the page's own frame) starts over on the new files; one
	 * in use is never reloaded under its user, who is offered it instead. `gone`: the computer
	 * refuses the page (this browser is signed out of it), so what it says is shown.
	 */
	function onMachineUpdate(reason: string): void {
		if (disposed || !launched) {
			return;
		}
		mark('machine-update', reason);
		if (reason === 'gone') {
			restartFrame();
		} else if (!shown) {
			// Once: a restart asks the computer again, and must not be restarted by its own answer.
			if (!restartedForUpdate) {
				restartedForUpdate = true;
				restartFrame();
			}
		} else if (reason === 'build' || reason === 'page' || reason === 'files') {
			options.onMachineUpdate?.(reason, restartFrame);
		}
	}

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
			worker.postMessage({ type: 'volt-machine-host', machine }, [channel.port2]);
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
		mark('worker-ready');
		if (disposed) {
			return;
		}
		// This browser keeps the computer's page and has its token: the workbench starts now, from
		// the browser's own copy, while the connection comes up beside it.
		const kept = session.token ? await askWorker<{ page?: boolean }>(worker, { type: 'volt-machine-kept', machine }, KEPT_ANSWER_MS) : undefined;
		if (disposed) {
			return;
		}
		if (kept?.page) {
			launch('kept');
			options.onKeptLaunch?.();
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
		launch('link');
	}

	/** Points the frame at the workbench. `kept`: from the browser's copy, before the connection is up. */
	function launch(how: 'kept' | 'link'): void {
		launched = true;
		element.dataset.state = 'ready';
		element.dataset.launch = how;
		drawStatus();
		frame.addEventListener('load', onFrameLoad);
		mark('frame-start', how);
		frame.src = workbenchUrl(machine);
		watchPaint();
	}

	let frameLoadedAt = 0;
	function onFrameLoad(): void {
		if (!disposed) {
			frameLoadedAt = Date.now();
			mark('frame-load');
		}
	}

	/**
	 * Shows the frame once there is something in it to see. The workbench's own page has only
	 * begun when it loads (its scripts run, and it waits for the computer before it draws): it is
	 * shown as soon as it has drawn itself, which it says with a mark of its own. Any other page
	 * (the computer's sign-in, "can't open this computer") is shown as it is, once it loaded.
	 * `leaving`: the page a restart replaces, which is not the one to look at.
	 */
	function watchPaint(leaving: Document | null = null): void {
		clearInterval(paintTimer);
		frameLoadedAt = 0;
		let looks = 0;
		let lastSeen = '';
		let quietLooks = 0;
		let looking = false;
		/**
		 * A starting workbench shows signs of life: files asked of the worker, and the marks it
		 * leaves as it starts. None for a while, with the connection up and nothing drawn, means
		 * it is stuck (the browser stopped the worker under it, a script did not arrive): it is
		 * started again once, from what is kept, and after that the page is told. Looks are counted,
		 * not seconds: a thread busy compiling takes no looks, and is not mistaken for stuck.
		 */
		const lookForLife = async () => {
			if (looking || !currentWorker) {
				return;
			}
			looking = true;
			const counts = await askWorker<{ kept?: number; link?: number }>(currentWorker, { type: 'volt-machine-stats', machine }, 1_000);
			looking = false;
			let marks = 0;
			let state = '';
			try {
				marks = frame.contentWindow?.performance.getEntriesByType('mark').length ?? 0;
				state = frame.contentDocument?.readyState ?? '';
			} catch {
				// another origin: the worker's counts alone
			}
			const seen = `${counts?.kept ?? 0}|${counts?.link ?? 0}|${marks}|${state}|${asked}`;
			if (seen !== lastSeen) {
				lastSeen = seen;
				quietLooks = 0;
				return;
			}
			if (++quietLooks < (restartedForStall ? STALL_LOOKS_AGAIN : STALL_LOOKS) || disposed || shown) {
				return;
			}
			quietLooks = 0;
			if (!restartedForStall) {
				restartedForStall = true;
				mark('frame-stalled');
				restartFrame();
			} else {
				clearInterval(paintTimer);
				options.onError?.('Volt did not start in this browser. Try again.');
			}
		};
		paintTimer = setInterval(() => {
			if (disposed || shown) {
				clearInterval(paintTimer);
				return;
			}
			if (++looks % Math.round(STALL_LOOK_MS / 50) === 0 && session.link.state === 'ready') {
				void lookForLife();
			}
			let doc: Document | null = null;
			let started = false;
			try {
				doc = frame.contentDocument;
				started = !!frame.contentWindow?.performance.getEntriesByName('code/didStartWorkbench').length;
			} catch {
				// another origin: nothing to look at
			}
			if (doc && doc === leaving) {
				// Still the page being replaced.
				return;
			}
			const workbench = !!doc?.getElementById('vscode-workbench-web-configuration');
			const drawn = !!doc?.querySelector('.monaco-workbench');
			if (frameLoadedAt ? (!workbench || drawn || Date.now() - frameLoadedAt > PAINT_WAIT_MS) : (drawn && started)) {
				clearInterval(paintTimer);
				shown = true;
				mark('workbench-shown');
				options.onLoaded?.();
			}
		}, 50);
	}

	//#endregion

	/**
	 * The one thing this page says about the connection (`linkStatus`): nothing, the quiet status
	 * (the bar, then the line with it, then "Try now" on it), or the card when the link gave up.
	 * Never two of them: the frame stays, and is not covered while the link comes back by itself.
	 */
	function drawStatus(): void {
		clearTimeout(statusTimer);
		statusTimer = undefined;
		if (disposed) {
			return;
		}
		const { link } = session;
		// Embedded: until the workbench is in the frame, the page around it says how it is going.
		const mine = !(options.embedded && element.dataset.state !== 'ready');
		const downFor = downSince === undefined ? 0 : Date.now() - downSince;
		const status = mine ? linkStatus({
			state: link.state, errorCode: link.error?.code, errorMessage: link.error?.message, online: navigator.onLine !== false,
			downForMs: downFor, name: session.computer.name, wasReady: everReady, site: SITE ? 'getvolt.dev' : 'Volt Web',
		}) : { surface: 'none' as const };
		// Nothing is in the frame yet (a page that shows no progress of its own, before the first
		// connection): there is no workbench to keep usable, so the same words go on the card, with
		// the way back. Still one thing.
		const empty = status.surface === 'status' && element.dataset.state !== 'ready';
		statusBar.hidden = status.surface !== 'status' || empty;
		statusPill.hidden = status.surface !== 'status' || empty || !status.pill;
		if (status.surface === 'status') {
			statusText.textContent = status.text;
			statusTry.hidden = !status.tryNow;
		}
		element.dataset.link = status.surface === 'status' ? 'reconnecting' : status.surface === 'card' ? 'failed' : 'ok';
		if (status.surface === 'card') {
			show(status.text, status.retry ? [{ label: 'Try again', primary: true, run: () => link.restart() }, back] : [back]);
			cardFor = 'link';
		} else if (status.surface === 'status' && empty) {
			show(status.text, status.tryNow ? [{ label: 'Try now', run: () => link.nudge('user') }, back] : [back]);
			cardFor = 'link';
		} else if (cardFor === 'link') {
			hide();
		}
		// Drawn again when what it says changes with time alone.
		const next = mine && downSince !== undefined && link.state !== 'failed' ? STATUS_STEPS_MS.find(step => step > downFor) : undefined;
		if (next !== undefined) {
			statusTimer = setTimeout(drawStatus, next - downFor + 1);
		}
	}
	const onNetwork = () => drawStatus();
	addEventListener('online', onNetwork);
	addEventListener('offline', onNetwork);

	const onLink = () => {
		if (session.link.state === 'ready') {
			if (!everReady) {
				everReady = true;
				mark('link-ready');
			}
			downSince = undefined;
			drawStatus();
			restartIfStale();
			return;
		}
		downSince ??= Date.now();
		drawStatus();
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
		cardFor = 'start';
	});

	return {
		element,
		dispose() {
			disposed = true;
			clearInterval(paintTimer);
			frame.removeEventListener('load', onFrameLoad);
			offLink();
			removeEventListener('pagehide', onPageHide);
			removeEventListener('pageshow', onPageShow);
			removeEventListener('online', onNetwork);
			removeEventListener('offline', onNetwork);
			clearTimeout(statusTimer);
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
