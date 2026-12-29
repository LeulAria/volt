/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../base/common/lifecycle.js';
import { AgentServerMethod } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { fromWire, toWire } from '../../../platform/voltAgentServer/common/wire.js';
import { IVoltProjectSpacePatch, IVoltProjectSpacesService } from '../../../workbench/services/voltRuntime/common/projectSpaces.js';

export interface IProjectSpacesProtocol {
	registerMethods(namespace: string, methods: Record<string, AgentServerMethod>): IDisposable;
}

/**
 * `projectSpaces.update`, for Volt on this computer only: a space's folders and assets are what its
 * chats may read of this disk, so a paired phone or browser sees them and never adds one.
 */
export function registerProjectSpaces(protocol: IProjectSpacesProtocol, spaces: Pick<IVoltProjectSpacesService, 'update'>, changed: () => void): IDisposable {
	return protocol.registerMethods('projectSpaces', {
		update: async (ctx, id, patch) => {
			if (ctx.client.role !== 'owner') {
				throw Object.assign(new Error('Only Volt on this computer can change a project\'s folders and assets.'), { code: 'Forbidden' });
			}
			try {
				return toWire(await spaces.update(String(id), fromWire<IVoltProjectSpacePatch>(patch) ?? {}));
			} finally {
				changed();
			}
		},
	});
}
