/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A chat's round picture on a phone: its project's initial on a circle tinted by the project's
// name, with a small dot on its shoulder for what the chat is doing. The lists' rows, the status
// pill's sheet, the banner and the rail all draw the same one.

import './media/voltMobilePresence.css';
import { $, append } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { AgentHomeStatusBadgeKind } from '../../home/agentHomeModel.js';
import { IVoltMobileAvatar } from './voltMobileHomeModel.js';

/** What the dot on an avatar says; none for a chat at rest. */
export type VoltMobileAvatarTone = 'input' | 'working' | 'done' | 'failed';

/** The dot for a chat's status badge. A finished chat gets one only while its reply is unread. */
export function avatarToneOf(kind: AgentHomeStatusBadgeKind | undefined, unread: boolean): VoltMobileAvatarTone | undefined {
	switch (kind) {
		case 'input':
		case 'limited':
		case 'interrupted': return 'input';
		case 'working': return 'working';
		case 'failed': return 'failed';
		case 'done':
		case 'woke': return unread ? 'done' : undefined;
		default: return undefined;
	}
}

export interface IVoltMobileAvatarElement {
	readonly element: HTMLElement;
	/** Draws `avatar` (or `icon` in its place) with the dot for `tone`. */
	set(avatar: IVoltMobileAvatar, tone?: VoltMobileAvatarTone, icon?: ThemeIcon): void;
}

const TONES: readonly VoltMobileAvatarTone[] = ['input', 'working', 'done', 'failed'];

export function createMobileAvatar(parent: HTMLElement, className = ''): IVoltMobileAvatarElement {
	const element = append(parent, $(`span.volt-mobile-avatar${className ? `.${className}` : ''}`));
	element.setAttribute('aria-hidden', 'true');
	const face = append(element, $('span.face'));
	const dot = append(element, $('span.dot'));
	let drawn = '';
	return {
		element,
		set(avatar, tone, icon) {
			const key = `${avatar.initial}|${avatar.hue}|${tone ?? ''}|${icon?.id ?? ''}`;
			if (key === drawn) {
				return;
			}
			drawn = key;
			// The tint is the name's own hue over the page's surface, so it is opaque wherever it floats.
			face.style.background = `color-mix(in srgb, hsl(${avatar.hue} 62% 52%) 26%, var(--vscode-sideBar-background, var(--vscode-editor-background)))`;
			face.style.color = `color-mix(in srgb, hsl(${avatar.hue} 78% 64%) 72%, var(--vscode-foreground))`;
			if (icon) {
				face.replaceChildren(renderIcon(icon));
			} else {
				face.textContent = avatar.initial;
			}
			for (const candidate of TONES) {
				dot.classList.toggle(candidate, candidate === tone);
			}
			dot.hidden = !tone;
		},
	};
}
