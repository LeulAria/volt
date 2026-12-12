/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IOSStatistics } from '../../../../../platform/native/common/native.js';
import { formatContextPercent, formatContextTokens } from '../context/agentContextUsage.js';
import { agentContextReading, onDidChangeAgentContextReading } from '../context/agentContextMeter.js';
import { onDidChangeShownAgentChat, shownAgentChat } from '../editor/agentShownChat.js';
import { DockGroup } from './agentDockSections.js';

/** The machine is read this often while the System section shows. */
const SYSTEM_REFRESH_MS = 5000;

/** Reads this computer's CPU, memory and disk. Only the desktop app has one (it asks the main process). */
export type SystemStatsReader = (accessor: ServicesAccessor) => Promise<IOSStatistics>;

let systemStatsReader: SystemStatsReader | undefined;

/** The desktop app registers its reader at startup; without one the System section says it is desktop only. */
export function registerSystemStatsReader(reader: SystemStatsReader): void {
	systemStatsReader = reader;
}

interface IMeterLine {
	readonly line: HTMLElement;
	readonly value: HTMLElement;
	readonly detail: HTMLElement;
	readonly fill: HTMLElement;
}

/** One meter of the side toolbar: a name, "42% · detail" and a thin bar (Usage's line, agentViewSidebars.css). */
function createMeterLine(parent: HTMLElement, name: string): IMeterLine {
	const line = append(parent, $('.volt-agent-dock-usage-line.volt-agent-dock-meter.active'));
	const head = append(line, $('.volt-agent-dock-usage-head'));
	append(head, $('span.volt-agent-dock-usage-name')).textContent = name;
	const valueHost = append(head, $('span.volt-agent-dock-usage-value'));
	const value = append(valueHost, $('span.volt-agent-dock-usage-percent'));
	const detail = append(valueHost, $('span.volt-agent-dock-usage-reset'));
	const fill = append(append(line, $('span.volt-agent-dock-usage-bar')), $('span.volt-agent-dock-usage-fill'));
	return { line, value, detail, fill };
}

/** Draws `percent` (0 to 100, undefined when unknown) on a meter; amber from 80, red from 95. */
function setMeter(meter: IMeterLine, percent: number | undefined, detail: string, text?: string): void {
	const known = percent !== undefined && Number.isFinite(percent);
	const shown = known ? Math.max(0, Math.min(100, percent)) : 0;
	meter.value.textContent = known ? text ?? `${Math.round(shown)}%` : '\u2014';
	meter.detail.textContent = known ? detail : '';
	meter.fill.style.width = `${shown}%`;
	meter.line.classList.toggle('high', known && shown >= 80 && shown < 95);
	meter.line.classList.toggle('full', known && shown >= 95);
}

function formatBytes(bytes: number): string {
	const gb = bytes / (1024 ** 3);
	return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

/**
 * System in the side toolbar: how busy this computer's CPU is, and how much of its memory and of
 * the home folder's disk is in use, each over a thin bar. Read every few seconds while the section
 * shows; where Volt has no desktop host (the web) it says so.
 */
export class AgentDockSystem extends Disposable {

	readonly section: HTMLElement;
	private readonly readStats: (() => Promise<IOSStatistics>) | undefined;
	private readonly cpu: IMeterLine;
	private readonly memory: IMeterLine;
	private readonly disk: IMeterLine;
	private readonly visibleStore = this._register(new DisposableStore());
	private lastCpu: IOSStatistics['cpu'];
	private reading = false;
	private shown = false;

	constructor(
		parent: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const reader = systemStatsReader;
		this.readStats = reader ? () => instantiationService.invokeFunction(reader) : undefined;
		this.section = append(parent, $('.volt-agent-dock-section.volt-agent-dock-system'));
		const group = this._register(new DockGroup(this.section, localize('voltAgent.dock.system', "System")));
		const bars = append(group.body, $('.volt-agent-dock-usage-bars'));
		this.cpu = createMeterLine(bars, localize('voltAgent.dock.cpu', "CPU"));
		this.memory = createMeterLine(bars, localize('voltAgent.dock.memory', "Memory"));
		this.disk = createMeterLine(bars, localize('voltAgent.dock.disk', "Disk"));
		for (const meter of [this.cpu, this.memory, this.disk]) {
			setMeter(meter, undefined, '');
		}
		if (!this.readStats) {
			bars.replaceChildren();
			append(bars, $('.volt-agent-dock-usage-empty')).textContent = localize('voltAgent.dock.systemUnavailable', "Only in the desktop app");
		}
	}

	/** Reads while the section is on screen; nothing runs while it is hidden. */
	setShown(shown: boolean): void {
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		this.visibleStore.clear();
		if (!shown || !this.readStats) {
			return;
		}
		const win = getWindow(this.section);
		const timer = win.setInterval(() => {
			if (!win.document.hidden) {
				void this.read();
			}
		}, SYSTEM_REFRESH_MS);
		this.visibleStore.add(toDisposable(() => win.clearInterval(timer)));
		void this.read();
	}

	private async read(): Promise<void> {
		if (this.reading || !this.readStats) {
			return;
		}
		this.reading = true;
		try {
			const stats = await this.readStats();
			if (this._store.isDisposed) {
				return;
			}
			// CPU is the busy share of the time since the last reading (the first one has nothing to compare with).
			const last = this.lastCpu;
			this.lastCpu = stats.cpu;
			if (stats.cpu && last && stats.cpu.total > last.total) {
				const busy = 1 - (stats.cpu.idle - last.idle) / (stats.cpu.total - last.total);
				setMeter(this.cpu, busy * 100, '');
			}
			if (stats.usedmem !== undefined && stats.totalmem) {
				setMeter(this.memory, stats.usedmem / stats.totalmem * 100, localize('voltAgent.dock.ofTotal', "{0} of {1}", formatBytes(stats.usedmem), formatBytes(stats.totalmem)));
			}
			if (stats.disk?.total) {
				const used = stats.disk.total - stats.disk.free;
				setMeter(this.disk, used / stats.disk.total * 100, localize('voltAgent.dock.diskFree', "{0} free", formatBytes(stats.disk.free)));
			}
		} catch {
			// the next tick reads again
		} finally {
			this.reading = false;
		}
		// The first CPU reading needs a second one to compare with: do not wait a whole interval for it.
		if (this.shown && this.cpu.value.textContent === '\u2014' && this.lastCpu) {
			const win = getWindow(this.section);
			const again = win.setTimeout(() => void this.read(), 1000);
			this.visibleStore.add(toDisposable(() => win.clearTimeout(again)));
		}
	}
}

/**
 * Context in the side toolbar: how full the context window of the chat in front is, as a bar with
 * the tokens used of the window. The same reading as the ring under the composer.
 */
export class AgentDockContext extends Disposable {

	readonly section: HTMLElement;
	private readonly bars: HTMLElement;
	private readonly meter: IMeterLine;
	private readonly empty: HTMLElement;
	private readonly visibleStore = this._register(new DisposableStore());
	private shown = false;

	constructor(parent: HTMLElement) {
		super();
		this.section = append(parent, $('.volt-agent-dock-section.volt-agent-dock-context'));
		const group = this._register(new DockGroup(this.section, localize('voltAgent.dock.context', "Context")));
		this.bars = append(group.body, $('.volt-agent-dock-usage-bars'));
		this.meter = createMeterLine(this.bars, localize('voltAgent.dock.contextWindow', "Context window"));
		this.empty = append(this.bars, $('.volt-agent-dock-usage-empty'));
		this.empty.textContent = localize('voltAgent.dock.contextNone', "Nothing in this chat's context yet");
	}

	/** Follows the chat in front while the section is on screen. */
	setShown(shown: boolean): void {
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		this.visibleStore.clear();
		if (!shown) {
			return;
		}
		this.visibleStore.add(onDidChangeShownAgentChat(() => this.render()));
		this.visibleStore.add(onDidChangeAgentContextReading(sessionId => {
			if (sessionId === shownAgentChat()) {
				this.render();
			}
		}));
		this.render();
	}

	private render(): void {
		const reading = agentContextReading(shownAgentChat());
		this.meter.line.style.display = reading ? '' : 'none';
		this.empty.style.display = reading ? 'none' : '';
		if (reading) {
			setMeter(this.meter, reading.percent, localize('voltAgent.dock.ofTotal', "{0} of {1}", formatContextTokens(reading.used), formatContextTokens(reading.limit)), formatContextPercent(reading.percent));
		}
	}
}
