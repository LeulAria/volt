/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOptimisticCommand } from './optimisticCommand.js';
import { OptimisticEntityStore, OptimisticReducer } from './optimisticEntityStore.js';
import { IRemoteCommandHandle, IRemoteCommandQueueOptions, IRemoteCommandSpec, RemoteCommandQueue } from './remoteCommandQueue.js';

export const IVoltOptimisticService = createDecorator<IVoltOptimisticService>('voltOptimisticService');

/** A change to one entity of a store: shown at once, sent in order, settled when the server answered. */
export interface IOptimisticChange<V, R> extends Omit<IRemoteCommandSpec<R>, 'key' | 'apply' | 'settle'> {
	readonly store: OptimisticEntityStore<string, V>;
	/** The entity in `store`. */
	readonly entity: string;
	/** The command queue's key when it is not `entity` (several stores sharing one order). */
	readonly lane?: string;
	/** What the change does to the entity. Pure: it runs again whenever the server's value changes under it. */
	readonly reduce: OptimisticReducer<V>;
	/**
	 * The server's state reaches this window after its answer (a mirrored collection): the change
	 * stays shown until the store is told the entity changed, at most this long. See
	 * OptimisticEntityStore.ack. A function is asked when the answer arrives, and says undefined
	 * when the state is here already.
	 */
	readonly awaitAuthoritativeMs?: number | (() => number | undefined);
	/** The entity as the server has it after the command, when its answer says so. */
	readonly authoritative?: (result: R) => { readonly value: V | undefined; readonly version?: number } | undefined;
}

/**
 * The window's optimistic state: what the user did shows at once, is sent to the server in order
 * and is reconciled with the server's answer. One command queue for the window (per-key order,
 * retry, resend after a reconnect) and one entity store per domain ('history', 'runtime', …).
 *
 * Services that own a domain read their values through their store and change them with
 * {@link change}; the UI keeps reading those services (or the stores' observables).
 */
export interface IVoltOptimisticService {
	readonly _serviceBrand: undefined;
	readonly commands: RemoteCommandQueue;
	/** False while the server the commands go to cannot be reached; true when nothing said otherwise. */
	readonly online: IObservable<boolean>;
	/** The domain's store, made on first use and the same one from then on. */
	store<V>(domain: string): OptimisticEntityStore<string, V>;
	/** Shows `change` now and sends it; resolves with the server's answer, rejects when it failed for good. */
	change<V, R>(change: IOptimisticChange<V, R>): Promise<R>;
	/** As {@link change}, with the command to follow (its state, its attempts). */
	changeWithHandle<V, R>(change: IOptimisticChange<V, R>): IRemoteCommandHandle<R>;
	/**
	 * Says when the server can be reached, and which errors mean a send was lost with the connection.
	 * The agent server's client sets it, for as long as the window lives; without one (undefined),
	 * commands are sent as they come.
	 */
	setConnection(connection: IOptimisticConnection | undefined): void;
}

export interface IOptimisticConnection {
	readonly online: IObservable<boolean>;
	readonly isDisconnect?: (err: unknown) => boolean;
}

export class VoltOptimisticService extends Disposable implements IVoltOptimisticService {

	declare readonly _serviceBrand: undefined;

	private readonly connection: ISettableObservable<IOptimisticConnection | undefined>;
	readonly online: IObservable<boolean>;
	readonly commands: RemoteCommandQueue;
	private readonly stores = new Map<string, OptimisticEntityStore<string, unknown>>();

	constructor(options?: Omit<IRemoteCommandQueueOptions, 'online' | 'isDisconnect'>) {
		super();
		this.connection = observableValue<IOptimisticConnection | undefined>('voltOptimistic.connection', undefined);
		this.online = derived(reader => this.connection.read(reader)?.online.read(reader) ?? true);
		this.commands = this._register(new RemoteCommandQueue({
			...options,
			online: this.online,
			isDisconnect: err => !!this.connection.get()?.isDisconnect?.(err),
		}));
		this._register(toDisposable(() => {
			for (const store of this.stores.values()) {
				store.dispose();
			}
			this.stores.clear();
		}));
	}

	store<V>(domain: string): OptimisticEntityStore<string, V> {
		let store = this.stores.get(domain);
		if (!store) {
			store = new OptimisticEntityStore<string, unknown>(domain);
			this.stores.set(domain, store);
		}
		return store as OptimisticEntityStore<string, V>;
	}

	change<V, R>(change: IOptimisticChange<V, R>): Promise<R> {
		return this.changeWithHandle(change).result;
	}

	changeWithHandle<V, R>(change: IOptimisticChange<V, R>): IRemoteCommandHandle<R> {
		const { store, entity, lane, reduce, awaitAuthoritativeMs, authoritative, ...spec } = change;
		return this.commands.enqueue<R>({
			...spec,
			key: lane ?? entity,
			apply: (command: IOptimisticCommand) => store.apply(entity, command.opId, reduce),
			settle: (command, outcome, result) => {
				if (outcome === 'acknowledged') {
					const state = authoritative?.(result as R);
					const waitMs = typeof awaitAuthoritativeMs === 'function' ? awaitAuthoritativeMs() : awaitAuthoritativeMs;
					store.ack(command.opId, state ? state : waitMs ? { awaitAuthoritativeMs: waitMs } : undefined);
				} else if (outcome === 'conflict') {
					store.conflict(command.opId, command.error);
				} else {
					store.reject(command.opId);
				}
			},
		});
	}

	setConnection(connection: IOptimisticConnection | undefined): void {
		this.connection.set(connection, undefined);
	}
}
