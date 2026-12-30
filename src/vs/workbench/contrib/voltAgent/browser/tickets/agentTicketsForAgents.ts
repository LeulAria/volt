/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { AGENT_TICKETS_COMMAND_ID, IAgentTicketsAnswer } from '../../../../services/voltRuntime/common/harness/workspaceContext.js';
import { voltLinkTicketRef } from '../../common/voltLinkResolver.js';
import { IAgentTicketService } from './agentTicketService.js';
import { IAgentTrackerService } from './agentTrackers.js';

/** For fleet_find and volt_read, which may run in the agent server. Only reads. */
CommandsRegistry.registerCommand(AGENT_TICKETS_COMMAND_ID, async (accessor, _callerId: unknown, read?: { readonly tracker?: unknown; readonly key?: unknown }): Promise<IAgentTicketsAnswer> => {
	const tickets = accessor.get(IAgentTicketService);
	const trackers = accessor.get(IAgentTrackerService);
	try {
		if (typeof read?.tracker === 'string' && typeof read.key === 'string') {
			const ref = voltLinkTicketRef(read.tracker, read.key, trackers.connections.find(connection => connection.provider === 'jira')?.host);
			return ref ? { tickets: [], ticket: await tickets.read(ref), problems: [] } : { tickets: [], problems: [`No ticket ${read.key} in ${read.tracker}, or that tracker is not connected.`] };
		}
		const projects = await tickets.projectTickets();
		return {
			tickets: projects.flatMap(project => project.tickets.map(ticket => ({ ticket, project: project.source ?? project.projectName }))),
			problems: projects.flatMap(project => project.problem ? [`${project.projectName}: ${project.problem}`] : []),
		};
	} catch (err) {
		return { tickets: [], problems: [voltTicketErrorMessage(err)] };
	}
}, 'internal');
