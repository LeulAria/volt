/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { buildFleetRows, checkoutKey, findFleetOverlaps, FLEET_BOARD_RECENT_MS, fleetCheckouts, IFleetBoardChat, IFleetBoardRow, IFleetOverlap, isLiveFleetState } from '../../../../services/voltRuntime/common/audit/fleetBoard.js';
import { buildNeedsYou, INeedsYouApproval, INeedsYouChat, INeedsYouItem, INeedsYouQuestionRequest, NEEDS_YOU_FAILED_MS } from '../../../../services/voltRuntime/common/audit/needsYou.js';
import { IAgentWorktreeService } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { changedPath } from '../../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { OrchThreadStatusKind, threadStatus } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';

export const IAgentFleetBoardService = createDecorator<IAgentFleetBoardService>('voltAgentFleetBoardService');

/**
 * What the Fleet page shows, read from live state: every chat blocked on the user and every chat
 * that is working, waiting or was active lately, with where chats step on each other. The same
 * facts agents get from `fleet_status`, for the person running them.
 */
export interface IAgentFleetBoardService {
	readonly _serviceBrand: undefined;
	/** Fires (coalesced) when anything the board shows may have changed. */
	readonly onDidChange: Event<void>;
	/** How many items wait on the user: the sidebar button's badge. */
	readonly needsYouCount: number;
	/** Every chat blocked on the user, longest wait first. */
	needsYou(): readonly INeedsYouItem[];
	rows(): readonly IFleetBoardRow[];
	overlaps(): readonly IFleetOverlap[];
	/** When the checkouts' changed files were last read; undefined before the first read. */
	readonly checkoutsReadAt: number | undefined;
	readonly readingCheckouts: boolean;
	/** Keeps the checkouts' changed files fresh for as long as the result is held (the page on screen). */
	watch(): IDisposable;
	/** Reads the checkouts' changed files now; `force` skips the cache. */
	refresh(force?: boolean): Promise<void>;
}

/** A checkout's `git status` is reused for this long. */
const GIT_CACHE_MS = 15_000;
/** At most this many checkouts are read per pass. */
const MAX_CHECKOUTS = 16;
const GIT_PROBE_MS = 4_000;
const CHANGE_DELAY_MS = 250;
const QUIET_MS = Math.max(FLEET_BOARD_RECENT_MS, NEEDS_YOU_FAILED_MS);

interface ISnapshot {
	readonly needsYou: readonly INeedsYouItem[];
	readonly rows: readonly IFleetBoardRow[];
	readonly overlaps: readonly IFleetOverlap[];
}

interface ICheckoutFiles {
	/** Undefined when git did not answer (not a repository, a timeout). */
	readonly files: readonly string[] | undefined;
	readonly at: number;
}

export class AgentFleetBoardService extends Disposable implements IAgentFleetBoardService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private snapshot: ISnapshot | undefined;
	/** Changed files per checkout (keyed by `checkoutKey`). */
	private readonly checkouts = new Map<string, ICheckoutFiles>();
	private watchers = 0;
	private reading: Promise<void> | undefined;
	private readAt: number | undefined;

	private readonly changed = this._register(new RunOnceScheduler(() => {
		this._onDidChange.fire();
		if (this.watchers) {
			void this.refresh();
		}
	}, CHANGE_DELAY_MS));
	private readonly poll = this._register(new RunOnceScheduler(() => void this.refresh(), GIT_CACHE_MS));

	constructor(
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IAgentWorktreeService private readonly worktrees: IAgentWorktreeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
	) {
		super();
		const invalidate = () => {
			this.snapshot = undefined;
			if (!this.changed.isScheduled()) {
				this.changed.schedule();
			}
		};
		this._register(this.history.onDidChange(invalidate));
		this._register(this.orchestrator.onDidChange(invalidate));
		this._register(this.orchestrator.onDidChangeTasks(invalidate));
		this._register(this.runtime.onDidChangeQuestions(invalidate));
		this._register(this.runtime.onDidChangeAccess(invalidate));
		void this.history.whenReady.then(invalidate);
	}

	get needsYouCount(): number {
		return this.read().needsYou.length;
	}

	needsYou(): readonly INeedsYouItem[] {
		return this.read().needsYou;
	}

	rows(): readonly IFleetBoardRow[] {
		return this.read().rows;
	}

	overlaps(): readonly IFleetOverlap[] {
		return this.read().overlaps;
	}

	get checkoutsReadAt(): number | undefined {
		return this.readAt;
	}

	get readingCheckouts(): boolean {
		return !!this.reading;
	}

	watch(): IDisposable {
		this.watchers++;
		void this.refresh();
		return toDisposable(() => {
			this.watchers = Math.max(0, this.watchers - 1);
			if (!this.watchers) {
				this.poll.cancel();
			}
		});
	}

	refresh(force = false): Promise<void> {
		this.reading ??= this.readCheckouts(force).then(read => read, () => false).then(read => {
			this.reading = undefined;
			if (this.watchers) {
				this.poll.schedule();
			}
			if (read) {
				this.snapshot = undefined;
				this._onDidChange.fire();
			}
		});
		return this.reading;
	}

	private read(): ISnapshot {
		this.snapshot ??= this.build();
		return this.snapshot;
	}

	/** A chat's state: the orchestrator's when it has the chat loaded, else what the index recorded. */
	private stateOf(meta: IAgentSessionMeta): OrchThreadStatusKind {
		if (this.orchestrator.getThread(meta.id)) {
			return threadStatus(this.orchestrator.getState(), meta.id).kind;
		}
		return meta.attention ? 'needsInput' : meta.status === 'error' ? 'failed' : meta.status === 'interrupted' ? 'interrupted' : 'idle';
	}

	private build(): ISnapshot {
		const now = Date.now();
		const metas = this.history.list({ inWindow: true });
		const byId = new Map(metas.map(meta => [meta.id, meta]));

		const boardChats: IFleetBoardChat[] = [];
		const waitingChats: INeedsYouChat[] = [];
		const askable = new Set<string>();
		for (const meta of metas) {
			const thread = this.orchestrator.getThread(meta.id);
			const state = this.stateOf(meta);
			const at = Math.max(meta.updatedAt, meta.lastPromptAt ?? 0);
			// Neither list shows an archived chat, or a quiet one last active before both windows.
			if (meta.archived || (!thread && !isLiveFleetState(state) && now - at >= QUIET_MS)) {
				continue;
			}
			const project = this.sessionContext.getProject(meta.workspaceId);
			const root = project?.root.scheme === Schemas.file ? project.root.fsPath : meta.workspaceFolders?.[0] ?? meta.workspaceFolder;
			const checkout = meta.worktreePath ?? root;
			const name = project?.displayName || meta.workspaceLabel;
			boardChats.push({
				id: meta.id,
				title: meta.title,
				state,
				project: name,
				repo: project?.id ?? meta.workspaceId,
				...(checkout ? { checkout } : {}),
				...(meta.worktreeBranch ? { branch: meta.worktreeBranch } : {}),
				task: meta.lastPrompt ?? (meta.turnCount <= 1 ? meta.preview : undefined),
				at,
				archived: meta.archived,
				subagent: !!meta.subagent || !!thread?.taskId,
				...(thread?.active ? { since: thread.active.at } : {}),
				...(thread?.queue.length ? { queued: thread.queue.length } : {}),
				...(thread ? { subagents: this.orchestrator.tasksOf(meta.id).filter(task => task.state === 'running' || task.state === 'queued' || task.state === 'waiting').length } : {}),
				...(thread?.modelLabel ?? meta.model ? { model: thread?.modelLabel ?? meta.model } : {}),
			});
			const failed = state === 'failed' || state === 'interrupted';
			if (thread?.inputs.length || meta.attention || failed) {
				waitingChats.push({
					id: meta.id,
					title: meta.title,
					project: name,
					archived: meta.archived,
					subagent: !!meta.subagent || !!thread?.taskId,
					...(meta.parentId ? { parentId: meta.parentId } : {}),
					dismissed: !!meta.settled || !!meta.snoozed,
					state,
					...(meta.attention ? { attention: meta.attention } : {}),
					...(thread?.inputs.length ? { inputs: thread.inputs } : {}),
					lastAt: failed ? thread?.last?.at ?? at : at,
					...(failed && thread?.last?.error ? { error: thread.last.error } : {}),
				});
			}
			if (!meta.archived && (meta.attention === 'question' || thread?.inputs.some(input => input.kind === 'question'))) {
				askable.add(meta.id);
			}
		}

		const approvals: INeedsYouApproval[] = [];
		for (const request of this.runtime.listPendingAccessRequests()) {
			const chatId = this.runtime.chatFor(request.sessionId);
			this.ensureChat(waitingChats, byId, chatId);
			approvals.push({
				id: request.id,
				chatId,
				action: request.action,
				resource: request.resource.value,
				...(request.reason ? { reason: request.reason } : {}),
				risk: request.risk,
				createdAt: request.createdAt,
			});
		}

		// Chats this window's orchestrator runs may wait on a question the index has not recorded yet.
		for (const [id, thread] of Object.entries(this.orchestrator.getState().threads)) {
			if (thread.inputs.some(input => input.kind === 'question') && !byId.get(id)?.archived) {
				askable.add(id);
			}
		}
		const questions: INeedsYouQuestionRequest[] = [];
		const seen = new Set<string>();
		for (const id of askable) {
			for (const request of this.runtime.getPendingQuestions(id)) {
				if (seen.has(request.id)) {
					continue;
				}
				seen.add(request.id);
				this.ensureChat(waitingChats, byId, id);
				questions.push({
					id: request.id,
					chatId: id,
					questions: request.questions.map(question => ({
						id: question.id,
						prompt: question.prompt,
						multiple: question.multiple,
						options: question.options.map(option => ({ id: option.id, label: option.label })),
					})),
				});
			}
		}

		const changed = new Map<string, number>();
		const files = new Map<string, readonly string[]>();
		for (const [path, entry] of this.checkouts) {
			if (entry.files) {
				changed.set(path, entry.files.length);
				files.set(path, entry.files);
			}
		}
		const rows = buildFleetRows(boardChats, { now, changed });
		return {
			needsYou: buildNeedsYou({ chats: waitingChats, approvals, questions, now }),
			rows,
			overlaps: findFleetOverlaps(rows, files),
		};
	}

	/** A request's chat is listed with its title even when nothing else made it a waiting chat. */
	private ensureChat(chats: INeedsYouChat[], byId: ReadonlyMap<string, IAgentSessionMeta>, chatId: string): void {
		if (chats.some(chat => chat.id === chatId)) {
			return;
		}
		const meta = byId.get(chatId) ?? this.history.get(chatId);
		const thread = this.orchestrator.getThread(chatId);
		if (!meta && !thread) {
			return;
		}
		const project = meta ? this.sessionContext.getProject(meta.workspaceId)?.displayName || meta.workspaceLabel : '';
		chats.push({
			id: chatId,
			title: meta?.title || thread?.title || '',
			project,
			archived: meta?.archived,
			subagent: !!meta?.subagent || !!thread?.taskId,
			...(meta?.parentId ? { parentId: meta.parentId } : {}),
			...(thread?.inputs.length ? { inputs: thread.inputs } : {}),
			lastAt: meta ? Math.max(meta.updatedAt, meta.lastPromptAt ?? 0) : thread?.createdAt,
		});
	}

	/** `git status` in each checkout the rows work in, skipping the ones read lately. */
	private async readCheckouts(force: boolean): Promise<boolean> {
		const now = Date.now();
		const paths = fleetCheckouts(this.read().rows, MAX_CHECKOUTS);
		const wanted = new Set(paths);
		for (const path of [...this.checkouts.keys()]) {
			if (!wanted.has(path)) {
				this.checkouts.delete(path);
			}
		}
		const stale = paths.filter(path => force || now - (this.checkouts.get(path)?.at ?? 0) >= GIT_CACHE_MS);
		if (!stale.length) {
			return false;
		}
		await Promise.all(stale.map(async path => {
			this.checkouts.set(checkoutKey(path), { files: await this.changedFiles(path), at: Date.now() });
		}));
		this.readAt = Date.now();
		return true;
	}

	/** Uncommitted changed files of a checkout; undefined when git did not answer. */
	private async changedFiles(folder: string): Promise<string[] | undefined> {
		const status = await raceTimeout(this.worktrees.git(folder, ['status', '--porcelain=v1']).catch(() => undefined), GIT_PROBE_MS);
		if (!status || status.exitCode !== 0) {
			return undefined;
		}
		return status.stdout.split('\n').filter(line => line.length > 3).map(changedPath).filter((path): path is string => !!path);
	}
}
