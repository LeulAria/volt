/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cpuPressure, IRelayMachine, memoryPressure } from '../relay/relayMachines.js';
import { IFleetBoardRow } from './fleetBoard.js';

/** The groups of Fleet's Agents tab, in the order they are listed. */
export type FleetAgentsGroup = 'needs' | 'agents' | 'subagents' | 'queue' | 'background';
export const FLEET_AGENTS_GROUPS: readonly FleetAgentsGroup[] = ['needs', 'agents', 'subagents', 'queue', 'background'];

/** What the Agents tab shows: every group, or one of them. Working is the Agents group, only the ones running a turn. */
export type FleetAgentsView = 'all' | 'needs' | 'working' | 'subagents' | 'queue' | 'background';
export const FLEET_AGENTS_VIEWS: readonly FleetAgentsView[] = ['all', 'needs', 'working', 'subagents', 'queue', 'background'];

/** A stored view; anything else is All. */
export function parseFleetAgentsView(stored: string | undefined): FleetAgentsView {
	return FLEET_AGENTS_VIEWS.find(view => view === stored) ?? 'all';
}

/** Stored group ids (folded groups); anything unreadable is none. */
export function parseFleetGroups(stored: string | undefined): Set<FleetAgentsGroup> {
	try {
		const ids: unknown = JSON.parse(stored ?? '[]');
		return new Set(Array.isArray(ids) ? FLEET_AGENTS_GROUPS.filter(group => ids.includes(group)) : []);
	} catch {
		return new Set();
	}
}

export function fleetViewShows(view: FleetAgentsView, group: FleetAgentsGroup): boolean {
	return view === 'all' || view === group || (view === 'working' && group === 'agents');
}

/** The one-click filters. A row has to pass every pressed one. */
export type FleetAgentsChip = 'project' | 'changed' | 'failed';

/** What the chips look at, the same for a chat, a subagent, a queued message and a process. */
export interface IFleetRowFacts {
	/** The project (or folder) its chat works in. */
	readonly repo?: string;
	/** Changed files: its own, or those of its chat's checkout. */
	readonly changed?: number;
	/** Its last run failed or was interrupted. */
	readonly failed: boolean;
}

export function fleetChipsMatch(facts: IFleetRowFacts, chips: ReadonlySet<FleetAgentsChip>, activeRepo: string | undefined): boolean {
	return (!chips.has('project') || (activeRepo !== undefined && facts.repo === activeRepo))
		&& (!chips.has('changed') || !!facts.changed)
		&& (!chips.has('failed') || facts.failed);
}

/** Local midnight of the day `now` is in. */
export function startOfDay(now: number): number {
	const day = new Date(now);
	return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
}

/** Chats whose last run ended since `since`, and how many of those ended badly. A chat never prompted ran nothing. */
export function fleetFinishedSince(rows: readonly IFleetBoardRow[], since: number): { readonly finished: number; readonly failed: number } {
	const ended = rows.filter(row => row.at >= since && !!row.task && (row.state === 'idle' || row.state === 'failed' || row.state === 'interrupted'));
	return { finished: ended.length, failed: ended.filter(row => row.state !== 'idle').length };
}

/** A machine's bars, each 0..1; a figure the machine does not report is left out. */
export interface IFleetMachineLoad {
	readonly cpu?: number;
	readonly cpus?: number;
	readonly memory?: number;
	readonly memoryUsedGb?: number;
	readonly memoryTotalGb?: number;
	/** Tasks running on it now. */
	readonly running?: number;
}

/** What a relay runner says about its machine; nothing while it is offline, since the last figures are old. */
export function fleetMachineLoad(machine: Pick<IRelayMachine, 'load' | 'online'> | undefined): IFleetMachineLoad | undefined {
	if (!machine?.online) {
		return undefined;
	}
	const { load } = machine;
	const cpuKnown = typeof load.cpu === 'number' || (typeof load.load1 === 'number' && !!load.cpus);
	const gb = (bytes: number) => bytes / 1024 ** 3;
	return {
		...(cpuKnown ? { cpu: Math.min(1, cpuPressure(load)) } : {}),
		...(load.cpus ? { cpus: load.cpus } : {}),
		...(load.memTotal && typeof load.memFree === 'number' ? { memory: memoryPressure(load), memoryUsedGb: gb(load.memTotal - load.memFree), memoryTotalGb: gb(load.memTotal) } : {}),
		...(typeof load.running === 'number' ? { running: load.running } : {}),
	};
}
