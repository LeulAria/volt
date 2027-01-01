/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { describeMachine, machineLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import '../media/agentHomePane.css';
import '../media/agentPullRequests.css';
import { $, addDisposableListener, append, EventHelper, getWindow, isHTMLElement, isKeyboardEvent, isMouseEvent, runWhenWindowIdle, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Checkbox } from '../../../../../base/browser/ui/toggle/toggle.js';
import { IDragAndDropData } from '../../../../../base/browser/dnd.js';
import { IIdentityProvider, IListVirtualDelegate, ListDragOverEffectPosition, ListDragOverEffectType } from '../../../../../base/browser/ui/list/list.js';
import { asCSSUrl } from '../../../../../base/browser/cssValue.js';
import { agentHomeContainerSection, AgentHomeSection, AgentHomeSections } from './agentHomeSections.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IAgentArtifactActions } from '../artifacts/agentArtifactActions.js';
import { groupArtifacts, versionDescription, versionsNewestFirst } from '../artifacts/agentArtifactModel.js';
import { IAgentArtifactService } from '../artifacts/agentArtifactService.js';
import { currentArtifactVersion, IVoltArtifact, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IProjectScript, IProjectScriptGroup, IProjectScriptPackage, readProjectScripts } from './agentProjectScripts.js';
import { AGENT_SIDEBAR_ICONS_CLASS, setAgentSidebarIconsFolded } from '../sidebar/agentSidebarRail.js';
import { AGENT_SIDEBAR_ICON_COLUMN_CLASS, AGENT_SIDEBAR_ICON_COLUMN_MIN_WIDTH, AGENT_SIDEBAR_RAIL_CLASS, AGENT_SIDEBAR_RAIL_EVENT } from '../../../../browser/parts/titlebar/layoutModeStartup.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { ListViewTargetSector } from '../../../../../base/browser/ui/list/listView.js';
import { Pane, PaneView } from '../../../../../base/browser/ui/splitview/paneview.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeDragAndDrop, ITreeDragOverReaction, ITreeNode, ITreeRenderer, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { disposableTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { Action, IAction, Separator, SubmenuAction, toAction } from '../../../../../base/common/actions.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { COPY_CHAT_LINK_COMMAND_ID } from '../links/voltLinkActions.js';
import { Disposable, DisposableMap, DisposableStore, dispose, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, extUriIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../../nls.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { showAgentProjectMenu } from './agentHomeWorkspaceActions.js';
import { isScratchSession, scratchProjectLabel } from './agentHomeWorkspace.js';
import { IVoltProjectsService, VoltProjectCommands } from '../../../voltProjects/common/projects.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { defaultCheckboxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { EditorsOrder } from '../../../../common/editor.js';
import { GroupsOrder, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { revealAgentSidePanel } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentCloudTasksService } from '../../../../services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { cloudTaskStatusText, cloudTaskTone, ICloudTask } from '../../../../services/voltRuntime/common/cloud/cloudTasks.js';
import { AgentCloudTaskMenu } from '../cloud/agentCloudTaskMenu.js';
import { isLiveTaskState } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { threadStatus } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { limitBadgeLabel, limitParkedClock } from '../../../../services/voltRuntime/common/orchestration/limitRecovery.js';
import { IAgentRuntimeService, VOLT_PROJECT_SETTINGS_COMMAND_ID } from '../../../../services/voltRuntime/common/runtime.js';
import { agentSourceLabel } from '../../../../../platform/voltEditorImport/common/agentSessions.js';
import { createImportSourceIcon } from './agentImportSource.js';
import { createBrandIcon, providerFamilyLabel } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { canonicalProjectRoot, IVoltProjectRecord, IVoltSessionContextService, sessionBelongsToProject, uriFromStoredRoot } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IRecentFolder, IRecentWorkspace, IWorkspacesService, isRecentFolder, isRecentWorkspace } from '../../../../../platform/workspaces/common/workspaces.js';
import { registerAgentHomeFooter } from './agentHomeFooter.js';
import { AGENT_SIDE_PANEL_VIEW_ID, AgentEditorInput, NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID, OPEN_AGENT_CUSTOMIZE_COMMAND_ID, OPEN_AGENT_IN_NEW_WINDOW_COMMAND_ID, OPEN_PROJECT_IN_NEW_WINDOW_COMMAND_ID } from '../editor/agentEditorInput.js';
import { lastShownAgentChat, onDidChangeShownAgentChat, shownAgentChat } from '../editor/agentShownChat.js';
import { onDidChangeSendingAgentChats, sendingAgentChats } from '../editor/agentSendingChats.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { AGENT_USAGE_INPUT_ID, OPEN_AGENT_USAGE_COMMAND_ID } from '../../../voltUsage/common/voltUsage.js';
import { AGENT_FOOTER_ACTIONS, AgentFooterAction, wireAgentFooterAction } from './agentHomeFooterActions.js';
import { attachRailBadge } from './agentRailBadges.js';
import { AgentIconColumn } from './agentIconColumn.js';
import { IAgentInboxService } from './agentInboxService.js';
import { IAgentInboxEntry, keepsInboxRow, nextNeedsYouChat } from '../../common/agentInbox.js';
import { AgentFleetPageInput, OPEN_FLEET_COMMAND_ID } from '../fleet/agentFleetPageInput.js';
import { emptyVoltSlotPlacement, IVoltSlotService, VoltSlotPlacement } from '../../../voltCustomize/common/voltSlots.js';
import { IVoltPluginUiService } from '../../../voltCustomize/browser/voltPluginUi.js';
import { SEARCH_AGENT_CHATS_COMMAND_ID } from '../search/agentChatSearchService.js';
import { moveChatGroup, addChatGroup, AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, chatGroupIdOfBucket, chatGroupOf, chatGroupPath, IAgentHomeChatGroup, moveChatToGroup, removeChatGroup, renameChatGroup, reviveChatGroups } from './agentHomeChatGroups.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { createHomeArtifactFolderIcon, createHomeArtifactsIcon, createHomeScratchIcon, createHomeSideChatsIcon, createHomeAutomationsIcon, createHomeCollapseAllIcon, createHomeFilterIcon, createHomeFolderIcon, createHomeFoldersIcon, createHomeNewChatIcon, createHomeOpenWorkspaceIcon, createHomeSearchIcon, createHomeStatusBadgeIcon, createHomeChatsIcon, createHomeMenuIcon, createHomeLibraryIcon } from './agentHomeIcons.js';
import { OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, OPEN_SCRATCH_BOARD_COMMAND_ID, ScratchBoardEditorInput } from '../scratchBoard/scratchBoardInput.js';
import { IScratchBoardService } from '../scratchBoard/scratchBoardService.js';
import { boardDisplayTitle } from '../../common/scratchBoard/scratchIndex.js';
import { OPEN_CANVAS_COMMAND_ID } from '../visuals/canvas/canvasCard.js';
import { ICanvasDoc } from '../visuals/canvas/canvasModel.js';
import { IVoltCanvasService } from '../visuals/canvas/canvasService.js';
import { VoltBrowserEditorInput } from '../preview/browserEditorInput.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { Schemas } from '../../../../../base/common/network.js';
import { TerminalEditorInput } from '../../../terminal/browser/terminalEditorInput.js';
import { IScratchSessionLinks } from '../scratchBoard/scratchSessionLinks.js';
import { showAgentSnoozeMenu } from './agentSnoozeMenu.js';
import { activateAgentProject, findAgentPanelGroup, startAgentChat } from '../workspace/agentPanels.js';
import { AgentChatStart, attachSessionToProject } from '../workspace/agentShell.js';
import { agentSessionToolTabs, agentSideChatParents, isAgentChatOnScreen, onDidChangeAgentToolEditors, revealAgentToolEditor, runCommandInChatOnScreen, toggleAgentFilesSidebar } from '../workspace/agentSurfaceHost.js';
import { AgentFilesSidebar, AgentFilesSidebarView, filesSidebarViewInfo, registerRelatedChatsPane } from '../workspace/agentFilesSidebar.js';
import { MarkdownRenderer } from '../blocks/voltMarkdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { AgentTooltip, IAgentTooltipRow, setAgentTooltip, setAgentTruncationTooltip } from '../chrome/agentTooltip.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { IAgentTicketService } from '../tickets/agentTicketService.js';
import { SPIN_OFF_CHAT_COMMAND_ID } from '../tickets/agentTicketActions.js';
import {
	AGENT_HOME_VIEW_STORAGE_KEY,
	AgentHomePrFilter,
	agentHomeViewStorageKey,
	anyHomeFilterActive,
	defaultAgentHomeViewState,
	IAgentHomeViewState,
	placeChatInOrder,
	reviveAgentHomeViewState,
	reviveManualChatOrder,
	serializeAgentHomeViewState,
	sessionFolders,
	sessionMachineId,
	sessionPrimaryStatus,
	sortSessionsForHome,
	effectiveSubGrouping,
	withGrouping,
} from './agentHomeFilter.js';
import { IAgentHomeFilterMachine, showAgentHomeFilterMenu } from './agentHomeFilterMenu.js';
import { showAgentHomeNewChatMenu } from './agentHomeNewChatMenu.js';
import {
	AGENT_HOME_GROUP_EXPAND_ALL,
	AgentHomeActionId,
	agentHomeLiveWork,
	sameLiveWork,
	AgentHomeSummaryTone,
	AgentHomeWorkState,
	AgentHomeElement,
	AgentHomeStatusBadgeKind,
	agentHomeAddStart,
	agentHomeGroupLabel,
	agentHomeSectionLabel,
	buildAgentHomeTree,
	buildCloudHomeNodes,
	fairPaneShares,
	folderPath,
	IAgentHomeFolder,
	IAgentHomeNode,
	IAgentHomeRunGroup,
	IAgentHomeRunMember,
	IAgentHomeProject,
	IAgentHomeSessionContext,
	IAgentHomeStatusBadge,
	IAgentHomeSummary,
	IAgentOpenDraft,
	isTwoLineView,
	sessionHomeShelf,
	compactSessionAge,
	sessionSecondLine,
	sessionMetaParts,
	sessionShowsStatusBadge,
	sessionStatusBadge,
	sessionSummary,
	sessionInProject,
	sessionsWithOpenDrafts,
	splitChildChats,
	IAgentChildChats,
	sessionsWithSendingChats,
	AGENT_HOME_NO_GROUP_ID,
	subGroupIdOf,
	AgentHomeSurfaceGroup,
	chatSurfaceNodes,
	IAgentHomeSurfaceGroup,
} from './agentHomeModel.js';
import { AgentRepoResolver, dominantRepoOwner, IAgentRepoInfo, repoDisplayName } from './agentRepoInfo.js';
import { agentSessionHoverRows, agentSessionStatusNote } from './agentSessionHover.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IAgentThreadAttentionService } from '../attention/agentThreadAttention.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPrBadge, prBadge, sessionPrFilterTag, visibleLinks } from '../../common/agentPullRequests.js';
import { VoltPrState } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { prStateIcon } from '../pullRequests/agentPullRequestUi.js';
import { createVoltAccountIcon, openVoltAccount, voltAccountLabel } from '../account/voltAccount.js';
import { IVoltSiteAccountService } from '../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { AgentChangesEditorInput, OPEN_AGENT_CHANGES_COMMAND_ID } from '../review/agentChangesEditor.js';
import { IAgentEditsService } from '../review/agentEditsService.js';
import { ISCMRepository, ISCMService } from '../../../scm/common/scm.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { orderPullRequestLinks, renderPullRequestList } from '../pullRequests/agentPullRequestList.js';
import { IAgentRunGroupService } from '../../../../services/voltRuntime/common/runGroups/runGroups.js';
import { runBadgeKind, runGroupBadge, runGroupSummary, runStatusLabel } from '../runGroups/agentRunGroupLabels.js';
import { ARCHIVE_RUN_GROUP_COMMAND_ID, OPEN_RUN_GROUP_COMMAND_ID } from '../runGroups/agentRunGroupCommands.js';
import { OPEN_CHAT_TICKET_PAGE_COMMAND_ID } from '../tickets/agentTicketPageInput.js';
import { AGENT_HOME_WORKING_SECTION_SETTING } from '../../common/agentHomeSettings.js';
import { lifecycleUndoLabel } from '../../common/agentLifecycleUndo.js';
import { AGENT_LIFECYCLE_UNDO_COMMAND_ID, IAgentThreadLifecycleService } from './agentThreadLifecycle.js';
import { bulkToggleTarget, CHAT_DRAG_TYPE, chatRange, inListOrder, ISelectedChat, setDraggedChats } from './agentChatSelection.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';

/** The least the sidebar is wide beside the icon column (every section: chats, Pull Requests, Automations, Skills & Plugins, Extensions, Usage). */
const SECTION_SIDEBAR_WIDTH = AGENT_SIDEBAR_ICON_COLUMN_MIN_WIDTH;
const ROW_HEIGHT = 28;
/** A "then by" header inside a group. */
/** A "then by" group's row: the height of a group header above it (22px), as every row of VS Code's tree is one height. */
const SUBGROUP_ROW_HEIGHT = 22;
/** Chats drawn under a dragged group's header in what follows the pointer; the rest are counted. */
const GROUP_GHOST_ROWS = 3;
/** An agent tab with a second line (branch, pull request, model). 6 + 16 + 2 + 14 + 6. */
const TWO_LINE_ROW_HEIGHT = 48;
/** An agent tab with a one-line summary between its title and its details: 10 + 18 + 4 + 16 + 6 + 16 + 10. */
const SUMMARY_ROW_HEIGHT = 80;
/** How long the pointer rests on a chat row before its details card opens (the first one; see `warm`). */
const SESSION_HOVER_DELAY_MS = 700;
/** How long a row shows that its summary changed, and that its run just ended. */
const SUMMARY_SWAP_MS = 320;
const RUN_ENDED_MS = 1_400;
/** How often ages, "Working 2m" and snooze countdowns are redrawn. */
const CLOCK_TICK_MS = 30_000;
/** Longest a list rebuild waits for an idle moment. */
const REFRESH_IDLE_TIMEOUT_MS = 120;
/** How long after a press-open the completing click is still the same open. */
const PRESS_OPEN_WINDOW_MS = 1_500;
/** A row that reaches a still pointer by a scroll is not read ahead until the list has been still this long. */
const READ_AHEAD_AFTER_SCROLL_MS = 150;
/** Tallest the last message in a chat's hover card gets before it scrolls. Ten lines of 16px. */
const LAST_MESSAGE_MAX_HEIGHT = 160;
/** Longest last message the card holds; the rest is cut with an ellipsis. */
const LAST_MESSAGE_MAX_CHARS = 6000;

/** A message's markdown as the card shows it: trimmed, cut at {@link LAST_MESSAGE_MAX_CHARS} (an open code fence is closed when drawn). */
function lastMessageText(text: string): string {
	const tidy = text.trim();
	// allow-any-unicode-next-line
	return tidy.length > LAST_MESSAGE_MAX_CHARS ? `${tidy.slice(0, LAST_MESSAGE_MAX_CHARS - 1)}…` : tidy;
}

/** How long a dragged chat rests on a folded group's header before the group opens (the Explorer's delay). */
const DROP_EXPAND_DELAY_MS = 500;

/** Chat ids in the order the user dragged them into (Manual chat order). */
const AGENT_HOME_MANUAL_ORDER_STORAGE_KEY = 'volt.agent.home.manualOrder';

/** A drop between two chats of a group: next to `target`, above it or below. */
interface IAgentHomeDropPlace {
	readonly target: IAgentSessionMeta;
	readonly groupKey: string;
	readonly after: boolean;
}

/**
 * Where the dragged chat is shown landing in a group's list: next to `target`, or first in a list
 * with no chats. A drop places the chat only for an {@link IAgentHomeDropPlace}; in another group
 * this is where the group's own order will put it.
 */
interface IAgentHomeLanding {
	readonly target?: IAgentSessionMeta;
	readonly after: boolean;
}

/** Groups whose chats drag into an order of their own; Working keeps the order work was sent in. */
function isReorderableGroup(groupKey: string): boolean {
	return groupKey !== 'bucket:working' && groupKey !== 'group:working';
}

/** What dropping a chat on a group does: back to the inbox (`inbox` keeps a pin), pin, settle, snooze. */
type AgentHomeDropAction = 'inbox' | 'active' | 'pin' | 'settled' | 'snooze' | 'chatGroup';

/** The group the user made that `group` is the header of; undefined for the built-in groups. */
function chatGroupIdOf(group: AgentHomeElement): string | undefined {
	return group.type === 'bucket' ? chatGroupIdOfBucket(group.id) : undefined;
}

/** A chat anywhere under `nodes`, depth first. */
function firstSessionId(nodes: readonly IAgentHomeNode[]): string | undefined {
	for (const node of nodes) {
		const id = node.element.type === 'session' ? node.element.session.id : firstSessionId(node.children ?? []);
		if (id) {
			return id;
		}
	}
	return undefined;
}

/** A ticket's group lists the ticket itself first, above its chats and "then by" groups; it opens the ticket page. */
function withTicketRow(group: AgentHomeElement, children: readonly IAgentHomeNode[]): readonly IAgentHomeNode[] {
	const groupId = chatGroupIdOf(group);
	const sessionId = groupId?.startsWith('ticket:') ? firstSessionId(children) : undefined;
	if (!groupId || !sessionId) {
		return children;
	}
	// The header above already names the ticket in full: the row says what it opens, "Issue #21".
	const name = elementLabel(group);
	const ref = /^(#\d+|[A-Za-z][\w]*-\d+)\b/.exec(name)?.[1];
	const label = ref ? localize('voltAgent.home.ticketDetails', "Ticket details") : name;
	return [{ element: { type: 'ticket', groupId, sessionId, label } }, ...children];
}

/** The group of the chats in none of the user's groups, when the list is grouped by them. */
function isNoGroup(group: AgentHomeElement): boolean {
	return group.type === 'bucket' && group.id === AGENT_HOME_NO_GROUP_ID;
}

/** The drop action of a top-level group; none for groups that do not hold chats (Cloud). */
function groupDropAction(group: AgentHomeElement): AgentHomeDropAction | undefined {
	switch (group.type) {
		case 'group':
			return group.id === 'working' ? 'inbox' : group.id;
		case 'bucket':
			if (chatGroupIdOfBucket(group.id) !== undefined) {
				return 'chatGroup';
			}
			switch (group.id) {
				// Out of its group; a pin stays.
				case AGENT_HOME_NO_GROUP_ID: return 'inbox';
				case 'pinned': return 'pin';
				case 'settled': return 'settled';
				case 'snooze': return 'snooze';
				case 'working': return 'inbox';
				default: return 'active';
			}
		case 'section':
			return 'active';
		default:
			return undefined;
	}
}

/** Whether the drop would change the chat; a drop back into its own group does nothing. */
function dropChangesSession(session: IAgentSessionMeta, action: AgentHomeDropAction): boolean {
	const shelf = sessionHomeShelf(session);
	switch (action) {
		case 'settled': return shelf !== 'settled';
		case 'snooze': return shelf !== 'snooze';
		case 'pin': return !session.archived && (!session.pinned || shelf !== 'active');
		case 'inbox': return shelf !== 'active';
		case 'active': return shelf !== 'active' || !!session.pinned;
		// Which group it is in now is the list's to say (see AgentHomePane.acceptsDrop).
		case 'chatGroup': return !session.archived;
	}
}

const identityProvider: IIdentityProvider<AgentHomeElement> = {
	getId(element) {
		switch (element.type) {
			case 'newChat': return 'newChat';
			case 'action': return `action:${element.id}`;
			case 'section': return `section:${element.key}`;
			case 'folder': return `folder:${element.project.key}`;
			case 'bucket': return `bucket:${element.id}`;
			case 'group': return `group:${element.id}`;
			case 'session': return `session:${element.folderKey}:${element.session.id}`;
			case 'runGroup': return `runGroup:${element.folderKey}:${element.group.id}`;
			case 'subgroup': return `subgroup:${element.key}`;
			case 'more': return `more:${element.groupKey}`;
			case 'empty': return `empty:${element.key}`;
			case 'cloudHeader': return 'cloudHeader';
			case 'cloud': return `cloud:${element.task.id}`;
			case 'ticket': return `ticket:${element.groupId}`;
			case 'sessionItem': return `sessionItem:${element.key}`;
			default: {
				const unexpected: never = element;
				return unexpected;
			}
		}
	}
};

interface IHomeTemplate {
	readonly container: HTMLElement;
	/** Selection mode's checkbox at the row's start; the row's press toggles it. */
	readonly checkbox: Checkbox;
	readonly icon: HTMLElement;
	readonly twist: HTMLElement;
	/** The pull request at the end of a one-line row. */
	readonly linePr: HTMLElement;
	readonly glyph: HTMLElement;
	/** The model's brand mark, leading an agent tab's title. */
	readonly modelMark: HTMLElement;
	readonly name: HTMLElement;
	readonly actions: HTMLElement;
	readonly snooze: HTMLButtonElement;
	readonly settle: HTMLButtonElement;
	readonly wake: HTMLButtonElement;
	readonly pin: HTMLButtonElement;
	/** Archive on run group rows; agent tabs archive from {@link more}. */
	readonly archive: HTMLButtonElement;
	/** The last button on an agent tab: Open in New Window, Rename, Archive. */
	readonly more: HTMLButtonElement;
	readonly badge: HTMLElement;
	readonly meta: HTMLElement;
	/** A chat's project, at the right edge of its row, after the status badge. */
	readonly project: HTMLElement;
	/** Machine windows: the AWS mark before the project, where the chat runs. */
	readonly machine: HTMLElement;
	/** Under an agent tab's title: what it is doing now, or how its last reply starts. One line. */
	readonly summary: HTMLElement;
	/** Prompts waiting behind the running turn, and subagents at work: chips on the details line. */
	readonly subLoad: HTMLElement;
	/** The second line of an agent tab: branch, pull request badge, model. */
	readonly sub: HTMLElement;
	readonly subBranch: HTMLElement;
	/** The chat's git branch, at the right end of the details line, before the model and the age. */
	readonly subGit: HTMLElement;
	readonly subPr: HTMLElement;
	readonly subModel: HTMLElement;
	/** The tab's age at the end of its details line, so the title line holds only the title and its status. */
	readonly subAge: HTMLElement;
	readonly keybinding: HTMLElement;
	/** The … on a project row: Open in New Window, Project Settings. */
	readonly projectMore: HTMLButtonElement;
	/** Project Settings, beside the + on a project row. */
	readonly settings: HTMLButtonElement;
	readonly add: HTMLButtonElement;
	/** On a chat with pull requests or changes to review: the chevron that shows them under it. */
	readonly itemsToggle: HTMLButtonElement;
	readonly elementDisposables: DisposableStore;
}

/** Colours come from the stylesheet (agentHomePane.css), not the widget's inline styles. */
const SELECT_CHECKBOX_STYLES = {
	...defaultCheckboxStyles,
	checkboxBackground: undefined,
	checkboxBorder: undefined,
	checkboxForeground: undefined,
	checkboxDisabledBackground: undefined,
	checkboxDisabledForeground: undefined,
	size: 14,
};

/** Pixels between a group's header and its first row, and between its last row and the next header. */
const GROUP_ROWS_GAP = 4;

const ROW_STATE_CLASSES = [
	'is-tail', 'is-loose', 'is-user-group', 'is-ticket', 'is-new', 'is-action', 'is-section', 'is-folder', 'is-bucket', 'is-group', 'is-subgroup', 'is-session', 'is-more', 'is-empty',
	'is-nested', 'is-flat', 'has-lines', 'is-collapsible', 'current', 'unread', 'archived', 'pinned',
	'status-needsAttention', 'status-working', 'status-draft', 'status-done',
	'actions-cover-name', 'menu-open', 'renaming', 'active-chat', 'shelf-active', 'shelf-settled', 'shelf-snooze', 'group-working', 'group-settled', 'group-snooze', 'two-line', 'is-ticket-fold', 'has-items', 'is-deep-item', 'is-session-item', 'item-pr', 'item-changes', 'item-subagents', 'item-sideChats', 'item-scriptsRoot', 'item-scripts', 'item-scriptPackage', 'item-script', 'item-artifactsRoot', 'item-artifactFolder', 'item-artifact', 'item-artifactVersion', 'item-surfaceRoot', 'item-surface', 'is-current-version', 'fold-depth-1', 'fold-depth-2', 'fold-depth-3', 'is-extra-script', 'show-file-icons', 'is-chat-fold', 'in-fold', 'state-open', 'state-draft', 'state-merged', 'state-closed',
	'is-run-group', 'is-run-member', 'run-winner', 'run-discarded', 'no-glyph', 'selecting',
	'has-summary', 'summary-swap', 'run-ended', 'has-mark',
];

/**
 * The icon a built-in group or a "then by" group leads with, as each row of VS Code's tree leads
 * with one: its status, else what it groups by (a date range, an environment), else a folder.
 */
function homeGroupIcon(id: string, by?: string): ThemeIcon {
	switch (id) {
		case 'working': return Codicon.pulse;
		case 'done': return Codicon.check;
		case 'settled': return Codicon.archive;
		case 'snooze': return Codicon.clock;
		case 'pinned': return Codicon.pinned;
		case 'draft': return Codicon.edit;
	}
	switch (by) {
		case 'updated': return Codicon.calendar;
		case 'environment': return Codicon.vm;
		case 'status': return Codicon.circleLargeOutline;
	}
	return Codicon.folder;
}

type HomeSvgPart = readonly [tag: 'path' | 'polyline' | 'line' | 'circle', attributes: Readonly<Record<string, string>>];

/**
 * Drawn marks for Needs Attention, Done, Draft and Settled (the user's own icons), in the text colour at 14px; the
 * other groups keep their codicon (homeGroupIcon). Undefined for a group without one.
 */
const HOME_STATUS_MARKS: Readonly<Record<string, { readonly viewBox: string; readonly stroke: string; readonly parts: readonly HomeSvgPart[] }>> = {
	// A circle with a double check.
	done: {
		viewBox: '36 36 440 440', stroke: '30', parts: [
			['path', { d: 'M448,256c0-106-86-192-192-192S64,150,64,256s86,192,192,192S448,362,448,256Z' }],
			['polyline', { points: '368 192 256.13 320 208.18 272' }],
			['line', { x1: '191.95', y1: '320', x2: '144', y2: '272' }],
			['line', { x1: '305.71', y1: '192', x2: '254.16', y2: '251' }],
		],
	},
	// Waiting on you (an approval, a question): Lucide circle-alert, a ring like Done's with a mark in it.
	needsAttention: {
		viewBox: '0 0 24 24', stroke: '1.6', parts: [
			['circle', { cx: '12', cy: '12', r: '9' }],
			['line', { x1: '12', y1: '7.75', x2: '12', y2: '12.5' }],
			['line', { x1: '12', y1: '16.25', x2: '12.01', y2: '16.25' }],
		],
	},
	// A drafting compass.
	draft: {
		viewBox: '1 1 22 22', stroke: '1.5', parts: [
			['path', { d: 'M12.99 6.74L14.92 10.18M21 21L18.84 17.16M3 21L11.02 6.74M14 5C14 6.10457 13.1046 7 12 7C10.8954 7 10 6.10457 10 5C10 3.89543 10.8954 3 12 3C13.1046 3 14 3.89543 14 5Z' }],
			['path', { d: 'M19.136 12C18.2051 12.948 17.0947 13.7011 15.8696 14.2151C14.6444 14.7292 13.3291 14.994 12.0005 14.994C10.6719 14.994 9.35656 14.7292 8.13141 14.2151C6.90626 13.7011 5.79583 12.948 4.86499 12' }],
		],
	},
	// A ticket's details row: a dashed ring around a small dot.
	ticketDetails: {
		viewBox: '0 0 16 16', stroke: '1.1', parts: [
			['circle', { cx: '8', cy: '8', r: '6.4', 'stroke-dasharray': '2.2 1.8' }],
			['circle', { cx: '8', cy: '8', r: '1.7', fill: 'currentColor', stroke: 'none' }],
		],
	},
	// A ticket: a ring, softly filled, with a dot in its middle.
	ticket: {
		viewBox: '0 0 16 16', stroke: '1.07', parts: [
			['circle', { cx: '8', cy: '8', r: '6.5', fill: 'currentColor', 'fill-opacity': '0.12' }],
			['circle', { cx: '8', cy: '8', r: '1.8', fill: 'currentColor', stroke: 'none' }],
		],
	},
	// A chat's project, on its second line: a plain folder.
	project: {
		viewBox: '0 0 24 24', stroke: '1.5', parts: [
			['path', { d: 'M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2' }],
		],
	},
	// A folder holding an archive's zip line.
	settled: {
		viewBox: '0 0 24 24', stroke: '1.6', parts: [
			['circle', { cx: '15', cy: '19', r: '2' }],
			['path', { d: 'M20.9 19.8A2 2 0 0 0 22 18V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h5.1' }],
			['path', { d: 'M15 11v-1' }],
			['path', { d: 'M15 17v-2' }],
		],
	},
};

function createHomeStatusMark(doc: Document, id: string): SVGSVGElement | undefined {
	const mark = HOME_STATUS_MARKS[id];
	if (!mark) {
		return undefined;
	}
	const ns = 'http://www.w3.org/2000/svg';
	const svg = doc.createElementNS(ns, 'svg');
	svg.classList.add('volt-home-status-mark');
	for (const [name, value] of Object.entries({ width: '14', height: '14', viewBox: mark.viewBox, fill: 'none', stroke: 'currentColor', 'stroke-width': mark.stroke, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
		svg.setAttribute(name, value);
	}
	for (const [tag, attributes] of mark.parts) {
		const part = doc.createElementNS(ns, tag);
		for (const [name, value] of Object.entries(attributes)) {
			part.setAttribute(name, value);
		}
		svg.appendChild(part);
	}
	return svg;
}

/** A group's mark: the drawn one for Needs Attention, Done, Draft and Settled, else its codicon. */
function renderHomeGroupMark(doc: Document, id: string, by?: string): Element {
	return createHomeStatusMark(doc, id) ?? renderIcon(homeGroupIcon(id, by));
}

/** How long a project's scripts are kept before the next refresh reads them again. */
const PROJECT_SCRIPTS_REREAD_MS = 60_000;

/** Settled chats are done with: one line each, their pull request at its end. */
function isOneLineSession(session: IAgentSessionMeta): boolean {
	return sessionHomeShelf(session) === 'settled';
}

class AgentHomeDelegate implements IListVirtualDelegate<AgentHomeElement> {
	constructor(private readonly host: { rowHeight(element: AgentHomeElement): number }) { }

	getHeight(element: AgentHomeElement): number {
		return this.host.rowHeight(element);
	}

	getTemplateId(): string {
		return AgentHomeRenderer.ID;
	}
}

class AgentHomeRenderer implements ITreeRenderer<AgentHomeElement, void, IHomeTemplate> {
	static readonly ID = 'agentHome';
	readonly templateId = AgentHomeRenderer.ID;

	constructor(
		private readonly host: AgentHomePane,
		private readonly keybindingService: IKeybindingService,
	) { }

	renderTemplate(container: HTMLElement): IHomeTemplate {
		container.classList.add('volt-agent-home-row');
		// Shown only in selection mode. The press on the row toggles it, so the box itself takes no clicks or focus.
		const checkbox = new Checkbox('', false, SELECT_CHECKBOX_STYLES);
		checkbox.domNode.tabIndex = -1;
		append(container, $('span.select-check')).appendChild(checkbox.domNode);
		const icon = append(container, $('span.icon'));
		const twist = append(icon, $('span.twist'));
		twist.appendChild(renderIcon(Codicon.chevronDown));
		const glyph = append(icon, $('span.glyph'));
		const modelMark = append(container, $('span.model-mark'));
		const name = append(container, $('span.name'));
		// Unread mark for rows without a glyph slot (CSS shows it only there).
		append(container, $('span.unread-dot'));
		const linePr = append(container, $('span.line-pr'));
		const meta = append(container, $('span.meta'));
		const badge = append(container, $('span.status-badge'));
		const machine = append(container, $('span.row-machine'));
		const project = append(container, $('span.row-project'));
		const summary = append(container, $('span.summary'));
		const sub = append(container, $('span.sub'));
		const subBranch = append(sub, $('span.sub-branch'));
		const subPr = append(sub, $('span.sub-pr'));
		const subLoad = append(sub, $('span.sub-load'));
		append(sub, $('span.sub-spacer'));
		const subGit = append(sub, $('span.sub-git'));
		const subModel = append(sub, $('span.sub-model'));
		const subAge = append(sub, $('span.sub-age'));
		const actions = append(container, $('span.actions'));
		const snooze = append(actions, $('button.row-action.snooze')) as HTMLButtonElement;
		snooze.tabIndex = -1;
		const settle = append(actions, $('button.row-action.settle')) as HTMLButtonElement;
		settle.tabIndex = -1;
		const wake = append(actions, $('button.row-action.wake')) as HTMLButtonElement;
		wake.tabIndex = -1;
		const pin = append(actions, $('button.row-action.pin')) as HTMLButtonElement;
		pin.tabIndex = -1;
		const archive = append(actions, $('button.row-action.archive')) as HTMLButtonElement;
		archive.tabIndex = -1;
		const more = append(actions, $('button.row-action.more')) as HTMLButtonElement;
		more.tabIndex = -1;
		const keybinding = append(container, $('span.keybinding'));
		const projectMore = append(container, $('button.project-more')) as HTMLButtonElement;
		projectMore.appendChild(renderIcon(Codicon.ellipsis));
		projectMore.tabIndex = -1;
		const settings = append(container, $('button.settings')) as HTMLButtonElement;
		settings.appendChild(renderIcon(Codicon.settingsGear));
		settings.tabIndex = -1;
		const add = append(container, $('button.add')) as HTMLButtonElement;
		add.appendChild(renderIcon(Codicon.add));
		add.tabIndex = -1;
		const itemsToggle = append(container, $('button.row-items-toggle.hidden')) as HTMLButtonElement;
		itemsToggle.type = 'button';
		itemsToggle.tabIndex = -1;
		return { container, checkbox, icon, twist, glyph, modelMark, name, linePr, actions, snooze, settle, wake, pin, archive, more, badge, meta, machine, project, summary, sub, subBranch, subGit, subPr, subLoad, subModel, subAge, keybinding, projectMore, settings, add, itemsToggle, elementDisposables: new DisposableStore() };
	}

	renderElement(node: ITreeNode<AgentHomeElement, void>, _index: number, template: IHomeTemplate): void {
		template.elementDisposables.clear();
		template.glyph.replaceChildren();
		template.glyph.classList.remove('ticket-mark', 'folder-mark');
		template.modelMark.replaceChildren();
		template.modelMark.removeAttribute('title');
		template.modelMark.classList.remove('avatar-stack');
		template.name.textContent = '';
		template.meta.textContent = '';
		template.project.textContent = '';
		template.machine.replaceChildren();
		template.machine.removeAttribute('aria-label');
		template.badge.replaceChildren();
		template.badge.className = 'status-badge';
		template.subBranch.replaceChildren();
		template.subGit.replaceChildren();
		template.subPr.replaceChildren();
		template.subLoad.replaceChildren();
		template.summary.textContent = '';
		template.summary.className = 'summary';
		template.linePr.replaceChildren();
		template.subModel.textContent = '';
		template.subAge.textContent = '';
		template.keybinding.textContent = '';
		template.projectMore.classList.add('hidden');
		template.settings.classList.add('hidden');
		template.add.classList.add('hidden');
		template.itemsToggle.classList.add('hidden');
		template.itemsToggle.replaceChildren();
		template.container.classList.remove(...ROW_STATE_CLASSES);
		delete template.container.dataset.chatId;
		delete template.container.dataset.groupKey;
		template.container.style.setProperty('--volt-home-level', String(rowLevel(node.element)));
		// Inside folders in folders: 8px further in per level (agentHomePane.css).
		const shift = 'shift' in node.element ? node.element.shift ?? 0 : 0;
		template.container.style.setProperty('--volt-home-shift', String(shift));
		template.container.classList.toggle('is-shifted', shift > 0);
		template.container.classList.toggle('collapsed', !!node.collapsed);

		const element = node.element;
		// Headers and folders lead with the VS Code pane-header chevron: right when folded, down when open.
		const chevron = node.collapsed ? Codicon.chevronRight : Codicon.chevronDown;
		template.twist.replaceChildren(renderIcon(chevron));
		switch (element.type) {
			case 'newChat':
				template.container.classList.add('is-new');
				template.glyph.appendChild(createHomeNewChatIcon());
				template.name.textContent = localize('voltAgent.home.newChat', "New Chat");
				template.keybinding.textContent = this.keybindingService.lookupKeybinding(NEW_AGENT_COMMAND_ID)?.getLabel() ?? '';
				break;
			case 'action':
				this.renderAction(element.id, template);
				break;
			case 'section':
				this.renderSection(element, template);
				break;
			case 'folder':
				this.renderFolder(element.project, node.collapsible, template);
				break;
			case 'bucket':
				this.renderBucket(element, template);
				break;
			case 'group':
				this.renderGroup(element, template);
				break;
			case 'session':
				if (element.runMember) {
					this.renderRunMember(element, element.runMember, template);
				} else {
					this.renderSession(element, template);
					if (node.collapsible) {
						this.renderItemsToggle(element, node.collapsed, template);
					}
				}
				break;
			case 'runGroup':
				this.renderRunGroup(element, template);
				break;
			case 'subgroup':
				// A "then by" header: a quiet label over its chats, folding like the group's own header.
				template.container.classList.add('is-subgroup', 'is-collapsible');
				template.container.classList.toggle('is-nested', element.nested);
				template.container.dataset.groupKey = element.key;
				template.name.textContent = element.label;
				// An empty folder the user made reads as a folder, without a 0.
				template.meta.textContent = element.count || element.by !== 'group' ? String(element.count) : '';
				// A group the user made: its mark, its name as typed, and its … (Rename, Move to Top, Delete).
				if (element.by === 'group' && element.id !== AGENT_HOME_NO_GROUP_ID) {
					const groupId = element.id;
					template.container.classList.add('is-user-group');
					// A folder being made or renamed: its name as a field in its row, as the Explorer's New Folder.
					if (this.host.folderRenameId === groupId) {
						template.name.textContent = '';
						this.renderFolderRename(template);
					}
					// A ticket's group wears the ticket's circle, as its header does.
					const ticketGroup = groupId.startsWith('ticket:');
					template.glyph.classList.toggle('ticket-mark', ticketGroup);
					template.glyph.classList.toggle('folder-mark', !ticketGroup);
					// A folder the user made, open while it is, as the Explorer draws a folder.
					template.glyph.appendChild(ticketGroup ? createHomeStatusMark(template.glyph.ownerDocument, 'ticket')! : renderIcon(node.collapsed ? Codicon.folder : Codicon.folderOpened));
					// Among a status group's chats the ticket has their second line: its project, its chats, its last change.
					if (element.ticket && this.host.twoLine) {
						template.container.classList.add('two-line', 'is-ticket-fold');
						template.meta.textContent = '';
						if (element.ticket.project) {
							template.subBranch.appendChild(createHomeStatusMark(template.subBranch.ownerDocument, 'project')!);
							append(template.subBranch, $('span.sub-project')).textContent = element.ticket.project;
						}
						template.subGit.appendChild(createHomeChatsIcon());
						append(template.subGit, $('span.sub-text')).textContent = element.count === 1
							? localize('voltAgent.home.ticket.oneChat', "1 chat")
							: localize('voltAgent.home.ticket.chats', "{0} chats", element.count);
						template.subAge.textContent = element.ticket.updatedAt ? compactSessionAge(element.ticket.updatedAt, Date.now()) : '';
					}
					// A ticket among a status group's chats: its card on hover, as a chat's row has.
					if (element.ticket) {
						template.elementDisposables.add(this.host.bindTicketHover(template.container, groupId));
					}
					const more = template.projectMore;
					more.classList.remove('hidden');
					const label = localize('voltAgent.home.chatGroup.more', "Group Actions");
					more.setAttribute('aria-label', label);
					setAgentTooltip(more, label);
					template.elementDisposables.add(addDisposableListener(more, 'click', e => {
						e.preventDefault();
						e.stopPropagation();
						this.host.showChatGroupMenu(groupId, more);
					}));
					template.elementDisposables.add(addDisposableListener(more, 'mousedown', e => e.stopPropagation()));
				} else {
					// A status, a date range, an environment: its icon after the chevron, as a folder's.
					template.container.classList.add('has-mark');
					template.glyph.appendChild(renderHomeGroupMark(template.glyph.ownerDocument, element.id, element.by));
				}
				break;
			case 'more':
				template.container.classList.add('is-more');
				template.container.dataset.groupKey = element.groupKey;
				template.container.classList.toggle('is-tail', !!element.tail);
				template.container.classList.toggle('is-loose', !!element.loose);
				template.container.classList.toggle('is-nested', element.nested);
				template.glyph.appendChild(renderIcon(Codicon.chevronDown));
				template.name.textContent = localize('voltAgent.home.showMore', "Show more");
				break;
			case 'cloudHeader':
				this.renderCloudHeader(element.count, template);
				break;
			case 'cloud':
				this.renderCloudRow(element.task, template);
				break;
			case 'ticket':
				// The ticket itself, first in its group: the issue mark and its name; opens the ticket page.
				template.container.classList.add('is-ticket');
				template.modelMark.appendChild(createHomeStatusMark(template.modelMark.ownerDocument, 'ticketDetails')!);
				template.name.textContent = element.label;
				// Where the ticket stands, quiet at the row's end (Open, In Progress, Done).
				template.meta.textContent = this.host.ticketStateLabel(element.sessionId) ?? '';
				break;
			case 'sessionItem':
				this.renderSessionItem(element, template, !!node.collapsed);
				break;
			case 'empty':
				template.container.classList.add('is-empty');
				template.name.textContent = this.host.searching
					? localize('voltAgent.relatedChats.noMatches', "No chats match your search")
					: element.filtered
						? localize('voltAgent.home.noMatches', "No agents match these filters")
						: localize('voltAgent.home.noAgents', "No agents yet");
				break;
			default: {
				const unexpected: never = element;
				return unexpected;
			}
		}
	}

	private renderAction(id: AgentHomeActionId, template: IHomeTemplate): void {
		template.container.classList.add('is-action');
		const spec = actionSpec(id);
		switch (id) {
			case 'search':
				template.glyph.appendChild(createHomeSearchIcon());
				break;
			case 'automations':
				template.glyph.appendChild(createHomeAutomationsIcon());
				break;
			case 'customize':
				template.glyph.appendChild(renderIcon(spec.icon));
				break;
			default: {
				const unexpected: never = id;
				return unexpected;
			}
		}
		template.name.textContent = spec.label;
	}

	private renderCloudHeader(count: number, template: IHomeTemplate): void {
		template.container.classList.add('is-section');
		template.name.textContent = `${localize('voltAgent.home.cloud', "Cloud")} · ${count}`;
	}

	private renderCloudRow(task: ICloudTask, template: IHomeTemplate): void {
		const tone = cloudTaskTone(task);
		// Rows are reused: the tone from an earlier render goes before the current one is set.
		template.container.classList.remove('cloud-active', 'cloud-succeeded', 'cloud-failed', 'cloud-muted');
		template.container.classList.add('is-cloud', `cloud-${tone}`);
		template.name.textContent = task.title;
		template.meta.textContent = cloudTaskStatusText(task);
		setAgentTooltip(template.container, `${task.title}\n${cloudTaskStatusText(task)}`);
	}

	private renderSection(element: Extract<AgentHomeElement, { type: 'section' }>, template: IHomeTemplate): void {
		template.container.classList.add('is-section');
		template.name.textContent = agentHomeSectionLabel(element.key);
		if (element.add) {
			template.add.classList.remove('hidden');
			setAgentTooltip(template.add, localize('voltAgent.home.newProject', "New Project"));
			template.elementDisposables.add(addDisposableListener(template.add, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				void this.host.addProject(template.add);
			}));
		}
	}

	private renderFolder(project: IAgentHomeProject, collapsible: boolean, template: IHomeTemplate): void {
		template.container.classList.add('is-folder');
		template.container.classList.toggle('current', project.current);
		template.container.classList.toggle('is-collapsible', collapsible);
		template.glyph.appendChild(project.multi ? createHomeFoldersIcon() : createHomeFolderIcon());
		const status = project.folder ? this.host.projectStatus(project.folder.uri) : undefined;
		template.name.textContent = status ? `${project.label} · ${status}` : project.label;
		const record = project.folder ? this.host.projectFor(project.folder.uri) : undefined;
		this.renderProjectMore(template, record);
		this.renderProjectSettings(template, record);
		this.renderAdd(template, { type: 'folder', project });
	}

	/** … on project rows (hover-only via CSS): Open in New Window and Project Settings. Desktop only. */
	private renderProjectMore(template: IHomeTemplate, project: IVoltProjectRecord | undefined): void {
		if (!project || !this.host.canOpenProjectInNewWindow) {
			return;
		}
		const button = template.projectMore;
		button.classList.remove('hidden');
		const label = localize('voltAgent.home.projectActions', "Project Actions");
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		template.elementDisposables.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.openProjectMenu(button, template.container, project);
		}));
	}

	/** Gear on project rows (hover-only via CSS): the same Project Settings as the row's context menu. */
	private renderProjectSettings(template: IHomeTemplate, project: IVoltProjectRecord | undefined): void {
		if (!project) {
			return;
		}
		template.settings.classList.remove('hidden');
		const label = localize('voltAgent.home.projectSettings', "Project Settings");
		template.settings.setAttribute('aria-label', label);
		setAgentTooltip(template.settings, label);
		template.elementDisposables.add(addDisposableListener(template.settings, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.openProjectSettings(project);
		}));
	}

	/** Pinned, Today, Needs Attention, This Mac, ...: a VS Code style group header over agent tabs. */
	private renderBucket(element: Extract<AgentHomeElement, { type: 'bucket' }>, template: IHomeTemplate): void {
		template.container.classList.add('is-group', 'is-collapsible');
		template.name.textContent = element.label;
		if (element.count !== undefined) {
			template.meta.textContent = String(element.count);
		}
	}

	/** + on project rows (hover-only via CSS); start rules live in {@link agentHomeAddStart}. */
	private renderAdd(template: IHomeTemplate, element: AgentHomeElement): void {
		const start = agentHomeAddStart(element);
		if (!start) {
			return;
		}
		template.add.classList.remove('hidden');
		setAgentTooltip(template.add, start.kind === 'folder'
			? localize('voltAgent.home.newChatInProject', "New chat in {0}", start.name)
			: localize('voltAgent.home.newChat', "New Chat"));
		template.elementDisposables.add(addDisposableListener(template.add, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			// A project row knows its folder; a group header asks which project (or none).
			if (start.kind === 'folder') {
				void this.host.startChat(start);
			} else {
				this.host.openNewChatMenu(template.add);
			}
		}));
	}

	/** Working / Settled / Snoozed: a pane section header (leading chevron, uppercase label). */
	private renderGroup(element: Extract<AgentHomeElement, { type: 'group' }>, template: IHomeTemplate): void {
		template.container.classList.add('is-group', 'is-collapsible', `group-${element.id}`);
		template.name.textContent = agentHomeGroupLabel(element.id);
		if (element.count !== undefined) {
			template.meta.textContent = String(element.count);
		}
	}

	/**
	 * A chat with pull requests or changes to review: a chevron before its mark shows them under it,
	 * without opening the chat (a press on the row still opens it).
	 */
	private renderItemsToggle(element: Extract<AgentHomeElement, { type: 'session' }>, collapsed: boolean, template: IHomeTemplate): void {
		template.container.classList.add('has-items');
		const toggle = template.itemsToggle;
		toggle.classList.remove('hidden');
		toggle.appendChild(renderIcon(collapsed ? Codicon.chevronRight : Codicon.chevronDown));
		const label = collapsed ? localize('voltAgent.home.showItems', "Show Pull Requests and Changes") : localize('voltAgent.home.hideItems', "Hide Pull Requests and Changes");
		toggle.setAttribute('aria-label', label);
		toggle.setAttribute('aria-expanded', String(!collapsed));
		template.elementDisposables.add(addDisposableListener(toggle, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.toggleRow(element);
		}));
	}

	/** Under a chat: one of its pull requests (state icon, number and title, state) or its changes to review (+/- lines). */
	private renderSessionItem(element: Extract<AgentHomeElement, { type: 'sessionItem' }>, template: IHomeTemplate, collapsed: boolean): void {
		template.container.classList.add('is-session-item', `item-${element.kind}`);
		// Under a chat that sits under a ticket: that chat's chevron and icon are a step further in (agentHomePane.css).
		// A script sits in its fold the way a subagent's chat does in Subagents (in-fold); not a ticket's deep item.
		// Rows inside Scripts sit in their folds the way a subagent's chat sits in Subagents (in-fold), a step
		// further in per fold (fold-depth-N); not a ticket's deep item.
		const depth = Math.min(element.depth ?? 0, 3);
		const inFold = depth > 0;
		template.container.classList.toggle('is-deep-item', (element.shift ?? 0) >= 2 && !inFold);
		template.container.classList.toggle('in-fold', inFold);
		if (inFold) {
			template.container.classList.add(`fold-depth-${depth}`);
		}
		template.container.classList.toggle('is-extra-script', !!element.extra);
		if (element.state) {
			template.container.classList.add(`state-${element.state}`);
		}
		const mark = template.modelMark;
		const fold = element.kind === 'subagents' || element.kind === 'sideChats' || element.kind === 'scriptsRoot' || element.kind === 'scripts' || element.kind === 'scriptPackage' || element.kind === 'artifactsRoot' || element.kind === 'artifactFolder' || element.kind === 'surfaceRoot' || element.kind === 'artifact';
		// Subagents, Side Chats and NPM Scripts fold like a tree node: the chevron leads (in the row's icon slot, set by
		// renderElement), then their chats' models as stacked avatars, the label, and the count as a chip.
		template.container.classList.toggle('is-chat-fold', fold);
		mark.classList.toggle('avatar-stack', element.kind === 'subagents' && !!element.providers?.length);
		switch (element.kind) {
			case 'pr': mark.appendChild(renderIcon(element.state ? prStateIcon(element.state as VoltPrState) : Codicon.gitPullRequest)); break;
			case 'subagents': {
				const providers = element.providers ?? [];
				if (providers.length) {
					for (const provider of providers.slice(0, 3)) {
						append(mark, $('span.avatar')).appendChild(createBrandIcon(provider, 12));
					}
					mark.title = providers.map(providerFamilyLabel).join(', ');
				} else {
					mark.appendChild(renderIcon(Codicon.typeHierarchySub));
				}
				break;
			}
			// Two speech bubbles, as Related Chats has in the side toolbar: not the agents' avatars.
			case 'sideChats': mark.appendChild(createHomeSideChatsIcon()); break;
			case 'surfaceRoot':
			case 'surface': {
				const group = element.surface?.group;
				if (group === 'tabs' && element.resource) {
					// A file's tab: the theme's icon for the file.
					mark.classList.add('show-file-icons');
					append(mark, $('span.script-file-icon')).classList.add(...this.host.fileIconClasses(URI.parse(element.resource)));
				} else if (group === 'scratch') {
					mark.appendChild(createHomeScratchIcon());
				} else {
					mark.appendChild(renderIcon(group === 'designs' ? Codicon.symbolColor : group === 'browser' ? Codicon.globe : group === 'terminals' ? Codicon.console : Codicon.multipleWindows));
				}
				break;
			}
			case 'scripts':
			case 'scriptPackage': {
				// The theme's icon for the file that defines them (package.json, go.mod, Makefile, Cargo.toml).
				const classes = element.resource ? this.host.fileIconClasses(URI.parse(element.resource)) : [];
				if (classes.length) {
					mark.classList.add('show-file-icons');
					append(mark, $('span.script-file-icon')).classList.add(...classes);
				} else {
					mark.appendChild(renderIcon(Codicon.json));
				}
				break;
			}
			case 'scriptsRoot': mark.appendChild(renderIcon(Codicon.terminal)); break;
			case 'script': mark.appendChild(renderIcon(Codicon.play)); break;
			case 'artifactsRoot': mark.appendChild(createHomeArtifactsIcon()); break;
			case 'artifactFolder': mark.appendChild(createHomeArtifactFolderIcon(!collapsed)); break;
			case 'artifact': {
				const classes = this.host.fileIconClasses(URI.file(element.resource ?? element.label));
				mark.classList.add('show-file-icons');
				append(mark, $('span.script-file-icon')).classList.add(...classes);
				break;
			}
			case 'artifactVersion': mark.appendChild(renderIcon(element.artifact?.current ? Codicon.circleFilled : Codicon.circle)); break;
			default: mark.appendChild(renderIcon(Codicon.diffMultiple));
		}
		template.name.textContent = element.label;
		template.container.classList.toggle('has-lines', !!element.lines);
		template.container.classList.toggle('is-current-version', !!element.artifact?.current);
		if (element.kind === 'artifact' || element.kind === 'artifactVersion') {
			this.renderArtifactItem(element, template);
			return;
		}
		if (element.lines) {
			// Added in git's added color, removed in its deleted color, as the review shows them.
			const added = template.meta.ownerDocument.createElement('span');
			added.className = 'lines-added';
			added.textContent = `+${element.lines.added}`;
			const removed = template.meta.ownerDocument.createElement('span');
			removed.className = 'lines-removed';
			// allow-any-unicode-next-line
			removed.textContent = `−${element.lines.removed}`;
			template.meta.replaceChildren(added, removed);
		} else {
			template.meta.textContent = element.detail ?? '';
		}
		setAgentTruncationTooltip(template.name, element.label);
	}

	/** An artifact: its version and age at the row's end. One of its versions: `v2`, what changed, and its age. */
	private renderArtifactItem(element: Extract<AgentHomeElement, { type: 'sessionItem' }>, template: IHomeTemplate): void {
		const age = compactSessionAge(element.artifact!.at, Date.now());
		if (element.kind === 'artifactVersion') {
			const number = template.name.ownerDocument.createElement('span');
			number.className = 'version-number';
			number.textContent = element.label;
			const description = template.name.ownerDocument.createElement('span');
			description.className = 'version-description';
			description.textContent = element.detail ?? '';
			template.name.replaceChildren(number, description);
			template.meta.textContent = element.artifact!.current ? localize('voltAgent.home.currentVersion', "Current") : age;
		} else {
			const version = template.meta.ownerDocument.createElement('span');
			version.className = 'artifact-version';
			version.textContent = element.detail ?? '';
			const time = template.meta.ownerDocument.createElement('span');
			time.className = 'artifact-age';
			time.textContent = age;
			template.meta.replaceChildren(version, time);
			template.elementDisposables.add(addDisposableListener(template.icon, 'click', e => {
				// The chevron folds the versions out; the row itself opens the artifact.
				e.preventDefault();
				e.stopPropagation();
				this.host.toggleRow(element);
			}));
		}
		// No hover: the full path covered the rows below. It is in the artifact's menu (Reveal) and its page.
		setAgentTooltip(template.name, undefined);
	}

	private renderSession(element: Extract<AgentHomeElement, { type: 'session' }>, template: IHomeTemplate): void {
		const session = element.session;
		const status = sessionPrimaryStatus(session);
		const context = this.host.sessionContext(session);
		const shelf = sessionHomeShelf(session);
		const now = Date.now();
		template.container.classList.add('is-session', `status-${status}`, element.nested ? 'is-nested' : 'is-flat', `shelf-${shelf}`);
		template.container.classList.toggle('in-fold', !!element.inFold);
		template.container.classList.toggle('is-tail', !!element.tail);
		template.container.classList.toggle('is-loose', !!element.loose);
		template.container.dataset.groupKey = element.folderKey;
		template.container.classList.toggle('unread', !!session.unread);
		template.container.classList.toggle('archived', !!session.archived);
		template.container.classList.toggle('pinned', !!session.pinned);
		template.container.dataset.chatId = session.id;
		template.container.classList.toggle('active-chat', this.host.isShownChat(session.id));
		// Selection mode: a checkbox before the title, and no hover buttons (agentHomePane.css).
		const selecting = this.host.selecting;
		template.container.classList.toggle('selecting', selecting);
		if (selecting) {
			template.checkbox.checked = this.host.isSelected(session.id);
		}

		// Agent tabs start at the title: no glyph slot. A flat row names its project on the second line;
		// under a project the row steps in past the folder's icon instead (agentHomePane.css).
		template.container.classList.add('no-glyph');
		const renaming = this.host.renamingId === session.id;
		if (renaming) {
			this.renderRename(template);
		} else {
			template.name.textContent = this.host.titleOf(session) || localize('voltAgent.home.untitled', "New Agent");
		}
		const oneLine = isOneLineSession(session);
		const twoLine = this.host.twoLine && !oneLine;
		template.container.classList.toggle('two-line', twoLine);
		// On one line the row still leads with its model's mark (two lines draw it with the second line),
		// or a chat's icon when the model is not known: every row of the tree starts with one.
		if (!twoLine && !renaming) {
			const model = this.host.modelLabel(session);
			const provider = model ? this.host.modelProvider(session, model) : session.importedFrom?.providerId;
			if (session.importNew && session.importedFrom) {
				this.renderImportMark(template, session.importedFrom.source);
			} else if (provider) {
				template.modelMark.appendChild(createBrandIcon(provider, 14));
				template.modelMark.title = model ?? '';
			} else {
				// A draft or a new agent with no model yet: New Chat's paper plane, the mark for starting one.
				template.modelMark.appendChild(createHomeNewChatIcon());
			}
		}
		// On two lines the branch moves to the second line, beside the pull request and the model.
		// With a details line the age ends that line: the title keeps the first line to itself and its status.
		// The project ends the row, except where it would repeat: under its own project's row,
		// in a list scoped to one project, under a parent chat's fold, and on two lines (the second line names it).
		// Where the project shows, it stands alone: its plain name (no repository owner) and no branch.
		const workspace = twoLine || element.nested || element.inFold || this.host.scopedToProject ? undefined : context.project;
		// It goes in its own slot at the right edge of the row, after the age and the status badge.
		const showProject = !!workspace && this.host.view.show.has('workspace');
		const branch = showProject ? undefined : context.branch;
		(twoLine ? template.subAge : template.meta).textContent = sessionMetaParts(session, twoLine || oneLine ? {} : { branch }, this.host.view, now).join(' · ');
		// In a machine window every chat runs on that machine: its mark sits before the project name.
		const machine = this.host.windowMachineLabel();
		if (machine) {
			template.machine.appendChild(createAwsIcon(14));
			template.machine.setAttribute('aria-label', machine);
		}
		if (showProject) {
			template.project.textContent = workspace;
			setAgentTruncationTooltip(template.project, workspace);
		}
		const summary = twoLine ? this.host.rowSummary(session) : undefined;
		if (summary) {
			// One summary per chat, replaced in place: the prompt, then the agent's words, then the outcome.
			template.container.classList.add('has-summary');
			template.summary.classList.add(`tone-${summary.tone}`);
			template.summary.textContent = summary.tone === 'ask' ? `\u201c${summary.text}\u201d` : summary.text;
			const effects = this.host.rowEffects(session.id, summary.text, summary.tone, now);
			template.container.classList.toggle('summary-swap', effects.swapped);
			template.container.classList.toggle('run-ended', effects.ended);
		}
		if (twoLine) {
			// Related Chats is one project: naming it on every row says nothing.
			this.renderSecondLine(template, session, context, element.nested || this.host.scopedToProject ? undefined : context.project);
			this.renderLoad(template, session);
		} else if (oneLine) {
			const pr = this.host.view.show.has('pr') ? this.host.prBadge(session.id) : undefined;
			if (pr) {
				this.renderPrBadge(template, session, pr, template.linePr);
			}
		}

		const badge = sessionShowsStatusBadge(session, this.host.view) ? this.host.limitBadge(session.id) ?? sessionStatusBadge(session, now, this.host.liveWork(session.id), this.host.replySeen(session)) : undefined;
		if (badge) {
			// Nothing said yet in this turn: the agent is still thinking about the prompt the summary shows.
			const thinking = badge.kind === 'working' && summary?.tone === 'ask';
			this.renderStatusBadge(template.badge, thinking ? { kind: 'working', label: badge.label.replace(/^\S+/, localize('voltAgent.home.badge.thinking', "Thinking")) } : badge);
		}

		// Hover: snooze and Settle on the inbox, snooze and Move Out on Settled, wake on Snoozed.
		// A subagent goes with its parent chat: no Settle and no Archive on its row.
		const subagent = this.host.isSubagentSession(session);
		template.snooze.classList.toggle('hidden', shelf === 'snooze');
		template.settle.classList.toggle('hidden', subagent || (shelf !== 'active' && shelf !== 'settled'));
		template.wake.classList.toggle('hidden', shelf !== 'snooze');
		if (shelf !== 'snooze') {
			this.renderRowAction(template, template.snooze, localize('voltAgent.home.snoozeThread', "Snooze thread"),
				button => this.host.openSnoozeMenu(button, session), renderIcon(Codicon.clock));
		}
		if (!subagent && shelf === 'active') {
			const label = localize('voltAgent.home.settleThread', "Settle");
			this.renderRowAction(template, template.settle, localize('voltAgent.home.settleThreadTooltip', "Move to Settled"),
				() => this.host.settle(session), renderIcon(Codicon.check), $('span.label', undefined, label));
		} else if (!subagent && shelf === 'settled') {
			this.renderRowAction(template, template.settle, localize('voltAgent.home.unsettle', "Move Out of Settled"),
				() => this.host.unsettle(session), renderIcon(Codicon.discard));
		}
		if (shelf === 'snooze') {
			this.renderRowAction(template, template.wake, localize('voltAgent.home.unsnoozeThread', "Unsnooze"),
				() => this.host.wake(session), renderIcon(Codicon.bellSlash));
		}
		// Run rows hide these; a recycled template must show them again.
		template.pin.classList.remove('hidden');
		// Settled chats are done with: archiving them is one click on the row.
		template.archive.classList.toggle('hidden', subagent || shelf !== 'settled');
		if (shelf === 'settled' && !subagent) {
			this.renderRowAction(template, template.archive, session.archived ? localize('voltAgent.home.unarchive', "Unarchive") : localize('voltAgent.home.archive', "Archive"),
				() => this.host.toggleArchive(session), renderIcon(Codicon.archive));
		}
		template.more.classList.remove('hidden');
		this.renderRowAction(template, template.pin, session.pinned ? localize('voltAgent.home.unpin', "Unpin") : localize('voltAgent.home.pin', "Pin"),
			() => this.host.togglePin(session), renderIcon(session.pinned ? Codicon.pinned : Codicon.pin));
		this.renderRowAction(template, template.more, localize('voltAgent.home.moreActions', "More Actions"),
			button => this.host.openRowMenu(button, template.container, session), renderIcon(Codicon.ellipsis));
		if (renaming) {
			return;
		}
		template.elementDisposables.add(this.host.bindSessionHover(template.container, session));
		if (!selecting) {
			template.elementDisposables.add(addDisposableListener(template.container, 'mouseenter', () => {
				this.fadeNameUnderActions(template);
				// A row with a pull request reads it again when the pointer comes (it may have merged elsewhere).
				if (this.host.prBadge(session.id)) {
					this.host.revalidatePullRequests(session.id);
				}
			}));
			// A row drawn again under a still pointer (a click switches chats and redraws it) gets no mouseenter:
			// fade its title now, or the buttons show over the full title.
			template.elementDisposables.add(scheduleAtNextAnimationFrame(getWindow(template.container), () => {
				if (template.container.isConnected && template.container.matches(':hover')) {
					this.fadeNameUnderActions(template);
				}
			}));
		}
	}

	/**
	 * The title as a field, in place: Enter or leaving it saves, Escape keeps the old name. The text
	 * typed so far lives on the pane, so a row drawn again (scrolled away and back) keeps it.
	 */
	private renderRename(template: IHomeTemplate): void {
		template.container.classList.add('renaming');
		const input = append(template.name, $('input.rename-input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.value = this.host.renameValue;
		input.setAttribute('aria-label', localize('voltAgent.home.renameLabel', "Agent name"));
		const store = template.elementDisposables;
		let done = false;
		const finish = (value: string | undefined, refocus: boolean) => {
			if (!done) {
				done = true;
				this.host.finishRename(value, refocus);
			}
		};
		store.add(addDisposableListener(input, 'input', () => this.host.renameValue = input.value));
		// The list's keys (arrows, Enter opens, type to find) and the row's clicks stay out of the field.
		store.add(addDisposableListener(input, 'keydown', e => {
			e.stopPropagation();
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				finish(input.value, true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(undefined, true);
			}
		}));
		store.add(addDisposableListener(input, 'blur', () => finish(input.value, false)));
		for (const type of ['mousedown', 'click', 'dblclick', 'contextmenu']) {
			store.add(addDisposableListener(input, type, e => e.stopPropagation()));
		}
		input.focus();
		if (this.host.takeRenameSelectAll()) {
			// Selected from its end back to its start, and shown from the start: a name longer than the
			// field opens on its first words, not scrolled to its last.
			input.setSelectionRange(0, input.value.length, 'backward');
			input.scrollLeft = 0;
		}
	}

	/**
	 * A folder's name as a field in its row: Enter or leaving it saves ("a/b" makes a folder in a
	 * folder), Escape cancels (a folder just made goes away again, as in the Explorer).
	 */
	private renderFolderRename(template: IHomeTemplate): void {
		template.container.classList.add('renaming');
		const input = append(template.name, $('input.rename-input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.value = this.host.folderRenameValue;
		input.setAttribute('aria-label', localize('voltAgent.home.folderNameLabel', "Folder name"));
		const store = template.elementDisposables;
		let done = false;
		const finish = (value: string | undefined) => {
			if (!done) {
				done = true;
				this.host.finishFolderRename(value);
			}
		};
		store.add(addDisposableListener(input, 'input', () => this.host.folderRenameValue = input.value));
		store.add(addDisposableListener(input, 'keydown', e => {
			e.stopPropagation();
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				finish(input.value);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(undefined);
			}
		}));
		store.add(addDisposableListener(input, 'blur', () => finish(input.value)));
		for (const type of ['mousedown', 'click', 'dblclick', 'contextmenu']) {
			store.add(addDisposableListener(input, type, e => e.stopPropagation()));
		}
		input.focus();
		input.setSelectionRange(0, input.value.length, 'backward');
		input.scrollLeft = 0;
	}

	/** One prompt, several models: their icons stacked, the prompt, and how far the runs are. */
	private renderRunGroup(element: Extract<AgentHomeElement, { type: 'runGroup' }>, template: IHomeTemplate): void {
		const group = element.group;
		const status = sessionPrimaryStatus(group.session);
		template.container.classList.add('is-session', 'is-run-group', 'is-collapsible', `status-${status}`, element.nested ? 'is-nested' : 'is-flat', 'shelf-active');
		template.container.classList.toggle('archived', !!group.session.archived);
		template.container.classList.toggle('active-chat', this.host.isActiveRunGroup(group.id));
		template.glyph.appendChild(renderIcon(Codicon.layers));
		template.name.textContent = group.session.title;
		// The models, as overlapping brand icons where other rows show their age.
		const stack = append(template.meta, $('span.volt-run-group-stack'));
		for (const family of group.families.slice(0, 4)) {
			stack.appendChild(createBrandIcon(family, 12));
		}
		const twoLine = this.host.twoLine;
		template.container.classList.toggle('two-line', twoLine);
		if (twoLine) {
			append(template.subBranch, $('span.sub-text')).textContent = group.summary;
		}
		if (group.badge) {
			this.renderStatusBadge(template.badge, group.badge);
		}
		// The chevron folds the runs out; the rest of the row opens the compare view.
		template.elementDisposables.add(addDisposableListener(template.twist, 'mousedown', e => e.stopPropagation()));
		template.elementDisposables.add(addDisposableListener(template.twist, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.toggleRunGroup(element);
		}));
		// Rows are recycled: a session row may have left its snooze, settle, pin and more buttons showing.
		for (const button of [template.snooze, template.settle, template.wake, template.pin, template.more]) {
			button.classList.add('hidden');
		}
		template.archive.classList.remove('hidden');
		this.renderRowAction(template, template.archive, localize('voltAgent.home.archiveRunGroup', "Archive"),
			() => this.host.archiveRunGroup(group.id), renderIcon(Codicon.archive));
		setAgentTooltip(template.container, `${group.session.title}\n${group.summary}`);
	}

	/** A run in a group: its model, live status, and what it changed so far. */
	private renderRunMember(element: Extract<AgentHomeElement, { type: 'session' }>, member: IAgentHomeRunMember, template: IHomeTemplate): void {
		const live = this.host.runMemberView(member);
		template.container.classList.add('is-session', 'is-run-member', element.nested ? 'is-nested' : 'is-flat', 'shelf-active');
		template.container.classList.toggle('run-winner', !!member.winner);
		template.container.classList.toggle('run-discarded', !!member.discarded);
		template.container.dataset.chatId = member.sessionId;
		template.container.classList.toggle('active-chat', this.host.isShownChat(member.sessionId));
		template.glyph.appendChild(createBrandIcon(member.family, 13));
		template.name.textContent = member.winner ? localize('voltAgent.home.runWinner', "{0} · Winner", member.label) : member.label;
		const twoLine = this.host.twoLine;
		template.container.classList.toggle('two-line', twoLine);
		if (twoLine) {
			template.subBranch.appendChild(renderIcon(Codicon.gitBranch));
			append(template.subBranch, $('span.sub-text')).textContent = member.branch;
		}
		template.meta.textContent = live.stat ?? '';
		const badge = live.badge ?? member.badge;
		if (badge) {
			this.renderStatusBadge(template.badge, badge);
		}
		for (const button of [template.snooze, template.settle, template.wake, template.pin, template.archive, template.more]) {
			button.classList.add('hidden');
		}
		setAgentTooltip(template.container, `${member.label} · ${member.branch}\n${live.label}`);
	}

	/**
	 * Branch (or project), the pull request badge, and the model, under the title. `project` is
	 * named before the branch on flat rows; under a project row it would repeat it.
	 */
	private renderSecondLine(template: IHomeTemplate, session: IAgentSessionMeta, context: IAgentHomeSessionContext, project?: string): void {
		const line = sessionSecondLine(session, context, this.host.view, this.host.modelLabel(session));
		if (line.branch) {
			if (project) {
				template.subBranch.appendChild(createHomeStatusMark(template.subBranch.ownerDocument, 'project')!);
				const label = append(template.subBranch, $('span.sub-project'));
				// The whole name: CSS cuts it with an ellipsis only when the line runs out of room.
				label.textContent = project;
				setAgentTruncationTooltip(label, project);
			}
			// The project leads the line; the branch ends it, beside the age.
			template.subGit.appendChild(renderIcon(Codicon.gitBranch));
			append(template.subGit, $('span.sub-text')).textContent = line.branch;
		} else if (line.place) {
			append(template.subBranch, $('span.sub-text')).textContent = line.place;
		}
		const badge = this.host.view.show.has('pr') ? this.host.prBadge(session.id) : undefined;
		if (badge) {
			this.renderPrBadge(template, session, badge, template.subPr);
		}
		// The model's brand icon, its name on hover; the name itself when the provider is unknown.
		const model = line.model;
		const provider = model ? this.host.modelProvider(session, model) : undefined;
		if (session.importNew && session.importedFrom) {
			this.renderImportMark(template, session.importedFrom.source);
			template.subModel.textContent = line.model ?? '';
			template.subModel.removeAttribute('title');
		} else if (model && provider) {
			// The mark leads the title, so a column of tabs reads by model at a glance.
			template.modelMark.appendChild(createBrandIcon(provider, 14));
			template.modelMark.title = model;
			template.subModel.removeAttribute('title');
		} else {
			template.subModel.textContent = line.model ?? '';
			template.subModel.removeAttribute('title');
		}
	}

	/** The app an imported chat came from leads its row until the chat is opened. */
	private renderImportMark(template: IHomeTemplate, source: string): void {
		template.modelMark.appendChild(createImportSourceIcon(source));
		template.modelMark.title = localize('voltAgent.home.importedFrom', "Imported from {0}", agentSourceLabel(source) ?? source);
	}

	/** What waits behind the chat's turn: queued prompts and subagents at work, as quiet chips before the model. */
	private renderLoad(template: IHomeTemplate, session: IAgentSessionMeta): void {
		const load = this.host.sessionLoad(session.id);
		if (load.queued) {
			const chip = append(template.subLoad, $('span.load-chip.queued'));
			chip.appendChild(renderIcon(Codicon.listOrdered));
			append(chip, $('span')).textContent = String(load.queued);
			setAgentTooltip(chip, load.queued === 1
				? localize('voltAgent.home.load.queuedOne', "1 prompt queued")
				: localize('voltAgent.home.load.queued', "{0} prompts queued", load.queued));
		}
		if (load.agents) {
			const chip = append(template.subLoad, $('span.load-chip.agents'));
			chip.appendChild(renderIcon(Codicon.typeHierarchySub));
			append(chip, $('span')).textContent = String(load.agents);
			setAgentTooltip(chip, load.agents === 1
				? localize('voltAgent.home.load.agentsOne', "1 subagent at work")
				: localize('voltAgent.home.load.agents', "{0} subagents at work", load.agents));
		}
	}

	private renderPrBadge(template: IHomeTemplate, session: IAgentSessionMeta, badge: IAgentPrBadge, parent: HTMLElement): void {
		const pill = append(parent, $(`span.volt-agent-home-pr.state-${badge.state}`));
		pill.appendChild(renderIcon(badge.kind === 'stack' ? Codicon.layers : prBadgeIcon(badge.state)));
		append(pill, $('span')).textContent = badge.kind === 'multi' ? `#${badge.number} +${badge.count - 1}` : badge.kind === 'stack' ? `${badge.count}` : `#${badge.number}`;
		if (badge.checks) {
			append(pill, $(`span.checks.check-${badge.checks}`));
		}
		if (badge.link.watch) {
			append(pill, renderIcon(Codicon.eye)).classList.add('watch');
		}
		// No tooltip: the row's hover card already lists its pull requests.
		const snapshot = badge.link.snapshot;
		pill.setAttribute('aria-label', snapshot
			? `#${snapshot.number} ${snapshot.title}`
			: localize('voltAgent.home.prLinked', "Pull request #{0}", badge.number));
		template.elementDisposables.add(addDisposableListener(pill, 'mousedown', e => e.stopPropagation()));
		template.elementDisposables.add(addDisposableListener(pill, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.openPullRequest(session.id, badge);
		}));
	}

	/** The hover actions float over the row's end; fade the title where they would cover it. */
	private fadeNameUnderActions(template: IHomeTemplate): void {
		const cover = template.name.getBoundingClientRect().right - template.actions.getBoundingClientRect().left + 4;
		template.container.classList.toggle('actions-cover-name', cover > 0);
		template.container.style.setProperty('--volt-home-name-cover', `${Math.max(0, Math.round(cover))}px`);
	}

	private renderStatusBadge(host: HTMLElement, badge: IAgentHomeStatusBadge): void {
		host.classList.add(`kind-${badge.kind}`);
		append(host, $('span.status-icon')).appendChild(statusBadgeIcon(badge.kind));
		append(host, $('span.status-label')).textContent = badge.label;
	}

	private renderRowAction(template: IHomeTemplate, button: HTMLButtonElement, label: string, run: (button: HTMLButtonElement) => void, ...content: HTMLElement[]): void {
		button.replaceChildren(...content);
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		template.elementDisposables.add(addDisposableListener(button, 'mousedown', e => e.stopPropagation()));
		template.elementDisposables.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			run(button);
		}));
	}

	disposeElement(_node: ITreeNode<AgentHomeElement, void>, _index: number, template: IHomeTemplate): void {
		template.elementDisposables.clear();
	}

	disposeTemplate(template: IHomeTemplate): void {
		template.elementDisposables.dispose();
		template.checkbox.dispose();
	}
}

function prBadgeIcon(state: IAgentPrBadge['state']): ThemeIcon {
	switch (state) {
		case 'open': return Codicon.gitPullRequest;
		case 'draft': return Codicon.gitPullRequestDraft;
		case 'merged': return Codicon.gitMerge;
		case 'closed': return Codicon.gitPullRequestClosed;
	}
}

/** The glyph in a status badge: drawn rings for most states, codicons for Interrupted and Stopped. */
function statusBadgeIcon(kind: AgentHomeStatusBadgeKind): HTMLElement {
	switch (kind) {
		case 'input':
		case 'working':
		case 'woke':
		case 'done':
		case 'draft':
		case 'limited':
		case 'failed':
			return createHomeStatusBadgeIcon(kind);
		case 'interrupted': return renderIcon(Codicon.debugPause);
		// The same square as the transcript's "Stopped" marker.
		case 'stopped': return renderIcon(Codicon.debugStop);
		case 'imported': return renderIcon(Codicon.cloudDownload);
		default: {
			const unexpected: never = kind;
			return unexpected;
		}
	}
}

/** Headers sit flush; agent tabs under a project or time/status group step in once (~6px). */
function rowLevel(element: AgentHomeElement): number {
	switch (element.type) {
		case 'runGroup':
			return 1;
		case 'session':
			// A run steps in past its group's icon, so it reads as part of that group.
			return 1 + 3 * (element.sideDepth ?? 0);
		case 'subgroup':
		case 'more':
		case 'ticket':
		case 'sessionItem':
			return 1;
		case 'newChat':
		case 'action':
		case 'section':
		case 'folder':
		case 'bucket':
		case 'group':
		case 'empty':
		case 'cloudHeader':
		case 'cloud':
			return 0;
		default: {
			const unexpected: never = element;
			return unexpected;
		}
	}
}

function elementLabel(element: AgentHomeElement): string {
	switch (element.type) {
		case 'newChat': return localize('voltAgent.home.newChat', "New Chat");
		case 'action': return actionSpec(element.id).label;
		case 'section': return agentHomeSectionLabel(element.key);
		case 'folder': return element.project.label;
		case 'bucket': return element.label;
		case 'group': return agentHomeGroupLabel(element.id);
		case 'runGroup': return localize('voltAgent.home.runGroupRow', "{0}, {1}", element.group.session.title, element.group.summary);
		case 'session': {
			if (element.runMember) {
				return localize('voltAgent.home.runMemberRow', "{0}, {1}", element.runMember.label, element.runMember.statusLabel);
			}
			const title = element.session.title || localize('voltAgent.home.untitled', "New Agent");
			return element.session.turnCount === 0
				? localize('voltAgent.home.draftRow', "{0}, Draft", title)
				: title;
		}
		case 'subgroup': return localize('voltAgent.home.subgroupRow', "{0}, {1}", element.label, element.count);
		case 'more': return localize('voltAgent.home.showMore', "Show more");
		case 'cloudHeader': return localize('voltAgent.home.cloud', "Cloud");
		case 'cloud': return element.task.title;
		case 'ticket': return element.label;
		case 'sessionItem': return element.detail ? localize('voltAgent.home.sessionItemRow', "{0}, {1}", element.label, element.detail) : element.label;
		case 'empty': return element.filtered
			? localize('voltAgent.home.noMatches', "No agents match these filters")
			: localize('voltAgent.home.noAgents', "No agents yet");
		default: {
			const unexpected: never = element;
			return unexpected;
		}
	}
}

class AgentHomeAccessibilityProvider implements IListAccessibilityProvider<AgentHomeElement> {
	getWidgetAriaLabel(): string {
		return localize('voltAgent.home.list', "Agent Home");
	}

	getAriaLabel(element: AgentHomeElement): string {
		return elementLabel(element);
	}
}

function actionSpec(id: AgentHomeActionId): { readonly label: string; readonly icon: ThemeIcon } {
	switch (id) {
		case 'search':
			return { label: localize('voltAgent.home.search', "Search"), icon: Codicon.search };
		case 'automations':
			return { label: localize('voltAgent.home.automations', "Automations"), icon: Codicon.zap };
		case 'customize':
			return { label: localize('voltAgent.home.customize', "Customize"), icon: Codicon.extensions };
		default: {
			const unexpected: never = id;
			return unexpected;
		}
	}
}

function sameRepo(a: IAgentRepoInfo | undefined, b: IAgentRepoInfo | undefined): boolean {
	return a?.id === b?.id && a?.name === b?.name && a?.owner === b?.owner && a?.branch === b?.branch && a?.root.toString() === b?.root.toString();
}

/** The VS Code pane header's height (paneview.ts). */
const PANE_HEADER_HEIGHT = 22;
/** Smallest an open group can be dragged to, while it has that many rows. */
const PANE_MIN_BODY = 2 * ROW_HEIGHT;
/** Which groups are open, by pane id; a group without an entry starts as the list model says. */
const AGENT_HOME_PANES_STORAGE_KEY = 'volt.agent.home.panes';
/** The same, for Related Chats in the right sidebar: its groups and filters are its own. */
const RELATED_CHATS_PANES_STORAGE_KEY = 'volt.agent.relatedChats.panes';
const RELATED_CHATS_VIEW_STORAGE_KEY = 'volt.agent.relatedChats.view';
/** The same, for the Inbox, and where its groups were scrolled to. */
const AGENT_INBOX_PANES_STORAGE_KEY = 'volt.agent.inbox.panes';
const AGENT_INBOX_SCROLL_STORAGE_KEY = 'volt.agent.inbox.scroll';

/** Which place the agent list shows ('inbox', 'chats', 'automations', 'library', ...). */
export const VOLT_AGENT_PLACE_CONTEXT = new RawContextKey<string>('voltAgentPlace', 'chats', localize('voltAgentPlace', "The place the agent sidebar shows, such as inbox, chats or library."));
export const OPEN_INBOX_COMMAND_ID = 'volt.inbox.open';
/** Opens the agent list on every chat (the rail's Tasks), from wherever it was. */
export const OPEN_CHATS_COMMAND_ID = 'volt.chats.open';
export const OPEN_LIBRARY_COMMAND_ID = 'volt.library.open';

/** The command an icon runs, for the shortcut in its tooltip; footer actions name their own. */
const ICON_COLUMN_COMMANDS: Readonly<Record<string, string | undefined>> = {
	'volt.library': OPEN_LIBRARY_COMMAND_ID,
};

/** What Tasks and the Inbox each keep for themselves while the other one shows. */
interface IAgentHomePlaceState {
	readonly rowFolds: Map<string, boolean>;
	readonly limits: Map<string, number>;
	/** How far each group is scrolled, by pane id. */
	readonly scroll: Map<string, number>;
}

/** An agent list's rows have the keyboard (set on each group's list): the row shortcuts apply. */
export const AgentHomeListFocusContext = new RawContextKey<boolean>('voltAgentHomeListFocus', false);
export const RENAME_AGENT_CHAT_COMMAND_ID = 'volt.agent.home.renameChat';
export const ARCHIVE_AGENT_CHAT_COMMAND_ID = 'volt.agent.home.archiveChat';
const OPEN_AGENT_CHAT_IN_NEW_WINDOW_FROM_LIST_COMMAND_ID = 'volt.agent.home.openChatInNewWindow';

export interface IAgentHomePaneOptions {
	/**
	 * Related Chats in the right sidebar: only one project's chats ({@link AgentHomePane.setScope}), with a
	 * search field that narrows the list. No project rows, Cloud, Open Workspace or footer.
	 */
	readonly scoped?: boolean;
}

/** Every group folded: this headerless pane takes the space above them, so their headers sit at the bottom. */
class AgentHomeSpacerPane extends Pane {
	constructor() {
		super({ title: '', expanded: true, minimumBodySize: 0, maximumBodySize: 0 });
		this.element.classList.add('volt-agent-home-pane-spacer');
		this.render();
		this.headerVisible = false;
		this.collapsible = false;
	}

	/** Takes the free space (no group open), or none. */
	fill(on: boolean): void {
		const max = on ? Number.POSITIVE_INFINITY : 0;
		if (this.maximumBodySize !== max) {
			this.maximumBodySize = max;
		}
	}

	protected renderHeader(): void { }
	protected renderBody(): void { }
	protected layoutBody(): void { }
}

/**
 * One top-level group of the list (Pinned, Today, Working, Done, Settled, a project section, Cloud):
 * a VS Code pane like Source Control's, with its own list. The header folds it; open groups share
 * the height, and folded ones keep only their header.
 */
class AgentHomeSectionPane extends Pane {
	tree: WorkbenchObjectTree<AgentHomeElement> | undefined;
	private readonly treeStore = this._register(new DisposableStore());
	private readonly headerStore = this._register(new DisposableStore());
	private headerRow: HTMLElement | undefined;
	private twist: HTMLElement | undefined;
	private label: HTMLElement | undefined;
	/** The header's mark: the tree for a group the user made, a ticket's circle for a ticket's group. */
	private mark: HTMLElement | undefined;
	private count: HTMLElement | undefined;
	private add: HTMLButtonElement | undefined;
	/** The … on a group the user made: Rename, Delete. */
	private more: HTMLButtonElement | undefined;
	/** The name as a field while the group is renamed; the header's label is left alone meanwhile. */
	private readonly renameStore = this._register(new MutableDisposable());

	constructor(
		readonly id: string,
		private groupElement: AgentHomeElement,
		private nodes: readonly IAgentHomeNode[],
		expanded: boolean,
		private readonly host: AgentHomePane,
	) {
		super({ title: elementLabel(groupElement), expanded: expanded || isNoGroup(groupElement), minimumBodySize: 0 });
		this.element.classList.add('volt-agent-home-pane');
		this.syncSubgroups();
		this.render();
		this.syncHeader();
		this._register(this.onDidChangeExpansionState(open => {
			// A folder's mark opens and closes with it.
			if (this.mark?.classList.contains('folder-mark')) {
				this.mark.dataset.kind = open ? 'folder-open' : 'folder';
				this.mark.replaceChildren(renderIcon(open ? Codicon.folderOpened : Codicon.folder));
			}
			host.onPaneExpansion(this, open);
		}));
	}

	/** The group's own element: the header row of the single list this replaced. */
	get group(): AgentHomeElement {
		return this.groupElement;
	}

	/** Rows in the open list; a folded group has none drawn. */
	get contentHeight(): number {
		// The list counts its top gap in its content height (RangeMap.size) but not its bottom one; a
		// group with no rows has neither.
		const rows = (this.tree?.contentHeight ?? 0) - GROUP_ROWS_GAP + this.landingHeight;
		return rows > 0 ? rows + 2 * GROUP_ROWS_GAP : 0;
	}

	/** Room for a chat dragged over this group from another one: the list grows by its row while it is shown landing here. */
	private landingHeight = 0;

	setLandingHeight(height: number): void {
		if (this.landingHeight !== height) {
			this.landingHeight = height;
			this.host.scheduleBalance();
		}
	}

	/** The chats under the "then by" header `subId` of the open list, in the order shown; undefined without that header. */
	sessionsUnder(subId: string): IAgentSessionMeta[] | undefined {
		const header = this.nodes.find(node => node.element.type === 'subgroup' && node.element.key.endsWith(`/${subId}`));
		return header?.children?.flatMap(node => node.element.type === 'session' && !node.element.runMember ? [node.element.session] : []);
	}

	/** The chats listed at the top level of the open list, in the order shown; undefined when the list nests them (run groups, folders). */
	get listedSessions(): IAgentSessionMeta[] | undefined {
		const sessions: IAgentSessionMeta[] = [];
		for (const node of this.nodes) {
			if (node.element.type === 'session' && !node.element.runMember) {
				sessions.push(node.element.session);
			} else if (node.element.type !== 'more' && node.element.type !== 'empty' && node.element.type !== 'ticket') {
				return undefined;
			}
		}
		return sessions;
	}

	update(group: AgentHomeElement, nodes: readonly IAgentHomeNode[], reinsert: boolean): void {
		this.groupElement = group;
		this.nodes = nodes;
		this.syncSubgroups();
		this.syncHeader();
		this.renderHeaderContent();
		if (!this.tree) {
			return;
		}
		// Row heights are measured when rows are inserted: switching one and two lines inserts them again.
		if (reinsert) {
			this.tree.setChildren(null, []);
		}
		this.tree.setChildren(null, nodes.map(toTreeElement));
		this.syncRowHeights();
		this.tree.rerender();
	}

	/**
	 * Chats in none of the user's groups list without a "No Group" header, always open, after the
	 * groups. The pane stays so a chat dropped on its rows still leaves its group.
	 */
	private syncHeader(): void {
		const headerless = isNoGroup(this.groupElement);
		if (headerless) {
			this.setExpanded(true);
		}
		this.collapsible = !headerless;
		this.headerVisible = !headerless;
	}

	/** With "then by" headers in the list, each header's chats hang on a tree line under it (agentHomePane.css). */
	private syncSubgroups(): void {
		this.element.classList.toggle('has-subgroups', this.nodes.some(node => node.element.type === 'subgroup'));
	}

	/** A row gains or loses its summary line between rebuilds (a first reply, the Show menu): give each row its height. */
	syncRowHeights(): void {
		const tree = this.tree;
		if (!tree) {
			return;
		}
		const walk = (nodes: readonly IAgentHomeNode[]) => {
			for (const node of nodes) {
				if (node.element.type === 'session' && tree.hasElement(node.element)) {
					tree.updateElementHeight(node.element, this.host.rowHeight(node.element));
				}
				if (node.children) {
					walk(node.children);
				}
			}
		};
		walk(this.nodes);
	}

	/** Sets the body's height range, widening before narrowing so the range is never empty. */
	bound(min: number, max: number): void {
		if (min > this.maximumBodySize) {
			this.maximumBodySize = max;
			this.minimumBodySize = min;
			return;
		}
		if (this.minimumBodySize !== min) {
			this.minimumBodySize = min;
		}
		if (this.maximumBodySize !== max) {
			this.maximumBodySize = max;
		}
	}

	/** The chat's row in this group, drawn or not. */
	findSession(id: string): AgentHomeElement | undefined {
		const walk = (nodes: readonly IAgentHomeNode[]): AgentHomeElement | undefined => {
			for (const node of nodes) {
				if (node.element.type === 'session' && node.element.session.id === id) {
					return node.element;
				}
				const nested = node.children && walk(node.children);
				if (nested) {
					return nested;
				}
			}
			return undefined;
		};
		return walk(this.nodes);
	}

	/** The header row: where a drop that needs a pick (Snoozed) opens its menu. */
	get headerElement(): HTMLElement {
		return this.headerRow ?? this.element;
	}

	protected renderHeader(container: HTMLElement): void {
		container.classList.add('volt-agent-home-pane-header');
		// A chat dragged onto the header moves to this group; a folded group opens after a short hover.
		// A group the user made drags by its header, to another place among the groups.
		this._register(addDisposableListener(container, 'dragstart', e => {
			const groupId = chatGroupIdOf(this.groupElement);
			if (groupId === undefined || isHTMLElement(e.target) && e.target.closest('input')) {
				e.preventDefault();
				return;
			}
			this.host.onGroupDragStart(groupId, e, this.headerRow, this.element.querySelectorAll<HTMLElement>('.volt-agent-home-pane-list .volt-agent-home-row.is-session'));
		}));
		this._register(addDisposableListener(container, 'dragover', e => this.host.onHeaderDragOver(this, e)));
		this._register(addDisposableListener(container, 'dragleave', e => {
			if (!(e.relatedTarget instanceof Node && container.contains(e.relatedTarget))) {
				this.host.onDropTargetLeave();
			}
		}));
		this._register(addDisposableListener(container, 'drop', e => this.host.onHeaderDrop(this, e)));
		// A group the user made: right-click for Rename and Delete.
		this._register(addDisposableListener(container, 'contextmenu', e => {
			const groupId = chatGroupIdOf(this.groupElement);
			if (groupId !== undefined) {
				e.preventDefault();
				e.stopPropagation();
				this.host.showChatGroupMenu(groupId, { x: e.clientX, y: e.clientY });
			}
		}));
		const row = append(container, $('.volt-agent-home-row.is-group.is-collapsible'));
		this.twist = append(append(row, $('span.icon')), $('span.twist'));
		this.mark = append(row, $('span.group-mark'));
		this.mark.appendChild(renderIcon(Codicon.listTree));
		this.label = append(row, $('span.name'));
		this.count = append(row, $('span.meta'));
		const more = append(row, $('button.group-more.hidden')) as HTMLButtonElement;
		more.type = 'button';
		more.tabIndex = -1;
		more.appendChild(renderIcon(Codicon.ellipsis));
		this.more = more;
		const add = append(row, $('button.add.hidden')) as HTMLButtonElement;
		add.type = 'button';
		add.tabIndex = -1;
		add.appendChild(renderIcon(Codicon.add));
		this.add = add;
		this.headerRow = row;
		this.renderHeaderContent();
	}

	protected override updateHeader(): void {
		super.updateHeader();
		this.twist?.replaceChildren(renderIcon(this.isExpanded() ? Codicon.chevronDown : Codicon.chevronRight));
	}

	private renderHeaderContent(): void {
		const row = this.headerRow;
		const add = this.add;
		if (!row || !add || !this.label || !this.count) {
			return;
		}
		this.headerStore.clear();
		const group = this.groupElement;
		row.classList.remove('group-working', 'group-settled', 'group-snooze');
		if (group.type === 'group') {
			row.classList.add(`group-${group.id}`);
		}
		if (!this.renameStore.value) {
			this.label.textContent = elementLabel(group);
		}
		const chatGroupId = chatGroupIdOf(group);
		this.element.classList.toggle('chat-group', chatGroupId !== undefined);
		// Every group leads with a mark: a ticket's group its open circle, a group the user made the tree
		// mark, a built-in group its status (Working, Done, Settled...) or a folder.
		const ticketGroup = chatGroupId?.startsWith('ticket:') ?? false;
		const groupKey = 'id' in group && typeof group.id === 'string' ? group.id : group.type;
		// A group the user made is a folder, open while the group is.
		const open = this.isExpanded();
		const markKind = chatGroupId === undefined ? `status:${groupKey}` : ticketGroup ? 'ticket' : open ? 'folder-open' : 'folder';
		if (this.mark && this.mark.dataset.kind !== markKind) {
			this.mark.dataset.kind = markKind;
			this.mark.classList.toggle('ticket-mark', ticketGroup);
			this.mark.classList.toggle('status-mark', chatGroupId === undefined);
			this.mark.classList.toggle('folder-mark', chatGroupId !== undefined && !ticketGroup);
			this.mark.replaceChildren(chatGroupId === undefined ? renderHomeGroupMark(this.mark.ownerDocument, groupKey) : ticketGroup ? createHomeStatusMark(this.mark.ownerDocument, 'ticket')! : renderIcon(open ? Codicon.folderOpened : Codicon.folder));
		}
		const paneHeader = this.headerRow?.closest<HTMLElement>('.pane-header');
		if (chatGroupId !== undefined) {
			paneHeader?.setAttribute('draggable', 'true');
		} else {
			paneHeader?.removeAttribute('draggable');
		}
		const more = this.more;
		if (more) {
			more.classList.toggle('hidden', chatGroupId === undefined);
			if (chatGroupId !== undefined) {
				const moreLabel = localize('voltAgent.home.chatGroup.more', "Group Actions");
				more.setAttribute('aria-label', moreLabel);
				setAgentTooltip(more, moreLabel);
				// Handled here, not as a click on the header: the default is prevented so the group does not fold.
				this.headerStore.add(addDisposableListener(more, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					this.host.showChatGroupMenu(chatGroupId, more);
				}));
			}
		}
		const count = group.type === 'bucket' || group.type === 'group' || group.type === 'cloudHeader' ? group.count : undefined;
		this.count.textContent = count === undefined ? '' : String(count);
		// Group headers read by their label alone: no icon at the right end.
		// The header's +: only the projects section has one (it adds a project); chat groups (Pinned, Done, Settled) have none.
		const addsProject = group.type === 'section' && !!group.add;
		add.classList.toggle('hidden', !addsProject);
		if (!addsProject) {
			return;
		}
		setAgentTooltip(add, localize('voltAgent.home.newProject', "New Project"));
		// Handled here, not as a click on the header: the default is prevented so the group does not fold.
		this.headerStore.add(addDisposableListener(add, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.host.addProject(add);
		}));
	}

	/**
	 * The header's name as a field, in place: Enter or leaving it saves, Escape keeps the old name
	 * (`done` gets undefined). The header's own keys and clicks (fold, drop) stay out of the field.
	 */
	startRename(value: string, done: (name: string | undefined) => void): void {
		const label = this.label;
		if (!label) {
			return;
		}
		const store = new DisposableStore();
		this.renameStore.value = store;
		this.headerRow?.classList.add('renaming');
		const input = $('input.rename-input') as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.value = value;
		input.setAttribute('aria-label', localize('voltAgent.home.chatGroup.nameLabel', "Group name"));
		label.replaceChildren(input);
		let finished = false;
		const finish = (name: string | undefined) => {
			if (finished) {
				return;
			}
			finished = true;
			this.renameStore.clear();
			this.headerRow?.classList.remove('renaming');
			label.textContent = elementLabel(this.groupElement);
			done(name);
		};
		store.add(addDisposableListener(input, 'keydown', e => {
			e.stopPropagation();
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				finish(input.value);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(undefined);
			}
		}));
		store.add(addDisposableListener(input, 'blur', () => finish(input.value)));
		for (const type of ['keyup', 'keypress', 'mousedown', 'click', 'dblclick', 'contextmenu']) {
			store.add(addDisposableListener(input, type, e => e.stopPropagation()));
		}
		input.focus();
		input.setSelectionRange(0, input.value.length, 'backward');
		input.scrollLeft = 0;
	}

	protected renderBody(container: HTMLElement): void {
		const list = append(container, $('.volt-agent-home-pane-list'));
		this.tree = this.host.createPaneTree(list, this.treeStore, this);
		this.tree.setChildren(null, this.nodes.map(toTreeElement));
		this.treeStore.add(this.tree.onDidChangeContentHeight(() => this.host.scheduleBalance()));
	}

	protected layoutBody(height: number, width: number): void {
		this.tree?.layout(height, width);
	}
}

export class AgentHomePane extends Disposable {

	readonly element: HTMLElement;
	private readonly nav: HTMLElement;
	private navFilter: HTMLButtonElement | undefined;
	/** Where the header's and footer's slot items go, and the buttons placed there now. */
	private headerSlot: Comment | undefined;
	private footerSlot: Comment | undefined;
	/** VS Code's activity bar at the left edge: shown while its slots hold an item. */
	private readonly activityBar: HTMLElement;
	private readonly activityTopSlot: Comment;
	private readonly activityBottomSlot: Comment;
	/** Plugin buttons, drag and drop between slots, plugin sections (the agent list only). */
	private readonly pluginUi: IVoltPluginUiService | undefined;
	private slotButtons: HTMLButtonElement[] = [];
	private readonly slotStore = this._register(new DisposableStore());
	private readonly treeContainer: HTMLElement;
	private sections: AgentHomeSections | undefined;
	/** "...", overflow, arrow keys and the menu of the icon column (the agent list only). */
	private iconColumn: AgentIconColumn | undefined;
	/** The list shows only what needs the user or is new: the Inbox, with its own view and folds. */
	private inbox = false;
	private readonly inboxService: IAgentInboxService | undefined;
	/** The chats the Inbox listed at its last build: the one being read keeps its row, where it was. */
	private inboxShown: ReadonlyMap<string, IAgentInboxEntry> = new Map();
	/** The chat that is still listed only because it is open. */
	private inboxHeld: string | undefined;
	/** "You're all caught up", over the empty Inbox. */
	private inboxEmpty: { readonly element: HTMLElement; readonly title: HTMLElement; readonly detail: HTMLElement } | undefined;
	private inboxMarkRead: HTMLButtonElement | undefined;
	private inboxFilter: HTMLButtonElement | undefined;
	/** The folds, revealed rows and scroll of the place (Inbox or Tasks) not on screen. */
	private otherPlace: IAgentHomePlaceState = { rowFolds: new Map(), limits: new Map(), scroll: new Map() };
	/** Where each group's list is scrolled to once its rows are in. */
	private scrollAfterBuild: ReadonlyMap<string, number> | undefined;
	/** The groups, as Source Control's views: folded headers stack, open groups share the height. */
	private readonly paneView: PaneView;
	private readonly spacer: AgentHomeSpacerPane;
	private panes: AgentHomeSectionPane[] = [];
	/** Groups the user opened or folded, by pane id. */
	private paneExpanded: Map<string, boolean>;
	/** What the open groups were last sized for; sizes are set again only when it changes. */
	private balanceKey = '';
	private balanceQueued = false;
	/** The list's size as the resize observer last saw it. */
	private measuredSize: { readonly height: number; readonly width: number } | undefined;
	private readonly hover = this._register(new AgentTooltip());
	private readonly repoResolver: AgentRepoResolver;
	/** Repository facts by folder path; filled in the background and applied on the next refresh. */
	private readonly repos = new Map<string, IAgentRepoInfo>();
	/** Rows revealed by "More", per group. */
	private limits = new Map<string, number>();
	private readonly repoRefresh = this._register(new RunOnceScheduler(() => void this.refresh(), 50));
	/** Events that land in the same frame (a chat switch fires several) share one rebuild. */
	private readonly refreshFrame = this._register(new MutableDisposable());
	/** Redraws the rows on screen (the open chat's highlight) on the next frame, ahead of a full refresh. */
	private readonly rowsFrame = this._register(new MutableDisposable());
	/** A chat opened on the press; the click that completes the press does not open it again. */
	private pressed: { readonly element: AgentHomeElement; readonly at: number } | undefined;
	/** The chat dragged from a row, while the drag lasts, and the group (row `folderKey`) it was dragged from. */
	private dragged: IAgentSessionMeta | undefined;
	private draggedFrom: string | undefined;
	/** Chat ids in the order they were dragged into; the list follows it under Manual chat order. */
	private manualOrder: string[];
	/** Every chat of each reorderable group as last built, in the order shown (see IAgentHomeTreeOptions.groupMembers). */
	private groupMembers = new Map<string, readonly string[]>();
	/** Groups the user made, with the chats dragged into each (the agent list only, not Related Chats). */
	private chatGroups: IAgentHomeChatGroup[] = [];
	/** A group just made: its header opens as a name field once the list has drawn it. */
	private renameGroupAfterBuild: string | undefined;
	/** Where the dragged chat would land, drawn in a group's list (see showDropGap). */
	private dropGap: { readonly key: string; readonly list: HTMLElement; readonly slot: HTMLElement; readonly pane: AgentHomeSectionPane } | undefined;
	private readonly dropGapLeave = this._register(new MutableDisposable());
	private readonly dropGlowLeave = this._register(new MutableDisposable());
	/** The dragged row's height, for the opening it leaves in another group's list. */
	private draggedHeight: number | undefined;
	/** The dragged row as drawn when the drag began. */
	private draggedRowCopy: HTMLElement | undefined;
	private readonly dragCleanup = this._register(new MutableDisposable());
	/** The group under a dragged chat that would take it; highlighted with `drop-target`. */
	private dropPane: AgentHomeSectionPane | undefined;
	private readonly dropPaneLeave = this._register(new MutableDisposable());
	/** A folded group the drag rests on opens after {@link DROP_EXPAND_DELAY_MS}. */
	private readonly dropExpand = this._register(new MutableDisposable());
	/**
	 * The arrows' chat: one opens at a time, and a held arrow opens only where it stops. `target` is
	 * the last chat reached, until the opens catch up with it; `focusChat` puts the keyboard in it.
	 */
	private browsing: { pending: string | undefined; opening: boolean; target: string | undefined; focusChat: boolean } = { pending: undefined, opening: false, target: undefined, focusChat: false };
	/** Recently opened folders, read once and again only when that list changes. */
	private recents: Promise<readonly (IRecentFolder | IRecentWorkspace)[]> | undefined;
	private refreshSeq = 0;
	/** Each chat's summary as last drawn: a change animates once. */
	private readonly rowMemory = new Map<string, { readonly text: string; readonly working: boolean; readonly swappedAt: number; readonly endedAt: number }>();
	/** The Cloud rows' menu opens beside the list. */
	private readonly cloudMenu: AgentCloudTaskMenu;
	private readonly cloudAnchor: HTMLElement;
	private viewState: IAgentHomeViewState;
	/** Chats with a parent whose orchestration was asked for, to learn if they are subagents. */
	private readonly checkedSubagents = new Set<string>();
	/** Each chat's subagents and side chats, listed under it (see splitChildChats). */
	private childChats: ReadonlyMap<string, IAgentChildChats> = new Map();
	/** What each project folder can run (npm, Go, Make, Cargo), read in the background (see projectScriptsOf); none while unread. */
	private readonly projectScripts = new Map<string, { readonly readAt: number; readonly groups: readonly IProjectScriptGroup[] }>();
	private readonly projectScriptsReading = new Set<string>();
	/** Whether each chat's row, and each fold under it, was last folded (see {@link foldKey}). */
	private rowFolds = new Map<string, boolean>();
	/** The files each chat produced, with their versions. */
	private readonly artifacts: IAgentArtifactService;
	private readonly artifactActions: IAgentArtifactActions;
	/** Desktop only: pull requests linked to chats. */
	private readonly pullRequests: IAgentPullRequestService | undefined;
	/** Desktop only: prompts sent to several models at once. */
	private readonly runGroups: IAgentRunGroupService | undefined;
	private readonly scratchLinks: IScratchSessionLinks | undefined;
	private readonly scratchBoards: IScratchBoardService | undefined;
	private readonly canvases: IVoltCanvasService | undefined;
	/** Each chat's design canvases, newest first (the canvas service lists them from disk: read once, then on each change). */
	private designs = new Map<string, ICanvasDoc[]>();
	private designsLoad = 0;
	/** Whether the tree was last built with two-line agent tabs; their height changes with it. */
	private builtTwoLine: boolean | undefined;
	/** {@link homeTreeSignature} of the tree last set (undefined: set it again next time). */
	private builtSignature: string | undefined;
	/** Chats the orchestrator sees busy: a turn starting or running, or subagents still at work. */
	private live = new Map<string, AgentHomeWorkState>();
	/**
	 * The agent tab whose title is a field, and the text typed so far. `selectAll` is spent by the
	 * first draw. Rebuilds wait while it lasts ({@link refreshAfterRename}): they would redraw the field.
	 */
	private rename: { readonly id: string; value: string; selectAll: boolean } | undefined;
	private refreshAfterRename = false;
	/** Names saved from a row and not yet in history: the row shows them instead of the old title. */
	private readonly savingTitles = new Map<string, string>();
	/** Related Chats: one project's chats only. */
	private readonly scoped: boolean;
	/** The list's footer (Settings, Usage, ...); none in a scoped list. */
	private footer: HTMLElement | undefined;
	private footerRegistered = false;
	/** The project Related Chats lists, and its name. */
	private scope: { readonly root: URI; readonly name: string } | undefined;
	/** What the Related Chats search field holds, trimmed. */
	private query = '';
	private searchInput: HTMLInputElement | undefined;
	/** Each chat's last message for its hover card, and the chat's `updatedAt` it was read at. */
	private readonly lastMessages = new Map<string, { readonly updatedAt: number; readonly text: string }>();
	private readonly readingLastMessage = new Set<string>();
	/** Draws the last message's markdown; made the first time a card shows one. */
	private markdownRenderer: MarkdownRenderer | undefined;
	/** Selection mode (Select Chats): the chats checked so far, in the order they were checked. None while not selecting. */
	private selection: Set<string> | undefined;
	/** The chat a Shift-click's range starts from: the one picked last. */
	private selectionAnchor: string | undefined;
	/** "{n} selected", Open in New Window and Cancel, under the list while selecting. */
	private readonly selectBar: HTMLElement;
	private readonly selectCount: HTMLElement;
	private readonly selectOpen: Button;

	constructor(
		parent: HTMLElement,
		options: IAgentHomePaneOptions,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IFileService fileService: IFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@ILabelService private readonly labelService: ILabelService,
		@IWorkspaceContextService private readonly workspaceService: IWorkspaceContextService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentCloudTasksService private readonly cloud: IAgentCloudTasksService,
		@IVoltSessionContextService private readonly voltSessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly agentWorkspace: IAgentWorkspaceService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
		@IStorageService private readonly storageService: IStorageService,
		@IVoltProjectsService private readonly voltProjects: IVoltProjectsService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAgentThreadLifecycleService private readonly lifecycle: IAgentThreadLifecycleService,
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@IVoltSlotService private readonly slotService: IVoltSlotService,
		@IAgentCloudMachinesService private readonly cloudMachines: IAgentCloudMachinesService,
	) {
		super();
		this.scoped = !!options.scoped;
		this.pluginUi = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltPluginUiService));
		this.inboxService = this.scoped ? undefined : this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentInboxService));
		if (this.inboxService) {
			this._register(this.inboxService.onDidChange(() => this.inbox && this.scheduleRefresh()));
		}
		livePanes.add(this);
		this._register(toDisposable(() => {
			livePanes.delete(this);
			placeChanged.fire();
		}));
		this._register(this.attention.onDidChange(() => this.scheduleRefresh()));
		this._register(this.voltProjects.onDidChange(() => this.scheduleRefresh()));
		this._register(this.runtime.onDidChangeCatalog(() => this.scheduleRefresh()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENT_HOME_WORKING_SECTION_SETTING)) {
				this.scheduleRefresh();
			}
		}));
		// Subagent chats are reached from their parent, not listed. Chats from before the history kept
		// that flag learn it once their orchestration is loaded; the history change refreshes the list.
		this._register(this.orchestrator.onDidChange(change => {
			for (const id of change.threads) {
				const thread = this.orchestrator.getThread(id);
				if (thread?.taskId && thread.parentId && !this.history.get(id)?.subagent) {
					this.history.pinSessionParent(id, thread.parentId, { subagent: true });
				}
			}
			// A turn starting or subagents finishing moves a chat in or out of Working before history says so.
			if (!sameLiveWork(this.live, agentHomeLiveWork(this.orchestrator.getState()))) {
				this.scheduleRefresh();
			}
		}));
		this.pullRequests = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentPullRequestService));
		if (this.pullRequests) {
			this._register(this.pullRequests.onDidChange(() => this.scheduleRefresh()));
		}
		this.artifacts = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentArtifactService));
		this.artifactActions = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentArtifactActions));
		this._register(this.artifacts.onDidChange(() => this.scheduleRefresh()));
		// A chat's changes waiting for review list under its row: the list follows Keep and Undo.
		const edits = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentEditsService));
		if (edits) {
			this._register(edits.onDidChange(() => this.scheduleRefresh()));
		}
		// A commit (or a revert in git) ends a file's change: the chat's changes row follows Source Control.
		const scm = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(ISCMService));
		if (scm) {
			const watched = this._register(new DisposableMap<object>());
			const watch = (repository: ISCMRepository) => {
				watched.set(repository, repository.provider.onDidChangeResources(() => this.scheduleRefresh()));
			};
			for (const repository of scm.repositories) {
				watch(repository);
			}
			this._register(scm.onDidAddRepository(repository => watch(repository)));
			this._register(scm.onDidRemoveRepository(repository => {
				watched.deleteAndDispose(repository);
				this.scheduleRefresh();
			}));
		}
		this.scratchLinks = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IScratchSessionLinks));
		// What a chat made or has open lists under its row (Designs, Scratch): the list follows them.
		this.scratchBoards = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IScratchBoardService));
		if (this.scratchLinks) {
			this._register(this.scratchLinks.onDidChange(() => this.scheduleRefresh()));
		}
		this.canvases = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltCanvasService));
		if (this.canvases) {
			this._register(this.canvases.onDidChange(change => {
				if (change.kind === 'doc') {
					this.loadDesigns();
				}
			}));
			this.loadDesigns();
		}
		this.runGroups = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentRunGroupService));
		if (this.runGroups) {
			this._register(this.runGroups.onDidChange(() => this.scheduleRefresh()));
		}
		this.repoResolver = new AgentRepoResolver(fileService);
		this.viewState = this.readViewState();
		this.manualOrder = this.readManualOrder();
		// Another window reordered its chats: this one follows.
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, AGENT_HOME_MANUAL_ORDER_STORAGE_KEY, this._store)(e => {
			if (!e.external) {
				return;
			}
			this.manualOrder = this.readManualOrder();
			this.scheduleRefresh();
		}));
		if (!this.scoped) {
			this.chatGroups = this.readChatGroups();
			this.keepGroupsInView();
			// Another window changed the groups: this one follows.
			this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, this._store)(e => {
				if (!e.external) {
					return;
				}
				this.chatGroups = this.readChatGroups();
				this.scheduleRefresh();
			}));
		}
		this.element = append(parent, $('.volt-agent-home'));
		this.element.classList.toggle('scoped', this.scoped);
		if (!this.scoped) {
			this.keepSingleHome(parent);
		}

		this.activityBar = append(this.element, $('.volt-agent-activity-bar.hidden'));
		this.activityBar.setAttribute('role', 'toolbar');
		this.activityBar.setAttribute('aria-orientation', 'vertical');
		this.activityBar.setAttribute('data-volt-tooltip-motion', 'slide');
		this.activityBar.setAttribute('aria-label', localize('voltAgent.activityBar', "Activity Bar"));
		const activityTop = append(this.activityBar, $('.volt-agent-activity-bar-top'));
		this.activityTopSlot = activityTop.appendChild(activityTop.ownerDocument.createComment('slot activityBar.top'));
		const activityBottom = append(this.activityBar, $('.volt-agent-activity-bar-bottom'));
		this.activityBottomSlot = activityBottom.appendChild(activityBottom.ownerDocument.createComment('slot activityBar.bottom'));

		this.nav = append(this.element, $('.volt-agent-home-nav'));
		this.installNav();
		if (this.inboxService) {
			this.installInboxTitle(append(this.element, $('.volt-agent-home-inbox-title')));
		}
		this.treeContainer = append(this.element, $('.volt-agent-home-tree'));
		if (this.inboxService) {
			const element = append(this.treeContainer, $('.volt-agent-home-inbox-empty'));
			element.setAttribute('role', 'status');
			this.inboxEmpty = { element, title: append(element, $('.title')), detail: append(element, $('.detail')) };
			this.otherPlace = { ...this.otherPlace, scroll: this.readInboxScroll() };
			this._register(this.storageService.onWillSaveState(() => this.storeInboxScroll()));
		}
		// A right-click on the list's empty space or a built-in group's header: New Chat and New Group. Chat rows,
		// project rows and the user's own groups have shown their menu by now.
		this._register(addDisposableListener(this.treeContainer, 'contextmenu', e => {
			if (e.defaultPrevented || this.scoped) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.hover.hide();
			const anchor = { x: e.clientX, y: e.clientY };
			this.contextMenuService.showContextMenu({
				getAnchor: () => anchor,
				getActions: () => [
					toAction({ id: 'volt.home.list.newChat', label: localize('voltAgent.home.newChat', "New Chat"), run: () => this.commandService.executeCommand(NEW_AGENT_COMMAND_ID) }),
					toAction({ id: 'volt.home.list.newGroup', label: localize('voltAgent.home.chatGroup.new', "New Group"), run: () => this.newChatGroup() }),
					...(this.iconColumn?.isOn('volt.fleet') ? [toAction({ id: 'volt.home.list.openFleet', label: localize('voltAgent.home.filter.openFleet', "Open Fleet"), run: () => this.commandService.executeCommand(OPEN_FLEET_COMMAND_ID) })] : []),
				].filter(action => !this.inbox || action.id !== 'volt.home.list.newGroup'),
			});
		}));
		// Pull Requests and Automations take the chats' place when their icon is picked (agentHomeSections.ts).
		if (!this.scoped) {
			this.sections = this._register(this.instantiationService.createInstance(AgentHomeSections, this.element));
			const place = this.instantiationService.invokeFunction(accessor => VOLT_AGENT_PLACE_CONTEXT.bindTo(accessor.get(IContextKeyService)));
			place.set(this.sections.section);
			placeChanged.fire();
			this._register(toDisposable(() => place.reset()));
			this._register(this.sections.onDidChange(section => {
				place.set(section);
				placeChanged.fire();
				// The Inbox is the chats list with a filter of its own, not a list in its place.
				this.element.classList.toggle('in-section', section !== 'chats' && section !== 'inbox');
				if (section === 'chats' || section === 'inbox') {
					this.setInbox(section === 'inbox');
				}
				this.fitSidebarToSection(section);
			}));
			this.iconColumn = this._register(this.instantiationService.createInstance(AgentIconColumn, {
				bar: this.activityBar,
				topMarker: this.activityTopSlot,
				bottom: activityBottom,
				sections: this.sections,
				pluginUi: this.pluginUi,
				item: id => this.slotItem(id, true),
				open: id => this.openSlotItem(id),
			}));
			// An extension was installed, removed, or its side bar got its first view: the icon column follows.
			this._register(this.sections.onDidChangeExtensionContainers(() => this.renderSlots()));
			// Once the window has laid out, the chats get the same room.
			const sections = this.sections;
			this._register(runWhenWindowIdle(getWindow(this.element), () => this.fitSidebarToSection(sections.section)));
		}
		// Leaving the list ends the cards' quick mode: back in it, the first row waits again. Crossing to
		// the card itself (to scroll its last message) is not leaving.
		this._register(addDisposableListener(this.treeContainer, 'mouseleave', e => {
			if (!(e.relatedTarget instanceof Node && this.hover.domNode.contains(e.relatedTarget))) {
				this.hover.cool();
				// A row that stayed only because the pointer was on it can go.
				if (this.inbox) {
					this.scheduleRefresh();
				}
			}
		}));
		// Between the list and the footer, so the footer stays where it is.
		this.selectBar = append(this.element, $('.volt-agent-home-select-bar.hidden'));
		this.selectBar.setAttribute('role', 'toolbar');
		this.selectOpen = this._register(createVoltButton(this.selectBar, 'primary'));
		// The count rides in the button as a round badge ahead of its label, not as text beside it.
		this.selectOpen.element.classList.add('monaco-text-button');
		this.selectCount = append(this.selectOpen.element, $('span.volt-agent-home-select-count'));
		this.selectCount.setAttribute('aria-hidden', 'true');
		append(this.selectOpen.element, $('span.volt-agent-home-select-label')).textContent = localize('voltAgent.home.openInNewWindow', "Open in New Window");
		this._register(this.selectOpen.onDidClick(() => this.openSelectedInNewWindow()));
		const cancel = this._register(createVoltButton(this.selectBar, 'ghost'));
		cancel.label = localize('voltAgent.home.cancelSelect', "Cancel");
		this._register(cancel.onDidClick(() => this.stopSelecting()));
		// Space checks the focused chat and Escape leaves selection mode; ahead of the list, which folds rows on Space.
		this._register(addDisposableListener(this.element, 'keydown', e => this.onSelectionKey(e), true));
		if (!this.scoped) {
			this.installSettingsButton(keybindingService);
		} else {
			this.renderSlots();
		}

		this.paneExpanded = this.readPaneState();
		this.paneView = this._register(new PaneView(this.treeContainer));
		this.spacer = this._register(new AgentHomeSpacerPane());
		this.paneView.addPane(this.spacer, 0);
		this._register(toDisposable(() => dispose(this.panes)));
		// Typing after a click goes to the chat's composer, as it did when the click moved the keyboard there.
		this._register(addDisposableListener(this.treeContainer, 'keydown', e => this.typeIntoComposer(e), true));

		this._register(this.workspacesService.onDidChangeRecentlyOpened(() => {
			this.recents = undefined;
			this.scheduleRefresh();
		}));
		this._register(this.workspaceService.onDidChangeWorkspaceFolders(() => this.scheduleRefresh()));
		this._register(this.workspaceService.onDidChangeWorkbenchState(() => this.scheduleRefresh()));
		this._register(this.history.onDidChange(() => this.scheduleRefresh()));
		// A sent prompt moves its chat to Working on the next frame, not when the window is next idle.
		this._register(onDidChangeSendingAgentChats(() => this.refreshNextFrame()));
		this._register(this.cloud.onDidChange(() => this.scheduleRefresh()));
		this.cloudAnchor = parent;
		this.cloudMenu = instantiationService.createInstance(AgentCloudTaskMenu);
		this._register(this.editorService.onDidEditorsChange(() => this.scheduleRefresh()));
		// The highlight moves in the task that draws the chat, so row and transcript change in one frame;
		// the rebuild waits until the window is idle.
		this._register(onDidChangeShownAgentChat(() => this.syncShownRows()));
		this._register(this.editorService.onDidActiveEditorChange(() => this.scheduleRefresh()));
		this._register(onDidChangeAgentToolEditors(() => this.scheduleRefresh()));
		this._register(this.voltSessionContext.onDidChangeProjects(() => this.scheduleRefresh()));
		this._register(this.voltSessionContext.onDidChangeActiveProject(() => {
			this.scheduleRowsRerender();
			this.scheduleRefresh();
		}));

		// Ages, "Working 2m" and snooze countdowns move with the clock, not with history events.
		const clock = getWindow(this.element).setInterval(() => this.rerenderRows(), CLOCK_TICK_MS);
		this._register(toDisposable(() => getWindow(this.element).clearInterval(clock)));

		// The observer's own size (the box without a border is what clientHeight/clientWidth report):
		// reading the element here lays the page out again after other observers changed it.
		const observer = new ResizeObserver(entries => {
			const box = entries.at(-1)?.borderBoxSize[0];
			this.layout(box ? { height: Math.round(box.blockSize), width: Math.round(box.inlineSize) } : undefined, true);
		});
		observer.observe(this.treeContainer);
		this._register(toDisposable(() => observer.disconnect()));
		void this.refresh();
	}

	/** A group's list: the same rows, clicks, keys and menus in every group. */
	createPaneTree(container: HTMLElement, store: DisposableStore, pane: AgentHomeSectionPane): WorkbenchObjectTree<AgentHomeElement> {
		const tree = store.add(this.instantiationService.createInstance(
			WorkbenchObjectTree<AgentHomeElement>,
			'AgentHome',
			container,
			new AgentHomeDelegate(this),
			[new AgentHomeRenderer(this, this.keybindingService)],
			{
				accessibilityProvider: new AgentHomeAccessibilityProvider(),
				keyboardNavigationLabelProvider: {
					getKeyboardNavigationLabel: (element: AgentHomeElement) => elementLabel(element),
				},
				identityProvider,
				multipleSelectionSupport: false,
				hideTwistiesOfChildlessElements: false,
				renderIndentGuides: RenderIndentGuides.None,
				// A run group's row opens its compare view; its chevron folds the runs out.
				// An artifact's row opens it; its chevron folds its versions out.
				expandOnlyOnTwistieClick: (element: AgentHomeElement) => element.type === 'runGroup' || (element.type === 'sessionItem' && element.kind === 'artifact'),
				setRowLineHeight: false,
				horizontalScrolling: false,
				transformOptimization: false,
				// A breath between the group's header band and its first row, and under its last row
				// before the next header. Both are part of what the list scrolls, so they move with the rows.
				paddingTop: GROUP_ROWS_GAP,
				paddingBottom: GROUP_ROWS_GAP,
				// Sticky group headers cover the rows underneath with the sidebar plate.
				stickyScrollBackdrop: true,
				// Chats drag between groups: onto Settled settles, onto Pinned pins.
				dnd: this.createDragAndDrop(pane),
			}
		));
		// The row shortcuts (Rename, Archive, Open in New Window) apply while this list has the keyboard.
		AgentHomeListFocusContext.bindTo(tree.contextKeyService).set(true);

		// Rows still below the fold dissolve into the footer; the fade lifts at the end of the list.
		let scrolledAt = 0;
		store.add(tree.onDidScroll(e => {
			container.classList.toggle('more-below', e.scrollTop + e.height < e.scrollHeight - ROW_HEIGHT);
			if (e.scrollTopChanged) {
				scrolledAt = Date.now();
				AgentEditorInput.cancelReadAhead();
			}
		}));

		// A chat is read ahead of its open: the row under the pointer, and the one keyboard focus lands on. Rows a
		// scroll moves under a still pointer are not pointed at.
		store.add(tree.onMouseOver(e => {
			if (Date.now() - scrolledAt > READ_AHEAD_AFTER_SCROLL_MS) {
				this.prefetch(e.element);
			}
		}));
		store.add(addDisposableListener(container, 'mouseleave', () => AgentEditorInput.cancelReadAhead()));
		store.add(tree.onDidChangeFocus(e => this.prefetch(e.elements[0])));
		// The arrows walk the chats: each one they land on shows, and the keyboard stays in the list.
		store.add(tree.onDidChangeFocus(e => {
			const element = e.elements[0];
			if (element?.type === 'session' && isKeyboardEvent(e.browserEvent) && !this.selection && !this.isActiveChat(element.session.id)) {
				this.showWhileBrowsing(element.session.id);
			}
		}));
		// A chat opens on the press, not the release: the switch starts a whole click sooner.
		store.add(tree.onMouseDown(e => this.openOnPress(e.element, e.browserEvent)));

		store.add(tree.onDidOpen(e => {
			const element = e.element;
			if (!element) {
				return;
			}
			if (this.isExpandToggleClick(tree, element, e.browserEvent)) {
				return;
			}
			// Selecting, chats open nothing: the press toggled the row already, Enter toggles it here.
			if (this.selection && (element.type === 'session' || element.type === 'runGroup')) {
				if (element.type === 'session' && !element.runMember && isKeyboardEvent(e.browserEvent)) {
					this.toggleSelected(element.session.id);
				}
				return;
			}
			const pressed = this.pressed;
			this.pressed = undefined;
			if (pressed?.element === element && isMouseEvent(e.browserEvent) && Date.now() - pressed.at < PRESS_OPEN_WINDOW_MS) {
				return; // opened on the press already
			}
			if (element.type === 'session' && isKeyboardEvent(e.browserEvent)) {
				this.openFromKeyboard(element.session.id);
				return;
			}
			// A cloud task's menu opens at its row, not at the corner of the pane.
			const row = (isHTMLElement(e.browserEvent?.target) ? e.browserEvent.target.closest<HTMLElement>('.monaco-list-row') : null)
				?? tree.getHTMLElement().querySelector<HTMLElement>('.monaco-list-row.focused') ?? undefined;
			void this.activate(element, row).finally(() => {
				if (element.type === 'newChat' || element.type === 'action' || element.type === 'more' || element.type === 'empty') {
					tree.setSelection([]);
					tree.setFocus([]);
				}
			});
		}));

		// Header chevrons and the row's `collapsed` class are drawn in renderElement; a fold alone does not re-render the row.
		store.add(tree.onDidChangeCollapseState(e => {
			const element = e.node.element;
			const fold = element ? foldKey(element) : undefined;
			if (fold) {
				this.rowFolds.set(fold, e.node.collapsed);
			}
			if (element && tree.hasElement(element)) {
				tree.rerender(element);
			}
		}));

		store.add(tree.onContextMenu(e => {
			const element = e.element;
			const anchor = isHTMLElement(e.anchor) ? e.anchor : { x: e.anchor.posx, y: e.anchor.posy };
			if (element?.type === 'session') {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				// On one of several selected chats, the menu acts on all of them.
				if (this.selection?.has(element.session.id) && this.selection.size > 1) {
					this.showSelectionMenu(anchor);
					return;
				}
				this.showSessionMenu(element.session, anchor);
				return;
			}
			if (element?.type === 'cloud') {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				const target = e.browserEvent.target;
				const row = isHTMLElement(e.anchor) ? e.anchor : isHTMLElement(target) ? target.closest<HTMLElement>('.monaco-list-row') : undefined;
				this.cloudMenu.show(element.task, row ?? this.cloudAnchor);
				return;
			}
			if (element?.type === 'sessionItem' && element.kind.startsWith('artifact')) {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				this.showArtifactMenu(element, anchor);
				return;
			}
			// A folder the user made, inside a group: the same items as its … button (New Folder..., Rename, Delete).
			if (element?.type === 'subgroup' && element.by === 'group' && element.id !== AGENT_HOME_NO_GROUP_ID && !this.scoped) {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				this.showChatGroupMenu(element.id, anchor);
				return;
			}
			// A project row: the same items as its … button.
			const project = element?.type === 'folder' && element.project.folder ? this.projectFor(element.project.folder.uri) : undefined;
			if (project) {
				e.browserEvent.preventDefault();
				e.browserEvent.stopPropagation();
				this.showProjectContextMenu(project, anchor);
			}
		}));
		return tree;
	}

	/**
	 * Chat rows drag onto another group: anywhere in its list, or its header; the whole target group
	 * lights up. Dropped between two chats of its own group, a chat takes that place (a line marks it)
	 * and the list switches to Manual chat order. Only chats drag (not runs of a run group).
	 */
	private createDragAndDrop(pane: AgentHomeSectionPane): ITreeDragAndDrop<AgentHomeElement> {
		const dragged = (element: AgentHomeElement | undefined) => element?.type === 'session' && !element.runMember ? element : undefined;
		return {
			getDragURI: element => {
				// A group the user made, listed as a header under a status, drags too: to another place among the groups.
				if (element.type === 'subgroup' && element.by === 'group' && element.id !== AGENT_HOME_NO_GROUP_ID && !this.scoped) {
					return `volt-agent-group:${element.id}`;
				}
				const row = dragged(element);
				return row ? `volt-agent-chat:${row.session.id}` : null;
			},
			getDragLabel: elements => {
				const row = dragged(elements[0]);
				const together = row ? this.chatsDraggedWith(row.session) : [];
				return together.length > 1 ? localize('voltAgent.home.dragChats', "{0} chats", together.length) : elements[0] ? elementLabel(elements[0]) : undefined;
			},
			onDragStart: (data: IDragAndDropData, originalEvent: DragEvent) => {
				const elements = data.getData();
				const first: AgentHomeElement | undefined = Array.isArray(elements) ? elements[0] : undefined;
				if (first?.type === 'subgroup') {
					const rows = [...(pane.tree?.getHTMLElement().querySelectorAll<HTMLElement>('.volt-agent-home-row') ?? [])].filter(row => row.dataset.groupKey === first.key);
					this.onGroupDragStart(first.id, originalEvent, rows.find(row => row.classList.contains('is-subgroup')), rows.filter(row => row.classList.contains('is-session')));
					return;
				}
				const row = Array.isArray(elements) ? dragged(elements[0]) : undefined;
				// What a composer reads on a drop: this chat, or the whole selection it is part of.
				const chats = row ? this.chatsDraggedWith(row.session) : [];
				if (chats.length) {
					originalEvent.dataTransfer?.setData(CHAT_DRAG_TYPE, JSON.stringify(chats));
					setDraggedChats(chats);
				}
				this.startDrag(row);
				if (row) {
					this.setRowDragImage(originalEvent);
				}
			},
			onDragOver: (_data, target, _index, sector): ITreeDragOverReaction | boolean => {
				const quiet = { accept: true, feedback: [], effect: { type: ListDragOverEffectType.Move, position: ListDragOverEffectPosition.Over } };
				if (this.draggedGroup !== undefined) {
					return this.showGroupDrop(this.groupDropTarget(pane, target)) ? quiet : false;
				}
				const accepts = this.acceptsDrop(pane);
				// Over a group's header or its chats, with groups as the second level: that group lights up and takes it.
				const into = this.dropSubGroup(target);
				this.showDropGlow(pane, into?.key);
				if (into) {
					this.showDropGap(undefined, undefined);
					// One outline at a time: the group's, inside the status it sits under.
					this.setDropPane(undefined);
					return quiet;
				}
				const place = this.dropPlace(pane, target, sector);
				// The rows part where it would land (showDropGap); the list draws no line of its own.
				this.showDropGap(pane, place ?? (accepts ? this.landingPlace(pane) : undefined));
				if (!accepts) {
					// Its own group: no highlight, only the slot where it would land.
					this.setDropPane(undefined);
					return place ? quiet : false;
				}
				this.setDropPane(pane);
				return quiet;
			},
			onDragLeave: () => this.onDropTargetLeave(),
			drop: (_data, target, _index, sector) => {
				if (this.draggedGroup !== undefined) {
					this.dropGroup(this.groupDropTarget(pane, target));
					return;
				}
				const into = this.dropSubGroup(target);
				const session = this.dragged;
				const place = into ? undefined : this.dropPlace(pane, target, sector);
				this.showDropGap(undefined, undefined);
				this.showDropGlow(undefined, undefined);
				if (into && session) {
					this.setChatGroups(moveChatToGroup(this.chatGroups, session.id, into.groupId));
				}
				this.dropOn(pane, place);
			},
			onDragEnd: () => this.endDrag(),
			dispose: () => { },
		};
	}

	/**
	 * The group of the user's a drop on `target` puts the dragged chat in, with groups as the second
	 * level: `target` is the group's header there or a row under it (No Group takes it out of its
	 * group). Undefined when it is no such row, or the chat is in that group already.
	 */
	private dropSubGroup(target: AgentHomeElement | undefined): { readonly key: string; readonly groupId: string | undefined } | undefined {
		const session = this.dragged;
		if (!session || session.archived || this.scoped || effectiveSubGrouping(this.viewState) !== 'group') {
			return undefined;
		}
		const key = target?.type === 'subgroup' ? target.key
			: target?.type === 'session' && !target.runMember ? target.folderKey
				: target?.type === 'more' ? target.groupKey : undefined;
		const at = key?.lastIndexOf('/') ?? -1;
		if (!key || at < 0) {
			return undefined;
		}
		const id = key.slice(at + 1);
		const groupId = id === AGENT_HOME_NO_GROUP_ID ? undefined : id;
		if ((groupId !== undefined && !this.chatGroups.some(group => group.id === groupId)) || chatGroupOf(this.chatGroups, session.id)?.id === groupId) {
			return undefined;
		}
		return { key, groupId };
	}

	/** The group a dragged chat would go into (see dropSubGroup), outlined: one box around its header and the rows drawn under it. */
	private dropGlow: { readonly key: string; readonly box: HTMLElement } | undefined;

	private showDropGlow(pane: AgentHomeSectionPane | undefined, key: string | undefined): void {
		this.dropGlowLeave.clear();
		const id = key !== undefined && pane ? `${pane.id}\n${key}` : undefined;
		if (id === this.dropGlow?.key) {
			return;
		}
		this.dropGlow?.box.remove();
		this.dropGlow = undefined;
		const rowsHost = id !== undefined ? pane?.tree?.getHTMLElement().querySelector<HTMLElement>('.monaco-list-rows') : undefined;
		if (!rowsHost || id === undefined) {
			return;
		}
		let top = Number.POSITIVE_INFINITY;
		let bottom = 0;
		for (const row of rowsHost.querySelectorAll<HTMLElement>(':scope > .monaco-list-row')) {
			if (row.querySelector<HTMLElement>('.volt-agent-home-row')?.dataset.groupKey === key) {
				const rowTop = parseFloat(row.style.top) || 0;
				top = Math.min(top, rowTop);
				bottom = Math.max(bottom, rowTop + row.offsetHeight);
			}
		}
		if (bottom <= top) {
			return;
		}
		const box = $('.volt-agent-home-drop-glow');
		box.style.top = `${top + 1}px`;
		box.style.height = `${bottom - top - 2}px`;
		rowsHost.appendChild(box);
		this.dropGlow = { key: id, box };
	}

	/**
	 * Where a drop over `target` puts the dragged chat: next to it, when both are chats of one group that keeps
	 * an order of its own. A chat from another group takes a place only under Manual order; elsewhere it just
	 * moves into the group, which sorts it.
	 */
	private dropPlace(pane: AgentHomeSectionPane, target: AgentHomeElement | undefined, sector: ListViewTargetSector | undefined): IAgentHomeDropPlace | undefined {
		const session = this.dragged;
		if (!session || target?.type !== 'session' || target.runMember || target.session.id === session.id || !isReorderableGroup(target.folderKey) || !this.groupMembers.has(target.folderKey)) {
			return undefined;
		}
		const sameGroup = target.folderKey === this.draggedFrom;
		if (!sameGroup && (this.viewState.chatOrder !== 'manual' || !this.acceptsDrop(pane))) {
			return undefined;
		}
		const after = sector === ListViewTargetSector.CENTER_BOTTOM || sector === ListViewTargetSector.BOTTOM;
		return { target: target.session, groupKey: target.folderKey, after };
	}

	/**
	 * Where the dragged chat will show up in another group's open list once dropped anywhere on it:
	 * the place the list's order gives it among the chats listed there. Undefined for a folded group
	 * or a list that nests its chats.
	 */
	private landingPlace(pane: AgentHomeSectionPane): IAgentHomeLanding | undefined {
		const session = this.dragged;
		const sub = effectiveSubGrouping(this.viewState);
		const groupOfChat = new Map(this.chatGroups.flatMap(group => group.chats.map(id => [id, group.id] as const)));
		// With a second level it lands under that level's header for it; a header not there yet shows no slot.
		const all = !session || !pane.isExpanded() ? undefined
			: sub === 'none' ? pane.listedSessions
				: pane.sessionsUnder(subGroupIdOf(session, sub, groupOfChat)) ?? pane.listedSessions;
		const listed = all?.filter(other => other.id !== session?.id);
		if (!session || !listed) {
			return undefined;
		}
		if (!listed.length) {
			return { after: false };
		}
		const sorted = sortSessionsForHome([...listed, session], this.viewState.chatOrder, this.manualOrder);
		const index = sorted.findIndex(other => other.id === session.id);
		const next = sorted[index + 1];
		return next ? { target: next, after: false } : { target: sorted[index - 1], after: true };
	}

	/** Puts `session` at `place` in the Manual order, and lists chats in that order. */
	private placeChat(session: IAgentSessionMeta, place: IAgentHomeDropPlace): void {
		const group = this.groupMembers.get(place.groupKey);
		if (!group) {
			return;
		}
		// Coming from another order, every group is written down as it shows, so only the dragged chat moves.
		const base = this.viewState.chatOrder === 'manual' ? this.manualOrder : [...this.groupMembers.values()].flat();
		this.manualOrder = placeChatInOrder(base, group, session.id, place.target.id, place.after);
		this.storageService.store(AGENT_HOME_MANUAL_ORDER_STORAGE_KEY, JSON.stringify(this.manualOrder), StorageScope.PROFILE, StorageTarget.USER);
		if (this.viewState.chatOrder !== 'manual') {
			this.setView({ ...this.viewState, chatOrder: 'manual' });
		} else {
			void this.refresh();
		}
	}

	private startDrag(row: Extract<AgentHomeElement, { type: 'session' }> | undefined): void {
		const session = row?.session;
		this.dragged = session;
		this.draggedFrom = row?.folderKey;
		if (!session) {
			return;
		}
		this.hover.hide();
		// The source row can be redrawn away mid-drag, and then its list never hears `dragend`;
		// the next press ends a drag that was missed.
		const store = new DisposableStore();
		const targetWindow = getWindow(this.element);
		store.add(addDisposableListener(targetWindow, 'dragend', () => this.endDrag(), true));
		store.add(addDisposableListener(targetWindow, 'mousedown', () => this.endDrag(), true));
		this.dragCleanup.value = store;
	}

	//#region Dragging a group to another place among the groups

	/** The group of the user's being dragged by its header, while the drag lasts. */
	private draggedGroup: string | undefined;
	/** The line that marks where the dragged group would go. */
	private groupDropLine: { readonly key: string; readonly line: HTMLElement } | undefined;
	private readonly groupDropLeave = this._register(new MutableDisposable());

	/**
	 * Starts dragging group `groupId` by `header` (its own header, or its header under a status). What
	 * follows the pointer is the group as drawn: the header and the first of `rows` under it.
	 */
	onGroupDragStart(groupId: string, e: DragEvent, header: HTMLElement | undefined, rows: Iterable<HTMLElement>): void {
		this.endDrag();
		this.draggedGroup = groupId;
		this.hover.hide();
		const store = new DisposableStore();
		const targetWindow = getWindow(this.element);
		store.add(addDisposableListener(targetWindow, 'dragend', () => this.endDrag(), true));
		store.add(addDisposableListener(targetWindow, 'mousedown', () => this.endDrag(), true));
		this.dragCleanup.value = store;
		if (!e.dataTransfer) {
			return;
		}
		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData('text/plain', this.chatGroups.find(group => group.id === groupId)?.name ?? '');
		if (!header) {
			return;
		}
		const bounds = header.getBoundingClientRect();
		const ghost = $('.volt-agent-home-drag-ghost.group');
		const part = (source: HTMLElement, className: string) => {
			const slot = append(ghost, $(className));
			slot.style.height = `${source.getBoundingClientRect().height}px`;
			const copy = source.cloneNode(true) as HTMLElement;
			copy.classList.remove('active-chat', 'menu-open', 'renaming');
			slot.appendChild(copy);
		};
		part(header, '.ghost-header');
		const all = [...rows];
		for (const row of all.slice(0, GROUP_GHOST_ROWS)) {
			part(row, '.ghost-row');
		}
		if (all.length > GROUP_GHOST_ROWS) {
			append(ghost, $('.ghost-more')).textContent = localize('voltAgent.home.chatGroup.dragMore', "+{0} more", all.length - GROUP_GHOST_ROWS);
		}
		ghost.style.width = `${Math.min(Math.max(bounds.width, 220), 320)}px`;
		this.element.appendChild(ghost);
		e.dataTransfer.setDragImage(ghost, Math.max(8, Math.min(e.clientX - bounds.left, 300)), Math.max(4, e.clientY - bounds.top));
		getWindow(this.element).setTimeout(() => ghost.remove(), 0);
	}

	/**
	 * The group the dragged group would go next to, and what marks it on screen: over another group's
	 * own section (`target` undefined), or over its header or chats under a status.
	 */
	private groupDropTarget(pane: AgentHomeSectionPane, target: AgentHomeElement | undefined): { readonly groupId: string; readonly after: boolean; readonly rect: DOMRect } | undefined {
		const moving = this.draggedGroup;
		let groupId = chatGroupIdOf(pane.group);
		let rect: DOMRect | undefined;
		if (groupId !== undefined) {
			rect = pane.element.getBoundingClientRect();
		} else {
			const key = target?.type === 'subgroup' ? target.key
				: target?.type === 'session' && !target.runMember ? target.folderKey
					: target?.type === 'more' ? target.groupKey : undefined;
			const at = key?.lastIndexOf('/') ?? -1;
			if (!key || at < 0 || effectiveSubGrouping(this.viewState) !== 'group') {
				return undefined;
			}
			groupId = key.slice(at + 1);
			let top = Number.POSITIVE_INFINITY;
			let bottom = Number.NEGATIVE_INFINITY;
			let left = 0;
			let width = 0;
			for (const row of pane.tree?.getHTMLElement().querySelectorAll<HTMLElement>('.volt-agent-home-row') ?? []) {
				if (row.dataset.groupKey === key) {
					const bounds = (row.closest<HTMLElement>('.monaco-list-row') ?? row).getBoundingClientRect();
					top = Math.min(top, bounds.top);
					bottom = Math.max(bottom, bounds.bottom);
					left = bounds.left;
					width = bounds.width;
				}
			}
			rect = bottom > top ? new DOMRect(left, top, width, bottom - top) : undefined;
		}
		const from = this.chatGroups.findIndex(group => group.id === moving);
		const to = this.chatGroups.findIndex(group => group.id === groupId);
		if (!rect || from < 0 || to < 0 || from === to) {
			return undefined;
		}
		// Past the groups in between: dragged down it lands after the one under the pointer, dragged up before it.
		return { groupId, after: from < to, rect };
	}

	/** Draws the line where the dragged group would go; true when there is such a place. */
	private showGroupDrop(target: { readonly groupId: string; readonly after: boolean; readonly rect: DOMRect } | undefined): boolean {
		this.groupDropLeave.clear();
		const key = target ? `${target.groupId}\n${target.after}\n${Math.round(target.rect.top)}\n${Math.round(target.rect.height)}` : undefined;
		if (key === this.groupDropLine?.key) {
			return !!target;
		}
		this.groupDropLine?.line.remove();
		this.groupDropLine = undefined;
		if (!target || key === undefined) {
			return false;
		}
		const line = append(this.element, $('.volt-agent-home-group-drop-line'));
		line.style.left = `${target.rect.left + 6}px`;
		line.style.width = `${Math.max(0, target.rect.width - 12)}px`;
		line.style.top = `${(target.after ? target.rect.bottom : target.rect.top) - 1}px`;
		this.groupDropLine = { key, line };
		return true;
	}

	private dropGroup(target: { readonly groupId: string; readonly after: boolean } | undefined): void {
		const moving = this.draggedGroup;
		this.endDrag();
		if (moving !== undefined && target) {
			this.setChatGroups(moveChatGroup(this.chatGroups, moving, target.groupId, target.after));
		}
	}

	//#endregion

	/** A drag of a selected chat carries the selection, in the list's order; any other row goes alone. */
	private chatsDraggedWith(session: IAgentSessionMeta): ISelectedChat[] {
		const untitled = localize('voltAgent.home.untitledChat', "Untitled");
		const sessions = this.selection?.has(session.id) && this.selection.size > 1 ? this.selectedSessions() : [session];
		return sessions.map(item => ({ id: item.id, title: item.title || untitled }));
	}

	private endDrag(): void {
		setDraggedChats(undefined);
		this.draggedGroup = undefined;
		this.showGroupDrop(undefined);
		this.dragged = undefined;
		this.draggedFrom = undefined;
		this.dragCleanup.clear();
		this.setDropPane(undefined);
		this.showDropGap(undefined, undefined);
		this.showDropGlow(undefined, undefined);
		this.draggedRowCopy = undefined;
	}

	/**
	 * Shows where the dragged chat would land in `pane`: the rows from that place on slide down by
	 * its height (and, in its own group, the rows after the one it left slide up), a slot is drawn in
	 * the opening, and its own row is lifted out. Only each row's contents move, by a transform: the
	 * list's rows keep their places, so what the pointer is over does not change under it.
	 */
	private showDropGap(pane: AgentHomeSectionPane | undefined, place: IAgentHomeLanding | undefined): void {
		this.dropGapLeave.clear();
		const list = place ? pane?.tree?.getHTMLElement().closest<HTMLElement>('.volt-agent-home-pane-list') : undefined;
		const rowsHost = list?.querySelector<HTMLElement>('.monaco-list-rows');
		const key = place && list ? `${pane?.id}\n${place.target?.id}\n${place.after}` : undefined;
		if (key !== undefined && key === this.dropGap?.key && this.dropGap.list === list) {
			return;
		}
		const rows = rowsHost ? [...rowsHost.querySelectorAll<HTMLElement>(':scope > .monaco-list-row')]
			.map(row => ({ row, index: Number(row.dataset.index), top: parseFloat(row.style.top) || 0, height: row.offsetHeight }))
			.filter(entry => Number.isFinite(entry.index))
			.sort((a, b) => a.index - b.index) : [];
		const chatOf = (row: HTMLElement) => row.querySelector<HTMLElement>('.volt-agent-home-row')?.dataset.chatId;
		const target = place?.target ? rows.find(entry => chatOf(entry.row) === place.target?.id) : undefined;
		// A place next to a row the list has not drawn (scrolled away) cannot be shown.
		const shown = !!place && !!pane && !!list && !!rowsHost && !!this.dragged && (!place.target || !!target);
		const previous = this.dropGap;
		if (previous && (!shown || previous.list !== list)) {
			previous.list.classList.remove('reordering');
			previous.slot.remove();
			previous.pane.setLandingHeight(0);
			for (const row of previous.list.querySelectorAll<HTMLElement>('.monaco-list-row')) {
				row.classList.remove('drag-source');
				const content = row.firstElementChild as HTMLElement | null;
				content?.style.removeProperty('transform');
			}
		}
		if (!shown || !place || !pane || !list || !rowsHost) {
			this.dropGap = undefined;
			return;
		}
		const source = rows.find(entry => chatOf(entry.row) === this.dragged?.id);
		const height = source?.height ?? this.draggedHeight ?? target?.height ?? rows[0]?.height ?? 0;
		// The chat goes in before the row at `at`: next to its target, or first in a list without chats.
		const first = rows[0]?.index ?? 0;
		const at = target ? target.index + (place.after ? 1 : 0) : first;
		const slot = previous?.list === list ? previous.slot : $('.volt-agent-home-drop-gap');
		if (!slot.firstChild) {
			// The dragged row as it looked when the drag began, or as it is drawn in a list now.
			const drawn = this.draggedRowCopy ?? [...this.element.querySelectorAll<HTMLElement>('.volt-agent-home-row.is-session')].find(row => row.dataset.chatId === this.dragged?.id);
			if (drawn) {
				const copy = drawn.cloneNode(true) as HTMLElement;
				copy.classList.remove('active-chat', 'menu-open', 'renaming');
				slot.appendChild(copy);
			}
		}
		list.classList.add('reordering');
		for (const entry of rows) {
			entry.row.classList.toggle('drag-source', entry === source);
			const shift = entry === source ? 0 : (entry.index >= at ? height : 0) - (source && entry.index > source.index ? height : 0);
			const content = entry.row.firstElementChild as HTMLElement | null;
			content?.style.setProperty('transform', shift ? `translateY(${shift}px)` : 'none');
		}
		const top = target ? (place.after ? target.top + target.height : target.top) : rows[0]?.top ?? GROUP_ROWS_GAP;
		const slotTop = top - (source && at > source.index ? height : 0);
		slot.style.top = `${slotTop + 2}px`;
		slot.style.height = `${Math.max(0, height - 4)}px`;
		if (slot.parentElement !== rowsHost) {
			rowsHost.appendChild(slot);
		}
		// From another group the list holds one row more: the group grows by it, and what is below moves down.
		pane.setLandingHeight(source ? 0 : height);
		this.dropGap = { key: key!, list, slot, pane };
	}

	/**
	 * The dragged chat's own row under the pointer, not the list's text label: a copy of the row as
	 * drawn, on the sidebar's plate. It is in the page only for the frame the browser pictures it in.
	 */
	private setRowDragImage(e: DragEvent): void {
		const target = e.target;
		const row = isHTMLElement(target) ? target.closest<HTMLElement>('.monaco-list-row')?.querySelector<HTMLElement>('.volt-agent-home-row') : undefined;
		if (!row || !e.dataTransfer) {
			return;
		}
		const bounds = row.getBoundingClientRect();
		this.draggedHeight = bounds.height;
		const ghost = $('.volt-agent-home-drag-ghost');
		const copy = row.cloneNode(true) as HTMLElement;
		copy.classList.remove('active-chat', 'menu-open', 'renaming');
		// The same row, faint, marks where it would land (showDropGap).
		this.draggedRowCopy = copy.cloneNode(true) as HTMLElement;
		ghost.appendChild(copy);
		ghost.style.width = `${Math.min(bounds.width, 320)}px`;
		ghost.style.height = `${bounds.height}px`;
		this.element.appendChild(ghost);
		e.dataTransfer.setDragImage(ghost, Math.max(8, Math.min(e.clientX - bounds.left, 300)), Math.max(4, e.clientY - bounds.top));
		getWindow(this.element).setTimeout(() => ghost.remove(), 0);
	}

	private acceptsDrop(pane: AgentHomeSectionPane): boolean {
		const session = this.dragged;
		const action = groupDropAction(pane.group);
		if (!session || !action) {
			return false;
		}
		const current = chatGroupOf(this.chatGroups, session.id)?.id;
		if (action === 'chatGroup') {
			return !session.archived && current !== chatGroupIdOf(pane.group);
		}
		if (this.shelvesInGroups && isNoGroup(pane.group)) {
			return current !== undefined;
		}
		// Out of a group the user made is a move too, even when nothing else about the chat changes.
		return dropChangesSession(session, action) || (current !== undefined && isNoGroup(pane.group));
	}

	/** Lights `pane` up as the drop target; a folded one opens if the drag stays on it. */
	private setDropPane(pane: AgentHomeSectionPane | undefined): void {
		this.dropPaneLeave.clear();
		if (this.dropPane === pane) {
			return;
		}
		this.dropPane?.element.classList.remove('drop-target');
		this.dropPane = pane;
		this.dropExpand.clear();
		if (!pane) {
			return;
		}
		pane.element.classList.add('drop-target');
		if (!pane.isExpanded()) {
			this.dropExpand.value = disposableTimeout(() => {
				if (this.dropPane === pane && this.dragged) {
					pane.setExpanded(true);
				}
			}, DROP_EXPAND_DELAY_MS);
		}
	}

	/** `dragleave` fires between a group's own rows too: the highlight goes only if no `dragover` follows. */
	onDropTargetLeave(): void {
		if (this.dropGap && !this.dropGapLeave.value) {
			this.dropGapLeave.value = disposableTimeout(() => this.showDropGap(undefined, undefined), 120);
		}
		if (this.groupDropLine && !this.groupDropLeave.value) {
			this.groupDropLeave.value = disposableTimeout(() => this.showGroupDrop(undefined), 140);
		}
		if (this.dropGlow && !this.dropGlowLeave.value) {
			this.dropGlowLeave.value = disposableTimeout(() => this.showDropGlow(undefined, undefined), 120);
		}
		if (this.dropPane && !this.dropPaneLeave.value) {
			this.dropPaneLeave.value = disposableTimeout(() => this.setDropPane(undefined), 100);
		}
	}

	onHeaderDragOver(pane: AgentHomeSectionPane, e: DragEvent): void {
		if (this.draggedGroup !== undefined) {
			if (this.showGroupDrop(this.groupDropTarget(pane, undefined))) {
				e.preventDefault();
				if (e.dataTransfer) {
					e.dataTransfer.dropEffect = 'move';
				}
			}
			return;
		}
		if (!this.acceptsDrop(pane)) {
			return;
		}
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'move';
		}
		this.setDropPane(pane);
		this.showDropGap(pane, this.landingPlace(pane));
	}

	onHeaderDrop(pane: AgentHomeSectionPane, e: DragEvent): void {
		if (this.draggedGroup !== undefined) {
			e.preventDefault();
			this.dropGroup(this.groupDropTarget(pane, undefined));
			return;
		}
		if (!this.acceptsDrop(pane)) {
			return;
		}
		e.preventDefault();
		this.dropOn(pane);
	}

	/**
	 * Moves the dragged chat into `pane`'s group with the same lifecycle actions as the row buttons (each one
	 * undoable); `place`, where it was dropped between two chats, sets its place in the group too.
	 */
	private dropOn(pane: AgentHomeSectionPane, place?: IAgentHomeDropPlace): void {
		const session = this.dragged;
		const action = groupDropAction(pane.group);
		this.endDrag();
		if (session && place) {
			this.placeChat(session, place);
		}
		if (session && action) {
			// Onto a group the user made: into it. Onto No Group: out of the one it was in. A status or
			// date header says nothing about its group.
			const target = chatGroupIdOf(pane.group);
			if ((target !== undefined || isNoGroup(pane.group)) && chatGroupOf(this.chatGroups, session.id)?.id !== target && !(target !== undefined && session.archived)) {
				this.setChatGroups(moveChatToGroup(this.chatGroups, session.id, target));
			}
		}
		// Group, then Status: a chat keeps its status (settled, snoozed) from group to group.
		if (!session || !action || !dropChangesSession(session, action) || (this.shelvesInGroups && (action === 'chatGroup' || isNoGroup(pane.group)))) {
			return;
		}
		const id = session.id;
		const toInbox = async () => {
			if (session.snoozed) {
				await this.lifecycle.setSnoozed(id, false);
			}
			if (session.settled) {
				await this.lifecycle.setSettled(id, false);
			}
		};
		switch (action) {
			case 'settled':
				void (async () => {
					if (session.snoozed) {
						await this.lifecycle.setSnoozed(id, false);
					}
					await this.lifecycle.setSettled(id, true);
				})();
				return;
			case 'snooze':
				// No default time: the snooze menu opens on the group's header for the pick.
				this.openSnoozeMenu(pane.headerElement, session);
				return;
			case 'pin':
				void toInbox().then(() => this.lifecycle.setPinned(id, true));
				return;
			case 'inbox':
			case 'chatGroup':
				void toInbox();
				return;
			case 'active':
				void toInbox().then(() => session.pinned ? this.lifecycle.setPinned(id, false) : undefined);
				return;
		}
	}

	/**
	 * Footer of the agent list: Settings, Usage, Automations and Customize. While Usage is the active page the row
	 * turns into a Back button that closes it and returns to the chat underneath.
	 */
	private installSettingsButton(keybindingService: IKeybindingService): void {
		if (this.pluginUi && !this.scoped) {
			this.installPluginSections(this.pluginUi, append(this.element, $('.volt-agent-home-plugin-sections')));
		}
		const footer = this.footer = append(this.element, $('.volt-agent-home-footer'));

		const back = append(footer, $('button.volt-agent-home-back')) as HTMLButtonElement;
		back.type = 'button';
		back.appendChild(renderIcon(Codicon.arrowLeft));
		append(back, $('span')).textContent = localize('voltAgent.home.back', "Back");
		back.setAttribute('aria-label', localize('voltAgent.home.backFromUsage', "Back to chat"));
		this._register(addDisposableListener(back, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.closeUsage();
		}));

		// Settings, Usage, Automations and Customize go here by slot (renderSlots).
		this.footerSlot = footer.appendChild(footer.ownerDocument.createComment('slot sidebar.footer'));
		this.renderSlots();
		this._register(this.slotService.onDidChange(() => this.renderSlots()));
		if (this.pluginUi && !this.scoped) {
			this._register(this.pluginUi.onDidChange(() => this.renderSlots()));
			// Volt's buttons can be dragged anywhere (the title bar, the composer's chips): there they draw like this.
			for (const entry of this.slotService.items) {
				const item = entry.extensionId ? undefined : this.slotItem(entry.id);
				if (item) {
					this._register(this.pluginUi.registerItemRenderer(entry.id, { label: item.label, icon: () => item.icon() as HTMLElement | SVGElement, wire: (button, store) => item.wire(button, store) }));
				}
			}
		}

		let wasOpen = false;
		const sync = () => {
			const open = this.editorService.activeEditor?.typeId === AGENT_USAGE_INPUT_ID;
			// Usage is a page, not a tab: leaving it for a chat drops it so it never resurfaces as one.
			if (wasOpen && !open && this.editorService.activeEditor) {
				void this.closeUsage();
			}
			wasOpen = open;
			footer.classList.toggle('usage-open', open);
			back.tabIndex = open ? 0 : -1;
			back.setAttribute('aria-hidden', String(!open));
			syncEmpty();
		};
		// With nothing in it (its buttons in the icon column, no update, Usage not open) the footer folds
		// away and the list takes its height: the last group's header (Settled) sits at the very bottom.
		const syncEmpty = () => {
			const notice = footer.querySelector('.volt-agent-home-undo');
			const empty = !footer.classList.contains('usage-open') && ![...footer.children].some(child => child !== back && child !== notice);
			if (footer.classList.contains('empty') !== empty) {
				footer.classList.toggle('empty', empty);
				this.layout();
			}
		};
		const watch = new (getWindow(footer).MutationObserver)(syncEmpty);
		watch.observe(footer, { childList: true });
		this._register(toDisposable(() => watch.disconnect()));
		this._register(this.editorService.onDidActiveEditorChange(sync));
		sync();
		this.installUndoNotice(footer, keybindingService);
	}

	/**
	 * "Settled 'Fix login'  Undo Cmd+Z" for a few seconds after a settle, snooze, archive or pin:
	 * a toast just above the footer's buttons, over the list, so neither moves.
	 */
	private installUndoNotice(footer: HTMLElement, keybindingService: IKeybindingService): void {
		const notice = append(footer, $('.volt-agent-home-undo.hidden'));
		notice.setAttribute('role', 'status');
		notice.setAttribute('aria-live', 'polite');
		const label = append(notice, $('span.label'));
		const undo = append(notice, $('button.undo')) as HTMLButtonElement;
		undo.type = 'button';
		append(undo, $('span')).textContent = localize('voltAgent.home.undo', "Undo");
		const key = append(undo, $('span.keybinding'));
		this._register(addDisposableListener(undo, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.lifecycle.undo();
		}));
		const render = () => {
			const entry = this.lifecycle.notice;
			notice.classList.toggle('hidden', !entry);
			if (entry) {
				label.textContent = lifecycleUndoLabel(entry);
				setAgentTooltip(label, label.textContent);
				key.textContent = keybindingService.lookupKeybinding(AGENT_LIFECYCLE_UNDO_COMMAND_ID)?.getLabel() ?? '';
			}
		};
		this._register(this.lifecycle.onDidChangeNotice(render));
		render();
	}

	/** Closes every Usage tab; the group falls back to the chat that was open before it. */
	private async closeUsage(): Promise<void> {
		for (const group of this.editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)) {
			const editors = group.editors.filter(editor => editor.typeId === AGENT_USAGE_INPUT_ID);
			if (editors.length) {
				await group.closeEditors(editors);
			}
		}
	}

	/**
	 * Header bar outside the virtualized tree so it pins while chats scroll: Search on the left,
	 * then Filter, Collapse All, Open Workspace and New Chat. Padding lives on `.volt-agent-home-nav`.
	 */
	private installNav(): void {
		const bar = append(this.nav, $('.volt-agent-home-nav-bar'));
		if (this.scoped) {
			this.installSearchField(bar);
		} else {
			this.installSearchButton(bar);
		}

		// Filter, Collapse All, Open Workspace and New Chat go here by slot (renderSlots, once the footer is built).
		this.headerSlot = bar.appendChild(bar.ownerDocument.createComment('slot sidebar.header'));
	}

	/**
	 * Plugin views the user placed in the left sidebar: a section each above the footer, with the
	 * view's title (a click folds it) and its webview.
	 */
	private installPluginSections(pluginUi: IVoltPluginUiService, host: HTMLElement): void {
		const sections = this._register(new DisposableMap<string, DisposableStore>());
		const collapsedKey = 'volt.agent.pluginSections.collapsed';
		const collapsed = new Set<string>(JSON.parse(this.storageService.get(collapsedKey, StorageScope.PROFILE, '[]')) as string[]);
		const render = () => {
			const shown = pluginUi.shownViews('sidebarSection');
			for (const id of [...sections.keys()]) {
				if (!shown.includes(id)) {
					sections.deleteAndDispose(id);
				}
			}
			for (const id of shown) {
				const view = pluginUi.view(id);
				if (!view || sections.has(id)) {
					continue;
				}
				const store = new DisposableStore();
				const section = append(host, $('.volt-agent-home-plugin-section'));
				section.classList.toggle('collapsed', collapsed.has(id));
				const head = append(section, $('button.volt-agent-home-plugin-section-head')) as HTMLButtonElement;
				head.type = 'button';
				append(head, $('span.twist')).appendChild(renderIcon(Codicon.chevronDown));
				append(head, $('span.title')).textContent = view.title;
				store.add(addDisposableListener(head, 'click', e => {
					EventHelper.stop(e, true);
					const fold = !section.classList.contains('collapsed');
					section.classList.toggle('collapsed', fold);
					if (fold) {
						collapsed.add(id);
					} else {
						collapsed.delete(id);
					}
					this.storageService.store(collapsedKey, JSON.stringify([...collapsed]), StorageScope.PROFILE, StorageTarget.USER);
				}));
				store.add(pluginUi.mountView(id, append(section, $('.volt-agent-home-plugin-section-body')), 'sidebarSection'));
				store.add(toDisposable(() => section.remove()));
				sections.set(id, store);
			}
			host.classList.toggle('empty', shown.length === 0);
		};
		this._register(pluginUi.onDidChangeShownViews(render));
		render();
	}

	/** What each slot item is and does here; the slot it sits in decides its look (renderSlots). */
	private slotItem(id: string, plain = false): { readonly label: string; readonly icon: () => Element; readonly headerClass?: string; readonly footerAction?: AgentFooterAction; wire(button: HTMLButtonElement, store: DisposableStore): void } | undefined {
		const run = (button: HTMLButtonElement, store: DisposableStore, action: (button: HTMLButtonElement) => void, label: string) => {
			button.setAttribute('aria-label', label);
			setAgentTooltip(button, label);
			store.add(addDisposableListener(button, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				action(button);
			}));
		};
		const footer = (action: AgentFooterAction) => ({
			label: AGENT_FOOTER_ACTIONS[action].label,
			icon: AGENT_FOOTER_ACTIONS[action].icon,
			footerAction: action,
			// In the icon column every icon says its name; a feature's hover card (Usage's limits) is for the footer.
			wire: (button: HTMLButtonElement, store: DisposableStore) => wireAgentFooterAction(button, action, this.commandService, store, this.instantiationService, !plain, !!this.inboxService),
		});
		const filesView = (view: AgentFilesSidebarView) => this.filesViewSlotItem(view);
		switch (id) {
			case 'volt.filter': {
				const label = localize('voltAgent.home.filter', "Filter and sort");
				return {
					label, icon: createHomeFilterIcon, headerClass: 'volt-agent-home-filter', wire: (button, store) => {
						run(button, store, b => { this.openFilterMenu(b); b.blur(); }, label);
						this.navFilter = button;
						button.classList.toggle('active', anyHomeFilterActive(this.viewState));
					},
				};
			}
			case 'volt.collapseAll': {
				const label = localize('voltAgent.home.collapseAll', "Collapse All");
				return { label, icon: createHomeCollapseAllIcon, headerClass: 'volt-agent-home-collapse-all', wire: (button, store) => run(button, store, b => { this.collapseAll(); b.blur(); }, label) };
			}
			case 'volt.openWorkspace': {
				const label = localize('voltAgent.home.openWorkspace', "Open Workspace");
				return { label, icon: createHomeOpenWorkspaceIcon, headerClass: 'volt-agent-home-open-workspace', wire: (button, store) => run(button, store, b => this.openWorkspaceMenu(b), label) };
			}
			case 'volt.newChat': {
				const shortcut = this.keybindingService.lookupKeybinding(NEW_AGENT_COMMAND_ID)?.getLabel();
				const newChatLabel = this.scoped
					? localize('voltAgent.relatedChats.newChat', "New Chat in This Project")
					: localize('voltAgent.home.newChat', "New Chat");
				const label = shortcut && !this.scoped ? `${newChatLabel} (${shortcut})` : newChatLabel;
				const newChat = () => this.scoped
					? this.startChat(this.scope ? { kind: 'folder', root: this.scope.root, name: this.scope.name } : { kind: 'active' })
					: this.activate({ type: 'newChat' });
				return { label, icon: createHomeNewChatIcon, headerClass: 'volt-agent-home-new-chat', wire: (button, store) => run(button, store, b => { void newChat(); b.blur(); }, label) };
			}
			case 'volt.settings': {
				// Settings has no Back beside the icon column: its icon closes it again.
				const item = footer('settings');
				return {
					...item, wire: (button: HTMLButtonElement, store: DisposableStore) => {
						store.add(addDisposableListener(button, 'click', e => {
							if (button.ownerDocument.querySelector('.volt-settings-beside-activity')) {
								e.preventDefault();
								e.stopImmediatePropagation();
								void this.commandService.executeCommand('workbench.action.closeActiveEditor');
							}
						}, true));
						item.wire(button, store);
					},
				};
			}
			case 'volt.account': {
				// The getvolt.dev account: only where the main process can sign in (not in a browser).
				const account = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltSiteAccountService));
				if (!account) {
					return undefined;
				}
				return {
					label: voltAccountLabel(account.account),
					icon: () => createVoltAccountIcon(account.account),
					wire: (button, store) => {
						button.setAttribute('aria-haspopup', 'dialog');
						run(button, store, b => this.instantiationService.invokeFunction(accessor => openVoltAccount(accessor, b)), voltAccountLabel(account.account));
						// Signing in or out swaps the outline for the picture in place.
						let shown = account.account;
						store.add(account.onDidChange(() => {
							const now = account.account;
							if (now?.email === shown?.email && now?.image === shown?.image && now?.name === shown?.name) {
								return;
							}
							shown = now;
							button.replaceChildren(createVoltAccountIcon(now));
							const label = voltAccountLabel(now);
							button.setAttribute('aria-label', label);
							setAgentTooltip(button, label, undefined, undefined, plain ? 'end' : undefined);
						}));
					},
				};
			}
			case 'volt.usage': {
				// The Usage stats as their own page, with their sections listed in the sidebar; not Settings' Usage.
				const item = footer('usage');
				const sections = this.sections;
				if (!sections) {
					return item;
				}
				return {
					...item, wire: (button: HTMLButtonElement, store: DisposableStore) => {
						store.add(addDisposableListener(button, 'click', e => {
							e.preventDefault();
							e.stopImmediatePropagation();
							sections.show('usage');
							// The public command: it loads the Usage module when nothing has yet (the page's own
							// command exists only after that; the hover card used to load it on the way to the click).
							void this.commandService.executeCommand(OPEN_AGENT_USAGE_COMMAND_ID);
							button.blur();
						}, true));
						item.wire(button, store);
						this.syncSectionButton(button, store, sections, 'usage');
					},
				};
			}
			case 'volt.library': {
				const label = localize('voltAgent.home.library', "Library");
				const sections = this.sections;
				if (!sections) {
					return undefined;
				}
				return {
					label, icon: createHomeLibraryIcon, wire: (button, store) => {
						run(button, store, b => { void this.commandService.executeCommand(OPEN_LIBRARY_COMMAND_ID); b.blur(); }, label);
						this.syncSectionButton(button, store, sections, 'library');
						attachRailBadge(button, 'library', label, this.instantiationService, store);
					},
				};
			}
			case 'volt.chats': {
				const label = localize('voltAgent.home.tasks', "Tasks");
				const sections = this.sections;
				return {
					label, icon: createHomeNewChatIcon, wire: (button, store) => {
						// Folded to the icons, the list opens out again: there is nothing to show the chats in otherwise.
						run(button, store, b => { setAgentSidebarIconsFolded(false); sections?.show('chats'); this.returnToChat(); b.blur(); }, label);
						if (sections) {
							this.syncSectionButton(button, store, sections, 'chats');
						}
					},
				};
			}
			case 'volt.extensionsView': {
				const info = filesSidebarViewInfo('extensions');
				const sections = this.sections;
				return {
					label: info.label, icon: () => info.icon(this.element.ownerDocument), wire: (button, store) => {
						// Extensions has no page of its own: folded to the icons, the list opens out to show it.
						run(button, store, b => {
							if (setAgentSidebarIconsFolded(false)) {
								sections?.show('extensions');
							} else {
								sections?.toggle('extensions');
							}
							b.blur();
						}, info.label);
						if (sections) {
							this.syncSectionButton(button, store, sections, 'extensions');
						}
					},
				};
			}
			case 'volt.pullRequestsPage': return this.sectionItem(footer('pullRequests'), 'pullRequests');
			case 'volt.automations': return this.sectionItem(footer('automations'), 'automations');
			case 'volt.fleet': {
				// Fleet is a page, not a place in the sidebar: its icon is lit while that page is on screen.
				const item = footer('fleet');
				return {
					...item, wire: (button: HTMLButtonElement, store: DisposableStore) => {
						item.wire(button, store);
						this.followFleetPage(store, () => lightActivityButton(button, this.onFleetPage));
					},
				};
			}
			case 'volt.explorer': return filesView('explorer');
			case 'volt.search': return filesView('search');
			case 'volt.sourceControl': return filesView('scm');
			case 'volt.runAndDebug': return filesView('debug');
			case 'volt.pullRequests': return filesView('pullRequests');
			case 'volt.extensions': return filesView('extensions');
		}
		return undefined;
	}

	/** Does what a click on a slot item's button does, for an item no slot shows ("..." in the icon column). */
	private openSlotItem(id: string): void {
		const item = this.slotItem(id, true);
		if (item) {
			const store = new DisposableStore();
			const button = $('button') as HTMLButtonElement;
			item.wire(button, store);
			button.click();
			store.dispose();
		}
	}

	/** Shows a place in the sidebar, unfolding the list when only its icons show; false in a list without places. */
	/** The place this list shows ('chats', 'inbox', ...); none in Related Chats, which has no places. */
	get place(): AgentHomeSection | undefined {
		return this.sections?.section;
	}

	/** Shows a chat picked in another presentation of this list (the phone's home). */
	showChat(sessionId: string): Promise<unknown> {
		return this.openChat(sessionId);
	}

	showSection(section: AgentHomeSection): boolean {
		if (!this.sections) {
			return false;
		}
		setAgentSidebarIconsFolded(false);
		this.sections.show(section);
		return true;
	}

	// ---- The Inbox: this list, only the chats that need the user or finished -------------------

	private installInboxTitle(row: HTMLElement): void {
		append(row, $('span.title')).textContent = localize('voltAgent.home.inbox', "Inbox");
		const filterLabel = localize('voltAgent.inbox.filterAndSort', "Filter and Sort Inbox");
		const filter = this.inboxFilter = append(row, $('button.volt-agent-home-nav-action.volt-agent-home-filter')) as HTMLButtonElement;
		filter.type = 'button';
		filter.setAttribute('aria-label', filterLabel);
		filter.setAttribute('aria-haspopup', 'menu');
		setAgentTooltip(filter, filterLabel);
		filter.appendChild(createHomeFilterIcon());
		this._register(addDisposableListener(filter, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.openFilterMenu(filter);
		}));
		const label = localize('voltAgent.home.filter.markAllRead', "Mark All as Read");
		const button = this.inboxMarkRead = append(row, $('button.volt-agent-home-nav-action')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		button.appendChild(renderIcon(Codicon.checkAll));
		this._register(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.markAllAsRead();
			button.blur();
		}));
	}

	/** Switches the list between Tasks and the Inbox; each keeps its own view, folds and scroll. */
	private setInbox(on: boolean): void {
		if (this.inbox === on) {
			return;
		}
		if (this.selection) {
			this.stopSelecting();
		}
		this.hover.hide();
		const entering = this.otherPlace;
		this.otherPlace = { rowFolds: this.rowFolds, limits: this.limits, scroll: this.paneScroll() };
		this.rowFolds = entering.rowFolds;
		this.limits = entering.limits;
		this.scrollAfterBuild = entering.scroll;
		for (const pane of this.panes) {
			this.paneView.removePane(pane);
			pane.dispose();
		}
		this.panes = [];
		this.inbox = on;
		this.inboxShown = new Map();
		this.inboxHeld = undefined;
		this.viewState = this.readViewState();
		this.keepGroupsInView();
		this.paneExpanded = this.readPaneState();
		this.builtSignature = undefined;
		this.balanceKey = '';
		this.rowBuiltFor = undefined;
		this.element.classList.toggle('inbox', on);
		this.element.classList.remove('inbox-empty');
		void this.refresh();
	}

	/**
	 * The Inbox's chats, with the rows that no longer qualify but stay for now, where they were: the
	 * open chat's until the user moves to another, and the one under the pointer.
	 */
	private inboxEntries(service: IAgentInboxService, sessions: readonly IAgentSessionMeta[]): ReadonlyMap<string, IAgentInboxEntry> {
		const entries = new Map(service.model.entries);
		const shown = shownAgentChat();
		const pointed = this.treeContainer.querySelector<HTMLElement>('.volt-agent-home-row[data-chat-id]:hover')?.dataset.chatId;
		this.inboxHeld = undefined;
		for (const id of new Set([shown, pointed])) {
			const last = id === undefined ? undefined : this.inboxShown.get(id);
			if (id === undefined || !last || entries.has(id)) {
				continue;
			}
			const session = sessions.find(candidate => candidate.id === id);
			if (session && keepsInboxRow(session, this.live.has(id))) {
				entries.set(id, last);
				if (id === shown) {
					this.inboxHeld = id;
				}
			}
		}
		this.inboxShown = entries;
		return entries;
	}

	private syncInboxEmpty(empty: boolean): void {
		this.element.classList.toggle('inbox-empty', this.inbox && empty);
		if (this.inboxMarkRead) {
			this.inboxMarkRead.disabled = !this.inboxService?.model.done;
		}
		if (this.inbox && empty && this.inboxEmpty) {
			// Chats are waiting, but the user's own filters hide them: that is not "caught up".
			const filtered = this.inboxShown.size > 0;
			this.inboxEmpty.title.textContent = filtered ? localize('voltAgent.home.inbox.filtered', "No chats match your filters") : localize('voltAgent.home.inbox.empty', "You're all caught up");
			this.inboxEmpty.detail.textContent = filtered ? localize('voltAgent.home.inbox.filteredDetail', "Change them in Filter and sort.") : localize('voltAgent.home.inbox.emptyDetail', "Chats that need you or finish show up here.");
		}
	}

	private paneScroll(): Map<string, number> {
		return new Map(this.panes.flatMap(pane => pane.tree ? [[pane.id, pane.tree.scrollTop] as const] : []));
	}

	private readInboxScroll(): Map<string, number> {
		try {
			const parsed: unknown = JSON.parse(this.storageService.get(AGENT_INBOX_SCROLL_STORAGE_KEY, StorageScope.WORKSPACE, '{}'));
			return new Map(Object.entries(parsed ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
		} catch {
			return new Map();
		}
	}

	private storeInboxScroll(): void {
		const scroll = this.inbox ? this.scrollAfterBuild ?? this.paneScroll() : this.otherPlace.scroll;
		this.storageService.store(AGENT_INBOX_SCROLL_STORAGE_KEY, JSON.stringify(Object.fromEntries(scroll)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** The user's groups lead the list until they picked another grouping themselves. */
	private keepGroupsInView(): void {
		if (!this.inbox && this.chatGroups.length && !this.storedViewHasLevels()) {
			this.viewState = withGrouping({ ...this.viewState, subGrouping: 'group' }, 'group');
		}
	}

	private get viewStorageKey(): string {
		return this.scoped ? RELATED_CHATS_VIEW_STORAGE_KEY : agentHomeViewStorageKey(this.inbox ? 'inbox' : undefined);
	}

	private get panesStorageKey(): string {
		return this.scoped ? RELATED_CHATS_PANES_STORAGE_KEY : this.inbox ? AGENT_INBOX_PANES_STORAGE_KEY : AGENT_HOME_PANES_STORAGE_KEY;
	}

	/**
	 * A footer action that also swaps the chats for its section's list, like Linear's sidebar; picking
	 * it again brings the chats back. The page itself still opens beside it.
	 */
	private sectionItem<T extends { wire(button: HTMLButtonElement, store: DisposableStore): void }>(item: T, section: 'pullRequests' | 'automations'): T {
		const sections = this.sections;
		if (!sections) {
			return item;
		}
		return {
			...item,
			wire: (button: HTMLButtonElement, store: DisposableStore) => {
				item.wire(button, store);
				// Folded to the icons the list is out of sight: the icon opens its page and stays lit, not flipped back to the chats.
				store.add(addDisposableListener(button, 'click', () => this.layoutService.mainContainer.classList.contains(AGENT_SIDEBAR_ICONS_CLASS) ? sections.show(section) : sections.toggle(section)));
				this.syncSectionButton(button, store, sections, section);
			},
		};
	}

	/**
	 * Beside the icon column the sidebar is at least `SECTION_SIDEBAR_WIDTH` wide, so its lists have
	 * room. Every section, Pull Requests too, keeps the width the sidebar has.
	 */
	private fitSidebarToSection(section: AgentHomeSection): void {
		const root = this.layoutService.mainContainer;
		const part = this.element.closest<HTMLElement>('.part');
		const width = part?.offsetWidth ?? 0;
		// Not folded to the rail, hidden, or without the icon column.
		if (!width || root.classList.contains(AGENT_SIDEBAR_RAIL_CLASS) || !this.element.classList.contains('has-activity-bar')) {
			return;
		}
		if (width < SECTION_SIDEBAR_WIDTH) {
			root.dispatchEvent(new CustomEvent(AGENT_SIDEBAR_RAIL_EVENT, { detail: { width: SECTION_SIDEBAR_WIDTH } }));
		}
	}

	/**
	 * Lights an activity bar button while the sidebar shows its section. Not while Fleet is on screen:
	 * Fleet's icon is the one lit then (the sidebar folds away beside it).
	 */
	private syncSectionButton(button: HTMLButtonElement, store: DisposableStore, sections: AgentHomeSections, section: AgentHomeSection): void {
		const sync = () => lightActivityButton(button, sections.section === section && !this.onFleetPage);
		store.add(sections.onDidChange(sync));
		this.followFleetPage(store, sync);
	}

	/** Fleet's page (issues open inside it, on its Tracker tab) is the page on screen. */
	private get onFleetPage(): boolean {
		return this.editorService.activeEditor instanceof AgentFleetPageInput;
	}

	/** Runs `sync` now and whenever {@link onFleetPage} may change. */
	private followFleetPage(store: DisposableStore, sync: () => void): void {
		store.add(this.editorService.onDidActiveEditorChange(sync));
		sync();
	}

	/** A files sidebar view as a button (the activity bar's own items): lit while the sidebar shows it. */
	private filesViewSlotItem(view: AgentFilesSidebarView) {
		const info = filesSidebarViewInfo(view);
		return {
			label: info.label,
			icon: () => info.icon(this.element.ownerDocument),
			wire: (button: HTMLButtonElement, store: DisposableStore) => {
				button.setAttribute('aria-label', info.label);
				setAgentTooltip(button, info.label, undefined, undefined, 'end');
				store.add(addDisposableListener(button, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					toggleAgentFilesSidebar(view);
					button.blur();
				}));
				const sync = () => {
					const active = AgentFilesSidebar.isOpen(this.storageService) && AgentFilesSidebar.view(this.storageService) === view;
					button.classList.toggle('active', active);
					button.setAttribute('aria-pressed', String(active));
				};
				store.add(AgentFilesSidebar.onDidChange(sync));
				sync();
			},
		};
	}

	/**
	 * Puts Volt's buttons where the layout's `slots` say (voltSlots.ts): each one right before its
	 * slot's marker, as a direct child so the header's and footer's own rules (rail mode) still
	 * apply. A button keeps its classes in its own slot and takes the slot's look when moved.
	 */
	private renderSlots(): void {
		if (!this.headerSlot || (!this.scoped && !this.footerSlot)) {
			return;
		}
		this.slotStore.clear();
		for (const button of this.slotButtons) {
			button.remove();
		}
		this.slotButtons = [];
		this.navFilter = undefined;
		// Related Chats keeps its own header (Filter, Collapse All, New Chat in this project) and no footer or
		// activity bar; layouts place only the agent list's buttons.
		const placement: VoltSlotPlacement = this.scoped
			? { ...emptyVoltSlotPlacement(), 'sidebar.header': ['volt.filter', 'volt.collapseAll', 'volt.newChat'] }
			: this.slotService.placement;
		const pluginUi = this.scoped ? undefined : this.pluginUi;
		const place = (slot: 'sidebar.header' | 'sidebar.footer' | 'activityBar.top' | 'activityBar.bottom', marker: Comment) => {
			const container = marker.parentNode;
			if (pluginUi && isHTMLElement(container)) {
				pluginUi.makeDropTarget(container, slot, this.slotStore, slot.startsWith('activityBar'));
			}
			for (const id of placement[slot]) {
				const inColumn = slot.startsWith('activityBar');
				const item = this.slotItem(id, inColumn);
				if (!item) {
					// A plugin's button, drawn the way this slot draws Volt's.
					const className = slot === 'sidebar.header' ? 'volt-agent-home-nav-action volt-slot-item' : slot === 'sidebar.footer' ? 'volt-agent-home-settings volt-slot-item' : 'volt-agent-activity-item volt-slot-item';
					const button = pluginUi?.createButton(id, slot, 'icon', className, this.slotStore);
					if (button) {
						if (inColumn) {
							const name = button.getAttribute('data-volt-tooltip') ?? button.getAttribute('aria-label') ?? button.title;
							if (name) {
								button.removeAttribute('title');
								setAgentTooltip(button, name, undefined, undefined, 'end');
							}
						}
						marker.parentNode?.insertBefore(button, marker);
						this.slotButtons.push(button);
					}
					continue;
				}
				const footerAction = item.footerAction;
				const footerClass = footerAction ? AGENT_FOOTER_ACTIONS[footerAction].className ?? '' : 'volt-slot-item';
				const className = slot === 'sidebar.header'
					? `volt-agent-home-nav-action ${item.headerClass ?? 'volt-slot-item'}`
					: slot === 'sidebar.footer'
						? `volt-agent-home-settings ${footerClass}`
						// The activity bar draws its own items; a footer button keeps its class for its hover card.
						: `volt-agent-activity-item ${footerClass}`;
				const button = $('button') as HTMLButtonElement;
				button.type = 'button';
				button.className = className.trim();
				button.dataset.voltItem = id;
				if (footerAction && slot !== 'sidebar.header') {
					button.dataset.action = footerAction;
				}
				button.appendChild(item.icon());
				item.wire(button, this.slotStore);
				// In the icon column a tooltip opens beside its icon, not over the icon above or below it.
				if (inColumn) {
					if (!button.hasAttribute('data-volt-tooltip')) {
						setAgentTooltip(button, button.getAttribute('aria-label') ?? item.label);
					}
					button.setAttribute('data-volt-tooltip-placement', 'end');
					const command = ICON_COLUMN_COMMANDS[id] ?? (footerAction && AGENT_FOOTER_ACTIONS[footerAction].command);
					const shortcut = command && this.keybindingService.lookupKeybinding(command)?.getLabel();
					if (shortcut) {
						setAgentTooltip(button, item.label, shortcut, undefined, 'end');
					}
				}
				if (pluginUi) {
					pluginUi.makeDraggable(button, id, slot, this.slotStore);
					this.slotStore.add(addDisposableListener(button, 'contextmenu', e => {
						e.preventDefault();
						e.stopPropagation();
						pluginUi.showItemMenu(id, slot, button);
					}));
				}
				marker.parentNode?.insertBefore(button, marker);
				this.slotButtons.push(button);
			}
		};
		place('sidebar.header', this.headerSlot);
		if (this.footerSlot) {
			place('sidebar.footer', this.footerSlot);
		}
		place('activityBar.top', this.activityTopSlot);
		place('activityBar.bottom', this.activityBottomSlot);
		if (placement['activityBar.top'].length + placement['activityBar.bottom'].length > 0) {
			this.placeExtensionContainers();
		}
		pluginUi?.animateSlotRender(this.slotButtons);
		const activity = placement['activityBar.top'].length + placement['activityBar.bottom'].length > 0;
		this.activityBar.classList.toggle('hidden', !activity);
		this.element.classList.toggle('has-activity-bar', activity);
		if (!this.scoped) {
			// The list's part reads this for its least width (auxiliaryBarPart.ts).
			this.layoutService.mainContainer.classList.toggle(AGENT_SIDEBAR_ICON_COLUMN_CLASS, activity);
			if (this.sections) {
				this.fitSidebarToSection(this.sections.section);
			}
		}
		this.placeUpdateButton(activity);
		if (activity) {
			this.iconColumn?.render(this.slotStore);
		}
	}

	/**
	 * After the layout's own icons, one per side bar an installed extension adds (Containers,
	 * GitLens, ...), as in the IDE's activity bar: picking it shows that side bar in place of the
	 * chats, picking it again brings the chats back.
	 */
	private placeExtensionContainers(): void {
		const sections = this.sections;
		const column = this.activityTopSlot.parentNode;
		if (!sections || !column) {
			return;
		}
		for (const container of sections.extensionContainers) {
			const section = agentHomeContainerSection(container.id);
			const button = $('button.volt-agent-activity-item.volt-agent-activity-container') as HTMLButtonElement;
			button.type = 'button';
			button.dataset.voltContainer = container.id;
			button.setAttribute('aria-label', container.title);
			setAgentTooltip(button, container.title, undefined, undefined, 'end');
			if (ThemeIcon.isThemeIcon(container.icon)) {
				button.appendChild(renderIcon(container.icon));
			} else {
				// An extension's own image, drawn in the icons' colour like the IDE's activity bar does.
				const icon = append(button, $('span.volt-agent-activity-container-icon'));
				if (container.icon) {
					const url = asCSSUrl(container.icon);
					icon.style.maskImage = url;
					icon.style.webkitMaskImage = url;
				}
			}
			this.slotStore.add(addDisposableListener(button, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				// Folded to the icons, the list opens out to show it.
				if (setAgentSidebarIconsFolded(false)) {
					sections.show(section);
				} else {
					sections.toggle(section);
				}
				button.blur();
			}));
			this.syncSectionButton(button, this.slotStore, sections, section);
			column.insertBefore(button, this.activityTopSlot);
			this.slotButtons.push(button);
		}
	}

	private updateButtonWatch: MutationObserver | undefined;

	/**
	 * With the icon column shown, Check for Updates (agentUpdateButton.ts, which puts it in the footer)
	 * sits in the column above Settings; without it, it goes back to the footer.
	 */
	private placeUpdateButton(activity: boolean): void {
		const footer = this.footer;
		if (!footer || this.scoped) {
			return;
		}
		const place = () => {
			const button = this.element.querySelector<HTMLElement>('.volt-agent-update-button');
			if (!button) {
				return;
			}
			const bottom = this.activityBottomSlot.parentElement;
			if (activity && bottom && button.parentElement !== bottom) {
				button.classList.add('volt-agent-activity-item');
				button.setAttribute('data-volt-tooltip-placement', 'end');
				bottom.insertBefore(button, bottom.firstChild);
			} else if (!activity && button.parentElement !== footer) {
				button.classList.remove('volt-agent-activity-item');
				button.removeAttribute('data-volt-tooltip-placement');
				footer.appendChild(button);
			}
		};
		if (!this.updateButtonWatch) {
			// The button arrives (or is made again) after the footer is announced.
			this.updateButtonWatch = new (getWindow(footer).MutationObserver)(() => place());
			this.updateButtonWatch.observe(footer, { childList: true });
			this._register(toDisposable(() => this.updateButtonWatch?.disconnect()));
		}
		place();
	}

	/** The agent list's Search: opens the chat search over every chat. */
	private installSearchButton(bar: HTMLElement): void {
		const searchLabel = actionSpec('search').label;
		const search = append(bar, $('button.volt-agent-home-nav-row')) as HTMLButtonElement;
		search.type = 'button';
		search.setAttribute('aria-label', searchLabel);
		const row = append(search, $('.volt-agent-home-row.is-action'));
		const icon = append(row, $('span.icon'));
		append(icon, $('span.twist'));
		append(icon, $('span.glyph')).appendChild(createHomeSearchIcon());
		append(row, $('span.name')).textContent = searchLabel;
		this._register(addDisposableListener(search, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.runAction('search');
			search.blur();
		}));
	}

	/**
	 * Related Chats' Search: the same row as the agent list's, but typing narrows this list as you go
	 * (titles, branches and what the chats said). Escape clears it; Enter opens the first chat.
	 */
	private installSearchField(bar: HTMLElement): void {
		const field = append(bar, $('label.volt-agent-home-nav-row.volt-agent-home-search-field'));
		const row = append(field, $('.volt-agent-home-row.is-action'));
		const icon = append(row, $('span.icon'));
		append(icon, $('span.twist'));
		append(icon, $('span.glyph')).appendChild(createHomeSearchIcon());
		const input = append(row, $('input.name')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.placeholder = localize('voltAgent.relatedChats.search', "Search chats");
		input.setAttribute('aria-label', localize('voltAgent.relatedChats.searchAria', "Search this project's chats"));
		this.searchInput = input;
		const apply = this._register(new RunOnceScheduler(() => this.setQuery(input.value), 80));
		this._register(addDisposableListener(input, 'input', () => apply.schedule()));
		this._register(addDisposableListener(input, 'keydown', e => {
			if (e.key === 'Escape' && input.value) {
				EventHelper.stop(e, true);
				input.value = '';
				this.setQuery('');
			} else if (e.key === 'Enter') {
				EventHelper.stop(e, true);
				apply.flush();
				const first = this.firstSession();
				if (first) {
					void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, first.id);
				}
			} else if (e.key === 'ArrowDown') {
				EventHelper.stop(e, true);
				this.focus();
			}
		}));
	}

	/** Narrows Related Chats to chats matching `query`. */
	setQuery(query: string): void {
		const next = query.trim();
		if (next !== this.query) {
			this.query = next;
			void this.refresh();
		}
	}

	get searching(): boolean {
		return !!this.query;
	}

	/** Related Chats: every row is in the same project. */
	get scopedToProject(): boolean {
		return this.scoped;
	}

	/** Shows `root`'s chats (Related Chats only); none empties the list. */
	setScope(root: URI | undefined, name: string): void {
		const same = root && this.scope ? canonicalProjectRoot(root).toString() === canonicalProjectRoot(this.scope.root).toString() : root === this.scope;
		if (same) {
			return;
		}
		this.scope = root ? { root, name } : undefined;
		void this.refresh();
	}

	/** Puts the keyboard in the search field (Related Chats), else in the list. */
	focusSearch(): void {
		if (this.searchInput) {
			this.searchInput.focus();
			this.searchInput.select();
		} else {
			this.focus();
		}
	}

	/** Which chats the search keeps: a title, branch or summary with the words, or a transcript history search finds them in. */
	private queryMatcher(): (session: IAgentSessionMeta) => boolean {
		const query = this.query.toLowerCase();
		if (!query) {
			return () => true;
		}
		const found = new Set(this.history.search(this.query, { includeArchived: this.viewState.archived === 'show', inWindow: true }).map(session => session.id));
		return session => found.has(session.id)
			|| [session.title, session.worktreeBranch, session.summary].some(text => !!text && text.toLowerCase().includes(query));
	}

	/** The first chat row on screen, top to bottom. */
	private firstSession(): IAgentSessionMeta | undefined {
		for (const pane of this.panes) {
			const walk = (nodes: readonly ITreeNode<AgentHomeElement | null, void>[]): IAgentSessionMeta | undefined => {
				for (const node of nodes) {
					if (node.element?.type === 'session') {
						return node.element.session;
					}
					const nested = walk(node.children);
					if (nested) {
						return nested;
					}
				}
				return undefined;
			};
			const found = pane.isExpanded() && pane.tree ? walk(pane.tree.getNode(null).children) : undefined;
			if (found) {
				return found;
			}
		}
		return undefined;
	}

	get view(): IAgentHomeViewState {
		return this.viewState;
	}

	get twoLine(): boolean {
		return isTwoLineView(this.viewState);
	}

	/** The provider behind a chat's model: its orchestration's model ref, else the catalog entry with that label. */
	modelProvider(session: IAgentSessionMeta, label: string): string | undefined {
		const catalog = this.runtime.listCatalog();
		const ref = this.orchestrator.getThread(session.id)?.modelRef;
		return (ref ? catalog.find(item => item.ref === ref) : undefined)?.providerId
			?? catalog.find(item => item.label === label)?.providerId
			// An imported chat names its model as its own app does.
			?? session.importedFrom?.providerId;
	}

	/** The model a chat last ran on: its history, else its loaded orchestration. */
	modelLabel(session: IAgentSessionMeta): string | undefined {
		return session.model || this.orchestrator.getThread(session.id)?.modelLabel;
	}

	liveWork(sessionId: string): AgentHomeWorkState | undefined {
		return this.live.get(sessionId);
	}

	/** Rows carry no summary line between the title and the details; the hover card still shows it. */
	rowSummary(_session: IAgentSessionMeta): IAgentHomeSummary | undefined {
		return undefined;
	}

	rowHeight(element: AgentHomeElement): number {
		if (element.type === 'sessionItem') {
			return SUBGROUP_ROW_HEIGHT;
		}
		if (element.type === 'subgroup' || element.type === 'ticket') {
			// A ticket among a status group's chats has their second line (project, chats, age).
			return element.type === 'subgroup' && element.ticket && this.twoLine ? TWO_LINE_ROW_HEIGHT : SUBGROUP_ROW_HEIGHT;
		}
		if (element.type === 'runGroup') {
			return this.twoLine ? TWO_LINE_ROW_HEIGHT : ROW_HEIGHT;
		}
		if (element.type !== 'session' || isOneLineSession(element.session) || !this.twoLine) {
			return ROW_HEIGHT;
		}
		const summary = element.runMember ? undefined : this.rowSummary(element.session);
		return summary ? SUMMARY_ROW_HEIGHT : TWO_LINE_ROW_HEIGHT;
	}

	/**
	 * What changed on a chat's row since it was last drawn, for its one-shot animations: the summary
	 * swapped for another, or the run just ended. The first drawing of a row shows neither.
	 */
	rowEffects(sessionId: string, text: string, tone: AgentHomeSummaryTone, now: number): { readonly swapped: boolean; readonly ended: boolean } {
		const seen = this.rowMemory.get(sessionId);
		const working = tone === 'live' || tone === 'ask';
		let swappedAt = seen?.swappedAt ?? 0;
		let endedAt = seen?.endedAt ?? 0;
		if (seen && seen.text !== text) {
			swappedAt = now;
		}
		if (seen?.working && !working && (tone === 'done' || tone === 'seen')) {
			endedAt = now;
		}
		this.rowMemory.set(sessionId, { text, working, swappedAt, endedAt });
		return { swapped: now - swappedAt < SUMMARY_SWAP_MS, ended: now - endedAt < RUN_ENDED_MS };
	}

	/** Prompts queued behind the chat's turn, and its subagents still at work. */
	sessionLoad(sessionId: string): { readonly queued: number; readonly agents: number } {
		const status = threadStatus(this.orchestrator.getState(), sessionId);
		return { queued: status.queued, agents: status.running };
	}

	/** The last reply was looked at: not marked unread and not finished out of sight since. */
	replySeen(session: IAgentSessionMeta): boolean {
		return !session.unread && !this.attention.isUnread(session.id);
	}

	/** A chat parked at a usage limit says when it resumes, and the countdown moves with the clock tick. */
	limitBadge(sessionId: string): IAgentHomeStatusBadge | undefined {
		const thread = this.orchestrator.getThread(sessionId);
		if (!thread?.limit || thread.active) {
			return undefined;
		}
		const now = Date.now();
		const clock = limitParkedClock(thread.limit, this.orchestrator.autoResumeDefault(), now);
		return { kind: 'limited', label: limitBadgeLabel(thread.limit, now, clock.auto) };
	}

	get workingSection(): boolean {
		return this.configurationService.getValue<boolean>(AGENT_HOME_WORKING_SECTION_SETTING) !== false;
	}

	prBadge(sessionId: string): IAgentPrBadge | undefined {
		return this.pullRequests ? prBadge(this.pullRequests.links(sessionId)) : undefined;
	}

	/** Reads a chat's pull requests again when they are older than a few seconds; the row redraws when one changed. */
	revalidatePullRequests(sessionId: string): void {
		void this.pullRequests?.revalidate(sessionId);
	}

	/** A single pull request opens; a stack or several open the chat's current one (the view links the rest). */
	openPullRequest(sessionId: string, badge: IAgentPrBadge): void {
		void this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, { host: badge.link.repo.host, owner: badge.link.repo.owner, name: badge.link.repo.name, number: badge.link.number }, sessionId);
	}

	/** Keyboard into the list, on the open chat's row when no row has focus yet, so the arrows start from it. */
	focus(): void {
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		const found = active instanceof AgentEditorInput ? this.findSession(active.sessionId) : undefined;
		// The open chat's group when it is open, else the first open group.
		const tree = (found?.pane.isExpanded() ? found.pane.tree : undefined) ?? this.panes.find(pane => pane.isExpanded() && pane.tree)?.tree;
		if (!tree) {
			return;
		}
		tree.domFocus();
		if (tree.getFocus().length) {
			return;
		}
		if (found && tree.hasElement(found.element)) {
			tree.setFocus([found.element]);
			tree.reveal(found.element);
		}
	}

	/** Opens the Add Project menu (This PC, Git URL, GitHub) under `anchor`. Never a native dialog. */
	async addProject(anchor?: HTMLElement): Promise<void> {
		await this.commandService.executeCommand(VoltProjectCommands.addProject, { anchor });
	}

	/** The project a folder row stands for. A folder that is not a project has no settings. */
	projectFor(uri: URI): IVoltProjectRecord | undefined {
		const root = canonicalProjectRoot(uri).toString();
		return this.voltSessionContext.projects.find(project => !project.scratch && canonicalProjectRoot(project.root).toString() === root);
	}

	openProjectSettings(project: IVoltProjectRecord): void {
		void this.commandService.executeCommand(VOLT_PROJECT_SETTINGS_COMMAND_ID, project.id);
	}

	/** "Cloning 42%" or "Clone failed" for a project row, while that applies. */
	projectStatus(uri: URI): string | undefined {
		const project = this.voltProjects.getByUri(uri);
		switch (project?.state.kind) {
			case 'cloning': return localize('voltAgent.home.cloning', "Cloning {0}%", project.state.percent);
			case 'error': return localize('voltAgent.home.cloneFailed', "Clone failed");
			default: return undefined;
		}
	}

	async startChat(start: AgentChatStart): Promise<void> {
		await startAgentChat(
			this.voltSessionContext,
			this.agentWorkspace,
			this.history,
			this.editorGroupsService,
			this.instantiationService,
			start,
		);
	}

	setView(next: IAgentHomeViewState): void {
		this.viewState = next;
		this.storeView();
		this.syncFilterButton();
		void this.refresh();
	}

	private storeView(): void {
		this.storageService.store(this.viewStorageKey, JSON.stringify(serializeAgentHomeViewState(this.viewState)), StorageScope.PROFILE, StorageTarget.USER);
	}


	/**
	 * Folds every group and every expanded row inside it, so a group opened again starts folded;
	 * the Repositories / Workspaces header stays open so its rows remain.
	 */
	collapseAll(): void {
		for (const pane of this.panes) {
			const tree = pane.tree;
			if (tree) {
				for (const node of tree.getNode(null).children) {
					this.collapseRecursive(tree, node);
				}
			}
			if (pane.group.type !== 'section') {
				pane.setExpanded(false);
			}
		}
	}

	markAllAsRead(): void {
		// Through the lifecycle service, which keeps an undo and shows its toast.
		void this.lifecycle.markAllRead();
	}

	togglePin(session: IAgentSessionMeta): void {
		void this.lifecycle.setPinned(session.id, !session.pinned);
	}

	toggleArchive(session: IAgentSessionMeta): void {
		// A subagent belongs to its parent chat: it is not archived on its own (Delete/Cmd+Backspace on its row does nothing).
		if (!session.archived && this.isSubagentSession(session)) {
			return;
		}
		this.hover.hide();
		void this.lifecycle.setArchived(session.id, !session.archived);
	}

	/** Desktop registers Open in New Window; web and agent-server clients have no second window. */
	get canOpenInNewWindow(): boolean {
		return !!CommandsRegistry.getCommand(OPEN_AGENT_IN_NEW_WINDOW_COMMAND_ID);
	}

	/** A new window with this chat only (and its side chats). The rest of its project stays here. */
	openInNewWindow(session: IAgentSessionMeta): void {
		this.hover.hide();
		void this.commandService.executeCommand(OPEN_AGENT_IN_NEW_WINDOW_COMMAND_ID, session.id);
	}

	/** The project a chat runs in: its binding, else the project of its saved folder. Scratch chats have none. */
	projectOfChat(session: IAgentSessionMeta): IVoltProjectRecord | undefined {
		const bound = this.voltSessionContext.bindingFor(session.id)?.projectId;
		const project = bound ? this.voltSessionContext.getProject(bound) : this.voltSessionContext.projects.find(candidate => sessionBelongsToProject(session, candidate));
		return project && !project.scratch ? project : undefined;
	}

	/** The chat's project and all its chats move to a new window, which opens on this chat. */
	openProjectChatsInNewWindow(session: IAgentSessionMeta): void {
		const project = this.projectOfChat(session);
		if (project) {
			this.hover.hide();
			void this.commandService.executeCommand(OPEN_PROJECT_IN_NEW_WINDOW_COMMAND_ID, project.id, session.id);
		}
	}

	/** Desktop registers Open Project in New Window, as it does Open in New Window. */
	get canOpenProjectInNewWindow(): boolean {
		return !!CommandsRegistry.getCommand(OPEN_PROJECT_IN_NEW_WINDOW_COMMAND_ID);
	}

	/** The project and all its chats move to a new window. */
	openProjectInNewWindow(project: IVoltProjectRecord): void {
		this.hover.hide();
		void this.commandService.executeCommand(OPEN_PROJECT_IN_NEW_WINDOW_COMMAND_ID, project.id);
	}

	/** The … on a project row: the Volt menu, as on an agent tab. The row keeps its buttons while it is open. */
	openProjectMenu(anchor: HTMLElement, row: HTMLElement, project: IVoltProjectRecord): void {
		this.hover.hide();
		row.classList.add('menu-open');
		showVoltMenu<() => void>(this.contextViewService, {
			anchor,
			align: 'left',
			gap: 4,
			width: 260,
			ariaLabel: localize('voltAgent.home.projectActions', "Project Actions"),
			sections: [{
				id: 'project',
				items: [
					...(this.canOpenProjectInNewWindow ? [{ id: 'openInNewWindow', label: localize('voltAgent.home.openInNewWindow', "Open in New Window"), icon: Codicon.linkExternal, data: () => this.openProjectInNewWindow(project) }] : []),
					{ id: 'settings', label: localize('voltAgent.home.projectSettings', "Project Settings"), icon: Codicon.settingsGear, data: () => this.openProjectSettings(project) },
				],
			}],
			onPick: picked => picked.data(),
			onHide: () => row.classList.remove('menu-open'),
		});
	}

	/** Right-click on a project row: the same items as its …. */
	private showProjectContextMenu(project: IVoltProjectRecord, anchor: HTMLElement | { x: number; y: number }): void {
		this.hover.hide();
		const actions: IAction[] = [
			...(this.canOpenProjectInNewWindow ? [
				new Action('volt.home.openProjectInNewWindow', localize('voltAgent.home.openInNewWindow', "Open in New Window"), undefined, true, () => this.openProjectInNewWindow(project)),
			] : []),
			new Action('volt.home.projectSettings', localize('voltAgent.home.projectSettings', "Project Settings"), undefined, true, () => this.openProjectSettings(project)),
		];
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	get selecting(): boolean {
		return !!this.selection;
	}

	isSelected(sessionId: string): boolean {
		return !!this.selection?.has(sessionId);
	}

	/** Select Chats: every chat row gets a checkbox, `session` already checked; a press toggles a row instead of opening it. */
	startSelecting(session: IAgentSessionMeta): void {
		this.hover.hide();
		if (this.selection) {
			this.selection.add(session.id);
			this.rerenderSession(session.id);
		} else {
			this.selection = new Set([session.id]);
			this.rerenderChatRows();
		}
		this.renderSelectBar();
	}

	toggleSelected(sessionId: string): void {
		if (!this.selection) {
			return;
		}
		if (!this.selection.delete(sessionId)) {
			this.selection.add(sessionId);
		}
		this.selectionAnchor = sessionId;
		this.rerenderSession(sessionId);
		this.renderSelectBar();
	}

	/** The chat rows on screen, top to bottom (folded groups and runs of a run group left out). */
	private visibleChatOrder(): string[] {
		const order: string[] = [];
		const seen = new Set<string>();
		const walk = (node: ITreeNode<AgentHomeElement | null, void>) => {
			for (const child of node.children) {
				const element = child.element;
				if (!element || !child.visible) {
					continue;
				}
				if (element.type === 'session' && !element.runMember && !seen.has(element.session.id)) {
					seen.add(element.session.id);
					order.push(element.session.id);
				}
				if (!child.collapsed) {
					walk(child);
				}
			}
		};
		for (const pane of this.panes) {
			if (pane.isExpanded() && pane.tree) {
				walk(pane.tree.getNode());
			}
		}
		return order;
	}

	/**
	 * A Shift- or Cmd-click on a chat while nothing is selected starts the selection. The chat on
	 * screen is where it starts from: Shift takes every row from it to the clicked one, Cmd the two.
	 */
	private startSelectingFromPress(session: IAgentSessionMeta, range: boolean): void {
		this.hover.hide();
		const order = this.visibleChatOrder();
		const shown = shownAgentChat();
		// A new chat nothing was sent in yet is not something to act on with the others.
		const anchor = shown && shown !== session.id && order.includes(shown) && (this.history.get(shown)?.turnCount ?? 0) > 0 ? shown : undefined;
		const picked = range ? chatRange(order, anchor, session.id) : [...(anchor ? [anchor] : []), session.id];
		this.selection = new Set(picked.length ? picked : [session.id]);
		this.selectionAnchor = anchor ?? session.id;
		this.rerenderChatRows();
		this.renderSelectBar();
	}

	/** Shift-click while selecting: every row from the chat picked last to this one joins the selection. */
	private selectRangeTo(sessionId: string): void {
		if (!this.selection) {
			return;
		}
		for (const id of chatRange(this.visibleChatOrder(), this.selectionAnchor, sessionId)) {
			this.selection.add(id);
		}
		this.rerenderChatRows();
		this.renderSelectBar();
	}

	/** The selected chats that still exist, in the list's order. */
	private selectedSessions(): IAgentSessionMeta[] {
		return inListOrder(this.selection ?? [], this.visibleChatOrder())
			.map(id => this.history.get(id))
			.filter((session): session is IAgentSessionMeta => !!session);
	}

	/** Right-click on the selection: one menu for all of it. */
	private showSelectionMenu(anchor: HTMLElement | { x: number; y: number }): void {
		this.hover.hide();
		const sessions = this.selectedSessions();
		const count = sessions.length;
		if (!count) {
			return;
		}
		const pin = bulkToggleTarget(sessions.map(session => !!session.pinned));
		const settle = bulkToggleTarget(sessions.map(session => !!session.settled));
		const archive = bulkToggleTarget(sessions.map(session => !!session.archived));
		const unread = sessions.some(session => session.unread || this.attention.isUnread(session.id));
		const each = (run: (session: IAgentSessionMeta) => Promise<unknown>) => async () => {
			// One after the other: the lifecycle's Undo joins actions of one kind made in a row.
			for (const session of sessions) {
				await run(session);
			}
		};
		const actions: IAction[] = [
			new Action('volt.home.selection.count', localize('voltAgent.home.selection.count', "{0} Chats Selected", count), undefined, false),
			new Separator(),
			new Action('volt.home.selection.reply', localize('voltAgent.home.selection.reply', "Reply to {0} Chats", count), undefined, true, () => this.replyToSelected(sessions)),
			...(this.canOpenInNewWindow ? [new Action('volt.home.selection.newWindow', localize('voltAgent.home.selection.newWindow', "Open {0} Chats in New Window", count), undefined, true, () => this.openSelectedInNewWindow())] : []),
			new Separator(),
			new Action('volt.home.selection.pin', pin ? localize('voltAgent.home.pin', "Pin") : localize('voltAgent.home.unpin', "Unpin"), undefined, true, each(session => this.lifecycle.setPinned(session.id, pin))),
			new Action('volt.home.selection.read', localize('voltAgent.home.selection.markRead', "Mark as Read"), undefined, unread, each(session => this.history.setUnread(session.id, false))),
			new Action('volt.home.selection.settle', settle ? localize('voltAgent.home.settle', "Move to Settled") : localize('voltAgent.home.unsettle', "Move Out of Settled"), undefined, true, each(session => this.lifecycle.setSettled(session.id, settle))),
			new Separator(),
			new Action('volt.home.selection.archive', archive ? localize('voltAgent.home.selection.archive', "Archive {0} Chats", count) : localize('voltAgent.home.selection.unarchive', "Unarchive {0} Chats", count), undefined, true, async () => {
				await each(session => this.lifecycle.setArchived(session.id, archive))();
				// Archived chats leave the list, and the selection with them.
				this.stopSelecting();
			}),
			new Separator(),
			new Action('volt.home.selection.clear', localize('voltAgent.home.selection.clear', "Clear Selection"), undefined, true, () => this.stopSelecting()),
		];
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	/**
	 * One message to every selected chat. Each chat gets it as its own prompt: it starts a turn where
	 * the chat is idle and queues behind the running turn where it is not. Settled and archived chats
	 * come back first, as they do when written to one at a time.
	 */
	private async replyToSelected(sessions: readonly IAgentSessionMeta[]): Promise<void> {
		const count = sessions.length;
		const names = sessions.map(session => session.title || localize('voltAgent.home.untitledChat', "Untitled")).join(', ');
		const text = await this.instantiationService.invokeFunction(accessor => accessor.get(IQuickInputService)).input({
			title: localize('voltAgent.home.selection.replyTitle', "Reply to {0} Chats", count),
			prompt: localize('voltAgent.home.selection.replyPrompt', "To: {0}", names),
			placeHolder: localize('voltAgent.home.selection.replyPlaceholder', "Write one follow-up for all of them"),
			ignoreFocusLost: true,
		});
		const message = text?.trim();
		if (!message) {
			return;
		}
		const catalog = this.runtime.listCatalog();
		const results = await Promise.all(sessions.map(async session => {
			try {
				await this.lifecycle.bringBack(session.id);
				// A chat not opened since the app started is not tied to its project yet; opening it does
				// that, and so must a message sent without opening it, or its agent has no folder to run in.
				if (!this.voltSessionContext.bindingFor(session.id)) {
					const folder = sessionFolders(session)[0];
					const project = folder ? this.projectFor(uriFromStoredRoot(folder)) : undefined;
					if (project) {
						attachSessionToProject(this.voltSessionContext, this.agentWorkspace, this.history, session.id, project);
					}
				}
				// Each chat answers on its own model: one that has not run since the app started would
				// otherwise take whichever model was used last.
				// The chat's record names its model by label ("Grok 4.7"); older records hold the ref.
				const modelRef = this.orchestrator.getThread(session.id)?.modelRef
					? undefined
					: catalog.find(item => item.enabled && (item.ref === session.model || item.label === session.model))?.ref;
				const result = await this.orchestrator.submit(session.id, { text: message, display: { text: message }, ...(modelRef ? { modelRef } : {}) }, 'auto');
				return result.outcome !== 'rejected';
			} catch {
				return false;
			}
		}));
		const sent = results.filter(Boolean).length;
		const notifications = this.instantiationService.invokeFunction(accessor => accessor.get(INotificationService));
		if (sent === count) {
			notifications.info(localize('voltAgent.home.selection.sent', "Sent to {0} chats", sent));
			this.stopSelecting();
		} else {
			const failed = sessions.filter((_session, index) => !results[index]).map(session => session.title).join(', ');
			notifications.warn(localize('voltAgent.home.selection.sentSome', "Sent to {0} of {1} chats. Not sent to: {2}", sent, count, failed));
		}
	}

	stopSelecting(): void {
		if (!this.selection) {
			return;
		}
		// The bar goes away under a keyboard on its buttons; the list takes it back.
		const hadKeyboard = this.selectBar.contains(getWindow(this.element).document.activeElement);
		this.selection = undefined;
		this.selectionAnchor = undefined;
		this.rerenderChatRows();
		this.renderSelectBar();
		if (hadKeyboard) {
			this.focus();
		}
	}

	/** Only the checked chats move to a new window, which shows the first one checked. */
	private openSelectedInNewWindow(): void {
		const ids = [...this.selection ?? []];
		if (!ids.length) {
			return;
		}
		this.stopSelecting();
		void this.commandService.executeCommand(OPEN_AGENT_IN_NEW_WINDOW_COMMAND_ID, ids);
	}

	private renderSelectBar(): void {
		const count = this.selection?.size ?? 0;
		this.selectBar.classList.toggle('hidden', !this.selection);
		this.selectCount.textContent = String(count);
		this.selectOpen.element.setAttribute('aria-label', localize('voltAgent.home.openSelectedInNewWindow', "Open {0} selected in New Window", count));
		this.selectOpen.enabled = count > 0;
	}

	/** Space toggles the focused chat; Escape leaves selection mode. Fields (a rename, the search) keep their keys. */
	private onSelectionKey(e: KeyboardEvent): void {
		if (!this.selection || e.isComposing || (isHTMLElement(e.target) && e.target.closest('input, textarea, [contenteditable="true"]'))) {
			return;
		}
		if (e.key === 'Escape') {
			EventHelper.stop(e, true);
			this.stopSelecting();
			return;
		}
		if (e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
			const focused = this.focusedSession();
			if (focused) {
				EventHelper.stop(e, true);
				this.toggleSelected(focused.id);
			}
		}
	}

	/** Checked chats that left the list (moved, archived, filtered out) drop out of the selection. */
	private pruneSelection(nodes: readonly IAgentHomeNode[]): void {
		const selection = this.selection;
		if (!selection?.size) {
			return;
		}
		const listed = new Set<string>();
		const walk = (children: readonly IAgentHomeNode[]) => {
			for (const node of children) {
				if (node.element.type === 'session' && !node.element.runMember) {
					listed.add(node.element.session.id);
				}
				if (node.children) {
					walk(node.children);
				}
			}
		};
		walk(nodes);
		for (const id of selection) {
			if (!listed.has(id)) {
				selection.delete(id);
			}
		}
		this.renderSelectBar();
	}

	/** Draws every chat row again (selection mode on or off); `tree.rerender()` alone does not redraw rows. */
	private rerenderChatRows(): void {
		for (const pane of this.panes) {
			const tree = pane.tree;
			if (!tree) {
				continue;
			}
			const walk = (node: ITreeNode<AgentHomeElement | null, void>) => {
				for (const child of node.children) {
					if (child.element?.type === 'session' && !child.element.runMember) {
						tree.rerender(child.element);
					}
					walk(child);
				}
			};
			walk(tree.getNode(null));
		}
	}

	settle(session: IAgentSessionMeta): void {
		if (this.isSubagentSession(session)) {
			return;
		}
		this.hover.hide();
		void this.lifecycle.setSettled(session.id, true);
	}

	unsettle(session: IAgentSessionMeta): void {
		this.hover.hide();
		void this.lifecycle.setSettled(session.id, false);
	}

	/**
	 * The … at the end of an agent tab: the Volt menu, with each action's icon and the shortcut that
	 * runs it on the focused row. The row keeps its buttons while the menu is open.
	 */
	openRowMenu(anchor: HTMLElement, row: HTMLElement, session: IAgentSessionMeta): void {
		this.hover.hide();
		const shortcut = (commandId: string | undefined) => commandId ? this.keybindingService.lookupKeybinding(commandId)?.getLabel() ?? undefined : undefined;
		const item = (id: string, label: string, icon: ThemeIcon | (() => HTMLElement), commandId: string | undefined, run: () => void, disabled = false): IVoltMenuItem<() => void> =>
		({ id, label, icon, keybinding: shortcut(commandId), disabled, data: run });
		const grouped = !this.scoped && chatGroupOf(this.chatGroups, session.id) !== undefined;
		row.classList.add('menu-open');
		showVoltMenu<() => void>(this.contextViewService, {
			anchor,
			// Opens toward the chat, from the … rightward; at the window's right edge (Related Chats) it flips.
			align: 'left',
			gap: 4,
			// Wide enough for "Open Multiple Chats in New Window…" in full.
			width: 300,
			ariaLabel: localize('voltAgent.home.moreActions', "More Actions"),
			sections: [
				{
					id: 'open',
					items: [
						...(this.canOpenInNewWindow ? [
							item('openInNewWindow', localize('voltAgent.home.openInNewWindow', "Open in New Window"), () => createHomeMenuIcon('openInNewWindow'), OPEN_AGENT_CHAT_IN_NEW_WINDOW_FROM_LIST_COMMAND_ID, () => this.openInNewWindow(session)),
							...(this.canOpenProjectInNewWindow && this.projectOfChat(session) ? [item('openProjectChats', localize('voltAgent.home.openProjectChatsInNewWindow', "Open Project Chats in New Window"), () => createHomeMenuIcon('openProjectChats'), undefined, () => this.openProjectChatsInNewWindow(session))] : []),
							item('select', localize('voltAgent.home.openMultipleInNewWindow', "Open Multiple Chats in New Window…"), () => createHomeMenuIcon('openMultiple'), undefined, () => this.startSelecting(session)),
						] : []),
						// A chat not sent yet has no stored title to rename.
						item('rename', localize('voltAgent.home.rename', "Rename"), () => createHomeMenuIcon('rename'), RENAME_AGENT_CHAT_COMMAND_ID, () => this.startRename(session), !this.history.get(session.id)),
						item('copyLink', localize('voltAgent.home.copyLink', "Copy Link"), Codicon.link, undefined, () => this.commandService.executeCommand(COPY_CHAT_LINK_COMMAND_ID, session.id), !this.history.get(session.id)),
					],
				},
				// A chat in a group the user made: back out to the list, as Remove from Group on its right-click menu.
				...(grouped ? [{
					id: 'group',
					items: [item('leaveGroup', localize('voltAgent.home.chatGroup.leave', "Remove from Group"), () => createHomeMenuIcon('leaveGroup'), undefined, () => this.setChatGroups(moveChatToGroup(this.chatGroups, session.id, undefined)))],
				}] : []),
				// A subagent is not archived on its own: it goes with its parent chat.
				...(this.isSubagentSession(session) && !session.archived ? [] : [{
					id: 'archive',
					items: [item('archive', session.archived ? localize('voltAgent.home.unarchive', "Unarchive") : localize('voltAgent.home.archive', "Archive"), () => createHomeMenuIcon('archive'), ARCHIVE_AGENT_CHAT_COMMAND_ID, () => this.toggleArchive(session))],
				}]),
			],
			onPick: picked => picked.data(),
			onHide: () => row.classList.remove('menu-open'),
		});
	}

	/** The chat whose row has the keyboard in one of this list's groups, for the row shortcuts. */
	focusedSession(): IAgentSessionMeta | undefined {
		const active = getWindow(this.element).document.activeElement;
		for (const pane of this.panes) {
			const tree = pane.tree;
			if (tree && active && tree.getHTMLElement().contains(active)) {
				const focused = tree.getFocus()[0];
				return focused?.type === 'session' && !focused.runMember ? focused.session : undefined;
			}
		}
		return undefined;
	}

	/** A folder the user made, inside a group, with the keyboard on its row: F2 names it there. */
	renameFocusedFolder(): boolean {
		const active = getWindow(this.element).document.activeElement;
		for (const pane of this.panes) {
			const tree = pane.tree;
			if (tree && active && tree.getHTMLElement().contains(active)) {
				const focused = tree.getFocus()[0];
				if (focused?.type === 'subgroup' && focused.by === 'group' && focused.id !== AGENT_HOME_NO_GROUP_ID && !this.scoped) {
					this.startChatGroupRename(focused.id);
					return true;
				}
				return false;
			}
		}
		return false;
	}

	/** A chat not sent yet has no stored title to rename. */
	private renameAction(session: IAgentSessionMeta): IAction {
		return new Action('volt.home.rename', localize('voltAgent.home.rename', "Rename"), undefined, !!this.history.get(session.id), () => this.startRename(session));
	}

	get renamingId(): string | undefined {
		return this.rename?.id;
	}

	/** "AWS · t4g.medium" when this window is a machine window, else undefined. */
	windowMachineLabel(): string | undefined {
		const id = this.cloudMachines.windowMachineId;
		const machine = id ? this.cloudMachines.machine(id) : undefined;
		return id ? (machine ? machineLabel(machine) : localize('voltAgent.home.cloudMachine', "Cloud machine")) : undefined;
	}

	/** The title an agent tab shows: a name just saved from its row, else the stored one. */

	titleOf(session: IAgentSessionMeta): string {
		return this.savingTitles.get(session.id) ?? session.title;
	}

	get renameValue(): string {
		return this.rename?.value ?? '';
	}

	set renameValue(value: string) {
		if (this.rename) {
			this.rename.value = value;
		}
	}

	/** True once per rename: its first draw selects the whole title. */
	takeRenameSelectAll(): boolean {
		const select = !!this.rename?.selectAll;
		if (this.rename) {
			this.rename.selectAll = false;
		}
		return select;
	}

	private readChatGroups(): IAgentHomeChatGroup[] {
		try {
			return reviveChatGroups(JSON.parse(this.storageService.get(AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, StorageScope.PROFILE) ?? '[]'));
		} catch {
			return [];
		}
	}

	private setChatGroups(groups: IAgentHomeChatGroup[]): void {
		this.chatGroups = groups;
		this.storageService.store(AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, JSON.stringify(groups), StorageScope.PROFILE, StorageTarget.USER);
		this.scheduleRefresh();
	}

	/**
	 * A new group, holding `session` when one is given, inside the folder `parentId` when one is
	 * given; its header (or, nested, a name box) opens to name it.
	 */
	newChatGroup(session?: IAgentSessionMeta, parentId?: string): void {
		const id = generateUuid();
		const folderName = localize('voltAgent.home.chatGroup.newFolderName', "New Folder");
		let groups = addChatGroup(this.chatGroups, id, parentId !== undefined ? folderName : localize('voltAgent.home.chatGroup.newName', "New Group"), parentId);
		if (!groups.some(group => group.id === id)) {
			return;
		}
		if (session) {
			groups = moveChatToGroup(groups, session.id, id);
		}
		if (parentId !== undefined) {
			// A folder in a folder is named in its own row (the list draws the field); its group opens to show it.
			this.folderRename = { id, value: folderName, fresh: true };
			const root = chatGroupPath(groups, parentId)[0];
			if (root) {
				this.chatGroupPane(root.id)?.setExpanded(true);
			}
		} else {
			this.renameGroupAfterBuild = id;
		}
		// A new group has to be seen to be named and filled: groups become the first level, what was first the second.
		if (this.viewState.grouping !== 'group') {
			this.viewState = withGrouping({ ...this.viewState, subGrouping: 'group' }, 'group');
			this.storeView();
		}
		this.setChatGroups(groups);
	}

	/** The folder whose name is a field in its row: made just now (`fresh`, Escape removes it) or being renamed. */
	private folderRename: { readonly id: string; value: string; readonly fresh: boolean } | undefined;

	get folderRenameId(): string | undefined {
		return this.folderRename?.id;
	}

	get folderRenameValue(): string {
		return this.folderRename?.value ?? '';
	}

	set folderRenameValue(value: string) {
		if (this.folderRename) {
			this.folderRename.value = value;
		}
	}

	/**
	 * Saves the folder's name (`undefined` cancels). "a/b" names it a and makes b inside it, as the
	 * Explorer's New Folder takes a path. A folder just made goes away when cancelled or left empty.
	 */
	finishFolderRename(value: string | undefined): void {
		const rename = this.folderRename;
		if (!rename) {
			return;
		}
		this.folderRename = undefined;
		const parts = (value ?? '').split('/').map(part => part.trim()).filter(Boolean);
		let groups = this.chatGroups;
		if (!parts.length) {
			if (rename.fresh) {
				groups = removeChatGroup(groups, rename.id);
			}
		} else {
			groups = renameChatGroup(groups, rename.id, parts[0]);
			let parent = rename.id;
			for (const part of parts.slice(1)) {
				const child = generateUuid();
				groups = addChatGroup(groups, child, part, parent);
				parent = child;
			}
		}
		this.setChatGroups(groups);
	}

	private chatGroupPane(groupId: string): AgentHomeSectionPane | undefined {
		return this.panes.find(pane => chatGroupIdOf(pane.group) === groupId);
	}

	private startChatGroupRename(groupId: string): void {
		const group = this.chatGroups.find(candidate => candidate.id === groupId);
		const pane = this.chatGroupPane(groupId);
		if (!group) {
			return;
		}
		this.hover.hide();
		if (!pane && group.parentId !== undefined) {
			// A folder in a folder: its name turns into a field in its own row.
			this.folderRename = { id: groupId, value: group.name, fresh: false };
			this.scheduleRefresh();
			return;
		}
		if (!pane) {
			// Listed as a header under a status, not as a group of its own: there is no header field to type in.
			// Kept open through focus coming back from the menu that made the folder.
			void this.quickInputService.input({ value: group.name, prompt: group.parentId !== undefined ? localize('voltAgent.home.chatGroup.renameFolderPrompt', "Name the folder") : localize('voltAgent.home.chatGroup.renamePrompt', "Rename group"), ignoreFocusLost: true }).then(name => {
				if (name?.trim() && name.trim() !== group.name) {
					this.setChatGroups(renameChatGroup(this.chatGroups, groupId, name));
				}
			});
			return;
		}
		pane.startRename(group.name, name => {
			if (name !== undefined && name.trim() && name.trim() !== group.name) {
				this.setChatGroups(renameChatGroup(this.chatGroups, groupId, name));
			}
		});
	}

	/** Rename and Delete for a group the user made; deleting hands its chats back to the list. */
	showChatGroupMenu(groupId: string, anchor: HTMLElement | { x: number; y: number }): void {
		this.hover.hide();
		// As the Explorer's folder menu opens with New File... and New Folder...: what goes in it first.
		const newChat = new Action('volt.home.chatGroup.newChat', localize('voltAgent.home.chatGroup.newChat', "New Chat"), undefined, true, () => this.newChatInGroup(groupId));
		const actions: IAction[] = [
			newChat,
			new Action('volt.home.chatGroup.newFolder', localize('voltAgent.home.chatGroup.newFolder', "New Folder..."), undefined, true, () => this.newChatGroup(undefined, groupId)),
			new Separator(),
			new Action('volt.home.chatGroup.rename', localize('voltAgent.home.chatGroup.rename', "Rename Group"), undefined, true, () => this.startChatGroupRename(groupId)),
			new Action('volt.home.chatGroup.top', localize('voltAgent.home.chatGroup.top', "Move to Top"), undefined, this.chatGroups[0]?.id !== groupId, () => {
				const group = this.chatGroups.find(candidate => candidate.id === groupId);
				if (group) {
					this.setChatGroups([group, ...this.chatGroups.filter(candidate => candidate !== group)]);
				}
			}),
			new Action('volt.home.chatGroup.new', localize('voltAgent.home.chatGroup.new', "New Group"), undefined, true, () => this.newChatGroup()),
			new Separator(),
			new Action('volt.home.chatGroup.delete', localize('voltAgent.home.chatGroup.delete', "Delete Group"), undefined, true, () => this.setChatGroups(removeChatGroup(this.chatGroups, groupId))),
		];
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
			// New Chat shows the shortcut that starts one anywhere, as New File... does in the Explorer.
			getKeyBinding: action => action === newChat ? this.keybindingService.lookupKeybinding(NEW_AGENT_COMMAND_ID) : undefined,
		});
	}

	/**
	 * New Chat from a folder's menu: a new chat in the project in use (the unsent draft there, as New
	 * Chat reuses it), opened, and filed in the folder so it lists there from its first line.
	 */
	private async newChatInGroup(groupId: string): Promise<void> {
		// A ticket's group: the new chat is spun off the ticket (linked to it, on its branch, told what was done),
		// as the side toolbar's Spin off does, and so lists inside the ticket.
		const parent = groupId.startsWith('ticket:') ? this.chatGroups.find(group => group.id === groupId)?.chats.find(id => !!this.history.get(id)) : undefined;
		if (parent) {
			await this.commandService.executeCommand(SPIN_OFF_CHAT_COMMAND_ID, parent);
			return;
		}
		await this.startChat({ kind: 'active' });
		const opened = findAgentPanelGroup(this.editorGroupsService.mainPart).activeEditor;
		if (opened instanceof AgentEditorInput && this.chatGroups.some(group => group.id === groupId)) {
			this.setChatGroups(moveChatToGroup(this.chatGroups, opened.sessionId, groupId));
		}
	}

	/** "Move to Group" in a chat's menu: each group, New Group, and the way back out. */
	private chatGroupActions(session: IAgentSessionMeta): IAction[] {
		if (this.scoped) {
			return [];
		}
		const current = chatGroupOf(this.chatGroups, session.id)?.id;
		const move = (groupId: string | undefined) => {
			this.setChatGroups(moveChatToGroup(this.chatGroups, session.id, groupId));
			// A settled or snoozed chat comes back to the list with its group, unless groups list those too.
			if (groupId !== undefined && !this.shelvesInGroups) {
				void (async () => {
					if (session.snoozed) {
						await this.lifecycle.setSnoozed(session.id, false);
					}
					if (session.settled) {
						await this.lifecycle.setSettled(session.id, false);
					}
				})();
			}
		};
		return [new SubmenuAction('volt.home.chatGroup', localize('voltAgent.home.chatGroup.move', "Move to Group"), [
			...this.chatGroups.map(group => toAction({ id: `volt.home.chatGroup.to.${group.id}`, label: chatGroupPath(this.chatGroups, group.id).map(folder => folder.name).join(' / '), checked: group.id === current, run: () => move(group.id === current ? undefined : group.id) })),
			...(this.chatGroups.length ? [new Separator()] : []),
			toAction({ id: 'volt.home.chatGroup.newWith', label: localize('voltAgent.home.chatGroup.new', "New Group"), run: () => this.newChatGroup(session) }),
		]),
		// Out of its group in one click, without opening the submenu.
		...(current !== undefined ? [toAction({ id: 'volt.home.chatGroup.leave', label: localize('voltAgent.home.chatGroup.leave', "Remove from Group"), run: () => move(undefined) })] : []),
		];
	}

	/** Turns the chat's title into a field in its row. */
	startRename(session: IAgentSessionMeta): void {
		this.hover.hide();
		if (this.rename) {
			this.finishRename(this.rename.value, false);
		}
		this.rename = { id: session.id, value: this.titleOf(session), selectAll: true };
		this.rerenderSession(session.id);
	}

	/**
	 * Draws a chat's rows again, in every group that lists it. `tree.rerender()` with no row does
	 * nothing in a list without dynamic heights, so the row is named.
	 */
	private rerenderSession(id: string): void {
		for (const pane of this.panes) {
			const element = pane.findSession(id);
			if (element && pane.tree?.hasElement(element)) {
				pane.tree.rerender(element);
			}
		}
	}

	/**
	 * Saves the name typed (`undefined` cancels). An empty name hands the chat back to its automatic
	 * title. `refocus`: Enter and Escape leave the keyboard in the list; a click elsewhere keeps its focus.
	 */
	finishRename(value: string | undefined, refocus: boolean): void {
		const rename = this.rename;
		if (!rename) {
			return;
		}
		this.rename = undefined;
		const meta = this.history.get(rename.id);
		const title = value?.trim();
		if (meta && title !== undefined && title !== meta.title) {
			if (title) {
				this.savingTitles.set(rename.id, title);
			}
			void this.history.rename(rename.id, title || undefined).finally(() => this.savingTitles.delete(rename.id));
		}
		if (refocus) {
			this.panes.find(pane => pane.findSession(rename.id))?.tree?.domFocus();
		}
		this.rerenderSession(rename.id);
		this.rerenderRows();
		if (this.refreshAfterRename) {
			this.refreshAfterRename = false;
			this.scheduleRefresh();
		}
	}

	/** The clock on an agent tab: quick picks, or Custom… for a date or a duration. */
	openSnoozeMenu(anchor: HTMLElement, session: IAgentSessionMeta): void {
		this.hover.hide();
		showAgentSnoozeMenu(this.contextViewService, anchor, this.layoutService.activeContainer, until => void this.lifecycle.setSnoozed(session.id, true, until));
	}

	/** The bell on a snoozed tab: back to the list now. */
	wake(session: IAgentSessionMeta): void {
		this.hover.hide();
		void this.lifecycle.setSnoozed(session.id, false);
	}

	openFilterMenu(anchor: HTMLElement): void {
		const pane = this;
		showAgentHomeFilterMenu(this.contextViewService, anchor, {
			get view() {
				return pane.view;
			},
			setView: next => pane.setView(next),
			get workingSection() {
				return pane.workingSection;
			},
			setWorkingSection: on => void pane.configurationService.updateValue(AGENT_HOME_WORKING_SECTION_SETTING, on),
			collapseAll: () => pane.collapseAll(),
			markAllAsRead: () => pane.markAllAsRead(),
			get machines() {
				return pane.filterMachines();
			},
			...(pane.scoped || pane.inbox ? {} : { newGroup: () => pane.newChatGroup() }),
			...(!pane.inbox && pane.iconColumn?.isOn('volt.fleet') ? { openFleet: () => void pane.commandService.executeCommand(OPEN_FLEET_COMMAND_ID) } : {}),
		});
	}

	/** Chat id to the cloud machine it launched. Empty in a machine's own window: every chat there is that machine's. */
	private chatMachines(): Map<string, string> {
		const map = new Map<string, string>();
		if (this.cloudMachines.windowMachineId) {
			return map;
		}
		for (const machine of this.cloudMachines.machines()) {
			if (machine.chatId && machine.provider !== 'device') {
				map.set(machine.chatId, machine.id);
			}
		}
		return map;
	}

	/** The cloud machines that have chats in this list, newest chat first, for the Environment filter. */
	private filterMachines(): IAgentHomeFilterMachine[] {
		const chatMachines = this.chatMachines();
		const found = new Map<string, { label: string; stamp: number }>();
		for (const session of this.history.list({ includeArchived: this.viewState.archived === 'show', inWindow: true })) {
			const id = sessionMachineId(session, chatMachines);
			if (!id) {
				continue;
			}
			const stamp = session.updatedAt || session.createdAt;
			const known = found.get(id);
			if (!known) {
				found.set(id, { label: session.machine?.label ?? id, stamp });
			} else if (stamp > known.stamp) {
				known.stamp = stamp;
			}
		}
		return [...found].sort((a, b) => b[1].stamp - a[1].stamp).map(([id, entry]) => {
			const machine = this.cloudMachines.machine(id);
			// "AWS · t4g.medium · volt-w9b14fa": two machines of one size are told apart by the name.
			const name = machine ? machineLabel(machine) : entry.label;
			const host = machine?.tailnetHost ?? id;
			return { id, label: name.includes(host) ? name : `${name} · ${host}`, provider: machine?.provider === 'device' ? 'device' : 'aws' };
		});
	}

	/** Active projects and No Project under a group header's +; the pick starts the new chat. */
	openNewChatMenu(anchor: HTMLElement): void {
		const active = this.voltSessionContext.activeProject?.root.toString();
		const seen = new Set<string>();
		const projects = this.voltSessionContext.projects
			.filter(project => {
				// Two records can share a folder (an older stored id); list the folder once.
				const key = project.root.toString();
				if (seen.has(key)) {
					return false;
				}
				seen.add(key);
				const state = this.voltProjects.getByUri(project.root)?.state.kind;
				return state === undefined || state === 'ready';
			})
			.map(project => ({ root: project.root, name: project.displayName, current: project.root.toString() === active }));
		showAgentHomeNewChatMenu(this.contextViewService, anchor, projects, choice => void this.startChat(choice));
	}

	/** Right-click on an agent tab: pin, settle, snooze, Auto-settle, archive. */
	showSessionMenu(session: IAgentSessionMeta, anchor: HTMLElement | { x: number; y: number }): void {
		this.hover.hide();
		const thread = this.orchestrator.getThread(session.id);
		// Work in the background (the chat need not be open): its turn, subagents, a restart or resume Volt has lined up.
		const working = session.status === 'running' || !!thread?.active || !!thread?.rescue || (!!thread?.limit && thread.limit.auto !== false)
			|| this.orchestrator.tasksOf(session.id).some(task => task.source === 'volt' && isLiveTaskState(task.state));
		// A subagent lives under its parent chat: no Settled shelf, no Auto-settle and no archiving of its own.
		const subagent = this.isSubagentSession(session);
		// The cloud machine the chat runs on: open a window on it, or remove it (the save-first dialog).
		const machine = this.cloudMachines.machineOfChat(session.id);
		const machineActions: IAction[] = machine ? [
			new Separator(),
			...(this.cloudMachines.windowMachineId === machine.id ? [] : [
				new Action('volt.home.machineOpen', localize('voltAgent.home.machineOpen', "Open Window on {0}", machineLabel(machine)), undefined, true, () => this.cloudMachines.openMachine(machine.id)),
			]),
			new Action('volt.home.machineRemove', localize('voltAgent.home.machineRemove', "Remove {0}…", machineLabel(machine)), undefined, true, () => this.cloudMachines.remove(machine.id)),
		] : [];
		const actions: IAction[] = [
			...(working ? [
				new Action('volt.home.stop', localize('voltAgent.home.stop', "Stop"), undefined, true, () => this.orchestrator.cancel(session.id, { cascade: 'all' })),
				new Separator(),
			] : []),
			...(this.canOpenInNewWindow ? [
				new Action('volt.home.openInNewWindow', localize('voltAgent.home.openInNewWindow', "Open in New Window"), undefined, true, () => this.openInNewWindow(session)),
				...(this.canOpenProjectInNewWindow && this.projectOfChat(session) ? [new Action('volt.home.openProjectChats', localize('voltAgent.home.openProjectChatsInNewWindow', "Open Project Chats in New Window"), undefined, true, () => this.openProjectChatsInNewWindow(session))] : []),
				new Action('volt.home.select', localize('voltAgent.home.openMultipleInNewWindow', "Open Multiple Chats in New Window…"), undefined, true, () => this.startSelecting(session)),
			] : []),
			this.renameAction(session),
			new Action('volt.home.copyLink', localize('voltAgent.home.copyLink', "Copy Link"), undefined, !!this.history.get(session.id), () => this.commandService.executeCommand(COPY_CHAT_LINK_COMMAND_ID, session.id)),
			new Action('volt.home.pin', session.pinned ? localize('voltAgent.home.unpin', "Unpin") : localize('voltAgent.home.pin', "Pin"), undefined, !session.archived, () => this.lifecycle.setPinned(session.id, !session.pinned)),
			...(session.archived ? [] : this.chatGroupActions(session)),
			new Separator(),
			...(subagent ? [] : [new Action('volt.home.settle', session.settled ? localize('voltAgent.home.unsettle', "Move Out of Settled") : localize('voltAgent.home.settle', "Move to Settled"), undefined, true, () => this.lifecycle.setSettled(session.id, !session.settled))]),
			new Action('volt.home.snooze', session.snoozed ? localize('voltAgent.home.unsnooze', "Unsnooze") : localize('voltAgent.home.snoozeAction', "Snooze…"), undefined, true, async () => {
				if (session.snoozed) {
					await this.lifecycle.setSnoozed(session.id, false);
				} else {
					// The picker hangs from an element; a right-click at a point falls back to the list.
					this.openSnoozeMenu(isHTMLElement(anchor) ? anchor : this.treeContainer, session);
				}
			}),
			// Off keeps the chat out of Settled however long it sits idle; settling by hand still works.
			...(subagent ? [] : [new SubmenuAction('volt.home.autoSettle', localize('voltAgent.home.autoSettle', "Auto-settle"), [
				toAction({ id: 'volt.home.autoSettle.on', label: localize('voltAgent.home.autoSettleOn', "Enabled"), checked: session.autoSettle !== false, run: () => this.history.setAutoSettle(session.id, true) }),
				toAction({ id: 'volt.home.autoSettle.off', label: localize('voltAgent.home.autoSettleOff', "Disabled"), checked: session.autoSettle === false, run: () => this.history.setAutoSettle(session.id, false) }),
			])]),
			...(subagent && !session.archived ? [] : [
				new Separator(),
				new Action('volt.home.archive', session.archived ? localize('voltAgent.home.unarchive', "Unarchive") : localize('voltAgent.home.archive', "Archive"), undefined, true, () => this.lifecycle.setArchived(session.id, !session.archived)),
			]),
			...machineActions,
		];
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	/** Open Workspace on the project header: recents, folders on this Mac, clone, new folder. A second click closes it. */
	openWorkspaceMenu(anchor: HTMLElement): void {
		void showAgentProjectMenu(this.instantiationService, anchor, this.voltSessionContext.activeProject?.root);
	}

	/**
	 * Chats, picked while a page (Tickets, Fleet, Pull Requests...) holds the panel: back to the chat
	 * that was on screen before it, or an empty new chat when there was none (or it is gone).
	 */
	private returnToChat(): void {
		if (findAgentPanelGroup(this.editorGroupsService.mainPart).activeEditor instanceof AgentEditorInput) {
			return;
		}
		const last = lastShownAgentChat();
		if (last && this.history.get(last)) {
			void this.openChat(last);
		} else {
			void this.startChat({ kind: 'active' });
		}
	}

	/** The chat picked last: a press on it does not open it again. It may still be loading (see isShownChat). */
	isActiveChat(sessionId: string): boolean {
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		return active instanceof AgentEditorInput && active.sessionId === sessionId;
	}

	/**
	 * The chat on screen keeps the highlight, not list selection (clicking elsewhere clears that). A
	 * picked chat takes it once its transcript is drawn, never before.
	 */
	isShownChat(sessionId: string): boolean {
		return shownAgentChat() === sessionId;
	}

	/** The chat on screen a build was asked to add a row for (see syncShownRows). */
	private rowBuiltFor: string | undefined;
	/** That build scrolls the new row into view. */
	private revealAfterBuild: string | undefined;

	/**
	 * Moves the highlight on the rows drawn now, in the task that drew the chat. A chat whose row is
	 * scrolled out of its list is scrolled into view, so the highlight is always there to see.
	 */
	private syncShownRows(): void {
		const shown = shownAgentChat();
		if (this.inboxHeld !== undefined && this.inboxHeld !== shown) {
			// The user moved on from a chat they have read: its row leaves the Inbox.
			this.refreshNextFrame();
		}
		for (const row of this.element.querySelectorAll<HTMLElement>('.volt-agent-home-row.active-chat')) {
			if (row.dataset.chatId !== shown) {
				row.classList.remove('active-chat');
			}
		}
		if (!shown) {
			return;
		}
		let drawn = false;
		for (const row of this.element.querySelectorAll<HTMLElement>('.volt-agent-home-row[data-chat-id]')) {
			if (row.dataset.chatId === shown) {
				row.classList.add('active-chat');
				drawn = true;
			}
		}
		if (drawn) {
			return;
		}
		if (this.findSession(shown)) {
			this.revealShownRow(shown);
			return;
		}
		// Past its group's Show more the chat has no row yet: a build now adds one (see `keep`), before
		// this frame paints, rather than when the window is next idle. Once per chat: one a filter
		// hides has no row after the build either.
		if (this.rowBuiltFor !== shown && this.history.get(shown)) {
			this.rowBuiltFor = shown;
			this.revealAfterBuild = shown;
			void this.refresh();
		}
	}

	/** Scrolls the chat's row into view in its group's list. A group the user folded stays folded. */
	private revealShownRow(sessionId: string): void {
		const found = this.findSession(sessionId);
		const tree = found?.pane.isExpanded() ? found.pane.tree : undefined;
		if (!found || !tree?.hasElement(found.element)) {
			return;
		}
		for (let parent = tree.getParentElement(found.element); parent; parent = tree.getParentElement(parent)) {
			if (tree.isCollapsed(parent)) {
				return;
			}
		}
		tree.reveal(found.element);
	}

	/** Where a session lives, as far as the row can tell: repository or folder name, branch, short project name. */
	sessionContext(session: IAgentSessionMeta): IAgentHomeSessionContext & { readonly project?: string } {
		if (isScratchSession(session)) {
			const label = scratchProjectLabel();
			return { workspace: label, project: label };
		}
		const primary = sessionFolders(session)[0];
		const repo = primary ? this.repos.get(primary) : undefined;
		const folderName = primary ? basename(uriFromStoredRoot(primary)) : undefined;
		const name = repo?.name || folderName || session.workspaceLabel;
		return {
			workspace: repo ? repoDisplayName(repo, dominantRepoOwner(this.repos.values())) : (folderName || session.workspaceLabel || undefined),
			branch: repo?.branch,
			project: name || undefined,
		};
	}

	/** Details card beside an agent tab: title, last-run note, branch, and the folder on disk. */
	bindSessionHover(anchor: HTMLElement, session: IAgentSessionMeta): IDisposable {
		// With pull requests (to open one) or a last message (to scroll it) the pointer can cross to the card;
		// without, it hides on leaving the row.
		const interactive = () => (!!this.pullRequests && visibleLinks(this.pullRequests.links(session.id)).length > 0)
			|| !!this.lastMessages.get(session.id)?.text;
		// The first card waits for a pointer that has settled on a row, so crossing the list opens nothing;
		// once one is up, each row the pointer moves to shows its card at once.
		return this.hover.bind(anchor, () => this.sessionHoverRows(session, anchor), { placement: this.scoped ? 'start' : 'end', variant: 'card', interactive, delay: SESSION_HOVER_DELAY_MS, warm: true });
	}

	/** Details card beside a ticket's row: the ticket, where it lives, its description and its chats. */
	bindTicketHover(anchor: HTMLElement, groupId: string): IDisposable {
		// Its chats open from the card, so the pointer can cross to it.
		return this.hover.bind(anchor, () => this.ticketHoverRows(groupId), { placement: this.scoped ? 'start' : 'end', variant: 'card', interactive: () => true, delay: SESSION_HOVER_DELAY_MS, warm: true });
	}

	/** The chat's ticket's state as a word for its details row; undefined until the ticket has been read. */
	ticketStateLabel(sessionId: string): string | undefined {
		let tickets: IAgentTicketService | undefined;
		try {
			tickets = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentTicketService));
		} catch {
			return undefined;
		}
		const ticket = tickets.ticketOf(sessionId)?.snapshot;
		if (!ticket) {
			return undefined;
		}
		return ticket.state === 'started' ? localize('voltAgent.home.ticket.started', "In Progress")
			: ticket.state === 'done' ? localize('voltAgent.home.ticket.done', "Done")
				: ticket.state === 'canceled' ? localize('voltAgent.home.ticket.canceled', "Canceled")
					: localize('voltAgent.home.ticket.open', "Open");
	}

	private ticketHoverRows(groupId: string): IAgentTooltipRow[] {
		const group = this.chatGroups.find(candidate => candidate.id === groupId);
		const sessions = (group?.chats ?? []).flatMap(id => this.history.get(id) ?? []);
		let tickets: IAgentTicketService | undefined;
		try {
			tickets = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentTicketService));
		} catch {
			// A workbench without tickets: the card names the group and its chats.
		}
		const link = sessions.map(session => tickets?.ticketOf(session.id)).find(found => !!found);
		const ticket = link?.snapshot;
		const rows: IAgentTooltipRow[] = [{ label: ticket ? `${ticket.label} ${ticket.title}` : group?.name ?? '' }];
		if (ticket) {
			const linkedChat = sessions.find(session => tickets?.ticketOf(session.id));
			const word = (linkedChat && this.ticketStateLabel(linkedChat.id)) ?? localize('voltAgent.home.ticket.open', "Open");
			const state = ticket.stateName && ticket.stateName.toLowerCase() !== word.toLowerCase() ? `${word} · ${ticket.stateName}` : word;
			rows.push({
				label: state,
				detail: ticket.updatedAt ? localize('voltAgent.home.ticket.updated', "Updated {0} ago", compactSessionAge(ticket.updatedAt, Date.now())) : undefined,
				icon: () => {
					const box = $('span.volt-agent-home-hover-ticket-mark');
					box.appendChild(createHomeStatusMark(box.ownerDocument, 'ticket')!);
					return box;
				},
			});
		}
		if (link?.ref.scope) {
			rows.push({ label: link.ref.scope, detail: ticket?.branchName, icon: ticket?.branchName ? Codicon.gitBranch : Codicon.repo });
		}
		if (ticket?.labels.length) {
			rows.push({ label: ticket.labels.join(', '), icon: Codicon.tag, muted: true });
		}
		if (ticket?.assignees.length) {
			rows.push({ label: ticket.assignees.join(', '), icon: Codicon.person, muted: true });
		}
		// The ticket's description, in the chat card's Summary block: three lines, plain text.
		const excerpt = ticket?.excerpt.replace(/[#*_`>]+/g, ' ').replace(/\s+/g, ' ').trim();
		if (excerpt) {
			const label = localize('voltAgent.home.summaryLabel', "Summary");
			rows.push({
				label,
				separator: true,
				render: parent => {
					parent.classList.add('volt-agent-home-hover-summary-block');
					append(parent, $('.volt-agent-home-hover-message-label')).textContent = label;
					append(parent, $('.volt-agent-home-hover-summary.ticket-summary')).textContent = excerpt;
					return Disposable.None;
				},
			});
		}
		// Its chats, newest first; each opens on a click.
		if (sessions.length) {
			const label = sessions.length === 1 ? localize('voltAgent.home.ticket.chatsOne', "1 chat") : localize('voltAgent.home.ticket.chatsMany', "{0} chats", sessions.length);
			rows.push({
				label,
				separator: true,
				render: parent => {
					parent.classList.add('volt-agent-home-hover-summary-block', 'volt-agent-home-hover-chats-label');
					append(parent, $('.volt-agent-home-hover-message-label')).textContent = label;
					return Disposable.None;
				},
			});
			const now = Date.now();
			for (const session of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
				const summary = sessionSummary(session, this.live.get(session.id), this.replySeen(session));
				rows.push({
					label: this.titleOf(session) || localize('voltAgent.home.untitled', "New Agent"),
					detail: [compactSessionAge(session.updatedAt, now), summary?.text].filter(Boolean).join(' · '),
					icon: createHomeChatsIcon,
					onClick: () => {
						this.hover.hide();
						void this.openChat(session.id);
					},
				});
			}
		}
		return rows;
	}

	/**
	 * The chat's last message under a hairline, at most {@link LAST_MESSAGE_MAX_HEIGHT} tall (it scrolls).
	 * Read from the chat's log the first time the card opens after the chat changed; the card on screen
	 * draws again once it is in.
	 */
	private lastMessageRow(session: IAgentSessionMeta, anchor: HTMLElement): IAgentTooltipRow | undefined {
		if (session.turnCount === 0) {
			return undefined;
		}
		const cached = this.lastMessages.get(session.id);
		if ((!cached || cached.updatedAt !== session.updatedAt) && !this.readingLastMessage.has(session.id)) {
			this.readingLastMessage.add(session.id);
			void this.history.readTranscript(session.id).then(transcript => {
				const turn = transcript?.turns.at(-1);
				// The reply's own words: the entry's text also carries the tools' output.
				const reply = turn?.assistant?.message as { readonly text?: unknown } | undefined;
				return lastMessageText((typeof reply?.text === 'string' ? reply.text : '') || turn?.assistant?.text || turn?.user.text || '');
			}, () => '').then(text => {
				this.readingLastMessage.delete(session.id);
				if (this._store.isDisposed) {
					return;
				}
				this.lastMessages.set(session.id, { updatedAt: session.updatedAt, text });
				if (text !== cached?.text) {
					this.hover.refresh(anchor, this.sessionHoverRows(session, anchor));
				}
			});
		}
		const text = cached?.text;
		if (!text) {
			return undefined;
		}
		return {
			label: localize('voltAgent.home.lastMessage', "Last message"),
			separator: true,
			render: parent => {
				// The message scrolls, not the card: room under it stays in view (agentHomePane.css).
				parent.classList.add('volt-agent-home-hover-message-block');
				append(parent, $('.volt-agent-home-hover-message-label')).textContent = localize('voltAgent.home.lastMessage', "Last message");
				const message = append(parent, $('.volt-agent-home-hover-message'));
				message.style.maxHeight = `${LAST_MESSAGE_MAX_HEIGHT}px`;
				// Drawn as the chat draws it: code, lists, tables and links, not the markdown source.
				const store = new DisposableStore();
				this.markdownRenderer ??= this.instantiationService.createInstance(MarkdownRenderer, {});
				const [languageService, openerService] = this.instantiationService.invokeFunction(accessor => [accessor.get(ILanguageService), accessor.get(IOpenerService)] as const);
				renderMarkdownInto(message, text, {
					markdownRenderer: this.markdownRenderer,
					store,
					blockState: {},
					onToggle: () => undefined,
					onScroll: () => undefined,
					instantiationService: this.instantiationService,
					languageService,
					onOpenUrl: url => {
						this.hover.hide();
						void openerService.open(url);
					},
				});
				return store;
			},
		};
	}

	private sessionHoverRows(session: IAgentSessionMeta, anchor: HTMLElement): IAgentTooltipRow[] {
		const folders = sessionFolders(session).map((path, index) => {
			const repo = this.repos.get(path);
			return {
				pathLabel: this.labelService.getUriLabel(uriFromStoredRoot(path)),
				// A chat in its own worktree is on that worktree's branch, not the project checkout's
				// (the row's second line, the composer and the side toolbar show the same).
				repo: repo && index === 0 && session.worktreePath && session.worktreeBranch ? { ...repo, branch: session.worktreeBranch } : repo,
			};
		});
		const rows = agentSessionHoverRows(
			session.title || localize('voltAgent.home.untitled', "New Agent"),
			agentSessionStatusNote(session),
			folders,
			session.workspaceLabel,
		);
		// In a machine window the chat runs on that machine: its mark and size, then its state, price and time left.
		const machineId = this.cloudMachines.windowMachineId;
		if (machineId) {
			const machine = this.cloudMachines.machine(machineId);
			rows.push({
				label: machine ? machineLabel(machine) : localize('voltAgent.home.cloudMachine', "Cloud machine"),
				detail: machine ? [describeMachine(machine, Date.now()), machine.region].filter(Boolean).join(' · ') : undefined,
				icon: () => {
					const mark = $('span.volt-agent-home-hover-machine-mark');
					mark.appendChild(createAwsIcon(14));
					return mark;
				},
			});
		}
		// The row's summary in full view: two lines here, where the row has room for one.
		const summary = sessionSummary(session, this.live.get(session.id), this.replySeen(session));
		if (summary) {
			const label = localize('voltAgent.home.summaryLabel', "Summary");
			rows.push({
				label,
				separator: true,
				render: parent => {
					parent.classList.add('volt-agent-home-hover-summary-block');
					append(parent, $('.volt-agent-home-hover-message-label')).textContent = label;
					append(parent, $(`.volt-agent-home-hover-summary.tone-${summary.tone}`)).textContent = summary.text;
					return Disposable.None;
				},
			});
		}
		const lastMessage = this.lastMessageRow(session, anchor);
		if (lastMessage) {
			rows.push(lastMessage);
		}
		// Every pull request of the chat, under a hairline, as a list (agentPullRequestList.ts); opening one shows it.
		const links = this.pullRequests ? visibleLinks(this.pullRequests.links(session.id)) : [];
		if (links.length) {
			rows.push({
				label: localize('voltAgent.home.pullRequests', "Pull requests"),
				separator: true,
				render: parent => renderPullRequestList(this.instantiationService, parent, orderPullRequestLinks(links), link => {
					this.hover.hide();
					void this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, { host: link.repo.host, owner: link.repo.owner, name: link.repo.name, number: link.number }, session.id);
				}),
			});
		}
		return rows;
	}

	showMore(groupKey: string): void {
		this.limits.set(groupKey, AGENT_HOME_GROUP_EXPAND_ALL);
		void this.refresh();
	}

	/**
	 * A single click anywhere on a collapsible folder/group/bucket toggles it.
	 * Switching into that folder stays on double-click and keyboard.
	 */
	private prefetch(element: AgentHomeElement | null | undefined): void {
		if (element?.type === 'session' && !this.isActiveChat(element.session.id)) {
			this.history.prefetch(element.session.id);
			// With the agent server the chat itself is read ahead (opened on the server, its transcript here).
			AgentEditorInput.readAhead(element.session.id, this.instantiationService);
		}
	}

	/** A plain left press on a chat row (not one of its buttons) opens it at once. */
	private openOnPress(element: AgentHomeElement | null, event: MouseEvent): void {
		// Selecting, a press on a chat toggles its checkbox (every press, however quick) and opens nothing.
		if (this.selection) {
			if (element?.type === 'session' && !element.runMember && event.button === 0 && !this.pressOnRowControl(event)) {
				if (event.shiftKey) {
					this.selectRangeTo(element.session.id);
				} else {
					this.toggleSelected(element.session.id);
				}
			}
			return;
		}
		// Shift-click selects from the chat on screen to this one; Cmd-click (Ctrl elsewhere) adds this one to it.
		if (element?.type === 'session' && !element.runMember && event.button === 0 && event.detail <= 1 && !event.altKey && (event.shiftKey || (isMacintosh ? event.metaKey && !event.ctrlKey : event.ctrlKey)) && !this.pressOnRowControl(event)) {
			this.startSelectingFromPress(element.session, event.shiftKey);
			return;
		}
		if (element?.type !== 'session' || event.button !== 0 || event.detail > 1 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		if (this.pressOnRowControl(event)) {
			return;
		}
		if (this.isActiveChat(element.session.id)) {
			return;
		}
		// Not prevented: Chromium starts no drag from a press whose default was prevented, and rows
		// drag between groups. The list is user-select: none and focuses itself on the press, so the
		// arrows still go on from here.
		this.pressed = { element, at: Date.now() };
		void this.openChat(element.session.id);
	}

	/** The press landed on one of the row's own controls (a button, the pull request), not the row. */
	private pressOnRowControl(event: MouseEvent): boolean {
		const target = event.target as Element | null;
		return typeof target?.closest !== 'function' || !!target.closest('button, a, input, .actions, .line-pr, .sub-pr');
	}

	/** The Scratch board on screen, when chat `sessionId` belongs to it. */
	private scratchBoardShowing(sessionId: string): string | undefined {
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		if (!(active instanceof ScratchBoardEditorInput) || !active.boardId) {
			return undefined;
		}
		return this.scratchLinks?.boardFor(sessionId) === active.boardId ? active.boardId : undefined;
	}

	/**
	 * Shows a picked chat. One of the board's own chats, picked while that board shows, opens in the
	 * board's dock beside its drawing (Open in Agents there takes it to the full chat).
	 */
	private openChat(sessionId: string): Promise<unknown> {
		const boardId = this.scratchBoardShowing(sessionId);
		return boardId
			? this.commandService.executeCommand(OPEN_SCRATCH_BOARD_COMMAND_ID, boardId, sessionId, true)
			: this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, sessionId, { preserveFocus: true });
	}

	/** Shows the chat the arrows reached; while one opens, the latest reached waits its turn. */
	private showWhileBrowsing(sessionId: string, focusChat = false): void {
		this.browsing.pending = sessionId;
		this.browsing.target = sessionId;
		this.browsing.focusChat = focusChat;
		if (this.browsing.opening) {
			return;
		}
		const next = () => {
			const id = this.browsing.pending;
			this.browsing.pending = undefined;
			if (!id || this.isActiveChat(id)) {
				this.browsing.opening = false;
				this.browsing.target = undefined;
				if (this.browsing.focusChat) {
					findAgentPanelGroup(this.editorGroupsService.mainPart).focus();
				}
				return;
			}
			this.browsing.opening = true;
			void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, id, { preserveFocus: true }).finally(next);
		};
		next();
	}

	/**
	 * ⌘⇧↓ / ⌘⇧↑ (Ctrl+Shift elsewhere): the next or previous agent tab, in the list's order and
	 * wrapping at its ends. Only rows on screen count, not those in folded groups. From the list the
	 * keyboard stays there; from anywhere else it lands in the chat shown.
	 */
	stepChat(direction: -1 | 1): void {
		const rows: { readonly id: string; readonly element: AgentHomeElement; readonly tree: WorkbenchObjectTree<AgentHomeElement> }[] = [];
		const seen = new Set<string>();
		const walk = (tree: WorkbenchObjectTree<AgentHomeElement>, node: ITreeNode<AgentHomeElement | null, void>) => {
			for (const child of node.children) {
				const element = child.element;
				if (!element || !child.visible) {
					continue;
				}
				// A chat filed under two groups is one tab, where it first shows.
				if (element.type === 'session' && !seen.has(element.session.id)) {
					seen.add(element.session.id);
					rows.push({ id: element.session.id, element, tree });
				}
				if (!child.collapsed) {
					walk(tree, child);
				}
			}
		};
		for (const pane of this.panes) {
			if (pane.isExpanded() && pane.tree) {
				walk(pane.tree, pane.tree.getNode());
			}
		}
		if (!rows.length) {
			return;
		}
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		const current = this.browsing.target ?? (active instanceof AgentEditorInput ? active.sessionId : undefined);
		const at = rows.findIndex(row => row.id === current);
		const index = at === -1
			? (direction > 0 ? 0 : rows.length - 1)
			: (at + direction + rows.length) % rows.length;
		const row = rows[index];
		row.tree.setFocus([row.element]);
		row.tree.reveal(row.element);
		const fromList = this.element.contains(getWindow(this.element).document.activeElement);
		if (fromList) {
			row.tree.domFocus();
		}
		this.showWhileBrowsing(row.id, !fromList);
	}

	/** A character typed in the list moves the keyboard into the shown chat's composer, which takes it. */
	private typeIntoComposer(e: KeyboardEvent): void {
		if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) {
			return;
		}
		// The list's own fields (find, a rename) keep their typing.
		if (isHTMLElement(e.target) && e.target.closest('input, textarea, [contenteditable="true"]')) {
			return;
		}
		const group = findAgentPanelGroup(this.editorGroupsService.mainPart);
		if (!(group.activeEditor instanceof AgentEditorInput)) {
			return;
		}
		// Not the list's type-to-find: the character lands in the composer focused here.
		e.stopPropagation();
		group.focus();
	}

	/**
	 * Enter on a chat shows it and leaves the keyboard in the list, so the arrows go on to the next
	 * one. Enter on the chat already shown moves the keyboard into its composer.
	 */
	private openFromKeyboard(sessionId: string): void {
		if (this.isActiveChat(sessionId)) {
			findAgentPanelGroup(this.editorGroupsService.mainPart).focus();
			return;
		}
		void this.openChat(sessionId);
	}

	private isExpandToggleClick(tree: WorkbenchObjectTree<AgentHomeElement>, element: AgentHomeElement, browserEvent: UIEvent | undefined): boolean {
		if (!isMouseEvent(browserEvent) || browserEvent.detail === 2) {
			return false;
		}
		switch (element.type) {
			case 'folder':
			case 'bucket':
			case 'group':
			case 'section':
			case 'subgroup':
			case 'cloudHeader':
				return tree.getNode(element).collapsible;
			// Subagents and Side Chats fold their chats; a pull request or the changes open.
			case 'sessionItem':
				return (element.kind === 'subagents' || element.kind === 'sideChats' || element.kind === 'scriptsRoot' || element.kind === 'scripts' || element.kind === 'scriptPackage' || element.kind === 'artifactsRoot' || element.kind === 'artifactFolder' || element.kind === 'surfaceRoot') && tree.getNode(element).collapsible;
			case 'newChat':
			case 'action':
			case 'session':
			case 'runGroup':
			case 'more':
			case 'empty':
			case 'cloud':
			case 'ticket':
				return false;
			default: {
				const unexpected: never = element;
				return unexpected;
			}
		}
	}

	private async activate(element: AgentHomeElement, row?: HTMLElement): Promise<void> {
		switch (element.type) {
			case 'newChat':
				await this.startChat({ kind: 'active' });
				return;
			case 'action':
				await this.runAction(element.id);
				return;
			case 'section':
			case 'bucket':
			case 'group':
			case 'subgroup':
			case 'empty':
			case 'cloudHeader':
				return;
			case 'cloud':
				// A task reads as the chat that sent it; one sent before chats kept them has only its menu.
				if (element.task.origin.chatId) {
					await this.openChat(element.task.origin.chatId);
				} else {
					this.cloudMenu.show(element.task, row ?? this.cloudAnchor);
				}
				return;
			case 'folder':
				await this.openProject(element);
				return;
			case 'session':
				// A click keeps the keyboard in the list too; typing moves it to the composer (typeIntoComposer).
				await this.openChat(element.session.id);
				return;
			case 'runGroup':
				await this.commandService.executeCommand(OPEN_RUN_GROUP_COMMAND_ID, element.group.id);
				return;
			case 'more':
				this.showMore(element.groupKey);
				return;
			case 'ticket':
				// The ticket page: the ticket in full, its chats and pull requests.
				await this.commandService.executeCommand(OPEN_CHAT_TICKET_PAGE_COMMAND_ID, element.sessionId);
				return;
			case 'sessionItem':
				// Subagents and Side Chats fold and unfold (Enter on the row as a click does).
				if (element.kind === 'subagents' || element.kind === 'sideChats' || element.kind === 'scriptsRoot' || element.kind === 'scripts' || element.kind === 'scriptPackage' || element.kind === 'artifactsRoot' || element.kind === 'artifactFolder' || element.kind === 'surfaceRoot') {
					this.toggleRow(element);
					return;
				}
				if (element.artifact) {
					await this.openArtifact(element);
					return;
				}
				if (element.kind === 'surface') {
					await this.openSurface(element);
					return;
				}
				// A script runs in its chat's terminal, in the chat's worktree or project: the chat opens first.
				if (element.kind === 'script') {
					if (element.run) {
						await this.runInChat(element.sessionId, element.run);
					}
					return;
				}
				// A pull request on its page; the chat's changes in the review.
				if (element.kind === 'pr' && element.pr) {
					await this.commandService.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, element.pr, element.sessionId);
				} else {
					// On the edits it counts: Pending, with Keep and Undo.
					await this.commandService.executeCommand(OPEN_AGENT_CHANGES_COMMAND_ID, element.sessionId, 'pending');
				}
				return;
			default: {
				const unexpected: never = element;
				return unexpected;
			}
		}
	}

	/** A single-folder row opens its folder; a multi-folder row opens its most recent agent tab. */
	private async openProject(element: Extract<AgentHomeElement, { type: 'folder' }>): Promise<void> {
		const folder = element.project.folder;
		if (folder && !folder.workspace) {
			await this.openFolder(folder);
			return;
		}
		const first = this.treeOf(element)?.getNode(element).children[0]?.element;
		if (first?.type === 'session') {
			await this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, first.session.id);
		}
	}

	private async runAction(id: AgentHomeActionId): Promise<void> {
		switch (id) {
			case 'search':
				await this.commandService.executeCommand(SEARCH_AGENT_CHATS_COMMAND_ID);
				return;
			case 'automations':
				await this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID);
				return;
			case 'customize':
				await this.commandService.executeCommand(OPEN_AGENT_CUSTOMIZE_COMMAND_ID);
				return;
			default: {
				const unexpected: never = id;
				return unexpected;
			}
		}
	}

	private currentKeys(): Set<string> {
		const active = this.voltSessionContext.activeProject;
		if (active) {
			return new Set([active.root.toString()]);
		}
		const workspace = this.workspaceService.getWorkspace();
		const keys = new Set(workspace.folders.map(folder => folder.uri.toString()));
		if (workspace.configuration) {
			keys.add(workspace.configuration.toString());
		}
		return keys;
	}

	private async openFolder(folder: IAgentHomeFolder): Promise<void> {
		await activateAgentProject(
			this.voltSessionContext,
			this.agentWorkspace,
			this.history,
			this.editorGroupsService,
			this.instantiationService,
			folder.uri,
			folder.name,
		);
	}

	/**
	 * Rebuilds the list once the window is idle (at most {@link REFRESH_IDLE_TIMEOUT_MS} later). A
	 * switch fires several changes at once; the rebuild runs once, after the chat has drawn, not in
	 * the frame that draws it.
	 */
	private scheduleRefresh(): void {
		if (this.refreshFrame.value || this._store.isDisposed) {
			return;
		}
		this.refreshFrame.value = runWhenWindowIdle(getWindow(this.element), () => {
			this.refreshFrame.clear();
			void this.refresh();
		}, REFRESH_IDLE_TIMEOUT_MS);
	}

	private refreshNextFrame(): void {
		if (this._store.isDisposed) {
			return;
		}
		this.refreshFrame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
			this.refreshFrame.clear();
			void this.refresh();
		});
	}

	private scheduleRowsRerender(): void {
		if (this.rowsFrame.value || this._store.isDisposed) {
			return;
		}
		this.rowsFrame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
			this.rowsFrame.clear();
			this.rerenderRows();
		});
	}

	private rerenderRows(): void {
		if (this.rename) {
			return;
		}
		for (const pane of this.panes) {
			pane.tree?.rerender();
		}
	}

	private recentlyOpened(): Promise<readonly (IRecentFolder | IRecentWorkspace)[]> {
		if (!this.recents) {
			const pending = this.workspacesService.getRecentlyOpened().then(recent => recent.workspaces, () => {
				if (this.recents === pending) {
					this.recents = undefined;
				}
				return [];
			});
			this.recents = pending;
		}
		return this.recents;
	}

	/**
	 * New chats history will not list yet: nothing sent, and no saved unsent text.
	 * Closing the editor drops the row. The first send lists the real session and this stops adding it.
	 */
	private openDrafts(): IAgentOpenDraft[] {
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		const drafts: IAgentOpenDraft[] = [];
		const seen = new Set<string>();
		let index = 0;
		const now = Date.now();
		const parts = this.editorGroupsService.parts.length
			? this.editorGroupsService.parts
			: [this.editorGroupsService.mainPart];
		for (const part of parts) {
			for (const group of part.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE)) {
				for (const editor of group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE)) {
					if (!(editor instanceof AgentEditorInput) || editor.isDisposed() || seen.has(editor.sessionId)) {
						continue;
					}
					seen.add(editor.sessionId);
					const meta = this.history.get(editor.sessionId);
					// Saved unsent text, and every sent chat, already come from history.
					if (meta && (meta.turnCount > 0 || meta.hasDraft)) {
						continue;
					}
					drafts.push(this.describeOpenDraft(editor, now - index, editor === active));
					index++;
				}
			}
		}
		return drafts;
	}

	/** Group the open chat with the project it will run in, the same way a saved chat is grouped. */
	private describeOpenDraft(editor: AgentEditorInput, createdAt: number, isActive: boolean): IAgentOpenDraft {
		const pinned = this.history.pinnedWorkspace(editor.sessionId);
		const binding = this.voltSessionContext.bindingFor(editor.sessionId);
		const project = binding ? this.voltSessionContext.getProject(binding.projectId) : undefined;
		const bound = project ?? (isActive ? this.voltSessionContext.activeProject : undefined);
		const pinnedFolders = pinned?.folders?.filter(folder => folder.length > 0);
		const projectFolder = bound ? folderPath(bound.root) : undefined;
		return {
			id: editor.sessionId,
			createdAt,
			title: editor.storedTitle,
			workspaceId: pinned?.id || bound?.id || editor.sessionId,
			workspaceLabel: pinned?.label || bound?.displayName || '',
			workspaceFolder: pinnedFolders?.[0] || projectFolder,
			workspaceFolders: pinnedFolders && pinnedFolders.length > 1 ? pinnedFolders : undefined,
			parentId: this.history.sessionParent(editor.sessionId),
		};
	}

	private async refresh(): Promise<void> {
		this.refreshFrame.clear();
		const seq = ++this.refreshSeq;
		const recents = this.scoped ? [] : await this.recentlyOpened();
		// Wait out the index load so a restored chat is not briefly called a draft.
		await this.history.whenReady.catch(() => undefined);
		if (seq !== this.refreshSeq || this._store.isDisposed) {
			return;
		}
		if (this.rename) {
			this.refreshAfterRename = true;
			return;
		}
		const current = this.currentKeys();
		// A chat's worktree is listed under the chat's project. The IDE layout opens it as the
		// window's folder, which must not turn it into a workspace of its own.
		const worktrees = new Set(this.history.list({ includeArchived: true })
			.flatMap(session => session.worktreePath ? [URI.file(session.worktreePath).toString()] : []));
		const projects = this.voltSessionContext.projects
			.filter(project => !worktrees.has(project.root.toString()))
			.map(project => ({
				uri: project.root,
				name: project.displayName,
				current: current.has(project.root.toString()),
				workspace: false,
			}));
		const projectKeys = new Set(projects.map(project => project.uri.toString()));
		const extras: IAgentHomeFolder[] = [];
		for (const recent of recents) {
			const folder = this.toFolder(recent, current);
			if (!folder || projectKeys.has(folder.uri.toString()) || worktrees.has(folder.uri.toString())) {
				continue;
			}
			extras.push(folder);
		}
		const scope = this.scope;
		const matches = this.queryMatcher();
		// Related Chats: the one project, as the open one.
		const folders = this.scoped
			? (scope ? [{ uri: scope.root, name: scope.name, current: true, workspace: false }] : [])
			: [...projects, ...extras];
		// A side chat tab in a chat's tools belongs to that chat even before its log records it.
		// Side chats opened before chats recorded their parent learn it here.
		const toolsParents = agentSideChatParents();
		for (const [id, parentId] of toolsParents) {
			if (!this.history.sessionParent(id)) {
				this.history.pinSessionParent(id, parentId);
			}
		}
		const listed = sessionsWithOpenDrafts(
			this.history.list({ includeArchived: this.viewState.archived === 'show', inWindow: true }),
			this.openDrafts(),
		);
		const withParents = sessionsWithSendingChats(listed, sendingAgentChats()).map(session => !session.parentId && toolsParents.has(session.id) ? { ...session, parentId: toolsParents.get(session.id) } : session);
		// Subagents and side chats are listed under the chat they belong to, not beside it.
		const split = splitChildChats(withParents, session => this.isSubagentSession(session), session => session.parentId ?? this.orchestrator.getThread(session.id)?.parentId);
		this.childChats = split.children;
		const sessions = split.top
			.filter(session => !this.scoped || (!!scope && sessionInProject(session, scope.root) && matches(session)));
		this.resolveRepos(folders, sessions);
		const prTags = new Map<string, AgentHomePrFilter>();
		if (this.pullRequests) {
			for (const session of sessions) {
				const tag = sessionPrFilterTag(this.pullRequests.links(session.id));
				if (tag !== 'none') {
					prTags.set(session.id, tag);
				}
			}
		}
		const runGroups = this.homeRunGroups(sessions)
			.filter(group => !this.scoped || (!!scope && sessionInProject(group.session, scope.root) && matches(group.session)));
		this.live = agentHomeLiveWork(this.orchestrator.getState());
		const groupMembers = new Map<string, readonly string[]>();
		const inbox = this.inbox && this.inboxService ? this.inboxEntries(this.inboxService, sessions) : undefined;
		// The Inbox lists chats one by one: no cloud tasks, run groups, Working shelf or groups of the user's.
		const lists = inbox
			? { inbox, runGroups: [], workingShelf: false, chatGroups: [] }
			: { runGroups, workingShelf: this.workingSection, chatGroups: this.chatGroups };
		const tree = this.withSessionItems([...(this.scoped || inbox ? [] : buildCloudHomeNodes(this.cloud.tasks)), ...buildAgentHomeTree(folders, sessions, this.viewState, { repos: this.repos, limits: this.limits, keep: shownAgentChat(), prTags, chatMachines: this.chatMachines(), live: this.live, manualOrder: this.manualOrder, groupMembers, ...lists })]);
		this.syncInboxEmpty(!tree.length);
		this.groupMembers = groupMembers;
		const reinsert = this.builtTwoLine !== undefined && this.builtTwoLine !== this.twoLine;
		this.builtTwoLine = this.twoLine;
		// The list is rebuilt on editor events (every chat switch): a tree equal to the one on screen is not set
		// again, which re-spliced every row (10-20 ms per switch with a few hundred chats). The shown chat's
		// highlight is not part of the tree (syncShownRows moves it).
		const signature = reinsert || this.revealAfterBuild !== undefined || this.renameGroupAfterBuild !== undefined ? undefined : homeTreeSignature(tree);
		if (signature !== undefined && signature === this.builtSignature) {
			this.revealActiveNewChat();
			this.syncFilterButton();
			return;
		}
		this.builtSignature = signature;
		this.setPanes(tree, reinsert);
		const renameGroup = this.renameGroupAfterBuild;
		if (renameGroup !== undefined) {
			this.renameGroupAfterBuild = undefined;
			this.startChatGroupRename(renameGroup);
		}
		this.pruneSelection(tree);
		this.revealActiveNewChat();
		this.syncFilterButton();
		this.layout();
		const scroll = this.scrollAfterBuild;
		if (scroll && this.panes.length) {
			this.scrollAfterBuild = undefined;
			for (const pane of this.panes) {
				if (pane.tree) {
					pane.tree.scrollTop = scroll.get(pane.id) ?? 0;
				}
			}
		}
		const reveal = this.revealAfterBuild;
		this.revealAfterBuild = undefined;
		if (reveal !== undefined && reveal === shownAgentChat()) {
			this.revealShownRow(reveal);
		}
	}

	/**
	 * Reads git facts for every folder the list can show. The resolver caches
	 * them, so a refresh only follows when a repository or branch changed.
	 */
	/** Each run group as one row: it stands in for its runs wherever the list sorts or groups chats. */
	private homeRunGroups(sessions: readonly IAgentSessionMeta[]): IAgentHomeRunGroup[] {
		const service = this.runGroups;
		if (!service) {
			return [];
		}
		const byId = new Map(sessions.map(session => [session.id, session]));
		const now = Date.now();
		const showArchived = this.viewState.archived === 'show';
		return service.list().filter(group => showArchived || !group.archived).map(group => {
			const rollup = service.rollup(group.id);
			const summary = runGroupSummary(group, rollup);
			const metas = new Map<string, IAgentSessionMeta>();
			for (const run of group.runs) {
				const meta = byId.get(run.id);
				if (meta) {
					metas.set(run.id, meta);
				}
			}
			const first = metas.values().next().value as IAgentSessionMeta | undefined;
			const updatedAt = Math.max(group.createdAt, ...[...metas.values()].map(meta => meta.updatedAt));
			const badge = runGroupBadge(rollup);
			const session: IAgentSessionMeta = {
				id: group.id,
				title: group.title,
				createdAt: group.createdAt,
				updatedAt,
				workspaceId: first?.workspaceId ?? group.repoRoot,
				workspaceLabel: first?.workspaceLabel ?? basename(URI.file(group.repoRoot)),
				workspaceFolder: first?.workspaceFolder ?? group.repoRoot,
				turnCount: 1,
				preview: group.prompt.text.slice(0, 200),
				summary,
				status: rollup.live ? 'running' : rollup.status === 'failed' ? 'error' : 'done',
				lastPromptAt: group.createdAt,
				...(rollup.status === 'needsInput' ? { attention: 'question' as const } : {}),
				...(group.archived ? { archived: true } : {}),
			};
			return {
				id: group.id,
				session,
				families: group.runs.map(run => run.model.family),
				summary,
				...(badge ? { badge } : {}),
				metas,
				members: group.runs.map(run => {
					const status = service.runStatus(group.id, run.id);
					const kind = runBadgeKind(status);
					const statusLabel = runStatusLabel(status, run, now);
					return {
						sessionId: run.id,
						label: run.model.label,
						family: run.model.family,
						branch: run.branch,
						statusLabel,
						...(kind ? { badge: { kind, label: statusLabel } } : {}),
						...(group.winner?.runId === run.id ? { winner: true } : {}),
						...(run.discarded ? { discarded: true } : {}),
					};
				}),
			};
		});
	}

	/** A run row's live status (its clock moves between refreshes) and its diff stat. */
	runMemberView(member: IAgentHomeRunMember): { readonly label: string; readonly badge?: IAgentHomeStatusBadge; readonly stat?: string } {
		const group = this.runGroups?.groupOf(member.sessionId);
		const run = group?.runs.find(candidate => candidate.id === member.sessionId);
		if (!group || !run || !this.runGroups) {
			return { label: member.statusLabel };
		}
		const status = this.runGroups.runStatus(group.id, run.id);
		const label = runStatusLabel(status, run, Date.now());
		const kind = runBadgeKind(status);
		// allow-any-unicode-next-line
		const stat = run.stats && (run.stats.additions || run.stats.deletions) ? `+${run.stats.additions} −${run.stats.deletions}` : undefined;
		return { label, ...(kind ? { badge: { kind, label } } : {}), ...(stat ? { stat } : {}) };
	}

	isActiveRunGroup(groupId: string): boolean {
		const active = this.editorService.activeEditor as { readonly runGroupId?: string } | undefined;
		return active?.runGroupId === groupId;
	}

	toggleRunGroup(element: AgentHomeElement): void {
		const tree = this.treeOf(element);
		if (!tree) {
			return;
		}
		if (tree.isCollapsed(element)) {
			tree.expand(element);
		} else {
			tree.collapse(element);
		}
	}

	archiveRunGroup(groupId: string): void {
		void this.commandService.executeCommand(ARCHIVE_RUN_GROUP_COMMAND_ID, groupId);
	}

	isSubagentSession(session: IAgentSessionMeta): boolean {
		if (session.subagent || this.orchestrator.getThread(session.id)?.taskId) {
			return true;
		}
		if (session.parentId && !this.checkedSubagents.has(session.id)) {
			this.checkedSubagents.add(session.id);
			void this.orchestrator.ensureThreadLoaded(session.id);
		}
		return false;
	}

	private resolveRepos(folders: readonly IAgentHomeFolder[], sessions: readonly IAgentSessionMeta[]): void {
		const paths = new Set<string>();
		for (const folder of folders) {
			if (!folder.workspace) {
				paths.add(folderPath(folder.uri));
			}
		}
		for (const session of sessions) {
			for (const path of sessionFolders(session)) {
				paths.add(path);
			}
		}
		for (const path of paths) {
			let uri;
			try {
				uri = uriFromStoredRoot(path);
			} catch {
				continue;
			}
			void this.repoResolver.resolve(uri).then(repo => {
				if (this._store.isDisposed || sameRepo(this.repos.get(path), repo)) {
					return;
				}
				if (repo) {
					this.repos.set(path, repo);
				} else {
					this.repos.delete(path);
				}
				// Branches and repository names are drawn on the rows but are not part of the tree's signature:
				// without this the refresh sees the same tree, skips the redraw, and rows keep no branch.
				this.builtSignature = undefined;
				this.repoRefresh.schedule();
			});
		}
	}

	/**
	 * A new chat is filed under its group and project. If either is folded, the row the user just
	 * started is invisible, so open them.
	 */
	private revealActiveNewChat(): void {
		const active = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		if (!(active instanceof AgentEditorInput)) {
			return;
		}
		const meta = this.history.get(active.sessionId);
		if (meta && meta.turnCount > 0) {
			return;
		}
		const found = this.findSession(active.sessionId);
		if (!found) {
			return;
		}
		found.pane.setExpanded(true);
		const tree = found.pane.tree;
		if (!tree?.hasElement(found.element)) {
			return;
		}
		const folded: AgentHomeElement[] = [];
		let parent = tree.getParentElement(found.element);
		while (parent) {
			if (tree.isCollapsed(parent)) {
				folded.push(parent);
			}
			parent = tree.getParentElement(parent);
		}
		for (const element of folded.reverse()) {
			tree.expand(element);
		}
	}

	private findSession(id: string): { readonly pane: AgentHomeSectionPane; readonly element: AgentHomeElement } | undefined {
		for (const pane of this.panes) {
			const element = pane.findSession(id);
			if (element) {
				return { pane, element };
			}
		}
		return undefined;
	}

	/** The open group whose list holds `element`. */
	/**
	 * What a chat's project can run, at its worktree, else its project folder: npm scripts by package.json,
	 * Go's commands, Make targets, Cargo's commands (agentProjectScripts.ts). Read in the background and
	 * kept for a while; the list refreshes when a read finds something new.
	 */
	private projectScriptsOf(session: IAgentSessionMeta): readonly IProjectScriptGroup[] | undefined {
		const primary = sessionFolders(session)[0];
		let folder: URI | undefined;
		try {
			folder = session.worktreePath ? URI.file(session.worktreePath) : primary ? uriFromStoredRoot(primary) : undefined;
		} catch {
			folder = undefined;
		}
		if (!folder || folder.scheme !== 'file') {
			return undefined;
		}
		const key = folder.toString();
		const known = this.projectScripts.get(key);
		if ((!known || Date.now() - known.readAt > PROJECT_SCRIPTS_REREAD_MS) && !this.projectScriptsReading.has(key)) {
			this.projectScriptsReading.add(key);
			void readProjectScripts(this.instantiationService, folder).then(groups => {
				this.projectScriptsReading.delete(key);
				if (this._store.isDisposed) {
					return;
				}
				const before = this.projectScripts.get(key);
				this.projectScripts.set(key, { groups, readAt: Date.now() });
				if (JSON.stringify(before?.groups) !== JSON.stringify(groups)) {
					this.scheduleRefresh();
				}
			}, () => this.projectScriptsReading.delete(key));
		}
		return known?.groups;
	}

	/**
	 * What a chat and its subagents produced (documents, sheets, images, media), in one folded Artifacts row:
	 * by the folder the files are in (agentArtifactModel.ts), each file folding out into its versions.
	 */
	private artifactRows(session: IAgentSessionMeta, subagents: readonly IAgentSessionMeta[], shift: number): IAgentHomeNode | undefined {
		const all = this.artifacts.ofSessions([session.id, ...subagents.map(chat => chat.id)]);
		if (!all.length) {
			return undefined;
		}
		const sessionId = session.id;
		const row = (artifact: IVoltArtifact, depth: number): IAgentHomeNode => ({
			element: {
				type: 'sessionItem', key: `${sessionId}:artifact:${artifact.id}`, sessionId, kind: 'artifact', label: artifact.name, resource: artifact.originalPath,
				detail: artifact.versions.length > 1 ? versionLabel(currentArtifactVersion(artifact)) : undefined, artifact: { id: artifact.id, at: artifact.updatedAt }, depth, shift: shift + depth,
			},
			collapsed: true,
			children: versionsNewestFirst(artifact).map(version => ({
				element: {
					type: 'sessionItem', key: `${sessionId}:artifactVersion:${version.id}`, sessionId, kind: 'artifactVersion', label: versionLabel(version), detail: versionDescription(artifact, version),
					artifact: { id: artifact.id, versionId: version.id, at: version.createdAt, ...(version.id === artifact.currentVersionId ? { current: true } : {}) }, depth: depth + 1, shift: shift + depth + 1,
				},
			})),
		});
		const home = this.instantiationService.invokeFunction(accessor => accessor.get(IPathService)).resolvedUserHome?.fsPath;
		return {
			element: { type: 'sessionItem', key: `${sessionId}:artifactsRoot`, sessionId, kind: 'artifactsRoot', label: localize('voltAgent.home.artifacts', "Artifacts"), detail: String(all.length), shift },
			collapsed: true,
			children: groupArtifacts(all, this.artifacts.grouping, this.artifacts.sorting, home).flatMap(group => group.label === undefined ? group.artifacts.map(artifact => row(artifact, 1)) : [{
				element: { type: 'sessionItem' as const, key: `${sessionId}:artifactFolder:${group.id}`, sessionId, kind: 'artifactFolder' as const, label: group.label, detail: String(group.artifacts.length), depth: 1, shift: shift + 1 },
				collapsed: false,
				children: group.artifacts.map(artifact => row(artifact, 2)),
			}]),
		};
	}

	/** Reads every canvas once and files it under its chat; the rows under a chat are built from that. */
	private loadDesigns(): void {
		const load = ++this.designsLoad;
		void this.canvases?.listAll().then(docs => {
			if (load !== this.designsLoad) {
				return;
			}
			const byChat = new Map<string, ICanvasDoc[]>();
			for (const doc of docs) {
				if (doc.chat) {
					const list = byChat.get(doc.chat);
					if (list) {
						list.push(doc);
					} else {
						byChat.set(doc.chat, [doc]);
					}
				}
			}
			const key = (map: Map<string, ICanvasDoc[]>) => [...map].map(([chat, list]) => `${chat}:${list.map(doc => `${doc.id}\u0001${doc.title}`).join(',')}`).sort().join('\n');
			const changed = key(byChat) !== key(this.designs);
			this.designs = byChat;
			if (changed) {
				this.scheduleRefresh();
			}
		}, () => undefined);
	}

	/**
	 * The tabs in a chat's right panel that list under its row, by group. Side chats have their own fold,
	 * Changes its "files to review" row, a canvas and a Scratch board their Designs and Scratch folds.
	 * Empty while the chat's panel is not alive (a chat not opened since the window started).
	 */
	private surfaceTabs(sessionId: string): { readonly group: AgentHomeSurfaceGroup; readonly id: string; readonly input: EditorInput }[] {
		const tabs: { group: AgentHomeSurfaceGroup; id: string; input: EditorInput }[] = [];
		const seen = new Map<string, number>();
		for (const { input } of agentSessionToolTabs(sessionId)?.tabs ?? []) {
			if (input instanceof AgentEditorInput || input instanceof AgentChangesEditorInput || input instanceof ScratchBoardEditorInput || input.typeId === 'workbench.input.voltCanvas') {
				continue;
			}
			const group: AgentHomeSurfaceGroup = input instanceof VoltBrowserEditorInput ? 'browser' : input instanceof TerminalEditorInput ? 'terminals' : 'tabs';
			// A browser tab keeps its place as its page changes; two tabs on one file or page stay two rows.
			const base = input instanceof VoltBrowserEditorInput ? input.typeId : `${input.typeId}:${input.resource?.toString() ?? input.getName()}`;
			const count = seen.get(`${group}:${base}`) ?? 0;
			seen.set(`${group}:${base}`, count + 1);
			tabs.push({ group, id: count ? `${base}#${count}` : base, input });
		}
		return tabs;
	}

	/** What a chat made or has open beside it, for the folds under its row: its designs, its browser tabs, its Scratch board, its terminals and its other tabs. */
	private surfaceGroups(sessionId: string): IAgentHomeSurfaceGroup[] {
		const tabs = this.surfaceTabs(sessionId);
		const rowsOf = (group: AgentHomeSurfaceGroup) => tabs.filter(tab => tab.group === group).map(tab => {
			const resource = group === 'tabs' && (tab.input.resource?.scheme === Schemas.file || tab.input.resource?.scheme === Schemas.vscodeUserData) ? tab.input.resource.toString() : undefined;
			return { id: tab.id, label: tab.input.getName(), ...(resource ? { resource } : {}) };
		});
		const boardId = this.scratchLinks?.boardFor(sessionId);
		const board = boardId ? this.scratchBoards?.getBoard(boardId) : undefined;
		return [
			{ group: 'designs', label: localize('voltAgent.home.designs', "Designs"), rows: (this.designs.get(sessionId) ?? []).map(doc => ({ id: doc.id, label: doc.title })) },
			{ group: 'browser', label: localize('voltAgent.home.browser', "Browser"), rows: rowsOf('browser') },
			{ group: 'scratch', label: localize('voltAgent.home.scratch', "Scratch"), rows: board ? [{ id: board.id, label: boardDisplayTitle(board) }] : [] },
			{ group: 'terminals', label: localize('voltAgent.home.terminals', "Terminals"), rows: rowsOf('terminals') },
			{ group: 'tabs', label: localize('voltAgent.home.openTabs', "Open Tabs"), rows: rowsOf('tabs') },
		];
	}

	/** A design opens its canvas, a board its Scratch board, a tab comes to the front: beside its own chat. */
	private async openSurface(element: Extract<AgentHomeElement, { type: 'sessionItem' }>): Promise<void> {
		const surface = element.surface;
		if (!surface?.id) {
			return;
		}
		const sessionId = element.sessionId;
		if (!isAgentChatOnScreen(sessionId)) {
			await this.openChat(sessionId);
		}
		if (surface.group === 'designs') {
			await this.commandService.executeCommand(OPEN_CANVAS_COMMAND_ID, surface.id);
		} else if (surface.group === 'scratch') {
			await this.commandService.executeCommand(OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, sessionId, surface.id);
		} else {
			const tabs = this.surfaceTabs(sessionId).filter(tab => tab.group === surface.group);
			const tab = tabs.find(candidate => candidate.id === surface.id) ?? tabs.find(candidate => candidate.input.getName() === element.label);
			if (tab) {
				revealAgentToolEditor(tab.input);
			}
		}
	}

	private async openArtifact(element: Extract<AgentHomeElement, { type: 'sessionItem' }>): Promise<void> {
		const artifact = element.artifact && this.artifacts.get(element.artifact.id);
		if (!artifact) {
			return;
		}
		// Beside its own chat, as a pull request's page is.
		if (!isAgentChatOnScreen(element.sessionId)) {
			await this.openChat(element.sessionId);
		}
		await this.artifactActions.open(artifact, element.artifact!.versionId && !element.artifact!.current ? { versionId: element.artifact!.versionId } : {}, element.sessionId, true);
		// Opening a tab may still take the keyboard: it stays in the list, for the arrows, F2 and Delete.
		this.treeOf(element)?.domFocus();
	}

	private showArtifactMenu(element: Extract<AgentHomeElement, { type: 'sessionItem' }>, anchor: HTMLElement | { x: number; y: number }): void {
		const artifact = element.artifact && this.artifacts.get(element.artifact.id);
		const version = artifact?.versions.find(candidate => candidate.id === element.artifact?.versionId);
		this.hover.hide();
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => artifact ? this.artifactActions.menu(artifact, version, element.sessionId) : this.artifactActions.listMenu(),
		});
	}

	/** F2 and Delete on an artifact's row, or a version's; false when the keyboard is elsewhere. */
	runOnFocusedArtifact(what: 'rename' | 'delete'): boolean {
		for (const pane of this.panes) {
			const element = pane.tree?.getFocus()[0];
			const artifact = element?.type === 'sessionItem' && pane.tree?.isDOMFocused() && element.artifact ? this.artifacts.get(element.artifact.id) : undefined;
			if (!artifact || element?.type !== 'sessionItem') {
				continue;
			}
			const version = artifact.versions.find(candidate => candidate.id === element.artifact?.versionId);
			if (what === 'rename') {
				void this.artifactActions.rename(artifact);
			} else if (!version) {
				void this.artifactActions.deleteArtifact(artifact);
			} else if (version.id !== artifact.currentVersionId) {
				void this.artifactActions.deleteVersion(artifact, version);
			}
			return true;
		}
		return false;
	}

	/** The theme's file icon classes for `resource` (a package.json's green mark). */
	fileIconClasses(resource: URI): string[] {
		return this.instantiationService.invokeFunction(accessor => getIconClasses(accessor.get(IModelService), accessor.get(ILanguageService), resource, FileKind.FILE));
	}

	/** Opens the chat if it is not on screen, then runs `command` in its terminal. */
	private async runInChat(sessionId: string, command: string): Promise<void> {
		if (!isAgentChatOnScreen(sessionId)) {
			await this.openChat(sessionId);
		}
		// The chat's view takes a moment to come up after it opens.
		for (let attempt = 0; attempt < 20; attempt++) {
			if (runCommandInChatOnScreen(sessionId, command)) {
				return;
			}
			await new Promise<void>(resolve => getWindow(this.element).setTimeout(resolve, 100));
		}
	}

	/**
	 * Under each chat's row, what it has to open: its pull requests (newest first) and its changes waiting for
	 * review. Folded until opened; a chat with neither stays a plain row.
	 */
	private withSessionItems(nodes: readonly IAgentHomeNode[]): IAgentHomeNode[] {
		const edits = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentEditsService));
		const stillChanged = this.uncommittedFilter();
		const itemsOf = (session: IAgentSessionMeta, shift: number, folderKey: string): IAgentHomeNode[] => {
			const sessionId = session.id;
			const items: IAgentHomeNode[] = [];
			// Its subagents, then its side chats: one folded row each, opening on the chats themselves.
			const own = this.childChats.get(sessionId);
			const chatsRow = (kind: 'subagents' | 'sideChats', chats: readonly IAgentSessionMeta[]) => {
				if (!chats.length) {
					return;
				}
				// Each provider once, newest chat first: Claude and Codex subagents show both avatars.
				const providers: string[] = [];
				for (const chat of chats) {
					const model = this.modelLabel(chat);
					const provider = model ? this.modelProvider(chat, model) : undefined;
					if (provider && !providers.includes(provider)) {
						providers.push(provider);
					}
				}
				items.push({
					element: {
						type: 'sessionItem',
						key: `${sessionId}:${kind}`,
						sessionId,
						kind,
						label: kind === 'subagents' ? localize('voltAgent.home.subagents', "Subagents") : localize('voltAgent.home.sideChats', "Side Chats"),
						detail: String(chats.length),
						shift,
						providers,
					},
					collapsed: true,
					children: chats.map((session, index) => ({
						element: { type: 'session' as const, session, folderKey, nested: true, shift: shift + 1, tail: index === chats.length - 1, inFold: true },
					})),
				});
			};
			chatsRow('subagents', own?.subagents ?? []);
			chatsRow('sideChats', own?.sideChats ?? []);
			// What its project can run, in one folded Scripts row: in it a folded row per tool (NPM Scripts, Go,
			// Cargo, …), like the IDE's NPM Scripts; a tool with several files has a row per file, open, its scripts under that.
			const groups = this.projectScriptsOf(session) ?? [];
			if (groups.length) {
				const scriptRow = (group: IProjectScriptGroup, pkg: IProjectScriptPackage, script: IProjectScript, depth: number): IAgentHomeNode => ({
					element: { type: 'sessionItem', key: `${sessionId}:script:${group.tool}:${pkg.label}:${script.name}`, sessionId, kind: 'script', label: script.name, detail: script.detail, run: script.run, extra: script.extra, depth, shift: shift + depth },
				});
				const own = (group: IProjectScriptGroup) => group.packages.reduce((sum, pkg) => sum + pkg.scripts.filter(script => !script.extra).length, 0);
				const tools: IAgentHomeNode[] = groups.map(group => {
					const single = group.packages.length === 1 ? group.packages[0] : undefined;
					return {
						element: { type: 'sessionItem', key: `${sessionId}:scripts:${group.tool}`, sessionId, kind: 'scripts', label: group.label, detail: String(own(group)), resource: group.packages[0]?.resource.toString(), depth: 1, shift: shift + 1 },
						collapsed: true,
						children: single
							? single.scripts.map(script => scriptRow(group, single, script, 2))
							: group.packages.map(pkg => ({
								element: { type: 'sessionItem' as const, key: `${sessionId}:scriptPackage:${group.tool}:${pkg.label}`, sessionId, kind: 'scriptPackage' as const, label: pkg.label, resource: pkg.resource.toString(), depth: 2, shift: shift + 2 },
								collapsed: false,
								children: pkg.scripts.map(script => scriptRow(group, pkg, script, 3)),
							})),
					};
				});
				items.push({
					element: { type: 'sessionItem', key: `${sessionId}:scriptsRoot`, sessionId, kind: 'scriptsRoot', label: localize('voltAgent.home.scripts', "Scripts"), detail: String(groups.reduce((sum, group) => sum + own(group), 0)), shift },
					collapsed: true,
					children: tools,
				});
			}
			const artifacts = this.artifactRows(session, own?.subagents ?? [], shift);
			if (artifacts) {
				items.push(artifacts);
			}
			items.push(...chatSurfaceNodes(sessionId, shift, this.surfaceGroups(sessionId)));
			const links = this.pullRequests ? orderPullRequestLinks(visibleLinks(this.pullRequests.links(sessionId))) : [];
			for (const link of links) {
				const state = link.snapshot?.state;
				const title = link.snapshot?.title;
				items.push({
					element: {
						type: 'sessionItem',
						key: `${sessionId}:pr:${link.key}`,
						sessionId,
						kind: 'pr',
						label: title ? `#${link.number} ${title}` : `#${link.number}`,
						detail: state ? prStateLabel(state) : undefined,
						state,
						pr: { host: link.repo.host, owner: link.repo.owner, name: link.repo.name, number: link.number },
						shift,
					},
				});
			}
			// Waiting for Keep or Undo, and still a change in git: a committed file has nothing left to review.
			const pending = (edits?.getPendingFiles(sessionId) ?? []).filter(file => stillChanged(sessionId, file.uri));
			if (pending.length) {
				const additions = pending.reduce((sum, file) => sum + file.additions, 0);
				const deletions = pending.reduce((sum, file) => sum + file.deletions, 0);
				items.push({
					element: {
						type: 'sessionItem',
						key: `${sessionId}:changes`,
						sessionId,
						kind: 'changes',
						label: pending.length === 1 ? localize('voltAgent.home.oneChange', "1 file to review") : localize('voltAgent.home.changes', "{0} files to review", pending.length),
						// The line counts once the diff has been worked out; none before.
						// allow-any-unicode-next-line
						detail: additions || deletions ? `+${additions} −${deletions}` : undefined,
						lines: additions || deletions ? { added: additions, removed: deletions } : undefined,
						shift,
					},
				});
			}
			return items;
		};
		const walk = (list: readonly IAgentHomeNode[]): IAgentHomeNode[] => list.map(node => {
			const element = node.element;
			if (element.type === 'session' && !element.runMember && !node.children?.length) {
				const items = itemsOf(element.session, (element.shift ?? 0) + 1, element.folderKey);
				return items.length ? folded({ ...node, collapsed: true, children: items }) : node;
			}
			return node.children?.length ? { ...node, children: walk(node.children) } : node;
		});
		// As the user last left them: a chat that ends a turn moves to another group, a list of its own, and stays open.
		const folded = (node: IAgentHomeNode): IAgentHomeNode => {
			const key = node.children?.length ? foldKey(node.element) : undefined;
			return key ? { ...node, collapsed: this.rowFolds.get(key) ?? node.collapsed, children: node.children!.map(folded) } : node;
		};
		return walk(nodes);
	}

	/**
	 * Whether a chat's file is still a change in the chat's own repository (modified, staged or untracked), as
	 * the review counts it (agentSessionChangesService's stillUncommitted): a committed file, or one outside
	 * the chat's checkout, has nothing left to review. Before Git has the chat's repository open, every file counts.
	 */
	private uncommittedFilter(): (sessionId: string, uri: URI) => boolean {
		const scm = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(ISCMService));
		if (!scm || !Iterable.some(scm.repositories, () => true)) {
			return () => true;
		}
		const key = (uri: URI) => extUriIgnorePathCase.getComparisonKey(uri);
		const changedIn = new Map<ISCMRepository, Set<string>>();
		const changes = (repository: ISCMRepository) => {
			let set = changedIn.get(repository);
			if (!set) {
				set = new Set();
				for (const group of repository.provider.groups) {
					for (const resource of group.resources) {
						set.add(key(resource.sourceUri));
					}
				}
				changedIn.set(repository, set);
			}
			return set;
		};
		const repositoryOf = (sessionId: string): ISCMRepository | undefined => {
			const root = this.voltSessionContext.rootFor(sessionId);
			if (!root) {
				return undefined;
			}
			for (const repository of scm.repositories) {
				if (repository.provider.rootUri && extUriIgnorePathCase.isEqual(repository.provider.rootUri, root)) {
					return repository;
				}
			}
			return scm.getRepository(root) ?? undefined;
		};
		return (sessionId, uri) => {
			const repository = repositoryOf(sessionId);
			return !repository || changes(repository).has(key(uri));
		};
	}

	/** Folds or opens a row in whichever group's list holds it (a chat's pull requests and changes). */
	toggleRow(element: AgentHomeElement): void {
		const tree = this.treeOf(element);
		if (tree?.hasElement(element)) {
			tree.toggleCollapsed(element);
		}
	}

	private treeOf(element: AgentHomeElement): WorkbenchObjectTree<AgentHomeElement> | undefined {
		return this.panes.find(pane => pane.tree?.hasElement(element))?.tree;
	}

	private collapseRecursive(tree: WorkbenchObjectTree<AgentHomeElement>, node: ITreeNode<AgentHomeElement | null, void>): void {
		if (node.element && node.collapsible) {
			tree.collapse(node.element);
		}
		for (const child of node.children) {
			this.collapseRecursive(tree, child);
		}
	}

	/**
	 * One pane per top-level group, in the list's order. A group keeps its pane (and its list's
	 * scroll and folds) across rebuilds; groups that empty out lose theirs.
	 */
	private setPanes(nodes: readonly IAgentHomeNode[], reinsert: boolean): void {
		const existing = new Map(this.panes.map(pane => [pane.id, pane]));
		const next = nodes.map(node => {
			const id = String(identityProvider.getId(node.element));
			const children = withTicketRow(node.element, node.children ?? []);
			const pane = existing.get(id);
			if (pane) {
				existing.delete(id);
				pane.update(node.element, children, reinsert);
				return pane;
			}
			const expanded = this.paneExpanded.get(id) ?? !node.collapsed;
			return new AgentHomeSectionPane(id, node.element, children, expanded, this);
		});
		for (const stale of existing.values()) {
			this.paneView.removePane(stale);
			stale.dispose();
		}
		// The spacer stays first, so pane i sits at index i + 1.
		const order = this.panes.filter(pane => !existing.has(pane.id));
		next.forEach((pane, index) => {
			const at = order.indexOf(pane);
			if (at === -1) {
				this.paneView.addPane(pane, pane.minimumSize, index + 1);
				order.splice(index, 0, pane);
			} else if (at !== index) {
				this.paneView.movePane(pane, order[index]);
				order.splice(at, 1);
				order.splice(index, 0, pane);
			}
		});
		this.panes = next;
	}

	onPaneExpansion(pane: AgentHomeSectionPane, open: boolean): void {
		this.paneExpanded.set(pane.id, open);
		this.storageService.store(this.panesStorageKey, JSON.stringify(Object.fromEntries(this.paneExpanded)), StorageScope.PROFILE, StorageTarget.USER);
		// After the pane has given the split view its own size for the fold.
		this.scheduleBalance();
	}

	scheduleBalance(): void {
		if (this.balanceQueued) {
			return;
		}
		this.balanceQueued = true;
		queueMicrotask(() => {
			this.balanceQueued = false;
			if (!this._store.isDisposed) {
				this.balancePanes();
			}
		});
	}

	/**
	 * Sizes the open groups to their rows, each up to a fair share of the height; the last open
	 * group takes what is left. With every group folded, the spacer takes it and the headers sit at
	 * the bottom. Runs when the groups, their rows or the height change, so a dragged sash holds
	 * until then.
	 */
	private balancePanes(): void {
		const height = this.measuredSize?.height ?? this.treeContainer.clientHeight;
		if (height <= 0) {
			return;
		}
		const open = this.panes.filter(pane => pane.isExpanded());
		const content = open.map(pane => pane.contentHeight);
		const key = `${height}|${this.panes.map(pane => `${pane.id}:${pane.isExpanded() ? 1 : 0}`).join(',')}|${content.join(',')}`;
		if (key === this.balanceKey) {
			return;
		}
		this.balanceKey = key;
		this.spacer.fill(!open.length);
		if (!open.length) {
			return;
		}
		const { sizes, left } = fairPaneShares(content, height - this.panes.filter(pane => pane.headerVisible).length * PANE_HEADER_HEIGHT);
		const last = open.length - 1;
		sizes[last] += left;
		// Pinned at their sizes first, then loosened to their real range: the split view keeps the sizes.
		open.forEach((pane, index) => pane.bound(sizes[index], sizes[index]));
		open.forEach((pane, index) => pane.bound(
			Math.min(content[index], sizes[index], PANE_MIN_BODY),
			index === last ? Number.POSITIVE_INFINITY : Math.max(content[index], sizes[index]),
		));
	}

	private readPaneState(): Map<string, boolean> {
		try {
			const raw = this.storageService.get(this.panesStorageKey, StorageScope.PROFILE);
			const parsed: unknown = raw ? JSON.parse(raw) : undefined;
			if (parsed && typeof parsed === 'object') {
				return new Map(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
			}
		} catch {
			// A damaged entry starts every group as the list model says.
		}
		return new Map();
	}

	private syncFilterButton(): void {
		const active = anyHomeFilterActive(this.viewState);
		this.navFilter?.classList.toggle('active', active);
		this.inboxFilter?.classList.toggle('active', active);
	}

	private readManualOrder(): string[] {
		try {
			const raw = this.storageService.get(AGENT_HOME_MANUAL_ORDER_STORAGE_KEY, StorageScope.PROFILE);
			return raw ? reviveManualChatOrder(JSON.parse(raw)) : [];
		} catch {
			return [];
		}
	}

	/** Grouped by the user's groups and then by status, each group lists its settled and snoozed chats itself. */
	private get shelvesInGroups(): boolean {
		return this.viewState.grouping === 'group' && effectiveSubGrouping(this.viewState) === 'status';
	}

	private storedViewHasLevels(): boolean {
		try {
			const raw = this.storageService.get(AGENT_HOME_VIEW_STORAGE_KEY, StorageScope.PROFILE);
			return !!raw && typeof JSON.parse(raw)?.subGrouping === 'string';
		} catch {
			return false;
		}
	}

	private readViewState(): IAgentHomeViewState {
		try {
			const raw = this.storageService.get(this.viewStorageKey, StorageScope.PROFILE);
			return raw ? reviveAgentHomeViewState(JSON.parse(raw)) : defaultAgentHomeViewState();
		} catch {
			return defaultAgentHomeViewState();
		}
	}

	/** A second pane would paint over the first after a workspace switch. */
	private keepSingleHome(parent: HTMLElement): void {
		for (const el of parent.querySelectorAll(':scope > .volt-agent-home')) {
			if (el !== this.element) {
				el.remove();
			}
		}
	}

	private toFolder(recent: IRecentFolder | IRecentWorkspace, current: Set<string>): IAgentHomeFolder | undefined {
		if (isRecentFolder(recent)) {
			return {
				uri: recent.folderUri,
				name: recent.label || this.labelService.getUriBasenameLabel(recent.folderUri),
				current: current.has(recent.folderUri.toString()),
				workspace: false,
			};
		}
		if (isRecentWorkspace(recent)) {
			return {
				uri: recent.workspace.configPath,
				name: recent.label || this.labelService.getUriBasenameLabel(recent.workspace.configPath).replace(/\.code-workspace$/, ''),
				current: current.has(recent.workspace.configPath.toString()),
				workspace: true,
				workspaceId: recent.workspace.id,
			};
		}
		return undefined;
	}

	/**
	 * `observed`: the list's size as the resize observer reports it. A refresh reuses that size,
	 * because reading it from the element right after the rows changed makes the browser lay the
	 * whole window out on every history event. `measure` reads it when there is none to reuse.
	 */
	layout(observed?: { readonly height: number; readonly width: number }, measure = false): void {
		// The footer is announced once it is on the page (the update button lives in it).
		if (this.footer && !this.footerRegistered && this.footer.isConnected) {
			this.footerRegistered = true;
			this._register(registerAgentHomeFooter(this.footer));
		}
		if (observed) {
			this.measuredSize = observed;
		} else if (measure || !this.measuredSize) {
			this.measuredSize = { height: this.treeContainer.clientHeight, width: this.treeContainer.clientWidth };
		}
		const { height, width } = this.measuredSize;
		if (height <= 0 || width <= 0) {
			return;
		}
		this.paneView.layout(height, width);
		this.balancePanes();
	}
}

registerRelatedChatsPane((instantiationService, parent) => instantiationService.createInstance(AgentHomePane, parent, { scoped: true }));

/** The agent lists on screen: the left sidebar's and Related Chats. */
const livePanes = new Set<AgentHomePane>();
const placeChanged = new Emitter<void>();

/** The agent list moved to another place (Inbox, Chats, Library...), or the list itself came or went. */
export const onDidChangeAgentHomePlace: Event<void> = placeChanged.event;

/**
 * The agent list itself (not Related Chats), for another presentation of its chats: the phone's
 * home shows the same chats, opens them and offers their menu through it.
 */
export function agentHomeList(): AgentHomePane | undefined {
	for (const pane of livePanes) {
		if (pane.place !== undefined) {
			return pane;
		}
	}
	return undefined;
}

/** The chat row with the keyboard in an agent list, and that list. */
function focusedAgentRow(): { readonly pane: AgentHomePane; readonly session: IAgentSessionMeta } | undefined {
	for (const pane of livePanes) {
		const session = pane.focusedSession();
		if (session) {
			return { pane, session };
		}
	}
	return undefined;
}

/** In an agent list's rows, not typing in a field (a row's rename box, the search). */
const agentRowShortcutWhen = ContextKeyExpr.and(AgentHomeListFocusContext, InputFocusedContext.negate());

/** Lights an activity bar button for the place the window is at: aria-current alone, never with aria-pressed. */
function lightActivityButton(button: HTMLButtonElement, active: boolean): void {
	button.classList.toggle('active', active);
	if (active) {
		button.setAttribute('aria-current', 'page');
	} else {
		button.removeAttribute('aria-current');
	}
}

/** Opens the agent list on one of its places (Inbox, Library). */
async function showAgentPlace(accessor: ServicesAccessor, section: AgentHomeSection): Promise<void> {
	const views = accessor.get(IViewsService);
	revealAgentSidePanel(accessor.get(IWorkbenchLayoutService));
	await views.openView(AGENT_SIDE_PANEL_VIEW_ID, false);
	for (const pane of livePanes) {
		if (pane.showSection(section)) {
			return;
		}
	}
}

registerAction2(class OpenInboxAction extends Action2 {
	constructor() {
		super({ id: OPEN_INBOX_COMMAND_ID, visibility: 'public', title: localize2('voltAgent.inbox.open', "Show Inbox"), category: localize2('volt', "Volt"), f1: true });
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return showAgentPlace(accessor, 'inbox');
	}
});

registerAction2(class OpenChatsAction extends Action2 {
	constructor() {
		super({ id: OPEN_CHATS_COMMAND_ID, visibility: 'internal', title: localize2('voltAgent.chats.open', "Show Chats"), category: localize2('volt', "Volt"), f1: false });
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return showAgentPlace(accessor, 'chats');
	}
});

registerAction2(class OpenLibraryAction extends Action2 {
	constructor() {
		super({ id: OPEN_LIBRARY_COMMAND_ID, visibility: 'public', title: localize2('voltAgent.library.open', "Show Library"), category: localize2('volt', "Volt"), f1: true });
	}

	/** The Library list in the sidebar, with the Skills & Plugins page beside it. */
	override async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService);
		await showAgentPlace(accessor, 'library');
		await commandService.executeCommand(OPEN_AGENT_CUSTOMIZE_COMMAND_ID);
	}
});

registerAction2(class NextChatThatNeedsYouAction extends Action2 {
	constructor() {
		// No default key: every free Cmd/Ctrl+Alt letter is a macOS shortcut or types a character on Windows and Linux (AltGr).
		super({ id: 'volt.inbox.nextNeedsYou', visibility: 'public', title: localize2('voltAgent.inbox.next', "Go to Next Chat That Needs You"), category: localize2('volt', "Volt"), f1: true });
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const inbox = accessor.getIfExists(IAgentInboxService);
		const next = inbox && nextNeedsYouChat(inbox.model.needsYou, shownAgentChat());
		if (next) {
			await accessor.get(ICommandService).executeCommand(OPEN_AGENT_COMMAND_ID, next);
		} else {
			accessor.get(INotificationService).status(localize('voltAgent.inbox.noNext', "No other chat needs you."), { hideAfter: 3000 });
		}
	}
});

registerAction2(class RenameAgentChatAction extends Action2 {
	constructor() {
		super({
			id: RENAME_AGENT_CHAT_COMMAND_ID,
			visibility: 'internal',
			title: localize2('voltAgent.home.renameChatCommand', "Rename Chat"),
			f1: false,
			keybinding: { primary: KeyCode.F2, weight: KeybindingWeight.WorkbenchContrib, when: agentRowShortcutWhen },
		});
	}

	override run(): void {
		const row = focusedAgentRow();
		if (row) {
			row.pane.startRename(row.session);
			return;
		}
		// A folder's row: its name, as F2 renames a folder in the Explorer.
		for (const pane of livePanes) {
			if (pane.runOnFocusedArtifact('rename') || pane.renameFocusedFolder()) {
				return;
			}
		}
	}
});

registerAction2(class ArchiveAgentChatAction extends Action2 {
	constructor() {
		super({
			id: ARCHIVE_AGENT_CHAT_COMMAND_ID,
			visibility: 'internal',
			title: localize2('voltAgent.home.archiveChatCommand', "Archive Chat"),
			f1: false,
			keybinding: { primary: KeyCode.Delete, mac: { primary: KeyMod.CtrlCmd | KeyCode.Backspace }, weight: KeybindingWeight.WorkbenchContrib, when: agentRowShortcutWhen },
		});
	}

	override run(): void {
		const row = focusedAgentRow();
		if (row) {
			row.pane.toggleArchive(row.session);
			return;
		}
		for (const pane of livePanes) {
			if (pane.runOnFocusedArtifact('delete')) {
				return;
			}
		}
	}
});

registerAction2(class OpenAgentChatInNewWindowFromListAction extends Action2 {
	constructor() {
		super({
			id: OPEN_AGENT_CHAT_IN_NEW_WINDOW_FROM_LIST_COMMAND_ID,
			visibility: 'public',
			title: localize2('voltAgent.home.openInNewWindowCommand', "Open Chat in New Window"),
			f1: false,
			keybinding: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter, weight: KeybindingWeight.WorkbenchContrib, when: agentRowShortcutWhen },
		});
	}

	override run(): void {
		const row = focusedAgentRow();
		if (row?.pane.canOpenInNewWindow) {
			row.pane.openInNewWindow(row.session);
		}
	}
});

function toTreeElement(node: IAgentHomeNode): IObjectTreeElement<AgentHomeElement> {
	const children = node.children?.map(toTreeElement);
	const hasChildren = !!children?.length;
	let collapsible = false;
	switch (node.element.type) {
		case 'folder':
		case 'bucket':
		case 'group':
		case 'section':
		case 'runGroup':
		case 'subgroup':
		case 'cloudHeader':
			collapsible = hasChildren;
			break;
		// A chat with pull requests, changes to review, subagents or side chats folds them under it;
		// Subagents and Side Chats fold their chats.
		case 'session':
		case 'sessionItem':
			collapsible = hasChildren;
			break;
		case 'newChat':
		case 'action':
		case 'more':
		case 'empty':
		case 'cloud':
		case 'ticket':
			collapsible = false;
			break;
		default: {
			const unexpected: never = node.element;
			return unexpected;
		}
	}
	// Preserve user expand/collapse across refresh; fall back to the model default on first insert.
	const collapsed = node.collapsed
		? ObjectTreeElementCollapseState.PreserveOrCollapsed
		: ObjectTreeElementCollapseState.PreserveOrExpanded;
	return {
		element: node.element,
		collapsible,
		collapsed,
		children,
	};
}

function prStateLabel(state: VoltPrState): string {
	switch (state) {
		case 'open': return localize('voltAgent.home.prOpen', "Open");
		case 'draft': return localize('voltAgent.home.prDraft', "Draft");
		case 'merged': return localize('voltAgent.home.prMerged', "Merged");
		case 'closed': return localize('voltAgent.home.prClosed', "Closed");
	}
}

/** What a chat's row, or a fold under it, is remembered by, whichever group lists the chat. */
function foldKey(element: AgentHomeElement): string | undefined {
	return element.type === 'session' ? element.session.id : element.type === 'sessionItem' ? element.key : undefined;
}

/** The tree as text, to tell an unchanged rebuild apart; undefined when it cannot be written out (then it is set again). */
function homeTreeSignature(tree: readonly IAgentHomeNode[]): string | undefined {
	try {
		return JSON.stringify(tree);
	} catch {
		return undefined;
	}
}
