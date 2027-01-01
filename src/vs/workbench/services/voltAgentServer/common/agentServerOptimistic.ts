/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { observableFromEvent } from '../../../../base/common/observable.js';
import { AgentServerRemoteError } from '../../../../platform/voltAgentServer/common/protocol.js';
import { IVoltOptimisticService } from '../../voltRuntime/common/optimistic/voltOptimistic.js';
import { IAgentServerClientService } from './agentServerClient.js';

/** The send was on its way when the socket dropped: the server may or may not have done it. */
export function isAgentServerDisconnect(err: unknown): boolean {
	return err instanceof AgentServerRemoteError && err.code === 'Disconnected';
}

const bound = new WeakMap<IVoltOptimisticService, IAgentServerClientService>();

/**
 * The window's optimistic commands go to this agent server: they wait while its connection is
 * down, and one that was lost with a dropped socket is sent again when it is back (the connection
 * itself never sends a call twice, as it cannot know whether the server acted; commands carry an
 * idempotency key or set a value, so they can be). Called by each `Remote*` service that sends
 * commands; only the first call does anything.
 */
export function bindOptimisticToAgentServer(optimistic: IVoltOptimisticService, client: IAgentServerClientService): void {
	if (bound.get(optimistic) === client) {
		return;
	}
	bound.set(optimistic, client);
	const online = observableFromEvent(client.onDidChangeState, () => client.connection.isOpen);
	optimistic.setConnection({ online, isDisconnect: isAgentServerDisconnect });
}
