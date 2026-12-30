/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { joinPath } from '../../../../base/common/resources.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../../../platform/voltVisualPreview/common/voltVisualPreview.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IVoltHostToolService } from '../../../services/voltRuntime/common/hostTools.js';
import { AgentVisualsContribution } from '../browser/visuals/agentVisualsContribution.js';

// Pages are measured and screenshotted offscreen in the main process.
registerMainProcessRemoteService(IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME);

/** The visual tools (browser/visuals/agentVisualsContribution.ts), with captured screens in this machine's temp folder. */
class DesktopAgentVisualsContribution extends AgentVisualsContribution {
	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INativeWorkbenchEnvironmentService environmentService: INativeWorkbenchEnvironmentService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super(joinPath(environmentService.tmpDir, 'volt-screens'), hostTools, instantiationService, editorService, editorGroupsService, configurationService);
	}
}

registerWorkbenchContribution2(AgentVisualsContribution.ID, DesktopAgentVisualsContribution, WorkbenchPhase.BlockRestore);
