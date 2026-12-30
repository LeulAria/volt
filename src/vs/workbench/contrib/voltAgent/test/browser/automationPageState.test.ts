/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { automationSelectionAfter, automationsPageParts, automationsPageState, firstAutomationDraft } from '../../browser/automations/automationPageState.js';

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

	test('shows the view tabs from the start, with the form or an empty calendar under them', () => {
		const shown = (...args: Parameters<typeof automationsPageParts>) => Object.entries(automationsPageParts(...args)).filter(([, on]) => on).map(([part]) => part);
		assert.deepStrictEqual({
			firstList: shown('first', 'list'),
			firstDay: shown('first', 'day'),
			firstWeek: shown('first', 'week'),
			firstMonth: shown('first', 'month'),
			listList: shown('list', 'list'),
			listMonth: shown('list', 'month'),
			noMatchList: shown('noMatch', 'list'),
			noMatchWeek: shown('noMatch', 'week'),
			loadingList: shown('loading', 'list'),
			loadingWeek: shown('loading', 'week'),
		}, {
			firstList: ['viewTabs', 'firstRun'],
			firstDay: ['viewTabs', 'newButton', 'calendar'],
			firstWeek: ['viewTabs', 'newButton', 'calendar'],
			firstMonth: ['viewTabs', 'newButton', 'calendar'],
			listList: ['viewTabs', 'search', 'summary', 'newButton', 'builtIns', 'table'],
			listMonth: ['viewTabs', 'search', 'summary', 'newButton', 'builtIns', 'calendar'],
			noMatchList: ['viewTabs', 'search', 'summary', 'newButton', 'builtIns', 'noMatch'],
			noMatchWeek: ['viewTabs', 'search', 'summary', 'newButton', 'builtIns', 'noMatch'],
			loadingList: ['newButton'],
			loadingWeek: ['newButton'],
		});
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

	test('loading becomes the form when there are none, and the list when there are some', () => {
		const states = (total: number) => [false, true].map(ready => automationsPageState({ ready, total, matches: total }));
		assert.deepStrictEqual([states(0), states(1)], [['loading', 'first'], ['loading', 'list']]);
	});

	test('keeps the mode, workflow and tools picked in the form, with Memories once', () => {
		const draft = firstAutomationDraft({ sentence: 'Report', minutes: 0, newId, mode: 'Plan', workflowId: 'w', tools: [{ kind: 'memories' }, { kind: 'mcp', server: 'linear' }] });
		assert.deepStrictEqual([draft?.mode, draft?.workflowId, draft?.tools], ['Plan', 'w', [{ id: 't-1', kind: 'memories' }, { id: 't-1', kind: 'mcp', server: 'linear' }]]);
	});

	test('makes nothing without a sentence', () => {
		assert.strictEqual(firstAutomationDraft({ sentence: ' \n ', minutes: 0, newId }), undefined);
	});
});
