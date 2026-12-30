/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's window snapshot: kept on disk by the main process, which hands it to the window's
// next start. Taking it is shared with Volt in a browser (browser/window/agentWindowSnapshot.ts).

import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { voltWindowSnapshotKey } from '../../../../platform/voltWindowSnapshot/common/windowSnapshot.js';
import { IVoltWindowSnapshotService, VOLT_WINDOW_SNAPSHOT_CHANNEL_NAME } from '../../../../platform/voltWindowSnapshot/common/windowSnapshotService.js';
import { isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier, IWorkspaceContextService, toWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { AgentWindowSnapshot } from '../browser/window/agentWindowSnapshot.js';

class AgentWindowSnapshotContribution extends AgentWindowSnapshot {

	private readonly service: IVoltWindowSnapshotService;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@INativeWorkbenchEnvironmentService private readonly environmentService: INativeWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IEditorService editorService: IEditorService,
		@IThemeService themeService: IThemeService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IHostService hostService: IHostService,
		@ILogService logService: ILogService,
	) {
		super(layoutService, editorService, themeService, lifecycleService, hostService, logService);
		this.service = ProxyChannel.toService<IVoltWindowSnapshotService>(mainProcessService.getChannel(VOLT_WINDOW_SNAPSHOT_CHANNEL_NAME));
	}

	/** The key the main process uses for this window's configuration (see voltWindowSnapshotKey). */
	protected get key(): string {
		const workspace = toWorkspaceIdentifier(this.contextService.getWorkspace());
		return voltWindowSnapshotKey({
			voltWindowScope: this.environmentService.window.voltScope,
			workspace: isWorkspaceIdentifier(workspace) || isSingleFolderWorkspaceIdentifier(workspace) ? workspace : undefined,
			backupPath: this.environmentService.backupPath,
		});
	}

	protected store(key: string, snapshot: string | undefined): Promise<void> {
		return this.service.save(key, snapshot);
	}
}

registerWorkbenchContribution2(AgentWindowSnapshotContribution.ID, AgentWindowSnapshotContribution, WorkbenchPhase.BlockRestore);
