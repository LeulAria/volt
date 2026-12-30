/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../../base/common/uuid.js';
import { IBrowserEngineViewEvent, IBrowserEngineViewState, IVoltBrowserEngineService } from '../../../../../platform/voltBrowser/common/browserEngine.js';

/** Electron's key names for `sendInputEvent`, from `KeyboardEvent.key`. */
const KEY_NAMES: Record<string, string> = {
	ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', Esc: 'Escape', Del: 'Delete',
};
/** Keys that are only modifiers: the page hears them with the key they modify. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'Dead', 'Process', 'Unidentified']);
/** Chromium's cursor names that CSS spells differently. */
const CURSORS: Record<string, string> = { hand: 'pointer', pointer: 'default', 'ns-resize': 'ns-resize', 'ew-resize': 'ew-resize', 'i-beam': 'text', ibeam: 'text', cross: 'crosshair', hand2: 'pointer', 'not-allowed': 'not-allowed', move: 'move', wait: 'wait', progress: 'progress', help: 'help', grab: 'grab', grabbing: 'grabbing', 'zoom-in': 'zoom-in', 'zoom-out': 'zoom-out', 'col-resize': 'col-resize', 'row-resize': 'row-resize', text: 'text', default: 'default' };

function modifiersOf(e: MouseEvent | KeyboardEvent | TouchEvent): string[] {
	const out: string[] = [];
	if (e.shiftKey) { out.push('shift'); }
	if (e.ctrlKey) { out.push('control'); }
	if (e.altKey) { out.push('alt'); }
	if (e.metaKey) { out.push('meta'); }
	return out;
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
	const text = atob(data);
	const bytes = new Uint8Array(new ArrayBuffer(text.length));
	for (let i = 0; i < text.length; i++) {
		bytes[i] = text.charCodeAt(i);
	}
	return bytes;
}

/**
 * The preview's page in a browser tab, run by the browser engine on the computer: an element that
 * answers what the preview asks of Electron's `<webview>` (the same methods and events, so the
 * Browser tab, comments, and the agents' browser tools work on it unchanged), draws the frames the
 * engine streams and sends it the pointer and the keys. It is a `<webview>` by name, so the
 * preview's styles for the page (device mode, the desktop-width preview) apply to it as they are.
 *
 * `onUnavailable` hears that this computer cannot run the engine (the caller shows pages another
 * way from then on).
 */
export function createBrowserEngineFrame(doc: Document, engine: IVoltBrowserEngineService, onUnavailable: (reason: string) => void): HTMLElement {
	const host = doc.createElement('webview');
	const canvas = doc.createElement('canvas');
	canvas.tabIndex = 0;
	canvas.style.cssText = 'flex: 1 1 auto; min-width: 0; min-height: 0; width: 100%; height: 100%; outline: none; display: block; touch-action: none;';
	host.appendChild(canvas);
	const view = doc.defaultView!;

	const viewId = generateUuid();
	let state: IBrowserEngineViewState = { url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false };
	let webContentsId: number | undefined;
	let disposed = false;
	let created: Promise<void> | undefined;

	const dispatch = (type: string, detail: Record<string, unknown> = {}) => host.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), detail));

	//#region Frames

	let decoding = false;
	let waiting: { data: string } | undefined;
	const paint = (frame: { data: string }) => {
		if (decoding) {
			waiting = frame; // Only the newest frame matters.
			return;
		}
		decoding = true;
		view.createImageBitmap(new Blob([decodeBase64(frame.data)], { type: 'image/jpeg' })).then(bitmap => {
			if (!disposed) {
				if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
					canvas.width = bitmap.width;
					canvas.height = bitmap.height;
				}
				canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
			}
			bitmap.close();
		}, () => undefined).finally(() => {
			decoding = false;
			const next = waiting;
			waiting = undefined;
			if (next && !disposed) {
				paint(next);
			}
		});
	};

	const onEvent = (event: IBrowserEngineViewEvent) => {
		if (disposed) {
			return;
		}
		if (event.state) {
			state = event.state;
		}
		const detail = event.detail ?? {};
		switch (event.type) {
			case 'frame':
				paint(detail as { data: string });
				return;
			case 'cursor-changed':
				canvas.style.cursor = CURSORS[String(detail.cursor)] ?? 'default';
				return;
			case 'engine-gone':
				webContentsId = undefined;
				created = undefined;
				dispatch('did-fail-load', { errorCode: -1, errorDescription: String(detail.reason ?? ''), validatedURL: state.url, isMainFrame: true });
				dispatch('did-stop-loading');
				return;
		}
		dispatch(event.type, detail);
	};
	const listener = engine.onViewEvent(viewId)(onEvent);

	//#endregion

	//#region The page in the engine

	const size = () => ({ width: host.offsetWidth || 1280, height: host.offsetHeight || 800 });
	/** Opens the page in the engine once: after the preview set the element's attributes (profile, user agent). */
	const ensure = (): Promise<void> => created ??= Promise.resolve().then(async () => {
		if (disposed) {
			throw new Error('closed');
		}
		try {
			webContentsId = await engine.createView(viewId, { ...size(), partition: host.getAttribute('partition') ?? undefined, userAgent: host.getAttribute('useragent') ?? undefined });
		} catch (err) {
			created = undefined;
			const reason = err instanceof Error ? err.message : String(err);
			const status = await engine.status().catch(() => ({ available: false, reason }));
			if (!status.available) {
				onUnavailable(status.reason ?? reason);
			}
			dispatch('did-fail-load', { errorCode: -1, errorDescription: reason, validatedURL: state.url, isMainFrame: true });
			throw err;
		}
		if (disposed) {
			void engine.destroyView(viewId).catch(() => undefined);
		}
	});
	const call = <T>(method: string, ...args: unknown[]): Promise<T> => ensure().then(() => engine.callView(viewId, method, args) as Promise<T>);
	const send = (method: string, ...args: unknown[]): void => void call(method, ...args).catch(() => undefined);

	// The engine's page is as large as the element (its layout size: a scaled device preview keeps its viewport).
	let sentSize = '';
	const syncSize = () => {
		const next = size();
		const key = `${next.width}x${next.height}`;
		if (host.offsetWidth && host.offsetHeight && key !== sentSize) {
			sentSize = key;
			send('setSize', next.width, next.height);
		}
	};
	const resizeObserver = new view.ResizeObserver(() => syncSize());
	resizeObserver.observe(host);
	view.queueMicrotask(() => void ensure().then(syncSize, () => undefined));

	//#endregion

	//#region Input

	/** A pointer position in the page's own pixels (the element may be scaled). */
	const point = (clientX: number, clientY: number) => {
		const rect = canvas.getBoundingClientRect();
		return {
			x: Math.round((clientX - rect.left) * (host.offsetWidth || rect.width) / (rect.width || 1)),
			y: Math.round((clientY - rect.top) * (host.offsetHeight || rect.height) / (rect.height || 1)),
		};
	};
	const button = (e: MouseEvent) => e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
	const on = <K extends keyof HTMLElementEventMap>(type: K, handler: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => canvas.addEventListener(type, handler, options);

	on('mousemove', e => send('sendInputEvent', { type: 'mouseMove', ...point(e.clientX, e.clientY), modifiers: [...modifiersOf(e), ...(e.buttons & 1 ? ['leftButtonDown'] : [])], ...(e.buttons & 1 ? { button: 'left' } : {}) }));
	on('mousedown', e => {
		canvas.focus();
		e.preventDefault();
		send('sendInputEvent', { type: 'mouseDown', ...point(e.clientX, e.clientY), button: button(e), clickCount: Math.max(1, e.detail), modifiers: modifiersOf(e) });
	});
	on('mouseup', e => send('sendInputEvent', { type: 'mouseUp', ...point(e.clientX, e.clientY), button: button(e), clickCount: Math.max(1, e.detail), modifiers: modifiersOf(e) }));
	on('mouseleave', () => send('sendInputEvent', { type: 'mouseMove', x: -1, y: -1 }));
	// The page's own menu comes from the engine's `context-menu` event.
	on('contextmenu', e => e.preventDefault());
	on('wheel', e => {
		e.preventDefault();
		const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? host.offsetHeight : 1;
		// Electron's wheel deltas point the other way from the DOM's.
		send('sendInputEvent', { type: 'mouseWheel', ...point(e.clientX, e.clientY), deltaX: -e.deltaX * unit, deltaY: -e.deltaY * unit, canScroll: true, modifiers: modifiersOf(e) });
	}, { passive: false });

	// A finger scrolls the page; a tap is the browser's own mouse press and release.
	let touch: { x: number; y: number } | undefined;
	on('touchstart', e => {
		touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : undefined;
	}, { passive: true });
	on('touchmove', e => {
		if (!touch || e.touches.length !== 1) {
			return;
		}
		e.preventDefault();
		const next = { x: e.touches[0].clientX, y: e.touches[0].clientY };
		send('sendInputEvent', { type: 'mouseWheel', ...point(next.x, next.y), deltaX: next.x - touch.x, deltaY: next.y - touch.y, canScroll: true });
		touch = next;
	}, { passive: false });

	const keyName = (e: KeyboardEvent) => KEY_NAMES[e.key] ?? e.key;
	on('keydown', e => {
		if (MODIFIER_KEYS.has(e.key) || e.isComposing) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		const modifiers = modifiersOf(e);
		send('sendInputEvent', { type: 'keyDown', keyCode: keyName(e), modifiers });
		const typed = e.key === 'Enter' ? '\r' : e.key.length === 1 ? e.key : undefined;
		if (typed !== undefined && !e.ctrlKey && !e.metaKey) {
			send('sendInputEvent', { type: 'char', keyCode: typed, modifiers });
		}
	});
	on('keyup', e => {
		if (MODIFIER_KEYS.has(e.key)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		send('sendInputEvent', { type: 'keyUp', keyCode: keyName(e), modifiers: modifiersOf(e) });
	});
	on('paste', e => {
		const text = e.clipboardData?.getData('text/plain');
		if (text) {
			e.preventDefault();
			send('insertText', text);
		}
	});
	// Focus does not bubble: the preview listens for it on the page's element.
	on('focus', () => {
		send('focus');
		dispatch('focus');
	});

	//#endregion

	const elementRemove = host.remove.bind(host);
	Object.assign(host, {
		loadURL: (url: string): Promise<void> => {
			state = { ...state, url, loading: true };
			return call<void>('loadURL', url);
		},
		getURL: () => state.url,
		getTitle: () => state.title,
		canGoBack: () => state.canGoBack,
		canGoForward: () => state.canGoForward,
		isLoading: () => state.loading,
		goBack: () => send('goBack'),
		goForward: () => send('goForward'),
		reload: () => send('reload'),
		reloadIgnoringCache: () => send('reloadIgnoringCache'),
		stop: () => send('stop'),
		setZoomFactor: (factor: number) => send('setZoomFactor', factor),
		setUserAgent: (userAgent: string) => send('setUserAgent', userAgent),
		executeJavaScript: (code: string, userGesture?: boolean) => call<unknown>('executeJavaScript', code, !!userGesture),
		sendInputEvent: (event: unknown) => send('sendInputEvent', event),
		insertText: (text: string) => call<void>('insertText', text),
		capturePage: async () => {
			const shot = await call<{ data: string; width: number; height: number } | undefined>('capturePage');
			return {
				isEmpty: () => !shot,
				toDataURL: () => shot ? `data:image/png;base64,${shot.data}` : '',
				toPNG: () => shot ? decodeBase64(shot.data) : new Uint8Array(0),
			};
		},
		getWebContentsId: () => webContentsId,
		cut: () => send('cut'),
		copy: () => send('copy'),
		paste: () => send('paste'),
		selectAll: () => send('selectAll'),
		focus: () => canvas.focus(),
		remove: () => {
			if (!disposed) {
				disposed = true;
				listener.dispose();
				resizeObserver.disconnect();
				if (webContentsId !== undefined || created) {
					void engine.destroyView(viewId).catch(() => undefined);
				}
			}
			elementRemove();
		},
	});
	return host;
}
