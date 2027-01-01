/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A stand-in for Google's OpenID Connect provider, for tests and the end-to-end rig: the same
// authorization endpoint, token endpoint and key set, with an RSA key of its own, so Volt Web's
// checks (PKCE, signature, issuer, audience, expiry, nonce) run exactly as against Google. Never
// part of a deployment: Volt Web only talks to it when its Google endpoints are pointed here.

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import http from 'node:http';

const b64uJson = value => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * @typedef {object} IFakeAccount
 * @property {string} sub
 * @property {string} email
 * @property {string} [name]
 * @property {boolean} [email_verified]  default true
 */

/**
 * @param {{ clientId: string, clientSecret: string, accounts?: IFakeAccount[], host?: string, port?: number, publicUrl?: string, now?: () => number }} options
 */
export async function startFakeGoogle(options) {
	const now = options.now ?? Date.now;
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const kid = randomBytes(8).toString('hex');
	const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
	/** @type {Map<string, { account: IFakeAccount, nonce: string, challenge: string, redirectUri: string, expiresAt: number, tamper?: string }>} */
	const codes = new Map();
	const accounts = [...(options.accounts ?? [])];
	const log = [];
	let issuer = '';

	function idToken(account, nonce, tamper) {
		const iat = Math.floor(now() / 1000);
		const claims = {
			iss: tamper === 'iss' ? 'https://evil.example.com' : issuer,
			aud: tamper === 'aud' ? 'another-client' : options.clientId,
			azp: options.clientId,
			sub: account.sub,
			email: account.email,
			email_verified: account.email_verified ?? true,
			name: account.name ?? account.email.split('@')[0],
			iat: tamper === 'exp' ? iat - 7200 : iat,
			exp: tamper === 'exp' ? iat - 3600 : iat + 3600,
			nonce: tamper === 'nonce' ? 'another-nonce' : nonce,
		};
		const head = b64uJson({ alg: 'RS256', kid, typ: 'JWT' });
		const body = b64uJson(claims);
		let signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
		if (tamper === 'signature') {
			const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
			signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), other).toString('base64url');
		}
		return `${head}.${body}.${signature}`;
	}

	function chooser(url) {
		const link = extra => {
			const next = new URL(url);
			for (const [key, value] of Object.entries(extra)) {
				next.searchParams.set(key, value);
			}
			return next.pathname + next.search;
		};
		const escape = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
		const rows = accounts.map(account => `<li><a data-account="${escape(account.email)}" href="${escape(link({ account: account.email }))}">${escape(account.name ?? account.email)} &lt;${escape(account.email)}&gt;</a></li>`).join('');
		return `<!doctype html><meta charset="utf-8"><title>Choose an account (stand-in Google)</title><body style="font:16px system-ui;margin:3rem"><h1>Choose an account</h1><p>Stand-in Google provider for tests.</p><ul>${rows}</ul><p><a data-action="cancel" href="${escape(link({ deny: '1' }))}">Cancel</a></p>`;
	}

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url ?? '/', 'http://fake');
		const send = (status, body, type = 'application/json') => {
			res.writeHead(status, { 'Content-Type': type, 'Cache-Control': type === 'application/json' && url.pathname === '/certs' ? 'public, max-age=3600' : 'no-store' });
			res.end(typeof body === 'string' ? body : JSON.stringify(body));
		};
		try {
			if (url.pathname === '/.well-known/openid-configuration') {
				return send(200, { issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs`, code_challenge_methods_supported: ['S256'] });
			}
			if (url.pathname === '/certs') {
				return send(200, { keys: [jwk] });
			}
			if (url.pathname === '/auth' && req.method === 'GET') {
				const p = url.searchParams;
				log.push({ at: now(), path: '/auth', params: Object.fromEntries([...p].filter(([key]) => key !== 'as')) });
				if (p.get('client_id') !== options.clientId || p.get('response_type') !== 'code' || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge') || !/\bopenid\b/.test(p.get('scope') ?? '')) {
					return send(400, 'Error 400: invalid_request', 'text/plain');
				}
				const redirectUri = p.get('redirect_uri') ?? '';
				const back = new URL(redirectUri);
				if (p.get('deny') === '1') {
					back.search = new URLSearchParams({ error: 'access_denied', state: p.get('state') ?? '' }).toString();
					res.writeHead(302, { Location: back.toString() }).end();
					return;
				}
				// `as`: a test names the account outright (base64url JSON); `account`: picked on the chooser page.
				let account;
				if (p.get('as')) {
					account = JSON.parse(Buffer.from(p.get('as'), 'base64url').toString('utf8'));
				} else if (p.get('account')) {
					account = accounts.find(candidate => candidate.email === p.get('account'));
				}
				if (!account) {
					return send(200, chooser(url), 'text/html; charset=utf-8');
				}
				const code = randomBytes(24).toString('base64url');
				codes.set(code, { account, nonce: p.get('nonce') ?? '', challenge: p.get('code_challenge') ?? '', redirectUri, expiresAt: now() + 60_000, tamper: p.get('tamper') ?? undefined });
				back.search = new URLSearchParams({ code, state: p.get('state') ?? '', scope: 'openid email profile' }).toString();
				res.writeHead(302, { Location: back.toString() }).end();
				return;
			}
			if (url.pathname === '/token' && req.method === 'POST') {
				const chunks = [];
				for await (const chunk of req) {
					chunks.push(chunk);
				}
				const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
				log.push({ at: now(), path: '/token', fields: [...form.keys()] });
				const entry = codes.get(form.get('code') ?? '');
				codes.delete(form.get('code') ?? '');
				if (form.get('client_id') !== options.clientId || form.get('client_secret') !== options.clientSecret) {
					return send(401, { error: 'invalid_client' });
				}
				if (form.get('grant_type') !== 'authorization_code' || !entry || entry.expiresAt <= now() || entry.redirectUri !== form.get('redirect_uri')
					|| createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== entry.challenge) {
					return send(400, { error: 'invalid_grant' });
				}
				return send(200, { access_token: randomBytes(16).toString('base64url'), token_type: 'Bearer', expires_in: 3599, scope: 'openid email profile', id_token: idToken(entry.account, entry.nonce, entry.tamper) });
			}
			send(404, { error: 'not_found' });
		} catch (err) {
			send(500, { error: 'internal', message: err instanceof Error ? err.message : String(err) });
		}
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve(undefined));
	});
	const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
	issuer = options.publicUrl ?? `http://127.0.0.1:${port}`;
	return {
		issuer,
		port,
		log,
		accounts,
		/** What Volt Web's `google` option needs to sign in here. */
		client: { clientId: options.clientId, clientSecret: options.clientSecret, endpoints: { issuer, authorizationUrl: `${issuer}/auth`, tokenUrl: `${issuer}/token`, jwksUrl: `${issuer}/certs` } },
		stop: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve(undefined)); }),
	};
}

/** The `as` value that signs in as `account` without the chooser page. @param {IFakeAccount} account */
export function asAccount(account) {
	return b64uJson(account);
}
