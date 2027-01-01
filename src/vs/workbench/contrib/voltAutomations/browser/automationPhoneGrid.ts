/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The automations on a phone: two columns of cards in place of the desktop's table. A card has a
// round icon for what starts the automation, a switch that turns it on and off, its name on two
// lines, and when it runs next. A tap opens the automation; a long press opens its menu.

import './media/agentAutomationsPhone.css';
import { $, addDisposableListener, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { voltHaptic } from '../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { getVoltViewport, VoltFormFactor } from '../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { formatNextShort } from '../../voltAgent/browser/automations/automationFormat.js';
import { clockIcon, providerIcon } from '../../voltAgent/browser/automations/automationIcons.js';
import { toggleSwitch } from '../../voltAgent/browser/automations/automationUi.js';
import { AutomationPhoneCardNext, IAutomationPhoneCard } from './automationPhoneCardsModel.js';

/** Whether the automations show as cards: a phone, not a tablet or a desktop window. */
export function showsAutomationPhoneGrid(): boolean {
	return getVoltViewport()?.state.formFactor === VoltFormFactor.Phone;
}

export interface IAutomationPhoneGridHandlers {
	open(id: string): void;
	/** Turns the automation on or off. Rejects when it could not: the card's switch goes back. */
	setEnabled(id: string, enabled: boolean): Promise<void>;
	/** The automation could not be turned on or off. */
	failed(id: string, error: unknown): void;
	/** A long press, or the keyboard's menu key: the automation's own menu. */
	menu(anchor: HTMLElement, id: string): void;
}

function nextText(next: AutomationPhoneCardNext, now: number): string {
	switch (next.kind) {
		case 'at': return formatNextShort(next.at, now);
		case 'event': return localize('voltAutomations.onEvent', "On event");
		case 'manual': return localize('voltAutomations.manualOnly', "Manual");
		case 'off': return localize('voltAutomations.phone.off', "Off");
	}
}

/** Fills `host` with the cards. Listeners go to `store`, which the page clears before it draws again. */
export function renderAutomationPhoneGrid(host: HTMLElement, cards: readonly IAutomationPhoneCard[], now: number, store: DisposableStore, handlers: IAutomationPhoneGridHandlers): void {
	for (const card of cards) {
		const element = append(host, $('.volt-auto-phone-card'));
		element.tabIndex = 0;
		element.dataset.automation = card.id;
		element.setAttribute('role', 'listitem');
		element.classList.toggle('off', !card.enabled);

		const top = append(element, $('.top'));
		const icon = append(top, $('span.icon'));
		icon.setAttribute('aria-hidden', 'true');
		icon.appendChild(card.provider === 'schedule' ? clockIcon() : card.provider === 'manual' ? renderIcon(Codicon.zap) : providerIcon(card.provider));

		const name = append(element, $('.name'));
		name.textContent = card.name;
		if (card.pinned) {
			const pin = append(name, $('span.volt-auto-pinned'));
			pin.setAttribute('role', 'img');
			pin.setAttribute('aria-label', localize('voltAutomations.pinned', "Pinned"));
			pin.appendChild(renderIcon(Codicon.pinned));
		}
		const next = append(element, $('.next'));
		if (card.running) {
			append(next, $('span.volt-auto-live')).title = localize('voltAutomations.runningNow', "Running now");
		}
		const nextLabel = append(next, $('span.when'));
		const shown = card.running ? localize('voltAutomations.runningNow', "Running now") : nextText(card.next, now);
		nextLabel.textContent = shown;

		// The switch flips under the finger; only this card goes back if the computer says no.
		const paint = (on: boolean) => {
			element.classList.toggle('off', !on);
			nextLabel.textContent = on ? (card.enabled ? shown : localize('voltAutomations.phone.on', "On")) : localize('voltAutomations.phone.off', "Off");
		};
		const toggle = toggleSwitch(top, card.enabled, localize('voltAutomations.phone.switch', "Run {0}", card.name), store, on => {
			voltHaptic('tick');
			paint(on);
			handlers.setEnabled(card.id, on).catch(error => {
				if (toggle.isConnected) {
					toggle.classList.toggle('on', !on);
					toggle.setAttribute('aria-checked', String(!on));
					paint(!on);
				}
				handlers.failed(card.id, error);
			});
		});

		element.setAttribute('aria-label', `${card.name}, ${shown}`);
		store.add(addDisposableListener(element, 'click', () => handlers.open(card.id)));
		store.add(addDisposableListener(element, 'keydown', e => {
			// Not from the card's own switch.
			if (e.target === element && e.key === 'Enter') {
				handlers.open(card.id);
			}
		}));
		store.add(addDisposableListener(element, 'contextmenu', e => {
			if (isHTMLElement(e.target) && toggle.contains(e.target)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			voltHaptic('press');
			handlers.menu(element, card.id);
		}));
	}
}
