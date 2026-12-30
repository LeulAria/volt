/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentFleetPage.css';
import { $, addDisposableListener, append, getWindow, runWhenWindowIdle } from '../../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../voltSettings/browser/voltSettingsEditorInput.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { OPEN_AGENT_CUSTOMIZE_COMMAND_ID } from '../editor/agentEditorInput.js';
import { OPEN_AGENT_USAGE_COMMAND_ID } from '../../../voltUsage/common/voltUsage.js';
import { createUsageIcon } from '../usage/agentUsageIcons.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { attachFeatureItemHover } from '../chrome/agentFeatureHover.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentFleetBoardService } from '../fleet/agentFleetBoardService.js';
import { IAgentFleetProcessesService } from '../fleet/agentFleetProcesses.js';
import { OPEN_FLEET_COMMAND_ID } from '../fleet/agentFleetPageInput.js';
import { IVoltFeatureService } from '../../../voltCustomize/common/voltFeatures.js';
import { attachRailBadge, createRailBadge } from './agentRailBadges.js';
import { createHomeAutomationsIcon, createHomeCustomizeIcon, createHomeFleetIcon, createHomePullRequestsIcon, createHomeSettingsIcon } from './agentHomeIcons.js';

export type AgentFooterAction = 'settings' | 'usage' | 'pullRequests' | 'fleet' | 'automations' | 'customize';

export interface IAgentFooterActionSpec {
	readonly label: string;
	readonly icon: () => Element;
	readonly command: string;
	/** Extra class in the footer (Usage keeps its own). */
	readonly className?: string;
}

export const AGENT_FOOTER_ACTIONS: Readonly<Record<AgentFooterAction, IAgentFooterActionSpec>> = {
	settings: { label: localize('voltAgent.home.settings', "Settings"), icon: () => createHomeSettingsIcon(), command: OPEN_VOLT_SETTINGS_COMMAND_ID },
	usage: { label: localize('voltAgent.home.usage', "Usage"), icon: () => createUsageIcon(14), command: OPEN_AGENT_USAGE_COMMAND_ID, className: 'volt-agent-home-usage' },
	pullRequests: { label: localize('voltAgent.home.pullRequests', "Pull Requests"), icon: () => createHomePullRequestsIcon(), command: OPEN_PULL_REQUESTS_PAGE_COMMAND_ID },
	fleet: { label: localize('voltAgent.home.fleet', "Fleet"), icon: () => createHomeFleetIcon(), command: OPEN_FLEET_COMMAND_ID, className: 'volt-agent-home-fleet' },
	automations: { label: localize('voltAgent.home.automations', "Automations"), icon: () => createHomeAutomationsIcon(), command: OPEN_AUTOMATIONS_COMMAND_ID },
	customize: { label: localize('voltAgent.home.customize', "Customize"), icon: () => createHomeCustomizeIcon(), command: OPEN_AGENT_CUSTOMIZE_COMMAND_ID },
};

/**
 * Runs the action's command on click. A feature's module can show more on hover than the tooltip
 * (Usage: every account's limits); it comes and goes with the module. `besideInbox`: the Inbox's
 * badge already counts the chats that wait, so Fleet's leaves them out.
 */
export function wireAgentFooterAction(button: HTMLButtonElement, id: AgentFooterAction, commandService: ICommandService, store: DisposableStore, instantiationService?: IInstantiationService, hoverCard = true, besideInbox = false): void {
	const spec = AGENT_FOOTER_ACTIONS[id];
	button.setAttribute('aria-label', spec.label);
	if (instantiationService && hoverCard) {
		store.add(attachFeatureItemHover(instantiationService, button, AGENT_FOOTER_SLOT_ITEMS[id], 'above', spec.label));
	} else {
		setAgentTooltip(button, spec.label);
	}
	store.add(addDisposableListener(button, 'click', e => {
		e.preventDefault();
		e.stopPropagation();
		void commandService.executeCommand(spec.command);
		button.blur();
	}));
	// What is new behind the icon, counted in its corner (agentRailBadges.ts).
	if (id === 'fleet' && instantiationService) {
		attachFleetBadge(button, spec.label, instantiationService, store, besideInbox);
	} else if ((id === 'pullRequests' || id === 'automations') && instantiationService) {
		attachRailBadge(button, id, spec.label, instantiationService, store);
	}
}

/**
 * Fleet's button counts the chats waiting on the user, or with none waiting the background processes
 * that ended unseen; beside the Inbox, which counts the same chats, only the processes. Nothing shows at zero.
 */
function attachFleetBadge(button: HTMLButtonElement, label: string, instantiationService: IInstantiationService, store: DisposableStore, besideInbox: boolean): void {
	const board = besideInbox ? undefined : instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentFleetBoardService));
	const processes = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentFleetProcessesService));
	if (!board && !processes) {
		return;
	}
	const set = createRailBadge(button, label);
	const sync = () => {
		const waiting = board?.needsYouCount ?? 0;
		const finished = waiting ? 0 : processes?.unseenCount ?? 0;
		set(waiting || finished, waiting ? localize('voltAgent.home.fleetWaiting', "{0}, {1} waiting on you", label, waiting)
			: finished ? localize('voltAgent.home.fleetFinished', "{0}, {1} finished in the background", label, finished) : undefined, waiting ? 'needs-you' : undefined);
	};
	// The first count waits for an idle moment: reading every chat is not startup work.
	store.add(runWhenWindowIdle(getWindow(button), sync));
	if (board) {
		store.add(board.onDidChange(sync));
	}
	if (processes) {
		store.add(processes.onDidChange(sync));
	}
}

/**
 * Settings, Usage, Pull Requests, Fleet, Automations and Customize: the icon row at the foot of the Settings
 * nav and the Pull Requests page (the agent list's own footer places them by slot, agentHomePane.ts).
 * The buttons come back by id.
 */
export function appendAgentFooterActions(footer: HTMLElement, commandService: ICommandService, store: DisposableStore, instantiationService?: IInstantiationService): Record<AgentFooterAction, HTMLButtonElement> {
	const action = (id: AgentFooterAction) => {
		const spec = AGENT_FOOTER_ACTIONS[id];
		const button = append(footer, $(`button.volt-agent-home-settings${spec.className ? `.${spec.className}` : ''}`)) as HTMLButtonElement;
		button.type = 'button';
		button.dataset.action = id;
		button.appendChild(spec.icon());
		wireAgentFooterAction(button, id, commandService, store, instantiationService);
		return button;
	};
	const buttons = { settings: action('settings'), usage: action('usage'), pullRequests: action('pullRequests'), fleet: action('fleet'), automations: action('automations'), customize: action('customize') };
	// A button whose feature is turned off (its extension is disabled) stays out of sight.
	const features = instantiationService?.invokeFunction(accessor => accessor.get(IVoltFeatureService));
	if (features) {
		const sync = () => {
			for (const [id, button] of Object.entries(buttons) as [AgentFooterAction, HTMLButtonElement][]) {
				// Not `hidden`: the footer's button rule sets display and would win over it.
				button.style.display = features.isOn('item', AGENT_FOOTER_SLOT_ITEMS[id]) ? '' : 'none';
			}
		};
		sync();
		store.add(features.onDidChange(sync));
	}
	return buttons;
}

/** The slot item each footer action is (voltSlots.ts). */
const AGENT_FOOTER_SLOT_ITEMS: Readonly<Record<AgentFooterAction, string>> = {
	settings: 'volt.settings',
	usage: 'volt.usage',
	pullRequests: 'volt.pullRequestsPage',
	fleet: 'volt.fleet',
	automations: 'volt.automations',
	customize: 'volt.customize',
};
