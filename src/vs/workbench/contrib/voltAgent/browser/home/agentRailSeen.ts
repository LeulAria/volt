/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What the sidebar's icons count as "not seen yet": plain facts in, numbers out, so the badges
 * (agentRailBadges.ts) only read services and draw.
 */

/** A badge's text: the count, capped. */
export function railBadgeText(count: number): string {
	return count > 9 ? '9+' : String(Math.max(0, Math.floor(count)));
}

/** Amber for what waits on the user; `dot` is a quiet dot with no number, for what is only news; none is the accent. */
export type AgentRailBadgeTone = 'needs-you' | 'dot';

/** The Inbox's badge: amber while chats need the user, else a dot while finished ones are unread. */
export function inboxBadgeTone(needsYou: number, done: number): AgentRailBadgeTone | undefined {
	return needsYou > 0 ? 'needs-you' : done > 0 ? 'dot' : undefined;
}

export interface IRailChat {
	readonly id: string;
	readonly unread?: boolean;
	readonly archived?: boolean;
	readonly subagent?: unknown;
}

/** Listed chats that finished (or were marked unread) out of sight. */
export function countUnreadChats(chats: readonly IRailChat[], finishedUnseen: (id: string) => boolean): number {
	let count = 0;
	for (const chat of chats) {
		if (!chat.archived && !chat.subagent && (chat.unread || finishedUnseen(chat.id))) {
			count++;
		}
	}
	return count;
}

export interface IRailAutomationRun {
	readonly status: string;
	readonly finishedAt?: number;
}

/** Runs that ended (well or badly) after the Automations page was last opened; skipped and stopped ones are not news. */
export function countUnseenAutomationRuns(automations: readonly { readonly runs: readonly IRailAutomationRun[] }[], seenAt: number): number {
	let count = 0;
	for (const automation of automations) {
		for (const run of automation.runs) {
			if ((run.status === 'succeeded' || run.status === 'failed') && run.finishedAt !== undefined && run.finishedAt > seenAt) {
				count++;
			}
		}
	}
	return count;
}

/** The part of a pull request that is news when it changes. */
export interface IRailPullRequest {
	readonly key: string;
	readonly state: string;
	readonly reviewDecision?: string;
	readonly checks: { readonly state: string; readonly failing: readonly string[] };
	readonly comments: number;
}

/** A pull request as it was when the Pull Requests page was last opened. */
export interface IRailPullRequestSeen {
	/** Checks were failing. */
	readonly f: boolean;
	/** The review decision ('' for none). */
	readonly r: string;
	/** Its comment count. */
	readonly c: number;
}

export type RailPullRequestsSeen = Readonly<Record<string, IRailPullRequestSeen>>;

function checksFail(pr: IRailPullRequest): boolean {
	return pr.checks.failing.length > 0 || pr.checks.state === 'failure';
}

function seenOf(pr: IRailPullRequest): IRailPullRequestSeen {
	return { f: checksFail(pr), r: pr.reviewDecision ?? '', c: pr.comments };
}

/**
 * True when an open pull request has something the user has not looked at: checks that started
 * failing, a review that came in (approved, changes requested), or more comments. One never seen
 * before is news only for what needs doing (failing checks, changes requested).
 */
export function pullRequestHasNews(pr: IRailPullRequest, seen: IRailPullRequestSeen | undefined): boolean {
	if (pr.state !== 'open' && pr.state !== 'draft') {
		return false;
	}
	const now = seenOf(pr);
	if (!seen) {
		return now.f || now.r === 'changesRequested';
	}
	return (now.f && !seen.f)
		|| (now.r !== seen.r && (now.r === 'approved' || now.r === 'changesRequested'))
		|| now.c > seen.c;
}

export function countUnseenPullRequests(prs: readonly IRailPullRequest[], seen: RailPullRequestsSeen): number {
	let count = 0;
	for (const pr of prs) {
		if (pullRequestHasNews(pr, Object.hasOwn(seen, pr.key) ? seen[pr.key] : undefined)) {
			count++;
		}
	}
	return count;
}

/** The record to keep once the user opened the Pull Requests page: what each one looks like now (gone ones drop out). */
export function markPullRequestsSeen(prs: readonly IRailPullRequest[]): Record<string, IRailPullRequestSeen> {
	const seen: Record<string, IRailPullRequestSeen> = {};
	for (const pr of prs) {
		if (pr.state === 'open' || pr.state === 'draft') {
			seen[pr.key] = seenOf(pr);
		}
	}
	return seen;
}

/** Reads a stored record back; anything malformed is dropped. */
export function reviveRailPullRequestsSeen(raw: string | undefined): Record<string, IRailPullRequestSeen> {
	const seen: Record<string, IRailPullRequestSeen> = {};
	if (!raw) {
		return seen;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
				const entry = value as Partial<IRailPullRequestSeen> | null;
				if (entry && typeof entry === 'object' && typeof entry.c === 'number') {
					seen[key] = { f: entry.f === true, r: typeof entry.r === 'string' ? entry.r : '', c: entry.c };
				}
			}
		}
	} catch {
		// Unreadable: nothing was seen.
	}
	return seen;
}
