/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's page gestures (voltGestures.ts has the rules they share):
//
//   - A sideways swipe on a tab's page goes to the tab beside it, as a tap on the bar would. The page
//     follows the finger at once; past the first or last tab it resists. Let go far enough, or with a
//     flick, and the page carries on at the finger's speed while the next one springs in from the
//     other side; otherwise it springs back. The bar stays where it is.
//   - Two fingers on code in an editor zoom its text in steps, as Ctrl/Cmd and + or - do.
//
// Everything moves by transform and opacity on the compositor (voltMotion.ts); nothing is measured
// while a finger moves, only once when it starts.

import { getWindow, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { claimVoltGesture, DragState, ownsHorizontalDrag, PinchState, releaseVoltGesture, VOLT_BACK_EDGE, voltDrag, voltPinch, voltRubberBand, voltSelectionActive, voltSurfaceOpen } from '../../../../../../base/browser/ui/voltMobile/voltGestures.js';
import { IVoltSpringMotion, springTranslate, voltReducedMotion, VoltSprings } from '../../../../../../base/browser/ui/voltMobile/voltMotion.js';
import { VoltFormFactor, VoltViewport } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Disposable, MutableDisposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { EditorZoom } from '../../../../../../editor/common/config/editorZoom.js';
import { VOLT_MOBILE_CHAT_SCREEN_CLASS, VoltMobileDestinations } from './voltMobileNavigation.js';

/** A release past this share of the width goes to the next tab whatever its speed. */
const COMMIT_SHARE = 0.33;
/** How far the leaving page travels, as a share of the width, while it fades. */
const LEAVE_SHARE = 0.5;
/** Where the arriving page starts, as a share of the width, on the side the finger came from. */
const ARRIVE_SHARE = 0.28;
/** The leaving page's opacity at a full width of travel: it dims as it goes, so the next one reads as new. */
const FOLLOW_FADE = 0.45;
/** One editor zoom step per this much change in the distance between the fingers. */
const PINCH_STEP = 1.18;

const SWIPE = 'tab-swipe';
const PINCH = 'editor-pinch';

interface ISwipe {
	readonly layer: HTMLElement;
	readonly width: number;
	readonly tabs: readonly string[];
	readonly index: number;
	x: number;
	opacity: number;
}

interface IPinchMemo {
	readonly distance: number;
	readonly level: number;
}

export class VoltMobileGestures extends Disposable {

	private readonly gestures = this._register(new MutableDisposable<DisposableStore>());
	private swipe: ISwipe | undefined;
	/** The page springing in after the last swipe: a new swipe stops it where it is. */
	private arriving: IVoltSpringMotion | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly viewport: VoltViewport,
	) {
		super();
		this.sync();
		this._register(viewport.onDidChange(() => this.sync()));
	}

	/** Only a phone under a finger has the gestures: a mouse in a narrow window drags text, not pages. */
	private sync(): void {
		const on = this.viewport.state.formFactor === VoltFormFactor.Phone && this.viewport.state.touch;
		if (on === !!this.gestures.value) {
			return;
		}
		if (!on) {
			this.gestures.clear();
			return;
		}
		const store = new DisposableStore();
		store.add(voltDrag(this.root, state => this.onSwipe(state), {
			axis: 'x',
			threshold: 10,
			swipe: { velocity: 0.3, distance: 36, duration: 320 },
		}));
		store.add(voltPinch(this.root, state => this.onPinch(state)));
		this.gestures.value = store;
	}

	//#region Swipe between tabs

	private onSwipe(state: DragState): void {
		if (state.first) {
			this.swipe = this.beginSwipe(state);
			if (!this.swipe) {
				state.cancel();
				return;
			}
		}
		const swipe = this.swipe;
		if (!swipe) {
			return;
		}
		const mx = state.movement[0];
		if (!state.last) {
			this.follow(swipe, mx);
			return;
		}
		this.swipe = undefined;
		releaseVoltGesture(SWIPE);
		// use-gesture's velocity is a speed in px/ms; the spring wants signed px/s.
		const velocity = state.velocity[0] * state.direction[0] * 1000;
		const neighbour = mx < 0 ? swipe.index + 1 : swipe.index - 1;
		const exists = neighbour >= 0 && neighbour < swipe.tabs.length;
		const flick = state.swipe[0] !== 0 && state.swipe[0] === Math.sign(mx);
		if (exists && !state.canceled && (Math.abs(swipe.x) > swipe.width * COMMIT_SHARE || flick)) {
			void this.commit(swipe, swipe.tabs[neighbour], Math.sign(mx), velocity);
		} else {
			this.settleBack(swipe, velocity);
		}
	}

	private beginSwipe(state: DragState): ISwipe | undefined {
		const win = getWindow(this.root);
		const x = state.initial[0];
		const width = this.root.clientWidth;
		const tabs = VoltMobileDestinations.tabIds;
		const index = VoltMobileDestinations.activeTab ? tabs.indexOf(VoltMobileDestinations.activeTab) : -1;
		if (index < 0 || tabs.length < 2
			|| this.viewport.state.keyboardOpen
			// Both edges are Back on Android's gesture navigation, the left one on iOS and in a chat.
			|| x < VOLT_BACK_EDGE || x > width - VOLT_BACK_EDGE
			|| this.root.classList.contains(VOLT_MOBILE_CHAT_SCREEN_CLASS)
			|| this.root.classList.contains('volt-agent-drawer-open')
			|| voltSurfaceOpen()
			|| voltSelectionActive(win)
			|| !this.barShown()
			|| this.toolsOverChat()
			|| this.inBar(state.target)
			|| ownsHorizontalDrag(state.target, Math.sign(state.movement[0]), this.root)
			|| !claimVoltGesture(SWIPE)) {
			return undefined;
		}
		const layer = this.pageLayer();
		if (!layer) {
			releaseVoltGesture(SWIPE);
			return undefined;
		}
		// A page still springing in is caught where it is: the finger takes it from there.
		const caught = this.arriving?.stop() ?? 0;
		this.arriving = undefined;
		layer.style.willChange = 'transform, opacity';
		return { layer, width, tabs, index, x: caught, opacity: 1 };
	}

	/** The page under the finger: right where it is, resisting where there is no tab to go to. */
	private follow(swipe: ISwipe, mx: number): void {
		if (voltReducedMotion()) {
			swipe.x = mx;
			return;
		}
		const room = mx < 0 ? (swipe.index < swipe.tabs.length - 1 ? swipe.width : 0) : (swipe.index > 0 ? swipe.width : 0);
		swipe.x = voltRubberBand(mx, room, swipe.width);
		swipe.opacity = 1 - FOLLOW_FADE * Math.min(1, Math.abs(swipe.x) / swipe.width) * (room ? 1 : 0);
		swipe.layer.style.transform = `translate3d(${swipe.x}px, 0, 0)`;
		swipe.layer.style.opacity = String(swipe.opacity);
	}

	private settleBack(swipe: ISwipe, velocity: number): void {
		const motion = springTranslate(swipe.layer, 'x', swipe.x, 0, { velocity, opacity: [swipe.opacity, 1], spring: VoltSprings.settle });
		void motion.finished.then(() => swipe.layer.style.willChange = '');
	}

	/**
	 * The page carries on the way the finger went, at its speed, and fades; the tab beside it opens as a
	 * tap on the bar would; once its page is up it springs in from the other side.
	 */
	private async commit(swipe: ISwipe, tab: string, direction: number, velocity: number): Promise<void> {
		const reduced = voltReducedMotion();
		const leaving = reduced ? undefined : springTranslate(swipe.layer, 'x', swipe.x, direction * swipe.width * LEAVE_SHARE, { velocity, opacity: [swipe.opacity, 0], keep: true, spring: VoltSprings.settle });
		try {
			await VoltMobileDestinations.open(tab);
		} finally {
			// Its page draws on the next frame.
			await new Promise<void>(resolve => getWindow(this.root).requestAnimationFrame(() => resolve()));
			leaving?.stop();
			swipe.layer.style.transform = '';
			swipe.layer.style.opacity = '';
			swipe.layer.style.willChange = '';
			const next = this.pageLayer();
			if (next && !reduced && !this._store.isDisposed) {
				next.style.willChange = 'transform, opacity';
				const arriving = springTranslate(next, 'x', -direction * swipe.width * ARRIVE_SHARE, 0, { opacity: [0, 1], spring: VoltSprings.arrive });
				this.arriving = arriving;
				void arriving.finished.then(() => {
					if (this.arriving === arriving) {
						this.arriving = undefined;
					}
					next.style.willChange = '';
				});
			}
		}
	}

	/** What moves with the finger: Settings when it covers the window, else the workbench's grid (which holds Home and the pages). */
	private pageLayer(): HTMLElement | undefined {
		let grid: HTMLElement | undefined;
		for (const child of this.root.children) {
			if (!isHTMLElement(child)) {
				continue;
			}
			if (child.classList.contains('volt-settings-overlay')) {
				return child;
			}
			if (child.classList.contains('monaco-grid-view')) {
				grid = child;
			}
		}
		return grid;
	}

	private barShown(): boolean {
		for (const child of this.root.children) {
			if (child.classList.contains('volt-mobile-nav')) {
				return !child.classList.contains('hidden');
			}
		}
		return false;
	}

	private inBar(target: EventTarget | null): boolean {
		for (const child of this.root.children) {
			if (child.classList.contains('volt-mobile-nav')) {
				return isHTMLElement(target) && child.contains(target);
			}
		}
		return false;
	}

	/** The tools page covers the chat: it has its own bar and its own Back. */
	private toolsOverChat(): boolean {
		for (const child of this.root.children) {
			if (isHTMLElement(child) && child.classList.contains('volt-agent-tools-area') && child.classList.contains('over-chat')) {
				return child.offsetWidth > 0;
			}
		}
		return false;
	}

	//#endregion

	//#region Pinch to zoom code

	private onPinch(state: PinchState): IPinchMemo | undefined {
		if (state.first) {
			if (!this.isCode(state.target) || !claimVoltGesture(PINCH)) {
				state.cancel();
				return undefined;
			}
			return { distance: state.da[0], level: EditorZoom.getZoomLevel() };
		}
		const memo = state.memo as IPinchMemo | undefined;
		if (!memo) {
			return undefined;
		}
		if (state.last) {
			releaseVoltGesture(PINCH);
		}
		if (memo.distance > 0) {
			const steps = Math.round(Math.log(state.da[0] / memo.distance) / Math.log(PINCH_STEP));
			const level = memo.level + steps;
			if (level !== EditorZoom.getZoomLevel()) {
				EditorZoom.setZoomLevel(level);
			}
		}
		return memo;
	}

	/** Code in an editor, not the composer (its text is the chat's, and a pinch there is a slip). */
	private isCode(target: EventTarget | null): boolean {
		let element = isHTMLElement(target) ? target : undefined;
		let editor = false;
		while (element && element !== this.root) {
			if (element.classList.contains('volt-agent-input-box')) {
				return false;
			}
			if (element.classList.contains('monaco-editor')) {
				editor = true;
			}
			element = element.parentElement ?? undefined;
		}
		return editor;
	}

	//#endregion
}
