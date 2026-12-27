/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

/** Why the music steps back: something speaks or plays (it goes under), or someone is being listened to (it goes away). */
export type SoundQuiet = 'none' | 'under' | 'away';

/**
 * Who needs quiet in this window. A plain object, not a service: a composer's dictation or a
 * player holds it without knowing whether Volt's music is even loaded.
 */
class SoundQuietRegistry {
	private readonly holds = new Set<{ readonly quiet: SoundQuiet }>();
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;

	/** Holds quiet until disposed. */
	hold(quiet: Exclude<SoundQuiet, 'none'>): IDisposable {
		const entry = { quiet };
		this.holds.add(entry);
		this._onDidChange.fire();
		return toDisposable(() => {
			if (this.holds.delete(entry)) {
				this._onDidChange.fire();
			}
		});
	}

	get current(): SoundQuiet {
		return quietest([...this.holds].map(entry => entry.quiet));
	}
}

export function quietest(all: readonly SoundQuiet[]): SoundQuiet {
	return all.includes('away') ? 'away' : all.includes('under') ? 'under' : 'none';
}

export const soundQuiet = new SoundQuietRegistry();
