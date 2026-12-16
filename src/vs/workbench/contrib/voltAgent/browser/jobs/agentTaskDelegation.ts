/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { taskMetaKey } from '../../../../services/voltRuntime/common/jobs/agentTaskMeta.js';
import { buildTaskPrompt, newTaskId } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { IAgentOrchestratorService, IOrchTask } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { buildParentCapsule } from '../../../../services/voltRuntime/common/orchestration/taskContext.js';
import { ITasksCardItem } from '../chrome/agentTimeline.js';
import { delegatedTaskBrief, delegatedTaskNote, ITaskDelegation, reorderedTasksNote, reportLine } from '../composer/agentTasksModel.js';
import { IAgentSubagentChatService } from '../orchestration/agentSubagentChats.js';

const STORAGE_KEY = 'volt.agent.taskDelegations';
const SAVE_MS = 1_000;
/** Chats whose handed-over tasks are kept across a reload, and how many per chat. */
const MAX_SAVED_CHATS = 40;
const MAX_PER_CHAT = 30;

export const IAgentTaskDelegationService = createDecorator<IAgentTaskDelegationService>('agentTaskDelegationService');

export interface IAgentTaskDelegationRequest {
	readonly parentId: string;
	readonly item: Pick<ITasksCardItem, 'label' | 'index'>;
	/** `subagent`: a lean subagent of the chat. `chat`: a chat the user follows, opened beside this one. */
	readonly kind: 'subagent' | 'chat';
	/** The whole list as the card shows it (the brief names the other tasks). */
	readonly items: readonly Pick<ITasksCardItem, 'label' | 'state'>[];
	/** What the user asked in the chat, oldest first, and the agent's latest reply: the new agent's context. */
	readonly requests: readonly string[];
	readonly lastReply?: string;
}

/**
 * Tasks of a chat's to-do list the user handed to another agent from the Tasks card: a subagent, or
 * a new chat beside it, both in the chat's own checkout. They run as the orchestrator's tasks of the
 * chat (so their report wakes the main agent as any subagent's does); this keeps which list item each
 * one does and how it is going, and tells the main agent to leave it alone.
 */
export interface IAgentTaskDelegationService {
	readonly _serviceBrand: undefined;
	/** A chat's handed-over tasks changed (fires with the chat id). */
	readonly onDidChange: Event<string>;
	get(parentId: string): readonly ITaskDelegation[];
	/** Starts the other agent; undefined when the orchestrator refused it. */
	delegate(request: IAgentTaskDelegationRequest): Promise<ITaskDelegation | undefined>;
	/** Opens the chat of the agent that does it, beside the parent chat. */
	open(parentId: string, taskId: string): void;
	/** Tells the chat's running agent the user reordered its open tasks. False when nothing runs to tell. */
	sendOrder(parentId: string, labels: readonly string[]): Promise<boolean>;
}

function delegateState(task: IOrchTask): ITaskDelegation['state'] {
	return task.state === 'completed' ? 'done' : task.state === 'failed' || task.state === 'cancelled' || task.state === 'interrupted' ? 'failed' : 'running';
}

export class AgentTaskDelegationService extends Disposable implements IAgentTaskDelegationService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	private readonly byChat = new Map<string, ITaskDelegation[]>();
	private readonly saver: RunOnceScheduler;

	constructor(
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentSubagentChatService private readonly subagentChats: IAgentSubagentChatService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.restore();
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(this.onDidChange(() => {
			if (!this.saver.isScheduled()) {
				this.saver.schedule();
			}
		}));
		this._register(storage.onWillSaveState(() => this.save()));
		this._register(orchestrator.onDidChangeTasks(ids => this.refresh(ids)));
	}

	get(parentId: string): readonly ITaskDelegation[] {
		return this.byChat.get(parentId) ?? [];
	}

	async delegate(request: IAgentTaskDelegationRequest): Promise<ITaskDelegation | undefined> {
		const { parentId, item, kind } = request;
		try {
			await this.orchestrator.ensureThreadLoaded(parentId);
			const parent = this.orchestrator.getThread(parentId);
			const brief = delegatedTaskBrief(item.index, item.label, request.items);
			const capsule = buildParentCapsule({
				...(parent?.title ? { parentTitle: parent.title } : {}),
				requests: request.requests,
				...(request.lastReply ? { lastReply: request.lastReply } : {}),
				plan: request.items.map(other => ({ content: other.label, status: other.state === 'done' ? 'completed' : other.state === 'current' ? 'in_progress' : 'pending' })),
				siblings: this.orchestrator.tasksOf(parentId).map(task => ({ id: task.id, title: task.title, role: task.role, state: task.state, ...(task.result ? { result: task.result } : {}) })),
			}, 'brief');
			const taskId = newTaskId(id => !!this.orchestrator.getTask(id));
			const title = item.label.replace(/\s+/g, ' ').trim().slice(0, 80);
			const model = parent?.modelRef ? { ref: parent.modelRef, label: parent.modelLabel ?? parent.modelRef } : undefined;
			const events = await this.orchestrator.dispatch({
				type: 'task.spawn',
				spawn: {
					parentId,
					brief,
					title,
					role: 'implementation',
					// A new chat is the user's own: it takes follow-ups like a multitask agent's.
					origin: kind === 'chat' ? 'user' : 'agent',
					// The same checkout as the main agent: the same files, no worktree of its own.
					isolation: 'shared',
					taskId,
					childId: `agent-${generateUuid()}`,
					mode: 'agent',
					...(model ? { modelRef: model.ref, modelLabel: model.label } : {}),
					clientRequestId: `tasks:${parentId}:${taskId}`,
					childPrompt: {
						text: buildTaskPrompt(brief, { parentTitle: parent?.title, role: 'implementation', depth: (parent?.depth ?? 0) + 1, isolation: 'shared', ...(capsule ? { capsule } : {}) }),
						display: { text: brief, brief: true },
						mode: 'agent',
						...(model ? { modelRef: model.ref } : {}),
					},
				},
			});
			const task = this.orchestrator.getTask(taskId);
			if (!task && !events.some(event => event.type === 'task.created')) {
				return undefined;
			}
			const delegation: ITaskDelegation = {
				key: taskMetaKey(item.label),
				label: item.label,
				taskId,
				kind,
				title: task?.title ?? title,
				state: task ? delegateState(task) : 'running',
				at: Date.now(),
			};
			const list = [...this.get(parentId).filter(other => other.key !== delegation.key), delegation].slice(-MAX_PER_CHAT);
			this.byChat.delete(parentId);
			this.byChat.set(parentId, list);
			this._onDidChange.fire(parentId);
			if (kind === 'chat') {
				void this.subagentChats.open(parentId, taskId);
			}
			await this.tell(parentId, delegatedTaskNote(item.index, item.label, delegation.title, kind), kind === 'chat'
				? localize('voltAgent.tasks.handedToChat', "Handed \"{0}\" to a new chat", title)
				: localize('voltAgent.tasks.handedToSubagent', "Handed \"{0}\" to a subagent", title));
			return delegation;
		} catch (err) {
			this.logService.warn('[volt tasks] could not hand a task to another agent', err);
			return undefined;
		}
	}

	open(parentId: string, taskId: string): void {
		void this.subagentChats.open(parentId, taskId);
	}

	async sendOrder(parentId: string, labels: readonly string[]): Promise<boolean> {
		return this.tell(parentId, reorderedTasksNote(labels), localize('voltAgent.tasks.reorderedDisplay', "Reordered the remaining tasks"));
	}

	/**
	 * A note to the chat's agent while it runs: into the running turn when it reads messages between
	 * steps, else after it. An idle chat is not woken for it: nothing works on its list then, and a
	 * handed-over task's report wakes it anyway.
	 */
	private async tell(parentId: string, text: string, display: string): Promise<boolean> {
		if (!this.orchestrator.getThread(parentId)?.active) {
			return false;
		}
		const result = await this.orchestrator.notify(parentId, { text, display: { text: display, notification: true } }, `tasks-${generateUuid()}`, { steer: true });
		return result.outcome === 'steered' || result.outcome === 'queued' || result.outcome === 'started';
	}

	/** Handed-over tasks whose agent moved on: the card follows. */
	private refresh(taskIds: readonly string[]): void {
		const changed = new Set(taskIds);
		for (const [parentId, list] of this.byChat) {
			let dirty = false;
			const next = list.map(delegation => {
				const task = changed.has(delegation.taskId) ? this.orchestrator.getTask(delegation.taskId) : undefined;
				if (!task) {
					return delegation;
				}
				const state = delegateState(task);
				const result = state === 'running' ? undefined : reportLine(task.result ?? task.error);
				if (state === delegation.state && result === delegation.result && task.title === delegation.title) {
					return delegation;
				}
				dirty = true;
				const { result: _old, ...rest } = delegation;
				return { ...rest, state, title: task.title || delegation.title, ...(result ? { result } : {}) };
			});
			if (dirty) {
				this.byChat.set(parentId, next);
				this._onDidChange.fire(parentId);
			}
		}
	}

	private save(): void {
		this.saver.cancel();
		const entries = [...this.byChat].filter(([, list]) => list.length).slice(-MAX_SAVED_CHATS);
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
				if (Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1])) {
					const list = (entry[1] as ITaskDelegation[]).filter(item => item && typeof item.key === 'string' && typeof item.taskId === 'string' && typeof item.label === 'string');
					if (list.length) {
						this.byChat.set(entry[0], list);
					}
				}
			}
		} catch {
			// Unreadable: start without.
		}
	}
}

registerSingleton(IAgentTaskDelegationService, AgentTaskDelegationService, InstantiationType.Delayed);
