/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { applyTaskMeta, IAgentTaskMeta, isAgentTaskMeta, TASKS_META_TOOLS, tasksMetaReply } from '../../../../services/voltRuntime/common/jobs/agentTaskMeta.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

const STORAGE_KEY = 'volt.agent.taskMeta';
const SAVE_MS = 1_000;
/** Chats whose description is kept across a reload. */
const MAX_SAVED = 40;

export const IAgentTaskMetaService = createDecorator<IAgentTaskMetaService>('agentTaskMetaService');

/** How each chat's agent described its to-do list with `tasks_meta`: the order, and which tasks stand alone. */
export interface IAgentTaskMetaService {
	readonly _serviceBrand: undefined;
	/** A chat's description changed (fires with the chat id). */
	readonly onDidChange: Event<string>;
	get(chatId: string): IAgentTaskMeta | undefined;
}

export class AgentTaskMetaService extends Disposable implements IAgentTaskMetaService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	private readonly byChat = new Map<string, IAgentTaskMeta>();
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
			tools: TASKS_META_TOOLS,
			invoke: async (_name, args, call) => this.invoke(args, call),
		}));
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(this.onDidChange(() => {
			if (!this.saver.isScheduled()) {
				this.saver.schedule();
			}
		}));
		this._register(storage.onWillSaveState(() => this.save()));
		this._register(workspace.onDidChange(e => {
			if (e.slot === undefined && !workspace.get(e.sessionId) && this.byChat.delete(e.sessionId)) {
				this._onDidChange.fire(e.sessionId);
			}
		}));
	}

	get(chatId: string): IAgentTaskMeta | undefined {
		return this.byChat.get(chatId);
	}

	private invoke(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): IVoltHostToolResult {
		const chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		if (!chatId) {
			return { error: 'tasks_meta only works from a Volt chat.' };
		}
		const next = applyTaskMeta(this.byChat.get(chatId), args, Date.now());
		if ('error' in next) {
			return { error: next.error };
		}
		this.byChat.delete(chatId);
		this.byChat.set(chatId, next);
		this._onDidChange.fire(chatId);
		return { text: tasksMetaReply(next) };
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
				if (Array.isArray(entry) && typeof entry[0] === 'string' && isAgentTaskMeta(entry[1])) {
					this.byChat.set(entry[0], entry[1]);
				}
			}
		} catch {
			// Unreadable: start without.
		}
	}
}

registerSingleton(IAgentTaskMetaService, AgentTaskMetaService, InstantiationType.Delayed);

/** Serves tasks_meta from the start, before any chat's Tasks card asks for it. */
class AgentTaskMetaContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentTaskMeta';
	constructor(@IAgentTaskMetaService _service: IAgentTaskMetaService) { }
}

registerWorkbenchContribution2(AgentTaskMetaContribution.ID, AgentTaskMetaContribution, WorkbenchPhase.AfterRestored);
