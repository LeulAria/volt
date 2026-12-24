/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { addNoteOutline, describeNoteForAgent, noteSections, noteSkeletonHtml, normalizeSectionId, writeNoteSection } from '../../browser/notes/notesAgentDoc.js';
import { noteAuthorForModel } from '../../browser/notes/notesAgentTools.js';
import { serializeNoteDom, setNoteHtml } from '../../browser/notes/notesRichText.js';

suite('Volt Notes - a document an agent writes', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const doc = mainWindow.document;
	const skeleton = () => noteSkeletonHtml('Rent ledger: product spec', 'Dec 13, 2026 · Claude', ['Pitch: what it is', 'Why now: the rent laws', 'Risks & answers <b>']);

	test('the outline is a title, a byline and one placeholder per section', () => {
		const html = skeleton();
		assert.ok(html.startsWith('<h1>Rent ledger: product spec</h1>'), html);
		assert.ok(html.includes('Dec 13, 2026 · Claude'));
		assert.deepStrictEqual(noteSections(html, doc), [
			{ id: 's1', pending: true, label: 'Pitch: what it is' },
			{ id: 's2', pending: true, label: 'Why now: the rent laws' },
			{ id: 's3', pending: true, label: 'Risks & answers <b>' },
		]);
		assert.ok(!html.includes('<b>'), 'a hint is text, never markup');
	});

	test('writing a section fills its placeholder and leaves the others', () => {
		const result = writeNoteSection(skeleton(), 's1', '## Pitch\n\n**Wul** is a rent ledger.\n\n- one\n- two', doc);
		assert.ok(result);
		assert.strictEqual(result.how, 'filled');
		assert.strictEqual(result.sectionId, 's1');
		assert.ok(result.html.includes('<h2 data-section="s1">Pitch</h2>'), result.html);
		assert.ok(result.html.includes('<strong>Wul</strong>'));
		assert.deepStrictEqual(noteSections(result.html, doc).map(s => [s.id, s.pending]), [['s1', false], ['s2', true], ['s3', true]]);
		// It sits where its placeholder was: before the next one.
		assert.ok(result.html.indexOf('<li>two</li>') < result.html.indexOf('data-pending="s2"'));
	});

	test('writing a written section again replaces all of it and nothing else', () => {
		const first = writeNoteSection(skeleton(), 's1', '## Pitch\n\nOld text.\n\nMore old text.', doc)!;
		const second = writeNoteSection(first.html, 's2', '## Why now\n\nThe directive.', doc)!;
		const again = writeNoteSection(second.html, 's1', '## Pitch\n\nNew text.', doc)!;
		assert.strictEqual(again.how, 'rewritten');
		assert.ok(!again.html.includes('old text'), again.html);
		assert.ok(!again.html.includes('Old text'));
		assert.ok(again.html.includes('New text.'));
		assert.ok(again.html.includes('The directive.'));
		assert.ok(again.html.includes('<h1>Rent ledger: product spec</h1>'));
		assert.ok(again.html.indexOf('New text.') < again.html.indexOf('Why now'));
	});

	test('no section named: a new one at the end; an unknown one is refused', () => {
		const added = writeNoteSection(skeleton(), undefined, '## Appendix\n\nSources.', doc)!;
		assert.strictEqual(added.how, 'added');
		assert.strictEqual(added.sectionId, 's4');
		assert.ok(added.html.endsWith('<p>Sources.</p>'), added.html);
		assert.strictEqual(writeNoteSection(skeleton(), 's9', 'text', doc), undefined);
		assert.strictEqual(writeNoteSection(skeleton(), 's1', '   ', doc), undefined);
	});

	test('a section cannot bring a second title or its own markers', () => {
		const result = writeNoteSection(skeleton(), 's2', '# Why now\n\n<p data-pending="s3">mine</p>', doc)!;
		assert.ok(result.html.includes('<h2 data-section="s2">Why now</h2>'), result.html);
		assert.strictEqual((result.html.match(/data-pending="s3"/g) ?? []).length, 1);
		assert.strictEqual((result.html.match(/<h1>/g) ?? []).length, 1);
	});

	test('more outline continues the numbering', () => {
		const html = addNoteOutline(writeNoteSection(skeleton(), 's3', 'Done.', doc)!.html, ['Pricing', 'Validation'], doc);
		assert.deepStrictEqual(noteSections(html, doc).map(s => s.id), ['s1', 's2', 's3', 's4', 's5']);
		assert.deepStrictEqual(noteSections(html, doc).filter(s => s.pending).map(s => s.id), ['s1', 's2', 's4', 's5']);
	});

	test('the agent reads sections by id, placeholders as text to write', () => {
		const html = writeNoteSection(skeleton(), 's1', '## Pitch\n\nA rent ledger.', doc)!.html;
		const text = describeNoteForAgent(html, doc);
		assert.ok(text.includes('# Rent ledger: product spec'), text);
		assert.ok(text.includes('<!-- section s1 -->\n\n## Pitch\n\nA rent ledger.'), text);
		assert.ok(text.includes('<!-- section s2 (not written yet) -->\n\n[to write: Why now: the rent laws]'), text);
	});

	test('section ids are read leniently', () => {
		assert.strictEqual(normalizeSectionId('s2'), 's2');
		assert.strictEqual(normalizeSectionId('S02'), 's2');
		assert.strictEqual(normalizeSectionId(3), 's3');
		assert.strictEqual(normalizeSectionId('4'), 's4');
		assert.strictEqual(normalizeSectionId('Pitch'), undefined);
		assert.strictEqual(normalizeSectionId(0), undefined);
	});

	test('saving the page keeps the markers once: a split line does not start the section twice', () => {
		const page = doc.createElement('div');
		setNoteHtml(page, '<h2 data-section="s1">Pitch</h2><p>One</p><p data-pending="s2">Why now</p><p data-pending="s2">typed under it</p><ul><li><p data-section="s1">nested</p></li></ul>');
		const html = serializeNoteDom(page);
		assert.strictEqual((html.match(/data-section="s1"/g) ?? []).length, 1, html);
		assert.strictEqual((html.match(/data-pending="s2"/g) ?? []).length, 1, html);
	});

	test('the caret is labelled with the agent family', () => {
		assert.strictEqual(noteAuthorForModel('agent:claude:opus-5.5'), 'Claude');
		assert.strictEqual(noteAuthorForModel('agent:seed-grok:grok-4.7'), 'Grok');
		assert.strictEqual(noteAuthorForModel('agent:codex:gpt-6'), 'Codex');
		assert.strictEqual(noteAuthorForModel(undefined), 'Agent');
	});
});
