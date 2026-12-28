/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { afterEach, suite, test } from 'node:test';
import { chooseRoute, mergeRoutes, pairEnvironment, parsePairingLink } from '../src/environments.ts';
import { AGENT_SERVER_PROTOCOL_VERSION } from '../src/protocol.ts';

const SLUG = 'abcdefghijklmnopqrstuv';
const LINK = `https://relay.example.com/c/${SLUG}`;
const client = { label: 'Phone', kind: 'mobile' as const };

/** A relay whose link leads to `tunnel`, and Volt answering there. */
function fakeNetwork(state: { tunnel: string | null; environmentId?: string }) {
	const calls: string[] = [];
	(globalThis as { fetch?: unknown }).fetch = async (url: string) => {
		calls.push(url);
		const answer = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });
		if (url === `${LINK}.json`) {
			return answer({ name: 'My Mac', environmentId: 'env-1', url: state.tunnel, online: !!state.tunnel });
		}
		if (state.tunnel && url === `${state.tunnel}/.well-known/volt/environment`) {
			return answer({ environmentId: state.environmentId ?? 'env-1', label: 'Mac', protocol: AGENT_SERVER_PROTOCOL_VERSION, serverVersion: '1', platform: { os: 'darwin', arch: 'arm64' } });
		}
		if (state.tunnel && url === `${state.tunnel}/api/auth/pair`) {
			return answer({ token: 'device-token', deviceId: 'dev-1', environmentId: 'env-1', label: 'Mac', role: 'device', expiresAt: 1 });
		}
		return answer({ error: 'nope' }, 502);
	};
	return calls;
}

suite('Volt Relay links', () => {
	const original = globalThis.fetch;
	afterEach(() => {
		(globalThis as { fetch?: unknown }).fetch = original;
	});

	test('reads the fixed link, also inside volt://pair', () => {
		const expected = { kind: 'code', baseUrl: 'https://relay.example.com', code: 'ABCD2345', relay: LINK };
		assert.deepEqual(parsePairingLink(`${LINK}#code=ABCD2345`), expected);
		assert.deepEqual(parsePairingLink(`volt://pair?url=${encodeURIComponent(`${LINK}#code=ABCD2345`)}`), expected);
		assert.equal((parsePairingLink(`http://relay.example.com/c/${SLUG}#code=ABCD2345`) as { relay?: string }).relay, undefined);
	});

	test('pairs at the tunnel and follows it when its address changes', async () => {
		const state: { tunnel: string | null } = { tunnel: 'https://one.example.com' };
		fakeNetwork(state);
		const env = await pairEnvironment(parsePairingLink(`${LINK}#code=ABCD2345`)!, client);
		assert.equal(env.routes[0].baseUrl, 'https://one.example.com');
		assert.equal(env.routes[0].relay, LINK);
		state.tunnel = 'https://two.example.com';
		assert.equal((await chooseRoute(env)).baseUrl, 'https://two.example.com');
		assert.equal(mergeRoutes(env.routes, [{ baseUrl: 'https://two.example.com', kind: 'public', relay: LINK }]).length, 1);
	});

	test('never uses an address where another computer answers', async () => {
		const state: { tunnel: string | null; environmentId?: string } = { tunnel: 'https://one.example.com' };
		fakeNetwork(state);
		const env = await pairEnvironment(parsePairingLink(`${LINK}#code=ABCD2345`)!, client);
		state.environmentId = 'env-2';
		await assert.rejects(chooseRoute(env), /Can't reach/);
	});

	test('says when the computer is offline', async () => {
		fakeNetwork({ tunnel: null });
		await assert.rejects(pairEnvironment(parsePairingLink(`${LINK}#code=ABCD2345`)!, client), /My Mac is not connected to Volt Relay/);
	});
});
