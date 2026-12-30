/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's diagnostics: the window's spans and stalls go to the main process, which also
// writes heap snapshots. What a window records is shared with Volt in a browser
// (browser/voltDiagnosticsWindow.ts).

import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IVoltDiagnosticsService, VOLT_DIAGNOSTICS_CHANNEL_NAME } from '../../../../platform/voltDiagnostics/common/voltDiagnostics.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { ITimerService } from '../../../services/timer/browser/timerService.js';
import { IAgentOrchestratorService } from '../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../services/voltRuntime/common/runtime.js';
import { VoltDiagnosticsWindow } from '../browser/voltDiagnosticsWindow.js';

registerMainProcessRemoteService(IVoltDiagnosticsService, VOLT_DIAGNOSTICS_CHANNEL_NAME);

class VoltDiagnosticsContribution extends VoltDiagnosticsWindow {
	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IVoltDiagnosticsService diagnostics: IVoltDiagnosticsService,
		@INativeHostService nativeHostService: INativeHostService,
		@IAgentRuntimeService runtime: IAgentRuntimeService,
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
		@ITimerService timerService: ITimerService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@ICommandService commandService: ICommandService,
		@ILogService logService: ILogService,
	) {
		super(nativeHostService.windowId, configurationService, diagnostics, runtime, orchestrator, timerService, lifecycleService, layoutService, commandService, logService);
	}
}

registerWorkbenchContribution2(VoltDiagnosticsContribution.ID, VoltDiagnosticsContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'volt.diagnostics.writeHeapSnapshots',
			visibility: 'internal',
			title: localize2('voltDiagnostics.writeHeapSnapshots', "Write Heap Snapshots to Logs Folder"),
			category: Categories.Developer,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const diagnostics = accessor.get(IVoltDiagnosticsService);
		const progressService = accessor.get(IProgressService);
		const notificationService = accessor.get(INotificationService);
		const nativeHostService = accessor.get(INativeHostService);
		const result = await progressService.withProgress(
			{ location: ProgressLocation.Notification, title: localize('voltDiagnostics.writingHeapSnapshots', "Writing heap snapshots...") },
			() => diagnostics.writeHeapSnapshots(),
		);
		const message = result.errors.length
			? localize('voltDiagnostics.heapSnapshotsPartial', "Wrote {0} heap snapshots to {1}. {2} failed: {3}", result.files.length, result.folder, result.errors.length, result.errors.join('; '))
			: localize('voltDiagnostics.heapSnapshotsDone', "Wrote {0} heap snapshots to {1}.", result.files.length, result.folder);
		notificationService.prompt(result.errors.length ? Severity.Warning : Severity.Info, message, result.files.length ? [{
			label: isMacintosh ? localize('voltDiagnostics.revealInFinder', "Reveal in Finder") : isWindows ? localize('voltDiagnostics.revealInExplorer', "Reveal in File Explorer") : localize('voltDiagnostics.openContainingFolder', "Open Containing Folder"),
			run: () => nativeHostService.showItemInFolder(result.files[0]),
		}] : []);
	}
});
