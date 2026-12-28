/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/browserEditor.css';
import { $, addDisposableListener, append, Dimension, disposableWindowInterval, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { disposableTimeout, raceTimeout, timeout } from '../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Emitter, Event as BaseEvent } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IVoltBrowserService, IVoltSiteData, VOLT_BROWSER_PARTITION, VoltSiteDataKind } from '../../../../../platform/voltBrowser/common/voltBrowser.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IAgentDisplayMention, IAgentMention, browserMentionColor, cloneDisplayMentions } from '../composer/agentMentions.js';
import { BrowserCommentCard } from './browserCommentCard.js';
import { IBrowserComment, IBrowserCommentInit, IBrowserCommentMessage, IBrowserCommentRef, IVoltBrowserComments, REVEAL_BROWSER_ELEMENT_COMMAND_ID } from './browserCommentStore.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { buildTaskPrompt, newTaskId, titleFromBrief } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { isSandboxed } from '../../../../services/voltRuntime/common/hostToolSandbox.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { ISandboxBrowserRules, sandboxBrowserPartition } from '../../../../../platform/voltBrowser/common/sandboxBrowser.js';
import { IVoltSandboxSettings } from '../../../../../platform/voltSandbox/common/sandboxPolicy.js';
import { BATCH_EDITS_STORAGE_KEY, IVoltAnnotationItem, VoltAnnotationsSendButton } from '../chrome/voltAnnotations.js';
import { IVoltCommentItem, VoltCommentsPane } from '../chrome/voltCommentsPane.js';
import { BrowserAgentComposer } from './browserComposer.js';
import { OPEN_AGENT_SIDE_PANEL_COMMAND_ID } from '../editor/agentEditorInput.js';
import { formatAgentTooltipShortcut, setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { makeBoxDraggable } from '../chrome/voltDraggableBox.js';
import { BrowserDeviceMode } from './browserDevices.js';
import { BrowserAgentDock } from './browserDock.js';
import { BROWSER_PRESENT_EVENT, BROWSER_PRESENTATION_EVENT, BrowserPresentation, DEFAULT_BROWSER_URL, VoltBrowserEditorInput } from './browserEditorInput.js';
import { createBrowserFrame, hasBrowserEngineFrame } from './browserFrame.js';
import { BrowserAppearance, IBrowserHistoryEntry, isRememberedUrl, IVoltBrowserHistory, shortBrowserUrl } from './browserHistory.js';
import { BrowserMenuEntry, showBrowserMenu } from './browserMenu.js';
import { browserMenuExtras } from './browserMenuExtras.js';
import { RecordingBadge } from '../capture/recordingBadge.js';
import { sanitizeBrowserUrl } from './localPreview.js';

/** A comment's pin on the page. Its card's composer, once opened, maps each chip to what it points at. */
interface IPinnedBrowserComment {
	readonly commentId: string;
	readonly card: BrowserCommentCard;
	readonly refs: Map<string, IBrowserCommentRef>;
	markIds: string[];
	bounds: { x: number; y: number; w: number; h: number };
	/** Its first element's key in the page's tracked elements: the pin follows it. */
	track?: string;
	/** Where the user dragged the open comment, from its element's top-left, until it folds back into its pin. */
	moved?: { dx: number; dy: number };
	readonly drag: IDisposable;
}
const PROBE_SCRIPT = `(() => {
	const x = __X__;
	const y = __Y__;
	const up = __UP__;
	let el = document.elementFromPoint(x, y);
	if (!el || el === document.documentElement || el === document.body) {
		return undefined;
	}
	// Up/Down in design mode: the element's parents, one step at a time.
	let depth = 0;
	while (depth < up && el.parentElement && el.parentElement !== document.body && el.parentElement !== document.documentElement) {
		el = el.parentElement;
		depth++;
	}
	// The name the page's code knows it by: the nearest React or Vue component around it.
	const componentName = (node) => {
		const fiberKey = Object.keys(node).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'));
		for (let fiber = fiberKey ? node[fiberKey] : undefined, hops = 0; fiber && hops < 60; fiber = fiber.return, hops++) {
			const type = fiber.type;
			if (!type || typeof type === 'string') {
				continue;
			}
			const inner = type.render || type.type || type;
			const name = type.displayName || inner.displayName || inner.name;
			if (typeof name === 'string' && name.length > 2 && !/^(Fragment|Provider|Consumer|Context|Suspense|Router|Routes|Route|Outlet)$/.test(name)) {
				return name;
			}
		}
		for (let n = node; n; n = n.parentElement) {
			const vue = n.__vueParentComponent;
			const name = vue && vue.type && (vue.type.name || vue.type.__name);
			if (name) {
				return name;
			}
		}
		return '';
	};
	const token = (node) => {
		const tag = node.tagName.toLowerCase();
		if (node.id) {
			return tag + '#' + node.id;
		}
		const raw = typeof node.className === 'string' ? node.className.trim() : '';
		const classes = raw.split(/\\s+/).filter(Boolean).slice(0, 2);
		if (classes.length) {
			return tag + '.' + classes.join('.');
		}
		const parent = node.parentElement;
		if (parent) {
			const same = Array.from(parent.children).filter(n => n.tagName === node.tagName);
			if (same.length > 1) {
				return tag + '[' + same.indexOf(node) + ']';
			}
		}
		return tag;
	};
	const parts = [];
	for (let n = el; n && n.nodeType === 1 && n !== document.documentElement && n !== document.body; n = n.parentElement) {
		parts.unshift(token(n));
	}
	const r = el.getBoundingClientRect();
	const attributes = {};
	for (const attr of Array.from(el.attributes || [])) {
		attributes[attr.name] = attr.value;
	}
	// Kept a moment by number, so picking this answer can track the element itself (TRACK_SCRIPT).
	const probes = window.__voltProbes || (window.__voltProbes = new Map());
	const probe = window.__voltProbeCount = (window.__voltProbeCount || 0) + 1;
	probes.set(probe, el);
	if (probes.size > 20) {
		probes.delete(probes.keys().next().value);
	}
	return {
		probe,
		tag: el.tagName.toLowerCase(),
		selector: token(el),
		domPath: parts.join(' > '),
		className: typeof el.className === 'string' ? el.className.trim() : '',
		attributes,
		html: (el.outerHTML || '').slice(0, 6000),
		text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 240),
		component: componentName(el),
		depth,
		x: r.x,
		y: r.y,
		w: r.width,
		h: r.height
	};
})()`;

/**
 * Keeps a picked element (a probe's answer) or a drawn region (pinned to the element at its middle)
 * in the page under `key`, so its marks and pin follow it when the page scrolls or reflows.
 */
function trackScript(key: string, probe: number | undefined, region: { x: number; y: number; w: number; h: number } | undefined): string {
	return `(() => {
		const region = ${JSON.stringify(region ?? null)};
		const el = region ? document.elementFromPoint(region.x + region.w / 2, region.y + region.h / 2) : window.__voltProbes && window.__voltProbes.get(${JSON.stringify(probe ?? -1)});
		if (!el) return false;
		const r = el.getBoundingClientRect();
		const tracked = window.__voltTracked || (window.__voltTracked = new Map());
		tracked.set(${JSON.stringify(key)}, { el: new WeakRef(el), dx: region ? region.x - r.x : 0, dy: region ? region.y - r.y : 0, w: region ? region.w : -1, h: region ? region.h : -1 });
		return true;
	})()`;
}

/** Where every tracked element is now, in page CSS pixels; null once it has left the document. */
const READ_TRACKED_SCRIPT = `(() => {
	const tracked = window.__voltTracked;
	const out = {};
	if (!tracked) return out;
	for (const [key, t] of tracked) {
		const el = t.el.deref();
		if (!el || !el.isConnected) {
			tracked.delete(key);
			out[key] = null;
			continue;
		}
		const r = el.getBoundingClientRect();
		out[key] = [r.x + t.dx, r.y + t.dy, t.w < 0 ? r.width : t.w, t.h < 0 ? r.height : t.h];
	}
	return out;
})()`;

/** How often tracked marks re-read their elements while nothing moves; each move reads again the next frame. */
const TRACK_IDLE_MS = 120;

/**
 * Scrolls the element a chip points at into the middle of the view: the tracked one (`track`, see
 * {@link trackScript}) when the page still has it, else the one with `id`, else the one at `domPath`
 * (the probe's `tag#id`, `tag.class`, `tag[n]` steps). Answers its box (a drawn area's own box) once
 * the scroll settles, or null.
 */
function revealElementScript(track: string | undefined, domPath: string | undefined, id: string | undefined): string {
	return `(async () => {
		const t = window.__voltTracked && window.__voltTracked.get(${JSON.stringify(track ?? '')});
		let el = t ? t.el.deref() : undefined;
		const tracked = !!el && el.isConnected;
		if (!tracked) {
			el = ${JSON.stringify(id ?? '')} ? document.getElementById(${JSON.stringify(id ?? '')}) : null;
		}
		const path = ${JSON.stringify(domPath ?? '')};
		if (!el && path && document.body) {
			el = document.body;
			for (const step of path.split(' > ')) {
				const m = /^([a-z0-9-]+)(?:#(.+)|\\.(.+)|\\[(\\d+)\\])?$/i.exec(step);
				const kids = m ? Array.from(el.children).filter(kid => kid.tagName.toLowerCase() === m[1].toLowerCase()) : [];
				el = !m ? null
					: m[2] ? kids.find(kid => kid.id === m[2])
					: m[3] ? kids.find(kid => m[3].split('.').every(name => kid.classList.contains(name)))
					: m[4] ? kids[Number(m[4])]
					: kids[0];
				if (!el) {
					break;
				}
			}
		}
		if (!el || !el.isConnected) {
			return null;
		}
		await new Promise(resolve => {
			let quiet;
			const done = () => {
				clearTimeout(quiet);
				removeEventListener('scroll', moved, true);
				resolve();
			};
			const moved = () => {
				clearTimeout(quiet);
				quiet = setTimeout(done, 150);
			};
			addEventListener('scroll', moved, { capture: true, passive: true });
			addEventListener('scrollend', done, { capture: true, once: true });
			quiet = setTimeout(done, 150);
			setTimeout(done, 1500);
			el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
		});
		const r = el.getBoundingClientRect();
		return tracked
			? { x: r.x + t.dx, y: r.y + t.dy, w: t.w < 0 ? r.width : t.w, h: t.h < 0 ? r.height : t.h }
			: { x: r.x, y: r.y, w: r.width, h: r.height };
	})()`;
}

interface IVoltNativeImage {
	isEmpty?(): boolean;
	toDataURL?(): string;
	toPNG?(): Uint8Array;
}

interface IVoltWebview extends HTMLElement {
	src: string;
	getURL?(): string;
	getTitle?(): string;
	canGoBack?(): boolean;
	canGoForward?(): boolean;
	goBack(): void;
	goForward(): void;
	reload(): void;
	reloadIgnoringCache?(): void;
	loadURL?(url: string): void;
	capturePage?(): Promise<IVoltNativeImage>;
	executeJavaScript?(code: string, userGesture?: boolean): Promise<unknown>;
	setUserAgent?(userAgent: string): void;
	sendInputEvent?(event: IVoltInputEvent): void;
	insertText?(text: string): Promise<void>;
	isLoading?(): boolean;
	stop?(): void;
	openDevTools?(): void;
	closeDevTools?(): void;
	isDevToolsOpened?(): boolean;
	inspectElement?(x: number, y: number): void;
	setZoomFactor?(factor: number): void;
	getWebContentsId?(): number;
	cut?(): void;
	copy?(): void;
	paste?(): void;
	selectAll?(): void;
}

/** What Electron's `context-menu` event reports about the spot the user right-clicked in the page. */
interface IPageContextParams {
	readonly x: number;
	readonly y: number;
	readonly linkURL?: string;
	readonly srcURL?: string;
	readonly mediaType?: string;
	readonly selectionText?: string;
	readonly isEditable?: boolean;
	readonly editFlags?: { readonly canCut?: boolean; readonly canCopy?: boolean; readonly canPaste?: boolean; readonly canSelectAll?: boolean };
}

const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/** How long after the user last pressed, typed or scrolled in a page (or took control of it) an agent leaves the tab to them. */
const USER_ACTIVE_MS = 2 * 60 * 1000;

/**
 * Notes the user's own input in the page: when, and which fields they typed into, so an agent can
 * tell the tab is in use before it takes it. Installed on every document the tab loads.
 */
const USER_ACTIVITY_TRACKER = `(() => {
	if (window.__voltUserActivity) return;
	const activity = window.__voltUserActivity = { at: 0, fields: [] };
	const mark = event => { if (event.isTrusted) activity.at = Date.now(); };
	for (const type of ['pointerdown', 'keydown', 'wheel']) addEventListener(type, mark, { capture: true, passive: true });
	addEventListener('input', event => {
		if (!event.isTrusted || !(event.target instanceof Element)) return;
		activity.at = Date.now();
		activity.fields = activity.fields.filter(field => field.element.deref() && field.element.deref() !== event.target).slice(-30);
		activity.fields.push({ element: new WeakRef(event.target), at: activity.at });
	}, true);
})()`;

/** The user's last input after `since` (0 when none), and how many fields they typed into still hold text. */
function userActivityScript(since: number): string {
	return `(() => {
		const activity = window.__voltUserActivity;
		if (!activity) return { at: 0, drafts: 0 };
		const text = element => 'value' in element ? String(element.value ?? '') : element.isContentEditable ? element.textContent ?? '' : '';
		const drafts = activity.fields.filter(field => {
			const element = field.element.deref();
			return field.at > ${since} && element && element.isConnected && element.type !== 'password' && text(element).trim();
		}).length;
		return { at: activity.at > ${since} ? activity.at : 0, drafts };
	})()`;
}

/** A floating preview lays the page out this wide and scales it down, so sites show their desktop layout. */
const FLOAT_DESKTOP_WIDTH = 1280;

/** The page's colors at its top (`theme-color`, else its background) and at its bottom (its background). */
const SCREEN_COLOR_SCRIPT = `(() => {
	const visible = color => color && color !== 'transparent' && !/rgba\\([^)]*,\\s*0\\)$/.test(color);
	const body = document.body ? getComputedStyle(document.body).backgroundColor : '';
	const root = getComputedStyle(document.documentElement).backgroundColor;
	const background = visible(body) ? body : visible(root) ? root : '#ffffff';
	const meta = document.querySelector('meta[name="theme-color"]');
	return { top: (meta && meta.getAttribute('content')) || background, bottom: background };
})()`;

/**
 * Whether the page is light or dark at a point: the first opaque background under it, read through a
 * 1px canvas so any color syntax (oklch, color-mix) resolves. null over images and gradients.
 */
const dockToneScript = (x: number, y: number) => `(() => {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 1;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) {
		return null;
	}
	const rgba = color => {
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = '#0000';
		ctx.fillStyle = color;
		ctx.fillRect(0, 0, 1, 1);
		return ctx.getImageData(0, 0, 1, 1).data;
	};
	const stack = [...document.elementsFromPoint(${x}, ${y}), document.body, document.documentElement];
	for (const el of stack) {
		if (!el) {
			continue;
		}
		if (/^(img|video|canvas|svg|iframe|picture|object|embed)$/i.test(el.tagName)) {
			return null;
		}
		const style = getComputedStyle(el);
		const c = rgba(style.backgroundColor);
		if (c[3] >= 128) {
			return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 140 ? 'light' : 'dark';
		}
		if (style.backgroundImage !== 'none') {
			return null;
		}
	}
	return matchMedia('(prefers-color-scheme: dark)').matches && /dark/.test(getComputedStyle(document.documentElement).colorScheme) ? 'dark' : 'light';
})()`;

/** Electron's `InputEvent` for `<webview>.sendInputEvent`: trusted input, like a real user. */
export interface IVoltInputEvent {
	type: 'mouseDown' | 'mouseUp' | 'mouseMove' | 'mouseWheel' | 'keyDown' | 'keyUp' | 'char';
	x?: number;
	y?: number;
	button?: 'left' | 'right' | 'middle';
	clickCount?: number;
	keyCode?: string;
	modifiers?: string[];
	deltaX?: number;
	deltaY?: number;
	canScroll?: boolean;
}

export interface IVoltConsoleMessage {
	readonly level: 'verbose' | 'info' | 'warning' | 'error';
	readonly message: string;
	readonly source?: string;
	readonly line?: number;
}

interface IBrowserHit {
	/** The probe that found it, for {@link trackScript}. */
	probe?: number;
	tag: string;
	selector: string;
	domPath: string;
	className: string;
	attributes: Record<string, string>;
	html: string;
	text: string;
	/** The React or Vue component it belongs to, when the page has one. */
	component?: string;
	/** How many parents up from the element under the pointer (Up/Down). */
	depth?: number;
	/** Where it sits on the design layer (stage pixels). */
	x: number;
	y: number;
	w: number;
	h: number;
	/** Where it sits on the page, in its CSS pixels. */
	page?: { x: number; y: number; w: number; h: number };
}

/** A row under the address bar: a page from history, or a web search for what was typed. */
interface IBrowserSuggestion {
	readonly url: string;
	readonly title: string;
	readonly detail: string;
	readonly favicon?: string;
	readonly search?: boolean;
}

interface IBrowserSelection {
	kind: 'element' | 'region';
	bounds: { x: number; y: number; w: number; h: number };
	/** `bounds` in the page's CSS pixels (device scale and zoom taken out). */
	pageBounds?: { x: number; y: number; w: number; h: number };
	/** Its key in the page's tracked elements: `bounds` follows it as the page moves. */
	track?: string;
	tag?: string;
	domPath?: string;
	className?: string;
	attributes?: Record<string, string>;
	selector?: string;
	html?: string;
	text?: string;
	component?: string;
}

/** The URL as shown in the address bar: a bare root path drops its trailing slash (`https://google.com`). */
export function displayBrowserUrl(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.pathname === '/' && !parsed.search && !parsed.hash && url.endsWith('/')) {
			return url.slice(0, -1);
		}
	} catch {
		// Not a parseable URL; show it as is.
	}
	return url;
}

const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

let browserLocalUrlResolver: ((url: string) => Promise<string>) | undefined;

/**
 * A machine window (connected to a cloud machine like a VS Code remote window) sets this: the
 * browser's localhost URLs then reach the machine's ports, each forwarded when first opened.
 */
export function setBrowserLocalUrlResolver(resolver: ((url: string) => Promise<string>) | undefined): void {
	browserLocalUrlResolver = resolver;
}

export function normalizeBrowserUrl(value: string): string {
	const sanitized = sanitizeBrowserUrl(value);
	if (sanitized) {
		return sanitized;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return DEFAULT_BROWSER_URL;
	}
	// Before the scheme check: `localhost:3000` would read as a `localhost:` scheme.
	if (/^localhost(:\d+)?(\/|$)/i.test(trimmed) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(trimmed)) {
		return `http://${trimmed.split(/[\s\]>]/)[0]}`;
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		return sanitizeBrowserUrl(trimmed) ?? trimmed.split(/[\s\]>]/)[0] ?? trimmed;
	}
	// Words, or a single word with no dot, are a search, as in any browser's address bar.
	if (/\s/.test(trimmed) || !/[.:/]/.test(trimmed)) {
		return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
	}
	return `https://${trimmed.split(/[\s\]>]/)[0]}`;
}

function browserUrlNeedsRewrite(raw: string, clean: string): boolean {
	if (/\]\(|%5[dD]\(|\((https?:\/\/)|\*+/i.test(raw)) {
		return true;
	}
	try {
		const current = new URL(raw);
		const next = new URL(clean);
		return current.origin !== next.origin
			|| current.pathname !== next.pathname
			|| current.search !== next.search
			|| current.hash !== next.hash;
	} catch {
		return raw !== clean;
	}
}

/**
 * One browser tab's page and chrome. It lives as long as the tab, not as long as the pane
 * showing it: moving a tab to another group gives it a new pane, and a `<webview>` taken
 * out of the DOM restarts its page. So the view sits in one layer per editor part
 * (`browserViewLayer`) and is laid over whichever pane shows the tab.
 */
const CONNECTION_REFUSED = -102;
/** About 30 seconds: long enough for a dev server to come up, short enough to give up on a wrong port. */
const LOCAL_SERVER_RETRIES = 40;
const LOCAL_SERVER_RETRY_MS = 750;
/** Docked DevTools: the height the user dragged them to, and the room each side keeps. */
const DEVTOOLS_HEIGHT_STORAGE_KEY = 'volt.browser.devtools.height';
/** Whether sent comments keep their numbered pin on the page (off: the comments drawer still lists them). */
const SHOW_SENT_PINS_STORAGE_KEY = 'volt.browser.showSentPins';
const DEVTOOLS_DEFAULT_HEIGHT = 260;
const DEVTOOLS_MIN_HEIGHT = 120;
const DEVTOOLS_MIN_PAGE_HEIGHT = 120;

/** `host:port` when the URL points at this machine. */
export function localServerHost(url: string): string | undefined {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.replace(/^\[|\]$/g, '');
		const local = host === 'localhost' || host === '0.0.0.0' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
		return local && /^https?:$/.test(parsed.protocol) ? parsed.host : undefined;
	} catch {
		return undefined;
	}
}

export class VoltBrowserView extends Disposable {

	readonly element: HTMLElement;
	private layer: HTMLElement | undefined;
	/** The pane slot this view is laid over; only that slot may hide it. */
	private owner: HTMLElement | undefined;
	private relayoutHandle: number | undefined;
	private readonly dragListeners = this._register(new DisposableStore());
	private readonly _onDidFocus = this._register(new Emitter<void>());
	/** Pointer or focus went into the view, which is outside the group's DOM. */
	readonly onDidFocus: BaseEvent<void> = this._onDidFocus.event;

	private container!: HTMLElement;
	private backButton!: HTMLButtonElement;
	private forwardButton!: HTMLButtonElement;
	private reloadButton!: HTMLButtonElement;
	private starButton!: HTMLButtonElement;
	private urlWrap!: HTMLElement;
	private urlInput!: HTMLInputElement;
	private urlDisplay!: HTMLElement;
	/** The address the bar shows when the user is not editing it. */
	private address = '';
	private suggestEl!: HTMLElement;
	private suggestions: readonly IBrowserSuggestion[] = [];
	private suggestIndex = -1;
	private designButton!: HTMLButtonElement;
	private responsiveButton!: HTMLButtonElement;
	private devtoolsButton!: HTMLButtonElement;
	private moreButton!: HTMLButtonElement;
	private bookmarkBar!: HTMLElement;
	private startPage!: HTMLElement;
	private startInput!: HTMLInputElement;
	private startRecents!: HTMLElement;
	private toastEl!: HTMLElement;
	private toastHandle: number | undefined;
	private deviceMode!: BrowserDeviceMode;
	private loading = false;
	private zoomFactor = 1;
	/**
	 * A device preset's user agent, set on the page. Undefined: the page keeps Electron's own, untouched.
	 * Google's sign-in refuses a user agent that claims to be Chrome without Chrome's other signals
	 * ("This browser or app may not be secure"): a fixed Chrome/131 string was refused, the honest
	 * `… Chrome/138… Electron/37…` one gets through (measured with Electron 37.6, 2026-11-19).
	 */
	private userAgent: string | undefined;
	private devtoolsOpen = false;
	/** DevTools docked under the page: a pane with its own webview that the page's DevTools draw into. */
	private devtoolsPane: HTMLElement | undefined;
	private readonly devtoolsStore = this._register(new DisposableStore());
	private presentation: BrowserPresentation | undefined;
	/** The floating preview's scale-down of the desktop-wide page; 1 when the page fills the stage. */
	private desktopScale = 1;
	private stage!: HTMLElement;
	private overlay!: HTMLElement;
	private hoverBox!: HTMLElement;
	private selectBox!: HTMLElement;
	private drawBox!: HTMLElement;
	private hintEl!: HTMLElement;
	private hintPathEl!: HTMLElement;
	private hintTextEl!: HTMLElement;
	private promptEl!: HTMLElement;
	/** This tab, as the comment store knows it. */
	private readonly viewId = generateUuid();
	private readonly pins = new Map<string, IPinnedBrowserComment>();
	/** The draft's chips: each element or region clicked while it is open. */
	private readonly draftRefs = new Map<string, IBrowserCommentRef>();
	private readonly captures = new Set<Promise<void>>();
	/** Area pictures already shown in their composer as an image: the message sends that one, not a second copy. */
	private readonly picturesInComposer = new WeakSet<IBrowserCommentRef>();
	private annotationsButton!: VoltAnnotationsSendButton;
	/** The toolbar's comments button: opens the drawer with every comment of this tab (open, sent, resolved). */
	private commentsButton!: HTMLButtonElement;
	private commentsDrawer: VoltCommentsPane | undefined;
	/** "Sent Pins": sent comments keep their pin on the page (remembered across tabs and restarts). */
	private showSentPins: boolean;
	/** A sent comment opened from the drawer while sent pins are hidden: its pin shows until it folds back. */
	private revealedSentId: string | undefined;
	private composer: BrowserAgentComposer | undefined;
	private dock: BrowserAgentDock | undefined;
	private errorEl!: HTMLElement;
	private webview: IVoltWebview | undefined;
	/** The browser profile of the current `<webview>` (see `profileFor`). */
	private partition = VOLT_BROWSER_PARTITION;
	/** A sandboxed profile's rules are in place in the main process (always true for the shared profile). */
	private profileReady: Promise<boolean> = Promise.resolve(true);
	private readonly webviewListeners = this._register(new DisposableStore());
	private guestReady = false;
	private dockToneBusy = false;
	private guestIdle = false;
	private pendingUrl: string | undefined;
	/** The main frame failed: the load that finishes next is Chromium's error page. */
	private loadFailed = false;
	/** A local server the agent is still starting: its address is tried again until it answers. */
	private readonly loadRetry = this._register(new MutableDisposable());
	private loadRetries = 0;
	private designMode = false;
	/** The page whose focus design mode is holding (DevTools focus emulation), so an open dropdown stays open. */
	private pageFocusHeld: number | undefined;
	/** Fn held in design mode: the pointer is the page's again (clicks and hovers go to it), not a picker. */
	private pagePointer = false;
	private fnHeld = false;
	/** A pass-through click that started with Fn held: its release goes to the page too. */
	private pagePress: { button: 'left' | 'right' | 'middle' } | undefined;
	private lastPagePress: { time: number; x: number; y: number; count: number } | undefined;
	private hoverHit: IBrowserHit | undefined;
	/** Up/Down: how many parents above the element under the pointer the highlight sits. */
	private hoverDepth = 0;
	private hoverPoint: { x: number; y: number } | undefined;
	/** The "Batch edits" switch: annotations wait for the toolbar's Send instead of going at once. */
	private batchEdits: boolean;
	private selection: IBrowserSelection | undefined;
	/** The first element of the open draft: the draft box stays beside it while more are added. */
	private draftAnchor: IBrowserSelection | undefined;
	/** Where the user dragged the draft box, from its element's top-left: it keeps that spot (scrolling with the element) until the draft closes. */
	private promptMoved: { dx: number; dy: number } | undefined;
	private readonly marks = new Map<string, { box: HTMLElement; accent: number; bounds: { x: number; y: number; w: number; h: number }; track?: string }>();
	/** Where each tracked element was last read, in page CSS pixels (see {@link followTracked}). */
	private readonly trackedBounds = new Map<string, { x: number; y: number; w: number; h: number }>();
	private following = false;
	/** Cuts the idle wait short: the user is scrolling the page. */
	private followWake: (() => void) | undefined;
	private disposed = false;
	/** Each picked element's tracking key by its chip's block, so a chip clicked in the chat finds it again. */
	private readonly payloadTracks = new Map<string, string>();
	private readonly revealFlash = this._register(new MutableDisposable());
	private drawing: { startX: number; startY: number; currentX: number; currentY: number } | undefined;
	private probeHandle: number | undefined;
	private lastProbe = '';
	private agentLock: HTMLElement | undefined;
	/** When an agent last handed the page back; the page's input before then was the agent's, not the user's. */
	private agentReleasedAt = 0;
	private userTookControlAt = 0;
	/** The tab this one runs under while an agent drives it out of sight, and the tabs running under this one. */
	private runningUnder: VoltBrowserView | undefined;
	private readonly underneath = new Set<VoltBrowserView>();
	private readonly agentNotice = this._register(new DisposableStore());
	private agentNoticeEl: HTMLElement | undefined;
	private readonly consoleMessages: IVoltConsoleMessage[] = [];
	private consoleSeen = 0;
	private readonly _onDidTakeControl = this._register(new Emitter<void>());
	/** The user clicked "Take control" on the page the agent was driving. */
	readonly onDidTakeControl: BaseEvent<void> = this._onDidTakeControl.event;

	constructor(
		private readonly input: VoltBrowserEditorInput,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IHostService private readonly hostService: IHostService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IVoltBrowserHistory private readonly history: IVoltBrowserHistory,
		@IVoltBrowserComments private readonly commentStore: IVoltBrowserComments,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.batchEdits = storageService.getBoolean(BATCH_EDITS_STORAGE_KEY, StorageScope.PROFILE, false);
		this.showSentPins = storageService.getBoolean(SHOW_SENT_PINS_STORAGE_KEY, StorageScope.PROFILE, false);
		this.element = $('.volt-browser-view.parked');
		this._register(addDisposableListener(this.element, 'pointerdown', () => this._onDidFocus.fire(), true));
		this._register(addDisposableListener(this.element, 'focusin', () => this._onDidFocus.fire()));
		this._register(addDisposableListener(this.element, BROWSER_PRESENTATION_EVENT, e => {
			const detail = (e as CustomEvent<{ mode: BrowserPresentation }>).detail;
			this.setPresentation(detail?.mode);
		}));
		try {
			this.createBrowserChrome(this.element);
		} catch (err) {
			this.container ??= append(this.element, $('.volt-browser-editor'));
			this.errorEl ??= append(this.container, $('.volt-browser-error'));
			this.errorEl.classList.remove('hidden');
			this.errorEl.textContent = err instanceof Error ? err.message : String(err);
			return;
		}
		this._register(this.history.onDidChange(() => {
			this.syncStar();
			this.renderBookmarkBar();
			if (!this.startPage.classList.contains('hidden')) {
				this.renderStartRecents();
			}
		}));
		try {
			// A new tab opens on the start page; the webview starts loading once `show` puts the view in the DOM.
			if (input.url) {
				this.navigate(input.url);
			} else {
				this.showStartPage();
			}
		} catch (err) {
			this.showError(err instanceof Error ? err.message : localize('voltBrowser.loadFailed', "This page could not be loaded."));
		}
	}

	/** Lay the view over `slot`, the area of the pane now showing this tab. */
	show(slot: HTMLElement): void {
		const layer = browserViewLayer(slot);
		if (this.element.parentElement !== layer) {
			// First show, or the tab moved to another part or window: the page restarts once here.
			layer.appendChild(this.element);
			this.dragListeners.clear();
			this.passDragsThroughPage(layer.ownerDocument);
		}
		this.layer = layer;
		this.owner = slot;
		this.stopRunningUnder(false);
		this.element.classList.remove('parked');
		// A tab opened while its tools area floats or spans the window takes that presentation at once.
		const area = slot.closest('.volt-agent-tools-area');
		this.setPresentation(area?.classList.contains('fullscreen') ? 'fullscreen' : area?.classList.contains('floating') ? 'floating' : area ? 'split' : undefined);
		this.layoutOver(slot);
	}

	/** Whether a pane shows this tab now. */
	get shown(): boolean {
		return !!this.owner;
	}

	/** Whether an annotation chip with `payload` was picked in this tab. */
	pickedHere(payload: string): boolean {
		return this.payloadTracks.has(payload);
	}

	/**
	 * Scrolls the page to the element a chip points at (`payload`, its browser_element block) and
	 * flashes its outline. False when the page has no such element.
	 */
	async revealElement(payload: string): Promise<boolean> {
		const field = (name: string) => payload.match(new RegExp(`^${name}: (.+)$`, 'm'))?.[1].trim();
		const rect = await this.runGuest<{ x: number; y: number; w: number; h: number } | null>(revealElementScript(this.payloadTracks.get(payload), field('dom_path'), field('id')));
		if (!rect) {
			return false;
		}
		// Marks and pins catch up now rather than at the next idle read.
		this.followWake?.();
		const box = append(this.overlay, $('div.volt-browser-box.mark.glow'));
		this.placeBox(box, this.pageRectToStage(rect));
		const timer = disposableTimeout(() => box.remove(), 1200);
		this.revealFlash.value = toDisposable(() => {
			timer.dispose();
			box.remove();
		});
		return true;
	}

	/** Hide the view if `slot` still shows it. A pane that lost the tab to another group leaves it alone. */
	hide(slot: HTMLElement): void {
		if (this.owner !== slot) {
			return;
		}
		this.owner = undefined;
		this.element.classList.add('parked');
		// Nothing covers the tabs under this one now: they would show through, so they park too.
		for (const under of [...this.underneath]) {
			under.stopRunningUnder(true);
		}
	}

	/**
	 * Keeps this tab's page live while `front` covers it: laid under it at the same size, so the page
	 * loads, paints and takes an agent's input, but the user never sees or clicks it. A parked page
	 * stops painting, which would stall the agent's screenshots and waits. False when it can't.
	 */
	runUnder(front: VoltBrowserView): boolean {
		if (this.owner) {
			return true;
		}
		const layer = front.layer;
		if (front === this || !front.owner || !layer) {
			return false;
		}
		if (this.element.parentElement !== layer) {
			// In another part's layer, moving the webview would restart its page.
			if (this.element.parentElement) {
				return false;
			}
			layer.insertBefore(this.element, front.element);
			this.dragListeners.clear();
			this.passDragsThroughPage(layer.ownerDocument);
		}
		this.runningUnder?.underneath.delete(this);
		this.runningUnder = front;
		front.underneath.add(this);
		this.layer = layer;
		this.element.classList.remove('parked');
		this.element.classList.add('underneath');
		this.place(front.owner);
		return true;
	}

	private stopRunningUnder(park: boolean): void {
		if (!this.runningUnder) {
			return;
		}
		this.runningUnder.underneath.delete(this);
		this.runningUnder = undefined;
		this.element.classList.remove('underneath');
		if (park) {
			this.element.classList.add('parked');
		}
	}

	layoutOver(slot: HTMLElement): void {
		if (this.owner !== slot) {
			return;
		}
		this.place(slot);
		// Group moves set positions top-down before layout, but a resize mid-frame can still settle later.
		if (this.relayoutHandle === undefined) {
			this.relayoutHandle = getWindow(slot).requestAnimationFrame(() => {
				this.relayoutHandle = undefined;
				if (this.owner) {
					this.place(this.owner);
				}
			});
		}
	}

	private place(slot: HTMLElement): void {
		if (!this.layer) {
			return;
		}
		for (const under of this.underneath) {
			under.place(slot);
		}
		const box = slot.getBoundingClientRect();
		const origin = this.layer.getBoundingClientRect();
		const style = this.element.style;
		const left = `${box.left - origin.left}px`;
		const top = `${box.top - origin.top}px`;
		const width = `${box.width}px`;
		const height = `${box.height}px`;
		if (style.left === left && style.top === top && style.width === width && style.height === height) {
			return;
		}
		style.left = left;
		style.top = top;
		style.width = width;
		style.height = height;
		this.layout();
	}

	/**
	 * A guest page swallows drag events, so a tab dragged over it never reaches the editor
	 * drop zones (split left, right, up, down). While anything is dragged in the window the
	 * page lets the pointer through, like VS Code's own webviews.
	 */
	private passDragsThroughPage(doc: Document): void {
		const set = (dragging: boolean) => this.container.classList.toggle('drag-passthrough', dragging);
		this.dragListeners.add(addDisposableListener(doc, 'dragstart', () => set(true), true));
		this.dragListeners.add(addDisposableListener(doc, 'dragenter', () => set(true), true));
		this.dragListeners.add(addDisposableListener(doc, 'dragend', () => set(false), true));
		this.dragListeners.add(addDisposableListener(doc, 'drop', () => set(false), true));
		// No related target: the drag left the window.
		this.dragListeners.add(addDisposableListener(doc, 'dragleave', e => {
			if (!e.relatedTarget) {
				set(false);
			}
		}, true));
	}

	private createBrowserChrome(parent: HTMLElement): void {
		this.container = append(parent, $('.volt-browser-editor'));
		this.container.tabIndex = -1;
		const toolbar = append(this.container, $('.volt-browser-toolbar'));

		this.backButton = this.navButton(toolbar, Codicon.arrowLeft, localize('voltBrowser.back', "Back"), () => this.callGuest(() => this.webview?.goBack()));
		this.forwardButton = this.navButton(toolbar, Codicon.arrowRight, localize('voltBrowser.forward', "Forward"), () => this.callGuest(() => this.webview?.goForward()));
		this.reloadButton = this.navButton(toolbar, Codicon.refresh, localize('voltBrowser.reload', "Reload"), () => {
			if (this.loading) {
				this.callGuest(() => this.webview?.stop?.());
			} else {
				this.callGuest(() => this.webview?.reload());
			}
		});
		this.reloadButton.classList.add('reload');
		append(this.reloadButton, $('span.volt-browser-spinner'));
		this.starButton = this.navButton(toolbar, createAriaIcon(ARIA_ICONS.star), localize('voltBrowser.bookmark', "Bookmark This Page"), () => this.toggleBookmark());
		this.starButton.classList.add('star');

		this.urlWrap = append(toolbar, $('.volt-browser-url-wrap'));
		this.urlInput = append(this.urlWrap, $('input.volt-browser-url')) as HTMLInputElement;
		this.urlInput.type = 'text';
		this.urlInput.spellcheck = false;
		this.urlInput.placeholder = localize('voltBrowser.urlPlaceholder', "Search or enter URL");
		this.urlInput.setAttribute('aria-autocomplete', 'list');
		this.urlDisplay = append(this.urlWrap, $('.volt-browser-url-display'));
		this.urlDisplay.setAttribute('aria-hidden', 'true');

		// Design mode: a blue bar in place of the address, with how to pick and the way out.
		const designBar = append(toolbar, $('.volt-browser-design-bar'));
		const exitDesign = append(designBar, $('button.volt-browser-design-exit')) as HTMLButtonElement;
		exitDesign.type = 'button';
		exitDesign.appendChild(renderIcon(Codicon.close));
		setAgentTooltip(exitDesign, localize('voltBrowser.exitDesign', "Exit Design Mode"), formatAgentTooltipShortcut({ key: 'Escape' }));
		this._register(addDisposableListener(exitDesign, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(exitDesign, 'click', e => {
			e.preventDefault();
			this.setDesignMode(false);
		}));
		const designText = append(designBar, $('span.volt-browser-design-text'));
		append(designText, $('b')).textContent = localize('voltBrowser.designClick', "Click");
		designText.append(` ${localize('voltBrowser.designToSelect', "to select or")} `);
		append(designText, $('b')).textContent = localize('voltBrowser.designDrag', "drag");
		designText.append(` ${localize('voltBrowser.designToArea', "to create an area")} \u00b7 \u2191\u2193 ${localize('voltBrowser.designAdjust', "to adjust")} \u00b7 `);
		append(designText, $('b')).textContent = localize('voltBrowser.designFn', "Fn");
		designText.append(` ${localize('voltBrowser.designToUse', "to use the page")}`);

		const actions = append(toolbar, $('.volt-browser-actions'));
		// The batched annotations: "(2) Send | v". The arrow lists them in a Volt menu.
		this.annotationsButton = this._register(this.instantiationService.createInstance(VoltAnnotationsSendButton, actions, {
			items: () => this.annotationItems(),
			onSend: () => void this.waitForCaptures().then(() => this.sendComments(this.annotationItems().map(item => item.id))),
			onOpen: id => this.revealComment(id),
			onRemove: id => this.commentStore.remove(id),
			onClear: () => {
				for (const item of this.annotationItems()) {
					this.commentStore.remove(item.id);
				}
			},
		}));
		this.commentsButton = this.actionButton(actions, 'comments.hidden', localize('voltBrowser.comments', "Comments"), () => this.toggleCommentsDrawer());
		this.commentsButton.appendChild(createAriaIcon(ARIA_ICONS.messageSquareText));
		append(this.commentsButton, $('span.volt-browser-comments-count'));
		this.designButton = this.actionButton(actions, 'design', localize('voltBrowser.design', "Design"), () => this.setDesignMode(!this.designMode));
		setAgentTooltip(this.designButton, localize('voltBrowser.designMode', "Design Mode"), formatAgentTooltipShortcut({ meta: true, shift: true, key: 'D' }));
		// Pressing the button must not take focus from the page: its open dropdown or menu would close.
		this._register(addDisposableListener(this.designButton, 'mousedown', e => e.preventDefault()));
		this.responsiveButton = this.actionButton(actions, 'responsive', localize('voltBrowser.responsive', "Responsive Design Mode"), () => this.toggleResponsive());
		this.responsiveButton.appendChild(createAriaIcon(ARIA_ICONS.smartphone));
		this.devtoolsButton = this.actionButton(actions, 'devtools', localize('voltBrowser.devtools', "Toggle Developer Tools"), () => this.toggleDevTools());
		this.devtoolsButton.appendChild(createAriaIcon(ARIA_ICONS.terminal));
		this.moreButton = this.actionButton(actions, 'more', localize('voltBrowser.more', "More"), () => this.showMoreMenu());
		this.moreButton.appendChild(createDotsIcon());
		const floatButton = this.actionButton(actions, 'float', localize('voltBrowser.float', "Float Preview over Chat"), () => this.requestPresentation('floating'));
		floatButton.appendChild(createAriaIcon(ARIA_ICONS.pictureInPicture));

		this.bookmarkBar = append(this.container, $('.volt-browser-bookmarks.hidden'));
		this.suggestEl = append(this.container, $('.volt-browser-suggest.hidden'));
		this.suggestEl.setAttribute('role', 'listbox');

		this.stage = append(this.container, $('.volt-browser-stage'));
		this._register(this.instantiationService.createInstance(RecordingBadge, this.stage));
		this.errorEl = append(this.stage, $('.volt-browser-error.hidden'));
		this.overlay = append(this.stage, $('.volt-browser-overlay'));
		this.hoverBox = append(this.overlay, $('.volt-browser-box.hover.hidden'));
		this.selectBox = append(this.overlay, $('.volt-browser-box.select.hidden'));
		this.drawBox = append(this.overlay, $('.volt-browser-box.draw.hidden'));
		this.hintEl = append(this.overlay, $('.volt-browser-hint.hidden'));
		this.hintPathEl = append(this.hintEl, $('span.volt-browser-hint-path.hidden'));
		this.hintTextEl = append(this.hintEl, $('span.volt-browser-hint-text'));
		// How to pick is on the design bar; the hint names what is under the pointer.
		this.hintTextEl.classList.add('hidden');
		this.promptEl = append(this.overlay, $('.volt-browser-prompt.hidden'));
		this.buildPrompt();
		this.buildStartPage();
		this.toastEl = append(this.stage, $('.volt-browser-toast.hidden'));
		this.toastEl.setAttribute('role', 'status');
		this.deviceMode = this._register(this.instantiationService.createInstance(BrowserDeviceMode, this.stage, {
			page: () => this.webview,
			onDidLayout: () => this.onViewportLayout(),
			setUserAgent: userAgent => this.applyUserAgent(userAgent),
			onDidDisable: () => this.syncResponsiveButton(),
		}));
		this.buildAnnotations();
		this.dock = this._register(this.instantiationService.createInstance(BrowserAgentDock));
		this.dock.setChatResolver(() => this.ownerSession());
		this.dock.setCommentScope(this.viewId);
		append(this.container, this.dock.element);
		this._register(disposableWindowInterval(getWindow(this.container), () => { void this.sampleDockTone(); }, 1000));
		// The stage changes size without the view moving (bookmark bar, floating chrome): lay the page out again.
		const stageObserver = new (getWindow(this.container).ResizeObserver)(() => this.layout());
		stageObserver.observe(this.stage);
		this._register({ dispose: () => stageObserver.disconnect() });

		this.wireAddressBar();
		this._register(addDisposableListener(this.overlay, 'pointerdown', e => this.onDesignPointerDown(e)));
		this._register(addDisposableListener(this.overlay, 'pointermove', e => this.onDesignPointerMove(e)));
		this._register(addDisposableListener(this.overlay, 'pointerup', e => this.onDesignPointerUp(e)));
		this._register(addDisposableListener(this.overlay, 'pointerleave', () => this.clearHover()));
		this._register(addDisposableListener(this.overlay, 'wheel', e => this.onDesignWheel(e), { passive: false }));
		// Hold Fn to use the page (open a menu, switch a tab) without leaving design mode.
		const win = getWindow(this.container);
		const onFn = (e: KeyboardEvent, down: boolean) => {
			if (e.key === 'Fn' || e.code === 'Fn') {
				this.fnHeld = down;
				this.syncPagePointer(down);
			}
		};
		this._register(addDisposableListener(win, 'keydown', e => onFn(e, true), true));
		this._register(addDisposableListener(win, 'keyup', e => onFn(e, false), true));
		this._register(addDisposableListener(win, 'blur', () => {
			this.fnHeld = false;
			this.syncPagePointer(false);
		}));
		// Focus can fall to the body (a focused control hid, a click elsewhere landed on nothing); Escape still leaves design mode.
		this._register(addDisposableListener(win, 'keydown', e => {
			if (e.key === 'Escape' && this.designMode && !e.defaultPrevented && e.target === win.document.body && this.element.isConnected) {
				e.preventDefault();
				this.setDesignMode(false);
			}
		}));
		this._register(addDisposableListener(this.container, 'keydown', e => {
			const event = new StandardKeyboardEvent(e);
			if (event.keyCode === KeyCode.Escape) {
				// One press leaves design mode: an open comment folds back into its pin (it is saved) and a draft closes with it.
				const openPin = this.openPin();
				if (openPin) {
					this.collapseComment(openPin);
					e.preventDefault();
				}
				if (this.designMode) {
					this.setDesignMode(false);
					e.preventDefault();
				} else if (this.selection || !this.promptEl.classList.contains('hidden')) {
					this.closeDraft();
					e.preventDefault();
				}
				return;
			}
			// Up/Down: the highlight climbs to the element's parent, or back down toward the pointer.
			if (this.designMode && (event.keyCode === KeyCode.UpArrow || event.keyCode === KeyCode.DownArrow) && !event.altKey && !event.metaKey && !event.ctrlKey && this.hoverPoint && !this.selection) {
				const target = e.target as HTMLElement;
				if (target === this.urlInput || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable) {
					return;
				}
				e.preventDefault();
				const point = this.hoverPoint;
				const depth = Math.max(0, this.hoverDepth + (event.keyCode === KeyCode.UpArrow ? 1 : -1));
				void this.probe(point.x, point.y, depth).then(hit => {
					if (!hit || !this.designMode || this.selection) {
						return;
					}
					this.hoverDepth = hit.depth ?? depth;
					this.hoverHit = hit;
					this.placeBox(this.hoverBox, hitToRect(hit));
					this.syncHint(hit);
				});
				return;
			}
			if (event.equals(KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyD)) {
				const target = e.target as HTMLElement;
				if (target === this.urlInput || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
					return;
				}
				e.preventDefault();
				this.setDesignMode(!this.designMode);
			}
		}));

		this.syncNavButtons();
		this.syncDesignChrome();
		this.syncStar();
		this.renderBookmarkBar();
	}

	private navButton(parent: HTMLElement, icon: ThemeIcon | HTMLElement, title: string, onClick: () => void): HTMLButtonElement {
		const button = append(parent, $('button.volt-browser-nav')) as HTMLButtonElement;
		button.type = 'button';
		setAgentTooltip(button, title);
		// Elements have a string `id` too, so `ThemeIcon.isThemeIcon` cannot tell them apart.
		button.appendChild(isHTMLElement(icon) ? icon : renderIcon(icon));
		this._register(addDisposableListener(button, 'click', onClick));
		return button;
	}

	private actionButton(parent: HTMLElement, extra: string, title: string, onClick: () => void): HTMLButtonElement {
		const button = append(parent, $(`button.volt-browser-action.${extra}`)) as HTMLButtonElement;
		setAgentTooltip(button, title);
		button.type = 'button';
		this._register(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			onClick();
		}));
		return button;
	}

	//#region Address bar

	private wireAddressBar(): void {
		// Suggestions open on a click or on typing; the tab taking focus (switching to it) only selects the address.
		this._register(addDisposableListener(this.urlInput, 'focus', () => {
			this.urlWrap.classList.add('editing');
			this.syncAddressDisplay();
			this.urlInput.select();
		}));
		this._register(addDisposableListener(this.urlInput, 'blur', () => {
			this.urlWrap.classList.remove('editing');
			this.hideSuggestions();
			// Leaving the bar without going anywhere puts the page's address back.
			this.urlInput.value = this.address;
			this.urlInput.scrollLeft = 0;
			this.syncAddressDisplay();
		}));
		// The first click selects the whole address, as browsers do; later clicks place the caret.
		this._register(addDisposableListener(this.urlInput, 'mousedown', e => {
			if (!this.editingAddress() && e.button === 0) {
				e.preventDefault();
				this.urlInput.focus();
				this.showSuggestions(false);
			}
		}));
		this._register(addDisposableListener(this.urlInput, 'input', () => this.showSuggestions(true)));
		// Mouse-down on a suggestion would blur the bar before the click lands.
		this._register(addDisposableListener(this.suggestEl, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(this.urlInput, 'keydown', e => {
			if (e.key === 'Enter') {
				e.preventDefault();
				const picked = this.suggestions[this.suggestIndex];
				const target = picked ? picked.url : this.urlInput.value;
				this.hideSuggestions();
				this.urlInput.blur();
				this.navigate(target);
				return;
			}
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				if (!this.suggestions.length) {
					return;
				}
				e.preventDefault();
				const step = e.key === 'ArrowDown' ? 1 : -1;
				const count = this.suggestions.length;
				this.suggestIndex = this.suggestIndex < 0 && step < 0 ? count - 1 : (this.suggestIndex + step + count) % count;
				this.renderSuggestions();
				return;
			}
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				if (!this.suggestEl.classList.contains('hidden')) {
					this.hideSuggestions();
					return;
				}
				this.urlInput.value = this.address;
				this.urlInput.blur();
				return;
			}
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyMod.CtrlCmd | KeyCode.KeyL)) {
				e.preventDefault();
				e.stopPropagation();
				void this.commandService.executeCommand(OPEN_AGENT_SIDE_PANEL_COMMAND_ID);
			}
		}));
	}

	/** Shows `url` in the bar: the scheme dimmed, the rest bright, as Cursor draws it. */
	private setAddress(url: string): void {
		this.address = url ? displayBrowserUrl(url) : '';
		if (!this.editingAddress()) {
			this.urlInput.value = this.address;
		}
		this.syncAddressDisplay();
	}

	/**
	 * The user is in the address field. Not `document.activeElement`: that stays on the field
	 * while the whole window is in the background, and the field must show the page then.
	 */
	private editingAddress(): boolean {
		return this.urlWrap.classList.contains('editing');
	}

	private syncAddressDisplay(): void {
		const value = this.editingAddress() ? '' : this.address;
		this.urlWrap.classList.toggle('formatted', !!value);
		this.urlDisplay.replaceChildren();
		if (!value) {
			return;
		}
		const match = value.match(/^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i);
		append(this.urlDisplay, $('span.volt-browser-url-scheme')).textContent = match ? match[1] : '';
		append(this.urlDisplay, $('span.volt-browser-url-rest')).textContent = match ? match[2] : value;
	}

	private showSuggestions(typed: boolean): void {
		const query = this.urlInput.value.trim();
		const searching = typed && !!query;
		const pages: readonly IBrowserHistoryEntry[] = searching
			? this.history.search(query, 6)
			: this.history.search(this.address ? shortBrowserUrl(this.address) : '', this.address ? 1 : 6);
		const rows: IBrowserSuggestion[] = pages.map(page => ({ url: page.url, title: page.title, detail: page.url, favicon: page.favicon }));
		if (searching && normalizeBrowserUrl(query).startsWith('https://www.google.com/search?')) {
			rows.unshift({
				url: normalizeBrowserUrl(query),
				title: query,
				detail: localize('voltBrowser.searchGoogle', "Search Google"),
				search: true,
			});
		}
		this.suggestions = rows;
		this.suggestIndex = searching && rows[0]?.search ? 0 : -1;
		this.renderSuggestions();
	}

	private renderSuggestions(): void {
		this.suggestEl.replaceChildren();
		const open = this.suggestions.length > 0 && this.editingAddress();
		this.suggestEl.classList.toggle('hidden', !open);
		if (!open) {
			return;
		}
		// Under the address field, as wide as it.
		const bar = this.urlWrap.getBoundingClientRect();
		const box = this.container.getBoundingClientRect();
		this.suggestEl.style.left = `${Math.round(bar.left - box.left)}px`;
		this.suggestEl.style.top = `${Math.round(bar.bottom - box.top + 6)}px`;
		this.suggestEl.style.width = `${Math.round(Math.max(260, bar.width))}px`;
		this.suggestions.forEach((suggestion, index) => {
			const row = append(this.suggestEl, $('.volt-browser-suggest-row'));
			row.setAttribute('role', 'option');
			row.classList.toggle('active', index === this.suggestIndex);
			row.setAttribute('aria-selected', String(index === this.suggestIndex));
			row.appendChild(suggestion.search ? createAriaIcon(ARIA_ICONS.search, 'suggest-icon') : faviconElement(suggestion.favicon));
			const text = append(row, $('.volt-browser-suggest-text'));
			append(text, $('span.volt-browser-suggest-title')).textContent = suggestion.title;
			append(text, $(`span.volt-browser-suggest-detail${suggestion.search ? '.search' : ''}`)).textContent = suggestion.detail;
			this._register(addDisposableListener(row, 'click', () => {
				this.hideSuggestions();
				this.urlInput.blur();
				this.navigate(suggestion.url);
			}));
		});
	}

	private hideSuggestions(): void {
		this.suggestions = [];
		this.suggestIndex = -1;
		this.suggestEl.classList.add('hidden');
		this.suggestEl.replaceChildren();
	}

	private syncLoading(loading: boolean): void {
		this.loading = loading;
		this.container.classList.toggle('loading', loading);
		setAgentTooltip(this.reloadButton, loading ? localize('voltBrowser.stop', "Stop") : localize('voltBrowser.reload', "Reload"));
	}

	private syncStar(): void {
		const url = this.input.url;
		const remembered = isRememberedUrl(url);
		const marked = remembered && this.history.isBookmarked(url);
		this.starButton.disabled = !remembered;
		this.starButton.classList.toggle('active', marked);
		setAgentTooltip(this.starButton, marked ? localize('voltBrowser.unbookmark', "Remove Bookmark") : localize('voltBrowser.bookmark', "Bookmark This Page"));
	}

	private toggleBookmark(): void {
		const url = this.input.url;
		if (!isRememberedUrl(url)) {
			return;
		}
		const added = this.history.toggleBookmark(url, this.input.getName(), this.input.favicon);
		this.showToast(added ? localize('voltBrowser.bookmarked', "Bookmarked") : localize('voltBrowser.bookmarkRemoved', "Bookmark removed"));
	}

	private renderBookmarkBar(): void {
		const show = this.history.showBookmarkBar;
		this.bookmarkBar.classList.toggle('hidden', !show);
		this.bookmarkBar.replaceChildren();
		if (!show) {
			return;
		}
		const bookmarks = this.history.bookmarks;
		if (!bookmarks.length) {
			append(this.bookmarkBar, $('span.volt-browser-bookmarks-empty')).textContent = localize('voltBrowser.bookmarksEmpty', "Bookmark pages with the star to keep them here");
			return;
		}
		for (const bookmark of bookmarks) {
			const chip = append(this.bookmarkBar, $('button.volt-browser-bookmark')) as HTMLButtonElement;
			chip.type = 'button';
			chip.appendChild(faviconElement(bookmark.favicon));
			append(chip, $('span.volt-browser-bookmark-title')).textContent = bookmark.title;
			setAgentTooltip(chip, bookmark.url);
			this._register(addDisposableListener(chip, 'click', () => this.navigate(bookmark.url)));
			this._register(addDisposableListener(chip, 'contextmenu', e => {
				e.preventDefault();
				this.contextMenuService.showContextMenu({
					getAnchor: () => ({ x: e.clientX, y: e.clientY }),
					getActions: () => [
						toAction({ id: 'volt.browser.bookmark.open', label: localize('voltBrowser.open', "Open"), run: () => this.navigate(bookmark.url) }),
						toAction({ id: 'volt.browser.bookmark.newTab', label: localize('voltBrowser.openNewTab', "Open in New Tab"), run: () => this.openInNewTab(bookmark.url) }),
						new Separator(),
						toAction({ id: 'volt.browser.bookmark.remove', label: localize('voltBrowser.removeBookmark', "Remove Bookmark"), run: () => this.history.removeBookmark(bookmark.url) }),
					],
				});
			}));
		}
	}

	//#endregion

	//#region Start page

	/** What a new tab shows instead of loading a site: a search field and the pages visited last. */
	private buildStartPage(): void {
		this.startPage = append(this.stage, $('.volt-browser-start.hidden'));
		const column = append(this.startPage, $('.volt-browser-start-column'));
		const field = append(column, $('.volt-browser-start-field'));
		field.appendChild(createAriaIcon(ARIA_ICONS.search, 'start-search'));
		this.startInput = append(field, $('input.volt-browser-start-input')) as HTMLInputElement;
		this.startInput.type = 'text';
		this.startInput.spellcheck = false;
		this.startInput.placeholder = localize('voltBrowser.startPlaceholder', "Search or enter URL...");
		this._register(addDisposableListener(this.startInput, 'keydown', e => {
			if (e.key === 'Enter' && this.startInput.value.trim()) {
				e.preventDefault();
				const value = this.startInput.value;
				this.startInput.value = '';
				this.navigate(value);
			}
		}));
		this.startRecents = append(column, $('.volt-browser-start-recents'));
	}

	private showStartPage(): void {
		this.startPage.classList.remove('hidden');
		this.container.classList.add('start-page');
		this.renderStartRecents();
		this.setAddress('');
		this.syncStar();
		this.syncNavButtons();
	}

	private hideStartPage(): void {
		this.startPage.classList.add('hidden');
		this.container.classList.remove('start-page');
	}

	private renderStartRecents(): void {
		this.startRecents.replaceChildren();
		const recents = this.history.recents(8);
		if (!recents.length) {
			return;
		}
		append(this.startRecents, $('.volt-browser-start-heading')).textContent = localize('voltBrowser.recents', "Recents");
		for (const page of recents) {
			const row = append(this.startRecents, $('button.volt-browser-start-row')) as HTMLButtonElement;
			row.type = 'button';
			row.appendChild(faviconElement(page.favicon));
			append(row, $('span.volt-browser-start-url')).textContent = shortBrowserUrl(page.url);
			setAgentTooltip(row, page.title);
			this._register(addDisposableListener(row, 'click', () => this.navigate(page.url)));
		}
	}

	//#endregion

	private buildPrompt(): void {
		this.composer = this._register(this.instantiationService.createInstance(BrowserAgentComposer, {
			onSubmit: text => void this.sendSelectionToAgent(true, text),
			onPrefill: text => void this.sendSelectionToAgent(false, text),
			batch: {
				get: () => this.batchEdits,
				set: on => {
					this.batchEdits = on;
					this.storageService.store(BATCH_EDITS_STORAGE_KEY, on, StorageScope.PROFILE, StorageTarget.USER);
				},
			},
			onHoverMention: mention => this.glowMark(mention),
			onRemoveMention: mention => this.removeMark(mention.id),
			onLayout: () => this.positionPrompt(),
			chatModel: () => this.chatModelRef(),
			images: true,
		}));
		append(this.promptEl, this.composer.element);
		this._register(makeBoxDraggable(this.promptEl, position => {
			const sel = this.selection?.bounds;
			if (sel) {
				this.promptMoved = { dx: position.left - sel.x, dy: position.top - sel.y };
				this.positionPrompt();
			}
		}));
	}

	/** The model the chat that owns this tab sends on: its composer's pick, else the chat's stored model. */
	private chatModelRef(): string | undefined {
		const sessionId = this.ownerSession();
		if (!sessionId) {
			return undefined;
		}
		return this.dock?.chatModelRef() ?? this.orchestrator.getThread(sessionId)?.modelRef;
	}

	/**
	 * The browser profile this tab's pages use: the user's shared one, or, for a tab of a sandboxed
	 * chat (beside it, or the agent's own), the chat's signed-out profile with its network rules (B-16).
	 */
	private profileFor(): { readonly partition: string; readonly rules?: ISandboxBrowserRules } {
		const owner = this.input.agentOwner ?? this.ownerSession();
		// A browser tab's iframe has no profiles; the computer's browser engine has the desktop's.
		if (!owner || (isWeb && !hasBrowserEngineFrame())) {
			return { partition: VOLT_BROWSER_PARTITION };
		}
		let sandbox: IVoltSandboxSettings | undefined;
		let chat = owner;
		try {
			const runtime = this.instantiationService.invokeFunction(accessor => accessor.get(IAgentRuntimeService));
			chat = runtime.chatFor(owner);
			sandbox = runtime.getSandboxSettings(chat);
		} catch {
			// No runtime here: the user's own tab.
		}
		if (!isSandboxed(sandbox)) {
			return { partition: VOLT_BROWSER_PARTITION };
		}
		return {
			partition: sandboxBrowserPartition(chat),
			rules: { network: sandbox.network, allowedDomains: [...sandbox.allowedDomains ?? []], listenPorts: [...sandbox.listenPorts ?? []] },
		};
	}

	/** Sends a sandboxed profile's rules to the main process; its pages load only once they are in place. */
	private applyProfile(profile: { readonly partition: string; readonly rules?: ISandboxBrowserRules }): void {
		if (!profile.rules) {
			this.profileReady = Promise.resolve(true);
			return;
		}
		const service = this.browserService();
		this.profileReady = service ? service.setSandboxBrowserRules(profile.partition, profile.rules).then(() => true, () => false) : Promise.resolve(false);
	}

	/**
	 * Before an agent drives this tab: the tab must use its chat's profile. A tab whose chat became
	 * sandboxed after it opened (or the other way) starts its page again in the right profile.
	 */
	async ensureChatProfile(): Promise<void> {
		const profile = this.profileFor();
		if (!this.webview || (isWeb && !hasBrowserEngineFrame())) {
			return;
		}
		if (profile.partition !== this.partition) {
			const url = this.guestUrl() ?? this.browserInput().url;
			this.closeDevTools();
			this.webviewListeners.clear();
			this.webview.remove();
			this.webview = undefined;
			this.guestReady = false;
			this.ensureWebview(url && url !== 'about:blank' ? url : undefined);
		} else {
			// The chat's rules may have changed (a host allowed, a port granted).
			this.applyProfile(profile);
		}
		await this.profileReady;
	}

	private ensureWebview(initialUrl?: string): IVoltWebview {
		if (this.webview) {
			return this.webview;
		}
		// A browser tab has no `<webview>`: the computer's browser engine shows the page (or an iframe, without it).
		const webview = (isWeb ? createBrowserFrame(this.container.ownerDocument) : this.container.ownerDocument.createElement('webview')) as IVoltWebview;
		webview.className = 'volt-browser-frame';
		webview.setAttribute('allowpopups', 'true');
		const profile = this.profileFor();
		this.partition = profile.partition;
		this.applyProfile(profile);
		webview.setAttribute('partition', profile.partition);
		webview.setAttribute('webpreferences', 'allowRunningInsecureContent, javascript=yes');
		if (this.userAgent) {
			webview.setAttribute('useragent', this.userAgent);
		}
		webview.setAttribute('src', 'about:blank');

		const on = (type: string, listener: (e: Event) => void) => {
			this.webviewListeners.add(addDisposableListener(webview, type, listener));
		};
		on('dom-ready', () => {
			const firstReady = !this.guestReady;
			this.guestReady = true;
			this.runScript(USER_ACTIVITY_TRACKER).catch(() => undefined);
			this.syncNavButtons();
			this.applyPageSettings();
			if (!firstReady) {
				// Moving the editor (split, drag to another group) detaches the webview, and Electron
				// restarts the guest from its `src` (about:blank). Load the tab's page again.
				const url = this.browserInput()?.url;
				if (url && this.guestUrl() === 'about:blank') {
					this.loadGuest(url);
				}
				return;
			}
			const url = this.pendingUrl || initialUrl;
			this.pendingUrl = undefined;
			if (url) {
				this.loadGuest(url);
			}
		});
		on('did-start-loading', () => {
			this.guestIdle = false;
			this.syncLoading(true);
		});
		on('did-navigate', e => {
			this.consoleMessages.length = 0;
			this.consoleSeen = 0;
			const url = (e as Event & { url?: string }).url;
			// A new document: its icon arrives with `page-favicon-updated`.
			this.browserInput().setFavicon(undefined);
			this.syncFromGuest(url);
			if (url) {
				this.history.visit(url);
			}
		});
		on('console-message', e => {
			const msg = e as Event & { level?: number; message?: string; sourceId?: string; line?: number };
			const level = msg.level === 3 ? 'error' : msg.level === 2 ? 'warning' : msg.level === 0 ? 'verbose' : 'info';
			this.consoleMessages.push({ level, message: String(msg.message ?? '').slice(0, 2000), source: msg.sourceId, line: msg.line });
			if (this.consoleMessages.length > 300) {
				this.consoleMessages.splice(0, this.consoleMessages.length - 300);
				this.consoleSeen = Math.min(this.consoleSeen, this.consoleMessages.length);
			}
		});
		on('did-navigate-in-page', e => {
			const page = e as Event & { url?: string; isMainFrame?: boolean };
			this.syncFromGuest(page.url);
			if (page.url && page.isMainFrame !== false) {
				this.history.visit(page.url, this.browserInput().getName());
			}
		});
		on('page-title-updated', e => {
			const title = (e as Event & { title?: string }).title;
			if (title) {
				this.browserInput()?.setTitle(title);
				this.history.describe(this.browserInput().url, { title });
			}
		});
		on('page-favicon-updated', e => {
			const favicons = (e as Event & { favicons?: string[] }).favicons ?? [];
			const favicon = favicons.find(icon => /^(https?:|data:image\/)/i.test(icon));
			if (!favicon) {
				return;
			}
			// Chromium also reports a guessed `/favicon.ico` that may not exist; only a loaded icon replaces the globe.
			const page = this.browserInput().url;
			const probe = new (getWindow(this.container).Image)();
			probe.referrerPolicy = 'no-referrer';
			probe.onload = () => {
				if (this.browserInput().url === page && probe.naturalWidth > 0) {
					this.browserInput().setFavicon(favicon);
					this.history.describe(page, { favicon });
				}
			};
			probe.src = favicon;
		});
		on('did-change-theme-color', () => void this.syncScreenColor());
		on('context-menu', e => this.showPageContextMenu((e as Event & { params?: IPageContextParams }).params));
		on('devtools-opened', () => this.syncDevTools(true));
		on('devtools-closed', () => this.syncDevTools(false));
		on('did-stop-loading', () => {
			this.guestIdle = true;
			this.syncLoading(false);
			this.syncFromGuest();
			void this.syncScreenColor();
		});
		on('did-fail-load', e => {
			const fail = e as Event & { isMainFrame?: boolean; errorCode?: number; errorDescription?: string; validatedURL?: string };
			if (fail.isMainFrame === false || fail.errorCode === -3) {
				return;
			}
			this.loadFailed = true;
			// The agent opens its preview as it starts the server, often before it listens
			// (ERR_CONNECTION_REFUSED): keep trying the local address for a while.
			const host = fail.validatedURL ? localServerHost(fail.validatedURL) : undefined;
			if (fail.errorCode === CONNECTION_REFUSED && host && this.loadRetries < LOCAL_SERVER_RETRIES) {
				this.loadRetries++;
				const url = fail.validatedURL!;
				this.showError(localize('voltBrowser.waitingForServer', "Waiting for {0} to start...", host));
				this.loadRetry.value = disposableTimeout(() => this.loadGuest(url), LOCAL_SERVER_RETRY_MS);
				return;
			}
			this.loadRetries = 0;
			this.showError(fail.errorDescription || localize('voltBrowser.loadFailed', "This page could not be loaded."));
			this.syncLoading(false);
			this.syncNavButtons();
		});
		on('did-finish-load', () => {
			this.guestIdle = true;
			// Chromium finishes loading its own (blank) error page after a failure: keep the reason up.
			if (this.loadFailed) {
				this.loadFailed = false;
				return;
			}
			this.loadRetries = 0;
			this.hideError();
		});
		on('new-window', e => {
			const url = (e as Event & { url?: string }).url;
			if (url) {
				e.preventDefault();
				this.navigate(url);
			}
		});

		on('focus', () => {
			this.dock?.dismissFromPage();
			// Keys typed in the page never reach this editor, so Escape couldn't leave design mode. Unless
			// Fn is using the page, the focus comes back here.
			if (this.designMode && !this.pagePointer) {
				this.container.focus();
			}
		});
		this.stage.insertBefore(webview, this.overlay);
		this.webview = webview;
		this.layoutDesktopPreview();
		return webview;
	}

	private loadGuest(url: string): void {
		const resolver = browserLocalUrlResolver;
		if (resolver && LOCAL_URL.test(url)) {
			// A machine window: localhost is the machine's, reached through a forwarded port.
			void resolver(url).then(resolved => this.loadGuestNow(resolved), () => this.loadGuestNow(url));
			return;
		}
		this.loadGuestNow(url);
	}

	private loadGuestNow(url: string): void {
		const webview = this.webview;
		if (!webview) {
			return;
		}
		const href = sanitizeBrowserUrl(url) ?? url;
		this.guestIdle = false;
		const load = () => this.callGuest(() => {
			if (typeof webview.loadURL === 'function') {
				void Promise.resolve(webview.loadURL(href)).catch(() => {
					// ERR_ABORTED is normal when a load is replaced or the editor reloads.
				});
				return;
			}
			webview.setAttribute('src', href);
		});
		if (this.partition === VOLT_BROWSER_PARTITION) {
			load();
			return;
		}
		// A sandboxed chat's profile refuses everything until its rules are in place.
		void this.profileReady.then(ready => {
			if (this.webview !== webview) {
				return;
			}
			if (ready) {
				load();
			} else {
				this.showError(localize('voltBrowser.sandboxProfile', "This chat runs in Volt's sandbox, and its browser could not get the sandbox's network rules, so nothing was loaded."));
			}
		});
	}

	private guestUrl(): string | undefined {
		try {
			return this.webview?.getURL?.();
		} catch {
			return undefined;
		}
	}

	private callGuest(fn: () => void): void {
		if (!this.guestReady || !this.webview) {
			return;
		}
		try {
			fn();
		} catch {
			// Guest methods throw until the webview has attached and emitted dom-ready.
		}
	}

	private browserInput(): VoltBrowserEditorInput {
		return this.input;
	}

	openUrl(value: string): void {
		this.navigate(value);
	}

	async captureSnapshot(): Promise<string | undefined> {
		await this.waitForGuestIdle();
		for (let attempt = 0; attempt < 4; attempt++) {
			const image = await this.tryCaptureSnapshot();
			if (image) {
				return image;
			}
			await timeout(300);
		}
		return undefined;
	}

	private async waitForGuestIdle(timeoutMs = 8000): Promise<void> {
		const started = Date.now();
		let waited = false;
		while (!this.guestIdle || !this.guestReady) {
			if (Date.now() - started >= timeoutMs) {
				break;
			}
			waited = true;
			await timeout(80);
		}
		// A page that just finished loading still paints for a moment; an idle one needs a frame.
		await timeout(waited ? 350 : 50);
	}

	private async tryCaptureSnapshot(): Promise<string | undefined> {
		if (this.errorEl && !this.errorEl.classList.contains('hidden')) {
			return undefined;
		}
		const webview = this.webview;
		if (webview?.capturePage) {
			try {
				const image = await webview.capturePage();
				if (image && !image.isEmpty?.()) {
					const dataUrl = image.toDataURL?.();
					if (dataUrl?.startsWith('data:image/')) {
						return dataUrl;
					}
					const png = image.toPNG?.();
					if (png?.byteLength) {
						return `data:image/png;base64,${encodeBase64(VSBuffer.wrap(png))}`;
					}
				}
			} catch {
				// Guest capture throws until the page has painted.
			}
		}
		const frame = (webview ?? this.stage)?.getBoundingClientRect();
		if (!frame || frame.width < 8 || frame.height < 8) {
			return undefined;
		}
		try {
			const shot = await this.hostService.getScreenshot({
				x: Math.round(frame.x),
				y: Math.round(frame.y),
				width: Math.round(frame.width),
				height: Math.round(frame.height),
			});
			if (!shot?.byteLength) {
				return undefined;
			}
			return `data:image/png;base64,${encodeBase64(shot)}`;
		} catch {
			return undefined;
		}
	}

	private navigate(value: string): void {
		const url = normalizeBrowserUrl(value);
		const input = this.browserInput();
		if (input) {
			input.url = url;
		}
		this.loadRetry.clear();
		this.loadRetries = 0;
		this.hideError();
		this.closeDraft();
		this.collapseOpenPin();
		if (!url) {
			// An empty address is the start page. A page already loaded makes way for it.
			if (this.webview && this.guestReady) {
				this.loadGuest('about:blank');
			}
			input.setFavicon(undefined);
			input.setTitle('');
			this.showStartPage();
			return;
		}
		this.hideStartPage();
		this.setAddress(url);
		this.syncStar();
		this.pendingUrl = url;
		this.ensureWebview(url);
		if (this.guestReady) {
			this.loadGuest(url);
			this.pendingUrl = undefined;
		}
		this.syncNavButtons();
	}

	private syncFromGuest(url?: string): void {
		const webview = this.webview;
		let guestUrl = url;
		if (!guestUrl && this.guestReady) {
			try {
				guestUrl = webview?.getURL?.();
			} catch {
				guestUrl = undefined;
			}
		}
		const href = guestUrl || webview?.getAttribute('src') || this.browserInput()?.url;
		if (href && href !== 'about:blank') {
			const clean = sanitizeBrowserUrl(href) ?? href;
			if (clean !== href && browserUrlNeedsRewrite(href, clean)) {
				this.navigate(clean);
				return;
			}
			this.setAddress(clean);
			this.hideStartPage();
			const input = this.browserInput();
			if (input) {
				input.url = clean;
				let title: string | undefined;
				if (this.guestReady) {
					try {
						title = webview?.getTitle?.();
					} catch {
						title = undefined;
					}
				}
				try {
					input.setTitle(title || new URL(clean).hostname);
				} catch {
					input.setTitle(title || localize('voltBrowser.tab', "Browser"));
				}
			}
			this.syncStar();
		}
		this.syncNavButtons();
		this.syncPins();
	}

	private syncNavButtons(): void {
		if (!this.backButton || !this.forwardButton) {
			return;
		}
		if (!this.guestReady || !this.webview) {
			this.backButton.disabled = true;
			this.forwardButton.disabled = true;
			return;
		}
		try {
			this.backButton.disabled = !(this.webview.canGoBack?.() ?? false);
			this.forwardButton.disabled = !(this.webview.canGoForward?.() ?? false);
		} catch {
			this.backButton.disabled = true;
			this.forwardButton.disabled = true;
		}
	}

	private showError(message: string): void {
		if (!this.errorEl) {
			return;
		}
		this.errorEl.textContent = message;
		this.errorEl.classList.remove('hidden');
	}

	private hideError(): void {
		if (!this.errorEl) {
			return;
		}
		this.errorEl.classList.add('hidden');
		this.errorEl.textContent = '';
	}

	private setDesignMode(on: boolean): void {
		this.designMode = on;
		this.syncPagePointer(on && this.fnHeld);
		if (!on) {
			this.clearSelection(true);
			this.clearHover();
			this.drawing = undefined;
			void this.releasePageFocus();
		} else {
			void this.holdPageFocus();
		}
		this.syncDesignChrome();
	}

	/**
	 * Design mode needs the keys (Escape, the arrows), but taking focus from the page blurs it and closes
	 * whatever it had open. Focus emulation keeps the page focused while this editor has the keyboard.
	 */
	private async holdPageFocus(): Promise<void> {
		const id = this.pageContentsId();
		const service = this.browserService();
		if (id !== undefined && service && this.pageFocusHeld !== id) {
			try {
				if (await service.setFocusEmulation(id, true)) {
					this.pageFocusHeld = id;
				}
			} catch {
				// An app started before this feature has no handler; design mode works, the page just blurs.
			}
		}
		if (!this.designMode) {
			void this.releasePageFocus();
			return;
		}
		this.container.focus();
	}

	private async releasePageFocus(): Promise<void> {
		const id = this.pageFocusHeld;
		if (id === undefined) {
			return;
		}
		this.pageFocusHeld = undefined;
		// The keyboard goes back to the page before it stops pretending, so it never sees a blur.
		if (getWindow(this.container).document.activeElement === this.container && this.pageContentsId() === id) {
			this.focusPage();
		}
		try {
			await this.browserService()?.setFocusEmulation(id, false);
		} catch {
			// The page is gone.
		}
	}

	private syncDesignChrome(): void {
		this.container?.classList.toggle('design-mode', this.designMode);
		if (this.designButton) {
			this.designButton.classList.toggle('active', this.designMode);
			this.designButton.replaceChildren();
			this.designButton.appendChild(createDesignSelectorIcon());
			if (this.designMode) {
				append(this.designButton, $('span.volt-browser-design-label')).textContent = localize('voltBrowser.designChip', "Design");
				append(this.designButton, $('span.volt-browser-design-close')).appendChild(createCloseIcon());
			}
		}
		this.overlay?.classList.toggle('active', this.designMode);
		this.syncHint();
	}

	private showMoreMenu(): void {
		const url = this.input.url;
		const hasPage = isRememberedUrl(url) && !!this.webview;
		const appearance = this.history.appearance;
		const choice = (id: BrowserAppearance, label: string) => ({
			id,
			label,
			checked: appearance === id,
			run: () => {
				this.history.appearance = id;
				void this.applyAppearance();
			},
		});
		const extras = this.instantiationService.invokeFunction(accessor => browserMenuExtras(accessor, { sessionId: this.ownerSession(), anchor: this.moreButton, toast: message => this.showToast(message) }));
		const entries: BrowserMenuEntry[] = [
			{ kind: 'item', label: localize('voltBrowser.menu.screenshot', "Take Screenshot"), disabled: !hasPage, run: () => void this.takeScreenshot() },
			...extras.capture,
			{ kind: 'separator' },
			{ kind: 'item', label: localize('voltBrowser.menu.hardReload', "Hard Reload"), disabled: !hasPage, run: () => this.callGuest(() => this.webview?.reloadIgnoringCache?.()) },
			{ kind: 'item', label: localize('voltBrowser.menu.copyUrl', "Copy Current URL"), disabled: !url, run: () => void this.clipboardService.writeText(url) },
			{ kind: 'item', label: localize('voltBrowser.menu.openExternal', "Open in System Browser"), disabled: !url, run: () => void this.openerService.open(URI.parse(url), { openExternal: true }) },
			{ kind: 'item', label: localize('voltBrowser.menu.devtools', "Open DevTools"), disabled: !hasPage, run: () => this.openDevTools() },
			{ kind: 'item', label: localize('voltBrowser.menu.window', "Open Separate Preview Window"), run: () => void this.openInWindow() },
			{ kind: 'toggle', label: localize('voltBrowser.menu.deviceToolbar', "Show Device Toolbar"), checked: this.deviceMode.active, run: () => this.toggleResponsive() },
			...extras.devices,
			{
				kind: 'submenu',
				label: localize('voltBrowser.menu.appearance', "Appearance"),
				choices: [
					choice('system', localize('voltBrowser.menu.system', "System")),
					choice('light', localize('voltBrowser.menu.light', "Light")),
					choice('dark', localize('voltBrowser.menu.dark', "Dark")),
				],
			},
			{
				kind: 'zoom',
				level: () => this.zoomFactor,
				zoomIn: () => this.stepZoom(1),
				zoomOut: () => this.stepZoom(-1),
				reset: () => this.setZoom(1),
			},
			{ kind: 'separator' },
			...extras.agents,
			{ kind: 'toggle', label: localize('voltBrowser.menu.comments', "Show Comments"), checked: !!this.commentsDrawer, run: show => this.toggleCommentsDrawer(show) },
			{ kind: 'toggle', label: localize('voltBrowser.menu.bookmarkBar', "Show Bookmark Bar"), checked: this.history.showBookmarkBar, run: show => { this.history.showBookmarkBar = show; } },
			{ kind: 'separator' },
			{ kind: 'header', label: localize('voltBrowser.menu.profile', "Profile: Default") },
			{ kind: 'item', label: localize('voltBrowser.menu.clearHistory', "Clear Browsing History"), run: () => this.clearHistory() },
			{ kind: 'item', label: localize('voltBrowser.menu.clearCookies', "Clear Cookies"), run: () => void this.clearData('cookies') },
			{ kind: 'item', label: localize('voltBrowser.menu.clearCache', "Clear Cache"), run: () => void this.clearData('cache') },
			...extras.profile,
		];
		showBrowserMenu(this.contextViewService, this.moreButton, entries);
	}

	//#region Page tools: DevTools, zoom, appearance, device mode, screenshots

	private toggleResponsive(): void {
		this.deviceMode.toggle();
		this.syncResponsiveButton();
	}

	private syncResponsiveButton(): void {
		const on = this.deviceMode.active;
		this.responsiveButton.classList.toggle('active', on);
		setAgentTooltip(this.responsiveButton, on ? localize('voltBrowser.responsiveExit', "Exit Responsive Design Mode") : localize('voltBrowser.responsive', "Responsive Design Mode"));
	}

	private onViewportLayout(): void {
		// Responsive mode just ended while floating: the page goes back to the desktop scale.
		this.layoutDesktopPreview();
		this.syncResponsiveButton();
		this.clearHover();
		if (this.selection) {
			this.positionPrompt();
		}
		for (const pin of this.pins.values()) {
			this.placeComment(pin);
		}
	}

	/** Device presets send their own user agent; the page reloads so the site serves that version. */
	private applyUserAgent(userAgent: string | undefined): void {
		if (userAgent === this.userAgent) {
			return;
		}
		// Back from a device: the page cannot drop an override, so it gets Electron's own user agent again
		// (the window's: the same engine, version and tokens as the page's session).
		const next = userAgent ?? getWindow(this.container).navigator.userAgent;
		this.userAgent = userAgent;
		const webview = this.webview;
		if (!webview) {
			return;
		}
		if (!this.guestReady) {
			webview.setAttribute('useragent', next);
			return;
		}
		this.callGuest(() => {
			webview.setUserAgent?.(next);
			if (isRememberedUrl(this.input.url)) {
				webview.reload();
			}
		});
	}

	private toggleDevTools(): void {
		if (this.devtoolsOpen || this.devtoolsPane) {
			this.closeDevTools();
		} else {
			this.openDevTools();
		}
	}

	/**
	 * DevTools docked in the tab, under the page (Electron gives a `<webview>`'s DevTools a window of
	 * their own otherwise). `inspectAt` is a spot in the page to select in Elements once they are up.
	 */
	private openDevTools(inspectAt?: { readonly x: number; readonly y: number }): void {
		const page = this.webview;
		if (!page || !this.guestReady) {
			this.showToast(localize('voltBrowser.devtoolsNoPage', "Open a page to inspect it"));
			return;
		}
		const service = this.browserService();
		const pageId = this.pageContentsId();
		// The page's own inspectElement would open Electron's DevTools window: the docked ones select the node.
		const inspect = () => {
			const id = this.pageContentsId();
			if (inspectAt && service && id !== undefined) {
				void service.inspectInDevTools(id, inspectAt.x, inspectAt.y);
			}
		};
		// The web build's page is an iframe: there is nothing to dock.
		if (isWeb || !service || pageId === undefined) {
			this.callGuest(() => inspectAt ? this.webview?.inspectElement?.(inspectAt.x, inspectAt.y) : this.webview?.openDevTools?.());
			return;
		}
		if (this.devtoolsPane) {
			inspect();
			return;
		}
		const store = this.devtoolsStore;
		store.clear();
		const pane = $('.volt-browser-devtools');
		pane.style.height = `${this.devtoolsHeight()}px`;
		const sash = append(pane, $('.volt-browser-devtools-sash'));
		sash.setAttribute('role', 'separator');
		sash.setAttribute('aria-orientation', 'horizontal');
		sash.setAttribute('aria-label', localize('voltBrowser.devtoolsResize', "Resize Developer Tools"));
		const host = this.container.ownerDocument.createElement('webview') as IVoltWebview;
		host.className = 'volt-browser-devtools-frame';
		// The same partition as the page: the main process only docks in-app browser views.
		host.setAttribute('partition', this.partition);
		host.setAttribute('src', 'about:blank');
		pane.appendChild(host);
		this.stage.insertAdjacentElement('afterend', pane);
		this.devtoolsPane = pane;
		store.add(toDisposable(() => {
			pane.remove();
			if (this.devtoolsPane === pane) {
				this.devtoolsPane = undefined;
			}
		}));
		this.registerDevToolsResize(sash, pane, store);
		let attached = false;
		store.add(addDisposableListener(host, 'dom-ready', () => {
			if (attached) {
				return;
			}
			attached = true;
			let hostId: number | undefined;
			try {
				hostId = host.getWebContentsId?.();
			} catch {
				hostId = undefined;
			}
			const currentPage = this.pageContentsId();
			if (hostId === undefined || currentPage === undefined) {
				store.clear();
				return;
			}
			void service.attachDevTools(currentPage, hostId).then(ok => {
				if (this.devtoolsPane !== pane) {
					return;
				}
				if (!ok) {
					// An app started before this change has no docking: the separate window it had.
					store.clear();
					this.callGuest(() => this.webview?.openDevTools?.());
					return;
				}
				this.syncDevTools(true);
				inspect();
			}, () => store.clear());
		}));
		this.layout();
	}

	private closeDevTools(): void {
		this.callGuest(() => this.webview?.closeDevTools?.());
		this.devtoolsStore.clear();
		this.syncDevTools(false);
		this.layout();
	}

	/** DevTools' height in the tab, as the user last dragged it, fitted to the tab. */
	private devtoolsHeight(): number {
		const room = this.container.clientHeight || 600;
		// First time: half the tab, as Chrome docks them (the Elements tree and Styles share it).
		const stored = this.storageService.getNumber(DEVTOOLS_HEIGHT_STORAGE_KEY, StorageScope.PROFILE, Math.max(DEVTOOLS_DEFAULT_HEIGHT, room * 0.5));
		return Math.round(Math.max(DEVTOOLS_MIN_HEIGHT, Math.min(stored, room - DEVTOOLS_MIN_PAGE_HEIGHT)));
	}

	/** The pane's top edge drags its height; both webviews ignore the pointer meanwhile so the drag is not lost. */
	private registerDevToolsResize(sash: HTMLElement, pane: HTMLElement, store: DisposableStore): void {
		store.add(addDisposableListener(sash, 'pointerdown', (e: PointerEvent) => {
			if (e.button !== 0) {
				return;
			}
			e.preventDefault();
			sash.setPointerCapture(e.pointerId);
			this.container.classList.add('devtools-resizing');
			const bottom = this.container.getBoundingClientRect().bottom;
			const max = this.container.clientHeight - DEVTOOLS_MIN_PAGE_HEIGHT;
			const move = addDisposableListener(sash, 'pointermove', (event: PointerEvent) => {
				const height = Math.max(DEVTOOLS_MIN_HEIGHT, Math.min(max, bottom - event.clientY));
				pane.style.height = `${Math.round(height)}px`;
			});
			const end = () => {
				move.dispose();
				up.dispose();
				cancel.dispose();
				this.container.classList.remove('devtools-resizing');
				this.storageService.store(DEVTOOLS_HEIGHT_STORAGE_KEY, pane.offsetHeight, StorageScope.PROFILE, StorageTarget.USER);
				this.layout();
			};
			const up = addDisposableListener(sash, 'pointerup', end);
			const cancel = addDisposableListener(sash, 'pointercancel', end);
		}));
	}

	private syncDevTools(open: boolean): void {
		if (!open && this.devtoolsPane) {
			// Closed from DevTools itself, or the page restarted under it: the pane goes with them.
			this.devtoolsStore.clear();
			this.layout();
		}
		this.devtoolsOpen = open;
		this.devtoolsButton.classList.toggle('active', open);
		setAgentTooltip(this.devtoolsButton, open ? localize('voltBrowser.devtoolsClose', "Close Developer Tools") : localize('voltBrowser.devtools', "Toggle Developer Tools"));
	}

	/** Right-click in the page: link, image and text actions, and Inspect Element. */
	private showPageContextMenu(params: IPageContextParams | undefined): void {
		const webview = this.webview;
		if (!webview || !params) {
			return;
		}
		// Electron reports the spot in the window's coordinates; Inspect Element wants the page's.
		const frame = webview.getBoundingClientRect();
		const scale = this.pageScale() || 1;
		const anchor = { x: params.x, y: params.y };
		const pageX = Math.round((params.x - frame.left) / scale);
		const pageY = Math.round((params.y - frame.top) / scale);
		const actions: IAction[] = [];
		const group = (items: IAction[]) => {
			if (!items.length) {
				return;
			}
			if (actions.length) {
				actions.push(new Separator());
			}
			actions.push(...items);
		};
		const link = params.linkURL;
		if (link) {
			group([
				toAction({ id: 'volt.browser.link.open', label: localize('voltBrowser.ctx.openLink', "Open Link"), run: () => this.navigate(link) }),
				toAction({ id: 'volt.browser.link.newTab', label: localize('voltBrowser.ctx.openLinkTab', "Open Link in New Tab"), run: () => this.openInNewTab(link) }),
				toAction({ id: 'volt.browser.link.external', label: localize('voltBrowser.ctx.openLinkExternal', "Open Link in System Browser"), run: () => this.openerService.open(URI.parse(link), { openExternal: true }) }),
				toAction({ id: 'volt.browser.link.copy', label: localize('voltBrowser.ctx.copyLink', "Copy Link Address"), run: () => this.clipboardService.writeText(link) }),
			]);
		}
		const image = params.mediaType === 'image' ? params.srcURL : undefined;
		if (image) {
			group([
				toAction({ id: 'volt.browser.image.newTab', label: localize('voltBrowser.ctx.openImage', "Open Image in New Tab"), run: () => this.openInNewTab(image) }),
				toAction({ id: 'volt.browser.image.copy', label: localize('voltBrowser.ctx.copyImage', "Copy Image Address"), run: () => this.clipboardService.writeText(image) }),
			]);
		}
		const flags = params.editFlags ?? {};
		const selection = params.selectionText?.trim();
		if (params.isEditable) {
			group([
				toAction({ id: 'volt.browser.cut', label: localize('voltBrowser.ctx.cut', "Cut"), enabled: flags.canCut !== false, run: () => this.callGuest(() => this.webview?.cut?.()) }),
				toAction({ id: 'volt.browser.copy', label: localize('voltBrowser.ctx.copy', "Copy"), enabled: flags.canCopy !== false, run: () => this.callGuest(() => this.webview?.copy?.()) }),
				toAction({ id: 'volt.browser.paste', label: localize('voltBrowser.ctx.paste', "Paste"), enabled: flags.canPaste !== false, run: () => this.callGuest(() => this.webview?.paste?.()) }),
				toAction({ id: 'volt.browser.selectAll', label: localize('voltBrowser.ctx.selectAll', "Select All"), run: () => this.callGuest(() => this.webview?.selectAll?.()) }),
			]);
		} else if (selection) {
			const short = selection.length > 32 ? `${selection.slice(0, 31)}…` : selection;
			group([
				toAction({ id: 'volt.browser.copy', label: localize('voltBrowser.ctx.copy', "Copy"), run: () => this.callGuest(() => this.webview?.copy?.()) }),
				toAction({ id: 'volt.browser.search', label: localize('voltBrowser.ctx.search', "Search Google for \u201c{0}\u201d", short), run: () => this.openInNewTab(normalizeBrowserUrl(`${selection} `)) }),
			]);
		}
		if (!link && !image && !selection && !params.isEditable) {
			let canBack = false;
			let canForward = false;
			try {
				canBack = !!webview.canGoBack?.();
				canForward = !!webview.canGoForward?.();
			} catch {
				// The page is still attaching.
			}
			group([
				toAction({ id: 'volt.browser.back', label: localize('voltBrowser.back', "Back"), enabled: canBack, run: () => this.callGuest(() => this.webview?.goBack()) }),
				toAction({ id: 'volt.browser.forward', label: localize('voltBrowser.forward', "Forward"), enabled: canForward, run: () => this.callGuest(() => this.webview?.goForward()) }),
				toAction({ id: 'volt.browser.reload', label: localize('voltBrowser.reload', "Reload"), run: () => this.callGuest(() => this.webview?.reload()) }),
			]);
		}
		group([
			toAction({ id: 'volt.browser.inspect', label: localize('voltBrowser.ctx.inspect', "Inspect Element"), run: () => this.openDevTools({ x: pageX, y: pageY }) }),
		]);
		this.contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions });
	}

	/** A new browser tab beside this one, in the same group. */
	private openInNewTab(url: string): void {
		const group = this.editorGroupsService.groups.find(candidate => candidate.contains(this.input)) ?? this.editorGroupsService.activeGroup;
		const next = this.instantiationService.createInstance(VoltBrowserEditorInput, VoltBrowserEditorInput.getNewEditorUri());
		next.url = normalizeBrowserUrl(url);
		try {
			next.setTitle(new URL(next.url).hostname);
		} catch {
			// keeps "Browser"
		}
		void group.openEditor(next, { pinned: true });
	}

	/** Moves this tab into its own window. The page reloads once there. */
	private async openInWindow(): Promise<void> {
		const source = this.editorGroupsService.groups.find(candidate => candidate.contains(this.input));
		const part = await this.editorGroupsService.createAuxiliaryEditorPart();
		if (source) {
			source.moveEditor(this.input, part.activeGroup);
		} else {
			await part.activeGroup.openEditor(this.input, { pinned: true });
		}
	}

	private stepZoom(direction: 1 | -1): void {
		const current = this.zoomFactor;
		const next = direction > 0
			? ZOOM_LEVELS.find(level => level > current + 0.001) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1]
			: [...ZOOM_LEVELS].reverse().find(level => level < current - 0.001) ?? ZOOM_LEVELS[0];
		this.setZoom(next);
	}

	private setZoom(factor: number): void {
		this.zoomFactor = factor;
		// The hover box was placed at the old zoom.
		this.clearHover();
		this.callGuest(() => this.webview?.setZoomFactor?.(factor));
	}

	/** Zoom and appearance are the page's own; a new document starts without them. */
	private applyPageSettings(): void {
		if (this.zoomFactor !== 1) {
			this.callGuest(() => this.webview?.setZoomFactor?.(this.zoomFactor));
		}
		void this.applyAppearance();
	}

	private async applyAppearance(): Promise<void> {
		const webview = this.webview;
		if (!webview || !this.guestReady) {
			return;
		}
		const scheme = this.history.appearance;
		let id: number | undefined;
		try {
			id = webview.getWebContentsId?.();
		} catch {
			id = undefined;
		}
		const service = this.browserService();
		if (id !== undefined && service) {
			try {
				if (await service.setColorScheme(id, scheme)) {
					return;
				}
			} catch {
				// An app started before this feature has no handler; the page hint below still applies.
			}
		}
		// Without the DevTools protocol only the page's own controls and scrollbars follow.
		await this.runGuest(`document.documentElement.style.colorScheme = ${JSON.stringify(scheme === 'system' ? '' : scheme)}`);
	}

	private browserService(): IVoltBrowserService | undefined {
		try {
			return this.instantiationService.invokeFunction(accessor => accessor.get(IVoltBrowserService));
		} catch {
			return undefined;
		}
	}

	private clearHistory(): void {
		this.history.clear();
		this.showToast(localize('voltBrowser.historyCleared', "Browsing history cleared"));
	}

	private async clearData(kind: 'cookies' | 'cache'): Promise<void> {
		const service = this.browserService();
		try {
			if (!service) {
				throw new Error('unavailable');
			}
			await service.clearData(kind);
			if (kind === 'cache') {
				this.callGuest(() => this.webview?.reloadIgnoringCache?.());
			}
			this.showToast(kind === 'cookies' ? localize('voltBrowser.cookiesCleared', "Cookies cleared") : localize('voltBrowser.cacheCleared', "Cache cleared"));
		} catch {
			this.showToast(localize('voltBrowser.clearNeedsRestart', "Restart Volt to clear browser data"));
		}
	}

	private async takeScreenshot(): Promise<void> {
		const image = await this.captureSnapshot();
		if (!image) {
			this.showToast(localize('voltBrowser.screenshotFailed', "Could not capture the page"));
			return;
		}
		try {
			const blob = await (await fetch(image)).blob();
			const win = getWindow(this.container) as Window & typeof globalThis;
			await win.navigator.clipboard.write([new win.ClipboardItem({ [blob.type || 'image/png']: blob })]);
			this.showToast(localize('voltBrowser.screenshotCopied', "Screenshot copied to clipboard"));
		} catch {
			this.showToast(localize('voltBrowser.screenshotCopyFailed', "Could not copy the screenshot"));
		}
	}

	/** The page's top color, for a device frame's status bar. */
	private async syncScreenColor(): Promise<void> {
		if (!this.deviceMode.device) {
			return;
		}
		const colors = await this.runGuest<{ top?: string; bottom?: string }>(SCREEN_COLOR_SCRIPT);
		if (colors?.top) {
			this.deviceMode.setScreenColor(colors.top, colors.bottom);
		}
	}

	private showToast(message: string): void {
		const win = getWindow(this.container);
		this.toastEl.textContent = message;
		this.toastEl.classList.remove('hidden');
		if (this.toastHandle !== undefined) {
			win.clearTimeout(this.toastHandle);
		}
		this.toastHandle = win.setTimeout(() => {
			this.toastHandle = undefined;
			this.toastEl.classList.add('hidden');
		}, 1800);
	}

	//#endregion

	//#region Presentation in the agent window

	/** Asks the tools area holding this tab to float it over the chat, span the window, or dock it again. */
	private requestPresentation(mode: BrowserPresentation): void {
		this.element.dispatchEvent(new CustomEvent(BROWSER_PRESENT_EVENT, { bubbles: true, detail: { mode } }));
	}

	private setPresentation(mode: BrowserPresentation | undefined): void {
		if (this.presentation === mode) {
			return;
		}
		this.presentation = mode;
		this.container.classList.toggle('presentation-floating', mode === 'floating');
		this.container.classList.toggle('presentation-fullscreen', mode === 'fullscreen');
		// The dock is the chat's composer only across the window; elsewhere the chat is right there.
		this.dock?.setChatMode(mode === 'fullscreen');
		this.hideSuggestions();
		this.layout();
	}

	/** The chat whose tools area holds this tab, if any. */
	private ownerSession(): string | undefined {
		return this.element.closest<HTMLElement>('.volt-agent-tools-part')?.dataset.sessionId;
	}

	//#endregion

	private onDesignPointerDown(e: PointerEvent): void {
		if (!this.designMode || this.eventOnPrompt(e)) {
			return;
		}
		if (this.fnDown(e)) {
			this.pagePointerInput('mouseDown', e);
			return;
		}
		this.overlay.setPointerCapture?.(e.pointerId);
		const point = this.stagePoint(e);
		this.drawing = { startX: point.x, startY: point.y, currentX: point.x, currentY: point.y };
		this.drawBox.classList.add('hidden');
	}

	private onDesignPointerMove(e: PointerEvent): void {
		if (!this.designMode || this.eventOnPrompt(e)) {
			return;
		}
		if (this.fnDown(e) || this.pagePress) {
			this.pagePointerInput('mouseMove', e);
			return;
		}
		const point = this.stagePoint(e);
		if (this.drawing) {
			this.drawing.currentX = point.x;
			this.drawing.currentY = point.y;
			const rect = normalizeRect(this.drawing.startX, this.drawing.startY, point.x, point.y);
			if (Math.max(rect.w, rect.h) > 4) {
				this.clearHover();
				this.placeBox(this.drawBox, rect);
			}
			return;
		}
		this.scheduleProbe(point.x, point.y);
	}

	private async onDesignPointerUp(e: PointerEvent): Promise<void> {
		if (this.pagePress) {
			this.pagePointerInput('mouseUp', e);
			return;
		}
		if (!this.designMode || this.eventOnPrompt(e) || !this.drawing) {
			this.drawing = undefined;
			return;
		}
		const draw = this.drawing;
		this.drawing = undefined;
		this.drawBox.classList.add('hidden');
		const rect = normalizeRect(draw.startX, draw.startY, draw.currentX, draw.currentY);
		if (rect.w > 4 || rect.h > 4) {
			await this.selectRegion(rect);
			return;
		}
		const hit = this.hoverHit ?? await this.probe(draw.startX, draw.startY);
		if (hit) {
			await this.selectHit(hit);
		}
	}

	/** Fn is down: the key events say so, and so do the pointer's modifiers (when the key events went elsewhere). */
	private fnDown(e: PointerEvent): boolean {
		const down = this.fnHeld || e.getModifierState('Fn');
		this.syncPagePointer(down);
		return this.pagePointer;
	}

	private syncPagePointer(on: boolean): void {
		on = on && this.designMode;
		if (this.pagePointer === on) {
			return;
		}
		this.pagePointer = on;
		this.overlay?.classList.toggle('page-pointer', on);
		// Fn held: the pins, outlines, draft and design frame step aside (CSS only, so all of it is kept) until it is released.
		this.container?.classList.toggle('fn-peek', on);
		if (on) {
			this.drawing = undefined;
			this.drawBox?.classList.add('hidden');
			this.clearHover();
		}
	}

	/** A pointer event on the design layer, given to the page as trusted input (as the wheel is). */
	private pagePointerInput(type: 'mouseDown' | 'mouseUp' | 'mouseMove', e: PointerEvent): void {
		e.preventDefault();
		if (!this.canSendInput()) {
			this.pagePress = undefined;
			return;
		}
		const point = this.stagePoint(e);
		const view = this.pageView();
		const x = Math.round(view ? (point.x - view.left) / view.deviceScale : point.x);
		const y = Math.round(view ? (point.y - view.top) / view.deviceScale : point.y);
		if (type === 'mouseMove') {
			this.sendInput({ type, x, y, ...(this.pagePress ? { button: this.pagePress.button } : {}) });
			return;
		}
		if (type === 'mouseDown') {
			const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
			// Pointer events carry no click count: a quick second press in the same spot is a double click.
			const last = this.lastPagePress;
			const now = Date.now();
			const count = last && now - last.time < 500 && Math.abs(last.x - x) < 5 && Math.abs(last.y - y) < 5 ? last.count + 1 : 1;
			this.lastPagePress = { time: now, x, y, count };
			this.pagePress = { button };
			this.overlay.setPointerCapture?.(e.pointerId);
			this.sendInput({ type: 'mouseMove', x, y });
			this.sendInput({ type, x, y, button, clickCount: count });
			return;
		}
		const press = this.pagePress;
		this.pagePress = undefined;
		if (press) {
			this.sendInput({ type, x, y, button: press.button, clickCount: this.lastPagePress?.count ?? 1 });
		}
	}

	/** The design layer covers the page, so trackpad and wheel scrolling are passed through to it. */
	private onDesignWheel(e: WheelEvent): void {
		if (!this.designMode || this.eventOnPrompt(e) || !this.canSendInput()) {
			return;
		}
		e.preventDefault();
		const point = this.stagePoint(e);
		const view = this.pageView();
		const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? this.stage.clientHeight : 1;
		// Input events take the page's view pixels: device scale out, zoom kept. Electron's wheel deltas point the other way from the DOM's.
		const x = view ? (point.x - view.left) / view.deviceScale : point.x;
		const y = view ? (point.y - view.top) / view.deviceScale : point.y;
		this.sendInput({ type: 'mouseWheel', x: Math.round(x), y: Math.round(y), deltaX: -e.deltaX * unit, deltaY: -e.deltaY * unit, canScroll: true });
		this.followWake?.();
		this.clearHover();
		this.scheduleProbe(point.x, point.y);
	}

	private scheduleProbe(x: number, y: number): void {
		const key = `${Math.round(x)}:${Math.round(y)}`;
		if (key === this.lastProbe) {
			return;
		}
		this.lastProbe = key;
		// A new spot starts at the element under the pointer again.
		this.hoverDepth = 0;
		this.hoverPoint = { x, y };
		if (this.probeHandle !== undefined) {
			return;
		}
		this.probeHandle = getWindow(this.overlay).requestAnimationFrame(() => {
			this.probeHandle = undefined;
			void this.probe(x, y, this.hoverDepth).then(hit => {
				this.hoverHit = hit;
				if (hit && !this.drawing) {
					this.placeBox(this.hoverBox, hitToRect(hit));
					this.syncHint(hit);
				} else {
					this.hoverBox.classList.add('hidden');
					this.syncHint();
				}
			});
		});
	}

	/** Design-layer point `x`,`y` (stage pixels) probed in the page, which may be offset and scaled (device mode) and zoomed. */
	private async probe(x: number, y: number, up = 0): Promise<IBrowserHit | undefined> {
		const view = this.pageView();
		if (!view) {
			return undefined;
		}
		const pageX = (x - view.left) / view.scale;
		const pageY = (y - view.top) / view.scale;
		if (pageX < 0 || pageY < 0 || pageX > view.width / view.scale || pageY > view.height / view.scale) {
			return undefined;
		}
		const result = await this.runGuest<IBrowserHit>(PROBE_SCRIPT.replace('__X__', String(pageX)).replace('__Y__', String(pageY)).replace('__UP__', String(Math.max(0, Math.round(up)))));
		if (!result || !result.w || !result.h) {
			return undefined;
		}
		// The layout may have moved while the page answered: place the box with the view as it is now.
		const page = { x: result.x, y: result.y, w: result.w, h: result.h };
		return { ...result, ...this.pageRectToStage(page, this.pageView() ?? view), page };
	}

	/**
	 * The page's box on the design layer (stage pixels), and how many stage pixels one page CSS
	 * pixel takes: `deviceScale` is responsive mode's fit, `scale` adds the page zoom to it.
	 */
	private pageView(): { left: number; top: number; width: number; height: number; deviceScale: number; scale: number } | undefined {
		const webview = this.webview;
		if (!webview || !this.stage) {
			return undefined;
		}
		const frame = webview.getBoundingClientRect();
		const stage = this.stage.getBoundingClientRect();
		if (!frame.width || !frame.height) {
			return undefined;
		}
		const deviceScale = webview.offsetWidth ? frame.width / webview.offsetWidth : (this.deviceMode.scale || 1);
		return { left: frame.left - stage.left, top: frame.top - stage.top, width: frame.width, height: frame.height, deviceScale, scale: deviceScale * (this.zoomFactor || 1) };
	}

	private pageRectToStage(rect: { x: number; y: number; w: number; h: number }, view = this.pageView()): { x: number; y: number; w: number; h: number } {
		if (!view) {
			return { ...rect };
		}
		return { x: view.left + rect.x * view.scale, y: view.top + rect.y * view.scale, w: rect.w * view.scale, h: rect.h * view.scale };
	}

	private stageRectToPage(rect: { x: number; y: number; w: number; h: number }, view = this.pageView()): { x: number; y: number; w: number; h: number } {
		if (!view) {
			return { ...rect };
		}
		return { x: (rect.x - view.left) / view.scale, y: (rect.y - view.top) / view.scale, w: rect.w / view.scale, h: rect.h / view.scale };
	}

	private async selectHit(hit: IBrowserHit): Promise<void> {
		this.selection = {
			kind: 'element',
			bounds: hitToRect(hit),
			pageBounds: hit.page ? { ...hit.page } : this.stageRectToPage(hitToRect(hit)),
			tag: hit.tag,
			domPath: hit.domPath,
			className: hit.className,
			attributes: hit.attributes,
			selector: hit.selector,
			html: hit.html,
			text: hit.text,
			component: hit.component,
			track: await this.track(hit.probe, undefined),
		};
		this.finishSelection();
	}

	private async selectRegion(bounds: { x: number; y: number; w: number; h: number }): Promise<void> {
		const pageBounds = this.stageRectToPage(bounds);
		this.selection = { kind: 'region', tag: 'region', bounds, pageBounds, track: await this.track(undefined, pageBounds) };
		this.finishSelection();
	}

	/** Tracks a probed element or a region in the page; its key, or undefined when the page could not. */
	private async track(probe: number | undefined, region: { x: number; y: number; w: number; h: number } | undefined): Promise<string | undefined> {
		if (probe === undefined && !region) {
			return undefined;
		}
		const key = generateUuid();
		return await this.runGuest<boolean>(trackScript(key, probe, region)) ? key : undefined;
	}

	/** Where a tracked element is now on the design layer; `fallback` until (or unless) the page has said. */
	private liveBounds(track: string | undefined, fallback: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
		const page = track ? this.trackedBounds.get(track) : undefined;
		return page ? this.pageRectToStage(page) : { ...fallback };
	}

	/** Whether `rect` (stage pixels) shows any of itself in the page's view. */
	private inPageView(rect: { x: number; y: number; w: number; h: number }): boolean {
		const view = this.pageView();
		return !view || (rect.x + rect.w > view.left && rect.x < view.left + view.width && rect.y + rect.h > view.top && rect.y < view.top + view.height);
	}

	private hasTracked(): boolean {
		return [...this.marks.values()].some(mark => mark.track) || [...this.pins.values()].some(pin => pin.track) || !!this.draftAnchor?.track;
	}

	/**
	 * Keeps marks, pins and the draft on their elements: reads where the tracked ones are every
	 * frame while they move (scrolling, reflow), and a few times a second while they don't.
	 */
	private followTracked(): void {
		if (this.following || this.disposed) {
			return;
		}
		this.following = true;
		const win = getWindow(this.stage);
		const step = async () => {
			if (this.disposed || !this.hasTracked()) {
				this.following = false;
				return;
			}
			let moved = false;
			const rects = win.document.visibilityState === 'hidden' ? undefined : await this.runGuest<Record<string, [number, number, number, number] | null>>(READ_TRACKED_SCRIPT);
			for (const [key, rect] of Object.entries(rects ?? {})) {
				const last = this.trackedBounds.get(key);
				// An element gone from the page leaves its marks where it last was.
				if (rect && (!last || last.x !== rect[0] || last.y !== rect[1] || last.w !== rect[2] || last.h !== rect[3])) {
					this.trackedBounds.set(key, { x: rect[0], y: rect[1], w: rect[2], h: rect[3] });
					moved = true;
				}
			}
			if (moved) {
				this.layoutTracked();
				win.requestAnimationFrame(() => void step());
				return;
			}
			const timer = setTimeout(() => {
				this.followWake = undefined;
				void step();
			}, TRACK_IDLE_MS);
			this.followWake = () => {
				clearTimeout(timer);
				this.followWake = undefined;
				void step();
			};
		};
		void step();
	}

	private layoutTracked(): void {
		for (const mark of this.marks.values()) {
			if (mark.track) {
				mark.bounds = this.liveBounds(mark.track, mark.bounds);
				this.placeBox(mark.box, mark.bounds);
				mark.box.style.visibility = this.inPageView(mark.bounds) ? '' : 'hidden';
			}
		}
		for (const pin of this.pins.values()) {
			if (pin.track) {
				pin.bounds = this.liveBounds(pin.track, pin.bounds);
				this.placeComment(pin);
			}
		}
		const anchor = this.draftAnchor;
		if (anchor?.track) {
			anchor.bounds = this.liveBounds(anchor.track, anchor.bounds);
			this.positionPrompt();
		}
	}

	private finishSelection(): void {
		const selection = this.selection;
		if (!selection) {
			return;
		}
		this.hoverBox.classList.add('hidden');
		this.hintEl.classList.add('hidden');
		const ref = this.selectionRef(selection);
		if (ref.track) {
			this.payloadTracks.set(ref.payload, ref.track);
		}
		// A comment open on the page takes the element as one more chip: one comment can point at several.
		const openPin = this.openPin();
		const pinComposer = openPin?.card.input;
		if (openPin && pinComposer) {
			const mention = pinComposer.setSelectionChip(ref.label, ref.payload);
			if (mention) {
				openPin.refs.set(mention.id, ref);
				this.savePin(openPin);
				this.captureRef(ref, selection.kind === 'region' ? () => {
					const input = openPin.card.input;
					if (input && this.pins.get(openPin.commentId) === openPin && openPin.refs.has(mention.id)) {
						this.attachAreaPicture(input, ref);
						this.savePin(openPin);
					}
				} : undefined);
			}
			this.selection = undefined;
			this.syncHint();
			return;
		}
		// So does the draft: it stays open until it is sent or pinned, and every click adds to it.
		const drafting = !this.promptEl.classList.contains('hidden') && !!this.composer?.hasDraft() && !!this.draftAnchor;
		if (!drafting) {
			this.composer?.clear();
			this.draftRefs.clear();
			this.draftAnchor = cloneBrowserSelection(selection);
			this.promptMoved = undefined;
		}
		this.selection = this.draftAnchor;
		this.promptEl.classList.remove('hidden');
		const mention = this.composer?.setSelectionChip(ref.label, ref.payload);
		if (mention) {
			this.draftRefs.set(mention.id, ref);
			this.addMark(mention, ref.bounds, ref.track);
			// A drawn area is only its picture: it lands in the prompt as an image, as a pasted one would.
			const composer = this.composer;
			this.captureRef(ref, selection.kind === 'region' && composer ? () => {
				if (this.draftRefs.get(mention.id) === ref && !this.promptEl.classList.contains('hidden')) {
					this.attachAreaPicture(composer, ref);
				}
			} : undefined);
		}
		this.composer?.layout();
		this.positionPrompt();
		this.syncDockBlocked();
		getWindow(this.promptEl).requestAnimationFrame(() => this.positionPrompt());
	}

	/** The chip's name: the page's component (SignUpForm, Styled(div)), else its id or a meaningful class, else the tag. */
	private selectionChipLabel(selection = this.selection): string {
		if (selection?.kind === 'region') {
			return 'region';
		}
		const id = selection?.attributes?.id;
		const cls = (selection?.className ?? '').split(/\s+/).find(name => name.length > 2 && !/^(css|sc|jsx|tw|svelte|emotion)-|\d{3,}|^[a-z]{1,2}-?[a-zA-Z0-9]{5,}$/.test(name));
		const label = selection?.component || (id ? `#${id}` : cls) || selection?.tag || 'node';
		return label.length > 28 ? `${label.slice(0, 27)}\u2026` : label;
	}

	private selectionRef(selection: IBrowserSelection): IBrowserCommentRef {
		const text = selection.kind === 'element' ? (selection.text ?? '').trim() : '';
		const snippet = text.length > 64 ? `${text.slice(0, 63).trimEnd()}\u2026` : text;
		return { label: this.selectionChipLabel(selection), payload: this.formatBrowserElement(selection), bounds: { ...selection.bounds }, ...(selection.track ? { track: selection.track } : {}), ...(snippet ? { snippet } : {}) };
	}

	/**
	 * A picture of what was picked, its outline included, for the message: the window's pixels
	 * around the element once its mark is painted. Saved on the ref; a pinned annotation is updated.
	 */
	private captureRef(ref: IBrowserCommentRef, onPicture?: () => void): void {
		const win = getWindow(this.stage);
		const capture = new Promise<void>(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(() => void this.captureRefNow(ref, onPicture).finally(resolve))));
		this.captures.add(capture);
		void capture.finally(() => this.captures.delete(capture));
	}

	private async captureRefNow(ref: IBrowserCommentRef, onPicture?: () => void): Promise<void> {
		{
			const stage = this.stage.getBoundingClientRect();
			const pad = 12;
			const left = Math.max(stage.left, stage.left + ref.bounds.x - pad);
			const top = Math.max(stage.top, stage.top + ref.bounds.y - pad);
			const right = Math.min(stage.right, stage.left + ref.bounds.x + ref.bounds.w + pad);
			const bottom = Math.min(stage.bottom, stage.top + ref.bounds.y + ref.bounds.h + pad);
			if (right - left < 8 || bottom - top < 8) {
				return;
			}
			try {
				const shot = await this.hostService.getScreenshot({ x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) });
				if (!shot?.byteLength) {
					return;
				}
				ref.image = { bytes: shot.buffer, mime: 'image/png' };
				onPicture?.();
				// Already an annotation (it was pinned before the picture came): it gets the picture too.
				for (const comment of this.commentStore.list({ viewId: this.viewId })) {
					if (comment.refs.includes(ref) && !this.picturesInComposer.has(ref)) {
						const picture: IAgentDisplayMention = { kind: 'image', label: `${ref.label}.png`, image: { id: generateUuid(), mime: 'image/png', bytes: ref.image.bytes, name: `${ref.label}.png` } };
						this.commentStore.update(comment.id, { mentions: [picture, ...comment.mentions] });
					}
				}
			} catch {
				// No screenshot here (a browser tab): the annotation goes without a picture.
			}
		}
	}

	/** The area's picture as an image in `composer` (a thumbnail above the words). */
	private attachAreaPicture(composer: BrowserAgentComposer, ref: IBrowserCommentRef): void {
		if (!ref.image || this.picturesInComposer.has(ref)) {
			return;
		}
		const name = `${ref.label}.png`;
		composer.addMedia([{ kind: 'image', label: name, image: { id: generateUuid(), mime: ref.image.mime, bytes: ref.image.bytes, name } }]);
		this.picturesInComposer.add(ref);
	}

	/** Pictures still being taken: a send waits for them (briefly) so they go along. */
	private async waitForCaptures(): Promise<void> {
		if (this.captures.size) {
			await Promise.race([Promise.all([...this.captures]), timeout(1200)]);
		}
	}

	private clearSelection(exitPrompt = false): void {
		if (exitPrompt) {
			this.closeDraft();
			return;
		}
		this.selection = undefined;
		this.selectBox.classList.add('hidden');
		this.drawBox.classList.add('hidden');
		this.syncHint(this.hoverHit);
	}

	private closeDraft(): void {
		this.selection = undefined;
		this.draftAnchor = undefined;
		this.promptMoved = undefined;
		this.selectBox.classList.add('hidden');
		this.drawBox.classList.add('hidden');
		this.promptEl?.classList.add('hidden');
		this.composer?.clear();
		for (const id of this.draftRefs.keys()) {
			this.removeMark(id);
		}
		this.draftRefs.clear();
		this.syncDockBlocked();
		this.syncHint();
	}

	private syncDockBlocked(): void {
		const draftOpen = !!this.selection && !this.promptEl.classList.contains('hidden');
		const commentOpen = !!this.openPin();
		this.dock?.setBlocked(draftOpen || commentOpen);
	}

	private addMark(mention: IAgentMention, bounds: { x: number; y: number; w: number; h: number }, track?: string): void {
		this.addBoundsMark(mention.id, bounds, mention.accent ?? 0, track);
	}

	private addBoundsMark(id: string, bounds: { x: number; y: number; w: number; h: number }, accent: number, track?: string): void {
		if (this.marks.has(id)) {
			return;
		}
		const box = append(this.overlay, $('div.volt-browser-box.mark'));
		box.style.setProperty('--volt-mark-color', browserMentionColor(accent));
		const live = this.liveBounds(track, bounds);
		this.placeBox(box, live);
		box.style.visibility = this.inPageView(live) ? '' : 'hidden';
		this.marks.set(id, { box, accent, bounds: live, track });
		if (track) {
			this.followTracked();
		}
	}

	private removeMark(id: string): void {
		const mark = this.marks.get(id);
		if (!mark) {
			return;
		}
		mark.box.remove();
		this.marks.delete(id);
	}

	private glowMark(mention: IAgentMention | undefined): void {
		for (const [id, mark] of this.marks) {
			mark.box.classList.toggle('glow', mention?.id === id);
		}
	}

	private clearHover(): void {
		this.hoverHit = undefined;
		this.lastProbe = '';
		this.hoverBox.classList.add('hidden');
		this.syncHint();
	}

	private hintPath(hit: IBrowserHit): string {
		if (hit.component) {
			return hit.component;
		}
		const id = hit.attributes?.id;
		if (id) {
			return `${id}#`;
		}
		const cls = hit.className.trim().split(/\s+/).filter(Boolean)[0];
		if (cls) {
			return cls;
		}
		return hit.tag;
	}

	private syncHint(hit?: IBrowserHit): void {
		if (!this.hintEl) {
			return;
		}
		if (!this.designMode || this.selection) {
			this.hintEl.classList.add('hidden');
			return;
		}
		if (!hit) {
			// The design bar in the toolbar says how to pick; the hint only names what is under the pointer.
			this.hintEl.classList.add('hidden');
			return;
		}
		const path = this.hintPath(hit);
		this.hintPathEl.textContent = path;
		this.hintPathEl.classList.toggle('hidden', !path);
		this.hintEl.classList.remove('hidden');
		const rect = hitToRect(hit);
		const width = this.hintEl.offsetWidth;
		const left = rect.x + rect.w / 2 - width / 2;
		this.hintEl.style.left = `${Math.max(8, left)}px`;
		this.hintEl.style.top = `${rect.y + rect.h + 8}px`;
		this.hintEl.style.right = 'auto';
	}

	private positionPrompt(): void {
		if (!this.selection || this.promptEl.classList.contains('hidden')) {
			return;
		}
		const stage = this.stage.getBoundingClientRect();
		const pad = 8;
		const width = Math.min(390, Math.max(160, stage.width - pad * 2));
		const nextWidth = `${width}px`;
		if (this.promptEl.style.width !== nextWidth) {
			this.promptEl.style.width = nextWidth;
		}
		const height = Math.max(this.composer?.element.offsetHeight || 72, 72);
		const placed = this.promptMoved ? this.placeMoved(this.selection.bounds, this.promptMoved, width, height) : this.placeAroundSelection(width, height);
		this.applyPromptBox({ left: placed.left, top: placed.top, width, height }, false);
	}

	/** A box the user dragged: at its offset from its element, kept 8px inside the stage as placed boxes are. */
	private placeMoved(sel: { x: number; y: number }, moved: { dx: number; dy: number }, width: number, height: number): { left: number; top: number } {
		const stage = this.stage.getBoundingClientRect();
		const pad = 8;
		return {
			left: Math.round(Math.min(Math.max(pad, sel.x + moved.dx), Math.max(pad, stage.width - width - pad))),
			top: Math.round(Math.min(Math.max(pad, sel.y + moved.dy), Math.max(pad, stage.height - height - pad))),
		};
	}

	//#region Comments

	/** The page a comment belongs to: its pins show there only (a hash or query change keeps them). */
	private commentPage(url: string | undefined): string {
		try {
			const parsed = new URL(url ?? '');
			return `${parsed.origin}${parsed.pathname}`;
		} catch {
			return url ?? '';
		}
	}

	private openPin(): IPinnedBrowserComment | undefined {
		for (const pin of this.pins.values()) {
			if (pin.card.expanded) {
				return pin;
			}
		}
		return undefined;
	}

	/** The draft (its chips and words) becomes a comment pinned on the page, queued for the next message. */
	private pinPromptAsComment(): IBrowserComment | undefined {
		const composer = this.composer;
		if (!composer || this.promptEl.classList.contains('hidden') || !composer.hasDraft()) {
			return undefined;
		}
		const refs = [...this.draftRefs.values()];
		const comment = this.commentStore.add({
			viewId: this.viewId,
			sessionId: this.ownerSession(),
			url: this.browserInput()?.url ?? '',
			refs,
			...this.annotationContent(composer, refs),
		});
		this.closeDraft();
		return comment;
	}

	/**
	 * What an annotation says: the agent reads the composer's blocks and words; the chat shows
	 * `SignUpForm "FRONT DESK": the words`, with each element's picture above.
	 */
	private annotationContent(composer: BrowserAgentComposer, refs: readonly IBrowserCommentRef[]): Pick<IBrowserCommentInit, 'text' | 'prompt' | 'displayText' | 'mentions'> {
		const text = this.commentWords(composer);
		const own = cloneDisplayMentions(composer.getDisplayMentions()).filter(mention => mention.kind !== 'browser');
		const chips: IAgentDisplayMention[] = refs.map((ref, index) => ({ kind: 'browser', label: ref.label, value: ref.payload, accent: index % 6 }));
		const pictures: IAgentDisplayMention[] = refs.flatMap(ref => ref.image && !this.picturesInComposer.has(ref)
			? [{ kind: 'image' as const, label: `${ref.label}.png`, image: { id: generateUuid(), mime: ref.image.mime, bytes: ref.image.bytes, name: `${ref.label}.png` } }]
			: []);
		const subject = refs.map(ref => ref.snippet ? `${ref.label} \u2014 \u201c${ref.snippet}\u201d` : ref.label).join(' + ');
		return {
			text,
			prompt: composer.getSubmitText(),
			displayText: subject ? (text ? `${subject}: ${text}` : subject) : composer.getDisplayText(),
			mentions: [...pictures, ...chips, ...own],
		};
	}

	/** The words of a comment, without its chips. */
	private commentWords(composer: BrowserAgentComposer): string {
		let text = composer.getDisplayText();
		for (const mention of composer.getDisplayMentions()) {
			text = text.replace(mention.label, ' ');
		}
		return text.replace(/\s+/g, ' ').trim();
	}

	/** The batch: annotations waiting for the toolbar's Send. Their pins stay on the page until then. */
	private buildAnnotations(): void {
		this._register(this.commentStore.onDidChange(() => this.renderComments()));
		this._register(this.commentStore.onDidRequestShow(scope => {
			if ('viewId' in scope ? scope.viewId === this.viewId : scope.sessionId === this.ownerSession()) {
				this.annotationsButton.showMenu();
			}
		}));
		this.renderComments();
	}

	private annotationItems(): IVoltAnnotationItem[] {
		return this.commentStore.list({ viewId: this.viewId })
			.filter(comment => comment.status === 'open')
			.map(comment => ({ id: comment.id, number: comment.number, text: comment.text || comment.refs.map(ref => ref.label).join(', ') }));
	}

	private renderComments(): void {
		this.annotationsButton.setCount(this.annotationItems().length);
		this.syncPins();
		this.syncCommentsDrawer();
	}

	private commentItems(): IVoltCommentItem[] {
		return this.commentStore.list({ viewId: this.viewId }).map(comment => ({
			id: comment.id,
			number: comment.number,
			where: comment.refs.map(ref => ref.label).join(', ') || comment.url,
			text: comment.text || comment.refs.map(ref => ref.snippet ?? '').filter(Boolean).join(' · '),
			status: comment.status,
			picked: comment.picked,
		}));
	}

	/** The toolbar button shows while the tab has comments (or the drawer is open); the drawer lists them. */
	private syncCommentsDrawer(): void {
		const items = this.commentItems();
		const live = items.filter(item => item.status !== 'resolved').length;
		this.commentsButton.classList.toggle('hidden', !items.length && !this.commentsDrawer);
		this.commentsButton.classList.toggle('active', !!this.commentsDrawer);
		const count = this.commentsButton.querySelector('.volt-browser-comments-count');
		if (count) {
			count.textContent = live ? String(live) : '';
		}
		this.commentsDrawer?.setItems(items);
	}

	private toggleCommentsDrawer(show = !this.commentsDrawer): void {
		if (!show) {
			const drawer = this.commentsDrawer;
			this.commentsDrawer = undefined;
			drawer?.element.parentElement?.remove();
			drawer?.dispose();
			this.syncCommentsDrawer();
			return;
		}
		if (this.commentsDrawer) {
			return;
		}
		const host = append(this.stage, $('.volt-browser-comments-drawer'));
		// Clicks in the drawer are not picks on the page.
		this._register(addDisposableListener(host, 'pointerdown', e => e.stopPropagation()));
		const drawer = this.commentsDrawer = this.instantiationService.createInstance(VoltCommentsPane, host, {
			listId: 'voltBrowserComments',
			title: localize('voltBrowser.commentsTitle', "Comments"),
			onOpen: id => this.revealComment(id),
			onSend: ids => void this.waitForCaptures().then(() => this.sendComments(ids)),
			onSetStatus: (id, status) => this.commentStore.update(id, { status }),
			onDelete: id => this.commentStore.remove(id),
			onArchiveResolved: () => this.commentStore.archiveResolved({ viewId: this.viewId }),
			onPick: (id, picked) => this.commentStore.update(id, { picked }),
			onResolveSent: () => this.commentStore.resolveSent({ viewId: this.viewId }),
			onClose: () => this.toggleCommentsDrawer(false),
			sentPins: { shown: () => this.showSentPins, set: show => this.setShowSentPins(show) },
		});
		this._register(drawer.onDidChangeHeight(() => this.layoutCommentsDrawer()));
		this.syncCommentsDrawer();
		this.layoutCommentsDrawer();
	}

	private layoutCommentsDrawer(): void {
		const drawer = this.commentsDrawer;
		const host = drawer?.element.parentElement;
		if (drawer && host) {
			drawer.fill(host.clientHeight, host.clientWidth);
		}
	}

	private setShowSentPins(show: boolean): void {
		if (this.showSentPins === show) {
			return;
		}
		this.showSentPins = show;
		this.storageService.store(SHOW_SENT_PINS_STORAGE_KEY, show, StorageScope.PROFILE, StorageTarget.USER);
		this.syncPins();
		this.syncCommentsDrawer();
	}

	/** Right-click on a pin: what to do with that comment. */
	private showPinMenu(pin: IPinnedBrowserComment): void {
		const comment = this.commentStore.get(pin.commentId);
		if (!comment) {
			return;
		}
		const entries: BrowserMenuEntry[] = [
			comment.status === 'resolved'
				? { kind: 'item', label: localize('voltBrowser.pin.reopen', "Reopen"), run: () => this.commentStore.update(comment.id, { status: 'open' }) }
				: { kind: 'item', label: localize('voltBrowser.pin.resolve', "Resolve"), run: () => this.commentStore.update(comment.id, { status: 'resolved' }) },
			{ kind: 'item', label: localize('voltBrowser.pin.delete', "Delete"), run: () => this.commentStore.remove(comment.id) },
			{ kind: 'separator' },
			{ kind: 'toggle', label: localize('voltBrowser.pin.sentPins', "Keep Sent Pins on the Page"), checked: this.showSentPins, run: show => this.setShowSentPins(show) },
			{ kind: 'item', label: localize('voltBrowser.pin.all', "Show All Comments"), run: () => this.toggleCommentsDrawer(true) },
		];
		showBrowserMenu(this.contextViewService, pin.card.element, entries);
	}

	/** Pins for this page's annotations: batched ones with their outlines, sent ones as the number alone. */
	private syncPins(): void {
		const page = this.commentPage(this.browserInput()?.url);
		// Sent comments keep a pin only with "Sent Pins" on (or while one is opened from the drawer); the drawer lists them all.
		const shown = this.commentStore.list({ viewId: this.viewId }).filter(comment => this.commentPage(comment.url) === page
			&& comment.status !== 'resolved'
			&& (comment.status !== 'sent' || this.showSentPins || comment.id === this.revealedSentId || this.pins.get(comment.id)?.card.expanded));
		for (const [id, pin] of this.pins) {
			if (!shown.some(comment => comment.id === id)) {
				this.disposePin(pin);
			}
		}
		for (const comment of shown) {
			const pin = this.pins.get(comment.id) ?? this.createPin(comment);
			pin.card.setIndex(comment.number);
			pin.card.setStatus(comment.status);
			if (!pin.card.expanded) {
				pin.card.setPreview(comment.text || comment.refs.map(ref => ref.label).join(', '));
			}
			this.syncPinMarks(pin, comment);
			this.placeComment(pin);
		}
		this.syncDockBlocked();
	}

	private createPin(comment: IBrowserComment): IPinnedBrowserComment {
		// eslint-disable-next-line prefer-const -- card callbacks close over the pin, filled in once the card exists
		let pin!: IPinnedBrowserComment;
		const card = new BrowserCommentCard({
			index: comment.number,
			preview: comment.text,
			selectionLabel: comment.refs[0]?.label ?? '',
			onOpen: () => this.openComment(pin),
			createComposer: () => this.instantiationService.createInstance(BrowserAgentComposer, {
				onSubmit: () => void this.sendPinned(pin),
				onPrefill: text => { this.dock?.prefillFromBrowser(text); },
				onComment: () => this.collapseComment(pin),
				onLayout: () => this.placeComment(pin),
				onHoverMention: mention => this.glowMark(mention),
				onRemoveMention: mention => {
					if (pin.refs.delete(mention.id) && pin.card.expanded) {
						this.savePin(pin);
					}
				},
			}),
			seed: next => {
				const current = this.commentStore.get(pin.commentId);
				next.setDraft('');
				pin.refs.clear();
				for (const ref of current?.refs ?? []) {
					const mention = next.setSelectionChip(ref.label, ref.payload);
					if (mention) {
						pin.refs.set(mention.id, ref);
					}
				}
				next.appendPlainText(current?.text ?? '');
				next.addMedia(current?.mentions ?? []);
			},
		});
		const drag = makeBoxDraggable(card.element, position => {
			pin.moved = { dx: position.left - pin.bounds.x, dy: position.top - pin.bounds.y };
			this.placeComment(pin);
		}, () => card.expanded);
		pin = { commentId: comment.id, card, refs: new Map(), markIds: [], bounds: { ...comment.refs[0]?.bounds ?? { x: 8, y: 8, w: 0, h: 0 } }, drag };
		this.pins.set(comment.id, pin);
		card.element.addEventListener('contextmenu', e => {
			e.preventDefault();
			e.stopPropagation();
			this.showPinMenu(pin);
		});
		this.overlay.appendChild(card.element);
		getWindow(card.element).requestAnimationFrame(() => this.placeComment(pin));
		return pin;
	}

	private syncPinMarks(pin: IPinnedBrowserComment, comment: IBrowserComment): void {
		const ids = comment.refs.map((_ref, index) => `pin:${comment.id}:${index}`);
		for (const id of pin.markIds) {
			this.removeMark(id);
		}
		// A sent annotation is marked by its pin only; hovering its chip in the chat flashes the outline.
		if (comment.status === 'open') {
			comment.refs.forEach((ref, index) => this.addBoundsMark(ids[index], ref.bounds, comment.number - 1, ref.track));
		}
		pin.markIds = comment.status === 'open' ? ids : [];
		pin.track = comment.refs[0]?.track;
		pin.bounds = this.liveBounds(pin.track, comment.refs[0]?.bounds ?? pin.bounds);
	}

	private disposePin(pin: IPinnedBrowserComment): void {
		for (const id of pin.markIds) {
			this.removeMark(id);
		}
		this.pins.delete(pin.commentId);
		pin.drag.dispose();
		pin.card.dispose();
	}

	/** An open comment's chips and words go back to the store as it is edited. */
	private savePin(pin: IPinnedBrowserComment): void {
		const composer = pin.card.input;
		if (!composer) {
			return;
		}
		const refs = [...pin.refs.values()];
		this.commentStore.update(pin.commentId, { refs, ...this.annotationContent(composer, refs) });
	}

	/** A row in the list was clicked: its page's pin opens (other pages' comments just stay listed). */
	private revealComment(id: string): void {
		if (!this.pins.has(id) && this.commentStore.get(id)?.status === 'sent') {
			// Sent pins are hidden: this one shows until it folds back.
			this.revealedSentId = id;
			this.syncPins();
		}
		const pin = this.pins.get(id);
		if (pin) {
			this.openComment(pin);
		}
	}

	private openComment(pin: IPinnedBrowserComment): void {
		this.closeDraft();
		for (const other of this.pins.values()) {
			if (other !== pin && other.card.expanded) {
				this.collapseComment(other);
			}
		}
		pin.card.expand();
		this.placeComment(pin);
		this.syncDockBlocked();
	}

	private collapseComment(pin: IPinnedBrowserComment): void {
		const wasOpen = pin.card.expanded;
		pin.card.collapse();
		pin.moved = undefined;
		const revealed = this.revealedSentId === pin.commentId;
		if (revealed) {
			this.revealedSentId = undefined;
		}
		if (wasOpen) {
			this.savePin(pin);
		}
		if (revealed) {
			// Opened from the drawer while sent pins are hidden: folded back, it leaves the page again.
			this.syncPins();
		} else {
			this.placeComment(pin);
		}
		this.syncDockBlocked();
	}

	private collapseOpenPin(): void {
		const pin = this.openPin();
		if (pin) {
			this.collapseComment(pin);
		}
	}

	/** The send arrow on an open annotation: saves it and sends just it. */
	private async sendPinned(pin: IPinnedBrowserComment): Promise<void> {
		this.collapseComment(pin);
		await this.sendComments([pin.commentId]);
	}

	/**
	 * Comments `ids` as one message to the chat; they stay pinned, marked sent, until resolved. With
	 * `model` (another model picked in the design prompt) they go to a new subagent on it instead.
	 */
	private async sendComments(ids?: readonly string[], model?: { readonly ref: string; readonly label: string }): Promise<void> {
		const sessionId = this.ownerSession();
		this.commentStore.setSession(this.viewId, sessionId);
		const message = this.commentStore.take({ viewId: this.viewId }, ids);
		if (!message) {
			return;
		}
		this.clearHover();
		if (model && sessionId && await this.spawnSubagent(sessionId, model, message)) {
			return;
		}
		await this.dock?.submitFromBrowser(message.agentText, { text: message.displayText, mentions: [...message.mentions] });
	}

	/** Starts a subagent of chat `parentId` on `model` with the comments as its brief. False when it was refused. */
	private async spawnSubagent(parentId: string, model: { readonly ref: string; readonly label: string }, message: IBrowserCommentMessage): Promise<boolean> {
		try {
			await this.orchestrator.ensureThreadLoaded(parentId);
			const parent = this.orchestrator.getThread(parentId);
			const brief = message.agentText;
			const taskId = newTaskId(id => !!this.orchestrator.getTask(id));
			const events = await this.orchestrator.dispatch({
				type: 'task.spawn',
				spawn: {
					parentId,
					brief,
					title: titleFromBrief(message.displayText || brief),
					role: 'general',
					// The user's own work: its chat takes follow-ups like a multitask agent's.
					origin: 'user',
					isolation: 'shared',
					taskId,
					childId: `agent-${generateUuid()}`,
					mode: 'agent',
					modelRef: model.ref,
					modelLabel: model.label,
					clientRequestId: `browser:${message.ids.join(',')}`,
					childPrompt: {
						text: buildTaskPrompt(brief, { parentTitle: parent?.title, role: 'general', depth: (parent?.depth ?? 0) + 1, isolation: 'shared' }),
						// The chat shows the comments; their images go to the model with the brief.
						display: { text: message.displayText, brief: true, mentions: [...message.mentions] },
						mode: 'agent',
						modelRef: model.ref,
					},
				},
			});
			return events.some(event => event.type === 'task.created') || !!this.orchestrator.getTask(taskId);
		} catch {
			return false;
		}
	}

	//#endregion

	private placeComment(pin: IPinnedBrowserComment): void {
		const el = pin.card.element;
		if (!el.isConnected) {
			return;
		}
		const stage = this.stage.getBoundingClientRect();
		const pad = 8;
		const sel = pin.bounds;
		if (pin.card.expanded) {
			const width = Math.min(390, Math.max(160, stage.width - pad * 2));
			const nextWidth = `${width}px`;
			if (el.style.width !== nextWidth) {
				el.style.width = nextWidth;
			}
			const height = Math.max(el.offsetHeight, 72);
			const placed = pin.moved ? this.placeMoved(sel, pin.moved, width, height) : this.placeAroundSelection(width, height, sel);
			el.style.left = `${placed.left}px`;
			el.style.top = `${placed.top}px`;
			el.style.height = 'auto';
			el.style.visibility = '';
			return;
		}
		const width = 30;
		const height = 32;
		el.style.width = `${width}px`;
		el.style.height = `${height}px`;
		const left = Math.min(Math.max(pad, sel.x - 6), Math.max(pad, stage.width - width - pad));
		const top = Math.min(Math.max(pad, sel.y - 10), Math.max(pad, stage.height - height - pad));
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
		// A closed pin scrolls away with its element; an open one stays to be typed in.
		el.style.visibility = this.inPageView(sel) ? '' : 'hidden';
	}

	private placeAroundSelection(width: number, height: number, bounds?: { x: number; y: number; w: number; h: number }): { left: number; top: number } {
		const stage = this.stage.getBoundingClientRect();
		const pad = 8;
		const sel = bounds ?? this.selection?.bounds ?? { x: pad, y: pad, w: 0, h: 0 };
		const clamp = (left: number, top: number) => ({
			left: Math.min(Math.max(pad, left), Math.max(pad, stage.width - width - pad)),
			top: Math.min(Math.max(pad, top), Math.max(pad, stage.height - height - pad)),
		});
		const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
			const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
			const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
			return x * y;
		};
		const gap = 12;
		const obstacles = [
			sel,
			...[...this.marks.values()].map(mark => mark.bounds),
			...[...this.pins.values()].map(pin => pin.bounds),
		];
		const candidates = [
			clamp(sel.x + sel.w / 2 - width / 2, sel.y + sel.h + gap),
			clamp(sel.x + sel.w / 2 - width / 2, sel.y - height - gap),
			clamp(sel.x + sel.w + gap, sel.y),
			clamp(sel.x - width - gap, sel.y),
			clamp(sel.x + sel.w + gap, sel.y + sel.h - height),
			clamp(sel.x - width - gap, sel.y + sel.h - height),
			clamp(sel.x + sel.w / 2 - width / 2, sel.y + sel.h + gap + 24),
		];
		let best = candidates[0];
		let bestScore = Number.POSITIVE_INFINITY;
		for (const candidate of candidates) {
			const rect = { x: candidate.left, y: candidate.top, w: width, h: height };
			const covered = obstacles.reduce((sum, item) => sum + overlap(rect, item), 0);
			const score = covered + Math.abs(candidate.left - (sel.x + sel.w / 2 - width / 2)) * 0.05;
			if (score < bestScore) {
				best = candidate;
				bestScore = score;
			}
		}
		return best;
	}

	private applyPromptBox(box: { left: number; top: number; width: number; height: number }, lockHeight: boolean): void {
		this.promptEl.style.width = `${box.width}px`;
		this.promptEl.style.left = `${box.left}px`;
		this.promptEl.style.top = `${box.top}px`;
		this.promptEl.style.height = lockHeight ? `${box.height}px` : 'auto';
	}

	private async sendSelectionToAgent(submit: boolean, prompt: string): Promise<void> {
		if (!prompt && submit) {
			return;
		}
		if (submit) {
			// Another model picked in the prompt: the request goes to a subagent on it, not into the chat.
			const model = this.composer?.pickedModel();
			// Now, before the composer clears itself: the draft becomes an annotation.
			const comment = this.pinPromptAsComment();
			if (!comment) {
				return;
			}
			// Batch edits: it waits on the page, numbered, for the toolbar's Send. With the chat open
			// beside the browser it waits in that chat's composer (its comments chip) for the user's Send.
			// Otherwise it goes now, with its pictures (they land on the annotation as they are taken).
			if (!this.batchEdits && !model && this.presentation !== 'fullscreen' && this.dock?.focusChat()) {
				this.clearHover();
				return;
			}
			if (!this.batchEdits) {
				await this.waitForCaptures();
				await this.sendComments([comment.id], model);
			}
			return;
		}
		const text = prompt.trim() || localize('voltBrowser.defaultPrompt', "Update this selection.");
		this.closeDraft();
		this.clearHover();
		this.dock?.prefillFromBrowser(text);
	}

	private formatBrowserElement(selection: IBrowserSelection | undefined): string {
		const bounds = selection?.pageBounds ?? selection?.bounds;
		const top = Math.round(bounds?.y ?? 0);
		const left = Math.round(bounds?.x ?? 0);
		const width = Math.round(bounds?.w ?? 0);
		const height = Math.round(bounds?.h ?? 0);
		const tag = selection?.tag || (selection?.kind === 'region' ? 'region' : 'node');
		const id = selection?.attributes?.id;
		const lines = [
			'```browser_element',
			selection?.kind === 'region'
				? 'The user selected this region in the browser preview (blue outline in the screenshot).'
				: 'The user selected this node in the browser preview (blue outline in the screenshot).',
			'',
			`tag: ${tag}`,
		];
		if (selection?.domPath) {
			lines.push(`dom_path: ${selection.domPath}`);
		}
		if (id) {
			lines.push(`id: ${id}`);
		}
		if (selection?.className) {
			lines.push(`class: ${selection.className}`);
		}
		lines.push(`bounds_css_px: top=${top} left=${left} width=${width} height=${height}`);
		const attributes = Object.entries(selection?.attributes ?? {});
		const visible = attributes.slice(0, 18);
		const hidden = attributes.length - visible.length;
		if (visible.length) {
			lines.push('attributes:', ...visible.map(([name, value]) => `  ${name}=${value}`));
			if (hidden > 0) {
				lines.push(`  ... and ${hidden} more`);
			}
		}
		lines.push('```');
		return lines.join('\n');
	}

	/** Reads the page colour under the collapsed dock, so the bar keeps its contrast over light and dark pages. */
	private async sampleDockTone(): Promise<void> {
		const dock = this.dock;
		const webview = this.webview;
		const point = dock?.backdropPoint();
		if (!dock || !webview || !point || !this.guestReady || this.dockToneBusy || webview.ownerDocument.visibilityState === 'hidden') {
			return;
		}
		const frame = webview.getBoundingClientRect();
		if (!frame.width || point.x < frame.left || point.x > frame.right || point.y < frame.top || point.y > frame.bottom) {
			dock.setBackdropTone(undefined);
			return;
		}
		// Device mode scales the page and zoom changes its CSS pixels.
		const scale = (webview.offsetWidth / frame.width || 1) / this.zoomFactor;
		this.dockToneBusy = true;
		try {
			const tone = await this.runGuest<'light' | 'dark' | null>(dockToneScript(Math.round((point.x - frame.left) * scale), Math.round((point.y - frame.top) * scale)));
			if (tone && this.webview === webview) {
				dock.setBackdropTone(tone);
			}
		} finally {
			this.dockToneBusy = false;
		}
	}

	private async runGuest<T>(code: string): Promise<T | undefined> {
		const webview = this.webview;
		if (!webview?.executeJavaScript) {
			return undefined;
		}
		try {
			return await webview.executeJavaScript(code, false) as T;
		} catch {
			return undefined;
		}
	}

	/** The event's spot on the design layer, which covers the whole stage (stage pixels). */
	private stagePoint(e: MouseEvent): { x: number; y: number } {
		const stage = this.stage.getBoundingClientRect();
		return { x: e.clientX - stage.left, y: e.clientY - stage.top };
	}

	private eventOnPrompt(e: Event): boolean {
		const target = e.target as Node | null;
		if (!target) {
			return false;
		}
		return this.promptEl.contains(target)
			|| [...this.pins.values()].some(pin => pin.card.element.contains(target))
			|| !!this.dock?.element.contains(target);
	}

	private placeBox(box: HTMLElement, rect: { x: number; y: number; w: number; h: number }): void {
		box.style.left = `${rect.x}px`;
		box.style.top = `${rect.y}px`;
		box.style.width = `${Math.max(1, rect.w)}px`;
		box.style.height = `${Math.max(1, rect.h)}px`;
		box.classList.remove('hidden');
	}

	//#region Agent automation (the `browser_*` host tools)

	/** Waits for the page to attach and finish loading. False when it never became ready (or the wait was cancelled). */
	async automationReady(timeoutMs = 15000, token: CancellationToken = CancellationToken.None): Promise<boolean> {
		const started = Date.now();
		while (!this.guestReady || !this.webview || !this.guestIdle) {
			if (token.isCancellationRequested) {
				return false;
			}
			if (Date.now() - started >= timeoutMs) {
				return !!this.webview && this.guestReady;
			}
			await timeout(50);
		}
		return true;
	}

	/** A navigation or load is in flight: scripts run now may land in the document that is going away. */
	isLoadingForAgent(): boolean {
		try {
			return !!this.webview?.isLoading?.() || !this.guestIdle;
		} catch {
			return !this.guestIdle;
		}
	}

	/** After an input: give the page a beat to react, and if that started a navigation, wait it out. */
	async settle(timeoutMs = 10000, token: CancellationToken = CancellationToken.None): Promise<void> {
		await timeout(60);
		let loading = false;
		try {
			loading = !!this.webview?.isLoading?.();
		} catch {
			loading = false;
		}
		if (loading || !this.guestIdle) {
			await this.automationReady(timeoutMs, token);
		}
		// One frame for the page's own rAF-driven updates (animations, React commits).
		await timeout(40);
	}

	async navigateForAgent(url: string, timeoutMs = 20000, token: CancellationToken = CancellationToken.None): Promise<boolean> {
		this.navigate(url);
		this.guestIdle = false;
		await timeout(30);
		return this.automationReady(timeoutMs, token);
	}

	/** `reload-fresh` skips the HTTP cache, so a page re-renders from files the agent just edited. */
	async historyForAgent(action: 'back' | 'reload' | 'reload-fresh', token: CancellationToken = CancellationToken.None): Promise<void> {
		this.guestIdle = false;
		this.callGuest(() => {
			const webview = this.webview;
			if (action === 'back') {
				webview?.goBack();
			} else if (action === 'reload-fresh' && typeof webview?.reloadIgnoringCache === 'function') {
				webview.reloadIgnoringCache();
			} else {
				webview?.reload();
			}
		});
		await timeout(30);
		await this.automationReady(15000, token);
	}

	/** The page's webContents id, for the main process's session and DevTools protocol calls. */
	private pageContentsId(): number | undefined {
		try {
			return this.guestReady ? this.webview?.getWebContentsId?.() : undefined;
		} catch {
			return undefined;
		}
	}

	/** Cookies for the page's URL as the session holds them (HttpOnly too), for browser_devtools. */
	async siteDataForAgent(): Promise<IVoltSiteData | undefined> {
		const id = this.pageContentsId();
		const service = this.browserService();
		return id !== undefined && service ? service.siteData(id) : undefined;
	}

	/** Clears the page's own site data (its origin only), for browser_devtools. False when it could not. */
	async clearSiteForAgent(kinds: readonly VoltSiteDataKind[]): Promise<boolean> {
		const id = this.pageContentsId();
		const service = this.browserService();
		return id !== undefined && !!service && await service.clearSiteData(id, kinds);
	}

	/** Opens DevTools on the page for the user (the agent cannot read the panel itself). */
	openDevToolsForUser(): boolean {
		if (!this.webview || !this.guestReady) {
			return false;
		}
		this.openDevTools();
		return true;
	}

	/** The page the tab shows (what the address bar says). */
	get pageUrl(): string {
		return this.input.url;
	}

	async runScript<T>(code: string): Promise<T | undefined> {
		const webview = this.webview;
		if (!webview?.executeJavaScript || !this.guestReady) {
			return undefined;
		}
		return await webview.executeJavaScript(code) as T;
	}

	/** The page's web contents, for the main-process features agents use (network mocks, emulation, full-page capture). */
	agentWebContentsId(): number | undefined {
		try {
			return this.webview?.getWebContentsId?.();
		} catch {
			return undefined;
		}
	}

	/** The in-app browser's main-process side, when this window has one (desktop). */
	agentBrowserService(): IVoltBrowserService | undefined {
		return this.browserService();
	}

	canSendInput(): boolean {
		return typeof this.webview?.sendInputEvent === 'function';
	}

	sendInput(event: IVoltInputEvent): void {
		this.callGuest(() => this.webview?.sendInputEvent?.(event));
	}

	async insertText(text: string): Promise<boolean> {
		const webview = this.webview;
		if (!webview?.insertText || !this.guestReady) {
			return false;
		}
		await webview.insertText(text);
		return true;
	}

	/** Keyboard input goes to the focused web contents, so the page takes focus while the agent types. */
	focusPage(): void {
		this.callGuest(() => this.webview?.focus());
	}

	/** A width x height viewport centered in the stage (responsive design mode), to test layouts; undefined fills the pane. */
	setViewport(size: { width: number; height: number } | undefined): void {
		if (size) {
			this.deviceMode.enable(size);
		} else {
			this.deviceMode.disable();
		}
		this.syncResponsiveButton();
	}

	getViewport(): { width: number; height: number } | undefined {
		return this.deviceMode.size;
	}

	/** Every console line since the page loaded, without marking any as seen. */
	peekConsole(): readonly IVoltConsoleMessage[] {
		return this.consoleMessages.slice();
	}

	/** Console lines since the last call (`sinceLast`) or since the page loaded. */
	takeConsole(sinceLast: boolean): IVoltConsoleMessage[] {
		const from = sinceLast ? this.consoleSeen : 0;
		this.consoleSeen = this.consoleMessages.length;
		return this.consoleMessages.slice(from);
	}

	/** Where a page point sits in the stage, for the click ripple. */
	private pagePointInStage(x: number, y: number): { x: number; y: number } {
		const frame = this.webview?.getBoundingClientRect();
		const stage = this.stage.getBoundingClientRect();
		const scale = this.pageScale();
		return { x: (frame ? frame.left - stage.left : 0) + x * scale, y: (frame ? frame.top - stage.top : 0) + y * scale };
	}

	/** A short ring where the agent clicked, so the user can follow the test. */
	showAgentClick(x: number, y: number): void {
		if (!this.stage) {
			return;
		}
		const point = this.pagePointInStage(x, y);
		const ring = append(this.stage, $('.volt-browser-agent-click'));
		ring.style.left = `${point.x}px`;
		ring.style.top = `${point.y}px`;
		const win = getWindow(this.stage);
		win.setTimeout(() => ring.remove(), 600);
	}

	get agentLocked(): boolean {
		return !!this.agentLock;
	}

	/**
	 * While the agent drives the page the view is locked: a clear layer over the page takes the
	 * pointer, and a "Take control" pill follows it. Clicking the pill hands the page back.
	 */
	setAgentLock(locked: boolean): void {
		if (locked === !!this.agentLock || !this.stage) {
			return;
		}
		this.container.classList.toggle('agent-locked', locked);
		if (!locked) {
			this.agentReleasedAt = Date.now();
			this.agentLock?.remove();
			this.agentLock = undefined;
			return;
		}
		const lock = append(this.stage, $('.volt-browser-agent-lock'));
		lock.setAttribute('aria-label', localize('voltBrowser.agentLocked', "The agent is using this browser"));
		const pill = append(lock, $('button.volt-browser-take-control')) as HTMLButtonElement;
		pill.type = 'button';
		pill.appendChild(createPointerIcon());
		append(pill, $('span')).textContent = localize('voltBrowser.takeControl', "Take control");
		const store = new DisposableStore();
		store.add(addDisposableListener(lock, 'pointerdown', e => {
			e.preventDefault();
			e.stopPropagation();
		}));
		store.add(addDisposableListener(pill, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.userTookControlAt = Date.now();
			this.setAgentLock(false);
			this._onDidTakeControl.fire();
		}));
		const remove = lock.remove.bind(lock);
		lock.remove = () => {
			store.dispose();
			remove();
		};
		this.agentLock = lock;
	}

	/**
	 * Why the user is using this tab, or undefined when an agent can take it. In use: a comment or
	 * prompt being written, open comments, design mode, the address bar, text the user typed into
	 * the page, or any input (or Take control) in the last two minutes.
	 */
	async userBusyReason(): Promise<string | undefined> {
		if (!this.container) {
			return undefined;
		}
		if ((!this.promptEl.classList.contains('hidden') && this.composer?.hasDraft()) || this.openPin() || this.dock?.hasDraft()) {
			return 'they are writing a comment on the page';
		}
		if (this.commentStore.list({ viewId: this.viewId }).some(comment => comment.status === 'open')) {
			return 'it has their open comments';
		}
		if (this.designMode) {
			return 'they are in design mode';
		}
		if (getWindow(this.container).document.activeElement === this.urlInput) {
			return 'they are typing in the address bar';
		}
		if (Date.now() - this.userTookControlAt < USER_ACTIVE_MS) {
			return 'they took control of it';
		}
		const activity = await raceTimeout(this.runScript<{ at: number; drafts: number }>(userActivityScript(this.agentReleasedAt)).catch(() => undefined), 1000);
		if (activity?.drafts) {
			return 'they typed into the page';
		}
		if (activity?.at && Date.now() - activity.at < USER_ACTIVE_MS) {
			return 'they used it in the last two minutes';
		}
		return undefined;
	}

	/**
	 * A note at the top of the page about an agent working in a tab of its own. `refresh` offers a
	 * reload to pick up what the agent changed; `onView` opens the agent's tab. Never takes focus,
	 * so the user's typing in the page carries on.
	 */
	setAgentNotice(notice: { readonly text: string; readonly refresh?: boolean; readonly onView?: () => void } | undefined): void {
		this.agentNotice.clear();
		this.agentNoticeEl?.remove();
		this.agentNoticeEl = undefined;
		if (!notice || !this.stage) {
			return;
		}
		const el = append(this.stage, $('.volt-browser-agent-notice'));
		el.setAttribute('role', 'status');
		this.agentNoticeEl = el;
		this.agentNotice.add(addDisposableListener(el, 'mousedown', e => e.preventDefault()));
		append(el, $('span.volt-browser-agent-notice-text')).textContent = notice.text;
		if (notice.refresh) {
			const refresh = this.agentNotice.add(createVoltButton(el, 'primary'));
			refresh.label = localize('voltBrowser.agentNoticeRefresh', "Refresh");
			this.agentNotice.add(refresh.onDidClick(() => {
				this.setAgentNotice(undefined);
				this.callGuest(() => this.webview?.reload());
			}));
		}
		const onView = notice.onView;
		if (onView) {
			const view = this.agentNotice.add(createVoltButton(el, 'secondary'));
			view.label = localize('voltBrowser.agentNoticeView', "View Agent Tab");
			this.agentNotice.add(view.onDidClick(() => onView()));
		}
		const close = append(el, $('button.volt-browser-agent-notice-close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltBrowser.agentNoticeDismiss', "Dismiss"));
		close.appendChild(renderIcon(Codicon.close));
		this.agentNotice.add(addDisposableListener(close, 'click', () => this.setAgentNotice(undefined)));
	}

	//#endregion

	private layout(): void {
		this.deviceMode?.layout();
		this.layoutDesktopPreview();
		if (this.selection) {
			this.positionPrompt();
		}
		for (const pin of this.pins.values()) {
			this.placeComment(pin);
		}
		this.layoutCommentsDrawer();
		this.dock?.layout();
	}

	/** Floating over the chat the page keeps a desktop width, scaled down to the preview. Responsive mode lays the page out itself. */
	private layoutDesktopPreview(): void {
		const width = this.stage?.clientWidth ?? 0;
		const scale = this.presentation === 'floating' && !this.deviceMode?.active && width > 0 ? Math.min(1, width / FLOAT_DESKTOP_WIDTH) : 1;
		const wasScaled = this.desktopScale < 1;
		this.desktopScale = scale;
		this.stage?.classList.toggle('desktop-preview', scale < 1);
		const page = this.webview;
		if (!page || this.deviceMode?.active) {
			return;
		}
		if (scale < 1) {
			page.style.width = `${FLOAT_DESKTOP_WIDTH}px`;
			page.style.height = `${Math.ceil(this.stage.clientHeight / scale)}px`;
			page.style.transform = `scale(${scale})`;
		} else if (wasScaled) {
			for (const property of ['width', 'height', 'transform']) {
				page.style.removeProperty(property);
			}
		}
	}

	/** CSS px on screen per page px: responsive mode's fit, or the floating preview's desktop scale. */
	private pageScale(): number {
		return this.deviceMode.active ? this.deviceMode.scale : this.desktopScale;
	}

	async revealAgentInSidebar(): Promise<void> {
		const overlayDraft = this.composer && !this.promptEl.classList.contains('hidden')
			? this.composer.getDisplayText()
			: undefined;
		await this.dock?.revealInAgentsSidebar(overlayDraft);
	}

	focus(): void {
		if (this.selection && !this.promptEl.classList.contains('hidden')) {
			this.composer?.focus();
			return;
		}
		const open = this.openPin();
		if (open) {
			open.card.focus();
			return;
		}
		// The design bar hides the address, and focusing a hidden input drops focus to the body, out of reach of Escape.
		if (this.designMode) {
			this.container.focus();
			return;
		}
		this.urlInput.focus();
		this.urlInput.select();
	}

	override dispose(): void {
		this.disposed = true;
		this.followWake?.();
		this.stopRunningUnder(false);
		for (const under of [...this.underneath]) {
			under.stopRunningUnder(true);
		}
		for (const pin of [...this.pins.values()]) {
			this.disposePin(pin);
		}
		if (this.probeHandle !== undefined && this.container) {
			getWindow(this.container).cancelAnimationFrame(this.probeHandle);
		}
		if (this.relayoutHandle !== undefined) {
			getWindow(this.element).cancelAnimationFrame(this.relayoutHandle);
		}
		this.webviewListeners.clear();
		this.webview?.remove();
		this.webview = undefined;
		this.guestReady = false;
		this.pageFocusHeld = undefined;
		this.pendingUrl = undefined;
		this.element.remove();
		super.dispose();
	}
}

/** One layer per editor part holds its browser views; views are never moved between groups' DOM. */
function browserViewLayer(slot: HTMLElement): HTMLElement {
	const host = slot.closest<HTMLElement>('.part.editor') ?? slot.ownerDocument.body;
	let layer = host.querySelector<HTMLElement>(':scope > .volt-browser-view-layer');
	if (!layer) {
		host.classList.add('volt-browser-view-host');
		layer = append(host, $('.volt-browser-view-layer'));
	}
	return layer;
}

export const IVoltBrowserViews = createDecorator<IVoltBrowserViews>('voltBrowserViews');

/** Keeps each browser tab's view alive from first show until the tab closes. */
export interface IVoltBrowserViews {
	readonly _serviceBrand: undefined;
	viewFor(input: VoltBrowserEditorInput): VoltBrowserView;
	/** Scrolls a shown tab to the element a chip points at, the tab it was picked in first. False when none has it. */
	revealElement(payload: string): Promise<boolean>;
}

class VoltBrowserViews extends Disposable implements IVoltBrowserViews {

	declare readonly _serviceBrand: undefined;

	private readonly views = this._register(new DisposableMap<VoltBrowserEditorInput, VoltBrowserView>());

	constructor(@IInstantiationService private readonly instantiationService: IInstantiationService) {
		super();
	}

	viewFor(input: VoltBrowserEditorInput): VoltBrowserView {
		let view = this.views.get(input);
		if (!view) {
			// Root services: the view outlives the group (and its scoped services) it opened in.
			view = this.instantiationService.createInstance(VoltBrowserView, input);
			this.views.set(input, view);
			BaseEvent.once(input.onWillDispose)(() => this.views.deleteAndDispose(input));
		}
		return view;
	}

	async revealElement(payload: string): Promise<boolean> {
		const shown = [...this.views.values()].filter(view => view.shown);
		shown.sort((a, b) => Number(b.pickedHere(payload)) - Number(a.pickedHere(payload)));
		for (const view of shown) {
			if (await view.revealElement(payload)) {
				return true;
			}
		}
		return false;
	}
}

registerSingleton(IVoltBrowserViews, VoltBrowserViews, InstantiationType.Delayed);

CommandsRegistry.registerCommand(REVEAL_BROWSER_ELEMENT_COMMAND_ID, (accessor, payload: string) => accessor.get(IVoltBrowserViews).revealElement(payload), 'internal');

/** The editor pane for a browser tab: a slot the tab's `VoltBrowserView` is laid over. */
export class VoltBrowserEditor extends EditorPane {

	static readonly ID = VoltBrowserEditorInput.EditorID;

	private slot!: HTMLElement;
	private view: VoltBrowserView | undefined;
	private readonly viewListeners = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IVoltBrowserViews private readonly browserViews: IVoltBrowserViews,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
	) {
		super(VoltBrowserEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.slot = append(parent, $('.volt-browser-slot'));
	}

	override async setInput(input: VoltBrowserEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		const view = this.browserViews.viewFor(input);
		if (view !== this.view) {
			this.releaseView();
			this.view = view;
			this.viewListeners.add(view.onDidFocus(() => this.editorGroupsService.activateGroup(this.group)));
		}
		if (this.isVisible()) {
			view.show(this.slot);
		}
	}

	override clearInput(): void {
		this.releaseView();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (!this.view) {
			return;
		}
		if (visible) {
			this.view.show(this.slot);
		} else {
			this.view.hide(this.slot);
		}
	}

	override layout(_dimension: Dimension): void {
		this.view?.layoutOver(this.slot);
	}

	override focus(): void {
		super.focus();
		this.view?.focus();
	}

	openUrl(value: string): void {
		this.view?.openUrl(value);
	}

	captureSnapshot(): Promise<string | undefined> {
		return this.view?.captureSnapshot() ?? Promise.resolve(undefined);
	}

	private releaseView(): void {
		this.viewListeners.clear();
		this.view?.hide(this.slot);
		this.view = undefined;
	}

	override dispose(): void {
		this.releaseView();
		super.dispose();
	}
}

function cloneBrowserSelection(selection: IBrowserSelection): IBrowserSelection {
	return {
		...selection,
		bounds: { ...selection.bounds },
		attributes: selection.attributes ? { ...selection.attributes } : undefined,
	};
}

function hitToRect(hit: IBrowserHit): { x: number; y: number; w: number; h: number } {
	return { x: hit.x, y: hit.y, w: hit.w, h: hit.h };
}

function normalizeRect(x1: number, y1: number, x2: number, y2: number): { x: number; y: number; w: number; h: number } {
	const x = Math.min(x1, x2);
	const y = Math.min(y1, y2);
	return { x, y, w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

interface IAriaIconSpec {
	size?: number;
	paths?: readonly string[];
	rects?: readonly { x: string; y: string; width: string; height: string; rx?: string }[];
	circles?: readonly { cx: string; cy: string; r: string }[];
	lines?: readonly { x1: string; y1: string; x2: string; y2: string }[];
}

const DESIGN_SELECTOR_PATHS = [
	'm4 9l8-2l5 5l-2 8l-13 2z',
	'M14.5 2L12 7l5 5l5-2.5zM8 13l3 3m-9 6l7.5-7.5',
] as const;

/** Official Aria / Lucide path data. */
const ARIA_ICONS = {
	star: {
		paths: ['M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z'],
	},
	smartphone: {
		rects: [{ x: '6', y: '2', width: '12', height: '20', rx: '2.5' }],
		paths: ['M11 18.5h2'],
	},
	terminal: {
		paths: ['m4 17 6-6-6-6', 'M12 19h8'],
	},
	pictureInPicture: {
		paths: ['M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4'],
		rects: [{ x: '12', y: '13', width: '10', height: '7', rx: '1.5' }],
	},
	search: {
		circles: [{ cx: '11', cy: '11', r: '7.5' }],
		paths: ['m20.5 20.5-4.2-4.2'],
	},
	globe: {
		circles: [{ cx: '12', cy: '12', r: '9.5' }],
		paths: ['M12 2.5a14 14 0 0 0 0 19 14 14 0 0 0 0-19', 'M2.5 12h19'],
	},
	messageSquareText: {
		paths: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M13 8H7', 'M17 12H7'],
	},
	ellipsis: {
		circles: [
			// With the 1.5 stroke these stay 2px dots at 16px, the codicon "..." size.
			{ cx: '12', cy: '12', r: '0.75' },
			{ cx: '19', cy: '12', r: '0.75' },
			{ cx: '5', cy: '12', r: '0.75' },
		],
	},
	x: {
		size: 10,
		paths: ['M18 6 6 18', 'm6 6 12 12'],
	},
} as const satisfies Record<string, IAriaIconSpec>;

function createAriaIcon(spec: IAriaIconSpec, extraClass?: string): HTMLElement {
	const el = extraClass ? $(`span.volt-browser-icon.${extraClass}`) : $('span.volt-browser-icon');
	const size = String(spec.size ?? 16);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', size);
	svg.setAttribute('height', size);
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	// 1.5 in the 24 grid: a codicon's line (1px at 16px) at whatever size the icon is drawn.
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of spec.paths ?? []) {
		const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	for (const item of spec.rects ?? []) {
		const rect = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'rect');
		rect.setAttribute('x', item.x);
		rect.setAttribute('y', item.y);
		rect.setAttribute('width', item.width);
		rect.setAttribute('height', item.height);
		if (item.rx) {
			rect.setAttribute('rx', item.rx);
		}
		svg.appendChild(rect);
	}
	for (const item of spec.circles ?? []) {
		const circle = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'circle');
		circle.setAttribute('cx', item.cx);
		circle.setAttribute('cy', item.cy);
		circle.setAttribute('r', item.r);
		svg.appendChild(circle);
	}
	for (const item of spec.lines ?? []) {
		const line = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'line');
		line.setAttribute('x1', item.x1);
		line.setAttribute('y1', item.y1);
		line.setAttribute('x2', item.x2);
		line.setAttribute('y2', item.y2);
		svg.appendChild(line);
	}
	el.appendChild(svg);
	return el;
}

function createDesignSelectorIcon(): HTMLElement {
	const el = $('span.volt-browser-icon.design-selector');
	const doc = el.ownerDocument;
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('aria-hidden', 'true');
	const group = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
	group.setAttribute('fill', 'none');
	group.setAttribute('stroke', 'currentColor');
	group.setAttribute('stroke-linecap', 'round');
	group.setAttribute('stroke-linejoin', 'round');
	group.setAttribute('stroke-width', '1.5');
	for (const d of DESIGN_SELECTOR_PATHS) {
		const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		group.appendChild(path);
	}
	svg.appendChild(group);
	el.appendChild(svg);
	return el;
}

function createPointerIcon(): HTMLElement {
	const el = $('span.volt-browser-take-control-icon');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '14');
	svg.setAttribute('height', '14');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M3.5 2.5l9 4.2-3.9 1.2-1.3 3.9z');
	path.setAttribute('fill', 'none');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.3');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

function createDotsIcon(): HTMLElement { return createAriaIcon(ARIA_ICONS.ellipsis); }
function createCloseIcon(): HTMLElement { return createAriaIcon(ARIA_ICONS.x, 'close'); }

/** A page's icon, or a globe while it has none (or it fails to load). */
function faviconElement(favicon: string | undefined): HTMLElement {
	if (!favicon) {
		return createAriaIcon(ARIA_ICONS.globe, 'favicon');
	}
	const holder = $('span.volt-browser-icon.favicon');
	const image = append(holder, $('img')) as HTMLImageElement;
	image.alt = '';
	image.referrerPolicy = 'no-referrer';
	image.src = favicon;
	image.addEventListener('error', () => holder.replaceWith(createAriaIcon(ARIA_ICONS.globe, 'favicon')), { once: true });
	return holder;
}
