/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Volt's workbench on a phone (the browser only; the desktop never loads this). The workbench, its
// services, commands, views and extensions are the same ones; what changes is how they are
// presented and touched:
//
// - the viewport: phone / tablet / desktop, safe areas, the keyboard (voltViewport.ts), with the
//   grid laid out clear of the notch, the home indicator and the bottom navigation (layout.ts);
// - presentation: menus and context menus rise as bottom sheets (voltMenu.ts, voltMobileContextMenu.ts),
//   pickers as a sheet (quickInputController.ts), the side bar's views as full-screen pages
//   (layout.ts), the rest of the workbench behind Settings' tools (voltMobileProfile.ts, voltMobileMore.ts);
// - navigation: a bottom bar of destinations (voltMobileNavigation.ts), a chat on the whole screen
//   with Back in its title bar and a swipe from the left edge (voltMobileChatChrome.ts), and the
//   system Back closing whatever is on top (voltSurfaces.ts);
// - the chats that are not on screen: a status pill over the bar, a banner from the top, and a rail
//   of other active chats in an open chat (voltMobilePresence.ts);
// - code: the keys a phone keyboard lacks on a bar above it (voltMobileKeyBar.ts), and editor
//   defaults for a narrow touch screen (voltMobileEditor.ts);
// - touch: a press state and a ripple on every control, long press for context menus on iOS, no
//   hover tooltips left behind by a tap (voltTouchFeedback.ts), sideways rows that follow a drag
//   (voltDragScroll.ts), the click a tap would send where VS Code's Gesture cancels it (voltTapClick.ts),
//   a keyboard that opens only for a field the person tapped (voltFocusGuard.ts), and fields and
//   natively scrolling pages left to the browser's own touch handling (voltNativeTouch.ts).

import './media/voltMobileWorkbench.css';
import './media/voltMobilePills.css';
import './media/voltMobileExtensions.css';
import './voltMobileHome.js';
import './voltMobilePresence.js';
import { $, addDisposableListener, getWindow, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { VoltDragScroll } from '../../../../../../base/browser/ui/voltMobile/voltDragScroll.js';
import { installVoltFocusGuard } from '../../../../../../base/browser/ui/voltMobile/voltFocusGuard.js';
import { installVoltNativeTouch } from '../../../../../../base/browser/ui/voltMobile/voltNativeTouch.js';
import { dismissAllVoltSurfaces, openVoltSurface } from '../../../../../../base/browser/ui/voltMobile/voltSurfaces.js';
import { installVoltTapClick } from '../../../../../../base/browser/ui/voltMobile/voltTapClick.js';
import { VoltTouchFeedback } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { getVoltLayoutInsets, isVoltCompact, VoltFormFactor, VoltViewport } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { raceTimeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isIOS } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService, RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { getLayoutMode, SET_AGENT_LAYOUT_MODE_COMMAND_ID } from '../../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { IEditorGroupsService } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { EditorsOrder } from '../../../../../common/editor.js';
import { AgentEditorInput, NEW_AGENT_COMMAND_ID } from '../../editor/agentEditorInput.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { agentSessionToolTabs, closeAgentFilesSidebar, onDidChangeAgentToolEditors, openAgentToolsPanel, SHOW_AGENT_FILES_COMMAND_ID, toggleAgentToolsPanel, agentToolsSessionOnScreen } from '../../workspace/agentSurfaceHost.js';
import { IAgentWorkspaceService } from '../../workspace/agentWorkspace.js';
import { installMobileContextMenus } from './voltMobileContextMenu.js';
import { trackPhoneEditorDefaults, VOLT_TABLET_DEFAULTS } from './voltMobileEditor.js';
import { VoltMobileKeyBar } from './voltMobileKeyBar.js';
import { isMobileMorePageOpen } from './voltMobileMore.js';
import { VoltMobileChatChrome } from './voltMobileChatChrome.js';
import { CLEAR_MOBILE_SCREEN_COMMAND_ID, MOBILE_CHAT_BACK_COMMAND_ID, SHOW_MOBILE_CHAT_COMMAND_ID, SHOW_MOBILE_EDITOR_COMMAND_ID, TOGGLE_MOBILE_TERMINAL_COMMAND_ID, VoltMobileChatScreen, VoltMobileDestinations, VoltMobileNavigationBar, VoltMobileStrokeIcon } from './voltMobileNavigation.js';
import { mobileNavBackTarget } from './voltMobileNavigationModel.js';
import { AGENT_HOME_AUTOMATIONS_ICON_PATH, AGENT_HOME_INBOX_ICON_PATHS, AGENT_HOME_NEW_CHAT_ICON_PATH, AGENT_HOME_PULL_REQUESTS_ICON_PATHS, AGENT_HOME_SETTINGS_ICON_PATHS } from '../../home/agentHomeIcons.js';
import { VoltMobilePanels } from './voltMobilePanels.js';
import { OPEN_CHATS_COMMAND_ID, OPEN_INBOX_COMMAND_ID, VOLT_AGENT_PLACE_CONTEXT } from '../../home/agentHomePane.js';
import { IAgentInboxService } from '../../home/agentInboxService.js';
import { AUTOMATIONS_EDITOR_INPUT_TYPE_ID, automationsTrail, OPEN_AUTOMATIONS_COMMAND_ID } from '../../../../voltAutomations/common/voltAutomations.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../../voltSettings/browser/voltSettingsEditorInput.js';
import { setSettingsPhoneHeader } from '../../../../voltSettings/browser/settingsPhoneHeader.js';
import { VoltMobileGestures } from './voltMobileGestures.js';
import { VoltMobileProfile } from './voltMobileProfile.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from '../../pullRequests/agentPullRequestCommands.js';
import { AgentPullRequestsPageInput } from '../../pullRequests/agentPullRequestsPageInput.js';

/** The window is a phone or a tablet (touch-first presentation). */
export const VoltMobileContext = new RawContextKey<boolean>('voltMobile', false, localize('voltMobile.context', "Whether the browser window is a phone or a tablet."));
/** 'phone', 'tablet' or 'desktop'. */
export const VoltMobileFormFactorContext = new RawContextKey<string>('voltMobileFormFactor', VoltFormFactor.Desktop, localize('voltMobile.formFactor', "The browser window's form factor: 'phone', 'tablet' or 'desktop'."));

// The navigation's icons are the rail's own (agentHomeIcons.ts), so both read as the same places.
// Home draws the inbox tray (asked for); Threads, the Inbox's tab, draws New Chat's paper plane.
const stroke = (paths: readonly string[]): VoltMobileStrokeIcon => paths.map(d => ['path', { d }] as const);
const HOME_ICON = stroke(AGENT_HOME_INBOX_ICON_PATHS);
const THREADS_ICON = stroke([AGENT_HOME_NEW_CHAT_ICON_PATH]);
const PULL_REQUESTS_ICON = stroke(AGENT_HOME_PULL_REQUESTS_ICON_PATHS);
const AUTOMATIONS_ICON = stroke([AGENT_HOME_AUTOMATIONS_ICON_PATH]);
const SETTINGS_ICON = stroke(AGENT_HOME_SETTINGS_ICON_PATHS);

/** Volt Settings' one editor (voltSettingsEditorInput.ts). */
const VOLT_SETTINGS_RESOURCE = URI.from({ scheme: Schemas.voltSettings, path: 'settings' });
/** Longest to wait for a chat to show itself again after Settings closed. */
const CHAT_BACK_TIMEOUT_MS = 1000;
const TERMINAL_FOCUS_COMMAND_ID = 'workbench.action.terminal.focus';

class VoltMobileWorkbenchContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltMobileWorkbench';

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IContextViewService contextViewService: IContextViewService,
		@INotificationService notificationService: INotificationService,
		@IQuickInputService quickInputService: IQuickInputService,
		@ICommandService commandService: ICommandService,
		@IEditorService editorService: IEditorService,
	) {
		super();
		const root = layoutService.mainContainer;
		const win = getWindow(root);
		const viewport = this._register(VoltViewport.install(win, root));

		// Context keys, so menus and keybindings can tell a phone apart.
		const mobileKey = VoltMobileContext.bindTo(contextKeyService);
		const formFactorKey = VoltMobileFormFactorContext.bindTo(contextKeyService);
		const syncKeys = () => {
			mobileKey.set(viewport.state.formFactor !== VoltFormFactor.Desktop);
			formFactorKey.set(viewport.state.formFactor);
			// No hover tooltips on a phone, even before the first press (see `volt-touch-input` below).
			if (viewport.state.formFactor === VoltFormFactor.Phone) {
				win.document.documentElement.classList.add('volt-touch-input');
			}
		};
		syncKeys();

		// The grid follows the safe areas, the keyboard and the navigation bar. This runs before the
		// workbench has built its grid: until it is restored, its own first layout reads the insets.
		// The fold too: a foldable bends and flattens without its window changing size.
		const layoutKey = () => `${viewport.state.formFactor}:${JSON.stringify(getVoltLayoutInsets())}:${JSON.stringify(viewport.state.fold ?? null)}`;
		let laidOut = layoutKey();
		const relayout = () => {
			if (layoutService.isRestored()) {
				layoutService.layout();
			}
		};
		this._register(viewport.onDidChange(() => {
			syncKeys();
			const key = layoutKey();
			if (key !== laidOut) {
				laidOut = key;
				relayout();
			}
		}));

		this._register(new VoltTouchFeedback(root, {
			reducedMotion: () => viewport.state.reducedMotion,
			// A phone-sized window answers a mouse the same way (a desktop browser, Volt's own preview).
			acceptMouse: () => viewport.state.formFactor !== VoltFormFactor.Desktop,
		}));
		// Chip rows, tab strips and pill bars follow a drag sideways (a mouse could not move them at all).
		this._register(new VoltDragScroll(root, { enabled: () => viewport.state.formFactor !== VoltFormFactor.Desktop }));
		// A plain button inside a view, a part's title or a list gets the click a finger's tap would send
		// (VS Code's Gesture cancels it there).
		this._register(installVoltTapClick(root, () => viewport.state.formFactor !== VoltFormFactor.Desktop));
		// A finger, on a phone or a tablet. A mouse on a narrow desktop window keeps the desktop's focus and touch rules.
		const fingers = () => viewport.state.touch && viewport.state.formFactor !== VoltFormFactor.Desktop;
		// The keyboard opens when a field is tapped, never because something focused one (voltFocusGuard.ts).
		this._register(installVoltFocusGuard(win, fingers));
		// Fields select and natively scrolling content pans: VS Code's Gesture would cancel both (voltNativeTouch.ts).
		this._register(installVoltNativeTouch(root, fingers));
		// A tap fires mouseenter: tooltips would open under the finger and stay. Hidden while the last press was a touch.
		// On the document: tooltips can mount outside the workbench.
		const html = win.document.documentElement;
		// A phone-sized window drops them for a mouse too: a phone has nothing to hover.
		this._register(addDisposableListener(win, 'pointerdown', (e: PointerEvent) => html.classList.toggle('volt-touch-input', e.pointerType !== 'mouse' || viewport.state.formFactor === VoltFormFactor.Phone), true));
		this._register(toDisposable(() => html.classList.remove('volt-touch-input')));

		this._register(installMobileContextMenus(root, contextViewService, notificationService));
		this._register(registerDefaultDestinations());
		// New Agent from anywhere (the title bar's paper plane, the Projects screen, a key): the new chat
		// takes the screen, so whatever lies over it closes first.
		this._register(commandService.onWillExecuteCommand(e => {
			if (e.commandId === NEW_AGENT_COMMAND_ID && viewport.state.formFactor === VoltFormFactor.Phone) {
				void instantiationService.invokeFunction(accessor => clearPhoneScreen(accessor));
			}
		}));
		this._register(instantiationService.createInstance(VoltMobileNavigationBar, root, viewport));
		// Swipe between the bar's tabs, pinch to zoom code (voltMobileGestures.ts).
		this._register(new VoltMobileGestures(root, viewport));
		// A chat has the screen without the bar: Back in its title bar, and a swipe from the left edge.
		this._register(instantiationService.createInstance(VoltMobileChatChrome, root, viewport));
		// Whether a chat has the screen follows the editor, the panel and the chat's tools, not only the
		// workbench's classes: the bar reads it again when any of them changes.
		this._register(editorService.onDidActiveEditorChange(() => VoltMobileDestinations.notifyActiveChanged()));
		this._register(layoutService.onDidChangePartVisibility(() => VoltMobileDestinations.notifyActiveChanged()));
		this._register(instantiationService.createInstance(VoltMobileKeyBar, root, viewport));
		// What a chat opens is a page over it: a file opened from the Explorer takes the screen as the next
		// page, and Back returns to the list, then to the chat (voltMobilePanels.ts).
		this._register(instantiationService.createInstance(VoltMobilePanels));
		// The bar hides on a chat and comes back over its tools: it follows what they show.
		this._register(onDidChangeAgentToolEditors(() => VoltMobileDestinations.notifyActiveChanged()));
		this._register(trackPhoneEditorDefaults(() => viewport.state.formFactor === VoltFormFactor.Phone, listener => viewport.onDidChange(listener)));

		this._register(trackPhoneEditorDefaults(() => viewport.state.formFactor === VoltFormFactor.Tablet, listener => viewport.onDidChange(listener), VOLT_TABLET_DEFAULTS));
		// Settings is a tab here: it starts with who is signed in and the workbench's tools.
		this._register(setSettingsPhoneHeader(this._register(instantiationService.createInstance(VoltMobileProfile))));
		// The Inbox's count follows its chats.
		const inbox = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentInboxService));
		if (inbox) {
			this._register(inbox.onDidChange(() => VoltMobileDestinations.notifyActiveChanged()));
		}

		// A picker on a phone is a sheet: the page dims behind it, a tap there closes it (and lands on
		// nothing underneath), and the system Back closes it.
		const picker = this._register(new MutableDisposable<DisposableStore>());
		this._register(quickInputService.onShow(() => {
			if (!isVoltCompact()) {
				return;
			}
			const store = new DisposableStore();
			const entry = store.add(openVoltSurface({ dismiss: () => quickInputService.cancel(), dismissible: true }));
			const backdrop = root.appendChild($('.volt-quick-input-backdrop'));
			store.add(toDisposable(() => backdrop.remove()));
			// A picker opened from a sheet (the side toolbar's Run chevron, a menu row) rises over that
			// sheet: its own fixed z-index left it underneath, so the tap looked like it did nothing.
			const widget = root.ownerDocument.querySelector<HTMLElement>('.quick-input-widget');
			if (widget) {
				backdrop.style.zIndex = String(entry.zIndex);
				widget.style.zIndex = String(entry.zIndex + 1);
				store.add(toDisposable(() => widget.style.zIndex = ''));
			}
			store.add(addDisposableListener(backdrop, 'pointerdown', e => {
				e.preventDefault();
				quickInputService.cancel();
			}));
			picker.value = store;
		}));
		this._register(quickInputService.onHide(() => picker.clear()));

		// iOS scrolls the page to bring a focused field above its keyboard; the workbench already shrank
		// to the room left (getClientArea uses the visual viewport there), so put the page back.
		const vv = win.visualViewport;
		if (isIOS && vv) {
			this._register(addDisposableListener(vv, 'scroll', () => {
				if (vv.offsetTop > 0 && viewport.state.formFactor !== VoltFormFactor.Desktop) {
					win.scrollTo(0, 0);
				}
			}));
		}

		// A field the keyboard opened for stays in sight: its scrolling page (Settings, a sheet, a form)
		// brings it above the keyboard, as a native form does. The workbench itself already shrank.
		let keyboardWasOpen = viewport.state.keyboardOpen;
		const revealFocusedField = () => {
			const field = win.document.activeElement;
			if (isHTMLElement(field) && viewport.state.keyboardOpen) {
				win.requestAnimationFrame(() => revealInScroller(field));
			}
		};
		this._register(viewport.onDidChange(() => {
			const open = viewport.state.keyboardOpen;
			if (open && !keyboardWasOpen) {
				revealFocusedField();
			}
			keyboardWasOpen = open;
		}));
		this._register(addDisposableListener(root, 'focusin', () => revealFocusedField()));

		// The insets may have changed between the workbench's first layout and its restore.
		layoutService.whenRestored.then(() => {
			if (!this._store.isDisposed) {
				layoutService.layout();
			}
		});
	}
}

/**
 * Scrolls the nearest scrolling ancestor of `field` just enough that the field sits inside it with a
 * little room below. Not scrollIntoView: that also scrolls the workbench's own overflow-hidden boxes,
 * which shifts the whole layout off the screen.
 */
function revealInScroller(field: HTMLElement): void {
	// The composer and the editors scroll themselves; their textarea is a hidden helper.
	if (field.closest('.monaco-editor')) {
		return;
	}
	const win = getWindow(field);
	for (let node = field.parentElement; node && !node.classList.contains('monaco-workbench'); node = node.parentElement) {
		const overflowY = win.getComputedStyle(node).overflowY;
		if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
			const box = node.getBoundingClientRect();
			const target = field.getBoundingClientRect();
			const margin = 16;
			if (target.bottom + margin > box.bottom) {
				node.scrollTop += target.bottom + margin - box.bottom;
			} else if (target.top - margin < box.top) {
				node.scrollTop -= box.top - (target.top - margin);
			}
			return;
		}
	}
}

/**
 * Brings the last chat back over the pages (Automations, Customize, Usage…) that took its place, or
 * a new one when no chat is left behind them (a reload restores only the page).
 */
async function showChatOverPages(editors: IEditorService, commands: ICommandService): Promise<void> {
	if (!editors.activeEditor || editors.activeEditor instanceof AgentEditorInput) {
		return;
	}
	const chat = editors.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(({ editor }) => editor instanceof AgentEditorInput);
	if (chat) {
		await editors.openEditor(chat.editor, undefined, chat.groupId);
	} else {
		await commands.executeCommand(NEW_AGENT_COMMAND_ID);
	}
}

/** The Pull Requests dashboard holds the chat's place. */
function pullRequestsOnScreen(editors: IEditorService): boolean {
	return editors.activeEditor instanceof AgentPullRequestsPageInput;
}

/** A page from More (Usage, Automations, Customize…) holds the chat's place. */
function morePageOnScreen(editors: IEditorService): boolean {
	const active = editors.activeEditor;
	return !!active && !(active instanceof AgentEditorInput) && !(active instanceof AgentPullRequestsPageInput);
}

const has = (layout: IWorkbenchLayoutService, className: string) => layout.mainContainer.classList.contains(className);
const isAgent = (layout: IWorkbenchLayoutService) => getLayoutMode(layout) === 'agent';
const drawerOpen = (layout: IWorkbenchLayoutService) => has(layout, 'volt-agent-drawer-open');
const sideBarPage = (layout: IWorkbenchLayoutService) => has(layout, 'volt-sidebar-page-open');
const toolsOpen = (layout: IWorkbenchLayoutService) => !!layout.mainContainer.querySelector(':scope > .volt-agent-tools-area:not(.hidden):not(.floating)');
const panelOpen = (layout: IWorkbenchLayoutService) => layout.isVisible(Parts.PANEL_PART);
const settingsOpen = (layout: IWorkbenchLayoutService) => has(layout, 'volt-settings-open');
/** A page or the drawer covers the window: no destination under it is the one on screen. */
const covered = (layout: IWorkbenchLayoutService) => isMobileMorePageOpen() || drawerOpen(layout) || sideBarPage(layout) || settingsOpen(layout);

/**
 * The chat under Settings is the active one again. Each chat brings its own panel back with it
 * (agentTerminalScope.ts), which would close a terminal opened before that.
 */
async function chatIsBack(editors: IEditorService, workspaces: IAgentWorkspaceService): Promise<void> {
	if (editors.activeEditor instanceof AgentEditorInput && !workspaces.active) {
		await raceTimeout(Event.toPromise(Event.filter(workspaces.onDidChangeActive, workspace => !!workspace)), CHAT_BACK_TIMEOUT_MS);
	}
}

/**
 * Takes what lies over the chat off the screen: pages, sheets, Settings, the drawer, the panel, the
 * tools. Resolves once Settings has closed: its editor leaving brings the chat's editor back, which
 * would otherwise land after (and cover) the terminal or page a tab opens next.
 */
function clearPhoneScreen(accessor: ServicesAccessor, keep: { readonly drawer?: boolean; readonly panel?: boolean; readonly tools?: boolean } = {}): Promise<unknown> {
	const layout = accessor.get(IWorkbenchLayoutService);
	dismissAllVoltSurfaces();
	// Volt Settings covers the window as an editor of its own: a tab of the bar leaves it.
	let settingsClosed: Promise<unknown> = Promise.resolve();
	if (settingsOpen(layout)) {
		const editors = accessor.get(IEditorService);
		const workspaces = accessor.get(IAgentWorkspaceService);
		settingsClosed = editors.closeEditors(editors.findEditors(VOLT_SETTINGS_RESOURCE)).then(() => chatIsBack(editors, workspaces));
	}
	if (!keep.drawer && drawerOpen(layout)) {
		layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
	}
	if (!keep.panel && panelOpen(layout)) {
		if (layout.isPanelMaximized()) {
			layout.toggleMaximizedPanel();
		}
		layout.setPartHidden(true, Parts.PANEL_PART);
	}
	if (!keep.tools && toolsOpen(layout)) {
		// The files sidebar keeps the tools open on its own; it closes first, then any tabs.
		closeAgentFilesSidebar();
		if (toolsOpen(layout)) {
			toggleAgentToolsPanel();
		}
	}
	return settingsClosed;
}

/** Which list the agent drawer shows: the Inbox, or every chat. */
const inInbox = (accessor: ServicesAccessor) => accessor.get(IContextKeyService).getContextKeyValue(VOLT_AGENT_PLACE_CONTEXT.key) === 'inbox';
/** The chat's place holds the Automations page (its list, a run, the builder). */
const automationsOnScreen = (editors: IEditorService) => editors.activeEditor?.typeId === AUTOMATIONS_EDITOR_INPUT_TYPE_ID;

/**
 * What a chat has of the screen: all of it (its transcript or a new chat, with no page or list over
 * it), or it is the page under its own terminal or tools.
 */
function chatScreen(accessor: ServicesAccessor): VoltMobileChatScreen {
	const layout = accessor.get(IWorkbenchLayoutService);
	if (!isAgent(layout) || covered(layout) || !(accessor.get(IEditorService).activeEditor instanceof AgentEditorInput)) {
		return undefined;
	}
	return toolsOpen(layout) || panelOpen(layout) ? 'under' : 'alone';
}

/**
 * Home, Inbox, Pull Requests, Automations and Settings. Each clears what lies over the window (pages,
 * sheets, the drawer, the panel, the tools) before it shows its own surface, and reads its active
 * state from the workbench, so the bar is right however the surface was opened. A chat is not one of
 * them: it is opened from a list and takes the whole screen, without the bar.
 */
function registerDefaultDestinations(): IDisposable {
	const store = new DisposableStore();
	const clear = clearPhoneScreen;
	/** The agent list on one of its places, over the whole screen; the Explorer in the IDE layout, which has no agent list. */
	const openList = async (accessor: ServicesAccessor, command: string) => {
		const layout = accessor.get(IWorkbenchLayoutService);
		const commands = accessor.get(ICommandService);
		if (!isAgent(layout)) {
			await commands.executeCommand(SET_AGENT_LAYOUT_MODE_COMMAND_ID);
		}
		await commands.executeCommand(command);
	};

	// Home: the overview of every chat (the agent list on its Chats place), over the whole screen.
	store.add(VoltMobileDestinations.register({
		id: 'home',
		strokeIcon: HOME_ICON,
		label: localize('voltMobile.nav.home', "Home"),
		icon: Codicon.inbox,
		order: 10,
		open: async accessor => {
			const instantiationService = accessor.get(IInstantiationService);
			await clear(accessor, { drawer: true });
			await instantiationService.invokeFunction(a => openList(a, OPEN_CHATS_COMMAND_ID));
		},
		isActive: accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			return isAgent(layout) && !isMobileMorePageOpen() && !settingsOpen(layout) && !sideBarPage(layout) && drawerOpen(layout) && !inInbox(accessor);
		},
	}));

	// Threads: the Inbox (what waits on the user), under the name and paper plane the user asked for.
	// The id stays 'inbox': the chat's Back and the other surfaces find the tab by it.
	store.add(VoltMobileDestinations.register({
		id: 'inbox',
		strokeIcon: THREADS_ICON,
		label: localize('voltMobile.nav.threads', "Threads"),
		shortLabel: localize('voltMobile.nav.threads.short', "Threads"),
		icon: Codicon.send,
		order: 20,
		badge: accessor => accessor.getIfExists(IAgentInboxService)?.model.needsYou.length ?? 0,
		open: async accessor => {
			const instantiationService = accessor.get(IInstantiationService);
			await clear(accessor, { drawer: true });
			await instantiationService.invokeFunction(a => openList(a, OPEN_INBOX_COMMAND_ID));
		},
		isActive: accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			return !isMobileMorePageOpen() && !settingsOpen(layout) && drawerOpen(layout) && inInbox(accessor);
		},
	}));

	// A chat is not a tab: it has the whole screen, and the bar steps away while it does.
	store.add(VoltMobileDestinations.setChatScreen(chatScreen));

	// The last chat back on screen, clear of whatever lies over it (a new chat when there is none).
	store.add(CommandsRegistry.registerCommand({
		id: SHOW_MOBILE_CHAT_COMMAND_ID,
		visibility: 'internal',
		handler: async accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			const commands = accessor.get(ICommandService);
			const editors = accessor.get(IEditorService);
			await clear(accessor);
			if (!isAgent(layout)) {
				await commands.executeCommand(SET_AGENT_LAYOUT_MODE_COMMAND_ID);
			}
			await showChatOverPages(editors, commands);
			VoltMobileDestinations.notifyActiveChanged();
		},
	}));

	// Back from a chat (its title bar's button, a swipe from the left edge): the tab it was opened
	// from, while the bar still lists it; Home otherwise.
	store.add(CommandsRegistry.registerCommand({
		id: MOBILE_CHAT_BACK_COMMAND_ID,
		visibility: 'internal',
		handler: async accessor => {
			const instantiationService = accessor.get(IInstantiationService);
			const contextKeys = accessor.get(IContextKeyService);
			const listed = VoltMobileDestinations.getAll().filter(d => !d.when || contextKeys.contextMatchesRules(d.when));
			const target = mobileNavBackTarget(VoltMobileDestinations.lastActive, listed.map(d => ({ id: d.id, label: d.label, primary: d.primary })));
			const destination = listed.find(d => d.id === target);
			if (destination) {
				await instantiationService.invokeFunction(a => destination.open(a));
				VoltMobileDestinations.notifyActiveChanged();
			}
		},
	}));

	// The editor is a button in the chat's title bar (agentViewSidebars.ts), not a tab of the bar.
	store.add(CommandsRegistry.registerCommand(SHOW_MOBILE_EDITOR_COMMAND_ID, async accessor => {
		const layout = accessor.get(IWorkbenchLayoutService);
		const commands = accessor.get(ICommandService);
		const groups = accessor.get(IEditorGroupsService);
		const editors = accessor.get(IEditorService);
		await clear(accessor, { tools: true });
		if (!isAgent(layout)) {
			groups.activeGroup.focus();
			return;
		}
		// A page (Automations, Customize, Pull Requests) holds the chat's place and has no files of its
		// own: back to the chat first.
		await showChatOverPages(editors, commands);
		// The chat's tabs (its open files, browser, changes) over the chat; the Explorer when it has none,
		// rather than an empty panel of shortcuts.
		if (!toolsOpen(layout)) {
			const session = agentToolsSessionOnScreen();
			const tabs = session ? agentSessionToolTabs(session)?.tabs.length ?? 0 : 0;
			if (tabs) {
				openAgentToolsPanel();
			} else {
				await commands.executeCommand(SHOW_AGENT_FILES_COMMAND_ID);
			}
		}
		if (!toolsOpen(layout)) {
			openAgentToolsPanel();
		}
		VoltMobileDestinations.notifyActiveChanged();
	}, 'internal'));

	store.add(VoltMobileDestinations.register({
		id: 'pullRequests',
		strokeIcon: PULL_REQUESTS_ICON,
		label: localize('voltMobile.nav.pullRequests', "Pull Requests"),
		// A fifth of a phone's width has no room for the whole name under the icon.
		shortLabel: localize('voltMobile.nav.pullRequests.short', "PRs"),
		icon: Codicon.gitPullRequest,
		order: 30,
		open: async accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			const commands = accessor.get(ICommandService);
			await clear(accessor);
			if (!isAgent(layout)) {
				await commands.executeCommand(SET_AGENT_LAYOUT_MODE_COMMAND_ID);
			}
			// The dashboard: a page of its own, like Usage.
			await commands.executeCommand(OPEN_PULL_REQUESTS_PAGE_COMMAND_ID);
		},
		isActive: accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			return !covered(layout) && !toolsOpen(layout) && !panelOpen(layout) && pullRequestsOnScreen(accessor.get(IEditorService));
		},
	}));

	store.add(VoltMobileDestinations.register({
		id: 'automations',
		strokeIcon: AUTOMATIONS_ICON,
		label: localize('voltMobile.nav.automations', "Automations"),
		icon: Codicon.history,
		order: 40,
		open: async accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			const commands = accessor.get(ICommandService);
			await clear(accessor);
			if (!isAgent(layout)) {
				await commands.executeCommand(SET_AGENT_LAYOUT_MODE_COMMAND_ID);
			}
			await commands.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID);
		},
		isActive: accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			return !covered(layout) && !toolsOpen(layout) && !panelOpen(layout) && automationsOnScreen(accessor.get(IEditorService));
		},
		// The list; an automation, its runs and the builder are pages past it.
		isRoot: accessor => !automationsTrail(accessor.get(IEditorService).activeEditor)?.crumbs.length,
	}));

	// Settings' tools open a side bar view, which Settings would otherwise keep covering.
	store.add(CommandsRegistry.registerCommand({ id: CLEAR_MOBILE_SCREEN_COMMAND_ID, handler: accessor => clearPhoneScreen(accessor), visibility: 'internal' }));

	// The terminal is a tool of Settings and of the title bar's "…", not a tab: a phone opens it now and then.
	store.add(CommandsRegistry.registerCommand(TOGGLE_MOBILE_TERMINAL_COMMAND_ID, async accessor => {
		const layout = accessor.get(IWorkbenchLayoutService);
		const commands = accessor.get(ICommandService);
		if (panelOpen(layout) && !covered(layout)) {
			await clear(accessor);
			VoltMobileDestinations.notifyActiveChanged();
			return;
		}
		await clear(accessor, { panel: true });
		await commands.executeCommand(TERMINAL_FOCUS_COMMAND_ID);
		// The whole screen: a phone has no room for the terminal beside anything.
		if (layout.isVisible(Parts.PANEL_PART) && !layout.isPanelMaximized()) {
			layout.toggleMaximizedPanel();
		}
		VoltMobileDestinations.notifyActiveChanged();
	}, 'internal'));

	// Settings holds the profile, the workbench's tools and every setting; what opens from it (the
	// terminal, the Explorer, Usage, Customize) keeps it lit.
	store.add(VoltMobileDestinations.register({
		id: 'settings',
		strokeIcon: SETTINGS_ICON,
		label: localize('voltMobile.nav.settings', "Settings"),
		icon: Codicon.settingsGear,
		order: 50,
		open: async accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			const commands = accessor.get(ICommandService);
			if (settingsOpen(layout)) {
				// A page of it, or a sheet over it: back to its list.
				dismissAllVoltSurfaces();
				return;
			}
			await clear(accessor);
			await commands.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID);
		},
		isActive: accessor => {
			const layout = accessor.get(IWorkbenchLayoutService);
			if (isMobileMorePageOpen() || settingsOpen(layout)) {
				return true;
			}
			if (drawerOpen(layout) || toolsOpen(layout)) {
				return false;
			}
			const editors = accessor.get(IEditorService);
			return sideBarPage(layout) || panelOpen(layout) || (isAgent(layout) && morePageOnScreen(editors) && !automationsOnScreen(editors));
		},
		// Settings itself; what it lights (Usage, Customize, a PR, the terminal) is a page opened from it.
		isRoot: accessor => settingsOpen(accessor.get(IWorkbenchLayoutService)),
	}));

	return store;
}

registerWorkbenchContribution2(VoltMobileWorkbenchContribution.ID, VoltMobileWorkbenchContribution, WorkbenchPhase.BlockRestore);
