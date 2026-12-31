/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentFleetIssueCost.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { MarkdownRenderer } from '../blocks/voltMarkdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltTicketRef, ticketKey } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueDetail, VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentPrLink } from '../../common/agentPullRequests.js';
import { IChatCost, ITicketCostNode, ticketCost } from '../../common/agentTicketCost.js';
import { TicketWorkflowStage } from '../../common/agentTickets.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { appendFleetProp, appendFleetSection, appendFleetStepper } from '../fleet/fleetKit.js';
import { createHomeNewChatIcon } from '../home/agentHomeIcons.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import { IAgentProjectUsageService } from '../usage/agentProjectUsage.js';
import { AgentFleetIssueActions, BAD_WAITS, chatStateIcon, drawAvatars, drawGlyph, drawPriority, IFleetIssue, issuePlace, modelName, openPullRequests, prLabel, shortDate, shortTime, stageName } from './agentFleetIssueModel.js';
import { IAgentTicketService } from './agentTicketService.js';
import { IAgentTrackerService } from './agentTrackers.js';

/** The pieces an issue is drawn from, shared by the panel beside the list and the issue's own page, so both say the same. */

//#region Labels

export function issueLabels(issue: IFleetIssue): readonly { readonly name: string; readonly color?: string }[] {
	return issue.tracker?.labelItems ?? issue.labels.map(name => ({ name }));
}

/** The issue's labels as small chips with the tracker's colour as a dot; past `max` they are a count. */
export function drawLabels(el: HTMLElement, issue: IFleetIssue, max: number): void {
	clearNode(el);
	const labels = issueLabels(issue);
	for (const label of labels.slice(0, max)) {
		const chip = append(el, $('span.label-chip'));
		const dot = append(chip, $('span.dot'));
		if (label.color && /^#[0-9a-f]{3,8}$/i.test(label.color)) {
			dot.style.background = label.color;
		}
		append(chip, $('span.text')).textContent = label.name;
	}
	if (labels.length > max) {
		const more = append(el, $('span.label-chip.more'));
		more.textContent = `+${labels.length - max}`;
		more.title = labels.slice(max).map(label => label.name).join(', ');
	}
}

//#endregion

//#region Progress

function stepWhen(issue: IFleetIssue, stage: TicketWorkflowStage, now: number): string | undefined {
	const chat = issue.chats[0];
	if ((stage === 'agent' || stage === 'test') && chat?.lastPromptAt) {
		return localize('voltFleetIssues.since', "since {0}", shortTime(now - chat.lastPromptAt));
	}
	return stage === 'backlog' && issue.updatedAt ? localize('voltFleetIssues.updatedAgo', "updated {0} ago", shortTime(now - issue.updatedAt)) : undefined;
}

/**
 * The six steps with one line under them: where the issue is and what comes next. A click on a step
 * tells about that one instead; `picked` lives with the caller, so a repaint keeps it.
 */
export function appendIssueProgress(parent: HTMLElement, store: DisposableStore, issue: IFleetIssue, actions: AgentFleetIssueActions, options: { readonly picked: TicketWorkflowStage | undefined; readonly compact?: boolean; readonly onPick: (stage: TicketWorkflowStage | undefined) => void }): HTMLElement {
	const el = append(parent, $('.volt-fleet-issue-progress'));
	const now = Date.now();
	const { steps, stage, wait } = issue.workflow;
	const bad = !!wait && BAD_WAITS.has(wait);
	const name = (item: TicketWorkflowStage) => item === 'test' ? localize('voltFleetIssues.step.test', "Test")
		: item === 'pr' && options.compact ? localize('voltFleetIssues.step.pr', "PR") : stageName(item);
	appendFleetStepper(el, store, steps.map(step => ({
		id: step.stage,
		label: name(step.stage),
		state: step.state === 'current' && bad ? 'bad' : step.state,
		tooltip: stageName(step.stage),
	})), id => options.onPick(id === (options.picked ?? stage) ? undefined : id as TicketWorkflowStage), options.picked);

	const shown = steps.find(step => step.stage === (options.picked ?? stage)) ?? steps[0];
	const line = append(el, $('p.line-text'));
	line.setAttribute('aria-live', 'polite');
	// The step and since when on one line ("Review · 3h ago"), what it means on the next.
	const when = shown.stage === stage && stage !== 'done' ? stepWhen(issue, stage, now) : undefined;
	const head = append(line, $('span.head'));
	append(head, $('span.name')).textContent = stageName(shown.stage);
	if (when) {
		append(head, $('span.when')).textContent = when;
	}
	const text = actions.stepLine(issue, shown.stage, shown.state, now);
	if (text) {
		append(line, $('span.text')).textContent = text;
	}
	return el;
}

/** The step the issue waits on as a button, and everything else behind the menu beside it. */
export function appendIssueActions(parent: HTMLElement, store: DisposableStore, issue: IFleetIssue, actions: AgentFleetIssueActions): HTMLElement {
	const bar = append(parent, $('.volt-fleet-issue-actions'));
	const primary = actions.primaryAction(issue);
	if (primary) {
		const button = store.add(createVoltButton(bar, 'secondary', { supportIcons: true }));
		if (primary.icon === Codicon.send) {
			// Starting a chat, or opening the drafted one: the New Chat paper plane.
			button.label = primary.label;
			button.element.prepend(createHomeNewChatIcon());
		} else {
			button.label = `$(${primary.icon.id}) ${primary.label}`;
		}
		// allow-any-unicode-next-line
		setAgentTooltip(button.element, primary.id === 'start' ? localize('voltFleetIssues.startTip', "Open a chat with this issue drafted in its composer") : primary.label, isMacintosh ? '⌘↵' : 'Ctrl+Enter');
		store.add(button.onDidClick(primary.run));
	}
	// An outlined square beside the primary button, the same height, border and hover.
	const more = store.add(createVoltButton(bar, 'secondary', { supportIcons: true, ariaLabel: localize('voltFleetIssues.moreActions', "More Actions") }));
	more.element.classList.add('volt-fleet-issue-more');
	more.label = `$(${Codicon.ellipsis.id})`;
	more.element.setAttribute('aria-haspopup', 'menu');
	setAgentTooltip(more.element, localize('voltFleetIssues.moreActions', "More Actions"));
	store.add(more.onDidClick(() => actions.menu([issue], more.element)));
	return bar;
}

//#endregion

//#region Properties

/** The cloud machine the issue's work runs on, in words. */
export interface IIssueMachine {
	readonly label: string;
	readonly detail: string;
	readonly live: boolean;
	readonly open?: () => void;
}

/** The issue's properties, one row each. A value that can be changed is a button that opens the picker its key opens. */
export function appendIssueProperties(parent: HTMLElement, store: DisposableStore, issue: IFleetIssue, actions: AgentFleetIssueActions, machine: IIssueMachine | undefined): HTMLElement {
	const el = append(parent, $('.volt-fleet-issue-props'));
	const now = Date.now();
	const connection = actions.connectionOf(issue);
	const can = connection && VOLT_TRACKER_CAPABILITIES[connection.provider];
	// A value that can be changed is a button; its picker drops down under it. `data-prop` lets the keys S, P, A and L open the same one.
	const prop = (icon: ThemeIcon, name: string, change?: { readonly id: string; readonly label: string; readonly key?: string; readonly run: (anchor: HTMLElement) => void }): HTMLElement => {
		const value = appendFleetProp(el, icon, name);
		if (!change) {
			return value;
		}
		const button = append(value, $('button.volt-fleet-issue-prop-button')) as HTMLButtonElement;
		button.type = 'button';
		button.dataset.prop = change.id;
		button.setAttribute('aria-haspopup', 'menu');
		setAgentTooltip(button, change.label, change.key);
		store.add(addDisposableListener(button, EventType.CLICK, () => change.run(button)));
		return button;
	};

	const status = prop(Codicon.circleLarge, localize('voltFleetIssues.prop.status', "Status"), can?.supportsStatusUpdates ? { id: 'status', label: localize('voltFleetIssues.status', "Change Status"), key: 'S', run: anchor => void actions.pickStatus([issue], anchor) } : undefined);
	drawGlyph(append(status, $('span')), issue.workflow.stage, issue.workflow.wait);
	append(status, $('span.text')).textContent = issue.stateName || stageName(issue.workflow.stage);

	// Always there: an issue whose tracker has no priorities keeps one on this computer.
	const priority = issue.priority;
	const priorityValue = prop(Codicon.flame, localize('voltFleetIssues.prop.priority', "Priority"), { id: 'priority', label: localize('voltFleetIssues.priority', "Change Priority"), key: 'P', run: anchor => void actions.pickPriority([issue], anchor) });
	drawPriority(append(priorityValue, $('span')), priority?.rank, priority?.name);
	if (priority?.rank !== undefined) {
		append(priorityValue, $('span.text')).textContent = priority.name;
	} else {
		append(priorityValue, $('span.muted')).textContent = localize('voltFleetIssues.prop.noPriority', "No priority");
	}

	const assignee = prop(Codicon.account, localize('voltFleetIssues.prop.assignee', "Assignee"), can?.supportsAssignees ? { id: 'assignee', label: localize('voltFleetIssues.assignee', "Assign"), key: 'A', run: anchor => void actions.pickAssignee([issue], anchor) } : undefined);
	if (issue.assignees.length) {
		drawAvatars(append(assignee, $('span.people')), issue.assignees, issue);
		append(assignee, $('span.text')).textContent = issue.assignees.join(', ');
	} else {
		append(assignee, $('span.muted')).textContent = localize('voltFleetIssues.prop.unassigned', "Unassigned");
	}

	const labels = prop(Codicon.tag, localize('voltFleetIssues.prop.labels', "Labels"), can?.supportsLabels ? { id: 'labels', label: localize('voltFleetIssues.changeLabels', "Change Labels"), key: 'L', run: anchor => void actions.pickLabels([issue], anchor) } : undefined);
	labels.classList.add('wrap');
	if (issueLabels(issue).length) {
		drawLabels(labels, issue, 6);
	} else {
		append(labels, $('span.muted')).textContent = localize('voltFleetIssues.prop.noLabels', "None");
	}

	const place = issuePlace(issue);
	if (place) {
		append(prop(Codicon.repo, place.label.includes('/') ? localize('voltFleetIssues.prop.repository', "Repository") : localize('voltFleetIssues.prop.project', "Project")), $('span.text')).textContent = place.label;
	}
	const branch = issue.chats.find(chat => chat.worktreeBranch)?.worktreeBranch;
	if (branch) {
		const value = append(prop(Codicon.gitBranch, localize('voltFleetIssues.prop.branch', "Branch")), $('span.text.mono'));
		value.textContent = branch;
		value.title = branch;
	}
	if (machine) {
		const open = machine.open;
		const value = prop(Codicon.vm, localize('voltFleetIssues.prop.machine', "Machine"), open ? { id: 'machine', label: localize('voltFleetIssues.openMachine', "Open Machine"), run: open } : undefined);
		append(value, $('span.text')).textContent = machine.label;
		append(value, $('span.muted')).textContent = machine.detail;
	}
	const date = (icon: ThemeIcon, name: string, at: number | undefined) => {
		if (at) {
			const value = prop(icon, name);
			append(value, $('span')).textContent = shortDate(at);
			append(value, $('span.muted')).textContent = localize('voltFleetIssues.ago', "{0} ago", shortTime(now - at));
		}
	};
	date(Codicon.history, localize('voltFleetIssues.prop.updated', "Updated"), issue.updatedAt);
	date(Codicon.calendar, localize('voltFleetIssues.prop.created', "Created"), issue.tracker?.createdAt);
	return el;
}

//#endregion

//#region Work

const WORK_ROW_HEIGHT = 32;

/** A chat or a pull request of an issue, one line. */
interface IWorkRow {
	readonly id: string;
	readonly icon: ThemeIcon;
	readonly tone: 'active' | 'needs' | 'bad' | 'good' | 'merged' | 'quiet';
	readonly title: string;
	readonly note: string;
	readonly noteTone?: 'bad' | 'good';
	/** What it has spent, as `$1.24`. Empty when nothing was spent yet. */
	readonly cost?: string;
	readonly open: () => void;
}

/** Opens an issue in the Tracker tab (`volt.ticket.openPage`; named here to keep this file free of the command's module). */
const OPEN_TICKET_PAGE_COMMAND = 'volt.ticket.openPage';

/** The sub-issues of an issue whose details are known; none for one only seen in a list. */
function subIssues(issue: IVoltTrackerIssue | IVoltTrackerIssueDetail | undefined): IVoltTrackerIssueDetail['children'] {
	const children = (issue as Partial<IVoltTrackerIssueDetail> | undefined)?.children;
	return Array.isArray(children) ? children : [];
}

class WorkDelegate implements IListVirtualDelegate<IWorkRow> {
	getHeight(): number { return WORK_ROW_HEIGHT; }
	getTemplateId(): string { return WorkRenderer.ID; }
}

interface IWorkTemplate {
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly note: HTMLElement;
	readonly cost: HTMLElement;
}

class WorkRenderer implements IListRenderer<IWorkRow, IWorkTemplate> {
	static readonly ID = 'voltFleetIssueWork';
	readonly templateId = WorkRenderer.ID;

	renderTemplate(container: HTMLElement): IWorkTemplate {
		const row = append(container, $('.volt-fleet-issue-link'));
		return { icon: append(row, $('span.icon')), title: append(row, $('span.title')), note: append(row, $('span.note')), cost: append(row, $('span.cost')) };
	}

	renderElement(row: IWorkRow, _index: number, t: IWorkTemplate): void {
		t.icon.className = `icon ${row.tone}`;
		t.icon.replaceChildren(renderIcon(row.icon));
		t.title.textContent = row.title;
		t.title.title = row.title;
		t.note.className = `note ${row.noteTone ?? ''}`;
		t.note.textContent = row.note;
		t.cost.textContent = row.cost ?? '';
		t.cost.hidden = !row.cost;
	}

	disposeTemplate(): void { }
}

function checksNote(link: IAgentPrLink): Pick<IWorkRow, 'note' | 'noteTone'> {
	const snapshot = link.snapshot;
	if (!snapshot) {
		return { note: '' };
	}
	if (snapshot.state === 'merged') {
		return { note: localize('voltFleetIssues.pr.merged', "Merged") };
	}
	if (snapshot.state === 'closed') {
		return { note: localize('voltFleetIssues.pr.closed', "Closed") };
	}
	if (snapshot.checks.state === 'failure') {
		return { note: localize('voltFleetIssues.pr.failed', "Checks failed"), noteTone: 'bad' };
	}
	if (snapshot.autoMerge) {
		return { note: localize('voltFleetIssues.pr.auto', "Merges when ready") };
	}
	switch (snapshot.checks.state) {
		case 'success': return { note: localize('voltFleetIssues.pr.passed', "Checks passed"), noteTone: 'good' };
		case 'pending': return { note: localize('voltFleetIssues.pr.running', "Checks running") };
		default: return { note: snapshot.state === 'draft' ? localize('voltFleetIssues.pr.draft', "Draft") : localize('voltFleetIssues.pr.open', "Open") };
	}
}

export function pullRequestIcon(link: IAgentPrLink): ThemeIcon {
	switch (link.snapshot?.state) {
		case 'merged': return Codicon.gitMerge;
		case 'closed': return Codicon.gitPullRequestClosed;
		case 'draft': return Codicon.gitPullRequestDraft;
		default: return Codicon.gitPullRequest;
	}
}

export function pullRequestTone(link: IAgentPrLink): 'good' | 'bad' | 'merged' | 'quiet' {
	switch (link.snapshot?.state) {
		case 'merged': return 'merged';
		case 'closed': return 'bad';
		case 'draft': return 'quiet';
		default: return 'good';
	}
}

export interface IFleetIssueWorkOptions {
	/** Whether pull requests are listed too; off where they have a list of their own. */
	readonly pullRequests: boolean;
	/** An agent's row says when it started, not when it last did something. */
	readonly started: boolean;
}

/**
 * An issue's agents and pull requests, two short lists that open what they show, and for an issue
 * with sub-issues a third: what the agents of each sub-issue spent, and the total with them. Made
 * once by a view and moved into each repaint, so a live chat does not lose the list's focus.
 *
 * Money is what Volt's usage ledger has for each chat: an agent's row shows its own spend, the
 * Agents heading their sum, and a parent the sum of everything under it, each chat counted once.
 */
export class FleetIssueWork extends Disposable {

	readonly element = $('.volt-fleet-issue-work');
	private readonly agents: { readonly head: HTMLElement; readonly host: HTMLElement; readonly list: WorkbenchList<IWorkRow> };
	private readonly prs: { readonly head: HTMLElement; readonly host: HTMLElement; readonly list: WorkbenchList<IWorkRow> };
	private readonly subs: { readonly head: HTMLElement; readonly host: HTMLElement; readonly list: WorkbenchList<IWorkRow> };
	private readonly total: HTMLElement;
	private readonly empty: HTMLElement;
	private shown: string | undefined;
	private issue: IFleetIssue | undefined;

	constructor(
		private readonly actions: AgentFleetIssueActions,
		private readonly options: IFleetIssueWorkOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IAgentProjectUsageService private readonly usage: IAgentProjectUsageService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
	) {
		super();
		this.agents = this.section(localize('voltFleetIssues.agents', "Agents"));
		this.prs = this.section(localize('voltFleetIssues.pullRequests', "Pull requests"));
		this.subs = this.section(localize('voltFleetIssues.subIssueCost', "Sub-issues"));
		this.total = append(this.element, $('.volt-fleet-issue-total'));
		this.total.hidden = true;
		this.empty = append(this.element, $('p.volt-fleet-issue-none'));
		this.empty.textContent = localize('voltFleetIssues.noWork', "No agent has worked on this yet.");
		// A reply that just ended is counted a moment later, and a sub-issue's agents come with the issue's details.
		const again = () => {
			if (this.issue && this.element.isConnected) {
				this.show(this.issue);
			}
		};
		this._register(this.usage.onDidChange(again));
		this._register(this.trackers.onDidChangeIssues(again));
		this._register(this.tickets.onDidChange(again));
	}

	private chatCost(chatId: string): IChatCost | undefined {
		const tally = this.usage.chat(chatId);
		return tally ? { costUsd: tally.costUsd, unpriced: tally.unpricedTurns > 0 } : undefined;
	}

	/** A ticket's chats and sub-issues, from what is already known here: nothing is read from the tracker for a sum. */
	private costNode(key: string, refs: Map<string, IVoltTicketRef>): ITicketCostNode {
		const ref = refs.get(key);
		const children: string[] = [];
		for (const child of ref ? subIssues(this.trackers.knownIssue(ref)) : []) {
			if (child.ref) {
				const childKey = ticketKey(child.ref);
				refs.set(childKey, child.ref);
				children.push(childKey);
			}
		}
		return { chats: this.tickets.sessionsFor(key), children };
	}

	private section(label: string) {
		const head = append(this.element, $('.work-head'));
		const host = append(this.element, $('.volt-fleet-issue-links'));
		const list = this._register(this.instantiationService.createInstance(WorkbenchList<IWorkRow>, 'VoltFleetIssueLinks', host, new WorkDelegate(), [new WorkRenderer()], {
			identityProvider: { getId: (row: IWorkRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => label,
				getAriaLabel: (row: IWorkRow) => [row.title, row.note, row.cost].filter(Boolean).join(', '),
			},
		}));
		this._register(list.onDidOpen(e => e.element?.open()));
		return { head, host, list };
	}

	show(issue: IFleetIssue): void {
		this.issue = issue;
		const now = Date.now();
		const money = (cost: number, unpriced?: boolean) => cost > 0 ? `${formatCost(cost)}${unpriced ? '+' : ''}` : '';
		const chats = issue.chats.map((chat): IWorkRow => ({
			id: chat.id,
			icon: chatStateIcon(chat),
			tone: chat.attention ? 'needs' : chat.status === 'running' ? 'active' : chat.status === 'done' ? 'good' : chat.status === 'error' || chat.status === 'cancelled' || chat.status === 'interrupted' ? 'bad' : 'quiet',
			title: chat.title || localize('voltFleetIssues.untitled', "Untitled chat"),
			note: [modelName(chat.model), this.options.started ? fromNow(chat.createdAt, true) : shortTime(now - chat.updatedAt)].filter(Boolean).join(' \u00b7 '),
			cost: money(this.chatCost(chat.id)?.costUsd ?? 0, this.chatCost(chat.id)?.unpriced),
			open: () => this.actions.openChat(chat.id),
		}));
		// The sum over the agents listed, and with the sub-issues' agents: each chat once, however many tickets it is linked to.
		const refs = new Map<string, IVoltTicketRef>([[issue.key, issue.ref]]);
		const node = (key: string) => this.costNode(key, refs);
		const cost = ticketCost(issue.key, key => key === issue.key ? { chats: issue.chats.map(chat => chat.id), children: node(key).children } : node(key), id => this.chatCost(id));
		const subs = subIssues(this.trackers.knownIssue(issue.ref)).map((child): IWorkRow | undefined => {
			if (!child.ref) {
				return undefined;
			}
			const ref = child.ref;
			const key = ticketKey(ref);
			const spent = ticketCost(key, node, id => this.chatCost(id));
			return spent.agents ? {
				id: key,
				icon: child.state === 'done' ? Codicon.pass : child.state === 'canceled' ? Codicon.circleSlash : child.state === 'started' ? Codicon.circleLargeFilled : Codicon.circleLarge,
				tone: child.state === 'done' ? 'good' : child.state === 'started' ? 'active' : 'quiet',
				title: `${child.label} ${child.title}`.trim(),
				note: spent.agents === 1 ? localize('voltFleetIssues.oneAgent', "1 agent") : localize('voltFleetIssues.agentCount', "{0} agents", spent.agents),
				cost: money(spent.total, spent.unpriced),
				open: () => void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND, { ref }),
			} : undefined;
		}).filter((row): row is IWorkRow => !!row);
		const prs = (this.options.pullRequests ? issue.pullRequests : []).map((link): IWorkRow => ({
			id: link.key,
			icon: pullRequestIcon(link),
			tone: pullRequestTone(link),
			title: `${prLabel(link)} ${link.snapshot?.title ?? ''}`.trim(),
			...checksNote(link),
			open: () => void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, link.url, issue.chats[0]?.id),
		}));
		const signature = JSON.stringify([issue.key, chats, prs, subs, cost, issue.chats.filter(chat => chat.status === 'running').length]);
		if (signature === this.shown) {
			return;
		}
		this.shown = signature;
		const running = issue.chats.filter(chat => chat.status === 'running').length;
		const open = openPullRequests(issue).length;
		const spent = money(cost.own, issue.chats.some(chat => this.chatCost(chat.id)?.unpriced));
		this.fill(this.agents, localize('voltFleetIssues.agents', "Agents"), chats, [running ? localize('voltFleetIssues.runningCount', "{0} running", running) : String(chats.length), spent].filter(Boolean).join(' \u00b7 '));
		this.fill(this.prs, localize('voltFleetIssues.pullRequests', "Pull requests"), prs, open ? localize('voltFleetIssues.openPrCount', "{0} open", open) : String(prs.length));
		this.fill(this.subs, localize('voltFleetIssues.subIssueCost', "Sub-issues"), subs, money(cost.total - cost.own));
		// With sub-issues that cost something, the parent says what the whole of it took.
		clearNode(this.total);
		this.total.hidden = !subs.length || cost.total <= 0;
		if (!this.total.hidden) {
			append(this.total, $('span.label')).textContent = localize('voltFleetIssues.totalWithSubs', "Total with sub-issues");
			append(this.total, $('span.note')).textContent = cost.agents === 1 ? localize('voltFleetIssues.oneAgent', "1 agent") : localize('voltFleetIssues.agentCount', "{0} agents", cost.agents);
			const amount = append(this.total, $('span.cost'));
			amount.textContent = money(cost.total, cost.unpriced);
			if (cost.unpriced) {
				setAgentTooltip(amount, localize('voltFleetIssues.unpriced', "At least this much: some of these agents used a model with no known price."));
			}
		}
		this.empty.hidden = chats.length + prs.length > 0;
		this.layout();
	}

	private fill(part: FleetIssueWork['agents'], label: string, rows: readonly IWorkRow[], meta: string): void {
		clearNode(part.head);
		part.head.hidden = part.host.hidden = !rows.length;
		if (rows.length) {
			appendFleetSection(part.head, label, meta);
		}
		// The list needs its height before its rows.
		const height = rows.length * WORK_ROW_HEIGHT;
		part.host.style.height = `${height}px`;
		part.list.layout(height, part.host.clientWidth || undefined);
		part.list.splice(0, part.list.length, rows);
	}

	/** After the element was put in a view, or the view's width changed. */
	layout(): void {
		for (const { host, list } of [this.agents, this.prs, this.subs]) {
			if (host.isConnected && !host.hidden) {
				list.layout(list.length * WORK_ROW_HEIGHT, host.clientWidth || undefined);
			}
		}
	}
}

//#endregion

//#region Description

/** About ten lines; see `.volt-fleet-issue-body.clamped`. */
const BODY_MAX_HEIGHT = 200;
/** Stepping through the list passes by issues faster than this, and those are not read. */
const BODY_READ_DELAY = 250;

/** An issue's description, read when the issue has been looked at for a moment, clamped with a Show More under it. */
export class FleetIssueBody extends Disposable {

	readonly element = $('.volt-fleet-issue-body');
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	private readonly content: HTMLElement;
	private readonly more: HTMLButtonElement;
	private readonly store = this._register(new DisposableStore());
	private readonly markdownRenderer: MarkdownRenderer;
	private readonly plain = new Map<string, string>();
	private readonly reader = this._register(new RunOnceScheduler(() => this.read(), BODY_READ_DELAY));
	private issue: IFleetIssue | undefined;
	private drawn: string | undefined;
	private expanded = false;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IOpenerService private readonly opener: IOpenerService,
		@ILanguageService private readonly languageService: ILanguageService,
	) {
		super();
		this.markdownRenderer = this.instantiationService.createInstance(MarkdownRenderer, {});
		appendFleetSection(this.element, localize('voltFleetIssues.description', "Description"));
		const clip = append(this.element, $('.clip'));
		this.content = append(clip, $('.content'));
		this.more = append(this.element, $('button.more')) as HTMLButtonElement;
		this.more.type = 'button';
		this._register(addDisposableListener(this.more, EventType.CLICK, () => {
			this.expanded = !this.expanded;
			this.measure();
		}));
		// Markdown settles after it is drawn (code blocks, images), so the clamp follows its real height.
		const resize = new ResizeObserver(() => this.measure());
		resize.observe(this.content);
		this._register(toDisposable(() => resize.disconnect()));
		this.element.hidden = true;
	}

	show(issue: IFleetIssue): void {
		const changed = issue.key !== this.issue?.key;
		this.issue = issue;
		if (changed) {
			this.expanded = false;
			this.reader.schedule();
		}
		this.draw();
	}

	private read(): void {
		const issue = this.issue;
		if (!issue || !this.element.isConnected) {
			return;
		}
		const done = () => {
			if (!this._store.isDisposed && this.issue?.key === issue.key) {
				this.draw();
			}
		};
		if (this.trackers.connectionFor(issue.ref)) {
			if (this.trackers.issue(issue.ref).value) {
				return;
			}
			this.trackers.readIssue(issue.ref, false).then(done, () => undefined);
		} else if (!this.plain.has(issue.key)) {
			this.tickets.read(issue.ref).then(ticket => {
				this.plain.set(issue.key, ticket.body);
				done();
			}, () => undefined);
		}
	}

	private draw(): void {
		const issue = this.issue;
		if (!issue) {
			return;
		}
		const body = ((this.trackers.connectionFor(issue.ref) ? this.trackers.issue(issue.ref).value?.body : this.plain.get(issue.key)) ?? '').trim();
		const signature = `${issue.key}\n${body}`;
		if (signature === this.drawn) {
			return;
		}
		this.drawn = signature;
		this.store.clear();
		clearNode(this.content);
		this.element.hidden = !body;
		if (body) {
			renderMarkdownInto(this.content, body, {
				markdownRenderer: this.markdownRenderer,
				store: this.store,
				blockState: {},
				onToggle: () => undefined,
				onScroll: () => this.measure(),
				instantiationService: this.instantiationService,
				languageService: this.languageService,
				onOpenUrl: url => void this.opener.open(url),
			});
		}
		this.measure();
	}

	private measure(): void {
		const long = this.content.offsetHeight > BODY_MAX_HEIGHT + 24;
		this.element.classList.toggle('clamped', long && !this.expanded);
		this.more.hidden = !long;
		this.more.textContent = this.expanded ? localize('voltFleetIssues.showLess', "Show Less") : localize('voltFleetIssues.showMore', "Show More");
		this.more.setAttribute('aria-expanded', String(this.expanded));
		this._onDidChangeHeight.fire();
	}
}

//#endregion
