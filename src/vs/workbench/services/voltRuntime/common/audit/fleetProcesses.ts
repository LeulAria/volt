/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The Fleet page's "Background" group: everything that runs for a chat without its agent's turn.
 * Terminals the agent started (dev servers, builds), commands a CLI agent left running in the
 * background, jobs and tasks Volt watches for it, and timers it set. One row each, whichever
 * service knows it, and a finished one stays listed until the user has looked at it.
 *
 * This module is pure: plain inputs in, rows out. The window service (agentFleetProcesses.ts)
 * gathers the inputs and keeps the memory.
 */

import { checkoutKey, IFleetBoardRow, isWorkingFleetState } from './fleetBoard.js';

/**
 * - `terminal`: a terminal Volt runs for the agent (terminal_start).
 * - `command`: a command a CLI agent runs in the background itself.
 * - `watch`: a job outside Volt that it checks for the agent (watch_job).
 * - `task`: a command Volt runs, re-runs and has the agent fix (task_watch).
 * - `timer`: a timer the agent set for itself.
 */
export type FleetProcessKind = 'terminal' | 'command' | 'watch' | 'task' | 'timer';

/**
 * Live: `starting`, `running`, `ready` (a server that is up), `attention` (it asks for input),
 * `fixing` (the agent repairs a failed run), `stopping`, `scheduled` (a timer counting down).
 * Ended: `done`, `failed`, `stopped`.
 */
export type FleetProcessState = 'starting' | 'running' | 'ready' | 'attention' | 'fixing' | 'stopping' | 'scheduled' | 'done' | 'failed' | 'stopped';

export interface IFleetProcess {
	/** Unique on the board: the kind and the id its own service gave it. */
	readonly id: string;
	readonly kind: FleetProcessKind;
	/** Its id in the service that runs it. */
	readonly sourceId: string;
	readonly chatId: string;
	readonly title: string;
	/** The command line (a watch: its check). */
	readonly command?: string;
	readonly cwd?: string;
	readonly state: FleetProcessState;
	readonly startedAt: number;
	readonly endedAt?: number;
	/** When it last printed something. */
	readonly lastActivity?: number;
	readonly exitCode?: number;
	/** The latest line it printed. */
	readonly line?: string;
	/** 0 to 1, when it says how far along it is. */
	readonly progress?: number;
	readonly urls: readonly string[];
	/** Why it failed, one line. */
	readonly error?: string;
	/** The terminal that shows its output, when it has one. */
	readonly terminalId?: string;
	/** A background command's output file. */
	readonly outputFile?: string;
	/** A timer: when it fires next, when that wait began, and its schedule in words. */
	readonly nextAt?: number;
	readonly waitFrom?: number;
	readonly schedule?: string;
	/** A watched task: the attempt it is on, and how many it may take. */
	readonly attempt?: number;
	readonly maxAttempts?: number;
	/** One sentence on where it stands. */
	readonly note?: string;
}

//#region Inputs (what the window's services hand over; their own types fit these)

export interface IFleetTerminalInput {
	readonly id: string;
	readonly chatId: string;
	readonly command: string;
	readonly label: string;
	readonly cwd: string | undefined;
	readonly status: 'starting' | 'running' | 'ready' | 'attention' | 'stopping' | 'completed' | 'failed' | 'stopped';
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly lastActivity: number;
	readonly exitCode?: number;
	readonly urls: readonly string[];
	readonly error?: string;
	readonly kind: 'terminal' | 'agent-task';
	readonly outputFile?: string;
}

export interface IFleetJobInput {
	readonly id: string;
	readonly chatId: string;
	readonly title: string;
	readonly source: 'watch' | 'agent-task';
	readonly state: 'running' | 'done' | 'failed' | 'timedOut' | 'broken' | 'stopped';
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly line?: string;
	readonly progress?: number;
	readonly check?: string;
	readonly terminalId?: string;
}

export interface IFleetWatchedTaskInput {
	readonly id: string;
	readonly chatId: string;
	readonly title: string;
	readonly command: string;
	readonly state: 'running' | 'fixing' | 'passed' | 'failed' | 'stuck' | 'exhausted' | 'stopped';
	readonly attempts: readonly { readonly number: number; readonly terminalId: string | undefined; readonly reason?: string }[];
	readonly maxAttempts: number;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly snapshot: readonly string[];
	readonly note?: string;
	readonly terminalId?: string;
}

export interface IFleetTimerInput {
	readonly id: string;
	readonly chatId: string;
	readonly title: string;
	readonly state: 'waiting' | 'running';
	readonly schedule: string;
	readonly setAt: number;
	readonly nextAt: number;
	readonly waitFrom: number;
	readonly line?: string;
	readonly command?: string;
}

export interface IFleetProcessSources {
	readonly terminals?: readonly IFleetTerminalInput[];
	readonly jobs?: readonly IFleetJobInput[];
	readonly tasks?: readonly IFleetWatchedTaskInput[];
	readonly timers?: readonly IFleetTimerInput[];
}

//#endregion

export function isFleetProcessLive(state: FleetProcessState): boolean {
	return state !== 'done' && state !== 'failed' && state !== 'stopped';
}

function oneLine(text: string | undefined, max = 240): string | undefined {
	const line = (text ?? '').replace(/\s+/g, ' ').trim();
	return line ? (line.length > max ? `${line.slice(0, max - 1).trimEnd()}\u2026` : line) : undefined;
}

/** A terminal counts as starting until something says it is up; one that already prints is running. */
function terminalState(terminal: IFleetTerminalInput): FleetProcessState {
	if (terminal.status === 'starting' && terminal.lastActivity > terminal.startedAt) {
		return 'running';
	}
	return terminal.status === 'completed' ? 'done' : terminal.status;
}

/**
 * One row per thing that runs. A watched task's terminals and an agent's background command that a
 * job row also describes are folded into one row, so nothing is listed twice.
 */
export function buildFleetProcesses(sources: IFleetProcessSources): IFleetProcess[] {
	const out: IFleetProcess[] = [];
	const terminals = new Map((sources.terminals ?? []).map(terminal => [terminal.id, terminal]));
	const claimed = new Set<string>();

	for (const task of sources.tasks ?? []) {
		for (const attempt of task.attempts) {
			if (attempt.terminalId) {
				claimed.add(attempt.terminalId);
			}
		}
		const terminal = task.terminalId ? terminals.get(task.terminalId) : undefined;
		const last = task.attempts.at(-1);
		const state: FleetProcessState = task.state === 'passed' ? 'done' : task.state === 'stuck' || task.state === 'exhausted' ? 'failed' : task.state;
		const line = oneLine([...task.snapshot].reverse().find(text => text.trim()));
		out.push({
			id: `task:${task.id}`,
			kind: 'task',
			sourceId: task.id,
			chatId: task.chatId,
			title: task.title || task.command,
			command: task.command,
			...(terminal?.cwd ? { cwd: terminal.cwd } : {}),
			state,
			startedAt: task.startedAt,
			...(task.endedAt !== undefined ? { endedAt: task.endedAt } : {}),
			...(terminal ? { lastActivity: terminal.lastActivity } : {}),
			...(line ? { line } : {}),
			urls: terminal?.urls ?? [],
			...(state === 'failed' && last?.reason ? { error: oneLine(last.reason) } : {}),
			...(task.terminalId ? { terminalId: task.terminalId } : {}),
			...(last ? { attempt: last.number } : {}),
			maxAttempts: task.maxAttempts,
			...(task.note ? { note: task.note } : {}),
		});
	}

	// What a job row knows of an agent's background command: its last line and how far it is.
	const taskJobs = new Map<string, IFleetJobInput>();
	for (const job of sources.jobs ?? []) {
		if (job.source === 'agent-task') {
			if (job.terminalId) {
				taskJobs.set(job.terminalId, job);
			}
			continue;
		}
		const state: FleetProcessState = job.state === 'timedOut' || job.state === 'broken' ? 'failed' : job.state;
		out.push({
			id: `watch:${job.id}`,
			kind: 'watch',
			sourceId: job.id,
			chatId: job.chatId,
			title: job.title,
			...(job.check ? { command: job.check } : {}),
			state,
			startedAt: job.startedAt,
			...(job.endedAt !== undefined ? { endedAt: job.endedAt } : {}),
			...(job.line ? { line: oneLine(job.line) } : {}),
			...(job.progress !== undefined ? { progress: job.progress } : {}),
			urls: [],
			...(job.state === 'timedOut' ? { error: 'Timed out' } : job.state === 'broken' ? { error: 'Its check stopped working' } : {}),
		});
	}

	for (const terminal of sources.terminals ?? []) {
		if (claimed.has(terminal.id)) {
			continue;
		}
		const job = taskJobs.get(terminal.id);
		const kind: FleetProcessKind = terminal.kind === 'agent-task' ? 'command' : 'terminal';
		out.push({
			id: `${kind}:${terminal.id}`,
			kind,
			sourceId: terminal.id,
			chatId: terminal.chatId,
			title: terminal.label || terminal.command,
			command: terminal.command,
			...(terminal.cwd ? { cwd: terminal.cwd } : {}),
			state: terminalState(terminal),
			startedAt: terminal.startedAt,
			...(terminal.endedAt !== undefined ? { endedAt: terminal.endedAt } : {}),
			lastActivity: terminal.lastActivity,
			...(terminal.exitCode !== undefined ? { exitCode: terminal.exitCode } : {}),
			...(job?.line ? { line: oneLine(job.line) } : {}),
			...(job?.progress !== undefined ? { progress: job.progress } : {}),
			urls: terminal.urls,
			...(terminal.error ? { error: oneLine(terminal.error) } : {}),
			terminalId: terminal.id,
			...(terminal.outputFile ? { outputFile: terminal.outputFile } : {}),
		});
	}

	for (const timer of sources.timers ?? []) {
		out.push({
			id: `timer:${timer.id}`,
			kind: 'timer',
			sourceId: timer.id,
			chatId: timer.chatId,
			title: timer.title,
			...(timer.command ? { command: timer.command } : {}),
			state: timer.state === 'running' ? 'running' : 'scheduled',
			startedAt: timer.setAt,
			...(timer.line ? { line: oneLine(timer.line) } : {}),
			urls: [],
			nextAt: timer.nextAt,
			waitFrom: timer.waitFrom,
			schedule: timer.schedule,
		});
	}
	return out;
}

//#region Finished, until seen

/** A finished process the board remembers: what it was, the end of what it printed, and whether the user looked. */
export interface IFleetProcessMemo {
	readonly process: IFleetProcess;
	readonly tail?: string;
	readonly seen?: boolean;
}

/** A finished process nobody looked at leaves the board after this long. */
export const FLEET_PROCESS_KEEP_MS = 24 * 3_600_000;
/** At most this many finished processes wait to be looked at. */
export const FLEET_PROCESS_KEEP = 30;

/**
 * The memory after reading the services again.
 * - A process that ended is remembered, unseen, even after its service forgets it (the agent was
 *   told, its chip was closed): the user still gets to see how it went.
 * - One the user or the agent stopped is no news: it is remembered as seen.
 * - One that runs again (a restart) is forgotten, and so is one that went away while it ran.
 * - Seen ones are kept only while their service still lists them, so they do not come back.
 */
export function rememberFleetProcesses(memo: ReadonlyMap<string, IFleetProcessMemo>, current: readonly IFleetProcess[], now: number, options: { readonly keepMs?: number; readonly keep?: number } = {}): Map<string, IFleetProcessMemo> {
	const keepMs = options.keepMs ?? FLEET_PROCESS_KEEP_MS;
	const next = new Map<string, IFleetProcessMemo>();
	const listed = new Set<string>();
	const old = (process: IFleetProcess) => now - (process.endedAt ?? process.startedAt) >= keepMs;
	for (const process of current) {
		listed.add(process.id);
		if (isFleetProcessLive(process.state)) {
			continue;
		}
		const before = memo.get(process.id);
		const seen = !!before?.seen || process.state === 'stopped' || old(process);
		next.set(process.id, { process, ...(before?.tail ? { tail: before.tail } : {}), ...(seen ? { seen } : {}) });
	}
	for (const [id, entry] of memo) {
		if (!listed.has(id) && !entry.seen && !old(entry.process)) {
			next.set(id, entry);
		}
	}
	const unseen = [...next.values()].filter(entry => !entry.seen).sort((a, b) => (b.process.endedAt ?? 0) - (a.process.endedAt ?? 0));
	for (const entry of unseen.slice(options.keep ?? FLEET_PROCESS_KEEP)) {
		if (listed.has(entry.process.id)) {
			next.set(entry.process.id, { ...entry, seen: true });
		} else {
			next.delete(entry.process.id);
		}
	}
	return next;
}

/** The memory with these marked as looked at. */
export function markFleetProcessesSeen(memo: ReadonlyMap<string, IFleetProcessMemo>, ids: readonly string[]): Map<string, IFleetProcessMemo> {
	const next = new Map(memo);
	for (const id of ids) {
		const entry = next.get(id);
		if (entry && !entry.seen) {
			next.set(id, { ...entry, seen: true });
		}
	}
	return next;
}

export interface IFleetProcessBoard {
	/** What runs now: the ones asking for input first, then the newest; timers last, the next to fire first. */
	readonly running: readonly IFleetProcess[];
	/** What ended and was not looked at yet, the latest first. */
	readonly finished: readonly IFleetProcess[];
}

function liveRank(process: IFleetProcess): number {
	return process.state === 'attention' ? 0 : process.state === 'scheduled' ? 2 : 1;
}

export function fleetProcessBoard(current: readonly IFleetProcess[], memo: ReadonlyMap<string, IFleetProcessMemo>): IFleetProcessBoard {
	const running = current
		.filter(process => isFleetProcessLive(process.state))
		.sort((a, b) => liveRank(a) - liveRank(b)
			|| (a.state === 'scheduled' ? (a.nextAt ?? 0) - (b.nextAt ?? 0) : b.startedAt - a.startedAt)
			|| (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const finished = [...memo.values()]
		.filter(entry => !entry.seen)
		.map(entry => entry.process)
		.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return { running, finished };
}

//#endregion

/** A running command that printed nothing for this long may be stuck. */
export const FLEET_PROCESS_QUIET_MS = 5 * 60_000;

/** How long a running command has printed nothing, once that is long enough to say so. */
export function fleetProcessQuietMs(process: IFleetProcess, now: number): number | undefined {
	if ((process.state !== 'running' && process.state !== 'starting') || process.kind === 'timer' || process.kind === 'watch' || process.lastActivity === undefined) {
		return undefined;
	}
	const quiet = now - process.lastActivity;
	return quiet >= FLEET_PROCESS_QUIET_MS ? quiet : undefined;
}

/** The last `max` lines of some output, without the blank ones at its end. */
export function outputTail(text: string, max = 40, maxChars = 6_000): string {
	const lines = text.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/\s+$/, ''));
	while (lines.length && !lines[lines.length - 1]) {
		lines.pop();
	}
	const tail = lines.slice(-max).join('\n');
	return tail.length > maxChars ? tail.slice(tail.length - maxChars) : tail;
}

/** What the owning chat's agent is asked when the user sends it a failed process to fix. */
export function fleetFixPrompt(process: IFleetProcess, tail: string | undefined): string {
	const what = process.command && process.command !== process.title ? `"${process.title}" (\`${process.command}\`)` : `\`${process.command ?? process.title}\``;
	const how = process.exitCode !== undefined ? `exited with code ${process.exitCode}` : 'failed';
	const lines = [`The background ${process.kind === 'watch' ? 'job' : 'command'} ${what} ${how}${process.error ? `: ${process.error}` : ''}.`];
	if (tail?.trim()) {
		lines.push('', 'The end of its output:', '```', tail.trim(), '```');
	}
	lines.push('', 'Find out why it failed, fix the cause and run it again.');
	return lines.join('\n');
}

//#region Overview

/** The numbers across the top of the page. */
export interface IFleetStats {
	/** Chats listed. */
	readonly agents: number;
	/** Chats running a turn now. */
	readonly working: number;
	/** Things waiting on the user. */
	readonly needsYou: number;
	/** Subagents running for the listed chats. */
	readonly subagents: number;
	/** Messages waiting in the listed chats' queues. */
	readonly queued: number;
	/** Background processes running (timers not counted). */
	readonly background: number;
	/** Timers counting down. */
	readonly timers: number;
	/** Finished processes not looked at yet, and how many of them failed. */
	readonly finished: number;
	readonly finishedFailed: number;
	/** Uncommitted changed files, each checkout counted once; undefined before any was read. */
	readonly changed: number | undefined;
	/** The checkouts those files are in. */
	readonly checkouts: number;
}

export function fleetStats(rows: readonly IFleetBoardRow[], needsYou: number, board: IFleetProcessBoard): IFleetStats {
	const changedBy = new Map<string, number>();
	for (const row of rows) {
		if (row.checkout && row.changed !== undefined) {
			changedBy.set(checkoutKey(row.checkout), row.changed);
		}
	}
	const dirty = [...changedBy.values()].filter(count => count > 0);
	return {
		agents: rows.length,
		working: rows.filter(row => isWorkingFleetState(row.state)).length,
		needsYou,
		subagents: rows.reduce((sum, row) => sum + (row.subagents ?? 0), 0),
		queued: rows.reduce((sum, row) => sum + (row.queued ?? 0), 0),
		background: board.running.filter(process => process.state !== 'scheduled').length,
		timers: board.running.filter(process => process.state === 'scheduled').length,
		finished: board.finished.length,
		finishedFailed: board.finished.filter(process => process.state === 'failed').length,
		changed: changedBy.size ? dirty.reduce((sum, count) => sum + count, 0) : undefined,
		checkouts: dirty.length,
	};
}

/** How many live background processes each chat has. */
export function fleetProcessCounts(board: IFleetProcessBoard): Map<string, number> {
	const counts = new Map<string, number>();
	for (const process of board.running) {
		counts.set(process.chatId, (counts.get(process.chatId) ?? 0) + 1);
	}
	return counts;
}

//#endregion
