/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { IntervalTimer, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { isLinux, isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { basename, isEqual, joinPath, relativePath } from '../../../../../base/common/resources.js';
import { removeAnsiEscapeCodes } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ICommandDetectionCapability, TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { IVoltDevice } from '../../../../../platform/voltDevices/common/voltDevices.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { resolveRunModelRef } from '../../../../services/voltRuntime/common/models/modelAccess.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService, uriFromStoredRoot } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IConfigurationManager, IDebugService, ILaunch, State } from '../../../debug/common/debug.js';
import { ITerminalInstance, ITerminalService } from '../../../terminal/browser/terminal.js';
import { runWhenShellReady } from '../../../terminal/browser/voltRunWhenShellReady.js';
import { AGENT_DEFAULT_MODEL_SETTING } from '../../common/agentComposerSettings.js';
import { AGENT_RUN_SHOW_IN_VOLT_SETTING, AGENT_TERMINAL_OPEN_ON_START_SETTING } from '../../common/agentRunSettings.js';
import { agentCommandScript, agentRunPrompt, AgentRunDeviceKind, detectRunScripts, findLocalUrl, forgetAgentCommand, IAgentRanCommand, IAgentRunDevice, IAgentRunScript, rememberAgentCommand, RUN_DESCRIPTION_SEPARATOR, runCommandFor, RunDevicePlatform, runOpensBrowser, visibleAgentCommands } from '../../common/agentRunTargets.js';
import { ICustomRunScript, customRunScript, isWebScript } from '../../common/agentRunScripts.js';
import { IAgentDevicesService, IDeviceTarget, IHostDevices } from '../devices/agentDevicesService.js';
import { IProjectScriptGroup, IProjectScriptPackage, IProjectScript, readProjectScripts } from '../home/agentProjectScripts.js';
import { OPEN_BROWSER_COMMAND_ID } from '../preview/browserEditorInput.js';
import { IAgentTerminalsService } from '../terminals/agentTerminals.js';
import { reviewBuildEntries } from '../review/buildEntryReview.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { OPEN_DEVICE_PREVIEW_COMMAND_ID } from '../workspace/agentSurfaceMenu.js';
import { AgentRunPopup, IRunPopupEntry } from './agentRunPopup.js';
import { AgentRunSteps } from './agentRunSteps.js';

/** Runs what the project ran last, else the first runner found. */
export const AGENT_RUN_START_COMMAND_ID = 'volt.agent.run.start';

/** Opens the Run popup (the side toolbar's Run Script row). */
export const AGENT_RUN_PICK_COMMAND_ID = 'volt.agent.run.pick';

/** The runner and device picked per project, by project folder. */
const CHOICES_KEY = 'volt.agent.run.choices';
/** The commands agents started with terminal_start, per project folder, to run again from the Run menu. */
const AGENT_COMMANDS_KEY = 'volt.agent.run.agentCommands';
/** The executions the user added from the Run popup, per project folder. */
const CUSTOM_SCRIPTS_KEY = 'volt.agent.run.customScripts';
/** A runner key for one of the agent's commands. */
const AGENT_RUNNER_PREFIX = 'script:agent:';
const CUSTOM_RUNNER_PREFIX = 'script:custom:';
/** How often booted devices are read while something may start one. */
const DEVICE_WATCH_MS = 4000;
/** A Volt-started simulator or emulator gets this long to boot. */
const DEVICE_BOOT_MS = 180_000;
/** How long a picked device may boot before the waiting agent gets it anyway (its tools wait at most 45 s). */
const AGENT_PICK_BOOT_MS = 40_000;
/** Debug types that run mobile apps: their sessions show the booted device inside Volt. */
const MOBILE_DEBUG_TYPES = new Set(['dart', 'flutter', 'reactnative', 'reactnativedirect', 'expo']);

export const IAgentRunService = createDecorator<IAgentRunService>('agentRunService');

/** Where a chat runs its project: the project (whose picks it uses) and the checkout it runs in. */
export interface IAgentRunTarget {
	readonly project: URI;
	/** The chat's worktree, else the project. */
	readonly cwd: URI;
	readonly sessionId?: string;
}

/** Something the Run row can start: a detected script, a launch.json configuration or a recent debugger configuration. */
export interface IAgentRunner {
	/** `script:<id>`, `launch:<launch uri>#<name>` or `dynamic:<type>#<name>`. */
	readonly key: string;
	readonly label: string;
	readonly description?: string;
	readonly script?: IAgentRunScript;
	readonly launch?: ILaunch;
	readonly dynamicType?: string;
}

export interface IAgentRunDeviceChoice {
	/** The device service's key for a simulator or emulator, else `browser` or `desktop`. */
	readonly key: string;
	readonly kind: AgentRunDeviceKind;
	readonly label: string;
}

/** A script running in its terminal. */
export interface IAgentActiveRun {
	readonly project: URI;
	readonly label: string;
	readonly script: IAgentRunScript;
	readonly device: IAgentRunDevice | undefined;
	readonly terminal: ITerminalInstance;
	/** The local address it serves, once it printed one. */
	readonly url: string | undefined;
	/** The command finished (the terminal stays, with its output). */
	readonly ended: boolean;
}

export interface IAgentRunView {
	readonly target: IAgentRunTarget;
	/** The picked runner, else the first one found. */
	readonly runner: IAgentRunner | undefined;
	readonly runners: readonly IAgentRunner[];
	/** The runner runs on simulators, emulators or the desktop, so the device row shows. */
	readonly usesDevice: boolean;
	readonly device: IAgentRunDeviceChoice | undefined;
	readonly run: IAgentActiveRun | undefined;
	/** Everything of the project still running, latest first. */
	readonly live: readonly IAgentActiveRun[];
	/** What the user ran last here. */
	readonly last: IAgentRunner | undefined;
}

export interface IAgentRunService {
	readonly _serviceBrand: undefined;
	/** Picks, detected runners, runs or debug sessions changed. */
	readonly onDidChange: Event<void>;
	targetFor(sessionId: string | undefined): IAgentRunTarget | undefined;
	view(target: IAgentRunTarget): Promise<IAgentRunView>;
	/** Runs the picked runner, asking for a runner or a device first when there is none. */
	start(target: IAgentRunTarget): Promise<void>;
	/** The Run popup: every script of the project by tool, the user's own executions, and adding or generating one. */
	pickRunner(target: IAgentRunTarget): Promise<void>;
	/** Flutter's "Select a device to use": booted devices, Volt's browser, the desktop, then offline emulators. */
	pickDevice(target: IAgentRunTarget): Promise<IAgentRunDeviceChoice | undefined>;
	/**
	 * The quick pick of simulators and emulators for a chat ("run it on iOS", the toolbar's device
	 * button): the picked one boots headless, opens beside the chat and becomes the chat's device,
	 * which its agent's device tools wait for and then use. Resolves with the picked device's key.
	 */
	pickChatDevice(sessionId: string, platforms?: readonly RunDevicePlatform[]): Promise<string | undefined>;
	/** Sends the chat's agent off to find how the project runs and run it (the chat shows a chip). */
	askAgent(target: IAgentRunTarget): Promise<void>;
	/** The run the toolbar controls: this project's, else the latest still running. */
	activeRun(project?: URI): IAgentActiveRun | undefined;
	stop(run: IAgentActiveRun): void;
	restart(run: IAgentActiveRun): Promise<void>;
	/** Flutter's `r` (hot reload) or `R` (hot restart) in the run's terminal. */
	hotReload(run: IAgentActiveRun, restart: boolean): void;
	showOutput(run: IAgentActiveRun): void;
	readonly debugging: boolean;
}

interface IChoice {
	runner?: string;
	/** What the user started last; a script of the project is kept whole, since only some are runners. */
	ran?: { readonly key: string; readonly script?: IAgentRunScript };
	device?: string;
}

interface IRunState {
	project: URI;
	label: string;
	script: IAgentRunScript;
	device: IAgentRunDevice | undefined;
	terminal: ITerminalInstance;
	/** The folder its terminal runs in. */
	cwd: URI;
	url: string | undefined;
	ended: boolean;
	target: IAgentRunTarget;
	readonly store: DisposableStore;
}

/** A device, or none: "Let the Agent Choose". */
type ChatDevicePick = IQuickPickItem & {
	target?: IDeviceTarget;
};

type DevicePick = IQuickPickItem & {
	choice: IAgentRunDeviceChoice;
	offline?: IDeviceTarget;
};

export class AgentRunService extends Disposable implements IAgentRunService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	/** By project and script (runKey), latest started last. */
	private readonly runs = new Map<string, IRunState>();
	/** The scripts of a checkout as last read, shown at once when the popup opens again. */
	private readonly scriptGroupCache = new Map<string, readonly IProjectScriptGroup[]>();
	/** The first read of each checkout's scripts. */
	private readonly scriptGroupReads = new Map<string, Promise<void>>();
	/** What the debuggers offer, as last read. */
	private debugProviders: Awaited<ReturnType<IConfigurationManager['getDynamicProviders']>> = [];
	private popup: AgentRunPopup | undefined;
	/** Detected scripts per checkout, read again when its project files change. */
	private readonly scriptCache = new Map<string, Promise<IAgentRunScript[]>>();
	private readonly devices: IAgentDevicesService | undefined;
	private readonly deviceWatch = this._register(new MutableDisposable());
	private watchedBooted: Set<string> | undefined;
	/** Projects whose runners show devices, to watch for a simulator an agent starts from its shell. */
	private readonly mobileProjects = new Set<string>();
	private readonly syncWatchSoon = this._register(new RunOnceScheduler(() => this.syncDeviceWatch(), 200));
	private readonly agentTerminals: IAgentTerminalsService | undefined;
	/** Each agent terminal's status as last recorded: output bursts that change nothing are skipped. */
	private readonly recordedTerminals = new Map<string, string>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IProgressService private readonly progressService: IProgressService,
		@IDebugService private readonly debugService: IDebugService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentWorkspaceService private readonly workspaceService: IAgentWorkspaceService,
		@IDialogService private readonly dialogService: IDialogService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.devices = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentDevicesService));
		this.agentTerminals = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentTerminalsService));
		if (this.agentTerminals) {
			// What an agent started to run the project becomes a Run menu entry, to run it again by hand.
			this._register(this.agentTerminals.onDidChange(chatId => this.recordAgentCommands(chatId)));
		}
		this._register(this.fileService.onDidFilesChange(e => {
			for (const key of [...this.scriptCache.keys()]) {
				const folder = URI.parse(key);
				if (['package.json', 'pubspec.yaml', 'app.json', 'manage.py', 'go.mod', 'Cargo.toml'].some(name => e.contains(joinPath(folder, name)))) {
					this.scriptCache.delete(key);
					this._onDidChange.fire();
				}
			}
		}));
		const configManager = this.debugService.getConfigurationManager();
		this._register(configManager.onDidSelectConfiguration(() => this._onDidChange.fire()));
		this._register(configManager.onDidChangeConfigurationProviders(() => this._onDidChange.fire()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('launch')) {
				this._onDidChange.fire();
			}
			if (e.affectsConfiguration(AGENT_RUN_SHOW_IN_VOLT_SETTING)) {
				this.syncWatchSoon.schedule();
			}
		}));
		this._register(this.debugService.onDidChangeState(() => {
			this._onDidChange.fire();
			this.syncWatchSoon.schedule();
		}));
		this._register(this.debugService.onDidNewSession(session => {
			if (MOBILE_DEBUG_TYPES.has(session.configuration.type)) {
				void this.showBootedDevice();
			}
		}));
		this._register(this.orchestrator.onDidChange(() => this.syncWatchSoon.schedule()));
		if (this.devices) {
			// An agent started a device or an app on it with the device tools: show it beside that
			// agent's chat, in the window that has the chat (never beside whatever chat is on screen).
			this._register(this.devices.onDidAct(activity => {
				if (activity.by === 'agent' && activity.action && activity.sessionId && this.showsInVolt()) {
					this.showDevice(activity.key, activity.sessionId, true);
				}
			}));
		}
		this._register({
			dispose: () => {
				this.popup?.dispose();
				for (const run of this.runs.values()) {
					run.store.dispose();
				}
				this.runs.clear();
			}
		});
	}

	get debugging(): boolean {
		return this.debugService.state !== State.Inactive;
	}

	targetFor(sessionId: string | undefined): IAgentRunTarget | undefined {
		const meta = sessionId ? this.history.get(sessionId) : undefined;
		const project = (sessionId ? this.sessionContext.rootFor(sessionId) : undefined)
			?? (meta?.workspaceFolder ? uriFromStoredRoot(meta.workspaceFolder) : undefined)
			?? this.sessionContext.activeProject?.root
			?? this.workspaceContextService.getWorkspace().folders[0]?.uri;
		if (!project) {
			return undefined;
		}
		const cwd = meta?.worktreePath ? URI.file(meta.worktreePath) : project;
		return { project, cwd, sessionId };
	}

	//#region View

	async view(target: IAgentRunTarget): Promise<IAgentRunView> {
		const runners = await this.runners(target);
		const choice = this.choice(target.project);
		const last = this.lastRunner(choice, runners);
		const runner = runners.find(candidate => candidate.key === choice.runner) ?? (last?.key === choice.runner ? last : undefined) ?? runners[0];
		// Debug configurations pick their device themselves (the Flutter extension's device item).
		const usesDevice = !!runner?.script && runner.script.devices.some(kind => kind !== 'browser');
		if (usesDevice) {
			this.mobileProjects.add(target.project.toString());
		} else {
			this.mobileProjects.delete(target.project.toString());
		}
		const device = usesDevice && runner.script ? this.deviceChoice(choice.device, runner.script) : undefined;
		return { target, runner, runners, usesDevice, device, run: this.publicRun(this.currentRun(target.project)), live: this.projectRuns(target.project).filter(run => !run.ended).reverse().map(run => this.publicRun(run)!), last };
	}

	private lastRunner(choice: IChoice, runners: readonly IAgentRunner[]): IAgentRunner | undefined {
		const ran = choice.ran;
		if (!ran) {
			return undefined;
		}
		const known = runners.find(candidate => candidate.key === ran.key);
		// An execution the user removed is gone; a script of the project runs from what was kept of it.
		return known ?? (ran.script && !ran.key.startsWith(CUSTOM_RUNNER_PREFIX) ? scriptRunner(ran.script) : undefined);
	}

	private async runners(target: IAgentRunTarget): Promise<IAgentRunner[]> {
		// The user's own executions, then the project's; the agent's one-off commands are never the default.
		const scripts = [...this.customScripts(target.project).map(customRunScript), ...await this.scripts(target.cwd)];
		const runners: IAgentRunner[] = scripts.map(scriptRunner);
		const configManager = this.debugService.getConfigurationManager();
		const configs = configManager.getAllConfigurations();
		// The chat's project's launch.json; every folder's when none is the project.
		const own = configs.filter(config => config.launch.workspace && isEqual(config.launch.workspace.uri, target.project));
		for (const config of own.length ? own : configs) {
			if (config.presentation?.hidden) {
				continue;
			}
			runners.push({ key: `launch:${config.launch.uri.toString()}#${config.name}`, label: config.name, description: localize('agentRun.launchJson', "launch.json"), launch: config.launch });
		}
		const adapters = this.debugService.getAdapterManager();
		for (const recent of configManager.getRecentDynamicConfigurations()) {
			runners.push({ key: `dynamic:${recent.type}#${recent.name}`, label: recent.name, description: adapters.getDebuggerLabel(recent.type) ?? recent.type, dynamicType: recent.type });
		}
		runners.push(...this.agentCommands(target.project).map(command => scriptRunner(agentCommandScript(command))));
		return runners;
	}

	private scripts(cwd: URI): Promise<IAgentRunScript[]> {
		const key = cwd.toString();
		let cached = this.scriptCache.get(key);
		if (!cached) {
			cached = this.readScripts(cwd);
			this.scriptCache.set(key, cached);
		}
		return cached;
	}

	private async readScripts(cwd: URI): Promise<IAgentRunScript[]> {
		try {
			const stat = await this.fileService.resolve(cwd);
			const names = new Set((stat.children ?? []).map(child => child.name));
			const read = async (name: string) => names.has(name) ? (await this.fileService.readFile(joinPath(cwd, name))).value.toString() : undefined;
			const [packageJson, pubspec] = await Promise.all([read('package.json'), read('pubspec.yaml')]);
			return detectRunScripts({ names, packageJson, pubspec, platform: isMacintosh ? 'mac' : isWindows ? 'windows' : 'linux' });
		} catch {
			return [];
		}
	}

	private deviceChoice(key: string | undefined, script: IAgentRunScript): IAgentRunDeviceChoice | undefined {
		if (!key) {
			return undefined;
		}
		if (key === 'browser' || key === 'desktop') {
			return script.devices.includes(key) ? this.fixedChoice(key) : undefined;
		}
		const target = this.devices?.find(key);
		if (target && script.devices.includes(target.device.platform)) {
			return { key, kind: target.device.platform, label: target.device.name };
		}
		// Not listed yet (the device list loads lazily): keep the pick, named from its key.
		if (!target && this.devices && !this.devices.cached().length) {
			const platform = key.split('/')[1];
			if (platform === 'ios' || platform === 'android') {
				return { key, kind: platform, label: key.split('/').slice(2).join('/') };
			}
		}
		return undefined;
	}

	private fixedChoice(kind: 'browser' | 'desktop'): IAgentRunDeviceChoice {
		return kind === 'browser'
			? { key: 'browser', kind, label: localize('agentRun.voltBrowser', "Volt Browser") }
			: { key: 'desktop', kind, label: desktopName() };
	}

	private choice(project: URI): IChoice {
		return this.readChoices()[project.toString()] ?? {};
	}

	private setChoice(project: URI, change: IChoice): void {
		const all = this.readChoices();
		all[project.toString()] = { ...all[project.toString()], ...change };
		this.storageService.store(CHOICES_KEY, JSON.stringify(all), StorageScope.PROFILE, StorageTarget.USER);
		this._onDidChange.fire();
	}

	private readChoices(): Record<string, IChoice> {
		try {
			const parsed: unknown = JSON.parse(this.storageService.get(CHOICES_KEY, StorageScope.PROFILE, '{}'));
			return parsed && typeof parsed === 'object' ? parsed as Record<string, IChoice> : {};
		} catch {
			return {};
		}
	}

	//#endregion

	//#region Start

	async start(target: IAgentRunTarget): Promise<void> {
		const view = await this.view(target);
		if (!view.runner) {
			return this.pickRunner(target);
		}
		return this.startRunner(target, view.runner, view.device);
	}

	/** I.6: scripts, tasks or launch configurations a sandboxed agent changed are shown before Run starts any of them. */
	private reviewed(target: IAgentRunTarget): Promise<boolean> {
		return reviewBuildEntries(this.dialogService, this.stdio, [target.project.fsPath, target.cwd.fsPath], 'run');
	}

	private async startRunner(target: IAgentRunTarget, runner: IAgentRunner, device: IAgentRunDeviceChoice | undefined): Promise<void> {
		if (!await this.reviewed(target) || runner.script?.sandboxed && !await this.confirmOutsideSandbox(runner.script)) {
			return;
		}
		this.setChoice(target.project, { runner: runner.key, ran: { key: runner.key, script: runner.script } });
		if (runner.script) {
			return this.startScript(target, runner.script, device);
		}
		const configManager = this.debugService.getConfigurationManager();
		if (runner.launch) {
			await configManager.selectConfiguration(runner.launch, runner.label);
			await this.debugService.startDebugging(runner.launch, undefined, { startedByUser: true });
			return;
		}
		if (runner.dynamicType) {
			await configManager.selectConfiguration(undefined, runner.label, undefined, { type: runner.dynamicType });
			const { launch, getConfig } = configManager.selectedConfiguration;
			const config = await getConfig();
			if (config) {
				await this.debugService.startDebugging(launch, config, { startedByUser: true });
			}
		}
	}

	/** A command a sandboxed agent wrote would run with the user's full access: show all of it and ask. */
	private async confirmOutsideSandbox(script: IAgentRunScript): Promise<boolean> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('agentRun.sandboxedCommand', "Run the agent's command outside the sandbox?"),
			detail: localize('agentRun.sandboxedCommandDetail', "An agent in Volt's sandbox wrote this command. It runs in your terminal with your full access:\n\n{0}", script.command),
			primaryButton: localize({ key: 'agentRun.runCommand', comment: ['&& denotes a mnemonic'] }, "&&Run"),
		});
		return confirmed;
	}

	private async startScript(target: IAgentRunTarget, script: IAgentRunScript, picked: IAgentRunDeviceChoice | undefined): Promise<void> {
		let device: IAgentRunDevice | undefined;
		if (script.devices.length) {
			let choice = picked;
			if (!choice && script.devices[0] === 'browser') {
				choice = this.fixedChoice('browser');
			}
			if (!choice) {
				// Like Flutter's "No Device": pick one first.
				choice = await this.pickDevice(target, script);
				if (!choice) {
					return;
				}
			}
			device = await this.prepareDevice(choice, target.sessionId);
			if (!device) {
				return;
			}
		}
		// The same script again replaces its run; another one runs beside it (a build next to the dev server).
		const key = runKey(target.project, script.id);
		const previous = this.runs.get(key);
		const command = runCommandFor(script, device);
		const cwd = runFolder(target.cwd, script.cwd);
		// The last run's terminal runs it again once its command is over (in the same folder); a live one is stopped first.
		let terminal: ITerminalInstance;
		if (previous && previous.ended && !previous.terminal.isDisposed && isEqual(previous.cwd, cwd)) {
			previous.store.dispose();
			terminal = previous.terminal;
			this.runs.delete(key);
		} else {
			if (previous) {
				this.stopState(previous);
			}
			terminal = await this.terminalService.createTerminal({
				cwd,
				config: { name: localize('agentRun.terminalName', "Run: {0}", script.label), icon: Codicon.play },
			});
		}
		const state: IRunState = { project: target.project, label: script.label, script, device, terminal, cwd, url: undefined, ended: false, target, store: new DisposableStore() };
		this.runs.set(key, state);
		this.watchRun(state, runOpensBrowser(script, device));
		this.terminalService.setActiveInstance(terminal);
		if (this.configurationService.getValue<boolean>(AGENT_TERMINAL_OPEN_ON_START_SETTING) === true) {
			void this.terminalService.revealTerminal(terminal, true);
		}
		// A new terminal's shell may still be running its startup files, which would eat the first keys.
		void runWhenShellReady(terminal, command, this.configurationService);
		this._onDidChange.fire();
		this.syncWatchSoon.schedule();
	}

	private watchRun(state: IRunState, opensBrowser: boolean): void {
		const { terminal, store } = state;
		store.add(terminal.onDisposed(() => {
			this.deleteRun(state);
			store.dispose();
			this._onDidChange.fire();
			this.syncWatchSoon.schedule();
		}));
		// Shell integration says when the command is over; without it the run lasts as long as its terminal.
		const watchCommands = (detection: ICommandDetectionCapability) => store.add(detection.onCommandFinished(command => {
			if (!state.ended) {
				state.ended = true;
				this.reportEnd(state, command.exitCode);
				this._onDidChange.fire();
				this.syncWatchSoon.schedule();
			}
		}));
		const detection = terminal.capabilities.get(TerminalCapability.CommandDetection);
		if (detection) {
			watchCommands(detection);
		} else {
			store.add(terminal.capabilities.onDidAddCapability(e => {
				if (e.id === TerminalCapability.CommandDetection) {
					watchCommands(e.capability as ICommandDetectionCapability);
				}
			}));
		}
		if (!opensBrowser) {
			return;
		}
		let buffer = '';
		store.add(terminal.onData(data => {
			if (state.url || state.ended) {
				return;
			}
			buffer = (buffer + data).slice(-8000);
			const url = findLocalUrl(removeAnsiEscapeCodes(buffer));
			if (url) {
				state.url = url;
				if (this.showsInVolt()) {
					void this.commandService.executeCommand(OPEN_BROWSER_COMMAND_ID, url);
				}
				this._onDidChange.fire();
			}
		}));
	}

	/** The terminal runs out of sight: say how a script ended, with its output one click away. */
	private reportEnd(state: IRunState, exitCode: number | undefined): void {
		// On screen it speaks for itself; Ctrl+C (130) was the user.
		if (state.terminal.domElement?.getClientRects().length || exitCode === 130) {
			return;
		}
		this.notificationService.prompt(
			exitCode ? Severity.Error : Severity.Info,
			exitCode ? localize('agentRun.exited', "{0} exited with code {1}.", state.label, exitCode) : localize('agentRun.finished', "{0} finished.", state.label),
			[{ label: localize('agentRun.showOutput', "Show Output"), run: () => this.showOutput(this.publicRun(state)!) }],
		);
	}

	/** Boots a simulator or emulator inside Volt (its screen comes up in the device panel) and says how the runner names it. */
	private async prepareDevice(choice: IAgentRunDeviceChoice, sessionId: string | undefined): Promise<IAgentRunDevice | undefined> {
		if (choice.kind === 'browser') {
			return { kind: 'browser', name: choice.label };
		}
		if (choice.kind === 'desktop') {
			return { kind: 'desktop', id: isMacintosh ? 'macos' : isWindows ? 'windows' : isLinux ? 'linux' : undefined, name: choice.label };
		}
		const devices = this.devices;
		if (!devices) {
			return undefined;
		}
		let target = devices.find(choice.key);
		if (!target) {
			await devices.list(true);
			target = devices.find(choice.key);
		}
		if (!target) {
			this.notificationService.warn(localize('agentRun.deviceGone', "{0} is no longer available. Pick another device.", choice.label));
			return undefined;
		}
		this.showDevice(choice.key, sessionId);
		if (target.device.state !== 'booted') {
			const found = target;
			const state = await this.progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('agentRun.booting', "Starting {0}", found.device.name),
			}, () => devices.boot(found, DEVICE_BOOT_MS));
			if (state !== 'booted') {
				this.notificationService.warn(localize('agentRun.bootSlow', "{0} is still starting. Run again once it is up.", found.device.name));
				return undefined;
			}
			await devices.list(true);
			target = devices.find(choice.key) ?? found;
		}
		return { kind: target.device.platform, id: runnerDeviceId(target.device), name: target.device.name };
	}

	//#endregion

	//#region Pickers

	async pickRunner(target: IAgentRunTarget): Promise<void> {
		this.popup?.dispose();
		const steps = this.instantiationService.createInstance(AgentRunSteps, {
			name: basename(target.project),
			scripts: () => (this.scriptGroupCache.get(target.cwd.toString()) ?? []).flatMap(group => group.packages.flatMap(pkg => pkg.scripts.map(script => ({ name: script.name, folder: pkg.dir, command: script.command, detail: script.detail })))),
			ready: () => this.scriptGroupReads.get(target.cwd.toString()) ?? Promise.resolve(),
			folderExists: folder => this.fileService.stat(runFolder(target.cwd, folder)).then(stat => stat.isDirectory, () => false),
			modelRef: () => this.writerModel(target.sessionId),
			save: script => this.saveCustomScript(target.project, script),
			run: script => this.startRunner(target, scriptRunner(customRunScript(script)), undefined),
			back: () => void this.pickRunner(target),
		});
		const popup = this.popup = this.instantiationService.createInstance(AgentRunPopup, {
			target,
			name: basename(target.project),
			onDidChange: this.onDidChange,
			entries: () => this.popupEntries(target),
			refresh: () => [
				this.readScriptGroups(target.cwd),
				// Waits for the extensions at startup, so the rows do not wait for it.
				this.debugService.getConfigurationManager().getDynamicProviders().then(providers => { this.debugProviders = providers; }),
			],
			add: editing => void steps.add(editing),
			generate: () => void steps.generate(),
		});
		popup.show();
	}

	/** The model that writes a command: the chat's, the last one used, the default one, else an agent that is set up. */
	private writerModel(sessionId: string | undefined): string | undefined {
		const catalog = this.runtime.listCatalog();
		return resolveRunModelRef({
			chat: sessionId ? this.orchestrator.getThread(sessionId)?.modelRef : undefined,
			lastUsed: this.runtime.getActiveCatalogRef(),
		}, catalog)
			?? resolveRunModelRef({ explicit: this.configurationService.getValue<string>(AGENT_DEFAULT_MODEL_SETTING) || undefined }, catalog)
			?? catalog.find(item => item.enabled && item.kind === 'agent')?.ref;
	}

	private readScriptGroups(cwd: URI): Promise<void> {
		const key = cwd.toString();
		const read = readProjectScripts(this.instantiationService, cwd)
			.catch(() => this.scriptGroupCache.get(key) ?? [])
			.then(groups => { this.scriptGroupCache.set(key, groups); });
		// Known scripts are good enough while they are read again.
		if (!this.scriptGroupReads.has(key)) {
			this.scriptGroupReads.set(key, read);
		}
		return read;
	}

	/** The popup's rows: what runs now, the last run, the user's executions, then the project's scripts by tool. */
	private async popupEntries(target: IAgentRunTarget): Promise<readonly IRunPopupEntry[]> {
		const view = await this.view(target);
		const entries: IRunPopupEntry[] = [];
		const start = (runner: IAgentRunner) => () => this.startRunner(target, runner, runner.key === view.runner?.key ? view.device : undefined);
		const running = localize('agentRun.runningNow', "Running");
		for (const run of view.live) {
			entries.push({
				id: `live:${run.script.id}`, label: run.label, detail: run.script.command, meta: running, icon: Codicon.debugAlt, tone: 'live',
				run: () => this.showOutput(run),
				actions: [
					{ icon: Codicon.debugRestart, label: localize('agentRun.restart', "Restart"), run: () => void this.restart(run) },
					{ icon: Codicon.debugStop, label: localize('agentRun.stop', "Stop"), run: () => this.stop(run) },
				],
			});
		}
		if (this.debugging) {
			entries.push({ id: 'debugging', label: localize('agentRun.debugConsole', "Show the Debug Console"), meta: localize('agentRun.debugging', "Debugging"), icon: Codicon.debugAlt, tone: 'live', run: () => this.commandService.executeCommand('workbench.debug.action.toggleRepl') });
		}
		const last = view.last;
		if (last && !view.live.some(run => `script:${run.script.id}` === last.key)) {
			entries.push({ id: 'last', label: last.label, detail: last.script?.command ?? last.description, meta: localize('agentRun.lastRun', "Last run"), icon: Codicon.history, run: start(last), duplicate: true });
		}
		const custom = this.customScripts(target.project);
		if (custom.length) {
			entries.push({
				id: 'custom', label: localize('agentRun.myExecutions', "My Executions"), icon: Codicon.account, count: custom.length, open: true,
				children: custom.map(script => ({
					id: `custom:${script.id}`, label: script.name, detail: script.command, icon: Codicon.play, tone: 'run' as const,
					run: start(scriptRunner(customRunScript(script))),
					actions: [
						{ icon: Codicon.edit, label: localize('agentRun.editExecution', "Edit"), edit: script },
						{ icon: Codicon.trash, label: localize('agentRun.removeExecution', "Remove"), run: () => this.removeCustomScript(target.project, script.id) },
					],
				})),
			});
		}
		// The runners that pick a device (Flutter, Expo) or serve a plain page; package scripts are in their tool's group.
		for (const runner of view.runners) {
			if (runner.script && ['flutter', 'expo', 'react-native', 'static'].includes(runner.script.id)) {
				entries.push({ id: runner.key, label: runner.label, detail: runner.script.command, icon: Codicon.play, tone: 'run', run: start(runner) });
			}
		}
		const groups = this.scriptGroupCache.get(target.cwd.toString());
		if (!groups) {
			entries.push({ id: 'loading', label: localize('agentRun.findingScripts', "Finding the project's scripts"), icon: Codicon.loading, tone: 'quiet' });
		}
		for (const group of groups ?? []) {
			const own = (pkg: IProjectScriptPackage) => pkg.scripts.filter(script => !script.extra).length;
			const leaves = (pkg: IProjectScriptPackage): IRunPopupEntry[] => pkg.scripts.map(script => ({
				id: `script:${group.tool}:${pkg.label}:${script.name}`, label: script.name, detail: script.detail, source: pkg.label, icon: Codicon.play, tone: script.extra ? 'quiet' as const : 'run' as const,
				run: start(scriptRunner(projectRunScript(group, pkg, script))),
			}));
			entries.push({
				id: `tool:${group.tool}`, label: group.label, resource: group.packages[0].resource, count: group.packages.reduce((sum, pkg) => sum + own(pkg), 0),
				children: group.packages.length === 1 ? leaves(group.packages[0]) : group.packages.map((pkg, index) => ({
					id: `package:${group.tool}:${pkg.label}`, label: pkg.label, resource: pkg.resource, count: own(pkg), open: index === 0, children: leaves(pkg),
				})),
			});
		}
		const agentRan = view.runners.filter(runner => runner.key.startsWith(AGENT_RUNNER_PREFIX));
		if (agentRan.length) {
			entries.push({
				id: 'agent', label: localize('agentRun.ranByAgent', "Run by the Agent"), icon: Codicon.terminal, count: agentRan.length,
				children: agentRan.map(runner => ({
					id: runner.key, label: runner.script!.description || runner.label, detail: runner.script!.command, icon: Codicon.play, tone: 'run' as const, run: start(runner),
					actions: [{ icon: Codicon.close, label: localize('agentRun.forgetCommand', "Remove from This List"), run: () => this.forgetAgentCommand(target.project, runner.script!) }],
				})),
			});
		}
		const debug = this.debugEntries(target, view.runners, start);
		if (debug.length) {
			entries.push({ id: 'debug', label: localize('agentRun.debuggers', "Debuggers"), icon: Codicon.debugAlt, count: debug.length, children: debug });
		}
		entries.push({
			id: 'ask', label: localize('agentRun.askAgent', "Let Agent Debug and Run the App"), detail: localize('agentRun.askAgentShort', "Finds how it runs, starts it, fixes what stops it"),
			icon: Codicon.robot, run: () => this.askAgent(target),
		});
		return entries;
	}

	/** launch.json configurations, recent debugger configurations, and what the debuggers offer. */
	private debugEntries(target: IAgentRunTarget, runners: readonly IAgentRunner[], start: (runner: IAgentRunner) => () => Promise<void>): IRunPopupEntry[] {
		const entries: IRunPopupEntry[] = runners.filter(runner => runner.launch || runner.dynamicType)
			.map(runner => ({ id: runner.key, label: runner.label, detail: runner.description, icon: Codicon.debugAlt, run: start(runner) }));
		if (!this.debugService.getAdapterManager().hasEnabledDebuggers()) {
			return entries;
		}
		const configManager = this.debugService.getConfigurationManager();
		for (const provider of this.debugProviders) {
			entries.push({
				id: `provider:${provider.type}`, label: provider.label, detail: localize('agentRun.moreConfigs', "Pick a configuration"), icon: Codicon.folder,
				run: async () => {
					const pick = await provider.pick();
					if (!pick || !await this.reviewed(target)) {
						return;
					}
					await configManager.selectConfiguration(pick.launch, pick.config.name, pick.config, { type: provider.type });
					this.setChoice(target.project, { runner: `dynamic:${provider.type}#${pick.config.name}` });
					await this.debugService.startDebugging(pick.launch, pick.config, { startedByUser: true });
				},
			});
		}
		const launch = configManager.getLaunches().find(candidate => !candidate.hidden && candidate.workspace && isEqual(candidate.workspace.uri, target.project))
			?? configManager.getLaunches().find(candidate => !candidate.hidden);
		if (launch) {
			entries.push({
				id: 'addConfiguration', label: localize('agentRun.addConfiguration', "Add Configuration"), detail: localize('agentRun.addConfigurationDesc', "Write a launch.json entry"), icon: Codicon.add,
				run: () => this.commandService.executeCommand('debug.addConfiguration', launch.uri.toString()),
			});
		}
		return entries;
	}

	private customScripts(project: URI): readonly ICustomRunScript[] {
		return this.readCustomScripts()[project.toString()] ?? [];
	}

	private readCustomScripts(): Record<string, readonly ICustomRunScript[]> {
		try {
			const parsed: unknown = JSON.parse(this.storageService.get(CUSTOM_SCRIPTS_KEY, StorageScope.PROFILE, '{}'));
			return parsed && typeof parsed === 'object' ? parsed as Record<string, readonly ICustomRunScript[]> : {};
		} catch {
			return {};
		}
	}

	private storeCustomScripts(project: URI, scripts: readonly ICustomRunScript[]): void {
		this.storageService.store(CUSTOM_SCRIPTS_KEY, JSON.stringify({ ...this.readCustomScripts(), [project.toString()]: scripts }), StorageScope.PROFILE, StorageTarget.USER);
		this._onDidChange.fire();
	}

	private saveCustomScript(project: URI, script: ICustomRunScript): void {
		const scripts = this.customScripts(project);
		this.storeCustomScripts(project, scripts.some(other => other.id === script.id) ? scripts.map(other => other.id === script.id ? script : other) : [...scripts, script]);
	}

	private removeCustomScript(project: URI, id: string): void {
		this.storeCustomScripts(project, this.customScripts(project).filter(script => script.id !== id));
	}

	async pickDevice(target: IAgentRunTarget, forScript?: IAgentRunScript): Promise<IAgentRunDeviceChoice | undefined> {
		const script = forScript ?? (await this.view(target)).runner?.script;
		if (!script) {
			return undefined;
		}
		const kinds = new Set(script.devices);
		const available: DevicePick[] = [];
		const offline: DevicePick[] = [];
		const lists = this.devices ? await this.devices.list(true) : [];
		for (const entry of lists) {
			for (const device of entry.devices) {
				if (!kinds.has(device.platform) || device.kind === 'physical' && device.state !== 'booted') {
					continue;
				}
				const key = this.devices!.keyOf({ host: entry.host, device });
				const choice: IAgentRunDeviceChoice = { key, kind: device.platform, label: device.name };
				const where = entry.host.id === 'local' ? '' : `${RUN_DESCRIPTION_SEPARATOR}${entry.host.label}`;
				if (device.state === 'booted') {
					available.push({ label: `$(${Codicon.deviceMobile.id}) ${device.name}`, description: `${deviceKindLabel(device)}${where}`, choice });
				} else if (device.state === 'shutdown') {
					offline.push({ label: `$(${Codicon.play.id}) ${localize('agentRun.startDevice', "Start {0}", device.name)}`, description: `${deviceKindLabel(device)}${where}`, choice, offline: { host: entry.host, device } });
				}
			}
		}
		if (kinds.has('browser')) {
			available.push({ label: `$(${Codicon.globe.id}) ${localize('agentRun.voltBrowser', "Volt Browser")}`, description: localize('agentRun.web', "web"), choice: this.fixedChoice('browser') });
		}
		if (kinds.has('desktop')) {
			available.push({ label: `$(${Codicon.deviceDesktop.id}) ${desktopName()}`, description: localize('agentRun.desktop', "desktop"), choice: this.fixedChoice('desktop') });
		}
		const items: Array<DevicePick | IQuickPickSeparator> = [];
		if (available.length) {
			items.push({ type: 'separator', label: localize('agentRun.availableDevices', "Available Devices") }, ...available);
		}
		if (offline.length) {
			items.push({ type: 'separator', label: localize('agentRun.offlineEmulators', "Offline Emulators") }, ...offline);
		}
		if (!items.length) {
			this.notificationService.info(localize('agentRun.noDevices', "No simulators or emulators found. Install Xcode's iOS Simulator or Android Studio's emulator, or ask the agent to set one up."));
			return undefined;
		}
		const current = this.choice(target.project).device;
		const picked = await this.quickInputService.pick(items, {
			placeHolder: localize('agentRun.pickDevice', "Select a device to use"),
			matchOnDescription: true,
			activeItem: items.find((item): item is DevicePick => item.type !== 'separator' && (item as DevicePick).choice.key === current),
		});
		if (!picked) {
			return undefined;
		}
		this.setChoice(target.project, { device: picked.choice.key });
		if (picked.offline) {
			// Starts now, inside Volt, while the run gets ready.
			this.showDevice(picked.choice.key, target.sessionId);
		}
		return picked.choice;
	}

	async pickChatDevice(sessionId: string, platforms?: readonly RunDevicePlatform[]): Promise<string | undefined> {
		const devices = this.devices;
		if (!devices) {
			return undefined;
		}
		// The agent's device tools wait for this pick instead of guessing.
		const done = devices.beginPick(sessionId);
		let picked: IDeviceTarget | undefined;
		try {
			const kinds = new Set<RunDevicePlatform>(platforms?.length ? platforms : ['ios', 'android']);
			const quickPick = this.quickInputService.createQuickPick<ChatDevicePick>({ useSeparators: true });
			quickPick.placeholder = kinds.size === 1
				? localize('agentRun.pickChatDeviceFor', "Select the {0} device to run on", kinds.has('ios') ? 'iOS' : 'Android')
				: localize('agentRun.pickChatDevice', "Select a device to run on");
			quickPick.matchOnDescription = true;
			quickPick.busy = true;
			const chosen = devices.chatDevices(sessionId);
			const render = (lists: readonly IHostDevices[]) => {
				const running: ChatDevicePick[] = [];
				const offline: ChatDevicePick[] = [];
				for (const entry of lists) {
					for (const device of entry.devices) {
						if (!kinds.has(device.platform) || device.kind === 'physical' && device.state !== 'booted') {
							continue;
						}
						const target = { host: entry.host, device };
						const key = devices.keyOf(target);
						const where = entry.host.id === 'local' ? '' : `${RUN_DESCRIPTION_SEPARATOR}${entry.host.label}`;
						const mine = chosen.includes(key) ? `${RUN_DESCRIPTION_SEPARATOR}${localize('agentRun.thisChat', "this chat")}` : '';
						if (device.state === 'booted' || device.state === 'booting') {
							running.push({ label: `$(${Codicon.deviceMobile.id}) ${device.name}`, description: `${deviceKindLabel(device)}${where}${mine}`, target });
						} else if (device.state === 'shutdown') {
							offline.push({ label: `$(${Codicon.play.id}) ${device.name}`, description: `${deviceKindLabel(device)}${where}`, target });
						}
					}
				}
				const items: Array<ChatDevicePick | IQuickPickSeparator> = [];
				if (running.length) {
					items.push({ type: 'separator', label: localize('agentRun.runningDevices', "Running") }, ...running);
				}
				if (offline.length) {
					items.push({ type: 'separator', label: kinds.has('ios') && !kinds.has('android') ? localize('agentRun.simulators', "Simulators") : kinds.has('android') && !kinds.has('ios') ? localize('agentRun.emulators', "Emulators") : localize('agentRun.simulatorsAndEmulators', "Simulators and Emulators") }, ...offline);
				}
				items.push({ type: 'separator' }, { label: `$(${Codicon.robot.id}) ${localize('agentRun.agentChooses', "Let the Agent Choose")}`, alwaysShow: true });
				quickPick.items = items;
				const current = [...running, ...offline].find(item => item.target && chosen.includes(devices.keyOf(item.target)));
				quickPick.activeItems = [current ?? running[0] ?? offline[0]].filter((item): item is ChatDevicePick => !!item);
			};
			render(devices.cached());
			const accepted = new Promise<ChatDevicePick | undefined>(resolve => {
				const store = new DisposableStore();
				store.add(quickPick.onDidAccept(() => resolve(quickPick.selectedItems[0] ?? quickPick.activeItems[0])));
				store.add(quickPick.onDidHide(() => {
					resolve(undefined);
					store.dispose();
					quickPick.dispose();
				}));
			});
			quickPick.show();
			void devices.list(true).then(lists => {
				render(lists);
				quickPick.busy = false;
			}, () => quickPick.busy = false);
			const item = await accepted;
			quickPick.hide();
			picked = item?.target;
			if (picked) {
				await this.openChatDevice(sessionId, picked);
			}
		} finally {
			done(picked ? devices.keyOf(picked) : undefined);
		}
		return picked ? devices.keyOf(picked) : undefined;
	}

	/** The chat's device: started headless, shown beside the chat at once, ready before the agent gets it. */
	private async openChatDevice(sessionId: string, target: IDeviceTarget): Promise<void> {
		const devices = this.devices!;
		const key = devices.keyOf(target);
		devices.attachToChat(sessionId, key);
		if (target.device.state !== 'booted' && target.device.kind !== 'physical') {
			try {
				await devices.boot(target, DEVICE_BOOT_MS, { waitUntilReady: false });
			} catch (err) {
				this.notificationService.warn(localize('agentRun.bootFailed', "Could not start {0}: {1}", target.device.name, err instanceof Error ? err.message : String(err)));
				return;
			}
		}
		this.showDevice(key, sessionId);
		if (target.device.state !== 'booted' && target.device.kind !== 'physical') {
			// Its screen streams the boot beside the chat; the agent's tools get it once it is up.
			await devices.boot(target, AGENT_PICK_BOOT_MS).catch(() => undefined);
			await devices.list(true).catch(() => undefined);
		}
	}

	//#endregion

	//#region Agent

	private agentCommands(project: URI): IAgentRanCommand[] {
		return visibleAgentCommands(this.readAgentCommands()[project.toString()] ?? []);
	}

	private readAgentCommands(): Record<string, IAgentRanCommand[]> {
		try {
			const parsed: unknown = JSON.parse(this.storageService.get(AGENT_COMMANDS_KEY, StorageScope.PROFILE, '{}'));
			return parsed && typeof parsed === 'object' ? parsed as Record<string, IAgentRanCommand[]> : {};
		} catch {
			return {};
		}
	}

	private updateAgentCommands(project: URI, change: (list: readonly IAgentRanCommand[]) => readonly IAgentRanCommand[]): void {
		const all = this.readAgentCommands();
		const key = project.toString();
		const before = all[key] ?? [];
		const after = change(before);
		if (after === before) {
			return;
		}
		all[key] = [...after];
		this.storageService.store(AGENT_COMMANDS_KEY, JSON.stringify(all), StorageScope.PROFILE, StorageTarget.MACHINE);
		this._onDidChange.fire();
	}

	/** The commands a chat's agent started in terminals, kept for its project (a failed one is dropped). */
	private recordAgentCommands(chatId: string): void {
		const terminals = this.agentTerminals?.list(chatId).filter(info => {
			const seen = `${info.status}:${info.urls.length > 0}`;
			if (info.kind !== 'terminal' || this.recordedTerminals.get(info.id) === seen) {
				return false;
			}
			this.recordedTerminals.set(info.id, seen);
			return true;
		});
		if (!terminals?.length) {
			return;
		}
		const target = this.targetFor(chatId);
		if (!target) {
			return;
		}
		let sandboxed = false;
		try {
			sandboxed = !!this.runtime.chatExec(chatId, 'terminal').sandbox;
		} catch {
			// A chat the runtime no longer knows: its terminals ran as the user.
		}
		this.updateAgentCommands(target.project, list => {
			for (const info of terminals) {
				const cwd = checkoutRelative(target.cwd, info.cwd);
				const entry: IAgentRanCommand = { command: info.command, title: info.label, at: info.startedAt, ...(cwd ? { cwd } : {}), ...(info.urls.length ? { web: true } : {}), ...(sandboxed ? { sandboxed } : {}) };
				list = info.status === 'failed' ? forgetAgentCommand(list, entry) : rememberAgentCommand(list, entry);
			}
			return list;
		});
	}

	private forgetAgentCommand(project: URI, script: IAgentRunScript): void {
		this.updateAgentCommands(project, list => forgetAgentCommand(list, { command: script.command, cwd: script.cwd, at: Date.now() }));
	}

	async askAgent(target: IAgentRunTarget): Promise<void> {
		const sessionId = target.sessionId ?? this.workspaceService.active?.sessionId;
		if (!sessionId) {
			this.notificationService.info(localize('agentRun.noChat', "Open a chat to let the agent run the project."));
			return;
		}
		const view = await this.view(target);
		const text = agentRunPrompt({
			folder: target.cwd.fsPath,
			device: view.usesDevice ? view.device?.label : undefined,
			runners: view.runners.map(runner => runner.script ? runner.script.command : runner.label),
		});
		// The chat shows a chip for the button, not the prompt; its hover has the prompt.
		const label = localize('agentRun.chip', "Debug and Run the App");
		const display = { text: label, mentions: [{ kind: 'action', label, value: text }] };
		const modelRef = resolveRunModelRef({
			chat: this.orchestrator.getThread(sessionId)?.modelRef,
			lastUsed: this.runtime.getActiveCatalogRef(),
		}, this.runtime.listCatalog());
		try {
			await this.orchestrator.submit(sessionId, { text, display, ...(modelRef ? { modelRef } : {}) }, 'auto');
		} catch (err) {
			this.notificationService.error(localize('agentRun.askFailed', "Could not ask the agent: {0}", err instanceof Error ? err.message : String(err)));
		}
	}

	//#endregion

	//#region Runs

	activeRun(project?: URI): IAgentActiveRun | undefined {
		const own = project ? this.currentRun(project) : undefined;
		if (own && !own.ended) {
			return this.publicRun(own);
		}
		const live = [...this.runs.values()].filter(run => !run.ended);
		return this.publicRun(live[live.length - 1]);
	}

	stop(run: IAgentActiveRun): void {
		const state = this.runs.get(runKey(run.project, run.script.id));
		if (state) {
			this.stopState(state);
		}
	}

	async restart(run: IAgentActiveRun): Promise<void> {
		const state = this.runs.get(runKey(run.project, run.script.id));
		if (!state) {
			return;
		}
		const target = state.target;
		const choice = this.choice(target.project).device;
		this.stopState(state);
		await this.startScript(target, state.script, choice ? this.deviceChoice(choice, state.script) : undefined);
	}

	hotReload(run: IAgentActiveRun, restart: boolean): void {
		void run.terminal.sendText(restart ? 'R' : 'r', false);
	}

	showOutput(run: IAgentActiveRun): void {
		this.terminalService.setActiveInstance(run.terminal);
		void this.terminalService.revealTerminal(run.terminal);
	}

	private stopState(state: IRunState): void {
		this.deleteRun(state);
		state.store.dispose();
		state.terminal.dispose();
		this._onDidChange.fire();
		this.syncWatchSoon.schedule();
	}

	private deleteRun(state: IRunState): void {
		const key = runKey(state.project, state.script.id);
		if (this.runs.get(key) === state) {
			this.runs.delete(key);
		}
	}

	private projectRuns(project: URI): IRunState[] {
		return [...this.runs.values()].filter(run => isEqual(run.project, project));
	}

	/** The project's latest live run, else its latest finished one. */
	private currentRun(project: URI): IRunState | undefined {
		const runs = this.projectRuns(project);
		return runs.filter(run => !run.ended).pop() ?? runs.pop();
	}

	private publicRun(state: IRunState | undefined): IAgentActiveRun | undefined {
		return state && { project: state.project, label: state.label, script: state.script, device: state.device, terminal: state.terminal, url: state.url, ended: state.ended };
	}

	//#endregion

	//#region Devices inside Volt

	private showsInVolt(): boolean {
		return this.configurationService.getValue<boolean>(AGENT_RUN_SHOW_IN_VOLT_SETTING) !== false;
	}

	/**
	 * Beside `sessionId`'s chat (a background tab when another chat is on screen); without one,
	 * beside the chat on screen. `onlyIfHere`: nothing when this window does not have the chat
	 * (another window, another project, shows it).
	 */
	private showDevice(key: string, sessionId?: string, onlyIfHere = false): void {
		void this.commandService.executeCommand(OPEN_DEVICE_PREVIEW_COMMAND_ID, key, sessionId, onlyIfHere ? { onlyIfHere } : undefined);
	}

	/** Booted by no Volt chat yet (a shell started it), or by `sessionId` itself. */
	private unclaimedOrOwn(key: string, sessionId: string | undefined): boolean {
		const users = this.devices?.chatsUsing(key) ?? [];
		return !users.length || (!!sessionId && users.includes(sessionId));
	}

	/** A mobile debug session began: show the device it runs on (the picked one, else the first booted). */
	private async showBootedDevice(): Promise<void> {
		if (!this.devices || !this.showsInVolt()) {
			return;
		}
		const sessionId = this.workspaceService.active?.sessionId;
		const lists = await this.devices.list(true);
		for (const entry of lists) {
			for (const device of entry.devices) {
				const key = this.devices.keyOf({ host: entry.host, device });
				if (device.state === 'booted' && device.kind !== 'physical' && this.unclaimedOrOwn(key, sessionId)) {
					this.showDevice(key, sessionId);
					return;
				}
			}
		}
	}

	/**
	 * While a run, a debug session, or an agent turn in a mobile project may start a simulator or
	 * emulator from a shell (`flutter emulators --launch`, `xcrun simctl boot`), read the booted
	 * devices now and then and show a newly booted one in the device panel.
	 */
	private syncDeviceWatch(): void {
		const devices = this.devices;
		const active = !!devices && this.showsInVolt() && (
			[...this.runs.values()].some(run => !run.ended)
			|| this.debugging
			|| this.agentWorksOnMobile()
		);
		if (!active) {
			this.deviceWatch.clear();
			this.watchedBooted = undefined;
			return;
		}
		if (this.deviceWatch.value) {
			return;
		}
		const store = new DisposableStore();
		const tick = async () => {
			const lists = await devices.list(true);
			const booted = new Set<string>();
			let localIos = false;
			for (const entry of lists) {
				for (const device of entry.devices) {
					if (device.state === 'booted' && device.kind !== 'physical') {
						booted.add(devices.keyOf({ host: entry.host, device }));
						localIos ||= !entry.host.ssh && device.platform === 'ios';
					}
				}
			}
			if (localIos) {
				// Expo and `flutter emulators --launch` open Simulator.app: Volt shows the simulator itself.
				devices.hideSimulatorApp();
			}
			const before = this.watchedBooted;
			this.watchedBooted = booted;
			if (!before) {
				return;
			}
			for (const key of before) {
				if (!booted.has(key)) {
					devices.releaseDevice(key);
				}
			}
			// A shell started it: it goes to this window's chat that runs or works on a mobile app,
			// unless a chat (here or in another window) already has it.
			const sessionId = this.watchSession();
			const fresh = [...booted].find(key => !before.has(key) && this.unclaimedOrOwn(key, sessionId));
			if (fresh) {
				this.showDevice(fresh, sessionId);
			}
		};
		void tick();
		const timer = store.add(new IntervalTimer());
		timer.cancelAndSet(() => void tick(), DEVICE_WATCH_MS, mainWindow);
		this.deviceWatch.value = store;
	}

	/** The chat a device booted from a shell belongs to: the live run's chat, else the agent working on screen. */
	private watchSession(): string | undefined {
		const live = [...this.runs.values()].filter(run => !run.ended && run.target.sessionId);
		return live[live.length - 1]?.target.sessionId ?? this.workspaceService.active?.sessionId;
	}

	private agentWorksOnMobile(): boolean {
		if (!this.mobileProjects.size) {
			return false;
		}
		const sessionId = this.workspaceService.active?.sessionId;
		if (!sessionId || !this.orchestrator.getThread(sessionId)?.active) {
			return false;
		}
		const project = this.targetFor(sessionId)?.project;
		return !!project && this.mobileProjects.has(project.toString());
	}

	//#endregion
}

function runKey(project: URI, scriptId: string): string {
	return `${project.toString()}\n${scriptId}`;
}

function scriptRunner(script: IAgentRunScript): IAgentRunner {
	return { key: `script:${script.id}`, label: script.label, description: script.description, script };
}

/** A script from the project's tools as a run: its command, in its manifest's folder. */
function projectRunScript(group: IProjectScriptGroup, pkg: IProjectScriptPackage, script: IProjectScript): IAgentRunScript {
	return {
		id: `project:${group.tool}:${pkg.label}:${script.name}`,
		label: script.name,
		description: pkg.label,
		stack: 'shell',
		devices: isWebScript(script.name, script.detail) ? ['browser'] : [],
		command: script.command,
		...(pkg.dir ? { cwd: pkg.dir } : {}),
	};
}

/** What `flutter run -d` and React Native take: the UDID, or the adb serial of a running emulator. */
function runnerDeviceId(device: IVoltDevice): string {
	return device.platform === 'android' ? device.serial ?? device.id : device.id;
}

/** "iOS 27.0 simulator", "Android emulator": the runtime already names the platform when there is one. */
function deviceKindLabel(device: IVoltDevice): string {
	if (device.platform === 'ios') {
		const runtime = device.runtime ?? 'iOS';
		return device.kind === 'physical' ? localize('agentRun.iosDevice', "{0} device", runtime) : localize('agentRun.iosSimulator', "{0} simulator", runtime);
	}
	return device.kind === 'physical' ? localize('agentRun.androidDevice', "Android device") : localize('agentRun.androidEmulator', "Android emulator");
}

/** A terminal's folder as the Run menu keeps it: relative to the chat's checkout, unset for its root, else absolute. */
function checkoutRelative(checkout: URI, cwd: string | undefined): string | undefined {
	if (!cwd) {
		return undefined;
	}
	const relative = relativePath(checkout, onSameHost(checkout, cwd));
	return relative === undefined || relative === '..' || relative.startsWith('../') ? cwd : relative || undefined;
}

/** The folder a runner runs in: the checkout, a folder inside it, or an absolute path on the checkout's host. */
function runFolder(checkout: URI, cwd: string | undefined): URI {
	if (!cwd) {
		return checkout;
	}
	return /^([a-zA-Z]:)?[\\/]/.test(cwd) ? onSameHost(checkout, cwd) : joinPath(checkout, cwd);
}

function onSameHost(checkout: URI, path: string): URI {
	return URI.file(path).with({ scheme: checkout.scheme, authority: checkout.authority });
}

function desktopName(): string {
	return isMacintosh ? 'macOS' : isWindows ? 'Windows' : 'Linux';
}

registerSingleton(IAgentRunService, AgentRunService, InstantiationType.Delayed);
