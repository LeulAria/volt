/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { noteHtmlToMarkdown } from '../../common/notes/notesModel.js';
import { markdownToRichHtml } from '../scratchBoard/scratchRichText.js';
import { escapeNoteText, NOTE_SECTION_ID, sanitizeNoteHtml, setNoteHtml } from './notesRichText.js';

/**
 * A document an agent writes in a note. It first lays down an outline: the title and one grey
 * placeholder per section (`<p data-pending="s2">`, its hint). It then writes the sections one
 * by one: a placeholder gives way to the section's blocks, the first of which carries
 * `data-section="s2"`, so the section can be found and rewritten later. Both are top-level
 * blocks of the note; everything else in the note is the user's and is left as it is.
 */

export const NOTE_OUTLINE_MAX = 40;
export const NOTE_HINT_MAX = 200;

export interface INoteSection {
	readonly id: string;
	/** Still a placeholder. */
	readonly pending: boolean;
	/** A placeholder's hint, or the written section's first line. */
	readonly label: string;
}

function markerOf(el: Element): { readonly id: string; readonly pending: boolean } | undefined {
	const pending = el.getAttribute('data-pending');
	if (pending && NOTE_SECTION_ID.test(pending)) {
		return { id: pending, pending: true };
	}
	const section = el.getAttribute('data-section');
	return section && NOTE_SECTION_ID.test(section) ? { id: section, pending: false } : undefined;
}

function parse(html: string, doc: Document): HTMLElement {
	const root = doc.createElement('div');
	setNoteHtml(root, html);
	return root;
}

function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function sectionsOf(root: HTMLElement): INoteSection[] {
	const sections: INoteSection[] = [];
	const seen = new Set<string>();
	for (const el of Array.from(root.children)) {
		const marker = markerOf(el);
		if (marker && !seen.has(marker.id)) {
			seen.add(marker.id);
			sections.push({ ...marker, label: collapse(el.textContent ?? '').slice(0, NOTE_HINT_MAX) });
		}
	}
	return sections;
}

/** The note's sections in page order. */
export function noteSections(html: string, doc: Document): INoteSection[] {
	return sectionsOf(parse(html, doc));
}

function nextNumber(root: HTMLElement): number {
	return sectionsOf(root).reduce((max, section) => Math.max(max, Number(section.id.slice(1))), 0) + 1;
}

function placeholderHtml(id: string, hint: string): string {
	return `<p data-pending="${id}">${escapeNoteText(collapse(hint).slice(0, NOTE_HINT_MAX))}</p>`;
}

/** A new document: its title, a quiet line under it (the date, who writes), and the outline. */
export function noteSkeletonHtml(title: string, byline: string, outline: readonly string[]): string {
	const placeholders = outline.map((hint, i) => placeholderHtml(`s${i + 1}`, hint)).join('');
	const under = byline ? `<p><span data-color="gray" data-size="small">${escapeNoteText(byline)}</span></p>` : '';
	return sanitizeNoteHtml(`<h1>${escapeNoteText(collapse(title))}</h1>${under}${placeholders}`);
}

/** More sections to write, after what the note holds. */
export function addNoteOutline(html: string, outline: readonly string[], doc: Document): string {
	const root = parse(html, doc);
	let n = nextNumber(root);
	const added = outline.map(hint => placeholderHtml(`s${n++}`, hint)).join('');
	return sanitizeNoteHtml(root.innerHTML + added);
}

export interface INoteSectionWrite {
	readonly html: string;
	readonly sectionId: string;
	/** `filled`: a placeholder gave way to it. `rewritten`: it took a written section's place. `added`: new, at the end. */
	readonly how: 'filled' | 'rewritten' | 'added';
}

/** `"2"`, `2`, `"s2"` and `"S2"` all name section s2. */
export function normalizeSectionId(value: unknown): string | undefined {
	if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
		return `s${value}`;
	}
	if (typeof value === 'string') {
		const text = value.trim().toLowerCase();
		if (/^\d{1,4}$/.test(text)) {
			return `s${Number(text)}`;
		}
		if (NOTE_SECTION_ID.test(text)) {
			return `s${Number(text.slice(1))}`;
		}
	}
	return undefined;
}

/**
 * Writes `markdown` as section `sectionId` (a placeholder is filled, a written section rewritten),
 * or as a new section at the end when no section is named. Undefined when the note has no such section.
 */
export function writeNoteSection(html: string, sectionId: string | undefined, markdown: string, doc: Document): INoteSectionWrite | undefined {
	const root = parse(html, doc);
	const content = doc.createElement('div');
	setNoteHtml(content, markdownToRichHtml(markdown, doc));
	// A note has one title, its first line: a section's `#` heading is a heading, not a second title.
	for (const h1 of Array.from(content.querySelectorAll('h1'))) {
		const h2 = doc.createElement('h2');
		h2.append(...Array.from(h1.childNodes));
		h1.replaceWith(h2);
	}
	// What the agent wrote carries no markers of its own.
	for (const el of Array.from(content.querySelectorAll('[data-pending], [data-section]'))) {
		el.removeAttribute('data-pending');
		el.removeAttribute('data-section');
	}
	const blocks = Array.from(content.children);
	if (!blocks.length) {
		return undefined;
	}

	let how: INoteSectionWrite['how'] = 'added';
	let id = sectionId;
	let before: Element | null = null;
	if (id) {
		const children = Array.from(root.children);
		const start = children.findIndex(el => markerOf(el)?.id === id);
		if (start < 0) {
			return undefined;
		}
		how = markerOf(children[start])!.pending ? 'filled' : 'rewritten';
		// The section runs to the next section's start.
		let end = start + 1;
		while (how === 'rewritten' && end < children.length && !markerOf(children[end])) {
			end++;
		}
		before = children[end] ?? null;
		for (const el of children.slice(start, end)) {
			el.remove();
		}
	} else {
		id = `s${nextNumber(root)}`;
	}
	blocks[0].setAttribute('data-section', id);
	for (const block of blocks) {
		root.insertBefore(block, before);
	}
	return { html: sanitizeNoteHtml(root.innerHTML), sectionId: id, how };
}

/** The note as Markdown for an agent: each section under a comment naming it, placeholders as `[to write: ...]`. */
export function describeNoteForAgent(html: string, doc: Document): string {
	const root = parse(html, doc);
	const parts: string[] = [];
	let run = '';
	const flush = () => {
		const markdown = run ? noteHtmlToMarkdown(run) : '';
		if (markdown) {
			parts.push(markdown);
		}
		run = '';
	};
	for (const el of Array.from(root.children)) {
		const marker = markerOf(el);
		if (marker) {
			flush();
			parts.push(`<!-- section ${marker.id}${marker.pending ? ' (not written yet)' : ''} -->`);
			if (marker.pending) {
				parts.push(`[to write: ${collapse(el.textContent ?? '')}]`);
				continue;
			}
		}
		run += el.outerHTML;
	}
	flush();
	return parts.join('\n\n');
}
