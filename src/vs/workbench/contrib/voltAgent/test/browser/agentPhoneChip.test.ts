/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltPairingUrl } from '../../../../../platform/voltAgentServer/common/protocol.js';
import { IVoltSiteAccountState } from '../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { phoneConnectMode, phoneLinkReach, pickPhoneLink } from '../../browser/composer/agentPhoneChip.js';

suite('Agent phone chip', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const lan: IVoltPairingUrl = { kind: 'lan', url: 'http://192.168.0.2:1/pair#code=A' };
	const tailnet: IVoltPairingUrl = { kind: 'tailnet', url: 'http://100.70.0.2:1/pair#code=A' };
	const cloudflare: IVoltPairingUrl = { kind: 'public', via: 'cloudflare', url: 'https://a.trycloudflare.com/pair#code=A' };
	const relay: IVoltPairingUrl = { kind: 'public', via: 'relay', url: 'https://relay.example.com/c/x#code=A' };
	const loopback: IVoltPairingUrl = { kind: 'loopback', url: 'http://127.0.0.1:1/pair#code=A' };

	test('prefers a link that works from anywhere', () => {
		assert.strictEqual(pickPhoneLink([lan, tailnet, cloudflare, relay, loopback]), relay);
		assert.strictEqual(pickPhoneLink([lan, tailnet, cloudflare, loopback]), cloudflare);
		assert.strictEqual(pickPhoneLink([tailnet, lan, loopback]), lan);
		assert.strictEqual(pickPhoneLink([tailnet, loopback]), tailnet);
	});

	test('offers setup when only this computer can open the link', () => {
		assert.strictEqual(pickPhoneLink([loopback]), undefined);
	});

	test('says where the phone has to be', () => {
		assert.match(phoneLinkReach(relay), /anywhere/);
		assert.match(phoneLinkReach(lan), /this Wi-Fi/);
	});

	test('does not name Volt Relay or Volt Link in the card', () => {
		const link: IVoltPairingUrl = { kind: 'public', via: 'link', url: 'https://gateway.example.com/pair#code=A' };
		for (const url of [relay, link, cloudflare, lan, tailnet]) {
			assert.doesNotMatch(phoneLinkReach(url), /Volt Relay|Volt Link/);
		}
	});

	suite('Volt Connect in the card', () => {

		const signedOut: IVoltSiteAccountState = { available: true, account: undefined, signingIn: false, bridge: 'off' };
		const account = { email: 'demo@example.com', url: 'https://getvolt.dev/p2p' };
		const online: IVoltSiteAccountState = { available: true, account, signingIn: false, bridge: 'online' };

		test('shows nothing of it until Get Started chose it', () => {
			assert.strictEqual(phoneConnectMode(false, online, false, undefined), undefined);
			assert.strictEqual(phoneConnectMode(false, signedOut, true, 'failed'), undefined);
		});

		test('keeps today\'s card where Volt has no getvolt.dev account', () => {
			assert.strictEqual(phoneConnectMode(true, undefined, false, undefined), undefined);
		});

		test('shows the code once signed in and this computer is reachable', () => {
			assert.strictEqual(phoneConnectMode(true, online, false, undefined), 'qr');
		});

		test('says how to get this computer reachable while it is not', () => {
			for (const bridge of ['off', 'needsServer', 'connecting', 'offline'] as const) {
				assert.strictEqual(phoneConnectMode(true, { ...online, bridge }, false, undefined), 'bridge', bridge);
			}
		});

		test('waits on the browser while signing in, from here or from another window', () => {
			assert.strictEqual(phoneConnectMode(true, signedOut, true, undefined), 'signingIn');
			assert.strictEqual(phoneConnectMode(true, { ...signedOut, signingIn: true }, false, undefined), 'signingIn');
		});

		test('says why a sign-in failed, and is back to Get Started after a cancelled or ended one', () => {
			assert.strictEqual(phoneConnectMode(true, signedOut, false, 'The browser did not answer'), 'error');
			assert.strictEqual(phoneConnectMode(true, signedOut, false, undefined), undefined);
		});
	});
});
