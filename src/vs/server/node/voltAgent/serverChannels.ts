/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomUUID } from 'crypto';
import { homedir } from 'os';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IProductService } from '../../../platform/product/common/productService.js';
import { ISecretStorageService } from '../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { AgentServerProtocol, IAgentServerCallContext } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { toWire } from '../../../platform/voltAgentServer/common/wire.js';
import { VOLT_CHANNEL_PROVIDERS } from '../../../platform/voltChannels/common/channelCatalog.js';
import { ChannelHost } from '../../../platform/voltChannels/common/channelHost.js';
import { ChannelMissionControl, ChannelPending, ChannelResultRenderer, IChannelChats, IChannelChatStart, IChannelChatStatus, IChannelProject, IChannelProjects, IChannelPrompt } from '../../../platform/voltChannels/common/channelHostTypes.js';
import { ChannelStore, IChannelBindingRecord } from '../../../platform/voltChannels/common/channelStore.js';
import { clipText } from '../../../platform/voltChannels/common/channelSupport.js';
import { VoltChannelKind } from '../../../platform/voltChannels/common/voltChannels.js';
import { CHANNELS_CHANGED_NOTICE, IVoltChannelConnectOptions } from '../../../platform/voltChannels/common/voltChannelsService.js';
import { createChannelFiles } from '../../../platform/voltChannels/node/channelFiles.js';
import { createChannelIO } from '../../../platform/voltChannels/node/channelIO.js';
import { ChannelLeases } from '../../../platform/voltChannels/node/channelLease.js';
import { IVoltHeldDelivery } from '../../../platform/voltRelay/common/voltRelay.js';
import { SourceRateLimiter } from '../../../platform/voltListeners/node/listenerAuth.js';
import { buildVoltOpenUrl, VOLT_LINK_SCHEMES } from '../../../platform/voltLinks/common/voltLinks.js';
import { AGENT_DEFAULT_MODEL_SETTING } from '../../../workbench/contrib/voltAgent/common/agentComposerSettings.js';
import type { AgentTurnSegment } from '../../../workbench/contrib/voltAgent/common/agentFileChanges.js';
import type { IAgentThreadSourceHost } from '../../../workbench/contrib/voltAgent/common/agentThreadSource.js';
import { agentTurnResult } from '../../../workbench/contrib/voltAgent/common/agentTurnResult.js';
import { renderVoltTaskResultMarkdown } from '../../../workbench/contrib/voltAgent/common/voltTaskResult.js';
import { IAccessRequest, PermissionAction } from '../../../workbench/services/voltRuntime/common/access/accessTypes.js';
import { IAgentHistoryService } from '../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { parseThreadOrigins, withThreadOrigin } from '../../../workbench/services/voltRuntime/common/orchestration/agentFleet.js';
import { IAgentOrchestratorService, IOrchPrompt, isOrchHold } from '../../../workbench/services/voltRuntime/common/orchestration/orchestrator.js';
import { threadStatus } from '../../../workbench/services/voltRuntime/common/orchestration/orchestratorViews.js';
import { IVoltProjectSpacesService } from '../../../workbench/services/voltRuntime/common/projectSpaces.js';
import { IAgentQuestionRequest } from '../../../workbench/services/voltRuntime/common/questions.js';
import { IAgentRuntimeService } from '../../../workbench/services/voltRuntime/common/runtime.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../../workbench/services/voltRuntime/common/sessionContext.js';
import { ChannelRelay, IChannelRelayLink, isChannelDelivery } from './channelRelay.js';
import { newCode, normalizePairingCode } from './serverPairing.js';

const CHAT_ID_PREFIX = 'agent-';
const THREAD_ORIGINS_KEY = 'volt.agent.threadOrigins';
/** Codes shown to one sender. */
const CODES_PER_SENDER = 3;
const CODE_WINDOW_MS = 10 * 60_000;
const CHANGE_DELAY_MS = 250;

/** What Volt can take back (a checkpoint restores edits), or that changes nothing. A web request may send something out. */
const REVERSIBLE_ACTIONS: ReadonlySet<PermissionAction> = new Set<PermissionAction>(['read', 'search', 'edit', 'question']);

/** Whether a button in a chat app may allow it. Everything else is reviewed in Volt, however low its risk. */
export function isReversibleRequest(request: Pick<IAccessRequest, 'action' | 'risk' | 'destructive'>): boolean {
	return !request.destructive && REVERSIBLE_ACTIONS.has(request.action) && (request.risk === 'safe' || request.risk === 'low' || request.risk === 'medium');
}

/** Projects as a message names them: `#handle` means the same here as everywhere else in Volt. */
export function channelProjects(sessionContext: Pick<IVoltSessionContextService, 'projects'>, spaces: Pick<IVoltProjectSpacesService, 'resolveHandle'>): IChannelProjects {
	const get = (id: string | undefined): IChannelProject | undefined => {
		const project = sessionContext.projects.find(item => item.id === id);
		return project && { id: project.id, name: project.displayName };
	};
	return { resolve: text => get(spaces.resolveHandle(text).space?.projectIds[0]), get };
}

/** What changed, the checks and the files, from the turn's transcript, ending with Open in Volt. */
export function channelResultRenderer(history: Pick<IAgentHistoryService, 'readTranscript'>): ChannelResultRenderer {
	return async (chatId, turnId, options) => {
		// Never another turn's text: it would be told as the result of this one.
		const reply = (await history.readTranscript(chatId))?.turns.find(turn => turn.id === turnId)?.assistant;
		const segments = (reply?.message as { readonly segments?: readonly AgentTurnSegment[] } | undefined)?.segments;
		const result = reply && agentTurnResult({ text: reply.text, summary: reply.summary, segments: Array.isArray(segments) ? segments : [] });
		return result && renderVoltTaskResultMarkdown(result, options);
	};
}

/** The chats whose thread still waits for a result: every chat's history changes often, and a finished one has nothing to say. */
export function chatsWithOpenWork(bindings: readonly IChannelBindingRecord[]): string[] {
	return bindings.filter(binding => binding.open).map(binding => binding.chatId);
}

/** Volt's chats for the channel host: the same services the windows and the thread tools use, in process. */
class ServerChannelChats extends Disposable implements IChannelChats {

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange = this._onDidChange.event;
	private readonly changed = new Set<string>();
	private readonly scheduler = this._register(new RunOnceScheduler(() => {
		const ids = [...this.changed];
		this.changed.clear();
		this._onDidChange.fire(ids);
	}, CHANGE_DELAY_MS));

	constructor(
		private readonly environmentId: string,
		/** The chats a thread waits on: history says that something changed, not which chat. */
		private readonly waiting: () => readonly string[],
		private readonly attachChat: IServerChannelsOptions['attachChat'],
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IProductService private readonly productService: IProductService,
	) {
		super();
		this.renderResult = channelResultRenderer(history);
		this._register(orchestrator.onDidChange(change => this.touch([...change.threads.map(id => this.rootOf(id)), ...change.tasks.map(id => orchestrator.getState().tasks[id]?.rootId)])));
		this._register(runtime.onDidChangeQuestions(id => this.touch([this.rootOf(id)])));
		this._register(runtime.onDidChangeAccess(() => this.touch(this.waiting())));
		this._register(history.onDidChange(() => this.touch(this.waiting())));
	}

	private touch(ids: readonly (string | undefined)[]): void {
		for (const id of ids) {
			if (id) {
				this.changed.add(id);
			}
		}
		if (this.changed.size && !this.scheduler.isScheduled()) {
			this.scheduler.schedule();
		}
	}

	/** The chat a run or a subagent belongs to. A fork is a root of its own, so it is not followed. */
	private rootOf(sessionId: string): string {
		const chat = this.runtime.chatFor(sessionId);
		return this.orchestrator.getThread(chat)?.rootId ?? chat;
	}

	newId(): string {
		return `${CHAT_ID_PREFIX}${randomUUID()}`;
	}

	async load(chatId: string): Promise<void> {
		await Promise.all([this.history.whenReady, this.orchestrator.whenReady]);
		if (this.history.has(chatId)) {
			await this.orchestrator.ensureThreadLoaded(chatId);
		}
	}

	status(chatId: string): IChannelChatStatus | undefined {
		const thread = this.orchestrator.getThread(chatId);
		const meta = this.history.get(chatId);
		if (!this.history.has(chatId) && !thread?.active && !thread?.queue.length) {
			return undefined;
		}
		const view = threadStatus(this.orchestrator.getState(), chatId);
		const held = isOrchHold(thread?.blocked);
		const rests = view.kind === 'idle' || view.kind === 'failed' || view.kind === 'interrupted' || (view.kind === 'blocked' && held);
		return {
			title: meta?.title || thread?.title || localize('voltChannels.untitled', "Untitled chat"),
			archived: !!meta?.archived,
			settled: rests && !thread?.rescue && (held || !view.undelivered),
			...(thread?.active ? { activeTurnId: thread.active.id } : {}),
			...(view.kind === 'limited' ? { note: localize('voltChannels.limited', "Waiting for a usage limit to reset") }
				: view.kind === 'paused' ? { note: localize('voltChannels.paused', "Paused. Resume it in Volt") }
					: view.kind === 'needsInput' ? { note: localize('voltChannels.waiting', "Waiting for an answer") } : {}),
			...(thread?.last ? { last: { turnId: thread.last.turnId, outcome: thread.last.outcome } } : {}),
		};
	}

	private promptOf(prompt: IChannelPrompt, id: string, extra: Partial<IOrchPrompt>): IOrchPrompt {
		// Shown as that person's message, not the user's own.
		const host: IAgentThreadSourceHost = { fromThread: { id, title: `${prompt.sender.name} (${prompt.sender.app})`, kind: 'message', external: true } };
		return { text: prompt.text, display: { text: prompt.display }, host, ...extra };
	}

	async start({ chatId, turnId, title, project, prompt, origin }: IChannelChatStart): Promise<void> {
		await Promise.all([this.history.whenReady, this.orchestrator.whenReady]);
		const record = this.sessionContext.getProject(project.id);
		if (!record) {
			throw new Error('the project is gone');
		}
		if (prompt.sender.role !== 'owner') {
			// New chats start with full access. Someone else's words get the mode that asks the owner.
			await this.runtime.setAccessMode('supervised', chatId);
		}
		const ref = this.configurationService.getValue<string>(AGENT_DEFAULT_MODEL_SETTING);
		const model = ref ? this.runtime.listCatalog().find(item => item.ref === ref && item.enabled) : undefined;
		this.attachChat(chatId, record);
		this.history.open(chatId).setMeta({ title, ...(model ? { model: model.label } : {}), mode: 'Agent' });
		await this.orchestrator.dispatch({ type: 'thread.upsert', threadId: chatId, title, ...(model ? { modelRef: model.ref, modelLabel: model.label } : {}) });
		const origins = parseThreadOrigins(this.storageService.get(THREAD_ORIGINS_KEY, StorageScope.APPLICATION));
		const { kind, ...place } = origin;
		// The record is replaced whole: what it already says (who started it, what it builds on) stays.
		const known = origins.find(item => item.id === chatId);
		this.storageService.store(THREAD_ORIGINS_KEY, JSON.stringify(withThreadOrigin(origins, { at: Date.now(), ...known, id: chatId, source: { kind: 'channel', channel: kind, ...place } })), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const result = await this.orchestrator.submit(chatId, this.promptOf(prompt, origin.kind, { mode: 'Agent', ...(model ? { modelRef: model.ref } : {}) }), 'auto', turnId);
		if (result.outcome === 'rejected') {
			throw new Error('the chat refused the message');
		}
	}

	async send(chatId: string, prompt: IChannelPrompt, turnId: string): Promise<'started' | 'queued' | 'steered' | 'rejected'> {
		const meta = this.history.get(chatId);
		if (meta?.archived) {
			await this.history.setArchived(chatId, false);
		}
		if (meta?.settled) {
			await this.history.setSettled(chatId, false, { byUser: true });
		}
		if (isOrchHold(this.orchestrator.getThread(chatId)?.blocked)) {
			await this.orchestrator.dispatch({ type: 'thread.block', threadId: chatId, reason: undefined });
		}
		const active = this.orchestrator.getThread(chatId)?.active;
		const steer = active?.phase === 'running' && (active.steerable || this.runtime.canSteer(chatId));
		const { outcome } = await this.orchestrator.submit(chatId, this.promptOf(prompt, 'channel', { mode: meta?.mode ?? 'Agent' }), steer ? 'now' : 'auto', turnId);
		return outcome === 'duplicate' ? 'queued' : outcome;
	}

	private requests(chatId: string): readonly IAccessRequest[] {
		return this.runtime.listPendingAccessRequests().filter(request => this.rootOf(request.sessionId) === chatId);
	}

	private questions(chatId: string): readonly IAgentQuestionRequest[] {
		return this.runtime.getPendingQuestions(chatId);
	}

	pending(chatId: string): readonly ChannelPending[] {
		return [
			...this.requests(chatId).map((request): ChannelPending => ({
				kind: 'approval',
				id: request.id,
				summary: clipText([request.preview?.title, request.resource.value].filter((part, index, all) => part && all.indexOf(part) === index).join(': ') || request.action, 600),
				reversible: isReversibleRequest(request),
				args: JSON.stringify([request.action, request.resource, request.preview?.title, request.preview?.detail]),
			})),
			...this.questions(chatId).map((request): ChannelPending => {
				const [first] = request.questions;
				const simple = request.questions.length === 1 && !first.multiple;
				return {
					kind: 'question',
					id: request.id,
					prompt: request.questions.map(question => question.prompt).join('\n'),
					options: simple ? first.options.map(option => ({ id: option.id, label: option.label })) : [],
					allowText: simple && first.allowOther,
					args: JSON.stringify(request.questions),
				};
			}),
		];
	}

	decide(chatId: string, requestId: string, allow: boolean): boolean {
		if (!this.requests(chatId).some(request => request.id === requestId)) {
			return false;
		}
		this.runtime.respondToAccessRequest(requestId, allow ? 'allow' : 'deny', 'once');
		return true;
	}

	answer(chatId: string, requestId: string, answer: { readonly optionId?: string; readonly text?: string }): boolean {
		const question = this.questions(chatId).find(request => request.id === requestId)?.questions[0];
		return !!question && this.runtime.respondToQuestions(requestId, {
			outcome: 'answered',
			answers: [{ questionId: question.id, optionIds: answer.optionId === undefined ? [] : [answer.optionId], ...(answer.text === undefined ? {} : { other: answer.text }) }],
		});
	}

	link(chatId: string, turnId?: string): string {
		const scheme = VOLT_LINK_SCHEMES.find(item => item === this.productService.urlProtocol) ?? 'volt';
		return buildVoltOpenUrl({ kind: 'session', id: chatId, ...(turnId ? { turn: turnId } : {}), env: this.environmentId }, scheme);
	}

	readonly renderResult: ChannelResultRenderer;
}

export interface IServerChannelsOptions {
	/** The agent server's data dir. */
	readonly dir: string;
	readonly environmentId: string;
	/** Settles when the rest of the server is up. */
	readonly whenReady: Promise<unknown>;
	/** Puts a new chat in a project, the way the windows do. */
	readonly attachChat: (chatId: string, project: IVoltProjectRecord) => void;
	/** Brings the deliveries of apps that need a public address. */
	readonly relay?: IChannelRelayLink;
}

/**
 * Chat apps, connected where the agents run, so a message works with no Volt window open. Windows
 * set them up through these methods; only Volt on this computer may, since they decide who can
 * reach its agents.
 */
export class ServerChannels extends Disposable {

	private readonly host: ChannelHost;
	private relay: ChannelRelay | undefined;
	private readonly early: IVoltHeldDelivery[] = [];

	constructor(
		protocol: AgentServerProtocol,
		options: IServerChannelsOptions,
		@IAgentHistoryService history: IAgentHistoryService,
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@IVoltSessionContextService sessionContext: IVoltSessionContextService,
		@IVoltProjectSpacesService spaces: IVoltProjectSpacesService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
		@IProductService productService: IProductService,
		@ISecretStorageService secrets: ISecretStorageService,
		@ILogService logService: ILogService,
	) {
		super();
		const store = new ChannelStore(createChannelFiles(options.dir));
		const chats = this._register(new ServerChannelChats(options.environmentId, () => chatsWithOpenWork(store.bindings), options.attachChat, history, orchestrator, runtime, sessionContext, configurationService, storageService, productService));
		const log = (message: string) => logService.info(`[volt channels] ${message}`);
		this.host = this._register(new ChannelHost(store, {
			providers: VOLT_CHANNEL_PROVIDERS,
			chats,
			projects: channelProjects(sessionContext, spaces),
			render: chats.renderResult,
			secrets,
			leases: new ChannelLeases(join(homedir(), '.volt', 'channel-leases')),
			createIO: (memory, redact, vault) => createChannelIO({ memory, redact, vault, log }),
			log,
			now: () => Date.now(),
			newCode,
			normalizeCode: normalizePairingCode,
			limiter: new SourceRateLimiter({ limit: CODES_PER_SENDER, windowMs: CODE_WINDOW_MS }),
			randomId: randomUUID,
			digest: text => createHash('sha256').update(text).digest('hex'),
		}));
		this._register(this.host.onDidChange(() => protocol.publish('server', { kind: CHANNELS_CHANGED_NOTICE })));
		this.registerMethods(protocol);
		// Reads the small files; connects only what the user connected before.
		void options.whenReady.catch(() => undefined).then(async () => {
			if (this._store.isDisposed) {
				return;
			}
			await this.host.start();
			if (options.relay && !this._store.isDisposed) {
				const relay = this.relay = this._register(new ChannelRelay(this.host, options.relay, secrets, log));
				this.early.splice(0).forEach(delivery => relay.take(delivery));
			}
		})
			.catch(err => logService.error('[volt channels] could not start', err instanceof Error ? err.message : 'unknown error'));
	}

	/** The server stays up for a connected app. */
	get active(): boolean {
		return this.host.active;
	}

	setMissionControl(handler: ChannelMissionControl | undefined): void {
		this.host.setMissionControl(handler);
	}

	flush(): Promise<void> {
		return this.host.flush();
	}

	/** Takes a relay delivery when it is for a chat app. */
	takeDelivery(delivery: IVoltHeldDelivery): boolean {
		if (this.relay) {
			return this.relay.take(delivery);
		}
		if (!isChannelDelivery(delivery)) {
			return false;
		}
		// Volt is still starting.
		this.early.push(delivery);
		return true;
	}

	private registerMethods(protocol: AgentServerProtocol): void {
		const ownerOnly = (ctx: IAgentServerCallContext) => {
			if (ctx.client.role !== 'owner') {
				throw Object.assign(new Error('Only Volt on this computer can set up chat apps.'), { code: 'Forbidden' });
			}
		};
		const text = (value: unknown): string => {
			if (typeof value !== 'string' || !value) {
				throw new Error('Expected text.');
			}
			return value;
		};
		const kind = (value: unknown) => text(value) as VoltChannelKind;
		const { host } = this;
		this._register(protocol.registerMethods('channels', {
			catalog: ctx => {
				ownerOnly(ctx);
				return toWire(host.catalog());
			},
			getState: ctx => {
				ownerOnly(ctx);
				return host.getState().then(toWire);
			},
			connect: (ctx, app, values, options) => {
				ownerOnly(ctx);
				const fields = Object.entries(values && typeof values === 'object' ? values : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
				const project = (options as IVoltChannelConnectOptions | null | undefined)?.defaultProject;
				return host.connect(kind(app), Object.fromEntries(fields), typeof project === 'string' ? { defaultProject: project } : {});
			},
			disconnect: (ctx, app) => {
				ownerOnly(ctx);
				return host.disconnect(kind(app));
			},
			setDefaultProject: (ctx, app, project) => {
				ownerOnly(ctx);
				return host.setDefaultProject(kind(app), typeof project === 'string' && project ? project : undefined);
			},
			approve: (ctx, app, person) => {
				ownerOnly(ctx);
				return host.approve(kind(app), text(person));
			},
			approveCode: (ctx, code) => {
				ownerOnly(ctx);
				return host.approveCode(text(code));
			},
			makeOwner: (ctx, app, person) => {
				ownerOnly(ctx);
				return host.setRole(kind(app), text(person), 'owner');
			},
			makeMember: (ctx, app, person) => {
				ownerOnly(ctx);
				return host.setRole(kind(app), text(person), 'member');
			},
			setPersonProjects: (ctx, app, person, projects) => {
				ownerOnly(ctx);
				return host.setPersonProjects(kind(app), text(person), (Array.isArray(projects) ? projects : []).map(text));
			},
			block: (ctx, app, person) => {
				ownerOnly(ctx);
				return host.block(kind(app), text(person));
			},
		}));
	}
}
