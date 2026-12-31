/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { isTicketRef, IVoltTicketRef } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { OPEN_FLEET_COMMAND_ID } from '../fleet/agentFleetPageInput.js';
import { IAgentTicketPageTarget, OPEN_CHAT_TICKET_PAGE_COMMAND_ID, OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { visibleChatSession } from '../workspace/agentVisibleChat.js';
import { CONNECT_TICKET_TRACKER_COMMAND_ID, connectTicketTracker, LINK_TICKET_COMMAND_ID, linkTicketToChat, OPEN_TICKET_COMMAND_ID, openTicket, SPIN_OFF_CHAT_COMMAND_ID, spinOffChat, START_TICKET_CHAT_COMMAND_ID, startChatOnTicket, ticketStateIcon, UNLINK_TICKET_COMMAND_ID } from './agentTicketActions.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { TICKET_ACTIVITY_RANK, ticketActivity } from '../../common/agentTickets.js';
import { AgentTicketCrumbs } from './agentTicketCrumbs.js';
import { AgentTicketLogService, IAgentTicketLogService } from './agentTicketLog.js';
import { AgentTicketService, IAgentTicketService } from './agentTicketService.js';
import { AgentTrackerAutomation } from './agentTrackerAutomation.js';
import { AgentTrackerService } from './agentTrackerService.js';
import { IAgentTrackerService, OPEN_ISSUE_EXPLORER_COMMAND_ID, TRACKER_AGENT_WRITES_SETTING, TRACKER_AUTOMATION_FAILURE_SETTING, TRACKER_AUTOMATION_MERGE_SETTING, TRACKER_AUTOMATION_PR_LINK_SETTING, TRACKER_AUTOMATION_START_SETTING, TRACKER_BRANCH_TEMPLATE_SETTING, TRACKER_OAUTH_CLIENTS_SETTING } from './agentTrackers.js';
import { IAgentTrackerTriggerService } from './agentTrackerTriggers.js';
import { AgentTrackerTriggerService, AgentTrackerTriggerStarter } from './agentTrackerTriggerService.js';
import { TRACKER_TRIGGERS_SETTING, trackerTriggersSchema } from '../../common/agentTrackerTriggers.js';
import './agentTrackers.contribution.js';
import './agentTrackerTriggerPalette.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';

// Eager: its agent tools and the ticket line of each turn are there before the first chat runs.
registerSingleton(IAgentTicketService, AgentTicketService, InstantiationType.Eager);
registerSingleton(IAgentTicketLogService, AgentTicketLogService, InstantiationType.Delayed);
registerSingleton(IAgentTrackerService, AgentTrackerService, InstantiationType.Delayed);
registerSingleton(IAgentTrackerTriggerService, AgentTrackerTriggerService, InstantiationType.Eager);
registerWorkbenchContribution2(AgentTicketCrumbs.ID, AgentTicketCrumbs, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentTrackerAutomation.ID, AgentTrackerAutomation, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentTrackerTriggerStarter.ID, AgentTrackerTriggerStarter, WorkbenchPhase.AfterRestored);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'voltTickets',
	title: localize('voltTickets.configTitle', "Issue Trackers"),
	type: 'object',
	properties: {
		[TRACKER_AUTOMATION_START_SETTING]: { type: 'boolean', default: false, description: localize('voltTickets.autoStart', "When an agent starts on a ticket, move the ticket to the tracker's first in-progress status.") },
		[TRACKER_AUTOMATION_PR_LINK_SETTING]: { type: 'boolean', default: true, description: localize('voltTickets.autoPr', "When a ticket's chat opens a pull request, record the pull request on the ticket in its tracker.") },
		[TRACKER_AUTOMATION_MERGE_SETTING]: { type: 'boolean', default: false, description: localize('voltTickets.autoMerge', "When that pull request merges, move the ticket to the tracker's first done status, where its workflow allows.") },
		[TRACKER_AUTOMATION_FAILURE_SETTING]: { type: 'boolean', default: false, description: localize('voltTickets.autoFail', "When an agent run fails, leave the ticket open and comment that the run failed.") },
		[TRACKER_AGENT_WRITES_SETTING]: {
			type: 'string', enum: ['ask', 'allow', 'never'], default: 'ask',
			enumDescriptions: [
				localize('voltTickets.writesAsk', "Ask before an agent changes a ticket."),
				localize('voltTickets.writesAllow', "Let agents change tickets. Replacing a description still asks."),
				localize('voltTickets.writesNever', "Agents only read tickets."),
			],
			description: localize('voltTickets.writes', "Whether agents may change tickets in their tracker (status, comments, labels, assignee, priority, pull request links)."),
		},
		[TRACKER_BRANCH_TEMPLATE_SETTING]: { type: 'string', default: '{type}/{id}-{title}', description: localize('voltTickets.branchTemplate', "The name of a branch made from a ticket. {type} is feature, or fix for a bug; {id} the ticket's key or number; {title} its title.") },
		[TRACKER_OAUTH_CLIENTS_SETTING]: { type: 'object', default: {}, additionalProperties: { type: 'string' }, description: localize('voltTickets.oauthClients', "Client ids of OAuth apps registered for browser sign-in, by tracker (linear, gitlab, jira).") },
		// Application scope: a workspace's settings must not be able to turn a trigger on.
		[TRACKER_TRIGGERS_SETTING]: { ...trackerTriggersSchema(), scope: ConfigurationScope.APPLICATION },
	},
});

/** The chat a command acts on: the one named, else the one on screen. */
function chatFor(accessor: ServicesAccessor, sessionId: unknown): string | undefined {
	const chat = typeof sessionId === 'string' && sessionId ? sessionId : visibleChatSession(accessor);
	if (!chat) {
		accessor.get(INotificationService).info(localize('voltTicket.noChat', "Open a chat first."));
	}
	return chat;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: LINK_TICKET_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.linkCommand', "Link Ticket to Chat"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.issues });
	}
	override async run(accessor: ServicesAccessor, sessionId?: unknown): Promise<void> {
		const chat = chatFor(accessor, sessionId);
		if (chat) {
			await accessor.get(IInstantiationService).invokeFunction(linkTicketToChat, chat);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: UNLINK_TICKET_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.unlinkCommand', "Unlink Ticket from Chat"), category: localize2('volt', "Volt"), f1: true });
	}
	override run(accessor: ServicesAccessor, sessionId?: unknown): void {
		const chat = chatFor(accessor, sessionId);
		if (chat) {
			accessor.get(IAgentTicketService).unlink(chat);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_TICKET_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.openCommand', "Open Chat's Ticket in Tracker"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.linkExternal });
	}
	override async run(accessor: ServicesAccessor, sessionId?: unknown): Promise<void> {
		const chat = chatFor(accessor, sessionId);
		if (chat) {
			await accessor.get(IInstantiationService).invokeFunction(openTicket, chat);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: SPIN_OFF_CHAT_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.spinOffCommand', "Spin Off a Linked Chat"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.add });
	}
	override async run(accessor: ServicesAccessor, sessionId?: unknown, preset?: { readonly task?: string; readonly ownBranch?: boolean }): Promise<string | undefined> {
		const chat = chatFor(accessor, sessionId);
		return chat ? accessor.get(IInstantiationService).invokeFunction(spinOffChat, chat, preset) : undefined;
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: CONNECT_TICKET_TRACKER_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.connectCommand', "Connect Ticket Tracker (Linear, Jira, Trello)"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.plug });
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IInstantiationService).invokeFunction(connectTicketTracker);
	}
});

/** Starts a chat on a ticket: `{ root, projectName, ref }` from the Fleet page's Tickets group. */
CommandsRegistry.registerCommand(START_TICKET_CHAT_COMMAND_ID, (accessor, target: { readonly root: URI; readonly projectName: string; readonly ref: IVoltTicketRef; readonly draft?: boolean; readonly background?: boolean; readonly summary?: { readonly label: string; readonly title: string } }) =>
	accessor.get(IInstantiationService).invokeFunction(startChatOnTicket, URI.revive(target.root), target.projectName, target.ref, { draft: target.draft === true, background: target.background === true, summary: target.summary }), 'internal');

/** Opens Fleet's Tracker tab on a ticket (`{ ref, root?, projectName? }`); without one, on the tab as it is. */
CommandsRegistry.registerCommand(OPEN_TICKET_PAGE_COMMAND_ID, async (accessor, target?: Partial<IAgentTicketPageTarget>) => {
	const issue: IAgentTicketPageTarget | undefined = !isTicketRef(target?.ref) ? undefined : { ref: target.ref, ...(target.root ? { root: URI.revive(target.root) } : {}), ...(target.projectName ? { projectName: target.projectName } : {}) };
	await accessor.get(ICommandService).executeCommand(OPEN_FLEET_COMMAND_ID, { tab: 'tickets', issue });
}, 'internal');

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_ISSUE_EXPLORER_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.openExplorer', "Open Issues"), category: localize2('volt', "Volt"), f1: true, icon: Codicon.issues });
	}
	override async run(accessor: ServicesAccessor, target?: { readonly ref?: IVoltTicketRef }): Promise<void> {
		await accessor.get(ICommandService).executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, isTicketRef(target?.ref) ? { ref: target.ref } : {});
	}
});

CommandsRegistry.registerCommand(OPEN_CHAT_TICKET_PAGE_COMMAND_ID, async (accessor, sessionId: string) => {
	const linked = typeof sessionId === 'string' ? accessor.get(IAgentTicketService).ticketOf(sessionId) : undefined;
	if (!linked) {
		return;
	}
	const meta = accessor.get(IAgentHistoryService).get(sessionId);
	await accessor.get(ICommandService).executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, {
		ref: linked.ref,
		...(meta?.workspaceFolder ? { root: URI.file(meta.workspaceFolder), projectName: meta.workspaceLabel } : {}),
	});
}, 'internal');

export const GO_TO_TICKET_COMMAND_ID = 'volt.ticket.goTo';

/**
 * Go to Ticket: every open ticket in a Quick Pick, the ones waiting on you first, then the ones being
 * worked on, each with whose turn it is and where it lives. Picking one opens it in Fleet's Tracker tab.
 */
registerAction2(class extends Action2 {
	constructor() {
		super({ id: GO_TO_TICKET_COMMAND_ID, visibility: 'internal', title: localize2('voltTicket.goTo', "Go to Ticket..."), category: localize2('volt', "Volt"), f1: true, icon: Codicon.issues });
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const tickets = accessor.get(IAgentTicketService);
		const history = accessor.get(IAgentHistoryService);
		const quickInput = accessor.get(IQuickInputService);
		const commands = accessor.get(ICommandService);
		interface ITicketPick extends IQuickPickItem { readonly target: IAgentTicketPageTarget; readonly rank: number; readonly updatedAt: number }
		const picker = quickInput.createQuickPick<ITicketPick>();
		picker.title = localize('voltTicket.goToTitle', "Go to Ticket");
		picker.placeholder = localize('voltTicket.goToPlaceholder', "Search tickets by number, title, label or project");
		picker.matchOnDescription = true;
		picker.matchOnDetail = true;
		picker.busy = true;
		const fill = () => {
			const items: ITicketPick[] = [];
			for (const project of tickets.knownProjectTickets) {
				for (const ticket of project.tickets) {
					const chats = tickets.sessionsFor(ticket.key).map(id => history.get(id)).filter((meta): meta is IAgentSessionMeta => !!meta && !meta.archived);
					const activity = ticketActivity(chats.map(meta => ({ status: meta.status, attention: meta.attention, unread: meta.unread, turnCount: meta.turnCount })));
					const turn = activity === 'needsYou' ? localize('voltTicket.goTo.needs', "Needs you") : activity === 'review' ? localize('voltTicket.goTo.review', "Reply to read") : activity === 'working' ? localize('voltTicket.goTo.working', "Working") : '';
					items.push({
						label: `${ticket.label} ${ticket.title}`,
						description: [turn, chats.length ? (chats.length === 1 ? localize('voltTicket.goTo.oneChat', "1 chat") : localize('voltTicket.goTo.chats', "{0} chats", chats.length)) : ''].filter(Boolean).join(' \u00b7 '),
						detail: [project.source ? `${project.source} \u00b7 ${project.projectName}` : project.projectName, ticket.stateName, ...ticket.labels].filter(Boolean).join(' \u00b7 '),
						iconClass: ThemeIcon.asClassName(activity === 'needsYou' || activity === 'review' ? Codicon.bellDot : ticketStateIcon(ticket.state)),
						target: { ref: ticket.ref, root: project.root, projectName: project.projectName },
						rank: TICKET_ACTIVITY_RANK[activity],
						updatedAt: ticket.updatedAt ?? 0,
					});
				}
			}
			items.sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt);
			picker.items = items;
		};
		fill();
		void tickets.projectTickets().then(() => {
			fill();
			picker.busy = false;
		}, () => picker.busy = false);
		const picked = await new Promise<ITicketPick | undefined>(resolve => {
			picker.onDidAccept(() => resolve(picker.selectedItems[0] ?? picker.activeItems[0]));
			picker.onDidHide(() => resolve(undefined));
			picker.show();
		});
		picker.dispose();
		if (picked) {
			await commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, picked.target);
		}
	}
});
