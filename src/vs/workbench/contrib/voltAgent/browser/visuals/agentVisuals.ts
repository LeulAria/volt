/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentVisuals.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { CodeWindow } from '../../../../../base/browser/window.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { parseVoltLink } from '../../../../../platform/voltLinks/common/voltLinks.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { OPEN_VOLT_LINK_COMMAND_ID } from '../links/voltLinkActions.js';
import { WebviewThemeDataProvider } from '../../../webview/browser/themeing.js';
import { IWebviewElement, IWebviewService, WebviewContentPurpose } from '../../../webview/browser/webview.js';
import type { IVisualBlock } from '../blocks/agentBlocks.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { OPEN_NOTES_COMMAND_ID, OPEN_NOTES_IN_TOOLS_COMMAND_ID } from '../notes/notesInput.js';
import { OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, OPEN_SCRATCH_BOARD_COMMAND_ID } from '../scratchBoard/scratchBoardInput.js';
import { DotLoaderShape, renderDotLoader } from './agentDotLoader.js';
import { themeKind, visualThemeCss } from './visualTheme.js';
import { dispatchPageChannel, IPageChannelPort, pageHeightFor, PAGE_SEND_INTERVAL_MS, PageRequest, parsePageRequest, setPageContext } from './agentVisualBridge.js';
import { openCanvas, renderCanvasBuilding, renderCanvasCard } from './canvas/canvasCard.js';
import { buildCanvasPage } from './canvas/canvasPage.js';
import { IVoltCanvasService } from './canvas/canvasService.js';
import { CanvasView, renderCanvasMissing } from './canvas/canvasView.js';
import { buildVisualPage, VISUAL_COLUMN_WIDTH, VISUAL_MAX_HEIGHT, VISUAL_MIN_HEIGHT } from './agentVisualPage.js';
import { IVoltChartsHandle, IVoltChartsRuntime, IVoltChartsStrings, voltChartsRuntime } from './voltChartsRuntime.js';

/** Opens a chat by id (`OPEN_AGENT_COMMAND_ID`, kept as a string to stay clear of the editor's imports). */
const OPEN_AGENT_COMMAND = 'workbench.action.voltAgent.openSession';

//#region Engine and theme

const runtimes = new WeakMap<Window, IVoltChartsRuntime>();

/** The chart engine for a window (each window gets its own, bound to its document). */
export function voltCharts(win: Window): IVoltChartsRuntime {
	let runtime = runtimes.get(win);
	if (!runtime) {
		runtime = voltChartsRuntime(win as Window & typeof globalThis);
		runtimes.set(win, runtime);
	}
	return runtime;
}

export function voltChartStrings(): Partial<IVoltChartsStrings> {
	return {
		emptyTitle: localize('voltCharts.emptyTitle', "No data yet"),
		emptyMessage: localize('voltCharts.emptyMessage', "Values will appear here once there is something to show."),
		loading: localize('voltCharts.loading', "Loading"),
		all: localize('voltCharts.all', "All"),
		fewer: localize('voltCharts.fewer', "fewer"),
		more: localize('voltCharts.more', "more"),
		showAll: localize('voltCharts.showAll', "Show all"),
		showLess: localize('voltCharts.showLess', "Show less"),
		zoomHint: localize('voltCharts.zoomHint', "Click to zoom in. Right click or Esc to zoom out."),
		open: localize('voltCharts.open', "Click to open"),
		total: localize('voltCharts.total', "Total"),
		other: localize('voltCharts.other', "Other"),
		vsPrevious: localize('voltCharts.vsPrevious', "vs previous"),
		chart: localize('voltCharts.chart', "Chart"),
		zoomIn: localize('voltCharts.zoomIn', "Click to zoom in"),
		ofParent: localize('voltCharts.ofParent', "of {0}"),
		ofPrevious: localize('voltCharts.ofPrevious', "of the previous stage"),
		ofFirst: localize('voltCharts.ofFirst', "Share of the first stage"),
		logScale: localize('voltCharts.logScale', "Widths are log-scaled; the numbers are exact."),
		candleOpen: localize('voltCharts.candleOpen', "Open"),
		candleHigh: localize('voltCharts.candleHigh', "High"),
		candleLow: localize('voltCharts.candleLow', "Low"),
		candleClose: localize('voltCharts.candleClose', "Close"),
		rising: localize('voltCharts.rising', "Up"),
		falling: localize('voltCharts.falling', "Down"),
	};
}

//#endregion

//#region Links out of a visual

export interface IVisualHostContext {
	readonly instantiationService: IInstantiationService;
	readonly onOpenPath?: (path: string, startLine?: number, endLine?: number) => void;
	readonly onOpenUrl?: (url: string) => void;
	readonly onCopyText?: (text: string) => void;
	/** A page under the pointer took a wheel event: scroll the transcript instead. */
	readonly onWheel?: (event: IMouseWheelEvent) => void;
	/** Shows the visual full size; `store` is disposed when it closes. */
	readonly onExpandVisual?: (title: string, content: HTMLElement, store: IDisposable) => void;
	/** The chat the visual is shown in (page state for its next turn). */
	readonly sessionId?: string;
	/** A page asked to send a message as the user (`send`), or to put one in the composer. */
	readonly onPagePrompt?: (text: string, page: string, send: boolean) => void;
}

/** A `volt://` link (`volt://session/<id>`, `volt://file/<path>#L12-20`), a local path, or a web link. */
export function openVisualHref(href: string, ctx: IVisualHostContext): void {
	const link = parseVoltLink(href);
	if (link?.kind === 'file' && !link.project && !link.chat && !link.env) {
		ctx.onOpenPath?.(link.path, link.line, link.endLine);
		return;
	}
	if (link) {
		const plainChat = link.kind === 'session' && !link.turn && !link.env;
		ctx.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand(plainChat ? OPEN_AGENT_COMMAND : OPEN_VOLT_LINK_COMMAND_ID, plainChat ? link.id : href));
		return;
	}
	// Agents also write absolute paths, after `volt://file/` too; a link from outside Volt can't carry one.
	const file = /^volt:\/\/file\/((?:\/|[a-z]:[\\/])[^#]*)(?:#L(\d+)(?:-L?(\d+))?)?/i.exec(href) ?? /^(?:file:\/\/)?(\/[^#]+)(?:#L(\d+)(?:-L?(\d+))?)?$/i.exec(href);
	if (file) {
		let path = file[1];
		try {
			path = decodeURIComponent(path);
		} catch {
			// keep it as written
		}
		ctx.onOpenPath?.(path, file[2] ? Number(file[2]) : undefined, file[3] ? Number(file[3]) : undefined);
		return;
	}
	if (/^https?:\/\//i.test(href)) {
		if (/^https?:\/\/(localhost|127\.|\[::1\])/i.test(href) && ctx.onOpenUrl) {
			ctx.onOpenUrl(href);
			return;
		}
		ctx.instantiationService.invokeFunction(accessor => accessor.get(IOpenerService).open(URI.parse(href), { openExternal: true }));
	}
}

//#endregion

//#region Live visuals (kept across transcript redraws)

/**
 * The transcript rebuilds its last exchange on every streamed frame. A chart is plain DOM, so its
 * node simply moves into the new row and keeps its hover state. A page lives in an iframe, which
 * reloads when it leaves the document, so its frame is moved with `moveBefore` (an atomic move
 * that keeps the frame alive) once the new row is in the document; see `adoptVisualFrames`.
 */
interface ILiveChart {
	readonly element: HTMLElement;
	handle: IVoltChartsHandle | undefined;
	ctx: IVisualHostContext;
}

interface ILiveFrame {
	readonly element: HTMLElement;
	webview: IWebviewElement | undefined;
	readonly store: DisposableStore;
	ctx: IVisualHostContext;
	height: number;
	readonly key: string;
	readonly title: string;
	/** Shown over the chat (top layer), in place: the page keeps its state. */
	fullscreen?: DisposableStore;
	lastSend?: number;
	/** The mounted page's channel port (Volt-built pages talk to their host through it). */
	port?: IPageChannelPort;
}

let portSeq = 0;

/** A channel port for the page mounted in `webview`; it goes with `store`. */
function createPort(frame: ILiveFrame, webview: IWebviewElement, store: DisposableStore, win: CodeWindow): IPageChannelPort {
	const listeners: (() => void)[] = [];
	store.add(toDisposable(() => {
		for (const listener of listeners.splice(0)) {
			listener();
		}
	}));
	return {
		id: `page-${++portSeq}`,
		get title() {
			return frame.title;
		},
		get sessionId() {
			return frame.ctx.sessionId;
		},
		post: message => void webview.postMessage(message),
		focused: () => frame.element.contains(win.document.activeElement),
		prompt: (text, send) => {
			const now = Date.now();
			if (send && frame.lastSend && now - frame.lastSend < PAGE_SEND_INTERVAL_MS) {
				send = false;
			}
			if (send) {
				frame.lastSend = now;
				setFrameFullscreen(frame, false, win);
			}
			frame.ctx.onPagePrompt?.(text, frame.title, send);
		},
		open: href => openVisualHref(href, frame.ctx),
		copy: text => frame.ctx.onCopyText?.(text),
		onDispose: listener => {
			if (store.isDisposed) {
				listener();
			} else {
				listeners.push(listener);
			}
		},
	};
}

/** How a page frame opens: heights measured at several widths, and the agent's cap. */
interface IFrameSizing {
	readonly heights?: readonly (readonly [number, number])[];
	readonly cap?: number;
}

/** The reply column's width last seen by a frame, for sizing frames before they are in the document. */
let replyWidth = VISUAL_COLUMN_WIDTH;

const MAX_LIVE_CHARTS = 48;
const MAX_LIVE_FRAMES = 10;
const liveCharts = new Map<string, ILiveChart>();
const liveFrames = new Map<string, ILiveFrame>();
const specs = new Map<string, Promise<unknown>>();
const pages = new Map<string, Promise<string | undefined>>();

function touch<T>(map: Map<string, T>, key: string, value: T, max: number, evict: (value: T) => void): void {
	map.delete(key);
	map.set(key, value);
	for (const [oldKey, oldValue] of map) {
		if (map.size <= max) {
			break;
		}
		if (oldKey !== key) {
			map.delete(oldKey);
			evict(oldValue);
		}
	}
}

function loadAttachment(ctx: IVisualHostContext, ref: string): Promise<Uint8Array | undefined> {
	return ctx.instantiationService.invokeFunction(accessor => accessor.get(IAgentHistoryService).getAttachment(ref)).then(file => file?.bytes);
}

function loadSpec(ctx: IVisualHostContext, ref: string): Promise<unknown> {
	let pending = specs.get(ref);
	if (!pending) {
		pending = loadAttachment(ctx, ref).then(bytes => bytes ? JSON.parse(new TextDecoder().decode(bytes)) as unknown : undefined).catch(() => undefined);
		specs.set(ref, pending);
		if (specs.size > 64) {
			specs.delete(specs.keys().next().value!);
		}
	}
	return pending;
}

const canvasPages = new Map<string, Promise<string | undefined>>();

/**
 * A canvas in the chat: the canvas as this call left it (canvas_render: v1, canvas_update: its
 * version), pinned there so later changes do not rewrite the chat's history. A canvas kept before
 * versions were stored shows as it is now; one no longer stored falls back to the page saved with the call.
 */
function loadCanvasPage(ctx: IVisualHostContext, block: IVisualBlock): Promise<string | undefined> {
	const canvasId = block.canvas!;
	const version = Number(/@(\d+)$/.exec(block.ref)?.[1]) || 1;
	const key = `${canvasId}@${version}`;
	let pending = canvasPages.get(key);
	if (!pending) {
		const canvas = ctx.instantiationService.invokeFunction(accessor => accessor.get(IVoltCanvasService));
		pending = (async () => {
			const kept = await canvas.getVersion(canvasId, version);
			const doc = kept ?? await canvas.get(canvasId);
			if (!doc) {
				return block.kind === 'html' ? loadPage(ctx, block.ref) : undefined;
			}
			return buildCanvasPage(canvas.pageData(doc, 'inline', undefined, !!kept));
		})().catch(() => undefined);
		canvasPages.set(key, pending);
		if (canvasPages.size > 16) {
			canvasPages.delete(canvasPages.keys().next().value!);
		}
	}
	return pending;
}

function loadPage(ctx: IVisualHostContext, ref: string): Promise<string | undefined> {
	let pending = pages.get(ref);
	if (!pending) {
		pending = loadAttachment(ctx, ref).then(bytes => bytes ? new TextDecoder().decode(bytes) : undefined).catch(() => undefined);
		pages.set(ref, pending);
		if (pages.size > 16) {
			pages.delete(pages.keys().next().value!);
		}
	}
	return pending;
}

/** A chart for `key` in `host`: the live one moved here, or a new one. */
export function mountChart(host: HTMLElement, key: string, spec: unknown, ctx: IVisualHostContext, animate = true): IVoltChartsHandle {
	const live = liveCharts.get(key);
	if (live) {
		live.ctx = ctx;
		host.appendChild(live.element);
		touch(liveCharts, key, live, MAX_LIVE_CHARTS, value => value.handle?.dispose());
		return live.handle!;
	}
	const element = $('.volt-agent-visual-chart');
	host.appendChild(element);
	const entry: ILiveChart = { element, ctx, handle: undefined };
	const handle = voltCharts(getWindow(host)).render(element, spec, {
		strings: voltChartStrings(),
		animate,
		onOpen: href => openVisualHref(href, entry.ctx),
	});
	entry.handle = handle;
	touch(liveCharts, key, entry, MAX_LIVE_CHARTS, value => value.handle?.dispose());
	return handle;
}

/**
 * The height each page reached here, by key, at the width it was measured: a page mounted again
 * (scrolled back near the screen, a reloaded host, evicted from {@link liveFrames}) opens at that
 * height instead of growing from its estimate and pushing the chat around.
 */
const seenHeights = new Map<string, readonly [number, number]>();

/** Keys of pages that have already loaded once in this window. */
const shownPages = new Set<string>();

/** The opening height for a page: what it reached here at this width, else the measured publish heights, else its hint. */
function openingHeight(key: string, heights: readonly (readonly [number, number])[] | undefined, cap: number | undefined, hint: number | undefined): number {
	const seen = seenHeights.get(key);
	if (seen && Math.abs(seen[0] - replyWidth) <= 2) {
		return frameHeight(seen[1]);
	}
	return frameHeight(pageHeightFor(replyWidth, heights, cap) ?? hint);
}

function frameHeight(height: number | undefined): number {
	return Math.round(Math.min(VISUAL_MAX_HEIGHT, Math.max(VISUAL_MIN_HEIGHT, height ?? 360)));
}

function createFrame(key: string, title: string, html: string, height: number | undefined, ctx: IVisualHostContext, win: CodeWindow, sizing: IFrameSizing = {}): ILiveFrame {
	const store = new DisposableStore();
	const element = $('.volt-agent-visual-frame');
	const opening = openingHeight(key, sizing.heights, sizing.cap, height);
	element.style.height = `${opening}px`;
	const frame: ILiveFrame = {
		element,
		store,
		ctx,
		height: opening,
		webview: undefined,
		key,
		title,
	};
	store.add(toDisposable(() => frame.fullscreen?.dispose()));
	// A skeleton until the page reports its size (it has loaded and laid out), or 4s at most.
	const skeleton = renderVisualSkeleton(element, 'page');
	const settle = () => skeleton.remove();
	const timer = win.setTimeout(settle, 4000);
	store.add(toDisposable(() => win.clearTimeout(timer)));
	const current = store.add(new MutableDisposable<DisposableStore>());
	const mount = () => {
		const webviewStore = current.value = new DisposableStore();
		ctx.instantiationService.invokeFunction(accessor => {
			const webviewService = accessor.get(IWebviewService);
			const themeService = accessor.get(IThemeService);
			const webview = webviewStore.add(webviewService.createWebviewElement({
				title,
				origin: key,
				options: { enableFindWidget: false, purpose: WebviewContentPurpose.ChatOutputItem, tryRestoreScrollPosition: false, disableServiceWorker: true },
				contentOptions: { allowScripts: true, localResourceRoots: [] },
				extension: undefined,
			}));
			frame.webview = webview;
			const theme = themeService.getColorTheme();
			const still = shownPages.has(key);
			shownPages.add(key);
			webview.setHtml(buildVisualPage(html, { themeCss: visualThemeCss(theme), kind: themeKind(theme), still }));
			webviewStore.add(themeService.onDidColorThemeChange(next => {
				void webview.postMessage({ type: 'volt-theme', css: visualThemeCss(next), kind: themeKind(next) });
			}));
			webviewStore.add(autorun(reader => {
				const size = reader.readObservable(webview.intrinsicContentSize);
				if (size?.height) {
					frame.height = frameHeight(sizing.cap ? Math.min(sizing.cap, size.height) : size.height);
					element.style.height = `${frame.height}px`;
					if (element.clientWidth) {
						replyWidth = element.clientWidth;
						seenHeights.set(key, [element.clientWidth, frame.height]);
					}
					settle();
				}
			}));
			// The page posts its wheel events as plain data; the transcript's scrollable calls
			// preventDefault/stopPropagation on what it handles, so give it no-op ones (as chat does).
			webviewStore.add(webview.onDidWheel(event => frame.ctx.onWheel?.({ ...event, preventDefault: () => { }, stopPropagation: () => { } })));
			webviewStore.add(webview.onDidClickLink(link => openVisualHref(link, frame.ctx)));
			frame.port = createPort(frame, webview, webviewStore, win);
			webviewStore.add(webview.onMessage(event => {
				const request = parsePageRequest(event.message);
				if (request) {
					handlePageRequest(frame, request, win);
				}
			}));
			webview.mountTo(element, win);
			webviewStore.add(onHostReloaded(element, () => {
				// Out of the event: the old webview goes and a new one loads the page.
				win.setTimeout(() => {
					if (current.value === webviewStore && !store.isDisposed) {
						mount();
					}
				}, 0);
			}));
		});
	};
	mount();
	return frame;
}

/**
 * An iframe that leaves the document loses its page; when it comes back it loads the empty webview
 * host again, which shows nothing and swallows every wheel event over it (the transcript stops
 * scrolling there). That happens behind our back whenever the editor is hidden (another editor,
 * the Usage page) and shown again. A host can not be reliably re-primed in place, so `onReload`
 * fires on any load after the first, and the caller swaps in a fresh webview.
 */
function onHostReloaded(element: HTMLElement, onReload: () => void): IDisposable {
	const iframe = element.querySelector('iframe');
	if (!iframe) {
		return toDisposable(() => { });
	}
	let loaded = false;
	return addDisposableListener(iframe, 'load', () => {
		if (!iframe.getAttribute('src')) {
			return;
		}
		if (loaded) {
			onReload();
		}
		loaded = true;
	});
}

/** Puts the live frame for each slot under `root` into its slot, keeping the page alive where it can. */
export function adoptVisualFrames(root: ParentNode): void {
	for (const slot of Array.from(root.querySelectorAll<HTMLElement>('.volt-agent-visual-slot[data-visual]'))) {
		const live = liveFrames.get(slot.dataset.visual!);
		const parent = slot.parentElement;
		if (!live || !parent) {
			continue;
		}
		const moveBefore = (parent as HTMLElement & { moveBefore?(node: Node, child: Node | null): void }).moveBefore;
		if (live.element.isConnected && slot.isConnected && moveBefore) {
			try {
				moveBefore.call(parent, live.element, slot);
				slot.remove();
				continue;
			} catch {
				// Not movable atomically (another document): fall back to a reload.
			}
		}
		// A frame that was out of the document reloads its host as it comes back; its load
		// listener (watchFrameReloads) puts the page back.
		slot.replaceWith(live.element);
	}
}

/**
 * Before a full redraw: moves every live page under `root` into `parking` (connected, so it stays
 * loaded) and leaves a slot in its place, for `adoptVisualFrames` to fill again.
 */
export function parkVisualFrames(root: ParentNode, parking: HTMLElement): void {
	const moveBefore = (parking as HTMLElement & { moveBefore?(node: Node, child: Node | null): void }).moveBefore;
	for (const [key, live] of liveFrames) {
		if (!root.contains(live.element) || !live.element.isConnected || !parking.isConnected || !moveBefore) {
			continue;
		}
		const slot = $('.volt-agent-visual-slot');
		slot.dataset.visual = key;
		slot.style.height = `${live.height}px`;
		live.element.before(slot);
		try {
			moveBefore.call(parking, live.element, null);
		} catch {
			slot.remove();
		}
	}
}

/** A page for `key` in `host`. A live one is adopted (now, or after the caller connects the new row). */
function mountFrame(host: HTMLElement, key: string, title: string, html: string, height: number | undefined, ctx: IVisualHostContext, sizing: IFrameSizing = {}): void {
	const live = liveFrames.get(key);
	if (live) {
		live.ctx = ctx;
		touch(liveFrames, key, live, MAX_LIVE_FRAMES, value => value.store.dispose());
		const slot = append(host, $('.volt-agent-visual-slot'));
		slot.dataset.visual = key;
		slot.style.height = `${live.height}px`;
		// The editor adopts slots right after it connects a redrawn row; anything else is caught here.
		queueMicrotask(() => {
			if (slot.isConnected) {
				adoptVisualFrames(slot.parentElement ?? slot);
			}
		});
		return;
	}
	if (host.clientWidth) {
		replyWidth = host.clientWidth;
	}
	const frame = createFrame(key, title, html, height, ctx, getWindow(host), sizing);
	host.appendChild(frame.element);
	touch(liveFrames, key, frame, MAX_LIVE_FRAMES, value => value.store.dispose());
}

/**
 * Acts on what a page asked (see agentVisualBridge.ts). Sending as the user needs the page to have
 * the user's focus (they clicked in it), and at most one message per {@link PAGE_SEND_INTERVAL_MS}.
 */
function handlePageRequest(frame: ILiveFrame, request: PageRequest, win: CodeWindow): void {
	switch (request.kind) {
		case 'open':
			openVisualHref(request.href, frame.ctx);
			return;
		case 'display':
			setFrameFullscreen(frame, request.mode === 'fullscreen', win);
			return;
		case 'context':
			if (frame.ctx.sessionId) {
				setPageContext(frame.ctx.sessionId, frame.key, frame.title, request.value);
			}
			return;
		case 'prompt':
			frame.ctx.onPagePrompt?.(request.text, frame.title, false);
			return;
		case 'channel':
			if (frame.port) {
				dispatchPageChannel(frame.port, request.channel, request.payload);
			}
			// "Open on Canvas" from a full-screen gallery: the canvas opens beside the chat, so the overlay steps aside.
			if (request.channel === 'canvas' && isCanvasImport(request.payload)) {
				setFrameFullscreen(frame, false, win);
			}
			return;
		case 'send': {
			const focused = frame.element.contains(win.document.activeElement);
			const now = Date.now();
			if (!focused || (frame.lastSend && now - frame.lastSend < PAGE_SEND_INTERVAL_MS)) {
				// Not from the user's click (or too fast): it goes to the composer for the user to send.
				frame.ctx.onPagePrompt?.(request.text, frame.title, false);
				return;
			}
			frame.lastSend = now;
			setFrameFullscreen(frame, false, win);
			frame.ctx.onPagePrompt?.(request.text, frame.title, true);
			return;
		}
	}
}

function isCanvasImport(payload: unknown): boolean {
	return typeof payload === 'object' && !!payload && (payload as { op?: unknown }).op === 'import';
}

/**
 * Shows the page over the chat in the top layer (a popover), where it is: the iframe never moves,
 * so the page keeps its state. The row keeps its height so the transcript does not jump. Opaque and
 * contained like the inline frame (volt-transparent-window). Esc or the close button ends it.
 */
function setFrameFullscreen(frame: ILiveFrame, on: boolean, win: CodeWindow): boolean {
	const element = frame.element as HTMLElement & { showPopover?(): void; hidePopover?(): void };
	if (!element.showPopover || on === !!frame.fullscreen) {
		return !!element.showPopover;
	}
	if (!on) {
		frame.fullscreen?.dispose();
		return true;
	}
	const store = frame.fullscreen = new DisposableStore();
	const holder = element.parentElement;
	if (holder) {
		holder.style.minHeight = `${frame.height}px`;
	}
	element.setAttribute('popover', 'manual');
	element.classList.add('fullscreen');
	try {
		element.showPopover();
	} catch {
		// Not connected: stay inline.
	}
	// A bar above the page (its title and the exit button), so nothing covers the page's own controls.
	const bar = append(element, $('.volt-agent-visual-fullscreen-bar'));
	append(bar, $('span.volt-agent-visual-fullscreen-title')).textContent = frame.title;
	const close = append(bar, $('button.volt-agent-visual-fullscreen-close')) as HTMLButtonElement;
	close.type = 'button';
	close.setAttribute('aria-label', localize('voltVisual.exitFullscreen', "Exit Full Screen"));
	close.appendChild(renderIcon(Codicon.screenNormal));
	setAgentTooltip(close, localize('voltVisual.exitFullscreenEsc', "Exit Full Screen (Esc)"));
	store.add(addDisposableListener(close, 'click', event => {
		event.preventDefault();
		setFrameFullscreen(frame, false, win);
	}));
	store.add(addDisposableListener(win, 'keydown', event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			setFrameFullscreen(frame, false, win);
		}
	}, true));
	store.add(toDisposable(() => {
		bar.remove();
		try {
			element.hidePopover?.();
		} catch {
			// already hidden
		}
		element.removeAttribute('popover');
		element.classList.remove('fullscreen');
		element.style.height = `${frame.height}px`;
		if (holder) {
			holder.style.minHeight = '';
		}
		if (frame.fullscreen === store) {
			frame.fullscreen = undefined;
		}
	}));
	return true;
}

/** Saves the page as a standalone file with the current theme baked in, to open in a browser or share. */
async function savePage(ctx: IVisualHostContext, title: string, html: string): Promise<void> {
	await ctx.instantiationService.invokeFunction(async accessor => {
		const dialogs = accessor.get(IFileDialogService);
		const files = accessor.get(IFileService);
		const theme = accessor.get(IThemeService).getColorTheme();
		const provider = ctx.instantiationService.createInstance(WebviewThemeDataProvider);
		try {
			const vscode: Record<string, string> = {};
			for (const [name, value] of Object.entries(provider.getWebviewThemeData().styles)) {
				vscode[`--${name}`] = String(value);
			}
			const name = `${title.replace(/[^\p{L}\p{N} _.-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'page'}.html`;
			const target = await dialogs.showSaveDialog({ title: localize('voltVisual.saveTitle', "Save Page"), defaultUri: joinPath(await dialogs.defaultFilePath(), name), filters: [{ name: 'HTML', extensions: ['html'] }] });
			if (target) {
				await files.writeFile(target, VSBuffer.fromString(buildVisualPage(html, { themeCss: visualThemeCss(theme, vscode), kind: themeKind(theme), preview: true })));
			}
		} finally {
			provider.dispose();
		}
	});
}

//#endregion

//#region The transcript block

/**
 * The placeholder for a visual on its way (the tool call still streaming in, its stored spec being
 * read, or the page loading): the dot loader, in the shape and height of what is coming. Only one
 * the agent is still making says so ("Creating chart"); a stored one loading is just the dots.
 */
export function renderVisualSkeleton(parent: HTMLElement, kind: 'chart' | 'html' | 'page', height?: number, hint?: { readonly shape?: DotLoaderShape; readonly creating?: boolean }): HTMLElement {
	const chart = kind === 'chart';
	const skeleton = renderDotLoader(parent, {
		shape: hint?.shape ?? 'wide',
		height,
		caption: hint?.creating ? (chart ? localize('voltVisual.creatingChart', "Creating chart") : localize('voltVisual.creatingPage', "Building page")) : undefined,
		ariaLabel: chart ? localize('voltVisual.loadingChart', "Loading chart") : localize('voltVisual.loadingPage', "Loading page"),
	});
	skeleton.classList.add('volt-agent-visual-skeleton', chart ? 'chart' : 'page');
	return skeleton;
}

function toolbarButton(parent: HTMLElement, icon: ThemeIconLike, label: string, run: () => void, store: DisposableStore): HTMLButtonElement {
	const button = append(parent, $('button.volt-agent-visual-action')) as HTMLButtonElement;
	button.type = 'button';
	button.setAttribute('aria-label', label);
	button.appendChild(renderIcon(icon));
	setAgentTooltip(button, label);
	store.add(addDisposableListener(button, 'click', event => {
		event.preventDefault();
		event.stopPropagation();
		run();
	}));
	return button;
}

type ThemeIconLike = Parameters<typeof renderIcon>[0];

/**
 * Mounts the loaded visual next to its skeleton, then drops the skeleton. Emptying the body first
 * shrinks the transcript for a moment: the layout read while mounting then clamps its scrollTop
 * (to 0 in a short chat), and the scroll event that follows stops the chat following the reply.
 */
function replaceBody(body: HTMLElement, mount: () => void): void {
	const old = Array.from(body.childNodes);
	mount();
	for (const node of old) {
		node.remove();
	}
}

/** Without a title row on top, the hover chip would sit on the chart's own switchers: lift it above. */
function placeActions(wrap: HTMLElement, body: HTMLElement): void {
	const titled = !!body.querySelector('.vc-visual-title') || !!body.querySelector('.vc-blocks > .vc-block:first-child > .vc-head:first-child, .vc-blocks > .vc-block:first-child > .vc-variant-head:first-child > .vc-head');
	wrap.classList.toggle('actions-above', !titled);
}

/**
 * A visual above the reply: a native Volt chart, or the agent's page in a sandboxed frame, with
 * Expand and Copy on hover. Loading holds the visual's own height, so nothing below it jumps.
 */
export function renderVisualBlock(parent: HTMLElement, block: IVisualBlock, ctx: IVisualHostContext & { readonly store: DisposableStore }): void {
	if (block.kind === 'scratch') {
		renderScratchVisual(parent, block, ctx);
		return;
	}
	if (block.kind === 'note') {
		renderNoteVisual(parent, block, ctx);
		return;
	}
	// A canvas_update still streaming in: a line saying so. Once applied, the canvas itself as it changed.
	// In the canvas's own agent chat the canvas is right beside it: a line per change is enough there.
	const besideCanvas = block.kind === 'canvas' && !!block.canvas && !!ctx.sessionId
		&& ctx.instantiationService.invokeFunction(accessor => accessor.get(IVoltCanvasService)).isAgentChat(block.canvas, ctx.sessionId);
	if (block.kind === 'canvas' && (!block.ref || !block.canvas || besideCanvas)) {
		renderCanvasCard(parent, block, ctx);
		return;
	}
	const wrap = append(parent, $('.volt-agent-block.volt-agent-visual'));
	wrap.classList.add(block.kind === 'chart' ? 'chart' : 'page');
	const key = `${block.id}:${block.ref}`;
	const title = block.title || (block.kind === 'chart' ? localize('voltVisual.chart', "Chart") : localize('voltVisual.page', "Page"));
	// A page gets a caption (its name, and its tools on the right) so nothing sits over the page's own controls.
	const caption = block.kind !== 'chart' ? renderPageCaption(wrap, title, !block.ref, !!block.canvas) : undefined;
	// A canvas is built from the canvas store with today's canvas code, as it was at this point of the chat.
	const loadSource = () => block.canvas ? loadCanvasPage(ctx, block) : loadPage(ctx, block.ref);
	const body = append(wrap, $('.volt-agent-visual-body'));
	const actions = append(caption ?? wrap, $('.volt-agent-visual-actions'));
	if (!block.ref) {
		// The render_chart / render_html call is still streaming in: hold its place.
		wrap.classList.add('pending');
		if (block.canvas) {
			renderCanvasBuilding(body, block.frames ?? [], block.sheet);
		} else {
			renderVisualSkeleton(body, block.kind === 'chart' ? 'chart' : 'html', block.kind === 'chart' ? undefined : frameHeight(block.height), { shape: block.shape, creating: true });
		}
		return;
	}
	if (block.kind === 'chart') {
		const live = liveCharts.has(key);
		const draw = (spec: unknown) => {
			if (spec === undefined) {
				body.replaceChildren();
				append(body, $('.volt-agent-visual-missing')).textContent = localize('voltVisual.missing', "This chart is no longer stored.");
				return;
			}
			replaceBody(body, () => mountChart(body, key, spec, ctx));
			placeActions(wrap, body);
		};
		if (live) {
			mountChart(body, key, undefined, ctx);
			placeActions(wrap, body);
		} else {
			renderVisualSkeleton(body, 'chart');
			void loadSpec(ctx, block.ref).then(spec => draw(spec));
		}
		toolbarButton(actions, Codicon.screenFull, localize('voltVisual.expand', "Expand"), () => {
			void loadSpec(ctx, block.ref).then(spec => {
				if (spec === undefined || !ctx.onExpandVisual) {
					return;
				}
				const content = $('.volt-agent-visual-expanded');
				const handle = voltCharts(getWindow(parent)).render(content, spec, { strings: voltChartStrings(), onOpen: href => openVisualHref(href, ctx) });
				ctx.onExpandVisual(title, content, handle);
			});
		}, ctx.store);
		toolbarButton(actions, Codicon.copy, localize('voltVisual.copyData', "Copy Data as CSV"), () => {
			void loadSpec(ctx, block.ref).then(spec => spec !== undefined && ctx.onCopyText?.(voltCharts(getWindow(parent)).toCsv(spec)));
		}, ctx.store);
		return;
	}
	// A page: its frame survives redraws (see mountFrame); first time, load it from storage once it
	// is near the screen, so a long chat with many pages does not start a frame for each.
	const sizing: IFrameSizing = { heights: block.heights, cap: block.cap };
	if (liveFrames.has(key)) {
		mountFrame(body, key, title, '', block.height, ctx, sizing);
	} else {
		renderVisualSkeleton(body, 'page', openingHeight(key, block.heights, block.cap, block.height));
		const load = () => void loadSource().then(html => {
			if (!wrap.isConnected && !liveFrames.has(key)) {
				// Redrawn away while loading; the new row loads it.
				return;
			}
			if (html === undefined) {
				body.replaceChildren();
				append(body, $('.volt-agent-visual-missing')).textContent = localize('voltVisual.pageMissing', "This page is no longer stored.");
				return;
			}
			replaceBody(body, () => mountFrame(body, key, title, html, block.height, ctx, sizing));
		});
		whenNearScreen(wrap, load, ctx.store);
	}
	const canvasId = block.canvas;
	if (canvasId) {
		// A design canvas opens as a tab beside the chat, where it has room (and stays in step with this one).
		const open = toolbarButton(actions, Codicon.layoutSidebarRight, localize('voltVisual.openCanvas', "Open Canvas Beside the Chat"), () => openCanvas(ctx, canvasId), ctx.store);
		open.classList.add('labeled');
		append(open, $('span')).textContent = localize('voltVisual.open', "Open");
		// Expand: the same full canvas (frames, comments) in a dialog over the chat instead of a tab.
		toolbarButton(actions, Codicon.screenFull, localize('voltVisual.expandCanvas', "Expand"), () => {
			if (!ctx.onExpandVisual) {
				return;
			}
			const content = $('.volt-agent-visual-expanded.page.volt-canvas-modal');
			const view = ctx.instantiationService.createInstance(CanvasView, content, { canvasId });
			ctx.onExpandVisual(title, content, view);
			void view.load().then(found => {
				if (!found) {
					renderCanvasMissing(content);
				}
			});
		}, ctx.store);
		toolbarButton(actions, Codicon.desktopDownload, localize('voltVisual.save', "Save as HTML File"), () => {
			void loadSource().then(html => html !== undefined ? savePage(ctx, title, html) : undefined);
		}, ctx.store);
		return;
	}
	toolbarButton(actions, Codicon.screenFull, localize('voltVisual.fullscreen', "Full Screen"), () => {
		const live = liveFrames.get(key);
		if (live && setFrameFullscreen(live, true, getWindow(parent))) {
			return;
		}
		void loadPage(ctx, block.ref).then(html => {
			if (html === undefined || !ctx.onExpandVisual) {
				return;
			}
			const content = $('.volt-agent-visual-expanded.page');
			const frame = createFrame(`${key}:expanded`, title, html, Math.max(block.height ?? 0, 480), ctx, getWindow(parent));
			frame.element.style.height = '';
			frame.element.classList.add('fill');
			content.appendChild(frame.element);
			ctx.onExpandVisual(title, content, frame.store);
		});
	}, ctx.store);
	toolbarButton(actions, Codicon.copy, localize('voltVisual.copySource', "Copy HTML"), () => {
		void loadPage(ctx, block.ref).then(html => html !== undefined && ctx.onCopyText?.(html));
	}, ctx.store);
	toolbarButton(actions, Codicon.desktopDownload, localize('voltVisual.save', "Save as HTML File"), () => {
		void loadPage(ctx, block.ref).then(html => html !== undefined ? savePage(ctx, title, html) : undefined);
	}, ctx.store);
}

/** The line above a page: a window glyph, its title, and "Building…" while the call streams in. */
/**
 * A scratch_draw drawing: its picture, as drawn on the board, under a caption with Open (the board
 * beside the chat, the drawing in view) and Expand. Clicking the picture opens the board too.
 */
function renderScratchVisual(parent: HTMLElement, block: IVisualBlock, ctx: IVisualHostContext & { readonly store: DisposableStore }): void {
	const wrap = append(parent, $('.volt-agent-block.volt-agent-visual.page.scratch'));
	const title = block.title || localize('voltVisual.drawing', "Drawing");
	const caption = append(wrap, $('.volt-agent-visual-caption'));
	const label = append(caption, $('.volt-agent-visual-caption-label'));
	label.appendChild(renderIcon(Codicon.notebook));
	append(label, $('span.volt-agent-visual-caption-title')).textContent = title;
	const actions = append(caption, $('.volt-agent-visual-actions'));
	const body = append(wrap, $('.volt-agent-visual-body'));
	const [width, height] = block.size ?? [0, 0];
	const sized = (img: HTMLImageElement) => {
		if (width && height) {
			img.style.width = `${width}px`;
			img.style.aspectRatio = `${width} / ${height}`;
		}
		img.alt = title;
		img.draggable = false;
		return img;
	};
	const board = block.board;
	const open = () => {
		if (!board) {
			return;
		}
		const commands = ctx.instantiationService.invokeFunction(accessor => accessor.get(ICommandService));
		// Beside the chat when it can show tabs, else the board on its own.
		void (ctx.sessionId ? commands.executeCommand<boolean>(OPEN_SCRATCH_BOARD_BESIDE_COMMAND_ID, ctx.sessionId, board, block.frame) : Promise.resolve(false))
			.then(shown => shown ? undefined : commands.executeCommand(OPEN_SCRATCH_BOARD_COMMAND_ID, board, undefined, false, block.frame));
	};
	let url: string | undefined;
	const picture = sized(append(body, $('img.volt-agent-visual-scratch')) as HTMLImageElement);
	picture.classList.toggle('opens', !!board);
	if (width && height) {
		picture.style.maxHeight = `${VISUAL_MAX_HEIGHT}px`;
	}
	const load = () => void loadAttachment(ctx, block.ref).then(bytes => {
		if (!bytes) {
			body.replaceChildren();
			append(body, $('.volt-agent-visual-missing')).textContent = localize('voltVisual.drawingMissing', "This picture is no longer stored.");
			return;
		}
		if (ctx.store.isDisposed) {
			return;
		}
		url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
		const own = url;
		ctx.store.add(toDisposable(() => URL.revokeObjectURL(own)));
		picture.src = own;
	});
	whenNearScreen(wrap, load, ctx.store);
	if (board) {
		ctx.store.add(addDisposableListener(picture, 'click', event => {
			event.preventDefault();
			open();
		}));
		setAgentTooltip(picture, localize('voltVisual.openDrawing', "Open on the Scratch Board"));
		const button = toolbarButton(actions, Codicon.layoutSidebarRight, localize('voltVisual.openDrawing', "Open on the Scratch Board"), open, ctx.store);
		button.classList.add('labeled');
		append(button, $('span')).textContent = localize('voltVisual.open', "Open");
	}
	toolbarButton(actions, Codicon.screenFull, localize('voltVisual.expand', "Expand"), () => {
		if (!url || !ctx.onExpandVisual) {
			return;
		}
		const content = $('.volt-agent-visual-expanded.scratch');
		const big = append(content, $('img.volt-agent-visual-scratch')) as HTMLImageElement;
		big.src = url;
		big.alt = title;
		ctx.onExpandVisual(title, content, toDisposable(() => content.remove()));
	}, ctx.store);
}

/**
 * A document the agent wrote in a note (note_write): a line with its title that opens the note
 * beside the chat. The note itself is the visual, so the chat shows no copy of it.
 */
function renderNoteVisual(parent: HTMLElement, block: IVisualBlock, ctx: IVisualHostContext & { readonly store: DisposableStore }): void {
	const wrap = append(parent, $('.volt-agent-block.volt-agent-visual.page.note'));
	const title = block.title || localize('voltVisual.note', "Note");
	const caption = append(wrap, $('.volt-agent-visual-caption'));
	const label = append(caption, $('.volt-agent-visual-caption-label'));
	label.appendChild(renderIcon(Codicon.note));
	append(label, $('span.volt-agent-visual-caption-title')).textContent = title;
	const noteId = block.note;
	if (!noteId) {
		return;
	}
	const open = () => {
		const commands = ctx.instantiationService.invokeFunction(accessor => accessor.get(ICommandService));
		// Beside the chat when it can show tabs, else the Notes page.
		void commands.executeCommand<boolean>(OPEN_NOTES_IN_TOOLS_COMMAND_ID, ctx.sessionId, noteId)
			.then(shown => shown ? undefined : commands.executeCommand(OPEN_NOTES_COMMAND_ID, noteId));
	};
	label.classList.add('opens');
	ctx.store.add(addDisposableListener(label, 'click', open));
	const button = toolbarButton(append(caption, $('.volt-agent-visual-actions')), Codicon.layoutSidebarRight, localize('voltVisual.openNote', "Open the Note Beside the Chat"), open, ctx.store);
	button.classList.add('labeled');
	append(button, $('span')).textContent = localize('voltVisual.open', "Open");
}

function renderPageCaption(wrap: HTMLElement, title: string, pending: boolean, canvas = false): HTMLElement {
	const caption = append(wrap, $('.volt-agent-visual-caption'));
	const label = append(caption, $('.volt-agent-visual-caption-label'));
	label.appendChild(renderIcon(canvas ? Codicon.symbolColor : Codicon.window));
	append(label, $('span.volt-agent-visual-caption-title')).textContent = title;
	if (pending) {
		append(label, $('span.volt-agent-visual-caption-status')).textContent = canvas ? localize('voltVisual.designing', "Designing") : localize('voltVisual.building', "Building page");
	}
	return caption;
}

/** Runs `load` once `element` comes within a screen or so of the viewport (at once without IntersectionObserver). */
function whenNearScreen(element: HTMLElement, load: () => void, store: DisposableStore): void {
	const win = getWindow(element) as Window & typeof globalThis;
	if (typeof win.IntersectionObserver !== 'function') {
		load();
		return;
	}
	const observer = new win.IntersectionObserver(entries => {
		if (entries.some(entry => entry.isIntersecting)) {
			observer.disconnect();
			load();
		}
	}, { rootMargin: '1200px 0px' });
	observer.observe(element);
	store.add(toDisposable(() => observer.disconnect()));
}

/** The width a visual is laid out at in the reply column, for tools that measure pages. */
export const VISUAL_REPLY_WIDTH = VISUAL_COLUMN_WIDTH;

/** Disposes every live visual (window closing). */
export function disposeLiveVisuals(): IDisposable {
	return toDisposable(() => {
		for (const live of liveCharts.values()) {
			live.handle?.dispose();
		}
		liveCharts.clear();
		for (const live of liveFrames.values()) {
			live.store.dispose();
		}
		liveFrames.clear();
	});
}

//#endregion
