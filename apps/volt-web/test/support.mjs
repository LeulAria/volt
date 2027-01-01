/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { b64u } from '../src/shared/bytes.mjs';
import { controlPlaneProof, deviceIdOf, exportPublicKey, generateIdentity, sign } from '../src/shared/identity.mjs';
import { serveControlPlane } from '../src/server/app.mjs';
import { asAccount, startFakeGoogle } from './fakeGoogle.mjs';

export const CLIENT_ID = 'volt-web-test.apps.googleusercontent.com';

/** A Google account for the stand-in provider. @param {string} email @param {object} [extra] */
export function account(email, extra = {}) {
	return { sub: `1${createHash('sha256').update(email).digest('hex').replace(/\D/g, '').slice(0, 20)}`, email, name: email.split('@')[0], ...extra };
}

/** Starts a control plane on a free port with an in-memory database, signing in with a stand-in Google. */
export async function startPlane(overrides = {}) {
	let clock = Date.now();
	const time = { now: () => clock, advance: ms => { clock += ms; } };
	const google = await startFakeGoogle({ clientId: CLIENT_ID, clientSecret: 'test-client-secret', now: time.now });
	// The public URL has to be known before the port is: bind first on a throwaway server.
	const probe = await serveControlPlane({ dataDir: '', dbFile: ':memory:', publicUrl: 'http://127.0.0.1:1', port: 0 });
	const port = probe.port;
	await probe.stop();
	const plane = await serveControlPlane({ dataDir: '', dbFile: ':memory:', publicUrl: `http://127.0.0.1:${port}`, port, now: time.now, adminToken: 'admin-test-token', google: google.client, ...overrides });
	const stop = plane.stop;
	plane.stop = async () => { await stop(); await google.stop(); };
	return { plane, url: `http://127.0.0.1:${port}`, time, google };
}

/** Cookies by name, as a browser keeps them for one site. */
class CookieJar {
	constructor() {
		/** @type {Map<string, string>} */
		this.values = new Map();
	}

	get header() {
		return [...this.values].map(([name, value]) => `${name}=${value}`).join('; ');
	}

	set header(text) {
		this.values.clear();
		for (const part of String(text).split(';')) {
			const at = part.indexOf('=');
			if (at > 0) {
				this.values.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
			}
		}
	}

	/** @param {Headers} headers */
	take(headers) {
		const set = headers.getSetCookie();
		for (const line of set) {
			const pair = line.split(';')[0];
			const at = pair.indexOf('=');
			const name = pair.slice(0, at);
			const value = pair.slice(at + 1);
			if (!value || /Max-Age=0\b/i.test(line)) {
				this.values.delete(name);
			} else {
				this.values.set(name, value);
			}
		}
		return set;
	}
}

/**
 * One trip through "Continue with Google": Volt Web's start, the provider (as `account`, or with
 * `deny` / `tamper`), and Volt Web's callback. Each hop is followed by hand, with the cookies of
 * `jar`, the way a browser's address bar would.
 */
async function googleTrip(url, jar, startQuery, account, options = {}) {
	const hop = async (target, sendCookies) => {
		const res = await fetch(target, { redirect: 'manual', headers: sendCookies && jar.header ? { Cookie: jar.header } : {} });
		const set = sendCookies ? jar.take(res.headers) : [];
		return { status: res.status, location: res.headers.get('location') ?? '', set };
	};
	const start = await hop(`${url}/api/auth/google/start?${new URLSearchParams(startQuery)}`, true);
	if (start.status !== 302 || !start.location.includes('/auth?')) {
		return { status: start.status, location: start.location, error: new URL(start.location, url).searchParams.get('auth_error') ?? undefined };
	}
	const provider = new URL(start.location);
	if (options.deny) {
		provider.searchParams.set('deny', '1');
	} else {
		provider.searchParams.set('as', asAccount(account));
	}
	if (options.tamper) {
		provider.searchParams.set('tamper', options.tamper);
	}
	options.onAuthorize?.(new URL(start.location));
	const back = await hop(provider.toString(), false);
	const callback = new URL(back.location);
	if (options.replay) {
		options.replay.push(callback.toString());
	}
	const done = await hop(`${url}${callback.pathname}${callback.search}`, options.withoutCookie !== true);
	const landed = new URL(done.location || '/', url);
	return { status: done.status, location: done.location, set: done.set, error: landed.searchParams.get('auth_error') ?? undefined };
}

/** A browser-like client: keeps its cookies and sends this site's Origin. */
export class Browser {
	constructor(url, origin = url) {
		this.url = url;
		this.origin = origin;
		this.jar = new CookieJar();
	}

	get cookie() { return this.jar.header; }
	set cookie(text) { this.jar.header = text; }

	/** Signs in with the stand-in Google as `account`. @param {object} googleAccount @param {object} [options] */
	async signIn(googleAccount, options = {}) {
		const result = await googleTrip(this.url, this.jar, { return: options.returnTo ?? '/' }, googleAccount, options);
		this.lastSetCookie = result.set?.find(line => !/-signin=/.test(line));
		return result;
	}

	async request(method, path, body, headers = {}) {
		const res = await fetch(this.url + path, {
			method,
			headers: {
				...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
				...(this.cookie ? { Cookie: this.cookie } : {}),
				...(method !== 'GET' ? { Origin: this.origin } : {}),
				...headers,
			},
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		});
		const set = this.jar.take(res.headers);
		if (set.length) {
			this.lastSetCookie = set[set.length - 1];
		}
		return { status: res.status, body: await res.json().catch(() => undefined), headers: res.headers };
	}

	get(path, headers) { return this.request('GET', path, undefined, headers); }
	post(path, body = {}, headers) { return this.request('POST', path, body, headers); }
	delete(path) { return this.request('DELETE', path); }
}

/** Volt on a computer: signs in through the browser, as `volt-peer login` does, for a bearer token. */
export class Desktop {
	constructor(url) {
		this.url = url;
		this.token = '';
	}

	/**
	 * `volt-peer login` without a real browser or loopback listener: the redirect to 127.0.0.1 is
	 * read instead of followed, and its code traded with the verifier.
	 * @param {object} googleAccount @param {{ verifier?: string, tamper?: string, beforeRedeem?: () => unknown }} [options]
	 */
	async signIn(googleAccount, options = {}) {
		const verifier = randomBytes(48).toString('base64url');
		const state = randomBytes(24).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const trip = await googleTrip(this.url, new CookieJar(), { client: 'desktop', port: '51234', state, challenge }, googleAccount, options);
		const back = trip.location.startsWith('http://127.0.0.1:51234/callback') ? new URL(trip.location) : undefined;
		if (!back || back.searchParams.get('state') !== state) {
			return { status: trip.status, body: { error: trip.error ?? 'no_redirect' }, location: trip.location };
		}
		const code = back.searchParams.get('code');
		await options.beforeRedeem?.();
		const res = await fetch(this.url + '/api/auth/desktop/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier: options.verifier ?? verifier }) });
		const body = await res.json();
		this.token = body.token ?? '';
		return { status: res.status, body, code, verifier };
	}

	async request(method, path, body) {
		const res = await fetch(this.url + path, {
			method,
			headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
		});
		return { status: res.status, body: await res.json().catch(() => undefined) };
	}

	get(path) { return this.request('GET', path); }
	post(path, body = {}) { return this.request('POST', path, body); }
}

export async function newDevice() {
	const keys = await generateIdentity(true);
	const raw = await exportPublicKey(keys.publicKey);
	return { keys, id: await deviceIdOf(raw), publicKey: b64u(raw), raw };
}

/** Registers a device with the account `client` is signed in to. */
export async function registerDevice(client, device, info = {}) {
	const { body } = await client.get('/api/devices/challenge');
	const sig = b64u(await sign(device.keys.privateKey, controlPlaneProof('register', device.id, body.nonce)));
	return client.post('/api/devices', { id: device.id, publicKey: device.publicKey, name: info.name ?? 'Test device', kind: info.kind ?? 'browser', nonce: body.nonce, sig });
}

/**
 * Opens a signaling socket and completes the hello. Resolves `{ ws, welcome, next, closed }`;
 * `next(type)` waits for the next message of that type, `closed` resolves with the close code.
 */
export function connectSignal(url, auth, device, options = {}) {
	const ws = new WebSocket(url.replace(/^http/, 'ws') + '/api/signal', {
		headers: { ...(auth.cookie ? { Cookie: auth.cookie, Origin: options.origin ?? url } : {}), ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}) },
	});
	const waiting = [];
	const backlog = [];
	const closed = new Promise(resolve => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
	const next = (type, timeoutMs = 3000) => new Promise((resolve, reject) => {
		const at = backlog.findIndex(m => m.t === type);
		if (at >= 0) {
			return resolve(backlog.splice(at, 1)[0]);
		}
		const timer = setTimeout(() => reject(new Error(`no "${type}" message`)), timeoutMs);
		waiting.push({ type, resolve: m => { clearTimeout(timer); resolve(m); } });
	});
	return new Promise((resolve, reject) => {
		ws.on('unexpected-response', (_req, res) => reject(Object.assign(new Error(`refused ${res.statusCode}`), { status: res.statusCode })));
		ws.on('error', reject);
		ws.on('close', (code, reason) => reject(Object.assign(new Error(`closed ${code} ${reason}`), { code })));
		ws.on('message', async data => {
			const message = JSON.parse(data.toString());
			if (message.t === 'challenge') {
				const key = options.signWith ?? device.keys.privateKey;
				ws.send(JSON.stringify({ t: 'hello', deviceId: device.id, sig: b64u(await sign(key, controlPlaneProof('signal', device.id, message.nonce))) }));
				return;
			}
			if (message.t === 'welcome') {
				resolve({ ws, welcome: message, next, closed });
				return;
			}
			const at = waiting.findIndex(w => w.type === message.t);
			if (at >= 0) {
				waiting.splice(at, 1)[0].resolve(message);
			} else {
				backlog.push(message);
			}
		});
	});
}
