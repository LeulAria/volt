/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout, RunOnceScheduler } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import {
	ITicketRefContext, IVoltTicket, IVoltTicketCredential, IVoltTicketRef, IVoltTicketService, IVoltTicketSummary, parseTicketRef, ticketBranchName,
	ticketContextBlock, ticketKey, ticketLabel, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorMessage,
} from '../../../../../platform/voltTickets/common/voltTickets.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { setWorkspaceTicketSource } from '../../../../services/voltRuntime/common/harness/workspaceContext.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolCall, IVoltHostToolInfo, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { parseThreadOrigins, withThreadOrigin } from '../../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { threadLink } from '../../../../services/voltRuntime/common/orchestration/agentThreadTools.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { AGENT_BRANCH_PREFIX_SETTING, readBranchPrefix } from '../../common/agentGitSettings.js';
import { AgentTicketLinkSource, IAgentTicketLink, ILinkedChat, linkedChats, parseTicketLinks, sameTicketSnapshot, serializeTicketLinks, ticketStateWord, toTicketSnapshot } from '../../common/agentTickets.js';
import { parseTicketLogInput, TICKET_LOG_KINDS, ticketLogDigest } from '../../common/agentTicketContext.js';
import { onDidChangeShownAgentChat, shownAgentChat } from '../editor/agentShownChat.js';
import { addChatGroup, AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, chatGroupOf, IAgentHomeChatGroup, moveChatToGroup, renameChatGroup, reviveChatGroups } from '../home/agentHomeChatGroups.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IAgentTicketLogService } from './agentTicketLog.js';
import { IAgentTrackerService } from './agentTrackers.js';
import { IVoltTrackerIssueDetail } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { trackerIssueNotes } from '../../common/agentTrackerRules.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';

export const IAgentTicketService = createDecorator<IAgentTicketService>('agentTicketService');

/** Who started which chat: written by thread_launch (agentThreadToolService) and by Spin Off. */
const THREAD_ORIGINS_KEY = 'volt.agent.threadOrigins';
/** Where an earlier Volt kept tracker credentials in the window. Read once, handed to the service, then deleted. */
const CREDENTIALS_KEY = 'volt.tickets.credentials';
/** Set once the chats linked before ticket groups existed were put in them. */
const TICKET_GROUPS_SYNCED_KEY = 'volt.tickets.groupsSynced';
const TICKET_GROUP_PREFIX = 'ticket:';

function ticketGroupId(key: string): string {
	return `${TICKET_GROUP_PREFIX}${key}`;
}

function isTicketGroupId(id: string): boolean {
	return id.startsWith(TICKET_GROUP_PREFIX);
}

function ticketGroupName(link: IAgentTicketLink): string {
	return link.snapshot ? `${link.snapshot.label} ${link.snapshot.title}` : ticketLabel(link.ref);
}

/** A ticket shown again after this long is read again. */
const REVALIDATE_MS = 60_000;

export interface IAgentTicketService {
	readonly _serviceBrand: undefined;
	/** The chats whose ticket, or whose linked chats, changed. */
	readonly onDidChange: Event<readonly string[]>;
	/** A tracker was connected or disconnected. */
	readonly onDidChangeCredentials: Event<void>;
	readonly whenReady: Promise<void>;
	ticketOf(sessionId: string): IAgentTicketLink | undefined;
	/** The chats working on a ticket. */
	sessionsFor(key: string): string[];
	/** Reads what was typed for a ticket (URL, `#12`, `ENG-12`) for a chat; undefined when it names none. */
	parse(text: string, sessionId: string | undefined): Promise<IVoltTicketRef | undefined>;
	/** Links the ticket to the chat (replacing its ticket) and reads it. Throws when it cannot be read. */
	link(sessionId: string, ref: IVoltTicketRef, source: AgentTicketLinkSource, from?: string): Promise<IAgentTicketLink>;
	unlink(sessionId: string): boolean;
	/** Reads the chat's ticket again when the last read is older than `maxAgeMs`. */
	refresh(sessionId: string, maxAgeMs?: number): Promise<void>;
	/** The whole ticket: description and newest comments. */
	read(ref: IVoltTicketRef): Promise<IVoltTicket>;
	/** Tickets to pick from for a chat: its repository's open issues and what is assigned to the user elsewhere. */
	suggestions(sessionId: string | undefined): Promise<{ readonly tickets: IVoltTicketSummary[]; readonly problems: string[] }>;
	/**
	 * The open tickets of every project: its repository's issues. A second call within a minute
	 * answers from the first unless `force`.
	 */
	projectTickets(force?: boolean): Promise<readonly IProjectTickets[]>;
	/** What {@link projectTickets} last answered, at once. */
	readonly knownProjectTickets: readonly IProjectTickets[];
	/** A tracker is connected, or a project's repository answered with its issues. */
	hasTracker(): boolean;
	/** The chats tied to this one: started from it, the one it came from, and the others on its ticket. */
	linkedChats(sessionId: string): ILinkedChat[];
	/** Records that `childId` was started from `parentId`; it takes over the parent's ticket. */
	recordSpinOff(parentId: string, childId: string): Promise<void>;
	/**
	 * What a chat started from another brings along, said with its first message (and dropped once
	 * that turn ends). Setting it again replaces it.
	 */
	setHandoff(sessionId: string, text: string): void;
	/** The branch name work on the chat's ticket would get. */
	branchNameFor(sessionId: string): string | undefined;
}

/** One project's open tickets. */
export interface IProjectTickets {
	readonly projectId: string;
	readonly projectName: string;
	readonly root: URI;
	readonly tickets: readonly IVoltTicketSummary[];
	/** Why they could not be read. */
	readonly problem?: string;
	/** A tracker's own list (what is assigned to the user in Linear, Jira or Trello): its name. Chats start in the project above. */
	readonly source?: string;
}

const LINK_TOOL = 'link_ticket';
const UNLINK_TOOL = 'unlink_ticket';
const READ_TOOL = 'read_ticket';
const LOG_TOOL = 'log_ticket';

const THREAD_ARG = { type: 'string', description: 'Another chat to act for (one you launched or manage, from thread_list). Omit for this chat.' };

export const TICKET_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: LINK_TOOL,
		title: 'Linked ticket',
		group: 'pullRequests',
		description: 'Link the ticket this Volt chat works on (a GitHub issue, a Linear or Jira issue, a Trello card), so it shows beside the chat and every chat on the same ticket is listed together. Call it when the user names the ticket the work is for, or when you start work from one. Returns the ticket: its description and newest comments. A chat has one ticket; linking another replaces it. Chats you start with thread_launch get this chat\'s ticket on their own.',
		inputSchema: {
			type: 'object',
			properties: {
				ticket: { type: 'string', description: 'The ticket\'s URL, or `owner/repo#12`, `#12` (this chat\'s repository), or a key like `ENG-12` (a tracker the user connected).' },
				thread_id: THREAD_ARG,
			},
			required: ['ticket'],
		},
	},
	{
		name: UNLINK_TOOL,
		title: 'Unlinked ticket',
		group: 'pullRequests',
		description: 'Remove the ticket from this Volt chat (or thread_id). The ticket itself is not changed.',
		inputSchema: { type: 'object', properties: { thread_id: THREAD_ARG } },
	},
	{
		name: READ_TOOL,
		title: 'Read ticket',
		group: 'pullRequests',
		description: 'Read a ticket from its tracker, fresh: state, description, newest comments, the Volt chats working on it, and what their agents recorded with log_ticket. Without `ticket` it reads the ticket linked to this chat (or thread_id). Reading does not link.',
		inputSchema: {
			type: 'object',
			properties: {
				ticket: { type: 'string', description: 'A ticket URL or reference (see link_ticket). Default: this chat\'s ticket.' },
				thread_id: THREAD_ARG,
			},
		},
	},
	{
		name: LOG_TOOL,
		title: 'Logged to ticket',
		group: 'pullRequests',
		description: 'Record a major decision, finding, blocker, finished step or hand-off on the ticket this chat works on. One line each, when it happens; not a running diary, and skip trivia. Later agents (read_ticket) and the user (the ticket\'s Context) read it. It is Volt\'s own log: nothing is written to the tracker.',
		inputSchema: {
			type: 'object',
			properties: {
				kind: { type: 'string', enum: [...TICKET_LOG_KINDS], description: 'Default: decision.' },
				title: { type: 'string', description: 'One line: what was decided, found or done.' },
				detail: { type: 'string', description: 'Why, and what was weighed: a few sentences at most.' },
				files: { type: 'array', items: { type: 'string' }, description: 'Files it is about, relative to the project.' },
				ticket: { type: 'string', description: 'A ticket URL or reference (see link_ticket). Default: this chat\'s ticket.' },
			},
			required: ['title'],
		},
	},
];

export class AgentTicketService extends Disposable implements IAgentTicketService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<readonly string[]>());
	readonly onDidChange = this._onDidChange.event;
	readonly onDidChangeCredentials: Event<void>;

	readonly whenReady: Promise<void>;

	private links = new Map<string, IAgentTicketLink>();
	private readonly storeFile: URI;
	/** Chats this window changed since its last save: its copy of them wins over the file. */
	private readonly dirty = new Set<string>();
	/** Chats a save is writing now: a reload mid-save must not read them back from the old file. */
	private readonly saving = new Set<string>();
	private readonly saveScheduler = this._register(new RunOnceScheduler(() => void this.save(), 400));
	private readonly reloadScheduler = this._register(new RunOnceScheduler(() => void this.reloadFromDisk(), 150));
	private readonly reading = new Map<string, Promise<void>>();
	/** Launch records already looked at, so a chat that dropped its inherited ticket keeps it dropped. */
	private readonly seenOrigins = new Set<string>();
	/** Hand-offs waiting for a chat's first message; `heard` once a turn's lead has taken it. */
	private readonly handoffs = new Map<string, { text: string; heard: boolean }>();

	constructor(
		@IVoltTicketService private readonly api: IVoltTicketService,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IStorageService private readonly storageService: IStorageService,
		@ISecretStorageService private readonly secretStorage: ISecretStorageService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketLogService private readonly ticketLog: IAgentTicketLogService,
	) {
		super();
		this.onDidChangeCredentials = this.trackers.onDidChangeConnections;
		this.storeFile = joinPath(environmentService.userRoamingDataHome, 'voltTickets', 'links.json');
		this.whenReady = Promise.all([this.load(), this.adoptStoredCredentials(), this.trackers.whenReady]).then(() => {
			for (const origin of this.origins()) {
				this.seenOrigins.add(origin.id);
			}
		});
		// Other windows link tickets too.
		this._register(this.fileService.watch(this.storeFile));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.contains(this.storeFile)) {
				this.reloadScheduler.schedule();
			}
		}));
		this._register(hostTools.registerToolProvider({
			tools: TICKET_TOOLS,
			invoke: (name, args, call) => this.invokeTool(name, args, call),
		}));
		// A chat an agent started (thread_launch) works on its starter's ticket.
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, THREAD_ORIGINS_KEY, this._store)(() => void this.inheritFromOrigins()));
		this._register(onDidChangeShownAgentChat(() => {
			const shown = shownAgentChat();
			if (shown) {
				void this.refresh(shown);
			}
		}));
		this._register(this.history.onDidChange(() => this.dropDeletedChats()));
		this._register(lifecycleService.onWillShutdown(e => {
			if (this.saveScheduler.isScheduled()) {
				this.saveScheduler.cancel();
				e.join(this.save(), { id: 'voltTickets', label: localize('voltTicket.saving', "Saving linked tickets") });
			}
		}));
		// Each turn's workspace lines name the chat's ticket (see workspaceContext.ts).
		setWorkspaceTicketSource((sessionId, forTurn) => {
			const handoff = this.handoffs.get(sessionId);
			if (handoff && forTurn) {
				handoff.heard = true;
			}
			const link = this.links.get(sessionId);
			const ticket = link?.snapshot;
			return {
				...(link && ticket ? {
					ticket: {
						label: ticket.label,
						tracker: VOLT_TICKET_PROVIDER_LABELS[ticket.ref.provider],
						title: ticket.title,
						state: ticket.stateName,
						url: ticket.url,
						...(ticket.excerpt ? { excerpt: ticket.excerpt } : {}),
						chats: this.sessionsFor(link.key).length - 1,
					},
				} : {}),
				...(handoff ? { handoff: handoff.text } : {}),
			};
		});
		// A hand-off is said once: dropped when the turn that heard it ends.
		this._register(this.history.onDidChange(() => {
			for (const [id, handoff] of this.handoffs) {
				const meta = this.history.get(id);
				if (handoff.heard && meta && meta.status !== 'running' && meta.turnCount > 0) {
					this.handoffs.delete(id);
				}
			}
		}));
		// Fleet opens on Tickets when a tracker answers: read them once soon after start.
		void this.whenReady.then(() => this._register(disposableTimeout(() => void this.projectTickets().catch(() => undefined), 4_000)));
		// Chats linked before ticket groups existed join their ticket's group once.
		void this.whenReady.then(() => this.groupExistingLinks());
		this._register({ dispose: () => setWorkspaceTicketSource(undefined) });
	}

	//#region Links

	ticketOf(sessionId: string): IAgentTicketLink | undefined {
		return this.links.get(sessionId);
	}

	sessionsFor(key: string): string[] {
		return [...this.links].filter(([, link]) => link.key === key).map(([id]) => id);
	}

	async parse(text: string, sessionId: string | undefined): Promise<IVoltTicketRef | undefined> {
		return parseTicketRef(text, await this.refContext(sessionId));
	}

	private async refContext(sessionId: string | undefined): Promise<ITicketRefContext> {
		const repo = sessionId ? await this.pullRequests.repoFor(sessionId).catch(() => undefined) : undefined;
		const keyProviders = this.trackers.connections.flatMap((connection): NonNullable<ITicketRefContext['keyProviders']>[number][] =>
			connection.provider === 'linear' ? [{ provider: 'linear' }] : connection.provider === 'jira' ? [{ provider: 'jira', host: connection.host }] : []);
		return {
			...(repo && (repo.provider === 'github' || repo.provider === 'gitlab') ? { repo: { host: repo.host, owner: repo.owner, name: repo.name, provider: repo.provider } } : {}),
			keyProviders,
		};
	}

	async link(sessionId: string, ref: IVoltTicketRef, source: AgentTicketLinkSource, from?: string): Promise<IAgentTicketLink> {
		await this.whenReady;
		const ticket = await this.read(ref);
		const before = this.links.get(sessionId);
		const link: IAgentTicketLink = {
			key: ticket.key,
			ref: ticket.ref,
			linkedAt: before?.key === ticket.key ? before.linkedAt : Date.now(),
			source: before?.key === ticket.key ? before.source : source,
			...(from ? { from } : {}),
			snapshot: toTicketSnapshot(ticket),
			readAt: Date.now(),
		};
		this.set(sessionId, link, before?.key);
		return link;
	}

	unlink(sessionId: string): boolean {
		const before = this.links.get(sessionId);
		if (!before) {
			return false;
		}
		this.set(sessionId, undefined, before.key);
		return true;
	}

	/** Stores a chat's link and tells every chat whose list of linked chats it changes. */
	private set(sessionId: string, link: IAgentTicketLink | undefined, previousKey?: string): void {
		const touched = new Set<string>([sessionId]);
		for (const key of [previousKey, link?.key]) {
			if (key) {
				this.sessionsFor(key).forEach(id => touched.add(id));
			}
		}
		if (link) {
			this.links.set(sessionId, link);
		} else {
			this.links.delete(sessionId);
		}
		this.dirty.add(sessionId);
		this.saveScheduler.schedule();
		this.syncTicketGroup(sessionId);
		this._onDidChange.fire([...touched]);
	}

	read(ref: IVoltTicketRef): Promise<IVoltTicket> {
		return this.api.read({ ref });
	}

	refresh(sessionId: string, maxAgeMs = REVALIDATE_MS): Promise<void> {
		const link = this.links.get(sessionId);
		if (!link || (link.readAt && Date.now() - link.readAt < maxAgeMs)) {
			return Promise.resolve();
		}
		// Every chat on the ticket shares one read.
		let reading = this.reading.get(link.key);
		if (!reading) {
			reading = this.readInto(link).finally(() => this.reading.delete(link.key));
			this.reading.set(link.key, reading);
		}
		return reading;
	}

	private async readInto(asked: IAgentTicketLink): Promise<void> {
		let snapshot = asked.snapshot;
		let problem: string | undefined;
		try {
			snapshot = toTicketSnapshot(await this.read(asked.ref));
		} catch (err) {
			problem = voltTicketErrorMessage(err);
		}
		const changed: string[] = [];
		const readAt = Date.now();
		for (const id of this.sessionsFor(asked.key)) {
			const link = this.links.get(id)!;
			const { problem: _before, ...rest } = link;
			this.links.set(id, { ...rest, ...(snapshot ? { snapshot } : {}), readAt, ...(problem ? { problem } : {}) });
			if (!sameTicketSnapshot(link.snapshot, snapshot) || link.problem !== problem) {
				changed.push(id);
				this.dirty.add(id);
			}
		}
		if (changed.length) {
			this.saveScheduler.schedule();
			this.syncTicketGroup(changed[0]);
			this._onDidChange.fire(changed);
		}
	}

	async suggestions(sessionId: string | undefined): Promise<{ readonly tickets: IVoltTicketSummary[]; readonly problems: string[] }> {
		await this.whenReady;
		const context = await this.refContext(sessionId);
		const asks: Promise<IVoltTicketSummary[]>[] = [];
		if (context.repo) {
			asks.push(this.api.list({ provider: context.repo.provider ?? 'github', host: context.repo.host, scope: `${context.repo.owner}/${context.repo.name}` }));
		}
		for (const connection of this.trackers.connections) {
			if (connection.provider !== 'github' && connection.provider !== 'gitlab') {
				asks.push(this.api.list({ provider: connection.provider, host: connection.host }));
			}
		}
		const tickets: IVoltTicketSummary[] = [];
		const problems: string[] = [];
		for (const answer of await Promise.allSettled(asks)) {
			if (answer.status === 'fulfilled') {
				tickets.push(...answer.value);
			} else {
				problems.push(voltTicketErrorMessage(answer.reason));
			}
		}
		return { tickets, problems };
	}

	knownProjectTickets: readonly IProjectTickets[] = [];
	private projectRead: { readonly at: number; readonly answer: Promise<readonly IProjectTickets[]> } | undefined;

	hasTracker(): boolean {
		return this.trackers.connections.length > 0 || this.knownProjectTickets.some(project => !project.problem);
	}

	projectTickets(force = false): Promise<readonly IProjectTickets[]> {
		if (!force && this.projectRead && Date.now() - this.projectRead.at < REVALIDATE_MS) {
			return this.projectRead.answer;
		}
		const answer = this.readProjectTickets().then(read => this.knownProjectTickets = read);
		this.projectRead = { at: Date.now(), answer };
		return answer;
	}

	private async readProjectTickets(): Promise<IProjectTickets[]> {
		await this.whenReady;
		const projects = this.sessionContext.projects.filter(project => !project.scratch && project.root.scheme === Schemas.file);
		const read = await Promise.all(projects.map(async (project): Promise<IProjectTickets | undefined> => {
			const base = { projectId: project.id, projectName: project.displayName, root: project.root };
			const repo = await this.pullRequests.repoForFolder(project.root.fsPath).catch(() => undefined);
			if (!repo || (repo.provider !== 'github' && repo.provider !== 'gitlab')) {
				return undefined;
			}
			try {
				return { ...base, tickets: await this.api.list({ provider: repo.provider, host: repo.host, scope: `${repo.owner}/${repo.name}` }) };
			} catch (err) {
				return { ...base, tickets: [], problem: voltTicketErrorMessage(err) };
			}
		}));
		// What is assigned to the user in the other trackers; a chat on one starts in the project in use.
		const home = this.sessionContext.activeProject && !this.sessionContext.activeProject.scratch ? this.sessionContext.activeProject : projects[0];
		if (home) {
			for (const connection of this.trackers.connections) {
				// A repository's issues are listed with its project above.
				if (connection.provider === 'github' || connection.provider === 'gitlab') {
					continue;
				}
				const source = VOLT_TICKET_PROVIDER_LABELS[connection.provider];
				const base = { projectId: home.id, projectName: home.displayName, root: home.root, source };
				try {
					read.push({ ...base, tickets: await this.api.list({ provider: connection.provider, host: connection.host }) });
				} catch (err) {
					read.push({ ...base, tickets: [], problem: voltTicketErrorMessage(err) });
				}
			}
		}
		// Two projects on one repository (a clone and its worktree) list its issues once.
		const seen = new Set<string>();
		return read.filter((item): item is IProjectTickets => !!item).map(item => ({ ...item, tickets: item.tickets.filter(ticket => !seen.has(ticket.key) && !!seen.add(ticket.key)) }))
			.filter(item => item.tickets.length || item.problem);
	}

	branchNameFor(sessionId: string): string | undefined {
		const ticket = this.links.get(sessionId)?.snapshot;
		return ticket ? ticketBranchName(ticket, readBranchPrefix(this.configurationService.getValue(AGENT_BRANCH_PREFIX_SETTING))) : undefined;
	}

	//#endregion

	//#region Linked chats

	private origins() {
		return parseThreadOrigins(this.storageService.get(THREAD_ORIGINS_KEY, StorageScope.APPLICATION));
	}

	private exists(id: string): boolean {
		return !!this.history.get(id) || this.history.has(id) || !!this.orchestrator.getThread(id);
	}

	linkedChats(sessionId: string): ILinkedChat[] {
		return linkedChats(sessionId, this.links, this.origins(), id => this.exists(id));
	}

	setHandoff(sessionId: string, text: string): void {
		const before = this.handoffs.get(sessionId);
		// Once a turn took it, a later read (the ticket arriving late) does not reopen it.
		if (!before?.heard) {
			this.handoffs.set(sessionId, { text, heard: false });
		}
	}

	//#region Ticket groups in the agent list

	/**
	 * Keeps the agent list's groups in step with the links: the chats on a ticket share a group
	 * named after it ("#21 Pin the header"), made when the first chat links it and dropped when
	 * the last leaves. A group the user made wins: a chat in one stays there.
	 */
	private syncTicketGroup(sessionId: string): void {
		let groups: IAgentHomeChatGroup[];
		try {
			groups = reviveChatGroups(JSON.parse(this.storageService.get(AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, StorageScope.PROFILE) ?? '[]'));
		} catch {
			groups = [];
		}
		const before = JSON.stringify(groups);
		const current = chatGroupOf(groups, sessionId);
		if (current && !isTicketGroupId(current.id)) {
			return;
		}
		const link = this.links.get(sessionId);
		if (link) {
			const id = ticketGroupId(link.key);
			const name = ticketGroupName(link);
			if (!groups.some(group => group.id === id)) {
				groups = addChatGroup(groups, id, name);
			} else if (link.snapshot) {
				groups = renameChatGroup(groups, id, name);
			}
			if (current?.id !== id && groups.some(group => group.id === id)) {
				groups = moveChatToGroup(groups, sessionId, id);
			}
		} else if (current) {
			groups = moveChatToGroup(groups, sessionId, undefined);
		}
		groups = groups.filter(group => !isTicketGroupId(group.id) || group.chats.length > 0);
		if (JSON.stringify(groups) !== before) {
			this.storageService.store(AGENT_HOME_CHAT_GROUPS_STORAGE_KEY, JSON.stringify(groups), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	private groupExistingLinks(): void {
		if (this.storageService.getBoolean(TICKET_GROUPS_SYNCED_KEY, StorageScope.PROFILE, false)) {
			return;
		}
		for (const id of this.links.keys()) {
			if (this.exists(id)) {
				this.syncTicketGroup(id);
			}
		}
		this.storageService.store(TICKET_GROUPS_SYNCED_KEY, true, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	//#endregion

	async recordSpinOff(parentId: string, childId: string): Promise<void> {
		this.seenOrigins.add(childId);
		const origins = withThreadOrigin(this.origins(), { id: childId, by: parentId, context: [parentId], at: Date.now() });
		this.storageService.store(THREAD_ORIGINS_KEY, JSON.stringify(origins), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this.inherit(parentId, childId);
		this._onDidChange.fire([parentId, childId]);
	}

	private inherit(parentId: string, childId: string): void {
		const parent = this.links.get(parentId);
		if (parent && !this.links.has(childId)) {
			const { from: _from, ...rest } = parent;
			this.set(childId, { ...rest, linkedAt: Date.now(), source: 'inherited', from: parentId });
		}
	}

	private async inheritFromOrigins(): Promise<void> {
		await this.whenReady;
		const touched = new Set<string>();
		for (const origin of this.origins()) {
			if (this.seenOrigins.has(origin.id)) {
				continue;
			}
			this.seenOrigins.add(origin.id);
			if (origin.by) {
				this.inherit(origin.by, origin.id);
				touched.add(origin.by).add(origin.id);
			}
		}
		if (touched.size) {
			this._onDidChange.fire([...touched]);
		}
	}

	private dropDeletedChats(): void {
		if (!this.loaded) {
			return;
		}
		for (const id of [...this.links.keys()]) {
			if (!this.exists(id)) {
				this.set(id, undefined, this.links.get(id)?.key);
			}
		}
	}

	//#endregion

	//#region Store

	private loaded = false;

	private async load(): Promise<void> {
		try {
			this.links = parseTicketLinks((await this.fileService.readFile(this.storeFile)).value.toString());
		} catch {
			// No links yet.
		}
		await this.history.whenReady.catch(() => undefined);
		this.loaded = true;
	}

	private async reloadFromDisk(): Promise<void> {
		let stored: Map<string, IAgentTicketLink>;
		try {
			stored = parseTicketLinks((await this.fileService.readFile(this.storeFile)).value.toString());
		} catch {
			return;
		}
		const changed: string[] = [];
		for (const id of new Set([...stored.keys(), ...this.links.keys()])) {
			if (this.dirty.has(id) || this.saving.has(id)) {
				continue;
			}
			const theirs = stored.get(id);
			if (JSON.stringify(theirs) !== JSON.stringify(this.links.get(id))) {
				changed.push(id);
				if (theirs) {
					this.links.set(id, theirs);
				} else {
					this.links.delete(id);
				}
			}
		}
		if (changed.length) {
			this._onDidChange.fire(changed);
		}
	}

	private async save(): Promise<void> {
		const writing = new Set(this.dirty);
		for (const id of writing) {
			this.saving.add(id);
		}
		try {
			await this.writeStore();
		} finally {
			for (const id of writing) {
				this.saving.delete(id);
			}
		}
	}

	private async writeStore(): Promise<void> {
		try {
			// Another window's links stay: only the chats this window changed are written over them.
			let merged = new Map<string, IAgentTicketLink>();
			try {
				merged = parseTicketLinks((await this.fileService.readFile(this.storeFile)).value.toString());
			} catch {
				// First save.
			}
			for (const id of this.dirty) {
				const link = this.links.get(id);
				if (link) {
					merged.set(id, link);
				} else {
					merged.delete(id);
				}
			}
			this.dirty.clear();
			await this.fileService.writeFile(this.storeFile, VSBuffer.fromString(serializeTicketLinks(merged)));
		} catch (err) {
			this.logService.warn('[volt-tickets] could not save the ticket links', err);
		}
	}

	//#endregion

	//#region Credentials an earlier Volt kept in the window

	/**
	 * Tokens belong to the process that talks to the trackers, not to the window. What an earlier
	 * Volt stored here is handed over once and then forgotten.
	 */
	private async adoptStoredCredentials(): Promise<void> {
		try {
			const raw = await this.secretStorage.get(CREDENTIALS_KEY);
			if (!raw) {
				return;
			}
			const parsed = JSON.parse(raw) as unknown;
			const credentials = Array.isArray(parsed)
				? parsed.filter((item): item is IVoltTicketCredential => !!item && typeof item.provider === 'string' && typeof item.token === 'string')
				: [];
			if (credentials.length) {
				await this.api.adoptCredentials(credentials);
			}
			await this.secretStorage.delete(CREDENTIALS_KEY);
		} catch (err) {
			this.logService.warn('[volt-tickets] could not hand the stored tracker logins to the tracker service');
		}
	}

	//#endregion

	//#region Agent tools

	private async invokeTool(name: string, input: unknown, call?: IVoltHostToolCall): Promise<IVoltHostToolResult> {
		const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
		const sessionId = typeof args.thread_id === 'string' && args.thread_id.trim() ? args.thread_id.trim() : call?.sessionId;
		const asked = typeof args.ticket === 'string' ? args.ticket.trim() : '';
		try {
			await this.whenReady;
			if (name === LOG_TOOL) {
				return await this.logToTicket(input, call?.sessionId);
			}
			if (name === UNLINK_TOOL) {
				if (!sessionId) {
					return { error: 'This call is not tied to a chat. Pass thread_id.' };
				}
				return { text: this.unlink(sessionId) ? 'Unlinked the ticket from the chat.' : 'The chat has no ticket.' };
			}
			let ref: IVoltTicketRef | undefined;
			if (asked) {
				ref = await this.parse(asked, sessionId);
				if (!ref) {
					return { error: this.notATicket(asked) };
				}
			} else if (name === READ_TOOL && sessionId) {
				ref = this.links.get(sessionId)?.ref;
				if (!ref) {
					return { text: 'This chat has no ticket. link_ticket links one; read_ticket {ticket} reads one without linking.' };
				}
			}
			if (!ref) {
				return { error: 'Pass `ticket`.' };
			}
			if (name === LINK_TOOL) {
				if (!sessionId) {
					return { error: 'This call is not tied to a chat. Pass thread_id.' };
				}
				await this.link(sessionId, ref, 'agent');
			}
			const ticket = await this.read(ref);
			const others = this.sessionsFor(ticket.key).filter(id => id !== sessionId);
			const notes = [
				// What the tracker says beyond the text: status, priority, sprint or epic, linked pull requests.
				...('status' in ticket && 'groupings' in ticket ? trackerIssueNotes(ticket as IVoltTrackerIssueDetail) : []),
				others.length
					? `Volt chats on this ticket: ${others.map(id => threadLink(id, this.titleOf(id))).join(', ')} (thread_read / thread_inspect show what each did).`
					: 'No other Volt chat works on this ticket.',
			];
			let recorded: string | undefined;
			if (name === READ_TOOL) {
				await this.ticketLog.whenReady;
				recorded = ticketLogDigest(this.ticketLog.entries(ticket.key, this.sessionsFor(ticket.key)), id => this.titleOf(id));
			}
			return { text: `${name === LINK_TOOL ? `Linked ${ticket.label} to the chat.\n\n` : ''}${ticketContextBlock(ticket, { notes })}${recorded ? `\n\n${recorded}` : ''}` };
		} catch (err) {
			return { error: voltTicketErrorMessage(err) };
		}
	}

	/** log_ticket: one line in Volt's own log of the ticket. The tracker is neither read nor changed. */
	private async logToTicket(input: unknown, chatId: string | undefined): Promise<IVoltHostToolResult> {
		const entry = parseTicketLogInput(input);
		if (typeof entry === 'string') {
			return { error: entry };
		}
		if (!chatId) {
			return { error: 'This call is not tied to a chat, so there is no one to record it for.' };
		}
		const linked = this.links.get(chatId);
		let key = linked?.key;
		let label = linked?.snapshot?.label ?? (linked ? ticketLabel(linked.ref) : '');
		if (entry.ticket) {
			const ref = await this.parse(entry.ticket, chatId);
			if (!ref) {
				return { error: this.notATicket(entry.ticket) };
			}
			key = ticketKey(ref);
			label = ticketLabel(ref);
		}
		if (!key) {
			return { error: 'This chat has no ticket. Link it with link_ticket first, or pass `ticket`.' };
		}
		const { kind, title, detail, files } = entry;
		await this.ticketLog.record({ ticketKey: key, chatId, kind, title, ...(detail ? { detail } : {}), ...(files ? { files } : {}) });
		return { text: `Recorded on ${label} (${kind}): ${title}` };
	}

	private notATicket(asked: string): string {
		return `${JSON.stringify(asked)} does not name a ticket. Pass its URL (GitHub issue, Linear, Jira, Trello), owner/repo#12, #12 for this chat's repository, or a key like ENG-12 when the user has connected Linear or Jira (${this.connectedLine()}).`;
	}

	private connectedLine(): string {
		const connected = this.trackers.connections.map(item => VOLT_TICKET_PROVIDER_LABELS[item.provider]);
		return connected.length ? `connected: ${connected.join(', ')}` : 'none is connected: the user connects one in Volt Settings > Integrations';
	}

	private titleOf(id: string): string {
		return this.history.get(id)?.title || this.orchestrator.getThread(id)?.title || 'Untitled chat';
	}

	//#endregion
}

/** `#212 Pin the header` for rows and menus. */
export function ticketRowLabel(link: IAgentTicketLink): string {
	return link.snapshot ? `${link.snapshot.label}: ${link.snapshot.title}` : ticketLabel(link.ref);
}

/** "In Review" as the tracker says it, or Volt's own word when it gave none. */
export function ticketStateLabel(link: IAgentTicketLink): string {
	return link.snapshot ? link.snapshot.stateName || ticketStateWord(link.snapshot.state) : '';
}

export { ticketKey };
