/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// List, then detail, on a phone: a page with a list of its own shows only the list, and what a row
// opens takes the screen as the next page, with the header's Back returning to the list. This ties
// the stack of those pages (settingsPhoneStackModel.ts) to the system Back, Escape
// (voltSurfaces.ts) and the slide each move plays (media/settingsPhone.css).

import './media/settingsPhone.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { IVoltSurfaceEntry, openVoltSurface } from '../../../../base/browser/ui/voltMobile/voltSurfaces.js';
import { getVoltViewport } from '../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ISettingsPhonePage, ISettingsPhoneStackChange, SettingsPhoneStackModel } from './settingsPhoneStackModel.js';

export interface ISettingsPhoneStackPage extends ISettingsPhonePage {
	/**
	 * The page left the screen because the user went back (the header's Back, the system's, Escape) or
	 * returned to a page under it: show what was under it. Not called for `drop`.
	 */
	onLeave(): void;
}

export interface ISettingsPhoneStackOptions {
	/** What a move brought on screen (the list, or the page now on top), to slide it in. */
	surface(change: ISettingsPhoneStackChange): HTMLElement | undefined;
}

/** The section's page, over the list of sections. */
export const SETTINGS_PHONE_SECTION_PAGE = 'section';
/** What a row of the section's own list opened (an extension's settings, a provider, one of Volt's pages). */
export const SETTINGS_PHONE_DETAIL_PAGE = 'detail';
/** What a row of that page opened in turn (a provider's model). */
export const SETTINGS_PHONE_NESTED_PAGE = 'nested';

/** What a page with a list of its own needs from a phone's stack of pages. */
export interface ISettingsPhonePages {
	isOpen(id: string): boolean;
	/** Opens `id` under `title`; `onLeave` shows what was under it. False where there is no phone's page to open it over. */
	open(id: string, title: string, onLeave: () => void): boolean;
	/** Takes `id` (and the pages over it) off without `onLeave`. */
	close(id: string): void;
}

const PUSH_CLASS = 'volt-settings-stack-push';
const POP_CLASS = 'volt-settings-stack-pop';

export class SettingsPhoneStack extends Disposable {

	private readonly model = new SettingsPhoneStackModel<ISettingsPhoneStackPage>();
	/** Each open page's place in the system Back's order. */
	private readonly surfaces = new Map<string, IVoltSurfaceEntry>();
	/** The slide in flight per element, so a second move on it starts clean. */
	private readonly moving = this._register(new DisposableMap<HTMLElement>());

	private readonly _onDidChange = this._register(new Emitter<ISettingsPhoneStackChange>());
	/** A page came on top, left, or changed its title. Fires after the pages that left were told. */
	readonly onDidChange: Event<ISettingsPhoneStackChange> = this._onDidChange.event;

	constructor(private readonly options: ISettingsPhoneStackOptions) {
		super();
		this._register(toDisposable(() => {
			for (const surface of this.surfaces.values()) {
				surface.dispose();
			}
			this.surfaces.clear();
		}));
	}

	get depth(): number {
		return this.model.depth;
	}

	has(id: string): boolean {
		return this.model.has(id);
	}

	/** The header's title: the top page's, or `root` while the list shows. */
	title(root: string): string {
		return this.model.title(root);
	}

	/** What the header's Back returns to; none while the root list shows. */
	backTitle(root: string): string | undefined {
		return this.model.backTitle(root);
	}

	/** Opens a page over what shows now. A page already open comes back on top instead, under its new title. */
	push(page: ISettingsPhoneStackPage): void {
		const change = this.model.push(page);
		if (!this.surfaces.has(page.id)) {
			this.surfaces.set(page.id, openVoltSurface({ dismiss: () => this.leave(page.id), dismissible: true }));
		}
		this.apply(change, false);
	}

	/** The header's Back: the top page leaves. False at the root, where there is nothing to leave. */
	back(): boolean {
		const top = this.model.top;
		if (!top) {
			return false;
		}
		this.leave(top.id);
		return true;
	}

	/** Takes a page (and the pages over it) off without telling them: their owner already shows something else. */
	drop(id: string): void {
		this.apply(this.model.remove(id), true);
	}

	/** Back to the root list without telling the pages (the whole surface went away, or is no phone anymore). */
	reset(): void {
		this.apply(this.model.clear(), true);
	}

	setTitle(id: string, title: string): void {
		if (this.model.setTitle(id, title)) {
			this._onDidChange.fire({ move: 'replace', removed: [], previousDepth: this.model.depth, depth: this.model.depth });
		}
	}

	private leave(id: string): void {
		this.apply(this.model.remove(id), false);
	}

	private apply(change: ISettingsPhoneStackChange<ISettingsPhoneStackPage>, silent: boolean): void {
		if (change.move === 'none') {
			return;
		}
		for (const page of change.removed) {
			this.surfaces.get(page.id)?.dispose();
			this.surfaces.delete(page.id);
		}
		if (!silent) {
			for (const page of change.removed) {
				page.onLeave();
			}
		}
		this._onDidChange.fire(change);
		if (!silent && (change.move === 'push' || change.move === 'pop')) {
			this.slide(change);
		}
	}

	/** The incoming screen slides in: from the trailing edge for a push, from the leading one for a pop. */
	private slide(change: ISettingsPhoneStackChange): void {
		const element = this.options.surface(change);
		if (!element || getVoltViewport()?.state.reducedMotion) {
			return;
		}
		const store = new DisposableStore();
		this.moving.set(element, store);
		element.classList.remove(PUSH_CLASS, POP_CLASS);
		// Reading the box restarts the animation when the same move plays twice in a row.
		void element.offsetWidth;
		element.classList.add(change.move === 'push' ? PUSH_CLASS : POP_CLASS);
		store.add(toDisposable(() => element.classList.remove(PUSH_CLASS, POP_CLASS)));
		const done = (e: AnimationEvent) => {
			if (e.target === element) {
				this.moving.deleteAndDispose(element);
			}
		};
		store.add(addDisposableListener(element, 'animationend', done));
		store.add(addDisposableListener(element, 'animationcancel', done));
	}
}
