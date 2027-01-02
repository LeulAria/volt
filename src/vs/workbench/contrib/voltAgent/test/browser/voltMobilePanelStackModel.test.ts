/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VoltMobilePanelStackModel } from '../../browser/web/mobile/voltMobilePanelStackModel.js';

suite('Volt mobile panel stack model', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the chat shows until a panel opens', () => {
		const model = new VoltMobilePanelStackModel();
		assert.strictEqual(model.top, undefined);
		assert.deepStrictEqual(model.pages, []);
		assert.strictEqual(model.back(), undefined);
		assert.strictEqual(model.clear(), false);
	});

	test('a file opened from the Explorer is the next page, and Back returns to the list, then the chat', () => {
		const model = new VoltMobilePanelStackModel();
		assert.strictEqual(model.show('files'), true);
		assert.strictEqual(model.show('tabs'), true);
		assert.deepStrictEqual(model.pages, ['files', 'tabs']);
		assert.strictEqual(model.top, 'tabs');

		assert.strictEqual(model.back(), 'files', 'Back from the file shows the list');
		assert.deepStrictEqual(model.pages, ['files']);
		assert.strictEqual(model.back(), undefined, 'Back from the list shows the chat');
		assert.deepStrictEqual(model.pages, []);
	});

	test('the Explorer opened over the tabs goes back to the tabs', () => {
		const model = new VoltMobilePanelStackModel();
		model.show('tabs');
		model.show('files');
		assert.deepStrictEqual(model.pages, ['tabs', 'files']);
		assert.strictEqual(model.back(), 'tabs');
		assert.strictEqual(model.back(), undefined);
	});

	test('showing the page on top changes nothing, and a page under the top is gone back to', () => {
		const model = new VoltMobilePanelStackModel();
		model.show('files');
		assert.strictEqual(model.show('files'), false);
		model.show('tabs');
		assert.strictEqual(model.show('files'), true, 'the list comes back on top');
		assert.deepStrictEqual(model.pages, ['files'], 'the file opened over it left');
	});

	test('a page closed where it showed leaves with the pages over it', () => {
		const model = new VoltMobilePanelStackModel();
		model.show('files');
		model.show('tabs');
		assert.strictEqual(model.leave('files'), undefined, 'the list and the file over it are gone');
		assert.deepStrictEqual(model.pages, []);

		model.show('tabs');
		model.show('files');
		assert.strictEqual(model.leave('files'), 'tabs');
		assert.strictEqual(model.leave('files'), 'tabs', 'a page that is not open leaves nothing');
		assert.ok(model.has('tabs'));
		assert.ok(!model.has('files'));
		assert.strictEqual(model.clear(), true);
		assert.strictEqual(model.top, undefined);
	});
});
