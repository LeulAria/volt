/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a chat opens on a phone (the Explorer and the other views of its files sidebar, its tabs, the
// terminal) is a page over the chat, never a column beside something else. This keeps the order those
// pages opened in (voltMobilePanelStackModel.ts) and puts the workbench back one page at a time: a
// file opened from the Explorer is the next page, Back (the page's own, the system's, Escape) returns
// to the list, and Back from the list returns to the chat.

import { $, addDisposableListener, append, getWindow } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IVoltSurfaceEntry, openVoltSurface } from '../../../../../../base/browser/ui/voltMobile/voltSurfaces.js';
import { isVoltCompact } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { AGENT_TOOLS_VISIBILITY_EVENT } from '../../../../../browser/parts/titlebar/layoutModeStartup.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { AgentFilesSidebar } from '../../workspace/agentFilesSidebar.js';
import { closeAgentFilesSidebar, onDidChangeAgentToolEditors, onDidRequestAgentToolsBack, openAgentToolsPanel, showAgentFilesSidebar, shownAgentToolEditors, toggleAgentToolsPanel } from '../../workspace/agentSurfaceHost.js';
import { VoltMobilePanelPage, VoltMobilePanelStackModel } from './voltMobilePanelStackModel.js';

export class VoltMobilePanels extends Disposable {

	private readonly model = new VoltMobilePanelStackModel();
	/** Each open page's place in the system Back's order. */
	private readonly surfaces = new Map<VoltMobilePanelPage, IVoltSurfaceEntry>();
	/** The terminal's place in that order while it fills the screen, and its Back. */
	private readonly terminal = this._register(new MutableDisposable());
	/** Set while this puts the workbench on a page itself, so what that changes is not read as the user's doing. */
	private applying = false;
	private tabs = shownAgentToolEditors().length;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this._register(AgentFilesSidebar.onDidChange(() => this.onDidChangeFilesSidebar()));
		this._register(onDidChangeAgentToolEditors(() => this.onDidChangeTabs()));
		this._register(onDidRequestAgentToolsBack(() => this.back()));
		this._register(addDisposableListener(layoutService.mainContainer, AGENT_TOOLS_VISIBILITY_EVENT, () => this.onDidChangeToolsVisibility()));
		this._register(layoutService.onDidChangePartVisibility(() => this.syncTerminal()));
		this._register(toDisposable(() => this.forget()));
		// The parts are drawn after this is made: a terminal restored with the window gets its Back then.
		layoutService.whenRestored.then(() => {
			if (this._store.isDisposed) {
				return;
			}
			this.syncTerminal();
			// So does a page that was on screen when the window closed.
			if (isVoltCompact() && this.toolsOpen() && this.model.show(this.filesOpen() ? 'files' : 'tabs')) {
				this.syncSurfaces();
			}
		});
	}

	private toolsOpen(): boolean {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the tools area is the chat view's own element under the workbench; its class is the only sign it shows
		return !!this.layoutService.mainContainer.querySelector(':scope > .volt-agent-tools-area:not(.hidden):not(.floating)');
	}

	private filesOpen(): boolean {
		return AgentFilesSidebar.isOpen(this.storageService);
	}

	/** Back from the page on screen: the page under it, or the chat. */
	private back(): void {
		if (!isVoltCompact()) {
			return;
		}
		this.settle(this.model.back());
	}

	private onDidChangeFilesSidebar(): void {
		if (!isVoltCompact()) {
			this.forget();
			return;
		}
		if (this.applying) {
			return;
		}
		if (this.filesOpen()) {
			this.model.show('files');
			this.syncSurfaces();
			return;
		}
		if (!this.model.has('files')) {
			return;
		}
		// The sidebar's own Back (or a command) closed it: the page under it shows, or the chat. The
		// chat's tabs, if it has any, would show in its place, so they close with it, once whoever
		// closed the sidebar is done (a tab of the navigation closes both itself).
		const next = this.model.leave('files');
		this.syncSurfaces();
		if (next === undefined) {
			queueMicrotask(() => {
				if (!this._store.isDisposed && isVoltCompact() && !this.model.has('files') && !this.filesOpen() && this.toolsOpen()) {
					this.model.clear();
					this.settle(undefined);
				}
			});
		}
	}

	private onDidChangeTabs(): void {
		const before = this.tabs;
		this.tabs = shownAgentToolEditors().length;
		if (!isVoltCompact()) {
			return;
		}
		if (this.tabs > before && this.filesOpen()) {
			// A file opened from the Explorer takes the screen as the next page; the list stays under it.
			// With the list not on screen (kept open from another session), the tab only must not end up behind it.
			if (this.toolsOpen()) {
				this.model.show('files');
				this.model.show('tabs');
				this.syncSurfaces();
			}
			this.apply(() => closeAgentFilesSidebar());
		} else if (this.tabs === 0 && before > 0 && this.model.top === 'tabs') {
			// Its last tab closed: the list it was opened from shows again, or the chat.
			this.settle(this.model.leave('tabs'));
		}
	}

	private onDidChangeToolsVisibility(): void {
		if (!isVoltCompact() || this.applying) {
			return;
		}
		if (!this.toolsOpen()) {
			if (this.model.clear()) {
				this.syncSurfaces();
			}
			return;
		}
		// The tabs came on screen on their own (the title bar's Editor button): a page to go back from.
		if (!this.filesOpen() && this.model.show('tabs')) {
			this.syncSurfaces();
		}
	}

	/** Puts the workbench on `page`; none is the chat. */
	private settle(page: VoltMobilePanelPage | undefined): void {
		this.apply(() => {
			if (page === 'files') {
				showAgentFilesSidebar(AgentFilesSidebar.view(this.storageService));
			} else {
				closeAgentFilesSidebar();
				if (page === 'tabs') {
					if (!this.toolsOpen()) {
						openAgentToolsPanel(false);
					}
				} else if (this.toolsOpen()) {
					toggleAgentToolsPanel();
				}
			}
		});
		this.syncSurfaces();
	}

	private apply(change: () => void): void {
		const applying = this.applying;
		this.applying = true;
		try {
			change();
		} finally {
			this.applying = applying;
		}
	}

	/** One entry in the system Back's order per open page, in the order they opened. */
	private syncSurfaces(): void {
		if (!isVoltCompact()) {
			this.forget();
			return;
		}
		for (const [page, surface] of [...this.surfaces]) {
			if (!this.model.has(page)) {
				this.surfaces.delete(page);
				surface.dispose();
			}
		}
		for (const page of this.model.pages) {
			if (!this.surfaces.has(page)) {
				this.surfaces.set(page, openVoltSurface({ dismiss: () => this.settle(this.model.leave(page)), dismissible: true }));
			}
		}
	}

	/** The window is no phone anymore (or this goes away): the pages are the desktop's panes again. */
	private forget(): void {
		this.model.clear();
		for (const surface of this.surfaces.values()) {
			surface.dispose();
		}
		this.surfaces.clear();
	}

	/**
	 * The terminal fills a phone's screen: Back leads its bar and the system Back closes it, as on
	 * every other page (voltMobileWorkbench.css shows the button on a phone only).
	 */
	private syncTerminal(): void {
		const open = this.layoutService.isRestored() && isVoltCompact() && this.layoutService.isVisible(Parts.PANEL_PART);
		if (!open) {
			this.terminal.clear();
			return;
		}
		if (this.terminal.value) {
			return;
		}
		const part = this.layoutService.getContainer(getWindow(this.layoutService.mainContainer), Parts.PANEL_PART);
		if (!part) {
			return;
		}
		const close = () => {
			if (this.layoutService.isPanelMaximized()) {
				this.layoutService.toggleMaximizedPanel();
			}
			this.layoutService.setPartHidden(true, Parts.PANEL_PART);
		};
		const store = new DisposableStore();
		const back = append(part, $('button.volt-mobile-panel-back.volt-touch-icon')) as HTMLButtonElement;
		back.type = 'button';
		back.setAttribute('aria-label', localize('voltMobile.panelBack', "Back"));
		back.appendChild(renderIcon(Codicon.chevronLeft));
		store.add(toDisposable(() => back.remove()));
		store.add(addDisposableListener(back, 'click', close));
		store.add(openVoltSurface({ dismiss: close, dismissible: true }));
		this.terminal.value = store;
	}
}
