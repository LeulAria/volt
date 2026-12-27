/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentScrollMemory } from '../../browser/editor/agentScrollMemory.js';

suite('agentScrollMemory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('each chat gets its own positions back when shown', () => {
		const memory = new AgentScrollMemory();
		memory.show('a');
		memory.record('a', 'card#0', 120);
		memory.record('a', 'tray#0', 40);
		memory.show('b');
		assert.deepStrictEqual([...memory.waiting()], []);
		memory.record('b', 'card#0', 7);
		memory.show('a');
		assert.deepStrictEqual([...memory.waiting()], [['card#0', 120], ['tray#0', 40]]);
		memory.show('b');
		assert.deepStrictEqual([...memory.waiting()], [['card#0', 7]]);
	});

	test('a scroller not drawn yet does not overwrite its waiting position', () => {
		const memory = new AgentScrollMemory();
		memory.show('a');
		memory.record('a', 'card#0', 120);
		memory.show('b');
		memory.show('a');
		memory.record('a', 'card#0', 0);
		memory.show('b');
		memory.show('a');
		assert.deepStrictEqual([...memory.waiting()], [['card#0', 120]]);
	});

	test('a settled scroller reports for itself again', () => {
		const memory = new AgentScrollMemory();
		memory.show('a');
		memory.record('a', 'card#0', 120);
		memory.show('a');
		memory.settle('card#0');
		assert.deepStrictEqual([...memory.waiting()], []);
		memory.record('a', 'card#0', 30);
		memory.show('a');
		assert.deepStrictEqual([...memory.waiting()], [['card#0', 30]]);
	});

	test('back at the top, expired and forgotten positions are dropped', () => {
		const memory = new AgentScrollMemory();
		memory.show('a');
		memory.record('a', 'card#0', 120);
		memory.record('a', 'tray#0', 40);
		memory.record('a', 'card#0', 0);
		memory.show('a');
		assert.deepStrictEqual([...memory.waiting()], [['tray#0', 40]]);
		memory.expire();
		assert.deepStrictEqual([...memory.waiting()], []);
		memory.record('a', 'tray#0', 55);
		memory.forget('a');
		memory.show('a');
		assert.deepStrictEqual([...memory.waiting()], []);
	});
});
