/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as http from 'http';
import { connect, type Socket } from 'net';
import { BROWSER_PROXY_BASE_PATH } from '../../../platform/voltBrowser/common/browserEngine.js';

/** Headers of one hop, never passed on. */
const HOP_HEADERS: ReadonlySet<string> = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;
const UPSTREAM_TIMEOUT_MS = 120_000;

export interface IBrowserProxyTarget {
	readonly port: number;
	/** The path and query the local server is asked for. */
	readonly path: string;
}

/** `/proxy/5173/a?b` is port 5173, `/a?b`. Undefined for anything that is not a proxied address. */
export function parseProxyTarget(url: string | undefined): IBrowserProxyTarget | undefined {
	const match = /^\/proxy\/(\d{1,5})(?=[/?]|$)([^]*)$/.exec(url ?? '');
	if (!match) {
		return undefined;
	}
	const port = Number(match[1]);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		return undefined;
	}
	const rest = match[2];
	return { port, path: rest.startsWith('/') ? rest : `/${rest}` };
}

/** Whether the address is under the proxy at all (so a bad one is answered here, not by another route). */
export function isProxyPath(url: string | undefined): boolean {
	const path = (url ?? '').split('?')[0];
	return path === BROWSER_PROXY_BASE_PATH || path.startsWith(`${BROWSER_PROXY_BASE_PATH}/`);
}

/**
 * A redirect of the local server, as the browser must follow it through the proxy: its own
 * origin and root-relative paths go back under `/proxy/<port>`, another local port under that
 * port's; relative paths and other sites stay.
 */
export function rewriteLocation(location: string, port: number): string {
	if (location.startsWith('//')) {
		return location;
	}
	if (location.startsWith('/')) {
		return `${BROWSER_PROXY_BASE_PATH}/${port}${location}`;
	}
	try {
		const target = new URL(location);
		if (target.protocol === 'http:' && LOOPBACK_HOST.test(target.hostname)) {
			return `${BROWSER_PROXY_BASE_PATH}/${Number(target.port || '80')}${target.pathname}${target.search}${target.hash}`;
		}
	} catch {
		// A relative path: the browser resolves it under the proxied address.
	}
	return location;
}

function withoutCookies(header: string | undefined, names: ReadonlySet<string>): string | undefined {
	const kept = (header ?? '').split(';').map(part => part.trim()).filter(part => part && !names.has(part.split('=')[0].trim()));
	return kept.length ? kept.join('; ') : undefined;
}

/**
 * The request as the local server gets it: addressed to itself (`Host`, `Origin`, `Referer` name
 * its own port, as a browser on the computer would), without the hop's headers and without Volt's
 * own cookies (the session that let the request in is never shown to the proxied app).
 */
export function proxyRequestHeaders(headers: http.IncomingHttpHeaders, port: number, ownCookies: ReadonlySet<string>): http.OutgoingHttpHeaders {
	const out: http.OutgoingHttpHeaders = {};
	const origin = `http://localhost:${port}`;
	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined || HOP_HEADERS.has(name) || name === 'host' || name === 'cookie' || name.startsWith('x-forwarded-')) {
			continue;
		}
		if (name === 'origin') {
			out[name] = origin;
		} else if (name === 'referer') {
			const referer = Array.isArray(value) ? value[0] : value;
			try {
				const parsed = new URL(referer);
				const target = parseProxyTarget(parsed.pathname + parsed.search);
				out[name] = target ? `http://localhost:${target.port}${target.path}` : origin;
			} catch {
				out[name] = origin;
			}
		} else {
			out[name] = value;
		}
	}
	out['host'] = `localhost:${port}`;
	const cookie = withoutCookies(headers.cookie, ownCookies);
	if (cookie) {
		out['cookie'] = cookie;
	}
	return out;
}

/**
 * The answer as the browser gets it: redirects go back through the proxy, the headers that keep
 * a page out of a frame go (the page is shown in the Browser tab's frame; this is the computer's
 * own local server, never another site), and cookies are scoped to the proxied port's path and
 * can never replace one of Volt's own.
 */
export function proxyResponseHeaders(headers: http.IncomingHttpHeaders, port: number, ownCookies: ReadonlySet<string>): http.OutgoingHttpHeaders {
	const out: http.OutgoingHttpHeaders = {};
	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined || HOP_HEADERS.has(name) || name === 'x-frame-options') {
			continue;
		}
		if (name === 'location' || name === 'content-location') {
			out[name] = rewriteLocation(Array.isArray(value) ? value[0] : value, port);
		} else if (name === 'content-security-policy' || name === 'content-security-policy-report-only') {
			const policies = (Array.isArray(value) ? value : [value]).map(policy => policy.split(';').map(part => part.trim()).filter(part => part && !/^frame-ancestors(\s|$)/i.test(part)).join('; ')).filter(Boolean);
			if (policies.length) {
				// Several policies in one header are a comma-separated list.
				out[name] = policies.join(', ');
			}
		} else if (name === 'set-cookie') {
			const cookies = (Array.isArray(value) ? value : [value]).filter(cookie => !ownCookies.has(cookie.split('=')[0].trim())).map(cookie => {
				const parts = cookie.split(';').map(part => part.trim()).filter(part => part && !/^domain=/i.test(part));
				let scoped = false;
				const next = parts.map(part => {
					const path = /^path=(.*)$/i.exec(part);
					if (!path) {
						return part;
					}
					scoped = true;
					return `Path=${BROWSER_PROXY_BASE_PATH}/${port}${path[1].startsWith('/') ? path[1] : `/${path[1]}`}`;
				});
				if (!scoped) {
					next.push(`Path=${BROWSER_PROXY_BASE_PATH}/${port}/`);
				}
				return next.join('; ');
			});
			if (cookies.length) {
				out[name] = cookies;
			}
		} else {
			out[name] = value;
		}
	}
	return out;
}

export interface IServerBrowserProxyOptions {
	/** Whether the request is the owner's: a paired device's session. Nobody else reaches a local port. */
	readonly isOwner: (req: http.IncomingMessage) => boolean;
	/** Whether a socket upgrade comes from this server's own pages (not another site's page). */
	readonly sameOrigin: (req: http.IncomingMessage) => boolean;
	/** Ports that are never proxied: the agent server's own listeners. */
	readonly ownPorts: () => readonly number[];
	/** Volt's own cookies, kept from the proxied app. */
	readonly ownCookies: readonly string[];
}

/**
 * The computer's local ports through the agent server (`/proxy/<port>/...`), so the Browser tab of
 * a workbench in a browser on another device shows a dev server that listens on loopback only.
 * Loopback only: the computer is never a way into its network.
 */
export class ServerBrowserProxy {

	private readonly ownCookies: ReadonlySet<string>;

	constructor(private readonly options: IServerBrowserProxyOptions) {
		this.ownCookies = new Set(options.ownCookies);
	}

	/** Answers `/proxy/...`. False for any other path. */
	handleHttp(req: http.IncomingMessage, res: http.ServerResponse): boolean {
		if (!isProxyPath(req.url)) {
			return false;
		}
		const target = this.target(req);
		if (typeof target === 'number') {
			res.writeHead(target, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(target === 401 ? 'Sign in to Volt first.' : 'Not a local port Volt can show.');
			return true;
		}
		const upstream = http.request({
			host: 'localhost',
			port: target.port,
			method: req.method,
			path: target.path,
			headers: proxyRequestHeaders(req.headers, target.port, this.ownCookies),
			timeout: UPSTREAM_TIMEOUT_MS,
		}, answer => {
			res.writeHead(answer.statusCode ?? 502, answer.statusMessage, proxyResponseHeaders(answer.headers, target.port, this.ownCookies));
			answer.pipe(res);
			answer.on('error', () => res.destroy());
		});
		upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
		upstream.on('error', err => {
			if (res.headersSent) {
				res.destroy();
				return;
			}
			const refused = (err as NodeJS.ErrnoException).code === 'ECONNREFUSED';
			res.writeHead(refused ? 502 : 504, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(refused ? `Nothing is listening on port ${target.port} of this computer.` : `Port ${target.port} did not answer.`);
		});
		res.on('close', () => upstream.destroy());
		req.pipe(upstream);
		return true;
	}

	/** A WebSocket (or any upgrade) under `/proxy/...`, passed to the local port. False for any other path. */
	handleUpgrade(req: http.IncomingMessage, socket: Socket, head?: Buffer): boolean {
		if (!isProxyPath(req.url)) {
			return false;
		}
		const target = this.options.sameOrigin(req) ? this.target(req) : 403;
		if (typeof target === 'number') {
			socket.end(`HTTP/1.1 ${target} ${target === 401 ? 'Unauthorized' : target === 403 ? 'Forbidden' : 'Not Found'}\r\nConnection: close\r\n\r\n`);
			return true;
		}
		const upstream = connect({ host: 'localhost', port: target.port });
		const headers = proxyRequestHeaders(req.headers, target.port, this.ownCookies);
		headers['connection'] = 'Upgrade';
		headers['upgrade'] = req.headers.upgrade ?? 'websocket';
		upstream.on('connect', () => {
			const lines = [`${req.method ?? 'GET'} ${target.path} HTTP/1.1`];
			for (const [name, value] of Object.entries(headers)) {
				for (const item of Array.isArray(value) ? value : [value]) {
					if (item !== undefined && !/[\r\n]/.test(String(item))) {
						lines.push(`${name}: ${item}`);
					}
				}
			}
			upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
			if (head?.length) {
				upstream.write(head);
			}
			// From here the two ends speak to each other: the handshake's answer and the frames.
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
		upstream.on('error', () => {
			if (socket.writable && !upstream.bytesRead) {
				socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
			} else {
				socket.destroy();
			}
		});
		socket.on('error', () => upstream.destroy());
		socket.on('close', () => upstream.destroy());
		upstream.on('close', () => socket.destroy());
		return true;
	}

	private target(req: http.IncomingMessage): IBrowserProxyTarget | number {
		if (!this.options.isOwner(req)) {
			return 401;
		}
		const target = parseProxyTarget(req.url);
		if (!target || this.options.ownPorts().includes(target.port)) {
			return 404;
		}
		return target;
	}
}
