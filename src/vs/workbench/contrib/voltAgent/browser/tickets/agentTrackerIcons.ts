/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';

/**
 * One-colour marks on a 16px grid, drawn with `currentColor` so they take the row's text colour
 * in every theme. GitHub has a codicon and uses it.
 */
const MARKS: Record<Exclude<VoltTicketProvider, 'github'>, string> = {
	// A disc cut by three diagonal bands running out of its lower left.
	linear: 'M4.6 3 13 11.4A6 6 0 0 0 4.6 3ZM3.8 3.7l8.5 8.5q-.4.5-.9.8L3 4.6q.3-.5.8-.9ZM2.4 5.8l7.8 7.8a6 6 0 0 1-1.6.4L2 7.4a6 6 0 0 1 .4-1.6ZM2.2 9.6l4.2 4.2a6 6 0 0 1-4.2-4.2Z',
	// A diamond with a diamond cut out of it.
	jira: 'M8 1.2 14.8 8 8 14.8 1.2 8ZM8 5.4 5.4 8 8 10.6 10.6 8Z',
	// The fox head: two ears over a wide chin.
	gitlab: 'M8 14.4 1.4 9.5a.6.6 0 0 1-.2-.7L3.1 2.6a.3.3 0 0 1 .6 0L5.2 7h5.6l1.5-4.4a.3.3 0 0 1 .6 0l1.9 6.2a.6.6 0 0 1-.2.7Z',
	// A board with a long and a short column.
	trello: 'M3 1.5h10A1.5 1.5 0 0 1 14.5 3v10a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 13V3A1.5 1.5 0 0 1 3 1.5ZM4 3.8v8.2h3V3.8ZM9 3.8v5.2h3V3.8Z',
	// Two lines joining into one: several trackers behind one API.
	merge: 'M2 3h3.2c1.6 0 2.5.8 3.2 2.1L9.6 7.2c.4.7.8 1 1.6 1H14v1.6h-2.8c-1.6 0-2.5-.8-3.2-2.1L6.8 5.6c-.4-.7-.8-1-1.6-1H2ZM2 11.4h3.2c.6 0 1-.2 1.3-.6l.9 1.4c-.6.6-1.3.8-2.2.8H2Z',
};

/** A tracker's logo, 16px, in the text colour of where it is put. */
export function trackerIcon(provider: VoltTicketProvider): HTMLElement {
	const host = $('span.volt-tracker-icon');
	host.setAttribute('aria-hidden', 'true');
	host.style.display = 'inline-flex';
	host.style.width = '16px';
	host.style.height = '16px';
	host.style.flexShrink = '0';
	if (provider === 'github') {
		host.appendChild(renderIcon(Codicon.github));
		return host;
	}
	const path = $.SVG('path', { 'd': MARKS[provider], 'fill': 'currentColor', 'fill-rule': 'evenodd' });
	host.appendChild($.SVG('svg', { 'viewBox': '0 0 16 16', 'width': '16', 'height': '16', 'focusable': 'false' }, path));
	return host;
}
