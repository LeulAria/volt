/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// "Install Volt", the first thing in a phone's Settings while the page at getvolt.dev is not
// installed as an app. The page knows whether it is and how it can be (voltHost.ts `install`): where
// the browser has a prompt, a tap opens it; on an iPhone or iPad there is none, so a tap opens a
// sheet that shows where the browser keeps "Add to Home Screen". Installed, or in a browser that
// cannot install, there is no row.

import './media/voltMobileInstall.css';
import { $, addDisposableListener, append } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IVoltHostInstall, VoltHostInstallState } from '../../../../../../base/browser/ui/voltMobile/voltHost.js';
import { VoltSheet } from '../../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { createVoltButton, voltButtonClasses } from '../../chrome/voltButton.js';

/** The row's height in Settings' list, with the room above and below it (voltMobileInstall.css). */
export const INSTALL_ROW_HEIGHT = 76;

/** Whether Settings offers the install: the browser's prompt can be opened, or the person adds the page from Share. */
export function offersInstall(state: VoltHostInstallState | undefined): boolean {
	return state === 'promptable' || state === 'manual-ios';
}

export interface IInstallRowOptions {
	readonly install: IVoltHostInstall;
	/** A tap that could open nothing says so. */
	readonly notify: (message: string) => void;
}

/** The row, when there is something to install; nothing otherwise. */
export function renderInstallRow(parent: HTMLElement, options: IInstallRowOptions): IDisposable {
	const store = new DisposableStore();
	const { install } = options;
	if (!offersInstall(install.state)) {
		return store;
	}
	const row = append(parent, $('button.volt-mobile-install.volt-tap-click.volt-touch-card')) as HTMLButtonElement;
	row.type = 'button';
	append(row, $('span.volt-mobile-install-icon')).appendChild(renderIcon(Codicon.arrowCircleDown));
	const text = append(row, $('span.volt-mobile-install-text'));
	append(text, $('span.volt-mobile-install-title')).textContent = localize('voltMobile.install.title', "Install Volt");
	append(text, $('span.volt-mobile-install-detail')).textContent = localize('voltMobile.install.detail', "Full screen, from your home screen");
	// The whole row is the button; this is how its action reads.
	const action = append(row, $('span.volt-mobile-install-action'));
	action.classList.add(...voltButtonClasses('primary'));
	action.textContent = localize('voltMobile.install.action', "Install");

	let asking = false;
	store.add(addDisposableListener(row, 'click', () => {
		if (install.state === 'manual-ios') {
			showIosInstallSheet(row.closest<HTMLElement>('.monaco-workbench') ?? row.ownerDocument.body);
			return;
		}
		if (asking) {
			return;
		}
		asking = true;
		row.classList.add('busy');
		const unavailable = () => options.notify(localize('voltMobile.install.unavailable', "This browser did not open its install prompt. Look for Install in the browser's menu."));
		// Called in the tap itself: a browser opens its prompt only then.
		install.prompt().then(outcome => {
			if (outcome === 'unavailable') {
				unavailable();
			}
		}, unavailable).finally(() => {
			asking = false;
			row.classList.remove('busy');
		});
	}));
	return store;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The Share button as iOS draws it: a box with an arrow leaving it. No codicon has that shape. */
function shareIcon(doc: Document): SVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('aria-hidden', 'true');
	const path = doc.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', 'M12 14.5V3.5M8 7l4-4 4 4M8 10.5H6.5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H16');
	svg.appendChild(path);
	return svg;
}

let openSheet: VoltSheet | undefined;

/** Where an iPhone or iPad keeps "Add to Home Screen": three steps, in a sheet. */
export function showIosInstallSheet(container: HTMLElement): void {
	if (openSheet) {
		return;
	}
	const title = localize('voltMobile.install.sheet', "Install Volt");
	const sheet = openSheet = new VoltSheet({ container, ariaLabel: title, title, className: 'volt-mobile-install-sheet' });
	const store = new DisposableStore();
	sheet.onDidHide(() => {
		if (openSheet === sheet) {
			openSheet = undefined;
		}
		store.dispose();
		sheet.dispose();
	});

	append(sheet.body, $('p.volt-mobile-install-lede')).textContent = localize('voltMobile.install.lede', "Add Volt to your home screen. It opens full screen, like an app.");
	const steps = append(sheet.body, $('ol.volt-mobile-install-steps'));
	const step = (icon: ThemeIcon | undefined, title: string, detail: string) => {
		const item = append(steps, $('li'));
		append(item, $('span.volt-mobile-install-step-icon')).appendChild(icon ? renderIcon(icon) : shareIcon(container.ownerDocument));
		const text = append(item, $('span.volt-mobile-install-step-text'));
		append(text, $('span.volt-mobile-install-step-title')).textContent = title;
		append(text, $('span.volt-mobile-install-step-detail')).textContent = detail;
	};
	step(undefined, localize('voltMobile.install.step.share', "Tap Share"), localize('voltMobile.install.step.shareDetail', "The square with an arrow, in the browser's toolbar."));
	step(Codicon.diffAdded, localize('voltMobile.install.step.add', "Choose Add to Home Screen"), localize('voltMobile.install.step.addDetail', "Scroll the list if you do not see it."));
	step(Codicon.check, localize('voltMobile.install.step.confirm', "Tap Add"), localize('voltMobile.install.step.confirmDetail', "Volt is on your home screen."));

	const done = store.add(createVoltButton(append(sheet.body, $('.volt-mobile-install-actions')), 'primary'));
	done.label = localize('voltMobile.install.done', "Done");
	store.add(done.onDidClick(() => sheet.hide()));
	sheet.show();
}
