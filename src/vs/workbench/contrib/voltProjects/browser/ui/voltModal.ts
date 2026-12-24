/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventHelper, getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { frostOverChatBackdrop } from '../../../voltAgent/browser/chat/agentChatBackground.js';
import { VoltSheet } from '../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { isVoltCompact } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';

export interface IVoltModalOptions {
	readonly title: string;
	readonly subtitle?: string;
	readonly width?: number;
	readonly height?: number;
	readonly className?: string;
	/** No title bar or close button: the body fills the panel, and the title is only its label. */
	readonly headless?: boolean;
	/** Builds the body. The returned disposable is released when the modal closes. */
	readonly render: (body: HTMLElement, close: () => void) => IDisposable;
	readonly onDidClose?: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])';

/**
 * A centred dialog inside the workbench window. The dim backdrop and the panel are separate
 * layers: the backdrop holds nothing that scrolls, and the panel is opaque and paint-contained,
 * which keeps the see-through agent window from smearing (see the volt-transparent-window skill).
 * Over a chat's picture the panel is frosted glass, still opaque (frostOverChatBackdrop).
 */
export function showVoltModal(layoutService: ILayoutService, options: IVoltModalOptions): IDisposable {
	// A phone has no room for a centred panel: the same body rises from the bottom edge.
	if (isVoltCompact()) {
		return showVoltModalSheet(layoutService, options);
	}
	const store = new DisposableStore();
	const container = layoutService.activeContainer;
	const previousFocus = getActiveElement();

	const backdrop = append(container, $('.volt-modal-backdrop'));
	const panel = append(container, $('.volt-modal'));
	if (options.className) {
		panel.classList.add(...options.className.split(' '));
	}
	panel.setAttribute('role', 'dialog');
	panel.setAttribute('aria-modal', 'true');
	panel.setAttribute('aria-label', options.title);
	panel.tabIndex = -1;
	panel.style.width = `min(${options.width ?? 760}px, calc(100% - 32px))`;
	panel.style.height = `min(${options.height ?? 520}px, calc(100% - 48px))`;

	let closeButton: HTMLButtonElement | undefined;
	if (!options.headless) {
		const header = append(panel, $('.volt-modal-header'));
		const titles = append(header, $('.volt-modal-titles'));
		append(titles, $('.volt-modal-title')).textContent = options.title;
		if (options.subtitle) {
			append(titles, $('.volt-modal-subtitle')).textContent = options.subtitle;
		}
		closeButton = append(header, $('button.volt-modal-close')) as HTMLButtonElement;
		closeButton.type = 'button';
		closeButton.setAttribute('aria-label', localize('voltModal.close', "Close"));
		closeButton.appendChild(renderIcon(Codicon.close));
	}
	const body = append(panel, $('.volt-modal-body'));

	let closed = false;
	const close = () => {
		if (closed) {
			return;
		}
		closed = true;
		store.dispose();
	};

	store.add(toDisposable(() => {
		backdrop.remove();
		panel.remove();
		options.onDidClose?.();
		if (isHTMLElement(previousFocus) && previousFocus.isConnected) {
			previousFocus.focus();
		}
	}));
	store.add(addDisposableListener(backdrop, 'mousedown', e => {
		EventHelper.stop(e, true);
		close();
	}));
	if (closeButton) {
		store.add(addDisposableListener(closeButton, 'click', e => {
			EventHelper.stop(e, true);
			close();
		}));
	}
	store.add(addDisposableListener(panel, 'keydown', e => {
		const event = new StandardKeyboardEvent(e);
		if (event.keyCode === KeyCode.Escape && !e.defaultPrevented) {
			EventHelper.stop(e, true);
			close();
		} else if (event.keyCode === KeyCode.Tab) {
			// Keep Tab inside the dialog.
			const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => element.offsetParent !== null);
			if (!focusable.length) {
				return;
			}
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			const active = getActiveElement();
			if (event.shiftKey && (active === first || !panel.contains(active))) {
				EventHelper.stop(e, true);
				last.focus();
			} else if (!event.shiftKey && active === last) {
				EventHelper.stop(e, true);
				first.focus();
			}
		}
	}));
	// Keystrokes stay in the dialog instead of reaching workbench keybindings.
	store.add(addDisposableListener(panel, 'keydown', e => e.stopPropagation()));
	store.add(options.render(body, close));
	store.add(frostOverChatBackdrop(panel));
	if (!panel.contains(getActiveElement())) {
		panel.focus();
	}
	return toDisposable(close);
}

/**
 * The dialog as a bottom sheet (a phone): nearly the whole screen, the title in the sheet's header
 * and the same `.volt-modal` panel inside, so each dialog's own styles still apply. A drag down,
 * the backdrop, Escape or Back closes it like the close button.
 */
function showVoltModalSheet(layoutService: ILayoutService, options: IVoltModalOptions): IDisposable {
	const store = new DisposableStore();
	const sheet = new VoltSheet({
		container: layoutService.activeContainer,
		ariaLabel: options.title,
		title: options.headless ? undefined : options.title,
		detents: ['large'],
		className: 'volt-modal-sheet',
	});
	const panel = append(sheet.body, $('.volt-modal.in-sheet'));
	if (options.className) {
		panel.classList.add(...options.className.split(' '));
	}
	if (options.subtitle && !options.headless) {
		append(panel, $('.volt-modal-subtitle.in-sheet')).textContent = options.subtitle;
	}
	const body = append(panel, $('.volt-modal-body'));

	let closed = false;
	const close = () => {
		if (!closed) {
			sheet.hide();
		}
	};
	store.add(sheet.onDidHide(() => {
		if (closed) {
			return;
		}
		closed = true;
		store.dispose();
		sheet.dispose();
		options.onDidClose?.();
	}));
	// Keystrokes stay in the dialog instead of reaching workbench keybindings.
	store.add(addDisposableListener(panel, 'keydown', e => e.stopPropagation()));
	store.add(options.render(body, close));
	sheet.show();
	return toDisposable(close);
}
