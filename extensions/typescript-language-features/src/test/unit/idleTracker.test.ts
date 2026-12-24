/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import { IdleTracker } from '../../tsServer/idleTracker';

suite('IdleTracker', () => {
	let now = 0;
	let timeout = 100;
	let inUse = false;
	let idle = 0;
	let tracker: IdleTracker;

	setup(() => {
		now = 0;
		timeout = 100;
		inUse = false;
		idle = 0;
		tracker = new IdleTracker({ timeoutMs: () => timeout, isInUse: () => inUse, onIdle: () => idle++, now: () => now });
		tracker.start();
	});

	teardown(() => tracker.stop());

	const checkAt = (time: number) => {
		now = time;
		tracker.check();
		return idle;
	};

	test('reports idle once after the timeout', () => {
		assert.deepStrictEqual([checkAt(99), checkAt(100), checkAt(500)], [0, 1, 1]);
	});

	test('a request in flight is use, however long it takes', async () => {
		let resolve!: () => void;
		tracker.track(new Promise<void>(r => resolve = r));
		assert.strictEqual(checkAt(1000), 0);
		now = 1050;
		resolve();
		await Promise.resolve();
		assert.deepStrictEqual([checkAt(1149), checkAt(1150)], [0, 1]);
	});

	test('a failed request settles too', async () => {
		tracker.track(Promise.reject(new Error('failed')));
		await Promise.resolve();
		assert.strictEqual(checkAt(100), 1);
	});

	test('a file being read keeps the server', () => {
		inUse = true;
		assert.strictEqual(checkAt(1000), 0);
		inUse = false;
		assert.deepStrictEqual([checkAt(1099), checkAt(1100)], [0, 1]);
	});

	test('0 turns it off', () => {
		timeout = 0;
		assert.strictEqual(checkAt(1_000_000), 0);
	});

	test('requests to an earlier server do not count for the next one', async () => {
		let resolve!: () => void;
		tracker.track(new Promise<void>(r => resolve = r));
		tracker.start();
		resolve();
		await Promise.resolve();
		assert.strictEqual(checkAt(100), 1);
	});
});
