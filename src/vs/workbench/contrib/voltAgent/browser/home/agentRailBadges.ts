/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow, runWhenWindowIdle } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { IVoltPullRequest } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IVoltChannelsService } from '../../../../../platform/voltChannels/common/voltChannelsService.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { pendingPeople } from '../channels/channelModel.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IAgentInboxService } from './agentInboxService.js';
import { AgentRailBadgeTone, countUnseenAutomationRuns, countUnseenPullRequests, inboxBadgeTone, markPullRequestsSeen, railBadgeText, reviveRailPullRequestsSeen } from './agentRailSeen.js';

/** The sidebar icons that count what the user has not seen (Fleet keeps its own count, agentHomeFooterActions.ts). */
export type AgentRailBadge = 'inbox' | 'library' | 'pullRequests' | 'automations';

interface IRailCount {
	readonly read: () => number;
	/** The button's name while it shows a count or a dot. */
	readonly name: (count: number) => string;
	/** With `dot` the badge shows although the count is zero. */
	readonly tone?: () => AgentRailBadgeTone | undefined;
	readonly events: readonly Event<unknown>[];
}

/** When the Automations page was last opened (epoch ms). */
const AUTOMATIONS_SEEN_KEY = 'volt.agent.railSeen.automations';
/** Each open pull request as it was when the Pull Requests page was last opened. */
const PULL_REQUESTS_SEEN_KEY = 'volt.agent.railSeen.pullRequests';
/** Services fire in bursts (a streaming chat, a sync pass); the badge follows once they settle. */
const SETTLE_MS = 200;

/** Fires when a destination was opened, so every button for it (footer, icon column) clears together. */
const seenEmitter = new Emitter<AgentRailBadge>();

/**
 * The count badge on a sidebar icon: a small filled circle in its top corner, hidden at zero (unless
 * it is a dot), with the count in the button's name too. Returns the setter; `tone` picks the look.
 */
export function createRailBadge(button: HTMLButtonElement, label: string): (count: number, name?: string, tone?: AgentRailBadgeTone) => void {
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
		const dot = tone === 'dot';
		badge.textContent = dot ? '' : railBadgeText(count);
		badge.classList.toggle('hidden', count <= 0 && !dot);
		badge.classList.toggle('needs-you', tone === 'needs-you');
		badge.classList.toggle('dot', dot);
		button.setAttribute('aria-label', (count > 0 || dot) && name ? name : label);
	};
}

/**
 * Counts what is new behind a sidebar icon and clears it once the user opens that place. Chats
 * follow the unread state the list already keeps; Pull Requests and Automations remember what was
 * there when their page was last opened (in storage, so it holds across reloads).
 */
export function attachRailBadge(button: HTMLButtonElement, kind: AgentRailBadge, label: string, instantiationService: IInstantiationService, store: DisposableStore): void {
	watchRailCount(getWindow(button), kind, label, instantiationService, store, createRailBadge(button, label));
}

/** The same count without a badge of its own (the icon column's "..."): `onCount` gets it now and on every change. */
export function watchRailCount(targetWindow: Window & typeof globalThis, kind: AgentRailBadge, label: string, instantiationService: IInstantiationService, store: DisposableStore, onCount: (count: number, name?: string, tone?: AgentRailBadgeTone) => void): void {
	const count: IRailCount | undefined = instantiationService.invokeFunction(accessor => {
		const storage = accessor.get(IStorageService);
		const commands = accessor.get(ICommandService);
		switch (kind) {
			case 'inbox': {
				const inbox = accessor.getIfExists(IAgentInboxService);
				if (!inbox) {
					return undefined;
				}
				// Only what needs the user is counted; what finished unread is a dot.
				return {
					read: () => inbox.model.needsYou.length,
					name: (n: number) => n === 0 ? localize('voltAgent.rail.inboxFinished', "{0}, finished chats to read", label)
						: n === 1 ? localize('voltAgent.rail.inboxNeedsYouOne', "{0}, 1 needs you", label) : localize('voltAgent.rail.inboxNeedsYou', "{0}, {1} need you", label, n),
					tone: () => inboxBadgeTone(inbox.model.needsYou.length, inbox.model.done),
					events: [inbox.onDidChange],
				};
			}
			case 'library': {
				const channels = accessor.getIfExists(IVoltChannelsService);
				if (!channels) {
					return undefined;
				}
				// People who wrote from a chat app and wait to be let in. The Inbox holds chats only.
				let waiting: number | undefined;
				const read = store.add(new Emitter<void>());
				const refresh = () => channels.getState().then(state => {
					waiting = pendingPeople(state).length;
					if (!store.isDisposed) {
						read.fire();
					}
				}, () => undefined);
				store.add(channels.onDidChange(() => void refresh()));
				return {
					read: () => {
						if (waiting === undefined) {
							waiting = 0;
							void refresh();
						}
						return waiting;
					},
					name: (n: number) => n === 1 ? localize('voltAgent.rail.libraryWaitingOne', "{0}, 1 person waits to use Volt from a chat app", label) : localize('voltAgent.rail.libraryWaiting', "{0}, {1} people wait to use Volt from a chat app", label, n),
					tone: () => waiting ? 'dot' : undefined,
					events: [read.event],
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
	const sync = () => {
		const n = count.read();
		const tone = count.tone?.();
		const shows = n > 0 || tone === 'dot';
		onCount(n, shows ? count.name(n) : undefined, shows ? tone : undefined);
	};
	const scheduler = store.add(new RunOnceScheduler(sync, SETTLE_MS));
	for (const event of count.events) {
		store.add(event(() => scheduler.schedule()));
	}
	store.add(seenEmitter.event(seen => seen === kind && sync()));
	// The first count waits for an idle moment: reading every chat is not startup work.
	store.add(runWhenWindowIdle(targetWindow, sync));
}
