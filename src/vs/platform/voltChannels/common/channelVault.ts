/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IChannelSecrets } from './channelHostTypes.js';
import type { IVoltChannelIO } from './voltChannels.js';

const TOKEN_NAME = /access|refresh|token|jwt|secret|password|pasted/i;

/** The tokens in a saved value: what its token-like fields hold, or all of it when it is not an object. */
function tokensOf(value: string): string[] {
	try {
		const parsed: unknown = JSON.parse(value);
		if (parsed && typeof parsed === 'object') {
			return Object.entries(parsed).filter((entry): entry is [string, string] => TOKEN_NAME.test(entry[0]) && typeof entry[1] === 'string').map(([, token]) => token);
		}
	} catch {
		// A bare token.
	}
	return [value];
}

/**
 * The tokens one app renews by itself, as one entry in the secret store. Reads are from memory, so an
 * adapter needs no await; writes go out in order.
 */
export class ChannelVault implements NonNullable<IVoltChannelIO['vault']> {

	private writing: Promise<void> = Promise.resolve();
	private closed = false;

	private constructor(private readonly key: string, private readonly values: Map<string, string>, private readonly secrets: IChannelSecrets, private readonly log: (message: string) => void) { }

	static async open(key: string, secrets: IChannelSecrets, log: (message: string) => void): Promise<ChannelVault> {
		const values = new Map<string, string>();
		try {
			const saved: unknown = JSON.parse(await secrets.get(key) ?? '{}');
			for (const [name, value] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
				if (typeof value === 'string') {
					values.set(name, value);
				}
			}
		} catch {
			// Unreadable: the app signs in again with what the user entered.
			log('the renewed tokens could not be read');
		}
		return new ChannelVault(key, values, secrets, log);
	}

	/** What must never show in a log or a message. */
	get tokens(): readonly string[] {
		return [...this.values.values()].flatMap(tokensOf);
	}

	get(key: string): string | undefined {
		return this.values.get(key);
	}

	set(key: string, value: string | undefined): void {
		if (this.closed || this.values.get(key) === value) {
			return;
		}
		if (value === undefined) {
			this.values.delete(key);
		} else {
			this.values.set(key, value);
		}
		const all = JSON.stringify(Object.fromEntries(this.values));
		this.writing = this.writing.then(() => this.secrets.set(this.key, all)).catch(() => this.log('the renewed tokens could not be saved'));
	}

	whenSaved(): Promise<void> {
		return this.writing;
	}

	/** Takes no more values, and resolves once the ones it took are saved. */
	close(): Promise<void> {
		this.closed = true;
		return this.writing;
	}
}
