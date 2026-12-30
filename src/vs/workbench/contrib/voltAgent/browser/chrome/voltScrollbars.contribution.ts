/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onDidRegisterWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { installVoltScrollbars } from './voltScrollbars.js';

/**
 * VS Code's scrollbar on every natively scrolling element, in the main window and each window
 * opened from it, on the desktop and in the browser alike.
 */
class VoltScrollbarsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltScrollbars';

	constructor(@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService) {
		super();
		this._register(Event.runAndSubscribe(onDidRegisterWindow, ({ window, disposables }) => {
			const install = () => {
				// A window opened from this one is registered before its container is in its page.
				const container: HTMLElement | undefined = layoutService.getContainer(window);
				if (container) {
					disposables.add(installVoltScrollbars(container));
				} else if (!disposables.isDisposed) {
					disposables.add(scheduleAtNextAnimationFrame(window, install));
				}
			};
			install();
		}, { window: mainWindow, disposables: this._store }));
	}
}

registerWorkbenchContribution2(VoltScrollbarsContribution.ID, VoltScrollbarsContribution, WorkbenchPhase.BlockRestore);
