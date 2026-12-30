/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { FleetProcessKind, IFleetProcess, isFleetProcessLive } from '../../../../services/voltRuntime/common/audit/fleetProcesses.js';
import { formatTimerCountdown } from '../../../../services/voltRuntime/common/jobs/agentTimers.js';
import { formatElapsed } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { appendFleetActions, FleetLineTone, IFleetPanelAction } from './agentFleetRows.js';
import { appendFleetMeter, appendFleetProp, appendFleetSection } from './fleetKit.js';

export function processKindLabel(kind: FleetProcessKind): string {
	switch (kind) {
		case 'terminal': return localize('voltFleet.kind.terminal', "Terminal");
		case 'command': return localize('voltFleet.kind.command', "Background command");
		case 'watch': return localize('voltFleet.kind.watch', "Watched job");
		case 'task': return localize('voltFleet.kind.task', "Watched task");
		case 'timer': return localize('voltFleet.kind.timer', "Timer");
	}
}

export function processStateLabel(process: IFleetProcess): string {
	switch (process.state) {
		case 'starting': return localize('voltFleet.process.starting', "Starting");
		case 'running': return localize('voltFleet.process.running', "Running");
		case 'ready': return localize('voltFleet.process.ready', "Ready");
		case 'attention': return localize('voltFleet.process.attention', "Needs input");
		case 'fixing': return localize('voltFleet.process.fixing', "Agent is fixing it");
		case 'stopping': return localize('voltFleet.process.stopping', "Stopping");
		case 'scheduled': return localize('voltFleet.process.scheduled', "Scheduled");
		case 'done': return localize('voltFleet.process.done', "Finished");
		case 'stopped': return localize('voltFleet.process.stopped', "Stopped");
		case 'failed': return process.exitCode !== undefined && process.exitCode !== 0
			? localize('voltFleet.process.failedCode', "Failed, exit {0}", process.exitCode)
			: localize('voltFleet.process.failed', "Failed");
	}
}

export function processIcon(process: IFleetProcess): ThemeIcon {
	switch (process.state) {
		case 'starting':
		case 'running':
		case 'fixing':
		case 'stopping':
			return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'ready': return Codicon.broadcast;
		case 'attention': return Codicon.bell;
		case 'scheduled': return Codicon.watch;
		case 'done': return Codicon.passFilled;
		case 'failed': return Codicon.error;
		case 'stopped': return Codicon.circleSlash;
	}
}

export function processTone(process: IFleetProcess): FleetLineTone {
	switch (process.state) {
		case 'starting':
		case 'running':
		case 'fixing':
			return 'active';
		case 'ready':
		case 'done':
			return 'good';
		case 'attention': return 'warn';
		case 'failed': return 'bad';
		case 'stopping':
		case 'scheduled':
		case 'stopped':
			return 'muted';
	}
}

/** "localhost:5173" of a URL. */
export function urlLabel(url: string): string {
	try {
		return URI.parse(url).authority || url;
	} catch {
		return url;
	}
}

/** What a row says on its right: a countdown, a running clock, or when it ended. */
export function processClock(process: IFleetProcess, now: number): string {
	if (process.state === 'scheduled' && process.nextAt !== undefined) {
		return localize('voltFleet.process.in', "in {0}", formatTimerCountdown(process.nextAt - now));
	}
	if (isFleetProcessLive(process.state)) {
		return formatElapsed(now - process.startedAt);
	}
	return process.endedAt ? fromNow(process.endedAt, true) : '';
}

export function processStopLabel(process: IFleetProcess): string {
	switch (process.kind) {
		case 'timer': return localize('voltFleet.cancelTimer', "Cancel Timer");
		case 'watch': return localize('voltFleet.stopWatchingShort', "Stop Watching");
		default: return localize('voltFleet.stop', "Stop");
	}
}

export interface IProcessRow {
	readonly process: IFleetProcess;
	/** Its chat's title. */
	readonly chat: string;
	readonly canStop: boolean;
	readonly canRestart: boolean;
	readonly canReveal: boolean;
}

export interface IProcessActions {
	stop(process: IFleetProcess): void;
	restart(process: IFleetProcess): void;
	reveal(process: IFleetProcess): void;
	dismiss(process: IFleetProcess): void;
	fix(process: IFleetProcess): void;
	openChat(process: IFleetProcess): void;
	openUrl(url: string): void;
	copy(text: string): void;
	/** The end of what it printed, as last read. */
	tail(id: string): string | undefined;
}

/**
 * The details of the background process picked on the Agents tab: a column on the page's right
 * with what can be done with it, its facts, its command and the end of its output.
 */
export class ProcessDetailPanel extends Disposable {
	readonly el: HTMLElement;
	private readonly mark: HTMLElement;
	private readonly name: HTMLElement;
	private readonly state: HTMLElement;
	private readonly buttons: HTMLElement;
	private readonly facts: HTMLElement;
	private readonly output: HTMLElement;
	private readonly store = this._register(new DisposableStore());
	private row: IProcessRow | undefined;
	private shown: string | undefined;
	/** The "Running for" value, which ticks. */
	private elapsed: HTMLElement | undefined;

	constructor(parent: HTMLElement, private readonly actions: IProcessActions, private readonly close: () => void, private readonly contextViewService: IContextViewService) {
		super();
		this.el = append(parent, $('.volt-fleet-detail.volt-fleet-process-detail'));
		this.el.setAttribute('role', 'complementary');
		this.el.setAttribute('aria-label', localize('voltFleet.processDetails', "Background process details"));
		const head = append(this.el, $('.volt-fleet-detail-head'));
		this.mark = append(head, $('span.volt-fleet-line-glyph'));
		this.name = append(head, $('span.name'));
		this.state = append(head, $('span.state'));
		const closeButton = append(head, $('button.volt-customize-icon-button')) as HTMLButtonElement;
		closeButton.type = 'button';
		closeButton.setAttribute('aria-label', localize('voltFleet.closeDetails', "Close Details"));
		closeButton.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(closeButton, EventType.CLICK, () => this.close()));
		this.buttons = append(this.el, $('.volt-fleet-detail-actions'));
		const body = append(this.el, $('.volt-fleet-detail-body'));
		this.facts = append(body, $('div'));
		appendFleetSection(body, localize('voltFleet.output', "Output"));
		this.output = append(body, $('pre.volt-fleet-output'));
		this.output.tabIndex = 0;
		this._register(addDisposableListener(this.el, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.close();
			}
		}));
	}

	get processId(): string | undefined {
		return this.row?.process.id;
	}

	/** Shows a process, or hides the panel. Returns whether the panel opened or closed (the page lays out again). */
	show(row: IProcessRow | undefined): boolean {
		const was = this.el.classList.contains('shown');
		this.row = row;
		this.el.classList.toggle('shown', !!row);
		if (!row) {
			this.shown = undefined;
			this.elapsed = undefined;
			this.store.clear();
			return was;
		}
		const signature = JSON.stringify(row);
		if (signature !== this.shown) {
			this.shown = signature;
			this.paint(row);
		}
		return !was;
	}

	private paint(row: IProcessRow): void {
		const { process } = row;
		const live = isFleetProcessLive(process.state);
		const now = Date.now();
		this.store.clear();
		this.elapsed = undefined;
		this.mark.className = `volt-fleet-line-glyph ${processTone(process)}`;
		clearNode(this.mark);
		this.mark.appendChild(renderIcon(processIcon(process)));
		this.name.textContent = process.title;
		setAgentTooltip(this.name, process.title);
		this.state.textContent = processStateLabel(process);
		this.paintActions(row, live);

		clearNode(this.facts);
		const fact = (icon: ThemeIcon, label: string, value: string | undefined, run?: () => void): HTMLElement | undefined => {
			if (!value) {
				return undefined;
			}
			const el = append(appendFleetProp(this.facts, icon, label), $(run ? 'button.volt-fleet-detail-link' : 'span.volt-fleet-detail-text'));
			el.textContent = value;
			setAgentTooltip(el, value);
			if (run) {
				(el as HTMLButtonElement).type = 'button';
				this.store.add(addDisposableListener(el, EventType.CLICK, run));
			}
			return el;
		};
		fact(Codicon.commentDiscussion, localize('voltFleet.fact.chat', "Chat"), row.chat, () => this.actions.openChat(process));
		fact(Codicon.terminal, localize('voltFleet.fact.kind', "Kind"), processKindLabel(process.kind));
		if (live) {
			this.elapsed = fact(Codicon.clock, localize('voltFleet.fact.running', "Running for"), formatElapsed(now - process.startedAt));
			setAgentTooltip(this.elapsed!, undefined);
		} else {
			fact(Codicon.clock, localize('voltFleet.fact.ran', "Ran for"), formatElapsed((process.endedAt ?? now) - process.startedAt));
		}
		fact(Codicon.play, localize('voltFleet.fact.started', "Started"), new Date(process.startedAt).toLocaleTimeString());
		if (process.endedAt && !live) {
			fact(Codicon.check, localize('voltFleet.fact.ended', "Ended"), new Date(process.endedAt).toLocaleTimeString());
		}
		if (process.exitCode !== undefined && !live) {
			fact(Codicon.symbolNumeric, localize('voltFleet.fact.exit', "Exit code"), String(process.exitCode));
		}
		if (process.attempt !== undefined && process.maxAttempts !== undefined) {
			fact(Codicon.debugRestart, localize('voltFleet.fact.attempt', "Attempt"), localize('voltFleet.fact.attemptOf', "{0} of {1}", process.attempt, process.maxAttempts));
		}
		fact(Codicon.calendar, localize('voltFleet.fact.schedule', "Schedule"), process.schedule);
		for (const url of live ? process.urls.slice(0, 2) : []) {
			fact(Codicon.globe, localize('voltFleet.fact.address', "Address"), urlLabel(url), () => this.actions.openUrl(url));
		}
		fact(Codicon.folder, localize('voltFleet.fact.folder', "Folder"), process.cwd);
		fact(Codicon.info, localize('voltFleet.fact.note', "Status"), process.note ?? (process.state === 'failed' ? process.error : undefined));
		if (process.progress !== undefined && live) {
			appendFleetMeter(this.facts, Codicon.graph, localize('voltFleet.fact.progress', "Progress"), process.progress, `${Math.round(process.progress * 100)}%`);
		}
		const command = process.command;
		if (command) {
			const section = appendFleetSection(this.facts, process.kind === 'watch' ? localize('voltFleet.fact.check', "Check") : localize('voltFleet.fact.command', "Command"));
			const copy = append(section, $('button.volt-customize-icon-button.volt-fleet-detail-copy')) as HTMLButtonElement;
			copy.type = 'button';
			copy.setAttribute('aria-label', localize('voltFleet.copyCommand', "Copy Command"));
			copy.appendChild(renderIcon(Codicon.copy));
			this.store.add(addDisposableListener(copy, EventType.CLICK, () => this.actions.copy(command)));
			const text = append(this.facts, $('pre.volt-fleet-command'));
			text.tabIndex = 0;
			text.textContent = command;
		}
		this.setOutput(this.actions.tail(process.id));
	}

	private paintActions(row: IProcessRow, live: boolean): void {
		const { process } = row;
		const actions: IFleetPanelAction[] = [];
		if (process.state === 'failed') {
			actions.push({ id: 'fix', label: localize('voltFleet.askFix', "Ask Agent to Fix"), icon: Codicon.wrench, run: () => this.actions.fix(process) });
		}
		if (row.canReveal) {
			actions.push({ id: 'terminal', label: localize('voltFleet.openTerminal', "Open Terminal"), icon: Codicon.terminal, run: () => this.actions.reveal(process) });
		}
		if (row.canStop) {
			actions.push({ id: 'stop', label: processStopLabel(process), icon: Codicon.debugStop, run: () => this.actions.stop(process) });
		}
		if (row.canRestart) {
			actions.push({ id: 'restart', label: live ? localize('voltFleet.restart', "Restart") : localize('voltFleet.runAgain', "Run Again"), icon: Codicon.debugRestart, run: () => this.actions.restart(process) });
		}
		actions.push({ id: 'chat', label: localize('voltFleet.openChat', "Open Chat"), icon: Codicon.commentDiscussion, run: () => this.actions.openChat(process) });
		if (!live) {
			actions.push({ id: 'dismiss', label: localize('voltFleet.dismiss', "Dismiss"), icon: Codicon.close, run: () => this.actions.dismiss(process) });
		}
		appendFleetActions(this.buttons, this.store, this.contextViewService, actions);
	}

	/** The end of what the shown process printed, as last read. */
	setOutput(tail: string | undefined): void {
		const process = this.row?.process;
		const text = tail?.trim() ? tail : '';
		const empty = !text;
		this.output.classList.toggle('empty', empty);
		const next = empty
			? (process && isFleetProcessLive(process.state)
				? process.kind === 'timer' ? localize('voltFleet.output.timer', "A timer prints nothing until it fires.") : localize('voltFleet.output.none', "Nothing printed yet.")
				: process?.line ?? localize('voltFleet.output.gone', "Its output is no longer at hand."))
			: text;
		if (this.output.textContent === next) {
			return;
		}
		// Following the end, as a terminal does, unless the user scrolled up to read.
		const follow = this.output.scrollTop + this.output.clientHeight >= this.output.scrollHeight - 12;
		this.output.textContent = next;
		if (follow) {
			this.output.scrollTop = this.output.scrollHeight;
		}
	}

	tick(now: number): void {
		if (this.elapsed && this.row) {
			this.elapsed.textContent = formatElapsed(now - this.row.process.startedAt);
		}
	}
}
