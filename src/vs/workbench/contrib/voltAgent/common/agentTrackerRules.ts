/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltTicketRef, ticketBranchId, VoltTicketState } from '../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueDetail, IVoltTrackerStatus } from '../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * The pure rules of issue tracking in Volt: which ticket a branch or pull request title names, the
 * branch a ticket gets, and what an automation rule does to a ticket when something happens in its
 * chat. No services: the tracker service and its automation call these.
 */

//#region Ticket identifiers in text

/** A ticket named in text: a key (`VOLT-142`) or an issue number (`#123`, `GH-123`). */
export interface ITicketIdInText {
	readonly key?: string;
	readonly number?: string;
}

/** Words before `-<digits>` that are not tracker keys. */
const KEY_STOP_LIST = new Set([
	'UTF', 'ISO', 'SHA', 'MD', 'RFC', 'HTTP', 'HTTPS', 'IPV', 'CVE', 'ES', 'ECMA', 'WIN', 'WINDOWS', 'MAC', 'MACOS', 'IOS', 'NODE', 'PYTHON', 'JAVA', 'GPT', 'CLAUDE',
	'BASE', 'X', 'ARM', 'AMD', 'TLS', 'SSL', 'OAUTH', 'PKCS', 'AES', 'RSA', 'CP', 'LATIN', 'UCS', 'ASCII', 'STEP', 'PART', 'PHASE', 'VERSION', 'RELEASE', 'TOP', 'PR',
	'ISSUE', 'BUG', 'FIX', 'FEATURE', 'TASK', 'TEST', 'RC', 'BETA', 'ALPHA', 'V', 'VER', 'COVID', 'ERR', 'ERROR', 'CODE', 'PAGE', 'LINE', 'LEVEL', 'DAY', 'WEEK',
]);

/**
 * The tickets a branch name, commit message or pull request title names, in the order they
 * appear, each once. Keys are upper-cased. A lower-case key counts only in text without spaces
 * (a branch name such as `feature/volt-142-add-x`): in prose, `step-2` is not a ticket.
 */
export function ticketIdsIn(text: string): ITicketIdInText[] {
	const found: { readonly at: number; readonly id: ITicketIdInText }[] = [];
	const isBranchLike = !/\s/.test(text.trim());
	const keys = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,7})(?![A-Za-z0-9])/g;
	for (let match = keys.exec(text); match; match = keys.exec(text)) {
		const [, prefix, digits] = match;
		const upper = prefix.toUpperCase();
		if (upper === 'GH') {
			found.push({ at: match.index, id: { number: String(Number(digits)) } });
			continue;
		}
		// Two letters at least before the dash: `v1-2` and `x-12` are versions and sizes.
		if (!/^[A-Za-z]{2}/.test(prefix) || KEY_STOP_LIST.has(upper) || KEY_STOP_LIST.has(upper.replace(/\d+$/, ''))) {
			continue;
		}
		if (prefix !== upper && !isBranchLike) {
			continue;
		}
		// A dotted version after it (`node-18.2`) is not a ticket.
		if (/^\.\d/.test(text.slice(match.index + match[0].length))) {
			continue;
		}
		found.push({ at: match.index, id: { key: `${upper}-${Number(digits)}` } });
	}
	const numbers = /(?<![\w&#])#(\d{1,7})(?![\w])/g;
	for (let match = numbers.exec(text); match; match = numbers.exec(text)) {
		found.push({ at: match.index, id: { number: String(Number(match[1])) } });
	}
	const seen = new Set<string>();
	return found.sort((a, b) => a.at - b.at).map(item => item.id).filter(id => {
		const name = id.key ?? `#${id.number}`;
		return !seen.has(name) && !!seen.add(name);
	});
}

/** The known ticket a branch or pull request title names: the first identifier that is one of `candidates`. */
export function matchTicketForText<T extends { readonly ref: IVoltTicketRef }>(ids: readonly ITicketIdInText[], candidates: readonly T[]): T | undefined {
	for (const id of ids) {
		const match = candidates.find(candidate => {
			const { provider, id: ticketId } = candidate.ref;
			if (provider === 'github' || provider === 'gitlab') {
				return !!id.number && ticketId === id.number;
			}
			return !!id.key && ticketId.toUpperCase() === id.key;
		});
		if (match) {
			return match;
		}
	}
	return undefined;
}

//#endregion

//#region Branch names

export const DEFAULT_TICKET_BRANCH_TEMPLATE = '{type}/{id}-{title}';
const BRANCH_MAX_CHARS = 80;

function isBug(ticket: Pick<IVoltTrackerIssue, 'labels'> & { readonly type?: string }): boolean {
	return /bug|defect|regression/i.test(ticket.type ?? '') || ticket.labels.some(label => /\b(bug|defect|regression)\b/i.test(label));
}

/** What git accepts in a ref: no spaces or `~^:?*[\`, no `..`, `//`, `@{`, no part ending in `.lock` or starting with a dot. */
function sanitizeBranch(name: string): string {
	const clean = name.normalize('NFKD')
		.replace(/[^\w./-]+/g, '-')
		.replace(/\.{2,}/g, '.')
		.replace(/-{2,}/g, '-')
		.replace(/\/{2,}/g, '/')
		.split('/').map(part => part.replace(/^[-.]+|[-.]+$/g, '').replace(/\.lock$/i, '')).filter(Boolean).join('/');
	return clean.slice(0, BRANCH_MAX_CHARS).replace(/[-./]+$/, '');
}

/**
 * The branch a ticket's work gets: `feature/VOLT-142-add-session-management` from
 * `{type}/{id}-{title}`. `{type}` is `fix` for a bug (by label or issue type), else `feature`.
 * The tracker's own suggestion (Linear's `branchName`) wins when it has one.
 */
export function ticketBranchFromTemplate(template: string, ticket: Pick<IVoltTrackerIssue, 'ref' | 'title' | 'labels'> & { readonly type?: string; readonly branchName?: string }, prefix = ''): string {
	if (ticket.branchName && /^[\w./-]+$/.test(ticket.branchName)) {
		return ticket.branchName;
	}
	// A Trello card's short link says nothing to a reader of the branch list. A key is written as its tracker writes it (`ENG-12`).
	const branchId = ticketBranchId(ticket.ref);
	const id = !branchId ? '' : ticket.ref.provider === 'shortcut' ? branchId : ticket.ref.id;
	const title = ticket.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 6).join('-').slice(0, 40);
	const filled = (template.trim() || DEFAULT_TICKET_BRANCH_TEMPLATE)
		.replace(/\{type\}/g, isBug(ticket) ? 'fix' : 'feature')
		.replace(/\{id\}/g, id)
		.replace(/\{title\}/g, title);
	return sanitizeBranch(`${prefix}${filled}`) || 'ticket';
}

//#endregion

//#region Automation

export type TrackerAutomationEvent = 'agentStarted' | 'pullRequestOpened' | 'pullRequestMerged' | 'agentFailed';

/** The user's rules (the `volt.tickets.automation.*` settings). */
export interface ITrackerRuleSwitches {
	readonly startMovesToStarted: boolean;
	readonly pullRequestLinksToTicket: boolean;
	readonly mergeMovesToDone: boolean;
	readonly failureComments: boolean;
}

export type TrackerAutomationStep =
	| { readonly kind: 'status'; readonly status: IVoltTrackerStatus }
	| { readonly kind: 'linkPullRequest' }
	| { readonly kind: 'comment' };

/** How far along a status is: a ticket only ever moves forward on its own. */
const CATEGORY_RANK: Record<VoltTicketState, number> = { open: 0, started: 1, done: 2, canceled: 2 };

/**
 * What a rule does to an issue when `event` happens in its chat. A status move goes to the first
 * status of the wanted kind among the issue's own `transitions` (Jira allows only those), and is
 * left out when the issue is already there or further, so a done ticket never moves back. A failed
 * run only ever comments: it never closes or cancels anything.
 */
export function automationFor(event: TrackerAutomationEvent, rules: ITrackerRuleSwitches, issue: Pick<IVoltTrackerIssueDetail, 'status' | 'transitions'>): TrackerAutomationStep[] {
	const moveTo = (category: 'started' | 'done'): TrackerAutomationStep[] => {
		if (CATEGORY_RANK[issue.status.category] >= CATEGORY_RANK[category]) {
			return [];
		}
		const status = issue.transitions.find(item => item.category === category && item.id !== issue.status.id);
		return status ? [{ kind: 'status', status }] : [];
	};
	switch (event) {
		case 'agentStarted': return rules.startMovesToStarted ? moveTo('started') : [];
		case 'pullRequestOpened': return rules.pullRequestLinksToTicket ? [{ kind: 'linkPullRequest' }] : [];
		case 'pullRequestMerged': return rules.mergeMovesToDone ? moveTo('done') : [];
		case 'agentFailed': return rules.failureComments ? [{ kind: 'comment' }] : [];
	}
}

//#endregion

//#region What an agent is told about an issue

/** The lines a ticket's block gains from the tracker's fuller model: status, priority, where it sits, its pull requests. */
export function trackerIssueNotes(issue: IVoltTrackerIssue & { readonly pullRequests?: IVoltTrackerIssueDetail['pullRequests'] }): string[] {
	const lines = [`Status: ${issue.status.name}`];
	if (issue.priority) {
		lines.push(`Priority: ${issue.priority.name}`);
	}
	if (issue.type) {
		lines.push(`Type: ${issue.type}`);
	}
	for (const grouping of issue.groupings) {
		lines.push(`${grouping.kind.charAt(0).toUpperCase()}${grouping.kind.slice(1)}: ${grouping.name}`);
	}
	if (issue.dueAt) {
		lines.push(`Due: ${new Date(issue.dueAt).toISOString().slice(0, 10)}`);
	}
	if (issue.pullRequests?.length) {
		lines.push(`Pull requests: ${issue.pullRequests.map(pr => `${pr.label ?? pr.title ?? ''} ${pr.url}${pr.state ? ` (${pr.state})` : ''}`.trim()).join(', ')}`);
	}
	return lines;
}

//#endregion
