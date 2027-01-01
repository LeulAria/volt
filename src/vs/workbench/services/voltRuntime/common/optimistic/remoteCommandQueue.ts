/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { IOptimisticCommand, OptimisticCommand, OptimisticCommandState } from './optimisticCommand.js';

/** A send that was not answered in time. The server may still have done it: retried with the same idempotency key. */
export class RemoteCommandTimeoutError extends Error {
	constructor(readonly kind: string, readonly timeoutMs: number) {
		super(`'${kind}' was not answered within ${timeoutMs} ms.`);
		this.name = 'RemoteCommandTimeoutError';
	}
}

/** How a command ended, for the code that put its effect on screen. */
export type RemoteCommandOutcome = 'acknowledged' | 'failed' | 'conflict';

export interface IRemoteCommandSpec<R, P = unknown> {
	readonly kind: string;
	/** The entity changed: commands with one key go out one after another, other keys beside them. */
	readonly key: string;
	readonly payload?: P;
	/** Sent with every attempt; the command's own id when absent. */
	readonly idempotencyKey?: string;
	/** Names the command when it fails for good ({@link RemoteCommandQueue.failed}). */
	readonly label?: string;
	/** Sends it. Runs again, with the same command, for every retry. */
	readonly run: (command: IOptimisticCommand<P>) => Promise<R>;
	/**
	 * Puts the command's effect on screen: at once when it is queued, and again when a command
	 * that failed for good is retried by hand.
	 */
	readonly apply?: (command: IOptimisticCommand<P>) => void;
	/**
	 * Takes the effect off screen when the command is acknowledged, fails for good or conflicts:
	 * once for the command, and once more for each retry by hand.
	 */
	readonly settle?: (command: IOptimisticCommand<P>, outcome: RemoteCommandOutcome, result: R | undefined) => void;
	readonly timeoutMs?: number;
	/** Sends before it fails for good; sends lost to a dropped connection do not count. */
	readonly maxAttempts?: number;
	/** Worth another try. Default: a timeout or a dropped connection ({@link IRemoteCommandQueueOptions.isDisconnect}). */
	readonly isRetryable?: (err: unknown) => boolean;
	readonly isConflict?: (err: unknown) => boolean;
}

export interface IRemoteCommandHandle<R, P = unknown> {
	readonly command: IOptimisticCommand<P>;
	/** Settles when the command is acknowledged, or rejects when it fails for good or conflicts. */
	readonly result: Promise<R>;
}

export interface IRemoteCommandQueueOptions {
	/** False while the server cannot be reached: commands wait, and are sent when it is true again. */
	readonly online?: IObservable<boolean>;
	/** The send was lost with the connection (it may or may not have run): sent again once it is back. */
	readonly isDisconnect?: (err: unknown) => boolean;
	readonly timeoutMs?: number;
	readonly maxAttempts?: number;
	/** The first retry waits about this long, each later one twice the one before, up to `backoffMaxMs`. */
	readonly backoffBaseMs?: number;
	readonly backoffMaxMs?: number;
	/** 0..1; the wait is spread by up to half of itself, so windows that failed together do not retry together. */
	readonly random?: () => number;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const DEFAULT_COMMAND_ATTEMPTS = 4;
const DEFAULT_BACKOFF_BASE_MS = 250;
const DEFAULT_BACKOFF_MAX_MS = 8000;
/** Commands that failed for good and were neither retried nor dismissed: the oldest beyond this are let go. */
const FAILED_KEPT = 50;

/** The wait before send `attempt + 1`: exponential, with up to 50 % jitter. */
export function retryDelay(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
	const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
	return Math.round(exponential * (0.5 + random() * 0.5));
}

interface IEntry {
	readonly command: OptimisticCommand<unknown>;
	readonly spec: IRemoteCommandSpec<unknown, unknown>;
	resolve: (value: unknown) => void;
	reject: (err: unknown) => void;
	/** The effect is on screen ({@link IRemoteCommandSpec.apply} ran and settle has not). */
	applied: boolean;
	/** Sends lost to a dropped connection. */
	resends: number;
}

/**
 * Sends the user's commands to the server: each key's in the order they were given, one at a time,
 * and different keys at the same time. A send that times out or is lost with the connection is
 * sent again (same idempotency key) after a backoff; while the server cannot be reached nothing is
 * dropped, commands wait and go out when it is back. A command that fails for good is kept in
 * {@link failed} until it is retried or dismissed, and the commands behind it go on.
 */
export class RemoteCommandQueue extends Disposable {

	private readonly lanes = new Map<string, IEntry[]>();
	private readonly running = new Set<string>();
	private readonly entries = new Map<string, IEntry>();
	/** Ends each backoff or wait for the connection under way (on dispose). */
	private readonly waits = new Set<() => void>();

	private readonly _pendingCount: ISettableObservable<number>;
	/** Commands not acknowledged yet (waiting, sent or retrying). */
	readonly pendingCount: IObservable<number>;
	private readonly _failed: ISettableObservable<readonly IOptimisticCommand[]>;
	/** Commands that failed for good, until each is retried or dismissed. */
	readonly failed: IObservable<readonly IOptimisticCommand[]>;

	private readonly _onDidFail = this._register(new Emitter<IOptimisticCommand>());
	/** A command failed for good (its effect is off screen, it is in {@link failed}). */
	readonly onDidFail: Event<IOptimisticCommand> = this._onDidFail.event;
	private readonly _onDidConflict = this._register(new Emitter<IOptimisticCommand>());
	/** The server refused a command because its base changed. Fires once per command. */
	readonly onDidConflict: Event<IOptimisticCommand> = this._onDidConflict.event;

	private readonly online: IObservable<boolean> | undefined;
	private readonly random: () => number;
	private disposed = false;

	constructor(private readonly options: IRemoteCommandQueueOptions = {}) {
		super();
		this.online = options.online;
		this.random = options.random ?? Math.random;
		this._pendingCount = observableValue<number>('remoteCommandQueue.pendingCount', 0);
		this.pendingCount = this._pendingCount;
		this._failed = observableValue<readonly IOptimisticCommand[]>('remoteCommandQueue.failed', []);
		this.failed = this._failed;
	}

	/** Shows the command's effect now and sends it after the commands already queued for its key. */
	enqueue<R, P = unknown>(spec: IRemoteCommandSpec<R, P>): IRemoteCommandHandle<R, P> {
		const command = new OptimisticCommand<P>({ kind: spec.kind, key: spec.key, payload: spec.payload as P, idempotencyKey: spec.idempotencyKey, label: spec.label });
		if (this.disposed) {
			command.transition(OptimisticCommandState.RolledBack);
			return { command, result: Promise.reject(new CancellationError()) };
		}
		let resolve!: (value: R) => void;
		let reject!: (err: unknown) => void;
		const result = new Promise<R>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		const entry: IEntry = {
			command: command as OptimisticCommand<unknown>,
			spec: spec as unknown as IRemoteCommandSpec<unknown, unknown>,
			resolve: resolve as (value: unknown) => void,
			reject,
			applied: false,
			resends: 0,
		};
		this.entries.set(command.opId, entry);
		this.show(entry);
		this._pendingCount.set(this._pendingCount.get() + 1, undefined);
		this.push(entry);
		return { command, result };
	}

	/**
	 * Sends a command that failed for good again: its effect is back on screen and it goes after
	 * the commands queued for its key now. Undefined when the command is not in {@link failed}.
	 */
	retry<R = unknown>(opId: string): Promise<R> | undefined {
		const entry = this.entries.get(opId);
		if (!entry || entry.command.state.get() !== OptimisticCommandState.Failed || this.disposed) {
			return undefined;
		}
		const result = new Promise<unknown>((resolve, reject) => {
			entry.resolve = resolve;
			entry.reject = reject;
		});
		entry.command.attempt = 0;
		entry.resends = 0;
		transaction(tx => {
			entry.command.transition(OptimisticCommandState.Retrying, tx);
			this._failed.set(this._failed.get().filter(command => command.opId !== opId), tx);
			this._pendingCount.set(this._pendingCount.get() + 1, tx);
		});
		this.show(entry);
		this.push(entry);
		return result as Promise<R>;
	}

	/** Lets a command that failed for good go: it leaves {@link failed} and ends rolled back. */
	dismiss(opId: string): boolean {
		const entry = this.entries.get(opId);
		if (!entry || entry.command.state.get() !== OptimisticCommandState.Failed) {
			return false;
		}
		this.entries.delete(opId);
		transaction(tx => {
			entry.command.transition(OptimisticCommandState.RolledBack, tx);
			this._failed.set(this._failed.get().filter(command => command.opId !== opId), tx);
		});
		return true;
	}

	/** Commands waiting or on their way for `key`, oldest first. */
	pendingFor(key: string): readonly IOptimisticCommand[] {
		return (this.lanes.get(key) ?? []).map(entry => entry.command);
	}

	private show(entry: IEntry): void {
		if (!entry.applied) {
			// Also without an `apply`: `settle` then still hears how the command ended, once.
			entry.applied = true;
			try {
				entry.spec.apply?.(entry.command);
			} catch {
				// Showing it early is a courtesy: the command is sent all the same.
			}
		}
		entry.command.transition(OptimisticCommandState.Optimistic);
	}

	private hide(entry: IEntry, outcome: RemoteCommandOutcome, result: unknown): void {
		if (entry.applied) {
			entry.applied = false;
			try {
				entry.spec.settle?.(entry.command, outcome, result);
			} catch {
				// The command's own end is reported to its caller below.
			}
		}
	}

	private push(entry: IEntry): void {
		const key = entry.command.key;
		let lane = this.lanes.get(key);
		if (!lane) {
			lane = [];
			this.lanes.set(key, lane);
		}
		lane.push(entry);
		void this.pump(key);
	}

	/** Sends the commands of one key, one after another, until none is left. */
	private async pump(key: string): Promise<void> {
		if (this.running.has(key)) {
			return;
		}
		this.running.add(key);
		try {
			for (let lane = this.lanes.get(key); lane?.length && !this.disposed; lane = this.lanes.get(key)) {
				await this.send(lane[0]);
				lane.shift();
			}
		} finally {
			this.running.delete(key);
			if (!this.lanes.get(key)?.length) {
				this.lanes.delete(key);
			}
		}
	}

	/** One command to its end: acknowledged, conflicted or failed for good, with the retries between. */
	private async send(entry: IEntry): Promise<void> {
		const { command, spec } = entry;
		const maxAttempts = Math.max(1, spec.maxAttempts ?? this.options.maxAttempts ?? DEFAULT_COMMAND_ATTEMPTS);
		const timeoutMs = spec.timeoutMs ?? this.options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
		while (!this.disposed) {
			// No wait when the server can be reached: a command queued on an idle key is on the wire
			// before enqueue() returns, ahead of whatever its caller draws next.
			if (this.online && !this.online.get()) {
				await this.whenOnline();
				if (this.disposed) {
					break;
				}
			}
			command.attempt++;
			command.sends++;
			command.transition(OptimisticCommandState.Sent);
			let result: unknown;
			try {
				result = await this.withTimeout(spec.run(command), command.kind, timeoutMs);
			} catch (err) {
				if (this.disposed) {
					break;
				}
				command.error = err;
				if (spec.isConflict?.(err)) {
					this.end(entry, 'conflict', undefined, err);
					return;
				}
				command.transition(OptimisticCommandState.Failed);
				const disconnect = !!this.options.isDisconnect?.(err);
				if (disconnect) {
					// Lost with the connection, not refused: it does not use up a try.
					command.attempt--;
					entry.resends++;
				}
				const retryable = disconnect || (spec.isRetryable ? spec.isRetryable(err) : err instanceof RemoteCommandTimeoutError);
				if (!retryable || command.attempt >= maxAttempts) {
					this.end(entry, 'failed', undefined, err);
					return;
				}
				command.transition(OptimisticCommandState.Retrying);
				// The first send lost to a drop goes out the moment the connection is back (the loop waits
				// for it); every other retry backs off first, so a link that keeps failing is not hammered.
				if (!disconnect || entry.resends > 1) {
					await this.wait(retryDelay(command.attempt + entry.resends, this.options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS, this.options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS, this.random));
				}
				continue;
			}
			if (this.disposed) {
				break;
			}
			command.error = undefined;
			this.end(entry, 'acknowledged', result, undefined);
			return;
		}
		// The queue went away under it: nothing more is sent, and nothing is claimed about the server.
		this.entries.delete(command.opId);
		entry.reject(new CancellationError());
	}

	private end(entry: IEntry, outcome: RemoteCommandOutcome, result: unknown, err: unknown): void {
		const { command } = entry;
		this.hide(entry, outcome, result);
		transaction(tx => {
			this._pendingCount.set(Math.max(0, this._pendingCount.get() - 1), tx);
			if (outcome === 'acknowledged') {
				command.transition(OptimisticCommandState.Acknowledged, tx);
			} else if (outcome === 'conflict') {
				command.transition(OptimisticCommandState.Conflict, tx);
			} else {
				// Stays `failed`: retry() or dismiss() moves it on. Only the last few are kept for that.
				const failed = [...this._failed.get(), command];
				for (const old of failed.splice(0, Math.max(0, failed.length - FAILED_KEPT))) {
					this.entries.delete(old.opId);
					(old as OptimisticCommand).transition(OptimisticCommandState.RolledBack, tx);
				}
				this._failed.set(failed, tx);
			}
		});
		if (outcome === 'acknowledged') {
			this.entries.delete(command.opId);
			entry.resolve(result);
			return;
		}
		if (outcome === 'conflict') {
			this.entries.delete(command.opId);
			this._onDidConflict.fire(command);
		} else {
			this._onDidFail.fire(command);
		}
		entry.reject(err);
	}

	private withTimeout<T>(promise: Promise<T>, kind: string, timeoutMs: number): Promise<T> {
		if (!(timeoutMs > 0) || !Number.isFinite(timeoutMs)) {
			return promise;
		}
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => reject(new RemoteCommandTimeoutError(kind, timeoutMs)), timeoutMs);
			promise.then(value => {
				clearTimeout(timer);
				resolve(value);
			}, err => {
				clearTimeout(timer);
				reject(err);
			});
		});
	}

	/** Resolves after `ms`, or at once when the queue is disposed. */
	private wait(ms: number): Promise<void> {
		return new Promise<void>(resolve => {
			const done = () => {
				clearTimeout(timer);
				this.waits.delete(done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			this.waits.add(done);
		});
	}

	/** Resolves when the server can be reached (at once when it can, or nothing says otherwise), or the queue is disposed. */
	private whenOnline(): Promise<void> {
		const online = this.online;
		if (!online || online.get()) {
			return Promise.resolve();
		}
		return new Promise<void>(resolve => {
			// The autorun can call done() before it returns: a disposed holder disposes what it is given later.
			const watch = new MutableDisposable<IDisposable>();
			let finished = false;
			const done = () => {
				if (finished) {
					return;
				}
				finished = true;
				watch.dispose();
				this.waits.delete(done);
				resolve();
			};
			this.waits.add(done);
			watch.value = autorun(reader => {
				if (online.read(reader)) {
					done();
				}
			});
		});
	}

	override dispose(): void {
		this.disposed = true;
		for (const finish of [...this.waits]) {
			finish();
		}
		// Commands that had not been sent yet end here; the one on its way ends when its send returns.
		for (const [key, lane] of this.lanes) {
			const waiting = this.running.has(key) ? lane.splice(1) : lane.splice(0);
			for (const entry of waiting) {
				this.entries.delete(entry.command.opId);
				entry.reject(new CancellationError());
			}
			if (!lane.length) {
				this.lanes.delete(key);
			}
		}
		super.dispose();
	}
}
