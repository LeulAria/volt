/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Volt Web: sign in, pair this browser with a computer by its QR code, then use Volt on that
// computer over a direct connection.
//
// On a Volt Web server:
//   /            the account's computers and devices
//   /pair#…      the link a QR code holds
//   /c/<id>      Volt on one computer (Volt's own client)
//
// On getvolt.dev (`npm run build:site`), one page:
//   /connect             the account's computers and devices
//   /connect#v=1&d=…     the link a QR code holds (kept in this tab, then `#pair`)
//   /connect#d=<id>      the computer's real workbench, over the connection (the account page's Launch)

import { b64u } from '../shared/bytes.mjs';
import { parsePairingFragment } from '../shared/handshake.mjs';
import { controlPlaneProof, sign } from '../shared/identity.mjs';
import { api, ApiError, type IAccountDevice, type IUser } from './api';
import { ago, clear, h, replace } from './dom';
import { API_BASE, APP_PATH, SITE } from './env';
import { mountRemote } from './remote/index';
import { RemoteSession, signaling, stopSignaling } from './session';
import { clearSessionData, deviceIdentity, forgetComputer, type IDeviceIdentity, type IKnownComputer, knownComputer, knownComputers, resetIdentity, saveComputer, setStorageScope } from './storage';
import { mountWorkbench } from './workbench';

const TICKET_KEY = 'volt-web.ticket';
/** Where a sign-in on the site comes back to (it always lands on `/connect`). */
const RETURN_KEY = 'volt-web.return';
const root = document.getElementById('root') as HTMLElement;

/** The page's addresses, on a Volt Web server or on the site. */
const paths = SITE
	? { home: APP_PATH, pair: `${APP_PATH}#pair`, computer: (id: string) => `${APP_PATH}#d=${id}` }
	: { home: '/', pair: '/pair', computer: (id: string) => `/c/${id}` };

type Route = { readonly kind: 'home' } | { readonly kind: 'pair' } | { readonly kind: 'remote'; readonly id: string };

/** Where the address points. A pairing link's fragment is moved into this tab's storage at once. */
function currentRoute(): Route {
	if (SITE) {
		if (location.hash.length > 1 && parsePairingFragment(location.hash)) {
			sessionStorage.setItem(TICKET_KEY, location.hash);
			history.replaceState(null, '', paths.pair);
		}
		if (location.hash === '#pair') {
			return { kind: 'pair' };
		}
		const computer = /^#d=([A-Za-z0-9_-]{22})$/.exec(location.hash);
		return computer ? { kind: 'remote', id: computer[1] } : { kind: 'home' };
	}
	if (location.pathname === '/pair') {
		if (location.hash.length > 1) {
			sessionStorage.setItem(TICKET_KEY, location.hash);
			history.replaceState(null, '', '/pair');
		}
		return { kind: 'pair' };
	}
	const computer = /^\/c\/([A-Za-z0-9_-]{22})$/.exec(location.pathname);
	return computer ? { kind: 'remote', id: computer[1] } : { kind: 'home' };
}

let user: IUser | undefined;
let session: RemoteSession | undefined;
let unmount: (() => void) | undefined;

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function navigate(path: string): void {
	history.pushState(null, '', path);
	void render();
}

function leaveRemote(): void {
	unmount?.();
	unmount = undefined;
	session?.dispose();
	session = undefined;
}

/** Puts this browser on the account's device list, proving it holds its key. Safe to repeat. */
async function registerDevice(identity: IDeviceIdentity): Promise<void> {
	const nonce = await api.challenge();
	const sig = b64u(await sign(identity.privateKey, controlPlaneProof('register', identity.id, nonce)));
	await api.register({ id: identity.id, publicKey: identity.publicKeyText, name: identity.name, kind: identity.kind, platform: navigator.platform || 'web', nonce, sig });
}

function shell(...children: (Node | null)[]): HTMLElement {
	return h('div', { class: 'app' },
		h('header', { class: 'top' },
			h('a', { class: 'brand', href: paths.home, onclick: (event: Event) => { event.preventDefault(); leaveRemote(); navigate(paths.home); } }, h('img', { src: `${APP_PATH}/volt-mark.svg`, alt: '', width: '22', height: '22' }), 'Volt'),
			user ? h('div', { class: 'account' }, h('span', { class: 'account-email', 'data-testid': 'account-email' }, user.email),
				h('button', { class: 'small', 'data-testid': 'sign-out', onclick: () => void signOut() }, 'Sign out')) : null),
		h('main', { class: 'main' }, ...children));
}

async function signOut(): Promise<void> {
	leaveRemote();
	stopSignaling();
	await clearSessionData().catch(() => undefined);
	await api.logout().catch(() => undefined);
	user = undefined;
	navigate(paths.home);
}

//#region Sign in

/** What a sign-in that came back without an account means, by the code Volt Web sends. */
const SIGN_IN_ERRORS: Record<string, string> = {
	cancelled: 'Sign-in was cancelled.',
	expired: 'That sign-in ran out. Try again.',
	failed: 'Google sign-in did not work. Try again.',
	unverified_email: 'This Google account has no verified email address.',
	not_allowed: 'This Google account is not allowed on this Volt Web. Ask whoever runs it to add you.',
	account_conflict: 'Another Google account already uses this email address on Volt Web.',
	rate_limited: 'Too many sign-ins from this network. Wait a few minutes, then try again.',
	unavailable: 'Sign-in is not set up on this Volt Web yet.',
};

/** Takes the sign-in result out of the address, so a reload does not show it again. */
function takeSignInError(): string | undefined {
	const params = new URLSearchParams(location.search);
	const code = params.get('auth_error');
	if (!code) {
		return undefined;
	}
	params.delete('auth_error');
	history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : '') + location.hash);
	return SIGN_IN_ERRORS[code] ?? SIGN_IN_ERRORS.failed;
}

function authView(notice: string | undefined, available: boolean): void {
	const failure = takeSignInError();
	// After signing in Google sends the browser back here; a pairing in progress waits in this tab.
	// The site always comes back to `/connect`: where to go from there waits in this tab too.
	const route = currentRoute();
	const returnTo = SITE ? APP_PATH : route.kind === 'pair' ? '/pair' : route.kind === 'remote' ? paths.computer(route.id) : '/';
	const button = h('button', {
		class: 'primary wide', type: 'button', 'data-testid': 'google-sign-in', disabled: !available, onclick: () => {
			button.disabled = true;
			if (SITE && location.hash) {
				sessionStorage.setItem(RETURN_KEY, location.hash);
			}
			location.assign(`${API_BASE}/api/auth/google/start?${new URLSearchParams({ return: returnTo })}`);
		},
	}, 'Continue with Google');
	const card = h('section', { class: 'card auth', 'data-testid': 'login-form' },
		h('h1', null, 'Login to Volt'),
		notice ? h('p', { class: 'notice' }, notice) : null,
		h('p', { class: 'lede' }, 'Your account lists your computers. Using one still takes its QR code: signing in never opens a computer by itself.'),
		button,
		h('p', { class: 'form-error', role: 'alert', 'data-testid': 'auth-error' }, failure ?? (available ? '' : SIGN_IN_ERRORS.unavailable)));
	replace(root, shell(card));
	button.focus();
}

//#endregion

//#region Home

async function homeView(): Promise<void> {
	const identity = await deviceIdentity();
	await registerDevice(identity).catch(err => {
		if (err instanceof ApiError && err.code === 'device_revoked') {
			throw err;
		}
	});
	const computers = h('section', { class: 'card', 'data-testid': 'computers' });
	const devices = h('section', { class: 'card', 'data-testid': 'devices' });
	const link = h('input', { class: 'input mono', placeholder: 'Paste a pairing link', 'aria-label': 'Pairing link', 'data-testid': 'pair-link' });
	const linkError = h('p', { class: 'form-error', role: 'alert' });
	const openLink = () => {
		const fragment = link.value.includes('#') ? link.value.slice(link.value.indexOf('#')) : '';
		if (!parsePairingFragment(fragment)) {
			linkError.textContent = 'That is not a Volt pairing link. Copy it again from your computer.';
			return;
		}
		sessionStorage.setItem(TICKET_KEY, fragment);
		navigate(paths.pair);
	};
	const pair = h('section', { class: 'card' },
		h('h2', null, 'Add a computer'),
		h('p', { class: 'lede' }, SITE
			? 'In Volt on the computer, click your picture, then Connect a device. Scan the QR code with this device\'s camera, or paste its link here. A code works once, for five minutes.'
			: 'On the computer, run volt-peer pair. Scan the QR code it shows with this device\'s camera, or paste its link here. A code works once, for five minutes.'),
		h('div', { class: 'composer' }, link, h('button', { class: 'primary', 'data-testid': 'pair-open', onclick: openLink }, 'Pair')), linkError);
	replace(root, shell(computers, pair, devices));

	const draw = async () => {
		const [account, known] = await Promise.all([api.devices(), knownComputers()]);
		const desktops = account.filter(device => device.kind === 'desktop' && !device.revokedAt);
		replace(computers, h('h2', null, 'Your computers'),
			...desktops.map(device => {
				const trusted = known.find(computer => computer.id === device.id && computer.publicKey === device.publicKey);
				return h('div', { class: 'row static', 'data-computer': device.id },
					h('span', { class: 'row-title' }, h('span', { class: `dot ${device.online ? 'working' : 'idle'}` }), device.name),
					h('span', { class: 'row-meta' }, `${device.online ? 'Online' : `Last seen ${ago(device.lastSeenAt)}`}${device.platform ? ` · ${device.platform}` : ''}`),
					trusted
						? h('button', { class: 'primary small', 'data-testid': 'connect', disabled: !device.online, onclick: () => navigate(paths.computer(device.id)) }, device.online ? 'Open' : 'Offline')
						: h('span', { class: 'row-meta row-note' }, 'Not paired with this browser yet: scan its QR code'));
			}),
			desktops.length ? null : h('p', { class: 'empty' }, SITE
				? 'No computer yet. In Volt on your computer, sign in with this Google account, then pair this device with its QR code.'
				: 'No computer yet. On your computer, run volt-peer login and volt-peer serve, then pair this device with its QR code.'));
		replace(devices, h('h2', null, 'Devices on your account'),
			...account.filter(device => !device.revokedAt).map((device: IAccountDevice) => h('div', { class: 'row static', 'data-device': device.id },
				h('span', { class: 'row-title' }, device.name, device.id === identity.id ? h('span', { class: 'badge' }, 'this device') : null),
				h('span', { class: 'row-meta' }, `${device.kind} · ${device.online ? `online${device.address ? ` from ${device.address}` : ''}` : `last seen ${ago(device.lastSeenAt)}`}`),
				h('button', {
					class: 'small danger', 'data-testid': 'remove-device', onclick: () => {
						if (confirm(`Remove ${device.name}? It is disconnected now and must be paired again to come back.`)) {
							void api.revoke(device.id).then(async () => {
								if (device.kind === 'desktop') {
									await forgetComputer(device.id);
								}
								if (device.id === identity.id) {
									await resetIdentity();
									stopSignaling();
								}
								await draw();
							});
						}
					},
				}, 'Remove'))));
	};
	await draw();
	const signal = signaling(identity);
	const refresh = () => void draw().catch(() => undefined);
	signal.presenceListeners.add(refresh);
	signal.revokedListeners.add(refresh);
	unmount = () => {
		signal.presenceListeners.delete(refresh);
		signal.revokedListeners.delete(refresh);
	};
}

//#endregion

//#region Pairing

async function pairView(): Promise<void> {
	// The secret arrives in the fragment, which is never sent to a server. It is taken out of the
	// address bar and the history at once, and kept only for this tab.
	currentRoute();
	const ticket = parsePairingFragment(sessionStorage.getItem(TICKET_KEY) ?? '');
	const status = h('p', { class: 'lede', 'data-testid': 'pair-status' });
	const error = h('p', { class: 'form-error', role: 'alert', 'data-testid': 'pair-error' });
	const card = h('section', { class: 'card', 'data-testid': 'pairing' }, h('h1', null, ticket ? `Pair with ${ticket.name}` : 'Pair a computer'), status, error,
		h('button', { class: 'small', onclick: () => { sessionStorage.removeItem(TICKET_KEY); leaveRemote(); navigate(paths.home); } }, 'Back to your computers'));
	replace(root, shell(card));
	if (!ticket) {
		error.textContent = SITE
			? 'This pairing link is not complete. In Volt on your computer, make a new code and scan it.'
			: 'This pairing link is not complete. Run volt-peer pair on your computer and scan the new code.';
		return;
	}
	const fail = (message: string) => {
		status.textContent = '';
		error.textContent = message;
		sessionStorage.removeItem(TICKET_KEY);
		leaveRemote();
	};
	try {
		status.textContent = 'Checking the code…';
		const identity = await deviceIdentity();
		await registerDevice(identity);
		const claim = await api.claim(ticket.pairId, identity.id);
		// The key in the QR code is the one this browser will trust. The account's list must agree:
		// a mismatch means the code is not for the computer the account knows.
		if (claim.desktop.id !== ticket.desktopId || claim.desktop.publicKey !== ticket.desktopKey) {
			fail('This code does not match the computer on your account. Nothing was sent to it. Make a new code on your computer.');
			return;
		}
		if (!claim.online) {
			fail(SITE ? `${ticket.name} is not online. Open Volt on it, then scan a new code.` : `${ticket.name} is not connected to Volt Web. Start volt-peer serve on it, then scan a new code.`);
			return;
		}
		status.textContent = `Connecting to ${ticket.name}…`;
		leaveRemote();
		const computer: IKnownComputer = { id: ticket.desktopId, publicKey: ticket.desktopKey, name: ticket.name, pairedAt: Date.now() };
		const pairing = session = new RemoteSession({ identity, computer, pairing: { pairId: ticket.pairId, secret: ticket.secret }, client: !SITE });
		const off = pairing.link.onState(state => {
			if (state === 'ready') {
				off();
				sessionStorage.removeItem(TICKET_KEY);
				// Only now is the computer remembered: it proved it holds the key from the QR code.
				void saveComputer({ ...pairing.computer, id: computer.id, publicKey: computer.publicKey }).then(() => {
					history.replaceState(null, '', paths.computer(computer.id));
					void render(true);
				});
			} else if (state === 'failed' || (state === 'waiting' && pairing.link.error && ['not_paired', 'offline', 'rate_limited', 'untrusted'].includes(pairing.link.error.code))) {
				off();
				fail(pairing.link.error?.message ?? 'Pairing failed.');
			}
		});
		pairing.start();
	} catch (err) {
		fail(errorText(err));
	}
}

//#endregion

//#region A computer

async function remoteView(computerId: string, keep: boolean): Promise<void> {
	const identity = await deviceIdentity();
	if (!keep || !session || session.computer.id !== computerId) {
		leaveRemote();
		const computer = await knownComputer(computerId);
		if (!computer) {
			replace(root, shell(h('section', { class: 'card' }, h('h1', null, 'This browser is not paired with that computer'),
				h('p', { class: 'lede' }, SITE
					? 'In Volt on the computer, click your picture, then Connect a device, and scan the QR code with this device.'
					: 'On the computer, run volt-peer pair, then scan the QR code with this device.'),
				h('button', { class: 'primary', onclick: () => navigate(paths.home) }, 'Your computers'))));
			return;
		}
		session = new RemoteSession({ identity, computer, relayOnly: new URLSearchParams(location.search).get('relay') === '1', client: !SITE });
		session.start();
	}
	const active = session;
	if (SITE) {
		// getvolt.dev: the computer's own workbench, full window, over the connection.
		const view = mountWorkbench(active, () => { leaveRemote(); navigate(paths.home); });
		replace(root, view.element);
		document.title = `${active.computer.name} · Volt`;
		const offFailed = active.link.onState(state => {
			if (state === 'failed' && active.link.error && ['revoked', 'not_paired'].includes(active.link.error.code)) {
				// The computer no longer knows this browser: what was stored about it is of no use.
				void forgetComputer(computerId);
			} else if (state === 'failed' && active.link.error?.code === 'unauthorized') {
				user = undefined;
				stopSignaling();
				leaveRemote();
				void render();
			}
		});
		unmount = () => {
			offFailed();
			view.dispose();
			document.title = 'Volt';
		};
		return;
	}
	const pill = h('span', { class: 'pill', 'data-testid': 'link-state' });
	const banner = h('div', { class: 'banner', role: 'status', hidden: true });
	const host = h('div', { class: 'remote' });
	replace(root, shell(h('div', { class: 'remote-head' }, h('h1', { 'data-testid': 'computer-name' }, active.computer.name), pill), banner, host));
	const dispose = mountRemote(host, active);
	const update = () => {
		const { link } = active;
		const labels: Record<string, string> = { connecting: 'Connecting', handshake: 'Verifying', ready: 'Connected', waiting: 'Reconnecting', failed: 'Not connected', closed: 'Closed', idle: 'Starting' };
		pill.textContent = labels[link.state] ?? link.state;
		pill.dataset.state = link.state;
		const final = link.state === 'failed';
		banner.hidden = link.state === 'ready' || link.state === 'connecting' || link.state === 'handshake' || !link.error;
		clear(banner);
		if (!banner.hidden && link.error) {
			banner.append(link.error.message);
			banner.dataset.code = link.error.code;
			if (final && (link.error.code === 'revoked' || link.error.code === 'not_paired')) {
				// The computer no longer knows this browser: what was stored about it is of no use.
				void forgetComputer(computerId);
				banner.append(' ', h('button', { class: 'small', onclick: () => { leaveRemote(); navigate(paths.home); } }, 'Pair again'));
			} else if (link.error.code === 'unauthorized') {
				user = undefined;
				stopSignaling();
				leaveRemote();
				void render();
			}
		}
	};
	const off = active.onChange(update);
	update();
	unmount = () => {
		off();
		dispose();
	};
}

//#endregion

let rendering = 0;
let renderedHref = '';

async function render(keepSession = false): Promise<void> {
	const turn = ++rendering;
	// Back from signing in on the site: where the page was before it left.
	const back = SITE && !location.hash ? sessionStorage.getItem(RETURN_KEY) : null;
	sessionStorage.removeItem(RETURN_KEY);
	if (back && /^#(?:pair|d=[A-Za-z0-9_-]{22})$/.test(back)) {
		history.replaceState(null, '', `${APP_PATH}${location.search}${back}`);
	}
	const route = currentRoute();
	renderedHref = location.href;
	if (route.kind !== 'remote' || !keepSession) {
		unmount?.();
		unmount = undefined;
	}
	if (!user) {
		try {
			user = (await api.session()).user;
			setStorageScope(user.id);
		} catch (err) {
			if (turn !== rendering) {
				return;
			}
			leaveRemote();
			const available = await api.config().then(config => config.signIn.includes('google'), () => true);
			authView(route.kind === 'pair' ? 'Sign in to pair this device with your computer.' : route.kind === 'remote' && SITE ? 'Sign in to open your computer.' : err instanceof ApiError && err.status !== 401 ? err.message : undefined, available);
			return;
		}
	}
	if (turn !== rendering) {
		return;
	}
	try {
		if (route.kind === 'pair') {
			await pairView();
		} else if (route.kind === 'remote') {
			await remoteView(route.id, keepSession);
		} else {
			if (location.pathname !== paths.home || (SITE && location.hash)) {
				history.replaceState(null, '', paths.home);
			}
			leaveRemote();
			await homeView();
		}
	} catch (err) {
		if (err instanceof ApiError && err.status === 401) {
			user = undefined;
			await render();
			return;
		}
		replace(root, shell(h('section', { class: 'card' }, h('h1', null, 'Something went wrong'), h('p', { class: 'form-error' }, errorText(err)),
			err instanceof ApiError && err.code === 'device_revoked'
				? h('button', { class: 'primary', onclick: () => void resetIdentity().then(() => { stopSignaling(); void render(); }) }, 'Set this browser up as a new device')
				: h('button', { class: 'primary', onclick: () => void render() }, 'Try again'))));
	}
}

addEventListener('popstate', () => void render());
if (SITE) {
	// A pairing link or the account page's Launch opened in this tab while it was open.
	// (Going back fires popstate too: render once per address.)
	addEventListener('hashchange', () => location.href !== renderedHref && void render());
}
void render();

// For automated checks of a real page: read-only views of what the page already holds.
if (new URLSearchParams(location.search).has('debug') || sessionStorage.getItem('volt-web.debug')) {
	sessionStorage.setItem('volt-web.debug', '1');
	(globalThis as unknown as Record<string, unknown>).__voltWeb = {
		session: () => session,
		identity: deviceIdentity,
		computers: knownComputers,
	};
}
