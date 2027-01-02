/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The automations as a phone shows them: one card each (automationPhoneGrid.ts draws them). No DOM
// here: what a card says, worked out from the automation.

import { IAutomation, isActiveRun, nextRunOf } from '../../../services/voltRuntime/common/automations/automations.js';
import { AutomationProvider } from '../../../services/voltRuntime/common/automations/automationTriggers.js';

/** When a card's automation runs next: at a time, on an event from a tool, only by hand, or not at all (it is off). */
export type AutomationPhoneCardNext =
	| { readonly kind: 'at'; readonly at: number }
	| { readonly kind: 'event' }
	| { readonly kind: 'manual' }
	| { readonly kind: 'off' };

export interface IAutomationPhoneCard {
	readonly id: string;
	readonly name: string;
	/** The card's switch. */
	readonly enabled: boolean;
	/** One of its runs is going now. */
	readonly running: boolean;
	readonly pinned: boolean;
	/** What starts it, for the card's round icon: its schedule first, else its first trigger's tool. */
	readonly provider: AutomationProvider | 'manual';
	readonly next: AutomationPhoneCardNext;
}

export function automationPhoneCardNext(automation: Pick<IAutomation, 'enabled' | 'nextRuns' | 'triggers'>): AutomationPhoneCardNext {
	if (!automation.enabled) {
		return { kind: 'off' };
	}
	const at = nextRunOf(automation);
	if (at !== undefined) {
		return { kind: 'at', at };
	}
	return automation.triggers.length ? { kind: 'event' } : { kind: 'manual' };
}

export function automationPhoneCard(automation: IAutomation): IAutomationPhoneCard {
	const providers = automation.triggers.map(trigger => trigger.provider);
	return {
		id: automation.id,
		name: automation.name,
		enabled: automation.enabled,
		running: automation.runs.some(isActiveRun),
		// Pinning comes with the automations that have it; on others the card is never pinned.
		pinned: !!(automation as IAutomation & { readonly pinned?: boolean }).pinned,
		provider: providers.includes('schedule') ? 'schedule' : providers[0] ?? 'manual',
		next: automationPhoneCardNext(automation),
	};
}

/** The cards, in the order the automations are given (the page's own: pinned first, then the latest change). */
export function automationPhoneCards(automations: readonly IAutomation[]): IAutomationPhoneCard[] {
	return automations.map(automationPhoneCard);
}
