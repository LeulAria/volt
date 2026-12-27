/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';

/**
 * Which pull requests have a Tests run going, by `pr.key`, for the dot grid on the PR view's Tests
 * tab and on the pull request list's rows. The Tests tab reports what it reads; once it is closed,
 * the run's own check (its reports on disk) is asked again here until the run ends.
 */

/** How often a run whose Tests tab is closed is checked again. */
const RECHECK_MS = 3000;

const running = new Map<string, () => Promise<boolean>>();
const onDidChangeEmitter = new Emitter<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Fires with the `pr.key` whose running state changed. */
export const onDidChangePrTestsRunning: Event<string> = onDidChangeEmitter.event;

export function isPrTestsRunning(key: string): boolean {
	return running.has(key);
}

/** `recheck`: whether the run is still going, read again from its reports. */
export function setPrTestsRunning(key: string, busy: boolean, recheck: () => Promise<boolean>): void {
	if (busy) {
		const was = running.has(key);
		running.set(key, recheck);
		if (!was) {
			onDidChangeEmitter.fire(key);
		}
		schedule();
	} else if (running.delete(key)) {
		onDidChangeEmitter.fire(key);
	}
}

function schedule(): void {
	if (timer || !running.size) {
		return;
	}
	timer = setTimeout(async () => {
		timer = undefined;
		await Promise.all([...running].map(async ([key, recheck]) => {
			const busy = await recheck().catch(() => false);
			if (!busy && running.get(key) === recheck) {
				running.delete(key);
				onDidChangeEmitter.fire(key);
			}
		}));
		schedule();
	}, RECHECK_MS);
}
