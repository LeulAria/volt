/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { iconColumnHintText, iconColumnMove, iconColumnVisibleCount } from '../../browser/home/agentIconColumn.js';

suite('Agent icon column', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const icons = [32, 32, 32, 32];

	test('icons that do not fit leave room for "..."', () => {
		assert.strictEqual(iconColumnVisibleCount(icons, 2, 134, 32, false), 4, 'all fit exactly, and "..." is not needed');
		assert.strictEqual(iconColumnVisibleCount(icons, 2, 133, 32, false), 2, 'one pixel short: "..." takes a place too');
		assert.strictEqual(iconColumnVisibleCount(icons, 2, 134, 32, true), 3, '"..." shows for the Additional Views');
		assert.strictEqual(iconColumnVisibleCount(icons, 2, 168, 32, true), 4);
		assert.strictEqual(iconColumnVisibleCount(icons, 2, 20, 32, true), 0);
		assert.strictEqual(iconColumnVisibleCount([], 2, 0, 32, false), 0);
	});

	test('the note names the views that moved, and there is none when nothing did', () => {
		assert.strictEqual(iconColumnHintText([]), undefined);
		assert.strictEqual(iconColumnHintText(['Usage']), 'Usage moved to the ... menu.');
		assert.strictEqual(iconColumnHintText(['Fleet', 'Usage']), 'Fleet and Usage moved to the ... menu.');
		assert.strictEqual(iconColumnHintText(['Fleet', 'Usage', 'Pull Requests']), 'Fleet, Usage and Pull Requests moved to the ... menu.');
	});

	test('arrow keys go round, Home and End to the ends, other keys nowhere', () => {
		assert.strictEqual(iconColumnMove('ArrowDown', 0, 3), 1);
		assert.strictEqual(iconColumnMove('ArrowDown', 2, 3), 0);
		assert.strictEqual(iconColumnMove('ArrowUp', 0, 3), 2);
		assert.strictEqual(iconColumnMove('ArrowDown', -1, 3), 0);
		assert.strictEqual(iconColumnMove('Home', 2, 3), 0);
		assert.strictEqual(iconColumnMove('End', 0, 3), 2);
		assert.strictEqual(iconColumnMove('Enter', 0, 3), undefined);
		assert.strictEqual(iconColumnMove('ArrowDown', 0, 0), undefined);
	});
});
