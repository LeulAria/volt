/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IVoltCodeIndexService, VOLT_CODE_INDEX_CHANNEL_NAME } from '../../../../platform/voltCodeIndex/common/voltCodeIndex.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { LspBudgetController } from '../browser/lspBudgetController.js';
import { IAgentRuntimeService } from '../common/runtime.js';

// The index lives in the main process. The host tools that serve it to agents are the
// volt.code-intelligence module's (contrib/voltCodeIntelligence/).
registerMainProcessRemoteService(IVoltCodeIndexService, VOLT_CODE_INDEX_CHANNEL_NAME);

/** A desktop window's language servers, ranked by the main process under its window id (see LspBudgetController). */
class NativeLspBudgetController extends LspBudgetController {
	constructor(
		@IVoltCodeIndexService codeIndex: IVoltCodeIndexService,
		@INativeHostService nativeHost: INativeHostService,
		@IHostService hostService: IHostService,
		@IExtensionService extensionService: IExtensionService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@ILogService logService: ILogService,
	) {
		super({ windowId: nativeHost.windowId, remote: !!environmentService.remoteAuthority }, codeIndex, hostService, extensionService, configurationService, runtime, lifecycleService, logService);
	}
}

registerWorkbenchContribution2(LspBudgetController.ID, NativeLspBudgetController, WorkbenchPhase.Eventually);
