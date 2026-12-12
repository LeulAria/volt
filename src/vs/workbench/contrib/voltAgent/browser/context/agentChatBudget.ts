/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import Severity from '../../../../../base/common/severity.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { CHAT_BUDGET_USD_SETTING, nextChatBudgetAsk } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import type { IAgentChatSpend } from './agentContextUsageView.js';

/** Per chat: the spend the user last chose Continue at. Workspace scope, so a reload does not ask again at once. */
const ACKNOWLEDGED_KEY = 'voltAgent.chatBudget.acknowledged';
/** Chats remembered; the oldest go first. */
const ACKNOWLEDGED_MAX = 200;

/** What the chat's panel does for a budget stop that comes while a turn runs. */
export interface IAgentChatBudgetQueue {
	/** A turn is running and prompts wait behind it. */
	hasQueuedBehindRun(): boolean;
	/** Holds the queue (the user's Pause: it outlasts the running turn). */
	pause(): void;
	resume(chatId: string): void;
	/** What the chat has spent by now, when this panel still shows it. */
	spentUsd(chatId: string): number | undefined;
}

/**
 * The chat budget (`volt.agent.chatBudgetUsd`): asks before a message is sent from a chat that is
 * over it, and holds the queue when a running turn takes the chat over it. The rule itself is
 * `chatBudgetGate`; this keeps what the user answered and shows the questions.
 */
export class AgentChatBudget {

	/** Chats with the question on screen. */
	private readonly asking = new Set<string>();
	/** Per chat: the ask level its running turn was last stopped at, so one crossing notifies once. */
	private readonly notified = new Map<string, number>();

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
	) { }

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
		this.notified.delete(chatId);
	}

	private message(spend: IAgentChatSpend): string {
		return localize('voltAgent.chatBudget.over', "This chat has spent {0}, over its {1} budget.", formatCost(spend.spentUsd ?? 0), formatCost(spend.budgetUsd));
	}

	private openSetting(): void {
		void this.preferencesService.openUserSettings({ query: CHAT_BUDGET_USD_SETTING });
	}

	/**
	 * Before a message goes out. True: it is held and the user is asked; the draft stays where it is.
	 * `retry` runs when the user answers Continue (the send is asked for again, and passes).
	 */
	holdSend(chatId: string, spend: IAgentChatSpend | undefined, retry: () => void): boolean {
		if (!spend?.gate.ask || spend.spentUsd === undefined) {
			return false;
		}
		if (this.asking.has(chatId)) {
			return true;
		}
		const spentUsd = spend.spentUsd;
		this.asking.add(chatId);
		this.dialogService.prompt<'continue' | 'raise' | 'hold'>({
			type: Severity.Warning,
			message: this.message(spend),
			detail: localize('voltAgent.chatBudget.detail', "Continue sends the message, and Volt asks again at {0}. Your message stays in the composer otherwise.", formatCost(nextChatBudgetAsk(spend.budgetUsd, spentUsd))),
			buttons: [
				{ label: localize({ key: 'voltAgent.chatBudget.continue', comment: ['&& denotes a mnemonic'] }, "&&Continue"), run: () => 'continue' },
				{ label: localize({ key: 'voltAgent.chatBudget.raise', comment: ['&& denotes a mnemonic'] }, "&&Raise Budget"), run: () => 'raise' },
			],
			cancelButton: { label: localize('voltAgent.chatBudget.dontSend', "Don't Send"), run: () => 'hold' },
		}).then(({ result }) => {
			this.asking.delete(chatId);
			if (result === 'continue') {
				this.acknowledge(chatId, spentUsd);
				retry();
			} else if (result === 'raise') {
				this.openSetting();
			}
		}, () => this.asking.delete(chatId));
		return true;
	}

	/**
	 * The chat's spend was recounted. A running turn that took the chat over its budget with
	 * prompts queued behind it: the queue is held (the turn runs on) and the user is asked.
	 */
	onSpend(chatId: string, spend: IAgentChatSpend, queue: IAgentChatBudgetQueue): void {
		const level = spend.gate.nextAskAtUsd;
		if (!spend.gate.ask || spend.spentUsd === undefined || level === undefined) {
			return;
		}
		if (this.asking.has(chatId) || this.notified.get(chatId) === level || !queue.hasQueuedBehindRun()) {
			return;
		}
		const spentUsd = spend.spentUsd;
		this.notified.set(chatId, level);
		queue.pause();
		this.notificationService.prompt(
			Severity.Warning,
			localize('voltAgent.chatBudget.queueHeld', "{0} The running turn goes on; the queued messages wait. Continue sends them, and Volt asks again at {1}.", this.message(spend), formatCost(nextChatBudgetAsk(spend.budgetUsd, spentUsd))),
			[
				{
					label: localize('voltAgent.chatBudget.continuePlain', "Continue"),
					run: () => {
						// The turn went on spending while the question waited.
						this.acknowledge(chatId, Math.max(spentUsd, queue.spentUsd(chatId) ?? 0));
						queue.resume(chatId);
					},
				},
				{ label: localize('voltAgent.chatBudget.raisePlain', "Raise Budget"), run: () => this.openSetting() },
				{ label: localize('voltAgent.chatBudget.keepPaused', "Keep Paused"), run: () => { } },
			],
			{ sticky: true },
		);
	}
}
