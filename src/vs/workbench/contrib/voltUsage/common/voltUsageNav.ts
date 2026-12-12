/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { VoltUsageProvider } from '../../../../platform/voltUsage/common/voltUsage.js';

/** A model with usage in the page's range, as the agent sidebar's Usage list shows it. */
export interface IUsageNavModel {
	readonly provider: VoltUsageProvider;
	readonly model: string;
}

/** What the Usage page shows: everything, one model's figures, or only the accounts. */
export type UsageNavView =
	| { readonly kind: 'general' }
	| { readonly kind: 'accounts' }
	| ({ readonly kind: 'model' } & IUsageNavModel);

export function usageNavViewKey(view: UsageNavView): string {
	return view.kind === 'model' ? `model:${view.provider}:${view.model}` : view.kind;
}

/**
 * What the Usage page and the agent sidebar's Usage list share: the page publishes its models, the
 * list picks the view. Core reaches the lazily loaded Usage feature only through this and its ids.
 */
class UsageNav {

	private readonly onDidChangeModelsEmitter = new Emitter<void>();
	readonly onDidChangeModels: Event<void> = this.onDidChangeModelsEmitter.event;
	private readonly onDidChangeViewEmitter = new Emitter<UsageNavView>();
	readonly onDidChangeView: Event<UsageNavView> = this.onDidChangeViewEmitter.event;

	private currentModels: readonly IUsageNavModel[] = [];
	private currentView: UsageNavView = { kind: 'general' };

	get models(): readonly IUsageNavModel[] {
		return this.currentModels;
	}

	get view(): UsageNavView {
		return this.currentView;
	}

	setModels(models: readonly IUsageNavModel[]): void {
		const key = (list: readonly IUsageNavModel[]) => list.map(model => `${model.provider}:${model.model}`).join('|');
		if (key(models) !== key(this.currentModels)) {
			this.currentModels = models;
			this.onDidChangeModelsEmitter.fire();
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
