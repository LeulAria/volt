/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The classes of a phone's segmented lists (voltMobile.css, "Segmented lists") on a row's surface.
// Where a row stands in its group comes from voltSegmentModel.ts.

import './voltMobile.css';
import { $ } from '../../dom.js';
import { VOLT_SEGMENT_CLASSES, VoltSegmentPosition } from './voltSegmentModel.js';

/** On the element that holds a list whose rows are segments: its rows paint nothing of their own. */
export const VOLT_SEGMENT_LIST_CLASS = 'volt-seg-list';
/** On a row's surface. The touch ripple stays inside it (voltTouchFeedback.ts `volt-ripple-host`). */
export const VOLT_SEGMENT_ROW_CLASSES: readonly string[] = ['volt-seg-row', 'volt-ripple-host'];

const POSITION_CLASSES = Object.values(VOLT_SEGMENT_CLASSES);

/**
 * Makes `surface` (an element inside a list's row, never the list's own row) a segment at
 * `position`, or a plain element again when it has none. The styles apply on phones only.
 */
export function setVoltSegment(surface: HTMLElement, position: VoltSegmentPosition | undefined): void {
	for (const name of VOLT_SEGMENT_ROW_CLASSES) {
		surface.classList.toggle(name, !!position);
	}
	setVoltSegmentPosition(surface, position);
}

/**
 * For a row whose content the list's own row lays out (its template is the list's row, with no
 * element of its own to be the surface): puts the surface in the row as a layer under its content,
 * and returns it for {@link setVoltSegmentPosition}. It shows on a phone only, and only once it has
 * a position; the row must keep its content clear of the surface's inset and of the gap under it.
 */
export function createVoltSegmentBackdrop(row: HTMLElement): HTMLElement {
	const surface = $('span.volt-seg-row.volt-seg-backdrop.volt-ripple-host');
	surface.setAttribute('aria-hidden', 'true');
	row.classList.add('volt-seg-backed');
	row.prepend(surface);
	return surface;
}

/** Only where the row stands, for an element that is a surface already or is styled by rules of its own. */
export function setVoltSegmentPosition(element: HTMLElement, position: VoltSegmentPosition | undefined): void {
	const wanted = position ? VOLT_SEGMENT_CLASSES[position] : undefined;
	for (const name of POSITION_CLASSES) {
		element.classList.toggle(name, name === wanted);
	}
}
