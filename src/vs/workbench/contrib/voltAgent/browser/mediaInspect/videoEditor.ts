/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentVideoEditor.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getWindow, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { isMacintosh, isWeb } from '../../../../../base/common/platform.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVoltHostToolCall } from '../../../../services/voltRuntime/common/hostTools.js';
import { formatMediaSize, IVideoFacts, MEDIA_INSPECT_TOOL_NAME } from '../../../../services/voltRuntime/common/tools/mediaInspect.js';
import {
	acceptAllVideoCuts, acceptVideoCut, cropPixels, dismissAllVideoCuts, editedDuration, EMPTY_VIDEO_EDIT, isEmptyVideoEdit, IVideoCrop, IVideoEdit, IVideoRange, keptSegments, nextKeptTime, normalizeVideoEdit,
	rejectVideoCut, removedVideoRanges, removeVideoRange, restoreVideoCut, setVideoCrop, setVideoMuted, splitVideoAt, suggestedVideoCuts, VIDEO_SUGGEST_CUTS_TOOL_NAME, videoSegments,
} from '../../../../services/voltRuntime/common/tools/videoEdit.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../chrome/voltButton.js';
import { formatDuration, grabVideoFrame } from '../composer/agentVideoAttachments.js';
import { AgentEditor } from '../editor/agentEditor.js';
import { onDidChangeShownAgentChat, shownAgentChat } from '../editor/agentShownChat.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { IAgentMediaInspectService } from './agentMediaInspect.js';
import { IAgentVideoEditService } from './agentVideoEdit.js';
import { chatOwningTab, chatPaneForTab, openMediaTab } from './mediaTabChat.js';
import { centeredVideoCrop, VideoCropOverlay } from './videoCropOverlay.js';
import { VIDEO_EDITOR_ID, VideoEditorInput, VideoEditorMode, videoEditorMime } from './videoEditorInput.js';
import { computeVideoPeaks, VideoTimeline } from './videoTimeline.js';

/** One step of the frame buttons: the page cannot ask a video for its frame rate. */
const FRAME_STEP = 1 / 30;
/** Shift with an arrow key. */
const BIG_STEP = 1;
/** An arrow key in play mode, as players seek. */
const PLAYER_STEP = 5;
/** A file the app's own protocol does not serve is read into memory; up to this size. */
const MAX_BLOB_BYTES = 512 * 1024 * 1024;
/** The longest side of a frame sent to the chat. */
const FRAME_MAX_EDGE = 1920;
/** A changed file (the agent rendered it again) is loaded again once the writes settle. */
const RELOAD_DELAY_MS = 700;
const FRAMES_FOLDER = 'volt-video-frames';
/** The sound is decoded whole for its waveform: only for files and lengths that fit in memory. */
const MAX_WAVEFORM_BYTES = 150 * 1024 * 1024;
const MAX_WAVEFORM_SECONDS = 10 * 60;
/** Below these widths the secondary tools move into the More menu, and the inspector goes. */
const NARROW_WIDTH = 720;
const INSPECTOR_MIN_WIDTH = 520;
/** Room around the picture while cropping, so the handles at its edges can be caught. */
const CROP_MARGIN = 14;
const ZOOM_STEP = 1.6;

type Speed = '0.25' | '0.5' | '1' | '1.5' | '2';
const SPEEDS: readonly Speed[] = ['0.25', '0.5', '1', '1.5', '2'];

type Aspect = 'free' | 'original' | '9:16' | '4:5' | '1:1' | '16:9';
const ASPECTS: readonly { readonly id: Aspect; readonly ratio?: number }[] = [
	{ id: 'free' }, { id: 'original' }, { id: '9:16', ratio: 9 / 16 }, { id: '4:5', ratio: 4 / 5 }, { id: '1:1', ratio: 1 }, { id: '16:9', ratio: 16 / 9 },
];

/** For chip labels (a name, a dot, a time range): by code, the sources stay ASCII. */
const EN_DASH = String.fromCharCode(0x2013);
const MIDDLE_DOT = String.fromCharCode(0xb7);

type AgentAction = 'cuts' | 'silence' | 'best' | 'vertical' | 'describe' | 'frame' | 'clip' | 'whole';
type MoreAction = 'zoomIn' | 'zoomOut' | 'fit' | 'mute' | 'crop' | 'ask' | 'whole' | 'studio' | 'frame' | 'clip';

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * Volt's video tab: an editor for a video file, in the way CapCut is one. The picture plays over a
 * timeline with a filmstrip and the sound's waveform; the user cuts parts out (In/Out and Delete,
 * or Split and Delete), crops the picture, mutes the sound, and sees the result play as it will be,
 * with every change undoable. Nothing touches the file: the edit is a list Volt keeps, and Export
 * writes a new file from it with ffmpeg. The chat's agent works on the same list (red suggestions
 * the user accepts or rejects on the timeline, or direct edits), and frames, clips and a "suggest
 * cuts" request go from here to the chat's composer.
 */
export class VideoEditor extends EditorPane {

	static readonly ID = VIDEO_EDITOR_ID;

	private root!: HTMLElement;
	private stage!: HTMLElement;
	private frameEl!: HTMLElement;
	private message!: HTMLElement;
	private video!: HTMLVideoElement;
	private cropOverlay!: VideoCropOverlay;
	private cropBar!: HTMLElement;
	private timeline!: VideoTimeline;
	private timeEl!: HTMLElement;
	private resultEl!: HTMLElement;
	private suggestionBar!: HTMLElement;
	private suggestionText!: HTMLElement;
	private inspector!: HTMLElement;
	private panel!: HTMLElement;
	private playBar!: HTMLElement;
	private playFacts!: HTMLElement;
	private mode: VideoEditorMode = 'edit';
	private playButton!: Button;
	private undoButton!: Button;
	private redoButton!: Button;
	private splitButton!: Button;
	private deleteButton!: Button;
	private cropButton!: Button;
	private muteButton!: Button;
	private clearButton!: Button;
	private agentButton!: Button;
	private exportButton!: Button;
	private cancelButton!: Button;
	private moreButton!: Button;
	private controls: Button[] = [];

	private resource: URI | undefined;
	/** The file's key in the edit service: its path on disk. */
	private key: string | undefined;
	private url: string | undefined;
	private duration = 0;
	private sourceShown = false;
	private edit: IVideoEdit = EMPTY_VIDEO_EDIT;
	private facts: IVideoFacts | undefined;
	private markIn: number | undefined;
	private markOut: number | undefined;
	private selectedSegment: IVideoRange | undefined;
	private selectedCut: string | undefined;
	private cropMode = false;
	/** The crop while its rectangle is being dragged, before it is written to the edit. */
	private liveCrop: IVideoCrop | undefined;
	private busy = false;
	private width = 0;
	private waveformRun = 0;

	private readonly source = this._register(new MutableDisposable<IDisposable>());
	private readonly inputStore = this._register(new DisposableStore());
	private readonly frameLoop = this._register(new MutableDisposable<IDisposable>());
	private readonly exportClock = this._register(new MutableDisposable<IDisposable>());
	private readonly moreMenu = this._register(new MutableDisposable<IDisposable>());
	private readonly reloadScheduler = this._register(new RunOnceScheduler(() => void this.reload(), RELOAD_DELAY_MS));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILabelService private readonly labelService: ILabelService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentVideoEditService private readonly edits: IAgentVideoEditService,
		@ICommandService private readonly commandService: ICommandService,
		@IAgentMediaInspectService private readonly mediaInspect: IAgentMediaInspectService,
	) {
		super(VideoEditor.ID, group, telemetryService, themeService, storageService);
	}

	//#region Building the pane

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.volt-video-editor'));
		this.root.tabIndex = 0;
		this.root.setAttribute('role', 'group');
		this.root.setAttribute('aria-label', localize('voltVideo.aria', "Video editor"));

		this.stage = append(this.root, $('.volt-video-stage'));
		this.frameEl = append(this.stage, $('.volt-video-frame'));
		this.video = append(this.frameEl, $('video.volt-video-player')) as HTMLVideoElement;
		this.video.playsInline = true;
		this.video.preload = 'auto';
		this.video.disablePictureInPicture = true;
		this.cropOverlay = this._register(new VideoCropOverlay(this.frameEl, (crop, done) => this.onCropDrag(crop, done)));
		this.message = append(this.stage, $('.volt-video-message'));
		this.message.hidden = true;

		this.buildCropBar(this.root);
		this.buildPlayBar(this.root);
		const panel = this.panel = append(this.root, $('.volt-video-panel'));
		this.buildTools(append(panel, $('.volt-video-tools')));
		this.buildSuggestionBar(panel);
		this.timeline = this._register(new VideoTimeline(panel, {
			seek: time => this.scrub(time),
			setMarks: (markIn, markOut) => {
				this.markIn = markIn;
				this.markOut = markOut;
				this.renderSelection();
			},
			selectSegment: segment => this.select(segment, undefined),
			selectCut: id => this.selectSuggestion(id),
			restoreCut: id => this.apply(restoreVideoCut(this.edit, id, this.duration)),
			acceptCut: id => this.apply(acceptVideoCut(this.edit, id, this.duration)),
			rejectCut: id => this.apply(rejectVideoCut(this.edit, id, this.duration)),
		}));
		this.inspector = append(panel, $('.volt-video-inspector'));

		this._register(addDisposableListener(this.video, 'loadedmetadata', () => this.onLoaded()));
		this._register(addDisposableListener(this.video, 'durationchange', () => this.onLoaded()));
		this._register(addDisposableListener(this.video, 'timeupdate', () => this.onTime()));
		this._register(addDisposableListener(this.video, 'seeked', () => this.renderTime()));
		this._register(addDisposableListener(this.video, 'play', () => this.onPlayState()));
		this._register(addDisposableListener(this.video, 'pause', () => this.onPlayState()));
		this._register(addDisposableListener(this.video, 'ended', () => this.onPlayState()));
		this._register(addDisposableListener(this.video, 'error', () => {
			if (this.resource) {
				this.showMessage(localize('voltVideo.failed', "This video could not be played. Its format may not be one the app decodes (H.264, VP9 and AV1 are), or the file was moved."));
			}
		}));
		// The player's own controls take clicks in play mode.
		this._register(addDisposableListener(this.video, EventType.CLICK, () => {
			if (this.mode === 'edit') {
				this.togglePlay();
			}
		}));
		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => this.onKeyDown(e)));
		// The timeline takes its pointer for scrubbing; the keys still belong to the editor.
		this._register(addDisposableListener(panel, EventType.POINTER_DOWN, e => {
			if (!(e.target as HTMLElement).closest('button')) {
				this.root.focus({ preventScroll: true });
			}
		}));
		this._register(this.edits.onDidChange(path => {
			if (path === this.key) {
				this.onEditChanged();
			}
		}));
		// The strip of what the chat's agent has looked at follows its looks, and the chat on screen.
		this._register(this.mediaInspect.onDidChangeSeen?.(e => {
			if (e.path === this.key) {
				this.renderSeen();
			}
		}) ?? Disposable.None);
		this._register(onDidChangeShownAgentChat(() => this.renderSeen()));
		this._register(this.edits.onDidChangeExport(path => {
			if (path === this.key) {
				this.renderExport();
			}
		}));
		this.setEnabled(false);
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, shortcut: string | undefined, run: () => void, secondary = false): Button {
		const button = this._register(createVoltButton(parent, 'ghost', { supportIcons: true, ariaLabel: label }));
		button.label = `$(${icon})`;
		button.element.classList.add('volt-video-icon-button');
		button.element.classList.toggle('volt-video-secondary', secondary);
		setAgentTooltip(button.element, label, shortcut);
		this._register(button.onDidClick(run));
		this.controls.push(button);
		return button;
	}

	private textButton(parent: HTMLElement, kind: VoltButtonKind, label: string, tooltip: string, shortcut: string | undefined, run: () => void, secondary = false): Button {
		const button = this._register(createVoltButton(parent, kind, { supportIcons: true }));
		button.label = label;
		button.element.classList.toggle('volt-video-secondary', secondary);
		setAgentTooltip(button.element, tooltip, shortcut);
		this._register(button.onDidClick(run));
		this.controls.push(button);
		return button;
	}

	private buildTools(row: HTMLElement): void {
		const mod = isMacintosh ? String.fromCharCode(0x2318) : 'Ctrl+';
		const shift = isMacintosh ? String.fromCharCode(0x21e7) : 'Shift+';

		const transport = append(row, $('.volt-video-group'));
		this.iconButton(transport, 'chevron-left', localize('voltVideo.prevFrame', "Previous Frame"), String.fromCharCode(0x2190), () => this.step(-FRAME_STEP));
		this.playButton = this.iconButton(transport, 'play', localize('voltVideo.play', "Play"), localize('voltVideo.spaceKey', "Space"), () => this.togglePlay());
		this.playButton.element.classList.add('volt-video-play');
		this.iconButton(transport, 'chevron-right', localize('voltVideo.nextFrame', "Next Frame"), String.fromCharCode(0x2192), () => this.step(FRAME_STEP));
		this.timeEl = append(transport, $('.volt-video-time'));
		this.timeEl.textContent = '0:00.0 / 0:00.0';
		this.resultEl = append(transport, $('.volt-video-result'));
		const speeds = createVoltDropdown<Speed>(transport, this.contextViewService, {
			options: SPEEDS.map(speed => ({ id: speed, label: `${speed}x` })),
			value: '1',
			ariaLabel: localize('voltVideo.speed', "Playback Speed"),
			width: 120,
			onChange: speed => {
				this.video.playbackRate = Number(speed);
			},
		}, this._store);
		speeds.element.classList.add('volt-video-speed');
		setAgentTooltip(speeds.element, localize('voltVideo.speed', "Playback Speed"));

		append(row, $('.volt-video-sep'));
		const editing = append(row, $('.volt-video-group'));
		this.undoButton = this.iconButton(editing, 'discard', localize('voltVideo.undo', "Undo"), `${mod}Z`, () => this.undo());
		this.redoButton = this.iconButton(editing, 'redo', localize('voltVideo.redo', "Redo"), `${shift}${mod}Z`, () => this.redo());
		this.textButton(editing, 'ghost', localize('voltVideo.in', "In"), localize('voltVideo.markInTip', "Mark In: start the selection at this frame"), 'I', () => this.mark('in')).element.classList.add('volt-video-mark');
		this.textButton(editing, 'ghost', localize('voltVideo.out', "Out"), localize('voltVideo.markOutTip', "Mark Out: end the selection at this frame"), 'O', () => this.mark('out')).element.classList.add('volt-video-mark');
		this.clearButton = this.iconButton(editing, 'close', localize('voltVideo.clearRange', "Clear Selection"), 'Esc', () => this.clearSelection());
		this.splitButton = this.iconButton(editing, 'split-horizontal', localize('voltVideo.split', "Split at Playhead"), 'S', () => this.split());
		this.deleteButton = this.iconButton(editing, 'trash', localize('voltVideo.delete', "Delete Selection"), String.fromCharCode(0x232b), () => this.deleteSelection());
		this.cropButton = this.textButton(editing, 'ghost', localize('voltVideo.crop', "Crop"), localize('voltVideo.cropTip', "Crop the picture"), 'C', () => this.toggleCrop(), true);
		this.cropButton.element.classList.add('volt-video-mark');
		this.muteButton = this.iconButton(editing, 'unmute', localize('voltVideo.mute', "Mute Audio in the Result"), 'M', () => this.toggleMute(), true);

		append(row, $('.volt-video-sep.volt-video-secondary'));
		const zoom = append(row, $('.volt-video-group.volt-video-secondary'));
		this.iconButton(zoom, 'zoom-out', localize('voltVideo.zoomOut', "Zoom Out"), '-', () => this.timeline.zoom(1 / ZOOM_STEP));
		this.iconButton(zoom, 'zoom-in', localize('voltVideo.zoomIn', "Zoom In"), '+', () => this.timeline.zoom(ZOOM_STEP));
		this.iconButton(zoom, 'screen-full', localize('voltVideo.fit', "Fit the Whole Video"), '0', () => this.timeline.fit());

		const actions = append(row, $('.volt-video-group.volt-video-actions'));
		// Everything the agent can do with this video sits behind one button.
		this.agentButton = this.textButton(actions, 'ghost', `$(comment-discussion) ${localize('voltVideo.agent', "Agent")} $(chevron-down)`, localize('voltVideo.agentTip', "Ask the agent: suggest cuts, remove silences, reframe, or ask about a frame or a part. The file is never uploaded; the agent reads the parts it needs."), undefined, () => this.showAgentMenu(), true);
		this.agentButton.element.classList.add('volt-video-agent');
		this.textButton(actions, 'ghost', `$(layers) ${localize('voltVideo.studioShort', "Studio")}`, localize('voltVideo.studioTip', "Open in Studio: make a multitrack project from this video"), undefined, () => void this.openInStudio(), true);
		append(actions, $('.volt-video-sep'));
		this.moreButton = this.iconButton(actions, 'kebab-vertical', localize('voltVideo.more', "More"), undefined, () => this.showMore());
		this.moreButton.element.classList.add('volt-video-more');
		this.cancelButton = this._register(createVoltButton(actions, 'ghost', { supportIcons: true, ariaLabel: localize('voltVideo.cancelExport', "Cancel Export") }));
		this.cancelButton.label = '$(close)';
		this.cancelButton.element.classList.add('volt-video-icon-button');
		this.cancelButton.element.hidden = true;
		setAgentTooltip(this.cancelButton.element, localize('voltVideo.cancelExport', "Cancel Export"));
		this._register(this.cancelButton.onDidClick(() => {
			if (this.key) {
				this.edits.cancelExport(this.key);
			}
		}));
		this.exportButton = this.textButton(actions, 'primary', localize('voltVideo.export', "Export"), localize('voltVideo.exportTip', "Write the edited video to a new file beside this one"), undefined, () => void this.export());
		this.exportButton.element.classList.add('volt-video-export');
	}

	private buildCropBar(parent: HTMLElement): void {
		this.cropBar = append(parent, $('.volt-video-cropbar'));
		this.cropBar.hidden = true;
		append(this.cropBar, $('.volt-video-cropbar-label')).textContent = localize('voltVideo.cropShape', "Shape");
		createVoltDropdown<Aspect>(this.cropBar, this.contextViewService, {
			options: ASPECTS.map(aspect => ({ id: aspect.id, label: aspect.id === 'free' ? localize('voltVideo.aspectFree', "Free") : aspect.id === 'original' ? localize('voltVideo.aspectOriginal', "Original") : aspect.id })),
			value: 'free',
			ariaLabel: localize('voltVideo.cropShapeAria', "Crop Shape"),
			width: 150,
			onChange: id => this.setAspect(id),
		}, this._store);
		const reset = this._register(createVoltButton(this.cropBar, 'ghost'));
		reset.label = localize('voltVideo.cropReset', "Reset");
		this._register(reset.onDidClick(() => {
			this.liveCrop = undefined;
			this.apply(setVideoCrop(this.edit, undefined));
		}));
		const done = this._register(createVoltButton(this.cropBar, 'secondary'));
		done.label = localize('voltVideo.cropDone', "Done");
		this._register(done.onDidClick(() => this.toggleCrop()));
		append(this.cropBar, $('.volt-video-cropbar-size'));
	}

	/** Play mode's one row under the picture: what the file is, and the way into the editor. */
	private buildPlayBar(parent: HTMLElement): void {
		this.playBar = append(parent, $('.volt-video-playbar'));
		this.playBar.hidden = true;
		this.playFacts = append(this.playBar, $('.volt-video-playbar-facts'));
		const edit = this._register(createVoltButton(this.playBar, 'secondary', { supportIcons: true }));
		edit.label = `$(edit) ${localize('voltVideo.editVideo', "Edit Video")}`;
		setAgentTooltip(edit.element, localize('voltVideo.editVideoTip', "Open the timeline editor: cut, crop, mute, export, or ask the agent"));
		this._register(edit.onDidClick(() => this.setMode('edit')));
	}

	private setMode(mode: VideoEditorMode): void {
		const input = this.input;
		if (input instanceof VideoEditorInput) {
			input.mode = mode;
		} else {
			this.applyMode(mode);
		}
	}

	/** Play: the picture with the player's own controls. Edit: the timeline, tools and inspector. */
	private applyMode(mode: VideoEditorMode): void {
		this.mode = mode;
		const play = mode === 'play';
		if (play && this.cropMode) {
			this.toggleCrop();
		}
		this.root.classList.toggle('volt-video-play-mode', play);
		this.root.setAttribute('aria-label', play ? localize('voltVideo.playerAria', "Video player") : localize('voltVideo.aria', "Video editor"));
		this.panel.hidden = play;
		this.playBar.hidden = !play;
		this.video.controls = play;
		// The result's mute belongs to the editor; the player plays the file as it is.
		this.video.muted = !play && !!this.edit.muted;
		this.renderPlayFacts();
		if (!play) {
			this.timeline.layout();
		}
		this.layoutStage();
	}

	private renderPlayFacts(): void {
		const parts: string[] = [];
		if (this.video.videoWidth && this.video.videoHeight) {
			parts.push(`${this.video.videoWidth}x${this.video.videoHeight}`);
		}
		if (this.duration) {
			parts.push(formatDuration(this.duration));
		}
		this.playFacts.textContent = parts.join(` ${MIDDLE_DOT} `);
	}

	private buildSuggestionBar(parent: HTMLElement): void {
		this.suggestionBar = append(parent, $('.volt-video-suggestions'));
		this.suggestionBar.hidden = true;
		append(this.suggestionBar, $('.volt-video-suggestions-dot'));
		this.suggestionText = append(this.suggestionBar, $('.volt-video-suggestions-text'));
		const removeAll = this._register(createVoltButton(this.suggestionBar, 'ghost'));
		removeAll.label = localize('voltVideo.removeAll', "Remove All");
		this._register(removeAll.onDidClick(() => this.apply(acceptAllVideoCuts(this.edit, this.duration))));
		const dismissAll = this._register(createVoltButton(this.suggestionBar, 'ghost'));
		dismissAll.label = localize('voltVideo.dismissAll', "Dismiss All");
		this._register(dismissAll.onDidClick(() => this.apply(dismissAllVideoCuts(this.edit, this.duration))));
	}

	//#endregion

	//#region The file

	override async setInput(input: VideoEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		this.inputStore.clear();
		this.reloadScheduler.cancel();
		const resource = input.resource;
		this.resource = resource;
		this.key = resource.scheme === Schemas.file ? resource.fsPath : resource.toString();
		this.markIn = undefined;
		this.markOut = undefined;
		this.selectedSegment = undefined;
		this.selectedCut = undefined;
		this.facts = undefined;
		this.liveCrop = undefined;
		if (this.cropMode) {
			this.toggleCrop();
		}
		this.applyMode(input.mode);
		this.inputStore.add(input.onDidChangeMode(mode => this.applyMode(mode)));
		await this.load(resource, 0);
		if (token.isCancellationRequested || this.resource !== resource) {
			return;
		}
		try {
			this.inputStore.add(this.fileService.watch(resource));
			this.inputStore.add(this.fileService.onDidFilesChange(e => {
				if (e.contains(resource)) {
					this.reloadScheduler.schedule();
				}
			}));
		} catch {
			// A provider that cannot watch: the video is simply not reloaded on change.
		}
	}

	override clearInput(): void {
		this.inputStore.clear();
		this.reloadScheduler.cancel();
		this.resource = undefined;
		this.key = undefined;
		this.unload();
		super.clearInput();
	}

	/** The agent wrote the file again: show the new one at the time the old one was at. */
	private async reload(): Promise<void> {
		const resource = this.resource;
		if (resource) {
			if (this.key) {
				this.edits.forgetFacts(this.key);
			}
			this.facts = undefined;
			await this.load(resource, this.video.currentTime || 0);
		}
	}

	private unload(): void {
		this.frameLoop.clear();
		this.waveformRun++;
		this.video.pause();
		this.video.removeAttribute('src');
		this.video.load();
		this.source.clear();
		this.url = undefined;
		this.duration = 0;
		this.sourceShown = false;
		this.timeline.setSource({ duration: 0, aspect: 16 / 9, url: undefined });
		this.timeline.setWaveform(undefined);
		this.setEnabled(false);
	}

	private async load(resource: URI, at: number): Promise<void> {
		this.unload();
		this.message.hidden = true;
		this.frameEl.hidden = false;
		let url: string;
		try {
			// The app serves .mp4 files from disk itself, so a long video streams and seeks without being read whole.
			if (!isWeb && resource.scheme === Schemas.file && /\.mp4$/i.test(resource.path)) {
				// A new address per load: the file may have been rendered again under the same name.
				url = FileAccess.uriToBrowserUri(resource).with({ query: `t=${Date.now()}` }).toString();
			} else {
				const stat = await this.fileService.stat(resource);
				if (stat.size > MAX_BLOB_BYTES) {
					this.showMessage(localize('voltVideo.tooLarge', "This video is too large to open here ({0} MB). Videos in .mp4 files open at any size.", Math.round(stat.size / (1024 * 1024))));
					return;
				}
				const file = await this.fileService.readFile(resource);
				if (this.resource !== resource) {
					return;
				}
				const blobUrl = URL.createObjectURL(new Blob([file.value.buffer as Uint8Array<ArrayBuffer>], { type: videoEditorMime(resource) ?? 'video/mp4' }));
				this.source.value = toDisposable(() => URL.revokeObjectURL(blobUrl));
				url = blobUrl;
			}
		} catch {
			this.showMessage(localize('voltVideo.missing', "This video could not be read. The file may have been moved or deleted."));
			return;
		}
		if (this.resource !== resource) {
			return;
		}
		this.url = url;
		this.video.src = url;
		if (at > 0) {
			const once = addDisposableListener(this.video, 'loadedmetadata', () => {
				once.dispose();
				this.seek(at);
			});
			this.inputStore.add(once);
		}
		this.video.load();
	}

	private showMessage(text: string): void {
		this.unload();
		this.frameEl.hidden = true;
		this.message.textContent = text;
		this.message.hidden = false;
	}

	private onLoaded(): void {
		const duration = this.video.duration;
		this.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
		this.renderPlayFacts();
		if (this.markIn !== undefined && this.markIn > this.duration) {
			this.markIn = undefined;
		}
		if (this.markOut !== undefined && this.markOut > this.duration) {
			this.markOut = undefined;
		}
		if (this.duration > 0 && !this.sourceShown && this.video.videoWidth) {
			this.sourceShown = true;
			const ratio = this.video.videoWidth / this.video.videoHeight;
			this.cropOverlay.setPictureRatio(ratio);
			this.timeline.setSource({ duration: this.duration, aspect: ratio, url: this.url });
			this.loadFacts();
			void this.loadWaveform();
			this.renderSeen();
		}
		this.setEnabled(this.duration > 0);
		this.onEditChanged();
		this.renderExport();
	}

	/** What ffprobe knows of the file, for the inspector (and whether there is sound to draw). */
	private loadFacts(): void {
		const key = this.key;
		if (!key || this.resource?.scheme !== Schemas.file) {
			return;
		}
		void this.edits.facts(key, this.execCall()).then(facts => {
			if (this.key === key && !('error' in facts)) {
				this.facts = facts;
				this.renderInspector();
				if (!facts.audio) {
					this.waveformRun++;
					this.timeline.setWaveform(undefined, localize('voltVideo.noAudio', "No audio"));
				}
			}
		});
	}

	/** Decodes the file's sound and hands its peaks to the timeline; small and short files only. */
	private async loadWaveform(): Promise<void> {
		const resource = this.resource;
		const run = ++this.waveformRun;
		const current = () => run === this.waveformRun && this.resource === resource;
		if (!resource) {
			return;
		}
		this.timeline.setWaveform(undefined, localize('voltVideo.waveLoading', "Reading audio"));
		try {
			if (this.duration > MAX_WAVEFORM_SECONDS) {
				this.timeline.setWaveform(undefined, localize('voltVideo.waveLong', "Waveform not shown for long files"));
				return;
			}
			const stat = await this.fileService.stat(resource);
			if (stat.size > MAX_WAVEFORM_BYTES) {
				this.timeline.setWaveform(undefined, localize('voltVideo.waveLarge', "Waveform not shown for large files"));
				return;
			}
			// After the first frame is up: the picture comes first.
			await timeout(250);
			if (!current()) {
				return;
			}
			const file = await this.fileService.readFile(resource);
			if (!current()) {
				return;
			}
			const bytes = file.value.buffer;
			const context = new (getWindow(this.root).AudioContext)();
			let peaks;
			try {
				const audio = await context.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
				peaks = await computeVideoPeaks(audio, () => timeout(0));
			} finally {
				void context.close().catch(() => undefined);
			}
			if (current()) {
				this.timeline.setWaveform(peaks);
			}
		} catch {
			// No sound in the file, or sound the window cannot decode.
			if (current()) {
				this.timeline.setWaveform(undefined, localize('voltVideo.noAudio', "No audio"));
			}
		}
	}

	//#endregion

	//#region The edit

	private apply(next: IVideoEdit): void {
		if (this.key && this.duration) {
			this.edits.update(this.key, next);
		}
	}

	private undo(): void {
		if (this.key) {
			this.edits.undo(this.key);
		}
	}

	private redo(): void {
		if (this.key) {
			this.edits.redo(this.key);
		}
	}

	/** The edit changed (here, by undo, or by an agent's tool): everything that shows it follows. */
	private onEditChanged(): void {
		this.edit = this.key && this.duration ? normalizeVideoEdit(this.edits.get(this.key), this.duration) : EMPTY_VIDEO_EDIT;
		if (this.selectedCut && !suggestedVideoCuts(this.edit).some(cut => cut.id === this.selectedCut)) {
			this.selectedCut = undefined;
		}
		const picked = this.selectedSegment;
		if (picked && !videoSegments(this.edit, this.duration).some(segment => Math.abs(segment.from - picked.from) < 0.002 && Math.abs(segment.to - picked.to) < 0.002)) {
			this.selectedSegment = undefined;
		}
		this.liveCrop = undefined;
		// A video with an edit (the user's or the agent's) opens on the timeline that shows it.
		if (this.mode === 'play' && !isEmptyVideoEdit(this.edit)) {
			this.setMode('edit');
		}
		this.video.muted = this.mode === 'edit' && !!this.edit.muted;
		this.timeline.setEdit(this.edit);
		const suggested = suggestedVideoCuts(this.edit).length;
		this.suggestionBar.hidden = !suggested;
		this.suggestionText.textContent = suggested === 1
			? localize('voltVideo.oneSuggestion', "1 suggested cut")
			: localize('voltVideo.suggestions', "{0} suggested cuts", suggested);
		this.muteButton.label = this.edit.muted ? '$(mute)' : '$(unmute)';
		this.muteButton.element.classList.toggle('active', !!this.edit.muted);
		const muteLabel = this.edit.muted ? localize('voltVideo.unmute', "Keep Audio in the Result") : localize('voltVideo.mute', "Mute Audio in the Result");
		this.muteButton.element.setAttribute('aria-label', muteLabel);
		setAgentTooltip(this.muteButton.element, muteLabel, 'M');
		this.cropOverlay.setCrop(this.edit.crop);
		this.layoutStage();
		this.renderSelection();
		this.renderTime();
	}

	private select(segment: IVideoRange | undefined, cut: string | undefined): void {
		this.selectedSegment = segment;
		this.selectedCut = cut;
		this.renderSelection();
	}

	/** A click on a red block: it is picked (its Remove and Keep show) and the playhead goes to its start. */
	private selectSuggestion(id: string | undefined): void {
		const cut = id ? suggestedVideoCuts(this.edit).find(candidate => candidate.id === id) : undefined;
		this.select(undefined, this.selectedCut === id ? undefined : cut?.id);
		if (cut) {
			this.video.pause();
			this.seek(cut.from);
		}
	}

	private clearSelection(): void {
		this.markIn = undefined;
		this.markOut = undefined;
		this.select(undefined, undefined);
	}

	private mark(which: 'in' | 'out'): void {
		if (!this.duration) {
			return;
		}
		const time = clamp(this.video.currentTime, 0, this.duration);
		if (which === 'in') {
			this.markIn = time;
			// An "in" at or after the "out" starts a new selection.
			if (this.markOut !== undefined && this.markOut <= time) {
				this.markOut = undefined;
			}
		} else {
			this.markOut = time;
			if (this.markIn !== undefined && this.markIn >= time) {
				this.markIn = undefined;
			}
		}
		this.renderSelection();
	}

	/** The marked part: a lone "in" runs to the end, a lone "out" from the start. */
	private selection(): IVideoRange | undefined {
		if (!this.duration || (this.markIn === undefined && this.markOut === undefined)) {
			return undefined;
		}
		const from = this.markIn ?? 0;
		const to = this.markOut ?? this.duration;
		return to > from ? { from, to } : undefined;
	}

	/** What Delete would take out: the In/Out range, else the picked suggestion, else the picked part (never the only one). */
	private deletable(): IVideoRange | undefined {
		const marked = this.selection();
		if (marked) {
			return marked;
		}
		const cut = this.selectedCut ? suggestedVideoCuts(this.edit).find(candidate => candidate.id === this.selectedCut) : undefined;
		if (cut) {
			return cut;
		}
		return this.selectedSegment && videoSegments(this.edit, this.duration).length > 1 ? this.selectedSegment : undefined;
	}

	private deleteSelection(): void {
		const range = this.deletable();
		if (!range) {
			return;
		}
		const cut = !this.selection() && this.selectedCut ? this.selectedCut : undefined;
		this.markIn = undefined;
		this.markOut = undefined;
		this.selectedSegment = undefined;
		this.selectedCut = undefined;
		this.apply(cut ? acceptVideoCut(this.edit, cut, this.duration) : removeVideoRange(this.edit, range.from, range.to, this.duration));
		// The playhead does not stay inside what was just removed.
		const next = nextKeptTime(this.edit, this.duration, this.video.currentTime);
		if (next !== undefined && next !== this.video.currentTime) {
			this.seek(next);
		}
	}

	private split(): void {
		this.apply(splitVideoAt(this.edit, this.video.currentTime, this.duration));
	}

	private toggleMute(): void {
		this.apply(setVideoMuted(this.edit, !this.edit.muted));
	}

	private renderSelection(): void {
		const range = this.selection();
		this.timeline.setMarks(range ? { range, hasIn: this.markIn !== undefined, hasOut: this.markOut !== undefined } : undefined);
		this.timeline.setSelection(this.selectedSegment, this.selectedCut);
		this.renderButtons();
		this.renderInspector();
	}

	//#endregion

	//#region Crop

	private toggleCrop(): void {
		this.cropMode = !this.cropMode && this.duration > 0;
		this.cropOverlay.show(this.cropMode);
		this.cropOverlay.setCrop(this.edit.crop);
		this.cropBar.hidden = !this.cropMode;
		this.cropButton.element.classList.toggle('active', this.cropMode);
		this.root.classList.toggle('cropping', this.cropMode);
		this.layoutStage();
		this.renderInspector();
	}

	private setAspect(id: Aspect): void {
		const picture = this.pictureRatio();
		const ratio = id === 'free' ? undefined : id === 'original' ? picture : ASPECTS.find(aspect => aspect.id === id)?.ratio;
		this.cropOverlay.setRatio(ratio);
		if (ratio) {
			this.apply(setVideoCrop(this.edit, centeredVideoCrop(ratio, picture)));
		}
	}

	private onCropDrag(crop: IVideoCrop, done: boolean): void {
		if (done) {
			this.liveCrop = undefined;
			this.apply(setVideoCrop(this.edit, crop));
		} else {
			this.liveCrop = crop;
		}
		this.renderInspector();
	}

	private pictureRatio(): number {
		return this.video.videoWidth && this.video.videoHeight ? this.video.videoWidth / this.video.videoHeight : 16 / 9;
	}

	/**
	 * Sizes the picture's box inside the stage. While cropping it is the whole picture with room
	 * around it; otherwise it is the cropped part only, as the result will show it: the box clips
	 * a video laid out larger than itself.
	 */
	private layoutStage(): void {
		const stageWidth = this.stage.clientWidth;
		const stageHeight = this.stage.clientHeight;
		if (!stageWidth || !stageHeight) {
			return;
		}
		const picture = this.pictureRatio();
		const crop = this.cropMode ? undefined : this.edit.crop;
		const margin = this.cropMode ? CROP_MARGIN : 0;
		const shape = crop ? picture * crop.w / crop.h : picture;
		const roomWidth = Math.max(40, stageWidth - 2 * margin);
		const roomHeight = Math.max(40, stageHeight - 2 * margin);
		const width = Math.min(roomWidth, roomHeight * shape);
		const height = width / shape;
		const frame = this.frameEl.style;
		frame.width = `${width}px`;
		frame.height = `${height}px`;
		frame.left = `${(stageWidth - width) / 2}px`;
		frame.top = `${(stageHeight - height) / 2}px`;
		const video = this.video.style;
		if (crop) {
			video.width = `${width / crop.w}px`;
			video.height = `${height / crop.h}px`;
			video.left = `${-crop.x * width / crop.w}px`;
			video.top = `${-crop.y * height / crop.h}px`;
		} else {
			video.width = '100%';
			video.height = '100%';
			video.left = '0';
			video.top = '0';
		}
	}

	//#endregion

	//#region Playing

	private setEnabled(enabled: boolean): void {
		for (const button of this.controls) {
			button.enabled = enabled && !this.busy;
		}
		if (enabled) {
			this.renderButtons();
		}
	}

	/** The buttons that depend on what is selected and what can be undone. */
	private renderButtons(): void {
		const on = this.duration > 0 && !this.busy;
		const key = this.key;
		this.undoButton.enabled = on && !!key && this.edits.canUndo(key);
		this.redoButton.enabled = on && !!key && this.edits.canRedo(key);
		this.deleteButton.enabled = on && !!this.deletable();
		this.clearButton.element.hidden = !this.selection() && !this.selectedSegment && !this.selectedCut;
		this.splitButton.enabled = on;
	}

	private togglePlay(): void {
		if (!this.duration) {
			return;
		}
		if (this.video.paused || this.video.ended) {
			// At the end of what is kept, play starts over from the first kept frame.
			const from = nextKeptTime(this.edit, this.duration, this.video.ended ? this.duration : this.video.currentTime) ?? nextKeptTime(this.edit, this.duration, 0);
			if (from === undefined) {
				return;
			}
			if (Math.abs(from - this.video.currentTime) > 0.001) {
				this.video.currentTime = from;
			}
			this.video.play().catch(() => undefined);
		} else {
			this.video.pause();
		}
	}

	/** While playing, removed parts are jumped over: the preview is the result. */
	private skipRemoved(): void {
		if (this.video.paused || this.video.seeking || !removedVideoRanges(this.edit).length) {
			return;
		}
		const time = this.video.currentTime;
		const next = nextKeptTime(this.edit, this.duration, time);
		if (next === undefined) {
			this.video.pause();
		} else if (next > time + 0.001) {
			this.video.currentTime = next;
		}
	}

	private onTime(): void {
		this.skipRemoved();
		this.renderTime();
	}

	private onPlayState(): void {
		const playing = !this.video.paused && !this.video.ended;
		this.playButton.label = playing ? '$(debug-pause)' : '$(play)';
		const label = playing ? localize('voltVideo.pause', "Pause") : localize('voltVideo.play', "Play");
		this.playButton.element.setAttribute('aria-label', label);
		setAgentTooltip(this.playButton.element, label, localize('voltVideo.spaceKey', "Space"));
		this.timeline.setPlaying(playing);
		if (playing) {
			// `timeupdate` comes four times a second; the playhead moves, and cuts are skipped, with the frames.
			const tick = () => {
				this.skipRemoved();
				this.renderTime();
				this.frameLoop.value = scheduleAtNextAnimationFrame(getWindow(this.root), tick);
			};
			tick();
		} else {
			this.frameLoop.clear();
			this.renderTime();
		}
	}

	private seek(time: number): void {
		if (!this.duration) {
			return;
		}
		this.video.currentTime = clamp(time, 0, this.duration);
		this.renderTime();
	}

	/** The timeline's scrub: the picture follows the pointer, also into removed parts (to look at them). */
	private scrub(time: number): void {
		if (!this.duration) {
			return;
		}
		this.video.currentTime = clamp(time, 0, this.duration);
		this.timeline.setTime(this.video.currentTime);
		this.renderTime();
	}

	private step(delta: number): void {
		this.video.pause();
		this.seek(this.video.currentTime + delta);
	}

	private renderTime(): void {
		const time = this.video.currentTime || 0;
		this.timeline.setTime(time);
		this.timeEl.textContent = `${formatDuration(time, true)} / ${formatDuration(this.duration, true)}`;
		const result = editedDuration(this.edit, this.duration);
		const cut = this.duration > 0 && removedVideoRanges(this.edit).length > 0;
		this.resultEl.hidden = !cut;
		if (cut) {
			this.resultEl.textContent = localize('voltVideo.resultShort', "Result {0}", formatDuration(result, true));
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		if (!this.duration || event.altKey) {
			return;
		}
		let handled = true;
		if (this.mode === 'play') {
			// The player: play and seek only. The focused player handles its own keys.
			if (event.ctrlKey || event.metaKey || e.target === this.video || (e.target as HTMLElement | null)?.closest('.volt-button')) {
				return;
			}
			switch (event.keyCode) {
				case KeyCode.Space: this.togglePlay(); break;
				case KeyCode.LeftArrow: this.seek(this.video.currentTime - (event.shiftKey ? BIG_STEP : PLAYER_STEP)); break;
				case KeyCode.RightArrow: this.seek(this.video.currentTime + (event.shiftKey ? BIG_STEP : PLAYER_STEP)); break;
				case KeyCode.Home: this.seek(0); break;
				case KeyCode.End: this.seek(this.duration); break;
				default: handled = false;
			}
		} else if (event.ctrlKey || event.metaKey) {
			// Only undo and redo take a modifier; everything else is the workbench's.
			if ((isMacintosh ? event.metaKey : event.ctrlKey) && event.keyCode === KeyCode.KeyZ) {
				if (event.shiftKey) {
					this.redo();
				} else {
					this.undo();
				}
			} else if (!isMacintosh && event.ctrlKey && event.keyCode === KeyCode.KeyY) {
				this.redo();
			} else {
				handled = false;
			}
		} else {
			// A focused button keeps Space and Enter for itself.
			const onButton = (e.target as HTMLElement | null)?.closest('.volt-button, .volt-dropdown');
			switch (event.keyCode) {
				case KeyCode.Space: if (onButton) { handled = false; } else { this.togglePlay(); } break;
				case KeyCode.LeftArrow: this.step(event.shiftKey ? -BIG_STEP : -FRAME_STEP); break;
				case KeyCode.RightArrow: this.step(event.shiftKey ? BIG_STEP : FRAME_STEP); break;
				case KeyCode.KeyI: this.mark('in'); break;
				case KeyCode.KeyO: this.mark('out'); break;
				case KeyCode.KeyS: this.split(); break;
				case KeyCode.KeyC: this.toggleCrop(); break;
				case KeyCode.KeyM: this.toggleMute(); break;
				case KeyCode.Delete:
				case KeyCode.Backspace: this.deleteSelection(); break;
				case KeyCode.Escape:
					if (this.cropMode) {
						this.toggleCrop();
					} else if (this.selection() || this.selectedSegment || this.selectedCut) {
						this.clearSelection();
					} else {
						handled = false;
					}
					break;
				case KeyCode.Home: this.seek(0); break;
				case KeyCode.End: this.seek(this.duration); break;
				case KeyCode.Equal:
				case KeyCode.NumpadAdd: this.timeline.zoom(ZOOM_STEP); break;
				case KeyCode.Minus:
				case KeyCode.NumpadSubtract: this.timeline.zoom(1 / ZOOM_STEP); break;
				case KeyCode.Digit0: this.timeline.fit(); break;
				default: handled = false;
			}
		}
		if (handled) {
			event.preventDefault();
			event.stopPropagation();
		}
	}

	//#endregion

	//#region Inspector

	private fact(group: HTMLElement, text: string | undefined, title?: string): void {
		if (text) {
			const cell = append(group, $('span.volt-video-fact'));
			if (title) {
				append(cell, $('span.volt-video-fact-name')).textContent = title;
			}
			append(cell, $('span')).textContent = text;
		}
	}

	/** The dense line under the timeline: the source's facts, the selection, the crop in pixels, the result. */
	private renderInspector(): void {
		clearNode(this.inspector);
		if (!this.duration) {
			return;
		}
		const facts = this.facts;
		const width = facts?.width || this.video.videoWidth;
		const height = facts?.height || this.video.videoHeight;
		const source = append(this.inspector, $('.volt-video-facts'));
		this.fact(source, width && height ? `${width}x${height}` : undefined);
		this.fact(source, facts?.fps ? localize('voltVideo.fps', "{0} fps", facts.fps) : undefined);
		this.fact(source, facts?.codec);
		this.fact(source, formatDuration(this.duration, true));
		this.fact(source, facts?.sizeBytes !== undefined ? formatMediaSize(facts.sizeBytes) : undefined);
		if (facts) {
			this.fact(source, facts.audio ? localize('voltVideo.audioYes', "Audio {0}", facts.audio.codec ?? '') : localize('voltVideo.noAudio', "No audio"));
		}

		const marked = this.selection();
		const cut = this.selectedCut ? suggestedVideoCuts(this.edit).find(candidate => candidate.id === this.selectedCut) : undefined;
		const range = marked ?? cut ?? this.selectedSegment;
		if (range) {
			const selection = append(this.inspector, $('.volt-video-facts'));
			this.fact(selection, formatDuration(range.from, true), localize('voltVideo.inLabel', "In"));
			this.fact(selection, formatDuration(range.to, true), localize('voltVideo.outLabel', "Out"));
			this.fact(selection, formatDuration(range.to - range.from, true), localize('voltVideo.lengthLabel', "Length"));
			if (!marked && cut?.reason) {
				this.fact(selection, cut.reason, localize('voltVideo.reasonLabel', "Reason"));
			}
		}

		const crop = this.liveCrop ?? this.edit.crop;
		const size = this.cropBar.querySelector('.volt-video-cropbar-size');
		if (crop && width && height) {
			const box = cropPixels(crop, width, height);
			this.fact(append(this.inspector, $('.volt-video-facts')), localize('voltVideo.cropPixels', "{0}x{1} at {2},{3}", box.w, box.h, box.x, box.y), localize('voltVideo.cropLabel', "Crop"));
			if (size) {
				size.textContent = `${box.w}x${box.h}`;
			}
		} else if (size) {
			size.textContent = width && height ? `${width}x${height}` : '';
		}

		if (removedVideoRanges(this.edit).length || this.edit.muted) {
			const result = append(this.inspector, $('.volt-video-facts'));
			this.fact(result, formatDuration(editedDuration(this.edit, this.duration), true), localize('voltVideo.resultLabel', "Result"));
			this.fact(result, this.edit.muted ? localize('voltVideo.mutedFact', "muted") : undefined);
			const parts = keptSegments(this.edit, this.duration).length;
			this.fact(result, parts > 1 ? localize('voltVideo.partsFact', "{0} parts", parts) : undefined);
		}
	}

	//#endregion

	//#region Export

	/** The chat whose right panel holds this tab; else the chat on screen. */
	private chat(): string | undefined {
		return chatOwningTab(this.group, this.editorService) ?? shownAgentChat();
	}

	/** Whose shell (and sandbox) ffmpeg and ffprobe run in: this tab's chat. */
	private execCall(): IVoltHostToolCall | undefined {
		const chat = this.chat();
		return chat ? { sessionId: chat } : undefined;
	}

	/** What this tab's chat's agent has looked at in the file, on the ruler. */
	private renderSeen(): void {
		const chat = this.chat();
		const ranges = chat && this.key ? this.mediaInspect.seenRanges?.(chat, this.key) ?? [] : [];
		this.timeline.setSeen(ranges);
	}

	/** The video's Studio project: the one already beside it, else a new one. */
	private async openInStudio(): Promise<void> {
		const resource = this.resource;
		if (!resource) {
			return;
		}
		const project = resource.with({ path: resource.path.replace(/\.[^./]+$/, '') + '.voltstudio' });
		if (await this.fileService.exists(project).catch(() => false)) {
			await this.commandService.executeCommand('volt.studio.open', project, this.chat());
		} else {
			await this.commandService.executeCommand('volt.studio.newFromMedia', [resource], this.chat());
		}
	}

	private async export(): Promise<void> {
		const key = this.key;
		const resource = this.resource;
		if (!key || !resource || this.edits.exportState(key)?.running) {
			return;
		}
		if (resource.scheme !== Schemas.file) {
			this.notificationService.warn(localize('voltVideo.exportLocal', "Only a video on this computer's disk can be exported."));
			return;
		}
		const result = await this.edits.export(key, this.execCall());
		if ('cancelled' in result) {
			return;
		}
		if ('error' in result) {
			this.notificationService.error(result.error);
			return;
		}
		const target = URI.file(result.path);
		this.notificationService.info(localize('voltVideo.exported', "Exported to {0}", this.labelService.getUriLabel(target, { relative: true })));
		const input = this.instantiationService.createInstance(VideoEditorInput, target, 'play');
		// The result opens beside the same chat.
		await openMediaTab(this.editorService, input, VIDEO_EDITOR_ID, this.chat());
	}

	/** The Export button says how far the export is; its Cancel shows while one runs. */
	private renderExport(): void {
		const state = this.key ? this.edits.exportState(this.key) : undefined;
		const running = !!state?.running;
		this.cancelButton.element.hidden = !running;
		this.exportButton.element.classList.toggle('running', running);
		if (!running || !state) {
			this.exportClock.clear();
			this.exportButton.label = localize('voltVideo.export', "Export");
			this.exportButton.enabled = this.duration > 0 && !this.busy;
			return;
		}
		this.exportButton.enabled = false;
		const show = () => {
			const now = this.key ? this.edits.exportState(this.key) : undefined;
			if (!now?.running) {
				return;
			}
			this.exportButton.label = now.progress !== undefined
				? localize('voltVideo.exportingPercent', "Exporting {0}%", Math.round(now.progress * 100))
				: localize('voltVideo.exportingClock', "Exporting {0}", formatDuration((Date.now() - now.startedAt) / 1000));
		};
		show();
		if (!this.exportClock.value) {
			const window = getWindow(this.root);
			const handle = window.setInterval(show, 1000);
			this.exportClock.value = toDisposable(() => window.clearInterval(handle));
		}
	}

	//#endregion

	//#region To the chat

	/** The file as the agent should name it: its path on disk. */
	private filePath(resource: URI): string {
		return resource.scheme === Schemas.file ? resource.fsPath : this.labelService.getUriLabel(resource);
	}

	/** Saves the frame showing at `time` (now, when undefined) as a PNG the composer can attach. */
	private async saveFrame(resource: URI, time: number | undefined): Promise<URI | undefined> {
		const at = time ?? this.video.currentTime;
		const bytes = await grabVideoFrame(this.video, time, { maxEdge: FRAME_MAX_EDGE, mime: 'image/png' });
		if (!bytes) {
			return undefined;
		}
		const stem = basename(resource).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'video';
		const name = `${stem}-at-${formatDuration(at, true).replace(/:/g, '-')}-${Date.now().toString(36)}.png`;
		const target = joinPath(this.environmentService.cacheHome, FRAMES_FOLDER, name);
		await this.fileService.writeFile(target, VSBuffer.wrap(bytes));
		return target;
	}

	/** The pane of this tab's chat (else of the chat on screen), to hand a reference to. */
	private chatPane(): AgentEditor | undefined {
		return chatPaneForTab(this.group, this.editorService);
	}

	private async addFrame(): Promise<void> {
		const resource = this.resource;
		if (!resource || !this.duration) {
			return;
		}
		this.video.pause();
		const time = this.video.currentTime;
		await this.toChat({
			label: `${this.chipName(resource)} ${MIDDLE_DOT} ${localize('voltVideo.chipFrame', "frame at {0}", formatDuration(time, true))}`,
			// Written the same in every language: the agent reads it as a reference, not as prose.
			value: `About the frame at ${formatDuration(time, true)} of ${this.filePath(resource)} (attached as an image): `,
		}, () => this.saveFrame(resource, undefined));
	}

	/** The file's name, as its chip shows it. */
	private chipName(resource: URI): string {
		const name = basename(resource);
		return name.length <= 32 ? name : `${name.slice(0, 29)}...`;
	}

	/** The whole file as a chip (its path and the tools to look with, for the agent), then a request in words a person reads. */
	private askWith(tools: string, ask: string): Promise<void> {
		const resource = this.resource;
		if (!resource) {
			return Promise.resolve();
		}
		// Tool names and the path are for the agent: the same in every language.
		return this.toChat({ label: this.chipName(resource), value: `About ${this.filePath(resource)} (${tools}): `, text: ask }, undefined);
	}

	private async addClip(): Promise<void> {
		const resource = this.resource;
		const range = this.selection() ?? this.selectedSegment;
		if (!resource || !range) {
			return;
		}
		this.video.pause();
		const back = this.video.currentTime;
		// Written the same in every language: the agent reads it as a reference, not as prose.
		const note = `About ${this.filePath(resource)} from ${formatDuration(range.from, true)} to ${formatDuration(range.to, true)} (look at just this part with ${MEDIA_INSPECT_TOOL_NAME} from/to): `;
		const label = `${this.chipName(resource)} ${MIDDLE_DOT} ${formatDuration(range.from, true)}${EN_DASH}${formatDuration(range.to, true)}`;
		await this.toChat({ label, value: note }, async () => {
			try {
				return await this.saveFrame(resource, range.from);
			} finally {
				this.seek(back);
			}
		});
	}

	/** A request the user can send as it is: the agent watches the video and proposes cuts on this timeline. */
	private async askForCuts(): Promise<void> {
		await this.askWith(
			`watch it with ${MEDIA_INSPECT_TOOL_NAME}; audio: true for sound; suggest cuts with ${VIDEO_SUGGEST_CUTS_TOOL_NAME}`,
			'Suggest the parts worth cutting: dead air, repeats, mistakes, slow starts.');
	}

	/** A question about the whole file, for the user to finish: the agent reads the file through its tools, nothing is uploaded. */
	private async askAboutWhole(): Promise<void> {
		const resource = this.resource;
		if (resource) {
			await this.toChat({
				label: this.chipName(resource),
				value: `About the whole of ${this.filePath(resource)} (start with one ${MEDIA_INSPECT_TOOL_NAME} overview, then zoom into ranges; audio: true for sound): `,
			}, undefined);
		}
	}

	/**
	 * Puts the reference (a chip, then `text` typed after it) and its picture in the chat's
	 * composer; with no chat on screen, all of it on the clipboard as text.
	 */
	private async toChat(reference: { readonly label: string; readonly value: string; readonly text?: string }, picture: (() => Promise<URI | undefined>) | undefined): Promise<void> {
		if (this.busy) {
			return;
		}
		this.busy = true;
		this.setEnabled(this.duration > 0);
		try {
			let image: URI | undefined;
			try {
				image = await picture?.();
			} catch {
				image = undefined;
			}
			const chat = this.chatPane();
			if (chat) {
				await chat.addMediaReference({ ...reference, resource: this.resource }, image ? [image] : []);
				if (picture && !image) {
					this.notificationService.info(localize('voltVideo.noPicture', "The reference was added to the chat, but the frame could not be captured."));
				}
			} else {
				const note = `${reference.value}${reference.text ?? ''}`;
				await this.clipboardService.writeText(image ? `${note} ${image.fsPath}` : note);
				this.notificationService.info(localize('voltVideo.copied2', "No chat is open beside this video, so it was copied to the clipboard."));
			}
		} catch {
			this.notificationService.warn(localize('voltVideo.addFailed', "Could not add this to the chat."));
		} finally {
			this.busy = false;
			this.setEnabled(this.duration > 0);
			this.renderExport();
		}
	}

	/** In a narrow tab the secondary tools are here instead of in the row. */
	/** Ready-made requests: each goes into the chat's composer, for the user to send or add to. */
	private showAgentMenu(): void {
		const resource = this.resource;
		if (!resource) {
			return;
		}
		const on = this.duration > 0 && !this.busy;
		const item = (id: AgentAction, label: string, disabled = false) => ({ id, label, data: id, disabled: disabled || !on });
		this.moreMenu.value = showVoltMenu<AgentAction>(this.contextViewService, {
			anchor: this.agentButton.element,
			position: 'above',
			align: 'right',
			width: 270,
			ariaLabel: localize('voltVideo.agent', "Agent"),
			sections: [
				{
					id: 'edit', title: localize('voltVideo.agentEdit', "Ask the agent to"), items: [
						item('cuts', localize('voltVideo.agentCuts', "Suggest Cuts")),
						item('silence', localize('voltVideo.agentSilence', "Remove Silences")),
						item('best', localize('voltVideo.agentBest', "Find the Best 15 Seconds")),
						item('vertical', localize('voltVideo.agentVertical', "Reframe for Phones (9:16)")),
						item('describe', localize('voltVideo.agentDescribe', "Describe the Video, Shot by Shot")),
					],
				},
				{
					id: 'point', title: localize('voltVideo.agentPoint', "Point the chat at"), items: [
						item('frame', localize('voltVideo.agentFrame', "This Frame")),
						item('clip', localize('voltVideo.agentPart', "The Selected Part"), !(this.selection() ?? this.selectedSegment)),
						item('whole', localize('voltVideo.agentWhole', "The Whole Video")),
					],
				},
			],
			onPick: picked => {
				// The tools to use go in the file's chip, for the agent; the request after it is for a person to read.
				switch (picked.data) {
					case 'cuts': void this.askForCuts(); break;
					case 'silence': void this.askWith(
						`find the silent stretches with ${MEDIA_INSPECT_TOOL_NAME}, audio: true; suggest cuts with ${VIDEO_SUGGEST_CUTS_TOOL_NAME}`,
						'Find the silent stretches and suggest cutting them, keeping a short breath around speech.'); break;
					case 'best': void this.askWith(
						`watch it with ${MEDIA_INSPECT_TOOL_NAME}: one overview, then the promising ranges; audio: true; suggest cuts with ${VIDEO_SUGGEST_CUTS_TOOL_NAME}`,
						'Find the strongest 15 seconds, suggest cutting everything else, and say why that part.'); break;
					case 'vertical': void this.askWith(
						`look at a few frames with ${MEDIA_INSPECT_TOOL_NAME} to find where the subject is; set the crop with video_edit_apply`,
						'Reframe it to 9:16 for phones, with the crop set so the subject stays in frame.'); break;
					case 'describe': void this.askWith(
						`one ${MEDIA_INSPECT_TOOL_NAME} overview with scenes: true and audio: true`,
						'Describe the video: a shot list with times and what is said or heard.'); break;
					case 'frame': void this.addFrame(); break;
					case 'clip': void this.addClip(); break;
					case 'whole': void this.askAboutWhole(); break;
				}
			},
		});
	}

	private showMore(): void {
		const on = this.duration > 0 && !this.busy;
		const item = (id: MoreAction, label: string, keybinding?: string, disabled = false) => ({ id, label, data: id, keybinding, disabled: disabled || !on });
		this.moreMenu.value = showVoltMenu<MoreAction>(this.contextViewService, {
			anchor: this.moreButton.element,
			position: 'above',
			align: 'right',
			width: 250,
			ariaLabel: localize('voltVideo.more', "More"),
			sections: [
				{
					id: 'chat', items: [
						item('whole', localize('voltVideo.askWhole', "Ask About Whole Video")),
						item('ask', localize('voltVideo.askCuts', "Ask Agent for Cuts")),
						item('frame', localize('voltVideo.addFrame', "Add Frame to Chat")),
						item('clip', localize('voltVideo.askPart', "Ask About This Part"), undefined, !(this.selection() ?? this.selectedSegment)),
						item('studio', localize('voltVideo.openInStudio', "Open in Studio")),
					],
				},
				{
					id: 'edit', items: [
						item('crop', this.cropMode ? localize('voltVideo.cropDoneMenu', "Finish Cropping") : localize('voltVideo.cropMenu', "Crop the Picture"), 'C'),
						item('mute', this.edit.muted ? localize('voltVideo.unmute', "Keep Audio in the Result") : localize('voltVideo.mute', "Mute Audio in the Result"), 'M'),
					],
				},
				{
					id: 'zoom', items: [
						item('zoomIn', localize('voltVideo.zoomIn', "Zoom In"), '+'),
						item('zoomOut', localize('voltVideo.zoomOut', "Zoom Out"), '-'),
						item('fit', localize('voltVideo.fit', "Fit the Whole Video"), '0'),
					],
				},
			],
			onPick: picked => {
				switch (picked.data) {
					case 'ask': void this.askForCuts(); break;
					case 'whole': void this.askAboutWhole(); break;
					case 'studio': this.openInStudio(); break;
					case 'frame': void this.addFrame(); break;
					case 'clip': void this.addClip(); break;
					case 'crop': this.toggleCrop(); break;
					case 'mute': this.toggleMute(); break;
					case 'zoomIn': this.timeline.zoom(ZOOM_STEP); break;
					case 'zoomOut': this.timeline.zoom(1 / ZOOM_STEP); break;
					case 'fit': this.timeline.fit(); break;
				}
			},
		});
	}

	//#endregion

	override focus(): void {
		super.focus();
		this.root.focus();
	}

	override layout(dimension: Dimension): void {
		this.width = dimension.width;
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', this.width < NARROW_WIDTH);
		this.root.classList.toggle('no-inspector', this.width < INSPECTOR_MIN_WIDTH);
		this.timeline.layout();
		this.layoutStage();
	}

	override dispose(): void {
		this.frameLoop.clear();
		if (this.video) {
			this.video.pause();
			this.video.removeAttribute('src');
		}
		super.dispose();
	}
}
