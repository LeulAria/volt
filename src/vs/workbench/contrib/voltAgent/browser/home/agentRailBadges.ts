/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow, runWhenWindowIdle } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltPullRequest } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IAgentThreadAttentionService } from '../attention/agentThreadAttention.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { countUnreadChats, countUnseenAutomationRuns, countUnseenPullRequests, markPullRequestsSeen, railBadgeText, reviveRailPullRequestsSeen } from './agentRailSeen.js';

/** The sidebar icons that count what the user has not seen (Fleet keeps its own count, agentHomeFooterActions.ts). */
export type AgentRailBadge = 'chats' | 'pullRequests' | 'automations';

/** When the Automations page was last opened (epoch ms). */
const AUTOMATIONS_SEEN_KEY = 'volt.agent.railSeen.automations';
/** Each open pull request as it was when the Pull Requests page was last opened. */
const PULL_REQUESTS_SEEN_KEY = 'volt.agent.railSeen.pullRequests';
/** Services fire in bursts (a streaming chat, a sync pass); the badge follows once they settle. */
const SETTLE_MS = 200;

/** Fires when a destination was opened, so every button for it (footer, icon column) clears together. */
const seenEmitter = new Emitter<AgentRailBadge>();

/**
 * The count badge on a sidebar icon: a small filled circle in its top corner, hidden at zero, with
 * the count in the button's name too. Returns the setter; `tone` picks the colour.
 */
export function createRailBadge(button: HTMLButtonElement, label: string): (count: number, name?: string, tone?: 'needs-you') => void {
	button.classList.add('volt-has-rail-badge');
	const badge = append(button, $('span.volt-agent-footer-badge.hidden'));
	badge.setAttribute('aria-hidden', 'true');
	let shown = '';
	return (count, name, tone) => {
		const key = `${count}:${name ?? ''}:${tone ?? ''}`;
		if (key === shown) {
			return;
		}
		shown = key;
		badge.textContent = railBadgeText(count);
		badge.classList.toggle('hidden', count <= 0);
		badge.classList.toggle('needs-you', tone === 'needs-you');
		button.setAttribute('aria-label', count > 0 && name ? name : label);
	};
}

/**
 * Counts what is new behind a sidebar icon and clears it once the user opens that place. Chats
 * follow the unread state the list already keeps; Pull Requests and Automations remember what was
 * there when their page was last opened (in storage, so it holds across reloads).
 */
export function attachRailBadge(button: HTMLButtonElement, kind: AgentRailBadge, label: string, instantiationService: IInstantiationService, store: DisposableStore): void {
	const count = instantiationService.invokeFunction(accessor => {
		const storage = accessor.get(IStorageService);
		const commands = accessor.get(ICommandService);
		switch (kind) {
			case 'chats': {
				const history = accessor.getIfExists(IAgentHistoryService);
				const attention = accessor.getIfExists(IAgentThreadAttentionService);
				if (!history) {
					return undefined;
				}
				return {
					read: () => countUnreadChats(history.list({ inWindow: true }), id => !!attention?.isUnread(id)),
					name: (n: number) => n === 1 ? localize('voltAgent.rail.chatsUnreadOne', "{0}, 1 unread", label) : localize('voltAgent.rail.chatsUnread', "{0}, {1} unread", label, n),
					events: [history.onDidChange, ...(attention ? [attention.onDidChange] : [])],
				};
			}
			case 'automations': {
				const automations = accessor.getIfExists(IAutomationService);
				if (!automations) {
					return undefined;
				}
				const markSeen = () => {
					storage.store(AUTOMATIONS_SEEN_KEY, Date.now(), StorageScope.PROFILE, StorageTarget.MACHINE);
					seenEmitter.fire(kind);
				};
				// The first time, what already ran is not news.
				if (storage.getNumber(AUTOMATIONS_SEEN_KEY, StorageScope.PROFILE) === undefined) {
					storage.store(AUTOMATIONS_SEEN_KEY, Date.now(), StorageScope.PROFILE, StorageTarget.MACHINE);
				}
				store.add(commands.onDidExecuteCommand(e => e.commandId === OPEN_AUTOMATIONS_COMMAND_ID && markSeen()));
				return {
					read: () => countUnseenAutomationRuns(automations.list(), storage.getNumber(AUTOMATIONS_SEEN_KEY, StorageScope.PROFILE, 0)),
					name: (n: number) => n === 1 ? localize('voltAgent.rail.automationsNewOne', "{0}, 1 run finished", label) : localize('voltAgent.rail.automationsNew', "{0}, {1} runs finished", label, n),
					events: [automations.onDidChange],
				};
			}
			case 'pullRequests': {
				const pullRequests = accessor.getIfExists(IAgentPullRequestService);
				if (!pullRequests) {
					return undefined;
				}
				const linked = () => {
					const byKey = new Map<string, IVoltPullRequest>();
					for (const chat of pullRequests.linkedChats()) {
						for (const link of pullRequests.links(chat)) {
							const snapshot = byKey.has(link.key) ? undefined : pullRequests.snapshot(link.key);
							if (snapshot) {
								byKey.set(link.key, snapshot);
							}
						}
					}
					return [...byKey.values()];
				};
				const markSeen = () => {
					storage.store(PULL_REQUESTS_SEEN_KEY, JSON.stringify(markPullRequestsSeen(linked())), StorageScope.PROFILE, StorageTarget.MACHINE);
					seenEmitter.fire(kind);
				};
				store.add(commands.onDidExecuteCommand(e => e.commandId === OPEN_PULL_REQUESTS_PAGE_COMMAND_ID && markSeen()));
				return {
					read: () => countUnseenPullRequests(linked(), reviveRailPullRequestsSeen(storage.get(PULL_REQUESTS_SEEN_KEY, StorageScope.PROFILE))),
					name: (n: number) => n === 1 ? localize('voltAgent.rail.pullRequestsNewOne', "{0}, 1 with new activity", label) : localize('voltAgent.rail.pullRequestsNew', "{0}, {1} with new activity", label, n),
					events: [pullRequests.onDidChange, pullRequests.onDidChangePullRequest],
				};
			}
		}
	});
	if (!count) {
		return;
	}
	const set = createRailBadge(button, label);
	const sync = () => {
		const n = count.read();
		set(n, n > 0 ? count.name(n) : undefined);
	};
	const scheduler = store.add(new RunOnceScheduler(sync, SETTLE_MS));
	for (const event of count.events) {
		store.add((event as (listener: () => void) => { dispose(): void })(() => scheduler.schedule()));
	}
	store.add(seenEmitter.event(seen => seen === kind && sync()));
	// The first count waits for an idle moment: reading every chat is not startup work.
	store.add(runWhenWindowIdle(getWindow(button), sync));
}
