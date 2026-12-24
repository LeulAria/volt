/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { checkProps, checkTree, IUiNode, IUiNodeMeta, IUiTreeResult, MAX_UI_LOG_LINES, MAX_UI_NODES, UiActivityState, uiComponent, UiStepState } from './agentUiComponents.js';

/**
 * Agent UI state: a surface is one interface an agent showed in a chat, a tree of components kept
 * as a flat map by id so an update touches only the nodes it names. Everything here is a pure
 * function from a surface to the next one plus what changed, which is what the window redraws.
 *
 * Two things in a surface are never the agent's to write: `values` (what the user picked, typed
 * or decided) and `events` (what the user did, waiting to be read by the agent). An approval is
 * decided only by `recordUiEvent`, which the window calls from a real click.
 */

export interface IUiValue {
	readonly value: unknown;
	/** The event that set it (`approve`, `select`, `toggle`, `submit`...). */
	readonly event: string;
	readonly at: number;
}

export interface IUiEvent {
	/** Counts up within the surface; an event is delivered to the agent once. */
	readonly seq: number;
	readonly surface: string;
	readonly node: string;
	readonly component: string;
	readonly event: string;
	readonly value?: unknown;
	/** What the user did, in words. */
	readonly label: string;
	readonly at: number;
}

export interface IUiSurface {
	readonly id: string;
	readonly chatId: string;
	readonly title: string;
	readonly root: string;
	readonly nodes: Readonly<Record<string, IUiNode>>;
	readonly values: Readonly<Record<string, IUiValue>>;
	/** Not yet read by the agent. */
	readonly events: readonly IUiEvent[];
	readonly seq: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	/** The agent took it down; the reply no longer shows it. */
	readonly removed?: boolean;
}

/** What an update changed, for the window to redraw only that. */
export interface IUiChange {
	readonly surface: string;
	/** Nodes whose props, meta or value changed. */
	readonly nodes: ReadonlySet<string>;
	/** Nodes whose list of children changed. */
	readonly structure: ReadonlySet<string>;
	/** Log lines added at the end of a node (it need not redraw the rest). */
	readonly appended: ReadonlyMap<string, number>;
	/** The root was replaced or the surface removed: draw it again from the top. */
	readonly all?: boolean;
}

interface IMutableChange {
	surface: string;
	nodes: Set<string>;
	structure: Set<string>;
	appended: Map<string, number>;
	all?: boolean;
}

function emptyChange(surface: string): IMutableChange {
	return { surface, nodes: new Set(), structure: new Set(), appended: new Map() };
}

const LIVE_STATES: ReadonlySet<string> = new Set<UiActivityState>(['queued', 'preparing', 'running']);
const TERMINAL_STATES: ReadonlySet<string> = new Set<UiActivityState>(['completed', 'failed', 'cancelled']);

export function isLiveUiState(state: unknown): boolean {
	return typeof state === 'string' && LIVE_STATES.has(state);
}

export function isTerminalUiState(state: unknown): boolean {
	return typeof state === 'string' && TERMINAL_STATES.has(state);
}

export function activityState(node: Pick<IUiNode, 'props'>): UiActivityState {
	return (node.props.state as UiActivityState | undefined) ?? 'running';
}

//#region Activities

/** The stage an activity is on, from 0; -1 when it names none. */
function currentStep(node: Pick<IUiNode, 'props'>): number {
	const steps = node.props.steps as readonly unknown[] | undefined;
	if (!steps?.length) {
		return -1;
	}
	const current = typeof node.props.current === 'number' ? Math.round(node.props.current) - 1 : 0;
	return Math.min(steps.length - 1, Math.max(0, current));
}

/**
 * What Volt records about an activity as it moves: when it went live and ended, and how long each
 * stage took. An agent's update clears a pending user request and the stalled mark.
 */
function activityMeta(previous: IUiNode | undefined, next: IUiNode, now: number): IUiNodeMeta {
	const state = activityState(next);
	const before = previous ? activityState(previous) : undefined;
	const old = previous?.meta ?? {};
	// A retry starts the clock again.
	const restarted = !!before && isTerminalUiState(before) && !isTerminalUiState(state);
	let startedAt = restarted ? undefined : old.startedAt;
	if (startedAt === undefined && state !== 'queued') {
		startedAt = now;
	}
	const endedAt = isTerminalUiState(state) ? (isTerminalUiState(before) ? old.endedAt ?? now : now) : undefined;
	const stepCount = (next.props.steps as readonly unknown[] | undefined)?.length ?? 0;
	const step = currentStep(next);
	const oldStep = previous ? currentStep(previous) : -1;
	let took = restarted ? undefined : old.took;
	let stepAt = restarted ? undefined : old.stepAt;
	if (stepCount) {
		const moved = !previous || step !== oldStep || restarted;
		const ended = endedAt !== undefined && old.endedAt === undefined;
		if ((moved || ended) && previous && oldStep >= 0 && old.stepAt !== undefined && !restarted && !isTerminalUiState(before)) {
			const times: (number | null)[] = Array.from({ length: stepCount }, (_, index) => took?.[index] ?? null);
			if (oldStep < stepCount) {
				times[oldStep] = (times[oldStep] ?? 0) + Math.max(0, now - old.stepAt);
			}
			took = times;
		}
		if (moved || stepAt === undefined) {
			stepAt = now;
		}
	} else {
		took = undefined;
		stepAt = undefined;
	}
	const stateChanged = before !== undefined && before !== state;
	return {
		...(startedAt !== undefined ? { startedAt } : {}),
		...(endedAt !== undefined ? { endedAt } : {}),
		...(stepAt !== undefined ? { stepAt } : {}),
		...(took ? { took } : {}),
		// "Cancelling" stays up until the agent moves the state.
		...(old.requested && !stateChanged && !restarted ? { requested: old.requested } : {}),
		...(old.dropped ? { dropped: old.dropped } : {}),
	};
}

function withMeta(previous: IUiNode | undefined, next: IUiNode, now: number): IUiNode {
	if (next.type === 'activity') {
		return { ...next, meta: activityMeta(previous, next, now) };
	}
	return previous?.meta?.dropped ? { ...next, meta: { dropped: previous.meta.dropped } } : next;
}

export interface IUiStepView {
	readonly label: string;
	readonly state: UiStepState;
	readonly detail?: string;
	/** As the agent wrote it, or the time Volt measured. */
	readonly duration?: string;
}

export function uiDuration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return `${minutes}m ${seconds % 60}s`;
	}
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * The stages of an `activity` or a `steps` list as drawn: each one's own `state`, else what
 * `current` and the activity's state imply (earlier ones done, the current one running, or failed
 * with the activity).
 */
export function uiStepViews(node: Pick<IUiNode, 'type' | 'props' | 'meta'>): readonly IUiStepView[] {
	const items = (node.type === 'activity' ? node.props.steps : node.props.items) as readonly { label: string; state?: UiStepState; detail?: string; duration?: string }[] | undefined;
	if (!items?.length) {
		return [];
	}
	const isActivity = node.type === 'activity';
	const state = isActivity ? activityState(node) : undefined;
	const hasCurrent = isActivity || typeof node.props.current === 'number';
	const current = isActivity ? currentStep(node) : typeof node.props.current === 'number' ? Math.round(node.props.current) - 1 : -1;
	return items.map((item, index) => {
		let implied: UiStepState = 'pending';
		if (hasCurrent) {
			if (state === 'completed' || index < current) {
				implied = 'done';
			} else if (index === current) {
				implied = state === 'failed' ? 'failed' : state === 'cancelled' ? 'skipped' : state === 'queued' ? 'pending' : 'running';
			} else if (state === 'cancelled' || state === 'failed') {
				implied = 'skipped';
			}
		}
		const took = node.meta?.took?.[index];
		const duration = item.duration ?? (typeof took === 'number' && took >= 1000 ? uiDuration(took) : undefined);
		return { label: item.label, state: item.state ?? implied, ...(item.detail ? { detail: item.detail } : {}), ...(duration ? { duration } : {}) };
	});
}

//#endregion

//#region Rendering and updating

function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
}

/** A surface id from what the agent asked for (or its title), not yet used in the chat. */
export function freeSurfaceId(wanted: string | undefined, title: string, taken: ReadonlySet<string>): string {
	const base = slug(wanted ?? '') || slug(title) || 'ui';
	if (!taken.has(base)) {
		return base;
	}
	for (let n = 2; ; n++) {
		if (!taken.has(`${base}-${n}`)) {
			return `${base}-${n}`;
		}
	}
}

export function createUiSurface(chatId: string, id: string, title: string, tree: IUiTreeResult, now: number): IUiSurface {
	const nodes: Record<string, IUiNode> = {};
	for (const node of tree.nodes) {
		nodes[node.id] = withMeta(undefined, node, now);
	}
	return { id, chatId, title, root: tree.root, nodes, values: {}, events: [], seq: 0, createdAt: now, updatedAt: now };
}

function parentOf(surface: IUiSurface, id: string): IUiNode | undefined {
	for (const node of Object.values(surface.nodes)) {
		if (node.children?.includes(id)) {
			return node;
		}
	}
	return undefined;
}

function subtree(nodes: Readonly<Record<string, IUiNode>>, id: string, out: string[] = []): string[] {
	const node = nodes[id];
	if (node) {
		out.push(id);
		for (const child of node.children ?? []) {
			subtree(nodes, child, out);
		}
	}
	return out;
}

function appendLines(node: IUiNode, added: readonly string[]): IUiNode {
	const lines = [...(node.props.lines as readonly string[] | undefined ?? []), ...added];
	const over = Math.max(0, lines.length - MAX_UI_LOG_LINES);
	return {
		...node,
		props: { ...node.props, lines: over ? lines.slice(over) : lines },
		...(over || node.meta ? { meta: { ...node.meta, ...(over ? { dropped: (node.meta?.dropped ?? 0) + over } : {}) } } : {}),
	};
}

/** Log text as lines: a string is split, a list is flattened. */
export function logLines(value: unknown): string[] | undefined {
	const parts = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number').map(String) : undefined;
	if (!parts) {
		return undefined;
	}
	const lines: string[] = [];
	for (const part of parts) {
		for (const line of part.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')) {
			// Colour codes and other terminal escapes are not drawn.
			lines.push(line.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 2000));
		}
	}
	// Kept whole here: the node drops what is over its cap and counts it.
	return lines.slice(-MAX_UI_LOG_LINES * 4);
}

export interface IUiApplied {
	readonly surface: IUiSurface;
	readonly change: IUiChange;
	readonly ignored: readonly string[];
}

/**
 * Applies the agent's updates to a surface, all or none. Each op names a node by `id`:
 * - `set` (the default): merges props; `null` removes one.
 * - `log`: appends `lines` to a `log` or an `activity`.
 * - `append`: adds `children` to a container, before the child `before` when given.
 * - `replace`: puts `node` in its place.
 * - `remove`: takes it and its children out (the root: the whole surface).
 */
export function applyUiOps(surface: IUiSurface, ops: readonly unknown[], now: number): IUiApplied | { readonly error: string } {
	const nodes: Record<string, IUiNode> = { ...surface.nodes };
	const values: Record<string, IUiValue> = { ...surface.values };
	const change = emptyChange(surface.id);
	const ignored: string[] = [];
	let root = surface.root;
	let removed = surface.removed;

	const drop = (id: string) => {
		for (const gone of subtree(nodes, id)) {
			delete nodes[gone];
			delete values[gone];
		}
	};

	for (let i = 0; i < ops.length; i++) {
		const at = `ops[${i}]`;
		const raw = ops[i];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
			return { error: `${at}: expected an object like { "id": "deploy", "state": "completed" }` };
		}
		const op = raw as Record<string, unknown>;
		const id = typeof op.id === 'string' ? op.id : typeof op.id === 'number' ? String(op.id) : '';
		const node = nodes[id];
		if (!node) {
			return { error: `${at}.id: ${id ? `no component "${id}" in surface "${surface.id}"` : 'is required'}. Ids: ${Object.keys(nodes).slice(0, 40).join(', ')}` };
		}
		const component = uiComponent(node.type);
		const kind = typeof op.op === 'string' ? op.op.toLowerCase() : op.node !== undefined ? 'replace' : op.children !== undefined ? 'append' : 'set';
		switch (kind) {
			case 'set':
			case 'update': {
				if (!component) {
					return { error: `${at}: "${id}" is a component this Volt cannot change` };
				}
				const given: Record<string, unknown> = { ...(op.props && typeof op.props === 'object' && !Array.isArray(op.props) ? op.props as Record<string, unknown> : {}) };
				for (const [key, value] of Object.entries(op)) {
					if (key !== 'op' && key !== 'id' && key !== 'props' && key !== 'surface' && key !== 'log') {
						given[key] = value;
					}
				}
				const checked = checkProps(component, given, at, true, ignored);
				if ('error' in checked) {
					return checked;
				}
				const props: Record<string, unknown> = { ...node.props, ...checked.props };
				for (const key of checked.removed) {
					delete props[key];
				}
				let next = withMeta(node, { ...node, props }, now);
				// `log` beside props: lines to append in the same op.
				const lines = op.log !== undefined ? logLines(op.log) : undefined;
				if (lines?.length && (node.type === 'log' || node.type === 'activity')) {
					next = appendLines(next, lines);
					change.appended.set(id, (change.appended.get(id) ?? 0) + lines.length);
				}
				nodes[id] = next;
				change.nodes.add(id);
				break;
			}
			case 'log': {
				if (node.type !== 'log' && node.type !== 'activity') {
					return { error: `${at}: "${id}" is a ${node.type}; only log and activity take lines` };
				}
				const lines = logLines(op.lines ?? op.log ?? op.text);
				if (!lines) {
					return { error: `${at}.lines: expected text or a list of lines` };
				}
				if (lines.length) {
					nodes[id] = appendLines(node, lines);
					change.appended.set(id, (change.appended.get(id) ?? 0) + lines.length);
				}
				break;
			}
			case 'append':
			case 'add': {
				if (!component?.children) {
					return { error: `${at}: "${id}" is a ${node.type}, which takes no children` };
				}
				const given = Array.isArray(op.children) ? op.children : op.children !== undefined ? [op.children] : op.node !== undefined ? [op.node] : undefined;
				if (!given?.length) {
					return { error: `${at}.children: expected the components to add` };
				}
				const children = [...(nodes[id].children ?? [])];
				const before = typeof op.before === 'string' ? children.indexOf(op.before) : -1;
				const added: string[] = [];
				for (let c = 0; c < given.length; c++) {
					const tree = checkTree(given[c], new Set(Object.keys(nodes)), MAX_UI_NODES - Object.keys(nodes).length, `${at}.children[${c}]`, 2);
					if ('error' in tree) {
						return tree;
					}
					ignored.push(...tree.ignored);
					for (const child of tree.nodes) {
						nodes[child.id] = withMeta(undefined, child, now);
					}
					added.push(tree.root);
				}
				children.splice(before >= 0 ? before : children.length, 0, ...added);
				nodes[id] = { ...nodes[id], children };
				change.structure.add(id);
				break;
			}
			case 'replace': {
				const parent = parentOf({ ...surface, nodes }, id);
				const taken = new Set(Object.keys(nodes));
				for (const gone of subtree(nodes, id)) {
					taken.delete(gone);
				}
				const input = op.node && typeof op.node === 'object' && !Array.isArray(op.node) ? { id, ...(op.node as Record<string, unknown>) } : op.node;
				const tree = checkTree(input, taken, MAX_UI_NODES - taken.size, `${at}.node`, 1);
				if ('error' in tree) {
					return tree;
				}
				ignored.push(...tree.ignored);
				const kept = tree.root === id && tree.nodes[0].type === node.type ? node : undefined;
				drop(id);
				for (const child of tree.nodes) {
					nodes[child.id] = withMeta(child.id === id ? kept : undefined, child, now);
				}
				if (parent) {
					nodes[parent.id] = { ...nodes[parent.id], children: (nodes[parent.id].children ?? []).map(child => child === id ? tree.root : child) };
					change.structure.add(parent.id);
					change.nodes.add(tree.root);
				} else {
					root = tree.root;
					change.all = true;
				}
				break;
			}
			case 'remove':
			case 'delete': {
				const parent = parentOf({ ...surface, nodes }, id);
				if (!parent) {
					removed = true;
					change.all = true;
					break;
				}
				drop(id);
				nodes[parent.id] = { ...nodes[parent.id], children: (nodes[parent.id].children ?? []).filter(child => child !== id) };
				change.structure.add(parent.id);
				break;
			}
			default:
				return { error: `${at}.op: "${kind}" is not an op. Ops: set, log, append, replace, remove` };
		}
	}
	return {
		surface: { ...surface, root, nodes, values, updatedAt: now, ...(removed ? { removed } : {}) },
		change,
		ignored,
	};
}

/** The surface with a new tree in place of its root (ui_render on an id it already has). What the user decided in the old one goes with it. */
export function replaceUiSurface(surface: IUiSurface, title: string, tree: IUiTreeResult, now: number): IUiSurface {
	const next = createUiSurface(surface.chatId, surface.id, title, tree, now);
	const nodes: Record<string, IUiNode> = {};
	for (const node of tree.nodes) {
		const old = surface.nodes[node.id];
		nodes[node.id] = old && old.type === node.type ? withMeta(old, node, now) : next.nodes[node.id];
	}
	return { ...next, nodes, seq: surface.seq, events: surface.events, createdAt: surface.createdAt };
}

//#endregion

//#region What the user did

function quoted(text: unknown): string {
	return `"${String(text ?? '').slice(0, 80)}"`;
}

/**
 * Records something the user did to a component and queues it for the agent. Refuses what the
 * component does not offer in its present state: a decided approval cannot be decided again, a
 * busy button cannot be pressed twice, a pick must be one of the options.
 */
export function recordUiEvent(surface: IUiSurface, nodeId: string, event: string, value: unknown, now: number): { readonly surface: IUiSurface; readonly change: IUiChange; readonly event: IUiEvent } | { readonly error: string } {
	const node = surface.nodes[nodeId];
	const component = node ? uiComponent(node.type) : undefined;
	if (!node || !component || surface.removed) {
		return { error: 'This is no longer shown.' };
	}
	if (!component.events?.[event]) {
		return { error: `${node.type} has no ${event}.` };
	}
	const props = node.props;
	const nodes: Record<string, IUiNode> = { ...surface.nodes };
	let stored: unknown = value;
	let keep = true;
	let label: string;
	switch (node.type) {
		case 'button':
			if (props.disabled || props.state === 'busy' || props.href) {
				return { error: 'This button cannot be pressed now.' };
			}
			nodes[nodeId] = { ...node, props: { ...props, state: 'busy' } };
			stored = props.action ?? nodeId;
			keep = false;
			label = `pressed ${quoted(props.label)}`;
			break;
		case 'approval': {
			if (surface.values[nodeId]) {
				return { error: 'This was already decided.' };
			}
			if (props.state === 'withdrawn') {
				return { error: 'This question was withdrawn.' };
			}
			if (event === 'approve' && typeof props.require_text === 'string' && props.require_text) {
				const typed = value && typeof value === 'object' ? (value as { text?: unknown }).text : undefined;
				if (typeof typed !== 'string' || typed.trim().toLowerCase() !== props.require_text.trim().toLowerCase()) {
					return { error: `Type ${quoted(props.require_text)} to approve.` };
				}
			}
			stored = event === 'approve' ? 'approved' : 'declined';
			label = `${event === 'approve' ? 'APPROVED' : 'DECLINED'} ${quoted(props.title)}`;
			break;
		}
		case 'choice': {
			const options = (props.options as readonly { id: string; label: string }[]).map(option => option.id);
			const picked = (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string' && options.includes(item));
			if (!picked.length || (!props.multiple && picked.length > 1)) {
				return { error: props.multiple ? 'Pick at least one option.' : 'Pick one option.' };
			}
			stored = [...new Set(picked)];
			const names = (props.options as readonly { id: string; label: string }[]).filter(option => picked.includes(option.id)).map(option => option.label);
			label = `picked ${names.map(quoted).join(', ')}${props.title ? ` for ${quoted(props.title)}` : ''}`;
			break;
		}
		case 'toggle':
			if (props.disabled) {
				return { error: 'This cannot be changed.' };
			}
			stored = value === true;
			label = `turned ${quoted(props.label)} ${stored ? 'on' : 'off'}`;
			break;
		case 'form': {
			if (event === 'cancel') {
				stored = undefined;
				keep = false;
				label = `cancelled ${quoted(props.title ?? 'the form')}`;
				break;
			}
			const given = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
			const out: Record<string, string | number | boolean> = {};
			for (const field of props.fields as readonly { id: string; label: string; kind: string; required?: boolean; min?: number; max?: number; options?: readonly { id: string }[] }[]) {
				const entry = given[field.id];
				if (field.kind === 'toggle') {
					out[field.id] = entry === true;
					continue;
				}
				if (entry === undefined || entry === null || entry === '') {
					if (field.required) {
						return { error: `${field.label} is required.` };
					}
					continue;
				}
				if (field.kind === 'number') {
					const n = typeof entry === 'number' ? entry : Number(String(entry).trim());
					if (!Number.isFinite(n) || (field.min !== undefined && n < field.min) || (field.max !== undefined && n > field.max)) {
						return { error: `${field.label} must be a number${field.min !== undefined ? ` from ${field.min}` : ''}${field.max !== undefined ? ` up to ${field.max}` : ''}.` };
					}
					out[field.id] = n;
				} else if (field.kind === 'select') {
					if (typeof entry !== 'string' || !field.options?.some(option => option.id === entry)) {
						return { error: `${field.label}: pick one of the options.` };
					}
					out[field.id] = entry;
				} else if (field.kind === 'time') {
					if (typeof entry !== 'string' || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(entry.trim())) {
						return { error: `${field.label} is a time like 09:30.` };
					}
					out[field.id] = entry.trim();
				} else {
					out[field.id] = String(entry).slice(0, 2000);
				}
			}
			stored = out;
			label = `submitted ${quoted(props.title ?? 'the form')}`;
			break;
		}
		case 'list': {
			const items = props.items as readonly { id?: string; title: string; done?: boolean; actions?: readonly { id: string; label: string }[] }[];
			const idOf = (index: number) => items[index].id ?? String(index + 1);
			if (event === 'select') {
				const all = items.map((_, index) => idOf(index));
				const picked = (Array.isArray(value) ? value : []).filter((item): item is string => typeof item === 'string' && all.includes(item));
				stored = [...new Set(picked)];
				label = picked.length ? `selected ${picked.length} of ${items.length}: ${items.filter((_, index) => picked.includes(idOf(index))).map(item => quoted(item.title)).join(', ')}` : 'confirmed with nothing selected';
				break;
			}
			const given = value && typeof value === 'object' ? value as { item?: unknown; action?: unknown } : {};
			const index = items.findIndex((_, at) => idOf(at) === given.item);
			const action = index >= 0 ? items[index].actions?.find(candidate => candidate.id === given.action) : undefined;
			if (!action || items[index].done) {
				return { error: 'This action is no longer offered.' };
			}
			stored = { item: idOf(index), action: action.id };
			keep = false;
			label = `pressed ${quoted(action.label)} on ${quoted(items[index].title)}`;
			break;
		}
		case 'table': {
			const rows = props.rows as readonly Record<string, unknown>[];
			const given = value && typeof value === 'object' ? value as { row?: unknown; action?: unknown } : {};
			const index = typeof given.row === 'number' ? given.row : -1;
			const action = (props.actions as readonly { id: string; label: string }[] | undefined)?.find(candidate => candidate.id === given.action);
			if (!action || !rows[index]) {
				return { error: 'This action is no longer offered.' };
			}
			stored = { action: action.id, row: index, ...(rows[index].id !== undefined ? { id: rows[index].id } : {}), values: rows[index] };
			keep = false;
			label = `pressed ${quoted(action.label)} on row ${index + 1}`;
			break;
		}
		case 'activity': {
			const state = activityState(node);
			const allowed = event === 'cancel' ? !!props.cancellable && !isTerminalUiState(state)
				: event === 'retry' ? !!props.retryable && (state === 'failed' || state === 'cancelled')
					: !!node.meta?.stalled;
			if (!allowed || node.meta?.requested === event) {
				return { error: 'This is not available now.' };
			}
			const { stalled: _stalled, ...meta } = node.meta ?? {};
			nodes[nodeId] = { ...node, meta: { ...meta, requested: event as 'cancel' | 'retry' | 'continue' } };
			stored = undefined;
			keep = false;
			label = `asked to ${event} ${quoted(props.title)}`;
			break;
		}
		default:
			return { error: `${node.type} takes no input.` };
	}
	const seq = surface.seq + 1;
	const recorded: IUiEvent = { seq, surface: surface.id, node: nodeId, component: node.type, event, ...(stored !== undefined ? { value: stored } : {}), label, at: now };
	const change = emptyChange(surface.id);
	change.nodes.add(nodeId);
	return {
		surface: {
			...surface,
			nodes,
			values: keep ? { ...surface.values, [nodeId]: { value: stored, event, at: now } } : surface.values,
			events: [...surface.events, recorded].slice(-100),
			seq,
			updatedAt: now,
		},
		change,
		event: recorded,
	};
}

/** The surface with its events handed to the agent. */
export function takeUiEvents(surface: IUiSurface): { readonly surface: IUiSurface; readonly events: readonly IUiEvent[] } {
	return surface.events.length ? { surface: { ...surface, events: [] }, events: surface.events } : { surface, events: [] };
}

/** What the agent reads for each thing the user did. */
export function formatUiEvents(events: readonly IUiEvent[]): string {
	return events.map(event => {
		const value = event.value === undefined ? '' : ` value=${JSON.stringify(event.value)}`;
		return `- The user ${event.label}. surface=${event.surface} id=${event.node} component=${event.component} event=${event.event}${value}`;
	}).join('\n');
}

//#endregion

//#region Turn end and restart

/**
 * The surface once its chat's turn is over (or Volt restarted with no turn running): activities
 * still live are marked stalled, so they stop animating and offer Continue. Ones the agent said
 * go on in the background are left alone.
 */
export function stallUiActivities(surface: IUiSurface): { readonly surface: IUiSurface; readonly change: IUiChange } | undefined {
	const change = emptyChange(surface.id);
	const nodes: Record<string, IUiNode> = { ...surface.nodes };
	for (const node of Object.values(surface.nodes)) {
		if (node.type === 'activity' && isLiveUiState(activityState(node)) && !node.props.background && !node.meta?.stalled) {
			nodes[node.id] = { ...node, meta: { ...node.meta, stalled: true } };
			change.nodes.add(node.id);
		} else if (node.type === 'button' && node.props.state === 'busy') {
			// Nobody is acting on the press any more.
			nodes[node.id] = { ...node, props: { ...node.props, state: 'idle' } };
			change.nodes.add(node.id);
		}
	}
	return change.nodes.size ? { surface: { ...surface, nodes }, change } : undefined;
}

/** Whether anything in the surface is still live (an activity running, a question open). */
export function hasLiveUi(surface: IUiSurface): boolean {
	return !surface.removed && Object.values(surface.nodes).some(node => node.type === 'activity' && isLiveUiState(activityState(node)) && !node.meta?.stalled);
}

/** What ui_read answers: every component with an id the agent may need, its state, and what the user set. */
export function describeUiSurface(surface: IUiSurface): string {
	const lines: string[] = [`surface ${surface.id} "${surface.title}"${surface.removed ? ' (removed)' : ''}`];
	const walk = (id: string, depth: number) => {
		const node = surface.nodes[id];
		if (!node) {
			return;
		}
		const facts: string[] = [];
		if (node.type === 'activity' || node.type === 'status') {
			facts.push(`state=${activityState(node)}`);
			if (node.meta?.stalled) {
				facts.push('stalled');
			}
			if (node.meta?.requested) {
				facts.push(`user asked to ${node.meta.requested}`);
			}
		}
		if (node.type === 'button' && node.props.state) {
			facts.push(`state=${node.props.state}`);
		}
		const value = surface.values[id];
		if (value) {
			facts.push(`user ${value.event}: ${JSON.stringify(value.value)}`);
		} else if (node.type === 'approval') {
			facts.push(node.props.state === 'withdrawn' ? 'withdrawn' : 'not decided');
		}
		const name = node.props.title ?? node.props.label ?? node.props.text;
		lines.push(`${'  '.repeat(depth)}- ${id} (${node.type})${typeof name === 'string' ? ` "${name.slice(0, 60)}"` : ''}${facts.length ? ` [${facts.join('; ')}]` : ''}`);
		for (const child of node.children ?? []) {
			walk(child, depth + 1);
		}
	};
	walk(surface.root, 0);
	if (surface.events.length) {
		lines.push('Not yet read:', formatUiEvents(surface.events));
	}
	return lines.join('\n');
}

//#endregion

//#region Stored surfaces

/** Log lines kept per node when a surface is stored. */
const STORED_LOG_LINES = 400;

/** A surface as stored: logs keep their tail. */
export function storedUiSurface(surface: IUiSurface): IUiSurface {
	let nodes: Record<string, IUiNode> | undefined;
	for (const node of Object.values(surface.nodes)) {
		const lines = node.props.lines as readonly string[] | undefined;
		if (lines && lines.length > STORED_LOG_LINES) {
			nodes ??= { ...surface.nodes };
			const over = lines.length - STORED_LOG_LINES;
			nodes[node.id] = { ...node, props: { ...node.props, lines: lines.slice(over) }, meta: { ...node.meta, dropped: (node.meta?.dropped ?? 0) + over } };
		}
	}
	return nodes ? { ...surface, nodes } : surface;
}

/**
 * A stored surface read back. Each node is checked again against today's registry, so props a
 * newer or older Volt wrote differently never reach the renderer unchecked; a node whose
 * component is gone is kept by type and drawn as a placeholder.
 */
export function parseUiSurface(value: unknown): IUiSurface | undefined {
	const raw = value as Partial<IUiSurface> | undefined;
	if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.chatId !== 'string' || typeof raw.root !== 'string' || !raw.nodes || typeof raw.nodes !== 'object') {
		return undefined;
	}
	const nodes: Record<string, IUiNode> = {};
	for (const [id, entry] of Object.entries(raw.nodes as Record<string, Partial<IUiNode> | undefined>)) {
		if (!entry || typeof entry !== 'object' || entry.id !== id || typeof entry.type !== 'string' || !entry.props || typeof entry.props !== 'object') {
			continue;
		}
		const component = uiComponent(entry.type);
		let props: Record<string, unknown> = {};
		if (component) {
			const checked = checkProps(component, entry.props, id, false, []);
			if ('error' in checked) {
				continue;
			}
			props = checked.props;
		}
		const children = Array.isArray(entry.children) ? entry.children.filter((child): child is string => typeof child === 'string') : undefined;
		nodes[id] = {
			id, type: component?.type ?? entry.type, v: typeof entry.v === 'number' ? entry.v : 1, props,
			...(children?.length ? { children } : {}),
			...(entry.meta && typeof entry.meta === 'object' ? { meta: entry.meta } : {}),
		};
	}
	if (!nodes[raw.root]) {
		return undefined;
	}
	// Children that did not survive the check are dropped from their parents.
	for (const node of Object.values(nodes)) {
		if (node.children?.some(child => !nodes[child])) {
			nodes[node.id] = { ...node, children: node.children.filter(child => nodes[child]) };
		}
	}
	const values: Record<string, IUiValue> = {};
	for (const [id, entry] of Object.entries(raw.values ?? {})) {
		if (nodes[id] && entry && typeof entry === 'object' && typeof entry.event === 'string' && typeof entry.at === 'number') {
			values[id] = { value: entry.value, event: entry.event, at: entry.at };
		}
	}
	const events = (Array.isArray(raw.events) ? raw.events : []).filter((event): event is IUiEvent => !!event && typeof event === 'object' && typeof event.seq === 'number' && typeof event.node === 'string' && typeof event.event === 'string' && typeof event.label === 'string');
	return {
		id: raw.id, chatId: raw.chatId, title: typeof raw.title === 'string' ? raw.title : '', root: raw.root, nodes, values, events,
		seq: typeof raw.seq === 'number' ? raw.seq : 0,
		createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
		updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
		...(raw.removed ? { removed: true } : {}),
	};
}

//#endregion
