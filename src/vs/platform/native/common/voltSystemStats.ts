/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IOSStatistics } from './native.js';

/** The agent server's channel for the computer's CPU, memory and disk (a desktop window asks its main process). */
export const VOLT_SYSTEM_STATS_CHANNEL_NAME = 'voltSystemStats';

export interface IVoltSystemStats {
	getOSStatistics(detailed?: boolean): Promise<IOSStatistics>;
}
