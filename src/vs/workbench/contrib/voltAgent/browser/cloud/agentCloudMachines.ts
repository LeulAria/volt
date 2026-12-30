/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import type { ICloudInstanceType, ICloudMachine, ICloudRecommendation, ICloudSetupStatus } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { machineHasWindow, categoryLabel, describeInstanceType, describeMachine, groupInstanceTypes, isLiveMachine, isMachineStarting, machineLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { IVoltMenuItem, IVoltMenuSection } from '../ui/menu/voltMenu.js';
import { createAwsIcon } from './cloudIcons.js';

export const IAgentCloudMachinesService = createDecorator<IAgentCloudMachinesService>('agentCloudMachinesService');

/**
 * Cloud machines as the agent window sees them. The desktop implements it over the main process's
 * cloud service; the browser workbench has none (`available` false) and shows nothing.
 */
export interface IAgentCloudMachinesService {
	readonly _serviceBrand: undefined;
	readonly available: boolean;
	/** The machines or the setup changed. */
	readonly onDidChange: Event<void>;
	/** This window is a machine window (connected to that machine, like a VS Code remote window). */
	readonly windowMachineId: string | undefined;
	/** Last known machines, newest first; `refresh` asks again. */
	machines(): readonly ICloudMachine[];
	machine(id: string): ICloudMachine | undefined;
	refresh(): Promise<void>;
	setup(refresh?: boolean): Promise<ICloudSetupStatus | undefined>;
	instanceTypes(): Promise<readonly ICloudInstanceType[]>;
	recommend(prompt: string): Promise<ICloudRecommendation | undefined>;
	/** Launches one; its steps show in the chat's side toolbar while it starts. */
	launch(instanceType: string, chatId: string | undefined, options?: { readonly region?: string; readonly hours?: number }): Promise<ICloudMachine | undefined>;
	/**
	 * The New AWS Machine popover: what is left to set up (fixed in the popover), then the size, the
	 * region and the lifetime, then the launch. Resolves the machine it launched, if any. `prompt`
	 * lists the size that fits it first; `showSetup` opens on the setup list even when it all passes.
	 */
	newMachine(options?: { readonly chatId?: string; readonly prompt?: string; readonly showSetup?: boolean }): Promise<ICloudMachine | undefined>;
	/** The Connect a Computer popover: the command the other computer runs. */
	connectComputer(): Promise<void>;
	/** Shows a starting machine's steps in a chat's side toolbar (e.g. the chat that waits for it). */
	followIn(machineId: string, chatId: string): void;
	/** Opens a window connected to the machine; `prompt` is sent as its first chat's first turn. */
	openMachine(id: string, options?: { readonly prompt?: string }): Promise<void>;
	/**
	 * Opens the machine's desktop (TailRemote's page on the tailnet) in the in-app browser. Machines
	 * launched with a desktop view only; this computer must be on the same tailnet.
	 */
	openDesktop(id: string): Promise<void>;
	terminate(id: string): Promise<void>;
	/**
	 * Removes a machine the careful way: names the chats that ran on it and any work not pushed, offers
	 * to bring its code and its chats to this Mac first, then terminates it. `fromChat`: asked because
	 * that chat was settled or archived (the cancel button then reads Keep Machine). Resolves whether
	 * the machine was removed.
	 */
	remove(id: string, options?: { readonly fromChat?: string }): Promise<boolean>;
	/** {@link remove} for every machine still running or stopped, with one dialog. */
	removeAll(): Promise<void>;
	/** The live machine a chat runs on: this window's machine, or the machine the chat launched. */
	machineOfChat(chatId: string): ICloudMachine | undefined;
	/** Opens one of a machine's chats: here when it was brought home, else in a window on the machine. */
	openMachineChat(machineId: string, chatId: string): Promise<void>;
	/** Settings > Cloud Machines. */
	openSetup(): Promise<void>;
}

class NullAgentCloudMachines implements IAgentCloudMachinesService {
	declare readonly _serviceBrand: undefined;
	readonly available = false;
	readonly onDidChange = Event.None;
	readonly windowMachineId = undefined;
	machines(): readonly ICloudMachine[] { return []; }
	machine(): ICloudMachine | undefined { return undefined; }
	async refresh(): Promise<void> { }
	async setup(): Promise<ICloudSetupStatus | undefined> { return undefined; }
	async instanceTypes(): Promise<readonly ICloudInstanceType[]> { return []; }
	async recommend(): Promise<ICloudRecommendation | undefined> { return undefined; }
	async launch(): Promise<ICloudMachine | undefined> { return undefined; }
	async newMachine(): Promise<ICloudMachine | undefined> { return undefined; }
	async connectComputer(): Promise<void> { }
	followIn(): void { }
	async openMachine(): Promise<void> { }
	async openDesktop(): Promise<void> { }
	async terminate(): Promise<void> { }
	async remove(): Promise<boolean> { return false; }
	async removeAll(): Promise<void> { }
	machineOfChat(): ICloudMachine | undefined { return undefined; }
	async openMachineChat(): Promise<void> { }
	async openSetup(): Promise<void> { }
}

// The desktop's electron-browser contribution registers the real one after this, so it wins.
registerSingleton(IAgentCloudMachinesService, NullAgentCloudMachines, InstantiationType.Delayed);

/** What a Cloud machines item in Run on picks. */
export type MachinePick =
	| { readonly kind: 'machine'; readonly machineId: string }
	| { readonly kind: 'launch'; readonly instanceType: string }
	| { readonly kind: 'open'; readonly machineId: string }
	/** The New AWS Machine popover (setup first, when AWS is not ready). */
	| { readonly kind: 'new' }
	| { readonly kind: 'connect' };

/**
 * The Run on menu's Cloud machines section: the machines Volt launched (pick one to run new chats
 * there), New AWS machine (a flyout of sizes, the one that fits the prompt first), and Connect a
 * computer for the user's own devices.
 */
export function machinesMenuSection<T>(
	service: IAgentCloudMachinesService,
	o: {
		readonly selectedMachineId: string | undefined;
		readonly draftPrompt: () => string;
		readonly wrap: (pick: MachinePick) => T;
		readonly now: number;
	},
): IVoltMenuSection<T> {
	// A Volt Relay machine takes work as a runner: it is listed with the relay's machines, not here.
	const live = service.machines().filter(machine => isLiveMachine(machine.state) && machineHasWindow(machine));
	const items: IVoltMenuItem<T>[] = live.map(machine => ({
		id: `machine:${machine.id}`,
		label: machineLabel(machine),
		icon: () => createAwsIcon(14),
		busy: isMachineStarting(machine.state),
		detail: describeMachine(machine, o.now),
		checked: o.selectedMachineId === machine.id,
		keywords: `${machine.id} ${machine.region ?? ''}`,
		action: { icon: Codicon.linkExternal, tooltip: localize('voltCloud.openWindow', "Open a window on this machine"), data: o.wrap({ kind: 'open', machineId: machine.id }) },
		data: o.wrap({ kind: 'machine', machineId: machine.id }),
	}));
	items.push({
		id: 'machine:new',
		label: localize('voltCloud.newAws', "New AWS Machine"),
		icon: () => createAwsIcon(14),
		submenu: {
			width: 340,
			maxListHeight: 420,
			search: { placeholder: localize('voltCloud.searchSizes', "Search sizes (t4g.large, 8 GiB, gpu…)") },
			sections: async () => instanceSections(service, o.draftPrompt(), o.wrap),
			emptyMessage: localize('voltCloud.noSizes', "No sizes. Check your AWS setup."),
		},
		data: o.wrap({ kind: 'new' }),
	});
	items.push({
		id: 'machine:connect',
		label: localize('voltCloud.connectComputer', "Connect a Computer…"),
		icon: Codicon.vm,
		trailingIcon: Codicon.arrowRight,
		trailingOnHover: true,
		data: o.wrap({ kind: 'connect' }),
	});
	return { id: 'machines', title: localize('voltCloud.sectionTitle', "Cloud Machines"), items };
}

/** The sizes a new AWS machine can be, grouped, the one that fits `prompt` first; one row that opens the setup popover when AWS is not ready. */
export async function instanceSections<T>(service: IAgentCloudMachinesService, prompt: string, wrap: (pick: MachinePick) => T): Promise<readonly IVoltMenuSection<T>[]> {
	const setup = await service.setup().catch(() => undefined);
	if (setup && !setup.ready) {
		const missing = setup.checks.filter(check => !check.ok && !check.optional).length;
		return [{
			id: 'setup',
			items: [{
				id: 'setup',
				label: localize('voltCloud.setUp', "Set Up AWS Machines…"),
				subtitle: missing === 1
					? localize('voltCloud.setUpOne', "1 step left, then pick a size")
					: localize('voltCloud.setUpMany', "{0} steps left, then pick a size", missing),
				icon: Codicon.settingsGear,
				trailingIcon: Codicon.arrowRight,
				data: wrap({ kind: 'new' }),
			}],
		}];
	}
	const [types, recommendation] = await Promise.all([
		service.instanceTypes(),
		prompt.trim() ? service.recommend(prompt).catch(() => undefined) : Promise.resolve(undefined),
	]);
	const item = (type: ICloudInstanceType, extra: Partial<IVoltMenuItem<T>> = {}): IVoltMenuItem<T> => ({
		id: `type:${type.type}${extra.badge ? ':rec' : ''}`,
		label: type.type,
		detail: describeInstanceType(type),
		keywords: `${type.category} ${type.arch} ${type.vcpus}vcpu ${type.memoryGiB}gib ${type.gpu ?? ''}`,
		data: wrap({ kind: 'launch', instanceType: type.type }),
		...extra,
	});
	const sections: IVoltMenuSection<T>[] = [];
	const recommended = recommendation ? types.find(type => type.type === recommendation.type) : undefined;
	if (recommended && recommendation) {
		sections.push({
			id: 'recommended',
			title: localize('voltCloud.recommended', "Recommended for this prompt"),
			items: [item(recommended, { badge: localize('voltCloud.agentPick', "Agent pick"), subtitle: recommendation.reason })],
		});
	}
	for (const group of groupInstanceTypes(types)) {
		sections.push({ id: group.category, title: categoryLabel(group.category), items: group.types.map(type => item(type)) });
	}
	return sections;
}
