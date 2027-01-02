/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { getLayoutMode } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ILentPaneCompositePart, IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { VIEWLET_ID as SEARCH_VIEWLET_ID } from '../../../../services/search/common/search.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService, uriFromStoredRoot } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { toWindowFolder } from '../remote/machineWindow.js';
import { agentRunOnStorageKey, normalizeAgentRunOn } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { countUserTurns } from '../../../../services/voltRuntime/common/session.js';
import { VIEWLET_ID as EXPLORER_VIEWLET_ID } from '../../../files/common/files.js';
import { IExplorerService } from '../../../files/browser/files.js';
import { ISearchViewModelWorkbenchService } from '../../../search/browser/searchTreeModel/searchViewModelWorkbenchService.js';
import { VIEWLET_ID as SCM_VIEWLET_ID } from '../../../scm/common/scm.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { INIT_TIMEOUT_MS, runGit } from '../home/agentHomeWorkspaceActions.js';
import { trackLentPanesCollapsed } from '../review/agentChangesEditor.js';
import { AgentScmRepositoryFocus, type AgentScmRepositoryState } from '../review/agentScmRepository.js';
import { setAgentChangesSession } from '../review/agentTurnsView.js';
import { EXPLORER_ICON_SHAPES, RELATED_CHATS_ICON_SHAPES, type SvgIconShapes } from './agentSurfaceMenu.js';
import { createPrimarySidebarToggleIcon } from '../../../../browser/parts/titlebar/sidebarToggleIcon.js';
import { AGENT_PULL_REQUESTS_CONTAINER_ID, setPullRequestsViewSession } from '../pullRequests/agentPullRequestsViewState.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { AGENT_RESOURCE_FILTER_ICON, AGENT_RESOURCE_GROUPS, agentResourceGroup } from '../../common/agentResources.js';
import { AgentResourceTree, openAgentResource } from '../resources/agentResourceTree.js';
import { AgentResourceFilter, IAgentResourcesService } from '../resources/agentResourcesService.js';
import { agentResourcesSectionFor, OPEN_AGENT_RESOURCES_COMMAND_ID } from '../resources/agentResourcesPage.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { IVoltPluginUiService } from '../../../voltCustomize/browser/voltPluginUi.js';

/** Volt's views, and `plugin:<view id>` for a plugin view the user put in the files sidebar. */
export type AgentFilesSidebarView = 'explorer' | 'scm' | 'search' | 'pullRequests' | 'chats' | 'debug' | 'extensions' | `plugin:${string}`;

export function isPluginFilesSidebarView(view: string | undefined): view is `plugin:${string}` {
	return !!view?.startsWith('plugin:');
}

/** Related Chats' list: the agent list scoped to one project. */
export interface IRelatedChatsPane extends IDisposable {
	setScope(root: URI | undefined, name: string): void;
	focusSearch(): void;
	layout(): void;
}

type RelatedChatsPaneFactory = (instantiationService: IInstantiationService, parent: HTMLElement) => IRelatedChatsPane;
let relatedChatsPaneFactory: RelatedChatsPaneFactory | undefined;

/** The agent list registers Related Chats (agentHomePane.ts); importing it here would loop back through agentSurfaceHost.ts. */
export function registerRelatedChatsPane(factory: RelatedChatsPaneFactory): void {
	relatedChatsPaneFactory = factory;
}

/** The command behind each tab's Ctrl+Option+digit (agentSurfaceHost.ts registers them); tooltips show its keybinding. */
export function filesSidebarViewCommandId(view: AgentFilesSidebarView): string {
	return `workbench.action.voltAgentTools.filesSidebar.${view}`;
}

const OPEN_KEY = 'volt.agent.filesSidebar.open';
const VIEW_KEY = 'volt.agent.filesSidebar.view';
/** Renamed when the default width went up, so a width saved under the old default does not stick. */
const WIDTH_KEY = 'volt.agent.filesSidebar.sidebarWidth';
const DEFAULT_WIDTH = 300;
const MIN_WIDTH = 200;
/** Room the tabs beside the sidebar always keep. */
const MIN_TABS_WIDTH = 320;

/**
 * The views the sidebar can show. The tabs left to right, which is also their shortcut's digit
 * (Explorer 1 … Related Chats 5); `tab: false` views have no tab and open from the activity bar slot.
 * Each but Related Chats lends in the workbench's own view container; Related Chats is the agent list, scoped.
 */
const VIEWS: readonly { readonly id: AgentFilesSidebarView; readonly container?: string; readonly icon: SvgIconShapes; readonly label: string; readonly tab?: false }[] = [
	{
		id: 'explorer', container: EXPLORER_VIEWLET_ID, label: localize('voltAgent.filesSidebar.explorer', "Explorer"), icon: EXPLORER_ICON_SHAPES
	},
	{
		id: 'search', container: SEARCH_VIEWLET_ID, label: localize('voltAgent.filesSidebar.search', "Search"), icon: [
			['path', { d: 'M17 17L21 21' }],
			['path', { d: 'M3 11C3 15.4183 6.58172 19 11 19C13.213 19 15.2161 18.1015 16.6644 16.6493C18.1077 15.2022 19 13.2053 19 11C19 6.58172 15.4183 3 11 3C6.58172 3 3 6.58172 3 11Z' }],
		]
	},
	{
		id: 'scm', container: SCM_VIEWLET_ID, label: localize('voltAgent.filesSidebar.scm', "Source Control"), icon: [
			['line', { x1: 6, y1: 3, x2: 6, y2: 15 }],
			['circle', { cx: 18, cy: 6, r: 3 }],
			['circle', { cx: 6, cy: 18, r: 3 }],
			['path', { d: 'M18 9a9 9 0 0 1-9 9' }],
		]
	},
	{
		id: 'pullRequests', container: AGENT_PULL_REQUESTS_CONTAINER_ID, label: localize('voltAgent.filesSidebar.pullRequests', "Pull Requests"), icon: [
			['circle', { cx: 6, cy: 6, r: 2.5 }],
			['circle', { cx: 6, cy: 18, r: 2.5 }],
			['circle', { cx: 18, cy: 18, r: 2.5 }],
			['line', { x1: 6, y1: 8.5, x2: 6, y2: 15.5 }],
			['path', { d: 'M18 15.5V9a3 3 0 0 0-3-3h-4' }],
			['path', { d: 'M13 3.5L10.5 6 13 8.5' }],
		]
	},
	{
		id: 'chats', label: localize('voltAgent.filesSidebar.relatedChats', "Related Chats"), icon: RELATED_CHATS_ICON_SHAPES
	},
	{
		// VIEWLET_ID in debug/common/debug.ts.
		id: 'debug', container: 'workbench.view.debug', label: localize('voltAgent.filesSidebar.debug', "Run and Debug"), tab: false, icon: [
			['path', { d: 'M13 4l8 6-8 6V4z' }],
			['path', { d: 'M7 11a3 3 0 0 1 3 3v3a3 3 0 0 1-6 0v-3a3 3 0 0 1 3-3z' }],
			['path', { d: 'M4 15H2M12 15h-2M4 18.5l-1.5 1M10 18.5l1.5 1M5.5 11.5 4.5 10M8.5 11.5l1-1.5' }],
		]
	},
	{
		// VIEWLET_ID in extensions/common/extensions.ts.
		id: 'extensions', container: 'workbench.view.extensions', label: localize('voltAgent.filesSidebar.extensions', "Extensions"), tab: false, icon: [
			['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1 }],
			['path', { d: 'M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3' }],
		]
	},
];

/** The tabs in order, for their shortcuts: Ctrl+Option+1 is the first. */
export function filesSidebarTabs(): readonly { readonly id: AgentFilesSidebarView; readonly label: string }[] {
	return VIEWS.filter(view => view.tab !== false);
}

/** A view's name and icon, for buttons elsewhere that open it (the activity bar slot). */
export function filesSidebarViewInfo(view: AgentFilesSidebarView): { readonly label: string; readonly icon: (doc: Document) => SVGSVGElement } {
	const entry = VIEWS.find(candidate => candidate.id === view)!;
	return { label: entry.label, icon: doc => createTabIcon(doc, entry.icon) };
}

/** Open, view and width are the window's, not a chat's: every chat's tools show the same sidebar. */
interface ISidebarState {
	open: boolean;
	view: AgentFilesSidebarView;
	width: number;
}

let sharedState: ISidebarState | undefined;
const stateEmitter = new Emitter<void>();
/** Sidebars on screen now. While there is one, the agents list on the left is narrower. */
const shownSidebars = new Set<AgentFilesSidebar>();
const shownEmitter = new Emitter<void>();
const shownViewEmitter = new Emitter<void>();

function readState(storage: IStorageService): ISidebarState {
	if (!sharedState) {
		const view = storage.get(VIEW_KEY, StorageScope.PROFILE);
		sharedState = {
			open: storage.getBoolean(OPEN_KEY, StorageScope.PROFILE, false),
			view: VIEWS.some(candidate => candidate.id === view) || isPluginFilesSidebarView(view) ? view as AgentFilesSidebarView : 'scm',
			width: storage.getNumber(WIDTH_KEY, StorageScope.PROFILE, DEFAULT_WIDTH),
		};
	}
	return sharedState;
}

/**
 * The right edge of a chat's tools: the workbench's own Explorer, Source Control or Search side
 * bar, lent in (lendPaneComposite), with icons on top to switch between them. Files and diffs
 * opened from it open as tabs beside it, so the list stays on screen while you review.
 * Styles: agentChangesEditor.css.
 */
export class AgentFilesSidebar extends Disposable {

	readonly element: HTMLElement;
	/** Shows or hides the sidebar; it sits at the end of the tools' first tab row. */
	readonly toggleButton: HTMLButtonElement;
	private readonly showTabsEmitter = this._register(new Emitter<void>());
	/** Open Right Panel in the header, shown while the sidebar fills the area: the tabs come back beside it. */
	readonly onDidRequestShowTabs: Event<void> = this.showTabsEmitter.event;
	private readonly header: HTMLElement;
	private readonly body: HTMLElement;
	private readonly repositoryStatus: HTMLElement;
	private readonly repositoryMessage: HTMLElement;
	private readonly initRepositoryButton: HTMLButtonElement;
	/** What the button under the message does: Initialize Repository, or the fix for why Git shows nothing. */
	private repositoryAction: (() => Promise<unknown>) | undefined;
	private readonly explorerScope = this._register(new MutableDisposable());
	private explorerFolder: URI | undefined;
	private readonly searchScope = this._register(new MutableDisposable());
	private searchFolder: URI | undefined;
	private readonly sash: HTMLElement;
	private readonly buttons = new Map<AgentFilesSidebarView, HTMLButtonElement>();
	private readonly filterButton: HTMLButtonElement;
	private readonly filterPane: HTMLElement;
	private readonly filterBarIcon: HTMLElement;
	private readonly filterBarLabel: HTMLElement;
	private readonly filterBarCount: HTMLElement;
	private readonly filterEmpty: HTMLElement;
	private readonly filterTreeHost: HTMLElement;
	private readonly filterTree: AgentResourceTree;
	/** The folder whose agent resources the filtered Explorer shows, while a filter shows. */
	private filterFolder: URI | undefined;
	private readonly lent = this._register(new MutableDisposable<ILentPaneCompositePart>());
	private readonly lentPanesCollapsed = this._register(new MutableDisposable());
	private lentView: AgentFilesSidebarView | undefined;
	/** The chat whose repository Source Control shows. */
	private scmSession: string | undefined;
	private scmFolder: URI | undefined;
	/** The chat waits for its worktree (see {@link awaitsWorktree}), so Source Control shows no repository. */
	private scmAwaitsWorktree = false;
	private readonly scmRepository: AgentScmRepositoryFocus;
	private readonly pullRequests: IAgentPullRequestService | undefined;
	/** Related Chats: the agent list, scoped to the chat's project. Made the first time the tab shows. */
	private readonly chatsHost: HTMLElement;
	private chats: IRelatedChatsPane | undefined;
	/** A plugin view the user placed here (`plugin:<id>`), kept mounted while the sidebar shows another view. */
	private readonly pluginHost: HTMLElement;
	private readonly pluginView = this._register(new MutableDisposable<IDisposable>());
	private pluginViewId: string | undefined;
	/** Whether the plugin view was known when it was drawn (else it waits for plugins to be read). */
	private pluginViewKnown = false;
	private readonly pluginUi: IVoltPluginUiService | undefined;
	private shown = false;
	/** No tab beside it: it is the whole tools area. */
	private fills = false;
	private sessionId: string | undefined;
	private size: { width: number; height: number } | undefined;

	/** The sidebar opened, closed, switched view, or was resized: the tools lay out again. */
	static readonly onDidChange: Event<void> = stateEmitter.event;
	/** A sidebar on screen started or stopped showing a view, such as Source Control. */
	static readonly onDidChangeShownView: Event<void> = shownViewEmitter.event;
	/** The view this sidebar last announced as showing, and for which chat. */
	private announcedView: string | undefined;

	constructor(
		parent: HTMLElement,
		@IStorageService private readonly storageService: IStorageService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IPaneCompositePartService private readonly paneCompositeService: IPaneCompositePartService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IExplorerService private readonly explorerService: IExplorerService,
		@ISearchViewModelWorkbenchService private readonly searchViewModel: ISearchViewModelWorkbenchService,
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IHostService private readonly hostService: IHostService,
		@IAgentResourcesService private readonly resources: IAgentResourcesService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IEditorService private readonly editorService: IEditorService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IVoltFeatureService private readonly features: IVoltFeatureService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILabelService private readonly labelService: ILabelService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		this.scmRepository = this._register(instantiationService.createInstance(AgentScmRepositoryFocus));
		this.pullRequests = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentPullRequestService));
		if (this.pullRequests) {
			this._register(this.pullRequests.onDidChangeOrigin(folder => {
				if (this.sessionId && folder === this.folderOf(this.sessionId)?.fsPath) {
					this.sync();
				}
			}));
			// A chat's first pull request brings the tab, whatever its folder's remotes say.
			this._register(this.pullRequests.onDidChange(sessionIds => {
				if (this.sessionId && sessionIds.includes(this.sessionId)) {
					this.sync();
				}
			}));
		}
		this.element = append(parent, $('.volt-agent-files-sidebar.hidden'));
		this.sash = append(this.element, $('.volt-agent-files-sidebar-sash'));
		this.sash.title = localize('voltAgent.filesSidebar.resize', "Resize sidebar");
		this.header = append(this.element, $('.volt-agent-files-sidebar-header'));
		for (const view of VIEWS.filter(candidate => candidate.tab !== false)) {
			const button = append(this.header, $('button.volt-agent-files-sidebar-tab')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('aria-label', view.label);
			button.appendChild(createTabIcon(button.ownerDocument, view.icon));
			this._register(addDisposableListener(button, 'click', () => AgentFilesSidebar.show(this.storageService, view.id)));
			this.buttons.set(view.id, button);
		}
		this.labelTabs();
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this.labelTabs()));
		// Takes the free space, so the filter and the buttons after it sit at the far end.
		const spacer = append(this.header, $('span.volt-agent-files-sidebar-spacer'));
		// Buttons plugins (or the user, by dragging) put in this header: after Volt's tabs.
		this.pluginUi = instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltPluginUiService));
		if (this.pluginUi) {
			this._register(this.pluginUi.mountSlot(this.header, 'filesSidebar.header', { buttonClass: 'volt-agent-files-sidebar-tab', look: 'icon', before: () => spacer }));
			// A plugin view restored before plugins were read is drawn again once its plugin is known.
			const pluginUi = this.pluginUi;
			this._register(pluginUi.onDidChange(() => {
				const lent = this.lentView;
				if (isPluginFilesSidebarView(lent) && this.pluginViewId && !this.pluginViewKnown && pluginUi.view(this.pluginViewId)) {
					this.pluginViewId = undefined;
					this.showPluginView(lent);
				}
			}));
		}
		// The Explorer's filter: every file, or only the agent resources of one group. A dot says it is on.
		this.filterButton = append(this.header, $('button.volt-agent-files-sidebar-tab.filter')) as HTMLButtonElement;
		this.filterButton.type = 'button';
		this.filterButton.setAttribute('aria-haspopup', 'true');
		this.filterButton.appendChild(createTabIcon(this.filterButton.ownerDocument, AGENT_RESOURCE_FILTER_ICON));
		append(this.filterButton, $('span.volt-agent-files-sidebar-filter-dot'));
		this._register(addDisposableListener(this.filterButton, 'click', () => this.showFilterMenu()));
		// While the sidebar fills the area (tabs closed), the tabs' own toggle sits here.
		const showTabs = append(this.header, $('button.volt-agent-files-sidebar-tab.show-tabs')) as HTMLButtonElement;
		showTabs.type = 'button';
		const showTabsLabel = localize('voltAgent.tools.openPanel', "Open Right Panel");
		showTabs.setAttribute('aria-label', showTabsLabel);
		setAgentTooltip(showTabs, showTabsLabel);
		showTabs.appendChild(createPrimarySidebarToggleIcon(showTabs, 'closed'));
		this._register(addDisposableListener(showTabs, 'click', () => this.showTabsEmitter.fire()));
		const hide = append(this.header, $('button.volt-agent-files-sidebar-tab.hide')) as HTMLButtonElement;
		hide.type = 'button';
		const hideLabel = localize('voltAgent.filesSidebar.hide', "Hide Explorer Sidebar");
		hide.setAttribute('aria-label', hideLabel);
		setAgentTooltip(hide, hideLabel);
		// The title bar's sidebar glyph (thin frame, filled bar), mirrored by CSS to sit on the right.
		hide.appendChild(createPrimarySidebarToggleIcon(hide, 'closed'));
		// A phone shows the sidebar as a page of its own: there this is Back, first in the header (voltMobileWorkbench.css).
		hide.appendChild(renderIcon(Codicon.chevronLeft)).classList.add('volt-agent-files-sidebar-close-glyph');
		this._register(addDisposableListener(hide, 'click', () => AgentFilesSidebar.setOpen(this.storageService, false)));
		this.body = append(this.element, $('.volt-agent-files-sidebar-body.volt-agent-changes-scm'));
		const unavailable = append(this.body, $('.volt-agent-changes-scm-unavailable'));
		unavailable.textContent = localize('voltAgent.filesSidebar.unavailable', "This view is open in another part of the window.");
		this.repositoryStatus = append(this.body, $('.volt-agent-files-repository-status'));
		this.repositoryStatus.setAttribute('role', 'status');
		this.repositoryMessage = append(this.repositoryStatus, $('.volt-agent-files-repository-message'));
		// Source Control's empty state: make the chat's folder a repository right here.
		this.initRepositoryButton = append(this.repositoryStatus, $('button.volt-agent-files-repository-init.hidden')) as HTMLButtonElement;
		this.initRepositoryButton.type = 'button';
		this.initRepositoryButton.appendChild(createTabIcon(this.initRepositoryButton.ownerDocument, VIEWS.find(view => view.id === 'scm')!.icon));
		append(this.initRepositoryButton, $('span'));
		this._register(addDisposableListener(this.initRepositoryButton, 'click', () => void this.runRepositoryAction()));

		// The filtered Explorer: the chosen agent resources as a tree over the lent Explorer, which stays lent.
		this.filterPane = append(this.body, $('.volt-agent-files-resources'));
		const bar = append(this.filterPane, $('.volt-agent-files-resources-bar'));
		this.filterBarIcon = append(bar, $('span.volt-agent-files-resources-icon'));
		this.filterBarLabel = append(bar, $('span.volt-agent-files-resources-label'));
		this.filterBarCount = append(bar, $('span.volt-agent-files-resources-count'));
		const clear = append(bar, $('button.volt-agent-files-sidebar-tab.volt-agent-files-resources-clear')) as HTMLButtonElement;
		clear.type = 'button';
		const clearLabel = localize('voltAgent.filesSidebar.clearFilter', "Show All Files");
		clear.setAttribute('aria-label', clearLabel);
		setAgentTooltip(clear, clearLabel);
		clear.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(clear, 'click', () => this.resources.setFilter(undefined)));
		this.filterEmpty = append(this.filterPane, $('.volt-agent-files-resources-empty'));
		this.filterTreeHost = append(this.filterPane, $('.volt-agent-files-resources-tree'));
		this.filterTree = this._register(instantiationService.createInstance(AgentResourceTree, this.filterTreeHost, 'VoltAgentFilesSidebarResources'));
		this.chatsHost = append(this.body, $('.volt-agent-files-chats'));
		this.pluginHost = append(this.body, $('.volt-agent-files-plugin'));
		// A chat learns its project after it opens (history loads, a draft gets bound).
		this._register(this.history.onDidChange(() => this.syncChatsScope()));
		this._register(this.sessionContext.onDidChangeProjects(() => this.syncChatsScope()));
		this._register(this.filterTree.onDidOpen(({ item, preserveFocus }) => openAgentResource(this.editorService, item, preserveFocus)));
		this._register(this.resources.onDidChangeFilter(() => this.sync()));
		// Disabling Agent Resources takes away the filter and lifts one in use.
		this._register(this.features.onDidChange(() => this.sync()));
		this._register(this.resources.onDidChange(folder => {
			if (this.uriIdentityService.extUri.isEqual(folder, this.filterFolder)) {
				this.renderFilter();
			}
		}));

		this.toggleButton = $('button.volt-agent-tools-files-toggle') as HTMLButtonElement;
		this.toggleButton.type = 'button';
		// The Explorer tab's folder, so it reads apart from the right-panel toggle beside it.
		this.toggleButton.appendChild(createTabIcon(this.toggleButton.ownerDocument, EXPLORER_ICON_SHAPES));
		this._register(addDisposableListener(this.toggleButton, 'click', () => AgentFilesSidebar.setOpen(this.storageService, !readState(this.storageService).open)));

		this._register(addDisposableListener(this.sash, 'pointerdown', e => this.beginResize(e)));
		this._register(AgentFilesSidebar.onDidChange(() => this.sync()));
		// Run on switched to or from Worktree, or the first message created the worktree.
		const syncWorktree = () => {
			if (this.scmSession && this.scmSession === this.sessionId && this.awaitsWorktree(this.scmSession) !== this.scmAwaitsWorktree) {
				this.sync();
			}
		};
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(event => {
			if (this.scmSession && event.key === agentRunOnStorageKey(this.sessionContext.bindingFor(this.scmSession)?.projectId)) {
				syncWorktree();
			}
		}));
		this._register(this.history.onDidChange(syncWorktree));
		// The workbench gave a part back (back to agent layout): take it again.
		this._register(layoutService.onDidChangePartVisibility(() => this.sync()));
		this.syncChrome();
	}

	static isOpen(storage: IStorageService): boolean {
		return readState(storage).open;
	}

	static view(storage: IStorageService): AgentFilesSidebarView {
		return readState(storage).view;
	}

	static setOpen(storage: IStorageService, open: boolean): void {
		const state = readState(storage);
		if (state.open === open) {
			return;
		}
		state.open = open;
		storage.store(OPEN_KEY, open, StorageScope.PROFILE, StorageTarget.USER);
		stateEmitter.fire();
	}

	/** Opens the sidebar on `view`. */
	static show(storage: IStorageService, view: AgentFilesSidebarView): void {
		const state = readState(storage);
		if (state.view !== view) {
			state.view = view;
			storage.store(VIEW_KEY, view, StorageScope.PROFILE, StorageTarget.USER);
			if (state.open) {
				stateEmitter.fire();
				return;
			}
		}
		AgentFilesSidebar.setOpen(storage, true);
	}

	/** The width the sidebar asks for. The tools may give it less (see {@link widthFor}). */
	static preferredWidth(storage: IStorageService): number {
		return Math.max(MIN_WIDTH, Math.round(readState(storage).width));
	}

	/** Sets the width, from the split line while the sidebar is the whole tools area. `persist` once the drag ends. */
	static setWidth(storage: IStorageService, width: number, persist: boolean): void {
		const state = readState(storage);
		state.width = Math.max(MIN_WIDTH, Math.round(width));
		if (persist) {
			storage.store(WIDTH_KEY, state.width, StorageScope.PROFILE, StorageTarget.USER);
		}
		stateEmitter.fire();
	}

	/** The sidebar's width beside `available` pixels of tools, or 0 while it is closed. */
	widthFor(available: number): number {
		const state = readState(this.storageService);
		if (!state.open) {
			return 0;
		}
		const max = Math.max(MIN_WIDTH, available - MIN_TABS_WIDTH);
		return Math.round(Math.min(max, Math.max(MIN_WIDTH, state.width)));
	}

	/**
	 * Lays the sidebar out at the right edge of the tools, with its icons in a row `headerHeight` tall.
	 * `fills`: no tab is open beside it, so it takes the whole tools area and the split line resizes it.
	 */
	layout(sessionId: string | undefined, width: number, height: number, headerHeight: number, fills: boolean): void {
		const visible = width > 0 && height > 0 && !!sessionId;
		this.sessionId = sessionId;
		this.element.classList.toggle('fills', fills);
		if (this.fills !== fills) {
			this.fills = fills;
			if (this.shown) {
				shownEmitter.fire();
			}
		}
		this.element.style.width = `${width}px`;
		this.element.style.setProperty('--volt-files-sidebar-header', `${headerHeight}px`);
		// Less its 1px left border.
		this.size = visible ? { width: Math.max(0, width - 1), height: Math.max(0, height - headerHeight) } : undefined;
		this.setShown(visible);
		this.layoutLent();
	}

	hide(): void {
		this.size = undefined;
		this.setShown(false);
	}

	/** Shows Source Control for this chat now. */
	showsScmFor(sessionId: string): boolean {
		return this.shown && this.sessionId === sessionId && this.lentView === 'scm';
	}

	/** On screen with `view` in it. */
	showsView(view: AgentFilesSidebarView): boolean {
		return this.shown && this.lentView === view && (view === 'chats' || isPluginFilesSidebarView(view) || !!this.lent.value);
	}

	hasFocus(): boolean {
		return this.element.contains(this.element.ownerDocument.activeElement);
	}

	/** Moves the keyboard into the view shown: the Explorer's tree, the commit message, Search's field, the pull requests' search. */
	focusView(): void {
		if (this.lentView === 'chats') {
			this.chats?.focusSearch();
			return;
		}
		const view = this.lentView && this.lent.value ? VIEWS.find(candidate => candidate.id === this.lentView) : undefined;
		const container = view?.container ? this.viewDescriptorService.getViewContainerById(view.container) : undefined;
		const location = container ? this.viewDescriptorService.getViewContainerLocation(container) : null;
		if (location !== null) {
			this.paneCompositeService.getActivePaneComposite(location)?.focus();
		}
	}

	/** Each tab's tooltip: its name and its shortcut, as the user has it bound. */
	private labelTabs(): void {
		for (const view of VIEWS) {
			const button = this.buttons.get(view.id);
			if (button) {
				setAgentTooltip(button, view.label, this.keybindingService.lookupKeybinding(filesSidebarViewCommandId(view.id))?.getLabel() ?? undefined);
			}
		}
	}

	private setShown(shown: boolean): void {
		if (this.shown !== shown) {
			this.shown = shown;
			this.element.classList.toggle('hidden', !shown);
			if (shown) {
				shownSidebars.add(this);
			} else {
				shownSidebars.delete(this);
			}
			shownEmitter.fire();
		}
		this.sync();
	}

	/** Borrows the chosen view's part while the sidebar shows, and gives it back when it does not. */
	private sync(): void {
		this.syncChrome();
		const state = readState(this.storageService);
		const want = this.shown && state.open ? this.viewFor(state) : undefined;
		if (this.lentView !== want || (want && want !== 'chats' && !isPluginFilesSidebarView(want) && !this.lent.value)) {
			this.giveBack();
			if (want === 'chats') {
				this.showChats();
			} else if (isPluginFilesSidebarView(want)) {
				this.showPluginView(want);
			} else if (want) {
				this.borrow(want);
			}
		}
		this.syncChatsScope();
		// Source Control opens the repository directly. Explorer borrows a cached folder tree and
		// Search looks in the chat's folder. None of them moves the whole workspace: that stops and
		// restarts the extension host, seconds on every switch to another project.
		const agentLayout = !!this.sessionId && getLayoutMode(this.layoutService) === 'agent';
		const explorerFolder = want === 'explorer' && agentLayout ? this.folderOf(this.sessionId!) : undefined;
		if (!this.uriIdentityService.extUri.isEqual(explorerFolder, this.explorerFolder)) {
			this.explorerFolder = explorerFolder;
			this.explorerScope.value = explorerFolder ? this.explorerService.scopeToFolder(explorerFolder) : undefined;
		}
		// One Search view: the sidebar holding it scopes it.
		const searchFolder = want === 'search' && agentLayout && this.lent.value ? this.folderOf(this.sessionId!) : undefined;
		if (!this.uriIdentityService.extUri.isEqual(searchFolder, this.searchFolder)) {
			this.searchFolder = searchFolder;
			this.searchScope.value = searchFolder ? this.searchViewModel.scopeToFolder(searchFolder) : undefined;
		}
		// A filter narrows the Explorer to the chat folder's agent resources.
		const filterFolder = want === 'explorer' && agentLayout && this.resources.filter && this.features.isEnabled('agentResources') ? this.resources.folderForSession(this.sessionId!) : undefined;
		if (!this.uriIdentityService.extUri.isEqual(filterFolder, this.filterFolder)) {
			this.filterFolder = filterFolder;
			if (filterFolder) {
				void this.resources.load(filterFolder).then(() => this.renderFilter());
			}
		}
		this.renderFilter();
		if (want === 'pullRequests' && this.lent.value) {
			setPullRequestsViewSession(this.sessionId);
		}
		const scmSession = want === 'scm' && this.lent.value ? this.sessionId : undefined;
		// An unsent chat set to run in a worktree has none yet: the project's checkout is not its repository.
		const scmAwaitsWorktree = !!scmSession && this.awaitsWorktree(scmSession);
		const scmFolder = scmSession && !scmAwaitsWorktree ? this.folderOf(scmSession) : undefined;
		if (scmSession && (this.scmSession !== scmSession || this.scmAwaitsWorktree !== scmAwaitsWorktree || !this.uriIdentityService.extUri.isEqual(scmFolder, this.scmFolder))) {
			this.scmSession = scmSession;
			this.scmFolder = scmFolder;
			this.scmAwaitsWorktree = scmAwaitsWorktree;
			setAgentChangesSession(scmSession);
			if (scmAwaitsWorktree) {
				this.scmRepository.clear();
				this.showRepositoryState({ kind: 'worktreePending' }, undefined);
			} else {
				void this.scmRepository.show(scmSession, () => this.showsScmFor(scmSession), scmFolder, state => this.showRepositoryState(state, scmFolder));
			}
		}
		this.layoutLent();
		this.announceShownView();
	}

	/** Says why Source Control has no repository, in git's own words, with the one action that fixes it. */
	private showRepositoryState(state: AgentScmRepositoryState | { readonly kind: 'worktreePending' }, folder: URI | undefined): void {
		this.body.classList.toggle('repository-pending', state.kind !== 'ready');
		let message = '';
		let action: { label: string; run: () => Promise<unknown> } | undefined;
		switch (state.kind) {
			case 'loading':
				message = localize('voltAgent.filesSidebar.loadingRepository', "Loading repository…");
				break;
			case 'noFolder':
				message = localize('voltAgent.filesSidebar.noFolder', "This chat has no local folder.");
				break;
			case 'worktreePending':
				message = localize('voltAgent.filesSidebar.worktreePending', "This chat runs in a new worktree, created when you send the first message. Its changes show here then.");
				break;
			case 'notRepository':
				message = localize('voltAgent.filesSidebar.notRepository', "This folder is not a Git repository.");
				if (folder?.scheme === Schemas.file) {
					action = { label: localize('voltAgent.filesSidebar.initRepository', "Initialize Repository"), run: () => this.initRepository() };
				}
				break;
			case 'gitFailed':
				message = localize('voltAgent.filesSidebar.gitFailed', "Git could not run: {0}", firstLine(state.detail));
				action = { label: localize('voltAgent.filesSidebar.retry', "Try Again"), run: async () => this.reopenRepository() };
				break;
			case 'folderMissing':
				message = localize('voltAgent.filesSidebar.folderMissing', "This chat's folder is not on disk: {0}", state.path);
				action = { label: localize('voltAgent.filesSidebar.retry', "Try Again"), run: async () => this.reopenRepository() };
				break;
			case 'gitDisabled':
				message = localize('voltAgent.filesSidebar.gitDisabled', "Git is turned off in settings (git.enabled).");
				action = {
					label: localize('voltAgent.filesSidebar.enableGit', "Turn On Git"),
					run: async () => {
						await this.configurationService.updateValue('git.enabled', true, ConfigurationTarget.USER);
						this.reopenRepository();
					},
				};
				break;
			case 'extensionStopped':
				if (state.outdated) {
					message = localize('voltAgent.filesSidebar.appOutdated', "{0} is a Git repository, but VOLT was updated while this window was open, so Git cannot start. Relaunch to use Source Control.", state.repoRoot);
					action = { label: localize('voltAgent.filesSidebar.relaunch', "Relaunch VOLT"), run: () => this.hostService.restart() };
				} else {
					message = localize('voltAgent.filesSidebar.gitStopped', "{0} is a Git repository, but the Git extension is not running.", state.repoRoot);
					action = { label: localize('voltAgent.filesSidebar.restartExtensionHost', "Restart Extension Host"), run: () => this.commandService.executeCommand('workbench.action.restartExtensionHost') };
				}
				break;
			case 'notOpened':
				message = localize('voltAgent.filesSidebar.notOpened', "{0} is a Git repository, but Git did not open it. It may belong to another user or be ignored.", state.repoRoot);
				action = { label: localize('voltAgent.filesSidebar.showGitOutput', "Show Git Output"), run: () => this.commandService.executeCommand('git.showOutput') };
				break;
		}
		this.repositoryMessage.textContent = message;
		this.repositoryAction = action?.run;
		this.initRepositoryButton.classList.toggle('hidden', !action);
		// The Source Control icon leads Initialize Repository only.
		this.initRepositoryButton.classList.toggle('plain', state.kind !== 'notRepository');
		this.initRepositoryButton.lastElementChild!.textContent = action?.label ?? '';
	}

	private async runRepositoryAction(): Promise<void> {
		const action = this.repositoryAction;
		if (!action || this.initRepositoryButton.disabled) {
			return;
		}
		this.initRepositoryButton.disabled = true;
		try {
			await action();
		} catch (error) {
			this.notificationService.error(error);
		} finally {
			this.initRepositoryButton.disabled = false;
		}
	}

	/** Forgets the folder, so sync asks Git to open it again. */
	private reopenRepository(): void {
		this.scmSession = undefined;
		this.sync();
	}

	/** `git init` in the chat's folder, then Source Control opens the new repository. */
	private async initRepository(): Promise<void> {
		const session = this.scmSession;
		const folder = this.scmFolder;
		if (!session || folder?.scheme !== Schemas.file) {
			return;
		}
		const result = await runGit(this.stdio, folder.fsPath, ['init'], INIT_TIMEOUT_MS);
		if (result.exitCode !== 0) {
			this.notificationService.error(result.timedOut
				? localize('voltAgent.initTimedOut', "git init did not finish in time")
				: result.stderr.trim() || localize('voltAgent.initFailed', "git init failed"));
			return;
		}
		if (this.scmSession === session && this.uriIdentityService.extUri.isEqual(this.scmFolder, folder)) {
			this.reopenRepository();
		}
	}

	/**
	 * The view this sidebar shows: the window's pick, but Source Control while the chat's
	 * repository has no `origin` remote and so no pull requests (the pick stays for other chats).
	 */
	private viewFor(state: ISidebarState): AgentFilesSidebarView {
		return state.view === 'pullRequests' && !this.showsPullRequests() ? 'scm' : state.view;
	}

	/** A repository with an `origin`, or a chat that already has pull requests (its chip opens them here). */
	private showsPullRequests(): boolean {
		const folder = this.sessionId ? this.folderOf(this.sessionId) : undefined;
		if (folder?.scheme === 'file' && this.pullRequests?.hasOrigin(folder.fsPath)) {
			return true;
		}
		return !!this.sessionId && !!this.pullRequests?.links(this.sessionId).length;
	}

	private announceShownView(): void {
		const view = this.shown && this.lentView ? `${this.sessionId}/${this.lentView}` : undefined;
		if (view !== this.announcedView) {
			this.announcedView = view;
			shownViewEmitter.fire();
		}
	}

	/** An unsent chat whose project runs new chats in a worktree: the worktree comes with the first message. */
	private awaitsWorktree(sessionId: string): boolean {
		const session = this.runtime.getOrCreateSession(sessionId);
		const meta = this.history.get(sessionId);
		if (meta?.worktreePath || session.worktreePath || (meta?.turnCount ?? 0) > 0 || countUserTurns(session.messages) > 0) {
			return false;
		}
		const projectId = this.sessionContext.bindingFor(sessionId)?.projectId;
		return !!projectId && normalizeAgentRunOn(this.storageService.get(agentRunOnStorageKey(projectId), StorageScope.APPLICATION)) === 'worktree';
	}

	/** Where a chat runs: its worktree, else its project. Matches agentIdeWorkspace.ts. */
	private folderOf(sessionId: string): URI | undefined {
		const meta = this.history.get(sessionId);
		const worktree = meta?.worktreePath ?? this.runtime.getOrCreateSession(sessionId).worktreePath;
		// In a machine window the chat's folder is on the machine: the Explorer reads it over the remote connection.
		const remoteAuthority = this.environmentService.remoteAuthority;
		if (worktree) {
			return toWindowFolder(URI.file(worktree), remoteAuthority);
		}
		return toWindowFolder(this.sessionContext.rootFor(sessionId) ?? (meta?.workspaceFolder ? uriFromStoredRoot(meta.workspaceFolder) : undefined), remoteAuthority);
	}

	/** The project a chat belongs to: its project's folder, even when it runs in a worktree of it. */
	private projectOf(sessionId: string): URI | undefined {
		const meta = this.history.get(sessionId);
		return this.sessionContext.rootFor(sessionId) ?? (meta?.workspaceFolder ? uriFromStoredRoot(meta.workspaceFolder) : undefined);
	}

	/** Related Chats: the agent list, scoped, in place of a lent view. */
	private showChats(): void {
		this.lentView = 'chats';
		this.body.classList.add('chats');
		if (!this.chats && relatedChatsPaneFactory) {
			const title = append(this.chatsHost, $('.volt-agent-files-chats-title'));
			title.textContent = localize('voltAgent.filesSidebar.relatedChats', "Related Chats");
			this.chats = this._register(relatedChatsPaneFactory(this.instantiationService, this.chatsHost));
		}
		this.syncChatsScope();
	}

	/** A plugin's view (`voltViews`, placed in the files sidebar): its webview under its title. */
	private showPluginView(view: `plugin:${string}`): void {
		this.lentView = view;
		this.body.classList.add('plugin');
		const id = view.slice('plugin:'.length);
		if (this.pluginViewId === id || !this.pluginUi) {
			return;
		}
		this.pluginViewId = id;
		this.pluginHost.replaceChildren();
		const title = append(this.pluginHost, $('.volt-agent-files-chats-title'));
		const known = this.pluginUi.view(id);
		this.pluginViewKnown = !!known;
		title.textContent = known?.title ?? id;
		this.pluginView.value = this.pluginUi.mountView(id, append(this.pluginHost, $('.volt-agent-files-plugin-body')), 'filesSidebar');
	}

	/** Related Chats follows the chat on screen to its project. */
	private syncChatsScope(): void {
		if (this.lentView !== 'chats' || !this.chats || !this.sessionId) {
			return;
		}
		const project = this.projectOf(this.sessionId);
		const record = this.sessionContext.bindingFor(this.sessionId);
		const name = (record ? this.sessionContext.getProject(record.projectId)?.displayName : undefined)
			?? (project ? this.labelService.getUriBasenameLabel(project) : '');
		this.chats.setScope(project, name);
	}

	private borrow(view: AgentFilesSidebarView): void {
		const id = VIEWS.find(candidate => candidate.id === view)!.container!;
		const container = this.viewDescriptorService.getViewContainerById(id);
		const location = container ? this.viewDescriptorService.getViewContainerLocation(container) : null;
		const lent = location !== null ? this.paneCompositeService.lendPaneComposite(id, location, this.body) : undefined;
		this.body.classList.toggle('unavailable', !lent);
		this.lentView = view;
		if (!lent) {
			return;
		}
		this.lent.value = lent;
		this.lentPanesCollapsed.value = trackLentPanesCollapsed(this.paneCompositeService, this.viewDescriptorService, id, this.body);
		Event.once(lent.onDidReturn)(() => {
			if (this.lent.value === lent) {
				this.lentPanesCollapsed.clear();
				// Taken back by the workbench (shown in the IDE layout): say where it is.
				this.lent.clear();
				this.body.classList.add('unavailable');
			}
		});
	}

	private giveBack(): void {
		this.explorerScope.clear();
		this.explorerFolder = undefined;
		this.searchScope.clear();
		this.searchFolder = undefined;
		this.body.classList.remove('repository-pending');
		if (this.scmSession) {
			this.scmSession = undefined;
			this.scmFolder = undefined;
			this.scmRepository.clear();
			setAgentChangesSession(undefined);
		}
		this.lentView = undefined;
		this.lentPanesCollapsed.clear();
		this.lent.clear();
		this.body.classList.remove('unavailable', 'chats', 'plugin');
	}

	private layoutLent(): void {
		if (this.size) {
			this.lent.value?.layout(this.size.width, this.size.height);
			if (this.lentView === 'chats') {
				this.chats?.layout();
			}
			if (this.body.classList.contains('resource-filtered')) {
				this.filterTree.layout(Math.max(0, this.size.height - FILTER_BAR_HEIGHT), this.size.width);
			}
		}
	}

	/** Shows the filtered Explorer while a filter is on and the Explorer shows; the lent Explorer stays under it. */
	private renderFilter(): void {
		const filter = this.resources.filter;
		const folder = this.filterFolder;
		const on = !!folder && !!filter;
		this.body.classList.toggle('resource-filtered', on);
		if (!on) {
			return;
		}
		const items = this.resources.get(folder);
		const shown = items ? (filter === 'all' ? items : items.filter(item => item.group === filter)) : [];
		const group = filter === 'all' ? undefined : agentResourceGroup(filter);
		this.filterBarIcon.replaceChildren(createTabIcon(this.filterBarIcon.ownerDocument, group?.icon ?? AGENT_RESOURCE_FILTER_ICON));
		this.filterBarLabel.textContent = group?.label ?? localize('voltAgent.filesSidebar.agentResources', "Agent Resources");
		this.filterBarCount.textContent = items ? String(shown.length) : '';
		this.filterEmpty.textContent = !items
			? localize('voltAgent.filesSidebar.findingResources', "Finding agent resources…")
			: shown.length ? '' : group?.empty ?? localize('voltAgent.filesSidebar.noResources', "No agent resources in this folder");
		this.filterTree.setResources(folder, shown, filter === 'all');
		this.layoutLent();
	}

	/** The filter menu: all files, every agent resource, or one group, with how many files each has. */
	private showFilterMenu(): void {
		const folder = this.sessionId ? this.resources.folderForSession(this.sessionId) : undefined;
		const pick = (filter: AgentResourceFilter | undefined) => this.resources.setFilter(filter);
		const sections = () => {
			const items = folder ? this.resources.get(folder) : undefined;
			const count = (filter: AgentResourceFilter) => items ? String(filter === 'all' ? items.length : items.filter(item => item.group === filter).length) : undefined;
			const current = this.resources.filter;
			return [
				{
					id: 'files',
					items: [{ id: 'files', label: localize('voltAgent.filesSidebar.allFiles', "All Files"), icon: () => createTabIcon(this.filterButton.ownerDocument, EXPLORER_ICON_SHAPES), checked: !current, data: undefined }],
				},
				// Agent Resources is a feature the user can disable: its groups go with it.
				...(this.features.isEnabled('agentResources') ? [{
					id: 'resources',
					title: localize('voltAgent.filesSidebar.agentResources', "Agent Resources"),
					items: [
						{ id: 'all', label: localize('voltAgent.filesSidebar.allAgentResources', "All Agent Resources"), icon: () => createTabIcon(this.filterButton.ownerDocument, AGENT_RESOURCE_FILTER_ICON), badge: count('all'), checked: current === 'all', data: 'all' as AgentResourceFilter },
						...AGENT_RESOURCE_GROUPS.map(group => ({
							id: group.id,
							label: group.label,
							icon: () => createTabIcon(this.filterButton.ownerDocument, group.icon),
							badge: count(group.id),
							checked: current === group.id,
							data: group.id as AgentResourceFilter,
						})),
					],
				}] : []),
			];
		};
		const handle = showVoltMenu<AgentResourceFilter | undefined | 'manage'>(this.contextViewService, {
			anchor: this.filterButton,
			align: 'right',
			gap: 4,
			width: 260,
			ariaLabel: localize('voltAgent.filesSidebar.filterMenu', "Filter Files"),
			// A filter is on: Clear goes back to All Files.
			heading: this.resources.filter ? {
				title: localize('voltAgent.filesSidebar.filterMenu', "Filter Files"),
				action: { label: localize('voltAgent.filesSidebar.clearFilterMenu', "Clear"), run: () => pick(undefined) },
			} : undefined,
			// A function, so refresh() reads the counts again once the scan is in.
			sections: () => sections(),
			footer: [{ id: 'manage', label: localize('voltAgent.filesSidebar.manageResources', "Manage Agent Resources"), icon: Codicon.linkExternal, data: 'manage' }],
			onPick: item => item.data === 'manage'
				? void this.commandService.executeCommand(OPEN_AGENT_RESOURCES_COMMAND_ID, this.resources.filter && this.resources.filter !== 'all' ? agentResourcesSectionFor(this.resources.filter) : 'overview', folder)
				: pick(item.data),
		});
		if (folder && !this.resources.get(folder)) {
			void this.resources.load(folder).then(() => handle.refresh());
		}
	}

	private syncChrome(): void {
		const state = readState(this.storageService);
		const shown = this.viewFor(state);
		this.buttons.get('pullRequests')!.style.display = this.showsPullRequests() ? '' : 'none';
		for (const [view, button] of this.buttons) {
			const active = view === shown;
			button.classList.toggle('active', active);
			button.setAttribute('aria-pressed', String(active));
		}
		// The filter narrows the Explorer only. With Agent Resources disabled it would hold All Files alone.
		const resourcesOn = this.features.isEnabled('agentResources');
		const filter = resourcesOn ? this.resources.filter : undefined;
		this.filterButton.style.display = shown === 'explorer' && resourcesOn ? '' : 'none';
		this.filterButton.classList.toggle('filtered', !!filter);
		const filterLabel = filter
			? localize('voltAgent.filesSidebar.filterOn', "Filter Files: {0}", filter === 'all' ? localize('voltAgent.filesSidebar.agentResources', "Agent Resources") : agentResourceGroup(filter).label)
			: localize('voltAgent.filesSidebar.filter', "Filter Files");
		this.filterButton.setAttribute('aria-label', filterLabel);
		setAgentTooltip(this.filterButton, filterLabel);
		const label = state.open
			? localize('voltAgent.filesSidebar.hide', "Hide Explorer Sidebar")
			: localize('voltAgent.filesSidebar.show', "Show Explorer Sidebar");
		this.toggleButton.setAttribute('aria-label', label);
		this.toggleButton.setAttribute('aria-pressed', String(state.open));
		this.toggleButton.classList.toggle('active', state.open);
		// The sidebar's own header has Hide: the tab row's button only offers Show.
		this.toggleButton.classList.toggle('hidden', state.open);
		setAgentTooltip(this.toggleButton, label);
	}

	private beginResize(event: PointerEvent): void {
		if (event.button !== 0) {
			return;
		}
		event.preventDefault();
		this.sash.setPointerCapture(event.pointerId);
		this.sash.classList.add('active');
		this.element.classList.add('resizing');
		// On the tools area, so its tabs ignore the pointer (agentChangesEditor.css); no :has() needed.
		const area = this.element.parentElement;
		area?.classList.add('files-sidebar-resizing');
		const startX = event.clientX;
		const startWidth = this.element.getBoundingClientRect().width;
		const store = new DisposableStore();
		const move = (e: PointerEvent) => {
			// The left edge moves; the right edge stays at the window's edge.
			AgentFilesSidebar.setWidth(this.storageService, startWidth - (e.clientX - startX), false);
		};
		const end = () => {
			store.dispose();
			this.sash.classList.remove('active');
			this.element.classList.remove('resizing');
			area?.classList.remove('files-sidebar-resizing');
			// Keep what is on screen, so a width past the maximum does not come back later.
			const shown = Math.round(this.element.getBoundingClientRect().width);
			AgentFilesSidebar.setWidth(this.storageService, shown > 0 ? shown : readState(this.storageService).width, true);
		};
		store.add(addDisposableListener(this.sash, 'pointermove', move));
		store.add(addDisposableListener(this.sash, 'pointerup', end));
		store.add(addDisposableListener(this.sash, 'pointercancel', end));
		store.add(addDisposableListener(this.sash, 'lostpointercapture', end));
	}

	override dispose(): void {
		if (shownSidebars.delete(this)) {
			shownEmitter.fire();
		}
		this.giveBack();
		if (this.announcedView) {
			this.announcedView = undefined;
			shownViewEmitter.fire();
		}
		this.toggleButton.remove();
		this.element.remove();
		super.dispose();
	}
}

/** The agents list's width from before the files sidebar narrowed it, to give back when the sidebar closes. */
const LEFT_WIDTH_KEY = 'volt.agent.filesSidebar.leftSidebarWidth';
/** While the files sidebar shows, the agents list keeps this share of its width, and at least LEFT_NARROW_MIN. */
const LEFT_NARROW_RATIO = 0.8;
const LEFT_NARROW_MIN = 220;

/**
 * Makes room for the files sidebar: while one is on screen the agents list on the left is a bit
 * narrower, and it gets its width back when the sidebar closes. (The chat gives up some room too:
 * see the split in agentSurfaceHost.ts.) The width to give back is stored, so it survives a restart
 * with the sidebar open. The list only closes when the window has no room for it: the layout's
 * drawer mode decides that (agentNeedsSidebarDrawer).
 */
class AgentFilesSidebarRoomContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltAgentFilesSidebarRoom';

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		// Sidebars hide and show again while a chat switches; act on where they settle.
		const scheduler = this._register(new RunOnceScheduler(() => this.apply(), 120));
		this._register(shownEmitter.event(() => scheduler.schedule()));
		// The list came back (shown again, or out of drawer mode): it may still owe its width.
		this._register(this.layoutService.onDidChangePartVisibility(() => scheduler.schedule()));
		scheduler.schedule();
	}

	private apply(): void {
		const saved = this.storageService.getNumber(LEFT_WIDTH_KEY, StorageScope.PROFILE);
		// A drawer floats over the window and has a fixed width; only the column is narrowed.
		const column = this.isColumnShowing();
		if (!column) {
			return;
		}
		const size = this.layoutService.getSize(Parts.AUXILIARYBAR_PART);
		if (shownSidebars.size > 0) {
			if (saved !== undefined) {
				return;
			}
			const narrow = Math.max(LEFT_NARROW_MIN, Math.round(size.width * LEFT_NARROW_RATIO));
			if (narrow < size.width) {
				this.storageService.store(LEFT_WIDTH_KEY, size.width, StorageScope.PROFILE, StorageTarget.MACHINE);
				this.layoutService.setSize(Parts.AUXILIARYBAR_PART, { width: narrow, height: size.height });
			}
		} else if (saved !== undefined) {
			this.storageService.remove(LEFT_WIDTH_KEY, StorageScope.PROFILE);
			this.layoutService.setSize(Parts.AUXILIARYBAR_PART, { width: saved, height: size.height });
		}
	}

	private isColumnShowing(): boolean {
		return getLayoutMode(this.layoutService) === 'agent'
			&& this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)
			&& !this.layoutService.mainContainer.classList.contains('volt-agent-drawer-mode');
	}
}

registerWorkbenchContribution2(AgentFilesSidebarRoomContribution.ID, AgentFilesSidebarRoomContribution, WorkbenchPhase.AfterRestored);

const SVG_NS = 'http://www.w3.org/2000/svg';
/** The filtered Explorer's title row ("Skills 4 ×"); agentResources.css. */
const FILTER_BAR_HEIGHT = 28;

function firstLine(text: string): string {
	const line = text.trim().split(/\r?\n/)[0] ?? '';
	return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** A tab's outline icon: thin strokes in currentColor, sized by CSS. */
function createTabIcon(doc: Document, shapes: SvgIconShapes): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const [tag, attributes] of shapes) {
		const shape = doc.createElementNS(SVG_NS, tag);
		for (const [name, value] of Object.entries(attributes)) {
			shape.setAttribute(name, String(value));
		}
		svg.appendChild(shape);
	}
	return svg;
}
