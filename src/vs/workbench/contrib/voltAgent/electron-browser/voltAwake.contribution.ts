/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { preventBackgroundThrottling } from '../../../../platform/native/electron-browser/voltBackgroundThrottling.js';
import { IVoltAwakeService, VOLT_AWAKE_CHANNEL_NAME } from '../../../../platform/voltAwake/common/voltAwake.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { VoltAwakeWindow } from '../browser/awake/voltAwakeWindow.js';

registerMainProcessRemoteService(IVoltAwakeService, VOLT_AWAKE_CHANNEL_NAME);

/**
 * A desktop window's part of Lid-Closed Mode (see VoltAwakeWindow): it reports to the main process under its window
 * id, with the computer's battery, and keeps its timers at full speed while its agents work (the agent runtime runs in
 * this renderer, and a closed lid occludes the window).
 */
class VoltAwakeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAwake';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@INativeHostService nativeHostService: INativeHostService,
	) {
		super();
		this._register(instantiationService.createInstance(VoltAwakeWindow, {
			windowId: nativeHostService.windowId,
			reportsBattery: true,
			keepTimersFast: () => preventBackgroundThrottling(nativeHostService),
		}));
	}
}

registerWorkbenchContribution2(VoltAwakeContribution.ID, VoltAwakeContribution, WorkbenchPhase.AfterRestored);
