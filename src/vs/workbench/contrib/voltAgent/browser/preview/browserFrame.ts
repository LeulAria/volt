/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { fromProxiedPath, toProxiedPath } from '../../../../../platform/voltBrowser/common/browserEngine.js';

let engineFrameFactory: ((doc: Document) => HTMLElement | undefined) | undefined;

/**
 * The workbench in a browser tab sets how a page is shown by the computer's browser engine
 * (browserEngineFrame.ts). The factory answers undefined when this computer cannot run it.
 */
export function setBrowserEngineFrameFactory(factory: ((doc: Document) => HTMLElement | undefined) | undefined): void {
	engineFrameFactory = factory;
}

/** Whether pages run in the computer's browser engine here (scripting, input and screenshots work as on the desktop). */
export function hasBrowserEngineFrame(): boolean {
	return !!engineFrameFactory;
}

/**
 * The preview's page in a browser tab, where Electron's `<webview>` does not exist. With the
 * computer's browser engine it is that engine's page, drawn here, and everything the desktop's
 * page does works. Without it (the engine cannot start on that computer) it is an iframe that
 * answers the calls and events the preview uses to show a page (load, back and forward, reload,
 * title, loading state); scripting the page, input automation, screenshots and devtools are then
 * not there (the preview checks for those before it calls them).
 *
 * In the iframe, a page on the server's own machine (`localhost:5173`) is asked for through the
 * agent server (`/proxy/5173/`) when the browser is elsewhere (a phone, another computer), so a dev
 * server that listens on loopback only shows up there too.
 */
export function createBrowserFrame(doc: Document): HTMLElement {
	const engineFrame = engineFrameFactory?.(doc);
	if (engineFrame) {
		return engineFrame;
	}
	const frame = doc.createElement('iframe');
	frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads');
	frame.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen; camera; microphone; geolocation');
	frame.setAttribute('referrerpolicy', 'no-referrer');
	frame.style.border = '0';

	const history: string[] = [];
	let index = -1;
	let current = 'about:blank';
	let loading = false;

	const emit = (type: string, detail: Record<string, unknown> = {}) => {
		frame.dispatchEvent(Object.assign(new Event(type), detail));
	};
	const show = (url: string) => {
		current = url;
		loading = true;
		emit('did-start-loading');
		frame.src = reachable(url, doc);
	};
	const title = () => {
		try {
			return frame.contentDocument?.title ?? '';
		} catch {
			return ''; // another origin
		}
	};

	frame.addEventListener('load', () => {
		loading = false;
		// Same-origin pages can tell where a link took them.
		try {
			const location = frame.contentWindow?.location;
			// A proxied page's address is the local one it stands for.
			const href = location ? (location.origin === doc.defaultView?.location.origin ? fromProxiedPath(location.pathname + location.search + location.hash) : undefined) ?? location.href : undefined;
			if (href && href !== 'about:blank' && href !== current) {
				current = href;
				if (history[index] !== href) {
					history.splice(index + 1, history.length, href);
					index = history.length - 1;
				}
			}
		} catch {
			// another origin
		}
		emit('dom-ready');
		if (current !== 'about:blank') {
			emit('did-navigate', { url: current });
			const text = title();
			if (text) {
				emit('page-title-updated', { title: text });
			}
		}
		emit('did-finish-load');
		emit('did-stop-loading');
	});

	Object.assign(frame, {
		loadURL(url: string): Promise<void> {
			history.splice(index + 1, history.length, url);
			index = history.length - 1;
			show(url);
			return Promise.resolve();
		},
		getURL: () => current,
		getTitle: title,
		canGoBack: () => index > 0,
		canGoForward: () => index < history.length - 1,
		goBack(): void {
			if (index > 0) {
				show(history[--index]);
			}
		},
		goForward(): void {
			if (index < history.length - 1) {
				show(history[++index]);
			}
		},
		reload: () => show(current),
		reloadIgnoringCache: () => show(current),
		isLoading: () => loading,
		stop(): void {
			try {
				frame.contentWindow?.stop();
			} catch {
				// another origin
			}
			loading = false;
			emit('did-stop-loading');
		},
		setZoomFactor(factor: number): void {
			frame.style.zoom = String(factor);
		},
	});
	return frame;
}

/** `localhost` is the server's; a browser on another device reaches it through the agent server's proxy. */
function reachable(url: string, doc: Document): string {
	const page = doc.defaultView?.location;
	if (!page || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(page.hostname)) {
		return url;
	}
	return toProxiedPath(url) ?? url;
}
