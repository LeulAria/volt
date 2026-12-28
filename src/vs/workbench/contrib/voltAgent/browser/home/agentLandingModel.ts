/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';

export interface ILandingProject {
	readonly uri: URI;
	readonly name: string;
	readonly current: boolean;
	readonly workspace: boolean;
}

export function landingWorkspaceName(options: {
	readonly folderName?: string;
	readonly workspaceLabel?: string;
	readonly multiRoot?: boolean;
}): string {
	if (options.multiRoot) {
		return options.workspaceLabel?.trim() || options.folderName?.trim() || '';
	}
	return options.folderName?.trim() || options.workspaceLabel?.trim() || '';
}

export function buildLandingProjectList(current: ILandingProject | undefined, recents: readonly ILandingProject[]): ILandingProject[] {
	const seen = new Set<string>();
	const out: ILandingProject[] = [];
	const push = (item: ILandingProject) => {
		const key = item.uri.toString();
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		out.push(item);
	};
	if (current) {
		push(current);
	}
	for (const recent of recents) {
		push(recent);
	}
	return out;
}

/** The name a Volt cloud machine's runner takes on the relay starts with this ("volt-w3f9a1c"). */
const CLOUD_RUNNER_PREFIX = 'volt-w';

interface ICloudRunnerMachine {
	readonly id: string;
	readonly state: string;
	readonly instanceType?: string;
	readonly tailnetHost?: string;
}

export function isCloudRunnerName(name: string): boolean {
	return name.startsWith(CLOUD_RUNNER_PREFIX);
}

/** The Volt cloud machine a relay runner belongs to: the runner takes the machine's host name. */
export function cloudMachineOfRunner<T extends ICloudRunnerMachine>(name: string, machines: readonly T[]): T | undefined {
	return machines.find(machine => machine.tailnetHost === name) ?? machines.find(machine => `volt-${machine.id}` === name);
}

/** "AWS · t4g.medium" for a cloud machine's runner (its name when the size is not known); undefined for any other runner. */
export function cloudRunnerLabel(name: string, machines: readonly ICloudRunnerMachine[]): string | undefined {
	const machine = cloudMachineOfRunner(name, machines);
	return machine || isCloudRunnerName(name) ? `AWS · ${machine?.instanceType ?? name}` : undefined;
}

/**
 * A runner left behind by a cloud machine that is gone: offline, and its machine ended or has no
 * record anymore. An offline runner of any other computer stays listed: it may come back.
 */
export function isEndedCloudRunner(runner: { readonly name: string; readonly online: boolean }, machines: readonly ICloudRunnerMachine[]): boolean {
	if (runner.online) {
		return false;
	}
	const machine = cloudMachineOfRunner(runner.name, machines);
	return machine ? machine.state === 'terminated' || machine.state === 'failed' : isCloudRunnerName(runner.name);
}
