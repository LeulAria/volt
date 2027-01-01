/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentJobWaits.css';
import { $, addDisposableListener, append, getWindow, reset } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { fromNow } from '../../../../../base/common/date.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { formatJobClock, formatJobDuration } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { formatTimerCountdown, timerRunLabel } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { IAgentJobWait, IAgentJobWaitsService } from './agentJobWaits.js';
import { IAgentTimer, IAgentTimersService } from './agentTimers.js';

/** A row: a job the chat waits on, or a timer the agent set for itself. */
type WaitView = IAgentJobWait | IAgentTimer;

function isTimer(view: WaitView): view is IAgentTimer {
	return view.source === 'timer';
}

interface IRowParts {
	readonly root: HTMLElement;
	readonly title: HTMLElement;
	readonly percent: HTMLElement;
	readonly clock: HTMLElement;
	readonly line: HTMLElement;
	readonly fill: HTMLElement;
	view: WaitView;
}

/**
 * What a chat waits on, under the agent's last reply while it is idle. A job: three breathing dots,
 * its name, the latest line it printed, a running clock, and a progress bar once it says how far
 * along it is. A timer the agent set: a clock, what it is for, when it repeats, a countdown to its
 * next fire, and a bar that fills up to it. Kept as the thread's last child (the transcript is redrawn and parked around
 * it), and only there while it has rows. Updates land in place, so the dots never restart.
 */
export class AgentJobWaitRows extends Disposable {

	readonly element: HTMLElement;
	private chatId: string | undefined;
	private rows = new Map<string, IRowParts>();
	/** Ids and states of the drawn rows: a change in them redraws, anything else updates in place. */
	private shape = '';
	private readonly rowStore = this._register(new DisposableStore());
	private clock: number | undefined;

	constructor(
		/** The shown chat's transcript (each chat has its own; parked chats keep theirs hidden). */
		private readonly threadInner: () => HTMLElement,
		/** Another chat's transcript is shown (`AgentThreadView.onDidChangeContent`). */
		onDidChangeThread: Event<HTMLElement>,
		/** The rows appeared, went or changed height: the thread re-measures (and keeps to its end). */
		private readonly onDidResize: () => void,
		@IAgentJobWaitsService private readonly service: IAgentJobWaitsService,
		@IAgentTimersService private readonly timers: IAgentTimersService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super();
		this.element = $('section.volt-agent-job-waits');
		this.element.setAttribute('aria-label', localize('voltAgent.jobWaits', "Jobs the agent is waiting on"));
		const observer = new MutationObserver(() => this.keepLast());
		observer.observe(threadInner(), { childList: true });
		this._register(onDidChangeThread(thread => {
			observer.disconnect();
			observer.observe(thread, { childList: true });
			this.keepLast();
		}));
		this._register(toDisposable(() => {
			observer.disconnect();
			this.stopClock();
			this.element.remove();
		}));
		this._register(service.onDidChange(chatId => {
			if (chatId === this.chatId) {
				this.render();
			}
		}));
		this._register(timers.onDidChange(chatId => {
			if (chatId === this.chatId) {
				this.render();
			}
		}));
	}

	setChat(chatId: string | undefined): void {
		if (chatId === this.chatId) {
			return;
		}
		this.chatId = chatId;
		this.shape = '';
		this.render();
	}

	/** Redraws and parks of the transcript move or drop it: back to the end, if it has rows. */
	private keepLast(): void {
		if (!this.rows.size) {
			if (this.element.parentElement) {
				this.element.remove();
			}
			return;
		}
		if (this.threadInner().lastElementChild !== this.element) {
			this.threadInner().appendChild(this.element);
			this.onDidResize();
		}
	}

	private render(): void {
		const views: WaitView[] = this.chatId ? [...this.service.visible(this.chatId), ...this.timers.visible(this.chatId)] : [];
		const shape = views.map(view => `${view.id}:${view.state}:${isTimer(view) || view.progress !== undefined}`).join('|');
		if (shape === this.shape) {
			for (const view of views) {
				const parts = this.rows.get(view.id);
				if (parts) {
					parts.view = view;
					this.update(parts);
				}
			}
			return;
		}
		this.shape = shape;
		this.rowStore.clear();
		this.rows = new Map(views.map(view => [view.id, this.renderRow(view)]));
		reset(this.element, ...[...this.rows.values()].map(parts => parts.root));
		this.keepLast();
		if (views.some(view => view.state === 'running' || view.state === 'waiting')) {
			this.startClock();
		} else {
			this.stopClock();
		}
		this.onDidResize();
	}

	private renderRow(view: WaitView): IRowParts {
		const running = view.state === 'running';
		const root = $(`.volt-agent-job-wait.${view.state}${isTimer(view) ? '.timer' : ''}`);
		const main = append(root, $('.volt-agent-job-wait-main'));
		const mark = append(main, $('span.volt-agent-job-wait-mark'));
		if (isTimer(view) && !running) {
			// Counting down: a clock whose hand turns once a minute; its command running shows the dots.
			mark.classList.add('clock');
			mark.appendChild(renderIcon(Codicon.watch));
		} else if (running) {
			const dots = append(mark, $('span.volt-agent-job-dots'));
			dots.setAttribute('aria-hidden', 'true');
			for (let index = 0; index < 3; index++) {
				append(dots, $('i'));
			}
		} else if (!isTimer(view)) {
			mark.appendChild(renderIcon(endIcon(view)));
		}
		const body = append(main, $('.volt-agent-job-wait-body'));
		const head = append(body, $('.volt-agent-job-wait-head'));
		const title = append(head, $('span.volt-agent-job-wait-title'));
		const percent = append(head, $('span.volt-agent-job-wait-percent'));
		const clock = append(head, $('span.volt-agent-job-wait-clock'));
		const line = append(body, $('.volt-agent-job-wait-line'));
		const actions = append(main, $('.volt-agent-job-wait-actions'));
		if (isTimer(view)) {
			// No hover text: a click opens the timer's details at the top, as Quick Open does.
			main.classList.add('clickable');
			main.setAttribute('role', 'button');
			main.tabIndex = 0;
			main.setAttribute('aria-label', localize('voltAgent.timer.openAria', "{0}: show details", view.title));
			const open = () => this.showTimerDetails(view.id);
			this.rowStore.add(addDisposableListener(main, 'click', e => {
				if (!(e.target as HTMLElement).closest('.volt-agent-job-wait-action')) {
					open();
				}
			}));
			this.rowStore.add(addDisposableListener(main, 'keydown', e => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					open();
				}
			}));
		} else {
			setAgentTooltip(main, rowTooltip(view));
		}
		if (view.source === 'agent-task') {
			this.action(actions, Codicon.output, localize('voltAgent.jobWait.output', "Show output"), () => this.service.reveal(view.id));
			// The whole card opens its live output too, not only the small button.
			main.classList.add('clickable');
			this.rowStore.add(addDisposableListener(main, 'click', e => {
				if (!(e.target as HTMLElement).closest('.volt-agent-job-wait-action')) {
					this.service.reveal(view.id);
				}
			}));
		}
		if (isTimer(view)) {
			this.action(actions, Codicon.close, localize('voltAgent.timer.cancel', "Cancel timer (it never fires again)"), () => this.timers.cancel(view.id));
		} else {
			this.action(actions, Codicon.close, running ? localize('voltAgent.jobWait.stop', "Stop waiting (the job keeps running, and the agent is not told when it ends)") : localize('voltAgent.jobWait.dismiss', "Dismiss"), () => this.service.stop(view.id));
		}
		const bar = append(root, $('.volt-agent-job-wait-bar'));
		const fill = append(bar, $('.volt-agent-job-wait-fill'));
		const parts: IRowParts = { root, title, percent, clock, line, fill, view };
		this.update(parts);
		return parts;
	}

	/**
	 * A timer's details in a quick pick at the top of the window: when it fires (counting down while
	 * open), how often, what happens then, the full command and its last result; then Copy Command and
	 * Cancel Timer.
	 */
	private showTimerDetails(timerId: string): void {
		const find = () => this.chatId ? this.timers.list(this.chatId).find(timer => timer.id === timerId) : undefined;
		const first = find();
		if (!first) {
			return;
		}
		type Item = IQuickPickItem & { readonly run?: () => void };
		const store = new DisposableStore();
		const pick = store.add(this.quickInputService.createQuickPick<Item>({ useSeparators: true }));
		pick.title = first.title;
		pick.placeholder = localize('voltAgent.timer.detailsPlaceholder', "Timer the agent set for this chat");
		pick.matchOnDescription = true;
		pick.matchOnDetail = true;
		pick.sortByLabel = false;
		const icon = (codicon: ThemeIcon) => ThemeIcon.asClassName(codicon);
		const build = () => {
			const timer = find();
			if (!timer) {
				pick.hide();
				return;
			}
			const now = Date.now();
			const running = timer.state === 'running';
			const at = new Date(timer.nextAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
			const items: (Item | IQuickPickSeparator)[] = [
				{ type: 'separator', label: localize('voltAgent.timer.sectionTimer', "Timer") },
				{
					label: localize('voltAgent.timer.fires', "Fires"),
					description: running ? localize('voltAgent.timer.firesNow', "Running now") : localize('voltAgent.timer.firesIn', "in {0} · at {1}", formatTimerCountdown(timer.nextAt - now), at),
					iconClass: icon(Codicon.watch),
				},
				{
					label: localize('voltAgent.timer.repeats', "Repeats"),
					description: [timer.schedule.charAt(0).toUpperCase() + timer.schedule.slice(1), timer.maxFires !== undefined ? localize('voltAgent.timer.firedOf', "fired {0} of {1}", timer.fired, timer.maxFires) : localize('voltAgent.timer.firedTimes', "fired {0} times", timer.fired)].join(' · '),
					iconClass: icon(Codicon.sync),
				},
				{
					label: localize('voltAgent.timer.set', "Set"),
					description: fromNow(timer.setAt, true, true),
					iconClass: icon(Codicon.history),
				},
				{
					label: localize('voltAgent.timer.onFire', "When it fires"),
					description: timer.wakes
						? (timer.command ? localize('voltAgent.timer.onFireWakeCommand', "Runs the command, then calls the agent back with its output") : localize('voltAgent.timer.onFireWake', "Calls the agent back in this chat"))
						: localize('voltAgent.timer.onFireQuiet', "Runs the command and shows the result here; the agent isn't called"),
					iconClass: icon(timer.wakes ? Codicon.bell : Codicon.bellSlash),
				},
			];
			if (timer.command) {
				items.push({ type: 'separator', label: localize('voltAgent.timer.sectionCommand', "Command") }, { label: timer.command, iconClass: icon(Codicon.terminal) });
			}
			if (timer.line) {
				items.push({ type: 'separator', label: localize('voltAgent.timer.sectionLast', "Last result") }, { label: timer.line, iconClass: icon(Codicon.output) });
			}
			if (timer.message) {
				items.push({ type: 'separator', label: localize('voltAgent.timer.sectionNote', "Note for the agent") }, { label: timer.message, iconClass: icon(Codicon.note) });
			}
			items.push({ type: 'separator', label: localize('voltAgent.timer.sectionActions', "Actions") });
			if (timer.command) {
				const command = timer.command;
				items.push({ label: localize('voltAgent.timer.copyCommand', "Copy Command"), iconClass: icon(Codicon.copy), run: () => void this.clipboardService.writeText(command) });
			}
			items.push({ label: localize('voltAgent.timer.cancelAction', "Cancel Timer"), description: localize('voltAgent.timer.cancelHint', "It never fires again"), iconClass: icon(Codicon.close), run: () => this.timers.cancel(timer.id) });
			const active = pick.activeItems[0]?.label;
			pick.items = items;
			const keep = items.find((item): item is Item => item.type !== 'separator' && item.label === active);
			if (keep) {
				pick.activeItems = [keep];
			}
		};
		build();
		store.add(pick.onDidAccept(() => {
			const run = pick.selectedItems[0]?.run;
			if (run) {
				pick.hide();
				run();
			}
		}));
		store.add(this.timers.onDidChange(chatId => chatId === this.chatId && build()));
		const ticker = getWindow(this.element).setInterval(build, 1000);
		store.add(toDisposable(() => getWindow(this.element).clearInterval(ticker)));
		store.add(pick.onDidHide(() => store.dispose()));
		pick.show();
	}

	private action(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => void): void {
		const button = append(parent, $('button.volt-agent-job-wait-action')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		button.appendChild(renderIcon(icon));
		this.rowStore.add(addDisposableListener(button, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			run();
		}));
	}

	private update(parts: IRowParts): void {
		const view = parts.view;
		if (isTimer(view)) {
			parts.title.textContent = view.title;
			parts.line.textContent = timerLine(view);
			parts.line.classList.remove('placeholder');
			parts.root.classList.add('has-progress');
			parts.percent.textContent = view.fired || (view.maxFires !== undefined && view.maxFires > 1) ? timerRunLabel(view.fired + 1, view.maxFires).replace(/^fired$/, '') : '';
			this.updateClock(parts, Date.now());
			return;
		}
		parts.title.textContent = rowTitle(view);
		// Ended: a failed job says why, a finished one keeps the last line it printed.
		const line = rowLine(view);
		parts.line.textContent = line ?? rowFallbackLine(view);
		parts.line.classList.toggle('placeholder', !line);
		const progress = view.progress;
		parts.root.classList.toggle('has-progress', progress !== undefined);
		parts.percent.textContent = progress !== undefined && view.state === 'running' ? `${Math.round(progress * 100)}%` : '';
		parts.fill.style.transform = `scaleX(${progress ?? 0})`;
		this.updateClock(parts, Date.now());
	}

	private updateClock(parts: IRowParts, now: number): void {
		const view = parts.view;
		if (isTimer(view)) {
			// Counts down to the fire; the bar fills over the wait.
			const span = Math.max(1, view.nextAt - view.waitFrom);
			parts.clock.textContent = view.state === 'running' ? localize('voltAgent.timer.running', "running") : formatTimerCountdown(view.nextAt - now);
			parts.fill.style.transform = `scaleX(${view.state === 'running' ? 1 : Math.min(1, Math.max(0, (now - view.waitFrom) / span))})`;
			return;
		}
		parts.clock.textContent = view.state === 'running' ? formatJobClock(now - view.startedAt) : formatJobDuration((view.endedAt ?? now) - view.startedAt);
	}

	private startClock(): void {
		if (this.clock !== undefined) {
			return;
		}
		this.clock = getWindow(this.element).setInterval(() => {
			const now = Date.now();
			for (const parts of this.rows.values()) {
				if (parts.view.state === 'running' || parts.view.state === 'waiting') {
					this.updateClock(parts, now);
				}
			}
		}, 1000);
	}

	private stopClock(): void {
		if (this.clock !== undefined) {
			getWindow(this.element).clearInterval(this.clock);
			this.clock = undefined;
		}
	}
}

/** "Every 1h · last: ok · 12 passing" / "Once, in 5m · runs npm test": when it fires and what it last did. */
function timerLine(view: IAgentTimer): string {
	const when = view.schedule.charAt(0).toUpperCase() + view.schedule.slice(1);
	if (view.line) {
		return localize('voltAgent.timer.lineLast', "{0} \u00b7 last: {1}", when, view.line);
	}
	if (view.command) {
		return localize('voltAgent.timer.lineCommand', "{0} \u00b7 runs {1}", when, view.command);
	}
	return view.message ? localize('voltAgent.timer.lineNote', "{0} \u00b7 {1}", when, view.message) : when;
}

/** How an ended job reads at a glance: a check, an error, or a muted mark where Volt stopped watching. Never the dots. */
function endIcon(view: IAgentJobWait): ThemeIcon {
	switch (view.state) {
		case 'done': return Codicon.check;
		case 'failed': return Codicon.error;
		case 'timedOut': return Codicon.watch;
		default: return Codicon.circleSlash;
	}
}

/** The row's second line: why it failed or its check stopped working, else the last line it printed. */
function rowLine(view: IAgentJobWait): string | undefined {
	return (view.state === 'failed' || view.state === 'broken' ? view.reason : undefined) ?? view.line;
}

function rowTitle(view: IAgentJobWait): string {
	switch (view.state) {
		case 'done': return localize('voltAgent.jobWait.done', "{0} finished", view.title);
		case 'failed': return localize('voltAgent.jobWait.failed', "{0} failed", view.title);
		case 'timedOut': return localize('voltAgent.jobWait.timedOut', "{0} is still running; stopped waiting", view.title);
		case 'broken': return localize('voltAgent.jobWait.broken', "Stopped watching {0}: its check did not work", view.title);
		default: return view.title;
	}
}

function rowFallbackLine(view: IAgentJobWait): string {
	if (view.state !== 'running') {
		return '';
	}
	if (view.source === 'agent-task') {
		return localize('voltAgent.jobWait.background', "Running in the background");
	}
	return localize('voltAgent.jobWait.checking', "Checking every {0}s", Math.round((view.everyMs ?? 5000) / 1000));
}

function rowTooltip(view: IAgentJobWait): string {
	if (view.source === 'agent-task') {
		return localize('voltAgent.jobWait.taskTip', "A command the agent left running. Volt tells the agent when it ends, so it can give you the result.");
	}
	return view.check
		? localize('voltAgent.jobWait.watchTip', "Volt runs `{0}` every {1}s and tells the agent when the job ends.", view.check, Math.round((view.everyMs ?? 5000) / 1000))
		: localize('voltAgent.jobWait.pidTip', "Volt checks the job's process every {0}s and tells the agent when it ends.", Math.round((view.everyMs ?? 5000) / 1000));
}
