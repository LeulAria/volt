/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltEvent } from '../events.js';
import { ICloudTask, ICloudTaskFile } from './cloudTasks.js';

/**
 * A cloud task read as a chat turn: the relay's log of the task (what the runner posted, see
 * apps/relay/src/relay.mjs `taskEvents`) becomes the run events a chat's transcript is built from.
 * Pure: the writer (cloudTaskChats.ts) feeds the events to the chat that sent the task.
 */

/** One line of a task's log, as `GET /api/tasks/:id/log` and the `task.log` event carry it. */
export interface ICloudLogLine {
	/** The line's number in the task's log, from 1. */
	readonly i: number;
	readonly at?: number;
	readonly t?: string;
	readonly status?: string;
	readonly progress?: string;
	readonly text?: string;
	readonly stream?: string;
	readonly name?: string;
	readonly summary?: string;
	readonly role?: string;
}

/** What the mapping remembers between batches of lines. */
export interface ICloudTranscriptState {
	/** The last line turned into events; earlier ones are skipped (a batch may repeat lines). */
	at: number;
	/** The tool call still drawn as running: it ends when the next line arrives. */
	openCall?: string;
	/** The assistant's last message, so the task's summary is not said twice. */
	lastText?: string;
}

/** The turn (and run) id of a task in its chat. */
export function cloudTurnId(taskId: string): string {
	return `cloud-${taskId}`;
}

/** The task id a transcript turn belongs to, if it is a cloud task's. */
export function cloudTaskIdOfTurn(turnId: string | undefined): string | undefined {
	return turnId?.startsWith('cloud-') ? turnId.slice('cloud-'.length) : undefined;
}

/**
 * The argument a tool card draws, rebuilt from the runner's one-line summary of the call (its
 * file, command or pattern). Unknown tools show their summary in the title alone.
 */
function toolInput(name: string, summary: string): string | undefined {
	if (!summary) {
		return undefined;
	}
	switch (name) {
		case 'Bash':
		case 'Shell':
			return JSON.stringify({ command: summary });
		case 'Read':
		case 'Write':
		case 'Edit':
		case 'MultiEdit':
		case 'NotebookEdit':
			return JSON.stringify({ file_path: summary });
		case 'Grep':
		case 'Glob':
			return JSON.stringify({ pattern: summary });
		default:
			return undefined;
	}
}

/**
 * Log lines as run events. An assistant message is a text block; a tool call starts a card that
 * runs until the next line; the runner's own steps ("Cloning…", "Checked out…") are finished
 * steps. Status changes, usage and raw stderr are not conversation and are left out (the task's
 * error, if any, ends the turn).
 */
export function cloudLogEvents(turnId: string, lines: readonly ICloudLogLine[], state: ICloudTranscriptState): IVoltEvent[] {
	const events: IVoltEvent[] = [];
	const closeCall = () => {
		if (state.openCall) {
			events.push({ type: 'tool.end', callId: state.openCall });
			state.openCall = undefined;
		}
	};
	for (const line of lines) {
		if (!line || typeof line.i !== 'number' || line.i <= state.at) {
			continue;
		}
		state.at = line.i;
		if (line.t === 'message' && line.text?.trim()) {
			closeCall();
			state.lastText = line.text.trim();
			events.push({ type: 'text.delta', id: `${turnId}-m${line.i}`, delta: line.text });
		} else if (line.t === 'tool' && line.name) {
			closeCall();
			const callId = `${turnId}-t${line.i}`;
			const summary = line.summary?.trim() ?? '';
			const input = toolInput(line.name, summary);
			events.push({ type: 'tool.start', callId, name: line.name, title: summary ? `${line.name} ${summary}` : line.name, ...(input ? { input } : {}) });
			state.openCall = callId;
		} else if (line.t === 'log' && line.stream === 'system' && line.text?.trim()) {
			closeCall();
			const callId = `${turnId}-s${line.i}`;
			events.push({ type: 'tool.start', callId, name: 'Step', title: line.text.trim() });
			events.push({ type: 'tool.end', callId });
		}
	}
	return events;
}

/**
 * What ends the turn once the task is done: the open tool card, the error or the summary (when
 * the agent's last message did not already say it), and how the run ended.
 */
export function cloudEndEvents(turnId: string, task: Pick<ICloudTask, 'status' | 'error' | 'result'>, state: ICloudTranscriptState): IVoltEvent[] {
	const events: IVoltEvent[] = [];
	if (state.openCall) {
		events.push({ type: 'tool.end', callId: state.openCall });
		state.openCall = undefined;
	}
	const summary = task.result?.summary?.trim();
	if (task.status === 'failed') {
		events.push({ type: 'error', message: task.error?.trim() || 'The cloud run failed.' });
	} else if (task.status === 'succeeded' && summary && summary !== state.lastText) {
		events.push({ type: 'text.delta', id: `${turnId}-summary`, delta: summary });
	}
	events.push({ type: 'run.end', runId: turnId, reason: task.status === 'succeeded' ? 'done' : task.status === 'failed' ? 'fail' : 'abort' });
	return events;
}

// allow-any-unicode-next-line
/** The result card's heading: "3 files changed (+10 −2)", or that nothing changed. */
export function cloudResultTitle(task: Pick<ICloudTask, 'result'>): string {
	const result = task.result;
	const files = result?.stats?.files ?? result?.files?.length ?? 0;
	if (!result || result.noChanges || !files) {
		return 'No changes';
	}
	const insertions = result.stats?.insertions ?? sum(result.files, file => file.insertions);
	const deletions = result.stats?.deletions ?? sum(result.files, file => file.deletions);
	// allow-any-unicode-next-line
	return `${files} ${files === 1 ? 'file' : 'files'} changed (+${insertions} −${deletions})`;
}

/** The files as plain lines, kept in the transcript so the card reads the same once the relay forgot the task. */
export function cloudResultDetail(task: Pick<ICloudTask, 'result'>, limit = 50): string {
	const files = task.result?.noChanges ? [] : task.result?.files ?? [];
	// allow-any-unicode-next-line
	const lines = files.slice(0, limit).map(file => `${file.path}  +${file.insertions} −${file.deletions}`);
	if (files.length > limit) {
		lines.push(`and ${files.length - limit} more`);
	}
	return lines.join('\n');
}

function sum(files: readonly ICloudTaskFile[] | undefined, of: (file: ICloudTaskFile) => number): number {
	return (files ?? []).reduce((total, file) => total + (of(file) || 0), 0);
}
