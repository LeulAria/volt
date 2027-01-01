/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow, runWhenWindowIdle } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IVoltTokenRates, IVoltUsageService } from '../../../../../platform/voltUsage/common/voltUsage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { AgentCustomizationScanner } from '../customize/agentCustomize.js';
import {
	buildContextUsageSnapshot,
	defaultOverhead,
	formatContextFullLabel,
	formatContextPercent,
	formatContextTokens,
	formatContextWindowLabel,
	hasManyUncountedMessages,
	IContextOverhead,
	IContextUsageInput,
	IContextUsageSnapshot,
	overheadFromCustomizations,
} from './agentContextUsage.js';
import { WORKTREE_ICON_PATHS } from '../chrome/accessIcons.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltDetailModel, IVoltDetailSheet, IVoltDetailTile, openVoltDetailSheet, voltSheetContainer } from '../chrome/voltDetailSheet.js';
import { VoltSheet } from '../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { composerSurfaceIsSheet } from '../composer/agentComposerSurfaces.js';
import { NEW_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import { chatBudgetGate, IChatBudgetGate } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import { friendlyToolTitle } from '../blocks/agentHostToolActivity.js';
import { buildAgentUsage, buildSessionUsage, buildToolUsage, ISessionAgentUsage, ISessionUsageMessage, ISessionUsageModelRef, ISessionUsageOptions, ISessionUsageSummary, ISessionUsageTask, sessionModelIds } from './agentSessionUsage.js';
import { AgentSessionUsagePanel, createSessionUsageIcon, ISessionUsageExtras, ISubagentBudget } from './agentSessionUsagePanel.js';
import { contextSheetFacts, renderSessionTurnList, sessionIsPriced, sessionSheetFacts, sessionSheetMetric, sessionSheetSummaryText, sessionSheetTurns, UsageSheetMetric } from './agentUsageSheets.js';

/** A refresh that would count this many messages never counted before waits for the window to be idle. */
const COUNT_NOW_MAX = 200;
/** It waits at most this long. */
const COUNT_LATER_TIMEOUT_MS = 250;
/** Subagent usage reports repaint the session figures at most this often. */
const SESSION_TASKS_REFRESH_MS = 1000;

/** What a chat has cost, against its budget (`volt.agent.chatBudgetUsd`). */
export interface IAgentChatSpend {
	/** The chat's turns plus what its Volt subagents reported; undefined when nothing has a price. */
	readonly spentUsd: number | undefined;
	/** 0: no budget. */
	readonly budgetUsd: number;
	readonly gate: IChatBudgetGate;
}

const RING_RADIUS = 7.25;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** The branch a chat runs on, and whether that is the project's checkout or its own worktree. */
export interface IAgentStatusBranch {
	readonly name?: string;
	readonly detached?: string;
	readonly worktree: boolean;
	/** The worktree's folder, for the tooltip. */
	readonly path?: string;
}

/** Whether the chat's agent can compact its context now; absent when it has no `/compact`. */
export interface IAgentCompactState {
	/** Why the button is disabled right now (a run is going), else undefined. */
	readonly blockedReason?: string;
	/** The agent is compacting right now. */
	readonly running?: boolean;
}

export interface IAgentContextUsageHost {
	getUsageInput(): Omit<IContextUsageInput, 'overhead'>;
	getCompactState?(): IAgentCompactState | undefined;
	/** A compaction is under way (asked for, or the agent's own): the ring turns while it runs. */
	isCompacting?(): boolean;
	compact?(): void;
	/** After every repaint, with how full the window is (0 without a chat). */
	onDidRefresh?(percent: number, used?: number, limit?: number): void;
	getPanelAnchor(): { parent: HTMLElement; before: HTMLElement };
	getBranch(): IAgentStatusBranch;
	/** The chevron on the branch: move the chat to another checkout. Absent: no chevron. */
	openMoveMenu?(anchor: HTMLElement): void;
	onWillOpenPanel?(): void;
	/** The transcript, for the Session Usage panel (each reply's model, tokens and cost). */
	getSessionMessages?(): readonly ISessionUsageMessage[];
	/** The chat's model: replies recorded before turns kept their model are counted under it. */
	getSessionModel?(): ISessionUsageModelRef | undefined;
	/** Today's catalog entry for a model ref. */
	describeModel?(ref: string): { readonly id?: string; readonly label?: string } | undefined;
	revealTurn?(turnId: string): void;
	/** The orchestrator's tasks, for the Session Usage panel's "By agent" rows: those under `chatId` are shown. */
	getSessionTasks?(): { readonly chatId: string; readonly tasks: readonly ISessionUsageTask[] } | undefined;
	/** Opens a subagent's chat from its "By agent" row. */
	openSessionAgent?(parentId: string, taskId: string): void;
	/** The chat's budget in USD (0: none) and the spend the user last chose to continue past. */
	getChatBudget?(): { readonly budgetUsd: number; readonly acknowledgedUsd?: number } | undefined;
	/** What the chat's subagents spent of this request's budget, when one is set. */
	getSubagentBudget?(): ISubagentBudget | undefined;
	/** After the session figures were recounted while a budget is set. */
	onDidRefreshChatSpend?(spend: IAgentChatSpend): void;
	/** The phone sheet's New chat tile. Absent: it opens a new chat as the New Chat command does. */
	newChatFromHere?(): void | Promise<void>;
}

/** A compaction asked for from the phone sheet's tile, until the agent is done with it. */
interface ICompactRun {
	readonly usedBefore: number;
	started: boolean;
	readonly resolve: (shrank: boolean) => void;
	readonly reject: (error: Error) => void;
}

/** The Session Usage sheet while it is open. */
interface ISessionSheet {
	readonly handle: IVoltDetailSheet;
	readonly turns: MutableDisposable<IDisposable>;
	/** What the list of turns last showed, so a refresh that changes nothing leaves the list alone. */
	turnsKey: string;
	/** The figure the user asked to lead with; undefined until they tap the tile. */
	metric: UsageSheetMetric | undefined;
}

export class AgentContextUsageView extends Disposable {

	readonly element: HTMLElement;

	/** The left group (branch, environment); the editor adds the access picker here. */
	readonly startElement: HTMLElement;
	private readonly branchButton: HTMLButtonElement;
	private readonly branchIcon: HTMLElement;
	private readonly branchChevron: HTMLElement;
	private readonly branchLabel: HTMLElement;
	/** Text written to the clipboard. Absent when the chat has no branch. */
	private copyText: string | undefined;
	private branchHover = false;
	private branchCopied = false;
	private readonly branchCopiedTimer = this._register(new MutableDisposable());
	private readonly envChip: HTMLElement;
	private readonly envIcon: HTMLElement;
	private readonly envLabel: HTMLElement;
	private readonly sessionButton: HTMLButtonElement;
	private readonly sessionLabel: HTMLElement;
	private readonly contextButton: HTMLButtonElement;
	private readonly ringFill: SVGCircleElement;
	private readonly percentLabel: HTMLElement;
	private readonly tokensLabel: HTMLElement;
	private readonly scanner: AgentCustomizationScanner;
	private readonly panelStore = this._register(new DisposableStore());

	private open = false;
	private overhead: IContextOverhead | undefined;
	private overheadGen = 0;
	private popup: IContextPopupRefs | undefined;
	private panelEl: HTMLElement | undefined;
	private readonly sessionStore = this._register(new DisposableStore());
	private sessionPanel: AgentSessionUsagePanel | undefined;
	private sessionPanelEl: HTMLElement | undefined;
	/** List prices by model id, filled from the usage service; null when the price is unknown. */
	private readonly rates = new Map<string, IVoltTokenRates | null>();
	private readonly ratesPending = new Set<string>();
	/** A count of a just-opened chat waiting for the window to be idle (see {@link refreshNow}). */
	private readonly countLater = this._register(new MutableDisposable());
	private readonly sessionTasksTimer = this._register(new MutableDisposable());
	/** On a phone the two cards are bottom sheets (agentUsageSheets.ts), and the branch has one too. */
	private readonly contextSheetStore = this._register(new MutableDisposable<DisposableStore>());
	private contextSheet: IVoltDetailSheet | undefined;
	private readonly sessionSheetStore = this._register(new MutableDisposable<DisposableStore>());
	private sessionSheet: ISessionSheet | undefined;
	/** The full Session Usage card (the chart of every turn), a page over the sheet. */
	private readonly sessionDetailsStore = this._register(new MutableDisposable<DisposableStore>());
	private sessionDetailsPanel: AgentSessionUsagePanel | undefined;
	private readonly branchSheetStore = this._register(new MutableDisposable<DisposableStore>());
	private branchSheet: IVoltDetailSheet | undefined;
	private compactRun: ICompactRun | undefined;

	constructor(
		private readonly host: IAgentContextUsageHost,
		@IFileService fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IPathService private readonly pathService: IPathService,
		@IVoltHostToolService private readonly hostTools: IVoltHostToolService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoltFeatureService private readonly features: IVoltFeatureService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.scanner = new AgentCustomizationScanner(fileService);
		this.element = $('.volt-agent-composer-status');

		const start = this.startElement = append(this.element, $('.volt-agent-status-start'));
		this.branchButton = append(start, $('button.volt-agent-status-branch')) as HTMLButtonElement;
		this.branchButton.type = 'button';
		this.branchIcon = this.branchButton.appendChild(renderIcon(Codicon.gitBranch));
		this.branchLabel = append(this.branchButton, $('span.label'));
		this.branchChevron = this.branchButton.appendChild(renderIcon(Codicon.chevronDown));
		this.branchChevron.classList.add('chevron');
		this.branchChevron.classList.toggle('is-hidden', !host.openMoveMenu);
		this.envChip = append(start, $('span.volt-agent-status-env'));
		this.envIcon = append(this.envChip, $('span.icon'));
		this.envLabel = append(this.envChip, $('span.label'));

		this.sessionButton = append(this.element, $('button.volt-agent-session-usage')) as HTMLButtonElement;
		this.sessionButton.type = 'button';
		this.sessionButton.appendChild(createSessionUsageIcon(this.sessionButton.ownerDocument));
		this.sessionLabel = append(this.sessionButton, $('span.label'));

		this.contextButton = append(this.element, $('button.volt-agent-context-meter')) as HTMLButtonElement;
		this.contextButton.type = 'button';
		this.ringFill = this.createRing(this.contextButton);
		this.percentLabel = append(this.contextButton, $('span.percent'));
		this.tokensLabel = append(this.contextButton, $('span.tokens'));

		this._register(addDisposableListener(this.branchButton, 'mouseenter', () => {
			this.branchHover = true;
			this.paintBranchIcon();
		}));
		this._register(addDisposableListener(this.branchButton, 'mouseleave', () => {
			this.branchHover = false;
			this.paintBranchIcon();
		}));
		this._register(addDisposableListener(this.branchButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			// No hover on a phone: a tap shows what the tooltip and the chevron's menu hold, in a sheet.
			if (composerSurfaceIsSheet('branch')) {
				this.showBranchSheet();
				return;
			}
			void this.copyBranchName();
		}));
		this._register(addDisposableListener(this.envChip, 'click', e => {
			if (!composerSurfaceIsSheet('environment')) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.showBranchSheet();
		}));
		this._register(addDisposableListener(this.branchChevron, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.openMoveMenu?.(this.branchButton);
		}));
		this._register(addDisposableListener(this.sessionButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (composerSurfaceIsSheet('sessionUsage')) {
				this.showSessionSheet();
				this.sessionButton.blur();
				return;
			}
			if (this.sessionPanel) {
				this.hideSessionPanel();
			} else {
				this.showSessionPanel();
			}
			this.sessionButton.blur();
		}));
		this._register(addDisposableListener(this.contextButton, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (composerSurfaceIsSheet('contextUsage')) {
				this.showContextSheet();
			} else {
				this.togglePanel();
			}
			this.contextButton.blur();
		}));
		this._register(this.hostTools.onDidChangeMcp(() => void this.refreshOverhead()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => void this.refreshOverhead()));
		// The Session Usage button belongs to the Usage feature.
		this._register(this.features.onDidChange(() => this.refresh()));

		this.refreshBranch();
		this.refresh();
		void this.refreshOverhead();
	}

	refresh(): void {
		this.refreshNow(false);
	}

	/**
	 * `countNow` false: a chat whose messages were mostly never counted (one just opened) is counted once the window
	 * is idle, after its first frame; the meter shows nothing of the last chat meanwhile.
	 */
	private refreshNow(countNow: boolean): void {
		this.syncCompactRun();
		const messages = this.host.getUsageInput().messages;
		const hasChat = messages.length > 0;
		this.contextButton.hidden = !hasChat;
		this.contextButton.classList.toggle('empty', !hasChat);
		this.refreshSession(hasChat);
		if (!hasChat) {
			this.countLater.clear();
			this.contextButton.classList.remove('counting');
			this.hidePanel();
			this.contextSheet?.hide();
			this.host.onDidRefresh?.(0);
			return;
		}
		if (!countNow && (this.countLater.value || hasManyUncountedMessages(messages, COUNT_NOW_MAX))) {
			if (!this.countLater.value) {
				this.contextButton.classList.add('counting');
				this.countLater.value = runWhenWindowIdle(getWindow(this.contextButton), () => this.refreshNow(true), COUNT_LATER_TIMEOUT_MS);
			}
			return;
		}
		this.countLater.clear();
		this.contextButton.classList.remove('counting');
		const snapshot = this.snapshot();
		const percent = formatContextPercent(snapshot.percent);
		const used = formatContextTokens(snapshot.used);
		const limit = formatContextTokens(snapshot.limit);
		const ratio = Math.min(1, snapshot.used / Math.max(snapshot.limit, 1));
		this.ringFill.setAttribute('stroke-dasharray', `${RING_CIRCUMFERENCE}`);
		this.ringFill.setAttribute('stroke-dashoffset', `${RING_CIRCUMFERENCE * (1 - ratio)}`);
		const compacting = !!this.host.isCompacting?.();
		this.contextButton.classList.toggle('warn', snapshot.percent >= 80 && !compacting);
		this.contextButton.classList.toggle('critical', snapshot.percent >= 95 && !compacting);
		this.contextButton.classList.toggle('compacting', compacting);
		this.percentLabel.textContent = percent;
		this.tokensLabel.textContent = localize('voltAgent.contextUsedShort', "{0}/{1}", used, limit);
		const detail = compacting
			? localize('voltAgent.contextUsageCompacting', "Compacting context · {0} / {1}", used, limit)
			: localize('voltAgent.contextUsageDetail', "Context usage: {0} / {1}", used, limit);
		this.contextButton.setAttribute('aria-label', detail);
		this.contextButton.setAttribute('aria-expanded', String(this.open || !!this.contextSheet));
		setAgentTooltip(this.contextButton, detail);
		if (this.open && this.popup) {
			this.fillPopup(this.popup, snapshot);
		}
		this.contextSheet?.update(this.contextSheetModel(snapshot));
		this.host.onDidRefresh?.(snapshot.percent, snapshot.used, snapshot.limit);
	}

	private snapshot(): IContextUsageSnapshot {
		const input = this.host.getUsageInput();
		return buildContextUsageSnapshot({
			...input,
			overhead: this.overhead ?? defaultOverhead(input.nativeAgent),
		});
	}

	/** Reads the chat's branch and checkout again, as after a checkout or a new worktree. */
	refreshBranch(): void {
		const { name, detached, worktree, path } = this.host.getBranch();
		const copyText = name || detached;
		if (copyText !== this.copyText) {
			this.copyText = copyText;
			this.branchCopied = false;
			this.branchCopiedTimer.clear();
		}
		this.branchLabel.textContent = name
			|| (detached ? localize('voltAgent.detached', "{0} (detached)", detached) : localize('voltAgent.noBranch', "No branch"));
		this.branchButton.classList.toggle('empty', !name && !detached);
		this.paintBranchIcon();

		this.envChip.classList.toggle('worktree', worktree);
		// A chat in your own checkout needs no marker: only a worktree says where it runs.
		this.envChip.classList.toggle('hidden', !worktree);
		const doc = this.envIcon.ownerDocument;
		this.envIcon.replaceChildren(worktree ? createWorktreeIcon(doc) : createLocalIcon(doc));
		this.envLabel.textContent = worktree ? localize('voltAgent.status.worktree', "Worktree") : localize('voltAgent.status.local', "Local");
		setAgentTooltip(this.envChip, worktree
			? path ? localize('voltAgent.status.worktreeAt', "Runs in a worktree: {0}", path) : localize('voltAgent.status.worktreeTooltip', "Runs in a worktree")
			: localize('voltAgent.env.localTooltip', "Runs in your checkout"));
		// Where a tap opens its sheet (no hover), it is a button to assistive technology too.
		if (composerSurfaceIsSheet('environment')) {
			this.envChip.setAttribute('role', 'button');
			this.envChip.tabIndex = 0;
		} else {
			this.envChip.removeAttribute('role');
			this.envChip.removeAttribute('tabindex');
		}
		this.branchSheet?.update(this.branchSheetModel());
	}

	/**
	 * Resting state keeps the git mark. Hover swaps it for copy, and a click confirms with a check.
	 * The click copies the branch name; it does not open a checkout menu.
	 */
	private paintBranchIcon(): void {
		const offeringCopy = !!this.copyText && this.branchHover && !this.branchCopied;
		const icon = this.branchCopied ? Codicon.check : offeringCopy ? Codicon.copy : Codicon.gitBranch;
		this.branchIcon.className = ThemeIcon.asClassName(icon);
		const { name, detached } = this.host.getBranch();
		const label = this.branchCopied
			? localize('voltAgent.copiedBranchName', "Copied branch name to clipboard")
			: offeringCopy
				? localize('voltAgent.copyBranchName', "Copy branch name")
				: name
					? localize('voltAgent.branchName', "Branch: {0}", name)
					: detached
						? localize('voltAgent.detachedTooltip', "Detached at {0}", detached)
						: localize('voltAgent.noRepository', "No git repository");
		this.branchButton.setAttribute('aria-label', label);
		setAgentTooltip(this.branchButton, label);
	}

	private async copyBranchName(): Promise<void> {
		const text = this.copyText;
		if (!text) {
			return;
		}
		try {
			await this.clipboardService.writeText(text);
		} catch {
			return;
		}
		if (this._store.isDisposed || this.copyText !== text) {
			return;
		}
		this.branchCopied = true;
		this.paintBranchIcon();
		this.notificationService.info(localize('voltAgent.copiedBranchName', "Copied branch name to clipboard"));
		this.branchCopiedTimer.value = disposableTimeout(() => {
			this.branchCopied = false;
			this.paintBranchIcon();
		}, 1200);
	}

	private async refreshOverhead(): Promise<void> {
		const gen = ++this.overheadGen;
		const folders = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri);
		let home;
		try {
			home = await this.pathService.userHome();
		} catch {
			home = undefined;
		}
		// Of what plugins ship, only their skills reach the agent's context.
		const items = (await this.scanner.scan(folders, home)).filter(item => !item.plugin || item.kind === 'skill');
		if (gen !== this.overheadGen) {
			return;
		}
		this.overhead = overheadFromCustomizations(items, this.hostTools.listTools(), this.host.getUsageInput().nativeAgent);
		this.refresh();
	}

	hidePanel(): void {
		if (!this.open) {
			return;
		}
		this.panelStore.clear();
		this.panelEl?.remove();
		this.panelEl = undefined;
		this.popup = undefined;
		this.open = false;
		this.contextButton.setAttribute('aria-expanded', 'false');
	}

	private togglePanel(): void {
		if (this.open) {
			this.hidePanel();
			return;
		}
		this.showPanel();
	}

	private showPanel(): void {
		if (this.open) {
			this.refresh();
			return;
		}
		this.host.onWillOpenPanel?.();
		this.hideSessionPanel();
		this.panelStore.clear();
		this.panelEl?.remove();
		this.open = true;
		void this.refreshOverhead();

		const panel = $('.volt-agent-context-panel');
		this.panelEl = panel;
		const { parent, before } = this.host.getPanelAnchor();
		parent.insertBefore(panel, before);
		this.panelStore.add(floatAboveComposer(panel, parent));

		const header = append(panel, $('.volt-agent-context-header'));
		append(header, $('span.title')).textContent = localize('voltAgent.contextUsageTitle', "Context Usage");
		const close = append(header, $('button.close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltAgent.contextClose', "Close"));
		close.appendChild(renderIcon(Codicon.close));
		this.panelStore.add(addDisposableListener(close, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.hidePanel();
		}));

		const summary = append(panel, $('.volt-agent-context-summary'));
		const bar = append(panel, $('.volt-agent-context-bar'));
		const list = append(panel, $('.volt-agent-context-list'));

		const compact = append(panel, $('button.volt-agent-context-compact')) as HTMLButtonElement;
		compact.type = 'button';
		compact.appendChild(createCompactIcon(compact.ownerDocument));
		const compactLabel = append(compact, $('span'));
		const compactNote = append(panel, $('.volt-agent-context-compact-note'));
		this.panelStore.add(addDisposableListener(compact, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (compact.disabled) {
				return;
			}
			this.host.compact?.();
			this.hidePanel();
		}));

		this.popup = {
			percent: append(summary, $('span.full')),
			tokens: append(summary, $('span.tokens')),
			bar,
			list,
			compact,
			compactLabel,
			compactNote,
		};
		this.fillPopup(this.popup, this.snapshot());

		this.panelStore.add(addDisposableListener(getWindow(panel).document, 'mousedown', e => {
			if (!(e.target instanceof Node)) {
				return;
			}
			if (panel.contains(e.target) || this.contextButton.contains(e.target)) {
				return;
			}
			this.hidePanel();
		}, true));
		this.panelStore.add(addDisposableListener(getWindow(panel), 'keydown', e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.hidePanel();
			}
		}));
		this.panelStore.add(toDisposable(() => {
			panel.remove();
			if (this.panelEl === panel) {
				this.panelEl = undefined;
				this.popup = undefined;
				this.open = false;
				this.contextButton.setAttribute('aria-expanded', 'false');
			}
		}));
		this.contextButton.setAttribute('aria-expanded', 'true');
	}

	private sessionOptions(): ISessionUsageOptions {
		return {
			rates: id => this.rates.get(id) ?? undefined,
			describe: ref => this.host.describeModel?.(ref),
			fallbackModel: this.host.getSessionModel?.(),
		};
	}

	private sessionAgents(summary: ISessionUsageSummary): ISessionAgentUsage | undefined {
		const source = this.host.getSessionTasks?.();
		return source ? buildAgentUsage(summary, source.chatId, source.tasks) : undefined;
	}

	private chatSpendOf(summary: ISessionUsageSummary, agents: ISessionAgentUsage | undefined): IAgentChatSpend {
		const budget = this.host.getChatBudget?.();
		const priced = agents ? agents.priced : summary.turns.length > summary.unpricedTurns;
		const spentUsd = priced ? agents?.costUsd ?? summary.costUsd : undefined;
		const budgetUsd = budget?.budgetUsd ?? 0;
		return { spentUsd, budgetUsd, gate: chatBudgetGate({ spentUsd, budgetUsd, acknowledgedUsd: budget?.acknowledgedUsd }) };
	}

	/** What the chat has cost against its budget, counted now. Undefined without a chat. */
	chatSpend(): IAgentChatSpend | undefined {
		const summary = this.sessionSummary();
		return summary ? this.chatSpendOf(summary, this.sessionAgents(summary)) : undefined;
	}

	/** A subagent reported usage: the session figures follow, without recounting the context. */
	refreshSessionSoon(): void {
		if (this.sessionButton.hidden && !this.host.getChatBudget?.()?.budgetUsd) {
			return;
		}
		this.sessionTasksTimer.value ??= disposableTimeout(() => {
			this.sessionTasksTimer.clear();
			this.refreshSession(!!this.host.getSessionMessages?.()?.length);
		}, SESSION_TASKS_REFRESH_MS);
	}

	/** The open panel's extra sections: the tool rows walk every reply, so only while it shows. */
	private sessionExtras(summary: ISessionUsageSummary, agents: ISessionAgentUsage | undefined, spend: IAgentChatSpend): ISessionUsageExtras {
		return {
			...(agents ? { agents } : {}),
			tools: buildToolUsage(this.host.getSessionMessages?.() ?? [], { label: friendlyToolTitle }),
			...(spend.gate.state !== 'off' ? { budget: { budgetUsd: spend.budgetUsd, spentUsd: spend.spentUsd } } : {}),
			...(this.host.getSubagentBudget?.() ? { subagentBudget: this.host.getSubagentBudget() } : {}),
		};
	}

	private sessionSummary(): ISessionUsageSummary | undefined {
		const messages = this.host.getSessionMessages?.();
		if (!messages) {
			return undefined;
		}
		const options = this.sessionOptions();
		this.loadRates(sessionModelIds(messages, options));
		return buildSessionUsage(messages, options);
	}

	/** Asks the usage service (main process, LiteLLM's list) for prices not seen yet, then repaints. */
	private loadRates(ids: readonly string[]): void {
		const missing = ids.filter(id => !this.rates.has(id) && !this.ratesPending.has(id));
		if (!missing.length) {
			return;
		}
		const usage = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltUsageService));
		if (!usage) {
			missing.forEach(id => this.rates.set(id, null));
			return;
		}
		missing.forEach(id => this.ratesPending.add(id));
		usage.getModelRates(missing).then(rates => {
			for (const id of missing) {
				this.rates.set(id, rates[id] ?? null);
			}
		}, () => {
			missing.forEach(id => this.rates.set(id, null));
		}).finally(() => {
			missing.forEach(id => this.ratesPending.delete(id));
			if (!this._store.isDisposed) {
				this.refresh();
			}
		});
	}

	/** The chart button beside the meter: the session's cost when it has one. Gone with the Usage feature. */
	private refreshSession(hasChat: boolean): void {
		const usageOn = this.features.isEnabled('usage');
		const budgeted = (this.host.getChatBudget?.()?.budgetUsd ?? 0) > 0;
		// The budget is counted with the Usage feature off too; only the button goes.
		const summary = hasChat && (usageOn || budgeted) ? this.sessionSummary() : undefined;
		const show = usageOn && !!summary && summary.turns.length > 0;
		this.sessionButton.hidden = !show;
		const agents = summary && (budgeted || this.sessionPanel || this.sessionDetailsPanel) ? this.sessionAgents(summary) : undefined;
		const spend = summary ? this.chatSpendOf(summary, agents) : undefined;
		if (spend && budgeted) {
			this.host.onDidRefreshChatSpend?.(spend);
		}
		if (!summary || !show || !spend) {
			this.hideSessionPanel();
			this.sessionSheet?.handle.hide();
			return;
		}
		const priced = summary.turns.length > summary.unpricedTurns;
		this.sessionLabel.textContent = priced ? formatCost(summary.costUsd) : '';
		this.sessionLabel.hidden = !priced;
		// A running Claude turn reports its cost before its tokens.
		const tokens = summary.total > 0 || !summary.uncountedTurns ? formatContextTokens(summary.total) : '\u2014';
		const detail = priced && spend.budgetUsd > 0 && spend.spentUsd !== undefined
			? localize('voltAgent.sessionUsage.buttonBudget', "Session usage: {0} tokens \u00b7 {1} of {2} budget", tokens, formatCost(spend.spentUsd), formatCost(spend.budgetUsd))
			: priced ? localize('voltAgent.sessionUsage.button', "Session usage: {0} tokens · {1}", tokens, formatCost(summary.costUsd))
				: localize('voltAgent.sessionUsage.buttonTokens', "Session usage: {0} tokens", tokens);
		this.sessionButton.setAttribute('aria-label', detail);
		this.sessionButton.setAttribute('aria-expanded', String(!!this.sessionPanel));
		setAgentTooltip(this.sessionButton, detail);
		this.sessionPanel?.update(summary, this.sessionExtras(summary, agents, spend));
		if (this.sessionSheet) {
			this.fillSessionSheet(this.sessionSheet, summary, spend);
		}
		this.sessionDetailsPanel?.update(summary, this.sessionExtras(summary, agents, spend));
	}

	/** Closes whichever card is open: Context Usage or Session Usage, and their sheets on a phone. */
	hidePanels(): void {
		this.hidePanel();
		this.hideSessionPanel();
		this.hideSheets();
	}

	/** Slides away every sheet this view opened. */
	private hideSheets(): void {
		this.sessionDetailsStore.clear();
		this.sessionSheet?.handle.hide();
		this.contextSheet?.hide();
		this.branchSheet?.hide();
	}

	hideSessionPanel(): void {
		if (!this.sessionPanel) {
			return;
		}
		this.sessionStore.clear();
	}

	private showSessionPanel(): void {
		const summary = this.sessionSummary();
		if (!summary) {
			return;
		}
		this.host.onWillOpenPanel?.();
		this.hidePanel();
		this.sessionStore.clear();

		const panelEl = $('.volt-agent-context-panel');
		const { parent, before } = this.host.getPanelAnchor();
		parent.insertBefore(panelEl, before);
		this.sessionStore.add(floatAboveComposer(panelEl, parent));
		const panel = this.sessionStore.add(new AgentSessionUsagePanel(panelEl, {
			close: () => this.hideSessionPanel(),
			revealTurn: turnId => this.host.revealTurn?.(turnId),
			...(this.host.openSessionAgent ? {
				openAgent: row => {
					if (row.taskId && row.parentId) {
						this.host.openSessionAgent?.(row.parentId, row.taskId);
					}
				},
			} : {}),
		}));
		this.sessionPanel = panel;
		this.sessionPanelEl = panelEl;
		const agents = this.sessionAgents(summary);
		panel.update(summary, this.sessionExtras(summary, agents, this.chatSpendOf(summary, agents)));

		this.sessionStore.add(addDisposableListener(getWindow(panelEl).document, 'mousedown', e => {
			if (!(e.target instanceof Node) || panelEl.contains(e.target) || this.sessionButton.contains(e.target)) {
				return;
			}
			this.hideSessionPanel();
		}, true));
		this.sessionStore.add(addDisposableListener(getWindow(panelEl), 'keydown', e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.hideSessionPanel();
			}
		}));
		this.sessionStore.add(toDisposable(() => {
			panelEl.remove();
			if (this.sessionPanelEl === panelEl) {
				this.sessionPanelEl = undefined;
				this.sessionPanel = undefined;
				this.sessionButton.setAttribute('aria-expanded', 'false');
			}
		}));
		this.sessionButton.setAttribute('aria-expanded', 'true');
	}

	// ---- Phone sheets --------------------------------------------------------------------

	/** One of this view's sheets, kept in `slot` while it is open; `onGone` runs once it is closed or replaced. */
	private openSheet(slot: MutableDisposable<DisposableStore>, handle: IVoltDetailSheet, onGone: () => void): void {
		const store = new DisposableStore();
		store.add(handle);
		store.add(toDisposable(onGone));
		slot.value = store;
		store.add(handle.onDidHide(() => {
			if (slot.value === store) {
				slot.clear();
			}
		}));
	}

	/** Context Usage on a phone: how full the window is as the figure, what fills it, and what to do about it. */
	private showContextSheet(): void {
		if (this.contextSheet) {
			return;
		}
		this.host.onWillOpenPanel?.();
		this.hidePanels();
		void this.refreshOverhead();
		const title = localize('voltAgent.contextUsageTitle', "Context Usage");
		const handle = openVoltDetailSheet({ anchor: this.contextButton, ariaLabel: title, title, className: 'volt-context-usage-sheet' }, this.contextSheetModel(this.snapshot()));
		this.contextSheet = handle;
		this.contextButton.setAttribute('aria-expanded', 'true');
		this.openSheet(this.contextSheetStore, handle, () => {
			if (this.contextSheet === handle) {
				this.contextSheet = undefined;
				this.contextButton.setAttribute('aria-expanded', 'false');
			}
		});
	}

	private contextSheetModel(snapshot: IContextUsageSnapshot): IVoltDetailModel {
		const doc = this.contextButton.ownerDocument;
		const compactState = this.host.compact ? this.host.getCompactState?.() : undefined;
		const tiles: IVoltDetailTile[] = [];
		if (compactState) {
			// While it runs the tile says so; the line under the tiles is for why it cannot start.
			const blocked = compactState.running ? undefined : compactState.blockedReason;
			tiles.push({
				id: 'compact',
				label: compactState.running ? localize('voltAgent.compaction.runningShort', "Compacting") : localize('voltAgent.contextSheet.compactNow', "Compact now"),
				icon: () => createCompactIcon(doc),
				disabled: !!compactState.blockedReason,
				...(blocked ? { disabledReason: blocked } : {}),
				progress: true,
				run: () => this.compactFromSheet(),
			});
		}
		tiles.push({
			id: 'newChat',
			label: localize('voltAgent.contextSheet.newChat', "New chat"),
			icon: Codicon.add,
			run: () => this.newChatFromSheet(),
			closeWhenDone: true,
		});
		// The session's figures are a page further, when the chat has any (and the Usage feature is on).
		if (!this.sessionButton.hidden) {
			tiles.push({
				id: 'details',
				label: localize('voltAgent.contextSheet.details', "Details"),
				icon: () => createSessionUsageIcon(doc),
				run: () => this.showSessionSheet(true),
			});
		}
		return { ...contextSheetFacts(snapshot), tiles };
	}

	/**
	 * Compact now, from the sheet's tile. Resolves when the agent is done: true when the window
	 * shrank (the tile shows a check), false when it ended with nothing to show for it. Rejects
	 * when it could not start; the tile then says why.
	 */
	private compactFromSheet(): Promise<boolean> {
		const state = this.host.compact ? this.host.getCompactState?.() : undefined;
		if (!this.host.compact || !state || state.blockedReason) {
			return Promise.reject(new Error(state?.blockedReason ?? localize('voltAgent.contextSheet.compactUnavailable', "Compacting is unavailable right now")));
		}
		if (this.compactRun) {
			return Promise.resolve(false);
		}
		const usedBefore = this.snapshot().used;
		return new Promise<boolean>((resolve, reject) => {
			this.compactRun = { usedBefore, started: false, resolve, reject };
			this.host.compact?.();
			// A host that cannot say whether it compacts gives the tile nothing to wait for.
			if (!this.host.isCompacting) {
				this.compactRun = undefined;
				resolve(false);
				return;
			}
			this.syncCompactRun();
		});
	}

	/** Follows a compaction the sheet asked for: it has started once the host says so, and is over when the host stops saying so. */
	private syncCompactRun(): void {
		const run = this.compactRun;
		if (!run) {
			return;
		}
		if (this.host.isCompacting?.()) {
			run.started = true;
			return;
		}
		this.compactRun = undefined;
		if (!run.started) {
			run.reject(new Error(localize('voltAgent.contextSheet.compactNotStarted', "Compacting did not start")));
			return;
		}
		run.resolve(this.snapshot().used < run.usedBefore);
	}

	private async newChatFromSheet(): Promise<void> {
		if (this.host.newChatFromHere) {
			await this.host.newChatFromHere();
			return;
		}
		await this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
	}

	/**
	 * Session Usage on a phone: the cost (or the tokens) as the figure, a bar by token kind, rows per
	 * token kind and per model, then the latest turns as a list. `nested`: opened from the Context
	 * Usage sheet, so a back arrow leads to it.
	 */
	private showSessionSheet(nested = false): void {
		if (this.sessionSheet) {
			return;
		}
		const summary = this.sessionSummary();
		if (!summary) {
			return;
		}
		if (!nested) {
			this.host.onWillOpenPanel?.();
			this.hidePanels();
		}
		const title = localize('voltAgent.sessionUsage.title', "Session Usage");
		const spend = this.chatSpendOf(summary, this.sessionAgents(summary));
		const handle = openVoltDetailSheet({
			anchor: this.sessionButton,
			ariaLabel: title,
			title,
			className: 'volt-session-usage-sheet',
			...(nested ? { back: { label: localize('voltAgent.sessionSheet.back', "Back to Context Usage") }, restoreFocus: false } : {}),
		}, this.sessionSheetModel(summary, spend, undefined));
		// The card's token-kind colours (agentEditor.css) paint the bar and the swatches.
		handle.view.element.classList.add('volt-session-usage');
		const sheet: ISessionSheet = { handle, turns: new MutableDisposable<IDisposable>(), turnsKey: '', metric: undefined };
		this.sessionSheet = sheet;
		this.sessionButton.setAttribute('aria-expanded', 'true');
		this.fillSessionSheet(sheet, summary, spend, false);
		this.openSheet(this.sessionSheetStore, handle, () => {
			sheet.turns.dispose();
			if (this.sessionSheet === sheet) {
				this.sessionSheet = undefined;
				this.sessionDetailsStore.clear();
				this.sessionButton.setAttribute('aria-expanded', 'false');
			}
		});
	}

	private sessionSheetModel(summary: ISessionUsageSummary, spend: IAgentChatSpend, wanted: UsageSheetMetric | undefined): IVoltDetailModel {
		const metric = sessionSheetMetric(summary, wanted);
		const priced = sessionIsPriced(summary);
		const doc = this.sessionButton.ownerDocument;
		const tiles: IVoltDetailTile[] = [
			{
				id: 'metric',
				label: metric === 'cost' ? localize('voltAgent.sessionSheet.showTokens', "Show tokens") : localize('voltAgent.sessionSheet.showCost', "Show cost"),
				icon: Codicon.arrowSwap,
				disabled: !priced,
				...(priced ? {} : { disabledReason: localize('voltAgent.sessionUsage.noPrice', "No price known") }),
				run: () => this.toggleSessionSheetMetric(),
			},
			{
				id: 'details',
				label: localize('voltAgent.contextSheet.details', "Details"),
				icon: () => createSessionUsageIcon(doc),
				run: () => this.showSessionDetails(),
			},
			{
				id: 'copy',
				label: localize('voltAgent.sessionSheet.copy', "Copy"),
				icon: Codicon.copy,
				progress: true,
				run: () => this.clipboardService.writeText(sessionSheetSummaryText(summary)),
			},
		];
		const budget = spend.gate.state !== 'off' ? { budgetUsd: spend.budgetUsd, spentUsd: spend.spentUsd } : undefined;
		return { ...sessionSheetFacts(summary, metric, budget), tiles };
	}

	private fillSessionSheet(sheet: ISessionSheet, summary: ISessionUsageSummary, spend: IAgentChatSpend, animate = true): void {
		sheet.handle.view.update(this.sessionSheetModel(summary, spend, sheet.metric));
		const turns = sessionSheetTurns(summary, sheet.metric);
		const key = turns.map(turn => `${turn.index}\t${turn.title}\t${turn.meta}\t${turn.value}`).join('\n');
		if (key !== sheet.turnsKey) {
			sheet.turnsKey = key;
			sheet.turns.value = turns.length ? renderSessionTurnList(this.instantiationService, sheet.handle.view.extra, turns, turn => {
				if (turn.turnId) {
					this.host.revealTurn?.(turn.turnId);
				}
				this.hideSheets();
			}) : undefined;
		}
		sheet.handle.relayout(animate);
	}

	private toggleSessionSheetMetric(): void {
		const sheet = this.sessionSheet;
		const summary = sheet ? this.sessionSummary() : undefined;
		if (!sheet || !summary) {
			return;
		}
		sheet.metric = sessionSheetMetric(summary, sheet.metric) === 'cost' ? 'tokens' : 'cost';
		this.fillSessionSheet(sheet, summary, this.chatSpendOf(summary, this.sessionAgents(summary)));
	}

	/** The full Session Usage card (the chart of every turn, agents, tools) as a page over the sheet. */
	private showSessionDetails(): void {
		const summary = this.sessionSummary();
		if (!summary || this.sessionDetailsPanel) {
			return;
		}
		const store = new DisposableStore();
		const title = localize('voltAgent.sessionSheet.detailsTitle', "Usage Details");
		const sheet = new VoltSheet({
			container: voltSheetContainer(this.sessionButton),
			ariaLabel: title,
			title,
			className: 'volt-session-usage-details-sheet',
			detents: ['large'],
			back: { label: localize('voltAgent.sessionSheet.backToUsage', "Back to Session Usage") },
			restoreFocus: false,
		});
		// Hidden before it is disposed, so its place among the open surfaces (the system Back) is given up.
		store.add(toDisposable(() => sheet.hide()));
		store.add(sheet);
		const panel = store.add(new AgentSessionUsagePanel(append(sheet.body, $('.volt-agent-context-panel')), {
			close: () => sheet.hide(),
			revealTurn: turnId => {
				this.host.revealTurn?.(turnId);
				this.hideSheets();
			},
			...(this.host.openSessionAgent ? {
				openAgent: row => {
					if (row.taskId && row.parentId) {
						const { parentId, taskId } = row;
						this.hideSheets();
						this.host.openSessionAgent?.(parentId, taskId);
					}
				},
			} : {}),
		}));
		const agents = this.sessionAgents(summary);
		panel.update(summary, this.sessionExtras(summary, agents, this.chatSpendOf(summary, agents)));
		this.sessionDetailsPanel = panel;
		store.add(toDisposable(() => {
			if (this.sessionDetailsPanel === panel) {
				this.sessionDetailsPanel = undefined;
			}
		}));
		this.sessionDetailsStore.value = store;
		store.add(sheet.onDidHide(() => {
			if (this.sessionDetailsStore.value === store) {
				this.sessionDetailsStore.clear();
			}
		}));
		sheet.show();
	}

	/** The branch on a phone: what its tooltip and its chevron hold, since a finger cannot hover. */
	private showBranchSheet(): void {
		if (this.branchSheet) {
			return;
		}
		this.host.onWillOpenPanel?.();
		this.hidePanels();
		const title = localize('voltAgent.branchSheet.title', "Branch");
		const handle = openVoltDetailSheet({ anchor: this.branchButton, ariaLabel: title, title, className: 'volt-branch-sheet' }, this.branchSheetModel());
		this.branchSheet = handle;
		this.openSheet(this.branchSheetStore, handle, () => {
			if (this.branchSheet === handle) {
				this.branchSheet = undefined;
			}
		});
	}

	private branchSheetModel(): IVoltDetailModel {
		const { name, detached, worktree, path } = this.host.getBranch();
		const doc = this.branchButton.ownerDocument;
		const text = this.copyText;
		const tiles: IVoltDetailTile[] = [{
			id: 'copy',
			label: localize('voltAgent.branchSheet.copy', "Copy name"),
			icon: Codicon.copy,
			disabled: !text,
			progress: true,
			run: () => text ? this.clipboardService.writeText(text) : false,
		}];
		if (this.host.openMoveMenu) {
			tiles.push({
				id: 'move',
				label: localize('voltAgent.branchSheet.move', "Move chat"),
				icon: () => createWorktreeIcon(doc),
				run: () => this.host.openMoveMenu?.(this.branchButton),
				closeWhenDone: true,
			});
		}
		const rows = [
			{
				label: localize('voltAgent.branchSheet.state', "State"),
				value: name ? localize('voltAgent.branchSheet.onBranch', "On a branch") : detached ? localize('voltAgent.branchSheet.detached', "Detached") : localize('voltAgent.noRepository', "No git repository"),
			},
			{
				label: localize('voltAgent.branchSheet.runsIn', "Runs in"),
				value: worktree ? localize('voltAgent.status.worktree', "Worktree") : localize('voltAgent.branchSheet.checkout', "Your checkout"),
			},
			...(worktree && path ? [{ label: localize('voltAgent.branchSheet.folder', "Folder"), value: path }] : []),
		];
		return {
			hero: name || detached || localize('voltAgent.noBranch', "No branch"),
			heroKind: 'text',
			caption: worktree ? localize('voltAgent.status.worktreeTooltip', "Runs in a worktree") : localize('voltAgent.env.localTooltip', "Runs in your checkout"),
			tiles,
			sections: [{ rows }],
		};
	}

	private fillPopup(popup: IContextPopupRefs, snapshot: IContextUsageSnapshot): void {
		popup.percent.textContent = formatContextFullLabel(snapshot.percent);
		popup.tokens.textContent = formatContextWindowLabel(snapshot.used, snapshot.limit);

		popup.bar.replaceChildren();
		for (const item of snapshot.items) {
			const segment = append(popup.bar, $('.segment'));
			segment.style.background = item.color;
			segment.style.flexGrow = String(Math.max(item.tokens, 1));
			segment.title = `${item.label} · ${formatContextTokens(item.tokens)}`;
		}
		const unused = Math.max(0, snapshot.limit - snapshot.used);
		if (unused > 0 || snapshot.used === 0) {
			const rest = append(popup.bar, $('.segment.unused'));
			rest.style.flexGrow = String(Math.max(unused, 1));
		}

		popup.list.replaceChildren();
		for (const item of snapshot.items) {
			const row = append(popup.list, $('.row'));
			const swatch = append(row, $('span.swatch'));
			swatch.style.background = item.color;
			append(row, $('span.label')).textContent = item.label;
			append(row, $('span.count')).textContent = formatContextTokens(item.tokens);
		}

		const compactState = this.host.compact ? this.host.getCompactState?.() : undefined;
		popup.compact.hidden = !compactState;
		popup.compact.disabled = !!compactState?.blockedReason;
		popup.compact.classList.toggle('running', !!compactState?.running);
		popup.compactLabel.textContent = compactState?.running
			? localize('voltAgent.compaction.running', "Compacting context")
			: localize('voltAgent.compactContext', "Compact context");
		// While it runs the button says so; the note is for why it cannot start.
		const note = compactState?.running ? undefined : compactState?.blockedReason;
		popup.compactNote.hidden = !note;
		popup.compactNote.textContent = note ?? '';
	}

	private createRing(parent: HTMLElement): SVGCircleElement {
		const svg = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 20 20');
		svg.setAttribute('width', '16');
		svg.setAttribute('height', '16');
		svg.setAttribute('aria-hidden', 'true');
		const track = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'circle');
		track.setAttribute('cx', '10');
		track.setAttribute('cy', '10');
		track.setAttribute('r', String(RING_RADIUS));
		track.setAttribute('fill', 'none');
		track.setAttribute('stroke-width', '2.4');
		track.classList.add('track');
		const fill = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'circle');
		fill.setAttribute('cx', '10');
		fill.setAttribute('cy', '10');
		fill.setAttribute('r', String(RING_RADIUS));
		fill.setAttribute('fill', 'none');
		fill.setAttribute('stroke-width', '2.4');
		fill.setAttribute('stroke-linecap', 'round');
		fill.setAttribute('transform', 'rotate(-90 10 10)');
		fill.classList.add('fill');
		svg.appendChild(track);
		svg.appendChild(fill);
		parent.appendChild(svg);
		return fill;
	}

}

const SVG_NS = 'http://www.w3.org/2000/svg';

function statusIcon(doc: Document, paths: readonly string[], circles: readonly [number, number, number][] = []): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
		svg.setAttribute(key, value);
	}
	for (const d of paths) {
		const path = doc.createElementNS(SVG_NS, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	for (const [cx, cy, r] of circles) {
		const circle = doc.createElementNS(SVG_NS, 'circle');
		circle.setAttribute('cx', String(cx));
		circle.setAttribute('cy', String(cy));
		circle.setAttribute('r', String(r));
		svg.appendChild(circle);
	}
	return svg;
}

/** Aria Icons `lucide:fold-vertical`: the conversation folding toward its middle. */
export function createCompactIcon(doc: Document): SVGSVGElement {
	const svg = statusIcon(doc, ['M12 22v-6', 'M12 8V2', 'M4 12H2', 'M10 12H8', 'M16 12h-2', 'M22 12h-2', 'm15 19-3-3-3 3', 'm15 5-3 3-3-3']);
	svg.setAttribute('stroke-width', '1.75');
	return svg;
}

/** A folder with a branch: the project's own checkout. */
function createLocalIcon(doc: Document): SVGSVGElement {
	const svg = statusIcon(doc, [
		'M18 19a5 5 0 0 1-5-5v8',
		'M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5',
	], [[13, 12, 2], [20, 19, 2]]);
	svg.setAttribute('stroke-width', '1.5');
	return svg;
}

/** The worktree mark the new chat's machine picker shows too. */
function createWorktreeIcon(doc: Document): SVGSVGElement {
	const svg = statusIcon(doc, WORKTREE_ICON_PATHS);
	svg.setAttribute('stroke-width', '1.5');
	return svg;
}

interface IContextPopupRefs {
	percent: HTMLElement;
	tokens: HTMLElement;
	bar: HTMLElement;
	list: HTMLElement;
	compact: HTMLButtonElement;
	compactLabel: HTMLElement;
	compactNote: HTMLElement;
}

/**
 * The Context and Session Usage cards hover over the transcript, just above the composer's topmost
 * item (a card, queued prompts, the floating chips), so opening one doesn't push the chat up.
 */
function floatAboveComposer(panel: HTMLElement, composer: HTMLElement): IDisposable {
	panel.classList.add('floating');
	// The transcript drops its fade band while a card is open. A class, not a :has() on the editor:
	// that restyled every paragraph and icon in the window for each node a streaming reply added.
	const editor = composer.closest('.volt-agent-editor');
	editor?.classList.add('has-context-panel');
	const win = getWindow(panel);
	const place = () => {
		const box = composer.getBoundingClientRect();
		let top = box.top;
		for (const child of composer.children) {
			if (child === panel) {
				continue;
			}
			const rect = child.getBoundingClientRect();
			if (rect.height > 0) {
				top = Math.min(top, rect.top);
			}
		}
		panel.style.bottom = `${Math.round(box.bottom - top + 8)}px`;
	};
	place();
	const resizes = new win.ResizeObserver(place);
	resizes.observe(composer);
	for (const child of composer.children) {
		resizes.observe(child);
	}
	// Cards and chips come and go while the card is open.
	const mutations = new win.MutationObserver(() => {
		for (const child of composer.children) {
			resizes.observe(child);
		}
		place();
	});
	mutations.observe(composer, { childList: true });
	return toDisposable(() => {
		resizes.disconnect();
		mutations.disconnect();
		panel.classList.remove('floating');
		if (!editor?.querySelector('.volt-agent-composer > .volt-agent-context-panel.floating')) {
			editor?.classList.remove('has-context-panel');
		}
	});
}
