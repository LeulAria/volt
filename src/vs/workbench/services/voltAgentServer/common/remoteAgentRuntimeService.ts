/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { DEFAULT_ACCESS_MODE, VoltAccessMode } from '../../voltRuntime/common/access/accessModes.js';
import { AccessDecisionScope, IAccessRequest, IExecutionReceipt, IPermissionRule, PermissionEffect } from '../../voltRuntime/common/access/accessTypes.js';
import { IVoltEvent, IVoltEventEnvelope } from '../../voltRuntime/common/events.js';
import type { IHumanAction } from '../../voltRuntime/common/harness/humanLoop.js';
import type { IRunMetrics } from '../../voltRuntime/common/harness/runMetrics.js';
import { IVoltModelOptions } from '../../voltRuntime/common/models/modelOptions.js';
import { VoltMode } from '../../voltRuntime/common/modes.js';
import { IProviderProfile, IProviderProfileDraft } from '../../voltRuntime/common/profiles.js';
import { IAgentDetectResult, IModelMessage, IVoltCatalogItem, IVoltProviderStatus } from '../../voltRuntime/common/providers.js';
import type { IAgentQuestionRequest, IAgentQuestionResponse } from '../../voltRuntime/common/questions.js';
import { IAgentPrewarmOptions, IAgentRuntimeService, IVoltAgentBackgroundTask, IVoltCompactionPlan, IVoltGenerateTextOptions, IVoltMcpApprovalRequest, IVoltMcpServerStatus, IVoltSeedMessage, IVoltSeedOptions, IVoltTaskModels } from '../../voltRuntime/common/runtime.js';
import type { IVoltMcpApprovalRecord } from '../../voltRuntime/common/harness/mcpApprovals.js';
import { DEFAULT_SANDBOX_SETTINGS, IVoltSandboxSettings, sandboxWorkspaceRoots } from '../../../../platform/voltSandbox/common/sandboxPolicy.js';
import type { VoltExecReason } from '../../../../platform/voltStdio/common/voltStdio.js';
import { chatExec, IChatExec } from '../../voltRuntime/common/execContext.js';
import { PredictorTask } from '../../voltRuntime/common/prediction/predictorSkill.js';
import { IVoltImageAttachment, IVoltSendRequest, IVoltSession } from '../../voltRuntime/common/session.js';
import { equals } from '../../../../base/common/objects.js';
import { localize } from '../../../../nls.js';
import { OptimisticEntityStore } from '../../voltRuntime/common/optimistic/optimisticEntityStore.js';
import { IVoltOptimisticService } from '../../voltRuntime/common/optimistic/voltOptimistic.js';
import { IAgentServerClientService } from './agentServerClient.js';
import { bindOptimisticToAgentServer } from './agentServerOptimistic.js';

const ACTIVE_CATALOG_REF = 'activeCatalogRef';
const MODEL_OPTIONS = 'modelOptions';
/**
 * The server publishes its `runtime` values a moment after it answers a change to them: a change
 * made here stays shown at most this long after the answer, until the values that have it arrive.
 */
const RUNTIME_SETTLE_MS = 2000;

/** What the server publishes per chat in the `sessions` collection. */
export interface IRemoteSessionSummary extends Omit<IVoltSession, 'messages'> {
	readonly userTurns: number;
	readonly canSteer: boolean;
	readonly commands: readonly string[];
	/** The chat a warm-pool alias stands for. */
	readonly chat?: string;
	/** The checkout the chat works in now (its worktree, else the project folder). */
	readonly workingFolder?: string;
	readonly sandbox?: IVoltSandboxSettings;
	/** The chat's access mode (its own, or the default). */
	readonly accessMode?: VoltAccessMode;
	/** How `/compact` would run on the chat's own model now. */
	readonly compaction?: IVoltCompactionPlan;
}

/** The {@link IVoltSession} fields the server's summary carries; handed-out sessions follow them. */
const SESSION_FIELDS = ['conversationId', 'mode', 'providerRef', 'profileId', 'activeRun', 'lastLane', 'paused', 'worktreePath', 'worktreeBranch'] as const satisfies readonly (keyof IVoltSession)[];

const CATALOG_KEYS = new Set(['catalog', 'catalogLoading']);
const PROFILE_KEYS = new Set(['profiles', 'taskModels', 'modeProfiles', 'enabledModels', 'modelOptions']);
const STATUS_KEYS = new Set(['providerStatuses', 'lastProviderCheck', 'healthInterval']);
const ACCESS_KEYS = new Set(['accessMode', 'defaultSandbox', 'projectRules', 'savedApprovals', 'receipts']);

/**
 * The agent runtime of the agent server, as this window sees it. Getters read the mirrored
 * `runtime`, `sessions`, `questions` and `access` collections; everything that acts is a call;
 * run events arrive on the `runtime.event` stream.
 */
export class RemoteAgentRuntimeService extends Disposable implements IAgentRuntimeService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeCatalog = this._register(new Emitter<void>());
	readonly onDidChangeCatalog = this._onDidChangeCatalog.event;
	private readonly _onDidChangeProfiles = this._register(new Emitter<void>());
	readonly onDidChangeProfiles = this._onDidChangeProfiles.event;
	private readonly _onDidChangeProviderStatus = this._register(new Emitter<void>());
	readonly onDidChangeProviderStatus = this._onDidChangeProviderStatus.event;
	private readonly _onDidChangeAccess = this._register(new Emitter<void>());
	readonly onDidChangeAccess = this._onDidChangeAccess.event;
	private readonly _onDidChangeQuestions = this._register(new Emitter<string>());
	readonly onDidChangeQuestions = this._onDidChangeQuestions.event;
	private readonly _onDidChangeActiveCatalog = this._register(new Emitter<void>());
	readonly onDidChangeActiveCatalog = this._onDidChangeActiveCatalog.event;
	private readonly _onDidEmit = this._register(new Emitter<IVoltEventEnvelope>());
	readonly onDidEmit: Event<IVoltEventEnvelope> = this._onDidEmit.event;
	private readonly _onDidChangeAgentBackgroundTask = this._register(new Emitter<IVoltAgentBackgroundTask>());
	readonly onDidChangeAgentBackgroundTask: Event<IVoltAgentBackgroundTask> = this._onDidChangeAgentBackgroundTask.event;

	private readonly listeners = new Map<string, Set<(e: IVoltEventEnvelope) => void>>();
	/** Session objects handed out, updated in place as the server's summaries change. */
	private readonly sessions = new Map<string, IVoltSession>();
	private readonly requested = new Set<string>();
	/** Each chat's access mode and sandbox as last mirrored, so a change of them redraws access pickers. */
	private readonly accessSeen = new Map<string, string>();
	/** `/compact` plans for a model other than the chat's own, by chat and model, asked of the server once per transcript length. */
	private readonly compactionPlans = new Map<string, { readonly key: string; plan: IVoltCompactionPlan | undefined }>();

	/**
	 * The model picked and the models' options as this window set them, until the server's `runtime`
	 * collection has them: the composer shows a pick at once, not after the round trip (and the
	 * server's publish delay), during which the picker read the old model back.
	 */
	private readonly picked: OptimisticEntityStore<string, { readonly value: unknown }>;

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IVoltOptimisticService private readonly optimistic: IVoltOptimisticService,
	) {
		super();
		bindOptimisticToAgentServer(optimistic, client);
		this.picked = optimistic.store<{ readonly value: unknown }>('runtime');
		this._register(this.picked.onDidChange(key => {
			if (!this.applyingCollection) {
				this.firePicked(key);
			}
		}));
		this._register(client.onDidChangeCollection(e => this.onCollection(e.col, e.keys)));
		this._register(client.onRuntimeEvent(envelope => {
			this._onDidEmit.fire(envelope);
			for (const listener of [...this.listeners.get(envelope.sessionId) ?? []]) {
				listener(envelope);
			}
		}));
		this._register(client.onServerEvent(event => {
			const data = event as { kind?: string; task?: unknown };
			if (data.kind === 'runtime.backgroundTask' && data.task) {
				this._onDidChangeAgentBackgroundTask.fire(data.task as IVoltAgentBackgroundTask);
			}
		}));
	}

	private applyingCollection = false;

	private firePicked(key: string): void {
		if (key === ACTIVE_CATALOG_REF) {
			this._onDidChangeActiveCatalog.fire();
		} else if (key === MODEL_OPTIONS) {
			this._onDidChangeProfiles.fire();
			this._onDidChangeCatalog.fire();
		}
	}

	/** A `runtime` value as this window shows it: the server's, with this window's unanswered change to it. */
	private shownValue<T>(key: string): T | undefined {
		const server = this.value<T>(key);
		return this.picked.hasPending(key) ? this.picked.project(key, { value: server })?.value as T | undefined : server;
	}

	private onCollection(col: string, keys: readonly string[]): void {
		if (col === 'runtime') {
			if (this.picked.hasPending()) {
				// The values that have an answered change arrived: its own copy goes (the events fire below).
				this.applyingCollection = true;
				try {
					keys.forEach(key => this.picked.authoritativeChanged(key));
				} finally {
					this.applyingCollection = false;
				}
			}
			const changed = new Set(keys);
			const any = (set: Set<string>) => keys.some(key => set.has(key));
			if (any(CATALOG_KEYS)) {
				this._onDidChangeCatalog.fire();
			}
			if (any(PROFILE_KEYS)) {
				this._onDidChangeProfiles.fire();
				this._onDidChangeCatalog.fire();
			}
			if (any(STATUS_KEYS)) {
				this._onDidChangeProviderStatus.fire();
			}
			if (any(ACCESS_KEYS)) {
				this._onDidChangeAccess.fire();
			}
			if (changed.has('activeCatalogRef') || changed.has('tabModelRef')) {
				this._onDidChangeActiveCatalog.fire();
			}
		} else if (col === 'sessions') {
			let access = false;
			for (const key of keys) {
				this.refreshSession(key);
				// A chat's own access mode and sandbox arrive in its summary, after the call that set them.
				const summary = this.summary(key);
				if (!summary) {
					this.accessSeen.delete(key);
					continue;
				}
				const seen = JSON.stringify([summary.accessMode, summary.sandbox]);
				if (this.accessSeen.get(key) !== seen) {
					access = true;
					this.accessSeen.set(key, seen);
				}
			}
			if (access) {
				this._onDidChangeAccess.fire();
			}
		} else if (col === 'questions') {
			for (const key of keys) {
				this._onDidChangeQuestions.fire(key);
			}
		} else if (col === 'access') {
			this._onDidChangeAccess.fire();
		}
	}

	private value<T>(key: string): T | undefined {
		return this.client.mirror.get<T>('runtime', key);
	}

	//#region Sessions

	private summary(sessionId: string): IRemoteSessionSummary | undefined {
		return this.client.mirror.get<IRemoteSessionSummary>('sessions', sessionId);
	}

	getOrCreateSession(key: string): IVoltSession {
		let session = this.sessions.get(key);
		if (!session) {
			session = { sessionId: key, conversationId: key, mode: 'agent', messages: [] };
			this.sessions.set(key, session);
			this.refreshSession(key);
		}
		if (!this.summary(key) && !this.requested.has(key) && this.client.isReady) {
			this.requested.add(key);
			this.client.send('runtime.getOrCreateSession', key);
		}
		return session;
	}

	/** Keeps a handed-out session object in step with the server's summary (callers hold on to it). */
	private refreshSession(key: string): void {
		const session = this.sessions.get(key) as Record<string, unknown> | undefined;
		const summary = this.summary(key);
		if (!session || !summary) {
			return;
		}
		for (const field of SESSION_FIELDS) {
			if (summary[field] === undefined) {
				delete session[field];
			} else {
				session[field] = summary[field];
			}
		}
	}

	/** The agent server's runtime frees its own sessions. */
	releaseSession(_key: string): void { }

	seedSession(key: string, messages: readonly IVoltSeedMessage[], options?: IVoltSeedOptions): void {
		// The server's own copy of a chat seeds its model transcript when it loads the chat; a fork
		// made here (with a transcript the server has not loaded yet) is seeded there too.
		this.client.send('runtime.seedSession', key, messages, options);
	}

	compactionPlan(sessionId: string, providerRef: string | undefined): IVoltCompactionPlan | undefined {
		const summary = this.summary(sessionId);
		if (!summary) {
			return undefined;
		}
		if (providerRef === undefined || providerRef === summary.providerRef) {
			return summary.compaction;
		}
		const key = `${providerRef}\0${summary.userTurns}\0${summary.activeRun?.status ?? ''}`;
		const cacheKey = `${sessionId}\0${providerRef}`;
		const cached = this.compactionPlans.get(cacheKey);
		if (cached?.key !== key) {
			const entry: { readonly key: string; plan: IVoltCompactionPlan | undefined } = { key, plan: cached?.plan };
			this.compactionPlans.set(cacheKey, entry);
			this.client.call<IVoltCompactionPlan | undefined>('runtime.compactionPlan', sessionId, providerRef).then(plan => entry.plan = plan, () => undefined);
			return entry.plan;
		}
		return cached.plan;
	}

	restartAgent(sessionId: string, options?: { readonly cancel?: boolean }): Promise<boolean> {
		return this.client.call('runtime.restartAgent', sessionId, options);
	}

	relocate(sessionId: string, path: string | undefined, branch: string | undefined, note: { readonly model: string; readonly announce: string }): boolean {
		// Refused while a turn runs, as in-process; the server checks again.
		const status = this.summary(sessionId)?.activeRun?.status;
		if (status === 'running' || status === 'waiting' || status === 'queued') {
			return false;
		}
		this.client.send('runtime.relocate', sessionId, path, branch, note);
		return true;
	}

	workingFolder(sessionId: string): string | undefined {
		return this.summary(sessionId)?.workingFolder;
	}

	truncateSession(sessionId: string, userTurns: number): void {
		this.client.send('runtime.truncateSession', sessionId, userTurns);
	}

	prewarmAgent(sessionId: string, providerRef: string | undefined, mode: VoltMode, options?: IAgentPrewarmOptions): void {
		this.client.send('runtime.prewarmAgent', sessionId, providerRef, mode, ...(options ? [options] : []));
	}

	rememberWorktree(sessionId: string, path: string | undefined, branch: string | undefined): void {
		this.client.send('runtime.rememberWorktree', sessionId, path, branch);
	}

	send(sessionId: string, request: IVoltSendRequest): Promise<string> {
		return this.client.call('runtime.send', sessionId, request);
	}

	canSteer(sessionId: string): boolean {
		return !!this.summary(sessionId)?.canSteer;
	}

	supportsCommand(sessionId: string, name: string): boolean {
		return !!this.summary(sessionId)?.commands.includes(name);
	}

	steer(sessionId: string, text: string): boolean {
		if (!this.canSteer(sessionId)) {
			return false;
		}
		this.client.send('runtime.steerAsync', sessionId, text);
		return true;
	}

	steerAsync(sessionId: string, text: string, images?: readonly IVoltImageAttachment[]): Promise<boolean> {
		return this.client.call('runtime.steerAsync', sessionId, text, images);
	}

	cancel(sessionId: string): Promise<void> {
		return this.client.call('runtime.cancel', sessionId);
	}

	pause(sessionId: string): Promise<void> {
		return this.client.call('runtime.pause', sessionId);
	}

	resume(sessionId: string): Promise<void> {
		return this.client.call('runtime.resume', sessionId);
	}

	forkSession(sessionId: string): Promise<string> {
		return this.client.call('runtime.forkSession', sessionId);
	}

	redirect(sessionId: string, text: string): Promise<string> {
		return this.client.call('runtime.redirect', sessionId, text);
	}

	applyHuman(sessionId: string, action: IHumanAction): Promise<void> {
		return this.client.call('runtime.applyHuman', sessionId, action);
	}

	onEvent(sessionId: string, listener: (e: IVoltEventEnvelope) => void): IDisposable {
		let set = this.listeners.get(sessionId);
		if (!set) {
			set = new Set();
			this.listeners.set(sessionId, set);
		}
		set.add(listener);
		return toDisposable(() => set.delete(listener));
	}

	chatFor(sessionId: string): string {
		return this.summary(sessionId)?.chat ?? sessionId;
	}

	//#endregion

	//#region Catalog, profiles, providers

	listCatalog(): IVoltCatalogItem[] {
		return this.value<IVoltCatalogItem[]>('catalog') ?? [];
	}

	isCatalogLoading(): boolean {
		return this.client.isReady ? !!this.value<boolean>('catalogLoading') : true;
	}

	listProfiles(): IProviderProfile[] {
		return this.value<IProviderProfile[]>('profiles') ?? [];
	}

	upsertProfile(draft: IProviderProfileDraft, secret?: string): Promise<IProviderProfile> {
		return this.client.call('runtime.upsertProfile', draft, secret);
	}

	deleteProfile(id: string): Promise<void> {
		return this.client.call('runtime.deleteProfile', id);
	}

	setModelEnabled(ref: string, enabled: boolean): Promise<void> {
		return this.client.call('runtime.setModelEnabled', ref, enabled);
	}

	isModelEnabled(ref: string): boolean {
		return this.value<Record<string, boolean>>('enabledModels')?.[ref] ?? true;
	}

	getTaskModels(): IVoltTaskModels {
		return this.value<IVoltTaskModels>('taskModels') ?? {};
	}

	setTaskModel(slot: keyof IVoltTaskModels, ref: string | undefined): Promise<void> {
		return this.client.call('runtime.setTaskModel', slot, ref);
	}

	getModeProfile(mode: VoltMode): string | undefined {
		return this.value<Record<string, string | null>>('modeProfiles')?.[mode] ?? undefined;
	}

	setModeProfile(mode: VoltMode, profileId: string | undefined): Promise<void> {
		return this.client.call('runtime.setModeProfile', mode, profileId);
	}

	refreshCatalog(): Promise<void> {
		return this.client.call('runtime.refreshCatalog');
	}

	detectAgents(): Promise<IAgentDetectResult[]> {
		return this.client.call('runtime.detectAgents');
	}

	listProviderStatuses(): IVoltProviderStatus[] {
		return this.value<IVoltProviderStatus[]>('providerStatuses') ?? [];
	}

	refreshProviders(): Promise<void> {
		return this.client.call('runtime.refreshProviders');
	}

	setProfileEnabled(profileId: string, enabled: boolean): Promise<void> {
		return this.client.call('runtime.setProfileEnabled', profileId, enabled);
	}

	getLastProviderCheck(): number | undefined {
		return this.value<number>('lastProviderCheck');
	}

	getHealthCheckInterval(): number {
		return this.value<number>('healthInterval') ?? 0;
	}

	setHealthCheckInterval(seconds: number): Promise<void> {
		return this.client.call('runtime.setHealthCheckInterval', seconds);
	}

	getModelOptions(ref: string): IVoltModelOptions {
		return this.shownValue<Record<string, IVoltModelOptions>>(MODEL_OPTIONS)?.[ref] ?? {};
	}

	/** Shown at once (effort, speed); each model's changes reach the server in the order made. */
	setModelOptions(ref: string, options: IVoltModelOptions): Promise<void> {
		return this.optimistic.change<{ readonly value: unknown }, void>({
			store: this.picked,
			entity: MODEL_OPTIONS,
			lane: `runtime:${MODEL_OPTIONS}:${ref}`,
			kind: 'runtime.setModelOptions',
			payload: { ref, options },
			label: localize('voltRuntime.change.modelOptions', "Changing the model's options"),
			reduce: current => ({ value: { ...current?.value as Record<string, IVoltModelOptions> | undefined, [ref]: options } }),
			awaitAuthoritativeMs: () => equals(this.value<Record<string, IVoltModelOptions>>(MODEL_OPTIONS)?.[ref], options) ? undefined : RUNTIME_SETTLE_MS,
			run: () => this.client.call<void>('runtime.setModelOptions', ref, options),
		});
	}

	resolveCatalogItem(ref: string): IVoltCatalogItem | undefined {
		return this.listCatalog().find(item => item.ref === ref);
	}

	getActiveCatalogRef(): string | undefined {
		return this.shownValue<string>(ACTIVE_CATALOG_REF);
	}

	/** The pick reads back at once; the last of several quick picks is the one the server ends on. */
	setActiveCatalogRef(ref: string | undefined): Promise<void> {
		return this.optimistic.change<{ readonly value: unknown }, void>({
			store: this.picked,
			entity: ACTIVE_CATALOG_REF,
			lane: `runtime:${ACTIVE_CATALOG_REF}`,
			kind: 'runtime.setActiveCatalogRef',
			payload: ref,
			label: localize('voltRuntime.change.model', "Changing the model"),
			reduce: () => ({ value: ref }),
			awaitAuthoritativeMs: () => this.value<string>(ACTIVE_CATALOG_REF) === ref ? undefined : RUNTIME_SETTLE_MS,
			run: () => this.client.call<void>('runtime.setActiveCatalogRef', ref),
		});
	}

	resolveTabModelRef(): string | undefined {
		return this.value<string>('tabModelRef');
	}

	/** The predictor agent runs on the server, beside the models it serves. */
	warmPredictor(ref: string | undefined): void {
		this.client.send('runtime.warmPredictor', ref);
	}

	/** One completion, run by the server; its events are replayed here once it finishes. */
	async *streamModel(ref: string, messages: IModelMessage[], options: IVoltModelOptions | undefined, token: CancellationToken, task?: PredictorTask): AsyncIterable<IVoltEvent> {
		// The task goes along: the server's predictor session reads it as `<task>` (without it every request said `<task>undefined</task>`).
		const events = await this.client.call<IVoltEvent[]>('runtime.streamModel', ref, messages, options, task);
		for (const event of events) {
			if (token.isCancellationRequested) {
				return;
			}
			yield event;
		}
	}

	//#endregion

	//#region Access and questions

	getAccessMode(sessionId?: string): VoltAccessMode {
		const own = sessionId ? this.summary(sessionId)?.accessMode : undefined;
		return own ?? this.value<VoltAccessMode>('accessMode') ?? DEFAULT_ACCESS_MODE;
	}

	setAccessMode(mode: VoltAccessMode, sessionId?: string): Promise<void> {
		return sessionId ? this.client.call('runtime.setAccessMode', mode, sessionId) : this.client.call('runtime.setAccessMode', mode);
	}

	stopAgentBackgroundTask(chatId: string, taskId: string): Promise<void> {
		return this.client.call('runtime.stopAgentBackgroundTask', chatId, taskId);
	}

	getSandboxSettings(sessionId: string): IVoltSandboxSettings {
		return this.summary(sessionId)?.sandbox ?? this.getDefaultSandboxSettings();
	}

	/** The server holds the chat; this window knows its checkout, not the main repository a worktree links to. */
	chatExec(sessionId: string, reason: VoltExecReason, providerId?: string): IChatExec {
		return chatExec(sessionId, this.getSandboxSettings(sessionId), sandboxWorkspaceRoots(this.workingFolder(sessionId), undefined, false), reason, providerId);
	}

	setSandboxSettings(sessionId: string, settings: IVoltSandboxSettings): Promise<void> {
		return this.client.call('runtime.setSandboxSettings', sessionId, settings);
	}

	getDefaultSandboxSettings(): IVoltSandboxSettings {
		return this.value<IVoltSandboxSettings>('defaultSandbox') ?? DEFAULT_SANDBOX_SETTINGS;
	}

	setDefaultSandboxSettings(settings: IVoltSandboxSettings): Promise<void> {
		return this.client.call('runtime.setDefaultSandboxSettings', settings);
	}

	respondToAccessRequest(requestId: string, effect: Extract<PermissionEffect, 'allow' | 'deny'>, scope?: AccessDecisionScope, pattern?: string): void {
		this.client.send('runtime.respondToAccessRequest', requestId, effect, scope, pattern);
	}

	getPendingQuestions(sessionId: string): readonly IAgentQuestionRequest[] {
		return this.client.mirror.get<IAgentQuestionRequest[]>('questions', sessionId) ?? [];
	}

	respondToQuestions(requestId: string, response: IAgentQuestionResponse): boolean {
		const known = this.client.mirror.values<IAgentQuestionRequest[]>('questions').some(list => list.some(request => request.id === requestId));
		if (known) {
			this.client.send('runtime.respondToQuestions', requestId, response);
		}
		return known;
	}

	listPendingAccessRequests(sessionId?: string): IAccessRequest[] {
		const pending = this.client.mirror.get<IAccessRequest[]>('access', 'pending') ?? [];
		return sessionId ? pending.filter(request => request.sessionId === sessionId) : pending;
	}

	listReceipts(sessionId?: string): IExecutionReceipt[] {
		const receipts = this.value<IExecutionReceipt[]>('receipts') ?? [];
		return sessionId ? receipts.filter(receipt => receipt.sessionId === sessionId) : receipts;
	}

	listProjectRules(): IPermissionRule[] {
		return this.value<IPermissionRule[]>('projectRules') ?? [];
	}

	setProjectRules(rules: IPermissionRule[]): Promise<void> {
		return this.client.call('runtime.setProjectRules', rules);
	}

	listSavedApprovals(): IPermissionRule[] {
		return this.value<IPermissionRule[]>('savedApprovals') ?? [];
	}

	revokeSavedApproval(index: number): Promise<void> {
		return this.client.call('runtime.revokeSavedApproval', index);
	}

	getRunMetrics(sessionId?: string): readonly IRunMetrics[] {
		const metrics = this.value<IRunMetrics[]>('runMetrics') ?? [];
		return sessionId ? metrics.filter(entry => entry.sessionId === sessionId) : metrics;
	}

	listMcpServers(root: URI | undefined): Promise<readonly IVoltMcpServerStatus[]> {
		return this.client.call('runtime.listMcpServers', root);
	}

	listMcpApprovalRequests(sessionId: string, providerRef: string | undefined, mode: VoltMode): Promise<readonly IVoltMcpApprovalRequest[]> {
		return this.client.call('runtime.listMcpApprovalRequests', sessionId, providerRef, mode);
	}

	decideMcpServer(root: URI, name: string, digest: string, allow: boolean): Promise<void> {
		return this.client.call('runtime.decideMcpServer', root, name, digest, allow);
	}

	listMcpApprovals(): Promise<readonly IVoltMcpApprovalRecord[]> {
		return this.client.call('runtime.listMcpApprovals');
	}

	revokeMcpApproval(realRoot: string, name?: string): Promise<void> {
		return this.client.call('runtime.revokeMcpApproval', realRoot, name);
	}

	generateText(prompt: string, options?: IVoltGenerateTextOptions): Promise<string | undefined> {
		return this.client.call('runtime.generateText', prompt, options);
	}

	//#endregion
}
