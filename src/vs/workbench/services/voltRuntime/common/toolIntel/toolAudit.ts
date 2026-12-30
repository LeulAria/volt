/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITrajectoryRequest, ITrajectoryToolRun } from '../harness/trajectory.js';
import { classifyFailure } from './toolFailures.js';
import { ToolFailureClass } from './toolLedger.js';
import { isRead, POLLS } from './toolRouter.js';

/**
 * How well an agent used all its tools in a chat, its own (shell, file reads, edits) as well as Volt's,
 * read from what the trajectory recorded of every provider. It measures; it changes nothing.
 */

export type ToolUseIssue = 'repeated' | 'shell' | 'failed-again' | 'one-by-one';

export interface IToolUseFinding {
	readonly issue: ToolUseIssue;
	readonly tool: string;
	/** What was called, shortened. */
	readonly what: string;
	/** What would have done it better. */
	readonly better: string;
	readonly at: number;
	readonly ms: number;
}

export interface IToolUseAudit {
	readonly calls: number;
	readonly failed: number;
	readonly ms: number;
	/** Characters the calls put into the context. */
	readonly chars: number;
	readonly failures: Partial<Record<ToolFailureClass, number>>;
	/** Answers that made more than one call, of those that made any. */
	readonly together: { readonly answers: number; readonly several: number };
	readonly tools: readonly { readonly tool: string; readonly calls: number; readonly failed: number; readonly ms: number; readonly chars: number }[];
	readonly findings: readonly IToolUseFinding[];
	/** Calls none of the findings is about, of all: 1 is flawless. */
	readonly score: number;
}

/** `mcp__volt__code_nav` and `volt.code_nav` are code_nav. */
export function plainToolName(name: string): string {
	return name.replace(/^(?:mcp__volt__|volt[./:]|volt__)/i, '');
}

const record = (args: unknown): Record<string, unknown> => args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
const isShell = (name: string) => /^(?:bash|shell|exec(?:_command)?|run_terminal_cmd|terminal|local_shell)$/i.test(name);
const reads = (name: string) => isRead(name) || /^(?:read|read_file|grep|glob|ls|list_dir|search|codebase_search|webfetch|websearch)$/i.test(name);

/** A shell line that a tool does better, with structured results and no approval. One plain command only: a pipe or a script has its reasons. */
export function shellInsteadOf(command: string): string | undefined {
	const line = command.trim().replace(/^cd\s+\S+\s*&&\s*/, '');
	if (/[|;&><`]|\$\(/.test(line)) {
		return undefined;
	}
	const word = /^(\S+)/.exec(line)?.[1] ?? '';
	if (/^(?:cat|head|tail|less|more|nl)$/.test(word)) { return 'the file reading tool'; }
	if (/^(?:grep|egrep|rg|ag|ack)$/.test(word)) { return 'instant_grep'; }
	if (word === 'find' && /\s-(?:i?name|path)\b/.test(line)) { return 'find_files'; }
	if (/^(?:sed\s+-n\b)/.test(line)) { return 'the file reading tool'; }
	if (word === 'sleep') { return 'watch_job or a timer'; }
	return undefined;
}

export function auditToolUse(requests: readonly ITrajectoryRequest[]): IToolUseAudit {
	const tools = new Map<string, { tool: string; calls: number; failed: number; ms: number; chars: number }>(), failures: Partial<Record<ToolFailureClass, number>> = {}, findings: IToolUseFinding[] = [];
	// Per agent of the chat: a subagent reading what its lead read is not a repeat.
	const states = new Map<string, { seen: Map<string, string>; failed: Map<string, string>; single: ITrajectoryToolRun[] }>();
	let calls = 0, failed = 0, ms = 0, chars = 0, answers = 0, several = 0;
	for (const request of requests) {
		const id = `${request.runId} ${request.agent ?? ''}`, state = states.get(id) ?? { seen: new Map<string, string>(), failed: new Map<string, string>(), single: [] };
		states.set(id, state);
		const runs = request.toolRuns.filter(run => !run.cancelled && run.endedAt !== undefined);
		if (runs.length) { answers++; }
		if (runs.length > 1) { several++; }
		for (const run of runs) {
			const name = plainToolName(run.name), args = record(run.args), took = run.durationMs ?? (run.endedAt ?? run.startedAt) - run.startedAt, result = run.result ?? '';
			const tool = tools.get(name) ?? { tool: name, calls: 0, failed: 0, ms: 0, chars: 0 };
			tools.set(name, tool);
			calls++; tool.calls++; ms += took; tool.ms += took; chars += result.length; tool.chars += result.length;
			const command = typeof args.command === 'string' ? args.command : Array.isArray(args.command) ? args.command.join(' ') : '';
			const what = (command || ['path', 'file_path', 'pattern', 'query', 'symbol', 'url'].map(key => args[key]).find((value): value is string => typeof value === 'string') || '').slice(0, 120);
			const key = `${name} ${JSON.stringify(run.args) ?? ''}`, note = (issue: ToolUseIssue, better: string) => findings.push({ issue, tool: name, what, better, at: run.startedAt, ms: took });
			if (run.isError) {
				failed++; tool.failed++;
				const why = classifyFailure(result);
				failures[why] = (failures[why] ?? 0) + 1;
				if (state.failed.get(key) === result.slice(0, 200)) { note('failed-again', 'other arguments, or another tool'); }
				state.failed.set(key, result.slice(0, 200));
				continue;
			}
			if (isShell(name)) {
				const better = shellInsteadOf(command);
				if (better) { note('shell', better); }
			}
			// The same read with the same answer and nothing changed since: what it said is in the context already.
			if (reads(name) && !POLLS.has(name)) {
				if (state.seen.has(key) && state.seen.get(key) === result) { note('repeated', 'what it already read'); }
				state.seen.set(key, result);
			} else if (!reads(name) && !(isShell(name) && shellInsteadOf(command))) {
				state.seen.clear();
				state.failed.clear();
			}
		}
		// Reads made one answer at a time, none using what came before it, could have been one answer.
		const only = runs.length === 1 && !runs[0].isError && reads(plainToolName(runs[0].name)) && !POLLS.has(plainToolName(runs[0].name)) ? runs[0] : undefined;
		if (!only || state.single.some(before => usesResult(only, before))) { state.single = only ? [only] : []; } else {
			state.single.push(only);
			if (state.single.length === 4) { findings.push({ issue: 'one-by-one', tool: plainToolName(only.name), what: `${state.single.length} reads in a row, each its own answer`, better: 'all of them in one answer, or tool_batch', at: state.single[0].startedAt, ms: state.single.reduce((sum, run) => sum + (run.durationMs ?? 0), 0) }); }
		}
	}
	const wasted = findings.filter(finding => finding.issue !== 'one-by-one').length;
	return {
		calls, failed, ms, chars, failures, together: { answers, several },
		tools: [...tools.values()].sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)), findings, score: calls ? Math.round((1 - wasted / calls) * 100) / 100 : 1,
	};
}

/** The arguments name something the earlier result said and the earlier call did not: the second needed the first. */
function usesResult(run: ITrajectoryToolRun, before: ITrajectoryToolRun): boolean {
	const said = before.result ?? '', asked = JSON.stringify(before.args) ?? '';
	return Object.values(record(run.args)).some(value => typeof value === 'string' && value.length > 3 && !asked.includes(value) && said.includes(value.split('/').pop() ?? value));
}
