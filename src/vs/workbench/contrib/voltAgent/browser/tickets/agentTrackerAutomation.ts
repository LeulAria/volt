/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltGitService } from '../../../../../platform/voltGit/common/voltGit.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { isTicketRef, IVoltTicketRef, ticketKey, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssueChange, IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_RELATION_KINDS, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IVoltProjectRecord, IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { AGENT_BRANCH_PREFIX_SETTING, readBranchPrefix } from '../../common/agentGitSettings.js';
import { visibleLinks } from '../../common/agentPullRequests.js';
import { automationFor, DEFAULT_TICKET_BRANCH_TEMPLATE, ticketBranchFromTemplate, ticketIdsIn, TrackerAutomationEvent } from '../../common/agentTrackerRules.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IStartTicketChatOptions, startChatOnTicket } from './agentTicketActions.js';
import { IAgentTicketService } from './agentTicketService.js';
import { CREATE_TICKET_BRANCH_COMMAND_ID, IAgentTrackerService, START_TICKET_AGENT_COMMAND_ID, TRACKER_AGENT_WRITES_SETTING, TRACKER_BRANCH_TEMPLATE_SETTING } from './agentTrackers.js';

/** What automation already did, so a restart never repeats it: `<ticket key>|<event>|<detail>`. */
const DONE_KEY = 'volt.tickets.automationDone';
/** Chats whose branch or pull request was already matched against tickets (linked or not). */
const MATCHED_KEY = 'volt.tickets.matchedChats';
/** The Volt project work on a tracker's container happens in: `<connection>|<container>` to a folder. */
const CONTAINER_PROJECTS_KEY = 'volt.tickets.containerProjects';

const UPDATE_TOOL = 'update_ticket';
const COMMENT_TOOL = 'comment_ticket';
const LINK_PR_TOOL = 'link_ticket_pull_request';
const LIST_TOOL = 'list_tickets';
const CREATE_TOOL = 'create_ticket';
const DELETE_TOOL = 'delete_ticket';
const LINK_TICKETS_TOOL = 'link_tickets';

const TICKET_ARG = { type: 'string', description: 'A ticket URL, `owner/repo#12`, `#12` or a key like `ENG-12`. Default: the ticket linked to this chat.' };
const THREAD_ARG = { type: 'string', description: 'Another chat to act for (one you launched or manage). Omit for this chat.' };

export const TRACKER_WRITE_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: UPDATE_TOOL,
		title: 'Updated ticket',
		group: 'pullRequests',
		description: 'Change a ticket in its tracker (Linear, Jira, GitHub, GitLab, Trello, Merge): move it to another status, assign it, add or remove labels, set its priority, or rewrite its title or description. Use the tracker\'s own names; an unknown name answers the valid ones. Only what the tracker supports can change (Jira allows only its workflow\'s transitions). The user may be asked to approve the change first. Report progress with comment_ticket instead of rewriting the description.',
		inputSchema: {
			type: 'object',
			properties: {
				ticket: TICKET_ARG,
				status: { type: 'string', description: 'The status to move to, by its name in the tracker ("In Progress", "Done"; a Trello list\'s name).' },
				assignee: { type: 'string', description: '"me", a member\'s name or login, or "none" to unassign.' },
				add_labels: { type: 'array', items: { type: 'string' } },
				remove_labels: { type: 'array', items: { type: 'string' } },
				priority: { type: 'string', description: 'The priority\'s name in the tracker, or "none".' },
				title: { type: 'string' },
				description: { type: 'string', description: 'Replaces the whole description. The user is always asked first.' },
				thread_id: THREAD_ARG,
			},
		},
	},
	{
		name: COMMENT_TOOL,
		title: 'Commented on ticket',
		group: 'pullRequests',
		description: 'Post a comment on a ticket in its tracker: implementation progress, a finding, a question for the people on the ticket. Markdown. Keep it short and factual; it is read by the team, signed with the user\'s account.',
		inputSchema: { type: 'object', properties: { ticket: TICKET_ARG, body: { type: 'string' }, thread_id: THREAD_ARG }, required: ['body'] },
	},
	{
		name: LINK_PR_TOOL,
		title: 'Linked pull request to ticket',
		group: 'pullRequests',
		description: 'Record a pull or merge request on a ticket in its tracker, the tracker\'s own way (a Linear attachment, a Jira remote link, a GitHub or GitLab cross-reference, a Trello attachment). Without `url` it links this chat\'s pull request. Linking twice changes nothing.',
		inputSchema: { type: 'object', properties: { ticket: TICKET_ARG, url: { type: 'string' }, thread_id: THREAD_ARG } },
	},
	{
		name: LIST_TOOL,
		title: 'Listed tickets',
		group: 'pullRequests',
		description: 'List tickets from a connected tracker: what is assigned to the user (default), or a search in one of the projects the user chose to show. Read-only.',
		inputSchema: {
			type: 'object',
			properties: {
				tracker: { type: 'string', description: 'linear, jira, github, gitlab or trello. Default: the tracker of this chat\'s ticket, else the first connected.' },
				container: { type: 'string', description: 'A team, project, repository or board the user chose to show, by name or key.' },
				search: { type: 'string' },
				mine: { type: 'boolean', description: 'Only what is assigned to the user. Default true without a container.' },
				limit: { type: 'number' },
			},
		},
	},
	{
		name: CREATE_TOOL,
		title: 'Created ticket',
		group: 'pullRequests',
		description: 'Create a ticket in a connected tracker (Linear, Jira, GitHub, GitLab, Trello, Merge) and answer its key and URL. Use the tracker\'s own names for the status, labels and priority; an unknown name answers the valid ones. The user may be asked to approve it first. When this chat has no ticket the new one is linked to it, unless `link_to_chat` is false.',
		inputSchema: {
			type: 'object',
			properties: {
				tracker: { type: 'string', description: 'linear, jira, github, gitlab, trello or merge. Default: the tracker of this chat\'s ticket, else the first connected.' },
				container: { type: 'string', description: 'The team, project, repository, board or collection to create it in, by name or key. Default: where this chat\'s ticket lives, else the first place the user chose to show.' },
				title: { type: 'string' },
				description: { type: 'string', description: 'Markdown.' },
				status: { type: 'string', description: 'The status to create it in, by its name in the tracker. Default: the tracker\'s own first status.' },
				assignee: { type: 'string', description: '"me", or a member\'s name or login.' },
				labels: { type: 'array', items: { type: 'string' } },
				priority: { type: 'string', description: 'The priority\'s name in the tracker.' },
				link_to_chat: { type: 'boolean', description: 'Link the new ticket to this chat. Default true when the chat has no ticket.' },
				thread_id: THREAD_ARG,
			},
			required: ['title'],
		},
	},
	{
		name: DELETE_TOOL,
		title: 'Deleted ticket',
		group: 'pullRequests',
		description: 'Delete a ticket in its tracker. The user is always asked first. Linear moves it to its trash; Jira, GitLab and Trello delete it for good (GitLab only for a project owner); GitHub cannot delete an issue and closes it as not planned; Merge closes it. Only for a ticket made by mistake: to finish work, move it to a done status with update_ticket.',
		inputSchema: { type: 'object', properties: { ticket: TICKET_ARG, thread_id: THREAD_ARG } },
	},
	{
		name: LINK_TICKETS_TOOL,
		title: 'Related tickets',
		group: 'pullRequests',
		description: 'Relate two tickets of the same tracker: `ticket` blocks, is blocked by, relates to or duplicates `target`. Linear and Jira keep it as a relation, GitLab as a linked issue (no duplicates), GitHub as a comment naming the other issue. Trello and Merge have no relations.',
		inputSchema: {
			type: 'object',
			properties: {
				ticket: TICKET_ARG,
				target: { type: 'string', description: 'The other ticket: a URL, `owner/repo#12`, `#12` or a key like `ENG-12`.' },
				kind: { type: 'string', enum: ['blocks', 'blockedBy', 'relates', 'duplicates'], description: 'How `ticket` stands to `target`.' },
				thread_id: THREAD_ARG,
			},
			required: ['target', 'kind'],
		},
	},
];

function same(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Ties tickets to the work done on them: the tools an agent changes a ticket with, the user's
 * automation rules (started, pull request opened, merged, failed), and recognizing a ticket in a
 * chat's branch or pull request title. Everything written to a tracker goes through
 * {@link IAgentTrackerService}, which records it where the user can see it; nothing here deletes,
 * closes on failure, or repeats itself.
 */
export class AgentTrackerAutomation extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltTrackerAutomation';

	/** Chats seen running, to notice the first turn starting and a run ending in an error. */
	private readonly running = new Map<string, number>();
	/** Pull requests seen per chat and their last state. */
	private readonly seenPullRequests = new Map<string, string>();
	private readonly done: Set<string>;
	private readonly matched: Set<string>;

	constructor(
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.done = this.readSet(DONE_KEY);
		this.matched = this.readSet(MATCHED_KEY);
		this._register(hostTools.registerToolProvider({ tools: TRACKER_WRITE_TOOLS, invoke: (name, args, call) => this.invokeTool(name, args, call) }));
		void Promise.all([this.tickets.whenReady, this.trackers.whenReady]).then(() => {
			if (this._store.isDisposed) {
				return;
			}
			// What is already there when Volt starts is not news: only what changes from here on is acted on.
			this.scanRuns(true);
			this.scanPullRequests(undefined, true);
			this._register(this.history.onDidChange(() => this.scanRuns(false)));
			this._register(this.pullRequests.onDidChange(ids => this.scanPullRequests(ids, false)));
		});
	}

	private readSet(key: string): Set<string> {
		try {
			const parsed = JSON.parse(this.storageService.get(key, StorageScope.APPLICATION, '[]')) as unknown;
			return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []);
		} catch {
			return new Set();
		}
	}

	private remember(set: Set<string>, key: string, entry: string): void {
		set.add(entry);
		// The newest few hundred are enough to never repeat a change.
		this.storageService.store(key, JSON.stringify([...set].slice(-400)), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	//#region Automation rules

	private scanRuns(baseline: boolean): void {
		for (const meta of this.history.list({ includeArchived: false })) {
			const before = this.running.get(meta.id);
			if (meta.status === 'running') {
				if (before === undefined) {
					this.running.set(meta.id, meta.turnCount);
					if (!baseline && meta.turnCount <= 1) {
						void this.on('agentStarted', meta.id);
					}
				}
			} else if (before !== undefined) {
				this.running.delete(meta.id);
				if (!baseline && meta.status === 'error') {
					void this.on('agentFailed', meta.id, `${meta.turnCount}`);
				}
			}
		}
	}

	private scanPullRequests(ids: readonly string[] | undefined, baseline: boolean): void {
		const chats = ids ?? this.history.list({ includeArchived: false }).map(meta => meta.id);
		for (const id of chats) {
			for (const link of visibleLinks(this.pullRequests.links(id))) {
				const seen = `${id}|${link.key}`;
				const state = link.snapshot?.state ?? 'open';
				const before = this.seenPullRequests.get(seen);
				this.seenPullRequests.set(seen, state);
				if (baseline) {
					continue;
				}
				if (before === undefined) {
					void this.matchTicket(id, link.snapshot?.title ?? '').then(() => this.on('pullRequestOpened', id, link.url, { url: link.url, title: link.snapshot?.title }));
				}
				if (state === 'merged' && before !== 'merged') {
					void this.on('pullRequestMerged', id, link.url);
				}
			}
		}
	}

	/** Runs the user's rule for `event` on the chat's ticket, once per ticket and occurrence. */
	private async on(event: TrackerAutomationEvent, sessionId: string, occurrence = '', pullRequest?: { readonly url: string; readonly title?: string }): Promise<void> {
		const link = this.tickets.ticketOf(sessionId);
		if (!link || !this.trackers.connectionFor(link.ref)) {
			return;
		}
		const rules = this.trackers.automation;
		const enabled = event === 'agentStarted' ? rules.startMovesToStarted : event === 'pullRequestOpened' ? rules.pullRequestLinksToTicket : event === 'pullRequestMerged' ? rules.mergeMovesToDone : rules.failureComments;
		const mark = `${link.key}|${event}|${event === 'agentFailed' ? `${sessionId}:${occurrence}` : occurrence}`;
		if (!enabled || this.done.has(mark)) {
			return;
		}
		this.remember(this.done, DONE_KEY, mark);
		const title = this.history.get(sessionId)?.title || localize('voltTracker.untitledChat', "Untitled chat");
		try {
			const issue = await this.trackers.readIssue(link.ref);
			for (const step of automationFor(event, rules, issue)) {
				if (step.kind === 'status') {
					const previous = issue.status;
					await this.trackers.updateIssue(link.ref, { statusId: step.status.id }, 'automation', sessionId);
					const back = (await this.trackers.readIssue(link.ref)).transitions.find(item => same(item.name, previous.name));
					this.notificationService.prompt(Severity.Info,
						localize('voltTracker.autoMoved', "{0} moved to {1} in {2} (your automation rule).", issue.label, step.status.name, VOLT_TICKET_PROVIDER_LABELS[link.ref.provider]),
						// Undo is offered only where the tracker's workflow leads back.
						back ? [{ label: localize('voltTracker.undo', "Undo"), run: () => void this.trackers.updateIssue(link.ref, { statusId: back.id }, 'user', sessionId).catch(err => this.notificationService.error(voltTicketErrorMessage(err))) }] : []);
				} else if (step.kind === 'linkPullRequest' && pullRequest && VOLT_TRACKER_CAPABILITIES[link.ref.provider].supportsPullRequests) {
					await this.trackers.linkPullRequest(link.ref, pullRequest, 'automation', sessionId);
				} else if (step.kind === 'comment') {
					await this.trackers.addComment(link.ref, `Volt: the agent run in "${title}" failed. The ticket was left as it is.`, 'automation', sessionId);
				}
			}
		} catch (err) {
			// Shown once and recorded by the service; the rule is not tried again for this occurrence.
			this.logService.warn(`[volt-tickets] the ${event} rule did not go through`);
			this.notificationService.warn(localize('voltTracker.autoFailed', "A ticket automation rule did not go through for {0}: {1}", link.snapshot?.label ?? link.ref.id, voltTicketErrorMessage(err)));
		}
	}

	/**
	 * A chat with no ticket whose branch or pull request title names one (`feature/VOLT-142-...`,
	 * "Fix #12") gets it linked, once: unlinking it afterwards sticks.
	 */
	private async matchTicket(sessionId: string, pullRequestTitle: string): Promise<void> {
		if (this.tickets.ticketOf(sessionId) || this.matched.has(sessionId)) {
			return;
		}
		this.remember(this.matched, MATCHED_KEY, sessionId);
		const branch = this.history.get(sessionId)?.worktreeBranch ?? '';
		for (const id of ticketIdsIn(`${branch} ${pullRequestTitle}`)) {
			const ref = await this.tickets.parse(id.key ?? `#${id.number}`, sessionId).catch(() => undefined);
			if (!ref || !this.trackers.connectionFor(ref)) {
				continue;
			}
			try {
				await this.tickets.link(sessionId, ref, 'agent');
				return;
			} catch {
				// No such ticket: the text only looked like one.
			}
		}
	}

	//#endregion

	//#region Agent tools

	private async invokeTool(name: string, input: unknown, call?: IVoltHostToolCall): Promise<IVoltHostToolResult> {
		const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
		const sessionId = typeof args.thread_id === 'string' && args.thread_id.trim() ? args.thread_id.trim() : call?.sessionId;
		try {
			await Promise.all([this.tickets.whenReady, this.trackers.whenReady]);
			if (name === LIST_TOOL) {
				return await this.listTickets(args, sessionId);
			}
			const mode = this.configurationService.getValue<string>(TRACKER_AGENT_WRITES_SETTING);
			if (mode === 'never') {
				return { error: 'The user turned off ticket changes by agents (Volt Settings > Integrations > Agent changes). Say what you would change instead.' };
			}
			const chat = sessionId ? this.history.get(sessionId)?.title : undefined;
			const approve = async (what: string, always: boolean, detail?: string): Promise<boolean> => {
				if (mode === 'allow' && !always) {
					return true;
				}
				const { confirmed } = await this.dialogService.confirm({
					type: 'question',
					message: what,
					detail: [chat ? localize('voltTracker.askedBy', "Asked by the agent in \u201c{0}\u201d.", chat) : '', detail ?? ''].filter(Boolean).join('\n\n'),
					primaryButton: localize('voltTracker.approve', "Approve"),
				});
				return confirmed;
			};
			const declined: IVoltHostToolResult = { text: 'The user declined the change. Nothing was changed on the ticket.' };
			if (name === CREATE_TOOL) {
				return await this.createTicket(args, sessionId, approve);
			}

			const asked = typeof args.ticket === 'string' ? args.ticket.trim() : '';
			const ref = asked ? await this.tickets.parse(asked, sessionId) : sessionId ? this.tickets.ticketOf(sessionId)?.ref : undefined;
			if (!ref) {
				return { error: asked ? `${JSON.stringify(asked)} does not name a ticket.` : 'This chat has no ticket. Pass `ticket`, or link one with link_ticket.' };
			}
			const tracker = VOLT_TICKET_PROVIDER_LABELS[ref.provider];
			if (!this.trackers.connectionFor(ref)) {
				return { error: `${tracker} is not connected: the user connects it in Volt Settings > Integrations.` };
			}
			const issue = await this.trackers.readIssue(ref, true);

			if (name === DELETE_TOOL) {
				const deletes = VOLT_TRACKER_CAPABILITIES[ref.provider].supportsDelete;
				const consequence = ref.provider === 'linear' ? localize('voltTracker.deleteLinear', "Linear moves it to its trash, where it can be restored for a while.")
					: ref.provider === 'github' ? localize('voltTracker.deleteGithub', "GitHub cannot delete an issue: it is closed as not planned instead.")
						: !deletes ? localize('voltTracker.deleteCloses', "{0} cannot delete it: it is closed instead.", tracker)
							: localize('voltTracker.deleteForGood', "It is deleted for good, with its comments. This cannot be undone.");
				// Deleting is never the agent's alone to decide: this asks whatever the setting says.
				if (!await approve(deletes ? localize('voltTracker.askDelete', "Delete {0} in {1}?", issue.label, tracker) : localize('voltTracker.askClose', "Close {0} in {1}?", issue.label, tracker), true, `${issue.label} ${issue.title}\n\n${consequence}`)) {
					return declined;
				}
				await this.trackers.deleteIssue(ref, 'agent', sessionId);
				return { text: deletes ? `Deleted ${issue.label} in ${tracker}.` : ref.provider === 'github' ? `GitHub cannot delete issues: closed ${issue.label} as not planned.` : `${tracker} cannot delete tickets: closed ${issue.label}.` };
			}
			if (name === LINK_TICKETS_TOOL) {
				const kind = typeof args.kind === 'string' ? VOLT_TRACKER_RELATION_KINDS.find(item => same(item, args.kind as string)) : undefined;
				if (!kind) {
					return { error: `Pass \`kind\`: ${VOLT_TRACKER_RELATION_KINDS.join(', ')}.` };
				}
				if (!VOLT_TRACKER_CAPABILITIES[ref.provider].supportsRelations) {
					return { error: `${tracker} has no relations between tickets.` };
				}
				const named = typeof args.target === 'string' ? args.target.trim() : '';
				const target = named ? await this.tickets.parse(named, sessionId) : undefined;
				if (!target) {
					return { error: named ? `${JSON.stringify(named)} does not name a ticket.` : 'Pass `target`: the other ticket.' };
				}
				if (target.provider !== ref.provider || this.trackers.connectionFor(target)?.id !== this.trackers.connectionFor(ref)?.id) {
					return { error: `Both tickets must be in the same ${tracker} connection to be related.` };
				}
				if (ticketKey(target) === ticketKey(ref)) {
					return { error: 'A ticket cannot be related to itself.' };
				}
				const other = await this.trackers.readIssue(target);
				const says = kind === 'blocks' ? `${issue.label} blocks ${other.label}` : kind === 'blockedBy' ? `${issue.label} is blocked by ${other.label}` : kind === 'duplicates' ? `${issue.label} duplicates ${other.label}` : `${issue.label} relates to ${other.label}`;
				if (!await approve(localize('voltTracker.askRelate', "Record in {0} that {1}?", tracker, says), false, `${issue.label} ${issue.title}\n${other.label} ${other.title}`)) {
					return declined;
				}
				await this.trackers.linkIssues(ref, target, kind, 'agent', sessionId);
				return { text: `Recorded in ${tracker}: ${says}${ref.provider === 'github' ? ' (as a comment on the issue: GitHub has no relation field)' : ''}.` };
			}

			if (name === COMMENT_TOOL) {
				const body = typeof args.body === 'string' ? args.body.trim() : '';
				if (!body) {
					return { error: 'Pass `body`.' };
				}
				if (!await approve(localize('voltTracker.askComment', "Post this comment on {0} in {1}?", issue.label, tracker), false, body.length > 600 ? `${body.slice(0, 600)}\u2026` : body)) {
					return declined;
				}
				await this.trackers.addComment(ref, body, 'agent', sessionId);
				return { text: `Commented on ${issue.label}.` };
			}
			if (name === LINK_PR_TOOL) {
				const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : sessionId ? visibleLinks(this.pullRequests.links(sessionId))[0]?.url : undefined;
				if (!url || !/^https:\/\//i.test(url)) {
					return { error: 'Pass the pull request\'s `url` (this chat has no linked pull request).' };
				}
				if (!await approve(localize('voltTracker.askLinkPr', "Link {0} to {1} in {2}?", url, issue.label, tracker), false)) {
					return declined;
				}
				await this.trackers.linkPullRequest(ref, { url }, 'agent', sessionId);
				return { text: `Linked ${url} to ${issue.label} in ${tracker}.` };
			}
			return await this.updateTicket(ref, issue, args, sessionId, approve, declined);
		} catch (err) {
			return { error: voltTicketErrorMessage(err) };
		}
	}

	private async updateTicket(ref: IVoltTicketRef, issue: IVoltTrackerIssueDetail, args: Record<string, unknown>, sessionId: string | undefined, approve: (what: string, always: boolean, detail?: string) => Promise<boolean>, declined: IVoltHostToolResult): Promise<IVoltHostToolResult> {
		const tracker = VOLT_TICKET_PROVIDER_LABELS[ref.provider];
		const capabilities = VOLT_TRACKER_CAPABILITIES[ref.provider];
		const text = (key: string) => typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string).trim() : undefined;
		const names = (key: string) => Array.isArray(args[key]) ? (args[key] as unknown[]).filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
		const connection = this.trackers.connectionFor(ref)!;
		const meta = issue.container ? await this.trackers.containerMeta(connection.id, issue.container.id).catch(() => undefined) : undefined;
		const change: { -readonly [K in keyof IVoltTrackerIssueChange]: IVoltTrackerIssueChange[K] } = {};
		const says: string[] = [];

		const status = text('status');
		if (status) {
			const to = issue.transitions.find(item => same(item.name, status));
			if (!to && !same(issue.status.name, status)) {
				return { error: `${issue.label} cannot move to "${status}" from "${issue.status.name}". ${tracker} allows: ${issue.transitions.map(item => item.name).join(', ') || 'no move from here'}.` };
			}
			if (to) {
				change.statusId = to.id;
				says.push(`move it from ${issue.status.name} to ${to.name}`);
			}
		}
		const assignee = text('assignee');
		if (assignee) {
			if (same(assignee, 'none')) {
				change.assigneeIds = [];
				says.push('unassign it');
			} else {
				const me = connection.account;
				const member = same(assignee, 'me')
					? meta?.members.find(item => item.id === me?.id || (!!me?.login && item.login === me.login)) ?? (me ? { id: me.id, name: me.name } : undefined)
					: meta?.members.find(item => same(item.name, assignee) || (!!item.login && same(item.login, assignee)));
				if (!member) {
					return { error: `No member "${assignee}" in ${issue.container?.name ?? tracker}. Members: ${meta?.members.slice(0, 40).map(item => item.login ?? item.name).join(', ') || 'unknown'}.` };
				}
				change.assigneeIds = [member.id];
				says.push(`assign it to ${member.name}`);
			}
		}
		const labelIds = (wanted: string[]): string[] | string => {
			const ids: string[] = [];
			for (const name of wanted) {
				const label = meta?.labels.find(item => same(item.name, name)) ?? issue.labelItems.find(item => same(item.name, name));
				if (!label) {
					return `No label "${name}" in ${issue.container?.name ?? tracker}. Labels: ${meta?.labels.slice(0, 60).map(item => item.name).join(', ') || 'none'}.`;
				}
				ids.push(label.id);
			}
			return ids;
		};
		for (const [key, field, verb] of [['add_labels', 'addLabelIds', 'add'], ['remove_labels', 'removeLabelIds', 'remove']] as const) {
			const wanted = names(key);
			if (wanted.length) {
				const ids = labelIds(wanted);
				if (typeof ids === 'string') {
					return { error: ids };
				}
				change[field] = ids;
				says.push(`${verb} the label${wanted.length === 1 ? '' : 's'} ${wanted.join(', ')}`);
			}
		}
		const priority = text('priority');
		if (priority) {
			if (!capabilities.supportsPriorities) {
				return { error: `${tracker} has no priorities.` };
			}
			const to = same(priority, 'none') ? null : meta?.priorities.find(item => same(item.name, priority));
			if (to === undefined) {
				return { error: `No priority "${priority}". ${tracker} has: ${meta?.priorities.map(item => item.name).join(', ') || 'none'}.` };
			}
			change.priorityId = to ? to.id : null;
			says.push(to ? `set its priority to ${to.name}` : 'clear its priority');
		}
		const title = text('title');
		if (title && title !== issue.title) {
			change.title = title;
			says.push(`rename it to "${title}"`);
		}
		const description = text('description');
		if (description !== undefined && description !== issue.body) {
			change.description = description;
			says.push('replace its description');
		}
		if (!says.length) {
			return { text: `Nothing to change: ${issue.label} is ${issue.status.name}.` };
		}
		// Replacing the description overwrites what people wrote: that always asks, whatever the setting.
		const overwrites = change.description !== undefined;
		const question = localize('voltTracker.askUpdate', "Change {0} in {1}?", issue.label, tracker);
		const detail = [
			`${issue.label} ${issue.title}`,
			says.map(line => `\u2022 ${line.charAt(0).toUpperCase()}${line.slice(1)}`).join('\n'),
			overwrites ? localize('voltTracker.overwrites', "The description on the ticket is overwritten. Its current text is lost unless the tracker keeps history.") : '',
		].filter(Boolean).join('\n\n');
		if (!await approve(question, overwrites, detail)) {
			return declined;
		}
		const after = await this.trackers.updateIssue(ref, change, 'agent', sessionId);
		return { text: `Changed ${after.label} in ${tracker}: ${says.join('; ')}. It is now ${after.status.name}${after.assignees.length ? `, assigned to ${after.assignees.join(', ')}` : ', unassigned'}.` };
	}

	private async createTicket(args: Record<string, unknown>, sessionId: string | undefined, approve: (what: string, always: boolean, detail?: string) => Promise<boolean>): Promise<IVoltHostToolResult> {
		const text = (key: string) => typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string).trim() : undefined;
		const title = text('title');
		if (!title) {
			return { error: 'Pass `title`.' };
		}
		const linked = sessionId ? this.tickets.ticketOf(sessionId)?.ref : undefined;
		const wanted = text('tracker')?.toLowerCase();
		const connections = this.trackers.connections;
		const connection = wanted ? connections.find(item => item.provider === wanted)
			: (linked ? this.trackers.connectionFor(linked) : undefined) ?? connections.find(item => this.trackers.pinned(item.id).length) ?? connections[0];
		if (!connection) {
			return { error: wanted ? `${wanted} is not connected (connected: ${connections.map(item => item.provider).join(', ') || 'none'}).` : 'No issue tracker is connected: the user connects one in Volt Settings > Integrations.' };
		}
		const tracker = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
		const capabilities = VOLT_TRACKER_CAPABILITIES[connection.provider];
		if (!capabilities.supportsCreate) {
			return { error: `${tracker} tickets cannot be created from Volt.` };
		}

		// Where it goes: the place named, else where the chat's ticket lives, else the first place the user chose to show.
		const pinned = this.trackers.pinned(connection.id);
		const named = text('container');
		const matches = (item: { readonly id: string; readonly name: string; readonly key?: string }) => same(item.name, named!) || (!!item.key && same(item.key, named!)) || item.id === named;
		let container: { readonly id: string; readonly name: string; readonly key?: string } | undefined;
		if (named) {
			container = pinned.find(matches) ?? (await this.trackers.containers(connection.id).catch(() => [])).find(matches);
			if (!container) {
				return { error: `${tracker} has no ${VOLT_TRACKER_SHAPES[connection.provider].container.singular.toLowerCase()} "${named}". The user chose to show: ${pinned.map(item => item.key ?? item.name).join(', ') || 'none yet'}.` };
			}
		} else {
			const home = linked && this.trackers.connectionFor(linked)?.id === connection.id ? await this.trackers.readIssue(linked).then(issue => issue.container, () => undefined) : undefined;
			container = home ?? pinned[0];
			if (!container) {
				return { error: `Pass \`container\`: the ${VOLT_TRACKER_SHAPES[connection.provider].container.singular.toLowerCase()} in ${tracker} to create the ticket in.` };
			}
		}

		const meta = await this.trackers.containerMeta(connection.id, container.id).catch(() => undefined);
		const draft: { -readonly [K in keyof IVoltTrackerIssueDraft]: IVoltTrackerIssueDraft[K] } = { title };
		const says: string[] = [];
		const description = text('description');
		if (description) {
			draft.description = description;
		}
		const status = text('status');
		if (status) {
			const to = meta?.statuses.find(item => same(item.name, status));
			if (!to) {
				return { error: `No status "${status}" in ${container.name}. ${tracker} has: ${meta?.statuses.map(item => item.name).join(', ') || 'unknown'}.` };
			}
			draft.statusId = to.id;
			says.push(`Status: ${to.name}`);
		}
		const assignee = text('assignee');
		if (assignee) {
			const me = connection.account;
			const member = same(assignee, 'me')
				? meta?.members.find(item => item.id === me?.id || (!!me?.login && item.login === me.login) || (!!me?.email && item.login === me.email)) ?? (me && connection.provider !== 'merge' ? { id: me.id, name: me.name } : undefined)
				: meta?.members.find(item => same(item.name, assignee) || (!!item.login && same(item.login, assignee)));
			if (!member) {
				return { error: `No member "${assignee}" in ${container.name}. Members: ${meta?.members.slice(0, 40).map(item => item.login ?? item.name).join(', ') || 'unknown'}.` };
			}
			draft.assigneeIds = [member.id];
			says.push(`Assignee: ${member.name}`);
		}
		const labels = Array.isArray(args.labels) ? (args.labels as unknown[]).filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
		if (labels.length) {
			const ids: string[] = [];
			for (const name of labels) {
				const label = meta?.labels.find(item => same(item.name, name));
				if (!label) {
					return { error: `No label "${name}" in ${container.name}. Labels: ${meta?.labels.slice(0, 60).map(item => item.name).join(', ') || 'none'}.` };
				}
				ids.push(label.id);
			}
			draft.labelIds = ids;
			says.push(`Labels: ${labels.join(', ')}`);
		}
		const priority = text('priority');
		if (priority) {
			if (!capabilities.supportsPriorities) {
				return { error: `${tracker} has no priorities.` };
			}
			const to = meta?.priorities.find(item => same(item.name, priority));
			if (!to) {
				return { error: `No priority "${priority}". ${tracker} has: ${meta?.priorities.map(item => item.name).join(', ') || 'none'}.` };
			}
			draft.priorityId = to.id;
			says.push(`Priority: ${to.name}`);
		}

		const detail = [title, says.join('\n'), description ? (description.length > 600 ? `${description.slice(0, 600)}...` : description) : ''].filter(Boolean).join('\n\n');
		if (!await approve(localize('voltTracker.askCreate', "Create this ticket in {0} ({1})?", tracker, container.name), false, detail)) {
			return { text: 'The user declined. No ticket was created.' };
		}
		const created = await this.trackers.createIssue(connection.id, container.id, draft, 'agent');
		let linkedNote = '';
		if (sessionId && (typeof args.link_to_chat === 'boolean' ? args.link_to_chat : !linked)) {
			linkedNote = await this.tickets.link(sessionId, created.ref, 'agent').then(() => ' It is now this chat\'s ticket.', () => ' It could not be linked to the chat: link it with link_ticket.');
		}
		return { text: `Created ${created.label} in ${tracker} (${container.name}), ${created.status.name}: ${created.url}${linkedNote}` };
	}

	private async listTickets(args: Record<string, unknown>, sessionId: string | undefined): Promise<IVoltHostToolResult> {
		const linked = sessionId ? this.tickets.ticketOf(sessionId)?.ref : undefined;
		const wanted = typeof args.tracker === 'string' ? args.tracker.trim().toLowerCase() : undefined;
		const connection = this.trackers.connections.find(item => wanted ? item.provider === wanted : linked ? item.provider === linked.provider : true);
		if (!connection) {
			return { error: wanted ? `${wanted} is not connected (connected: ${this.trackers.connections.map(item => item.provider).join(', ') || 'none'}).` : 'No issue tracker is connected: the user connects one in Volt Settings > Integrations.' };
		}
		const pinned = this.trackers.pinned(connection.id);
		const named = typeof args.container === 'string' ? args.container.trim() : '';
		const container = named ? pinned.find(item => same(item.name, named) || (!!item.key && same(item.key, named)) || item.id === named) : undefined;
		if (named && !container) {
			return { error: `"${named}" is not one of the places the user chose to show from ${VOLT_TICKET_PROVIDER_LABELS[connection.provider]}: ${pinned.map(item => item.key ?? item.name).join(', ') || 'none chosen yet'}.` };
		}
		const mine = typeof args.mine === 'boolean' ? args.mine : !container;
		const limit = Math.max(1, Math.min(50, typeof args.limit === 'number' ? args.limit : 25));
		const list = this.trackers.query({
			connectionId: connection.id,
			...(container ? { containerId: container.id, ...(container.workspaceId ? { workspaceId: container.workspaceId } : {}) } : {}),
			...(mine ? { assignee: 'me' as const } : {}),
			...(typeof args.search === 'string' && args.search.trim() ? { search: args.search.trim() } : {}),
			limit,
		});
		try {
			await list.refresh();
			if (list.problem) {
				return { error: list.problem };
			}
			const rows = list.issues.slice(0, limit).map(issue => `- ${issue.label} [${issue.status.name}] ${issue.title}${issue.assignees.length ? ` (${issue.assignees.join(', ')})` : ''} ${issue.url}`);
			return { text: rows.length ? `${VOLT_TICKET_PROVIDER_LABELS[connection.provider]}${container ? ` \u00b7 ${container.name}` : ''}${mine ? ' \u00b7 assigned to the user' : ''}:\n${rows.join('\n')}${list.hasMore ? '\n(more exist: narrow with `search`)' : ''}` : 'No tickets match.' };
		} finally {
			list.dispose();
		}
	}

	//#endregion
}

/**
 * Starts an agent on a ticket. The work happens in the Volt project whose repository is the
 * ticket's; for trackers that are not a repository, the project remembered for the ticket's
 * team, project or board, else the only project, else the user picks (and that is remembered).
 */
export async function startAgentOnTicket(accessor: ServicesAccessor, ref: IVoltTicketRef, options?: IStartTicketChatOptions): Promise<string | undefined> {
	const instantiation = accessor.get(IInstantiationService);
	const project = await ticketProject(accessor, ref, label => localize('voltTracker.pickProjectTitle', "Start Agent on {0}", label));
	return project ? instantiation.invokeFunction(startChatOnTicket, project.root, project.displayName, ref, options) : undefined;
}

/**
 * The Volt project a ticket is worked in: the one whose repository is the ticket's; for trackers
 * that are not a repository, the one remembered for its team, project or board, else the only
 * project, else the user picks (and that is remembered). Undefined when there is none or the user
 * cancels. Without a `title` for the picker the user is never asked or told: a ticket whose project
 * is not known answers undefined, and the tracker is not read for it.
 */
export async function ticketProject(accessor: ServicesAccessor, ref: IVoltTicketRef, title: ((label: string) => string) | undefined): Promise<IVoltProjectRecord | undefined> {
	const trackers = accessor.get(IAgentTrackerService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	const pullRequests = accessor.get(IAgentPullRequestService);
	const quickInput = accessor.get(IQuickInputService);
	const storage = accessor.get(IStorageService);
	const notifications = accessor.get(INotificationService);

	const projects = sessionContext.projects.filter(project => !project.scratch && project.root.scheme === Schemas.file);
	if (!projects.length) {
		if (title) {
			notifications.info(localize('voltTracker.noProject', "Add a project to Volt first: work on a ticket happens in a project's folder."));
		}
		return undefined;
	}
	const readKnown = () => title ? trackers.issue(ref).value : trackers.knownIssue(ref);
	let project = undefined as typeof projects[number] | undefined;
	// The cheap answers first (one project, or the one remembered for this place); git only when needed.
	if (projects.length === 1) {
		project = projects[0];
	}
	const known = readKnown();
	const knownConnection = trackers.connectionFor(ref);
	const knownPlace = knownConnection && known?.container ? `${knownConnection.id}|${known.container.id}` : undefined;
	if (!project && knownPlace) {
		try {
			const saved = (JSON.parse(storage.get(CONTAINER_PROJECTS_KEY, StorageScope.PROFILE, '{}')) as Record<string, string>)[knownPlace];
			project = saved ? projects.find(candidate => candidate.root.fsPath === saved) : undefined;
		} catch {
			// Fall through to git.
		}
	}
	if (!project && (ref.provider === 'github' || ref.provider === 'gitlab') && ref.scope) {
		const repos = await Promise.all(projects.map(candidate => pullRequests.repoForFolder(candidate.root.fsPath).catch(() => undefined)));
		project = projects.find((_candidate, index) => {
			const repo = repos[index];
			return !!repo && repo.host === ref.host && same(`${repo.owner}/${repo.name}`, ref.scope!);
		});
	}
	const issue = readKnown();
	const connection = trackers.connectionFor(ref);
	const place = connection && issue?.container ? `${connection.id}|${issue.container.id}` : undefined;
	let remembered: Record<string, string> = {};
	try {
		remembered = JSON.parse(storage.get(CONTAINER_PROJECTS_KEY, StorageScope.PROFILE, '{}')) as Record<string, string>;
	} catch {
		// Start over.
	}
	if (!project && place && remembered[place]) {
		project = projects.find(candidate => candidate.root.fsPath === remembered[place]);
	}
	if (!project && projects.length === 1) {
		project = projects[0];
	}
	if (!project && title) {
		interface IProjectPick extends IQuickPickItem { readonly index: number }
		const active = sessionContext.activeProject;
		const picks = projects.map((candidate, index): IProjectPick => ({ index, label: candidate.displayName, description: candidate.root.fsPath }))
			.sort((a, b) => Number(projects[b.index].id === active?.id) - Number(projects[a.index].id === active?.id));
		const picked = await quickInput.pick(picks, {
			title: title(issue?.label ?? ref.id),
			placeHolder: issue?.container
				? localize('voltTracker.pickProjectFor', "Which project is {0} worked on in? Volt remembers it.", issue.container.name)
				: localize('voltTracker.pickProject', "Which project does the agent work in?"),
			matchOnDescription: true,
		});
		if (!picked) {
			return undefined;
		}
		project = projects[picked.index];
		if (place) {
			storage.store(CONTAINER_PROJECTS_KEY, JSON.stringify({ ...remembered, [place]: project.root.fsPath }), StorageScope.PROFILE, StorageTarget.USER);
		}
	}
	return project;
}

CommandsRegistry.registerCommand(START_TICKET_AGENT_COMMAND_ID, (accessor, target: { readonly ref: IVoltTicketRef; readonly draft?: boolean; readonly background?: boolean; readonly summary?: { readonly label: string; readonly title: string } }) =>
	isTicketRef(target?.ref) ? accessor.get(IInstantiationService).invokeFunction(startAgentOnTicket, target.ref, { draft: target.draft === true, background: target.background === true, summary: target.summary }) : undefined, 'internal');

/**
 * Makes a branch for a ticket and checks it out in its project's repository. It asks for the name in
 * the same input as Source Control's Create Branch (the git extension's `git.branch` takes no name to
 * suggest), filled with the ticket's branch name, the part after the prefix selected. Uncommitted
 * changes would come along to the new branch: the user is told and decides, nothing is stashed or
 * discarded.
 */
CommandsRegistry.registerCommand(CREATE_TICKET_BRANCH_COMMAND_ID, async (accessor, target: { readonly ref: IVoltTicketRef; readonly root?: URI }): Promise<string | undefined> => {
	if (!isTicketRef(target?.ref)) {
		return undefined;
	}
	const ref = target.ref;
	const trackers = accessor.get(IAgentTrackerService);
	const tickets = accessor.get(IAgentTicketService);
	const pullRequests = accessor.get(IAgentPullRequestService);
	const git = accessor.get(IVoltGitService);
	const configuration = accessor.get(IConfigurationService);
	const dialogs = accessor.get(IDialogService);
	const notifications = accessor.get(INotificationService);
	const quickInput = accessor.get(IQuickInputService);
	// The ticket's own project (its repository, or the one remembered for its board), not whichever is active.
	const root = target.root ? URI.revive(target.root) : (await ticketProject(accessor, ref, label => localize('voltTracker.branchPickProject', "Create Branch for {0}", label)))?.root;
	if (!root) {
		return undefined;
	}
	try {
		const issue = trackers.connectionFor(ref) ? await trackers.readIssue(ref) : await tickets.read(ref);
		const template = configuration.getValue<string>(TRACKER_BRANCH_TEMPLATE_SETTING) || DEFAULT_TICKET_BRANCH_TEMPLATE;
		const prefix = readBranchPrefix(configuration.getValue(AGENT_BRANCH_PREFIX_SETTING));
		const suggested = ticketBranchFromTemplate(template, issue, prefix);
		const existing = new Set((await git.listBranches({ repoRoot: root.fsPath }).catch(() => undefined))?.local ?? []);
		const name = await askBranchName(quickInput, suggested, prefix, existing);
		if (!name) {
			return undefined;
		}
		const status = await pullRequests.api.gitStatus(root.fsPath);
		const dirty = status ? (status as { readonly files?: readonly unknown[] }).files?.length ?? 0 : 0;
		if (dirty) {
			const { confirmed } = await dialogs.confirm({
				type: 'question',
				message: localize('voltTracker.branchDirty', "Create {0} with your uncommitted changes?", name),
				detail: localize('voltTracker.branchDirtyDetail', "{0} changed files are not committed. They stay in your working tree and come along to the new branch. Nothing is stashed or discarded.", dirty),
				primaryButton: localize('voltTracker.branchCreate', "Create Branch"),
			});
			if (!confirmed) {
				return undefined;
			}
		}
		await pullRequests.api.checkoutNewBranch({ folder: root.fsPath, name });
		notifications.info(localize('voltTracker.branchMade', "Checked out {0} for {1}.", name, issue.label));
		return name;
	} catch (err) {
		notifications.error(localize('voltTracker.branchFailed', "The branch was not made: {0}", err instanceof Error ? voltTicketErrorMessage(err) : String(err)));
		return undefined;
	}
}, 'internal');

/** What git would make of a typed name: spaces become dashes, as Source Control's Create Branch does by default. */
function cleanBranchName(name: string): string {
	return name.trim().replace(/\s+/g, '-');
}

/** Why git would refuse a branch name (`git check-ref-format --branch`), or undefined when it is fine. */
function branchNameProblem(name: string): string | undefined {
	if (!name) {
		return localize('voltTracker.branchNameEmpty', "Type a branch name");
	}
	if (/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock$|\/\.|^@$/.test(name)) {
		return localize('voltTracker.branchNameInvalid', "\"{0}\" is not a valid branch name", name);
	}
	return undefined;
}

/** The branch name, asked in the input Source Control's Create Branch shows. Undefined when cancelled. */
function askBranchName(quickInput: IQuickInputService, suggested: string, prefix: string, existing: ReadonlySet<string>): Promise<string | undefined> {
	const store = new DisposableStore();
	const input = store.add(quickInput.createInputBox());
	input.placeholder = localize('voltTracker.branchNamePlaceholder', "Branch name");
	input.prompt = localize('voltTracker.branchNamePrompt', "Please provide a new branch name");
	input.value = suggested;
	input.valueSelection = prefix && suggested.startsWith(prefix) ? [prefix.length, suggested.length] : [0, suggested.length];
	input.ignoreFocusOut = true;
	const validate = (value: string) => {
		const name = cleanBranchName(value);
		const problem = existing.has(name) ? localize('voltTracker.branchExists', "Branch \"{0}\" already exists", name) : branchNameProblem(name);
		if (problem) {
			input.validationMessage = problem;
			input.severity = Severity.Error;
		} else if (name !== value) {
			input.validationMessage = localize('voltTracker.branchWillBe', "The new branch will be \"{0}\"", name);
			input.severity = Severity.Info;
		} else {
			input.validationMessage = undefined;
			input.severity = Severity.Ignore;
		}
		return !problem;
	};
	validate(input.value);
	return new Promise<string | undefined>(resolve => {
		store.add(input.onDidChangeValue(validate));
		store.add(input.onDidAccept(() => {
			if (validate(input.value)) {
				resolve(cleanBranchName(input.value));
				input.hide();
			}
		}));
		store.add(input.onDidHide(() => {
			resolve(undefined);
			store.dispose();
		}));
		input.show();
	});
}

export { ticketKey };
