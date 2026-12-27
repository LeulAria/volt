/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { isMachineWindow, toWindowFolder } from '../remote/machineWindow.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { getLayoutMode } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { IAgentWorkspaceService } from './agentWorkspace.js';

/**
 * In agent layout a new terminal (panel or editor) starts where the open chat works:
 * its worktree, else its project, else the active project. The window itself often has
 * no folder open, so without this the shell lands in the home folder.
 */
class AgentTerminalCwdContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltAgentTerminalCwd';

	constructor(
		@ITerminalService terminalService: ITerminalService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentWorkspaceService private readonly workspaceService: IAgentWorkspaceService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		terminalService.setDefaultCwdProvider(() => this.chatFolder());
		this._register({ dispose: () => terminalService.setDefaultCwdProvider(undefined) });
	}

	private chatFolder(): URI | undefined {
		if (getLayoutMode(this.layoutService) !== 'agent') {
			return undefined;
		}
		const editor = this.editorGroupsService.mainPart.activeGroup?.activeEditor;
		// Right after a restart the chat on screen may not be the active editor yet, and its project
		// binding may still be loading: the chat's saved workspace remembers its folder meanwhile.
		const sessionId = editor instanceof AgentEditorInput ? editor.sessionId : this.workspaceService.active?.sessionId;
		let folder: URI | undefined;
		if (sessionId) {
			const worktree = this.runtime.getOrCreateSession(sessionId).worktreePath;
			folder = worktree ? URI.file(worktree) : this.sessionContext.rootFor(sessionId) ?? savedRoot(this.workspaceService.get(sessionId)?.root);
		}
		folder ??= this.sessionContext.activeProject?.root;
		// A machine window's terminals run on the machine (VS Code's remote terminal), in the chat's folder there.
		const remoteAuthority = this.environmentService.remoteAuthority;
		if (isMachineWindow(remoteAuthority)) {
			return toWindowFolder(folder, remoteAuthority);
		}
		return folder?.scheme === Schemas.file ? folder : undefined;
	}
}

function savedRoot(root: string | undefined): URI | undefined {
	if (!root) {
		return undefined;
	}
	try {
		return URI.parse(root);
	} catch {
		return undefined;
	}
}

registerWorkbenchContribution2(AgentTerminalCwdContribution.ID, AgentTerminalCwdContribution, WorkbenchPhase.BlockRestore);
