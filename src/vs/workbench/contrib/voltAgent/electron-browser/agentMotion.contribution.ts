/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltMotionService, VOLT_MOTION_CHANNEL_NAME } from '../../../../platform/voltMotion/common/voltMotion.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IVoltHostToolService } from '../../../services/voltRuntime/common/hostTools.js';
import { MotionToolProvider } from '../browser/motion/agentMotionTools.js';

// Films are drawn in hidden windows, which only the main process can open.
registerMainProcessRemoteService(IVoltMotionService, VOLT_MOTION_CHANNEL_NAME);

class AgentMotionContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentMotion';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(hostTools.registerToolProvider(this._register(instantiationService.createInstance(MotionToolProvider))));
	}
}

registerWorkbenchContribution2(AgentMotionContribution.ID, AgentMotionContribution, WorkbenchPhase.BlockRestore);
