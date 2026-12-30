/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { readOSStatistics } from '../../node/voltOsStatistics.js';

suite('Volt OS statistics', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the short reading has memory and load only', async () => {
		const stats = await readOSStatistics();
		assert.ok(stats.totalmem > 0 && stats.freemem >= 0 && stats.loadavg.length === 3);
		assert.strictEqual(stats.cpu, undefined);
		assert.strictEqual(stats.disk, undefined);
	});

	test('the detailed reading adds CPU time, memory in use and the home folder\'s disk', async () => {
		const stats = await readOSStatistics(true);
		assert.ok(stats.cpu && stats.cpu.total > 0 && stats.cpu.idle <= stats.cpu.total);
		assert.ok(stats.usedmem !== undefined && stats.usedmem > 0 && stats.usedmem <= stats.totalmem);
		assert.ok(stats.disk && stats.disk.total > 0 && stats.disk.free <= stats.disk.total);
	});
});
