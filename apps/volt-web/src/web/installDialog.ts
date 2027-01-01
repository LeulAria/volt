/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// "Install Volt": the page's own offer, over the workbench once it is up (siteApp.ts decides when).
// It is the connect card again, with its scrim (their classes, styles.css): a sheet at the bottom
// edge on a phone, a card in the middle elsewhere. Where the browser has a prompt the button opens
// it; on an iPhone or iPad there is none, so the card shows where the browser keeps "Add to Home
// Screen". It takes no focus when it opens: whoever is typing in the workbench keeps their keyboard.

import { h, replace } from './dom';
import { APP_PATH } from './env';
import type { IInstall, InstallOutcome } from './install';

export interface IInstallDialog {
	readonly open: boolean;
	/** Shows what fits the state: the Install button, or the steps on an iPhone. Nothing when there is nothing to install. */
	show(): void;
	/** Puts it away without a word: the page under it changed. */
	hide(): void;
}

export interface IInstallDialogOptions {
	readonly parent: HTMLElement;
	readonly install: IInstall;
	/** Opens the browser's prompt. Called from the button's tap, as the browser asks. */
	readonly prompt: () => Promise<InstallOutcome>;
	/** "Not now", a tap beside the card, a drag down or Escape. */
	readonly onLater: () => void;
	/** The page is laid out for a phone: the card is a sheet, and a drag down puts it away. */
	readonly phone: () => boolean;
}

/** The Share button as iOS draws it: a box with an arrow leaving it. */
const SHARE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14.5V3.5M8 7l4-4 4 4M8 10.5H6.5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H16"/></svg>';

const NO_PROMPT = 'This browser did not open its install prompt. Look for Install or Add to Home screen in its menu.';
/** As long as its way out takes (styles.css `.install-layer.closing`). */
const CLOSE_MS = 200;
/** A drag this far down puts the sheet away. */
const DRAG_AWAY = 72;

function shareIcon(): HTMLElement {
	const span = h('span', { class: 'ico' });
	span.innerHTML = SHARE_ICON;
	return span;
}

/** One of the numbered steps, drawn as the connect card draws its own. */
function step(number: number, title: string, detail: string, glyph?: HTMLElement): HTMLElement {
	return h('li', null,
		h('span', { class: 'num' }, number),
		h('div', null, h('strong', null, title, glyph && ' ', glyph), h('span', null, detail)));
}

export function installDialog(options: IInstallDialogOptions): IInstallDialog {
	const { parent, install } = options;
	let layer: HTMLElement | undefined;
	let card: HTMLElement | undefined;
	/** The browser's prompt is up: the card waits for its answer. */
	let asking = false;

	const onKey = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			later();
		}
	};
	const remove = () => {
		const gone = layer;
		const sheet = card;
		if (!gone) {
			return;
		}
		layer = card = undefined;
		asking = false;
		document.removeEventListener('keydown', onKey);
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
			gone.remove();
			return;
		}
		gone.classList.add('closing');
		if (options.phone()) {
			// The sheet leaves the way it came, from where a finger may have left it.
			sheet?.animate?.({ transform: 'translateY(100%)' }, { duration: CLOSE_MS, easing: 'ease-in', fill: 'forwards' });
		}
		setTimeout(() => gone.remove(), CLOSE_MS);
	};
	function later(): void {
		if (!layer || asking) {
			return;
		}
		remove();
		options.onLater();
	}

	const onInstall = async (event: Event) => {
		const button = event.currentTarget as HTMLButtonElement;
		const shown = layer;
		asking = true;
		button.disabled = true;
		button.classList.add('loading');
		button.setAttribute('aria-busy', 'true');
		const outcome = await options.prompt();
		if (layer !== shown) {
			return;
		}
		asking = false;
		if (outcome === 'accepted') {
			remove();
		} else if (outcome === 'dismissed') {
			later();
		} else {
			// The tap is not lost without a word: the card says where the browser's own install is.
			draw(NO_PROMPT);
		}
	};

	function draw(note?: string): void {
		if (!card) {
			return;
		}
		const ios = install.state === 'manual-ios';
		const canPrompt = install.state === 'promptable' && !note;
		const where = matchMedia('(pointer: coarse)').matches ? 'full screen from your home screen' : 'in its own window';
		replace(card,
			h('img', { class: 'install-icon', src: `${APP_PATH}/favicon.svg`, alt: '', width: 56, height: 56 }),
			h('h2', { id: 'install-title', class: 'cc-title install-title' }, 'Install Volt'),
			h('p', { id: 'install-lede', class: 'cc-lede' }, `Volt opens ${where}, starts faster, and opens even when you are offline.`),
			ios && h('ol', { class: 'howto cc-pair' },
				step(1, 'Tap Share', 'The square with an arrow, in the browser\'s toolbar.', shareIcon()),
				step(2, 'Choose Add to Home Screen', 'Scroll the list if you do not see it.'),
				step(3, 'Tap Add', 'Volt is on your home screen.')),
			note ? h('p', { class: 'cc-note', role: 'status' }, note) : null,
			h('div', { class: 'cc-actions' },
				canPrompt && h('button', { class: 'btn white wide', type: 'button', onclick: (event: Event) => void onInstall(event) }, 'Install'),
				h('button', { class: `btn wide ${canPrompt ? 'ghost' : 'white'}`, type: 'button', onclick: later }, canPrompt ? 'Not now' : ios ? 'Got it' : 'Close')));
	}

	install.onChange(state => {
		if (!layer || asking) {
			return;
		}
		if (state === 'promptable' || state === 'manual-ios') {
			draw();
		} else {
			// Installed from the browser's own menu meanwhile, or the offer was taken back.
			remove();
		}
	});

	return {
		get open() { return !!layer; },
		hide: remove,
		show: () => {
			if (layer || (install.state !== 'promptable' && install.state !== 'manual-ios')) {
				return;
			}
			const sheet = card = h('section', { class: 'connect-card install-card enter', role: 'dialog', 'aria-labelledby': 'install-title', 'aria-describedby': 'install-lede' });
			// A tap beside the card, on the scrim itself, is "Not now".
			layer = h('div', { class: 'scrim install-layer', onclick: (event: Event) => { if (event.target === event.currentTarget) { later(); } } }, sheet);
			draw();
			// Its way in is over: a finger moves the sheet from here on, which a running animation would not let it.
			sheet.addEventListener('animationend', event => {
				if (event.target === sheet) {
					sheet.classList.remove('enter');
				}
			});

			// On a phone it is a sheet: a drag down from its top puts it away.
			let from: number | undefined;
			sheet.addEventListener('touchstart', event => { from = sheet.scrollTop <= 0 && options.phone() ? event.touches[0].clientY : undefined; }, { passive: true });
			sheet.addEventListener('touchmove', event => {
				if (from !== undefined) {
					sheet.style.transform = `translateY(${Math.max(0, event.touches[0].clientY - from)}px)`;
				}
			}, { passive: true });
			const release = (event: TouchEvent) => {
				const moved = from === undefined ? 0 : event.changedTouches[0].clientY - from;
				from = undefined;
				if (moved > DRAG_AWAY && !asking) {
					// It leaves from where the finger let go.
					later();
				} else {
					sheet.style.transform = '';
				}
			};
			sheet.addEventListener('touchend', release);
			sheet.addEventListener('touchcancel', () => { from = undefined; sheet.style.transform = ''; });

			document.addEventListener('keydown', onKey);
			parent.append(layer);
		},
	};
}
