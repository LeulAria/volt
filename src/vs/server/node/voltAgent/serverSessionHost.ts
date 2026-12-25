/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { withResultJson } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { ISessionChangeEvent, ISessionState, reconcile, SessionPatcher, SessionTopicData } from '../../../platform/voltAgentServer/common/sessionPatch.js';
import { toWire } from '../../../platform/voltAgentServer/common/wire.js';
import type { IAgentAssistantMessage, IAgentMessage, IAgentUserMessage } from '../../../workbench/contrib/voltAgent/browser/editor/agentEditor.js';
import { agentMessagePlainText } from '../../../workbench/contrib/voltAgent/browser/context/agentContextUsage.js';
import { AgentSessionStatus } from '../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { AgentEditorInput, onDidCreateAgentEditorInput } from '../../../workbench/contrib/voltAgent/browser/editor/agentEditorInput.js';
import { IAgentSessionChange } from '../../../workbench/contrib/voltAgent/browser/editor/agentSessionController.js';

/** A message as clients get it: stored images by reference (see `toWire`), read by each client once. */
const sessionMessageToWire = (message: unknown): unknown => toWire(message, true);

const NO_HOLDERS: ReadonlySet<number> = new Set();

/** Streaming changes are sent at most this often per chat a client shows. */
const PATCH_INTERVAL_MS = 50;
/**
 * And this often for a chat no client shows: with a hundred chats at work, every one of them at
 * 50 ms kept the server and the windows busy with chats nobody was looking at. Turn starts and ends
 * still go out at once, and a chat is brought up to date the moment a client shows it.
 */
const BACKGROUND_PATCH_INTERVAL_MS = 1000;

/**
 * How long a chat's change waits before it goes out. A shown chat whose last patch is at least
 * {@link PATCH_INTERVAL_MS} old sends at once (the next task, so the changes of one data chunk go
 * together): a reply's first words reach the screen without waiting a whole interval, and a stream
 * still sends at most one patch per interval. Chats no client shows wait the background interval.
 */
export function patchDelay(shown: boolean, lastFlush: number | undefined, now: number): number {
	if (!shown) {
		return BACKGROUND_PATCH_INTERVAL_MS;
	}
	return lastFlush === undefined ? 0 : Math.max(0, PATCH_INTERVAL_MS - (now - lastFlush));
}

/**
 * {@link patchDelay} for one change. A change to what is drawn (`render`) counts the interval from the
 * last patch that carried one, so the patch that carried only bookkeeping (Claude's usage update right
 * before a reply's first words) does not hold those words back a whole interval.
 */
export function changeDelay(render: boolean, shown: boolean, lastFlush: number | undefined, lastRenderFlush: number | undefined, now: number): number {
	return patchDelay(shown, render ? lastRenderFlush : lastFlush, now);
}

/**
 * A streaming patch compares only the current turn (from the last prompt on); the whole transcript
 * is compared at a turn's start and end, on a client's request, and at least this often.
 */
const WHOLE_DIFF_INTERVAL_MS = 5000;
/**
 * Showing a chat again right after it was compared, with no change since, skips comparing it: that
 * serialized the whole transcript each time a window went back and forth between two chats. After
 * this long it is compared anyway, which would catch a change nobody announced.
 */
const UNCHANGED_TRUST_MS = 60_000;
/**
 * Chats a client opened stay loaded on the server; idle ones (no client has them open, no run)
 * beyond this are let go. Each loaded chat is its whole transcript in memory, and one that is let
 * go loads again from history when a client opens it.
 */
const MAX_HELD = 12;
/**
 * A chat with nothing to do is let go after this long, however few are loaded. A window keeps chats
 * open in the background for hours; the server only needs one loaded while it runs, changes or is
 * read, and loading it again takes some 30 ms. Its holders stay on record (see {@link ServerSessionHost.holders}).
 */
const UNLOAD_OPEN_AFTER_MS = 5 * 60_000;
/** The same for a chat no client has open any more: back and forth between two chats stays instant. */
const UNLOAD_CLOSED_AFTER_MS = 30_000;

/** When a loaded chat may be let go: never while it runs, sooner once no client has it open. */
export function unloadTime(running: boolean, open: boolean, lastUsed: number): number | undefined {
	return running ? undefined : lastUsed + (open ? UNLOAD_OPEN_AFTER_MS : UNLOAD_CLOSED_AFTER_MS);
}

interface ITracked {
	readonly input: AgentEditorInput;
	readonly store: DisposableStore;
	loaded: boolean;
}

interface IHeld {
	/** Undefined once let go: the next operation on the chat loads it again. */
	input: AgentEditorInput | undefined;
	/** Connections that have the chat open. */
	readonly holders: Set<number>;
	lastUsed: number;
}

/**
 * Publishes every chat's transcript. Run events are folded into messages by the chat's session
 * controller, exactly as in the desktop window; this host diffs the result and sends patches
 * (`session` topic), so every client renders the same messages. It also keeps chats a client
 * opened loaded, and runs the transcript operations a client asks for.
 */
export class ServerSessionHost extends Disposable {

	/**
	 * Each holds a JSON copy of every message of its chat, so it lives only while the chat is loaded;
	 * {@link revs} keeps where a let-go chat's revisions stood.
	 */
	private readonly patchers = new Map<string, SessionPatcher>();
	private readonly revs = new Map<string, number>();
	private readonly tracked = new Map<string, ITracked>();
	private readonly held = new Map<string, IHeld>();
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
	/** When each chat's changes last went out: a change after a quiet spell goes out at once. */
	private readonly flushedAt = new Map<string, number>();
	/** When a patch with a drawn change last went out, and the chats with one waiting (see {@link changeDelay}). */
	private readonly renderFlushedAt = new Map<string, number>();
	private readonly renderPending = new Set<string>();
	/** When each chat's whole transcript was last compared (see WHOLE_DIFF_INTERVAL_MS). */
	private readonly wholeDiffAt = new Map<string, number>();
	/** Per connection that said so (`session.watch`): the chats it shows. */
	private readonly watching = new Map<number, ReadonlySet<string>>();
	/** Chats that have not changed since their whole transcript was last compared (see {@link UNCHANGED_TRUST_MS}). */
	private readonly unchanged = new Set<string>();
	/** Per connection: the chats it has open (`session.open` without a `session.close` yet). */
	private readonly opened = new Map<number, Set<string>>();
	private connections: ReadonlySet<number> = new Set();
	private unloadTimer: ReturnType<typeof setTimeout> | undefined;

	private readonly _onDidLeaveGarbage = this._register(new Emitter<void>());
	/** Transcripts were let go, or read for a client: what was parsed and sent is several times their size. */
	readonly onDidLeaveGarbage: Event<void> = this._onDidLeaveGarbage.event;

	/**
	 * `publish` sends session events: patches in their compact form, with `full` building the
	 * whole-message form for clients that take only that (see ISessionPatch).
	 */
	constructor(
		private readonly publish: (data: SessionTopicData, full?: () => SessionTopicData) => void,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(onDidCreateAgentEditorInput(input => this.track(input)));
		this._register(toDisposable(() => {
			for (const timer of this.timers.values()) {
				clearTimeout(timer);
			}
			for (const tracked of this.tracked.values()) {
				tracked.store.dispose();
			}
			clearTimeout(this.unloadTimer);
			for (const held of this.held.values()) {
				held.input?.dispose();
			}
		}));
	}

	/** The input that owns `sessionId` now (the turn host's, or one a client holds). */
	private current(sessionId: string): ITracked | undefined {
		const tracked = this.tracked.get(sessionId);
		return tracked && !tracked.input.isDisposed() ? tracked : undefined;
	}

	private track(input: AgentEditorInput): void {
		const sessionId = input.sessionId;
		this.tracked.get(sessionId)?.store.dispose();
		const store = new DisposableStore();
		const tracked: ITracked = { input, store, loaded: false };
		this.tracked.set(sessionId, tracked);
		// Only a loaded transcript is compared with what clients hold: an empty one before its
		// history is read would look like the chat was cleared.
		void input.ensureLoaded().then(() => {
			if (this.tracked.get(sessionId) !== tracked) {
				return;
			}
			tracked.loaded = true;
			store.add(input.controller.onDidChange(change => this.onChange(sessionId, change)));
			store.add(input.controller.onDidBecomeIdle(() => this.publish({ type: 'idle', id: sessionId })));
			this.schedule(sessionId);
		}, err => this.logService.warn(`[volt agent server] could not load chat ${sessionId}`, err));
		store.add(input.onWillDispose(() => {
			if (this.tracked.get(sessionId) === tracked) {
				this.flush(sessionId);
				this.tracked.delete(sessionId);
				this.release(sessionId);
				this.flushedAt.delete(sessionId);
				this.renderFlushedAt.delete(sessionId);
				this.renderPending.delete(sessionId);
			}
			store.dispose();
		}));
	}

	private onChange(sessionId: string, change: IAgentSessionChange): void {
		// 'activity' changed the messages without changing what is drawn (more reasoning): a patch carries it too.
		if (change.kind === 'render' || change.kind === 'activity') {
			this.schedule(sessionId, change.kind === 'render');
			return;
		}
		// Lifecycle changes go out right after the messages they describe.
		this.flush(sessionId);
		const event: ISessionChangeEvent = {
			id: sessionId,
			change: {
				kind: change.kind,
				...(change.turnId ? { turnId: change.turnId } : {}),
				...(change.aborted ? { aborted: true } : {}),
				...(change.failed ? { failed: true } : {}),
			},
		};
		this.publish({ type: 'change', ...event });
	}

	private schedule(sessionId: string, render = true): void {
		this.unchanged.delete(sessionId);
		const held = this.held.get(sessionId);
		if (held) {
			held.lastUsed = Date.now();
		}
		if (render) {
			this.renderPending.add(sessionId);
		}
		const delay = changeDelay(render, this.shown(sessionId), this.flushedAt.get(sessionId), this.renderFlushedAt.get(sessionId), Date.now());
		const timer = this.timers.get(sessionId);
		if (timer !== undefined) {
			// A drawn change that may go now does not wait for a bookkeeping patch's timer.
			if (!render || delay > 0) {
				return;
			}
			clearTimeout(timer);
		}
		this.timers.set(sessionId, setTimeout(() => {
			this.timers.delete(sessionId);
			this.flush(sessionId, true);
		}, delay));
	}

	/**
	 * A client shows the chat. One that never said what it shows (the phone app) shows the chats it
	 * has open: it opens a chat while it is on screen and closes it soon after.
	 */
	private shown(sessionId: string): boolean {
		for (const connectionId of this.connections) {
			if ((this.watching.get(connectionId) ?? this.opened.get(connectionId))?.has(sessionId)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The chats `connectionId` shows now (it replaces what it said before). A chat it starts showing
	 * is sent its changes at once, before this returns, so the client draws it up to date.
	 */
	watch(connectionId: number, sessionIds: readonly string[]): void {
		const before = this.watching.get(connectionId);
		const next = new Set(sessionIds);
		this.watching.set(connectionId, next);
		for (const sessionId of next) {
			if (!before?.has(sessionId)) {
				this.flush(sessionId);
			}
		}
	}

	/**
	 * Sends what changed in the chat's transcript since the last patch. A `streaming` flush compares
	 * only the current turn, unless the whole transcript was last compared a while ago. Returns the
	 * patcher when it now holds every message of the transcript as it is (a whole comparison ran).
	 */
	private flush(sessionId: string, streaming = false): SessionPatcher | undefined {
		this.flushedAt.set(sessionId, Date.now());
		if (this.renderPending.delete(sessionId)) {
			this.renderFlushedAt.set(sessionId, Date.now());
		}
		const timer = this.timers.get(sessionId);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.timers.delete(sessionId);
		}
		const tracked = this.current(sessionId);
		if (!tracked?.loaded) {
			return undefined;
		}
		const input = tracked.input;
		// Tool arguments streamed since the last patch are parsed once, here (the window does it per frame).
		input.controller.flushStreamedInput?.();
		// A patcher made here has just read every message: comparing them again (a second
		// serialization of the whole transcript on a chat's first open) cannot find a change.
		const fresh = !this.patchers.has(sessionId);
		const patcher = this.patcherFor(sessionId, input.messages);
		const now = Date.now();
		const whole = !streaming || now - (this.wholeDiffAt.get(sessionId) ?? 0) >= WHOLE_DIFF_INTERVAL_MS;
		if (whole) {
			this.wholeDiffAt.set(sessionId, now);
		}
		const patches = patcher.diffPatches(input.messages, { contextUsed: input.contextUsed, contextWindow: input.contextWindow }, fresh ? input.messages.length : whole ? 0 : currentTurnStart(input.messages));
		if (patches) {
			this.publish({ type: 'patch', ...patches.compact }, () => ({ type: 'patch', ...patches.full }));
		}
		if (fresh) {
			this.wholeDiffAt.set(sessionId, now);
		}
		if (fresh || whole) {
			this.unchanged.add(sessionId);
			return patcher;
		}
		return undefined;
	}

	private patcherFor(sessionId: string, messages: readonly IAgentMessage[]): SessionPatcher {
		let patcher = this.patchers.get(sessionId);
		if (!patcher) {
			patcher = new SessionPatcher(sessionId, sessionMessageToWire, this.revs.get(sessionId));
			patcher.reset(messages);
			this.patchers.set(sessionId, patcher);
		}
		return patcher;
	}

	/**
	 * The chat was let go: drop its JSON copy and keep only its revision. A day of chats otherwise
	 * kept every transcript the server ever loaded as JSON strings in its heap.
	 */
	private release(sessionId: string): void {
		const patcher = this.patchers.get(sessionId);
		if (patcher) {
			this.revs.set(sessionId, patcher.rev);
			this.patchers.delete(sessionId);
		}
		this.wholeDiffAt.delete(sessionId);
		this.unchanged.delete(sessionId);
	}

	private wireMessages(messages: readonly IAgentMessage[]): unknown[] {
		return toWire(messages, true) as unknown[];
	}

	//#region Client operations

	/** The chat's live input, loading the chat (held, see {@link trim}) when nothing has it yet. */
	private async inputFor(sessionId: string): Promise<AgentEditorInput> {
		let tracked = this.current(sessionId);
		if (!tracked) {
			const input = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.uriForSession(sessionId));
			const held = this.held.get(sessionId);
			if (held) {
				held.input?.dispose();
				held.input = input;
				held.lastUsed = Date.now();
			} else {
				this.held.set(sessionId, { input, holders: new Set(), lastUsed: Date.now() });
			}
			tracked = this.current(sessionId);
		}
		this.scheduleUnload();
		const input = tracked?.input ?? AgentEditorInput.acquire(sessionId, this.instantiationService);
		await input.ensureLoaded();
		return input;
	}

	/** Loads the chat (keeping it loaded while `connectionId` holds it) and returns its transcript. */
	async open(sessionId: string, connectionId: number): Promise<ISessionState> {
		this.markOpened(connectionId, sessionId, true);
		const input = await this.inputFor(sessionId);
		this._onDidLeaveGarbage.fire();
		const held = this.held.get(sessionId);
		if (held) {
			held.holders.add(connectionId);
			held.lastUsed = Date.now();
		}
		this.trim();
		// Bring every client to the current state first; then this one starts at the same revision.
		const current = this.patchers.get(sessionId);
		const trusted = current && this.unchanged.has(sessionId) && !input.controller.isRunning && Date.now() - (this.wholeDiffAt.get(sessionId) ?? 0) < UNCHANGED_TRUST_MS;
		const synced = trusted ? current : this.flush(sessionId);
		const fresh = !synced && !this.patchers.has(sessionId);
		const patcher = this.patcherFor(sessionId, input.messages);
		const last = input.messages.at(-1);
		const rest = {
			...(input.contextUsed !== undefined ? { contextUsed: input.contextUsed } : {}),
			...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
			running: last?.kind === 'agent' && !!last.activity?.streaming,
		};
		const state: ISessionState = { id: sessionId, rev: patcher.rev, messages: this.wireMessages(input.messages), ...rest };
		if (synced !== patcher && !fresh) {
			return state;
		}
		// The patcher holds each message's JSON as of this moment: the reply is put together from
		// those instead of serializing the transcript once more (see withResultJson).
		const head = JSON.stringify({ id: sessionId, rev: patcher.rev });
		return withResultJson(state, `${head.slice(0, -1)},"messages":${patcher.sentJson()},${JSON.stringify(rest).slice(1)}`);
	}

	/** The connections that have the chat open now. */
	holders(sessionId: string): ReadonlySet<number> {
		return this.held.get(sessionId)?.holders ?? NO_HOLDERS;
	}

	close(sessionId: string, connectionId: number): void {
		this.markOpened(connectionId, sessionId, false);
		const held = this.held.get(sessionId);
		if (held) {
			held.holders.delete(connectionId);
			held.lastUsed = Date.now();
			this.trim();
		}
	}

	private markOpened(connectionId: number, sessionId: string, open: boolean): void {
		let chats = this.opened.get(connectionId);
		if (open) {
			if (!chats) {
				chats = new Set();
				this.opened.set(connectionId, chats);
			}
			chats.add(sessionId);
		} else if (chats?.delete(sessionId) && !chats.size) {
			this.opened.delete(connectionId);
		}
	}

	/** Only these connections are still there: the others no longer hold or show any chat. */
	releaseExcept(live: ReadonlySet<number>): void {
		this.connections = new Set(live);
		for (const shows of [this.watching, this.opened]) {
			for (const connectionId of [...shows.keys()]) {
				if (!live.has(connectionId)) {
					shows.delete(connectionId);
				}
			}
		}
		for (const held of this.held.values()) {
			for (const holder of [...held.holders]) {
				if (!live.has(holder)) {
					held.holders.delete(holder);
				}
			}
		}
		this.trim();
	}

	skipCurrentRun(sessionId: string): void {
		this.current(sessionId)?.input.controller.skipCurrentRun();
	}

	/**
	 * A window cut the transcript before the message with `messageId` (an edited or retried prompt,
	 * a rewind). The window also tells the runtime how many prompts are left.
	 */
	async truncate(sessionId: string, messageId: string): Promise<void> {
		const input = await this.inputFor(sessionId);
		const messages = input.messages;
		const index = messages.findIndex(message => message.id === messageId && message.kind === 'user');
		const stub: IAgentUserMessage = { kind: 'user', id: messageId, text: '' };
		const removed = index >= 0 ? messages[index] : stub;
		if (index >= 0) {
			messages.splice(index);
		}
		input.recordTruncate(removed);
		this.flush(sessionId);
		this.trim();
	}

	/**
	 * A window changed a reply itself (stopped it, edited its plan): the server's copy takes the
	 * window's and records it, so it is the one every client and the history see.
	 */
	async recordAssistant(sessionId: string, message: IAgentAssistantMessage, final: boolean, status: AgentSessionStatus): Promise<void> {
		const input = await this.inputFor(sessionId);
		const index = input.messages.findIndex(candidate => candidate.kind === 'agent' && candidate.id === message.id);
		const target = index >= 0 ? reconcile(input.messages[index], message) as IAgentAssistantMessage : message;
		if (index >= 0) {
			input.messages[index] = target;
		}
		input.recordAssistant(target, final, status, agentMessagePlainText(target));
		this.flush(sessionId);
		this.trim();
	}

	/** Lets go of chats nobody holds, oldest first, beyond the cap; never one that is running. */
	private trim(): void {
		const loaded = [...this.held].filter(([, held]) => held.input);
		const idle = loaded
			.filter(([, held]) => !held.holders.size && !held.input!.controller.isRunning)
			.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
		for (let i = 0; i < loaded.length - MAX_HELD && i < idle.length; i++) {
			this.unload(idle[i][0], idle[i][1]);
		}
		this.scheduleUnload();
	}

	private unload(sessionId: string, held: IHeld): void {
		const input = held.input;
		held.input = undefined;
		if (!held.holders.size) {
			this.held.delete(sessionId);
		}
		if (input) {
			input.dispose();
			this._onDidLeaveGarbage.fire();
		}
	}

	/** When an idle chat may go; `undefined` for one at work, which is looked at again later. */
	private unloadAt(held: IHeld): number | undefined {
		return unloadTime(!!held.input?.controller.isRunning, held.holders.size > 0, held.lastUsed);
	}

	/** One timer, for the chat that may go first; none while no chat is loaded. */
	private scheduleUnload(): void {
		if (this._store.isDisposed) {
			return;
		}
		clearTimeout(this.unloadTimer);
		this.unloadTimer = undefined;
		const now = Date.now();
		let next = Infinity;
		for (const held of this.held.values()) {
			if (held.input) {
				next = Math.min(next, this.unloadAt(held) ?? now + UNLOAD_OPEN_AFTER_MS);
			}
		}
		if (next !== Infinity) {
			this.unloadTimer = setTimeout(() => {
				this.unloadTimer = undefined;
				const at = Date.now();
				for (const [sessionId, held] of [...this.held]) {
					if (held.input && (this.unloadAt(held) ?? Infinity) <= at) {
						this.unload(sessionId, held);
					}
				}
				this.scheduleUnload();
			}, Math.max(0, next - now));
		}
	}

	//#endregion
}

/** Where the current turn starts: its prompt. A streaming reply (steers included) comes after it. */
function currentTurnStart(messages: readonly IAgentMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].kind === 'user') {
			return i;
		}
	}
	return 0;
}
