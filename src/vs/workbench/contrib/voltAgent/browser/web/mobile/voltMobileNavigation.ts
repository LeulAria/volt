/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's bottom navigation: a floating pill of destinations (Inbox, Chats, Pull Requests,
// Automations, Settings) under the workbench, above the home indicator. Features add destinations through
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
import { mobileNavMetrics, mobileNavState } from './voltMobileNavigationModel.js';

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

/** A label the bar could not measure yet (it was not on screen) opens this wide at most. */
const LABEL_FALLBACK_WIDTH = 120;

/**
 * The name's own width, rounded up. Not `scrollWidth`: that rounds down, and "Settings" 52.2px wide
 * in a 52px box loses its last letters to an ellipsis. 0 while it is not laid out.
 */
function labelTextWidth(label: HTMLElement): number {
	const range = label.ownerDocument.createRange();
	range.selectNodeContents(label);
	return Math.ceil(range.getBoundingClientRect().width);
}

/**
 * The bar: a pill that floats over the bottom edge, clear of the home indicator. Every place is an
 * icon; the one on screen opens into a lighter pill with its name beside the icon. The workbench
 * leaves the bar's strip free (voltViewport.ts `setBottomBar`), so no page ends up under it.
 */
export class VoltMobileNavigationBar extends Disposable {

	private readonly element: HTMLElement;
	private readonly pill: HTMLElement;
	private readonly rendered = this._register(new DisposableStore());
	private readonly buttons = new Map<string, HTMLButtonElement>();
	private readonly labels = new Map<string, HTMLElement>();
	private readonly badges = new Map<string, HTMLElement>();
	private readonly counts = new Map<string, number>();
	private shown: IVoltMobileDestination[] = [];
	private active: string | undefined;
	/** A tap shows its destination as active at once; reads wait until its open has run. */
	private pending: string | undefined;
	private frame: number | undefined;
	private visible = false;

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
		this.pill = append(this.element, $('.volt-mobile-nav-pill'));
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
		this.labels.clear();
		this.badges.clear();
		this.pill.replaceChildren();
		this.shown = VoltMobileDestinations.getAll().filter(d => !d.when || this.contextKeyService.contextMatchesRules(d.when));
		for (const destination of this.shown) {
			const button = append(this.pill, $('button.volt-mobile-nav-item')) as HTMLButtonElement;
			button.type = 'button';
			button.dataset.destination = destination.id;
			button.classList.toggle('primary', !!destination.primary);
			button.setAttribute('aria-label', destination.label);
			// The ripple swells from the icon, round and wider than it.
			const indicator = append(button, $('span.volt-mobile-nav-indicator.volt-ripple-host.volt-ripple-round'));
			indicator.dataset.rippleSize = '48';
			indicator.appendChild(destination.strokeIcon ? renderStrokeIcon(button.ownerDocument, destination.strokeIcon) : renderIcon(destination.icon));
			if (destination.badge) {
				const badge = append(indicator, $('span.volt-mobile-nav-badge'));
				badge.hidden = true;
				this.badges.set(destination.id, badge);
			}
			// The name shows only on the tab on screen; the button's label reads it out everywhere.
			const label = append(button, $('span.volt-mobile-nav-label'));
			label.textContent = destination.label;
			label.setAttribute('aria-hidden', 'true');
			this.labels.set(destination.id, label);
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
		this.draw();
	}

	/** Puts the bar's state (voltMobileNavigationModel.ts `mobileNavState`) on its buttons. */
	private draw(): void {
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
				this.sizeLabel(state.id, state.active);
			}
			const badge = this.badges.get(state.id);
			if (badge) {
				badge.hidden = !state.badge;
				badge.textContent = state.badge ?? '';
			}
		}
	}

	/** The open tab's name is as wide as its text, so the pill opens and closes to the pixel. */
	private sizeLabel(id: string, open: boolean): void {
		const label = this.labels.get(id);
		if (label) {
			label.style.maxWidth = open ? `${labelTextWidth(label) || LABEL_FALLBACK_WIDTH}px` : '';
		}
	}

	private syncHeight(): void {
		const s = this.viewport.state;
		const visible = s.formFactor === VoltFormFactor.Phone && !s.keyboardOpen && this.shown.length > 0;
		this.element.classList.toggle('hidden', !visible);
		const metrics = mobileNavMetrics(s.landscape, s.safe.bottom);
		this.root.style.setProperty('--volt-mobile-nav-height', `${metrics.pill}px`);
		this.element.style.height = `${metrics.total}px`;
		this.pill.style.marginBottom = `${metrics.lift}px`;
		this.viewport.setBottomBar(visible ? metrics.total : 0);
		if (visible && !this.visible) {
			// Out of sight the name had no width to measure.
			for (const [id, button] of this.buttons) {
				if (button.classList.contains('active')) {
					this.sizeLabel(id, true);
				}
			}
		}
		this.visible = visible;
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
