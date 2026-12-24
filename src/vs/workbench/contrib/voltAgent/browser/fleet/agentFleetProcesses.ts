/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IFleetProcess, IFleetProcessBoard } from '../../../../services/voltRuntime/common/audit/fleetProcesses.js';

export const IAgentFleetProcessesService = createDecorator<IAgentFleetProcessesService>('voltAgentFleetProcessesService');

/**
 * Every chat's background work in one place, for the Fleet page: the terminals agents started, the
 * commands they left running, the jobs and tasks Volt watches for them, and their timers. A
 * finished one stays on the board until the user has looked at it, also after the chat's agent
 * was told and its own row went away.
 */
export interface IAgentFleetProcessesService {
	readonly _serviceBrand: undefined;
	/** Fires (coalesced) when the board may have changed. */
	readonly onDidChange: Event<void>;
	board(): IFleetProcessBoard;
	get(id: string): IFleetProcess | undefined;
	/** Finished processes the user has not looked at. */
	readonly unseenCount: number;
	/** Reads every chat again (the page came on screen). */
	rescan(): void;
	/** The end of what it printed, as last read. */
	tail(id: string): string | undefined;
	/** Reads the end of what it printed now. */
	readTail(id: string): Promise<string | undefined>;
	/** The user looked at these finished processes: they leave the board. */
	markSeen(ids: readonly string[]): void;
	canStop(process: IFleetProcess): boolean;
	canRestart(process: IFleetProcess): boolean;
	canReveal(process: IFleetProcess): boolean;
	stop(id: string): Promise<void>;
	restart(id: string): Promise<void>;
	/** Opens its chat with its terminal showing. */
	reveal(id: string): Promise<void>;
	/** Sends its chat's agent the failure and the end of its output. False when it could not be sent. */
	askToFix(id: string): Promise<boolean>;
}
