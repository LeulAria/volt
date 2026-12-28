/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltExternalMcpService, VOLT_EXTERNAL_MCP_CHANNEL_NAME } from '../../../../platform/voltExternalMcp/common/voltExternalMcp.js';
import '../browser/externalMcp/externalMcpWindow.contribution.js';

// The main process hosts Volt's MCP server for outside agents; the shared contribution serves it from this window.
registerMainProcessRemoteService(IVoltExternalMcpService, VOLT_EXTERNAL_MCP_CHANNEL_NAME);
