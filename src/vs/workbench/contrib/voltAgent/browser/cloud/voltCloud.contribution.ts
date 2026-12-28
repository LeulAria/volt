/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { RemoteNameContext } from '../../../../common/contextkeys.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { ICloudInstanceType, ICloudMachine, ICloudMachineChat, ICloudRecommendation, ICloudSetupStatus, IVoltCloudService, machineAuthority, machineIdOfAuthority, machineIdOfProxyPath, VOLT_MACHINE_PROXY_PATH } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { describeMachine, machineHasWindow, relayPairingError, IMachineRunTarget, isLiveMachine, isMachineStarting, isMachineUsable, launchProgress, machineLabel, machineStateLabel, normalizeLifetimeHours, VOLT_CLOUD_CONNECT_COMPUTER_COMMAND_ID, VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, VOLT_CLOUD_NEW_MACHINE_COMMAND_ID, VOLT_CLOUD_OPEN_MACHINE_COMMAND_ID, VOLT_CLOUD_RESOLVE_COMMAND_ID, VOLT_CLOUD_RUN_PROMPT_COMMAND_ID, VOLT_CLOUD_SETUP_COMMAND_ID, VOLT_CLOUD_TERMINATE_COMMAND_ID, VOLT_CLOUD_TICKET_COMMAND_ID } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { IAgentRuntimeService, OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../../services/voltRuntime/common/runtime.js';
import { IAgentCloudMachinesService } from './agentCloudMachines.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { fromNow } from '../../../../../base/common/date.js';
import { setBrowserLocalUrlResolver } from '../preview/browserEditor.js';
import { IAgentProgressService } from '../jobs/agentProgress.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { NewMachineFlow } from './voltCloudNewMachine.js';
import { IVoltRelayService } from '../../../../../platform/voltRelay/common/voltRelay.js';
import { relayRunnerOf } from '../../../../../platform/voltCloud/common/cloudConnect.js';

/** A prompt waiting for a machine window to open: that window sends it as its first chat's first turn. */
function pendingPromptKey(machineId: string): string {
	return `volt.cloud.pendingPrompt.${machineId}`;
}

/** A chat to open when a window on the machine opens (Fleet > a machine's chats). */
function pendingChatKey(machineId: string): string {
	return `volt.cloud.pendingChat.${machineId}`;
}

type IWorkspaceStatus = { readonly uncommitted: number; readonly unpushed: number; readonly hasRemote: boolean } | undefined;

/** "3 changed files and 2 commits not pushed", or undefined when everything is pushed. */
function unsavedWork(status: IWorkspaceStatus): string | undefined {
	if (!status) {
		return undefined;
	}
	const parts: string[] = [];
	if (status.uncommitted) {
		parts.push(status.uncommitted === 1 ? localize('voltCloud.unsaved.file', "1 changed file") : localize('voltCloud.unsaved.files', "{0} changed files", status.uncommitted));
	}
	if (status.unpushed) {
		parts.push(status.unpushed === 1
			? (status.hasRemote ? localize('voltCloud.unsaved.commit', "1 commit not pushed") : localize('voltCloud.unsaved.commitNoRemote', "1 commit (no remote)"))
			: (status.hasRemote ? localize('voltCloud.unsaved.commits', "{0} commits not pushed", status.unpushed) : localize('voltCloud.unsaved.commitsNoRemote', "{0} commits (no remote)", status.unpushed)));
	}
	return parts.length ? parts.join(localize('voltCloud.unsaved.and', " and ")) : undefined;
}

function escapeMd(text: string): string {
	return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

/** The remove dialog's body: unsaved work, then the chats that ran on the machine. */
function removalLines(machine: ICloudMachine, status: IWorkspaceStatus, remotePath: string, usable: boolean): string[] {
	const lines: string[] = [];
	const unsaved = unsavedWork(status);
	if (unsaved) {
		lines.push(localize('voltCloud.remove.unsaved', "**Only on the machine:** {0} in `{1}`.", unsaved, remotePath), '');
	} else if (status) {
		lines.push(localize('voltCloud.remove.clean', "Everything in `{0}` is committed and pushed.", remotePath), '');
	} else if (usable) {
		lines.push(localize('voltCloud.remove.unknown', "Volt could not check `{0}` for unpushed work.", remotePath), '');
	}
	const chats = machine.chats ?? [];
	if (chats.length) {
		lines.push(localize('voltCloud.remove.chats', "**Chats that ran on it ({0})**", chats.length));
		for (const chat of chats.slice(0, 8)) {
			const when = fromNow(chat.updatedAt, true);
			lines.push(chat.broughtHomeAt
				? localize('voltCloud.remove.chatHome', "- {0} · {1} · on this Mac", escapeMd(chat.title || chat.id), when)
				: localize('voltCloud.remove.chatThere', "- {0} · {1}", escapeMd(chat.title || chat.id), when));
		}
		if (chats.length > 8) {
			lines.push(localize('voltCloud.remove.moreChats', "- and {0} more", chats.length - 8));
		}
	} else {
		lines.push(localize('voltCloud.remove.noChats', "No chats are recorded for it."));
	}
	return lines;
}

/** One machine in Remove All: "AWS · t4g.medium · Ready · 3 chats · 2 commits not pushed". */
function machineSummaryLine(machine: ICloudMachine, status: IWorkspaceStatus, now: number): string {
	const chats = machine.chats?.length ?? 0;
	return [
		`**${escapeMd(machineLabel(machine))}**`,
		describeMachine(machine, now),
		chats === 1 ? localize('voltCloud.summary.chat', "1 chat") : localize('voltCloud.summary.chats', "{0} chats", chats),
		unsavedWork(status),
	].filter(Boolean).join(' · ');
}

const INSTANCE_TYPES_TTL_MS = 10 * 60_000;
const DEFAULT_WORKSPACE = '/home/volt/work';

/** A machine's workbench in a browser: a path of the agent server the page is signed in to. */
function machinePageUrl(id: string, folder: string): string {
	return `${VOLT_MACHINE_PROXY_PATH}/${id}/code/?folder=${encodeURIComponent(folder)}`;
}

/**
 * The agent window's view of the cloud machines its host owns (the desktop's main process, or the
 * agent server for Volt in a browser): launches with their steps in the chat's side toolbar, and
 * machine windows (VS Code remote windows on `volt-machine+<id>` on the desktop, a tab under the
 * agent server's `/machine/<id>/` in a browser).
 */
class AgentCloudMachines extends Disposable implements IAgentCloudMachinesService {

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
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoltRelayService private readonly relay: IVoltRelayService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
	) {
		super();
		this.windowMachineId = machineIdOfAuthority(environmentService.remoteAuthority) ?? (isWeb ? machineIdOfProxyPath(mainWindow.location.pathname) : undefined);
		this._register(cloud.onDidChangeMachine(machine => this.upsert(machine)));
		this._register(cloud.onDidChangeSetup(() => this._onDidChange.fire()));
		this._register(this.relayWatch);
		// The main process owns the machines but not the relay connection: this window tells it which
		// relay Volt is paired with, and when a machine's runner shows up there. A machine window's
		// relay is the machine's own, so it reports nothing.
		if (!this.windowMachineId) {
			const report = (url: string | undefined) => this.cloud.setRelay(url).catch(error => this.logService.warn('[volt cloud] could not report the relay', error));
			this._register(relay.onDidChangeState(state => report(state.url)));
			relay.getState().then(state => report(state.url), () => undefined);
		}
		void this.refresh().then(() => this.watchRelayMachines());
	}

	/** Volt Relay machines that are starting: their runner coming online on the relay is what makes them ready. */
	private readonly relayWatch = new RunOnceScheduler(() => void this.reportRelayRunners(), 4_000);

	private watchRelayMachines(): void {
		if (!this.windowMachineId && !this.relayWatch.isScheduled() && this.machines().some(machine => machine.via === 'relay' && isMachineStarting(machine.state))) {
			this.relayWatch.schedule();
		}
	}

	private async reportRelayRunners(): Promise<void> {
		const waiting = this.machines().filter(machine => machine.via === 'relay' && isMachineStarting(machine.state));
		if (!waiting.length) {
			return;
		}
		try {
			const listed = await this.relay.request<{ readonly machines?: readonly { readonly kind?: string; readonly name?: string; readonly online?: boolean }[] }>('GET', '/machines');
			for (const machine of waiting) {
				const runner = relayRunnerOf(listed.machines ?? [], machine.tailnetHost ?? `volt-${machine.id}`);
				if (runner?.online) {
					await this.cloud.noteRelayRunner(machine.id, true);
				}
			}
		} catch (error) {
			this.logService.trace('[volt cloud] could not list the relay\'s machines', error);
		}
		this.watchRelayMachines();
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

	/** The popover open now: a second click on New AWS Machine gets the same one, not another on top. */
	private newMachineFlow: Promise<ICloudMachine | undefined> | undefined;

	async launch(instanceType: string, chatId: string | undefined, options?: { readonly region?: string; readonly hours?: number }): Promise<ICloudMachine | undefined> {
		// Settings > Cloud Machines > Default lifetime; 0 is Never.
		const hours = options?.hours ?? normalizeLifetimeHours(this.storageService.getNumber(VOLT_CLOUD_DEFAULT_HOURS_STORAGE_KEY, StorageScope.APPLICATION));
		// With Volt Relay the machine pairs with a single-use code, which only this window can ask the relay for.
		let relayPairingCode: string | undefined;
		if ((await this.cloud.getSetup()).via === 'relay') {
			try {
				relayPairingCode = (await this.relay.request<{ readonly code: string }>('POST', '/pairings', { kind: 'runner', name: 'Volt cloud machine' })).code;
			} catch (error) {
				throw new Error(relayPairingError(error instanceof Error ? error.message : String(error)));
			}
		}
		const machine = await this.cloud.launch({ instanceType, chatId, region: options?.region, hours, idempotencyToken: generateUuid(), ...(relayPairingCode ? { relayPairingCode } : {}) });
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
		if (machine && !machineHasWindow(machine)) {
			throw new Error(localize('voltCloud.relayNoWindow', "{0} connects through Volt Relay, so it has no window of its own. Pick it under your relay's machines in Run on to send it work.", machineLabel(machine)));
		}
		if (!machine || !isMachineUsable(machine.state)) {
			throw new Error(localize('voltCloud.notReady', "{0} is not ready yet.", machine ? machineLabel(machine) : id));
		}
		if (options?.prompt) {
			this.storageService.store(pendingPromptKey(id), options.prompt, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		if (isWeb) {
			// A tab on the machine's workbench, through the agent server (which signs in for it).
			const url = machinePageUrl(id, machine.workspacePath ?? DEFAULT_WORKSPACE);
			if (!mainWindow.open(url, '_blank')) {
				// Not opened from a click (a machine that just became ready): the browser wants one.
				this.notificationService.prompt(Severity.Info, localize('voltCloud.openTab', "{0} is ready.", machineLabel(machine)), [{ label: localize('voltCloud.openTab.open', "Open Machine"), run: () => { mainWindow.open(url, '_blank'); } }]);
			}
			return;
		}
		const authority = machineAuthority(id);
		await this.hostService.openWindow([{ folderUri: URI.from({ scheme: Schemas.vscodeRemote, authority, path: machine.workspacePath ?? DEFAULT_WORKSPACE }) }], { forceNewWindow: true, remoteAuthority: authority });
	}

	/**
	 * Where a machine's code goes on this computer (in a browser: the computer the agent server runs
	 * on). `ask` shows the picker; without it the folder is `<home>/<name>`.
	 */
	async localFolder(label: string, folderName: string, ask: boolean): Promise<string | undefined> {
		if (isWeb && this.windowMachineId) {
			// This tab's files are the machine's, so the folder at home is typed; the server resolves `~`.
			const fallback = `~/${folderName}`;
			if (!ask) {
				return fallback;
			}
			const typed = await this.quickInputService.input({
				title: localize('voltCloud.bringCode.pick', "Where should the code from {0} go?", label),
				prompt: localize('voltCloud.bringCode.typed', "A folder on the computer Volt runs on (an absolute path, or one under ~/)"),
				value: fallback,
				ignoreFocusLost: true,
			});
			return typed?.trim() || undefined;
		}
		const scheme = isWeb ? Schemas.vscodeRemote : Schemas.file;
		const home = await this.fileDialogService.defaultFolderPath(scheme);
		const target = URI.joinPath(home, folderName);
		if (!ask) {
			return scheme === Schemas.file ? target.fsPath : target.path;
		}
		const picked = await this.fileDialogService.showSaveDialog({
			title: localize('voltCloud.bringCode.pick', "Where should the code from {0} go?", label),
			saveLabel: localize('voltCloud.bringCode.save', "Bring Code Here"),
			defaultUri: target,
			availableFileSystems: [scheme],
		});
		return picked ? (picked.scheme === Schemas.file ? picked.fsPath : picked.path) : undefined;
	}

	/** Opens a folder of this computer (in a browser: the agent server's) in a new window or tab. */
	async openLocalFolder(path: string): Promise<void> {
		if (!isWeb) {
			await this.hostService.openWindow([{ folderUri: URI.file(path) }], { forceNewWindow: true, remoteAuthority: null });
		} else if (this.windowMachineId) {
			mainWindow.open(`/code/?folder=${encodeURIComponent(path)}`, '_blank');
		} else {
			await this.hostService.openWindow([{ folderUri: URI.from({ scheme: Schemas.vscodeRemote, authority: this.environmentService.remoteAuthority, path }) }], { forceNewWindow: true });
		}
	}

	/** Every Terminate (Settings, Fleet, the command) goes through Remove's save-first dialog. */
	async terminate(id: string): Promise<void> {
		await this.remove(id);
	}

	newMachine(options?: { readonly chatId?: string; readonly prompt?: string; readonly showSetup?: boolean }): Promise<ICloudMachine | undefined> {
		this.newMachineFlow ??= (async () => {
			const choice = await this.instantiationService.createInstance(NewMachineFlow).run(options);
			return choice ? this.launch(choice.instanceType, options?.chatId, { region: choice.region, hours: choice.hours }) : undefined;
		})().finally(() => this.newMachineFlow = undefined);
		return this.newMachineFlow;
	}

	connectComputer(): Promise<void> {
		return this.instantiationService.createInstance(NewMachineFlow).connectComputer();
	}

	async openSetup(): Promise<void> {
		await this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID, 'cloud');
	}

	machineOfChat(chatId: string): ICloudMachine | undefined {
		const own = this.windowMachineId ? this.byId.get(this.windowMachineId) : undefined;
		if (own) {
			return isLiveMachine(own.state) ? own : undefined;
		}
		return this.machines().find(machine => isLiveMachine(machine.state) && (machine.chatId === chatId || machine.chats?.some(chat => chat.id === chatId && !chat.broughtHomeAt)));
	}

	async openMachineChat(machineId: string, chatId: string): Promise<void> {
		const machine = this.byId.get(machineId);
		const chat = machine?.chats?.find(candidate => candidate.id === chatId);
		if (this.windowMachineId === machineId || (chat?.broughtHomeAt && !this.windowMachineId)) {
			await this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, chatId);
			return;
		}
		if (machine && isMachineUsable(machine.state)) {
			this.storageService.store(pendingChatKey(machineId), chatId, StorageScope.APPLICATION, StorageTarget.MACHINE);
			await this.openMachine(machineId);
			return;
		}
		throw new Error(localize('voltCloud.chatGone', "\"{0}\" stayed on {1}, which is no longer running.", chat?.title ?? chatId, machine ? machineLabel(machine) : machineId));
	}

	async remove(id: string, options?: { readonly fromChat?: string }): Promise<boolean> {
		let machine = this.byId.get(id);
		if (!machine) {
			await this.refresh();
			machine = this.byId.get(id);
		}
		if (!machine || machine.state === 'terminated') {
			return !!machine;
		}
		const label = machineLabel(machine);
		const usable = isMachineUsable(machine.state);
		const remotePath = machine.workspacePath ?? DEFAULT_WORKSPACE;
		const status = usable ? await this.cloud.workspaceStatus(id, remotePath).catch(() => undefined) : undefined;
		const lines = removalLines(machine, status, remotePath, usable);
		type Choice = 'save' | 'discard' | undefined;
		const buttons: { label: string; run: () => Choice }[] = [];
		if (usable) {
			buttons.push({ label: localize({ key: 'voltCloud.remove.save', comment: ['&& denotes a mnemonic'] }, "&&Save and Remove"), run: () => 'save' });
		}
		buttons.push({ label: localize({ key: 'voltCloud.remove.discard', comment: ['&& denotes a mnemonic'] }, "Remove &&Without Saving"), run: () => 'discard' });
		const { result } = await this.dialogService.prompt<Choice>({
			type: Severity.Warning,
			message: options?.fromChat
				? localize('voltCloud.remove.fromChat', "This chat ran on {0}. Remove the machine too?", label)
				: localize('voltCloud.remove.title', "Remove {0}?", label),
			detail: usable
				? localize('voltCloud.remove.detail', "Save and Remove brings the code and the chats to this Mac first. Then the instance and its disk are deleted.")
				: localize('voltCloud.remove.detailStopped', "It is {0}, so its code and chats can't be brought here. Resume it first to save them.", machineStateLabel(machine.state)),
			buttons,
			cancelButton: { label: options?.fromChat ? localize('voltCloud.remove.keep', "Keep Machine") : localize('voltCloud.remove.cancel', "Cancel"), run: () => undefined },
			custom: { icon: Codicon.vm, markdownDetails: [{ markdown: new MarkdownString(lines.join('\n')) }] },
		});
		if (!result) {
			return false;
		}
		if (result === 'save' && !(await this.saveWork(machine, { askFolder: true }))) {
			return false;
		}
		try {
			this.upsert(await this.cloud.terminate(id));
		} catch (error) {
			this.notificationService.error(localize('voltCloud.remove.failed', "{0} could not be removed: {1}", label, error instanceof Error ? error.message : String(error)));
			return false;
		}
		this.notificationService.notify({ severity: Severity.Info, message: localize('voltCloud.remove.done', "{0} is removed. It no longer costs anything.", label) });
		return true;
	}

	async removeAll(): Promise<void> {
		await this.refresh();
		const targets = this.machines().filter(machine => machine.state !== 'terminated' && machine.state !== 'terminating' && (machine.instanceId || isLiveMachine(machine.state)));
		if (!targets.length) {
			this.notificationService.info(localize('voltCloud.removeAll.none', "No machine is running or stopped."));
			return;
		}
		const now = Date.now();
		const statuses = await Promise.all(targets.map(machine => isMachineUsable(machine.state)
			? this.cloud.workspaceStatus(machine.id, machine.workspacePath ?? DEFAULT_WORKSPACE).catch(() => undefined)
			: Promise.resolve(undefined)));
		const lines = targets.map((machine, index) => `- ${machineSummaryLine(machine, statuses[index], now)}`);
		const anyUsable = targets.some(machine => isMachineUsable(machine.state));
		type Choice = 'save' | 'discard' | undefined;
		const buttons: { label: string; run: () => Choice }[] = [];
		if (anyUsable) {
			buttons.push({ label: localize({ key: 'voltCloud.removeAll.save', comment: ['&& denotes a mnemonic'] }, "&&Save All and Remove"), run: () => 'save' });
		}
		buttons.push({ label: localize({ key: 'voltCloud.removeAll.discard', comment: ['&& denotes a mnemonic'] }, "Remove &&Without Saving"), run: () => 'discard' });
		const { result } = await this.dialogService.prompt<Choice>({
			type: Severity.Warning,
			message: localize('voltCloud.removeAll.title', "Remove {0} machines?", targets.length),
			detail: localize('voltCloud.removeAll.detail', "Save All copies each running machine's code to your home folder and its chats to this Mac, then every instance and its disk are deleted."),
			buttons,
			cancelButton: { label: localize('voltCloud.remove.cancel', "Cancel"), run: () => undefined },
			custom: { icon: Codicon.vm, markdownDetails: [{ markdown: new MarkdownString(lines.join('\n')) }] },
		});
		if (!result) {
			return;
		}
		let removed = 0;
		for (const machine of targets) {
			if (result === 'save' && isMachineUsable(machine.state) && !(await this.saveWork(machine, { askFolder: false }))) {
				continue;
			}
			try {
				this.upsert(await this.cloud.terminate(machine.id));
				removed++;
			} catch (error) {
				this.notificationService.error(localize('voltCloud.remove.failed', "{0} could not be removed: {1}", machineLabel(machine), error instanceof Error ? error.message : String(error)));
			}
		}
		this.notificationService.notify({ severity: Severity.Info, message: localize('voltCloud.removeAll.done', "Removed {0} of {1} machines.", removed, targets.length) });
	}

	/**
	 * Brings a machine's project (as a git repository) and its chats to this Mac. Resolves false when
	 * the user stopped it, or when something failed and they chose to keep the machine.
	 */
	private async saveWork(machine: ICloudMachine, o: { readonly askFolder: boolean }): Promise<boolean> {
		const label = machineLabel(machine);
		const remotePath = machine.workspacePath ?? DEFAULT_WORKSPACE;
		const folderName = `${remotePath.split('/').pop() || 'work'}-${machine.id}`;
		const localPath = await this.localFolder(label, folderName, o.askFolder);
		if (!localPath) {
			return false;
		}
		const handle = this.notificationService.notify({ severity: Severity.Info, message: localize('voltCloud.save.working', "Saving the work on {0}: code, then chats…", label), progress: { infinite: true } });
		const problems: string[] = [];
		let code: { readonly localPath: string; readonly head: string; readonly files: number } | undefined;
		try {
			code = await this.cloud.fetchWorkspace(machine.id, remotePath, localPath);
		} catch (error) {
			problems.push(localize('voltCloud.save.codeFailed', "Code: {0}", error instanceof Error ? error.message : String(error)));
		}
		let chats = 0;
		try {
			const result = await this.cloud.fetchChats(machine.id);
			chats = result.chatIds.length;
			problems.push(...result.failed.map(failure => localize('voltCloud.save.chatFailed', "Chat {0}: {1}", failure.id, failure.error)));
		} catch (error) {
			problems.push(localize('voltCloud.save.chatsFailed', "Chats: {0}", error instanceof Error ? error.message : String(error)));
		}
		handle.close();
		if (problems.length) {
			const { confirmed } = await this.dialogService.confirm({
				type: Severity.Warning,
				message: localize('voltCloud.save.partial', "Not everything on {0} could be saved", label),
				detail: problems.join('\n'),
				primaryButton: localize({ key: 'voltCloud.save.removeAnyway', comment: ['&& denotes a mnemonic'] }, "&&Remove Anyway"),
				cancelButton: localize('voltCloud.remove.keep', "Keep Machine"),
			});
			if (!confirmed) {
				return false;
			}
		}
		if (code) {
			const saved = code;
			this.notificationService.prompt(Severity.Info, localize('voltCloud.save.done', "Saved from {0}: {1} files at {2} ({3}) and {4} chats in your history.", label, saved.files, saved.localPath, saved.head.slice(0, 7), chats), [{
				label: localize('voltCloud.bringCode.open', "Open Folder"),
				run: () => this.openLocalFolder(saved.localPath),
			}]);
		}
		return true;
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
		const before = this.byId.get(machine.id);
		// Chats just copied to this Mac (from any window): this window's history lists them now, not at
		// the next start. A machine window's history is the machine's, so it has nothing to adopt.
		if (!this.windowMachineId && this.history.adoptFromDisk) {
			const seen = new Map((before?.chats ?? []).map(chat => [chat.id, chat.broughtHomeAt]));
			const arrived = (machine.chats ?? []).filter(chat => chat.broughtHomeAt && chat.broughtHomeAt !== seen.get(chat.id)).map(chat => chat.id);
			if (arrived.length) {
				this.history.adoptFromDisk(arrived).catch(error => this.logService.warn('[volt cloud] could not list the chats brought home', error));
			}
		}
		this.byId.set(machine.id, machine);
		this.watchRelayMachines();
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

registerSingleton(IAgentCloudMachinesService, AgentCloudMachines, InstantiationType.Delayed);

/**
 * Run on > a cloud machine, at send: the prompt goes to the machine's window as its first chat's
 * first turn. A machine still starting takes it when it is ready (the chat's side toolbar shows how
 * far it got); a size with no machine yet is launched first.
 */
CommandsRegistry.registerCommand(VOLT_CLOUD_RUN_PROMPT_COMMAND_ID, async (accessor, args: { chatId: string; prompt: string; target?: IMachineRunTarget }) => {
	const machines = accessor.get(IAgentCloudMachinesService) as AgentCloudMachines;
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
	if (!machineHasWindow(machine)) {
		// Nothing connects in to a Volt Relay machine: it takes work as a runner, from the relay's own rows in Run on.
		machines.followIn(machineId, args.chatId);
		notifications.notify({
			severity: Severity.Info,
			message: isMachineUsable(machine.state)
				? localize('voltCloud.relayPick', "{0} is on your Volt Relay. Pick it under the relay's machines in Run on, then send again.", machineLabel(machine))
				: localize('voltCloud.relayStarting', "{0} is starting and will join your Volt Relay. When it is ready, pick it under the relay's machines in Run on, then send again.", machineLabel(machine)),
		});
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
/** AWS setup is the first step of the New AWS Machine popover. */
CommandsRegistry.registerCommand(VOLT_CLOUD_SETUP_COMMAND_ID, accessor => launchFromPopover(accessor, { showSetup: true }), 'internal');

async function launchFromPopover(accessor: ServicesAccessor, options?: { readonly chatId?: string; readonly prompt?: string; readonly showSetup?: boolean }): Promise<ICloudMachine | undefined> {
	const notifications = accessor.get(INotificationService);
	try {
		const machine = await accessor.get(IAgentCloudMachinesService).newMachine(options);
		if (machine && !options?.chatId) {
			notifications.info(localize('voltCloud.newStarting', "{0} is starting. It shows in Fleet > Machines.", machineLabel(machine)));
		}
		return machine;
	} catch (error) {
		notifications.error(localize('voltCloud.newFailed', "Could not launch the AWS machine: {0}", error instanceof Error ? error.message : String(error)));
		return undefined;
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOLT_CLOUD_NEW_MACHINE_COMMAND_ID,
			title: localize2('voltCloud.newMachineCommand', "New AWS Machine…"),
			visibility: 'internal',
			category: localize2('volt', "Volt"),
			f1: true,
		});
	}
	run(accessor: ServicesAccessor, options?: { readonly chatId?: string; readonly prompt?: string; readonly showSetup?: boolean }): Promise<ICloudMachine | undefined> {
		return launchFromPopover(accessor, options);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOLT_CLOUD_CONNECT_COMPUTER_COMMAND_ID,
			title: localize2('voltCloud.connectComputerCommand', "Connect a Computer…"),
			visibility: 'internal',
			category: localize2('volt', "Volt"),
			f1: true,
		});
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAgentCloudMachinesService).connectComputer();
	}
});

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

export const VOLT_CLOUD_SIGN_IN_COMMAND_ID = 'volt.cloud.signInClaude';

/**
 * Claude Code signs in on the machine with Claude's own flow, run there in the background: a quick
 * input at the top offers the sign-in page, then takes the code that page shows. No terminal.
 * Resolves whether Claude is signed in on the machine afterwards.
 */
async function signInClaudeOnMachine(accessor: ServicesAccessor, machineId: string, label: string): Promise<boolean> {
	const cloud = accessor.get(IVoltCloudService);
	const quickInput = accessor.get(IQuickInputService);
	const opener = accessor.get(IOpenerService);
	const notifications = accessor.get(INotificationService);
	// In a machine window this is the machine's runtime: it looks for signed-in agents again after.
	const runtime = accessor.get(IAgentRuntimeService);
	const title = localize('voltCloud.signIn.title', "Sign in to Claude on {0}", label);

	const store = new DisposableStore();
	try {
		// Step 1: the page to sign in on. The login starts on the machine while this shows.
		const pick = store.add(quickInput.createQuickPick<IQuickPickItem>());
		pick.title = title;
		pick.placeholder = localize('voltCloud.signIn.placeholder', "Claude Code on the machine signs in with your Claude account");
		pick.busy = true;
		// The browser takes focus when the page opens: the quick input must stay for the code.
		pick.ignoreFocusOut = true;
		pick.items = [{ id: 'open', label: localize('voltCloud.signIn.open', "Open Claude Sign-In"), description: localize('voltCloud.signIn.openDesc', "in your browser"), iconClass: ThemeIcon.asClassName(Codicon.linkExternal), detail: localize('voltCloud.signIn.openDetail', "Authorize, then paste the code Claude shows in the next step") }];
		pick.show();
		const started = cloud.beginAgentSignIn(machineId, 'claude');
		started.then(() => pick.busy = false, error => {
			pick.busy = false;
			pick.items = [{ id: 'error', label: localize('voltCloud.signIn.failed', "Could not start the sign-in: {0}", error instanceof Error ? error.message : String(error)), iconClass: ThemeIcon.asClassName(Codicon.error) }];
		});
		let signInUrl: string | undefined;
		const openPage = async () => {
			signInUrl ??= (await started).url;
			await opener.open(URI.parse(signInUrl), { openExternal: true });
		};
		const opened = await new Promise<boolean>(resolve => {
			let accepted = false;
			store.add(pick.onDidAccept(async () => {
				if (pick.selectedItems[0]?.id !== 'open' || accepted) {
					return;
				}
				accepted = true;
				pick.busy = true;
				try {
					await started;
				} catch {
					accepted = false;
					return;
				}
				// Settled before the browser takes focus, so nothing reads the hide as a cancel.
				resolve(true);
			}));
			store.add(pick.onDidHide(() => {
				if (!accepted) {
					resolve(false);
				}
			}));
		});
		if (!opened) {
			void cloud.cancelAgentSignIn(machineId, 'claude');
			return false;
		}

		// Step 2: the code from the page, handed to the waiting login on the machine.
		const box = store.add(quickInput.createInputBox());
		box.title = title;
		box.placeholder = localize('voltCloud.signIn.codePlaceholder', "Paste the code from the Claude page");
		box.prompt = localize('voltCloud.signIn.codePrompt', "After you authorize, Claude shows a code. Paste it here and press Enter.");
		box.ignoreFocusOut = true;
		const reopen = { iconClass: ThemeIcon.asClassName(Codicon.linkExternal), tooltip: localize('voltCloud.signIn.reopen', "Open the Claude sign-in page again") };
		box.buttons = [reopen];
		// The code box takes the place of the list first, then the page opens in the browser.
		box.show();
		pick.hide();
		void openPage();
		let completing = false;
		return await new Promise<boolean>(resolve => {
			store.add(box.onDidTriggerButton(button => {
				if (button === reopen) {
					void openPage();
				}
			}));
			store.add(box.onDidChangeValue(() => box.validationMessage = undefined));
			store.add(box.onDidAccept(async () => {
				const code = box.value.trim();
				if (completing) {
					return;
				}
				if (!code) {
					box.validationMessage = localize('voltCloud.signIn.codeMissing', "Paste the code Claude showed you.");
					return;
				}
				completing = true;
				box.busy = true;
				box.enabled = false;
				try {
					const result = await cloud.completeAgentSignIn(machineId, 'claude', code);
					if (result.signedIn) {
						// The machine's server lists Claude's models once it looks again; no restart.
						await runtime.refreshProviders().catch(() => undefined);
						notifications.notify({ severity: Severity.Info, message: localize('voltCloud.signIn.done', "Claude is signed in on {0}.", label) });
						resolve(true);
						box.hide();
					} else {
						box.validationMessage = result.detail ?? localize('voltCloud.signIn.notAccepted', "Claude did not accept that code.");
					}
				} catch (error) {
					box.validationMessage = error instanceof Error ? error.message : String(error);
				} finally {
					completing = false;
					box.busy = false;
					box.enabled = true;
				}
			}));
			store.add(box.onDidHide(() => {
				void cloud.cancelAgentSignIn(machineId, 'claude');
				resolve(false);
			}));
		});
	} finally {
		store.dispose();
	}
}

CommandsRegistry.registerCommand(VOLT_CLOUD_SIGN_IN_COMMAND_ID, async (accessor, id?: string) => {
	const machines = accessor.get(IAgentCloudMachinesService);
	const machineId = id ?? machines.windowMachineId;
	if (!machineId) {
		return false;
	}
	const machine = machines.machine(machineId);
	return signInClaudeOnMachine(accessor, machineId, machine ? machineLabel(machine) : machineId);
}, 'internal');

export const VOLT_CLOUD_BRING_CODE_COMMAND_ID = 'volt.cloud.bringCode';

/**
 * Brings the machine's project to this Mac as a git repository: uncommitted work is committed on the
 * machine first, then the whole history travels as a git bundle over Tailscale SSH and is cloned into
 * the folder the user picks (or fetched into it when it is already that repository).
 */
registerAction2(class extends Action2 {
	constructor() {
		super({ id: VOLT_CLOUD_BRING_CODE_COMMAND_ID, visibility: 'internal', title: localize2('voltCloud.bringCode', "Bring Code to This Mac"), category: localize2('volt', "Volt"), f1: true, precondition: isWeb && machineIdOfProxyPath(mainWindow.location.pathname) ? undefined : ContextKeyExpr.regex(RemoteNameContext.key, /^volt-machine$/) });
	}
	override async run(accessor: ServicesAccessor, target?: string): Promise<void> {
		const machines = accessor.get(IAgentCloudMachinesService) as AgentCloudMachines;
		const cloud = accessor.get(IVoltCloudService);
		const notifications = accessor.get(INotificationService);
		const sessionContext = accessor.get(IVoltSessionContextService);
		const id = machines.windowMachineId;
		if (!id) {
			return;
		}
		const machine = machines.machine(id);
		const remotePath = sessionContext.activeProject?.root.path ?? machine?.workspacePath ?? DEFAULT_WORKSPACE;
		const localPath = target ?? await machines.localFolder(machine ? machineLabel(machine) : id, `${remotePath.split('/').pop() || 'work'}-${id}`, true);
		if (!localPath) {
			return;
		}
		const handle = notifications.notify({ severity: Severity.Info, message: localize('voltCloud.bringCode.working', "Bringing the code from {0}…", machine ? machineLabel(machine) : id), progress: { infinite: true } });
		try {
			const result = await cloud.fetchWorkspace(id, remotePath, localPath);
			handle.close();
			notifications.prompt(Severity.Info, localize('voltCloud.bringCode.done', "The code from {0} is on this Mac: {1} files at {2} ({3}).", machine ? machineLabel(machine) : id, result.files, result.localPath, result.head.slice(0, 7)), [{
				label: localize('voltCloud.bringCode.open', "Open Folder"),
				run: () => machines.openLocalFolder(result.localPath),
			}]);
		} catch (error) {
			handle.close();
			notifications.error(localize('voltCloud.bringCode.failed', "Could not bring the code: {0}", error instanceof Error ? error.message : String(error)));
		}
	}
});

/** A machine window sends the prompt handed to it (Run on > the machine) as its first chat's first turn. */
class MachineWindowContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMachineWindow';

	constructor(
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService private readonly editorService: IEditorService,
		@ILogService private readonly logService: ILogService,
		@IVoltCloudService private readonly cloud: IVoltCloudService,
		@ICommandService private readonly commandService: ICommandService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		const id = machines.windowMachineId;
		if (id) {
			this.reportChats(id);
			// localhost in this window's browser is the machine's: open a port and it is forwarded first.
			setBrowserLocalUrlResolver(async url => {
				const parsed = new URL(url);
				const remotePort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
				if (isWeb) {
					// In a browser the machine's port is a path of the agent server, not a port of the browser's computer.
					return `${mainWindow.location.origin}${VOLT_MACHINE_PROXY_PATH}/${id}/port/${remotePort}${parsed.pathname}${parsed.search}${parsed.hash}`;
				}
				const { localPort } = await this.cloud.forwardPort(id, remotePort);
				parsed.hostname = '127.0.0.1';
				parsed.port = String(localPort);
				return parsed.toString();
			});
			this._register({ dispose: () => setBrowserLocalUrlResolver(undefined) });
			void this.start(id);
		}
	}

	/**
	 * Every chat in this window lives on the machine's server: the machine's record keeps them (id,
	 * title, last active), so Remove Machine and Fleet can name them after the machine is gone.
	 */
	private reportChats(id: string): void {
		const report = this._register(new RunOnceScheduler(() => {
			const chats: ICloudMachineChat[] = this.history.list()
				.filter(session => session.turnCount > 0)
				.slice(0, 200)
				.map(session => ({ id: session.id, title: session.title, updatedAt: session.updatedAt, workspacePath: session.workspaceFolders?.[0] ?? session.workspaceFolder }));
			if (chats.length) {
				this.cloud.noteChats(id, chats).catch(error => this.logService.warn('[volt cloud] could not record the machine\'s chats', error));
			}
		}, 3000));
		void this.history.whenReady.then(() => report.schedule(0));
		this._register(this.history.onDidChange(() => report.schedule()));
	}

	/** Claude signs in on the machine first if it is not yet (the quick input at the top), then the prompt goes. */
	private async start(id: string): Promise<void> {
		const status = await this.cloud.agentSignInStatus(id, 'claude').catch(() => undefined);
		if (status && !status.signedIn) {
			await this.commandService.executeCommand(VOLT_CLOUD_SIGN_IN_COMMAND_ID, id);
		}
		// The machine's server runs a chat only in a project it knows: wait until the window's folder is
		// its active project (registered on the server) before the first prompt goes.
		await this.whenProjectActive();
		// Fleet > a machine's chat: that chat opens here.
		const pendingChat = this.storageService.get(pendingChatKey(id), StorageScope.APPLICATION);
		if (pendingChat) {
			this.storageService.remove(pendingChatKey(id), StorageScope.APPLICATION);
			await this.history.whenReady;
			await this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, pendingChat);
		}
		if (this.storageService.get(pendingPromptKey(id), StorageScope.APPLICATION)) {
			// A new chat is bound to the window's project as it opens (a restored draft may not be).
			await this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
		}
		this.sendPendingPrompt(id);
	}

	private whenProjectActive(timeoutMs = 20_000): Promise<void> {
		const known = () => {
			const active = this.sessionContext.activeProject;
			return !!active && this.sessionContext.projects.some(project => project.id === active.id);
		};
		if (known()) {
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const store = this._register(new DisposableStore());
			const done = () => { store.dispose(); resolve(); };
			store.add(this.sessionContext.onDidChangeProjects(() => known() && done()));
			store.add(this.sessionContext.onDidChangeActiveProject(() => known() && done()));
			const timer = setTimeout(done, timeoutMs);
			store.add({ dispose: () => clearTimeout(timer) });
		});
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

/**
 * A chat that ran on a machine is settled or archived: Volt offers to remove the machine (with its
 * save-first dialog), so it stops costing money. In a machine window it asks once the last chat
 * there with turns has ended; in another window, when the chat that launched the machine ends.
 */
class MachineChatEndContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMachineChatEnd';

	/** Chats already ended when last seen, so only a change asks. */
	private ended: Set<string> | undefined;
	/** One question per machine per window session. */
	private readonly asked = new Set<string>();

	constructor(
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		if (!machines.available) {
			return;
		}
		void history.whenReady.then(() => {
			this.ended = this.endedNow();
			this._register(history.onDidChange(() => this.check()));
		});
	}

	private endedNow(): Set<string> {
		return new Set(this.history.list().filter(session => session.settled || session.archived).map(session => session.id));
	}

	private check(): void {
		const before = this.ended ?? new Set<string>();
		const now = this.endedNow();
		this.ended = now;
		for (const chatId of now) {
			if (before.has(chatId)) {
				continue;
			}
			const machine = this.machines.machineOfChat(chatId);
			if (!machine || this.asked.has(machine.id)) {
				continue;
			}
			if (this.machines.windowMachineId) {
				// Other chats on this machine still going: keep it for them.
				const open = this.history.list().some(session => session.turnCount > 0 && !session.settled && !session.archived);
				if (open) {
					continue;
				}
			}
			this.asked.add(machine.id);
			void this.machines.remove(machine.id, { fromChat: chatId });
		}
	}
}

registerWorkbenchContribution2(MachineChatEndContribution.ID, MachineChatEndContribution, WorkbenchPhase.Eventually);

export const VOLT_CLOUD_REMOVE_MACHINE_COMMAND_ID = 'volt.cloud.removeMachine';
export const VOLT_CLOUD_REMOVE_ALL_MACHINES_COMMAND_ID = 'volt.cloud.removeAllMachines';

/** Remove Machine: a machine id, a chat id (its machine), or this machine window's machine. */
registerAction2(class extends Action2 {
	constructor() {
		super({ id: VOLT_CLOUD_REMOVE_MACHINE_COMMAND_ID, visibility: 'internal', title: localize2('voltCloud.removeMachine', "Remove Cloud Machine…"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.trash });
	}
	override async run(accessor: ServicesAccessor, target?: { readonly machineId?: string; readonly chatId?: string }): Promise<boolean> {
		const machines = accessor.get(IAgentCloudMachinesService);
		const quickInput = accessor.get(IQuickInputService);
		let id = target?.machineId ?? (target?.chatId ? machines.machineOfChat(target.chatId)?.id : undefined) ?? machines.windowMachineId;
		if (!id) {
			await machines.refresh();
			const live = machines.machines().filter(machine => machine.state !== 'terminated' && (machine.instanceId || isLiveMachine(machine.state)));
			const picked = await quickInput.pick(live.map(machine => ({ label: machineLabel(machine), description: describeMachine(machine, Date.now()), id: machine.id })), { placeHolder: localize('voltCloud.removeMachine.pick', "Which machine should be removed?") });
			id = picked?.id;
		}
		return id ? machines.remove(id) : false;
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: VOLT_CLOUD_REMOVE_ALL_MACHINES_COMMAND_ID, visibility: 'internal', title: localize2('voltCloud.removeAllMachines', "Remove All Cloud Machines…"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.trash });
	}
	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IAgentCloudMachinesService).removeAll();
	}
});
