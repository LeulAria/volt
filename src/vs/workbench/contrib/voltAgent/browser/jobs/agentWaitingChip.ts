/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTerminals.css';
import '../media/agentWaitingChip.css';
import { $, addDisposableListener, append, EventHelper, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createThinkingDots, IAgentComposerTerminalRuns } from '../composer/agentComposerChips.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IAgentWatchedTasksService } from '../terminals/agentWatchedTasks.js';
import { IVoltMenuHandle, IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { IAgentJobWaitsService } from './agentJobWaits.js';
import { IAgentTimersService } from './agentTimers.js';
import { agentWaitStatus, agentWaitStopLabel, agentWaitSummary, collectAgentWaits, IAgentWait } from './agentWaitingModel.js';

interface IWaitPick {
	readonly key: string;
	readonly action: 'open' | 'stop';
}

function waitKey(wait: IAgentWait): string {
	return `${wait.kind}:${wait.id}`;
}

function waitIcon(wait: IAgentWait): ThemeIcon {
	switch (wait.kind) {
		case 'job': return Codicon.sync;
		case 'task': return Codicon.terminal;
		case 'pullRequest': return Codicon.gitPullRequest;
		case 'timer': return Codicon.watch;
	}
}

/**
 * "Waiting" in the composer's chip row (agentComposerChips.ts), first in the row: what the chat
 * still waits on once its agent's turn has ended, so an idle chat with a CI run, a deploy or a
 * timer behind it never looks like nothing is happening. The row's dot loader, the wait's title,
 * then its own progress ("3/16 jobs", "40%") or how long it has run, and a × that stops the wait.
 * Several waits show the first and "+2"; a click lists them all, each with its own stop.
 *
 * It keeps no state of its own: every draw reads the services that own the waits (watched jobs
 * and background commands, watched tasks, watched pull requests, timers). Hidden while the agent
 * works and while nothing waits. The clock moves in place, so the loader never restarts.
 */
export class AgentWaitingChip extends Disposable implements IAgentComposerTerminalRuns {

	/** The chip itself; the chip row places it. */
	readonly element: HTMLElement;
	private readonly _onDidChange = this._register(new Emitter<void>());
	/** It showed, hid or changed width: the chip row lays itself out again. */
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private chatId: string | undefined;
	private waits: readonly IAgentWait[] = [];
	/** The drawn waits, their titles and marks: a change redraws, anything else updates the text in place. */
	private shape = '';
	private readonly renderStore = this._register(new DisposableStore());
	private main: HTMLElement | undefined;
	private status: HTMLElement | undefined;
	private clock: number | undefined;
	private menu: IVoltMenuHandle | undefined;

	constructor(
		@IAgentJobWaitsService private readonly jobs: IAgentJobWaitsService,
		@IAgentTimersService private readonly timers: IAgentTimersService,
		@IAgentWatchedTasksService private readonly watchedTasks: IAgentWatchedTasksService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.element = $('.volt-agent-composer-chip.terminal-runs.volt-browser-dock-chip.volt-agent-wait-chip.hidden');
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', localize('voltAgent.waiting.group', "Background work the chat waits on"));
		const mine = (chatId: string) => {
			if (chatId === this.chatId) {
				this.render();
			}
		};
		this._register(jobs.onDidChange(mine));
		this._register(timers.onDidChange(mine));
		this._register(watchedTasks.onDidChange(mine));
		this._register(pullRequests.onDidChange(chatIds => {
			if (this.chatId && chatIds.includes(this.chatId)) {
				this.render();
			}
		}));
		// A turn starting or ending: the chip is for the idle chat only.
		this._register(orchestrator.onDidChange(change => {
			if (this.chatId && change.threads.includes(this.chatId)) {
				this.render();
			}
		}));
		this._register(toDisposable(() => {
			this.stopClock();
			this.menu?.dispose();
		}));
	}

	get visible(): boolean {
		return !this.element.classList.contains('hidden');
	}

	setChat(chatId: string | undefined): void {
		if (chatId === this.chatId) {
			return;
		}
		this.chatId = chatId;
		this.menu?.dispose();
		this.menu = undefined;
		this.render();
	}

	/** The chat's waits now, from the services that own them. None while its agent works: its turn shows what it does. */
	private read(): IAgentWait[] {
		const chatId = this.chatId;
		if (!chatId || this.orchestrator.getThread(chatId)?.active) {
			return [];
		}
		return collectAgentWaits({
			jobs: this.jobs.visible(chatId),
			tasks: this.watchedTasks.list(chatId),
			pullRequests: this.pullRequests.links(chatId),
			timers: this.timers.visible(chatId),
		});
	}

	private render(): void {
		this.waits = this.read();
		const shape = this.waits.map(wait => `${waitKey(wait)}:${wait.title}:${wait.firing ? 1 : 0}`).join('|');
		if (shape === this.shape) {
			this.tick();
			return;
		}
		this.shape = shape;
		this.draw();
		// An open list follows: a wait that ended leaves it.
		this.menu?.refresh();
		this._onDidChange.fire();
	}

	private draw(): void {
		this.renderStore.clear();
		this.element.replaceChildren();
		this.main = undefined;
		this.status = undefined;
		const first = this.waits[0];
		this.element.classList.toggle('hidden', !first);
		if (!first) {
			this.stopClock();
			return;
		}
		const more = this.waits.length - 1;
		const chip = this.element;
		const main = append(chip, $('button.volt-agent-terminal-runs-main')) as HTMLButtonElement;
		main.type = 'button';
		main.setAttribute('aria-haspopup', 'menu');
		const mark = append(main, $('span.volt-agent-terminal-status.running.volt-agent-wait-chip-mark'));
		mark.setAttribute('aria-hidden', 'true');
		// A timer counting down is a clock; everything else is work going on.
		mark.appendChild(first.kind === 'timer' && !first.firing ? renderIcon(Codicon.watch) : createThinkingDots());
		append(main, $('span.volt-agent-composer-chip-label.volt-agent-terminal-runs-label')).textContent = first.title;
		this.status = append(main, $('span.volt-agent-terminal-runs-detail'));
		if (more > 0) {
			append(main, $('span.volt-agent-wait-chip-more')).textContent = localize('voltAgent.waiting.more', "+{0}", more);
		}
		this.main = main;
		this.renderStore.add(addDisposableListener(main, 'click', e => {
			EventHelper.stop(e, true);
			this.openMenu();
		}));
		if (!more) {
			// One wait: its stop is on the chip. Several are stopped one by one, from the list.
			const stop = append(chip, $('button.volt-agent-terminal-runs-close')) as HTMLButtonElement;
			stop.type = 'button';
			const label = agentWaitStopLabel(first);
			stop.setAttribute('aria-label', label);
			setAgentTooltip(stop, label);
			stop.appendChild(renderIcon(Codicon.close));
			this.renderStore.add(addDisposableListener(stop, 'click', e => {
				EventHelper.stop(e, true);
				this.stop(first);
			}));
		}
		this.tick();
		this.startClock();
	}

	/** The first wait's progress or clock, and the chip's words for a screen reader. */
	private tick(): void {
		const first = this.waits[0];
		if (!first || !this.status || !this.main) {
			return;
		}
		const now = Date.now();
		const status = agentWaitStatus(first, now);
		if (this.status.textContent !== status) {
			this.status.textContent = status;
		}
		this.main.setAttribute('aria-label', agentWaitSummary(this.waits, now));
	}

	private openMenu(): void {
		const items = (): IVoltMenuItem<IWaitPick>[] => {
			const now = Date.now();
			return this.waits.map((wait): IVoltMenuItem<IWaitPick> => ({
				id: waitKey(wait),
				label: wait.title,
				detail: agentWaitStatus(wait, now) || undefined,
				icon: waitIcon(wait),
				// A row with nothing to open stays put under the pointer: its × is what acts.
				keepOpen: !wait.openable,
				action: { icon: Codicon.close, tooltip: agentWaitStopLabel(wait), data: { key: waitKey(wait), action: 'stop' } },
				data: { key: waitKey(wait), action: 'open' },
			}));
		};
		const sections = (): IVoltMenuSection<IWaitPick>[] => [{ id: 'waits', title: localize('voltAgent.waiting.menuTitle', "Waiting on"), items: items() }];
		this.menu = showVoltMenu<IWaitPick>(this.contextViewService, {
			anchor: this.element,
			// The chip sits right above the composer: the list opens upward, over the transcript.
			position: 'above',
			align: 'left',
			width: 360,
			ariaLabel: localize('voltAgent.waiting.menuAria', "Background work the chat waits on"),
			className: 'volt-agent-terminal-menu',
			sections,
			onPick: item => this.act(item.data),
			onHide: () => this.menu = undefined,
		});
	}

	private act(pick: IWaitPick): void {
		const wait = this.waits.find(candidate => waitKey(candidate) === pick.key);
		if (!wait) {
			return;
		}
		if (pick.action === 'stop') {
			this.stop(wait);
		} else if (wait.openable) {
			if (wait.kind === 'job') {
				this.jobs.reveal(wait.id);
			} else if (wait.kind === 'task') {
				this.watchedTasks.reveal(wait.id);
			}
		}
	}

	/** Each wait ends in the service that owns it; the chip redraws from that service's own change. */
	private stop(wait: IAgentWait): void {
		switch (wait.kind) {
			case 'job':
				this.jobs.stop(wait.id);
				return;
			case 'task':
				void this.watchedTasks.stop(wait.id);
				return;
			case 'pullRequest':
				if (this.chatId) {
					this.pullRequests.unwatch(this.chatId, wait.id);
				}
				return;
			case 'timer':
				this.timers.cancel(wait.id);
				return;
		}
	}

	private startClock(): void {
		if (this.clock !== undefined) {
			return;
		}
		// Also catches what no service announces: a pull request's checks moving on between reads.
		this.clock = getWindow(this.element).setInterval(() => this.render(), 1000);
	}

	private stopClock(): void {
		if (this.clock !== undefined) {
			getWindow(this.element).clearInterval(this.clock);
			this.clock = undefined;
		}
	}
}
