/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// getvolt.dev/connect: Volt, straight away. The page is Volt's own frame (rail, sidebar, the
// empty workbench) with one card over it that connects to your computer; once the computer's
// workbench has loaded over the peer connection, it takes the whole window and the frame goes.
//
//   /connect             your computer: the one this browser is paired with, when it is online
//   /connect#v=1&d=…     a QR code's link: pair, then open it (kept in this tab, then `#pair`)
//   /connect#d=<id>      one computer (the account page's Launch)

import { b64u } from '../shared/bytes.mjs';
import { parsePairingFragment } from '../shared/handshake.mjs';
import { controlPlaneProof, sign } from '../shared/identity.mjs';
import { api, ApiError, type IAccountDevice, type IUser } from './api';
import { ago, h, replace } from './dom';
import { API_BASE, APP_PATH } from './env';
import { RemoteSession, signaling, stopSignaling } from './session';
import { clearSessionData, deviceIdentity, forgetComputer, type IDeviceIdentity, type IKnownComputer, knownComputers, resetIdentity, saveComputer, setStorageScope } from './storage';
import { forgetKept, mark, mountWorkbench, type IWorkbenchView } from './workbench';

const TICKET_KEY = 'volt-web.ticket';
const RETURN_KEY = 'volt-web.return';
const LAST_KEY = 'volt-web.last-computer';
/** Who was signed in here last (name, picture, id): a launch starts as them, and the site confirms it behind the launch. */
const ACCOUNT_KEY = 'volt-web.account';
/** The device key the site already has on the account: it is not registered again before every launch. */
const REGISTERED_KEY = 'volt-web.registered';
const PAIR_HASH = '#pair';

//#region What this browser remembers and may use

function rememberedAccount(): IUser | undefined {
	try {
		const saved = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null') as IUser | null;
		return saved && typeof saved.id === 'string' && saved.id ? saved : undefined;
	} catch {
		return undefined;
	}
}

function rememberAccount(user: IUser | undefined): void {
	try {
		if (user) {
			localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ id: user.id, email: user.email, name: user.name, image: user.image ?? null }));
		} else {
			localStorage.removeItem(ACCOUNT_KEY);
			localStorage.removeItem(REGISTERED_KEY);
		}
	} catch {
		// no storage here (a private window may refuse it): every launch asks the site first
	}
}

/** This page shown as an installed app (its own window, no browser bars). */
const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

/**
 * Asks the browser not to clear Volt's files on its own, without ever showing a prompt: only when
 * it already says yes (Chrome and Safari decide by themselves from how the site is used), or the
 * page is an installed app. Firefox asks the person, so there it is theirs to start (the account menu).
 * A browser without the Storage API keeps files as long as it sees fit.
 */
async function keepStorageQuietly(): Promise<void> {
	try {
		const storage = navigator.storage;
		if (typeof storage?.persist !== 'function' || typeof storage.persisted !== 'function' || await storage.persisted()) {
			return;
		}
		const state = await navigator.permissions?.query({ name: 'persistent-storage' as PermissionName }).then(status => status.state, () => undefined);
		if (state === 'granted' || (standalone() && state !== 'prompt')) {
			await storage.persist();
		}
	} catch {
		// the browser's to decide
	}
}

function megabytes(bytes: number): string {
	return bytes >= 1024 * 1024 * 1024 ? `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

//#endregion

//#region Icons

const ICONS = {
	bolt: '<svg viewBox="332 236 360 552" aria-hidden="true"><path fill="currentColor" d="M561.9,243.1 L336.4,525.2 A13,13 0 0 0 345.0,546.2 L476.0,561.9 A8,8 0 0 1 482.9,571.6 L439.2,770.0 A13,13 0 0 0 462.1,780.9 L687.6,498.8 A13,13 0 0 0 679.0,477.8 L548.0,462.1 A8,8 0 0 1 541.1,452.4 L584.8,254.0 A13,13 0 0 0 561.9,243.1 Z"/></svg>',
	chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>',
	branch: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7a2.5 2.5 0 0 0 2.5 2.5h7M18 15.5V6"/></svg>',
	clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
	chart: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 16v-4M12 16V8M16 16v-6"/></svg>',
	gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
	search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
	laptop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>',
	qr: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="7" y="7" width="4" height="4" rx=".5"/><rect x="13" y="13" width="4" height="4" rx=".5"/><path d="M13 7h4v4M7 13v4h4"/></svg>',
	check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
	circle: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/></svg>',
	loading: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5a7.5 7.5 0 1 1-7.5 7.5"/></svg>',
	error: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m9 9 6 6M15 9l-6 6"/></svg>',
	inbox: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13h5l1.5 2.5h5L16 13h5"/><path d="M5.5 5h13L21 13v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18v-5z"/></svg>',
	library: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4v16M9.5 4v16M14 4.5l5 15"/></svg>',
	extensions: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="10" width="6" height="6" rx="1"/><rect x="10" y="16" width="6" height="4" rx="1"/><rect x="4" y="16" width="6" height="4" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/></svg>',
	refresh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4h-4"/></svg>',
	arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
	download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
	google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3a7.2 7.2 0 0 1-10.8-3.8h-4v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1A7.2 7.2 0 0 1 12 4.8z"/></svg>',
};

function icon(name: keyof typeof ICONS, className = 'ico'): HTMLElement {
	const span = h('span', { class: className });
	span.innerHTML = ICONS[name];
	return span;
}

//#endregion

//#region The frame

interface IFrame {
	readonly root: HTMLElement;
	readonly card: HTMLElement;
	readonly stage: HTMLElement;
	readonly sidebarStatus: HTMLElement;
	readonly avatar: HTMLElement;
	/** The quiet "Connecting…" status of a reload (no card). */
	readonly boot: HTMLElement;
	readonly toast: HTMLElement;
}

/**
 * Volt's agent window, drawn in CSS: rail, sidebar with a draft, the empty chat with its composer,
 * the status bar. It stands where the computer's workbench will be, in its colors, until it loads.
 */
function frame(): IFrame {
	const card = h('section', { class: 'connect-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connect-title' });
	const sidebarStatus = h('div', { class: 'sb-empty' });
	const avatar = h('button', { class: 'rail-avatar', type: 'button', 'aria-label': 'Account', 'aria-haspopup': 'menu' });
	const rail = h('nav', { class: 'rail', 'aria-hidden': 'true' },
		h('div', { class: 'rail-top' }, icon('inbox', 'rail-ico'), icon('chat', 'rail-ico active'), icon('branch', 'rail-ico'), icon('clock', 'rail-ico'), icon('library', 'rail-ico'), icon('chart', 'rail-ico'), icon('extensions', 'rail-ico')),
		h('div', { class: 'rail-bottom' }, icon('refresh', 'rail-ico'), icon('gear', 'rail-ico')));
	const sidebar = h('aside', { class: 'sb', 'aria-hidden': 'true' },
		h('div', { class: 'sb-head' }, icon('bolt', 'sb-bolt'), h('span', null, 'VOLT'), h('span', { class: 'sb-nav' }, '←  →')),
		h('div', { class: 'sb-search' }, icon('search', 'ico'), h('span', null, 'Search'), h('span', { class: 'sb-tools' }, h('i'), h('i'), h('i'), h('i'))),
		h('div', { class: 'sb-section' }, h('span', { class: 'sb-chev' }, '⌄'), 'Draft'),
		h('div', { class: 'sb-row' }, icon('chat', 'ico'), h('span', null, 'New Agent'), h('span', { class: 'sb-chip' }, 'Draft')),
		sidebarStatus);
	const chips = ['Select project', 'No branch', 'This machine', 'Full access'].map(text => h('span', { class: 'sk-chip' }, text, h('span', { class: 'sk-caret' }, '⌄')));
	const composer = h('div', { class: 'sk-composer' },
		h('div', { class: 'sk-placeholder' }, 'Plan, Build, / for skills, @ for context'),
		h('div', { class: 'sk-composer-row' },
			h('span', { class: 'sk-round' }, '+'),
			h('span', { class: 'sk-model sk' }),
			h('span', { class: 'sk-grow' }),
			h('span', { class: 'sk-dot' }), h('span', { class: 'sk-dot' }),
			h('span', { class: 'sk-send' })));
	const main = h('main', { class: 'wb-main', 'aria-hidden': 'true' },
		h('div', { class: 'wb-title' }, h('span', null, 'New Agent'), h('span', { class: 'wb-title-tools' }, h('i'), h('i'), h('i'), h('i'))),
		h('div', { class: 'wb-watermark' }, icon('bolt', 'wb-bolt')),
		h('div', { class: 'sk-center' },
			h('div', { class: 'sk-chips' }, ...chips),
			composer,
			h('div', { class: 'sk-pills' }, h('span', { class: 'sk-pill' }, 'Plan New Idea'), h('span', { class: 'sk-pill' }, 'Multitask')),
			h('div', { class: 'sk-recent' }, h('span', { class: 'sk-label' }, 'Recent projects'), h('span', { class: 'sk-line sk' }), h('span', { class: 'sk-line short sk' }))),
		h('div', { class: 'wb-status' }, h('span', { class: 'sk-line tiny sk' }), h('span', { class: 'sk-grow' }), h('span', { class: 'sk-line tiny sk' })));
	const boot = h('div', { class: 'boot', role: 'status', hidden: true });
	const toast = h('div', { class: 'toast', role: 'status', hidden: true });
	const stage = h('div', { class: 'stage' });
	const root = h('div', { class: 'site' },
		h('div', { class: 'wb' }, h('div', { class: 'rail-col' }, rail, avatar), sidebar, main),
		h('div', { class: 'boot-bar', 'aria-hidden': 'true' }),
		boot,
		h('div', { class: 'scrim' }, card),
		stage,
		toast);
	return { root, card, stage, sidebarStatus, avatar, boot, toast };
}

//#endregion

export async function startSite(root: HTMLElement): Promise<void> {
	mark('start');
	document.documentElement.classList.add('site-doc');
	const ui = frame();
	replace(root, ui.root);

	let user: IUser | undefined;
	let identity: IDeviceIdentity | undefined;
	let session: RemoteSession | undefined;
	let view: IWorkbenchView | undefined;
	let offPresence: (() => void) | undefined;
	let turn = 0;
	/** The computer this browser opened last is opened at once, when the page starts and no other is asked for. */
	let openedLast = false;

	// Other tabs of this page: signing out in one signs all of them out, and an update one of them
	// applied is every tab's (a tab left on the old page would talk to the new worker).
	const tabs = typeof BroadcastChannel === 'function' ? new BroadcastChannel('volt-web') : undefined;
	tabs?.addEventListener('message', event => {
		if (event.data?.type === 'signed-out') {
			user = undefined;
			leave();
			stopSignaling();
			void render();
		} else if (event.data?.type === 'reload') {
			location.reload();
		}
	});

	// Where the browser offers to install a site as an app, it says so once: kept for the account menu.
	let installPrompt: { prompt(): Promise<unknown> } | undefined;
	addEventListener('beforeinstallprompt', event => {
		event.preventDefault();
		installPrompt = event as unknown as { prompt(): Promise<unknown> };
	});
	addEventListener('appinstalled', () => { installPrompt = undefined; });

	//#region Card

	const setCard = (...children: (Node | null)[]) => {
		replace(ui.card, ...children);
		ui.root.classList.remove('live', 'quiet');
		ui.boot.hidden = true;
		ui.card.classList.remove('enter', 'busy');
		void ui.card.offsetWidth;
		ui.card.classList.add('enter');
	};
	const title = (text: string, lede?: string | Node) => [
		h('div', { class: 'cc-progress', 'aria-hidden': 'true' }),
		h('div', { class: 'cc-head' }, icon('bolt', 'cc-bolt'), h('h1', { id: 'connect-title', class: 'cc-title' }, text)),
		lede ? h('p', { class: 'cc-lede' }, lede) : null,
	];
	const sidebar = (text: string) => replace(ui.sidebarStatus, h('span', { class: 'sb-dot' }), text);

	//#endregion

	//#region Account

	const drawAvatar = () => {
		replace(ui.avatar, user?.image
			? h('img', { src: user.image, alt: '', referrerpolicy: 'no-referrer' })
			: h('span', null, (user?.name || user?.email || '?').slice(0, 1).toUpperCase()));
		ui.avatar.hidden = !user;
	};
	let menu: HTMLElement | undefined;
	const closeMenu = () => { menu?.remove(); menu = undefined; };
	/** The account menu, beside a button at `anchor` (page coordinates): the frame's avatar or the workbench's. */
	const openAccountMenu = (anchor: DOMRect) => {
		if (menu) {
			closeMenu();
			return;
		}
		const item = (label: string, run: () => void) => h('button', { class: 'acct-item', type: 'button', role: 'menuitem', onclick: () => { closeMenu(); run(); } }, label);
		// What this browser keeps of Volt, where it can say.
		const kept = h('div', { class: 'acct-kept', hidden: true });
		const storage = navigator.storage;
		if (typeof storage?.estimate === 'function') {
			void Promise.all([storage.estimate(), typeof storage.persisted === 'function' ? storage.persisted().catch(() => false) : false]).then(([estimate, persisted]) => {
				if (!estimate.usage) {
					return;
				}
				replace(kept,
					h('span', null, `Kept in this browser: ${megabytes(estimate.usage)}`),
					h('span', { class: 'acct-kept-note' }, persisted ? 'The browser clears it only when you do.' : 'The browser may clear it when it needs room.'));
				kept.hidden = false;
			}, () => undefined);
		}
		menu = h('div', { class: 'acct-menu', role: 'menu' },
			h('div', { class: 'acct-who' }, h('strong', null, user?.name ?? ''), h('span', null, user?.email ?? '')),
			session ? item('Switch computer', () => { history.replaceState(null, '', APP_PATH); void home(true); }) : null,
			item('Manage devices', () => location.assign('/account')),
			installPrompt && !standalone() ? item('Install Volt', () => { void installPrompt?.prompt().catch(() => undefined); installPrompt = undefined; }) : null,
			kept,
			typeof storage?.persist === 'function' && !standalone() ? item('Keep Volt\'s files in this browser', () => void keepStorage()) : null,
			item('Clear kept files', () => void clearKept()),
			item('Sign out', () => void signOut()));
		menu.style.left = `${Math.round(anchor.right + 8)}px`;
		menu.style.bottom = `${Math.max(8, Math.round(innerHeight - anchor.bottom))}px`;
		ui.root.append(menu);
		(menu.querySelector('.acct-item') as HTMLElement | null)?.focus();
	};

	/** The person asked: the browser may ask them in turn (Firefox does), or decide by itself. */
	async function keepStorage(): Promise<void> {
		const granted = typeof navigator.storage?.persist === 'function' && await navigator.storage.persist().catch(() => false);
		notify(granted
			? 'This browser now clears Volt\'s files only when you clear them.'
			: 'This browser decides by itself when to clear Volt\'s files. Installing Volt as an app makes it keep them longer.');
	}

	async function clearKept(): Promise<void> {
		const cleared = await forgetKept('all');
		notify(cleared ? 'Kept files cleared. Volt loads them from your computer again next time.' : 'Nothing was kept for Volt in this browser.');
	}
	ui.avatar.addEventListener('click', event => {
		event.stopPropagation();
		openAccountMenu(ui.avatar.getBoundingClientRect());
	});
	document.addEventListener('click', closeMenu);
	document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); } });

	/** A button that is doing what it was asked: disabled, with a spinner, until `done()`. */
	const busy = (button: HTMLButtonElement) => {
		button.disabled = true;
		button.classList.add('loading');
		button.setAttribute('aria-busy', 'true');
		return () => {
			button.disabled = false;
			button.classList.remove('loading');
			button.removeAttribute('aria-busy');
		};
	};

	//#region Updates

	/** A line at the bottom that goes by itself. */
	const notify = (text: string) => {
		replace(ui.toast, h('span', null, text), h('button', { class: 'toast-x', type: 'button', 'aria-label': 'Dismiss', onclick: () => { ui.toast.hidden = true; } }, '×'));
		ui.toast.hidden = false;
		const shown = ui.toast.firstChild;
		setTimeout(() => { if (ui.toast.firstChild === shown) { ui.toast.hidden = true; } }, 8_000);
	};

	/**
	 * "A new version is ready": one alert, whichever part has the update. Nothing is reloaded under
	 * a person at work: the update waits until they press Reload (or open Volt the next time).
	 * `everyTab`: the page's own files or a worker changed, so the other tabs load again too.
	 */
	const offerUpdate = (apply: () => void, text = 'A new version of Volt is ready.', everyTab = true) => {
		const run = () => {
			if (everyTab) {
				tabs?.postMessage({ type: 'reload' });
			}
			apply();
		};
		replace(ui.toast,
			h('span', null, text),
			h('button', {
				class: 'btn white small', type: 'button', onclick: (event: Event) => {
					busy(event.currentTarget as HTMLButtonElement);
					// One tab applies an update at a time, where the browser can hold a lock for it.
					if (typeof navigator.locks?.request === 'function') {
						void navigator.locks.request('volt-web-update', async () => run());
					} else {
						run();
					}
				},
			}, 'Reload'),
			h('button', { class: 'toast-x', type: 'button', 'aria-label': 'Later', onclick: () => { ui.toast.hidden = true; } }, '×'));
		ui.toast.hidden = false;
	};
	// /connect's own worker keeps the page (offline too); a deploy installs a new one, which waits.
	if ('serviceWorker' in navigator) {
		void navigator.serviceWorker.register('/connect-sw.js', { scope: APP_PATH }).then(registration => {
			const offer = (worker: ServiceWorker | null) => {
				if (worker && navigator.serviceWorker.controller) {
					offerUpdate(() => {
						navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
						worker.postMessage({ type: 'skip-waiting' });
					});
				}
			};
			offer(registration.waiting);
			registration.addEventListener('updatefound', () => {
				const next = registration.installing;
				next?.addEventListener('statechange', () => { if (next.state === 'installed') { offer(next); } });
			});
			// A tab left open, or an installed app brought to the front again, still hears about deploys.
			const check = () => void registration.update().catch(() => undefined);
			setInterval(check, 30 * 60_000);
			let checkedAt = Date.now();
			document.addEventListener('visibilitychange', () => {
				if (document.visibilityState === 'visible' && Date.now() - checkedAt > 5 * 60_000) {
					checkedAt = Date.now();
					check();
				}
			});
		}, () => undefined);
	}

	//#endregion

	async function signOut(): Promise<void> {
		leave();
		stopSignaling();
		rememberAccount(undefined);
		// The computers' kept pages go with the tokens (they carry a computer's settings and its
		// connection token); Volt's program files stay, so signing in again downloads nothing.
		await Promise.all([clearSessionData().catch(() => undefined), forgetKept('pages').catch(() => undefined)]);
		await api.logout().catch(() => undefined);
		tabs?.postMessage({ type: 'signed-out' });
		location.assign('/');
	}

	async function registerDevice(id: IDeviceIdentity): Promise<void> {
		const nonce = await api.challenge();
		const sig = b64u(await sign(id.privateKey, controlPlaneProof('register', id.id, nonce)));
		await api.register({ id: id.id, publicKey: id.publicKeyText, name: id.name, kind: id.kind, platform: navigator.platform || 'web', nonce, sig });
	}

	/** Registers this browser's key on the account; a key the account removed is replaced by a new one (every computer pairs it again). */
	async function registerOrReplace(): Promise<void> {
		await registerDevice(identity!).catch(async err => {
			if (err instanceof ApiError && err.code === 'device_revoked') {
				await resetIdentity();
				identity = await deviceIdentity();
				await registerDevice(identity);
			} else {
				throw err;
			}
		});
		try {
			localStorage.setItem(REGISTERED_KEY, `${user?.id}:${identity!.id}`);
		} catch {
			// registered again next time
		}
	}

	/**
	 * A key the site already has is not registered again before the launch (two trips to the
	 * site that every launch would wait for): it is refreshed behind it, and a key the account
	 * removed meanwhile starts the page over as a new device.
	 */
	async function ensureRegistered(id: IDeviceIdentity): Promise<void> {
		let known: string | null = null;
		try {
			known = localStorage.getItem(REGISTERED_KEY);
		} catch {
			// asked every time
		}
		if (known !== `${user?.id}:${id.id}`) {
			await registerOrReplace();
			return;
		}
		const as = user?.id;
		setTimeout(() => {
			if (user?.id !== as) {
				return;
			}
			const before = identity?.id;
			void registerOrReplace().then(() => {
				if (identity?.id !== before) {
					void render();
				}
			}, () => undefined);
		}, 4_000);
	}

	/** The site's word on who is signed in, behind a launch that began as the remembered account. */
	async function confirmAccount(remembered: IUser): Promise<void> {
		try {
			const fresh = (await api.session()).user;
			if (fresh.id !== remembered.id) {
				// Someone else signed in since: this page is theirs, from the start.
				rememberAccount(fresh);
				location.reload();
				return;
			}
			rememberAccount(fresh);
			if (user?.id === fresh.id) {
				user = fresh;
				drawAvatar();
			}
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				// Signed out (here or elsewhere): what the launch began is dropped, with what was kept for it.
				rememberAccount(undefined);
				user = undefined;
				leave();
				stopSignaling();
				await forgetKept('pages').catch(() => undefined);
				void render();
			}
			// No answer (offline, the site is down): the launch goes on as the remembered account. It
			// reaches the computer only if the site's session still stands, which signaling checks.
		}
	}

	//#endregion

	//#region Sign in

	function signInCard(notice?: string): void {
		sidebar('Not signed in');
		const button = h('button', {
			class: 'btn white wide', type: 'button', onclick: () => {
				busy(button);
				if (location.hash) {
					sessionStorage.setItem(RETURN_KEY, location.hash);
				}
				location.assign(`${API_BASE}/api/auth/google/start?${new URLSearchParams({ return: APP_PATH })}`);
			},
		}, icon('google', 'ico g'), 'Continue with Google');
		const dev = h('div', { class: 'cc-dev', hidden: true });
		setCard(...title('Sign in to Volt', 'Use the Google account you signed in with in Volt on your computer.'),
			notice ? h('p', { class: 'cc-error', role: 'alert' }, notice) : null,
			h('div', { class: 'cc-actions' }, button),
			dev);
		button.focus();
		// A local dev server (the site says so; never a deployed one): sign in without Google.
		void api.config().then(config => {
			if (!config.devSignIn) {
				return;
			}
			const devButton = h('button', {
				class: 'btn ghost wide', type: 'button', onclick: async () => {
					const done = busy(devButton);
					const answer = await fetch(`${API_BASE}/api/auth/dev`, { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
					if (!answer?.ok) {
						done();
						return;
					}
					void render();
				},
			}, 'Continue with dev');
			replace(dev, h('span', { class: 'cc-dev-label' }, 'Local development'), devButton);
			dev.hidden = false;
		}, () => undefined);
	}

	//#endregion

	//#region Connecting

	function leave(): void {
		view?.dispose();
		view = undefined;
		session?.dispose();
		session = undefined;
		replace(ui.stage);
		ui.root.classList.remove('live');
	}

	const STEPS = ['Reaching your computer', 'Securing the connection', 'Loading Volt'] as const;

	/** What a browser's own error means for the person holding it. */
	const friendly = (message: string) => /ServiceWorker|service worker/i.test(message)
		? 'This browser does not let getvolt.dev run Volt (service workers are off, as in some private windows and in-app browsers). Open getvolt.dev in Safari, Chrome or Edge.'
		: message;

	/** The quiet status of a reload: a line under the frame and the thin bar on top, no card. */
	const bootStatus = (text: string | undefined) => {
		ui.boot.hidden = !text;
		if (text) {
			replace(ui.boot, h('span', { class: 'boot-spin' }), h('span', null, text));
		}
	};
	/**
	 * What a launch is waiting for, said plainly: the network when the browser has none, the site
	 * when it does not answer, else the computer. Nothing here pretends Volt works without it: the
	 * agents, terminals and files are on the computer.
	 */
	const waitingFor = (computer: IKnownComputer, link: RemoteSession['link']) => {
		if (navigator.onLine === false) {
			return 'You\'re offline. Volt connects when the network is back.';
		}
		if (link.state === 'waiting' && link.error?.code === 'signal_offline') {
			return 'Can\'t reach getvolt.dev. Trying again…';
		}
		return link.state === 'ready' ? 'Opening Volt…' : `Connecting to ${computer.name}…`;
	};
	/** Says again what the launch in progress waits for (the network came or went, the link moved on). */
	let restatus: () => void = () => undefined;
	addEventListener('online', () => restatus());
	addEventListener('offline', () => restatus());

	/**
	 * Connects to a computer this browser trusts (or is pairing with) and shows its workbench.
	 * `quiet`: a computer this browser already opened (a reload, Launch): Volt's frame with a status
	 * line instead of the card, which comes up only if something goes wrong.
	 */
	function connect(computer: IKnownComputer, pairing?: { pairId: string; secret: string }, quiet = false): void {
		const mine = ++turn;
		leave();
		localStorage.setItem(LAST_KEY, computer.id);
		if (!pairing && location.hash !== `#d=${computer.id}`) {
			history.replaceState(null, '', `${APP_PATH}#d=${computer.id}`);
		}
		sidebar(`Connecting to ${computer.name}`);
		const steps = STEPS.map(label => h('li', { class: 'step' },
			h('span', { class: 'step-mark' }, icon('circle', 'si si-todo'), icon('loading', 'si si-active'), icon('check', 'si si-done'), icon('error', 'si si-failed')),
			h('span', null, label)));
		const error = h('p', { class: 'cc-error', role: 'alert', hidden: true });
		const actions = h('div', { class: 'cc-actions', hidden: true });
		setCard(...title(pairing ? `Pairing with ${computer.name}` : `Connecting to ${computer.name}`, pairing ? 'This browser is added to your computer, then Volt opens here.' : 'A direct, encrypted connection to your computer.'),
			h('ol', { class: 'steps' }, ...steps), error, actions);
		let failed = false;
		// Once something failed, the rows stay as they were when it did (a link coming up later changes nothing).
		const stepTo = (index: number) => !failed && steps.forEach((step, i) => { step.dataset.state = i < index ? 'done' : i === index ? 'active' : 'todo'; });
		stepTo(0);
		ui.card.classList.add('busy');
		if (quiet) {
			ui.root.classList.add('quiet');
			bootStatus(`Connecting to ${computer.name}…`);
		}

		const identityNow = identity!;
		const active = session = new RemoteSession({ identity: identityNow, computer, pairing, client: false });
		/** `at`: the row that failed, when it is not the one in progress (the browser refusing to load Volt is the last). */
		const fail = (message: string, retry = true, at?: number) => {
			if (mine !== turn) {
				return;
			}
			failed = true;
			ui.card.classList.remove('busy');
			// A quiet reload that went wrong shows the card after all, with what happened.
			ui.root.classList.remove('quiet');
			bootStatus(undefined);
			steps.forEach((step, i) => {
				if (at === undefined ? step.dataset.state === 'active' : i === at) {
					step.dataset.state = 'failed';
				} else if (at !== undefined && step.dataset.state === 'active') {
					step.dataset.state = 'todo';
				}
			});
			error.hidden = false;
			error.textContent = friendly(message);
			actions.hidden = false;
			replace(actions,
				retry ? h('button', { class: 'btn white', type: 'button', onclick: () => connect(computer) }, 'Try again') : null,
				h('button', { class: 'btn ghost', type: 'button', onclick: () => { history.replaceState(null, '', APP_PATH); void home(); } }, 'Your computers'));
			sidebar(`${computer.name}: not connected`);
		};
		let saved = false;
		/** The workbench drew itself in its frame; it takes the window once the connection is up too. */
		let drawn = false;
		const reveal = () => {
			// Only a connected workbench is shown: a connection proves the account and this browser to
			// the computer, and a workbench without one has nothing of the computer's to show.
			if (mine !== turn || !drawn || active.link.state !== 'ready' || ui.root.classList.contains('live')) {
				return;
			}
			steps.forEach(step => { step.dataset.state = 'done'; });
			ui.card.classList.remove('busy');
			document.title = `${computer.name} · Volt`;
			const frameElement = view?.element.querySelector('iframe');
			if (frameElement) {
				addWorkbenchAvatar(frameElement, () => mine === turn);
			}
			// Let the workbench paint its first frame, then hand it the window.
			setTimeout(() => {
				if (mine === turn) {
					ui.root.classList.add('live');
					ui.root.classList.remove('quiet');
					bootStatus(undefined);
					mark('live');
					// Volt is in use here: where the browser keeps a site's files by its own judgment, ask it to.
					void keepStorageQuietly();
				}
			}, 150);
		};
		restatus = () => {
			if (mine === turn && quiet && !failed && !ui.root.classList.contains('live')) {
				bootStatus(waitingFor(computer, active.link));
			}
		};
		restatus();
		active.link.onState(state => {
			if (mine !== turn) {
				return;
			}
			restatus();
			if (state === 'handshake') {
				stepTo(1);
			} else if (state === 'ready') {
				stepTo(2);
				reveal();
				if (pairing && !saved) {
					saved = true;
					sessionStorage.removeItem(TICKET_KEY);
					void saveComputer({ ...active.computer, id: computer.id, publicKey: computer.publicKey });
					history.replaceState(null, '', `${APP_PATH}#d=${computer.id}`);
				}
			} else if (state === 'failed' || (state === 'waiting' && active.link.error && ['not_paired', 'offline', 'rate_limited', 'untrusted'].includes(active.link.error.code))) {
				const code = active.link.error?.code;
				if (code === 'revoked' || code === 'not_paired') {
					void forgetComputer(computer.id);
				}
				if (code === 'unauthorized') {
					rememberAccount(undefined);
					user = undefined;
					void render();
					return;
				}
				if (pairing) {
					sessionStorage.removeItem(TICKET_KEY);
				}
				fail(active.link.error?.message ?? 'Could not reach your computer.', code !== 'revoked' && code !== 'not_paired' && !pairing);
			}
		});

		view = mountWorkbench(active, () => { history.replaceState(null, '', APP_PATH); void home(); }, {
			embedded: true,
			onLoaded: () => {
				drawn = true;
				reveal();
			},
			onError: message => fail(message, !/ServiceWorker|service worker/i.test(message), STEPS.length - 1),
			onUpdateReady: apply => offerUpdate(apply),
			// The computer's Volt changed under a workbench in use: its own frame loads again, on request.
			onMachineUpdate: (reason, apply) => offerUpdate(() => { ui.toast.hidden = true; apply(); },
				reason === 'build' ? `Volt on ${computer.name} was updated.` : `Volt on ${computer.name} changed.`, false),
			onStorageFull: () => notify('This browser has no room to keep more of Volt. It still works, and loads the rest from your computer each time.'),
		});
		replace(ui.stage, view.element);
		active.start();
	}

	/**
	 * The account button at the bottom of the loaded workbench's rail, as Volt shows it on the
	 * desktop: the page is this site's (same origin), so the button goes into it, and comes back
	 * when the workbench redraws its rail. It opens this page's account menu.
	 */
	function addWorkbenchAvatar(frameElement: HTMLIFrameElement, current: () => boolean): void {
		const place = () => {
			const doc = frameElement.contentDocument;
			const bottom = doc?.querySelector('.volt-agent-activity-bar-bottom');
			if (!doc || !bottom || bottom.querySelector('.volt-web-account')) {
				return;
			}
			const button = doc.createElement('button');
			button.className = 'volt-agent-activity-item volt-web-account';
			button.type = 'button';
			const label = `${user?.name || user?.email || 'Account'} (getvolt.dev)`;
			button.setAttribute('aria-label', label);
			button.title = label;
			button.setAttribute('aria-haspopup', 'menu');
			button.style.cssText = 'display:grid;place-items:center;padding:0;border:0;background:none;cursor:pointer';
			if (user?.image) {
				const img = doc.createElement('img');
				img.src = user.image;
				img.alt = '';
				img.referrerPolicy = 'no-referrer';
				img.style.cssText = 'width:22px;height:22px;border-radius:50%;object-fit:cover';
				button.append(img);
			} else {
				const letter = doc.createElement('span');
				letter.textContent = (user?.name || user?.email || '?').slice(0, 1).toUpperCase();
				letter.style.cssText = 'width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:#2a2a2a;color:#e7e7e7;font:600 11px/1 system-ui';
				button.append(letter);
			}
			button.addEventListener('click', event => {
				event.stopPropagation();
				const inner = button.getBoundingClientRect();
				const outer = frameElement.getBoundingClientRect();
				openAccountMenu(new DOMRect(outer.left + inner.left, outer.top + inner.top, inner.width, inner.height));
			});
			doc.addEventListener('click', closeMenu);
			bottom.append(button);
		};
		place();
		// The workbench redraws its rail now and then (layout changes, a reload of the window's parts).
		const timer = setInterval(() => (current() ? place() : clearInterval(timer)), 2000);
	}

	//#endregion

	//#region Your computers

	function pairSteps(): HTMLElement {
		const input = h('input', { class: 'cc-input', placeholder: 'Paste the pairing link', 'aria-label': 'Pairing link', spellcheck: 'false', autocomplete: 'off' });
		const linkError = h('p', { class: 'cc-error', role: 'alert', hidden: true });
		const open = () => {
			const value = input.value.trim();
			const fragment = value.includes('#') ? value.slice(value.indexOf('#')) : '';
			if (!parsePairingFragment(fragment)) {
				linkError.hidden = false;
				linkError.textContent = 'That is not a Volt pairing link. Copy it again from Volt on your computer.';
				return;
			}
			// Working on it: the button spins and takes no second click until the pairing card is up.
			busy(openButton);
			input.disabled = true;
			sessionStorage.setItem(TICKET_KEY, fragment);
			history.replaceState(null, '', `${APP_PATH}${PAIR_HASH}`);
			void render();
		};
		const openButton = h('button', { class: 'btn white', type: 'button', onclick: open }, 'Open');
		input.addEventListener('keydown', event => { if (event.key === 'Enter' && !openButton.disabled) { open(); } });
		const scan = 'BarcodeDetector' in window ? h('button', { class: 'btn ghost', type: 'button', onclick: () => void scanQr() }, icon('qr', 'ico'), 'Scan QR') : null;
		return h('div', { class: 'cc-pair' },
			h('ol', { class: 'howto' },
				h('li', null, h('span', { class: 'num' }, '1'), h('div', null, h('strong', null, 'Open Volt on your computer'), h('span', null, 'Sign in with ', h('b', null, user?.email ?? 'this Google account'), '. ', h('a', { href: '/download' }, 'Download Volt')))),
				h('li', null, h('span', { class: 'num' }, '2'), h('div', null, h('strong', null, 'Click your picture, then Connect a device'), h('span', null, 'Scan the QR code with this device’s camera.')))),
			h('div', { class: 'cc-row' }, input, openButton, scan),
			linkError);
	}

	async function scanQr(): Promise<void> {
		const video = h('video', { class: 'scan-video', playsinline: true, muted: true });
		const close = h('button', { class: 'btn ghost', type: 'button' }, 'Cancel');
		const sheet = h('div', { class: 'scan-sheet' }, video, h('p', { class: 'cc-lede' }, 'Point the camera at the QR code in Volt on your computer.'), close);
		ui.root.append(sheet);
		let stream: MediaStream | undefined;
		let stopped = false;
		const stop = () => { stopped = true; stream?.getTracks().forEach(track => track.stop()); sheet.remove(); };
		close.addEventListener('click', stop);
		try {
			stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
			video.srcObject = stream;
			await video.play();
			const Detector = (window as unknown as { BarcodeDetector: new (o: object) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
			const detector = new Detector({ formats: ['qr_code'] });
			while (!stopped) {
				const found = (await detector.detect(video).catch(() => []))[0]?.rawValue;
				if (found) {
					stop();
					const at = found.indexOf('#');
					if (at >= 0 && parsePairingFragment(found.slice(at))) {
						sessionStorage.setItem(TICKET_KEY, found.slice(at));
						history.replaceState(null, '', `${APP_PATH}${PAIR_HASH}`);
						void render();
					} else if (/^https?:\/\//.test(found)) {
						location.assign(found);
					}
					return;
				}
				await new Promise(resolve => setTimeout(resolve, 200));
			}
		} catch {
			stop();
		}
	}

	/** `list`: show the computers even when one could be opened at once (Switch computer). */
	async function home(list = false): Promise<void> {
		const mine = ++turn;
		leave();
		document.title = 'Volt';
		const [account, known] = await Promise.all([api.devices(), knownComputers()]);
		if (mine !== turn) {
			return;
		}
		const desktops = account.filter(device => device.kind === 'desktop' && !device.revokedAt);
		const trusted = (device: IAccountDevice) => known.find(computer => computer.id === device.id && computer.publicKey === device.publicKey);
		const ready = desktops.filter(device => device.online && trusted(device));
		const last = localStorage.getItem(LAST_KEY);
		// One computer this browser can open, and it is on: open it.
		const pick = list ? undefined : ready.find(device => device.id === last) ?? (ready.length === 1 ? ready[0] : undefined);
		if (pick) {
			connect(trusted(pick)!, undefined, true);
			return;
		}
		const rows = desktops.map(device => {
			const computer = trusted(device);
			const state = !computer ? 'Not paired with this browser' : device.online ? 'Online' : `Offline · seen ${ago(device.lastSeenAt)}`;
			return h('li', { class: `pc ${device.online ? 'on' : ''}` },
				h('span', { class: 'pc-ico' }, icon('laptop', 'ico'), h('span', { class: 'pc-dot' })),
				h('span', { class: 'pc-text' }, h('strong', null, device.name), h('span', null, state)),
				computer && device.online ? h('button', { class: 'btn white small', type: 'button', onclick: (event: Event) => { busy(event.currentTarget as HTMLButtonElement); connect(computer); } }, 'Connect', icon('arrow', 'ico')) : null);
		});
		const anyTrusted = desktops.some(device => trusted(device));
		sidebar(desktops.length ? 'No computer connected' : 'No computer yet');
		setCard(
			...title(desktops.length ? 'Connect your computer' : 'No computer connected', 'Your agents, chats and files stay on your computer. Volt opens here over a direct, encrypted connection.'),
			rows.length ? h('ul', { class: 'pcs' }, ...rows) : null,
			anyTrusted && !ready.length ? h('p', { class: 'cc-note' }, 'Open Volt on your computer: this page connects as soon as it is online.') : null,
			!anyTrusted ? pairSteps() : h('details', { class: 'cc-more' }, h('summary', null, 'Add another computer'), pairSteps()),
			desktops.length ? null : h('a', { class: 'cc-download', href: '/download' }, icon('download', 'ico'), 'Download Volt for Mac, Windows or Linux'));
		// A computer coming online connects by itself.
		if (identity) {
			const signal = signaling(identity);
			const onPresence = () => { if (mine === turn) { void home(); } };
			signal.presenceListeners.add(onPresence);
			offPresence?.();
			offPresence = () => signal.presenceListeners.delete(onPresence);
		}
	}

	async function pair(): Promise<void> {
		const ticket = parsePairingFragment(sessionStorage.getItem(TICKET_KEY) ?? '');
		if (!ticket) {
			history.replaceState(null, '', APP_PATH);
			return home();
		}
		const claimError = (message: string) => {
			sessionStorage.removeItem(TICKET_KEY);
			setCard(...title(`Pairing with ${ticket.name}`), h('p', { class: 'cc-error', role: 'alert' }, message),
				h('div', { class: 'cc-actions' }, h('button', { class: 'btn white', type: 'button', onclick: () => { history.replaceState(null, '', APP_PATH); void home(); } }, 'Your computers')));
		};
		try {
			const claim = await api.claim(ticket.pairId, identity!.id);
			if (claim.desktop.id !== ticket.desktopId || claim.desktop.publicKey !== ticket.desktopKey) {
				return claimError('This code does not match the computer on your account. Nothing was sent to it. Make a new code in Volt.');
			}
			if (!claim.online) {
				return claimError(`${ticket.name} is not online. Open Volt on it, then scan a new code.`);
			}
		} catch (err) {
			return claimError(err instanceof Error ? err.message : String(err));
		}
		connect({ id: ticket.desktopId, publicKey: ticket.desktopKey, name: ticket.name, pairedAt: Date.now() }, { pairId: ticket.pairId, secret: ticket.secret });
	}

	//#endregion

	async function render(): Promise<void> {
		offPresence?.();
		offPresence = undefined;
		// Back from signing in: where the page was before it left.
		const back = !location.hash ? sessionStorage.getItem(RETURN_KEY) : null;
		sessionStorage.removeItem(RETURN_KEY);
		if (back && /^#(?:pair|d=[A-Za-z0-9_-]{22}|v=.*)$/.test(back)) {
			history.replaceState(null, '', `${APP_PATH}${back}`);
		}
		// A QR code's link: the secret leaves the address bar and the history at once.
		if (location.hash.length > 1 && parsePairingFragment(location.hash)) {
			sessionStorage.setItem(TICKET_KEY, location.hash);
			history.replaceState(null, '', `${APP_PATH}${PAIR_HASH}`);
		}
		const params = new URLSearchParams(location.search);
		const authError = params.get('auth_error');
		if (!user) {
			const remembered = authError ? undefined : rememberedAccount();
			if (remembered) {
				// Who was signed in here last: the launch starts as them at once, and the site says
				// whether that still holds behind it. Nothing of the computer's is shown before a
				// connection is up, and a connection needs the site's session too.
				user = remembered;
				setStorageScope(user.id);
				void confirmAccount(remembered);
			} else {
				try {
					user = (await api.session()).user;
					setStorageScope(user.id);
					rememberAccount(user);
				} catch (err) {
					leave();
					drawAvatar();
					signInCard(authError ? 'Google sign-in did not finish. Try again.' : err instanceof ApiError && err.status !== 401 ? err.message : undefined);
					return;
				}
			}
		}
		drawAvatar();
		try {
			identity = await deviceIdentity();
			await ensureRegistered(identity);
			if (location.hash === PAIR_HASH) {
				await pair();
				return;
			}
			const chosen = /^#d=([A-Za-z0-9_-]{22})$/.exec(location.hash)?.[1];
			if (chosen) {
				const computer = (await knownComputers()).find(known => known.id === chosen);
				if (computer) {
					connect(computer, undefined, true);
					return;
				}
				history.replaceState(null, '', APP_PATH);
			}
			// No computer asked for (an installed app starts here): the one this browser opened last,
			// at once. Whether it is on shows as the connection comes up, or does not.
			if (!openedLast && !location.hash) {
				openedLast = true;
				const last = localStorage.getItem(LAST_KEY);
				const computer = last ? (await knownComputers()).find(known => known.id === last) : undefined;
				if (computer?.environment?.token) {
					connect(computer, undefined, true);
					return;
				}
			}
			openedLast = true;
			await home();
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				rememberAccount(undefined);
				user = undefined;
				return render();
			}
			setCard(...title('Something went wrong', err instanceof Error ? err.message : String(err)),
				h('div', { class: 'cc-actions' }, h('button', { class: 'btn white', type: 'button', onclick: () => void render() }, 'Try again')));
		}
	}

	addEventListener('hashchange', () => {
		const hash = location.hash;
		if (hash.length > 1 && (parsePairingFragment(hash) || /^#d=/.test(hash))) {
			void render();
		}
	});
	await render();
}
