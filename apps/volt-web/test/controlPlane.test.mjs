/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PAIRING_TTL_MS } from '../src/shared/handshake.mjs';
import { turnCredentials } from '../src/server/security.mjs';
import { createHmac } from 'node:crypto';
import { asAccount } from './fakeGoogle.mjs';
import { account, Browser, CLIENT_ID, connectSignal, Desktop, newDevice, registerDevice, startPlane } from './support.mjs';

const ADA = account('ada@example.com', { name: 'Ada' });

describe('accounts', () => {
	let ctx;
	before(async () => { ctx = await startPlane(); });
	after(() => ctx.plane.stop());

	test('signs in with Google and sets an http-only session cookie', async () => {
		const browser = new Browser(ctx.url);
		const res = await browser.signIn({ ...ADA, email: 'Ada@Example.com' });
		assert.equal(res.status, 302);
		assert.equal(res.location, '/');
		assert.equal(res.error, undefined);
		assert.match(browser.lastSetCookie, /^volt-web=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
		const session = await browser.get('/api/auth/session');
		assert.deepEqual({ email: session.body.user.email, name: session.body.user.name }, { email: 'ada@example.com', name: 'Ada' });
		assert.equal(session.body.token, undefined, 'a browser never sees its token in a body');
	});

	test('Google gets a PKCE challenge, a state and a nonce; the client secret never goes to the browser', async () => {
		let authorize;
		await new Browser(ctx.url).signIn(ADA, { onAuthorize: url => { authorize = url; } });
		const p = authorize.searchParams;
		assert.equal(p.get('client_id'), CLIENT_ID);
		assert.equal(p.get('redirect_uri'), `${ctx.url}/api/auth/google/callback`);
		assert.equal(p.get('response_type'), 'code');
		assert.equal(p.get('scope'), 'openid email profile');
		assert.equal(p.get('code_challenge_method'), 'S256');
		assert.match(p.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
		assert.match(p.get('state'), /^[A-Za-z0-9_-]{32}$/);
		assert.match(p.get('nonce'), /^[A-Za-z0-9_-]{32}$/);
		assert.ok(!authorize.toString().includes('test-client-secret'));
		const token = ctx.google.log.findLast(entry => entry.path === '/token');
		assert.ok(token.fields.includes('code_verifier') && token.fields.includes('client_secret'), 'the server sends the verifier and the secret itself');
	});

	test('an account is its Google account: no password is kept, session tokens are stored as hashes', () => {
		const columns = ctx.plane.store.db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
		assert.ok(!columns.includes('password'));
		assert.equal(ctx.plane.store.userByEmail('ada@example.com').googleSub, ADA.sub);
		for (const session of ctx.plane.store.db.prepare('SELECT hash FROM sessions').all()) {
			assert.match(session.hash, /^[0-9a-f]{64}$/);
		}
	});

	test('the same Google account signs in to the same account again', async () => {
		await new Browser(ctx.url).signIn(ADA);
		assert.equal(ctx.plane.store.countUsers(), 1);
	});

	test('signs out', async () => {
		const browser = new Browser(ctx.url);
		await browser.signIn(ADA);
		assert.equal((await browser.get('/api/auth/session')).status, 200);
		const old = browser.cookie;
		assert.equal((await browser.post('/api/auth/logout')).status, 200);
		browser.cookie = old;
		assert.equal((await browser.get('/api/auth/session')).status, 401, 'the old cookie no longer signs in');
	});

	test('a callback without the browser\'s sign-in cookie, or used twice, signs nobody in', async () => {
		const stranger = await new Browser(ctx.url).signIn(ADA, { withoutCookie: true });
		assert.equal(stranger.error, 'expired', 'a callback that arrives in another browser (login CSRF)');
		const replay = [];
		const browser = new Browser(ctx.url);
		await browser.signIn(ADA, { replay });
		const again = await fetch(replay[0].replace(/^https?:\/\/[^/]+/, ctx.url), { redirect: 'manual', headers: { Cookie: browser.cookie } });
		assert.match(again.headers.get('location'), /auth_error=expired/);
		assert.equal(again.headers.getSetCookie().some(line => /^volt-web=[^;]/.test(line)), false);
	});

	test('refuses an ID token that is forged, for another app, from another issuer, run out, or for another sign-in', async () => {
		for (const tamper of ['signature', 'aud', 'iss', 'exp', 'nonce']) {
			const browser = new Browser(ctx.url);
			const res = await browser.signIn(account(`forged-${tamper}@example.com`), { tamper });
			assert.equal(res.error, 'failed', tamper);
			assert.equal((await browser.get('/api/auth/session')).status, 401, tamper);
		}
		assert.equal(ctx.plane.store.userByEmail('forged-signature@example.com'), undefined);
		const reasons = ctx.plane.store.db.prepare("SELECT detail FROM audit WHERE event = 'login.failed' ORDER BY id DESC LIMIT 5").all().map(row => row.detail).reverse();
		assert.deepEqual(reasons, ['bad_signature', 'bad_claims', 'bad_claims', 'bad_claims', 'bad_claims']);
	});

	test('refuses a Google account without a verified email, and says when sign-in was cancelled', async () => {
		assert.equal((await new Browser(ctx.url).signIn(account('unverified@example.com', { email_verified: false }))).error, 'unverified_email');
		assert.equal((await new Browser(ctx.url).signIn(ADA, { deny: true })).error, 'cancelled');
	});

	test('a sign-in lands only on the app\'s own pages', async () => {
		assert.equal((await new Browser(ctx.url).signIn(ADA, { returnTo: '/pair' })).location, '/pair');
		for (const returnTo of ['https://evil.example/', '//evil.example', '/api/devices', '/\\evil.example']) {
			assert.equal((await new Browser(ctx.url).signIn(ADA, { returnTo })).location, '/', returnTo);
		}
	});

	test('a session expires', async () => {
		const browser = new Browser(ctx.url);
		await browser.signIn(ADA);
		ctx.time.advance(30 * 24 * 60 * 60 * 1000 + 1);
		assert.equal((await browser.get('/api/auth/session')).status, 401);
	});

	test('a page of another site cannot use the cookie to change anything', async () => {
		const browser = new Browser(ctx.url);
		await browser.signIn(ADA);
		const evil = new Browser(ctx.url, 'https://evil.example');
		evil.cookie = browser.cookie;
		assert.equal((await evil.post('/api/auth/logout')).body.error, 'bad_origin');
		assert.equal((await browser.get('/api/auth/session')).status, 200, 'still signed in');
	});

	test('a desktop signs in through the browser for a bearer token, which is not a cookie', async () => {
		const desktop = new Desktop(ctx.url);
		const res = await desktop.signIn(ADA);
		assert.equal(res.status, 200, JSON.stringify(res.body));
		assert.match(res.body.token, /^[A-Za-z0-9_-]{43}$/);
		assert.equal(res.body.user.email, 'ada@example.com');
		assert.equal((await desktop.get('/api/auth/session')).status, 200);
		const browser = new Browser(ctx.url);
		browser.cookie = `volt-web=${res.body.token}`;
		assert.equal((await browser.get('/api/auth/session')).status, 401, 'a desktop token does not work as a cookie');
	});

	test('what a desktop collects works once, only with its own verifier, and runs out', async () => {
		const wrong = await new Desktop(ctx.url).signIn(ADA, { verifier: 'x'.repeat(64) });
		assert.equal(wrong.body.error, 'bad_grant', 'someone who saw the code but not the verifier');
		const first = await new Desktop(ctx.url).signIn(ADA);
		assert.equal(first.status, 200);
		const reuse = await fetch(`${ctx.url}/api/auth/desktop/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: first.code, verifier: first.verifier }) });
		assert.equal(reuse.status, 400);
		const late = await new Desktop(ctx.url).signIn(ADA, { beforeRedeem: () => ctx.time.advance(2 * 60_000 + 1) });
		assert.equal(late.body.error, 'bad_grant');
		const fromPage = await fetch(`${ctx.url}/api/auth/desktop/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
		assert.equal(fromPage.status, 403, 'no page may collect it');
	});

	test('a desktop sign-in link needs a loopback port, a state and a PKCE challenge', async () => {
		for (const query of ['client=desktop&port=80&state=aaaaaaaaaaaaaaaaaaaa&challenge=' + 'a'.repeat(43), 'client=desktop&port=51234&state=short&challenge=' + 'a'.repeat(43), 'client=desktop&port=51234&state=aaaaaaaaaaaaaaaaaaaa&challenge=plain']) {
			assert.equal((await fetch(`${ctx.url}/api/auth/google/start?${query}`, { redirect: 'manual' })).status, 400, query);
		}
	});

	test('sends the security headers on every answer', async () => {
		const res = await fetch(ctx.url + '/api/config');
		assert.match(res.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/);
		assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
		assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
		assert.equal(res.headers.get('cache-control'), 'no-store');
		assert.deepEqual((await res.json()).signIn, ['google']);
	});
});

describe('who may sign in', () => {
	test('with sign-up closed, only addresses added beforehand; the first Google account to sign in claims one', async () => {
		const ctx = await startPlane({ signup: 'closed' });
		try {
			ctx.plane.store.addUser({ id: 'carol-id', email: 'carol@example.com', name: 'Carol' });
			assert.equal((await new Browser(ctx.url).signIn(account('dave@example.com'))).error, 'not_allowed');
			assert.equal(ctx.plane.store.userByEmail('dave@example.com'), undefined);
			const carol = account('carol@example.com');
			assert.equal((await new Browser(ctx.url).signIn(carol)).error, undefined);
			assert.equal(ctx.plane.store.userById('carol-id').googleSub, carol.sub);
			const impostor = account('carol@example.com', { sub: '999999999999' });
			assert.equal((await new Browser(ctx.url).signIn(impostor)).error, 'account_conflict', 'another Google account with the same address');
		} finally {
			await ctx.plane.stop();
		}
	});

	test('without a Google client nobody can sign in, and the page is told', async () => {
		const ctx = await startPlane({ google: undefined });
		try {
			const start = await fetch(`${ctx.url}/api/auth/google/start`, { redirect: 'manual' });
			assert.equal(start.headers.get('location'), '/?auth_error=unavailable');
			assert.deepEqual((await (await fetch(`${ctx.url}/api/config`)).json()).signIn, []);
		} finally {
			await ctx.plane.stop();
		}
	});

	test('a database from before Google sign-in loses its password hashes and keeps its accounts', async () => {
		const { DatabaseSync } = await import('node:sqlite');
		const { mkdtempSync, rmSync } = await import('node:fs');
		const { tmpdir } = await import('node:os');
		const { join } = await import('node:path');
		const { Store } = await import('../src/server/store.mjs');
		const dir = mkdtempSync(join(tmpdir(), 'volt-web-migrate-'));
		try {
			const file = join(dir, 'volt-web.db');
			const old = new DatabaseSync(file);
			old.exec('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL, created_at INTEGER NOT NULL)');
			old.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run('u1', 'ada@example.com', 'Ada', 'scrypt$32768$8$1$salt$hash', 1);
			old.close();
			const store = new Store(file);
			const columns = store.db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
			assert.ok(!columns.includes('password') && columns.includes('google_sub'));
			assert.equal(store.userByEmail('ada@example.com').id, 'u1');
			store.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('with a secure public address', () => {
	test('the cookies are host-only and Secure, and HSTS is sent', async () => {
		const { startFakeGoogle } = await import('./fakeGoogle.mjs');
		const { createControlPlane } = await import('../src/server/app.mjs');
		const google = await startFakeGoogle({ clientId: CLIENT_ID, clientSecret: 'test-client-secret' });
		const plane = createControlPlane({ dataDir: '', dbFile: ':memory:', publicUrl: 'https://app.getvolt.dev', google: google.client });
		const call = (url, headers = {}) => new Promise(resolve => {
			const out = {};
			const res = { headersSent: false, writeHead(status, h) { Object.assign(out, h, { status }); return res; }, end() { resolve(out); } };
			plane.handle(Object.assign((async function* () { })(), { method: 'GET', url, headers, socket: { remoteAddress: '203.0.113.7' } }), res);
		});
		try {
			const start = await call('/api/auth/google/start');
			assert.match(start['Set-Cookie'], /^__Host-volt-web-signin=[A-Za-z0-9_-]{32}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
			assert.match(start['Strict-Transport-Security'], /max-age=31536000/);
			const provider = new URL(start.Location);
			assert.equal(provider.searchParams.get('redirect_uri'), 'https://app.getvolt.dev/api/auth/google/callback');
			provider.searchParams.set('as', asAccount(ADA));
			const back = new URL((await fetch(provider, { redirect: 'manual' })).headers.get('location'));
			const done = await call(back.pathname + back.search, { cookie: start['Set-Cookie'].split(';')[0] });
			assert.equal(done.status, 302);
			const session = done['Set-Cookie'].find(line => line.startsWith('__Host-volt-web='));
			assert.match(session, /^__Host-volt-web=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
		} finally {
			plane.close();
			await google.stop();
		}
	});
});

describe('devices and signaling', () => {
	let ctx, ada, bob, adaDesktop, desktopDevice, phone, bobPhone;
	before(async () => {
		ctx = await startPlane();
		ada = new Browser(ctx.url);
		await ada.signIn(ADA);
		bob = new Browser(ctx.url);
		await bob.signIn(account('bob@example.com'));
		adaDesktop = new Desktop(ctx.url);
		await adaDesktop.signIn(ADA);
		desktopDevice = await newDevice();
		phone = await newDevice();
		bobPhone = await newDevice();
	});
	after(() => ctx.plane.stop());

	test('registers a device that proves it holds its key', async () => {
		assert.equal((await registerDevice(adaDesktop, desktopDevice, { name: 'Ada\'s Mac' })).status, 201);
		assert.equal((await registerDevice(ada, phone, { name: 'Ada\'s phone', kind: 'phone' })).status, 201);
		assert.equal((await registerDevice(bob, bobPhone, { name: 'Bob\'s phone' })).status, 201);
		const devices = (await ada.get('/api/devices')).body.devices;
		assert.deepEqual(devices.map(d => [d.name, d.kind, d.online]), [['Ada\'s Mac', 'desktop', false], ['Ada\'s phone', 'phone', false]]);
	});

	test('refuses a registration signed by another key, a reused challenge and a mismatched id', async () => {
		const stranger = await newDevice();
		const other = await newDevice();
		const { body } = await ada.get('/api/devices/challenge');
		const { controlPlaneProof, sign } = await import('../src/shared/identity.mjs');
		const { b64u } = await import('../src/shared/bytes.mjs');
		const forged = b64u(await sign(other.keys.privateKey, controlPlaneProof('register', stranger.id, body.nonce)));
		assert.equal((await ada.post('/api/devices', { id: stranger.id, publicKey: stranger.publicKey, name: 'x', nonce: body.nonce, sig: forged })).body.error, 'bad_signature');
		const good = b64u(await sign(stranger.keys.privateKey, controlPlaneProof('register', stranger.id, body.nonce)));
		assert.equal((await ada.post('/api/devices', { id: stranger.id, publicKey: stranger.publicKey, name: 'x', nonce: body.nonce, sig: good })).body.error, 'bad_challenge', 'a challenge works once');
		const fresh = (await ada.get('/api/devices/challenge')).body.nonce;
		assert.equal((await ada.post('/api/devices', { id: other.id, publicKey: stranger.publicKey, name: 'x', nonce: fresh, sig: good })).body.error, 'bad_device');
	});

	test('another account cannot take a registered device', async () => {
		assert.equal((await registerDevice(bob, phone)).body.error, 'device_taken');
	});

	test('signaling refuses a socket without a session, from another site, or with the wrong key', async () => {
		await assert.rejects(connectSignal(ctx.url, {}, phone), { status: 401 });
		await assert.rejects(connectSignal(ctx.url, { cookie: ada.cookie }, phone, { origin: 'https://evil.example' }), { status: 403 });
		const other = await newDevice();
		await assert.rejects(connectSignal(ctx.url, { cookie: ada.cookie }, phone, { signWith: other.keys.privateKey }), { code: 4401 });
		await assert.rejects(connectSignal(ctx.url, { cookie: bob.cookie }, phone), { code: 4401 }, 'Bob cannot speak as Ada\'s phone');
	});

	test('relays an offer between two devices of one account, and tells them who is online', async () => {
		const desktop = await connectSignal(ctx.url, { token: adaDesktop.token }, desktopDevice);
		const browser = await connectSignal(ctx.url, { cookie: ada.cookie }, phone);
		assert.deepEqual(browser.welcome.online, [desktopDevice.id]);
		assert.deepEqual(await desktop.next('presence'), { t: 'presence', deviceId: phone.id, online: true });
		browser.ws.send(JSON.stringify({ t: 'signal', to: desktopDevice.id, sid: 'session-0001', data: { type: 'offer', sdp: 'v=0' } }));
		assert.deepEqual(await desktop.next('signal'), { t: 'signal', from: phone.id, sid: 'session-0001', data: { type: 'offer', sdp: 'v=0' } });
		const listed = (await ada.get('/api/devices')).body.devices.find(d => d.id === desktopDevice.id);
		assert.equal(listed.online, true);
		assert.equal(listed.address, '127.0.0.1');
		desktop.ws.close();
		browser.ws.close();
	});

	test('never relays between accounts, and answers as if the device were offline', async () => {
		const desktop = await connectSignal(ctx.url, { token: adaDesktop.token }, desktopDevice);
		const intruder = await connectSignal(ctx.url, { cookie: bob.cookie }, bobPhone);
		assert.deepEqual(intruder.welcome.online, [], 'Bob does not see Ada\'s devices');
		intruder.ws.send(JSON.stringify({ t: 'signal', to: desktopDevice.id, sid: 'session-evil', data: { type: 'offer', sdp: 'v=0' } }));
		assert.deepEqual(await intruder.next('signal-error'), { t: 'signal-error', sid: 'session-evil', to: desktopDevice.id, code: 'unavailable' });
		intruder.ws.send(JSON.stringify({ t: 'signal', to: 'AAAAAAAAAAAAAAAAAAAAAA', sid: 'session-evil', data: { type: 'offer', sdp: 'v=0' } }));
		assert.equal((await intruder.next('signal-error')).code, 'unavailable');
		await assert.rejects(desktop.next('signal', 300), /no "signal" message/);
		desktop.ws.close();
		intruder.ws.close();
	});

	test('drops a socket that sends an oversized message', async () => {
		const browser = await connectSignal(ctx.url, { cookie: ada.cookie }, phone);
		browser.ws.send(JSON.stringify({ t: 'signal', to: desktopDevice.id, sid: 'session-0002', data: { sdp: 'x'.repeat(20_000) } }));
		assert.equal((await browser.closed).code, 1009);
	});

	test('hands out STUN and short-lived TURN credentials only to a signed-in device', async () => {
		const withTurn = await startPlane({ stun: ['stun:turn.example:3478'], turn: { urls: ['turn:turn.example:3478?transport=udp'], secret: 'shared-secret', ttlSeconds: 600 } });
		try {
			assert.equal((await new Browser(withTurn.url).get('/api/ice')).status, 401);
			const user = new Browser(withTurn.url);
			await user.signIn(ADA);
			const { body } = await user.get('/api/ice');
			assert.equal(body.ttl, 600);
			assert.deepEqual(body.iceServers[0], { urls: ['stun:turn.example:3478'] });
			const turn = body.iceServers[1];
			const expiry = Number(turn.username.split(':')[0]);
			assert.equal(expiry, Math.floor(withTurn.time.now() / 1000) + 600);
			assert.equal(turn.credential, createHmac('sha1', 'shared-secret').update(turn.username).digest('base64'), 'what coturn computes for this username');
			assert.notEqual(turnCredentials('another-secret', 'u', 600, 0).credential, turn.credential);
		} finally {
			await withTurn.plane.stop();
		}
	});

	describe('pairing', () => {
		test('only a desktop makes a pairing code', async () => {
			assert.equal((await ada.post('/api/pairings')).body.error, 'not_a_desktop');
			const res = await adaDesktop.post('/api/pairings');
			assert.equal(res.status, 201);
			assert.match(res.body.pairId, /^[A-Za-z0-9_-]{24}$/);
			assert.equal(res.body.expiresAt, ctx.time.now() + PAIRING_TTL_MS);
		});

		test('a code is claimed once, by a signed-in device of the same account, and the desktop is told', async () => {
			const desktop = await connectSignal(ctx.url, { token: adaDesktop.token }, desktopDevice);
			const { pairId } = (await adaDesktop.post('/api/pairings')).body;
			assert.equal((await new Browser(ctx.url).post(`/api/pairings/${pairId}/claim`, { deviceId: phone.id })).status, 401, 'signed out: refused');
			assert.equal((await bob.post(`/api/pairings/${pairId}/claim`, { deviceId: bobPhone.id })).body.error, 'unknown_pairing', 'another account: refused, and the code stays usable');
			const claimed = await ada.post(`/api/pairings/${pairId}/claim`, { deviceId: phone.id });
			assert.equal(claimed.status, 200);
			assert.deepEqual(claimed.body.desktop, { id: desktopDevice.id, name: 'Ada\'s Mac', publicKey: desktopDevice.publicKey });
			assert.deepEqual(await desktop.next('pairing-claimed'), { t: 'pairing-claimed', pairId, deviceId: phone.id, name: 'Ada\'s phone' });
			assert.equal((await ada.post(`/api/pairings/${pairId}/claim`, { deviceId: phone.id })).status, 200, 'the same device may ask again');
			const second = await newDevice();
			await registerDevice(ada, second, { name: 'Second browser' });
			assert.equal((await ada.post(`/api/pairings/${pairId}/claim`, { deviceId: second.id })).body.error, 'pairing_used', 'a second device replaying the code is refused');
			desktop.ws.close();
		});

		test('a code runs out after five minutes', async () => {
			const { pairId } = (await adaDesktop.post('/api/pairings')).body;
			ctx.time.advance(PAIRING_TTL_MS + 1);
			assert.equal((await ada.post(`/api/pairings/${pairId}/claim`, { deviceId: phone.id })).body.error, 'pairing_expired');
		});

		test('guessing codes is limited', async () => {
			ctx.time.advance(61_000);
			let last;
			for (let i = 0; i < 11; i++) {
				last = await ada.post(`/api/pairings/${'x'.repeat(23)}${i % 10}/claim`, { deviceId: phone.id });
			}
			assert.equal(last.status, 429);
			ctx.time.advance(61_000);
		});
	});

	test('a revoked device is disconnected at once, cannot signal, and cannot register again', async () => {
		const desktop = await connectSignal(ctx.url, { token: adaDesktop.token }, desktopDevice);
		const browser = await connectSignal(ctx.url, { cookie: ada.cookie }, phone);
		assert.equal((await bob.delete(`/api/devices/${phone.id}`)).status, 404, 'only the owner removes a device');
		assert.equal((await ada.delete(`/api/devices/${phone.id}`)).status, 200);
		assert.equal((await browser.closed).code, 4403);
		assert.deepEqual(await desktop.next('revoked'), { t: 'revoked', deviceId: phone.id });
		await assert.rejects(connectSignal(ctx.url, { cookie: ada.cookie }, phone), { code: 4403 });
		assert.equal((await registerDevice(ada, phone)).body.error, 'device_revoked');
		const events = (await ada.get('/api/audit')).body.events.map(e => e.event);
		assert.ok(events.includes('device.revoked') && events.includes('pairing.claimed') && events.includes('pairing.replayed') && events.includes('login.browser'));
		desktop.ws.close();
	});

	test('revoking a desktop signs its session out', async () => {
		assert.equal((await ada.delete(`/api/devices/${desktopDevice.id}`)).status, 200);
		assert.equal((await adaDesktop.get('/api/auth/session')).status, 401);
	});

	test('the stats endpoint needs the admin token and shows what signaling carried', async () => {
		assert.equal((await fetch(ctx.url + '/api/admin/stats')).status, 404);
		const res = await fetch(ctx.url + '/api/admin/stats', { headers: { Authorization: 'Bearer admin-test-token' } });
		const body = await res.json();
		assert.equal(body.signal.relayedMessages, 1);
		assert.equal(body.signal.sessions['session-0001'].messages, 1);
		assert.ok(body.signal.refused >= 2);
	});
});
