/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { htmlToMarkdown, htmlToPlainText } from '../scratchBoard/scratchHtml.js';

/**
 * Notes: rich-text pages kept in the user's profile. A note's first line is its title, as in
 * Apple Notes. Its body is the board's rich-text HTML plus two kinds of figure: an image (an
 * asset file) and a drawing (a Scratch board).
 */

/** A plan card a note was opened from: edits in the note go back to that card. */
export interface INotePlanLink {
	readonly sessionId: string;
	/** The plan block's id in the chat. */
	readonly blockId: string;
	readonly name?: string;
}

export type NoteFont = 'sans' | 'serif' | 'mono' | 'hand';
export const NOTE_FONTS: readonly NoteFont[] = ['sans', 'serif', 'mono', 'hand'];

export interface INoteMeta {
	readonly id: string;
	readonly title: string;
	/** The first words after the title. */
	readonly excerpt: string;
	readonly created: number;
	readonly edited: number;
	readonly pinned?: boolean;
	/** The page's typeface; sans when unset. */
	readonly font?: NoteFont;
	readonly plan?: INotePlanLink;
	/** The chat whose agent wrote it (note_write): that chat's later writes go to this note. */
	readonly sessionId?: string;
	/** When it was moved to the trash; kept as a tombstone so other windows drop it too. */
	readonly deleted?: number;
}

export interface INotesIndex {
	readonly version: 1;
	readonly notes: readonly INoteMeta[];
	readonly lastOpened?: string;
}

export interface INoteDocument {
	readonly version: 1;
	readonly id: string;
	readonly html: string;
	readonly updated: number;
}

export const NOTE_TITLE_MAX = 120;
export const NOTE_EXCERPT_MAX = 160;
const TOMBSTONE_DAYS = 30;
const DAY_MS = 86_400_000;

export function emptyNotesIndex(): INotesIndex {
	return { version: 1, notes: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePlan(value: unknown): INotePlanLink | undefined {
	if (!isRecord(value) || typeof value.sessionId !== 'string' || typeof value.blockId !== 'string' || !value.sessionId || !value.blockId) {
		return undefined;
	}
	return { sessionId: value.sessionId, blockId: value.blockId, ...(typeof value.name === 'string' && value.name ? { name: value.name } : {}) };
}

function parseMeta(value: unknown): INoteMeta | undefined {
	if (!isRecord(value) || typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value.id)) {
		return undefined;
	}
	const created = typeof value.created === 'number' && isFinite(value.created) ? value.created : 0;
	const edited = typeof value.edited === 'number' && isFinite(value.edited) ? value.edited : created;
	const font = NOTE_FONTS.find(f => f === value.font);
	const plan = parsePlan(value.plan);
	return {
		id: value.id,
		title: typeof value.title === 'string' ? value.title.slice(0, NOTE_TITLE_MAX) : '',
		excerpt: typeof value.excerpt === 'string' ? value.excerpt.slice(0, NOTE_EXCERPT_MAX) : '',
		created,
		edited,
		...(value.pinned === true ? { pinned: true } : {}),
		...(font && font !== 'sans' ? { font } : {}),
		...(plan ? { plan } : {}),
		...(typeof value.sessionId === 'string' && value.sessionId ? { sessionId: value.sessionId.slice(0, 200) } : {}),
		...(typeof value.deleted === 'number' && isFinite(value.deleted) ? { deleted: value.deleted } : {}),
	};
}

/** The index as read from disk; anything unreadable in it is left out. */
export function parseNotesIndex(value: unknown): INotesIndex {
	if (!isRecord(value) || !Array.isArray(value.notes)) {
		return emptyNotesIndex();
	}
	const seen = new Set<string>();
	const notes: INoteMeta[] = [];
	for (const raw of value.notes) {
		const meta = parseMeta(raw);
		if (meta && !seen.has(meta.id)) {
			seen.add(meta.id);
			notes.push(meta);
		}
	}
	return { version: 1, notes, ...(typeof value.lastOpened === 'string' ? { lastOpened: value.lastOpened } : {}) };
}

/** The later change of one note in two windows: a deletion wins over an edit made before it. */
function newer(a: INoteMeta, b: INoteMeta): INoteMeta {
	const stamp = (m: INoteMeta) => Math.max(m.edited, m.deleted ?? 0);
	return stamp(b) > stamp(a) ? b : a;
}

/**
 * Ours with another window's copy merged in: notes only they have are added, a note both have
 * keeps its later change. Old tombstones are dropped.
 */
export function mergeNotesIndex(ours: INotesIndex, theirs: INotesIndex, now: number): INotesIndex {
	const byId = new Map<string, INoteMeta>();
	for (const meta of ours.notes) {
		byId.set(meta.id, meta);
	}
	for (const meta of theirs.notes) {
		const mine = byId.get(meta.id);
		byId.set(meta.id, mine ? newer(mine, meta) : meta);
	}
	const notes = [...byId.values()].filter(meta => !meta.deleted || now - meta.deleted < TOMBSTONE_DAYS * DAY_MS);
	const lastOpened = ours.lastOpened ?? theirs.lastOpened;
	return { version: 1, notes, ...(lastOpened ? { lastOpened } : {}) };
}

export function parseNoteDocument(value: unknown, id: string): INoteDocument | undefined {
	if (!isRecord(value) || typeof value.html !== 'string') {
		return undefined;
	}
	return { version: 1, id, html: value.html, updated: typeof value.updated === 'number' ? value.updated : 0 };
}

/** Figures have no text of their own: a word stands in for them where a note is read as text. */
function figuresAsText(html: string, image: string, drawing: string): string {
	return html.replace(/<figure\b([^>]*)>[\s\S]*?<\/figure>/gi, (_all, attrs: string) => `<p>${/data-board=/.test(attrs) ? drawing : image}</p>`);
}

function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** A note's title (its first line with text) and the words after it. */
export function noteTitleAndExcerpt(html: string): { readonly title: string; readonly excerpt: string } {
	const lines = htmlToPlainText(figuresAsText(html, '', '')).split('\n').map(collapse).filter(Boolean);
	const title = (lines[0] ?? '').slice(0, NOTE_TITLE_MAX);
	const excerpt = lines.slice(1).join(' ').slice(0, NOTE_EXCERPT_MAX);
	return { title, excerpt };
}

/** A note (or a part of one) as Markdown, for a chat or a plan. */
export function noteHtmlToMarkdown(html: string): string {
	return htmlToMarkdown(figuresAsText(html, '[image]', '[drawing]')).trim();
}

export type NoteGroupId = 'pinned' | 'today' | 'yesterday' | 'week' | 'month' | 'older';

/** The list's sections, as Apple Notes has them. */
export function noteGroup(meta: INoteMeta, now: number): NoteGroupId {
	if (meta.pinned) {
		return 'pinned';
	}
	const startOfDay = new Date(now);
	startOfDay.setHours(0, 0, 0, 0);
	const today = startOfDay.getTime();
	if (meta.edited >= today) {
		return 'today';
	}
	if (meta.edited >= today - DAY_MS) {
		return 'yesterday';
	}
	if (meta.edited >= today - 7 * DAY_MS) {
		return 'week';
	}
	if (meta.edited >= today - 30 * DAY_MS) {
		return 'month';
	}
	return 'older';
}

const GROUP_ORDER: readonly NoteGroupId[] = ['pinned', 'today', 'yesterday', 'week', 'month', 'older'];

/** Live notes matching `query` (in the title or the excerpt), newest first, in their sections. */
export function groupNotes(index: INotesIndex, query: string, now: number): { readonly group: NoteGroupId; readonly notes: readonly INoteMeta[] }[] {
	const needle = query.trim().toLowerCase();
	const live = index.notes
		.filter(meta => !meta.deleted && (!needle || meta.title.toLowerCase().includes(needle) || meta.excerpt.toLowerCase().includes(needle)))
		.sort((a, b) => b.edited - a.edited || a.id.localeCompare(b.id));
	const groups = new Map<NoteGroupId, INoteMeta[]>();
	for (const meta of live) {
		const group = noteGroup(meta, now);
		const list = groups.get(group);
		if (list) {
			list.push(meta);
		} else {
			groups.set(group, [meta]);
		}
	}
	return GROUP_ORDER.filter(group => groups.has(group)).map(group => ({ group, notes: groups.get(group)! }));
}

export type NoteTextCase = 'upper' | 'lower' | 'title' | 'sentence';

/** `text` in another letter case. Title case capitalizes each word; sentence case each sentence's first letter. */
export function applyTextCase(text: string, mode: NoteTextCase): string {
	switch (mode) {
		case 'upper':
			return text.toLocaleUpperCase();
		case 'lower':
			return text.toLocaleLowerCase();
		case 'title':
			return text.toLocaleLowerCase().replace(/(^|[\s\-/([{"'\u201C\u2018])(\p{L})/gu, (_all, lead: string, letter: string) => lead + letter.toLocaleUpperCase());
		case 'sentence':
			return text.toLocaleLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_all, lead: string, letter: string) => lead + letter.toLocaleUpperCase());
	}
}
