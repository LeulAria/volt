/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { bootstrapScript, redactCredentials, scanForCredentials } from '../../common/cloudBootstrap.js';
import { checksForVia, cloudRelayUrl, describeLink, isConnectVia, isLinkEndpointId, linkChecks, linkRelays, linkSidecarUrl, linkTicket, parseLinkRelays, relayCheck, relayRunnerOf, resolveConnectVia } from '../../common/cloudConnect.js';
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

	test('Volt Link is the way in use once it is set up and nothing else was chosen or works already', () => {
		assert.strictEqual(resolveConnectVia(undefined, undefined, true), 'link');
		assert.strictEqual(resolveConnectVia(undefined, undefined, false), 'relay');
		assert.strictEqual(resolveConnectVia(undefined, 'oauthClient', true), 'tailscale', 'a tailnet setup that works is left alone');
		assert.strictEqual(resolveConnectVia('relay', undefined, true), 'relay');
		assert.strictEqual(resolveConnectVia('link', 'authKey', false), 'link');
		assert.ok(isConnectVia('link') && isConnectVia('relay') && isConnectVia('tailscale'));
		assert.ok(!isConnectVia('iroh') && !isConnectVia(undefined));
	});

	test('a Volt Link ticket names the machine and one relay, and nothing secret', () => {
		const id = 'c4'.repeat(32);
		assert.strictEqual(linkTicket(id), `voltlink://${id}`);
		assert.strictEqual(linkTicket(id, ['https://relay.example.com/', 'https://other.example.com']), `voltlink://${id}?relay=https%3A%2F%2Frelay.example.com`);
		assert.strictEqual(linkTicket(id, ['http://relay.example.com']), `voltlink://${id}`, 'a relay that is not https is left out');
		assert.ok(!/secret|code/.test(linkTicket(id, ['https://relay.example.com'])));
		for (const bad of ['', 'abc', `${id}?secret=x`, id.toUpperCase(), `${id} --trust x`]) {
			assert.throws(() => linkTicket(bad), /endpoint id/, bad);
			assert.strictEqual(isLinkEndpointId(bad), false, bad);
		}
		assert.ok(isLinkEndpointId(id) && isLinkEndpointId('a2'.repeat(26)));
	});

	test('Volt Link relays and the sidecar address are https, and only that', () => {
		assert.deepStrictEqual(linkRelays(['https://relay.example.com/', ' https://relay.example.com ', 'http://x.example.com', 'https://r2.example.com:8443/link', 'https://a.example.com/$(id)']), ['https://relay.example.com', 'https://r2.example.com:8443/link']);
		assert.deepStrictEqual(parseLinkRelays('https://a.example.com, https://b.example.com\nnot-a-url'), ['https://a.example.com', 'https://b.example.com']);
		assert.deepStrictEqual(parseLinkRelays(undefined), []);
		assert.strictEqual(linkSidecarUrl('https://downloads.example.com/volt-link.tgz'), 'https://downloads.example.com/volt-link.tgz');
		for (const url of [undefined, '', 'http://downloads.example.com/volt-link.tgz', 'https://downloads.example.com', 'https://downloads.example.com/', 'https://downloads.example.com/x.tgz?token=1', 'https://u:p@downloads.example.com/x.tgz', 'file:///tmp/x.tgz']) {
			assert.strictEqual(linkSidecarUrl(url), undefined, String(url));
		}
	});

	test('the Volt Link checks say what is missing, in one line each', () => {
		const here = { found: true, path: '/app/apps/volt-link/bin/volt-link.mjs' };
		const sha = 'ab'.repeat(32);
		const none = linkChecks({}, here, false);
		assert.deepStrictEqual(none.map(check => [check.id, check.ok]), [['link.local', true], ['link.sidecar', false]]);
		assert.strictEqual(none[1].fix, 'Set where machines download Volt Link');
		assert.strictEqual(linkChecks({ sidecarUrl: 'http://x.example.com/a.tgz', sidecarSha256: sha }, here, false)[1].detail, 'Not an https address');
		assert.strictEqual(linkChecks({ sidecarUrl: 'https://x.example.com/a.tgz' }, here, false)[1].detail, 'No SHA-256');
		const ok = linkChecks({ sidecarUrl: 'https://x.example.com/a.tgz', sidecarSha256: sha, relays: ['https://relay.example.com'] }, here, false);
		assert.deepStrictEqual([ok[1].ok, ok[1].detail, ok[1].fix], [true, 'x.example.com', undefined]);
		const missing = linkChecks({ sidecarUrl: 'https://x.example.com/a.tgz', sidecarSha256: sha }, { found: false, path: '/nowhere/volt-link.mjs' }, false);
		assert.deepStrictEqual([missing[0].ok, missing[0].detail], [false, 'Not found']);
		assert.ok(missing[0].help?.includes('/nowhere/volt-link.mjs'));
	});

	test('a link is described by its path and round trip', () => {
		assert.strictEqual(describeLink({ path: 'direct', rttMs: 23.4 }), 'direct, 23 ms');
		assert.strictEqual(describeLink({ path: 'relay' }), 'relay');
		assert.strictEqual(describeLink({}), 'not connected');
		assert.strictEqual(describeLink(undefined), 'not connected');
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
		// Volt Link needs neither Tailscale nor a relay; the other ways never show its checks.
		const withLink = [...all, check('link.local', true), check('link.sidecar', false)];
		assert.deepStrictEqual(checksForVia(withLink, 'link').map(c => c.id), ['aws.cli', 'link.local', 'link.sidecar']);
		assert.deepStrictEqual(checksForVia(withLink, 'relay').map(c => c.id), ['aws.cli', 'relay.url']);
		assert.deepStrictEqual(checksForVia(withLink, 'tailscale').map(c => c.id), ['aws.cli', 'tailscale.running', 'tailscale.join', 'tailscale.tag']);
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
		assert.deepStrictEqual(newLaunchSteps('link').map(step => step.label), ['Launch instance', 'Boot', 'Connect over Volt Link', 'Install Volt', 'Start Volt server', 'Ready']);
		assert.strictEqual(newLaunchSteps('link').some(step => /tailnet|relay/i.test(step.label)), false);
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
