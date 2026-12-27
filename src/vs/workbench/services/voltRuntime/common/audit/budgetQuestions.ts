/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isLiveTaskState, requestCaps } from '../orchestration/agentTasks.js';
import type { IOrchLimits, IOrchState, IOrchTask } from '../orchestration/orchestrator.js';
import { budgetHold } from '../orchestration/orchestratorDecider.js';

/**
 * The questions a reached subagent budget asks in a chat: what was spent, what is still running
 * and what waits for the answer. Pure, so the card above the composer only has to draw it.
 */
export interface IBudgetQuestion {
	/** `request`: all subagents of the request together. `task`: one subagent's own cap. */
	readonly kind: 'request' | 'task';
	/** The root chat the answer goes to. */
	readonly threadId: string;
	readonly taskId?: string;
	readonly title?: string;
	readonly unit: 'usd' | 'tokens';
	readonly spent: number;
	readonly cap: number;
	/** The user already said Continue: `cap` is past the budget they set. */
	readonly raised: boolean;
	/** What Continue adds. */
	readonly step: number;
	/** Subagents the budget covers that work right now. */
	readonly running: number;
	/** Subagents that start once the user continues. */
	readonly held: number;
	/** What cost the most, largest first (at most three; request budgets only). */
	readonly top: readonly { readonly title: string; readonly usd: number }[];
	/** The user put the question away. */
	readonly dismissed: boolean;
}

const TOP_MAX = 3;

export function budgetQuestions(state: IOrchState, chatId: string | undefined, limits: IOrchLimits): IBudgetQuestion[] {
	if (!chatId) {
		return [];
	}
	const questions: IBudgetQuestion[] = [];
	const spend = state.threads[chatId]?.spend;
	if (spend?.ask) {
		const caps = requestCaps(spend, limits);
		const usd = caps.budgetUsd > 0 && spend.usd >= caps.budgetUsd;
		const live = volt(state, chatId).filter(task => isLiveTaskState(task.state));
		const held = live.filter(task => budgetHold(state, task, limits)).length;
		questions.push({
			kind: 'request',
			threadId: chatId,
			unit: usd ? 'usd' : 'tokens',
			spent: usd ? spend.usd : spend.tokens,
			cap: usd ? caps.budgetUsd : caps.budgetTokens,
			raised: usd ? caps.budgetUsd > limits.budgetUsd : caps.budgetTokens > limits.budgetTokens,
			step: usd ? limits.budgetUsd : limits.budgetTokens,
			running: live.filter(task => task.state !== 'queued').length,
			held,
			top: volt(state, chatId)
				// This request's: a chat's earlier requests had a count of their own.
				.filter(task => (task.usage?.costUsd ?? 0) > 0 && (isLiveTaskState(task.state) || (task.endedAt ?? 0) >= spend.since))
				.sort((a, b) => b.usage!.costUsd! - a.usage!.costUsd!)
				.slice(0, TOP_MAX)
				.map(task => ({ title: task.title, usd: task.usage!.costUsd! })),
			dismissed: spend.ask.dismissedAt !== undefined,
		});
	}
	for (const task of Object.values(state.tasks)) {
		if (!task.budgetAsk || task.budgetUsd === undefined || (task.rootId !== chatId && task.childId !== chatId)) {
			continue;
		}
		questions.push({
			kind: 'task',
			threadId: task.rootId,
			taskId: task.id,
			title: task.title,
			unit: 'usd',
			spent: task.usage?.costUsd ?? 0,
			cap: task.budgetUsd,
			raised: task.budgetStepUsd !== undefined,
			step: task.budgetStepUsd ?? task.budgetUsd,
			running: task.state === 'queued' ? 0 : 1,
			held: task.state === 'queued' ? 1 : 0,
			top: [],
			dismissed: task.budgetAsk.dismissedAt !== undefined,
		});
	}
	return questions;
}

function volt(state: IOrchState, rootId: string): IOrchTask[] {
	return Object.values(state.tasks).filter(task => task.source === 'volt' && task.rootId === rootId);
}
