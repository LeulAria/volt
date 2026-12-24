/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';

/** How full a chat's context window is, as its composer's ring last drew it. */
export interface IAgentContextReading {
	/** 0 to 100. */
	readonly percent: number;
	readonly used: number;
	readonly limit: number;
}

/**
 * Each open chat's context reading, by session id: the chat's editor publishes it on every repaint
 * of its ring, and the side toolbar's Context section shows the chat in front.
 */
const readings = new Map<string, IAgentContextReading>();
const emitter = new Emitter<string>();

/** Fires with the session id whose reading changed. */
export const onDidChangeAgentContextReading: Event<string> = emitter.event;

export function agentContextReading(sessionId: string | undefined): IAgentContextReading | undefined {
	return sessionId ? readings.get(sessionId) : undefined;
}

/** Undefined forgets the chat (its editor closed). */
export function setAgentContextReading(sessionId: string, reading: IAgentContextReading | undefined): void {
	const last = readings.get(sessionId);
	if (!reading) {
		if (readings.delete(sessionId)) {
			emitter.fire(sessionId);
		}
		return;
	}
	if (last?.percent !== reading.percent || last.used !== reading.used || last.limit !== reading.limit) {
		readings.set(sessionId, reading);
		emitter.fire(sessionId);
	}
}
