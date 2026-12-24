/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentBudgetCard.css';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { budgetQuestions, IBudgetQuestion } from '../../../../services/voltRuntime/common/audit/budgetQuestions.js';
import { CHAT_BUDGET_USD_SETTING } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import { IAgentOrchestratorService, ORCH_BUDGET_TOKENS_SETTING, ORCH_BUDGET_USD_SETTING, OrchBudgetAnswer, readOrchLimits } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { formatCost, formatTokens } from '../usage/agentUsageFormat.js';
import type { AgentChatBudget, IChatBudgetQuestion } from './agentChatBudget.js';

export interface IAgentBudgetCardHost {
	chatId(): string | undefined;
	readonly chatBudget: AgentChatBudget;
	/** The card showed, hid or changed its height: the composer lays itself out again. */
	onDidChangeLayout(): void;
}

/** One question as the card draws it. */
interface ICardQuestion {
	readonly key: string;
	readonly title: string;
	readonly cost: string;
	readonly detail: string;
	readonly breakdown?: string;
	readonly actions: readonly { readonly label: string; readonly kind: VoltButtonKind; run(): void }[];
	dismiss(): void;
}

/**
 * "The budget is reached. Continue?", docked above the composer so it stays in view while the chat
 * scrolls. It blocks nothing: the chat goes on under it. One question shows at a time (the chat's
 * own budget, the subagents' budget, one subagent's cap), and the close button puts it away.
 */
export class AgentBudgetCard extends Disposable {

	readonly element: HTMLElement;

	/** A question that was put away waits as a chip in the row above the composer; a click shows it again. */
	readonly chip: { readonly element: HTMLElement; readonly visible: boolean; readonly onDidChange: Event<void> };
	private readonly chipEl: HTMLButtonElement;
	private readonly _onDidChangeChip = this._register(new Emitter<void>());

	private readonly listeners = this._register(new DisposableStore());
	private shown = '';
	/** The question last answered here, hidden until the state shows the answer. */
	private answering: string | undefined;

	constructor(
		private readonly host: IAgentBudgetCardHost,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IPreferencesService private readonly preferencesService: IPreferencesService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.element = $('.volt-agent-budget-card.hidden');
		this.element.setAttribute('role', 'status');
		const chipEl = this.chipEl = $('button.volt-agent-composer-chip.volt-browser-dock-chip.hidden') as HTMLButtonElement;
		chipEl.type = 'button';
		append(chipEl, $('span.volt-agent-composer-chip-dot'));
		append(chipEl, $('span.volt-agent-composer-chip-label')).textContent = localize('voltAgent.budget.chip', "Budget reached");
		setAgentTooltip(chipEl, localize('voltAgent.budget.chipTooltip', "Decide whether to go on"));
		this._register(addDisposableListener(chipEl, 'click', () => this.reopen()));
		this.chip = {
			element: chipEl,
			get visible() { return !chipEl.classList.contains('hidden'); },
			onDidChange: this._onDidChangeChip.event,
		};
		// Any change of the tree may change the figures; drawing again is skipped when nothing did.
		this._register(this.orchestrator.onDidChange(() => this.refresh()));
		this._register(this.host.chatBudget.onDidChange(() => this.refresh()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ORCH_BUDGET_USD_SETTING) || e.affectsConfiguration(ORCH_BUDGET_TOKENS_SETTING)) {
				this.refresh();
			}
		}));
		this.refresh();
	}

	/** The subagent questions of the chat, put away ones too. */
	private subagentQuestions(): IBudgetQuestion[] {
		return budgetQuestions(this.orchestrator.getState(), this.host.chatId(), readOrchLimits(key => this.configurationService.getValue<unknown>(key)));
	}

	/** Shows the questions the user put away again. */
	private reopen(): void {
		const chatId = this.host.chatId();
		if (chatId) {
			this.host.chatBudget.reopen(chatId);
		}
		for (const question of this.subagentQuestions()) {
			if (question.dismissed) {
				this.answer(question, 'reopen');
			}
		}
	}

	/** Reads the state again; cheap when no budget is reached. */
	refresh(): void {
		const chatId = this.host.chatId();
		const chat = chatId ? this.host.chatBudget.question(chatId) : undefined;
		const subagents = this.subagentQuestions();
		const questions = [
			...(chatId && chat && !chat.dismissed ? [this.chatQuestion(chatId, chat)] : []),
			...subagents.filter(question => !question.dismissed).map(question => this.subagentQuestion(question)),
		];
		if (this.answering && !questions.some(question => question.key === this.answering)) {
			this.answering = undefined;
		}
		const open = questions.filter(question => question.key !== this.answering);
		this.render(open[0], open.length);
		// Nothing shows but a question still waits: the chip leads back to it.
		const chip = !open.length && (!!chat?.dismissed || subagents.some(question => question.dismissed));
		if (chip !== this.chip.visible) {
			this.chipEl.classList.toggle('hidden', !chip);
			this._onDidChangeChip.fire();
		}
	}

	private render(question: ICardQuestion | undefined, count: number): void {
		const shown = question ? JSON.stringify([question.key, question.title, question.cost, question.detail, question.breakdown, count]) : '';
		if (shown === this.shown) {
			return;
		}
		const focused = this.element.contains(this.element.ownerDocument.activeElement) ? this.element.ownerDocument.activeElement?.getAttribute('data-action') : undefined;
		this.shown = shown;
		this.listeners.clear();
		this.element.replaceChildren();
		this.element.classList.toggle('hidden', !question);
		if (!question) {
			this.host.onDidChangeLayout();
			return;
		}

		const head = append(this.element, $('.volt-agent-budget-head'));
		append(head, $('span.volt-agent-budget-icon')).appendChild(renderIcon(Codicon.creditCard));
		append(head, $('span.volt-agent-budget-title')).textContent = question.title;
		if (count > 1) {
			append(head, $('span.volt-agent-budget-count')).textContent = localize('voltAgent.budget.count', "1 of {0}", count);
		}
		append(head, $('span.volt-agent-budget-cost')).textContent = question.cost;
		const close = append(head, $('button.volt-agent-budget-close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('data-action', 'close');
		close.appendChild(renderIcon(Codicon.close));
		const closeLabel = localize('voltAgent.budget.dismiss', "Dismiss");
		close.setAttribute('aria-label', closeLabel);
		setAgentTooltip(close, closeLabel);
		this.listeners.add(addDisposableListener(close, 'click', () => question.dismiss()));

		append(this.element, $('.volt-agent-budget-detail')).textContent = question.detail;
		const foot = append(this.element, $('.volt-agent-budget-foot'));
		append(foot, $('span.volt-agent-budget-breakdown')).textContent = question.breakdown ?? '';
		const actions = append(foot, $('.volt-agent-budget-actions'));
		for (const action of question.actions) {
			const button = this.listeners.add(createVoltButton(actions, action.kind));
			button.label = action.label;
			button.element.classList.add('volt-button-small');
			button.element.setAttribute('data-action', action.label);
			this.listeners.add(button.onDidClick(() => action.run()));
		}
		// The figures moved under the keyboard: focus stays on the same button.
		if (focused) {
			for (const el of this.element.querySelectorAll<HTMLElement>('[data-action]')) {
				if (el.getAttribute('data-action') === focused) {
					el.focus();
					break;
				}
			}
		}
		this.host.onDidChangeLayout();
	}

	private chatQuestion(chatId: string, question: IChatBudgetQuestion): ICardQuestion {
		const budget = this.host.chatBudget;
		return {
			key: `chat:${chatId}`,
			title: question.raised
				? localize('voltAgent.budget.chatTitleRaised', "This chat reached {0}. Continue?", formatCost(question.capUsd))
				: localize('voltAgent.budget.chatTitle', "This chat reached its {0} budget. Continue?", formatCost(question.capUsd)),
			cost: localize('voltAgent.budget.spent', "{0} spent", formatCost(question.spentUsd)),
			detail: question.holdsDraft
				? localize('voltAgent.budget.chatDraft', "Your message is still in the composer. Continue sends it, and Volt asks again at {0}.", formatCost(question.nextUsd))
				: question.holdsQueue
					? localize('voltAgent.budget.chatQueue', "Nothing was stopped: the current reply goes on and your queued messages wait. After Continue, Volt asks again at {0}.", formatCost(question.nextUsd))
					: localize('voltAgent.budget.chatRunning', "Nothing was stopped. Your next message waits for your answer; after Continue, Volt asks again at {0}.", formatCost(question.nextUsd)),
			actions: [
				{ label: localize('voltAgent.budget.change', "Change Budget"), kind: 'secondary', run: () => void this.preferencesService.openUserSettings({ query: CHAT_BUDGET_USD_SETTING }) },
				{ label: localize('voltAgent.budget.continue', "Continue"), kind: 'primary', run: () => budget.continue(chatId) },
			],
			dismiss: () => budget.dismiss(chatId),
		};
	}

	private subagentQuestion(question: IBudgetQuestion): ICardQuestion {
		const amount = (value: number) => question.unit === 'usd' ? formatCost(value) : localize('voltAgent.budget.tokens', "{0} tokens", formatTokens(value));
		const step = amount(question.step);
		const one = question.kind === 'task';
		const parts: string[] = [];
		if (one) {
			parts.push(question.running
				? localize('voltAgent.budget.taskRunning', "Nothing was stopped: it is still working, and so is everything else.")
				: localize('voltAgent.budget.taskHeld', "Its next round waits for your answer. Everything else goes on."));
		} else {
			parts.push(question.running === 1
				? localize('voltAgent.budget.runningOne', "Nothing was stopped: 1 subagent is still working and this chat goes on.")
				: question.running
					? localize('voltAgent.budget.running', "Nothing was stopped: {0} subagents are still working and this chat goes on.", question.running)
					: localize('voltAgent.budget.runningNone', "This chat goes on."));
			if (question.held) {
				parts.push(question.held === 1
					? localize('voltAgent.budget.heldOne', "1 subagent waits for your answer before it starts.")
					: localize('voltAgent.budget.held', "{0} subagents wait for your answer before they start.", question.held));
			}
		}
		parts.push(localize('voltAgent.budget.adds', "Continue allows another {0}.", step));
		return {
			key: `${question.kind}:${question.taskId ?? question.threadId}`,
			title: one
				? question.raised
					? localize('voltAgent.budget.taskTitleRaised', "\"{0}\" reached {1}. Continue?", question.title ?? '', amount(question.cap))
					: localize('voltAgent.budget.taskTitle', "\"{0}\" reached its {1} budget. Continue?", question.title ?? '', amount(question.cap))
				: question.raised
					? localize('voltAgent.budget.requestTitleRaised', "Subagents reached {0}. Continue?", amount(question.cap))
					: localize('voltAgent.budget.requestTitle', "Subagents reached the {0} budget. Continue?", amount(question.cap)),
			cost: localize('voltAgent.budget.spent', "{0} spent", amount(question.spent)),
			detail: parts.join(' '),
			breakdown: question.top.map(item => `${item.title} ${formatCost(item.usd)}`).join(' \u00b7 '),
			actions: [
				{ label: one ? localize('voltAgent.budget.stopOne', "Stop Subagent") : localize('voltAgent.budget.stopAll', "Stop Subagents"), kind: 'secondary', run: () => this.answer(question, 'stop') },
				{ label: localize('voltAgent.budget.continue', "Continue"), kind: 'primary', run: () => this.answer(question, 'continue') },
			],
			dismiss: () => this.answer(question, 'dismiss'),
		};
	}

	private answer(question: IBudgetQuestion, answer: OrchBudgetAnswer): void {
		const key = `${question.kind}:${question.taskId ?? question.threadId}`;
		if (answer !== 'reopen') {
			this.answering = key;
			this.refresh();
		}
		this.orchestrator.dispatch({ type: 'budget.answer', threadId: question.threadId, ...(question.taskId ? { taskId: question.taskId } : {}), answer }).catch(err => {
			this.logService.error('[volt budget] the answer was not taken', err);
			this.notificationService.error(localize('voltAgent.budget.failed', "Your answer about the budget could not be saved. Try again."));
			if (this.answering === key) {
				this.answering = undefined;
				this.refresh();
			}
		});
	}
}
