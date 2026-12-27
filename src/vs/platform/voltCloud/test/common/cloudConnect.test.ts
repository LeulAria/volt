/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { bootstrapScript, redactCredentials, scanForCredentials } from '../../common/cloudBootstrap.js';
import { checksForVia, cloudRelayUrl, relayCheck, relayRunnerOf, resolveConnectVia } from '../../common/cloudConnect.js';
import { newLaunchSteps } from '../../common/cloudLifecycle.js';
import type { ICloudSetupCheck } from '../../common/voltCloud.js';

const BASE = { workerId: 'w3f9a1c', host: 'volt-w3f9a1c', region: 'us-east-1', paramPrefix: '/volt-fabric/desktop/w3f9a1c', hours: 0 };
// Built at run time so this file holds nothing that looks like a credential.
const RELAY_TOKEN = `vrr${'_'}${'a1B2c3D4'.repeat(4)}`;

suite('Volt cloud: how machines connect', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the way in use: the choice, else Tailscale when its key is set, else Volt Relay', () => {
		assert.strictEqual(resolveConnectVia(undefined, undefined), 'relay');
		assert.strictEqual(resolveConnectVia(undefined, 'authKey'), 'tailscale');
		assert.strictEqual(resolveConnectVia(undefined, 'oauthClient'), 'tailscale');
		assert.strictEqual(resolveConnectVia('relay', 'oauthClient'), 'relay');
		assert.strictEqual(resolveConnectVia('tailscale', undefined), 'tailscale');
	});

	test('a relay a machine in AWS can use is public and https', () => {
		assert.strictEqual(cloudRelayUrl('https://relay.example.com/'), 'https://relay.example.com');
		assert.strictEqual(cloudRelayUrl('https://relay.example.com:8443/volt'), 'https://relay.example.com:8443/volt');
		for (const url of [undefined, '', 'http://relay.example.com', 'https://localhost:8787', 'https://192.168.1.4', 'https://10.0.0.2', 'https://mac.local', 'https://relay', 'https://user:pw@relay.example.com', 'https://relay.example.com/?a=$(id)']) {
			assert.strictEqual(cloudRelayUrl(url), undefined, String(url));
		}
	});

	test('the Volt Relay check says what is missing', () => {
		const none = relayCheck(undefined, undefined, false);
		assert.deepStrictEqual([none.id, none.ok, none.detail, none.fix], ['relay.url', false, 'Not connected', 'Connect to a Volt Relay']);
		assert.strictEqual(relayCheck('http://localhost:8787', undefined, false).fix, 'Use a relay with a public https address');
		assert.strictEqual(relayCheck('https://relay.example.com', { reachable: false, servesRunner: false, error: 'timeout' }, false).detail, 'Not reachable');
		assert.strictEqual(relayCheck('https://relay.example.com', { reachable: true, servesRunner: false }, false).fix, 'Update the relay');
		const ok = relayCheck('https://relay.example.com', { reachable: true, servesRunner: true }, false);
		assert.deepStrictEqual([ok.ok, ok.detail, ok.fix], [true, 'relay.example.com', undefined]);
	});

	test('each way shows only its own checks', () => {
		const check = (id: string, ok: boolean): ICloudSetupCheck => ({ id, label: id, ok });
		const all = [check('aws.cli', true), check('relay.url', true), check('tailscale.running', false), check('tailscale.join', false), check('tailscale.tag', true)];
		const relay = checksForVia(all, 'relay');
		assert.deepStrictEqual(relay.map(c => c.id), ['aws.cli', 'relay.url']);
		assert.strictEqual(relay.every(c => c.ok || c.optional), true, 'missing Tailscale does not block a relay setup');
		assert.deepStrictEqual(checksForVia(all, 'tailscale').map(c => c.id), ['aws.cli', 'tailscale.running', 'tailscale.join', 'tailscale.tag']);
	});

	test('a machine\'s runner is found on the relay by its host name', () => {
		const machines = [{ kind: 'client', name: 'volt-w3f9a1c', online: true }, { kind: 'runner', name: 'ci', online: true }, { kind: 'runner', name: 'volt-w3f9a1c', online: false }];
		assert.strictEqual(relayRunnerOf(machines, 'volt-w3f9a1c'), machines[2]);
		assert.strictEqual(relayRunnerOf(machines, 'volt-w000000'), undefined);
	});

	test('the launch steps of a relay machine are named for the relay', () => {
		assert.deepStrictEqual(newLaunchSteps('relay').map(step => step.label).filter(label => /relay/i.test(label)), ['Connect to Volt Relay', 'Start relay runner']);
		assert.strictEqual(newLaunchSteps('relay').length, newLaunchSteps().length);
		assert.strictEqual(newLaunchSteps('tailscale').some(step => /relay/i.test(step.label)), false);
	});

	test('the relay worker script has no Tailscale, no Volt server and no secret', () => {
		const script = bootstrapScript({ ...BASE, relayUrl: 'https://relay.example.com/' });
		assert.strictEqual(/tailscale/i.test(script), false, 'no Tailscale line');
		assert.strictEqual(script.includes('volt-server.service'), false);
		assert.ok(script.includes('/volt-fabric/desktop/w3f9a1c/relay-code'), 'the pairing code comes from SSM');
		assert.ok(script.includes('aws ssm delete-parameter'), 'and is deleted once read');
		assert.ok(script.includes('VOLT_RELAY="https://relay.example.com"'));
		assert.ok(script.includes('https://relay.example.com/runner.json'));
		assert.ok(script.includes('Environment=VOLT_RELAY_URL=https://relay.example.com'));
		assert.ok(script.includes('volt-runner.service'));
		assert.strictEqual(/VOLT_RELAY_(TOKEN|PAIRING_CODE)=/.test(script), false, 'neither the code nor the token is in the unit or an argument');
		assert.ok(script.indexOf('stage "joined"') < script.indexOf('stage "installing: system packages"'), 'pairs before the long installs: a code lives 15 minutes');
		assert.ok(script.trimEnd().endsWith('step "bootstrap finished"'));
		assert.deepStrictEqual(scanForCredentials(script), []);
	});

	test('the tailnet worker script is unchanged by the choice', () => {
		const script = bootstrapScript(BASE);
		assert.ok(script.includes('tailscale up --auth-key="file:$key"'));
		assert.ok(script.includes('volt-server.service'));
		assert.strictEqual(script.includes('volt-runner'), false);
		assert.strictEqual(script.includes('relay'), false);
	});

	test('a relay address that could break out of the script is refused', () => {
		for (const relayUrl of ['http://relay.example.com', 'https://relay.example.com/$(id)', 'https://relay.example.com/"; rm -rf /', 'https://relay.example.com/a b']) {
			assert.throws(() => bootstrapScript({ ...BASE, relayUrl }), /relayUrl/, relayUrl);
		}
	});

	test('relay tokens are seen and redacted; a pairing code is redacted when named', () => {
		assert.deepStrictEqual(scanForCredentials(`token ${RELAY_TOKEN}`), ['Volt Relay token']);
		assert.strictEqual(redactCredentials(`Bearer ${RELAY_TOKEN} failed`), 'Bearer [redacted] failed');
		assert.strictEqual(redactCredentials(`Bearer ${RELAY_TOKEN.replace('vrr', 'vrc')}.`), 'Bearer [redacted].');
		assert.strictEqual(redactCredentials('code ABCD-EFGH is wrong', ['ABCD-EFGH']), 'code [redacted] is wrong');
		assert.strictEqual(redactCredentials('server vrr_short stays'), 'server vrr_short stays');
	});
});
