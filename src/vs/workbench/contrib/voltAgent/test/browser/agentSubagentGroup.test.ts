/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { groupProgressLabel, groupRowDescription, groupSummary, groupSummaryParts, ISubagentView, renderSubagentGroup } from '../../browser/chrome/agentSubagents.js';

function view(key: string, state: ISubagentView['state'], extra?: Partial<ISubagentView>): ISubagentView {
	return { key, title: `Task ${key}`, state, stateLabel: state === 'completed' ? 'Done' : state, openable: true, cancellable: state === 'running', source: 'volt', startedAt: 0, ...extra };
}

suite('Volt subagent group', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('summary parts count each state once, stopped and interrupted together, in reading order', () => {
		const views = [view('a', 'completed'), view('b', 'running'), view('c', 'failed'), view('d', 'running'), view('e', 'cancelled'), view('f', 'interrupted'), view('g', 'waiting')];
		assert.deepStrictEqual(groupSummaryParts(views).map(part => [part.state, part.count]), [['running', 2], ['waiting', 1], ['completed', 1], ['failed', 1], ['cancelled', 2]]);
		assert.strictEqual(groupSummary(views), '2 working · 1 needs input · 1 done · 1 failed · 2 stopped');
		assert.deepStrictEqual(groupSummaryParts([]), []);
	});

	test('the header says how far the group is while it works, and how it ended after', () => {
		assert.strictEqual(groupProgressLabel([view('a', 'running'), view('b', 'running')]), '2 working');
		assert.strictEqual(groupProgressLabel([view('a', 'running'), view('b', 'completed'), view('c', 'failed'), view('d', 'waiting')]), '2 of 4 done · 1 needs input · 1 failed');
		assert.strictEqual(groupProgressLabel([view('a', 'completed'), view('b', 'failed')]), '1 done · 1 failed');
	});

	test('a row leads with its state only when the state is the news', () => {
		assert.strictEqual(groupRowDescription({ state: 'running', stateLabel: 'Running', detail: 'Terminal' }), 'Terminal');
		assert.strictEqual(groupRowDescription({ state: 'waiting', stateLabel: 'Needs input', detail: 'Asks to run git push' }), 'Needs input: Asks to run git push');
		assert.strictEqual(groupRowDescription({ state: 'queued', stateLabel: 'Queued', detail: undefined }), 'Queued');
		assert.strictEqual(groupRowDescription({ state: 'completed', stateLabel: 'Done', detail: undefined }), '');
	});

	test('open, the agents are a VS Code list with status icons, a second line and inline actions; the workbench progress bar runs', () => {
		const store = disposables.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService(undefined, store);
		const parent = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(parent);
		store.add({ dispose: () => parent.remove() });
		const views = [
			view('a', 'running', { detail: 'Running the tests', modelLabel: 'Opus 5.5', providerId: 'claude-code' }),
			view('b', 'completed', { endedAt: 5000, modelLabel: 'Opus 5.5' }),
			view('c', 'failed', { endedAt: 3000, detail: 'Budget ran out', stateLabel: 'Failed' }),
			view('d', 'waiting', { stateLabel: 'Needs input' }),
		];
		const group = renderSubagentGroup(parent, views, { store, instantiationService, now: 10_000, id: 'g', expanded: true, onToggle: () => { }, onStop: () => { }, onOpen: () => { } });

		assert.strictEqual(group.querySelector('.volt-subagent-group-summary')!.textContent, '2 of 4 done · 1 needs input · 1 failed');
		assert.ok(group.querySelector('.volt-subagent-group-progress .monaco-progress-container'), 'the workbench progress bar');

		const list = group.querySelector<HTMLElement>('.volt-subagent-list')!;
		assert.ok(list.querySelector('.monaco-list'), 'a WorkbenchList');
		assert.strictEqual(list.style.height, '160px');
		const rows = [...list.querySelectorAll<HTMLElement>('.monaco-list-row .volt-subagent-item')];
		assert.deepStrictEqual(rows.map(row => row.dataset.state), ['running', 'completed', 'failed', 'waiting']);
		assert.ok(rows[0].querySelector('.volt-subagent-item-status .codicon-loading.codicon-modifier-spin'));
		assert.ok(rows[1].querySelector('.volt-subagent-item-status .codicon-pass-filled'));
		assert.ok(rows[2].querySelector('.volt-subagent-item-status .codicon-error'));
		assert.deepStrictEqual([rows[0].querySelector('.volt-subagent-item-model')!.textContent, rows[0].querySelector('.volt-subagent-item-description')!.textContent], ['Opus 5.5', 'Running the tests']);
		assert.strictEqual(rows[2].querySelector('.volt-subagent-item-description')!.textContent, 'Failed: Budget ran out');
		// Open and Stop while it works; only Open once it is done.
		assert.strictEqual(rows[0].querySelectorAll('.volt-subagent-item-actions .action-item').length, 2);
		assert.strictEqual(rows[1].querySelectorAll('.volt-subagent-item-actions .action-item').length, 1);
	});

	test('closed and finished, the header says how it ended and nothing else is made', () => {
		const store = disposables.add(new DisposableStore());
		const parent = mainWindow.document.createElement('div');
		const group = renderSubagentGroup(parent, [view('a', 'completed'), view('b', 'completed'), view('c', 'completed'), view('d', 'completed')], {
			store, instantiationService: undefined!, now: 0, id: 'g', expanded: false, onToggle: () => { },
		});
		assert.strictEqual(group.querySelector('.volt-subagent-group-summary')!.textContent, '4 done');
		assert.strictEqual(group.querySelectorAll('.volt-subagent-list').length, 0);
		assert.strictEqual(group.querySelectorAll('.monaco-progress-container').length, 0);
	});
});
