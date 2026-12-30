/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What tools were measured to do, and what was learned from it: how often each works, how long it takes,
 * how much it returns, which argument names agents get wrong, and which tool worked after another failed.
 * Counts and names only: no arguments, results, paths or prompts. A refusal is never learned from, and
 * neither is a way round one (toolEngine.ts checks a fallback's reach).
 */

export type ToolFailureClass = 'arguments' | 'unknown-tool' | 'not-found' | 'denied' | 'timeout' | 'unavailable' | 'conflict' | 'cancelled' | 'internal';

export interface IToolMeasure {
	ok: number;
	failed: number;
	/** Failures by class. */
	why: Partial<Record<ToolFailureClass, number>>;
	/** Moving averages. */
	ms: number;
	chars: number;
	lastAt: number;
}

export interface IToolLedger {
	readonly version: 1;
	readonly tools: Record<string, IToolMeasure>;
	/** `tool|wrong|right`: an argument an agent then sent under its right name. */
	readonly renames: Record<string, number>;
	/** `tool|class|other`: `other` did it after `tool` failed that way. */
	readonly switches: Record<string, number>;
	/** tool_find: how often what it named was used next, and at which place. */
	readonly found: { asked: number; used: number; first: number };
	/** What the engine saved: calls answered without running, repaired, tried again, results stored. */
	readonly saved: { shared: number; repeated: number; repaired: number; retried: number; recovered: number; condensed: number; chars: number; batched: number };
}

export function newLedger(): IToolLedger {
	return { version: 1, tools: {}, renames: {}, switches: {}, found: { asked: 0, used: 0, first: 0 }, saved: { shared: 0, repeated: 0, repaired: 0, retried: 0, recovered: 0, condensed: 0, chars: 0, batched: 0 } };
}

const MAX_KEYS = 400;
/** A learned rename or switch counts once it was seen this often. */
export const LEARNED_AFTER = 2;

export function measure(ledger: IToolLedger, name: string, outcome: { readonly ok: boolean; readonly failure?: ToolFailureClass; readonly ms: number; readonly chars: number }, at: number): void {
	// Stopped by the user, or refused by a rule: says nothing about the tool.
	if (outcome.failure === 'cancelled') {
		return;
	}
	const tool = own(ledger.tools, name) ?? (ledger.tools[name] = { ok: 0, failed: 0, why: {}, ms: 0, chars: 0, lastAt: at });
	const seen = tool.ok + tool.failed;
	if (outcome.ok) { tool.ok++; } else {
		tool.why[outcome.failure ?? 'internal'] = (tool.why[outcome.failure ?? 'internal'] ?? 0) + 1;
		if (outcome.failure !== 'denied') { tool.failed++; }
	}
	const weight = seen ? 0.15 : 1;
	tool.ms = Math.round(tool.ms + (outcome.ms - tool.ms) * weight);
	if (outcome.ok) { tool.chars = Math.round(tool.chars + (outcome.chars - tool.chars) * weight); }
	tool.lastAt = at;
	// Old counts fade, so a tool that was fixed is not held to its past.
	if (tool.ok + tool.failed > 400) {
		tool.ok = Math.round(tool.ok / 2);
		tool.failed = Math.round(tool.failed / 2);
	}
	trim(ledger.tools, (a, b) => a.lastAt - b.lastAt);
}

export function count(map: Record<string, number>, key: string): void {
	map[key] = (own(map, key) ?? 0) + 1;
	trim(map, (a, b) => a - b);
}

function own<T>(map: Record<string, T>, key: string): T | undefined {
	return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function trim<T>(map: Record<string, T>, order: (a: T, b: T) => number): void {
	const keys = Object.keys(map);
	if (keys.length > MAX_KEYS) {
		for (const key of keys.sort((a, b) => order(map[a], map[b])).slice(0, keys.length - MAX_KEYS)) { delete map[key]; }
	}
}

/** 0-1, near 0.85 until there is something to go by. A mistake in the arguments counts half: that is the caller's. */
export function reliabilityOf(tool: IToolMeasure | undefined): number {
	if (!tool) {
		return 0.85;
	}
	const mistakes = (tool.why.arguments ?? 0) / 2;
	return (tool.ok + 5.1) / (tool.ok + Math.max(0, tool.failed - mistakes) + 6);
}

/** The tools that did what `tool` could not, when it failed that way; most often first. */
export function learnedFallbacks(ledger: IToolLedger, tool: string, failure: ToolFailureClass): string[] {
	const start = `${tool}|${failure}|`;
	return Object.entries(ledger.switches).filter(([key, n]) => key.startsWith(start) && n >= LEARNED_AFTER).sort((a, b) => b[1] - a[1]).map(([key]) => key.slice(start.length));
}

/** The right name of an argument agents keep sending under another, once that was seen often enough. */
export function learnedRename(ledger: IToolLedger, tool: string, wrong: string): string | undefined {
	const start = `${tool}|${wrong}|`;
	const found = Object.entries(ledger.renames).filter(([key, n]) => key.startsWith(start) && n >= LEARNED_AFTER).sort((a, b) => b[1] - a[1]);
	// Two answers are no answer.
	return found.length === 1 || (found.length > 1 && found[0][1] >= found[1][1] * 3) ? found[0][0].slice(start.length) : undefined;
}

/** What was stored, checked part by part; anything else starts afresh. */
export function readLedger(text: string | undefined): IToolLedger {
	const made = newLedger();
	let raw: Partial<IToolLedger> | undefined;
	try {
		raw = text ? JSON.parse(text) as Partial<IToolLedger> : undefined;
	} catch {
		return made;
	}
	if (raw?.version !== 1) {
		return made;
	}
	const n = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
	const name = (key: string) => /^[\w.:-]{1,80}$/.test(key);
	for (const [key, tool] of Object.entries(raw.tools ?? {}).slice(0, MAX_KEYS)) {
		if (name(key) && tool && typeof tool === 'object') {
			made.tools[key] = { ok: n(tool.ok), failed: n(tool.failed), why: Object.fromEntries(Object.entries(tool.why ?? {}).map(([why, times]) => [why, n(times)])), ms: n(tool.ms), chars: n(tool.chars), lastAt: n(tool.lastAt) };
		}
	}
	for (const part of ['renames', 'switches'] as const) {
		for (const [key, times] of Object.entries(raw[part] ?? {}).slice(0, MAX_KEYS)) {
			if (key.split('|').length === 3 && key.split('|').every(name)) { made[part][key] = n(times); }
		}
	}
	for (const key of Object.keys(made.found) as (keyof IToolLedger['found'])[]) { made.found[key] = n(raw.found?.[key]); }
	for (const key of Object.keys(made.saved) as (keyof IToolLedger['saved'])[]) { made.saved[key] = n(raw.saved?.[key]); }
	return made;
}
