/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventHelper, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService, Verbosity } from '../../../../../platform/label/common/label.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltGitService } from '../../../../../platform/voltGit/common/voltGit.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { AgentRunOn, agentRunOnStorageKey, AgentWorktreeTarget, normalizeAgentRunOn } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { CLOUD_AUTO, cloudMachineStorageKey, normalizeCloudMachine } from '../../../../services/voltRuntime/common/cloud/cloudTasks.js';
import { canTakeAgent, cpuPressure, describeMachineLoad, IRelayMachine, memoryPressure } from '../../../../services/voltRuntime/common/relay/relayMachines.js';
import { IAgentCloudTasksService } from '../../../../services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { IVoltQuery, IVoltQueryCache } from '../../../../services/voltRuntime/browser/queryCache.js';
import { VOLT_RELAY_CONNECT_COMMAND_ID } from '../automations/automationHooks.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { ISCMRepository, ISCMService, ISCMViewService } from '../../../scm/common/scm.js';
import { IVoltProjectsService } from '../../../voltProjects/common/projects.js';
import { createThisMacIcon, createWorktreeIcon } from '../chrome/accessIcons.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { showAgentBranchMenu } from '../picker/agentBranchMenu.js';
import { onDisk } from '../review/agentScmRepository.js';
import { IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { IAgentCloudMachinesService, MachinePick, machinesMenuSection } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { cloudRunnerLabel, isEndedCloudRunner } from './agentLandingModel.js';
import { IMachineRunTarget, isMachineStarting, machineLabel, machineRunStorageKey, machineSendBlock, machineStateLabel, parseMachineRunTarget } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { showAgentProjectMenu } from './agentHomeWorkspaceActions.js';
import { landingWorkspaceName } from './agentLandingModel.js';

export interface IAgentBranchState {
	readonly name?: string;
	readonly detached?: string;
	readonly unborn?: boolean;
}

const THIS_MACHINE = isMacintosh ? localize('voltAgent.env.thisMac', "This Mac") : localize('voltAgent.env.thisPC', "This PC");

/**
 * The three dropdowns above a new agent's composer, as in Cursor: Project, Branch and
 * Environment. Each opens an anchored menu; the data and actions are VS Code's (recents, SCM
 * refs, git.checkout) with Volt's own git plumbing when the project is not an open SCM repo.
 */
export class AgentLandingChrome extends Disposable {

	readonly element: HTMLElement;

	private readonly projectButton: HTMLButtonElement;
	private readonly projectLabel: HTMLElement;
	private readonly branchButton: HTMLButtonElement;
	private readonly branchLabel: HTMLElement;
	private readonly envButton: HTMLButtonElement;
	private readonly envLabel: HTMLElement;
	private readonly envIcon: HTMLElement;
	private readonly repositoryWatch = this._register(new MutableDisposable());
	/** `unborn`: the branch has no commits yet, as right after `git init`. */
	private branch: { readonly name?: string; readonly detached?: string; readonly unborn?: boolean } = {};
	private repository: ISCMRepository | undefined;
	private runOn: AgentRunOn = 'same-branch';
	/** Cloud location: a runner's machine id, or `auto` (the relay picks the least loaded runner). */
	private cloudMachine = CLOUD_AUTO;
	/** In Worktree mode: the branch the new checkout uses. None means a fresh branch from the current one. */
	private worktreeTarget: AgentWorktreeTarget | undefined;
	private branchRequest = 0;
	/** The project whose branch `branch` is, by root. */
	private branchRoot: string | undefined;
	/** Last branch read per project root, so a chat switch shows its project's branch at once. */
	private readonly branchByRoot = new Map<string, IAgentBranchState>();
	private lastProjectState: string | undefined;

	private readonly _onDidChangeBranch = this._register(new Emitter<void>());
	/** The project's checked-out branch changed. */
	readonly onDidChangeBranch: Event<void> = this._onDidChangeBranch.event;

	private readonly _onDidChangeEnvironment = this._register(new Emitter<void>());
	/** Run on changed, or its cloud machine changed state. */
	readonly onDidChangeEnvironment: Event<void> = this._onDidChangeEnvironment.event;

	constructor(
		/** Loads a picked folder into this new chat. */
		private readonly openProject: (folder: URI) => Promise<void>,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IStorageService private readonly storageService: IStorageService,
		@ILabelService private readonly labelService: ILabelService,
		@INotificationService private readonly notificationService: INotificationService,
		@ISCMService private readonly scmService: ISCMService,
		@ISCMViewService private readonly scmViewService: ISCMViewService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IVoltProjectsService private readonly projects: IVoltProjectsService,
		@IVoltGitService private readonly gitService: IVoltGitService,
		@IAgentCloudTasksService private readonly cloud: IAgentCloudTasksService,
		@IVoltQueryCache private readonly cache: IVoltQueryCache,
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
	) {
		super();
		this.element = $('.volt-agent-landing-chrome');
		// A machine starting or changing state renames the pill ("AWS · t4g.medium · Booting").
		this._register(this.machines.onDidChange(() => {
			if (this.runOn === 'machine') {
				this.renderEnvironment();
			}
		}));

		this.projectButton = this.trigger();
		this.projectLabel = this.projectButton.querySelector<HTMLElement>('.label')!;
		this.branchButton = this.trigger();
		this.branchLabel = this.branchButton.querySelector<HTMLElement>('.label')!;
		this.envButton = this.trigger(Codicon.deviceDesktop);
		this.envLabel = this.envButton.querySelector<HTMLElement>('.label')!;
		this.envIcon = this.envButton.querySelector<HTMLElement>('.trigger-icon')!;
		// Named, so an embedding view can leave out the ones it decides (AgentEditor.setEmbeddedLayout).
		this.projectButton.classList.add('project');
		this.branchButton.classList.add('branch');
		this.envButton.classList.add('environment');

		this.onClick(this.projectButton, () => this.openProjectMenu());
		this.onClick(this.branchButton, () => this.openBranchMenu());
		this.onClick(this.envButton, () => this.openEnvironmentMenu());

		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.onProjectChanged()));
		this._register(this.workspaceContextService.onDidChangeWorkbenchState(() => this.onProjectChanged()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceName(() => this.renderProject()));
		this._register(this.sessionContext.onDidChangeActiveProject(() => this.onProjectChanged()));
		// A restoring window knows its active project's id before the project's record: until then the
		// root is the workspace folder's. The pills follow once the record is in.
		this._register(this.sessionContext.onDidChangeProjects(() => {
			if (this.projectRoot()?.toString() !== this.branchRoot) {
				this.onProjectChanged();
			}
		}));
		this._register(this.projects.onDidChange(() => {
			this.renderProject();
			// A clone just finished: its branch exists now.
			const root = this.projectRoot();
			const state = root ? this.projects.getByUri(root)?.state.kind : undefined;
			if (this.lastProjectState === 'cloning' && state !== 'cloning') {
				this.bindRepository();
				void this.refreshBranch();
			}
			this.lastProjectState = state;
		}));
		this._register(this.scmService.onDidAddRepository(() => this.bindRepository()));
		this._register(this.scmService.onDidRemoveRepository(() => this.bindRepository()));
		this._register(autorun(reader => {
			this.scmViewService.activeRepository.read(reader);
			this.bindRepository();
		}));
		this._register(addDisposableListener(getWindow(this.element), 'focus', () => {
			if (!this.repository) {
				void this.refreshBranch();
			}
		}));

		this.renderProject();
		this.renderEnvironment();
	}

	/** Like Cursor: plain text for project and branch, an icon only where it says something (the machine). */
	private trigger(icon?: ThemeIcon): HTMLButtonElement {
		const button = append(this.element, $('button.volt-agent-landing-pick')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');
		if (icon) {
			append(button, $('span.trigger-icon')).appendChild(renderIcon(icon));
		}
		append(button, $('span.label'));
		button.appendChild(renderIcon(Codicon.chevronDown)).classList.add('chevron');
		return button;
	}

	private onClick(button: HTMLButtonElement, open: () => void | Promise<void>): void {
		this._register(addDisposableListener(button, 'click', e => {
			EventHelper.stop(e, true);
			if (!button.disabled) {
				void open();
			}
		}));
	}

	/** The runner a Cloud run goes to: a machine id, or `auto`. */
	getCloudMachine(): string {
		return this.cloudMachine;
	}

	/** The composer's text and the draft chat, for the size the agent recommends and the launch's progress. */
	setDraftContext(context: { readonly prompt: () => string; readonly chatId: () => string }): void {
		this.draftContext = context;
	}

	private draftContext: { readonly prompt: () => string; readonly chatId: () => string } | undefined;

	/** Run on > Cloud Machines: the machine (or size to launch) the project's new chats go to. */
	getMachineTarget(): IMachineRunTarget | undefined {
		return this.runOn === 'machine' ? parseMachineRunTarget(this.storageService.get(machineRunStorageKey(this.sessionContext.activeProject?.id), StorageScope.APPLICATION)) : undefined;
	}

	/** Why Send waits: Run on is a machine that is still starting, or one that is gone. Never in a machine's own window. */
	machineSendBlock(): string | undefined {
		if (this.machines.windowMachineId) {
			return undefined;
		}
		const target = this.getMachineTarget();
		return machineSendBlock(target, target?.machineId ? this.machines.machine(target.machineId) : undefined);
	}

	/** The branch a new worktree should use, when Run on is Worktree and one was picked. */
	getWorktreeTarget(): AgentWorktreeTarget | undefined {
		return this.runOn === 'worktree' ? this.worktreeTarget : undefined;
	}

	/** A new chat starts from the current branch again. */
	resetWorktreeTarget(): void {
		if (this.worktreeTarget) {
			this.worktreeTarget = undefined;
			this.renderEnvironment();
		}
	}

	private onProjectChanged(): void {
		this.worktreeTarget = undefined;
		this.renderProject();
		this.takeProjectBranch();
		this.renderEnvironment();
		this.bindRepository();
	}

	/**
	 * The branch moves with the project in the same task: the one last read for it, else none yet.
	 * Reading it again can take seconds with many agents at work, and until then the pill would
	 * name the last project's branch.
	 */
	private takeProjectBranch(): void {
		const root = this.projectRoot()?.toString();
		if (root === this.branchRoot) {
			return;
		}
		this.setBranch(root, root !== undefined ? this.branchByRoot.get(root) ?? {} : {});
	}

	private setBranch(root: string | undefined, branch: IAgentBranchState): void {
		this.branchRoot = root;
		this.branch = branch;
		if (root !== undefined) {
			this.branchByRoot.delete(root);
			this.branchByRoot.set(root, branch);
			// Most recent last; a window rarely has this many projects.
			for (const key of this.branchByRoot.keys()) {
				if (this.branchByRoot.size <= 64) {
					break;
				}
				this.branchByRoot.delete(key);
			}
		}
		this.renderBranch();
		this.renderEnvironment();
		this._onDidChangeBranch.fire();
	}

	// ---- Project ------------------------------------------------------------------------

	projectRoot(): URI | undefined {
		return this.sessionContext.activeProject?.root ?? this.workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private currentProjectName(): string {
		const active = this.sessionContext.activeProject;
		if (active) {
			return active.displayName;
		}
		const workspace = this.workspaceContextService.getWorkspace();
		return landingWorkspaceName({
			folderName: workspace.folders[0]?.name,
			workspaceLabel: this.labelService.getWorkspaceLabel(workspace, { verbose: Verbosity.SHORT }),
			multiRoot: workspace.folders.length > 1 || !!workspace.configuration,
		});
	}

	private renderProject(): void {
		const name = this.currentProjectName();
		const root = this.projectRoot();
		const project = root ? this.projects.getByUri(root) : undefined;
		const cloning = project?.state.kind === 'cloning' ? project.state : undefined;
		this.projectLabel.textContent = name
			? cloning ? localize('voltAgent.projectCloning', "{0} · Cloning {1}%", name, cloning.percent) : name
			: localize('voltAgent.selectProject', "Select project");
		this.projectButton.classList.toggle('empty', !name);
	}

	/** The sidebar's project menu, as in Cursor; a single folder loads into this new chat. */
	private async openProjectMenu(): Promise<void> {
		await showAgentProjectMenu(this.instantiationService, this.projectButton, this.projectRoot(), this.openProject);
	}

	// ---- Branch -------------------------------------------------------------------------

	/** The SCM repository for this agent's project, when VS Code has it open. */
	private findRepository(): ISCMRepository | undefined {
		const root = this.projectRoot();
		if (root) {
			// Compared as paths on the computer: in the browser workbench git names its repositories
			// `vscode-remote:` while a project's root can be a `file:` path.
			const target = onDisk(root);
			for (const repository of this.scmService.repositories) {
				if (repository.provider.rootUri && isEqual(onDisk(repository.provider.rootUri), target)) {
					return repository;
				}
			}
		}
		return this.sessionContext.activeProject ? undefined : this.scmViewService.activeRepository.get();
	}

	private bindRepository(): void {
		const repository = this.findRepository();
		if (repository === this.repository && this.repositoryWatch.value) {
			return;
		}
		this.repository = repository;
		if (!repository) {
			this.repositoryWatch.clear();
			void this.refreshBranch();
			return;
		}
		const root = this.projectRoot()?.toString();
		this.repositoryWatch.value = autorun(reader => {
			const ref = repository.provider.historyProvider.read(reader)?.historyItemRef.read(reader);
			const name = ref?.name?.replace(/^refs\/heads\//, '');
			this.setBranch(root, name ? { name, unborn: !ref?.revision } : ref?.revision ? { detached: ref.revision.slice(0, 7) } : {});
		});
	}

	/** Reads the project's branch again, as after a checkout the SCM view does not see. */
	async refreshBranch(): Promise<void> {
		const root = this.projectRoot();
		const request = ++this.branchRequest;
		// In the browser workbench the project is often the server's folder as a `vscode-remote:` URI, and
		// git runs on that same server: read it by its path there. Leaving it unread would wipe the branch
		// the SCM view gave the pill each time a run ends.
		const folder = root && (root.scheme === Schemas.file || (isWeb && root.scheme === Schemas.vscodeRemote)) ? onDisk(root) : undefined;
		if (!root || !folder) {
			this.setBranch(root?.toString(), {});
			return;
		}
		const branches = await this.gitService.listBranches({ repoRoot: folder.fsPath }).catch(() => undefined);
		if (request !== this.branchRequest) {
			return;
		}
		// Another project by now: this answer is not the pill's; read the one on screen instead.
		if (this.projectRoot()?.toString() !== root.toString()) {
			void this.refreshBranch();
			return;
		}
		this.setBranch(root.toString(), branches ? { name: branches.head, detached: branches.detached, unborn: branches.unborn } : {});
	}

	/** The project checkout's branch, ignoring any branch picked for a new worktree. */
	getBranch(): IAgentBranchState {
		return this.branch;
	}

	private hasRepository(): boolean {
		return !!this.repository || !!this.branch.name || !!this.branch.detached;
	}

	private renderBranch(): void {
		const target = this.getWorktreeTarget();
		if (target) {
			this.branchLabel.textContent = target.name;
			this.branchButton.classList.remove('empty');
			return;
		}
		const { name, detached, unborn } = this.branch;
		this.branchLabel.textContent = name
			? unborn ? localize('voltAgent.unbornBranch', "{0} (no commits)", name) : name
			: detached ? localize('voltAgent.detached', "{0} (detached)", detached) : localize('voltAgent.noBranch', "No branch");
		this.branchButton.classList.toggle('empty', !name && !detached);
	}

	/** Run on is Worktree, but a worktree starts from a commit and this repo has none yet. */
	worktreeNeedsCommit(): boolean {
		// A picked branch, tag or ref has a commit of its own; only HEAD is empty.
		const target = this.worktreeTarget;
		return this.runOn === 'worktree' && !!this.branch.unborn && (!target || (target.kind === 'new' && !target.from));
	}

	/**
	 * Before a new chat's first send, when {@link worktreeNeedsCommit}: looks again, as a commit
	 * may have been made in a terminal since, then says why the send waits.
	 */
	async confirmWorktreeReady(): Promise<boolean> {
		if (this.worktreeNeedsCommit() && !this.repository) {
			await this.refreshBranch();
		}
		if (!this.worktreeNeedsCommit()) {
			return true;
		}
		this.notificationService.prompt(Severity.Warning, localize('voltAgent.worktreeNeedsCommit', "This repository has no commits yet. Make a first commit to use a worktree."), [{
			label: localize('voltAgent.runOnMachine', "Run on {0}", THIS_MACHINE),
			run: () => this.setRunOn('same-branch'),
		}]);
		return false;
	}

	/** VS Code's branch picker as a dropdown under the pill, shared with the changes header and the dock. */
	private openBranchMenu(): void {
		this.instantiationService.invokeFunction(showAgentBranchMenu, {
			anchor: this.branchButton,
			root: this.projectRoot(),
			repository: this.repository,
			// With Run on Worktree, picks choose the worktree's branch and leave this checkout alone.
			worktree: this.runOn === 'worktree' ? {
				target: this.worktreeTarget,
				pick: target => {
					this.worktreeTarget = target;
					this.renderEnvironment();
				},
			} : undefined,
			onDidChange: async change => {
				if (change === 'init') {
					this.repository = undefined;
				}
				if (!this.repository) {
					await this.refreshBranch();
				}
			},
		});
	}

	// ---- Environment --------------------------------------------------------------------

	private renderEnvironment(): void {
		this.runOn = normalizeAgentRunOn(this.storageService.get(agentRunOnStorageKey(this.sessionContext.activeProject?.id), StorageScope.APPLICATION));
		this.cloudMachine = normalizeCloudMachine(this.storageService.get(cloudMachineStorageKey(this.sessionContext.activeProject?.id), StorageScope.APPLICATION));
		const worktree = this.runOn === 'worktree';
		const cloud = this.runOn === 'cloud';
		const onMachine = this.runOn === 'machine' && this.machines.available;
		this._onDidChangeEnvironment.fire();
		const blocked = this.worktreeNeedsCommit();
		this.envLabel.textContent = worktree ? localize('voltAgent.env.worktree', "Worktree") : cloud ? localize('voltAgent.env.cloud', "Cloud") : onMachine ? this.machinePillLabel() : this.thisMachineLabel();
		this.envIcon.replaceChildren(blocked ? renderIcon(Codicon.warning) : worktree ? createWorktreeIcon() : cloud ? renderIcon(Codicon.cloud) : onMachine || this.machines.windowMachineId ? createAwsIcon(14) : createThisMacIcon());
		this.envButton.classList.toggle('worktree', worktree);
		this.envButton.classList.toggle('cloud', cloud || onMachine);
		this.envButton.classList.toggle('blocked', blocked);
		// The pickers show no tooltips; only the warning icon says why.
		setAgentTooltip(this.envButton, blocked ? localize('voltAgent.worktreeNeedsCommit', "This repository has no commits yet. Make a first commit to use a worktree.") : undefined);
		// The branch button shows the worktree's branch only in Worktree mode.
		this.renderBranch();
		if (cloud && this.cloudMachine !== CLOUD_AUTO) {
			const picked = this.cloudMachine;
			void this.cache.read(this.runnersQuery()).then(runners => {
				const runner = runners?.find(candidate => candidate.id === picked);
				// Another runner or place may have been picked while the list was read.
				if (!runners || this.runOn !== 'cloud' || this.cloudMachine !== picked) {
					return;
				}
				// Its machine was removed: a message sent there would wait forever, so the chat runs here again.
				if (!runner || isEndedCloudRunner(runner, this.machines.machines())) {
					this.storageService.remove(cloudMachineStorageKey(this.sessionContext.activeProject?.id), StorageScope.APPLICATION);
					this.storageService.store(agentRunOnStorageKey(this.sessionContext.activeProject?.id), 'same-branch', StorageScope.APPLICATION, StorageTarget.USER);
					this.renderEnvironment();
					return;
				}
				// A Volt cloud machine's runner reads as the machine does everywhere else: AWS and its size.
				const aws = cloudRunnerLabel(runner.name, this.machines.machines());
				this.envLabel.textContent = aws ?? `${localize('voltAgent.env.cloud', "Cloud")} · ${runner.name}`;
				if (aws && !this.worktreeNeedsCommit()) {
					this.envIcon.replaceChildren(createAwsIcon(14));
				}
			}, () => undefined);
		}
	}

	/** Where this window's chats run by default: this Mac, or in a machine window that machine. */
	private thisMachineLabel(): string {
		const id = this.machines.windowMachineId;
		const machine = id ? this.machines.machine(id) : undefined;
		return id ? (machine ? machineLabel(machine) : localize('voltAgent.env.thisCloudMachine', "This machine")) : THIS_MACHINE;
	}

	/** "AWS · t4g.medium", with the state while it starts or once it is gone. */
	private machinePillLabel(): string {
		const target = this.getMachineTarget();
		const machine = target?.machineId ? this.machines.machine(target.machineId) : undefined;
		if (machine) {
			const label = machineLabel(machine);
			return isMachineStarting(machine.state) || machine.state === 'stopped' || machine.state === 'failed' || machine.state === 'terminated'
				? `${label} · ${machineStateLabel(machine.state)}`
				: label;
		}
		return target?.instanceType ? `AWS · ${target.instanceType}` : localize('voltAgent.env.aws', "AWS");
	}

	/**
	 * The relay's runners, cached so the Run on menu opens on the last list while it is asked again.
	 * Undefined (cached too) means the relay could not be reached: the menu offers to connect.
	 */
	private runnersQuery(): IVoltQuery<IRelayMachine[] | undefined> {
		return { key: 'cloud.runners', staleTime: 30_000, maxAge: 24 * 60 * 60_000, fetch: () => this.cloud.runners().catch(() => undefined) };
	}

	/** "Run on", as in Cursor: this machine, a new worktree, or a Volt Relay runner in the cloud. */
	private async openEnvironmentMenu(): Promise<void> {
		const repo = this.hasRepository();
		const unborn = !!this.branch.unborn;
		// Runners and their load come from the relay; without a connection the Cloud section offers to connect.
		const cloudMachines = this.machines.machines();
		// A runner whose cloud machine ended never comes back: it is left out.
		const runners = (await this.cache.read(this.runnersQuery()).catch(() => undefined))?.filter(runner => !isEndedCloudRunner(runner, cloudMachines));
		const cloudItem = (machineId: string, label: string, extra: Partial<IVoltMenuItem<RunOnPick>> = {}): IVoltMenuItem<RunOnPick> => ({
			id: `cloud:${machineId}`,
			label,
			checked: this.runOn === 'cloud' && this.cloudMachine === machineId,
			disabled: !repo,
			tooltip: !repo ? localize('voltAgent.env.cloudNeedsGit', "Needs a git repository") : undefined,
			data: { runOn: 'cloud', machineId },
			...extra,
		});
		const cloudSection: IVoltMenuSection<RunOnPick> = runners === undefined
			? { id: 'cloud', title: localize('voltAgent.env.cloudTitle', "Cloud"), items: [{ id: 'connect', label: localize('voltAgent.env.connectRelay', "Connect to Volt Relay…"), icon: Codicon.plug, trailingIcon: Codicon.arrowRight, data: { connect: true } }] }
			: {
				id: 'cloud',
				title: localize('voltAgent.env.cloudTitle', "Cloud"),
				items: [
					cloudItem(CLOUD_AUTO, localize('voltAgent.env.cloudAuto', "Auto (least loaded)"), {
						icon: Codicon.cloud,
						detail: localize('voltAgent.env.cloudAutoDetail', "The runner with the most free capacity"),
					}),
					...runners.map(machine => cloudRunnerItem(machine, cloudItem, cloudRunnerLabel(machine.name, cloudMachines))),
				],
				emptyMessage: localize('voltAgent.env.noRunners', "No runners yet. Start volt-runner and it shows up here."),
			};
		showVoltMenu<RunOnPick>(this.contextViewService, {
			anchor: this.envButton,
			ariaLabel: localize('voltAgent.env.runOn', "Run on"),
			width: 260,
			sections: [
				{ id: 'machine', title: localize('voltAgent.env.runOn', "Run on"), items: [{ id: 'local', label: this.thisMachineLabel(), icon: this.machines.windowMachineId ? () => createAwsIcon(14) : createThisMacIcon, checked: this.runOn === 'same-branch', data: { runOn: 'same-branch' } }] },
				{
					id: 'worktree',
					items: [{
						id: 'worktree',
						label: localize('voltAgent.env.newWorktree', "New Worktree"),
						icon: Codicon.add,
						checked: this.runOn === 'worktree',
						disabled: !repo || unborn,
						tooltip: !repo
							? localize('voltAgent.env.needsGit', "Needs a git repository")
							: unborn
								? localize('voltAgent.env.needsCommit', "Needs a first commit")
								: localize('voltAgent.env.worktreeDescription', "An isolated copy of the repo; review the changes to apply them"),
						data: { runOn: 'worktree' },
					}],
				},
				...(this.machines.available && !this.machines.windowMachineId ? [machinesMenuSection<RunOnPick>(this.machines, {
					selectedMachineId: this.runOn === 'machine' ? this.getMachineTarget()?.machineId : undefined,
					draftPrompt: () => this.draftContext?.prompt() ?? '',
					wrap: pick => ({ machine: pick }),
					now: Date.now(),
				})] : []),
				cloudSection,
			],
			onPick: item => {
				if ('connect' in item.data) {
					void this.commandService.executeCommand(VOLT_RELAY_CONNECT_COMMAND_ID);
				} else if ('machine' in item.data) {
					void this.pickMachine(item.data.machine);
				} else {
					this.setRunOn(item.data.runOn, item.data.machineId);
				}
			},
		});
		// The machines' states may have moved since the menu last opened.
		if (this.machines.available) {
			void this.machines.refresh();
		}
	}

	/**
	 * A Cloud Machines pick. A size launches a machine at once, so it is starting while the prompt is
	 * written; its steps show in this chat's side toolbar. A machine Volt already has becomes where the
	 * project's new chats run.
	 */
	private async pickMachine(pick: MachinePick): Promise<void> {
		switch (pick.kind) {
			case 'new': {
				try {
					const machine = await this.machines.newMachine({ chatId: this.draftContext?.chatId(), prompt: this.draftContext?.prompt() });
					if (machine) {
						this.setMachineTarget({ machineId: machine.id });
					}
				} catch (err) {
					this.notificationService.error(localize('voltAgent.env.launchFailed', "Could not launch the AWS machine: {0}", err instanceof Error ? err.message : String(err)));
				}
				return;
			}
			case 'connect':
				await this.machines.connectComputer();
				return;
			case 'open':
				await this.machines.openMachine(pick.machineId);
				return;
			case 'machine':
				this.setMachineTarget({ machineId: pick.machineId });
				return;
			case 'launch': {
				this.setMachineTarget({ instanceType: pick.instanceType });
				try {
					const machine = await this.machines.launch(pick.instanceType, this.draftContext?.chatId());
					if (machine) {
						this.setMachineTarget({ machineId: machine.id });
					}
				} catch (err) {
					this.notificationService.error(localize('voltAgent.env.launchFailed', "Could not launch the AWS machine: {0}", err instanceof Error ? err.message : String(err)));
				}
				return;
			}
		}
	}

	private setMachineTarget(target: IMachineRunTarget): void {
		this.storageService.store(machineRunStorageKey(this.sessionContext.activeProject?.id), JSON.stringify(target), StorageScope.APPLICATION, StorageTarget.USER);
		this.setRunOn('machine');
	}

	private setRunOn(runOn: AgentRunOn, machineId?: string): void {
		this.storageService.store(agentRunOnStorageKey(this.sessionContext.activeProject?.id), runOn, StorageScope.APPLICATION, StorageTarget.USER);
		if (machineId) {
			this.storageService.store(cloudMachineStorageKey(this.sessionContext.activeProject?.id), machineId, StorageScope.APPLICATION, StorageTarget.USER);
		}
		this.renderEnvironment();
	}
}

/** What a Run on item picks: a location, or Cloud with a runner (`auto` for the least loaded). */
type RunOnPick = { readonly runOn: AgentRunOn; readonly machineId?: string } | { readonly connect: true } | { readonly machine: MachinePick };

/** One runner in the Cloud section: its load bars, and why it cannot take the chat's agent when it cannot. */
function cloudRunnerItem(machine: IRelayMachine, item: (machineId: string, label: string, extra?: Partial<IVoltMenuItem<RunOnPick>>) => IVoltMenuItem<RunOnPick>, aws?: string): IVoltMenuItem<RunOnPick> {
	const eligible = machine.online && (canTakeAgent(machine, 'codex') || canTakeAgent(machine, 'claude'));
	const reason = machine.placement?.codex?.reason ?? machine.placement?.claude?.reason;
	return item(machine.id, machine.name, {
		// A Volt cloud machine's runner carries the AWS mark, as its chip does once picked.
		icon: aws ? () => createAwsIcon(14) : Codicon.server,
		detail: describeMachineLoad(machine),
		load: { cpu: cpuPressure(machine.load), memory: memoryPressure(machine.load) },
		disabled: !eligible,
		tooltip: eligible ? undefined : !machine.online ? localize('voltAgent.env.runnerOffline', "Offline")
			: reason ? localize('voltAgent.env.runnerReason', "The relay does not place work here: {0}", reason)
				: localize('voltAgent.env.runnerNoAgent', "This runner has no Codex or Claude Code login"),
	});
}
