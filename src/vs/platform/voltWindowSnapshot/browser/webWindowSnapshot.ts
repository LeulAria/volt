/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The window snapshot for Volt in a browser tab. The desktop keeps a window's last screen on disk
// and its main process hands it to the next start; a tab keeps it in the browser's own storage
// and paints it as soon as the page's code runs, before the workbench starts (connecting,
// restoring the chat). Runs before any workbench code: no imports but the format's and the painter's.

import { canPaintVoltWindowSnapshot, IVoltWindowSnapshot } from '../common/windowSnapshot.js';
import { paintWindowSnapshot, removeWindowSnapshot } from './windowSnapshotPaint.js';

const STORAGE_PREFIX = 'volt.windowSnapshot:';
/** A picture larger than this is not kept: the browser's storage is small and shared. */
export const WEB_SNAPSHOT_MAX_CHARS = 1_500_000;
/** A painted picture goes away by itself after this long, whatever happened to the workbench. */
const PAINT_DEADLINE_MS = 15_000;

/** What the snapshot needs from a tab's window. */
export interface IWebSnapshotWindow {
	readonly location: { readonly pathname: string; readonly search: string };
	readonly localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

/**
 * Where a tab's snapshot is kept. A tab opened for a scope (Open in New Window) keeps its own in
 * the tab's session storage: it lives as long as the tab. The others share one per address (the
 * folder is in it), in local storage, so a tab opened tomorrow starts from it too.
 */
export function webSnapshotSlot(win: IWebSnapshotWindow, scope: string | undefined): { readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>; readonly key: string } {
	if (scope) {
		return { storage: win.sessionStorage, key: `${STORAGE_PREFIX}scope:${scope}` };
	}
	const params = new URLSearchParams(win.location.search);
	params.delete('voltScope');
	params.delete('voltSettings');
	params.sort();
	return { storage: win.localStorage, key: `${STORAGE_PREFIX}main:${win.location.pathname}?${params.toString()}` };
}

/** Keeps the snapshot (JSON) for the tab's next load; undefined, or one too large to keep, forgets it. */
export function saveWebWindowSnapshot(win: IWebSnapshotWindow, scope: string | undefined, snapshot: string | undefined): boolean {
	try {
		const { storage, key } = webSnapshotSlot(win, scope);
		if (snapshot === undefined || snapshot.length > WEB_SNAPSHOT_MAX_CHARS) {
			storage.removeItem(key);
			return false;
		}
		try {
			storage.setItem(key, snapshot);
			return true;
		} catch {
			storage.removeItem(key); // full: no picture is better than an old one
			return false;
		}
	} catch {
		return false; // storage is off (private mode, blocked cookies)
	}
}

export function readWebWindowSnapshot(win: IWebSnapshotWindow, scope: string | undefined): IVoltWindowSnapshot | undefined {
	try {
		const { storage, key } = webSnapshotSlot(win, scope);
		const raw = storage.getItem(key);
		return raw ? JSON.parse(raw) as IVoltWindowSnapshot : undefined;
	} catch {
		return undefined;
	}
}

/** Signing out: this tab's picture of the chats goes with the session. */
export function forgetWebWindowSnapshot(win: IWebSnapshotWindow, scope: string | undefined): void {
	saveWebWindowSnapshot(win, scope, undefined);
}

/**
 * Paints the tab's last screen when it was taken at this size. The workbench takes over once it
 * has drawn the restored chat (see AgentWindowSnapshot); a deadline covers a page that never does.
 */
export function paintWebWindowSnapshot(win: IWebSnapshotWindow & Window, scope: string | undefined): boolean {
	const snapshot = readWebWindowSnapshot(win, scope);
	try {
		if (!snapshot || !canPaintVoltWindowSnapshot(snapshot, snapshot.key, win, undefined) || !paintWindowSnapshot(win.document, snapshot)) {
			return false;
		}
	} catch (error) {
		console.error('[volt] could not paint the window snapshot', error);
		removeWindowSnapshot(win.document);
		return false;
	}
	win.performance.mark('code/voltDidPaintWindowSnapshot');
	win.setTimeout(() => removeWindowSnapshot(win.document), PAINT_DEADLINE_MS);
	return true;
}
