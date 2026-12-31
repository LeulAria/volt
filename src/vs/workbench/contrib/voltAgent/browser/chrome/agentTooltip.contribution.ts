/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTooltip.css';
import { onDidRegisterWindow } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { installAgentTooltips } from './agentTooltip.js';

/**
 * Volt's tooltip instead of the native one for every `title` in the main window and each window
 * opened from it, the editor workbench as well as the agent window.
 */
class VoltTooltipsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltTooltips';

	constructor() {
		super();
		this._register(Event.runAndSubscribe(onDidRegisterWindow, ({ window }) => {
			installAgentTooltips(window.document);
		}, { window: mainWindow, disposables: this._store }));
	}
}

registerWorkbenchContribution2(VoltTooltipsContribution.ID, VoltTooltipsContribution, WorkbenchPhase.BlockRestore);
