/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAgentHistoryService, IAgentSessionMeta, sessionLifecycle } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService, isOrchHold } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { AgentLifecycleAction, AgentLifecycleUndoStack, IAgentLifecycleUndoEntry } from '../../common/agentLifecycleUndo.js';

/** True while the sidebar shows an Undo notice; Cmd+Z runs it then. */
export const AgentLifecycleUndoContext = new RawContextKey<boolean>('voltAgentLifecycleUndo', false, localize('voltAgent.lifecycleUndoContext', "Whether the agent sidebar offers to undo the last settle, snooze, archive or pin."));

export const AGENT_LIFECYCLE_UNDO_COMMAND_ID = 'volt.agent.undoLifecycle';

/**
 * Lets a held chat run again. What queued up while it was held (pull request news, messages from
 * other chats) waits for the user, as after a stop. Applied at once when the chat is loaded.
 */
export function liftAgentHold(orchestrator: IAgentOrchestratorService, threadId: string): Promise<unknown> | undefined {
	const thread = orchestrator.getThread(threadId);
	if (!thread || !isOrchHold(thread.blocked)) {
		return undefined;
	}
	const paused = thread.queue.length && !thread.pause ? orchestrator.dispatch({ type: 'queue.pause', threadId, reason: 'stopped' }) : undefined;
	return Promise.all([paused, orchestrator.dispatch({ type: 'thread.block', threadId, reason: undefined })]);
}

/**
 * Whether {@link IAgentThreadLifecycleService.bringBack} has work to do for a chat: a hold to lift
 * (`blocked`, the orchestrator thread's), or a settled or archived chat to bring back.
 */
export function needsBringBack(blocked: string | undefined, meta: Pick<IAgentSessionMeta, 'settled' | 'archived'> | undefined): boolean {
	return isOrchHold(blocked) || !!meta?.settled || !!meta?.archived;
}

export const IAgentThreadLifecycleService = createDecorator<IAgentThreadLifecycleService>('agentThreadLifecycleService');

/**
 * Settle, snooze, archive and pin as the sidebar does them: each records the chat's state before,
 * so the notice it shows (and Cmd+Z) can put it back for a few seconds.
 */
export interface IAgentThreadLifecycleService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeNotice: Event<void>;
	/** The Undo on offer, if any. */
	readonly notice: IAgentLifecycleUndoEntry | undefined;

	/** Un-settling here is by hand: automatic settling holds off until the user's next prompt. */
	setSettled(sessionId: string, settled: boolean): Promise<void>;
	/** `until` absent with `snoozed`: until woken by hand. */
	setSnoozed(sessionId: string, snoozed: boolean, until?: number): Promise<void>;
	setArchived(sessionId: string, archived: boolean): Promise<void>;
	setPinned(sessionId: string, pinned: boolean): Promise<void>;
	/** Undo marks the same chats unread again. */
	markAllRead(): Promise<void>;
	/**
	 * The user works in the chat again (sends, resumes its queue or a usage-limit park): it leaves
	 * Settled and Archive, and the orchestrator lets it run. The hold lifts before this returns.
	 */
	bringBack(sessionId: string): Promise<void>;
	/** Undoes the notice's actions. False when nothing was on offer. */
	undo(): Promise<boolean>;
	dismiss(): void;
}

export class AgentThreadLifecycleService extends Disposable implements IAgentThreadLifecycleService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeNotice = this._register(new Emitter<void>());
	readonly onDidChangeNotice = this._onDidChangeNotice.event;

	private readonly stack = new AgentLifecycleUndoStack();
	private readonly expiry = this._register(new RunOnceScheduler(() => this.sync(), 0));
	private readonly undoAvailable: IContextKey<boolean>;

	constructor(
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this.undoAvailable = AgentLifecycleUndoContext.bindTo(contextKeyService);
	}

	get notice(): IAgentLifecycleUndoEntry | undefined {
		return this.stack.current(Date.now());
	}

	setSettled(sessionId: string, settled: boolean): Promise<void> {
		return this.run(sessionId, settled ? 'settle' : 'unsettle', meta => !!meta.settled !== settled, () => this.history.setSettled(sessionId, settled, { byUser: true }));
	}

	setSnoozed(sessionId: string, snoozed: boolean, until?: number): Promise<void> {
		return this.run(sessionId, snoozed ? 'snooze' : 'wake', meta => snoozed || !!meta.snoozed, () => this.history.setSnoozed(sessionId, snoozed, until));
	}

	setArchived(sessionId: string, archived: boolean): Promise<void> {
		return this.run(sessionId, archived ? 'archive' : 'unarchive', meta => !!meta.archived !== archived, () => this.history.setArchived(sessionId, archived));
	}

	setPinned(sessionId: string, pinned: boolean): Promise<void> {
		return this.run(sessionId, pinned ? 'pin' : 'unpin', meta => !!meta.pinned !== pinned, () => this.history.setPinned(sessionId, pinned));
	}

	async markAllRead(): Promise<void> {
		// Each Mark All as Read is one undo: it does not join the one before it.
		this.stack.clear();
		for (const meta of this.history.list()) {
			if (meta.unread) {
				this.stack.record('read', { sessionId: meta.id, title: meta.title, previous: sessionLifecycle(meta) }, Date.now());
			}
		}
		this.sync();
		await this.history.markAllRead();
	}

	bringBack(sessionId: string): Promise<void> {
		// Lifted first: a prompt submitted right after must not queue behind the hold.
		const unblocked = liftAgentHold(this.orchestrator, sessionId);
		const meta = this.history.get(sessionId);
		return Promise.all([
			unblocked,
			meta?.settled ? this.history.setSettled(sessionId, false, { byUser: true }) : undefined,
			meta?.archived ? this.history.setArchived(sessionId, false) : undefined,
		]).then(() => undefined);
	}

	async undo(): Promise<boolean> {
		const entry = this.stack.take(Date.now());
		this.sync();
		if (!entry) {
			return false;
		}
		// Newest first, so a chat touched twice ends where it started. All are asked for now, in that
		// order, not each after the one before was answered: against the agent server that put the
		// rows back one round trip at a time. A chat's own changes still apply in the order asked.
		await Promise.all([...entry.items].reverse().map(item => entry.action === 'read'
			? this.history.setUnread(item.sessionId, true)
			: this.history.restoreLifecycle(item.sessionId, item.previous)));
		return true;
	}

	dismiss(): void {
		this.stack.clear();
		this.sync();
	}

	private async run(sessionId: string, action: AgentLifecycleAction, changes: (meta: IAgentSessionMeta) => boolean, apply: () => Promise<void>): Promise<void> {
		const meta = this.history.get(sessionId);
		if (meta && changes(meta)) {
			this.stack.record(action, { sessionId, title: meta.title, previous: sessionLifecycle(meta) }, Date.now());
			this.sync();
		}
		await apply();
	}

	/** Context key and listeners follow the stack; a timer ends the notice when it runs out. */
	private sync(): void {
		const notice = this.notice;
		this.undoAvailable.set(!!notice);
		if (notice) {
			this.expiry.schedule(Math.max(0, notice.expiresAt - Date.now()));
		} else {
			this.expiry.cancel();
		}
		this._onDidChangeNotice.fire();
	}
}

registerSingleton(IAgentThreadLifecycleService, AgentThreadLifecycleService, InstantiationType.Delayed);
