/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IPrSummaryFile, IPrSummaryMeta } from './agentPrSummary.js';

/**
 * The pull request view's Visualizer: a graph of the change a model writes one level at a time
 * (architecture, then a component, then a file or class, then a function). This file is the part
 * without DOM: the graph's types, the prompt of each level, the parser of the model's answer, the
 * layered layout and the keys of the cache.
 */

export interface IPrVisualizerSource {
	/** Changes when the pull request's head changes: `${pr.key}@${headOid}`. */
	readonly key: string;
	readonly meta: IPrSummaryMeta;
	readonly files: readonly (IPrSummaryFile & { readonly summary?: string })[];
	readonly overview?: string;
}

//#region Graph

/** 1 architecture, 2 inside a component, 3 inside a file or class, 4 inside a function. */
export type PrVizLevel = 1 | 2 | 3 | 4;
export const PR_VIZ_MAX_LEVEL: PrVizLevel = 4;

export const PR_VIZ_KINDS = [
	'module', 'service', 'integration', 'ui', 'data', 'config', 'test',
	'file', 'class', 'interface', 'type',
	'function', 'method', 'field',
	'call', 'condition', 'data-flow',
	'external', 'other',
] as const;
export type PrVizNodeKind = typeof PR_VIZ_KINDS[number];

export type PrVizChange = 'added' | 'modified' | 'removed' | 'unchanged';
export type PrVizEdgeKind = 'calls' | 'depends' | 'data' | 'extends' | 'other';

export interface IPrVizNode {
	/** Unique in its level, `[a-z0-9_-]+`: it is a segment of the cache key. */
	readonly id: string;
	readonly label: string;
	readonly kind: PrVizNodeKind;
	readonly summary: string;
	readonly change: PrVizChange;
	/** The changed files this node covers: the patches its deeper level is generated from. */
	readonly files: readonly string[];
	/** Where it lives, when it is one place in one changed file. */
	readonly path?: string;
	/** A line of the file's new side. */
	readonly line?: number;
	readonly additions?: number;
	readonly deletions?: number;
	readonly responsibilities: readonly string[];
	/** Whether a deeper level can be generated for it. */
	readonly expandable: boolean;
	/** Its place in the guided review, from 0; `nodes` is sorted by it. */
	readonly order: number;
}

export interface IPrVizEdge {
	readonly from: string;
	readonly to: string;
	readonly label?: string;
	readonly kind: PrVizEdgeKind;
}

export interface IPrVizGraph {
	readonly level: PrVizLevel;
	/** What changed at this level and how its parts connect. */
	readonly explanation: string;
	readonly nodes: readonly IPrVizNode[];
	readonly edges: readonly IPrVizEdge[];
}

/** The level a graph inside `depth` ancestors is (0 ancestors: the architecture). */
export function prVizLevelOf(depth: number): PrVizLevel {
	return Math.max(1, Math.min(PR_VIZ_MAX_LEVEL, depth + 1)) as PrVizLevel;
}

const NODE_CAP: Record<PrVizLevel, number> = { 1: 10, 2: 14, 3: 16, 4: 14 };
const EDGE_CAP = 40;
const DEFAULT_KIND: Record<PrVizLevel, PrVizNodeKind> = { 1: 'module', 2: 'file', 3: 'function', 4: 'call' };

//#endregion

//#region Cache keys

const KEY_SEPARATOR = '\n';

/** The cache key of the level reached by `path` (node ids from the architecture down; empty: the architecture). */
export function prVizCacheKey(sourceKey: string, modelRef: string, path: readonly string[]): string {
	// `modelRef` may carry the review skill too (see prVizModelKey): a graph is the model's under that skill.
	return [sourceKey, modelRef, path.join('/')].join(KEY_SEPARATOR);
}

/**
 * The model part of a cache key: the model's ref, and the review skill when one is picked, so a
 * graph written under one skill is never shown for another.
 */
export function prVizModelKey(modelRef: string, skill?: string): string {
	const name = skill?.trim().replace(/\s+/g, ' ');
	return name ? `${modelRef} +skill:${name}` : modelRef;
}

/** Whether `key` is the level of `ancestorKey` or one below it: what a Regenerate of that level drops. */
export function prVizKeyIsWithin(key: string, ancestorKey: string): boolean {
	if (key === ancestorKey) {
		return true;
	}
	return key.startsWith(ancestorKey.endsWith(KEY_SEPARATOR) ? ancestorKey : `${ancestorKey}/`);
}

/** The pull request of a source key, without its head: what a newer head of it shares. */
export function prVizSourceBase(sourceKey: string): string {
	const at = sourceKey.lastIndexOf('@');
	return at < 0 ? sourceKey : sourceKey.slice(0, at);
}

/**
 * The source key of an architecture cached for an earlier head of the same pull request and the
 * same model: what is shown as outdated until the reviewer refreshes. The last one cached wins.
 */
export function prVizFindStaleSource(keys: Iterable<string>, sourceKey: string, modelRef: string): string | undefined {
	const base = prVizSourceBase(sourceKey);
	let found: string | undefined;
	for (const key of keys) {
		const parts = key.split(KEY_SEPARATOR);
		if (parts.length !== 3 || parts[2] !== '' || parts[1] !== modelRef || parts[0] === sourceKey) {
			continue;
		}
		if (prVizSourceBase(parts[0]) === base) {
			found = parts[0];
		}
	}
	return found;
}

//#endregion

//#region Prompts

const BODY_CHARS = 1_200;
const SKILL_CHARS = 4_000;
const OVERVIEW_PATCH_CHARS = 36_000;
const OVERVIEW_PATCH_CHARS_PER_FILE = 2_400;
const SCOPED_PATCH_CHARS = 60_000;
const SCOPED_PATCH_CHARS_PER_FILE = 24_000;
const FILE_LINES_MAX = 400;

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text;
}

/** Who the model is while it draws a level. */
export const PR_VIZ_SYSTEM_PROMPT = 'You map a code change for a reviewer as a small graph. You have no tools. Answer with the JSON you are asked for and nothing else: no preface, no code fence.';

const SCHEMA = '{"explanation":"...","nodes":[{"id":"kebab-case-id","label":"...","kind":"...","summary":"...","change":"added|modified|removed|unchanged","files":["exact/path"],"path":"exact/path","line":12,"responsibilities":["..."],"expandable":true,"order":1}],"edges":[{"from":"id","to":"id","label":"calls","kind":"calls|depends|data|extends|other"}]}';

const LEVEL_ASK: Record<PrVizLevel, readonly string[]> = {
	1: [
		'Draw the HIGH-LEVEL ARCHITECTURE of this change: 4 to 10 components (modules, services, integrations, stores, UI surfaces) that the change touches or that a reviewer needs to place it.',
		'No classes, functions or single files as nodes at this level: group files into the component they belong to.',
		'kind is one of: module, service, integration, ui, data, config, test, external.',
		'files: every changed file belongs to exactly one component (exact paths from the list). A component nothing changed in has "files":[] and "change":"unchanged".',
		'explanation: two to four sentences on what changed and how the components connect.',
	],
	2: [
		'Draw the INSIDE of this one component: its files, and the classes and interfaces that matter in them, plus the dependencies it reaches outside itself (kind "external", not expandable).',
		'3 to 12 nodes. kind is one of: file, class, interface, type, module, external.',
		'files: the changed files a node covers; path: the one file it lives in. Put line (new side of the diff) on a class or interface when the diff shows it.',
		'explanation: the component\'s responsibilities and how the change alters them, in two or three sentences.',
	],
	3: [
		'Draw the IMPLEMENTATION of this one file or class: its classes, fields, methods and functions and how they relate (calls, reads, extends).',
		'3 to 14 nodes. kind is one of: class, interface, type, function, method, field. Fields are not expandable.',
		'Every node carries path (exact) and line (new side of the diff) when the diff shows it. change says whether the diff adds, modifies or removes it; keep unchanged nodes only when changed code connects to them.',
		'Name integration points (what other components call or are called here) in the summaries.',
		'explanation: the execution path through the modified code, in two or three sentences.',
	],
	4: [
		'Draw the DEEP DETAIL of this one function or method: its call chain, data flow and conditions, step by step.',
		'3 to 12 nodes. kind is one of: call, condition, data-flow, function, external. Nothing is expandable.',
		'Edges follow execution or data: label them briefly ("if cached", "returns", "awaits"). path and line on a node when the diff shows it.',
		'explanation: what this does, what the change alters in it, and how that affects the wider system, in two or three sentences.',
	],
};

/** The files a level's patches come from: those of the nearest ancestor that names any. */
export function prVizScopeFiles(chain: readonly IPrVizNode[]): readonly string[] {
	for (let i = chain.length - 1; i >= 0; i--) {
		const node = chain[i];
		if (node.files.length) {
			return node.files;
		}
		if (node.path) {
			return [node.path];
		}
	}
	return [];
}

/**
 * Asks for the level inside `chain` (the nodes explored from the architecture down; empty: the
 * architecture itself). `rootExplanation` is the architecture's, so deeper levels stay consistent.
 * `skill` is the reviewer's review skill (its instructions): what to look for and stress.
 */
export function buildPrVizPrompt(source: IPrVisualizerSource, chain: readonly IPrVizNode[], rootExplanation?: string, skill?: string): string {
	const level = prVizLevelOf(chain.length);
	const { meta } = source;
	const lines: string[] = [
		`Pull request ${meta.repo}#${meta.number}: ${meta.title}`,
		`Branches: ${meta.base} <- ${meta.head}`,
	];
	if (level === 1) {
		if (meta.body.trim()) {
			lines.push(`Description:\n${clip(meta.body.trim(), BODY_CHARS)}`);
		}
		if (source.overview?.trim()) {
			lines.push(`Summary: ${source.overview.trim()}`);
		}
	} else {
		if (rootExplanation?.trim()) {
			lines.push(`Architecture of the change (already shown to the reviewer; stay consistent with it): ${rootExplanation.trim()}`);
		}
		lines.push('', 'The reviewer explored, from the top:');
		chain.forEach((node, index) => {
			const where = node.path ? ` at ${node.path}${node.line ? `:${node.line}` : ''}` : '';
			lines.push(`${index + 1}. ${node.label} (${node.kind}, ${node.change})${where}: ${node.summary}`);
		});
		lines.push(`You now draw what is inside "${chain[chain.length - 1].label}".`);
	}
	if (skill?.trim()) {
		lines.push('', 'Reviewer\'s skill (how this reviewer reviews; let it decide what to stress in summaries, responsibilities and the review order, but keep the JSON shape below):', clip(skill.trim(), SKILL_CHARS));
	}
	lines.push('', ...LEVEL_ASK[level], '');
	lines.push(
		'Rules for every node: id is short kebab-case and unique; label is at most 5 words (a code identifier as written for code); summary is ONE sentence of at most 18 words on what it does and what the change does to it; responsibilities is up to 4 short phrases.',
		'order is the position in a guided review: start where a reviewer should start (the entry point or the riskiest change), then follow the flow.',
		'Edges point from the caller, the dependent or the data source to what it calls, depends on or feeds. Only use ids of your nodes. Label is one or two words.',
		'Only use file paths that appear below, exactly as written.',
		'',
		'Answer with JSON only, in this shape:',
		SCHEMA,
		'',
	);

	const known = new Map(source.files.map(file => [file.path, file]));
	if (level === 1) {
		const listed = source.files.slice(0, FILE_LINES_MAX);
		lines.push(`Changed files (${source.files.length}):`);
		for (const file of listed) {
			lines.push(`- ${file.path} (${file.change}${file.previousPath ? `, was ${file.previousPath}` : ''}, +${file.additions} -${file.deletions})${file.summary ? `: ${file.summary}` : ''}`);
		}
		if (listed.length < source.files.length) {
			lines.push(`[${source.files.length - listed.length} more files not listed]`);
		}
		lines.push('', 'Diffs (cut to fit):', '', patchBlocks(source.files, OVERVIEW_PATCH_CHARS, OVERVIEW_PATCH_CHARS_PER_FILE));
	} else {
		const scope = prVizScopeFiles(chain).map(path => known.get(path)).filter((file): file is IPrSummaryFile & { summary?: string } => !!file);
		const files = scope.length ? scope : source.files;
		lines.push(scope.length ? 'Its changed files and their diffs:' : 'No changed file is recorded for it; these are the pull request\'s diffs (cut to fit):', '');
		lines.push(patchBlocks(files, scope.length ? SCOPED_PATCH_CHARS : OVERVIEW_PATCH_CHARS, scope.length ? SCOPED_PATCH_CHARS_PER_FILE : OVERVIEW_PATCH_CHARS_PER_FILE));
	}
	return lines.join('\n');
}

/** The diffs of `files`, each cut to an even share of `budget`; files past the budget are named only. */
function patchBlocks(files: readonly (IPrSummaryFile & { readonly summary?: string })[], budget: number, perFileMax: number): string {
	const perFile = Math.max(400, Math.min(perFileMax, Math.floor(budget / Math.max(1, files.length))));
	const blocks: string[] = [];
	let used = 0;
	let skipped = 0;
	for (const file of files) {
		if (used >= budget) {
			skipped++;
			continue;
		}
		const head = `### ${file.path} (${file.change}, +${file.additions} -${file.deletions})${file.summary ? ` ${file.summary}` : ''}`;
		const body = file.patch ? clip(file.patch, perFile) : '[no text diff: binary or too large]';
		used += body.length;
		blocks.push(`${head}\n${body}`);
	}
	if (skipped) {
		blocks.push(`[${skipped} more files: diffs left out]`);
	}
	return blocks.join('\n\n');
}

/** The question the review chat is asked about a node. */
export function buildPrVizQuestion(node: IPrVizNode, chain: readonly IPrVizNode[]): string {
	const inside = chain.length ? ` (in ${chain.map(ancestor => ancestor.label).join(' > ')})` : '';
	const where = node.path ? ` at ${node.path}${node.line ? `:${node.line}` : ''}` : '';
	const files = node.files.length ? ` Files: ${node.files.slice(0, 12).join(', ')}${node.files.length > 12 ? `, and ${node.files.length - 12} more` : ''}.` : '';
	return `Explain "${node.label}" (${node.kind})${inside}${where} in this pull request: what changed in it, why, what depends on it, and what I should check when reviewing it.${files}`;
}

//#endregion

//#region Parser

function text(value: unknown, max: number): string {
	if (typeof value !== 'string') {
		return '';
	}
	const clean = value.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}\u2026` : clean;
}

/** A node id as a cache key segment. */
export function prVizNodeId(value: unknown): string {
	const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
	return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

function coerceKind(value: unknown, level: PrVizLevel): PrVizNodeKind {
	const raw = typeof value === 'string' ? value.toLowerCase().trim().replace(/[\s_]+/g, '-') : '';
	if ((PR_VIZ_KINDS as readonly string[]).includes(raw)) {
		return raw as PrVizNodeKind;
	}
	switch (raw) {
		case 'component': case 'package': case 'library': case 'layer': return 'module';
		case 'api': case 'backend': case 'server': case 'worker': return 'service';
		case 'frontend': case 'view': case 'page': return 'ui';
		case 'database': case 'store': case 'storage': case 'model': return 'data';
		case 'tests': return 'test';
		case 'dependency': case 'third-party': return 'external';
		case 'struct': case 'enum': return 'type';
		case 'property': case 'variable': case 'constant': return 'field';
		case 'constructor': return 'method';
		case 'branch': case 'if': case 'loop': return 'condition';
		case 'dataflow': case 'data': case 'value': return level === 4 ? 'data-flow' : 'data';
		case 'step': case 'invocation': return 'call';
	}
	return DEFAULT_KIND[level];
}

function coerceChange(value: unknown, hasFiles: boolean): PrVizChange {
	const raw = typeof value === 'string' ? value.toLowerCase().trim() : '';
	switch (raw) {
		case 'added': case 'add': case 'new': case 'created': return 'added';
		case 'modified': case 'modify': case 'changed': case 'updated': case 'renamed': return 'modified';
		case 'removed': case 'remove': case 'deleted': case 'delete': return 'removed';
		case 'unchanged': case 'none': case 'context': return 'unchanged';
	}
	return hasFiles ? 'modified' : 'unchanged';
}

function coerceEdgeKind(value: unknown): PrVizEdgeKind {
	const raw = typeof value === 'string' ? value.toLowerCase().trim() : '';
	switch (raw) {
		case 'calls': case 'call': case 'invokes': return 'calls';
		case 'depends': case 'uses': case 'imports': case 'dependency': return 'depends';
		case 'data': case 'data-flow': case 'dataflow': case 'reads': case 'writes': return 'data';
		case 'extends': case 'implements': case 'inherits': return 'extends';
	}
	return 'other';
}

function count(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

/**
 * The model's answer as the graph of `level`; undefined when it is not the JSON asked for or
 * names no node. Tolerant: text around the JSON is ignored, unknown enum values are coerced,
 * paths outside `knownPaths` and edges to unknown nodes are dropped, counts are capped.
 */
export function parsePrVizGraph(raw: string | undefined, level: PrVizLevel, knownPaths: readonly string[]): IPrVizGraph | undefined {
	if (!raw) {
		return undefined;
	}
	const start = raw.indexOf('{');
	const end = raw.lastIndexOf('}');
	if (start < 0 || end <= start) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.slice(start, end + 1));
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return undefined;
	}
	const record = parsed as { explanation?: unknown; nodes?: unknown; edges?: unknown };
	const known = new Set(knownPaths);
	/** What the model called a node -> the id it got. */
	const ids = new Map<string, string>();
	const taken = new Set<string>();
	const drafts: { node: Omit<IPrVizNode, 'order'>; order: number; index: number }[] = [];

	for (const entry of Array.isArray(record.nodes) ? record.nodes : []) {
		if (drafts.length >= NODE_CAP[level]) {
			break;
		}
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const item = entry as Record<string, unknown>;
		const label = text(item.label ?? item.name, 60);
		const id = prVizNodeId(item.id) || prVizNodeId(label);
		if (!label || !id || taken.has(id)) {
			continue;
		}
		taken.add(id);
		for (const alias of [item.id, item.label, item.name]) {
			if ((typeof alias === 'string' || typeof alias === 'number') && !ids.has(String(alias))) {
				ids.set(String(alias), id);
			}
		}
		const path = typeof item.path === 'string' && known.has(item.path) ? item.path : undefined;
		const files: string[] = [];
		for (const file of Array.isArray(item.files) ? item.files : []) {
			if (typeof file === 'string' && known.has(file) && !files.includes(file)) {
				files.push(file);
			}
		}
		if (path && !files.includes(path)) {
			files.unshift(path);
		}
		const kind = coerceKind(item.kind ?? item.type, level);
		const line = count(item.line);
		const responsibilities: string[] = [];
		for (const value of Array.isArray(item.responsibilities) ? item.responsibilities : []) {
			const phrase = text(value, 160);
			if (phrase && responsibilities.length < 6) {
				responsibilities.push(phrase);
			}
		}
		const order = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : Number.MAX_SAFE_INTEGER;
		drafts.push({
			index: drafts.length,
			order,
			node: {
				id,
				label,
				kind,
				summary: text(item.summary ?? item.description, 220).replace(/\.$/, ''),
				change: coerceChange(item.change, files.length > 0),
				files,
				path,
				line: path && line ? line : undefined,
				additions: count(item.additions),
				deletions: count(item.deletions),
				responsibilities,
				expandable: level < PR_VIZ_MAX_LEVEL && item.expandable !== false && kind !== 'external' && kind !== 'field',
			},
		});
	}
	if (!drafts.length) {
		return undefined;
	}
	drafts.sort((a, b) => a.order - b.order || a.index - b.index);
	const nodes: IPrVizNode[] = drafts.map((draft, order) => ({ ...draft.node, order }));

	const edges: IPrVizEdge[] = [];
	const seen = new Set<string>();
	for (const entry of Array.isArray(record.edges) ? record.edges : []) {
		if (edges.length >= EDGE_CAP) {
			break;
		}
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const item = entry as Record<string, unknown>;
		const from = resolveId(item.from ?? item.source, ids, taken);
		const to = resolveId(item.to ?? item.target, ids, taken);
		if (!from || !to || from === to || seen.has(`${from}>${to}`)) {
			continue;
		}
		seen.add(`${from}>${to}`);
		edges.push({ from, to, label: text(item.label, 28) || undefined, kind: coerceEdgeKind(item.kind ?? item.label) });
	}
	return { level, explanation: text(record.explanation, 900), nodes, edges };
}

function resolveId(value: unknown, ids: ReadonlyMap<string, string>, taken: ReadonlySet<string>): string | undefined {
	if (typeof value !== 'string' && typeof value !== 'number') {
		return undefined;
	}
	const direct = ids.get(String(value));
	if (direct) {
		return direct;
	}
	const id = prVizNodeId(value);
	return taken.has(id) ? id : undefined;
}

/** A node's added and deleted lines: the model's, else the sum over its files (levels 1 and 2, where a node is whole files). */
export function prVizNodeStats(node: IPrVizNode, level: PrVizLevel, files: readonly IPrSummaryFile[]): { additions: number; deletions: number } | undefined {
	if (node.additions !== undefined || node.deletions !== undefined) {
		return { additions: node.additions ?? 0, deletions: node.deletions ?? 0 };
	}
	if (level > 2 || !node.files.length) {
		return undefined;
	}
	const mine = new Set(node.files);
	let additions = 0;
	let deletions = 0;
	for (const file of files) {
		if (mine.has(file.path)) {
			additions += file.additions;
			deletions += file.deletions;
		}
	}
	return { additions, deletions };
}

//#endregion

//#region Layout

export interface IPrVizLayoutOptions {
	readonly nodeWidth: number;
	readonly nodeHeight: number;
	/** Between two layers (columns). */
	readonly layerGap: number;
	/** Between two nodes of a layer. */
	readonly nodeGap: number;
}

export const PR_VIZ_LAYOUT: IPrVizLayoutOptions = { nodeWidth: 232, nodeHeight: 88, layerGap: 104, nodeGap: 28 };

export interface IPrVizPoint {
	readonly x: number;
	readonly y: number;
}

export interface IPrVizRect {
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	/** Its column, from 0. */
	readonly layer: number;
	/** Its place in the column, from 0. */
	readonly row: number;
}

export interface IPrVizEdgeRoute {
	readonly from: string;
	readonly to: string;
	/** A cubic curve: start, two control points, end (where the arrowhead is). */
	readonly points: readonly [IPrVizPoint, IPrVizPoint, IPrVizPoint, IPrVizPoint];
	/** It runs against the layers (a cycle's closing edge, or two nodes of one layer). */
	readonly back: boolean;
}

export interface IPrVizLayout {
	readonly nodes: readonly IPrVizRect[];
	readonly edges: readonly IPrVizEdgeRoute[];
	readonly width: number;
	readonly height: number;
}

const BARYCENTER_PASSES = 4;

/**
 * A left-to-right layered layout. A node's layer is its longest path from a source (the edges
 * that close a cycle are set aside first); within a layer nodes are ordered by the mean position
 * of their neighbours, swept forth and back. Deterministic: the same input gives the same output.
 */
export function layoutPrVizGraph(nodeIds: readonly string[], edges: readonly { readonly from: string; readonly to: string }[], options: IPrVizLayoutOptions = PR_VIZ_LAYOUT): IPrVizLayout {
	const ids = [...new Set(nodeIds)];
	const index = new Map(ids.map((id, i) => [id, i]));
	const usable = edges.filter(edge => edge.from !== edge.to && index.has(edge.from) && index.has(edge.to));

	// Edges that close a cycle, found depth first in the nodes' given order.
	const out = new Map<string, string[]>(ids.map(id => [id, []]));
	for (const edge of usable) {
		const targets = out.get(edge.from)!;
		if (!targets.includes(edge.to)) {
			targets.push(edge.to);
		}
	}
	const backward = new Set<string>();
	const state = new Map<string, 1 | 2>();
	for (const root of ids) {
		if (state.has(root)) {
			continue;
		}
		const stack: { id: string; next: number }[] = [{ id: root, next: 0 }];
		state.set(root, 1);
		while (stack.length) {
			const top = stack[stack.length - 1];
			const targets = out.get(top.id)!;
			if (top.next >= targets.length) {
				state.set(top.id, 2);
				stack.pop();
				continue;
			}
			const target = targets[top.next++];
			const seen = state.get(target);
			if (seen === 1) {
				backward.add(`${top.id}>${target}`);
			} else if (!seen) {
				state.set(target, 1);
				stack.push({ id: target, next: 0 });
			}
		}
	}

	// Longest path layering over what is left (acyclic).
	const preds = new Map<string, string[]>(ids.map(id => [id, []]));
	const succs = new Map<string, string[]>(ids.map(id => [id, []]));
	for (const [from, targets] of out) {
		for (const to of targets) {
			if (!backward.has(`${from}>${to}`)) {
				succs.get(from)!.push(to);
				preds.get(to)!.push(from);
			}
		}
	}
	const layer = new Map<string, number>();
	const pending = new Map(ids.map(id => [id, preds.get(id)!.length]));
	const queue = ids.filter(id => pending.get(id) === 0);
	for (const id of queue) {
		layer.set(id, 0);
	}
	for (let head = 0; head < queue.length; head++) {
		const id = queue[head];
		for (const to of succs.get(id)!) {
			layer.set(to, Math.max(layer.get(to) ?? 0, layer.get(id)! + 1));
			const left = pending.get(to)! - 1;
			pending.set(to, left);
			if (left === 0) {
				queue.push(to);
			}
		}
	}

	const layers: string[][] = [];
	for (const id of ids) {
		const at = layer.get(id) ?? 0;
		(layers[at] ??= []).push(id);
	}
	for (let i = 0; i < layers.length; i++) {
		layers[i] ??= [];
	}

	// Order within layers: barycenter sweeps, ties keep the order they had.
	const position = new Map<string, number>();
	const place = () => layers.forEach(column => column.forEach((id, row) => position.set(id, row)));
	place();
	const sweep = (column: string[], neighbours: Map<string, string[]>) => {
		const weight = new Map<string, number>();
		for (const id of column) {
			const around = neighbours.get(id)!;
			weight.set(id, around.length ? around.reduce((sum, other) => sum + position.get(other)!, 0) / around.length : position.get(id)!);
		}
		column.sort((a, b) => weight.get(a)! - weight.get(b)! || position.get(a)! - position.get(b)!);
		column.forEach((id, row) => position.set(id, row));
	};
	for (let pass = 0; pass < BARYCENTER_PASSES; pass++) {
		if (pass % 2 === 0) {
			for (let i = 1; i < layers.length; i++) {
				sweep(layers[i], preds);
			}
		} else {
			for (let i = layers.length - 2; i >= 0; i--) {
				sweep(layers[i], succs);
			}
		}
	}

	const { nodeWidth, nodeHeight, layerGap, nodeGap } = options;
	const columnHeight = (rows: number) => rows ? rows * nodeHeight + (rows - 1) * nodeGap : 0;
	const height = Math.max(0, ...layers.map(column => columnHeight(column.length)));
	const width = layers.length ? layers.length * nodeWidth + (layers.length - 1) * layerGap : 0;
	const rects = new Map<string, IPrVizRect>();
	layers.forEach((column, at) => {
		const top = (height - columnHeight(column.length)) / 2;
		column.forEach((id, row) => rects.set(id, {
			id,
			x: at * (nodeWidth + layerGap),
			y: Math.round(top + row * (nodeHeight + nodeGap)),
			width: nodeWidth,
			height: nodeHeight,
			layer: at,
			row,
		}));
	});

	const routes: IPrVizEdgeRoute[] = [];
	const routed = new Set<string>();
	for (const edge of usable) {
		const key = `${edge.from}>${edge.to}`;
		if (routed.has(key)) {
			continue;
		}
		routed.add(key);
		const a = rects.get(edge.from)!;
		const b = rects.get(edge.to)!;
		if (b.layer > a.layer) {
			const start = { x: a.x + a.width, y: a.y + a.height / 2 };
			const end = { x: b.x, y: b.y + b.height / 2 };
			const reach = Math.max(36, (end.x - start.x) / 2);
			routes.push({ from: edge.from, to: edge.to, back: false, points: [start, { x: start.x + reach, y: start.y }, { x: end.x - reach, y: end.y }, end] });
		} else {
			// Against the flow: under the cards, from one bottom edge to the other.
			const start = { x: a.x + a.width * 0.4, y: a.y + a.height };
			const end = { x: b.x + b.width * 0.6, y: b.y + b.height };
			const drop = Math.max(start.y, end.y) + nodeGap * 0.5 + Math.min(80, Math.abs(start.x - end.x) * 0.12 + 16);
			routes.push({ from: edge.from, to: edge.to, back: true, points: [start, { x: start.x, y: drop }, { x: end.x, y: drop }, end] });
		}
	}
	return { nodes: ids.map(id => rects.get(id)!), edges: routes, width, height };
}

/** An edge's curve as an SVG path. */
export function prVizEdgePath(points: IPrVizEdgeRoute['points']): string {
	const [a, b, c, d] = points.map(point => `${Math.round(point.x * 10) / 10} ${Math.round(point.y * 10) / 10}`);
	return `M ${a} C ${b}, ${c}, ${d}`;
}

/** The middle of an edge's curve: where its label sits. */
export function prVizEdgeMiddle(points: IPrVizEdgeRoute['points']): IPrVizPoint {
	const [a, b, c, d] = points;
	return { x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8, y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8 };
}

//#endregion
