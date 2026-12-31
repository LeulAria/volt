/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IVoltTicketRef } from '../../../../../platform/voltTickets/common/voltTickets.js';

/** Opens Fleet's Tracker tab on a ticket ({@link IAgentTicketPageTarget}); without one, on the tab as it is. */
export const OPEN_TICKET_PAGE_COMMAND_ID = 'volt.ticket.openPage';
/** Opens Fleet's Tracker tab on the ticket a chat is linked to (`sessionId`): the chat sidebar's ticket row. */
export const OPEN_CHAT_TICKET_PAGE_COMMAND_ID = 'volt.ticket.openPageForChat';

/** Which ticket to show, and the project a chat on it starts in. */
export interface IAgentTicketPageTarget {
	readonly ref: IVoltTicketRef;
	readonly root?: URI;
	readonly projectName?: string;
}
