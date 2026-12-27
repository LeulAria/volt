/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { IVoltGitService, VOLT_GIT_CHANNEL_NAME } from '../../../../platform/voltGit/common/voltGit.js';
import { IVoltPullRequestService, VOLT_PULL_REQUEST_CHANNEL_NAME } from '../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IVoltTicketService, VOLT_TICKET_CHANNEL_NAME } from '../../../../platform/voltTickets/common/voltTickets.js';

registerMainProcessRemoteService(IVoltGitService, VOLT_GIT_CHANNEL_NAME);

registerMainProcessRemoteService(IVoltPullRequestService, VOLT_PULL_REQUEST_CHANNEL_NAME);
registerMainProcessRemoteService(IVoltTicketService, VOLT_TICKET_CHANNEL_NAME);

// The HTTP client's main-process transport is registered in contrib/voltHttp/electron-browser/voltHttpTransport.contribution.ts.
