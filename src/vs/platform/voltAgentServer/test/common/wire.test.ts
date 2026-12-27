/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { fromWire, storedBytesIn, toWire } from '../../common/wire.js';

suite('agent server wire', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('bytes and URIs survive the round trip', () => {
		const value = { at: URI.file('/a/b.ts'), bytes: new Uint8Array([1, 2, 255]), list: [new Uint8Array([7])] };
		const back = fromWire<typeof value>(JSON.parse(JSON.stringify(toWire(value))));
		assert.strictEqual(back.at.toString(), value.at.toString());
		assert.deepStrictEqual([...back.bytes], [1, 2, 255]);
		assert.deepStrictEqual([...back.list[0]], [7]);
	});

	test('stored bytes go by reference only when asked, and only beside a ref', () => {
		const stored = { id: 'i1', ref: 'volt-attachment:aa.png', bytes: new Uint8Array(4_000_000) };
		const pasted = { id: 'i2', bytes: new Uint8Array([9]) };
		const messages = [{ mentions: [{ image: stored }, { image: pasted }] }, { mentions: [{ image: stored }] }];

		assert.ok(JSON.stringify(toWire(messages)).length > 10_000_000, 'inline by default');

		const json = JSON.stringify(toWire(messages, true));
		assert.ok(json.length < 500, `named, not sent: ${json.length}`);
		assert.strictEqual(stored.bytes.length, 4_000_000, 'the source is left as it was');

		const back = fromWire<typeof messages>(JSON.parse(json));
		const slots = storedBytesIn(back);
		assert.deepStrictEqual(slots.map(slot => slot.ref), ['volt-attachment:aa.png', 'volt-attachment:aa.png']);
		const bytes = new Uint8Array([5]);
		slots.forEach(slot => slot.set(bytes));
		assert.strictEqual(back[0].mentions[0].image.bytes, bytes);
		assert.strictEqual(back[1].mentions[0].image.bytes, bytes);
		assert.deepStrictEqual([...back[0].mentions[1].image.bytes], [9]);
		assert.deepStrictEqual(storedBytesIn(back), []);
	});
});
