/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findLast } from '../../../../../base/common/arraysFind.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { hashAsync } from '../../../../../base/common/hash.js';
import { runWhenGlobalIdle } from '../../../../../base/common/async.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILifecycleService } from '../../../lifecycle/common/lifecycle.js';
import { IAgentWorktreeService } from '../../common/git/agentWorktree.js';
import { IVoltWindowScopeService } from '../../../voltWindowScope/common/voltWindowScope.js';
import { IVoltSessionContextService } from '../../common/sessionContext.js';
import { workspaceForProject } from '../sessionContextService.js';
import {
	AGENT_HISTORY_FORMAT_VERSION,
	AgentHistoryEntry,
	AgentHistoryRecord,
	AgentSessionAttention,
	AgentSessionStatus,
	IAgentAssistantEntry,
	IAgentForkOrigin,
	IAgentHistoryIndex,
	IAgentHistoryListOptions,
	IAgentHistoryService,
	IAgentImportedChat,
	IAgentSessionAppendAssistant,
	IAgentSessionDraft,
	IAgentSessionHandle,
	IAgentSessionHeader,
	IAgentSessionLifecycle,
	IAgentSessionMeta,
	IAgentSessionTranscript,
	IAgentSessionTruncation,
	IAgentSessionWorkspace,
} from '../../common/history/agentHistory.js';
import {
	attachmentFileName,
	attachmentRef,
	compactRecords,
	createEmptyIndex,
	decodeLog,
	clampSummary,
	deriveMeta,
	describeWorkspace,
	IAgentHistoryExport,
	matchesHistoryListOptions,
	derivePreview,
	deriveTitle,
	encodeRecord,
	encodeRecords,
	foldTranscript,
	isMarkupOnlyTitle,
	metaAfterEntry,
	normalizeIndex,
	parseAttachmentRef,
	workspaceMetaFields,
	searchSessions,
	settleIndexAfterRestart,
	deriveStatus,
	shouldCompact,
	sortSessions,
} from '../../common/history/agentHistoryLog.js';

const ROOT_DIR = 'agentSessions';
const SESSIONS_DIR = 'sessions';
const ATTACHMENTS_DIR = 'attachments';
/** How long a read-ahead chat log stays decoded when nothing opens it. */
const PREFETCH_TTL_MS = 30_000;
/** Read-ahead chat logs kept at once; the oldest goes first. */
const MAX_PREFETCHED = 4;
const INDEX_FILE = 'index.json';
const LOG_EXT = '.jsonl';
const DRAFT_EXT = '.draft.json';
/** The reply still streaming, beside its log: one record, rewritten on its own. */
const PARTIAL_EXT = '.partial.json';
const ATOMIC = { atomic: { postfix: '.tmp' } } as const;

/** Batching window for write-behind appends. Later appends join without resetting it. */
const APPEND_WINDOW_MS = 200;
/** Longest a prompt or a finished reply waits for an idle moment before it is written. */
const FLUSH_SOON_MS = 250;
const INDEX_WINDOW_MS = 400;
const DRAFT_WINDOW_MS = 600;
/** Longest single wait for a snooze to end; setTimeout cannot count past ~24.8 days. */
const SNOOZE_TIMER_MAX_MS = 86_400_000;

/** Appends `text` to `file` and makes it durable before resolving (the agent server's `fs`). */
export type AgentHistoryAppender = (file: URI, text: string) => Promise<void>;

let historyAppender: AgentHistoryAppender | undefined;

/**
 * The agent server writes chat logs on a real disk, where an append is reliable: it sets this so a
 * turn appends its records instead of rewriting the whole log. Unset (a window's vscode-userdata
 * provider, whose offset appends were unreliable), every write is an atomic rewrite.
 */
export function setAgentHistoryAppender(appender: AgentHistoryAppender | undefined): void {
	historyAppender = appender;
}

function isNotFound(err: unknown): boolean {
	return err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND;
}

function safeSessionId(id: string): string | undefined {
	return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? id : undefined;
}

/**
 * A serial write queue: work runs one at a time, in order, and errors never
 * poison later work.
 */
class WriteQueue {
	private tail: Promise<void> = Promise.resolve();

	run<T>(work: () => Promise<T>): Promise<T> {
		const next = this.tail.then(work, work);
		this.tail = next.then(() => undefined, () => undefined);
		return next;
	}

	get idle(): Promise<void> {
		return this.tail;
	}
}

/** A streaming reply's latest snapshot: its stored form, kept as text (it is not parsed back). */
interface IPartialRecord {
	readonly turn: string;
	readonly at: number;
	readonly encoded: string;
	written: boolean;
}

class SessionHandle implements IAgentSessionHandle {

	private header: IAgentSessionHeader;
	private entries: AgentHistoryEntry[] = [];
	/** Encoded eagerly so later mutation of a live message object cannot leak into the log. */
	private pending: string[] = [];
	/** Each frozen record's line, so a rewrite does not encode a whole chat (file contents included) again. */
	private readonly encodedRecords = new WeakMap<object, string>();
	/**
	 * The reply still streaming, as last recorded. Its snapshots go to a small file beside the log
	 * (written at most once per append window), not into the log: a save writes that reply alone,
	 * not the whole chat, and tells no one (the session's title and preview do not change). The
	 * final record replaces it; a reload before that reads it back (doLoad).
	 */
	private partial: IPartialRecord | undefined;
	/** What the streaming reply last said it is doing: the index's summary until the reply is recorded. */
	private liveSummary: { readonly turn: string; readonly text: string } | undefined;
	private partialTimer: ReturnType<typeof setTimeout> | undefined;
	/** A partial file may be on disk; it goes once the log holds what it had. */
	private partialOnDisk = false;
	private loaded: Promise<IAgentSessionTranscript> | undefined;
	private transcript: IAgentSessionTranscript | undefined;
	private recordCount = 0;
	private damaged = false;
	private materialized = false;
	private appendTimer: ReturnType<typeof setTimeout> | undefined;
	private flushIdle: IDisposable | undefined;
	private draftTimer: ReturnType<typeof setTimeout> | undefined;
	private pendingDraft: IAgentSessionDraft | null | undefined;
	private readonly queue = new WriteQueue();
	private closed = false;
	private closing: Promise<void> | undefined;

	constructor(
		readonly id: string,
		private readonly logFile: URI,
		private readonly draftFile: URI,
		private readonly partialFile: URI,
		private readonly service: AgentHistoryService,
		existsOnDisk: boolean,
		/** Resolves once a previous handle for the same id has finished writing. */
		private readonly barrier: Promise<void> | undefined,
	) {
		this.materialized = existsOnDisk;
		this.header = {
			type: 'header',
			version: AGENT_HISTORY_FORMAT_VERSION,
			id,
			createdAt: service.get(id)?.createdAt ?? Date.now(),
			workspace: service.projectWorkspace(id) ?? service.currentWorkspace,
			...(service.sessionParent(id) ? { parentId: service.sessionParent(id) } : {}),
			...(service.isSubagentSession(id) ? { subagent: true } : {}),
		};
	}

	/**
	 * A new chat can be bound after the handle exists and before the first append. A saved chat
	 * keeps its project, except one saved without any (see {@link AgentHistoryService.projectWorkspace}).
	 */
	adoptWorkspace(workspace: IAgentSessionWorkspace): void {
		if (!this.materialized) {
			this.header = { ...this.header, workspace };
			return;
		}
		// Not read yet: the load repairs the header.
		if (this.transcript && !this.header.workspace.folders.length && workspace.folders.length) {
			this.repairWorkspace(workspace);
			void this.queue.run(() => this.rewrite()).catch(err => this.service.logService.warn(`[agent history] failed to save the project of ${this.logFile.toString()}`, err));
		}
	}

	/** A chat saved without a project (Untitled) takes the one it runs in. The caller rewrites the log. */
	private repairWorkspace(workspace: IAgentSessionWorkspace): void {
		this.header = { ...this.header, workspace };
		this.transcript = foldTranscript(this.header, this.entries);
		const meta = this.meta;
		if (meta) {
			this.service.updateMeta({ ...meta, ...workspaceMetaFields(workspace) });
		}
	}

	adoptParent(parentId: string, subagent: boolean): void {
		if (this.materialized) {
			return;
		}
		this.header = { ...this.header, parentId, ...(subagent ? { subagent: true } : {}) };
	}

	get meta(): IAgentSessionMeta | undefined {
		return this.service.get(this.id);
	}

	async load(): Promise<IAgentSessionTranscript> {
		if (!this.loaded) {
			this.loaded = this.doLoad();
		}
		const loaded = await this.loaded;
		// Later calls see appends made since the file was read, and the reply still streaming.
		const transcript = this.transcript ?? loaded;
		const partial = this.partial && parsePartial(this.partial.encoded);
		return partial ? foldTranscript(this.header, [...this.entries, partial]) : transcript;
	}

	private async doLoad(): Promise<IAgentSessionTranscript> {
		await this.barrier;
		if (this.materialized) {
			try {
				const content = await this.service.fileService.readFile(this.logFile);
				const decoded = decodeLog(content.value.buffer);
				if (decoded.header) {
					this.header = decoded.header;
				}
				// A reply that was streaming when the window went away: its last snapshot, unless the
				// log already has that reply as recent (or final).
				const partial = await this.readPartial();
				const logged = partial && findLast(decoded.entries, (entry): entry is IAgentAssistantEntry => entry.type === 'agent' && entry.turn === partial.turn);
				const restored = partial && (!logged || (!logged.final && logged.at < partial.at)) ? [partial] : [];
				// Appends that raced the load stay after the stored entries.
				this.entries = [...decoded.entries, ...restored, ...this.entries];
				this.recordCount = decoded.recordCount;
				this.damaged = decoded.damaged;
				if (!decoded.header) {
					// Unreadable header: rewrite with a fresh one so the log stays usable.
					this.damaged = true;
				}
			} catch (err) {
				if (!isNotFound(err)) {
					this.service.logService.warn(`[agent history] failed to read ${this.logFile.toString()}`, err);
				}
				this.materialized = false;
			}
		}
		this.transcript = foldTranscript(this.header, this.entries);
		const project = this.materialized && !this.header.workspace.folders.length ? this.service.projectWorkspace(this.id) : undefined;
		const relabel = project?.folders.length ? project : undefined;
		if (relabel) {
			this.repairWorkspace(relabel);
		}
		if (this.materialized && (this.damaged || relabel)) {
			// Runs outside the write queue on purpose: queued work awaits load()
			// before touching the file, so nesting here would deadlock.
			await this.rewrite().catch(err => this.service.logService.warn(`[agent history] repair failed for ${this.logFile.toString()}`, err));
		}
		return this.transcript;
	}

	async loadDraft(): Promise<IAgentSessionDraft | undefined> {
		if (this.pendingDraft !== undefined) {
			return this.pendingDraft ?? undefined;
		}
		try {
			const content = await this.service.fileService.readFile(this.draftFile);
			const value = JSON.parse(content.value.toString()) as Partial<IAgentSessionDraft> | null;
			if (value && typeof value.text === 'string') {
				return { text: value.text, mentions: Array.isArray(value.mentions) ? value.mentions : undefined, queue: Array.isArray(value.queue) ? value.queue : undefined, updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0 };
			}
		} catch (err) {
			if (!isNotFound(err)) {
				this.service.logService.warn(`[agent history] failed to read draft ${this.draftFile.toString()}`, err);
			}
		}
		return undefined;
	}

	appendUser(turn: string, text: string, message: unknown): void {
		this.append({ type: 'user', turn, at: Date.now(), text, message });
		this.flushSoon();
	}

	appendAssistant(entry: IAgentSessionAppendAssistant): void {
		if (!entry.final) {
			this.recordPartial(entry);
			return;
		}
		this.dropPartial();
		this.liveSummary = undefined;
		this.append({ type: 'agent', at: Date.now(), ...entry });
		this.flushSoon();
	}

	noteLiveSummary(turn: string, summary: string | undefined): void {
		if (this.closed) {
			return;
		}
		const text = summary?.trim() ? clampSummary(summary.trim()) : undefined;
		this.liveSummary = text ? { turn, text } : undefined;
		const meta = this.meta;
		if (meta && text) {
			this.service.updateMeta(this.withLiveSummary(meta));
		}
	}

	/** The streaming reply speaks for its turn until it is recorded: a title or model change must not blank the row. */
	private withLiveSummary(meta: IAgentSessionMeta): IAgentSessionMeta {
		const live = this.liveSummary;
		const last = this.transcript?.turns.at(-1);
		return live && last && last.id === live.turn && !last.assistant && meta.summary !== live.text ? { ...meta, summary: live.text } : meta;
	}

	/**
	 * A prompt or a finished reply is written once the frame that shows it has painted (at most
	 * {@link FLUSH_SOON_MS} later): writing a long chat's log builds megabytes of text on this thread,
	 * which used to land between the send and the frame that draws it.
	 */
	private flushSoon(): void {
		if (this.flushIdle || this.closed) {
			return;
		}
		this.flushIdle = runWhenGlobalIdle(() => {
			this.flushIdle = undefined;
			void this.flush();
		}, FLUSH_SOON_MS);
	}

	private recordPartial(entry: IAgentSessionAppendAssistant): void {
		if (this.closed) {
			return;
		}
		const record: IAgentAssistantEntry = { type: 'agent', at: Date.now(), ...entry };
		let encoded: string;
		try {
			encoded = encodeRecord(record);
		} catch (err) {
			this.service.logService.warn(`[agent history] reply snapshot was not JSON-serializable, storing a safe subset`, err);
			encoded = encodeRecord({ ...record, message: undefined });
		}
		this.partial = { turn: entry.turn, at: record.at, encoded, written: false };
		if (this.partialTimer === undefined) {
			this.partialTimer = setTimeout(() => {
				this.partialTimer = undefined;
				void this.queue.run(() => this.writePartial());
			}, APPEND_WINDOW_MS);
		}
	}

	/** The final record is in: the snapshot is no longer needed (its file goes with the next rewrite). */
	private dropPartial(): void {
		if (this.partialTimer !== undefined) {
			clearTimeout(this.partialTimer);
			this.partialTimer = undefined;
		}
		this.partial = undefined;
	}

	private async writePartial(): Promise<void> {
		const partial = this.partial;
		if (!partial || partial.written) {
			return;
		}
		partial.written = true;
		try {
			await this.service.ensureDirectories();
			await this.service.fileService.writeFile(this.partialFile, VSBuffer.fromString(partial.encoded), ATOMIC);
			this.partialOnDisk = true;
		} catch (err) {
			partial.written = false;
			this.service.logService.error(`[agent history] failed to write ${this.partialFile.toString()}`, err);
		}
	}

	private async readPartial(): Promise<IAgentAssistantEntry | undefined> {
		try {
			const content = await this.service.fileService.readFile(this.partialFile);
			this.partialOnDisk = true;
			return parsePartial(content.value.toString());
		} catch (err) {
			if (!isNotFound(err)) {
				this.service.logService.warn(`[agent history] failed to read ${this.partialFile.toString()}`, err);
			}
			return undefined;
		}
	}

	truncate(fromTurn: string): void {
		const turns = this.transcript?.turns ?? [];
		const index = turns.findIndex(turn => turn.id === fromTurn);
		this.append({ type: 'truncate', at: Date.now(), from: fromTurn });
		if (index >= 0 && !this.closed) {
			this.service.didTruncate({ sessionId: this.id, index, turns: turns.slice(index) });
		}
	}

	setMeta(meta: { title?: string; agentTitle?: string; mode?: string; model?: string; worktreePath?: string; worktreeBranch?: string; forkOf?: IAgentForkOrigin }): void {
		// A stored chat nobody has opened yet (a branch rename reaching every chat in the worktree):
		// read its log first, or its record is worked out from no turns and reads as a draft.
		if (this.materialized && !this.loaded) {
			void this.load().then(() => this.append({ type: 'meta', at: Date.now(), ...meta }), () => undefined);
			return;
		}
		this.append({ type: 'meta', at: Date.now(), ...meta });
	}

	private append(entry: AgentHistoryEntry): void {
		if (this.closed) {
			return;
		}
		// Freeze now: the editor keeps mutating the live message, and a later
		// rewrite must not JSON.stringify those objects (or lose the turn).
		const { encoded, snapshot } = this.freezeEntry(entry);
		this.entries.push(snapshot);
		this.pending.push(encoded);
		this.transcript = foldTranscript(this.header, this.entries);
		this.service.updateMeta(this.withLiveSummary(metaAfterEntry(deriveMeta(this.transcript, this.meta), snapshot)));
		if (this.appendTimer === undefined) {
			this.appendTimer = setTimeout(() => {
				this.appendTimer = undefined;
				void this.drain();
			}, APPEND_WINDOW_MS);
		}
	}

	private freezeEntry(entry: AgentHistoryEntry): { encoded: string; snapshot: AgentHistoryEntry } {
		try {
			const encoded = encodeRecord(entry);
			const snapshot = JSON.parse(encoded) as AgentHistoryEntry;
			this.encodedRecords.set(snapshot, encoded);
			return { encoded, snapshot };
		} catch (err) {
			this.service.logService.warn(`[agent history] record was not JSON-serializable, storing a safe subset`, err);
			const safe = entry.type === 'user' || entry.type === 'agent' ? { ...entry, message: undefined } : entry;
			const encoded = encodeRecord(safe);
			return { encoded, snapshot: safe };
		}
	}

	/** A record's line, encoded once per record object (a stored entry's object never changes). */
	private encodeCached(record: AgentHistoryRecord): string {
		let encoded = this.encodedRecords.get(record);
		if (encoded === undefined) {
			encoded = encodeRecord(record);
			this.encodedRecords.set(record, encoded);
		}
		return encoded;
	}

	saveDraft(draft: Omit<IAgentSessionDraft, 'updatedAt'> | undefined): void {
		if (this.closed) {
			return;
		}
		const next = draft && (draft.text.trim() || draft.queue?.length) ? { ...draft, updatedAt: Date.now() } : null;
		this.pendingDraft = next;
		const hasDraft = !!next;
		const meta = this.meta ?? deriveMeta(this.transcript ?? foldTranscript(this.header, this.entries));
		let updated: IAgentSessionMeta = { ...meta, hasDraft };
		if (meta.turnCount === 0 && !meta.customTitle) {
			// A session that only has a draft is listed by that draft.
			const text = next?.text ?? '';
			updated = { ...updated, title: deriveTitle(text), preview: derivePreview(text), updatedAt: hasDraft ? Date.now() : meta.updatedAt };
		}
		this.service.updateMeta(updated);
		if (this.draftTimer === undefined) {
			this.draftTimer = setTimeout(() => {
				this.draftTimer = undefined;
				void this.queue.run(() => this.writeDraft());
			}, DRAFT_WINDOW_MS);
		}
	}

	private async writeDraft(): Promise<void> {
		const draft = this.pendingDraft;
		if (draft === undefined) {
			return;
		}
		this.pendingDraft = undefined;
		try {
			if (draft === null) {
				await this.service.fileService.del(this.draftFile).catch(err => { if (!isNotFound(err)) { throw err; } });
			} else {
				await this.service.ensureDirectories();
				await this.service.fileService.writeFile(this.draftFile, VSBuffer.fromString(JSON.stringify(draft)), ATOMIC);
			}
		} catch (err) {
			this.service.logService.error(`[agent history] failed to write draft ${this.draftFile.toString()}`, err);
		}
	}

	async flush(): Promise<void> {
		this.flushIdle?.dispose();
		this.flushIdle = undefined;
		if (this.appendTimer !== undefined) {
			clearTimeout(this.appendTimer);
			this.appendTimer = undefined;
		}
		if (this.partialTimer !== undefined) {
			clearTimeout(this.partialTimer);
			this.partialTimer = undefined;
			void this.queue.run(() => this.writePartial());
		}
		if (this.draftTimer !== undefined) {
			clearTimeout(this.draftTimer);
			this.draftTimer = undefined;
			void this.queue.run(() => this.writeDraft());
		}
		await this.drain();
		await this.queue.idle;
	}

	private drain(): Promise<void> {
		return this.queue.run(async () => {
			if (!this.pending.length) {
				return;
			}
			if (this.materialized && !this.loaded) {
				// Never append to a log we have not read: the header and offsets must be known first.
				await this.load();
			}
			const batch = this.pending;
			this.pending = [];
			try {
				await this.writeBatch(batch);
			} catch (err) {
				// Keep the batch, in order, ahead of anything appended since; the next drain retries.
				this.pending = [...batch, ...this.pending];
				this.service.logService.error(`[agent history] failed to append to ${this.logFile.toString()}`, err);
				throw err;
			}
		});
	}

	private async writeBatch(batch: readonly string[]): Promise<void> {
		// Append where it is reliable (the agent server's disk) to a log that is on disk and sound,
		// unless enough of it is stale that a rewrite should compact it anyway.
		const append = historyAppender;
		if (append && batch.length && this.logFile.scheme === 'file' && this.materialized && !this.damaged) {
			const effective = compactRecords(this.transcript ?? foldTranscript(this.header, this.entries)).length;
			if (!shouldCompact(this.recordCount + batch.length, effective, false)) {
				await append(this.logFile, batch.join(''));
				this.recordCount += batch.length;
				await this.dropPartialFile();
				this.service.rememberOnDisk(this.id);
				return;
			}
		}
		// Atomic rewrite on vscode-userdata: offset appends on that provider can
		// succeed without the new bytes being readable after a reload.
		await this.rewrite();
	}

	/** The log holds the reply the partial file kept (or that reply was dropped): the file goes. */
	private async dropPartialFile(): Promise<void> {
		if (!this.partialOnDisk || this.partial) {
			return;
		}
		this.partialOnDisk = false;
		await this.service.fileService.del(this.partialFile).catch(err => {
			if (!isNotFound(err)) {
				this.service.logService.warn(`[agent history] failed to delete ${this.partialFile.toString()}`, err);
			}
		});
	}

	/** Atomically rewrite the log with only the effective records. */
	private async rewrite(): Promise<void> {
		// Records appended while the write is in flight are not in this snapshot; keep them
		// (in `entries` and `pending`) so the next drain writes them instead of losing them.
		const entriesAtStart = this.entries.length;
		const pendingAtStart = this.pending.length;
		const transcript = this.transcript ?? foldTranscript(this.header, this.entries);
		const records: AgentHistoryRecord[] = compactRecords(transcript);
		let text = '';
		for (const record of records) {
			text += this.encodeCached(record);
		}
		await this.service.ensureDirectories();
		await this.service.fileService.writeFile(this.logFile, VSBuffer.fromString(text), ATOMIC);
		await this.dropPartialFile();
		const arrived = this.entries.slice(entriesAtStart);
		this.entries = [...records.filter((record): record is AgentHistoryEntry => record.type !== 'header'), ...arrived];
		this.pending = this.pending.slice(pendingAtStart);
		this.recordCount = records.length + arrived.length;
		this.damaged = false;
		this.materialized = true;
		this.service.rememberOnDisk(this.id);
	}

	close(): Promise<void> {
		if (this.closing) {
			return this.closing;
		}
		this.closed = true;
		this.closing = (async () => {
			await this.flush();
			if (this.materialized) {
				const effective = compactRecords(this.transcript ?? foldTranscript(this.header, this.entries)).length;
				if (shouldCompact(this.recordCount, effective, this.damaged)) {
					await this.queue.run(() => this.rewrite().catch(err => this.service.logService.warn(`[agent history] compaction failed for ${this.logFile.toString()}`, err)));
				}
			}
		})().catch(() => undefined);
		this.service.releaseHandle(this, this.closing);
		return this.closing;
	}

	/** Discard without writing (used by delete). */
	abandon(): void {
		this.closed = true;
		this.dropPartial();
		if (this.appendTimer !== undefined) {
			clearTimeout(this.appendTimer);
		}
		if (this.draftTimer !== undefined) {
			clearTimeout(this.draftTimer);
		}
		this.pending = [];
		this.pendingDraft = undefined;
	}

	get idle(): Promise<void> {
		return this.queue.idle;
	}
}

export class AgentHistoryService extends Disposable implements IAgentHistoryService {

	declare readonly _serviceBrand: undefined;

	private readonly root: URI;
	private readonly sessionsDir: URI;
	private readonly attachmentsDir: URI;
	private readonly indexFile: URI;

	private readonly sessions = new Map<string, IAgentSessionMeta>();
	private readonly onDisk = new Set<string>();
	private readonly handles = new Map<string, SessionHandle>();
	private readonly pinnedWorkspaces = new Map<string, IAgentSessionWorkspace>();
	private readonly pinnedParents = new Map<string, string>();
	private readonly pinnedSubagents = new Set<string>();
	private readonly closing = new Map<string, Promise<void>>();
	/** Handles read ahead by {@link prefetch} that nothing has opened yet, oldest first, with their release timers. */
	private readonly prefetched = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly indexQueue = new WriteQueue();
	private indexTimer: ReturnType<typeof setTimeout> | undefined;
	private indexDirty = false;
	/**
	 * Entries set or removed here since the last index write. Every window writes the one index,
	 * so a write keeps what other windows wrote and replaces only these.
	 */
	private readonly changedHere = new Set<string>();
	/** Chats deleted in this window; picking up other windows' chats must not bring them back. */
	private readonly deletedHere = new Set<string>();
	private snoozeTimer: ReturnType<typeof setTimeout> | undefined;
	private directoriesReady: Promise<void> | undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private readonly _onDidTruncate = this._register(new Emitter<IAgentSessionTruncation>());
	readonly onDidTruncate: Event<IAgentSessionTruncation> = this._onDidTruncate.event;
	readonly whenReady: Promise<void>;
	readonly currentWorkspace: IAgentSessionWorkspace;

	constructor(
		@IFileService public readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService public readonly logService: ILogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoltWindowScopeService private readonly windowScope: IVoltWindowScopeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
	) {
		super();
		this.root = joinPath(environmentService.userRoamingDataHome, ROOT_DIR);
		this.sessionsDir = joinPath(this.root, SESSIONS_DIR);
		this.attachmentsDir = joinPath(this.root, ATTACHMENTS_DIR);
		this.indexFile = joinPath(this.root, INDEX_FILE);
		this.currentWorkspace = describeWorkspace(workspaceContextService);
		this.whenReady = this.loadIndex();
		// Lists asked for `inWindow` change with the scopes.
		this._register(windowScope.onDidChange(() => this._onDidChange.fire()));
		// A New Window closed: the chats it started are this window's now.
		this._register(windowScope.onDidEndScopes(() => void this.adoptFromDisk()));
		this._register(lifecycleService.onWillShutdown(e => e.join(this.flushAll(), { id: 'volt.agentHistory', label: 'Saving agent history' })));
		this._register(toDisposable(() => {
			for (const timer of this.prefetched.values()) {
				clearTimeout(timer);
			}
			this.prefetched.clear();
		}));
		this._register(toDisposable(() => {
			if (this.indexTimer !== undefined) {
				clearTimeout(this.indexTimer);
			}
			if (this.snoozeTimer !== undefined) {
				clearTimeout(this.snoozeTimer);
			}
		}));
	}

	//#region Index

	private async loadIndex(): Promise<void> {
		let index: IAgentHistoryIndex | undefined;
		try {
			const content = await this.fileService.readFile(this.indexFile);
			index = normalizeIndex(JSON.parse(content.value.toString()));
			if (!index) {
				this.logService.warn('[agent history] index unreadable, rebuilding from logs');
			}
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn('[agent history] failed to read index, rebuilding from logs', err);
			}
		}
		const files = await this.listLogFiles();
		for (const id of files) {
			this.onDisk.add(id);
		}
		let rebuilt = false;
		if (!index) {
			index = createEmptyIndex();
			rebuilt = true;
		}
		const indexed = index.sessions.map(meta => meta.id);
		// The index is written on a short debounce; a log is flushed as soon as a reply is final. A
		// window that closed in between left the index saying "running" for a turn that finished.
		const indexedRunning = index.sessions.filter(meta => meta.status === 'running').map(meta => meta.id);
		index = settleIndexAfterRestart(index);
		for (const meta of index.sessions) {
			if (this.onDisk.has(meta.id) || meta.turnCount === 0) {
				this.sessions.set(meta.id, meta);
			} else {
				rebuilt = true; // log vanished; drop the stale entry
			}
		}
		const missing = files.filter(id => !this.sessions.has(id));
		if (missing.length) {
			rebuilt = true;
			await Promise.all(missing.map(id => this.rebuildMeta(id)));
		}
		const settledFromLogs = await Promise.all(indexedRunning.filter(id => this.onDisk.has(id)).map(id => this.statusFromLog(id)));
		if (settledFromLogs.some(Boolean)) {
			rebuilt = true;
		}
		// Chats saved without their project are listed under it; their logs are fixed when next read.
		for (const meta of this.sessions.values()) {
			const project = meta.workspaceFolder ? undefined : this.projectWorkspace(meta.id);
			if (project?.folders.length) {
				this.sessions.set(meta.id, { ...meta, ...workspaceMetaFields(project) });
				this.changedHere.add(meta.id);
				this.scheduleIndexWrite();
			}
		}
		if (rebuilt) {
			// The whole index as read here, rebuilt entries added and vanished ones dropped.
			for (const id of [...indexed, ...this.sessions.keys()]) {
				this.changedHere.add(id);
			}
			this.scheduleIndexWrite();
		}
		this.scheduleSnoozeWake();
		this._onDidChange.fire();
	}

	/**
	 * Takes in chats other windows wrote since this one loaded: after a New Window closes, the
	 * chats it started show here. Chats still owned by an open scoped window stay out of `inWindow`
	 * lists all the same. Also how chats copied into the folder by the main process (a cloud
	 * machine's chats, brought home) get listed: `refresh` names the ones to read again.
	 */
	async adoptFromDisk(refresh?: readonly string[]): Promise<void> {
		await this.whenReady;
		// Chats copied over ones already listed (a machine's chat brought home again): read anew,
		// unless one is open here, whose log this process is writing.
		for (const id of Array.isArray(refresh) ? refresh : []) {
			if (typeof id === 'string' && safeSessionId(id) && this.sessions.has(id) && !this.handles.has(id) && !this.deletedHere.has(id)) {
				this.sessions.delete(id);
			}
		}
		const files = new Set(await this.listLogFiles());
		const indexed = new Map<string, IAgentSessionMeta>((await this.readIndexFile())?.sessions.map(meta => [meta.id, meta] as const) ?? []);
		// As on load: a chat with a log, or one with only unsent text (no log yet).
		const unknown = [...new Set([...files, ...[...indexed.values()].filter(meta => meta.turnCount === 0).map(meta => meta.id)])]
			.filter(id => !this.sessions.has(id) && !this.deletedHere.has(id) && !this.handles.has(id));
		if (!unknown.length || this._store.isDisposed) {
			return;
		}
		for (const id of unknown) {
			if (this.sessions.has(id) || this.deletedHere.has(id)) {
				continue;
			}
			if (files.has(id)) {
				this.onDisk.add(id);
			}
			const meta = indexed.get(id);
			if (meta) {
				// Its window is gone, and a run in it went with it.
				this.sessions.set(id, meta.status === 'running' ? { ...meta, status: 'interrupted' } : meta);
			} else {
				await this.rebuildMeta(id);
			}
			if (this.sessions.has(id)) {
				this.changedHere.add(id);
			}
		}
		this.scheduleIndexWrite();
		this._onDidChange.fire();
	}

	async importChats(chats: readonly IAgentImportedChat[]): Promise<readonly string[]> {
		await this.whenReady;
		await this.ensureDirectories();
		const added: string[] = [];
		for (const { records, lifecycle } of chats) {
			const header = records[0];
			const id = header?.type === 'header' ? safeSessionId(header.id) : undefined;
			if (!id || id !== (header as IAgentSessionHeader).id || this.sessions.has(id) || this.onDisk.has(id) || this.handles.has(id)) {
				continue;
			}
			try {
				await this.fileService.writeFile(this.logFileFor(id), VSBuffer.fromString(encodeRecords(records)), ATOMIC);
			} catch (err) {
				this.logService.warn(`[agent history] failed to import ${id}`, err);
				continue;
			}
			// Imported again after it was deleted here: it is a chat like any other from now on.
			this.deletedHere.delete(id);
			this.onDisk.add(id);
			await this.rebuildMeta(id);
			const meta = this.sessions.get(id);
			if (meta) {
				this.sessions.set(id, { ...meta, ...lifecycle, importNew: true });
			}
			this.changedHere.add(id);
			added.push(id);
		}
		if (added.length) {
			this.scheduleSnoozeWake();
			this.scheduleIndexWrite();
			this._onDidChange.fire();
		}
		return added;
	}

	private async readIndexFile(): Promise<IAgentHistoryIndex | undefined> {
		try {
			const content = await this.fileService.readFile(this.indexFile);
			return normalizeIndex(JSON.parse(content.value.toString()));
		} catch {
			return undefined;
		}
	}

	private async listLogFiles(): Promise<string[]> {
		try {
			const stat = await this.fileService.resolve(this.sessionsDir);
			const ids: string[] = [];
			for (const child of stat.children ?? []) {
				if (child.isFile && child.name.endsWith(LOG_EXT)) {
					const id = safeSessionId(child.name.slice(0, -LOG_EXT.length));
					if (id) {
						ids.push(id);
					}
				}
			}
			return ids;
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn('[agent history] failed to list sessions', err);
			}
			return [];
		}
	}

	/** The log is the record: a session the index left "running" gets the status its last reply has. True when it changed. */
	private async statusFromLog(id: string): Promise<boolean> {
		try {
			const meta = this.sessions.get(id);
			const content = await this.fileService.readFile(this.logFileFor(id));
			const decoded = decodeLog(content.value.buffer);
			if (!meta || !decoded.header) {
				return false;
			}
			const status = deriveStatus(foldTranscript(decoded.header, decoded.entries));
			if (status === 'running' || status === meta.status) {
				return false;
			}
			this.sessions.set(id, { ...meta, status });
			this.changedHere.add(id);
			return true;
		} catch {
			return false;
		}
	}

	private async rebuildMeta(id: string): Promise<void> {
		try {
			const content = await this.fileService.readFile(this.logFileFor(id));
			const decoded = decodeLog(content.value.buffer);
			if (!decoded.header) {
				return;
			}
			const transcript = foldTranscript(decoded.header, decoded.entries);
			const meta = deriveMeta(transcript);
			const hasDraft = await this.fileService.exists(this.draftFileFor(id));
			this.sessions.set(id, { ...meta, status: meta.status === 'running' ? 'interrupted' : meta.status, hasDraft });
		} catch (err) {
			this.logService.warn(`[agent history] failed to rebuild ${id}`, err);
		}
	}

	private scheduleIndexWrite(): void {
		this.indexDirty = true;
		if (this.indexTimer !== undefined) {
			return;
		}
		this.indexTimer = setTimeout(() => {
			this.indexTimer = undefined;
			void this.writeIndex();
		}, INDEX_WINDOW_MS);
	}

	private writeIndex(): Promise<void> {
		return this.indexQueue.run(async () => {
			if (!this.indexDirty) {
				return;
			}
			this.indexDirty = false;
			const changed = [...this.changedHere];
			this.changedHere.clear();
			// Other windows write this file too: keep their entries, replace only the ones changed here.
			const onDisk = await this.readIndexFile();
			const merged = new Map<string, IAgentSessionMeta>(onDisk ? onDisk.sessions.map(meta => [meta.id, meta] as const) : this.sessions);
			for (const id of onDisk ? changed : []) {
				const meta = this.sessions.get(id);
				if (meta) {
					merged.set(id, meta);
				} else {
					merged.delete(id);
				}
			}
			const index: IAgentHistoryIndex = { version: AGENT_HISTORY_FORMAT_VERSION, sessions: sortSessions([...merged.values()]) };
			try {
				await this.ensureDirectories();
				await this.fileService.writeFile(this.indexFile, VSBuffer.fromString(JSON.stringify(index)), ATOMIC);
			} catch (err) {
				this.indexDirty = true;
				for (const id of changed) {
					this.changedHere.add(id);
				}
				this.logService.error('[agent history] failed to write index', err);
			}
		});
	}

	/** @internal */
	didTruncate(truncation: IAgentSessionTruncation): void {
		this._onDidTruncate.fire(truncation);
	}

	/** @internal */
	updateMeta(meta: IAgentSessionMeta): void {
		const previous = this.sessions.get(meta.id);
		if (previous && shallowEqualMeta(previous, meta)) {
			return;
		}
		if (!previous) {
			// A chat this window writes first was started here.
			this.windowScope.claimSession(meta.id);
		}
		this.sessions.set(meta.id, meta);
		this.changedHere.add(meta.id);
		this.scheduleIndexWrite();
		this._onDidChange.fire();
	}

	//#endregion

	//#region Queries

	list(options?: IAgentHistoryListOptions): IAgentSessionMeta[] {
		const result: IAgentSessionMeta[] = [];
		for (const meta of this.sessions.values()) {
			if (!this.matches(meta, options)) {
				continue;
			}
			result.push(meta);
		}
		const sorted = sortSessions(result);
		return options?.limit !== undefined ? sorted.slice(0, options.limit) : sorted;
	}

	search(query: string, options?: IAgentHistoryListOptions): IAgentSessionMeta[] {
		const candidates = [...this.sessions.values()].filter(meta => this.matches(meta, options));
		const ranked = searchSessions(candidates, query, options);
		return options?.limit !== undefined ? ranked.slice(0, options.limit) : ranked;
	}

	private matches(meta: IAgentSessionMeta, options?: IAgentHistoryListOptions): boolean {
		return matchesHistoryListOptions(meta, options) && (!options?.inWindow || this.windowScope.showsSession(meta.id));
	}

	get(id: string): IAgentSessionMeta | undefined {
		return this.sessions.get(id);
	}

	/**
	 * Everything the index knows, for the agent server to mirror to its clients: every chat's
	 * entry (including empty and archived ones), which chats have logs on disk, and the pins.
	 */
	exportState(): IAgentHistoryExport {
		return {
			sessions: [...this.sessions.values()],
			onDisk: [...this.onDisk],
			pinnedWorkspaces: Object.fromEntries(this.pinnedWorkspaces),
			pinnedParents: Object.fromEntries(this.pinnedParents),
			pinnedSubagents: [...this.pinnedSubagents],
		};
	}

	has(id: string): boolean {
		return this.onDisk.has(id) || this.handles.has(id);
	}

	//#endregion

	//#region Handles

	pinSessionWorkspace(id: string, workspace: IAgentSessionWorkspace): void {
		const safe = safeSessionId(id);
		if (!safe) {
			return;
		}
		this.pinnedWorkspaces.set(safe, workspace);
		this.handles.get(safe)?.adoptWorkspace(workspace);
	}

	pinnedWorkspace(id: string): IAgentSessionWorkspace | undefined {
		return this.pinnedWorkspaces.get(id);
	}

	/**
	 * The project a chat runs in: its pin, or else the project it is bound to. A pin is kept in
	 * memory only, so on the agent server it is gone when the server restarts (or the window's
	 * message is lost) before the chat's first write, and the window does not send it again for a
	 * chat it already bound. Such chats were saved with the server's own folderless workspace and
	 * listed as "Untitled" while they ran in a project. The binding is saved, so it still knows.
	 */
	projectWorkspace(id: string): IAgentSessionWorkspace | undefined {
		const pinned = this.pinnedWorkspaces.get(id);
		if (pinned?.folders.length) {
			return pinned;
		}
		const binding = this.sessionContext.bindingFor(id);
		const project = binding && this.sessionContext.getProject(binding.projectId);
		// A chat without a project is pinned to its scratch folder under a workspace id of its own.
		return project && !project.scratch ? workspaceForProject(project) : pinned;
	}

	pinSessionParent(id: string, parentId: string, options?: { readonly subagent?: boolean }): void {
		const safe = safeSessionId(id);
		if (!safe || !parentId || parentId === safe) {
			return;
		}
		this.pinnedParents.set(safe, parentId);
		if (options?.subagent) {
			this.pinnedSubagents.add(safe);
		}
		this.handles.get(safe)?.adoptParent(parentId, this.isSubagentSession(safe));
		// A chat saved before it became a side chat keeps the link in the index.
		const meta = this.sessions.get(safe);
		if (meta && (!meta.parentId || (options?.subagent && !meta.subagent))) {
			this.updateMeta({ ...meta, parentId: meta.parentId ?? parentId, ...(options?.subagent ? { subagent: true } : {}) });
		}
	}

	isSubagentSession(id: string): boolean {
		return this.pinnedSubagents.has(id) || !!this.sessions.get(id)?.subagent;
	}

	sessionParent(id: string): string | undefined {
		return this.pinnedParents.get(id) ?? this.sessions.get(id)?.parentId;
	}

	open(id: string): IAgentSessionHandle {
		const safe = safeSessionId(id);
		if (!safe) {
			throw new Error(`Invalid agent session id: ${id}`);
		}
		// A read-ahead handle is the caller's from here on (it closes it as usual).
		this.claimPrefetched(safe);
		let handle = this.handles.get(safe);
		if (!handle) {
			handle = new SessionHandle(safe, this.logFileFor(safe), this.draftFileFor(safe), this.partialFileFor(safe), this, this.onDisk.has(safe), this.closing.get(safe));
			this.handles.set(safe, handle);
		}
		return handle;
	}

	prefetch(id: string): void {
		const safe = safeSessionId(id);
		if (!safe || this.handles.has(safe) || !this.onDisk.has(safe) || this.closing.has(safe) || this._store.isDisposed) {
			return;
		}
		const handle = new SessionHandle(safe, this.logFileFor(safe), this.draftFileFor(safe), this.partialFileFor(safe), this, true, undefined);
		this.handles.set(safe, handle);
		this.prefetched.set(safe, setTimeout(() => this.releasePrefetched(safe), PREFETCH_TTL_MS));
		void handle.load().catch(() => undefined);
		void handle.loadDraft().catch(() => undefined);
		for (const oldest of this.prefetched.keys()) {
			if (this.prefetched.size <= MAX_PREFETCHED) {
				break;
			}
			this.releasePrefetched(oldest);
		}
	}

	private claimPrefetched(safe: string): void {
		const timer = this.prefetched.get(safe);
		if (timer !== undefined) {
			clearTimeout(timer);
			this.prefetched.delete(safe);
		}
	}

	/** Drops a read-ahead nothing opened: it never appended, so there is nothing to flush or compact. */
	private releasePrefetched(safe: string): void {
		const timer = this.prefetched.get(safe);
		if (timer === undefined) {
			return;
		}
		clearTimeout(timer);
		this.prefetched.delete(safe);
		this.handles.delete(safe);
	}

	async readTranscript(id: string): Promise<IAgentSessionTranscript | undefined> {
		const safe = safeSessionId(id);
		if (!safe) {
			return undefined;
		}
		const handle = this.handles.get(safe);
		if (handle) {
			return handle.load();
		}
		await this.closing.get(safe);
		try {
			const content = await this.fileService.readFile(this.logFileFor(safe));
			const decoded = decodeLog(content.value.buffer);
			return decoded.header ? foldTranscript(decoded.header, decoded.entries) : undefined;
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn(`[agent history] failed to read ${safe}`, err);
			}
			return undefined;
		}
	}

	/** @internal */
	rememberOnDisk(id: string): void {
		this.onDisk.add(id);
	}

	/** @internal */
	releaseHandle(handle: SessionHandle, closing: Promise<void>): void {
		if (this.handles.get(handle.id) === handle) {
			this.handles.delete(handle.id);
		}
		this.closing.set(handle.id, closing);
		void closing.finally(() => {
			if (this.closing.get(handle.id) === closing) {
				this.closing.delete(handle.id);
			}
		});
	}

	async flushAll(): Promise<void> {
		await Promise.all([...this.handles.values()].map(handle => handle.flush().catch(() => undefined)));
		if (this.indexTimer !== undefined) {
			clearTimeout(this.indexTimer);
			this.indexTimer = undefined;
		}
		await this.writeIndex();
	}

	//#endregion

	//#region Mutations

	async setPinned(id: string, pinned: boolean): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta && !!meta.pinned !== pinned) {
			this.updateMeta({ ...meta, pinned });
		}
	}

	async setArchived(id: string, archived: boolean): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta && !!meta.archived !== archived) {
			this.updateMeta({ ...meta, archived, pinned: archived ? false : meta.pinned });
		}
		if (archived) {
			const pending = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentWorktreeService).pruneArchived());
			void pending.catch(err => this.logService.warn('[agent history] worktree prune failed', err));
		}
	}

	async setSettled(id: string, settled: boolean, options?: { readonly byUser?: boolean }): Promise<void> {
		const meta = this.sessions.get(id);
		if (!meta || !!meta.settled === settled) {
			return;
		}
		this.updateMeta({
			...meta,
			settled: settled || undefined,
			// Settled work leaves the pinned list too, the way T3 Code settles a thread.
			pinned: settled ? undefined : meta.pinned,
			unsettledAt: settled ? undefined : options?.byUser ? Date.now() : meta.unsettledAt,
			snoozed: settled ? undefined : meta.snoozed,
			snoozedUntil: settled ? undefined : meta.snoozedUntil,
			wokeAt: settled ? undefined : meta.wokeAt,
		});
		this.scheduleSnoozeWake();
		if (settled && meta.worktreePath) {
			// Settled work gives its checkout back; the branch stays and the next prompt recreates it.
			// Async so a missing service can never fail the settle itself.
			const pending = Promise.resolve().then(() => this.instantiationService.invokeFunction(accessor => accessor.get(IAgentWorktreeService).pruneSettled()));
			void pending.catch(err => this.logService.warn('[agent history] settled worktree prune failed', err));
		}
	}

	async setAutoSettle(id: string, enabled: boolean): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta && (meta.autoSettle !== false) !== enabled) {
			this.updateMeta({ ...meta, autoSettle: enabled ? undefined : false });
		}
	}

	async setSnoozed(id: string, snoozed: boolean, until?: number): Promise<void> {
		const meta = this.sessions.get(id);
		const snoozedUntil = snoozed ? until : undefined;
		if (!meta || (!!meta.snoozed === snoozed && meta.snoozedUntil === snoozedUntil)) {
			return;
		}
		this.updateMeta({
			...meta,
			snoozed: snoozed || undefined,
			snoozedUntil,
			settled: snoozed ? undefined : meta.settled,
			// Snoozing again drops the last wake; waking by hand is not a timed wake.
			wokeAt: undefined,
		});
		this.scheduleSnoozeWake();
	}

	async restoreLifecycle(id: string, lifecycle: IAgentSessionLifecycle): Promise<void> {
		const meta = this.sessions.get(id);
		if (!meta) {
			return;
		}
		// Every field is written, absent ones as absent: a state that was off (not archived, not pinned)
		// arrives here without its key when the call crossed to the agent server, and spreading
		// `lifecycle` alone would then leave the chat as it is now.
		this.updateMeta({
			...meta,
			pinned: lifecycle.pinned,
			archived: lifecycle.archived,
			settled: lifecycle.settled,
			unsettledAt: lifecycle.unsettledAt,
			snoozed: lifecycle.snoozed,
			snoozedUntil: lifecycle.snoozedUntil,
			wokeAt: lifecycle.wokeAt,
		});
		this.scheduleSnoozeWake();
	}

	/** Returns snoozed sessions whose time has come, then waits for the next one. */
	private scheduleSnoozeWake(): void {
		if (this.snoozeTimer !== undefined) {
			clearTimeout(this.snoozeTimer);
			this.snoozeTimer = undefined;
		}
		const now = Date.now();
		let next = Number.POSITIVE_INFINITY;
		for (const meta of this.sessions.values()) {
			if (!meta.snoozed || meta.snoozedUntil === undefined) {
				continue;
			}
			if (meta.snoozedUntil <= now) {
				// Back in the list as something to look at again, marked as woken until it is opened.
				this.updateMeta({ ...meta, snoozed: undefined, snoozedUntil: undefined, unread: true, wokeAt: meta.snoozedUntil });
			} else {
				next = Math.min(next, meta.snoozedUntil);
			}
		}
		if (next !== Number.POSITIVE_INFINITY) {
			// setTimeout overflows past ~24.8 days; wake up early and look again.
			this.snoozeTimer = setTimeout(() => this.scheduleSnoozeWake(), Math.min(next - now, SNOOZE_TIMER_MAX_MS));
		}
	}

	async setUnread(id: string, unread: boolean): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta && !!meta.unread !== unread) {
			this.updateMeta({ ...meta, unread: unread || undefined });
		}
	}

	async clearWoke(id: string): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta?.importNew) {
			this.updateMeta({ ...meta, importNew: undefined });
		} else if (meta?.wokeAt !== undefined) {
			// The row stays where waking put it: the chat you just opened does not jump down the list.
			this.updateMeta({ ...meta, wokeAt: undefined, updatedAt: Math.max(meta.updatedAt, meta.wokeAt) });
		}
	}

	async markAllRead(): Promise<void> {
		let changed = false;
		for (const meta of this.sessions.values()) {
			if (meta.unread) {
				this.sessions.set(meta.id, { ...meta, unread: undefined });
				this.changedHere.add(meta.id);
				changed = true;
			}
		}
		if (changed) {
			this.scheduleIndexWrite();
			this._onDidChange.fire();
		}
	}

	async setAttention(id: string, attention: AgentSessionAttention | undefined): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta && meta.attention !== attention) {
			this.updateMeta({ ...meta, attention });
		}
	}

	async settleRunning(id: string, status: Exclude<AgentSessionStatus, 'running' | 'idle'>): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta?.status === 'running') {
			this.logService.warn(`[agent history] ${id} still read running after its run ended; recording it as ${status}`);
			this.updateMeta({ ...meta, status });
		}
	}

	async rename(id: string, title: string | undefined): Promise<void> {
		const meta = this.sessions.get(id);
		if (!meta) {
			return;
		}
		const handle = this.open(id);
		await handle.load();
		handle.setMeta({ title: title?.trim() ?? '' });
		await handle.flush();
	}

	async setAgentTitle(id: string, title: string): Promise<void> {
		const text = title.trim();
		const meta = this.sessions.get(id);
		if (!meta || !text || meta.customTitle || isMarkupOnlyTitle(text)) {
			return;
		}
		const handle = this.open(id);
		await handle.load();
		handle.setMeta({ agentTitle: text });
	}

	async delete(id: string): Promise<void> {
		const meta = this.sessions.get(id);
		if (meta?.worktreePath) {
			await this.instantiationService.invokeFunction(accessor => accessor.get(IAgentWorktreeService).removeForDeletedChat(meta.workspaceFolder, meta.worktreePath, meta.worktreeBranch));
		}
		const handle = this.handles.get(id);
		if (handle) {
			handle.abandon();
			await handle.idle;
			this.handles.delete(id);
		}
		await this.closing.get(id);
		this.sessions.delete(id);
		this.onDisk.delete(id);
		this.changedHere.add(id);
		this.deletedHere.add(id);
		await Promise.all([
			this.fileService.del(this.logFileFor(id)).catch(err => { if (!isNotFound(err)) { this.logService.warn(`[agent history] failed to delete ${id}`, err); } }),
			this.fileService.del(this.draftFileFor(id)).catch(() => undefined),
			this.fileService.del(this.partialFileFor(id)).catch(() => undefined),
		]);
		this.scheduleIndexWrite();
		this._onDidChange.fire();
	}

	//#endregion

	//#region Attachments

	async putAttachment(bytes: Uint8Array, mime: string): Promise<string> {
		const hash = await hashAsync(bytes);
		const fileName = attachmentFileName(hash, mime);
		const target = joinPath(this.attachmentsDir, fileName);
		await this.ensureDirectories();
		if (!(await this.fileService.exists(target))) {
			await this.fileService.writeFile(target, VSBuffer.wrap(bytes), ATOMIC);
		}
		return attachmentRef(fileName);
	}

	attachmentResource(ref: string): URI | undefined {
		const parsed = parseAttachmentRef(ref);
		return parsed ? joinPath(this.attachmentsDir, parsed.fileName) : undefined;
	}

	async getAttachment(ref: string): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
		const parsed = parseAttachmentRef(ref);
		if (!parsed) {
			return undefined;
		}
		try {
			const content = await this.fileService.readFile(joinPath(this.attachmentsDir, parsed.fileName));
			return { bytes: content.value.buffer, mime: parsed.mime };
		} catch (err) {
			if (!isNotFound(err)) {
				this.logService.warn(`[agent history] failed to read attachment ${parsed.fileName}`, err);
			}
			return undefined;
		}
	}

	//#endregion

	//#region Storage helpers

	private logFileFor(id: string): URI {
		return joinPath(this.sessionsDir, `${id}${LOG_EXT}`);
	}

	private draftFileFor(id: string): URI {
		return joinPath(this.sessionsDir, `${id}${DRAFT_EXT}`);
	}

	private partialFileFor(id: string): URI {
		return joinPath(this.sessionsDir, `${id}${PARTIAL_EXT}`);
	}

	/** @internal */
	ensureDirectories(): Promise<void> {
		if (!this.directoriesReady) {
			this.directoriesReady = (async () => {
				await this.fileService.createFolder(this.sessionsDir);
				await this.fileService.createFolder(this.attachmentsDir);
			})().catch(err => {
				this.directoriesReady = undefined;
				throw err;
			});
		}
		return this.directoriesReady;
	}

	//#endregion
}

/** A partial file's record; undefined when it is not one (torn, or another kind). */
function parsePartial(text: string): IAgentAssistantEntry | undefined {
	try {
		const value = JSON.parse(text) as Partial<IAgentAssistantEntry> | null;
		return value?.type === 'agent' && typeof value.turn === 'string' && typeof value.at === 'number' ? value as IAgentAssistantEntry : undefined;
	} catch {
		return undefined;
	}
}

function shallowEqualMeta(a: IAgentSessionMeta, b: IAgentSessionMeta): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof IAgentSessionMeta>;
	for (const key of keys) {
		if (a[key] !== b[key]) {
			return false;
		}
	}
	return true;
}

registerSingleton(IAgentHistoryService, AgentHistoryService, InstantiationType.Delayed);
