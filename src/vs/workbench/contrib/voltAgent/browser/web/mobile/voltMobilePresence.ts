/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a phone shows of the chats that are not on its screen. From the chats, the Inbox and the live
// work the lists already read, this works out (voltMobilePresenceModel.ts) and draws:
//
// - the status pill over the bottom bar while a chat works and no chat is on screen (voltMobileStatusPill.ts);
// - a banner from the top when a chat asks something or finishes elsewhere (voltMobileBanner.ts);
// - the rail of other active chats on the right edge of an open chat (voltMobileAgentRail.ts).
//
// Phones only. Nothing here keeps state of its own about a chat: each is read again on every change.

import { getVoltViewport, VoltFormFactor } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentThreadAttentionService } from '../../attention/agentThreadAttention.js';
import { AgentEditor } from '../../editor/agentEditor.js';
import { AgentEditorInput, OPEN_AGENT_COMMAND_ID } from '../../editor/agentEditorInput.js';
import { agentHomeLiveWork, AgentHomeWorkState, sameLiveWork } from '../../home/agentHomeModel.js';
import { agentHomeList } from '../../home/agentHomePane.js';
import { IAgentInboxService } from '../../home/agentInboxService.js';
import { VoltMobileAgentRail } from './voltMobileAgentRail.js';
import { VoltMobileBannerView } from './voltMobileBanner.js';
import { chatPreview, IVoltMobileHomeContext, listedChats, mobileAvatar } from './voltMobileHomeModel.js';
import { isMobileMorePageOpen } from './voltMobileMore.js';
import { CLEAR_MOBILE_SCREEN_COMMAND_ID, VoltMobileDestinations } from './voltMobileNavigation.js';
import {
	activeChats, bannerFallbackLine, bannerKindFor, bannerSnapshot, IVoltMobileBannerSnapshot, IVoltMobileChatFacts, railChats, statusPill, VoltMobileBannerQueue,
} from './voltMobilePresenceModel.js';
import { VoltMobileStatusPillView } from './voltMobileStatusPill.js';

/** Changes that land together (a turn ending fires several) share one look. */
const REFRESH_DELAY_MS = 80;
/** How long a reply from a banner waits for its chat to come on screen before it says it was not sent. */
const REPLY_OPEN_TIMEOUT_MS = 5000;

class VoltMobilePresenceContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMobilePresence';

	private readonly root: HTMLElement;
	private readonly pill: VoltMobileStatusPillView | undefined;
	private readonly banner: VoltMobileBannerView | undefined;
	private readonly rail: VoltMobileAgentRail | undefined;
	private readonly queue = new VoltMobileBannerQueue();
	/** Each chat as it was at the last look: a banner is a change from it. */
	private snapshots: Map<string, IVoltMobileBannerSnapshot> | undefined;
	private live: Map<string, AgentHomeWorkState>;
	private readonly inboxService: IAgentInboxService | undefined;
	private readonly refreshSoon = this._register(new RunOnceScheduler(() => this.refresh(), REFRESH_DELAY_MS));

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.root = layoutService.mainContainer;
		this.live = agentHomeLiveWork(orchestrator.getState());
		this.inboxService = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentInboxService));
		const viewport = getVoltViewport();
		if (!viewport) {
			return;
		}

		const open = (chatId: string) => void this.openChat(chatId);
		this.pill = this._register(instantiationService.createInstance(VoltMobileStatusPillView, this.root, open));
		this.rail = this._register(new VoltMobileAgentRail(this.root, open));
		this.banner = this._register(new VoltMobileBannerView(this.root, {
			open,
			reply: (chatId, text) => this.reply(chatId, text),
			dismissed: chatId => {
				// A banner that stayed up through a reply may no longer be the one at the head of the line.
				if (this.queue.current?.chatId === chatId) {
					this.queue.next();
				}
				this.showBanner();
			},
		}));

		const changed = () => this.refreshSoon.schedule();
		this._register(history.onDidChange(changed));
		this._register(attention.onDidChange(changed));
		if (this.inboxService) {
			this._register(this.inboxService.onDidChange(changed));
		}
		// A turn starting or ending moves a chat in or out of work before history says so.
		this._register(orchestrator.onDidChange(() => {
			const live = agentHomeLiveWork(orchestrator.getState());
			if (!sameLiveWork(this.live, live)) {
				this.live = live;
				changed();
			}
		}));
		// What is on screen: the editor, the drawer and the pages (classes on the workbench), the keyboard.
		this._register(editorService.onDidActiveEditorChange(changed));
		this._register(layoutService.onDidChangePartVisibility(changed));
		this._register(viewport.onDidChange(changed));
		const observer = new MutationObserver(changed);
		observer.observe(this.root, { attributes: true, attributeFilter: ['class'] });
		this._register({ dispose: () => observer.disconnect() });

		this.refresh();
	}

	/** The chat a phone shows right now: its transcript, with nothing over it. */
	private chatOnScreen(): string | undefined {
		const classes = this.root.classList;
		if (classes.contains('volt-agent-drawer-open') || classes.contains('volt-settings-open') || classes.contains('volt-sidebar-page-open') || isMobileMorePageOpen()) {
			return undefined;
		}
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the tools area is the agent layout's own element, not this pill's DOM
		if (this.layoutService.isVisible(Parts.PANEL_PART) || this.root.querySelector(':scope > .volt-agent-tools-area:not(.hidden):not(.floating)')) {
			return undefined;
		}
		const editor = this.editorService.activeEditor;
		return editor instanceof AgentEditorInput ? editor.sessionId : undefined;
	}

	private refresh(): void {
		const viewport = getVoltViewport();
		if (!viewport || !this.pill || !this.rail || !this.banner) {
			return;
		}
		if (viewport.state.formFactor !== VoltFormFactor.Phone) {
			// Not a phone (any more): nothing floats, and the next look on a phone starts afresh
			// rather than announcing everything that changed meanwhile.
			this.snapshots = undefined;
			this.queue.clear();
			this.banner.hide();
			this.pill.update({ kind: 'hidden' }, false);
			this.rail.update({ chats: [], more: 0 }, false, false);
			return;
		}
		const pane = agentHomeList();
		const all = this.history.list({ includeArchived: true, inWindow: true });
		const known = new Set(all.map(session => session.id));
		const sessions = listedChats(all, session => {
			if (session.subagent || this.history.isSubagentSession?.(session.id)) {
				return true;
			}
			const parent = session.parentId ?? this.history.sessionParent(session.id);
			return !!parent && known.has(parent);
		});
		const context: IVoltMobileHomeContext = {
			inbox: this.inboxService?.model.entries ?? new Map(),
			live: this.live,
			isUnread: session => !!session.unread || this.attention.isUnread(session.id),
		};
		const factsOf = (session: IAgentSessionMeta): IVoltMobileChatFacts => ({
			title: (pane?.titleOf(session) ?? session.title) || localize('voltMobile.home.untitled', "New Chat"),
			project: pane?.sessionContext(session).project ?? (session.workspaceLabel || undefined),
			model: pane?.modelLabel(session) ?? session.model,
		});
		const onScreen = this.chatOnScreen();

		// Banners: what changed since the last look, in a chat the phone is not showing.
		const before = this.snapshots;
		const snapshots = new Map<string, IVoltMobileBannerSnapshot>();
		let head = false;
		for (const session of sessions) {
			const snapshot = bannerSnapshot(session, context);
			snapshots.set(session.id, snapshot);
			const kind = before ? bannerKindFor(before.get(session.id), snapshot) : undefined;
			if (!kind || session.id === onScreen || session.archived) {
				continue;
			}
			const facts = factsOf(session);
			const line = chatPreview(session, facts.title)?.text || bannerFallbackLine(kind, session.attention);
			head = this.queue.push({ chatId: session.id, kind, title: facts.title, line, avatar: mobileAvatar(facts.project || facts.title) }) || head;
		}
		this.snapshots = snapshots;
		if (onScreen && this.queue.forget(onScreen)) {
			this.queue.next();
			head = true;
		}
		if (head || this.banner.chatId !== this.queue.current?.chatId) {
			this.showBanner();
		}

		const active = activeChats(sessions, context, factsOf);
		const keyboard = viewport.state.keyboardOpen;
		// The pill where no chat is on screen (its composer has the screen's foot there); the rail where one is.
		this.pill.update(statusPill(active, onScreen), !onScreen && !keyboard);
		this.rail.update(railChats(active, onScreen), !!onScreen, keyboard);
	}

	private showBanner(): void {
		const current = this.queue.current;
		if (current) {
			this.banner?.show(current);
		} else {
			this.banner?.hide();
		}
	}

	/** Brings a chat on screen from the pill, a banner or the rail: over whatever page or sheet is up. */
	private async openChat(chatId: string): Promise<void> {
		try {
			await this.commandService.executeCommand(CLEAR_MOBILE_SCREEN_COMMAND_ID);
			const pane = agentHomeList();
			// The agent list opens it (a Scratch board's chat opens on its board); the composer is not
			// focused for the user: the keyboard is theirs to ask for.
			await (pane ? pane.showChat(chatId) : this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, chatId, { preserveFocus: true }));
		} catch (error) {
			this.logService.error(`[volt mobile] opening chat ${chatId} failed`, error);
		}
		VoltMobileDestinations.notifyActiveChanged();
		this.refreshSoon.schedule();
	}

	/**
	 * A reply typed into a banner goes the way the composer's Send does: the chat comes on screen
	 * and its editor sends the text (or queues it behind the running turn). False when the chat did
	 * not come up, so the banner keeps the words.
	 */
	private async reply(chatId: string, text: string): Promise<boolean> {
		const editorOf = () => {
			const pane = this.editorService.activeEditorPane;
			return pane instanceof AgentEditor && pane.input instanceof AgentEditorInput && pane.input.sessionId === chatId ? pane : undefined;
		};
		await this.openChat(chatId);
		let editor: AgentEditor | undefined = editorOf();
		if (!editor) {
			const store = new DisposableStore();
			try {
				editor = await new Promise<AgentEditor | undefined>(resolve => {
					store.add(this.editorService.onDidActiveEditorChange(() => {
						const now = editorOf();
						if (now) {
							resolve(now);
						}
					}));
					const giveUp = store.add(new RunOnceScheduler(() => resolve(editorOf()), REPLY_OPEN_TIMEOUT_MS));
					giveUp.schedule();
				});
			} finally {
				store.dispose();
			}
		}
		if (!editor) {
			this.logService.warn(`[volt mobile] a banner's reply to ${chatId} was not sent: the chat did not open`);
			return false;
		}
		editor.submitPrompt(text);
		return true;
	}
}

registerWorkbenchContribution2(VoltMobilePresenceContribution.ID, VoltMobilePresenceContribution, WorkbenchPhase.AfterRestored);
