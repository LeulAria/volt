/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { emptyOrchState, IAgentOrchestratorService, IOrchChange, IOrchPrompt, IOrchState, IOrchSubmitResult, IOrchTask, IOrchThread, IOrchTurnHost, IOrchWorkspaceMover, OrchCommandBody, OrchDelivery, OrchEvent } from '../../voltRuntime/common/orchestration/orchestrator.js';
import { IWorkspaceMoveSpec } from '../../voltRuntime/common/git/workspaceMove.js';
import { orchIsTurnCurrent, orchTaskForToolCall, orchTasksOf } from '../../voltRuntime/common/orchestration/orchestratorQueries.js';
import { IVoltOptimisticService } from '../../voltRuntime/common/optimistic/voltOptimistic.js';
import { IAgentServerClientService } from './agentServerClient.js';
import { bindOptimisticToAgentServer } from './agentServerOptimistic.js';

/** A prompt's send waits this long for the server (it loads the chat first) before it is sent again. */
const SUBMIT_TIMEOUT_MS = 60_000;

/**
 * The agent server's orchestrator, as this window sees it: its state is the mirror of the
 * server's threads and tasks; commands, sends, moves and cancels go to the server. Turns and
 * moves run there, so this window is never the turn host or the workspace mover.
 */
export class RemoteAgentOrchestratorService extends Disposable implements IAgentOrchestratorService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IOrchChange>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidChangeTasks = this._register(new Emitter<readonly string[]>());
	readonly onDidChangeTasks = this._onDidChangeTasks.event;
	private readonly _onDidStop = this._register(new Emitter<string>());
	readonly onDidStop = this._onDidStop.event;

	readonly whenReady: Promise<void>;
	private state: IOrchState | undefined;

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IVoltOptimisticService private readonly optimistic: IVoltOptimisticService,
	) {
		super();
		bindOptimisticToAgentServer(optimistic, client);
		this.whenReady = client.whenReady;
		this._register(client.onDidChangeCollection(e => {
			if (e.col !== 'orch.threads' && e.col !== 'orch.tasks' && e.col !== 'orch.meta') {
				return;
			}
			this.state = undefined;
			if (e.col === 'orch.threads') {
				this._onDidChange.fire({ threads: e.keys, tasks: [] });
			} else if (e.col === 'orch.tasks') {
				this._onDidChange.fire({ threads: [], tasks: e.keys });
				this._onDidChangeTasks.fire(e.keys);
			}
		}));
		this._register(client.onServerEvent(event => {
			const stop = event as { kind?: string; threadId?: string };
			if (stop.kind === 'orch.stop' && typeof stop.threadId === 'string') {
				this._onDidStop.fire(stop.threadId);
			}
		}));
	}

	getState(): IOrchState {
		if (!this.state) {
			const mirror = this.client.mirror;
			const meta = mirror.get<{ seq: number; conflicts: IOrchState['conflicts'] }>('orch.meta', 'state');
			this.state = {
				...emptyOrchState(),
				seq: meta?.seq ?? 0,
				conflicts: meta?.conflicts ?? {},
				threads: Object.fromEntries(mirror.entries<IOrchThread>('orch.threads')),
				tasks: Object.fromEntries(mirror.entries<IOrchTask>('orch.tasks')),
			};
		}
		return this.state;
	}

	getThread(threadId: string): IOrchThread | undefined {
		return this.client.mirror.get<IOrchThread>('orch.threads', threadId);
	}

	getTask(taskId: string): IOrchTask | undefined {
		return this.client.mirror.get<IOrchTask>('orch.tasks', taskId);
	}

	tasksOf(threadId: string): readonly IOrchTask[] {
		return orchTasksOf(this.getState(), threadId);
	}

	taskForToolCall(threadId: string, toolCallId: string): IOrchTask | undefined {
		return orchTaskForToolCall(this.getState(), threadId, toolCallId);
	}

	isTurnCurrent(threadId: string, turnId: string): boolean {
		return orchIsTurnCurrent(this.getState(), threadId, turnId);
	}

	/**
	 * Commands for one chat reach the server in the order given, one at a time (other chats' beside
	 * them). Each carries an id the orchestrator keeps a receipt for, so one that was lost with a
	 * dropped connection, or not answered in time, is sent again and acted on once: the answer to
	 * the repeat has no events when the first send did arrive.
	 */
	dispatch(command: OrchCommandBody & { readonly id?: string }): Promise<readonly OrchEvent[]> {
		const id = command.id ?? generateUuid();
		const target = command as { readonly threadId?: string; readonly taskId?: string };
		return this.optimistic.commands.enqueue<readonly OrchEvent[]>({
			kind: `orchestrator.${command.type}`,
			key: `orch:${target.threadId ?? target.taskId ?? '*'}`,
			idempotencyKey: id,
			payload: command,
			run: () => this.client.call('orchestrator.dispatch', { ...command, id }),
		}).result;
	}

	/**
	 * A prompt goes out after the chat's commands before it, and is never lost to a connection that
	 * dropped under it: it waits for the connection and is sent again, the turn id telling the
	 * server it is the same prompt (`duplicate` then means the first send arrived; what became of
	 * it is read from the chat).
	 */
	submit(threadId: string, prompt: IOrchPrompt, delivery: OrchDelivery, turnId = generateUuid()): Promise<IOrchSubmitResult> {
		const commandId = `submit:${turnId}`;
		return this.optimistic.commands.enqueue<IOrchSubmitResult>({
			kind: 'orchestrator.submit',
			key: `orch:${threadId}`,
			idempotencyKey: commandId,
			payload: { threadId, turnId, delivery },
			timeoutMs: SUBMIT_TIMEOUT_MS,
			run: async command => {
				const result = await this.client.call<IOrchSubmitResult>('orchestrator.submit', threadId, prompt, delivery, turnId, commandId);
				if (result.outcome !== 'duplicate' || command.sends < 2) {
					return result;
				}
				const thread = this.getThread(threadId);
				if (thread?.active?.id === turnId) {
					return { outcome: 'started' };
				}
				return thread?.queue.some(item => item.id === turnId) ? { outcome: 'queued' } : result;
			},
		}).result;
	}

	move(threadId: string, spec: IWorkspaceMoveSpec, options: { readonly by: 'user' | 'agent'; readonly stop?: boolean }): Promise<IOrchSubmitResult> {
		return this.client.call('orchestrator.move', threadId, spec, options);
	}

	resumeLimit(threadId: string): Promise<IOrchSubmitResult> {
		return this.client.call('orchestrator.resumeLimit', threadId);
	}

	configureLimit(threadId: string, auto: boolean | undefined): Promise<void> {
		return this.client.call('orchestrator.configureLimit', threadId, auto);
	}

	notify(threadId: string, prompt: IOrchPrompt, turnId: string, options?: { readonly interrupt?: boolean; readonly steer?: boolean }): Promise<IOrchSubmitResult> {
		return this.client.call('orchestrator.notify', threadId, prompt, turnId, options);
	}

	multitaskQueue(threadId: string, itemIds?: readonly string[]): Promise<number> {
		return this.client.call('orchestrator.multitaskQueue', threadId, itemIds);
	}

	cancel(threadId: string, options?: { readonly cascade?: 'turn' | 'all' }): Promise<void> {
		return this.client.call('orchestrator.cancel', threadId, options);
	}

	async ensureThreadLoaded(threadId: string): Promise<void> {
		await this.whenReady;
		await this.client.call('orchestrator.ensureThreadLoaded', threadId);
	}

	/** Turns run in the server's own turn host. */
	setTurnHost(_host: IOrchTurnHost): IDisposable {
		return toDisposable(() => { });
	}

	/** Moves run in the server's own workspace mover (they also happen while no window is open). */
	setWorkspaceMover(_mover: IOrchWorkspaceMover): IDisposable {
		return toDisposable(() => { });
	}

	autoResumeDefault(): boolean {
		return this.client.mirror.get<boolean>('runtime', 'autoResumeDefault') ?? true;
	}

	keepsWorking(): boolean {
		return this.client.mirror.get<boolean>('runtime', 'keepsWorking') ?? true;
	}
}
