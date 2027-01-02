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
import { localize } from '../../../../../../nls.js';
import { createVoltButton, voltButtonClasses } from '../../chrome/voltButton.js';
import { renderVoltMark } from '../../remote/voltRemoteIntro.js';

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
	append(text, $('span.volt-mobile-install-detail')).textContent = localize('voltMobile.install.detail', "Full screen, like an app");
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

/** Line icons on a 24px grid, drawn with the text's colour (voltMobileInstall.css sets the stroke). */
const ICON_PATHS = {
	/** The Share button as iOS draws it: a box with an arrow leaving it. No codicon has that shape. */
	share: 'M12 14.5V3.5M8 7l4-4 4 4M8 10.5H6.5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H16',
	/** Add to Home Screen as iOS draws it: a plus in a rounded square. */
	add: 'M12 8.5v7M8.5 12h7M6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-11A2.5 2.5 0 0 1 6.5 4z',
	/** Four corners: the whole screen. */
	fullScreen: 'M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15',
	/** A grid of app icons: the home screen. */
	homeScreen: 'M5 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM15 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z',
	/** Two arrows round a circle: it updates itself. */
	update: 'M4 12a8 8 0 0 1 13.66-5.66L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.66 5.66L4 15M4 20v-5h5',
} as const;

function lineIcon(doc: Document, d: string): SVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('aria-hidden', 'true');
	const path = doc.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', d);
	svg.appendChild(path);
	return svg;
}

let openSheet: VoltSheet | undefined;

/**
 * Where an iPhone or iPad keeps "Add to Home Screen", in a sheet: the Volt mark, what an installed
 * Volt does that the page in the browser does not, then the two steps in the browser's Share menu.
 * Safari opens no prompt of its own, so both buttons only close the sheet.
 */
export function showIosInstallSheet(container: HTMLElement): void {
	if (openSheet) {
		return;
	}
	const doc = container.ownerDocument;
	const title = localize('voltMobile.install.sheet', "Install Volt");
	const sheet = openSheet = new VoltSheet({ container, ariaLabel: title, className: 'volt-mobile-install-sheet' });
	const store = new DisposableStore();
	sheet.onDidHide(() => {
		if (openSheet === sheet) {
			openSheet = undefined;
		}
		store.dispose();
		sheet.dispose();
	});

	const hero = append(sheet.body, $('.volt-mobile-install-hero'));
	renderVoltMark(append(hero, $('span.volt-mobile-install-mark')), 64);
	append(hero, $('h2.volt-mobile-install-heading')).textContent = title;
	append(hero, $('p.volt-mobile-install-lede')).textContent = localize('voltMobile.install.lede', "Add Volt to your home screen.");

	const benefits = append(sheet.body, $('ul.volt-mobile-install-benefits'));
	const benefit = (d: string, text: string) => {
		const item = append(benefits, $('li'));
		item.appendChild(lineIcon(doc, d));
		append(item, $('span')).textContent = text;
	};
	benefit(ICON_PATHS.fullScreen, localize('voltMobile.install.benefit.fullScreen', "Full screen, without the browser's bar"));
	benefit(ICON_PATHS.homeScreen, localize('voltMobile.install.benefit.homeScreen', "Opens from your home screen"));
	benefit(ICON_PATHS.update, localize('voltMobile.install.benefit.update', "Stays up to date by itself"));

	const steps = append(sheet.body, $('ol.volt-mobile-install-steps'));
	const step = (n: number, d: string, title: string, detail: string) => {
		const item = append(steps, $('li'));
		append(item, $('span.volt-mobile-install-step-number')).textContent = String(n);
		const text = append(item, $('span.volt-mobile-install-step-text'));
		append(text, $('span.volt-mobile-install-step-title')).textContent = title;
		append(text, $('span.volt-mobile-install-step-detail')).textContent = detail;
		append(item, $('span.volt-mobile-install-step-icon')).appendChild(lineIcon(doc, d));
	};
	step(1, ICON_PATHS.share, localize('voltMobile.install.step.share', "Tap Share"), localize('voltMobile.install.step.shareDetail', "In the browser's toolbar"));
	step(2, ICON_PATHS.add, localize('voltMobile.install.step.add', "Choose Add to Home Screen"), localize('voltMobile.install.step.addDetail', "Then tap Add"));

	const actions = append(sheet.body, $('.volt-mobile-install-actions'));
	const done = store.add(createVoltButton(actions, 'primary'));
	done.label = localize('voltMobile.install.gotIt', "Got It");
	store.add(done.onDidClick(() => sheet.hide()));
	const later = store.add(createVoltButton(actions, 'secondary'));
	later.element.classList.add('volt-mobile-install-later');
	later.label = localize('voltMobile.install.notNow', "Not Now");
	store.add(later.onDidClick(() => sheet.hide()));
	sheet.show();
}
