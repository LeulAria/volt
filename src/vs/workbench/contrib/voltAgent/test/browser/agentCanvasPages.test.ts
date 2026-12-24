/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { exportFileName } from '../../browser/visuals/canvas/canvasExport.js';
import { canvasFrameKind, canvasFrameLook, ICanvasCreate, isPaperKind, parseCanvasArgs } from '../../browser/visuals/canvas/canvasModel.js';
import { canvasFrameDocument } from '../../browser/visuals/canvas/canvasPage.js';

function parse(args: Record<string, unknown>): ICanvasCreate {
	const parsed = parseCanvasArgs(args);
	assert.ok(!('error' in parsed), 'error' in parsed ? parsed.error : '');
	return parsed as ICanvasCreate;
}

suite('Volt canvas pages (documents, decks, posts)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('document, slide and square kinds and what agents call them', () => {
		for (const [word, kind] of [['a4', 'document'], ['pdf', 'document'], ['letter', 'document'], ['deck', 'slide'], ['presentation', 'slide'], ['instagram', 'square'], ['poster', 'square']] as const) {
			assert.strictEqual(canvasFrameKind(word), kind, word);
		}
		assert.ok(isPaperKind('document') && isPaperKind('slide') && isPaperKind('square'));
		assert.ok(!isPaperKind('browser') && !isPaperKind('frame'));
	});

	test('pages get their sheet size; "letter" is the US page; an explicit size wins', () => {
		const doc = parse({
			title: 'Proposal',
			frames: [
				{ id: 'cover', kind: 'document', html: '<h1>Cover</h1>' },
				{ id: 'us', kind: 'letter', html: '<p>US</p>' },
				{ id: 'wide', kind: 'document', width: 1123, height: 794, html: '<p>Landscape</p>' },
				{ id: 'slide', kind: 'slide', html: '<p>Slide</p>' },
				{ id: 'post', kind: 'square', html: '<p>Post</p>' },
			],
		});
		const size = (id: string) => { const frame = doc.frames.find(f => f.id === id)!; return `${frame.width}x${frame.height}`; };
		assert.strictEqual(size('cover'), '794x1123');
		assert.strictEqual(size('us'), '816x1056');
		assert.strictEqual(size('wide'), '1123x794');
		assert.strictEqual(size('slide'), '1920x1080');
		assert.strictEqual(size('post'), '1080x1080');
	});

	test('ten pages lay out as a spread of five per row, not one strip', () => {
		const doc = parse({ title: 'Report', kind: 'document', frames: Array.from({ length: 10 }, (_, i) => ({ id: `p${i + 1}`, name: `${i + 1}`, html: '<p/>' })) });
		const rows = new Set(doc.frames.map(frame => frame.y));
		assert.strictEqual(rows.size, 2);
		assert.deepStrictEqual(doc.frames.slice(0, 5).map(frame => frame.y), [0, 0, 0, 0, 0]);
		assert.strictEqual(doc.frames[5].x, 0);
		assert.ok(doc.frames[5].y! > doc.frames[0].y! + 1123);
	});

	test('pages open light unless the page or the canvas sets a look; screens follow the user', () => {
		assert.strictEqual(canvasFrameLook({}, { kind: 'document' }, 'dark'), 'light');
		assert.strictEqual(canvasFrameLook({ theme: 'dark' }, { kind: 'document' }, 'light'), 'dark');
		assert.strictEqual(canvasFrameLook({}, { kind: 'slide', theme: 'dark' }, 'light'), 'dark');
		assert.strictEqual(canvasFrameLook({}, { kind: 'iphone' }, 'dark'), 'dark');
	});

	test('a fixed-size frame prints at its own size with its backgrounds', () => {
		const doc = parse({ title: 'Deck', frames: [{ id: 's1', kind: 'slide', html: '<h1>Hi</h1>' }, { id: 'full', kind: 'document', html: '<!doctype html><html><head><title>x</title></head><body>x</body></html>' }] });
		const body = canvasFrameDocument(doc, doc.frames[0], 'light');
		assert.ok(body.includes('@page{size:1920px 1080px;margin:0}'), body);
		assert.ok(body.includes('print-color-adjust:exact'));
		const whole = canvasFrameDocument(doc, doc.frames[1], 'light');
		assert.ok(whole.includes('@page{size:794px 1123px;margin:0}'), whole);
	});

	test('export file names keep the title and drop what file systems refuse', () => {
		assert.strictEqual(exportFileName('TONUM x Hagere TV: Proposal', 'pdf'), 'TONUM x Hagere TV Proposal.pdf');
		assert.strictEqual(exportFileName('  ', 'png'), 'Design.png');
		assert.strictEqual(exportFileName('a/b\\c', 'pdf'), 'a b c.pdf');
	});
});
