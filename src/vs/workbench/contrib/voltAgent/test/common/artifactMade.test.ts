/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { madeFromTool, mergeMade, stepsByPlace } from '../../common/artifactMade.js';

suite('Volt artifact made', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads what office_edit did', () => {
		assert.deepStrictEqual(madeFromTool('office_edit', { path: 'Sales.xlsx', steps: [{ do: 'setCells', args: { sheet: 'Sales', cells: { A1: 'Month', B1: 'Total' } } }, { do: 'update_element', args: { slideIndex: 0, text: 'Hello' } }] }, 'Changed /p/Sales.xlsx\n1. setCells\n2. update_element: {"elementId":"x"}\nEvery formula calculates.'), {
			path: '/p/Sales.xlsx',
			made: { tool: 'office_edit', steps: ['Set cells: Sales, A1, B1', 'Update element: slide 1, "Hello"'], facts: ['Every formula calculates.'] },
		});
	});

	test('reads a render with its source and what its checks left open', () => {
		const text = 'Wrote /p/a film.mp4: 1920x1080, 600 frames at 60 fps, 21.4 MB, in 40 s.\nSound: -14.0 LUFS, peak -1.0 dB.\nFrom /p/film.html.\nNo hard cuts.\nChecked: 1 left as they are:\n1. The first frame is black.';
		assert.deepStrictEqual(madeFromTool('motion_render', { kind: 'video' }, text), {
			path: '/p/a film.mp4',
			made: { tool: 'motion_render', source: '/p/film.html', facts: ['1920x1080, 600 frames at 60 fps, 21.4 MB, in 40 s', 'Sound: -14.0 LUFS, peak -1.0 dB.', 'No hard cuts.'], checked: true, problems: ['The first frame is black.'] },
		});
		assert.strictEqual(madeFromTool('motion_render', {}, 'Wrote /p/a.mp4: 10x10.\nNot checked in this state: run it.')?.made.checked, false);
	});

	test('says nothing about calls that wrote no file', () => {
		assert.deepStrictEqual([madeFromTool('office_edit', {}, undefined), madeFromTool('motion_render', {}, '9 frames, left to right'), madeFromTool('note_read', {}, 'Wrote something')], [undefined, undefined, undefined]);
	});

	test('a long list is read by place, a short one step by step', () => {
		const many = [...Array.from({ length: 6 }, (_, i) => `Add element: slide 1, text, "${i}"`), 'Add slide', ...Array.from({ length: 4 }, () => 'Update element: slide 2'), 'Set cells: Sales, A1'];
		assert.deepStrictEqual(stepsByPlace(many), ['Slide 1: 6 changes', 'Add slide', 'Slide 2: 4 changes', 'Set cells: Sales, A1']);
		assert.deepStrictEqual(stepsByPlace(many.slice(0, 2)), many.slice(0, 2));
	});

	test('one turn is one record: all steps, the last result', () => {
		const first = { tool: 'office_edit', steps: ['A'], facts: ['old'] };
		assert.deepStrictEqual(mergeMade(first, { tool: 'office_edit', steps: ['B'], facts: ['new'] }), { tool: 'office_edit', steps: ['A', 'B'], facts: ['new'] });
	});
});
