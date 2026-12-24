/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DomSanitizerConfig, safeSetInnerHtml, sanitizeHtml } from '../../../../../base/browser/domSanitize.js';
import { liftNestedBlocks, RICH_TEXT_TAGS } from '../scratchBoard/scratchRichText.js';

/**
 * A note's HTML: the board's rich text, plus figures (an image asset, a drawing) and a few data
 * attributes that say how text looks (colour, highlight, size, typeface, alignment). Looks are
 * attributes, never inline styles, so stored notes carry no CSS.
 */

export const NOTE_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type NoteColor = typeof NOTE_COLORS[number];
export const NOTE_SIZES = ['small', 'large', 'huge'] as const;
export type NoteSize = typeof NOTE_SIZES[number];
export const NOTE_SPAN_FONTS = ['sans', 'serif', 'mono', 'hand'] as const;
export const NOTE_ALIGNS = ['left', 'center', 'right'] as const;
export type NoteAlign = typeof NOTE_ALIGNS[number];

/** A span attribute and the values it takes; `none` cancels an outer span's value. */
export const NOTE_SPAN_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
	'data-color': [...NOTE_COLORS, 'none'],
	'data-highlight': [...NOTE_COLORS, 'none'],
	'data-size': [...NOTE_SIZES, 'none'],
	'data-font': [...NOTE_SPAN_FONTS],
};

const ALIGNABLE = new Set(['P', 'H1', 'H2', 'H3', 'LI', 'BLOCKQUOTE']);
/** The blocks an agent's section can start with. */
const SECTION_STARTS = new Set(['P', 'H1', 'H2', 'H3', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'FIGURE']);
/** A section an agent outlined: `s1`, `s2`, ... */
export const NOTE_SECTION_ID = /^s\d{1,4}$/;
const ID = /^[A-Za-z0-9._-]{1,120}$/;

const NOTE_CONFIG: DomSanitizerConfig = {
	allowedTags: { override: [...RICH_TEXT_TAGS, 'figure'] },
	allowedAttributes: {
		override: [
			'href',
			{ attributeName: 'data-checked', shouldKeep: (_el, data) => data.attrValue === 'true' || data.attrValue === 'false' },
			{ attributeName: 'class', shouldKeep: (el, data) => el.tagName === 'CODE' && /^language-[\w#+.-]{1,40}$/.test(data.attrValue) },
			{ attributeName: 'align', shouldKeep: (el, data) => (el.tagName === 'TD' || el.tagName === 'TH') && /^(left|center|right)$/.test(data.attrValue) },
			...Object.entries(NOTE_SPAN_ATTRIBUTES).map(([attributeName, values]) => ({
				attributeName,
				shouldKeep: (el: Element, data: { readonly attrValue: string }) => el.tagName === 'SPAN' && values.includes(data.attrValue),
			})),
			{ attributeName: 'data-align', shouldKeep: (el, data) => ALIGNABLE.has(el.tagName) && (NOTE_ALIGNS as readonly string[]).includes(data.attrValue) },
			// An agent's document: a section still to be written (its hint in grey brackets), and where a written one starts.
			{ attributeName: 'data-pending', shouldKeep: (el, data) => el.tagName === 'P' && NOTE_SECTION_ID.test(data.attrValue) },
			{ attributeName: 'data-section', shouldKeep: (el, data) => SECTION_STARTS.has(el.tagName) && NOTE_SECTION_ID.test(data.attrValue) },
			{ attributeName: 'data-asset', shouldKeep: (el, data) => el.tagName === 'FIGURE' && ID.test(data.attrValue) },
			{ attributeName: 'data-mime', shouldKeep: (el, data) => el.tagName === 'FIGURE' && /^image\/[a-z0-9.+-]{1,40}$/.test(data.attrValue) },
			{ attributeName: 'data-board', shouldKeep: (el, data) => el.tagName === 'FIGURE' && ID.test(data.attrValue) },
			{ attributeName: 'data-width', shouldKeep: (el, data) => el.tagName === 'FIGURE' && /^\d{2,4}$/.test(data.attrValue) },
		],
	},
	allowedLinkProtocols: { override: ['http', 'https', 'mailto'] },
};

export function sanitizeNoteHtml(html: string): string {
	return sanitizeHtml(html, NOTE_CONFIG).toString();
}

/** Note HTML for insertHTML: the window only takes TrustedHTML there. */
export function trustedNoteHtml(html: string): TrustedHTML {
	return sanitizeHtml(html, NOTE_CONFIG);
}

export function setNoteHtml(node: HTMLElement, html: string): void {
	safeSetInnerHtml(node, html, NOTE_CONFIG);
}

const INLINE_RENAMES: Readonly<Record<string, string>> = { B: 'strong', I: 'em', STRIKE: 's', DEL: 's' };
const BLOCKS = new Set(['P', 'UL', 'OL', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'DIV', 'FIGURE']);

function rename(el: Element, tag: string): Element {
	const next = el.ownerDocument.createElement(tag);
	for (const attr of Array.from(el.attributes)) {
		next.setAttribute(attr.name, attr.value);
	}
	while (el.firstChild) {
		next.appendChild(el.firstChild);
	}
	el.replaceWith(next);
	return next;
}

function unwrap(el: Element): void {
	while (el.firstChild) {
		el.parentNode?.insertBefore(el.firstChild, el);
	}
	el.remove();
}

/**
 * The page as stored HTML. Works on a copy: what the page draws inside figures (the picture, its
 * handles) is left out, contenteditable's own tags become the stored ones, and loose text at the
 * top level goes into paragraphs.
 */
export function serializeNoteDom(page: HTMLElement): string {
	const root = page.cloneNode(true) as HTMLElement;
	for (const figure of Array.from(root.querySelectorAll('figure'))) {
		figure.replaceChildren();
	}
	for (const el of Array.from(root.querySelectorAll('*')).reverse()) {
		const tag = el.tagName;
		if (INLINE_RENAMES[tag]) {
			rename(el, INLINE_RENAMES[tag]);
		} else if (tag === 'FONT' || (tag === 'SPAN' && !Object.keys(NOTE_SPAN_ATTRIBUTES).some(name => el.hasAttribute(name)))) {
			unwrap(el);
		} else if (tag === 'DIV') {
			if (Array.from(el.children).some(child => BLOCKS.has(child.tagName))) {
				unwrap(el);
			} else {
				rename(el, 'p');
			}
		}
	}
	liftNestedBlocks(root);
	// A figure that ended up in a paragraph (typed around, pasted into) stands on its own.
	for (const figure of Array.from(root.querySelectorAll('p figure, h1 figure, h2 figure, h3 figure'))) {
		const block = figure.closest('p, h1, h2, h3');
		block?.parentNode?.insertBefore(figure, block.nextSibling);
	}
	// Splitting a line (Enter) copies its attributes: a section starts once, at its first block.
	const seen = new Set<string>();
	for (const el of Array.from(root.querySelectorAll('[data-pending], [data-section]'))) {
		const name = el.hasAttribute('data-pending') ? 'data-pending' : 'data-section';
		const id = el.getAttribute(name) ?? '';
		if (el.parentElement !== root || seen.has(id)) {
			el.removeAttribute('data-pending');
			el.removeAttribute('data-section');
		} else {
			seen.add(id);
		}
	}
	const doc = root.ownerDocument;
	let run: HTMLElement | undefined;
	for (const node of Array.from(root.childNodes)) {
		if (node.nodeType === Node.ELEMENT_NODE && BLOCKS.has((node as Element).tagName)) {
			run = undefined;
		} else if (node.nodeType === Node.TEXT_NODE && !run && !(node.textContent ?? '').trim()) {
			node.remove();
		} else {
			if (!run) {
				run = doc.createElement('p');
				root.insertBefore(run, node);
			}
			run.appendChild(node);
		}
	}
	const html = sanitizeNoteHtml(root.innerHTML);
	return isBlankNoteHtml(html) ? '' : html;
}

/** Nothing but empty lines. */
export function isBlankNoteHtml(html: string): boolean {
	return !/<(figure|hr|img|table)\b/i.test(html) && !html.replace(/<[^>]*>/g, '').replace(/&nbsp;|\u200B/g, '').trim();
}

export function escapeNoteText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function imageFigureHtml(assetId: string, mime: string, width?: number): string {
	return `<figure data-asset="${escapeNoteText(assetId)}" data-mime="${escapeNoteText(mime)}"${width ? ` data-width="${Math.round(width)}"` : ''}></figure>`;
}

export function drawingFigureHtml(boardId: string): string {
	return `<figure data-board="${escapeNoteText(boardId)}"></figure>`;
}
