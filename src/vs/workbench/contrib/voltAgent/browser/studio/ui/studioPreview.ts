/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudioMonitor.css';
import { $, addDisposableListener, append, EventType, getWindow, scheduleAtNextAnimationFrame } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../../base/common/network.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { formatStudioTime, IStudioAsset, IStudioClip, IStudioCrop, IStudioProject, IStudioTrack, IStudioTransform, STUDIO_EFFECTS, STUDIO_IDENTITY_TRANSFORM, studioClipEnd, studioClipsAt, studioTrackAudible } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { VideoCropOverlay } from '../../mediaInspect/videoCropOverlay.js';
import { createVoltDropdown } from '../../ui/dropdown/voltDropdown.js';
import { IVoltMenuHandle, showVoltMenu } from '../../ui/menu/voltMenu.js';
import { StudioAudioGraph, STUDIO_EXPORT_ONLY_EFFECTS } from './studioAudioGraph.js';
import { IStudioSnapMove, STUDIO_SOCIAL_SAFE, studioAdjacentCut, studioBypassedEffects, studioClipLevel, studioCropCss, studioCutTimes, studioEffectsCss, studioFitBox, studioHeldBrightness, studioHeldClip, studioLayerBox, studioNeedsSeek, studioSnapMove, studioSourceTime, studioTimecode, studioTransformAt, studioTransitionAt, studioTransitionCss } from './studioGeometry.js';
import { StudioMedia } from './studioMedia.js';
import { StudioMeters } from './studioMeters.js';
import { StudioSession } from './studioSession.js';

/** Clips that start this soon are loaded ahead, so they have a frame ready when the playhead gets there. */
const WARM_SECONDS = 1.5;
const STAGE_MARGIN = 12;
const RENDER_FRAME_SIZE = 1280;
const SNAP_WITHIN = 0.012;
/** The playhead is taken to be moved by hand when it is this far from where the speed drive put it. */
const SPEED_REANCHOR_SECONDS = 0.3;

export type StudioMonitorZoom = 'fit' | '50' | '100' | '200';
export type StudioMonitorQuality = 'full' | 'half' | 'quarter';
export type StudioMonitorOverlay = 'title' | 'action' | 'social' | 'thirds' | 'cross';
const QUALITY_SCALE: Readonly<Record<StudioMonitorQuality, number>> = { full: 1, half: 0.5, quarter: 0.25 };
const SPEEDS = ['0.25', '0.5', '0.75', '1', '1.25', '1.5', '2'] as const;
type Speed = typeof SPEEDS[number];

type LayerRole = 'active' | 'warm' | 'held';

interface ILayer {
	readonly clipId: string;
	readonly kind: 'video' | 'image' | 'text' | 'audio';
	readonly element: HTMLElement;
	/** The cropped window inside the layer; the media is laid out larger than it. */
	readonly inner: HTMLElement | undefined;
	readonly media: HTMLMediaElement | undefined;
	readonly vignette: HTMLElement | undefined;
	readonly store: DisposableStore;
	/** What was last written to the DOM, so a frame that changes nothing writes nothing. */
	readonly css: Map<string, string>;
	assetId: string | undefined;
	/** Whether its sound goes through the audio graph: undefined until tried. */
	routed: boolean | undefined;
	/** Its box in the frame, in fractions of the frame (0 for a text). */
	boxWidth: number;
	boxHeight: number;
}

type XformDrag = { readonly pointerId: number; readonly mode: 'move' | 'scale' | 'rotate'; readonly clip: IStudioClip; readonly start: IStudioTransform; readonly startX: number; readonly startY: number; readonly centerX: number; readonly centerY: number; readonly startDistance: number; readonly startAngle: number; readonly boxWidth: number; readonly boxHeight: number };

/**
 * The programme monitor. The frame at the playhead, composed live in HTML: one element per clip
 * under the playhead (a video, an image, a text; sounds as audio elements), stacked in track order
 * in a box of the project's shape, each placed, turned, cropped, keyed, filtered and brought in or
 * out by its transition with CSS, and kept in step with the session's clock. Its sound goes through
 * a real signal path ({@link StudioAudioGraph}) that the meters beside the picture measure. It is a
 * stand-in, quick and close; "Render Frame" asks the renderer for the exact picture.
 *
 * Around the picture: timecode, zoom, quality, overlays (safe areas, grid), before/after, crop,
 * full screen, and a transport with loop and speed. A frame of playback touches transforms,
 * opacity, the timecode's text node and the meters' canvases, and nothing that lays out.
 */
export class StudioPreview extends Disposable {

	readonly element: HTMLElement;
	/** The tab's sound: per-track levels for the timeline's headers come from `graph.trackLevels()`. */
	readonly graph: StudioAudioGraph;
	readonly meters: StudioMeters;

	private readonly body: HTMLElement;
	private readonly wrap: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly scene: HTMLElement;
	private readonly rendered: HTMLImageElement;
	private readonly guides: HTMLElement;
	private readonly snapLines: { readonly vertical: HTMLElement[]; readonly horizontal: HTMLElement[] };
	private readonly xform: HTMLElement;
	private readonly emptyEl: HTMLElement;
	private readonly note: HTMLElement;
	private readonly timeText: Text;
	private readonly durationText: Text;
	private readonly renderButton: Button;
	private readonly cropButton: Button;
	private readonly beforeButton: Button;
	private readonly playButton: Button;
	private readonly loopButton: Button;
	private readonly overlayButton: Button;
	private readonly fullButton: Button;

	private readonly layers = new Map<string, ILayer>();
	private readonly xformCss = new Map<string, string>();
	private stageWidth = 0;
	private stageHeight = 0;
	private cropClip: string | undefined;
	private cropOverlay: VideoCropOverlay | undefined;
	private readonly cropStore = this._register(new DisposableStore());
	private drag: XformDrag | undefined;
	private rendering = false;
	private readonly frame = this._register(new MutableDisposable<IDisposable>());
	private readonly menu = this._register(new MutableDisposable<IVoltMenuHandle>());

	private zoom: StudioMonitorZoom = 'fit';
	private panX = 0;
	private panY = 0;
	private panDrag: { readonly pointerId: number; readonly x: number; readonly y: number; readonly panX: number; readonly panY: number } | undefined;
	private _quality: StudioMonitorQuality = 'full';
	private readonly overlays = new Set<StudioMonitorOverlay>();
	private frames = true;
	private loop = false;
	private _speed = 1;
	private speedDrive: { handle: number; time: number; real: number; set: number } | undefined;
	private bypass = false;
	private lastTime = 0;
	private noteText = '';
	private renderEnabled: boolean | undefined;

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		private readonly media: StudioMedia,
		private readonly chat: () => string | undefined,
		@INotificationService private readonly notificationService: INotificationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		const window = getWindow(parent);
		const doc = parent.ownerDocument;
		this.graph = this._register(new StudioAudioGraph(session, window));
		this.element = append(parent, $('.volt-st-preview.volt-st-mon'));

		//#region Head: timecode, state, view controls
		const head = append(this.element, $('.volt-st-mon-head'));
		const clock = append(head, $('.volt-st-mon-clock'));
		const timeButton = this._register(createVoltButton(clock, 'ghost', { ariaLabel: localize('voltStudio.timecode', "Timecode") }));
		timeButton.element.classList.add('volt-st-mon-tc');
		this.timeText = timeButton.element.appendChild(doc.createTextNode(''));
		setAgentTooltip(timeButton.element, localize('voltStudio.timecodeTip', "Playhead. Click to switch between timecode (hours:minutes:seconds:frames) and seconds"));
		this._register(timeButton.onDidClick(() => {
			this.frames = !this.frames;
			this.writeClock(true);
		}));
		const durationEl = append(clock, $('span.volt-st-mon-dur'));
		this.durationText = durationEl.appendChild(doc.createTextNode(''));
		setAgentTooltip(durationEl, localize('voltStudio.durationTip', "Length of the timeline"));
		this.note = append(head, $('.volt-st-mon-note'));

		const view = append(head, $('.volt-st-mon-group'));
		const zoom = createVoltDropdown<StudioMonitorZoom>(view, this.contextViewService, {
			options: [
				{ id: 'fit', label: localize('voltStudio.zoomFit', "Fit") },
				{ id: '50', label: '50%' },
				{ id: '100', label: '100%' },
				{ id: '200', label: '200%' },
			],
			value: this.zoom,
			ariaLabel: localize('voltStudio.zoom', "Monitor Zoom"),
			width: 120,
			align: 'right',
			onChange: value => this.setZoom(value),
		}, this._store);
		setAgentTooltip(zoom.element, localize('voltStudio.zoomTip', "Zoom: 100% is one project pixel per screen pixel. Zoomed in, scroll or drag the surround to pan"));
		const quality = createVoltDropdown<StudioMonitorQuality>(view, this.contextViewService, {
			options: [
				{ id: 'full', label: localize('voltStudio.qualityFull', "Full") },
				{ id: 'half', label: localize('voltStudio.qualityHalf', "Half") },
				{ id: 'quarter', label: localize('voltStudio.qualityQuarter', "Quarter") },
			],
			value: this._quality,
			ariaLabel: localize('voltStudio.quality', "Preview Quality"),
			width: 130,
			align: 'right',
			onChange: value => this.setQuality(value),
		}, this._store);
		setAgentTooltip(quality.element, localize('voltStudio.qualityTip', "Preview resolution: the picture is composed at this share of the monitor's size and scaled up. Exports are not affected"));
		this.overlayButton = this.icon(view, 'symbol-ruler', localize('voltStudio.overlays', "Guides: safe areas, grid, centre"), undefined, () => this.showOverlayMenu());
		this.beforeButton = this.icon(view, 'eye', localize('voltStudio.before', "Hold to see the selected clip without its effects"), '\\', () => undefined);
		const hold = (on: boolean) => this.setBypass(on);
		this._register(addDisposableListener(this.beforeButton.element, EventType.POINTER_DOWN, () => hold(true)));
		for (const type of [EventType.POINTER_UP, EventType.POINTER_LEAVE, 'pointercancel']) {
			this._register(addDisposableListener(this.beforeButton.element, type, () => hold(false)));
		}
		this.cropButton = this.icon(view, 'screen-normal', localize('voltStudio.cropTip', "Crop the selected clip on the canvas"), 'C', () => this.toggleCrop());
		this.renderButton = this._register(createVoltButton(view, 'ghost', { supportIcons: true }));
		this.renderButton.label = localize('voltStudio.renderFrame', "Render Frame");
		this.renderButton.element.classList.add('volt-st-mon-text');
		setAgentTooltip(this.renderButton.element, localize('voltStudio.renderFrameTip', "Draw this frame exactly as the export will, and show it here"));
		this._register(this.renderButton.onDidClick(() => void this.renderFrame()));
		this.fullButton = this.icon(view, 'screen-full', localize('voltStudio.fullscreen', "Full Screen"), undefined, () => this.toggleFullscreen());
		//#endregion

		//#region Body: the picture, and the meters beside it
		this.body = append(this.element, $('.volt-st-mon-body'));
		this.wrap = append(this.body, $('.volt-st-stage-wrap'));
		this.stage = append(this.wrap, $('.volt-st-stage'));
		this.scene = append(this.stage, $('.volt-st-scene'));
		this.rendered = append(this.stage, $('img.volt-st-rendered')) as HTMLImageElement;
		this.rendered.hidden = true;
		this.rendered.alt = '';
		this.guides = append(this.stage, $('.volt-st-guides'));
		for (const name of ['action', 'title', 'social-top', 'social-bottom', 'social-right', 'third-v1', 'third-v2', 'third-h1', 'third-h2', 'cross-v', 'cross-h']) {
			append(this.guides, $(`.volt-st-guide.${name}`));
		}
		const social = STUDIO_SOCIAL_SAFE;
		this.guides.style.setProperty('--volt-st-social-top', `${(social.top * 100).toFixed(3)}%`);
		this.guides.style.setProperty('--volt-st-social-bottom', `${(social.bottom * 100).toFixed(3)}%`);
		this.guides.style.setProperty('--volt-st-social-right', `${(social.right * 100).toFixed(3)}%`);
		const snapLine = (direction: 'v' | 'h', at: number): HTMLElement => {
			const line = append(this.guides, $(`.volt-st-snapline.${direction}`));
			line.style.setProperty(direction === 'v' ? 'left' : 'top', `${at * 100}%`);
			line.hidden = true;
			return line;
		};
		this.snapLines = { vertical: [0, 0.5, 1].map(at => snapLine('v', at)), horizontal: [0, 0.5, 1].map(at => snapLine('h', at)) };
		this.xform = append(this.stage, $('.volt-st-xform'));
		this.xform.hidden = true;
		for (const corner of ['nw', 'ne', 'se', 'sw']) {
			append(this.xform, $(`.volt-st-xform-handle.${corner}`)).dataset.mode = 'scale';
		}
		append(this.xform, $('.volt-st-xform-rotate')).dataset.mode = 'rotate';
		this.emptyEl = append(this.wrap, $('.volt-st-preview-empty'));
		this.emptyEl.textContent = localize('voltStudio.emptyPreview', "Nothing on the timeline yet");
		this.meters = this._register(new StudioMeters(this.body, session, this.graph));
		//#endregion

		//#region Foot: transport
		const foot = append(this.element, $('.volt-st-mon-foot'));
		const footLeft = append(foot, $('.volt-st-mon-side'));
		const speed = createVoltDropdown<Speed>(footLeft, this.contextViewService, {
			options: SPEEDS.map(id => ({ id, label: `${id}x` })),
			value: '1',
			ariaLabel: localize('voltStudio.speed', "Playback Speed"),
			width: 110,
			onChange: value => this.setSpeed(Number(value)),
		}, this._store);
		setAgentTooltip(speed.element, localize('voltStudio.speedTip', "Playback speed of the monitor. Exports are not affected"));
		const transport = append(foot, $('.volt-st-mon-group.transport'));
		this.icon(transport, 'debug-step-back', localize('voltStudio.toIn', "Go to In Point (or the start)"), undefined, () => this.jump(this.session.range?.from ?? 0));
		this.icon(transport, 'debug-reverse-continue', localize('voltStudio.prevCut', "Previous Cut"), undefined, () => this.jumpCut(-1));
		this.icon(transport, 'chevron-left', localize('voltStudio.prevFrame', "Previous Frame"), String.fromCharCode(0x2190), () => this.session.step(-1));
		this.playButton = this.icon(transport, 'play', localize('voltStudio.play', "Play"), localize('voltStudio.space', "Space"), () => this.session.toggle());
		this.playButton.element.classList.add('play');
		this.icon(transport, 'chevron-right', localize('voltStudio.nextFrame', "Next Frame"), String.fromCharCode(0x2192), () => this.session.step(1));
		this.icon(transport, 'debug-continue', localize('voltStudio.nextCut', "Next Cut"), undefined, () => this.jumpCut(1));
		this.icon(transport, 'debug-step-over', localize('voltStudio.toOut', "Go to Out Point (or the end)"), undefined, () => this.jump(this.session.range?.to ?? this.session.duration));
		const footRight = append(foot, $('.volt-st-mon-side.right'));
		this.loopButton = this.icon(footRight, 'sync', localize('voltStudio.loop', "Loop: the In to Out range when one is set, else the whole timeline"), undefined, () => {
			this.loop = !this.loop;
			this.loopButton.element.classList.toggle('active', this.loop);
			this.loopButton.element.setAttribute('aria-pressed', String(this.loop));
		});
		//#endregion

		this._register(addDisposableListener(this.stage, EventType.POINTER_DOWN, (e: PointerEvent) => this.onPointerDown(e)));
		this._register(addDisposableListener(this.stage, EventType.POINTER_MOVE, (e: PointerEvent) => this.onPointerMove(e)));
		this._register(addDisposableListener(this.stage, EventType.POINTER_UP, (e: PointerEvent) => void this.onPointerUp(e)));
		this._register(addDisposableListener(this.stage, 'pointercancel', (e: PointerEvent) => void this.onPointerUp(e)));
		this._register(addDisposableListener(this.wrap, EventType.POINTER_DOWN, (e: PointerEvent) => this.onPanDown(e)));
		this._register(addDisposableListener(this.wrap, EventType.POINTER_MOVE, (e: PointerEvent) => this.onPanMove(e)));
		this._register(addDisposableListener(this.wrap, EventType.POINTER_UP, (e: PointerEvent) => this.onPanUp(e)));
		this._register(addDisposableListener(this.wrap, 'pointercancel', (e: PointerEvent) => this.onPanUp(e)));
		this._register(addDisposableListener(this.wrap, EventType.WHEEL, (e: WheelEvent) => {
			if (this.zoom !== 'fit') {
				e.preventDefault();
				this.panX -= e.deltaX;
				this.panY -= e.deltaY;
				this.placeStage();
			}
		}, { passive: false }));
		this._register(addDisposableListener(doc, 'fullscreenchange', () => {
			const full = doc.fullscreenElement === this.wrap;
			this.fullButton.element.classList.toggle('active', full);
			this.wrap.classList.toggle('fullscreen', full);
			this.layout();
		}));
		// Backslash, held: the selected clip without its effects.
		this._register(addDisposableListener(window, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === '\\' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && this.ownsKey(e)) {
				e.preventDefault();
				this.setBypass(true);
			}
		}));
		this._register(addDisposableListener(window, EventType.KEY_UP, (e: KeyboardEvent) => {
			if (e.key === '\\') {
				this.setBypass(false);
			}
		}));
		this._register(addDisposableListener(window, EventType.BLUR, () => this.setBypass(false)));

		this._register(session.onDidChangeTime(() => this.onTime()));
		this._register(session.onDidChangeState(() => {
			this.hideRendered();
			if (this.cropClip && !session.project.clips.some(clip => clip.id === this.cropClip)) {
				this.setCropClip(undefined);
			}
			this.describeState();
			this.layout();
		}));
		this._register(session.onDidChangePlaying(() => this.onPlaying()));
		this._register(session.onDidChangeLive(() => this.schedule()));
		this._register(session.onDidChangeSelection(() => {
			if (this.cropClip && !session.selection.has(this.cropClip)) {
				this.setCropClip(undefined);
			}
			this.schedule();
		}));
		this._register(media.onDidUpdate(() => this.schedule()));
		this.describeState();
		this.writeClock(true);
	}

	override dispose(): void {
		this.stopSpeedDrive();
		if (this.element.ownerDocument.fullscreenElement === this.wrap) {
			void this.element.ownerDocument.exitFullscreen().catch(() => undefined);
		}
		for (const layer of this.layers.values()) {
			this.dropLayer(layer);
		}
		this.layers.clear();
		super.dispose();
	}

	private icon(parent: HTMLElement, icon: string, label: string, shortcut: string | undefined, run: () => void): Button {
		const button = this._register(createVoltButton(parent, 'ghost', { supportIcons: true, ariaLabel: label }));
		button.label = `$(${icon})`;
		button.element.classList.add('volt-st-mon-icon');
		setAgentTooltip(button.element, label, shortcut);
		this._register(button.onDidClick(run));
		return button;
	}

	/** A key is the monitor's when it is pressed in this Studio tab, outside a field. */
	private ownsKey(e: KeyboardEvent): boolean {
		const target = e.target as HTMLElement | null;
		const root = this.element.closest('.volt-studio') ?? this.element;
		return !!target && root.contains(target) && !target.closest('input, textarea, [contenteditable="true"], .monaco-list');
	}

	//#region What the monitor shows of its own state

	get quality(): StudioMonitorQuality {
		return this._quality;
	}

	/** The monitor's playback speed (1 is real time). */
	get speed(): number {
		return this._speed;
	}

	private get qualityScale(): number {
		// The crop frame is drawn inside the picture: it stays sharp only at full size.
		return this.cropClip ? 1 : QUALITY_SCALE[this._quality];
	}

	private writeClock(all = false): void {
		const fps = this.session.project.fps;
		const text = this.frames ? studioTimecode(this.session.time, fps) : formatStudioTime(this.session.time);
		if (this.timeText.data !== text) {
			this.timeText.data = text;
		}
		if (all) {
			const duration = this.frames ? studioTimecode(this.session.duration, fps) : formatStudioTime(this.session.duration);
			this.durationText.data = `/ ${duration}`;
		}
	}

	private setNote(text: string): void {
		if (text !== this.noteText) {
			this.noteText = text;
			this.note.textContent = text;
		}
	}

	/** What only changes with the project: the length, the guides a frame of this shape has, the effects the monitor cannot play. */
	private describeState(): void {
		const project = this.session.project;
		this.writeClock(true);
		this.guides.classList.toggle('vertical', project.height > project.width);
		const unheard = new Set<string>();
		for (const clip of project.clips) {
			for (const effect of clip.effects ?? []) {
				if (!effect.off && STUDIO_EXPORT_ONLY_EFFECTS.has(effect.type)) {
					unheard.add(STUDIO_EFFECTS[effect.type].label);
				}
			}
		}
		if (project.master?.loudness !== undefined) {
			unheard.add(localize('voltStudio.masterLoudness', "Loudness target"));
		}
		this.note.classList.toggle('partial', unheard.size > 0);
		setAgentTooltip(this.note, unheard.size
			? localize('voltStudio.exportOnly', "Heard only in a render or an export, not in this monitor: {0}", [...unheard].join(', '))
			: localize('voltStudio.noteTip', "The monitor composes the frame with CSS; Render Frame draws it exactly"));
	}

	//#endregion

	//#region Layout, zoom, quality, full screen

	layout(): void {
		const project = this.session.project;
		const window = getWindow(this.element);
		const wrapWidth = this.wrap.clientWidth;
		const wrapHeight = this.wrap.clientHeight;
		const full = this.element.ownerDocument.fullscreenElement === this.wrap;
		const margin = full ? 0 : STAGE_MARGIN;
		let box = studioFitBox(Math.max(40, wrapWidth - 2 * margin), Math.max(40, wrapHeight - 2 * margin), project.width / project.height);
		if (this.zoom !== 'fit') {
			const factor = Number(this.zoom) / 100 / (window.devicePixelRatio || 1);
			box = { width: Math.max(1, project.width * factor), height: Math.max(1, project.height * factor) };
		}
		this.stageWidth = box.width;
		this.stageHeight = box.height;
		const q = this.qualityScale;
		this.stage.style.width = `${box.width}px`;
		this.stage.style.height = `${box.height}px`;
		this.scene.style.width = `${box.width * q}px`;
		this.scene.style.height = `${box.height * q}px`;
		this.scene.style.transform = q === 1 ? '' : `scale(${1 / q})`;
		this.scene.classList.toggle('reduced', q !== 1);
		this.stage.style.background = /^#[0-9a-f]{6}$/i.test(project.background) ? project.background : '#000000';
		this.placeStage(wrapWidth, wrapHeight);
		this.emptyEl.hidden = project.clips.length > 0;
		this.meters.layout(this.body.clientHeight);
		this.schedule();
	}

	/** Puts the picture in the middle of its surround, moved by the pan when it is larger than it. */
	private placeStage(wrapWidth = this.wrap.clientWidth, wrapHeight = this.wrap.clientHeight): void {
		const reachX = Math.max(0, (this.stageWidth - wrapWidth) / 2 + STAGE_MARGIN);
		const reachY = Math.max(0, (this.stageHeight - wrapHeight) / 2 + STAGE_MARGIN);
		this.panX = this.stageWidth > wrapWidth ? Math.min(reachX, Math.max(-reachX, this.panX)) : 0;
		this.panY = this.stageHeight > wrapHeight ? Math.min(reachY, Math.max(-reachY, this.panY)) : 0;
		this.stage.style.left = `${Math.round((wrapWidth - this.stageWidth) / 2 + this.panX)}px`;
		this.stage.style.top = `${Math.round((wrapHeight - this.stageHeight) / 2 + this.panY)}px`;
		this.wrap.classList.toggle('pannable', this.stageWidth > wrapWidth || this.stageHeight > wrapHeight);
	}

	setZoom(zoom: StudioMonitorZoom): void {
		this.zoom = zoom;
		this.panX = this.panY = 0;
		this.layout();
	}

	setQuality(quality: StudioMonitorQuality): void {
		this._quality = quality;
		this.forgetCss();
		this.layout();
	}

	/** Sizes that depend on the scene's size are written again. */
	private forgetCss(): void {
		for (const layer of this.layers.values()) {
			layer.css.clear();
		}
		this.xformCss.clear();
	}

	toggleFullscreen(): void {
		const doc = this.element.ownerDocument;
		if (doc.fullscreenElement === this.wrap) {
			void doc.exitFullscreen().catch(() => undefined);
		} else {
			void this.wrap.requestFullscreen().catch(() => undefined);
		}
	}

	private onPanDown(e: PointerEvent): void {
		const onSurround = e.target === this.wrap || e.target === this.emptyEl;
		if (this.zoom === 'fit' || !(e.button === 1 || (e.button === 0 && onSurround))) {
			return;
		}
		e.preventDefault();
		this.panDrag = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
		this.wrap.setPointerCapture(e.pointerId);
	}

	private onPanMove(e: PointerEvent): void {
		const drag = this.panDrag;
		if (drag && drag.pointerId === e.pointerId) {
			this.panX = drag.panX + e.clientX - drag.x;
			this.panY = drag.panY + e.clientY - drag.y;
			this.placeStage();
		}
	}

	private onPanUp(e: PointerEvent): void {
		if (this.panDrag?.pointerId === e.pointerId) {
			this.panDrag = undefined;
			if (this.wrap.hasPointerCapture(e.pointerId)) {
				this.wrap.releasePointerCapture(e.pointerId);
			}
		}
	}

	private showOverlayMenu(): void {
		const vertical = this.session.project.height > this.session.project.width;
		const item = (id: StudioMonitorOverlay, label: string) => ({ id, label, data: id, checked: this.overlays.has(id), keepOpen: true });
		this.menu.value = showVoltMenu<StudioMonitorOverlay>(this.contextViewService, {
			anchor: this.overlayButton.element,
			align: 'right',
			width: 230,
			ariaLabel: localize('voltStudio.overlaysMenu', "Monitor Guides"),
			sections: () => [{
				id: 'guides',
				items: [
					item('title', localize('voltStudio.titleSafe', "Title Safe (80%)")),
					item('action', localize('voltStudio.actionSafe', "Action Safe (90%)")),
					...(vertical ? [item('social', localize('voltStudio.socialSafe', "TikTok and Reels Safe Zone"))] : []),
					item('thirds', localize('voltStudio.thirds', "Rule of Thirds")),
					item('cross', localize('voltStudio.cross', "Centre Cross")),
				],
			}],
			onPick: picked => {
				this.setOverlay(picked.data, !this.overlays.has(picked.data));
				this.menu.value?.refresh();
			},
		});
	}

	setOverlay(overlay: StudioMonitorOverlay, on: boolean): void {
		if (on) {
			this.overlays.add(overlay);
		} else {
			this.overlays.delete(overlay);
		}
		this.guides.classList.toggle(`show-${overlay}`, on);
		this.overlayButton.element.classList.toggle('active', this.overlays.size > 0);
	}

	//#endregion

	//#region Transport: jumps, loop, speed, before/after

	private jump(time: number): void {
		this.session.pause();
		this.session.seek(Math.min(this.session.duration, Math.max(0, time)), true);
	}

	private jumpCut(direction: -1 | 1): void {
		const cut = studioAdjacentCut(studioCutTimes(this.session.project), this.session.time, direction, this.session.project.fps);
		if (cut !== undefined) {
			this.jump(cut);
		}
	}

	private setBypass(on: boolean): void {
		if (on === this.bypass) {
			return;
		}
		this.bypass = on;
		this.beforeButton.element.classList.toggle('active', on);
		this.schedule();
	}

	/** The stretch a loop plays: the In to Out range, or the whole timeline. */
	private loopRange(): { readonly from: number; readonly to: number } {
		const range = this.session.range;
		const duration = this.session.duration;
		return range && range.from < duration ? { from: range.from, to: Math.min(range.to, duration) } : { from: 0, to: duration };
	}

	private onTime(): void {
		const session = this.session;
		const time = session.time;
		const before = this.lastTime;
		this.lastTime = time;
		this.hideRendered();
		if (session.playing) {
			if (this.loop) {
				const { from, to } = this.loopRange();
				if (to - from > 0.05 && before < to - 1e-4 && time >= to - 1e-4) {
					// The clock is in the middle of its tick: taken back once it is done with it.
					queueMicrotask(() => this.loopBack(from));
				}
			}
			// While playing the clock ticks once a frame already: draw now, not a frame late.
			this.sync();
		} else {
			this.schedule();
		}
	}

	private loopBack(from: number): void {
		if (!this.loop || this._store.isDisposed) {
			return;
		}
		this.session.seek(from, true);
		if (!this.session.playing) {
			// The end of the timeline stopped the clock.
			this.session.play();
		}
		this.lastTime = from;
		if (this.speedDrive) {
			this.speedDrive.time = this.speedDrive.set = from;
			this.speedDrive.real = getWindow(this.element).performance.now();
		}
	}

	private onPlaying(): void {
		const playing = this.session.playing;
		this.playButton.label = playing ? '$(debug-pause)' : '$(play)';
		setAgentTooltip(this.playButton.element, playing ? localize('voltStudio.pause', "Pause") : localize('voltStudio.play', "Play"), localize('voltStudio.space', "Space"));
		if (playing) {
			this.graph.start();
			this.startSpeedDrive();
		} else {
			this.graph.idle();
			this.stopSpeedDrive();
		}
		this.schedule();
	}

	setSpeed(speed: number): void {
		this._speed = Math.min(2, Math.max(0.25, speed));
		this.stopSpeedDrive();
		this.startSpeedDrive();
		this.schedule();
	}

	/**
	 * The session's clock runs in real time only. At another speed the monitor leads it: once a
	 * frame it moves the playhead to where it should be by now, and the clock carries on from there.
	 */
	private startSpeedDrive(): void {
		if (this.speedDrive || this._speed === 1 || !this.session.playing) {
			return;
		}
		const window = getWindow(this.element);
		const drive = { handle: 0, time: this.session.time, real: window.performance.now(), set: this.session.time };
		this.speedDrive = drive;
		const step = () => {
			if (this.speedDrive !== drive || !this.session.playing) {
				return;
			}
			const now = window.performance.now();
			if (Math.abs(this.session.time - drive.set) > SPEED_REANCHOR_SECONDS) {
				// Moved by hand (a click on the ruler): on from there.
				drive.time = this.session.time;
				drive.real = now;
			}
			drive.set = Math.min(this.session.duration, drive.time + (now - drive.real) / 1000 * this._speed);
			this.session.seek(drive.set, true);
			drive.handle = window.requestAnimationFrame(step);
		};
		drive.handle = window.requestAnimationFrame(step);
	}

	private stopSpeedDrive(): void {
		if (this.speedDrive) {
			getWindow(this.element).cancelAnimationFrame(this.speedDrive.handle);
			this.speedDrive = undefined;
		}
	}

	//#endregion

	//#region Layers

	private schedule(): void {
		if (!this.frame.value) {
			this.frame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
				this.frame.clear();
				this.sync();
			});
		}
	}

	private sourceRatio(asset: IStudioAsset | undefined, project: IStudioProject): number {
		return asset?.width && asset.height ? asset.width / asset.height : project.width / project.height;
	}

	private createLayer(clip: IStudioClip, asset: IStudioAsset | undefined, audioOnly: boolean): ILayer {
		const store = new DisposableStore();
		const document = this.element.ownerDocument;
		const load = (media: HTMLMediaElement | HTMLImageElement) => {
			if (asset) {
				void this.media.url(asset).then(url => {
					if (url && !store.isDisposed) {
						media.src = url;
					}
				});
			}
		};
		const base = { clipId: clip.id, store, css: new Map<string, string>(), routed: undefined, boxWidth: 0, boxHeight: 0 };
		if (audioOnly) {
			const audio = document.createElement('audio');
			audio.preload = 'auto';
			load(audio);
			store.add(addDisposableListener(audio, 'loadedmetadata', () => this.schedule()));
			return { ...base, kind: 'audio', element: audio, inner: undefined, media: audio, vignette: undefined, assetId: asset?.id };
		}
		const element = $('.volt-st-layer');
		element.dataset.clip = clip.id;
		if (!asset) {
			const text = append(element, $('.volt-st-layer-text'));
			element.classList.add('text');
			return { ...base, kind: 'text', element, inner: text, media: undefined, vignette: undefined, assetId: undefined };
		}
		const inner = append(element, $('.volt-st-layer-crop'));
		let media: HTMLMediaElement | undefined;
		if (asset.kind === 'image') {
			const image = append(inner, $('img')) as HTMLImageElement;
			image.alt = '';
			image.draggable = false;
			load(image);
		} else {
			const video = append(inner, $('video')) as HTMLVideoElement;
			video.playsInline = true;
			video.preload = 'auto';
			video.disablePictureInPicture = true;
			load(video);
			store.add(addDisposableListener(video, 'loadedmetadata', () => this.schedule()));
			// A paused video shows the frame it was asked for once the seek lands; by then the playhead may have moved on.
			store.add(addDisposableListener(video, 'seeked', () => {
				if (!this.session.playing) {
					this.schedule();
				}
			}));
			media = video;
		}
		const vignette = append(element, $('.volt-st-layer-vignette'));
		vignette.hidden = true;
		return { ...base, kind: asset.kind === 'image' ? 'image' : 'video', element, inner, media, vignette, assetId: asset.id };
	}

	private dropLayer(layer: ILayer): void {
		// Its nodes in the audio graph live exactly as long as its element.
		this.graph.detach(layer.clipId);
		layer.store.dispose();
		if (layer.media) {
			layer.media.pause();
			layer.media.removeAttribute('src');
			layer.media.load();
		}
		layer.element.remove();
	}

	private put(layer: ILayer, target: HTMLElement, key: string, property: string, value: string): void {
		if (layer.css.get(key) !== value) {
			layer.css.set(key, value);
			target.style.setProperty(property, value);
		}
	}

	private hideRendered(): void {
		if (!this.rendered.hidden) {
			this.rendered.hidden = true;
		}
	}

	/** Makes the stage show the frame at the session's time, and keeps every media element in step with it. */
	private sync(): void {
		const project = this.session.project;
		const time = this.session.time;
		const playing = this.session.playing;
		const fps = project.fps > 0 ? project.fps : 30;
		const duration = this.session.duration;
		// Past the last frame there is no frame: the monitor keeps showing the last one.
		const ended = duration > 0 && time >= duration - 1e-6;
		const drawTime = ended ? Math.max(0, duration - 1 / fps) : time;
		const tracks = new Map<string, { readonly track: IStudioTrack; readonly index: number }>(project.tracks.map((track, index) => [track.id, { track, index }]));
		const active = studioClipsAt(project, drawTime);
		const plan = new Map<string, { readonly base: IStudioClip; readonly role: LayerRole; over?: IStudioClip }>();
		for (const clip of active) {
			plan.set(clip.id, { base: clip, role: 'active' });
		}
		for (const clip of active) {
			// The clip this one comes in over: its last frame stays under it for the transition's length.
			const held = tracks.get(clip.trackId)?.track.kind !== 'audio' ? studioHeldClip(project, clip, drawTime) : undefined;
			if (held && !plan.has(held.id)) {
				plan.set(held.id, { base: held, role: 'held', over: clip });
				plan.get(clip.id)!.over = held;
			}
		}
		if (playing) {
			for (const clip of project.clips) {
				if (clip.start > time && clip.start - time <= WARM_SECONDS && !plan.has(clip.id) && !tracks.get(clip.trackId)?.track.hidden) {
					plan.set(clip.id, { base: clip, role: 'warm' });
				}
			}
		}
		for (const [id, layer] of this.layers) {
			if (!plan.has(id)) {
				this.dropLayer(layer);
				this.layers.delete(id);
			}
		}
		let exact = true;
		const q = this.qualityScale;
		const scale = project.height > 0 ? this.stageHeight * q / project.height : 1;
		const master = Math.min(2, Math.max(0, project.master?.volume ?? 1));
		for (const { base, role, over } of plan.values()) {
			const clip = this.session.previewClip(base);
			const entry = tracks.get(clip.trackId);
			if (!entry) {
				continue;
			}
			const asset = this.session.asset(clip);
			const audioOnly = entry.track.kind === 'audio';
			let layer = this.layers.get(clip.id);
			if (layer && (layer.assetId !== asset?.id || (layer.kind === 'audio') !== audioOnly)) {
				this.dropLayer(layer);
				layer = undefined;
			}
			if (!layer) {
				layer = this.createLayer(clip, asset, audioOnly);
				this.layers.set(clip.id, layer);
				if (layer.kind !== 'audio') {
					this.scene.appendChild(layer.element);
				}
			}
			// A held clip stands still on its last frame.
			const at = role === 'held' ? Math.max(clip.start, studioClipEnd(clip) - 1 / fps) : drawTime;
			const bypassed = this.bypass && this.session.selection.has(clip.id);
			if (layer.kind !== 'audio') {
				this.put(layer, layer.element, 'visibility', 'visibility', role === 'warm' ? 'hidden' : 'visible');
				this.put(layer, layer.element, 'z', 'z-index', String((entry.index + 1) * 2 - (role === 'held' ? 1 : 0)));
				if (role !== 'warm') {
					exact = this.styleLayer(layer, clip, clip !== base, asset, project, at, scale, role === 'held' ? over : undefined, role === 'active' && !!over, bypassed) && exact;
				}
			}
			if (layer.media) {
				const sounding = role === 'active' && !ended;
				const level = sounding ? studioClipLevel(clip, time) : 0;
				if (layer.routed === undefined && this.graph.active) {
					layer.routed = asset?.hasAudio === false ? false : this.graph.attach(clip.id, layer.media);
				}
				if (layer.routed) {
					this.graph.drive(clip.id, clip, level, bypassed);
				} else {
					// Before the first play (or without Web Audio) the element's own volume stands in: it cannot go over 1.
					const heard = studioTrackAudible(project, entry.track) ? Math.min(1, level * (entry.track.volume ?? 1) * master) : 0;
					layer.media.muted = heard <= 0;
					layer.media.volume = heard;
				}
				this.syncMedia(layer.media, clip, at, playing && role === 'active');
			}
		}
		this.setNote(exact ? localize('voltStudio.live', "Live") : localize('voltStudio.approximate', "Live, approximate"));
		this.writeClock();
		this.placeXform(active);
		const renderEnabled = !this.rendering && project.clips.length > 0;
		if (renderEnabled !== this.renderEnabled) {
			this.renderEnabled = renderEnabled;
			this.renderButton.enabled = renderEnabled;
		}
	}

	/**
	 * Places, turns, crops, keys and filters a layer with CSS, and plays its transition. False when
	 * the CSS only approximates the clip. `heldUnder` is the clip coming in over this one (then this
	 * layer is a still under it); `over` says this clip comes in over a held one.
	 */
	private styleLayer(layer: ILayer, clip: IStudioClip, live: boolean, asset: IStudioAsset | undefined, project: IStudioProject, time: number, scale: number, heldUnder: IStudioClip | undefined, over: boolean, bypassed: boolean): boolean {
		const cropping = this.cropClip === clip.id;
		// A control being dragged shows the value it drags, not the keyframes'.
		const placed = live ? clip.transform ?? STUDIO_IDENTITY_TRANSFORM : studioTransformAt(clip, time);
		const t = cropping ? { ...placed, crop: undefined } : placed;
		const fx = studioEffectsCss(bypassed ? studioBypassedEffects(clip.effects) : clip.effects, clip, time, scale);
		const state = heldUnder ? undefined : studioTransitionAt(clip, time);
		const move = studioTransitionCss(state, over);
		const brightness = heldUnder ? studioHeldBrightness(studioTransitionAt(heldUnder, this.session.time)) : move.brightness;
		const q = this.qualityScale;
		const element = layer.element;
		this.put(layer, element, 'opacity', 'opacity', Math.max(0, Math.min(1, t.opacity * fx.opacity * move.opacity)).toFixed(4));
		this.put(layer, element, 'filter', 'filter', brightness < 1 ? `${fx.filter} brightness(${brightness.toFixed(3)})`.trim() : fx.filter);
		this.put(layer, element, 'clip', 'clip-path', move.clipPath);
		this.put(layer, element, 'overflow', 'overflow', cropping ? 'visible' : '');
		const shift = `translate(-50%, -50%) translate(${((t.x + move.dx) * this.stageWidth * q).toFixed(2)}px, ${((t.y + move.dy) * this.stageHeight * q).toFixed(2)}px) rotate(${t.rotate}deg)`;
		const exact = fx.exact && !state && !heldUnder;
		if (layer.kind === 'text' && layer.inner) {
			const text = clip.text;
			const size = t.scale * move.scale;
			this.put(layer, element, 'transform', 'transform', `${shift} scale(${(t.flipH ? -1 : 1) * size}, ${(t.flipV ? -1 : 1) * size})`);
			const words = layer.inner;
			const content = text?.content ?? '';
			if (layer.css.get('content') !== content) {
				layer.css.set('content', content);
				words.textContent = content;
			}
			this.put(layer, words, 'font-size', 'font-size', `${Math.max(4, (text?.size ?? 0.08) * this.stageHeight * q)}px`);
			this.put(layer, words, 'color', 'color', text?.color ?? '#ffffff');
			this.put(layer, words, 'background', 'background', text?.background ?? '');
			this.put(layer, words, 'font-weight', 'font-weight', text?.bold ? '700' : '400');
			this.put(layer, words, 'text-align', 'text-align', text?.align ?? 'center');
			this.put(layer, words, 'font-family', 'font-family', text?.font ?? '');
			layer.boxWidth = layer.boxHeight = 0;
			return exact;
		}
		// The box is laid out at scale 1 and scaled by its transform, so a keyed scale lays nothing out;
		// only while cropping is it laid out at its real size, for the crop frame's handles.
		const frameRatio = project.width / project.height;
		const unit = studioLayerBox(this.sourceRatio(asset, project), frameRatio, { ...t, x: 0, y: 0, scale: 1 });
		const laid = cropping ? t.scale : 1;
		const drawn = (cropping ? 1 : t.scale) * move.scale;
		layer.boxWidth = unit.width * t.scale;
		layer.boxHeight = unit.height * t.scale;
		this.put(layer, element, 'width', 'width', `${(unit.width * laid * 100).toFixed(4)}%`);
		this.put(layer, element, 'height', 'height', `${(unit.height * laid * 100).toFixed(4)}%`);
		this.put(layer, element, 'transform', 'transform', `${shift} scale(${(t.flipH ? -1 : 1) * drawn}, ${(t.flipV ? -1 : 1) * drawn})`);
		const media = layer.inner?.firstElementChild as HTMLElement | null;
		if (media) {
			const crop = studioCropCss(t.crop);
			this.put(layer, media, 'm-width', 'width', crop.width);
			this.put(layer, media, 'm-height', 'height', crop.height);
			this.put(layer, media, 'm-left', 'left', crop.left);
			this.put(layer, media, 'm-top', 'top', crop.top);
		}
		if (layer.vignette) {
			const on = fx.vignette > 0;
			if (layer.vignette.hidden === on) {
				layer.vignette.hidden = !on;
			}
			if (on) {
				// A flat dark ring is how a vignette is drawn, not decoration.
				this.put(layer, layer.vignette, 'vignette', 'background', `radial-gradient(ellipse at center, rgba(0, 0, 0, 0) 45%, rgba(0, 0, 0, ${Math.min(0.95, fx.vignette).toFixed(2)}) 100%)`);
			}
		}
		return exact;
	}

	/** Keeps a media element at the source time its clip shows: playing along, or seeked there while paused. */
	private syncMedia(media: HTMLMediaElement, clip: IStudioClip, time: number, playing: boolean): void {
		if (media.readyState < HTMLMediaElement.HAVE_METADATA) {
			return;
		}
		const wanted = Math.min(studioSourceTime(clip, Math.max(time, clip.start)), Number.isFinite(media.duration) ? Math.max(0, media.duration - 0.02) : Number.MAX_SAFE_INTEGER);
		const rate = Math.min(16, Math.max(0.0625, clip.speed * this._speed));
		if (media.playbackRate !== rate) {
			media.playbackRate = rate;
		}
		if (playing) {
			if (media.paused) {
				if (studioNeedsSeek(media.currentTime, wanted, true)) {
					media.currentTime = wanted;
				}
				media.play().catch(() => undefined);
			} else if (studioNeedsSeek(media.currentTime, wanted, true)) {
				// Drifted from the master clock: taken back.
				media.currentTime = wanted;
			}
			return;
		}
		if (!media.paused) {
			media.pause();
		}
		if (!media.seeking && studioNeedsSeek(media.currentTime, wanted, false)) {
			media.currentTime = wanted;
		}
	}

	//#endregion

	//#region The selected clip's box

	/** The one selected clip, when it is a picture or a text showing now. */
	private boxed(active: readonly IStudioClip[]): IStudioClip | undefined {
		const selected = this.session.selectedClips;
		if (selected.length !== 1) {
			return undefined;
		}
		const clip = selected[0];
		const track = this.session.project.tracks.find(candidate => candidate.id === clip.trackId);
		return track && track.kind !== 'audio' && !track.locked && active.some(candidate => candidate.id === clip.id) ? clip : undefined;
	}

	/** A clip's transform as the monitor draws it now: the dragged one, else the keyed one. */
	private shownTransform(clip: IStudioClip): IStudioTransform {
		const live = this.session.previewClip(clip);
		return live !== clip ? live.transform ?? STUDIO_IDENTITY_TRANSFORM : studioTransformAt(clip, this.session.time);
	}

	private putXform(key: string, property: string, value: string): void {
		if (this.xformCss.get(key) !== value) {
			this.xformCss.set(key, value);
			this.xform.style.setProperty(property, value);
		}
	}

	private placeXform(active: readonly IStudioClip[]): void {
		const clip = this.boxed(active);
		const layer = clip ? this.layers.get(clip.id) : undefined;
		const canCrop = !!clip && !!clip.assetId;
		if (this.cropButton.enabled !== canCrop) {
			this.cropButton.enabled = canCrop;
		}
		this.cropButton.element.classList.toggle('active', !!this.cropClip);
		const show = !!clip && !!layer && layer.kind !== 'audio' && !this.cropClip;
		if (this.xform.hidden === show) {
			this.xform.hidden = !show;
		}
		if (!show || !layer || !clip) {
			return;
		}
		const t = this.shownTransform(clip);
		if (layer.kind === 'text') {
			// A text has no box of its own: the frame around it follows its words.
			const q = this.qualityScale;
			this.putXform('width', 'width', `${(layer.element.offsetWidth * t.scale / q).toFixed(1)}px`);
			this.putXform('height', 'height', `${(layer.element.offsetHeight * t.scale / q).toFixed(1)}px`);
		} else {
			this.putXform('width', 'width', `${(layer.boxWidth * 100).toFixed(4)}%`);
			this.putXform('height', 'height', `${(layer.boxHeight * 100).toFixed(4)}%`);
		}
		this.putXform('transform', 'transform', `translate(-50%, -50%) translate(${(t.x * this.stageWidth).toFixed(2)}px, ${(t.y * this.stageHeight).toFixed(2)}px) rotate(${t.rotate}deg)`);
	}

	private onPointerDown(e: PointerEvent): void {
		if (e.button !== 0 || this.cropClip) {
			return;
		}
		const target = e.target as HTMLElement;
		const onBox = target.closest('.volt-st-xform');
		const active = studioClipsAt(this.session.project, this.session.time);
		if (!onBox) {
			// A click on the picture picks the clip under it (the top one).
			const id = target.closest<HTMLElement>('.volt-st-layer')?.dataset.clip;
			this.session.select(id ? [id] : []);
			if (!id) {
				return;
			}
		}
		const clip = this.boxed(active);
		if (!clip) {
			return;
		}
		e.preventDefault();
		const rect = this.stage.getBoundingClientRect();
		const start = this.shownTransform(clip);
		const layer = this.layers.get(clip.id);
		const centerX = rect.left + (0.5 + start.x) * rect.width;
		const centerY = rect.top + (0.5 + start.y) * rect.height;
		const mode = (target.dataset.mode as 'scale' | 'rotate' | undefined) ?? 'move';
		// Edges are snapped only for a box that stands straight.
		const straight = Math.abs(start.rotate % 180) < 0.01;
		this.drag = {
			pointerId: e.pointerId, mode, clip, start, startX: e.clientX, startY: e.clientY, centerX, centerY,
			startDistance: Math.max(4, Math.hypot(e.clientX - centerX, e.clientY - centerY)),
			startAngle: Math.atan2(e.clientY - centerY, e.clientX - centerX),
			boxWidth: straight ? layer?.boxWidth ?? 0 : 0, boxHeight: straight ? layer?.boxHeight ?? 0 : 0,
		};
		this.stage.setPointerCapture(e.pointerId);
	}

	private dragged(e: PointerEvent, drag: XformDrag): { readonly transform: IStudioTransform; readonly snap?: IStudioSnapMove } {
		const rect = this.stage.getBoundingClientRect();
		const round = (value: number, digits = 4) => Math.round(value * Math.pow(10, digits)) / Math.pow(10, digits);
		switch (drag.mode) {
			case 'scale': return { transform: { ...drag.start, scale: round(Math.min(20, Math.max(0.02, drag.start.scale * Math.hypot(e.clientX - drag.centerX, e.clientY - drag.centerY) / drag.startDistance)), 3) } };
			case 'rotate': {
				let rotate = drag.start.rotate + (Math.atan2(e.clientY - drag.centerY, e.clientX - drag.centerX) - drag.startAngle) * 180 / Math.PI;
				// Shift turns in steps of 15 degrees.
				rotate = e.shiftKey ? Math.round(rotate / 15) * 15 : Math.round(rotate * 10) / 10;
				return { transform: { ...drag.start, rotate: ((rotate + 180) % 360 + 360) % 360 - 180 } };
			}
			default: {
				const x = drag.start.x + (e.clientX - drag.startX) / rect.width;
				const y = drag.start.y + (e.clientY - drag.startY) / rect.height;
				// The frame's centre and edges hold on to a clip that comes near them (Alt lets go).
				const snap = e.altKey ? undefined : studioSnapMove(x, y, drag.boxWidth, drag.boxHeight, SNAP_WITHIN);
				return { transform: { ...drag.start, x: round(Math.min(1, Math.max(-1, snap?.x ?? x))), y: round(Math.min(1, Math.max(-1, snap?.y ?? y))) }, snap };
			}
		}
	}

	private showSnap(snap: IStudioSnapMove | undefined): void {
		const show = (lines: HTMLElement[], at: readonly number[] | undefined) => {
			[0, 0.5, 1].forEach((position, index) => {
				const hidden = !at?.includes(position);
				if (lines[index].hidden !== hidden) {
					lines[index].hidden = hidden;
				}
			});
		};
		show(this.snapLines.vertical, snap?.vertical);
		show(this.snapLines.horizontal, snap?.horizontal);
	}

	private onPointerMove(e: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== e.pointerId) {
			return;
		}
		const next = this.dragged(e, drag);
		this.showSnap(next.snap);
		this.session.setLive({ ...drag.clip, transform: next.transform });
	}

	/** Letting go makes the one operation of the gesture. */
	private async onPointerUp(e: PointerEvent): Promise<void> {
		const drag = this.drag;
		if (!drag || drag.pointerId !== e.pointerId) {
			return;
		}
		this.drag = undefined;
		this.showSnap(undefined);
		if (this.stage.hasPointerCapture(e.pointerId)) {
			this.stage.releasePointerCapture(e.pointerId);
		}
		const next = this.dragged(e, drag).transform;
		const changed = next.x !== drag.start.x || next.y !== drag.start.y || next.scale !== drag.start.scale || next.rotate !== drag.start.rotate;
		if (changed) {
			await this.session.apply([{
				type: 'set_transform', id: drag.clip.id,
				...(drag.mode === 'move' ? { x: next.x, y: next.y } : drag.mode === 'scale' ? { scale: next.scale } : { rotate: next.rotate }),
			}]);
		}
		this.session.setLive(undefined, drag.clip.id);
	}

	//#endregion

	//#region Crop

	toggleCrop(): void {
		const clip = this.cropClip ? undefined : this.boxed(studioClipsAt(this.session.project, this.session.time));
		this.setCropClip(clip?.assetId ? clip.id : undefined);
	}

	private setCropClip(id: string | undefined): void {
		const before = this.qualityScale;
		this.cropStore.clear();
		this.cropOverlay = undefined;
		this.cropClip = id;
		const clip = id ? this.session.project.clips.find(candidate => candidate.id === id) : undefined;
		const layer = id ? this.layers.get(id) : undefined;
		if (clip && layer && layer.kind !== 'audio') {
			// Over the whole, uncropped picture: the layer shows all of its source while cropping.
			const overlay = this.cropStore.add(new VideoCropOverlay(layer.element, (crop, done) => {
				if (done) {
					void this.applyCrop(clip.id, crop);
				}
			}));
			overlay.setPictureRatio(this.sourceRatio(this.session.asset(clip), this.session.project));
			overlay.setCrop(clip.transform?.crop);
			overlay.show(true);
			this.cropOverlay = overlay;
		} else {
			this.cropClip = undefined;
		}
		if (this.qualityScale !== before) {
			this.forgetCss();
			this.layout();
		}
		this.schedule();
	}

	private async applyCrop(id: string, crop: IStudioCrop): Promise<void> {
		const full = crop.x < 0.001 && crop.y < 0.001 && crop.w > 0.999 && crop.h > 0.999;
		await this.session.apply([{ type: 'set_transform', id, crop: full ? null : { x: crop.x, y: crop.y, w: crop.w, h: crop.h } }]);
		const now = this.session.project.clips.find(clip => clip.id === id);
		this.cropOverlay?.setCrop(now?.transform?.crop);
	}

	//#endregion

	//#region The exact frame

	/** Asks the renderer for this frame as the export would draw it, and lays it over the stage until the playhead moves. */
	private async renderFrame(): Promise<void> {
		if (this.rendering) {
			return;
		}
		this.rendering = true;
		this.session.pause();
		const at = this.session.time;
		this.renderEnabled = false;
		this.renderButton.enabled = false;
		this.renderButton.label = localize('voltStudio.renderingFrame', "Rendering");
		try {
			const job = this.session.studio.render(this.session.resource, { kind: 'frame', at, size: RENDER_FRAME_SIZE }, this.chat());
			const result = await job.result;
			if ('error' in result) {
				this.notificationService.warn(result.error);
			} else if (this.session.time === at) {
				const url = result.output.scheme === Schemas.file ? FileAccess.uriToBrowserUri(result.output).with({ query: `t=${Date.now()}` }).toString() : result.output.toString();
				this.rendered.src = url;
				this.rendered.hidden = false;
				this.setNote(localize('voltStudio.renderedAt', "Rendered frame at {0}", this.frames ? studioTimecode(at, this.session.project.fps) : formatStudioTime(at)));
			}
		} catch (err) {
			this.notificationService.warn(err instanceof Error ? err.message : String(err));
		} finally {
			this.rendering = false;
			this.renderButton.label = localize('voltStudio.renderFrame', "Render Frame");
			this.renderEnabled = true;
			this.renderButton.enabled = true;
		}
	}

	//#endregion
}
