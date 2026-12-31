/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltCrumb, IVoltCrumbChoice } from '../chrome/voltBreadcrumbs.js';
import { IAgentProjectUsageService } from '../usage/agentProjectUsage.js';
import { IFleetIssue, issueNow, stageName } from './agentFleetIssueModel.js';
import { SidePanelTab } from './agentFleetIssueSidePanel.js';
import { ticketStateIcon } from './agentTicketActions.js';
import { chatCrumbChoice, newTicketAgentChoice, ticketChatNamer } from './agentTicketCrumbs.js';
import { IAgentTicketService } from './agentTicketService.js';
import { trackerIcon } from './agentTrackerIcons.js';

/** What the trail reads and moves: the Tracker tab ({@link AgentFleetIssues}). */
export interface IFleetIssueCrumbHost {
	/** The issue open on its own page. */
	readonly openedIssue: IFleetIssue | undefined;
	/** The issues of the list the user came from, in its order. */
	readonly orderedIssues: readonly IFleetIssue[];
	/** The work panel's tab, while the panel shows. */
	readonly openedPanelTab: SidePanelTab | undefined;
	open(issue: IFleetIssue, tab?: SidePanelTab): void;
	showPanelTab(tab: SidePanelTab): void;
	startAgent(issue: IFleetIssue): void;
}

const PANEL_TABS: readonly { readonly id: SidePanelTab; readonly label: string; readonly icon: ThemeIcon }[] = [
	{ id: 'agents', label: localize('voltIssueCrumbs.agents', "Agents"), icon: Codicon.commentDiscussion },
	{ id: 'context', label: localize('voltIssueCrumbs.context', "Context"), icon: Codicon.history },
	{ id: 'artifacts', label: localize('voltIssueCrumbs.artifacts', "Artifacts"), icon: Codicon.files },
];

function issueName(issue: IFleetIssue): string {
	return `${issue.label} ${issue.title}`;
}

/** The end of Fleet's trail while an issue is open: the issue, the work panel's tab, the issue's agents. */
export class FleetIssueCrumbs {

	constructor(
		private readonly host: IFleetIssueCrumbHost,
		@ICommandService private readonly commands: ICommandService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentProjectUsageService private readonly usage: IAgentProjectUsageService,
	) { }

	trail(): IVoltCrumb[] {
		const issue = this.host.openedIssue;
		if (!issue) {
			return [];
		}
		const crumbs: IVoltCrumb[] = [{
			id: `issue:${issue.key}`,
			label: issueName(issue),
			renderIcon: container => { container.appendChild(trackerIcon(issue.ref.provider, { size: 14 })); },
			run: () => this.host.open(issue),
			choices: () => this.issueChoices(issue),
		}];
		const tab = PANEL_TABS.find(candidate => candidate.id === this.host.openedPanelTab);
		if (tab) {
			crumbs.push({
				id: `panel:${tab.id}`,
				label: tab.label,
				icon: tab.icon,
				choices: () => PANEL_TABS.map(({ id, label, icon }): IVoltCrumbChoice => ({ id: `panel:${id}`, label, icon, current: id === tab.id, run: () => this.host.showPanelTab(id) })),
			});
		}
		const count = issue.chats.length;
		if (count) {
			crumbs.push({
				id: 'chats',
				label: count === 1 ? localize('voltIssueCrumbs.oneAgent', "1 agent") : localize('voltIssueCrumbs.agentCount', "{0} agents", count),
				tooltip: localize('voltIssueCrumbs.openAgent', "Open one of this issue's agents"),
				choices: () => this.chatChoices(this.host.openedIssue ?? issue),
			});
		}
		return crumbs;
	}

	private issueChoices(current: IFleetIssue): IVoltCrumbChoice[] {
		const now = Date.now();
		const listed = this.host.orderedIssues;
		// Opened from a link or a chat, it may not be in the list.
		const issues = listed.some(issue => issue.key === current.key) ? listed : [current, ...listed];
		return issues.map((issue): IVoltCrumbChoice => ({
			id: `issue:${issue.key}`,
			label: issueName(issue),
			description: [issue.stateName || stageName(issue.workflow.stage), issueNow(issue, now)?.text].filter(Boolean).join(' \u00b7 '),
			icon: ticketStateIcon(issue.state),
			current: issue.key === current.key,
			run: () => this.host.open(issue),
		}));
	}

	private chatChoices(issue: IFleetIssue): IVoltCrumbChoice[] {
		const name = ticketChatNamer(issue.key, issueName(issue), this.tickets, this.history);
		return [
			...[...issue.chats].sort((a, b) => b.updatedAt - a.updatedAt).map(chat => chatCrumbChoice(chat, name(chat), false, this.usage, this.commands)),
			newTicketAgentChoice(() => this.host.startAgent(issue)),
		];
	}
}
