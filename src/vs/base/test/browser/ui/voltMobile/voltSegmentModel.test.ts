/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { segmentPosition, segmentPositions, segmentPositionsById, segmentRowHeight, VOLT_SEGMENT_CLASSES, VOLT_SEGMENT_GAP, VOLT_SEGMENT_ROW, VOLT_SEGMENT_ROW_TWO_LINE } from '../../../../browser/ui/voltMobile/voltSegmentModel.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../common/utils.js';

suite('Volt segmented lists', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a row alone carries all four of the group\'s corners', () => {
		assert.strictEqual(segmentPosition(0, 1), 'only');
		assert.strictEqual(segmentPosition(0, 0), 'only');
	});

	test('the first and the last row carry the group\'s corners, the rows between none', () => {
		assert.deepStrictEqual([0, 1].map(index => segmentPosition(index, 2)), ['first', 'last']);
		assert.deepStrictEqual([0, 1, 2, 3].map(index => segmentPosition(index, 4)), ['first', 'middle', 'middle', 'last']);
	});

	test('an index outside the group reads as its nearest end', () => {
		assert.strictEqual(segmentPosition(-1, 3), 'first');
		assert.strictEqual(segmentPosition(7, 3), 'last');
	});

	test('rows with the same group that follow one another are one group', () => {
		const rows = ['a', 'a', 'a'];
		assert.deepStrictEqual(segmentPositions(rows, row => row), ['first', 'middle', 'last']);
	});

	test('a row with no group is no segment and parts the groups around it', () => {
		const rows: (string | undefined)[] = [undefined, 'a', 'a', undefined, 'a', undefined, undefined, 'a', 'a', 'a'];
		assert.deepStrictEqual(segmentPositions(rows, row => row), [
			undefined, 'first', 'last', undefined, 'only', undefined, undefined, 'first', 'middle', 'last',
		]);
	});

	test('a change of group starts a new one without a row between', () => {
		assert.deepStrictEqual(segmentPositions(['a', 'a', 'b', 'c', 'c'], row => row), ['first', 'last', 'only', 'first', 'last']);
	});

	test('the group may come from the row\'s index', () => {
		assert.deepStrictEqual(segmentPositions(['x', 'x', 'x', 'x'], (_row, index) => index < 2 ? 'top' : 'rest'), ['first', 'last', 'first', 'last']);
	});

	test('no rows, no positions', () => {
		assert.deepStrictEqual(segmentPositions([], () => 'a'), []);
		assert.strictEqual(segmentPositionsById([], () => 'id', () => 'a').size, 0);
	});

	test('positions by id leave out the rows that are no segment', () => {
		const rows = [{ id: 'title', group: undefined }, { id: 'one', group: 'g' }, { id: 'two', group: 'g' }];
		assert.deepStrictEqual([...segmentPositionsById(rows, row => row.id, row => row.group)], [['one', 'first'], ['two', 'last']]);
	});

	test('a row is its surface and the gap under it', () => {
		assert.strictEqual(VOLT_SEGMENT_GAP, 2);
		assert.strictEqual(segmentRowHeight(), VOLT_SEGMENT_ROW + VOLT_SEGMENT_GAP);
		assert.strictEqual(segmentRowHeight(VOLT_SEGMENT_ROW_TWO_LINE), 74);
	});

	test('every position has a class of its own', () => {
		assert.strictEqual(new Set(Object.values(VOLT_SEGMENT_CLASSES)).size, 4);
	});
});
