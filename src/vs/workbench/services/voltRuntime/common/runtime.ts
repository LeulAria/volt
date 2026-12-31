/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { IVoltSandboxSettings } from '../../../../platform/voltSandbox/common/sandboxPolicy.js';
import type { VoltExecReason } from '../../../../platform/voltStdio/common/voltStdio.js';
import type { IChatExec } from './execContext.js';
import { VoltAccessMode } from './access/accessModes.js';
import { AccessDecisionScope, IAccessRequest, IExecutionReceipt, IPermissionRule, PermissionEffect } from './access/accessTypes.js';
import type { IHandoffActivity } from './contextHandoff.js';
import { IVoltEventEnvelope } from './events.js';
import { VoltMode } from './modes.js';
import { IVoltModelOptions } from './models/modelOptions.js';
import { IAgentDetectResult, IVoltCatalogItem, IVoltProviderStatus } from './providers.js';
import { IProviderProfile, IProviderProfileDraft } from './profiles.js';
import { IVoltImageAttachment, IVoltSendRequest, IVoltSession } from './session.js';
import { IVoltModelAccess } from './models/modelAccess.js';
import type { IHumanAction } from './harness/humanLoop.js';
import type { IAgentQuestionRequest, IAgentQuestionResponse } from './questions.js';
import type { IRunMetrics } from './harness/runMetrics.js';
import type { IVoltMcpApprovalRecord, IVoltMcpServerSpec } from './harness/mcpApprovals.js';

export const IAgentRuntimeService = createDecorator<IAgentRuntimeService>('agentRuntimeService');

export const OPEN_VOLT_SETTINGS_COMMAND_ID = 'workbench.action.openVoltSettings';
/** Project Settings for a project id or root URI; asks which project without one. */
export const VOLT_PROJECT_SETTINGS_COMMAND_ID = 'volt.projects.settings';

export interface IVoltTaskModels {
	agent?: string;
	plan?: string;
	ask?: string;
	explore?: string;
	/** Dedicated Tab-prediction model. Falls back to the active composer model (D21). */
	tab?: string;
	/** Model for chat titles and other generated text. Falls back to the chat's own model. */
	title?: string;
	/** Model for commit messages and pull request titles and descriptions. Falls back to the text generation model. */
	git?: string;
}

/** An MCP server from the project or user config, and how its connection is doing. */
export interface IVoltMcpServerStatus {
	readonly name: string;
	/** Configured in the project (`.cursor/mcp.json`, ...) or in the home folder. */
	readonly scope: 'project' | 'user';
	/** `idle`: configured but not started yet (servers start with the first run that needs tools). */
	readonly state: 'idle' | 'connecting' | 'ready' | 'error';
	/** `error` only: why the last attempt failed, in words for a hover. */
	readonly error?: string;
	/** `error` only: the server asks for a sign-in (OAuth) Volt cannot do yet, rather than being broken. */
	readonly needsAuth?: boolean;
	/**
	 * Project servers only: whether Volt may start it. `needed` (never decided), `changed` (decided
	 * for another command), `untrusted` (approved, but the folder is not trusted), `denied`.
	 */
	readonly approval?: VoltMcpApprovalState;
}

export type VoltMcpApprovalState = 'approved' | 'needed' | 'changed' | 'untrusted' | 'denied';

/** A project MCP server waiting for the user's decision (the composer's approval card). */
export interface IVoltMcpApprovalRequest {
	/** The folder the chat works in; its real path is {@link realRoot}. */
	readonly root: URI;
	readonly realRoot: string;
	readonly name: string;
	readonly digest: string;
	readonly approval: Exclude<VoltMcpApprovalState, 'approved' | 'denied'>;
	readonly spec: IVoltMcpServerSpec;
	/** The configuration file, relative to the folder. */
	readonly file: string;
	/** What the last decision was made for, when the server changed since. */
	readonly previous?: IVoltMcpServerSpec;
}

/** A message of a chat's model transcript as history restores it. */
export interface IVoltSeedMessage {
	readonly role: 'user' | 'assistant';
	readonly content: string;
	readonly model?: string;
	readonly activity?: IHandoffActivity;
	readonly compacted?: boolean;
}

export interface IVoltSeedOptions {
	readonly forkedFrom?: string;
	/**
	 * The chat was imported from another agent's history: the CLI session that holds all of
	 * `messages`, which the chat's first prompt carries on from when it goes to that agent.
	 */
	readonly imported?: { readonly providerId: string; readonly sessionId: string } | true;
	readonly continuedFrom?: {
		readonly id: string;
		readonly title: string;
		/** That chat was still running its last turn. */
		readonly live?: boolean;
	};
}

export interface IVoltCompactionPlan {
	readonly kind: 'native' | 'handoff';
	/** `handoff`: estimated tokens the conversation compacts to. */
	readonly tokens?: number;
	/** The model the chat compacts for. */
	readonly label?: string;
}

/** A command a CLI agent runs in the background by itself (Claude's `run_in_background` Bash). */
export interface IVoltAgentBackgroundTask {
	/** The chat it belongs to (a subagent's task belongs to its parent chat). */
	readonly chatId: string;
	readonly taskId: string;
	readonly label: string;
	readonly state: 'running' | 'completed' | 'failed' | 'stopped';
	/** How it ended, once it did. */
	readonly summary?: string;
	/** Where the agent writes its output, for reading and tailing. */
	readonly outputFilePath?: string;
}

export interface IAgentPrewarmOptions {
	/**
	 * Stop the warm agent if no chat takes it within this long (default: minutes). A prewarm without
	 * it, or with a longer one, before then keeps it that long instead: a chat the window restored
	 * warms for a short while, and the user's first key or click keeps it.
	 */
	readonly ttlMs?: number;
	/**
	 * Only keep the chat's live agent: its idle stop counts from now. Starts nothing for a chat whose agent
	 * is stopped (the user reading the reply keeps the agent a follow-up needs; reading an old chat starts none).
	 */
	readonly keepOnly?: boolean;
}

export interface IAgentRuntimeService extends IVoltModelAccess {
	readonly _serviceBrand: undefined;
	readonly onDidChangeCatalog: Event<void>;
	readonly onDidChangeProfiles: Event<void>;
	readonly onDidChangeProviderStatus: Event<void>;
	readonly onDidChangeAccess: Event<void>;
	/** A CLI agent started, updated or ended a command it runs in the background on its own. */
	readonly onDidChangeAgentBackgroundTask: Event<IVoltAgentBackgroundTask>;
	/** Stops a CLI agent's background command without cancelling its turn. */
	stopAgentBackgroundTask(chatId: string, taskId: string): Promise<void>;

	getOrCreateSession(key: string): IVoltSession;
	/**
	 * Restore a session's model transcript from durable history when it has none yet. `forkedFrom`
	 * marks a fork, so its first agent is briefed as one. `continuedFrom` marks a new chat started
	 * from another chat's queued message: `messages` are that chat's, and its first agent gets them
	 * as a condensed handoff (also on a model Volt runs itself, which would otherwise read them whole).
	 */
	seedSession(key: string, messages: readonly IVoltSeedMessage[], options?: IVoltSeedOptions): void;
	/**
	 * Lets go of an idle chat's heavy state (its model transcript, file ledger, agent processes),
	 * for a chat the orchestrator forgot. Its text history stays; if it runs again, the transcript
	 * comes back from its journal on disk. Nothing happens while it runs.
	 */
	releaseSession(key: string): void;
	/**
	 * How `/compact` would run in this chat on `providerRef` now: the agent's own (`native`: Claude
	 * Code's `/compact`, Codex's, or Volt's summarizer for native models), or Volt's handoff summary
	 * and a fresh session (`handoff`, with its estimated size). Undefined when there is nothing to compact.
	 */
	compactionPlan(sessionId: string, providerRef: string | undefined): IVoltCompactionPlan | undefined;
	/**
	 * The user rewrote history: keep only the first `userTurns` user messages (and the replies
	 * between them). Model-side transcripts are cut to match, so the old turns are forgotten.
	 */
	truncateSession(sessionId: string, userTurns: number): void;
	/**
	 * Stops the chat's agent so its next prompt starts a fresh one, which reads skills, plugins,
	 * MCP servers and rules again and gets the conversation as a recap. Also drops what a fresh
	 * agent would otherwise reuse (parked spares, cached skills, failed MCP servers).
	 * False, with nothing changed, while a run is active, unless `cancel` stops that run first.
	 */
	restartAgent(sessionId: string, options?: { readonly cancel?: boolean }): Promise<boolean>;
	/**
	 * Starts the selected ACP agent ahead of the first message. For a native model, fills what a
	 * send reads before its request (skills, rules, memory, hooks, the API key) and starts MCP servers.
	 */
	prewarmAgent(sessionId: string, providerRef: string | undefined, mode: VoltMode, options?: IAgentPrewarmOptions): void;
	/** Restore the checkout a chat already created, so a reload does not fall through to the open folder. */
	rememberWorktree(sessionId: string, path: string | undefined, branch: string | undefined): void;
	/**
	 * A worktree of `repoRoot` made ahead (with a warm agent in it) for a worktree subagent, at the
	 * repository's HEAD; undefined when there is none. Each worktree task of `parentSessionId` warms
	 * worktrees for the parts its request names that have not started yet.
	 */
	takeWorktreeSpare?(repoRoot: string, parentSessionId?: string): Promise<{ readonly path: string; readonly branch: string } | undefined>;
	/**
	 * The chat moved to another checkout (`path` undefined: the project's own). Its next turn runs
	 * there: an ACP agent resumes its session in the new folder when it can, else a fresh one is
	 * briefed with the conversation. `note` opens that turn for the model; `announce` is the
	 * transcript notice it starts with. Refused while a turn runs.
	 */
	relocate(sessionId: string, path: string | undefined, branch: string | undefined, note: { readonly model: string; readonly announce: string }): boolean;
	/** The checkout a chat works in now: its worktree, else the project folder. */
	workingFolder(sessionId: string): string | undefined;
	send(sessionId: string, request: IVoltSendRequest): Promise<string>;
	/** A run that takes messages between steps is live in this chat (native loop, or an ACP agent with steering). */
	canSteer(sessionId: string): boolean;
	/** The chat's live agent advertised the slash command `/name` (e.g. `compact`). */
	supportsCommand(sessionId: string, name: string): boolean;
	/**
	 * Sends `text` into the live native run, which reads it before its next step. Not a user turn:
	 * `truncateSession` does not count it. False (nothing sent) when no native run is live.
	 */
	steer(sessionId: string, text: string): boolean;
	/**
	 * Like `steer`, for any agent that takes messages mid-turn: the native loop's inbox, or an ACP
	 * agent's `_session/steering` (Claude, Codex). Resolves false when nothing took it. The native
	 * loop's inbox takes text only, so a steer with images is refused there.
	 */
	steerAsync(sessionId: string, text: string, images?: readonly IVoltImageAttachment[]): Promise<boolean>;
	cancel(sessionId: string): Promise<void>;
	pause(sessionId: string): Promise<void>;
	resume(sessionId: string): Promise<void>;
	forkSession(sessionId: string): Promise<string>;
	redirect(sessionId: string, text: string): Promise<string>;
	applyHuman(sessionId: string, action: IHumanAction): Promise<void>;
	onEvent(sessionId: string, listener: (e: IVoltEventEnvelope) => void): IDisposable;
	/** The chat a session id belongs to: itself, or the chat that adopted a warm spare agent running under that alias. */
	chatFor(sessionId: string): string;
	/** Every event from every session, after its own listeners ran. */
	readonly onDidEmit: Event<IVoltEventEnvelope>;

	listCatalog(): IVoltCatalogItem[];
	isCatalogLoading(): boolean;
	listProfiles(): IProviderProfile[];
	upsertProfile(draft: IProviderProfileDraft, secret?: string): Promise<IProviderProfile>;
	deleteProfile(id: string): Promise<void>;
	setModelEnabled(ref: string, enabled: boolean): Promise<void>;
	isModelEnabled(ref: string): boolean;
	getTaskModels(): IVoltTaskModels;
	setTaskModel(slot: keyof IVoltTaskModels, ref: string | undefined): Promise<void>;
	getModeProfile(mode: VoltMode): string | undefined;
	setModeProfile(mode: VoltMode, profileId: string | undefined): Promise<void>;
	refreshCatalog(): Promise<void>;
	detectAgents(): Promise<IAgentDetectResult[]>;

	listProviderStatuses(): IVoltProviderStatus[];
	refreshProviders(): Promise<void>;
	setProfileEnabled(profileId: string, enabled: boolean): Promise<void>;
	getLastProviderCheck(): number | undefined;
	getHealthCheckInterval(): number;
	setHealthCheckInterval(seconds: number): Promise<void>;

	getModelOptions(ref: string): IVoltModelOptions;
	setModelOptions(ref: string, options: IVoltModelOptions): Promise<void>;

	/** The chat's access mode, or the default (Settings) without a chat or when it never picked one. */
	getAccessMode(sessionId?: string): VoltAccessMode;
	/** With a chat, sets that chat's mode only; without one, sets the default for every other chat. */
	setAccessMode(mode: VoltAccessMode, sessionId?: string): Promise<void>;
	/** The chat's OS sandbox, or the default for chats that never set one. */
	getSandboxSettings(sessionId: string): IVoltSandboxSettings;
	/**
	 * Who a process Volt starts for this chat runs for, and the chat's sandbox (with its own rules
	 * and its checkout as the workspace) when it has one. Spread into every spawn and command.
	 */
	chatExec(sessionId: string, reason: VoltExecReason, providerId?: string): IChatExec;
	setSandboxSettings(sessionId: string, settings: IVoltSandboxSettings): Promise<void>;
	/** The chat's running agent process on the execution host, when it has one: a denial card names it (P4). */
	sandboxProcessId?(sessionId: string): string | undefined;
	getDefaultSandboxSettings(): IVoltSandboxSettings;
	setDefaultSandboxSettings(settings: IVoltSandboxSettings): Promise<void>;
	respondToAccessRequest(requestId: string, effect: Extract<PermissionEffect, 'allow' | 'deny'>, scope?: AccessDecisionScope, pattern?: string): void;
	/** Questions an agent is waiting on in this chat, oldest first. */
	getPendingQuestions(sessionId: string): readonly IAgentQuestionRequest[];
	/** False when no agent is still waiting for these answers (its turn ended); send them as a message instead. */
	respondToQuestions(requestId: string, response: IAgentQuestionResponse): boolean;
	/** Fires with the session id when its pending questions change. */
	readonly onDidChangeQuestions: Event<string>;
	listPendingAccessRequests(sessionId?: string): IAccessRequest[];
	listReceipts(sessionId?: string): IExecutionReceipt[];
	listProjectRules(): IPermissionRule[];
	setProjectRules(rules: IPermissionRule[]): Promise<void>;
	listSavedApprovals(): IPermissionRule[];
	revokeSavedApproval(index: number): Promise<void>;

	/**
	 * Timings and meters of recent finished runs, newest last (send to prepared, agent ready,
	 * prompt, first event, first text, end; tools, retries, stalls, loops, compactions).
	 */
	getRunMetrics(sessionId?: string): readonly IRunMetrics[];

	/** MCP servers configured for the project and the user, with their connection state. */
	listMcpServers(root: URI | undefined): Promise<readonly IVoltMcpServerStatus[]>;

	/**
	 * The project MCP servers of the chat's folder that wait for the user's approval, for the model
	 * the composer would send to (none for CLI agents, which read their configuration themselves, or
	 * in a mode without MCP). Starts nothing.
	 */
	listMcpApprovalRequests(sessionId: string, providerRef: string | undefined, mode: VoltMode): Promise<readonly IVoltMcpApprovalRequest[]>;

	/**
	 * Records the user's decision for a project server. Refused when the server's configuration no
	 * longer has `digest` (it changed after the card was drawn). The caller asks for Workspace Trust first.
	 */
	decideMcpServer(root: URI, name: string, digest: string, allow: boolean): Promise<void>;

	/** Every decision on project MCP servers, all folders. */
	listMcpApprovals(): Promise<readonly IVoltMcpApprovalRecord[]>;

	/** Forgets the decision on a project server (every server of the folder without `name`) and stops it. */
	revokeMcpApproval(realRoot: string, name?: string): Promise<void>;

	/**
	 * One small tool-less call for generated text (commit messages, pull request descriptions):
	 * the text generation model when one is set in Settings, else the chat's model, else the first
	 * enabled one. The `git` slot tries the git text model first. With `ref`, that model or agent writes it
	 * (an agent in its print mode, else in one text-only session). Undefined when no model answered.
	 */
	generateText(prompt: string, options?: IVoltGenerateTextOptions): Promise<string | undefined>;
}

export interface IVoltGenerateTextOptions {
	readonly sessionId?: string;
	readonly timeoutMs?: number;
	readonly slot?: 'title' | 'git';
	/** The catalog model or agent that writes the text, in place of the text generation model. */
	readonly ref?: string;
	/** What the writer is, when it is not naming a chat or writing git text. */
	readonly systemPrompt?: string;
}
