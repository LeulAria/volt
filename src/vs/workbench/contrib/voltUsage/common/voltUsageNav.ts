/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { IVoltUsageLimitGroup, IVoltUsageSnapshot, VOLT_USAGE_PROVIDERS, VoltUsageProvider } from '../../../../platform/voltUsage/common/voltUsage.js';

/**
 * The providers the user has: any usage in the whole history (not only the page's range), a note
 * about reading it, or a signed-in account. In the fixed provider order, so the list does not
 * reshuffle with the range.
 */
export function usageNavProviders(snapshot: IVoltUsageSnapshot | undefined, limits: readonly IVoltUsageLimitGroup[] | undefined): VoltUsageProvider[] {
	const known = new Set<VoltUsageProvider>();
	for (const list of [snapshot?.buckets, snapshot?.activity, snapshot?.notes, limits]) {
		for (const entry of list ?? []) {
			known.add(entry.provider);
		}
	}
	return VOLT_USAGE_PROVIDERS.filter(provider => known.has(provider));
}

/** A provider the user has, as the agent sidebar's Usage list shows it. */
export interface IUsageNavProvider {
	readonly provider: VoltUsageProvider;
	/** The agent's name, e.g. "Claude Code". */
	readonly label: string;
}

/** The parts of the Usage page the sidebar can show on their own. */
export type UsageNavSection = 'activity' | 'breakdown' | 'insights' | 'accounts';

/** What the Usage page shows: everything, one provider's usage, or one of its parts. */
export type UsageNavView =
	| { readonly kind: 'general' }
	| { readonly kind: UsageNavSection }
	| { readonly kind: 'provider'; readonly provider: VoltUsageProvider };

export function usageNavViewKey(view: UsageNavView): string {
	return view.kind === 'provider' ? `provider:${view.provider}` : view.kind;
}

/**
 * What the Usage page and the agent sidebar's Usage list share: the page publishes its providers, the
 * list picks the view. Core reaches the lazily loaded Usage feature only through this and its ids.
 */
class UsageNav {

	private readonly onDidChangeProvidersEmitter = new Emitter<void>();
	readonly onDidChangeProviders: Event<void> = this.onDidChangeProvidersEmitter.event;
	private readonly onDidChangeViewEmitter = new Emitter<UsageNavView>();
	readonly onDidChangeView: Event<UsageNavView> = this.onDidChangeViewEmitter.event;

	private currentProviders: readonly IUsageNavProvider[] = [];
	private currentView: UsageNavView = { kind: 'general' };

	get providers(): readonly IUsageNavProvider[] {
		return this.currentProviders;
	}

	get view(): UsageNavView {
		return this.currentView;
	}

	setProviders(providers: readonly IUsageNavProvider[]): void {
		const key = (list: readonly IUsageNavProvider[]) => list.map(entry => entry.provider).join('|');
		if (key(providers) !== key(this.currentProviders)) {
			this.currentProviders = providers;
			this.onDidChangeProvidersEmitter.fire();
		}
	}

	show(view: UsageNavView): void {
		if (usageNavViewKey(view) !== usageNavViewKey(this.currentView)) {
			this.currentView = view;
			this.onDidChangeViewEmitter.fire(view);
		}
	}
}

export const usageNav = new UsageNav();
