/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IVoltRelayEvent, IVoltRelayService } from '../../../../../platform/voltRelay/common/voltRelay.js';
import { cloudEndEvents, cloudLogEvents, cloudResultDetail, cloudResultTitle, cloudTurnId, ICloudLogLine, ICloudTranscriptState } from '../../../../services/voltRuntime/common/cloud/cloudTaskTranscript.js';
import { ICloudTask, isCloudTaskActive } from '../../../../services/voltRuntime/common/cloud/cloudTasks.js';
import { IVoltEvent } from '../../../../services/voltRuntime/common/events.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { agentMessagePlainText } from '../context/agentContextUsage.js';
import { IAgentAssistantMessage } from '../editor/agentEditor.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IAgentSessionControl, turnMessagesFor } from '../editor/agentSessionController.js';

interface ICloudMirror {
	readonly taskId: string;
	readonly chatId: string;
	readonly turnId: string;
	readonly state: ICloudTranscriptState;
	/** The task as last heard of. */
	task: ICloudTask;
	/** Set once the chat is loaded, its turn began and the log so far is drawn; lines that come before wait. */
	controller?: IAgentSessionControl;
	reply?: IAgentAssistantMessage;
	input?: AgentEditorInput;
	readonly pending: ICloudLogLine[];
	seq: number;
	ended: boolean;
}

/** A finished task is drawn after the fact (Volt was closed while it ran) only this long after it ended. */
const CATCH_UP_MS = 3 * 24 * 60 * 60 * 1000;

const LOG_PAGE = 2000;

/**
 * Writes a cloud task into the chat that sent it, so the task reads like any conversation: the
 * prompt, then what the runner's agent said and did as the relay reports it, then a result card
 * (files changed, Open Diff, Apply Locally).
 *
 * Like {@link HarnessSubagentChats} it runs where the transcripts live: the agent server (the
 * default), or the window when agents run in the window. The relay keeps the task's whole log, so
 * a task that ran or finished while Volt was closed is drawn from the start when Volt is back.
 */
export class CloudTaskChats extends Disposable {

	/** Tasks being written now, by task id. */
	private readonly mirrors = new Map<string, ICloudMirror>();
	/** Tasks whose turn is finished in their chat (or that cannot be written): nothing more to do. */
	private readonly settled = new Set<string>();
	private deviceId: string | undefined;
	private syncing: Promise<void> | undefined;

	constructor(
		@IVoltRelayService private readonly relay: IVoltRelayService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(this.relay.onDidChangeState(() => void this.sync()));
		this._register(this.relay.onDidEvent(event => this.onEvent(event)));
		void this.sync();
	}

	private onEvent(event: IVoltRelayEvent): void {
		if (event.type === 'resync') {
			void this.sync();
		} else if (event.type === 'task' && event.data) {
			this.onTask(event.data as ICloudTask, true);
		} else if (event.type === 'task.log' && event.id) {
			const mirror = this.mirrors.get(event.id);
			const lines = (event.data as { lines?: ICloudLogLine[] } | undefined)?.lines;
			if (mirror && Array.isArray(lines)) {
				this.feedLines(mirror, lines);
			}
		}
	}

	/** Reads the relay's tasks: the ones at work, and the ones that ended while nobody was writing them. */
	private sync(): Promise<void> {
		this.syncing ??= (async () => {
			try {
				const state = await this.relay.getState();
				this.deviceId = state.deviceId;
				if (state.status !== 'online') {
					return;
				}
				const reply = await this.relay.request<{ tasks: ICloudTask[] }>('GET', '/tasks?limit=200');
				for (const task of reply.tasks) {
					this.onTask(task, false);
				}
			} catch (err) {
				this.logService.info('[volt cloud] could not read cloud tasks for their chats', err);
			} finally {
				this.syncing = undefined;
			}
		})();
		return this.syncing;
	}

	/** `live`: the relay just reported it; otherwise it is read back, and an old finished task is left alone. */
	private onTask(task: ICloudTask, live: boolean): void {
		const chatId = task.origin?.chatId;
		if (!chatId || !this.deviceId || task.origin.deviceId !== this.deviceId || task.archived || this.settled.has(task.id)) {
			return;
		}
		const mirror = this.mirrors.get(task.id);
		if (mirror) {
			mirror.task = task;
			this.finishIfDone(mirror);
			return;
		}
		if (!live && !isCloudTaskActive(task) && Date.now() - (task.finishedAt ?? task.createdAt) > CATCH_UP_MS) {
			this.settled.add(task.id);
			return;
		}
		this.start(task, chatId);
	}

	private start(task: ICloudTask, chatId: string): void {
		const mirror: ICloudMirror = { taskId: task.id, chatId, turnId: cloudTurnId(task.id), state: { at: 0 }, task, pending: [], seq: 0, ended: false };
		this.mirrors.set(task.id, mirror);
		(async () => {
			const input = AgentEditorInput.acquire(chatId, this.instantiationService);
			await input.ensureLoaded();
			const controller = input.controller;
			if (!controller.applyMirroredEvent) {
				// Another process owns the transcript and writes it.
				this.settle(mirror);
				return;
			}
			const existing = input.messages.find((message): message is IAgentAssistantMessage => message.kind === 'agent' && message.id === mirror.turnId);
			if (existing && !existing.activity?.streaming) {
				// Written to its end in an earlier session.
				this.settle(mirror);
				return;
			}
			let reply: IAgentAssistantMessage;
			if (existing) {
				// Volt closed while the task ran: the reply starts over and is drawn from the whole log.
				const record = existing as unknown as Record<string, unknown>;
				for (const key of Object.keys(record)) {
					delete record[key];
				}
				Object.assign(existing, turnMessagesFor({ turnId: mirror.turnId, text: task.prompt, mode: 'Agent' }).reply);
				reply = existing;
			} else {
				reply = controller.beginTurn({ turnId: mirror.turnId, text: task.prompt, mode: 'Agent' });
				if (!this.history.get(chatId)?.title && task.title) {
					this.history.open(chatId).setMeta({ title: task.title });
				}
			}
			reply.startedAt = task.createdAt;
			controller.applyMirroredEvent(this.envelope(mirror, { type: 'run.start', runId: mirror.turnId, mode: 'agent' }));
			// The log so far; lines the relay reports meanwhile wait in `pending` and repeats are skipped.
			for (let after = 0; ;) {
				const { lines } = await this.relay.request<{ lines: ICloudLogLine[] }>('GET', `/tasks/${encodeURIComponent(task.id)}/log?after=${after}`);
				this.apply(mirror, controller, cloudLogEvents(mirror.turnId, lines, mirror.state));
				if (lines.length < LOG_PAGE) {
					break;
				}
				after = lines[lines.length - 1].i;
			}
			mirror.controller = controller;
			mirror.reply = reply;
			mirror.input = input;
			this.feedLines(mirror, mirror.pending.splice(0));
			this.finishIfDone(mirror);
		})().catch(err => {
			this.mirrors.delete(task.id);
			this.logService.warn('[volt cloud] could not write the chat of a cloud task', err);
		});
	}

	private feedLines(mirror: ICloudMirror, lines: readonly ICloudLogLine[]): void {
		if (!mirror.controller) {
			mirror.pending.push(...lines);
			return;
		}
		if (!mirror.ended) {
			this.apply(mirror, mirror.controller, cloudLogEvents(mirror.turnId, lines, mirror.state));
		}
	}

	/** Ends the turn once the task is done: the error or summary, the result card, the run's end. */
	private finishIfDone(mirror: ICloudMirror): void {
		const task = mirror.task;
		if (mirror.ended || !mirror.controller || !mirror.reply || isCloudTaskActive(task)) {
			return;
		}
		mirror.ended = true;
		const events = cloudEndEvents(mirror.turnId, task, mirror.state);
		const end = events.pop();
		this.apply(mirror, mirror.controller, events);
		if (task.status === 'succeeded') {
			const detail = cloudResultDetail(task);
			mirror.reply.segments.push({ kind: 'notice', severity: 'info', title: cloudResultTitle(task), ...(detail ? { description: detail } : {}), cloudTask: task.id });
		}
		if (end) {
			this.apply(mirror, mirror.controller, [end]);
		}
		if (task.finishedAt !== undefined) {
			// The reply keeps the task's own times, not the moment it was drawn.
			mirror.reply.endedAt = task.finishedAt;
			mirror.reply.durationMs = Math.max(0, task.finishedAt - (task.startedAt ?? task.createdAt));
			mirror.input?.recordAssistant(mirror.reply, true, task.status === 'succeeded' ? 'done' : task.status === 'failed' ? 'error' : 'cancelled', agentMessagePlainText(mirror.reply));
		}
		this.settle(mirror);
	}

	private settle(mirror: ICloudMirror): void {
		this.mirrors.delete(mirror.taskId);
		this.settled.add(mirror.taskId);
	}

	private apply(mirror: ICloudMirror, controller: IAgentSessionControl, events: readonly IVoltEvent[]): void {
		for (const event of events) {
			controller.applyMirroredEvent?.(this.envelope(mirror, event));
		}
	}

	private envelope(mirror: ICloudMirror, event: IVoltEvent) {
		return { seq: ++mirror.seq, runId: mirror.turnId, sessionId: mirror.chatId, timestamp: Date.now(), event };
	}
}
