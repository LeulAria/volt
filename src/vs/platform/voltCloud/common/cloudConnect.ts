/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CloudConnectVia, ICloudSetupCheck } from './voltCloud.js';

// How a new cloud machine connects back to this computer: which way is in use, and the setup
// checks that way needs. Pure, so the choice and its checks are tested without AWS or a relay.

/** The relay path that hands a new machine the runner it was built with (apps/relay/src/server.mjs). */
export const RELAY_RUNNER_FILES_PATH = '/runner.json';

/**
 * The way in use: what the user chose, else Tailscale when its join key is already set up (so
 * nothing changes for a setup that works), else Volt Relay, which needs no account elsewhere.
 */
export function resolveConnectVia(stored: CloudConnectVia | undefined, tailscaleJoin: 'oauthClient' | 'authKey' | undefined): CloudConnectVia {
	return stored ?? (tailscaleJoin ? 'tailscale' : 'relay');
}

export function isConnectVia(value: unknown): value is CloudConnectVia {
	return value === 'relay' || value === 'tailscale';
}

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
	return checks.filter(check => via === 'relay' ? !TAILSCALE_CHECK_IDS.includes(check.id) : check.id !== 'relay.url');
}

/** The runner a relay lists for a machine: it takes the machine's host name ("volt-w3f9a1c"). */
export function relayRunnerOf<T extends { readonly kind?: string; readonly name?: string; readonly online?: boolean }>(machines: readonly T[], host: string): T | undefined {
	return machines.find(machine => machine.kind === 'runner' && machine.name === host);
}
