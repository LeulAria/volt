/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The control plane: sign-in with Google, the list of an account's devices, pairing tickets, ICE
// servers and signaling. It introduces two devices; it never carries what they say
// to each other, and it cannot pair a device by itself (the desktop checks the QR code's secret).

import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { extname, join, normalize, sep } from 'node:path';
import { unb64u } from '../shared/bytes.mjs';
import { cleanName, PAIRING_TTL_MS, PEER_PROTOCOL_VERSION } from '../shared/handshake.mjs';
import { controlPlaneProof, DEVICE_ID_PATTERN, deviceIdMatches, verify } from '../shared/identity.mjs';
import { GoogleSignIn, GoogleSignInError, pkceChallenge } from './google.mjs';
import { HttpSignal, SignalError } from './httpSignal.mjs';
import { newToken, RateLimiter, secretsEqual, turnCredentials } from './security.mjs';
import { SignalHub } from './signal.mjs';
import { Store } from './store.mjs';

const MAX_BODY_BYTES = 16 * 1024;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 2 * 60_000;
const MAX_OPEN_PAIRINGS = 5;
const MAX_DEVICES_PER_USER = 50;
/** How long a sign-in may take at Google, and how long a desktop has to collect what it signed in to. */
const SIGN_IN_TTL_MS = 10 * 60_000;
const DESKTOP_GRANT_TTL_MS = 2 * 60_000;
const MAX_OPEN_SIGN_INS = 5000;
/** Where a sign-in may land: the app's own pages, nothing else. */
const RETURN_PATH = /^\/(?:pair|c\/[A-Za-z0-9_-]{22})?$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const MIME = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
	'.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.map': 'application/json',
	'.woff2': 'font/woff2',
};

class HttpError extends Error {
	/** @param {number} status @param {string} code @param {string} message @param {Record<string, string>} [headers] */
	constructor(status, code, message, headers) {
		super(message);
		this.status = status;
		this.code = code;
		this.headers = headers;
	}
}

/**
 * @typedef {object} IControlPlaneOptions
 * @property {string} dataDir            where the database lives (or pass `dbFile`)
 * @property {string} [dbFile]
 * @property {string} publicUrl          the origin browsers use, e.g. `https://app.getvolt.dev`
 * @property {string} [webRoot]          the built browser client
 * @property {{ clientId: string, clientSecret: string, endpoints?: object, fetch?: typeof fetch }} [google]  without it nobody can sign in
 * @property {'open' | 'closed'} [signup]  `closed`: only addresses added with `volt-web user add` may sign in
 * @property {string[]} [stun]           `stun:host:port` URLs handed to signed-in devices
 * @property {{ urls: string[], secret: string, ttlSeconds?: number }} [turn]
 * @property {boolean} [trustProxy]      read the client's address from `cf-connecting-ip` / `x-forwarded-for`
 * @property {string} [adminToken]       enables `/api/admin/stats`
 * @property {number} [sessionTtlMs]
 * @property {'ws' | 'http'} [signal]   the signaling transport `/api/config` tells devices to use (both are served)
 * @property {() => number} [now]
 * @property {(message: string) => void} [log]
 */

/** @param {IControlPlaneOptions} options */
export function createControlPlane(options) {
	const now = options.now ?? Date.now;
	const log = options.log ?? (() => { });
	const publicOrigin = new URL(options.publicUrl).origin;
	const secure = publicOrigin.startsWith('https:');
	const cookieName = secure ? '__Host-volt-web' : 'volt-web';
	const flowCookieName = secure ? '__Host-volt-web-signin' : 'volt-web-signin';
	const sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
	const store = new Store(options.dbFile ?? join(options.dataDir, 'volt-web.db'), now);
	const hub = new SignalHub({ store, log });
	/** Signaling over HTTP long polling (what getvolt.dev runs), next to the WebSocket hub: each reaches the other's devices. */
	const httpSignal = new HttpSignal({ store, hub, now });
	hub.external = httpSignal;
	const signalMode = options.signal === 'http' ? 'http' : 'ws';
	/** The page a pairing link opens. */
	const pairUrl = `${publicOrigin}/pair`;
	/** Registration nonces: single use, two minutes, bound to the session that asked. @type {Map<string, { session: string, expiresAt: number }>} */
	const challenges = new Map();
	const google = options.google ? new GoogleSignIn({ ...options.google, redirectUri: `${publicOrigin}/api/auth/google/callback`, now }) : undefined;
	/**
	 * Sign-ins under way at Google, by their `state`: single use, ten minutes, bound to the browser
	 * that started them by a cookie. `desktop`: Volt on a computer asked, and collects the result.
	 * @type {Map<string, { verifier: string, nonce: string, returnTo: string, desktop?: { port: number, state: string, challenge: string }, expiresAt: number }>}
	 */
	const signIns = new Map();
	/** What a desktop collects after its sign-in: single use, two minutes, only with its PKCE verifier. @type {Map<string, { userId: string, challenge: string, expiresAt: number }>} */
	const desktopGrants = new Map();

	const signInStarts = new RateLimiter({ limit: 30, windowMs: 10 * 60_000, now });
	const grantFailures = new RateLimiter({ limit: 10, windowMs: 10 * 60_000, now });
	const claimFailures = new RateLimiter({ limit: 10, windowMs: 60_000, now });
	const requests = new RateLimiter({ limit: 600, windowMs: 60_000, now });

	const pruneTimer = setInterval(() => {
		store.pruneSessions();
		for (const map of [challenges, signIns, desktopGrants]) {
			for (const [key, entry] of map) {
				if (entry.expiresAt <= now()) {
					map.delete(key);
				}
			}
		}
	}, 60_000);
	pruneTimer.unref?.();

	//#region Requests

	/** @param {http.IncomingMessage} req */
	function addressOf(req) {
		if (options.trustProxy) {
			const cf = req.headers['cf-connecting-ip'];
			if (typeof cf === 'string' && cf.length < 64) {
				return cf;
			}
			const forwarded = req.headers['x-forwarded-for'];
			if (typeof forwarded === 'string') {
				return forwarded.split(',')[0].trim().slice(0, 64);
			}
		}
		return (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
	}

	/** @param {http.IncomingMessage} req */
	function signalToken(req) {
		const value = req.headers['x-volt-signal'];
		return typeof value === 'string' && value.length <= 128 ? value : undefined;
	}

	/** @param {http.IncomingMessage} req */
	function cookieToken(req) {
		return readCookie(req, cookieName);
	}

	/** A request from a page must come from this site's own pages. @param {http.IncomingMessage} req */
	function sameOrigin(req) {
		return req.headers.origin === publicOrigin;
	}

	/**
	 * Who is asking. A bearer token is a desktop's session; a cookie is a browser's, and a cookie
	 * only counts for a request that changes something when the page that sent it is ours.
	 * @param {http.IncomingMessage} req @param {{ write?: boolean }} [need]
	 */
	function authenticate(req, need) {
		const header = req.headers.authorization;
		const bearer = typeof header === 'string' && /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : undefined;
		const token = bearer ?? cookieToken(req);
		const session = token ? store.session(token) : undefined;
		if (!session) {
			throw new HttpError(401, 'unauthorized', 'Sign in to continue.');
		}
		if (!bearer && need?.write && !sameOrigin(req)) {
			throw new HttpError(403, 'bad_origin', 'This request did not come from Volt Web.');
		}
		// A browser session never arrives as a bearer token, and a desktop's never as a cookie.
		if ((bearer && session.kind !== 'device') || (!bearer && session.kind !== 'browser')) {
			throw new HttpError(401, 'unauthorized', 'Sign in to continue.');
		}
		const user = store.userById(session.userId);
		if (!user) {
			throw new HttpError(401, 'unauthorized', 'Sign in to continue.');
		}
		return { user, session, token, bearer: !!bearer };
	}

	/** @param {http.IncomingMessage} req */
	async function readJson(req) {
		if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
			throw new HttpError(415, 'unsupported_media_type', 'Send JSON.');
		}
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				throw new HttpError(413, 'too_large', 'The request is too large.');
			}
			chunks.push(chunk);
		}
		try {
			const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
			if (!body || typeof body !== 'object' || Array.isArray(body)) {
				throw new Error('not an object');
			}
			return body;
		} catch {
			throw new HttpError(400, 'bad_json', 'The request is not JSON.');
		}
	}

	function securityHeaders() {
		const wsOrigin = publicOrigin.replace(/^http/, 'ws');
		return {
			'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ${wsOrigin}; manifest-src 'self'; worker-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
			'Referrer-Policy': 'no-referrer',
			'X-Content-Type-Options': 'nosniff',
			'X-Frame-Options': 'DENY',
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
			...(secure ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
		};
	}

	/** @param {http.ServerResponse} res @param {number} status @param {unknown} body @param {Record<string, string | string[]>} [headers] */
	function sendJson(res, status, body, headers = {}) {
		res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders(), ...headers });
		res.end(JSON.stringify(body));
	}

	function sessionCookie(token, maxAgeSeconds) {
		return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
	}

	/** Lax, so it comes back on Google's redirect to the callback (a top-level GET), and on nothing a page of another site sends. */
	function flowCookie(state, maxAgeSeconds) {
		return `${flowCookieName}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
	}

	/** @param {http.IncomingMessage} req @param {string} name */
	function readCookie(req, name) {
		for (const part of String(req.headers.cookie ?? '').split(';')) {
			const at = part.indexOf('=');
			if (at > 0 && part.slice(0, at).trim() === name) {
				return part.slice(at + 1).trim();
			}
		}
		return undefined;
	}

	/** @param {http.ServerResponse} res @param {string} location @param {Record<string, string | string[]>} [headers] */
	function redirect(res, location, headers = {}) {
		res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...securityHeaders(), ...headers });
		res.end();
	}

	/** A sign-in that ended without an account: back to the app, which says why. Only a known code travels. @param {string} code */
	function signInFailed(res, code, returnTo = '/') {
		const url = new URL(returnTo, publicOrigin);
		url.searchParams.set('auth_error', code);
		redirect(res, url.pathname + url.search, { 'Set-Cookie': flowCookie('', 0) });
	}

	function publicUser(user) {
		return { id: user.id, email: user.email, name: user.name };
	}

	//#endregion

	//#region Routes

	/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url */
	async function route(req, res, url) {
		const path = url.pathname;
		const method = req.method ?? 'GET';
		const address = addressOf(req);

		if (path === '/healthz') {
			return sendJson(res, 200, { ok: true });
		}
		if (path === '/api/config' && method === 'GET') {
			return sendJson(res, 200, { publicUrl: publicOrigin, pairUrl, signIn: google ? ['google'] : [], signup: options.signup ?? 'open', protocol: PEER_PROTOCOL_VERSION, pairingTtlMs: PAIRING_TTL_MS, signal: signalMode });
		}

		if (path === '/api/signal/challenge' && method === 'POST') {
			const { user } = authenticate(req, { write: true });
			return sendJson(res, 200, httpSignal.challenge(user, await readJson(req)));
		}

		if (path === '/api/signal/open' && method === 'POST') {
			const { user } = authenticate(req, { write: true });
			return sendJson(res, 200, await httpSignal.open(user, await readJson(req)));
		}

		if (path === '/api/signal/poll' && method === 'GET') {
			const gone = new AbortController();
			res.on('close', () => { if (!res.writableFinished) { gone.abort(); } });
			const answer = await httpSignal.poll(signalToken(req), url.searchParams, gone.signal);
			if (gone.signal.aborted) {
				return undefined;
			}
			return sendJson(res, 200, answer);
		}

		if (path === '/api/signal/send' && method === 'POST') {
			const token = signalToken(req);
			return sendJson(res, 200, httpSignal.send(token, await readJson(req)));
		}

		if (path === '/api/auth/google/start' && method === 'GET') {
			return startGoogleSignIn(req, res, url, address);
		}

		if (path === '/api/auth/google/callback' && method === 'GET') {
			return finishGoogleSignIn(req, res, url, address);
		}

		if (path === '/api/auth/desktop/token' && method === 'POST') {
			// Volt on a computer collects the session its browser sign-in made, with the PKCE verifier
			// only it holds. No page sends this: it carries no cookie and answers no Origin.
			if (req.headers.origin !== undefined) {
				throw new HttpError(403, 'bad_origin', 'This request did not come from Volt.');
			}
			if (grantFailures.blocked(address)) {
				throw new HttpError(429, 'rate_limited', 'Too many attempts. Sign in again in a few minutes.', { 'Retry-After': String(grantFailures.retryAfter(address)) });
			}
			const body = await readJson(req);
			const code = typeof body.code === 'string' ? body.code : '';
			const verifier = typeof body.verifier === 'string' ? body.verifier : '';
			const grant = desktopGrants.get(code);
			desktopGrants.delete(code);
			if (!grant || grant.expiresAt <= now() || !BASE64URL.test(verifier) || verifier.length < 43 || verifier.length > 128 || !secretsEqual(pkceChallenge(verifier), grant.challenge)) {
				grantFailures.hit(address);
				store.audit({ ...(grant ? { userId: grant.userId } : {}), source: address, event: 'login.desktop_refused' });
				throw new HttpError(400, 'bad_grant', 'This sign-in ran out or was already used. Run volt-peer login again.');
			}
			const user = store.userById(grant.userId);
			if (!user) {
				throw new HttpError(400, 'bad_grant', 'This sign-in ran out or was already used. Run volt-peer login again.');
			}
			const token = newToken(32);
			store.addSession({ token, userId: user.id, kind: 'device', ttlMs: sessionTtlMs });
			store.audit({ userId: user.id, source: address, event: 'login.desktop' });
			return sendJson(res, 200, { user: publicUser(user), token, expiresAt: now() + sessionTtlMs });
		}

		if (path === '/api/auth/logout' && method === 'POST') {
			const { token, bearer, user, session } = authenticate(req, { write: true });
			store.deleteSession(token);
			if (session.deviceId) {
				hub.sockets.get(session.deviceId)?.ws.close(4401, 'signed out');
				httpSignal.dropDevice(session.deviceId);
			}
			store.audit({ userId: user.id, source: address, event: 'logout' });
			return sendJson(res, 200, { ok: true }, bearer ? {} : { 'Set-Cookie': sessionCookie('', 0) });
		}

		if (path === '/api/auth/session' && method === 'GET') {
			const { user, session } = authenticate(req);
			return sendJson(res, 200, { user: publicUser(user), expiresAt: session.expiresAt });
		}

		if (path === '/api/devices/challenge' && method === 'GET') {
			const { session } = authenticate(req);
			const nonce = newToken(24);
			challenges.set(nonce, { session: session.hash, expiresAt: now() + CHALLENGE_TTL_MS });
			return sendJson(res, 200, { nonce });
		}

		if (path === '/api/devices' && method === 'GET') {
			const { user, session } = authenticate(req);
			const online = new Set(httpSignal.onlineOf(user.id));
			return sendJson(res, 200, {
				devices: store.devicesOf(user.id).map(device => ({
					id: device.id, name: device.name, kind: device.kind, publicKey: device.publicKey,
					...(device.platform ? { platform: device.platform } : {}),
					createdAt: device.createdAt,
					...(device.lastSeenAt ? { lastSeenAt: device.lastSeenAt } : {}),
					online: online.has(device.id),
					...(online.has(device.id) && hub.addressOf(device.id) ? { address: hub.addressOf(device.id) } : {}),
					...(device.revokedAt ? { revokedAt: device.revokedAt } : {}),
					...(session.deviceId === device.id ? { current: true } : {}),
				})),
			});
		}

		if (path === '/api/devices' && method === 'POST') {
			const { user, session, bearer } = authenticate(req, { write: true });
			const body = await readJson(req);
			const id = String(body.id ?? '');
			const publicKey = String(body.publicKey ?? '');
			const challenge = challenges.get(String(body.nonce ?? ''));
			challenges.delete(String(body.nonce ?? ''));
			if (!challenge || challenge.session !== session.hash || challenge.expiresAt <= now()) {
				throw new HttpError(400, 'bad_challenge', 'Ask for a new challenge and try again.');
			}
			if (!await deviceIdMatches(id, publicKey)) {
				throw new HttpError(400, 'bad_device', 'The device id does not match its key.');
			}
			let proven = false;
			try {
				proven = await verify(unb64u(publicKey), unb64u(String(body.sig ?? '')), controlPlaneProof('register', id, String(body.nonce)));
			} catch {
				proven = false;
			}
			if (!proven) {
				store.audit({ userId: user.id, source: address, event: 'device.bad_signature' });
				throw new HttpError(400, 'bad_signature', 'The device could not prove it holds its key.');
			}
			// A desktop signs in with a bearer token and is a desktop; a page signs in with a cookie and is not.
			const kind = bearer ? 'desktop' : body.kind === 'phone' || body.kind === 'tablet' ? body.kind : 'browser';
			const existing = store.device(id);
			if (existing && existing.userId !== user.id) {
				throw new HttpError(409, 'device_taken', 'This device belongs to another account.');
			}
			if (existing?.revokedAt) {
				throw new HttpError(403, 'device_revoked', 'This device was removed from your account. Pair it again.');
			}
			if (!existing && store.devicesOf(user.id).filter(d => !d.revokedAt).length >= MAX_DEVICES_PER_USER) {
				throw new HttpError(409, 'too_many_devices', 'Remove a device you no longer use, then try again.');
			}
			const name = cleanName(body.name, kind === 'desktop' ? 'Computer' : 'Browser');
			const platform = typeof body.platform === 'string' ? cleanName(body.platform, '').slice(0, 40) : '';
			store.upsertDevice({ id, userId: user.id, publicKey, name, kind: existing?.kind ?? kind, ...(platform ? { platform } : {}) });
			if (bearer) {
				store.bindSessionDevice(session.hash, id);
			}
			if (!existing) {
				store.audit({ userId: user.id, deviceId: id, source: address, event: 'device.registered', detail: `${kind} "${name}"` });
			}
			return sendJson(res, existing ? 200 : 201, { id, name, kind: existing?.kind ?? kind });
		}

		const deviceMatch = /^\/api\/devices\/([A-Za-z0-9_-]{22})$/.exec(path);
		if (deviceMatch && (method === 'DELETE' || method === 'PATCH')) {
			const { user } = authenticate(req, { write: true });
			const device = store.device(deviceMatch[1]);
			if (!device || device.userId !== user.id) {
				throw new HttpError(404, 'not_found', 'No such device.');
			}
			if (method === 'PATCH') {
				const body = await readJson(req);
				store.renameDevice(device.id, cleanName(body.name, device.name));
				return sendJson(res, 200, { ok: true });
			}
			store.revokeDevice(device.id);
			hub.revoke(user.id, device.id);
			httpSignal.revoke(user.id, device.id);
			store.audit({ userId: user.id, deviceId: device.id, source: address, event: 'device.revoked', detail: `${device.kind} "${device.name}"` });
			return sendJson(res, 200, { ok: true });
		}

		if (path === '/api/pairings' && method === 'POST') {
			const { user, session, bearer } = authenticate(req, { write: true });
			const desktop = bearer && session.deviceId ? store.device(session.deviceId) : undefined;
			if (!desktop || desktop.kind !== 'desktop' || desktop.revokedAt) {
				throw new HttpError(403, 'not_a_desktop', 'Only a computer makes pairing codes.');
			}
			if (store.openPairings(user.id) >= MAX_OPEN_PAIRINGS) {
				throw new HttpError(429, 'too_many_pairings', 'Too many pairing codes are open. Wait for one to run out.');
			}
			const pairId = newToken(18);
			const expiresAt = store.addPairing({ id: pairId, userId: user.id, desktopId: desktop.id, ttlMs: PAIRING_TTL_MS });
			store.audit({ userId: user.id, deviceId: desktop.id, source: address, event: 'pairing.created' });
			return sendJson(res, 201, { pairId, expiresAt, publicUrl: publicOrigin, pairUrl });
		}

		const claimMatch = /^\/api\/pairings\/([A-Za-z0-9_-]{16,64})\/claim$/.exec(path);
		if (claimMatch && method === 'POST') {
			const { user } = authenticate(req, { write: true });
			const limitKey = `${user.id}|${address}`;
			if (claimFailures.blocked(limitKey)) {
				throw new HttpError(429, 'rate_limited', 'Too many attempts. Wait a minute, then scan the code again.', { 'Retry-After': String(claimFailures.retryAfter(limitKey)) });
			}
			const body = await readJson(req);
			const deviceId = String(body.deviceId ?? '');
			const device = DEVICE_ID_PATTERN.test(deviceId) ? store.device(deviceId) : undefined;
			if (!device || device.userId !== user.id || device.revokedAt || device.kind === 'desktop') {
				throw new HttpError(400, 'bad_device', 'Register this device first.');
			}
			const pairing = store.pairing(claimMatch[1]);
			// A code of another account answers like one that does not exist.
			if (!pairing || pairing.userId !== user.id) {
				claimFailures.hit(limitKey);
				store.audit({ userId: user.id, deviceId, source: address, event: 'pairing.unknown' });
				throw new HttpError(404, 'unknown_pairing', 'This pairing code is not for your account, or it does not exist. Make a new one on your computer.');
			}
			if (pairing.expiresAt <= now()) {
				claimFailures.hit(limitKey);
				store.audit({ userId: user.id, deviceId, source: address, event: 'pairing.expired' });
				throw new HttpError(410, 'pairing_expired', 'This pairing code has run out. Make a new one on your computer.');
			}
			if (pairing.claimedBy && pairing.claimedBy !== deviceId) {
				claimFailures.hit(limitKey);
				store.audit({ userId: user.id, deviceId, source: address, event: 'pairing.replayed' });
				throw new HttpError(409, 'pairing_used', 'This pairing code was already used. Make a new one on your computer.');
			}
			if (!pairing.claimedBy && !store.claimPairing(pairing.id, deviceId)) {
				throw new HttpError(409, 'pairing_used', 'This pairing code was already used. Make a new one on your computer.');
			}
			const desktop = store.device(pairing.desktopId);
			if (!desktop || desktop.revokedAt) {
				throw new HttpError(410, 'desktop_gone', 'That computer was removed from your account.');
			}
			if (!pairing.claimedBy) {
				store.audit({ userId: user.id, deviceId, source: address, event: 'pairing.claimed', detail: `for ${desktop.id}` });
				const claimed = { t: 'pairing-claimed', pairId: pairing.id, deviceId, name: device.name };
				if (!hub.sendTo(desktop.id, claimed)) {
					httpSignal.sendTo(desktop.id, claimed);
				}
			}
			return sendJson(res, 200, { desktop: { id: desktop.id, name: desktop.name, publicKey: desktop.publicKey }, online: httpSignal.onlineOf(user.id).includes(desktop.id) });
		}

		if (path === '/api/ice' && method === 'GET') {
			const { user } = authenticate(req);
			const ttl = options.turn?.ttlSeconds ?? 3600;
			const iceServers = [];
			if (options.stun?.length) {
				iceServers.push({ urls: options.stun });
			}
			if (options.turn?.urls.length && options.turn.secret) {
				iceServers.push({ urls: options.turn.urls, ...turnCredentials(options.turn.secret, user.id, ttl, now()) });
			}
			return sendJson(res, 200, { iceServers, ttl });
		}

		if (path === '/api/audit' && method === 'GET') {
			const { user } = authenticate(req);
			return sendJson(res, 200, { events: store.auditOf(user.id, Number(url.searchParams.get('limit')) || 100) });
		}

		if (path === '/api/admin/stats' && method === 'GET') {
			const header = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
			if (!options.adminToken || !secretsEqual(header, options.adminToken)) {
				throw new HttpError(404, 'not_found', 'Not found.');
			}
			return sendJson(res, 200, { at: now(), users: store.countUsers(), signal: hub.snapshot(), httpSignal: { ...httpSignal.stats, online: httpSignal.seen.size } });
		}

		if (path.startsWith('/api/')) {
			throw new HttpError(404, 'not_found', 'Not found.');
		}
		return serveStatic(req, res, path);
	}

	/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url @param {string} address */
	function startGoogleSignIn(req, res, url, address) {
		const params = url.searchParams;
		const returnTo = RETURN_PATH.test(params.get('return') ?? '') ? String(params.get('return')) : '/';
		if (!google) {
			return signInFailed(res, 'unavailable', returnTo);
		}
		if (!signInStarts.take(address)) {
			return signInFailed(res, 'rate_limited', returnTo);
		}
		// Volt on a computer: it listens on 127.0.0.1:<port> for the result and proves itself with
		// the verifier of `challenge` when it collects it.
		let desktop;
		if (params.get('client') === 'desktop') {
			const port = Number(params.get('port'));
			const state = params.get('state') ?? '';
			const challenge = params.get('challenge') ?? '';
			if (!Number.isInteger(port) || port < 1024 || port > 65535 || !BASE64URL.test(state) || state.length < 16 || state.length > 128 || !BASE64URL.test(challenge) || challenge.length !== 43) {
				throw new HttpError(400, 'bad_request', 'This sign-in link is not complete. Run volt-peer login again.');
			}
			desktop = { port, state, challenge };
		}
		while (signIns.size >= MAX_OPEN_SIGN_INS) {
			signIns.delete(signIns.keys().next().value);
		}
		const state = newToken(24);
		const verifier = newToken(48);
		const nonce = newToken(24);
		signIns.set(state, { verifier, nonce, returnTo, ...(desktop ? { desktop } : {}), expiresAt: now() + SIGN_IN_TTL_MS });
		return redirect(res, google.authorizationUrl({ state, nonce, challenge: pkceChallenge(verifier) }), { 'Set-Cookie': flowCookie(state, Math.floor(SIGN_IN_TTL_MS / 1000)) });
	}

	/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {URL} url @param {string} address */
	async function finishGoogleSignIn(req, res, url, address) {
		const params = url.searchParams;
		const state = params.get('state') ?? '';
		const flow = signIns.get(state);
		signIns.delete(state);
		// The state names a sign-in this server started, in this browser, and not long ago.
		const cookie = readCookie(req, flowCookieName);
		if (!google || !flow || flow.expiresAt <= now() || !cookie || !secretsEqual(cookie, state)) {
			store.audit({ source: address, event: 'login.bad_state' });
			return signInFailed(res, 'expired');
		}
		if (params.get('error')) {
			return signInFailed(res, params.get('error') === 'access_denied' ? 'cancelled' : 'failed', flow.returnTo);
		}
		let identity;
		try {
			identity = await google.signIn(params.get('code') ?? '', flow.verifier, flow.nonce);
		} catch (err) {
			const code = err instanceof GoogleSignInError ? err.code : 'internal';
			log(`[volt-web] Google sign-in failed: ${code}: ${err instanceof Error ? err.message : String(err)}`);
			store.audit({ source: address, event: 'login.failed', detail: code });
			return signInFailed(res, code === 'unverified_email' ? 'unverified_email' : 'failed', flow.returnTo);
		}

		// The account: the one this Google account signed in to before, or one added by its address
		// (with `volt-web user add`) that it now claims, or, when sign-up is open, a new one.
		let user = store.userByGoogleSub(identity.sub);
		if (!user) {
			const byEmail = store.userByEmail(identity.email);
			if (byEmail?.googleSub) {
				store.audit({ userId: byEmail.id, source: address, event: 'login.conflict' });
				return signInFailed(res, 'account_conflict', flow.returnTo);
			}
			if (byEmail) {
				store.linkGoogle(byEmail.id, identity.sub, identity.email, byEmail.name);
				user = store.userById(byEmail.id);
				store.audit({ userId: byEmail.id, source: address, event: 'account.linked' });
			} else if ((options.signup ?? 'open') === 'open') {
				const created = { id: randomUUID(), email: identity.email, name: cleanName(identity.name, identity.email.split('@')[0]), googleSub: identity.sub };
				store.addUser(created);
				user = store.userById(created.id);
				store.audit({ userId: created.id, source: address, event: 'account.created' });
			} else {
				store.audit({ source: address, event: 'login.not_allowed' });
				return signInFailed(res, 'not_allowed', flow.returnTo);
			}
		} else if (user.email !== identity.email && !store.userByEmail(identity.email)) {
			// The Google account's address changed: follow it, unless another account has it.
			store.linkGoogle(user.id, identity.sub, identity.email, user.name);
			user = store.userById(user.id);
		}
		if (!user) {
			return signInFailed(res, 'failed', flow.returnTo);
		}

		if (flow.desktop) {
			const code = newToken(32);
			desktopGrants.set(code, { userId: user.id, challenge: flow.desktop.challenge, expiresAt: now() + DESKTOP_GRANT_TTL_MS });
			store.audit({ userId: user.id, source: address, event: 'login.desktop_granted' });
			const back = new URL(`http://127.0.0.1:${flow.desktop.port}/callback`);
			back.search = new URLSearchParams({ code, state: flow.desktop.state }).toString();
			return redirect(res, back.toString(), { 'Set-Cookie': flowCookie('', 0) });
		}
		const token = newToken(32);
		store.addSession({ token, userId: user.id, kind: 'browser', ttlMs: sessionTtlMs });
		store.audit({ userId: user.id, source: address, event: 'login.browser' });
		return redirect(res, flow.returnTo, { 'Set-Cookie': [flowCookie('', 0), sessionCookie(token, Math.floor(sessionTtlMs / 1000))] });
	}

	/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {string} path */
	async function serveStatic(req, res, path) {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
		}
		if (!options.webRoot) {
			throw new HttpError(404, 'not_found', 'Not found.');
		}
		const root = normalize(options.webRoot);
		let file = normalize(join(root, decodeURIComponent(path)));
		if (file !== root && !file.startsWith(root + sep)) {
			throw new HttpError(404, 'not_found', 'Not found.');
		}
		let stat = await fs.stat(file).catch(() => undefined);
		// Pages of the app (`/pair`, `/c/<id>`) are all the one document.
		if (!stat?.isFile()) {
			if (extname(path)) {
				throw new HttpError(404, 'not_found', 'Not found.');
			}
			file = join(root, 'index.html');
			stat = await fs.stat(file).catch(() => undefined);
			if (!stat) {
				throw new HttpError(404, 'not_found', 'Not found.');
			}
		}
		const type = MIME[extname(file)] ?? 'application/octet-stream';
		const html = type.startsWith('text/html');
		res.writeHead(200, {
			'Content-Type': type,
			'Content-Length': String(stat.size),
			// Built files carry a hash in their name; the document is always asked again.
			'Cache-Control': html ? 'no-cache' : /-[A-Za-z0-9_]{8,}\./.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
			...securityHeaders(),
		});
		if (req.method === 'HEAD') {
			res.end();
			return;
		}
		createReadStream(file).pipe(res);
	}

	//#endregion

	/** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
	function handle(req, res) {
		const address = addressOf(req);
		if (!requests.take(address)) {
			sendJson(res, 429, { error: 'rate_limited', message: 'Too many requests.' }, { 'Retry-After': String(requests.retryAfter(address)) });
			return;
		}
		let url;
		try {
			url = new URL(req.url ?? '/', publicOrigin);
		} catch {
			sendJson(res, 400, { error: 'bad_request', message: 'Bad request.' });
			return;
		}
		route(req, res, url).catch(err => {
			if (res.headersSent) {
				res.destroy();
				return;
			}
			if (err instanceof HttpError || err instanceof SignalError) {
				sendJson(res, err.status, { error: err.code, message: err.message }, err.headers);
				return;
			}
			log(`[volt-web] ${req.method} ${url.pathname} failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
			sendJson(res, 500, { error: 'internal', message: 'Something went wrong.' });
		});
	}

	/** @param {http.IncomingMessage} req @param {import('stream').Duplex} socket @param {Buffer} head */
	function handleUpgrade(req, socket, head) {
		const refuse = (status, text) => socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		let url;
		try {
			url = new URL(req.url ?? '/', publicOrigin);
		} catch {
			return refuse(400, 'Bad Request');
		}
		if (url.pathname !== '/api/signal') {
			return refuse(404, 'Not Found');
		}
		// A page's socket carries the cookie whatever site opened it: only our own pages may.
		if (req.headers.origin !== undefined && !sameOrigin(req)) {
			return refuse(403, 'Forbidden');
		}
		let who;
		try {
			who = authenticate(req);
		} catch {
			return refuse(401, 'Unauthorized');
		}
		if (!who.bearer && req.headers.origin === undefined) {
			return refuse(403, 'Forbidden');
		}
		hub.accept(req, socket, head, { userId: who.user.id, address: addressOf(req) });
	}

	return {
		store,
		hub,
		httpSignal,
		handle,
		handleUpgrade,
		publicOrigin,
		/** Signs every session of an account out and drops its sockets. */
		signOutEverywhere(userId) {
			store.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
			hub.dropUser(userId);
			httpSignal.dropUser(userId);
		},
		close() {
			clearInterval(pruneTimer);
			httpSignal.close();
			hub.close();
			store.close();
		},
	};
}

/**
 * Starts the control plane on a port. With `tls` it answers HTTPS itself; otherwise put it
 * behind something that does (and pass `trustProxy`).
 * @param {IControlPlaneOptions & { host?: string, port?: number, tls?: { cert: string | Buffer, key: string | Buffer } }} options
 */
export async function serveControlPlane(options) {
	const plane = createControlPlane(options);
	const server = options.tls ? https.createServer({ cert: options.tls.cert, key: options.tls.key }, plane.handle) : http.createServer(plane.handle);
	server.on('upgrade', plane.handleUpgrade);
	server.headersTimeout = 15_000;
	server.requestTimeout = 30_000;
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port ?? 8787, options.host ?? '127.0.0.1', () => resolve(undefined));
	});
	const address = server.address();
	return {
		...plane,
		server,
		port: typeof address === 'object' && address ? address.port : options.port,
		async stop() {
			plane.close();
			server.closeAllConnections?.();
			await new Promise(resolve => server.close(() => resolve(undefined)));
		},
	};
}
