/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { ChannelClient, IChannel, IMessagePassingProtocol } from '../../../base/parts/ipc/common/ipc.js';
import { VOLT_RENDER_HELPER_CONTROL_CHANNEL, VOLT_RENDER_HELPER_DATA_ENV, VOLT_RENDER_HELPER_ENV } from '../common/voltRenderHelper.js';

/** The helper process as the agent server sees it: messages over the pipe it was started with. */
export interface IRenderHelperProcess {
	/** A base64 message, as `ipc.cp`'s server reads and writes them. */
	send(message: string): void;
	readonly onMessage: Event<string>;
	/** Fires once: it exited, or never started. */
	readonly onExit: Event<string>;
	kill(): void;
}

export interface IRenderHelperOptions {
	/** Starts the helper. Called again after it exits, when there is more work. */
	readonly start: () => IRenderHelperProcess;
	/** With nothing running and no page open for this long, the helper is stopped. Default 5 minutes. */
	readonly idleMs?: number;
	readonly log?: (message: string) => void;
}

export interface IRenderHelperChannelOptions {
	/**
	 * Commands that set state and do no work (a theme): the last arguments are kept and sent to
	 * every helper when it starts, so they alone never start one.
	 */
	readonly sticky?: readonly string[];
	/** After one of these, the helper serves something a browser tab reads directly (a film's player): it stays up. */
	readonly pin?: readonly string[];
}

const DEFAULT_IDLE_MS = 5 * 60 * 1000;

/**
 * Starts Volt's Electron as a real main process next to the agent server (which itself runs as
 * Node): the binary is the server's own, the environment is the server's without the switch that
 * makes Electron act as Node, and the helper's messages travel over the child's IPC pipe.
 */
export function startRenderHelperProcess(options: { readonly execPath: string; readonly appRoot: string; readonly dataDir: string; readonly log?: (message: string) => void }): IRenderHelperProcess {
	const env: Record<string, string | undefined> = { ...process.env, [VOLT_RENDER_HELPER_ENV]: '1', [VOLT_RENDER_HELPER_DATA_ENV]: options.dataDir };
	delete env['ELECTRON_RUN_AS_NODE'];
	// The app's own launch switches do not apply to the helper.
	delete env['VSCODE_CLI'];
	delete env['ELECTRON_NO_ATTACH_CONSOLE'];
	const onMessage = new Emitter<string>();
	const onExit = new Emitter<string>();
	let exited = false;
	const exit = (why: string) => {
		if (!exited) {
			exited = true;
			onExit.fire(why);
			onMessage.dispose();
			onExit.dispose();
		}
	};
	// The app folder first: a checkout's Electron loads it (a packaged app loads its own and ignores it). Its own
	// profile folder: the desktop app may be running on the usual one.
	const child = spawn(options.execPath, [options.appRoot, `--user-data-dir=${options.dataDir}`], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
	const lines = (chunk: Buffer) => {
		for (const line of chunk.toString('utf8').split(/\r?\n/)) {
			if (line.trim()) {
				options.log?.(`[volt render helper] ${line.slice(0, 2000)}`);
			}
		}
	};
	child.stdout?.on('data', lines);
	child.stderr?.on('data', lines);
	child.on('message', message => {
		if (typeof message === 'string') {
			onMessage.fire(message);
		}
	});
	child.on('error', err => exit(`could not start: ${err.message}`));
	child.on('exit', (code, signal) => exit(`exited (${signal ?? code})`));
	return {
		send: message => {
			if (!exited && child.connected) {
				child.send(message, err => {
					if (err) {
						options.log?.(`[volt render helper] send failed: ${err.message}`);
					}
				});
			}
		},
		onMessage: onMessage.event,
		onExit: onExit.event,
		kill: () => {
			if (!exited) {
				child.kill();
			}
		},
	};
}

interface IRunning {
	readonly process: IRenderHelperProcess;
	readonly client: ChannelClient;
	readonly store: DisposableStore;
	pinned: boolean;
}

/**
 * The agent server's side of the render helper. Channels look like the desktop main process's:
 * the first call starts the helper, later calls reuse it, and it is stopped once nothing has run
 * and no page has been open for a while. A helper that died is started again by the next call.
 */
export class VoltRenderHelper extends Disposable {

	private running: IRunning | undefined;
	private active = 0;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly sticky = new Map<string, { readonly channel: string; readonly command: string; readonly arg: unknown }>();
	private readonly _onDidStart = this._register(new Emitter<void>());
	private readonly idleMs: number;

	constructor(private readonly options: IRenderHelperOptions) {
		super();
		this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
		this._register(toDisposable(() => this.stop('the agent server is closing')));
	}

	/** Whether a helper process is up (for tests and the log). */
	get isRunning(): boolean {
		return !!this.running;
	}

	getChannel(name: string, channelOptions: IRenderHelperChannelOptions = {}): IChannel {
		const sticky = new Set(channelOptions.sticky);
		const pin = new Set(channelOptions.pin);
		return {
			call: async <T>(command: string, arg?: unknown, token?: CancellationToken): Promise<T> => {
				if (sticky.has(command)) {
					this.sticky.set(`${name}/${command}`, { channel: name, command, arg });
					return (this.running ? this.running.client.getChannel(name).call<T>(command, arg, token) : undefined) as T;
				}
				const running = this.ensure();
				this.active++;
				clearTimeout(this.idleTimer);
				try {
					const result = await running.client.getChannel(name).call<T>(command, arg, token);
					if (pin.has(command)) {
						running.pinned = true;
					}
					return result;
				} finally {
					this.active--;
					this.scheduleIdle();
				}
			},
			// Listening never starts the helper: the events of each helper that runs are passed on.
			listen: <T>(event: string, arg?: unknown): Event<T> => {
				let listening: DisposableStore | undefined;
				const emitter = new Emitter<T>({
					onWillAddFirstListener: () => {
						const store = listening = new DisposableStore();
						const current = store.add(new DisposableStore());
						const attach = () => {
							current.clear();
							if (this.running) {
								current.add(this.running.client.getChannel(name).listen<T>(event, arg)(value => emitter.fire(value)));
							}
						};
						attach();
						store.add(this._onDidStart.event(attach));
					},
					onDidRemoveLastListener: () => {
						listening?.dispose();
						listening = undefined;
					},
				});
				return emitter.event;
			},
		};
	}

	private ensure(): IRunning {
		if (this._store.isDisposed) {
			throw new Error('The render helper is closed.');
		}
		if (this.running) {
			return this.running;
		}
		const process = this.options.start();
		const store = new DisposableStore();
		const protocol: IMessagePassingProtocol = {
			send: buffer => process.send(Buffer.from(buffer.buffer.buffer, buffer.buffer.byteOffset, buffer.buffer.byteLength).toString('base64')),
			onMessage: Event.map(process.onMessage, message => VSBuffer.wrap(Buffer.from(message, 'base64'))),
		};
		const client = store.add(new ChannelClient(protocol));
		const running: IRunning = { process, client, store, pinned: false };
		this.running = running;
		store.add(process.onExit(why => {
			if (this.running === running) {
				this.running = undefined;
				this.options.log?.(`[volt render helper] ${why}`);
				// What was still running there fails (cancelled), instead of waiting for an answer that never comes.
				store.dispose();
			}
		}));
		this.options.log?.('[volt render helper] starting');
		for (const { channel, command, arg } of this.sticky.values()) {
			void client.getChannel(channel).call(command, arg).catch(() => undefined);
		}
		this._onDidStart.fire();
		return running;
	}

	private scheduleIdle(): void {
		clearTimeout(this.idleTimer);
		if (this.active > 0 || !this.running) {
			return;
		}
		this.idleTimer = setTimeout(() => void this.stopIfIdle(), this.idleMs);
	}

	private async stopIfIdle(): Promise<void> {
		const running = this.running;
		if (!running || this.active > 0) {
			return;
		}
		// A page kept open between calls (a headless page an agent is driving) or a film being watched keeps it.
		const busy = running.pinned || await running.client.getChannel(VOLT_RENDER_HELPER_CONTROL_CHANNEL).call<boolean>('busy').catch(() => false);
		if (this.running !== running || this.active > 0) {
			return;
		}
		if (busy) {
			this.scheduleIdle();
			return;
		}
		this.stop('idle');
	}

	private stop(why: string): void {
		clearTimeout(this.idleTimer);
		const running = this.running;
		if (!running) {
			return;
		}
		this.running = undefined;
		this.options.log?.(`[volt render helper] stopping (${why})`);
		running.store.dispose();
		running.process.kill();
	}
}
