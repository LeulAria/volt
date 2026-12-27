/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildDeckPptx, storedZip } from '../../common/deckPptx.js';
import { openZip, readPptx } from '../../common/officeDocument.js';

suite('Volt deck as PowerPoint', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4E, 0x47, n]);

	test('a stored zip reads back file by file', async () => {
		const zip = openZip(storedZip([['a.txt', new TextEncoder().encode('one')], ['dir/b.bin', png(7)]]));
		assert.strictEqual(await zip.text('a.txt'), 'one');
		assert.deepStrictEqual([...(await zip.read('dir/b.bin'))!], [...png(7)]);
	});

	test('one slide per picture, in the deck\'s shape', async () => {
		const bytes = buildDeckPptx({ title: 'Arat & co <pitch>', width: 1920, height: 1080, slides: [{ png: png(1) }, { png: png(2) }, { png: png(3) }] });
		const presentation = await readPptx(bytes);
		assert.strictEqual(presentation.slides.length, 3);
		assert.strictEqual(Math.round(presentation.width / presentation.height * 1000), Math.round(1920 / 1080 * 1000));
		const zip = openZip(bytes);
		assert.deepStrictEqual([...(await zip.read('ppt/media/image2.png'))!], [...png(2)]);
		assert.match((await zip.text('docProps/core.xml'))!, /<dc:title>Arat &amp; co &lt;pitch&gt;<\/dc:title>/);
	});
});
