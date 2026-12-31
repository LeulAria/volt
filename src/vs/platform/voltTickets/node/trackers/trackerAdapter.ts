/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketRef, VoltTicketProvider, youtrackBasePath } from '../../common/voltTickets.js';
import {
	IVoltTrackerAccount, IVoltTrackerContainer, IVoltTrackerContainerMeta, IVoltTrackerGrouping, IVoltTrackerIssue, IVoltTrackerIssueChange, IVoltTrackerIssueDetail,
	IVoltTrackerIssueDraft, IVoltTrackerIssueQuery, IVoltTrackerPage, IVoltTrackerWorkspace, VoltTrackerGroupingKind, VoltTrackerRelationKind,
} from '../../common/voltTrackers.js';

/**
 * One tracker's adapter: its API's shapes turned into Volt's model, and Volt's changes turned
 * into its API's calls. An adapter is stateless and knows nothing of credentials, retries or
 * caching: it gets a {@link ITrackerSession} that sends an authenticated request and hands back
 * the answer. That keeps each adapter a readable map of one API, and lets tests drive it with
 * canned answers.
 *
 * An adapter throws {@link VoltTicketError} `unsupported` for what its tracker cannot do; the
 * window does not offer those actions in the first place (capabilities), so reaching one is a bug.
 */
export interface ITrackerAdapter {
	readonly provider: VoltTicketProvider;

	/** Who the session's credential belongs to. The connection check: it must fail with `auth` on a bad credential. */
	account(session: ITrackerSession): Promise<IVoltTrackerAccount>;

	workspaces(session: ITrackerSession): Promise<IVoltTrackerWorkspace[]>;
	containers(session: ITrackerSession, workspaceId: string | undefined, cursor: string | undefined): Promise<IVoltTrackerPage<IVoltTrackerContainer>>;
	groupings(session: ITrackerSession, containerId: string, kind: VoltTrackerGroupingKind): Promise<IVoltTrackerGrouping[]>;
	containerMeta(session: ITrackerSession, containerId: string): Promise<IVoltTrackerContainerMeta>;

	issues(session: ITrackerSession, query: IVoltTrackerIssueQuery): Promise<IVoltTrackerPage<IVoltTrackerIssue>>;
	issue(session: ITrackerSession, ref: IVoltTicketRef): Promise<IVoltTrackerIssueDetail>;
	/** Applies the change and answers the issue as it is afterwards. */
	updateIssue(session: ITrackerSession, ref: IVoltTicketRef, change: IVoltTrackerIssueChange): Promise<IVoltTrackerIssueDetail>;
	addComment(session: ITrackerSession, ref: IVoltTicketRef, body: string): Promise<void>;
	linkPullRequest(session: ITrackerSession, ref: IVoltTicketRef, pullRequest: { readonly url: string; readonly title?: string }): Promise<void>;
	createIssue(session: ITrackerSession, containerId: string, draft: IVoltTrackerIssueDraft): Promise<IVoltTrackerIssueDetail>;
	/** Deletes the issue, or closes it where the tracker has no delete (see `supportsDelete`). */
	deleteIssue(session: ITrackerSession, ref: IVoltTicketRef): Promise<void>;
	/** `ref` blocks, is blocked by, relates to or duplicates `target`. `unsupported` where the tracker has no relations. */
	linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind): Promise<void>;
}

export interface ITrackerRequest {
	readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	/** Absolute, or a path joined to the session's `apiBase`. */
	readonly url: string;
	readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
	readonly headers?: Readonly<Record<string, string>>;
	/** Sent as JSON. */
	readonly body?: unknown;
	/**
	 * How long an identical GET may be answered from memory without asking (ms). Default 0: every
	 * GET still revalidates with the tracker's ETag when it sent one, and identical GETs in flight
	 * share one request.
	 */
	readonly maxAgeMs?: number;
}

export interface ITrackerResponse<T = unknown> {
	readonly status: number;
	readonly data: T;
	/** Lower-cased names. */
	readonly headers: Readonly<Record<string, string>>;
}

/**
 * An authenticated line to one connection's tracker. `request` adds the credential, retries what
 * is safe to retry (network failures and 5xx on GET, rate limits on anything, honoring
 * `Retry-After`), turns failures into {@link VoltTicketError} and records the rate limit the
 * tracker reports. A non-2xx answer rejects; a 204 resolves with `data: undefined`.
 */
export interface ITrackerSession {
	readonly connectionId: string;
	readonly host: string;
	/** `https://api.github.com`, `https://gitlab.com/api/v4`, `https://api.linear.app/graphql`, `https://acme.atlassian.net`, `https://api.trello.com/1`, `https://sentry.io/api/0`: see {@link trackerApiBase}. */
	readonly apiBase: string;
	/** The account the connection was made with, once known. */
	readonly account?: IVoltTrackerAccount;
	request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>>;
	/**
	 * A GraphQL call (Linear; GitHub for linked pull requests): resolves to `data`, rejects with a
	 * {@link VoltTicketError} built from `errors` when there is no data.
	 */
	graphql<T = unknown>(query: string, variables?: Readonly<Record<string, unknown>>, url?: string): Promise<T>;
}

/** The base of a tracker's API on a host. Jira's version and the cloud gateway are the adapter's own business. */
export function trackerApiBase(provider: VoltTicketProvider, host: string): string {
	switch (provider) {
		case 'github': return host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
		case 'gitlab': return `https://${host}/api/v4`;
		case 'linear': return 'https://api.linear.app/graphql';
		case 'jira': return `https://${host}`;
		case 'trello': return 'https://api.trello.com/1';
		case 'sentry': return `https://${host}/api/0`;
		case 'asana': return 'https://app.asana.com/api/1.0';
		case 'clickup': return 'https://api.clickup.com/api/v2';
		case 'shortcut': return 'https://api.app.shortcut.com/api/v3';
		case 'youtrack': return `https://${host}${youtrackBasePath(host)}/api`;
		// api.merge.dev, or api-eu.merge.dev / api-ap.merge.dev for an account in those regions.
		case 'merge': return `https://${host}/api/ticketing/v1`;
	}
}

//#region Small readers every adapter needs

export type Json = Record<string, unknown>;

export const record = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
export const time = (value: unknown): number | undefined => {
	const at = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
	return Number.isFinite(at) ? at : undefined;
};
/** `{ a: 1, b: undefined }` without `b`: `exactOptionalPropertyTypes`-safe spreads. */
export function defined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (item !== undefined) {
			out[key] = item;
		}
	}
	return out as { [K in keyof T]: Exclude<T[K], undefined> };
}
/** `#rrggbb` from `rrggbb`, `#rgb` or a named Trello color. */
export function hexColor(value: unknown): string | undefined {
	const raw = text(value).trim();
	if (/^#?[0-9a-f]{6}$/i.test(raw)) {
		return raw.startsWith('#') ? raw.toLowerCase() : `#${raw.toLowerCase()}`;
	}
	return undefined;
}

//#endregion
