/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltTicketRef, IVoltTicketSummary, ticketContextBlock, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorMessage, VoltTicketState } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IAgentWorktreeService } from '../../../../services/voltRuntime/common/git/agentWorktree.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { chatDigest, IRecordTurn, turnWork } from '../../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { runModelRef } from '../../common/agentRunModel.js';
import { spinOffContext, spinOffPrompt } from '../../common/agentTickets.js';
import { composeInChat, sendInChat } from '../pullRequests/agentPullRequestUi.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { newAgentChat } from '../workspace/agentPanels.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';
import { IAgentTicketService } from './agentTicketService.js';
import { OPEN_TRACKER_INTEGRATIONS_COMMAND_ID } from './agentTrackers.js';

export const LINK_TICKET_COMMAND_ID = 'volt.ticket.link';
export const UNLINK_TICKET_COMMAND_ID = 'volt.ticket.unlink';
export const OPEN_TICKET_COMMAND_ID = 'volt.ticket.open';
export const SPIN_OFF_CHAT_COMMAND_ID = 'volt.ticket.spinOff';
export const CONNECT_TICKET_TRACKER_COMMAND_ID = 'volt.ticket.connect';
export const START_TICKET_CHAT_COMMAND_ID = 'volt.ticket.startChat';

/** Characters of the parent chat's digest a spun-off chat is given. */
const DIGEST_CHARS = 6_000;

export function ticketStateIcon(state: VoltTicketState | undefined): ThemeIcon {
	switch (state) {
		case 'started': return Codicon.circleLargeFilled;
		case 'done': return Codicon.passFilled;
		case 'canceled': return Codicon.circleSlash;
		default: return Codicon.circleLarge;
	}
}

interface ITicketPick extends IQuickPickItem {
	readonly ref?: IVoltTicketRef;
	readonly connect?: boolean;
}

/**
 * Asks which ticket the chat works on: the repository's open issues and what is assigned to the
 * user in the trackers they connected, or whatever they paste (a URL, `#12`, `ENG-12`).
 */
export async function linkTicketToChat(accessor: ServicesAccessor, sessionId: string): Promise<boolean> {
	const tickets = accessor.get(IAgentTicketService);
	const quickInput = accessor.get(IQuickInputService);
	const notifications = accessor.get(INotificationService);
	const instantiation = accessor.get(IInstantiationService);

	const store = new DisposableStore();
	const picker = store.add(quickInput.createQuickPick<ITicketPick>());
	picker.title = localize('voltTicket.linkTitle', "Link a Ticket to This Chat");
	picker.placeholder = localize('voltTicket.linkPlaceholder', "Paste a ticket URL, or type #12 or ENG-12");
	picker.matchOnDescription = true;
	picker.matchOnDetail = true;
	picker.busy = true;
	const connect: ITicketPick = { label: localize('voltTicket.connectItem', "Connect an Issue Tracker"), iconClass: ThemeIcon.asClassName(Codicon.plug), connect: true, alwaysShow: true };
	let suggested: ITicketPick[] = [];
	let typed: ITicketPick | undefined;
	const render = () => {
		picker.items = [...(typed ? [typed] : []), ...suggested, connect];
	};
	const toPick = (ticket: IVoltTicketSummary): ITicketPick => ({
		label: `${ticket.label}  ${ticket.title}`,
		description: ticket.stateName,
		detail: [VOLT_TICKET_PROVIDER_LABELS[ticket.ref.provider], ticket.ref.scope, ticket.assignees.join(', ')].filter(Boolean).join(' \u00b7 '),
		iconClass: ThemeIcon.asClassName(ticketStateIcon(ticket.state)),
		ref: ticket.ref,
	});
	render();
	void tickets.suggestions(sessionId).then(found => {
		suggested = found.tickets.map(toPick);
		picker.busy = false;
		render();
	}, () => {
		picker.busy = false;
	});
	let parseRun = 0;
	store.add(picker.onDidChangeValue(async value => {
		const run = ++parseRun;
		const ref = value.trim() ? await tickets.parse(value, sessionId) : undefined;
		if (run !== parseRun) {
			return;
		}
		typed = ref
			? { label: localize('voltTicket.linkTyped', "Link {0}", value.trim()), description: VOLT_TICKET_PROVIDER_LABELS[ref.provider], iconClass: ThemeIcon.asClassName(Codicon.link), alwaysShow: true, ref }
			: undefined;
		render();
	}));
	const picked = await new Promise<ITicketPick | undefined>(resolve => {
		store.add(picker.onDidAccept(() => resolve(picker.selectedItems[0] ?? picker.activeItems[0])));
		store.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
	store.dispose();
	if (!picked) {
		return false;
	}
	if (picked.connect) {
		return instantiation.invokeFunction(connectTicketTracker);
	}
	if (!picked.ref) {
		return false;
	}
	try {
		await tickets.link(sessionId, picked.ref, 'user');
		return true;
	} catch (err) {
		notifications.error(localize('voltTicket.linkFailed', "The ticket was not linked: {0}", voltTicketErrorMessage(err)));
		return false;
	}
}

/** Connecting a tracker lives in Volt Settings > Integrations: this opens it. */
export async function connectTicketTracker(accessor: ServicesAccessor): Promise<boolean> {
	await accessor.get(ICommandService).executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID);
	return false;
}

export async function openTicket(accessor: ServicesAccessor, sessionId: string): Promise<void> {
	const url = accessor.get(IAgentTicketService).ticketOf(sessionId)?.snapshot?.url;
	if (url) {
		await accessor.get(IOpenerService).open(URI.parse(url), { openExternal: true });
	}
}

/** How a chat on a ticket begins: sent at once, or written into its composer for the user to read, change and send. */
export interface IStartTicketChatOptions {
	/** Leave "Work on #12: title" in the composer instead of sending; the ticket goes with the first message the user sends. */
	readonly draft?: boolean;
	/**
	 * Make the chat without opening it: what is on screen and the focus stay as they are. With `draft`
	 * (a card dropped on the board's Agent column) it holds the task in its saved draft; without, the
	 * task is sent and the agent works in the background (a tracker trigger). A background start that
	 * cannot read the ticket, or that the chat refuses, rejects instead of notifying.
	 */
	readonly background?: boolean;
	/**
	 * The ticket's key and title, already known to the caller (the Issues list). With `draft` the chat
	 * opens at once with the task drafted; the full ticket is read meanwhile and handed to the agent
	 * with the first message, instead of the chat waiting on the tracker before it appears.
	 */
	readonly summary?: { readonly label: string; readonly title: string };
}

const TICKET_BRIEF = 'Read the ticket below, look at the code it concerns, then do the work it describes and verify it. If the ticket is unclear or larger than one piece of work, say so and propose how to split it before changing code.';

/**
 * Starts a chat on a ticket in its project: the ticket is linked before the first message, which
 * hands the agent the ticket and asks it to do the work. With `draft` nothing is sent: the task
 * waits in the composer and the ticket rides along with whatever the user sends first. Resolves to
 * the new chat.
 */
export async function startChatOnTicket(accessor: ServicesAccessor, root: URI, projectName: string, ref: IVoltTicketRef, options?: IStartTicketChatOptions): Promise<string | undefined> {
	const tickets = accessor.get(IAgentTicketService);
	const notifications = accessor.get(INotificationService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	const workspace = accessor.get(IAgentWorkspaceService);
	const history = accessor.get(IAgentHistoryService);
	const editorGroups = accessor.get(IEditorGroupsService);
	const instantiation = accessor.get(IInstantiationService);
	const orchestrator = accessor.get(IAgentOrchestratorService);
	const runtime = accessor.get(IAgentRuntimeService);
	const configurationService = accessor.get(IConfigurationService);
	if (options?.draft && options.summary) {
		return startDraftFast(tickets, notifications, sessionContext, workspace, history, editorGroups, instantiation, root, projectName, ref, options.summary, options.background === true);
	}
	let ticket;
	try {
		ticket = await tickets.read(ref);
	} catch (err) {
		if (options?.background && !options.draft) {
			throw err;
		}
		notifications.error(localize('voltTicket.startFailed', "The ticket could not be read: {0}", voltTicketErrorMessage(err)));
		return undefined;
	}
	let chatId: string;
	if (options?.background) {
		chatId = AgentEditorInput.getNewEditorUri().path.replace(/\//g, '');
		attachSessionToProject(sessionContext, workspace, history, chatId, sessionContext.registerProject(root, projectName));
	} else {
		chatId = (await newAgentChat(sessionContext, workspace, history, editorGroups, instantiation, root, projectName)).sessionId;
	}
	await tickets.link(chatId, ticket.ref, 'user');
	history.open(chatId).setMeta({ title: `${ticket.label} ${ticket.title}`.slice(0, 80) });
	const task = localize('voltTicket.startTask', "Work on {0}: {1}", ticket.label, ticket.title);
	const others = tickets.sessionsFor(ticket.key).filter(id => id !== chatId);
	const notes = others.length ? [`${others.length} other Volt chat${others.length === 1 ? ' works' : 's work'} on this ticket: read_ticket lists them. Check what they did before repeating it.`] : [];
	const brief = TICKET_BRIEF;
	if (options?.draft) {
		// The agent hears the ticket with the user's first message; the composer holds only the task.
		tickets.setHandoff(chatId, `${brief}\n\n${ticketContextBlock(ticket, { notes })}`);
		if (options.background) {
			history.open(chatId).saveDraft({ text: task, mentions: [], queue: [] });
			return chatId;
		}
		await instantiation.invokeFunction(next => composeInChat(next, chatId, task));
		return chatId;
	}
	const text = `${task}\n\n${brief}\n\n${ticketContextBlock(ticket, { notes })}`;
	if (options?.background) {
		// No pane to send from: the orchestrator runs the turn in the chat, as it does for automations.
		const modelRef = runModelRef(runtime, configurationService, {});
		const result = await orchestrator.submit(chatId, { text, display: { text: task }, mode: 'Agent', ...(modelRef ? { modelRef } : {}) }, 'auto');
		if (result.outcome === 'rejected') {
			throw new Error(result.reason ?? localize('voltTicket.startRejected', "The chat refused the task."));
		}
		return chatId;
	}
	await instantiation.invokeFunction(next => sendInChat(next, chatId, text, task));
	return chatId;
}

/**
 * The quick draft start: the chat opens (or, in the background, is made) straight away with "Work on
 * #12: title" in its composer, titled and linked. The tracker is read alongside; until it answers, the
 * agent's handoff names the ticket and points it at read_ticket, then it carries the whole ticket.
 */
async function startDraftFast(
	tickets: IAgentTicketService,
	notifications: INotificationService,
	sessionContext: IVoltSessionContextService,
	workspace: IAgentWorkspaceService,
	history: IAgentHistoryService,
	editorGroups: IEditorGroupsService,
	instantiation: IInstantiationService,
	root: URI,
	projectName: string,
	ref: IVoltTicketRef,
	summary: { readonly label: string; readonly title: string },
	background: boolean,
): Promise<string> {
	const reading = tickets.read(ref);
	reading.catch(() => undefined); // Answered below, once the chat exists.
	let chatId: string;
	if (background) {
		chatId = AgentEditorInput.getNewEditorUri().path.replace(/\//g, '');
		attachSessionToProject(sessionContext, workspace, history, chatId, sessionContext.registerProject(root, projectName));
	} else {
		chatId = (await newAgentChat(sessionContext, workspace, history, editorGroups, instantiation, root, projectName)).sessionId;
	}
	const task = localize('voltTicket.startTask', "Work on {0}: {1}", summary.label, summary.title);
	history.open(chatId).setMeta({ title: `${summary.label} ${summary.title}`.slice(0, 80) });
	tickets.setHandoff(chatId, `${TICKET_BRIEF}\n\nThe ticket is ${summary.label}: ${summary.title}. Call read_ticket for its description and comments.`);
	if (background) {
		history.open(chatId).saveDraft({ text: task, mentions: [], queue: [] });
	} else {
		await instantiation.invokeFunction(next => composeInChat(next, chatId, task));
	}
	void tickets.link(chatId, ref, 'user').catch(() => undefined);
	void reading.then(ticket => {
		const others = tickets.sessionsFor(ticket.key).filter(id => id !== chatId);
		const notes = others.length ? [`${others.length} other Volt chat${others.length === 1 ? ' works' : 's work'} on this ticket: read_ticket lists them. Check what they did before repeating it.`] : [];
		tickets.setHandoff(chatId, `${TICKET_BRIEF}\n\n${ticketContextBlock(ticket, { notes })}`);
	}, err => notifications.warn(localize('voltTicket.startReadLater', "The ticket could not be read yet ({0}); the agent reads it with read_ticket.", voltTicketErrorMessage(err))));
	return chatId;
}

/**
 * Opens a new chat for a piece of work that came up in `parentId`: the same project, the same
 * ticket, and the parent's checkout and branch (`ownBranch`: a new worktree started from it). The two
 * list each other, and the new chat's first message carries the ticket and what the parent did.
 * Without `task` the chat opens empty for the user to say what it is for; with one, it is sent.
 */
export async function spinOffChat(accessor: ServicesAccessor, parentId: string, preset?: { readonly task?: string; readonly ownBranch?: boolean }): Promise<string | undefined> {
	const tickets = accessor.get(IAgentTicketService);
	const notifications = accessor.get(INotificationService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	const workspace = accessor.get(IAgentWorkspaceService);
	const history = accessor.get(IAgentHistoryService);
	const editorGroups = accessor.get(IEditorGroupsService);
	const instantiation = accessor.get(IInstantiationService);
	const runtime = accessor.get(IAgentRuntimeService);
	const worktrees = accessor.get(IAgentWorktreeService);
	const logService = accessor.get(ILogService);

	const binding = sessionContext.bindingFor(parentId);
	const project = binding ? sessionContext.getProject(binding.projectId) : undefined;
	if (!project || project.scratch) {
		notifications.info(localize('voltTicket.spinOffNoProject', "Open the chat in a project first: a spun-off chat works in the same project."));
		return undefined;
	}
	const parent = history.get(parentId);
	const parentTitle = parent?.title || localize('voltTicket.untitled', "Untitled chat");
	const link = tickets.ticketOf(parentId);
	const task = preset?.task?.trim();
	const parentBranch = parent?.worktreeBranch;

	const input = await newAgentChat(sessionContext, workspace, history, editorGroups, instantiation, project.root, project.displayName);
	const childId = input.sessionId;
	let where: string;
	if (preset?.ownBranch) {
		try {
			const base = tickets.branchNameFor(parentId) ?? `volt/${childId.slice(-8)}`;
			const created = await worktrees.create(project.root.fsPath, {
				kind: 'new',
				name: `${base}-${childId.slice(-4)}`,
				...(parentBranch ? { from: `refs/heads/${parentBranch}` } : {}),
			});
			runtime.rememberWorktree(childId, created.path, created.branch);
			history.open(childId).setMeta({ worktreePath: created.path, worktreeBranch: created.branch });
			where = `You work in your own worktree ${created.path} on the new branch ${created.branch}${parentBranch ? `, started from ${parentBranch}` : ''}; the other chat's uncommitted changes are not in it.`;
		} catch (err) {
			notifications.error(localize('voltTicket.worktreeFailed', "The new chat's branch could not be made: {0}", err instanceof Error ? err.message : String(err)));
			return undefined;
		}
	} else if (parent?.worktreePath && parentBranch) {
		runtime.rememberWorktree(childId, parent.worktreePath, parentBranch);
		history.open(childId).setMeta({ worktreePath: parent.worktreePath, worktreeBranch: parentBranch });
		where = `You share its checkout ${parent.worktreePath} and branch ${parentBranch}: its changes, committed or not, are there, and it sees yours. Do not switch branches or discard changes you did not make.`;
	} else {
		where = `You share its checkout (${project.root.fsPath}) and branch: its changes, committed or not, are there, and it sees yours. Do not switch branches or discard changes you did not make.`;
	}
	if (task) {
		history.open(childId).setMeta({ title: task.split('\n')[0].slice(0, 80) });
	}
	await tickets.recordSpinOff(parentId, childId);

	// What the parent has done (read from its log) and the ticket (read from the tracker).
	const digestRead = history.open(parentId).load().then(transcript => {
		const turns = transcript.turns.map((turn): IRecordTurn => {
			const work = turnWork(turn.assistant?.message);
			return {
				user: turn.user.text,
				at: turn.user.at,
				...(turn.assistant ? { reply: turn.assistant.text, status: turn.assistant.status } : {}),
				...(work ? { work } : {}),
			};
		});
		return turns.length ? chatDigest(turns, DIGEST_CHARS, parent?.worktreePath ?? project.root.fsPath) : undefined;
	}, err => {
		logService.warn('[volt-tickets] could not read the chat to spin off from', err);
		return undefined;
	});
	const ticketRead = link ? tickets.read(link.ref).then(ticket => ticketContextBlock(ticket, { bodyChars: 8_000, comments: 8 }), err => {
		// The link is inherited all the same; the new chat can read_ticket when the tracker answers.
		logService.warn('[volt-tickets] could not read the ticket for a spun-off chat', err);
		return undefined;
	}) : Promise.resolve(undefined);

	if (task) {
		const [digest, ticketBlock] = await Promise.all([digestRead, ticketRead]);
		const text = spinOffPrompt({ task, parentTitle, parentId, where, ...(ticketBlock ? { ticketBlock } : {}), ...(digest ? { digest } : {}) });
		await instantiation.invokeFunction(next => sendInChat(next, childId, text, task));
		return childId;
	}
	// The chat is on screen with an empty composer at once; its first message takes what is read by then.
	tickets.setHandoff(childId, spinOffContext({ parentTitle, parentId, where }));
	const digest = await digestRead;
	tickets.setHandoff(childId, spinOffContext({ parentTitle, parentId, where, ...(digest ? { digest } : {}) }));
	const ticketBlock = await ticketRead;
	if (ticketBlock) {
		tickets.setHandoff(childId, spinOffContext({ parentTitle, parentId, where, ticketBlock, ...(digest ? { digest } : {}) }));
	}
	return childId;
}
