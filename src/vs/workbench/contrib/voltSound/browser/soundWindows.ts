/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';

/**
 * Volt's windows as one player. A web lock is held by the window that plays; when it closes or
 * crashes the browser hands the lock to the next one by itself, so two never play and a dead one
 * never blocks the rest. Windows tell each other what they see over a broadcast channel.
 */
export class SoundWindows<T> extends Disposable {
	private readonly channel: BroadcastChannel | undefined;
	private readonly _onDidLead = this._register(new Emitter<void>());
	readonly onDidLead = this._onDidLead.event;
	private readonly _onDidReceive = this._register(new Emitter<T>());
	readonly onDidReceive = this._onDidReceive.event;

	private _leads = false;
	get leads(): boolean { return this._leads; }

	constructor(win: Window & typeof globalThis, name: string) {
		super();
		if (typeof win.BroadcastChannel === 'function') {
			const channel = this.channel = new win.BroadcastChannel(name);
			channel.onmessage = event => this._onDidReceive.fire(event.data as T);
			this._register(toDisposable(() => channel.close()));
		}
		const { locks } = win.navigator;
		if (!locks) {
			// An insecure origin has neither: this window can only speak for itself.
			queueMicrotask(() => this.lead());
			return;
		}
		const abort = new AbortController();
		let release: (() => void) | undefined;
		locks.request(name, { signal: abort.signal }, () => new Promise<void>(resolve => {
			release = resolve;
			this.lead();
		})).catch(() => undefined /* aborted on dispose */);
		this._register(toDisposable(() => {
			this._leads = false;
			abort.abort();
			release?.();
		}));
	}

	private lead(): void {
		if (!this._store.isDisposed) {
			this._leads = true;
			this._onDidLead.fire();
		}
	}

	/** Tells the other windows. */
	send(message: T): void {
		try {
			this.channel?.postMessage(message);
		} catch {
			// closed meanwhile
		}
	}
}
