/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltSettingsPhoneHeader, onDidChangeSettingsPhoneHeader, setSettingsPhoneHeader, settingsPhoneHeader } from '../../browser/settingsPhoneHeader.js';

suite('Volt settings phone header', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a header whose height changes has Settings draw its list again, while it is the header', () => {
		const onDidChangeHeight = store.add(new Emitter<void>());
		let height = 212;
		const header: IVoltSettingsPhoneHeader = { get height() { return height; }, onDidChangeHeight: onDidChangeHeight.event, render: () => Disposable.None };
		let changes = 0;
		store.add(onDidChangeSettingsPhoneHeader(() => changes++));

		const registration = setSettingsPhoneHeader(header);
		assert.strictEqual(changes, 1);
		assert.strictEqual(settingsPhoneHeader(), header);

		height = 288;
		onDidChangeHeight.fire();
		assert.strictEqual(changes, 2);
		assert.strictEqual(settingsPhoneHeader()?.height, 288);

		registration.dispose();
		assert.strictEqual(changes, 3);
		assert.strictEqual(settingsPhoneHeader(), undefined);
		onDidChangeHeight.fire();
		assert.strictEqual(changes, 3, 'a header that left is not listened to');
	});

	test('a header that never changes its height needs no event', () => {
		const header: IVoltSettingsPhoneHeader = { height: 212, render: () => Disposable.None };
		let changes = 0;
		store.add(onDidChangeSettingsPhoneHeader(() => changes++));
		const registration = setSettingsPhoneHeader(header);
		assert.strictEqual(settingsPhoneHeader(), header);
		registration.dispose();
		assert.strictEqual(changes, 2);
	});
});
