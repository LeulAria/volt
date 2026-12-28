/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IncomingMessage, request, ServerResponse } from 'http';
import { connect } from 'net';
import type { Duplex } from 'stream';
import { join } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import { IVoltDeviceHost, IVoltDeviceRef, IVoltDeviceStream } from '../common/voltDevices.js';
import { DEVICE_HUB_WINDOW_ORIGIN } from './deviceHub.js';
import { encodeJpeg } from './jpegEncoder.js';
import { VoltDevicesService } from './voltDevicesService.js';

/** Where the agent server forwards a page's live stream requests to the device hub (under the workbench's path, so its sign-in guards it). */
export const SERVER_DEVICE_STREAM_PATH = '/code/device-stream';

const STREAM_ROUTE = /^\/code\/device-stream\/([A-Za-z0-9_-]{43})(\/.*)$/;

/** Headers of one hop, and the ones that would tell the hub about the page. */
const DROPPED_REQUEST_HEADERS = ['host', 'origin', 'referer', 'cookie', 'authorization'];

/**
 * The devices service as the agent server hosts it for the workbench in a browser: the same
 * engines as the desktop's main process, with a JPEG encoder in JavaScript (no `nativeImage`
 * here) and the live stream reached through the server's own port. A page on another device
 * cannot open the hub's loopback address, and the hub's proxy answers Volt's desktop window only:
 * `attachStream` returns a path on this server instead, which {@link forward} and
 * {@link forwardUpgrade} pass on for signed-in pages.
 */
export class ServerVoltDevicesService extends VoltDevicesService {

	/** The hub proxy's loopback port by its path secret. Requests go nowhere else. */
	private readonly hubPorts = new Map<string, number>();

	constructor(env: () => Promise<NodeJS.ProcessEnv>, logService: ILogService, userDataDir: string) {
		// The same tools folder as the desktop's main process: one installed device hub per profile.
		super(env, logService, encodeJpeg, join(userDataDir, 'voltTools'));
	}

	override async attachStream(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<IVoltDeviceStream> {
		const stream = await super.attachStream(host, device);
		return { origin: this.expose(stream.origin), streamId: stream.streamId };
	}

	/** The path on this server that reaches the hub proxy at `origin` (`http://127.0.0.1:<port>/<secret>`). */
	protected expose(origin: string): string {
		const url = new URL(origin);
		const secret = url.pathname.slice(1);
		this.hubPorts.set(secret, Number(url.port));
		return `${SERVER_DEVICE_STREAM_PATH}/${secret}`;
	}

	private target(req: IncomingMessage): { port: number; path: string; headers: Record<string, string | string[] | undefined> } | undefined {
		const match = STREAM_ROUTE.exec(req.url ?? '');
		const port = match ? this.hubPorts.get(match[1]) : undefined;
		if (!match || !port) {
			return undefined;
		}
		const headers: Record<string, string | string[] | undefined> = { ...req.headers };
		for (const name of DROPPED_REQUEST_HEADERS) {
			delete headers[name];
		}
		headers.host = `127.0.0.1:${port}`;
		// The hub's proxy takes sockets and writes from Volt's window only; this server stands in for it.
		headers.origin = DEVICE_HUB_WINDOW_ORIGIN;
		return { port, path: `/${match[1]}${match[2]}`, headers };
	}

	/** Passes a signed-in page's request on to the device hub. The caller has checked the session (and the Origin of writes). */
	forward(req: IncomingMessage, res: ServerResponse): void {
		const target = this.target(req);
		if (!target) {
			res.writeHead(404, { 'Content-Type': 'text/plain' }).end('No such device stream.');
			return;
		}
		const upstream = request({ host: '127.0.0.1', port: target.port, path: target.path, method: req.method, headers: target.headers }, response => {
			const headers = { ...response.headers };
			// Same origin for the page: the CORS answer meant for the desktop window says nothing here.
			for (const name of Object.keys(headers)) {
				if (name.startsWith('access-control-')) {
					delete headers[name];
				}
			}
			res.writeHead(response.statusCode ?? 502, headers);
			response.pipe(res);
		});
		upstream.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end());
		res.on('close', () => upstream.destroy());
		req.pipe(upstream);
	}

	/** The same for a WebSocket (video and touches). The caller has checked the session and the Origin. */
	forwardUpgrade(req: IncomingMessage, socket: Duplex & { setNoDelay?(noDelay?: boolean): unknown }): void {
		const target = this.target(req);
		if (!target) {
			socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
			return;
		}
		// Touches are tiny writes: send each at once instead of waiting to batch them.
		socket.setNoDelay?.(true);
		const upstream = connect(target.port, '127.0.0.1', () => {
			upstream.setNoDelay(true);
			const lines = [`${req.method} ${target.path} HTTP/1.1`];
			for (const [name, value] of Object.entries(target.headers)) {
				for (const item of Array.isArray(value) ? value : [value]) {
					if (item !== undefined) {
						lines.push(`${name}: ${item}`);
					}
				}
			}
			upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
			socket.pipe(upstream).pipe(socket);
		});
		const close = () => {
			socket.destroy();
			upstream.destroy();
		};
		upstream.on('error', close);
		socket.on('error', close);
		upstream.on('close', close);
		socket.on('close', close);
	}
}
