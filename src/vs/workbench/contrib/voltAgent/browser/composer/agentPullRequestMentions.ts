/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IMatch, matchesFuzzy } from '../../../../../base/common/filters.js';
import type { IVoltPrRepoRef, VoltPrState } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';

/** `pullRequest` mentions: the pull request a `#123` chip stands for. */
export interface IAgentMentionPullRequest {
	readonly repo: IVoltPrRepoRef;
	readonly number: number;
	readonly url: string;
	readonly title: string;
	readonly state?: VoltPrState;
}

/** `@` opens the context menu; `#` the chat repository's pull requests. */
export type AgentMentionTrigger = '@' | '#';

/**
 * The `@query` or `#query` token that ends `before` (a line up to the cursor). Only at the start of
 * a word: `C#`, `page#anchor` and `a@b.c` are left alone.
 */
export function mentionTokenBefore(before: string): { readonly trigger: AgentMentionTrigger; readonly query: string; readonly length: number } | undefined {
	const match = /(?:^|\s)([@#])(\S*)$/.exec(before);
	if (!match) {
		return undefined;
	}
	return { trigger: match[1] as AgentMentionTrigger, query: match[2], length: match[2].length + 1 };
}

export function pullRequestWebUrl(repo: IVoltPrRepoRef, number: number): string {
	return `https://${repo.host}/${repo.owner}/${repo.name}/pull/${number}`;
}

/** What the agent reads in place of a `#123` chip: `#123 "Fix the login redirect" (https://github.com/o/r/pull/123)`. */
export function pullRequestMentionText(pr: Pick<IAgentMentionPullRequest, 'number' | 'url' | 'title'>): string {
	const title = pr.title.replace(/\s+/g, ' ').trim();
	return `#${pr.number}${title ? ` "${title}"` : ''}${pr.url ? ` (${pr.url})` : ''}`;
}

function pullRequestKey(pr: Pick<IAgentMentionPullRequest, 'repo' | 'number'>): string {
	return `${pr.repo.host}/${pr.repo.owner}/${pr.repo.name}#${pr.number}`.toLowerCase();
}

/** The chat's linked pull requests first, then the repository's list; each one once. */
export function mergePullRequestLists(linked: readonly IAgentMentionPullRequest[], listed: readonly IAgentMentionPullRequest[]): IAgentMentionPullRequest[] {
	const seen = new Set<string>();
	const merged: IAgentMentionPullRequest[] = [];
	for (const pr of [...linked, ...listed]) {
		const key = pullRequestKey(pr);
		if (!seen.has(key)) {
			seen.add(key);
			// A linked one that was never read yet takes the list's title and state.
			const fresh = !pr.title ? listed.find(other => pullRequestKey(other) === key) : undefined;
			merged.push(fresh ?? pr);
		}
	}
	return merged;
}

export interface IPullRequestPick {
	readonly pr: IAgentMentionPullRequest;
	readonly titleMatches?: readonly IMatch[];
}

/**
 * What typing after `#` keeps: digits find numbers starting with them (`#45` finds #4512), and any
 * text finds titles by fuzzy match. Number matches come first; the order is kept within each.
 */
export function filterPullRequests(items: readonly IAgentMentionPullRequest[], query: string, limit = Number.MAX_SAFE_INTEGER): IPullRequestPick[] {
	const text = query.trim();
	if (!text) {
		return items.slice(0, limit).map(pr => ({ pr }));
	}
	const digits = /^\d+$/.test(text);
	const byNumber: IPullRequestPick[] = [];
	const byTitle: IPullRequestPick[] = [];
	for (const pr of items) {
		if (digits && String(pr.number).startsWith(text)) {
			byNumber.push({ pr });
			continue;
		}
		const titleMatches = pr.title ? matchesFuzzy(text, pr.title, true) : null;
		if (titleMatches) {
			byTitle.push({ pr, titleMatches });
		}
	}
	return [...byNumber, ...byTitle].slice(0, limit);
}

/** What `volt.pullRequest.open` takes for a chip: the pull request's repository and number, else its URL. */
export function pullRequestOpenTarget(mention: { readonly value?: string; readonly pullRequest?: IAgentMentionPullRequest }): { host: string; owner: string; name: string; number: number } | string | undefined {
	const pr = mention.pullRequest;
	if (pr) {
		return { host: pr.repo.host, owner: pr.repo.owner, name: pr.repo.name, number: pr.number };
	}
	return mention.value || undefined;
}
