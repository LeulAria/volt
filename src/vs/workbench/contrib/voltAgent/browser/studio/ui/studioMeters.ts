/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { studioSpectrumBin, studioSpectrumX } from '../../../../../services/voltRuntime/common/studio/studioLoudness.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { StudioAudioGraph } from './studioAudioGraph.js';
import { StudioSession } from './studioSession.js';

/** The bottom of the peak scale, in dBFS. */
const FLOOR_DB = -60;
const MARKS = [0, -6, -12, -18, -24, -36, -48];
/** From here up a bar is amber, and from here red. */
const AMBER_DB = -18;
const RED_DB = -6;
/** A sample this near full scale lights the clip lamp until it is clicked. */
const CLIP_DB = -0.1;
/** A bar falls back this fast after a peak (dB a second); the hold tick waits, then falls. */
const RELEASE_DB = 32;
const HOLD_MS = 1400;
const HOLD_FALL_DB = 14;
const STRIP_WIDTH = 64;
const TEXT_EVERY_MS = 100;
/** Loudness history: a point every 100 ms, a minute of them. */
const HISTORY = 600;
const HISTORY_FLOOR = -48;
const SPECTRUM_FLOOR = -96;
const POP_WIDTH = 328;
const SPECTRUM_HEIGHT = 120;
const HISTORY_HEIGHT = 72;
const INFINITY = String.fromCharCode(0x221e);

const GREEN = '#5b9f73';
const AMBER = '#c8a24a';
const RED = '#cf5a50';

function formatDb(value: number, digits = 1): string {
	return Number.isFinite(value) && value > -200 ? value.toFixed(digits) : `-${INFINITY}`;
}

/**
 * The master meters as a narrow strip: left and right sample peaks with hold ticks and a clip
 * lamp, and the programme's loudness (momentary, short-term, integrated) against the project's
 * target. A click opens the larger view: the spectrum and a minute of loudness. Everything shown
 * is read from the audio graph, once a frame while it runs; nothing moves when nothing sounds.
 */
export class StudioMeters extends Disposable {

	readonly element: HTMLElement;
	private readonly canvasHost: HTMLElement;
	private readonly canvas: HTMLCanvasElement;
	private readonly back: HTMLCanvasElement;
	private readonly clipButton: Button;
	private readonly peakText: Text;
	private readonly momentaryText: Text;
	private readonly shortText: Text;
	private readonly integratedText: Text;
	private readonly targetRow: HTMLElement;
	private readonly targetText: Text;
	private readonly deltaEl: HTMLElement;
	private readonly deltaText: Text;

	private readonly pop: HTMLElement;
	private readonly pathEl: HTMLElement;
	private readonly spectrumCanvas: HTMLCanvasElement;
	private readonly historyCanvas: HTMLCanvasElement;
	private spectrumData: Float32Array<ArrayBuffer> | undefined;
	private spectrumBins: Float32Array | undefined;
	private spectrumRate = 0;
	private readonly historyShort = new Float32Array(HISTORY).fill(-Infinity);
	private readonly historyMomentary = new Float32Array(HISTORY).fill(-Infinity);
	private historyHead = 0;
	private historyAt = 0;
	private open = false;

	private width = STRIP_WIDTH;
	private height = 0;
	private ratio = 1;
	private ink = 'rgba(255, 255, 255, 0.6)';
	private line = 'rgba(128, 128, 128, 0.3)';
	private font = '9px monospace';

	private readonly shown = [FLOOR_DB, FLOOR_DB];
	private readonly hold = [FLOOR_DB, FLOOR_DB];
	private readonly holdAt = [0, 0];
	private maxPeak = -Infinity;
	private clipped = false;
	private frame = 0;
	private last = 0;
	private textAt = 0;

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		private readonly graph: StudioAudioGraph,
	) {
		super();
		this.element = append(parent, $('.volt-st-meters'));
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', localize('voltStudio.meters', "Audio Meters"));

		this.clipButton = this._register(createVoltButton(this.element, 'ghost', { ariaLabel: localize('voltStudio.metersClip', "Clip Indicator") }));
		this.clipButton.element.classList.add('volt-st-meters-clip');
		this.clipButton.label = localize('voltStudio.metersClipLabel', "CLIP");
		setAgentTooltip(this.clipButton.element, localize('voltStudio.metersClipTip', "Lights when a sample reaches full scale (-0.1 dBFS). Click to clear it and the peak reading"));
		this._register(this.clipButton.onDidClick(() => this.clearClip()));

		this.canvasHost = append(this.element, $('.volt-st-meters-bars'));
		this.canvas = append(this.canvasHost, $('canvas')) as HTMLCanvasElement;
		this.back = this.element.ownerDocument.createElement('canvas');
		setAgentTooltip(this.canvasHost, localize('voltStudio.metersBarsTip', "Master output, left and right: sample peak in dBFS. Click for spectrum and loudness history"));
		this._register(addDisposableListener(this.canvasHost, EventType.CLICK, () => this.toggle()));

		const text = (host: HTMLElement, label: string, tip: string): Text => {
			const row = append(host, $('.volt-st-meters-row'));
			append(row, $('span.volt-st-meters-key')).textContent = label;
			setAgentTooltip(row, tip);
			return append(row, $('span.volt-st-meters-value')).appendChild(this.element.ownerDocument.createTextNode(`-${INFINITY}`));
		};
		const read = append(this.element, $('.volt-st-meters-read'));
		this.peakText = text(read, localize('voltStudio.metersPeak', "PK"), localize('voltStudio.metersPeakTip', "Highest sample peak since the last clear, in dBFS"));
		this.momentaryText = text(read, 'M', localize('voltStudio.metersMomentaryTip', "Momentary loudness: the last 400 ms, in LUFS (ITU-R BS.1770)"));
		this.shortText = text(read, 'S', localize('voltStudio.metersShortTip', "Short-term loudness: the last 3 s, in LUFS"));
		this.integratedText = text(read, 'I', localize('voltStudio.metersIntegratedTip', "Integrated loudness of everything played since the last reset, gated, in LUFS"));
		this.targetRow = append(read, $('.volt-st-meters-row.target'));
		append(this.targetRow, $('span.volt-st-meters-key')).textContent = 'T';
		this.targetText = append(this.targetRow, $('span.volt-st-meters-value')).appendChild(this.element.ownerDocument.createTextNode(''));
		this.deltaEl = append(read, $('.volt-st-meters-delta'));
		this.deltaText = this.deltaEl.appendChild(this.element.ownerDocument.createTextNode(''));
		setAgentTooltip(this.targetRow, localize('voltStudio.metersTargetTip', "The loudness the export is brought to, in LUFS"));
		setAgentTooltip(this.deltaEl, localize('voltStudio.metersDeltaTip', "Integrated loudness against the target, in LU"));

		const reset = this._register(createVoltButton(this.element, 'ghost', { supportIcons: true, ariaLabel: localize('voltStudio.metersReset', "Reset Integrated Loudness") }));
		reset.label = '$(discard)';
		reset.element.classList.add('volt-st-meters-reset');
		setAgentTooltip(reset.element, localize('voltStudio.metersReset', "Reset Integrated Loudness"));
		this._register(reset.onDidClick(() => this.resetIntegrated()));

		// The larger view.
		this.pop = append(this.element, $('.volt-st-meters-pop'));
		this.pop.hidden = true;
		const head = append(this.pop, $('.volt-st-meters-pop-head'));
		append(head, $('span.volt-st-meters-pop-title')).textContent = localize('voltStudio.metersSpectrum', "Master Output");
		this.pathEl = append(head, $('span.volt-st-meters-pop-path'));
		const close = this._register(createVoltButton(head, 'ghost', { supportIcons: true, ariaLabel: localize('voltStudio.metersClose', "Close") }));
		close.label = '$(close)';
		close.element.classList.add('volt-st-meters-pop-close');
		this._register(close.onDidClick(() => this.toggle(false)));
		append(this.pop, $('.volt-st-meters-pop-label')).textContent = localize('voltStudio.metersSpectrumLabel', "Spectrum, dBFS");
		this.spectrumCanvas = append(this.pop, $('canvas')) as HTMLCanvasElement;
		append(this.pop, $('.volt-st-meters-pop-label')).textContent = localize('voltStudio.metersHistoryLabel', "Loudness, last minute: short-term and momentary, LUFS");
		this.historyCanvas = append(this.pop, $('canvas')) as HTMLCanvasElement;

		const window = getWindow(this.element);
		this._register(addDisposableListener(window, EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (this.open && !this.element.contains(e.target as Node)) {
				this.toggle(false);
			}
		}, true));
		this._register(addDisposableListener(this.pop, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				this.toggle(false);
			}
		}));

		this._register(graph.onDidChangeRunning(() => this.wake()));
		this._register(session.onDidChangePlaying(() => this.wake()));
		this._register(session.onDidChangeState(() => this.showTarget()));
		this.showTarget();
	}

	override dispose(): void {
		if (this.frame) {
			getWindow(this.element).cancelAnimationFrame(this.frame);
			this.frame = 0;
		}
		this.element.remove();
		super.dispose();
	}

	//#region Controls

	clearClip(): void {
		this.clipped = false;
		this.maxPeak = -Infinity;
		this.clipButton.element.classList.remove('lit');
		this.peakText.data = `-${INFINITY}`;
		this.graph.takeBlockPeak();
	}

	resetIntegrated(): void {
		this.graph.loudness?.resetIntegrated();
		this.historyShort.fill(-Infinity);
		this.historyMomentary.fill(-Infinity);
		this.writeText();
		this.draw(0);
	}

	/** Opens or closes the larger view (spectrum and loudness history) beside the strip. */
	toggle(open = !this.open): void {
		if (open === this.open) {
			return;
		}
		this.open = open;
		this.pop.hidden = !open;
		this.canvasHost.classList.toggle('active', open);
		if (!open) {
			return;
		}
		this.size(this.spectrumCanvas, POP_WIDTH - 20, SPECTRUM_HEIGHT);
		this.size(this.historyCanvas, POP_WIDTH - 20, HISTORY_HEIGHT);
		const window = getWindow(this.element);
		const rect = this.element.getBoundingClientRect();
		const height = this.pop.offsetHeight;
		const left = rect.left - POP_WIDTH - 6 >= 4 ? rect.left - POP_WIDTH - 6 : Math.min(window.innerWidth - POP_WIDTH - 4, rect.right + 6);
		this.pop.style.left = `${Math.max(4, left)}px`;
		this.pop.style.top = `${Math.max(4, Math.min(window.innerHeight - height - 4, rect.bottom - height))}px`;
		this.pathEl.textContent = this.graph.loudnessPath === 'worklet'
			? localize('voltStudio.metersPathWorklet', "loudness measured on the audio thread")
			: this.graph.loudnessPath === 'analyser'
				? localize('voltStudio.metersPathAnalyser', "loudness from analyser snapshots")
				: localize('voltStudio.metersPathNone', "play to measure");
		this.drawPop();
		this.wake();
	}

	private showTarget(): void {
		const target = this.session.project.master?.loudness;
		this.targetRow.hidden = target === undefined;
		this.deltaEl.hidden = target === undefined;
		const text = target === undefined ? '' : target.toFixed(0);
		if (this.targetText.data !== text) {
			this.targetText.data = text;
		}
		this.writeText();
	}

	//#endregion

	//#region Layout

	private size(canvas: HTMLCanvasElement, width: number, height: number): void {
		canvas.style.width = `${width}px`;
		canvas.style.height = `${height}px`;
		const w = Math.max(1, Math.round(width * this.ratio));
		const h = Math.max(1, Math.round(height * this.ratio));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
	}

	/** Gives the strip its height; the bars take what the readouts leave. */
	layout(height: number): void {
		const window = getWindow(this.element);
		this.element.style.height = `${Math.max(0, Math.round(height))}px`;
		this.ratio = Math.min(3, window.devicePixelRatio || 1);
		const style = window.getComputedStyle(this.canvasHost);
		this.ink = style.color || this.ink;
		this.line = style.borderTopColor || this.line;
		this.font = `9px ${window.getComputedStyle(this.peakText.parentElement!).fontFamily || 'monospace'}`;
		this.width = Math.max(40, this.canvasHost.clientWidth || STRIP_WIDTH);
		this.height = Math.max(0, this.canvasHost.clientHeight);
		this.size(this.canvas, this.width, this.height);
		if (this.back.width !== this.canvas.width || this.back.height !== this.canvas.height) {
			this.back.width = this.canvas.width;
			this.back.height = this.canvas.height;
		}
		this.drawScale();
		this.draw(0);
	}

	private y(db: number): number {
		const k = (Math.min(0, Math.max(FLOOR_DB, db)) - FLOOR_DB) / -FLOOR_DB;
		return 5 + (1 - k) * Math.max(1, this.height - 10);
	}

	/** The part that never moves: the wells of the two bars, and the scale beside them. */
	private drawScale(): void {
		const context = this.back.getContext('2d');
		if (!context || this.height < 20) {
			return;
		}
		context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
		context.clearRect(0, 0, this.width, this.height);
		const top = this.y(0);
		const bottom = this.y(FLOOR_DB);
		context.fillStyle = 'rgba(128, 128, 128, 0.13)';
		context.fillRect(6, top, 8, bottom - top);
		context.fillRect(16, top, 8, bottom - top);
		context.font = this.font;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		let lastY = -100;
		for (const mark of MARKS) {
			const y = Math.round(this.y(mark)) + 0.5;
			context.fillStyle = this.line;
			context.fillRect(26, y - 0.5, 3, 1);
			if (y - lastY >= 11) {
				context.fillStyle = this.ink;
				context.fillText(String(Math.abs(mark)), 32, y + 0.5);
				lastY = y;
			}
		}
	}

	//#endregion

	//#region Drawing

	private wake(): void {
		if (!this.frame && !this._store.isDisposed) {
			this.last = 0;
			this.frame = getWindow(this.element).requestAnimationFrame(now => this.tick(now));
		}
	}

	private tick(now: number): void {
		this.frame = 0;
		const dt = this.last ? Math.min(0.25, (now - this.last) / 1000) : 0;
		this.last = now;
		const graph = this.graph;
		graph.measure();
		const level = graph.masterLevels();
		const block = graph.takeBlockPeak();
		const measured = [level.l, level.r];
		// The clip lamp also sees what the audio thread saw between two frames.
		const loudest = [Math.max(level.l, block.l > 0 ? 20 * Math.log10(block.l) : -Infinity), Math.max(level.r, block.r > 0 ? 20 * Math.log10(block.r) : -Infinity)];
		let moving = false;
		for (let channel = 0; channel < 2; channel++) {
			const value = Math.max(FLOOR_DB, measured[channel]);
			this.shown[channel] = Math.max(value, this.shown[channel] - RELEASE_DB * dt);
			if (loudest[channel] >= this.hold[channel]) {
				this.hold[channel] = Math.min(0, loudest[channel]);
				this.holdAt[channel] = now;
			} else if (now - this.holdAt[channel] > HOLD_MS) {
				this.hold[channel] = Math.max(FLOOR_DB, this.hold[channel] - HOLD_FALL_DB * dt);
			}
			if (loudest[channel] > this.maxPeak) {
				this.maxPeak = loudest[channel];
			}
			if (loudest[channel] >= CLIP_DB && !this.clipped) {
				this.clipped = true;
				this.clipButton.element.classList.add('lit');
			}
			moving = moving || this.shown[channel] > FLOOR_DB || this.hold[channel] > FLOOR_DB;
		}
		const meter = graph.loudness;
		if (meter && graph.running && now - this.historyAt >= 100) {
			this.historyAt = now;
			this.historyShort[this.historyHead] = meter.shortTerm;
			this.historyMomentary[this.historyHead] = meter.momentary;
			this.historyHead = (this.historyHead + 1) % HISTORY;
		}
		this.draw(now);
		if (now - this.textAt >= TEXT_EVERY_MS) {
			this.textAt = now;
			this.writeText();
		}
		if (this.open) {
			this.drawPop();
		}
		// While sound can pass, or a bar is still falling: again next frame. Then it rests.
		if (graph.running || moving) {
			this.frame = getWindow(this.element).requestAnimationFrame(next => this.tick(next));
		} else {
			this.writeText();
		}
	}

	private draw(now: number): void {
		const context = this.canvas.getContext('2d');
		if (!context || this.height < 20) {
			return;
		}
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, this.canvas.width, this.canvas.height);
		context.drawImage(this.back, 0, 0);
		context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
		const bottom = this.y(FLOOR_DB);
		const amber = this.y(AMBER_DB);
		const red = this.y(RED_DB);
		for (let channel = 0; channel < 2; channel++) {
			const x = channel ? 16 : 6;
			const top = this.y(this.shown[channel]);
			if (top < bottom) {
				context.fillStyle = GREEN;
				context.fillRect(x, Math.max(top, amber), 8, bottom - Math.max(top, amber));
				if (top < amber) {
					context.fillStyle = AMBER;
					context.fillRect(x, Math.max(top, red), 8, amber - Math.max(top, red));
				}
				if (top < red) {
					context.fillStyle = RED;
					context.fillRect(x, top, 8, red - top);
				}
			}
			const hold = this.hold[channel];
			if (hold > FLOOR_DB) {
				context.fillStyle = hold >= RED_DB ? RED : hold >= AMBER_DB ? AMBER : GREEN;
				context.fillRect(x, Math.round(this.y(hold)), 8, 1);
			}
		}
	}

	private writeText(): void {
		const set = (node: Text, value: string) => {
			if (node.data !== value) {
				node.data = value;
			}
		};
		const meter = this.graph.loudness;
		const running = this.graph.running;
		set(this.peakText, formatDb(this.maxPeak));
		// With nothing running the windows are empty: silence, not their last reading.
		set(this.momentaryText, formatDb(meter && running ? meter.momentary : -Infinity));
		set(this.shortText, formatDb(meter && running ? meter.shortTerm : -Infinity));
		const integrated = meter ? meter.integrated : -Infinity;
		set(this.integratedText, formatDb(integrated));
		const target = this.session.project.master?.loudness;
		if (target !== undefined) {
			const delta = integrated - target;
			const known = Number.isFinite(delta);
			set(this.deltaText, known ? `${delta >= 0 ? '+' : ''}${delta.toFixed(1)} LU` : '');
			this.deltaEl.classList.toggle('over', known && delta > 1);
			this.deltaEl.classList.toggle('on', known && Math.abs(delta) <= 1);
		}
	}

	private drawPop(): void {
		this.drawSpectrum();
		this.drawHistory();
	}

	private drawSpectrum(): void {
		const canvas = this.spectrumCanvas;
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		const width = canvas.width / this.ratio;
		const height = canvas.height / this.ratio;
		const plot = height - 12;
		context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		context.font = this.font;
		context.textBaseline = 'alphabetic';
		const yOf = (db: number) => (1 - (Math.min(0, Math.max(SPECTRUM_FLOOR, db)) - SPECTRUM_FLOOR) / -SPECTRUM_FLOOR) * plot;
		for (const db of [-24, -48, -72]) {
			const y = Math.round(yOf(db)) + 0.5;
			context.fillStyle = this.line;
			context.fillRect(0, y - 0.5, width, 1);
			context.fillStyle = this.ink;
			context.textAlign = 'left';
			context.fillText(String(db), 2, y - 2);
		}
		for (const [hz, label] of [[50, '50'], [100, '100'], [200, ''], [500, '500'], [1000, '1k'], [2000, ''], [5000, '5k'], [10000, '10k']] as const) {
			const x = Math.round(studioSpectrumX(hz) * width) + 0.5;
			context.fillStyle = this.line;
			context.fillRect(x - 0.5, 0, 1, plot);
			if (label) {
				context.fillStyle = this.ink;
				context.textAlign = 'center';
				context.fillText(label, x, height - 2);
			}
		}
		const bins = this.graph.spectrumBins;
		this.spectrumData ??= new Float32Array(bins);
		const data = this.spectrumData;
		if (!this.graph.spectrum(data)) {
			return;
		}
		const columns = Math.max(1, Math.floor(width));
		const rate = this.graph.sampleRate;
		if (!this.spectrumBins || this.spectrumBins.length !== columns + 1 || this.spectrumRate !== rate) {
			this.spectrumBins = new Float32Array(columns + 1);
			for (let i = 0; i <= columns; i++) {
				this.spectrumBins[i] = studioSpectrumBin(i, columns, bins, rate);
			}
			this.spectrumRate = rate;
		}
		const edges = this.spectrumBins;
		context.beginPath();
		context.moveTo(0, plot);
		for (let column = 0; column < columns; column++) {
			const from = edges[column];
			const to = edges[column + 1];
			let db: number;
			if (to - from <= 1) {
				// Less than a bin wide (the low end): between its two neighbours.
				const at = (from + to) / 2;
				const low = Math.floor(at);
				const high = Math.min(bins - 1, low + 1);
				db = data[low] + (data[high] - data[low]) * (at - low);
			} else {
				db = -Infinity;
				for (let bin = Math.ceil(from); bin < to; bin++) {
					if (data[bin] > db) {
						db = data[bin];
					}
				}
			}
			context.lineTo(column + 0.5, yOf(Number.isFinite(db) ? db : SPECTRUM_FLOOR));
		}
		context.lineTo(columns, plot);
		context.closePath();
		context.fillStyle = 'rgba(91, 159, 115, 0.22)';
		context.fill();
		context.strokeStyle = GREEN;
		context.lineWidth = 1;
		context.stroke();
	}

	private drawHistory(): void {
		const canvas = this.historyCanvas;
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		const width = canvas.width / this.ratio;
		const height = canvas.height / this.ratio;
		context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		context.font = this.font;
		context.textBaseline = 'alphabetic';
		context.textAlign = 'left';
		const yOf = (lufs: number) => (1 - (Math.min(0, Math.max(HISTORY_FLOOR, lufs)) - HISTORY_FLOOR) / -HISTORY_FLOOR) * height;
		for (const lufs of [-12, -24, -36]) {
			const y = Math.round(yOf(lufs)) + 0.5;
			context.fillStyle = this.line;
			context.fillRect(0, y - 0.5, width, 1);
			context.fillStyle = this.ink;
			context.fillText(String(lufs), 2, y - 2);
		}
		const target = this.session.project.master?.loudness;
		if (target !== undefined) {
			context.fillStyle = AMBER;
			context.fillRect(0, Math.round(yOf(target)), width, 1);
		}
		const trace = (values: Float32Array, color: string) => {
			context.beginPath();
			let drawing = false;
			for (let i = 0; i < HISTORY; i++) {
				const value = values[(this.historyHead + i) % HISTORY];
				if (!(value > HISTORY_FLOOR)) {
					drawing = false;
					continue;
				}
				const x = i / (HISTORY - 1) * width;
				if (drawing) {
					context.lineTo(x, yOf(value));
				} else {
					context.moveTo(x, yOf(value));
					drawing = true;
				}
			}
			context.strokeStyle = color;
			context.lineWidth = 1;
			context.stroke();
		};
		trace(this.historyMomentary, 'rgba(128, 128, 128, 0.55)');
		trace(this.historyShort, GREEN);
	}

	//#endregion
}
