/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, Dimension, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltPrRepoRef } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { matchPrFileMention } from '../../common/agentPrSummary.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { setPageContext } from '../visuals/agentVisualBridge.js';
import { openAgentPanel } from '../workspace/agentPanels.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { IAgentPullRequestService } from './agentPullRequestService.js';

/** Each pull request's Deep Dive chat, so opening it again goes on with the same review. */
const SESSIONS_KEY = 'volt.pullRequests.deepDiveChats';
const WIDTH_KEY = 'volt.pullRequests.deepDiveWidth';
const FOLLOW_KEY = 'volt.pullRequests.deepDiveFollow';
const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 340;
/** The pull request keeps at least this much beside the chat. */
const MIN_MAIN_WIDTH = 380;
const MAX_REMEMBERED = 200;
/** The reply streams: the diff follows the file it names once the text settles this long. */
const FOLLOW_DELAY_MS = 350;

export interface IPrDeepDiveTarget {
	readonly key: string;
	readonly repo: IVoltPrRepoRef;
	readonly number: number;
	readonly url: string;
	readonly title: string;
	/** The folder the chat works in: the pull request's clone. */
	readonly folder?: string;
}

/** Lines of a changed file, attached to the composer as a chip the agent reads as the quoted code. */
export interface IPrDeepDiveSelection {
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly code: string;
	/** The Code tab's model of the file, for the chip to open when the chat has no clone. */
	readonly resource?: URI;
}

/** What to put in the chat's composer: `text` replaces it, goes under it (`append`) or is sent (`send`); a `selection` becomes a chip at its end. */
export interface IPrDeepDiveAsk {
	readonly text?: string;
	readonly send?: boolean;
	readonly append?: boolean;
	readonly model?: string;
	readonly selection?: IPrDeepDiveSelection;
}

/** Code quoted for one chip; longer selections are cut. */
const MAX_SELECTION_CHARS = 6_000;

/** What the agent reads in the chip's place: the file and lines, then the code fenced (the fence outlasts any backticks in it). */
export function prSelectionMentionText(selection: Pick<IPrDeepDiveSelection, 'path' | 'startLine' | 'endLine' | 'code'>): string {
	const lines = selection.startLine === selection.endLine ? `${selection.startLine}` : `${selection.startLine}-${selection.endLine}`;
	// The comment button without a selection quotes the file's patch.
	const language = selection.code.startsWith('@@') ? 'diff' : /\.([A-Za-z0-9]+)$/.exec(selection.path)?.[1] ?? '';
	const code = selection.code.replace(/\s+$/, '');
	const quoted = code.length > MAX_SELECTION_CHARS ? `${code.slice(0, MAX_SELECTION_CHARS)}\n... (cut)` : code;
	const fence = '`'.repeat(Math.max(3, ...(quoted.match(/`+/g) ?? []).map(run => run.length + 1)));
	// Ends on a newline: what is typed after the chip must not land on the closing fence.
	return `\`${selection.path}:${lines}\`\n${fence}${language}\n${quoted}\n${fence}\n`;
}

export interface IPrDeepDiveDelegate {
	/** What the chat reads about the pull request with its next message. */
	context(): string | undefined;
	/** The pull request's changed files. */
	paths(): readonly string[];
	/** The chat named a changed file: show it in the diff. */
	reveal(path: string, line?: number, endLine?: number): void;
	/** The panel opened, closed or was resized. */
	didChange(): void;
}

/**
 * The pull request view's Deep Dive: a real chat (model picker, approvals, queue) in a panel on the
 * view's right, one per pull request, that knows the pull request, its files and its diff. A file
 * it names scrolls the diff beside it to that change and lights the lines.
 */
export class AgentPullRequestDeepDive extends Disposable {

	readonly element: HTMLElement;
	private readonly sash: HTMLElement;
	private readonly titleEl: HTMLElement;
	private readonly followButton: HTMLButtonElement;
	private readonly chatHost: HTMLElement;
	private readonly chatStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly inputListener = this._register(new MutableDisposable());
	private readonly follower = this._register(new RunOnceScheduler(() => this.followMentions(), FOLLOW_DELAY_MS));
	private chat: AgentEditor | undefined;
	private target: IPrDeepDiveTarget | undefined;
	private sessionId: string | undefined;
	private binding = 0;
	private opened = false;
	private width: number;
	private follow: boolean;
	/** Mentions already in the transcript when the chat was shown, and those followed since. */
	private readonly seenMentions = new WeakSet<Element>();
	private pendingAsk: IPrDeepDiveAsk | undefined;
	/** Where the chat sits instead of the view's right (the Tests tab's Test Agent row), if anywhere. */
	private dockHost: HTMLElement | undefined;
	private readonly closeButton: HTMLButtonElement;
	/** The docking tab's element over the composer (the Tests tab's suggestions), kept across chats. */
	private accessory: HTMLElement | undefined;
	/** The chat's transcript owner while bound: whether it runs a turn. */
	private boundInput: AgentEditorInput | undefined;
	private readonly runListener = this._register(new MutableDisposable());
	private readonly _onDidChangeRun = this._register(new Emitter<void>());
	/** The chat started or ended a turn, or another chat took the panel (fires often while it streams). */
	readonly onDidChangeRun: Event<void> = this._onDidChangeRun.event;

	constructor(
		private readonly parent: HTMLElement,
		private readonly delegate: IPrDeepDiveDelegate,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IStorageService private readonly storageService: IStorageService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly workspace: IAgentWorkspaceService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
	) {
		super();
		this.width = storageService.getNumber(WIDTH_KEY, StorageScope.PROFILE, DEFAULT_WIDTH);
		this.follow = storageService.getBoolean(FOLLOW_KEY, StorageScope.PROFILE, true);

		this.sash = append(parent, $('.volt-pr-dive-sash'));
		this.sash.setAttribute('role', 'separator');
		this.sash.setAttribute('aria-orientation', 'vertical');
		this.element = append(parent, $('.volt-pr-dive'));
		this.element.setAttribute('role', 'complementary');
		this.element.setAttribute('aria-label', localize('voltPr.dive.aria', "Deep Dive chat about this pull request"));
		this.sash.hidden = true;
		this.element.hidden = true;
		this._register(toDisposable(() => {
			this.sash.remove();
			this.element.remove();
		}));

		const head = append(this.element, $('.volt-pr-dive-head'));
		append(head, $('span.volt-pr-dive-icon')).appendChild(renderIcon(Codicon.telescope));
		this.titleEl = append(head, $('span.volt-pr-dive-title'));
		append(head, $('.volt-pr-spacer'));
		const action = (icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement => {
			const button = append(head, $('button.volt-pr-icon-button.subtle')) as HTMLButtonElement;
			button.type = 'button';
			button.appendChild(renderIcon(icon));
			button.setAttribute('aria-label', label);
			setAgentTooltip(button, label);
			this._register(addDisposableListener(button, 'click', e => {
				e.stopPropagation();
				run();
			}));
			return button;
		};
		this.followButton = action(Codicon.target, '', () => this.setFollow(!this.follow));
		this.followButton.setAttribute('role', 'switch');
		this.syncFollow();
		action(Codicon.add, localize('voltPr.dive.new', "Start Over in a New Chat"), () => this.startOver());
		action(Codicon.screenFull, localize('voltPr.dive.openChat', "Open in Agents"), () => void this.openInAgents());
		this.closeButton = action(Codicon.close, localize('voltPr.dive.close', "Close"), () => this.close());
		this.chatHost = append(this.element, $('.volt-pr-dive-chat.volt-agent-toolless'));

		// A file the chat names is a way to the diff: a click on it shows that change.
		this._register(addDisposableListener(this.chatHost, 'click', e => {
			if (e.button !== 0 || e.metaKey || e.ctrlKey || !isHTMLElement(e.target)) {
				return;
			}
			const mention = e.target.closest('a.volt-agent-path-link, .volt-agent-markdown code');
			const found = isHTMLElement(mention) && !mention.closest('pre') ? matchPrFileMention(mention.textContent ?? '', this.delegate.paths()) : undefined;
			if (found) {
				e.preventDefault();
				e.stopPropagation();
				this.seenMentions.add(mention!);
				this.delegate.reveal(found.path, found.line, found.endLine);
			}
		}, true));
		const mutations = new (getWindow(parent).MutationObserver)(() => {
			if (this.follow && this.opened && !this.follower.isScheduled()) {
				this.follower.schedule();
			}
		});
		mutations.observe(this.chatHost, { childList: true, subtree: true, characterData: true });
		this._register(toDisposable(() => mutations.disconnect()));

		this._register(addDisposableListener(this.sash, 'pointerdown', e => this.startResize(e)));
		this._register(addDisposableListener(this.sash, 'dblclick', () => this.setWidth(DEFAULT_WIDTH, true)));
		const resized = new (getWindow(parent).ResizeObserver)(() => this.layout());
		resized.observe(parent);
		resized.observe(this.chatHost);
		this._register(toDisposable(() => resized.disconnect()));
	}

	get isOpen(): boolean {
		return this.opened;
	}

	/** The chat sits in a tab (the Tests tab's Test Agent row) rather than on the view's right. */
	get docked(): boolean {
		return this.opened && !!this.dockHost;
	}

	/**
	 * Puts the chat in `host` (the Tests tab's agent pane), or back on the view's right and closed
	 * with `undefined`. Docking again into a new host after a redraw moves it without rebinding.
	 */
	dock(host: HTMLElement | undefined): void {
		if (!host) {
			if (!this.dockHost) {
				return;
			}
			this.dockHost = undefined;
			this.setAccessory(undefined);
			this.element.classList.remove('docked');
			this.closeButton.style.display = '';
			this.parent.append(this.sash, this.element);
			this.close();
			return;
		}
		if (!this.target) {
			return;
		}
		const doc = this.element.ownerDocument;
		const focused = doc.activeElement;
		const hadFocus = isHTMLElement(focused) && this.element.contains(focused);
		this.dockHost = host;
		this.element.classList.add('docked');
		this.closeButton.style.display = 'none';
		this.sash.hidden = true;
		this.parent.classList.remove('deep-dive', 'deep-dive-only');
		this.element.style.width = '';
		if (this.element.parentElement !== host) {
			host.append(this.element);
		}
		this.chat?.setComposerAccessory(this.accessory);
		if (!this.opened) {
			this.opened = true;
			this.element.hidden = false;
			this.show();
			this.delegate.didChange();
		} else {
			this.syncTitle();
			if (!this.chat) {
				this.show();
			}
		}
		if (hadFocus && focused.isConnected) {
			focused.focus();
		}
		this.layout();
	}

	/** Whether the review chat on screen is running a turn. */
	get running(): boolean {
		const input = this.boundInput;
		return this.opened && !!input && !input.isDisposed() && input.controller.isRunning;
	}

	/**
	 * The docking tab's own element over the chat's composer (the Tests tab's suggestions), or none.
	 * Undocking takes it out.
	 */
	setAccessory(element: HTMLElement | undefined): void {
		this.accessory = element;
		// Only a docked chat shows it: a dock still finding the clone must not put it in the side panel's chat.
		this.chat?.setComposerAccessory(this.dockHost ? element : undefined);
	}

	/** The pull request's review chat while the panel shows it (its browser tab is where Volt captures screens). */
	get session(): string | undefined {
		return this.opened ? this.sessionId : undefined;
	}

	/** The pull request the view shows changed: its own chat takes the panel. */
	setTarget(target: IPrDeepDiveTarget | undefined): void {
		if (this.target?.key === target?.key) {
			this.target = target ?? this.target;
			return;
		}
		this.target = target;
		this.pendingAsk = undefined;
		if (!target) {
			this.close();
			return;
		}
		if (this.opened) {
			this.show();
		}
	}

	/**
	 * Opens the panel on the pull request's chat. With `text`, that replaces what its composer holds,
	 * goes under it (`append`), or is sent (`send`); a `selection` (Add to Chat) is attached as a chip.
	 */
	open(ask?: IPrDeepDiveAsk): void {
		if (!this.target) {
			return;
		}
		if (ask) {
			this.pendingAsk = ask;
		}
		const wasOpen = this.opened;
		this.opened = true;
		this.sash.hidden = !!this.dockHost;
		this.element.hidden = false;
		if (!this.dockHost) {
			this.parent.classList.add('deep-dive');
		}
		if (!wasOpen || this.sessionId !== this.sessionFor(this.target)) {
			this.show();
		} else {
			this.flushAsk();
			this.chat?.focus();
		}
		if (!wasOpen) {
			this.layout();
			this.delegate.didChange();
		}
	}

	close(): void {
		if (this.dockHost) {
			// Closing a docked chat sends it home first (dock(undefined) closes it after).
			this.dock(undefined);
			return;
		}
		if (!this.opened) {
			return;
		}
		this.opened = false;
		this.release();
		this.sash.hidden = true;
		this.element.hidden = true;
		this.parent.classList.remove('deep-dive', 'deep-dive-only');
		this.delegate.didChange();
	}

	/** The view was hidden or shown: a hidden one lets go of the chat, so a panel can take it. */
	setVisible(visible: boolean): void {
		if (!this.opened) {
			return;
		}
		if (!visible) {
			this.release();
		} else if (!this.chat) {
			this.show();
		}
	}

	/** The pull request's facts changed: the chat reads the new ones with its next message. */
	brief(): void {
		const sessionId = this.sessionId;
		const target = this.target;
		const value = sessionId && target ? this.delegate.context() : undefined;
		if (sessionId && target && value) {
			setPageContext(sessionId, `pr:${target.key}`, localize('voltPr.dive.contextTitle', "Pull request {0}#{1}", target.repo.name, target.number), value);
		}
	}

	//#region The chat

	private sessions(): Record<string, string> {
		try {
			const parsed = JSON.parse(this.storageService.get(SESSIONS_KEY, StorageScope.PROFILE, '{}'));
			return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {};
		} catch {
			return {};
		}
	}

	private sessionFor(target: IPrDeepDiveTarget, fresh = false): string {
		const sessions = this.sessions();
		const known = sessions[target.key];
		if (known && !fresh) {
			return known;
		}
		const sessionId = `agent-${generateUuid()}`;
		delete sessions[target.key];
		sessions[target.key] = sessionId;
		const keys = Object.keys(sessions);
		for (const key of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED))) {
			delete sessions[key];
		}
		this.storageService.store(SESSIONS_KEY, JSON.stringify(sessions), StorageScope.PROFILE, StorageTarget.MACHINE);
		return sessionId;
	}

	private show(fresh = false): void {
		const target = this.target;
		if (!target) {
			return;
		}
		this.syncTitle();
		void this.bind(target, this.sessionFor(target, fresh));
	}

	private syncTitle(): void {
		const target = this.target;
		if (!target) {
			return;
		}
		this.titleEl.textContent = this.dockHost
			? localize('voltPr.dive.testTitle', "Test Agent · #{0}", target.number)
			: localize('voltPr.dive.title', "Deep Dive · #{0}", target.number);
		this.titleEl.title = target.title;
	}

	private async bind(target: IPrDeepDiveTarget, sessionId: string): Promise<void> {
		const seq = ++this.binding;
		const editor = this.chat ?? this.createChat();
		this.sessionId = sessionId;
		// A chat that has not started works in the pull request's clone, so the agent can read the repository.
		// (A new chat runs in the project its composer shows, which is the window's: that becomes this one.)
		if (target.folder && !this.history.has(sessionId)) {
			const project = this.sessionContext.registerProject(URI.file(target.folder), target.repo.name);
			this.sessionContext.selectProject(project.id);
			attachSessionToProject(this.sessionContext, this.workspace, this.history, sessionId, project);
		}
		// The chat's own input (canvasAgentChat.ts): never ours to dispose, and a panel that opens the chat takes it over.
		const input = AgentEditorInput.acquire(sessionId, this.instantiationService);
		this.boundInput = input;
		this.runListener.value = Event.any(input.controller.onDidChange, input.controller.onDidBecomeIdle)(() => this._onDidChangeRun.fire());
		this._onDidChangeRun.fire();
		this.inputListener.value = input.onWillDispose(() => {
			if (this.chat === editor && this.sessionId === sessionId && this.opened) {
				getWindow(this.element).setTimeout(() => this.opened && this.target?.key === target.key && this.show(), 0);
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
		this.brief();
		this.layout();
		// What the transcript already says is not news: only what comes next moves the diff.
		for (const mention of this.mentions()) {
			this.seenMentions.add(mention);
		}
		this.flushAsk();
		editor.focus();
	}

	private createChat(): AgentEditor {
		const store = new DisposableStore();
		const editor = this.instantiationService.createInstance(AgentEditor, this.editorGroupsService.mainPart.activeGroup);
		store.add(editor);
		editor.create(this.chatHost);
		// The pull request decides where it works (its clone, its head): the composer sits at the bottom
		// as a started chat's, with only the machine and access pickers under it. Docked or not.
		editor.setEmbeddedLayout({ bottomComposer: true, hideProjectPicker: true, hideBranchPicker: true, hideToolsStrip: true });
		editor.setVisible(true);
		if (this.accessory && this.dockHost) {
			editor.setComposerAccessory(this.accessory);
		}
		store.add(editor.onDidComposerSend(() => {
			const target = this.target;
			const sessionId = this.sessionId;
			if (!target || !sessionId) {
				return;
			}
			// The chat follows the pull request from its first message: its pill, its checks, its tools.
			if (!this.pullRequests.links(sessionId).some(link => link.key === target.key)) {
				void this.pullRequests.link(sessionId, { repo: target.repo, number: target.number, url: target.url }, 'agent').catch(() => undefined);
			}
			// The pull request rides along with the next message too (what is on screen may have changed).
			getWindow(this.element).setTimeout(() => this.brief(), 0);
		}));
		store.add(toDisposable(() => {
			if (this.chat === editor) {
				this.chat = undefined;
			}
			this.chatHost.replaceChildren();
		}));
		this.chatStore.value = store;
		this.chat = editor;
		return editor;
	}

	private flushAsk(): void {
		const ask = this.pendingAsk;
		const editor = this.chat;
		if (!ask || !editor) {
			return;
		}
		this.pendingAsk = undefined;
		this.brief();
		if (ask.model) {
			editor.useChatModel(ask.model);
		}
		if (ask.text) {
			if (ask.send) {
				editor.submitPrompt(ask.text);
			} else if (ask.append) {
				editor.appendToDraft(ask.text);
			} else {
				editor.prefillDraft(ask.text);
			}
		}
		const selection = ask.selection;
		if (selection) {
			// The clone's file when the chat has one (it outlives the tab), else the Code tab's model of it.
			const folder = this.target?.folder;
			const resource = folder ? joinPath(URI.file(folder), selection.path) : selection.resource;
			if (resource) {
				editor.appendResourceMention(resource, { startLineNumber: selection.startLine, endLineNumber: selection.endLine }, prSelectionMentionText(selection));
			} else {
				editor.appendToDraft(prSelectionMentionText(selection));
			}
		}
	}

	/** Lets go of the chat (its input stays with whoever records it). */
	private release(): void {
		this.binding++;
		this.inputListener.clear();
		this.runListener.clear();
		this.boundInput = undefined;
		this._onDidChangeRun.fire();
		this.follower.cancel();
		const editor = this.chat;
		if (!editor) {
			return;
		}
		editor.setVisible(false);
		editor.clearInput();
		this.chatStore.clear();
	}

	private startOver(): void {
		if (!this.target) {
			return;
		}
		this.release();
		this.show(true);
	}

	private async openInAgents(): Promise<void> {
		const sessionId = this.sessionId;
		if (!sessionId) {
			return;
		}
		// Let go first, so the chat's panel takes the transcript from a single owner.
		this.close();
		await openAgentPanel(this.editorGroupsService, this.instantiationService, sessionId);
	}

	//#endregion

	//#region Mentions

	private mentions(): HTMLElement[] {
		return [...this.chatHost.querySelectorAll<HTMLElement>('.volt-agent-markdown a.volt-agent-path-link, .volt-agent-markdown code:not(pre code)')];
	}

	/** The newest changed file the reply names, not followed yet: the diff goes there. */
	private followMentions(): void {
		if (!this.follow || !this.opened) {
			return;
		}
		const paths = this.delegate.paths();
		let latest: ReturnType<typeof matchPrFileMention>;
		for (const mention of this.mentions()) {
			if (this.seenMentions.has(mention)) {
				continue;
			}
			// The user's own messages name files too; only the agent's replies lead the diff.
			if (mention.closest('.volt-agent-user-row')) {
				this.seenMentions.add(mention);
				continue;
			}
			const found = matchPrFileMention(mention.textContent ?? '', paths);
			if (found) {
				this.seenMentions.add(mention);
				latest = found;
			}
		}
		if (latest) {
			this.delegate.reveal(latest.path, latest.line, latest.endLine);
		}
	}

	private setFollow(follow: boolean): void {
		this.follow = follow;
		this.storageService.store(FOLLOW_KEY, follow, StorageScope.PROFILE, StorageTarget.USER);
		this.syncFollow();
	}

	private syncFollow(): void {
		const label = this.follow
			? localize('voltPr.dive.followOn', "Following: the diff scrolls to files the agent names")
			: localize('voltPr.dive.followOff', "Follow files the agent names in the diff");
		this.followButton.classList.toggle('active', this.follow);
		this.followButton.setAttribute('aria-checked', String(this.follow));
		this.followButton.setAttribute('aria-label', label);
		setAgentTooltip(this.followButton, label);
	}

	//#endregion

	//#region Layout

	private setWidth(width: number, remember: boolean): void {
		this.width = Math.max(MIN_WIDTH, Math.round(width));
		if (remember) {
			this.storageService.store(WIDTH_KEY, this.width, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		this.layout();
		this.delegate.didChange();
	}

	private startResize(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		e.preventDefault();
		const startX = e.clientX;
		const startWidth = this.element.getBoundingClientRect().width;
		const store = new DisposableStore();
		this.sash.setPointerCapture(e.pointerId);
		this.sash.classList.add('active');
		store.add(addDisposableListener(this.sash, 'pointermove', move => this.setWidth(startWidth + startX - move.clientX, false)));
		const end = () => {
			this.sash.classList.remove('active');
			this.setWidth(this.width, true);
			store.dispose();
		};
		store.add(addDisposableListener(this.sash, 'pointerup', end));
		store.add(addDisposableListener(this.sash, 'pointercancel', end));
	}

	layout(): void {
		if (!this.opened) {
			return;
		}
		if (this.dockHost) {
			const dw = this.chatHost.clientWidth;
			const dh = this.chatHost.clientHeight;
			if (this.chat && dw > 0 && dh > 0) {
				this.chat.layout(new Dimension(dw, dh));
			}
			return;
		}
		const total = this.parent.clientWidth;
		// A narrow view (a tab beside a chat) has no room for both: the chat takes it until closed.
		const only = total > 0 && total < MIN_WIDTH + MIN_MAIN_WIDTH;
		this.parent.classList.toggle('deep-dive-only', only);
		const width = only ? total : Math.min(this.width, Math.max(MIN_WIDTH, total - MIN_MAIN_WIDTH));
		this.element.style.width = only ? '' : `${width}px`;
		const w = this.chatHost.clientWidth;
		const h = this.chatHost.clientHeight;
		if (this.chat && w > 0 && h > 0) {
			this.chat.layout(new Dimension(w, h));
		}
	}

	//#endregion
}
