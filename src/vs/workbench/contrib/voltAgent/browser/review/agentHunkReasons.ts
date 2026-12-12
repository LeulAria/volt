/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { fileEditReasons, IFileEditReason, reasonForHunk, reasonMessagesFromTurns } from '../../../../services/voltRuntime/common/audit/hunkReasons.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';

/** Why a pending change was made: the turn that made it and what the agent said before it. */
export interface IHunkReason {
	readonly turnId: string;
	readonly turnNumber: number;
	readonly prompt: string;
	readonly reason?: string;
	/** No line of the change was found in the chat's edits: the file's latest edit, a guess. */
	readonly approximate: boolean;
}

export const IAgentHunkReasonsService = createDecorator<IAgentHunkReasonsService>('agentHunkReasonsService');

export interface IAgentHunkReasonsService {
	readonly _serviceBrand: undefined;
	/** Fires with the chat whose reasons were read or changed. */
	readonly onDidChange: Event<string>;
	/**
	 * The turn that made a change of `uri`, from what is already read. A chat not read yet answers
	 * undefined and is read in the background ({@link onDidChange} fires when it is in).
	 */
	reasonFor(sessionId: string, uri: URI, added: readonly string[], removed: readonly string[]): IHunkReason | undefined;
	/** Every file edit of the chat with its turn, as last read (empty before {@link load}). */
	editsOf(sessionId: string): readonly IFileEditReason[];
	/** Reads the chat's transcript; resolves when its reasons can be asked for. */
	load(sessionId: string): Promise<void>;
}

/** A chat's transcript is read again at most this often while it changes. */
const REFRESH_DELAY_MS = 1500;
/** Chats kept read at once; the least recently asked goes first. */
const MAX_SESSIONS = 12;

interface ISessionReasons {
	edits: readonly IFileEditReason[];
	/** What the edits looked like when read, to tell a real change from a re-read. */
	signature: string;
	/** Asked for since the last read: only such chats are re-read when history changes. */
	asked: boolean;
	stale: boolean;
	loading?: Promise<void>;
}

function signatureOf(edits: readonly IFileEditReason[]): string {
	const last = edits.at(-1);
	return `${edits.length}:${last?.turnId ?? ''}:${last?.path ?? ''}:${last?.added.length ?? 0}:${last?.reason ?? ''}`;
}

export class AgentHunkReasonsService extends Disposable implements IAgentHunkReasonsService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange = this._onDidChange.event;

	private readonly sessions = new Map<string, ISessionReasons>();
	private readonly refresher = this._register(new RunOnceScheduler(() => this.refresh(), REFRESH_DELAY_MS));

	constructor(
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		// History changes on every append of a running chat: one delayed pass, not one read per event.
		this._register(this.history.onDidChange(() => {
			if (!this.sessions.size) {
				return;
			}
			for (const entry of this.sessions.values()) {
				entry.stale = true;
			}
			if (!this.refresher.isScheduled()) {
				this.refresher.schedule();
			}
		}));
	}

	reasonFor(sessionId: string, uri: URI, added: readonly string[], removed: readonly string[]): IHunkReason | undefined {
		const entry = this.sessions.get(sessionId);
		if (!entry) {
			void this.load(sessionId);
			return undefined;
		}
		entry.asked = true;
		// Most recently asked last: the oldest chat is the one dropped.
		this.sessions.delete(sessionId);
		this.sessions.set(sessionId, entry);
		if (entry.stale && !entry.loading && !this.refresher.isScheduled()) {
			// History changed while nobody looked at this chat's changes.
			this.refresher.schedule();
		}
		const match = reasonForHunk(entry.edits, uri.fsPath, { added, removed });
		if (!match) {
			return undefined;
		}
		const { turnId, turnNumber, prompt, reason } = match.edit;
		return { turnId, turnNumber, prompt, ...(reason ? { reason } : {}), approximate: match.approximate };
	}

	editsOf(sessionId: string): readonly IFileEditReason[] {
		return this.sessions.get(sessionId)?.edits ?? [];
	}

	load(sessionId: string): Promise<void> {
		let entry = this.sessions.get(sessionId);
		if (entry && !entry.stale && !entry.loading) {
			return Promise.resolve();
		}
		if (!entry) {
			entry = { edits: [], signature: '', asked: true, stale: true };
			this.sessions.set(sessionId, entry);
			for (const oldest of this.sessions.keys()) {
				if (this.sessions.size <= MAX_SESSIONS) {
					break;
				}
				this.sessions.delete(oldest);
			}
		}
		return entry.loading ??= this.read(sessionId, entry);
	}

	private async read(sessionId: string, entry: ISessionReasons): Promise<void> {
		entry.stale = false;
		const first = !entry.signature;
		try {
			const transcript = await this.history.readTranscript(sessionId);
			const edits = transcript ? fileEditReasons(reasonMessagesFromTurns(transcript.turns)) : [];
			const signature = signatureOf(edits);
			const changed = signature !== entry.signature;
			entry.edits = edits;
			entry.signature = signature;
			if ((changed || first) && this.sessions.get(sessionId) === entry) {
				this._onDidChange.fire(sessionId);
			}
		} catch {
			// A chat that cannot be read has no reasons to show; the next change tries again.
			entry.stale = true;
		} finally {
			entry.loading = undefined;
		}
	}

	private refresh(): void {
		for (const [sessionId, entry] of this.sessions) {
			if (entry.stale && entry.asked && !entry.loading) {
				entry.asked = false;
				void this.load(sessionId);
			}
		}
	}
}

registerSingleton(IAgentHunkReasonsService, AgentHunkReasonsService, InstantiationType.Delayed);
