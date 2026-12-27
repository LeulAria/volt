/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolResult } from '../hostTools.js';
import { classifyFailure, closestNames, repairArgs, signature } from './toolFailures.js';
import { TOOL_BATCH_LIMIT, TOOL_BATCH_NAME, TOOL_FIND_NAME, TOOL_INTEL_TOOLS, TOOL_OUTPUT_NAME, TOOL_REPORT_NAME } from './toolIntelTools.js';
import { count, IToolLedger, learnedFallbacks, learnedRename, measure, newLedger, readLedger, ToolFailureClass } from './toolLedger.js';
import { catalogEntry, ICatalogEntry, isRead, IToolSource, POLLS, reachOf, routeTools, STATIC_TOOLS } from './toolRouter.js';

/**
 * The tool engine: what stands between every agent and Volt's tools, whichever model it runs (their calls
 * all pass `VoltHostToolService.invokeTool`). It puts right arguments that can only be meant one way, answers
 * a call that just failed twice the same way without running it again, runs one of two equal reads made at
 * once, tries a dropped connection again, says what a failed call should have been, keeps a long result and
 * returns its ends, plans batches, and measures all of it. Permissions are not its business: each call still
 * goes through the sandbox gate, the mode and the approvals after it, and what they refuse is never retried,
 * worked round or learned from.
 */

export type ToolDecision = 'ran' | 'shared' | 'answered' | 'stopped';

export interface IToolRecord {
	readonly id: number;
	readonly at: number;
	readonly chat?: string;
	readonly tool: string;
	readonly decision: ToolDecision;
	readonly ok: boolean;
	readonly failure?: ToolFailureClass;
	readonly ms: number;
	/** Characters returned to the agent. */
	readonly chars: number;
	/** The same read as one just before, with nothing changed between. */
	readonly redundant?: boolean;
	/** Why the engine did what it did: repairs, retries, the ranking of tool_find. */
	readonly notes?: readonly string[];
	/** The batch it ran in. */
	readonly batch?: number;
}

export interface IToolEngineHost {
	listTools(): readonly IVoltHostToolInfo[];
	/** The call itself, past every gate. */
	run(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult>;
	/** A call of a batch: made like any other, so it is gated, shown and measured on its own. */
	invoke(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult>;
	/** Why this chat may not use a tool, as far as is known before the call. */
	refusal(name: string, call: IVoltHostToolCall | undefined): string | undefined;
}

/** A longer result is kept, and its start and end returned: about 10,000 tokens. */
export const LONG_RESULT = 40_000;
const HEAD = 24_000, TAIL = 8_000;
/** These answer with what was asked for whole. */
const WHOLE = new Set(['office_help', 'motion_guide', 'motion_open', 'thread_read', 'canvas_read', 'note_read', 'memory_read', 'html_preview', TOOL_OUTPUT_NAME, TOOL_REPORT_NAME, TOOL_FIND_NAME]);
const KEPT_RESULTS = 24;
const KEPT_CHARS = 6_000_000;
const RECORDS = 2_000;
const SAME_MS = 10 * 60_000;
/** Asks the user, waits, or is a batch itself. */
const NOT_IN_BATCH = new Set([TOOL_BATCH_NAME, 'ask_question', 'await_answers', 'propose_plan', 'propose_commits', 'await_commits', 'ui_await', 'ui_ask', 'wait_tasks', 'thread_wait', 'handoff']);

interface IChatState {
	/** Reads made since something last changed, by call. */
	readonly seen: Map<string, number>;
	readonly failed: Map<string, { times: number; at: number; error: string }>;
	readonly running: Map<string, Promise<IVoltHostToolResult>>;
	lastFailure?: { readonly tool: string; readonly failure: ToolFailureClass; readonly args: Record<string, unknown>; readonly at: number; left: number };
	/** What tool_find named last, best first. */
	offered?: readonly string[];
	at: number;
}

export class ToolEngine extends Disposable {

	private readonly _onDidRecord = this._register(new Emitter<IToolRecord>());
	readonly onDidRecord = this._onDidRecord.event;
	private _ledger: IToolLedger = newLedger();
	private readonly log: IToolRecord[] = [];
	private readonly chats = new Map<string, IChatState>();
	private readonly results = new Map<string, { readonly chat: string | undefined; readonly tool: string; readonly text: string }>();
	private readonly sources = new Set<IToolSource>();
	private next = 0;
	private batches = 0;
	/** Off: calls go straight through and are only measured. */
	enabled = true;

	constructor(private readonly host: IToolEngineHost, private readonly now: () => number = Date.now, private readonly wait: (ms: number) => Promise<void> = ms => timeout(ms)) {
		super();
	}

	get ledger(): IToolLedger { return this._ledger; }
	/** What earlier sessions measured. */
	restore(text: string | undefined): void { this._ledger = readLedger(text); }
	records(chat?: string): readonly IToolRecord[] { return chat ? this.log.filter(record => record.chat === chat) : this.log; }
	addSource(source: IToolSource): { dispose(): void } {
		this.sources.add(source);
		return { dispose: () => this.sources.delete(source) };
	}

	async invoke(name: string, given: Record<string, unknown>, call: IVoltHostToolCall | undefined, batch?: number): Promise<IVoltHostToolResult> {
		const began = this.now(), chat = this.chat(call?.sessionId), notes: string[] = [];
		const tool = this.host.listTools().find(candidate => candidate.name === name);
		const agent = call?.source === 'mcp' && this.enabled;
		let args = given, issues: readonly string[] = [];
		if (agent && tool) {
			const repaired = repairArgs(tool.inputSchema, given, wrong => learnedRename(this._ledger, name, wrong));
			({ args, issues } = repaired);
			if (repaired.fixes.length) {
				this._ledger.saved.repaired++;
				notes.push(`Repaired: ${repaired.fixes.join(', ')}`);
			}
		}
		this.judgeOffer(chat, name);
		const key = `${name} ${stable(args)}`, read = isRead(name);
		const finish = (result: IVoltHostToolResult, decision: ToolDecision, redundant = false) => this.finish(name, args, result, { began, chat: call?.sessionId, state: chat, decision, notes, batch, redundant });

		const before = agent ? chat.failed.get(key) : undefined;
		if (before && before.times >= 2 && began - before.at < SAME_MS) {
			this._ledger.saved.repeated++;
			notes.push('Failed twice with these arguments: not run a third time');
			return finish({ error: `${before.error}\n\nThis exact call failed ${before.times} times, so it was not run again. ${this.advice(name, 'arguments', tool, issues) ?? 'Change its arguments or use another tool.'}` }, 'stopped');
		}
		const same = agent && read ? chat.running.get(key) : undefined;
		if (same) {
			this._ledger.saved.shared++;
			notes.push('The same read was running: one answer for both');
			return finish(await same, 'shared');
		}
		const redundant = read && !POLLS.has(name) && began - (chat.seen.get(key) ?? -Infinity) < SAME_MS;
		const running = this.own(name, args, call, notes) ?? this.attempt(name, args, call, agent, notes);
		if (read) { chat.running.set(key, running); }
		let result: IVoltHostToolResult;
		try {
			result = await running;
		} finally {
			if (chat.running.get(key) === running) { chat.running.delete(key); }
		}
		if (!read && !STATIC_TOOLS.has(name) && name !== TOOL_BATCH_NAME) { chat.seen.clear(); } else if (!result.error) { chat.seen.set(key, began); }
		if (agent && result.error) {
			const failure = classifyFailure(result.error);
			if (failure === 'arguments') {
				const times = (chat.failed.get(key)?.times ?? 0) + 1;
				chat.failed.set(key, { times, at: began, error: result.error });
			}
			const advice = this.advice(name, failure, tool, issues);
			if (advice) { result = { ...result, error: `${result.error}\n\n${advice}` }; }
		} else if (agent && result.text) {
			result = this.condense(name, result, call?.sessionId, notes);
		}
		return finish(result, 'ran', redundant);
	}

	/** Runs the call; a read whose connection dropped is made once more. */
	private async attempt(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined, agent: boolean, notes: string[]): Promise<IVoltHostToolResult> {
		const run = () => this.host.run(name, args, call).catch((err): IVoltHostToolResult => ({ error: err instanceof Error ? err.message : String(err) }));
		const first = await run();
		if (!agent || !first.error || !isRead(name) || !/\bECONN(?:REFUSED|RESET)\b|\bconnection (?:closed|lost|reset|refused)\b|\bsocket hang up\b|\b50[23]\b/i.test(first.error) || classifyFailure(first.error) === 'denied' || call?.token?.isCancellationRequested) {
			return first;
		}
		await this.wait(400);
		this._ledger.saved.retried++;
		const second = await run();
		if (!second.error) { this._ledger.saved.recovered++; }
		notes.push(second.error ? 'The connection dropped: tried again without luck' : 'The connection dropped: tried again');
		return second;
	}

	/** One line on what the call should have been, when there is something to say. */
	private advice(name: string, failure: ToolFailureClass, tool: IVoltHostToolInfo | undefined, issues: readonly string[]): string | undefined {
		switch (failure) {
			case 'arguments': return tool ? `${name} takes: ${signature(tool.inputSchema) || 'nothing'} (* required).${issues.length ? ` Wrong here: ${issues.slice(0, 4).join(' ')}` : ''}` : undefined;
			case 'unknown-tool': {
				const close = closestNames(name, this.host.listTools().map(candidate => candidate.name));
				return `${close.length ? `Closest: ${close.join(', ')}. ` : ''}${TOOL_FIND_NAME} { "task": "..." } finds one by what it does.`;
			}
			case 'timeout': case 'unavailable': case 'not-found': case 'internal': {
				const other = learnedFallbacks(this._ledger, name, failure).find(candidate => this.host.listTools().some(item => item.name === candidate));
				return other ? `${other} has worked here when ${name} failed like this.` : undefined;
			}
		}
		// Refused, stopped or in conflict: its own message says what to do.
		return undefined;
	}

	private finish(name: string, args: Record<string, unknown>, result: IVoltHostToolResult, about: { readonly began: number; readonly chat?: string; readonly state: IChatState; readonly decision: ToolDecision; readonly notes: readonly string[]; readonly batch?: number; readonly redundant: boolean }): IVoltHostToolResult {
		const at = this.now(), ok = !result.error, failure = result.error ? classifyFailure(result.error) : undefined;
		const record: IToolRecord = {
			id: ++this.next, at: about.began, ...(about.chat ? { chat: about.chat } : {}), tool: name, decision: about.decision, ok, ...(failure ? { failure } : {}), ms: at - about.began, chars: (result.text ?? result.error ?? '').length,
			...(about.redundant ? { redundant: true } : {}), ...(about.notes.length ? { notes: [...about.notes] } : {}), ...(about.batch ? { batch: about.batch } : {}),
		};
		this.log.push(record);
		if (this.log.length > RECORDS) { this.log.splice(0, this.log.length - RECORDS); }
		if (about.decision === 'ran') {
			measure(this._ledger, name, { ok, failure, ms: record.ms, chars: record.chars }, at);
			this.learn(about.state, name, args, ok, failure, at);
		}
		this._onDidRecord.fire(record);
		return result;
	}

	/** What the chat did after a failure: the same tool with an argument renamed, or another that reaches no further. */
	private learn(state: IChatState, name: string, args: Record<string, unknown>, ok: boolean, failure: ToolFailureClass | undefined, at: number): void {
		const before = state.lastFailure;
		if (ok && before && at - before.at < 3 * 60_000) {
			if (before.tool === name && before.failure === 'arguments') {
				const gone = Object.keys(before.args).filter(key => !(key in args)), added = Object.keys(args).filter(key => !(key in before.args));
				if (gone.length === 1 && added.length === 1 && stable(before.args[gone[0]]) === stable(args[added[0]]) && /^\w{1,40}$/.test(gone[0])) { count(this._ledger.renames, `${name}|${gone[0]}|${added[0]}`); }
				state.lastFailure = undefined;
			} else if (before.tool !== name && !TOOL_INTEL_TOOLS.some(tool => tool.name === name) && reachOf(name) <= reachOf(before.tool) && about(before.args, args)) {
				count(this._ledger.switches, `${before.tool}|${before.failure}|${name}`);
				state.lastFailure = undefined;
			} else if (--before.left <= 0) { state.lastFailure = undefined; }
		}
		// A refusal, a stop or a conflict teaches nothing: a way round one must never become a habit.
		if (!ok && failure && failure !== 'denied' && failure !== 'cancelled' && failure !== 'conflict' && failure !== 'unknown-tool') { state.lastFailure = { tool: name, failure, args, at, left: 3 }; } else if (failure === 'denied') { state.lastFailure = undefined; }
	}

	private judgeOffer(state: IChatState, name: string): void {
		if (state.offered && !TOOL_INTEL_TOOLS.some(tool => tool.name === name && name !== TOOL_BATCH_NAME)) {
			if (name === TOOL_BATCH_NAME) { return; }
			const place = state.offered.indexOf(name);
			this._ledger.found.asked++;
			if (place >= 0) { this._ledger.found.used++; }
			if (place === 0) { this._ledger.found.first++; }
			state.offered = undefined;
		}
	}

	private condense(name: string, result: IVoltHostToolResult, chat: string | undefined, notes: string[]): IVoltHostToolResult {
		const text = result.text!;
		if (text.length <= LONG_RESULT || WHOLE.has(name)) {
			return result;
		}
		const id = this.keep(name, text, chat), start = text.lastIndexOf('\n', HEAD), end = text.indexOf('\n', text.length - TAIL);
		const head = text.slice(0, start > HEAD / 2 ? start : HEAD), tail = text.slice(end > 0 && end < text.length - TAIL / 2 ? end + 1 : text.length - TAIL);
		const lines = text.split('\n').length, first = head.split('\n').length;
		this._ledger.saved.condensed++;
		this._ledger.saved.chars += text.length - head.length - tail.length;
		notes.push(`Long result (${text.length} characters) kept as ${id}`);
		return { ...result, text: `${head}\n\n[... ${lines - first - tail.split('\n').length} of ${lines} lines left out. ${TOOL_OUTPUT_NAME} { "id": "${id}", "grep": "..." } or { "id": "${id}", "from": ${first + 1} } reads them ...]\n\n${tail}` };
	}

	private keep(tool: string, text: string, chat: string | undefined): string {
		const id = `r${(this.next + this.results.size + 1).toString(36)}${Math.floor(this.now() % 46656).toString(36)}`;
		this.results.set(id, { chat, tool, text });
		let size = [...this.results.values()].reduce((sum, item) => sum + item.text.length, 0);
		for (const [old, item] of this.results) {
			if (this.results.size <= 1 || (this.results.size <= KEPT_RESULTS && size <= KEPT_CHARS)) { break; }
			this.results.delete(old);
			size -= item.text.length;
		}
		return id;
	}

	//#region The engine's own tools

	private own(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined, notes: string[]): Promise<IVoltHostToolResult> | undefined {
		switch (name) {
			case TOOL_FIND_NAME: return this.find(args, call, notes);
			case TOOL_BATCH_NAME: return this.batch(args, call);
			case TOOL_OUTPUT_NAME: return Promise.resolve(this.output(args, call));
			case TOOL_REPORT_NAME: return Promise.resolve(this.report(args, call));
		}
		return undefined;
	}

	private async find(args: Record<string, unknown>, call: IVoltHostToolCall | undefined, notes: string[]): Promise<IVoltHostToolResult> {
		const own = this.host.listTools().map(catalogEntry);
		if (typeof args.name === 'string' && args.name) {
			const tool = own.find(entry => entry.name === args.name);
			return tool ? { text: `${tool.name}: ${tool.description}\n\nSchema: ${JSON.stringify(tool.schema)}` } : { error: `Unknown tool ${args.name}` };
		}
		const task = typeof args.task === 'string' ? args.task.trim() : '';
		if (!task) {
			return { error: 'tool_find needs `task` (the job in plain words) or `name`.' };
		}
		const others = await Promise.all([...this.sources].map(source => source.list({ sessionId: call?.sessionId, cwd: call?.cwd }).catch((): readonly ICatalogEntry[] => [])));
		const limit = Math.max(1, Math.min(12, typeof args.limit === 'number' ? args.limit : 5));
		const found = routeTools(task, [...own.filter(entry => entry.name !== TOOL_FIND_NAME), ...others.flat()], { ledger: this._ledger, refusal: name => this.host.refusal(name, call) }, limit);
		if (!found.length) {
			return { text: `Nothing fits "${task}". Try the words of the job itself (open a page, find callers, run tests).` };
		}
		this.chat(call?.sessionId).offered = found.map(item => item.entry.name);
		notes.push(...found.slice(0, 3).map(item => `${item.entry.name} ${item.score}: ${item.reasons.join('; ')}`));
		return {
			text: found.map((item, i) => {
				const { entry } = item, about = i < 3 ? entry.description : /^[\s\S]{20,}?[.](?=\s|$)/.exec(entry.description)?.[0] ?? entry.description;
				return `${i + 1}. ${entry.name}${entry.kind === 'volt' ? '' : ` (${entry.kind})`}, ${item.reasons.join('; ')}\n   ${about.slice(0, i < 3 ? 900 : 200)}${entry.schema ? `\n   Takes: ${signature(entry.schema) || 'nothing'}` : ''}${entry.use ? `\n   Use: ${entry.use}` : ''}`;
			}).join('\n'),
		};
	}

	private async batch(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		const plan = planBatch(args.calls);
		if (typeof plan === 'string') {
			return { error: plan };
		}
		const id = ++this.batches, deadline = this.now() + Math.max(1, Math.min(300, typeof args.deadline_s === 'number' ? args.deadline_s : 50)) * 1000;
		const source = new CancellationTokenSource(call?.token), inner: IVoltHostToolCall = { ...call, token: source.token };
		const done = new Map<string, IVoltHostToolResult & { readonly skipped?: string }>();
		let failed = false;
		this._ledger.saved.batched += plan.length;
		const running = new Map<string, Promise<void>>();
		const start = (step: IBatchStep): Promise<void> => {
			const work = (async () => {
				await Promise.all(step.needs.map(need => running.get(need)));
				const missing = step.uses.find(need => done.get(need)?.error || done.get(need)?.skipped);
				const why = source.token.isCancellationRequested ? 'the batch was stopped' : missing ? `it needs ${missing}, which did not work` : failed && args.stop_on_error === true ? 'an earlier call failed' : this.now() > deadline ? 'the deadline had passed' : undefined;
				if (why) {
					done.set(step.id, { skipped: why });
					return;
				}
				const filled = fill(step.args, done);
				const result = typeof filled === 'string' ? { error: filled } : await this.host.invoke(step.tool, filled, inner).catch((err): IVoltHostToolResult => ({ error: err instanceof Error ? err.message : String(err) }));
				failed ||= !!result.error;
				done.set(step.id, result);
				for (const record of this.log.slice(-1)) { if (record.tool === step.tool && !record.batch) { (record as { batch?: number }).batch = id; } }
			})();
			running.set(step.id, work);
			return work;
		};
		try {
			await Promise.all(plan.map(start));
		} finally {
			source.dispose();
		}
		const share = Math.max(2_000, Math.floor(LONG_RESULT / plan.length)), image = [...done.values()].find(result => result.image)?.image;
		const changes = [...done.values()].flatMap(result => result.changes ?? []);
		const lines = plan.map(step => {
			const result = done.get(step.id)!;
			const text = result.skipped ? `Not run: ${result.skipped}.` : result.error ? `FAILED: ${result.error}` : result.text ?? (result.image ? 'A picture.' : 'Done.');
			const kept = text.length > share && !result.error ? this.keep(step.tool, text, call?.sessionId) : undefined;
			return `## ${step.id}: ${step.tool}${result.image ? ' (its picture is shown if it is the first)' : ''}\n${kept ? `${text.slice(0, share)}\n[... cut. ${TOOL_OUTPUT_NAME} { "id": "${kept}" } reads the rest ...]` : text}`;
		});
		const worked = [...done.values()].filter(result => !result.error && !result.skipped).length;
		const text = `${worked} of ${plan.length} calls worked.\n\n${lines.join('\n\n')}`;
		return { ...(worked ? { text } : { error: text }), ...(image && worked ? { image } : {}), ...(changes.length ? { changes } : {}) };
	}

	private output(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): IVoltHostToolResult {
		const kept = this.results.get(String(args.id ?? ''));
		// Another chat's result is not told apart from none.
		if (!kept || kept.chat !== call?.sessionId) {
			return { error: `There is no kept result ${String(args.id ?? '')}: it was replaced by newer ones, or Volt restarted. Run the tool again, narrower.` };
		}
		const lines = kept.text.split('\n'), most = 400;
		if (typeof args.grep === 'string' && args.grep) {
			const wanted = args.grep.toLowerCase(), hits = lines.map((line, i) => ({ line, i })).filter(({ line }) => line.toLowerCase().includes(wanted));
			return { text: hits.length ? `${hits.length} of ${lines.length} lines:\n${clip(hits.slice(0, most).map(({ line, i }) => `${i + 1}: ${line}`).join('\n'))}` : `No line has "${args.grep}" (${lines.length} lines).` };
		}
		const from = Math.max(1, typeof args.from === 'number' ? args.from : 1), many = Math.max(1, Math.min(2000, typeof args.lines === 'number' ? args.lines : 200));
		return { text: `Lines ${from} to ${Math.min(lines.length, from + many - 1)} of ${lines.length}:\n${clip(lines.slice(from - 1, from - 1 + many).join('\n'))}` };
	}

	/** The numbers, for a chat or for all; the window's tool report reads the JSON. */
	summary(chat?: string): IToolSummary {
		const records = this.records(chat), failures: Partial<Record<ToolFailureClass, number>> = {};
		const tools = new Map<string, { tool: string; calls: number; failed: number; ms: number; chars: number; redundant: number }>();
		for (const record of records) {
			const tool = tools.get(record.tool) ?? { tool: record.tool, calls: 0, failed: 0, ms: 0, chars: 0, redundant: 0 };
			tool.calls++;
			tool.ms += record.ms;
			tool.chars += record.chars;
			if (!record.ok) { tool.failed++; failures[record.failure ?? 'internal'] = (failures[record.failure ?? 'internal'] ?? 0) + 1; }
			if (record.redundant) { tool.redundant++; }
			tools.set(record.tool, tool);
		}
		return {
			calls: records.length, failed: records.filter(record => !record.ok).length, redundant: records.filter(record => record.redundant).length,
			failures, tools: [...tools.values()].map(tool => ({ ...tool, ms: Math.round(tool.ms / tool.calls), chars: Math.round(tool.chars / tool.calls) })).sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)),
			saved: { ...this._ledger.saved }, found: { ...this._ledger.found },
			learned: [...Object.entries(this._ledger.renames).filter(([, n]) => n >= 2).map(([key, n]) => { const [tool, wrong, right] = key.split('|'); return { tool, what: `"${wrong}" is taken as "${right}"`, times: n }; }), ...Object.entries(this._ledger.switches).filter(([, n]) => n >= 2).map(([key, n]) => { const [tool, failure, other] = key.split('|'); return { tool, what: `${other} is suggested after ${failure}`, times: n }; })],
			records: records.slice(-200),
		};
	}

	private report(args: Record<string, unknown>, call: IVoltHostToolCall | undefined): IVoltHostToolResult {
		// Agents see their own chat's calls; the counts over all chats name no chat.
		const all = args.scope === 'all', summary = this.summary(all ? undefined : call?.sessionId);
		if (args.format === 'json') {
			return { text: JSON.stringify(call?.source === 'mcp' && all ? { ...summary, records: [] } : summary) };
		}
		const share = (n: number, of: number) => of ? `${Math.round(n / of * 100)}%` : '0%';
		const { saved, found } = summary;
		return {
			text: [
				`${summary.calls} calls, ${summary.failed} failed (${share(summary.failed, summary.calls)}), ${summary.redundant} repeated a read with nothing changed.`,
				...(Object.keys(summary.failures).length ? [`Failures: ${Object.entries(summary.failures).map(([why, n]) => `${why} ${n}`).join(', ')}.`] : []),
				...summary.tools.slice(0, 15).map(tool => `- ${tool.tool}: ${tool.calls}${tool.failed ? `, ${tool.failed} failed` : ''}, about ${tool.ms} ms and ${tool.chars} characters each`),
				`Saved so far: ${saved.repaired} calls repaired, ${saved.shared} shared, ${saved.repeated} not run a third time, ${saved.recovered} of ${saved.retried} retries worked, ${saved.batched} calls in batches, ${Math.round(saved.chars / 4000)}k tokens of long results kept back.`,
				...(found.asked ? [`tool_find: what it named was used next ${share(found.used, found.asked)} of the time, its first choice ${share(found.first, found.asked)}.`] : []),
				...summary.learned.map(item => `Learned for ${item.tool}: ${item.what} (${item.times} times).`),
			].join('\n'),
		};
	}

	//#endregion

	private chat(id: string | undefined): IChatState {
		const key = id ?? '', state = this.chats.get(key) ?? { seen: new Map(), failed: new Map(), running: new Map(), at: 0 };
		state.at = this.now();
		this.chats.delete(key);
		this.chats.set(key, state);
		for (const old of this.chats.keys()) {
			if (this.chats.size <= 200) { break; }
			this.chats.delete(old);
		}
		for (const map of [state.seen, state.failed]) {
			for (const old of map.keys()) { if (map.size <= 300) { break; } map.delete(old); }
		}
		return state;
	}
}

export interface IToolSummary {
	readonly calls: number;
	readonly failed: number;
	readonly redundant: number;
	readonly failures: Partial<Record<ToolFailureClass, number>>;
	readonly tools: readonly { readonly tool: string; readonly calls: number; readonly failed: number; readonly ms: number; readonly chars: number; readonly redundant: number }[];
	readonly saved: IToolLedger['saved'];
	readonly found: IToolLedger['found'];
	readonly learned: readonly { readonly tool: string; readonly what: string; readonly times: number }[];
	readonly records: readonly IToolRecord[];
}

const clip = (text: string) => text.length > LONG_RESULT ? `${text.slice(0, LONG_RESULT)}\n[... cut: ask for fewer lines ...]` : text;

/** A value as text, with keys in order. */
function stable(value: unknown): string {
	return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : 1)) : item) ?? '';
}

/** Two calls about the same thing: they share a value that says something. */
function about(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
	const values = (args: Record<string, unknown>) => new Set(Object.values(args).filter((value): value is string => typeof value === 'string' && value.length > 3));
	const first = values(a);
	return [...values(b)].some(value => first.has(value));
}

export interface IBatchStep {
	readonly id: string;
	readonly tool: string;
	readonly args: Record<string, unknown>;
	/** Calls it waits for. */
	readonly needs: readonly string[];
	/** Of those, the ones it cannot do without. */
	readonly uses: readonly string[];
}

const REFERENCE = /\{\{\s*([\w-]+)((?:\.[\w-]+)*)\s*\}\}/g;

/**
 * The order of a batch: a call waits for those whose results it uses or names in `after`, and one that
 * changes something waits for every call before it that does, and is waited for by the reads after it.
 * Says what is wrong with a plan that cannot run.
 */
export function planBatch(raw: unknown): readonly IBatchStep[] | string {
	const list = typeof raw === 'string' ? (() => { try { return JSON.parse(raw) as unknown; } catch { return undefined; } })() : raw;
	if (!Array.isArray(list) || !list.length) {
		return 'tool_batch needs `calls`: a list of { "id", "tool", "args" }.';
	}
	if (list.length > TOOL_BATCH_LIMIT) {
		return `tool_batch takes at most ${TOOL_BATCH_LIMIT} calls; this has ${list.length}.`;
	}
	const ids = new Set<string>(), steps: { id: string; tool: string; args: Record<string, unknown>; needs: Set<string>; uses: Set<string> }[] = [];
	for (const [i, item] of (list as Record<string, unknown>[]).entries()) {
		const id = typeof item?.id === 'string' && item.id ? item.id : `${i + 1}`, tool = item?.tool ?? item?.name, args = item?.args ?? item?.arguments ?? {};
		if (typeof tool !== 'string' || !tool || typeof args !== 'object' || Array.isArray(args) || args === null) {
			return `Call ${id} needs "tool" (a name) and "args" (an object).`;
		}
		if (ids.has(id)) {
			return `Two calls are named "${id}".`;
		}
		if (NOT_IN_BATCH.has(tool)) {
			return `${tool} cannot run in a batch: call it alone.`;
		}
		ids.add(id);
		const uses = new Set([...JSON.stringify(args).matchAll(REFERENCE)].map(match => match[1])), after = Array.isArray(item.after) ? item.after.filter((name): name is string => typeof name === 'string') : [];
		steps.push({ id, tool, args: args as Record<string, unknown>, uses, needs: new Set([...uses, ...after]) });
	}
	for (const [i, step] of steps.entries()) {
		for (const need of step.needs) {
			const at = steps.findIndex(other => other.id === need);
			if (at < 0) { return `Call ${step.id} waits for "${need}", which is not in the batch.`; }
			if (at >= i) { return `Call ${step.id} waits for "${need}", which comes after it. Put it first.`; }
		}
		for (const earlier of steps.slice(0, i)) {
			if (!isRead(step.tool) || !isRead(earlier.tool)) { step.needs.add(earlier.id); }
		}
	}
	return steps.map(step => ({ ...step, needs: [...step.needs], uses: [...step.uses] }));
}

/** The arguments with `{{a}}` and `{{a.field}}` put in from what those calls returned; a sentence when one has no such field. */
function fill(args: Record<string, unknown>, done: ReadonlyMap<string, IVoltHostToolResult>): Record<string, unknown> | string {
	let wrong: string | undefined;
	const value = (id: string, path: string): unknown => {
		const text = done.get(id)?.text ?? '';
		if (!path) { return text.trim(); }
		let at: unknown;
		try { at = JSON.parse(text); } catch { wrong = `"{{${id}${path}}}" needs JSON, and ${id} returned text.`; return ''; }
		for (const part of path.slice(1).split('.')) { at = at && typeof at === 'object' && Object.prototype.hasOwnProperty.call(at, part) ? (at as Record<string, unknown>)[part] : undefined; }
		if (at === undefined) { wrong = `${id} has no ${path.slice(1)}.`; }
		return at;
	};
	const walk = (item: unknown): unknown => {
		if (typeof item === 'string') {
			const whole = new RegExp(`^${REFERENCE.source}$`).exec(item);
			return whole ? value(whole[1], whole[2]) : item.replace(REFERENCE, (_all, id: string, path: string) => { const got = value(id, path); return typeof got === 'string' ? got : JSON.stringify(got) ?? ''; });
		}
		return Array.isArray(item) ? item.map(walk) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([key, inner]) => [key, walk(inner)])) : item;
	};
	const filled = walk(args) as Record<string, unknown>;
	return wrong ?? filled;
}
