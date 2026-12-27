/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ICloudInstanceType, ICloudMachine, ICloudRecommendation, ICloudSetupStatus, IVoltCloudService, machineAuthority, machineIdOfAuthority } from '../../../../platform/voltCloud/common/voltCloud.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IMachineRunTarget, isMachineStarting, isMachineUsable, launchProgress, machineLabel, VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID, VOLT_CLOUD_RESOLVE_COMMAND_ID, VOLT_CLOUD_RUN_PROMPT_COMMAND_ID, VOLT_CLOUD_SETUP_COMMAND_ID, VOLT_CLOUD_TERMINATE_COMMAND_ID, VOLT_CLOUD_TICKET_COMMAND_ID } from '../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../services/voltRuntime/common/runtime.js';
import { IAgentCloudMachinesService } from '../browser/cloud/agentCloudMachines.js';
import { AgentEditor } from '../browser/editor/agentEditor.js';
import { IAgentProgressService } from '../browser/jobs/agentProgress.js';

/** A prompt waiting for a machine window to open: that window sends it as its first chat's first turn. */
function pendingPromptKey(machineId: string): string {
	return `volt.cloud.pendingPrompt.${machineId}`;
}

const INSTANCE_TYPES_TTL_MS = 10 * 60_000;
const DEFAULT_WORKSPACE = '/home/volt/work';

/**
 * The agent window's view of the main process's cloud machines: launches with their steps in the
 * chat's side toolbar, and machine windows (VS Code remote windows on `volt-machine+<id>`).
 */
class DesktopAgentCloudMachines extends Disposable implements IAgentCloudMachinesService {

	declare readonly _serviceBrand: undefined;
	readonly available = true;
	readonly windowMachineId: string | undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly byId = new Map<string, ICloudMachine>();
	/** Chats whose side toolbar shows a machine's launch. */
	private readonly followers = new Map<string, Set<string>>();
	private types: { readonly at: number; readonly value: Promise<readonly ICloudInstanceType[]> } | undefined;

	constructor(
		@IVoltCloudService private readonly cloud: IVoltCloudService,
		@IAgentProgressService private readonly progress: IAgentProgressService,
		@IHostService private readonly hostService: IHostService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.windowMachineId = machineIdOfAuthority(environmentService.remoteAuthority);
		this._register(cloud.onDidChangeMachine(machine => this.upsert(machine)));
		this._register(cloud.onDidChangeSetup(() => this._onDidChange.fire()));
		void this.refresh();
	}

	machines(): readonly ICloudMachine[] {
		return [...this.byId.values()].sort((a, b) => b.createdAt - a.createdAt);
	}

	machine(id: string): ICloudMachine | undefined {
		return this.byId.get(id);
	}

	async refresh(): Promise<void> {
		try {
			const machines = await this.cloud.listMachines();
			this.byId.clear();
			for (const machine of machines) {
				this.byId.set(machine.id, machine);
			}
			this._onDidChange.fire();
		} catch (err) {
			this.logService.warn('[volt cloud] could not list machines', err);
		}
	}

	setup(refresh?: boolean): Promise<ICloudSetupStatus | undefined> {
		return this.cloud.getSetup(refresh);
	}

	instanceTypes(): Promise<readonly ICloudInstanceType[]> {
		if (!this.types || Date.now() - this.types.at > INSTANCE_TYPES_TTL_MS) {
			const value = this.cloud.listInstanceTypes();
			value.catch(() => this.types = undefined);
			this.types = { at: Date.now(), value };
		}
		return this.types.value;
	}

	recommend(prompt: string): Promise<ICloudRecommendation | undefined> {
		return this.cloud.recommend(prompt);
	}

	async launch(instanceType: string, chatId: string | undefined): Promise<ICloudMachine | undefined> {
		const machine = await this.cloud.launch({ instanceType, chatId, idempotencyToken: generateUuid() });
		if (chatId) {
			this.followIn(machine.id, chatId);
		}
		this.upsert(machine);
		return machine;
	}

	followIn(machineId: string, chatId: string): void {
		let chats = this.followers.get(machineId);
		if (!chats) {
			chats = new Set();
			this.followers.set(machineId, chats);
		}
		chats.add(chatId);
		const machine = this.byId.get(machineId);
		if (machine) {
			this.showProgress(machine, chatId);
		}
	}

	async openMachine(id: string, options?: { readonly prompt?: string }): Promise<void> {
		const machine = this.byId.get(id) ?? (await this.cloud.listMachines()).find(candidate => candidate.id === id);
		if (!machine || !isMachineUsable(machine.state)) {
			throw new Error(localize('voltCloud.notReady', "{0} is not ready yet.", machine ? machineLabel(machine) : id));
		}
		if (options?.prompt) {
			this.storageService.store(pendingPromptKey(id), options.prompt, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		const authority = machineAuthority(id);
		await this.hostService.openWindow([{ folderUri: URI.from({ scheme: Schemas.vscodeRemote, authority, path: machine.workspacePath ?? DEFAULT_WORKSPACE }) }], { forceNewWindow: true, remoteAuthority: authority });
	}

	async terminate(id: string): Promise<void> {
		const machine = this.byId.get(id);
		const { confirmed } = await this.dialogService.confirm({
			message: localize('voltCloud.terminateConfirm', "Terminate {0}?", machine ? machineLabel(machine) : id),
			detail: localize('voltCloud.terminateDetail', "The instance and its disk are deleted. Bring the code to this Mac first if you need it."),
			primaryButton: localize({ key: 'voltCloud.terminateButton', comment: ['&& denotes a mnemonic'] }, "&&Terminate"),
		});
		if (confirmed) {
			this.upsert(await this.cloud.terminate(id));
		}
	}

	async openSetup(): Promise<void> {
		await this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'cloud');
	}

	/** Waits until the machine can take a chat (or failed). */
	whenUsable(id: string): Promise<ICloudMachine> {
		const now = this.byId.get(id);
		if (now && isMachineUsable(now.state)) {
			return Promise.resolve(now);
		}
		return new Promise((resolve, reject) => {
			const store = new DisposableStore();
			store.add(this.cloud.onDidChangeMachine(machine => {
				if (machine.id !== id) {
					return;
				}
				if (isMachineUsable(machine.state)) {
					store.dispose();
					resolve(machine);
				} else if (!isMachineStarting(machine.state)) {
					store.dispose();
					reject(new Error(machine.error ?? localize('voltCloud.stopped', "{0} is {1}.", machineLabel(machine), machine.state)));
				}
			}));
			this._register(store);
		});
	}

	private upsert(machine: ICloudMachine): void {
		this.byId.set(machine.id, machine);
		for (const chatId of this.followers.get(machine.id) ?? []) {
			this.showProgress(machine, chatId);
		}
		this._onDidChange.fire();
	}

	private showProgress(machine: ICloudMachine, chatId: string): void {
		if (!machine.steps.length) {
			return;
		}
		const error = this.progress.update(chatId, launchProgress(machine));
		if (error) {
			this.logService.warn(`[volt cloud] progress: ${error}`);
		}
	}
}

registerSingleton(IAgentCloudMachinesService, DesktopAgentCloudMachines, InstantiationType.Delayed);

/**
 * Run on > a cloud machine, at send: the prompt goes to the machine's window as its first chat's
 * first turn. A machine still starting takes it when it is ready (the chat's side toolbar shows how
 * far it got); a size with no machine yet is launched first.
 */
CommandsRegistry.registerCommand(VOLT_CLOUD_RUN_PROMPT_COMMAND_ID, async (accessor, args: { chatId: string; prompt: string; target?: IMachineRunTarget }) => {
	const machines = accessor.get(IAgentCloudMachinesService) as DesktopAgentCloudMachines;
	const notifications = accessor.get(INotificationService);
	const storage = accessor.get(IStorageService);
	let machineId = args.target?.machineId;
	if (!machineId && args.target?.instanceType) {
		machineId = (await machines.launch(args.target.instanceType, args.chatId))?.id;
	}
	const machine = machineId ? machines.machine(machineId) : undefined;
	if (!machineId || !machine) {
		notifications.error(localize('voltCloud.pickMachine', "Pick a cloud machine in Run on first."));
		return false;
	}
	if (isMachineUsable(machine.state)) {
		await machines.openMachine(machineId, { prompt: args.prompt });
		return true;
	}
	if (!isMachineStarting(machine.state)) {
		notifications.error(localize('voltCloud.machineDown', "{0} is {1}. Pick another machine in Run on.", machineLabel(machine), machine.state));
		return false;
	}
	// Kept now, so a window opened on the machine later still sends it.
	storage.store(pendingPromptKey(machineId), args.prompt, StorageScope.APPLICATION, StorageTarget.MACHINE);
	machines.followIn(machineId, args.chatId);
	notifications.notify({ severity: Severity.Info, message: localize('voltCloud.queued', "Your prompt runs on {0} as soon as it is ready. Its steps are in the side toolbar.", machineLabel(machine)) });
	machines.whenUsable(machineId).then(
		ready => machines.openMachine(ready.id),
		err => notifications.notify({ severity: Severity.Error, message: localize('voltCloud.launchFailed', "{0} could not start: {1}", machineLabel(machine), err instanceof Error ? err.message : String(err)) }),
	);
	return true;
}, 'internal');

CommandsRegistry.registerCommand(VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID, (accessor, id: string) => accessor.get(IAgentCloudMachinesService).openMachine(id), 'internal');
CommandsRegistry.registerCommand(VOLT_CLOUD_TERMINATE_COMMAND_ID, (accessor, id: string) => accessor.get(IAgentCloudMachinesService).terminate(id), 'internal');
CommandsRegistry.registerCommand(VOLT_CLOUD_SETUP_COMMAND_ID, accessor => accessor.get(IAgentCloudMachinesService).openSetup(), 'internal');

/** The volt-machine-resolver extension's API: what a machine window needs to connect, nothing more. */
const MACHINE_RESOLVER_CAPABILITY = 'exported:remote.volt-machine';

/**
 * For the volt-machine-resolver extension, when a machine window starts: where the main process's
 * pinned tunnel to the machine listens and the VS Code server's connection token. The paired
 * device token stays in the main process (the tunnel adds it), and each socket needs a fresh ticket.
 */
CommandsRegistry.registerCommand(VOLT_CLOUD_RESOLVE_COMMAND_ID, async (accessor, id: string) => {
	const cloud = accessor.get(IVoltCloudService);
	const connection = await cloud.connection(id);
	if (!connection) {
		return undefined;
	}
	const machine = (await cloud.listMachines()).find(candidate => candidate.id === id);
	return { tunnelPort: connection.tunnelPort, workbenchToken: connection.workbenchToken, label: machine ? machineLabel(machine) : id };
}, MACHINE_RESOLVER_CAPABILITY);
CommandsRegistry.registerCommand(VOLT_CLOUD_TICKET_COMMAND_ID, (accessor, id: string) => accessor.get(IVoltCloudService).tunnelTicket(id), MACHINE_RESOLVER_CAPABILITY);

/** A machine window sends the prompt handed to it (Run on > the machine) as its first chat's first turn. */
class MachineWindowContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMachineWindow';

	constructor(
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService private readonly editorService: IEditorService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const id = machines.windowMachineId;
		if (id) {
			this.sendPendingPrompt(id);
		}
	}

	private sendPendingPrompt(id: string): void {
		const prompt = this.storageService.get(pendingPromptKey(id), StorageScope.APPLICATION);
		if (!prompt) {
			return;
		}
		const trySend = (): boolean => {
			const pane = this.editorService.activeEditorPane;
			if (!(pane instanceof AgentEditor)) {
				return false;
			}
			this.storageService.remove(pendingPromptKey(id), StorageScope.APPLICATION);
			this.logService.info(`[volt cloud] sending the handed-over prompt on ${id}`);
			pane.submitPrompt(prompt);
			return true;
		};
		if (!trySend()) {
			const listener = this._register(this.editorService.onDidActiveEditorChange(() => {
				if (trySend()) {
					listener.dispose();
				}
			}));
		}
		void this.machines.refresh();
	}
}

registerWorkbenchContribution2(MachineWindowContribution.ID, MachineWindowContribution, WorkbenchPhase.AfterRestored);
