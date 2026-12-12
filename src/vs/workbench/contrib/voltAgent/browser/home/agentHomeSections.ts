/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { IAutomation, IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { createBrandIcon } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { OPEN_AGENT_USAGE_PAGE_COMMAND_ID } from '../../../voltUsage/common/voltUsage.js';
import { usageNav, UsageNavView, usageNavViewKey } from '../../../voltUsage/common/voltUsageNav.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { createCustomizationKindIcon } from '../chrome/agentModeIcons.js';
import { IAgentCustomization, kindInfo } from '../customize/agentCustomize.js';
import { IAgentCustomizeService } from '../customize/agentCustomizeService.js';
import { AGENT_PULL_REQUESTS_CONTAINER_ID } from '../pullRequests/agentPullRequestsViewState.js';
import { trackLentPanesCollapsed } from '../review/agentChangesEditor.js';

/** What the agent sidebar shows beside its icon column: the chats, or one section's list (like Linear). */
export type AgentHomeSection = 'chats' | 'pullRequests' | 'automations' | 'usage' | 'extensions' | 'customize';

/** VIEWLET_ID in extensions/common/extensions.ts. */
const EXTENSIONS_CONTAINER_ID = 'workbench.view.extensions';

interface IAutomationTemplate {
	readonly name: HTMLElement;
	readonly state: HTMLElement;
}

interface IIconRowTemplate extends IAutomationTemplate {
	readonly icon: HTMLElement;
}

/**
 * The agent sidebar's sections. Pull Requests lends in the workbench's own Pull Requests view
 * (the same one the files sidebar shows); Automations lists the automations, or says there are none.
 * Styles: agentHomePane.css.
 */
export class AgentHomeSections extends Disposable {

	readonly element: HTMLElement;
	private readonly title: HTMLElement;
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
	) {
		super();
		this.element = append(parent, $('.volt-agent-home-section.hidden'));
		this.title = append(this.element, $('.volt-agent-home-section-title'));
		this.body = append(this.element, $('.volt-agent-home-section-body'));
		this.empty = append(this.element, $('.volt-agent-home-section-empty.hidden'));
		const observer = new (getWindow(parent).ResizeObserver)(() => this.layoutContent?.());
		observer.observe(this.body);
		this._register(toDisposable(() => observer.disconnect()));
	}

	get section(): AgentHomeSection {
		return this.current;
	}

	/** Shows `section`; showing the one already shown goes back to the chats. */
	toggle(section: Exclude<AgentHomeSection, 'chats'>): void {
		this.show(this.current === section ? 'chats' : section);
	}

	show(section: AgentHomeSection): void {
		if (section === this.current) {
			return;
		}
		this.current = section;
		this.content.clear();
		this.layoutContent = undefined;
		this.body.textContent = '';
		this.empty.classList.add('hidden');
		this.element.classList.toggle('hidden', section === 'chats');
		if (section === 'pullRequests') {
			this.title.textContent = localize('voltAgent.home.section.pullRequests', "Pull Requests");
			this.lend(AGENT_PULL_REQUESTS_CONTAINER_ID, localize('voltAgent.home.section.pullRequestsUnavailable', "Pull Requests are open elsewhere."));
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
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IAutomation>, 'VoltAgentHomeAutomations', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'automation' }, [{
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
			accessibilityProvider: {
				getAriaLabel: (automation: IAutomation) => automation.name,
				getWidgetAriaLabel: () => localize('voltAgent.home.section.automationsAria', "Automations"),
			},
		}));
		store.add(list.onDidOpen(e => e.element && void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, e.element.id)));
		const refresh = () => {
			const all = this.automations.list();
			list.splice(0, list.length, [...all]);
			if (all.length) {
				this.empty.classList.add('hidden');
			} else {
				this.showEmpty(localize('voltAgent.home.section.noAutomations', "No automations"));
			}
		};
		store.add(this.automations.onDidChange(refresh));
		void this.automations.whenReady.then(() => {
			if (!store.isDisposed) {
				refresh();
			}
		});
		refresh();
		this.layoutContent = () => list.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	/** What is installed (skills, plugins, MCP servers, rules, …), or that nothing is; picking one opens its file. */
	private showCustomize(): void {
		const store = this.content.value = new DisposableStore();
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IAgentCustomization>, 'VoltAgentHomeCustomize', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'customization' }, [{
			templateId: 'customization',
			renderTemplate: (row: HTMLElement): IIconRowTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (item: IAgentCustomization, _index: number, template: IIconRowTemplate) => {
				template.icon.replaceChildren(createCustomizationKindIcon(item.kind));
				template.name.textContent = item.name;
				template.state.textContent = kindInfo(item.kind).label;
			},
			disposeTemplate: () => { },
		}], {
			accessibilityProvider: {
				getAriaLabel: (item: IAgentCustomization) => `${item.name}, ${kindInfo(item.kind).label}`,
				getWidgetAriaLabel: () => localize('voltAgent.home.section.customizeAria', "Installed skills and plugins"),
			},
		}));
		store.add(list.onDidOpen(e => e.element && void this.editorService.openEditor({ resource: e.element.resource, options: { pinned: true } })));
		const refresh = (items: readonly IAgentCustomization[]) => {
			if (store.isDisposed) {
				return;
			}
			// What ships with Volt is not something the user installed.
			const installed = items.filter(item => item.origin !== 'builtin')
				.sort((a, b) => kindInfo(a.kind).label.localeCompare(kindInfo(b.kind).label) || a.name.localeCompare(b.name));
			list.splice(0, list.length, installed);
			if (installed.length) {
				this.empty.classList.add('hidden');
			} else {
				this.showEmpty(localize('voltAgent.home.section.noCustomizations', "Nothing installed"));
			}
		};
		store.add(this.customize.onDidChange(() => refresh(this.customize.items)));
		void this.customize.getItems().then(refresh, () => refresh([]));
		this.layoutContent = () => list.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	/**
	 * Usage's menu: General (the whole page), each provider with usage in the page's range, then
	 * the page's parts (Activity, Breakdown, Insights, Accounts). Picking one shows it in the Usage
	 * page (voltUsageNav.ts).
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
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<UsageNavView>, 'VoltAgentHomeUsage', append(this.body, $('.volt-agent-home-section-list')), { getHeight: () => 28, getTemplateId: () => 'usage' }, [{
			templateId: 'usage',
			renderTemplate: (row: HTMLElement): IIconRowTemplate => {
				row.classList.add('volt-agent-home-section-row');
				return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
			},
			renderElement: (view: UsageNavView, _index: number, template: IIconRowTemplate) => {
				template.icon.replaceChildren(view.kind === 'provider' ? createBrandIcon(view.provider, 14) : renderIcon(parts[view.kind].icon));
				template.name.textContent = label(view);
			},
			disposeTemplate: () => { },
		}], {
			accessibilityProvider: {
				getAriaLabel: (view: UsageNavView) => label(view),
				getWidgetAriaLabel: () => localize('voltAgent.home.section.usageAria', "Usage"),
			},
		}));
		let rows: UsageNavView[] = [];
		const select = () => {
			const index = rows.findIndex(row => usageNavViewKey(row) === usageNavViewKey(usageNav.view));
			list.setSelection(index >= 0 ? [index] : []);
		};
		const refresh = () => {
			rows = [
				{ kind: 'general' },
				...usageNav.providers.map((entry): UsageNavView => ({ kind: 'provider', provider: entry.provider })),
				{ kind: 'activity' }, { kind: 'breakdown' }, { kind: 'insights' }, { kind: 'accounts' },
			];
			list.splice(0, list.length, rows);
			select();
		};
		store.add(usageNav.onDidChangeProviders(refresh));
		store.add(usageNav.onDidChangeView(select));
		store.add(list.onDidOpen(e => {
			if (e.element) {
				usageNav.show(e.element);
				void this.commandService.executeCommand(OPEN_AGENT_USAGE_PAGE_COMMAND_ID);
			}
		}));
		refresh();
		this.layoutContent = () => list.layout(this.body.clientHeight, this.body.clientWidth);
		this.layoutContent();
	}

	private showEmpty(text: string): void {
		this.empty.textContent = text;
		this.empty.classList.remove('hidden');
	}
}
