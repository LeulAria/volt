/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IOrchChange, IOrchPrompt, IOrchThread } from './orchestrator.js';

/**
 * What Mission Control may do for a message that came from a chat app. Such a turn reads and may put
 * one kind of thing before the owner: a proposal. An account in a chat app can be taken over, and
 * what it writes is not the owner at the desk.
 */

export const PROPOSE_TO_OWNER_TOOL = 'propose_to_owner';

/** Who a chat app's message came from, carried by the turn's prompt so it holds after a restart. */
export interface IChannelCaller {
	/** The app's id, such as `slack`. */
	readonly app: string;
	/** The app's stable id of the person. */
	readonly person: string;
	readonly name: string;
}

export interface IChannelCallerHost {
	readonly channelCaller: IChannelCaller;
}

export function channelCallerOf(host: unknown): IChannelCaller | undefined {
	const caller = (host as { readonly channelCaller?: Partial<IChannelCaller> } | null | undefined)?.channelCaller;
	if (!caller) {
		return undefined;
	}
	// A damaged marker still marks: it must not turn into the owner's rights.
	const text = (value: unknown) => typeof value === 'string' ? value : '';
	return { app: text(caller.app), person: text(caller.person), name: text(caller.name) };
}

/** What such a turn may call. A list of what is allowed: a tool added later is refused until it is named here. */
const CHANNEL_CALLER_TOOLS: ReadonlySet<string> = new Set([
	'orchestrator_capabilities', 'fleet_status', 'fleet_find', 'volt_read', 'thread_inspect', 'thread_list', 'thread_search', 'thread_read', 'thread_wait',
	'queue_list', 'worktree_status', 'worktree_list', 'list_tickets', 'read_ticket', 'list_thread_pull_requests', 'memory_list', 'memory_read', 'note_read',
	'tool_find', 'tool_output',
	PROPOSE_TO_OWNER_TOOL,
]);

/** Why a chat app's turn may not make this call, or undefined when it may. */
export function channelCallRefusal(caller: IChannelCaller | undefined, tool: string): string | undefined {
	return !caller || CHANNEL_CALLER_TOOLS.has(tool)
		? undefined
		: `${tool} is not available: this message came from a chat app, and from there Mission Control only reads. To get this done, call ${PROPOSE_TO_OWNER_TOOL} with the request; the owner starts it from their Inbox in Volt. Then answer with the proposal's link.`;
}

/**
 * Whose turn a chat's tool calls belong to. Between turns it is the last turn's: a call that arrives
 * after its turn ended does not get the owner's rights.
 */
export class ChannelCallers {

	private readonly last = new Map<string, IChannelCaller>();

	constructor(private readonly thread: (id: string) => Pick<IOrchThread, 'active'> | undefined) { }

	/** Call with every change of the orchestrator. */
	note(change: Pick<IOrchChange, 'threads'>): void {
		for (const id of change.threads) {
			this.of(id);
		}
	}

	of(chatId: string): IChannelCaller | undefined {
		const active = this.thread(chatId)?.active;
		if (active) {
			const caller = channelCallerOf(active.prompt.host);
			if (caller) {
				this.last.set(chatId, caller);
			} else {
				this.last.delete(chatId);
			}
		}
		return this.last.get(chatId);
	}
}

/** Marks the prompt of a proposal: it waits in a paused chat until the owner sends it. */
export interface IProposalHost {
	readonly proposal: true;
}

export function isProposal(prompt: Pick<IOrchPrompt, 'host'>): boolean {
	return (prompt.host as Partial<IProposalHost> | null | undefined)?.proposal === true;
}

/**
 * Where a proposed chat stands: `waiting` for the owner, `answered` once they started it (its turn
 * is being sent) or took the message out. Undefined when it is an ordinary chat by now.
 */
export function proposalState(thread: Pick<IOrchThread, 'active' | 'queue'> | undefined, known: boolean): 'waiting' | 'answered' | undefined {
	if (thread?.active) {
		return thread.active.phase === 'dispatching' && isProposal(thread.active.prompt) ? 'answered' : undefined;
	}
	if (thread?.queue.some(item => isProposal(item.prompt))) {
		return 'waiting';
	}
	return known ? 'answered' : undefined;
}
