/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { IVoltTicket, IVoltTicketRef, IVoltTicketSummary, VoltTicketProvider, VoltTicketState } from './voltTickets.js';

/**
 * Trackers as Volt sees them: one model for Linear, Jira, GitHub Issues, GitLab Issues, Trello,
 * Sentry, Asana, ClickUp, Shortcut and YouTrack, with each tracker's own words, shape and limits kept. Nothing here is invented for a
 * tracker that lacks it: what a tracker can do is said in {@link IVoltTrackerCapabilities}, what
 * its levels are called in {@link IVoltTrackerShape}, and what Volt did not model rides along in
 * `raw`.
 *
 * Credentials never appear in this file's read model. A connection is made once
 * ({@link IVoltTrackerConnectRequest}) and from then on is named by its id; the token stays in the
 * process that talks to the tracker.
 */

//#region What a tracker can do

export interface IVoltTrackerCapabilities {
	/** Issues gather under epics (Jira; GitLab on paid tiers). */
	readonly supportsEpics: boolean;
	/** Time-boxed iterations: Jira sprints, Linear cycles, GitLab iterations. */
	readonly supportsSprints: boolean;
	/** GitHub and GitLab milestones. */
	readonly supportsMilestones: boolean;
	/** Issues stand in ordered columns (workflow states, Trello lists), so a board is theirs to show. */
	readonly supportsBoards: boolean;
	/** The tracker records pull or merge requests against an issue. */
	readonly supportsPullRequests: boolean;
	readonly supportsStatusUpdates: boolean;
	readonly supportsComments: boolean;
	readonly supportsPriorities: boolean;
	readonly supportsLabels: boolean;
	readonly supportsAssignees: boolean;
	/** More than one person on an issue (GitHub, GitLab, Trello). */
	readonly supportsMultipleAssignees: boolean;
	readonly supportsDueDates: boolean;
	/** An issue has a parent issue (sub-issues). */
	readonly supportsParents: boolean;
	readonly supportsCreate: boolean;
	/** `deleteIssue` removes the issue (Linear moves it to the trash). Where false it closes it instead: GitHub as not planned, Merge as CLOSED. */
	readonly supportsDelete: boolean;
	/** Issues relate to each other (blocks, relates, duplicates). On GitHub the relation is a comment naming the other issue, which both pages then show. */
	readonly supportsRelations: boolean;
	/** Signing in through the browser, once Volt has an app registered with the tracker. */
	readonly supportsOAuth: boolean;
	/** The tracker can call a URL when things change. Volt on a desktop has none: it polls. */
	readonly supportsWebhooks: boolean;
}

/** A level in a tracker's hierarchy. `list` is a Trello list, which is also the card's status. */
export type VoltTrackerGroupingKind = 'epic' | 'sprint' | 'cycle' | 'iteration' | 'milestone' | 'project' | 'list';

export interface IVoltTrackerLevel {
	readonly singular: string;
	readonly plural: string;
}

/** A tracker's own hierarchy, top down, in its own words. */
export interface IVoltTrackerShape {
	/** Linear workspace, Jira site, GitHub organization, GitLab group, Trello workspace. */
	readonly workspace: IVoltTrackerLevel;
	/** What issues live in: Linear team, Jira project, GitHub repository, GitLab project, Trello board. */
	readonly container: IVoltTrackerLevel;
	/** What gathers issues inside a container, in the order the tracker nests them. */
	readonly groupings: readonly (IVoltTrackerLevel & { readonly kind: VoltTrackerGroupingKind })[];
	/** "Issue", or "Card" on Trello. */
	readonly issue: IVoltTrackerLevel;
}

const level = (singular: string, plural: string): IVoltTrackerLevel => ({ singular, plural });

export const VOLT_TRACKER_SHAPES: Record<VoltTicketProvider, IVoltTrackerShape> = {
	// Workspace > Team > Project > Cycle > Issue
	linear: { workspace: level('Workspace', 'Workspaces'), container: level('Team', 'Teams'), groupings: [{ kind: 'project', ...level('Project', 'Projects') }, { kind: 'cycle', ...level('Cycle', 'Cycles') }], issue: level('Issue', 'Issues') },
	// Site > Project > Epic > Sprint > Issue
	jira: { workspace: level('Site', 'Sites'), container: level('Project', 'Projects'), groupings: [{ kind: 'epic', ...level('Epic', 'Epics') }, { kind: 'sprint', ...level('Sprint', 'Sprints') }], issue: level('Issue', 'Issues') },
	// Organization > Repository > Milestone > Issue
	github: { workspace: level('Organization', 'Organizations'), container: level('Repository', 'Repositories'), groupings: [{ kind: 'milestone', ...level('Milestone', 'Milestones') }], issue: level('Issue', 'Issues') },
	// Group > Project > Milestone > Issue (iterations and epics where the tier has them)
	gitlab: { workspace: level('Group', 'Groups'), container: level('Project', 'Projects'), groupings: [{ kind: 'milestone', ...level('Milestone', 'Milestones') }, { kind: 'iteration', ...level('Iteration', 'Iterations') }, { kind: 'epic', ...level('Epic', 'Epics') }], issue: level('Issue', 'Issues') },
	// Workspace > Board > List > Card
	trello: { workspace: level('Workspace', 'Workspaces'), container: level('Board', 'Boards'), groupings: [{ kind: 'list', ...level('List', 'Lists') }], issue: level('Card', 'Cards') },
	// Organization > Project > Issue (an issue is an error Sentry grouped, not something a person filed)
	sentry: { workspace: level('Organization', 'Organizations'), container: level('Project', 'Projects'), groupings: [], issue: level('Issue', 'Issues') },
	// Workspace > Project > Section > Task (a section is the task's column, as a list is a Trello card's)
	asana: { workspace: level('Workspace', 'Workspaces'), container: level('Project', 'Projects'), groupings: [{ kind: 'list', ...level('Section', 'Sections') }], issue: level('Task', 'Tasks') },
	// Workspace > Space > Folder > List > Task: tasks live in a list, which is named with its space and folder
	clickup: { workspace: level('Workspace', 'Workspaces'), container: level('List', 'Lists'), groupings: [], issue: level('Task', 'Tasks') },
	// Workspace > Team > Epic > Iteration > Story
	shortcut: { workspace: level('Workspace', 'Workspaces'), container: level('Team', 'Teams'), groupings: [{ kind: 'epic', ...level('Epic', 'Epics') }, { kind: 'iteration', ...level('Iteration', 'Iterations') }], issue: level('Story', 'Stories') },
	// Site > Project > Issue
	youtrack: { workspace: level('Site', 'Sites'), container: level('Project', 'Projects'), groupings: [], issue: level('Issue', 'Issues') },
	// Linked account > Collection > Ticket (a collection is the tracker's own project, list or board)
	merge: { workspace: level('Account', 'Accounts'), container: level('Collection', 'Collections'), groupings: [], issue: level('Ticket', 'Tickets') },
};

/**
 * What each tracker's API offers. A connection can have less (GitLab epics and iterations need a
 * paid tier, a Jira project without a scrum board has no sprints): see
 * {@link IVoltTrackerContainer.groupingKinds}, which is what a container really has.
 */
export const VOLT_TRACKER_CAPABILITIES: Record<VoltTicketProvider, IVoltTrackerCapabilities> = {
	linear: {
		supportsEpics: false, supportsSprints: true, supportsMilestones: false, supportsBoards: true, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: false, supportsDueDates: true, supportsParents: true, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: true, supportsWebhooks: true,
	},
	jira: {
		supportsEpics: true, supportsSprints: true, supportsMilestones: false, supportsBoards: true, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: false, supportsDueDates: true, supportsParents: true, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: true, supportsWebhooks: true,
	},
	github: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: true, supportsBoards: false, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: false, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: false, supportsParents: true, supportsCreate: true, supportsDelete: false, supportsRelations: true, supportsOAuth: false, supportsWebhooks: true,
	},
	gitlab: {
		supportsEpics: true, supportsSprints: true, supportsMilestones: true, supportsBoards: false, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: false, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: true, supportsParents: false, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: true, supportsWebhooks: true,
	},
	trello: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: true, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: false, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: true, supportsParents: false, supportsCreate: true, supportsDelete: true, supportsRelations: false, supportsOAuth: false, supportsWebhooks: true,
	},
	// Issues are errors Sentry groups by itself: none is created by hand, and a status is unresolved, resolved or archived.
	sentry: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: false, supportsPullRequests: false,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: false, supportsAssignees: true,
		supportsMultipleAssignees: false, supportsDueDates: false, supportsParents: false, supportsCreate: false, supportsDelete: true, supportsRelations: false, supportsOAuth: false, supportsWebhooks: true,
	},
	// Relations are dependencies: blocks and blocked by.
	asana: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: true, supportsPullRequests: false,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: false, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: false, supportsDueDates: true, supportsParents: true, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: false, supportsWebhooks: true,
	},
	clickup: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: true, supportsPullRequests: false,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: true, supportsParents: true, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: false, supportsWebhooks: true,
	},
	// A pull request is an external link on the story; Shortcut's own GitHub and GitLab integrations add theirs by branch name.
	shortcut: {
		supportsEpics: true, supportsSprints: true, supportsMilestones: false, supportsBoards: true, supportsPullRequests: true,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: false, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: true, supportsParents: false, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: false, supportsWebhooks: true,
	},
	// State, Priority and Assignee are a project's custom fields: a project without one of them cannot set it.
	youtrack: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: true, supportsPullRequests: false,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: false, supportsDueDates: false, supportsParents: true, supportsCreate: true, supportsDelete: true, supportsRelations: true, supportsOAuth: false, supportsWebhooks: false,
	},
	// What Merge's common ticketing model carries for every tracker behind it. Tags are read, not written.
	merge: {
		supportsEpics: false, supportsSprints: false, supportsMilestones: false, supportsBoards: false, supportsPullRequests: false,
		supportsStatusUpdates: true, supportsComments: true, supportsPriorities: true, supportsLabels: true, supportsAssignees: true,
		supportsMultipleAssignees: true, supportsDueDates: true, supportsParents: true, supportsCreate: true, supportsDelete: false, supportsRelations: false, supportsOAuth: false, supportsWebhooks: true,
	},
};

//#endregion

//#region Connections

/** How a connection signs in. `cli`: the login of `gh` or `glab` on this computer; Volt keeps no token. */
export type VoltTrackerAuthKind = 'token' | 'oauth' | 'cli';

export type VoltTrackerHealth = 'ok' | 'expired' | 'rateLimited' | 'unreachable' | 'error' | 'unknown';

export interface IVoltTrackerAccount {
	readonly id: string;
	readonly name: string;
	readonly login?: string;
	readonly email?: string;
	readonly avatarUrl?: string;
}

/** A tracker the user connected, as the window sees it: who, where and how it is doing. Never the token. */
export interface IVoltTrackerConnection {
	/** `<provider>:<host>`: one account per tracker and server. Merge: `merge:<host>/<linked account id>`, one per linked account. */
	readonly id: string;
	readonly provider: VoltTicketProvider;
	/** `github.com`, `gitlab.com`, `linear.app`, `acme.atlassian.net`, `trello.com`, or a self-hosted server. */
	readonly host: string;
	readonly auth: VoltTrackerAuthKind;
	readonly account?: IVoltTrackerAccount;
	readonly health: VoltTrackerHealth;
	/** Why it is not `ok`, in a sentence for the user. */
	readonly problem?: string;
	/** When the tracker last answered (ms). */
	readonly checkedAt?: number;
	readonly connectedAt: number;
	/** Requests left in the tracker's window and when it resets, as its last answer said. */
	readonly rateLimit?: { readonly remaining: number; readonly limit?: number; readonly resetAt?: number };
	/** An OAuth token's end; Volt renews it before then when the tracker gave a refresh token. */
	readonly expiresAt?: number;
}

/**
 * What the user gives to connect. The secret travels this one way, once; nothing reads it back.
 * - Linear: `token` (a personal API key).
 * - Jira Cloud: `host` (the site), `email`, `token` (an API token). Data Center: `host`, `token` (a personal access token).
 * - GitHub, GitLab: `auth: 'cli'` uses the `gh` / `glab` login; or `token` (a personal access token), `host` for a self-hosted server.
 * - Trello: `apiKey` and `token`.
 * - Sentry: `token` (a personal token); `host` for a server of one's own.
 * - Asana, ClickUp, Shortcut: `token` (a personal access token, a personal API token, an API token).
 * - YouTrack: `host` (the site) and `token` (a permanent token).
 * - Merge: `token` (the Merge API key) and `accountToken` (the linked account's token); `host` for the EU or AP region.
 */
export interface IVoltTrackerConnectRequest {
	readonly provider: VoltTicketProvider;
	readonly auth: 'token' | 'cli';
	readonly host?: string;
	readonly token?: string;
	readonly email?: string;
	readonly apiKey?: string;
	readonly accountToken?: string;
}

/** A browser sign-in under way: the window opens `url`; {@link IVoltTrackerService.finishOAuth} resolves when the tracker calls back. */
export interface IVoltTrackerOAuthStart {
	readonly state: string;
	readonly url: string;
}

export interface IVoltTrackerOAuthRequest {
	readonly provider: VoltTicketProvider;
	readonly host?: string;
	/** The id of the app Volt (or the user) registered with the tracker. */
	readonly clientId: string;
	/** Jira's 3LO apps cannot exchange a code without one; the others use PKCE and need none. */
	readonly clientSecret?: string;
}

//#endregion

//#region The model

export interface IVoltTrackerWorkspace {
	readonly id: string;
	readonly name: string;
	readonly url?: string;
	readonly avatarUrl?: string;
	/** The user's own account where the tracker has personal space beside organizations (GitHub, GitLab). */
	readonly personal?: boolean;
	readonly raw?: Readonly<Record<string, unknown>>;
}

/** What issues live in: a Linear team, a Jira project, a repository, a GitLab project, a Trello board. */
export interface IVoltTrackerContainer {
	readonly id: string;
	readonly workspaceId?: string;
	readonly name: string;
	/** `ENG`, `PROJ`, `owner/repo`, `group/project`. */
	readonly key?: string;
	readonly url?: string;
	readonly description?: string;
	readonly avatarUrl?: string;
	/** The groupings this container really has (a Jira project with no scrum board has no `sprint`). */
	readonly groupingKinds: readonly VoltTrackerGroupingKind[];
	readonly archived?: boolean;
	readonly raw?: Readonly<Record<string, unknown>>;
}

/** An epic, sprint, cycle, iteration, milestone, Linear project or Trello list. */
export interface IVoltTrackerGrouping {
	readonly kind: VoltTrackerGroupingKind;
	readonly id: string;
	readonly name: string;
	/** `PROJ-7` for a Jira epic, `#3` for a milestone. */
	readonly label?: string;
	/** The tracker's own state, when it has one ("active", "future", "closed", "started"). */
	readonly state?: string;
	/** Under way now (the active sprint or cycle), still to come, or over. */
	readonly phase?: 'current' | 'upcoming' | 'past';
	readonly startsAt?: number;
	readonly endsAt?: number;
	/** 0 to 1, when the tracker tells. */
	readonly progress?: number;
	readonly url?: string;
	readonly raw?: Readonly<Record<string, unknown>>;
}

export interface IVoltTrackerUser {
	readonly id: string;
	readonly name: string;
	readonly login?: string;
	readonly avatarUrl?: string;
}

export interface IVoltTrackerLabel {
	readonly id: string;
	readonly name: string;
	/** `#rrggbb`. */
	readonly color?: string;
}

/** A status in the tracker's own words, and which of Volt's four kinds it comes down to. */
export interface IVoltTrackerStatus {
	readonly id: string;
	readonly name: string;
	readonly category: VoltTicketState;
	readonly color?: string;
	/** Its place in the tracker's own order (board columns left to right). */
	readonly position?: number;
}

export interface IVoltTrackerPriority {
	readonly id: string;
	readonly name: string;
	/** 0 is the most urgent; larger is less. Undefined for "no priority". */
	readonly rank?: number;
}

export interface IVoltTrackerGroupingRef {
	readonly kind: VoltTrackerGroupingKind;
	readonly id: string;
	readonly name: string;
}

/** An issue in a list: everything a row, a board card and the filters need. */
export interface IVoltTrackerIssue extends IVoltTicketSummary {
	/** The tracker's internal id (a Linear UUID, a Jira numeric id, a Trello card id). */
	readonly id: string;
	readonly connectionId: string;
	readonly status: IVoltTrackerStatus;
	readonly priority?: IVoltTrackerPriority;
	readonly assigneeUsers: readonly IVoltTrackerUser[];
	/** Who opened it: GitHub's and GitLab's author, Jira's reporter, Linear's and Merge's creator. Trello lists do not say. */
	readonly creator?: IVoltTrackerUser;
	/** Jira's components and fix versions, by name. */
	readonly components?: readonly string[];
	readonly fixVersions?: readonly string[];
	readonly labelItems: readonly IVoltTrackerLabel[];
	readonly container?: { readonly id: string; readonly name: string; readonly key?: string };
	/** Its epic, sprint, cycle, milestone, project or list. */
	readonly groupings: readonly IVoltTrackerGroupingRef[];
	readonly parent?: { readonly label: string; readonly title: string; readonly ref?: IVoltTicketRef };
	/** Jira's issue type, GitHub's type, GitLab's `issue_type`. */
	readonly type?: string;
	readonly dueAt?: number;
	readonly createdAt?: number;
	readonly estimate?: number;
	readonly commentCount?: number;
	/** The branch name the tracker suggests (Linear). */
	readonly branchName?: string;
	/** What Volt did not model, as the tracker sent it (kept small: ids and custom fields, not bodies). */
	readonly raw?: Readonly<Record<string, unknown>>;
}

export interface IVoltTrackerPullRequest {
	readonly url: string;
	readonly title?: string;
	/** `#45`, `!12`. */
	readonly label?: string;
	readonly state?: 'open' | 'draft' | 'merged' | 'closed';
}

export interface IVoltTrackerActivity {
	readonly at: number;
	readonly actor?: string;
	/** "moved this from Todo to In Progress". */
	readonly text: string;
}

/** An issue in full. Also an {@link IVoltTicket}, so everything that reads a ticket reads this. */
export interface IVoltTrackerIssueDetail extends IVoltTrackerIssue, Omit<IVoltTicket, keyof IVoltTicketSummary | 'parent' | 'branchName' | 'createdAt' | 'commentCount'> {
	readonly commentCount: number;
	/** Pull and merge requests the tracker has against the issue. */
	readonly pullRequests: readonly IVoltTrackerPullRequest[];
	readonly children: readonly { readonly label: string; readonly title: string; readonly ref?: IVoltTicketRef; readonly state?: VoltTicketState }[];
	/**
	 * The statuses this issue can move to now. Jira answers per issue (workflow transitions); the
	 * others can go to any of the container's statuses, and this is that list.
	 */
	readonly transitions: readonly IVoltTrackerStatus[];
	readonly activity: readonly IVoltTrackerActivity[];
}

export interface IVoltTrackerPage<T> {
	readonly items: readonly T[];
	/** Pass it back for the next page; absent on the last. */
	readonly cursor?: string;
	readonly total?: number;
}

export type VoltTrackerIssueSort = 'updated' | 'created' | 'priority';

export interface IVoltTrackerIssueQuery {
	readonly connectionId: string;
	/** Jira on OAuth and Trello need it with no container; others ignore it. */
	readonly workspaceId?: string;
	/** Without one: what is assigned to the user across the connection. */
	readonly containerId?: string;
	/** Issues of one epic, sprint, milestone, cycle, project or list; `id: null` for those in none of that kind (the backlog). */
	readonly grouping?: { readonly kind: VoltTrackerGroupingKind; readonly id: string | null };
	readonly assignee?: 'me' | 'none' | { readonly id: string };
	/** Default: open and started. */
	readonly states?: readonly VoltTicketState[];
	readonly search?: string;
	readonly labels?: readonly string[];
	/** Only issues changed since (ms): the incremental read behind background refresh. */
	readonly updatedSince?: number;
	readonly sort?: VoltTrackerIssueSort;
	readonly cursor?: string;
	/** Default 50, at most 100. */
	readonly limit?: number;
}

/** What to change on an issue. Only the fields present change; each is a capability the tracker may lack. */
export interface IVoltTrackerIssueChange {
	readonly title?: string;
	readonly description?: string;
	/** A status id from {@link IVoltTrackerIssueDetail.transitions}. */
	readonly statusId?: string;
	/** The whole new set; `[]` unassigns. */
	readonly assigneeIds?: readonly string[];
	readonly addLabelIds?: readonly string[];
	readonly removeLabelIds?: readonly string[];
	/** `null` clears it. */
	readonly priorityId?: string | null;
	/** Moves the issue into a grouping (`id: null` takes it out of that kind). */
	readonly grouping?: { readonly kind: VoltTrackerGroupingKind; readonly id: string | null };
	readonly dueAt?: number | null;
}

export interface IVoltTrackerIssueDraft {
	readonly title: string;
	readonly description?: string;
	readonly statusId?: string;
	readonly assigneeIds?: readonly string[];
	readonly labelIds?: readonly string[];
	readonly priorityId?: string;
	readonly grouping?: { readonly kind: VoltTrackerGroupingKind; readonly id: string };
	/**
	 * Makes it a sub-issue of this one (where {@link IVoltTrackerCapabilities.supportsParents}): a Linear
	 * sub-issue, a GitHub sub-issue, a Jira sub-task, or a Jira issue in an epic when `epic` is set.
	 * `id` is the parent's tracker id ({@link IVoltTrackerIssue.id}), `label` its key (`ENG-12`, `#45`).
	 */
	readonly parent?: { readonly id: string; readonly label: string; readonly epic?: boolean };
}

/** The choices an issue's fields are picked from in one container. */
export interface IVoltTrackerContainerMeta {
	readonly statuses: readonly IVoltTrackerStatus[];
	readonly labels: readonly IVoltTrackerLabel[];
	readonly members: readonly IVoltTrackerUser[];
	readonly priorities: readonly IVoltTrackerPriority[];
}

//#endregion

//#region The service

/**
 * Talks to the trackers, from the process that holds their credentials (the main process on the
 * desktop, the agent server in the browser). Every call but `connect` names a connection by id.
 * Errors cross as `[code] message` ({@link VoltTicketError}).
 */
export interface IVoltTrackerApi {
	readonly onDidChangeConnections: Event<void>;
	connections(): Promise<readonly IVoltTrackerConnection[]>;
	/** Checks the credential with the tracker and keeps it. Rejects, keeping nothing, when the tracker refuses it. */
	connect(request: IVoltTrackerConnectRequest): Promise<IVoltTrackerConnection>;
	/** Forgets the connection and its credential. Nothing changes on the tracker. */
	disconnect(connectionId: string): Promise<void>;
	/** Asks the tracker who the credential belongs to again, and reports the connection's health. */
	check(connectionId: string): Promise<IVoltTrackerConnection>;
	startOAuth(request: IVoltTrackerOAuthRequest): Promise<IVoltTrackerOAuthStart>;
	finishOAuth(state: string): Promise<IVoltTrackerConnection>;
	cancelOAuth(state: string): Promise<void>;

	workspaces(connectionId: string): Promise<readonly IVoltTrackerWorkspace[]>;
	containers(connectionId: string, workspaceId?: string, cursor?: string): Promise<IVoltTrackerPage<IVoltTrackerContainer>>;
	groupings(connectionId: string, containerId: string, kind: VoltTrackerGroupingKind): Promise<readonly IVoltTrackerGrouping[]>;
	containerMeta(connectionId: string, containerId: string): Promise<IVoltTrackerContainerMeta>;

	issues(query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>>;
	issue(ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail>;
	updateIssue(ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail>;
	addComment(ref: IVoltTicketRef, body: string): Promise<void>;
	/** Records the pull or merge request against the issue, in the tracker's own way. A second call with the same URL changes nothing. */
	linkPullRequest(ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void>;
	createIssue(connectionId: string, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail>;
	/**
	 * Deletes the issue where the tracker can ({@link IVoltTrackerCapabilities.supportsDelete}; Linear
	 * moves it to its trash). GitHub cannot: the issue is closed as not planned. Merge: closed.
	 */
	deleteIssue(ref: IVoltTicketRef): Promise<void>;
	/**
	 * Relates two issues of one connection: `ref` blocks, is blocked by, relates to or duplicates
	 * `target`. Rejects with `unsupported` where the tracker has no relations (Trello, Merge).
	 */
	linkIssues(ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void>;
}

/** How `ref` stands to `target` in {@link IVoltTrackerApi.linkIssues}. */
export type VoltTrackerRelationKind = 'blocks' | 'blockedBy' | 'relates' | 'duplicates';
export const VOLT_TRACKER_RELATION_KINDS: readonly VoltTrackerRelationKind[] = ['blocks', 'blockedBy', 'relates', 'duplicates'];

/** `scope` tells linked accounts apart on Merge (a ref's `scope`); other trackers have one connection per host. */
export function trackerConnectionId(provider: VoltTicketProvider, host: string, scope?: string): string {
	return `${provider}:${host.toLowerCase()}${provider === 'merge' && scope ? `/${scope.toLowerCase()}` : ''}`;
}

/** The server a tracker lives on when the user named none. */
export const VOLT_TRACKER_DEFAULT_HOSTS: Record<VoltTicketProvider, string | undefined> = {
	github: 'github.com',
	gitlab: 'gitlab.com',
	linear: 'linear.app',
	jira: undefined,
	trello: 'trello.com',
	sentry: 'sentry.io',
	asana: 'app.asana.com',
	clickup: 'app.clickup.com',
	shortcut: 'app.shortcut.com',
	youtrack: undefined,
	merge: 'api.merge.dev',
};

//#endregion
