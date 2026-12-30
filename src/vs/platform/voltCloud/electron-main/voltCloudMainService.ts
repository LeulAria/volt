/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { join } from '../../../base/common/path.js';
import { IEncryptionMainService } from '../../encryption/common/encryptionService.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { VoltCloudService } from '../node/voltCloudService.js';

/**
 * The desktop's cloud machines, in the main process: the records in <userData>/voltCloud, the
 * secrets beside them as ciphertext from the OS keychain. Volt in a browser runs the same service
 * in the agent server (serverCloud.ts).
 */
export class VoltCloudMainService extends VoltCloudService {

	constructor(
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@IEncryptionMainService encryptionMainService: IEncryptionMainService,
		@ILogService logService: ILogService,
	) {
		super({
			dir: join(environmentMainService.userDataPath, 'voltCloud'),
			// The agent server on this computer keeps the chat history under the same user data folder.
			chatHistoryRoot: join(environmentMainService.appSettingsHome.fsPath, 'agentSessions'),
			encryption: encryptionMainService,
			appRoot: environmentMainService.appRoot,
		}, logService);
	}
}
