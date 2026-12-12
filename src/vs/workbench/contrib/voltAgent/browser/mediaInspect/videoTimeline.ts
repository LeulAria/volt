/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IVideoCut, IVideoEdit, IVideoRange, EMPTY_VIDEO_EDIT, MIN_VIDEO_CUT, removedVideoRanges, suggestedVideoCuts, videoSegments } from '../../../../services/voltRuntime/common/tools/videoEdit.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { formatDuration } from '../composer/agentVideoAttachments.js';
import { captureVideoStill, drawTimeRuler, drawWaveBars } from './timelineShared.js';

/** Heights of the rows, in CSS pixels (agentVideoEditor.css draws the same). */
const RULER_HEIGHT = 22;
const VIDEO_TRACK_HEIGHT = 48;
const AUDIO_TRACK_HEIGHT = 48;
/** Room before 0:00 and after the end, so the playhead and the range edges can be caught there. */
const PAD = 10;
/** The closest zoom: a frame at 30 fps is this wide. */
const MAX_PIXELS_PER_SECOND = 30 * 20;
const THUMB_CACHE = 500;
/** Between two thumbnail captures while the video plays, so they never take a frame from it. */
const THUMB_PLAYING_DELAY_MS = 160;
const SEEK_TIMEOUT_MS = 2_500;

/** One channel of a sound, per slice of time: its lowest and highest sample and its root mean square. */
export interface IVideoPeakChannel {
	readonly min: Float32Array;
	readonly max: Float32Array;
	readonly rms: Float32Array;
}

/**
 * Loudness per slice of time: the lowest and highest sample of each slice over every channel (what
 * the video tab's bars read), and for a waveform drawn as an envelope the slices' root mean square
 * and the same three per channel (left, then right).
 */
export interface IVideoPeaks {
	readonly min: Float32Array;
	readonly max: Float32Array;
	readonly perSecond: number;
	readonly rms?: Float32Array;
	readonly channels?: readonly IVideoPeakChannel[];
}

export interface IVideoTimelineHost {
	/** The user scrubbed to `time`. */
	seek(time: number): void;
	/** The user dragged an edge of the In/Out range. */
	setMarks(markIn: number | undefined, markOut: number | undefined): void;
	/** A click on kept video selects the part under it; on nothing, clears. */
	selectSegment(segment: IVideoRange | undefined): void;
	selectCut(id: string | undefined): void;
	restoreCut(id: string): void;
	acceptCut(id: string): void;
	rejectCut(id: string): void;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * The video tab's timeline: a ruler, a filmstrip of the picture and the sound's waveform over one
 * time axis that zooms and scrolls, with the edit drawn across both tracks (removed ranges
 * hatched, an agent's suggestions in red, the In/Out range in blue) and a playhead through all of
 * it. It draws what it is given and reports what the user did; the pane owns the edit.
 */
export class VideoTimeline extends Disposable {

	readonly element: HTMLElement;
	private readonly view: HTMLElement;
	private readonly ruler: HTMLCanvasElement;
	private readonly film: HTMLCanvasElement;
	private readonly wave: HTMLCanvasElement;
	private readonly waveLabel: HTMLElement;
	private readonly overlays: HTMLElement;
	private readonly seenStrip: HTMLElement;
	private readonly seenPlaced: { readonly element: HTMLElement; readonly from: number; readonly to: number }[] = [];
	private readonly playhead: HTMLElement;
	private readonly scrollbar: HTMLElement;
	private readonly spacer: HTMLElement;

	private duration = 0;
	private aspect = 16 / 9;
	private edit: IVideoEdit = EMPTY_VIDEO_EDIT;
	private time = 0;
	private marks: { readonly range: IVideoRange; readonly hasIn: boolean; readonly hasOut: boolean } | undefined;
	private selectedSegment: IVideoRange | undefined;
	private selectedCut: string | undefined;
	private peaks: IVideoPeaks | undefined;
	private playing = false;

	private viewWidth = 0;
	/** Pixels per second; 0 until laid out. */
	private zoomLevel = 0;
	private fitted = true;
	private scroll = 0;

	private readonly positioned: { readonly element: HTMLElement; readonly from: number; readonly to: number }[] = [];
	private readonly overlayStore = this._register(new DisposableStore());
	private readonly frame = this._register(new MutableDisposable<IDisposable>());
	private drag: { readonly kind: 'scrub' | 'in' | 'out'; readonly pointerId: number } | undefined;

	/** The filmstrip's pictures by time in milliseconds, oldest first. */
	private readonly thumbs = new Map<number, HTMLCanvasElement>();
	private thumbVideo: HTMLVideoElement | undefined;
	private wanted: number[] = [];
	private capturing = false;
	private readonly thumbTimer = this._register(new MutableDisposable<IDisposable>());

	constructor(parent: HTMLElement, private readonly host: IVideoTimelineHost) {
		super();
		this.element = append(parent, $('.volt-vt'));
		this.view = append(this.element, $('.volt-vt-view'));
		this.ruler = append(this.view, $('canvas.volt-vt-ruler')) as HTMLCanvasElement;
		this.film = append(append(this.view, $('.volt-vt-track.volt-vt-video')), $('canvas')) as HTMLCanvasElement;
		const audio = append(this.view, $('.volt-vt-track.volt-vt-audio'));
		this.wave = append(audio, $('canvas')) as HTMLCanvasElement;
		this.waveLabel = append(audio, $('.volt-vt-track-label'));
		this.overlays = append(this.view, $('.volt-vt-overlays'));
		this.seenStrip = append(this.view, $('.volt-vt-seen'));
		this.playhead = append(this.view, $('.volt-vt-playhead'));
		append(this.playhead, $('.volt-vt-playhead-head'));
		this.scrollbar = append(this.element, $('.volt-vt-scrollbar'));
		this.spacer = append(this.scrollbar, $('.volt-vt-scrollbar-spacer'));

		this._register(addDisposableListener(this.view, EventType.POINTER_DOWN, (e: PointerEvent) => this.onPointerDown(e)));
		this._register(addDisposableListener(this.view, EventType.POINTER_MOVE, (e: PointerEvent) => this.onPointerMove(e)));
		this._register(addDisposableListener(this.view, EventType.POINTER_UP, (e: PointerEvent) => this.endDrag(e)));
		this._register(addDisposableListener(this.view, 'pointercancel', (e: PointerEvent) => this.endDrag(e)));
		this._register(addDisposableListener(this.view, 'wheel', (e: WheelEvent) => this.onWheel(e), { passive: false }));
		this._register(addDisposableListener(this.scrollbar, 'scroll', () => {
			if (Math.abs(this.scrollbar.scrollLeft - this.scroll) > 0.5) {
				this.scroll = this.scrollbar.scrollLeft;
				this.invalidate();
			}
		}));
		this._register(toDisposable(() => this.dropThumbVideo()));
	}

	//#region What it is given

	/** A new file (or the same one written again): its length, shape and an address to read pictures from. */
	setSource(source: { readonly duration: number; readonly aspect: number; readonly url: string | undefined }): void {
		this.duration = source.duration > 0 ? source.duration : 0;
		this.aspect = source.aspect > 0.1 && source.aspect < 10 ? source.aspect : 16 / 9;
		this.thumbs.clear();
		this.wanted = [];
		this.dropThumbVideo();
		if (source.url && this.duration) {
			const video = this.view.ownerDocument.createElement('video');
			video.muted = true;
			video.preload = 'auto';
			video.playsInline = true;
			video.src = source.url;
			this.thumbVideo = video;
		}
		this.fitted = true;
		this.zoomLevel = 0;
		this.scroll = 0;
		this.layout();
	}

	setEdit(edit: IVideoEdit): void {
		this.edit = edit;
		this.buildOverlays();
	}

	setTime(time: number): void {
		this.time = time;
		// A playhead that runs off the right edge turns the page.
		if (this.playing && !this.drag && this.zoomLevel) {
			const x = this.x(time);
			if (x > this.viewWidth - 24 || x < 0) {
				this.setScroll(PAD + time * this.zoomLevel - this.viewWidth * 0.15);
			}
		}
		this.placePlayhead();
	}

	setPlaying(playing: boolean): void {
		this.playing = playing;
	}

	/** The In/Out range as it stands (a lone In runs to the end), and which of its edges the user set. */
	setMarks(marks: { readonly range: IVideoRange; readonly hasIn: boolean; readonly hasOut: boolean } | undefined): void {
		this.marks = marks;
		this.buildOverlays();
	}

	setSelection(segment: IVideoRange | undefined, cutId: string | undefined): void {
		this.selectedSegment = segment;
		this.selectedCut = cutId;
		this.buildOverlays();
	}

	/** The parts of the source the chat's agent has looked at: a thin strip along the bottom of the ruler. */
	setSeen(ranges: readonly IVideoRange[]): void {
		clearNode(this.seenStrip);
		this.seenPlaced.length = 0;
		for (const range of ranges) {
			if (range.to > range.from) {
				this.seenPlaced.push({ element: append(this.seenStrip, $('.volt-vt-seen-range')), from: range.from, to: range.to });
			}
		}
		this.seenStrip.hidden = !this.seenPlaced.length;
		if (this.seenPlaced.length) {
			setAgentTooltip(this.seenStrip, localize('voltVideo.seenByAgent', "Seen by the agent in this chat"));
		}
		this.placeOverlays();
	}

	/** The sound's peaks, or the words shown in their place. */
	setWaveform(peaks: IVideoPeaks | undefined, label?: string): void {
		this.peaks = peaks;
		this.waveLabel.textContent = peaks ? '' : (label ?? '');
		this.invalidate();
	}

	//#endregion

	//#region Zoom and scroll

	private get contentWidth(): number {
		return this.duration * this.zoomLevel + 2 * PAD;
	}

	private get fitZoom(): number {
		return this.duration ? Math.max(0.01, (this.viewWidth - 2 * PAD) / this.duration) : 1;
	}

	private x(time: number): number {
		return PAD + time * this.zoomLevel - this.scroll;
	}

	private timeAt(x: number): number {
		return this.zoomLevel ? clamp((x + this.scroll - PAD) / this.zoomLevel, 0, this.duration) : 0;
	}

	private setScroll(scroll: number): void {
		const next = clamp(scroll, 0, Math.max(0, this.contentWidth - this.viewWidth));
		if (next !== this.scroll) {
			this.scroll = next;
			this.scrollbar.scrollLeft = next;
		}
		this.invalidate();
	}

	/** Zooms by `factor` around a point of the view (its middle... or the playhead when that is in sight). */
	zoom(factor: number, anchorX?: number): void {
		if (!this.duration || !this.viewWidth) {
			return;
		}
		const playheadX = this.x(this.time);
		const anchor = anchorX ?? (playheadX >= 0 && playheadX <= this.viewWidth ? playheadX : this.viewWidth / 2);
		const at = this.timeAt(anchor);
		const fit = this.fitZoom;
		const next = clamp(this.zoomLevel * factor, fit, Math.max(fit, MAX_PIXELS_PER_SECOND));
		this.fitted = next <= fit * 1.0005;
		this.zoomLevel = next;
		this.spacer.style.width = `${this.contentWidth}px`;
		this.scrollbar.classList.toggle('idle', this.fitted);
		this.scroll = -1;
		this.setScroll(PAD + at * next - anchor);
	}

	/** The whole video in view. */
	fit(): void {
		this.fitted = true;
		this.layout();
	}

	/** The view changed width (or a new file came): the canvases follow, and a fitted timeline stays fitted. */
	layout(): void {
		this.viewWidth = this.view.clientWidth;
		if (!this.viewWidth) {
			return;
		}
		const fit = this.fitZoom;
		if (this.fitted || this.zoomLevel < fit) {
			this.zoomLevel = fit;
			this.fitted = true;
		}
		this.spacer.style.width = `${this.contentWidth}px`;
		this.scrollbar.classList.toggle('idle', this.fitted);
		const ratio = getWindow(this.element).devicePixelRatio || 1;
		for (const [canvas, height] of [[this.ruler, RULER_HEIGHT], [this.film, VIDEO_TRACK_HEIGHT], [this.wave, AUDIO_TRACK_HEIGHT]] as const) {
			const width = Math.round(this.viewWidth * ratio);
			if (canvas.width !== width || canvas.height !== Math.round(height * ratio)) {
				canvas.width = width;
				canvas.height = Math.round(height * ratio);
			}
		}
		this.scroll = clamp(this.scroll, 0, Math.max(0, this.contentWidth - this.viewWidth));
		this.scrollbar.scrollLeft = this.scroll;
		this.invalidate();
	}

	private onWheel(e: WheelEvent): void {
		if (!this.duration) {
			return;
		}
		e.preventDefault();
		if (e.ctrlKey || e.metaKey) {
			const box = this.view.getBoundingClientRect();
			this.zoom(Math.exp(-e.deltaY * 0.0035), e.clientX - box.left);
		} else {
			this.setScroll(this.scroll + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
		}
	}

	//#endregion

	//#region Pointer

	private onPointerDown(e: PointerEvent): void {
		const target = e.target as HTMLElement;
		if (e.button !== 0 || !this.duration || target.closest('.volt-vt-popover')) {
			return;
		}
		const box = this.view.getBoundingClientRect();
		const time = this.timeAt(e.clientX - box.left);
		const edge = target.closest('.volt-vt-range-edge');
		const suggestion = target.closest<HTMLElement>('.volt-vt-suggestion');
		e.preventDefault();
		if (edge) {
			this.drag = { kind: edge.classList.contains('in') ? 'in' : 'out', pointerId: e.pointerId };
			this.view.setPointerCapture(e.pointerId);
			return;
		}
		if (suggestion?.dataset.cut) {
			this.host.selectCut(suggestion.dataset.cut);
			return;
		}
		this.drag = { kind: 'scrub', pointerId: e.pointerId };
		this.view.setPointerCapture(e.pointerId);
		this.host.seek(time);
		if (e.clientY - box.top > RULER_HEIGHT) {
			// On the tracks a click also picks the part under it; on a removed range there is none.
			this.host.selectSegment(videoSegments(this.edit, this.duration).find(segment => time >= segment.from && time < segment.to));
		}
	}

	private onPointerMove(e: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== e.pointerId) {
			return;
		}
		const box = this.view.getBoundingClientRect();
		const x = e.clientX - box.left;
		const time = this.timeAt(x);
		// Dragging past an edge of the view scrolls it.
		if (!this.fitted && (x < 12 || x > this.viewWidth - 12)) {
			this.setScroll(this.scroll + (x < 12 ? -14 : 14));
		}
		if (drag.kind === 'scrub') {
			this.host.seek(time);
			return;
		}
		const marks = this.marks;
		if (!marks) {
			return;
		}
		if (drag.kind === 'in') {
			this.host.setMarks(Math.min(time, marks.range.to - MIN_VIDEO_CUT), marks.hasOut ? marks.range.to : undefined);
		} else {
			this.host.setMarks(marks.hasIn ? marks.range.from : undefined, Math.max(time, marks.range.from + MIN_VIDEO_CUT));
		}
	}

	private endDrag(e: PointerEvent): void {
		if (this.drag?.pointerId === e.pointerId) {
			this.drag = undefined;
			if (this.view.hasPointerCapture(e.pointerId)) {
				this.view.releasePointerCapture(e.pointerId);
			}
		}
	}

	//#endregion

	//#region The edit, over the tracks

	private block(className: string, from: number, to: number): HTMLElement {
		const element = append(this.overlays, $(className));
		this.positioned.push({ element, from, to });
		return element;
	}

	private buildOverlays(): void {
		this.overlayStore.clear();
		clearNode(this.overlays);
		this.positioned.length = 0;
		if (!this.duration) {
			return;
		}
		// Where one kept part ends and the next begins.
		for (const split of this.edit.splits ?? []) {
			this.block('.volt-vt-split', split, split);
		}
		if (this.selectedSegment) {
			this.block('.volt-vt-selected', this.selectedSegment.from, this.selectedSegment.to);
		}
		for (const cut of removedVideoRanges(this.edit)) {
			this.removedBlock(cut);
		}
		for (const cut of suggestedVideoCuts(this.edit)) {
			this.suggestionBlock(cut);
		}
		if (this.marks) {
			const range = this.block('.volt-vt-range', this.marks.range.from, this.marks.range.to);
			setAgentTooltip(append(range, $('.volt-vt-range-edge.in')), localize('voltVideo.dragIn', "Drag to move the start of the selection"));
			setAgentTooltip(append(range, $('.volt-vt-range-edge.out')), localize('voltVideo.dragOut', "Drag to move the end of the selection"));
		}
		this.placeOverlays();
	}

	private removedBlock(cut: IVideoCut): void {
		const block = this.block('.volt-vt-removed', cut.from, cut.to);
		const length = formatDuration(cut.to - cut.from, true);
		setAgentTooltip(block, cut.reason
			? localize('voltVideo.removedWhy', "Removed ({0}): {1}", length, cut.reason)
			: localize('voltVideo.removed', "Removed ({0})", length));
	}

	private suggestionBlock(cut: IVideoCut): void {
		const selected = cut.id === this.selectedCut;
		const block = this.block(`.volt-vt-suggestion${selected ? '.selected' : ''}`, cut.from, cut.to);
		block.dataset.cut = cut.id;
		append(block, $('.volt-vt-suggestion-label')).textContent = cut.reason ?? localize('voltVideo.suggestedCut', "Suggested cut");
		setAgentTooltip(block, cut.reason
			? localize('voltVideo.suggestionWhy', "Suggested cut, {0} - {1}: {2}", formatDuration(cut.from, true), formatDuration(cut.to, true), cut.reason)
			: localize('voltVideo.suggestion', "Suggested cut, {0} - {1}", formatDuration(cut.from, true), formatDuration(cut.to, true)));
		if (!selected) {
			return;
		}
		// The two answers, right at the block. It sits in the view, not in the block, so it is never clipped by a short one.
		const popover = append(this.overlays, $('.volt-vt-popover'));
		this.positioned.push({ element: popover, from: cut.from, to: cut.from });
		append(popover, $('.volt-vt-popover-text')).textContent = cut.reason ?? localize('voltVideo.suggestedCut', "Suggested cut");
		const remove = this.overlayStore.add(createVoltButton(popover, 'danger'));
		remove.label = localize('voltVideo.removeCut', "Remove");
		this.overlayStore.add(remove.onDidClick(() => this.host.acceptCut(cut.id)));
		const keep = this.overlayStore.add(createVoltButton(popover, 'secondary'));
		keep.label = localize('voltVideo.keepCut', "Keep");
		this.overlayStore.add(keep.onDidClick(() => this.host.rejectCut(cut.id)));
	}

	private placeOverlays(): void {
		for (const { element, from, to } of this.positioned) {
			const left = this.x(from);
			if (element.classList.contains('volt-vt-popover')) {
				// Kept inside the view, whatever the block's place.
				element.style.left = `${clamp(left, 4, Math.max(4, this.viewWidth - element.offsetWidth - 4))}px`;
				continue;
			}
			const right = this.x(to);
			const hidden = right < -2 || left > this.viewWidth + 2;
			element.style.display = hidden ? 'none' : '';
			if (!hidden) {
				element.style.left = `${left}px`;
				element.style.width = `${Math.max(0, right - left)}px`;
			}
		}
		for (const { element, from, to } of this.seenPlaced) {
			const left = Math.max(0, this.x(from));
			const right = Math.min(this.viewWidth, this.x(Math.min(to, this.duration || to)));
			element.style.display = right <= left ? 'none' : '';
			element.style.left = `${left}px`;
			element.style.width = `${Math.max(0, right - left)}px`;
		}
		this.placePlayhead();
	}

	private placePlayhead(): void {
		const x = this.x(this.time);
		const hidden = !this.duration || x < -1 || x > this.viewWidth + 1;
		this.playhead.style.display = hidden ? 'none' : '';
		if (!hidden) {
			this.playhead.style.transform = `translateX(${Math.round(x * 2) / 2}px)`;
		}
	}

	//#endregion

	//#region Drawing

	private invalidate(): void {
		if (!this.frame.value) {
			this.frame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
				this.frame.clear();
				this.draw();
			});
		}
	}

	private draw(): void {
		if (!this.viewWidth) {
			return;
		}
		const ratio = getWindow(this.element).devicePixelRatio || 1;
		const style = getWindow(this.element).getComputedStyle(this.element);
		const ink = style.color || '#cccccc';
		this.drawRuler(ratio, ink);
		this.drawFilm(ratio);
		this.drawWave(ratio, ink, style.getPropertyValue('--volt-wave').trim() || '#7c8cff');
		this.placeOverlays();
	}

	private drawRuler(ratio: number, ink: string): void {
		const ctx = this.ruler.getContext('2d');
		if (!ctx) {
			return;
		}
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		drawTimeRuler(ctx, {
			width: this.viewWidth, height: RULER_HEIGHT, pixelsPerSecond: this.duration ? this.zoomLevel : 0, scroll: this.scroll, pad: PAD, end: this.duration,
			ink, fontFamily: getWindow(this.element).getComputedStyle(this.element).fontFamily,
		});
	}

	/** The time whose picture a filmstrip tile shows, on a grid that stays put while scrolling and across near zooms. */
	private tileTime(index: number, tileWidth: number): number {
		const perTile = tileWidth / this.zoomLevel;
		const grid = Math.pow(2, Math.round(Math.log2(perTile)));
		const time = Math.round((index * perTile) / grid) * grid;
		return clamp(time, 0, Math.max(0, this.duration - 0.05));
	}

	private drawFilm(ratio: number): void {
		const ctx = this.film.getContext('2d');
		if (!ctx) {
			return;
		}
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		ctx.clearRect(0, 0, this.viewWidth, VIDEO_TRACK_HEIGHT);
		if (!this.duration) {
			return;
		}
		const tileWidth = Math.max(24, Math.round(VIDEO_TRACK_HEIGHT * this.aspect));
		const start = Math.max(0, this.x(0));
		const end = Math.min(this.viewWidth, this.x(this.duration));
		ctx.save();
		ctx.beginPath();
		ctx.rect(start, 0, Math.max(0, end - start), VIDEO_TRACK_HEIGHT);
		ctx.clip();
		ctx.fillStyle = '#141416';
		ctx.fillRect(start, 0, end - start, VIDEO_TRACK_HEIGHT);
		const wanted: number[] = [];
		const firstTile = Math.max(0, Math.floor((this.scroll - PAD) / tileWidth));
		const lastTile = Math.floor((this.scroll - PAD + this.viewWidth) / tileWidth);
		for (let index = firstTile; index <= lastTile; index++) {
			const x = PAD + index * tileWidth - this.scroll;
			const key = Math.round(this.tileTime(index, tileWidth) * 1000);
			let thumb = this.thumbs.get(key);
			if (!thumb) {
				wanted.push(key);
				thumb = this.nearestThumb(key);
			}
			if (thumb) {
				ctx.drawImage(thumb, x, 0, tileWidth, VIDEO_TRACK_HEIGHT);
			}
			ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
			ctx.fillRect(x, 0, 1, VIDEO_TRACK_HEIGHT);
		}
		ctx.restore();
		this.wanted = wanted;
		this.pumpThumbs();
	}

	/** The closest picture already taken, to stand in until the right one is. */
	private nearestThumb(key: number): HTMLCanvasElement | undefined {
		let best: HTMLCanvasElement | undefined;
		let distance = Number.MAX_SAFE_INTEGER;
		for (const [time, thumb] of this.thumbs) {
			const away = Math.abs(time - key);
			if (away < distance) {
				distance = away;
				best = thumb;
			}
		}
		return best;
	}

	private drawWave(ratio: number, ink: string, wave: string): void {
		const ctx = this.wave.getContext('2d');
		if (!ctx) {
			return;
		}
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		ctx.clearRect(0, 0, this.viewWidth, AUDIO_TRACK_HEIGHT);
		const peaks = this.peaks;
		if (!this.duration || !peaks) {
			return;
		}
		const start = this.x(0);
		const end = this.x(this.duration);
		// The sound's own card, then its bars.
		const card = Math.max(1, end - start);
		ctx.fillStyle = ink;
		ctx.globalAlpha = 0.045;
		ctx.beginPath();
		ctx.roundRect(start, 3, card, AUDIO_TRACK_HEIGHT - 6, 8);
		ctx.fill();
		// A hairline round the card, so it reads as a clip of sound.
		ctx.globalAlpha = 0.09;
		ctx.strokeStyle = ink;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.roundRect(start + 0.5, 3.5, card - 1, AUDIO_TRACK_HEIGHT - 7, 8);
		ctx.stroke();
		ctx.globalAlpha = 1;
		drawWaveBars(ctx, peaks, {
			left: Math.max(0, start + 8),
			right: Math.min(this.viewWidth, end - 8),
			top: 6,
			height: AUDIO_TRACK_HEIGHT - 12,
			origin: this.scroll - PAD,
			secondsPerPixel: 1 / this.zoomLevel,
			startSecond: 0,
			color: wave,
		});
	}

	//#endregion

	//#region The filmstrip's pictures

	private dropThumbVideo(): void {
		this.thumbTimer.clear();
		this.capturing = false;
		if (this.thumbVideo) {
			this.thumbVideo.removeAttribute('src');
			this.thumbVideo.load();
			this.thumbVideo = undefined;
		}
	}

	/** Takes the pictures the view is missing, one at a time, the newest request first; never while one is being taken. */
	private pumpThumbs(): void {
		const video = this.thumbVideo;
		if (this.capturing || !video || !this.wanted.length || this.thumbTimer.value) {
			return;
		}
		const key = this.wanted.shift()!;
		if (this.thumbs.has(key)) {
			this.pumpThumbs();
			return;
		}
		this.capturing = true;
		const done = (ok: boolean) => {
			if (this.thumbVideo !== video) {
				return;
			}
			this.capturing = false;
			if (ok) {
				this.invalidate();
			}
			const window = getWindow(this.element);
			const handle = window.setTimeout(() => {
				this.thumbTimer.clear();
				this.pumpThumbs();
			}, this.playing ? THUMB_PLAYING_DELAY_MS : 0);
			this.thumbTimer.value = toDisposable(() => window.clearTimeout(handle));
		};
		void this.captureThumb(video, key).then(done, () => done(false));
	}

	private async captureThumb(video: HTMLVideoElement, key: number): Promise<boolean> {
		const ratio = Math.min(2, getWindow(this.element).devicePixelRatio || 1);
		const canvas = await captureVideoStill(video, key / 1000, VIDEO_TRACK_HEIGHT * ratio, SEEK_TIMEOUT_MS);
		if (!canvas) {
			return false;
		}
		this.thumbs.set(key, canvas);
		for (const oldest of this.thumbs.keys()) {
			if (this.thumbs.size <= THUMB_CACHE) {
				break;
			}
			this.thumbs.delete(oldest);
		}
		return true;
	}

	//#endregion
}

/** Slices kept for one sound at most: a thousand a second for five minutes, fewer for a longer one. */
const MAX_PEAK_SLICES = 300_000;

/**
 * The peaks of a decoded sound, up to a thousand slices a second (fewer for a long one): each
 * slice's lowest and highest sample and root mean square, per channel (the first two) and over
 * both. Yields between chunks so a long file never holds the window.
 */
export async function computeVideoPeaks(audio: AudioBuffer, yieldNow: () => Promise<void>): Promise<IVideoPeaks> {
	const perSecond = clamp(Math.floor(MAX_PEAK_SLICES / Math.max(1, audio.duration)), 20, 1000);
	const slice = Math.max(1, Math.floor(audio.sampleRate / perSecond));
	const count = Math.ceil(audio.length / slice);
	const data = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, index) => audio.getChannelData(index));
	const channels: IVideoPeakChannel[] = data.map(() => ({ min: new Float32Array(count), max: new Float32Array(count), rms: new Float32Array(count) }));
	// One channel: the sound over every channel is that channel, and shares its arrays.
	const mixed = channels.length === 1 ? channels[0] : { min: new Float32Array(count), max: new Float32Array(count), rms: new Float32Array(count) };
	for (let index = 0; index < count; index++) {
		const start = index * slice;
		const end = Math.min(audio.length, start + slice);
		let lowest = 0;
		let highest = 0;
		let squares = 0;
		for (let channel = 0; channel < data.length; channel++) {
			const samples = data[channel];
			let low = 0;
			let high = 0;
			let sum = 0;
			for (let at = start; at < end; at++) {
				const value = samples[at];
				if (value < low) {
					low = value;
				} else if (value > high) {
					high = value;
				}
				sum += value * value;
			}
			const into = channels[channel];
			into.min[index] = Math.max(-1, low);
			into.max[index] = Math.min(1, high);
			into.rms[index] = Math.min(1, Math.sqrt(sum / Math.max(1, end - start)));
			lowest = Math.min(lowest, low);
			highest = Math.max(highest, high);
			squares += sum;
		}
		if (mixed !== channels[0]) {
			mixed.min[index] = Math.max(-1, lowest);
			mixed.max[index] = Math.min(1, highest);
			mixed.rms[index] = Math.min(1, Math.sqrt(squares / Math.max(1, (end - start) * data.length)));
		}
		if (index % 4000 === 3999) {
			await yieldNow();
		}
	}
	return { min: mixed.min, max: mixed.max, rms: mixed.rms, perSecond: audio.sampleRate / slice, channels };
}
