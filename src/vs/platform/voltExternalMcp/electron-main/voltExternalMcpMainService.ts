/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { join } from '../../../base/common/path.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { EXTERNAL_MCP_FILE_NAME, VoltExternalMcpServer } from '../node/voltExternalMcpServer.js';

/** Volt's MCP server for outside agents, hosted by the desktop app's main process for its windows. */
export class VoltExternalMcpMainService extends VoltExternalMcpServer {

	constructor(
		@ILogService logService: ILogService,
		@IEnvironmentMainService environmentService: IEnvironmentMainService | undefined,
		options?: { readonly file?: string | null; readonly now?: () => number },
	) {
		super(logService, {
			file: options?.file === null ? undefined : options?.file ?? (environmentService ? join(environmentService.userDataPath, EXTERNAL_MCP_FILE_NAME) : undefined),
			now: options?.now,
		});
	}
}
