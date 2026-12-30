/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { findTerms, termShare } from './agentFleet.js';
import { FLEET_FIND_KINDS } from './agentThreadTools.js';

/**
 * What `fleet_find` searches besides chats (tickets, notes, artifacts and the rest), and the
 * detail `volt_read` returns. Pure: ranking and the text agents read.
 */

export type FleetFindKind = typeof FLEET_FIND_KINDS[number];
export type FleetItemKind = Exclude<FleetFindKind, 'chat'>;

/** Lines fleet_find adds for these kinds, over all of them. */
export const MAX_FLEET_ITEMS = 10;
/** Characters of detail one volt_read returns. */
export const VOLT_READ_CHARS = 12_000;

const KIND_LABEL: Readonly<Record<FleetItemKind, string>> = {
	ticket: 'ticket', artifact: 'artifact', note: 'note', automation: 'automation', projectSpace: 'project', memory: 'memory', skill: 'skill',
};

export interface IFleetItem {
	readonly kind: FleetItemKind;
	/** Its `volt://` link: what volt_read opens. */
	readonly link: string;
	readonly title: string;
	/** Names that mean exactly this item: ids, a ticket's `ENG-12`, a project's `#handle`, a file path. */
	readonly names?: readonly string[];
	/** What else it says: an excerpt, a description, labels. */
	readonly text?: string;
	/** Its whole text, matched but not shown. */
	readonly body?: string;
	/** The state in the words of its own page ("In Review", "paused"). */
	readonly state?: string;
	/** It is open, running or switched on: ranked above one that is over. */
	readonly live?: boolean;
	/** When it last changed. */
	readonly at?: number;
}

/** The kinds a call asks for; every kind when it names none. */
export function parseFindKinds(value: unknown): ReadonlySet<FleetFindKind> | { readonly error: string } {
	if (value === undefined || value === null || (Array.isArray(value) && !value.length)) {
		return new Set(FLEET_FIND_KINDS);
	}
	const asked = Array.isArray(value) ? value : [value];
	const kinds = new Set<FleetFindKind>();
	for (const item of asked) {
		const kind = FLEET_FIND_KINDS.find(candidate => candidate === item);
		if (!kind) {
			return { error: `Unknown kind ${JSON.stringify(item)}. kinds: ${FLEET_FIND_KINDS.join(', ')}.` };
		}
		kinds.add(kind);
	}
	return kinds;
}

const plainName = (text: string) => text.trim().toLowerCase().replace(/\\/g, '/').replace(/^#/, '');

/** Whether a request names the item outright: its link, or one of its names as the whole request or a word of it. */
function namesExactly(item: IFleetItem, query: string): boolean {
	const whole = plainName(query);
	if (!whole) {
		return false;
	}
	const names = new Set([item.link, item.title, ...(item.names ?? [])].map(plainName).filter(Boolean));
	if (names.has(whole)) {
		return true;
	}
	return query.split(/\s+/).some(raw => {
		const word = raw.replace(/^[("'`[<]+|[)"'`\]>,;:!?.]+$/g, '');
		// An everyday word ("notes", "fix") is not a name, unless written as one (`#web`, `#12`).
		return (word.startsWith('#') || findTerms(word).length > 0) && names.has(plainName(word));
	});
}

/**
 * How relevant an item is to a request; 0 when it does not match. A name written out wins over any
 * wording; then words in the title, words in the text, and among equals what is live and recent.
 */
export function scoreItem(item: IFleetItem, query: string, now: number): number {
	const terms = findTerms(query);
	const words = 3 * termShare(item.title, terms) + 1.5 * termShare(`${item.text ?? ''} ${(item.names ?? []).join(' ')} ${item.body ?? ''}`, terms);
	const match = (namesExactly(item, query) ? 10 : 0) + words;
	return match ? match + standing(item, now) : 0;
}

/** Live and recent, 0-1.5. */
function standing(item: IFleetItem, now: number): number {
	const recency = item.at === undefined ? 0 : Math.max(0, 1 - Math.max(0, now - item.at) / 86_400_000 / 30);
	return (item.live ? 0.75 : 0) + 0.75 * recency;
}

export interface IRankedItem {
	readonly item: IFleetItem;
	readonly score: number;
}

/** The items that answer a request, best first, at most {@link MAX_FLEET_ITEMS}. Without a request (only kinds): the live and recent ones. */
export function rankItems(items: readonly IFleetItem[], query: string, now: number, limit = MAX_FLEET_ITEMS): { readonly shown: readonly IRankedItem[]; readonly total: number } {
	const asked = !!query.trim();
	const ranked = items
		.map(item => ({ item, score: asked ? scoreItem(item, query, now) : standing(item, now) }))
		.filter(entry => !asked || entry.score > 0)
		.sort((a, b) => b.score - a.score || (b.item.at ?? 0) - (a.item.at ?? 0) || a.item.title.localeCompare(b.item.title));
	return { shown: ranked.slice(0, Math.max(0, Math.min(limit, MAX_FLEET_ITEMS))), total: ranked.length };
}

const oneLine = (text: string, chars: number) => {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > chars ? `${flat.slice(0, chars - 1).trimEnd()}…` : flat;
};

/** One item on one line: kind, title as its link, state, what it says, score. */
export function describeItem({ item, score }: IRankedItem): string {
	const title = oneLine(item.title, 100).replace(/[[\]]/g, '') || 'Untitled';
	return [
		`- ${KIND_LABEL[item.kind]} [${title}](${item.link})`,
		item.state ? oneLine(item.state, 40) : '',
		item.text ? oneLine(item.text, 140) : '',
		`score ${score.toFixed(1)}`,
	].filter(Boolean).join(' · ');
}

/** Detail cut to what one call may return, saying how much is missing and how to get it. */
export function capDetail(text: string, more: string, limit = VOLT_READ_CHARS): string {
	const trimmed = text.trim();
	if (trimmed.length <= limit) {
		return trimmed;
	}
	const note = `\n\n[Cut: ${limit.toLocaleString('en-US')} of ${trimmed.length.toLocaleString('en-US')} characters. ${more}]`;
	return `${trimmed.slice(0, Math.max(0, limit - note.length)).trimEnd()}${note}`;
}

/** The lines of a file a link names (`#L12-L20`), or all of them. */
export function linesOf(text: string, line?: number, endLine?: number): string {
	return line ? text.split(/\r?\n/).slice(line - 1, endLine ?? line).join('\n') : text;
}
