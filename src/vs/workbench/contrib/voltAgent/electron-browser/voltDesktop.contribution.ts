/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltDesktopService, VOLT_DESKTOP_CHANNEL_NAME } from '../../../../platform/voltDesktop/common/voltDesktop.js';
import '../browser/desktop/agentDesktop.contribution.js';

// The desktop helper runs in the main process; the setting and the tools are shared with the browser workbench.
registerMainProcessRemoteService(IVoltDesktopService, VOLT_DESKTOP_CHANNEL_NAME);
