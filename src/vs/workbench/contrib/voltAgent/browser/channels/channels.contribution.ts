/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILocalizedString, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChannelFlows } from './channelFlows.js';
import { CHANNEL_PEOPLE_COMMAND_ID, CONNECT_CHANNEL_COMMAND_ID, DISCONNECT_CHANNEL_COMMAND_ID, SET_CHANNEL_PROJECT_COMMAND_ID } from './channelModel.js';

/** The kind comes from a Library row, or from whoever runs the command: anything but text is no kind. */
function register(id: string, title: ILocalizedString, run: (flows: ChannelFlows, kind: string | undefined) => Promise<void>): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, visibility: 'public', title, category: localize2('volt', "Volt"), f1: true });
		}

		override run(accessor: ServicesAccessor, kind?: unknown): Promise<void> {
			return run(accessor.get(IInstantiationService).createInstance(ChannelFlows), typeof kind === 'string' ? kind : undefined);
		}
	});
}

register(CONNECT_CHANNEL_COMMAND_ID, localize2('voltChannels.connectCommand', "Connect Chat App"), (flows, kind) => flows.connect(kind));
register(CHANNEL_PEOPLE_COMMAND_ID, localize2('voltChannels.peopleCommand', "Chat App People"), (flows, kind) => flows.people(kind));
register(SET_CHANNEL_PROJECT_COMMAND_ID, localize2('voltChannels.projectCommand', "Set Chat App Default Project"), (flows, kind) => flows.setDefaultProject(kind));
register(DISCONNECT_CHANNEL_COMMAND_ID, localize2('voltChannels.disconnectCommand', "Disconnect Chat App"), (flows, kind) => flows.disconnect(kind));
