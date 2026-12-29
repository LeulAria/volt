/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltTicketRef, IVoltTicketSummary, VOLT_TICKET_PROVIDER_LABELS, VoltTicketState, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueDetail, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentPrLink, visibleLinks } from '../../common/agentPullRequests.js';
import { ITicketWorkflow, looksLikeTesting, TICKET_WORKFLOW_STAGES, TicketWaitReason, ticketWorkflow, TicketWorkflowStage } from '../../common/agentTickets.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { composeInChat, sendInChat } from '../pullRequests/agentPullRequestUi.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { changeIssues } from './agentIssueChangeNotice.js';
import { START_TICKET_CHAT_COMMAND_ID } from './agentTicketActions.js';
import { IAgentTicketService } from './agentTicketService.js';
import { CREATE_TICKET_BRANCH_COMMAND_ID, IAgentTrackerService, START_TICKET_AGENT_COMMAND_ID } from './agentTrackers.js';

/**
 * A ticket as Volt's issue views see it (Fleet's Issues tab, the issue page, the ticket page): the
 * tracker's read, the chats on it, their pull requests, and where it stands in Volt's workflow;
 * and every action those views offer on it, so they all act alike.
 */

/** One ticket as the tab shows it, whatever it was read from. */
export interface IFleetIssue {
	readonly key: string;
	readonly ref: IVoltTicketRef;
	readonly label: string;
	readonly title: string;
	readonly url: string;
	readonly state: VoltTicketState;
	readonly stateName: string;
	readonly assignees: readonly string[];
	readonly labels: readonly string[];
	readonly updatedAt?: number;
	/** The tracker's own read, when it came from a connected tracker's list. */
	readonly tracker?: IVoltTrackerIssue;
	/** The project a chat on it starts in, when it came from a project's repository. */
	readonly root?: URI;
	readonly projectName?: string;
	/** Its chats, the working ones first. */
	readonly chats: readonly IAgentSessionMeta[];
	readonly pullRequests: readonly IAgentPrLink[];
	readonly workflow: ITicketWorkflow;
}

export function stageName(stage: TicketWorkflowStage): string {
	switch (stage) {
		case 'backlog': return localize('voltFleetIssues.stage.backlog', "Backlog");
		case 'agent': return localize('voltFleetIssues.stage.agent', "Agent");
		case 'test': return localize('voltFleetIssues.stage.test', "Agent test");
		case 'review': return localize('voltFleetIssues.stage.review', "Review");
		case 'pr': return localize('voltFleetIssues.stage.pr', "Pull request");
		case 'done': return localize('voltFleetIssues.stage.done', "Done");
	}
}

/** Waits that mean something went wrong, drawn in the error colour. */
export const BAD_WAITS = new Set<TicketWaitReason>(['stopped', 'checksFailed', 'conflicts', 'changesRequested']);

export function shortTime(ms: number): string {
	const minutes = Math.max(0, Math.round(ms / 60_000));
	if (minutes < 1) {
		return localize('voltFleetIssues.now', "now");
	}
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.round(minutes / 60);
	return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

export function modelName(model: string | undefined): string | undefined {
	if (!model) {
		return undefined;
	}
	const last = model.split(':').pop() ?? model;
	return last.replace(/^claude-/, '').replace(/-(\d)-(\d)$/, ' $1.$2').replace(/^./, c => c.toUpperCase());
}

export function prLabel(link: IAgentPrLink): string {
	return `#${link.number}`;
}

export function openPullRequests(issue: IFleetIssue): IAgentPrLink[] {
	return issue.pullRequests.filter(link => !link.snapshot || link.snapshot.state === 'open' || link.snapshot.state === 'draft');
}

/** What is happening on a ticket, in a few words for its row. */
export function issueMeta(issue: IFleetIssue, now: number): string {
	const { workflow } = issue;
	const running = issue.chats.find(chat => chat.status === 'running');
	const pr = openPullRequests(issue)[0];
	const sep = ' \u00b7 ';
	switch (workflow.wait) {
		case 'approval': return localize('voltFleetIssues.meta.approval', "Waiting for your approval");
		case 'question': return localize('voltFleetIssues.meta.question', "Agent asked you something");
		case 'review': {
			const chat = issue.chats.find(item => item.status === 'done') ?? issue.chats[0];
			return [localize('voltFleetIssues.meta.review', "Ready for review"), chat ? shortTime(now - chat.updatedAt) : undefined].filter(Boolean).join(sep);
		}
		case 'stopped': return localize('voltFleetIssues.meta.stopped', "Agent run stopped");
		case 'checksFailed': return [pr ? prLabel(pr) : undefined, localize('voltFleetIssues.meta.checksFailed', "checks failed")].filter(Boolean).join(sep);
		case 'changesRequested': return [pr ? prLabel(pr) : undefined, localize('voltFleetIssues.meta.changes', "changes requested")].filter(Boolean).join(sep);
		case 'conflicts': return [pr ? prLabel(pr) : undefined, localize('voltFleetIssues.meta.conflicts', "merge conflicts")].filter(Boolean).join(sep);
		case 'mergeable': return [pr ? prLabel(pr) : undefined, localize('voltFleetIssues.meta.checksPassed', "checks passed"), localize('voltFleetIssues.meta.mergeable', "ready to merge")].filter(Boolean).join(sep);
	}
	switch (workflow.stage) {
		case 'agent':
		case 'test': {
			const verb = workflow.stage === 'test' ? localize('voltFleetIssues.meta.testing', "Testing") : localize('voltFleetIssues.meta.building', "Building");
			return [verb, modelName(running?.model), running?.lastPromptAt ? shortTime(now - running.lastPromptAt) : undefined].filter(Boolean).join(sep);
		}
		case 'pr': {
			const checks = pr?.snapshot?.checks.state;
			const words = running ? localize('voltFleetIssues.meta.agentFixing', "agent at work")
				: checks === 'pending' ? localize('voltFleetIssues.meta.checksRunning', "checks running")
					: pr?.snapshot?.state === 'draft' ? localize('voltFleetIssues.meta.draft', "draft")
						: localize('voltFleetIssues.meta.inReview', "in review");
			return [pr ? prLabel(pr) : undefined, words].filter(Boolean).join(sep);
		}
		case 'done': {
			const merged = issue.pullRequests.find(link => link.snapshot?.state === 'merged');
			return merged ? localize('voltFleetIssues.meta.merged', "Merged {0}", prLabel(merged)) : issue.stateName;
		}
		default:
			return issue.stateName;
	}
}

export function initials(name: string): string {
	const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
	return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A name's own colour, so the same person reads the same everywhere. */
export function avatarHue(name: string): number {
	let hash = 0;
	for (let i = 0; i < name.length; i++) {
		hash = (hash * 31 + name.charCodeAt(i)) | 0;
	}
	return Math.abs(hash) % 360;
}

export function drawGlyph(el: HTMLElement, stage: TicketWorkflowStage, wait?: TicketWaitReason): void {
	el.className = `volt-fleet-glyph stage-${stage}${wait && BAD_WAITS.has(wait) ? ' bad' : ''}`;
	el.setAttribute('aria-hidden', 'true');
}

export function drawPipe(el: HTMLElement, workflow: ITicketWorkflow): void {
	if (el.childElementCount !== TICKET_WORKFLOW_STAGES.length) {
		clearNode(el);
		for (let i = 0; i < TICKET_WORKFLOW_STAGES.length; i++) {
			append(el, $('i'));
		}
	}
	const bad = workflow.wait && BAD_WAITS.has(workflow.wait);
	el.className = `volt-fleet-pipe stage-${workflow.stage}${bad ? ' bad' : ''}`;
	workflow.steps.forEach((step, index) => {
		(el.children[index] as HTMLElement).className = step.state;
	});
}

export function drawAvatars(el: HTMLElement, names: readonly string[]): void {
	clearNode(el);
	for (const name of names.slice(0, 2)) {
		const face = append(el, $('span.volt-fleet-avatar'));
		face.textContent = initials(name);
		face.style.setProperty('--volt-avatar-hue', String(avatarHue(name)));
		face.title = name;
	}
}

/** Linear's priority mark: three rising bars filled to the priority, a filled square for urgent, three dots for none. */
export function drawPriority(el: HTMLElement, rank: number | undefined, name: string | undefined): void {
	const level = rank === undefined ? 'none' : rank <= 0 ? 'urgent' : `p${Math.min(3, rank)}`;
	el.className = `volt-fleet-priority ${level}`;
	if (el.childElementCount !== 3) {
		clearNode(el);
		for (let i = 0; i < 3; i++) {
			append(el, $('i'));
		}
	}
	el.title = name ?? localize('voltFleetIssues.noPriority', "No priority");
}

export function shortDate(at: number | undefined): string {
	if (!at) {
		return '';
	}
	const date = new Date(at);
	const sameYear = date.getFullYear() === new Date().getFullYear();
	return date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', year: 'numeric' });
}

/** Where a ticket was read from: a tracker's list, a project's repository, or a chat's link. */
export interface IFleetIssueSource {
	readonly summary: IVoltTicketSummary;
	readonly tracker?: IVoltTrackerIssue;
	readonly root?: URI;
	readonly projectName?: string;
}

/** The ticket's chats (the working ones first) and the pull requests they opened. */
export function ticketChats(key: string, tickets: IAgentTicketService, history: IAgentHistoryService): IAgentSessionMeta[] {
	return tickets.sessionsFor(key)
		.map(id => history.get(id))
		.filter((meta): meta is IAgentSessionMeta => !!meta && !meta.archived && !meta.subagent)
		.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.updatedAt - a.updatedAt);
}

export function chatPullRequests(chats: readonly IAgentSessionMeta[], pullRequests: IAgentPullRequestService): IAgentPrLink[] {
	const seen = new Set<string>();
	const links: IAgentPrLink[] = [];
	for (const chat of chats) {
		for (const link of visibleLinks(pullRequests.links(chat.id))) {
			if (!seen.has(link.key)) {
				seen.add(link.key);
				links.push(link);
			}
		}
	}
	return links;
}

export function fleetIssueFor(source: IFleetIssueSource, tickets: IAgentTicketService, history: IAgentHistoryService, pullRequests: IAgentPullRequestService): IFleetIssue {
	const { summary } = source;
	const chats = ticketChats(summary.key, tickets, history);
	const prs = chatPullRequests(chats, pullRequests);
	const workflow = ticketWorkflow({
		state: summary.state,
		chats: chats.map(chat => ({ status: chat.status, attention: chat.attention, turnCount: chat.turnCount, testing: chat.status === 'running' && looksLikeTesting(chat.summary) })),
		pullRequests: prs.map(link => ({
			state: link.snapshot?.state ?? 'open',
			checks: link.snapshot?.checks.state,
			reviewDecision: link.snapshot?.reviewDecision,
			mergeable: link.snapshot?.mergeable,
		})),
	});
	return {
		key: summary.key,
		ref: summary.ref,
		label: summary.label,
		title: source.tracker?.title ?? summary.title,
		url: summary.url,
		state: summary.state,
		stateName: source.tracker?.status.name ?? summary.stateName,
		assignees: source.tracker?.assigneeUsers.map(user => user.name) ?? summary.assignees,
		labels: summary.labels,
		updatedAt: summary.updatedAt,
		...(source.tracker ? { tracker: source.tracker } : {}),
		...(source.root ? { root: source.root } : {}),
		...(source.projectName ? { projectName: source.projectName } : {}),
		chats,
		pullRequests: prs,
		workflow,
	};
}

/** Where a ticket lives, for the breadcrumb and the list's place filter: a team, project, repository or board. */
export function issuePlace(issue: IFleetIssue): { readonly id: string; readonly label: string } | undefined {
	const container = issue.tracker?.container;
	if (container) {
		return { id: `${issue.ref.provider}:${container.id}`, label: container.key && container.key.includes('/') ? container.key : container.name };
	}
	if (issue.ref.scope) {
		return { id: `${issue.ref.provider}:${issue.ref.scope.toLowerCase()}`, label: issue.ref.scope };
	}
	return issue.projectName ? { id: `project:${issue.projectName}`, label: issue.projectName } : undefined;
}

/** A chat's state as an icon: working, waiting on the user, done, stopped. */
export function chatStateIcon(chat: Pick<IAgentSessionMeta, 'status' | 'attention'>): ThemeIcon {
	if (chat.attention) {
		return Codicon.bellDot;
	}
	switch (chat.status) {
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'done': return Codicon.passFilled;
		case 'error': return Codicon.error;
		case 'cancelled':
		case 'interrupted': return Codicon.debugStop;
		default: return Codicon.circleLarge;
	}
}

/** What one of the views offers on an issue: a name, its icon, and what it does. */
export interface IFleetIssueAction {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly run: () => void;
}

/** What the actions need from the view they are used in. */
export interface IFleetIssueNavigator {
	/** Shows the issue on its own page. */
	openIssue(issue: IFleetIssue): void;
}

/**
 * Every action an issue view offers, in one place: start an agent (a draft, nothing sent), resume,
 * approve, fix, merge, link chats, change the tracker's fields, copy, delete. Fleet's Issues tab and
 * the ticket page each make one with their own way of showing an issue.
 */
export class AgentFleetIssueActions {

	constructor(
		private readonly nav: IFleetIssueNavigator,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly opener: IOpenerService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) { }

	/** The one decision the issue waits on, or the next step of its work. */
	primaryAction(issue: IFleetIssue): IFleetIssueAction | undefined {
		const chat = issue.chats[0];
		const pr = openPullRequests(issue)[0];
		switch (issue.workflow.wait) {
			case 'review':
				return chat ? { id: 'approve', label: localize('voltFleetIssues.approve', "Approve and Open PR"), icon: Codicon.check, run: () => this.approve(issue, chat.id) } : undefined;
			case 'checksFailed':
			case 'changesRequested':
			case 'conflicts':
				return chat ? { id: 'fix', label: localize('voltFleetIssues.askFix', "Ask Agent to Fix"), icon: Codicon.tools, run: () => this.askToFix(issue, chat.id) } : undefined;
			case 'mergeable':
				return pr ? { id: 'merge', label: localize('voltFleetIssues.openPrMerge', "Review and Merge"), icon: Codicon.gitMerge, run: () => void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, pr.url, chat?.id) } : undefined;
			case 'stopped':
				return chat ? { id: 'resume', label: localize('voltFleetIssues.resume', "Resume Agent"), icon: Codicon.debugContinue, run: () => this.resume(chat.id) } : undefined;
			case 'approval':
			case 'question':
				return chat ? { id: 'answer', label: localize('voltFleetIssues.answer', "Answer Agent"), icon: Codicon.commentDiscussion, run: () => this.openChat(chat.id) } : undefined;
		}
		if (issue.workflow.stage === 'backlog') {
			// A chat already opened on it with the task drafted: go on with that one.
			const draft = issue.chats.find(item => item.turnCount === 0);
			return draft
				? { id: 'chat', label: localize('voltFleetIssues.openDraft', "Open Draft"), icon: Codicon.send, run: () => this.openChat(draft.id) }
				: { id: 'start', label: localize('voltFleetIssues.startAgent2', "Start Agent"), icon: Codicon.send, run: () => this.start(issue) };
		}
		if (issue.workflow.stage === 'pr' && pr) {
			return { id: 'pr', label: localize('voltFleetIssues.openPr', "Open Pull Request"), icon: Codicon.gitPullRequest, run: () => void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, pr.url, chat?.id) };
		}
		return chat ? { id: 'chat', label: localize('voltFleetIssues.openChat', "Open Chat"), icon: Codicon.commentDiscussion, run: () => this.openChat(chat.id) } : undefined;
	}

	/** The quieter actions beside the primary one. */
	secondaryActions(issue: IFleetIssue): IFleetIssueAction[] {
		const chat = issue.chats[0];
		const { stage, wait } = issue.workflow;
		const primary = this.primaryAction(issue);
		const actions: IFleetIssueAction[] = [];
		if (wait === 'review' && chat) {
			actions.push({ id: 'changes', label: localize('voltFleetIssues.requestChanges', "Request Changes"), icon: Codicon.comment, run: () => void this.instantiationService.invokeFunction(accessor => composeInChat(accessor, chat.id, '')) });
		}
		if ((stage === 'agent' || stage === 'test' || stage === 'pr') && chat?.status === 'running') {
			actions.push({ id: 'stop', label: localize('voltFleetIssues.stop', "Stop"), icon: Codicon.debugStop, run: () => void this.orchestrator.cancel(chat.id, { cascade: 'all' }).catch(() => undefined) });
		}
		if (chat && primary?.id !== 'chat' && primary?.id !== 'answer') {
			actions.push({ id: 'chat', label: localize('voltFleetIssues.openChat', "Open Chat"), icon: Codicon.commentDiscussion, run: () => this.openChat(chat.id) });
		}
		if (issue.chats.some(item => item.turnCount > 0)) {
			actions.push({ id: 'another', label: localize('voltFleetIssues.another', "Start Another Agent"), icon: Codicon.add, run: () => this.start(issue) });
		}
		actions.push({ id: 'link', label: localize('voltFleetIssues.linkChat', "Link Chat"), icon: Codicon.link, run: () => void this.linkChats(issue) });
		return actions;
	}

	/** Opens a chat on the ticket with "Work on #12: title" waiting in its composer; nothing is sent until the user sends it. */
	start(issue: IFleetIssue, options?: { readonly background?: boolean }): void {
		if (issue.root && issue.projectName) {
			void this.commands.executeCommand(START_TICKET_CHAT_COMMAND_ID, { root: issue.root, projectName: issue.projectName, ref: issue.ref, draft: true, background: options?.background === true, summary: { label: issue.label, title: issue.title } });
		} else {
			void this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, { ref: issue.ref, draft: true, background: options?.background === true, summary: { label: issue.label, title: issue.title } });
		}
	}

	/** A stopped chat opens with "Continue" drafted: the user decides to send it. */
	private resume(chatId: string): void {
		void this.instantiationService.invokeFunction(accessor => composeInChat(accessor, chatId, localize('voltFleetIssues.resumeDraft', "Continue where you left off.")));
	}

	/** Sends the chat the go-ahead: commit, push, open the pull request and tie it to the ticket. */
	private approve(issue: IFleetIssue, chatId: string): void {
		const text = [
			`Approved. Ship ${issue.label} ("${issue.title}"):`,
			'1. Commit the changes in this chat\'s checkout with a Conventional Commits message that mentions the ticket key.',
			'2. Push the branch and open a pull request whose title starts with the ticket key and whose body says what changed and how it was tested.',
			`3. Link the pull request to ${issue.label} with link_ticket_pull_request, and move the ticket to its review status with update_ticket if the tracker has one.`,
			'Then watch the pull request and fix failing checks or review comments until it can merge.',
		].join('\n');
		void this.instantiationService.invokeFunction(accessor => sendInChat(accessor, chatId, text, localize('voltFleetIssues.approvedDisplay', "Approved: commit, open a pull request linked to {0}", issue.label)));
	}

	private askToFix(issue: IFleetIssue, chatId: string): void {
		const pr = openPullRequests(issue)[0];
		const what = issue.workflow.wait === 'checksFailed' ? 'Its checks failed.' : issue.workflow.wait === 'conflicts' ? 'It has merge conflicts with its base branch.' : 'Reviewers asked for changes.';
		const text = `${pr ? `Pull request #${pr.number} (${pr.url})` : `The pull request for ${issue.label}`}: ${what} Read what failed or what was asked, fix it in this checkout, push, and say what you changed.`;
		void this.instantiationService.invokeFunction(accessor => sendInChat(accessor, chatId, text, localize('voltFleetIssues.fixDisplay', "Fix the pull request for {0}", issue.label)));
	}

	/** Picks chats to tie to the ticket: the project's recent chats first; one on another ticket says so. */
	async linkChats(issue: IFleetIssue): Promise<void> {
		const linked = new Set(this.tickets.sessionsFor(issue.key));
		const root = issue.root?.fsPath;
		interface IChatPick extends IQuickPickItem { readonly sessionId: string }
		const chats = this.history.list({ includeArchived: false, inWindow: true })
			.filter(meta => !linked.has(meta.id) && !meta.subagent && meta.turnCount > 0)
			.sort((a, b) => Number(!!root && b.workspaceFolder === root) - Number(!!root && a.workspaceFolder === root) || b.updatedAt - a.updatedAt)
			.slice(0, 200);
		const picks: IChatPick[] = chats.map(meta => {
			const other = this.tickets.ticketOf(meta.id)?.snapshot;
			return {
				sessionId: meta.id,
				label: meta.title || localize('voltFleetIssues.untitled', "Untitled chat"),
				description: [meta.workspaceLabel, meta.worktreeBranch].filter(Boolean).join(' \u00b7 '),
				detail: other ? localize('voltFleetIssues.onOther', "On {0} {1}: linking moves it here", other.label, other.title) : fromNow(meta.updatedAt, true, true),
			};
		});
		const picked = await this.quickInput.pick(picks, {
			canPickMany: true,
			title: localize('voltFleetIssues.linkTitle', "Link Chats to {0}", issue.label),
			placeHolder: localize('voltFleetIssues.linkPlaceholder', "Pick the chats that work on this ticket"),
			matchOnDescription: true,
		});
		for (const pick of picked ?? []) {
			await this.tickets.link(pick.sessionId, issue.ref, 'user').catch(err => this.notifications.error(voltTicketErrorMessage(err)));
		}
	}

	stepLine(issue: IFleetIssue, stage: TicketWorkflowStage, state: 'done' | 'current' | 'todo', now: number): string | undefined {
		const chat = issue.chats[0];
		const pr = openPullRequests(issue)[0] ?? issue.pullRequests[0];
		const tracker = VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider];
		const sep = ' \u00b7 ';
		switch (stage) {
			case 'backlog':
				return state === 'current'
					? localize('voltFleetIssues.line.backlogNow', "{0} in {1}. Start an agent and the description and comments go with it.", issue.stateName, tracker)
					: localize('voltFleetIssues.line.backlogDone', "Description and comments sent to the agent");
			case 'agent':
				if (state === 'todo') {
					return localize('voltFleetIssues.line.agentTodo', "Works in its own chat and checkout");
				}
				return [modelName(chat?.model), chat?.worktreeBranch ? localize('voltFleetIssues.line.branch', "branch {0}", chat.worktreeBranch) : undefined, state === 'current' && issue.workflow.wait === 'stopped' ? localize('voltFleetIssues.line.stopped', "the run stopped") : undefined].filter(Boolean).join(sep) || undefined;
			case 'test':
				return state === 'todo' ? localize('voltFleetIssues.line.testTodo', "The agent checks its own work: tests, the browser, the device")
					: state === 'current' ? localize('voltFleetIssues.line.testNow', "Testing now") : localize('voltFleetIssues.line.testDone', "Checked by the agent");
			case 'review':
				return state === 'current' ? localize('voltFleetIssues.line.reviewNow', "Waiting for you: read the chat's changes, then approve or ask for changes")
					: state === 'done' ? localize('voltFleetIssues.line.reviewDone', "Approved") : localize('voltFleetIssues.line.reviewTodo', "You look before anything leaves this computer");
			case 'pr':
				if (pr) {
					return [prLabel(pr), pr.snapshot?.title, pr.snapshot && pr.snapshot.checks.state !== 'none' ? localize('voltFleetIssues.checks', "checks {0}", pr.snapshot.checks.state) : undefined].filter(Boolean).join(sep);
				}
				return localize('voltFleetIssues.line.prTodo', "Opens on approve, linked to {0}", issue.label);
			case 'done':
				return state === 'done' ? issue.stateName : localize('voltFleetIssues.line.doneTodo', "When it merges, {0} moves to done", issue.label);
		}
	}

	openChat(chatId: string): void {
		void this.commands.executeCommand(OPEN_AGENT_COMMAND_ID, chatId);
	}

	/** The issue on its own page: where the actions are used decides which page that is. */
	openIssue(issue: IFleetIssue): void {
		this.nav.openIssue(issue);
	}

	connectionOf(issue: IFleetIssue) {
		return this.trackers.connectionFor(issue.ref);
	}

	private async detailOf(issue: IFleetIssue): Promise<IVoltTrackerIssueDetail | undefined> {
		try {
			return await this.trackers.readIssue(issue.ref);
		} catch (err) {
			this.notifications.error(voltTicketErrorMessage(err));
			return undefined;
		}
	}

	private change(issue: IFleetIssue, change: Parameters<IAgentTrackerService['updateIssue']>[1]): void {
		void changeIssues(this.trackers, this.notifications, [{ ref: issue.ref, label: issue.label, change }]);
	}

	async pickStatus(issue: IFleetIssue): Promise<void> {
		const detail = await this.detailOf(issue);
		if (!detail?.transitions.length) {
			return;
		}
		interface IPick extends IQuickPickItem { readonly value: string }
		const picked = await this.quickInput.pick<IPick>(detail.transitions.map(status => ({ value: status.id, label: status.name, picked: status.id === detail.status.id, description: status.id === detail.status.id ? localize('voltFleetIssues.current', "current") : undefined })), {
			title: localize('voltFleetIssues.statusTitle', "Status of {0}", issue.label),
			placeHolder: localize('voltFleetIssues.statusPlaceholder', "Move to"),
		});
		if (picked && picked.value !== detail.status.id) {
			this.change(issue, { statusId: picked.value });
		}
	}

	private async meta(issue: IFleetIssue) {
		const detail = issue.tracker ?? await this.detailOf(issue);
		const connection = this.connectionOf(issue);
		if (!detail?.container || !connection) {
			this.notifications.info(localize('voltFleetIssues.noMeta', "{0} cannot be changed from here: its tracker is not connected.", issue.label));
			return undefined;
		}
		try {
			return { detail, connection, meta: await this.trackers.containerMeta(connection.id, detail.container.id) };
		} catch (err) {
			this.notifications.error(voltTicketErrorMessage(err));
			return undefined;
		}
	}

	async pickPriority(issue: IFleetIssue): Promise<void> {
		const read = await this.meta(issue);
		if (!read || !VOLT_TRACKER_CAPABILITIES[read.connection.provider].supportsPriorities || !read.meta.priorities.length) {
			return;
		}
		interface IPick extends IQuickPickItem { readonly value: string | null }
		const picked = await this.quickInput.pick<IPick>([
			{ value: null, label: localize('voltFleetIssues.noPriority', "No priority") },
			...read.meta.priorities.map(priority => ({ value: priority.id, label: priority.name, picked: priority.id === read.detail.priority?.id })),
		], { title: localize('voltFleetIssues.priorityTitle', "Priority of {0}", issue.label) });
		if (picked) {
			this.change(issue, { priorityId: picked.value });
		}
	}

	async pickAssignee(issue: IFleetIssue): Promise<void> {
		const read = await this.meta(issue);
		if (!read || !VOLT_TRACKER_CAPABILITIES[read.connection.provider].supportsAssignees) {
			return;
		}
		interface IPick extends IQuickPickItem { readonly value: string | null }
		const mine = read.connection.account?.id;
		const picked = await this.quickInput.pick<IPick>([
			{ value: null, label: localize('voltFleetIssues.unassigned', "No assignee") },
			...read.meta.members.map(member => ({ value: member.id, label: member.name, description: member.id === mine ? localize('voltFleetIssues.you', "you") : member.login })),
		], { title: localize('voltFleetIssues.assigneeTitle', "Assign {0}", issue.label), matchOnDescription: true });
		if (picked) {
			this.change(issue, { assigneeIds: picked.value ? [picked.value] : [] });
		}
	}

	assignToMe(issue: IFleetIssue): void {
		const me = this.connectionOf(issue)?.account?.id;
		if (me) {
			this.change(issue, { assigneeIds: [me] });
		}
	}

	async pickLabels(issue: IFleetIssue): Promise<void> {
		const read = await this.meta(issue);
		if (!read || !VOLT_TRACKER_CAPABILITIES[read.connection.provider].supportsLabels || !read.meta.labels.length) {
			return;
		}
		interface IPick extends IQuickPickItem { readonly value: string }
		const current = new Set(read.detail.labelItems.map(label => label.id));
		const picked = await this.quickInput.pick<IPick>(read.meta.labels.map(label => ({ value: label.id, label: label.name, picked: current.has(label.id) })), {
			canPickMany: true,
			title: localize('voltFleetIssues.labelsTitle', "Labels of {0}", issue.label),
		});
		if (!picked) {
			return;
		}
		const next = new Set(picked.map(item => item.value));
		const addLabelIds = [...next].filter(id => !current.has(id));
		const removeLabelIds = [...current].filter(id => !next.has(id));
		if (addLabelIds.length || removeLabelIds.length) {
			this.change(issue, { addLabelIds, removeLabelIds });
		}
	}

	menu(issue: IFleetIssue, anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const item = (id: string, label: string, icon: ThemeIcon, run: () => void, keybinding?: string): IVoltMenuItem<Pick> => ({ id, label, icon, ...(keybinding ? { keybinding } : {}), data: { run } });
		const primary = this.primaryAction(issue);
		const chat = issue.chats[0];
		const tracker = VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider];
		const sections: IVoltMenuSection<Pick>[] = [
			{
				id: 'work', items: [
					...(primary ? [item('primary', primary.label, primary.icon, primary.run, isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter')] : []),
					...(issue.workflow.stage !== 'backlog' ? [item('another', localize('voltFleetIssues.another', "Start Another Agent"), Codicon.add, () => this.start(issue))] : []),
					...(chat ? [item('chat', localize('voltFleetIssues.openChat', "Open Chat"), Codicon.commentDiscussion, () => this.openChat(chat.id), 'Enter')] : []),
					item('ticket', localize('voltFleetIssues.openTicket2', "Open Ticket"), Codicon.issues, () => this.openIssue(issue)),
				],
			},
			{
				id: 'edit', items: [
					item('status', localize('voltFleetIssues.status', "Change Status"), Codicon.circleLarge, () => void this.pickStatus(issue), 'S'),
					item('priority', localize('voltFleetIssues.priority', "Change Priority"), Codicon.flame, () => void this.pickPriority(issue), 'P'),
					item('assignee', localize('voltFleetIssues.assignee', "Assign"), Codicon.account, () => void this.pickAssignee(issue), 'A'),
					item('labels', localize('voltFleetIssues.labels', "Labels"), Codicon.tag, () => void this.pickLabels(issue), 'L'),
				],
			},
			{
				id: 'copy', items: [
					item('copyKey', localize('voltFleetIssues.copyKey', "Copy Key"), Codicon.copy, () => void this.clipboard.writeText(issue.label), isMacintosh ? '\u2318.' : 'Ctrl+.'),
					item('copyLink', localize('voltFleetIssues.copyLink', "Copy Link"), Codicon.link, () => void this.clipboard.writeText(issue.url)),
					item('branch', localize('voltFleetIssues.createBranch', "Create Branch"), Codicon.gitBranch, () => void this.commands.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref: issue.ref })),
					item('external', localize('voltFleetIssues.openIn', "Open in {0}", tracker), Codicon.linkExternal, () => void this.opener.open(URI.parse(issue.url), { openExternal: true })),
				],
			},
			...(this.connectionOf(issue) ? [{
				id: 'delete', items: [
					item('delete', VOLT_TRACKER_CAPABILITIES[this.connectionOf(issue)!.provider].supportsDelete ? localize('voltFleetIssues.delete', "Delete Issue") : localize('voltFleetIssues.close', "Close Issue"), Codicon.trash, () => void this.deleteIssue(issue), isMacintosh ? '\u2318\u232b' : 'Ctrl+Delete'),
				],
			}] : []),
		];
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: 260,
			ariaLabel: `${issue.label} ${issue.title}`,
			sections,
			onPick: picked => picked.data?.run(),
		});
	}

	/** Deletes the issue in its tracker, or closes it where the tracker cannot delete (GitHub, Merge). Always asks. */
	async deleteIssue(issue: IFleetIssue): Promise<void> {
		const connection = this.connectionOf(issue);
		if (!connection) {
			this.notifications.info(localize('voltFleetIssues.noMeta', "{0} cannot be changed from here: its tracker is not connected.", issue.label));
			return;
		}
		const deletes = VOLT_TRACKER_CAPABILITIES[connection.provider].supportsDelete;
		const tracker = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
		const { confirmed } = await this.dialogs.confirm({
			type: 'warning',
			message: deletes ? localize('voltFleetIssues.deleteConfirm', "Delete {0} in {1}?", issue.label, tracker) : localize('voltFleetIssues.closeConfirm', "Close {0} in {1}?", issue.label, tracker),
			detail: deletes
				? localize('voltFleetIssues.deleteDetail', "\u201c{0}\u201d is deleted for everyone on the team. Its chats stay in Volt.", issue.title)
				: localize('voltFleetIssues.closeDetail', "{0} cannot delete issues, so \u201c{1}\u201d is closed as not planned instead. Its chats stay in Volt.", tracker, issue.title),
			primaryButton: deletes ? localize('voltFleetIssues.deleteButton', "Delete") : localize('voltFleetIssues.closeButton', "Close Issue"),
		});
		if (!confirmed) {
			return;
		}
		this.trackers.deleteIssue(issue.ref, 'user').catch(err => this.notifications.error(`${issue.label}: ${voltTicketErrorMessage(err)}`));
	}

	copyBranch(issue: IFleetIssue): void {
		const branch = issue.tracker?.branchName ?? issue.chats.find(chat => chat.worktreeBranch)?.worktreeBranch;
		if (branch) {
			void this.clipboard.writeText(branch);
		} else {
			void this.commands.executeCommand(CREATE_TICKET_BRANCH_COMMAND_ID, { ref: issue.ref });
		}
	}
}
