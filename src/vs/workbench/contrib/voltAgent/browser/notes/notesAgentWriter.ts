/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';

/**
 * Shows an agent writing in a note. The note already holds the whole section (it is saved before
 * anything is drawn); this plays it back the way it would have been typed: the section's blocks
 * appear one after another, word by word, behind a caret that carries the agent's name. Between
 * sections the caret waits on the next placeholder, so the page says where the agent is.
 *
 * While a section plays, the page's text nodes are cut short: {@link finish} puts every word back
 * at once, and the page calls it before it reads or saves the note.
 */

/** Characters a second at the start; a long section speeds up to end within {@link MAX_PLAY_MS}. */
const BASE_SPEED = 260;
const MAX_PLAY_MS = 9000;
/** A pause at each block's start, as a writer has. */
const BLOCK_PAUSE_MS = 90;
/** The caret keeps this much room under it while the page follows the writing. */
const FOLLOW_MARGIN = 96;

interface IPlayNode {
	readonly node: Text;
	readonly full: string;
	readonly block: HTMLElement;
}

interface IPlayback extends IDisposable {
	readonly nodes: readonly IPlayNode[];
	readonly blocks: readonly HTMLElement[];
	/** Index of the node being typed, and how much of it shows. */
	index: number;
	shown: number;
	budget: number;
	pause: number;
	last: number;
	speed: number;
	frame: number;
	following: boolean;
	onDone?: () => void;
}

export class NoteAgentWriter extends Disposable {

	private readonly caret: HTMLElement;
	private readonly label: HTMLElement;
	private playback: IPlayback | undefined;
	private waitingOn: HTMLElement | undefined;

	constructor(
		private readonly scroller: HTMLElement,
		private readonly doc: HTMLElement,
	) {
		super();
		this.caret = append(scroller, $('.vn-agent-caret'));
		this.caret.setAttribute('aria-hidden', 'true');
		this.label = append(this.caret, $('.vn-agent-caret-label'));
		this._register(toDisposable(() => {
			this.finish();
			this.caret.remove();
		}));
	}

	get playing(): boolean {
		return !!this.playback;
	}

	/** The blocks of section `sectionId`: from its first block to the next section's start. */
	private sectionBlocks(sectionId: string): HTMLElement[] {
		const children = Array.from(this.doc.children) as HTMLElement[];
		const start = children.findIndex(el => el.getAttribute('data-section') === sectionId);
		if (start < 0) {
			return [];
		}
		let end = start + 1;
		while (end < children.length && !children[end].hasAttribute('data-section') && !children[end].hasAttribute('data-pending')) {
			end++;
		}
		return children.slice(start, end);
	}

	/**
	 * Types section `sectionId` (already in the page) into view. `onDone` runs when the last word
	 * is out, not when the playing is cut short.
	 */
	play(sectionId: string, author: string, onDone?: () => void): void {
		this.finish();
		this.stopWaiting();
		const blocks = this.sectionBlocks(sectionId);
		const win = getWindow(this.doc);
		const nodes: IPlayNode[] = [];
		for (const block of blocks) {
			const walker = this.doc.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const full = node.nodeValue ?? '';
				if (full.trim()) {
					nodes.push({ node: node as Text, full, block });
				}
			}
		}
		const total = nodes.reduce((sum, item) => sum + item.full.length, 0);
		if (!total || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			// Nothing to type out (a figure, a rule), or motion is off: the section is simply there.
			this.flash(blocks);
			onDone?.();
			return;
		}
		for (const item of nodes) {
			item.node.nodeValue = '';
		}
		for (const block of blocks) {
			block.classList.add('vn-agent-unwritten');
		}
		this.label.textContent = author;
		const store = addDisposableListener(this.scroller, 'wheel', () => {
			if (this.playback) {
				// The user scrolled: the page stops following the caret.
				this.playback.following = false;
			}
		}, { passive: true });
		const playback: IPlayback = {
			nodes, blocks, index: 0, shown: 0, budget: 0, pause: BLOCK_PAUSE_MS, last: 0, frame: 0, following: true, onDone,
			speed: Math.max(BASE_SPEED, total / (MAX_PLAY_MS / 1000)),
			dispose: () => store.dispose(),
		};
		this.playback = playback;
		blocks[0].classList.remove('vn-agent-unwritten');
		this.caret.classList.add('visible', 'typing');
		this.placeCaretAtBlock(blocks[0]);
		const step = (now: number) => {
			if (this.playback !== playback) {
				return;
			}
			const elapsed = playback.last ? Math.min(now - playback.last, 100) : 16;
			playback.last = now;
			this.advance(playback, elapsed);
			if (this.playback === playback) {
				playback.frame = win.requestAnimationFrame(step);
			}
		};
		playback.frame = win.requestAnimationFrame(step);
	}

	private advance(playback: IPlayback, elapsed: number): void {
		if (playback.pause > 0) {
			playback.pause -= elapsed;
			return;
		}
		playback.budget += elapsed * playback.speed / 1000;
		let item = playback.nodes[playback.index];
		while (item && playback.budget >= 1) {
			const left = item.full.length - playback.shown;
			let take = Math.min(left, Math.floor(playback.budget));
			// Whole words: stop after the next space rather than mid-word.
			const space = item.full.indexOf(' ', playback.shown + take);
			take = space < 0 || space - playback.shown > take + 12 ? take : space + 1 - playback.shown;
			take = Math.min(left, Math.max(1, take));
			playback.shown += take;
			playback.budget -= take;
			item.block.classList.remove('vn-agent-unwritten');
			item.node.nodeValue = item.full.slice(0, playback.shown);
			if (playback.shown >= item.full.length) {
				const next = playback.nodes[++playback.index];
				playback.shown = 0;
				if (next && next.block !== item.block) {
					// The blocks between them have no words of their own (a rule): they appear with the next.
					for (let i = playback.blocks.indexOf(item.block) + 1; i <= playback.blocks.indexOf(next.block); i++) {
						playback.blocks[i].classList.remove('vn-agent-unwritten');
					}
					playback.pause = BLOCK_PAUSE_MS;
					playback.budget = 0;
					item = next;
					break;
				}
				item = next;
			}
		}
		if (!item) {
			const done = playback.onDone;
			this.finish();
			done?.();
			return;
		}
		this.placeCaretAfter(item.node, playback.shown ? item.node.length : 0, playback.following);
	}

	/** Every word of the playing section back in place, at once. */
	finish(): void {
		const playback = this.playback;
		if (!playback) {
			return;
		}
		this.playback = undefined;
		getWindow(this.doc).cancelAnimationFrame(playback.frame);
		playback.dispose();
		for (const item of playback.nodes) {
			if (item.node.nodeValue !== item.full) {
				item.node.nodeValue = item.full;
			}
		}
		for (const block of playback.blocks) {
			block.classList.remove('vn-agent-unwritten');
		}
		this.caret.classList.remove('visible', 'typing');
	}

	private flash(blocks: readonly HTMLElement[]): void {
		for (const block of blocks) {
			block.classList.add('vn-agent-arrived');
			const win = getWindow(block);
			win.setTimeout(() => block.classList.remove('vn-agent-arrived'), 700);
		}
	}

	/** The outline just laid down: its placeholders come in one after another. */
	revealOutline(): void {
		const placeholders = Array.from(this.doc.querySelectorAll<HTMLElement>(':scope > [data-pending]'));
		placeholders.forEach((el, i) => {
			el.style.setProperty('--vn-arrive-delay', `${Math.min(i, 14) * 55}ms`);
		});
		this.flash(placeholders);
	}

	/**
	 * The agent is between sections: its caret waits on the first placeholder, which pulses. With
	 * no placeholder left (or `author` unset) nothing waits.
	 */
	wait(author: string | undefined): void {
		if (this.playback) {
			return;
		}
		const next = author ? this.doc.querySelector<HTMLElement>(':scope > [data-pending]') : null;
		if (next === (this.waitingOn ?? null)) {
			if (next) {
				this.placeCaretAtBlock(next);
			}
			return;
		}
		this.stopWaiting();
		if (!next || !author) {
			return;
		}
		this.waitingOn = next;
		next.classList.add('vn-agent-next');
		this.label.textContent = author;
		this.caret.classList.add('visible');
		this.placeCaretAtBlock(next);
	}

	stopWaiting(): void {
		this.waitingOn?.classList.remove('vn-agent-next');
		this.waitingOn = undefined;
		if (!this.playback) {
			this.caret.classList.remove('visible', 'typing');
		}
	}

	/** The page was laid out again: a waiting caret goes back to its line. */
	relayout(): void {
		if (!this.playback && this.waitingOn?.isConnected) {
			this.placeCaretAtBlock(this.waitingOn);
		}
	}

	private placeCaretAtBlock(block: HTMLElement): void {
		const rect = block.getBoundingClientRect();
		const lineHeight = parseFloat(getWindow(block).getComputedStyle(block).lineHeight) || rect.height;
		this.placeCaret(rect.left, rect.top, Math.min(rect.height, lineHeight), false);
	}

	private placeCaretAfter(node: Text, offset: number, follow: boolean): void {
		const range = this.doc.ownerDocument.createRange();
		range.setStart(node, offset);
		range.collapse(true);
		const rects = range.getClientRects();
		const rect = rects.length ? rects[rects.length - 1] : (node.parentElement ?? this.doc).getBoundingClientRect();
		this.placeCaret(rects.length ? rect.right : rect.left, rect.top, rect.height, follow);
	}

	private placeCaret(clientX: number, clientY: number, height: number, follow: boolean): void {
		const frame = this.scroller.getBoundingClientRect();
		const top = clientY - frame.top + this.scroller.scrollTop;
		this.caret.style.transform = `translate(${Math.round(clientX - frame.left + this.scroller.scrollLeft)}px, ${Math.round(top)}px)`;
		this.caret.style.height = `${Math.round(height)}px`;
		if (!follow) {
			return;
		}
		const bottom = top + height + FOLLOW_MARGIN;
		const view = this.scroller.scrollTop + this.scroller.clientHeight;
		if (bottom > view) {
			this.scroller.scrollTop = bottom - this.scroller.clientHeight;
		} else if (top < this.scroller.scrollTop) {
			this.scroller.scrollTop = Math.max(0, top - FOLLOW_MARGIN);
		}
	}
}
