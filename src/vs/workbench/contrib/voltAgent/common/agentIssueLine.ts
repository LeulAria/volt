/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTrackerContainerMeta, IVoltTrackerLabel, IVoltTrackerPriority, IVoltTrackerUser } from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * The New issue box's one line: `p1`-`p4` pick a priority (p1 the most urgent the tracker has),
 * `#label` a label and `@person` (or `@me`) an assignee, by name or login, whole or the start of it.
 * Words that match nothing stay in the title.
 */

/** What the title line asks for, with the words that asked taken out. */
export interface IParsedIssueLine {
	readonly title: string;
	readonly priority?: IVoltTrackerPriority;
	readonly labels: readonly IVoltTrackerLabel[];
	readonly people: readonly IVoltTrackerUser[];
}

/** Priorities from the most urgent down, the ones with a rank only. */
export function rankedPriorities(meta: IVoltTrackerContainerMeta | undefined): IVoltTrackerPriority[] {
	return (meta?.priorities ?? []).filter(item => item.rank !== undefined).sort((a, b) => a.rank! - b.rank!);
}

export function parseIssueLine(line: string, meta: IVoltTrackerContainerMeta | undefined, me: IVoltTrackerUser | undefined): IParsedIssueLine {
	const priorities = rankedPriorities(meta);
	let priority: IVoltTrackerPriority | undefined;
	const labels: IVoltTrackerLabel[] = [];
	const people: IVoltTrackerUser[] = [];
	const kept: string[] = [];
	for (const word of line.split(/\s+/)) {
		const lower = word.toLowerCase();
		const p = /^p([1-4])$/.exec(lower);
		if (p && priorities.length) {
			priority = priorities[Math.min(priorities.length - 1, Number(p[1]) - 1)];
			continue;
		}
		if (lower.length > 1 && lower.startsWith('#') && meta) {
			const name = lower.slice(1);
			const label = meta.labels.find(item => item.name.toLowerCase() === name) ?? meta.labels.find(item => item.name.toLowerCase().startsWith(name));
			if (label) {
				if (!labels.includes(label)) {
					labels.push(label);
				}
				continue;
			}
		}
		if (lower.length > 1 && lower.startsWith('@')) {
			const name = lower.slice(1);
			const person = name === 'me' && me ? me
				: meta?.members.find(item => item.login?.toLowerCase() === name) ?? meta?.members.find(item => item.name.toLowerCase().startsWith(name) || !!item.login?.toLowerCase().startsWith(name));
			if (person) {
				if (!people.some(item => item.id === person.id)) {
					people.push(person);
				}
				continue;
			}
		}
		kept.push(word);
	}
	return { title: kept.join(' ').trim(), priority, labels, people };
}
