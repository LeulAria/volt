/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Sign in with Google: the OpenID Connect authorization code flow with PKCE, done by the server.
// The browser only ever carries Google's one-time code; the client secret, the tokens and the
// keys stay here. An ID token is trusted only after its RS256 signature checks out against
// Google's published keys and its issuer, audience, expiry and nonce match.

import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';

/** From https://accounts.google.com/.well-known/openid-configuration. */
export const GOOGLE_ENDPOINTS = Object.freeze({
	issuer: 'https://accounts.google.com',
	authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
	tokenUrl: 'https://oauth2.googleapis.com/token',
	jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
});

const REQUEST_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_S = 120;
const KEYS_DEFAULT_TTL_MS = 60 * 60_000;
const KEYS_REFETCH_MIN_MS = 30_000;

export class GoogleSignInError extends Error {
	/** @param {string} code @param {string} message */
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

/** The S256 PKCE challenge of a verifier. @param {string} verifier */
export function pkceChallenge(verifier) {
	return createHash('sha256').update(verifier).digest('base64url');
}

/** @param {string} part */
function decodePart(part) {
	return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * @typedef {object} IGoogleIdentity
 * @property {string} sub        Google's stable id for the account
 * @property {string} email
 * @property {string} name
 */

/**
 * @typedef {object} IGoogleSignInOptions
 * @property {string} clientId
 * @property {string} clientSecret
 * @property {string} redirectUri                   `<public origin>/api/auth/google/callback`
 * @property {Partial<typeof GOOGLE_ENDPOINTS>} [endpoints]  a stand-in provider, for tests only
 * @property {typeof fetch} [fetch]
 * @property {() => number} [now]
 */

export class GoogleSignIn {

	/** @param {IGoogleSignInOptions} options */
	constructor(options) {
		if (!options.clientId || !options.clientSecret) {
			throw new Error('Google sign-in needs a client id and a client secret.');
		}
		this.options = options;
		this.endpoints = { ...GOOGLE_ENDPOINTS, ...options.endpoints };
		this.fetch = options.fetch ?? globalThis.fetch;
		this.now = options.now ?? Date.now;
		/** @type {{ keys: Map<string, import('node:crypto').KeyObject>, expiresAt: number, fetchedAt: number } | undefined} */
		this.keyCache = undefined;
	}

	/** Where to send the browser. @param {{ state: string, nonce: string, challenge: string }} flow */
	authorizationUrl(flow) {
		const url = new URL(this.endpoints.authorizationUrl);
		url.search = new URLSearchParams({
			client_id: this.options.clientId,
			redirect_uri: this.options.redirectUri,
			response_type: 'code',
			scope: 'openid email profile',
			state: flow.state,
			nonce: flow.nonce,
			code_challenge: flow.challenge,
			code_challenge_method: 'S256',
			prompt: 'select_account',
		}).toString();
		return url.toString();
	}

	/**
	 * Trades the code from the callback for the account it signs in.
	 * @param {string} code @param {string} verifier @param {string} nonce
	 * @returns {Promise<IGoogleIdentity>}
	 */
	async signIn(code, verifier, nonce) {
		let res;
		try {
			res = await this.fetch(this.endpoints.tokenUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
				body: new URLSearchParams({
					code,
					client_id: this.options.clientId,
					client_secret: this.options.clientSecret,
					redirect_uri: this.options.redirectUri,
					grant_type: 'authorization_code',
					code_verifier: verifier,
				}).toString(),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch (err) {
			throw new GoogleSignInError('unreachable', `Google did not answer: ${err instanceof Error ? err.message : String(err)}`);
		}
		const body = await res.json().catch(() => undefined);
		if (!res.ok || typeof body?.id_token !== 'string') {
			// Google's error names (invalid_grant, invalid_client, …) carry no secret.
			throw new GoogleSignInError('token_refused', `Google refused the code (${res.status}${typeof body?.error === 'string' ? ` ${body.error.slice(0, 60)}` : ''}).`);
		}
		return this.verifyIdToken(body.id_token, nonce);
	}

	/**
	 * @param {string} idToken @param {string} nonce
	 * @returns {Promise<IGoogleIdentity>}
	 */
	async verifyIdToken(idToken, nonce) {
		const parts = idToken.split('.');
		if (parts.length !== 3) {
			throw new GoogleSignInError('bad_token', 'The ID token is not a JWT.');
		}
		let header;
		let claims;
		try {
			header = decodePart(parts[0]);
			claims = decodePart(parts[1]);
		} catch {
			throw new GoogleSignInError('bad_token', 'The ID token could not be read.');
		}
		if (header?.alg !== 'RS256' || typeof header.kid !== 'string') {
			throw new GoogleSignInError('bad_token', 'The ID token is not signed with RS256.');
		}
		const key = await this.key(header.kid);
		const signed = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
		if (!signed) {
			throw new GoogleSignInError('bad_signature', 'The ID token\'s signature does not check out.');
		}
		const issuer = this.endpoints.issuer;
		const issuers = [issuer, issuer.replace(/^https:\/\//, '')];
		const nowS = Math.floor(this.now() / 1000);
		const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
		if (!issuers.includes(claims.iss)) {
			throw new GoogleSignInError('bad_claims', 'The ID token is from another issuer.');
		}
		if (!audience.includes(this.options.clientId) || (Array.isArray(claims.aud) && claims.azp !== this.options.clientId)) {
			throw new GoogleSignInError('bad_claims', 'The ID token is for another app.');
		}
		if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < nowS || (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_S > nowS)) {
			throw new GoogleSignInError('bad_claims', 'The ID token has run out.');
		}
		if (typeof claims.nonce !== 'string' || claims.nonce !== nonce) {
			throw new GoogleSignInError('bad_claims', 'The ID token is not for this sign-in.');
		}
		if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) {
			throw new GoogleSignInError('bad_claims', 'The ID token names no account.');
		}
		if (claims.email_verified !== true || typeof claims.email !== 'string') {
			throw new GoogleSignInError('unverified_email', 'This Google account has no verified email address.');
		}
		return {
			sub: claims.sub,
			email: claims.email.trim().toLowerCase(),
			name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : claims.email.split('@')[0],
		};
	}

	/** Google's signing key by id. Keys are cached as long as Google says; an unknown id refetches, at most every 30 s. @param {string} kid */
	async key(kid) {
		const fresh = this.keyCache && this.keyCache.expiresAt > this.now();
		const found = this.keyCache?.keys.get(kid);
		if (found && fresh) {
			return found;
		}
		if (!fresh || !this.keyCache || this.now() - this.keyCache.fetchedAt >= KEYS_REFETCH_MIN_MS) {
			await this.refreshKeys();
		}
		const key = this.keyCache?.keys.get(kid);
		if (!key) {
			throw new GoogleSignInError('bad_token', 'The ID token is signed with a key Google does not publish.');
		}
		return key;
	}

	async refreshKeys() {
		let res;
		try {
			res = await this.fetch(this.endpoints.jwksUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
		} catch (err) {
			throw new GoogleSignInError('unreachable', `Google's keys could not be fetched: ${err instanceof Error ? err.message : String(err)}`);
		}
		const body = await res.json().catch(() => undefined);
		if (!res.ok || !Array.isArray(body?.keys)) {
			throw new GoogleSignInError('unreachable', `Google's keys could not be fetched (${res.status}).`);
		}
		const keys = new Map();
		for (const jwk of body.keys) {
			if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string' || (jwk.use && jwk.use !== 'sig') || (jwk.alg && jwk.alg !== 'RS256')) {
				continue;
			}
			try {
				keys.set(jwk.kid, createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }));
			} catch {
				// A key this runtime cannot read is one nobody can be signed in with.
			}
		}
		const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '');
		const ttl = maxAge ? Math.min(Number(maxAge[1]) * 1000, 24 * 60 * 60_000) : KEYS_DEFAULT_TTL_MS;
		this.keyCache = { keys, expiresAt: this.now() + ttl, fetchedAt: this.now() };
	}
}
