/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A cloud machine's life as a state machine, and the steps the launch shows. Pure.

import type { CloudConnectVia, CloudMachineState, ICloudLaunchStep, ICloudMachine } from './voltCloud.js';

const ALL_STATES: readonly CloudMachineState[] = [
	'requested', 'provisioning', 'booting', 'joining', 'installing',
	'ready', 'busy', 'idle',
	'stopping', 'stopped', 'resuming',
	'terminating', 'terminated', 'failed',
];

/** The moves that are part of the normal life; `terminating` and `failed` are added below. */
const FORWARD: { readonly [state in CloudMachineState]: readonly CloudMachineState[] } = {
	requested: ['provisioning'],
	provisioning: ['booting'],
	booting: ['joining'],
	joining: ['installing'],
	installing: ['ready'],
	ready: ['busy', 'idle', 'stopping'],
	busy: ['ready', 'idle', 'stopping'],
	idle: ['ready', 'busy', 'stopping'],
	stopping: ['stopped'],
	stopped: ['resuming'],
	resuming: ['ready'],
	terminating: ['terminated'],
	terminated: [],
	failed: ['terminating'],
};

/** Nothing follows it: the machine and everything made for it are gone. */
export function isTerminalState(state: CloudMachineState): boolean {
	return state === 'terminated';
}

/** Still being launched: the launch steps are what there is to show. */
export function isLaunchingState(state: CloudMachineState): boolean {
	return state === 'requested' || state === 'provisioning' || state === 'booting' || state === 'joining' || state === 'installing';
}

/** A Volt server answers on it. */
export function isUsableState(state: CloudMachineState): boolean {
	return state === 'ready' || state === 'busy' || state === 'idle';
}

export function allowedTransitions(from: CloudMachineState): readonly CloudMachineState[] {
	if (isTerminalState(from)) {
		return [];
	}
	const next = new Set<CloudMachineState>(FORWARD[from]);
	// Any machine that still exists can be terminated, and anything can go wrong.
	if (from !== 'terminating') {
		next.add('terminating');
	}
	if (from !== 'failed') {
		next.add('failed');
	}
	return ALL_STATES.filter(state => next.has(state));
}

export function canTransition(from: CloudMachineState, to: CloudMachineState): boolean {
	return allowedTransitions(from).includes(to);
}

/** Everything of a machine but its identity and state, which only a transition changes. */
export type CloudMachinePatch = Partial<Omit<ICloudMachine, 'id' | 'state' | 'createdAt' | 'updatedAt'>>;

/**
 * The machine in its next state. Throws on a move the life does not have (`stopped` → `ready`,
 * anything after `terminated`). Leaving `failed` clears the error unless the patch sets one.
 */
export function transition(machine: ICloudMachine, next: CloudMachineState, patch: CloudMachinePatch = {}, now: number = Date.now()): ICloudMachine {
	if (!canTransition(machine.state, next)) {
		throw new Error(`Cloud machine ${machine.id} cannot go from ${machine.state} to ${next}.`);
	}
	const { error, ...rest } = machine;
	const keepError = next === 'failed' || next === 'terminating' || next === 'terminated' ? error : undefined;
	return {
		...rest,
		...(keepError !== undefined ? { error: keepError } : {}),
		...patch,
		state: next,
		updatedAt: now,
	};
}

// --- launch steps

export const enum CloudLaunchStepId {
	Launch = 'launch',
	Boot = 'boot',
	Join = 'join',
	Install = 'install',
	Server = 'server',
	Ready = 'ready',
}

const LAUNCH_STEPS: readonly { readonly id: CloudLaunchStepId; readonly label: string }[] = [
	{ id: CloudLaunchStepId.Launch, label: 'Launch instance' },
	{ id: CloudLaunchStepId.Boot, label: 'Boot' },
	{ id: CloudLaunchStepId.Join, label: 'Join your tailnet' },
	{ id: CloudLaunchStepId.Install, label: 'Install Volt' },
	{ id: CloudLaunchStepId.Server, label: 'Start Volt server' },
	{ id: CloudLaunchStepId.Ready, label: 'Ready' },
];

/** With Volt Relay the same steps happen, under the names of what the machine does instead. */
const RELAY_STEP_LABELS: Partial<Record<string, string>> = {
	[CloudLaunchStepId.Join]: 'Connect to Volt Relay',
	[CloudLaunchStepId.Server]: 'Start relay runner',
};

/** With Volt Link the machine joins no tailnet: this computer connects to it over the link. */
const LINK_STEP_LABELS: Partial<Record<string, string>> = {
	[CloudLaunchStepId.Join]: 'Connect over Volt Link',
};

export function newLaunchSteps(via?: CloudConnectVia): ICloudLaunchStep[] {
	const labels = via === 'relay' ? RELAY_STEP_LABELS : via === 'link' ? LINK_STEP_LABELS : undefined;
	return LAUNCH_STEPS.map(step => ({ id: step.id, label: labels?.[step.id] ?? step.label, state: 'pending' }));
}

function setStep(steps: readonly ICloudLaunchStep[], id: string, change: (step: ICloudLaunchStep) => ICloudLaunchStep): ICloudLaunchStep[] {
	if (!steps.some(step => step.id === id)) {
		throw new Error(`Unknown launch step "${id}".`);
	}
	return steps.map(step => step.id === id ? change(step) : step);
}

function withNote(step: ICloudLaunchStep, note: string | undefined): ICloudLaunchStep {
	if (note === undefined) {
		return step;
	}
	const { note: _old, ...rest } = step;
	return note ? { ...rest, note } : rest;
}

/** Starts a step (its start time is kept when it is already running). */
export function stepActive(steps: readonly ICloudLaunchStep[], id: string, note?: string, now: number = Date.now()): ICloudLaunchStep[] {
	return setStep(steps, id, step => withNote({ ...step, state: 'active', startedAt: step.state === 'active' && step.startedAt !== undefined ? step.startedAt : now }, note));
}

/** Only the note of a step: what it is doing right now. */
export function stepNote(steps: readonly ICloudLaunchStep[], id: string, note: string): ICloudLaunchStep[] {
	return setStep(steps, id, step => withNote(step, note));
}

export function stepDone(steps: readonly ICloudLaunchStep[], id: string, note?: string, now: number = Date.now()): ICloudLaunchStep[] {
	return setStep(steps, id, step => withNote({ ...step, state: 'done', startedAt: step.startedAt ?? now, endedAt: now }, note));
}

export function stepFailed(steps: readonly ICloudLaunchStep[], id: string, note?: string, now: number = Date.now()): ICloudLaunchStep[] {
	return setStep(steps, id, step => withNote({ ...step, state: 'failed', startedAt: step.startedAt ?? now, endedAt: now }, note));
}

export function stepSkipped(steps: readonly ICloudLaunchStep[], id: string, note?: string, now: number = Date.now()): ICloudLaunchStep[] {
	return setStep(steps, id, step => withNote({ ...step, state: 'skipped', endedAt: now }, note));
}

/** Fails the step that is running (or the first one not started), for a launch that went wrong. */
export function failCurrentStep(steps: readonly ICloudLaunchStep[], note?: string, now: number = Date.now()): ICloudLaunchStep[] {
	const current = steps.find(step => step.state === 'active') ?? steps.find(step => step.state === 'pending');
	return current ? stepFailed(steps, current.id, note, now) : [...steps];
}

/** The step a launch is on, for a one-line status. */
export function currentStep(steps: readonly ICloudLaunchStep[]): ICloudLaunchStep | undefined {
	return steps.find(step => step.state === 'active') ?? steps.find(step => step.state === 'failed');
}
