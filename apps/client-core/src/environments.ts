/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IWebSocketLike } from './connection';
import {
	AGENT_SERVER_PROTOCOL_VERSION, type IEnvironmentDescriptor, type IPairRequest, type IPairResponse, type IRefreshResponse, RemoteError, type RouteKind, type Role,
	VOLT_ENVIRONMENT_PATH, VOLT_LOCAL_SESSION_PATH, VOLT_PAIR_PATH, VOLT_REFRESH_PATH
} from './protocol';

/** One address a saved machine answers at (its LAN IP, its Tailscale IP, loopback). */
export interface IRoute {
	/** `http://192.168.1.20:47321`, or `https://...` for the server's network listener */
	readonly baseUrl: string;
	readonly kind: RouteKind;
	readonly lastOkAt?: number;
	/**
	 * The SHA-256 (base64url) of the certificate this route must present: the server's own
	 * self-signed one, learned from the pairing QR or link (`fp=`), never from the connection.
	 */
	readonly pin?: string;
	/**
	 * The computer's fixed link on a Volt Relay (`https://relay/c/<slug>`): `baseUrl` is the tunnel
	 * it pointed to last, and the link is asked again before each connection, since the tunnel's
	 * address changes when it restarts.
	 */
	readonly relay?: string;
	/**
	 * `link`: the address is the computer's Volt Link gateway (`https://<slug>.<domain>`), an
	 * ordinary https address with a public certificate, like a tunnel's: no pin.
	 */
	readonly via?: 'link';
}

/** A paired machine running Volt: where it is, and this device's key for it. */
export interface ISavedEnvironment {
	readonly environmentId: string;
	readonly label: string;
	readonly token: string;
	/** When `token` stops working unless refreshed; unknown for tokens from older servers. */
	readonly tokenExpiresAt?: number;
	readonly deviceId: string;
	readonly role: Role;
	readonly routes: readonly IRoute[];
	readonly addedAt: number;
	readonly lastConnectedAt?: number;
	readonly platform?: { readonly os: string; readonly arch: string };
}

//#region Pinned TLS

/**
 * What a platform provides to talk to a server's network listener, whose certificate no
 * authority signs: requests and sockets that go through only when the certificate hashes to
 * `pin`. React Native's own `fetch` and `WebSocket` can't do that, so the app registers a native
 * transport; without one, a pinned route is refused, never tried unpinned.
 */
export interface IPinnedTransport {
	fetch(url: string, pin: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<IFetchResponse>;
	createSocket(url: string, pin: string): IWebSocketLike;
}

let pinnedTransport: IPinnedTransport | undefined;

export function setPinnedTransport(transport: IPinnedTransport | undefined): void {
	pinnedTransport = transport;
}

export function hasPinnedTransport(): boolean {
	return !!pinnedTransport;
}

const PIN_UNSUPPORTED = 'This version of the app can\'t check your computer\'s certificate, so it won\'t connect over the network. Update the app, or connect through Tailscale Serve or a tunnel.';

const INSECURE_ADDRESS = 'Volt answers other devices only over its own secure connection. Pair again: scan the QR code in Volt\'s Add Device window on your computer, or paste its pairing link.';

/**
 * Whether `url` may carry a token: TLS (`https:`, `wss:`), or plain HTTP to this device itself.
 * Plain HTTP to any other address would send the token across the network in clear text, and
 * Volt serves the network only over TLS (B-24).
 */
export function isSecureOrLocal(url: string): boolean {
	const match = /^([a-z]+):\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
	if (!match) {
		return false;
	}
	const scheme = match[1].toLowerCase();
	if (scheme === 'https' || scheme === 'wss') {
		return true;
	}
	return (scheme === 'http' || scheme === 'ws') && classifyHost(match[2]) === 'loopback';
}

/**
 * A socket for `url`: through the pinned transport when the route has a pin. Refuses plain `ws:`
 * to another device, and a pin on anything but `wss:`.
 */
export function createRouteSocket(url: string, pin: string | undefined, fallback: (url: string) => IWebSocketLike): IWebSocketLike {
	if (!isSecureOrLocal(url) || (pin && !/^wss:/i.test(url))) {
		throw new RemoteError('InsecureAddress', INSECURE_ADDRESS);
	}
	if (!pin) {
		return fallback(url);
	}
	if (!pinnedTransport) {
		throw new RemoteError('PinUnsupported', PIN_UNSUPPORTED);
	}
	return pinnedTransport.createSocket(url, pin);
}

/** `fp=` values are base64url SHA-256 digests: 43 characters. */
export function isPin(value: string | null | undefined): value is string {
	return !!value && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * A pin as the certificate viewers (and Volt's Add Device window) show it: `AB:CD:...`, the 32
 * bytes of the SHA-256 in hex. Undefined for anything that isn't a pin.
 */
export function pinFingerprint(pin: string | undefined): string | undefined {
	if (!isPin(pin)) {
		return undefined;
	}
	const bytes: string[] = [];
	let buffer = 0;
	let bits = 0;
	for (const char of pin) {
		buffer = ((buffer << 6) | BASE64URL.indexOf(char)) & 0xffff;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			bytes.push(((buffer >> bits) & 0xff).toString(16).toUpperCase().padStart(2, '0'));
		}
	}
	return bytes.join(':');
}

//#endregion

export interface IEnvironmentCatalog {
	readonly version: 1;
	readonly environments: readonly ISavedEnvironment[];
	readonly activeId?: string;
}

export const EMPTY_CATALOG: IEnvironmentCatalog = { version: 1, environments: [] };

/** What a scanned QR or typed address means. */
export type PairingTarget =
	| { readonly kind: 'code'; readonly baseUrl: string; readonly code: string; readonly pin?: string; /** A fixed link on a Volt Relay: it says where the computer is now. */ readonly relay?: string; /** The address is a Volt Link gateway. */ readonly via?: 'link' }
	/** An owner token handed over directly (Volt's own "open in browser" link). */
	| { readonly kind: 'token'; readonly baseUrl: string; readonly token: string };

const ROUTE_RANK: Record<RouteKind, number> = { loopback: 0, lan: 1, tailnet: 2, public: 3 };

export function classifyHost(host: string): RouteKind {
	const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
	if (bare === 'localhost' || bare === '::1') {
		return 'loopback';
	}
	if (bare.endsWith('.ts.net')) {
		return 'tailnet';
	}
	if (bare.endsWith('.local') || bare.endsWith('.lan') || bare.endsWith('.home')) {
		return 'lan';
	}
	const parts = bare.split('.').map(Number);
	if (parts.length === 4 && parts.every(p => Number.isInteger(p) && p >= 0 && p <= 255)) {
		const [a, b] = parts;
		// Only an address literal is loopback (`127.0.0.1.example.com` is a name like any other).
		if (a === 127) {
			return 'loopback';
		}
		if (a === 100 && b >= 64 && b <= 127) {
			return 'tailnet';
		}
		if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
			return 'lan';
		}
	}
	return 'public';
}

export function routeRank(kind: RouteKind): number {
	return ROUTE_RANK[kind];
}

/**
 * Whether `host` is a computer's address on a Volt Link gateway: `<slug>.<domain>`, the slug being
 * the first 20 characters of the lowercase base32 SHA-256 of the computer's Volt Link id.
 */
export function isVoltLinkHost(host: string): boolean {
	const labels = host.toLowerCase().split('.');
	return labels.length >= 3 && /^[a-z2-7]{20}$/.test(labels[0]) && classifyHost(host) === 'public';
}

/** `Volt Link` for a route through a Volt Link gateway, else the name of its kind of network. */
export function routeLabel(kind: RouteKind, via?: IRoute['via']): string {
	if (via === 'link') {
		return 'Volt Link';
	}
	switch (kind) {
		case 'loopback': return 'This computer';
		case 'lan': return 'Local network';
		case 'tailnet': return 'Tailscale';
		case 'public': return 'Internet';
	}
}

/** `ABCD-EFGH` as typed or read: only letters and digits count. */
export function normalizeCode(code: string): string {
	return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatCode(code: string): string {
	const clean = normalizeCode(code);
	return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/**
 * `192.168.1.20:47321` → `http://192.168.1.20:47321`. IP literals and `.local` names are plain HTTP;
 * other host names are HTTPS (Tailscale Serve, a tunnel). Plain HTTP is used only for this device
 * itself ({@link isSecureOrLocal}): Volt on another computer is reached through its pairing link,
 * which carries its certificate's pin.
 */
export function normalizeBaseUrl(input: string): string | undefined {
	// Phone keyboards slip in spaces ("100. 68"), commas or ideographic dots for dots, and trailing punctuation.
	let text = input.replace(/\s+/g, '').replace(/[,，。、]/g, '.').replace(/[./]+$/, '');
	if (!text) {
		return undefined;
	}
	if (!/^[a-z]+:\/\//i.test(text)) {
		const host = text.split(/[/:]/)[0] ?? '';
		const kind = classifyHost(host);
		const secure = kind === 'public' || (kind === 'tailnet' && host.endsWith('.ts.net'));
		text = `${secure ? 'https' : 'http'}://${text}`;
	}
	try {
		const url = new URL(text);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') {
			return undefined;
		}
		return `${url.protocol}//${url.host}`;
	} catch {
		return undefined;
	}
}

/**
 * Reads what a QR code or a pasted link holds:
 * - `http://host:port/pair#code=ABCD2345` (the server's pairing link)
 * - `https://host:port/pair#code=ABCD2345&fp=<pin>` (its network listener, with the certificate's pin)
 * - `https://relay/c/<slug>#code=ABCD2345` (the computer's fixed link on a Volt Relay)
 * - `https://<slug>.<gateway>/pair#code=ABCD2345` (the computer's address on a Volt Link gateway)
 * - `volt://pair?url=<pairing link>` (the deep link form)
 * - `http://host:port/#token=<token>` (Volt's own browser link)
 */
export function parsePairingLink(text: string): PairingTarget | undefined {
	const raw = text.trim();
	if (!raw) {
		return undefined;
	}
	try {
		const deep = new URL(raw);
		if (deep.protocol === 'volt:' || deep.protocol === 'volt-mobile:') {
			const inner = deep.searchParams.get('url');
			return inner ? parsePairingLink(inner) : undefined;
		}
		if (deep.protocol !== 'http:' && deep.protocol !== 'https:') {
			return undefined;
		}
		const fragment = new URLSearchParams(deep.hash.replace(/^#/, ''));
		const code = fragment.get('code') ?? deep.searchParams.get('code');
		const pin = fragment.get('fp');
		// A network link opens in any browser over plain HTTP, and names the server's TLS listener and
		// its certificate pin beside the code: the app pairs over that pinned TLS connection instead.
		const tls = fragment.get('tls');
		if (deep.protocol === 'http:' && code && isPin(pin) && tls && /^\d{2,5}$/.test(tls) && Number(tls) <= 65535 && classifyHost(deep.hostname) !== 'loopback') {
			const host = deep.hostname.includes(':') && !deep.hostname.startsWith('[') ? `[${deep.hostname}]` : deep.hostname;
			if (normalizeCode(code).length >= 6) {
				return { kind: 'code', baseUrl: `https://${host}:${tls}`, code: normalizeCode(code), pin };
			}
		}
		const baseUrl = `${deep.protocol}//${deep.host}`;
		if (deep.protocol === 'https:' && RELAY_LINK_PATH.test(deep.pathname) && code && normalizeCode(code).length >= 6) {
			return { kind: 'code', baseUrl, code: normalizeCode(code), relay: `${baseUrl}${deep.pathname.replace(/\/+$/, '')}` };
		}
		if (code && normalizeCode(code).length >= 6) {
			// A Volt Link gateway has a public certificate, like a tunnel: a pin in its link is not one of this server's.
			if (deep.protocol === 'https:' && isVoltLinkHost(deep.hostname)) {
				return { kind: 'code', baseUrl, code: normalizeCode(code), via: 'link' };
			}
			return { kind: 'code', baseUrl, code: normalizeCode(code), ...(deep.protocol === 'https:' && isPin(pin) ? { pin } : {}) };
		}
		const token = fragment.get('token');
		if (token) {
			return { kind: 'token', baseUrl, token };
		}
	} catch {
		// not a URL
	}
	return undefined;
}

/** The path of a computer's fixed link; a relay behind a path prefix has it in front. */
const RELAY_LINK_PATH = /\/c\/[A-Za-z0-9_-]{16,64}\/?$/;

export function wsUrl(baseUrl: string): string {
	return `${baseUrl.replace(/^http/, 'ws')}/ws`;
}

//#region HTTP

interface IFetchResponse {
	readonly ok: boolean;
	readonly status: number;
	json(): Promise<unknown>;
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<IFetchResponse>;

function fetchImpl(): FetchLike {
	const f = (globalThis as unknown as { fetch?: FetchLike }).fetch;
	if (!f) {
		throw new Error('fetch is not available.');
	}
	return f;
}

async function request<T>(url: string, init: { method?: string; body?: unknown; timeoutMs?: number; pin?: string; token?: string } = {}): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 8_000);
	try {
		const fetchInit = {
			method: init.method ?? 'GET',
			headers: { ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
			...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
			signal: controller.signal,
		};
		if (!isSecureOrLocal(url) || (init.pin && !/^https:/i.test(url))) {
			throw new RemoteError('InsecureAddress', INSECURE_ADDRESS);
		}
		if (init.pin && !pinnedTransport) {
			throw new RemoteError('PinUnsupported', PIN_UNSUPPORTED);
		}
		const res = init.pin ? await pinnedTransport!.fetch(url, init.pin, fetchInit) : await fetchImpl()(url, fetchInit);
		const body = await res.json().catch(() => undefined) as { error?: string; message?: string } | undefined;
		if (!res.ok) {
			throw new RemoteError(body?.error ?? `http_${res.status}`, body?.message ?? `Volt answered ${res.status}.`);
		}
		return body as T;
	} catch (err) {
		if (err instanceof RemoteError) {
			throw err;
		}
		if ((err as { name?: string }).name === 'AbortError') {
			throw new RemoteError('Timeout', 'No answer. Check that this device is on the same network as your computer and that Volt is open.');
		}
		if ((err as { code?: string }).code === 'PinMismatch') {
			throw new RemoteError('PinMismatch', 'That address answered with a different certificate than the one you paired with. Pair again from Volt\'s Devices page on your computer.');
		}
		throw new RemoteError('Unreachable', 'Can\'t reach that address. Check the address and that both devices are on the same network.');
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Where the computer behind a relay's fixed link is now: the https address of its tunnel. The relay
 * only names an address; whether the right computer answers there is checked by the caller
 * ({@link probeEnvironment}) before any token is sent.
 */
export async function resolveRelayLink(link: string, timeoutMs = 6_000): Promise<{ readonly baseUrl: string; readonly environmentId: string; readonly name: string }> {
	const found = await request<{ url?: string | null; online?: boolean; environmentId?: string; name?: string }>(`${link}.json`, { timeoutMs }).catch(err => {
		throw err instanceof RemoteError && err.code === 'http_404'
			? new RemoteError('RelayLinkGone', 'This link no longer works. Open Add Device in Volt on your computer and scan the new code.')
			: err;
	});
	const name = found?.name || 'Your computer';
	if (!found?.url || typeof found.environmentId !== 'string') {
		throw new RemoteError('RelayOffline', `${name} is not connected to Volt Relay right now. Open Volt on it, then try again.`);
	}
	if (!/^https:\/\//i.test(found.url)) {
		throw new RemoteError('InsecureAddress', INSECURE_ADDRESS);
	}
	return { baseUrl: found.url.replace(/\/+$/, ''), environmentId: found.environmentId, name };
}

/** Asks an address which machine it is (no token is sent). A pinned address must present its certificate. */
export async function probeEnvironment(baseUrl: string, timeoutMs = 4_000, pin?: string): Promise<IEnvironmentDescriptor> {
	const descriptor = await request<IEnvironmentDescriptor>(`${baseUrl}${VOLT_ENVIRONMENT_PATH}`, { timeoutMs, ...(pin ? { pin } : {}) });
	if (!descriptor || typeof descriptor.environmentId !== 'string') {
		throw new RemoteError('NotVolt', 'That address is not a Volt agent server.');
	}
	if (descriptor.protocol !== AGENT_SERVER_PROTOCOL_VERSION) {
		throw new RemoteError('ProtocolMismatch', descriptor.protocol > AGENT_SERVER_PROTOCOL_VERSION
			? 'Volt on your computer is newer than this app. Update the app.'
			: 'Volt on your computer is older than this app. Update Volt.');
	}
	return descriptor;
}

export async function exchangePairingCode(baseUrl: string, code: string, client: IPairRequest['client'], pin?: string): Promise<IPairResponse> {
	const body: IPairRequest = { code: normalizeCode(code), client };
	return request<IPairResponse>(`${baseUrl}${VOLT_PAIR_PATH}`, { method: 'POST', body, timeoutMs: 10_000, ...(pin ? { pin } : {}) });
}

/** A token with less than this left is refreshed on the next connection. */
export const TOKEN_REFRESH_WHEN_LEFT_MS = 15 * 24 * 60 * 60 * 1000;

/** Whether a saved environment's token should be refreshed now (unknown expiry: yes, once). */
export function tokenNeedsRefresh(env: ISavedEnvironment, now = Date.now()): boolean {
	return env.tokenExpiresAt === undefined || env.tokenExpiresAt - now < TOKEN_REFRESH_WHEN_LEFT_MS;
}

/**
 * The device's next token from the server at `route`. The old token keeps working for a
 * minute. Rejects with the server's error (401: the device was removed; 404: an older server
 * whose tokens don't expire).
 */
export async function refreshDeviceToken(route: IRoute, token: string): Promise<IRefreshResponse> {
	const refreshed = await request<IRefreshResponse>(`${route.baseUrl}${VOLT_REFRESH_PATH}`, { method: 'POST', body: {}, token, timeoutMs: 8_000, ...(route.pin ? { pin: route.pin } : {}) });
	if (!refreshed || typeof refreshed.token !== 'string' || typeof refreshed.expiresAt !== 'number') {
		throw new RemoteError('BadResponse', 'Volt answered the token refresh with something else.');
	}
	return refreshed;
}

/** The browser on the machine Volt runs on signs itself in (loopback only). */
export async function requestLocalSession(baseUrl: string): Promise<IPairResponse> {
	return request<IPairResponse>(`${baseUrl}${VOLT_LOCAL_SESSION_PATH}`, { method: 'POST', body: {}, timeoutMs: 6_000 });
}

/**
 * Pairs with a machine: checks what it is, spends the code, and returns the environment to save.
 * Pairing the same machine again (over Tailscale after the LAN) adds a route to the saved entry.
 */
export async function pairEnvironment(target: PairingTarget, client: IPairRequest['client'], existing?: readonly ISavedEnvironment[]): Promise<ISavedEnvironment> {
	const pin = target.kind === 'code' ? target.pin : undefined;
	const relay = target.kind === 'code' ? target.relay : undefined;
	const baseUrl = relay ? (await resolveRelayLink(relay)).baseUrl : target.baseUrl;
	// A tunnel on the internet takes longer to answer the first time than an address on this network.
	const host = new URL(baseUrl).hostname;
	const link = !relay && baseUrl.startsWith('https:') && ((target.kind === 'code' && target.via === 'link') || isVoltLinkHost(host));
	const descriptor = await probeEnvironment(baseUrl, relay || link ? 10_000 : undefined, pin);
	const route: IRoute = { baseUrl, kind: classifyHost(host), lastOkAt: Date.now(), ...(pin ? { pin } : {}), ...(relay ? { relay } : {}), ...(link ? { via: 'link' as const } : {}) };
	const known = existing?.find(env => env.environmentId === descriptor.environmentId);
	if (target.kind === 'token') {
		return {
			environmentId: descriptor.environmentId,
			label: descriptor.label,
			token: target.token,
			deviceId: known?.deviceId ?? 'owner',
			role: 'owner',
			routes: mergeRoutes(known?.routes ?? [], [route]),
			addedAt: known?.addedAt ?? Date.now(),
			platform: descriptor.platform,
		};
	}
	const paired = await exchangePairingCode(baseUrl, target.code, client, pin);
	if (paired.environmentId !== descriptor.environmentId) {
		throw new RemoteError('Mismatch', 'The address changed machines while pairing. Try again.');
	}
	return {
		environmentId: paired.environmentId,
		label: descriptor.label,
		token: paired.token,
		...(typeof paired.expiresAt === 'number' ? { tokenExpiresAt: paired.expiresAt } : {}),
		deviceId: paired.deviceId,
		role: paired.role,
		routes: mergeRoutes(known?.routes ?? [], [route]),
		addedAt: known?.addedAt ?? Date.now(),
		platform: descriptor.platform,
	};
}

export function mergeRoutes(current: readonly IRoute[], added: readonly IRoute[]): IRoute[] {
	// A relay's link is one route, whatever address it points to today.
	const keyOf = (route: IRoute) => route.relay ?? route.baseUrl;
	const byUrl = new Map(current.map(route => [keyOf(route), route]));
	for (const route of added) {
		byUrl.set(keyOf(route), { ...byUrl.get(keyOf(route)), ...route });
	}
	return [...byUrl.values()].sort((a, b) => routeRank(a.kind) - routeRank(b.kind));
}

/**
 * The best route that answers as this machine right now: every route is probed at once (no
 * token is sent), and only one that answers with the saved environment id is used, best kind
 * first. Throws when none answers.
 */
export async function chooseRoute(env: ISavedEnvironment, timeoutMs = 2_500): Promise<IRoute> {
	if (env.routes.length === 1 && !env.routes[0].relay) {
		return env.routes[0];
	}
	let relayError: RemoteError | undefined;
	const results = await Promise.all(env.routes.map(async saved => {
		try {
			let route = saved;
			if (saved.relay) {
				try {
					route = { ...saved, baseUrl: (await resolveRelayLink(saved.relay)).baseUrl };
				} catch (err) {
					// The relay is down or says the computer left: its last address may still answer.
					relayError = err instanceof RemoteError ? err : undefined;
				}
			}
			const descriptor = await probeEnvironment(route.baseUrl, route.relay || route.via === 'link' ? 8_000 : timeoutMs, route.pin);
			return descriptor.environmentId === env.environmentId ? route : undefined;
		} catch {
			return undefined;
		}
	}));
	const answering = results.filter((route): route is IRoute => !!route).sort((a, b) => routeRank(a.kind) - routeRank(b.kind));
	if (!answering.length) {
		if (relayError && env.routes.length === 1) {
			throw relayError;
		}
		throw new RemoteError('Unreachable', `Can't reach ${env.label}. Make sure Volt is open and this device is on the same network.`);
	}
	return answering[0];
}

//#endregion

//#region Catalog

export function upsertEnvironment(catalog: IEnvironmentCatalog, env: ISavedEnvironment, activate = true): IEnvironmentCatalog {
	const others = catalog.environments.filter(e => e.environmentId !== env.environmentId);
	return { version: 1, environments: [...others, env], activeId: activate ? env.environmentId : catalog.activeId };
}

export function removeEnvironment(catalog: IEnvironmentCatalog, environmentId: string): IEnvironmentCatalog {
	const environments = catalog.environments.filter(e => e.environmentId !== environmentId);
	const activeId = catalog.activeId === environmentId ? environments[0]?.environmentId : catalog.activeId;
	return { version: 1, environments, ...(activeId ? { activeId } : {}) };
}

export function activeEnvironment(catalog: IEnvironmentCatalog): ISavedEnvironment | undefined {
	return catalog.environments.find(e => e.environmentId === catalog.activeId) ?? catalog.environments[0];
}

export function parseCatalog(json: string | null | undefined): IEnvironmentCatalog {
	if (!json) {
		return EMPTY_CATALOG;
	}
	try {
		const value = JSON.parse(json) as Partial<IEnvironmentCatalog>;
		if (value.version === 1 && Array.isArray(value.environments)) {
			return {
				version: 1,
				environments: value.environments.filter(e => e && typeof e.environmentId === 'string' && typeof e.token === 'string' && Array.isArray(e.routes)),
				...(typeof value.activeId === 'string' ? { activeId: value.activeId } : {}),
			};
		}
	} catch {
		// a corrupt catalog starts over
	}
	return EMPTY_CATALOG;
}

//#endregion
