/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isAbsolute, join, normalize } from '../../../../../base/common/path.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { checkTree, IUiNode, uiComponent } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import {
	activityState, applyUiOps, createUiSurface, describeUiSurface, formatUiEvents, freeSurfaceId, hasLiveUi, IUiChange, IUiEvent, IUiSurface, parseUiSurface, recordUiEvent,
	replaceUiSurface, stallUiActivities, storedUiSurface, takeUiEvents, uiStepViews,
} from '../../../../services/voltRuntime/common/ui/agentUiState.js';
import {
	readActivityCall, readAskCall, UI_ACTIVITY_TOOL_NAME, UI_ASK_TOOL_NAME, UI_AWAIT_MS, UI_AWAIT_TOOL_NAME, UI_COMPONENTS_TOOL_NAME, UI_READ_TOOL_NAME, UI_RENDER_TOOL_NAME, UI_SURFACE_REF_PREFIX, UI_TOOLS, UI_UPDATE_TOOL_NAME,
	uiComponentsReply,
} from '../../../../services/voltRuntime/common/ui/agentUiTools.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

const STORAGE_KEY = 'volt.agent.ui';
const SAVE_MS = 1_000;
/** Surfaces kept across a reload, newest first. */
const MAX_STORED_SURFACES = 80;
/** Surfaces one chat may hold; the oldest settled ones go first. */
const MAX_CHAT_SURFACES = 40;
/** Quick clicks in a row reach an idle agent as one turn. */
const WAKE_DELAY_MS = 700;

export const IAgentUiService = createDecorator<IAgentUiService>('voltAgentUiService');

export interface IAgentUiChange extends IUiChange {
	readonly chatId: string;
}

/** Who is calling a tool: the chat, and what its sandbox lets it read. */
export interface IAgentUiCaller {
	readonly chatId: string;
	readonly cwd?: string;
	readonly token?: CancellationToken;
	readonly readRefusal?: (path: string) => Promise<string | undefined>;
}

/**
 * The interfaces agents show in their chats (ui_render and its sibling tools): each chat's
 * surfaces, the updates agents make to them, and what users do with them on its way back to the
 * agent. The transcript draws a surface from here (agentUiSurfaceView.ts) and redraws only what a
 * change names.
 */
export interface IAgentUiService {
	readonly _serviceBrand: undefined;
	/** A surface changed: which nodes, so the view touches only those. */
	readonly onDidChange: Event<IAgentUiChange>;
	get(chatId: string, surfaceId: string): IUiSurface | undefined;
	list(chatId: string): readonly IUiSurface[];
	/** The user acted on a component. Returns why it was refused, if it was. */
	act(chatId: string, surfaceId: string, nodeId: string, event: string, value?: unknown): string | undefined;
	/** Serves a ui_* tool call for a chat. Agents reach this through the host tools; the demo player calls it directly. */
	invoke(name: string, args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult>;
	/**
	 * A chat that lives only in this window and has no agent turn behind it (the demo page): its
	 * surfaces are not stored and nothing wakes an agent. Disposing forgets them.
	 */
	openLocalChat(chatId: string): IDisposable;
}

export class AgentUiService extends Disposable implements IAgentUiService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IAgentUiChange>());
	readonly onDidChange: Event<IAgentUiChange> = this._onDidChange.event;

	/** Chat id, then surface id, in the order they were made. */
	private readonly byChat = new Map<string, Map<string, IUiSurface>>();
	private readonly local = new Set<string>();
	/** ui_await calls holding for the user, by chat. */
	private readonly waiters = new Map<string, Set<DeferredPromise<void>>>();
	/** Chats with a turn running, to notice when one ends. */
	private readonly active = new Set<string>();
	private readonly wakes = new Map<string, ReturnType<typeof setTimeout>>();
	/** Chats this service marked as waiting on the user, so it clears only its own mark. */
	private readonly flagged = new Map<string, 'question' | 'approval'>();
	private readonly saver: RunOnceScheduler;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentWorkspaceService workspace: IAgentWorkspaceService,
		@IStorageService private readonly storage: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		this.restore();
		this._register(hostTools.registerToolProvider({
			tools: UI_TOOLS,
			invoke: async (name, args, call) => this.invokeFromAgent(name, args, call),
		}));
		this.saver = this._register(new RunOnceScheduler(() => this.save(), SAVE_MS));
		this._register(storage.onWillSaveState(() => this.save()));
		// A deleted chat takes its surfaces with it.
		this._register(workspace.onDidChange(e => {
			if (e.slot === undefined && !workspace.get(e.sessionId) && this.byChat.delete(e.sessionId)) {
				this.saver.schedule();
			}
		}));
		this._register(orchestrator.onDidChange(change => {
			for (const threadId of change.threads) {
				this.syncTurn(threadId);
			}
		}));
		this._register(toDisposable(() => {
			for (const handle of this.wakes.values()) {
				clearTimeout(handle);
			}
			for (const set of this.waiters.values()) {
				for (const waiter of set) {
					waiter.complete();
				}
			}
		}));
		// Activities that were live when Volt closed have nobody driving them unless their turn is still running.
		void orchestrator.whenReady.then(() => {
			for (const chatId of [...this.byChat.keys()]) {
				if (this.orchestrator.getThread(chatId)?.active) {
					this.active.add(chatId);
				} else {
					this.stall(chatId);
				}
			}
		});
	}

	//#region Reading

	get(chatId: string, surfaceId: string): IUiSurface | undefined {
		return this.byChat.get(chatId)?.get(surfaceId);
	}

	list(chatId: string): readonly IUiSurface[] {
		return [...this.byChat.get(chatId)?.values() ?? []];
	}

	openLocalChat(chatId: string): IDisposable {
		this.local.add(chatId);
		return toDisposable(() => {
			this.local.delete(chatId);
			this.byChat.delete(chatId);
			for (const waiter of this.waiters.get(chatId) ?? []) {
				waiter.complete();
			}
			this.waiters.delete(chatId);
		});
	}

	//#endregion

	//#region Storing a change

	private put(surface: IUiSurface, change: IUiChange): void {
		let surfaces = this.byChat.get(surface.chatId);
		if (!surfaces) {
			surfaces = new Map();
			this.byChat.set(surface.chatId, surfaces);
		}
		surfaces.set(surface.id, surface);
		// Old surfaces with nothing live go first.
		if (surfaces.size > MAX_CHAT_SURFACES) {
			for (const [id, old] of surfaces) {
				if (surfaces.size <= MAX_CHAT_SURFACES) {
					break;
				}
				if (id !== surface.id && !hasLiveUi(old)) {
					surfaces.delete(id);
				}
			}
		}
		this._onDidChange.fire({ ...change, chatId: surface.chatId });
		if (!this.local.has(surface.chatId)) {
			this.syncAttention(surface.chatId);
			if (!this.saver.isScheduled()) {
				this.saver.schedule();
			}
		}
	}

	/**
	 * A chat with a question or an approval open in one of its surfaces waits on the user: it says so
	 * in the sidebar and the Fleet inbox, like a question in the tray does, until it is answered.
	 */
	private syncAttention(chatId: string): void {
		let want: 'question' | 'approval' | undefined;
		for (const surface of this.list(chatId)) {
			if (surface.removed) {
				continue;
			}
			for (const node of Object.values(surface.nodes)) {
				if (node.type === 'approval' && !surface.values[node.id] && node.props.state !== 'withdrawn') {
					want = 'approval';
				} else if ((node.type === 'choice' || node.type === 'form') && !surface.values[node.id]) {
					want ??= 'question';
				}
			}
		}
		const had = this.flagged.get(chatId);
		if (want === had) {
			return;
		}
		if (want) {
			this.flagged.set(chatId, want);
			void this.history.setAttention(chatId, want);
		} else {
			this.flagged.delete(chatId);
			// Only the mark this service set: a question in the tray keeps its own.
			if (this.history.get(chatId)?.attention === had) {
				void this.history.setAttention(chatId, undefined);
			}
		}
	}

	private whole(surface: IUiSurface): IUiChange {
		return { surface: surface.id, nodes: new Set(), structure: new Set(), appended: new Map(), all: true };
	}

	//#endregion

	//#region The user

	act(chatId: string, surfaceId: string, nodeId: string, event: string, value?: unknown): string | undefined {
		const surface = this.get(chatId, surfaceId);
		if (!surface) {
			return 'This is no longer shown.';
		}
		const result = recordUiEvent(surface, nodeId, event, value, Date.now());
		if ('error' in result) {
			return result.error;
		}
		this.put(result.surface, result.change);
		this.deliver(chatId);
		return undefined;
	}

	/** Hands what the user did to the agent: a ui_await holding for it, else a new turn when the chat is idle. */
	private deliver(chatId: string): void {
		const waiting = this.waiters.get(chatId);
		if (waiting?.size) {
			for (const waiter of [...waiting]) {
				waiter.complete();
			}
			return;
		}
		if (this.local.has(chatId) || this.orchestrator.getThread(chatId)?.active) {
			// A running agent reads it with its next ui_* call.
			return;
		}
		const pending = this.wakes.get(chatId);
		if (pending) {
			clearTimeout(pending);
		}
		this.wakes.set(chatId, setTimeout(() => {
			this.wakes.delete(chatId);
			void this.wake(chatId);
		}, WAKE_DELAY_MS));
	}

	private pendingEvents(chatId: string, surfaceId?: string): readonly IUiEvent[] {
		return this.list(chatId).filter(surface => !surfaceId || surface.id === surfaceId).flatMap(surface => surface.events).sort((a, b) => a.at - b.at);
	}

	private takeEvents(chatId: string, surfaceId?: string): readonly IUiEvent[] {
		const taken: IUiEvent[] = [];
		for (const surface of this.list(chatId)) {
			if (surfaceId && surface.id !== surfaceId) {
				continue;
			}
			const result = takeUiEvents(surface);
			if (result.events.length) {
				taken.push(...result.events);
				this.byChat.get(chatId)!.set(surface.id, result.surface);
			}
		}
		if (taken.length && !this.local.has(chatId) && !this.saver.isScheduled()) {
			this.saver.schedule();
		}
		return taken.sort((a, b) => a.at - b.at);
	}

	/** Starts a turn for an idle chat with what the user did (a retried turn id is not sent twice). */
	private async wake(chatId: string): Promise<void> {
		const events = this.pendingEvents(chatId);
		if (!events.length || this.waiters.get(chatId)?.size || this.orchestrator.getThread(chatId)?.active) {
			return;
		}
		const last = events[events.length - 1];
		const text = [
			'[Volt] The user acted on the interface you showed in this chat:',
			formatUiEvents(events),
			'These are the user\'s own clicks, recorded by Volt. ui_read shows the surface as it stands; ui_update changes it.',
		].join('\n');
		const summary = events.length === 1 ? `You ${events[0].label}` : `You ${events[0].label}, and ${events.length - 1} more`;
		try {
			const result = await this.orchestrator.notify(chatId, { text, display: { text: summary, notification: true } }, `ui-${last.surface}-${last.seq}`);
			if (result.outcome === 'rejected') {
				this.logService.info(`[volt ui] ${chatId} did not take the user's action: ${result.reason ?? ''}`);
				return;
			}
			// Delivered: the agent has them in its prompt.
			const sent = new Set(events.map(event => `${event.surface}:${event.seq}`));
			for (const surface of this.list(chatId)) {
				if (surface.events.some(event => sent.has(`${event.surface}:${event.seq}`))) {
					this.byChat.get(chatId)!.set(surface.id, { ...surface, events: surface.events.filter(event => !sent.has(`${event.surface}:${event.seq}`)) });
				}
			}
			this.saver.schedule();
		} catch (err) {
			this.logService.warn('[volt ui] could not call the chat back', err);
		}
	}

	//#endregion

	//#region Turns

	private syncTurn(chatId: string): void {
		if (!this.byChat.has(chatId)) {
			return;
		}
		const running = !!this.orchestrator.getThread(chatId)?.active;
		if (running) {
			this.active.add(chatId);
			return;
		}
		if (this.active.delete(chatId)) {
			// The turn is over: nothing drives its live activities now, and what the user did meanwhile still has to reach the agent.
			this.stall(chatId);
			if (this.pendingEvents(chatId).length) {
				this.deliver(chatId);
			}
		}
	}

	private stall(chatId: string): void {
		for (const surface of this.list(chatId)) {
			const stalled = stallUiActivities(surface);
			if (stalled) {
				this.put(stalled.surface, stalled.change);
			}
		}
	}

	//#endregion

	//#region Tools

	private async invokeFromAgent(name: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined): Promise<IVoltHostToolResult> {
		if (name === UI_COMPONENTS_TOOL_NAME) {
			return uiComponentsReply(args);
		}
		const chatId = call?.sessionId ? this.runtime.chatFor(call.sessionId) : undefined;
		if (!chatId) {
			return { error: `${name} only works from a Volt chat.` };
		}
		this.active.add(chatId);
		return this.invoke(name, args, { chatId, cwd: call?.cwd, token: call?.token, readRefusal: call?.readRefusal });
	}

	async invoke(name: string, args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		try {
			switch (name) {
				case UI_COMPONENTS_TOOL_NAME: return uiComponentsReply(args);
				case UI_RENDER_TOOL_NAME: return await this.render(args, caller);
				case UI_UPDATE_TOOL_NAME: return await this.update(args, caller);
				case UI_ACTIVITY_TOOL_NAME: return await this.activity(args, caller);
				case UI_ASK_TOOL_NAME: return await this.ask(args, caller);
				case UI_AWAIT_TOOL_NAME: return await this.await(args, caller);
				case UI_READ_TOOL_NAME: return this.read(args, caller);
				default: return { error: `Unknown tool ${name}` };
			}
		} catch (err) {
			this.logService.warn(`[volt ui] ${name} failed`, err);
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	/** A line for the agent when the user has acted and it has not read it yet. */
	private pendingNote(chatId: string): string {
		const count = this.pendingEvents(chatId).length;
		return count ? ` The user has acted (${count} action${count === 1 ? '' : 's'} not read): call ${UI_AWAIT_TOOL_NAME}.` : '';
	}

	private ignoredNote(ignored: readonly string[]): string {
		return ignored.length ? ` Left out (not props of their component): ${[...new Set(ignored)].slice(0, 12).join(', ')}.` : '';
	}

	/**
	 * Files a surface shows (`media`, `file`) are made absolute against the chat's folder and judged
	 * by the chat's read rule, so a sandboxed chat cannot preview what it may not read.
	 */
	private async settlePaths(surface: IUiSurface, ids: Iterable<string>, caller: IAgentUiCaller): Promise<IUiSurface | { readonly error: string }> {
		let nodes: Record<string, IUiNode> | undefined;
		for (const id of ids) {
			const node = surface.nodes[id];
			if (!node) {
				continue;
			}
			if (node.type === 'gallery') {
				const items: { path: string }[] = [];
				for (const item of node.props.items as readonly { path: string }[]) {
					const path = await this.settlePath(item.path, `${id}.items`, caller);
					if (typeof path !== 'string') {
						return path;
					}
					items.push({ ...item, path });
				}
				nodes ??= { ...surface.nodes };
				nodes[id] = { ...node, props: { ...node.props, items } };
				continue;
			}
			if ((node.type !== 'media' && node.type !== 'file') || typeof node.props.path !== 'string') {
				continue;
			}
			const path = await this.settlePath(node.props.path, id, caller);
			if (typeof path !== 'string') {
				return path;
			}
			if (path !== node.props.path) {
				nodes ??= { ...surface.nodes };
				nodes[id] = { ...node, props: { ...node.props, path } };
			}
		}
		return nodes ? { ...surface, nodes } : surface;
	}

	private async settlePath(given: string, at: string, caller: IAgentUiCaller): Promise<string | { readonly error: string }> {
		const raw = given.replace(/^file:\/\//, '');
		if (!isAbsolute(raw) && !caller.cwd) {
			return { error: `${at}.path: "${raw}" is relative and this chat has no folder; give an absolute path.` };
		}
		const path = normalize(isAbsolute(raw) ? raw : join(caller.cwd!, raw));
		const refused = await caller.readRefusal?.(path);
		return refused ? { error: `${at}.path: ${refused}` } : path;
	}

	private idsLine(surface: IUiSurface): string {
		const ids = Object.values(surface.nodes).filter(node => !new RegExp(`^${node.type}-\\d+$`).test(node.id)).map(node => `${node.id} (${node.type})`);
		return ids.length ? ` Ids: ${ids.slice(0, 40).join(', ')}.` : '';
	}

	private hasInput(surface: IUiSurface, ids?: Iterable<string>): boolean {
		for (const id of ids ?? Object.keys(surface.nodes)) {
			const node = surface.nodes[id];
			if (node && uiComponent(node.type)?.events && node.type !== 'activity') {
				return true;
			}
		}
		return false;
	}

	private async render(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		let input = args.tree ?? args.root ?? args.component ?? args.node;
		if (typeof input === 'string') {
			try {
				input = JSON.parse(input);
			} catch {
				return { error: '`tree` is a component object, e.g. { "type": "stack", "children": [...] }.' };
			}
		}
		// Several components given as a list are stacked.
		if (Array.isArray(input)) {
			input = { type: 'stack', children: input };
		}
		if (!input) {
			return { error: '`tree` is required: the root component, e.g. { "type": "stack", "children": [...] }.' };
		}
		const tree = checkTree(input, new Set());
		if ('error' in tree) {
			return { error: `${tree.error}. ${UI_COMPONENTS_TOOL_NAME} gives each component's props.` };
		}
		const rootProps = tree.nodes[0].props;
		const title = (typeof args.title === 'string' && args.title.trim() ? args.title.trim() : typeof rootProps.title === 'string' ? rootProps.title : 'Interface').slice(0, 80);
		const wanted = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : typeof args.surface === 'string' && args.surface.trim() ? args.surface.trim() : undefined;
		const existing = wanted ? this.get(caller.chatId, wanted) : undefined;
		const now = Date.now();
		const made = existing
			? replaceUiSurface(existing, title, tree, now)
			: createUiSurface(caller.chatId, freeSurfaceId(wanted, title, new Set(this.byChat.get(caller.chatId)?.keys())), title, tree, now);
		const surface = await this.settlePaths(made, Object.keys(made.nodes), caller);
		if ('error' in surface) {
			return surface;
		}
		this.put(surface, this.whole(surface));
		const input2 = this.hasInput(surface) ? ` Showing it performed nothing; what the user does arrives through ${UI_AWAIT_TOOL_NAME}.` : '';
		return {
			text: `${existing ? 'Replaced' : 'Shown as'} surface "${surface.id}" (${tree.nodes.length} component${tree.nodes.length === 1 ? '' : 's'}).${this.idsLine(surface)}${input2}${this.ignoredNote(tree.ignored)}${this.pendingNote(caller.chatId)}`,
			visual: { kind: 'ui', ref: `${UI_SURFACE_REF_PREFIX}${surface.id}`, title: surface.title },
		};
	}

	/** The chat's surface holding `nodeId`: the named one, else the one changed last. */
	private surfaceOf(chatId: string, nodeId: string, surfaceId?: string): IUiSurface | undefined {
		if (surfaceId) {
			const surface = this.get(chatId, surfaceId);
			return surface?.nodes[nodeId] ? surface : undefined;
		}
		return this.list(chatId).filter(surface => !surface.removed && surface.nodes[nodeId]).sort((a, b) => b.updatedAt - a.updatedAt)[0];
	}

	/** Applies ops that may span surfaces: every surface's ops are checked before any is stored. */
	private async applyOps(ops: readonly unknown[], surfaceId: string | undefined, caller: IAgentUiCaller): Promise<{ readonly ignored: readonly string[]; readonly count: number; readonly input: boolean } | { readonly error: string }> {
		const groups = new Map<string, unknown[]>();
		for (let i = 0; i < ops.length; i++) {
			const op = ops[i] as { id?: unknown; surface?: unknown } | undefined;
			const id = op && typeof op === 'object' ? (typeof op.id === 'string' ? op.id : typeof op.id === 'number' ? String(op.id) : '') : '';
			const named = op && typeof op === 'object' && typeof op.surface === 'string' ? op.surface : surfaceId;
			const surface = id ? this.surfaceOf(caller.chatId, id, named) : undefined;
			if (!surface) {
				const known = this.list(caller.chatId).filter(item => !item.removed).map(item => `${item.id}: ${Object.keys(item.nodes).slice(0, 30).join(', ')}`);
				return { error: `ops[${i}].id: ${id ? `no component "${id}"${named ? ` in surface "${named}"` : ' in this chat'}` : 'is required'}.${known.length ? ` Shown now: ${known.join(' | ')}` : ` Nothing is shown yet: call ${UI_RENDER_TOOL_NAME} first.`}` };
			}
			const group = groups.get(surface.id) ?? [];
			group.push(op);
			groups.set(surface.id, group);
		}
		const now = Date.now();
		const results: { surface: IUiSurface; change: IUiChange }[] = [];
		const ignored: string[] = [];
		let input = false;
		for (const [id, group] of groups) {
			const applied = applyUiOps(this.get(caller.chatId, id)!, group, now);
			if ('error' in applied) {
				return applied;
			}
			const touched = new Set([...applied.change.nodes, ...[...applied.change.structure].flatMap(parent => applied.surface.nodes[parent]?.children ?? [])]);
			const all = applied.change.all ? Object.keys(applied.surface.nodes) : this.withChildren(applied.surface, touched);
			const surface = await this.settlePaths(applied.surface, all, caller);
			if ('error' in surface) {
				return surface;
			}
			input ||= this.hasInput(surface, all);
			ignored.push(...applied.ignored);
			results.push({ surface, change: applied.change });
		}
		for (const result of results) {
			this.put(result.surface, result.change);
		}
		return { ignored, count: ops.length, input };
	}

	private withChildren(surface: IUiSurface, ids: Iterable<string>): string[] {
		const out: string[] = [];
		const walk = (id: string) => {
			const node = surface.nodes[id];
			if (node) {
				out.push(id);
				node.children?.forEach(walk);
			}
		};
		for (const id of ids) {
			walk(id);
		}
		return out;
	}

	private async update(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		let ops = args.ops ?? args.updates ?? args.patches;
		if (typeof ops === 'string') {
			try {
				ops = JSON.parse(ops);
			} catch {
				ops = undefined;
			}
		}
		// One change written at the top level.
		if (ops === undefined && args.id !== undefined) {
			ops = [args];
		}
		if (ops && !Array.isArray(ops) && typeof ops === 'object') {
			ops = [ops];
		}
		if (!Array.isArray(ops) || !ops.length) {
			return { error: '`ops` is a list of changes, e.g. [{ "id": "upload", "value": 64 }, { "op": "log", "id": "build-log", "lines": ["done"] }].' };
		}
		const applied = await this.applyOps(ops, typeof args.surface === 'string' ? args.surface : undefined, caller);
		if ('error' in applied) {
			return applied;
		}
		return { text: `Updated (${applied.count} change${applied.count === 1 ? '' : 's'}).${applied.input ? ` Showing it performed nothing; what the user does arrives through ${UI_AWAIT_TOOL_NAME}.` : ''}${this.ignoredNote(applied.ignored)}${this.pendingNote(caller.chatId)}` };
	}

	private activityLine(chatId: string, id: string): string {
		const surface = this.surfaceOf(chatId, id);
		const node = surface?.nodes[id];
		if (!node) {
			return '';
		}
		const steps = uiStepViews(node);
		const at = steps.findIndex(step => step.state === 'running');
		const asked = node.meta?.requested ? ` The user asked to ${node.meta.requested} it.` : '';
		return `Activity "${id}": ${activityState(node)}${at >= 0 ? `, stage ${at + 1} of ${steps.length} "${steps[at].label}"` : ''}.${asked}`;
	}

	private async activity(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		const call = readActivityCall(args);
		if ('error' in call) {
			return call;
		}
		const existing = this.surfaceOf(caller.chatId, call.id, call.surface);
		if (existing) {
			const node = existing.nodes[call.id];
			if (node.type !== 'activity') {
				return { error: `"${call.id}" is a ${node.type}, not an activity. Change it with ${UI_UPDATE_TOOL_NAME}.` };
			}
			const ops: unknown[] = [];
			if (Object.keys(call.props).length || call.lines) {
				ops.push({ op: 'set', id: call.id, ...call.props, ...(call.lines ? { log: call.lines } : {}) });
			}
			if (call.children) {
				ops.push(...(node.children ?? []).map(child => ({ op: 'remove', id: child })));
				if (call.children.length) {
					ops.push({ op: 'append', id: call.id, children: call.children });
				}
			}
			if (ops.length) {
				const applied = await this.applyOps(ops, existing.id, caller);
				if ('error' in applied) {
					return applied;
				}
				return { text: `${this.activityLine(caller.chatId, call.id)}${this.ignoredNote(applied.ignored)}${this.pendingNote(caller.chatId)}` };
			}
			return { text: `${this.activityLine(caller.chatId, call.id)}${this.pendingNote(caller.chatId)}` };
		}
		if (typeof call.props.title !== 'string' || !call.props.title.trim()) {
			return { error: `No activity "${call.id}" is shown yet: give a \`title\` to start it.` };
		}
		const node = { type: 'activity', id: call.id, ...call.props, ...(call.lines ? { lines: call.lines } : {}), ...(call.children?.length ? { children: call.children } : {}) };
		if (call.parent) {
			const applied = await this.applyOps([{ op: 'append', id: call.parent, children: [node] }], call.surface, caller);
			if ('error' in applied) {
				return applied;
			}
			return { text: `${this.activityLine(caller.chatId, call.id)}${this.ignoredNote(applied.ignored)}${this.pendingNote(caller.chatId)}` };
		}
		const rendered = await this.render({ tree: node, id: call.id, title: call.props.title }, caller);
		return rendered.error ? rendered : { ...rendered, text: `${this.activityLine(caller.chatId, call.id)} Shown as surface "${this.surfaceOf(caller.chatId, call.id)?.id}".${this.pendingNote(caller.chatId)}` };
	}

	/** One question in the reply: its context, then a choice, a form or an approval. Shown at once; the answer comes through ui_await. */
	private async ask(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		const call = readAskCall(args);
		if ('error' in call) {
			return call;
		}
		if (this.surfaceOf(caller.chatId, call.id)) {
			return { error: `"${call.id}" is already shown in this chat: give the question another \`id\`, or change it with ${UI_UPDATE_TOOL_NAME}.` };
		}
		const waiting = ` The user has not answered; the answer arrives through ${UI_AWAIT_TOOL_NAME} under id "${call.id}".`;
		if (call.parent) {
			const applied = await this.applyOps([{ op: 'append', id: call.parent, children: call.nodes }], undefined, caller);
			if ('error' in applied) {
				return applied;
			}
			return { text: `Asked "${call.title}" inside "${call.parent}".${waiting}${this.ignoredNote(applied.ignored)}` };
		}
		const rendered = await this.render({ title: call.title, id: call.id, tree: call.nodes.length === 1 ? call.nodes[0] : { type: 'stack', children: call.nodes } }, caller);
		if (rendered.error) {
			return rendered;
		}
		return { ...rendered, text: `Asked "${call.title}" in the reply (surface "${this.surfaceOf(caller.chatId, call.id)?.id}").${waiting}` };
	}

	private openQuestions(chatId: string, surfaceId?: string): string {
		const open: string[] = [];
		for (const surface of this.list(chatId)) {
			if (surface.removed || (surfaceId && surface.id !== surfaceId)) {
				continue;
			}
			for (const node of Object.values(surface.nodes)) {
				if (node.type === 'approval' && !surface.values[node.id] && node.props.state !== 'withdrawn') {
					open.push(`approval "${node.id}" (not decided)`);
				} else if ((node.type === 'choice' || node.type === 'form') && !surface.values[node.id]) {
					open.push(`${node.type} "${node.id}" (not submitted)`);
				}
			}
		}
		return open.length ? ` Open: ${open.slice(0, 8).join(', ')}.` : '';
	}

	private async await(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): Promise<IVoltHostToolResult> {
		const surfaceId = typeof args.surface === 'string' && args.surface ? args.surface : undefined;
		const answer = (): IVoltHostToolResult | undefined => {
			const events = this.takeEvents(caller.chatId, surfaceId);
			return events.length ? { text: `${formatUiEvents(events)}\nThese are the user's own clicks, recorded by Volt.` } : undefined;
		};
		const now = answer();
		if (now) {
			return now;
		}
		if (args.wait === false || !this.list(caller.chatId).some(surface => !surface.removed && (!surfaceId || surface.id === surfaceId))) {
			return { text: `Nothing yet.${this.openQuestions(caller.chatId, surfaceId)}` };
		}
		const waiter = new DeferredPromise<void>();
		const set = this.waiters.get(caller.chatId) ?? new Set();
		set.add(waiter);
		this.waiters.set(caller.chatId, set);
		const cancelled = caller.token?.onCancellationRequested(() => waiter.complete());
		const deadline = Date.now() + UI_AWAIT_MS;
		try {
			// An action on another surface also completes the wait: look again until the deadline.
			for (; ;) {
				await Promise.race([waiter.p, timeout(Math.max(0, deadline - Date.now()))]);
				const got = answer();
				if (got) {
					return got;
				}
				if (waiter.isSettled || Date.now() >= deadline || caller.token?.isCancellationRequested) {
					break;
				}
			}
		} finally {
			cancelled?.dispose();
			set.delete(waiter);
			if (!set.size) {
				this.waiters.delete(caller.chatId);
			}
		}
		if (caller.token?.isCancellationRequested) {
			return { error: 'Cancelled.' };
		}
		return { text: `STILL WAITING: the user has not acted yet.${this.openQuestions(caller.chatId, surfaceId)} Call ${UI_AWAIT_TOOL_NAME} again to keep waiting, or end the turn: Volt starts a new one when the user acts.` };
	}

	private read(args: Readonly<Record<string, unknown>>, caller: IAgentUiCaller): IVoltHostToolResult {
		const surfaceId = typeof args.surface === 'string' && args.surface ? args.surface : typeof args.id === 'string' && args.id ? args.id : undefined;
		const surfaces = this.list(caller.chatId).filter(surface => surfaceId ? surface.id === surfaceId : !surface.removed);
		if (!surfaces.length) {
			return surfaceId ? { error: `No surface "${surfaceId}" in this chat. Surfaces: ${this.list(caller.chatId).map(surface => surface.id).join(', ') || 'none'}.` } : { text: 'No surface is shown in this chat.' };
		}
		return { text: surfaces.map(describeUiSurface).join('\n\n') };
	}

	//#endregion

	//#region Across reloads

	private save(): void {
		this.saver.cancel();
		const surfaces = [...this.byChat].filter(([chatId]) => !this.local.has(chatId)).flatMap(([, map]) => [...map.values()])
			.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_STORED_SURFACES).sort((a, b) => a.createdAt - b.createdAt).map(storedUiSurface);
		if (surfaces.length) {
			this.storage.store(STORAGE_KEY, JSON.stringify(surfaces), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storage.remove(STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}

	private restore(): void {
		try {
			const stored: unknown = JSON.parse(this.storage.get(STORAGE_KEY, StorageScope.WORKSPACE, '[]'));
			for (const entry of Array.isArray(stored) ? stored : []) {
				const surface = parseUiSurface(entry);
				if (surface) {
					let surfaces = this.byChat.get(surface.chatId);
					if (!surfaces) {
						surfaces = new Map();
						this.byChat.set(surface.chatId, surfaces);
					}
					surfaces.set(surface.id, surface);
				}
			}
		} catch {
			// Unreadable: start without.
		}
	}

	//#endregion
}

registerSingleton(IAgentUiService, AgentUiService, InstantiationType.Delayed);

/** Serves the ui_* tools from the start, before any chat draws a surface. */
class AgentUiContribution implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltAgentUi';
	constructor(@IAgentUiService _service: IAgentUiService) { }
}

registerWorkbenchContribution2(AgentUiContribution.ID, AgentUiContribution, WorkbenchPhase.AfterRestored);
