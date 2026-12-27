/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { FileAccess } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { columnName, formatCell, officeText, openZip, parseXml, readDelimited, readDocx, readPptx, readXlsx } from '../../common/officeDocument.js';

/** Written by python-docx, openpyxl and python-pptx, as agents write them. */
function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(FileAccess.asFileUri(`vs/workbench/contrib/voltAgent/test/node/fixtures/artifacts/${name}` as never).fsPath));
}

suite('Office documents', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('Word: headings, runs, lists, a table and a picture', async () => {
		const blocks = await readDocx(fixture('Requirements.docx'));
		const outline = blocks.map(block => block.type === 'table'
			? block.rows.map(row => row.map(cell => cell.map(inside => inside.type === 'paragraph' ? inside.runs.map(run => run.text).join('') : '').join('')))
			: `${block.heading ? `h${block.heading} ` : block.list !== undefined ? (block.numbered ? '1. ' : '- ') : ''}${block.runs.map(run => run.bold ? `*${run.text}*` : run.text).join('')}${block.images.map(image => `<${image.mime}>`).join('')}`);
		assert.deepStrictEqual(outline, [
			'h1 Coffee cart', 'h1 The idea', 'A mobile cart with *great* coffee, version 1.', '- Espresso', '- Cold brew', '1. Pick a site', '1. Open', [['Item', 'Price'], ['Latte', '$4']], '<image/png>',
		]);
	});

	test('Excel: sheets, formatted numbers, dates and formulas without a result', async () => {
		const [forecast, notes] = await readXlsx(fixture('Financial-Report.xlsx'));
		assert.deepStrictEqual([forecast.name, forecast.rows[0], forecast.rows[2], forecast.rows[7]], ['Forecast', ['Month', 'Revenue', 'Growth', 'Date'], ['M2', '$2,469.00', '10.0%', '2026-02-01'], ['', '=SUM(B2:B7)']]);
		assert.deepStrictEqual([forecast.numbers.has('1:1'), forecast.numbers.has('1:0'), notes.rows], [true, false, [['Second sheet']]]);
	});

	test('PowerPoint: placed titles, bullets, a picture and a filled shape', async () => {
		const { slides, width, height } = await readPptx(fixture('Pitch.pptx'));
		assert.deepStrictEqual([slides.length, width, height], [2, 720, 540]);
		const text = (index: number) => slides[index].shapes.map(shape => shape.image ? `<${shape.image.mime}>` : shape.paragraphs.map(paragraph => `${paragraph.bullet ? '- ' : ''}${paragraph.runs.map(run => run.text).join('')}`).join('/'));
		assert.deepStrictEqual([text(0), text(1)], [['Coffee cart v1', 'A small pitch'], ['Plan', '- Find a site/- Open the cart', '<image/png>', 'Go']]);
		// Its place comes from the layout: the slide itself names none.
		const title = slides[0].shapes[0];
		assert.ok(title.width > 0.5 && title.x > 0 && title.x + title.width <= 1 && title.y > 0.2);
		assert.strictEqual(slides[1].shapes[3].fill, '#1F6FEB');
	});

	test('text of each, to compare versions by', async () => {
		assert.match(await officeText('docx', fixture('Requirements.docx')) ?? '', /# Coffee cart\n[\s\S]*Latte \| \$4/);
		assert.match(await officeText('xlsx', fixture('Financial-Report.xlsx')) ?? '', /\[Forecast\]\nMonth\tRevenue/);
		assert.match(await officeText('pptx', fixture('Pitch.pptx')) ?? '', /\[2\]\nPlan\nFind a site/);
		assert.strictEqual(await officeText('odt', new Uint8Array()), undefined);
	});

	test('a file that is not what it says is refused', async () => {
		await assert.rejects(readDocx(new TextEncoder().encode('not a zip at all, just text')), /Not a zip/);
		await assert.rejects(readDocx(fixture('Pitch.pptx')), /Not a Word/);
		assert.throws(() => openZip(new Uint8Array(4)));
	});

	test('XML: entities, CDATA, self-closed elements and prefixes', () => {
		const root = parseXml('<?xml version="1.0"?><!-- c --><w:a r:id="r1" w:val="x &gt; y"><w:b/>1 &amp; &#x41;<![CDATA[<raw>]]></w:a>');
		const [a] = root.children;
		assert.deepStrictEqual([a.name, a.attributes, a.children.map(node => node.name), a.text], ['a', { 'r:id': 'r1', val: 'x > y' }, ['b'], '1 & A<raw>']);
	});

	test('separated values: quotes, line breaks in cells, and a last row without a line end', () => {
		const sheet = readDelimited('﻿name,note,n\r\n"Ada, L","said ""hi""\nthere",12\nx,,1.5%', ',');
		assert.deepStrictEqual(sheet.rows, [['name', 'note', 'n'], ['Ada, L', 'said "hi"\nthere', '12'], ['x', '', '1.5%']]);
		assert.deepStrictEqual([...sheet.numbers], ['1:2', '2:2']);
	});

	test('columns and number formats', () => {
		assert.deepStrictEqual([0, 25, 26, 701, 702].map(columnName), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
		assert.deepStrictEqual([
			formatCell(0.1 + 0.2, ''), formatCell(1234567.891, '#,##0.00'), formatCell(-5, '"$"#,##0'), formatCell(0.256, '0%'), formatCell(46023.5, 'yyyy-mm-dd h:mm'), formatCell(12, 'General'), formatCell(0.5, 'h:mm'),
		], ['0.3', '1,234,567.89', '-$5', '26%', '2026-01-01 12:00', '12', '12:00']);
	});
});
