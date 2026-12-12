/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A chat's budget (`volt.agent.chatBudgetUsd`): once the chat has spent that much, Volt holds the
 * next message and asks. "Continue" is remembered as the spend it was given at, and the next ask
 * comes at the next multiple of the budget above that (budget 5, continued at 5.20: asks at 10).
 */

export const CHAT_BUDGET_USD_SETTING = 'volt.agent.chatBudgetUsd';

/** From this share of the budget the chat is `near` it. */
export const CHAT_BUDGET_NEAR = 0.8;

export type ChatBudgetState = 'off' | 'ok' | 'near' | 'over';

export interface IChatBudgetInput {
	/** What the chat has cost so far; undefined when no turn has a price. */
	readonly spentUsd: number | undefined;
	/** 0 (or anything that is not a positive number): no budget. */
	readonly budgetUsd: number | undefined;
	/** The spend the user last chose Continue at. */
	readonly acknowledgedUsd?: number;
}

export interface IChatBudgetGate {
	readonly state: ChatBudgetState;
	/** Hold the next message and ask. */
	readonly ask: boolean;
	/** The spend the next ask comes at; undefined without a budget. */
	readonly nextAskAtUsd?: number;
}

function amount(value: number | undefined): number | undefined {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The spend the chat is next asked at: the budget, or after a Continue the next multiple of it above that spend. */
export function nextChatBudgetAsk(budgetUsd: number, acknowledgedUsd: number | undefined): number {
	const acknowledged = amount(acknowledgedUsd);
	if (acknowledged === undefined || acknowledged < budgetUsd) {
		// Never continued, or the budget was raised above what was agreed to: the budget itself.
		return budgetUsd;
	}
	// The small term keeps 10 / 5 from landing a hair under 2.
	return (Math.floor(acknowledged / budgetUsd + 1e-9) + 1) * budgetUsd;
}

export function chatBudgetGate(input: IChatBudgetInput): IChatBudgetGate {
	const budget = amount(input.budgetUsd);
	if (budget === undefined) {
		return { state: 'off', ask: false };
	}
	const nextAskAtUsd = nextChatBudgetAsk(budget, input.acknowledgedUsd);
	const spent = amount(input.spentUsd);
	if (spent === undefined) {
		// No price known: nothing to compare.
		return { state: 'ok', ask: false, nextAskAtUsd };
	}
	const state: ChatBudgetState = spent >= budget ? 'over' : spent >= budget * CHAT_BUDGET_NEAR ? 'near' : 'ok';
	return { state, ask: spent >= budget && spent >= nextAskAtUsd, nextAskAtUsd };
}
