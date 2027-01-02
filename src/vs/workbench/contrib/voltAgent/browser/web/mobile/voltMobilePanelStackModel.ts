/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The pages a phone shows over a chat, without their DOM (voltMobilePanels.ts drives the workbench
// from it): the files sidebar's views (Explorer, Search, Source Control) are one page, the chat's
// open tabs (a file, the browser, changes) another. A phone has room for one at a time, so they
// stack: a file opened from the Explorer is the next page, and Back returns to the list, then to
// the chat.

/** `files`: the files sidebar, filling the screen. `tabs`: the chat's open tabs. */
export type VoltMobilePanelPage = 'files' | 'tabs';

export class VoltMobilePanelStackModel {

	private stack: VoltMobilePanelPage[] = [];

	/** The pages open over the chat, the first opened first. */
	get pages(): readonly VoltMobilePanelPage[] {
		return this.stack;
	}

	/** The page on screen; none while the chat shows. */
	get top(): VoltMobilePanelPage | undefined {
		return this.stack[this.stack.length - 1];
	}

	has(page: VoltMobilePanelPage): boolean {
		return this.stack.includes(page);
	}

	/**
	 * A page came on screen. Already open under another, it is gone back to: the pages over it leave.
	 * True when the stack changed.
	 */
	show(page: VoltMobilePanelPage): boolean {
		const index = this.stack.indexOf(page);
		if (index === this.stack.length - 1 && index >= 0) {
			return false;
		}
		this.stack = index >= 0 ? this.stack.slice(0, index + 1) : [...this.stack, page];
		return true;
	}

	/**
	 * A page was closed where it showed (its own Back, the system's, a command): it leaves with the
	 * pages opened over it. Returns what the screen shows instead; none is the chat.
	 */
	leave(page: VoltMobilePanelPage): VoltMobilePanelPage | undefined {
		const index = this.stack.indexOf(page);
		if (index >= 0) {
			this.stack = this.stack.slice(0, index);
		}
		return this.top;
	}

	/** Back: the top page leaves. Returns what the screen shows instead; none is the chat. */
	back(): VoltMobilePanelPage | undefined {
		const top = this.top;
		return top ? this.leave(top) : undefined;
	}

	/** The chat shows again: every page is gone. True when there were any. */
	clear(): boolean {
		if (!this.stack.length) {
			return false;
		}
		this.stack = [];
		return true;
	}
}
