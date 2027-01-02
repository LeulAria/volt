/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's bottom navigation: a bar across the bottom edge with a tab per destination (Home, Threads,
// Pull Requests, Automations, Settings), an icon over its name. Features add destinations through
// `VoltMobileDestinations.register`; each says how to open itself and when it is the one on screen,
// so the bar never needs to know about a feature to show it. A chat is not a tab: it takes the whole
// screen, the bar leaves, and the chat's Back button (voltMobileChatChrome.ts) returns to the tab it
// was opened from.

import { $, addDisposableListener, append, getWindow } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { attachVoltRipple, voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { VoltFormFactor, VoltViewport } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkbenchLayoutService } from '../../../../../services/layout/browser/layoutService.js';
import { mobileNavMetrics, mobileNavState } from './voltMobileNavigationModel.js';

/** Shows the chat's editor on a phone: its open tabs, or the Explorer when it has none (the title bar's Editor button). */
export const SHOW_MOBILE_EDITOR_COMMAND_ID = 'volt.mobile.showEditor';
/** Opens the terminal over the whole phone screen, or closes it when it is open (More, the title bar's "…"). */
export const TOGGLE_MOBILE_TERMINAL_COMMAND_ID = 'volt.mobile.toggleTerminal';
/** Takes Settings, sheets and pages off a phone's screen, as a tab of the bar does; resolves once Settings has closed. */
export const CLEAR_MOBILE_SCREEN_COMMAND_ID = 'volt.mobile.clearScreen';
/** Brings the last chat back on a phone's screen, clear of pages and sheets; a new chat when there is none. */
export const SHOW_MOBILE_CHAT_COMMAND_ID = 'volt.mobile.showChat';
/** Leaves the chat on a phone's screen for the tab it was opened from (the title bar's Back, a swipe from the left edge). */
export const MOBILE_CHAT_BACK_COMMAND_ID = 'volt.mobile.chatBack';

/** On the workbench while a chat has a phone's whole screen: the bar is gone and the title bar leads with Back. */
export const VOLT_MOBILE_CHAT_SCREEN_CLASS = 'volt-mobile-chat-screen';

/**
 * What a chat has of a phone's screen: all of it (`alone`: its transcript or a new chat, nothing over
 * it), or it is the page `under` its own terminal or tools. Undefined while no chat is the page on screen.
 */
export type VoltMobileChatScreen = 'alone' | 'under' | undefined;

/** An outline icon on a 24px grid: each shape is an SVG element name and its attributes (Lucide's paths). */
export type VoltMobileStrokeIcon = readonly (readonly [tag: 'path' | 'rect' | 'circle', attributes: Readonly<Record<string, string>>])[];

export interface IVoltMobileDestination {
	readonly id: string;
	readonly label: string;
	/** The name under the icon where `label` is too long for a fifth of a phone ("PRs"); `label` is still what is read out. */
	readonly shortLabel?: string;
	/** Drawn with a 1.5px stroke; `icon` where there is none. */
	readonly strokeIcon?: VoltMobileStrokeIcon;
	readonly icon: ThemeIcon;
	/** Left to right. */
	readonly order: number;
	/** Listed only while this holds. */
	readonly when?: ContextKeyExpression;
	/** How many things wait there: a count on the icon, none for 0. */
	badge?(accessor: ServicesAccessor): number;
	/** An action in the bar rather than a place (New Chat): always bright, never the active tab. */
	readonly primary?: boolean;
	/** Brings the destination on screen. */
	open(accessor: ServicesAccessor): void | Promise<void>;
	/** Whether the workbench shows this destination now; the first active one in order is highlighted. */
	isActive(accessor: ServicesAccessor): boolean;
	/**
	 * While active: whether its own first page is on screen, not a page opened past it or from it (an
	 * automation, Usage lit by Settings). That page's title bar has the destination's name and no Back
	 * (voltMobilePageHeader.ts). Without it, being active is being on that first page.
	 */
	isRoot?(accessor: ServicesAccessor): boolean;
}

class VoltMobileDestinationRegistry {

	private readonly destinations = new Map<string, IVoltMobileDestination>();
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private readonly _onDidChangeActive = new Emitter<void>();
	/** A destination's surface opened or closed in a way the bar cannot observe (a page of its own). */
	readonly onDidChangeActive: Event<void> = this._onDidChangeActive.event;
	private readChatScreen: ((accessor: ServicesAccessor) => VoltMobileChatScreen) | undefined;
	private last: string | undefined;
	private tabs: readonly string[] = [];
	private current: string | undefined;
	private opener: ((id: string) => Promise<void>) | undefined;

	register(destination: IVoltMobileDestination): IDisposable {
		this.destinations.set(destination.id, destination);
		this._onDidChange.fire();
		return toDisposable(() => {
			if (this.destinations.get(destination.id) === destination) {
				this.destinations.delete(destination.id);
				this._onDidChange.fire();
			}
		});
	}

	getAll(): IVoltMobileDestination[] {
		return [...this.destinations.values()].sort((a, b) => a.order - b.order);
	}

	/** Asks the bar to read which destination is active again. */
	notifyActiveChanged(): void {
		this._onDidChangeActive.fire();
	}

	/** Says what a chat has of the screen. The bar leaves while one has it all. */
	setChatScreen(read: (accessor: ServicesAccessor) => VoltMobileChatScreen): IDisposable {
		this.readChatScreen = read;
		this._onDidChangeActive.fire();
		return toDisposable(() => {
			if (this.readChatScreen === read) {
				this.readChatScreen = undefined;
				this._onDidChangeActive.fire();
			}
		});
	}

	chatScreen(accessor: ServicesAccessor): VoltMobileChatScreen {
		try {
			return this.readChatScreen?.(accessor);
		} catch {
			return undefined;
		}
	}

	/** The tab a chat was opened from: where its Back button leads. */
	get lastActive(): string | undefined {
		return this.last;
	}

	/** A tab was tapped, or is the one on screen with no chat under it. */
	noteActive(id: string): void {
		this.last = id;
	}

	/** The bar's places, left to right (no action like New Chat), and the one lit now. Set by the bar. */
	setTabs(ids: readonly string[], active: string | undefined): void {
		this.tabs = ids;
		this.current = active;
	}

	/** The bar's places, left to right. */
	get tabIds(): readonly string[] {
		return this.tabs;
	}

	/** The place the bar lights now, if any. */
	get activeTab(): string | undefined {
		return this.current;
	}

	/** How the bar opens a place (voltMobileNavigation's open), for what opens one without a tap: a swipe. */
	setOpener(open: (id: string) => Promise<void>): IDisposable {
		this.opener = open;
		return toDisposable(() => {
			if (this.opener === open) {
				this.opener = undefined;
			}
		});
	}

	/** Opens a place the way a tap on its tab does: lit at once, the tick, then its page. */
	open(id: string): Promise<void> {
		return this.opener?.(id) ?? Promise.resolve();
	}
}

export const VoltMobileDestinations = new VoltMobileDestinationRegistry();

/**
 * A tap's ripple: a circle on the tab's own centre, over its icon and its name, 72px across. It is
 * taller than the bar's 56px, so it spreads past the bar's edges over the page above as a whole
 * circle (the bar paints over that page, voltMobileWorkbench.css). It spreads and fades; no pill
 * stays behind a tab.
 */
const TAB_RIPPLE_SIZE = 72;

/**
 * The bar: the window's own background across the bottom edge, under a hairline, down to the screen's
 * end (it paints the home indicator's strip). Every place is an icon over its name; the one on screen
 * is bright and its name bold, the others dimmed. A tap shows a round ripple over the tab and moves
 * nothing. The workbench leaves the bar's strip free (voltViewport.ts
 * `setBottomBar`), so no page ends up under it. It is gone while a chat has the screen or the keyboard is up.
 */
export class VoltMobileNavigationBar extends Disposable {

	private readonly element: HTMLElement;
	private readonly rendered = this._register(new DisposableStore());
	private readonly buttons = new Map<string, HTMLButtonElement>();
	private readonly badges = new Map<string, HTMLElement>();
	private readonly counts = new Map<string, number>();
	private shown: IVoltMobileDestination[] = [];
	private active: string | undefined;
	/** A tap shows its destination as active at once; reads wait until its open has run. */
	private pending: string | undefined;
	/** A chat has the screen to itself. */
	private chatScreen = false;
	/** The workbench has its first screen up. Until then the bar waits: most starts land in a chat, which has none. */
	private restored: boolean;
	private frame: number | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly viewport: VoltViewport,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILogService private readonly logService: ILogService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
	) {
		super();
		this.element = append(root, $('nav.volt-mobile-nav'));
		this.element.setAttribute('aria-label', localize('voltMobile.nav', "Primary Navigation"));
		this._register(toDisposable(() => {
			this.element.remove();
			this.root.classList.remove(VOLT_MOBILE_CHAT_SCREEN_CLASS);
		}));
		this.restored = layoutService.isRestored();
		if (!this.restored) {
			layoutService.whenRestored.then(() => {
				this.restored = true;
				if (!this._store.isDisposed) {
					this.updateActive();
				}
			});
		}

		this._register(VoltMobileDestinations.onDidChange(() => this.render()));
		this._register(VoltMobileDestinations.onDidChangeActive(() => this.scheduleActive()));
		this._register(VoltMobileDestinations.setOpener(id => {
			const destination = this.shown.find(d => d.id === id && !d.primary);
			return destination ? this.open(destination) : Promise.resolve();
		}));
		this._register(contextKeyService.onDidChangeContext(e => {
			const keys = new Set<string>();
			for (const destination of VoltMobileDestinations.getAll()) {
				for (const key of destination.when?.keys() ?? []) {
					keys.add(key);
				}
			}
			if (keys.size && e.affectsSome(keys)) {
				this.render();
			}
		}));
		this._register(viewport.onDidChange(() => this.syncHeight()));
		// Drawers, pages, panels and layouts all show as classes on the workbench.
		const observer = new MutationObserver(() => this.scheduleActive());
		observer.observe(root, { attributes: true, attributeFilter: ['class'] });
		this._register(toDisposable(() => observer.disconnect()));
		this._register(toDisposable(() => {
			if (this.frame !== undefined) {
				getWindow(root).cancelAnimationFrame(this.frame);
			}
		}));

		this.render();
	}

	/** Reads which destination is on screen again on the next frame. */
	scheduleActive(): void {
		if (this.frame === undefined) {
			this.frame = getWindow(this.root).requestAnimationFrame(() => {
				this.frame = undefined;
				this.updateActive();
			});
		}
	}

	private render(): void {
		this.rendered.clear();
		this.buttons.clear();
		this.badges.clear();
		this.element.replaceChildren();
		this.shown = VoltMobileDestinations.getAll().filter(d => !d.when || this.contextKeyService.contextMatchesRules(d.when));
		for (const destination of this.shown) {
			// Its own ripple (below), not the workbench's shared one.
			const button = append(this.element, $('button.volt-mobile-nav-item.volt-no-ripple')) as HTMLButtonElement;
			button.type = 'button';
			button.dataset.destination = destination.id;
			button.classList.toggle('primary', !!destination.primary);
			button.setAttribute('aria-label', destination.label);
			const indicator = append(button, $('span.volt-mobile-nav-indicator'));
			indicator.appendChild(destination.strokeIcon ? renderStrokeIcon(button.ownerDocument, destination.strokeIcon) : renderIcon(destination.icon));
			if (destination.badge) {
				const badge = append(indicator, $('span.volt-mobile-nav-badge'));
				badge.hidden = true;
				this.badges.set(destination.id, badge);
			}
			// The button's own label reads the place out (with its count); this is the same name for the eye.
			const label = append(button, $('span.volt-mobile-nav-label'));
			label.textContent = destination.shortLabel ?? destination.label;
			label.setAttribute('aria-hidden', 'true');
			// The whole tab takes the press and shows it: a circle on the tab's centre, under its icon and name.
			this.rendered.add(attachVoltRipple(button, {
				size: TAB_RIPPLE_SIZE,
				reducedMotion: () => this.viewport.state.reducedMotion,
				// A phone-sized window on a desktop: the bar only shows there.
				acceptMouse: () => true,
			}));
			this.rendered.add(addDisposableListener(button, 'click', () => this.open(destination)));
			this.buttons.set(destination.id, button);
		}
		this.updateActive();
	}

	private async open(destination: IVoltMobileDestination): Promise<void> {
		voltHaptic('tick');
		// An action (New Chat) lights nothing: the place it opens lights its own tab once it is up.
		if (!destination.primary) {
			this.pending = destination.id;
			VoltMobileDestinations.noteActive(destination.id);
			this.draw();
		}
		try {
			await this.instantiationService.invokeFunction(accessor => destination.open(accessor));
		} catch (error) {
			this.logService.error(`[volt mobile] opening ${destination.id} failed`, error);
		} finally {
			if (this.pending === destination.id) {
				this.pending = undefined;
			}
			this.scheduleActive();
		}
	}

	private updateActive(): void {
		for (const destination of this.shown) {
			if (destination.badge) {
				this.counts.set(destination.id, this.instantiationService.invokeFunction(accessor => destination.badge!(accessor)));
			}
		}
		if (!this.pending) {
			this.active = this.instantiationService.invokeFunction(accessor => this.shown.find(d => {
				if (d.primary) {
					return false;
				}
				try {
					return d.isActive(accessor);
				} catch {
					return false;
				}
			}))?.id;
		}
		const chat = this.instantiationService.invokeFunction(accessor => VoltMobileDestinations.chatScreen(accessor));
		// Where a chat opened from here goes back to. Not a tab lit only by what lies over a chat (its
		// terminal lights Settings): closing that must not change where the chat's Back leads.
		if (this.active && !this.pending && !chat) {
			VoltMobileDestinations.noteActive(this.active);
		}
		this.chatScreen = chat === 'alone';
		this.draw();
		this.syncHeight();
	}

	/** Puts the bar's state (voltMobileNavigationModel.ts `mobileNavState`) on its buttons. */
	private draw(): void {
		VoltMobileDestinations.setTabs(this.shown.filter(d => !d.primary).map(d => d.id), this.pending ?? this.active);
		const states = mobileNavState(this.shown.map(d => ({ id: d.id, label: d.label, primary: d.primary, badge: this.counts.get(d.id) })), this.active, this.pending);
		for (const state of states) {
			const button = this.buttons.get(state.id);
			if (!button) {
				continue;
			}
			button.setAttribute('aria-label', state.ariaLabel);
			if (button.classList.contains('active') !== state.active) {
				button.classList.toggle('active', state.active);
				if (state.active) {
					button.setAttribute('aria-current', 'page');
				} else {
					button.removeAttribute('aria-current');
				}
			}
			const badge = this.badges.get(state.id);
			if (badge) {
				badge.hidden = !state.badge;
				badge.textContent = state.badge ?? '';
			}
		}
	}

	/** Shows or hides the bar and tells the workbench how much of its bottom edge the bar takes. */
	private syncHeight(): void {
		const s = this.viewport.state;
		const phone = s.formFactor === VoltFormFactor.Phone;
		// A chat has the screen down to its composer: no bar under it, and Back in its title bar instead.
		const chat = phone && this.chatScreen;
		this.root.classList.toggle(VOLT_MOBILE_CHAT_SCREEN_CLASS, chat);
		const visible = phone && this.restored && !chat && !s.keyboardOpen && this.shown.length > 0;
		this.element.classList.toggle('hidden', !visible);
		const metrics = mobileNavMetrics(s.landscape, s.safe.bottom);
		this.element.style.height = `${metrics.total}px`;
		this.element.style.paddingBottom = `${metrics.safe}px`;
		this.viewport.setBottomBar(visible ? metrics.total : 0);
	}
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A stroke icon as an SVG on the 24px grid; its stroke is the class's (the bar's icons by default). */
export function renderStrokeIcon(doc: Document, shapes: VoltMobileStrokeIcon, className = 'volt-mobile-nav-icon'): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.classList.add(className);
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('aria-hidden', 'true');
	for (const [tag, attributes] of shapes) {
		const shape = doc.createElementNS(SVG_NS, tag);
		for (const [name, value] of Object.entries(attributes)) {
			shape.setAttribute(name, value);
		}
		svg.appendChild(shape);
	}
	return svg;
}
