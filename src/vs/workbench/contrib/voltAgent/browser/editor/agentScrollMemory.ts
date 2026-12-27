/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** How many chats keep their scroll positions; the least recently shown is forgotten first. */
const MAX_CHATS = 200;

/**
 * Where each chat left its inner scrollers (the cards under the transcript, the question tray, a
 * long code block): one `scrollTop` per scroller key, per chat. The transcript and the composer
 * keep their own.
 *
 * Showing a chat makes its positions pending: its scrollers are drawn over the next moments, and
 * until one is drawn the browser reports it at 0. A pending position is not overwritten by what
 * the scroller reports; it is put back once the scroller can hold it ({@link settle}) or given up
 * on ({@link expire}).
 */
export class AgentScrollMemory {

	private readonly chats = new Map<string, Map<string, number>>();
	private pendingChat: string | undefined;
	private readonly pending = new Map<string, number>();

	/** The scroller `key` of `chat` is at `scrollTop` now. */
	record(chat: string, key: string, scrollTop: number): void {
		if (chat === this.pendingChat && this.pending.has(key)) {
			return;
		}
		let positions = this.chats.get(chat);
		if (!positions) {
			if (scrollTop <= 0) {
				return;
			}
			positions = new Map();
			this.chats.set(chat, positions);
			if (this.chats.size > MAX_CHATS) {
				this.chats.delete(this.chats.keys().next().value!);
			}
		}
		if (scrollTop > 0) {
			positions.set(key, scrollTop);
		} else {
			positions.delete(key);
		}
	}

	/** `chat` is shown: its positions wait to be put back. */
	show(chat: string): void {
		this.pending.clear();
		this.pendingChat = chat;
		const positions = this.chats.get(chat);
		if (positions) {
			// Shown last: the last to be forgotten.
			this.chats.delete(chat);
			this.chats.set(chat, positions);
			for (const [key, scrollTop] of positions) {
				this.pending.set(key, scrollTop);
			}
		}
	}

	/** The positions of the shown chat still to put back. */
	waiting(): ReadonlyMap<string, number> {
		return this.pending;
	}

	/** The scroller `key` holds its position again (or the user moved it): it reports for itself from here. */
	settle(key: string): void {
		this.pending.delete(key);
	}

	/** Gives up on what could not be put back: those scrollers are gone or shorter now. */
	expire(): void {
		this.pending.clear();
	}

	forget(chat: string): void {
		this.chats.delete(chat);
		if (this.pendingChat === chat) {
			this.pending.clear();
		}
	}
}
