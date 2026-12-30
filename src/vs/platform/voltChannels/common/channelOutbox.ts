/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChannelStore, IChannelOutRecord } from './channelStore.js';
import { ChannelApiError } from './channelSupport.js';
import { IVoltChannelSent } from './voltChannels.js';

/** The four messages a thread gets about its work. */
export type ChannelMessageKind = 'started' | 'question' | 'approval' | 'result';

/** One message, ever, per chat, turn and kind. A turn can ask several times: `ref` names which. */
export function outboxKey(chatId: string, turnId: string, kind: ChannelMessageKind, ref?: string): string {
	return JSON.stringify(ref === undefined ? [chatId, turnId, kind] : [chatId, turnId, kind, ref]);
}

/** The request never left this computer. */
const NOT_SENT = /ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|getaddrinfo/;

/** What a failed send means for sending it again. */
export function outcomeOfFailure(err: unknown): 'retry' | 'unsure' | 'failed' {
	if (!(err instanceof ChannelApiError)) {
		return 'unsure';
	}
	if (err.status === 429 || (err.status === 0 && NOT_SENT.test(err.message))) {
		return 'retry';
	}
	return err.status === 0 || err.status >= 500 ? 'unsure' : 'failed';
}

/**
 * Sends each message at most once, across reconnects and restarts: the intent is on disk before the
 * app is called, and only a call that certainly did not arrive is made again.
 */
export class ChannelOutbox {

	constructor(private readonly store: ChannelStore, private readonly log: (message: string) => void) { }

	sent(key: string): IChannelOutRecord | undefined {
		return this.store.out(key);
	}

	/** Whether nothing more will be sent for `key`. */
	settled(key: string): boolean {
		const record = this.store.out(key);
		return !!record && record.state !== 'retry';
	}

	/** Undefined when it was sent before, or could not be sent now (see {@link settled}). */
	async post(key: string, send: () => Promise<IVoltChannelSent>): Promise<IVoltChannelSent | undefined> {
		if (this.settled(key)) {
			return undefined;
		}
		await this.store.setOut(key, { state: 'intent' });
		let sent: IVoltChannelSent;
		try {
			sent = await send();
		} catch (err) {
			const state = outcomeOfFailure(err);
			await this.store.setOut(key, { state });
			this.log(`a message was not delivered (${state}, status ${err instanceof ChannelApiError ? err.status : 'unknown'})`);
			return undefined;
		}
		await this.store.setOut(key, { state: 'sent', messageId: sent.messageId, thread: sent.thread });
		return sent;
	}
}
