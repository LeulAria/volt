/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SettingsPhoneStackModel } from '../../browser/settingsPhoneStackModel.js';

suite('Volt settings phone stack model', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const ids = (model: SettingsPhoneStackModel) => model.pages.map(page => page.id);

	test('the root list shows until a page is pushed', () => {
		const model = new SettingsPhoneStackModel();
		assert.strictEqual(model.depth, 0);
		assert.strictEqual(model.top, undefined);
		assert.strictEqual(model.title('Settings'), 'Settings');
		assert.strictEqual(model.backTitle('Settings'), undefined, 'the root has nothing to go back to');
		assert.deepStrictEqual(model.pop(), { move: 'none', removed: [], previousDepth: 0, depth: 0 });
	});

	test('a list, then the page a row opens, then back to each in turn', () => {
		const model = new SettingsPhoneStackModel();
		assert.deepStrictEqual(model.push({ id: 'section', title: 'Extensions' }), { move: 'push', removed: [], previousDepth: 0, depth: 1 });
		assert.strictEqual(model.title('Settings'), 'Extensions');
		assert.strictEqual(model.backTitle('Settings'), 'Settings');

		assert.deepStrictEqual(model.push({ id: 'item', title: 'GitLens' }), { move: 'push', removed: [], previousDepth: 1, depth: 2 });
		assert.strictEqual(model.title('Settings'), 'GitLens');
		assert.strictEqual(model.backTitle('Settings'), 'Extensions');
		assert.deepStrictEqual(ids(model), ['section', 'item']);

		assert.deepStrictEqual(model.pop(), { move: 'pop', removed: [{ id: 'item', title: 'GitLens' }], previousDepth: 2, depth: 1 });
		assert.strictEqual(model.title('Settings'), 'Extensions');

		assert.deepStrictEqual(model.pop(), { move: 'pop', removed: [{ id: 'section', title: 'Extensions' }], previousDepth: 1, depth: 0 });
		assert.strictEqual(model.title('Settings'), 'Settings');
	});

	test('pushing the page on top again only changes its title', () => {
		const model = new SettingsPhoneStackModel();
		model.push({ id: 'section', title: 'Providers & Models' });
		model.push({ id: 'item', title: 'Claude' });
		assert.deepStrictEqual(model.push({ id: 'item', title: 'Codex' }), { move: 'replace', removed: [], previousDepth: 2, depth: 2 });
		assert.strictEqual(model.title('Settings'), 'Codex');
		assert.deepStrictEqual(ids(model), ['section', 'item']);
		assert.strictEqual(model.push({ id: 'item', title: 'Codex' }).move, 'none', 'the same page with the same title changes nothing');
	});

	test('pushing a page that lies under others returns to it', () => {
		const model = new SettingsPhoneStackModel();
		model.push({ id: 'section', title: 'Volt' });
		model.push({ id: 'item', title: 'Composer' });
		model.push({ id: 'deeper', title: 'Send key' });
		const change = model.push({ id: 'section', title: 'Appearance' });
		assert.strictEqual(change.move, 'pop');
		assert.deepStrictEqual(change.removed.map(page => page.id), ['deeper', 'item'], 'the top page leaves first');
		assert.deepStrictEqual(ids(model), ['section']);
		assert.strictEqual(model.title('Settings'), 'Appearance');
	});

	test('removing a page takes the pages over it too, and clear leaves the root', () => {
		const model = new SettingsPhoneStackModel();
		model.push({ id: 'section', title: 'Providers & Models' });
		model.push({ id: 'item', title: 'Claude' });
		model.push({ id: 'deeper', title: 'Fable 5.2' });

		assert.strictEqual(model.remove('missing').move, 'none');
		assert.deepStrictEqual(model.remove('item').removed.map(page => page.id), ['deeper', 'item']);
		assert.deepStrictEqual(ids(model), ['section']);
		assert.ok(model.has('section'));
		assert.ok(!model.has('item'));

		model.push({ id: 'item', title: 'Codex' });
		const cleared = model.clear();
		assert.deepStrictEqual(cleared.removed.map(page => page.id), ['item', 'section']);
		assert.strictEqual(cleared.depth, 0);
		assert.strictEqual(model.clear().move, 'none');
	});

	test('a page can change its title without moving', () => {
		const model = new SettingsPhoneStackModel();
		model.push({ id: 'section', title: 'General' });
		model.push({ id: 'item', title: 'Editor' });
		assert.strictEqual(model.setTitle('section', 'Appearance'), true);
		assert.strictEqual(model.setTitle('section', 'Appearance'), false, 'the same title is no change');
		assert.strictEqual(model.setTitle('missing', 'Anything'), false);
		assert.strictEqual(model.title('Settings'), 'Editor');
		assert.strictEqual(model.backTitle('Settings'), 'Appearance');
	});
});
