/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CloudConnectVia, ICloudMachineLink, ICloudSetupCheck } from './voltCloud.js';

// How a new cloud machine connects back to this computer: which way is in use, and the setup
// checks that way needs. Pure, so the choice and its checks are tested without AWS or a relay.

/** The relay path that hands a new machine the runner it was built with (apps/relay/src/server.mjs). */
export const RELAY_RUNNER_FILES_PATH = '/runner.json';

/**
 * The way in use: what the user chose, else Tailscale when its join key is already set up (so
 * nothing changes for a setup that works), else Volt Relay, which needs no account elsewhere.
 */
export function resolveConnectVia(stored: CloudConnectVia | undefined, tailscaleJoin: 'oauthClient' | 'authKey' | undefined, linkReady: boolean = false): CloudConnectVia {
	// Volt Link when it is set up (a sidecar to install is known) and nothing else was chosen or already works.
	return stored ?? (tailscaleJoin ? 'tailscale' : linkReady ? 'link' : 'relay');
}

export function isConnectVia(value: unknown): value is CloudConnectVia {
	return value === 'link' || value === 'relay' || value === 'tailscale';
}

// --- Volt Link

/** An iroh endpoint id: an ed25519 public key as 64 hex characters, or 52 of base32. Public. */
export function isLinkEndpointId(value: unknown): value is string {
	return typeof value === 'string' && /^(?:[0-9a-f]{64}|[a-z2-7]{52})$/.test(value);
}

/** An https address with no credentials, query or fragment: what may be written into a worker script. */
const LINK_HTTPS_URL = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~%+\/-]*)?$/;

/** The sidecar tarball's address when it is one a machine can be told to download: https only. */
export function linkSidecarUrl(url: string | undefined): string | undefined {
	return url && LINK_HTTPS_URL.test(url) && /\/[^/]+$/.test(url.slice('https://'.length)) ? url : undefined;
}

export function isLinkSha256(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** The relay URLs that are usable (https, nothing that could break out of a script), without duplicates. */
export function linkRelays(urls: readonly string[] | undefined): string[] {
	const usable = (urls ?? []).map(url => String(url).trim().replace(/\/+$/, '')).filter(url => LINK_HTTPS_URL.test(url));
	return [...new Set(usable)].slice(0, 4);
}

/** A comma or space separated list (an environment variable, a text field) as relay URLs. */
export function parseLinkRelays(text: string | undefined): string[] {
	return linkRelays((text ?? '').split(/[\s,]+/).filter(Boolean));
}

/**
 * The ticket a `volt-link connect` dials: `voltlink://<endpoint id>?relay=<url>`. It names only
 * public things (no invite secret, no pairing code), so it may be an argument.
 */
export function linkTicket(id: string, relays: readonly string[] = []): string {
	if (!isLinkEndpointId(id)) {
		throw new Error('That is not a Volt Link endpoint id.');
	}
	const relay = linkRelays(relays)[0];
	return `voltlink://${id}${relay ? `?relay=${encodeURIComponent(relay)}` : ''}`;
}

/** "direct, 23 ms" / "relay, 80 ms" / "not connected" */
export function describeLink(link: Pick<ICloudMachineLink, 'path' | 'rttMs'> | undefined): string {
	if (!link?.path) {
		return 'not connected';
	}
	return typeof link.rttMs === 'number' && Number.isFinite(link.rttMs) ? `${link.path}, ${Math.max(0, Math.round(link.rttMs))} ms` : link.path;
}

/**
 * The "Volt Link" setup checks: the sidecar this computer runs, and the one a new machine downloads.
 * `local`: whether this computer's sidecar was found (and where it was looked for).
 */
export function linkChecks(settings: { readonly sidecarUrl?: string; readonly sidecarSha256?: string; readonly relays?: readonly string[] }, local: { readonly found: boolean; readonly path: string }, optional: boolean): ICloudSetupCheck[] {
	const url = linkSidecarUrl(settings.sidecarUrl);
	const sha = isLinkSha256(settings.sidecarSha256) ? settings.sidecarSha256 : undefined;
	const relays = linkRelays(settings.relays);
	const machine: ICloudSetupCheck = !settings.sidecarUrl
		? {
			id: 'link.sidecar', label: 'Volt Link for new machines', ok: false, optional, detail: 'No download address', fix: 'Set where machines download Volt Link',
			help: 'A new machine installs the Volt Link sidecar from an https address and checks it against a SHA-256. Enter both under How machines connect.',
		}
		: !url
			? { id: 'link.sidecar', label: 'Volt Link for new machines', ok: false, optional, detail: 'Not an https address', fix: 'Use an https address for the Volt Link download', help: `${settings.sidecarUrl} is not an https address a machine can be told to download (no credentials, query or spaces).` }
			: !sha
				? { id: 'link.sidecar', label: 'Volt Link for new machines', ok: false, optional, detail: 'No SHA-256', fix: 'Enter the SHA-256 of the Volt Link download', help: 'A machine installs the download only when it matches this SHA-256 (64 hex characters).' }
				: { id: 'link.sidecar', label: 'Volt Link for new machines', ok: true, optional, detail: url.replace(/^https:\/\//, '').split('/')[0], help: `A new machine downloads ${url}, checks its SHA-256 and connects back to this computer directly. ${relays.length ? `Relays when no direct path opens: ${relays.join(', ')}.` : 'It uses the default relays when no direct path opens.'}` };
	return [
		local.found
			? { id: 'link.local', label: 'Volt Link on this computer', ok: true, optional, detail: 'Installed' }
			: { id: 'link.local', label: 'Volt Link on this computer', ok: false, optional, detail: 'Not found', fix: 'Reinstall Volt, or set VOLT_LINK_BIN', help: `The Volt Link sidecar was not found at ${local.path}.` },
		machine,
	];
}

/** The ids of the checks that only matter when machines connect over Volt Link. */
export const LINK_CHECK_IDS: readonly string[] = ['link.local', 'link.sidecar'];

/**
 * The relay's origin as a machine in AWS can use it: https, a public host, no credentials, no
 * query. Undefined for anything else (a relay on localhost or a private address cannot be reached
 * from EC2, and plain http would carry the pairing token in the clear).
 */
export function cloudRelayUrl(url: string | undefined): string | undefined {
	if (!url || !/^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/.test(url)) {
		return undefined;
	}
	const host = url.slice('https://'.length).split(/[/:]/)[0];
	if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host) || host.endsWith('.local') || !host.includes('.')) {
		return undefined;
	}
	return url.replace(/\/+$/, '');
}

/** What probing the relay from this computer found. */
export interface IRelayProbe {
	/** `/healthz` answered. */
	readonly reachable: boolean;
	/** It serves the runner files a new machine installs. */
	readonly servesRunner: boolean;
	/** Why it could not be reached, in a few words. */
	readonly error?: string;
}

/** The "Volt Relay" setup check. `url` is the relay this Volt is paired with, if any. */
export function relayCheck(url: string | undefined, probe: IRelayProbe | undefined, optional: boolean): ICloudSetupCheck {
	const base = { id: 'relay.url', label: 'Volt Relay', optional };
	if (!url) {
		return {
			...base, ok: false, detail: 'Not connected', fix: 'Connect to a Volt Relay',
			help: 'Run a Volt Relay on a server you own (apps/relay: "volt-relay serve"), then choose Connect to Volt Relay and paste the link it prints. A new machine connects out to it over TLS; nothing connects in to the machine.',
		};
	}
	const usable = cloudRelayUrl(url);
	if (!usable) {
		return {
			...base, ok: false, detail: url, fix: 'Use a relay with a public https address',
			help: `A machine in AWS cannot reach ${url}. Put the relay behind a public https address (VOLT_RELAY_PUBLIC_URL) and connect Volt to that address.`,
		};
	}
	if (!probe?.reachable) {
		return {
			...base, ok: false, detail: 'Not reachable', fix: 'Check that the relay is running',
			help: `${usable} did not answer from this computer${probe?.error ? ` (${probe.error})` : ''}.`,
		};
	}
	if (!probe.servesRunner) {
		return {
			...base, ok: false, detail: 'Needs an update', fix: 'Update the relay',
			help: `${usable} answers but does not offer ${RELAY_RUNNER_FILES_PATH}, which a new machine installs its runner from. Update the relay to this Volt's version.`,
		};
	}
	return { ...base, ok: true, detail: usable.replace(/^https:\/\//, ''), help: 'A new machine connects out to this relay over TLS and pairs with a single-use code. No Tailscale is needed.' };
}

/** The ids of the checks that only matter when machines join the tailnet. */
export const TAILSCALE_CHECK_IDS: readonly string[] = ['tailscale.running', 'tailscale.join', 'tailscale.tag'];

/** The checks of the way in use: the other way's checks are left out, not shown as failures. */
export function checksForVia(checks: readonly ICloudSetupCheck[], via: CloudConnectVia): ICloudSetupCheck[] {
	return checks.filter(check => via === 'link'
		? !TAILSCALE_CHECK_IDS.includes(check.id) && check.id !== 'relay.url'
		: !LINK_CHECK_IDS.includes(check.id) && (via === 'relay' ? !TAILSCALE_CHECK_IDS.includes(check.id) : check.id !== 'relay.url'));
}

/** The runner a relay lists for a machine: it takes the machine's host name ("volt-w3f9a1c"). */
export function relayRunnerOf<T extends { readonly kind?: string; readonly name?: string; readonly online?: boolean }>(machines: readonly T[], host: string): T | undefined {
	return machines.find(machine => machine.kind === 'runner' && machine.name === host);
}
