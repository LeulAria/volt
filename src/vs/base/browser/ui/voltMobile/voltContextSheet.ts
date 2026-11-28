/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A popover drawn in a context view (a small menu, a card beside its button) as a bottom sheet on a
// phone: the same content, pinned to the bottom edge over a dimmed page, with the sheet's grabber.
// A tap on the page, Escape or the system Back closes it. Nothing changes on a larger screen.

import './voltMobile.css';
import { $, addDisposableListener } from '../../dom.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../common/lifecycle.js';
import { openVoltSurface } from './voltSurfaces.js';
import { isVoltCompact } from './voltViewport.js';

/**
 * Call from a context view delegate's `render` with the container it was given. Returns what undoes
 * it (add it to the popover's own disposables); does nothing unless the window is phone-sized.
 */
export function presentContextViewAsSheet(container: HTMLElement, hide: () => void): IDisposable {
	const view = container.closest<HTMLElement>('.context-view') ?? (container.classList.contains('context-view') ? container : null);
	if (!view || !isVoltCompact()) {
		return Disposable.None;
	}
	const store = new DisposableStore();
	view.classList.add('volt-phone-sheet');
	const backdrop = view.parentElement?.insertBefore($('.volt-phone-sheet-backdrop'), view);
	store.add(toDisposable(() => {
		view.classList.remove('volt-phone-sheet');
		backdrop?.remove();
	}));
	if (backdrop) {
		store.add(addDisposableListener(backdrop, 'pointerdown', e => {
			e.preventDefault();
			hide();
		}));
	}
	store.add(openVoltSurface({ dismiss: hide, dismissible: true }));
	return store;
}
