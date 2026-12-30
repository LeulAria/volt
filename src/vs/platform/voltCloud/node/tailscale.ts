/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Tailscale on this computer (`tailscale status --json`) and the Tailscale API call that mints a
// worker's one-off join key.

import { asArray, asRecord, asString, at } from '../common/cloudCatalog.js';
import { redactCredentials } from '../common/cloudBootstrap.js';
import { findExecutable, runProcess, toolPath, type ProcessRunner } from './awsCli.js';

/** The tag every Volt worker joins with; the tailnet policy must define it. */
export const TAILSCALE_WORKER_TAG = 'tag:volt-worker';

export interface ITailscalePeer {
	readonly hostName: string;
	/** MagicDNS name without the trailing dot, e.g. `volt-w3f9a1c.tail1234.ts.net`. */
	readonly dnsName: string;
	readonly ips: readonly string[];
	readonly online: boolean;
	readonly tags: readonly string[];
}

export interface ITailscaleStatus {
	readonly installed: boolean;
	/** The backend is up and signed in. */
	readonly running: boolean;
	readonly tailnet?: string;
	readonly self?: ITailscalePeer;
	readonly peers: readonly ITailscalePeer[];
}

function parsePeer(value: unknown): ITailscalePeer | undefined {
	const hostName = asString(at(value, 'HostName'));
	if (!hostName) {
		return undefined;
	}
	return {
		hostName,
		dnsName: (asString(at(value, 'DNSName')) ?? '').replace(/\.$/, ''),
		ips: asArray(at(value, 'TailscaleIPs')).filter((ip): ip is string => typeof ip === 'string'),
		online: at(value, 'Online') === true,
		tags: asArray(at(value, 'Tags')).filter((tag): tag is string => typeof tag === 'string'),
	};
}

/** `tailscale status --json` as Volt needs it. */
export function parseTailscaleStatus(json: unknown): ITailscaleStatus {
	const self = parsePeer(at(json, 'Self'));
	const peers = Object.values(asRecord(at(json, 'Peer')) ?? {}).map(parsePeer).filter((peer): peer is ITailscalePeer => !!peer);
	const tailnet = asString(at(json, 'CurrentTailnet', 'Name')) ?? asString(at(json, 'MagicDNSSuffix'));
	return {
		installed: true,
		running: at(json, 'BackendState') === 'Running',
		...(tailnet ? { tailnet } : {}),
		...(self ? { self: { ...self, online: true } } : {}),
		peers,
	};
}

/** The CLI: on the tool path, or inside the macOS app. */
export function findTailscale(): Promise<string | undefined> {
	return findExecutable('tailscale', process.platform === 'darwin' ? ['/Applications/Tailscale.app/Contents/MacOS'] : []).then(async found => {
		if (found || process.platform !== 'darwin') {
			return found;
		}
		// The App Store build ships the CLI as the app's own binary, capitalised.
		return findExecutable('Tailscale', ['/Applications/Tailscale.app/Contents/MacOS']);
	});
}

export async function tailscaleStatus(runner: ProcessRunner = runProcess): Promise<ITailscaleStatus> {
	const file = runner === runProcess ? await findTailscale() : 'tailscale';
	if (!file) {
		return { installed: false, running: false, peers: [] };
	}
	const result = await runner(file, ['status', '--json'], { timeoutMs: 8_000, env: { ...process.env, PATH: toolPath() } });
	if (result.errorCode === 'ENOENT') {
		return { installed: false, running: false, peers: [] };
	}
	try {
		return parseTailscaleStatus(JSON.parse(result.stdout));
	} catch {
		// Installed, but the daemon does not answer (stopped, or signed out).
		return { installed: true, running: false, peers: [] };
	}
}

/** The peer with this host name (as given to `tailscale up --hostname`), online or not. */
export function findPeer(status: ITailscaleStatus, host: string): ITailscalePeer | undefined {
	const wanted = host.toLowerCase();
	const matches = status.peers.filter(peer => peer.hostName.toLowerCase() === wanted || peer.dnsName.toLowerCase().split('.')[0] === wanted);
	// A name seen twice (an old node not yet removed) resolves to the one that is online.
	return matches.find(peer => peer.online) ?? matches[0];
}

/** The peer's IPv4 tailnet address. */
export function peerIPv4(peer: ITailscalePeer): string | undefined {
	return peer.ips.find(ip => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip));
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ readonly ok: boolean; readonly status: number; text(): Promise<string> }>;

const TAILSCALE_API = 'https://api.tailscale.com/api/v2';

/**
 * A single-use, ephemeral, pre-approved auth key for one worker, made with an OAuth client.
 *
 * From Tailscale's documentation (read 2026-12-27):
 * - OAuth clients, https://tailscale.com/kb/1215/oauth-clients: the token endpoint is
 *   `https://api.tailscale.com/api/v2/oauth/token`, an OAuth 2.0 client credentials grant with
 *   `client_id` and `client_secret` as form fields; tokens last one hour. Creating auth keys needs
 *   the `auth_keys` scope, and the client's tags must be named in the call.
 * - API, "Create an auth key", https://tailscale.com/api#tag/keys/POST/tailnet/{tailnet}/keys
 *   (schema at https://api.tailscale.com/api/v2?outputOpenapiSchema=true): body
 *   `{ capabilities: { devices: { create: { reusable, ephemeral, preauthorized, tags } } },
 *   expirySeconds, description }`; the answer's `key` is shown once. `-` is the token's own tailnet.
 *
 * The secret and the key never reach a log: errors carry the status and a redacted body only.
 */
export async function mintAuthKey(clientId: string, clientSecret: string, tag: string, expirySeconds: number, description: string = 'volt worker', fetcher: Fetcher = fetch): Promise<string> {
	const secrets = [clientSecret];
	const timeout = () => AbortSignal.timeout(20_000);
	const fail = async (what: string, response: { readonly status: number; text(): Promise<string> }) => {
		const body = redactCredentials((await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300), secrets);
		const hint = response.status === 401 || response.status === 403
			? ' Check that the OAuth client has the auth_keys scope (write) and the tag tag:volt-worker.'
			: '';
		return new Error(`Tailscale ${what} failed (HTTP ${response.status}): ${body || 'no details'}.${hint}`);
	};

	let tokenResponse;
	try {
		tokenResponse = await fetcher(`${TAILSCALE_API}/oauth/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }).toString(),
			signal: timeout(),
		});
	} catch (error) {
		throw new Error(`Tailscale could not be reached: ${redactCredentials(String(error instanceof Error ? error.message : error), secrets)}`);
	}
	if (!tokenResponse.ok) {
		throw await fail('sign-in with the OAuth client', tokenResponse);
	}
	let accessToken: string | undefined;
	try {
		accessToken = asString(at(JSON.parse(await tokenResponse.text()), 'access_token'));
	} catch {
		accessToken = undefined;
	}
	if (!accessToken) {
		throw new Error('Tailscale sign-in with the OAuth client returned no access token.');
	}
	secrets.push(accessToken);

	const keyResponse = await fetcher(`${TAILSCALE_API}/tailnet/-/keys`, {
		method: 'POST',
		headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			capabilities: { devices: { create: { reusable: false, ephemeral: true, preauthorized: true, tags: [tag] } } },
			expirySeconds,
			// The API allows letters, digits, spaces, hyphens and underscores, up to 50 characters.
			description: description.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 50),
		}),
		signal: timeout(),
	});
	if (!keyResponse.ok) {
		throw await fail('auth key creation', keyResponse);
	}
	let key: string | undefined;
	try {
		key = asString(at(JSON.parse(await keyResponse.text()), 'key'));
	} catch {
		key = undefined;
	}
	if (!key) {
		throw new Error('Tailscale created an auth key but did not return it.');
	}
	return key;
}
