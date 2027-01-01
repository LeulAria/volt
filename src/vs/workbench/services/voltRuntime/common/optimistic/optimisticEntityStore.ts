/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable, ISettableObservable, ITransaction, observableValue, transaction } from '../../../../../base/common/observable.js';

/** What a pending command does to the entity it changes. Pure: it runs again on every rebase. */
export type OptimisticReducer<V> = (value: V | undefined) => V | undefined;

interface IPendingOp<V> {
	readonly opId: string;
	readonly reduce: OptimisticReducer<V>;
	/** The server answered; the op only waits for its state to arrive (see {@link OptimisticEntityStore.ack}). */
	readonly acked?: boolean;
}

interface IAuthoritative<V> {
	readonly value: V | undefined;
	readonly version: number;
}

class Entity<V> {
	readonly authoritative: ISettableObservable<IAuthoritative<V>>;
	readonly pending: ISettableObservable<readonly IPendingOp<V>[]>;
	readonly visible: IObservable<V | undefined>;
	/** Handed to a reader: kept while the store lives, so the reader's observable stays the entity's. */
	observed = false;

	constructor(name: string) {
		this.authoritative = observableValue<IAuthoritative<V>>(`${name}.authoritative`, { value: undefined, version: 0 });
		this.pending = observableValue<readonly IPendingOp<V>[]>(`${name}.pending`, []);
		this.visible = derived(reader => rebase(this.authoritative.read(reader).value, this.pending.read(reader)));
	}
}

function rebase<V>(base: V | undefined, ops: readonly IPendingOp<V>[]): V | undefined {
	let value = base;
	for (const op of ops) {
		value = op.reduce(value);
	}
	return value;
}

/** A command the server refused because its base changed; told once per command. */
export interface IOptimisticConflict<K> {
	readonly key: K;
	readonly opId: string;
	readonly detail: unknown;
}

export interface IOptimisticAck<V> {
	/** The entity as the server has it now, with the command done. Sets the authoritative value with the ack. */
	readonly value?: V | undefined;
	readonly version?: number;
	/**
	 * The server's state arrives after its answer (a mirrored collection published a moment later).
	 * The op's effect stays on screen until {@link OptimisticEntityStore.setAuthoritative} or
	 * {@link OptimisticEntityStore.authoritativeChanged} is called for its entity, or this many
	 * milliseconds passed, so the row does not show the old state in between.
	 */
	readonly awaitAuthoritativeMs?: number;
}

/** How long acked ops are remembered, to tell a repeated ack from an unknown one. */
const SETTLED_REMEMBERED = 512;

/**
 * What the server says each entity is (authoritative, with a version) and what this window did to
 * it that the server has not confirmed yet (pending ops). What the UI shows is never stored: it is
 * the authoritative value with the pending ops applied in the order they were made, derived again
 * whenever either changes. So:
 *
 * - a server update arriving under pending ops is rebased, not overwritten by them or overwriting them;
 * - an ack removes that op alone, and a failure removes that op alone: nothing is ever put back
 *   from a saved copy, so ops made later (and server updates received meanwhile) are kept;
 * - a server update whose version is not newer than the one held is ignored (late or repeated);
 * - acks are matched by op id, and a second ack for the same op does nothing.
 *
 * Two ways to feed it. Push: call {@link setAuthoritative} and read {@link visible} / {@link get}.
 * Pull: keep the server's values elsewhere (the agent server's mirror) and read through
 * {@link project}, which applies the pending ops to the value given.
 */
export class OptimisticEntityStore<K extends string, V> implements IDisposable {

	private readonly entities = new Map<K, Entity<V>>();
	private readonly opKeys = new Map<string, K>();
	private readonly settled = new Set<string>();
	private readonly graces = new Map<string, IDisposable>();
	private readonly _pendingCount: ISettableObservable<number>;
	/** Ops the server has not confirmed, over all entities. */
	readonly pendingCount: IObservable<number>;

	private changeEmitter: Emitter<K> | undefined;
	private conflictEmitter: Emitter<IOptimisticConflict<K>> | undefined;
	private disposed = false;

	constructor(private readonly name = 'optimistic') {
		this._pendingCount = observableValue<number>(`${name}.pendingCount`, 0);
		this.pendingCount = this._pendingCount;
	}

	/** An entity's shown value may have changed: its authoritative value or its pending ops did. */
	get onDidChange(): Event<K> {
		this.changeEmitter ??= new Emitter<K>();
		return this.changeEmitter.event;
	}

	get onDidConflict(): Event<IOptimisticConflict<K>> {
		this.conflictEmitter ??= new Emitter<IOptimisticConflict<K>>();
		return this.conflictEmitter.event;
	}

	//#region What the server says

	/**
	 * The entity as the server has it. With a `version`, one that is not newer than the version held
	 * is ignored and false is returned; without, it counts as the next version. `undefined` is an
	 * entity the server does not have (deleted).
	 */
	setAuthoritative(key: K, value: V | undefined, version?: number, tx?: ITransaction): boolean {
		const entity = this.entity(key);
		const current = entity.authoritative.get();
		if (version !== undefined && version <= current.version) {
			return false;
		}
		const update = (within: ITransaction) => {
			entity.authoritative.set({ value, version: version ?? current.version + 1 }, within);
			this.releaseAcked(key, entity, within);
		};
		if (tx) {
			update(tx);
		} else {
			transaction(update);
		}
		this.collect(key, entity);
		this.changeEmitter?.fire(key);
		return true;
	}

	/**
	 * Pull mode: the server's value for `key`, kept elsewhere, changed. Ops that were acked and only
	 * waited for that state go now.
	 */
	authoritativeChanged(key: K): void {
		const entity = this.entities.get(key);
		if (!entity || !entity.pending.get().some(op => op.acked)) {
			return;
		}
		transaction(tx => this.releaseAcked(key, entity, tx));
		this.collect(key, entity);
		this.changeEmitter?.fire(key);
	}

	authoritative(key: K): V | undefined {
		return this.entities.get(key)?.authoritative.get().value;
	}

	version(key: K): number {
		return this.entities.get(key)?.authoritative.get().version ?? 0;
	}

	//#endregion

	//#region What this window did

	/** Shows a command's effect on `key` from now on, after the ops already pending for it. */
	apply(key: K, opId: string, reduce: OptimisticReducer<V>): void {
		if (this.disposed || this.opKeys.has(opId)) {
			return;
		}
		this.settled.delete(opId);
		const entity = this.entity(key);
		this.opKeys.set(opId, key);
		transaction(tx => {
			entity.pending.set([...entity.pending.get(), { opId, reduce }], tx);
			this._pendingCount.set(this._pendingCount.get() + 1, tx);
		});
		this.changeEmitter?.fire(key);
	}

	/**
	 * The server did the command: its op goes, and the ops made after it stay. False when the op is
	 * not pending (acked before, failed before, or never applied): a repeated ack changes nothing.
	 */
	ack(opId: string, ack?: IOptimisticAck<V>): boolean {
		const key = this.opKeys.get(opId);
		if (key === undefined) {
			return false;
		}
		const entity = this.entities.get(key)!;
		if (ack && (Object.prototype.hasOwnProperty.call(ack, 'value') || ack.version !== undefined)) {
			// The answer carries the state: both change at once, so readers see one step.
			const current = entity.authoritative.get();
			const fresh = ack.version === undefined || ack.version > current.version;
			transaction(tx => {
				if (fresh) {
					entity.authoritative.set({ value: ack.value, version: ack.version ?? current.version + 1 }, tx);
					this.releaseAcked(key, entity, tx);
				}
				this.removeOp(key, entity, opId, tx);
			});
		} else if (ack?.awaitAuthoritativeMs) {
			if (entity.pending.get().find(op => op.opId === opId)?.acked) {
				return false;
			}
			// Same reducers, so what is shown does not change: nothing is fired.
			entity.pending.set(entity.pending.get().map(op => op.opId === opId ? { ...op, acked: true } : op), undefined);
			this.graces.set(opId, disposableTimeout(() => this.ack(opId), ack.awaitAuthoritativeMs));
			return true;
		} else {
			transaction(tx => this.removeOp(key, entity, opId, tx));
		}
		this.collect(key, entity);
		this.changeEmitter?.fire(key);
		return true;
	}

	/**
	 * The command failed: its op goes and the entity shows what the server has, with the ops still
	 * pending applied. Nothing is restored from before the command.
	 */
	reject(opId: string): boolean {
		const key = this.opKeys.get(opId);
		if (key === undefined) {
			return false;
		}
		const entity = this.entities.get(key)!;
		transaction(tx => this.removeOp(key, entity, opId, tx));
		this.collect(key, entity);
		this.changeEmitter?.fire(key);
		return true;
	}

	/** As {@link reject}, and {@link onDidConflict} fires: once, as the op is gone after it. */
	conflict(opId: string, detail?: unknown): boolean {
		const key = this.opKeys.get(opId);
		if (key === undefined || !this.reject(opId)) {
			return false;
		}
		this.conflictEmitter?.fire({ key, opId, detail });
		return true;
	}

	isPending(opId: string): boolean {
		return this.opKeys.has(opId);
	}

	/** The op was acked or failed here before (among the last few hundred). */
	wasSettled(opId: string): boolean {
		return this.settled.has(opId);
	}

	hasPending(key?: K): boolean {
		return key === undefined ? this.opKeys.size > 0 : !!this.entities.get(key)?.pending.get().length;
	}

	/** Entities with ops the server has not confirmed. */
	pendingKeys(): K[] {
		return [...new Set(this.opKeys.values())];
	}

	//#endregion

	//#region What the UI shows

	/** The entity as shown: the server's value with this window's pending ops applied in order. */
	visible(key: K): IObservable<V | undefined> {
		const entity = this.entity(key);
		entity.observed = true;
		return entity.visible;
	}

	get(key: K): V | undefined {
		return this.entities.get(key)?.visible.get();
	}

	/**
	 * Pull mode: `base` (the server's value, read by the caller) with the pending ops for `key`
	 * applied. `base` itself when nothing is pending.
	 */
	project(key: K, base: V | undefined): V | undefined {
		const ops = this.entities.get(key)?.pending.get();
		return ops?.length ? rebase(base, ops) : base;
	}

	//#endregion

	private entity(key: K): Entity<V> {
		let entity = this.entities.get(key);
		if (!entity) {
			entity = new Entity<V>(`${this.name}.${key}`);
			this.entities.set(key, entity);
		}
		return entity;
	}

	private removeOp(key: K, entity: Entity<V>, opId: string, tx: ITransaction): void {
		this.opKeys.delete(opId);
		this.graces.get(opId)?.dispose();
		this.graces.delete(opId);
		this.settled.add(opId);
		if (this.settled.size > SETTLED_REMEMBERED) {
			this.settled.delete(this.settled.values().next().value!);
		}
		entity.pending.set(entity.pending.get().filter(op => op.opId !== opId), tx);
		this._pendingCount.set(Math.max(0, this._pendingCount.get() - 1), tx);
	}

	private releaseAcked(key: K, entity: Entity<V>, tx: ITransaction): void {
		for (const op of entity.pending.get()) {
			if (op.acked) {
				this.removeOp(key, entity, op.opId, tx);
			}
		}
	}

	/** An entity nobody reads, with nothing pending and nothing from the server, is not kept. */
	private collect(key: K, entity: Entity<V>): void {
		if (!entity.observed && !entity.pending.get().length && entity.authoritative.get().value === undefined) {
			this.entities.delete(key);
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const grace of this.graces.values()) {
			grace.dispose();
		}
		this.graces.clear();
		this.opKeys.clear();
		this.entities.clear();
		this.changeEmitter?.dispose();
		this.conflictEmitter?.dispose();
	}
}
