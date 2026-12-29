/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IVoltChannelIO, IVoltChannelStream } from './voltChannels.js';

/** More than any protocol here sends in one answer; a server that sends more is cut off. */
const MAX_BUFFER = 4_000_000;

/** Reads a text protocol (IRC, IMAP, SMTP, JSON lines) from a connection. */
export class TextStream extends Disposable {
	private buffer = '';
	private closed = false;
	private wake: (() => void) | undefined;

	static async open(io: IVoltChannelIO, host: string, port: number, tls: boolean, token: CancellationToken): Promise<TextStream> {
		const stream = new TextStream(await io.connect(host, port, tls), io);
		stream._register(token.onCancellationRequested(() => stream.end()));
		if (token.isCancellationRequested) {
			stream.end();
		}
		return stream;
	}

	private constructor(private readonly stream: IVoltChannelStream, private readonly io: IVoltChannelIO) {
		super();
		this._register(stream.onData(data => {
			this.buffer += data;
			if (this.buffer.length > MAX_BUFFER) {
				this.end();
			}
			this.wake?.();
		}));
		this._register(stream.onClose(() => {
			this.closed = true;
			this.wake?.();
		}));
		this._register(toDisposable(() => this.end()));
	}

	get open(): boolean {
		return !this.closed;
	}

	write(data: string): void {
		if (!this.closed) {
			this.stream.write(data);
		}
	}

	private end(): void {
		if (!this.closed) {
			this.closed = true;
			this.stream.close();
			this.wake?.();
		}
	}

	/**
	 * Takes text off the front once `find` tells where it ends (an index above 0). Undefined when
	 * nothing complete came within `timeoutMs`; throws when the connection closed.
	 */
	async take(find: (buffer: string) => number, timeoutMs: number): Promise<string | undefined> {
		const timer = new CancellationTokenSource();
		let late = false;
		void this.io.delay(timeoutMs, timer.token).then(() => {
			late = !timer.token.isCancellationRequested;
			this.wake?.();
		}, () => undefined);
		try {
			for (; ;) {
				const end = find(this.buffer);
				if (end > 0) {
					const text = this.buffer.slice(0, end);
					this.buffer = this.buffer.slice(end);
					return text;
				}
				if (this.closed) {
					throw new Error('The connection closed.');
				}
				if (late) {
					return undefined;
				}
				await new Promise<void>(resolve => this.wake = resolve);
				this.wake = undefined;
			}
		} finally {
			timer.dispose(true);
		}
	}

	/** One line without its end. */
	async line(timeoutMs: number): Promise<string | undefined> {
		const line = await this.take(buffer => buffer.indexOf('\n') + 1, timeoutMs);
		return line?.replace(/\r?\n$/, '');
	}
}
