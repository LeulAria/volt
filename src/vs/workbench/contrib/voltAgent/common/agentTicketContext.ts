/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A ticket's context: one history of the work on it, compiled from every chat that worked on it.
 * Agents record what matters with `log_ticket` (a decision, a finding, a blocker, a step, a
 * hand-off); Volt adds what it knows on its own (a chat started or ended, a pull request opened or
 * merged, a file the work produced). Pure: the issue page and `read_ticket` both draw from it.
 */

/** What an agent records with `log_ticket`. */
export type TicketLogKind = 'decision' | 'step' | 'finding' | 'blocker' | 'handoff';

export const TICKET_LOG_KINDS: readonly TicketLogKind[] = ['decision', 'step', 'finding', 'blocker', 'handoff'];

/** At most this long, so the log reads as a log. */
export const TICKET_LOG_TITLE_MAX = 140;
export const TICKET_LOG_DETAIL_MAX = 800;
export const TICKET_LOG_FILES_MAX = 20;

/** One line an agent recorded about a ticket. Stored as one JSON line. */
export interface ITicketLogEntry {
	readonly id: string;
	/** The ticket it is about (`ticketKey`), as linked when it was recorded. */
	readonly ticketKey: string;
	readonly chatId: string;
	readonly at: number;
	readonly kind: TicketLogKind;
	/** One line: what was decided, found or done. */
	readonly title: string;
	/** Why, and what was weighed: a few sentences at most. */
	readonly detail?: string;
	/** Files it is about, relative to the project. */
	readonly files?: readonly string[];
}

/** Everything the Context tab lists: what agents recorded, and what Volt saw happen. */
export type TicketContextKind = TicketLogKind | 'started' | 'finished' | 'failed' | 'pr' | 'merged' | 'artifact';

export const TICKET_CONTEXT_KINDS: readonly TicketContextKind[] = ['decision', 'step', 'finding', 'blocker', 'handoff', 'started', 'finished', 'failed', 'pr', 'merged', 'artifact'];

export interface ITicketContextItem {
	readonly id: string;
	readonly at: number;
	readonly kind: TicketContextKind;
	/** The chat it came from; absent for a pull request no chat on the ticket linked. */
	readonly chatId?: string;
	readonly title: string;
	readonly detail?: string;
	readonly files?: readonly string[];
	/** Where it opens: a pull request's page, an artifact's file. */
	readonly url?: string;
	/** `agent`: recorded with log_ticket; `volt`: seen by Volt. */
	readonly source: 'agent' | 'volt';
}

/** A chat on the ticket, as the compile reads it. */
export interface ITicketContextChat {
	readonly id: string;
	readonly title: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	/** `running`, `idle`, `failed`, `interrupted`, ... (the history's status). */
	readonly status: string;
	readonly turnCount: number;
	readonly model?: string;
	/** How its last reply starts. */
	readonly summary?: string;
}

export interface ITicketContextPullRequest {
	readonly key: string;
	readonly number: number;
	readonly url: string;
	readonly title?: string;
	/** `open`, `draft`, `merged`, `closed`. */
	readonly state?: string;
	readonly linkedAt: number;
	readonly createdAt?: number;
	readonly mergedAt?: number;
	readonly chatId?: string;
}

export interface ITicketContextArtifact {
	readonly id: string;
	readonly name: string;
	readonly kind: string;
	readonly path: string;
	readonly createdAt: number;
	readonly chatId?: string;
}

export interface ITicketContextInputs {
	readonly log: readonly ITicketLogEntry[];
	readonly chats: readonly ITicketContextChat[];
	readonly pullRequests: readonly ITicketContextPullRequest[];
	readonly artifacts: readonly ITicketContextArtifact[];
}

const FAILED = new Set(['failed', 'error']);
const ENDED = new Set(['idle', 'done', 'completed', 'stopped', 'interrupted', 'failed', 'error']);

/** Every item, newest first; ties keep agents' lines above Volt's. */
export function compileTicketContext(inputs: ITicketContextInputs): ITicketContextItem[] {
	const items: ITicketContextItem[] = [];
	for (const entry of inputs.log) {
		items.push({ id: `log:${entry.id}`, at: entry.at, kind: entry.kind, chatId: entry.chatId, title: entry.title, detail: entry.detail, files: entry.files, source: 'agent' });
	}
	for (const chat of inputs.chats) {
		items.push({ id: `start:${chat.id}`, at: chat.createdAt, kind: 'started', chatId: chat.id, title: chat.title, detail: chat.model, source: 'volt' });
		// A chat that has run and is not running now ended at its last update.
		if (chat.turnCount > 0 && ENDED.has(chat.status) && chat.updatedAt > chat.createdAt) {
			const failed = FAILED.has(chat.status);
			items.push({ id: `end:${chat.id}`, at: chat.updatedAt, kind: failed ? 'failed' : 'finished', chatId: chat.id, title: chat.title, detail: chat.summary, source: 'volt' });
		}
	}
	for (const pr of inputs.pullRequests) {
		const title = pr.title ? `#${pr.number} ${pr.title}` : `#${pr.number}`;
		items.push({ id: `pr:${pr.key}`, at: pr.createdAt ?? pr.linkedAt, kind: 'pr', chatId: pr.chatId, title, url: pr.url, source: 'volt' });
		if (pr.mergedAt) {
			items.push({ id: `merged:${pr.key}`, at: pr.mergedAt, kind: 'merged', chatId: pr.chatId, title, url: pr.url, source: 'volt' });
		}
	}
	for (const artifact of inputs.artifacts) {
		items.push({ id: `artifact:${artifact.id}`, at: artifact.createdAt, kind: 'artifact', chatId: artifact.chatId, title: artifact.name, detail: artifact.kind, url: artifact.path, files: [artifact.path], source: 'volt' });
	}
	return items.sort((a, b) => b.at - a.at || (a.source === b.source ? 0 : a.source === 'agent' ? -1 : 1) || a.id.localeCompare(b.id));
}

export interface ITicketContextFilter {
	/** Only these chats (items with no chat stay out). Undefined or empty: every chat. */
	readonly chats?: ReadonlySet<string>;
	/** Only these kinds. Undefined or empty: every kind. */
	readonly kinds?: ReadonlySet<TicketContextKind>;
	/** Only items at or after this time. */
	readonly since?: number;
	/** Words that must all appear in the title, detail or files. */
	readonly text?: string;
}

export function filterTicketContext(items: readonly ITicketContextItem[], filter: ITicketContextFilter): ITicketContextItem[] {
	const words = (filter.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
	return items.filter(item => {
		if (filter.chats?.size && (!item.chatId || !filter.chats.has(item.chatId))) {
			return false;
		}
		if (filter.kinds?.size && !filter.kinds.has(item.kind)) {
			return false;
		}
		if (filter.since !== undefined && item.at < filter.since) {
			return false;
		}
		if (words.length) {
			const haystack = [item.title, item.detail, ...(item.files ?? [])].filter(Boolean).join(' ').toLowerCase();
			return words.every(word => haystack.includes(word));
		}
		return true;
	});
}

/** The kinds an agent records, for a "Decisions only" view. */
export function isRecordedKind(kind: TicketContextKind): kind is TicketLogKind {
	return (TICKET_LOG_KINDS as readonly string[]).includes(kind);
}

/** A log entry as checked from the tool's arguments; a string says what is wrong. */
export function parseTicketLogInput(input: unknown): { readonly kind: TicketLogKind; readonly title: string; readonly detail?: string; readonly files?: readonly string[]; readonly ticket?: string } | string {
	if (!input || typeof input !== 'object') {
		return 'log_ticket takes an object: { kind, title, detail?, files?, ticket? }.';
	}
	const args = input as Record<string, unknown>;
	const kind = typeof args.kind === 'string' ? args.kind : 'decision';
	if (!(TICKET_LOG_KINDS as readonly string[]).includes(kind)) {
		return `kind must be one of ${TICKET_LOG_KINDS.join(', ')}.`;
	}
	const title = typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim() : '';
	if (!title) {
		return 'title is required: one line saying what was decided, found or done.';
	}
	const detail = typeof args.detail === 'string' ? args.detail.trim() : '';
	const files = Array.isArray(args.files) ? args.files.filter((file): file is string => typeof file === 'string' && !!file.trim()).map(file => file.trim()).slice(0, TICKET_LOG_FILES_MAX) : [];
	const ticket = typeof args.ticket === 'string' && args.ticket.trim() ? args.ticket.trim() : undefined;
	return {
		kind: kind as TicketLogKind,
		title: clipText(title, TICKET_LOG_TITLE_MAX),
		...(detail ? { detail: clipText(detail, TICKET_LOG_DETAIL_MAX) } : {}),
		...(files.length ? { files } : {}),
		...(ticket ? { ticket } : {}),
	};
}

function clipText(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/** The latest recorded lines as plain text for `read_ticket`, so a new agent starts from what earlier ones decided. */
export function ticketLogDigest(entries: readonly ITicketLogEntry[], chatTitle: (chatId: string) => string | undefined, max = 12): string | undefined {
	const recent = [...entries].sort((a, b) => b.at - a.at).slice(0, max);
	if (!recent.length) {
		return undefined;
	}
	const lines = recent.reverse().map(entry => {
		const from = chatTitle(entry.chatId);
		const when = new Date(entry.at).toISOString().slice(0, 16).replace('T', ' ');
		return `- ${when} ${entry.kind}: ${entry.title}${entry.detail ? ` (${entry.detail.replace(/\s+/g, ' ')})` : ''}${from ? ` [${from}]` : ''}`;
	});
	return `What agents recorded on this ticket (log_ticket), oldest first:\n${lines.join('\n')}`;
}

/** Lines that are not a whole entry are skipped, so one bad write never loses the rest. */
export function parseTicketLog(content: string): ITicketLogEntry[] {
	const entries: ITicketLogEntry[] = [];
	for (const line of content.split('\n')) {
		if (!line.trim()) {
			continue;
		}
		try {
			const value = JSON.parse(line) as Partial<ITicketLogEntry>;
			if (typeof value.id === 'string' && typeof value.ticketKey === 'string' && typeof value.chatId === 'string' && typeof value.at === 'number'
				&& typeof value.title === 'string' && (TICKET_LOG_KINDS as readonly string[]).includes(value.kind as string)) {
				entries.push({
					id: value.id, ticketKey: value.ticketKey, chatId: value.chatId, at: value.at, kind: value.kind as TicketLogKind, title: value.title,
					...(typeof value.detail === 'string' ? { detail: value.detail } : {}),
					...(Array.isArray(value.files) ? { files: value.files.filter((file): file is string => typeof file === 'string') } : {}),
				});
			}
		} catch {
			// a torn line
		}
	}
	return entries;
}
