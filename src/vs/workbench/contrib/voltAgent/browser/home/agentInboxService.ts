/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { buildInbox, chatsThatNeedYou, IAgentInboxEntry } from '../../common/agentInbox.js';
import { IAgentThreadAttentionService } from '../attention/agentThreadAttention.js';
import { agentHomeLiveWork, sameLiveWork } from './agentHomeModel.js';

export interface IAgentInboxModel {
	/** The chats in the Inbox by id. */
	readonly entries: ReadonlyMap<string, IAgentInboxEntry>;
	/** The ones that need the user, the longest wait first. */
	readonly needsYou: readonly string[];
	/** How many finished and are not read yet. */
	readonly done: number;
}

export const IAgentInboxService = createDecorator<IAgentInboxService>('voltAgentInboxService');

/** What the Inbox holds, worked out once per change for its list, its badges and "Go to Next Chat That Needs You". */
export interface IAgentInboxService {
	readonly _serviceBrand: undefined;
	/** The model may have changed; nothing is worked out until someone reads it. */
	readonly onDidChange: Event<void>;
	readonly model: IAgentInboxModel;
}

export class AgentInboxService extends Disposable implements IAgentInboxService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private cached: IAgentInboxModel | undefined;
	private live: ReturnType<typeof agentHomeLiveWork>;

	constructor(
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@IAgentOrchestratorService orchestrator: IAgentOrchestratorService,
	) {
		super();
		this.live = agentHomeLiveWork(orchestrator.getState());
		const invalidate = () => {
			this.cached = undefined;
			this._onDidChange.fire();
		};
		this._register(history.onDidChange(invalidate));
		this._register(attention.onDidChange(invalidate));
		this._register(orchestrator.onDidChange(() => {
			const live = agentHomeLiveWork(orchestrator.getState());
			if (!sameLiveWork(live, this.live)) {
				this.live = live;
				invalidate();
			}
		}));
	}

	get model(): IAgentInboxModel {
		if (!this.cached) {
			const entries = buildInbox(this.history.list({ inWindow: true }), id => this.attention.isUnread(id), {
				parentOf: session => session.parentId ?? this.history.sessionParent(session.id),
				isSubagent: (session: IAgentSessionMeta) => !!this.history.isSubagentSession?.(session.id),
				isBusy: session => this.live.has(session.id),
			});
			const needsYou = chatsThatNeedYou(entries);
			this.cached = { entries, needsYou, done: entries.size - needsYou.length };
		}
		return this.cached;
	}
}

registerSingleton(IAgentInboxService, AgentInboxService, InstantiationType.Delayed);
