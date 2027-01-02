/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltPluginUiService } from '../../../voltCustomize/browser/voltPluginUi.js';
import { $, addDisposableListener, append, Dimension, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { ILocalizedString } from '../../../../../platform/action/common/action.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { CodeDataTransfers, containsDragType, extractEditorsDropData, LocalSelectionTransfer } from '../../../../../platform/dnd/browser/dnd.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService, OpenExternalOptions, OpenInternalOptions } from '../../../../../platform/opener/common/opener.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ITerminalProfile, TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { DraggedEditorIdentifier } from '../../../../browser/dnd.js';
import { IEditorPartsView } from '../../../../browser/parts/editor/editor.js';
import { limitTabLabel } from '../../../../browser/parts/editor/editorTabsControl.js';
import { getLayoutMode, LayoutModeContext, onDidChangeLayoutMode } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { AGENT_TOOLS_VISIBILITY_EVENT } from '../../../../browser/parts/titlebar/layoutModeStartup.js';
import { createPrimarySidebarToggleIcon } from '../../../../browser/parts/titlebar/sidebarToggleIcon.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { DEFAULT_EDITOR_ASSOCIATION, IEditorPane } from '../../../../common/editor.js';
import { ResourceContextKey } from '../../../../common/contextkeys.js';
import { ExplorerFolderContext } from '../../../files/common/files.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { isTerminalLive } from '../../../../services/voltRuntime/common/terminalTools.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { ITerminalEditorService, ITerminalInstance, ITerminalInstanceService, ITerminalService, TerminalDataTransfers } from '../../../terminal/browser/terminal.js';
import { runWhenShellReady } from '../../../terminal/browser/voltRunWhenShellReady.js';
import { TerminalEditorInput } from '../../../terminal/browser/terminalEditorInput.js';
import { ITerminalProfileService } from '../../../terminal/common/terminal.js';
import { getTerminalResourcesFromDragEvent } from '../../../terminal/browser/terminalUri.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IAgentTerminalsService, isAgentTerminal } from '../terminals/agentTerminals.js';
import { AgentTerminalsEditorInput } from '../terminals/agentTerminalsEditor.js';
import { BROWSER_PRESENT_EVENT, BROWSER_PRESENTATION_EVENT, BrowserPresentation, DEFAULT_BROWSER_URL, VoltBrowserEditorInput } from '../preview/browserEditorInput.js';
import { sanitizeBrowserUrl } from '../preview/localPreview.js';
import { AgentChangesEditorInput, isAgentChangesDiffFor, openAgentChangesDiff } from '../review/agentChangesEditor.js';
import { AgentChangesScope } from '../review/agentSessionChanges.js';
import { AgentFilesSidebar, AgentFilesSidebarView, filesSidebarTabs, filesSidebarViewCommandId } from './agentFilesSidebar.js';
import { AgentSurfaceAddMenu, IAgentSurfaceAddMenuHost, renderSurfaceOpenList, surfaceOpenPluginsLabel, visibleSurfaceMenuItems } from './agentSurfaceAddMenu.js';
import { agentSurfaceMenuItems, OPEN_AUTOMATIONS_IN_TOOLS_COMMAND_ID, OPEN_CANVAS_IN_TOOLS_COMMAND_ID, OPEN_DEVICE_PREVIEW_COMMAND_ID, OPEN_GIT_GRAPH_IN_TOOLS_COMMAND_ID, OPEN_HTTP_IN_TOOLS_COMMAND_ID, OPEN_SCRATCH_IN_TOOLS_COMMAND_ID, OPEN_WORKFLOWS_IN_TOOLS_COMMAND_ID, SURFACE_OPEN_KEYS, surfaceOpenCommandId, type AgentSurfaceMenuActionId } from './agentSurfaceMenu.js';
import { OPEN_NOTES_IN_TOOLS_COMMAND_ID } from '../notes/notesInput.js';
import { AgentToolsEditorPart, AgentToolsPartContext, hasSavedAgentTools } from './agentToolsEditorPart.js';
import { AGENT_TOOLS_DOCKS, AgentToolsDock, AgentToolsLayoutPick, agentToolsLayoutCommandId, isAgentToolsDock, showAgentToolsLayoutMenu } from './agentToolsLayoutMenu.js';
import { attachSessionToProject } from './agentShell.js';
import { registerAgentFileEditorRouting } from './agentFileEditorRouting.js';
import { IAgentChatView, IAgentSurface, IAgentWorkspaceService } from './agentWorkspace.js';
import { SHOW_AGENT_SCM_COMMAND_ID } from '../../common/agentGitActions.js';
import { AGENT_RUN_SHOW_IN_VOLT_SETTING, isLocalPageUrl } from '../../common/agentRunSettings.js';
import { getVoltLayoutInsets, getVoltVerticalFold, isVoltCompact } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';

export { chooseAgentBrowserSurfaceMount, type AgentBrowserSurfaceMount } from './agentBrowserMount.js';
export { shouldHideAgentQuickOpenRail, surfaceKindForMenuAction, agentSurfaceMenuItems } from './agentSurfaceMenu.js';

const MIN_PANE = 240;
/** The least height the chat or the tools keep when the tools sit above or below the chat. */
const MIN_PANE_HEIGHT = 160;
/** While the files sidebar sits beside the tabs, the chat takes this part of its usual share, and the tabs the rest. */
const SIDEBAR_CHAT_SHARE = 0.8;
/** Matches `.volt-agent-surface-sash`: a 1px line with an invisible grab area around it. */
const SASH_WIDTH = 1;
/** The tools area's grab strip, centered on the split line. Matches `.volt-agent-tools-grip`. */
const GRIP_WIDTH = 7;
const GRIP_OFFSET = Math.floor(GRIP_WIDTH / 2);
/** Tools areas kept alive for chats you switched away from. Older ones are saved and dropped. */
const MAX_LIVE_TOOL_PARTS = 8;
const OPEN_TOOLS_ADD_MENU_ID = 'workbench.action.voltAgentTools.add';
/** Called by the git extension; keep the id in step with extensions/git/src/gitEditor.ts. */
const EDIT_IN_AGENT_TOOLS_COMMAND_ID = '_volt.agentTools.editUntilClosed';
const TOGGLE_TOOLS_FULLSCREEN_ID = 'workbench.action.voltAgentTools.toggleFullScreen';
const TOGGLE_TOOLS_PANEL_ID = 'workbench.action.voltAgentTools.togglePanel';
/** Opens the Explorer in the files sidebar of the chat on screen. */
export const SHOW_AGENT_FILES_COMMAND_ID = 'workbench.action.voltAgentTools.showFiles';
/** Opens Related Chats (the chat's project's chats) in the explorer sidebar, with the keyboard in its search. */
export const SHOW_AGENT_RELATED_CHATS_COMMAND_ID = 'workbench.action.voltAgentTools.showRelatedChats';
/** The floating preview's gap to the chat's edges, and its smallest size. */
const FLOAT_MARGIN = 12;
const FLOAT_MIN_WIDTH = 200;
const FLOAT_MIN_HEIGHT = 125;
/** A new preview's width: a small 16:10 screen. */
const FLOAT_WIDTH = 256;
/**
 * A browser window narrower than this (a phone, a tablet in split view) has no room for the chat
 * and the tools side by side: the tools lie over the chat, below its title bar, and close back to it.
 */
const TOOLS_OVER_CHAT_MAX_WIDTH = 600;

/** Where the floating preview sits, from the chat's bottom-right corner. Shared by every chat in the window. */
interface IFloatRect {
	readonly right: number;
	readonly bottom: number;
	readonly width: number;
	readonly height: number;
}
let floatRect: IFloatRect | undefined;

/** Which side of the chat the right panel sits on (its layout menu's Move). One for every chat in the profile. */
const TOOLS_DOCK_KEY = 'volt.agent.tools.dock';
let toolsDock: AgentToolsDock | undefined;
const toolsDockEmitter = new Emitter<void>();

function readToolsDock(storageService: IStorageService): AgentToolsDock {
	if (!toolsDock) {
		const saved = storageService.get(TOOLS_DOCK_KEY, StorageScope.PROFILE);
		toolsDock = isAgentToolsDock(saved) ? saved : 'right';
	}
	return toolsDock;
}

function setToolsDock(storageService: IStorageService, dock: AgentToolsDock): void {
	if (readToolsDock(storageService) === dock) {
		return;
	}
	toolsDock = dock;
	storageService.store(TOOLS_DOCK_KEY, dock, StorageScope.PROFILE, StorageTarget.USER);
	toolsDockEmitter.fire();
}

/** The chat and the tools share the editor's row (right, left) or its column (top, bottom). */
const DOCK_FLEX_DIRECTION: Record<AgentToolsDock, string> = {
	right: '',
	left: 'row-reverse',
	top: 'column-reverse',
	bottom: 'column',
};

/** What a drag carries that a session surface can take. */
export interface IAgentSurfaceDragKinds {
	readonly terminals: boolean;
	readonly editorTabs: boolean;
	readonly files: boolean;
}

/**
 * With the tools closed, only a dragged tab or terminal opens beside the chat.
 * A dragged file still becomes a mention in the composer, as before.
 */
export function surfaceDropAccepted(kinds: IAgentSurfaceDragKinds, panelOpen: boolean, overPanel: boolean, overRightHalf: boolean): boolean {
	if (panelOpen && overPanel) {
		return kinds.terminals || kinds.editorTabs || kinds.files;
	}
	return !panelOpen && overRightHalf && (kinds.terminals || kinds.editorTabs);
}

/** The tools pane splits beside chat only while at least one surface tab remains. */
export function shouldOpenSurfaceSplit(surfaceCount: number): boolean {
	return surfaceCount > 0;
}

/** Closing this tab closes the tools pane: it is the only one open. */
export function isLastOpenSurface(surfaceIds: readonly string[], surfaceId: string): boolean {
	return surfaceIds.length === 1 && surfaceIds[0] === surfaceId;
}

/** 1-based line range to reveal once a file surface has its editor. */
export interface IAgentFileReveal {
	readonly startLine: number;
	readonly endLine?: number;
}

/**
 * How the files sidebar shares the row: not there, the whole tools area (no tab beside it), or
 * beside the tabs, where the chat and the tabs split what is left at the chat's ratio.
 */
interface IFilesSidebarSplit {
	readonly mode: 'none' | 'fills' | 'beside';
	readonly width: number;
}

interface IToolsPart {
	readonly sessionId: string;
	readonly part: AgentToolsEditorPart;
	readonly element: HTMLElement;
	readonly store: DisposableStore;
	lastUsed: number;
	/** The chat view showing this area now. A chat can move between views, e.g. on a layout switch. */
	holder: AgentSurfaceHost | undefined;
}

/** Every live host, so the tools + action and a side chat can find the one they belong to. */
const hosts = new Set<AgentSurfaceHost>();

/**
 * A tools area that belongs to a page instead of a chat (Customize keeps its right panel under
 * `volt-customize`). Chat session ids are UUIDs, so the prefix cannot collide with one.
 */
export function isPseudoToolsSession(sessionId: string | undefined): boolean {
	return !!sessionId && sessionId.startsWith('volt-');
}

/** A host showing a chat's tools, not a page's. Code looking for "the chat on screen" only considers these. */
function isChatToolsHost(host: AgentSurfaceHost): boolean {
	return !isPseudoToolsSession(host.currentSessionId);
}

/**
 * Opens a file as a tab in the right panel of the page on screen that has tools of its own (Skills &
 * Plugins keeps its page and shows the file beside it). Never in a chat's tools: a chat's tabs are
 * the ones opened from that chat. False when no such page is on screen.
 */
export function openFileInPageToolsOnScreen(resource: URI): boolean {
	return [...hosts].some(host => host.openFileOnScreen(resource));
}

export function openAgentToolsPanel(byUser = true): void {
	for (const host of hosts) {
		if (isChatToolsHost(host) && host.openToolsPanel(byUser)) {
			return;
		}
	}
}

/** Opens or closes the right panel beside the chat on screen; false outside the agent layout. */
export function toggleAgentToolsPanel(): boolean {
	for (const host of hosts) {
		if (host.toggleToolsPanel()) {
			return true;
		}
	}
	return false;
}
/** Each chat's tools area, shared by every chat view: it moves to whichever view shows the chat. */
const toolParts = new Map<string, IToolsPart>();
const toolEditorsEmitter = new Emitter<void>();
/** Fired when a tab opens, closes, or moves in a chat's tools area. The editor service does not report those areas. */
export const onDidChangeAgentToolEditors = toolEditorsEmitter.event;

function notifyAgentToolEditors(): void {
	toolEditorsEmitter.fire();
}

const toolsBackEmitter = new Emitter<void>();
/**
 * Back was pressed on the tabs a phone shows over a chat (voltMobilePanels.ts decides what shows
 * next: the Explorer a file was opened from, or the chat).
 */
export const onDidRequestAgentToolsBack = toolsBackEmitter.event;

/** Tabs showing in a tools area on screen: the right-side browser, terminal, files, and changes. */
export function shownAgentToolEditors(): EditorInput[] {
	const editors: EditorInput[] = [];
	const seen = new Set<EditorInput>();
	// With a chat on screen, only that chat's tabs: a page's own tools (Skills & Plugins) stay
	// unhidden behind it, and the files opened there were not opened from this chat.
	const chat = agentToolsSessionOnScreen();
	for (const [sessionId, entry] of toolParts) {
		if (entry.element.classList.contains('hidden') || (chat && sessionId !== chat)) {
			continue;
		}
		for (const group of entry.part.groups) {
			for (const editor of group.editors) {
				if (editor instanceof AgentEditorInput || seen.has(editor)) {
					continue;
				}
				seen.add(editor);
				editors.push(editor);
			}
		}
	}
	return editors;
}

type BorrowedBrowserResolver = (sessionId: string) => { input: VoltBrowserEditorInput; group: IEditorGroup } | undefined;
let borrowedBrowser: BorrowedBrowserResolver | undefined;

/**
 * The IDE layout shows a chat's tools as tabs in the middle. While it does, the chat's agent
 * still drives its browser there: this finds it.
 */
export function setBorrowedAgentBrowserResolver(resolver: BorrowedBrowserResolver): IDisposable {
	borrowedBrowser = resolver;
	return toDisposable(() => {
		if (borrowedBrowser === resolver) {
			borrowedBrowser = undefined;
		}
	});
}

/**
 * Shows a side chat in the tools of the chat it belongs to. False when no view shows that chat,
 * so the caller opens the parent first.
 */
export function revealAgentSideChat(parentSessionId: string, chatSessionId: string): boolean {
	for (const host of hosts) {
		if (host.showsSession(parentSessionId) && host.revealSideChat(chatSessionId)) {
			return true;
		}
	}
	return false;
}

/**
 * Brings a side chat to the front of its group while its tab is in a right panel on screen with the
 * tabs showing. Undefined when no panel on screen holds it, so the caller picks another chat.
 */
export function revealShownSideChat(chatSessionId: string): Promise<IEditorPane | undefined> | undefined {
	for (const host of hosts) {
		const pane = host.revealShownSideChat(chatSessionId);
		if (pane) {
			return pane;
		}
	}
	return undefined;
}

/** Side chat tabs in live tools areas: side chat session id to the chat whose tools hold it. */
export function agentSideChatParents(): Map<string, string> {
	const parents = new Map<string, string>();
	for (const entry of toolParts.values()) {
		for (const group of entry.part.groups) {
			for (const editor of group.editors) {
				if (editor instanceof AgentEditorInput && editor.sessionId !== entry.sessionId) {
					parents.set(editor.sessionId, entry.sessionId);
				}
			}
		}
	}
	return parents;
}

/** A chat's tools area if it is alive now. */
export function liveAgentToolsPart(sessionId: string): AgentToolsEditorPart | undefined {
	return toolParts.get(sessionId)?.part;
}

/**
 * A chat's tools area, made from its saved tabs when it is not alive. The IDE layout takes the
 * tabs out of it and puts them back. Undefined while no chat view exists to host the area.
 */
export function ensureAgentToolsPart(sessionId: string): AgentToolsEditorPart | undefined {
	const live = toolParts.get(sessionId);
	if (live) {
		live.lastUsed = ++partClock;
		return live.part;
	}
	for (const host of hosts) {
		const part = host.hostToolsPart(sessionId);
		if (part) {
			return part;
		}
	}
	return undefined;
}

/** The right panel is open on this chat with Source Control (its sidebar, or a Changes tab) in front. */
/** Source Control shows for `sessionId` in a tools files sidebar on screen. */
export function isAgentScmShown(sessionId: string): boolean {
	return [...hosts].some(host => host.showsScmFor(sessionId));
}

export function isAgentChangesShown(sessionId: string): boolean {
	for (const host of hosts) {
		if (host.showsChangesFor(sessionId)) {
			return true;
		}
	}
	return false;
}

/**
 * Opens `input` as a tab in the tools of the chat on screen (preferring `sessionId`'s). False when
 * no chat can show tools (the IDE layout): callers open it as a normal editor instead.
 */
export function openInAgentTools(input: EditorInput, sessionId?: string, options?: IEditorOptions): Promise<IEditorPane | undefined> | undefined {
	const candidates = [...hosts].filter(host => host.canOpenTools());
	const host = (sessionId ? candidates.find(candidate => candidate.showsSession(sessionId)) : undefined) ?? candidates.find(isChatToolsHost);
	if (host) {
		return host.openEditorInTools(input, options);
	}
	// No chat on screen: a page with a right panel of its own (a pull request, Skills & Plugins) takes it
	// as a tab beside the page. Not for a given chat's opens: those belong to that chat.
	if (!sessionId) {
		for (const page of hosts) {
			const opened = page.openEditorOnScreen(input, options);
			if (opened) {
				return opened;
			}
		}
	}
	return undefined;
}

/**
 * Opens `input` as a tab in `sessionId`'s own tools and nowhere else: on screen when that chat is,
 * else as a background tab it finds when the user opens it. Undefined when this window has no
 * view to host that chat's tools (the IDE layout).
 */
export function openInChatTools(input: EditorInput, sessionId: string, options?: IEditorOptions): Promise<IEditorPane | undefined> | undefined {
	const host = [...hosts].find(candidate => candidate.canOpenTools() && candidate.showsSession(sessionId));
	if (host) {
		return host.openEditorInTools(input, options);
	}
	const part = ensureAgentToolsPart(sessionId);
	return part?.activeGroup.openEditor(input, { ...options, pinned: true, preserveFocus: true, inactive: !!part.activeGroup.activeEditor });
}

/** Whether `sessionId`'s chat is the one on screen in this window. */
export function isAgentChatOnScreen(sessionId: string): boolean {
	return [...hosts].some(host => host.canOpenTools() && host.showsSession(sessionId));
}

/** Runs `command` in `sessionId`'s own terminal (in its worktree or project) while that chat is on screen; false when it is not. */
export function runCommandInChatOnScreen(sessionId: string, command: string): boolean {
	const host = [...hosts].find(candidate => candidate.canOpenTools() && candidate.showsSession(sessionId));
	host?.runCommand(command);
	return !!host;
}

/**
 * A new side chat in the tools of the chat on screen (preferring `sessionId`'s), bound to that
 * chat's project. Undefined when no chat is on screen (the IDE layout, the home page).
 */
export function openSideChatOnScreen(sessionId?: string): Promise<IEditorPane | undefined> | undefined {
	const candidates = [...hosts].filter(host => host.canOpenTools());
	const host = (sessionId ? candidates.find(candidate => candidate.showsSession(sessionId)) : undefined) ?? candidates.find(isChatToolsHost);
	return host?.openSideChat();
}

/**
 * A new side chat in the tools area that holds `element` (a tab's content), bound to that chat's
 * project. Works with the tools full screen, when the chat itself is not on screen.
 */
export function openSideChatBeside(element: HTMLElement): Promise<IEditorPane | undefined> | undefined {
	return [...hosts].find(host => host.holdsInTools(element))?.openSideChat();
}

/** The chat whose tools are on screen, if any. */
export function agentToolsSessionOnScreen(): string | undefined {
	return [...hosts].find(host => host.canOpenTools() && isChatToolsHost(host))?.currentSessionId;
}

function toolGroupFor(editor: EditorInput): { entry: IToolsPart; group: IEditorGroup } | undefined {
	const resource = editor.resource?.toString();
	for (const entry of toolParts.values()) {
		const group = entry.part.groups.find(candidate => candidate.editors.includes(editor)
			|| (!!resource && candidate.editors.some(open => open.resource?.toString() === resource)));
		if (group) {
			return { entry, group };
		}
	}
	return undefined;
}

/** Open the right panel on a tab that already lives there. Same open path as the panel button. */
/** Whether a tab for `editor` (the same input, or one on the same resource) is open in some chat's tools. */
export function isAgentToolEditorOpen(editor: EditorInput): boolean {
	return !!toolGroupFor(editor);
}

export function revealAgentToolEditor(editor: EditorInput): boolean {
	const located = toolGroupFor(editor);
	const host = (located && [...hosts].find(candidate => candidate.showsSession(located.entry.sessionId)))
		?? [...hosts].find(candidate => candidate.canOpenTools() && isChatToolsHost(candidate));
	// Showing a tab is not the user opening the panel: it closes again with its last tab.
	const opened = host?.openToolsPanel(false) ?? false;
	if (!opened) {
		openAgentToolsPanel(false);
	}
	if (!located) {
		return opened;
	}
	const target = located.group.editors.find(open => open === editor)
		?? located.group.editors.find(open => !!editor.resource && open.resource?.toString() === editor.resource.toString())
		?? editor;
	void located.group.openEditor(target, { pinned: true });
	return true;
}
/** Close a tab that lives in a chat's tools area. False when no tools area holds it. */
export function closeAgentToolEditor(editor: EditorInput): boolean {
	const located = toolGroupFor(editor);
	if (!located) {
		return false;
	}
	const target = located.group.editors.find(open => open === editor)
		?? located.group.editors.find(open => !!editor.resource && open.resource?.toString() === editor.resource.toString());
	if (!target) {
		return false;
	}
	void located.group.closeEditor(target);
	return true;
}

/** Closes the tabs `matches` picks in every live chat's tools area, on screen or not. */
export function closeAgentToolEditorsWhere(matches: (editor: EditorInput) => boolean): void {
	for (const entry of toolParts.values()) {
		for (const group of entry.part.groups) {
			const closing = group.editors.filter(matches);
			if (closing.length) {
				void group.closeEditors(closing);
			}
		}
	}
}

/**
 * The browser tab the agent of `sessionId` drives: the one showing in its tools area, else the
 * most recent browser tab there. Undefined until the chat's tools area holds a browser.
 */
export function agentSessionBrowser(sessionId: string): { input: VoltBrowserEditorInput; group: IEditorGroup } | undefined {
	const entry = toolParts.get(sessionId);
	if (!entry) {
		return borrowedBrowser?.(sessionId);
	}
	const groups = [entry.part.activeGroup, ...entry.part.groups.filter(group => group !== entry.part.activeGroup)];
	for (const group of groups) {
		if (group.activeEditor instanceof VoltBrowserEditorInput) {
			return { input: group.activeEditor, group };
		}
	}
	for (const group of groups) {
		const input = group.editors.filter((editor): editor is VoltBrowserEditorInput => editor instanceof VoltBrowserEditorInput).at(-1);
		if (input) {
			return { input, group };
		}
	}
	return borrowedBrowser?.(sessionId);
}

/**
 * Every tab in a chat's right panel, the one in front first, and whether the panel is open on
 * screen. Undefined when the chat has no live tools area.
 */
export function agentSessionToolTabs(sessionId: string): { readonly open: boolean; readonly tabs: readonly { readonly input: EditorInput; readonly focused: boolean }[] } | undefined {
	const entry = toolParts.get(sessionId);
	if (!entry) {
		return undefined;
	}
	const front = entry.part.activeGroup.activeEditor;
	const tabs: { input: EditorInput; focused: boolean }[] = front ? [{ input: front, focused: true }] : [];
	const seen = new Set<EditorInput>(front ? [front] : []);
	for (const group of [entry.part.activeGroup, ...entry.part.groups.filter(group => group !== entry.part.activeGroup)]) {
		for (const editor of group.editors) {
			if (!seen.has(editor)) {
				seen.add(editor);
				tabs.push({ input: editor, focused: false });
			}
		}
	}
	return { open: [...hosts].some(host => host.showsToolsFor(sessionId)), tabs };
}

/** The host whose tools currently run up into the primary title bar. */
let titlebarOwner: AgentSurfaceHost | undefined;

/**
 * On the workbench while a host's tools cover the chat (a phone's tools page, the Explorer over the
 * chat): their own row leads with Back, so the layout hides the title bar (layout.ts `shouldShowTitleBar`).
 */
const TOOLS_OVER_CHAT_CLASS = 'volt-agent-tools-over-chat';
/** The hosts whose tools cover the chat now. */
const toolsOverChatHosts = new Set<AgentSurfaceHost>();
let partClock = 0;

/**
 * The right half of one agent window: a real editor area per chat, so its tabs
 * have the IDE's tab menu, drag to reorder, and drag to split into groups.
 * In agent layout the area also takes the title bar row above it, so its first
 * tab row sits in the title bar. Areas stay alive when the chat changes, so a
 * terminal or browser keeps running and is not loaded again on the way back.
 */
export class AgentSurfaceHost extends Disposable {

	private readonly sash: HTMLElement;
	private readonly panel: HTMLElement;
	private readonly dropOverlay: HTMLElement;
	/** Fixed over the right side of the window, outside the editor's clipping. */
	private readonly area: HTMLElement;
	private readonly grip: HTMLElement;
	private readonly partsHost: HTMLElement;
	private readonly addMenu: AgentSurfaceAddMenu;
	private readonly titlebarWatch = this._register(new MutableDisposable());
	private readonly layoutMenu = this._register(new MutableDisposable());
	private titlebar: HTMLElement | undefined;
	private sessionId: string | undefined;
	private shown: IToolsPart | undefined;
	private open = false;
	private toolsHidden = false;
	/** Close Right Panel with the files sidebar open: the tabs go, the sidebar stays and fills the area. */
	private tabsHidden = false;
	/** The panel stays open with no tab (its empty area lists what can open) until it is closed or the chat changes. */
	private keepOpen = false;
	/**
	 * The user opened the right panel itself (Cmd+L, Open Right Panel): closing its last tab then
	 * leaves it open on its list. A panel that a tab brought up (Show File, a link) closes with its
	 * last tab.
	 */
	private openedByUser = false;
	/** How the tools are drawn: beside the chat, floating over it (a preview), or across the whole window. */
	private presentation: BrowserPresentation = 'split';
	private readonly closePanelButton: HTMLButtonElement;
	private readonly fullscreenButton: HTMLButtonElement;
	private readonly emptyAddButton: HTMLButtonElement;
	/** Explorer, Source Control or Search at the right edge of the tools. */
	private readonly filesSidebar: AgentFilesSidebar;
	/** Full screen: room for the window's traffic lights, then the chat's own tab. */
	private readonly lead: HTMLElement;
	private readonly leadTitle: HTMLElement;
	private floatBarTimer: number | undefined;
	private floatMinimized = false;
	private floatPill: HTMLButtonElement | undefined;
	private floatDrag: { kind: string; startX: number; startY: number; start: IFloatRect } | undefined;
	private composerObserver: ResizeObserver | undefined;
	private observedComposer: HTMLElement | undefined;
	/** A preview is opening to float: the area has its tab before that tab is the active one. */
	private openingFloat = false;
	private ratio = 0.5;
	/** The fold the chat and the tools were last split at (a bent foldable); dragging the divider still moves it. */
	private splitFold: number | undefined;
	/** How the files sidebar took its room at the last sync, so a change lays out the split again. */
	private lastSidebarSplit: IFilesSidebarSplit = { mode: 'none', width: 0 };
	private dragging = false;
	private disposed = false;
	private announcedOpen = false;
	/** place() retries while a just-opened panel still measures 0. */
	private placeAttempts = 0;
	private openToolsButtonFrame: number | undefined;
	private consuming = false;
	private lastDimension: Dimension | undefined;
	private lastPointerTarget: HTMLElement | undefined;

	constructor(
		private readonly container: HTMLElement,
		private readonly chat: HTMLElement,
		@IAgentWorkspaceService private readonly workspace: IAgentWorkspaceService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalEditorService private readonly terminalEditorService: ITerminalEditorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IAgentTerminalsService private readonly agentTerminals: IAgentTerminalsService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		hosts.add(this);
		this.sash = append(container, $('.volt-agent-surface-sash.hidden'));
		this.sash.title = localize('voltAgent.resizeSurfaces', "Resize chat and tools");
		// Holds the tools' share of the row; the tools area is laid over it.
		this.panel = append(container, $('.volt-agent-surfaces.hidden'));
		this.dropOverlay = append(container, $('.volt-agent-surface-drop.hidden'));

		this.area = $('.volt-agent-tools-area.hidden');
		this.closePanelButton = $('button.volt-agent-tools-close-panel') as HTMLButtonElement;
		this.closePanelButton.type = 'button';
		const closeLabel = localize('voltAgent.tools.closePanel', "Close Right Panel");
		this.closePanelButton.setAttribute('aria-label', closeLabel);
		setAgentTooltip(this.closePanelButton, closeLabel);
		this.closePanelButton.appendChild(createPrimarySidebarToggleIcon(this.closePanelButton, 'open'));
		this._register(addDisposableListener(this.closePanelButton, 'click', () => this.closeTabs()));
		this.fullscreenButton = $('button.volt-agent-tools-fullscreen') as HTMLButtonElement;
		this.fullscreenButton.type = 'button';
		this.fullscreenButton.setAttribute('aria-haspopup', 'menu');
		this._register(addDisposableListener(this.fullscreenButton, 'click', () => this.showLayoutMenu()));
		// An empty group has no editor actions, so its + is ours; agentEditor.css shows it only while the area is empty.
		this.emptyAddButton = $('button.volt-agent-tools-fullscreen.volt-agent-tools-empty-add') as HTMLButtonElement;
		this.emptyAddButton.type = 'button';
		const addLabel = localize('voltAgent.toolsAdd.empty', "Open in Tools");
		this.emptyAddButton.setAttribute('aria-label', addLabel);
		setAgentTooltip(this.emptyAddButton, addLabel);
		this.emptyAddButton.appendChild(renderIcon(Codicon.add));
		this._register(addDisposableListener(this.emptyAddButton, 'click', () => {
			if (this.addMenu.isVisible) {
				this.addMenu.hide();
			} else {
				this.addMenu.show(this.emptyAddButton);
			}
		}));
		this.grip = append(this.area, $('.volt-agent-tools-grip'));
		this.grip.title = this.sash.title;
		this.partsHost = append(this.area, $('.volt-agent-tools-parts'));
		this.filesSidebar = this._register(this.instantiationService.createInstance(AgentFilesSidebar, this.area));
		this._register(AgentFilesSidebar.onDidChange(() => this.onDidChangeFilesSidebar()));
		this._register(this.filesSidebar.onDidRequestShowTabs(() => this.openToolsPanel()));
		this.lead = append(this.area, $('.volt-agent-tools-lead'));
		append(this.lead, $('.volt-agent-tools-lead-lights'));
		const leadSidebar = append(this.lead, $('button.volt-agent-tools-lead-button.sidebar')) as HTMLButtonElement;
		leadSidebar.type = 'button';
		leadSidebar.appendChild(createPrimarySidebarToggleIcon(leadSidebar, 'open'));
		setAgentTooltip(leadSidebar, localize('voltAgent.tools.exitFullScreenSidebar', "Show Sidebar"));
		this._register(addDisposableListener(leadSidebar, 'click', () => this.setPresentation('split')));
		const leadChat = append(this.lead, $('button.volt-agent-tools-lead-button.chat')) as HTMLButtonElement;
		leadChat.type = 'button';
		leadChat.appendChild(renderIcon(Codicon.commentDiscussion));
		this.leadTitle = append(leadChat, $('span.volt-agent-tools-lead-title'));
		setAgentTooltip(leadChat, localize('voltAgent.tools.backToChat', "Back to Chat"));
		this._register(addDisposableListener(leadChat, 'click', () => this.setPresentation('split')));
		// A phone shows the tabs as a page over the chat: Back leads their row (voltMobileWorkbench.css shows it there only).
		const phoneBack = append(this.area, $('button.volt-agent-tools-phone-back.volt-touch-icon')) as HTMLButtonElement;
		phoneBack.type = 'button';
		phoneBack.setAttribute('aria-label', localize('voltAgent.tools.phoneBack', "Back"));
		phoneBack.appendChild(renderIcon(Codicon.chevronLeft));
		this._register(addDisposableListener(phoneBack, 'click', () => toolsBackEmitter.fire()));
		this.createFloatChrome();
		this._register(addDisposableListener(this.area, BROWSER_PRESENT_EVENT, e => {
			const mode = (e as CustomEvent<{ mode?: BrowserPresentation }>).detail?.mode;
			if (mode) {
				this.setPresentation(mode);
			}
		}));
		this.layoutService.mainContainer.appendChild(this.area);
		this.syncFullscreenButton();

		for (const handle of [this.sash, this.grip]) {
			this._register(addDisposableListener(handle, 'pointerdown', e => this.beginDrag(e)));
			this._register(addDisposableListener(handle, 'pointerenter', () => this.setSashState('hover', true)));
			this._register(addDisposableListener(handle, 'pointerleave', () => this.setSashState('hover', false)));
		}
		this.installTitlebarClickFix();

		this.addMenu = this._register(this.instantiationService.createInstance(AgentSurfaceAddMenu, this.addMenuHost(), () => undefined));
		this._register(this.workspace.onDidChange(e => {
			if (e.sessionId === this.sessionId && e.slot === 'surfaces') {
				this.consumeSurfaces(e.sessionId);
			}
		}));
		this._register(this.editorService.onDidEditorsChange(() => this.syncOpen()));
		// The agent's running terminals join the chat's Terminals tab while it is there; nothing opens for them.
		this._register(this.agentTerminals.onDidChange(chatId => {
			if (this.sessionId && chatId === this.runtime.chatFor(this.sessionId)) {
				this.listAgentTerminals();
			}
		}));
		const resize = new ResizeObserver(() => this.place());
		resize.observe(this.container);
		this._register(toDisposable(() => resize.disconnect()));
		this._register(onDidChangeLayoutMode(() => this.syncOpen()));
		this._register(this.layoutService.onDidLayoutMainContainer(() => this.place()));
		this._register(toolsDockEmitter.event(() => this.onDidChangeDock()));
		this._register(registerAgentFileEditorRouting(this.editorGroupsService, {
			getSessionId: () => getLayoutMode(this.layoutService) === 'agent' && this.canOpenTools() ? this.sessionId : undefined,
			openToolsGroup: () => this.toolsGroup(),
		}));
		this._register(toDisposable(() => this.teardown()));
	}

	//#region Chat-facing API

	/** Makes `sessionId`'s tools area here, out of sight, for code that moves tabs in or out of it. */
	hostToolsPart(sessionId: string): AgentToolsEditorPart | undefined {
		if (this.disposed || this.nested()) {
			return undefined;
		}
		return (toolParts.get(sessionId) ?? this.createPart(sessionId)).part;
	}

	/** Its right panel is open on `sessionId`'s tabs. */
	showsToolsFor(sessionId: string): boolean {
		return this.shown?.sessionId === sessionId && this.announcedOpen;
	}

	/** The chat on screen that owns this tools area. */
	showsSession(sessionId: string): boolean {
		return this.canOpenTools() && this.sessionId === sessionId;
	}

	/** Its right panel is open on `sessionId` with Source Control, or a tab of the chat's changes in front. */
	showsChangesFor(sessionId: string): boolean {
		const entry = this.shown;
		return !!entry && entry.sessionId === sessionId && this.announcedOpen
			// The tab in front, not any open tab: a file opened over the Changes tab brings the chip back.
			&& (this.filesSidebar.showsScmFor(sessionId) || entry.part.groups.some(group => group.activeEditor instanceof AgentChangesEditorInput
				|| isAgentChangesDiffFor(group.activeEditor ?? undefined, sessionId)));
	}

	/** Its right panel is open on `sessionId` with Source Control: in the files sidebar, or the Changes tab in front. */
	showsScmFor(sessionId: string): boolean {
		const entry = this.shown;
		return !!entry && entry.sessionId === sessionId && this.announcedOpen
			&& (this.filesSidebar.showsScmFor(sessionId) || entry.part.groups.some(group => group.activeEditor instanceof AgentChangesEditorInput));
	}

	/** The chat this host shows. */
	get currentSessionId(): string | undefined {
		return this.sessionId;
	}

	/** Whether `element` lives in this host's tools area (one of its tabs). */
	holdsInTools(element: HTMLElement): boolean {
		return !this.disposed && !this.nested() && this.area.contains(element);
	}

	/** A chat the user can see, so a click in its dock can open the right panel. */
	canOpenTools(): boolean {
		return !this.disposed && !this.nested() && !!this.sessionId && this.isOnScreen();
	}

	openToolsPanel(byUser = true): boolean {
		if (this.disposed || this.nested() || !this.isOnScreen() || !this.sessionId) {
			return false;
		}
		this.openedByUser ||= byUser;
		if (!this.shown?.part.groups.some(candidate => candidate.count > 0)) {
			this.keepOpen = true;
		}
		const group = this.toolsGroup();
		this.setPresentation('split');
		group?.focus();
		return true;
	}

	/**
	 * The tabs and the files sidebar open and close on their own: with the sidebar open, closing the
	 * panel leaves it filling the area. Without it, the whole right panel closes.
	 */
	private closeTabs(): void {
		this.keepOpen = false;
		this.openedByUser = false;
		if (this.filesSidebarOpen() && this.presentation === 'split') {
			this.tabsHidden = true;
		} else {
			this.toolsHidden = true;
		}
		this.syncOpen();
		this.chat.focus();
	}

	/** Closes the right panel like its Close Right Panel button when it shows, else opens it like the title bar button. */
	toggleToolsPanel(): boolean {
		if (getLayoutMode(this.layoutService) !== 'agent' || !this.canOpenTools()) {
			return false;
		}
		if (!this.hasTools() || this.tabsHidden) {
			return this.openToolsPanel();
		}
		this.setPresentation('split');
		this.closeTabs();
		return true;
	}

	/**
	 * A page's own tools session (Skills & Plugins), which its page binds only once something opens
	 * in them: set by the page so a file opened from outside it can bind it too.
	 */
	lazySession: string | undefined;

	/** Opens a file as a tab here when this host is a page's own tools and is the one on screen. */
	openFileOnScreen(resource: URI): boolean {
		if (!this.lazySession) {
			return false;
		}
		if (!this.sessionId && !this.disposed && !this.nested() && this.isOnScreen()) {
			this.present(this.lazySession);
		}
		if (this.sessionId !== this.lazySession || !this.canOpenTools()) {
			return false;
		}
		this.openFile(resource);
		return true;
	}

	/** Opens an editor as a tab here when this host is a page's own tools and is the one on screen. */
	openEditorOnScreen(input: EditorInput, options?: IEditorOptions): Promise<IEditorPane | undefined> | undefined {
		if (!this.lazySession) {
			return undefined;
		}
		if (!this.sessionId && !this.disposed && !this.nested() && this.isOnScreen()) {
			this.present(this.lazySession);
		}
		if (this.sessionId !== this.lazySession || !this.canOpenTools()) {
			return undefined;
		}
		return this.openEditorInTools(input, options);
	}

	present(sessionId: string | undefined): void {
		if (this.nested()) {
			this.sessionId = sessionId;
			return;
		}
		if (this.sessionId !== sessionId) {
			this.toolsHidden = false;
			this.tabsHidden = false;
			this.keepOpen = false;
			this.openedByUser = false;
			this.setPresentation('split', false);
			this.hidePart();
			this.sessionId = sessionId;
			this.ratio = (sessionId ? this.workspace.get(sessionId)?.layout.splitRatio : undefined) ?? 0.5;
		}
		if (sessionId) {
			const saved = toolParts.get(sessionId)
				?? (hasSavedAgentTools(this.storageService, sessionId) || this.pendingSurfaces(sessionId).length || this.filesSidebarOpen() ? this.createPart(sessionId) : undefined);
			// A view off screen does not take the area from the view showing it.
			if (saved && (!saved.holder || saved.holder === this || !saved.holder.isOnScreen() || this.isOnScreen())) {
				this.showPart(saved);
			}
			this.consumeSurfaces(sessionId);
		}
		this.syncOpen();
	}

	layout(dimension: Dimension): void {
		this.lastDimension = dimension;
		if (this.container.closest('.volt-agent-tools-area')) {
			return;
		}
		this.applySplit(this.open ? this.ratio : undefined);
		this.place();
	}

	executionRoot(): URI | undefined {
		const sessionId = this.requireSession();
		if (!sessionId) {
			return undefined;
		}
		// A chat in its own worktree works there: its file search, file dialog and terminals start in it.
		const worktree = this.history.get(sessionId)?.worktreePath;
		if (worktree) {
			return URI.file(worktree);
		}
		const root = this.workspace.get(sessionId)?.root;
		if (root) {
			try {
				return URI.parse(root);
			} catch {
				return undefined;
			}
		}
		return this.sessionContext.rootFor(sessionId);
	}

	chatView(sessionId: string): IAgentChatView {
		return this.workspace.get(sessionId)?.chat ?? { followTail: true };
	}

	rememberChat(sessionId: string, chat: IAgentChatView): void {
		this.workspace.setChatView(sessionId, chat);
	}

	openFile(resource: URI, reveal?: IAgentFileReveal): void {
		void this.target()?.openFileInTools(resource, reveal, false);
	}

	/** Opens `resource` as a tab in this chat's tools and gives back the tab's editor. */
	async openFileTab(resource: URI): Promise<EditorInput | undefined> {
		const group = this.toolsGroup();
		const pane = group ? await this.editorService.openEditor({ resource, options: { pinned: true } }, group) : undefined;
		return pane?.input;
	}

	async openFileFromDialog(): Promise<void> {
		const root = this.executionRoot();
		const picked = await this.fileDialogService.showOpenDialog({
			canSelectFiles: true,
			canSelectFolders: false,
			canSelectMany: false,
			defaultUri: root,
			title: localize('voltAgent.openFile', "Open File"),
			openLabel: localize('voltAgent.openFile', "Open File"),
		});
		const file = picked?.[0];
		if (file) {
			this.openFile(file);
		}
	}

	openTerminal(): void {
		void this.target()?.openTerminalInTools();
	}

	/** Shows a terminal the agent started (a chip click) in this chat's Terminals tab. Its process is untouched. */
	revealTerminal(instance: ITerminalInstance, preserveFocus: boolean): void {
		void this.target()?.showTerminalInTools(instance, preserveFocus);
	}

	/** Opens a tools terminal and runs a CLI login, such as `claude auth login`. */
	runLogin(command: string): void {
		void this.target()?.runCommandInTerminal(command);
	}

	/** Runs a command from the chat (a reply's shell block) in the chat's terminal, in its worktree or project. */
	runCommand(command: string): void {
		void this.target()?.runCommandInTerminal(command);
	}

	openBrowser(url?: string, title?: string, reuse = false): void {
		void this.target()?.openBrowserInTools(url, title, reuse, false);
	}

	/** Without a scope, Source Control in the files sidebar; with one, that scope's diff as a tab. */
	openChanges(scope?: AgentChangesScope, reveal?: { readonly original: URI | undefined; readonly modified: URI | undefined }): void {
		const owner = this.target();
		if (scope) {
			// A chat nested in another's tools (a subagent in its parent's panel) shows its own changes, not the host's.
			void owner?.openChangesInTools(false, scope, this.sessionId, reveal);
		} else {
			owner?.showFilesSidebar('scm');
		}
	}

	/** Opens `input` as a tab in this chat's tools; a tab already showing the same resource comes to the front. */
	openEditorInTools(input: EditorInput, options?: IEditorOptions): Promise<IEditorPane | undefined> {
		const owner = this.target();
		if (!owner || !owner.requireSession()) {
			return Promise.resolve(undefined);
		}
		// Shows the tabs first: with them hidden (the files sidebar alone) or the panel closed, an
		// existing tab coming to the front would change nothing on screen.
		const group = owner.toolsGroup();
		const resource = input.resource?.toString();
		const existing = resource ? owner.findInShown(editor => editor.resource?.toString() === resource) : undefined;
		if (existing) {
			return existing.group.openEditor(existing.editor, { ...options, pinned: true });
		}
		return group ? group.openEditor(input, { ...options, pinned: true }) : Promise.resolve(undefined);
	}

	/** Opens the files sidebar at the right edge of the tools on `view`. */
	showFilesSidebar(view: AgentFilesSidebarView): void {
		AgentFilesSidebar.show(this.storageService, view);
		// Already open on that view: the tools may still be closed.
		this.onDidChangeFilesSidebar();
	}

	/** An activity bar icon: opens the sidebar on `view`, or closes it when it already shows that view. */
	clickFilesSidebarView(view: AgentFilesSidebarView): void {
		if (this.filesSidebarOpen() && AgentFilesSidebar.view(this.storageService) === view) {
			AgentFilesSidebar.setOpen(this.storageService, false);
			return;
		}
		this.showFilesSidebar(view);
	}

	/** Closes the sidebar, whatever view it shows. */
	closeFilesSidebar(): void {
		if (this.filesSidebarOpen()) {
			AgentFilesSidebar.setOpen(this.storageService, false);
		}
	}

	/**
	 * A tab's shortcut: opens the sidebar on `view` with the keyboard in it. Pressed again while the
	 * keyboard is already there, it closes the sidebar.
	 */
	toggleFilesSidebarView(view: AgentFilesSidebarView): void {
		if (this.filesSidebarOpen() && this.filesSidebar.showsView(view) && this.filesSidebar.hasFocus()) {
			AgentFilesSidebar.setOpen(this.storageService, false);
			return;
		}
		this.showFilesSidebar(view);
		// The view is lent in and laid out by the tools' next layout pass.
		getWindow(this.container).requestAnimationFrame(() => this.filesSidebar.focusView());
	}

	/** Opening the sidebar opens the tools beside the chat on screen, even with no tab in them. */
	private onDidChangeFilesSidebar(): void {
		if (this.filesSidebarOpen() && this.canOpenTools() && (!this.open || this.toolsHidden)) {
			this.toolsGroup();
			// Opened on its own: the sidebar, not the tabs closed before it.
			this.tabsHidden = true;
			this.syncOpen();
			return;
		}
		if (!this.filesSidebarOpen() && this.tabsHidden) {
			// Nothing left showing: the panel closes, and opens with its tabs next time.
			this.tabsHidden = false;
			this.toolsHidden = true;
		}
		this.syncOpen();
	}

	/** New agent tab in the tools, bound to the same project as the parent chat. */
	openSideChat(): Promise<IEditorPane | undefined> {
		const owner = this.target();
		const sessionId = owner?.requireSession();
		if (!owner || !sessionId) {
			return Promise.resolve(undefined);
		}
		const input = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.getNewEditorUri());
		owner.bindSideChatProject(sessionId, input.sessionId);
		return owner.openInTools(input, false);
	}

	/** Brings a side chat to the front of this chat's tools, opening its tab when it is not there. */
	revealSideChat(chatSessionId: string): Promise<IEditorPane | undefined> | undefined {
		const sessionId = this.sessionId;
		if (!sessionId || !this.canOpenTools()) {
			return undefined;
		}
		const group = this.toolsGroup();
		const existing = this.findInShown(editor => editor instanceof AgentEditorInput && editor.sessionId === chatSessionId);
		if (existing) {
			return existing.group.openEditor(existing.editor, { pinned: true });
		}
		if (!group) {
			return undefined;
		}
		const input = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.uriForSession(chatSessionId));
		this.bindSideChatProject(sessionId, chatSessionId);
		return this.openInTools(input, false);
	}

	/** Brings a side chat already in this panel's tabs to the front, while the panel and its tabs show. */
	revealShownSideChat(chatSessionId: string): Promise<IEditorPane | undefined> | undefined {
		const entry = this.shown;
		if (!entry || entry.sessionId !== this.sessionId || !this.announcedOpen || !this.canOpenTools() || !this.showsTabs(entry)) {
			return undefined;
		}
		const existing = this.findInShown(editor => editor instanceof AgentEditorInput && editor.sessionId === chatSessionId);
		return existing?.group.openEditor(existing.editor, { pinned: true });
	}

	//#endregion

	//#region Drag and drop onto the chat

	private dragKinds(e: DragEvent): IAgentSurfaceDragKinds {
		return {
			terminals: containsDragType(e, TerminalDataTransfers.Terminals),
			editorTabs: LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>().hasData(DraggedEditorIdentifier.prototype),
			files: containsDragType(e, CodeDataTransfers.EDITORS, CodeDataTransfers.FILES, DataTransfers.RESOURCES, DataTransfers.FILES),
		};
	}

	/** Where a drop would open. Undefined when the chat should take it (a mention). The open tools take their own drops. */
	private dropZone(e: DragEvent): DOMRect | undefined {
		if (!this.requireSession() || this.nested() || this.open) {
			return undefined;
		}
		const box = this.container.getBoundingClientRect();
		const overRightHalf = e.clientX >= box.left + box.width / 2;
		if (!surfaceDropAccepted(this.dragKinds(e), false, false, overRightHalf)) {
			return undefined;
		}
		return new DOMRect(box.left + box.width / 2, box.top, box.width / 2, box.height);
	}

	/** Shows where the drop lands. Returns whether this host takes the drop. */
	onDragOver(e: DragEvent): boolean {
		const zone = this.dropZone(e);
		if (!zone) {
			this.clearDropFeedback();
			return false;
		}
		const box = this.container.getBoundingClientRect();
		this.dropOverlay.style.left = `${zone.left - box.left}px`;
		this.dropOverlay.style.top = `${zone.top - box.top}px`;
		this.dropOverlay.style.width = `${zone.width}px`;
		this.dropOverlay.style.height = `${zone.height}px`;
		this.dropOverlay.classList.remove('hidden');
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'move';
		}
		return true;
	}

	clearDropFeedback(): void {
		this.dropOverlay.classList.add('hidden');
	}

	/** Opens dragged tabs and terminals as tools of this chat. Returns false to leave the drop to the chat. */
	handleDrop(e: DragEvent): boolean {
		const accepted = !!this.dropZone(e);
		this.clearDropFeedback();
		if (!accepted) {
			return false;
		}
		const group = this.toolsGroup();
		if (!group) {
			return false;
		}
		const handled = new Set<string>();
		for (const resource of getTerminalResourcesFromDragEvent(e) ?? []) {
			this.adoptTerminal(this.terminalService.getInstanceFromResource(resource), group);
			handled.add(resource.toString());
		}
		const transfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
		if (transfer.hasData(DraggedEditorIdentifier.prototype)) {
			for (const { identifier } of transfer.getData(DraggedEditorIdentifier.prototype) ?? []) {
				const source = this.editorGroupsService.getGroup(identifier.groupId);
				const resource = identifier.editor.resource;
				if (resource) {
					handled.add(resource.toString());
				}
				// The chat itself stays where it is; any other tab moves over like a split drop.
				if (source && source.id !== group.id && !(identifier.editor instanceof AgentEditorInput && source.activeEditor === identifier.editor && source === this.editorGroupsService.mainPart.activeGroup)) {
					source.moveEditor(identifier.editor, group);
				}
			}
			transfer.clearData(DraggedEditorIdentifier.prototype);
		}
		for (const dragged of extractEditorsDropData(e)) {
			const resource = dragged.resource;
			if (!resource || handled.has(resource.toString())) {
				continue;
			}
			handled.add(resource.toString());
			if (resource.scheme === Schemas.vscodeTerminal) {
				this.adoptTerminal(this.terminalService.getInstanceFromResource(resource), group);
			} else if (this.fileService.hasProvider(resource)) {
				void this.openFileIfNotFolder(resource);
			}
		}
		return true;
	}

	private async openFileIfNotFolder(resource: URI): Promise<void> {
		try {
			if ((await this.fileService.stat(resource)).isDirectory) {
				return;
			}
		} catch {
			return;
		}
		this.openFile(resource);
	}

	/** Moves a terminal into the tools. The process keeps running. */
	private adoptTerminal(instance: ITerminalInstance | undefined, group: IEditorGroup): void {
		if (!instance || instance.isDisposed) {
			return;
		}
		if (instance.target !== TerminalLocation.Editor) {
			this.terminalService.moveToEditor(instance, group.id);
			return;
		}
		const input = this.terminalEditorService.getInputFromResource(instance.resource);
		const source = this.editorGroupsService.groups.find(candidate => candidate.contains(input));
		if (source && source.id !== group.id) {
			source.moveEditor(input, group);
		}
	}

	//#endregion

	//#region Tools area

	/**
	 * A side chat hosted in another chat's tools: it hands its tool requests to that chat. A chat in a
	 * toolless slot (Scratch's agent dock) opens no tools of its own either; Open in Agents shows them.
	 */
	private nested(): boolean {
		return !!this.container.closest('.volt-agent-tools-area, .volt-agent-toolless');
	}

	private target(): AgentSurfaceHost | undefined {
		if (!this.nested()) {
			return this;
		}
		for (const host of hosts) {
			if (host !== this && host.area.contains(this.container)) {
				return host;
			}
		}
		return undefined;
	}

	private requireSession(): string | undefined {
		return this.sessionId ?? this.workspace.active?.sessionId;
	}

	private pendingSurfaces(sessionId: string): readonly IAgentSurface[] {
		return this.workspace.get(sessionId)?.surfaces ?? [];
	}

	/** The group new tools open in: the chat's tools area, made on first use. */
	private toolsGroup(): IEditorGroup | undefined {
		const sessionId = this.sessionId;
		if (!sessionId || this.disposed) {
			return undefined;
		}
		this.toolsHidden = false;
		this.tabsHidden = false;
		const entry = toolParts.get(sessionId) ?? this.createPart(sessionId);
		this.showPart(entry);
		// After Close Right Panel the tabs are still there: re-opening one that is already in front
		// changes no group, so nothing else would reopen the panel.
		this.syncOpen();
		return entry.part.activeGroup;
	}

	private createPart(sessionId: string): IToolsPart {
		const store = new DisposableStore();
		const element = append(this.partsHost, $('.part.editor.volt-agent-tools-part.hidden'));
		// A browser tab finds its chat through this, to send it prompts.
		element.dataset.sessionId = sessionId;
		// Scope `voltAgentToolsPart` to this area, so its group titles get the tools actions.
		const contextKeyService = store.add(this.contextKeyService.createScoped(element));
		AgentToolsPartContext.bindTo(contextKeyService).set(true);
		const instantiationService = store.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])));
		const partsView = this.editorGroupsService as unknown as IEditorPartsView;
		const part = instantiationService.createInstance(AgentToolsEditorPart, partsView, sessionId);
		const registration = partsView.registerPart(part);
		part.create(element, { restorePreviousState: true });
		store.add(part.enforcePartOptions({
			showTabs: 'multiple',
			enablePreview: false,
			closeEmptyGroups: true,
			editorActionsLocation: 'default',
		}));
		// The editor service does not report editor changes in areas made after startup, so watch each group.
		const groupListeners = store.add(new DisposableMap<number>());
		const openLists = store.add(new DisposableMap<number>());
		const entry: IToolsPart = { sessionId, part, element, store, lastUsed: ++partClock, holder: undefined };
		const watchGroup = (group: IEditorGroup) => {
			// An empty group lists what can open here in its watermark (agentEditor.css hides the stock shortcuts).
			const watermark = part.getGroup(group.id)?.element.querySelector<HTMLElement>(':scope > .editor-group-watermark');
			if (watermark && !openLists.has(group.id)) {
				openLists.set(group.id, this.instantiationService.invokeFunction(accessor => {
					const list = new DisposableStore();
					// A phone splits the rows into labelled groups (voltMobileWorkbench.css, the tools page's lists).
					const grouped = isVoltCompact();
					list.add(renderSurfaceOpenList(
						watermark,
						visibleSurfaceMenuItems(accessor.get(IConfigurationService), accessor.get(IVoltFeatureService)),
						accessor.get(IKeybindingService),
						id => entry.holder?.runMenuAction(id),
						{ grouped },
					));
					// Plugin rows (and buttons the user dragged here) after Volt's: the `rightPanel.launcher` slot.
					// They get their own container: a slot with no items is hidden (`volt-slot-empty`), and
					// mounted on Volt's list that hid File, Terminal, Browser and the rest with it.
					const pluginUi = accessor.getIfExists(IVoltPluginUiService);
					if (pluginUi) {
						// On a phone they are a last group under a label, and the label goes with them when there are none.
						const section = grouped ? append(watermark, $('.volt-agent-tools-open-group.plugins')) : undefined;
						if (section) {
							const heading = append(section, $('.volt-agent-tools-open-group-label'));
							heading.textContent = surfaceOpenPluginsLabel();
							heading.setAttribute('aria-hidden', 'true');
						}
						const rows = append(section ?? watermark, $('.volt-agent-tools-open-list.plugins'));
						if (section) {
							rows.setAttribute('aria-label', surfaceOpenPluginsLabel());
						}
						const host = section ?? rows;
						list.add(toDisposable(() => host.remove()));
						list.add(pluginUi.mountSlot(rows, 'rightPanel.launcher', {
							buttonClass: 'volt-agent-tools-open-row',
							look: 'row',
							vertical: true,
							onDidRender: section ? () => section.classList.toggle('empty', rows.classList.contains('volt-slot-empty')) : undefined,
						}));
					}
					return list;
				}));
			}
			if (!groupListeners.has(group.id)) {
				groupListeners.set(group.id, group.onDidModelChange(() => {
					entry.holder?.syncOpen();
					notifyAgentToolEditors();
				}));
			}
		};
		part.groups.forEach(watchGroup);
		// A feature turned off or on changes what the watermark lists.
		store.add(this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureService)).onDidChange(() => {
			openLists.clearAndDisposeAll();
			part.groups.forEach(watchGroup);
		}));
		store.add(part.onDidAddGroup(group => {
			watchGroup(group);
			entry.holder?.syncOpen();
			notifyAgentToolEditors();
		}));
		store.add(part.onDidRemoveGroup(group => {
			groupListeners.deleteAndDispose(group.id);
			openLists.deleteAndDispose(group.id);
			entry.holder?.syncOpen();
			notifyAgentToolEditors();
		}));
		store.add(toDisposable(() => {
			entry.holder?.dropPart(entry);
			part.persist();
			registration.dispose();
			part.dispose();
			element.remove();
			if (toolParts.get(sessionId) === entry) {
				toolParts.delete(sessionId);
			}
			notifyAgentToolEditors();
		}));
		toolParts.set(sessionId, entry);
		this.evictParts();
		return entry;
	}

	/** Keeps the most recently shown areas alive; the rest are saved and dropped. */
	private evictParts(): void {
		if (toolParts.size <= MAX_LIVE_TOOL_PARTS) {
			return;
		}
		const idle = [...toolParts.values()]
			.filter(entry => !entry.holder && entry.sessionId !== this.sessionId)
			.sort((a, b) => a.lastUsed - b.lastUsed);
		for (const entry of idle.slice(0, toolParts.size - MAX_LIVE_TOOL_PARTS)) {
			entry.store.dispose();
		}
	}

	/** Shows the area here, taking it from the view that had it. */
	private showPart(entry: IToolsPart): void {
		entry.lastUsed = ++partClock;
		if (this.shown === entry && entry.holder === this) {
			return;
		}
		this.hidePart();
		if (entry.holder && entry.holder !== this) {
			entry.holder.dropPart(entry);
		}
		entry.holder = this;
		if (entry.element.parentElement !== this.partsHost) {
			this.partsHost.appendChild(entry.element);
		}
		this.shown = entry;
		entry.element.classList.remove('hidden');
		entry.part.setVisible(true);
		notifyAgentToolEditors();
	}

	private hidePart(): void {
		const entry = this.shown;
		if (!entry) {
			return;
		}
		this.shown = undefined;
		if (entry.holder === this) {
			entry.holder = undefined;
		}
		entry.part.setVisible(false);
		entry.element.classList.add('hidden');
		notifyAgentToolEditors();
	}

	/** Another view took this area, or it is being dropped. */
	private dropPart(entry: IToolsPart): void {
		if (entry.holder === this) {
			entry.holder = undefined;
		}
		if (this.shown === entry) {
			this.shown = undefined;
			this.syncOpen();
		}
	}

	/** The Explorer/Source Control sidebar is a chat's; a page's tools area (Customize) leaves it out. */
	private filesSidebarOpen(): boolean {
		return !isPseudoToolsSession(this.sessionId) && AgentFilesSidebar.isOpen(this.storageService);
	}

	private isOnScreen(): boolean {
		const box = this.container.getBoundingClientRect();
		return box.width > 0 && box.height > 0;
	}

	/** Whether the shown area has a tab to show, and the user has not closed it. */
	private hasTools(): boolean {
		const entry = this.shown;
		if (this.openedByUser && this.presentation !== 'floating' && entry?.part.groups.some(group => group.count > 0)) {
			// Opened by the user and docked beside the chat, closing the last tab leaves the panel open
			// on its list. A panel a tab brought up closes with its last tab, and a preview floating
			// over the chat is not the panel, so neither keeps one open.
			this.keepOpen = true;
		}
		// In the IDE layout a chat's tools are tabs in the middle (see agentIdeWorkspace), not a split beside it.
		return !this.toolsHidden && !this.nested() && !!entry && entry.sessionId === this.sessionId
			&& (entry.part.groups.some(group => group.count > 0) || this.filesSidebarOpen() || this.keepOpen)
			&& getLayoutMode(this.layoutService) === 'agent';
	}

	/** The split is open while the shown area has at least one tab, unless that tab floats over the chat. */
	private syncOpen(): void {
		if (this.disposed) {
			return;
		}
		const hasTools = this.hasTools();
		const empty = !this.shown?.part.groups.some(group => group.count > 0);
		// The empty area is see-through like the chat beside it (agentEditor.css); tabs keep the solid fill.
		this.area.classList.toggle('tools-empty', empty);
		this.syncSashUnderGrip();
		if (!hasTools && this.presentation !== 'split') {
			this.setPresentation('split', false);
		} else if (empty && this.presentation === 'fullscreen') {
			// The last tab closed in full screen: the list sits beside the chat, not over it.
			this.setPresentation('split', false);
		} else if (this.presentation === 'floating' && !this.openingFloat && !(this.shown?.part.activeGroup.activeEditor instanceof VoltBrowserEditorInput)) {
			// Only a preview floats; another tool coming to the front docks the area beside the chat.
			this.setPresentation('split', false);
		}
		const open = hasTools && this.presentation !== 'floating';
		if (open !== this.open) {
			this.open = open;
			this.container.classList.toggle('has-surfaces', open);
			this.panel.classList.toggle('hidden', !open);
			this.sash.classList.toggle('hidden', !open);
			if (!open) {
				this.dragging = false;
				this.addMenu.hide();
			}
			if (!this.dragging) {
				this.applySplit(open ? this.ratio : undefined);
			}
		} else if (open && !this.dragging) {
			const split = this.filesSidebarSplit();
			const last = this.lastSidebarSplit;
			if (split.mode === 'beside' && last.mode === 'beside' && split.width !== last.width) {
				// Resized by its own edge: the chat stays put and the tabs give up the room.
				this.applySplitAt(this.chat.getBoundingClientRect().width);
			} else if (split.mode !== last.mode || split.width !== last.width) {
				this.applySplit(this.ratio);
			}
		}
		const columnBefore = this.lastSidebarSplit.mode === 'beside';
		this.lastSidebarSplit = this.filesSidebarSplit();
		this.place();
		if (this.announcedOpen && columnBefore !== (this.lastSidebarSplit.mode === 'beside')) {
			// The files sidebar took or gave back a column beside the tabs: the window weighs again
			// whether the agents list still fits (agentNeedsSidebarDrawer), now that it is laid out.
			this.layoutService.mainContainer.dispatchEvent(new CustomEvent(AGENT_TOOLS_VISIBILITY_EVENT));
		}
	}

	private filesSidebarSplit(): IFilesSidebarSplit {
		const entry = this.shown;
		// Above or below the chat the sidebar sits inside the tools and takes nothing from the chat's row.
		if (!this.open || this.presentation !== 'split' || !entry || !this.filesSidebarOpen() || this.vertical()) {
			return { mode: 'none', width: 0 };
		}
		// A phone has no room for the sidebar beside the tabs: open, it is the page on screen.
		const fills = isVoltCompact() || !this.showsTabs(entry);
		return { mode: fills ? 'fills' : 'beside', width: AgentFilesSidebar.preferredWidth(this.storageService) };
	}

	/** Whether the tabs show beside the files sidebar: they have one, and Close Right Panel did not hide them. */
	private showsTabs(entry: IToolsPart): boolean {
		// Opened with no tab (Open Right Panel, or the last tab closed), the area beside the files
		// sidebar shows its list of what can open instead of the sidebar taking the whole area.
		return !(this.tabsHidden && this.presentation === 'split') && (entry.part.groups.some(group => group.count > 0) || this.keepOpen);
	}

	/** The room the chat and the tabs split: the row less the split line and a sidebar beside the tabs. */
	private splitRoom(width: number, min: number): number {
		const split = this.filesSidebarSplit();
		const reserved = split.mode === 'beside' ? split.width : 0;
		return Math.max(width - SASH_WIDTH - reserved, min * 2);
	}

	/** The part of the chat's share it keeps: less while the files sidebar sits beside the tabs. */
	private chatShare(): number {
		return this.filesSidebarSplit().mode === 'beside' ? SIDEBAR_CHAT_SHARE : 1;
	}

	/** Puts the split line `chat` pixels from the left. */
	private applySplitAt(chat: number): void {
		if (this.vertical()) {
			const height = this.container.clientHeight || this.lastDimension?.height || MIN_PANE_HEIGHT * 2;
			this.applySplit(chat / Math.max(1, height - SASH_WIDTH));
			return;
		}
		const width = this.container.clientWidth || this.lastDimension?.width || MIN_PANE * 2;
		const min = Math.min(MIN_PANE, Math.max(120, Math.floor((width - SASH_WIDTH) / 2)));
		this.applySplit(chat / (this.splitRoom(width, min) * this.chatShare()));
	}

	/** On a bent foldable the chat takes the half before the fold and the tools the half after it. */
	private splitAtFold(): void {
		const fold = this.open && !this.vertical() && !this.nested() ? getVoltVerticalFold()?.start : undefined;
		if (fold === this.splitFold) {
			return;
		}
		this.splitFold = fold;
		const chat = fold === undefined ? 0 : fold - this.container.getBoundingClientRect().left;
		if (chat > 0) {
			this.applySplitAt(chat);
		}
	}

	private applySplit(ratio: number | undefined): void {
		if (ratio === undefined || this.toolsOverChat()) {
			// Explicit full-size chat: clearing alone can leave a prior `0 0 Npx` gap.
			this.chat.style.flex = '1 1 auto';
			this.chat.style.width = '100%';
			this.chat.style.removeProperty('height');
			this.container.style.removeProperty('flex-direction');
			this.sash.classList.remove('vertical');
			return;
		}
		const dock = this.dock;
		if (DOCK_FLEX_DIRECTION[dock]) {
			this.container.style.flexDirection = DOCK_FLEX_DIRECTION[dock];
		} else {
			this.container.style.removeProperty('flex-direction');
		}
		this.sash.classList.toggle('vertical', this.vertical());
		if (this.vertical()) {
			const height = this.container.clientHeight || this.lastDimension?.height || MIN_PANE_HEIGHT * 2;
			const min = Math.min(MIN_PANE_HEIGHT, Math.max(80, Math.floor((height - SASH_WIDTH) / 2)));
			const available = Math.max(height - SASH_WIDTH, min * 2);
			const chat = Math.max(min, Math.min(Math.round(available * ratio), available - min));
			this.chat.style.flex = `0 0 ${chat}px`;
			this.chat.style.width = '100%';
			this.chat.style.height = `${chat}px`;
			this.ratio = chat / available;
			return;
		}
		this.chat.style.removeProperty('height');
		const width = this.container.clientWidth || this.lastDimension?.width || MIN_PANE * 2;
		const min = Math.min(MIN_PANE, Math.max(120, Math.floor((width - SASH_WIDTH) / 2)));
		const split = this.filesSidebarSplit();
		if (split.mode === 'fills') {
			// The tools are the sidebar alone, at its own width; the chat keeps its ratio for when tabs open.
			const chat = Math.max(min, Math.min(width - SASH_WIDTH - split.width, width - SASH_WIDTH - min));
			this.chat.style.flex = `0 0 ${chat}px`;
			this.chat.style.width = `${chat}px`;
			return;
		}
		const available = this.splitRoom(width, min);
		const share = this.chatShare();
		let chat = Math.round(available * ratio * share);
		chat = Math.max(min, Math.min(chat, available - min));
		this.chat.style.flex = `0 0 ${chat}px`;
		this.chat.style.width = `${chat}px`;
		// The ratio is the chat's usual share, so it stays in bounds once the sidebar closes.
		this.ratio = Math.min(chat / (available * share), (available - min) / available);
	}

	/** Lays the tools area over the tools' share of the row, and over the title bar above it in agent layout. */
	/** The window layout weighs whether the agent list still fits beside the chat and the tools. */
	private announceVisibility(): void {
		const open = !this.area.classList.contains('hidden') && this.presentation !== 'floating';
		this.syncOverChat(open && !this.disposed && this.area.classList.contains('over-chat'));
		if (open !== this.announcedOpen) {
			this.announcedOpen = open;
			this.layoutService.mainContainer.dispatchEvent(new CustomEvent(AGENT_TOOLS_VISIBILITY_EVENT));
		}
	}

	/** Marks the workbench while any host's tools cover the chat, and has the layout show or hide the title bar for it. */
	private syncOverChat(covers: boolean): void {
		if (covers === toolsOverChatHosts.has(this)) {
			return;
		}
		if (covers) {
			toolsOverChatHosts.add(this);
		} else {
			toolsOverChatHosts.delete(this);
		}
		const root = this.layoutService.mainContainer;
		const on = toolsOverChatHosts.size > 0;
		if (root.classList.contains(TOOLS_OVER_CHAT_CLASS) !== on) {
			root.classList.toggle(TOOLS_OVER_CHAT_CLASS, on);
			this.layoutService.updateCustomTitleBarVisibility();
		}
	}

	private place(): void {
		if (this.disposed) {
			return;
		}
		// This view came on screen showing a chat whose area another view still holds (a layout switch).
		const waiting = !this.shown && this.sessionId ? toolParts.get(this.sessionId) : undefined;
		if (waiting && !this.nested() && this.isOnScreen() && (!waiting.holder || !waiting.holder.isOnScreen())) {
			this.showPart(waiting);
			this.syncOpen();
			return;
		}
		const entry = this.shown;
		if (entry && this.hasTools() && this.isOnScreen()) {
			if (this.presentation === 'floating') {
				this.placeFloating(entry);
				return;
			}
			if (this.presentation === 'fullscreen') {
				this.placeFullscreen(entry);
				return;
			}
			if (this.open && this.toolsOverChat()) {
				this.placeOverChat(entry);
				return;
			}
		}
		this.area.classList.remove('over-chat');
		this.splitAtFold();
		let box = this.panel.getBoundingClientRect();
		// The spacer was just unhidden and can still measure 0. Lay the overlay on the chat's right side anyway.
		if (this.open && entry && (box.width <= 0 || box.height <= 0)) {
			const host = this.container.getBoundingClientRect();
			if (host.width > 0 && host.height > 0 && this.placeAttempts < 2) {
				this.placeAttempts++;
				this.applySplit(this.ratio);
				box = this.panel.getBoundingClientRect();
			}
			if (box.width <= 0 || box.height <= 0) {
				if (host.width > 0 && host.height > 0 && this.dock === 'right') {
					this.setDockClass(undefined);
					const width = this.container.clientWidth || host.width;
					const chat = Math.round(width * this.ratio);
					const left = Math.round(host.left + chat);
					const toolsWidth = Math.max(0, Math.round(host.right - left));
					const top = host.top;
					const height = Math.max(0, Math.round(host.height));
					this.setAreaBounds(left, top, toolsWidth, height);
					this.mountTitleButtons(entry);
					this.announceVisibility();
					const partWidth = toolsWidth - GRIP_OFFSET - SASH_WIDTH - this.layoutFilesSidebar(entry, toolsWidth - GRIP_OFFSET - SASH_WIDTH, height);
					if (partWidth > 0 && height > 0) {
						entry.part.layout(partWidth, height, 0, 0);
					}
					this.placeAttempts = 0;
					return;
				}
				if (this.placeAttempts < 4) {
					this.placeAttempts++;
					getWindow(this.container).requestAnimationFrame(() => this.place());
					return;
				}
			}
		}
		this.placeAttempts = 0;
		if (!this.open || !entry || box.width <= 0 || box.height <= 0) {
			this.filesSidebar.hide();
			this.area.classList.add('hidden');
			this.releaseTitlebar();
			this.announceVisibility();
			return;
		}
		if (this.dock !== 'right') {
			this.placeDocked(entry, box);
			return;
		}
		this.setDockClass(undefined);
		const line = this.sash.getBoundingClientRect().left;
		let top = box.top;
		const titlebar = this.titlebarAbove();
		if (titlebar) {
			const bar = titlebar.getBoundingClientRect();
			top = bar.top;
			this.claimTitlebar(titlebar, Math.max(0, Math.round(bar.right - line)));
		} else {
			this.releaseTitlebar();
		}
		const left = Math.round(line - GRIP_OFFSET);
		const width = Math.max(0, Math.round(box.right - left));
		const height = Math.max(0, Math.round(box.bottom - top));
		this.setAreaBounds(left, top, width, height);
		this.mountTitleButtons(entry);
		this.announceVisibility();
		this.partsHost.style.removeProperty('top');
		this.partsHost.style.removeProperty('left');
		const partWidth = width - GRIP_OFFSET - SASH_WIDTH - this.layoutFilesSidebar(entry, width - GRIP_OFFSET - SASH_WIDTH, height);
		if (partWidth > 0 && height > 0) {
			entry.part.layout(partWidth, height, 0, 0);
		}
	}

	/** Left of, above or below the chat: over the tools' share of the editor, plus the grip on the edge facing the chat. */
	private placeDocked(entry: IToolsPart, box: DOMRect): void {
		this.releaseTitlebar();
		this.setDockClass(this.dock);
		const edge = GRIP_OFFSET + SASH_WIDTH;
		let { left, top, width, height } = box;
		switch (this.dock) {
			case 'left':
				width += edge;
				break;
			case 'top':
				height += edge;
				break;
			case 'bottom':
				top -= edge;
				height += edge;
				break;
		}
		this.setAreaBounds(left, top, width, height);
		this.mountTitleButtons(entry);
		this.announceVisibility();
		this.partsHost.style.removeProperty('top');
		this.partsHost.style.removeProperty('left');
		// The tabs and the files sidebar fill the tools' share; the grip's strip is outside it.
		const partWidth = Math.round(box.width) - this.layoutFilesSidebar(entry, Math.round(box.width), Math.round(box.height));
		if (partWidth > 0 && box.height > 0) {
			entry.part.layout(partWidth, Math.round(box.height), 0, 0);
		}
	}

	private get dock(): AgentToolsDock {
		return readToolsDock(this.storageService);
	}

	private vertical(): boolean {
		const dock = this.dock;
		return dock === 'top' || dock === 'bottom';
	}

	/** The area's grip and insets follow the side it sits on; full screen, floating and over the chat have none. */
	private setDockClass(dock: AgentToolsDock | undefined): void {
		for (const candidate of AGENT_TOOLS_DOCKS) {
			this.area.classList.toggle(`dock-${candidate}`, candidate === dock && candidate !== 'right');
		}
	}

	private onDidChangeDock(): void {
		if (this.disposed) {
			return;
		}
		if (this.open && !this.dragging) {
			this.applySplit(this.ratio);
		}
		this.syncOpen();
		// The agents list weighs again whether it fits: above or below the chat the tools take no width.
		this.layoutService.mainContainer.dispatchEvent(new CustomEvent(AGENT_TOOLS_VISIBILITY_EVENT));
	}

	/**
	 * The grip draws the split line. Where the area is see-through (the files sidebar beside the chat,
	 * or no tab open) the sash's own line shows under it and doubles it, so the sash hides its line.
	 */
	private syncSashUnderGrip(): void {
		this.sash.classList.toggle('under-grip', this.area.classList.contains('with-files-sidebar') || this.area.classList.contains('tools-empty'));
	}

	/**
	 * Lays the files sidebar at the right edge of `available` pixels of tools and narrows the tabs
	 * beside it. Its icon row lines up with the tabs' first row. Returns the width it takes.
	 */
	private layoutFilesSidebar(entry: IToolsPart, available: number, height: number): number {
		const open = this.presentation !== 'floating' && this.filesSidebarOpen();
		// No tab beside it: the sidebar is the whole tools area, without an empty editor group next to it.
		// On a phone it always is: the tabs are a page of their own, never a column squeezed beside it.
		const fills = open && (isVoltCompact() || !this.showsTabs(entry));
		const width = fills ? available : open ? this.filesSidebar.widthFor(available) : 0;
		this.partsHost.classList.toggle('hidden', fills);
		// The sidebar is see-through like the chat; only the tabs keep the area's solid fill (agentEditor.css).
		this.area.classList.toggle('with-files-sidebar', width > 0);
		this.syncSashUnderGrip();
		if (width <= 0) {
			this.partsHost.style.removeProperty('right');
			this.filesSidebar.hide();
			return 0;
		}
		// Docked left, the grip's strip sits at the area's right edge, past the sidebar.
		this.partsHost.style.right = `${width + (this.area.classList.contains('dock-left') ? GRIP_OFFSET + SASH_WIDTH : 0)}px`;
		// The tabs' first row only, not the breadcrumbs under it, so the icons center on the editor actions.
		const title = entry.element.querySelector<HTMLElement>('.editor-group-container > .title');
		const row = title?.querySelector<HTMLElement>(':scope > .tabs-and-actions-container') ?? title;
		// With no tabs on screen the row is the sidebar's own: a phone's is a page's header (voltMobileWorkbench.css).
		this.filesSidebar.layout(entry.sessionId, width, height, row?.offsetHeight || (isVoltCompact() ? 48 : 35), fills);
		return width;
	}

	private setAreaBounds(left: number, top: number, width: number, height: number): void {
		this.area.style.left = `${Math.round(left)}px`;
		this.area.style.top = `${Math.round(top)}px`;
		this.area.style.width = `${Math.round(width)}px`;
		this.area.style.height = `${Math.round(height)}px`;
		this.area.classList.remove('hidden');
	}

	/**
	 * The files toggle, Move and Arrange and Close Right Panel sit at the end of the tools' first tab row.
	 * A phone has no Move and Arrange: its tools have no side to move to and nothing to sit beside. As a
	 * page over the chat they have no Close Right Panel either: Back leaves the page.
	 */
	private mountTitleButtons(entry: IToolsPart): void {
		const actions = entry.element.querySelector('.editor-group-container.active > .title .editor-actions')
			?? entry.element.querySelector('.editor-group-container > .title .editor-actions');
		if (!isHTMLElement(actions)) {
			return;
		}
		const toggle = this.filesSidebar.toggleButton;
		toggle.style.display = isPseudoToolsSession(this.sessionId) ? 'none' : '';
		const phone = isVoltCompact();
		const row: HTMLButtonElement[] = [this.emptyAddButton, toggle];
		if (phone) {
			this.layoutMenu.clear();
			this.fullscreenButton.remove();
		} else {
			row.push(this.fullscreenButton);
		}
		if (phone && this.toolsOverChat()) {
			this.closePanelButton.remove();
		} else {
			row.push(this.closePanelButton);
		}
		// The buttons after the empty area's + follow one another, in this order.
		if (row.some((button, index) => button.parentElement !== actions || (index > 1 && row[index - 1].nextSibling !== button))) {
			actions.append(...row);
		}
		this.scheduleOpenToolsButton(entry);
	}

	/** Tab widths land on the next frame, so the button is placed again after that layout. */
	private scheduleOpenToolsButton(entry: IToolsPart): void {
		this.placeOpenToolsButton(entry);
		if (this.openToolsButtonFrame !== undefined) {
			return;
		}
		const win = getWindow(this.container);
		this.openToolsButtonFrame = win.requestAnimationFrame(() => {
			this.openToolsButtonFrame = win.requestAnimationFrame(() => {
				this.openToolsButtonFrame = undefined;
				if (!this.disposed) {
					this.placeOpenToolsButton(entry);
				}
			});
		});
	}

	/** The editor toolbar rebuilds its buttons after layout. Watch the tab row so the + is measured again. */
	private watchOpenToolsBar(entry: IToolsPart, bar: HTMLElement): void {
		if (bar.dataset.voltOpenToolsWatch === '1') {
			return;
		}
		bar.dataset.voltOpenToolsWatch = '1';
		let frame = 0;
		let again = false;
		const win = getWindow(bar);
		const run = () => {
			frame = 0;
			this.placeOpenToolsButton(entry);
			if (again) {
				again = false;
				frame = win.requestAnimationFrame(run);
			}
		};
		const observer = new MutationObserver(() => {
			if (frame) {
				again = true;
				return;
			}
			frame = win.requestAnimationFrame(run);
		});
		observer.observe(bar, { childList: true, subtree: true });
		entry.store.add(toDisposable(() => {
			observer.disconnect();
			if (frame) {
				win.cancelAnimationFrame(frame);
			}
		}));
	}

	/**
	 * Open in Tools sits just after the last tab. Once the tabs fill the row, the tab strip gives up the
	 * button's width at its right end and the + sits there, so it never covers a tab's close button.
	 */
	private placeOpenToolsButton(entry: IToolsPart): void {
		for (const bar of entry.element.querySelectorAll<HTMLElement>('.editor-group-container > .title > .tabs-and-actions-container')) {
			this.watchOpenToolsBar(entry, bar);
			const scroller = bar.querySelector(':scope > .monaco-scrollable-element');
			const tabs = scroller?.querySelector(':scope > .tabs-container');
			const add = bar.querySelector('.editor-actions .action-item:has(.codicon-add)');
			if (!isHTMLElement(scroller) || !isHTMLElement(tabs) || !isHTMLElement(add)) {
				continue;
			}
			if (tabs.dataset.voltOpenTools !== '1') {
				tabs.dataset.voltOpenTools = '1';
				tabs.addEventListener('scroll', () => entry.holder?.placeOpenToolsButton(entry));
			}
			const tabNodes = tabs.querySelectorAll<HTMLElement>(':scope > .tab');
			const last = tabNodes.item(tabNodes.length - 1);
			const reserved = Number.parseFloat(scroller.style.marginRight) || 0;
			if (!isHTMLElement(last)) {
				delete bar.dataset.voltOpenToolsReady;
				this.reserveOpenToolsSpace(entry, bar, scroller, reserved, 0);
				continue;
			}
			const button = add.getBoundingClientRect().width || 28;
			const barLeft = bar.getBoundingClientRect().left;
			// A small gap so the + does not sit flush against the last tab.
			const tabGap = 5;
			// Measured against the strip's full width, so reserving the space does not change the answer.
			const overflowing = tabs.scrollWidth + tabGap + button > scroller.clientWidth + reserved + 1;
			const edge = overflowing
				? scroller.getBoundingClientRect().right + reserved - button
				: last.getBoundingClientRect().right + tabGap;
			bar.style.setProperty('--volt-open-tools-x', `${Math.max(0, Math.round(edge - barLeft))}px`);
			bar.dataset.voltOpenToolsReady = '1';
			this.reserveOpenToolsSpace(entry, bar, scroller, reserved, overflowing ? Math.ceil(button) : 0);
		}
	}

	/**
	 * Narrows the tab strip by the + button's width. The tab control measures the strip only when it
	 * lays out, so the group lays out again; it then scrolls the active tab clear of the button.
	 */
	private reserveOpenToolsSpace(entry: IToolsPart, bar: HTMLElement, scroller: HTMLElement, current: number, width: number): void {
		if (current === width) {
			return;
		}
		scroller.style.marginRight = width ? `${width}px` : '';
		const container = bar.closest('.editor-group-container');
		entry.part.groups.find(group => group.element === container)?.relayout();
	}

	//#region Floating and full screen

	/** Switches how the tools are drawn. Each browser tab in the area hears about it (toolbar, composer dock). */
	setPresentation(mode: BrowserPresentation, sync = true): void {
		if (mode !== 'split' && (this.nested() || !this.sessionId)) {
			return;
		}
		if (this.presentation !== mode) {
			this.setFloatMinimized(false);
			this.presentation = mode;
			this.area.classList.toggle('floating', mode === 'floating');
			this.area.classList.toggle('fullscreen', mode === 'fullscreen');
			this.area.classList.remove('show-float-bar');
			if (mode !== 'split') {
				this.toolsHidden = false;
				this.addMenu.hide();
			}
			if (mode === 'floating') {
				this.focusPreview();
			}
			this.syncFullscreenButton();
			for (const view of this.area.querySelectorAll('.volt-browser-view')) {
				view.dispatchEvent(new CustomEvent(BROWSER_PRESENTATION_EVENT, { detail: { mode } }));
			}
			this.announceVisibility();
		}
		if (sync) {
			this.syncOpen();
		}
	}

	toggleFullscreen(): boolean {
		if (this.disposed || this.nested() || !this.isOnScreen() || !this.hasTools()) {
			return false;
		}
		// A phone's tools are a page already: only leaving Fill is left, for a window that was narrowed while filled.
		if (isVoltCompact() && this.presentation !== 'fullscreen') {
			return false;
		}
		this.setPresentation(this.presentation === 'fullscreen' ? 'split' : 'fullscreen');
		return true;
	}

	private syncFullscreenButton(): void {
		const on = this.presentation === 'fullscreen';
		const label = localize('voltAgent.tools.layout', "Move and Arrange");
		this.fullscreenButton.setAttribute('aria-label', label);
		setAgentTooltip(this.fullscreenButton, label);
		this.fullscreenButton.replaceChildren(createExpandIcon(this.fullscreenButton.ownerDocument, on));
	}

	/** The expand button's menu: which side of the chat the panel sits on, fill the window or share it, or a window of its own. */
	private showLayoutMenu(): void {
		if (this.disposed || this.nested() || isVoltCompact()) {
			return;
		}
		this.layoutMenu.value = showAgentToolsLayoutMenu(this.contextViewService, {
			anchor: this.fullscreenButton,
			dock: this.dock,
			arrange: this.presentation === 'fullscreen' ? 'fill' : 'arrange',
			canOpenInWindow: !!this.shown?.part.activeGroup.activeEditor,
			onDock: dock => this.applyLayout({ kind: 'dock', dock }),
			onArrange: arrange => this.applyLayout({ kind: 'arrange', arrange }),
			onOpenInWindow: () => this.applyLayout({ kind: 'window' }),
			keybindingFor: commandId => this.instantiationService.invokeFunction(accessor => accessor.get(IKeybindingService).lookupKeybinding(commandId)?.getLabel() ?? undefined),
		});
	}

	/** A layout menu choice, from the menu or its shortcut. False when this chat's panel can't take it (not on screen, nothing open to fill or move out). */
	applyLayout(pick: AgentToolsLayoutPick): boolean {
		if (this.disposed || this.nested() || !this.isOnScreen()) {
			return false;
		}
		// A phone shows the tools as a full page: no side to move them to, no window to fill beyond it and no
		// second window. Only leaving Fill is left, for a window that was narrowed while filled.
		if (isVoltCompact() && !(pick.kind === 'arrange' && pick.arrange === 'arrange' && this.presentation === 'fullscreen')) {
			return false;
		}
		switch (pick.kind) {
			case 'dock':
				setToolsDock(this.storageService, pick.dock);
				this.setPresentation('split');
				return true;
			case 'arrange':
				if (pick.arrange === 'fill' && !this.hasTools()) {
					return false;
				}
				this.setPresentation(pick.arrange === 'fill' ? 'fullscreen' : 'split');
				return true;
			case 'window':
				if (!this.shown?.part.activeGroup.activeEditor) {
					return false;
				}
				void this.openActiveInNewWindow();
				return true;
		}
	}

	/** Brings a browser tab to the front of the area, for floating (only a preview floats). */
	private focusPreview(): void {
		const part = this.shown?.part;
		if (!part || part.activeGroup.activeEditor instanceof VoltBrowserEditorInput) {
			return;
		}
		for (const group of [part.activeGroup, ...part.groups]) {
			const browser = group.editors.find(editor => editor instanceof VoltBrowserEditorInput);
			if (browser) {
				void group.openEditor(browser, { preserveFocus: true });
				return;
			}
		}
	}

	/** Across the whole window, over the agents sidebar and the chat; the chat's tab leads the tab row. */
	private placeFullscreen(entry: IToolsPart): void {
		const root = this.layoutService.mainContainer.getBoundingClientRect();
		const titlebar = this.titlebarAbove();
		const top = titlebar ? titlebar.getBoundingClientRect().top : root.top;
		this.releaseTitlebar();
		this.setDockClass(undefined);
		this.setAreaBounds(root.left, top, root.width, root.bottom - top);
		this.mountTitleButtons(entry);
		const chat = this.sessionId ? this.editorService.editors.find(editor => editor instanceof AgentEditorInput && editor.sessionId === this.sessionId) : undefined;
		this.leadTitle.textContent = limitTabLabel(chat?.getName() || localize('voltAgent.chat', "Agent"));
		this.partsHost.style.removeProperty('top');
		this.partsHost.style.left = '0px';
		// The tab row starts after the traffic lights and the chat's tab.
		const lead = Math.ceil(this.lead.getBoundingClientRect().width);
		this.area.style.setProperty('--volt-tools-lead', `${lead}px`);
		this.markLeadingGroup(entry);
		this.announceVisibility();
		const height = Math.round(root.bottom - top);
		const partWidth = Math.round(root.width) - this.layoutFilesSidebar(entry, Math.round(root.width), height);
		entry.part.layout(partWidth, height, 0, 0);
	}

	/** Whether the tools cover the chat instead of sharing the row with it (see {@link TOOLS_OVER_CHAT_MAX_WIDTH}). */
	private toolsOverChat(): boolean {
		if (!isWeb || this.nested()) {
			return false;
		}
		const width = this.layoutService.mainContainer.clientWidth;
		return width > 0 && width < TOOLS_OVER_CHAT_MAX_WIDTH;
	}

	/** Over the whole chat below the title bar, which keeps the toggles that close the tools. */
	private placeOverChat(entry: IToolsPart): void {
		const root = this.layoutService.mainContainer.getBoundingClientRect();
		const box = this.container.getBoundingClientRect();
		this.releaseTitlebar();
		this.setDockClass(undefined);
		this.area.classList.add('over-chat');
		// Clear of the safe areas and the phone's bottom navigation, as the grid is.
		const insets = getVoltLayoutInsets();
		const height = Math.max(0, Math.round(root.bottom - insets.bottom - box.top));
		this.setAreaBounds(root.left + insets.left, box.top, root.width - insets.left - insets.right, height);
		this.mountTitleButtons(entry);
		this.partsHost.style.removeProperty('top');
		this.partsHost.style.left = '0px';
		// The top-left group's tab row makes room for a phone's Back (voltMobileWorkbench.css).
		this.markLeadingGroup(entry);
		this.announceVisibility();
		const width = Math.round(root.width - insets.left - insets.right);
		const partWidth = width - this.layoutFilesSidebar(entry, width, height);
		if (partWidth > 0 && height > 0) {
			entry.part.layout(partWidth, height, 0, 0);
		}
	}

	/** Only the top-left group's tab row makes room for the lead; split groups keep theirs. */
	private markLeadingGroup(entry: IToolsPart): void {
		const box = entry.element.getBoundingClientRect();
		for (const title of entry.element.querySelectorAll<HTMLElement>('.editor-group-container > .title')) {
			const container = title.parentElement;
			const rect = container?.getBoundingClientRect();
			const leading = !!rect && Math.abs(rect.left - box.left) < 2 && Math.abs(rect.top - box.top) < 2;
			container?.classList.toggle('volt-tools-leading-group', leading);
		}
	}

	/** A preview over the chat's bottom-right corner, without its tab row or address bar. */
	private placeFloating(entry: IToolsPart): void {
		const box = this.container.getBoundingClientRect();
		this.releaseTitlebar();
		this.setDockClass(undefined);
		const rect = this.floatBounds(box);
		this.setAreaBounds(rect.left, rect.top, rect.width, rect.height);
		// The tab row is slid out of view above the preview's top edge.
		const title = entry.element.querySelector<HTMLElement>('.editor-group-container.active > .title') ?? entry.element.querySelector<HTMLElement>('.editor-group-container > .title');
		const titleHeight = title?.offsetHeight ?? 35;
		this.partsHost.style.top = `${-titleHeight}px`;
		this.partsHost.style.left = '0px';
		this.layoutFilesSidebar(entry, 0, 0);
		this.announceVisibility();
		entry.part.layout(Math.round(rect.width), Math.round(rect.height + titleHeight), 0, 0);
	}

	private floatBounds(box: DOMRect): { left: number; top: number; width: number; height: number } {
		// A phone: a sheet across the bottom of the chat (voltMobileWorkbench.css rounds its top), not a corner card.
		if (isVoltCompact()) {
			const height = Math.round(Math.max(FLOAT_MIN_HEIGHT, Math.min(box.height * 0.5, box.width * 0.9)));
			return { left: box.left, top: box.bottom - height, width: box.width, height };
		}
		const maxWidth = Math.max(FLOAT_MIN_WIDTH, box.width - FLOAT_MARGIN * 2);
		const maxHeight = Math.max(FLOAT_MIN_HEIGHT, box.height - FLOAT_MARGIN * 2);
		const rect = floatRect ?? this.defaultFloatRect(box);
		const width = Math.min(maxWidth, Math.max(FLOAT_MIN_WIDTH, rect.width));
		const height = Math.min(maxHeight, Math.max(FLOAT_MIN_HEIGHT, rect.height));
		const right = Math.min(Math.max(FLOAT_MARGIN, rect.right), Math.max(FLOAT_MARGIN, box.width - width - FLOAT_MARGIN));
		const bottom = Math.min(Math.max(FLOAT_MARGIN, rect.bottom), Math.max(FLOAT_MARGIN, box.height - height - FLOAT_MARGIN));
		return { left: box.right - right - width, top: box.bottom - bottom - height, width, height };
	}

	/**
	 * Until the preview is moved: in the room beside the chat column, under the side toolbar, when it
	 * fits there; otherwise in the corner, above the composer's cards and chips.
	 * The page shows at a desktop width scaled down (browserEditor.ts), so the preview is a 16:10 screen.
	 */
	private defaultFloatRect(box: DOMRect): IFloatRect {
		const composer = this.chat.querySelector<HTMLElement>(':scope > .volt-agent-composer');
		if (composer) {
			this.observeComposer(composer);
		}
		const column = composer?.getBoundingClientRect();
		const side = column && column.width > 0 ? Math.floor(box.right - column.right - FLOAT_MARGIN * 2) : 0;
		if (side >= FLOAT_MIN_WIDTH) {
			const width = Math.min(FLOAT_WIDTH, side);
			const height = Math.round(width * 0.625);
			const toolbar = this.sideToolbar();
			const top = toolbar ? Math.round(toolbar.getBoundingClientRect().bottom - box.top + FLOAT_MARGIN) : FLOAT_MARGIN;
			const bottom = Math.round(box.height - top - height);
			if (bottom >= FLOAT_MARGIN) {
				return { right: FLOAT_MARGIN, bottom, width, height };
			}
		}
		const width = Math.min(FLOAT_WIDTH, Math.max(FLOAT_MIN_WIDTH, box.width - FLOAT_MARGIN * 2));
		return { right: FLOAT_MARGIN, bottom: this.composerClearance(box, width), width, height: Math.round(width * 0.625) };
	}

	/** The chat's side toolbar (multitasks, open tabs, pull requests) while it shows beside the chat. */
	private sideToolbar(): HTMLElement | undefined {
		const toolbar = this.container.querySelector<HTMLElement>('.volt-agent-quick-open-actions');
		if (!toolbar || !this.container.classList.contains('has-quick-open') || this.container.classList.contains('quick-open-user-hidden')) {
			return undefined;
		}
		const rect = toolbar.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0 ? toolbar : undefined;
	}

	/** Until the preview is moved it sits in the corner, above the composer's cards and chips when it would cover them. */
	private composerClearance(box: DOMRect, width: number): number {
		const composer = this.chat.querySelector<HTMLElement>(':scope > .volt-agent-composer');
		if (!composer) {
			return FLOAT_MARGIN;
		}
		this.observeComposer(composer);
		// The chips row and the Tasks card hang above the composer's own top edge; popups don't count.
		let top = Infinity;
		let right = -Infinity;
		for (const child of composer.children) {
			const rect = child.getBoundingClientRect();
			const position = getWindow(composer).getComputedStyle(child).position;
			if (rect.width > 0 && rect.height > 0 && position !== 'absolute' && position !== 'fixed') {
				top = Math.min(top, rect.top);
				right = Math.max(right, rect.right);
			}
		}
		if (right <= box.right - FLOAT_MARGIN - width) {
			return FLOAT_MARGIN;
		}
		return Math.max(FLOAT_MARGIN, Math.round(box.bottom - top + FLOAT_MARGIN));
	}

	/** The composer grows with the prompt and gains cards and chips; a preview resting above it moves with them. */
	private observeComposer(composer: HTMLElement): void {
		if (this.observedComposer === composer) {
			return;
		}
		this.observedComposer = composer;
		if (!this.composerObserver) {
			const observer = this.composerObserver = new (getWindow(composer).ResizeObserver)(() => {
				if (this.presentation === 'floating' && !floatRect && !this.floatDrag) {
					this.place();
				}
			});
			this._register(toDisposable(() => observer.disconnect()));
		}
		this.composerObserver.disconnect();
		for (const element of [composer, ...composer.children]) {
			this.composerObserver.observe(element);
		}
		// The side toolbar grows and shrinks with its lists; a preview under it moves with it.
		const toolbar = this.container.querySelector<HTMLElement>('.volt-agent-quick-open-actions');
		if (toolbar) {
			this.composerObserver.observe(toolbar);
		}
	}

	/**
	 * The floating preview's own chrome: edges that resize it (the top edge moves it), and a small
	 * bar of actions that appears when the pointer nears an edge.
	 */
	/** Floating: Move to Side Panel, Open in Separate Window and Close, shown when the pointer nears an edge. */
	private createFloatChrome(): void {
		const bar = append(this.area, $('.volt-agent-float-bar'));
		const action = (icon: HTMLElement | SVGElement, label: string, run: () => void) => {
			const button = append(bar, $('button.volt-agent-float-action')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('aria-label', label);
			setAgentTooltip(button, label);
			button.appendChild(icon);
			this._register(addDisposableListener(button, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				run();
			}));
		};
		action(renderIcon(Codicon.chromeMinimize), localize('voltAgent.float.minimize', "Minimize Floating Preview"), () => this.setFloatMinimized(true));
		action(createPanelRightIcon(bar.ownerDocument), localize('voltAgent.float.dock', "Move to Side Panel"), () => this.setPresentation('split'));
		action(createPopOutIcon(bar.ownerDocument), localize('voltAgent.float.window', "Open in Separate Window"), () => void this.popOutPreview());
		action(renderIcon(Codicon.close), localize('voltAgent.float.close', "Close Floating Preview"), () => {
			this.toolsHidden = true;
			this.setPresentation('split');
		});
		const reveal = () => {
			getWindow(this.area).clearTimeout(this.floatBarTimer);
			this.area.classList.add('show-float-bar');
		};
		const conceal = () => {
			const win = getWindow(this.area);
			win.clearTimeout(this.floatBarTimer);
			this.floatBarTimer = win.setTimeout(() => this.area.classList.remove('show-float-bar'), 900);
		};
		this._register(addDisposableListener(bar, 'pointerenter', reveal));
		this._register(addDisposableListener(bar, 'pointerleave', conceal));
		// Anywhere over the floating preview, as over the mini device (the page's webview takes the pointer, so CSS :hover alone can miss it).
		this._register(addDisposableListener(this.area, 'pointerenter', () => this.presentation === 'floating' && reveal()));
		this._register(addDisposableListener(this.area, 'pointerleave', () => this.presentation === 'floating' && conceal()));
		for (const edge of ['move', 'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
			const handle = append(this.area, $(`.volt-agent-float-edge.${edge}`));
			this._register(addDisposableListener(handle, 'pointerenter', reveal));
			this._register(addDisposableListener(handle, 'pointerleave', conceal));
			this._register(addDisposableListener(handle, 'pointerdown', e => this.beginFloatDrag(e, edge)));
		}
		this._register(toDisposable(() => getWindow(this.area).clearTimeout(this.floatBarTimer)));
		this._register(toDisposable(() => this.floatPill?.remove()));
	}

	/**
	 * Minimized: the floating preview hides (its page stays loaded, only invisible) and a chip takes
	 * its bottom-right corner; a click on the chip brings the preview back where it was.
	 */
	private setFloatMinimized(minimized: boolean): void {
		minimized = minimized && this.presentation === 'floating';
		if (this.floatMinimized === minimized) {
			return;
		}
		this.floatMinimized = minimized;
		this.area.classList.toggle('float-minimized', minimized);
		if (!minimized) {
			this.floatPill?.classList.add('hidden');
			return;
		}
		if (!this.floatPill) {
			const pill = $('button.volt-agent-float-pill.hidden') as HTMLButtonElement;
			pill.type = 'button';
			pill.appendChild(renderIcon(Codicon.globe));
			append(pill, $('span.label')).textContent = localize('voltAgent.float.pill', "Preview");
			pill.setAttribute('aria-label', localize('voltAgent.float.restore', "Show Floating Preview"));
			this._register(addDisposableListener(pill, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				this.setFloatMinimized(false);
			}));
			this.floatPill = pill;
		}
		const pill = this.floatPill;
		if (pill.parentElement !== this.area.parentElement) {
			this.area.parentElement?.appendChild(pill);
		}
		// At the preview's bottom-right corner, where it was.
		pill.style.left = `${this.area.offsetLeft + this.area.offsetWidth}px`;
		pill.style.top = `${this.area.offsetTop + this.area.offsetHeight}px`;
		pill.classList.remove('hidden');
	}

	private beginFloatDrag(event: PointerEvent, kind: string): void {
		if (this.presentation !== 'floating' || event.button !== 0) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		const handle = event.currentTarget as HTMLElement;
		handle.setPointerCapture(event.pointerId);
		const box = this.container.getBoundingClientRect();
		const current = this.floatBounds(box);
		this.floatDrag = {
			kind,
			startX: event.clientX,
			startY: event.clientY,
			start: { right: box.right - current.left - current.width, bottom: box.bottom - current.top - current.height, width: current.width, height: current.height },
		};
		// The page would take the pointer as it passes over it.
		this.area.classList.add('float-dragging');
		const store = new DisposableStore();
		const move = (e: PointerEvent) => {
			const drag = this.floatDrag;
			if (!drag) {
				return;
			}
			const dx = e.clientX - drag.startX;
			const dy = e.clientY - drag.startY;
			let { right, bottom, width, height } = drag.start;
			if (drag.kind === 'move') {
				right -= dx;
				bottom -= dy;
			} else {
				if (drag.kind.includes('e')) {
					width += dx;
					right -= dx;
				}
				if (drag.kind.includes('w')) {
					width -= dx;
				}
				if (drag.kind.includes('s')) {
					height += dy;
					bottom -= dy;
				}
				if (drag.kind.includes('n')) {
					height -= dy;
				}
				// Past the minimum the opposite edge stays put.
				if (width < FLOAT_MIN_WIDTH) {
					if (drag.kind.includes('e')) {
						right -= FLOAT_MIN_WIDTH - width;
					}
					width = FLOAT_MIN_WIDTH;
				}
				if (height < FLOAT_MIN_HEIGHT) {
					if (drag.kind.includes('s')) {
						bottom -= FLOAT_MIN_HEIGHT - height;
					}
					height = FLOAT_MIN_HEIGHT;
				}
			}
			floatRect = { right, bottom, width, height };
			this.place();
		};
		const end = () => {
			store.dispose();
			this.floatDrag = undefined;
			this.area.classList.remove('float-dragging');
			// Keep what was clamped, so the next drag starts from what is on screen.
			const settled = this.floatBounds(this.container.getBoundingClientRect());
			const now = this.container.getBoundingClientRect();
			floatRect = { right: now.right - settled.left - settled.width, bottom: now.bottom - settled.top - settled.height, width: settled.width, height: settled.height };
		};
		store.add(addDisposableListener(handle, 'pointermove', move));
		store.add(addDisposableListener(handle, 'pointerup', end));
		store.add(addDisposableListener(handle, 'pointercancel', end));
		store.add(addDisposableListener(handle, 'lostpointercapture', end));
	}

	/** Moves the preview into a window of its own. The page reloads once there. */
	private async popOutPreview(): Promise<void> {
		if (this.shown?.part.activeGroup.activeEditor instanceof VoltBrowserEditorInput) {
			await this.openActiveInNewWindow();
		}
	}

	/** Moves the tab in front into a window of its own; the panel closes with its last tab. */
	private async openActiveInNewWindow(): Promise<void> {
		const group = this.shown?.part.activeGroup;
		const editor = group?.activeEditor;
		if (!group || !editor) {
			return;
		}
		this.setPresentation('split', false);
		const target = await this.editorGroupsService.createAuxiliaryEditorPart();
		const part = this.shown?.part;
		// Across windows the move lands later (a terminal reattaches first); the panel closes once its last tab has left.
		const left = group.contains(editor) ? Event.toPromise(Event.filter(group.onDidCloseEditor, e => e.editor === editor)) : Promise.resolve();
		group.moveEditor(editor, target.activeGroup);
		await Promise.race([left, timeout(2000)]);
		if (this.disposed || this.shown?.part !== part) {
			return;
		}
		if (part?.groups.every(candidate => candidate.isEmpty)) {
			this.closeTabs();
			return;
		}
		this.syncOpen();
	}

	//#endregion

	/** The primary title bar in agent layout. The right panel's tab row sits in that bar. */
	private titlebarAbove(): HTMLElement | undefined {
		// A chat hosted inside another chat's tools keeps its own tabs in that panel.
		if (this.nested()) {
			return undefined;
		}
		const titlebar = this.container.closest('.monaco-workbench.volt-layout-agent')?.querySelector('.part.titlebar > .titlebar-container');
		return isHTMLElement(titlebar) ? titlebar : undefined;
	}

	/** The title bar's own controls end at the split line; the tools area takes the rest of the row. */
	private claimTitlebar(titlebar: HTMLElement, toolsWidth: number): void {
		if (titlebarOwner && titlebarOwner !== this) {
			titlebarOwner.releaseTitlebar();
		}
		titlebarOwner = this;
		if (this.titlebar !== titlebar) {
			this.releaseTitlebar();
			this.titlebar = titlebar;
			titlebarOwner = this;
			titlebar.classList.add('has-agent-tools');
			const observer = new ResizeObserver(() => this.place());
			observer.observe(titlebar);
			this.titlebarWatch.value = toDisposable(() => observer.disconnect());
		}
		titlebar.style.paddingRight = `${toolsWidth}px`;
		this.area.classList.add('in-titlebar');
	}

	private releaseTitlebar(): void {
		if (titlebarOwner === this) {
			titlebarOwner = undefined;
		}
		this.area.classList.remove('in-titlebar');
		const titlebar = this.titlebar;
		if (!titlebar) {
			return;
		}
		this.titlebar = undefined;
		this.titlebarWatch.clear();
		titlebar.classList.remove('has-agent-tools');
		titlebar.style.paddingRight = '';
	}

	/**
	 * On macOS the title bar row only delivers mouse-down to the page, never the click.
	 * The primary title bar clicks its own controls on mouse-down; the tools' tab row
	 * sits in that row too, so its tab close buttons and title actions get the same fix.
	 */
	private installTitlebarClickFix(): void {
		let suppressClick = false;
		this._register(addDisposableListener(this.area, 'mousedown', e => {
			this.lastPointerTarget = isHTMLElement(e.target) ? e.target : undefined;
			if (e.button !== 0 || !this.area.classList.contains('in-titlebar') || !isHTMLElement(e.target)) {
				return;
			}
			const band = this.titlebar?.getBoundingClientRect().height ?? 0;
			if (e.clientY - this.area.getBoundingClientRect().top > band) {
				return;
			}
			const item = e.target.closest('.action-item');
			if (!isHTMLElement(item) || item.classList.contains('disabled') || !this.area.contains(item)) {
				return;
			}
			suppressClick = true;
			item.click();
		}, true));
		this._register(addDisposableListener(this.area, 'click', e => {
			if (!suppressClick) {
				return;
			}
			suppressClick = false;
			e.preventDefault();
			e.stopPropagation();
		}, true));
	}

	//#endregion

	//#region Opening tools

	private async openInTools(input: EditorInput, preserveFocus: boolean): Promise<IEditorPane | undefined> {
		return this.toolsGroup()?.openEditor(input, { pinned: true, preserveFocus });
	}

	private async openFileInTools(resource: URI, reveal: IAgentFileReveal | undefined, preserveFocus: boolean): Promise<void> {
		const group = this.toolsGroup();
		if (!group) {
			return;
		}
		const selection = reveal
			? { startLineNumber: reveal.startLine, startColumn: 1, endLineNumber: reveal.endLine ?? reveal.startLine, endColumn: 1 }
			: undefined;
		// A line reference means the text: Markdown otherwise opens as its preview.
		const override = selection ? DEFAULT_EDITOR_ASSOCIATION.id : undefined;
		await this.editorService.openEditor({ resource, options: { pinned: true, preserveFocus, selection, override } }, group);
	}

	/**
	 * Opens a new terminal in the chat's Terminals tab (made on first use), in front of the others.
	 * With `reuseExisting`, a terminal of the user's already in the tools is used instead.
	 */
	private async openTerminalInTools(cwd?: string, reuseExisting = false): Promise<ITerminalInstance | undefined> {
		if (!this.toolsGroup()) {
			return undefined;
		}
		if (reuseExisting) {
			const existing = this.userTerminalInTools();
			if (existing) {
				await this.showTerminalInTools(existing, true);
				return existing;
			}
		}
		const instance = await this.createToolsTerminal(cwd ?? this.executionRoot()?.fsPath);
		await this.showTerminalInTools(instance, false);
		return instance;
	}

	/**
	 * Brings a terminal forward: in its own tab when it has one (the user dragged it out of the
	 * list), else in the chat's Terminals tab, which it joins. Its process is untouched.
	 */
	private async showTerminalInTools(instance: ITerminalInstance, preserveFocus: boolean): Promise<void> {
		if (instance.isDisposed) {
			return;
		}
		const own = this.terminalTabOf(instance);
		if (own) {
			await own.group.openEditor(own.editor, { pinned: true, preserveFocus });
		} else {
			const existing = this.terminalsTab();
			// The right panel opens with it: after Close Right Panel the Terminals tab is still there, hidden,
			// and opening it in its group alone would leave the panel shut (the terminals chip's click).
			const tools = this.toolsGroup();
			const group = existing?.group ?? tools;
			if (!group) {
				return;
			}
			const tab = existing?.editor ?? this.instantiationService.createInstance(AgentTerminalsEditorInput);
			tab.add(instance, true);
			await group.openEditor(tab, { pinned: true, preserveFocus });
			if (!existing) {
				this.listAgentTerminals();
			}
		}
		this.syncOpen();
		if (!preserveFocus) {
			await instance.focusWhenReady(true);
		}
	}

	/** The chat's Terminals tab, where it is in the tools on screen. */
	private terminalsTab(): { group: IEditorGroup; editor: AgentTerminalsEditorInput } | undefined {
		for (const group of this.shown?.part.groups ?? []) {
			const editor = group.editors.find((candidate): candidate is AgentTerminalsEditorInput => candidate instanceof AgentTerminalsEditorInput && !candidate.isDisposed());
			if (editor) {
				return { group, editor };
			}
		}
		return undefined;
	}

	/** The tab a terminal has to itself, in any editor area. */
	private terminalTabOf(instance: ITerminalInstance): { group: IEditorGroup; editor: TerminalEditorInput } | undefined {
		for (const group of this.editorGroupsService.groups) {
			const editor = group.editors.find((candidate): candidate is TerminalEditorInput => candidate instanceof TerminalEditorInput && candidate.terminalInstance === instance);
			if (editor) {
				return { group, editor };
			}
		}
		return undefined;
	}

	/** Lists the agent's running terminals in the Terminals tab, behind the one in front. */
	private listAgentTerminals(): void {
		const tab = this.terminalsTab()?.editor;
		const sessionId = this.sessionId;
		if (!tab || !sessionId) {
			return;
		}
		for (const info of this.agentTerminals.list(this.runtime.chatFor(sessionId))) {
			const instance = info.kind === 'terminal' && isTerminalLive(info.status) ? this.agentTerminals.instanceOf(info.id) : undefined;
			if (instance && !tab.instances.includes(instance) && !this.terminalTabOf(instance)) {
				tab.add(instance, false);
			}
		}
	}

	/**
	 * A terminal of the user's in this chat's tools, to run a command in: the Terminals tab's front
	 * one first. The agent's terminals, finished ones, and the panel's are left alone.
	 */
	private userTerminalInTools(): ITerminalInstance | undefined {
		const usable = (instance: ITerminalInstance | undefined): instance is ITerminalInstance =>
			!!instance && !instance.isDisposed && instance.exitCode === undefined && !isAgentTerminal(instance);
		const tab = this.terminalsTab()?.editor;
		const grouped = [tab?.activeInstance, ...(tab?.instances ?? [])].find(usable);
		if (grouped) {
			return grouped;
		}
		const part = this.shown?.part;
		for (const group of part ? [part.activeGroup, ...part.groups.filter(candidate => candidate !== part.activeGroup)] : []) {
			for (const editor of group.editors) {
				if (editor instanceof TerminalEditorInput && usable(editor.terminalInstance)) {
					return editor.terminalInstance;
				}
			}
		}
		return undefined;
	}

	/** Builds an editor terminal without showing it. The caller opens that editor in the tools group. */
	private createToolsTerminal(cwd: string | undefined): Promise<ITerminalInstance> {
		return this.instantiationService.invokeFunction(async accessor => {
			const profiles = accessor.get(ITerminalProfileService);
			const instances = accessor.get(ITerminalInstanceService);
			if (profiles.availableProfiles.length === 0) {
				await profiles.profilesReady;
			}
			let profile: ITerminalProfile | undefined;
			try {
				profile = profiles.getDefaultProfile();
			} catch {
				profile = undefined;
			}
			const launch = profile?.path
				? instances.convertProfileToShellLaunchConfig(profile, cwd)
				: { cwd };
			return instances.createInstance(launch, TerminalLocation.Editor);
		});
	}

	private async runCommandInTerminal(command: string): Promise<void> {
		const instance = await this.openTerminalInTools(undefined, true);
		if (!instance) {
			return;
		}
		await instance.focusWhenReady(true);
		await runWhenShellReady(instance, command, this.configurationService);
	}

	/** `float`: the agent opened it while the chat has no tools beside it, so it floats over the chat. */
	private async openBrowserInTools(url: string | undefined, title: string | undefined, reuse: boolean, preserveFocus: boolean, float = false): Promise<void> {
		const floating = float && !this.open && this.presentation === 'split' && !this.nested() && this.isOnScreen();
		if (floating) {
			// Before the tab opens, so the split never flashes open first.
			this.presentation = 'floating';
			this.area.classList.add('floating');
			this.syncFullscreenButton();
			this.openingFloat = true;
		}
		try {
			await this.openBrowserTab(url, title, reuse, preserveFocus);
		} finally {
			if (floating) {
				this.openingFloat = false;
				this.syncOpen();
			}
		}
	}

	private async openBrowserTab(url: string | undefined, title: string | undefined, reuse: boolean, preserveFocus: boolean): Promise<void> {
		const group = this.toolsGroup();
		if (!group) {
			return;
		}
		const page = normalizePageUrl(url) ?? DEFAULT_BROWSER_URL;
		if (reuse) {
			const existing = this.findInShown(editor => editor instanceof VoltBrowserEditorInput && editor.url === page);
			if (existing) {
				await existing.group.openEditor(existing.editor, { preserveFocus });
				return;
			}
		}
		const input = this.instantiationService.createInstance(VoltBrowserEditorInput, VoltBrowserEditorInput.getNewEditorUri());
		input.url = page;
		input.setTitle(title || browserTitle(page));
		await group.openEditor(input, { pinned: true, preserveFocus });
	}

	/** One scope of the chat's changes (Review) as a diff tab. Source Control itself is in the files sidebar. */
	private async openChangesInTools(preserveFocus: boolean, scope: AgentChangesScope, forSession?: string, reveal?: { readonly original: URI | undefined; readonly modified: URI | undefined }): Promise<void> {
		const sessionId = forSession ?? this.sessionId;
		const group = this.toolsGroup();
		if (group && sessionId) {
			await openAgentChangesDiff(this.instantiationService, group, sessionId, scope, preserveFocus, reveal);
		}
	}

	private findInShown(match: (editor: EditorInput) => boolean): { group: IEditorGroup; editor: EditorInput } | undefined {
		for (const group of this.shown?.part.groups ?? []) {
			const editor = group.editors.find(match);
			if (editor) {
				return { group, editor };
			}
		}
		return undefined;
	}

	/**
	 * Tools recorded on the chat instead of opened here: ones saved before the tools
	 * became an editor area, and browsers opened by commands and the agent. Each opens
	 * as a tab once, then leaves the record.
	 */
	private consumeSurfaces(sessionId: string): void {
		if (this.consuming || sessionId !== this.sessionId || this.nested() || this.disposed) {
			return;
		}
		const surfaces = this.pendingSurfaces(sessionId);
		if (!surfaces.length) {
			return;
		}
		this.consuming = true;
		try {
			for (const surface of surfaces) {
				this.openRecorded(sessionId, surface);
				this.workspace.closeSurface(sessionId, surface.id);
			}
		} finally {
			this.consuming = false;
		}
	}

	private openRecorded(sessionId: string, surface: IAgentSurface): void {
		switch (surface.kind) {
			case 'file':
				try {
					void this.openFileInTools(URI.parse(surface.resource), undefined, true);
				} catch {
					// A malformed saved resource is dropped with its record.
				}
				return;
			case 'terminal': {
				const live = typeof surface.terminalInstanceId === 'number' ? this.terminalService.getInstanceFromId(surface.terminalInstanceId) : undefined;
				const group = this.toolsGroup();
				if (live && group) {
					this.adoptTerminal(live, group);
				} else {
					void this.openTerminalInTools(surface.cwd);
				}
				return;
			}
			case 'browser':
				// Each record is its own tab; "Open Browser" twice means two browsers.
				void this.openBrowserInTools(surface.url, surface.title, false, true, !!surface.floating);
				return;
			case 'changes':
				this.showFilesSidebar('scm');
				return;
			case 'chat': {
				const input = this.instantiationService.createInstance(AgentEditorInput, AgentEditorInput.uriForSession(surface.sessionId));
				this.bindSideChatProject(sessionId, input.sessionId);
				void this.openInTools(input, true);
				return;
			}
			default: {
				const unknown: never = surface;
				return unknown;
			}
		}
	}

	/**
	 * A side chat opened in another chat's tools sends in that chat's project. Without this, Send
	 * makes a scratch folder (or runs with no folder) and the prompt never starts in the project.
	 */
	ensureSideChatProject(): void {
		const sessionId = this.sessionId;
		const owner = this.target();
		if (!sessionId || !owner || owner === this) {
			return;
		}
		const parentId = owner.currentSessionId;
		if (!parentId || parentId === sessionId || this.sessionContext.bindingFor(sessionId)) {
			return;
		}
		owner.bindSideChatProject(parentId, sessionId);
	}

	private bindSideChatProject(parentSessionId: string, chatSessionId: string): void {
		this.history.pinSessionParent(chatSessionId, parentSessionId);
		const parent = this.workspace.get(parentSessionId);
		let project = (parent?.projectId ? this.sessionContext.getProject(parent.projectId) : undefined) ?? this.sessionContext.activeProject;
		if (!project && parent?.root) {
			try {
				const root = URI.parse(parent.root);
				project = this.sessionContext.registerProject(root, basename(root));
			} catch {
				project = undefined;
			}
		}
		if (project) {
			attachSessionToProject(this.sessionContext, this.workspace, this.history, chatSessionId, project);
		}
	}

	//#endregion

	//#region + menu

	private addMenuHost(): IAgentSurfaceAddMenuHost {
		const host = this;
		return {
			get root() {
				return host.executionRoot();
			},
			get browserTabs() {
				const tabs: { id: string; title: string; url: string }[] = [];
				for (const group of host.shown?.part.groups ?? []) {
					for (const editor of group.editors) {
						if (editor instanceof VoltBrowserEditorInput) {
							tabs.push({ id: editor.resource.toString(), title: editor.getName(), url: editor.url });
						}
					}
				}
				return tabs;
			},
			runAction: id => host.runMenuAction(id),
			openFile: resource => host.openFile(resource),
			openBrowser: url => host.openBrowser(url, undefined, true),
			focusSurface: id => {
				const found = host.findInShown(editor => editor.resource?.toString() === id);
				if (found) {
					void found.group.openEditor(found.editor);
				}
			},
		};
	}

	/** Opens the + menu from the tools title action, under the + that was pressed. */
	showAddMenu(): boolean {
		const entry = this.shown;
		if (!entry || !this.open) {
			return false;
		}
		const pressed = this.lastPointerTarget?.closest('.action-item');
		let anchor = isHTMLElement(pressed) && this.area.contains(pressed) ? pressed : undefined;
		if (!anchor) {
			if (!entry.part.groups.some(group => group.id === this.editorGroupsService.activeGroup.id)) {
				return false;
			}
			const fallback = entry.element.querySelector('.editor-group-container.active .editor-actions .codicon-add')?.closest('.action-item');
			anchor = isHTMLElement(fallback) ? fallback : undefined;
		}
		if (!anchor) {
			return false;
		}
		if (this.addMenu.isVisible) {
			this.addMenu.hide();
		} else {
			this.addMenu.show(anchor);
		}
		this.lastPointerTarget = undefined;
		return true;
	}

	/** A + menu row from its Ctrl+Option shortcut: opens it in the right panel of the chat on screen. */
	runSurfaceShortcut(id: AgentSurfaceMenuActionId): boolean {
		if (this.disposed || this.nested() || !this.isOnScreen() || !this.sessionId) {
			return false;
		}
		this.runMenuAction(id);
		return true;
	}

	private runMenuAction(id: AgentSurfaceMenuActionId): void {
		switch (id) {
			case 'file':
				this.showFilesSidebar('explorer');
				return;
			case 'terminal':
				this.openTerminal();
				return;
			case 'browser':
				this.openBrowser();
				return;
			case 'device':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_DEVICE_PREVIEW_COMMAND_ID, undefined, this.sessionId));
				return;
			case 'changes':
				this.openChanges();
				return;
			case 'gitGraph':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_GIT_GRAPH_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'scratch':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_SCRATCH_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'notes':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_NOTES_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'canvas':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_CANVAS_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'automations':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_AUTOMATIONS_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'workflows':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_WORKFLOWS_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'http':
				void this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_HTTP_IN_TOOLS_COMMAND_ID, this.sessionId));
				return;
			case 'sideChat':
				void this.openSideChat();
				return;
			default: {
				const unknown: never = id;
				return unknown;
			}
		}
	}

	//#endregion

	private beginDrag(event: PointerEvent): void {
		if (!this.open) {
			return;
		}
		event.preventDefault();
		this.dragging = true;
		this.setSashState('active', true);
		const target = event.currentTarget;
		if (isHTMLElement(target)) {
			target.setPointerCapture(event.pointerId);
		}
		const targetWindow = getWindow(this.container);
		// With no tab open the tools are the files sidebar alone: the line is its edge and sizes it.
		const sizesSidebar = this.filesSidebarSplit().mode === 'fills';
		const move = (e: PointerEvent) => {
			const box = this.container.getBoundingClientRect();
			const chat = this.dock === 'left' ? box.right - e.clientX
				: this.dock === 'top' ? box.bottom - e.clientY
					: this.dock === 'bottom' ? e.clientY - box.top
						: e.clientX - box.left;
			if (sizesSidebar) {
				AgentFilesSidebar.setWidth(this.storageService, (this.container.clientWidth || 1) - SASH_WIDTH - chat, false);
				this.applySplit(this.ratio);
			} else {
				this.applySplitAt(chat);
			}
			this.place();
		};
		const up = () => {
			this.dragging = false;
			this.setSashState('active', false);
			targetWindow.removeEventListener('pointermove', move);
			targetWindow.removeEventListener('pointerup', up);
			if (sizesSidebar) {
				AgentFilesSidebar.setWidth(this.storageService, AgentFilesSidebar.preferredWidth(this.storageService), true);
				return;
			}
			const sessionId = this.sessionId;
			// A page's tools area keeps its split for the session only; the workspace records are per chat.
			if (sessionId && !isPseudoToolsSession(sessionId)) {
				this.workspace.setSplitRatio(sessionId, this.ratio);
			}
		};
		targetWindow.addEventListener('pointermove', move);
		targetWindow.addEventListener('pointerup', up);
	}

	/** Hovering or dragging either handle lights the whole split line. */
	private setSashState(state: 'hover' | 'active', on: boolean): void {
		this.sash.classList.toggle(state, on);
		this.grip.classList.toggle(state, on);
	}

	private teardown(): void {
		this.disposed = true;
		this.closePanelButton.remove();
		this.fullscreenButton.remove();
		this.emptyAddButton.remove();
		this.filesSidebar.hide();
		hosts.delete(this);
		this.syncOverChat(false);
		this.addMenu.hide();
		this.releaseTitlebar();
		// The areas outlive this view; another view showing the chat picks them up.
		this.hidePart();
		for (const entry of toolParts.values()) {
			if (entry.holder === this) {
				entry.holder = undefined;
			}
		}
		this.area.remove();
	}
}

registerAction2(class OpenAgentToolsAddMenuAction extends Action2 {
	constructor() {
		super({
			id: OPEN_TOOLS_ADD_MENU_ID,
			visibility: 'public',
			title: localize2('voltAgent.toolsAdd', "Open in Tools"),
			icon: Codicon.add,
			f1: false,
			menu: { id: MenuId.EditorTitle, group: 'navigation', order: -1000, when: AgentToolsPartContext },
		});
	}

	override run(_accessor: ServicesAccessor): void {
		for (const host of hosts) {
			if (host.showAddMenu()) {
				return;
			}
		}
	}
});

registerAction2(class ShowAgentFilesAction extends Action2 {
	constructor() {
		super({
			id: SHOW_AGENT_FILES_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.tools.showFiles', "Show Files in Tools"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
		});
	}

	override run(_accessor: ServicesAccessor): void {
		const host = [...hosts].find(candidate => candidate.canOpenTools());
		host?.showFilesSidebar('explorer');
	}
});

registerAction2(class ShowAgentSourceControlAction extends Action2 {
	constructor() {
		super({
			id: SHOW_AGENT_SCM_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.tools.showScm', "Show Source Control in Tools"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
		});
	}

	override run(_accessor: ServicesAccessor): void {
		const host = [...hosts].find(candidate => candidate.canOpenTools());
		host?.showFilesSidebar('scm');
	}
});

registerAction2(class ShowAgentRelatedChatsAction extends Action2 {
	constructor() {
		super({
			id: SHOW_AGENT_RELATED_CHATS_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.tools.showRelatedChats', "Show Related Chats in Tools"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
		});
	}

	override run(_accessor: ServicesAccessor): void {
		const host = [...hosts].find(candidate => candidate.canOpenTools());
		host?.toggleFilesSidebarView('chats');
	}
});

/** Opens the right sidebar on `view` beside the chat on screen; false when no chat can open tools (IDE layout). */
export function showAgentFilesSidebar(view: AgentFilesSidebarView): boolean {
	const host = [...hosts].find(candidate => candidate.canOpenTools());
	host?.showFilesSidebar(view);
	return !!host;
}

/** Closes the Explorer/Source Control sidebar beside the chat on screen (the phone's navigation leaving the tools). */
export function closeAgentFilesSidebar(): void {
	[...hosts].find(candidate => candidate.canOpenTools())?.closeFilesSidebar();
}

/** The activity bar's click: the sidebar on `view`, or closed when it already shows it. False in the IDE layout. */
export function toggleAgentFilesSidebar(view: AgentFilesSidebarView): boolean {
	const host = [...hosts].find(candidate => candidate.canOpenTools());
	host?.clickFilesSidebarView(view);
	return !!host;
}

registerAction2(class ToggleAgentToolsFullScreenAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_TOOLS_FULLSCREEN_ID,
			visibility: 'public',
			title: localize2('voltAgent.tools.toggleFullScreen', "Toggle Tools Full Screen"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyM,
				// Above View: Toggle Problems, which owns the chord in the IDE layout.
				weight: KeybindingWeight.WorkbenchContrib + 10,
				when: LayoutModeContext.isEqualTo('agent'),
			},
		});
	}

	override run(_accessor: ServicesAccessor): void {
		for (const host of hosts) {
			if (host.toggleFullscreen()) {
				return;
			}
		}
	}
});

// The layout menu's choices: Ctrl+Option+Cmd with an arrow for a side, F to fill the window, A to arrange beside the chat, O for a window of its own.
const LAYOUT_SHORTCUTS: readonly { readonly pick: AgentToolsLayoutPick; readonly key: KeyCode; readonly title: ILocalizedString }[] = [
	{ pick: { kind: 'dock', dock: 'left' }, key: KeyCode.LeftArrow, title: localize2('voltAgent.tools.moveLeft', "Move Tools to Left") },
	{ pick: { kind: 'dock', dock: 'right' }, key: KeyCode.RightArrow, title: localize2('voltAgent.tools.moveRight', "Move Tools to Right") },
	{ pick: { kind: 'dock', dock: 'top' }, key: KeyCode.UpArrow, title: localize2('voltAgent.tools.moveTop', "Move Tools to Top") },
	{ pick: { kind: 'dock', dock: 'bottom' }, key: KeyCode.DownArrow, title: localize2('voltAgent.tools.moveBottom', "Move Tools to Bottom") },
	{ pick: { kind: 'arrange', arrange: 'fill' }, key: KeyCode.KeyF, title: localize2('voltAgent.tools.fill', "Fill Window with Tools") },
	{ pick: { kind: 'arrange', arrange: 'arrange' }, key: KeyCode.KeyA, title: localize2('voltAgent.tools.arrange', "Arrange Tools beside Chat") },
	{ pick: { kind: 'window' }, key: KeyCode.KeyO, title: localize2('voltAgent.tools.openInNewWindow', "Open Tools Tab in New Window") },
];

for (const shortcut of LAYOUT_SHORTCUTS) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: agentToolsLayoutCommandId(shortcut.pick),
				visibility: 'public',
				title: shortcut.title,
				category: localize2('voltAgent.category', "Agent"),
				f1: true,
				precondition: LayoutModeContext.isEqualTo('agent'),
				keybinding: {
					primary: KeyMod.WinCtrl | KeyMod.Alt | KeyMod.CtrlCmd | shortcut.key,
					weight: KeybindingWeight.WorkbenchContrib + 50,
					when: LayoutModeContext.isEqualTo('agent'),
				},
			});
		}

		override run(): void {
			for (const host of hosts) {
				if (host.applyLayout(shortcut.pick)) {
					return;
				}
			}
		}
	});
}

// Ctrl+Option + a letter opens each + menu row in the agent layout (Ctrl+Alt+Shift off a Mac, where Ctrl+Alt is AltGr).
for (const item of agentSurfaceMenuItems()) {
	const key = SURFACE_OPEN_KEYS[item.id];
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: surfaceOpenCommandId(item.id),
				visibility: 'public',
				title: localize2('voltAgent.tools.openSurface', "Open {0} in Right Panel", item.label),
				category: localize2('voltAgent.category', "Agent"),
				f1: true,
				precondition: LayoutModeContext.isEqualTo('agent'),
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | key,
					mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | key },
					weight: KeybindingWeight.WorkbenchContrib + 50,
					when: LayoutModeContext.isEqualTo('agent'),
				},
			});
		}

		override run(): void {
			for (const host of hosts) {
				if (isChatToolsHost(host) && host.runSurfaceShortcut(item.id)) {
					return;
				}
			}
		}
	});
}

// Ctrl+Option + 1 to 5: the right sidebar's tabs, left to right (Explorer, Search, Source Control, Pull
// Requests, Related Chats). Same family as the letters above, one hand on the left; Ctrl+Alt+Shift off a Mac.
const SIDEBAR_TAB_KEYS = [KeyCode.Digit1, KeyCode.Digit2, KeyCode.Digit3, KeyCode.Digit4, KeyCode.Digit5];
filesSidebarTabs().forEach((tab, index) => {
	const key = SIDEBAR_TAB_KEYS[index];
	if (key === undefined) {
		return;
	}
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: filesSidebarViewCommandId(tab.id),
				visibility: 'public',
				title: localize2('voltAgent.tools.showSidebarTab', "Show {0} in Right Sidebar", tab.label),
				category: localize2('voltAgent.category', "Agent"),
				f1: true,
				precondition: LayoutModeContext.isEqualTo('agent'),
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | key,
					mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | key },
					weight: KeybindingWeight.WorkbenchContrib + 50,
					when: LayoutModeContext.isEqualTo('agent'),
				},
			});
		}

		override run(): void {
			[...hosts].find(candidate => candidate.canOpenTools())?.toggleFilesSidebarView(tab.id);
		}
	});
});

registerAction2(class ToggleAgentToolsPanelAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_TOOLS_PANEL_ID,
			visibility: 'public',
			title: localize2('voltAgent.tools.togglePanel', "Toggle Right Panel"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
			keybinding: [{
				primary: KeyMod.CtrlCmd | KeyCode.KeyL,
				// Toggle Agents Side Bar in the IDE layout. Add to Chat (+80) still wins with a code selection.
				weight: KeybindingWeight.WorkbenchContrib + 75,
				when: LayoutModeContext.isEqualTo('agent'),
			}, {
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyB,
				// Toggle Secondary Side Bar in the IDE layout.
				weight: KeybindingWeight.WorkbenchContrib + 10,
				when: LayoutModeContext.isEqualTo('agent'),
			}],
		});
	}

	override run(_accessor: ServicesAccessor): void {
		toggleAgentToolsPanel();
	}
});

/**
 * In the agent layout a web link opens as a browser tab in the tools of the chat on screen, wherever
 * it is clicked: code, terminals, hovers, Source Control, any view. (Links in the chat itself already
 * do, through their own handler.) "Open in System Browser" and extensions' openExternal ask for the
 * system browser explicitly and still get it, except a local page an extension or debug session opens
 * (a dev server on localhost): with `volt.agent.run.showInVolt` that shows in Volt's browser too.
 */
class AgentBrowserLinkOpener extends Disposable {

	static readonly ID = 'workbench.contrib.voltAgentBrowserLinks';

	constructor(
		@IOpenerService openerService: IOpenerService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IAgentWorkspaceService workspace: IAgentWorkspaceService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._register(openerService.registerOpener({
			open: async (resource: URI | string, options?: OpenInternalOptions | OpenExternalOptions) => {
				if (getLayoutMode(layoutService) !== 'agent') {
					return false;
				}
				const external = options as OpenExternalOptions | undefined;
				if (external?.openExternal) {
					const local = external.fromExtension
						&& configurationService.getValue<boolean>(AGENT_RUN_SHOW_IN_VOLT_SETTING) !== false
						&& isLocalPageUrl(typeof resource === 'string' ? resource : resource.toString(true));
					if (!local) {
						return false;
					}
				}
				let target: URI;
				try {
					target = typeof resource === 'string' ? URI.parse(resource) : resource;
				} catch {
					return false;
				}
				if (target.scheme !== Schemas.http && target.scheme !== Schemas.https) {
					return false;
				}
				const active = workspace.active?.sessionId;
				const candidates = [...hosts].filter(host => host.canOpenTools());
				const host = candidates.find(candidate => !!active && candidate.showsSession(active)) ?? candidates[0];
				if (!host) {
					return false;
				}
				// The same page clicked twice comes back to its tab.
				host.openBrowser(typeof resource === 'string' ? resource : target.toString(true), undefined, true);
				return true;
			},
		}));
	}
}

registerWorkbenchContribution2(AgentBrowserLinkOpener.ID, AgentBrowserLinkOpener, WorkbenchPhase.AfterRestored);

/**
 * Git's editor (extensions/git/src/gitEditor.ts): in the agent layout a commit message
 * (COMMIT_EDITMSG, MERGE_MSG, a rebase todo) opens as a new tab in the right panel of the chat on
 * screen, not over the chat. Resolves true once that tab is closed, so git goes on with the saved
 * message; false when no chat can take it, and git opens the file itself.
 */
CommandsRegistry.registerCommand(EDIT_IN_AGENT_TOOLS_COMMAND_ID, async (accessor, resource: UriComponents | undefined) => {
	const layoutService = accessor.get(IWorkbenchLayoutService);
	const activeSession = accessor.get(IAgentWorkspaceService).active?.sessionId;
	if (!resource || getLayoutMode(layoutService) !== 'agent') {
		return false;
	}
	const candidates = [...hosts].filter(host => host.canOpenTools());
	const host = candidates.find(candidate => !!activeSession && candidate.showsSession(activeSession)) ?? candidates[0];
	const input = await host?.openFileTab(URI.revive(resource));
	if (!input) {
		return false;
	}
	// Closed in every group: the editor is disposed. Moving the tab to another group keeps it.
	if (!input.isDisposed()) {
		await Event.toPromise(input.onWillDispose);
	}
	return true;
}, 'exported:ui.contribute');

/**
 * The Explorer's Open in Browser for an .html file: a browser tab in the tools of the chat on screen
 * in the agent layout, the system browser everywhere else.
 */
registerAction2(class OpenHtmlInBrowserAction extends Action2 {
	constructor() {
		super({
			id: 'volt.explorer.openInBrowser',
			visibility: 'internal',
			title: localize2('voltAgent.openInBrowser', "Open in Browser"),
			menu: {
				id: MenuId.ExplorerContext,
				group: 'navigation',
				// After Open With (20), before Reveal in Finder (25).
				order: 22,
				when: ContextKeyExpr.and(
					ExplorerFolderContext.negate(),
					ResourceContextKey.Scheme.isEqualTo(Schemas.file),
					ContextKeyExpr.or(ResourceContextKey.Extension.isEqualTo('.html'), ResourceContextKey.Extension.isEqualTo('.htm')),
				),
			},
		});
	}

	override run(accessor: ServicesAccessor, resource?: URI): void {
		if (!URI.isUri(resource)) {
			return;
		}
		const url = resource.toString(true);
		if (getLayoutMode(accessor.get(IWorkbenchLayoutService)) === 'agent') {
			const active = accessor.get(IAgentWorkspaceService).active?.sessionId;
			const candidates = [...hosts].filter(host => host.canOpenTools());
			const host = candidates.find(candidate => !!active && candidate.showsSession(active)) ?? candidates[0];
			if (host) {
				host.openBrowser(url, basename(resource), true);
				return;
			}
		}
		void accessor.get(IOpenerService).open(resource, { openExternal: true });
	}
});

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A 16px stroked glyph on a 24-unit grid, like the tools' other title actions. */
function strokeIcon(doc: Document, paths: readonly string[], rects: readonly { x: number; y: number; width: number; height: number; rx: number }[] = []): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const rect of rects) {
		const el = doc.createElementNS(SVG_NS, 'rect');
		for (const [name, value] of Object.entries(rect)) {
			el.setAttribute(name, String(value));
		}
		svg.appendChild(el);
	}
	for (const d of paths) {
		const path = doc.createElementNS(SVG_NS, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}

/** Cursor's diagonal arrows: pointing outward (enter full screen) and inward (exit). */
function createExpandIcon(doc: Document, exit: boolean): SVGSVGElement {
	return exit
		? strokeIcon(doc, ['M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'])
		: strokeIcon(doc, ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7']);
}

function createPanelRightIcon(doc: Document): SVGSVGElement {
	return strokeIcon(doc, ['M15 3v18'], [{ x: 3, y: 3, width: 18, height: 18, rx: 2.5 }]);
}

function createPopOutIcon(doc: Document): SVGSVGElement {
	return strokeIcon(doc, ['M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4'], [{ x: 12, y: 13, width: 10, height: 7, rx: 1.5 }]);
}

function browserTitle(url: string): string {
	try {
		return new URL(url).hostname || url;
	} catch {
		return url;
	}
}

function normalizePageUrl(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}
	return sanitizeBrowserUrl(trimmed) ?? sanitizeBrowserUrl(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
}
