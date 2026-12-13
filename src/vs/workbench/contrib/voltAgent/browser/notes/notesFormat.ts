/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../../base/browser/dom.js';
import { applyTextCase, NoteTextCase } from '../../common/notes/notesModel.js';
import { NoteAlign, setNoteHtml, trustedNoteHtml } from './notesRichText.js';

export type NoteBlockStyle = 'title' | 'heading' | 'subheading' | 'body' | 'mono' | 'quote';
export type NoteMark = 'bold' | 'italic' | 'underline' | 'strike' | 'code';
export type NoteList = 'bullets' | 'numbers' | 'checklist';

const BLOCK_TAGS: Readonly<Record<NoteBlockStyle, string>> = { title: 'h1', heading: 'h2', subheading: 'h3', body: 'p', mono: 'pre', quote: 'blockquote' };
const TAG_STYLES: Readonly<Record<string, NoteBlockStyle>> = { H1: 'title', H2: 'heading', H3: 'subheading', P: 'body', PRE: 'mono', BLOCKQUOTE: 'quote' };
const BLOCK_SELECTOR = 'p, h1, h2, h3, li, blockquote, pre';
/** A typeface no page has: fontName leaves it on what it wraps, so the wrappers can be found again. */
const MARKER_FACE = 'volt-note-marker';

/** What the toolbar shows as on for the selection. */
export interface INoteFormatState {
	readonly block: NoteBlockStyle;
	readonly marks: ReadonlySet<NoteMark>;
	readonly list: NoteList | undefined;
	readonly align: NoteAlign;
	readonly link: string | undefined;
	readonly hasSelection: boolean;
}

/**
 * Formatting for a note page (a contenteditable). Marks, block styles and lists go through the
 * editing commands, so they undo with Cmd+Z; colours, sizes, typefaces, alignment and letter case
 * are set on the page directly.
 */
export class NoteFormatter {

	constructor(private readonly page: HTMLElement) { }

	private get doc(): Document {
		return this.page.ownerDocument;
	}

	/** The selection when all of it is in the page. */
	range(): Range | undefined {
		const selection = getWindow(this.page).getSelection();
		if (!selection || !selection.rangeCount) {
			return undefined;
		}
		const range = selection.getRangeAt(0);
		return this.page.contains(range.startContainer) && this.page.contains(range.endContainer) ? range : undefined;
	}

	select(range: Range): void {
		const selection = getWindow(this.page).getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
	}

	private element(node: Node | null): Element | null {
		return node && node.nodeType !== Node.ELEMENT_NODE ? node.parentElement : node as Element | null;
	}

	private blockOf(node: Node | null): HTMLElement | null {
		const block = this.element(node)?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
		return block && this.page.contains(block) ? block : null;
	}

	/** The blocks the selection touches, in page order. */
	private selectedBlocks(range: Range): HTMLElement[] {
		const blocks = Array.from(this.page.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(block => range.intersectsNode(block));
		// A list item's own blocks stand for it.
		return blocks.filter(block => !blocks.some(other => other !== block && block.contains(other)));
	}

	state(): INoteFormatState {
		const range = this.range();
		const marks = new Set<NoteMark>();
		const doc = this.doc;
		const query = (command: string) => {
			try {
				return doc.queryCommandState(command);
			} catch {
				return false;
			}
		};
		if (!range) {
			return { block: 'body', marks, list: undefined, align: 'left', link: undefined, hasSelection: false };
		}
		// A heading is bold by its style, not by a mark.
		if (query('bold') && !this.element(range.startContainer)?.closest('h1, h2, h3, th')) {
			marks.add('bold');
		}
		if (query('italic')) {
			marks.add('italic');
		}
		if (query('underline')) {
			marks.add('underline');
		}
		if (query('strikeThrough')) {
			marks.add('strike');
		}
		const start = this.element(range.startContainer);
		if (start?.closest('code') && !start.closest('pre')) {
			marks.add('code');
		}
		const block = this.blockOf(range.startContainer);
		const item = start?.closest('li');
		const list: NoteList | undefined = item && this.page.contains(item)
			? item.hasAttribute('data-checked') ? 'checklist' : item.parentElement?.tagName === 'OL' ? 'numbers' : 'bullets'
			: undefined;
		const styled = start?.closest('h1, h2, h3, pre, blockquote');
		const align = block?.getAttribute('data-align');
		return {
			block: styled && this.page.contains(styled) ? TAG_STYLES[styled.tagName] ?? 'body' : 'body',
			marks,
			list,
			align: align === 'center' || align === 'right' ? align : 'left',
			link: start?.closest('a')?.getAttribute('href') ?? undefined,
			hasSelection: !range.collapsed,
		};
	}

	private exec(command: string, value?: string): void {
		this.page.focus({ preventScroll: true });
		this.doc.execCommand(command, false, value);
	}

	toggleMark(mark: NoteMark): void {
		switch (mark) {
			case 'bold': this.exec('bold'); break;
			case 'italic': this.exec('italic'); break;
			case 'underline': this.exec('underline'); break;
			case 'strike': this.exec('strikeThrough'); break;
			case 'code': this.toggleCode(); break;
		}
	}

	private toggleCode(): void {
		const range = this.range();
		if (!range) {
			return;
		}
		const inside = this.element(range.startContainer)?.closest('code');
		if (inside && !inside.closest('pre')) {
			const text = this.doc.createTextNode(inside.textContent ?? '');
			inside.replaceWith(text);
			const next = this.doc.createRange();
			next.selectNodeContents(text);
			this.select(next);
			return;
		}
		if (range.collapsed) {
			return;
		}
		const text = range.toString();
		this.exec('insertHTML', trustedNoteHtml(`<code>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`) as unknown as string);
	}

	setBlockStyle(style: NoteBlockStyle): void {
		const range = this.range();
		if (!range) {
			return;
		}
		// A list item takes no heading: the list is undone first.
		const item = this.element(range.startContainer)?.closest('li');
		if (item && this.page.contains(item)) {
			this.exec(item.parentElement?.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList');
		}
		this.exec('formatBlock', BLOCK_TAGS[style]);
	}

	toggleList(list: NoteList): void {
		const range = this.range();
		if (!range) {
			return;
		}
		const current = this.state().list;
		const items = () => {
			const live = this.range();
			return live ? Array.from(this.page.querySelectorAll('li')).filter(li => live.intersectsNode(li)) : [];
		};
		if (current === list) {
			for (const li of items()) {
				li.removeAttribute('data-checked');
			}
			this.exec(list === 'numbers' ? 'insertOrderedList' : 'insertUnorderedList');
			return;
		}
		if (!current) {
			// Headings and quotes become plain lines first: a list inside a heading is not a list.
			if (this.state().block !== 'body') {
				this.exec('formatBlock', 'p');
			}
			this.exec(list === 'numbers' ? 'insertOrderedList' : 'insertUnorderedList');
		} else if ((current === 'numbers') !== (list === 'numbers')) {
			this.exec(list === 'numbers' ? 'insertOrderedList' : 'insertUnorderedList');
		}
		for (const li of items()) {
			if (list === 'checklist') {
				if (!li.hasAttribute('data-checked')) {
					li.setAttribute('data-checked', 'false');
				}
			} else {
				li.removeAttribute('data-checked');
			}
		}
	}

	indent(outdent: boolean): void {
		this.exec(outdent ? 'outdent' : 'indent');
	}

	setAlign(align: NoteAlign): void {
		const range = this.range();
		if (!range) {
			return;
		}
		for (const block of this.selectedBlocks(range)) {
			if (align === 'left') {
				block.removeAttribute('data-align');
			} else {
				block.setAttribute('data-align', align);
			}
		}
	}

	/**
	 * Sets a look on the selected text as a span attribute (`data-color="red"`); `undefined`
	 * removes it. With nothing selected, the block the caret is in takes it.
	 */
	setSpanAttribute(name: string, value: string | undefined): void {
		let range = this.range();
		if (!range) {
			return;
		}
		if (range.collapsed) {
			const block = this.blockOf(range.startContainer);
			if (!block) {
				return;
			}
			range = this.doc.createRange();
			range.selectNodeContents(block);
			this.select(range);
		}
		this.exec('styleWithCSS', 'false');
		this.exec('fontName', MARKER_FACE);
		const wrappers = Array.from(this.page.querySelectorAll<HTMLElement>(`font[face="${MARKER_FACE}"]`));
		const spans: HTMLElement[] = [];
		for (const wrapper of wrappers) {
			// The same look set deeper inside gives way to this one.
			for (const inner of Array.from(wrapper.querySelectorAll<HTMLElement>(`span[${name}]`))) {
				inner.removeAttribute(name);
				if (!inner.attributes.length) {
					inner.replaceWith(...Array.from(inner.childNodes));
				}
			}
			const outer = wrapper.parentElement?.closest(`span[${name}]`);
			const inherited = outer && this.page.contains(outer);
			if (value === undefined && !inherited) {
				spans.push(...this.unwrapKeeping(wrapper));
				continue;
			}
			const span = this.doc.createElement('span');
			span.setAttribute(name, value ?? 'none');
			span.append(...Array.from(wrapper.childNodes));
			wrapper.replaceWith(span);
			spans.push(span);
		}
		this.selectNodes(spans);
	}

	private unwrapKeeping(wrapper: HTMLElement): HTMLElement[] {
		const kept = Array.from(wrapper.childNodes);
		wrapper.replaceWith(...kept);
		return kept.filter((node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE);
	}

	private selectNodes(nodes: readonly Node[]): void {
		const live = nodes.filter(node => node.isConnected);
		if (!live.length) {
			return;
		}
		const range = this.doc.createRange();
		range.setStartBefore(live[0]);
		range.setEndAfter(live[live.length - 1]);
		this.select(range);
	}

	/** Changes the letter case of the selected text, or of the caret's block. */
	setCase(mode: NoteTextCase): void {
		let range = this.range();
		if (!range) {
			return;
		}
		if (range.collapsed) {
			const block = this.blockOf(range.startContainer);
			if (!block) {
				return;
			}
			range = this.doc.createRange();
			range.selectNodeContents(block);
		}
		const parts: { readonly node: Text; readonly start: number; readonly end: number }[] = [];
		const walker = this.doc.createTreeWalker(this.page, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (!range.intersectsNode(node) || this.element(node)?.closest('figure')) {
				continue;
			}
			const text = node as Text;
			const start = text === range.startContainer ? range.startOffset : 0;
			const end = text === range.endContainer ? range.endOffset : text.data.length;
			if (end > start) {
				parts.push({ node: text, start, end });
			}
		}
		if (!parts.length) {
			return;
		}
		const whole = parts.map(part => part.node.data.slice(part.start, part.end)).join('');
		const cased = applyTextCase(whole, mode);
		let offset = 0;
		let lastEnd = 0;
		for (const part of parts) {
			const before = part.node.data.slice(part.start, part.end);
			// Case mapping that changes a text's length (sharp s to SS) is done piece by piece.
			const after = cased.length === whole.length ? cased.slice(offset, offset + before.length) : applyTextCase(before, mode);
			offset += before.length;
			part.node.replaceData(part.start, before.length, after);
			lastEnd = part.start + after.length;
		}
		const next = this.doc.createRange();
		next.setStart(parts[0].node, parts[0].start);
		next.setEnd(parts[parts.length - 1].node, lastEnd);
		this.select(next);
	}

	/** Links the selection to `url`; an empty url removes the link the caret is in. */
	setLink(url: string): void {
		const range = this.range();
		if (!range) {
			return;
		}
		if (!url) {
			const link = this.element(range.startContainer)?.closest('a');
			if (link && this.page.contains(link)) {
				const only = this.doc.createRange();
				only.selectNodeContents(link);
				this.select(only);
			}
			this.exec('unlink');
			return;
		}
		if (range.collapsed) {
			this.exec('insertHTML', trustedNoteHtml(`<a href="${url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${url.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</a>`) as unknown as string);
		} else {
			this.exec('createLink', url);
		}
	}

	insertDivider(): void {
		this.insertBlockHtml('<hr>');
	}

	insertTable(rows = 3, columns = 3): void {
		const row = (cell: string) => `<tr>${Array.from({ length: columns }, () => `<${cell}><br></${cell}>`).join('')}</tr>`;
		this.insertBlockHtml(`<table><thead>${row('th')}</thead><tbody>${Array.from({ length: rows - 1 }, () => row('td')).join('')}</tbody></table>`);
	}

	/**
	 * Puts a block (a figure, a rule, a table) after the block the caret is in, with a line to
	 * type on after it. Returns the inserted element.
	 */
	insertBlockHtml(html: string): HTMLElement | undefined {
		const range = this.range();
		const anchor = range ? this.topLevel(range.endContainer) : this.page.lastElementChild;
		const holder = this.doc.createElement('div');
		setNoteHtml(holder, html);
		const block = holder.firstElementChild as HTMLElement | null;
		if (!block) {
			return undefined;
		}
		const emptyAnchor = anchor && anchor.tagName === 'P' && !(anchor.textContent ?? '').trim() && !anchor.querySelector('figure, img');
		if (anchor && emptyAnchor) {
			anchor.replaceWith(block);
		} else if (anchor) {
			anchor.after(block);
		} else {
			this.page.appendChild(block);
		}
		let line = block.nextElementSibling;
		if (!line || line.tagName !== 'P') {
			line = this.doc.createElement('p');
			line.appendChild(this.doc.createElement('br'));
			block.after(line);
		}
		const caret = this.doc.createRange();
		caret.selectNodeContents(line);
		caret.collapse(true);
		this.page.focus({ preventScroll: true });
		this.select(caret);
		return block;
	}

	/** The page's own child that holds `node`. */
	private topLevel(node: Node | null): Element | null {
		let current = this.element(node);
		while (current && current.parentElement !== this.page) {
			current = current.parentElement;
		}
		return current && current.parentElement === this.page ? current : this.page.lastElementChild;
	}

	/**
	 * Markdown typed at the start of a line ("# ", "- ", "1. ", "[] ", "> ") becomes that block.
	 * Called after a space is typed; true when it did something.
	 */
	applyTypedMarkdown(): boolean {
		const range = this.range();
		if (!range || !range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) {
			return false;
		}
		const block = this.blockOf(range.startContainer);
		if (!block || (block.tagName !== 'P' && block.tagName !== 'LI')) {
			return false;
		}
		const before = this.doc.createRange();
		before.selectNodeContents(block);
		before.setEnd(range.startContainer, range.startOffset);
		const typed = before.toString().replace(/\u00A0/g, ' ');
		const match = /^(#{1,3}|[-*]|1\.|\[\s?\]|\[x\]|>) $/i.exec(typed);
		if (!match || (block.tagName === 'LI' && !/^\[/.test(match[1]))) {
			return false;
		}
		this.select(before);
		this.exec('delete');
		const marker = match[1].toLowerCase();
		if (marker.startsWith('#')) {
			this.setBlockStyle(marker.length === 1 ? 'title' : marker.length === 2 ? 'heading' : 'subheading');
		} else if (marker === '>') {
			this.setBlockStyle('quote');
		} else if (marker === '1.') {
			this.toggleList('numbers');
		} else if (marker.startsWith('[')) {
			if (this.state().list !== 'checklist') {
				this.toggleList('checklist');
			}
			if (marker === '[x]') {
				const live = this.range();
				this.element(live?.startContainer ?? null)?.closest('li')?.setAttribute('data-checked', 'true');
			}
		} else {
			this.toggleList('bullets');
		}
		return true;
	}
}
