/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { VoltTicketProvider } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { ITrackerTrigger } from '../../common/agentTrackerTriggers.js';

export const IAgentTrackerTriggerService = createDecorator<IAgentTrackerTriggerService>('voltAgentTrackerTriggerService');

export const CONFIGURE_TRACKER_TRIGGER_COMMAND_ID = 'volt.tickets.configureTrigger';
export const POLL_TRACKER_TRIGGERS_COMMAND_ID = 'volt.tickets.pollTriggers';

/** One issue a trigger acted on, or tried to. */
export interface ITrackerTriggerRun {
	readonly at: number;
	readonly provider: VoltTicketProvider;
	/** `ENG-12`, `#212`. */
	readonly label: string;
	readonly title: string;
	/** The chat that was made for it. */
	readonly chatId?: string;
	/** Why no chat was made, in a sentence. */
	readonly problem?: string;
}

/** How one tracker's trigger is doing. */
export interface ITrackerTriggerStatus {
	readonly provider: VoltTicketProvider;
	/** The tracker is being asked right now. */
	readonly polling: boolean;
	/** When it was last asked (ms). Undefined before the first poll. */
	readonly polledAt?: number;
	/** When it is asked next (ms), while the trigger is on and the tracker is connected. */
	readonly nextPollAt?: number;
	/** Open issues that matched at the last poll. */
	readonly matched: number;
	/** Agents the trigger started that are still working. */
	readonly running: number;
	/** Matches not started yet: the limit was reached, or their project is not known. */
	readonly waiting: number;
	/** Why the last poll could not do its work, in a sentence for the user. */
	readonly problem?: string;
}

/**
 * Runs the tracker triggers (`volt.tickets.triggers`): polls each tracker whose trigger is on, and
 * starts an agent on every open issue that newly matches. An issue is started once, in one window,
 * however many windows are open, and never again after a restart.
 */
export interface IAgentTrackerTriggerService {
	readonly _serviceBrand: undefined;
	/** A trigger, a status or the recent runs changed. */
	readonly onDidChange: Event<void>;
	/** Every tracker's trigger as the setting has it now, whole and within bounds. */
	readonly triggers: Readonly<Record<VoltTicketProvider, ITrackerTrigger>>;
	status(provider: VoltTicketProvider): ITrackerTriggerStatus;
	/** What the triggers did lately, newest first. */
	readonly recent: readonly ITrackerTriggerRun[];
	/** Writes one tracker's trigger to the user's settings. */
	update(provider: VoltTicketProvider, trigger: ITrackerTrigger): Promise<void>;
	/** Asks now instead of at the next tick: one tracker, or every one whose trigger is on. Resolves when the poll is over. */
	pollNow(provider?: VoltTicketProvider): Promise<void>;
}
