/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The browser engine's process: Volt's Electron binary started by the agent server (not by the
// user), with no window on screen. It opens offscreen pages for the workbench in a browser tab,
// streams what they paint and takes input for them, over the pipe the agent server listens on.
// The pages use the same partitions, permission guards and DevTools-protocol code as the desktop
// app's `<webview>` pages (VoltBrowserPages), in a profile folder of the engine's own.

import { app, BrowserWindow, type WebContents } from 'electron';
import { connect } from 'net';
import { BROWSER_ENGINE_DATA_ENV, BROWSER_ENGINE_PAGE_CALLS, BROWSER_ENGINE_PIPE_ENV, BROWSER_ENGINE_TOKEN_ENV, BROWSER_ENGINE_VIEW_CALLS, BrowserEnginePeer, IBrowserEngineViewOptions, IBrowserEngineViewState } from '../common/browserEngine.js';
import { isBrowserGuestPartition } from '../common/browserGuestPolicy.js';
import { ISandboxBrowserRules } from '../common/sandboxBrowser.js';
import { VOLT_BROWSER_PARTITION } from '../common/voltBrowser.js';
import { guardBrowserPartition } from './browserGuestGuard.js';
import { SandboxBrowserSessions } from './sandboxBrowserSessions.js';
import { VoltBrowserPages } from './voltBrowserPages.js';

/** At most this many frames a second leave for the browser tab. */
const FRAME_INTERVAL_MS = 50;
const FRAME_JPEG_QUALITY = 72;
/** Frames wait while this much is still unsent (a slow link). */
const MAX_UNSENT_BYTES = 6 * 1024 * 1024;
const MIN_SIDE = 80;
const MAX_SIDE = 4096;

interface IEngineView {
	readonly window: BrowserWindow;
	readonly contents: WebContents;
	frameTimer: ReturnType<typeof setTimeout> | undefined;
	lastFrame: number;
	pendingFrame: Electron.NativeImage | undefined;
}

class EnginePages extends VoltBrowserPages {

	constructor(private readonly views: Map<string, IEngineView>, log: (message: string) => void) {
		super({ info: log, warn: (message, error) => log(`${message}${error ? `: ${String(error)}` : ''}`), trace: () => undefined });
	}

	protected browserPage(id: number): WebContents | undefined {
		for (const view of this.views.values()) {
			if (view.contents.id === id) {
				return view.contents.isDestroyed() ? undefined : view.contents;
			}
		}
		return undefined;
	}
}

function clampSide(value: unknown, fallback: number): number {
	const side = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
	return Math.max(MIN_SIDE, Math.min(MAX_SIDE, side));
}

/** Only values JSON carries: what an event's listener in the browser tab reads. */
function plain(value: unknown): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (value && typeof value === 'object') {
		for (const [key, field] of Object.entries(value)) {
			if (field === null || typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') {
				out[key] = field;
			} else if (field && typeof field === 'object' && key === 'editFlags') {
				out[key] = plain(field);
			}
		}
	}
	return out;
}

const CONSOLE_LEVELS: Record<string, number> = { debug: 0, verbose: 0, info: 1, log: 1, warning: 2, error: 3 };

export function runBrowserEngine(): void {
	const pipe = process.env[BROWSER_ENGINE_PIPE_ENV];
	const token = process.env[BROWSER_ENGINE_TOKEN_ENV];
	const dataDir = process.env[BROWSER_ENGINE_DATA_ENV];
	if (!pipe || !token || !dataDir) {
		app.exit(2);
		return;
	}
	// The secret is for the pipe only: pages and child processes never see it.
	delete process.env[BROWSER_ENGINE_TOKEN_ENV];

	// A profile of its own: the desktop app may be running on its profile at the same time.
	// Offscreen pages paint to a bitmap; without a GPU process that is one copy fewer and works on machines with no display.
	// (Both are set by src/main.ts too, before this module loads: they only count before Electron is ready.)
	if (!app.isReady()) {
		app.setPath('userData', dataDir);
		app.disableHardwareAcceleration();
	}
	if (process.platform === 'darwin') {
		// No Dock icon and no menu bar: nothing of the engine is on screen.
		try {
			app.setActivationPolicy('accessory');
		} catch {
			app.dock?.hide();
		}
	}
	app.on('window-all-closed', () => { /* the engine stays up with no pages */ });

	const views = new Map<string, IEngineView>();
	const socket = connect(pipe);
	const peer: BrowserEnginePeer = new BrowserEnginePeer({ send: bytes => socket.write(bytes) }, { call: (method, args) => answer(method, args) });
	const log = (message: string) => peer.emit('log', message);
	const pages = new EnginePages(views, log);
	let sandboxSessions: SandboxBrowserSessions | undefined;

	socket.on('data', chunk => {
		try {
			peer.receive(chunk);
		} catch {
			app.exit(3);
		}
	});
	// The agent server went away (or restarted): nothing is left to show the pages to.
	socket.on('close', () => app.exit(0));
	socket.on('error', () => app.exit(1));
	socket.on('connect', () => {
		void app.whenReady().then(() => peer.emit('hello', token, process.pid));
	});

	const stateOf = (contents: WebContents): IBrowserEngineViewState => ({
		url: contents.getURL(),
		title: contents.getTitle(),
		loading: contents.isLoading(),
		canGoBack: contents.navigationHistory.canGoBack(),
		canGoForward: contents.navigationHistory.canGoForward(),
	});

	const emit = (viewId: string, view: IEngineView, type: string, detail?: Record<string, unknown>) => {
		if (!view.contents.isDestroyed()) {
			peer.emit('view', viewId, { type, detail, state: stateOf(view.contents) });
		}
	};

	const sendFrame = (viewId: string, view: IEngineView) => {
		view.frameTimer = undefined;
		const image = view.pendingFrame;
		if (!image || view.contents.isDestroyed()) {
			return;
		}
		if (socket.writableLength > MAX_UNSENT_BYTES) {
			view.frameTimer = setTimeout(() => sendFrame(viewId, view), FRAME_INTERVAL_MS);
			return;
		}
		view.pendingFrame = undefined;
		view.lastFrame = Date.now();
		const size = image.getSize();
		peer.emit('view', viewId, { type: 'frame', detail: { data: image.toJPEG(FRAME_JPEG_QUALITY).toString('base64'), width: size.width, height: size.height } });
	};

	const createView = (viewId: string, options: IBrowserEngineViewOptions): number => {
		if (views.has(viewId)) {
			throw new Error('That browser view already exists.');
		}
		const partition = isBrowserGuestPartition(options.partition) ? options.partition! : VOLT_BROWSER_PARTITION;
		guardBrowserPartition(partition);
		const window = new BrowserWindow({
			show: false,
			frame: false,
			width: clampSide(options.width, 1280),
			height: clampSide(options.height, 800),
			useContentSize: true,
			webPreferences: {
				offscreen: true,
				partition,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				webviewTag: false,
				backgroundThrottling: false,
			},
		});
		const contents = window.webContents;
		const view: IEngineView = { window, contents, frameTimer: undefined, lastFrame: 0, pendingFrame: undefined };
		views.set(viewId, view);
		if (options.userAgent) {
			contents.setUserAgent(options.userAgent);
		}
		contents.setFrameRate(Math.round(1000 / FRAME_INTERVAL_MS));
		// A page's new window opens in the same tab, as the desktop's `new-window` does.
		contents.setWindowOpenHandler(({ url }) => {
			emit(viewId, view, 'new-window', { url });
			return { action: 'deny' };
		});
		contents.on('paint', (_event, _dirty, image) => {
			view.pendingFrame = image;
			if (view.frameTimer === undefined) {
				view.frameTimer = setTimeout(() => sendFrame(viewId, view), Math.max(0, FRAME_INTERVAL_MS - (Date.now() - view.lastFrame)));
			}
		});
		contents.on('dom-ready', () => emit(viewId, view, 'dom-ready'));
		contents.on('did-start-loading', () => emit(viewId, view, 'did-start-loading'));
		contents.on('did-stop-loading', () => emit(viewId, view, 'did-stop-loading'));
		contents.on('did-finish-load', () => emit(viewId, view, 'did-finish-load'));
		contents.on('did-navigate', (_event, url) => emit(viewId, view, 'did-navigate', { url }));
		contents.on('did-navigate-in-page', (_event, url, isMainFrame) => emit(viewId, view, 'did-navigate-in-page', { url, isMainFrame }));
		contents.on('page-title-updated', (_event, title) => emit(viewId, view, 'page-title-updated', { title }));
		contents.on('page-favicon-updated', (_event, favicons) => emit(viewId, view, 'page-favicon-updated', { favicons }));
		contents.on('did-change-theme-color', (_event, themeColor) => emit(viewId, view, 'did-change-theme-color', { themeColor }));
		contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => emit(viewId, view, 'did-fail-load', { errorCode, errorDescription, validatedURL, isMainFrame }));
		contents.on('context-menu', (_event, params) => emit(viewId, view, 'context-menu', { params: plain(params) }));
		contents.on('cursor-changed', (_event, type) => emit(viewId, view, 'cursor-changed', { cursor: type }));
		(contents as unknown as { on(event: 'console-message', listener: (event: { level?: unknown; message?: unknown; lineNumber?: unknown; sourceId?: unknown }, level?: unknown, message?: unknown, line?: unknown, sourceId?: unknown) => void): void }).on('console-message', (event, level, message, line, sourceId) => {
			const named = typeof event.level === 'string' ? CONSOLE_LEVELS[event.level] : undefined;
			emit(viewId, view, 'console-message', {
				level: typeof level === 'number' ? level : named ?? 1,
				message: String(message ?? event.message ?? ''),
				line: Number(line ?? event.lineNumber ?? 0),
				sourceId: String(sourceId ?? event.sourceId ?? ''),
			});
		});
		contents.on('render-process-gone', (_event, details) => emit(viewId, view, 'did-fail-load', { errorCode: -1, errorDescription: `The page's process ended (${details.reason}).`, validatedURL: contents.getURL(), isMainFrame: true }));
		contents.once('destroyed', () => {
			if (view.frameTimer !== undefined) {
				clearTimeout(view.frameTimer);
			}
			if (views.get(viewId) === view) {
				views.delete(viewId);
			}
		});
		void contents.loadURL('about:blank').catch(() => undefined);
		return contents.id;
	};

	const callView = async (viewId: string, method: string, args: unknown[]): Promise<unknown> => {
		const view = views.get(viewId);
		if (!view || view.contents.isDestroyed()) {
			throw new Error('That browser page is closed.');
		}
		if (!BROWSER_ENGINE_VIEW_CALLS.has(method)) {
			throw new Error(`The browser engine has no ${method}.`);
		}
		const contents = view.contents;
		switch (method) {
			case 'loadURL':
				// Resolves when the load starts: the events say how it went (a replaced load rejects with ERR_ABORTED).
				void contents.loadURL(String(args[0])).catch(() => undefined);
				return undefined;
			case 'goBack': contents.navigationHistory.goBack(); return undefined;
			case 'goForward': contents.navigationHistory.goForward(); return undefined;
			case 'reload': contents.reload(); return undefined;
			case 'reloadIgnoringCache': contents.reloadIgnoringCache(); return undefined;
			case 'stop': contents.stop(); return undefined;
			case 'executeJavaScript': return contents.executeJavaScript(String(args[0]), !!args[1]);
			case 'sendInputEvent': {
				const event = args[0] as { type?: string };
				if (event?.type === 'keyDown' || event?.type === 'char') {
					contents.focus();
				}
				contents.sendInputEvent(event as Electron.MouseInputEvent);
				return undefined;
			}
			case 'insertText': await contents.insertText(String(args[0])); return undefined;
			case 'capturePage': {
				const image = await contents.capturePage();
				const size = image.getSize();
				return image.isEmpty() ? undefined : { data: image.toPNG().toString('base64'), width: size.width, height: size.height };
			}
			case 'setZoomFactor': contents.setZoomFactor(Math.max(0.25, Math.min(5, Number(args[0]) || 1))); return undefined;
			case 'setUserAgent': contents.setUserAgent(String(args[0])); return undefined;
			case 'setSize': {
				const [width, height] = view.window.getContentSize();
				const nextWidth = clampSide(args[0], width);
				const nextHeight = clampSide(args[1], height);
				if (nextWidth !== width || nextHeight !== height) {
					view.window.setContentSize(nextWidth, nextHeight);
				}
				return undefined;
			}
			case 'cut': contents.cut(); return undefined;
			case 'copy': contents.copy(); return undefined;
			case 'paste': contents.paste(); return undefined;
			case 'selectAll': contents.selectAll(); return undefined;
			case 'focus': contents.focus(); return undefined;
		}
		return undefined;
	};

	const callPage = (method: string, args: unknown[]): unknown => {
		if (!BROWSER_ENGINE_PAGE_CALLS.has(method)) {
			throw new Error(`The browser engine has no ${method}.`);
		}
		if (method === 'setSandboxBrowserRules') {
			sandboxSessions ??= new SandboxBrowserSessions(log);
			return sandboxSessions.setRules(String(args[0]), args[1] as ISandboxBrowserRules);
		}
		return (pages as unknown as Record<string, (...callArgs: unknown[]) => unknown>)[method](...args);
	};

	async function answer(method: string, args: unknown[]): Promise<unknown> {
		await app.whenReady();
		switch (method) {
			case 'view.create': return createView(String(args[0]), args[1] as IBrowserEngineViewOptions);
			case 'view.destroy': {
				const view = views.get(String(args[0]));
				views.delete(String(args[0]));
				if (view && !view.window.isDestroyed()) {
					view.window.destroy();
				}
				return undefined;
			}
			case 'view.call': return callView(String(args[0]), String(args[1]), Array.isArray(args[2]) ? args[2] : []);
			case 'page': return callPage(String(args[0]), Array.isArray(args[1]) ? args[1] : []);
			case 'pids': return app.getAppMetrics().map(metric => metric.pid);
		}
		throw new Error(`The browser engine has no ${method}.`);
	}
}
