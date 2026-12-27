/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pictureSize } from '../src/pictureSize.ts';

const png = bytes => {
	const data = Buffer.alloc(bytes, 7);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x05, 0xa0, 0, 0, 0x02, 0xd0]).copy(data);
	return `data:image/png;base64,${data.toString('base64')}`;
};

test('reads a picture of any length, small or cut off in the middle', () => {
	for (const bytes of [30, 31, 32, 299_999, 300_000, 300_001, 300_002, 2_900_000]) {
		assert.deepEqual(pictureSize(png(bytes)), { w: 1440, h: 720 }, `${bytes} bytes`);
	}
});

test('says nothing about what is not a picture', () => {
	assert.equal(pictureSize(`data:text/plain;base64,${Buffer.from('hello there').toString('base64')}`), undefined);
});
