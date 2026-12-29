/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltHostToolInfo } from '../hostTools.js';
import { HostToolSandboxClass, HOST_TOOL_SANDBOX_CLASSES } from '../hostToolSandbox.js';
import { TOOL_JOBS } from './toolJobs.js';
import { IToolLedger, reliabilityOf } from './toolLedger.js';

/**
 * The tool catalog and router: which tools fit a task, in order, with the reasons. Plain word ranking
 * (BM25 over names, titles, parameters and descriptions, with the words people use for a job), then what
 * was measured: how often a tool works, how long it takes, how much it returns, and whether this chat may
 * use it. Deterministic: the same task and the same measurements give the same order.
 */

export type ToolSourceKind = 'volt' | 'skill' | 'mcp' | 'cli';

export interface ICatalogEntry {
	readonly name: string;
	readonly kind: ToolSourceKind;
	readonly title?: string;
	readonly description: string;
	readonly schema?: object;
	/** How to use one that is not called by name: a skill's file, a command's form. */
	readonly use?: string;
}

/** Tools beyond Volt's own: skills, MCP servers, command line programs. Asked per task, for one chat. */
export interface IToolSource {
	readonly id: string;
	list(chat: { readonly sessionId?: string; readonly cwd?: string }): Promise<readonly ICatalogEntry[]>;
}

export interface IRouteContext {
	readonly ledger: IToolLedger;
	/** Why this chat may not use a tool now, or undefined when it may. */
	readonly refusal?: (name: string) => string | undefined;
}

export interface IRoutedTool {
	readonly entry: ICatalogEntry;
	/** 0-1. */
	readonly score: number;
	readonly parts: { readonly fit: number; readonly reliability: number; readonly speed: number; readonly size: number };
	readonly reasons: readonly string[];
	readonly refused?: string;
}

/** What people call a job, and the words the tools use for it. */
const WORDS: Readonly<Record<string, string>> = {
	screenshot: 'capture picture image browser_screenshot', photo: 'image picture', picture: 'image', colour: 'color image', color: 'image pixels', website: 'browser page web', webpage: 'browser page', site: 'browser page', click: 'browser act', form: 'browser fill act', login: 'browser',
	calls: 'callers code_nav references', called: 'callers code_nav', callers: 'code_nav references', caller: 'code_nav callers references', usages: 'references code_nav', usage: 'references', references: 'code_nav', implements: 'implementations code_nav', implementation: 'code_nav implementations', defined: 'declaration find_symbol', definition: 'declaration find_symbol', declared: 'declaration find_symbol', where: 'find',
	rename: 'code_action refactor symbol', refactor: 'code_action', errors: 'diagnostics', lint: 'diagnostics', types: 'diagnostics code_nav', typecheck: 'diagnostics',
	grep: 'instant_grep search', search: 'instant_grep', text: 'grep', regex: 'instant_grep', string: 'grep', filename: 'find_files', file: 'files', open: 'show',
	unit: 'tests', test: 'tests', failing: 'tests', coverage: 'ide tests', breakpoint: 'debug', step: 'debug', variable: 'debug', variables: 'debug',
	sql: 'ide database db', database: 'ide db', postgres: 'ide db', sqlite: 'ide db', http: 'ide request', endpoint: 'ide http request', api: 'http ide', docker: 'docker_ensure container', container: 'docker', profile: 'ide profiling', slow: 'profile',
	server: 'terminal_start process', dev: 'terminal_start server', watcher: 'terminal_start', logs: 'terminal_output', log: 'terminal_output output', background: 'terminal watch_job',
	chart: 'render_chart data', graph: 'render_chart chart', plot: 'render_chart chart', bar: 'chart', diagram: 'html_render scratch_draw canvas', dashboard: 'html_render page', mockup: 'mockups_render design', wireframe: 'mockups_render', sketch: 'scratch_draw', whiteboard: 'scratch_draw',
	excel: 'office spreadsheet xlsx', spreadsheet: 'office_edit xlsx', xlsx: 'office', powerpoint: 'office_edit pptx slides deck', deck: 'office_edit pptx slides', slides: 'office_edit pptx', presentation: 'office_edit pptx slides', word: 'docx', docx: 'office', pdf: 'office pages',
	video: 'video film media', film: 'motion_render motion', animation: 'motion', mp4: 'video media motion_render', trim: 'video_edit_apply cuts', audio: 'media sound', poster: 'motion_render motion', brochure: 'motion_render',
	subagent: 'delegate_task', parallel: 'delegate_task thread_launch', delegate: 'delegate_task', chat: 'thread', chats: 'thread_list', conversation: 'thread_read', earlier: 'thread_search', past: 'thread_search', models: 'list_models',
	pr: 'pull request', review: 'pull_request', issue: 'ticket', ticket: 'read_ticket', jira: 'ticket', linear: 'ticket', branch: 'rename_branch git', commit: 'propose_commits',
	iphone: 'device ios simulator', ios: 'device simulator', android: 'device emulator', simulator: 'device', emulator: 'device', tap: 'device_act', phone: 'device', mac: 'desktop app', app: 'desktop device', finder: 'desktop', window: 'window_capture',
	remember: 'memory_write', memory: 'memory_read', reminder: 'timer', wait: 'timer watch', later: 'timer automation', schedule: 'automation recurring', recurring: 'automation', cron: 'automation', every: 'automation recurring',
	ask: 'ask_question', question: 'ask_question', choose: 'ask_question options', progress: 'progress', note: 'note_write', notes: 'note_read note_write', accessibility: 'browser_audit audit', a11y: 'browser_audit audit', mock: 'browser_mock', stub: 'browser_mock mock', fake: 'browser_mock mock', return: 'mock status respond', offline: 'browser_emulate', network: 'browser_network', console: 'browser_console_messages',
};
const COMMON = new Set('a an and are as at be been but by can do does for from get give has have i if in into is it its let make me my new no not now of on one or our out please so some such than that the their them then there these they this those to up use used uses using very want was we what when which who will with would you your every all each only after before show see any how need call calls tool tools volt agent agents user'.split(' '));

const stem = (word: string) => word.length > 4 ? word.replace(/(?:ies)$/, 'y').replace(/(?:ing|ed|es|s)$/, '') : word;
export function toolWords(text: string): string[] {
	return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1 && !COMMON.has(word)).map(stem);
}

interface IDocument { readonly entry: ICatalogEntry; readonly terms: Map<string, number>; readonly length: number; readonly nameTerms: ReadonlySet<string>; readonly jobs: readonly ReadonlySet<string>[] }
interface IIndex { readonly documents: readonly IDocument[]; readonly spread: Map<string, number>; readonly mean: number }

function parameters(schema: object | undefined): string {
	const properties = (schema as { properties?: Record<string, { description?: string; enum?: unknown[] }> } | undefined)?.properties ?? {};
	return Object.entries(properties).map(([name, value]) => `${name} ${(value?.enum ?? []).filter(item => typeof item === 'string').join(' ')}`).join(' ');
}

function indexOf(entries: readonly ICatalogEntry[]): IIndex {
	const spread = new Map<string, number>();
	const documents = entries.map(entry => {
		const terms = new Map<string, number>();
		const add = (text: string, weight: number) => { for (const word of toolWords(text)) { terms.set(word, (terms.get(word) ?? 0) + weight); } };
		const nameTerms = new Set(toolWords(entry.name));
		add(entry.name, 4);
		add(entry.title ?? '', 3);
		const jobs = entry.kind === 'volt' && Object.prototype.hasOwnProperty.call(TOOL_JOBS, entry.name) ? TOOL_JOBS[entry.name] : '';
		add(jobs, 2.4);
		// The first sentence says what a tool is for; the rest is how to call it.
		const first = /^[\s\S]{20,}?[.:](?=\s|$)/.exec(entry.description)?.[0] ?? entry.description;
		add(first, 2);
		add(entry.description.slice(first.length, first.length + 1200), 0.6);
		add(parameters(entry.schema), 0.5);
		for (const word of terms.keys()) { spread.set(word, (spread.get(word) ?? 0) + 1); }
		return { entry, terms, nameTerms, jobs: jobs.split(';').map(job => new Set(toolWords(job))).filter(job => job.size), length: [...terms.values()].reduce((sum, n) => sum + n, 0) };
	});
	return { documents, spread, mean: documents.reduce((sum, document) => sum + document.length, 0) / Math.max(1, documents.length) };
}

let last: { readonly key: string; readonly index: IIndex } | undefined;
function cachedIndex(entries: readonly ICatalogEntry[]): IIndex {
	const key = entries.map(entry => `${entry.kind}:${entry.name}:${entry.description.length}`).join('|');
	if (last?.key !== key) {
		last = { key, index: indexOf(entries) };
	}
	return last.index;
}

export function catalogEntry(tool: IVoltHostToolInfo): ICatalogEntry {
	return { name: tool.name, kind: 'volt', title: tool.title, description: tool.description, schema: tool.inputSchema };
}

/** The task in the words tools are described by, each with its weight. */
function query(task: string): Map<string, number> {
	const words = new Map<string, number>();
	for (const raw of task.toLowerCase().split(/[^a-z0-9]+/)) {
		const [word] = toolWords(raw);
		if (word) { words.set(word, Math.max(words.get(word) ?? 0, 1)); }
		// `Object.hasOwn`: a task may say "constructor".
		const more = Object.prototype.hasOwnProperty.call(WORDS, raw) ? WORDS[raw] : undefined;
		for (const other of more ? toolWords(more) : []) { words.set(other, Math.max(words.get(other) ?? 0, 0.75)); }
	}
	return words;
}

/** The tools that fit `task`, best first. */
export function routeTools(task: string, entries: readonly ICatalogEntry[], context: IRouteContext, limit = 6): IRoutedTool[] {
	const { documents, spread, mean } = cachedIndex(entries), words = query(task), lower = task.toLowerCase();
	const rarity = (word: string) => Math.log(1 + (documents.length - (spread.get(word) ?? 0) + 0.5) / ((spread.get(word) ?? 0) + 0.5));
	const fits = documents.map(document => {
		let fit = 0;
		const matched: string[] = [];
		for (const [word, weight] of words) {
			const count = document.terms.get(word);
			if (!count) { continue; }
			fit += weight * rarity(word) * (count * 2.2) / (count + 1.2 * (0.35 + 0.65 * document.length / mean)) * (document.nameTerms.has(word) ? 1.35 : 1);
			matched.push(word);
		}
		// Close to one job as a whole says more than the same words spread over a description.
		const asked = [...words.keys()].filter(word => words.get(word) === 1);
		const closest = Math.max(0, ...document.jobs.map(job => { const shared = asked.filter(word => job.has(word)); return shared.length ? shared.reduce((sum, word) => sum + rarity(word), 0) * shared.length / Math.sqrt(job.size * Math.max(1, asked.length)) : 0; }));
		fit += closest * 1.6;
		// Named outright.
		if (new RegExp(`(?:^|[^a-z0-9_])${document.entry.name.toLowerCase().replace(/[^a-z0-9_]/g, '.')}(?:$|[^a-z0-9_])`).test(lower)) { fit += 40; }
		return { document, fit, matched };
	}).filter(item => item.fit > 0);
	const top = Math.max(1e-6, ...fits.map(item => item.fit));
	return fits.map(({ document: { entry }, fit, matched }): IRoutedTool => {
		const measured = context.ledger.tools[entry.name], reliability = reliabilityOf(measured);
		const speed = measured?.ms ? 1 / (1 + measured.ms / 15_000) : 0.8, size = measured?.chars ? 1 / (1 + measured.chars / 40_000) : 0.8;
		const refused = entry.kind === 'volt' ? context.refusal?.(entry.name) : undefined;
		const parts = { fit: fit / top, reliability, speed, size };
		// What fits comes first; measurements decide between tools that fit about as well.
		const score = (0.8 * parts.fit + 0.12 * reliability + 0.04 * speed + 0.04 * size) * (entry.kind === 'cli' ? 0.85 : 1) * (refused ? 0.4 : 1);
		const calls = measured ? measured.ok + measured.failed : 0;
		return {
			entry, parts, score: Math.round(score * 1000) / 1000, ...(refused ? { refused } : {}),
			reasons: [`fits "${matched.slice(0, 4).join(', ')}"`, ...(calls >= 3 ? [`worked ${Math.round(measured!.ok / calls * 100)}% of ${calls} calls`] : []), ...(measured?.ms && measured.ms > 5_000 ? [`takes about ${Math.round(measured.ms / 1000)} s`] : []), ...(entry.kind === 'cli' ? ['a shell command: a tool above does the same with structured results when one fits'] : []), ...(refused ? [`not for this chat: ${refused}`] : [])],
		};
	}).sort((a, b) => Number(!!a.refused) - Number(!!b.refused) || b.score - a.score || a.entry.name.localeCompare(b.entry.name)).slice(0, limit);
}

/** How far a tool reaches: a fallback never has more of it than the tool that failed. */
const REACH: Readonly<Record<HostToolSandboxClass, number>> = { safe: 0, reads: 1, browser: 2, sandboxed: 2, writes: 3, 'reads-other': 4, network: 4, delegates: 5, persists: 5, spawns: 5, escapes: 6 };
export function reachOf(name: string): number {
	const known = HOST_TOOL_SANDBOX_CLASSES[name];
	// A tool the gate does not know could do anything.
	return known === undefined ? 7 : REACH[known] ?? 7;
}

/** Calls that change nothing and may be run again or shared: what a retry, a batch and the redundancy count go by. */
const READS = new Set(['workspace_status', 'instant_grep', 'find_files', 'find_symbol', 'code_nav', 'diagnostics', 'image_inspect', 'media_inspect', 'office_help', 'office_read', 'studio_read', 'studio_capabilities', 'studio_history', 'studio_analyze', 'ui_components', 'ui_read', 'canvas_read', 'scratch_read', 'video_edit_read', 'memory_list', 'memory_read', 'note_read', 'terminal_list', 'terminal_output', 'device_list', 'device_snapshot', 'browser_status', 'browser_console_messages', 'browser_snapshot', 'window_list', 'desktop_apps', 'list_models', 'list_tickets', 'read_ticket', 'list_thread_pull_requests', 'stack_status', 'fleet_status', 'fleet_find', 'volt_read', 'thread_list', 'thread_read', 'thread_search', 'thread_inspect', 'queue_list', 'task_status', 'task_watch_status', 'orchestrator_capabilities', 'orchestra_status', 'playground_list', 'timer_list', 'worktree_list', 'worktree_status', 'tool_find', 'tool_output', 'tool_report']);
export function isRead(name: string): boolean {
	return READS.has(name);
}
/** What these say does not change while Volt runs. */
export const STATIC_TOOLS: ReadonlySet<string> = new Set(['office_help', 'studio_capabilities', 'ui_components']);
/** Reads of what moves by itself: asking again is how one watches. */
export const POLLS: ReadonlySet<string> = new Set(['terminal_output', 'terminal_list', 'task_status', 'task_watch_status', 'browser_console_messages', 'browser_snapshot', 'browser_status', 'device_snapshot', 'device_list', 'fleet_status', 'thread_read', 'thread_inspect', 'thread_list', 'queue_list', 'orchestra_status', 'workspace_status', 'timer_list', 'ui_read', 'tool_report', 'canvas_read', 'scratch_read', 'window_list']);
