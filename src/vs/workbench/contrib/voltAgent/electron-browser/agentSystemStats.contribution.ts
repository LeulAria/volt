/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { INativeHostService } from '../../../../platform/native/common/native.js';
import { registerSystemStatsReader } from '../browser/chrome/agentDockMeters.js';

// CPU, memory and the home folder's disk from the main process, for System in the chat's side toolbar.
registerSystemStatsReader(accessor => accessor.get(INativeHostService).getOSStatistics(true));
