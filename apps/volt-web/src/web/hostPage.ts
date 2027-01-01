/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the page tells the workbench in its frame (`window.__voltHost`, read by the workbench's
// voltHost.ts; docs/volt/p2p-getvolt.md section 5). A frame is not told about the screen around it, so
// the page measures the safe areas and the fold and passes them on, makes room for an on-screen
// keyboard by making the frame shorter, and says who is signed in here.
// Every part is asked for before it is used: a browser without one of them gives zeros.

import type { IInstall } from './install';

export interface IHostAction {
	readonly id: string;
	readonly label: string;
	/** A codicon's id. */
	readonly icon?: string;
	readonly danger?: boolean;
	readonly run: () => void;
}

export interface IHostAccount {
	readonly name?: string;
	readonly email?: string;
	readonly image?: string;
	readonly computer?: string;
}

/** The page's connection to the computer: up, being made again, or waiting for a network. */
export type HostLink = 'online' | 'reconnecting' | 'offline';

/** What the page's connection is, for the workbench in its frame. */
export function hostLinkOf(linkState: string, online: boolean): HostLink {
	return linkState === 'ready' ? 'online' : online ? 'reconnecting' : 'offline';
}

interface IRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The viewport shrinking by less than this is a browser's toolbar, not a keyboard. */
const KEYBOARD_MIN = 120;

/** How much of the page an overlaid keyboard covers (iOS); 0 while the page is zoomed, or shrank by itself (Android). */
export function keyboardHeight(pageHeight: number, view: { readonly height: number; readonly offsetTop: number; readonly scale: number } | null | undefined): number {
	if (!view || Math.abs(view.scale - 1) > 0.01) {
		return 0;
	}
	const covered = Math.round(pageHeight - view.height - view.offsetTop);
	return covered >= KEYBOARD_MIN ? covered : 0;
}

/**
 * `install`: whether this page can be installed as an app, and the way to ask (install.ts). The
 * workbench's Settings offers it on a phone.
 */
export function installHost(root: HTMLElement, account: () => IHostAccount | undefined, actions: () => readonly IHostAction[], install?: IInstall) {
	const events = new EventTarget();
	install?.onChange(() => events.dispatchEvent(new Event('install')));
	const probe = document.createElement('div');
	probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;'
		+ 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
	document.body.append(probe);

	const segments = (): IRect[] => {
		const view = window as unknown as { viewport?: { segments?: readonly IRect[] | null } };
		return [...view.viewport?.segments ?? []].map(({ x, y, width, height }) => ({ x, y, width, height }));
	};
	const measure = () => {
		const style = getComputedStyle(probe);
		const px = (value: string) => parseFloat(value) || 0;
		return {
			safe: { top: px(style.paddingTop), right: px(style.paddingRight), bottom: px(style.paddingBottom), left: px(style.paddingLeft) },
			segments: segments(),
		};
	};
	let viewport = measure();
	let keyboard = 0;
	const update = () => {
		const next = measure();
		const covered = keyboardHeight(innerHeight, window.visualViewport);
		if (covered !== keyboard) {
			keyboard = covered;
			root.style.setProperty('--keyboard', `${covered}px`);
			root.classList.toggle('keyboard', covered > 0);
		}
		// iOS scrolls the page to show a focused field; the frame already ends above the keyboard.
		if (covered && (scrollY || window.visualViewport?.offsetTop)) {
			scrollTo(0, 0);
		}
		if (JSON.stringify(next) !== JSON.stringify(viewport)) {
			viewport = next;
			events.dispatchEvent(new Event('viewport'));
		}
	};
	let frame = 0;
	const schedule = () => { frame ||= requestAnimationFrame(() => { frame = 0; update(); }); };
	addEventListener('resize', schedule);
	window.visualViewport?.addEventListener('resize', schedule);
	window.visualViewport?.addEventListener('scroll', schedule);
	for (const query of ['(horizontal-viewport-segments: 2)', '(vertical-viewport-segments: 2)', '(orientation: landscape)']) {
		matchMedia(query).addEventListener('change', schedule);
	}

	// Safari zooms into a field with small text and stays there. Only there: elsewhere this would stop people zooming.
	if (/iP(?:hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
		const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
		if (meta && !/maximum-scale/.test(meta.content)) {
			meta.content += ', maximum-scale=1';
		}
	}

	let link: HostLink = 'online';
	const host = {
		version: 1 as const,
		get viewport() { return viewport; },
		get account() { return account(); },
		/** The connection to the computer, as the page sees it: the page shows its own quiet status while it is not `online`. */
		get link() { return link; },
		get actions() { return actions().map(({ id, label, icon, danger }) => ({ id, label, icon, danger })); },
		/** Installing the page as an app; `events` fires `install` when the state changes. Absent where the page does not follow it. */
		install: install && {
			get state() { return install.state; },
			prompt: () => install.prompt(),
		},
		events,
		edgeToEdge: () => root.classList.add('edge'),
		run: (id: string) => actions().find(action => action.id === id)?.run(),
	};
	(window as unknown as { __voltHost: typeof host }).__voltHost = host;
	return {
		/** The account, its computer or what it can do changed. */
		accountChanged: () => events.dispatchEvent(new Event('account')),
		/** The workbench left the frame: the next one says again whether it lays out edge to edge. */
		reset: () => root.classList.remove('edge'),
		/** The connection under the workbench dropped, is being made again, or is back. */
		linkChanged: (next: HostLink) => {
			if (next !== link) {
				link = next;
				events.dispatchEvent(new Event('link'));
			}
		},
	};
}
