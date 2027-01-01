#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// volt-web: the control plane for Volt in a browser.
//
//   volt-web serve --public-url https://app.example.com [--host 0.0.0.0] [--port 8787]
//                  [--data DIR] [--signup open|closed] [--stun URL,URL] [--turn URL,URL]
//                  [--tls-cert FILE --tls-key FILE] [--trust-proxy] [--signal ws|http]
//   volt-web user add EMAIL [--name NAME]      lets that Google account sign in when sign-up is closed
//   volt-web user remove EMAIL
//
// People sign in with Google. The OAuth client (type Web application, redirect URI
// `<public url>/api/auth/google/callback`) comes from GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET
// (or VOLT_WEB_GOOGLE_CLIENT_ID / VOLT_WEB_GOOGLE_CLIENT_SECRET, or *_FILE). `node --env-file=FILE`
// reads them from a file.
//
// Every flag has an environment variable: VOLT_WEB_PUBLIC_URL, VOLT_WEB_HOST, VOLT_WEB_PORT,
// VOLT_WEB_DATA, VOLT_WEB_SIGNUP, VOLT_WEB_STUN, VOLT_WEB_TURN, VOLT_WEB_TLS_CERT,
// VOLT_WEB_TLS_KEY, VOLT_WEB_TRUST_PROXY. Secrets only come from the environment or a file,
// never from a flag (flags show in `ps`): the Google client secret, VOLT_WEB_TURN_SECRET,
// VOLT_WEB_ADMIN_TOKEN.
//
// For tests only, VOLT_WEB_GOOGLE_ISSUER, VOLT_WEB_GOOGLE_AUTH_URL, VOLT_WEB_GOOGLE_TOKEN_URL and
// VOLT_WEB_GOOGLE_JWKS_URL point sign-in at a stand-in provider.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveControlPlane } from '../src/server/app.mjs';
import { normalizeEmail } from '../src/server/security.mjs';
import { Store } from '../src/server/store.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function parseFlags(argv) {
	const flags = {};
	const rest = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg.startsWith('--')) {
			const [name, inline] = arg.slice(2).split('=', 2);
			const next = argv[i + 1];
			flags[name] = inline ?? (next !== undefined && !next.startsWith('--') ? argv[++i] : 'true');
		} else {
			rest.push(arg);
		}
	}
	return { flags, rest };
}

function list(value) {
	return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

function secret(name) {
	const file = process.env[`${name}_FILE`];
	const value = file ? readFileSync(file, 'utf8') : process.env[name];
	return value?.trim() || undefined;
}

const { flags, rest } = parseFlags(process.argv.slice(2));
const env = process.env;
const dataDir = flags.data ?? env.VOLT_WEB_DATA ?? join(homedir(), '.volt-web');

/** The Google OAuth client, or undefined when none is configured. */
function googleClient() {
	const clientId = (env.VOLT_WEB_GOOGLE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID)?.trim();
	const clientSecret = secret('VOLT_WEB_GOOGLE_CLIENT_SECRET') ?? secret('GOOGLE_CLIENT_SECRET');
	if (!clientId || !clientSecret) {
		return undefined;
	}
	const endpoints = Object.fromEntries(Object.entries({
		issuer: env.VOLT_WEB_GOOGLE_ISSUER, authorizationUrl: env.VOLT_WEB_GOOGLE_AUTH_URL, tokenUrl: env.VOLT_WEB_GOOGLE_TOKEN_URL, jwksUrl: env.VOLT_WEB_GOOGLE_JWKS_URL,
	}).filter(([, value]) => value));
	return { clientId, clientSecret, ...(Object.keys(endpoints).length ? { endpoints } : {}) };
}

if (rest[0] === 'serve') {
	const publicUrl = flags['public-url'] ?? env.VOLT_WEB_PUBLIC_URL;
	if (!publicUrl) {
		console.error('volt-web: --public-url (or VOLT_WEB_PUBLIC_URL) is required: the address browsers open.');
		process.exit(2);
	}
	const certFile = flags['tls-cert'] ?? env.VOLT_WEB_TLS_CERT;
	const keyFile = flags['tls-key'] ?? env.VOLT_WEB_TLS_KEY;
	const turnSecret = secret('VOLT_WEB_TURN_SECRET');
	const turnUrls = list(flags.turn ?? env.VOLT_WEB_TURN);
	const google = googleClient();
	if (!google) {
		console.error('[volt-web] no Google OAuth client (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET): nobody can sign in.');
	} else if (google.endpoints) {
		console.error(`[volt-web] sign-in goes to a stand-in provider (${google.endpoints.authorizationUrl ?? google.endpoints.issuer}), not Google: for tests only.`);
	}
	const plane = await serveControlPlane({
		dataDir,
		publicUrl,
		...(google ? { google } : {}),
		webRoot: flags.web ?? env.VOLT_WEB_ROOT ?? join(root, 'dist', 'web'),
		host: flags.host ?? env.VOLT_WEB_HOST ?? '127.0.0.1',
		port: Number(flags.port ?? env.VOLT_WEB_PORT ?? 8787),
		signup: (flags.signup ?? env.VOLT_WEB_SIGNUP) === 'closed' ? 'closed' : 'open',
		signal: (flags.signal ?? env.VOLT_WEB_SIGNAL) === 'http' ? 'http' : 'ws',
		stun: list(flags.stun ?? env.VOLT_WEB_STUN),
		...(turnUrls.length && turnSecret ? { turn: { urls: turnUrls, secret: turnSecret, ttlSeconds: Number(env.VOLT_WEB_TURN_TTL ?? 3600) } } : {}),
		trustProxy: (flags['trust-proxy'] ?? env.VOLT_WEB_TRUST_PROXY) === 'true' || env.VOLT_WEB_TRUST_PROXY === '1',
		...(secret('VOLT_WEB_ADMIN_TOKEN') ? { adminToken: secret('VOLT_WEB_ADMIN_TOKEN') } : {}),
		...(env.VOLT_WEB_SESSION_TTL_MS ? { sessionTtlMs: Number(env.VOLT_WEB_SESSION_TTL_MS) } : {}),
		...(certFile && keyFile ? { tls: { cert: readFileSync(certFile), key: readFileSync(keyFile) } } : {}),
		log: message => console.error(message),
	});
	console.log(`[volt-web] listening on ${certFile ? 'https' : 'http'}://${flags.host ?? env.VOLT_WEB_HOST ?? '127.0.0.1'}:${plane.port}, public address ${plane.publicOrigin}`);
	if (google) {
		console.log(`[volt-web] Google redirect URI: ${plane.publicOrigin}/api/auth/google/callback`);
	}
	const stop = () => void plane.stop().then(() => process.exit(0));
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
} else if (rest[0] === 'user' && (rest[1] === 'add' || rest[1] === 'remove')) {
	const email = normalizeEmail(rest[2]);
	if (!email) {
		console.error('volt-web: give the email address of a Google account.');
		process.exit(2);
	}
	const store = new Store(join(dataDir, 'volt-web.db'));
	const existing = store.userByEmail(email);
	if (rest[1] === 'remove') {
		if (existing) {
			store.removeUser(existing.id);
			console.log(`[volt-web] account ${email} removed; its sessions are signed out`);
		} else {
			console.log(`[volt-web] no account has ${email}`);
		}
	} else if (existing) {
		console.log(`[volt-web] ${email} already has an account`);
	} else {
		store.addUser({ id: randomUUID(), email, name: flags.name ?? email.split('@')[0] });
		console.log(`[volt-web] ${email} may sign in with Google now`);
	}
	store.close();
} else {
	console.error('usage: volt-web serve --public-url URL [options] | volt-web user add|remove EMAIL [--name NAME]');
	process.exit(2);
}
