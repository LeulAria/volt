/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IVoltBrowserService } from '../../../../platform/voltBrowser/common/voltBrowser.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IVoltHostToolService } from '../../../services/voltRuntime/common/hostTools.js';
import { AgentPlaygroundTools } from '../browser/playground/agentPlaygroundTools.js';

/** Serves the playground_* host tools: throwaway pages in temp folders, opened in the chat's browser. */
class AgentPlaygroundContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentPlayground';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IVoltBrowserService browser: IVoltBrowserService,
		@ICommandService commands: ICommandService,
	) {
		super();
		this._register(hostTools.registerToolProvider(new AgentPlaygroundTools(browser, commands)));
	}
}

registerWorkbenchContribution2(AgentPlaygroundContribution.ID, AgentPlaygroundContribution, WorkbenchPhase.AfterRestored);
