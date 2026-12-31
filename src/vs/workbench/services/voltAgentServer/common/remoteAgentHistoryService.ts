/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AgentSessionAttention, AgentSessionStatus, IAgentForkOrigin, IAgentHistoryListOptions, IAgentHistoryService, IAgentImportedChat, IAgentSessionAppendAssistant, IAgentSessionDraft, IAgentSessionHandle, IAgentSessionLifecycle, IAgentSessionMeta, IAgentSessionTranscript, IAgentSessionTruncation, IAgentSessionWorkspace } from '../../voltRuntime/common/history/agentHistory.js';
import { describeWorkspace, matchesHistoryListOptions, parseAttachmentRef, searchSessions, sortSessions } from '../../voltRuntime/common/history/agentHistoryLog.js';
import { IVoltWindowScopeService } from '../../voltWindowScope/common/voltWindowScope.js';
import { IAgentServerClientService } from './agentServerClient.js';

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
 * Chat history kept by the agent server, as this window sees it: the index is the mirrored
 * `history` collection, reads and writes of a chat's log are calls. Pins are applied here at once
 * (views read them back right away) and on the server.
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

	constructor(
		@IAgentServerClientService private readonly client: IAgentServerClientService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IVoltWindowScopeService private readonly windowScope: IVoltWindowScopeService,
	) {
		super();
		this.whenReady = client.whenReady;
		this.currentWorkspace = describeWorkspace(workspaceContextService);
		// The server writes attachments into this profile's own user data, on this machine.
		this.attachmentsDir = joinPath(environmentService.userRoamingDataHome, 'agentSessions', 'attachments');
		this._register(client.onDidChangeCollection(e => {
			if (e.col === 'history' || e.col === 'history.meta') {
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
		return this.client.mirror.values<IAgentSessionMeta>('history');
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
		return this.client.mirror.get<IAgentSessionMeta>('history', id);
	}

	has(id: string): boolean {
		return !!this.metaState?.onDisk.includes(id) || this.handles.has(id) || this.client.mirror.has('history', id);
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

	setPinned(id: string, pinned: boolean): Promise<void> { return this.client.call('history.setPinned', id, pinned); }
	setArchived(id: string, archived: boolean): Promise<void> { return this.client.call('history.setArchived', id, archived); }
	setSettled(id: string, settled: boolean, options?: { readonly byUser?: boolean }): Promise<void> { return this.client.call('history.setSettled', id, settled, options); }
	setAutoSettle(id: string, enabled: boolean): Promise<void> { return this.client.call('history.setAutoSettle', id, enabled); }
	setSnoozed(id: string, snoozed: boolean, until?: number): Promise<void> { return this.client.call('history.setSnoozed', id, snoozed, until); }
	restoreLifecycle(id: string, lifecycle: IAgentSessionLifecycle): Promise<void> { return this.client.call('history.restoreLifecycle', id, lifecycle); }
	setUnread(id: string, unread: boolean): Promise<void> { return this.client.call('history.setUnread', id, unread); }
	clearWoke(id: string): Promise<void> { return this.client.call('history.clearWoke', id); }
	markAllRead(): Promise<void> { return this.client.call('history.markAllRead'); }
	importChats(chats: readonly IAgentImportedChat[]): Promise<readonly string[]> { return this.client.call('history.importChats', chats); }
	adoptFromDisk(refresh?: readonly string[]): Promise<void> { return this.client.call('history.adoptFromDisk', refresh ?? []); }
	setAttention(id: string, attention: AgentSessionAttention | undefined): Promise<void> { return this.client.call('history.setAttention', id, attention); }
	settleRunning(id: string, status: Exclude<AgentSessionStatus, 'running' | 'idle'>): Promise<void> { return this.client.call('history.settleRunning', id, status); }
	rename(id: string, title: string | undefined): Promise<void> { return this.client.call('history.rename', id, title); }
	setAgentTitle(id: string, title: string): Promise<void> { return this.client.call('history.setAgentTitle', id, title); }

	async delete(id: string): Promise<void> {
		this.handles.delete(id);
		await this.client.call('history.delete', id);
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

	saveDraft(draft: Omit<IAgentSessionDraft, 'updatedAt'> | undefined): void {
		this.write('saveDraft', draft);
	}

	flush(): Promise<void> {
		return this.chain.then(() => this.client.call('history.handle.flush', this.id));
	}

	close(): Promise<void> {
		return this.flush();
	}

	private write(method: string, ...args: unknown[]): void {
		const next = this.chain.then(() => this.client.call(`history.handle.${method}`, this.id, ...args));
		this.chain = next.catch(() => undefined);
	}
}
