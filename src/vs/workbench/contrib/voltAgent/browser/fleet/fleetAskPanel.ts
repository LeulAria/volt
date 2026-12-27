/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, Dimension, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Orientation, Sash, SashState } from '../../../../../base/browser/ui/sash/sash.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IAgentTicketService } from '../tickets/agentTicketService.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

const OPEN_KEY = 'volt.fleet.ask.open';
const WIDTH_KEY = 'volt.fleet.ask.width';
const SESSION_KEY = 'volt.fleet.ask.session';
const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 320;
const MAX_WIDTH = 560;
/** What the page keeps beside the panel, however wide the panel was dragged. */
const PAGE_MIN_WIDTH = 360;

/** What the Fleet page shows beside the panel: the chat's questions are about it. */
export type FleetAskScope = 'agents' | 'tickets';

const LISTS = [
	'Answer every list (chats, subagents, queued messages, background processes, issues) with `ui_render`: one `list` component whose `items` each have an `id`, a `title`, a short `detail` (state, project, what it is doing or waiting for), a `value` (age or count) and an `icon`. Call `ui_components` once for the exact props, and for how a row offers actions such as "Open chat" or "Open issue". Never write such a list as a markdown list or table.',
	'Keep prose to a sentence or two around the list: what it shows, and what stands out. Say so plainly when there is nothing to list.',
	'You only report here: start, stop, message or change a chat or an issue only when the user asks for exactly that.',
].join('\n');

/** The first message's hidden lead: who the chat is, the tools that answer and how answers look. */
function guidance(scope: FleetAskScope): string {
	if (scope === 'tickets') {
		return [
			'You are the Fleet assistant on Volt\'s Fleet page, Issues tab. The user asks about the issues of their projects\' tracker: which need them, what is in review, what the backlog holds, what an issue\'s chats are doing.',
			'Read the tracker with the volt MCP ticket tools: `list_tickets` for the issues (filter by state or assignee), `read_ticket` for one issue with its description, comments and the Volt chats linked to it. For what a linked chat is doing use `thread_inspect` and `thread_read`; `fleet_status` gives every chat at once.',
			LISTS,
		].join('\n');
	}
	return [
		'You are the Fleet assistant on Volt\'s Fleet page, Agents tab. The user asks about their agents: which chats are active, what waits for them, what failed, what one chat or background process is doing.',
		'Read the fleet with the volt MCP tools: `fleet_status` (every chat with its state, subagents, queue and background processes), `fleet_find` and `thread_list` to find chats, `thread_inspect` for one chat\'s state, `thread_read` for what it said, `queue_list` for queued messages. For issues use the ticket tools (`list_tickets`, `read_ticket`).',
		LISTS,
	].join('\n');
}

function suggestions(scope: FleetAskScope): { readonly label: string; readonly icon: ThemeIcon }[] {
	return scope === 'tickets' ? [
		{ label: localize('voltFleetAsk.issuesNeedMe', "Which issues need me?"), icon: Codicon.bell },
		{ label: localize('voltFleetAsk.backlog', "Summarize the backlog"), icon: Codicon.listUnordered },
		{ label: localize('voltFleetAsk.inReview', "What's in review?"), icon: Codicon.gitPullRequest },
	] : [
		{ label: localize('voltFleetAsk.activeChats', "List active chats"), icon: Codicon.pulse },
		{ label: localize('voltFleetAsk.needsMe', "What needs me?"), icon: Codicon.bell },
		{ label: localize('voltFleetAsk.failedToday', "What failed today?"), icon: Codicon.error },
	];
}

/**
 * The Fleet page's chat, on its right edge: a real Volt chat (model picker, approvals, tools) that
 * is told, with its first message, to answer about the fleet in native lists. One chat, kept across
 * visits; New Chat starts another. It shows the chat's own input (AgentEditorInput.acquire) and lets
 * go of it while the panel or the page is hidden, so a run goes on and the chat can open in Agents.
 */
export class FleetAskPanel extends Disposable {

	private readonly element: HTMLElement;
	private readonly suggestEl: HTMLElement;
	private readonly chatHost: HTMLElement;
	private readonly sash: Sash;
	private readonly chatStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly inputListener = this._register(new MutableDisposable());
	private readonly suggestStore = this._register(new DisposableStore());
	private readonly _onDidChangeLayout = this._register(new Emitter<void>());
	/** The panel opened, closed or changed width: the page beside it has a new width. */
	readonly onDidChangeLayout: Event<void> = this._onDidChangeLayout.event;

	private open: boolean;
	private width: number;
	private pageVisible = false;
	private scope: FleetAskScope = 'agents';
	private chat: AgentEditor | undefined;
	private sessionId: string | undefined;
	/** The chat the editor shows now, once its input is set. */
	private boundId: string | undefined;
	/** Bumped by every bind and release, so a bind that finishes late does not win. */
	private binding = 0;
	private focusPending = false;
	private suggestShown: string | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly group: IEditorGroup,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storage: IStorageService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly workspace: IAgentWorkspaceService,
	) {
		super();
		this.open = storage.getBoolean(OPEN_KEY, StorageScope.PROFILE, false);
		this.width = this.clamp(storage.getNumber(WIDTH_KEY, StorageScope.PROFILE, DEFAULT_WIDTH));
		this.sessionId = storage.get(SESSION_KEY, StorageScope.PROFILE) || undefined;

		this.element = append(root, $('.volt-fleet-ask'));
		this.element.setAttribute('role', 'complementary');
		this.element.setAttribute('aria-label', localize('voltFleetAsk.aria', "Ask about the Fleet"));
		const head = append(this.element, $('.volt-fleet-ask-head'));
		append(head, $('span.volt-fleet-ask-title')).textContent = localize('voltFleetAsk.title', "Ask");
		const action = (icon: ThemeIcon, label: string, run: () => void) => {
			const button = append(head, $('button.volt-customize-icon-button')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('aria-label', label);
			button.appendChild(renderIcon(icon));
			setAgentTooltip(button, label);
			this._register(addDisposableListener(button, EventType.CLICK, run));
		};
		action(Codicon.add, localize('voltFleetAsk.new', "New Chat"), () => this.newChat());
		action(Codicon.close, localize('voltFleetAsk.close', "Close"), () => this.setOpen(false));

		this.suggestEl = append(this.element, $('.volt-fleet-ask-suggest'));
		this.suggestEl.hidden = true;
		this.chatHost = append(this.element, $('.volt-fleet-ask-chat.volt-agent-toolless'));

		// The panel's width is dragged on its left edge (VS Code's sash; double-click resets it).
		this.sash = this._register(new Sash(root, { getVerticalSashLeft: () => root.clientWidth - this.width }, { orientation: Orientation.VERTICAL }));
		let startWidth = this.width;
		this._register(this.sash.onDidStart(() => startWidth = this.width));
		this._register(this.sash.onDidChange(e => this.setWidth(startWidth - (e.currentX - e.startX))));
		this._register(this.sash.onDidReset(() => {
			this.setWidth(DEFAULT_WIDTH);
			this.storage.remove(WIDTH_KEY, StorageScope.PROFILE);
		}));
		this._register(this.sash.onDidEnd(() => this.storage.store(WIDTH_KEY, this.width, StorageScope.PROFILE, StorageTarget.USER)));

		this._register(toDisposable(() => this.release()));
		this.apply();
	}

	get isOpen(): boolean {
		return this.open;
	}

	toggle(): void {
		this.setOpen(!this.open, true);
	}

	/** The tab the page shows: an unstarted chat is told about that one, and offers its questions. */
	setScope(scope: FleetAskScope): void {
		if (this.scope === scope) {
			return;
		}
		this.scope = scope;
		this.syncEmpty();
	}

	/** The page is on screen (or not): the chat is only held while it is. */
	setPageVisible(visible: boolean): void {
		if (this.pageVisible === visible) {
			return;
		}
		this.pageVisible = visible;
		this.sync();
	}

	layout(): void {
		if (!this.open) {
			return;
		}
		const width = this.clamp(this.width);
		if (width !== this.width) {
			this.width = width;
			this.element.style.width = `${width}px`;
		}
		this.sash.layout();
		this.layoutChat();
	}

	focus(): void {
		this.chat?.focus();
	}

	private clamp(width: number): number {
		const room = (this.root.clientWidth || 4000) - PAGE_MIN_WIDTH;
		return Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, room, width)));
	}

	private setWidth(width: number): void {
		const next = this.clamp(width);
		if (next === this.width) {
			return;
		}
		this.width = next;
		this.element.style.width = `${next}px`;
		this.sash.layout();
		this.layoutChat();
		this._onDidChangeLayout.fire();
	}

	private setOpen(open: boolean, focus = false): void {
		if (this.open === open) {
			return;
		}
		this.open = open;
		this.focusPending = open && focus;
		this.storage.store(OPEN_KEY, open, StorageScope.PROFILE, StorageTarget.USER);
		this.apply();
		this._onDidChangeLayout.fire();
	}

	private apply(): void {
		this.root.classList.toggle('ask-open', this.open);
		this.element.hidden = !this.open;
		this.element.style.width = `${this.width}px`;
		this.sash.state = this.open ? SashState.Enabled : SashState.Disabled;
		if (this.open) {
			this.sash.layout();
		}
		this.sync();
	}

	// ---- The chat -------------------------------------------------------------------------

	/** Holds the chat while the panel shows on a visible page, lets go of it otherwise. */
	private sync(): void {
		if (!this.open || !this.pageVisible) {
			this.release();
			return;
		}
		if (this.chat && this.boundId && this.boundId === this.sessionId) {
			this.layoutChat();
			return;
		}
		void this.bind();
	}

	/** The panel's chat: the one kept from last time, else a new one in the project the window is on. */
	private session(): string {
		if (!this.sessionId) {
			this.sessionId = `agent-${generateUuid()}`;
			this.storage.store(SESSION_KEY, this.sessionId, StorageScope.PROFILE, StorageTarget.USER);
		}
		const project = this.sessionContext.activeProject;
		// A chat with no project gets its own folder with its first message (AgentEditor does that).
		if (project && !this.sessionContext.bindingFor(this.sessionId)) {
			attachSessionToProject(this.sessionContext, this.workspace, this.history, this.sessionId, project);
		}
		return this.sessionId;
	}

	private async bind(): Promise<void> {
		const seq = ++this.binding;
		const sessionId = this.session();
		const editor = this.chat ?? this.createChat();
		this.boundId = undefined;
		// The chat's own input: never ours to dispose; a panel that opens the chat takes it over, and it comes back here after.
		const input = AgentEditorInput.acquire(sessionId, this.instantiationService);
		this.inputListener.value = input.onWillDispose(() => {
			if (this.chat === editor && this.sessionId === sessionId) {
				this.boundId = undefined;
				getWindow(this.element).setTimeout(() => this.sync(), 0);
			}
		});
		try {
			await editor.setInput(input, { preserveFocus: true }, {}, CancellationToken.None);
		} catch {
			if (seq === this.binding) {
				this.release();
			}
			return;
		}
		if (seq !== this.binding || this.chat !== editor) {
			return;
		}
		this.boundId = sessionId;
		editor.setVisible(true);
		this.syncEmpty();
		this.layoutChat();
		if (this.focusPending) {
			this.focusPending = false;
			editor.focus();
		}
	}

	private createChat(): AgentEditor {
		const store = new DisposableStore();
		const editor = store.add(this.instantiationService.createInstance(AgentEditor, this.group));
		editor.create(this.chatHost);
		// The page decides where the chat works: its composer sits at the bottom, with no project or branch pickers.
		editor.setEmbeddedLayout({ bottomComposer: true, hideProjectPicker: true, hideBranchPicker: true, hideToolsStrip: true });
		store.add(editor.onDidChangeDock(() => this.syncEmpty()));
		// The first message lands in the transcript just after the send.
		store.add(editor.onDidComposerSend(() => getWindow(this.element).setTimeout(() => this.syncEmpty(), 0)));
		store.add(toDisposable(() => {
			if (this.chat === editor) {
				this.chat = undefined;
				this.boundId = undefined;
			}
			this.chatHost.replaceChildren();
		}));
		this.chatStore.value = store;
		this.chat = editor;
		return editor;
	}

	/** Lets go of the chat (its input stays with whoever records it: a run goes on). */
	private release(): void {
		this.binding++;
		this.inputListener.clear();
		const editor = this.chat;
		if (!editor) {
			return;
		}
		editor.setVisible(false);
		editor.clearInput();
		this.chatStore.clear();
	}

	private layoutChat(): void {
		if (!this.chat || !this.boundId || !this.open) {
			return;
		}
		const width = this.chatHost.clientWidth;
		const height = this.chatHost.clientHeight;
		if (width > 0 && height > 0) {
			this.chat.layout(new Dimension(width, height));
		}
	}

	/**
	 * An unstarted chat offers the tab's questions and carries the tab's guidance for its first
	 * message; a started one shows neither (the guidance was said with its first turn).
	 */
	private syncEmpty(): void {
		const empty = !!this.chat && !!this.boundId && this.chat.chatIsEmpty();
		if (empty && this.boundId) {
			this.setGuidance(this.boundId);
		}
		const shown = empty ? this.scope : undefined;
		if (shown === this.suggestShown) {
			return;
		}
		this.suggestShown = shown;
		this.suggestStore.clear();
		this.suggestEl.replaceChildren();
		this.suggestEl.hidden = !shown;
		if (shown) {
			append(this.suggestEl, $('.volt-fleet-ask-suggest-title')).textContent = shown === 'tickets'
				? localize('voltFleetAsk.introIssues', "Ask about your issues")
				: localize('voltFleetAsk.introAgents', "Ask about your agents");
			for (const item of suggestions(shown)) {
				const button = this.suggestStore.add(createVoltButton(this.suggestEl, 'ghost'));
				button.element.classList.add('volt-fleet-ask-suggestion');
				button.element.appendChild(renderIcon(item.icon));
				append(button.element, $('span.label')).textContent = item.label;
				button.element.setAttribute('aria-label', item.label);
				this.suggestStore.add(button.onDidClick(() => this.ask(item.label)));
			}
		}
		this.layoutChat();
	}

	private setGuidance(sessionId: string): void {
		const tickets = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentTicketService));
		// Rides with the chat's first message, and is not said again once a turn heard it.
		tickets?.setHandoff(sessionId, guidance(this.scope));
	}

	private ask(text: string): void {
		if (!this.chat || !this.boundId) {
			return;
		}
		if (this.chat.chatIsEmpty()) {
			this.setGuidance(this.boundId);
		}
		this.chat.submitPrompt(text);
		this.syncEmpty();
	}

	/** A fresh chat in the panel; the one before keeps running, and stays in the sidebar. */
	private newChat(): void {
		if (this.chat && this.boundId && this.chat.chatIsEmpty()) {
			this.chat.focus();
			return;
		}
		this.sessionId = undefined;
		this.storage.remove(SESSION_KEY, StorageScope.PROFILE);
		this.focusPending = true;
		this.release();
		this.sync();
	}
}
