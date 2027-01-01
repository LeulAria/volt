/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Installing the page as an app: what the page makes of what each browser tells it, the one
// prompt a kept event opens, and when the page offers the install by itself.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { INSTALL_QUIET_MS, INSTALL_SNOOZE_MS, installStateOf, isIos, isStandalone, readInstallMemory, shouldOfferInstall, trackInstall } from '../src/web/install.ts';

const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const CHROME_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const SAFARI_IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';

/** A window as the tracker sees one: its events, its display mode and its navigator. */
function fakeWindow({ userAgent = CHROME_ANDROID, platform = 'Linux armv81', maxTouchPoints = 5, standalone = undefined, modes = [] } = {}) {
	const listeners = new Map();
	const onMode = [];
	const active = new Set(modes);
	return {
		navigator: { userAgent, platform, maxTouchPoints, standalone },
		addEventListener: (type, listener) => { listeners.set(type, [...listeners.get(type) ?? [], listener]); },
		matchMedia: query => {
			const mode = /display-mode: ([a-z-]+)/.exec(query)?.[1];
			return { get matches() { return active.has(mode); }, addEventListener: (_type, listener) => { onMode.push(listener); } };
		},
		fire: (type, event = {}) => { for (const listener of listeners.get(type) ?? []) { listener(event); } },
		setMode: (mode, on) => {
			if (on) {
				active.add(mode);
			} else {
				active.delete(mode);
			}
			onMode.forEach(listener => listener());
		},
	};
}

/** Chromium's `beforeinstallprompt`. `legacy`: an older browser, which answers from `userChoice` only. */
function promptEvent(outcome, { legacy = false, refuse = false } = {}) {
	let answer;
	const answered = new Promise(resolve => { answer = resolve; });
	return {
		prevented: false,
		prompts: 0,
		preventDefault() { this.prevented = true; },
		prompt() {
			this.prompts++;
			if (refuse) {
				return Promise.reject(new Error('NotAllowedError'));
			}
			return legacy ? undefined : answered;
		},
		userChoice: answered,
		/** The person answers the browser's prompt. */
		answer: () => answer({ outcome, platform: 'web' }),
	};
}

function tracked(options) {
	const win = fakeWindow(options);
	const install = trackInstall(win);
	const seen = [];
	install.onChange(state => seen.push(state));
	return { win, install, seen };
}

describe('the state, from what the browser says', () => {
	test('installed comes first, then a prompt that can be opened, then an iPhone, then nothing', () => {
		assert.equal(installStateOf({ standalone: true, installed: false, promptable: true, ios: true }), 'installed');
		assert.equal(installStateOf({ standalone: false, installed: true, promptable: true, ios: false }), 'installed');
		assert.equal(installStateOf({ standalone: false, installed: false, promptable: true, ios: true }), 'promptable');
		assert.equal(installStateOf({ standalone: false, installed: false, promptable: false, ios: true }), 'manual-ios');
		assert.equal(installStateOf({ standalone: false, installed: false, promptable: false, ios: false }), 'unsupported');
	});

	test('a tab in Chrome has nothing to offer until the browser sends its event', () => {
		const { win, install, seen } = tracked();
		assert.equal(install.state, 'unsupported');

		const event = promptEvent('accepted');
		win.fire('beforeinstallprompt', event);
		assert.equal(install.state, 'promptable');
		assert.equal(event.prevented, true, 'the browser\'s own banner stays away');
		assert.equal(event.prompts, 0, 'the prompt waits for a tap');
		assert.deepEqual(seen, ['promptable']);
	});

	test('Firefox on a desktop cannot install', () => {
		assert.equal(tracked({ userAgent: FIREFOX_MAC, platform: 'MacIntel', maxTouchPoints: 0 }).install.state, 'unsupported');
	});

	test('the browser says it was installed, from its own menu too', () => {
		const { win, install, seen } = tracked();
		win.fire('beforeinstallprompt', promptEvent('accepted'));
		win.fire('appinstalled');
		assert.equal(install.state, 'installed');
		assert.deepEqual(seen, ['promptable', 'installed']);

		const direct = tracked({ userAgent: CHROME_MAC, platform: 'MacIntel', maxTouchPoints: 0 });
		direct.win.fire('appinstalled');
		assert.equal(direct.install.state, 'installed');
	});
});

describe('running as an installed app', () => {
	test('a window of its own, in any of its display modes', () => {
		for (const mode of ['standalone', 'fullscreen', 'minimal-ui']) {
			const win = fakeWindow({ modes: [mode] });
			assert.equal(isStandalone(win), true, mode);
			assert.equal(trackInstall(win).state, 'installed', mode);
		}
		assert.equal(isStandalone(fakeWindow({ modes: ['browser'] })), false);
		assert.equal(isStandalone(fakeWindow()), false);
	});

	test('opened from an iPhone\'s home screen', () => {
		const win = fakeWindow({ userAgent: SAFARI_IPHONE, platform: 'iPhone', standalone: true });
		assert.equal(isStandalone(win), true);
		assert.equal(trackInstall(win).state, 'installed');
	});

	test('a window without matchMedia is a tab', () => {
		const win = { navigator: { userAgent: CHROME_MAC }, addEventListener: () => undefined };
		assert.equal(isStandalone(win), false);
		assert.equal(trackInstall(win).state, 'unsupported');
	});

	test('the display mode changing is followed (the tab moved into the app\'s window)', () => {
		const { win, install, seen } = tracked();
		win.fire('beforeinstallprompt', promptEvent('accepted'));
		win.setMode('standalone', true);
		assert.equal(install.state, 'installed');
		win.setMode('standalone', false);
		assert.equal(install.state, 'promptable', 'back in a tab, the kept prompt can still be opened');
		assert.deepEqual(seen, ['promptable', 'installed', 'promptable']);
	});
});

describe('an iPhone or an iPad', () => {
	test('is known by its name, or by a Mac with a touch screen', () => {
		assert.equal(isIos({ userAgent: SAFARI_IPHONE, platform: 'iPhone', maxTouchPoints: 5 }), true);
		assert.equal(isIos({ userAgent: CHROME_IPHONE, platform: 'iPhone', maxTouchPoints: 5 }), true);
		assert.equal(isIos({ userAgent: SAFARI_IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 5 }), true);
		assert.equal(isIos({ userAgent: SAFARI_IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 0 }), false, 'a Mac');
		assert.equal(isIos({ userAgent: CHROME_MAC, platform: 'MacIntel' }), false);
		assert.equal(isIos({ userAgent: CHROME_ANDROID, platform: 'Linux armv81', maxTouchPoints: 5 }), false);
	});

	test('in a tab it is added by hand, from Share, in Safari and in Chrome', () => {
		for (const userAgent of [SAFARI_IPHONE, CHROME_IPHONE]) {
			const { install } = tracked({ userAgent, platform: 'iPhone', standalone: false });
			assert.equal(install.state, 'manual-ios');
		}
		assert.equal(tracked({ userAgent: SAFARI_IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 5 }).install.state, 'manual-ios');
	});

	test('it has no prompt to open', async () => {
		const { install } = tracked({ userAgent: SAFARI_IPHONE, platform: 'iPhone' });
		assert.equal(await install.prompt(), 'unavailable');
		assert.equal(install.state, 'manual-ios');
	});
});

describe('the browser\'s prompt', () => {
	test('accepted: the page is installed', async () => {
		const { win, install, seen } = tracked();
		const event = promptEvent('accepted');
		win.fire('beforeinstallprompt', event);

		const asked = install.prompt();
		assert.equal(event.prompts, 1, 'opened in the tap itself, before anything is awaited');
		assert.equal(install.state, 'promptable', 'nothing changes while the prompt is up');
		event.answer();
		assert.equal(await asked, 'accepted');
		assert.equal(install.state, 'installed');
		assert.deepEqual(seen, ['promptable', 'installed']);
	});

	test('dismissed: nothing to offer until the browser sends another event', async () => {
		const { win, install, seen } = tracked();
		const event = promptEvent('dismissed');
		win.fire('beforeinstallprompt', event);
		const asked = install.prompt();
		event.answer();
		assert.equal(await asked, 'dismissed');
		assert.equal(install.state, 'unsupported');
		assert.equal(await install.prompt(), 'unavailable', 'a kept event opens one prompt');
		assert.equal(event.prompts, 1);

		const again = promptEvent('accepted');
		win.fire('beforeinstallprompt', again);
		assert.equal(install.state, 'promptable');
		const second = install.prompt();
		again.answer();
		assert.equal(await second, 'accepted');
		assert.deepEqual(seen, ['promptable', 'unsupported', 'promptable', 'installed']);
	});

	test('a second tap while it is up gets the first one\'s answer, and opens nothing more', async () => {
		const { win, install } = tracked();
		const event = promptEvent('accepted');
		win.fire('beforeinstallprompt', event);
		const first = install.prompt();
		const second = install.prompt();
		event.answer();
		assert.deepEqual(await Promise.all([first, second]), ['accepted', 'accepted']);
		assert.equal(event.prompts, 1);
	});

	test('an older browser answers from userChoice', async () => {
		const { win, install } = tracked();
		const event = promptEvent('dismissed', { legacy: true });
		win.fire('beforeinstallprompt', event);
		const asked = install.prompt();
		event.answer();
		assert.equal(await asked, 'dismissed');
	});

	test('with no event kept, or a browser that refuses, there is none: the caller is told', async () => {
		const none = tracked();
		assert.equal(await none.install.prompt(), 'unavailable');

		const { win, install } = tracked();
		win.fire('beforeinstallprompt', promptEvent('accepted', { refuse: true }));
		assert.equal(await install.prompt(), 'unavailable');
		assert.equal(install.state, 'unsupported');
	});
});

describe('the page\'s own offer', () => {
	const now = Date.UTC(2027, 0, 2);
	const day = 24 * 60 * 60_000;

	test('waits three seconds, and "Not now" holds for fourteen days', () => {
		assert.equal(INSTALL_QUIET_MS, 3_000);
		assert.equal(INSTALL_SNOOZE_MS, 14 * day);
	});

	test('only what can be installed is offered', () => {
		assert.equal(shouldOfferInstall('promptable', {}, now), true);
		assert.equal(shouldOfferInstall('manual-ios', {}, now), true);
		assert.equal(shouldOfferInstall('installed', {}, now), false);
		assert.equal(shouldOfferInstall('unsupported', {}, now), false);
	});

	test('"Not now" is asked again after fourteen days, not before', () => {
		assert.equal(shouldOfferInstall('promptable', { dismissedAt: now }, now), false);
		assert.equal(shouldOfferInstall('promptable', { dismissedAt: now - 13 * day }, now), false);
		assert.equal(shouldOfferInstall('manual-ios', { dismissedAt: now - 14 * day + 1 }, now), false);
		assert.equal(shouldOfferInstall('manual-ios', { dismissedAt: now - 14 * day }, now), true);
		assert.equal(shouldOfferInstall('promptable', { dismissedAt: now - 30 * day }, now), true);
	});

	test('a "Not now" from the future (the clock was set back) does not hide it for ever', () => {
		assert.equal(shouldOfferInstall('promptable', { dismissedAt: now + 400 * day }, now), true);
	});

	test('after an install it is never offered again, even where the browser could', () => {
		assert.equal(shouldOfferInstall('promptable', { installedAt: now - 300 * day }, now), false);
		assert.equal(shouldOfferInstall('manual-ios', { installedAt: now - 1, dismissedAt: now - 30 * day }, now), false);
	});

	test('what the browser kept is read whatever it holds', () => {
		assert.deepEqual(readInstallMemory(JSON.stringify({ dismissedAt: now })), { dismissedAt: now, installedAt: undefined });
		assert.deepEqual(readInstallMemory(JSON.stringify({ dismissedAt: now, installedAt: now + 1 })), { dismissedAt: now, installedAt: now + 1 });
		for (const raw of [null, undefined, '', 'not json', '42', '[]', JSON.stringify({ dismissedAt: 'yesterday', installedAt: null })]) {
			assert.deepEqual(readInstallMemory(raw), { dismissedAt: undefined, installedAt: undefined }, String(raw));
		}
		assert.equal(shouldOfferInstall('promptable', readInstallMemory('not json'), now), true);
	});
});
