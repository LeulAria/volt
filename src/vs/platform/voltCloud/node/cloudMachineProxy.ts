/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A cloud machine's window for Volt in a browser: the agent server answers `/machine/<id>/...` by
// forwarding to the machine's own Volt server over the pinned TLS connection, signed in with this
// computer's session with the machine. The browser shows the machine's workbench in a tab of the
// origin it is already signed in to, and never holds the machine's session.
//
//   /machine/<id>/code/...           the machine's workbench (and its sockets)
//   /machine/<id>/ws                 the machine's agent socket
//   /machine/<id>/port/<port>/...    one of the machine's loopback ports (a dev server)

import * as http from 'http';
import { connect } from 'net';
import type { Duplex } from 'stream';
import { VOLT_MACHINE_PROXY_PATH, VOLT_MACHINE_PROXY_PREFIX_HEADER } from '../common/voltCloud.js';
import { connectMachine, forwardMachineRequest, forwardMachineUpgrade, ICloudTunnelTarget } from './cloudTunnel.js';

const LOOPBACK = '127.0.0.1';
/** The home server's own cookies: never sent on to a program listening on a machine's port. */
const HOME_COOKIES = new Set(['volt-session', 'vscode-tkn']);

export interface ICloudMachineProxyOptions {
	/** Whether the request is from Volt's owner on this server (its session cookie); a paired device is not. */
	readonly isOwner: (req: http.IncomingMessage) => boolean;
	/** The machine's server, its pin and this computer's session with it; undefined when it is not running. */
	readonly target: (id: string) => Promise<ICloudTunnelTarget | undefined>;
	/** The loopback port here that reaches one of the machine's loopback ports. */
	readonly forwardPort: (id: string, remotePort: number) => Promise<number>;
	readonly onPinMismatch?: (id: string) => void;
}

export interface IMachineProxyRoute {
	readonly id: string;
	/** Set for `/port/<n>/...`. */
	readonly port?: number;
	/** The path and query to ask for on the other side. */
	readonly path: string;
}

/** The machine and the path a `/machine/...` request is for; undefined for any other request. */
export function machineProxyRoute(rawUrl: string | undefined): IMachineProxyRoute | undefined {
	const match = /^\/machine\/(w[0-9a-f]{6})(\/[^?#]*)?(\?[^#]*)?$/.exec(rawUrl ?? '');
	if (!match) {
		return undefined;
	}
	const [, id, rest = '', query = ''] = match;
	const port = /^\/port\/(\d{1,5})(\/.*)?$/.exec(rest);
	if (port) {
		const number = Number(port[1]);
		if (number < 1 || number > 65535) {
			return undefined;
		}
		return { id, port: number, path: `${port[2] ?? '/'}${query}` };
	}
	return { id, path: `${rest}${query}` };
}

function sameOrigin(req: http.IncomingMessage): boolean {
	const origin = req.headers.origin;
	if (!origin) {
		return false;
	}
	try {
		return new URL(origin).host === req.headers.host;
	} catch {
		return false;
	}
}

export class CloudMachineProxy {

	private readonly sockets = new Set<Duplex>();

	constructor(private readonly options: ICloudMachineProxyOptions) { }

	dispose(): void {
		for (const socket of this.sockets) {
			socket.destroy();
		}
		this.sockets.clear();
	}

	private track(socket: Duplex): void {
		this.sockets.add(socket);
		socket.once('close', () => this.sockets.delete(socket));
	}

	/** Answers `/machine/...`. False for any other path. */
	handleHttp(req: http.IncomingMessage, res: http.ServerResponse): boolean {
		const raw = req.url ?? '';
		if (raw !== VOLT_MACHINE_PROXY_PATH && !raw.startsWith(`${VOLT_MACHINE_PROXY_PATH}/`)) {
			return false;
		}
		const route = machineProxyRoute(raw);
		if (!route) {
			res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
			return true;
		}
		const safe = req.method === 'GET' || req.method === 'HEAD';
		if (!this.options.isOwner(req) || (!safe && !sameOrigin(req))) {
			// A page load goes through the sign-in page, which comes back here.
			if (safe && /text\/html/.test(req.headers.accept ?? '')) {
				res.writeHead(302, { Location: `/?next=${encodeURIComponent(raw)}`, 'Cache-Control': 'no-store' }).end();
			} else {
				res.writeHead(401, { 'Content-Type': 'text/plain' }).end('Only Volt\'s owner on this computer can open a cloud machine.');
			}
			return true;
		}
		const base = `${VOLT_MACHINE_PROXY_PATH}/${route.id}`;
		if (route.port === undefined && (route.path === '' || route.path === '/' || route.path.startsWith('?') || route.path.startsWith('/?'))) {
			// The machine's own front page is its sign-in page; the proxy is already signed in.
			res.writeHead(302, { Location: `${base}/code/${route.path.replace(/^\//, '')}`, 'Cache-Control': 'no-store' }).end();
			return true;
		}
		const fail = (status: number, text: string) => {
			if (!res.headersSent) {
				res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
			}
			res.end(text);
		};
		if (route.port !== undefined) {
			this.options.forwardPort(route.id, route.port).then(localPort => this.requestPort(req, res, localPort, route.path), error => fail(502, error instanceof Error ? error.message : String(error)));
			return true;
		}
		this.options.target(route.id).then(target => {
			if (!target) {
				fail(503, 'This machine is not running, or Volt cannot reach it.');
				return;
			}
			forwardMachineRequest(() => connectMachine(target, () => this.options.onPinMismatch?.(route.id)), target, req, res, route.path, {
				track: socket => this.track(socket),
				headers: this.forwardedHeaders(req, route.id),
				// The machine redirects within itself: the browser stays under this machine's path.
				location: location => location.startsWith('/') && !location.startsWith('//') && !location.startsWith(`${base}/`) ? `${base}${location}` : location,
			});
		}, error => fail(502, error instanceof Error ? error.message : String(error)));
		return true;
	}

	/** Takes the upgrade of `/machine/...`. False for any other path. */
	handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
		const raw = req.url ?? '';
		if (raw !== VOLT_MACHINE_PROXY_PATH && !raw.startsWith(`${VOLT_MACHINE_PROXY_PATH}/`)) {
			return false;
		}
		const route = machineProxyRoute(raw);
		const refuse = (line: string) => socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
		if (!route) {
			refuse('404 Not Found');
			return true;
		}
		// A socket carries the session cookie from any page that opens it: only this server's own pages may.
		if (!this.options.isOwner(req) || !sameOrigin(req)) {
			refuse('401 Unauthorized');
			return true;
		}
		socket.once('error', () => socket.destroy());
		if (route.port !== undefined) {
			this.options.forwardPort(route.id, route.port).then(localPort => this.upgradePort(req, socket, head, localPort, route.path), () => refuse('502 Bad Gateway'));
			return true;
		}
		this.options.target(route.id).then(target => {
			if (!target) {
				refuse('503 Service Unavailable');
				return;
			}
			forwardMachineUpgrade(() => connectMachine(target, () => this.options.onPinMismatch?.(route.id)), target, req, socket, head, route.path, {
				track: upstream => this.track(upstream),
				headers: this.forwardedHeaders(req, route.id),
			});
		}, () => refuse('502 Bad Gateway'));
		return true;
	}

	/**
	 * What the machine's workbench needs to make its addresses: the path it is under in the browser
	 * and the host the browser asked (its sockets come back here, not to the machine's own address).
	 */
	private forwardedHeaders(req: http.IncomingMessage, id: string): Record<string, string> {
		return {
			[VOLT_MACHINE_PROXY_PREFIX_HEADER]: `${VOLT_MACHINE_PROXY_PATH}/${id}/code`,
			'X-Forwarded-Host': req.headers.host ?? '',
			'X-Forwarded-Proto': (req.socket as { encrypted?: boolean }).encrypted || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http',
		};
	}

	/** The request's headers for a program on one of the machine's ports: its own Host, none of this server's cookies. */
	private portHeaders(req: http.IncomingMessage, localPort: number): string[] {
		const headers: string[] = [];
		for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
			const name = req.rawHeaders[i];
			const lower = name.toLowerCase();
			if (lower === 'host') {
				continue;
			}
			if (lower === 'cookie') {
				const kept = req.rawHeaders[i + 1].split(';').map(part => part.trim()).filter(part => part && !HOME_COOKIES.has(part.split('=')[0]));
				if (kept.length) {
					headers.push(name, kept.join('; '));
				}
				continue;
			}
			headers.push(name, lower === 'origin' ? `http://localhost:${localPort}` : req.rawHeaders[i + 1]);
		}
		headers.push('Host', `localhost:${localPort}`);
		return headers;
	}

	private requestPort(req: http.IncomingMessage, res: http.ServerResponse, localPort: number, path: string): void {
		const pairs = this.portHeaders(req, localPort);
		const headers: Record<string, string | string[]> = {};
		for (let i = 0; i + 1 < pairs.length; i += 2) {
			const existing = headers[pairs[i]];
			headers[pairs[i]] = existing === undefined ? pairs[i + 1] : [...(Array.isArray(existing) ? existing : [existing]), pairs[i + 1]];
		}
		const forward = http.request({ host: LOOPBACK, port: localPort, setHost: false, method: req.method, path, headers }, answer => {
			res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
			answer.pipe(res);
		});
		forward.once('error', () => {
			if (!res.headersSent) {
				res.writeHead(502, { 'Content-Type': 'text/plain' });
			}
			res.end();
		});
		res.once('close', () => forward.destroy());
		req.pipe(forward);
	}

	private upgradePort(req: http.IncomingMessage, socket: Duplex, head: Buffer, localPort: number, path: string): void {
		if (socket.destroyed) {
			return;
		}
		const upstream = connect(localPort, LOOPBACK);
		this.track(upstream);
		upstream.once('error', () => socket.destroy());
		upstream.once('close', () => socket.destroy());
		socket.once('close', () => upstream.destroy());
		upstream.once('connect', () => {
			const headers = this.portHeaders(req, localPort);
			const lines = [`${req.method} ${path} HTTP/1.1`];
			for (let i = 0; i + 1 < headers.length; i += 2) {
				lines.push(`${headers[i]}: ${headers[i + 1]}`);
			}
			upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
			if (head.length) {
				upstream.write(head);
			}
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
	}
}
