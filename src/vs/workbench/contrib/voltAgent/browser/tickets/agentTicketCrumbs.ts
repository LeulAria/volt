/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ticketLabel } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentTicketLink } from '../../common/agentTickets.js';
import { IVoltCrumb, IVoltCrumbChoice, IVoltCrumbContext, VoltCrumbProviders } from '../chrome/voltBreadcrumbs.js';
import { AgentEditorInput, OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { OPEN_FLEET_COMMAND_ID } from '../fleet/agentFleetPageInput.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import { IAgentProjectUsageService } from '../usage/agentProjectUsage.js';
import { START_TICKET_CHAT_COMMAND_ID, ticketStateIcon } from './agentTicketActions.js';
import { chatStateIcon, modelName, shortTime } from './agentFleetIssueModel.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { IAgentTicketService, ticketStateLabel } from './agentTicketService.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';

/** Between the short facts of a choice's description. */
const SEPARATOR = ' \u00b7 ';
/** A chat started on a ticket is titled after it, cut to this (startChatOnTicket). */
const STARTED_TITLE_CHARS = 80;
/** A project's chats offered beside a side chat's parent, as many as the title bar offers. */
const MAX_PROJECT_CHATS = 60;

function newestFirst(a: IAgentSessionMeta, b: IAgentSessionMeta): number {
	return b.updatedAt - a.updatedAt;
}

function stateWord(meta: IAgentSessionMeta): string {
	if (meta.attention) {
		return localize('voltTicketCrumbs.needsYou', "Needs you");
	}
	switch (meta.status) {
		case 'running': return localize('voltTicketCrumbs.working', "Working");
		case 'done': return localize('voltTicketCrumbs.done', "Done");
		case 'error': return localize('voltTicketCrumbs.failed', "Failed");
		case 'cancelled': return localize('voltTicketCrumbs.stopped', "Stopped");
		case 'interrupted': return localize('voltTicketCrumbs.interrupted', "Interrupted");
		case 'idle': return meta.turnCount ? localize('voltTicketCrumbs.idle', "Idle") : localize('voltTicketCrumbs.draft', "Draft");
	}
}

function chatTitle(meta: IAgentSessionMeta | undefined): string {
	return meta?.title || localize('voltTicketCrumbs.newAgent', "New Agent");
}

/** A chat as a crumb's picker offers it: its state, model, cost and age after its name. */
export function chatCrumbChoice(meta: IAgentSessionMeta, name: string, current: boolean, usage: IAgentProjectUsageService, commands: ICommandService): IVoltCrumbChoice {
	const tally = usage.chat(meta.id);
	const cost = tally && tally.costUsd > 0 ? `${formatCost(tally.costUsd)}${tally.unpricedTurns > 0 ? '+' : ''}` : undefined;
	return {
		id: `chat:${meta.id}`,
		label: name,
		description: [stateWord(meta), modelName(meta.model), cost, shortTime(Date.now() - meta.updatedAt)].filter(Boolean).join(SEPARATOR),
		icon: chatStateIcon(meta),
		current,
		run: () => void commands.executeCommand(OPEN_AGENT_COMMAND_ID, meta.id),
	};
}

/**
 * Names a ticket's chats. Chats started on a ticket all carry the ticket's own title, which says
 * nothing next to the ticket's crumb and nothing about which is which: those are "Agent 1",
 * "Agent 2" in the order they were started. A chat with a title of its own keeps it.
 */
export function ticketChatNamer(key: string, ticketName: string, tickets: IAgentTicketService, history: IAgentHistoryService): (meta: IAgentSessionMeta) => string {
	const started = ticketName.slice(0, STARTED_TITLE_CHARS).trim();
	let order: string[] | undefined;
	return meta => {
		if (meta.title.trim() !== started) {
			return chatTitle(meta);
		}
		// Archived ones count too, so archiving a chat does not rename the others.
		order ??= tickets.sessionsFor(key)
			.map(id => history.get(id))
			.filter((chat): chat is IAgentSessionMeta => !!chat && !chat.subagent)
			.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
			.map(chat => chat.id);
		const at = order.indexOf(meta.id);
		return at < 0 ? chatTitle(meta) : localize('voltTicketCrumbs.agentNumber', "Agent {0}", at + 1);
	};
}

export function newTicketAgentChoice(run: () => void): IVoltCrumbChoice {
	return { id: 'new', label: localize('voltTicketCrumbs.newOnTicket', "New Agent on This Ticket"), icon: Codicon.add, run };
}

function linkName(link: IAgentTicketLink): string {
	return link.snapshot ? `${link.snapshot.label} ${link.snapshot.title}` : ticketLabel(link.ref);
}

/** The project a chat's ticket is opened and worked on in; a chat copied from a machine has a folder this computer does not. */
function projectOf(meta: IAgentSessionMeta | undefined): { readonly root: URI; readonly projectName: string } | undefined {
	return meta?.workspaceFolder && !meta.machine ? { root: URI.file(meta.workspaceFolder), projectName: meta.workspaceLabel } : undefined;
}

/**
 * The trails of chats that belong somewhere: a ticket's chat (project, Tracker, the ticket, the
 * chat, whose picker switches between the ticket's agents), and a subagent's or side chat (its
 * parent, then the chat, whose picker switches between the parent's other ones). A chat that is both
 * shows both. Any other chat, and a chat an automation ran, keeps the title bar's own trail.
 */
export class AgentTicketCrumbs extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltTicketCrumbs';

	constructor(
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentProjectUsageService private readonly usage: IAgentProjectUsageService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		// The title bar follows the chats itself; only the links are news to it.
		this._register(VoltCrumbProviders.register({
			order: 10,
			onDidChange: Event.signal(this.tickets.onDidChange),
			provide: context => this.provide(context),
		}));
	}

	private provide({ input, project, base }: IVoltCrumbContext): readonly IVoltCrumb[] | undefined {
		if (!(input instanceof AgentEditorInput)) {
			return undefined;
		}
		// Only a chat an automation ran has a title without a picker: its trail is Automations'.
		const title = base.find(crumb => crumb.className === 'title');
		if (!title?.choices) {
			return undefined;
		}
		const id = input.sessionId;
		const parents = this.parentsOf(id);
		const link = [id, ...[...parents].reverse()].map(chat => this.tickets.ticketOf(chat)).find(found => !!found);
		if (!link && !parents.length) {
			return undefined;
		}
		const trail: IVoltCrumb[] = project ? [project] : [];
		const name = link ? ticketChatNamer(link.key, linkName(link), this.tickets, this.history) : chatTitle;
		if (link) {
			trail.push(...this.ticketCrumbs(link, id));
		}
		parents.forEach((parent, i) => {
			const meta = this.history.get(parent);
			trail.push({
				id: `chat:${parent}`,
				label: meta ? name(meta) : chatTitle(meta),
				tooltip: meta?.title,
				run: () => void this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, parent),
				choices: () => this.besideChat(parent, parents[i - 1], link, name),
			});
		});
		const meta = this.history.get(id);
		const named = meta && link ? name(meta) : undefined;
		trail.push({
			...title,
			// The title bar's own words, unless the chat only repeats its ticket's.
			...(meta && named !== undefined && named !== chatTitle(meta) ? { label: named, tooltip: meta.title } : {}),
			run: undefined,
			choices: () => this.besideChat(id, parents[parents.length - 1], link, name),
		});
		return trail;
	}

	/** The chats this one was started from, the outermost first. */
	private parentsOf(id: string): string[] {
		const parents: string[] = [];
		const seen = new Set([id]);
		for (let parent = this.history.sessionParent(id); parent && !seen.has(parent) && this.history.get(parent); parent = this.history.sessionParent(parent)) {
			seen.add(parent);
			parents.unshift(parent);
		}
		return parents;
	}

	private ticketCrumbs(link: IAgentTicketLink, chatId: string): IVoltCrumb[] {
		const open = () => this.openTicket(link, this.history.get(chatId));
		return [
			{
				id: 'tracker',
				label: localize('voltTicketCrumbs.tracker', "Tracker"),
				icon: Codicon.issues,
				tooltip: localize('voltTicketCrumbs.trackerTip', "Every ticket, in Fleet"),
				run: () => void this.commands.executeCommand(OPEN_FLEET_COMMAND_ID, { tab: 'tickets', list: true }),
			},
			{
				id: `ticket:${link.key}`,
				label: linkName(link),
				renderIcon: container => { container.appendChild(trackerIcon(link.ref.provider, { size: 14 })); },
				run: open,
				choices: () => this.ticketChoices(link, chatId),
			},
		];
	}

	private openTicket(link: IAgentTicketLink, chat: IAgentSessionMeta | undefined): void {
		void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: link.ref, ...projectOf(chat) });
	}

	/** The tickets this project's chats work on, the one worked on last first. */
	private ticketChoices(current: IAgentTicketLink, chatId: string): IVoltCrumbChoice[] {
		const workspaceId = this.history.get(chatId)?.workspaceId;
		const found = new Map<string, { readonly link: IAgentTicketLink; readonly newest: IAgentSessionMeta | undefined; chats: number }>();
		const chats = workspaceId ? this.history.list({ includeArchived: false, inWindow: true, workspaceId }).filter(meta => !meta.subagent).sort(newestFirst) : [];
		for (const meta of chats) {
			const link = this.tickets.ticketOf(meta.id);
			const known = link && found.get(link.key);
			if (known) {
				known.chats++;
			} else if (link) {
				found.set(link.key, { link, newest: meta, chats: 1 });
			}
		}
		if (!found.has(current.key)) {
			found.set(current.key, { link: current, newest: this.history.get(chatId), chats: 0 });
		}
		return [...found.values()].map(({ link, newest, chats }): IVoltCrumbChoice => ({
			id: `ticket:${link.key}`,
			label: linkName(link),
			description: [
				ticketStateLabel(link),
				chats === 1 ? localize('voltTicketCrumbs.oneAgent', "1 agent") : chats ? localize('voltTicketCrumbs.agents', "{0} agents", chats) : undefined,
			].filter(Boolean).join(SEPARATOR),
			icon: ticketStateIcon(link.snapshot?.state),
			current: link.key === current.key,
			run: () => this.openTicket(link, newest),
		}));
	}

	/** The chats beside one: its parent's other ones, else its ticket's, else its project's. */
	private besideChat(id: string, parent: string | undefined, link: IAgentTicketLink | undefined, name: (meta: IAgentSessionMeta) => string): IVoltCrumbChoice[] {
		const own = this.history.get(id);
		let chats: IAgentSessionMeta[];
		if (parent) {
			chats = this.history.list({ includeArchived: false }).filter(meta => this.history.sessionParent(meta.id) === parent);
		} else if (link) {
			chats = this.tickets.sessionsFor(link.key).map(chat => this.history.get(chat)).filter((meta): meta is IAgentSessionMeta => !!meta && !meta.archived && !meta.subagent);
		} else {
			chats = this.history.list({ includeArchived: false, inWindow: true, workspaceId: own?.workspaceId }).filter(meta => !meta.subagent).sort(newestFirst).slice(0, MAX_PROJECT_CHATS);
		}
		// An archived chat, or one past the end of the list, is still where the page is.
		if (own && !chats.some(meta => meta.id === id)) {
			chats.push(own);
		}
		const choices = chats.sort(newestFirst).map(meta => chatCrumbChoice(meta, name(meta), meta.id === id, this.usage, this.commands));
		return link && !parent ? [...choices, newTicketAgentChoice(() => this.startOnTicket(link, own))] : choices;
	}

	/** A new chat with the ticket drafted in its composer, as Fleet's Start Agent makes one. */
	private startOnTicket(link: IAgentTicketLink, chat: IAgentSessionMeta | undefined): void {
		const target = { ref: link.ref, draft: true, ...(link.snapshot ? { summary: { label: link.snapshot.label, title: link.snapshot.title } } : {}) };
		const project = projectOf(chat);
		void (project
			? this.commands.executeCommand(START_TICKET_CHAT_COMMAND_ID, { ...project, ...target })
			: this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, target));
	}
}
