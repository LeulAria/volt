/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { advancedTools } from './toolbar';
import { allowWorkers, catchDownloads, keepEditorKeys, onHostMessage, post } from './host';
import type { HostMessage, OfficePin } from './protocol';
import type { OfficeView, OpenOptions } from './view';

/** Saved this long after the last change, and at the latest this long after the first. */
const SAVE_AFTER_MS = 900;
const SAVE_LATEST_MS = 10_000;

const root = document.getElementById('root')!;
let view: OfficeView | undefined;
let generation = 0;
/** The file on show. */
let opened: string | undefined;
let picking = false;
let pins: readonly OfficePin[] = [];

//#region Saving: one at a time, and never over what the user is typing

let changes = 0;
let saved = 0;
let firstChangeAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<void> | undefined;
let seq = 0;
const waiting = new Map<number, (ok: boolean) => void>();

function changed(): void {
	if (changes === saved) {
		firstChangeAt = Date.now();
		post({ type: 'dirty', dirty: true });
	}
	changes++;
	schedule();
	tellHistory();
}

let historyTimer: ReturnType<typeof setTimeout> | undefined;

function tellHistory(): void {
	clearTimeout(historyTimer);
	historyTimer = setTimeout(() => post({ type: 'history', undo: !!view?.canUndo?.(false), redo: !!view?.canUndo?.(true) }), 60);
}

function schedule(delay = Math.max(0, Math.min(SAVE_AFTER_MS, firstChangeAt + SAVE_LATEST_MS - Date.now()))): void {
	clearTimeout(timer);
	timer = setTimeout(() => {
		if (view?.typing?.()) {
			schedule(SAVE_AFTER_MS);
			return;
		}
		void save();
	}, delay);
}

async function save(asked = false): Promise<void> {
	clearTimeout(timer);
	await saving;
	const current = view;
	if (!current?.save || (changes === saved && !asked)) {
		return;
	}
	saving = (async () => {
		const upTo = changes;
		try {
			const { bytes, settled } = await current.save!();
			const id = ++seq;
			const ok = await new Promise<boolean>(resolve => {
				waiting.set(id, resolve);
				post({ type: 'save', seq: id, bytes, asked });
			});
			if (ok && view === current) {
				saved = upTo;
				if (changes === saved) {
					settled();
					post({ type: 'dirty', dirty: false });
				} else {
					firstChangeAt = Date.now();
				}
			}
		} catch (err) {
			console.error(err);
		}
	})();
	await saving;
	saving = undefined;
	if (changes !== saved && view === current) {
		schedule(SAVE_AFTER_MS * 2);
	}
}

//#endregion

async function load(kind: string): Promise<(root: HTMLElement, options: OpenOptions) => Promise<OfficeView>> {
	switch (kind) {
		case 'sheet': return (await import('./sheet')).openSheet;
		case 'slides': return (await import('./slides')).openSlides;
		case 'doc': return (await import('./doc')).openDocument;
		default: return (await import('./pdf')).openPdf;
	}
}

function clear(): HTMLElement {
	clearTimeout(timer);
	view?.dispose();
	view = undefined;
	changes = saved = 0;
	root.replaceChildren();
	const pane = document.createElement('div');
	root.append(pane);
	return pane;
}

function setTheme(dark: boolean): void {
	document.documentElement.dataset.officeTheme = dark ? 'dark' : 'light';
	document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
	view?.theme?.(dark);
}

function fail(err: unknown): void {
	console.error(err);
	clear().className = 'message';
	post({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
}

async function handle(message: HostMessage): Promise<void> {
	switch (message.type) {
		case 'open': {
			const started = performance.now();
			if (message.again && view?.replace && opened === `${message.kind}:${message.name}`) {
				await view.replace(message.bytes);
				changes = saved = 0;
				post({ type: 'opened', ms: Math.round(performance.now() - started) });
				break;
			}
			advancedTools.on = !!message.advanced;
			const mine = ++generation;
			opened = `${message.kind}:${message.name}`;
			const pane = clear();
			setTheme(message.dark);
			try {
				const open = await load(message.kind);
				const next = await open(pane, { name: message.name, bytes: message.bytes, readOnly: message.readOnly, dark: message.dark, changed: () => mine === generation && changed(), save: () => void save(true), picking: () => picking });
				if (mine !== generation) {
					next.dispose();
					return;
				}
				view = next;
				view.pick?.(picking);
				view.pins?.(pins);
				post({ type: 'opened', ms: Math.round(performance.now() - started) });
			} catch (err) {
				if (mine === generation) {
					fail(err);
				}
			}
			break;
		}
		case 'compare': {
			const mine = ++generation;
			const pane = clear();
			setTheme(message.dark);
			try {
				const { openCompare } = await import('./compare');
				const opened = await openCompare(pane, message);
				if (mine === generation) {
					view = opened;
					post({ type: 'opened', ms: 0 });
				}
			} catch (err) {
				if (mine === generation) {
					fail(err);
				}
			}
			break;
		}
		case 'stored':
			waiting.get(message.seq)?.(message.ok);
			waiting.delete(message.seq);
			break;
		case 'convert':
			if (view?.save) {
				post({ type: 'converted', bytes: (await view.save()).bytes });
			}
			break;
		case 'flush':
			await save();
			post({ type: 'flushed', id: message.id, summary: await view?.summary?.().catch(() => undefined) });
			break;
		case 'theme':
			setTheme(message.dark);
			break;
		case 'pick':
			picking = message.on;
			document.body.classList.toggle('picking', picking);
			view?.pick?.(picking);
			break;
		case 'reveal':
			view?.reveal?.(message.anchor);
			break;
		case 'pins':
			pins = message.pins;
			view?.pins?.(pins);
			break;
		case 'undo':
			view?.undo?.(message.redo);
			tellHistory();
			break;
		case 'export':
			await view?.export?.(message.format);
			break;
		case 'tool':
			try {
				const { runTool } = await import('./tools');
				post({ type: 'tool-result', id: message.id, ...await runTool(message.call, message.bytes) });
			} catch (err) {
				post({ type: 'tool-result', id: message.id, error: err instanceof Error ? err.message : String(err) });
			}
			break;
	}
}

allowWorkers();
catchDownloads();
keepEditorKeys();
onHostMessage(message => void handle(message).catch(err => console.error(err)));
window.addEventListener('keydown', event => {
	if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.code === 'KeyS') {
		event.preventDefault();
		event.stopPropagation();
		void save(true);
	}
}, true);
// The user went to another part of the window: nothing typed here waits for the timer.
window.addEventListener('blur', () => {
	if (changes !== saved && !view?.typing?.()) {
		void save();
	}
});
post({ type: 'ready' });
