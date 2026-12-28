/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltAccountsService, VOLT_ACCOUNTS_CHANNEL_NAME } from '../../../../platform/voltAccounts/common/voltAccounts.js';
// The window's part (the switch notice, the extension's on/off): shared with the workbench in a browser.
import '../browser/voltAccountsWindow.contribution.js';

registerMainProcessRemoteService(IVoltAccountsService, VOLT_ACCOUNTS_CHANNEL_NAME);
