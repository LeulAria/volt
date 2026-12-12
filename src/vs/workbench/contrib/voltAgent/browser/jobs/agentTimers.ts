/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltSandboxSettings } from '../../../../../platform/voltSandbox/common/sandboxPolicy.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { chatExec } from '../../../../services/voltRuntime/common/execContext.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { isSandboxed } from '../../../../services/voltRuntime/common/hostToolSandbox.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import {
	describeTimer, formatTimerSpan, IAgentTimerSpec, ITimerWakeInput, MAX_TIMER_LIFE_MS, nextTimerDelay, parseTimerArgs, TIMER_CANCEL_TOOL_NAME, TIMER_COMMAND_TIMEOUT_MS,
	TIMER_LIST_TOOL_NAME, TIMER_SET_TOOL_NAME, TIMER_TOOLS, timerRunLabel, timerRunLine, timerWakeMessage,
} from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

/** Live timers a chat may have at once. */
const MAX_TIMERS_PER_CHAT = 10;
/** Output of a timer's command kept for its row and its message. */
const TAIL_CHARS = 6_000;
const STORAGE_KEY = 'volt.agent.timers';
const SAVE_MS = 1_000;

/**
 * - `waiting`: counting down to its next fire.
 * - `running`: its command runs now.
 */
export type AgentTimerState = 'waiting' | 'running';

/** One timer of a chat, as its row draws it. */
export interface IAgentTimer {
	readonly source: 'timer';
	readonly id: string;
	readonly chatId: string;
	readonly title: string;
	readonly state: AgentTimerState;
	/** "every 1h", "after 5m, then 25m, then 10m". */
	readonly schedule: string;
	readonly setAt: number;
	/** When it fires next, and when that wait began (for the bar that fills up to it). */
	readonly nextAt: number;
	readonly waitFrom: number;
	/** Fires so far, and in all (undefined: until cancelled). */
	readonly fired: number;
	readonly maxFires: number | undefined;
	/** What its command did last time. */
	readonly line?: string;
	readonly command?: string;
	/** The agent's note to itself, sent back when it fires. */
	readonly message?: string;
	/** Whether a fire sends the agent a message, or only runs the command. */
	readonly wakes: boolean;
}

export const IAgentTimersService = createDecorator<IAgentTimersService>('agentTimersService');

/**
 * Timers the agents set for themselves (timer_set): "in 5 minutes", "every hour", "after 5, then
 * 25, then 10 minutes". Volt keeps the time while the agent is idle, runs the timer's command if it
 * has one, and sends the agent its own note back as a message in the chat when the timer fires.
 */
export interface IAgentTimersService {
	readonly _serviceBrand: undefined;
	/** A chat's timers changed (fires with the chat id). */
	readonly onDidChange: Event<string>;
	/** Every live timer of the chat, next to fire first. */
	list(chatId: string): readonly IAgentTimer[];
	/** What the chat shows under its last reply now: its timers, while its agent is idle. */
	visible(chatId: string): readonly IAgentTimer[];
	/** It never fires again. */
	cancel(id: string): void;
}

/** What a timer starts from (and what is written down to start it again after a reload). */
interface ITimerInit {
	readonly id: string;
	readonly chatId: string;
	readonly spec: IAgentTimerSpec;
	readonly cwd: string | undefined;
	readonly setAt: number;
	readonly fired: number;
	readonly nextAt: number;
	readonly waitFrom: number;
	readonly line?: string;
}

interface ITimer {
	readonly id: string;
	readonly chatId: string;
	readonly spec: IAgentTimerSpec;
	readonly cwd: string | undefined;
	readonly setAt: number;
	/** The sandbox of the turn that set it, while the window lives (a reloaded window runs it as the chat's shell does). */
	readonly sandbox: IVoltSandboxSettings | undefined;
	fired: number;
	nextAt: number;
	waitFrom: number;
	state: AgentTimerState;
	line: string | undefined;
	clock: IDisposable;
}

function isTimerInit(value: unknown): value is ITimerInit {
	const item = value as Partial<ITimerInit> | undefined;
	return !!item && typeof item.id === 'string' && typeof item.chatId === 'string' && typeof item.setAt === 'number' && typeof item.fired === 'number'
		&& typeof item.nextAt === 'number' && !!item.spec && typeof item.spec.title === 'string' && Array.isArray(item.spec.delays);
}

function resolveCwd(requested: string | undefined, base: string | undefined): string | undefined {
	if (!requested) {
		return base;
	}
	if (requested.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(requested)) {
		return requested;
	}
	return base ? URI.joinPath(URI.file(base), requested).fsPath : requested;
}

function clockTime(at: number): string {
	return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export class AgentTimersService extends Disposable implements IAgentTimersService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	private readonly timers = new Map<string, ITimer>();
	/** Whether each chat was idle when last looked at, so only a turn starting or ending redraws. */
	private readonly idle = new Map<string, boolean>();
	private readonly saver: RunOnceScheduler;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentWorkspaceService workspace: IAgentWorkspaceService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(hostTools.registerToolProvider({
			tools: TIMER_TOOLS,
			invoke: (name, args, call) => this.invoke(name, args, call),
		}));
		// Timers are written down with the time they fire at, so a reloaded window keeps them.
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(this.onDidChange(() => {
			if (!this.saver.isScheduled()) {
				this.saver.schedule();
			}
		}));
		this._register(storage.onWillSaveState(() => this.save()));
		void this.restore();
		// The rows sit under the idle agent's reply: a turn starting or ending shows or hides them.
		this._register(orchestrator.onDidChange(change => {
			for (const chatId of change.threads) {
				const idle = this.isIdle(chatId);
				if (this.idle.get(chatId) !== idle) {
					this.idle.set(chatId, idle);
					if (this.timersOf(chatId).length) {
						this._onDidChange.fire(chatId);
					}
				}
			}
		}));
		// A deleted chat takes its timers with it.
		this._register(workspace.onDidChange(e => {
			if (e.slot === undefined && !workspace.get(e.sessionId)) {
				for (const timer of this.timersOf(e.sessionId)) {
					this.drop(timer);
				}
			}
		}));
		this._register(toDisposable(() => {
			for (const timer of this.timers.values()) {
				timer.clock.dispose();
			}
			this.timers.clear();
		}));
	}

	//#region What the chat shows

	list(chatId: string): readonly IAgentTimer[] {
		return this.timersOf(chatId).sort((a, b) => a.nextAt - b.nextAt).map(timer => this.viewOf(timer));
	}

	visible(chatId: string): readonly IAgentTimer[] {
		return this.isIdle(chatId) ? this.list(chatId) : [];
	}

	cancel(id: string): void {
		const timer = this.timers.get(id);
		if (timer) {
			this.drop(timer);
			this._onDidChange.fire(timer.chatId);
		}
	}

	private viewOf(timer: ITimer): IAgentTimer {
		return {
			source: 'timer',
			id: timer.id,
			chatId: timer.chatId,
			title: timer.spec.title,
			state: timer.state,
			schedule: describeTimer(timer.spec),
			setAt: timer.setAt,
			nextAt: timer.nextAt,
			waitFrom: timer.waitFrom,
			fired: timer.fired,
			maxFires: timer.spec.maxFires,
			wakes: timer.spec.wake,
			...(timer.line ? { line: timer.line } : {}),
			...(timer.spec.command ? { command: timer.spec.command } : {}),
			...(timer.spec.message ? { message: timer.spec.message } : {}),
		};
	}

	private isIdle(chatId: string): boolean {
		return !this.orchestrator.getThread(chatId)?.active;
	}

	private timersOf(chatId: string): ITimer[] {
		return [...this.timers.values()].filter(timer => timer.chatId === chatId);
	}

	//#endregion

	//#region The tools

	private async invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		if (!chatId) {
			return { error: `${name} only works from a Volt chat.` };
		}
		try {
			switch (name) {
				case TIMER_SET_TOOL_NAME: return this.set(chatId, args, call);
				case TIMER_LIST_TOOL_NAME: return this.describe(chatId);
				case TIMER_CANCEL_TOOL_NAME: return this.cancelFor(chatId, args);
			}
		} catch (err) {
			this.logService.warn(`[volt timers] ${name} failed`, err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
		return { error: `Unknown tool ${name}` };
	}

	private set(chatId: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): IVoltHostToolResult {
		const spec = parseTimerArgs(args);
		if ('error' in spec) {
			return { error: spec.error };
		}
		if (this.timersOf(chatId).length >= MAX_TIMERS_PER_CHAT) {
			return { error: `This chat already has ${MAX_TIMERS_PER_CHAT} timers. Cancel one with ${TIMER_CANCEL_TOOL_NAME} first.` };
		}
		const first = nextTimerDelay(spec, 0);
		if (first === undefined) {
			return { error: 'This timer would never fire.' };
		}
		const now = Date.now();
		// Unique across windows and reloads: the id also keys each call back, which is never sent twice.
		const id = `timer-${generateUuid().slice(0, 6)}`;
		const timer = this.add({ id, chatId, spec, cwd: resolveCwd(spec.cwd, call?.cwd), setAt: now, fired: 0, nextAt: now + first, waitFrom: now }, isSandboxed(call?.sandbox) ? call.sandbox : undefined);
		this._onDidChange.fire(chatId);
		const what = spec.wake
			? (spec.command ? `runs \`${spec.command}\` and sends you its output with your note` : 'sends you your note')
			: `runs \`${spec.command}\` and shows the user the result (you are not called)`;
		return {
			text: [
				`Set "${spec.title}" as ${id}: ${describeTimer(spec)}. It first fires at ${clockTime(timer.nextAt)} (in ${formatTimerSpan(first)}); then Volt ${what}.`,
				'The user sees its countdown under your reply and in the side toolbar, where they can cancel it.',
				'Tell them in a line what you set, then end your turn; do not sleep, poll or loop to pass the time.',
			].join(' '),
		};
	}

	private describe(chatId: string): IVoltHostToolResult {
		const timers = this.list(chatId);
		if (!timers.length) {
			return { text: 'This chat has no timers.' };
		}
		const now = Date.now();
		return {
			text: timers.map(timer => {
				const runs = timer.fired ? `, fired ${timer.fired}${timer.maxFires !== undefined ? ` of ${timer.maxFires}` : ''} time(s)` : '';
				const next = timer.state === 'running' ? 'its command runs now' : `fires next in ${formatTimerSpan(Math.max(0, timer.nextAt - now))} (${clockTime(timer.nextAt)})`;
				return `${timer.id} "${timer.title}": ${timer.schedule}; ${next}${runs}.${timer.message ? ` Note: ${timer.message}` : ''}${timer.command ? ` Command: \`${timer.command}\`.` : ''}`;
			}).join('\n'),
		};
	}

	private cancelFor(chatId: string, args: Record<string, unknown>): IVoltHostToolResult {
		const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined;
		const mine = this.timersOf(chatId);
		const targets = id ? mine.filter(timer => timer.id === id) : mine;
		if (!targets.length) {
			return id ? { error: `This chat has no timer ${id}. ${TIMER_LIST_TOOL_NAME} lists them.` } : { text: 'This chat has no timers.' };
		}
		for (const timer of targets) {
			this.drop(timer);
		}
		this._onDidChange.fire(chatId);
		return { text: `Cancelled ${targets.map(timer => `"${timer.spec.title}" (${timer.id})`).join(', ')}.` };
	}

	//#endregion

	//#region Keeping time

	private add(init: ITimerInit, sandbox?: IVoltSandboxSettings): ITimer {
		const timer: ITimer = {
			id: init.id,
			chatId: init.chatId,
			spec: init.spec,
			cwd: init.cwd,
			setAt: init.setAt,
			sandbox,
			fired: init.fired,
			nextAt: init.nextAt,
			waitFrom: init.waitFrom,
			state: 'waiting',
			line: init.line,
			clock: Disposable.None,
		};
		this.timers.set(timer.id, timer);
		this.arm(timer);
		return timer;
	}

	/** Counts down to `nextAt`; one that is overdue (the window was closed) fires now, once. */
	private arm(timer: ITimer): void {
		timer.clock.dispose();
		timer.clock = disposableTimeout(() => void this.fire(timer), Math.max(0, timer.nextAt - Date.now()));
	}

	private drop(timer: ITimer): void {
		timer.clock.dispose();
		this.timers.delete(timer.id);
	}

	private async fire(timer: ITimer): Promise<void> {
		if (this.timers.get(timer.id) !== timer) {
			return;
		}
		const fired = timer.fired + 1;
		let run: ITimerWakeInput['run'];
		if (timer.spec.command) {
			timer.state = 'running';
			this._onDidChange.fire(timer.chatId);
			run = await this.runCommand(timer, fired);
			// Cancelled while its command ran: nothing more to say.
			if (this.timers.get(timer.id) !== timer) {
				return;
			}
			timer.line = timerRunLine(run);
		}
		const now = Date.now();
		timer.fired = fired;
		const expired = now - timer.setAt > MAX_TIMER_LIFE_MS;
		const nextMs = expired ? undefined : nextTimerDelay(timer.spec, fired);
		if (nextMs === undefined) {
			this.drop(timer);
		} else {
			timer.state = 'waiting';
			timer.waitFrom = now;
			timer.nextAt = now + nextMs;
			this.arm(timer);
		}
		this._onDidChange.fire(timer.chatId);
		if (timer.spec.wake) {
			await this.wake(timer.chatId, `${timer.id}-${fired}`, { id: timer.id, spec: timer.spec, fired, nextMs, run, expired });
		}
	}

	private async runCommand(timer: ITimer, fired: number): Promise<NonNullable<ITimerWakeInput['run']>> {
		const command = timer.spec.command!;
		try {
			const recorded = this.runtime.chatExec(timer.chatId, 'agent-shell');
			const exec = timer.sandbox ? chatExec(timer.chatId, timer.sandbox, recorded.sandbox?.workspaceRoots ?? (timer.cwd ? [timer.cwd] : []), 'agent-shell') : recorded;
			const result = await this.stdio.exec({ id: `${timer.id}-${fired}`, command, cwd: timer.cwd, timeoutMs: TIMER_COMMAND_TIMEOUT_MS, inlineChars: TAIL_CHARS, ...exec });
			if (result.refused) {
				return { output: '', exitCode: undefined, refused: result.refused.reason };
			}
			return { output: result.combined, exitCode: result.exitCode ?? undefined, timedOut: result.timedOut };
		} catch (err) {
			return { output: '', exitCode: undefined, refused: err instanceof Error ? err.message : String(err) };
		}
	}

	/** Calls the chat's agent back with the timer's note (`turnId` is never sent twice). */
	private async wake(chatId: string, turnId: string, input: ITimerWakeInput): Promise<void> {
		const { text, summary } = timerWakeMessage(input);
		try {
			// News for a snoozed chat brings it back to the inbox, where the user sees it working.
			if (this.history.get(chatId)?.snoozed) {
				await this.history.setSnoozed(chatId, false);
			}
			const result = await this.orchestrator.notify(chatId, { text, display: { text: summary, notification: true } }, turnId);
			if (result.outcome === 'rejected') {
				this.logService.info(`[volt timers] ${chatId} did not take ${input.id} (${timerRunLabel(input.fired, input.spec.maxFires)}): ${result.reason ?? ''}`);
			}
		} catch (err) {
			this.logService.warn('[volt timers] could not call the chat back', err);
		}
	}

	//#endregion

	//#region Across reloads

	private save(): void {
		this.saver.cancel();
		const live = [...this.timers.values()].map((timer): ITimerInit => ({
			id: timer.id,
			chatId: timer.chatId,
			spec: timer.spec,
			cwd: timer.cwd,
			setAt: timer.setAt,
			fired: timer.fired,
			nextAt: timer.nextAt,
			waitFrom: timer.waitFrom,
			...(timer.line ? { line: timer.line } : {}),
		}));
		if (live.length) {
			this.storage.store(STORAGE_KEY, JSON.stringify(live), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}

	/** Timers the window kept before it reloaded: they count down to the same times. */
	private async restore(): Promise<void> {
		const raw = this.storage.get(STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return;
		}
		let stored: unknown;
		try {
			stored = JSON.parse(raw);
		} catch {
			return;
		}
		await Promise.all([this.history.whenReady, this.orchestrator.whenReady]);
		const restored = new Set<string>();
		for (const item of Array.isArray(stored) ? stored : []) {
			if (isTimerInit(item) && !this.timers.has(item.id) && this.history.get(item.chatId)) {
				this.add({ ...item, waitFrom: typeof item.waitFrom === 'number' ? item.waitFrom : item.setAt });
				restored.add(item.chatId);
			}
		}
		for (const chatId of restored) {
			this._onDidChange.fire(chatId);
		}
	}

	//#endregion
}

registerSingleton(IAgentTimersService, AgentTimersService, InstantiationType.Delayed);

/** Serves the timer tools from the start, and keeps restored timers counting, before any chat shows a row. */
class AgentTimersContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentTimers';
	constructor(@IAgentTimersService _service: IAgentTimersService) { }
}

registerWorkbenchContribution2(AgentTimersContribution.ID, AgentTimersContribution, WorkbenchPhase.AfterRestored);
