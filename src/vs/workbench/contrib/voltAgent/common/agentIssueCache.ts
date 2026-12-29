/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTrackerConnection, IVoltTrackerContainerMeta, IVoltTrackerIssue, IVoltTrackerIssueDetail, IVoltTrackerIssueQuery } from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * What Volt keeps of the trackers between runs, so issues show at once and are read again behind:
 * the lists shown, the issues opened and what their pickers offer. Bounded in entries and in size,
 * newest first; anything unreadable is dropped, since a tracker always has the real thing.
 */

export interface ICachedIssueList {
	readonly query: IVoltTrackerIssueQuery;
	readonly issues: readonly IVoltTrackerIssue[];
	readonly total?: number;
	readonly cursor?: string;
	/** When the tracker answered (ms). */
	readonly at: number;
}

export interface ICachedIssue {
	readonly detail: IVoltTrackerIssueDetail;
	readonly at: number;
}

export interface ICachedContainerMeta {
	readonly connectionId: string;
	readonly containerId: string;
	readonly meta: IVoltTrackerContainerMeta;
	readonly at: number;
}

export interface IIssueCache {
	readonly connections: readonly IVoltTrackerConnection[];
	readonly lists: readonly ICachedIssueList[];
	readonly details: readonly ICachedIssue[];
	readonly metas: readonly ICachedContainerMeta[];
}

const VERSION = 1;
const LISTS_MAX = 24;
const LIST_ISSUES_MAX = 100;
const DETAILS_MAX = 40;
const METAS_MAX = 20;
/** Characters in all: storage is read when the window opens. */
export const ISSUE_CACHE_MAX_CHARS = 600_000;

/** The cache as text. Lists come first, then what pickers offer, then issues in full, until it is full. */
export function packIssueCache(cache: IIssueCache, maxChars = ISSUE_CACHE_MAX_CHARS): string {
	let left = maxChars;
	const pack = <T extends { readonly at: number }>(items: readonly T[], max: number): string[] => {
		const packed: string[] = [];
		for (const item of [...items].sort((a, b) => b.at - a.at).slice(0, max)) {
			const text = JSON.stringify(item);
			// One long issue does not keep the shorter ones after it out.
			if (text.length <= left) {
				left -= text.length;
				packed.push(text);
			}
		}
		return packed;
	};
	const connections = JSON.stringify(cache.connections);
	left -= connections.length;
	// More than one page is read again as pages: the cursor of a cut list would skip what was cut.
	const lists = pack(cache.lists.map(list => {
		const { cursor: _cursor, ...rest } = list;
		return list.issues.length > LIST_ISSUES_MAX ? { ...rest, issues: list.issues.slice(0, LIST_ISSUES_MAX) } : list;
	}), LISTS_MAX);
	const metas = pack(cache.metas, METAS_MAX);
	const details = pack(cache.details, DETAILS_MAX);
	return `{"version":${VERSION},"connections":${connections},"lists":[${lists.join(',')}],"metas":[${metas.join(',')}],"details":[${details.join(',')}]}`;
}

export function parseIssueCache(raw: string | undefined): IIssueCache {
	const nothing: IIssueCache = { connections: [], lists: [], details: [], metas: [] };
	if (!raw) {
		return nothing;
	}
	try {
		const read = JSON.parse(raw) as Partial<Record<keyof IIssueCache | 'version', unknown>> | null;
		if (!read || read.version !== VERSION) {
			return nothing;
		}
		const items = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(item => !!item && typeof item === 'object') : [];
		const isIssue = (value: unknown): boolean => {
			const issue = value as Partial<IVoltTrackerIssue> | null | undefined;
			return !!issue && typeof issue === 'object' && typeof issue.key === 'string' && typeof issue.title === 'string' && !!issue.ref && !!issue.status
				&& [issue.assigneeUsers, issue.assignees, issue.labelItems, issue.labels, issue.groupings].every(Array.isArray);
		};
		const connectionIds = new Set<unknown>();
		const connections = items(read.connections).filter(item => typeof item.id === 'string' && typeof item.provider === 'string' && typeof item.host === 'string');
		connections.forEach(item => connectionIds.add(item.id));
		return {
			connections: connections as unknown as IVoltTrackerConnection[],
			lists: (items(read.lists) as unknown as ICachedIssueList[]).filter(list => typeof list.at === 'number' && connectionIds.has(list.query?.connectionId) && Array.isArray(list.issues) && list.issues.every(isIssue)),
			details: (items(read.details) as unknown as ICachedIssue[]).filter(item => typeof item.at === 'number' && isIssue(item.detail) && Array.isArray(item.detail.transitions) && Array.isArray(item.detail.comments)),
			metas: (items(read.metas) as unknown as ICachedContainerMeta[]).filter(item => typeof item.at === 'number' && connectionIds.has(item.connectionId) && typeof item.containerId === 'string'
				&& !!item.meta && [item.meta.statuses, item.meta.members, item.meta.labels, item.meta.priorities].every(Array.isArray)),
		};
	} catch {
		return nothing;
	}
}
