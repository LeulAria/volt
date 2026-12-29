/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { automationSelectionAfter, automationsPageState, firstAutomationDraft } from '../../browser/automations/automationPageState.js';

suite('Automations page states', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const newId = (prefix: string) => `${prefix}-1`;

	test('says nothing about an empty list before it was read', () => {
		assert.deepStrictEqual([
			automationsPageState({ ready: false, total: 0, matches: 0 }),
			automationsPageState({ ready: false, total: 3, matches: 3 }),
		], ['loading', 'loading']);
	});

	test('asks for the first automation when there are none, whatever is searched for', () => {
		assert.strictEqual(automationsPageState({ ready: true, total: 0, matches: 0 }), 'first');
	});

	test('tells a search without results from having none', () => {
		assert.deepStrictEqual([
			automationsPageState({ ready: true, total: 2, matches: 0 }),
			automationsPageState({ ready: true, total: 2, matches: 1 }),
		], ['noMatch', 'list']);
	});

	test('from empty to the first save, a second one, and back after the last delete', () => {
		let known: string[] | undefined;
		let selected: string | undefined;
		const seen: (string | undefined)[][] = [];
		const change = (ids: string[]) => {
			selected = automationSelectionAfter(known, ids, selected);
			known = ids;
			seen.push([automationsPageState({ ready: true, total: ids.length, matches: ids.length }), selected]);
		};
		change([]);
		change(['a']);
		change(['b', 'a']);
		change(['b']);
		change([]);
		change(['c']);
		assert.deepStrictEqual(seen, [
			['first', undefined],
			['list', 'a'],
			['list', 'a'],
			['list', undefined],
			['first', undefined],
			['list', 'c'],
		]);
	});

	test('the first read selects nothing by itself and keeps a selection it was given', () => {
		assert.deepStrictEqual([
			automationSelectionAfter(undefined, ['a', 'b'], undefined),
			automationSelectionAfter(undefined, ['a', 'b'], 'b'),
			automationSelectionAfter(undefined, ['a', 'b'], 'gone'),
		], [undefined, 'b', undefined]);
	});

	test('a sentence and a time make a daily automation that is on', () => {
		assert.deepStrictEqual(firstAutomationDraft({ sentence: '  Summarize commits \n', minutes: 9 * 60 + 5, newId, repository: { root: 'file:///w', name: 'w' }, modelRef: 'm' }), {
			name: 'Summarize commits',
			instructions: 'Summarize commits',
			enabled: true,
			triggers: [{ id: 'tr-1', provider: 'schedule', event: 'daily', schedule: { type: 'daily', time: '09:05' } }],
			repositories: [{ root: 'file:///w', name: 'w' }],
			tools: [{ id: 't-1', kind: 'memories' }],
			modelRef: 'm',
		});
	});

	test('makes nothing without a sentence', () => {
		assert.strictEqual(firstAutomationDraft({ sentence: ' \n ', minutes: 0, newId }), undefined);
	});
});
