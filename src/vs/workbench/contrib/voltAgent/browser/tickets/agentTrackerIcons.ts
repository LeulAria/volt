/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTrackerIcons.css';
import { $ } from '../../../../../base/browser/dom.js';
import { VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';

interface ITrackerMark {
	/** The path on its grid. */
	readonly d: string;
	readonly viewBox: string;
	/** The brand's own colour, for places that show the logo in colour; undefined keeps the text colour. */
	readonly brand?: string;
	/** The colour of the tile under a white logo ({@link trackerLogo}), where the brand's colour is too light for one. */
	readonly tile?: string;
	/** What sits on the tile, when the path above is the filled shape itself (Trello's board, YouTrack's square). */
	readonly onTile?: string;
}

/**
 * The trackers' logos. Linear, Jira, GitHub, GitLab, Trello, Sentry, Asana, ClickUp and Shortcut
 * are the Simple Icons marks (simpleicons.org, CC0-1.0) on their 24-unit grid. YouTrack's is the
 * square of its logo with YT and the underline cut out. Merge has none there: its mark is our
 * own, two lines joining into one (several trackers behind one API), on a 16-unit grid.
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
		onTile: 'M10.34 17.287a.953.953 0 0 1-.953.953h-4a.954.954 0 0 1-.954-.953V5.38a.953.953 0 0 1 .954-.953h4a.954.954 0 0 1 .953.953zM19.573 11.82a.944.944 0 0 1-.953.947h-4a.947.947 0 0 1-.953-.947V5.38a.953.953 0 0 1 .953-.953h4a.954.954 0 0 1 .953.953z',
		d: 'M21.147 0H2.853A2.86 2.86 0 000 2.853v18.294A2.86 2.86 0 002.853 24h18.294A2.86 2.86 0 0024 21.147V2.853A2.86 2.86 0 0021.147 0zM10.34 17.287a.953.953 0 01-.953.953h-4a.954.954 0 01-.954-.953V5.38a.953.953 0 01.954-.953h4a.954.954 0 01.953.953zm9.233-5.467a.944.944 0 01-.953.947h-4a.947.947 0 01-.953-.947V5.38a.953.953 0 01.953-.953h4a.954.954 0 01.953.953z',
	},
	sentry: {
		// Sentry's purple is nearly black: on a dark surface the logo keeps the text colour, and its tile is the purple.
		viewBox: '0 0 24 24', tile: '#362D59',
		d: 'M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.48 15.48 0 0 1 8.53 12.811h-2.221A13.3 13.3 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.2 5.2 0 0 0-1.614-.913L.296 19.275a2.18 2.18 0 0 0 .812 2.999a2.24 2.24 0 0 0 1.086.288h6.983a9.32 9.32 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.24 17.24 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287q.043.918 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z',
	},
	asana: {
		viewBox: '0 0 24 24', brand: '#F06A6A',
		d: 'M18.78 12.653a5.22 5.22 0 1 0 0 10.44a5.22 5.22 0 0 0 0-10.44m-13.56 0a5.22 5.22 0 1 0 .001 10.439a5.22 5.22 0 0 0-.001-10.439m12-6.525a5.22 5.22 0 1 1-10.44 0a5.22 5.22 0 0 1 10.44 0',
	},
	clickup: {
		viewBox: '0 0 24 24', brand: '#7B68EE',
		d: 'm2 18.439l3.69-2.828c1.961 2.56 4.044 3.739 6.363 3.739c2.307 0 4.33-1.166 6.203-3.704L22 18.405C19.298 22.065 15.941 24 12.053 24C8.178 24 4.788 22.078 2 18.439M12.04 6.15l-6.568 5.66l-3.036-3.52L12.055 0l9.543 8.296l-3.05 3.509z',
	},
	shortcut: {
		viewBox: '0 0 24 24', brand: '#58B1E4',
		d: 'M7.665.545H24L16.604 8.44l7.254 7.036l-7.473 7.978L0 23.451l7.427-7.929L.202 8.514Zm1.095 16.27l-4.476 4.78l9.406.002Zm7.19 4.387l5.304-5.663l-5.92-5.742l-5.304 5.663ZM14 8.503L8.11 2.788L2.805 8.452l5.892 5.714Zm1.27-1.356l4.445-4.745h-9.336Z',
	},
	youtrack: {
		viewBox: '96 96 320 320', brand: '#FB43A8',
		d: 'M96 96h320v320H96ZM171.7 211l-43.9-75H153l27.2 47.9 3.2 6.9 3.2-6.9 26.5-47.8h24.8L194.7 211v45h-23ZM136 352h128v24H136ZM242.3 135.9h96.3V157h-36.4v99h-23.4v-99h-36.5Z',
		onTile: 'M171.7 211l-43.9-75H153l27.2 47.9 3.2 6.9 3.2-6.9 26.5-47.8h24.8L194.7 211v45h-23ZM136 352h128v24H136ZM242.3 135.9h96.3V157h-36.4v99h-23.4v-99h-36.5Z',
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

/**
 * A tracker's logo in white on a tile of its own colour, the way an app's icon looks: for the top
 * of a dialog or a card that is about that one tracker. `size` is the tile's side in pixels.
 * A tracker without a colour of its own (GitHub) gets a quiet tile and the text colour.
 */
export function trackerLogo(provider: VoltTicketProvider, size = 32): HTMLElement {
	const mark = MARKS[provider];
	const host = $('span.volt-tracker-logo');
	host.setAttribute('aria-hidden', 'true');
	host.style.width = `${size}px`;
	host.style.height = `${size}px`;
	host.style.borderRadius = `${Math.round(size * 0.25)}px`;
	const tile = mark.tile ?? mark.brand;
	if (tile) {
		host.classList.add('brand');
		host.style.backgroundColor = tile;
	}
	// A path made for the tile brings its own margin; a logo that fills its grid gets one here.
	const glyph = Math.round(size * (mark.onTile ? 0.86 : 0.56));
	const path = $.SVG('path', { 'd': mark.onTile ?? mark.d, 'fill': 'currentColor', 'fill-rule': 'evenodd' });
	host.appendChild($.SVG('svg', { 'viewBox': mark.viewBox, 'width': String(glyph), 'height': String(glyph), 'focusable': 'false' }, path));
	return host;
}
