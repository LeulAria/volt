/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A phone shows one screen at a time: a list, then the page a row opens, then what a row of that page
// opens. This is the stack of those pages without its DOM (settingsPhoneStack.ts draws it and ties it
// to the system Back): what is on top, what Back returns to, and which pages a move took away.

export interface ISettingsPhonePage {
	/** Unique in the stack: pushing an id that is already there returns to that page. */
	readonly id: string;
	/** The header's title while the page is on top. */
	readonly title: string;
}

/** How the screen changed: a page came on top, the top left, or the top only changed its title. */
export type SettingsPhoneStackMove = 'push' | 'pop' | 'replace' | 'none';

export interface ISettingsPhoneStackChange<T extends ISettingsPhonePage = ISettingsPhonePage> {
	readonly move: SettingsPhoneStackMove;
	/** The pages that left the stack, the top one first. */
	readonly removed: readonly T[];
	/** How many pages were open before the move. */
	readonly previousDepth: number;
	/** How many are open now (0: the root list). */
	readonly depth: number;
}

/**
 * The pages open over a root list, the root itself not included: `depth` 0 shows the list, and
 * `top` is the page on screen otherwise.
 */
export class SettingsPhoneStackModel<T extends ISettingsPhonePage = ISettingsPhonePage> {

	private stack: T[] = [];

	get depth(): number {
		return this.stack.length;
	}

	/** The page on screen; none while the root list shows. */
	get top(): T | undefined {
		return this.stack[this.stack.length - 1];
	}

	/** The open pages, the first opened first. */
	get pages(): readonly T[] {
		return this.stack;
	}

	has(id: string): boolean {
		return this.stack.some(page => page.id === id);
	}

	/** The header's title: the top page's, or the root's. */
	title(root: string): string {
		return this.top?.title ?? root;
	}

	/** What Back returns to: the page under the top one, the root under the first page, nothing at the root. */
	backTitle(root: string): string | undefined {
		if (!this.stack.length) {
			return undefined;
		}
		return this.stack[this.stack.length - 2]?.title ?? root;
	}

	/**
	 * Opens a page on top. A page whose id is already open takes its place instead: the pages over it
	 * leave and it becomes the top one, with the new title.
	 */
	push(page: T): ISettingsPhoneStackChange<T> {
		const previousDepth = this.stack.length;
		const index = this.stack.findIndex(candidate => candidate.id === page.id);
		if (index < 0) {
			this.stack = [...this.stack, page];
			return { move: 'push', removed: [], previousDepth, depth: this.stack.length };
		}
		const removed = this.stack.slice(index + 1).reverse();
		const same = !removed.length && this.stack[index].title === page.title;
		this.stack = [...this.stack.slice(0, index), page];
		return { move: removed.length ? 'pop' : same ? 'none' : 'replace', removed, previousDepth, depth: this.stack.length };
	}

	/** Back: the top page leaves. Nothing happens at the root. */
	pop(): ISettingsPhoneStackChange<T> {
		const top = this.top;
		return top ? this.remove(top.id) : this.unchanged();
	}

	/** A page leaves with every page opened over it. */
	remove(id: string): ISettingsPhoneStackChange<T> {
		const index = this.stack.findIndex(candidate => candidate.id === id);
		if (index < 0) {
			return this.unchanged();
		}
		const previousDepth = this.stack.length;
		const removed = this.stack.slice(index).reverse();
		this.stack = this.stack.slice(0, index);
		return { move: 'pop', removed, previousDepth, depth: this.stack.length };
	}

	/** Back to the root list: every page leaves. */
	clear(): ISettingsPhoneStackChange<T> {
		const first = this.stack[0];
		return first ? this.remove(first.id) : this.unchanged();
	}

	/** A page's title changed (its content did, not its place). True when that changed the stack. */
	setTitle(id: string, title: string): boolean {
		const index = this.stack.findIndex(candidate => candidate.id === id);
		if (index < 0 || this.stack[index].title === title) {
			return false;
		}
		this.stack = this.stack.map((page, i) => i === index ? { ...page, title } : page);
		return true;
	}

	private unchanged(): ISettingsPhoneStackChange<T> {
		return { move: 'none', removed: [], previousDepth: this.stack.length, depth: this.stack.length };
	}
}
