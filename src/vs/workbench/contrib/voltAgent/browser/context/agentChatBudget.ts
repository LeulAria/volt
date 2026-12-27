/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { CHAT_BUDGET_USD_SETTING, chatBudgetGate, nextChatBudgetAsk } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import type { IAgentChatSpend } from './agentContextUsageView.js';

/** Per chat: the spend the user last chose Continue at. Workspace scope, so a reload does not ask again at once. */
const ACKNOWLEDGED_KEY = 'voltAgent.chatBudget.acknowledged';
/** Chats remembered; the oldest go first. */
const ACKNOWLEDGED_MAX = 200;

/** What the chat's panel does for a budget reached while a turn runs. */
export interface IAgentChatBudgetQueue {
	/** A turn is running and prompts wait behind it. */
	hasQueuedBehindRun(): boolean;
	/** Holds the queue (the user's Pause: it outlasts the running turn). */
	pause(): void;
	resume(chatId: string): void;
}

/** The chat's budget is reached and the user has not answered. */
export interface IChatBudgetQuestion {
	readonly spentUsd: number;
	/** The spend this question came at: the budget, or a multiple of it after a Continue. */
	readonly capUsd: number;
	/** The user already said Continue once: `capUsd` is past the budget they set. */
	readonly raised: boolean;
	/** The spend the next question comes at after a Continue now. */
	readonly nextUsd: number;
	/** A message waits in the composer for the answer. */
	readonly holdsDraft: boolean;
	/** Queued messages wait for the answer. */
	readonly holdsQueue: boolean;
	readonly dismissed: boolean;
}

interface IOpenQuestion {
	readonly capUsd: number;
	spentUsd: number;
	dismissed: boolean;
	/** Sends the message held in the composer. */
	retry?: () => void;
	/** Lets the queue go on, when this question paused it. */
	resume?: () => void;
}

/**
 * The chat budget (`volt.agent.chatBudgetUsd`, none by default). A chat that reaches it is asked
 * about above the composer (`AgentBudgetCard`); the running turn is never stopped. Until the user
 * answers, the next message and the queued ones wait. The rule itself is `chatBudgetGate`; this
 * keeps the open questions and what the user answered.
 */
export class AgentChatBudget extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly questions = new Map<string, IOpenQuestion>();

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CHAT_BUDGET_USD_SETTING)) {
				for (const [chatId, question] of [...this.questions]) {
					// Raised or removed: nothing left to ask, so what waited goes on (a message in the composer stays the user's to send).
					if (!chatBudgetGate({ spentUsd: question.spentUsd, ...this.budgetOf(chatId) }).ask) {
						this.close(chatId);
					}
				}
				this._onDidChange.fire();
			}
		}));
	}

	budgetUsd(): number {
		const value = this.configurationService.getValue<unknown>(CHAT_BUDGET_USD_SETTING);
		return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
	}

	/** The budget and what the chat's user agreed to, for `chatBudgetGate`. */
	budgetOf(chatId: string): { readonly budgetUsd: number; readonly acknowledgedUsd?: number } {
		const budgetUsd = this.budgetUsd();
		const acknowledgedUsd = budgetUsd > 0 ? this.read()[chatId] : undefined;
		return { budgetUsd, ...(acknowledgedUsd !== undefined ? { acknowledgedUsd } : {}) };
	}

	private read(): Record<string, number> {
		const stored = this.storageService.getObject<Record<string, unknown>>(ACKNOWLEDGED_KEY, StorageScope.WORKSPACE, {});
		const result: Record<string, number> = {};
		for (const [chatId, value] of Object.entries(stored ?? {})) {
			if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
				result[chatId] = value;
			}
		}
		return result;
	}

	private acknowledge(chatId: string, spentUsd: number): void {
		const all = this.read();
		// Written last, so the cap drops the chats answered longest ago.
		delete all[chatId];
		all[chatId] = spentUsd;
		const entries = Object.entries(all);
		this.storageService.store(ACKNOWLEDGED_KEY, JSON.stringify(Object.fromEntries(entries.slice(Math.max(0, entries.length - ACKNOWLEDGED_MAX)))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	question(chatId: string): IChatBudgetQuestion | undefined {
		const question = this.questions.get(chatId);
		const budgetUsd = this.budgetUsd();
		return question && budgetUsd > 0 ? {
			spentUsd: question.spentUsd,
			capUsd: question.capUsd,
			raised: question.capUsd > budgetUsd,
			nextUsd: nextChatBudgetAsk(budgetUsd, question.spentUsd),
			holdsDraft: !!question.retry,
			holdsQueue: !!question.resume,
			dismissed: question.dismissed,
		} : undefined;
	}

	/** Drops the question; the queue it held goes on. */
	private close(chatId: string): IOpenQuestion | undefined {
		const question = this.questions.get(chatId);
		this.questions.delete(chatId);
		question?.resume?.();
		return question;
	}

	continue(chatId: string): void {
		const question = this.questions.get(chatId);
		if (!question) {
			return;
		}
		this.acknowledge(chatId, question.spentUsd);
		this.close(chatId);
		this._onDidChange.fire();
		question.retry?.();
	}

	/** Puts the question away. What it holds keeps waiting; sending a message asks again. */
	dismiss(chatId: string): void {
		this.setDismissed(chatId, true);
	}

	reopen(chatId: string): void {
		this.setDismissed(chatId, false);
	}

	private setDismissed(chatId: string, dismissed: boolean): void {
		const question = this.questions.get(chatId);
		if (question && question.dismissed !== dismissed) {
			question.dismissed = dismissed;
			this._onDidChange.fire();
		}
	}

	/**
	 * Before a message goes out. True: it waits in the composer and the user is asked. `retry` runs
	 * when the user answers Continue (the send is asked for again, and passes).
	 */
	holdSend(chatId: string, spend: IAgentChatSpend | undefined, retry: () => void): boolean {
		if (!spend?.gate.ask || spend.spentUsd === undefined || spend.gate.nextAskAtUsd === undefined) {
			return false;
		}
		const question = this.questions.get(chatId) ?? { capUsd: spend.gate.nextAskAtUsd, spentUsd: spend.spentUsd, dismissed: false };
		question.spentUsd = spend.spentUsd;
		question.dismissed = false;
		question.retry = retry;
		this.questions.set(chatId, question);
		this._onDidChange.fire();
		return true;
	}

	/** The chat's spend was recounted: a running turn that reached the budget opens the question. */
	onSpend(chatId: string, spend: IAgentChatSpend, queue: IAgentChatBudgetQueue): void {
		const capUsd = spend.gate.nextAskAtUsd;
		if (!spend.gate.ask || spend.spentUsd === undefined || capUsd === undefined) {
			if (this.questions.has(chatId)) {
				this.close(chatId);
				this._onDidChange.fire();
			}
			return;
		}
		const question = this.questions.get(chatId) ?? { capUsd, spentUsd: 0, dismissed: false };
		const holdQueue = !question.resume && queue.hasQueuedBehindRun();
		if (this.questions.has(chatId) && question.spentUsd === spend.spentUsd && !holdQueue) {
			return;
		}
		question.spentUsd = spend.spentUsd;
		this.questions.set(chatId, question);
		if (holdQueue) {
			question.resume = () => queue.resume(chatId);
			queue.pause();
		}
		this._onDidChange.fire();
	}
}
