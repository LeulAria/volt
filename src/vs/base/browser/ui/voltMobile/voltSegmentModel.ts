/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A phone's lists are segmented: a group of rows, each its own surface, a hair apart, with large
// corners on the group's outside and small ones between two rows (voltMobile.css, "Segmented
// lists"). The lists stay virtual, so a row cannot ask its neighbours where it stands: this says
// it from the row's index and the group it belongs to. No DOM here.

/** Where a row stands in its group: which of its corners are the group's own. */
export type VoltSegmentPosition = 'only' | 'first' | 'middle' | 'last';

/** The room between two rows of a group, in px. It is the last part of each row's own height. */
export const VOLT_SEGMENT_GAP = 2;

/** A one-line row's surface, and a row of two lines (a title over its supporting text). */
export const VOLT_SEGMENT_ROW = 56;
export const VOLT_SEGMENT_ROW_TWO_LINE = 72;

/** A list row's height for a surface this tall: the surface and the gap under it. */
export function segmentRowHeight(surface: number = VOLT_SEGMENT_ROW): number {
	return surface + VOLT_SEGMENT_GAP;
}

/** The class each position puts on a row's surface. */
export const VOLT_SEGMENT_CLASSES: Readonly<Record<VoltSegmentPosition, string>> = {
	only: 'volt-seg-only',
	first: 'volt-seg-first',
	middle: 'volt-seg-middle',
	last: 'volt-seg-last',
};

/** The row at `index` of a group of `count` rows. */
export function segmentPosition(index: number, count: number): VoltSegmentPosition {
	if (count <= 1) {
		return 'only';
	}
	if (index <= 0) {
		return 'first';
	}
	return index >= count - 1 ? 'last' : 'middle';
}

/**
 * Where every row of a list stands. Rows that follow one another with the same group are one
 * group; a row with no group (a title over rows, a card of its own) is not a segment and parts
 * the groups around it.
 */
export function segmentPositions<T>(rows: readonly T[], groupOf: (row: T, index: number) => string | undefined): (VoltSegmentPosition | undefined)[] {
	const groups = rows.map(groupOf);
	const positions: (VoltSegmentPosition | undefined)[] = [];
	let start = 0;
	while (start < rows.length) {
		const group = groups[start];
		let end = start + 1;
		while (end < rows.length && groups[end] === group) {
			end++;
		}
		for (let index = start; index < end; index++) {
			positions.push(group === undefined ? undefined : segmentPosition(index - start, end - start));
		}
		start = end;
	}
	return positions;
}

/** The same, by each row's id: what a renderer looks its row up in. */
export function segmentPositionsById<T>(rows: readonly T[], idOf: (row: T) => string, groupOf: (row: T, index: number) => string | undefined): Map<string, VoltSegmentPosition> {
	const byId = new Map<string, VoltSegmentPosition>();
	segmentPositions(rows, groupOf).forEach((position, index) => {
		if (position) {
			byId.set(idOf(rows[index]), position);
		}
	});
	return byId;
}
