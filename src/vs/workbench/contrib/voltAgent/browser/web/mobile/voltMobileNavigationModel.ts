/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The phone's bottom bar, without its DOM (voltMobileNavigation.ts draws it): which item is the one
// on screen, what its badge says, and how tall the floating pill and its strip are.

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
	/** The tab on screen: it opens into a lighter pill with its name beside its icon. */
	readonly active: boolean;
	/** The count on the icon's shoulder; none for 0. */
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
 * says the place is on screen; only one item is ever open, and an action never is.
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

/** The floating bar: a pill, the room over it, and how far it sits off the screen's bottom edge. */
export interface IVoltMobileNavMetrics {
	readonly pill: number;
	readonly gap: number;
	readonly lift: number;
	/** What the workbench leaves free at its bottom for the bar, the safe area included. */
	readonly total: number;
}

const NAV_PILL = 48;
const NAV_PILL_LANDSCAPE = 42;
const NAV_GAP = 6;
/** The home indicator sits in the safe area's lower part: the pill may come this far into it. */
const NAV_SAFE_OVERLAP = 12;

export function mobileNavMetrics(landscape: boolean, safeBottom: number): IVoltMobileNavMetrics {
	const pill = landscape ? NAV_PILL_LANDSCAPE : NAV_PILL;
	const lift = Math.max(NAV_GAP, Math.round(safeBottom) - NAV_SAFE_OVERLAP);
	return { pill, gap: NAV_GAP, lift, total: NAV_GAP + pill + lift };
}
