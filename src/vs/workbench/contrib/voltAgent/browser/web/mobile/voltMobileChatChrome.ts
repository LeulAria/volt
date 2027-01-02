/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A chat's own chrome on a phone. A chat takes the whole screen (the bottom bar leaves it,
// voltMobileNavigation.ts), so its title bar leads with one Back button in place of the history
// arrows, and a swipe from the left edge does the same: both return to the tab the chat was opened
// from (Home when there is none). The swipe shows a round chevron that comes out of the edge with
// the finger, as Android's back gesture does, so it is clear what letting go will do.

import { $, addDisposableListener, getWindow, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { findHorizontalScroller } from '../../../../../../base/browser/ui/voltMobile/voltDragScroll.js';
import { openVoltSurfaceCount } from '../../../../../../base/browser/ui/voltMobile/voltSurfaces.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { VoltViewport } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchLayoutService, Parts } from '../../../../../services/layout/browser/layoutService.js';
import { MOBILE_CHAT_BACK_COMMAND_ID, renderStrokeIcon, VOLT_MOBILE_CHAT_SCREEN_CLASS } from './voltMobileNavigation.js';
import { MOBILE_CHEVRON_LEFT_ICON as CHEVRON_LEFT_ICON, VoltMobilePageHeader } from './voltMobilePageHeader.js';

/** A swipe back starts this close to the left edge (as a page's does, voltPage.ts). */
const EDGE_WIDTH = 24;
const DRAG_SLOP = 8;
/** Dragged this far, letting go goes back. */
const BACK_DISTANCE = 64;
/** How far the chevron comes out of the edge by then, and how much further a longer drag pulls it. */
const CHEVRON_TRAVEL = 56;
const CHEVRON_OVERSHOOT = 12;
/** The chevron's way back into the edge, and a little more (voltMobileWorkbench.css `.volt-mobile-back-swipe.leaving`). */
const CHEVRON_LEAVE_MS = 260;

/** Where a drag from the edge must not start: text being edited or selected, and terminals. */
const SWIPE_EXCLUDED = 'input, textarea, [contenteditable="true"], .monaco-editor, .xterm, iframe';

interface ISwipe {
	readonly startX: number;
	readonly startY: number;
	dx: number;
	/** The finger went sideways first: the swipe has the gesture. */
	active: boolean;
}

export class VoltMobileChatChrome extends Disposable {

	private readonly back: HTMLButtonElement;
	/** The page's own header after Back: its title, and Back of its own on a page past a tab's first (voltMobilePageHeader.ts). */
	private readonly header: VoltMobilePageHeader;
	private chevron: HTMLElement | undefined;
	private chevronTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly viewport: VoltViewport,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.header = this._register(instantiationService.createInstance(VoltMobilePageHeader, root));
		// A round icon button (`volt-touch-icon`: the workbench's touch feedback presses and ripples it).
		this.back = $('button.volt-mobile-chat-back.volt-touch-icon') as HTMLButtonElement;
		this.back.type = 'button';
		this.back.setAttribute('aria-label', localize('voltMobile.chat.back', "Back"));
		this.back.appendChild(renderStrokeIcon(this.back.ownerDocument, CHEVRON_LEFT_ICON, 'volt-mobile-chat-back-icon'));
		this._register(addDisposableListener(this.back, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.goBack();
		}));
		this._register(toDisposable(() => this.back.remove()));
		// The title bar is built by the layout once it is up, and again when it changes.
		this._register(layoutService.onDidLayoutMainContainer(() => this.mount()));
		this.mount();

		this.installEdgeSwipe();
		this._register(toDisposable(() => {
			clearTimeout(this.chevronTimer);
			this.chevron?.remove();
		}));
	}

	private goBack(): void {
		voltHaptic('tick');
		void this.commandService.executeCommand(MOBILE_CHAT_BACK_COMMAND_ID);
	}

	/** Back leads the title bar's left side, then the page's header, before the agent window's own controls. */
	private mount(): void {
		const titlebar = this.layoutService.getContainer(mainWindow, Parts.TITLEBAR_PART);
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the title bar's left side is the title bar part's own element
		const left = titlebar?.querySelector('.titlebar-left');
		if (!isHTMLElement(left)) {
			return;
		}
		if (left.firstElementChild !== this.back) {
			left.prepend(this.back);
		}
		if (this.back.nextElementSibling !== this.header.element) {
			this.back.after(this.header.element);
		}
	}

	/**
	 * A drag from the left edge over a chat goes back. It takes the gesture only once the finger has
	 * gone sideways, so a tap on the edge, a scroll and a press still reach what is under them.
	 */
	private installEdgeSwipe(): void {
		const root = this.root;
		const win = getWindow(root);
		const tracking = this._register(new MutableDisposable<DisposableStore>());
		let swipe: ISwipe | undefined;

		const end = (commit: boolean) => {
			const ended = swipe;
			swipe = undefined;
			tracking.clear();
			if (!ended?.active) {
				return;
			}
			const back = commit && ended.dx >= BACK_DISTANCE;
			this.hideChevron(ended.startY);
			if (back) {
				this.goBack();
			}
		};

		this._register(addDisposableListener(root, 'touchstart', (e: TouchEvent) => {
			end(false);
			const touch = e.touches[0];
			const target = e.target;
			if (e.touches.length !== 1 || !touch || !isHTMLElement(target) || !root.classList.contains(VOLT_MOBILE_CHAT_SCREEN_CLASS)) {
				return;
			}
			const edge = root.getBoundingClientRect().left + this.viewport.state.safe.left;
			// A sheet, a menu or a picker over the chat has the screen; a row that scrolled sideways scrolls back first.
			if (touch.clientX > edge + EDGE_WIDTH || openVoltSurfaceCount() > 0 || target.closest(SWIPE_EXCLUDED) || (findHorizontalScroller(target, root)?.scrollLeft ?? 0) > 0) {
				return;
			}
			swipe = { startX: touch.clientX, startY: touch.clientY, dx: 0, active: false };
			// Not passive, and only while a swipe may be starting: the page must not scroll under a swipe.
			const store = new DisposableStore();
			store.add(addDisposableListener(win, 'touchmove', (move: TouchEvent) => {
				const finger = move.touches[0];
				if (!swipe || !finger) {
					return;
				}
				const dx = finger.clientX - swipe.startX;
				const dy = finger.clientY - swipe.startY;
				if (!swipe.active) {
					if (Math.abs(dx) < DRAG_SLOP && Math.abs(dy) < DRAG_SLOP) {
						return;
					}
					// Up, down or to the left it is a scroll or a selection, and stays one.
					if (dx <= 0 || Math.abs(dy) > Math.abs(dx) || win.getSelection()?.isCollapsed === false) {
						end(false);
						return;
					}
					swipe.active = true;
				}
				if (move.cancelable) {
					move.preventDefault();
				}
				const armed = dx >= BACK_DISTANCE;
				if (armed && swipe.dx < BACK_DISTANCE) {
					voltHaptic('tick');
				}
				swipe.dx = dx;
				this.moveChevron(swipe.startY, Math.max(0, dx), armed);
			}, { passive: false }));
			store.add(addDisposableListener(win, 'touchend', () => end(true)));
			store.add(addDisposableListener(win, 'touchcancel', () => end(false)));
			tracking.value = store;
		}, { passive: true }));
	}

	/** The chevron at the finger's height, as far out of the edge as the drag went. Transform and opacity only. */
	private moveChevron(y: number, dx: number, armed: boolean): void {
		// With reduced motion nothing follows the finger; the swipe itself still works.
		if (this.viewport.state.reducedMotion) {
			return;
		}
		clearTimeout(this.chevronTimer);
		if (!this.chevron) {
			this.chevron = this.root.appendChild($('.volt-mobile-back-swipe'));
			this.chevron.setAttribute('aria-hidden', 'true');
			this.chevron.appendChild(renderStrokeIcon(this.chevron.ownerDocument, CHEVRON_LEFT_ICON, 'volt-mobile-back-swipe-icon'));
		}
		const progress = Math.min(1, dx / BACK_DISTANCE);
		const overshoot = Math.min(CHEVRON_OVERSHOOT, Math.max(0, dx - BACK_DISTANCE) * 0.15);
		const chevron = this.chevron;
		chevron.classList.remove('leaving');
		chevron.classList.toggle('armed', armed);
		chevron.style.transform = this.chevronTransform(y, progress * CHEVRON_TRAVEL + overshoot, 0.6 + 0.4 * progress);
		chevron.style.opacity = String(Math.min(1, progress * 1.5));
	}

	private hideChevron(y: number): void {
		const chevron = this.chevron;
		if (!chevron) {
			return;
		}
		chevron.classList.add('leaving');
		chevron.classList.remove('armed');
		chevron.style.transform = this.chevronTransform(y, 0, 0.6);
		chevron.style.opacity = '0';
		clearTimeout(this.chevronTimer);
		this.chevronTimer = setTimeout(() => {
			chevron.remove();
			if (this.chevron === chevron) {
				this.chevron = undefined;
			}
		}, CHEVRON_LEAVE_MS);
	}

	/** The chevron rests just outside the left edge (its CSS); `out` px bring it in, at the finger's height in the workbench. */
	private chevronTransform(y: number, out: number, scale: number): string {
		const top = y - this.root.getBoundingClientRect().top;
		return `translate3d(${Math.round(out)}px, ${Math.round(top)}px, 0) scale(${scale.toFixed(3)})`;
	}
}
