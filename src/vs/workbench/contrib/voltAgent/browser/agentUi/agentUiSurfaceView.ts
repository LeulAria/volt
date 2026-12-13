/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentUi.css';
import { $, append, disposableWindowInterval, getActiveElement, getWindow, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IUiNode } from '../../../../services/voltRuntime/common/ui/agentUiComponents.js';
import { IUiSurface } from '../../../../services/voltRuntime/common/ui/agentUiState.js';
import { UI_SURFACE_REF_PREFIX } from '../../../../services/voltRuntime/common/ui/agentUiTools.js';
import type { IVisualBlock } from '../blocks/agentBlocks.js';
import type { IVisualHostContext } from '../visuals/agentVisuals.js';
import { UI_INPUT_VIEWS } from './agentUiInputViews.js';
import { IAgentUiChange, IAgentUiService } from './agentUiService.js';
import { IUiNodeView, IUiViewHost, UiViewFactory } from './agentUiViewHost.js';
import { UI_BASIC_VIEWS } from './agentUiViews.js';

/** Every component Volt can draw. A node whose type is not here draws as a placeholder, never as markup. */
const VIEWS: Readonly<Record<string, UiViewFactory>> = { ...UI_BASIC_VIEWS, ...UI_INPUT_VIEWS };

export function uiViewTypes(): readonly string[] {
	return Object.keys(VIEWS);
}

/**
 * One surface on screen: a view per node, kept by id. A change from the service names the nodes
 * it touched, and only those views are updated; children are reconciled by id, so a component
 * that stays keeps its element, its scroll position and its focus.
 */
export class AgentUiSurfaceView extends Disposable implements IUiViewHost {

	readonly element: HTMLElement;
	private readonly views = new Map<string, IUiNodeView>();
	private readonly tickers = new Set<() => void>();
	private readonly ticking = this._register(new DisposableStore());
	private readonly foldedByUser = new Map<string, boolean>();
	private ctx: IVisualHostContext;
	private built = false;

	constructor(
		public readonly chatId: string,
		private readonly surfaceId: string,
		ctx: IVisualHostContext,
		@IInstantiationService public readonly instantiationService: IInstantiationService,
		@IAgentUiService private readonly service: IAgentUiService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.ctx = ctx;
		this.element = $('.volt-ui-surface');
		this.element.setAttribute('role', 'group');
		this._register(service.onDidChange(change => {
			if (change.chatId === chatId && change.surface === surfaceId) {
				this.apply(change);
			}
		}));
		this._register(toDisposable(() => {
			this.dropViews([...this.views.keys()]);
			this.element.remove();
		}));
		this.rebuild();
	}

	setContext(ctx: IVisualHostContext): void {
		this.ctx = ctx;
	}

	//#region IUiViewHost

	context(): IVisualHostContext {
		return this.ctx;
	}

	surface(): IUiSurface {
		return this.service.get(this.chatId, this.surfaceId) ?? MISSING;
	}

	act(nodeId: string, event: string, value?: unknown): string | undefined {
		return this.service.act(this.chatId, this.surfaceId, nodeId, event, value);
	}

	open(target: string): void {
		const value = target.trim();
		if (/^https?:\/\//i.test(value)) {
			if (this.ctx.onOpenUrl) {
				this.ctx.onOpenUrl(value);
			} else {
				void this.openerService.open(URI.parse(value), { openExternal: true });
			}
			return;
		}
		// Only web links and files: an agent cannot make a button run a command or open another scheme.
		const path = value.replace(/^file:\/\//i, '');
		if (!path || (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-zA-Z]:[\\/]/.test(path))) {
			return;
		}
		if (this.ctx.onOpenPath) {
			this.ctx.onOpenPath(path);
		} else {
			void this.openerService.open(URI.file(path));
		}
	}

	copy(text: string): void {
		if (this.ctx.onCopyText) {
			this.ctx.onCopyText(text);
		} else {
			void this.clipboardService.writeText(text);
		}
	}

	onTick(listener: () => void): IDisposable {
		this.tickers.add(listener);
		if (this.tickers.size === 1) {
			this.ticking.add(disposableWindowInterval(getWindow(this.element), () => {
				// Off screen, nothing needs the time.
				if (this.element.isConnected) {
					for (const tick of [...this.tickers]) {
						tick();
					}
				}
			}, 1000));
		}
		return toDisposable(() => {
			this.tickers.delete(listener);
			if (!this.tickers.size) {
				this.ticking.clear();
			}
		});
	}

	folded(nodeId: string): boolean | undefined {
		return this.foldedByUser.get(nodeId);
	}

	setFolded(nodeId: string, folded: boolean): void {
		this.foldedByUser.set(nodeId, folded);
	}

	//#endregion

	//#region Drawing

	private rebuild(): void {
		this.dropViews([...this.views.keys()]);
		this.element.replaceChildren();
		const surface = this.service.get(this.chatId, this.surfaceId);
		this.element.classList.toggle('removed', !!surface?.removed);
		if (!surface) {
			append(this.element, $('.volt-ui-gone')).textContent = localize('voltUi.gone', "This interface is no longer stored.");
			return;
		}
		if (surface.removed) {
			return;
		}
		this.element.setAttribute('aria-label', surface.title);
		const root = this.mount(surface, surface.root, false);
		if (root) {
			this.element.appendChild(root.element);
		}
		this.built = true;
	}

	/** The view of a node and of everything under it, made if it is not there yet. */
	private mount(surface: IUiSurface, id: string, entering: boolean): IUiNodeView | undefined {
		const node = surface.nodes[id];
		if (!node) {
			return undefined;
		}
		let view = this.views.get(id);
		// A node replaced by another kind under the same id gets a new view.
		if (view && view.element.dataset.uiType !== node.type) {
			this.dropViews([id]);
			view = undefined;
		}
		if (!view) {
			view = this.create(node);
			view.element.dataset.uiId = id;
			view.element.dataset.uiType = node.type;
			if (entering) {
				view.element.classList.add('volt-ui-enter');
			}
			this.views.set(id, view);
		}
		this.placeChildren(surface, node, view, entering);
		return view;
	}

	/** A component never takes the surface down with it: one that throws draws as a line saying so. */
	private create(node: IUiNode): IUiNodeView {
		const factory = Object.prototype.hasOwnProperty.call(VIEWS, node.type) ? VIEWS[node.type] : undefined;
		if (factory) {
			try {
				return this.guarded(factory(node, this), node.type);
			} catch (err) {
				this.logService.warn(`[volt ui] ${node.type} "${node.id}" could not be drawn`, err);
			}
		}
		const element = $('.volt-ui-fallback');
		element.textContent = factory
			? localize('voltUi.broken', "This {0} could not be shown.", node.type)
			: localize('voltUi.unknown', "This version of Volt cannot show \"{0}\".", node.type);
		return { element, update: () => { }, dispose: () => element.remove() };
	}

	private guarded(view: IUiNodeView, type: string): IUiNodeView {
		const guard = <A extends unknown[]>(fn: ((...args: A) => void) | undefined) => fn ? (...args: A) => {
			try {
				fn(...args);
			} catch (err) {
				this.logService.warn(`[volt ui] ${type} could not be updated`, err);
				view.element.classList.add('volt-ui-stale');
			}
		} : undefined;
		return {
			element: view.element,
			childHost: view.childHost,
			update: guard(view.update.bind(view))!,
			appended: guard(view.appended?.bind(view)),
			childrenChanged: guard(view.childrenChanged?.bind(view)),
			dispose: () => view.dispose(),
		};
	}

	private placeChildren(surface: IUiSurface, node: IUiNode, view: IUiNodeView, entering: boolean): void {
		const host = view.childHost;
		if (!host) {
			return;
		}
		const wanted: HTMLElement[] = [];
		for (const childId of node.children ?? []) {
			const child = this.mount(surface, childId, entering && !this.views.has(childId));
			if (child) {
				wanted.push(child.element);
			}
		}
		// Elements already in place stay where they are; only what moved or arrived is inserted.
		let at = host.firstElementChild;
		for (const element of wanted) {
			if (at === element) {
				at = at.nextElementSibling;
				continue;
			}
			host.insertBefore(element, at);
		}
		while (at) {
			const next = at.nextElementSibling;
			at.remove();
			at = next;
		}
		view.childrenChanged?.(node);
	}

	private dropViews(ids: readonly string[]): void {
		for (const id of ids) {
			const view = this.views.get(id);
			if (view) {
				this.views.delete(id);
				view.element.remove();
				view.dispose();
			}
		}
	}

	private apply(change: IAgentUiChange): void {
		const surface = this.service.get(this.chatId, this.surfaceId);
		if (change.all || !surface || !this.built) {
			this.rebuild();
			return;
		}
		for (const id of change.nodes) {
			const node = surface.nodes[id];
			const view = this.views.get(id);
			// One whose kind changed is drawn again when its parent's children are placed.
			if (node && view && view.element.dataset.uiType === node.type) {
				view.update(node);
			}
		}
		for (const [id, count] of change.appended) {
			const node = surface.nodes[id];
			const view = this.views.get(id);
			if (node && view) {
				if (view.appended) {
					view.appended(node, count);
				} else {
					view.update(node);
				}
			}
		}
		for (const id of change.structure) {
			const node = surface.nodes[id];
			const view = this.views.get(id);
			if (node && view) {
				this.placeChildren(surface, node, view, true);
			}
		}
		if (change.structure.size) {
			this.dropViews([...this.views.keys()].filter(id => !surface.nodes[id]));
		}
	}

	//#endregion
}

const MISSING: IUiSurface = { id: '', chatId: '', title: '', root: '', nodes: {}, values: {}, events: [], seq: 0, createdAt: 0, updatedAt: 0, removed: true };

//#region In the transcript

const MAX_LIVE_SURFACES = 24;
const liveSurfaces = new Map<string, AgentUiSurfaceView>();

function touch(key: string, view: AgentUiSurfaceView): void {
	liveSurfaces.delete(key);
	liveSurfaces.set(key, view);
	for (const [oldKey, old] of liveSurfaces) {
		if (liveSurfaces.size <= MAX_LIVE_SURFACES) {
			break;
		}
		// One on screen is kept: its row would otherwise lose its listeners.
		if (oldKey !== key && !old.element.isConnected) {
			liveSurfaces.delete(oldKey);
			old.dispose();
		}
	}
}

/**
 * Puts `element` in `slot` without losing what the user is doing in it. The transcript draws its
 * rows again on every change while a reply streams, so a surface is moved many times a second: a
 * field being typed in keeps its focus and caret, a list its scroll position.
 */
function moveInto(slot: HTMLElement, element: HTMLElement): void {
	const mover = slot as HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };
	if (element.isConnected && slot.isConnected && typeof mover.moveBefore === 'function') {
		try {
			mover.moveBefore(element, null);
			return;
		} catch {
			// Not movable in place (another document): append below.
		}
	}
	const active = getActiveElement();
	const focused = isHTMLElement(active) && element.contains(active) ? active : undefined;
	const caret = focused && 'selectionStart' in focused ? [(focused as HTMLInputElement).selectionStart, (focused as HTMLInputElement).selectionEnd] as const : undefined;
	slot.appendChild(element);
	if (focused?.isConnected) {
		focused.focus({ preventScroll: true });
		if (caret && caret[0] !== null) {
			try {
				(focused as HTMLInputElement).setSelectionRange(caret[0], caret[1]);
			} catch {
				// Not a text field.
			}
		}
	}
}

/**
 * A ui_render surface in the reply. The view is built once per surface and moved into each new
 * row the transcript draws; a surface shown again in a later reply moves there, where the
 * conversation now is.
 */
export function renderUiSurface(parent: HTMLElement, block: IVisualBlock, ctx: IVisualHostContext): void {
	const slot = append(parent, $('.volt-agent-block.volt-agent-ui'));
	const chatId = ctx.sessionId;
	const surfaceId = block.ref.startsWith(UI_SURFACE_REF_PREFIX) ? block.ref.slice(UI_SURFACE_REF_PREFIX.length) : '';
	if (!chatId || !surfaceId) {
		return;
	}
	const key = `${chatId}\u0000${surfaceId}`;
	let view = liveSurfaces.get(key);
	if (view) {
		view.setContext(ctx);
	} else {
		view = ctx.instantiationService.createInstance(AgentUiSurfaceView, chatId, surfaceId, ctx);
	}
	touch(key, view);
	moveInto(slot, view.element);
}

/** A surface outside a transcript (the demo page): the caller owns the view. */
export function createUiSurfaceView(instantiationService: IInstantiationService, chatId: string, surfaceId: string, ctx: IVisualHostContext): AgentUiSurfaceView {
	return instantiationService.createInstance(AgentUiSurfaceView, chatId, surfaceId, ctx);
}

//#endregion
