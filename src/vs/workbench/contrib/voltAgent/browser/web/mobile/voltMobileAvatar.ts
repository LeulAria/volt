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
import { createBrandIcon } from '../../../../../services/voltRuntime/browser/providers/providerBrands.js';
import { AGENT_HOME_NEW_CHAT_ICON_PATH } from '../../home/agentHomeIcons.js';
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
	/**
	 * Draws the chat's model, as the desktop's row leads with it: its provider's mark on a plain round
	 * face, or New Chat's paper plane while the chat has no model yet, with the dot for `tone`.
	 */
	setModel(provider: string | undefined, tone?: VoltMobileAvatarTone): void;
}

const TONES: readonly VoltMobileAvatarTone[] = ['input', 'working', 'done', 'failed'];

/** New Chat's paper plane (the title bar's New Agent and the desktop's New Chat row), its view box cropped to the plane. */
export function createNewChatMark(doc: Document, className: string): SVGElement {
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('class', className);
	svg.setAttribute('viewBox', '1.1 1.1 21.8 21.8');
	svg.setAttribute('aria-hidden', 'true');
	const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', AGENT_HOME_NEW_CHAT_ICON_PATH);
	path.setAttribute('fill', 'none');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.5');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	return svg;
}

export function createMobileAvatar(parent: HTMLElement, className = ''): IVoltMobileAvatarElement {
	const element = append(parent, $(`span.volt-mobile-avatar${className ? `.${className}` : ''}`));
	element.setAttribute('aria-hidden', 'true');
	const face = append(element, $('span.face'));
	const dot = append(element, $('span.dot'));
	let drawn = '';
	const setTone = (tone: VoltMobileAvatarTone | undefined) => {
		for (const candidate of TONES) {
			dot.classList.toggle(candidate, candidate === tone);
		}
		dot.hidden = !tone;
	};
	return {
		element,
		set(avatar, tone, icon) {
			const key = `${avatar.initial}|${avatar.hue}|${tone ?? ''}|${icon?.id ?? ''}`;
			if (key === drawn) {
				return;
			}
			drawn = key;
			element.classList.remove('is-model');
			// The tint is the name's own hue over the page's surface, so it is opaque wherever it floats.
			face.style.background = `color-mix(in srgb, hsl(${avatar.hue} 62% 52%) 26%, var(--vscode-sideBar-background, var(--vscode-editor-background)))`;
			face.style.color = `color-mix(in srgb, hsl(${avatar.hue} 78% 64%) 72%, var(--vscode-foreground))`;
			if (icon) {
				face.replaceChildren(renderIcon(icon));
			} else {
				face.textContent = avatar.initial;
			}
			setTone(tone);
		},
		setModel(provider, tone) {
			const key = `model|${provider ?? ''}|${tone ?? ''}`;
			if (key === drawn) {
				return;
			}
			drawn = key;
			// The face's fill and colour come from the stylesheet: a mark in its own colours on a plain surface.
			element.classList.add('is-model');
			face.style.background = '';
			face.style.color = '';
			face.replaceChildren(provider ? createBrandIcon(provider, 22) : createNewChatMark(face.ownerDocument, 'volt-mobile-avatar-plane'));
			setTone(tone);
		},
	};
}
