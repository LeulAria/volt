/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Installing the page as an app (its manifest and `/connect-sw.js` make it installable). No browser
// says "this site is installed" outright, so the page works it out from what each one does tell:
//
//   installed     the page runs in its own window (display-mode, or `navigator.standalone` on iOS),
//                 or the browser said `appinstalled` while it was open
//   promptable    Chromium (Chrome, Edge, Samsung Internet) sent `beforeinstallprompt`: the event
//                 is kept, and a tap opens the browser's own prompt with it, once
//   manual-ios    an iPhone or iPad, in a tab: there is no prompt, the person adds it from Share
//   unsupported   nothing to offer (Firefox on a desktop, or a Chromium that has it installed
//                 already and so sends no event)
//
// This file reads no global and touches no DOM: the page hands it its window, a test a stand-in.

export type InstallState = 'installed' | 'promptable' | 'manual-ios' | 'unsupported';

/** What came of asking: the person's answer to the browser's prompt, or there was no prompt to open. */
export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

/** Chromium's `beforeinstallprompt`: the browser's own prompt, held back until a tap asks for it. */
interface IInstallPromptEvent {
	preventDefault(): void;
	prompt(): unknown;
	readonly userChoice?: Promise<{ readonly outcome?: string } | undefined>;
}

export interface IInstallNavigator {
	readonly userAgent: string;
	readonly platform?: string;
	readonly maxTouchPoints?: number;
	/** Safari on iOS: the page was opened from the home screen. */
	readonly standalone?: boolean;
}

/** What of a window the tracker uses. */
export interface IInstallWindow {
	addEventListener(type: string, listener: (event: Event) => void): void;
	matchMedia?(query: string): { readonly matches: boolean; addEventListener?(type: 'change', listener: () => void): void };
	readonly navigator: IInstallNavigator;
}

/** The display modes of an installed app's window; a tab is `browser`. */
const APP_DISPLAY_MODES = ['standalone', 'fullscreen', 'minimal-ui'] as const;

/** The page runs as an installed app, in a window of its own. */
export function isStandalone(win: IInstallWindow): boolean {
	return win.navigator.standalone === true || APP_DISPLAY_MODES.some(mode => win.matchMedia?.(`(display-mode: ${mode})`).matches === true);
}

/** An iPhone or an iPad (which may say it is a Mac): every browser there installs from its Share menu. */
export function isIos(navigator: IInstallNavigator): boolean {
	return /iP(?:hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
}

export function installStateOf(facts: { readonly standalone: boolean; readonly installed: boolean; readonly promptable: boolean; readonly ios: boolean }): InstallState {
	if (facts.standalone || facts.installed) {
		return 'installed';
	}
	if (facts.promptable) {
		return 'promptable';
	}
	return facts.ios ? 'manual-ios' : 'unsupported';
}

export interface IInstall {
	readonly state: InstallState;
	/**
	 * Opens the browser's install prompt. Call it from a tap: the browser refuses it otherwise. A
	 * second call while the prompt is up gets the first one's answer.
	 */
	prompt(): Promise<InstallOutcome>;
	onChange(listener: (state: InstallState) => void): void;
}

/** Follows whether the page is installed and whether it can be. Start it with the page: the browser sends its event once, early. */
export function trackInstall(win: IInstallWindow): IInstall {
	let saved: IInstallPromptEvent | undefined;
	let installed = false;
	let asking: Promise<InstallOutcome> | undefined;
	const listeners: ((state: InstallState) => void)[] = [];
	const read = () => installStateOf({ standalone: isStandalone(win), installed, promptable: !!saved || !!asking, ios: isIos(win.navigator) });
	let state = read();
	const update = () => {
		const next = read();
		if (next !== state) {
			state = next;
			for (const listener of [...listeners]) {
				listener(next);
			}
		}
	};

	win.addEventListener('beforeinstallprompt', event => {
		// The browser's own banner stays away: the page offers the install where it fits.
		event.preventDefault();
		saved = event as unknown as IInstallPromptEvent;
		update();
	});
	win.addEventListener('appinstalled', () => {
		saved = undefined;
		installed = true;
		update();
	});
	for (const mode of APP_DISPLAY_MODES) {
		win.matchMedia?.(`(display-mode: ${mode})`).addEventListener?.('change', update);
	}

	const ask = async (event: IInstallPromptEvent): Promise<InstallOutcome> => {
		try {
			// Newer browsers answer from `prompt()`, older ones from `userChoice`.
			const answer = await event.prompt() as { readonly outcome?: string } | undefined;
			const outcome = answer?.outcome ?? (await event.userChoice)?.outcome;
			if (outcome === 'accepted') {
				installed = true;
				return 'accepted';
			}
			return 'dismissed';
		} catch {
			// Not from a tap, or the browser took the offer back.
			return 'unavailable';
		}
	};

	return {
		get state() { return state; },
		onChange: listener => { listeners.push(listener); },
		prompt: () => {
			if (asking) {
				return asking;
			}
			const event = saved;
			if (!event) {
				return Promise.resolve('unavailable');
			}
			// A kept event opens one prompt; the browser sends another when it can be asked again.
			saved = undefined;
			const mine = asking = ask(event).finally(() => {
				if (asking === mine) {
					asking = undefined;
				}
				update();
			});
			return mine;
		},
	};
}

//#region The offer on a first visit

/** "Not now" is asked again after this long. */
export const INSTALL_SNOOZE_MS = 14 * 24 * 60 * 60_000;
/** The offer waits this long after Volt is up: nothing covers a screen that has just appeared. */
export const INSTALL_QUIET_MS = 3_000;

/** What this browser remembers of the offer. */
export interface IInstallMemory {
	/** "Not now", or the browser's prompt was closed. */
	readonly dismissedAt?: number;
	/** Installed from here: the offer is not made again. */
	readonly installedAt?: number;
}

/** What was kept, whatever is in the storage: anything else is no memory. */
export function readInstallMemory(raw: string | null | undefined): IInstallMemory {
	let kept: { dismissedAt?: unknown; installedAt?: unknown } | null = null;
	try {
		kept = JSON.parse(raw ?? 'null');
	} catch {
		// not what this page wrote
	}
	const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
	return { dismissedAt: time(kept?.dismissedAt), installedAt: time(kept?.installedAt) };
}

/** Whether the page offers the install by itself: only what can be installed, never after an install, and not within two weeks of "Not now". */
export function shouldOfferInstall(state: InstallState, memory: IInstallMemory, now: number): boolean {
	if (state !== 'promptable' && state !== 'manual-ios') {
		return false;
	}
	if (memory.installedAt !== undefined) {
		return false;
	}
	const dismissedAt = memory.dismissedAt;
	// A "Not now" from the future is a clock that was set back: it does not hide the offer for ever.
	return dismissedAt === undefined || dismissedAt > now || now - dismissedAt >= INSTALL_SNOOZE_MS;
}

//#endregion
