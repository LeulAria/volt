/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AgentSessionAttention, AgentSessionStatus, IAgentForkOrigin, IAgentHistoryListOptions, IAgentHistoryService, IAgentImportedChat, IAgentSessionAppendAssistant, IAgentSessionDraft, IAgentSessionHandle, IAgentSessionLifecycle, IAgentSessionMeta, IAgentSessionTranscript, IAgentSessionTruncation, IAgentSessionWorkspace } from '../../voltRuntime/common/history/agentHistory.js';
import { describeWorkspace, matchesHistoryListOptions, parseAttachmentRef, searchSessions, sortSessions } from '../../voltRuntime/common/history/agentHistoryLog.js';
import { OptimisticEntityStore } from '../../voltRuntime/common/optimistic/optimisticEntityStore.js';
import { IVoltOptimisticService } from '../../voltRuntime/common/optimistic/voltOptimistic.js';
import { IVoltWindowScopeService } from '../../voltWindowScope/common/voltWindowScope.js';
import { IAgentServerClientService } from './agentServerClient.js';
import { bindOptimisticToAgentServer } from './agentServerOptimistic.js';

interface IHistoryMetaState {
	readonly onDisk: readonly string[];
	readonly pinnedWorkspaces: Readonly<Record<string, IAgentSessionWorkspace>>;
	readonly pinnedParents: Readonly<Record<string, string>>;
	readonly pinnedSubagents: readonly string[];
}

/** Attachment reads sent to the agent server at the same time: each answer is the whole file as base64. */
const ATTACHMENT_READS_AT_ONCE = 3;
/** Read attachments kept in the window, so the copies of one image in a chat share its bytes. */
const ATTACHMENT_CACHE_BYTES = 256 * 1024 * 1024;
/**
 * The server publishes its chat index a moment (50 ms) after it answers a change to it. A change
 * made here stays shown at most this long after the answer, until the index that has it arrives:
 * without the wait the row showed the old state between the two.
 */
const HISTORY_SETTLE_MS = 2000;
/** A draft goes to the server once typing paused this long, */
const DRAFT_SYNC_IDLE_MS = 700;
/** and at least this often while the user keeps typing. */
const DRAFT_SYNC_MAX_MS = 4000;

/** What a change made here does to a chat's index entry; the entry itself when it changes nothing. */
type MetaChange = (meta: IAgentSessionMeta) => IAgentSessionMeta | undefined;

/**
 * Chat history kept by the agent server, as this window sees it: the index is the mirrored
 * `history` collection, reads and writes of a chat's log are calls. Pins are applied here at once
 * (views read them back right away) and on the server.
 *
 * What the user does to a chat in a list (pin, archive, settle, snooze, mark read, rename, delete)
 * shows at once: the index read here is the mirror with this window's unanswered changes applied
 * (IVoltOptimisticService, the `history` store). Each chat's changes go to the server in the order
 * made; one that fails takes its own effect back and the others stay.
 */
export class RemoteAgentHistoryService extends Disposable implements IAgentHistoryService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidTruncate = this._register(new Emitter<IAgentSessionTruncation>());
	readonly onDidTruncate = this._onDidTruncate.event;
	readonly whenReady: Promise<void>;
	readonly currentWorkspace: IAgentSessionWorkspace;

	private readonly handles = new Map<string, RemoteSessionHandle>();
	private readonly localWorkspaces = new Map<string, IAgentSessionWorkspace>();
	private readonly localParents = new Map<string, string>();
	private readonly attachmentsDir: URI;
	/** Attachments read from the server, newest last: in-flight reads are shared, read ones kept up to {@link ATTACHMENT_CACHE_BYTES}. */
	private readonly attachments = new Map<string, { readonly read: Promise<{ bytes: Uint8Array; mime: string } | undefined>; size: number }>();
	private attachmentsSize = 0;
	private readonly attachmentReads = new Limiter<{ bytes: Uint8Array; mime: string } | undefined>(ATTACHMENT_READS_AT_ONCE);
	private readonly attachmentUploads = new Limiter<string>(1);
	/** This window's changes to chats' index entries that the server has not confirmed. */
	private readonly shown: OptimisticEntityStore<string, IAgentSessionMeta>;

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IVoltWindowScopeService private readonly windowScope: IVoltWindowScopeService,
		@IVoltOptimisticService private readonly optimistic: IVoltOptimisticService,
	) {
		super();
		this.whenReady = client.whenReady;
		this.currentWorkspace = describeWorkspace(workspaceContextService);
		// The server writes attachments into this profile's own user data, on this machine.
		this.attachmentsDir = joinPath(environmentService.userRoamingDataHome, 'agentSessions', 'attachments');
		bindOptimisticToAgentServer(optimistic, client);
		this.shown = optimistic.store<IAgentSessionMeta>('history');
		let fromServer = false;
		this._register(client.onDidChangeCollection(e => {
			if (e.col === 'history' && this.shown.hasPending()) {
				// The index that has an answered change arrived: the change's own copy goes (one event below).
				fromServer = true;
				try {
					for (const id of e.reset ? this.shown.pendingKeys() : e.keys) {
						this.shown.authoritativeChanged(id);
					}
				} finally {
					fromServer = false;
				}
			}
			if (e.col === 'history' || e.col === 'history.meta') {
				this._onDidChange.fire();
			}
		}));
		this._register(this.shown.onDidChange(() => {
			if (!fromServer) {
				this._onDidChange.fire();
			}
		}));
		this._register(windowScope.onDidChange(() => this._onDidChange.fire()));
	}

	private matches(meta: IAgentSessionMeta, options?: IAgentHistoryListOptions): boolean {
		return matchesHistoryListOptions(meta, options) && (!options?.inWindow || this.windowScope.showsSession(meta.id));
	}

	private get metaState(): IHistoryMetaState | undefined {
		return this.client.mirror.get<IHistoryMetaState>('history.meta', 'state');
	}

	private all(): IAgentSessionMeta[] {
		const metas = this.client.mirror.values<IAgentSessionMeta>('history');
		if (!this.shown.hasPending()) {
			return metas;
		}
		const shown: IAgentSessionMeta[] = [];
		for (const meta of metas) {
			const visible = this.shown.project(meta.id, meta);
			if (visible) {
				shown.push(visible);
			}
		}
		return shown;
	}

	list(options?: IAgentHistoryListOptions): IAgentSessionMeta[] {
		const sorted = sortSessions(this.all().filter(meta => this.matches(meta, options)));
		return options?.limit !== undefined ? sorted.slice(0, options.limit) : sorted;
	}

	search(query: string, options?: IAgentHistoryListOptions): IAgentSessionMeta[] {
		const ranked = searchSessions(this.all().filter(meta => this.matches(meta, options)), query, options);
		return options?.limit !== undefined ? ranked.slice(0, options.limit) : ranked;
	}

	get(id: string): IAgentSessionMeta | undefined {
		return this.shown.project(id, this.client.mirror.get<IAgentSessionMeta>('history', id));
	}

	has(id: string): boolean {
		if (this.handles.has(id)) {
			return true;
		}
		const known = this.client.mirror.get<IAgentSessionMeta>('history', id);
		if (known && !this.shown.project(id, known)) {
			// Deleted here, the server's answer still on its way.
			return false;
		}
		return !!known || !!this.metaState?.onDisk.includes(id);
	}

	/**
	 * Changes a chat's index entry: shown now, sent after the changes already on their way for this
	 * chat, and its own effect taken back if the server does not take it.
	 */
	private change(id: string, method: string, args: readonly unknown[], change: MetaChange, label: (title: string) => string): Promise<void> {
		const reduce = (meta: IAgentSessionMeta | undefined) => meta ? change(meta) : meta;
		return this.optimistic.change<IAgentSessionMeta, void>({
			store: this.shown,
			entity: id,
			lane: `history:${id}`,
			kind: `history.${method}`,
			payload: args,
			label: label(this.get(id)?.title || localize('voltHistory.change.untitled', "the chat")),
			reduce,
			// Already in the mirrored index (the answer came after it): nothing to wait for.
			awaitAuthoritativeMs: () => {
				const known = this.client.mirror.get<IAgentSessionMeta>('history', id);
				return equals(reduce(known), known) ? undefined : HISTORY_SETTLE_MS;
			},
			run: () => this.client.call<void>(`history.${method}`, id, ...args),
		});
	}

	open(id: string): IAgentSessionHandle {
		let handle = this.handles.get(id);
		if (!handle) {
			if (!this.client.mirror.has('history', id)) {
				// A chat the server does not know yet is one this window is starting.
				this.windowScope.claimSession(id);
			}
			handle = new RemoteSessionHandle(id, this.client, () => this.get(id), truncation => this._onDidTruncate.fire(truncation));
			this.handles.set(id, handle);
		}
		return handle;
	}

	/** Reads ahead only where logs are local; the agent server answers opens itself. */
	prefetch(_id: string): void { }

	readTranscript(id: string): Promise<IAgentSessionTranscript | undefined> {
		return this.client.call('history.readTranscript', id);
	}

	pinSessionWorkspace(id: string, workspace: IAgentSessionWorkspace): void {
		this.localWorkspaces.set(id, workspace);
		this.client.send('history.pinSessionWorkspace', id, workspace);
	}

	pinnedWorkspace(id: string): IAgentSessionWorkspace | undefined {
		return this.localWorkspaces.get(id) ?? this.metaState?.pinnedWorkspaces[id];
	}

	pinSessionParent(id: string, parentId: string, options?: { readonly subagent?: boolean }): void {
		this.localParents.set(id, parentId);
		this.client.send('history.pinSessionParent', id, parentId, options);
	}

	sessionParent(id: string): string | undefined {
		return this.localParents.get(id) ?? this.metaState?.pinnedParents[id] ?? this.get(id)?.parentId;
	}

	setPinned(id: string, pinned: boolean): Promise<void> {
		return this.change(id, 'setPinned', [pinned], meta => !!meta.pinned === pinned ? meta : { ...meta, pinned },
			title => pinned ? localize('voltHistory.change.pin', "Pinning \"{0}\"", title) : localize('voltHistory.change.unpin', "Unpinning \"{0}\"", title));
	}

	setArchived(id: string, archived: boolean): Promise<void> {
		return this.change(id, 'setArchived', [archived], meta => !!meta.archived === archived ? meta : { ...meta, archived, pinned: archived ? false : meta.pinned },
			title => archived ? localize('voltHistory.change.archive', "Archiving \"{0}\"", title) : localize('voltHistory.change.unarchive', "Unarchiving \"{0}\"", title));
	}

	setSettled(id: string, settled: boolean, options?: { readonly byUser?: boolean }): Promise<void> {
		const at = Date.now();
		return this.change(id, 'setSettled', [settled, options], meta => !!meta.settled === settled ? meta : {
			...meta,
			settled: settled || undefined,
			pinned: settled ? undefined : meta.pinned,
			unsettledAt: settled ? undefined : options?.byUser ? at : meta.unsettledAt,
			snoozed: settled ? undefined : meta.snoozed,
			snoozedUntil: settled ? undefined : meta.snoozedUntil,
			wokeAt: settled ? undefined : meta.wokeAt,
		}, title => settled ? localize('voltHistory.change.settle', "Settling \"{0}\"", title) : localize('voltHistory.change.unsettle', "Bringing \"{0}\" back", title));
	}

	setAutoSettle(id: string, enabled: boolean): Promise<void> { return this.client.call('history.setAutoSettle', id, enabled); }

	setSnoozed(id: string, snoozed: boolean, until?: number): Promise<void> {
		const snoozedUntil = snoozed ? until : undefined;
		return this.change(id, 'setSnoozed', [snoozed, until], meta => !!meta.snoozed === snoozed && meta.snoozedUntil === snoozedUntil ? meta : {
			...meta,
			snoozed: snoozed || undefined,
			snoozedUntil,
			settled: snoozed ? undefined : meta.settled,
			wokeAt: undefined,
		}, title => snoozed ? localize('voltHistory.change.snooze', "Snoozing \"{0}\"", title) : localize('voltHistory.change.wake', "Waking \"{0}\"", title));
	}

	restoreLifecycle(id: string, lifecycle: IAgentSessionLifecycle): Promise<void> {
		return this.change(id, 'restoreLifecycle', [lifecycle], meta => ({
			...meta,
			pinned: lifecycle.pinned,
			archived: lifecycle.archived,
			settled: lifecycle.settled,
			unsettledAt: lifecycle.unsettledAt,
			snoozed: lifecycle.snoozed,
			snoozedUntil: lifecycle.snoozedUntil,
			wokeAt: lifecycle.wokeAt,
		}), title => localize('voltHistory.change.undo', "Undoing the change to \"{0}\"", title));
	}

	setUnread(id: string, unread: boolean): Promise<void> {
		return this.change(id, 'setUnread', [unread], meta => !!meta.unread === unread ? meta : { ...meta, unread: unread || undefined },
			title => unread ? localize('voltHistory.change.unread', "Marking \"{0}\" unread", title) : localize('voltHistory.change.read', "Marking \"{0}\" read", title));
	}

	clearWoke(id: string): Promise<void> { return this.client.call('history.clearWoke', id); }

	/** Every unread chat reads as read now; one call, which the chats' own changes made meanwhile wait behind. */
	markAllRead(): Promise<void> {
		const ids = this.all().filter(meta => meta.unread).map(meta => meta.id);
		return this.optimistic.commands.enqueue<void>({
			kind: 'history.markAllRead',
			key: 'history:*',
			label: localize('voltHistory.change.markAllRead', "Marking all chats read"),
			apply: command => ids.forEach(id => this.shown.apply(id, `${command.opId}:${id}`, meta => meta?.unread ? { ...meta, unread: undefined } : meta)),
			settle: (command, outcome) => ids.forEach(id => {
				const opId = `${command.opId}:${id}`;
				if (outcome !== 'acknowledged') {
					this.shown.reject(opId);
				} else if (this.client.mirror.get<IAgentSessionMeta>('history', id)?.unread) {
					this.shown.ack(opId, { awaitAuthoritativeMs: HISTORY_SETTLE_MS });
				} else {
					this.shown.ack(opId);
				}
			}),
			run: () => this.client.call<void>('history.markAllRead'),
		}).result;
	}

	importChats(chats: readonly IAgentImportedChat[]): Promise<readonly string[]> { return this.client.call('history.importChats', chats); }
	adoptFromDisk(refresh?: readonly string[]): Promise<void> { return this.client.call('history.adoptFromDisk', refresh ?? []); }
	setAttention(id: string, attention: AgentSessionAttention | undefined): Promise<void> { return this.client.call('history.setAttention', id, attention); }
	settleRunning(id: string, status: Exclude<AgentSessionStatus, 'running' | 'idle'>): Promise<void> { return this.client.call('history.settleRunning', id, status); }

	rename(id: string, title: string | undefined): Promise<void> {
		const text = title?.trim();
		// A cleared name goes back to the one the server works out (the agent's, or the first prompt): shown when it answers.
		return this.change(id, 'rename', [title], meta => text && meta.title !== text ? { ...meta, title: text, customTitle: true } : meta,
			() => text ? localize('voltHistory.change.rename', "Renaming the chat to \"{0}\"", text) : localize('voltHistory.change.resetName', "Resetting the chat's name"));
	}

	setAgentTitle(id: string, title: string): Promise<void> { return this.client.call('history.setAgentTitle', id, title); }

	/** The chat leaves every list now. If the server cannot delete it, it is back and the promise rejects. */
	delete(id: string): Promise<void> {
		const handle = this.handles.get(id);
		this.handles.delete(id);
		return this.change(id, 'delete', [], () => undefined, title => localize('voltHistory.change.delete', "Deleting \"{0}\"", title)).catch(err => {
			// Still there: the log this window had open stays the one it writes to.
			if (handle && !this.handles.has(id)) {
				this.handles.set(id, handle);
			}
			throw err;
		});
	}

	/**
	 * One upload at a time, each in a task of its own: an upload encodes the whole file as base64 on
	 * this thread, and a prompt's dozen photos stored at once froze the window for a second or more.
	 */
	putAttachment(bytes: Uint8Array, mime: string): Promise<string> {
		return this.attachmentUploads.queue(async () => {
			await timeout(0);
			return this.client.call<string>('history.putAttachment', bytes, mime);
		});
	}

	/**
	 * One read per attachment, a few at a time. A chat whose prompt was recorded again by each restart
	 * repeats the same images in every copy: asking for all of them at once (270 reads of 4 MB images)
	 * ran the agent server out of memory, and the chat opened empty.
	 */
	getAttachment(ref: string): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
		const known = this.attachments.get(ref);
		if (known) {
			// Most recently used last.
			this.attachments.delete(ref);
			this.attachments.set(ref, known);
			return known.read;
		}
		const entry = { read: this.attachmentReads.queue(() => this.client.call<{ bytes: Uint8Array; mime: string } | undefined>('history.getAttachment', ref)), size: 0 };
		this.attachments.set(ref, entry);
		entry.read.then(attachment => {
			if (!attachment) {
				// Not stored (yet): the next ask reads again.
				if (this.attachments.get(ref) === entry) {
					this.attachments.delete(ref);
				}
				return;
			}
			entry.size = attachment.bytes.byteLength;
			this.attachmentsSize += entry.size;
			for (const [oldest, cached] of this.attachments) {
				if (this.attachmentsSize <= ATTACHMENT_CACHE_BYTES || cached === entry) {
					break;
				}
				if (cached.size) {
					this.attachments.delete(oldest);
					this.attachmentsSize -= cached.size;
				}
			}
		}, () => {
			if (this.attachments.get(ref) === entry) {
				this.attachments.delete(ref);
			}
		});
		return entry.read;
	}

	attachmentResource(ref: string): URI | undefined {
		const parsed = parseAttachmentRef(ref);
		return parsed ? joinPath(this.attachmentsDir, parsed.fileName) : undefined;
	}

	async flushAll(): Promise<void> {
		await Promise.all([...this.handles.values()].map(handle => handle.flush()));
	}
}

/** One chat's log on the server. Writes are sent in order; reads ask the server. */
class RemoteSessionHandle implements IAgentSessionHandle {

	private chain: Promise<unknown> = Promise.resolve();
	/** The newest draft not sent yet (`draft` undefined: the draft was cleared). */
	private draftWaiting: { readonly draft: Omit<IAgentSessionDraft, 'updatedAt'> | undefined } | undefined;
	private draftTimer: ReturnType<typeof setTimeout> | undefined;
	private draftWaitingSince = 0;
	private draftInFlight = false;

	constructor(
		readonly id: string,
		private readonly client: IAgentServerClientService,
		private readonly readMeta: () => IAgentSessionMeta | undefined,
		private readonly didTruncate: (truncation: IAgentSessionTruncation) => void,
	) { }

	get meta(): IAgentSessionMeta | undefined {
		return this.readMeta();
	}

	load(): Promise<IAgentSessionTranscript> {
		return this.client.call('history.handle.load', this.id);
	}

	loadDraft(): Promise<IAgentSessionDraft | undefined> {
		return this.client.call('history.handle.loadDraft', this.id);
	}

	appendUser(turn: string, text: string, message: unknown): void {
		this.write('appendUser', turn, text, message);
	}

	appendAssistant(entry: IAgentSessionAppendAssistant): void {
		this.write('appendAssistant', entry);
	}

	truncate(fromTurn: string): void {
		// The turns it drops, read before the write lands, for listeners such as the usage ledger.
		const next = this.chain.then(async () => {
			const turns = (await this.load().catch(() => undefined))?.turns ?? [];
			await this.client.call('history.handle.truncate', this.id, fromTurn);
			const index = turns.findIndex(turn => turn.id === fromTurn);
			if (index >= 0) {
				this.didTruncate({ sessionId: this.id, index, turns: turns.slice(index) });
			}
		});
		this.chain = next.catch(() => undefined);
	}

	setMeta(meta: { title?: string; agentTitle?: string; mode?: string; model?: string; worktreePath?: string; worktreeBranch?: string; forkOf?: IAgentForkOrigin }): void {
		this.write('setMeta', meta);
	}

	/**
	 * The draft is the window's own while it is typed: it goes to the server once typing pauses
	 * ({@link DRAFT_SYNC_IDLE_MS}), at least every {@link DRAFT_SYNC_MAX_MS}, and only the newest
	 * one. Each save used to be a call carrying the whole draft, several a second while typing, all
	 * queued behind one another on a slow link. A cleared draft (sent, or emptied) goes at once.
	 */
	saveDraft(draft: Omit<IAgentSessionDraft, 'updatedAt'> | undefined): void {
		const now = Date.now();
		if (!this.draftWaiting) {
			this.draftWaitingSince = now;
		}
		this.draftWaiting = { draft };
		if (this.draftTimer !== undefined) {
			clearTimeout(this.draftTimer);
			this.draftTimer = undefined;
		}
		const delay = draft === undefined ? 0 : Math.min(DRAFT_SYNC_IDLE_MS, this.draftWaitingSince + DRAFT_SYNC_MAX_MS - now);
		if (delay <= 0) {
			this.sendDraft(false);
			return;
		}
		this.draftTimer = setTimeout(() => {
			this.draftTimer = undefined;
			this.sendDraft(false);
		}, delay);
	}

	/** Sends the waiting draft. Not while one is on its way, unless `now`: the newest goes when that one is answered. */
	private sendDraft(now: boolean): void {
		if (this.draftTimer !== undefined) {
			clearTimeout(this.draftTimer);
			this.draftTimer = undefined;
		}
		const waiting = this.draftWaiting;
		if (!waiting || (this.draftInFlight && !now)) {
			return;
		}
		this.draftWaiting = undefined;
		this.draftInFlight = true;
		void this.written('saveDraft', waiting.draft).finally(() => {
			this.draftInFlight = false;
			if (this.draftWaiting && this.draftTimer === undefined) {
				this.sendDraft(false);
			}
		});
	}

	flush(): Promise<void> {
		// What was typed last is written first.
		this.sendDraft(true);
		return this.chain.then(() => this.client.call('history.handle.flush', this.id));
	}

	close(): Promise<void> {
		return this.flush();
	}

	private write(method: string, ...args: unknown[]): void {
		void this.written(method, ...args);
	}

	/** As {@link write}; resolves once the server answered it, also when it failed. */
	private written(method: string, ...args: unknown[]): Promise<unknown> {
		const next = this.chain.then(() => this.client.call(`history.handle.${method}`, this.id, ...args));
		this.chain = next.catch(() => undefined);
		return this.chain;
	}
}
