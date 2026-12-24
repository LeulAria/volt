/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTurnAudit.css';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IPinnedRule, ruleCheck } from '../../../../services/voltRuntime/common/audit/pinnedRules.js';
import { bindTruncatedHoverTooltip, setAgentTooltip } from '../chrome/agentTooltip.js';
import { closeOnOutsideClick } from '../composer/agentTasksCard.js';
import { IAgentPinnedRulesService } from './agentPinnedRules.js';

export interface IAgentPinnedRulesCardHost {
	chatId(): string | undefined;
	/** The card showed or hid: the composer lays itself out again. */
	onDidChangeVisibility(): void;
}

/**
 * The chat's pinned rules above the composer, in the Tasks card's shape: one line ("Pinned rules
 * <newest rule> 3") that opens into the list. Each rule can be removed, and a rule can be typed in.
 * The card only shows while the chat has rules.
 */
export class AgentPinnedRulesCard extends Disposable {

	readonly element: HTMLElement;

	private readonly listeners = this._register(new DisposableStore());
	private expanded = false;
	private shownFor: string | undefined;
	private wasVisible = false;

	constructor(
		private readonly host: IAgentPinnedRulesCardHost,
		@IAgentPinnedRulesService private readonly pins: IAgentPinnedRulesService,
	) {
		super();
		// The Tasks card's classes give it the same frame, header line and upward popover.
		this.element = $('.volt-agent-tasks-card.volt-agent-pins-card.hidden');
		this._register(this.pins.onDidChange(chatId => {
			if (chatId === this.host.chatId()) {
				this.render();
			}
		}));
		this.render();
	}

	get visible(): boolean {
		return this.wasVisible;
	}

	/** The chat on screen changed. */
	refresh(): void {
		this.render();
	}

	private render(): void {
		this.listeners.clear();
		this.element.replaceChildren();
		const chatId = this.host.chatId();
		if (chatId !== this.shownFor) {
			this.shownFor = chatId;
			this.expanded = false;
		}
		const rules = chatId ? this.pins.rules(chatId) : [];
		const visible = !!chatId && rules.length > 0;
		this.element.classList.toggle('hidden', !visible);
		this.element.classList.toggle('expanded', visible && this.expanded);
		if (visible !== this.wasVisible) {
			this.wasVisible = visible;
			this.host.onDidChangeVisibility();
		}
		if (!visible || !chatId) {
			return;
		}

		const panel = append(this.element, $('.volt-agent-tasks-panel'));
		const head = append(panel, $('button.volt-agent-tasks-head')) as HTMLButtonElement;
		head.type = 'button';
		head.setAttribute('aria-expanded', String(this.expanded));
		head.setAttribute('aria-label', rules.length === 1
			? localize('voltAgent.pins.ariaOne', "Pinned rules: 1 rule")
			: localize('voltAgent.pins.aria', "Pinned rules: {0} rules", rules.length));
		append(head, $('span.volt-agent-tasks-icon')).appendChild(renderIcon(Codicon.pinned));
		append(head, $('span.volt-agent-tasks-title')).textContent = localize('voltAgent.pins.title', "Pinned rules");
		const newest = rules[rules.length - 1];
		const current = append(head, $('span.volt-agent-tasks-current'));
		current.textContent = newest.text;
		this.listeners.add(bindTruncatedHoverTooltip(current, newest.text));
		append(head, $('span.volt-agent-tasks-count')).textContent = String(rules.length);
		append(head, $('span.volt-agent-tasks-chevron')).appendChild(renderIcon(this.expanded ? Codicon.chevronDown : Codicon.chevronUp));
		this.listeners.add(addDisposableListener(head, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.expanded = !this.expanded;
			this.render();
		}));
		if (!this.expanded) {
			return;
		}
		this.listeners.add(closeOnOutsideClick(this.element, () => {
			this.expanded = false;
			this.render();
		}));

		append(panel, $('.volt-agent-pins-note')).textContent = localize('voltAgent.pins.note', "Sent to the agent with every new session and again after its context is compacted. Turns are checked against the rules that name files or commands.");
		const list = append(panel, $('ul.volt-agent-tasks-list.volt-agent-pins-list'));
		for (const rule of rules) {
			this.renderRule(list, chatId, rule);
		}

		const add = append(panel, $('form.volt-agent-pins-add')) as HTMLFormElement;
		const input = append(add, $('input.volt-agent-pins-input')) as HTMLInputElement;
		input.type = 'text';
		input.placeholder = localize('voltAgent.pins.addPlaceholder', "Add a rule for this chat");
		input.setAttribute('aria-label', localize('voltAgent.pins.addAria', "Add a pinned rule"));
		input.maxLength = 220;
		this.listeners.add(addDisposableListener(add, 'submit', e => {
			e.preventDefault();
			const text = input.value.trim();
			if (text) {
				// Stays open: adding re-renders the card with the new rule in the list.
				this.pins.add(chatId, text);
			}
		}));
		// The composer's shortcuts (Enter sends) must not see keys typed here.
		this.listeners.add(addDisposableListener(input, 'keydown', e => e.stopPropagation()));
	}

	private renderRule(list: HTMLElement, chatId: string, rule: IPinnedRule): void {
		const row = append(list, $('li.volt-agent-tasks-item.current.volt-agent-pins-item'));
		const check = ruleCheck(rule.text);
		const checked = check.paths.length + check.onlyPaths.length + check.commands.length > 0;
		const mark = append(row, $('span.volt-agent-tasks-mark'));
		mark.appendChild(renderIcon(checked ? Codicon.shield : Codicon.pinned));
		setAgentTooltip(mark, checked
			? localize('voltAgent.pins.checked', "Each turn is checked against this rule")
			: localize('voltAgent.pins.unchecked', "Sent to the agent; nothing in it can be checked automatically"));
		const label = append(row, $('span.volt-agent-tasks-label.volt-agent-pins-text'));
		label.textContent = rule.text;
		this.listeners.add(bindTruncatedHoverTooltip(label, rule.text));
		append(row, $('span.volt-agent-tasks-time')).textContent = rule.source === 'detected'
			? localize('voltAgent.pins.fromPrompt', "from your prompt")
			: localize('voltAgent.pins.byYou', "added by you");
		const remove = append(row, $('button.volt-agent-pins-remove')) as HTMLButtonElement;
		remove.type = 'button';
		remove.appendChild(renderIcon(Codicon.close));
		remove.setAttribute('aria-label', localize('voltAgent.pins.remove', "Unpin rule"));
		setAgentTooltip(remove, localize('voltAgent.pins.remove', "Unpin rule"));
		this.listeners.add(addDisposableListener(remove, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.pins.remove(chatId, rule.id);
		}));
	}
}
