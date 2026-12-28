/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltPairingUrl } from '../../../../../platform/voltAgentServer/common/protocol.js';
import { phoneLinkReach, pickPhoneLink } from '../../browser/composer/agentPhoneChip.js';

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
		assert.match(phoneLinkReach(relay), /anywhere through Volt Relay/);
		assert.match(phoneLinkReach(lan), /this Wi-Fi/);
	});
});
