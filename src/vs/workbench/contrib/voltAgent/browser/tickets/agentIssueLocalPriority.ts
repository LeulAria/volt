/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltTrackerPriority } from '../../../../../platform/voltTickets/common/voltTrackers.js';

/**
 * Priorities kept on this computer for issues whose tracker has none (GitHub, GitLab, Trello), so
 * they can still be ranked, filtered and sorted. A tracker that has priorities keeps its own.
 */

const STORAGE_KEY = 'volt.fleet.issues.localPriorities';

/** Linear's four, most urgent first. */
export const LOCAL_PRIORITIES: readonly IVoltTrackerPriority[] = [
	{ id: 'local:0', name: localize('voltIssuePriority.urgent', "Urgent"), rank: 0 },
	{ id: 'local:1', name: localize('voltIssuePriority.high', "High"), rank: 1 },
	{ id: 'local:2', name: localize('voltIssuePriority.medium', "Medium"), rank: 2 },
	{ id: 'local:3', name: localize('voltIssuePriority.low', "Low"), rank: 3 },
];

export const IAgentIssueLocalPriorityService = createDecorator<IAgentIssueLocalPriorityService>('agentIssueLocalPriorityService');

export interface IAgentIssueLocalPriorityService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** The priority kept for the issue with this ticket key, if any. */
	get(key: string): IVoltTrackerPriority | undefined;
	/** Sets these issues' priority by rank; `undefined` takes it off. */
	set(keys: readonly string[], rank: number | undefined): void;
}

export class AgentIssueLocalPriorityService extends Disposable implements IAgentIssueLocalPriorityService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private ranks: Record<string, number>;

	constructor(@IStorageService private readonly storage: IStorageService) {
		super();
		this.ranks = this.read();
		this._register(this.storage.onDidChangeValue(StorageScope.PROFILE, STORAGE_KEY, this._store)(e => {
			// Our own writes are already applied; another window's are read here.
			if (!e.external) {
				return;
			}
			this.ranks = this.read();
			this._onDidChange.fire();
		}));
	}

	get(key: string): IVoltTrackerPriority | undefined {
		const rank = this.ranks[key];
		return rank === undefined ? undefined : LOCAL_PRIORITIES.find(priority => priority.rank === rank);
	}

	set(keys: readonly string[], rank: number | undefined): void {
		const next = { ...this.ranks };
		let changed = false;
		for (const key of keys) {
			if (next[key] !== rank) {
				changed = true;
				if (rank === undefined) {
					delete next[key];
				} else {
					next[key] = rank;
				}
			}
		}
		if (!changed) {
			return;
		}
		this.ranks = next;
		this.storage.store(STORAGE_KEY, JSON.stringify(next), StorageScope.PROFILE, StorageTarget.USER);
		this._onDidChange.fire();
	}

	private read(): Record<string, number> {
		try {
			const raw = JSON.parse(this.storage.get(STORAGE_KEY, StorageScope.PROFILE, '{}'));
			const out: Record<string, number> = {};
			if (raw && typeof raw === 'object') {
				for (const [key, value] of Object.entries(raw)) {
					if (typeof value === 'number' && LOCAL_PRIORITIES.some(priority => priority.rank === value)) {
						out[key] = value;
					}
				}
			}
			return out;
		} catch {
			return {};
		}
	}
}

registerSingleton(IAgentIssueLocalPriorityService, AgentIssueLocalPriorityService, InstantiationType.Delayed);
