/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findLast } from '../../../../../base/common/arraysFind.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ICodeEditorViewState } from '../../../../../editor/common/editorCommon.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { EditorInputCapabilities, GroupIdentifier, IEditorSerializer, IRevertOptions, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { AgentSessionStatus, IAgentHistoryService, IAgentSessionHandle, IAgentSessionTranscript, IAgentSessionTurn } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService, IVoltSeedMessage } from '../../../../services/voltRuntime/common/runtime.js';
import { isCompactCommand } from '../../../../services/voltRuntime/common/compaction.js';
import { handoffActivityOf } from '../blocks/agentHandoffActivity.js';
import type { IAgentAssistantMessage, IAgentMessage, IAgentPromptDisplay, IAgentUserMessage } from './agentEditor.js';
import { AgentHistoryCodec, assistantSummary, userMessageText } from '../history/agentHistoryCodec.js';
import { AgentSessionController, IAgentSessionControl } from './agentSessionController.js';
import { ChatReadAhead } from './agentChatReadAhead.js';
import type { IAgentDisplayMention } from '../composer/agentMentions.js';

const AgentEditorIcon = registerIcon('volt-agent-editor-label-icon', Codicon.robot, localize('voltAgentEditorLabelIcon', 'Icon of the New Agent editor tab.'));
export const AgentSidePanelIcon = registerIcon('volt-agent-panel', Codicon.commentDiscussion, localize('voltAgentSidePanelIcon', 'Icon of the Toggle Agents Side Bar title-bar action.'));

export const AGENT_EDITOR_ID = 'workbench.editor.voltAgent';
export const AGENT_EDITOR_INPUT_ID = 'workbench.input.voltAgent';
export const NEW_AGENT_COMMAND_ID = 'workbench.action.newAgent';
export const NEW_AGENT_TAB_COMMAND_ID = 'workbench.action.voltAgent.newAgentTab';
export const REPLACE_AGENT_COMMAND_ID = 'workbench.action.voltAgent.replaceAgent';
export const OPEN_AGENT_COMMAND_ID = 'workbench.action.voltAgent.openSession';
/**
 * Desktop only: moves chats to a new window, which shows the first. Takes one chat id or an array
 * of them; only those chats (and their side chats) move, the rest of their projects stay here.
 */
export const OPEN_AGENT_IN_NEW_WINDOW_COMMAND_ID = 'volt.agent.openChatInNewWindow';
/** Desktop only: moves a project (its id) with every chat of it this window lists to a new window. */
export const OPEN_PROJECT_IN_NEW_WINDOW_COMMAND_ID = 'volt.agent.openProjectInNewWindow';
export const OPEN_AGENT_HISTORY_COMMAND_ID = 'workbench.action.voltAgent.showHistory';
export const TOGGLE_AGENT_DRAWER_COMMAND_ID = 'workbench.action.voltAgent.toggleDrawer';
export const EXPORT_AGENT_TRANSCRIPT_COMMAND_ID = 'workbench.action.voltAgent.exportTranscript';
export const OPEN_AGENT_SETTINGS_COMMAND_ID = 'workbench.action.voltAgent.openSettings';
export const OPEN_AGENT_CUSTOMIZE_COMMAND_ID = 'workbench.action.voltAgent.customize';
/** Image files (URIs) as attachment chips in the composer of the chat on screen; true when a chat took them. */
export const ATTACH_IMAGES_TO_CHAT_COMMAND_ID = 'volt.agent.attachImagesToChat';
export const OPEN_AGENT_SIDE_PANEL_COMMAND_ID = 'workbench.action.openAgentSidePanel';
export const AGENT_SIDE_PANEL_VIEW_ID = 'workbench.panel.voltAgent.view';

export const AGENT_SUBMIT_COMMAND_ID = 'workbench.action.voltAgent.submit';
export const AGENT_FIND_COMMAND_ID = 'workbench.action.voltAgent.find';
export const AGENT_FIND_HIDE_COMMAND_ID = 'workbench.action.voltAgent.hideFind';
export const AGENT_FIND_NEXT_COMMAND_ID = 'workbench.action.voltAgent.findNext';
export const AGENT_FIND_PREVIOUS_COMMAND_ID = 'workbench.action.voltAgent.findPrevious';
export const AGENT_FIND_TOGGLE_REGEX_COMMAND_ID = 'workbench.action.voltAgent.toggleFindRegex';
export const AGENT_FIND_TOGGLE_WHOLE_WORD_COMMAND_ID = 'workbench.action.voltAgent.toggleFindWholeWord';
export const AGENT_FIND_TOGGLE_CASE_COMMAND_ID = 'workbench.action.voltAgent.toggleFindCaseSensitive';
export const AGENT_EDITOR_LINE_NUMBERS_SETTING = 'volt.agent.editor.lineNumbers';

/**
 * Streaming replies are snapshotted to disk at most this often. A snapshot writes the live reply
 * alone (beside the chat's log), so a crash loses at most this much of a reply that was streaming.
 */
const PARTIAL_SNAPSHOT_INTERVAL_MS = 10_000;
/** How often a streaming reply tells the chat lists what the agent is doing now (nothing is written to disk). */
const LIVE_SUMMARY_INTERVAL_MS = 1_000;

/**
 * One saved turn as the model saw it, added to `transcript`: the prompt, then what the reply said
 * and did. A completed compaction starts the transcript over from its summary.
 */
function appendModelTurn(transcript: IVoltSeedMessage[], turn: IAgentSessionTurn, assistant: IAgentAssistantMessage | undefined, cwd: string | undefined): IVoltSeedMessage[] {
	const compactCommand = isCompactCommand(turn.user.text);
	if (!compactCommand) {
		transcript.push({ role: 'user', content: turn.user.text });
	}
	if (!turn.assistant || !assistant) {
		return transcript;
	}
	const compaction = findLast(assistant.segments, segment => segment.kind === 'compaction' && segment.compaction.status === 'completed' && !!segment.compaction.summary?.trim());
	if (compaction?.kind === 'compaction') {
		transcript = [{ role: 'assistant', content: compaction.compaction.summary!.trim(), compacted: true }];
		if (compactCommand) {
			return transcript;
		}
	}
	// What the model said, not the saved plain text: that one also lists tool rows and
	// their raw input, which a model handed this chat read back as part of the reply.
	const reply = assistant.text?.trim() || turn.assistant.text;
	const activity = handoffActivityOf(assistant.segments, cwd);
	const model = (assistant as { model?: { label?: string } }).model?.label;
	if (reply || activity) {
		transcript.push({ role: 'assistant', content: reply ?? '', ...(model ? { model } : {}), ...(activity ? { activity } : {}) });
	}
	return transcript;
}

/** A saved chat's conversation as its model saw it (for another session to be briefed with). */
export async function loadModelTranscript(codec: AgentHistoryCodec, transcript: IAgentSessionTranscript): Promise<IVoltSeedMessage[]> {
	let messages: IVoltSeedMessage[] = [];
	for (const turn of transcript.turns) {
		const assistant = turn.assistant ? await codec.thawAssistant(turn.assistant.message, true, turn.assistant.at) : undefined;
		messages = appendModelTurn(messages, turn, assistant, transcript.worktreePath);
	}
	return messages;
}

/**
 * Inputs closed while their agent was still running. They keep recording until
 * the run ends, and a new input for the same chat takes over their state.
 */
const runningDetached = new Map<string, AgentEditorInput>();

/** Inputs alive now, by chat: the newest one owns the chat's transcript and controller. */
const liveInputs = new Map<string, AgentEditorInput>();

/**
 * Chats read ahead of their open (the sidebar row under the pointer, the one keyboard focus is on). The agent
 * server answers an open with the whole transcript: a round trip, the server reading a chat it has not loaded, and
 * the window parsing it, 40-260 ms before a chat could draw. Read while the pointer rests on its row, the chat is
 * ready when the row is pressed and draws in the frame after the press. Whatever input opens the chat next takes
 * the read-ahead one over ({@link AgentEditorInput.adoptReadAhead}); one nobody opens is let go after a while.
 */
let readAhead: ChatReadAhead<AgentEditorInput> | undefined;
/** The instantiation service of the list that asked last (a list can be rebuilt with a new scope). */
let readAheadInstantiation: IInstantiationService | undefined;
/** The pointer rests on a row this long before its chat is read: passing over the list reads nothing. */
const READ_AHEAD_DWELL_MS = 40;
/** A chat read ahead and not opened is let go after this (the server keeps it loaded a while longer). */
const READ_AHEAD_KEEP_MS = 30_000;
/** Chats kept read ahead at once. */
const READ_AHEAD_MAX = 2;

/**
 * Makes the controller of a new input. A window running its agents in the Volt agent server
 * installs one that mirrors the server's controller; undefined runs the chat in this process.
 */
export type AgentSessionControlFactory = (input: AgentEditorInput, instantiationService: IInstantiationService) => IAgentSessionControl | undefined;
let controlFactory: AgentSessionControlFactory | undefined;

export function setAgentSessionControlFactory(factory: AgentSessionControlFactory | undefined): void {
	controlFactory = factory;
}

const onDidCreateInputEmitter = new Emitter<AgentEditorInput>();
/** Every new agent input (the agent server publishes their transcripts). */
export const onDidCreateAgentEditorInput: Event<AgentEditorInput> = onDidCreateInputEmitter.event;

export interface IAgentQueuedPrompt {
	id: string;
	text: string;
	display?: IAgentPromptDisplay;
	/** The mode the prompt was queued in; it runs in that mode, also after a reload. */
	mode?: string;
}

/**
 * Editor input for one agent session. Owns the durable history binding: it
 * loads the transcript and draft when first shown, records every turn as it
 * happens, and keeps the tab title in sync with the stored session title.
 */
export class AgentEditorInput extends EditorInput {

	static readonly TypeID = AGENT_EDITOR_INPUT_ID;
	static readonly EditorID = AGENT_EDITOR_ID;

	private hasUnsavedContent = false;

	draft = '';
	draftMentions: IAgentDisplayMention[] = [];
	/** The composer's scroll, caret and selection when the chat was last left, for the draft it then held. */
	draftView: { readonly draft: string; readonly state: ICodeEditorViewState } | undefined;
	composerZoomed = false;
	composerHeight: number | undefined;
	messages: IAgentMessage[] = [];
	promptQueue: IAgentQueuedPrompt[] = [];
	queueExpanded = false;
	contextUsed?: number;
	contextWindow?: number;
	/** Mode restored from history, applied by the editor on first show. */
	restoredMode: string | undefined;
	/** The mode picked in this chat, saved or not yet (a new chat has nothing to save until it is sent). */
	chosenMode: string | undefined;

	private readonly codec: AgentHistoryCodec;
	private historyHandle: IAgentSessionHandle | undefined;
	private loading: Promise<void> | undefined;
	private loadSettled = false;
	private lastTitle: string | undefined;
	private lastPartialAt = 0;
	private lastDraftSignature: string | undefined;
	private recordChain: Promise<void> = Promise.resolve();
	private partialTimer: ReturnType<typeof setTimeout> | undefined;
	private lastLiveSummaryAt = 0;
	private liveSummaryTimer: ReturnType<typeof setTimeout> | undefined;
	private draftTimer: ReturnType<typeof setTimeout> | undefined;
	/** Reduces and records this chat's run events, whether or not a panel shows it. */
	private _controller: IAgentSessionControl;
	private detached = false;
	private adopted = false;

	static getNewEditorUri(): URI {
		return URI.from({ scheme: Schemas.voltAgent, path: `agent-${generateUuid()}` });
	}

	static uriForSession(sessionId: string): URI {
		return URI.from({ scheme: Schemas.voltAgent, path: sessionId });
	}

	constructor(
		readonly resource: URI,
		@IAgentHistoryService private readonly historyService: IAgentHistoryService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.codec = new AgentHistoryCodec(historyService);
		const running = runningDetached.get(this.sessionId);
		const readFirst = running ? undefined : readAhead?.take(this.sessionId);
		if (running) {
			runningDetached.delete(this.sessionId);
			this._controller = running.handOver(this);
		} else if (readFirst && !readFirst.isDisposed()) {
			this._controller = readFirst.adoptReadAhead(this);
		} else {
			this._controller = controlFactory?.(this, instantiationService) ?? instantiationService.createInstance(AgentSessionController, this);
		}
		liveInputs.set(this.sessionId, this);
		this.lastTitle = historyService.get(this.sessionId)?.title || undefined;
		this._register(historyService.onDidChange(() => {
			const title = historyService.get(this.sessionId)?.title || undefined;
			if (title !== this.lastTitle) {
				this.lastTitle = title;
				this._onDidChangeLabel.fire();
			}
		}));
		onDidCreateInputEmitter.fire(this);
	}

	get controller(): IAgentSessionControl {
		return this._controller;
	}

	/**
	 * The input that owns a chat's transcript right now: the one a panel shows, one still recording
	 * after its panel closed, or a new headless one. The orchestrator runs turns through it, so a
	 * subagent's chat or a background queue works with no panel open; a panel that opens the chat
	 * later takes the live transcript over.
	 */
	static acquire(sessionId: string, instantiationService: IInstantiationService): AgentEditorInput {
		const live = liveInputs.get(sessionId);
		if (live && !live.isDisposed()) {
			// A chat only read ahead is nobody's yet: it is held like a new input, not let go mid-run.
			if (readAhead?.take(sessionId) === live) {
				live.holdUntilIdle();
			}
			return live;
		}
		const detached = runningDetached.get(sessionId);
		if (detached) {
			return detached;
		}
		const input = instantiationService.createInstance(AgentEditorInput, AgentEditorInput.uriForSession(sessionId));
		input.holdUntilIdle();
		return input;
	}

	/** Headless: keep recording until the run ends, then let go (unless a panel adopted it first). */
	private holdUntilIdle(): void {
		this.detached = true;
		runningDetached.set(this.sessionId, this);
		const idle = this._controller.onDidBecomeIdle(() => {
			idle.dispose();
			if (runningDetached.get(this.sessionId) === this) {
				runningDetached.delete(this.sessionId);
			}
			this.detached = false;
			this.dispose();
		});
	}

	/**
	 * Reads chat `sessionId` ahead of its open, when the window runs its chats in the agent server (a window that
	 * reads history itself prefetches through the history service). Calls for the same chat while the pointer rests
	 * on it are one read.
	 */
	static readAhead(sessionId: string, instantiationService: IInstantiationService): void {
		if (!controlFactory) {
			return;
		}
		readAheadInstantiation = instantiationService;
		readAhead ??= new ChatReadAhead<AgentEditorInput>(
			id => {
				const live = liveInputs.get(id);
				if ((live && !live.isDisposed()) || runningDetached.has(id) || !readAheadInstantiation) {
					return undefined;
				}
				return readAheadInstantiation.createInstance(AgentEditorInput, AgentEditorInput.uriForSession(id));
			},
			input => input.ensureLoaded(),
			input => input.dispose(),
			{ dwellMs: READ_AHEAD_DWELL_MS, keepMs: READ_AHEAD_KEEP_MS, max: READ_AHEAD_MAX },
		);
		readAhead.intend(sessionId);
	}

	/** Chat `sessionId`'s transcript when this window has it loaded. */
	static loadedMessages(sessionId: string): readonly IAgentMessage[] | undefined {
		const live = liveInputs.get(sessionId);
		return live && !live.isDisposed() && live.isLoaded ? live.messages : undefined;
	}

	/** The pointer left the chat list: a chat still waiting out its dwell is not read. */
	static cancelReadAhead(): void {
		readAhead?.cancel();
	}

	/** Lets every chat read ahead go (tests; a window that stops using the agent server). */
	static resetReadAhead(): void {
		readAhead?.dispose();
		readAhead = undefined;
		readAheadInstantiation = undefined;
	}

	/**
	 * Gives the input opening this read-ahead chat its transcript, history log and controller; its load, when still
	 * under way, finishes into `next`. This input lets go once the load has settled.
	 */
	private adoptReadAhead(next: AgentEditorInput): IAgentSessionControl {
		this.adopted = true;
		next.messages = this.messages;
		next.historyHandle = this.historyHandle;
		next.recordChain = this.recordChain;
		const loaded = this.ensureLoaded().then(() => {
			next.messages = this.messages;
			next.contextUsed = this.contextUsed;
			next.contextWindow = this.contextWindow;
			next.restoredMode = this.restoredMode;
			next.historyHandle ??= this.historyHandle;
			if (!next.draft.trim() && !next.promptQueue.length && (this.draft || this.promptQueue.length)) {
				next.draft = this.draft;
				next.draftMentions = this.draftMentions;
				next.promptQueue = this.promptQueue;
				next.hasUnsavedContent = this.hasUnsavedContent;
				next.lastDraftSignature = this.lastDraftSignature;
			}
		});
		void next.setLoading(loaded);
		void loaded.finally(() => this.dispose());
		this._controller.setHost(next);
		return this._controller;
	}

	/** Gives a reopened input the live transcript, history log, and controller of the run still going here. */
	private handOver(next: AgentEditorInput): IAgentSessionControl {
		this.adopted = true;
		next.messages = this.messages;
		next.contextUsed = this.contextUsed;
		next.contextWindow = this.contextWindow;
		next.restoredMode = this.restoredMode;
		next.chosenMode = this.chosenMode;
		next.historyHandle = this.historyHandle;
		next.recordChain = this.recordChain;
		next.lastPartialAt = this.lastPartialAt;
		void next.setLoading(Promise.resolve());
		this._controller.setHost(next);
		return this._controller;
	}

	/** Matches the runtime session key so history and runtime share one id. */
	get sessionId(): string {
		// Read for every event of every chat: worked out once, as the resource never changes.
		return this._sessionId ??= this.resource.path.replace(/\//g, '') || 'agent';
	}
	private _sessionId: string | undefined;

	//#region History

	private get history(): IAgentSessionHandle {
		this.historyHandle ??= this.historyService.open(this.sessionId);
		return this.historyHandle;
	}

	/** Load transcript and draft from disk once. Safe to call repeatedly. */
	ensureLoaded(): Promise<void> {
		return this.loading ?? this.setLoading(this.doLoad());
	}

	/** The transcript and draft have been read: {@link messages} is the chat's. */
	get isLoaded(): boolean {
		return this.loadSettled;
	}

	private setLoading(loading: Promise<void>): Promise<void> {
		this.loading = loading;
		loading.then(() => {
			if (this.loading === loading) {
				this.loadSettled = true;
			}
		}, () => {
			// A failed read (the agent server dropped the connection, or was restarting) is not kept: the next
			// call reads again. Kept, it drew the chat empty on every open until the window was reloaded.
			if (this.loading === loading) {
				this.loading = undefined;
			}
		});
		return loading;
	}

	private async doLoad(): Promise<void> {
		await this.historyService.whenReady;
		if (this._controller.loadTranscript) {
			return this.loadFromController(this._controller.loadTranscript.bind(this._controller));
		}
		if (!this.historyService.has(this.sessionId)) {
			return;
		}
		const handle = this.history;
		const [transcript, draft] = await Promise.all([handle.load(), handle.loadDraft()]);
		if (this.isDisposed()) {
			return;
		}
		if (!this.messages.length && transcript.turns.length) {
			const messages: IAgentMessage[] = [];
			let modelTranscript: IVoltSeedMessage[] = [];
			for (const turn of transcript.turns) {
				const user = await this.codec.thawUser(turn.user.message);
				if (!user) {
					continue;
				}
				user.id = turn.id;
				messages.push(user);
				const assistant = turn.assistant ? await this.codec.thawAssistant(turn.assistant.message, true, turn.assistant.at) : undefined;
				if (assistant) {
					assistant.id = turn.id;
					messages.push(assistant);
				}
				modelTranscript = appendModelTurn(modelTranscript, turn, assistant, transcript.worktreePath);
			}
			this.messages = messages;
			const origin = transcript.importedFrom;
			// Once the chat went on in Volt, the session it came from no longer has all of it.
			const imported = origin && (origin.resume && origin.turns === transcript.turns.length ? origin.resume : true);
			this.runtime.seedSession(this.sessionId, modelTranscript, imported ? { imported } : undefined);
		}
		this.runtime.rememberWorktree(this.sessionId, transcript.worktreePath, transcript.worktreeBranch);
		this.restoredMode = transcript.mode;
		if (draft && !this.draft.trim() && !this.promptQueue.length) {
			this.draft = draft.text;
			this.draftMentions = (await this.codec.thawMentions(draft.mentions)) ?? [];
			this.promptQueue = await this.thawQueue(draft.queue);
			this.hasUnsavedContent = !!this.draft.trim();
			this.lastDraftSignature = this.draftSignature();
		}
	}

	/**
	 * Another process owns the transcript (the agent server) and has already seeded the model's
	 * transcript and worktree; the draft and queue are still this window's.
	 */
	private async loadFromController(load: () => Promise<{ readonly messages: IAgentMessage[]; readonly contextUsed?: number; readonly contextWindow?: number }>): Promise<void> {
		const [transcript, draft] = await Promise.all([
			load(),
			this.historyService.has(this.sessionId) ? this.history.loadDraft() : Promise.resolve(undefined),
		]);
		if (this.isDisposed()) {
			return;
		}
		this.messages = transcript.messages;
		this.contextUsed = transcript.contextUsed;
		this.contextWindow = transcript.contextWindow;
		this.restoredMode = this.historyService.get(this.sessionId)?.mode;
		if (draft && !this.draft.trim() && !this.promptQueue.length) {
			this.draft = draft.text;
			this.draftMentions = (await this.codec.thawMentions(draft.mentions)) ?? [];
			this.promptQueue = await this.thawQueue(draft.queue);
			this.hasUnsavedContent = !!this.draft.trim();
			this.lastDraftSignature = this.draftSignature();
		}
	}

	private async thawQueue(stored: unknown[] | undefined): Promise<IAgentQueuedPrompt[]> {
		if (!Array.isArray(stored)) {
			return [];
		}
		const queue: IAgentQueuedPrompt[] = [];
		for (const raw of stored) {
			if (!raw || typeof raw !== 'object' || typeof (raw as { text?: unknown }).text !== 'string') {
				continue;
			}
			const item = raw as { id?: string; text: string; display?: { text: string; mentions?: unknown }; mode?: unknown };
			queue.push({
				id: typeof item.id === 'string' ? item.id : `q-${generateUuid()}`,
				text: item.text,
				display: item.display ? { text: item.display.text, mentions: await this.codec.thawMentions(item.display.mentions) } : undefined,
				...(typeof item.mode === 'string' ? { mode: item.mode } : {}),
			});
		}
		return queue;
	}

	recordUser(message: IAgentUserMessage): void {
		const turn = message.id ??= generateUuid();
		const handle = this.history;
		const frozen = this.codec.freezeUser(message);
		this.sequence(async () => handle.appendUser(turn, userMessageText(message), await frozen));
	}

	recordAssistant(message: IAgentAssistantMessage, final: boolean, status: AgentSessionStatus, plainText: string): void {
		const turn = message.id;
		if (!turn) {
			return;
		}
		if (this._controller.forwardRecord) {
			// The owner of the transcript records it (and throttles partial snapshots).
			this._controller.forwardRecord({ kind: 'assistant', message, final, status });
			return;
		}
		if (final) {
			if (this.liveSummaryTimer !== undefined) {
				clearTimeout(this.liveSummaryTimer);
				this.liveSummaryTimer = undefined;
			}
		} else {
			this.noteLiveSummary(message, turn, plainText);
		}
		if (this.partialTimer !== undefined) {
			clearTimeout(this.partialTimer);
			this.partialTimer = undefined;
		}
		if (!final) {
			const elapsed = Date.now() - this.lastPartialAt;
			if (elapsed < PARTIAL_SNAPSHOT_INTERVAL_MS) {
				this.partialTimer = setTimeout(() => {
					this.partialTimer = undefined;
					if (message.activity?.streaming) {
						this.recordAssistant(message, false, status, plainText);
					}
				}, PARTIAL_SNAPSHOT_INTERVAL_MS - elapsed);
				return;
			}
		}
		this.lastPartialAt = Date.now();
		const summary = assistantSummary(message, plainText);
		const handle = this.history;
		// A snapshot that cannot be frozen (an attachment that failed to store) still records the reply:
		// dropped, the chat's record would read "running" after its turn ended.
		const frozen = this.codec.freezeAssistant(message).catch(() => undefined);
		this.sequence(async () => handle.appendAssistant({ turn, final, status, text: plainText, summary, message: await frozen }));
	}

	/**
	 * Tells the chat lists what the streaming reply says the agent is doing, at most once per
	 * {@link LIVE_SUMMARY_INTERVAL_MS}. The last change inside a window is sent when the window ends,
	 * so a line said just before a long tool call is not lost.
	 */
	private noteLiveSummary(message: IAgentAssistantMessage, turn: string, plainText: string): void {
		const elapsed = Date.now() - this.lastLiveSummaryAt;
		if (elapsed < LIVE_SUMMARY_INTERVAL_MS) {
			this.liveSummaryTimer ??= setTimeout(() => {
				this.liveSummaryTimer = undefined;
				if (message.activity?.streaming) {
					this.noteLiveSummary(message, turn, plainText);
				}
			}, LIVE_SUMMARY_INTERVAL_MS - elapsed);
			return;
		}
		this.lastLiveSummaryAt = Date.now();
		this.history.noteLiveSummary?.(turn, assistantSummary(message, plainText));
	}

	/** Records are appended in call order even though freezing is asynchronous. */
	private sequence(work: () => Promise<void>): void {
		this.recordChain = this.recordChain.then(work, work).catch(() => undefined);
	}

	recordTruncate(message: IAgentMessage | undefined): void {
		const turn = message?.id;
		if (turn && this._controller.forwardRecord) {
			this._controller.forwardRecord({ kind: 'truncate', messageId: turn });
			return;
		}
		if (turn) {
			const handle = this.history;
			this.sequence(async () => handle.truncate(turn));
		}
	}

	recordMode(mode: string): void {
		this.chosenMode = mode;
		if (this.restoredMode !== mode && (this.messages.length || this.historyService.has(this.sessionId))) {
			this.restoredMode = mode;
			const handle = this.history;
			this.sequence(async () => handle.setMeta({ mode }));
		}
	}

	private draftSignature(): string {
		if (!this.draft.trim() && !this.promptQueue.length) {
			return '';
		}
		return JSON.stringify([this.draft, this.draftMentions.map(m => [m.kind, m.label, m.value, m.image?.bytes.byteLength ?? m.video?.size]), this.promptQueue.map(item => [item.id, item.text, item.mode])]);
	}

	/** Debounced; persists the composer text, mentions and queued prompts. */
	scheduleDraftSave(): void {
		if (this.draftTimer !== undefined) {
			return;
		}
		this.draftTimer = setTimeout(() => {
			this.draftTimer = undefined;
			void this.saveDraft();
		}, 400);
	}

	private async saveDraft(force = false): Promise<void> {
		if (this.isDisposed() && !force) {
			return;
		}
		const text = this.draft;
		const hasContent = !!text.trim() || this.promptQueue.length > 0;
		const signature = this.draftSignature();
		if (signature === this.lastDraftSignature) {
			return;
		}
		this.lastDraftSignature = signature;
		if (!hasContent) {
			if (this.historyHandle || this.historyService.has(this.sessionId)) {
				this.history.saveDraft(undefined);
			}
			return;
		}
		const [mentions, queue] = await Promise.all([
			this.codec.freezeMentions(this.draftMentions),
			Promise.all(this.promptQueue.map(async item => ({
				id: item.id,
				text: item.text,
				display: item.display ? { text: item.display.text, mentions: await this.codec.freezeMentions(item.display.mentions) } : undefined,
				...(item.mode ? { mode: item.mode } : {}),
			}))),
		]);
		if (!this.isDisposed() || force) {
			this.history.saveDraft({ text, mentions, queue });
		}
	}

	//#endregion

	setHasUnsavedContent(value: boolean): void {
		this.hasUnsavedContent = value;
	}

	hasDraftContent(): boolean {
		return this.hasUnsavedContent;
	}

	override async revert(_group: GroupIdentifier, _options?: IRevertOptions): Promise<void> {
		this.draft = '';
		this.draftMentions = [];
		this.setHasUnsavedContent(false);
		this.scheduleDraftSave();
	}

	override get typeId(): string {
		return AgentEditorInput.TypeID;
	}

	override get editorId(): string | undefined {
		return AgentEditorInput.EditorID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Singleton | EditorInputCapabilities.CanDropIntoEditor;
	}

	override getName(): string {
		return this.lastTitle || localize('voltAgentEditorName', "New Agent");
	}

	/** The stored session title, if the chat has one. */
	get storedTitle(): string | undefined {
		return this.lastTitle;
	}

	/**
	 * Title saved with the restored tab. Tabs render before history is read,
	 * so without it every tab starts as "New Agent" and resizes a moment later.
	 */
	seedTitle(title: string | undefined): void {
		if (title && !this.lastTitle) {
			this.lastTitle = title;
		}
	}

	/**
	 * In another chat's right panel this chat keeps its transcript instead of the compact
	 * composer-only chrome: it was opened to be read (Explain / Review from the Git Graph).
	 * Saved with the tab.
	 */
	showTranscriptInTools = false;

	override getIcon(): ThemeIcon {
		return AgentEditorIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (super.matches(other)) {
			return true;
		}
		return other instanceof AgentEditorInput && other.resource.toString() === this.resource.toString();
	}

	override dispose(): void {
		if (liveInputs.get(this.sessionId) === this) {
			liveInputs.delete(this.sessionId);
		}
		if (this.detached) {
			return;
		}
		if (this.adopted) {
			// The reopened input owns the controller and the history log now (and records a run still going).
			super.dispose();
			return;
		}
		// Closing a busy chat does not stop its agent: keep recording until the run ends.
		if (this._controller.isRunning) {
			this.detached = true;
			runningDetached.set(this.sessionId, this);
			const idle = this._controller.onDidBecomeIdle(() => {
				idle.dispose();
				if (runningDetached.get(this.sessionId) === this) {
					runningDetached.delete(this.sessionId);
				}
				this.detached = false;
				this.dispose();
			});
			super.dispose();
			return;
		}
		this._controller.dispose();
		if (this.partialTimer !== undefined) {
			clearTimeout(this.partialTimer);
			this.partialTimer = undefined;
		}
		const handle = this.historyHandle;
		if (handle) {
			const pendingDraft = this.draftTimer !== undefined;
			if (pendingDraft) {
				clearTimeout(this.draftTimer);
				this.draftTimer = undefined;
			}
			// Let in-flight records land, persist the draft, then compact and release the log.
			void this.recordChain
				.then(() => pendingDraft ? this.saveDraft(true) : undefined)
				.finally(() => void handle.close());
		}
		super.dispose();
	}
}

export class AgentEditorInputSerializer implements IEditorSerializer {
	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof AgentEditorInput;
	}

	serialize(editorInput: EditorInput): string | undefined {
		if (!(editorInput instanceof AgentEditorInput)) {
			return undefined;
		}
		const resource = editorInput.resource.toString();
		const title = editorInput.storedTitle;
		const transcript = editorInput.showTranscriptInTools || undefined;
		return title || transcript ? JSON.stringify({ resource, title, transcript }) : resource;
	}

	deserialize(instantiationService: IInstantiationService, serializedEditorInput: string): EditorInput | undefined {
		try {
			// Older windows stored the bare resource.
			let resource = serializedEditorInput;
			let title: string | undefined;
			let transcript = false;
			if (serializedEditorInput.startsWith('{')) {
				const parsed = JSON.parse(serializedEditorInput) as { resource?: unknown; title?: unknown; transcript?: unknown };
				if (typeof parsed.resource !== 'string') {
					return undefined;
				}
				resource = parsed.resource;
				title = typeof parsed.title === 'string' ? parsed.title : undefined;
				transcript = parsed.transcript === true;
			}
			const input = instantiationService.createInstance(AgentEditorInput, URI.parse(resource));
			input.seedTitle(title);
			input.showTranscriptInTools = transcript;
			return input;
		} catch {
			return undefined;
		}
	}
}
