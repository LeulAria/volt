/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { localize } from '../../../../../nls.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { resolveRunModelRef } from '../../../../services/voltRuntime/common/models/modelAccess.js';
import { modePolicy, normalizeVoltMode, VoltMode } from '../../../../services/voltRuntime/common/modes.js';
import { IAgentOrchestratorService, IOrchPrompt, IOrchStartTurnRequest } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import '../../../../services/voltRuntime/browser/orchestration/agentOrchestratorService.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSendRequest } from '../../../../services/voltRuntime/common/session.js';
import type { IVoltCatalogItem } from '../../../../services/voltRuntime/common/providers.js';
import type { VoltAccessMode } from '../../../../services/voltRuntime/common/access/accessModes.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { AgentRunOn, AgentWorktreeTarget } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { imageAttachmentsFromMentions, resourceAttachmentsFromMentions } from '../composer/agentMentionImages.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IVoltResourceAttachment, MAX_EMBEDDED_RESOURCE_CHARS } from '../../../../services/voltRuntime/common/fileAttachments.js';
import type { IAgentPromptDisplay, IAgentUserMessage } from '../editor/agentEditor.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { AgentHistoryCodec } from '../history/agentHistoryCodec.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { takeTurnDisplay } from './agentTurnDisplays.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { automationRunOf } from '../automations/automationCommands.js';
import { takePageContext } from '../visuals/agentVisualBridge.js';
import { MAX_PINNED_RULES } from '../../../../services/voltRuntime/common/audit/pinnedRules.js';
import { IAgentCheckpointService } from '../review/agentCheckpointService.js';
import { openProgressNote, openProgressOf } from '../../../../services/voltRuntime/common/jobs/agentProgress.js';

/** CLI agents whose access bridge makes them ask Volt before every edit and command under Supervised. */
const ASKING_CLI_AGENTS = new Set(['claude-code', 'codex', 'opencode']);

export { stashTurnDisplay } from './agentTurnDisplays.js';

/** Send options only the chat UI sets, carried by an orchestrator prompt as `host`. */
export interface IAgentPromptHostOptions {
	readonly runOn?: AgentRunOn;
	readonly worktreeTarget?: AgentWorktreeTarget;
	/** The chat's pinned rules when the prompt was sent (possibly none), as written. */
	readonly pinnedRules?: readonly string[];
}

/**
 * A prompt another chat's agent sent (thread_send), started (thread_launch) or forked into
 * (thread_fork), or a fork's changes merged back into it (thread_merge_back), carried as `host`: the
 * transcript shows it as that chat's message, not the user's. `continue`: the user's own queued
 * message, moved out of that chat into a new one.
 */
export interface IAgentThreadSourceHost {
	readonly fromThread: {
		readonly id: string;
		readonly title: string;
		/** `voice`: a voice call's agent sent it (`id` is the call). */
		readonly kind: 'message' | 'launch' | 'fork' | 'merge' | 'continue' | 'voice';
		/** An agent outside Volt (OAuth MCP): `title` is its name and `id` is no chat. */
		readonly external?: boolean;
	};
}

export function threadSourceOf(host: unknown): IAgentThreadSourceHost['fromThread'] | undefined {
	const from = (host as Partial<IAgentThreadSourceHost> | undefined)?.fromThread;
	return from && typeof from.id === 'string' && typeof from.title === 'string'
		? { id: from.id, title: from.title, kind: from.kind === 'launch' || from.kind === 'fork' || from.kind === 'merge' || from.kind === 'continue' || from.kind === 'voice' ? from.kind : 'message', ...(from.external === true ? { external: true } : {}) }
		: undefined;
}

/** The composer's mode labels; the runtime's modes are their lower-case forms. */
export function modeLabel(mode: string | undefined): string {
	const known: Record<VoltMode, string> = { agent: 'Agent', plan: 'Plan', ask: 'Ask', debug: 'Debug', multitask: 'Multitask' };
	return known[normalizeVoltMode(mode)];
}

/** A subagent's chat lives in its parent's project and is listed under it (never in the sidebar). */
export function prepareSubagentChat(history: IAgentHistoryService, sessionContext: IVoltSessionContextService, workspace: IAgentWorkspaceService, childId: string, parentId: string): void {
	history.pinSessionParent(childId, parentId, { subagent: true });
	if (sessionContext.bindingFor(childId)) {
		return;
	}
	const parent = workspace.get(parentId);
	const bound = sessionContext.bindingFor(parentId);
	let project = (bound ? sessionContext.getProject(bound.projectId) : undefined)
		?? (parent?.projectId ? sessionContext.getProject(parent.projectId) : undefined)
		?? sessionContext.activeProject;
	if (!project && parent?.root) {
		try {
			const root = URI.parse(parent.root);
			project = sessionContext.registerProject(root, basename(root));
		} catch {
			project = undefined;
		}
	}
	if (project) {
		attachSessionToProject(sessionContext, workspace, history, childId, project);
	}
}

/**
 * Starts the orchestrator's turns in the chats they belong to: builds the transcript messages
 * through the chat's session controller (a panel may or may not show it), takes the checkpoint,
 * and hands the prompt to the runtime.
 */
export class AgentTurnHostContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentTurnHost';

	private readonly codec: AgentHistoryCodec;

	constructor(
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentCheckpointService private readonly checkpoints: IAgentCheckpointService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly workspace: IAgentWorkspaceService,
		@ILogService private readonly logService: ILogService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this.codec = new AgentHistoryCodec(history);
		this._register(orchestrator.setTurnHost({
			startTurn: request => this.startTurn(request),
			steer: (threadId, prompt, steerId) => this.steer(threadId, prompt, steerId),
			prepareChild: (childId, parentId) => this.prepareChild(childId, parentId),
		}));
	}

	private async startTurn(request: IOrchStartTurnRequest): Promise<string | undefined> {
		const { threadId, turn, thread } = request;
		const input = AgentEditorInput.acquire(threadId, this.instantiationService);
		try {
			await input.ensureLoaded();
		} catch (err) {
			this.logService.warn('[volt orchestrator] could not load the chat before its turn', err);
		}
		if (!request.isCurrent()) {
			return undefined;
		}
		const display = takeTurnDisplay(turn.id) ?? await this.thawDisplay(turn.prompt.display);
		const mode = modeLabel(turn.prompt.mode ?? input.chosenMode ?? input.restoredMode);
		// A turn Volt continued after a restart reads as a system row, like a subagent report.
		const restarted = turn.kind === 'resume' && (turn.prompt.display as { notification?: unknown } | undefined)?.notification === true;
		// Another chat's agent wrote it: a message bubble marked with that chat, not a system row.
		const fromThread = threadSourceOf(turn.prompt.host);
		const origin: IAgentUserMessage['origin'] = fromThread ? undefined : turn.kind === 'notification' || restarted ? 'notification' : turn.kind === 'brief' ? 'brief' : undefined;
		const controller = input.controller;
		// The first turn after the chat changed models carries the handoff: the divider, and the brief the
		// previous model wrote for this one (the runtime recaps the conversation itself).
		const latest = thread.handoffs.at(-1);
		const handoff = latest && !input.messages.some(message => message.kind === 'user' && message.handoff?.at === latest.at) ? latest : undefined;
		const base = handoff?.brief
			? `[Volt] ${handoff.fromLabel ?? 'The previous model'} handed this conversation to you. Its brief:\n<handoff_brief>\n${handoff.brief}\n</handoff_brief>\n\n${turn.prompt.text}`
			: turn.prompt.text;
		// What the user set in the chat's interactive pages since the agent last read it.
		const pageState = takePageContext(threadId);
		// A Progress list left open goes with the prompt, so whichever model runs now can close it. A
		// slash command goes alone: the text after it would be read as its arguments.
		const progressNote = base.trimStart().startsWith('/') ? undefined : openProgressNote(openProgressOf(threadId));
		const text = [base, pageState, progressNote].filter(Boolean).join('\n\n');
		controller.beginTurn({
			turnId: turn.id,
			text,
			display: display ?? (text !== turn.prompt.text ? { text: turn.prompt.text } : undefined),
			mode,
			...(origin ? { origin } : {}),
			...(turn.taskIds ? { taskIds: turn.taskIds } : {}),
			...(handoff ? { handoff: { ...(handoff.fromLabel ? { fromLabel: handoff.fromLabel } : {}), toLabel: handoff.toLabel, at: handoff.at, by: handoff.by, ...(handoff.reason ? { reason: handoff.reason } : {}) } } : {}),
			...(automationRunOf(turn.prompt.host) ? { scheduled: { ...automationRunOf(turn.prompt.host)! } } : {}),
			...(fromThread ? { fromThread } : {}),
		});
		if (turn.kind === 'brief' && thread.title) {
			// A subagent's chat is named after its task, not after the framing its model reads.
			this.history.open(threadId).setMeta({ title: thread.title });
		}
		// What the user typed runs on the composer's model (Auto: the runtime's). Everything Volt starts on
		// its own (schedules, reviews, fixes, notifications, handoffs) names a model, else the chat's, else
		// the last one the user picked; it never falls back to the catalog's first entry.
		const typed = turn.kind === 'prompt' && !handoff && !fromThread && !automationRunOf(turn.prompt.host);
		const ref = typed
			? turn.prompt.modelRef
			: resolveRunModelRef({ explicit: turn.prompt.modelRef, chat: thread.modelRef, lastUsed: this.runtime.getActiveCatalogRef() }, this.runtime.listCatalog());
		if (!typed && !ref) {
			controller.endUnstartedTurn(turn.id, localize('agentTurnHost.noModel', "No model is set for this run. Pick a model for the chat, then send again."));
			return undefined;
		}
		await this.beginCheckpoint(threadId, turn.id, ref, request.subagent === 'readonly' || !modePolicy(normalizeVoltMode(mode)).allowWrites);
		if (!request.isCurrent()) {
			controller.endUnstartedTurn(turn.id, undefined);
			return undefined;
		}
		if (typed && ref) {
			// The model the user sent on is the one the next new chat starts on.
			void this.runtime.setActiveCatalogRef(ref);
		}
		const host = (turn.prompt.host ?? {}) as IAgentPromptHostOptions;
		const images = imageAttachmentsFromMentions(display?.mentions);
		const resources = await this.resourcesFor(display);
		if (!request.isCurrent()) {
			controller.endUnstartedTurn(turn.id, undefined);
			return undefined;
		}
		const send: IVoltSendRequest = {
			text,
			mode: normalizeVoltMode(mode),
			...(ref ? { providerRef: ref } : {}),
			...(turn.prompt.options ? { options: turn.prompt.options } : ref ? { options: this.runtime.getModelOptions(ref) } : {}),
			...(host.runOn ? { runOn: host.runOn } : {}),
			...(host.worktreeTarget ? { worktreeTarget: host.worktreeTarget } : {}),
			...(Array.isArray(host.pinnedRules) ? { pinnedRules: host.pinnedRules.filter((rule): rule is string => typeof rule === 'string').slice(0, MAX_PINNED_RULES) } : {}),
			...(images.length ? { images } : {}),
			...(resources.length ? { resources } : {}),
			...(request.subagent ? { subagent: request.subagent } : {}),
		};
		try {
			const runId = await this.runtime.send(threadId, send);
			this.recordModel(threadId, ref);
			return runId;
		} catch (err) {
			controller.endUnstartedTurn(turn.id, err instanceof Error ? err.message : String(err));
			throw err;
		}
	}

	/** Attached files as resources; a folded paste carries its text (read from its saved copy). */
	private async resourcesFor(display: IAgentPromptDisplay | undefined): Promise<IVoltResourceAttachment[]> {
		return Promise.all(resourceAttachmentsFromMentions(display?.mentions).map(async ({ pasted, ...resource }) => {
			if (!pasted || (resource.size ?? 0) > MAX_EMBEDDED_RESOURCE_CHARS * 3) {
				return resource;
			}
			try {
				const text = (await this.fileService.readFile(URI.parse(resource.uri))).value.toString();
				return { ...resource, text };
			} catch {
				return resource;
			}
		}));
	}

	/** The model a chat last ran on, for its sidebar row: written to its history when it changes. */
	private recordModel(threadId: string, ref: string | undefined): void {
		const effective = ref ?? this.runtime.getOrCreateSession(threadId).providerRef;
		const label = effective ? this.runtime.listCatalog().find(item => item.ref === effective)?.label : undefined;
		if (label && this.history.get(threadId)?.model !== label) {
			this.history.open(threadId).setMeta({ model: label });
		}
	}

	private async steer(threadId: string, prompt: IOrchPrompt, steerId: string): Promise<boolean> {
		if (!this.runtime.canSteer(threadId)) {
			return false;
		}
		// The steer id is the composer's turn id: its live display (a pasted image's bytes) is stashed
		// under it, else the stored copy is read back. Without it the steer showed only the chip's name.
		const display = takeTurnDisplay(steerId) ?? await this.thawDisplay(prompt.display);
		const images = imageAttachmentsFromMentions(display?.mentions);
		if (!await this.runtime.steerAsync(threadId, prompt.text, images)) {
			return false;
		}
		const shown = display?.text.trim() ? display.text.trim() : prompt.text;
		AgentEditorInput.acquire(threadId, this.instantiationService).controller.recordSteer(shown, display?.text.trim() ? display.mentions : undefined);
		return true;
	}

	private prepareChild(childId: string, parentId: string): void {
		prepareSubagentChat(this.history, this.sessionContext, this.workspace, childId, parentId);
	}

	private async thawDisplay(stored: unknown): Promise<IAgentPromptDisplay | undefined> {
		if (!stored || typeof stored !== 'object' || typeof (stored as { text?: unknown }).text !== 'string') {
			return undefined;
		}
		const raw = stored as { text: string; mentions?: unknown };
		const mentions = await this.codec.thawMentions(raw.mentions).catch(() => undefined);
		return { text: raw.text, ...(mentions?.length ? { mentions } : {}) };
	}

	/**
	 * Snapshots the files before a turn runs. Where every change the turn makes waits on the
	 * chat's write gate, the snapshot becomes that gate and the prompt goes out at once; otherwise
	 * the send waits for it (bounded by the checkpoint service to about 2 s). Nothing is waited on
	 * when the last turn's after-snapshot still matches the project.
	 *
	 * A read-only turn (a research or review subagent, see `subagentProfileForTask`, or any turn in
	 * a mode that cannot write: Ask, Plan) changes no files, so its prompt never waits for the
	 * snapshot: under Full access each one waited 1.0-2.4 s for git (siblings in one repository queue
	 * on its index) before its prompt went out.
	 */
	private async beginCheckpoint(sessionId: string, turnId: string, ref: string | undefined, readOnly: boolean): Promise<void> {
		try {
			await this.checkpoints.beginTurn(sessionId, turnId, { writesGated: this.writesWaitForGate(sessionId, ref, readOnly) });
		} catch (err) {
			// A missed snapshot only disables Restore for this turn; the run goes ahead.
			this.logService.warn('[volt orchestrator] checkpoint before turn failed', err);
		}
	}

	/**
	 * Whether every change this turn makes to the files waits on its write gate. Volt's own loop
	 * gates each mutating tool, and a CLI agent that Supervised makes ask before it edits or runs a
	 * command waits for the answer, which waits for the gate. A CLI agent allowed to act on its own
	 * (Auto, Full access; Claude and Codex also edit in-process under Auto-accept edits), one whose
	 * own mode decides (Cursor), or a model not known yet can change files before Volt hears of
	 * it: its checkpoint is taken before the prompt goes out.
	 */
	private writesWaitForGate(sessionId: string, ref: string | undefined, readOnlySubagent: boolean): boolean {
		const effective = ref ?? this.runtime.getOrCreateSession(sessionId).providerRef;
		const item = effective ? this.runtime.listCatalog().find(candidate => candidate.ref === effective) : undefined;
		return turnWritesGated(item, this.runtime.getAccessMode(sessionId), readOnlySubagent);
	}
}

/** See `AgentTurnHostContribution.writesWaitForGate`; `readOnlySubagent` (a research or review subagent) changes no files. */
export function turnWritesGated(item: Pick<IVoltCatalogItem, 'kind' | 'providerId'> | undefined, accessMode: VoltAccessMode, readOnlySubagent = false): boolean {
	if (readOnlySubagent || item?.kind === 'model') {
		return true;
	}
	return !!item && ASKING_CLI_AGENTS.has(item.providerId) && accessMode === 'supervised';
}

registerWorkbenchContribution2(AgentTurnHostContribution.ID, AgentTurnHostContribution, WorkbenchPhase.AfterRestored);
