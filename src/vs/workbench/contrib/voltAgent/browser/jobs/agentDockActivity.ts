/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentDockActivity.css';
import '../media/agentJobWaits.css';
import { $, addDisposableListener, append, EventHelper, getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { toAction } from '../../../../../base/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IAutomation, IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { IAgentProgress, isProgressDone, progressStepState, AgentProgressStepState } from '../../../../services/voltRuntime/common/jobs/agentProgress.js';
import { formatTimerCountdown } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { formatJobClock } from '../../../../services/voltRuntime/common/jobs/jobWatch.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { formatElapsed } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { OPEN_AUTOMATIONS_COMMAND_ID } from '../automations/automationCommands.js';
import { DockGroup } from '../chrome/agentDockSections.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';

import { IAgentJobWait, IAgentJobWaitsService } from './agentJobWaits.js';
import { IAgentProgressService } from './agentProgress.js';
import { IAgentTimer, IAgentTimersService } from './agentTimers.js';

const ROW_HEIGHT = 26;
/** The stage the agent is on, when it carries a note or a bar under its name. */
const CURRENT_ROW_HEIGHT = 44;
/** More rows than this scroll inside their group. */
const ROWS_VISIBLE = 8;

//#region Progress rows

interface IStepRow {
	readonly index: number;
	readonly label: string;
	readonly state: AgentProgressStepState;
	readonly first: boolean;
	readonly last: boolean;
	/** The current stage only: what happens inside it, how far it is, when it began, and whether the agent works now. */
	readonly note?: string;
	readonly percent?: number;
	readonly since?: number;
	readonly live?: boolean;
	/** A stage the agent has left: how long it took, in ms. */
	readonly took?: number;
}

function stepRows(progress: IAgentProgress, live: boolean): IStepRow[] {
	return progress.steps.map((label, index): IStepRow => {
		const state = progressStepState(progress, index);
		return {
			index, label, state, first: index === 0, last: index === progress.steps.length - 1,
			...(state === 'current' ? { note: progress.note, percent: progress.percent, since: progress.stepAt, live } : {}),
			...(state === 'done' && typeof progress.took?.[index] === 'number' ? { took: progress.took[index]! } : {}),
		};
	});
}

function isTallStep(row: IStepRow): boolean {
	return row.state === 'current' && (!!row.note || row.percent !== undefined);
}

interface IStepTemplate {
	readonly row: HTMLElement;
	readonly mark: HTMLElement;
	readonly label: HTMLElement;
	readonly clock: HTMLElement;
	readonly note: HTMLElement;
	readonly fill: HTMLElement;
	element: IStepRow | undefined;
}

class StepDelegate implements IListVirtualDelegate<IStepRow> {
	getHeight(row: IStepRow): number {
		return isTallStep(row) ? CURRENT_ROW_HEIGHT : ROW_HEIGHT;
	}
	getTemplateId(): string {
		return StepRenderer.TEMPLATE_ID;
	}
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let doneMarkIds = 0;

/**
 * A finished stage: a solid disc in the passed colour with the check cut out of it, so the check is
 * whatever sits behind (the see-through window included), crisp at any zoom. A codicon check in a
 * tinted well read thick and muddy.
 */
function createDoneMark(doc: Document): SVGSVGElement {
	const id = `volt-step-done-${++doneMarkIds}`;
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.classList.add('volt-agent-dock-step-done');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('aria-hidden', 'true');
	const mask = doc.createElementNS(SVG_NS, 'mask');
	mask.setAttribute('id', id);
	const all = doc.createElementNS(SVG_NS, 'rect');
	all.setAttribute('width', '16');
	all.setAttribute('height', '16');
	all.setAttribute('fill', 'white');
	const tick = doc.createElementNS(SVG_NS, 'path');
	tick.setAttribute('d', 'M4.9 8.3 7 10.4l4.1-4.6');
	tick.setAttribute('fill', 'none');
	tick.setAttribute('stroke', 'black');
	tick.setAttribute('stroke-width', '1.6');
	tick.setAttribute('stroke-linecap', 'round');
	tick.setAttribute('stroke-linejoin', 'round');
	mask.append(all, tick);
	const disc = doc.createElementNS(SVG_NS, 'circle');
	disc.setAttribute('cx', '8');
	disc.setAttribute('cy', '8');
	disc.setAttribute('r', '7');
	disc.setAttribute('fill', 'currentColor');
	disc.setAttribute('mask', `url(#${id})`);
	svg.append(mask, disc);
	return svg;
}

/** A stage: its mark on the line that runs down the list (a check, a live dot, a ring), then its name. */
class StepRenderer implements IListRenderer<IStepRow, IStepTemplate> {
	static readonly TEMPLATE_ID = 'voltAgentDockStep';
	readonly templateId = StepRenderer.TEMPLATE_ID;
	private readonly templates = new Set<IStepTemplate>();

	renderTemplate(container: HTMLElement): IStepTemplate {
		// Its own element: the list owns the row's class and position.
		const row = append(container, $('.volt-agent-dock-step'));
		const mark = append(row, $('span.volt-agent-dock-step-mark'));
		const body = append(row, $('.volt-agent-dock-step-body'));
		const head = append(body, $('.volt-agent-dock-step-head'));
		const label = append(head, $('span.volt-agent-dock-step-label'));
		const clock = append(head, $('span.volt-agent-dock-step-clock'));
		const detail = append(body, $('.volt-agent-dock-step-detail'));
		const note = append(detail, $('span.volt-agent-dock-step-note'));
		const bar = append(detail, $('span.volt-agent-dock-step-bar'));
		const fill = append(bar, $('i'));
		const template: IStepTemplate = { row, mark, label, clock, note, fill, element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(row: IStepRow, _index: number, template: IStepTemplate): void {
		template.element = row;
		// The current stage of a chat whose agent is not working: stopped there, not in progress.
		const stopped = row.state === 'current' && !row.live;
		template.row.className = `volt-agent-dock-step ${row.state}${row.first ? ' first' : ''}${row.last ? ' last' : ''}${isTallStep(row) ? ' tall' : ''}${row.live ? ' live' : ''}${stopped ? ' stopped' : ''}${row.percent !== undefined ? ' has-percent' : ''}`;
		template.mark.replaceChildren(row.state === 'done' ? createDoneMark(template.mark.ownerDocument) : $('i'));
		template.label.textContent = row.label;
		template.note.textContent = row.note ?? '';
		template.fill.style.transform = `scaleX(${row.percent ?? 0})`;
		this.tickOne(template, Date.now());
	}

	disposeElement(_row: IStepRow, _index: number, template: IStepTemplate): void {
		template.element = undefined;
	}

	disposeTemplate(template: IStepTemplate): void {
		this.templates.delete(template);
	}

	/** The current stage's clock, while its agent works. */
	tick(now: number): void {
		for (const template of this.templates) {
			this.tickOne(template, now);
		}
	}

	private tickOne(template: IStepTemplate, now: number): void {
		const row = template.element;
		template.clock.textContent = row?.state === 'current' && row.live && row.since !== undefined
			? formatElapsed(now - row.since)
			: row?.state === 'done' && row.took !== undefined ? formatElapsed(row.took) : '';
	}
}

//#endregion

//#region Background rows

type BackgroundRow =
	| { readonly kind: 'timer'; readonly id: string; readonly timer: IAgentTimer }
	| { readonly kind: 'job'; readonly id: string; readonly job: IAgentJobWait }
	| { readonly kind: 'automation'; readonly id: string; readonly automation: IAutomation };

interface IBackgroundTemplate {
	readonly row: HTMLElement;
	readonly mark: HTMLElement;
	readonly title: HTMLElement;
	readonly when: HTMLElement;
	readonly stop: HTMLElement;
	readonly fill: HTMLElement;
	readonly store: DisposableStore;
	element: BackgroundRow | undefined;
}

class BackgroundDelegate implements IListVirtualDelegate<BackgroundRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return BackgroundRenderer.TEMPLATE_ID;
	}
}

function nextAutomationRun(automation: IAutomation, now: number): number | undefined {
	const next = Math.min(...Object.values(automation.nextRuns).filter(at => at > now));
	return Number.isFinite(next) ? next : undefined;
}

function backgroundTitle(row: BackgroundRow): string {
	switch (row.kind) {
		case 'timer': return row.timer.title;
		case 'job': return row.job.title;
		case 'automation': return row.automation.name;
	}
}

/** What the row says on its right: a countdown, a running clock, a percent, or when it runs next. */
function backgroundWhen(row: BackgroundRow, now: number): string {
	switch (row.kind) {
		case 'timer':
			return row.timer.state === 'running' ? localize('voltAgent.dockActivity.timerRunning', "running") : formatTimerCountdown(row.timer.nextAt - now);
		case 'job':
			return row.job.progress !== undefined ? `${Math.round(row.job.progress * 100)}%` : formatJobClock(now - row.job.startedAt);
		case 'automation': {
			const next = nextAutomationRun(row.automation, now);
			return next === undefined ? '' : fromNow(next, true);
		}
	}
}

function backgroundTip(row: BackgroundRow): string {
	switch (row.kind) {
		case 'timer': {
			const schedule = row.timer.schedule.charAt(0).toUpperCase() + row.timer.schedule.slice(1);
			const what = row.timer.command
				? localize('voltAgent.dockActivity.timerTipCommand', "Volt runs `{0}`{1}.", row.timer.command, row.timer.wakes ? localize('voltAgent.dockActivity.timerTipWake', " and calls the agent back with the result") : '')
				: localize('voltAgent.dockActivity.timerTipNote', "Volt calls the agent back in this chat.");
			return [localize('voltAgent.dockActivity.timerTip', "Timer set by the agent. {0}. {1}", schedule, what), row.timer.line ? localize('voltAgent.dockActivity.lastLine', "Last: {0}", row.timer.line) : ''].filter(Boolean).join('\n');
		}
		case 'job':
			return [
				row.job.source === 'watch'
					? localize('voltAgent.dockActivity.jobTipWatch', "A job running in the background. Volt checks it and tells the agent when it ends.")
					: localize('voltAgent.dockActivity.jobTipTask', "A command the agent left running in the background."),
				row.job.line ?? '',
			].filter(Boolean).join('\n');
		case 'automation':
			return localize('voltAgent.dockActivity.automationTip', "An automation that runs in this chat.");
	}
}

class BackgroundRenderer implements IListRenderer<BackgroundRow, IBackgroundTemplate> {
	static readonly TEMPLATE_ID = 'voltAgentDockBackground';
	readonly templateId = BackgroundRenderer.TEMPLATE_ID;
	private readonly templates = new Set<IBackgroundTemplate>();

	constructor(private readonly onStop: (row: BackgroundRow) => void) { }

	renderTemplate(container: HTMLElement): IBackgroundTemplate {
		// Its own element: the list owns the row's class and position. Classed on the list's row,
		// these rows lost `monaco-list-row` and sat at twice their spacing.
		const row = append(container, $('.volt-agent-dock-bg-row'));
		const mark = append(row, $('span.volt-agent-dock-bg-mark'));
		const title = append(row, $('span.volt-agent-dock-bg-title'));
		const when = append(row, $('span.volt-agent-dock-bg-when'));
		// A span, not a button: the row is the list's. Shown on hover in place of the clock.
		const stop = append(row, $('span.volt-agent-dock-bg-stop'));
		stop.setAttribute('role', 'button');
		stop.appendChild(renderIcon(Codicon.close));
		const fill = append(append(row, $('span.volt-agent-dock-bg-bar')), $('i'));
		const template: IBackgroundTemplate = { row, mark, title, when, stop, fill, store: new DisposableStore(), element: undefined };
		this.templates.add(template);
		return template;
	}

	renderElement(row: BackgroundRow, _index: number, template: IBackgroundTemplate): void {
		template.store.clear();
		template.element = row;
		// Only what still runs breathes: a job whose watch ended is never drawn as working.
		const working = (row.kind === 'job' && row.job.state === 'running') || (row.kind === 'timer' && row.timer.state === 'running');
		template.row.className = `volt-agent-dock-bg-row ${row.kind}${working ? ' working' : ''}${row.kind !== 'automation' ? ' stoppable' : ''}${row.kind === 'automation' && !row.automation.enabled ? ' off' : ''}`;
		if (working) {
			// Three dots that breathe, as on the chat's waiting row.
			const dots = $('span.volt-agent-job-dots.volt-agent-dock-bg-dots');
			dots.append($('i'), $('i'), $('i'));
			template.mark.replaceChildren(dots);
		} else {
			template.mark.replaceChildren(renderIcon(row.kind === 'timer' ? Codicon.watch : Codicon.history));
		}
		template.title.textContent = backgroundTitle(row);
		setAgentTooltip(template.row, backgroundTip(row));
		if (row.kind !== 'automation') {
			const label = row.kind === 'timer'
				? localize('voltAgent.dockActivity.cancelTimer', "Cancel timer")
				: localize('voltAgent.dockActivity.stopWaiting', "Stop waiting (the job keeps running)");
			template.stop.setAttribute('aria-label', label);
			// The list opens a row on pointer events: the button keeps them to itself.
			for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
				template.store.add(addDisposableListener(template.stop, type, e => EventHelper.stop(e, true)));
			}
			template.store.add(addDisposableListener(template.stop, 'click', e => {
				EventHelper.stop(e, true);
				this.onStop(row);
			}));
		}
		this.tickOne(template, Date.now());
	}

	disposeElement(_row: BackgroundRow, _index: number, template: IBackgroundTemplate): void {
		template.store.clear();
		template.element = undefined;
	}

	disposeTemplate(template: IBackgroundTemplate): void {
		template.store.dispose();
		this.templates.delete(template);
	}

	tick(now: number): void {
		for (const template of this.templates) {
			this.tickOne(template, now);
		}
	}

	private tickOne(template: IBackgroundTemplate, now: number): void {
		const row = template.element;
		if (!row) {
			return;
		}
		template.when.textContent = row.kind === 'automation' && !row.automation.enabled ? localize('voltAgent.dockActivity.automationOff', "Off") : backgroundWhen(row, now);
		// A timer's bar fills over its wait; a job's shows how far it said it is.
		let fraction: number | undefined;
		if (row.kind === 'timer') {
			fraction = row.timer.state === 'running' ? 1 : Math.min(1, Math.max(0, (now - row.timer.waitFrom) / Math.max(1, row.timer.nextAt - row.timer.waitFrom)));
		} else if (row.kind === 'job') {
			fraction = row.job.progress;
		}
		template.row.classList.toggle('has-bar', fraction !== undefined);
		template.fill.style.transform = `scaleX(${fraction ?? 0})`;
	}
}

//#endregion

/** What the section holds now, for the collapsed toolbar's button. */
export interface IDockActivitySummary {
	/** A progress list that is not finished. */
	readonly progress: boolean;
	/** Timers, jobs and automations listed. */
	readonly background: number;
}

/**
 * The top of the chat's side toolbar while something is going on. "Progress": the stages the agent
 * named for its work (the `progress` tool), the one it is on marked live with its clock. "Background":
 * what runs without the agent, so an idle chat never looks like nothing is happening: timers it set
 * (a countdown to the next fire), jobs it waits on (a running clock, or how far along), and the
 * automations that run in this chat (when each runs next). Hidden while there is neither.
 */
export class AgentDockActivity extends Disposable {

	readonly section: HTMLElement;
	private readonly progressGroup: DockGroup;
	private readonly stepHost: HTMLElement;
	private readonly stepList: WorkbenchList<IStepRow>;
	private readonly stepRenderer = new StepRenderer();
	private readonly backgroundGroup: DockGroup;
	private readonly backgroundHost: HTMLElement;
	private readonly backgroundList: WorkbenchList<BackgroundRow>;
	private readonly backgroundRenderer: BackgroundRenderer;
	private readonly automations: IAutomationService | undefined;
	private sessionId: string | undefined;
	private shown = true;
	private clock: number | undefined;
	private readonly relayout = this._register(new MutableDisposable());
	private summary: IDockActivitySummary = { progress: false, background: 0 };

	private readonly _onDidChangeSummary = this._register(new Emitter<IDockActivitySummary>());
	readonly onDidChangeSummary: Event<IDockActivitySummary> = this._onDidChangeSummary.event;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentProgressService private readonly progress: IAgentProgressService,
		@IAgentTimersService private readonly timers: IAgentTimersService,
		@IAgentJobWaitsService private readonly jobs: IAgentJobWaitsService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService contextMenuService: IContextMenuService,
	) {
		super();
		this.automations = instantiationService.invokeFunction(accessor => accessor.getIfExists(IAutomationService));
		this.section = $('.volt-agent-dock-section.volt-agent-dock-activity.hidden');
		this.section.setAttribute('role', 'region');
		this.section.setAttribute('aria-label', localize('voltAgent.dockActivity.region', "Progress and background work"));

		// Progress: the stages, right under the header. Hide This Progress is on their context menu.
		const progressPart = append(this.section, $('.volt-agent-dock-activity-part.progress'));
		this.progressGroup = this._register(new DockGroup(progressPart, localize('voltAgent.dockActivity.progress', "Progress")));
		this.stepHost = append(this.progressGroup.body, $('.volt-agent-dock-step-list'));
		this.stepList = this._register(instantiationService.createInstance(WorkbenchList<IStepRow>, 'voltAgentDockSteps', this.stepHost, new StepDelegate(), [this.stepRenderer], {
			identityProvider: { getId: (row: IStepRow) => String(row.index) },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltAgent.dockActivity.progress', "Progress"),
				getAriaLabel: (row: IStepRow) => {
					const state = row.state === 'done' ? localize('voltAgent.dockActivity.stepDone', "done") : row.state === 'current' ? localize('voltAgent.dockActivity.stepCurrent', "in progress") : localize('voltAgent.dockActivity.stepPending', "not started");
					return `${row.label}, ${state}`;
				},
			},
		}));

		this._register(this.stepList.onContextMenu(e => {
			e.browserEvent.preventDefault();
			e.browserEvent.stopPropagation();
			contextMenuService.showContextMenu({
				getAnchor: () => e.anchor,
				getActions: () => [toAction({
					id: 'volt.dockActivity.hideProgress',
					label: localize('voltAgent.dockActivity.dismissProgress', "Hide This Progress"),
					run: () => this.sessionId && this.progress.clear(this.sessionId),
				})],
			});
		}));

		const backgroundPart = append(this.section, $('.volt-agent-dock-activity-part.background'));
		this.backgroundGroup = this._register(new DockGroup(backgroundPart, localize('voltAgent.dockActivity.background', "Background")));
		this.backgroundHost = append(this.backgroundGroup.body, $('.volt-agent-dock-bg-list'));
		this.backgroundRenderer = new BackgroundRenderer(row => this.stop(row));
		this.backgroundList = this._register(instantiationService.createInstance(WorkbenchList<BackgroundRow>, 'voltAgentDockBackground', this.backgroundHost, new BackgroundDelegate(), [this.backgroundRenderer], {
			identityProvider: { getId: (row: BackgroundRow) => `${row.kind}:${row.id}` },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltAgent.dockActivity.background', "Background"),
				getAriaLabel: (row: BackgroundRow) => `${backgroundTitle(row)}, ${backgroundWhen(row, Date.now())}`,
			},
		}));
		this._register(this.backgroundList.onDidOpen(e => e.element && this.open(e.element)));

		const mine = (chatId: string) => {
			if (chatId === this.sessionId) {
				this.render();
			}
		};
		this._register(progress.onDidChange(mine));
		this._register(timers.onDidChange(mine));
		this._register(jobs.onDidChange(mine));
		// A turn starting or ending: the current stage's dot and clock follow.
		this._register(orchestrator.onDidChange(change => {
			if (this.sessionId && change.threads.includes(this.sessionId)) {
				this.render();
			}
		}));
		if (this.automations) {
			this._register(this.automations.onDidChange(() => this.render()));
			void this.automations.whenReady.then(() => this.render());
		}
		this._register(toDisposable(() => this.stopClock()));
	}

	setSession(sessionId: string | undefined): void {
		if (sessionId === this.sessionId) {
			return;
		}
		this.sessionId = sessionId;
		this.render();
	}

	/** Unticked in the tune menu: nothing is read or redrawn. */
	setShown(shown: boolean): void {
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		this.render();
	}

	private backgroundRows(chatId: string): BackgroundRow[] {
		const now = Date.now();
		const automations = (this.automations?.list() ?? [])
			.filter(automation => automation.threadId === chatId && (!automation.enabled || nextAutomationRun(automation, now) !== undefined));
		return [
			...this.jobs.running(chatId).map((job): BackgroundRow => ({ kind: 'job', id: job.id, job })),
			...this.timers.list(chatId).map((timer): BackgroundRow => ({ kind: 'timer', id: timer.id, timer })),
			...automations.map((automation): BackgroundRow => ({ kind: 'automation', id: automation.id, automation })),
		];
	}

	private render(): void {
		const chatId = this.shown ? this.sessionId : undefined;
		const progress = chatId ? this.progress.get(chatId) : undefined;
		const background = chatId ? this.backgroundRows(chatId) : [];
		const live = !!chatId && !!this.orchestrator.getThread(chatId)?.active;

		const progressPart = this.progressGroup.body.parentElement!;
		progressPart.classList.toggle('hidden', !progress);
		// A new chat shows no toolbar until its first prompt, except while work it waits on reports
		// progress (a cloud machine starting for it): then the toolbar shows that.
		progressPart.closest('.volt-agent-quick-open-actions')?.classList.toggle('has-progress', !!progress);
		if (progress) {
			// A stopped list (unfinished, no turn running) shows on its current row: a grey dot, no band.
			const steps = stepRows(progress, live);
			// Only the rows it has, up to ROWS_VISIBLE of them; more scroll inside (the current one revealed).
			const height = Math.min(
				steps.reduce((sum, row) => sum + (isTallStep(row) ? CURRENT_ROW_HEIGHT : ROW_HEIGHT), 0),
				ROWS_VISIBLE * ROW_HEIGHT + (steps.some(isTallStep) ? CURRENT_ROW_HEIGHT - ROW_HEIGHT : 0),
			);
			this.stepList.splice(0, this.stepList.length, steps);
			this.stepHost.style.height = `${height}px`;
			this.stepList.layout(height);
			const current = steps.findIndex(row => row.state === 'current');
			if (current >= 0) {
				this.stepList.reveal(current);
			}
		} else {
			this.stepList.splice(0, this.stepList.length, []);
			this.stepHost.style.height = '0px';
		}

		const backgroundPart = this.backgroundGroup.body.parentElement!;
		backgroundPart.classList.toggle('hidden', !background.length);
		this.backgroundGroup.setCount(background.length || undefined);
		const backgroundHeight = Math.min(background.length, ROWS_VISIBLE) * ROW_HEIGHT;
		this.backgroundList.splice(0, this.backgroundList.length, background);
		this.backgroundHost.style.height = `${backgroundHeight}px`;
		this.backgroundList.layout(backgroundHeight);

		const wasHidden = this.section.classList.contains('hidden');
		this.section.classList.toggle('hidden', !progress && !background.length);
		if (wasHidden && (progress || background.length)) {
			// Laid out while display:none, the lists drew no rows: lay them out again once on screen.
			const relayout = () => {
				this.stepList.layout(parseFloat(this.stepHost.style.height) || 0);
				this.backgroundList.layout(parseFloat(this.backgroundHost.style.height) || 0);
			};
			this.relayout.value = scheduleAtNextAnimationFrame(getWindow(this.section), relayout);
		}
		const ticking = (!!progress && live && !isProgressDone(progress)) || background.length > 0;
		if (ticking) {
			this.startClock();
		} else {
			this.stopClock();
		}
		const summary: IDockActivitySummary = { progress: !!progress && !isProgressDone(progress), background: background.length };
		if (summary.progress !== this.summary.progress || summary.background !== this.summary.background) {
			this.summary = summary;
			this._onDidChangeSummary.fire(summary);
		}
	}

	private open(row: BackgroundRow): void {
		if (row.kind === 'automation') {
			void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, row.automation.id);
		} else if (row.kind === 'job' && row.job.source === 'agent-task') {
			this.jobs.reveal(row.job.id);
		}
	}

	private stop(row: BackgroundRow): void {
		if (row.kind === 'timer') {
			this.timers.cancel(row.timer.id);
		} else if (row.kind === 'job') {
			this.jobs.stop(row.job.id);
		}
	}

	private startClock(): void {
		if (this.clock !== undefined) {
			return;
		}
		this.clock = getWindow(this.section).setInterval(() => {
			const now = Date.now();
			this.stepRenderer.tick(now);
			this.backgroundRenderer.tick(now);
		}, 1000);
	}

	private stopClock(): void {
		if (this.clock !== undefined) {
			getWindow(this.section).clearInterval(this.clock);
			this.clock = undefined;
		}
	}
}
