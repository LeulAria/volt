/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { OfficeAnchor, OfficePin } from './protocol';

export interface OpenOptions {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly readOnly: boolean;
	readonly dark: boolean;
	/** The user changed the file. */
	readonly changed: () => void;
	/** Cmd+S. */
	readonly save: () => void;
	/** Whether Select is on. */
	readonly picking: () => boolean;
}

/** One open file. */
export interface OfficeView {
	/** The file as it is now, in its own format; `settled` marks those edits saved once stored. */
	save?(): Promise<{ readonly bytes: Uint8Array; readonly settled: () => void }>;
	/** Shows another state of the same file where the user is: an agent changed it. */
	replace?(bytes: Uint8Array): Promise<void>;
	/** The user is in the middle of typing: saving would end it. */
	typing?(): boolean;
	pick?(on: boolean): void;
	reveal?(anchor: OfficeAnchor): void;
	pins?(pins: readonly OfficePin[]): void;
	theme?(dark: boolean): void;
	undo?(redo: boolean): void;
	canUndo?(redo: boolean): boolean;
	export?(format: 'pdf' | 'csv'): Promise<void>;
	/** What changed since the last call, for the version's description. */
	summary?(): Promise<string | undefined>;
	dispose(): void;
}

export function shorten(text: string, length = 280): string {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > length ? `${line.slice(0, length - 3)}...` : line;
}

/** What encloses all of `rects`. */
export function around(rects: readonly DOMRect[]): DOMRect | undefined {
	const seen = rects.filter(rect => rect.width && rect.height);
	if (!seen.length) {
		return undefined;
	}
	const left = Math.min(...seen.map(rect => rect.left));
	const top = Math.min(...seen.map(rect => rect.top));
	return new DOMRect(left, top, Math.max(...seen.map(rect => rect.right)) - left, Math.max(...seen.map(rect => rect.bottom)) - top);
}

export function boxOf(rect: DOMRect | undefined, x = innerWidth / 2, y = innerHeight / 2): { x: number; y: number; w: number; h: number } {
	return rect && rect.width + rect.height > 0 ? { x: rect.left, y: rect.top, w: rect.width, h: rect.height } : { x, y, w: 0, h: 0 };
}

/** Where the pointer was last let go, for selections whose own place the editor does not tell. */
export const pointer = { x: 0, y: 0, down: false, used: false };
window.addEventListener('pointerdown', () => pointer.down = pointer.used = true, true);
window.addEventListener('keydown', () => pointer.used = false, true);
window.addEventListener('pointerup', event => {
	pointer.x = event.clientX;
	pointer.y = event.clientY;
	pointer.down = false;
}, true);
