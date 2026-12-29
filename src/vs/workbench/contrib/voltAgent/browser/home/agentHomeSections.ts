/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITreeNode } from '../../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList, WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ITextEditorService } from '../../../../services/textfile/common/textEditorService.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { IAutomation, IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { createBrandIcon } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { OPEN_AGENT_USAGE_COMMAND_ID } from '../../../voltUsage/common/voltUsage.js';
import { usageNav, UsageNavView, usageNavViewKey } from '../../../voltUsage/common/voltUsageNav.js';
import { NEW_AUTOMATION_COMMAND_ID, OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createCustomizationKindIcon } from '../chrome/agentModeIcons.js';
import { AgentCustomizationKind, IAgentCustomization, kindInfo } from '../customize/agentCustomize.js';
import { IAgentCustomizeService } from '../customize/agentCustomizeService.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { onDidChangePullRequestsPageFolder, onDidChangePullRequestsSidePanel, pullRequestsPageFolder, pullRequestsSidePanel } from '../pullRequests/agentPullRequestsViewState.js';
import { IVoltProject, IVoltProjectsService } from '../../../voltProjects/common/projects.js';
import { trackLentPanesCollapsed } from '../review/agentChangesEditor.js';
import { openFileInPageToolsOnScreen } from '../workspace/agentSurfaceHost.js';
import { OPEN_AGENT_CUSTOMIZE_COMMAND_ID } from '../editor/agentEditorInput.js';
import { automationSelectionAfter, automationsPageState } from '../automations/automationPageState.js';
import { showAgentHomeWelcome } from './agentHomeWelcome.js';
import { AgentLibraryTree, newLibraryViewState } from './agentLibraryTree.js';

/** What the agent sidebar shows beside its icon column: the chats, or one section's list (like Linear). */
export type AgentHomeSection = 'chats' | 'inbox' | 'library' | 'pullRequests' | 'automations' | 'usage' | 'extensions' | 'customize' | AgentHomeContainerSection;

/** An installed extension's own side bar (Containers, GitLens, ...), by its view container id. */
export type AgentHomeContainerSection = `container:${string}`;

/** An installed extension's side bar, as the icon column offers it after Extensions. */
export interface IAgentHomeExtensionContainer {
	readonly id: string;
	readonly title: string;
	readonly icon: ThemeIcon | URI | undefined;
}

export function agentHomeContainerSection(id: string): AgentHomeContainerSection {
	return `container:${id}`;
}

/** VIEWLET_ID in extensions/common/extensions.ts. */
const EXTENSIONS_CONTAINER_ID = 'workbench.view.extensions';

interface IAutomationTemplate {
	readonly name: HTMLElement;
	readonly state: HTMLElement;
}

interface IIconRowTemplate extends IAutomationTemplate {
	readonly icon: HTMLElement;
}

/** Skills & Plugins' tree: a kind with how many it holds, or one installed item. */
type CustomizeNode =
	| { readonly type: 'group'; readonly kind: AgentCustomizationKind; readonly count: number }
	| { readonly type: 'item'; readonly kind: AgentCustomizationKind; readonly item: IAgentCustomization };

/** The groups in the order they list. */
const CUSTOMIZE_KIND_ORDER: readonly AgentCustomizationKind[] = ['plugin', 'mcp', 'skill', 'subagent', 'rule', 'command', 'hook', 'memory'];

/**
 * The agent sidebar's sections. Pull Requests lists the projects (picking one shows its pull
 * requests on the page; an open pull request turns it into that project's list); Automations
 * lists the automations, or offers to make the first; Library lists what was made, connected and
 * installed.
 * Styles: agentHomePane.css.
 */
export class AgentHomeSections extends Disposable {

	readonly element: HTMLElement;
	private readonly title: HTMLElement;
	/** The shown section's buttons at the right of its title (Automations' New). */
	private readonly actions: HTMLElement;
	private readonly body: HTMLElement;
	private readonly empty: HTMLElement;
	private current: AgentHomeSection = 'chats';
	private readonly content = this._register(new MutableDisposable<DisposableStore>());
	private readonly onDidChangeEmitter = this._register(new Emitter<AgentHomeSection>());
	readonly onDidChange: Event<AgentHomeSection> = this.onDidChangeEmitter.event;
	private layoutContent: (() => void) | undefined;

	constructor(
		parent: HTMLElement,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IPaneCompositePartService private readonly paneCompositeService: IPaneCompositePartService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@IAutomationService private readonly automations: IAutomationService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentCustomizeService private readonly customize: IAgentCustomizeService,
		@IEditorService private readonly editorService: IEditorService,
		@ITextEditorService private readonly textEditorService: ITextEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IVoltProjectsService private readonly projects: IVoltProjectsService,
	) {
		super();
		this.element = append(parent, $('.volt-agent-home-section.hidden'));
		const title = append(this.element, $('.volt-agent-home-section-title'));
		this.title = append(title, $('span.text'));
		this.actions = append(title, $('.actions'));
		this.body = append(this.element, $('.volt-agent-home-section-body'));
		this.empty = append(this.element, $('.volt-agent-home-section-empty.hidden'));
		const observer = new (getWindow(parent).ResizeObserver)(() => this.layoutContent?.());
		observer.observe(this.body);
		this._register(toDisposable(() => observer.disconnect()));
		this.watchExtensionContainers();
	}

	private readonly onDidChangeExtensionContainersEmitter = this._register(new Emitter<void>());
	/** An extension's side bar came, went, or got or lost its last view. */
	readonly onDidChangeExtensionContainers: Event<void> = this.onDidChangeExtensionContainersEmitter.event;
	private readonly containerWatch = this._register(new DisposableStore());

	/**
	 * The side bars installed extensions add (Containers, GitLens, ...), in the IDE's order: the ones
	 * with a view to show. Volt's and VS Code's own (Explorer, Search, Source Control, Run and Debug,
	 * Testing, Extensions) are not here: the agent window has its own places for those.
	 */
	get extensionContainers(): IAgentHomeExtensionContainer[] {
		return this.viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.Sidebar)
			.filter(container => !!container.extensionId && this.viewDescriptorService.getViewContainerModel(container).activeViewDescriptors.length > 0)
			.map(container => {
				const model = this.viewDescriptorService.getViewContainerModel(container);
				return { id: container.id, title: model.title || container.title.value, icon: model.icon ?? container.icon };
			});
	}

	private watchExtensionContainers(): void {
		const fire = () => this.onDidChangeExtensionContainersEmitter.fire();
		const watch = () => {
			this.containerWatch.clear();
			for (const container of this.viewDescriptorService.getViewContainersByLocation(ViewContainerLocation.Sidebar)) {
				if (container.extensionId) {
					const model = this.viewDescriptorService.getViewContainerModel(container);
					this.containerWatch.add(model.onDidChangeActiveViewDescriptors(fire));
					this.containerWatch.add(model.onDidChangeContainerInfo(fire));
				}
			}
		};
		const changed = () => {
			watch();
			fire();
			// Its extension was removed, or its side bar moved away, while it was showing.
			const shown = this.current.startsWith('container:') ? this.current.slice('container:'.length) : undefined;
			if (shown && !this.extensionContainers.some(container => container.id === shown)) {
				this.show('chats');
			}
		};
		this._register(this.viewDescriptorService.onDidChangeViewContainers(changed));
		this._register(this.viewDescriptorService.onDidChangeContainerLocation(changed));
		watch();
	}

	get section(): AgentHomeSection {
		return this.current;
	}

	/** Shows `section`; showing the one already shown goes back to the chats. */
	toggle(section: Exclude<AgentHomeSection, 'chats'>): void {
		this.show(this.current === section ? 'chats' : section);
	}

	private isContainerSection(section: AgentHomeSection): section is AgentHomeContainerSection {
		return section.startsWith('container:');
	}

	show(section: AgentHomeSection): void {
		if (section === this.current) {
			return;
		}
		this.current = section;
		this.content.clear();
		this.layoutContent = undefined;
		this.body.textContent = '';
		this.actions.replaceChildren();
		this.empty.classList.add('hidden');
		this.element.classList.toggle('hidden', section === 'chats');
		// An extension's side bar keeps its views' headers (agentHomePane.css).
		this.body.classList.toggle('multi-view', this.isContainerSection(section));
		if (section === 'pullRequests') {
			this.title.textContent = localize('voltAgent.home.section.pullRequests', "Pull Requests");
			this.showPullRequests();
		} else if (section === 'extensions') {
			this.title.textContent = localize('voltAgent.home.section.extensions', "Extensions");
			this.lend(EXTENSIONS_CONTAINER_ID, localize('voltAgent.home.section.extensionsUnavailable', "Extensions are open elsewhere."));
		} else if (section === 'usage') {
			this.title.textContent = localize('voltAgent.home.section.usage', "Usage");
			this.showUsage();
		} else if (section === 'automations') {
			this.title.textContent = localize('voltAgent.home.section.automations', "Automations");
			this.showAutomations();
		} else if (section === 'customize') {
			this.title.textContent = localize('voltAgent.home.section.customize', "Skills & Plugins");
			this.showCustomize();
		} else if (section === 'library') {
			this.title.textContent = localize('voltAgent.home.section.library', "Library");
			this.showLibrary();
		} else if (this.isContainerSection(section)) {
			// The extension's own side bar, the same one the IDE layout shows.
			const id = section.slice('container:'.length);
			const title = this.extensionContainers.find(container => container.id === id)?.title ?? '';
			this.title.textContent = title;
			this.lend(id, localize('voltAgent.home.section.containerUnavailable', "{0} is open elsewhere.", title));
		}
		this.onDidChangeEmitter.fire(section);
	}

	/** Lends in the workbench's own view container `id` (the real view, not a copy). */
	private lend(id: string, unavailable: string): void {
		const store = this.content.value = new DisposableStore();
		const section = this.current;
		const container = this.viewDescriptorService.getViewContainerById(id);
		const location = container ? this.viewDescriptorService.getViewContainerLocation(container) : null;
		const lent = location !== null ? this.paneCompositeService.lendPaneComposite(id, location, this.body) : undefined;
		if (!lent) {
			this.showEmpty(unavailable);
			return;
		}
		store.add(lent);
		store.add(trackLentPanesCollapsed(this.paneCompositeService, this.viewDescriptorService, id, this.body));
		store.add(Event.once(lent.onDidReturn)(() => {
			if (this.current === section) {
				this.show('chats');
			}
		}));
		this.layoutContent = () => lent.layout(this.body.clientWidth, this.body.clientHeight);
		this.layoutContent();
	}

	private showAutomations(): void {
		const store = this.content.value = new DisposableStore();
		const label = localize('voltAgent.home.section.newAutomation', "New Automation");
		const create = append(this.actions, $('button.volt-agent-home-nav-action')) as HTMLButtonElement;
		create.type = 'button';
		create.setAttribute('aria-label', label);
		setAgentTooltip(create, label);
		create.appendChild(renderIcon(Codicon.add));
		store.add(addDisposableListener(create, 'click', () => void this.commandService.executeCommand(NEW_AUTOMATION_COMMAND_ID)));
		const listHost = append(this.body, $('.volt-agent-home-section-list'));
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IAutomation>, 'VoltAgentHomeAutomations', listHost, { getHeight: () => 28, getTemplateId: () => 'automation' }, [{
			templateId: 'automation',
			renderTemplate: (row: HTMLElement): IAutomationTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (automation: IAutomation, _index: number, template: IAutomationTemplate) => {
				template.name.textContent = automation.name;
				template.state.textContent = automation.enabled ? '' : localize('voltAgent.home.section.automationOff', "Off");
			},
			disposeTemplate: () => { },
		}], {
			identityProvider: { getId: (automation: IAutomation) => automation.id },
			multipleSelectionSupport: false,
			accessibilityProvider: {
				getAriaLabel: (automation: IAutomation) => automation.enabled ? automation.name : localize('voltAgent.home.section.automationOffAria', "{0}, off", automation.name),
				getWidgetAriaLabel: () => localize('voltAgent.home.section.automationsAria', "Automations"),
			},
		}));
		store.add(list.onDidOpen(e => e.element && void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, e.element.id)));
		const welcome = store.add(new MutableDisposable());
		let ready = false;
		let known: string[] | undefined;
		const refresh = () => {
			const all = [...this.automations.list()];
			const state = automationsPageState({ ready, total: all.length, matches: all.length });
			listHost.setAttribute('aria-busy', String(state === 'loading'));
			listHost.classList.toggle('hidden', state === 'first');
			if (state === 'loading') {
				// Nothing is said until the automations are read: "none" would flash at everyone who has some.
				return;
			}
			const selected = list.getSelectedElements().at(0)?.id;
			list.splice(0, list.length, all);
			const ids = all.map(automation => automation.id);
			const index = ids.indexOf(automationSelectionAfter(known, ids, selected) ?? '');
			list.setSelection(index >= 0 ? [index] : []);
			if (index >= 0 && known && !known.length) {
				list.setFocus([index]);
			}
			known = ids;
			if (state !== 'first') {
				welcome.clear();
				this.layoutContent?.();
			} else if (!welcome.value) {
				welcome.value = showAgentHomeWelcome(this.body,
					localize('voltAgent.home.section.automationsWelcome', "Say what should run by itself and when. It runs here, also while you are away."),
					// The page asks for the first automation while there are none.
					{ label: localize('voltAgent.home.section.firstAutomation', "Create an Automation"), commandId: OPEN_AUTOMATIONS_COMMAND_ID },
					undefined, this.instantiationService, this.commandService);
			}
		};
		store.add(this.automations.onDidChange(refresh));
		void this.automations.whenReady.then(() => {
			if (!store.isDisposed) {
				ready = true;
				refresh();
			}
		});
		this.layoutContent = () => list.layout(this.body.clientHeight, this.body.clientWidth);
		refresh();
		this.layoutContent();
	}

	private readonly libraryState = newLibraryViewState();

	/** What the user has: made, connected and installed (agentLibraryTree.ts). */
	private showLibrary(): void {
		const store = this.content.value = new DisposableStore();
		const library = store.add(this.instantiationService.createInstance(AgentLibraryTree, this.body, this.libraryState, (resource: URI) => this.openAsTab(resource)));
		this.layoutContent = () => library.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	/**
	 * What is installed, as a tree: a group per kind (Plugins, MCPs, Skills, Subagents, Rules, …)
	 * with its count, folded until opened, and its items under it. Picking an item opens its file
	 * as a tab in the right panel.
	 */
	private showCustomize(): void {
		const store = this.content.value = new DisposableStore();
		const tree = store.add(this.instantiationService.createInstance(WorkbenchObjectTree<CustomizeNode, void>, 'VoltAgentHomeCustomize', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'customization' }, [{
			templateId: 'customization',
			renderTemplate: (row: HTMLElement): IIconRowTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (node: ITreeNode<CustomizeNode, void>, _index: number, template: IIconRowTemplate) => {
				const element = node.element;
				template.name.parentElement?.classList.toggle('group', element.type === 'group');
				template.icon.replaceChildren(createCustomizationKindIcon(element.kind));
				template.name.textContent = element.type === 'group' ? kindInfo(element.kind).plural : element.item.name;
				template.state.textContent = element.type === 'group' ? String(element.count) : '';
			},
			disposeTemplate: () => { },
		}], {
			identityProvider: { getId: (node: CustomizeNode) => node.type === 'group' ? `group:${node.kind}` : `item:${node.item.resource.toString()}:${node.item.name}` },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getAriaLabel: (node: CustomizeNode) => node.type === 'group' ? `${kindInfo(node.kind).plural}, ${node.count}` : `${node.item.name}, ${kindInfo(node.kind).label}`,
				getWidgetAriaLabel: () => localize('voltAgent.home.section.customizeAria', "Installed skills and plugins"),
			},
		}));
		store.add(tree.onDidOpen(e => {
			if (e.element?.type === 'item') {
				void this.openAsTab(e.element.item.resource);
			}
		}));
		// A group stays open or folded as the user left it through rescans.
		const opened = new Set<AgentCustomizationKind>();
		store.add(tree.onDidChangeCollapseState(e => {
			const element = e.node.element;
			if (element?.type === 'group') {
				if (e.node.collapsed) {
					opened.delete(element.kind);
				} else {
					opened.add(element.kind);
				}
			}
		}));
		const refresh = (items: readonly IAgentCustomization[]) => {
			if (store.isDisposed) {
				return;
			}
			// What ships with Volt is not something the user installed.
			const installed = items.filter(item => item.origin !== 'builtin');
			const kinds = CUSTOMIZE_KIND_ORDER.filter(kind => installed.some(item => item.kind === kind));
			tree.setChildren(null, kinds.map(kind => {
				const ofKind = installed.filter(item => item.kind === kind).sort((a, b) => a.name.localeCompare(b.name));
				return {
					element: { type: 'group', kind, count: ofKind.length } satisfies CustomizeNode,
					collapsible: true,
					collapsed: !opened.has(kind),
					children: ofKind.map(item => ({ element: { type: 'item', kind, item } satisfies CustomizeNode })),
				};
			}));
			if (installed.length) {
				this.empty.classList.add('hidden');
			} else {
				this.showEmpty(localize('voltAgent.home.section.noCustomizations', "Nothing installed"));
			}
		};
		store.add(this.customize.onDidChange(() => refresh(this.customize.items)));
		void this.customize.getItems().then(refresh, () => refresh([]));
		this.layoutContent = () => tree.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	/**
	 * Opens a file as a tab in the Skills & Plugins page's own right panel, with the page beside it.
	 * A chat on screen is left alone (its tabs are only the ones opened from it): the page is brought
	 * up first. In the main area if the page cannot be shown.
	 */
	private async openAsTab(resource: URI): Promise<void> {
		if (openFileInPageToolsOnScreen(resource)) {
			return;
		}
		await this.commandService.executeCommand(OPEN_AGENT_CUSTOMIZE_COMMAND_ID);
		// The page has its size only once it is laid out.
		for (let attempt = 0; attempt < 10; attempt++) {
			if (openFileInPageToolsOnScreen(resource)) {
				return;
			}
			await new Promise<void>(resolve => getWindow(this.body).setTimeout(resolve, 50));
		}
		await this.editorService.openEditor(this.textEditorService.createTextEditor({ resource }), { pinned: true }, this.editorGroupsService.mainPart.activeGroup);
	}

	/**
	 * Usage's menu, a tree: General (the whole page) holding the page's parts (Activity, Breakdown,
	 * Insights, Accounts), then each provider with usage in the page's range. Picking one shows it in
	 * the Usage page (voltUsageNav.ts). General starts open and stays as the user leaves it.
	 */
	private showUsage(): void {
		const store = this.content.value = new DisposableStore();
		const parts: Record<Exclude<UsageNavView['kind'], 'provider'>, { label: string; icon: ThemeIcon }> = {
			general: { label: localize('voltAgent.home.section.usageGeneral', "General"), icon: Codicon.graph },
			activity: { label: localize('voltAgent.home.section.usageActivity', "Activity"), icon: Codicon.calendar },
			breakdown: { label: localize('voltAgent.home.section.usageBreakdown', "Breakdown"), icon: Codicon.listFlat },
			insights: { label: localize('voltAgent.home.section.usageInsights', "Insights"), icon: Codicon.lightbulb },
			accounts: { label: localize('voltAgent.home.section.usageAccounts', "Accounts"), icon: Codicon.account },
		};
		const label = (view: UsageNavView) => view.kind === 'provider'
			? usageNav.providers.find(entry => entry.provider === view.provider)?.label ?? view.provider
			: parts[view.kind].label;
		const tree = store.add(this.instantiationService.createInstance(WorkbenchObjectTree<UsageNavView, void>, 'VoltAgentHomeUsage', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'usage' }, [{
			templateId: 'usage',
			renderTemplate: (row: HTMLElement): IIconRowTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (node: ITreeNode<UsageNavView, void>, _index: number, template: IIconRowTemplate) => {
				const view = node.element;
				template.icon.replaceChildren(view.kind === 'provider' ? createBrandIcon(view.provider, 14) : renderIcon(parts[view.kind].icon));
				template.name.textContent = label(view);
			},
			disposeTemplate: () => { },
		}], {
			identityProvider: { getId: (view: UsageNavView) => usageNavViewKey(view) },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getAriaLabel: (view: UsageNavView) => label(view),
				getWidgetAriaLabel: () => localize('voltAgent.home.section.usageAria', "Usage"),
			},
		}));
		// One General element: the tree finds an element by the object itself.
		const general: UsageNavView = { kind: 'general' };
		let generalOpen = true;
		store.add(tree.onDidChangeCollapseState(e => {
			if (e.node.element?.kind === 'general') {
				generalOpen = !e.node.collapsed;
			}
		}));
		const select = () => {
			const view = usageNav.view;
			if (view.kind !== 'general' && view.kind !== 'provider' && !generalOpen) {
				tree.expand(general);
			}
			const shown = tree.getNode(null).children.flatMap(node => [node.element, ...node.children.map(child => child.element)]).find(element => element && usageNavViewKey(element) === usageNavViewKey(view));
			tree.setSelection(shown ? [shown] : []);
		};
		const refresh = () => {
			tree.setChildren(null, [
				{
					element: general,
					collapsible: true,
					collapsed: !generalOpen,
					children: (['activity', 'breakdown', 'insights', 'accounts'] as const).map(kind => ({ element: { kind } satisfies UsageNavView })),
				},
				...usageNav.providers.map(entry => ({ element: { kind: 'provider', provider: entry.provider } satisfies UsageNavView })),
			]);
			select();
		};
		store.add(usageNav.onDidChangeProviders(refresh));
		store.add(usageNav.onDidChangeView(select));
		store.add(tree.onDidOpen(e => {
			if (e.element) {
				usageNav.show(e.element);
				void this.commandService.executeCommand(OPEN_AGENT_USAGE_COMMAND_ID);
			}
		}));
		refresh();
		this.layoutContent = () => tree.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	/**
	 * Pull Requests: the projects Volt has open, as a list. Picking one shows its pull requests on
	 * the Pull Requests page. While a pull request is open the section is that project's list of
	 * pull requests instead (the page's own: search, view, filters), with Back to the projects.
	 */
	private showPullRequests(): void {
		const store = this.content.value = new DisposableStore();
		const projects = store.add(new MutableDisposable<DisposableStore>());
		const sync = () => {
			const panel = pullRequestsSidePanel();
			if (panel) {
				projects.clear();
				this.empty.classList.add('hidden');
				this.layoutContent = undefined;
				if (panel.parentElement !== this.body) {
					this.body.replaceChildren(panel);
				}
				return;
			}
			if (!projects.value) {
				this.body.replaceChildren();
				projects.value = this.showPullRequestProjects();
			}
		};
		store.add(onDidChangePullRequestsSidePanel(sync));
		store.add(toDisposable(() => pullRequestsSidePanel()?.remove()));
		sync();
	}

	/** The projects' list in the Pull Requests section; the row of the project the page shows stays selected. */
	private showPullRequestProjects(): DisposableStore {
		const store = new DisposableStore();
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IVoltProject>, 'VoltAgentHomePullRequests', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'project' }, [{
			templateId: 'project',
			renderTemplate: (row: HTMLElement): IIconRowTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (project: IVoltProject, _index: number, template: IIconRowTemplate) => {
				template.icon.replaceChildren(renderIcon(Codicon.repo));
				template.name.textContent = project.name;
				template.state.textContent = '';
			},
			disposeTemplate: () => { },
		}], {
			identityProvider: { getId: (project: IVoltProject) => project.id },
			multipleSelectionSupport: false,
			accessibilityProvider: {
				getAriaLabel: (project: IVoltProject) => `${project.name}, ${project.uri.fsPath}`,
				getWidgetAriaLabel: () => localize('voltAgent.home.section.pullRequestsAria', "Projects"),
			},
		}));
		store.add(toDisposable(() => list.getHTMLElement().parentElement?.remove()));
		let rows: IVoltProject[] = [];
		const select = () => {
			const folder = pullRequestsPageFolder();
			const index = folder ? rows.findIndex(project => project.uri.fsPath === folder) : -1;
			list.setSelection(index >= 0 ? [index] : []);
		};
		const refresh = () => {
			rows = this.projects.list().filter(project => project.uri.scheme === 'file' && project.state.kind !== 'cloning');
			list.splice(0, list.length, rows);
			select();
			if (rows.length) {
				this.empty.classList.add('hidden');
			} else {
				this.showEmpty(localize('voltAgent.home.section.noProjects', "No projects"));
			}
		};
		store.add(this.projects.onDidChange(refresh));
		store.add(onDidChangePullRequestsPageFolder(select));
		store.add(list.onDidOpen(e => {
			if (e.element) {
				void this.commandService.executeCommand(OPEN_PULL_REQUESTS_PAGE_COMMAND_ID, { folder: e.element.uri.fsPath });
			}
		}));
		refresh();
		this.layoutContent = () => list.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
		return store;
	}

	private showEmpty(text: string): void {
		this.empty.textContent = text;
		this.empty.classList.remove('hidden');
	}
}
