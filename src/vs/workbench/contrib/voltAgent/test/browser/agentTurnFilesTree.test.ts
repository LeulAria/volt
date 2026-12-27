/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { compress, ICompressedTreeElement } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../browser/labels.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { ITurnFileChange } from '../../browser/chrome/agentTimeline.js';
import { AgentTurnFilesTree, countTurnFilesRows } from '../../browser/editor/agentTurnFilesTree.js';

suite('Agent Files Changed card', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const file = (path: string): ITurnFileChange => ({ path, verb: 'Edited', additions: 2, deletions: 1 } as ITurnFileChange);
	const files = [file('/work/src/vs/a.ts'), file('/work/src/vs/deep/er/b.ts'), file('/work/readme.md')];

	function create(width: string) {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const container = mainWindow.document.createElement('div');
		container.style.width = width;
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const labels = store.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const tree = store.add(instantiationService.createInstance(AgentTurnFilesTree, container, labels, () => { }, () => { }, undefined));
		return { container, tree, rows: () => container.querySelectorAll('.monaco-list-row').length };
	}

	test('a card holds its height without rows until it is laid out, and the rows then fill it exactly', () => {
		for (const asTree of [false, true]) {
			const card = create('500px');
			card.tree.setFiles(files, asTree);
			const reserved = card.container.style.height;
			assert.strictEqual(card.container.childElementCount, 0, 'no list before it is on screen');
			assert.ok(parseInt(reserved) > 0);

			card.tree.drawIn(mainWindow.document.createElement('div'));
			assert.strictEqual(card.container.childElementCount, 0, 'another chat is searched');
			card.tree.drawIn(mainWindow.document.body);
			assert.strictEqual(card.container.style.height, reserved, 'nothing under the card moves');
			assert.strictEqual(card.rows() * 26, parseInt(reserved));

			card.tree.setFiles(files.slice(0, 1), false);
			assert.strictEqual(card.rows(), 1, 'a change after that redraws the rows');
			assert.strictEqual(card.container.style.height, '26px');
		}
	});

	test('a folded card builds nothing', () => {
		const card = create('500px');
		card.container.style.display = 'none';
		card.tree.setFiles(files, false);
		card.tree.drawIn(mainWindow.document.body);
		assert.strictEqual(card.container.childElementCount, 0);
	});

	test('counts rows as the tree compresses them', () => {
		const leaf = (element: string): ICompressedTreeElement<string> => ({ element, incompressible: true });
		const elements: ICompressedTreeElement<string>[] = [
			{ element: 'src', children: [{ element: 'vs', children: [{ element: 'base', children: [leaf('a'), leaf('b')] }] }] },
			{ element: 'one', children: [leaf('c')] },
			{ element: 'two', children: [{ element: 'x', children: [leaf('d')] }, { element: 'y', children: [{ element: 'z', children: [leaf('e')] }] }] },
			leaf('f'),
		];
		const visible = (nodes: Iterable<ICompressedTreeElement<unknown>>): number => [...nodes].reduce((sum, node) => sum + 1 + visible(node.children ?? []), 0);
		assert.strictEqual(countTurnFilesRows(elements), visible(elements.map(compress)));
		assert.strictEqual(countTurnFilesRows(elements), 11);
	});
});
