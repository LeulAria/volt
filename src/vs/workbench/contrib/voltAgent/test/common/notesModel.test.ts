/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyTextCase, groupNotes, INoteMeta, INotesIndex, mergeNotesIndex, noteHtmlToMarkdown, noteTitleAndExcerpt, parseNotesIndex } from '../../common/notes/notesModel.js';

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 13, 15, 0, 0).getTime();

function meta(id: string, edited: number, extra: Partial<INoteMeta> = {}): INoteMeta {
	return { id, title: id, excerpt: '', created: edited, edited, ...extra };
}

suite('Volt notes model', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the first line with text is the title, the rest the excerpt', () => {
		const html = '<h1>Launch plan</h1><p>Ship the <strong>beta</strong> on Friday.</p><ul><li>Docs</li><li>Video</li></ul>';
		assert.deepStrictEqual(noteTitleAndExcerpt(html), { title: 'Launch plan', excerpt: 'Ship the beta on Friday. \u2022 Docs \u2022 Video' });
		assert.deepStrictEqual(noteTitleAndExcerpt('<p><br></p><p>Second line</p>'), { title: 'Second line', excerpt: '' });
		assert.deepStrictEqual(noteTitleAndExcerpt(''), { title: '', excerpt: '' });
	});

	test('figures do not leak into the title', () => {
		const html = '<figure data-asset="a.png" data-mime="image/png"></figure><p>After the picture</p>';
		assert.strictEqual(noteTitleAndExcerpt(html).title, 'After the picture');
	});

	test('a note becomes Markdown, with a word for each figure', () => {
		const html = '<h1>Plan</h1><p>Do <em>this</em>.</p><ul><li data-checked="true">Done</li><li data-checked="false">Next</li></ul><figure data-board="b1"></figure><figure data-asset="a.png" data-mime="image/png"></figure>';
		const markdown = noteHtmlToMarkdown(html);
		assert.ok(markdown.startsWith('# Plan'), markdown);
		assert.ok(markdown.includes('- [x] Done'), markdown);
		assert.ok(markdown.includes('- [ ] Next'), markdown);
		assert.ok(markdown.includes('[drawing]'), markdown);
		assert.ok(markdown.includes('[image]'), markdown);
	});

	test('the index drops what it cannot read', () => {
		const index = parseNotesIndex({
			notes: [
				{ id: 'a', title: 'A', created: 1, edited: 2, pinned: true, font: 'serif', plan: { sessionId: 's', blockId: 'b' } },
				{ id: '../evil', title: 'x' },
				{ id: 'a', title: 'duplicate' },
				'nonsense',
				{ id: 'b', font: 'comic' },
			],
			lastOpened: 'a',
		});
		assert.deepStrictEqual(index.notes.map(note => note.id), ['a', 'b']);
		assert.deepStrictEqual(index.notes[0], { id: 'a', title: 'A', excerpt: '', created: 1, edited: 2, pinned: true, font: 'serif', plan: { sessionId: 's', blockId: 'b' } });
		assert.strictEqual(index.notes[1].font, undefined);
		assert.strictEqual(index.lastOpened, 'a');
		assert.deepStrictEqual(parseNotesIndex('broken').notes, []);
	});

	test('merging keeps both windows\' notes and the later change of each', () => {
		const at = (minutes: number) => NOW - DAY + minutes * 60_000;
		const ours: INotesIndex = { version: 1, notes: [meta('a', at(10), { title: 'ours' }), meta('b', at(30)), meta('d', at(5))] };
		const theirs: INotesIndex = { version: 1, notes: [meta('a', at(20), { title: 'theirs' }), meta('b', at(10), { deleted: at(40) }), meta('c', at(7)), meta('d', at(2), { deleted: at(3) })] };
		const merged = mergeNotesIndex(ours, theirs, NOW);
		const byId = new Map(merged.notes.map(note => [note.id, note]));
		assert.strictEqual(byId.get('a')?.title, 'theirs');
		assert.strictEqual(byId.get('b')?.deleted, at(40), 'a deletion after the edit wins');
		assert.ok(byId.has('c'));
		assert.strictEqual(byId.get('d')?.deleted, undefined, 'an edit after the deletion wins');
	});

	test('old tombstones are dropped', () => {
		const merged = mergeNotesIndex({ version: 1, notes: [meta('gone', 1, { deleted: NOW - 31 * DAY }), meta('recent', 1, { deleted: NOW - DAY })] }, { version: 1, notes: [] }, NOW);
		assert.deepStrictEqual(merged.notes.map(note => note.id), ['recent']);
	});

	test('notes group by day, pinned first, newest first, and search filters', () => {
		const index: INotesIndex = {
			version: 1,
			notes: [
				meta('old', NOW - 90 * DAY),
				meta('today-1', NOW - 60_000),
				meta('today-2', NOW - 1000),
				meta('yesterday', NOW - DAY),
				meta('week', NOW - 4 * DAY),
				meta('month', NOW - 20 * DAY),
				meta('pinned', NOW - 50 * DAY, { pinned: true }),
				meta('deleted', NOW, { deleted: NOW }),
			],
		};
		assert.deepStrictEqual(groupNotes(index, '', NOW).map(section => [section.group, section.notes.map(note => note.id)]), [
			['pinned', ['pinned']],
			['today', ['today-2', 'today-1']],
			['yesterday', ['yesterday']],
			['week', ['week']],
			['month', ['month']],
			['older', ['old']],
		]);
		assert.deepStrictEqual(groupNotes(index, 'TODAY', NOW).flatMap(section => section.notes.map(note => note.id)), ['today-2', 'today-1']);
	});

	test('letter case', () => {
		assert.strictEqual(applyTextCase('hello wORLD', 'upper'), 'HELLO WORLD');
		assert.strictEqual(applyTextCase('Hello WORLD', 'lower'), 'hello world');
		assert.strictEqual(applyTextCase('the quick-brown fox (jumps)', 'title'), 'The Quick-Brown Fox (Jumps)');
		assert.strictEqual(applyTextCase('first THING. second thing! third?', 'sentence'), 'First thing. Second thing! Third?');
	});
});
