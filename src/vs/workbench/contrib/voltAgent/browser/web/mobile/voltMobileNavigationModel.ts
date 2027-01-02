/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's bottom bar, without its DOM (voltMobileNavigation.ts draws it): which item is the one
// on screen, what its badge says, how tall the bar is, and where a chat's Back button leads.

import { localize } from '../../../../../../nls.js';

export interface IVoltMobileNavEntry {
	readonly id: string;
	readonly label: string;
	/** An action rather than a place (New Chat): never the one on screen. */
	readonly primary?: boolean;
	/** How many things wait there. */
	readonly badge?: number;
}

export interface IVoltMobileNavItemState {
	readonly id: string;
	/** The tab on screen: its icon and its name are bright, the others' are dimmed. */
	readonly active: boolean;
	/** The count on the icon's top right corner; none for 0. */
	readonly badge: string | undefined;
	readonly ariaLabel: string;
}

export function mobileNavBadgeText(count: number | undefined): string | undefined {
	if (!count || count <= 0) {
		return undefined;
	}
	return count > 99 ? '99+' : String(Math.floor(count));
}

/**
 * The bar's items as they are drawn. A tap lights its tab at once (`pending`), before the workbench
 * says the place is on screen; only one item is ever lit, and an action never is.
 */
export function mobileNavState(entries: readonly IVoltMobileNavEntry[], active: string | undefined, pending?: string): IVoltMobileNavItemState[] {
	const lit = entries.find(entry => entry.id === (pending ?? active) && !entry.primary)?.id;
	return entries.map(entry => {
		const badge = mobileNavBadgeText(entry.badge);
		return {
			id: entry.id,
			active: entry.id === lit,
			badge,
			ariaLabel: badge ? localize('voltMobile.nav.withCount', "{0}, {1} waiting on you", entry.label, entry.badge) : entry.label,
		};
	});
}

/** The bar across the bottom edge: its row of tabs, and the safe area (the home indicator) it fills under them. */
export interface IVoltMobileNavMetrics {
	/** The row of tabs. */
	readonly bar: number;
	/** The safe area under the row, painted by the bar. */
	readonly safe: number;
	/** What the workbench leaves free at its bottom for the bar, the safe area included. */
	readonly total: number;
}

const NAV_BAR = 56;
/** On its side a phone has little height: the row is as tall as its 44px targets need. */
const NAV_BAR_LANDSCAPE = 48;

export function mobileNavMetrics(landscape: boolean, safeBottom: number): IVoltMobileNavMetrics {
	const bar = landscape ? NAV_BAR_LANDSCAPE : NAV_BAR;
	const safe = Math.max(0, Math.round(safeBottom));
	return { bar, safe, total: bar + safe };
}

/** Where a chat's Back button leads when the phone has shown no tab yet (a reload that lands in a chat). */
export const MOBILE_NAV_HOME = 'home';

/**
 * The tab a chat's Back button returns to: the one the chat was opened from, while the bar still
 * lists it; Home otherwise, or the bar's first tab when it has no Home.
 */
export function mobileNavBackTarget(last: string | undefined, entries: readonly IVoltMobileNavEntry[]): string | undefined {
	const places = entries.filter(entry => !entry.primary);
	const known = (id: string | undefined) => places.find(entry => entry.id === id)?.id;
	return known(last) ?? known(MOBILE_NAV_HOME) ?? places[0]?.id;
}
