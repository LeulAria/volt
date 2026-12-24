/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import type { IVoltTokenRates } from '../../../../../platform/voltUsage/common/voltUsage.js';
import { humanizeToolName, splitMcpToolName } from '../../../../services/voltRuntime/common/hostTools.js';

/**
 * What one chat has spent: tokens and cost per turn and per model, for the Session Usage panel
 * beside the context meter. The context meter says how full the window is now; this sums what
 * every turn was billed for. A turn's cost is what the agent reported (Claude's ACP session
 * cost), else its tokens at the model's list price, else unknown.
 */

export type SessionSpendKind = 'input' | 'cacheRead' | 'cacheWrite' | 'output';

/** Display order: the prompt side first, then what the model wrote. */
export const SESSION_SPEND_KINDS: readonly SessionSpendKind[] = ['input', 'cacheRead', 'cacheWrite', 'output'];

export type SessionSpend = Record<SessionSpendKind, number>;

export interface ISessionUsageModelRef {
	readonly ref: string;
	readonly id?: string;
	readonly label?: string;
}

export interface ISessionUsageMessage {
	readonly kind: 'user' | 'agent';
	readonly id?: string;
	readonly text?: string;
	readonly model?: ISessionUsageModelRef;
	readonly spend?: Readonly<SessionSpend>;
	/** Replies recorded before `spend` existed: the last usage report only. */
	readonly tokensIn?: number;
	readonly tokensOut?: number;
	readonly tokensCache?: number;
	readonly costUsd?: number;
	readonly durationMs?: number;
	/** `streaming` while the reply's run is still going. */
	readonly activity?: { readonly streaming: boolean };
	/** The reply's parts, for the per-tool rows ({@link buildToolUsage}). */
	readonly segments?: readonly ISessionUsageSegment[];
}

/**
 * The part of a reply segment (`AgentSegment`) the per-tool rows read: tool cards (`block`) and
 * activity rows (`item`). Fields are read only when they are strings or numbers.
 */
export interface ISessionUsageSegment {
	readonly kind: string;
	readonly block?: {
		/** `terminal`, `file` and `tool` are counted. */
		readonly type: string;
		readonly status?: unknown;
		readonly name?: unknown;
		readonly title?: unknown;
		readonly input?: unknown;
		readonly output?: unknown;
		readonly modified?: unknown;
		readonly exitCode?: unknown;
	};
	readonly item?: {
		/** `read`, `search`, `browser`; others count only with a `toolName`. */
		readonly kind: string;
		readonly toolName?: unknown;
		readonly result?: unknown;
		readonly text?: unknown;
		readonly error?: unknown;
	};
}

export interface ISessionUsageOptions {
	/** List prices by model id; undefined when unknown. */
	readonly rates: (modelId: string) => IVoltTokenRates | undefined;
	/** Today's catalog entry for a ref, for replies that did not record their label or id. */
	readonly describe?: (ref: string) => { readonly id?: string; readonly label?: string } | undefined;
	/** The chat's model, for replies recorded before turns kept theirs. */
	readonly fallbackModel?: ISessionUsageModelRef;
}

export interface ISessionUsageTurn {
	/** 1-based position among the chat's prompts. */
	readonly index: number;
	readonly turnId?: string;
	/** First line of the prompt, for the chart's readout. */
	readonly prompt: string;
	readonly modelKey: string;
	readonly modelLabel: string;
	readonly tokens: SessionSpend;
	readonly total: number;
	/** Undefined when neither the agent nor the price list gave a price. */
	readonly costUsd?: number;
	/** `costUsd` split by token kind at list rates (scaled to a reported cost); absent without rates. */
	readonly costByKind?: SessionSpend;
	/** The agent reported the cost; otherwise it is a list-price estimate. */
	readonly reported: boolean;
	readonly durationMs?: number;
	/** The run is still going: Claude reports cost as it goes but token counts only when the turn ends. */
	readonly running: boolean;
	/** A cost without token counts (still running, or stopped before the agent counted them). */
	readonly uncounted: boolean;
	/**
	 * The counted tokens price at well under the reported cost: the agent left calls out of its
	 * counts (Claude reports background subagents' cost but not their tokens).
	 */
	readonly partial: boolean;
}

export interface ISessionUsageModelRow {
	readonly key: string;
	readonly label: string;
	readonly turns: number;
	readonly tokens: SessionSpend;
	readonly total: number;
	readonly costUsd: number;
	readonly unpricedTurns: number;
}

export interface ISessionUsageSummary {
	readonly turns: readonly ISessionUsageTurn[];
	/** Most expensive first, then most tokens. */
	readonly models: readonly ISessionUsageModelRow[];
	readonly tokens: SessionSpend;
	readonly total: number;
	readonly costUsd: number;
	/** Cost split by token kind, over the turns whose split is known. */
	readonly costByKind: SessionSpend;
	readonly unpricedTurns: number;
	readonly reportedTurns: number;
	/** A turn is still running: the totals are so far. */
	readonly running: boolean;
	/** Turns with a cost but no token counts. */
	readonly uncountedTurns: number;
	/** Turns whose token counts miss part of their reported cost. */
	readonly partialTurns: number;
}

/**
 * Counted tokens at list price under this share of the reported cost mark a turn's counts partial.
 * Complete Claude turns price at 0.4-0.8 of what the CLI reports (its rates and 1h cache writes run
 * above the list table); a turn whose background subagents went uncounted priced at 0.02.
 */
const PARTIAL_COVERAGE = 0.25;

export function emptySpend(): SessionSpend {
	return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

function spendTotal(spend: SessionSpend): number {
	return spend.input + spend.cacheRead + spend.cacheWrite + spend.output;
}

function addSpend(into: SessionSpend, add: SessionSpend): void {
	for (const kind of SESSION_SPEND_KINDS) {
		into[kind] += add[kind];
	}
}

function count(value: number | undefined): number {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

function messageSpend(message: ISessionUsageMessage): SessionSpend {
	if (message.spend) {
		return { input: count(message.spend.input), cacheRead: count(message.spend.cacheRead), cacheWrite: count(message.spend.cacheWrite), output: count(message.spend.output) };
	}
	return { input: count(message.tokensIn), cacheRead: count(message.tokensCache), cacheWrite: 0, output: count(message.tokensOut) };
}

function promptLine(text: string | undefined): string {
	const line = (text ?? '').trim().split('\n', 1)[0].trim();
	return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** A reported cost wins; list rates then only split it by token kind. */
function priceTurn(tokens: SessionSpend, rates: IVoltTokenRates | undefined, reported: number | undefined): { costUsd?: number; costByKind?: SessionSpend; listCost?: number } {
	const list = rates ? { input: tokens.input * rates.input, cacheRead: tokens.cacheRead * rates.cacheRead, cacheWrite: tokens.cacheWrite * rates.cacheWrite, output: tokens.output * rates.output } : undefined;
	const listCost = list ? spendTotal(list) : 0;
	if (reported !== undefined) {
		if (!list || listCost <= 0) {
			return { costUsd: reported };
		}
		const scale = reported / listCost;
		return { costUsd: reported, costByKind: { input: list.input * scale, cacheRead: list.cacheRead * scale, cacheWrite: list.cacheWrite * scale, output: list.output * scale }, listCost };
	}
	return list ? { costUsd: listCost, costByKind: list, listCost } : {};
}

export function buildSessionUsage(messages: readonly ISessionUsageMessage[], options: ISessionUsageOptions): ISessionUsageSummary {
	const turns: ISessionUsageTurn[] = [];
	const models = new Map<string, { key: string; label: string; turns: number; tokens: SessionSpend; costUsd: number; unpricedTurns: number }>();
	const tokens = emptySpend();
	const costByKind = emptySpend();
	let costUsd = 0;
	let unpricedTurns = 0;
	let reportedTurns = 0;
	let uncountedTurns = 0;
	let partialTurns = 0;
	let anyRunning = false;
	let prompts = 0;
	let prompt: ISessionUsageMessage | undefined;

	for (const message of messages) {
		if (message.kind === 'user') {
			prompts++;
			prompt = message;
			continue;
		}
		const spent = messageSpend(message);
		const reported = message.costUsd !== undefined && Number.isFinite(message.costUsd) && message.costUsd >= 0 ? message.costUsd : undefined;
		if (spendTotal(spent) <= 0 && !reported) {
			continue;
		}
		const ref = message.model ?? options.fallbackModel;
		const today = ref ? options.describe?.(ref.ref) : undefined;
		const modelId = ref?.id ?? today?.id;
		const modelKey = ref?.ref ?? 'unknown';
		const modelLabel = ref?.label ?? today?.label ?? modelId ?? 'Unknown model';
		const { listCost, ...price } = priceTurn(spent, modelId ? options.rates(modelId) : undefined, reported);
		const running = !!message.activity?.streaming;
		const total = spendTotal(spent);
		const turn: ISessionUsageTurn = {
			index: Math.max(prompts, 1),
			turnId: message.id ?? prompt?.id,
			prompt: promptLine(prompt?.text),
			modelKey,
			modelLabel,
			tokens: spent,
			total,
			...price,
			reported: reported !== undefined,
			...(message.durationMs !== undefined ? { durationMs: message.durationMs } : {}),
			running,
			uncounted: total <= 0,
			// Not while running: mid-turn Claude has reported the cost so far but none of the tokens yet.
			partial: !running && total > 0 && reported !== undefined && listCost !== undefined && listCost < reported * PARTIAL_COVERAGE,
		};
		turns.push(turn);
		anyRunning ||= running;
		if (turn.uncounted) {
			uncountedTurns++;
		}
		if (turn.partial) {
			partialTurns++;
		}

		addSpend(tokens, spent);
		if (turn.costUsd !== undefined) {
			costUsd += turn.costUsd;
		} else {
			unpricedTurns++;
		}
		if (turn.costByKind) {
			addSpend(costByKind, turn.costByKind);
		}
		if (turn.reported) {
			reportedTurns++;
		}
		let row = models.get(modelKey);
		if (!row) {
			row = { key: modelKey, label: modelLabel, turns: 0, tokens: emptySpend(), costUsd: 0, unpricedTurns: 0 };
			models.set(modelKey, row);
		}
		row.label = modelLabel;
		row.turns++;
		addSpend(row.tokens, spent);
		row.costUsd += turn.costUsd ?? 0;
		if (turn.costUsd === undefined) {
			row.unpricedTurns++;
		}
	}

	const modelRows = [...models.values()]
		.map(row => ({ ...row, total: spendTotal(row.tokens) }))
		.sort((a, b) => b.costUsd - a.costUsd || b.total - a.total);
	return { turns, models: modelRows, tokens, total: spendTotal(tokens), costUsd, costByKind, unpricedTurns, reportedTurns, running: anyRunning, uncountedTurns, partialTurns };
}

/** The model ids whose prices the summary needs. */
export function sessionModelIds(messages: readonly ISessionUsageMessage[], options: Pick<ISessionUsageOptions, 'describe' | 'fallbackModel'>): string[] {
	const ids = new Set<string>();
	for (const message of messages) {
		if (message.kind !== 'agent') {
			continue;
		}
		const ref = message.model ?? options.fallbackModel;
		const id = ref?.id ?? (ref ? options.describe?.(ref.ref)?.id : undefined);
		if (id) {
			ids.add(id);
		}
	}
	return [...ids];
}

//#region By agent

/** The part of an orchestrator task (`IOrchTask`) the "By agent" rows read. */
export interface ISessionUsageTask {
	readonly id: string;
	/** `volt`: it ran in its own child chat and reports its usage. `harness`: the agent's own subagent, billed inside the parent's turn. */
	readonly source: 'volt' | 'harness';
	/** The chat that started it. */
	readonly parentId: string;
	/** Volt tasks: the child chat, which its own subagents name as their parent. */
	readonly childId?: string;
	readonly title: string;
	readonly kind?: string;
	readonly modelLabel?: string;
	readonly state: string;
	readonly createdAt?: number;
	readonly usage?: {
		readonly tokens: number;
		readonly input: number;
		readonly output: number;
		readonly cacheRead: number;
		readonly cacheWrite: number;
		readonly costUsd?: number;
		readonly priced?: 'reported' | 'list';
	};
}

export interface ISessionAgentRow {
	/** `self` for the chat's own row, else the task id. */
	readonly key: string;
	/** The chat's own main loop. */
	readonly self: boolean;
	readonly taskId?: string;
	/** The chat that started the task: with `taskId`, what opens its chat. */
	readonly parentId?: string;
	readonly childId?: string;
	readonly source?: 'volt' | 'harness';
	/** Empty for the chat's own row: the panel names it. */
	readonly title: string;
	readonly kind?: string;
	readonly modelLabel?: string;
	/** 0 for the chat and the subagents it started, 1 for theirs. */
	readonly depth: number;
	/** Undefined when nothing was reported. */
	readonly tokens?: number;
	readonly costUsd?: number;
	readonly priced?: 'reported' | 'list';
	readonly state?: string;
	/** A harness subagent without usage: what it spent is inside the row of the chat that ran it. */
	readonly unreported?: boolean;
	/** The chat's row: its figures include subagents that report nothing of their own. */
	readonly includesUnreported?: boolean;
}

export interface ISessionAgentUsage {
	readonly rows: readonly ISessionAgentRow[];
	/** The chat and every subagent that reported: the chat's turns do not hold a Volt subagent's spend. */
	readonly tokens: number;
	readonly costUsd: number;
	/** Some row has a price. */
	readonly priced: boolean;
	/** What the Volt subagents reported, on top of the chat's own total. */
	readonly subagentCostUsd: number;
	readonly voltSubagents: number;
	readonly unreportedSubagents: number;
}

/**
 * Who spent it: the chat's main loop, then every subagent under it, depth first. A Volt subagent
 * runs in its own chat, so its spend is added to the chat's; a harness subagent's is already in
 * the turn that ran it, so without a report of its own it only marks the chat's row as including it.
 */
export function buildAgentUsage(summary: Pick<ISessionUsageSummary, 'total' | 'costUsd' | 'turns' | 'unpricedTurns'>, chatId: string, tasks: readonly ISessionUsageTask[]): ISessionAgentUsage {
	const byParent = new Map<string, ISessionUsageTask[]>();
	for (const task of tasks) {
		const list = byParent.get(task.parentId);
		if (list) {
			list.push(task);
		} else {
			byParent.set(task.parentId, [task]);
		}
	}
	const rows: ISessionAgentRow[] = [];
	const seen = new Set<string>();
	let subagentTokens = 0;
	let subagentCostUsd = 0;
	let subagentPriced = false;
	let voltSubagents = 0;
	let unreportedSubagents = 0;
	// What harness subagents of this chat reported themselves: taken off the chat's own row.
	let insideTokens = 0;
	let insideCostUsd = 0;
	let ownUnreported = false;

	const walk = (parentId: string, depth: number) => {
		const children = (byParent.get(parentId) ?? []).slice().sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		for (const task of children) {
			if (seen.has(task.id)) {
				continue;
			}
			seen.add(task.id);
			const usage = task.usage;
			const tokens = usage ? (count(usage.input) + count(usage.output) + count(usage.cacheRead) + count(usage.cacheWrite) || count(usage.tokens)) : undefined;
			const costUsd = usage?.costUsd !== undefined && Number.isFinite(usage.costUsd) && usage.costUsd >= 0 ? usage.costUsd : undefined;
			const unreported = !usage && task.source === 'harness';
			if (task.source === 'volt') {
				voltSubagents++;
				subagentTokens += tokens ?? 0;
				subagentCostUsd += costUsd ?? 0;
				subagentPriced ||= costUsd !== undefined;
			} else if (unreported) {
				unreportedSubagents++;
				ownUnreported ||= depth === 0;
			} else if (depth === 0) {
				insideTokens += tokens ?? 0;
				insideCostUsd += costUsd ?? 0;
			}
			rows.push({
				key: task.id,
				self: false,
				taskId: task.id,
				parentId: task.parentId,
				...(task.childId ? { childId: task.childId } : {}),
				source: task.source,
				title: task.title,
				...(task.kind ? { kind: task.kind } : {}),
				...(task.modelLabel ? { modelLabel: task.modelLabel } : {}),
				depth,
				...(tokens !== undefined ? { tokens } : {}),
				...(costUsd !== undefined ? { costUsd } : {}),
				...(costUsd !== undefined && usage?.priced ? { priced: usage.priced } : {}),
				state: task.state,
				...(unreported ? { unreported: true } : {}),
			});
			if (task.childId && task.childId !== chatId) {
				walk(task.childId, depth + 1);
			}
		}
	};
	walk(chatId, 0);

	const chatPriced = summary.turns.length > summary.unpricedTurns;
	const selfTokens = Math.max(0, summary.total - insideTokens);
	const selfCostUsd = Math.max(0, summary.costUsd - insideCostUsd);
	const self: ISessionAgentRow = {
		key: 'self',
		self: true,
		title: '',
		depth: 0,
		tokens: selfTokens,
		...(chatPriced ? { costUsd: selfCostUsd } : {}),
		...(ownUnreported ? { includesUnreported: true } : {}),
	};
	return {
		rows: [self, ...rows],
		tokens: summary.total + subagentTokens,
		costUsd: summary.costUsd + subagentCostUsd,
		priced: chatPriced || subagentPriced,
		subagentCostUsd,
		voltSubagents,
		unreportedSubagents,
	};
}

//#endregion

//#region By tool

export interface ISessionToolRow {
	readonly key: string;
	readonly label: string;
	readonly calls: number;
	readonly errors: number;
	/** Characters the tool returned (for edits, the text written). */
	readonly chars: number;
	/** `chars / 4`: an estimate of the tokens the model read back, not a billed count. */
	readonly estimatedTokens: number;
}

export interface ISessionToolUsageOptions {
	/** A raw tool name in words ("Waited for tasks"); undefined falls back to the name spelled out. */
	readonly label?: (rawName: string) => string | undefined;
}

const TOOL_CHARS_PER_TOKEN = 4;

/** Activity rows that are tool calls even without a tool name. */
const ACTIVITY_TOOL_KINDS = new Set(['read', 'search', 'browser']);

function fixedToolLabel(key: string): string | undefined {
	switch (key) {
		case 'terminal': return localize('voltAgent.sessionUsage.tool.terminal', "Terminal");
		case 'edit': return localize('voltAgent.sessionUsage.tool.edit', "Edit");
		case 'read': return localize('voltAgent.sessionUsage.tool.read', "Read");
		case 'search': return localize('voltAgent.sessionUsage.tool.search', "Search");
		case 'browser': return localize('voltAgent.sessionUsage.tool.browser', "Browser");
		default: return undefined;
	}
}

/**
 * What each tool put into the conversation: calls, failures and the size of what came back.
 * A tool's output is what the model reads as input on every later call, so this is where input
 * tokens grow; the token figure is characters / 4, an estimate and not a billed amount.
 */
export function buildToolUsage(messages: readonly ISessionUsageMessage[], options: ISessionToolUsageOptions = {}): ISessionToolRow[] {
	const rows = new Map<string, { key: string; label: string; calls: number; errors: number; chars: number }>();
	const add = (rawName: string, fixedKey: string | undefined, chars: number, failed: boolean) => {
		const bare = fixedKey ?? (splitMcpToolName(rawName)?.tool ?? rawName).trim();
		const key = bare.toLowerCase();
		if (!key) {
			return;
		}
		let row = rows.get(key);
		if (!row) {
			row = { key, label: fixedToolLabel(key) ?? options.label?.(rawName) ?? humanizeToolName(bare), calls: 0, errors: 0, chars: 0 };
			rows.set(key, row);
		}
		row.calls++;
		row.chars += chars;
		if (failed) {
			row.errors++;
		}
	};
	for (const message of messages) {
		if (message.kind !== 'agent' || !message.segments) {
			continue;
		}
		for (const segment of message.segments) {
			const block = segment.kind === 'block' ? segment.block : undefined;
			if (block) {
				const failed = block.status === 'error';
				if (block.type === 'terminal') {
					add('terminal', 'terminal', size(block.output), failed || (typeof block.exitCode === 'number' && block.exitCode !== 0));
				} else if (block.type === 'file') {
					// The text it wrote stays in the conversation with the call, beside what the tool answered.
					add('edit', 'edit', size(block.input ?? block.modified) + size(block.output), failed);
				} else if (block.type === 'tool') {
					add(typeof block.name === 'string' && block.name.trim() ? block.name : typeof block.title === 'string' ? block.title : '', undefined, size(block.output), failed);
				}
				continue;
			}
			const item = segment.kind === 'activity' ? segment.item : undefined;
			if (item) {
				const named = typeof item.toolName === 'string' && item.toolName.trim() ? item.toolName : undefined;
				if (!named && !ACTIVITY_TOOL_KINDS.has(item.kind)) {
					// Thoughts, notes and waits are not tool output.
					continue;
				}
				add(named ?? item.kind, named ? undefined : item.kind, size(item.result ?? item.text), !!item.error);
			}
		}
	}
	return [...rows.values()]
		.map(row => ({ ...row, estimatedTokens: Math.ceil(row.chars / TOOL_CHARS_PER_TOKEN) }))
		.sort((a, b) => b.estimatedTokens - a.estimatedTokens || b.calls - a.calls || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

function size(value: unknown): number {
	return typeof value === 'string' ? value.length : 0;
}

//#endregion
