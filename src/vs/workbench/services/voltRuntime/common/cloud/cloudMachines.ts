/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CloudInstanceCategory, CloudMachineState, ICloudInstanceType, ICloudMachine } from '../../../../../platform/voltCloud/common/voltCloud.js';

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
export const VOLT_CLOUD_RESOLVE_COMMAND_ID = 'volt.cloud.resolveMachine';
export const VOLT_CLOUD_TICKET_COMMAND_ID = 'volt.cloud.tunnelTicket';
export const VOLT_CLOUD_TERMINATE_COMMAND_ID = 'volt.cloud.terminateMachine';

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

export function machineStateLabel(state: CloudMachineState): string {
	return STATE_LABELS[state];
}

/** "Ready · $0.0336/h · 3h 12m left" */
export function describeMachine(machine: ICloudMachine, now: number): string {
	const left = machine.expiresAt && isLiveMachine(machine.state) ? formatRemaining(machine.expiresAt - now) : undefined;
	return [machineStateLabel(machine.state), formatHourly(machine.pricePerHour), left ? `${left} left` : undefined].filter(Boolean).join(' · ');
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
 * IStorageService, application scope: the hours a new machine lives (1 to 12; 4 when unset).
 * Settings > Cloud Machines writes it; a launch without `hours` should read it.
 */
export const VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY = 'volt.cloud.defaultHours';
