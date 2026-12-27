/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { HostMessage, ViewMessage } from './protocol';

declare function acquireVsCodeApi(): { postMessage(message: unknown, transfer?: readonly ArrayBuffer[]): void };

const api = acquireVsCodeApi();

export function post(message: ViewMessage): void {
	api.postMessage(message);
}

export function onHostMessage(listener: (message: HostMessage) => void): void {
	window.addEventListener('message', event => {
		if (event.data && typeof event.data.type === 'string') {
			listener(event.data as HostMessage);
		}
	});
}

/** The engine starts its workers from its own address, which is not this page's: start them from a copy here. */
export function allowWorkers(): void {
	const Native = window.Worker;
	window.Worker = class extends Native {
		constructor(url: string | URL, options?: WorkerOptions) {
			const address = String(url);
			if (/^https?:/.test(address) && new URL(address).origin !== location.origin) {
				const local = URL.createObjectURL(new Blob([`import ${JSON.stringify(address)};`], { type: 'text/javascript' }));
				super(local, { ...options, type: 'module' });
				setTimeout(() => URL.revokeObjectURL(local), 10_000);
				return;
			}
			super(url, options);
		}
	};
}

/** Files the editors "download" (an export, a chart's picture) go to the host's save dialog. */
export function catchDownloads(): void {
	const send = (link: HTMLAnchorElement): boolean => {
		if (!link.hasAttribute('download') || !/^(blob|data):/.test(link.href)) {
			return false;
		}
		const name = link.download || 'download';
		void fetch(link.href).then(response => response.arrayBuffer()).then(buffer => post({ type: 'download', name, bytes: new Uint8Array(buffer) }));
		return true;
	};
	const click = HTMLAnchorElement.prototype.click;
	HTMLAnchorElement.prototype.click = function () {
		if (!send(this)) {
			click.call(this);
		}
	};
	window.addEventListener('click', event => {
		const link = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement && !!node.href);
		if (!link || !event.isTrusted) {
			return;
		}
		if (send(link)) {
			event.preventDefault();
			event.stopPropagation();
		} else if (/^(https?|mailto):/.test(link.href)) {
			event.preventDefault();
			post({ type: 'link', href: link.href });
		}
	}, true);
	window.open = (url?: string | URL) => {
		if (url && /^(https?|mailto):/.test(String(url))) {
			post({ type: 'link', href: String(url) });
		}
		return null;
	};
}

/**
 * Keys the editors use (bold, find, undo) stay here; the others (the command palette, switching tabs) go
 * on to the window, which the page's host listens for on `window`.
 */
export function keepEditorKeys(): void {
	document.addEventListener('keydown', event => {
		const mod = event.metaKey || event.ctrlKey;
		const editing = /^(Key[ABCDEFGHIKLMRSUVXYZ]|Digit[0-9]|Equal|Minus|Semicolon|Quote|Backslash|Slash|Bracket(Left|Right)|Arrow\w+|Home|End|Page\w+|Enter|Space|Backspace|Delete|Tab|Escape|F\d+)$/.test(event.code);
		if (!mod || (editing && !(event.shiftKey && event.code === 'KeyP'))) {
			event.stopPropagation();
		}
	});
}
