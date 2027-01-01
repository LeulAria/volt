/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's bottom navigation: a row of destinations (Inbox, Chats, Pull Requests, Automations, Settings)
// under the workbench, above the home indicator. Features add destinations through
// `VoltMobileDestinations.register`; each says how to open itself and when it is the one on screen,
// so the bar never needs to know about a feature to show it.

import { $, addDisposableListener, append, getWindow } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { VoltFormFactor, VoltViewport } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ContextKeyExpression, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';

/** Shows the chat's editor on a phone: its open tabs, or the Explorer when it has none (the title bar's Editor button). */
export const SHOW_MOBILE_EDITOR_COMMAND_ID = 'volt.mobile.showEditor';
/** Opens the terminal over the whole phone screen, or closes it when it is open (More, the title bar's "…"). */
export const TOGGLE_MOBILE_TERMINAL_COMMAND_ID = 'volt.mobile.toggleTerminal';
/** Takes Settings, sheets and pages off a phone's screen, as a tab of the bar does; resolves once Settings has closed. */
export const CLEAR_MOBILE_SCREEN_COMMAND_ID = 'volt.mobile.clearScreen';

/** An outline icon on a 24px grid: each shape is an SVG element name and its attributes (Lucide's paths). */
export type VoltMobileStrokeIcon = readonly (readonly [tag: 'path' | 'rect' | 'circle', attributes: Readonly<Record<string, string>>])[];

export interface IVoltMobileDestination {
	readonly id: string;
	readonly label: string;
	/** Drawn with a 1px stroke; `icon` where there is none. */
	readonly strokeIcon?: VoltMobileStrokeIcon;
	readonly icon: ThemeIcon;
	/** Left to right. */
	readonly order: number;
	/** Listed only while this holds. */
	readonly when?: ContextKeyExpression;
	/** How many things wait there: a count on the icon, none for 0. */
	badge?(accessor: ServicesAccessor): number;
	/** An action in the bar's middle rather than a place (New Chat): always bright, never the active tab. */
	readonly primary?: boolean;
	/** Brings the destination on screen. */
	open(accessor: ServicesAccessor): void | Promise<void>;
	/** Whether the workbench shows this destination now; the first active one in order is highlighted. */
	isActive(accessor: ServicesAccessor): boolean;
}

class VoltMobileDestinationRegistry {

	private readonly destinations = new Map<string, IVoltMobileDestination>();
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private readonly _onDidChangeActive = new Emitter<void>();
	/** A destination's surface opened or closed in a way the bar cannot observe (a page of its own). */
	readonly onDidChangeActive: Event<void> = this._onDidChangeActive.event;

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
}

export const VoltMobileDestinations = new VoltMobileDestinationRegistry();

/** The bar's height, safe area excluded: icons only, a little lower on a phone on its side. */
const BAR_HEIGHT = 48;
const BAR_HEIGHT_LANDSCAPE = 44;

export class VoltMobileNavigationBar extends Disposable {

	private readonly element: HTMLElement;
	private readonly rendered = this._register(new DisposableStore());
	private readonly buttons = new Map<string, HTMLButtonElement>();
	private readonly badges = new Map<string, HTMLElement>();
	private shown: IVoltMobileDestination[] = [];
	private active: string | undefined;
	/** A tap shows its destination as active at once; reads wait until its open has run. */
	private pending: string | undefined;
	private frame: number | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly viewport: VoltViewport,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.element = append(root, $('nav.volt-mobile-nav'));
		this.element.setAttribute('aria-label', localize('voltMobile.nav', "Primary Navigation"));
		this._register(toDisposable(() => this.element.remove()));

		this._register(VoltMobileDestinations.onDidChange(() => this.render()));
		this._register(VoltMobileDestinations.onDidChangeActive(() => this.scheduleActive()));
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
		this.syncHeight();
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
			const button = append(this.element, $('button.volt-mobile-nav-item')) as HTMLButtonElement;
			button.type = 'button';
			button.dataset.destination = destination.id;
			button.classList.toggle('primary', !!destination.primary);
			button.setAttribute('aria-label', destination.label);
			// The ripple swells from the icon, round and wider than it (YouTube's bottom bar).
			const indicator = append(button, $('span.volt-mobile-nav-indicator.volt-ripple-host.volt-ripple-round'));
			indicator.dataset.rippleSize = destination.primary ? '48' : '56';
			indicator.appendChild(destination.strokeIcon ? renderStrokeIcon(button.ownerDocument, destination.strokeIcon) : renderIcon(destination.icon));
			if (destination.badge) {
				const badge = append(indicator, $('span.volt-mobile-nav-badge'));
				badge.hidden = true;
				this.badges.set(destination.id, badge);
			}
			// Icons only: the tab on screen is the bright one; the name is the button's label for screen readers.
			this.rendered.add(addDisposableListener(button, 'click', () => this.open(destination)));
			this.buttons.set(destination.id, button);
		}
		this.element.style.setProperty('--volt-mobile-nav-count', String(this.shown.length));
		this.updateActive();
	}

	private async open(destination: IVoltMobileDestination): Promise<void> {
		voltHaptic('tick');
		// An action (New Chat) lights nothing: the place it opens lights its own tab once it is up.
		if (!destination.primary) {
			this.pending = destination.id;
			this.setActive(destination.id);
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
		this.updateBadges();
		if (this.pending) {
			return;
		}
		const active = this.instantiationService.invokeFunction(accessor => this.shown.find(d => {
			if (d.primary) {
				return false;
			}
			try {
				return d.isActive(accessor);
			} catch {
				return false;
			}
		}));
		this.setActive(active?.id);
	}

	private updateBadges(): void {
		for (const destination of this.shown) {
			const badge = this.badges.get(destination.id);
			if (!badge || !destination.badge) {
				continue;
			}
			const count = this.instantiationService.invokeFunction(accessor => destination.badge!(accessor));
			badge.hidden = count <= 0;
			badge.textContent = count > 99 ? '99+' : String(count);
			this.buttons.get(destination.id)?.setAttribute('aria-label', count > 0 ? localize('voltMobile.nav.withCount', "{0}, {1} waiting on you", destination.label, count) : destination.label);
		}
	}

	private setActive(id: string | undefined): void {
		if (id === this.active) {
			return;
		}
		this.active = id;
		for (const [key, button] of this.buttons) {
			const on = key === id;
			button.classList.toggle('active', on);
			if (on) {
				button.setAttribute('aria-current', 'page');
			} else {
				button.removeAttribute('aria-current');
			}
		}
	}

	private syncHeight(): void {
		const s = this.viewport.state;
		const visible = s.formFactor === VoltFormFactor.Phone && !s.keyboardOpen && this.shown.length > 0;
		this.element.classList.toggle('hidden', !visible);
		const bar = s.landscape ? BAR_HEIGHT_LANDSCAPE : BAR_HEIGHT;
		this.root.style.setProperty('--volt-mobile-nav-height', `${bar}px`);
		this.viewport.setBottomBar(visible ? bar + s.safe.bottom : 0);
	}
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function renderStrokeIcon(doc: Document, shapes: VoltMobileStrokeIcon): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.classList.add('volt-mobile-nav-icon');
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
