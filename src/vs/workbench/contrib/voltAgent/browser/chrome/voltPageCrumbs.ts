/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IVoltCrumb, IVoltCrumbChoice } from './voltBreadcrumbs.js';

/** The window's own pages, as the icon column opens them. */
export type AgentPageId = 'fleet' | 'pullRequests' | 'automations' | 'library' | 'usage' | 'settings';

interface IAgentPage {
	readonly id: AgentPageId;
	readonly label: string;
	readonly icon: ThemeIcon;
	/** The command the icon column runs (ids written out so this file pulls in none of the pages). */
	readonly command: string;
}

function pages(): readonly IAgentPage[] {
	return [
		{ id: 'fleet', label: localize('voltPageCrumbs.fleet', "Fleet"), icon: Codicon.send, command: 'volt.fleet.open' },
		{ id: 'pullRequests', label: localize('voltPageCrumbs.pullRequests', "Pull Requests"), icon: Codicon.gitPullRequest, command: 'volt.pullRequest.openPage' },
		{ id: 'automations', label: localize('voltPageCrumbs.automations', "Automations"), icon: Codicon.history, command: 'voltAgent.automations.open' },
		{ id: 'library', label: localize('voltPageCrumbs.library', "Library"), icon: Codicon.library, command: 'volt.library.open' },
		{ id: 'usage', label: localize('voltPageCrumbs.usage', "Usage"), icon: Codicon.graph, command: 'workbench.action.voltAgent.usage' },
		{ id: 'settings', label: localize('voltPageCrumbs.settings', "Settings"), icon: Codicon.settingsGear, command: 'workbench.action.openVoltSettings' },
	];
}

/** Every page of the window, the open one marked: a page trail's first crumb lists them. */
export function agentPageChoices(commands: ICommandService, current?: AgentPageId, home?: () => void): IVoltCrumbChoice[] {
	return pages().map(page => ({
		id: `page:${page.id}`,
		label: page.label,
		icon: page.icon,
		current: page.id === current,
		// The open page's own entry goes to its start (its list), which its command would not do when it is already open.
		run: page.id === current && home ? home : () => void commands.executeCommand(page.command),
	}));
}

/**
 * A page's first crumb ("Fleet", "Settings"): its picker moves to the other pages, and the page
 * itself is first in it (back to the page's start, from a tab or an item opened in it).
 */
export function agentPageCrumb(commands: ICommandService, id: AgentPageId, home?: () => void): IVoltCrumb {
	const page = pages().find(candidate => candidate.id === id)!;
	return {
		id: `page:${id}`,
		label: page.label,
		icon: page.icon,
		run: home ?? (() => void commands.executeCommand(page.command)),
		choices: () => agentPageChoices(commands, id, home),
	};
}
