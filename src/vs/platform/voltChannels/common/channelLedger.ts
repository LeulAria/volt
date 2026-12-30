/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChannelStore, IChannelLedgerRecord } from './channelStore.js';
import { IVoltChannelAction, VoltChannelKind } from './voltChannels.js';

/** A button works this long. The request itself keeps waiting in Volt. */
export const CHANNEL_APPROVAL_TTL_MS = 60 * 60_000;

export interface IChannelLedgerOptions {
	readonly now: () => number;
	readonly randomId: () => string;
	readonly digest: (text: string) => string;
}

export type ChannelClaim =
	| { readonly ok: true; readonly entry: IChannelLedgerRecord; readonly choice: string }
	| { readonly ok: false; readonly reason: 'unknown' | 'used' | 'expired' | 'elsewhere'; readonly entry?: IChannelLedgerRecord };

/** Which button may still do what. A button carries an opaque id; everything else is looked up here. */
export class ChannelLedger {

	constructor(private readonly store: ChannelStore, private readonly options: IChannelLedgerOptions) { }

	hash(args: string): string {
		return this.options.digest(args);
	}

	/** Records a request before its buttons are shown. Returns the button id per choice. */
	async issue(request: Omit<IChannelLedgerRecord, 'id' | 'choices' | 'argsHash' | 'expiresAt' | 'usedAt'>, args: string, choices: readonly string[]): Promise<{ readonly buttons: ReadonlyMap<string, string> }> {
		const buttons = new Map(choices.map(choice => [choice, this.options.randomId()] as const));
		await this.store.setLedger({
			...request,
			id: this.options.randomId(),
			choices: Object.fromEntries([...buttons].map(([choice, id]) => [id, choice])),
			argsHash: this.hash(args),
			expiresAt: this.options.now() + CHANNEL_APPROVAL_TTL_MS,
		});
		return { buttons };
	}

	/** What a press stands for, without using it up. */
	find(kind: VoltChannelKind, action: IVoltChannelAction): ChannelClaim {
		const entry = this.store.ledger.find(item => Object.hasOwn(item.choices, action.action));
		if (!entry) {
			return { ok: false, reason: 'unknown' };
		}
		if (entry.channel !== kind || entry.conversation !== action.conversation || entry.thread !== action.thread) {
			return { ok: false, reason: 'elsewhere', entry };
		}
		if (entry.usedAt !== undefined) {
			return { ok: false, reason: 'used', entry };
		}
		if (entry.expiresAt <= this.options.now()) {
			return { ok: false, reason: 'expired', entry };
		}
		return { ok: true, entry, choice: entry.choices[action.action] };
	}

	/** Uses the entry up, on disk, before anything is done with it. False when another press was first. */
	async use(entry: IChannelLedgerRecord): Promise<boolean> {
		const current = this.store.ledger.find(item => item.id === entry.id);
		if (!current || current.usedAt !== undefined) {
			return false;
		}
		await this.store.setLedger({ ...current, usedAt: this.options.now() });
		return true;
	}
}
