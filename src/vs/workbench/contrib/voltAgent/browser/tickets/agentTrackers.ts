/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IVoltTicketRef, VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import {
	IVoltTrackerConnection, IVoltTrackerConnectRequest, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange,
	IVoltTrackerIssueDetail, IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerOAuthRequest, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * The window's side of issue tracking: the connections, what the user chose to see from each,
 * and every read and change, cached so a view paints at once from what was read before and then
 * catches up. The trackers themselves are spoken to by the platform service (`IVoltTicketService`),
 * which holds the credentials; nothing here ever sees a token after `connect` hands it over.
 *
 * Views take what they need from here and keep no copies: an issue changed in one place (a status
 * picked in its details, a card dragged on the board, an agent's tool call) changes everywhere
 * through {@link IAgentTrackerService.onDidChangeIssues}.
 */
export const IAgentTrackerService = createDecorator<IAgentTrackerService>('agentTrackerService');

/** A container the user chose to see in the explorer. Enough to show it before the tracker answers. */
export interface ITrackerPinnedContainer {
	readonly id: string;
	readonly name: string;
	readonly key?: string;
	readonly workspaceId?: string;
	readonly groupingKinds: readonly VoltTrackerGroupingKind[];
}

/** Who is changing a tracker: the user's own click, an agent's tool call, or one of the user's automation rules. */
export type TrackerChangeSource = 'user' | 'agent' | 'automation';

/** Something read from a tracker: what is known now, whether more is on its way, and why it failed. */
export interface ITrackerRead<T> {
	readonly value: T | undefined;
	/** A read is in flight. With a `value`, that value is from before and still shown. */
	readonly loading: boolean;
	readonly problem?: string;
	/** `value` is from an earlier run with its long texts cut: show it, do not edit it. */
	readonly cut?: boolean;
	/** When `value` was read (ms). */
	readonly at?: number;
}

/**
 * A live list of issues for one query. Made by {@link IAgentTrackerService.query}; the view shows
 * `issues`, listens to `onDidChange`, and disposes it when it goes away. Two views asking the same
 * query share one read.
 */
export interface ITrackerIssueList extends IDisposable {
	readonly query: IVoltTrackerIssueQuery;
	readonly issues: readonly IVoltTrackerIssue[];
	/** The first page is being read and there is nothing to show yet. */
	readonly loading: boolean;
	/** Issues are shown and are being read again, or another page is being read. */
	readonly refreshing: boolean;
	readonly hasMore: boolean;
	readonly total?: number;
	/** Why the last read failed. `issues` then are from before (`at`). */
	readonly problem?: string;
	/** When `issues` were read (ms); they may be from an earlier run. */
	readonly at?: number;
	readonly onDidChange: Event<void>;
	loadMore(): Promise<void>;
	refresh(): Promise<void>;
}

/** The automation rules, read from the `volt.tickets.automation.*` settings. All off changes nothing on any tracker. */
export interface ITrackerAutomationRules {
	/** Starting an agent on a ticket moves it to the tracker's first "started" status. */
	readonly startMovesToStarted: boolean;
	/** A pull request opened by a ticket's chat is recorded on the ticket in the tracker. */
	readonly pullRequestLinksToTicket: boolean;
	/** Merging that pull request moves the ticket to the tracker's first "done" status. */
	readonly mergeMovesToDone: boolean;
	/** A run that fails leaves the ticket where it is and comments what failed. */
	readonly failureComments: boolean;
}

export const TRACKER_AUTOMATION_START_SETTING = 'volt.tickets.automation.startMovesToInProgress';
export const TRACKER_AUTOMATION_PR_LINK_SETTING = 'volt.tickets.automation.linkPullRequests';
export const TRACKER_AUTOMATION_MERGE_SETTING = 'volt.tickets.automation.mergeMovesToDone';
export const TRACKER_AUTOMATION_FAILURE_SETTING = 'volt.tickets.automation.commentOnFailure';
/** `ask` (default): an agent's change to a tracker waits for the user's approval. `allow`: it goes through. `never`: agents only read. */
export const TRACKER_AGENT_WRITES_SETTING = 'volt.tickets.agentWrites';
/** `{type}/{id}-{title}`: the branch made from a ticket. `{type}` is `feature`, or `fix` for a bug. */
export const TRACKER_BRANCH_TEMPLATE_SETTING = 'volt.tickets.branchTemplate';
/** Client ids of the OAuth apps registered for Volt, by tracker (`{ "linear": "\u2026", "gitlab": "\u2026" }`). */
export const TRACKER_OAUTH_CLIENTS_SETTING = 'volt.tickets.oauthClients';

/** One thing Volt did to a tracker on the user's behalf, newest first in {@link IAgentTrackerService.recentChanges}. */
export interface ITrackerChangeRecord {
	readonly at: number;
	readonly source: TrackerChangeSource;
	readonly ticketKey: string;
	readonly label: string;
	/** "moved to In Progress", "commented", "linked pull request #45". */
	readonly what: string;
	/** The chat whose agent or event caused it. */
	readonly sessionId?: string;
	readonly failed?: string;
}

/** Why a tracker refused a change, with all that was sent, so a retry sends the same. Changes sent as one reject with one error. */
export class TrackerChangeError extends Error {
	constructor(message: string, readonly change: IVoltTrackerIssueChange) {
		super(message);
	}
}

export interface IAgentTrackerService {
	readonly _serviceBrand: undefined;

	readonly whenReady: Promise<void>;

	//#region Connections

	/** Why the connections could not be read; `connections` then are the ones known before. */
	readonly connectionsProblem: string | undefined;
	reloadConnections(): Promise<void>;

	readonly onDidChangeConnections: Event<void>;
	/** Every connected tracker, in the order the tabs show them. Empty until `whenReady`. */
	readonly connections: readonly IVoltTrackerConnection[];
	connection(connectionId: string): IVoltTrackerConnection | undefined;
	/** The connection a ticket is read and changed through. */
	connectionFor(ref: IVoltTicketRef): IVoltTrackerConnection | undefined;
	connect(request: IVoltTrackerConnectRequest): Promise<IVoltTrackerConnection>;
	/** Opens the tracker's sign-in page in the browser and resolves when it calls back. Rejects when cancelled. */
	connectWithOAuth(request: IVoltTrackerOAuthRequest): Promise<IVoltTrackerConnection>;
	/** The OAuth client id configured for a tracker (settings, then the product's own), if any. */
	oauthClientId(provider: VoltTicketProvider): string | undefined;
	/** Forgets the connection, its credential and what was pinned from it. The tracker is not touched. */
	disconnect(connectionId: string): Promise<void>;
	/** Asks the tracker again and updates the connection's health. */
	check(connectionId: string): Promise<IVoltTrackerConnection>;

	//#endregion

	//#region What the user chose to see

	readonly onDidChangePinned: Event<string>;
	pinned(connectionId: string): readonly ITrackerPinnedContainer[];
	setPinned(connectionId: string, containers: readonly ITrackerPinnedContainer[]): void;
	/** The tab last shown; undefined before the user picked one (the first connection then). */
	activeConnectionId: string | undefined;

	//#endregion

	//#region Reads (cached; `force` asks the tracker even when the answer is fresh)

	workspaces(connectionId: string, force?: boolean): Promise<readonly IVoltTrackerWorkspace[]>;
	/** Every container of a workspace (all pages, up to a few hundred), for the picker. */
	containers(connectionId: string, workspaceId?: string, force?: boolean): Promise<readonly IVoltTrackerContainer[]>;
	groupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind, force?: boolean): Promise<readonly IVoltTrackerGrouping[]>;
	/** What was read before, at once (undefined when never read). */
	knownGroupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind): readonly IVoltTrackerGrouping[] | undefined;
	containerMeta(connectionId: string, containerId: string, force?: boolean): Promise<IVoltTrackerContainerMeta>;
	knownContainerMeta(connectionId: string, containerId: string): IVoltTrackerContainerMeta | undefined;

	/** A live issue list. Dispose it when the view goes away. */
	query(query: IVoltTrackerIssueQuery): ITrackerIssueList;

	/** One issue in full: what is known now, and a read under way when it is stale. */
	issue(ref: IVoltTicketRef): ITrackerRead<IVoltTrackerIssueDetail>;
	readIssue(ref: IVoltTicketRef, force?: boolean): Promise<IVoltTrackerIssueDetail>;
	/** The issue as Volt knows it, its details or else its row in a list. Never asks the tracker. */
	knownIssue(ref: IVoltTicketRef): IVoltTrackerIssue | IVoltTrackerIssueDetail | undefined;
	/** Ticket keys whose issue changed (read again, changed here, or changed by an agent). */
	readonly onDidChangeIssues: Event<readonly string[]>;

	//#endregion

	//#region Changes

	/**
	 * Changes an issue. What the change will look like shows at once in every view (optimistic), also
	 * while earlier changes to it are unanswered: they are sent one after another, those waiting as
	 * one. If the tracker refuses, that change alone goes back and the promise rejects with a
	 * {@link TrackerChangeError}. `sessionId` names the chat it is done for.
	 */
	updateIssue(ref: IVoltTicketRef, change: IVoltTrackerIssueChange, source: TrackerChangeSource, sessionId?: string): Promise<IVoltTrackerIssueDetail>;
	addComment(ref: IVoltTicketRef, body: string, source: TrackerChangeSource, sessionId?: string): Promise<void>;
	linkPullRequest(ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }, source: TrackerChangeSource, sessionId?: string): Promise<void>;
	createIssue(connectionId: string, containerId: string, draft: IVoltTrackerIssueDraft, source: TrackerChangeSource): Promise<IVoltTrackerIssueDetail>;
	/**
	 * Deletes an issue in its tracker. It leaves every list at once (optimistic) and comes back if
	 * the tracker refuses. Where the tracker has no delete (`supportsDelete` false: GitHub, Merge)
	 * the issue is closed instead, and the record says so ("closed as not planned").
	 */
	deleteIssue(ref: IVoltTicketRef, source: TrackerChangeSource, sessionId?: string): Promise<void>;
	/** Relates `ref` to `target` in the tracker: it blocks, is blocked by, relates to or duplicates it. */
	linkIssues(ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind, source: TrackerChangeSource, sessionId?: string): Promise<void>;

	readonly automation: ITrackerAutomationRules;
	/** The last changes Volt made to trackers this session (the status bar and a ticket's timeline show them). */
	readonly recentChanges: readonly ITrackerChangeRecord[];
	readonly onDidRecordChange: Event<ITrackerChangeRecord>;

	//#endregion

	//#region Background

	/** A read is in flight on any connection (the status bar spins). */
	readonly syncing: boolean;
	readonly onDidChangeSyncing: Event<void>;
	/** When anything was last read from the connection (ms). */
	lastSyncedAt(connectionId: string): number | undefined;

	//#endregion
}

/** Opens Volt Settings on Integrations (optionally straight into connecting `provider`). */
export const OPEN_TRACKER_INTEGRATIONS_COMMAND_ID = 'volt.tickets.openIntegrations';
/** Opens the issue explorer (the Tickets page); `{ connectionId?, containerId?, ref? }` goes to that place. */
export const OPEN_ISSUE_EXPLORER_COMMAND_ID = 'volt.tickets.openExplorer';
/** Picks which teams, projects, repositories or boards of a connection show in the explorer (`connectionId`). */
export const PICK_TRACKER_CONTAINERS_COMMAND_ID = 'volt.tickets.pickContainers';
/** Makes a branch for a ticket in a project and checks it out there (`{ ref, root }`). */
export const CREATE_TICKET_BRANCH_COMMAND_ID = 'volt.ticket.createBranch';
/**
 * Starts an agent on a ticket (`{ ref }`): finds the Volt project the work belongs in (the one whose
 * repository is the ticket's, the one remembered for its container, else it asks), opens a new chat
 * there linked to the ticket and sends the ticket as its first message. Resolves to the chat's id.
 */
export const START_TICKET_AGENT_COMMAND_ID = 'volt.ticket.startAgent';

/**
 * What the explorer's navigator has selected: the issues the middle of the page lists.
 * - `mine`: assigned to the user across the connection.
 * - `volt`: tickets Volt chats work on (every connection), ranked by whose turn it is.
 * - `container`: every issue of a team, project, repository or board.
 * - `backlog`: a container's issues in no sprint or cycle.
 * - `grouping`: the issues of one epic, sprint, cycle, milestone, project or list.
 */
export interface IIssueScope {
	readonly kind: 'mine' | 'volt' | 'container' | 'backlog' | 'grouping';
	readonly connectionId: string;
	readonly container?: ITrackerPinnedContainer;
	readonly grouping?: IVoltTrackerGrouping;
	/** For `backlog`: the kind issues are in none of (`sprint`, `cycle`). */
	readonly backlogOf?: VoltTrackerGroupingKind;
	/** The scope's own name ("Cycle 12", "Backlog", "My Issues"). */
	readonly label: string;
	/** The names above it, outermost first ("Acme", "Engineering"), for the breadcrumb. */
	readonly trail: readonly string[];
}

export function issueScopeId(scope: IIssueScope): string {
	return [scope.connectionId, scope.kind, scope.container?.id ?? '', scope.grouping ? `${scope.grouping.kind}:${scope.grouping.id}` : scope.backlogOf ?? ''].join('|');
}
