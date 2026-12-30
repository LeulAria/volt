/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as net from 'net';
import * as tls from 'tls';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { IVoltChannelIO, IVoltChannelSocket, IVoltChannelStream } from '../common/voltChannels.js';

const CONNECT_TIMEOUT_MS = 20_000;

export interface IChannelIOOptions {
	/** Gets text with tokens already taken out. */
	readonly log: (message: string) => void;
	readonly redact: (text: string) => string;
	readonly memory: IVoltChannelIO['memory'];
	readonly vault?: IVoltChannelIO['vault'];
}

/** The network and the clock for channels, in Node. */
export function createChannelIO(options: IChannelIOOptions): IVoltChannelIO {
	return {
		fetch: async (url, init) => {
			try {
				return await fetch(url, init);
			} catch (err) {
				// "fetch failed" says nothing; its cause (refused, not found, timed out) does.
				const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message || (err.cause as NodeJS.ErrnoException).code : undefined;
				throw new Error(options.redact(cause || (err instanceof Error ? err.message : String(err))));
			}
		},
		socket: openSocket,
		connect: openStream,
		now: () => Date.now(),
		delay: wait,
		log: message => options.log(options.redact(message)),
		memory: options.memory,
		vault: options.vault,
	};
}

/** Resolves after `ms`, or at once when cancelled. */
function wait(ms: number, token: CancellationToken): Promise<void> {
	return new Promise(resolve => {
		if (token.isCancellationRequested) {
			resolve();
			return;
		}
		const done = () => {
			clearTimeout(timer);
			listener.dispose();
			resolve();
		};
		const timer = setTimeout(done, ms);
		const listener = token.onCancellationRequested(done);
	});
}

function openSocket(url: string, headers?: Readonly<Record<string, string>>): IVoltChannelSocket {
	// Node's own WebSocket takes request headers as an extra option.
	const Socket = WebSocket as unknown as new (url: string, options?: { headers?: Readonly<Record<string, string>> }) => WebSocket;
	const socket = headers ? new Socket(url, { headers }) : new Socket(url);
	socket.binaryType = 'arraybuffer';
	const onOpen = new Emitter<void>();
	const onMessage = new Emitter<string>();
	const onClose = new Emitter<{ readonly code: number; readonly reason: string }>();
	let closed = false;
	const finish = (code: number, reason: string) => {
		if (!closed) {
			closed = true;
			onClose.fire({ code, reason });
			onOpen.dispose();
			onMessage.dispose();
			onClose.dispose();
		}
	};
	socket.addEventListener('open', () => onOpen.fire());
	socket.addEventListener('message', event => onMessage.fire(typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data as ArrayBuffer)));
	socket.addEventListener('close', event => finish(event.code, event.reason));
	// A failed connection reports `error` and, in Node, not always `close`.
	socket.addEventListener('error', () => finish(1006, 'connection failed'));
	return {
		onOpen: onOpen.event,
		onMessage: onMessage.event,
		onClose: onClose.event,
		send: data => {
			if (socket.readyState === 1 /* OPEN */) {
				socket.send(data);
			}
		},
		close: code => {
			try {
				socket.close(code);
			} catch {
				// Not open yet, or a code WebSocket does not allow: it ends either way.
				socket.close();
			}
			// A peer that is gone never answers the closing handshake.
			setTimeout(() => finish(code ?? 1000, ''), 2_000);
		},
	};
}

function openStream(host: string, port: number, secure: boolean): Promise<IVoltChannelStream> {
	return new Promise((resolve, reject) => {
		const socket = secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
		const onData = new Emitter<string>();
		const onClose = new Emitter<void>();
		const timer = setTimeout(() => socket.destroy(new Error(`${host} did not answer`)), CONNECT_TIMEOUT_MS);
		socket.setEncoding('utf8');
		socket.setKeepAlive(true, 60_000);
		socket.on('data', data => onData.fire(String(data)));
		socket.on('error', err => {
			clearTimeout(timer);
			reject(err);
		});
		socket.on('close', () => {
			onClose.fire();
			onData.dispose();
			onClose.dispose();
		});
		socket.once(secure ? 'secureConnect' : 'connect', () => {
			clearTimeout(timer);
			resolve({
				onData: onData.event,
				onClose: onClose.event,
				write: data => void socket.write(data),
				close: () => void socket.end(),
			});
		});
	});
}
