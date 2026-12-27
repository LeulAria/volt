/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentStandingOrders.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { IntervalTimer } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IStandingOrderRow, shortSpan, standingOrderRows } from '../../../../services/voltRuntime/common/audit/standingOrders.js';
import { IAutomationService, isActiveRun } from '../../../../services/voltRuntime/common/automations/automations.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from './automationCommands.js';

const ROW_HEIGHT = 28;
/** More than this many scroll inside the strip. */
const ROWS_VISIBLE = 12;
/** "next in 4m" moves by the minute; under a minute it counts seconds in steps of this. */
const CLOCK_MS = 10_000;

interface IRowHandlers {
	toggle(row: IStandingOrderRow): void;
	runNow(row: IStandingOrderRow): void;
	stop(row: IStandingOrderRow): void;
}

interface IOrderTemplate {
	readonly row: HTMLElement;
	readonly name: HTMLElement;
	readonly schedule: HTMLElement;
	readonly target: HTMLElement;
	readonly next: HTMLElement;
	readonly last: HTMLElement;
	readonly runs: HTMLElement;
	readonly toggle: HTMLButtonElement;
	readonly toggleIcon: HTMLElement;
	readonly store: DisposableStore;
	/** The order the template shows now: what its buttons act on. */
	readonly shown: { row?: IStandingOrderRow };
}

class OrderDelegate implements IListVirtualDelegate<IStandingOrderRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return OrderRenderer.TEMPLATE_ID;
	}
}

function nextLabel(row: IStandingOrderRow, now: number): string {
	if (!row.enabled) {
		return localize('voltAgent.standingOrders.paused', "Paused");
	}
	if (row.nextRunAt === undefined) {
		return '';
	}
	return row.nextRunAt <= now
		? localize('voltAgent.standingOrders.dueNow', "due now")
		: localize('voltAgent.standingOrders.nextIn', "next in {0}", shortSpan(row.nextRunAt - now));
}

function lastLabel(row: IStandingOrderRow, now: number): string {
	const last = row.lastRun;
	if (!last) {
		return localize('voltAgent.standingOrders.noRuns', "not run yet");
	}
	if (isActiveRun(last)) {
		return localize('voltAgent.standingOrders.running', "running");
	}
	const ago = shortSpan(Math.max(0, now - last.at));
	switch (last.status) {
		case 'failed': return localize('voltAgent.standingOrders.failed', "failed {0} ago", ago);
		case 'cancelled': return localize('voltAgent.standingOrders.stopped', "stopped {0} ago", ago);
		default: return localize('voltAgent.standingOrders.ok', "ok {0} ago", ago);
	}
}

function lastTooltip(row: IStandingOrderRow): string | undefined {
	const last = row.lastRun;
	if (!last) {
		return undefined;
	}
	const when = new Date(last.at).toLocaleString();
	return last.status === 'failed'
		? localize('voltAgent.standingOrders.failedTip', "Failed {0}: {1}", when, last.error ?? localize('voltAgent.standingOrders.noReason', "no reason recorded"))
		: localize('voltAgent.standingOrders.lastTip', "Last run {0}", when);
}

function targetLabel(row: IStandingOrderRow): string {
	switch (row.target) {
		case 'elsewhere': return row.targetTitle
			? localize('voltAgent.standingOrders.inChat', "in {0}", row.targetTitle)
			: localize('voltAgent.standingOrders.inOther', "in another chat");
		case 'new': return localize('voltAgent.standingOrders.inNew', "new chat each run");
		default: return '';
	}
}

function ariaLabel(row: IStandingOrderRow, now: number): string {
	return [row.name, row.schedule, targetLabel(row), nextLabel(row, now), lastLabel(row, now)].filter(Boolean).join(', ');
}

class OrderRenderer implements IListRenderer<IStandingOrderRow, IOrderTemplate> {
	static readonly TEMPLATE_ID = 'voltAgentStandingOrder';
	readonly templateId = OrderRenderer.TEMPLATE_ID;

	constructor(private readonly handlers: IRowHandlers) { }

	renderTemplate(container: HTMLElement): IOrderTemplate {
		container.classList.add('volt-agent-standing-order');
		const store = new DisposableStore();
		const icon = append(container, $('span.volt-agent-standing-order-icon'));
		icon.appendChild(renderIcon(Codicon.history));
		const name = append(container, $('span.volt-agent-standing-order-name'));
		const schedule = append(container, $('span.volt-agent-standing-order-schedule'));
		const target = append(container, $('span.volt-agent-standing-order-target'));
		append(container, $('span.volt-agent-standing-order-space'));
		const next = append(container, $('span.volt-agent-standing-order-next'));
		const last = append(container, $('span.volt-agent-standing-order-last'));
		const runs = append(container, $('span.volt-agent-standing-order-runs'));
		const actions = append(container, $('span.volt-agent-standing-order-actions'));
		// A click on an action is not a click on the row: the list would open the automation too.
		for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'] as const) {
			store.add(addDisposableListener(actions, type, e => e.stopPropagation()));
		}
		const shown: { row?: IStandingOrderRow } = {};
		const button = (icon: ThemeIcon | undefined, label: string | undefined, run: (row: IStandingOrderRow) => void) => {
			const element = append(actions, $('button.volt-agent-standing-order-action')) as HTMLButtonElement;
			element.type = 'button';
			element.tabIndex = -1;
			const iconHost = append(element, $('span.volt-agent-standing-order-action-icon'));
			if (icon) {
				iconHost.appendChild(renderIcon(icon));
			}
			if (label) {
				element.setAttribute('aria-label', label);
				setAgentTooltip(element, label);
			}
			store.add(addDisposableListener(element, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				if (shown.row) {
					run(shown.row);
				}
			}));
			return { element, iconHost };
		};
		const toggle = button(undefined, undefined, row => this.handlers.toggle(row));
		button(Codicon.play, localize('voltAgent.standingOrders.runNow', "Run Now"), row => this.handlers.runNow(row));
		button(Codicon.debugStop, localize('voltAgent.standingOrders.stop', "Stop"), row => this.handlers.stop(row));
		return { row: container, name, schedule, target, next, last, runs, toggle: toggle.element, toggleIcon: toggle.iconHost, store, shown };
	}

	renderElement(row: IStandingOrderRow, _index: number, template: IOrderTemplate): void {
		const now = Date.now();
		template.shown.row = row;
		template.row.classList.toggle('paused', !row.enabled);
		template.name.textContent = row.name;
		template.schedule.textContent = row.schedule;
		template.target.textContent = targetLabel(row);
		template.next.textContent = nextLabel(row, now);
		const last = row.lastRun;
		template.last.textContent = lastLabel(row, now);
		template.last.classList.toggle('failed', last?.status === 'failed');
		template.last.classList.toggle('running', !!last && isActiveRun(last));
		setAgentTooltip(template.last, lastTooltip(row));
		template.runs.textContent = row.runCount === 1
			? localize('voltAgent.standingOrders.oneRun', "1 run")
			: localize('voltAgent.standingOrders.runs', "{0} runs", row.runCount);
		const toggleLabel = row.enabled ? localize('voltAgent.standingOrders.pause', "Pause") : localize('voltAgent.standingOrders.resume', "Resume");
		template.toggle.setAttribute('aria-label', toggleLabel);
		setAgentTooltip(template.toggle, toggleLabel);
		template.toggleIcon.replaceChildren(renderIcon(row.enabled ? Codicon.debugPause : Codicon.debugContinue));
	}

	disposeTemplate(template: IOrderTemplate): void {
		template.store.dispose();
	}
}

/**
 * The standing orders of a chat (automations whose runs go into it, or that its agent made), at
 * the end of the thread: name, schedule, when the next run is, how the last one went, and Pause,
 * Run Now and Stop. Kept just before the jobs the agent waits on (which keep themselves last),
 * else as the thread's last child, and only there while it has rows. Opening a row opens the
 * automation on the Automations page.
 */
export class AgentStandingOrderRows extends Disposable {

	readonly element: HTMLElement;
	private readonly count: HTMLElement;
	private readonly host: HTMLElement;
	private readonly list: WorkbenchList<IStandingOrderRow>;
	private readonly automations: IAutomationService | undefined;
	private readonly clock = this._register(new IntervalTimer());
	private clockRuns = false;
	private chatId: string | undefined;
	private rows: IStandingOrderRow[] = [];

	constructor(
		/** The shown chat's transcript (each chat has its own; parked chats keep theirs hidden). */
		private readonly threadInner: () => HTMLElement,
		/** Another chat's transcript is shown (`AgentThreadView.onDidChangeContent`). */
		onDidChangeThread: Event<HTMLElement>,
		/** The strip appeared, went or changed height: the thread re-measures (and keeps to its end). */
		private readonly onDidResize: () => void,
		/** The element that keeps itself last in the thread (the job waits); this strip sits just before it. */
		private readonly lastElement: () => HTMLElement | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
	) {
		super();
		this.automations = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAutomationService));
		this.element = $('section.volt-agent-standing-orders');
		const title = localize('voltAgent.standingOrders', "Standing orders");
		this.element.setAttribute('aria-label', title);
		const head = append(this.element, $('.volt-agent-standing-orders-head'));
		append(head, $('span.volt-agent-standing-orders-title')).textContent = title;
		this.count = append(head, $('span.volt-agent-standing-orders-count'));
		this.host = append(this.element, $('.volt-agent-standing-orders-list'));
		const handlers: IRowHandlers = {
			toggle: row => void this.automations?.setEnabled(row.id, !row.enabled),
			runNow: row => void this.automations?.runNow(row.id),
			stop: row => void this.stop(row),
		};
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IStandingOrderRow>, 'voltAgentStandingOrders', this.host, new OrderDelegate(), [new OrderRenderer(handlers)], {
			identityProvider: { getId: (row: IStandingOrderRow) => row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => title,
				getAriaLabel: (row: IStandingOrderRow) => ariaLabel(row, Date.now()),
			},
		}));
		this._register(this.list.onDidOpen(e => {
			if (e.element) {
				void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, e.element.id);
			}
		}));
		const observer = new MutationObserver(() => this.keepPlaced());
		observer.observe(threadInner(), { childList: true });
		this._register(onDidChangeThread(thread => {
			observer.disconnect();
			observer.observe(thread, { childList: true });
			this.keepPlaced();
		}));
		this._register(toDisposable(() => {
			observer.disconnect();
			this.element.remove();
		}));
		if (this.automations) {
			this._register(this.automations.onDidChange(() => this.render()));
			void this.automations.whenReady.then(() => this.render());
		}
	}

	setChat(chatId: string | undefined): void {
		if (chatId === this.chatId) {
			return;
		}
		this.chatId = chatId;
		this.render();
	}

	/** Redraws and parks of the transcript move or drop it: back to its place, if it has rows. */
	private keepPlaced(): void {
		if (!this.rows.length) {
			if (this.element.parentElement) {
				this.element.remove();
			}
			return;
		}
		const last = this.lastElement();
		if (last && last !== this.element && last.parentElement === this.threadInner()) {
			if (this.element.parentElement !== this.threadInner() || this.element.nextElementSibling !== last) {
				this.threadInner().insertBefore(this.element, last);
				this.onDidResize();
			}
		} else if (this.threadInner().lastElementChild !== this.element) {
			this.threadInner().appendChild(this.element);
			this.onDidResize();
		}
	}

	private render(): void {
		if (this._store.isDisposed) {
			return;
		}
		const before = this.rows.length;
		this.rows = this.automations && this.chatId ? standingOrderRows(this.automations.list(), this.chatId, Date.now(), chatId => this.history.get(chatId)?.title) : [];
		const height = Math.min(this.rows.length, ROWS_VISIBLE) * ROW_HEIGHT;
		this.count.textContent = this.rows.length ? String(this.rows.length) : '';
		this.host.style.height = `${height}px`;
		this.keepPlaced();
		this.list.layout(height);
		this.list.splice(0, this.list.length, this.rows);
		this.setClock(this.rows.some(row => row.enabled && row.nextRunAt !== undefined || !!row.lastRun));
		if (this.rows.length !== before) {
			this.onDidResize();
		}
	}

	/** Ticks only while a row shows a time that moves. */
	private setClock(on: boolean): void {
		if (on === this.clockRuns) {
			return;
		}
		this.clockRuns = on;
		if (on) {
			this.clock.cancelAndSet(() => this.list.rerender(), CLOCK_MS, getWindow(this.element));
		} else {
			this.clock.cancel();
		}
	}

	private async stop(row: IStandingOrderRow): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			type: 'warning',
			message: localize('voltAgent.standingOrders.stopTitle', "Stop \"{0}\"?", row.name),
			detail: localize('voltAgent.standingOrders.stopDetail', "It will not run again and is removed from Automations. Chats its runs wrote in stay. To keep it for later, pause it instead."),
			primaryButton: localize('voltAgent.standingOrders.stopConfirm', "Stop"),
		});
		if (confirmed) {
			await this.automations?.delete(row.id);
		}
	}
}
