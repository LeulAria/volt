/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { IAutomation, IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { AGENT_PULL_REQUESTS_CONTAINER_ID } from '../pullRequests/agentPullRequestsViewState.js';
import { trackLentPanesCollapsed } from '../review/agentChangesEditor.js';

/** What the agent sidebar shows beside its icon column: the chats, or one section's list (like Linear). */
export type AgentHomeSection = 'chats' | 'pullRequests' | 'automations';

interface IAutomationTemplate {
	readonly name: HTMLElement;
	readonly state: HTMLElement;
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
			this.showPullRequests();
		} else if (section === 'automations') {
			this.title.textContent = localize('voltAgent.home.section.automations', "Automations");
			this.showAutomations();
		}
		this.onDidChangeEmitter.fire(section);
	}

	private showPullRequests(): void {
		const store = this.content.value = new DisposableStore();
		const container = this.viewDescriptorService.getViewContainerById(AGENT_PULL_REQUESTS_CONTAINER_ID);
		const location = container ? this.viewDescriptorService.getViewContainerLocation(container) : null;
		const lent = location !== null ? this.paneCompositeService.lendPaneComposite(AGENT_PULL_REQUESTS_CONTAINER_ID, location, this.body) : undefined;
		if (!lent) {
			this.showEmpty(localize('voltAgent.home.section.pullRequestsUnavailable', "Pull Requests are open elsewhere."));
			return;
		}
		store.add(lent);
		store.add(trackLentPanesCollapsed(this.paneCompositeService, this.viewDescriptorService, AGENT_PULL_REQUESTS_CONTAINER_ID, this.body));
		store.add(Event.once(lent.onDidReturn)(() => {
			if (this.current === 'pullRequests') {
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

	private showEmpty(text: string): void {
		this.empty.textContent = text;
		this.empty.classList.remove('hidden');
	}
}
