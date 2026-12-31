/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerContainerMeta } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { parseIssueLine, rankedPriorities } from '../../common/agentIssueLine.js';

const ME = { id: 'u0', name: 'Leul Aria', login: 'leularia' };
const META: IVoltTrackerContainerMeta = {
	statuses: [],
	labels: [{ id: 'l1', name: 'bug', color: '#d73a4a' }, { id: 'l2', name: 'documentation' }],
	members: [ME, { id: 'u1', name: 'Amara Diallo', login: 'amara' }, { id: 'u2', name: 'Kenji Watanabe' }],
	priorities: [{ id: 'none', name: 'No priority' }, { id: 'low', name: 'Low', rank: 4 }, { id: 'urgent', name: 'Urgent', rank: 1 }, { id: 'high', name: 'High', rank: 2 }, { id: 'medium', name: 'Medium', rank: 3 }],
};

suite('Agent issue line', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('ranked priorities leave out "no priority" and go from the most urgent down', () => {
		assert.deepStrictEqual(rankedPriorities(META).map(item => item.id), ['urgent', 'high', 'medium', 'low']);
	});

	test('p1-p4, #label and @person are read and taken out of the title', () => {
		const parsed = parseIssueLine('Fix the login redirect p2 #bug @amara @me', META, ME);
		assert.strictEqual(parsed.title, 'Fix the login redirect');
		assert.strictEqual(parsed.priority?.id, 'high');
		assert.deepStrictEqual(parsed.labels.map(item => item.id), ['l1']);
		assert.deepStrictEqual(parsed.people.map(item => item.id), ['u1', 'u0']);
	});

	test('a label or person matches by the start of its name, once each', () => {
		const parsed = parseIssueLine('Docs #doc #documentation @kenji @Kenji', META, ME);
		assert.strictEqual(parsed.title, 'Docs');
		assert.deepStrictEqual(parsed.labels.map(item => item.id), ['l2']);
		assert.deepStrictEqual(parsed.people.map(item => item.id), ['u2']);
	});

	test('words that match nothing stay in the title', () => {
		const parsed = parseIssueLine('Support #42 and @nobody p9', META, ME);
		assert.strictEqual(parsed.title, 'Support #42 and @nobody p9');
		assert.strictEqual(parsed.priority, undefined);
		assert.deepStrictEqual(parsed.labels, []);
		assert.deepStrictEqual(parsed.people, []);
	});

	test('without the tracker\'s people and labels yet, only @me is read', () => {
		const parsed = parseIssueLine('Ship it p1 #bug @me', undefined, ME);
		assert.strictEqual(parsed.title, 'Ship it p1 #bug');
		assert.deepStrictEqual(parsed.people.map(item => item.id), ['u0']);
	});
});
