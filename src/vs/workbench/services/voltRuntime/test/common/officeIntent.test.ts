/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { OFFICE_INTENT } from '../../common/harness/intent.js';

suite('Office intent', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('asks for work on a workbook, deck, document or PDF', () => {
		const asked = [
			'Add a margin column to Financial-Model.xlsx',
			'make an Excel file of our costs',
			'build a pivot table by region',
			'turn this into a pitch deck',
			'write speaker notes for slide 3',
			'draft a Word document for the client',
			'highlight the totals in the pdf',
			'what does Contract.PDF say about notice?',
		];
		assert.deepStrictEqual(asked.filter(prompt => !OFFICE_INTENT.test(prompt)), []);
	});

	test('leaves code and ordinary words alone', () => {
		const other = [
			'fix the failing test in parser.ts',
			'in other words, excellent',
			'add a keyword to the grammar',
			'move the sheet component to its own file',
			'make the table header sticky',
			'the slider does not slide',
		];
		assert.deepStrictEqual(other.filter(prompt => OFFICE_INTENT.test(prompt)), []);
	});
});
