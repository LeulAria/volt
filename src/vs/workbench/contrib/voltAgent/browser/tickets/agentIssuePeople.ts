/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentIssueFields.css';
import { $ } from '../../../../../base/browser/dom.js';
import { IVoltTicketRef } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerUser } from '../../../../../platform/voltTickets/common/voltTrackers.js';

/** People on issues: initials on their own colour, swapped for their picture once it loads. */

export function initials(name: string): string {
	const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
	return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A name's own colour, so the same person reads the same everywhere. */
export function avatarHue(name: string): number {
	let hash = 0;
	for (let i = 0; i < name.length; i++) {
		hash = (hash * 31 + name.charCodeAt(i)) | 0;
	}
	return Math.abs(hash) % 360;
}

/** Where a person's picture is: the tracker's own URL, else GitHub's avatar for a login. */
export function avatarUrl(user: Pick<IVoltTrackerUser, 'login' | 'avatarUrl'>, ref: Pick<IVoltTicketRef, 'provider' | 'host'>): string | undefined {
	if (user.avatarUrl && /^https:\/\//i.test(user.avatarUrl)) {
		return user.avatarUrl;
	}
	if (ref.provider === 'github' && user.login && /^[A-Za-z0-9-]+$/.test(user.login)) {
		return `https://${ref.host || 'github.com'}/${encodeURIComponent(user.login)}.png?size=40`;
	}
	return undefined;
}

/** Swaps an initials face for the picture at `url` once it loads; a picture that fails keeps the initials. */
export function loadAvatar(face: HTMLElement, url: string | undefined): void {
	if (!url) {
		return;
	}
	const img = $<HTMLImageElement>('img');
	img.alt = '';
	img.referrerPolicy = 'no-referrer';
	img.addEventListener('load', () => face.replaceChildren(img), { once: true });
	img.src = url;
}

/** A person's face for menus and fields (16px, `.volt-issue-person`). */
export function personAvatar(user: IVoltTrackerUser, ref: Pick<IVoltTicketRef, 'provider' | 'host'>): HTMLElement {
	const face = $('span.volt-issue-person');
	face.setAttribute('aria-hidden', 'true');
	face.textContent = initials(user.name || user.login || '?');
	face.style.setProperty('--volt-avatar-hue', String(avatarHue(user.login || user.name)));
	loadAvatar(face, avatarUrl(user, ref));
	return face;
}
