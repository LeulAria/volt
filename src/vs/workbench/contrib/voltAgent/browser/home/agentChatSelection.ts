/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Selecting several chats in the sidebar and acting on them together: the range a Shift-click
 * selects, what a bulk Pin does to a mixed selection, and the chats a drag out of the list carries
 * (into a composer, where they become mentions).
 */

export interface ISelectedChat {
	readonly id: string;
	readonly title: string;
}

/**
 * The chats a Shift-click selects: every row from the anchor to the clicked one, in the list's
 * order, both included. Without an anchor in the list (it was filtered out, or nothing was picked
 * yet) only the clicked chat.
 */
export function chatRange(order: readonly string[], anchor: string | undefined, target: string): string[] {
	const to = order.indexOf(target);
	if (to < 0) {
		return [];
	}
	const from = anchor === undefined ? -1 : order.indexOf(anchor);
	if (from < 0) {
		return [target];
	}
	return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The selection in the list's order (it is kept in the order rows were picked). Chats no longer listed come last. */
export function inListOrder(selection: Iterable<string>, order: readonly string[]): string[] {
	const picked = new Set(selection);
	const listed = order.filter(id => picked.has(id));
	const seen = new Set(listed);
	return [...listed, ...[...picked].filter(id => !seen.has(id))];
}

/**
 * What one bulk toggle does to a mixed selection: turn the state on while any chat lacks it, off
 * only when every chat has it (Pin on three chats of which one is pinned pins the other two).
 */
export function bulkToggleTarget(states: readonly boolean[]): boolean {
	return states.some(on => !on);
}

/** The data transfer type a drag of chats out of the sidebar carries: a JSON list of {@link ISelectedChat}. */
export const CHAT_DRAG_TYPE = 'application/vnd.volt.chats';

let dragged: readonly ISelectedChat[] | undefined;

/**
 * The chats being dragged out of the sidebar right now. A drop target reads them here while the
 * drag is over it (a drag event's own data is only readable on drop), to say what a drop will do.
 */
export function draggedChats(): readonly ISelectedChat[] | undefined {
	return dragged;
}

export function setDraggedChats(chats: readonly ISelectedChat[] | undefined): void {
	dragged = chats?.length ? chats : undefined;
}

/** The chats a drop carries, read from the event; undefined for any other drag. */
export function chatsFromDrop(data: DataTransfer | null | undefined): ISelectedChat[] | undefined {
	const raw = data?.getData(CHAT_DRAG_TYPE);
	if (!raw) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			return undefined;
		}
		const chats = parsed.filter((item): item is ISelectedChat => !!item && typeof item === 'object' && typeof (item as ISelectedChat).id === 'string' && typeof (item as ISelectedChat).title === 'string');
		return chats.length ? chats : undefined;
	} catch {
		return undefined;
	}
}

/** A drag over this target carries chats from the sidebar. */
export function isChatDrag(data: DataTransfer | null | undefined): boolean {
	return !!data && Array.from(data.types ?? []).includes(CHAT_DRAG_TYPE);
}
