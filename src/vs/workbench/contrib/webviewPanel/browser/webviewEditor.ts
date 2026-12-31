/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import * as nls from '../../../../nls.js';
import { IContextKeyService, IScopedContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext, IEditorPaneSelection } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IOverlayWebview } from '../../webview/browser/webview.js';
import { WebviewWindowDragMonitor } from '../../webview/browser/webviewWindowDragMonitor.js';
import { WebviewInput } from './webviewEditorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { Part } from '../../../browser/part.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { isHTMLElement } from '../../../../base/browser/dom.js';

/**
 * Tracks the id of the actively focused webview.
 */
export const CONTEXT_ACTIVE_WEBVIEW_PANEL_ID = new RawContextKey<string>('activeWebviewPanelId', '', {
	type: 'string',
	description: nls.localize('context.activeWebviewId', "The viewType of the currently active webview panel."),
});

export class WebviewEditor extends EditorPane {

	public static readonly ID = 'WebviewEditor';

	private _element?: HTMLElement;
	private _visible = false;
	private _isDisposed = false;
	private _clippingContainer?: HTMLElement;

	private readonly _webviewVisibleDisposables = this._register(new DisposableStore());
	private readonly _onFocusWindowHandler = this._register(new MutableDisposable());

	private readonly _onDidFocusWebview = this._register(new Emitter<void>());
	public override get onDidFocus(): Event<any> { return this._onDidFocusWebview.event; }

	private readonly _scopedContextKeyService = this._register(new MutableDisposable<IScopedContextKeyService>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly _editorService: IEditorService,
		@IWorkbenchLayoutService private readonly _workbenchLayoutService: IWorkbenchLayoutService,
		@IHostService private readonly _hostService: IHostService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
	) {
		super(WebviewEditor.ID, group, telemetryService, themeService, storageService);
	}

	private get webview(): IOverlayWebview | undefined {
		return this.input instanceof WebviewInput ? this.input.webview : undefined;
	}

	override get scopedContextKeyService(): IContextKeyService | undefined {
		return this._scopedContextKeyService.value;
	}

	getSelection(): IEditorPaneSelection | undefined {
		return this.input instanceof WebviewInput ? this.input.getSelection() : undefined;
	}

	protected createEditor(parent: HTMLElement): void {
		const element = document.createElement('div');
		this._element = element;
		this._element.id = `webview-editor-element-${generateUuid()}`;
		parent.appendChild(element);

		this._scopedContextKeyService.value = this._register(this._contextKeyService.createScoped(element));
	}

	public override dispose(): void {
		this._isDisposed = true;

		this._element?.remove();
		this._element = undefined;

		super.dispose();
	}

	public override layout(dimension: DOM.Dimension): void {
		this.setEditorVisible(dimension.width > 0 && dimension.height > 0);
		if (this.webview && this._visible) {
			this.setWebviewAnchorElement(this.webview);
		}
	}

	public override focus(): void {
		super.focus();
		if (!this._onFocusWindowHandler.value && !isWeb) {
			// Make sure we restore focus when switching back to a VS Code window
			this._onFocusWindowHandler.value = this._hostService.onDidChangeFocus(focused => {
				if (focused && this._editorService.activeEditorPane === this && this._workbenchLayoutService.hasFocus(Parts.EDITOR_PART)) {
					this.focus();
				}
			});
		}
		this.webview?.focus();
	}

	protected override setEditorVisible(visible: boolean): void {
		if (visible === this._visible) {
			return;
		}

		this._visible = visible;
		if (this.input instanceof WebviewInput && this.webview) {
			if (visible) {
				if (this.input.group === this.group.id) {
					this.claimWebview(this.input);
				}
			} else {
				this.webview.release(this);
			}
		}
		super.setEditorVisible(visible);
	}

	public override clearInput() {
		if (this.webview) {
			this.webview.release(this);
			this._webviewVisibleDisposables.clear();
		}

		super.clearInput();
	}

	public override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		if (this.input && input.matches(this.input)) {
			await this.applyNavigationOptions(options, token);
			return;
		}

		const alreadyOwnsWebview = input instanceof WebviewInput && input.webview === this.webview;
		if (this.webview && !alreadyOwnsWebview) {
			this.webview.release(this);
		}

		await super.setInput(input, options, context, token);
		await input.resolve();

		if (token.isCancellationRequested || this._isDisposed) {
			return;
		}

		if (input instanceof WebviewInput) {
			input.updateGroup(this.group.id);

			if (!alreadyOwnsWebview) {
				this.claimWebview(input);
			}
		}
		await this.applyNavigationOptions(options, token);
	}

	public override setOptions(options: IEditorOptions | undefined): void {
		super.setOptions(options);
		void this.applyNavigationOptions(options, CancellationToken.None);
	}

	private async applyNavigationOptions(options: IEditorOptions | undefined, token: CancellationToken): Promise<void> {
		if (options && this.input instanceof WebviewInput) {
			await this.input.applyOptions(options, token);
		}
	}

	private claimWebview(input: WebviewInput): void {
		input.claim(this, this.window, this.scopedContextKeyService);

		if (this._element) {
			this._element.setAttribute('aria-flowto', input.webview.container.id);
			DOM.setParentFlowTo(input.webview.container, this._element);
		}

		// Check if this editor is inside a modal editor
		const modalEditorContainer = this._editorGroupsService.activeModalEditorPart?.modalElement;
		const isModal = isHTMLElement(modalEditorContainer) && this._element && modalEditorContainer.contains(this._element);
		const editorPart = this._editorGroupsService.getPart(this.group);
		this._clippingContainer = isModal ? undefined : (editorPart instanceof Part ? editorPart.getContainer() : undefined) ?? this._workbenchLayoutService.getContainer(this.window, Parts.EDITOR_PART);

		this._webviewVisibleDisposables.clear();

		// Webviews are not part of the normal editor dom, so we have to register our own drag and drop handler on them.
		this._webviewVisibleDisposables.add(this._editorGroupsService.createEditorDropTarget(input.webview.container, {
			containsGroup: (group) => this.group.id === group.id
		}));

		this._webviewVisibleDisposables.add(new WebviewWindowDragMonitor(this.window, () => this.webview));

		this.setWebviewAnchorElement(input.webview);
		this._webviewVisibleDisposables.add(this.trackFocus(input.webview));
		this._webviewVisibleDisposables.add(this.followHostVisibility(input));
	}

	/**
	 * Volt: an editor part hidden with CSS (the agent window's tools when their panel closes) fires no
	 * visibility change, and the webview lives outside it, so it would stay painted over the chat.
	 * The webview follows the editor's own box instead: gone while it has none, laid out again after.
	 */
	private followHostVisibility(input: WebviewInput): IDisposable {
		const element = this._element;
		if (!element) {
			return { dispose: () => { } };
		}
		const container = input.webview.container;
		const observer = new ResizeObserver(() => {
			if (this.input !== input || !this._visible) {
				return;
			}
			const shown = element.getClientRects().length > 0;
			container.style.display = shown ? '' : 'none';
			if (shown) {
				this.setWebviewAnchorElement(input.webview);
			}
		});
		observer.observe(element);
		return {
			dispose: () => {
				observer.disconnect();
				container.style.removeProperty('display');
			}
		};
	}

	private setWebviewAnchorElement(webview: IOverlayWebview) {
		if (!this._element?.isConnected || (this.input instanceof WebviewInput && this.input.group !== this.group.id)) {
			return;
		}

		// Volt: clip to the editor part hosting this group, which is not always the main one (the agent window's tools).
		// A modal editor (no clipping container) is stacked by VS Code itself.
		const hostPart = this._clippingContainer ? this._element.closest<HTMLElement>('.part.editor') : null;
		webview.setAnchorElement(this._element.parentElement!, hostPart ?? this._clippingContainer);

		// The clipped overlay root is the stacking context, so it takes the z-index, not the webview's container in it.
		const overlayRoot = webview.container.parentElement;
		const zIndex = hostPart ? zIndexAboveFixedLayer(hostPart, overlayRoot?.parentElement ?? null) : '';
		if (overlayRoot) {
			overlayRoot.style.zIndex = zIndex;
		}
		const style = webview.container.style;
		// Over the transparent agent window: a solid, contained layer of its own (the volt-transparent-window rules).
		style.background = zIndex ? 'var(--vscode-editor-background)' : '';
		style.isolation = zIndex ? 'isolate' : '';
		style.contain = zIndex ? 'paint' : '';
	}

	private trackFocus(webview: IOverlayWebview): IDisposable {
		const store = new DisposableStore();

		// Track focus in webview content
		const webviewContentFocusTracker = DOM.trackFocus(webview.container);
		store.add(webviewContentFocusTracker);
		store.add(webviewContentFocusTracker.onDidFocus(() => this._onDidFocusWebview.fire()));

		// Track focus in webview element
		store.add(webview.onDidFocus(() => this._onDidFocusWebview.fire()));

		return store;
	}
}

/**
 * Volt: an editor part laid over the workbench in a fixed, stacked layer (the agent window's tools,
 * `.volt-agent-tools-area`) paints its solid fill above the webview, which sits in the workbench
 * container, so the webview showed as an empty panel. Returns a z-index just above the outermost
 * such layer, or '' when the part is in the normal grid.
 */
function zIndexAboveFixedLayer(part: HTMLElement, overlayParent: HTMLElement | null): string {
	let zIndex: number | undefined;
	for (let node: HTMLElement | null = part; node && node !== overlayParent; node = node.parentElement) {
		const style = DOM.getWindow(node).getComputedStyle(node);
		if (style.position === 'fixed' && style.zIndex !== 'auto') {
			zIndex = Number(style.zIndex);
		}
	}
	return zIndex === undefined || isNaN(zIndex) ? '' : String(zIndex + 1);
}
