/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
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
import { IVoltTrackerContainerMeta, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerLabel, IVoltTrackerPriority, IVoltTrackerStatus, IVoltTrackerUser, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentPrLink, visibleLinks } from '../../common/agentPullRequests.js';
import { commonValue, IIssueOption, IssueDropAction, issueDropStatus, matchIssueOption, mergeIssueOptions, offeredIssueStatus } from '../../common/agentIssueChanges.js';
import { IVoltTask, projectVoltTask } from '../../common/voltTask.js';
import { ITicketWorkflow, looksLikeTesting, TicketWaitReason, ticketWorkflow, TicketWorkflowStage } from '../../common/agentTickets.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { composeInChat, sendInChat } from '../pullRequests/agentPullRequestUi.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IVoltMenuHandle, IVoltMenuItem, IVoltMenuSection, IVoltSubmenu, showVoltMenu } from '../ui/menu/voltMenu.js';
import { changeIssues, IIssueChangeRequest } from './agentIssueChangeNotice.js';
import { IAgentIssueLocalPriorityService, LOCAL_PRIORITIES } from './agentIssueLocalPriority.js';
import { avatarHue, avatarUrl, initials, loadAvatar, personAvatar } from './agentIssuePeople.js';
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
	/** The tracker's priority where it has them, else the one kept on this computer (`local`). */
	readonly priority?: IFleetIssuePriority;
	/** The tracker's own read, when it came from a connected tracker's list. */
	readonly tracker?: IVoltTrackerIssue;
	/** The project a chat on it starts in, when it came from a project's repository. */
	readonly root?: URI;
	readonly projectName?: string;
	/** Its chats, the working ones first. */
	readonly chats: readonly IAgentSessionMeta[];
	/** The same chats as Volt shows a task everywhere: one of four states, the newest line, the pull requests. */
	readonly tasks: readonly IVoltTask[];
	readonly pullRequests: readonly IAgentPrLink[];
	readonly workflow: ITicketWorkflow;
}

export interface IFleetIssuePriority extends IVoltTrackerPriority {
	/** Kept on this computer: the issue's tracker has no priorities. */
	readonly local?: boolean;
}

/** Sorts by priority: urgent first, no priority last. */
export function priorityRank(issue: Pick<IFleetIssue, 'priority'>): number {
	return issue.priority?.rank ?? 99;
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

export { avatarHue, initials };

export function drawGlyph(el: HTMLElement, stage: TicketWorkflowStage, wait?: TicketWaitReason): void {
	el.className = `volt-fleet-glyph stage-${stage}${wait && BAD_WAITS.has(wait) ? ' bad' : ''}`;
	el.setAttribute('aria-hidden', 'true');
}

/** Faces for names; with the issue, each loads its picture (the tracker's, or GitHub's for a login). */
export function drawAvatars(el: HTMLElement, names: readonly string[], issue?: Pick<IFleetIssue, 'ref' | 'tracker'>): void {
	clearNode(el);
	for (const name of names.slice(0, 2)) {
		el.appendChild(issueFace(name, issue));
	}
}

/** One person on an issue as a `.volt-fleet-avatar`: initials at once, the picture when it loads. */
export function issueFace(name: string, issue?: Pick<IFleetIssue, 'ref' | 'tracker'>): HTMLElement {
	const face = $('span.volt-fleet-avatar');
	face.textContent = initials(name);
	face.style.setProperty('--volt-avatar-hue', String(avatarHue(name)));
	face.title = name;
	if (issue) {
		const user = issue.tracker?.assigneeUsers.find(item => item.name === name || item.login === name);
		loadAvatar(face, avatarUrl(user ?? { login: name }, issue.ref));
	}
	return face;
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

/** A row's date: how long ago within a day ("1h"), else the day ("Dec 30", "Oct 2024"). */
export function rowDate(at: number | undefined, now: number): string {
	return at && now - at < 24 * 60 * 60 * 1000 ? shortTime(now - at) : shortDate(at);
}

/** What a row says is happening on an issue. Nothing when nothing is: a quiet issue has a quiet row. */
export interface IFleetIssueNow {
	readonly text: string;
	readonly tone: 'active' | 'needs' | 'bad' | 'good' | 'quiet';
}

export function issueNow(issue: IFleetIssue, now: number): IFleetIssueNow | undefined {
	switch (issue.workflow.wait) {
		case 'approval':
		case 'question':
		case 'review': return { text: localize('voltFleetIssues.now.needsYou', "Needs you"), tone: 'needs' };
		case 'stopped': return { text: localize('voltFleetIssues.now.stopped', "Stopped"), tone: 'bad' };
		case 'checksFailed': return { text: localize('voltFleetIssues.now.checksFailed', "Checks failed"), tone: 'bad' };
		case 'conflicts': return { text: localize('voltFleetIssues.now.conflicts', "Conflicts"), tone: 'bad' };
		case 'changesRequested': return { text: localize('voltFleetIssues.now.changes', "Changes requested"), tone: 'bad' };
		case 'mergeable': return { text: localize('voltFleetIssues.now.mergeable', "Ready to merge"), tone: 'good' };
	}
	const running = issue.chats.find(chat => chat.status === 'running');
	if (running && issue.workflow.stage !== 'done') {
		return {
			text: running.lastPromptAt
				? localize('voltFleetIssues.now.workingFor', "Working {0}", shortTime(Math.max(60_000, now - running.lastPromptAt)))
				: localize('voltFleetIssues.now.working', "Working"),
			tone: 'active',
		};
	}
	const pr = openPullRequests(issue)[0];
	return pr && issue.workflow.stage !== 'done' ? { text: localize('voltFleetIssues.now.pr', "PR {0}", prLabel(pr)), tone: 'quiet' } : undefined;
}

/** Where a ticket was read from: a tracker's list, a project's repository, or a chat's link. */
export interface IFleetIssueSource {
	readonly summary: IVoltTicketSummary;
	readonly tracker?: IVoltTrackerIssue;
	readonly root?: URI;
	readonly projectName?: string;
	/** The priority kept on this computer, used when the tracker gave none. */
	readonly localPriority?: IVoltTrackerPriority;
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

/** `chats` are the issue's own, from an index when many issues are built at once. */
export function fleetIssueFor(source: IFleetIssueSource, tickets: IAgentTicketService, history: IAgentHistoryService, pullRequests: IAgentPullRequestService, chats: readonly IAgentSessionMeta[] = ticketChats(source.summary.key, tickets, history)): IFleetIssue {
	const { summary } = source;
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
		...(source.tracker?.priority ? { priority: source.tracker.priority } : source.localPriority ? { priority: { ...source.localPriority, local: true } } : {}),
		...(source.tracker ? { tracker: source.tracker } : {}),
		...(source.root ? { root: source.root } : {}),
		...(source.projectName ? { projectName: source.projectName } : {}),
		chats,
		tasks: chats.flatMap(chat => projectVoltTask(chat, { pullRequests: id => pullRequests.links(id) }) ?? []),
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

/**
 * Everything the Tracker tab shows of an issue, lower-cased in one string for the Fleet search: key,
 * title, status and stage, repository or project, tracker, priority, type, labels, people, its
 * epic/sprint/parent, its agents' chats and their latest lines, and its pull requests.
 */
export function fleetIssueSearchText(issue: IFleetIssue, trackerLabel?: string): string {
	const tracker = issue.tracker;
	return [
		issue.label, issue.title, issue.stateName, tracker?.status.name, stageName(issue.workflow.stage),
		issuePlace(issue)?.label, issue.projectName, trackerLabel,
		tracker?.priority?.name, tracker?.type,
		...issue.labels, ...issue.assignees,
		...(tracker?.assigneeUsers ?? []).flatMap(user => [user.name, user.login]),
		...(tracker?.groupings ?? []).map(grouping => grouping.name),
		tracker?.parent?.label, tracker?.parent?.title,
		...issue.chats.map(chat => chat.title),
		...issue.tasks.map(task => task.detail),
		...issue.pullRequests.flatMap(pr => [`#${pr.number}`, pr.snapshot?.title]),
	].filter(Boolean).join(' ').toLowerCase();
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

/** A field picked for one or many issues: its options per issue, what each has now, and the change a pick makes. */
/** What a row of the issues' menus does when picked. */
interface IMenuPick { readonly run: () => void }

interface IPickedField<T extends IIssueOption> {
	readonly title: string;
	readonly placeHolder?: string;
	/** The entry that clears the field, where it can be empty. */
	readonly none?: string;
	options(issue: IFleetIssue): Promise<readonly T[]>;
	/** The name of what the issue has; empty for nothing. */
	current(issue: IFleetIssue): string;
	describe?(option: T): string | undefined;
	/** The mark before an option in a menu: a face, a priority's bars. */
	icon?(option: T): HTMLElement;
	/** The mark before the `none` entry. */
	readonly noneIcon?: ThemeIcon | (() => HTMLElement);
	/** A search field over the options, for long lists (people). */
	readonly search?: string;
	change(option: T | null): IVoltTrackerIssueChange;
}

/** A priority's bars as a menu icon. */
function priorityIcon(rank: number | undefined, name: string | undefined): HTMLElement {
	const el = $('span');
	drawPriority(el, rank, name);
	return el;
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
		@IAgentIssueLocalPriorityService private readonly localPriorities: IAgentIssueLocalPriorityService,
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
		const offer = this.offerAction(issue);
		if (offer) {
			actions.push(offer);
		}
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
	async start(issue: IFleetIssue, options?: { readonly background?: boolean }): Promise<void> {
		const target = { ref: issue.ref, draft: true, background: options?.background === true, summary: { label: issue.label, title: issue.title } };
		try {
			await (issue.root && issue.projectName
				? this.commands.executeCommand(START_TICKET_CHAT_COMMAND_ID, { root: issue.root, projectName: issue.projectName, ...target })
				: this.commands.executeCommand(START_TICKET_AGENT_COMMAND_ID, target));
		} catch (err) {
			this.notifications.error(`${issue.label}: ${voltTicketErrorMessage(err)}`);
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

	/** Whose field a picker changes: the issue's key, or how many there are. */
	private naming(issues: readonly IFleetIssue[]): string {
		return issues.length === 1 ? issues[0].label : localize('voltFleetIssues.count', "{0} issues", issues.length);
	}

	/** The issues whose tracker is connected and has the field; says so when none is connected. */
	private able(issues: readonly IFleetIssue[], field: 'supportsStatusUpdates' | 'supportsPriorities' | 'supportsAssignees' | 'supportsLabels'): IFleetIssue[] {
		const connected = issues.filter(issue => this.connectionOf(issue));
		if (issues.length && !connected.length) {
			this.notifications.info(localize('voltFleetIssues.noMeta', "{0} cannot be changed from here: its tracker is not connected.", this.naming(issues)));
		}
		return connected.filter(issue => VOLT_TRACKER_CAPABILITIES[this.connectionOf(issue)!.provider][field]);
	}

	/** What the issue's fields are picked from: what was read before at once, else the tracker's answer. */
	private async metaOf(issue: IFleetIssue): Promise<IVoltTrackerContainerMeta> {
		const connection = this.connectionOf(issue);
		const container = issue.tracker?.container ?? (await this.trackers.readIssue(issue.ref)).container;
		if (!connection || !container) {
			throw new Error(localize('voltFleetIssues.noContainer', "its tracker does not say where it belongs"));
		}
		return this.trackers.knownContainerMeta(connection.id, container.id) ?? await this.trackers.containerMeta(connection.id, container.id);
	}

	/** The statuses the issue can go to. Jira answers per issue (workflow transitions); the others take any of the container's. */
	async statusesOf(issue: IFleetIssue): Promise<readonly IVoltTrackerStatus[]> {
		return issue.ref.provider === 'jira' ? (await this.trackers.readIssue(issue.ref)).transitions : (await this.metaOf(issue)).statuses;
	}

	/** A field's options in each issue's own tracker, by issue key. What could not be read is told once. */
	private async optionsOf<T extends IIssueOption>(issues: readonly IFleetIssue[], read: (issue: IFleetIssue) => Promise<readonly T[]>): Promise<ReadonlyMap<string, readonly T[]>> {
		const found = new Map<string, readonly T[]>();
		let problem: string | undefined;
		await Promise.all(issues.map(async issue => {
			try {
				found.set(issue.key, await read(issue));
			} catch (err) {
				problem ??= `${issue.label}: ${voltTicketErrorMessage(err)}`;
			}
		}));
		if (problem) {
			this.notifications.error(problem);
		}
		return found;
	}

	/**
	 * One picker for a field of one or many issues; it opens at once and the pick is matched in each
	 * issue's own tracker. With an anchor it is a dropdown under it (search, faces, the current one
	 * checked); without one (a command), the quick pick.
	 */
	private async pickOne<T extends IIssueOption>(issues: readonly IFleetIssue[], field: IPickedField<T>, anchor?: HTMLElement): Promise<void> {
		if (!issues.length) {
			return;
		}
		if (anchor?.isConnected) {
			this.showAnchored(anchor, field.title, this.fieldSubmenu(issues, field));
			return;
		}
		interface IPick extends IQuickPickItem { readonly option: IIssueOption | null }
		const cts = new CancellationTokenSource();
		try {
			const options = this.optionsOf(issues, field.options);
			const current = commonValue(issues, field.current)?.toLowerCase();
			const picks = options.then(found => {
				const all = mergeIssueOptions([...found.values()]);
				if (!all.length) {
					cts.cancel();
				}
				const pick = (label: string, option: T | null): IPick => ({
					label, option, description: (option?.name ?? '').toLowerCase() === current ? localize('voltFleetIssues.current', "current") : option ? field.describe?.(option) : undefined,
				});
				return [...(field.none ? [pick(field.none, null)] : []), ...all.map(option => pick(option.name, option))];
			});
			const picked = await this.quickInput.pick<IPick>(picks, {
				title: field.title,
				placeHolder: field.placeHolder,
				matchOnDescription: true,
				activeItem: picks.then(items => items.find(item => (item.option?.name ?? '').toLowerCase() === current) ?? items[0]),
			}, cts.token);
			if (picked) {
				this.applyOption(issues, picked.option, await options, field);
			}
		} finally {
			cts.dispose();
		}
	}

	/** A flyout's content as a dropdown of its own under `anchor`. */
	private showAnchored(anchor: HTMLElement, ariaLabel: string, submenu: IVoltSubmenu<IMenuPick>, handle?: (menu: IVoltMenuHandle) => void): void {
		anchor.classList.add('open');
		const menu = showVoltMenu<IMenuPick>(this.contextViewService, {
			...submenu,
			anchor,
			ariaLabel,
			onPick: picked => picked.data?.run(),
			onHide: () => anchor.classList.remove('open'),
		});
		handle?.(menu);
	}

	private applyOption<T extends IIssueOption>(issues: readonly IFleetIssue[], picked: IIssueOption | null, options: ReadonlyMap<string, readonly T[]>, field: Pick<IPickedField<T>, 'current' | 'change'>): void {
		const requests: IIssueChangeRequest[] = [];
		let without = 0;
		for (const issue of issues) {
			const option = picked && matchIssueOption(options.get(issue.key) ?? [], picked);
			if (option === undefined) {
				// One that could not be read was told already.
				without += options.has(issue.key) ? 1 : 0;
			} else if (field.current(issue).toLowerCase() !== (option?.name ?? '').toLowerCase()) {
				requests.push({ ref: issue.ref, label: issue.label, change: field.change(option) });
			}
		}
		if (without && picked) {
			this.notifications.info(without === 1
				? localize('voltFleetIssues.withoutOne', "1 issue was left as it is. Not in its tracker: {0}", picked.name)
				: localize('voltFleetIssues.withoutSome', "{0} issues were left as they are. Not in their tracker: {1}", without, picked.name));
		}
		void changeIssues(this.trackers, this.notifications, requests);
	}

	private statusField(): Pick<IPickedField<IVoltTrackerStatus>, 'options' | 'current' | 'change'> {
		return {
			options: issue => this.statusesOf(issue),
			current: issue => issue.tracker?.status.name ?? issue.stateName,
			change: status => status ? { statusId: status.id } : {},
		};
	}

	private assigneeField(): Pick<IPickedField<IVoltTrackerUser>, 'options' | 'current' | 'change'> {
		return {
			options: async issue => (await this.metaOf(issue)).members,
			current: issue => issue.assignees.join(', '),
			change: user => ({ assigneeIds: user ? [user.id] : [] }),
		};
	}

	/** Where the issue could go now that its chats have finished. Only offered: nothing moves until the user says so. */
	offeredStatus(issue: IFleetIssue): IVoltTrackerStatus | undefined {
		const connection = this.connectionOf(issue);
		const container = issue.tracker?.container;
		if (!issue.tracker || !connection || !container || !issue.chats.length || !VOLT_TRACKER_CAPABILITIES[connection.provider].supportsStatusUpdates) {
			return undefined;
		}
		const statuses = this.trackers.knownContainerMeta(connection.id, container.id)?.statuses ?? [];
		const started = new Set(issue.chats.filter(chat => chat.turnCount > 0).map(chat => chat.id));
		return offeredIssueStatus(issue.tracker.status, issue.tasks.map(task => ({ state: task.state, started: started.has(task.id) })), issue.pullRequests.some(link => link.snapshot?.state === 'merged'), statuses);
	}

	private offerAction(issue: IFleetIssue): IFleetIssueAction | undefined {
		const status = this.offeredStatus(issue);
		return status && { id: 'offer', label: localize('voltFleetIssues.moveTo', "Move to {0}", status.name), icon: Codicon.arrowRight, run: () => void this.setField([issue], 'status', status) };
	}

	/** Whether the issue's tracker lets Volt change the field: what a drag asks before it takes a drop. */
	canSet(issue: IFleetIssue, field: 'status' | 'assignee'): boolean {
		const connection = this.connectionOf(issue);
		return !!connection && VOLT_TRACKER_CAPABILITIES[connection.provider][field === 'status' ? 'supportsStatusUpdates' : 'supportsAssignees'];
	}

	/** Sets a status or an assignee already chosen (a drop, an offer), matched in each issue's own tracker; `null` takes the assignee off. */
	async setField(issues: readonly IFleetIssue[], field: 'status' | 'assignee', option: IIssueOption | null): Promise<void> {
		if (field === 'status') {
			const able = this.able(issues, 'supportsStatusUpdates');
			const status = this.statusField();
			this.applyOption(able, option, await this.optionsOf(able, status.options), status);
		} else {
			const able = this.able(issues, 'supportsAssignees');
			const assignee = this.assigneeField();
			this.applyOption(able, option, option ? await this.optionsOf(able, assignee.options) : new Map(), assignee);
		}
	}

	/** A drop on one of Volt's own groups: a chat drafted on each, or the tracker's first done or open status. */
	async drop(issues: readonly IFleetIssue[], action: IssueDropAction): Promise<void> {
		if (action === 'start') {
			for (const issue of issues) {
				await this.start(issue, { background: true });
			}
			return;
		}
		const able = this.able(issues, 'supportsStatusUpdates');
		const options = await this.optionsOf(able, issue => this.statusesOf(issue));
		void changeIssues(this.trackers, this.notifications, able.flatMap((issue): IIssueChangeRequest[] => {
			const status = issueDropStatus(action, options.get(issue.key) ?? []);
			return status ? [{ ref: issue.ref, label: issue.label, change: { statusId: status.id } }] : [];
		}));
	}

	pickStatus(issues: readonly IFleetIssue[], anchor?: HTMLElement): Promise<void> {
		const able = this.able(issues, 'supportsStatusUpdates');
		return this.pickOne(able, {
			...this.statusField(),
			title: localize('voltFleetIssues.statusTitle', "Status of {0}", this.naming(able)),
			placeHolder: localize('voltFleetIssues.statusPlaceholder', "Move to"),
		}, anchor);
	}

	/** Whether the issue's own tracker keeps its priority; the others keep it on this computer. */
	private tracksPriority(issue: IFleetIssue): boolean {
		const connection = this.connectionOf(issue);
		return !!connection && VOLT_TRACKER_CAPABILITIES[connection.provider].supportsPriorities;
	}

	private trackerPriorityField(): Pick<IPickedField<IVoltTrackerPriority>, 'none' | 'noneIcon' | 'options' | 'current' | 'change' | 'icon'> {
		return {
			none: localize('voltFleetIssues.noPriority', "No priority"),
			noneIcon: () => priorityIcon(undefined, undefined),
			options: async issue => (await this.metaOf(issue)).priorities.filter(priority => priority.rank !== undefined),
			current: issue => issue.priority?.name ?? '',
			change: priority => ({ priorityId: priority?.id ?? null }),
			icon: priority => priorityIcon(priority.rank, priority.name),
		};
	}

	/**
	 * Priority for any issue: in the tracker where it has priorities, else kept on this computer
	 * (Urgent, High, Medium, Low), so GitHub issues can be ranked and sorted too.
	 */
	pickPriority(issues: readonly IFleetIssue[], anchor?: HTMLElement): Promise<void> {
		if (!issues.length) {
			return Promise.resolve();
		}
		const title = localize('voltFleetIssues.priorityTitle', "Priority of {0}", this.naming(issues));
		if (issues.every(issue => this.tracksPriority(issue))) {
			return this.pickOne<IVoltTrackerPriority>(issues, { ...this.trackerPriorityField(), title }, anchor);
		}
		const submenu = this.prioritySubmenu(issues);
		if (anchor?.isConnected) {
			this.showAnchored(anchor, title, submenu);
			return Promise.resolve();
		}
		return this.pickLocalPriority(issues, title);
	}

	/** The quick pick for a priority command without a place to drop down from. */
	private async pickLocalPriority(issues: readonly IFleetIssue[], title: string): Promise<void> {
		interface IPick extends IQuickPickItem { readonly rank: number | undefined }
		const current = commonValue(issues, issue => issue.priority?.name ?? '')?.toLowerCase();
		const picks: IPick[] = [
			{ label: localize('voltFleetIssues.noPriority', "No priority"), rank: undefined },
			...LOCAL_PRIORITIES.map(priority => ({ label: priority.name, rank: priority.rank })),
		].map(pick => ({ ...pick, ...(current !== undefined && (current === '' ? pick.rank === undefined : pick.label.toLowerCase() === current) ? { description: localize('voltFleetIssues.current', "current") } : {}) }));
		const picked = await this.quickInput.pick(picks, { title, activeItem: picks.find(pick => pick.description) });
		if (picked) {
			await this.setPriority(issues, picked.rank);
		}
	}

	/** Sets the priority by rank: kept here for issues whose tracker has none, sent to the tracker for the others. */
	private async setPriority(issues: readonly IFleetIssue[], rank: number | undefined): Promise<void> {
		this.localPriorities.set(issues.filter(issue => !this.tracksPriority(issue)).map(issue => issue.key), rank);
		const tracked = issues.filter(issue => this.tracksPriority(issue));
		if (!tracked.length) {
			return;
		}
		const options = await this.optionsOf(tracked, async issue => (await this.metaOf(issue)).priorities);
		const requests: IIssueChangeRequest[] = [];
		for (const issue of tracked) {
			const option = rank === undefined ? null : (options.get(issue.key) ?? []).find(priority => priority.rank === rank);
			if (option !== undefined && issue.priority?.id !== option?.id) {
				requests.push({ ref: issue.ref, label: issue.label, change: { priorityId: option?.id ?? null } });
			}
		}
		void changeIssues(this.trackers, this.notifications, requests);
	}

	/** Priority as a flyout or dropdown: the tracker's own names when every issue has them, else Volt's four. */
	private prioritySubmenu(issues: readonly IFleetIssue[]): IVoltSubmenu<IMenuPick> {
		if (issues.every(issue => this.tracksPriority(issue))) {
			return this.fieldSubmenu<IVoltTrackerPriority>(issues, this.trackerPriorityField());
		}
		const current = commonValue(issues, issue => issue.priority?.rank === undefined ? '' : String(issue.priority.rank));
		const choice = (id: string, label: string, rank: number | undefined): IVoltMenuItem<IMenuPick> => ({
			id, label, icon: () => priorityIcon(rank, label),
			...(current !== undefined && current === (rank === undefined ? '' : String(rank)) ? { checked: true } : {}),
			data: { run: () => void this.setPriority(issues, rank) },
		});
		return {
			width: 220,
			sections: [{
				id: 'priorities',
				items: [
					choice('none', localize('voltFleetIssues.noPriority', "No priority"), undefined),
					...LOCAL_PRIORITIES.map(priority => choice(priority.id, priority.name, priority.rank)),
				],
			}],
		};
	}

	/** The assignee field with faces, a search, and "you" beside the user's own account. */
	private peopleField(issues: readonly IFleetIssue[]): Pick<IPickedField<IVoltTrackerUser>, 'options' | 'current' | 'change' | 'none' | 'noneIcon' | 'describe' | 'icon' | 'search'> {
		const mine = new Set(issues.map(issue => this.connectionOf(issue)?.account?.id));
		const ref = issues[0]?.ref;
		return {
			...this.assigneeField(),
			none: localize('voltFleetIssues.unassigned', "No assignee"),
			noneIcon: Codicon.circleSlash,
			// GitHub's name is the login: saying it twice says nothing.
			describe: user => mine.has(user.id) ? localize('voltFleetIssues.you', "you") : user.login && user.login !== user.name ? user.login : undefined,
			icon: user => ref ? personAvatar(user, ref) : $('span'),
			search: localize('voltFleetIssues.peopleSearch', "Search people"),
		};
	}

	pickAssignee(issues: readonly IFleetIssue[], anchor?: HTMLElement): Promise<void> {
		const able = this.able(issues, 'supportsAssignees');
		return this.pickOne(able, {
			...this.peopleField(able),
			title: localize('voltFleetIssues.assigneeTitle', "Assign {0}", this.naming(able)),
		}, anchor);
	}

	assignToMe(issues: readonly IFleetIssue[]): void {
		const requests: IIssueChangeRequest[] = [];
		for (const issue of this.able(issues, 'supportsAssignees')) {
			const me = this.connectionOf(issue)?.account?.id;
			if (me) {
				requests.push({ ref: issue.ref, label: issue.label, change: { assigneeIds: [me] } });
			}
		}
		void changeIssues(this.trackers, this.notifications, requests);
	}

	/** Labels tick what every issue has; only what was ticked or unticked changes, so a label on some of them stays. */
	async pickLabels(issues: readonly IFleetIssue[], anchor?: HTMLElement): Promise<void> {
		const able = this.able(issues, 'supportsLabels');
		if (!able.length) {
			return;
		}
		if (anchor?.isConnected) {
			let menu: IVoltMenuHandle | undefined;
			this.showAnchored(anchor, localize('voltFleetIssues.labelsTitle', "Labels of {0}", this.naming(able)), this.labelsSubmenu(able, () => menu), handle => menu = handle);
			return;
		}
		interface IPick extends IQuickPickItem { readonly id: string }
		const own = new Map(able.map(issue => [issue.key, new Set((issue.tracker?.labelItems.map(label => label.name) ?? issue.labels).map(name => name.toLowerCase()))]));
		const having = (name: string) => able.filter(issue => own.get(issue.key)?.has(name)).length;
		const cts = new CancellationTokenSource();
		try {
			const options = this.optionsOf<IVoltTrackerLabel>(able, async issue => (await this.metaOf(issue)).labels);
			const picked = await this.quickInput.pick<IPick>(options.then(found => {
				const all = mergeIssueOptions([...found.values()]);
				if (!all.length) {
					cts.cancel();
				}
				return all.map(label => {
					const id = label.name.toLowerCase();
					const count = having(id);
					return { id, label: label.name, picked: count === able.length, ...(count && count < able.length ? { description: localize('voltFleetIssues.onSome', "on {0} of {1}", count, able.length) } : {}) };
				});
			}), { canPickMany: true, title: localize('voltFleetIssues.labelsTitle', "Labels of {0}", this.naming(able)) }, cts.token);
			if (!picked) {
				return;
			}
			const chosen = new Set(picked.map(item => item.id));
			const found = await options;
			const requests: IIssueChangeRequest[] = [];
			for (const issue of able) {
				const labels = (found.get(issue.key) ?? []).map(label => ({ id: label.id, name: label.name.toLowerCase() }));
				const addLabelIds = labels.filter(label => chosen.has(label.name) && !own.get(issue.key)?.has(label.name)).map(label => label.id);
				const removeLabelIds = labels.filter(label => !chosen.has(label.name) && having(label.name) === able.length).map(label => label.id);
				if (addLabelIds.length || removeLabelIds.length) {
					requests.push({ ref: issue.ref, label: issue.label, change: { addLabelIds, removeLabelIds } });
				}
			}
			void changeIssues(this.trackers, this.notifications, requests);
		} finally {
			cts.dispose();
		}
	}

	/** The next step of one issue; for several, a chat drafted on each that waits for an agent, one after another. */
	async runPrimary(issues: readonly IFleetIssue[]): Promise<void> {
		if (issues.length < 2) {
			if (issues.length) {
				this.primaryAction(issues[0])?.run();
			}
			return;
		}
		const waiting = issues.filter(issue => issue.workflow.stage === 'backlog' && !issue.chats.length);
		if (!waiting.length) {
			this.notifications.info(localize('voltFleetIssues.noneWaiting', "None of the {0} issues waits for an agent.", issues.length));
			return;
		}
		for (const issue of waiting) {
			await this.start(issue, { background: true });
		}
	}

	/** The menu of several issues: what can be done to all of them. */
	private menuOfMany(issues: readonly IFleetIssue[], anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const item = (id: string, label: string, icon: ThemeIcon, run: () => void, keybinding?: string): IVoltMenuItem<Pick> => ({ id, label, icon, ...(keybinding ? { keybinding } : {}), data: { run } });
		const handle: IVoltMenuHandle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: 260,
			ariaLabel: this.naming(issues),
			sections: [
				{ id: 'work', title: this.naming(issues), items: [item('primary', localize('voltFleetIssues.startAgents', "Start Agents"), Codicon.send, () => void this.runPrimary(issues))] },
				{ id: 'edit', items: this.editItems(issues, () => handle) },
				{
					id: 'copy', items: [
						item('copyKey', localize('voltFleetIssues.copyKeys', "Copy Keys"), Codicon.copy, () => void this.clipboard.writeText(issues.map(issue => issue.label).join('\n'))),
						item('copyLink', localize('voltFleetIssues.copyLinks', "Copy Links"), Codicon.link, () => void this.clipboard.writeText(issues.map(issue => issue.url).join('\n'))),
					],
				},
			],
			onPick: picked => picked.data?.run(),
		});
	}

	/**
	 * Change Status, Priority, Assign and Labels, each with its choices in a flyout beside it (read
	 * from each issue's own tracker when it opens); the keys S, P, A and L still open the pickers.
	 */
	private editItems(issues: readonly IFleetIssue[], handle: () => IVoltMenuHandle | undefined): IVoltMenuItem<IMenuPick>[] {
		const statusAble = this.able(issues, 'supportsStatusUpdates');
		const assigneeAble = this.able(issues, 'supportsAssignees');
		const labelsAble = this.able(issues, 'supportsLabels');
		const entry = (id: string, label: string, icon: ThemeIcon, keybinding: string, able: readonly IFleetIssue[], submenu: IVoltSubmenu<IMenuPick>): IVoltMenuItem<IMenuPick> => ({
			id, label, icon, keybinding, ...(able.length ? { submenu } : { disabled: true }), data: { run: () => undefined },
		});
		return [
			entry('status', localize('voltFleetIssues.status', "Change Status"), Codicon.circleLarge, 'S', statusAble, this.fieldSubmenu(statusAble, this.statusField())),
			// Every issue has a priority: its tracker's, or one kept on this computer.
			entry('priority', localize('voltFleetIssues.priority', "Change Priority"), Codicon.flame, 'P', issues, this.prioritySubmenu(issues)),
			entry('assignee', localize('voltFleetIssues.assignee', "Assign"), Codicon.account, 'A', assigneeAble, this.fieldSubmenu(assigneeAble, this.peopleField(assigneeAble))),
			entry('labels', localize('voltFleetIssues.labels', "Labels"), Codicon.tag, 'L', labelsAble, this.labelsSubmenu(labelsAble, handle)),
		];
	}

	/** One field's choices as a flyout: the current one checked; a pick sets it on every issue that has it. */
	private fieldSubmenu<T extends IIssueOption>(issues: readonly IFleetIssue[], field: Pick<IPickedField<T>, 'options' | 'current' | 'change' | 'none' | 'noneIcon' | 'describe' | 'icon' | 'search'>): IVoltSubmenu<IMenuPick> {
		let options: Promise<ReadonlyMap<string, readonly T[]>> | undefined;
		return {
			width: field.search ? 260 : 240,
			maxListHeight: 320,
			...(field.search ? { search: { placeholder: field.search, icon: true } } : {}),
			emptyMessage: localize('voltFleetIssues.noOptions', "Nothing to choose from"),
			sections: async () => {
				options ??= this.optionsOf(issues, field.options);
				const found = await options;
				const all = mergeIssueOptions([...found.values()]);
				const current = commonValue(issues, field.current)?.toLowerCase();
				const choice = (id: string, label: string, option: T | null): IVoltMenuItem<IMenuPick> => {
					const description = option ? field.describe?.(option) : undefined;
					const icon = option ? (field.icon ? () => field.icon!(option) : undefined) : field.noneIcon;
					return {
						id, label,
						...((option?.name ?? '').toLowerCase() === current ? { checked: true } : {}),
						...(description ? { description } : {}),
						...(icon ? { icon } : {}),
						...(typeof (option as { login?: unknown } | undefined)?.login === 'string' ? { keywords: (option as { login: string }).login } : {}),
						// "No assignee" stays while searching: it is always a way out.
						...(option ? {} : { alwaysShow: true }),
						data: { run: () => this.applyOption(issues, option, found, field) },
					};
				};
				const items = [...(field.none ? [choice('none', field.none, null)] : []), ...all.map(option => choice(`option:${option.name}`, option.name, option))];
				return [{ id: 'options', items }];
			},
		};
	}

	/** Labels as ticks in a flyout that stays open: a tick adds the label to every issue, an untick takes it off all. */
	private labelsSubmenu(issues: readonly IFleetIssue[], handle: () => IVoltMenuHandle | undefined): IVoltSubmenu<IMenuPick> {
		const own = new Map(issues.map(issue => [issue.key, new Set((issue.tracker?.labelItems.map(label => label.name) ?? issue.labels).map(name => name.toLowerCase()))]));
		const having = (name: string) => issues.filter(issue => own.get(issue.key)?.has(name)).length;
		let options: Promise<ReadonlyMap<string, readonly IVoltTrackerLabel[]>> | undefined;
		return {
			width: 240,
			maxListHeight: 320,
			search: { placeholder: localize('voltFleetIssues.labelsSearch', "Find a label") },
			emptyMessage: localize('voltFleetIssues.noLabels', "No labels"),
			sections: async query => {
				options ??= this.optionsOf<IVoltTrackerLabel>(issues, async issue => (await this.metaOf(issue)).labels);
				const found = await options;
				const needle = query.trim().toLowerCase();
				const items = mergeIssueOptions([...found.values()]).filter(label => !needle || label.name.toLowerCase().includes(needle)).map((label): IVoltMenuItem<IMenuPick> => {
					const name = label.name.toLowerCase();
					const count = having(name);
					const on = count === issues.length;
					return {
						id: `label:${name}`, label: label.name, checked: on, keepOpen: true,
						...(count && !on ? { description: localize('voltFleetIssues.onSome', "on {0} of {1}", count, issues.length) } : {}),
						data: {
							run: () => {
								const requests: IIssueChangeRequest[] = [];
								for (const issue of issues) {
									const match = (found.get(issue.key) ?? []).find(item => item.name.toLowerCase() === name);
									const has = own.get(issue.key)?.has(name);
									if (match && on && has) {
										requests.push({ ref: issue.ref, label: issue.label, change: { addLabelIds: [], removeLabelIds: [match.id] } });
										own.get(issue.key)?.delete(name);
									} else if (match && !on && !has) {
										requests.push({ ref: issue.ref, label: issue.label, change: { addLabelIds: [match.id], removeLabelIds: [] } });
										own.get(issue.key)?.add(name);
									}
								}
								void changeIssues(this.trackers, this.notifications, requests);
								handle()?.refresh();
							},
						},
					};
				});
				return [{ id: 'labels', items }];
			},
		};
	}

	menu(issues: readonly IFleetIssue[], anchor: HTMLElement): void {
		if (issues.length !== 1) {
			if (issues.length) {
				this.menuOfMany(issues, anchor);
			}
			return;
		}
		const issue = issues[0];
		type Pick = { readonly run: () => void };
		const item = (id: string, label: string, icon: ThemeIcon, run: () => void, keybinding?: string): IVoltMenuItem<Pick> => ({ id, label, icon, ...(keybinding ? { keybinding } : {}), data: { run } });
		const primary = this.primaryAction(issue);
		const offer = this.offerAction(issue);
		const chat = issue.chats[0];
		const tracker = VOLT_TICKET_PROVIDER_LABELS[issue.ref.provider];
		const sections: IVoltMenuSection<Pick>[] = [
			{
				id: 'work', items: [
					...(primary ? [item('primary', primary.label, primary.icon, primary.run, isMacintosh ? '\u2318\u21b5' : 'Ctrl+Enter')] : []),
					...(offer ? [item('offer', offer.label, offer.icon, offer.run)] : []),
					...this.secondaryActions(issue).filter(action => action.id === 'changes' || action.id === 'stop' || action.id === 'link').map(action => item(action.id, action.label, action.icon, action.run)),
					...(issue.workflow.stage !== 'backlog' ? [item('another', localize('voltFleetIssues.another', "Start Another Agent"), Codicon.add, () => this.start(issue))] : []),
					...(chat ? [item('chat', localize('voltFleetIssues.openChat', "Open Chat"), Codicon.commentDiscussion, () => this.openChat(chat.id), 'Enter')] : []),
					item('ticket', localize('voltFleetIssues.openTicket2', "Open Ticket"), Codicon.issues, () => this.openIssue(issue)),
				],
			},
			{ id: 'edit', items: this.editItems(issues, () => handle) },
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
		const handle: IVoltMenuHandle = showVoltMenu<Pick>(this.contextViewService, {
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
