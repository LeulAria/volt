/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../../base/common/uuid.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentTicketService } from '../tickets/agentTicketService.js';
import { attachSessionToProject } from '../workspace/agentShell.js';
import { IAgentWorkspaceService } from '../workspace/agentWorkspace.js';

/** The Fleet page's Ask panel. Mission Control has its own chat, in the agent server; without a server it shows this one. */
const SESSION_KEY = 'volt.fleet.ask.session';

/** What the Fleet page shows beside the panel: the chat's questions are about it. */
export type FleetAskScope = 'agents' | 'tickets';

const LISTS = [
	'Answer every list (chats, subagents, queued messages, background processes, issues) with `ui_render`: one `list` component whose `items` each have an `id`, a `title`, a short `detail` (state, project, what it is doing or waiting for), a `value` (age or count) and an `icon`. Call `ui_components` once for the exact props, and for how a row offers actions such as "Open chat" or "Open issue". Never write such a list as a markdown list or table.',
	'Keep prose to a sentence or two around the list: what it shows, and what stands out. Say so plainly when there is nothing to list.',
	'You only report here: start, stop, message or change a chat or an issue only when the user asks for exactly that.',
].join('\n');

/** The first message's hidden lead: who the chat is, the tools that answer and how answers look. */
function guidance(scope: FleetAskScope): string {
	if (scope === 'tickets') {
		return [
			'You are the Fleet assistant on Volt\'s Fleet page, Issues tab. The user asks about the issues of their projects\' tracker: which need them, what is in review, what the backlog holds, what an issue\'s chats are doing.',
			'Read the tracker with the volt MCP ticket tools: `list_tickets` for the issues (filter by state or assignee), `read_ticket` for one issue with its description, comments and the Volt chats linked to it. For what a linked chat is doing use `thread_inspect` and `thread_read`; `fleet_status` gives every chat at once.',
			LISTS,
		].join('\n');
	}
	return [
		'You are the Fleet assistant on Volt\'s Fleet page, Agents tab. The user asks about their agents: which chats are active, what waits for them, what failed, what one chat or background process is doing.',
		'Read the fleet with the volt MCP tools: `fleet_status` (every chat with its state, subagents, queue and background processes), `fleet_find` and `thread_list` to find chats, `thread_inspect` for one chat\'s state, `thread_read` for what it said, `queue_list` for queued messages. For issues use the ticket tools (`list_tickets`, `read_ticket`).',
		LISTS,
	].join('\n');
}

/** The chat kept from last time, else a new one, in the project the window is on. */
export function fleetAskSession(accessor: ServicesAccessor): string {
	const storage = accessor.get(IStorageService);
	const sessionContext = accessor.get(IVoltSessionContextService);
	let sessionId = storage.get(SESSION_KEY, StorageScope.PROFILE);
	if (!sessionId) {
		sessionId = `agent-${generateUuid()}`;
		storage.store(SESSION_KEY, sessionId, StorageScope.PROFILE, StorageTarget.USER);
	}
	const project = sessionContext.activeProject;
	// A chat with no project gets its own folder with its first message (AgentEditor does that).
	if (project && !sessionContext.bindingFor(sessionId)) {
		attachSessionToProject(sessionContext, accessor.get(IAgentWorkspaceService), accessor.get(IAgentHistoryService), sessionId, project);
	}
	return sessionId;
}

/** The next one asked for is a fresh chat; the one before stays in the sidebar. */
export function forgetFleetAskSession(accessor: ServicesAccessor): void {
	accessor.get(IStorageService).remove(SESSION_KEY, StorageScope.PROFILE);
}

/** Tells the chat what it is for: rides with its first message, and is not said again once a turn heard it. */
export function guideFleetAskSession(accessor: ServicesAccessor, sessionId: string, scope: FleetAskScope): void {
	accessor.getIfExists(IAgentTicketService)?.setHandoff(sessionId, guidance(scope));
}
