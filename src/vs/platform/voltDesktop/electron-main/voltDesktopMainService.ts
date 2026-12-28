/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { VoltDesktopService } from '../node/voltDesktopService.js';

/** The desktop helper, run by the app's main process for its windows. */
export class VoltDesktopMainService extends VoltDesktopService {

	constructor(
		@IEnvironmentMainService environmentService: IEnvironmentMainService,
		@ILogService logService: ILogService,
	) {
		super(environmentService.userDataPath, logService);
	}
}
