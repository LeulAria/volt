/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CloudConnectVia, CloudInstanceCategory, CloudMachineState, ICloudInstanceType, ICloudMachine } from '../../../../../platform/voltCloud/common/voltCloud.js';

/**
 * Run on > a cloud machine: which one the project's new chats go to. Either a machine Volt already
 * launched (`machineId`), or a size to launch one of (`instanceType`), picked in the Run on menu.
 */
export interface IMachineRunTarget {
	readonly machineId?: string;
	readonly instanceType?: string;
}

export function machineRunStorageKey(projectId: string | undefined): string {
	return `volt.agent.machineTarget.${projectId || 'default'}`;
}

export function parseMachineRunTarget(raw: string | undefined): IMachineRunTarget | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== 'object') {
			return undefined;
		}
		const record = value as Record<string, unknown>;
		const machineId = typeof record.machineId === 'string' && /^w[0-9a-f]{6}$/.test(record.machineId) ? record.machineId : undefined;
		const instanceType = typeof record.instanceType === 'string' && /^[a-z0-9]+\.[a-z0-9]+$/.test(record.instanceType) ? record.instanceType : undefined;
		return machineId || instanceType ? { machineId, instanceType } : undefined;
	} catch {
		return undefined;
	}
}

/** Commands the agent window and the resolver extension use; the desktop registers them. */
export const VOLT_CLOUD_RUN_PROMPT_COMMAND_ID = 'volt.cloud.runPrompt';
export const VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID = 'volt.cloud.openMachine';
export const VOLT_CLOUD_SETUP_COMMAND_ID = 'volt.cloud.setup';
/** The New AWS Machine popover: what is left to set up, then size, region and lifetime, then the launch. */
export const VOLT_CLOUD_NEW_MACHINE_COMMAND_ID = 'volt.cloud.newMachine';
export const VOLT_CLOUD_CONNECT_COMPUTER_COMMAND_ID = 'volt.cloud.connectComputer';
export const VOLT_CLOUD_RESOLVE_COMMAND_ID = 'volt.cloud.resolveMachine';
export const VOLT_CLOUD_TICKET_COMMAND_ID = 'volt.cloud.tunnelTicket';
export const VOLT_CLOUD_TERMINATE_COMMAND_ID = 'volt.cloud.terminateMachine';
/** Connect to Volt Relay… (registered in voltAgent/browser/automations/automationHooks.ts). */
export const VOLT_RELAY_CONNECT_COMMAND = 'voltRelay.connect';

/** States in which a machine still costs money or still answers. */
export function isLiveMachine(state: CloudMachineState): boolean {
	return state !== 'terminated' && state !== 'failed';
}

export function isMachineStarting(state: CloudMachineState): boolean {
	return state === 'requested' || state === 'provisioning' || state === 'booting' || state === 'joining' || state === 'installing' || state === 'resuming';
}

export function isMachineUsable(state: CloudMachineState): boolean {
	return state === 'ready' || state === 'busy' || state === 'idle';
}

/** "$0.034/h"; prices under a cent per hour keep three decimals. */
export function formatHourly(price: number | undefined): string | undefined {
	if (price === undefined || !Number.isFinite(price)) {
		return undefined;
	}
	return `$${price < 0.1 ? price.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : price.toFixed(2)}/h`;
}

/** "2 vCPU · 4 GiB · $0.0336/h" */
export function describeInstanceType(type: ICloudInstanceType): string {
	const memory = type.memoryGiB >= 1 ? `${Number.isInteger(type.memoryGiB) ? type.memoryGiB : type.memoryGiB.toFixed(1)} GiB` : `${Math.round(type.memoryGiB * 1024)} MiB`;
	return [`${type.vcpus} vCPU`, memory, type.gpu, formatHourly(type.pricePerHour)].filter(Boolean).join(' · ');
}

const CATEGORY_LABELS: Record<CloudInstanceCategory, string> = {
	burstable: 'Burstable',
	general: 'General purpose',
	compute: 'Compute optimized',
	memory: 'Memory optimized',
	storage: 'Storage optimized',
	gpu: 'GPU',
};

export function categoryLabel(category: CloudInstanceCategory): string {
	return CATEGORY_LABELS[category];
}

/** The types by category, in the order the picker lists them, each list cheapest first. */
export function groupInstanceTypes(types: readonly ICloudInstanceType[]): readonly { readonly category: CloudInstanceCategory; readonly types: readonly ICloudInstanceType[] }[] {
	const order: CloudInstanceCategory[] = ['burstable', 'general', 'compute', 'memory', 'storage', 'gpu'];
	return order
		.map(category => ({
			category,
			types: types.filter(type => type.category === category).slice().sort((a, b) => (a.pricePerHour ?? Infinity) - (b.pricePerHour ?? Infinity) || a.vcpus - b.vcpus || a.memoryGiB - b.memoryGiB),
		}))
		.filter(group => group.types.length > 0);
}

/** "AWS · t4g.medium" */
export function machineLabel(machine: Pick<ICloudMachine, 'provider' | 'instanceType' | 'name'>): string {
	return machine.provider === 'aws' && machine.instanceType ? `AWS · ${machine.instanceType}` : machine.name;
}

const STATE_LABELS: Record<CloudMachineState, string> = {
	requested: 'Starting',
	provisioning: 'Launching',
	booting: 'Booting',
	joining: 'Joining your tailnet',
	installing: 'Installing Volt',
	ready: 'Ready',
	busy: 'Working',
	idle: 'Idle',
	stopping: 'Stopping',
	stopped: 'Stopped',
	resuming: 'Resuming',
	terminating: 'Terminating',
	terminated: 'Terminated',
	failed: 'Failed',
};

/** `via`: how the machine connects, so "joining" names the relay instead of the tailnet. */
export function machineStateLabel(state: CloudMachineState, via?: CloudConnectVia): string {
	return state === 'joining' && via === 'relay' ? 'Connecting to Volt Relay' : state === 'joining' && via === 'link' ? 'Connecting over Volt Link' : STATE_LABELS[state];
}

/** "Volt Link" / "Volt Relay" / "Tailscale" */
export function connectViaLabel(via: CloudConnectVia): string {
	return via === 'link' ? 'Volt Link' : via === 'relay' ? 'Volt Relay' : 'Tailscale';
}

/** One line under each choice of how machines connect. */
export function connectViaDescription(via: CloudConnectVia): string {
	return via === 'link'
		? 'No Tailscale, no account. This Mac and the machine connect directly, end-to-end encrypted. Opens as its own window, with terminal and ports.'
		: via === 'relay'
			? 'No Tailscale. The machine connects out to your relay over TLS and takes work from Run on.'
			: 'The machine joins your tailnet. Opens as its own window, with terminal and ports.';
}

/** "Volt Link: direct, 23 ms", for a Volt Link machine that is connected; undefined otherwise. */
export function describeMachineLink(machine: Pick<ICloudMachine, 'via' | 'link'>): string | undefined {
	const link = machine.via === 'link' ? machine.link : undefined;
	if (!link?.path) {
		return undefined;
	}
	return `Volt Link: ${link.path}${typeof link.rttMs === 'number' ? `, ${Math.round(link.rttMs)} ms` : ''}`;
}

/**
 * Whether a machine opens as its own window. A Volt Relay machine does not: nothing can connect in
 * to it, so it only takes work through the relay (Run on).
 */
export function machineHasWindow(machine: Pick<ICloudMachine, 'via'>): boolean {
	return machine.via !== 'relay';
}

/**
 * Why a launch could not get its relay pairing code, in the user's terms. An older relay only lets
 * its admin token make codes.
 */
export function relayPairingError(error: string): string {
	return /admin token only/i.test(error)
		? 'Your relay is too old to add machines from Volt. Update it, then launch again.'
		: `The relay did not give a pairing code for the new machine: ${error}`;
}

/**
 * Why a new chat cannot be sent to the Run on machine yet, for the Send button's tooltip. Undefined
 * when it can: the machine answers, or the target is a size to launch (sending launches it).
 */
export function machineSendBlock(target: IMachineRunTarget | undefined, machine: Pick<ICloudMachine, 'provider' | 'instanceType' | 'name' | 'state'> | undefined): string | undefined {
	if (!target?.machineId || !machine || isMachineUsable(machine.state)) {
		return undefined;
	}
	const label = machineLabel(machine);
	const state = machineStateLabel(machine.state);
	return isMachineStarting(machine.state)
		? `Waiting for ${label} to start (${state})`
		: `${label} is ${state}. Pick another machine in Run on`;
}

/** "Ready · $0.0336/h · 3h 12m left" */
export function describeMachine(machine: ICloudMachine, now: number): string {
	const left = machine.expiresAt && isLiveMachine(machine.state) ? formatRemaining(machine.expiresAt - now) : undefined;
	return [machineStateLabel(machine.state, machine.via), formatHourly(machine.pricePerHour), left ? `${left} left` : undefined].filter(Boolean).join(' · ');
}

export function formatRemaining(ms: number): string {
	if (ms <= 0) {
		return '0m';
	}
	const minutes = Math.round(ms / 60_000);
	const hours = Math.floor(minutes / 60);
	return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** The progress tool's arguments for a machine's launch steps, so the side toolbar shows them. */
export function launchProgress(machine: ICloudMachine): { title: string; steps: string[]; current: number; note?: string; done?: boolean } {
	const steps = machine.steps.map(step => step.label);
	const active = machine.steps.findIndex(step => step.state === 'active' || step.state === 'failed');
	const doneCount = machine.steps.filter(step => step.state === 'done' || step.state === 'skipped').length;
	const failed = machine.steps.find(step => step.state === 'failed');
	const activeStep = active >= 0 ? machine.steps[active] : undefined;
	return {
		title: machineLabel(machine),
		steps,
		current: active >= 0 ? active + 1 : Math.min(steps.length, doneCount + 1),
		note: failed ? (machine.error ?? failed.note ?? 'Failed') : activeStep?.note,
		done: doneCount === steps.length && steps.length > 0,
	};
}

/**
 * IStorageService, application scope: the hours a new machine lives (one of
 * VOLT_CLOUD_LIFETIME_HOURS; Never when unset). Settings > Cloud Machines writes it; a launch
 * without `hours` should read it.
 */
export const VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY = 'volt.cloud.defaultHours';

/** 0 is Never: the machine has no lifetime and runs until it is stopped or terminated. */
export const VOLT_CLOUD_LIFETIME_NEVER = 0;
export const VOLT_CLOUD_LIFETIME_HOURS: readonly number[] = [VOLT_CLOUD_LIFETIME_NEVER, 1, 2, 4, 8, 12, 24];
export const VOLT_CLOUD_DEFAULT_LIFETIME_HOURS = VOLT_CLOUD_LIFETIME_NEVER;

/** The stored default lifetime as one of the offered values; Never for anything else. */
export function normalizeLifetimeHours(stored: number | undefined): number {
	return stored !== undefined && VOLT_CLOUD_LIFETIME_HOURS.includes(stored) ? stored : VOLT_CLOUD_DEFAULT_LIFETIME_HOURS;
}


/** A machine that no longer runs: its record stays as history. */
export function isEndedMachine(state: CloudMachineState): boolean {
	return state === 'terminated' || state === 'stopped' || state === 'failed';
}

/** When billing started: the first launch step, else when the record was made. */
export function machineRunStart(machine: Pick<ICloudMachine, 'createdAt' | 'steps'>): number {
	let start: number | undefined;
	for (const step of machine.steps) {
		if (step.startedAt !== undefined && (start === undefined || step.startedAt < start)) {
			start = step.startedAt;
		}
	}
	return start ?? machine.createdAt;
}

/** When billing ended: the last update of an ended machine, else `now`. */
export function machineRunEnd(machine: Pick<ICloudMachine, 'state' | 'updatedAt'>, now: number): number {
	return isEndedMachine(machine.state) ? machine.updatedAt : now;
}

export interface IMachineRunCost {
	readonly hours: number;
	/** Hours times the hourly price; undefined when the price is not known. */
	readonly usd: number | undefined;
}

/**
 * What one run of a machine cost, estimated from its record: its hours times its hourly price.
 * `since` counts only the part of the run after that time (e.g. the 1st of the month).
 */
export function machineRunCost(machine: Pick<ICloudMachine, 'state' | 'createdAt' | 'updatedAt' | 'pricePerHour' | 'steps'>, now: number, since?: number): IMachineRunCost {
	const start = Math.max(machineRunStart(machine), since ?? -Infinity);
	const hours = Math.max(0, machineRunEnd(machine, now) - start) / 3_600_000;
	const price = machine.pricePerHour;
	return { hours, usd: price !== undefined && Number.isFinite(price) ? hours * price : undefined };
}

export interface IMachineTotals {
	/** Machines that run now. */
	readonly running: number;
	readonly usd: number;
	readonly hours: number;
	/** Spent since `monthStart`. */
	readonly monthUsd: number;
	readonly count: number;
	/** Runs with no known price: they are in the hours, not in the money. */
	readonly unpriced: number;
}

export function machineTotals(machines: readonly ICloudMachine[], now: number, monthStart: number): IMachineTotals {
	let running = 0, usd = 0, hours = 0, monthUsd = 0, unpriced = 0;
	for (const machine of machines) {
		const cost = machineRunCost(machine, now);
		hours += cost.hours;
		usd += cost.usd ?? 0;
		monthUsd += machineRunCost(machine, now, monthStart).usd ?? 0;
		if (cost.usd === undefined) {
			unpriced++;
		}
		if (!isEndedMachine(machine.state)) {
			running++;
		}
	}
	return { running, usd, hours, monthUsd, count: machines.length, unpriced };
}

/** "$0.04"; "<$0.01" for less than half a cent; "$0.00" for nothing. */
export function formatUsd(usd: number): string {
	if (!Number.isFinite(usd) || usd <= 0) {
		return '$0.00';
	}
	return usd < 0.005 ? '<$0.01' : `$${usd.toFixed(2)}`;
}

/** "1h 02m", "12m", "<1m". */
export function formatRunDuration(ms: number): string {
	const minutes = Math.floor(Math.max(0, ms) / 60_000);
	if (minutes < 1) {
		return '<1m';
	}
	const hours = Math.floor(minutes / 60);
	return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
}

/** "1.5" hours; whole numbers past 100. */
export function formatHours(hours: number): string {
	return hours >= 100 ? String(Math.round(hours)) : hours.toFixed(1);
}
