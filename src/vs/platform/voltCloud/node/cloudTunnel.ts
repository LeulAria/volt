/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// One machine's tunnel: a listener on this computer's loopback that carries HTTP and WebSocket
// connections to the machine's Volt server over TLS, checking the server's certificate against
// the SHA-256 pinned when the machine was set up. A connection is served only when its first
// request carries a single-use ticket; the tunnel removes the ticket and signs the request in
// with the machine's session itself, so the device token never reaches a window.

import { randomBytes } from 'crypto';
import * as http from 'http';
import type { AddressInfo, Socket } from 'net';
import type { Duplex } from 'stream';
import { connectPinned, PinMismatchError } from '../../voltListeners/node/listenerTls.js';
import { VOLT_TUNNEL_TICKET_QUERY } from '../common/voltCloud.js';

/** The server's cookie for a paired device (serverWorkbench.ts). */
const SESSION_COOKIE = 'volt-session';
const LOOPBACK = '127.0.0.1';
export const TUNNEL_TICKET_TTL_MS = 60_000;

export interface ICloudTunnelTarget {
	/** The machine's tailnet address. */
	readonly host: string;
	/** The server's TLS listener. */
	readonly port: number;
	/** SHA-256 of the server's certificate (DER), base64url. */
	readonly pin: string;
	/** The paired device token this computer holds for the machine. */
	readonly deviceToken: string;
}

/** Header pairs as the object `http.request` takes; a name given twice keeps both values. */
function headerObject(pairs: readonly string[]): Record<string, string | string[]> {
	const headers: Record<string, string | string[]> = {};
	for (let i = 0; i + 1 < pairs.length; i += 2) {
		const existing = headers[pairs[i]];
		headers[pairs[i]] = existing === undefined ? pairs[i + 1] : [...(Array.isArray(existing) ? existing : [existing]), pairs[i + 1]];
	}
	return headers;
}

/** What a forwarded request adds or changes on its way to the machine and back. */
export interface IMachineForwardOptions {
	/** Told of the connection to the machine, to close it with the forwarder. */
	readonly track?: (socket: Duplex) => void;
	/** Headers added for the machine (a proxy's `X-Forwarded-Prefix`); the request's own of that name are dropped. */
	readonly headers?: Readonly<Record<string, string>>;
	/** A redirect the machine answers with, as the browser must follow it (a proxy's path prefix). */
	readonly location?: (location: string) => string;
}

/** The pinned TLS connection to the machine's server. */
export function connectMachine(target: ICloudTunnelTarget, onPinMismatch?: () => void) {
	return connectPinned(target.host, target.port, target.pin).catch(error => {
		if (error instanceof PinMismatchError) {
			onPinMismatch?.();
		}
		throw error;
	});
}

/**
 * The request's headers as the machine must see them: its own Host and Origin (it accepts a
 * page's request only from its own origin) and exactly one cookie, the session.
 */
function machineHeaders(target: ICloudTunnelTarget, req: http.IncomingMessage, extra: Readonly<Record<string, string>> = {}): string[] {
	const authority = `${target.host}:${target.port}`;
	const added = new Set(Object.keys(extra).map(name => name.toLowerCase()));
	const headers: string[] = [];
	for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
		const name = req.rawHeaders[i];
		const lower = name.toLowerCase();
		if (lower === 'host' || lower === 'cookie' || added.has(lower)) {
			continue;
		}
		headers.push(name, lower === 'origin' ? `https://${authority}` : req.rawHeaders[i + 1]);
	}
	for (const [name, value] of Object.entries(extra)) {
		headers.push(name, value);
	}
	headers.push('Host', authority, 'Cookie', `${SESSION_COOKIE}=${target.deviceToken}`);
	return headers;
}

/** One HTTP request to the machine's server and its answer back, signed in with this computer's session. */
export function forwardMachineRequest(connect: () => Promise<Duplex>, target: ICloudTunnelTarget, req: http.IncomingMessage, res: http.ServerResponse, path: string, options: IMachineForwardOptions = {}): void {
	const fail = () => {
		if (!res.headersSent) {
			res.writeHead(502, { 'Content-Type': 'text/plain' });
		}
		res.end();
	};
	connect().then(upstream => {
		options.track?.(upstream);
		const forward = http.request({ createConnection: () => upstream, setHost: false, method: req.method, path, headers: headerObject(machineHeaders(target, req, options.headers)) }, answer => {
			const headers: string[] = [];
			for (let i = 0; i + 1 < answer.rawHeaders.length; i += 2) {
				const lower = answer.rawHeaders[i].toLowerCase();
				// A renewed session cookie would hand the device token to the window: it stays here.
				if (lower === 'set-cookie') {
					continue;
				}
				headers.push(answer.rawHeaders[i], lower === 'location' && options.location ? options.location(answer.rawHeaders[i + 1]) : answer.rawHeaders[i + 1]);
			}
			res.writeHead(answer.statusCode ?? 502, headers);
			answer.pipe(res);
			answer.once('end', () => upstream.end());
		});
		forward.once('error', () => {
			upstream.destroy();
			fail();
		});
		res.once('close', () => upstream.destroy());
		req.pipe(forward);
	}, fail);
}

/** A WebSocket upgrade to the machine's server, then bytes both ways. */
export function forwardMachineUpgrade(connect: () => Promise<Duplex>, target: ICloudTunnelTarget, req: http.IncomingMessage, socket: Duplex, head: Buffer, path: string, options: IMachineForwardOptions = {}): void {
	socket.once('error', () => socket.destroy());
	connect().then(upstream => {
		if (socket.destroyed) {
			upstream.destroy();
			return;
		}
		options.track?.(upstream);
		const headers = machineHeaders(target, req, options.headers);
		const lines = [`${req.method} ${path} HTTP/1.1`];
		for (let i = 0; i + 1 < headers.length; i += 2) {
			lines.push(`${headers[i]}: ${headers[i + 1]}`);
		}
		upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
		if (head.length) {
			upstream.write(head);
		}
		upstream.once('error', () => socket.destroy());
		upstream.once('close', () => socket.destroy());
		socket.once('close', () => upstream.destroy());
		upstream.pipe(socket);
		socket.pipe(upstream);
	}, () => socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'));
}

export class CloudTunnel {

	private readonly server: http.Server;
	private readonly tickets = new Map<string, number>();
	/** Connections whose first request carried a ticket. */
	private readonly admitted = new WeakSet<Socket>();
	private readonly sockets = new Set<Duplex>();
	private listening: Promise<number> | undefined;
	private closed = false;

	constructor(
		readonly target: ICloudTunnelTarget,
		private readonly now: () => number = Date.now,
		/** Told when the machine's certificate is not the pinned one. Never given a ticket or a token. */
		private readonly onPinMismatch?: () => void,
	) {
		this.server = http.createServer((req, res) => this.onRequest(req, res));
		this.server.on('upgrade', (req: http.IncomingMessage, socket: Socket, head: Buffer) => this.onUpgrade(req, socket, head));
		this.server.on('connection', (socket: Socket) => this.track(socket));
		this.server.on('clientError', (_error, socket) => socket.destroy());
	}

	/** The loopback port, listening from the first call on. */
	listen(): Promise<number> {
		this.listening ??= new Promise<number>((resolve, reject) => {
			this.server.once('error', reject);
			this.server.listen(0, LOOPBACK, () => resolve((this.server.address() as AddressInfo).port));
		});
		return this.listening;
	}

	/** A ticket for one more connection: single use, valid for a minute. */
	issueTicket(): string {
		const now = this.now();
		for (const [ticket, expiresAt] of this.tickets) {
			if (expiresAt <= now) {
				this.tickets.delete(ticket);
			}
		}
		const ticket = randomBytes(24).toString('base64url');
		this.tickets.set(ticket, now + TUNNEL_TICKET_TTL_MS);
		return ticket;
	}

	dispose(): void {
		this.closed = true;
		this.tickets.clear();
		this.server.close();
		for (const socket of this.sockets) {
			socket.destroy();
		}
		this.sockets.clear();
	}

	private track(socket: Duplex): void {
		this.sockets.add(socket);
		socket.once('close', () => this.sockets.delete(socket));
	}

	/**
	 * The path to ask the machine for, or undefined when the request may not pass: its Host is not
	 * this tunnel's (a page on another site that guessed the port), its ticket is unknown, spent or
	 * expired, or it has no ticket on a connection that never showed one.
	 */
	private admit(req: http.IncomingMessage): string | undefined {
		const port = (this.server.address() as AddressInfo | null)?.port;
		const host = (req.headers.host ?? '').toLowerCase();
		if (this.closed || (host !== `${LOOPBACK}:${port}` && host !== `localhost:${port}`)) {
			return undefined;
		}
		const raw = req.url ?? '/';
		if (!raw.startsWith('/')) {
			return undefined;
		}
		const queryAt = raw.indexOf('?');
		const path = queryAt === -1 ? raw : raw.slice(0, queryAt);
		const parts = queryAt === -1 ? [] : raw.slice(queryAt + 1).split('&').filter(Boolean);
		const isTicket = (part: string) => part === VOLT_TUNNEL_TICKET_QUERY || part.startsWith(`${VOLT_TUNNEL_TICKET_QUERY}=`);
		const given = parts.filter(isTicket);
		if (given.length > 1) {
			return undefined;
		}
		if (given.length === 1) {
			let ticket: string;
			try {
				ticket = decodeURIComponent(given[0].slice(VOLT_TUNNEL_TICKET_QUERY.length + 1));
			} catch {
				return undefined;
			}
			const expiresAt = this.tickets.get(ticket);
			this.tickets.delete(ticket);
			if (expiresAt === undefined || expiresAt <= this.now()) {
				return undefined;
			}
			this.admitted.add(req.socket);
		} else if (!this.admitted.has(req.socket)) {
			return undefined;
		}
		const rest = parts.filter(part => !isTicket(part));
		return rest.length ? `${path}?${rest.join('&')}` : path;
	}

	private connect() {
		return connectMachine(this.target, this.onPinMismatch);
	}

	private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
		const path = this.admit(req);
		if (path === undefined) {
			res.writeHead(401, { 'Content-Type': 'text/plain', 'Connection': 'close' }).end('unauthorized');
			return;
		}
		forwardMachineRequest(() => this.connect(), this.target, req, res, path, { track: socket => this.track(socket) });
	}

	private onUpgrade(req: http.IncomingMessage, socket: Socket, head: Buffer): void {
		const path = this.admit(req);
		if (path === undefined) {
			socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
			return;
		}
		forwardMachineUpgrade(() => this.connect(), this.target, req, socket, head, path, { track: socket => this.track(socket) });
	}
}
