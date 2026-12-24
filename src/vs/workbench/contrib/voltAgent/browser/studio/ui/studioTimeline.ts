/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudioTimeline.css';
import { $, addDisposableListener, append, clearNode, EventType, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { extractEditorsDropData } from '../../../../../../platform/dnd/browser/dnd.js';
import { IStudioOp } from '../../../../../services/voltRuntime/common/studio/studioOps.js';
import { formatStudioTime, IStudioAsset, IStudioClip, IStudioKeyframe, IStudioMarker, IStudioTrack, STUDIO_KEYFRAME_PROPS, STUDIO_TRANSITIONS, studioClipEnd, studioFrameTime, StudioKeyframeProp, studioKeyframeValue, studioSnapTimes, studioTrackAudible, StudioTrackKind, StudioTransitionType } from '../../../../../services/voltRuntime/common/studio/studioProject.js';
import { IStudioPending } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton } from '../../chrome/voltButton.js';
import { IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../../ui/menu/voltMenu.js';
import { StudioActions } from './studioActions.js';
import { IStudioMovePlan, IStudioSnapOptions, IStudioTimeScale, IStudioTrimPlan, planStudioMove, planStudioTrim, studioFitZoom, studioMoveOps, studioSplitOps, studioTimeToX, studioTrimOp, studioXToTime, studioZoomScroll } from './studioGeometry.js';
import { StudioMedia } from './studioMedia.js';
import { StudioSession } from './studioSession.js';
import { drawStudioClipSound, drawStudioFades, drawStudioRuler } from './studioTimelineDraw.js';
import { IStudioTrackHeaderHost, StudioTrackHeader, StudioTrackToggle } from './studioTimelineHeader.js';
import { planStudioRoll, planStudioSlide, planStudioSlip, studioAdjacentCut, studioCutTimes, studioDelta, studioKeyframeBase, studioKeyframeLaneProp, studioKeysAdded, studioKeysMoved, studioKeysRemoved, studioMarqueeHits, studioNeighbours, studioNudgeOps, studioPasteOps, studioVolumeDb, studioWithGroups } from './studioTimelineMath.js';

export const STUDIO_ASSET_MIME = 'application/x-volt-studio-asset';

const RULER_HEIGHT = 26;
const PAD = 8;
const HEADER_WIDTH = 204;
const HEADER_WIDTH_COMPACT = 96;
/** Below these widths the toolbar drops its labels, then folds its secondary groups into More. */
const WIDTH_MID = 780;
const WIDTH_COMPACT = 640;
const MAX_PIXELS_PER_SECOND = 30 * 16;
const SNAP_PIXELS = 8;
const DRAG_THRESHOLD = 3;
const ZOOM_STEP = 1.5;
const LANE_HEIGHTS: Readonly<Record<StudioTrackKind, number>> = { video: 64, overlay: 44, text: 32, audio: 56 };
const MIN_LANE_HEIGHT = 24;
const MAX_LANE_HEIGHT = 240;
/** The strip along a clip's top that carries its name; a clip shorter than `TITLE_MIN_CLIP` has none. */
const TITLE_HEIGHT = 15;
const TITLE_MIN_CLIP = 30;
/** How near a clip's edge a right-click counts as on the cut, in pixels. */
const CUT_PIXELS = 10;
const MARKER_COLORS: readonly string[] = ['#d6a84f', '#e5534b', '#4fb8a6', '#5b9bd8', '#9b83d6', '#9aa0a6'];

type StudioTool = 'select' | 'blade' | 'ripple' | 'roll' | 'slip' | 'slide';

interface IRowView {
	readonly row: HTMLElement;
	readonly lane: HTMLElement;
	readonly header: StudioTrackHeader;
	track: IStudioTrack;
	/** Where the row is among the rows, in pixels, without reading layout. */
	top: number;
	height: number;
}

interface IClipView {
	readonly element: HTMLElement;
	readonly canvas: HTMLCanvasElement;
	readonly name: HTMLElement;
	readonly badges: HTMLElement;
	readonly pill: HTMLElement;
	readonly tag: HTMLElement;
	readonly actions: HTMLElement;
	/** Handles made only for the clips that need them: fades, the volume line, transitions, the keyframe lane. */
	readonly parts: Map<string, HTMLElement>;
	readonly store: DisposableStore;
	clip: IStudioClip;
	/** The clip as a drag would make it: drawn in place of `clip` until the drag ends. */
	live: IStudioClip | undefined;
	/** A dragged clip's lift to another lane, in pixels. */
	dy: number;
	pending: IStudioPending | undefined;
	trackId: string;
	kind: StudioTrackKind;
	/** What is on the canvas, where the element is, and what the parts were placed for: each redone only when it changes. */
	drawn: string;
	placed: string;
	partsKey: string;
	hidden: boolean;
	height: number;
}

type Drag =
	| { readonly kind: 'scrub'; readonly pointerId: number }
	| { readonly kind: 'range'; readonly pointerId: number; readonly from: number }
	| { readonly kind: 'marquee'; readonly pointerId: number; readonly fromTime: number; readonly fromY: number; readonly startX: number; readonly startY: number; readonly base: readonly string[]; started: boolean }
	| { readonly kind: 'move'; readonly pointerId: number; readonly anchor: string; readonly ids: readonly string[]; readonly startX: number; readonly startY: number; started: boolean; plan?: IStudioMovePlan }
	| { readonly kind: 'trim'; readonly pointerId: number; readonly clip: IStudioClip; readonly edge: 'start' | 'end'; readonly ripple: boolean; plan?: IStudioTrimPlan }
	| { readonly kind: 'roll'; readonly pointerId: number; readonly earlier: IStudioClip; readonly later: IStudioClip; at?: number }
	| { readonly kind: 'slip'; readonly pointerId: number; readonly clip: IStudioClip; readonly startX: number; by: number }
	| { readonly kind: 'slide'; readonly pointerId: number; readonly clip: IStudioClip; readonly startX: number; by: number }
	| { readonly kind: 'fade'; readonly pointerId: number; readonly clip: IStudioClip; readonly edge: 'in' | 'out'; seconds?: number }
	| { readonly kind: 'volume'; readonly pointerId: number; readonly clip: IStudioClip; readonly startY: number; readonly reach: number; volume?: number }
	| { readonly kind: 'transition'; readonly pointerId: number; readonly clip: IStudioClip; readonly edge: 'in' | 'out'; seconds?: number }
	| { readonly kind: 'key'; readonly pointerId: number; readonly clip: IStudioClip; readonly prop: StudioKeyframeProp; readonly index: number; readonly startX: number; keys?: IStudioKeyframe[] };

interface IBounds {
	readonly ruler: DOMRect;
	readonly rows: DOMRect;
	readonly root: DOMRect;
}

interface IColors {
	readonly ink: string;
	readonly mono: string;
	readonly audio: string;
	readonly red: string;
}

const PART_CLASSES: Readonly<Record<string, string>> = {
	'fade-in': '.volt-stl-fade.in', 'fade-out': '.volt-stl-fade.out', 'vol': '.volt-stl-vol',
	'trans-in': '.volt-stl-trans.in', 'trans-out': '.volt-stl-trans.out', 'kf-lane': '.volt-stl-kf',
};

/**
 * Studio's timeline: a toolbar (transport, edit tools, zoom), a ruler, and under it track headers
 * beside lanes of clips, over one time axis that zooms and scrolls. Clips are elements kept by id;
 * their filmstrips and waveforms are drawn on canvases for the part in view only, from media the
 * whole tab shares. Everything that follows time or a drag moves by transform: a playing playhead
 * touches nothing but itself and the timecode. A drag shows the edit live on the clips and makes
 * its operations once, on release. Waiting proposals and what an agent is working on are drawn on
 * the clips.
 */
export class StudioTimeline extends Disposable implements IStudioTrackHeaderHost {

	readonly element: HTMLElement;
	/** The Studio tab's own element: it holds the focus, so the keys are read there. */
	private readonly keyRoot: HTMLElement;
	private readonly tools: HTMLElement;
	private readonly body: HTMLElement;
	private readonly corner: HTMLElement;
	private readonly rulerBox: HTMLElement;
	private readonly ruler: HTMLCanvasElement;
	private readonly rulerMarks: HTMLElement;
	private readonly rangeEl: HTMLElement;
	private readonly rangeLanes: HTMLElement;
	private readonly rows: HTMLElement;
	private readonly marquee: HTMLElement;
	private readonly playhead: HTMLElement;
	private readonly guide: HTMLElement;
	private readonly readoutEl: HTMLElement;
	private readonly scrollbar: HTMLElement;
	private readonly spacer: HTMLElement;
	private readonly empty: HTMLElement;
	private timeNow!: Text;
	private timeTotal!: HTMLElement;
	private playButton!: Button;
	private snapButton!: Button;
	private splitButton!: Button;
	private deleteButton!: Button;
	private askButton!: Button;
	private moreButton!: Button;
	private readonly toolButtons = new Map<StudioTool, Button>();

	private readonly rowViews = new Map<string, IRowView>();
	private readonly clipViews = new Map<string, IClipView>();
	private readonly laneHeights = new Map<string, number>();
	private rowOrder = '';
	private headerWidth = HEADER_WIDTH;
	private viewWidth = 0;
	private zoomLevel = 0;
	private fitted = true;
	private scroll = 0;
	private rowsScrollTop = 0;
	private rowsHeight = 0;
	private tool: StudioTool = 'select';
	private drag: Drag | undefined;
	private dragBounds: IBounds | undefined;
	private guideTime: number | undefined;
	private busy = new Map<string, string>();
	private colors: IColors | undefined;
	private rulerDrawn = '';
	private playheadAt = Number.NaN;
	private timeText = '';
	/** Whether the keys are the timeline's: the pointer was last pressed in it. */
	private active = false;
	private clipboard: IStudioClip[] = [];
	private kfProp: StudioKeyframeProp | undefined;
	private selectedKey: { readonly clipId: string; readonly prop: StudioKeyframeProp; readonly t: number } | undefined;
	private shuttleRate = 0;
	private editingMarker: string | undefined;
	private readonly frame = this._register(new MutableDisposable<IDisposable>());
	private readonly activityTimer = this._register(new MutableDisposable<IDisposable>());
	private readonly menu = this._register(new MutableDisposable<IDisposable>());
	private readonly popover = this._register(new MutableDisposable<IDisposable>());
	private readonly shuttleLoop = this._register(new MutableDisposable<IDisposable>());

	constructor(
		parent: HTMLElement,
		private readonly session: StudioSession,
		private readonly media: StudioMedia,
		private readonly actions: StudioActions,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.element = append(parent, $('.volt-st-timeline.volt-stl.tool-select'));
		this.element.tabIndex = -1;
		this.keyRoot = this.element.closest<HTMLElement>('.volt-studio') ?? this.element;
		this.tools = append(this.element, $('.volt-stl-tools'));
		this.buildTools();
		this.body = append(this.element, $('.volt-stl-body'));
		const rulerRow = append(this.body, $('.volt-stl-ruler-row'));
		this.corner = append(rulerRow, $('.volt-stl-corner'));
		this.buildCorner();
		this.rulerBox = append(rulerRow, $('.volt-stl-ruler'));
		this.ruler = append(this.rulerBox, $('canvas')) as HTMLCanvasElement;
		this.rangeEl = append(this.rulerBox, $('.volt-stl-range'));
		this.rangeEl.hidden = true;
		this.rulerMarks = append(this.rulerBox, $('.volt-stl-marks'));
		this.rows = append(this.body, $('.volt-stl-rows'));
		this.empty = append(this.rows, $('.volt-stl-empty'));
		this.empty.textContent = localize('voltStudio.emptyTimeline', "Drop media here, or ask the agent to build the edit.");
		this.marquee = append(this.rows, $('.volt-stl-marquee'));
		this.marquee.hidden = true;
		// What lies over the lanes (the range, the snap guide, the playhead) lives in one box that ends
		// where the headers begin: none of it can be drawn over them.
		const over = append(this.body, $('.volt-stl-over'));
		this.rangeLanes = append(over, $('.volt-stl-range-lanes'));
		this.rangeLanes.hidden = true;
		this.guide = append(over, $('.volt-stl-guide'));
		this.guide.hidden = true;
		this.playhead = append(over, $('.volt-stl-playhead'));
		append(this.playhead, $('.volt-stl-playhead-cap'));
		this.readoutEl = append(this.element, $('.volt-stl-readout'));
		this.readoutEl.hidden = true;
		this.scrollbar = append(this.element, $('.volt-stl-scroll'));
		this.spacer = append(this.scrollbar, $('.volt-stl-scroll-spacer'));

		this._register(addDisposableListener(this.rulerBox, EventType.POINTER_DOWN, (e: PointerEvent) => this.onRulerDown(e)));
		this._register(addDisposableListener(this.rulerBox, EventType.DBLCLICK, (e: MouseEvent) => this.onRulerDoubleClick(e)));
		this._register(addDisposableListener(this.rows, EventType.POINTER_DOWN, (e: PointerEvent) => this.onRowsDown(e)));
		for (const target of [this.rulerBox, this.rows]) {
			this._register(addDisposableListener(target, EventType.POINTER_MOVE, (e: PointerEvent) => this.onPointerMove(e)));
			this._register(addDisposableListener(target, EventType.POINTER_UP, (e: PointerEvent) => void this.onPointerUp(e, target)));
			this._register(addDisposableListener(target, 'pointercancel', (e: PointerEvent) => this.cancelDrag(e.pointerId, target)));
		}
		this._register(addDisposableListener(this.rows, EventType.POINTER_LEAVE, () => {
			if (!this.drag) {
				this.showGuide(undefined);
			}
		}));
		this._register(addDisposableListener(this.body, EventType.CONTEXT_MENU, (e: MouseEvent) => this.onContextMenu(e)));
		this._register(addDisposableListener(this.body, 'wheel', (e: WheelEvent) => this.onWheel(e), { passive: false }));
		this._register(addDisposableListener(this.scrollbar, 'scroll', () => {
			if (Math.abs(this.scrollbar.scrollLeft - this.scroll) > 0.5) {
				this.scroll = this.scrollbar.scrollLeft;
				this.invalidate();
			}
		}));
		this._register(addDisposableListener(this.rows, 'scroll', () => {
			this.rowsScrollTop = this.rows.scrollTop;
			this.invalidate();
		}));
		this._register(addDisposableListener(this.rows, 'dragover', (e: DragEvent) => this.onDragOver(e)));
		this._register(addDisposableListener(this.rows, 'drop', (e: DragEvent) => void this.onDrop(e)));

		// The keys are the timeline's while the pointer was last pressed in it. They are read on the
		// Studio tab's own element, before its handler: that element is the one that holds the focus.
		const keyRoot = this.keyRoot;
		this._register(addDisposableListener(keyRoot, EventType.POINTER_DOWN, (e: PointerEvent) => {
			this.active = this.element.contains(e.target as Node);
			this.element.classList.toggle('active', this.active);
		}, true));
		this._register(addDisposableListener(this.element, EventType.FOCUS_IN, () => {
			this.active = true;
			this.element.classList.add('active');
		}));
		this._register(addDisposableListener(keyRoot, EventType.KEY_DOWN, (e: KeyboardEvent) => this.onKeyDown(e, keyRoot), true));

		this._register(session.onDidChangeState(() => this.onState()));
		this._register(session.onDidChangeSelection(() => this.onSelection()));
		this._register(session.onDidChangeTime(() => this.onTime()));
		this._register(session.onDidChangePlaying(() => this.onPlaying()));
		this._register(session.onDidChangeRange(() => {
			this.placeRange();
			this.updateEnabled();
		}));
		this._register(media.onDidUpdate(assetId => {
			for (const view of this.clipViews.values()) {
				if (view.clip.assetId === assetId) {
					view.drawn = '';
				}
			}
			this.invalidate();
		}));
		this._register(session.studio.onDidChangeActivity(resource => {
			if (isEqual(resource, session.resource)) {
				this.onActivity();
			}
		}));
		this._register(toDisposable(() => {
			for (const view of this.clipViews.values()) {
				view.store.dispose();
			}
			for (const view of this.rowViews.values()) {
				view.header.dispose();
			}
		}));
		this.onState();
		this.onPlaying();
	}

	//#region Toolbar

	private icon(parent: HTMLElement, label: string, tooltip: string, shortcut: string | undefined, run: () => void, store: DisposableStore = this._store): Button {
		const button = store.add(createVoltButton(parent, 'ghost', { supportIcons: true, ariaLabel: tooltip }));
		button.label = label;
		button.element.classList.add('volt-stl-btn');
		setAgentTooltip(button.element, tooltip, shortcut);
		store.add(button.onDidClick(run));
		return button;
	}

	private buildTools(): void {
		const transport = append(this.tools, $('.volt-stl-group.transport'));
		this.icon(transport, '$(chevron-left)', localize('voltStudio.prevFrame', "Previous Frame"), String.fromCharCode(0x2190), () => this.session.step(-1));
		this.playButton = this.icon(transport, '$(play)', localize('voltStudio.play', "Play"), localize('voltStudio.space', "Space"), () => this.togglePlay());
		this.icon(transport, '$(chevron-right)', localize('voltStudio.nextFrame', "Next Frame"), String.fromCharCode(0x2192), () => this.session.step(1));
		const time = append(transport, $('.volt-stl-time'));
		this.timeNow = time.ownerDocument.createTextNode('');
		append(time, $('span.volt-stl-time-now')).appendChild(this.timeNow);
		this.timeTotal = append(time, $('span.volt-stl-time-total'));

		// The edit tools, as one segmented strip lettered by their keys.
		const tools = append(this.tools, $('.volt-stl-group.volt-stl-seg'));
		tools.setAttribute('role', 'radiogroup');
		tools.setAttribute('aria-label', localize('voltStudio.tools', "Edit tool"));
		const tool = (id: StudioTool, key: string, tooltip: string) => {
			const button = this.icon(tools, key, tooltip, key, () => this.setTool(id));
			button.element.classList.add('volt-stl-tool');
			button.element.setAttribute('role', 'radio');
			this.toolButtons.set(id, button);
		};
		tool('select', 'V', localize('voltStudio.toolSelect', "Select: move clips, drag an edge to trim, drag over empty lane to select several"));
		tool('blade', 'B', localize('voltStudio.toolBlade', "Blade: click a clip to cut it there"));
		tool('ripple', 'R', localize('voltStudio.toolRipple', "Ripple trim: drag an edge, and what follows on the track moves with it"));
		tool('roll', 'N', localize('voltStudio.toolRoll', "Roll: drag a cut between two clips, one grows as the other shrinks"));
		tool('slip', 'Y', localize('voltStudio.toolSlip', "Slip: drag a clip to change which part of its media it shows"));
		tool('slide', 'U', localize('voltStudio.toolSlide', "Slide: drag a clip between its neighbours"));

		const edit = append(this.tools, $('.volt-stl-group.secondary'));
		this.splitButton = this.icon(edit, '$(split-horizontal)', localize('voltStudio.split', "Split at Playhead"), 'S', () => void this.actions.split());
		this.deleteButton = this.icon(edit, '$(trash)', localize('voltStudio.delete', "Delete (Shift: close the gap)"), String.fromCharCode(0x232b), () => void this.actions.remove(false));
		this.icon(edit, '$(symbol-string)', localize('voltStudio.addText', "Add Text at Playhead"), 'T', () => void this.actions.addText());
		this.icon(edit, '$(bookmark)', localize('voltStudio.addMarker', "Add Marker at Playhead"), 'M', () => void this.actions.addMarker());

		const snap = append(this.tools, $('.volt-stl-group'));
		this.snapButton = this.icon(snap, '$(magnet)', localize('voltStudio.snap', "Snap to Edges, Playhead and Markers (hold Alt to turn off for one drag)"), undefined, () => this.toggleSnap());
		this.snapButton.element.classList.toggle('on', this.session.snapping);

		const zoom = append(this.tools, $('.volt-stl-group.secondary'));
		this.icon(zoom, '$(zoom-out)', localize('voltStudio.zoomOut', "Zoom Out"), '-', () => this.zoom(1 / ZOOM_STEP));
		this.icon(zoom, '$(zoom-in)', localize('voltStudio.zoomIn', "Zoom In"), '+', () => this.zoom(ZOOM_STEP));
		this.icon(zoom, '$(screen-full)', localize('voltStudio.fit', "Fit the Whole Timeline"), localize('voltStudio.fitKey', "Shift Z"), () => this.fit());

		const right = append(this.tools, $('.volt-stl-group.end'));
		this.moreButton = this.icon(right, '$(ellipsis)', localize('voltStudio.more', "More Timeline Actions"), undefined, () => this.showMore());
		this.moreButton.element.classList.add('volt-stl-more');
		this.askButton = this._register(createVoltButton(right, 'ghost', { supportIcons: true, ariaLabel: localize('voltStudio.askSelection', "Ask About Selection") }));
		this.askButton.label = `$(comment-discussion) ${localize('voltStudio.askSelection', "Ask About Selection")}`;
		this.askButton.element.classList.add('volt-stl-ask');
		setAgentTooltip(this.askButton.element, localize('voltStudio.askTip', "Point the chat at what is selected (clips or the ruler's range), then type what you want done"));
		this._register(this.askButton.onDidClick(() => void this.actions.askAboutSelection()));
		this.setTool('select');
	}

	/** What the toolbar folds away when it is narrow. */
	private showMore(): void {
		type Pick = 'split' | 'delete' | 'ripple' | 'text' | 'marker' | 'in' | 'out' | 'fit';
		const any = this.session.selectedClips.length > 0 || !!this.session.range;
		this.menu.value = showVoltMenu<Pick>(this.contextViewService, {
			anchor: this.moreButton.element,
			position: 'above',
			align: 'right',
			width: 230,
			ariaLabel: localize('voltStudio.more', "More Timeline Actions"),
			sections: [
				{
					id: 'edit', items: [
						{ id: 'split', label: localize('voltStudio.split', "Split at Playhead"), keybinding: 'S', data: 'split' },
						{ id: 'delete', label: localize('voltStudio.deleteShort', "Delete"), keybinding: String.fromCharCode(0x232b), disabled: !any, data: 'delete' },
						{ id: 'ripple', label: localize('voltStudio.rippleDelete', "Ripple Delete"), keybinding: `${String.fromCharCode(0x21e7)}${String.fromCharCode(0x232b)}`, disabled: !any, data: 'ripple' },
					]
				},
				{
					id: 'add', items: [
						{ id: 'text', label: localize('voltStudio.addText', "Add Text at Playhead"), keybinding: 'T', data: 'text' },
						{ id: 'marker', label: localize('voltStudio.addMarker', "Add Marker at Playhead"), keybinding: 'M', data: 'marker' },
						{ id: 'in', label: localize('voltStudio.setIn', "Set In at Playhead"), keybinding: 'I', data: 'in' },
						{ id: 'out', label: localize('voltStudio.setOut', "Set Out at Playhead"), keybinding: 'O', data: 'out' },
					]
				},
				{ id: 'view', items: [{ id: 'fit', label: localize('voltStudio.fit', "Fit the Whole Timeline"), keybinding: `${String.fromCharCode(0x21e7)}Z`, data: 'fit' }] },
			],
			onPick: item => {
				switch (item.data) {
					case 'split': void this.actions.split(); break;
					case 'delete': void this.actions.remove(false); break;
					case 'ripple': void this.actions.remove(true); break;
					case 'text': void this.actions.addText(); break;
					case 'marker': void this.actions.addMarker(); break;
					case 'in': this.setIn(this.session.time); break;
					case 'out': this.setOut(this.session.time); break;
					case 'fit': this.fit(); break;
				}
			},
		});
	}

	toggleSnap(): void {
		this.session.snapping = !this.session.snapping;
		this.snapButton.element.classList.toggle('on', this.session.snapping);
		this.refocus();
	}

	/** A clicked button gives the focus back, so Space plays instead of pressing it again. */
	private refocus(): void {
		const focused = this.element.ownerDocument.activeElement;
		if (this.keyRoot && isHTMLElement(focused) && focused.classList.contains('volt-button') && this.element.contains(focused)) {
			this.keyRoot.focus({ preventScroll: true });
		}
	}

	private setTool(tool: StudioTool): void {
		this.element.classList.remove(`tool-${this.tool}`);
		this.tool = tool;
		this.element.classList.add(`tool-${tool}`);
		for (const [id, button] of this.toolButtons) {
			button.element.classList.toggle('on', id === tool);
			button.element.setAttribute('aria-checked', String(id === tool));
		}
		this.refocus();
		this.showGuide(undefined);
	}

	private buildCorner(): void {
		const add = this._register(createVoltButton(this.corner, 'ghost', { supportIcons: true, ariaLabel: localize('voltStudio.addTrackTip', "Add Track") }));
		add.label = `$(add) ${localize('voltStudio.addTrack', "Track")}`;
		add.element.classList.add('volt-stl-add-track');
		setAgentTooltip(add.element, localize('voltStudio.addTrackTip', "Add Track"));
		this._register(add.onDidClick(() => {
			const kinds: readonly { readonly id: StudioTrackKind; readonly label: string }[] = [
				{ id: 'video', label: localize('voltStudio.trackVideo', "Video Track") },
				{ id: 'overlay', label: localize('voltStudio.trackOverlay', "Overlay Track") },
				{ id: 'text', label: localize('voltStudio.trackText', "Text Track") },
				{ id: 'audio', label: localize('voltStudio.trackAudio', "Audio Track") },
			];
			this.menu.value = showVoltMenu<StudioTrackKind>(this.contextViewService, {
				anchor: add.element,
				position: 'above',
				align: 'left',
				width: 200,
				ariaLabel: localize('voltStudio.addTrackTip', "Add Track"),
				sections: [{ id: 'kinds', items: kinds.map(kind => ({ id: kind.id, label: kind.label, data: kind.id })) }],
				onPick: item => void this.actions.addTrack(item.data),
			});
		}));
	}

	/** Split, Delete and Ask are bright only when there is something for them to act on. */
	private updateEnabled(): void {
		const any = this.session.selectedClips.length > 0 || !!this.session.range;
		this.deleteButton.enabled = any;
		this.splitButton.enabled = this.session.project.clips.length > 0;
		this.askButton.enabled = any;
		this.askButton.element.classList.toggle('idle', !any);
	}

	//#endregion

	//#region Scale

	private get scale(): IStudioTimeScale {
		return { pixelsPerSecond: this.zoomLevel, scroll: this.scroll, pad: PAD };
	}

	/** How many seconds the axis is long: the project and room after it to drop things. */
	private get axisSeconds(): number {
		return Math.max(this.session.duration * 1.15 + 2, this.zoomLevel ? (this.viewWidth - 2 * PAD) / this.zoomLevel : 0);
	}

	private x(time: number): number {
		return studioTimeToX(time, this.scale);
	}

	private bounds(): IBounds {
		return this.dragBounds ?? { ruler: this.rulerBox.getBoundingClientRect(), rows: this.rows.getBoundingClientRect(), root: this.element.getBoundingClientRect() };
	}

	private timeAt(clientX: number): number {
		return studioXToTime(clientX - this.bounds().ruler.left, this.scale);
	}

	private setScroll(scroll: number): void {
		const length = Math.round(this.axisSeconds * this.zoomLevel + 2 * PAD);
		const next = Math.min(Math.max(0, scroll), Math.max(0, length - this.viewWidth));
		this.scroll = next;
		const width = `${length}px`;
		if (this.spacer.style.width !== width) {
			this.spacer.style.width = width;
		}
		if (Math.abs(this.scrollbar.scrollLeft - next) > 0.5) {
			this.scrollbar.scrollLeft = next;
		}
		this.invalidate();
	}

	zoom(factor: number, anchorX?: number): void {
		if (!this.viewWidth) {
			return;
		}
		const fit = studioFitZoom(this.session.duration || 10, this.viewWidth, PAD);
		const playheadX = this.x(this.session.time);
		const anchor = anchorX ?? (playheadX >= 0 && playheadX <= this.viewWidth ? playheadX : this.viewWidth / 2);
		const next = Math.min(Math.max(this.zoomLevel * factor, fit * 0.5), Math.max(fit, MAX_PIXELS_PER_SECOND));
		const scroll = studioZoomScroll(anchor, this.scale, next);
		this.zoomLevel = next;
		this.fitted = false;
		this.setScroll(scroll);
	}

	fit(): void {
		this.fitted = true;
		this.layout();
	}

	layout(): void {
		const width = this.element.clientWidth;
		if (!width) {
			return;
		}
		const compact = width < WIDTH_COMPACT;
		this.element.classList.toggle('compact', compact);
		this.element.classList.toggle('mid', width < WIDTH_MID);
		this.headerWidth = compact ? HEADER_WIDTH_COMPACT : HEADER_WIDTH;
		this.element.style.setProperty('--volt-stl-header', `${this.headerWidth}px`);
		this.viewWidth = Math.max(40, width - this.headerWidth);
		if (this.fitted || !this.zoomLevel) {
			this.zoomLevel = studioFitZoom(this.session.duration || 10, this.viewWidth, PAD);
			this.scroll = 0;
		}
		const window = getWindow(this.element);
		const ratio = window.devicePixelRatio || 1;
		this.ruler.width = Math.round(this.viewWidth * ratio);
		this.ruler.height = Math.round(RULER_HEIGHT * ratio);
		this.ruler.style.width = `${this.viewWidth}px`;
		this.rowsHeight = this.rows.clientHeight;
		this.rowsScrollTop = this.rows.scrollTop;
		this.colors = this.readColors();
		this.rulerDrawn = '';
		this.playheadAt = Number.NaN;
		for (const view of this.clipViews.values()) {
			view.drawn = '';
			view.partsKey = '';
		}
		this.setScroll(this.scroll);
	}

	/** The inks the canvases draw with, read from the theme once per layout. */
	private readColors(): IColors {
		const window = getWindow(this.element);
		const style = window.getComputedStyle(this.element);
		return {
			ink: style.color || '#cccccc',
			mono: window.getComputedStyle(this.timeTotal).fontFamily || 'monospace',
			audio: style.getPropertyValue('--volt-stl-audio').trim() || '#4fa89a',
			red: style.getPropertyValue('--volt-stl-red').trim() || '#e5534b',
		};
	}

	private onWheel(e: WheelEvent): void {
		if (e.ctrlKey || e.metaKey) {
			e.preventDefault();
			this.zoom(Math.exp(-e.deltaY * 0.0035), e.clientX - this.bounds().ruler.left);
			return;
		}
		// Sideways, with Shift, or when the tracks all fit: along the time axis. Else the tracks scroll.
		const tall = this.rows.scrollHeight > this.rows.clientHeight + 1;
		if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey || !tall) {
			e.preventDefault();
			this.fitted = false;
			this.setScroll(this.scroll + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
		}
	}

	//#endregion

	//#region State to elements

	laneHeight(trackId: string): number {
		const kind = this.rowViews.get(trackId)?.track.kind ?? this.session.view.tracks.find(track => track.id === trackId)?.kind ?? 'video';
		return this.laneHeights.get(trackId) ?? LANE_HEIGHTS[kind];
	}

	private onState(): void {
		const project = this.session.view;
		// Tracks: the top layer is the top row.
		const tracks = [...project.tracks].reverse();
		const seen = new Set<string>();
		const groups = [...new Set(tracks.map(track => track.group).filter((group): group is string => !!group))];
		this.element.classList.toggle('grouped', groups.length > 0);
		tracks.forEach((track, index) => {
			seen.add(track.id);
			let view = this.rowViews.get(track.id);
			if (!view) {
				view = this.createRow(track);
				this.rowViews.set(track.id, view);
			}
			view.track = track;
			view.header.update(track, track.group ? { index: groups.indexOf(track.group), first: tracks[index - 1]?.group !== track.group, last: tracks[index + 1]?.group !== track.group } : undefined);
			view.row.classList.toggle('locked', !!track.locked);
			view.row.classList.toggle('off', !!track.hidden || (track.kind === 'audio' && !studioTrackAudible(project, track)));
		});
		for (const [id, view] of this.rowViews) {
			if (!seen.has(id)) {
				view.header.dispose();
				view.row.remove();
				this.rowViews.delete(id);
				this.laneHeights.delete(id);
			}
		}
		const order = tracks.map(track => track.id).join('\n');
		if (order !== this.rowOrder) {
			this.rowOrder = order;
			for (const track of tracks) {
				this.rows.appendChild(this.rowViews.get(track.id)!.row);
			}
		}
		this.measureRows();
		this.empty.hidden = project.clips.length > 0;

		// Clips, by id.
		const kinds = new Map(project.tracks.map(track => [track.id, track.kind]));
		const present = new Set<string>();
		for (const clip of project.clips) {
			const row = this.rowViews.get(clip.trackId);
			if (!row) {
				continue;
			}
			present.add(clip.id);
			let view = this.clipViews.get(clip.id);
			if (!view) {
				view = this.createClip(clip);
				this.clipViews.set(clip.id, view);
			}
			const pending = this.session.pending.get(clip.id);
			if (view.element.parentElement !== row.lane) {
				row.lane.appendChild(view.element);
				view.placed = '';
			}
			if (view.clip !== clip || view.pending !== pending || view.trackId !== clip.trackId || !view.name.textContent) {
				this.updateClip(view, clip, pending, kinds.get(clip.trackId) ?? 'video');
			}
			// A lock or a neighbour may have changed what the clip's handles can do.
			view.partsKey = '';
		}
		for (const [id, view] of this.clipViews) {
			if (!present.has(id)) {
				view.store.dispose();
				view.element.remove();
				this.clipViews.delete(id);
			}
		}
		if (this.selectedKey && !this.session.project.clips.some(clip => clip.id === this.selectedKey!.clipId)) {
			this.selectedKey = undefined;
		}
		this.buildMarkers();
		this.onSelection();
		this.onActivity();
		if (this.fitted && this.viewWidth) {
			this.zoomLevel = studioFitZoom(this.session.duration || 10, this.viewWidth, PAD);
		}
		if (this.viewWidth) {
			this.setScroll(this.scroll);
		}
		this.timeTotal.textContent = formatStudioTime(this.session.duration);
		this.renderTime();
	}

	private createRow(track: IStudioTrack): IRowView {
		const row = $('.volt-stl-row');
		row.dataset.track = track.id;
		row.classList.add(`kind-${track.kind}`);
		const header = new StudioTrackHeader(row, track, this);
		const lane = append(row, $('.volt-stl-lane'));
		const height = this.laneHeights.get(track.id) ?? LANE_HEIGHTS[track.kind];
		row.style.height = `${height}px`;
		header.setHeight(height);
		return { row, lane, header, track, top: 0, height };
	}

	/** Where each row is, from the heights the timeline itself gave them. */
	private measureRows(): void {
		let top = 0;
		for (const id of this.rowOrder ? this.rowOrder.split('\n') : []) {
			const view = this.rowViews.get(id);
			if (view) {
				view.top = top;
				view.height = this.laneHeights.get(id) ?? LANE_HEIGHTS[view.track.kind];
				top += view.height;
			}
		}
	}

	private createClip(clip: IStudioClip): IClipView {
		const store = new DisposableStore();
		const element = $('.volt-stl-clip');
		element.dataset.clip = clip.id;
		const canvas = append(element, $('canvas.volt-stl-clip-canvas')) as HTMLCanvasElement;
		const title = append(element, $('.volt-stl-clip-title'));
		const name = append(title, $('span.volt-stl-clip-name'));
		const pill = append(title, $('span.volt-stl-pill'));
		pill.hidden = true;
		const badges = append(title, $('span.volt-stl-clip-badges'));
		append(element, $('.volt-stl-trim.start')).dataset.part = 'trim-start';
		append(element, $('.volt-stl-trim.end')).dataset.part = 'trim-end';
		const tag = append(element, $('.volt-stl-clip-tag'));
		tag.hidden = true;
		const actions = append(element, $('.volt-stl-clip-actions'));
		actions.hidden = true;
		return { element, canvas, name, badges, pill, tag, actions, parts: new Map(), store, clip, live: undefined, dy: 0, pending: undefined, trackId: '', kind: 'video', drawn: '', placed: '', partsKey: '', hidden: false, height: 0 };
	}

	private clipName(clip: IStudioClip): string {
		return clip.label ?? clip.text?.content ?? this.session.asset(clip)?.name ?? clip.id;
	}

	private updateClip(view: IClipView, clip: IStudioClip, pending: IStudioPending | undefined, kind: StudioTrackKind): void {
		const asset = this.session.asset(clip);
		view.clip = clip;
		view.live = undefined;
		view.dy = 0;
		view.trackId = clip.trackId;
		view.kind = kind;
		view.drawn = '';
		view.placed = '';
		view.partsKey = '';
		const element = view.element;
		const made = clip.origin === 'agent' || clip.origin === 'generated';
		element.className = `volt-stl-clip kind-${kind}${asset?.kind === 'image' ? ' image' : ''}${!asset ? ' text' : ''}${made ? ' by-agent' : ''}${pending ? ` pending pending-${pending.kind}` : ''}${this.session.selection.has(clip.id) ? ' selected' : ''}${this.busy.has(clip.id) ? ' busy' : ''}${view.height && view.height < TITLE_MIN_CLIP ? ' short' : ''}`;
		const name = this.clipName(clip);
		view.name.textContent = name;
		// What is on the clip, said small: effects, keyframes, speed, level.
		const badges: string[] = [];
		const effects = clip.effects?.filter(effect => !effect.off).length ?? 0;
		if (effects) {
			badges.push(`FX${effects > 1 ? ` ${effects}` : ''}`);
		}
		if (clip.keyframes && STUDIO_KEYFRAME_PROPS.some(prop => clip.keyframes?.[prop]?.length)) {
			badges.push('KF');
		}
		if (Math.abs(clip.speed - 1) > 0.005) {
			badges.push(`${Math.round(clip.speed * 100) / 100}x`);
		}
		if ((kind === 'audio' || asset?.kind === 'audio') && Math.abs(clip.volume - 1) > 0.005) {
			badges.push(studioVolumeDb(clip.volume));
		}
		view.badges.textContent = badges.join('  ');
		view.pill.hidden = !pending;
		if (pending) {
			view.pill.textContent = pending.kind === 'added' ? localize('voltStudio.pillAdds', "Adds") : pending.kind === 'removed' ? localize('voltStudio.pillRemoves', "Removes") : localize('voltStudio.pillChanges', "Changes");
		}
		const where = `${formatStudioTime(clip.start)} - ${formatStudioTime(studioClipEnd(clip))}`;
		setAgentTooltip(element, pending
			? localize('voltStudio.clipPendingTip', "{0} ({1}). Proposed by {2}: {3}", name, where, pending.actor.name ?? localize('voltStudio.anAgent', "an agent"), pending.note ?? pendingWord(pending.kind))
			: made ? localize('voltStudio.clipAgentTip', "{0} ({1}), made by an agent", name, where) : `${name} (${where})`);
		// A waiting proposal carries its two answers on the clip.
		if (view.pending?.entryId !== pending?.entryId) {
			view.store.clear();
			clearNode(view.actions);
			if (pending) {
				const accept = this.icon(view.actions, '$(check)', localize('voltStudio.accept', "Accept"), undefined, () => void this.actions.accept(pending.entryId), view.store);
				accept.element.classList.add('volt-stl-clip-action');
				const reject = this.icon(view.actions, '$(close)', localize('voltStudio.reject', "Reject"), undefined, () => void this.actions.reject(pending.entryId), view.store);
				reject.element.classList.add('volt-stl-clip-action');
			}
		}
		view.actions.hidden = !pending;
		view.pending = pending;
	}

	private onSelection(): void {
		const selection = this.session.selection;
		for (const [id, view] of this.clipViews) {
			const selected = selection.has(id);
			if (view.element.classList.contains('selected') !== selected) {
				view.element.classList.toggle('selected', selected);
				view.partsKey = '';
			}
		}
		if (this.selectedKey && !selection.has(this.selectedKey.clipId)) {
			this.selectedKey = undefined;
		}
		this.updateEnabled();
		this.invalidate();
	}

	/** Clips an agent is working on right now: a violet edge and a tag with what it is doing. */
	private onActivity(): void {
		const now = Date.now();
		const busy = new Map<string, string>();
		let next = Number.MAX_SAFE_INTEGER;
		for (const activity of this.session.studio.activity(this.session.resource)) {
			if (activity.until <= now) {
				continue;
			}
			next = Math.min(next, activity.until);
			const who = activity.actor.name ?? localize('voltStudio.agent', "Agent");
			for (const id of activity.clipIds) {
				busy.set(id, `${who} - ${activity.label}`);
			}
		}
		this.busy = busy;
		for (const [id, view] of this.clipViews) {
			const label = busy.get(id);
			view.element.classList.toggle('busy', !!label);
			view.tag.hidden = !label;
			if (label && view.tag.textContent !== label) {
				view.tag.textContent = label;
			}
		}
		this.activityTimer.clear();
		if (next !== Number.MAX_SAFE_INTEGER) {
			const window = getWindow(this.element);
			const handle = window.setTimeout(() => this.onActivity(), Math.max(200, next - now + 50));
			this.activityTimer.value = toDisposable(() => window.clearTimeout(handle));
		}
	}

	private buildMarkers(): void {
		clearNode(this.rulerMarks);
		for (const marker of this.session.project.markers) {
			const flag = append(this.rulerMarks, $('.volt-stl-marker'));
			flag.dataset.marker = marker.id;
			flag.dataset.at = String(marker.at);
			flag.dataset.duration = String(marker.duration ?? 0);
			if (marker.color && /^#[0-9a-f]{3,8}$/i.test(marker.color)) {
				flag.style.setProperty('--volt-stl-marker', marker.color);
			}
			if (marker.duration) {
				append(flag, $('.volt-stl-marker-span'));
			}
			append(flag, $('.volt-stl-marker-flag'));
			append(flag, $('.volt-stl-marker-label')).textContent = marker.label;
			const when = marker.duration ? `${formatStudioTime(marker.at)} - ${formatStudioTime(marker.at + marker.duration)}` : formatStudioTime(marker.at);
			setAgentTooltip(flag, localize('voltStudio.markerTip2', "{0} at {1}{2}. Click to go there, double-click to edit, Alt+click to remove", marker.label, when, marker.note ? `: ${marker.note}` : ''));
		}
		if (this.editingMarker && !this.session.project.markers.some(marker => marker.id === this.editingMarker)) {
			this.popover.clear();
		}
	}

	//#endregion

	//#region Placing and drawing

	private invalidate(): void {
		if (!this.frame.value) {
			this.frame.value = scheduleAtNextAnimationFrame(getWindow(this.element), () => {
				this.frame.clear();
				this.place();
			});
		}
	}

	/** Puts every clip where its time is at this zoom and scroll, and draws what came into view. */
	private place(): void {
		if (!this.viewWidth || !this.zoomLevel) {
			return;
		}
		const ratio = getWindow(this.element).devicePixelRatio || 1;
		const colors = this.colors ??= this.readColors();
		const fps = this.session.project.fps;
		const rulerKey = `${this.viewWidth}:${this.zoomLevel}:${this.scroll}:${this.axisSeconds}:${fps}:${ratio}`;
		if (rulerKey !== this.rulerDrawn) {
			this.rulerDrawn = rulerKey;
			const ctx = this.ruler.getContext('2d');
			if (ctx) {
				drawStudioRuler(ctx, { width: this.viewWidth, height: RULER_HEIGHT, ratio, pixelsPerSecond: this.zoomLevel, scroll: this.scroll, pad: PAD, end: this.axisSeconds, fps, ink: colors.ink, font: colors.mono });
			}
		}
		const top = this.rowsScrollTop;
		const bottom = top + (this.rowsHeight || this.rows.clientHeight);
		for (const view of this.clipViews.values()) {
			const clip = view.live ?? view.clip;
			const row = this.rowViews.get(view.trackId);
			const left = Math.round(this.x(clip.start));
			const right = Math.round(this.x(clip.start + clip.duration));
			// Clips that touch keep a pixel of the lane between them, so a cut reads as a cut.
			const width = Math.max(2, right - left - 1);
			const hidden = !row || ((right < -8 || left > this.viewWidth + 8) && !view.live);
			if (hidden !== view.hidden) {
				view.hidden = hidden;
				view.element.style.display = hidden ? 'none' : '';
			}
			if (hidden || !row) {
				continue;
			}
			const placed = `${left}:${width}:${view.dy}`;
			if (placed !== view.placed) {
				view.placed = placed;
				view.element.style.transform = `translate3d(${left}px, ${view.dy}px, 0)`;
				view.element.style.width = `${width}px`;
			}
			const height = Math.max(4, row.height - 3);
			if (height !== view.height) {
				view.height = height;
				view.element.classList.toggle('short', height < TITLE_MIN_CLIP);
				view.drawn = '';
				view.partsKey = '';
			}
			if (row.top + row.height < top || row.top > bottom) {
				continue;
			}
			const partsKey = `${this.zoomLevel}:${width}:${height}:${this.kfProp ?? ''}:${this.selectedKey?.clipId === clip.id ? this.selectedKey.t : ''}`;
			if (partsKey !== view.partsKey) {
				view.partsKey = partsKey;
				this.placeParts(view, clip, width);
			}
			this.drawClip(view, clip, left, width, ratio, colors);
		}
		for (const flag of this.rulerMarks.children) {
			const element = flag as HTMLElement;
			element.style.transform = `translate3d(${Math.round(this.x(Number(element.dataset.at)))}px, 0, 0)`;
			const span = Number(element.dataset.duration);
			if (span > 0) {
				(element.firstElementChild as HTMLElement).style.width = `${Math.max(1, Math.round(span * this.zoomLevel))}px`;
			}
		}
		this.placeRange();
		this.placePlayhead();
		if (this.guideTime !== undefined) {
			this.guide.style.transform = `translate3d(${Math.round(this.x(this.guideTime))}px, 0, 0)`;
		}
	}

	private placeRange(): void {
		const range = this.session.range;
		this.rangeEl.hidden = !range;
		this.rangeLanes.hidden = !range;
		if (range) {
			const left = Math.round(this.x(range.from));
			const width = `${Math.max(1, Math.round(this.x(range.to)) - left)}px`;
			this.rangeEl.style.transform = `translate3d(${left}px, 0, 0)`;
			this.rangeEl.style.width = width;
			this.rangeLanes.style.transform = `translate3d(${left}px, 0, 0)`;
			this.rangeLanes.style.width = width;
		}
	}

	/** The playhead moves by transform alone, on whole pixels: nothing else is touched as time passes. */
	private placePlayhead(): void {
		const x = Math.round(this.x(this.session.time));
		const at = x < 0 || x > this.viewWidth ? -1 : x;
		if (at === this.playheadAt) {
			return;
		}
		if ((at < 0) !== (this.playheadAt < 0) || Number.isNaN(this.playheadAt)) {
			this.playhead.style.visibility = at < 0 ? 'hidden' : '';
		}
		this.playheadAt = at;
		if (at >= 0) {
			this.playhead.style.transform = `translate3d(${at}px, 0, 0)`;
		}
	}

	private titleHeight(view: IClipView): number {
		return view.height >= TITLE_MIN_CLIP ? TITLE_HEIGHT : 0;
	}

	/** Whether a clip's own sound is drawn, and where on the clip: all of an audio clip, a band under a video's pictures. */
	private soundBand(view: IClipView, asset: IStudioAsset | undefined): { readonly top: number; readonly height: number } | undefined {
		if (!asset || asset.kind === 'image') {
			return undefined;
		}
		const title = this.titleHeight(view);
		if (view.kind === 'audio' || asset.kind === 'audio') {
			return { top: title, height: view.height - title };
		}
		if (asset.hasAudio === false || view.height < 52) {
			return undefined;
		}
		const band = Math.round(view.height * 0.3);
		return { top: view.height - band, height: band };
	}

	/** Whether a clip can be edited by hand: it is part of the project, on an unlocked track, and not waiting to be removed. */
	private editable(view: IClipView): boolean {
		return !this.rowViews.get(view.trackId)?.track.locked && view.pending?.kind !== 'removed' && view.pending?.kind !== 'added';
	}

	private part(view: IClipView, name: string, wanted: boolean, place: (element: HTMLElement, made: boolean) => void): void {
		let element = view.parts.get(name);
		if (!wanted) {
			if (element) {
				element.remove();
				view.parts.delete(name);
			}
			return;
		}
		const made = !element;
		if (!element) {
			element = append(view.element, $(PART_CLASSES[name]));
			element.dataset.part = name;
			view.parts.set(name, element);
		}
		place(element, made);
	}

	/** The handles a clip carries at this zoom: fade nodes and the volume line over its sound, transition ramps, its keyframes. */
	private placeParts(view: IClipView, clip: IStudioClip, width: number): void {
		const zoom = this.zoomLevel;
		const asset = this.session.asset(clip);
		const band = this.soundBand(view, asset);
		const editable = this.editable(view);
		const mix = !!band && band.height >= 24 && editable && width >= 28;
		this.part(view, 'fade-in', mix, (element, made) => {
			// On the end of its ramp, and at rest just inside the trim handle.
			element.style.transform = `translate3d(${Math.max(7, Math.round(Math.min(width, (clip.audioFadeIn ?? 0) * zoom)) - 4)}px, ${band!.top}px, 0)`;
			if (made) {
				setAgentTooltip(element, localize('voltStudio.fadeInTip', "Fade in: drag along the clip"));
			}
		});
		this.part(view, 'fade-out', mix, (element, made) => {
			element.style.transform = `translate3d(${Math.min(width - 16, Math.round(Math.max(0, width - (clip.audioFadeOut ?? 0) * zoom)) - 4)}px, ${band!.top}px, 0)`;
			if (made) {
				setAgentTooltip(element, localize('voltStudio.fadeOutTip', "Fade out: drag along the clip"));
			}
		});
		this.part(view, 'vol', mix && !clip.keyframes?.volume?.length, (element, made) => {
			element.style.transform = `translate3d(0, ${Math.round(band!.top + (1 - Math.min(2, clip.volume) / 2) * (band!.height - 1))}px, 0)`;
			if (made) {
				setAgentTooltip(element, localize('voltStudio.volumeTip', "Clip volume: drag up or down (Shift for fine steps)"));
			}
		});
		for (const edge of ['in', 'out'] as const) {
			const transition = edge === 'in' ? clip.transitionIn : clip.transitionOut;
			this.part(view, `trans-${edge}`, !!transition, (element, made) => {
				if (made) {
					append(element, $('span.volt-stl-trans-label'));
				}
				element.style.width = `${Math.round(Math.max(12, Math.min(width, transition!.duration * zoom)))}px`;
				element.style.top = `${this.titleHeight(view)}px`;
				(element.firstElementChild as HTMLElement).textContent = `${transition!.duration.toFixed(2)}s`;
				setAgentTooltip(element, localize('voltStudio.transitionTip', "{0}, {1} s. Drag to change its length", STUDIO_TRANSITIONS[transition!.type], transition!.duration.toFixed(2)));
			});
		}
		const prop = editable && this.session.selection.has(view.clip.id) ? studioKeyframeLaneProp(clip, this.kfProp) : undefined;
		this.part(view, 'kf-lane', !!prop, element => {
			clearNode(element);
			element.dataset.prop = prop!;
			setAgentTooltip(element, localize('voltStudio.keyframeLaneTip', "{0} keyframes. Drag a key to move it, Alt+click to add one, select one and press Delete to remove it", prop!));
			(clip.keyframes?.[prop!] ?? []).forEach((key, index) => {
				const diamond = append(element, $('.volt-stl-key'));
				diamond.dataset.part = 'key';
				diamond.dataset.index = String(index);
				diamond.style.transform = `translate3d(${Math.round(key.t * zoom)}px, 0, 0)`;
				diamond.classList.toggle('selected', this.selectedKey?.clipId === clip.id && this.selectedKey.prop === prop && Math.abs(this.selectedKey.t - key.t) < 1e-4);
			});
		});
	}

	/** Draws the part of a clip that is in view: a filmstrip, a picture or a waveform. */
	private drawClip(view: IClipView, clip: IStudioClip, left: number, width: number, ratio: number, colors: IColors): void {
		const asset = this.session.asset(clip);
		const from = Math.max(0, -left);
		const to = Math.min(width, this.viewWidth - left);
		const height = view.height;
		const canvas = view.canvas;
		if (!asset || to <= from) {
			if (view.drawn !== 'none') {
				view.drawn = 'none';
				canvas.style.display = 'none';
			}
			return;
		}
		const key = `${from}:${to}:${width}:${height}:${this.zoomLevel.toFixed(5)}:${ratio}`;
		if (view.drawn === key) {
			return;
		}
		if (view.drawn === 'none') {
			canvas.style.display = '';
		}
		view.drawn = key;
		const span = to - from;
		const pixelWidth = Math.max(1, Math.round(span * ratio));
		const pixelHeight = Math.max(1, Math.round(height * ratio));
		canvas.style.transform = `translate3d(${from}px, 0, 0)`;
		if (canvas.width !== pixelWidth) {
			canvas.width = pixelWidth;
			canvas.style.width = `${span}px`;
		}
		if (canvas.height !== pixelHeight) {
			canvas.height = pixelHeight;
			canvas.style.height = `${height}px`;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			return;
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, pixelWidth, pixelHeight);
		const title = this.titleHeight(view);
		const band = this.soundBand(view, asset);
		const pictures = view.kind !== 'audio' && asset.kind !== 'audio';
		if (pictures) {
			this.drawStrip(ctx, clip, asset, from, to, title, (band ? band.top : height) - title, ratio);
		}
		if (!band) {
			return;
		}
		if (pictures) {
			// A video's own sound, on a dark band under its pictures.
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
			ctx.fillRect(0, Math.round(band.top * ratio), pixelWidth, pixelHeight - Math.round(band.top * ratio));
		}
		const peaks = this.media.peaks(asset);
		if (peaks && peaks !== 'none') {
			drawStudioClipSound(ctx, clip, peaks, { ratio, width: span, top: band.top + 1, height: band.height - 2, origin: from, pixelsPerSecond: this.zoomLevel, stereo: !pictures, hue: colors.audio, clipColor: colors.red });
		}
		drawStudioFades(ctx, clip, { ratio, top: band.top, height: band.height, origin: from, pixelsPerSecond: this.zoomLevel, clipWidth: width, ink: colors.ink });
	}

	/** Stills edge to edge. Until a still has been taken its place stays the clip's own quiet body. */
	private drawStrip(ctx: CanvasRenderingContext2D, clip: IStudioClip, asset: IStudioAsset, from: number, to: number, top: number, height: number, ratio: number): void {
		if (height < 6) {
			return;
		}
		const aspect = asset.width && asset.height ? asset.width / asset.height : 16 / 9;
		const tile = Math.max(20, Math.round(height * aspect));
		// A time grid for the stills that stays put while scrolling, and across near zooms.
		const perTile = tile / this.zoomLevel * clip.speed;
		const grid = Math.pow(2, Math.round(Math.log2(Math.max(1e-3, perTile))));
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		for (let index = Math.floor(from / tile); index * tile < to; index++) {
			const x = index * tile - from;
			let picture: CanvasImageSource | undefined;
			if (asset.kind === 'image') {
				picture = this.media.image(asset);
			} else {
				const source = clip.in + (index * tile / this.zoomLevel) * clip.speed;
				picture = this.media.still(asset, Math.max(0, Math.round(source / grid) * grid));
			}
			if (picture) {
				ctx.drawImage(picture, x, top, tile, height);
				ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
				ctx.fillRect(x, top, 1 / ratio, height);
			}
		}
	}

	//#endregion

	//#region Time

	private onTime(): void {
		// A playhead that runs off the right edge turns the page.
		if ((this.session.playing || this.shuttleRate) && !this.drag && this.zoomLevel) {
			const x = this.x(this.session.time);
			if (x > this.viewWidth - 24 || x < 0) {
				this.fitted = false;
				this.setScroll(PAD + this.session.time * this.zoomLevel - this.viewWidth * (this.shuttleRate < 0 ? 0.85 : 0.15));
			}
		}
		this.placePlayhead();
		this.renderTime();
	}

	private renderTime(): void {
		const text = formatStudioTime(this.session.time);
		if (text !== this.timeText) {
			this.timeText = text;
			this.timeNow.nodeValue = text;
		}
	}

	private onPlaying(): void {
		const playing = this.session.playing;
		this.media.playing = playing;
		if (playing) {
			this.stopShuttle();
		}
		this.playButton.label = playing ? '$(debug-pause)' : '$(play)';
		const label = playing ? localize('voltStudio.pause', "Pause") : localize('voltStudio.play', "Play");
		this.playButton.element.setAttribute('aria-label', label);
		setAgentTooltip(this.playButton.element, label, localize('voltStudio.space', "Space"));
	}

	private togglePlay(): void {
		this.refocus();
		if (this.shuttleRate) {
			this.stopShuttle();
			return;
		}
		this.session.toggle();
	}

	private stopShuttle(): void {
		this.shuttleRate = 0;
		this.shuttleLoop.clear();
	}

	/**
	 * J, K, L: back, stop, forward; pressing a direction again doubles its speed (to 8x). Forward at
	 * 1x is plain playing, with sound; every other speed steps the playhead, silent.
	 */
	private shuttle(direction: 1 | -1 | 0): void {
		const current = this.shuttleRate || (this.session.playing ? 1 : 0);
		this.stopShuttle();
		if (direction === 0) {
			this.session.pause();
			return;
		}
		const rate = Math.sign(current) === direction ? Math.min(8, Math.abs(current) * 2) * direction : direction;
		if (rate === 1) {
			this.session.play();
			return;
		}
		this.session.pause();
		this.shuttleRate = rate;
		const window = getWindow(this.element);
		let last = window.performance.now();
		let handle = 0;
		const tick = () => {
			const now = window.performance.now();
			const time = this.session.time + (now - last) / 1000 * rate;
			last = now;
			const end = this.session.duration;
			if (time <= 0 || time >= end) {
				this.session.seek(Math.min(end, Math.max(0, time)), true);
				this.stopShuttle();
				return;
			}
			this.session.seek(time, true);
			handle = window.requestAnimationFrame(tick);
		};
		this.shuttleLoop.value = toDisposable(() => window.cancelAnimationFrame(handle));
		handle = window.requestAnimationFrame(tick);
	}

	private setIn(time: number): void {
		this.session.setRange({ from: time, to: Math.max(this.session.range?.to ?? this.session.duration, time) });
	}

	private setOut(time: number): void {
		this.session.setRange({ from: Math.min(this.session.range?.from ?? 0, time), to: time });
	}

	//#endregion

	//#region Keys

	private onKeyDown(e: KeyboardEvent, root: HTMLElement): void {
		const target = e.target as HTMLElement | null;
		if (!this.active || !target || (target !== root && !this.element.contains(target)) || target.closest('input, textarea, select, [contenteditable="true"], .monaco-list')) {
			return;
		}
		const event = new StandardKeyboardEvent(e);
		if (event.altKey) {
			return;
		}
		const session = this.session;
		const mod = isMacintosh ? event.metaKey : event.ctrlKey;
		const fps = session.project.fps || 30;
		let handled = true;
		if (event.ctrlKey || event.metaKey) {
			if (!mod) {
				return;
			}
			switch (event.keyCode) {
				case KeyCode.KeyZ: void (event.shiftKey ? session.redo() : session.undo()); break;
				case KeyCode.KeyY: if (isMacintosh) { handled = false; } else { void session.redo(); } break;
				case KeyCode.KeyA: session.select(session.project.clips.map(clip => clip.id)); break;
				case KeyCode.KeyD: void this.actions.duplicate(); break;
				case KeyCode.KeyC: handled = this.copy(); break;
				case KeyCode.KeyV: handled = this.paste(); break;
				default: handled = false;
			}
		} else {
			const onButton = !!target.closest('.volt-button, .volt-dropdown');
			switch (event.keyCode) {
				case KeyCode.Space: if (onButton) { handled = false; } else { this.togglePlay(); } break;
				case KeyCode.Enter: handled = false; break;
				case KeyCode.KeyJ: this.shuttle(-1); break;
				case KeyCode.KeyK: this.shuttle(0); break;
				case KeyCode.KeyL: this.shuttle(1); break;
				case KeyCode.LeftArrow: this.stopShuttle(); session.step(event.shiftKey ? -Math.round(fps) : -1); break;
				case KeyCode.RightArrow: this.stopShuttle(); session.step(event.shiftKey ? Math.round(fps) : 1); break;
				case KeyCode.UpArrow: this.jumpCut(-1); break;
				case KeyCode.DownArrow: this.jumpCut(1); break;
				case KeyCode.KeyS: void this.actions.split(); break;
				case KeyCode.KeyI: this.setIn(session.time); break;
				case KeyCode.KeyO: this.setOut(session.time); break;
				case KeyCode.KeyX: session.setRange(undefined); break;
				case KeyCode.KeyM: void this.actions.addMarker(); break;
				case KeyCode.KeyV: this.setTool('select'); break;
				case KeyCode.KeyB: this.setTool('blade'); break;
				case KeyCode.KeyR: this.setTool('ripple'); break;
				case KeyCode.KeyN: this.setTool('roll'); break;
				case KeyCode.KeyY: this.setTool('slip'); break;
				case KeyCode.KeyU: this.setTool('slide'); break;
				case KeyCode.KeyZ: if (event.shiftKey) { this.fit(); } else { handled = false; } break;
				case KeyCode.Equal:
				case KeyCode.NumpadAdd: this.zoom(ZOOM_STEP); break;
				case KeyCode.Minus:
				case KeyCode.NumpadSubtract: this.zoom(1 / ZOOM_STEP); break;
				case KeyCode.Comma: this.nudge(event.shiftKey ? -10 : -1); break;
				case KeyCode.Period: this.nudge(event.shiftKey ? 10 : 1); break;
				case KeyCode.Delete:
				case KeyCode.Backspace:
					if (!this.removeSelectedKey()) {
						void this.actions.remove(event.shiftKey);
					}
					break;
				case KeyCode.Escape:
					if (this.drag) {
						this.cancelDrag(this.drag.pointerId, this.drag.kind === 'scrub' || this.drag.kind === 'range' ? this.rulerBox : this.rows);
					} else if (this.selectedKey) {
						this.selectedKey = undefined;
						this.invalidate();
					} else if (this.tool !== 'select') {
						this.setTool('select');
					} else if (session.range || session.selection.size) {
						session.setRange(undefined);
						session.select([]);
					} else {
						handled = false;
					}
					break;
				default: handled = false;
			}
		}
		if (handled) {
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
		}
	}

	/** Up and Down: the playhead to the cut before or after it. */
	private jumpCut(direction: 1 | -1): void {
		this.stopShuttle();
		const cut = studioAdjacentCut(studioCutTimes(this.session.project), this.session.time, direction);
		if (cut !== undefined) {
			this.session.pause();
			this.session.seek(cut, true);
			this.reveal(cut);
		}
	}

	/** Scrolls so `time` is in view. */
	private reveal(time: number): void {
		const x = this.x(time);
		if (x < 0 || x > this.viewWidth) {
			this.fitted = false;
			this.setScroll(PAD + time * this.zoomLevel - this.viewWidth / 2);
		}
	}

	/** The selected clips on unlocked tracks: what a key or a drag may change. */
	private movable(): IStudioClip[] {
		const locked = new Set(this.session.project.tracks.filter(track => track.locked).map(track => track.id));
		return this.session.selectedClips.filter(clip => !locked.has(clip.trackId));
	}

	private nudge(frames: number): void {
		void this.session.apply(studioNudgeOps(this.movable(), frames / (this.session.project.fps || 30)));
	}

	private copy(): boolean {
		const clips = this.session.selectedClips;
		if (!clips.length) {
			return false;
		}
		this.clipboard = clips;
		return true;
	}

	/** The copied clips again, the earliest at the playhead, each on the track it came from. */
	private paste(): boolean {
		if (!this.clipboard.length) {
			return false;
		}
		const { ops, ids } = studioPasteOps(this.clipboard, this.session.time, this.session.project, () => `clip-${generateUuid().slice(0, 8)}`);
		if (ops.length) {
			void this.session.apply(ops).then(done => {
				if (done) {
					this.session.select(ids);
				}
			});
		}
		return true;
	}

	//#endregion

	//#region Pointer

	private snap(e: { readonly altKey: boolean }, exceptClipId?: string): IStudioSnapOptions {
		const on = this.session.snapping && !e.altKey;
		const range = this.session.range;
		return {
			times: on ? [
				...studioSnapTimes(this.session.project, exceptClipId),
				...this.session.project.markers.filter(marker => marker.duration).map(marker => marker.at + marker.duration!),
				...(range ? [range.from, range.to] : []),
				this.session.time,
			] : undefined,
			within: SNAP_PIXELS / this.zoomLevel,
			fps: this.session.project.fps,
		};
	}

	/** The vertical line that says an edge has snapped (or, with the blade, where it would cut). */
	private showGuide(time: number | undefined): void {
		if (time === this.guideTime) {
			return;
		}
		this.guideTime = time;
		this.guide.hidden = time === undefined;
		if (time !== undefined) {
			this.guide.style.transform = `translate3d(${Math.round(this.x(time))}px, 0, 0)`;
		}
	}

	/** Words beside the pointer while something is dragged: how far it has gone, and where it is. */
	readout(event: { readonly clientX: number; readonly clientY: number } | undefined, text?: string): void {
		if (!event || !text) {
			this.readoutEl.hidden = true;
			return;
		}
		const root = this.bounds().root;
		if (this.readoutEl.textContent !== text) {
			this.readoutEl.textContent = text;
		}
		this.readoutEl.hidden = false;
		const x = Math.round(Math.min(Math.max(4, event.clientX - root.left + 14), root.width - 150));
		const y = Math.round(Math.min(Math.max(2, event.clientY - root.top - 28), root.height - 22));
		this.readoutEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
	}

	private begin(e: PointerEvent, target: HTMLElement, drag: Drag): void {
		this.drag = drag;
		this.dragBounds = undefined;
		this.dragBounds = this.bounds();
		target.setPointerCapture(e.pointerId);
		this.element.classList.add('dragging');
	}

	private onRulerDown(e: PointerEvent): void {
		if (e.button !== 0) {
			return;
		}
		const marker = (e.target as HTMLElement).closest<HTMLElement>('.volt-stl-marker');
		e.preventDefault();
		this.stopShuttle();
		if (marker?.dataset.marker) {
			if (e.altKey) {
				void this.session.apply([{ type: 'remove_marker', id: marker.dataset.marker }]);
			} else {
				this.session.seek(Number(marker.dataset.at), true);
			}
			return;
		}
		const time = this.timeAt(e.clientX);
		if (e.shiftKey) {
			// Shift-drag on the ruler marks a stretch of time (Delete cuts it out of every track).
			this.begin(e, this.rulerBox, { kind: 'range', pointerId: e.pointerId, from: time });
			this.session.setRange(undefined);
		} else {
			this.begin(e, this.rulerBox, { kind: 'scrub', pointerId: e.pointerId });
			this.session.seek(time);
		}
	}

	private onRulerDoubleClick(e: MouseEvent): void {
		const id = (e.target as HTMLElement).closest<HTMLElement>('.volt-stl-marker')?.dataset.marker;
		const marker = id ? this.session.project.markers.find(candidate => candidate.id === id) : undefined;
		if (marker) {
			this.editMarker(marker);
		}
	}

	private onRowsDown(e: PointerEvent): void {
		const target = e.target as HTMLElement;
		if (e.button !== 0 || target.closest('.volt-stl-head, .volt-stl-clip-actions, input')) {
			return;
		}
		if (target === this.rows && this.rows.offsetWidth > this.rows.clientWidth && e.clientX >= this.rows.getBoundingClientRect().left + this.rows.clientWidth) {
			// The rows' own scrollbar.
			return;
		}
		e.preventDefault();
		this.stopShuttle();
		const id = target.closest<HTMLElement>('.volt-stl-clip')?.dataset.clip;
		const view = id ? this.clipViews.get(id) : undefined;
		if (!id || !view) {
			// Empty lane: a drag selects what it crosses; a click selects nothing and brings the playhead.
			const additive = e.shiftKey || e.metaKey || e.ctrlKey;
			this.begin(e, this.rows, {
				kind: 'marquee', pointerId: e.pointerId, fromTime: this.timeAt(e.clientX), fromY: e.clientY - this.rows.getBoundingClientRect().top + this.rowsScrollTop,
				startX: e.clientX, startY: e.clientY, base: additive ? [...this.session.selection] : [], started: false,
			});
			return;
		}
		const part = target.closest<HTMLElement>('[data-part]');
		const name = part?.dataset.part;
		// Only clips that are part of the project, on an unlocked track, can be moved or trimmed.
		const clip = this.session.project.clips.find(candidate => candidate.id === id);
		if (!clip || !this.editable(view)) {
			this.session.select([id], e.shiftKey || e.metaKey || e.ctrlKey ? 'toggle' : 'set');
			return;
		}
		const selectIt = () => {
			if (!this.session.selection.has(id)) {
				this.session.select(studioWithGroups(this.session.project, [id]));
			}
		};
		const pointerId = e.pointerId;
		switch (name) {
			case 'fade-in':
			case 'fade-out':
				selectIt();
				this.begin(e, this.rows, { kind: 'fade', pointerId, clip, edge: name === 'fade-in' ? 'in' : 'out' });
				return;
			case 'vol': {
				selectIt();
				const band = this.soundBand(view, this.session.asset(clip));
				this.begin(e, this.rows, { kind: 'volume', pointerId, clip, startY: e.clientY, reach: Math.max(12, band?.height ?? view.height) });
				return;
			}
			case 'trans-in':
			case 'trans-out':
				selectIt();
				this.begin(e, this.rows, { kind: 'transition', pointerId, clip, edge: name === 'trans-in' ? 'in' : 'out' });
				return;
			case 'key': {
				const prop = part!.parentElement?.dataset.prop as StudioKeyframeProp | undefined;
				const index = Number(part!.dataset.index);
				const key = prop ? clip.keyframes?.[prop]?.[index] : undefined;
				if (prop && key) {
					this.selectedKey = { clipId: id, prop, t: key.t };
					view.partsKey = '';
					this.invalidate();
					this.begin(e, this.rows, { kind: 'key', pointerId, clip, prop, index, startX: e.clientX });
				}
				return;
			}
			case 'kf-lane': {
				const prop = part!.dataset.prop as StudioKeyframeProp | undefined;
				if (prop && e.altKey) {
					const t = Math.min(clip.duration, Math.max(0, studioFrameTime(this.timeAt(e.clientX), this.session.project.fps) - clip.start));
					const keys = clip.keyframes?.[prop];
					this.selectedKey = { clipId: id, prop, t };
					void this.session.apply([{ type: 'set_keyframes', id, prop, keys: studioKeysAdded(keys, t, studioKeyframeValue(keys, t) ?? studioKeyframeBase(clip, prop)) }]);
					return;
				}
				// Without Alt the lane is the clip's body.
				break;
			}
			case 'trim-start':
			case 'trim-end': {
				const edge = name === 'trim-start' ? 'start' : 'end';
				this.session.select(studioWithGroups(this.session.project, [id]));
				const near = studioNeighbours(this.session.project, clip);
				const earlier = edge === 'end' ? clip : near.touchesBefore ? near.before : undefined;
				const later = edge === 'end' ? (near.touchesAfter ? near.after : undefined) : clip;
				const lockedOther = (other: IStudioClip | undefined) => !other || !!this.session.project.tracks.find(track => track.id === other.trackId)?.locked;
				if (this.tool === 'roll' && earlier && later && !lockedOther(earlier) && !lockedOther(later)) {
					this.begin(e, this.rows, { kind: 'roll', pointerId, earlier, later });
				} else {
					this.begin(e, this.rows, { kind: 'trim', pointerId, clip, edge, ripple: this.tool === 'ripple' || (isMacintosh ? e.metaKey : e.ctrlKey) });
				}
				return;
			}
		}
		if (this.tool === 'blade') {
			// This clip only, and only inside it: a snap that lands on its own edge cuts nothing.
			const at = this.snapTime(this.timeAt(e.clientX), e);
			void this.session.apply(studioSplitOps({ ...this.session.project, clips: [clip] }, at, new Set([id])));
			return;
		}
		if (e.shiftKey || e.metaKey || e.ctrlKey) {
			this.session.select(studioWithGroups(this.session.project, [id]), this.session.selection.has(id) ? 'toggle' : 'add');
			return;
		}
		selectIt();
		if (this.tool === 'slip') {
			this.begin(e, this.rows, { kind: 'slip', pointerId, clip, startX: e.clientX, by: 0 });
			return;
		}
		if (this.tool === 'slide') {
			this.begin(e, this.rows, { kind: 'slide', pointerId, clip, startX: e.clientX, by: 0 });
			return;
		}
		const ids = this.movable().map(candidate => candidate.id);
		this.begin(e, this.rows, { kind: 'move', pointerId, anchor: id, ids: ids.includes(id) ? ids : [id], startX: e.clientX, startY: e.clientY, started: false });
	}

	private trackAt(clientY: number): string | undefined {
		const y = clientY - this.bounds().rows.top + this.rowsScrollTop;
		for (const [id, view] of this.rowViews) {
			if (y >= view.top && y < view.top + view.height) {
				return id;
			}
		}
		return undefined;
	}

	/** Shows a clip as a drag would make it. */
	private setLive(clip: IStudioClip, next: IStudioClip, dy = 0, sameContent = false): void {
		const view = this.clipViews.get(clip.id);
		if (view) {
			view.live = next;
			view.dy = dy;
			if (!sameContent) {
				// A clip that is only moved keeps what is on its canvas and where its handles are.
				view.drawn = '';
				view.partsKey = '';
			}
			view.element.classList.add('live');
		}
	}

	private onPointerMove(e: PointerEvent): void {
		const drag = this.drag;
		if (!drag || drag.pointerId !== e.pointerId) {
			if (!drag && this.tool === 'blade' && (e.target as HTMLElement).closest?.('.volt-stl-clip')) {
				this.showGuide(this.snapTime(this.timeAt(e.clientX), e));
			} else if (!drag && this.guideTime !== undefined) {
				this.showGuide(undefined);
			}
			return;
		}
		const x = e.clientX - this.bounds().ruler.left;
		if (drag.kind !== 'volume' && !this.fitted && (x < 10 || x > this.viewWidth - 10)) {
			this.setScroll(this.scroll + (x < 10 ? -12 : 12));
		}
		const time = this.timeAt(e.clientX);
		const project = this.session.project;
		const fps = project.fps || 30;
		switch (drag.kind) {
			case 'scrub':
				this.session.seek(time);
				break;
			case 'range': {
				const to = this.snapTime(time, e);
				const range = { from: Math.min(drag.from, to), to: Math.max(drag.from, to) };
				this.session.setRange(range);
				this.readout(e, `${formatStudioTime(range.from)} - ${formatStudioTime(range.to)}  ${formatStudioTime(range.to - range.from)}`);
				break;
			}
			case 'marquee': {
				if (!drag.started && Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD && Math.abs(e.clientY - drag.startY) < DRAG_THRESHOLD) {
					return;
				}
				drag.started = true;
				const y = e.clientY - this.bounds().rows.top + this.rowsScrollTop;
				const boxes = this.session.view.clips.map(clip => {
					const row = this.rowViews.get(clip.trackId);
					return { id: clip.id, start: clip.start, end: studioClipEnd(clip), top: row?.top ?? -1, bottom: row ? row.top + row.height : -1 };
				});
				const hits = studioMarqueeHits(boxes, drag.fromTime, time, drag.fromY, y);
				this.session.select(studioWithGroups(this.session.view, [...drag.base, ...hits]));
				const left = this.headerWidth + Math.round(this.x(Math.min(drag.fromTime, time)));
				const top = Math.round(Math.min(drag.fromY, y));
				this.marquee.hidden = false;
				this.marquee.style.transform = `translate3d(${left}px, ${top}px, 0)`;
				this.marquee.style.width = `${Math.max(1, Math.round(Math.abs(time - drag.fromTime) * this.zoomLevel))}px`;
				this.marquee.style.height = `${Math.max(1, Math.round(Math.abs(y - drag.fromY)))}px`;
				break;
			}
			case 'move': {
				if (!drag.started && Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD && Math.abs(e.clientY - drag.startY) < DRAG_THRESHOLD) {
					return;
				}
				drag.started = true;
				const plan = planStudioMove(project, drag.ids, drag.anchor, (e.clientX - drag.startX) / this.zoomLevel, this.trackAt(e.clientY), this.snap(e));
				drag.plan = plan;
				// The clips themselves show the move, lifted to the other lane by transform.
				const target = plan.trackId ? this.rowViews.get(plan.trackId) : undefined;
				for (const [id, start] of plan.starts) {
					const view = this.clipViews.get(id);
					if (view) {
						const own = this.rowViews.get(view.trackId);
						this.setLive(view.clip, { ...view.clip, start }, target && own ? target.top - own.top : 0, true);
					}
				}
				const anchor = project.clips.find(clip => clip.id === drag.anchor);
				const start = plan.starts.get(drag.anchor);
				if (anchor && start !== undefined) {
					this.readout(e, `${studioDelta(start - anchor.start)}  ${formatStudioTime(start)}`);
				}
				this.showGuide(plan.snappedAt);
				break;
			}
			case 'trim': {
				const clip = drag.clip;
				const plan = planStudioTrim(clip, this.session.asset(clip), drag.edge, time, this.snap(e, clip.id));
				drag.plan = plan;
				const into = clip.in + (plan.start - clip.start) * clip.speed;
				// A ripple at the start keeps the clip where it is: it shows later media and what follows closes up.
				this.setLive(clip, drag.ripple && drag.edge === 'start'
					? { ...clip, in: into, duration: plan.end - plan.start }
					: { ...clip, start: plan.start, duration: plan.end - plan.start, in: into });
				const delta = drag.edge === 'start' ? plan.start - clip.start : plan.end - studioClipEnd(clip);
				this.readout(e, `${studioDelta(delta)}  ${formatStudioTime(plan.end - plan.start)}`);
				this.showGuide(plan.snappedAt);
				break;
			}
			case 'roll': {
				const { earlier, later } = drag;
				const plan = planStudioRoll(earlier, this.session.asset(earlier), later, this.session.asset(later), time, this.snap(e, earlier.id));
				drag.at = plan.at;
				this.setLive(earlier, { ...earlier, duration: plan.at - earlier.start });
				this.setLive(later, { ...later, start: plan.at, duration: studioClipEnd(later) - plan.at, in: later.in + (plan.at - later.start) * later.speed });
				this.readout(e, `${studioDelta(plan.at - later.start)}  ${formatStudioTime(plan.at)}`);
				this.showGuide(plan.snappedAt);
				break;
			}
			case 'slip': {
				const clip = drag.clip;
				const asset = this.session.asset(clip);
				// The media follows the pointer: dragged right, the clip shows what came earlier.
				drag.by = planStudioSlip(clip, asset, -(e.clientX - drag.startX) / this.zoomLevel * clip.speed, asset?.fps || fps);
				this.setLive(clip, { ...clip, in: clip.in + drag.by });
				this.readout(e, `${studioDelta(drag.by)}  ${formatStudioTime(clip.in + drag.by)}`);
				break;
			}
			case 'slide': {
				const clip = drag.clip;
				const by = planStudioSlide(project, clip, (e.clientX - drag.startX) / this.zoomLevel);
				drag.by = by;
				const near = studioNeighbours(project, clip);
				this.setLive(clip, { ...clip, start: clip.start + by });
				if (near.before && near.touchesBefore) {
					this.setLive(near.before, { ...near.before, duration: near.before.duration + by });
				}
				if (near.after && near.touchesAfter) {
					this.setLive(near.after, { ...near.after, start: near.after.start + by, duration: near.after.duration - by, in: near.after.in + by * near.after.speed });
				}
				this.readout(e, `${studioDelta(by)}  ${formatStudioTime(clip.start + by)}`);
				break;
			}
			case 'fade': {
				const clip = drag.clip;
				const other = (drag.edge === 'in' ? clip.audioFadeOut : clip.audioFadeIn) ?? 0;
				const wanted = drag.edge === 'in' ? time - clip.start : studioClipEnd(clip) - time;
				const seconds = Math.min(Math.max(0, clip.duration - other), Math.max(0, Math.round(wanted * fps) / fps));
				drag.seconds = seconds;
				const next = drag.edge === 'in' ? { ...clip, audioFadeIn: seconds } : { ...clip, audioFadeOut: seconds };
				this.setLive(clip, next);
				this.session.setLive(next);
				this.readout(e, `${drag.edge === 'in' ? localize('voltStudio.fadeIn', "Fade in") : localize('voltStudio.fadeOut', "Fade out")}  ${formatStudioTime(seconds)}`);
				break;
			}
			case 'volume': {
				const clip = drag.clip;
				const moved = (drag.startY - e.clientY) / drag.reach * 2 * (e.shiftKey ? 0.25 : 1);
				let volume = Math.min(2, Math.max(0, clip.volume + moved));
				if (!e.shiftKey && Math.abs(volume - 1) < 0.04) {
					volume = 1;
				}
				volume = Math.round(volume * 1000) / 1000;
				drag.volume = volume;
				const next = { ...clip, volume };
				this.setLive(clip, next);
				this.session.setLive(next);
				this.readout(e, studioVolumeDb(volume));
				break;
			}
			case 'transition': {
				const clip = drag.clip;
				const transition = drag.edge === 'in' ? clip.transitionIn : clip.transitionOut;
				if (!transition) {
					break;
				}
				const wanted = drag.edge === 'in' ? time - clip.start : studioClipEnd(clip) - time;
				const seconds = Math.min(clip.duration, Math.max(1 / fps, Math.round(wanted * fps) / fps));
				drag.seconds = seconds;
				const changed = { ...transition, duration: seconds };
				this.setLive(clip, drag.edge === 'in' ? { ...clip, transitionIn: changed } : { ...clip, transitionOut: changed });
				this.readout(e, `${STUDIO_TRANSITIONS[transition.type]}  ${formatStudioTime(seconds)}`);
				break;
			}
			case 'key': {
				if (!drag.keys && Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD) {
					return;
				}
				const clip = drag.clip;
				const keys = clip.keyframes?.[drag.prop] ?? [];
				const moved = studioKeysMoved(keys, drag.index, time - clip.start, clip.duration, fps);
				drag.keys = moved;
				const at = Math.min(clip.duration, Math.max(0, Math.round((time - clip.start) * fps) / fps));
				this.selectedKey = { clipId: clip.id, prop: drag.prop, t: at };
				this.setLive(clip, { ...clip, keyframes: { ...clip.keyframes, [drag.prop]: moved } });
				this.readout(e, `${drag.prop}  ${formatStudioTime(at)}  ${Math.round((keys[drag.index]?.value ?? 0) * 100) / 100}`);
				break;
			}
		}
		this.invalidate();
	}

	private release(pointerId: number, target: HTMLElement): Drag | undefined {
		const drag = this.drag;
		if (!drag || drag.pointerId !== pointerId) {
			return undefined;
		}
		this.drag = undefined;
		this.dragBounds = undefined;
		if (target.hasPointerCapture(pointerId)) {
			target.releasePointerCapture(pointerId);
		}
		this.showGuide(undefined);
		this.readout(undefined);
		this.marquee.hidden = true;
		this.element.classList.remove('dragging');
		return drag;
	}

	/** The clips go back to where the project says they are. */
	private clearLive(): void {
		for (const view of this.clipViews.values()) {
			if (view.live || view.dy) {
				view.live = undefined;
				view.dy = 0;
				view.drawn = '';
				view.partsKey = '';
				view.element.classList.remove('live');
			}
		}
		this.invalidate();
	}

	/** Letting go is where a drag becomes operations: one apply for the whole gesture. */
	private async onPointerUp(e: PointerEvent, target: HTMLElement): Promise<void> {
		const drag = this.release(e.pointerId, target);
		if (!drag) {
			return;
		}
		const ops: IStudioOp[] = [];
		switch (drag.kind) {
			case 'marquee':
				if (!drag.started) {
					if (!drag.base.length) {
						this.session.select([]);
						this.session.setRange(undefined);
					}
					this.session.seek(drag.fromTime);
				}
				break;
			case 'move':
				if (drag.started && drag.plan) {
					ops.push(...studioMoveOps(this.session.project, drag.plan));
				} else if (!drag.started && this.session.selection.size > 1) {
					// A plain click on one of several selected clips leaves just that one (and its group).
					this.session.select(studioWithGroups(this.session.project, [drag.anchor]));
				}
				break;
			case 'trim': {
				const op = drag.plan ? studioTrimOp(drag.clip, drag.plan) : undefined;
				if (op) {
					ops.push(drag.ripple ? { ...op, type: 'ripple_trim' } : op);
				}
				break;
			}
			case 'roll':
				if (drag.at !== undefined && Math.abs(drag.at - drag.later.start) > 1e-6) {
					ops.push({ type: 'roll_edit', id: drag.earlier.id, at: drag.at });
				}
				break;
			case 'slip':
			case 'slide':
				if (Math.abs(drag.by) > 1e-6) {
					ops.push({ type: drag.kind === 'slip' ? 'slip_clip' : 'slide_clip', id: drag.clip.id, by: drag.by });
				}
				break;
			case 'fade':
				if (drag.seconds !== undefined) {
					ops.push({ type: 'set_clip', id: drag.clip.id, [drag.edge === 'in' ? 'audioFadeIn' : 'audioFadeOut']: drag.seconds });
				}
				break;
			case 'volume':
				if (drag.volume !== undefined && Math.abs(drag.volume - drag.clip.volume) > 1e-4) {
					ops.push({ type: 'set_clip', id: drag.clip.id, volume: drag.volume });
				}
				break;
			case 'transition': {
				const transition = drag.edge === 'in' ? drag.clip.transitionIn : drag.clip.transitionOut;
				if (transition && drag.seconds !== undefined && Math.abs(drag.seconds - transition.duration) > 1e-6) {
					ops.push({ type: 'set_transition', id: drag.clip.id, edge: drag.edge, transition: transition.type, duration: drag.seconds });
				}
				break;
			}
			case 'key':
				if (drag.keys) {
					ops.push({ type: 'set_keyframes', id: drag.clip.id, prop: drag.prop, keys: drag.keys });
				}
				break;
		}
		if (ops.length) {
			await this.session.apply(ops);
		}
		if (drag.kind === 'fade' || drag.kind === 'volume') {
			this.session.setLive(undefined, drag.clip.id);
		}
		// Whether the project took it or not, the clips go where the project says they are.
		this.clearLive();
	}

	private cancelDrag(pointerId: number, target: HTMLElement): void {
		const drag = this.release(pointerId, target);
		if (drag) {
			if (drag.kind === 'fade' || drag.kind === 'volume') {
				this.session.setLive(undefined, drag.clip.id);
			}
			this.clearLive();
		}
	}

	/** `time` on a nearby edge, marker or the playhead, else on a frame. */
	private snapTime(time: number, e: { readonly altKey: boolean } = { altKey: false }): number {
		const plan = planStudioTrim({ id: '', trackId: '', start: time, duration: 1, in: 0, speed: 1, volume: 1, origin: 'human' }, undefined, 'start', time, this.snap(e));
		return plan.start;
	}

	private removeSelectedKey(): boolean {
		const selected = this.selectedKey;
		const clip = selected ? this.session.project.clips.find(candidate => candidate.id === selected.clipId) : undefined;
		const keys = selected && clip ? clip.keyframes?.[selected.prop] : undefined;
		const index = selected && keys ? keys.findIndex(key => Math.abs(key.t - selected.t) < 1e-4) : -1;
		if (!selected || !clip || !keys || index < 0) {
			return false;
		}
		this.selectedKey = undefined;
		const left = studioKeysRemoved(keys, index);
		void this.session.apply([{ type: 'set_keyframes', id: clip.id, prop: selected.prop, keys: left.length ? left : null }]);
		return true;
	}

	//#endregion

	//#region Track headers

	apply(ops: readonly IStudioOp[]): void {
		void this.session.apply(ops);
	}

	/** A header toggle: the track flips, and the tracks grouped with it follow. */
	toggle(track: IStudioTrack, field: StudioTrackToggle): void {
		const value = !track[field];
		const members = track.group ? this.session.project.tracks.filter(candidate => candidate.group === track.group) : [track];
		void this.session.apply(members.map(member => ({ type: 'update_track', id: member.id, [field]: value })));
		this.refocus();
	}

	resize(trackId: string, height: number | undefined): void {
		const view = this.rowViews.get(trackId);
		if (!view) {
			return;
		}
		if (height === undefined) {
			this.laneHeights.delete(trackId);
		} else {
			this.laneHeights.set(trackId, Math.round(Math.min(MAX_LANE_HEIGHT, Math.max(MIN_LANE_HEIGHT, height))));
		}
		const next = this.laneHeights.get(trackId) ?? LANE_HEIGHTS[view.track.kind];
		view.row.style.height = `${next}px`;
		view.header.setHeight(next);
		this.measureRows();
		this.invalidate();
	}

	//#endregion

	//#region Menus

	/** A menu where the pointer is. */
	private menuAt<T>(e: MouseEvent, label: string, sections: readonly IVoltMenuSection<T>[], onPick: (data: T) => void): void {
		const root = this.element.getBoundingClientRect();
		const anchor = append(this.element, $('.volt-stl-menu-anchor'));
		anchor.style.transform = `translate3d(${Math.round(e.clientX - root.left)}px, ${Math.round(e.clientY - root.top)}px, 0)`;
		this.menu.value = showVoltMenu<T>(this.contextViewService, {
			anchor,
			position: 'below',
			align: 'left',
			gap: 2,
			width: 230,
			ariaLabel: label,
			sections,
			onPick: item => onPick(item.data),
			onHide: () => anchor.remove(),
		});
	}

	private onContextMenu(e: MouseEvent): void {
		const target = e.target as HTMLElement;
		if (target.closest('input, textarea')) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		const markerId = target.closest<HTMLElement>('.volt-stl-marker')?.dataset.marker;
		const marker = markerId ? this.session.project.markers.find(candidate => candidate.id === markerId) : undefined;
		if (marker) {
			this.menuAt<'edit' | 'remove'>(e, marker.label, [{
				id: 'marker', items: [
					{ id: 'edit', label: localize('voltStudio.editMarker', "Edit Marker"), data: 'edit' },
					{ id: 'remove', label: localize('voltStudio.removeMarker', "Delete Marker"), data: 'remove' },
				]
			}], pick => pick === 'edit' ? this.editMarker(marker) : void this.session.apply([{ type: 'remove_marker', id: marker.id }]));
			return;
		}
		if (target.closest('.volt-stl-ruler')) {
			const time = studioFrameTime(this.timeAt(e.clientX), this.session.project.fps);
			this.menuAt<'marker' | 'in' | 'out' | 'clear'>(e, localize('voltStudio.rulerMenu', "Ruler"), [{
				id: 'ruler', items: [
					{ id: 'marker', label: localize('voltStudio.addMarkerHere', "Add Marker Here"), data: 'marker' },
					{ id: 'in', label: localize('voltStudio.setInHere', "Set In Here"), data: 'in' },
					{ id: 'out', label: localize('voltStudio.setOutHere', "Set Out Here"), data: 'out' },
					{ id: 'clear', label: localize('voltStudio.clearRange', "Clear Range"), keybinding: 'X', disabled: !this.session.range, data: 'clear' },
				]
			}], pick => {
				switch (pick) {
					case 'marker': void this.session.apply([{ type: 'add_marker', at: time, label: localize('voltStudio.markerName', "Marker {0}", this.session.project.markers.length + 1) }]); break;
					case 'in': this.setIn(time); break;
					case 'out': this.setOut(time); break;
					case 'clear': this.session.setRange(undefined); break;
				}
			});
			return;
		}
		const trackId = target.closest<HTMLElement>('.volt-stl-row')?.dataset.track;
		const row = trackId ? this.rowViews.get(trackId) : undefined;
		if (row && target.closest('.volt-stl-head')) {
			this.showTrackMenu(e, row);
			return;
		}
		const clipId = target.closest<HTMLElement>('.volt-stl-clip')?.dataset.clip;
		const clip = clipId ? this.session.project.clips.find(candidate => candidate.id === clipId) : undefined;
		const view = clipId ? this.clipViews.get(clipId) : undefined;
		if (clip && view && this.editable(view)) {
			this.showClipMenu(e, clip, view);
		}
	}

	private showTrackMenu(e: MouseEvent, row: IRowView): void {
		const track = row.track;
		const groups = [...new Set(this.session.project.tracks.map(candidate => candidate.group).filter((group): group is string => !!group))];
		let fresh = groups.length + 1;
		while (groups.includes(localize('voltStudio.groupName', "Group {0}", fresh))) {
			fresh++;
		}
		const group: IVoltMenuItem<string>[] = [
			...groups.map(name => ({ id: `group:${name}`, label: name, checked: track.group === name, data: `group:${name}` })),
			{ id: 'group-new', label: localize('voltStudio.newGroup', "New Group"), data: `group:${localize('voltStudio.groupName', "Group {0}", fresh)}` },
		];
		this.menuAt<string>(e, track.name, [
			{
				id: 'track', items: [
					{ id: 'rename', label: localize('voltStudio.renameTrackItem', "Rename"), data: 'rename' },
					{ id: 'height', label: localize('voltStudio.resetHeight', "Reset Height"), disabled: !this.laneHeights.has(track.id), data: 'height' },
				]
			},
			{
				id: 'group', items: [
					{ id: 'group', label: localize('voltStudio.addToGroup', "Group"), data: '', submenu: { width: 200, sections: [{ id: 'groups', items: group }] } },
					{ id: 'ungroup', label: localize('voltStudio.ungroup', "Remove from Group"), disabled: !track.group, data: 'ungroup' },
				]
			},
			{ id: 'remove', items: [{ id: 'remove', label: localize('voltStudio.deleteTrack', "Delete Track"), data: 'remove' }] },
		], pick => {
			if (pick === 'rename') {
				row.header.startRename();
			} else if (pick === 'height') {
				this.resize(track.id, undefined);
			} else if (pick === 'ungroup') {
				void this.session.apply([{ type: 'update_track', id: track.id, group: null }]);
			} else if (pick === 'remove') {
				void this.session.apply([{ type: 'remove_track', id: track.id }]);
			} else if (pick.startsWith('group:')) {
				void this.session.apply([{ type: 'update_track', id: track.id, group: pick.slice('group:'.length) }]);
			}
		});
	}

	/** The properties a clip can animate: sound has a volume, pictures a place and an opacity, a text no scale or turn. */
	private keyframeProps(clip: IStudioClip, view: IClipView): StudioKeyframeProp[] {
		const asset = this.session.asset(clip);
		const sounds = view.kind === 'audio' || asset?.kind === 'audio' || (asset?.kind === 'video' && asset.hasAudio !== false);
		return STUDIO_KEYFRAME_PROPS.filter(prop => prop === 'volume' ? sounds : view.kind !== 'audio' && (!clip.text || (prop !== 'scale' && prop !== 'rotate')));
	}

	private showClipMenu(e: MouseEvent, clip: IStudioClip, view: IClipView): void {
		if (!this.session.selection.has(clip.id)) {
			this.session.select(studioWithGroups(this.session.project, [clip.id]));
		}
		// On a cut (near an edge that touches another clip) the transition is the cut's: it goes on the clip coming in.
		const box = view.element.getBoundingClientRect();
		const near = studioNeighbours(this.session.project, clip);
		const cut = e.clientX - box.left <= CUT_PIXELS && near.touchesBefore ? clip : box.right - e.clientX <= CUT_PIXELS && near.touchesAfter ? near.after : undefined;
		const transitions = (target: IStudioClip, edge: 'in' | 'out'): IVoltMenuItem<string>[] => {
			const current = edge === 'in' ? target.transitionIn : target.transitionOut;
			return [
				...(Object.keys(STUDIO_TRANSITIONS) as StudioTransitionType[]).map(type => ({ id: type, label: STUDIO_TRANSITIONS[type], checked: current?.type === type, data: `trans|${target.id}|${edge}|${type}` })),
				{ id: 'none', label: localize('voltStudio.noTransition', "None"), disabled: !current, data: `trans|${target.id}|${edge}|` },
			];
		};
		const props = this.keyframeProps(clip, view);
		const laneProp = studioKeyframeLaneProp(clip, this.kfProp);
		const keyProp = (this.kfProp && props.includes(this.kfProp) ? this.kfProp : undefined) ?? laneProp ?? props[0];
		const sections: IVoltMenuSection<string>[] = [
			{
				id: 'transition', items: cut
					? [{ id: 'cut', label: localize('voltStudio.addTransition', "Add Transition"), data: '', submenu: { width: 200, sections: [{ id: 'types', items: transitions(cut, 'in') }] } }]
					: [
						{ id: 'tin', label: localize('voltStudio.transitionIn', "Transition In"), data: '', submenu: { width: 200, sections: [{ id: 'types', items: transitions(clip, 'in') }] } },
						{ id: 'tout', label: localize('voltStudio.transitionOut', "Transition Out"), data: '', submenu: { width: 200, sections: [{ id: 'types', items: transitions(clip, 'out') }] } },
					]
			},
			{
				id: 'keys', items: props.length ? [
					{ id: 'kfprop', label: localize('voltStudio.keyframeProperty', "Keyframe Property"), data: '', submenu: { width: 180, sections: [{ id: 'props', items: props.map(prop => ({ id: prop, label: prop, checked: prop === keyProp, ...(clip.keyframes?.[prop]?.length ? { badge: String(clip.keyframes[prop]!.length) } : {}), data: `kfprop|${prop}` })) }] } },
					{ id: 'kfadd', label: localize('voltStudio.addKeyframe', "Add Keyframe at Playhead"), disabled: !keyProp || this.session.time < clip.start || this.session.time > studioClipEnd(clip), data: `kfadd|${keyProp ?? ''}` },
					{ id: 'kfclear', label: localize('voltStudio.clearKeyframes', "Clear Keyframes"), disabled: !laneProp, data: `kfclear|${laneProp ?? ''}` },
				] : []
			},
			{
				id: 'edit', items: [
					{ id: 'split', label: localize('voltStudio.split', "Split at Playhead"), keybinding: 'S', data: 'split' },
					{ id: 'duplicate', label: localize('voltStudio.duplicate', "Duplicate"), data: 'duplicate' },
					{ id: 'copy', label: localize('voltStudio.copy', "Copy"), data: 'copy' },
					{ id: 'delete', label: localize('voltStudio.deleteShort', "Delete"), keybinding: String.fromCharCode(0x232b), data: 'delete' },
					{ id: 'ripple', label: localize('voltStudio.rippleDelete', "Ripple Delete"), keybinding: `${String.fromCharCode(0x21e7)}${String.fromCharCode(0x232b)}`, data: 'ripple' },
				]
			},
			{ id: 'ask', items: [{ id: 'ask', label: localize('voltStudio.askSelection', "Ask About Selection"), data: 'ask' }] },
		];
		this.menuAt<string>(e, this.clipName(clip), sections.filter(section => section.items.length), pick => {
			const [what, a, b, c] = pick.split('|');
			switch (what) {
				case 'split': void this.actions.split(); break;
				case 'duplicate': void this.actions.duplicate(); break;
				case 'copy': this.copy(); break;
				case 'delete': void this.actions.remove(false); break;
				case 'ripple': void this.actions.remove(true); break;
				case 'ask': void this.actions.askAboutSelection(); break;
				case 'trans': void this.session.apply([{ type: 'set_transition', id: a, edge: b, transition: c || null }]); break;
				case 'kfprop':
					this.kfProp = a as StudioKeyframeProp;
					this.invalidate();
					break;
				case 'kfadd': {
					const prop = a as StudioKeyframeProp;
					const t = Math.min(clip.duration, Math.max(0, this.session.time - clip.start));
					const keys = clip.keyframes?.[prop];
					this.kfProp = prop;
					this.selectedKey = { clipId: clip.id, prop, t };
					void this.session.apply([{ type: 'set_keyframes', id: clip.id, prop, keys: studioKeysAdded(keys, t, studioKeyframeValue(keys, t) ?? studioKeyframeBase(clip, prop)) }]);
					break;
				}
				case 'kfclear': void this.session.apply([{ type: 'set_keyframes', id: clip.id, prop: a, keys: null }]); break;
			}
		});
	}

	/** A small card under the ruler for a marker's name, note and colour; Done, Enter or a click elsewhere keeps the change. */
	private editMarker(marker: IStudioMarker): void {
		this.popover.clear();
		const store = new DisposableStore();
		const card = append(this.element, $('.volt-stl-marker-card'));
		const label = append(card, $('input.volt-stl-field')) as HTMLInputElement;
		label.type = 'text';
		label.value = marker.label;
		label.placeholder = localize('voltStudio.markerLabel', "Name");
		label.setAttribute('aria-label', localize('voltStudio.markerLabel', "Name"));
		const note = append(card, $('textarea.volt-stl-field')) as HTMLTextAreaElement;
		note.rows = 2;
		note.value = marker.note ?? '';
		note.placeholder = localize('voltStudio.markerNote', "Note");
		note.setAttribute('aria-label', localize('voltStudio.markerNote', "Note"));
		const foot = append(card, $('.volt-stl-marker-foot'));
		const swatches = append(foot, $('.volt-stl-swatches'));
		let color = marker.color;
		const buttons: HTMLElement[] = [];
		for (const candidate of MARKER_COLORS) {
			const swatch = store.add(createVoltButton(swatches, 'ghost', { ariaLabel: candidate }));
			swatch.element.classList.add('volt-stl-swatch');
			swatch.element.style.setProperty('--volt-stl-swatch', candidate);
			swatch.element.classList.toggle('on', (color ?? MARKER_COLORS[0]).toLowerCase() === candidate);
			buttons.push(swatch.element);
			store.add(swatch.onDidClick(() => {
				color = candidate;
				buttons.forEach(button => button.classList.toggle('on', button === swatch.element));
			}));
		}
		const remove = store.add(createVoltButton(foot, 'ghost', { supportIcons: true, ariaLabel: localize('voltStudio.removeMarker', "Delete Marker") }));
		remove.label = '$(trash)';
		remove.element.classList.add('volt-stl-btn');
		setAgentTooltip(remove.element, localize('voltStudio.removeMarker', "Delete Marker"));
		const done = store.add(createVoltButton(foot, 'secondary'));
		done.label = localize('voltStudio.done', "Done");
		done.element.classList.add('volt-stl-done');

		const root = this.element.getBoundingClientRect();
		const ruler = this.rulerBox.getBoundingClientRect();
		const left = Math.round(Math.min(Math.max(4, ruler.left - root.left + this.x(marker.at) - 20), Math.max(4, root.width - 244)));
		card.style.transform = `translate3d(${left}px, ${Math.round(ruler.bottom - root.top + 2)}px, 0)`;

		let closed = false;
		const close = (commit: boolean) => {
			if (closed) {
				return;
			}
			closed = true;
			this.editingMarker = undefined;
			const name = label.value.trim();
			const text = note.value.trim();
			const op: IStudioOp = {
				type: 'update_marker', id: marker.id,
				...(name && name !== marker.label ? { label: name } : {}),
				...(text !== (marker.note ?? '') ? { note: text } : {}),
				...(color && color !== marker.color ? { color } : {}),
			};
			store.dispose();
			card.remove();
			if (commit && Object.keys(op).length > 2) {
				void this.session.apply([op]);
			}
		};
		this.editingMarker = marker.id;
		store.add(done.onDidClick(() => close(true)));
		store.add(remove.onDidClick(() => {
			close(false);
			void this.session.apply([{ type: 'remove_marker', id: marker.id }]);
		}));
		store.add(addDisposableListener(card, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			e.stopPropagation();
			if (e.key === 'Escape') {
				close(false);
			} else if (e.key === 'Enter' && (e.target === label || e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				close(true);
			}
		}));
		store.add(addDisposableListener(card, EventType.POINTER_DOWN, (e: PointerEvent) => e.stopPropagation()));
		store.add(addDisposableListener(getWindow(this.element), EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (!card.contains(e.target as Node)) {
				close(true);
			}
		}, true));
		this.popover.value = toDisposable(() => close(false));
		label.focus();
		label.select();
	}

	//#endregion

	//#region Drop

	private onDragOver(e: DragEvent): void {
		const types = e.dataTransfer?.types ?? [];
		if (types.includes(STUDIO_ASSET_MIME) || types.includes('Files') || types.some(type => /uri-list|resourceurls|codefiles/i.test(type))) {
			e.preventDefault();
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = 'copy';
			}
		}
	}

	/** Media dropped on a lane (from the Media list, the Explorer or the OS) lands there at that time. */
	private async onDrop(e: DragEvent): Promise<void> {
		e.preventDefault();
		const start = this.snapTime(this.timeAt(e.clientX));
		const trackId = this.trackAt(e.clientY);
		const assetId = e.dataTransfer?.getData(STUDIO_ASSET_MIME);
		const asset = assetId ? this.session.project.assets.find(candidate => candidate.id === assetId) : undefined;
		if (asset) {
			await this.actions.placeAsset(asset, trackId, start);
			return;
		}
		const files = extractEditorsDropData(e).map(item => item.resource).filter((resource): resource is URI => !!resource);
		if (files.length) {
			await this.actions.importFiles(files, { trackId, start });
		}
	}

	//#endregion
}

function pendingWord(kind: IStudioPending['kind']): string {
	switch (kind) {
		case 'added': return localize('voltStudio.pendingAdded', "adds this clip");
		case 'removed': return localize('voltStudio.pendingRemoved', "removes this clip");
		default: return localize('voltStudio.pendingChanged', "changes this clip");
	}
}
