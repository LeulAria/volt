/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { MISSION_CONTROL_NAMESPACE, MISSION_CONTROL_SESSION_METHOD } from '../../voltRuntime/common/orchestration/missionControl.js';
import { IAgentServerClientService } from './agentServerClient.js';

export const IVoltMissionControlService = createDecorator<IVoltMissionControlService>('voltMissionControlService');

export interface IVoltMissionControlService {
	readonly _serviceBrand: undefined;
	/** Mission Control's chat id. Undefined where no agent server owns one. */
	session(): Promise<string | undefined>;
}

export class RemoteVoltMissionControlService implements IVoltMissionControlService {

	declare readonly _serviceBrand: undefined;

	constructor(@IAgentServerClientService private readonly client: IAgentServerClientService) { }

	async session(): Promise<string | undefined> {
		await this.client.whenReady;
		return this.client.call<string>(`${MISSION_CONTROL_NAMESPACE}.${MISSION_CONTROL_SESSION_METHOD}`);
	}
}

/** For windows that run their agents themselves. */
export class UnavailableVoltMissionControlService implements IVoltMissionControlService {

	declare readonly _serviceBrand: undefined;

	async session(): Promise<undefined> {
		return undefined;
	}
}
