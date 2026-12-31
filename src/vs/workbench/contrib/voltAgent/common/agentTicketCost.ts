/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What a ticket has cost: the spend of the agents (chats) that worked on it, and for a ticket with
 * sub-issues the spend of theirs as well, all the way down. Pure: the caller says which chats and
 * which sub-issues a ticket has, and what each chat spent.
 */

/** A ticket as the sum sees it. */
export interface ITicketCostNode {
	/** The chats linked to the ticket. */
	readonly chats: readonly string[];
	/** The keys of its sub-issues. */
	readonly children: readonly string[];
}

/** What one chat spent. `unpriced`: it used tokens that have no known price, so its cost is a minimum. */
export interface IChatCost {
	readonly costUsd: number;
	readonly unpriced?: boolean;
}

export interface ITicketCost {
	/** What the ticket's own agents spent. */
	readonly own: number;
	/** `own` plus what the agents of every sub-issue below it spent. Equal to `own` without sub-issues. */
	readonly total: number;
	/** The agents counted in `own`. */
	readonly ownAgents: number;
	/** The agents counted in `total`. */
	readonly agents: number;
	/** Some counted agent used tokens with no known price: the sums are a minimum. */
	readonly unpriced: boolean;
}

/** As deep as sub-issues are followed. Trackers nest a few levels; a loop in what they answer ends here at the latest. */
export const TICKET_COST_MAX_DEPTH = 6;

/**
 * A ticket's cost with its sub-issues'. A chat linked to several tickets of the tree (a parent and
 * its sub-issue, say) is counted once, at the first ticket it is met on, so the total never holds
 * the same dollars twice. A ticket met twice (a loop) is counted once as well.
 */
export function ticketCost(key: string, node: (key: string) => ITicketCostNode | undefined, costOf: (chatId: string) => IChatCost | undefined): ITicketCost {
	const seenTickets = new Set<string>();
	const seenChats = new Set<string>();
	let total = 0;
	let agents = 0;
	let unpriced = false;
	const visit = (ticket: string, depth: number): { readonly cost: number; readonly agents: number } => {
		if (seenTickets.has(ticket) || depth > TICKET_COST_MAX_DEPTH) {
			return { cost: 0, agents: 0 };
		}
		seenTickets.add(ticket);
		const at = node(ticket);
		let cost = 0;
		let count = 0;
		for (const chat of at?.chats ?? []) {
			if (seenChats.has(chat)) {
				continue;
			}
			seenChats.add(chat);
			const spent = costOf(chat);
			count++;
			cost += amount(spent?.costUsd);
			unpriced ||= spent?.unpriced === true;
		}
		total += cost;
		agents += count;
		for (const child of at?.children ?? []) {
			visit(child, depth + 1);
		}
		return { cost, agents: count };
	};
	const own = visit(key, 0);
	return { own: own.cost, total, ownAgents: own.agents, agents, unpriced };
}

function amount(value: number | undefined): number {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}
