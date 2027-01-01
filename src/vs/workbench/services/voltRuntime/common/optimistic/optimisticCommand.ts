/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable, ISettableObservable, ITransaction, observableValue } from '../../../../../base/common/observable.js';
import { generateUuid } from '../../../../../base/common/uuid.js';

/**
 * Where a command the user gave is on its way to the server.
 *
 * created -> optimistic -> sent -> acknowledged
 *                           \-> failed -> retrying -> sent ...
 *                                      \-> rolledBack
 *                           \-> conflict
 *
 * `acknowledged`, `rolledBack` and `conflict` are final. `failed` is final until someone retries
 * the command by hand or lets it go (see RemoteCommandQueue.retry and .dismiss).
 */
export const enum OptimisticCommandState {
	/** Made, its effect not on screen yet. */
	Created = 'created',
	/** Its effect is on screen; it waits its turn, or for the connection. */
	Optimistic = 'optimistic',
	/** On its way to the server. */
	Sent = 'sent',
	/** The server did it. */
	Acknowledged = 'acknowledged',
	/** The send failed. Its effect is off screen once no retry follows. */
	Failed = 'failed',
	/** Failed in a way that is worth another try: it waits (backoff, or the connection) and is sent again. */
	Retrying = 'retrying',
	/** Given up: its effect was taken back, the state is the server's. */
	RolledBack = 'rolledBack',
	/** The server refused it because what it was based on changed. */
	Conflict = 'conflict',
}

const NEXT: Record<OptimisticCommandState, readonly OptimisticCommandState[]> = {
	[OptimisticCommandState.Created]: [OptimisticCommandState.Optimistic, OptimisticCommandState.Sent, OptimisticCommandState.RolledBack],
	[OptimisticCommandState.Optimistic]: [OptimisticCommandState.Sent, OptimisticCommandState.RolledBack],
	[OptimisticCommandState.Sent]: [OptimisticCommandState.Acknowledged, OptimisticCommandState.Failed, OptimisticCommandState.Conflict],
	[OptimisticCommandState.Failed]: [OptimisticCommandState.Retrying, OptimisticCommandState.RolledBack, OptimisticCommandState.Conflict],
	[OptimisticCommandState.Retrying]: [OptimisticCommandState.Sent, OptimisticCommandState.RolledBack],
	[OptimisticCommandState.Acknowledged]: [],
	[OptimisticCommandState.RolledBack]: [],
	[OptimisticCommandState.Conflict]: [],
};

/** No further state follows: the command was done, given up or refused. */
export function isFinalCommandState(state: OptimisticCommandState): boolean {
	return !NEXT[state].length;
}

/** One thing the user did, on its way to the server. */
export interface IOptimisticCommand<P = unknown> {
	/** Names this command: acks, failures and retries refer to it. */
	readonly opId: string;
	/** What it does (`history.setPinned`, `queue.remove`). */
	readonly kind: string;
	/** The entity it changes. Commands for one key are sent one after another, in the order given. */
	readonly key: string;
	readonly payload: P;
	/** The same for every send of this command, so a server that saw it acts once. */
	readonly idempotencyKey: string;
	readonly createdAt: number;
	/** What to call it when it fails ("Archive 'Fix login'"); absent for commands nobody is told about. */
	readonly label?: string;
	/** Tries used so far: 0 until the first send, 2 or more on a retry. A send lost with the connection uses none. */
	readonly attempt: number;
	/** Times it went out, those lost with the connection included: above 1, the server may have seen it before. */
	readonly sends: number;
	readonly state: IObservable<OptimisticCommandState>;
	/** Why the last send failed. */
	readonly error: unknown;
}

export interface IOptimisticCommandInit<P> {
	readonly kind: string;
	readonly key: string;
	readonly payload: P;
	readonly idempotencyKey?: string;
	readonly label?: string;
	readonly opId?: string;
	readonly createdAt?: number;
}

export class OptimisticCommand<P = unknown> implements IOptimisticCommand<P> {

	readonly opId: string;
	readonly kind: string;
	readonly key: string;
	readonly payload: P;
	readonly idempotencyKey: string;
	readonly createdAt: number;
	readonly label?: string;
	attempt = 0;
	sends = 0;
	error: unknown;

	private readonly _state: ISettableObservable<OptimisticCommandState>;
	readonly state: IObservable<OptimisticCommandState>;

	constructor(init: IOptimisticCommandInit<P>) {
		this.opId = init.opId ?? generateUuid();
		this.kind = init.kind;
		this.key = init.key;
		this.payload = init.payload;
		this.idempotencyKey = init.idempotencyKey ?? this.opId;
		this.createdAt = init.createdAt ?? Date.now();
		this.label = init.label;
		this._state = observableValue<OptimisticCommandState>(`optimisticCommand.${this.kind}`, OptimisticCommandState.Created);
		this.state = this._state;
	}

	/**
	 * Moves the command on. A step the lifecycle does not have (a second ack, a failure after the
	 * ack) changes nothing and returns false: late and repeated answers are ignored here.
	 */
	transition(next: OptimisticCommandState, tx?: ITransaction): boolean {
		const current = this._state.get();
		if (current === next || !NEXT[current].includes(next)) {
			return false;
		}
		this._state.set(next, tx);
		return true;
	}
}
