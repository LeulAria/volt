/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import {
	buildFleetProcesses, fleetFixPrompt, fleetProcessBoard, IFleetProcess, IFleetProcessBoard, IFleetProcessMemo, isFleetProcessLive, markFleetProcessesSeen, outputTail, rememberFleetProcesses,
} from '../../../../services/voltRuntime/common/audit/fleetProcesses.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { plainTerminalText } from '../../../../services/voltRuntime/common/terminalTools.js';
import { ITerminalInstance } from '../../../terminal/browser/terminal.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { IAgentFleetProcessesService } from './agentFleetProcesses.js';
import { IAgentJobWait, IAgentJobWaitsService } from '../jobs/agentJobWaits.js';
import { IAgentTimersService } from '../jobs/agentTimers.js';
import { IAgentTerminalsService } from '../terminals/agentTerminals.js';
import { IAgentWatchedTasksService } from '../terminals/agentWatchedTasks.js';

const STORAGE_KEY = 'volt.fleet.processes';
const CHANGE_DELAY_MS = 200;
const SAVE_MS = 2_000;
/** The end of the output read for a row's details. */
const TAIL_CHARS = 16_000;

/** The last lines on a terminal's screen and scrollback (agent server terminals keep no log in the window). */
function screenText(instance: ITerminalInstance): string | undefined {
	const buffer = instance.xterm?.raw.buffer.active;
	if (!buffer) {
		return undefined;
	}
	const end = buffer.baseY + buffer.cursorY;
	const lines: string[] = [];
	for (let y = Math.max(0, end - 120); y <= end; y++) {
		lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
	}
	return lines.join('\n');
}

function isMemo(value: unknown): value is IFleetProcessMemo {
	const process = (value as Partial<IFleetProcessMemo> | undefined)?.process as Partial<IFleetProcess> | undefined;
	return !!process && typeof process.id === 'string' && typeof process.chatId === 'string' && typeof process.title === 'string'
		&& typeof process.kind === 'string' && typeof process.state === 'string' && typeof process.startedAt === 'number' && Array.isArray(process.urls);
}

export class AgentFleetProcessesService extends Disposable implements IAgentFleetProcessesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	/** Each chat's processes, as last read. */
	private readonly byChat = new Map<string, readonly IFleetProcess[]>();
	private memo = new Map<string, IFleetProcessMemo>();
	/** Output ends of processes that still run (a finished one's is in the memory). */
	private readonly tails = new Map<string, string>();
	private snapshot: IFleetProcessBoard | undefined;

	private readonly changed = this._register(new RunOnceScheduler(() => this._onDidChange.fire(), CHANGE_DELAY_MS));
	private readonly saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));

	constructor(
		@IAgentTerminalsService private readonly terminals: IAgentTerminalsService,
		@IAgentJobWaitsService private readonly jobs: IAgentJobWaitsService,
		@IAgentWatchedTasksService private readonly watched: IAgentWatchedTasksService,
		@IAgentTimersService private readonly timers: IAgentTimersService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IStorageService private readonly storage: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		this.restore();
		// Read at once, not coalesced: a watched job's row is gone as soon as its agent was told it ended.
		const read = (chatId: string) => this.readChat(chatId);
		this._register(terminals.onDidChange(read));
		this._register(jobs.onDidChange(read));
		this._register(watched.onDidChange(read));
		this._register(timers.onDidChange(read));
		this._register(storage.onWillSaveState(() => this.save()));
		void this.history.whenReady.then(() => this.rescan());
		this.rescan();
	}

	board(): IFleetProcessBoard {
		this.snapshot ??= fleetProcessBoard(this.current(), this.memo);
		return this.snapshot;
	}

	get(id: string): IFleetProcess | undefined {
		for (const list of this.byChat.values()) {
			const found = list.find(process => process.id === id);
			if (found) {
				return found;
			}
		}
		return this.memo.get(id)?.process;
	}

	get unseenCount(): number {
		return this.board().finished.length;
	}

	rescan(): void {
		const ids = new Set<string>([...this.byChat.keys(), ...Object.keys(this.orchestrator.getState().threads)]);
		for (const meta of this.history.list({ inWindow: true })) {
			ids.add(meta.id);
		}
		let changed = false;
		for (const id of ids) {
			changed = this.readChat(id, true) || changed;
		}
		if (changed) {
			this.remember();
		}
	}

	private current(): IFleetProcess[] {
		return [...this.byChat.values()].flat();
	}

	/** A job the chat waits on, whether its agent is busy or idle, and one that ended before the agent heard. */
	private jobsOf(chatId: string): IAgentJobWait[] {
		const jobs = new Map<string, IAgentJobWait>();
		for (const job of [...this.jobs.running(chatId), ...this.jobs.visible(chatId)]) {
			jobs.set(job.id, job);
		}
		return [...jobs.values()];
	}

	/** Reads one chat's processes. True when they changed. */
	private readChat(chatId: string, quiet = false): boolean {
		const next = buildFleetProcesses({
			terminals: this.terminals.list(chatId),
			jobs: this.jobsOf(chatId),
			tasks: this.watched.list(chatId),
			timers: this.timers.list(chatId),
		});
		const before = this.byChat.get(chatId) ?? [];
		if (JSON.stringify(before) === JSON.stringify(next)) {
			return false;
		}
		if (next.length) {
			this.byChat.set(chatId, next);
		} else {
			this.byChat.delete(chatId);
		}
		// One that just ended: keep the end of what it printed while its terminal still has it.
		for (const process of next) {
			if (!isFleetProcessLive(process.state) && before.some(old => old.id === process.id && isFleetProcessLive(old.state))) {
				void this.readTail(process.id);
			}
		}
		for (const old of before) {
			if (!next.some(process => process.id === old.id)) {
				this.tails.delete(old.id);
			}
		}
		if (!quiet) {
			this.remember();
		}
		return true;
	}

	private remember(): void {
		const current = this.current();
		const next = rememberFleetProcesses(this.memo, current, Date.now());
		// A process that just ended takes the output read while it ran.
		for (const [id, entry] of next) {
			const tail = this.tails.get(id);
			if (!entry.tail && tail) {
				next.set(id, { ...entry, tail });
				this.tails.delete(id);
			}
		}
		this.memo = next;
		this.touch();
	}

	private touch(): void {
		this.snapshot = undefined;
		if (!this.changed.isScheduled()) {
			this.changed.schedule();
		}
		if (!this.saver.isScheduled()) {
			this.saver.schedule();
		}
	}

	//#region Memory

	private restore(): void {
		const raw = this.storage.get(STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (Array.isArray(parsed)) {
				// Only what waits to be looked at: what its service still lists is read again anyway.
				this.memo = new Map(parsed.filter(isMemo).filter(entry => !entry.seen && !isFleetProcessLive(entry.process.state)).map(entry => [entry.process.id, entry]));
			}
		} catch {
			// A damaged record: start over.
		}
	}

	private save(): void {
		this.saver.cancel();
		const unseen = [...this.memo.values()].filter(entry => !entry.seen);
		if (unseen.length) {
			this.storage.store(STORAGE_KEY, JSON.stringify(unseen), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}

	markSeen(ids: readonly string[]): void {
		const next = markFleetProcessesSeen(this.memo, ids);
		// Seen ones their service no longer lists are forgotten for good.
		this.memo = rememberFleetProcesses(next, this.current(), Date.now());
		this.touch();
	}

	//#endregion

	//#region Output

	tail(id: string): string | undefined {
		return this.tails.get(id) ?? this.memo.get(id)?.tail;
	}

	async readTail(id: string): Promise<string | undefined> {
		const process = this.get(id);
		if (!process) {
			return undefined;
		}
		const text = await this.outputOf(process);
		const tail = text ? outputTail(text) : '';
		if (!tail) {
			return this.tail(id);
		}
		const entry = this.memo.get(id);
		if (entry) {
			if (entry.tail !== tail) {
				this.memo.set(id, { ...entry, tail });
				if (!this.saver.isScheduled()) {
					this.saver.schedule();
				}
			}
		} else {
			this.tails.set(id, tail);
		}
		return tail;
	}

	private async outputOf(process: IFleetProcess): Promise<string | undefined> {
		const terminalId = process.terminalId;
		if (terminalId) {
			// Only the end of the log: a read past the end costs nothing and says how long it is.
			const end = this.terminals.output(terminalId, Number.MAX_SAFE_INTEGER);
			const log = end && this.terminals.output(terminalId, Math.max(0, end.offset - TAIL_CHARS));
			if (log?.text) {
				return plainTerminalText(log.text);
			}
		}
		if (process.outputFile) {
			try {
				const resource = URI.file(process.outputFile);
				const stat = await this.fileService.stat(resource);
				const content = await this.fileService.readFile(resource, { position: Math.max(0, stat.size - TAIL_CHARS) });
				const text = plainTerminalText(content.value.toString());
				if (text.trim()) {
					return text;
				}
			} catch {
				// Not written yet, or cleaned up.
			}
		}
		if (terminalId) {
			const instance = this.terminals.instanceOf(terminalId);
			const screen = instance && screenText(instance);
			if (screen?.trim()) {
				return screen;
			}
		}
		if (process.kind === 'task') {
			const view = this.watched.list(process.chatId).find(task => task.id === process.sourceId);
			if (view?.snapshot.length) {
				return view.snapshot.join('\n');
			}
		}
		return undefined;
	}

	//#endregion

	//#region Actions

	canStop(process: IFleetProcess): boolean {
		return isFleetProcessLive(process.state) && process.state !== 'stopping';
	}

	canRestart(process: IFleetProcess): boolean {
		// Only what Volt itself runs can be run again, and only while its service still has it.
		return (process.kind === 'terminal' && !!this.terminals.get(process.sourceId))
			|| (process.kind === 'task' && this.watched.list(process.chatId).some(task => task.id === process.sourceId));
	}

	canReveal(process: IFleetProcess): boolean {
		if (!process.terminalId) {
			return false;
		}
		const info = this.terminals.get(process.terminalId);
		return !!info && (info.viewable || !!info.outputFile || !!this.terminals.instanceOf(process.terminalId));
	}

	async stop(id: string): Promise<void> {
		const process = this.get(id);
		if (!process) {
			return;
		}
		switch (process.kind) {
			case 'terminal':
			case 'command':
				await this.terminals.stop(process.sourceId);
				break;
			case 'task':
				await this.watched.stop(process.sourceId);
				break;
			case 'watch':
				this.jobs.stop(process.sourceId);
				break;
			case 'timer':
				this.timers.cancel(process.sourceId);
				break;
		}
	}

	async restart(id: string): Promise<void> {
		const process = this.get(id);
		if (process?.kind === 'terminal') {
			await this.terminals.restart(process.sourceId);
		} else if (process?.kind === 'task') {
			await this.watched.rerun(process.sourceId);
		}
		if (process) {
			this.markSeen([process.id]);
		}
	}

	async reveal(id: string): Promise<void> {
		const process = this.get(id);
		if (!process) {
			return;
		}
		// The chat's own tools show the terminal: the chat comes on screen first.
		await this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, process.chatId);
		if (process.kind === 'task') {
			this.watched.reveal(process.sourceId);
		} else if (process.terminalId) {
			this.terminals.reveal(process.terminalId, false);
		}
	}

	async askToFix(id: string): Promise<boolean> {
		const process = this.get(id);
		if (!process) {
			return false;
		}
		const tail = await this.readTail(id).catch(() => undefined);
		const text = fleetFixPrompt(process, tail);
		// Opening the chat ties it to its project, which a message to a chat not opened since launch needs.
		await this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, process.chatId);
		try {
			await this.orchestrator.ensureThreadLoaded(process.chatId);
			const result = await this.orchestrator.submit(process.chatId, { text, display: { text } }, 'auto');
			if (result.outcome === 'rejected') {
				return false;
			}
		} catch {
			return false;
		}
		this.markSeen([id]);
		return true;
	}

	//#endregion
}

registerSingleton(IAgentFleetProcessesService, AgentFleetProcessesService, InstantiationType.Delayed);
