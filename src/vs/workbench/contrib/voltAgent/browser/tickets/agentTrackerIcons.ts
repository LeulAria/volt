/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';

interface ITrackerMark {
	/** The path on its grid. */
	readonly d: string;
	readonly viewBox: string;
	/** The brand's own colour, for places that show the logo in colour; undefined keeps the text colour. */
	readonly brand?: string;
}

/**
 * The trackers' logos. Linear, Jira, GitHub, GitLab and Trello are the Simple Icons marks
 * (simpleicons.org, CC0-1.0) on their 24-unit grid. Merge has none there: its mark is our own,
 * two lines joining into one (several trackers behind one API), on a 16-unit grid.
 */
const MARKS: Record<VoltTicketProvider, ITrackerMark> = {
	linear: {
		viewBox: '0 0 24 24', brand: '#5E6AD2',
		d: 'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z',
	},
	jira: {
		viewBox: '0 0 24 24', brand: '#2684FF',
		d: 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z',
	},
	github: {
		// GitHub's mark is black or white: it keeps the text colour in every theme.
		viewBox: '0 0 24 24',
		d: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
	},
	gitlab: {
		viewBox: '0 0 24 24', brand: '#FC6D26',
		d: 'm23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z',
	},
	trello: {
		viewBox: '0 0 24 24', brand: '#0079BF',
		d: 'M21.147 0H2.853A2.86 2.86 0 000 2.853v18.294A2.86 2.86 0 002.853 24h18.294A2.86 2.86 0 0024 21.147V2.853A2.86 2.86 0 0021.147 0zM10.34 17.287a.953.953 0 01-.953.953h-4a.954.954 0 01-.954-.953V5.38a.953.953 0 01.954-.953h4a.954.954 0 01.953.953zm9.233-5.467a.944.944 0 01-.953.947h-4a.947.947 0 01-.953-.947V5.38a.953.953 0 01.953-.953h4a.954.954 0 01.953.953z',
	},
	merge: {
		viewBox: '0 0 16 16', brand: '#A78BFA',
		d: 'M2 3h3.2c1.6 0 2.5.8 3.2 2.1L9.6 7.2c.4.7.8 1 1.6 1H14v1.6h-2.8c-1.6 0-2.5-.8-3.2-2.1L6.8 5.6c-.4-.7-.8-1-1.6-1H2ZM2 11.4h3.2c.6 0 1-.2 1.3-.6l.9 1.4c-.6.6-1.3.8-2.2.8H2Z',
	},
};

export interface ITrackerIconOptions {
	/** Pixels; 16 by default. */
	readonly size?: number;
	/** In the brand's colour (Settings' tiles) instead of the text colour. */
	readonly brand?: boolean;
}

/** A tracker's logo, 16px, in the text colour of where it is put (or its brand colour). */
export function trackerIcon(provider: VoltTicketProvider, options?: ITrackerIconOptions): HTMLElement {
	const size = options?.size ?? 16;
	const mark = MARKS[provider];
	const host = $('span.volt-tracker-icon');
	host.setAttribute('aria-hidden', 'true');
	host.style.display = 'inline-flex';
	host.style.width = `${size}px`;
	host.style.height = `${size}px`;
	host.style.flexShrink = '0';
	if (options?.brand && mark.brand) {
		host.style.color = mark.brand;
	}
	const path = $.SVG('path', { 'd': mark.d, 'fill': 'currentColor', 'fill-rule': 'evenodd' });
	host.appendChild($.SVG('svg', { 'viewBox': mark.viewBox, 'width': String(size), 'height': String(size), 'focusable': 'false' }, path));
	return host;
}
