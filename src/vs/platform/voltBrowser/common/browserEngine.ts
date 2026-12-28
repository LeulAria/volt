/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The browser engine: Volt's in-app browser for a workbench in a browser tab, which has no
// `<webview>`. The agent server starts Volt's own Electron binary with offscreen pages (the engine
// process) and talks to it over a local pipe; the page in the browser tab draws the frames it
// streams and forwards input. This file is what both ends and the page agree on.

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const VOLT_BROWSER_ENGINE_CHANNEL_NAME = 'voltBrowserEngine';

/** Set for the engine process: the pipe to connect to, the secret to say first, and its profile folder. */
export const BROWSER_ENGINE_PIPE_ENV = 'VOLT_BROWSER_ENGINE_PIPE';
export const BROWSER_ENGINE_TOKEN_ENV = 'VOLT_BROWSER_ENGINE_TOKEN';
export const BROWSER_ENGINE_DATA_ENV = 'VOLT_BROWSER_ENGINE_DATA';

/** The local ports of the computer, shown through the agent server: `/proxy/<port>/...`. */
export const BROWSER_PROXY_BASE_PATH = '/proxy';

export interface IBrowserEngineViewOptions {
	readonly partition?: string;
	readonly userAgent?: string;
	readonly width: number;
	readonly height: number;
}

/** What a view's synchronous getters answer from (`getURL`, `canGoBack`, ...), sent with every event. */
export interface IBrowserEngineViewState {
	readonly url: string;
	readonly title: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
}

/**
 * One event of a view: a `<webview>` event by its name with its fields (`did-navigate` with `url`),
 * or `frame`, a painted frame (`data`: base64 JPEG, with its `width` and `height` in CSS pixels).
 */
export interface IBrowserEngineViewEvent {
	readonly type: string;
	readonly detail?: Record<string, unknown>;
	readonly state?: IBrowserEngineViewState;
}

export interface IBrowserEngineStatus {
	readonly available: boolean;
	/** Why not, when it is not. */
	readonly reason?: string;
}

/** Calls a view answers, by name: the `<webview>` methods the in-app browser uses. */
export const BROWSER_ENGINE_VIEW_CALLS: ReadonlySet<string> = new Set([
	'loadURL', 'goBack', 'goForward', 'reload', 'reloadIgnoringCache', 'stop', 'executeJavaScript', 'sendInputEvent',
	'insertText', 'capturePage', 'setZoomFactor', 'setUserAgent', 'setSize', 'cut', 'copy', 'paste', 'selectAll', 'focus',
]);

/** `IVoltBrowserService` calls the engine answers (they need a page's session or its DevTools protocol). */
export const BROWSER_ENGINE_PAGE_CALLS: ReadonlySet<string> = new Set([
	'setSandboxBrowserRules', 'clearData', 'siteData', 'clearSiteData', 'setColorScheme', 'importCookies', 'setFocusEmulation',
	'setNetworkMocks', 'getMockHits', 'emulate', 'captureFullPage',
]);

export const IVoltBrowserEngineService = createDecorator<IVoltBrowserEngineService>('voltBrowserEngineService');

/** The engine's pages, for the workbench in a browser tab (over the server connection). */
export interface IVoltBrowserEngineService {
	readonly _serviceBrand: undefined;

	/** Starts the engine if it is not running and says whether this computer can run it. */
	status(): Promise<IBrowserEngineStatus>;
	/** Opens a page under an id the caller chose (so it can listen first). Resolves to its web contents id. */
	createView(viewId: string, options: IBrowserEngineViewOptions): Promise<number>;
	destroyView(viewId: string): Promise<void>;
	/** One of {@link BROWSER_ENGINE_VIEW_CALLS}. */
	callView(viewId: string, method: string, args: unknown[]): Promise<unknown>;
	/** The view's events, from before it is created. */
	onViewEvent(viewId: string): Event<IBrowserEngineViewEvent>;
}

//#region The pipe's protocol

/** A request (`id`, `method`, `args`), its answer (`id`, `result` or `error`) or an event (`event`, `args`). */
export interface IBrowserEngineMessage {
	readonly id?: number;
	readonly method?: string;
	readonly event?: string;
	readonly args?: unknown[];
	readonly result?: unknown;
	readonly error?: string;
}

/** Messages on a byte stream: a decimal byte length, a newline, then that much UTF-8 JSON. */
export function encodeEngineMessage(message: IBrowserEngineMessage): Uint8Array {
	const body = new TextEncoder().encode(JSON.stringify(message));
	const head = new TextEncoder().encode(`${body.byteLength}\n`);
	const out = new Uint8Array(head.byteLength + body.byteLength);
	out.set(head, 0);
	out.set(body, head.byteLength);
	return out;
}

/** The largest message taken (a full-page screenshot is a few MB as base64). */
const MAX_MESSAGE_BYTES = 256 * 1024 * 1024;

/** Reads {@link encodeEngineMessage}'s framing back, however the stream cut it into chunks. */
export class BrowserEngineDecoder {

	private chunks: Uint8Array[] = [];
	private buffered = 0;
	private need: number | undefined;

	/** The messages completed by this chunk. Throws on a stream that is not this protocol. */
	push(chunk: Uint8Array): IBrowserEngineMessage[] {
		this.chunks.push(chunk);
		this.buffered += chunk.byteLength;
		const out: IBrowserEngineMessage[] = [];
		for (; ;) {
			if (this.need === undefined) {
				const all = this.take(this.buffered);
				const newline = all.indexOf(10);
				if (newline < 0) {
					if (all.byteLength > 16) {
						throw new Error('browser engine: bad frame header');
					}
					this.unshift(all);
					return out;
				}
				const length = Number(new TextDecoder().decode(all.subarray(0, newline)));
				if (!Number.isInteger(length) || length < 0 || length > MAX_MESSAGE_BYTES) {
					throw new Error('browser engine: bad frame length');
				}
				this.need = length;
				this.unshift(all.subarray(newline + 1));
			}
			if (this.buffered < this.need) {
				return out;
			}
			const body = this.take(this.need);
			this.need = undefined;
			out.push(JSON.parse(new TextDecoder().decode(body)) as IBrowserEngineMessage);
		}
	}

	private take(count: number): Uint8Array {
		const all = new Uint8Array(this.buffered);
		let offset = 0;
		for (const chunk of this.chunks) {
			all.set(chunk, offset);
			offset += chunk.byteLength;
		}
		this.chunks = [];
		this.buffered = 0;
		this.unshift(all.subarray(count));
		return all.subarray(0, count);
	}

	private unshift(rest: Uint8Array): void {
		if (rest.byteLength) {
			this.chunks.unshift(rest);
			this.buffered += rest.byteLength;
		}
	}
}

export interface IBrowserEngineTransport {
	send(bytes: Uint8Array): void;
}

/**
 * One end of the pipe: calls the other end and answers its calls, and passes events both ways.
 * Feed it what arrives with {@link receive}; {@link close} fails every call still waiting.
 */
export class BrowserEnginePeer {

	private readonly decoder = new BrowserEngineDecoder();
	private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
	private nextId = 1;
	private closed: string | undefined;

	constructor(
		private readonly transport: IBrowserEngineTransport,
		private readonly handlers: {
			call?(method: string, args: unknown[]): unknown;
			event?(name: string, args: unknown[]): void;
		},
	) { }

	call<T>(method: string, ...args: unknown[]): Promise<T> {
		if (this.closed !== undefined) {
			return Promise.reject(new Error(this.closed));
		}
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
			this.transport.send(encodeEngineMessage({ id, method, args }));
		});
	}

	emit(event: string, ...args: unknown[]): void {
		if (this.closed === undefined) {
			this.transport.send(encodeEngineMessage({ event, args }));
		}
	}

	receive(chunk: Uint8Array): void {
		for (const message of this.decoder.push(chunk)) {
			this.handle(message);
		}
	}

	close(reason: string): void {
		if (this.closed !== undefined) {
			return;
		}
		this.closed = reason;
		for (const waiting of this.pending.values()) {
			waiting.reject(new Error(reason));
		}
		this.pending.clear();
	}

	private handle(message: IBrowserEngineMessage): void {
		if (typeof message.event === 'string') {
			this.handlers.event?.(message.event, message.args ?? []);
			return;
		}
		if (typeof message.id !== 'number') {
			return;
		}
		const id = message.id;
		if (typeof message.method === 'string') {
			const method = message.method;
			const reply = (body: IBrowserEngineMessage) => {
				if (this.closed === undefined) {
					this.transport.send(encodeEngineMessage({ id, ...body }));
				}
			};
			new Promise(resolve => {
				if (!this.handlers.call) {
					throw new Error(`browser engine: nothing answers ${method}`);
				}
				resolve(this.handlers.call(method, message.args ?? []));
			}).then(result => reply({ result: result ?? null }), err => reply({ error: err instanceof Error ? err.message : String(err) }));
			return;
		}
		const waiting = this.pending.get(id);
		if (!waiting) {
			return;
		}
		this.pending.delete(id);
		if (typeof message.error === 'string') {
			waiting.reject(new Error(message.error));
		} else {
			waiting.resolve(message.result ?? undefined);
		}
	}
}

//#endregion

//#region The proxy's addresses

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;

/** `http://localhost:5173/a?b` as the agent server shows it: `/proxy/5173/a?b`. Undefined for any other address. */
export function toProxiedPath(url: string): string | undefined {
	let target: URL;
	try {
		target = new URL(url);
	} catch {
		return undefined;
	}
	if (target.protocol !== 'http:' || !LOCAL_HOST.test(target.hostname)) {
		return undefined;
	}
	const port = Number(target.port || '80');
	return `${BROWSER_PROXY_BASE_PATH}/${port}${target.pathname}${target.search}${target.hash}`;
}

/** The local address a proxied path stands for (`/proxy/5173/a` is `http://localhost:5173/a`), or undefined. */
export function fromProxiedPath(pathAndQuery: string): string | undefined {
	const match = /^\/proxy\/(\d{1,5})(\/[^]*|[?#][^]*)?$/.exec(pathAndQuery);
	if (!match) {
		return undefined;
	}
	const rest = match[2] ?? '/';
	return `http://localhost:${Number(match[1])}${rest.startsWith('/') ? rest : `/${rest}`}`;
}

//#endregion
