/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { applyProgress, IAgentProgress, isAgentProgress, PROGRESS_SET_METHOD, PROGRESS_TOOLS, progressReply, setOpenProgress } from '../../../../services/voltRuntime/common/jobs/agentProgress.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { agentServerEnabled, IAgentServerClientService } from '../../../../services/voltAgentServer/common/agentServerClient.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

const STORAGE_KEY = 'volt.agent.progress';
const SAVE_MS = 1_000;
/** Chats whose progress is kept across a reload. */
const MAX_SAVED = 40;

export const IAgentProgressService = createDecorator<IAgentProgressService>('agentProgressService');

/**
 * Where each chat's long work stands, as its agent last said with the `progress` tool. The side
 * toolbar draws it at its top.
 */
export interface IAgentProgressService {
	readonly _serviceBrand: undefined;
	/** A chat's progress changed (fires with the chat id). */
	readonly onDidChange: Event<string>;
	get(chatId: string): IAgentProgress | undefined;
	/**
	 * Workbench work a chat waits on (a cloud machine starting) reports here as the agent's `progress`
	 * tool would: the same arguments, the same toolbar. Returns the error when the arguments say nothing.
	 */
	update(chatId: string, args: { readonly title?: string; readonly steps?: readonly string[]; readonly current?: number; readonly note?: string; readonly percent?: number; readonly done?: boolean }): string | undefined;
	/** Every chat that has one. */
	chats(): readonly string[];
	/** The user closed it. */
	clear(chatId: string): void;
}

export class AgentProgressService extends Disposable implements IAgentProgressService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	private readonly byChat = new Map<string, IAgentProgress>();
	private readonly saver: RunOnceScheduler;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentWorkspaceService workspace: IAgentWorkspaceService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.restore();
		this._register(hostTools.registerToolProvider({
			tools: PROGRESS_TOOLS,
			invoke: async (_name, args, call) => this.invoke(args, call),
		}));
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(this.onDidChange(() => {
			if (!this.saver.isScheduled()) {
				this.saver.schedule();
			}
		}));
		this._register(storage.onWillSaveState(() => this.save()));
		// A deleted chat takes its progress with it.
		this._register(workspace.onDidChange(e => {
			if (e.slot === undefined && !workspace.get(e.sessionId) && this.byChat.delete(e.sessionId)) {
				this._onDidChange.fire(e.sessionId);
			}
		}));
	}

	get(chatId: string): IAgentProgress | undefined {
		return this.byChat.get(chatId);
	}

	chats(): readonly string[] {
		return [...this.byChat.keys()];
	}

	clear(chatId: string): void {
		if (this.byChat.delete(chatId)) {
			this._onDidChange.fire(chatId);
		}
	}

	update(chatId: string, args: { readonly title?: string; readonly steps?: readonly string[]; readonly current?: number; readonly note?: string; readonly percent?: number; readonly done?: boolean }): string | undefined {
		const next = this.apply(chatId, { ...args });
		return 'error' in next ? next.error : undefined;
	}

	private invoke(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): IVoltHostToolResult {
		const chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		if (!chatId) {
			return { error: 'progress only works from a Volt chat.' };
		}
		const next = this.apply(chatId, args);
		return 'error' in next ? { error: next.error } : { text: progressReply(next) };
	}

	private apply(chatId: string, args: Record<string, unknown>): IAgentProgress | { readonly error: string } {
		const next = applyProgress(this.byChat.get(chatId), args, Date.now());
		if ('error' in next) {
			return next;
		}
		// Re-inserted so the chats saved are the ones updated last.
		this.byChat.delete(chatId);
		this.byChat.set(chatId, next);
		this._onDidChange.fire(chatId);
		return next;
	}

	private save(): void {
		this.saver.cancel();
		const entries = [...this.byChat].slice(-MAX_SAVED);
		if (entries.length) {
			this.storage.store(STORAGE_KEY, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}

	private restore(): void {
		try {
			const stored: unknown = JSON.parse(this.storage.get(STORAGE_KEY, StorageScope.WORKSPACE, '[]'));
			for (const entry of Array.isArray(stored) ? stored : []) {
				if (Array.isArray(entry) && typeof entry[0] === 'string' && isAgentProgress(entry[1])) {
					this.byChat.set(entry[0], entry[1]);
				}
			}
		} catch {
			// Unreadable: start without.
		}
	}
}

registerSingleton(IAgentProgressService, AgentProgressService, InstantiationType.Delayed);

/**
 * Serves the progress tool from the start, before any chat's toolbar asks for it, and tells whoever
 * starts the chats' turns (this window, or the agent server) which lists are still open: each turn's
 * prompt carries its chat's, so an agent that did not make the list can still finish it.
 */
class AgentProgressContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentProgress';
	constructor(
		@IAgentProgressService progress: IAgentProgressService,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const client = agentServerEnabled(configurationService) ? instantiationService.invokeFunction(accessor => accessor.get(IAgentServerClientService)) : undefined;
		const share = (chatId: string) => {
			const list = progress.get(chatId);
			setOpenProgress(chatId, list);
			if (client?.isReady) {
				client.send(PROGRESS_SET_METHOD, chatId, list ?? null);
			}
		};
		const shareAll = () => progress.chats().forEach(share);
		this._register(progress.onDidChange(share));
		if (client) {
			// A server that restarted has none of them, and one we lost touch with missed the changes since.
			this._register(client.onDidConnect(shareAll));
		}
		shareAll();
	}
}

registerWorkbenchContribution2(AgentProgressContribution.ID, AgentProgressContribution, WorkbenchPhase.AfterRestored);
