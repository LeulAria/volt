/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IVoltIconService } from '../../voltCustomize/browser/voltIconService.js';
import { IVoltPluginUiService } from '../../voltCustomize/browser/voltPluginUi.js';
import { IVoltSlotService } from '../../voltCustomize/common/voltSlots.js';
import { IPluginSettingsKit, IPluginSettingsServices, renderPluginLayoutPage, renderPluginSettingsPage } from './pluginSettingsPages.js';
import './media/voltSettings.css';
import '../../voltAgent/browser/media/agentEditor.css';
import { $, addDisposableListener, append, Dimension, getWindow, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { getVoltViewport, isVoltCompact } from '../../../../base/browser/ui/voltMobile/voltViewport.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { isMacintosh, isWeb } from '../../../../base/common/platform.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { AWAKE_LID_CLOSED_MODE_SETTING, AWAKE_WHILE_AGENTS_WORK_SETTING, IAwakeState, IVoltAwakeService, readAwakePrefs } from '../../../../platform/voltAwake/common/voltAwake.js';
import { DisablementReason, IUpdateService, State as UpdateState, StateType } from '../../../../platform/update/common/update.js';
import { VOLT_RELEASE_CHANNEL_SETTING } from '../../../../platform/update/common/voltUpdateFeed.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { getInputBoxStyle } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { GroupModelChangeKind, IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { Orientation, Sash } from '../../../../base/browser/ui/sash/sash.js';
import { getLayoutMode, onDidChangeLayoutMode } from '../../../browser/parts/titlebar/layoutModeSwitch.js';
import { settingsTextInputBackground, settingsTextInputBorder, settingsTextInputForeground } from '../../preferences/common/settingsEditorColorRegistry.js';
import { ACCESS_MODE_OPTIONS, accessModeOption } from '../../../services/voltRuntime/common/access/accessModes.js';
import { IPermissionRule } from '../../../services/voltRuntime/common/access/accessTypes.js';
import { VOLT_MODES, VoltMode, modePolicy } from '../../../services/voltRuntime/common/modes.js';
import { IAgentRuntimeService } from '../../../services/voltRuntime/common/runtime.js';
import { IPredictionSettings, IVoltPredictionService } from '../../../services/voltRuntime/common/prediction.js';
import { IWorkbenchThemeService, ThemeSettings } from '../../../services/themes/common/workbenchThemeService.js';
import { AGENT_DEFAULT_MODEL_SETTING, AGENT_NEW_CHAT_DRAFT_SETTING, AGENT_PROMPT_HISTORY_SETTING, AGENT_VOICE_DEFAULT_REALTIME_MODEL, AGENT_VOICE_ENDPOINT_SETTING, AGENT_VOICE_ENGINE_SETTING, AGENT_VOICE_MODEL_SETTING, AGENT_VOICE_REALTIME_MODEL_SETTING, AGENT_VOICE_REALTIME_MODELS, AgentVoiceEngine } from '../../voltAgent/common/agentComposerSettings.js';
import { AGENT_READ_ALOUD_SPEED_SETTING, AGENT_READ_ALOUD_SPEEDS, AGENT_READ_ALOUD_VOICE_SETTING, clampReadAloudSpeed, READ_ALOUD_SYSTEM_VOICE } from '../../voltAgent/common/agentReadAloud.js';
import { agentReadAloud, canReadAloud, localVoiceDescription, localVoiceModelLabel, readAloudVoices } from '../../voltAgent/browser/chat/agentReadAloud.js';
import { DEFAULT_LOCAL_VOICES, ILocalVoiceState, IVoltLocalVoiceService, LOCAL_VOICE_MODEL_IDS, LOCAL_VOICES, localVoice, LocalVoiceModelId, pickLocalVoice, readyLocalVoiceModels } from '../../../../platform/voltLocalVoice/common/voltLocalVoice.js';
import { AGENT_AUTO_RESUME_AFTER_LIMIT_SETTING, AGENT_COMPACT_OLD_THREADS_SETTING, AGENT_KEEP_WORKING_SETTING, AGENT_RESUME_AFTER_RESTART_SETTING } from '../../voltAgent/common/agentWorkflowSettings.js';
import { AGENT_HOME_AUTO_SETTLE_DAYS_SETTING, AGENT_HOME_WORKING_SECTION_SETTING } from '../../voltAgent/common/agentHomeSettings.js';
import '../../voltAgent/common/agentAwakeSettings.js';

/** Settings on the Appearance page whose controls redraw when they change. */
const APPEARANCE_PAGE_SETTINGS = [ThemeSettings.DETECT_COLOR_SCHEME, ThemeSettings.PREFERRED_DARK_THEME, ThemeSettings.PREFERRED_LIGHT_THEME, ThemeSettings.FILE_ICON_THEME, 'editor.fontSize', 'editor.fontFamily', 'window.zoomLevel'];
/** Settings on the Composer page whose rows redraw when they change. */
const COMPOSER_PAGE_SETTINGS = [AGENT_PROMPT_HISTORY_SETTING, AGENT_NEW_CHAT_DRAFT_SETTING, AGENT_KEEP_WORKING_SETTING, AGENT_RESUME_AFTER_RESTART_SETTING, AGENT_AUTO_RESUME_AFTER_LIMIT_SETTING, AGENT_COMPACT_OLD_THREADS_SETTING, AGENT_HOME_WORKING_SECTION_SETTING, AGENT_HOME_AUTO_SETTLE_DAYS_SETTING];
import { AgentModelPicker, type IModelOption, type IProviderGroup } from '../../voltAgent/browser/picker/agentModelPicker.js';
import { onDidChangeSettingsPhoneHeader, settingsPhoneHeader } from './settingsPhoneHeader.js';
import { SETTINGS_PHONE_DETAIL_PAGE, SETTINGS_PHONE_SECTION_PAGE, SettingsPhoneStack } from './settingsPhoneStack.js';
import { appendSettingsBlock, SettingsStickyHeads } from './settingsStickyHeads.js';
import { openVoltSettingsEditor, VoltSettingsEditorInput } from './voltSettingsEditorInput.js';
import { renderProjectsSection, renderStorageSection } from '../../voltSetup/browser/settingsSections.js';
import { clampWorktreeMaxCount, clampWorktreeMaxSizeGB, WORKTREE_MAX_COUNT_SETTING, WORKTREE_MAX_SIZE_GB_SETTING } from '../../voltSetup/common/worktreeLimits.js';
import { setAgentTooltip } from '../../voltAgent/browser/chrome/agentTooltip.js';
import { AppearancePage, ISettingsPageKit } from './appearancePage.js';
import { GitPage, IGitPageKit } from './gitPage.js';
import { IntegrationsPage } from './integrationsPage.js';
import { CloudMachinesPage } from './cloudMachinesPage.js';
import { IAgentCloudMachinesService } from '../../voltAgent/browser/cloud/agentCloudMachines.js';
import { CustomizeVoltPage } from './customizeVoltPage.js';
import { CanvasScratchPage } from './canvasScratchPage.js';
import { ProvidersPage } from './providersPage.js';
import { ConnectedAgentsPage } from './connectedAgentsPage.js';
import { OrchestrationPage } from './orchestrationPage.js';
import { ISandboxWorkloadsKit, SandboxWorkloadsSection } from '../../voltSecurity/browser/sandboxWorkloadsSection.js';
import { AccessPageSection } from '../../voltSecurity/browser/accessPage.js';
import { PermissionsSummarySection } from '../../voltSecurity/browser/permissionsSummary.js';
import { IDevicesPage, IDevicesPageHost, IVoltRemoteDevicesModule, REMOTE_DEVICES_FEATURE_ID, VoltConnectionKind } from '../../voltRemoteDevices/common/voltRemoteDevices.js';
import { createSettingsIcon } from './settingsIcons.js';
import { USAGE_FEATURE_ID, USAGE_SECTION_ID } from '../../voltUsage/common/voltUsage.js';
import { IVoltCrumb, IVoltCrumbChoice, IVoltCrumbSource, VoltBreadcrumbs } from '../../voltAgent/browser/chrome/voltBreadcrumbs.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { agentPageCrumb } from '../../voltAgent/browser/chrome/voltPageCrumbs.js';
import { createAccessIcon } from '../../voltAgent/browser/chrome/accessIcons.js';
import { createVoltDropdown, IVoltDropdownOption } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';
import { createAgentHeaderSeparatorIcon } from '../../voltAgent/browser/chrome/agentTitlebarHeader.js';
import { AgentFooterAction, appendAgentFooterActions } from '../../voltAgent/browser/home/agentHomeFooterActions.js';
import { AUTOMATIONS_FEATURE_ID, IVoltAutomationsModule } from '../../voltAutomations/common/voltAutomations.js';
import { IVoltEmbeddedEditorPage, IVoltFeatureModule, IVoltFeatureModuleService, IVoltFeatureSettingsPage, IVoltSettingsPageKit } from '../../voltCustomize/browser/voltFeatureModules.js';
import { ISkillsEmbeddedHost, ISkillsEmbeddedPage, ISkillsListState, IVoltSkillsModule, SKILLS_FEATURE_ID } from '../../voltSkills/common/voltSkills.js';
import { createHomeAutomationsIcon } from '../../voltAgent/browser/home/agentHomeIcons.js';
import { IVoltFeatureService } from '../../voltCustomize/common/voltFeatures.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { Settings2EditorModel } from '../../../services/preferences/common/preferencesModels.js';
import { buildSettingsCatalog, extensionGroupId, EXTENSIONS_CATEGORY, ISettingsCatalogCategory, searchWords, settingMatches } from './settingsCatalog.js';
import { attachPaneSash, IInspectorPageLink, SettingsInspectorPage } from './settingsInspectorPage.js';
import { ISettingsNavNode, SettingsNav } from './settingsNav.js';
import { SettingsThemeList } from './settingsThemeList.js';

/** The Tab page's on/off settings. */
type TabToggle = 'enabled' | 'partialAccepts' | 'inComments' | 'whitespaceOnly' | 'autoImport' | 'autoImportPython';

/** Volt's own pages, then every registered setting by category (`cat:`), Extensions included. */
type SettingsSection = 'general' | 'appearance' | 'customizeVolt' | 'usage' | 'providers' | 'modes' | 'composer' | 'tab' | 'voice' | 'codeIntelligence' | 'canvas' | 'beta' | 'security' | 'access' | 'connected' | 'devices' | 'cloud' | 'orchestration' | 'projects' | 'git' | 'integrations' | 'worktrees' | 'storage' | 'customize' | 'automations' | 'pluginLayout' | CatalogSection | PluginSection;
type CatalogSection = `cat:${string}`;
/** A plugin's page (`voltSettingsPages`, or its settings when it has none): `plugin:<extension id>/<page id>`. */
type PluginSection = `plugin:${string}`;

function isPluginSection(section: string): section is PluginSection {
	return section.startsWith('plugin:');
}

function isCatalogSection(section: string): section is CatalogSection {
	return section.startsWith('cat:');
}

/** Icons for the VS Code settings categories in the nav; extensions get none. */
const CATALOG_ICONS: Record<string, ThemeIcon> = {
	'cat:commonlyUsed': Codicon.star,
	'cat:volt': Codicon.zap,
	'cat:editor': Codicon.code,
	'cat:workbench': Codicon.layout,
	'cat:window': Codicon.window,
	'cat:chat': Codicon.commentDiscussion,
	'cat:features': Codicon.symbolMisc,
	'cat:application': Codicon.vm,
	'cat:security': Codicon.lock,
	'cat:extensions': Codicon.extensions,
	'cat:other': Codicon.ellipsis,
};

/** The nav, in groups separated by a gap. Icons come from settingsIcons.ts; the codicon is the fallback. */
const SECTIONS: { id: SettingsSection; label: string; icon: ThemeIcon; group: number }[] = [
	{ id: 'general', label: localize('voltSettings.general', "General"), icon: Codicon.settingsGear, group: 0 },
	{ id: 'usage', label: localize('voltSettings.usage', "Usage"), icon: Codicon.graph, group: 0 },
	{ id: 'providers', label: localize('voltSettings.providers', "Providers & Models"), icon: Codicon.plug, group: 0 },
	{ id: 'appearance', label: localize('voltSettings.appearance', "Appearance"), icon: Codicon.symbolColor, group: 0 },
	{ id: 'customizeVolt', label: localize('voltSettings.customizeVolt', "Customize Volt"), icon: Codicon.layout, group: 0 },
	{ id: 'modes', label: localize('voltSettings.modes', "Modes"), icon: Codicon.sparkle, group: 1 },
	{ id: 'composer', label: localize('voltSettings.composer', "Composer"), icon: Codicon.commentDiscussion, group: 1 },
	{ id: 'tab', label: localize('voltSettings.tab', "Tab & Prediction"), icon: Codicon.keyboard, group: 1 },
	{ id: 'voice', label: localize('voltSettings.voice', "Voice"), icon: Codicon.mic, group: 1 },
	{ id: 'codeIntelligence', label: localize('voltSettings.codeIntelligence', "Code Intelligence"), icon: Codicon.database, group: 1 },
	{ id: 'canvas', label: localize('voltSettings.canvasScratch', "Canvas & Scratch"), icon: Codicon.symbolColor, group: 1 },
	{ id: 'beta', label: localize('voltSettings.betaPage', "Beta"), icon: Codicon.beaker, group: 1 },
	{ id: 'security', label: localize('voltSettings.security', "Security"), icon: Codicon.shield, group: 2 },
	{ id: 'access', label: localize('voltSettings.access', "Access"), icon: Codicon.key, group: 2 },
	{ id: 'connected', label: localize('voltSettings.connectedAgents', "Connected agents"), icon: Codicon.link, group: 2 },
	{ id: 'devices', label: localize('voltSettings.devices', "Devices"), icon: Codicon.deviceMobile, group: 2 },
	{ id: 'cloud', label: localize('voltSettings.cloudMachines', "Cloud Machines"), icon: Codicon.cloud, group: 2 },
	{ id: 'orchestration', label: localize('voltSettings.orchestration', "Orchestration"), icon: Codicon.organization, group: 2 },
	{ id: 'projects', label: localize('voltSettings.projects', "Projects"), icon: Codicon.repo, group: 2 },
	{ id: 'git', label: localize('voltSettings.git', "Git & PRs"), icon: Codicon.gitPullRequest, group: 2 },
	{ id: 'integrations', label: localize('voltSettings.integrations', "Integrations"), icon: Codicon.plug, group: 2 },
	{ id: 'worktrees', label: localize('voltSettings.worktrees', "Worktrees"), icon: Codicon.repoForked, group: 2 },
	{ id: 'storage', label: localize('voltSettings.storage', "Storage"), icon: Codicon.database, group: 2 },
];

/** Pages that sit in the nav above Volt, not inside Volt's list. */
const NAV_ABOVE_VOLT = new Set<string>(['providers', 'appearance', 'customizeVolt']);

/** Volt's own pages (Modes … Storage), listed in Volt's list rather than the nav. */
function isVoltPage(section: string): boolean {
	return SECTIONS.some(entry => entry.id === section && entry.group > 0);
}

/** The nav row lit for a section: Volt for Volt's pages. */
function navSection(section: string): string {
	return isVoltPage(section) ? 'cat:volt' : section;
}

/** A phone's pages over the list of sections (settingsPhoneStack.ts): the section, then what a row of its list opens. */
const PHONE_SECTION_PAGE = SETTINGS_PHONE_SECTION_PAGE;
const PHONE_SUB_PAGE = SETTINGS_PHONE_DETAIL_PAGE;

/** Bounds for dragging the nav's edge. */
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 480;

/** Pages that were folded into others; links to them still land somewhere sensible. */
const SECTION_ALIASES: Record<string, SettingsSection> = {
	common: 'providers',
	models: 'providers',
	agents: 'providers',
	acp: 'providers',
	theme: 'appearance',
	pullRequests: 'git',
	trackers: 'integrations',
	tickets: 'integrations',
	scratch: 'canvas',
	canvasScratch: 'canvas',
};

const MODE_COPY: Record<VoltMode, { title: string; body: string }> = {
	agent: {
		title: localize('voltSettings.mode.agent', "Agent"),
		body: localize('voltSettings.mode.agent.desc', "Writes files, runs terminal commands, and uses MCP. Pick the model in the agent composer."),
	},
	plan: {
		title: localize('voltSettings.mode.plan', "Plan"),
		body: localize('voltSettings.mode.plan.desc', "Read-only reasoning. No file writes or terminal. Choose the model from the composer."),
	},
	ask: {
		title: localize('voltSettings.mode.ask', "Ask"),
		body: localize('voltSettings.mode.ask.desc', "Fast Q&A. No writes, terminal, or MCP. Choose the model from the composer."),
	},
	debug: {
		title: localize('voltSettings.mode.debug', "Debug"),
		body: localize('voltSettings.mode.debug.desc', "Reasoning with writes and terminal for diagnosing failures."),
	},
	multitask: {
		title: localize('voltSettings.mode.multitask', "Multitask"),
		body: localize('voltSettings.mode.multitask.desc', "Balanced routing for parallel work. Writes and terminal are allowed."),
	},
};


export class VoltSettingsEditor extends EditorPane implements IVoltCrumbSource {

	static readonly ID = VoltSettingsEditorInput.EditorID;

	private readonly _onDidChangeCrumbs = this._register(new Emitter<void>());
	readonly onDidChangeCrumbs = this._onDidChangeCrumbs.event;

	private container!: HTMLElement;
	private content!: HTMLElement;
	/** Where the page being rendered appends: the body of its last titled block. */
	private block: HTMLElement | undefined;
	/** Bumped on every render, so a late async result never lands on a newer page. */
	private renderGeneration = 0;
	/**
	 * Set while a model picker menu is open. Its picks change the catalog, and a re-render then
	 * would remove the button the menu hangs from, so the page waits for the menu to close.
	 */
	private pickerOpen = false;
	private renderDeferred = false;
	private contentScroll!: DomScrollableElement;
	private stickyHeads!: SettingsStickyHeads;
	private nav!: SettingsNav;
	/** The list pane some pages put beside their content (Appearance's themes, the providers). */
	private side!: HTMLElement;
	private search = '';
	private section: SettingsSection = 'general';
	/** The page on screen; re-rendering the same page keeps its scroll position. */
	private renderedSection: SettingsSection | undefined;
	private providers!: ProvidersPage;
	private appearance!: AppearancePage;
	private connectedAgents!: ConnectedAgentsPage;
	/** Devices is the Remote devices module's page: made when the module loads, dropped when it unloads. */
	private devices: IDevicesPage | undefined;
	private devicesHost!: IDevicesPageHost;
	/** Cloud Machines, made on first visit; it keeps the last setup and machines between visits. Desktop only. */
	private cloudPage: CloudMachinesPage | undefined;
	private cloudAvailable: boolean | undefined;
	/** Add Device asked for before the module loaded. */
	private devicesPendingAdd: { readonly kind?: VoltConnectionKind } | undefined;
	/** Made on first visit and kept, so its data and range survive leaving the page; dropped when its module unloads. */
	private readonly usage = this._register(new MutableDisposable<IVoltFeatureSettingsPage>());
	/**
	 * Skills & Plugins: the agent's Customize page, hosted in place of the settings pages so the
	 * nav stays. Made on first visit and kept, like Usage.
	 */
	private customizeHost!: HTMLElement;
	private customizePage!: VoltSettingsModulePage<IVoltSkillsModule, ISkillsEmbeddedPage>;
	/** Automations: the agent's Automations page, hosted here like Skills & Plugins. */
	private automationsHost!: HTMLElement;
	private automationsPage!: VoltSettingsModulePage<IVoltAutomationsModule>;
	/** Every registered setting by category: VS Code's settings editor model, sorted for the nav. */
	private catalogModel: Settings2EditorModel | undefined;
	private catalog: ISettingsCatalogCategory[] = [];
	/** The list and inspector for a catalog category; made on first visit and kept. */
	private inspector: SettingsInspectorPage | undefined;
	/** A subsection to pick on the next render (an extension, from an `ext:` link). */
	private pendingGroup: string | undefined;
	/**
	 * Volt's pages that are on, as links at the top of Volt's list; one array until a feature turns
	 * on or off, so the list can tell nothing changed.
	 */
	private voltPages: readonly IInspectorPageLink[];
	/** Appearance's color themes; kept across renders so arrowing through them keeps focus. */
	private themeList: SettingsThemeList | undefined;
	private body!: HTMLElement;
	private sidebar!: HTMLElement;
	private crumb!: HTMLElement;
	private footerActions!: Record<AgentFooterAction, HTMLButtonElement>;
	private sidebarSash!: Sash;
	/** The nav's width when there is no agent sidebar to follow (IDE layout). */
	private ownSidebarWidth: number | undefined;
	/** Settings is on screen over the agent layout. */
	private settingsShownInAgent = false;
	/** Settings showed the hidden left sidebar, so closing Settings hides it again. */
	private revealedAgentSidebar = false;
	private readonly renderStore = this._register(new DisposableStore());
	private readonly scrollSync = this._register(new MutableDisposable());
	/**
	 * A phone's pages over the list of sections: the section's page, then what a row of that page's own
	 * list opens (an extension's settings, a provider, one of Volt's pages). The top bar's Back and the
	 * system's pop it (settingsPhoneStack.ts).
	 */
	private phoneStack!: SettingsPhoneStack;
	private phoneTitle!: HTMLElement;
	private phoneBack!: HTMLButtonElement;
	/** Lid-Closed Mode lives in the main process; absent in the web build. */
	private readonly awake: IVoltAwakeService | undefined;
	private awakeState: IAwakeState | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltPredictionService private readonly prediction: IVoltPredictionService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkbenchThemeService private readonly workbenchThemeService: IWorkbenchThemeService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
		@ILogService private readonly logService: ILogService,
		@IVoltFeatureService private readonly features: IVoltFeatureService,
		@IVoltFeatureModuleService private readonly modules: IVoltFeatureModuleService,
		@IVoltLocalVoiceService private readonly localVoices: IVoltLocalVoiceService,
	) {
		super(VoltSettingsEditor.ID, group, telemetryService, themeService, storageService);
		this.voltPages = this.voltPageLinks();
		// A module that unloads takes its page with it; one loaded again draws a fresh one.
		this._register(this.modules.onDidChange(feature => {
			if (feature === USAGE_FEATURE_ID && !this.modules.isActive(feature)) {
				this.usage.clear();
			}
		}));
		// A feature turned on or off adds or takes away its pages; a page on screen that went away
		// gives way to General.
		this._register(this.features.onDidChange(() => {
			this.voltPages = this.voltPageLinks();
			if (!this.container) {
				return;
			}
			this.renderNav();
			if (!this.sectionOn(this.section)) {
				this.setSection('general');
			} else if (isVoltPage(this.section)) {
				// Volt's list beside the page links the pages that are on.
				this.renderContent();
			}
		}));
		// Settings is a tab of its group: it shows over the window only while it is that group's active
		// tab in the agent layout, and moves back into its group when the layout or the active tab changes.
		this._register(group.onDidModelChange(event => {
			if (event.kind === GroupModelChangeKind.EDITOR_ACTIVE) {
				this.syncPresentation();
			}
		}));
		this._register(onDidChangeLayoutMode(() => this.syncPresentation()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (this.section === 'composer' && COMPOSER_PAGE_SETTINGS.some(key => e.affectsConfiguration(key))) {
				this.renderContent();
			}
		}));
		this._register(this.runtime.onDidChangeCatalog(() => this.renderContent()));
		this._register(this.runtime.onDidChangeProfiles(() => this.renderContent()));
		this._register(this.runtime.onDidChangeProviderStatus(() => this.renderContent()));
		this._register(this.runtime.onDidChangeAccess(() => this.renderContent()));
		this._register(this.workbenchThemeService.onDidColorThemeChange(() => {
			if (this.section === 'appearance') {
				this.renderContent();
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if ((this.section === 'appearance' && APPEARANCE_PAGE_SETTINGS.some(key => e.affectsConfiguration(key)))
				|| (this.section === 'general' && (e.affectsConfiguration(AGENT_DEFAULT_MODEL_SETTING) || e.affectsConfiguration('volt.awake')))) {
				this.renderContent();
			}
		}));
		this.awake = this.instantiationService.invokeFunction(accessor => {
			try {
				return accessor.get(IVoltAwakeService);
			} catch {
				return undefined;
			}
		});
		if (this.awake) {
			const shown = (state: IAwakeState | undefined) => JSON.stringify(state && [state.lid, state.tier, state.blockedBy, state.lastError]);
			const update = (state: IAwakeState) => {
				const changed = shown(state) !== shown(this.awakeState);
				this.awakeState = state;
				if (changed && this.section === 'general') {
					this.renderContent();
				}
			};
			this._register(this.awake.onDidChange(update));
			void this.awake.getState().then(update, () => undefined);
		}
	}

	protected override createEditor(parent: HTMLElement): void {
		this.container = append(parent, $('.volt-settings'));
		this._register(toDisposable(() => {
			this.container.remove();
			this.syncSettingsOpen();
		}));

		const sidebar = this.sidebar = append(this.container, $('.volt-settings-sidebar'));
		const commandService = this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService));

		// Back to the chat, above the search. Only the agent layout's overlay shows it; a Settings tab closes like any tab.
		const head = append(sidebar, $('.volt-settings-sidebar-head'));
		const back = append(head, $('button.volt-settings-back')) as HTMLButtonElement;
		append(head, $('h1.volt-settings-phone-title')).textContent = localize('voltSettings.title', "Settings");
		back.type = 'button';
		back.appendChild(renderIcon(Codicon.arrowLeft));
		append(back, $('span')).textContent = localize('voltSettings.back', "Back");
		back.setAttribute('aria-label', localize('voltSettings.backToChat', "Close settings"));
		this._register(addDisposableListener(back, 'click', () => void this.close()));

		const searchHost = append(sidebar, $('.volt-settings-search'));
		append(searchHost, $('span.volt-settings-search-icon')).appendChild(createSettingsIcon('search') ?? renderIcon(Codicon.search));
		const search = this._register(new InputBox(searchHost, this.contextViewService, {
			placeholder: localize('voltSettings.search', "Search Settings"),
			ariaLabel: localize('voltSettings.search', "Search Settings"),
			inputBoxStyles: this.inputBoxStyles(),
		}));
		this._register(search.onDidChange(value => {
			this.search = value;
			this.renderNav();
			this.renderContent();
		}));

		// Volt's pages, then every setting VS Code and the extensions register, in one tree.
		this.nav = this._register(this.instantiationService.createInstance(SettingsNav, sidebar));
		this._register(this.nav.onDidOpen(id => {
			this.showSection(id);
			this.setPhoneDetail(true);
		}));
		this.loadCatalog();
		this._register(onDidChangeSettingsPhoneHeader(() => this.renderNav()));
		const viewport = getVoltViewport();
		if (viewport) {
			// A foldable opening or closing, or a window resized across a phone's width.
			let phone = isVoltCompact();
			this._register(viewport.onDidChange(() => {
				if (phone !== isVoltCompact()) {
					phone = !phone;
					this.renderNav();
					// List then detail is a phone's; a wider window shows both panes again.
					const detail = this.container.classList.contains('volt-settings-detail');
					this.phoneStack.reset();
					this.setPhoneDetail(detail);
					this.inspector?.relayout();
					this.renderContent();
				}
			}));
		}
		// Plugins coming and going change the nav's Plugins list and their pages.
		const pluginUi = this.pluginUi();
		if (pluginUi) {
			// Not the page itself: a chip's text changing (vscode.volt.ui.update) would redraw it under the user's typing.
			this._register(pluginUi.onDidChange(() => this.renderNav()));
		}

		// The agent list's footer row, so Usage, Automations and Customize are a click away here too.
		const footer = append(sidebar, $('.volt-settings-footer'));
		this.footerActions = appendAgentFooterActions(footer, commandService, this._store, this.instantiationService);
		// Customize opens Skills & Plugins here instead of leaving Settings. A capture listener runs
		// before the footer's own click handler on the button, and stops it.
		for (const action of ['customize', 'automations'] as const) {
			this._register(addDisposableListener(this.footerActions[action], 'click', e => {
				e.preventDefault();
				e.stopImmediatePropagation();
				this.footerActions[action].blur();
				this.setSection(action);
				this.setPhoneDetail(true);
			}, true));
		}

		// Where the page is, as the title bar puts it over a chat ("Settings / Usage"); the overlay covers that bar.
		const main = append(this.container, $('.volt-settings-main'));
		const topbar = append(main, $('.volt-settings-topbar'));
		// A phone shows the list or a page: Back, then the page's name (voltMobileWorkbench.css shows both
		// there only). Back returns to what the page was opened from: a page's own list, then the sections.
		const detailBack = this.phoneBack = append(topbar, $('button.volt-settings-detail-back.volt-touch-icon')) as HTMLButtonElement;
		detailBack.type = 'button';
		detailBack.appendChild(renderIcon(Codicon.chevronLeft));
		this.phoneTitle = append(topbar, $('h2.volt-settings-phone-page-title'));
		this.phoneStack = this._register(new SettingsPhoneStack({
			// Between the sections and a page the whole page column slides; inside a page, what is under its header.
			surface: change => Math.min(change.depth, change.previousDepth) === 0 ? (change.depth === 0 ? this.sidebar : main) : this.body,
		}));
		this._register(this.phoneStack.onDidChange(() => this.syncPhoneHeader()));
		this._register(addDisposableListener(detailBack, 'click', () => {
			if (!this.phoneStack.back()) {
				this.setPhoneDetail(false);
			}
		}));
		this.syncPhoneHeader();
		// The overlay covers the title bar, so it draws the same breadcrumbs (Settings > section, each with its picker).
		const root = append(topbar, $('span.volt-settings-crumb.root'));
		root.textContent = localize('voltSettings.title', "Settings");
		const sep = append(topbar, $('span.volt-settings-crumb-sep'));
		createAgentHeaderSeparatorIcon(sep);
		this.crumb = append(topbar, $('span.volt-settings-crumb'));
		root.hidden = sep.hidden = this.crumb.hidden = true;
		const crumbs = this._register(this.instantiationService.createInstance(VoltBreadcrumbs, topbar));
		const paintCrumbs = () => crumbs.setCrumbs(this.voltCrumbs());
		this._register(this.onDidChangeCrumbs(paintCrumbs));
		paintCrumbs();
		// Under the top bar: a list pane on some pages, then the page (or the hosted Customize page,
		// or a settings category's list and inspector).
		this.body = append(main, $('.volt-settings-body'));
		this.side = append(this.body, $('.volt-settings-side'));
		this._register(attachPaneSash(this.body, this.side, 'side', 200));

		const scroll = $('.volt-settings-content');
		this.content = append(scroll, $('.volt-settings-content-inner'));
		this.contentScroll = this._register(new DomScrollableElement(scroll, {
			className: 'volt-settings-content-scroll',
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			useShadows: false,
		}));
		append(this.body, this.contentScroll.getDomNode());
		this.customizeHost = append(this.body, $('.volt-settings-customize'));
		const customizeResize = new (getWindow(parent).ResizeObserver)(() => this.layoutCustomize());
		customizeResize.observe(this.customizeHost);
		this.automationsHost = append(this.body, $('.volt-settings-automations'));
		customizeResize.observe(this.automationsHost);
		// Both pages are feature modules' (Skills & Plugins, Automations): they load with the module on first visit.
		const modules = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureModuleService));
		// A skill opened from the page in the agent layout closes Settings; its editor's Back to Skills
		// opens Settings again on the list as it was.
		const [editorService, editorGroupsService] = this.instantiationService.invokeFunction(accessor => [accessor.get(IEditorService), accessor.get(IEditorGroupsService)] as const);
		const skillsHost: ISkillsEmbeddedHost = {
			returnToSkillList: async state => {
				const settings = await openVoltSettingsEditor(editorService, editorGroupsService);
				if (!(settings instanceof VoltSettingsEditor) || !await settings.restoreSkillList(state)) {
					throw new Error(localize('voltSettings.skillsUnavailable', "Couldn't return to Skills in Settings."));
				}
			},
		};
		this.customizePage = this._register(new VoltSettingsModulePage<IVoltSkillsModule, ISkillsEmbeddedPage>(modules, this.logService, SKILLS_FEATURE_ID, this.customizeHost,
			module => module.createEmbeddedPage(this.customizeHost, this.group, skillsHost), () => this.isVisible() && this.section === 'customize'));
		this.automationsPage = this._register(new VoltSettingsModulePage<IVoltAutomationsModule>(modules, this.logService, AUTOMATIONS_FEATURE_ID, this.automationsHost,
			module => module.createEmbeddedPage(this.automationsHost, this.group), () => this.isVisible() && this.section === 'automations'));
		this._register(toDisposable(() => customizeResize.disconnect()));
		this.createSidebarSash();
		this._register(this.layoutService.onDidLayoutMainContainer(() => this.syncSidebarWidth()));
		this.stickyHeads = this._register(new SettingsStickyHeads(scroll, this.content));
		this._register(this.contentScroll.onScroll(() => this.stickyHeads.sync()));
		// Storage sizes, projects and detected agents land after the page renders; without this the
		// scrollbar keeps the height of the first, empty page and the rest cannot be reached.
		const resize = new (getWindow(parent).ResizeObserver)(() => this.contentScroll.scanDomNode());
		resize.observe(this.content);
		this._register(toDisposable(() => resize.disconnect()));
		this.providers = new ProvidersPage(this.instantiationService, {
			target: () => this.target,
			store: this.renderStore,
			search: () => this.search,
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === 'providers',
			scrollToTop: () => { this.renderedSection = undefined; },
			phone: {
				isOpen: id => this.phoneStack.has(id),
				open: (id, title, onLeave) => this.openPhoneSub(title, id, onLeave),
				close: id => {
					this.phoneStack.drop(id);
					this.syncPhoneSub();
				},
			},
			revealWorkbench: () => {
				if (this.container.classList.contains('volt-settings-overlay')) {
					void this.close();
				}
			},
			switch: (parent, on, label, onClick) => this.switch(parent, on, label, onClick),
			inputBoxStyles: () => this.inputBoxStyles(),
		});
		this._register(toDisposable(() => this.providers.dispose()));
		this.appearance = new AppearancePage(this.instantiationService, this.renderStore);
		this.connectedAgents = new ConnectedAgentsPage(this.instantiationService, {
			store: this.renderStore,
			target: () => this.target,
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, render) => this.settingRow(parent, title, desc, render),
			empty: text => this.empty(text),
			switch: (parent, on, label, onClick) => this.switch(parent, on, label, onClick),
			inputBoxStyles: () => this.inputBoxStyles(),
			rerender: () => this.renderContent(),
		});
		this.devicesHost = {
			store: this.renderStore,
			target: () => this.target,
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, render) => this.settingRow(parent, title, desc, render),
			empty: text => this.empty(text),
			rerender: () => this.renderContent(),
		};
		this._register(this.connectedAgents.onDidChange(() => {
			if (this.section === 'connected') {
				this.renderContent();
			}
		}));
		this.syncCrumb();
		this.renderContent();
	}

	private voltPageLinks(): readonly IInspectorPageLink[] {
		return SECTIONS.filter(section => section.group > 0 && this.sectionOn(section.id)).map(section => ({
			id: section.id,
			label: section.label,
			icon: () => createSettingsIcon(section.id) ?? renderIcon(section.icon),
		}));
	}

	private async close(): Promise<boolean> {
		const input = this.input;
		return input && this.group.activeEditor === input ? this.group.closeEditor(input) : false;
	}

	protected override setEditorVisible(): void {
		this.syncPresentation();
	}

	private syncPresentation(): void {
		const editorContainer = this.getContainer();
		if (!this.container || !editorContainer) {
			return;
		}
		// The editor group owns the pane. The agent layout (and a phone, whose Settings is always a
		// page over the window) presents its content over the workbench while it is the active tab.
		const visible = this.isVisible() && this.input !== undefined && this.group.activeEditor === this.input;
		const overlay = visible && (getLayoutMode(this.layoutService) === 'agent' || isVoltCompact());
		const parent = overlay ? this.layoutService.mainContainer : editorContainer;
		this.container.classList.toggle('volt-settings-overlay', overlay);
		if (this.container.parentElement !== parent) {
			parent.appendChild(this.container);
		}
		this.syncAgentSidebar(overlay && getLayoutMode(this.layoutService) === 'agent' && !isVoltCompact());
		this.syncSettingsOpen();
		this.usage.value?.setVisible(visible && this.section === 'usage');
		if (!visible) {
			this.customizePage?.hide();
			this.automationsPage?.hide();
			this.setPhoneDetail(false);
			return;
		}
		this.syncSidebarWidth();
		if (this.section === 'customize') {
			this.showCustomize();
		} else if (this.section === 'automations') {
			this.showAutomations();
		}
		this.scheduleScrollSync();
	}

	/**
	 * Settings in the agent layout sits beside the left sidebar (its icons and the nav share its
	 * width). Hidden when Settings opens, the sidebar shows for it; closing Settings hides it again
	 * (already hidden by the user meanwhile, it stays so).
	 */
	private syncAgentSidebar(shown: boolean): void {
		if (shown === this.settingsShownInAgent) {
			return;
		}
		this.settingsShownInAgent = shown;
		if (shown) {
			if (!this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this.revealedAgentSidebar = true;
				this.layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
			}
			return;
		}
		if (this.revealedAgentSidebar) {
			this.revealedAgentSidebar = false;
			if (getLayoutMode(this.layoutService) === 'agent' && this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
		}
	}

	/**
	 * `volt-settings-open` on the window hides what lies under an overlay (voltSettings.css) and tells
	 * the phone's navigation that Settings covers the screen. It follows whether any Settings overlay
	 * is in the window, so a pane that leaves never clears another's.
	 */
	private syncSettingsOpen(): void {
		const main = this.layoutService.mainContainer;
		const open = !!main.querySelector(':scope > .volt-settings.volt-settings-overlay');
		main.classList.toggle('volt-settings-open', open);
		if (!open) {
			main.classList.remove('volt-settings-beside-activity');
		}
	}

	/**
	 * In the agent layout the left sidebar is the auxiliary bar. The nav takes its width, and
	 * dragging the nav's edge resizes that sidebar too, so both always match.
	 */
	private agentSidebarWidth(): number | undefined {
		if (getLayoutMode(this.layoutService) !== 'agent' || !this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			return undefined;
		}
		return this.layoutService.getSize(Parts.AUXILIARYBAR_PART).width || undefined;
	}

	private syncSidebarWidth(): void {
		if (!this.container?.isConnected) {
			return;
		}
		const agentWidth = this.agentSidebarWidth();
		// Like Linear: the agent sidebar's icon column stays in view, and the nav fills the rest of the sidebar.
		const offset = this.activityBarOffset(agentWidth !== undefined);
		const width = agentWidth !== undefined ? Math.max(0, agentWidth - offset) : this.ownSidebarWidth;
		this.container.style.left = offset ? `${offset}px` : '';
		this.container.style.width = offset ? `calc(100% - ${offset}px)` : '';
		this.layoutService.mainContainer.classList.toggle('volt-settings-beside-activity', offset > 0 && this.container.classList.contains('volt-settings-overlay'));
		this.container.style.setProperty('--volt-settings-sidebar-width', width ? `${width}px` : '');
		this.sidebarSash.layout();
	}

	/** The agent sidebar's icon column width while the overlay sits beside it, else 0. */
	private activityBarOffset(agentSidebar: boolean): number {
		if (!agentSidebar || !this.container.classList.contains('volt-settings-overlay')) {
			return 0;
		}
		const bar = this.layoutService.mainContainer.querySelector<HTMLElement>('.volt-agent-home > .volt-agent-activity-bar:not(.hidden)');
		return bar?.offsetWidth ?? 0;
	}

	private createSidebarSash(): void {
		const sash = this.sidebarSash = this._register(new Sash(this.container, {
			getVerticalSashLeft: () => this.sidebar.offsetWidth,
		}, { orientation: Orientation.VERTICAL }));
		let start = 0;
		this._register(sash.onDidStart(() => start = this.sidebar.offsetWidth));
		this._register(sash.onDidChange(e => {
			const width = Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, start + e.currentX - e.startX)));
			if (this.agentSidebarWidth() !== undefined) {
				const { height } = this.layoutService.getSize(Parts.AUXILIARYBAR_PART);
				this.layoutService.setSize(Parts.AUXILIARYBAR_PART, { width: width + this.activityBarOffset(true), height });
			} else {
				this.ownSidebarWidth = width;
			}
			// The layout may clamp the sidebar; the nav follows whatever it settled on.
			this.syncSidebarWidth();
		}));
	}

	/**
	 * The nav's rows: General, Appearance, Usage and Skills & Plugins; then All Settings with Volt's
	 * pages folded under Volt (whose own page is the `volt.*` settings); then each extension. A search
	 * keeps pages whose name matches and categories with matching settings, with how many match.
	 */
	private renderNav(): void {
		const needle = this.search.trim().toLowerCase();
		const words = searchWords(this.search);
		const page = (section: typeof SECTIONS[number]): ISettingsNavNode => ({ id: section.id, label: section.label, icon: () => createSettingsIcon(section.id) ?? renderIcon(section.icon) });
		// A page whose feature is off is left out.
		const pageShown = (node: ISettingsNavNode) => this.sectionOn(node.id) && (!needle || node.label.toLowerCase().includes(needle));
		const categoryNode = (category: ISettingsCatalogCategory, pageMatch = false): ISettingsNavNode | undefined => {
			const matches = needle ? category.settings.filter(entry => settingMatches(entry, words)).length : 0;
			const shown = !needle || matches > 0 || category.label.toLowerCase().includes(needle) || pageMatch;
			return shown ? { id: category.id, label: category.label, icon: () => createSettingsIcon(category.id) ?? (CATALOG_ICONS[category.id] ? renderIcon(CATALOG_ICONS[category.id]) : undefined), count: matches ? String(matches) : undefined } : undefined;
		};

		// Usage is its own page (the sidebar's Usage icon), not a row here.
		const nodes: ISettingsNavNode[] = SECTIONS.filter(section => section.group === 0 && section.id !== 'usage' && !NAV_ABOVE_VOLT.has(section.id)).map(page).filter(pageShown);
		const automations: ISettingsNavNode = { id: 'automations', label: localize('voltSettings.automations', "Automations"), icon: () => createHomeAutomationsIcon() };
		const customize: ISettingsNavNode = { id: 'customize', label: localize('voltSettings.skillsPlugins', "Skills & Plugins"), icon: Codicon.extensions };
		nodes.push(...[automations, customize].filter(pageShown));
		// Providers and Appearance sit in the nav, above Volt, not inside its list.
		nodes.push(...SECTIONS.filter(section => NAV_ABOVE_VOLT.has(section.id)).map(page).filter(pageShown));
		// Where plugins' buttons and views sit, then each plugin's own page.
		const pluginUi = this.pluginUi();
		if (pluginUi) {
			const pluginLayout: ISettingsNavNode = { id: 'pluginLayout', label: localize('voltSettings.pluginLayout', "Plugin Layout"), icon: Codicon.layoutPanelLeft };
			nodes.push(...[pluginLayout].filter(pageShown));
			const icons = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltIconService));
			const plugins = pluginUi.settingsPages().map((entry): ISettingsNavNode => ({ id: `plugin:${entry.id}`, label: entry.label, icon: () => icons.render(entry.icon, entry.extensionLocation) })).filter(pageShown);
			if (plugins.length) {
				nodes.push({ id: 'heading:plugins', label: localize('voltSettings.plugins', "Plugins"), heading: true }, ...plugins);
			}
		}

		const all: ISettingsNavNode[] = [];
		// Volt's pages are listed beside the nav, in Volt's list; a search for one keeps Volt here.
		const voltPageMatch = this.voltPages.some(link => pageShown({ id: link.id, label: link.label }));
		for (const category of this.catalog.filter(entry => entry.group === 'settings')) {
			const node = categoryNode(category, category.id === 'cat:volt' && voltPageMatch);
			if (node) {
				all.push(node);
			}
		}
		if (all.length) {
			nodes.push({ id: 'heading:all', label: localize('voltSettings.allSettings', "All Settings"), heading: true }, ...all);
		}

		// One row; the extensions are listed beside the nav, each with its settings.
		const extensions = this.catalog.find(entry => entry.id === EXTENSIONS_CATEGORY);
		const extensionsNode = extensions && categoryNode(extensions);
		if (extensionsNode) {
			nodes.push(needle ? extensionsNode : { ...extensionsNode, count: String(extensions.nodes.length) });
		}
		// A phone's Settings is a tab: who is signed in and the workbench's tools come first.
		const header = !needle && isVoltCompact() ? settingsPhoneHeader() : undefined;
		if (header) {
			nodes.unshift({ id: 'phone:header', label: localize('voltSettings.profile', "Profile and tools"), custom: header });
		}
		this.nav.setNodes(nodes, needle.length > 0);
		this.nav.setActive(navSection(this.section));
		this._onDidChangeCrumbs.fire();
	}

	/** Builds the settings catalog, and rebuilds it when extensions add or remove settings. */
	private loadCatalog(): void {
		if (!this.catalogModel) {
			this.catalogModel = this._register(this.preferencesService.createSettings2EditorModel());
			const rebuild = this._register(new RunOnceScheduler(() => this.loadCatalog(), 400));
			this._register(this.catalogModel.onDidChangeGroups(() => rebuild.schedule()));
		}
		try {
			this.catalog = buildSettingsCatalog(this.catalogModel.settingsGroups, this.logService);
		} catch (error) {
			this.logService.error('[voltSettings] could not sort the settings into categories', error);
			this.catalog = [];
		}
		this.renderNav();
		if (isCatalogSection(this.section)) {
			if (!this.catalog.some(entry => entry.id === this.section)) {
				this.section = 'general';
				this.syncCrumb();
			}
			this.renderContent();
		}
	}

	/**
	 * A phone shows the list or one page, never both (voltMobileWorkbench.css): picking a section opens
	 * its page over the list, and Back (the page's own or the system's) returns to the list. Elsewhere
	 * the class does nothing.
	 */
	private setPhoneDetail(detail: boolean): void {
		if (!this.container) {
			return;
		}
		this.container.classList.toggle('volt-settings-detail', detail);
		if (detail && isVoltCompact()) {
			// Already open, the section's page comes back on top: what one of its rows opened leaves.
			this.phoneStack.push({ id: PHONE_SECTION_PAGE, title: this.phoneSectionTitle(), onLeave: () => this.setPhoneDetail(false) });
			this.scheduleScrollSync();
			this.layoutCustomize();
		} else {
			this.phoneStack.reset();
		}
		this.syncPhoneSub();
	}

	/**
	 * A page with a list of its own (a settings category, Volt's pages, Providers & Models) shows only
	 * that list on a phone; what a row opens is the next page, named after the row, and Back returns to
	 * the list. False where there is no phone's page to open it over.
	 */
	private openPhoneSub(title: string, id = PHONE_SUB_PAGE, onLeave?: () => void): boolean {
		if (!isVoltCompact() || !this.phoneStack.has(PHONE_SECTION_PAGE)) {
			return false;
		}
		this.phoneStack.push({
			id,
			title,
			onLeave: () => {
				this.syncPhoneSub();
				if (onLeave) {
					onLeave();
				} else {
					this.scheduleScrollSync();
				}
			},
		});
		this.syncPhoneSub();
		this.contentScroll.setScrollPosition({ scrollTop: 0 });
		this.scheduleScrollSync();
		return true;
	}

	/** Which pane of a page with its own list a phone shows (media/settingsPhone.css), and the inspector's one subsection. */
	private syncPhoneSub(): void {
		const open = this.phoneStack.has(PHONE_SUB_PAGE);
		this.container.classList.toggle('volt-settings-phone-sub', open);
		this.inspector?.setSingleGroup(open && isCatalogSection(this.section));
	}

	/** The section's name in a phone's header: Volt for its pages, which open from Volt's list. */
	private phoneSectionTitle(): string {
		if (isVoltPage(this.section)) {
			return this.catalog.find(entry => entry.id === 'cat:volt')?.label ?? localize('voltSettings.crumbVolt', "Volt");
		}
		return this.shownSectionLabel();
	}

	/** A phone's header: Back to what the page was opened from, and the page's name. */
	private syncPhoneHeader(): void {
		const root = localize('voltSettings.title', "Settings");
		this.phoneTitle.textContent = this.phoneStack.title(root);
		const back = this.phoneStack.backTitle(root) ?? root;
		this.phoneBack.setAttribute('aria-label', localize('voltSettings.backTo', "Back to {0}", back));
	}

	/** Opens a page by id, e.g. `storage` from Volt: Manage Storage. */
	showSection(section: string): void {
		// A page asked for by name is the screen a phone shows, not the list in front of it.
		this.setPhoneDetail(true);
		// `devices:add` (or `devices:add:cloudflare`) opens Devices with Add Device on top.
		const add = /^devices:add(?::(link|lan|relay|tailscale|cloudflare|ssh))?$/.exec(section);
		if (add) {
			section = 'devices';
			// With Devices off, setSection opens General instead.
			if (this.sectionOn('devices')) {
				const kind = add[1] as VoltConnectionKind | undefined;
				if (this.devices) {
					this.devices.requestAddDevice(kind);
				} else {
					this.devicesPendingAdd = { kind };
				}
				if (this.section === 'devices') {
					this.renderContent();
					return;
				}
			}
		}
		const id = SECTION_ALIASES[section] ?? section;
		// `ext:<id>` opens Extensions on that extension's settings.
		if (id.startsWith('ext:') && this.catalog.some(entry => entry.id === EXTENSIONS_CATEGORY)) {
			this.pendingGroup = extensionGroupId(id.slice('ext:'.length));
			this.setSection(EXTENSIONS_CATEGORY);
			return;
		}
		if (isCatalogSection(id) && this.catalog.some(entry => entry.id === id)) {
			this.setSection(id);
			return;
		}
		if (id === 'customize' || id === 'automations' || id === 'pluginLayout' || isPluginSection(id)) {
			this.setSection(id as SettingsSection);
			return;
		}
		const known = SECTIONS.find(candidate => candidate.id === id);
		if (known) {
			this.setSection(known.id);
			// One of Volt's pages asked for by name is the page itself on a phone, over Volt's list.
			if (this.section === known.id && isVoltPage(known.id)) {
				this.openPhoneSub(known.label);
			}
		}
	}

	/** The top bar's section name, and which footer icon is lit (Usage on Usage, else Settings). */
	private syncCrumb(): void {
		this.crumb.textContent = this.shownSectionLabel();
		this.phoneStack?.setTitle(PHONE_SECTION_PAGE, this.phoneSectionTitle());
		this.footerActions.settings.classList.toggle('active', this.section !== 'usage' && this.section !== 'customize' && this.section !== 'automations');
		this.footerActions.usage.classList.toggle('active', this.section === 'usage');
		this.footerActions.automations.classList.toggle('active', this.section === 'automations');
		this.footerActions.customize.classList.toggle('active', this.section === 'customize');
		this._onDidChangeCrumbs.fire();
	}

	private shownSectionLabel(): string {
		const section = this.section;
		if (section === 'customize') {
			return localize('voltSettings.skillsPlugins', "Skills & Plugins");
		}
		if (section === 'automations') {
			return localize('voltSettings.automations', "Automations");
		}
		if (section === 'pluginLayout') {
			return localize('voltSettings.pluginLayout', "Plugin Layout");
		}
		if (isCatalogSection(section)) {
			return this.catalog.find(entry => entry.id === section)?.label ?? '';
		}
		if (isPluginSection(section)) {
			return this.pluginUi()?.settingsPages().find(entry => `plugin:${entry.id}` === section)?.label ?? '';
		}
		return SECTIONS.find(entry => entry.id === section)?.label ?? '';
	}

	/** Settings, then the section shown, with every section in its picker. */
	voltCrumbs(): readonly IVoltCrumb[] {
		const commands = this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService));
		const crumbs: IVoltCrumb[] = [agentPageCrumb(commands, 'settings', () => this.showSection('general'))];
		const label = this.shownSectionLabel();
		// A plugin's page has no name until its plugin is read.
		if (label) {
			crumbs.push({ id: 'settings:section', label, choices: () => this.sectionChoices() });
		}
		return crumbs;
	}

	/** Every section in the nav's order and groups, whatever the nav's search holds. */
	private sectionChoices(): IVoltCrumbChoice[] {
		const choice = (id: string, label: string, icon?: () => Element | undefined): IVoltCrumbChoice => ({
			id,
			label,
			renderIcon: container => {
				const node = icon?.();
				if (node) {
					container.appendChild(node);
				}
			},
			current: id === this.section,
			run: () => this.showSection(id),
		});
		const page = (section: typeof SECTIONS[number]) => choice(section.id, section.label, () => createSettingsIcon(section.id) ?? renderIcon(section.icon));
		const category = (entry: ISettingsCatalogCategory) => choice(entry.id, entry.label, () => createSettingsIcon(entry.id) ?? (CATALOG_ICONS[entry.id] ? renderIcon(CATALOG_ICONS[entry.id]) : undefined));

		const choices = [
			...SECTIONS.filter(section => section.group === 0 && !NAV_ABOVE_VOLT.has(section.id)).map(page),
			choice('automations', localize('voltSettings.automations', "Automations"), () => createHomeAutomationsIcon()),
			choice('customize', localize('voltSettings.skillsPlugins', "Skills & Plugins"), () => renderIcon(Codicon.extensions)),
			...SECTIONS.filter(section => NAV_ABOVE_VOLT.has(section.id)).map(page),
		];
		const pluginUi = this.pluginUi();
		const plugins: IVoltCrumbChoice[] = [];
		if (pluginUi) {
			choices.push(choice('pluginLayout', localize('voltSettings.pluginLayout', "Plugin Layout"), () => renderIcon(Codicon.layoutPanelLeft)));
			const icons = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltIconService));
			plugins.push(...pluginUi.settingsPages().map(entry => choice(`plugin:${entry.id}`, entry.label, () => icons.render(entry.icon, entry.extensionLocation))));
		}
		const shown = choices.filter(entry => this.sectionOn(entry.id));
		const group = (id: string, label: string, children: readonly IVoltCrumbChoice[]) => {
			if (children.length) {
				shown.push({ id: `group:${id}`, label, children });
			}
		};
		group('volt', localize('voltSettings.crumbVolt', "Volt"), SECTIONS.filter(section => section.group > 0 && this.sectionOn(section.id)).map(page));
		group('plugins', localize('voltSettings.plugins', "Plugins"), plugins);
		// Volt's own category opens on its first page, which the Volt group lists.
		group('all', localize('voltSettings.allSettings', "All Settings"), this.catalog
			.filter(entry => (entry.group === 'settings' && entry.id !== 'cat:volt') || entry.id === EXTENSIONS_CATEGORY)
			.map(category));
		return shown;
	}

	private setSection(section: SettingsSection): void {
		// A page whose feature is off (a link, a footer button, a command) opens General instead.
		if (!this.sectionOn(section)) {
			section = 'general';
		}
		// Volt's list holds only its pages, so Volt opens on the first of them.
		if (section === 'cat:volt') {
			section = SECTIONS.find(entry => entry.group > 0)?.id ?? section;
		}
		// What a row of the page before opened goes with that page: a section starts on its own list.
		this.phoneStack.drop(PHONE_SUB_PAGE);
		this.section = section;
		this.syncPhoneSub();
		if (section === 'providers') {
			void this.providers.checkSetup(true);
		}
		this.nav.setActive(navSection(section));
		this.syncCrumb();
		this.contentScroll.setScrollPosition({ scrollTop: 0 });
		this.renderContent();
	}

	private renderContent(): void {
		if (this.pickerOpen) {
			this.renderDeferred = true;
			return;
		}
		this.renderDeferred = false;
		// A re-render of the same page (a click, a theme or setting change) keeps its place. Emptying
		// the page would collapse it, the browser would clamp scrollTop to 0 and the scrollbar would
		// pick that up, so the page holds its old height until the new content (some of it async,
		// like the theme gallery) is in.
		const samePage = this.renderedSection === this.section;
		const scrollTop = samePage ? this.contentScroll.getScrollPosition().scrollTop : 0;
		this.content.style.minHeight = samePage && scrollTop > 0 ? `${this.content.offsetHeight}px` : '';
		this.renderedSection = this.section;
		this.renderStore.clear();
		this.content.replaceChildren();
		// Providers & Models and Appearance put their list (providers, color themes) in the list pane
		// beside the page, like a settings category's list beside its inspector.
		const split = this.section === 'providers' || this.section === 'appearance';
		// The theme list stays put while Appearance re-renders (a theme switch redraws the page).
		if (this.section !== 'appearance' || !this.themeList || this.themeList.element.parentElement !== this.side) {
			this.side.replaceChildren();
		}
		this.container.classList.toggle('volt-settings-side-open', split);
		this.container.classList.toggle('volt-settings-providers', this.section === 'providers');
		// Usage draws wide charts; the other pages are one column, flush left beside a list pane.
		this.content.classList.toggle('volt-settings-content-split', split);
		this.content.classList.toggle('volt-settings-content-narrow', this.section !== 'usage');
		this.block = undefined;
		this.renderGeneration++;
		const generation = this.renderGeneration;
		let pending: Promise<unknown> | undefined;
		if (this.section !== 'usage') {
			this.usage.value?.setVisible(false);
		}
		// Skills & Plugins has its own search, header and scrolling: it takes the page area itself.
		this.container.classList.toggle('volt-settings-customize-open', this.section === 'customize');
		if (this.section !== 'customize') {
			this.customizePage?.hide();
		}
		// So does Automations.
		this.container.classList.toggle('volt-settings-automations-open', this.section === 'automations');
		if (this.section !== 'automations') {
			this.automationsPage?.hide();
		}
		// A settings category is a list beside an inspector, in place of the page. Volt's pages draw
		// where the inspector would, with Volt's list (which links them) kept beside them.
		const voltPage = isVoltPage(this.section);
		const category = isCatalogSection(this.section) || voltPage ? this.catalog.find(entry => entry.id === (voltPage ? 'cat:volt' : this.section)) : undefined;
		this.container.classList.toggle('volt-settings-inspect-open', !!category && !voltPage);
		this.container.classList.toggle('volt-settings-volt-page', !!category && voltPage);
		if (category) {
			const group = this.pendingGroup;
			this.pendingGroup = undefined;
			const inspector = this.ensureInspector();
			inspector.show(category, this.search, category.id === 'cat:volt' ? this.voltPages : undefined, voltPage ? this.section : undefined, group);
			// A subsection asked for by name (an extension's settings) is the page a phone shows, over the list.
			const groupLabel = group ? inspector.groupLabel(group) : undefined;
			if (groupLabel) {
				this.openPhoneSub(groupLabel);
			}
		}
		if (this.section === 'pluginLayout' || isPluginSection(this.section)) {
			this.renderPluginPage(this.section);
		}
		switch (this.section) {
			case 'customize':
				this.showCustomize();
				break;
			case 'automations':
				this.showAutomations();
				break;
			case 'general':
				this.renderGeneral();
				break;
			case 'usage':
				pending = this.renderUsage();
				break;
			case 'appearance':
				pending = this.renderAppearance();
				break;
			case 'customizeVolt':
				pending = this.renderCustomizeVolt();
				break;
			case 'providers':
				this.providers.render(this.side, this.content);
				break;
			case 'modes':
				this.renderModes();
				break;
			case 'composer':
				this.renderComposer();
				break;
			case 'tab':
				this.renderTab();
				break;
			case 'codeIntelligence':
				pending = this.renderModulePage(this.section);
				break;
			case 'voice':
				pending = this.renderVoice();
				break;
			case 'canvas':
				this.renderCanvasScratch();
				break;
			case 'beta':
				this.renderBeta();
				break;
			case 'security':
				this.renderSecurity();
				break;
			case 'access':
				this.renderAccess();
				break;
			case 'connected': {
				this.pageHead(
					localize('voltSettings.connectedAgents', "Connected agents"),
					localize('voltSettings.connectedAgentsLead', "Let Claude Code, Codex, Cursor and other agents outside Volt run your chats over MCP, and see or revoke the ones you allowed."),
				);
				const generation = this.renderGeneration;
				pending = this.connectedAgents.render(() => generation === this.renderGeneration && this.section === 'connected').finally(() => this.scheduleScrollSync());
				break;
			}
			case 'devices': {
				this.pageHead(
					localize('voltSettings.devices', "Devices"),
					localize('voltSettings.devicesLead', "Phones and browsers that reach this computer's chats, files and terminals: pair a new one, rename or remove the others."),
				);
				const generation = this.renderGeneration;
				pending = this.renderDevices(() => generation === this.renderGeneration && this.section === 'devices').finally(() => this.scheduleScrollSync());
				break;
			}
			case 'cloud': {
				this.pageHead(
					localize('voltSettings.cloudMachines', "Cloud Machines"),
					localize('voltSettings.cloudMachinesLead', "Volt launches disposable machines in your AWS account, runs agents on them and connects to them over Volt Link, your relay or your tailnet."),
				);
				const generation = this.renderGeneration;
				this.cloudPage ??= this._register(new CloudMachinesPage(this.instantiationService, {
					store: this.renderStore,
					target: () => this.target,
					sectionLabel: label => this.sectionLabel(label),
					settingsGroup: () => this.settingsGroup(),
					settingRow: (parent, title, desc, render) => this.settingRow(parent, title, desc, render),
					isCurrent: () => this.section === 'cloud',
					rerender: () => this.renderContent(),
				}));
				pending = this.cloudPage.render(() => generation === this.renderGeneration && this.section === 'cloud').finally(() => this.scheduleScrollSync());
				break;
			}
			case 'orchestration': {
				this.pageHead(
					localize('voltSettings.orchestration', "Orchestration"),
					localize('voltSettings.orchestrationLead', "Teams of agents from any provider, councils that decide together, and the machines their work runs on. Ask in any chat: \"spawn 20 agents, half Claude and half Codex\", \"@Council review this design\", \"@build-server run the tests\"."),
				);
				const generation = this.renderGeneration;
				const page = new OrchestrationPage(this.instantiationService, {
					store: this.renderStore,
					target: () => this.target,
					sectionLabel: label => this.sectionLabel(label),
					settingsGroup: () => this.settingsGroup(),
					settingRow: (parent, title, desc, render) => this.settingRow(parent, title, desc, render),
					stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
					rerender: () => this.renderContent(),
				});
				pending = page.render(() => generation === this.renderGeneration && this.section === 'orchestration').finally(() => this.scheduleScrollSync());
				break;
			}
			case 'projects':
				this.pageHead(localize('voltSettings.projects', "Projects"), localize('voltSettings.projectsLead', "What new chats in each project start with, its worktree setup and its agents' environment."));
				renderProjectsSection(this.target, this.instantiationService, this.renderStore, this.search.trim().toLowerCase());
				break;
			case 'git':
				this.renderGit();
				break;
			case 'integrations':
				this.instantiationService.createInstance(IntegrationsPage, this.gitPageKit('integrations')).render();
				break;
			case 'worktrees':
				this.renderWorktrees();
				break;
			case 'storage':
				this.pageHead(localize('voltSettings.storage', "Storage"), localize('voltSettings.storageLead', "What Volt keeps on this machine, and what can go. Nothing in use is removed."));
				renderStorageSection(this.target, this.instantiationService, this.renderStore);
				break;
		}
		this.scheduleScrollSync();
		if (samePage) {
			this.contentScroll.setScrollPosition({ scrollTop });
		}
		if (this.content.style.minHeight) {
			const release = () => {
				if (generation !== this.renderGeneration) {
					return;
				}
				this.content.style.minHeight = '';
				this.contentScroll.scanDomNode();
				this.contentScroll.setScrollPosition({ scrollTop });
			};
			if (pending) {
				void pending.finally(release);
			} else {
				this.renderStore.add(scheduleAtNextAnimationFrame(getWindow(this.content), release));
			}
		}
	}

	private ensureInspector(): SettingsInspectorPage {
		if (!this.inspector) {
			const inspector = this.inspector = this._register(this.instantiationService.createInstance(SettingsInspectorPage, this.body, () => this.inputBoxStyles()));
			this._register(inspector.onDidOpenPage(id => {
				// A phone opens the page from a tap on its row (onDidOpenRow), not from the row lit as the list draws.
				if (!isVoltCompact()) {
					this.showSection(id);
				}
			}));
			this._register(inspector.onDidPickGroup(() => this.setSection('cat:volt')));
			// A phone: the row's page or subsection is the next page, under the row's name.
			this._register(inspector.onDidOpenRow(row => {
				if (!isVoltCompact()) {
					return;
				}
				if (row.kind === 'page') {
					this.showSection(row.id);
				} else {
					this.openPhoneSub(row.label);
				}
			}));
		}
		return this.inspector;
	}

	private scheduleScrollSync(): void {
		this.contentScroll?.scanDomNode();
		if (!this.container?.isConnected) {
			return;
		}
		this.scrollSync.value = scheduleAtNextAnimationFrame(getWindow(this.container), () => {
			this.contentScroll.scanDomNode();
			this.stickyHeads.sync();
		});
	}

	private renderUsage(): Promise<void> | undefined {
		this.pageHead(
			localize('voltSettings.usage', "Usage"),
			localize('voltSettings.usageLead', "What your agents cost at API prices, the tokens they used, and how much of each plan's limits is left."),
		);
		const show = (page: IVoltFeatureSettingsPage) => {
			this.target.appendChild(page.element);
			page.setVisible(this.isVisible());
		};
		if (this.usage.value) {
			show(this.usage.value);
			return undefined;
		}
		// The page is the Usage feature's (contrib/voltUsage), loaded on the first visit. The model
		// dialog centers over the whole settings overlay, not the tall scrolled page.
		const generation = this.renderGeneration;
		return this.modules.part('settingsPage', USAGE_SECTION_ID).then(part => {
			if (!part || this._store.isDisposed) {
				return;
			}
			this.usage.value ??= part.create(this.instantiationService, () => this.container);
			if (generation === this.renderGeneration && this.section === 'usage') {
				show(this.usage.value);
				this.scheduleScrollSync();
			}
		});
	}

	/** Devices: loads the Remote devices module on first visit, then draws its page. */
	private async renderDevices(isCurrent: () => boolean): Promise<void> {
		if (!this.devices) {
			const modules = this.instantiationService.invokeFunction(accessor => accessor.get(IVoltFeatureModuleService));
			const module = await modules.activate<IVoltFeatureModule & IVoltRemoteDevicesModule>(REMOTE_DEVICES_FEATURE_ID);
			if (!module || !isCurrent()) {
				return;
			}
			if (!this.devices) {
				const page = this.devices = module.createDevicesPage(this.instantiationService, this.devicesHost);
				const unloaded = this._register(modules.onDidChange(feature => {
					if (feature === REMOTE_DEVICES_FEATURE_ID && !modules.isActive(feature)) {
						unloaded.dispose();
						if (this.devices === page) {
							this.devices = undefined;
						}
					}
				}));
				if (this.devicesPendingAdd) {
					page.requestAddDevice(this.devicesPendingAdd.kind);
					this.devicesPendingAdd = undefined;
				}
			}
		}
		await this.devices.render(isCurrent);
	}

	/** Opens Skills & Plugins with its list as `state` had it (Back to Skills); false if the page didn't load. */
	private async restoreSkillList(state: ISkillsListState): Promise<boolean> {
		this.setSection('customize');
		const page = await this.customizePage.load();
		if (!page || this.section !== 'customize') {
			return false;
		}
		page.restoreSkillList(state);
		return true;
	}

	/** Shows the hosted Skills & Plugins page, making it on first visit. */
	private showCustomize(): void {
		if (this.isVisible()) {
			this.customizePage.show();
		}
	}

	private layoutCustomize(): void {
		this.customizePage?.layout();
		this.automationsPage?.layout();
	}

	/** Shows the hosted Automations page, making it on first visit. */
	private showAutomations(): void {
		if (this.isVisible()) {
			this.automationsPage.show();
		}
	}

	/** Whether a page is offered: its feature is on, and Cloud Machines only where the desktop's cloud service exists. */
	private sectionOn(section: string): boolean {
		if (section === 'cloud') {
			this.cloudAvailable ??= this.instantiationService.invokeFunction(accessor => accessor.get(IAgentCloudMachinesService).available);
			if (!this.cloudAvailable) {
				return false;
			}
		}
		return this.features.isOn('section', section);
	}

	private get target(): HTMLElement {
		return this.block ?? this.content;
	}

	/** The page title; it sticks to the top while the page scrolls under it. Returns the title row. */
	private pageHead(title: string, lead?: string): HTMLElement {
		const { head, body } = appendSettingsBlock(this.content, 'volt-settings-page-title');
		append(head, $('h2')).textContent = title;
		this.block = body;
		if (lead) {
			append(body, $('.volt-settings-lead')).textContent = lead;
		}
		return head;
	}

	/** A section title; it sticks like the page title until the next one pushes it out. */
	private sectionLabel(label: string): void {
		const { head, body } = appendSettingsBlock(this.content, 'volt-settings-section-label');
		append(head, $('span')).textContent = label;
		this.block = body;
	}

	private settingsGroup(): HTMLElement {
		return append(this.target, $('.volt-settings-group'));
	}

	private settingRow(parent: HTMLElement, title: string, desc: string | undefined, renderControl?: (host: HTMLElement) => void): HTMLElement {
		const row = append(parent, $('.volt-settings-row'));
		const copy = append(row, $('.volt-settings-row-copy'));
		append(copy, $('label')).textContent = title;
		if (desc) {
			append(copy, $('.desc')).textContent = desc;
		}
		if (renderControl) {
			renderControl(append(row, $('.volt-settings-row-control')));
		}
		return row;
	}

	private stepper(parent: HTMLElement, valueText: string, unit: string, onCommit: (next: number) => number, step: number): void {
		const stepper = append(parent, $('.volt-settings-stepper'));
		const minus = append(stepper, $('button.step')) as HTMLButtonElement;
		minus.textContent = '\u2212';
		const value = append(stepper, $('input.value')) as HTMLInputElement;
		value.type = 'text';
		value.inputMode = 'numeric';
		value.value = valueText;
		const plus = append(stepper, $('button.step')) as HTMLButtonElement;
		plus.textContent = '+';
		if (unit) {
			append(parent, $('.volt-settings-stepper-unit')).textContent = unit;
		}
		const commit = (next: number) => {
			value.value = String(onCommit(next));
		};
		this.renderStore.add(addDisposableListener(minus, 'click', () => commit(Number(value.value) - step)));
		this.renderStore.add(addDisposableListener(plus, 'click', () => commit(Number(value.value) + step)));
		this.renderStore.add(addDisposableListener(value, 'change', () => commit(Number(value.value) || 0)));
	}

	private empty(text: string): void {
		append(this.target, $('.volt-settings-empty')).textContent = text;
	}

	private renderGeneral(): void {
		this.pageHead(
			localize('voltSettings.general', "General"),
			localize('voltSettings.generalLead', "App-wide choices that apply to every chat."),
		);
		this.sectionLabel(localize('voltSettings.newChats', "New chats"));
		const defaults = this.settingsGroup();
		this.settingRow(
			defaults,
			localize('voltSettings.defaultModel', "Default model"),
			localize('voltSettings.defaultModelDesc', "The model a new chat starts on. Last used keeps whatever you picked most recently. A project's own default wins."),
			host => this.modelPicker(host, {
				get: () => this.configurationService.getValue<string>(AGENT_DEFAULT_MODEL_SETTING) || undefined,
				set: ref => void this.configurationService.updateValue(AGENT_DEFAULT_MODEL_SETTING, ref ?? ''),
			}, localize('voltSettings.defaultModel', "Default model"), localize('voltSettings.lastUsed', "Last used"), localize('voltSettings.lastUsedDesc', "Start on the model you picked last")),
		);
		this.settingRow(
			defaults,
			localize('voltSettings.accessMode', "Default access"),
			accessModeOption(this.runtime.getAccessMode()).description,
			host => this.accessModeControl(host),
		);

		this.sectionLabel(localize('voltSettings.textGeneration', "Generated text"));
		const generated = this.settingsGroup();
		this.settingRow(
			generated,
			localize('voltSettings.textGenerationModel', "Text generation model"),
			localize('voltSettings.textGenerationModelDesc', "Used for chat titles and other generated text. Follow chat runs each one on the model the chat uses."),
			host => this.textGenerationPicker(host, 'title', localize('voltSettings.textGenerationModel', "Text generation model"), localize('voltSettings.followChat', "Follow chat"), localize('voltSettings.followChatDesc', "Use the model the chat runs on")),
		);
		this.settingRow(
			generated,
			localize('voltSettings.gitTextModel', "Git text model"),
			localize('voltSettings.gitTextModelDesc', "Used for AI commit messages and pull request titles and descriptions."),
			host => this.textGenerationPicker(host, 'git', localize('voltSettings.gitTextModel', "Git text model"), localize('voltSettings.gitTextDefault', "Default"), localize('voltSettings.gitTextDefaultDesc', "Use the text generation model")),
		);
		this.renderPower();
		// The browser runs the server's build: nothing of its own to check for.
		if (!isWeb) {
			this.renderUpdates();
		}
	}

	/** Lid-Closed Mode, and staying awake while agents work. */
	private renderPower(): void {
		if (!this.awake) {
			return;
		}
		const awake = this.awake;
		const prefs = readAwakePrefs(key => this.configurationService.getValue(key));
		this.sectionLabel(localize('voltSettings.power', "Power"));
		const group = this.settingsGroup();
		this.settingSwitch(
			group,
			AWAKE_LID_CLOSED_MODE_SETTING,
			localize('voltSettings.lidClosedMode', "Lid-Closed Mode"),
			prefs.maxHours > 0
				? localize('voltSettings.lidClosedModeDesc', "Agents keep working when you close the laptop lid. The computer can sleep again once they finish, below {0}% battery, if it gets too hot, or after {1} hours. Use it on a hard, ventilated surface, never in a bag.", prefs.batteryFloorPercent, prefs.maxHours)
				: localize('voltSettings.lidClosedModeNoCapDesc', "Agents keep working when you close the laptop lid, for as long as their work takes. The computer can sleep again once they finish, below {0}% battery, or if it gets too hot. Use it on a hard, ventilated surface, never in a bag.", prefs.batteryFloorPercent),
		);
		if (prefs.lidClosedMode) {
			const state = this.awakeState;
			this.settingRow(group, localize('voltSettings.lidClosedModeStatus', "Status"), describeLidClosedMode(state), host => {
				const action = (label: string, secondary: boolean, run: () => Promise<unknown>) => {
					const button = this.renderStore.add(createVoltButton(host, secondary ? 'secondary' : 'primary'));
					button.label = label;
					this.renderStore.add(button.onDidClick(() => {
						button.enabled = false;
						void run().finally(() => button.enabled = true);
					}));
				};
				switch (state?.lid.kind) {
					case 'needsSetup':
						action(localize('voltSettings.lidClosedModeSetUp', "Set Up…"), false, () => awake.setUpLidClosedMode());
						break;
					case 'ready':
						if (isMacintosh) {
							action(localize('voltSettings.lidClosedModeRemove', "Remove Permission"), true, () => awake.removeLidClosedModePermission());
						}
						break;
					case 'foreign':
					case 'unsupported':
						action(localize('voltSettings.lidClosedModeCheck', "Check Again"), true, () => awake.refreshCapability());
						break;
				}
			});
		}
		this.settingSwitch(
			group,
			AWAKE_WHILE_AGENTS_WORK_SETTING,
			localize('voltSettings.awakeWhileWorking', "Stay awake while agents work"),
			prefs.graceMinutes === 0
				? localize('voltSettings.awakeWhileWorkingDescNoGrace', "The computer doesn't go to sleep while an agent is working. Without Lid-Closed Mode, closing the lid still puts it to sleep.")
				: prefs.graceMinutes === 1
					? localize('voltSettings.awakeWhileWorkingDescOne', "The computer doesn't go to sleep while an agent is working, or for a minute after. Without Lid-Closed Mode, closing the lid still puts it to sleep.")
					: localize('voltSettings.awakeWhileWorkingDesc', "The computer doesn't go to sleep while an agent is working, or for {0} minutes after. Without Lid-Closed Mode, closing the lid still puts it to sleep.", prefs.graceMinutes),
		);
	}

	/** Supervised · Accept edits · Auto · Full access, picked like the composer's access menu. */
	private accessModeControl(host: HTMLElement): void {
		this.dropdown(host, ACCESS_MODE_OPTIONS.map(option => ({
			id: option.id,
			label: option.label,
			description: option.description,
			icon: () => createAccessIcon(option.id),
			danger: option.id === 'full-access',
		})), this.runtime.getAccessMode(), localize('voltSettings.accessMode', "Default access"), mode => void this.runtime.setAccessMode(mode), 340);
	}

	/** Resolves once the theme list has loaded its colors. */
	private renderAppearance(): Promise<void> {
		// Color themes in the list pane, as VS Code's theme picker lists them; the rest on the page.
		this.themeList ??= this._register(this.instantiationService.createInstance(SettingsThemeList, this.appearance));
		if (this.themeList.element.parentElement !== this.side) {
			this.side.appendChild(this.themeList.element);
		}
		const themesReady = this.themeList.refresh(this.search.trim().toLowerCase(), this.workbenchThemeService.getColorTheme().type).catch(() => undefined);
		// A phone has no room for the list beside the page: the theme is a row of the page, picked from a sheet.
		const phone = isVoltCompact();
		this.pageHead(
			localize('voltSettings.appearance', "Appearance"),
			phone
				? localize('voltSettings.appearanceLeadPhone', "Every VS Code theme you install shows up in Color Theme too.")
				: localize('voltSettings.appearanceLead2', "Pick a color theme from the list. Every VS Code theme you install shows up there too."),
		);
		const kit = this.settingsKit();
		const themeGroup = this.settingsGroup();
		const generation = this.renderGeneration;
		if (phone) {
			this.settingRow(
				themeGroup,
				localize('voltSettings.colorTheme', "Color Theme"),
				localize('voltSettings.colorThemeDesc', "The colors of the whole window."),
				host => {
					void this.appearance.colorThemes().then(themes => {
						if (generation !== this.renderGeneration) {
							return;
						}
						const sorted = [...themes].sort((a, b) => a.label.localeCompare(b.label));
						const current = this.workbenchThemeService.getColorTheme().settingsId;
						this.dropdown(host, sorted.map(theme => ({ id: theme.settingsId, label: theme.label })), current, localize('voltSettings.colorTheme', "Color Theme"), id => {
							const theme = sorted.find(candidate => candidate.settingsId === id);
							if (theme) {
								void this.appearance.pick(theme);
							}
						});
					});
				},
			);
		}
		this.settingRow(
			themeGroup,
			localize('voltSettings.appearanceMode', "Mode"),
			localize('voltSettings.appearanceModeDesc', "System follows macOS and switches between your dark and light themes."),
			host => this.appearance.renderModeControl(host),
		);

		this.appearance.renderChatBackground(kit);
		this.appearance.renderAgentConversations(kit);
		this.appearance.renderColors(kit);
		this.appearance.renderTypography(kit);
		this.appearance.renderHighContrast(kit);
		this.appearance.renderMotion(kit);

		this.sectionLabel(localize('voltSettings.icons', "Icons"));
		this.settingRow(
			this.settingsGroup(),
			localize('voltSettings.fileIcons', "File icons"),
			localize('voltSettings.fileIconsDesc', "Icons next to files in the explorer, changes and tabs."),
			host => {
				void this.workbenchThemeService.getFileIconThemes().then(themes => {
					if (generation !== this.renderGeneration) {
						return;
					}
					// '' is None: setFileIconTheme takes undefined for it.
					const options = [{ id: '', label: localize('voltSettings.noFileIcons', "None") }, ...themes.map(theme => ({ id: theme.settingsId ?? '', label: theme.label }))];
					const current = this.workbenchThemeService.getFileIconTheme().settingsId ?? '';
					this.dropdown(host, options, current, localize('voltSettings.fileIcons', "File icons"), id => void this.workbenchThemeService.setFileIconTheme(id || undefined, 'auto'));
				});
			},
		);
		return themesReady;
	}

	private pluginUi(): IVoltPluginUiService | undefined {
		return this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltPluginUiService));
	}

	/** Plugin Layout, or a plugin's page (pluginSettingsPages.ts). */
	private renderPluginPage(section: 'pluginLayout' | PluginSection): void {
		const pluginUi = this.pluginUi();
		if (!pluginUi) {
			return;
		}
		const services: IPluginSettingsServices = this.instantiationService.invokeFunction(accessor => ({
			pluginUi,
			slots: accessor.get(IVoltSlotService),
			icons: accessor.get(IVoltIconService),
			configuration: this.configurationService,
			extensions: accessor.get(IExtensionService),
			quickInput: accessor.get(IQuickInputService),
			theme: accessor.get(IThemeService),
		}));
		const kit: IPluginSettingsKit = {
			store: this.renderStore,
			pageHead: (title, lead) => void this.pageHead(title, lead),
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			dropdown: (host, options, value, ariaLabel, onChange, width) => this.dropdown(host, options, value, ariaLabel, onChange, width),
			input: (parent, value, placeholder, label, onCommit) => {
				const box = this.renderStore.add(new InputBox(append(parent, $('.volt-settings-input')), this.contextViewService, { placeholder, ariaLabel: label, inputBoxStyles: this.inputBoxStyles() }));
				box.value = value;
				this.renderStore.add(addDisposableListener(box.inputElement, 'change', () => onCommit(box.value)));
			},
			button: (parent, label, onClick, kind) => {
				const button = this.renderStore.add(createVoltButton(parent, kind ?? 'secondary'));
				button.label = label;
				this.renderStore.add(button.onDidClick(onClick));
				return button;
			},
			rerender: () => this.renderContent(),
		};
		if (section === 'pluginLayout') {
			renderPluginLayoutPage(kit, services);
			return;
		}
		const page = pluginUi.settingsPages().find(entry => `plugin:${entry.id}` === section);
		if (page) {
			renderPluginSettingsPage(kit, services, page);
		} else {
			this.pageHead(localize('voltSettings.pluginGone', "This plugin is not installed or is turned off."));
		}
	}

	/** The row helpers the Appearance page's sections draw with. */
	private settingsKit(): ISettingsPageKit {
		return {
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
		};
	}

	/** Version and a manual update check. The release channel lives on the Beta page. */
	private renderUpdates(): void {
		const { product, updates } = this.instantiationService.invokeFunction(accessor => ({ product: accessor.get(IProductService), updates: accessor.get(IUpdateService) }));
		this.sectionLabel(localize('voltSettings.updates', "Updates"));
		const group = this.settingsGroup();

		const version = product.voltVersion ?? product.version;
		const build = [product.quality, product.commit?.slice(0, 8)].filter(Boolean).join(' · ');
		this.settingRow(
			group,
			localize('voltSettings.version', "{0} {1}", product.nameLong, version),
			build || localize('voltSettings.devBuild', "Development build"),
			host => {
				host.classList.add('volt-settings-update-control');
				const status = append(host, $('span.volt-settings-update-status'));
				const check = this.renderStore.add(createVoltButton(host));
				check.label = localize('voltSettings.checkForUpdates', "Check for Updates");
				const render = (state: UpdateState) => {
					status.textContent = describeUpdateState(state);
					check.enabled = state.type === StateType.Idle;
				};
				render(updates.state);
				this.renderStore.add(updates.onStateChange(render));
				this.renderStore.add(check.onDidClick(() => void updates.checkForUpdates(true)));
			},
		);
	}

	/** Pre-release access: which release channel's updates this app offers. */
	private renderBeta(): void {
		this.pageHead(localize('voltSettings.betaPage', "Beta"));
		const group = this.settingsGroup();
		const channels = [
			{ id: 'default', label: localize('voltSettings.channelDefault', "Default") },
			{ id: 'stable', label: localize('voltSettings.channelStable', "Stable") },
			{ id: 'beta', label: localize('voltSettings.channelBeta', "Beta") },
			{ id: 'nightly', label: localize('voltSettings.channelNightly', "Nightly") },
		];
		this.settingRow(
			group,
			localize('voltSettings.updateAccess', "Update Access"),
			localize('voltSettings.updateAccessDesc2', "By default, this app keeps itself up to date. Another channel installs from the update button as its own app beside this one, with its own settings, and updates itself. Beta and Nightly are pre-release builds that may be unstable for production work."),
			host => {
				const current = this.configurationService.getValue<string>(VOLT_RELEASE_CHANNEL_SETTING);
				const value = channels.find(c => c.id === current)?.id ?? channels[0].id;
				this.dropdown(host, channels, value, localize('voltSettings.updateAccess', "Update Access"), id => void this.configurationService.updateValue(VOLT_RELEASE_CHANNEL_SETTING, id));
			},
		);
	}

	/** Ghost text's model, chosen like the text generation model. Auto takes the composer's fastest. */
	private predictionModelRow(group: HTMLElement): void {
		this.settingRow(
			group,
			localize('voltSettings.predictionModel', "Prediction model"),
			localize('voltSettings.predictionModelDesc2', "Writes the ghost text in editors and in the agent composer, and cleans up dictation. Auto uses the fastest model of the composer's provider (Opus -> Haiku on the same Claude login). An agent answers through one session that starts with Volt; API and local models (Ollama) answer faster still."),
			host => this.textGenerationPicker(host, 'tab', localize('voltSettings.predictionModel', "Prediction model"), localize('voltSettings.predictionAuto', "Auto"), localize('voltSettings.predictionAutoDesc', "The fastest model of the composer's provider")),
		);
	}

	/** Where dictation is transcribed, and with which model. Picked like the prediction model. */
	private voiceModelRow(group: HTMLElement): void {
		const label = localize('voltSettings.voiceModel', "Voice model");
		this.settingRow(
			group,
			label,
			localize('voltSettings.voiceModelDesc', "Transcribes dictation in the agent composer. Auto streams to OpenAI when an OpenAI key is set, otherwise uses the Mac's recognizer. A custom endpoint is any OpenAI-compatible speech-to-text server, such as a local Whisper."),
			host => this.modelPicker(host, {
				get: () => {
					const engine = (this.configurationService.getValue<string>(AGENT_VOICE_ENGINE_SETTING) || 'auto') as AgentVoiceEngine;
					if (engine === 'auto') {
						return undefined;
					}
					return engine === 'openai' ? `openai:${this.configurationService.getValue<string>(AGENT_VOICE_REALTIME_MODEL_SETTING) || AGENT_VOICE_DEFAULT_REALTIME_MODEL}` : engine;
				},
				set: ref => {
					if (ref?.startsWith('openai:')) {
						void this.configurationService.updateValue(AGENT_VOICE_REALTIME_MODEL_SETTING, ref.slice('openai:'.length));
					}
					const engine: AgentVoiceEngine = !ref ? 'auto' : ref.startsWith('openai:') ? 'openai' : ref as AgentVoiceEngine;
					void this.configurationService.updateValue(AGENT_VOICE_ENGINE_SETTING, engine);
				},
			}, label, localize('voltSettings.voiceAuto', "Auto"), localize('voltSettings.voiceAutoDesc2', "OpenAI with a key, else the Mac"), () => this.voiceModelGroups()),
		);
	}

	/** The voice picker's tabs: OpenAI realtime models, the Mac's recognizer, a custom endpoint. Auto sits under Favorites. */
	private voiceModelGroups(): IProviderGroup[] {
		const realtime = this.configurationService.getValue<string>(AGENT_VOICE_REALTIME_MODEL_SETTING) || AGENT_VOICE_DEFAULT_REALTIME_MODEL;
		const endpointModel = this.configurationService.getValue<string>(AGENT_VOICE_MODEL_SETTING) || 'whisper-1';
		const realtimeModels = AGENT_VOICE_REALTIME_MODELS.includes(realtime) ? AGENT_VOICE_REALTIME_MODELS : [...AGENT_VOICE_REALTIME_MODELS, realtime];
		const option = (ref: string, name: string, family: string, qualifier: string, description: string): IModelOption => ({
			ref, name, qualifier, providerId: family, family, description, optionDescriptors: [], contextWindow: 0,
		});
		const openAi = localize('voltSettings.voiceOpenAiGroup', "OpenAI");
		const mac = localize('voltSettings.voiceMacGroup', "Mac");
		const endpoint = localize('voltSettings.voiceEndpointGroup', "Custom endpoint");
		return [
			{
				family: 'codex', label: openAi, models: realtimeModels.map(model => option(`openai:${model}`, model, 'codex', openAi,
					localize('voltSettings.voiceOpenAiDesc', "Streams to OpenAI's realtime transcription. Needs an OpenAI key."))),
			},
			{
				family: 'local', label: mac, models: [option('system', localize('voltSettings.voiceSystem', "Mac speech recognizer"), 'local', mac,
					localize('voltSettings.voiceSystemDesc', "Apple's on-device speech recognition. No key needed."))],
			},
			{
				// A server glyph: the generic brand's sparkle reads as Auto.
				family: 'generic', label: endpoint, icon: () => renderIcon(Codicon.server), models: [option('endpoint', endpointModel, 'generic', endpoint,
					localize('voltSettings.voiceEndpointOptionDesc2', "The OpenAI-compatible speech-to-text server set under Voice > Dictation, such as a local Whisper."))],
			},
		];
	}

	/** The composer's model picker, bound to a generated-text slot instead of the composer's model. */
	private textGenerationPicker(host: HTMLElement, slot: 'title' | 'git' | 'tab', ariaLabel: string, autoLabel: string, autoDescription: string): void {
		this.modelPicker(host, {
			get: () => this.runtime.getTaskModels()[slot],
			set: ref => void this.runtime.setTaskModel(slot, ref),
		}, ariaLabel, autoLabel, autoDescription);
	}

	/** The composer's model picker, bound to a setting instead of the composer's model. */
	private modelPicker(host: HTMLElement, binding: { get(): string | undefined; set(ref: string | undefined): void }, ariaLabel: string, autoLabel: string, autoDescription: string, models?: () => IProviderGroup[]): void {
		const button = append(host, $('button.volt-agent-model.volt-settings-model')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-haspopup', 'dialog');
		button.setAttribute('aria-label', ariaLabel);
		const picker = this.renderStore.add(this.instantiationService.createInstance(AgentModelPicker, {
			binding: {
				get: binding.get,
				set: binding.set,
				autoLabel,
				autoDescription,
			},
			models,
			position: AnchorPosition.BELOW,
			alignment: AnchorAlignment.RIGHT,
			onDidChange: () => render(),
		}));
		const render = () => {
			button.replaceChildren();
			picker.renderTrigger(button);
			button.appendChild(renderIcon(Codicon.chevronDown));
		};
		render();
		this.renderStore.add(addDisposableListener(button, 'click', () => {
			this.pickerOpen = true;
			picker.show(button, () => {
				if (!this.pickerOpen) {
					return;
				}
				this.pickerOpen = false;
				if (this.renderDeferred) {
					this.renderContent();
				} else {
					button.focus();
				}
			});
		}));
	}

	private renderModes(): void {
		this.pageHead(
			localize('voltSettings.modes', "Modes"),
			localize('voltSettings.modesLead', "What the agent is allowed to do."),
		);
		const list = append(this.target, $('.volt-settings-list'));
		for (const mode of VOLT_MODES) {
			const policy = modePolicy(mode);
			const info = MODE_COPY[mode];
			const row = append(list, $('.volt-settings-mode'));
			const copy = append(row, $('.volt-settings-row-copy'));
			append(copy, $('label')).textContent = info.title;
			append(copy, $('.desc')).textContent = info.body;
			const pills = append(row, $('.volt-settings-pills'));
			this.policyPill(pills, localize('voltSettings.writes', "Writes"), policy.allowWrites);
			this.policyPill(pills, localize('voltSettings.terminal', "Terminal"), policy.allowTerminal);
			this.policyPill(pills, localize('voltSettings.mcp', "MCP"), policy.allowMcp);
		}
	}

	private renderComposer(): void {
		this.pageHead(
			localize('voltSettings.composer', "Composer"),
			localize('voltSettings.composerLead2', "How the prompt box behaves, and what chats do on their own."),
		);
		this.sectionLabel(localize('voltSettings.promptBox', "Prompt box"));
		const group = this.settingsGroup();
		this.settingSwitch(
			group,
			AGENT_PROMPT_HISTORY_SETTING,
			localize('voltSettings.promptHistory', "Load previous prompts with Arrow Up"),
			localize('voltSettings.promptHistoryDesc', "Arrow Up in an empty composer brings back what you sent before, newest first. Arrow Down goes back to newer ones, then to the text you were typing."),
		);
		this.settingSwitch(
			group,
			AGENT_NEW_CHAT_DRAFT_SETTING,
			localize('voltSettings.restoreDraft', "Keep unsent text for a new chat"),
			localize('voltSettings.restoreDraftDesc', "If a new chat was left with text you never sent, New Agent opens it again with the text still in the composer."),
		);

		this.sectionLabel(localize('voltSettings.chatsSection', "Chats"));
		const workflow = this.settingsGroup();
		this.settingSwitch(
			workflow,
			AGENT_KEEP_WORKING_SETTING,
			localize('voltSettings.keepWorking', "Keep working until done"),
			localize('voltSettings.keepWorkingDesc', "When a chat's work stops part way (an error, a crashed or silent agent, Volt restarting), Volt restarts it on its own, waiting longer each time (at most 30 minutes), for as long as it takes. A turn that ends with its plan unfinished keeps going. Stop the chat to end it."),
		);
		const resumeOptions: IVoltDropdownOption<string>[] = [
			{ id: 'subagents', label: localize('voltSettings.resumeSubagents', "Delegated tasks"), description: localize('voltSettings.resumeSubagentsDesc', "Only subagents and delegated tasks"), icon: Codicon.typeHierarchySub },
			{ id: 'all', label: localize('voltSettings.resumeAll', "Every chat"), description: localize('voltSettings.resumeAllDesc', "Every interrupted run carries on"), icon: Codicon.commentDiscussion },
			{ id: 'off', label: localize('voltSettings.resumeOff', "Nothing"), description: localize('voltSettings.resumeOffDesc', "Every interrupted run waits for Resume"), icon: Codicon.circleSlash },
		];
		const resume = this.configurationService.getValue<string>(AGENT_RESUME_AFTER_RESTART_SETTING);
		this.settingRow(
			workflow,
			localize('voltSettings.resumeAfterRestart', "Continue after a restart"),
			localize('voltSettings.resumeAfterRestartDesc', "What keeps working on its own when Volt restarts in the middle of a run. Everything else shows Resume."),
			host => {
				this.dropdown(host, resumeOptions, resume, localize('voltSettings.resumeAfterRestart', "Continue after a restart"), id => void this.configurationService.updateValue(AGENT_RESUME_AFTER_RESTART_SETTING, id), 280);
			},
		);
		this.settingSwitch(
			workflow,
			AGENT_AUTO_RESUME_AFTER_LIMIT_SETTING,
			localize('voltSettings.autoResumeLimit', "Resume chats when usage limits reset"),
			localize('voltSettings.autoResumeLimitDesc', "A chat stopped by a provider's usage limit waits with a countdown and continues where it left off once the limit resets. Without a reset time, Volt checks again with a growing delay."),
		);
		this.settingSwitch(
			workflow,
			AGENT_COMPACT_OLD_THREADS_SETTING,
			localize('voltSettings.compactOld', "Compact old chats before resuming them"),
			localize('voltSettings.compactOldDesc', "A chat with 100K tokens or more that sat idle for over an hour is compacted before your next message, so its whole history is not resent at full price."),
		);
		this.settingSwitch(
			workflow,
			AGENT_HOME_WORKING_SECTION_SETTING,
			localize('voltSettings.workingSection', "Working section"),
			localize('voltSettings.workingSectionDesc', "Chats that are busy fold into a Working section in the sidebar and come back when they finish or need you."),
		);
		const settleOptions: IVoltDropdownOption<string>[] = [0, 1, 3, 7, 14].map(days => ({
			id: String(days),
			label: days === 0 ? localize('voltSettings.settleNever', "Never") : days === 1 ? localize('voltSettings.settleDay', "After 1 day") : localize('voltSettings.settleDays', "After {0} days", days),
		}));
		const settleDays = String(this.configurationService.getValue<number>(AGENT_HOME_AUTO_SETTLE_DAYS_SETTING) ?? 3);
		this.settingRow(
			workflow,
			localize('voltSettings.autoSettle', "Settle idle chats"),
			localize('voltSettings.autoSettleDesc', "Move a chat to Settled after it goes this long without a message from you. Each chat's Auto-settle switch can keep it out."),
			host => {
				this.dropdown(host, settleOptions, settleDays, localize('voltSettings.autoSettle', "Settle idle chats"), days => void this.configurationService.updateValue(AGENT_HOME_AUTO_SETTLE_DAYS_SETTING, Number(days)));
			},
		);
	}

	/** A row whose switch flips a boolean setting; the page re-renders when the setting changes. */
	private settingSwitch(parent: HTMLElement, key: string, title: string, desc: string): void {
		const on = this.configurationService.getValue<boolean>(key) !== false;
		this.settingRow(parent, title, desc, host => this.switch(host, on, title, () => {
			void this.configurationService.updateValue(key, !on);
		}));
	}

	private policyPill(parent: HTMLElement, label: string, allowed: boolean): void {
		const pill = append(parent, $(`span.volt-settings-pill.${allowed ? 'on' : 'off'}`));
		pill.textContent = label;
	}

	/**
	 * A page a feature module draws with the editor's rows (Code Intelligence: instant grep's code
	 * index and the language servers agents use, contrib/voltCodeIntelligence). Its module loads on
	 * the first visit if it hasn't yet.
	 */
	private renderModulePage(section: SettingsSection): Promise<void> {
		const generation = this.renderGeneration;
		const store = this.renderStore;
		return this.modules.part('settingsKitPage', section).then(part => {
			if (!part || generation !== this.renderGeneration || this.section !== section || store.isDisposed) {
				return;
			}
			part.render(this.instantiationService, this.pageKit(section));
			this.scheduleScrollSync();
		});
	}

	/** This editor's rows, for a page drawn elsewhere. */
	private pageKit(section: SettingsSection): IVoltSettingsPageKit {
		return {
			store: this.renderStore,
			pageHead: (title, lead) => void this.pageHead(title, lead),
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === section,
		};
	}

	/** Scratch and the design canvas: on/off, new boards, drawing style, history (canvasScratchPage.ts). */
	private renderCanvasScratch(): void {
		this.instantiationService.createInstance(CanvasScratchPage, {
			store: this.renderStore,
			pageHead: (title, lead) => void this.pageHead(title, lead),
			sectionLabel: label => this.sectionLabel(label),
			sectionHint: text => void (append(this.target, $('.volt-settings-section-hint')).textContent = text),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
			dropdown: (parent, options, value, label, onChange) => this.dropdown(parent, options, value, label, onChange),
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === 'canvas',
		}).render();
	}

	/** Layout, look, every look token, the Playground and ~/.volt/customize (customizeVoltPage.ts). */
	private renderCustomizeVolt(): Promise<void> {
		return this.instantiationService.createInstance(CustomizeVoltPage, {
			store: this.renderStore,
			pageHead: (title, lead) => void this.pageHead(title, lead),
			sectionLabel: label => this.sectionLabel(label),
			sectionHint: text => void (append(this.target, $('.volt-settings-section-hint')).textContent = text),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
			dropdown: (host, options, value, ariaLabel, onChange, width) => this.dropdown(host, options, value, ariaLabel, onChange, width),
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === 'customizeVolt',
		}).render().finally(() => this.scheduleScrollSync());
	}

	/** Pull request links and reviews, attribution, branch names and code hosts (gitPage.ts). */
	private renderGit(): void {
		this.instantiationService.createInstance(GitPage, this.gitPageKit('git')).render();
	}

	/** The blocks the Git and Integrations pages are drawn with. */
	private gitPageKit(section: SettingsSection): IGitPageKit {
		return {
			store: this.renderStore,
			pageHead: (title, lead) => void this.pageHead(title, lead),
			sectionLabel: label => this.sectionLabel(label),
			sectionHint: text => void (append(this.target, $('.volt-settings-section-hint')).textContent = text),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
			select: (parent, options, selected, label, onSelect) => {
				const choices = options.map((text, index) => ({ id: String(index), label: text }));
				this.dropdown(parent, choices, String(Math.max(0, selected)), label, id => onSelect(Number(id)));
			},
			input: (parent, value, placeholder, label, onCommit) => {
				const box = this.renderStore.add(new InputBox(append(parent, $('.volt-settings-input')), this.contextViewService, {
					placeholder,
					ariaLabel: label,
					inputBoxStyles: this.inputBoxStyles(),
				}));
				box.value = value;
				this.renderStore.add(addDisposableListener(box.inputElement, 'change', () => onCommit(box.value)));
			},
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === section,
		};
	}

	/** An (i) after a row's title with more about it on hover. */
	private titleInfo(row: HTMLElement, text: string): void {
		const label = row.querySelector('label');
		if (label) {
			const info = append(label, $('span.volt-settings-title-info'));
			info.appendChild(renderIcon(Codicon.info));
			setAgentTooltip(info, text);
		}
	}

	/** A small tag after a row's title, such as BETA. */
	private titleBadge(row: HTMLElement, text: string): void {
		const label = row.querySelector('label');
		if (label) {
			append(label, $('span.volt-settings-title-badge')).textContent = text;
		}
	}

	private renderTab(): void {
		this.pageHead(
			localize('voltSettings.tab', "Tab & Prediction"),
			localize('voltSettings.tabLead2', "Ghost text wherever you type: code in any editor, the next words in the agent composer. Tab accepts."),
		);
		const settings = this.prediction.getSettings();

		// Cursor's Tab page: one switch per behavior, then the files Tab stays out of.
		const tab = this.settingsGroup();
		const toggle = (key: TabToggle, title: string, desc: string) => this.settingRow(tab, title, desc, host => this.switch(host, settings[key], title, () => {
			const update: Partial<IPredictionSettings> = {};
			update[key] = !settings[key];
			this.prediction.updateSettings(update);
			this.renderContent();
		}));
		toggle('enabled', localize('voltSettings.voltTab', "Volt Tab"), localize('voltSettings.voltTabDesc', "Context-aware, multi-line suggestions around your cursor based on recent edits"));
		const partial = toggle('partialAccepts', localize('voltSettings.partialAccepts', "Partial Accepts"), localize('voltSettings.partialAcceptsDesc', "Accept the next word of a suggestion via {0}", isMacintosh ? '\u2318\u2192' : 'Ctrl+\u2192'));
		this.titleInfo(partial, localize('voltSettings.partialAcceptsInfo', "Each press takes one more word of the suggestion; Tab still takes all of it. Off, the key moves the cursor as usual."));
		toggle('inComments', localize('voltSettings.tabInComments', "Suggestions While Commenting"), localize('voltSettings.tabInCommentsDesc', "Allow Tab to trigger while in a comment region"));
		toggle('whitespaceOnly', localize('voltSettings.tabWhitespace', "Whitespace-Only Suggestions"), localize('voltSettings.tabWhitespaceDesc', "Suggest edits like new lines and indentation that modify whitespace only"));
		toggle('autoImport', localize('voltSettings.tabImports', "Imports"), localize('voltSettings.tabImportsDesc', "Automatically import necessary modules for TypeScript"));
		const python = toggle('autoImportPython', localize('voltSettings.tabPythonImports', "Auto Import for Python"), localize('voltSettings.tabPythonImportsDesc', "Enable auto import for Python. This is a beta feature."));
		this.titleBadge(python, localize('voltSettings.beta', "BETA"));
		this.settingRow(
			tab,
			localize('voltSettings.tabIgnoredFiles', "Ignored Files"),
			localize('voltSettings.tabIgnoredFilesDesc', "Glob patterns for files where Volt Tab will not suggest"),
			host => {
				const globInput = this.renderStore.add(new InputBox(append(host, $('.volt-settings-input.wide')), this.contextViewService, {
					placeholder: localize('voltSettings.tabIgnoredFilesPlaceholder', "e.g., *.md, **/generated/**"),
					ariaLabel: localize('voltSettings.tabIgnoredFiles', "Ignored Files"),
					inputBoxStyles: this.inputBoxStyles(),
				}));
				globInput.value = settings.disabledGlobs.join(', ');
				this.renderStore.add(addDisposableListener(globInput.inputElement, 'change', () => {
					this.prediction.updateSettings({ disabledGlobs: globInput.value.split(',').map(glob => glob.trim()).filter(Boolean) });
				}));
			},
		);

		this.sectionLabel(localize('voltSettings.editorPrediction', "Editors"));
		const editors = this.settingsGroup();
		this.predictionModelRow(editors);
		const modeOptions: IVoltDropdownOption<'eager' | 'subtle'>[] = [
			{ id: 'eager', label: localize('voltSettings.tabEager', "Eager") },
			{ id: 'subtle', label: localize('voltSettings.tabSubtle', "Subtle") },
		];
		this.settingRow(
			editors,
			localize('voltSettings.tabMode', "Prediction mode"),
			localize('voltSettings.tabModeDesc', "Eager predicts while you type. Subtle only predicts on the explicit trigger (Alt+\\)."),
			host => this.dropdown(host, modeOptions, settings.mode === 'subtle' ? 'subtle' : 'eager', localize('voltSettings.tabMode', "Prediction mode"), mode => this.prediction.updateSettings({ mode })),
		);
		this.settingRow(
			editors,
			localize('voltSettings.tabDebounce', "Debounce"),
			localize('voltSettings.tabDebounceDesc', "Extra wait before a model request is sent. Lower is snappier; higher saves tokens while typing fast."),
			host => this.stepper(host, String(settings.debounceMs), localize('voltSettings.ms', "ms"), ms => {
				const clamped = Math.max(0, Math.min(2000, Math.round(ms)));
				this.prediction.updateSettings({ debounceMs: clamped });
				return clamped;
			}, 25),
		);

		this.sectionLabel(localize('voltSettings.composerPrediction', "Agent composer"));
		const composer = this.settingsGroup();
		this.settingRow(
			composer,
			localize('voltSettings.composerGhost', "Predict the message"),
			localize('voltSettings.composerGhostDesc', "While you type to the agent: the rest of the word and the next words from your own prompts at once, then the rest of the sentence from the prediction model, which reads the chat and the clipboard."),
			host => this.switch(host, settings.composer, localize('voltSettings.composerGhost', "Predict the message"), () => {
				this.prediction.updateSettings({ composer: !settings.composer });
				this.renderContent();
			}),
		);
		this.settingRow(
			composer,
			localize('voltSettings.composerPause', "Pause before the model"),
			localize('voltSettings.composerPauseDesc', "How long the typing stops before the prediction model is asked to finish the sentence. Suggestions from your prompts never wait."),
			host => this.stepper(host, String(settings.composerDelayMs), localize('voltSettings.ms', "ms"), ms => {
				const clamped = Math.max(0, Math.min(5000, Math.round(ms)));
				this.prediction.updateSettings({ composerDelayMs: clamped });
				return clamped;
			}, 100),
		);
	}

	/**
	 * Voice: everything Volt says and hears. Voice chat's rows come from its module (when the
	 * feature is on); Read Aloud, the voices on this computer and dictation are the editor's own.
	 */
	private async renderVoice(): Promise<void> {
		const generation = this.renderGeneration;
		const store = this.renderStore;
		this.pageHead(
			localize('voltSettings.voice', "Voice"),
			localize('voltSettings.voiceLead', "How Volt speaks and listens: voice chat with your agents, replies read aloud, the voices that run on this computer, and dictation."),
		);
		const part = await this.modules.part('settingsKitPage', 'voice').catch(() => undefined);
		if (generation !== this.renderGeneration || this.section !== 'voice' || store.isDisposed) {
			return;
		}
		part?.render(this.instantiationService, {
			store,
			// The page has its head already.
			pageHead: () => { },
			sectionLabel: label => this.sectionLabel(label),
			settingsGroup: () => this.settingsGroup(),
			settingRow: (parent, title, desc, renderControl) => this.settingRow(parent, title, desc, renderControl),
			toggle: (parent, on, label, onClick) => void this.switch(parent, on, label, onClick),
			stepper: (parent, valueText, unit, onCommit, step) => this.stepper(parent, valueText, unit, onCommit, step),
			rerender: () => this.renderContent(),
			isCurrent: () => this.section === 'voice',
		});
		this.readAloudRows();
		this.localVoiceRows();
		this.dictationRows();
		this.scheduleScrollSync();
	}

	/** Dictation in the composer: who transcribes, the cleanup pass, a custom endpoint. */
	private dictationRows(): void {
		const settings = this.prediction.getSettings();
		this.sectionLabel(localize('voltSettings.dictation', "Dictation"));
		const voice = this.settingsGroup();
		this.voiceModelRow(voice);
		this.settingRow(
			voice,
			localize('voltSettings.voiceCleanup', "Clean up dictation"),
			localize('voltSettings.voiceCleanupDesc', "The prediction model fixes punctuation, misheard names and spoken code ('agent editor dot ts' -> agentEditor.ts) and drops filler words before the text goes in. When it takes more than a few seconds, the text goes in as heard."),
			host => this.switch(host, settings.voice, localize('voltSettings.voiceCleanup', "Clean up dictation"), () => {
				this.prediction.updateSettings({ voice: !settings.voice });
				this.renderContent();
			}),
		);
		this.textSettingRow(voice, AGENT_VOICE_ENDPOINT_SETTING, localize('voltSettings.voiceEndpoint', "Transcription endpoint"), localize('voltSettings.voiceEndpointDesc', "Base URL of an OpenAI-compatible speech-to-text server for the custom endpoint, such as http://localhost:8000/v1."));
		this.textSettingRow(voice, AGENT_VOICE_MODEL_SETTING, localize('voltSettings.voiceEndpointModel', "Endpoint model"), localize('voltSettings.voiceEndpointModelDesc', "The model name the custom endpoint takes, such as whisper-1."));
	}

	private readAloudOptions(): { voice: string | undefined; rate: number; localVoices: IVoltLocalVoiceService } {
		return {
			voice: this.configurationService.getValue<string>(AGENT_READ_ALOUD_VOICE_SETTING) || undefined,
			rate: clampReadAloudSpeed(this.configurationService.getValue(AGENT_READ_ALOUD_SPEED_SETTING)),
			localVoices: this.localVoices,
		};
	}

	private playReadAloudSample(): void {
		void agentReadAloud.read(getWindow(this.container), 'settings-preview', localize('voltSettings.readAloudSample', "This is how I sound when I read a reply to you."), this.readAloudOptions());
	}

	/** Read Aloud: which voice reads a reply (a system voice or a downloaded one), how fast, and a button to hear it. */
	private readAloudRows(): void {
		const win = getWindow(this.container);
		if (!canReadAloud(win)) {
			return;
		}
		this.sectionLabel(localize('voltSettings.readAloud', "Read aloud"));
		const group = this.settingsGroup();
		const store = this.renderStore;
		const voiceLabel = localize('voltSettings.readAloudVoice', "Voice");
		const picked = () => this.configurationService.getValue<string>(AGENT_READ_ALOUD_VOICE_SETTING) || '';
		const pick = (voice: string) => this.configurationService.updateValue(AGENT_READ_ALOUD_VOICE_SETTING, voice);

		// Drawn again when downloaded voices arrive or go.
		let voiceHost: HTMLElement | undefined;
		let ready: LocalVoiceModelId[] = [];
		const drawVoices = async () => {
			const host = voiceHost;
			const voices = await readAloudVoices(win);
			if (!host || store.isDisposed || !host.isConnected) {
				return;
			}
			host.replaceChildren();
			// Unset reads with the first downloaded voice (as calls do): show that one, not "System default".
			const current = picked() || (pickLocalVoice(undefined, ready)?.ref ?? READ_ALOUD_SYSTEM_VOICE);
			const options: IVoltDropdownOption<string>[] = [{ id: READ_ALOUD_SYSTEM_VOICE, label: localize('voltSettings.readAloudSystemVoice', "System default") }];
			const seen = new Set<string>([READ_ALOUD_SYSTEM_VOICE]);
			for (const voice of LOCAL_VOICES) {
				if (ready.includes(voice.model)) {
					seen.add(voice.ref);
					options.push({ id: voice.ref, label: voice.name, description: localVoiceDescription(voice) });
				}
			}
			// The interface language's system voices, plus the picked one whatever it speaks.
			const language = win.navigator.language.slice(0, 2).toLowerCase();
			for (const candidate of [...voices].sort((a, b) => a.name.localeCompare(b.name))) {
				if (seen.has(candidate.name) || (candidate.name !== current && !candidate.lang.toLowerCase().startsWith(language))) {
					continue;
				}
				seen.add(candidate.name);
				options.push({ id: candidate.name, label: candidate.name, description: candidate.lang });
			}
			// A downloaded voice whose model is gone reads with the system's voice, and shows as that.
			if (current && !seen.has(current) && !localVoice(current)) {
				seen.add(current);
				options.push({ id: current, label: current });
			}
			this.dropdown(host, options, seen.has(current) ? current : READ_ALOUD_SYSTEM_VOICE, voiceLabel, value => void pick(value).then(() => this.playReadAloudSample()));
			const listen = append(host, $('button.volt-agent-footer-btn')) as HTMLButtonElement;
			const listenLabel = localize('voltSettings.readAloudPreview', "Play a sample");
			listen.setAttribute('aria-label', listenLabel);
			setAgentTooltip(listen, listenLabel);
			listen.appendChild(renderIcon(Codicon.unmute));
			store.add(addDisposableListener(listen, 'click', () => this.playReadAloudSample()));
		};
		this.settingRow(
			group,
			voiceLabel,
			localize('voltSettings.readAloudVoiceDesc2', "Reads an agent's reply when you press Read Aloud under it, and speaks in voice chats on this computer. The system's voices need no download; the voices below sound far more like a person."),
			host => {
				voiceHost = host;
				void drawVoices();
			},
		);
		const refresh = () => this.localVoices.getStates().then(states => {
			const next = readyLocalVoiceModels(states);
			if (!store.isDisposed && next.join() !== ready.join()) {
				ready = next;
				void drawVoices();
			}
		}, () => undefined);
		void refresh();
		store.add(this.localVoices.onDidChangeState(state => {
			if (state.status === 'ready' || state.status === 'absent') {
				void refresh();
			}
		}));
		// Picked elsewhere (the call's menu, the voice chat row): the dropdown follows.
		store.add(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENT_READ_ALOUD_VOICE_SETTING)) {
				void drawVoices();
			}
		}));
		const speed = this.readAloudOptions().rate;
		const speedLabel = localize('voltSettings.readAloudSpeed', "Speed");
		const speedId = (value: number) => String(value);
		const speeds = AGENT_READ_ALOUD_SPEEDS.includes(speed) ? AGENT_READ_ALOUD_SPEEDS : [...AGENT_READ_ALOUD_SPEEDS, speed].sort((a, b) => a - b);
		this.settingRow(
			group,
			speedLabel,
			localize('voltSettings.readAloudSpeedDesc', "How fast replies are read."),
			host => this.dropdown(host, speeds.map(value => ({ id: speedId(value), label: `${value}×` })), speedId(speed), speedLabel, value => {
				void this.configurationService.updateValue(AGENT_READ_ALOUD_SPEED_SETTING, Number(value));
			}),
		);
	}

	/** The voices that run on this computer: a download row per speech model, where they can run (the desktop app, a platform with a runtime). */
	private localVoiceRows(): void {
		const store = this.renderStore;
		const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);
		const picked = () => this.configurationService.getValue<string>(AGENT_READ_ALOUD_VOICE_SETTING) || '';
		const pick = (voice: string) => this.configurationService.updateValue(AGENT_READ_ALOUD_VOICE_SETTING, voice);
		this.sectionLabel(localize('voltSettings.localVoicesSection', "Voices on this computer"));
		const group = this.settingsGroup();
		// The whole section (its title too) shows only where the voices can run.
		const section = group.parentElement?.parentElement ?? group;
		section.style.display = 'none';
		const states = new Map<LocalVoiceModelId, ILocalVoiceState>();
		const shows = new Map<LocalVoiceModelId, (state: ILocalVoiceState) => void>();
		const readyModels = () => LOCAL_VOICE_MODEL_IDS.filter(model => states.get(model)?.status === 'ready');

		for (const model of LOCAL_VOICE_MODEL_IDS) {
			const count = LOCAL_VOICES.filter(voice => voice.model === model).length;
			const row = this.settingRow(group, localVoiceModelLabel(model), undefined, host => {
				host.classList.add('volt-settings-update-control');
				const status = append(host, $('span.volt-settings-update-status'));
				const button = store.add(createVoltButton(host));
				shows.set(model, next => {
					states.set(model, next);
					if (next.status !== 'unsupported') {
						section.style.display = '';
					}
					const desc = row.querySelector('.desc');
					if (desc) {
						desc.textContent = model === 'supertonic'
							? localize('voltSettings.supertonicDesc', "Supertonic: {0} English voices that start speaking at once, even on a slow machine. A {1} MB download; what is read never leaves this computer.", count, megabytes(next.totalBytes))
							: localize('voltSettings.kokoroDesc', "Kokoro: {0} English voices, American and British, with the most natural delivery. Slower: each sentence takes a second or more to prepare. A {1} MB download.", count, megabytes(next.totalBytes));
					}
					button.enabled = next.status !== 'installing';
					switch (next.status) {
						case 'downloading':
							status.textContent = localize('voltSettings.localVoicesDownloading', "{0} of {1} MB", megabytes(next.receivedBytes ?? 0), megabytes(next.totalBytes));
							button.label = localize('voltSettings.localVoicesCancel', "Cancel");
							break;
						case 'installing':
							status.textContent = localize('voltSettings.localVoicesInstalling', "Unpacking");
							button.label = localize('voltSettings.localVoicesCancel', "Cancel");
							break;
						case 'ready':
							status.textContent = localize('voltSettings.localVoicesReady', "Downloaded");
							button.label = localize('voltSettings.localVoicesRemove', "Remove");
							break;
						default:
							status.textContent = next.error ?? '';
							button.label = localize('voltSettings.localVoicesDownload', "Download");
					}
				});
				store.add(button.onDidClick(() => {
					switch (states.get(model)?.status) {
						case 'absent':
							// A download picks one of its voices and lets it speak: that is what was just asked for.
							void this.localVoices.install(model).then(async () => {
								if (localVoice(picked())?.model !== model) {
									await pick(DEFAULT_LOCAL_VOICES[model]);
								}
								if (!store.isDisposed) {
									this.playReadAloudSample();
								}
							}, () => undefined /* shown in the row */);
							break;
						case 'downloading':
							void this.localVoices.cancelInstall(model);
							break;
						case 'ready':
							agentReadAloud.stop();
							void this.localVoices.remove(model).then(() => {
								if (localVoice(picked())?.model === model) {
									return pick(pickLocalVoice(undefined, readyModels().filter(id => id !== model))?.ref ?? '');
								}
								return undefined;
							});
							break;
					}
				}));
			});
			append(row.querySelector('.volt-settings-row-copy') ?? row, $('.desc'));
		}
		store.add(this.localVoices.onDidChangeState(state => shows.get(state.model)?.(state)));
		void this.localVoices.getStates().then(all => {
			if (store.isDisposed) {
				return;
			}
			for (const state of all) {
				if (!states.has(state.model)) {
					shows.get(state.model)?.(state);
				}
			}
			this.scheduleScrollSync();
		}, () => undefined);
	}

	/** A text input bound to a string setting, saved when it changes. */
	private textSettingRow(group: HTMLElement, key: string, title: string, desc: string): void {
		this.settingRow(group, title, desc, host => {
			const input = this.renderStore.add(new InputBox(append(host, $('.volt-settings-input.wide')), this.contextViewService, {
				ariaLabel: title,
				inputBoxStyles: this.inputBoxStyles(),
			}));
			input.value = this.configurationService.getValue<string>(key) ?? '';
			this.renderStore.add(addDisposableListener(input.inputElement, 'change', () => {
				void this.configurationService.updateValue(key, input.value.trim());
			}));
		});
	}

	/** Cleanup limits for the checkouts in ~/.volt/worktrees, as Cursor's Worktrees settings. */
	private renderWorktrees(): void {
		this.pageHead(
			localize('voltSettings.worktrees', "Worktrees"),
			localize('voltSettings.worktreesLead', "Checkouts Volt makes in ~/.volt/worktrees for chats that run in a new worktree."),
		);
		this.sectionLabel(localize('voltSettings.worktreesCleanup', "Cleanup"));
		append(this.target, $('.volt-settings-section-hint')).textContent = localize('voltSettings.worktreesCleanupHint', "Volt periodically removes old worktrees to free disk space. Tune how aggressively cleanup runs. Worktrees with uncommitted changes or a running agent are never removed, and a chat gets its worktree back from its branch on the next message.");
		const cleanup = this.settingsGroup();
		this.settingRow(
			cleanup,
			localize('voltSettings.maxWorktrees', "Max Worktrees"),
			localize('voltSettings.maxWorktreesDesc', "Maximum number of Volt-managed worktrees to retain across all projects. Older worktrees are removed first."),
			host => this.stepper(host, String(clampWorktreeMaxCount(this.configurationService.getValue(WORKTREE_MAX_COUNT_SETTING))), '', count => {
				const next = clampWorktreeMaxCount(count);
				void this.configurationService.updateValue(WORKTREE_MAX_COUNT_SETTING, next);
				return next;
			}, 1),
		);
		this.settingRow(
			cleanup,
			localize('voltSettings.maxWorktreeSize', "Max Total Size (GB)"),
			localize('voltSettings.maxWorktreeSizeDesc', "Maximum total size in GB across all Volt-managed worktrees. Set to 0 to disable the size limit."),
			host => this.stepper(host, String(clampWorktreeMaxSizeGB(this.configurationService.getValue(WORKTREE_MAX_SIZE_GB_SETTING))), '', gb => {
				const next = clampWorktreeMaxSizeGB(gb);
				void this.configurationService.updateValue(WORKTREE_MAX_SIZE_GB_SETTING, next);
				return next;
			}, 5),
		);

		this.sectionLabel(localize('voltSettings.managedWorktrees', "Volt-Managed Worktrees"));
		this.settingRow(
			this.settingsGroup(),
			localize('voltSettings.worktreeStorage', "Disk use"),
			localize('voltSettings.worktreeStorageDesc', "See each worktree's size, which chat it belongs to, and clean up now."),
			host => {
				const open = this.renderStore.add(createVoltButton(host, 'secondary'));
				open.label = localize('voltSettings.openStorage', "Open Storage");
				this.renderStore.add(open.onDidClick(() => this.setSection('storage')));
			},
		);
	}

	/** Settings, Access (sandbox P4): every subject's permissions, revocable, and the history (contrib/voltSecurity). */
	private renderAccess(): void {
		this.pageHead(
			localize('voltSettings.access', "Access"),
			localize('voltSettings.accessLead', "What extensions, Volt's built-in features and chats may do beyond their sandbox, and what they did lately."),
		);
		this.instantiationService.createInstance(AccessPageSection, this.securityKit('access')).render();
	}

	/** What the Security and Access sections draw with. */
	private securityKit(section: SettingsSection): ISandboxWorkloadsKit {
		return {
			store: this.renderStore,
			sectionLabel: label => this.sectionLabel(label),
			sectionHint: text => void (append(this.target, $('.volt-settings-section-hint')).textContent = text),
			settingsGroup: () => this.settingsGroup(),
			isCurrent: () => this.section === section,
		};
	}

	private renderSecurity(): void {
		this.pageHead(
			localize('voltSettings.security', "Security"),
			localize('voltSettings.securityLead', "Where keys are stored and what the agent is allowed to run."),
		);

		this.settingRow(
			this.settingsGroup(),
			localize('voltSettings.secrets', "Secrets"),
			localize('voltSettings.securityBody', "API keys are stored in OS secret storage, never in settings.json."),
		);

		// Every sandboxed process with its attestation, policy and resources (contrib/voltSecurity).
		this.instantiationService.createInstance(SandboxWorkloadsSection, this.securityKit('security')).render();
		// What holds permissions and what was denied lately, in one line; the Access page has the rest (P4).
		this.instantiationService.createInstance(PermissionsSummarySection, this.securityKit('security'), () => this.setSection('access')).render();

		this.sectionLabel(localize('voltSettings.projectRules', "Project rules"));
		append(this.target, $('.volt-settings-section-hint')).textContent = localize('voltSettings.projectRulesDesc', "Explicit deny rules still win under Full access. Format: action resource effect.");
		this.renderRuleEditor();

		this.sectionLabel(localize('voltSettings.savedApprovals', "Saved approvals"));
		const saved = this.runtime.listSavedApprovals();
		if (!saved.length) {
			this.empty(localize('voltSettings.noSavedApprovals', "No always-allow rules yet."));
		} else {
			const list = append(this.target, $('.volt-settings-list'));
			saved.forEach((rule, index) => {
				const row = append(list, $('.volt-settings-card'));
				append(append(row, $('.volt-settings-card-copy')), $('div.title')).textContent = `${rule.action} ${rule.resource} -> ${rule.effect}`;
				const revoke = this.renderStore.add(createVoltButton(row, 'danger'));
				revoke.label = localize('voltSettings.revoke', "Revoke");
				this.renderStore.add(revoke.onDidClick(() => void this.runtime.revokeSavedApproval(index)));
			});
		}

		this.sectionLabel(localize('voltSettings.recentDecisions', "Recent decisions"));
		const receipts = this.runtime.listReceipts().slice(-12).reverse();
		if (!receipts.length) {
			this.empty(localize('voltSettings.noReceipts', "No access decisions recorded in this session."));
		} else {
			const list = append(this.target, $('.volt-settings-list'));
			for (const receipt of receipts) {
				const row = append(list, $('.volt-settings-card'));
				const copy = append(row, $('.volt-settings-card-copy'));
				append(copy, $('div.title')).textContent = `${receipt.action} ${receipt.resource}`;
				append(copy, $('.meta')).textContent = localize(
					'voltSettings.receipt',
					"{0} - {1} - {2}",
					receipt.decision,
					receipt.risk,
					receipt.policySource,
				);
			}
		}
	}

	private renderRuleEditor(): void {
		const rules = this.runtime.listProjectRules();
		const form = append(this.target, $('.volt-settings-form'));
		append(form, $('label.volt-settings-form-title')).textContent = localize('voltSettings.addRuleTitle', "Add a rule");
		const action = this.labeledInput(form, localize('voltSettings.ruleAction', "Action"), 'shell');
		const resource = this.labeledInput(form, localize('voltSettings.ruleResource', "Resource"), 'git push --force*');
		const effectHost = append(form, $('.volt-settings-field'));
		append(effectHost, $('label')).textContent = localize('voltSettings.ruleEffect', "Effect");
		let effect: IPermissionRule['effect'] = 'deny';
		this.dropdown(append(effectHost, $('.volt-settings-control')), [
			{ id: 'deny', label: localize('voltSettings.ruleDeny', "Deny"), icon: Codicon.circleSlash },
			{ id: 'ask', label: localize('voltSettings.ruleAsk', "Ask"), icon: Codicon.question },
			{ id: 'allow', label: localize('voltSettings.ruleAllow', "Allow"), icon: Codicon.check },
		], effect, localize('voltSettings.ruleEffect', "Effect"), next => { effect = next; });
		const actions = append(form, $('.volt-settings-actions'));
		const add = this.renderStore.add(createVoltButton(actions, 'primary'));
		add.label = localize('voltSettings.addRule', "Add rule");
		this.renderStore.add(add.onDidClick(() => {
			const next = [...rules, { action: action.value.trim() || '*', resource: resource.value.trim() || '*', effect, source: 'project' as const }];
			void this.runtime.setProjectRules(next);
		}));
		if (rules.length) {
			const list = append(this.target, $('.volt-settings-list'));
			for (const [index, rule] of rules.entries()) {
				const row = append(list, $('.volt-settings-card'));
				append(append(row, $('.volt-settings-card-copy')), $('div.title')).textContent = `${rule.action} ${rule.resource} -> ${rule.effect}`;
				const remove = this.renderStore.add(createVoltButton(row, 'danger'));
				remove.label = localize('voltSettings.removeRule', "Remove");
				this.renderStore.add(remove.onDidClick(() => {
					void this.runtime.setProjectRules(rules.filter((_, i) => i !== index));
				}));
			}
		}
	}

	private switch(parent: HTMLElement, on: boolean, label: string, onClick: () => void): HTMLButtonElement {
		const toggle = append(parent, $('button.volt-settings-toggle')) as HTMLButtonElement;
		toggle.classList.toggle('on', on);
		toggle.setAttribute('role', 'switch');
		toggle.setAttribute('aria-checked', String(on));
		toggle.setAttribute('aria-label', label);
		this.renderStore.add(addDisposableListener(toggle, 'click', onClick));
		return toggle;
	}

	private field(parent: HTMLElement, title: string, render: (host: HTMLElement) => void): HTMLElement {
		const field = append(parent, $('.volt-settings-field'));
		append(field, $('label')).textContent = title;
		const host = append(field, $('.volt-settings-control'));
		render(host);
		return field;
	}

	private labeledInput(parent: HTMLElement, title: string, placeholder: string, type: 'text' | 'password' = 'text'): InputBox {
		let box!: InputBox;
		this.field(parent, title, host => {
			box = this.renderStore.add(new InputBox(host, this.contextViewService, {
				placeholder,
				ariaLabel: title,
				type,
				inputBoxStyles: this.inputBoxStyles(),
			}));
		});
		return box;
	}

	/** Volt's dropdown pill, bound to the page: it goes away with the next render. */
	private dropdown<T extends string>(host: HTMLElement, options: readonly IVoltDropdownOption<T>[], value: T, ariaLabel: string, onChange: (value: T) => void, width?: number): void {
		createVoltDropdown(host, this.contextViewService, { options, value, ariaLabel, onChange, width }, this.renderStore);
	}

	private inputBoxStyles() {
		return getInputBoxStyle({
			inputBackground: settingsTextInputBackground,
			inputForeground: settingsTextInputForeground,
			inputBorder: settingsTextInputBorder,
		});
	}

	override async setInput(input: VoltSettingsEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested && this.input === input) {
			this.syncPresentation();
			if (this.group.activeEditor === input) {
				this.renderContent();
			}
		}
	}

	override clearInput(): void {
		super.clearInput();
		this.syncPresentation();
	}

	override layout(_dimension: Dimension): void {
		this.scheduleScrollSync();
		this.layoutCustomize();
	}
}

function describeUpdateState(state: UpdateState): string {
	switch (state.type) {
		case StateType.Disabled:
			return state.reason === DisablementReason.NotBuilt
				? localize('voltSettings.updatesDev', "Updates are off in development builds.")
				: localize('voltSettings.updatesOff', "Updates are turned off.");
		case StateType.CheckingForUpdates: return localize('voltSettings.updatesChecking', "Checking…");
		case StateType.AvailableForDownload: return localize('voltSettings.updatesAvailable', "{0} is available.", state.update.productVersion ?? '');
		case StateType.Downloading: return localize('voltSettings.updatesDownloading', "Downloading…");
		case StateType.Downloaded:
		case StateType.Updating: return localize('voltSettings.updatesInstalling', "Installing…");
		case StateType.Ready: return localize('voltSettings.updatesReady', "Restart to update to {0}.", state.update.productVersion ?? '');
		case StateType.Idle: return state.error ? localize('voltSettings.updatesError', "The last check failed.") : '';
		default: return '';
	}
}

/** The status line under Lid-Closed Mode: whether it can hold, whether it holds now, and what went wrong. */
function describeLidClosedMode(state: IAwakeState | undefined): string {
	if (!state) {
		return localize('voltSettings.lidChecking', "Checking this computer…");
	}
	const parts: string[] = [];
	switch (state.lid.kind) {
		case 'ready':
			parts.push(state.tier === 'lid'
				? localize('voltSettings.lidOn', "On now: agents are working, so closing the lid won't put the computer to sleep.")
				: localize('voltSettings.lidReady', "Ready. It turns on by itself whenever agents are working."));
			break;
		case 'needsSetup':
		case 'foreign':
			parts.push(state.lid.detail);
			break;
		case 'unsupported':
			parts.push(localize('voltSettings.lidUnsupported', "Not available: {0}", state.lid.detail));
			break;
		case 'checking':
			parts.push(localize('voltSettings.lidChecking', "Checking this computer…"));
			break;
	}
	if (state.blockedBy === 'battery') {
		parts.push(localize('voltSettings.lidBattery', "Paused: the battery is low."));
	} else if (state.blockedBy === 'thermal') {
		parts.push(localize('voltSettings.lidThermal', "Paused: the computer is too hot."));
	} else if (state.blockedBy === 'cap') {
		parts.push(localize('voltSettings.lidCap', "Paused: agents hit the time limit."));
	}
	if (state.lastError) {
		parts.push(localize('voltSettings.lidLastError', "Last problem: {0}", state.lastError));
	}
	return parts.join(' ');
}

/**
 * A page a feature module draws in Volt Settings (Skills & Plugins, Automations): made with the
 * module on first visit and kept; it goes when the module unloads (the extension was disabled), and
 * the next visit loads it again.
 */
class VoltSettingsModulePage<M, P extends IVoltEmbeddedEditorPage = IVoltEmbeddedEditorPage> extends Disposable {

	private page: P | undefined;
	private loading: Promise<P | undefined> | undefined;

	constructor(
		private readonly modules: IVoltFeatureModuleService,
		private readonly logService: ILogService,
		private readonly feature: string,
		private readonly host: HTMLElement,
		private readonly create: (module: M) => P,
		/** Whether the page is the one showing. */
		private readonly showing: () => boolean,
	) {
		super();
		this._register(modules.onDidChange(feature => {
			if (feature === this.feature && !modules.isActive(feature)) {
				this.page = undefined;
			}
		}));
		this._register(toDisposable(() => this.page?.dispose()));
	}

	show(): void {
		if (this.page) {
			this.page.setVisible(true);
			this.layout();
			return;
		}
		void this.load();
	}

	/** The page, loading its module and making it first if needed; undefined if the module didn't load. */
	load(): Promise<P | undefined> {
		if (this.page) {
			return Promise.resolve(this.page);
		}
		this.loading ??= this.modules.activate<IVoltFeatureModule & M>(this.feature).then(module => {
			this.loading = undefined;
			if (!module || this._store.isDisposed) {
				return undefined;
			}
			if (!this.page) {
				this.page = this.create(module);
				this.page.setVisible(this.showing());
				this.layout();
			}
			return this.page;
		}, error => {
			this.loading = undefined;
			this.logService.error(`[volt settings] the ${this.feature} page did not load`, error);
			return undefined;
		});
		return this.loading;
	}

	hide(): void {
		this.page?.setVisible(false);
	}

	layout(): void {
		const host = this.host;
		if (this.page && this.showing() && host.isConnected && host.clientWidth && host.clientHeight) {
			this.page.layout(host.clientWidth, host.clientHeight);
		}
	}
}
