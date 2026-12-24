/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTrackerOnboarding.css';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { VOLT_TICKET_PROVIDER_LABELS, VOLT_TICKET_PROVIDERS, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { connectTracker, trackerSignInHint } from './agentTrackerConnect.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { OPEN_TRACKER_INTEGRATIONS_COMMAND_ID } from './agentTrackers.js';

const ROW_HEIGHT = 28;

interface ITrackerRowTemplate {
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly hint: HTMLElement;
}

class TrackerDelegate implements IListVirtualDelegate<VoltTicketProvider> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return TrackerRenderer.TEMPLATE_ID;
	}
}

class TrackerRenderer implements IListRenderer<VoltTicketProvider, ITrackerRowTemplate> {
	static readonly TEMPLATE_ID = 'voltTrackerOnboardingRow';
	readonly templateId = TrackerRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): ITrackerRowTemplate {
		const row = append(container, $('.volt-tracker-onboarding-row'));
		const icon = append(row, $('span.volt-tracker-onboarding-icon'));
		const name = append(row, $('span.volt-tracker-onboarding-name'));
		const hint = append(row, $('span.volt-tracker-onboarding-hint'));
		append(row, $('span.volt-tracker-onboarding-chevron')).appendChild(renderIcon(Codicon.chevronRight));
		return { icon, name, hint };
	}

	renderElement(provider: VoltTicketProvider, _index: number, template: ITrackerRowTemplate): void {
		template.icon.replaceChildren(trackerIcon(provider));
		template.name.textContent = VOLT_TICKET_PROVIDER_LABELS[provider];
		template.hint.textContent = trackerSignInHint(provider);
	}

	disposeTemplate(): void { }
}

/**
 * The issue explorer with nothing connected: the five trackers, each one keystroke or click from
 * its sign-in. No screen sits between this and connecting.
 */
export function renderTrackerOnboarding(parent: HTMLElement, store: DisposableStore, instantiationService: IInstantiationService): void {
	const root = append(parent, $('.volt-tracker-onboarding'));
	store.add(toDisposable(() => root.remove()));
	const block = append(root, $('.volt-tracker-onboarding-block'));
	append(block, $('.volt-tracker-onboarding-title')).textContent = localize('voltTrackers.onboarding.title', "Connect an issue tracker");
	append(block, $('.volt-tracker-onboarding-lead')).textContent = localize('voltTrackers.onboarding.lead', "Browse your issues here and start agents on them.");

	const host = append(block, $('.volt-tracker-onboarding-list'));
	const height = VOLT_TICKET_PROVIDERS.length * ROW_HEIGHT;
	host.style.height = `${height}px`;
	const list = store.add(instantiationService.createInstance(WorkbenchList<VoltTicketProvider>, 'voltTrackerOnboarding', host, new TrackerDelegate(), [new TrackerRenderer()], {
		identityProvider: { getId: (provider: VoltTicketProvider) => provider },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => localize('voltTrackers.onboarding.aria', "Issue trackers to connect"),
			getAriaLabel: (provider: VoltTicketProvider) => localize('voltTrackers.onboarding.rowAria', "Connect {0}: {1}", VOLT_TICKET_PROVIDER_LABELS[provider], trackerSignInHint(provider)),
		},
	}));
	list.layout(height);
	list.splice(0, 0, [...VOLT_TICKET_PROVIDERS]);
	// The width is the block's; the list measures itself once it is in the page.
	const resize = new ResizeObserver(() => list.layout(height, host.clientWidth));
	resize.observe(host);
	store.add(toDisposable(() => resize.disconnect()));
	store.add(list.onDidOpen(e => {
		if (e.element) {
			void instantiationService.invokeFunction(connectTracker, e.element);
		}
	}));

	const manage = append(append(block, $('.volt-tracker-onboarding-foot')), $('a.volt-tracker-onboarding-link')) as HTMLAnchorElement;
	manage.textContent = localize('voltTrackers.onboarding.manage', "Manage integrations");
	manage.tabIndex = 0;
	manage.role = 'button';
	const open = () => void instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID));
	store.add(addDisposableListener(manage, 'click', open));
	store.add(addDisposableListener(manage, 'keydown', e => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			open();
		}
	}));
}
