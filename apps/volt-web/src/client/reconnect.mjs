/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// When a dropped connection is made again, what wakes it early, and the one thing the page says
// meanwhile. No timers and no page here: the link, the signaling client and the page ask these
// functions, and so do the tests.

/** The waits after a drop: at once, then 250 ms, 1 s, 2 s, 4 s, 8 s, and 15 s from there on. */
export const RECONNECT_STEPS_MS = [0, 250, 1_000, 2_000, 4_000, 8_000];
export const RECONNECT_MAX_MS = 15_000;
/** Each wait is moved by up to this share either way, so devices that dropped together do not all come back together. */
const JITTER = 0.2;

/**
 * How long to wait before attempt number `attempt` (0 is the first after a drop).
 * @param {number} attempt @param {() => number} [random]
 */
export function reconnectDelay(attempt, random = Math.random) {
	const index = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : RECONNECT_STEPS_MS.length;
	const base = index < RECONNECT_STEPS_MS.length ? RECONNECT_STEPS_MS[index] : RECONNECT_MAX_MS;
	return base ? Math.min(RECONNECT_MAX_MS, Math.round(base * (1 - JITTER + random() * 2 * JITTER))) : 0;
}

/** Errors that trying again cannot fix. */
export const FINAL_CODES = new Set(['revoked', 'not_paired', 'untrusted', 'unauthorized', 'bad_signature']);

/**
 * Calls `wake(reason)` when a connection that dropped can come back at once, or one that looks up
 * should be checked: the network returned (`online`), the tab is looked at again (`visible`), a
 * frozen page runs again (`resume`), the page came back from the back/forward cache (`pageshow`),
 * the device moved to another network (`network`).
 * @param {(reason: 'online' | 'visible' | 'resume' | 'pageshow' | 'network') => void} wake
 * @param {{ addEventListener?: Function, removeEventListener?: Function, document?: any, navigator?: any }} [env] the window (the tests pass their own)
 * @returns {() => void} stops watching
 */
export function watchWake(wake, env = globalThis) {
	const doc = env.document;
	const connection = env.navigator?.connection;
	const onOnline = () => wake('online');
	const onVisible = () => {
		if (doc.visibilityState === 'visible') {
			wake('visible');
		}
	};
	const onResume = () => wake('resume');
	// Only a page taken out of the back/forward cache: a first load fires `pageshow` too.
	const onShow = event => {
		if (event?.persisted) {
			wake('pageshow');
		}
	};
	const onNetwork = () => wake('network');
	env.addEventListener?.('online', onOnline);
	env.addEventListener?.('pageshow', onShow);
	doc?.addEventListener?.('visibilitychange', onVisible);
	doc?.addEventListener?.('resume', onResume);
	connection?.addEventListener?.('change', onNetwork);
	return () => {
		env.removeEventListener?.('online', onOnline);
		env.removeEventListener?.('pageshow', onShow);
		doc?.removeEventListener?.('visibilitychange', onVisible);
		doc?.removeEventListener?.('resume', onResume);
		connection?.removeEventListener?.('change', onNetwork);
	};
}

/** A drop shorter than this shows nothing at all. */
export const STATUS_BAR_AFTER_MS = 300;
/** After this long the thin bar is joined by a line saying what is going on. */
export const STATUS_PILL_AFTER_MS = 1_000;
/** "Try now" is offered only once reconnecting by itself has not worked for this long. */
export const TRY_NOW_AFTER_MS = 4_000;

/** The times at which what {@link linkStatus} answers can change, for whoever draws it. */
export const STATUS_STEPS_MS = [STATUS_BAR_AFTER_MS, STATUS_PILL_AFTER_MS, TRY_NOW_AFTER_MS];

/**
 * What the page shows about the connection under a workbench: exactly one thing. While the link
 * comes back by itself that is a quiet status (a thin bar, then a small line with it); a card
 * covers the workbench only when the link gave up for good, and then there is no status.
 *
 * @param {object} input
 * @param {string} input.state        the link's state
 * @param {string} [input.errorCode]  why the last attempt failed
 * @param {string} [input.errorMessage]
 * @param {boolean} [input.online]    `navigator.onLine`
 * @param {number} input.downForMs    how long the link has not been ready
 * @param {string} input.name         the computer's name
 * @param {boolean} [input.wasReady]  the link was up before (else this is the first connection)
 * @param {string} [input.site]       what the control plane is called here
 * @returns {{ surface: 'none' } | { surface: 'status', pill: boolean, text: string, tryNow: boolean } | { surface: 'card', text: string, retry: boolean }}
 */
export function linkStatus({ state, errorCode, errorMessage, online = true, downForMs, name, wasReady = true, site = 'Volt Web' }) {
	if (state === 'ready' || state === 'idle' || state === 'closed') {
		return { surface: 'none' };
	}
	if (state === 'failed') {
		return { surface: 'card', text: errorMessage || 'The connection to your computer was lost.', retry: errorCode !== 'revoked' && errorCode !== 'not_paired' };
	}
	if (!(downForMs >= STATUS_BAR_AFTER_MS)) {
		return { surface: 'none' };
	}
	const text = !online ? 'You\'re offline. Volt reconnects when the network is back.'
		: errorCode === 'signal_offline' ? `Can't reach ${site}. Trying again…`
			: errorCode === 'offline' ? `${name} is not online. Volt reconnects when it is.`
				: `${wasReady ? 'Reconnecting' : 'Connecting'} to ${name}…`;
	return { surface: 'status', pill: downForMs >= STATUS_PILL_AFTER_MS, text, tryNow: online && downForMs >= TRY_NOW_AFTER_MS };
}
