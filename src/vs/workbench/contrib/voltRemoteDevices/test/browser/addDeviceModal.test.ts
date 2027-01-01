/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { addDeviceKinds, resolveAddDeviceKind } from '../../browser/addDeviceModal.js';

suite('Add Device', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('offers Volt Connect first where Volt has a getvolt.dev account', () => {
		assert.deepStrictEqual(addDeviceKinds(true), ['connect', 'lan', 'tailscale', 'cloudflare', 'ssh']);
	});

	test('offers only the agent server\'s ways where Volt has no account (a browser workbench)', () => {
		assert.deepStrictEqual(addDeviceKinds(false), ['lan', 'tailscale', 'cloudflare', 'ssh']);
	});

	test('never offers Volt Link or Volt Relay', () => {
		for (const hasAccount of [true, false]) {
			const kinds = addDeviceKinds(hasAccount);
			assert.ok(!kinds.includes('link'), 'Volt Link');
			assert.ok(!kinds.includes('relay'), 'Volt Relay');
		}
	});

	test('opens on Volt Connect unless another offered way is asked for', () => {
		assert.strictEqual(resolveAddDeviceKind(undefined, true), 'connect');
		assert.strictEqual(resolveAddDeviceKind('cloudflare', true), 'cloudflare');
		assert.strictEqual(resolveAddDeviceKind(undefined, false), 'lan');
	});

	test('opens on the first way when a caller still asks for Volt Link or Volt Relay', () => {
		assert.strictEqual(resolveAddDeviceKind('link', true), 'connect');
		assert.strictEqual(resolveAddDeviceKind('relay', true), 'connect');
		assert.strictEqual(resolveAddDeviceKind('relay', false), 'lan');
		// Volt Connect asked for where there is no account to connect with.
		assert.strictEqual(resolveAddDeviceKind('connect', false), 'lan');
	});
});
