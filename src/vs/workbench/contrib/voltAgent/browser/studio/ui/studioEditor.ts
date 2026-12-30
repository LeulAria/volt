/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../media/agentStudio.css';
import { $, addDisposableListener, append, Dimension, EventType, getWindow } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { DisposableStore, IDisposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../../base/common/platform.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { extractEditorsDropData } from '../../../../../../platform/dnd/browser/dnd.js';
import { IEditorOptions } from '../../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../../common/editor.js';
import { IEditorGroup } from '../../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { canRedoStudio, canUndoStudio, studioProposals } from '../../../../../services/voltRuntime/common/studio/studioState.js';
import { setAgentTooltip } from '../../chrome/agentTooltip.js';
import { createVoltButton, VoltButtonKind } from '../../chrome/voltButton.js';
import { openMediaTab } from '../../mediaInspect/mediaTabChat.js';
import { isVideoEditorResource, VIDEO_EDITOR_ID, VideoEditorInput } from '../../mediaInspect/videoEditorInput.js';
import { showVoltMenu } from '../../ui/menu/voltMenu.js';
import { IStudioRenderJob } from '../agentStudio.js';
import { StudioActions, StudioAgentRequest } from './studioActions.js';
import { StudioAskBox } from './studioAskBox.js';
import { STUDIO_EDITOR_ID, StudioEditorInput } from './studioEditorInput.js';
import { StudioInspector } from './studioInspector.js';
import { StudioMedia } from './studioMedia.js';
import { StudioPreview } from './studioPreview.js';
import { StudioSession, studioOpenError } from './studioSession.js';
import { StudioSidebar } from './studioSidebar.js';
import { StudioTimeline } from './studioTimeline.js';

/** From this width the side lists and the inspector are columns; below it they share one drawer over the preview. */
const WIDE_WIDTH = 900;
/** Below this the top bar keeps icons only. */
const TINY_WIDTH = 560;
const ZOOM_STEP = 1.5;

type Panel = 'media' | 'activity' | 'inspector';

const FRAMES: readonly { readonly id: string; readonly width: number; readonly height: number }[] = [
	{ id: '9:16', width: 1080, height: 1920 },
	{ id: '16:9', width: 1920, height: 1080 },
	{ id: '1:1', width: 1080, height: 1080 },
	{ id: '4:5', width: 1080, height: 1350 },
];

/**
 * Volt Studio: the multitrack editor for a `.voltstudio` project. A top bar (project, frame, undo,
 * checkpoints, proposals, renders, export), the live preview, the timeline, and at the sides the
 * media and history lists and the inspector, which fold into one drawer when the tab is narrow.
 * The tab draws the project the Studio service holds and changes nothing itself: every gesture
 * becomes operations applied through the service as the user, the same door agents use, so what a
 * person and an agent do to a project meet in one history.
 */
export class StudioEditor extends EditorPane {

	static readonly ID = STUDIO_EDITOR_ID;

	private root!: HTMLElement;
	private nameEl!: HTMLElement;
	private frameButton!: Button;
	private undoButton!: Button;
	private redoButton!: Button;
	private proposalsButton!: Button;
	private renderEl!: HTMLElement;
	private renderCancel!: Button;
	private exportButton!: Button;
	private readonly panelButtons = new Map<Panel, Button>();
	private left!: HTMLElement;
	private center!: HTMLElement;
	private right!: HTMLElement;
	private drawer!: HTMLElement;
	private bottom!: HTMLElement;
	private message!: HTMLElement;

	private session: StudioSession | undefined;
	private actions: StudioActions | undefined;
	private preview: StudioPreview | undefined;
	private timeline: StudioTimeline | undefined;
	private inspector: StudioInspector | undefined;
	private sidebar: StudioSidebar | undefined;
	private readonly inputStore = this._register(new DisposableStore());
	private readonly jobStore = this._register(new DisposableStore());
	private readonly menu = this._register(new MutableDisposable<IDisposable>());
	private agentButton!: Button;
	private readonly jobs = new Map<string, { readonly job: IStudioRenderJob; progress: number; done: boolean }>();

	private width = 0;
	private height = 0;
	/** Wide: which side columns are open. Narrow: which one the drawer shows. */
	private leftOpen = true;
	private rightOpen = true;
	private sideTab: 'media' | 'activity' = 'media';
	private drawerPanel: Panel | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
		@IEditorService private readonly editorService: IEditorService,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super(StudioEditor.ID, group, telemetryService, themeService, storageService);
	}

	//#region Building

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.volt-studio'));
		this.root.tabIndex = 0;
		this.root.setAttribute('role', 'group');
		this.root.setAttribute('aria-label', localize('voltStudio.aria', "Volt Studio"));
		this.buildTopBar(append(this.root, $('.volt-st-top')));
		const main = append(this.root, $('.volt-st-main'));
		this.left = append(main, $('.volt-st-left'));
		this.center = append(main, $('.volt-st-center'));
		this.right = append(main, $('.volt-st-right'));
		this.drawer = append(main, $('.volt-st-drawer'));
		this.drawer.hidden = true;
		this.bottom = append(this.root, $('.volt-st-bottom'));
		this.message = append(this.root, $('.volt-st-message'));
		this.message.hidden = true;

		this._register(addDisposableListener(this.root, EventType.KEY_DOWN, e => this.onKeyDown(e)));
		// Dragging on the timeline or the canvas keeps the pointer; the keys still belong to the editor.
		this._register(addDisposableListener(this.root, EventType.POINTER_DOWN, e => {
			if (!(e.target as HTMLElement).closest('input, textarea, button, .monaco-list')) {
				this.root.focus({ preventScroll: true });
			}
		}));
	}

	private button(parent: HTMLElement, kind: VoltButtonKind, label: string, tooltip: string, shortcut: string | undefined, run: () => void): Button {
		const button = this._register(createVoltButton(parent, kind, { supportIcons: true, ariaLabel: tooltip }));
		button.label = label;
		setAgentTooltip(button.element, tooltip, shortcut);
		this._register(button.onDidClick(run));
		return button;
	}

	private buildTopBar(bar: HTMLElement): void {
		const mod = isMacintosh ? String.fromCharCode(0x2318) : 'Ctrl+';
		const shift = isMacintosh ? String.fromCharCode(0x21e7) : 'Shift+';
		const project = append(bar, $('.volt-st-group'));
		this.nameEl = append(project, $('.volt-st-name'));
		this.frameButton = this.button(project, 'ghost', '', localize('voltStudio.frameTip', "Frame size"), undefined, () => this.showFrames());
		this.frameButton.element.classList.add('volt-st-frame');

		append(bar, $('.volt-st-sep'));
		const history = append(bar, $('.volt-st-group'));
		this.undoButton = this.button(history, 'ghost', '$(discard)', localize('voltStudio.undo', "Undo"), `${mod}Z`, () => void this.session?.undo());
		this.redoButton = this.button(history, 'ghost', '$(redo)', localize('voltStudio.redo', "Redo"), `${shift}${mod}Z`, () => void this.session?.redo());
		const checkpoint = this.button(history, 'ghost', '$(milestone)', localize('voltStudio.checkpoint', "Checkpoint: name the project as it is now, to come back to"), undefined, () => void this.actions?.checkpoint());
		for (const button of [this.undoButton, this.redoButton, checkpoint]) {
			button.element.classList.add('volt-st-icon');
		}
		this.proposalsButton = this.button(history, 'secondary', '', localize('voltStudio.proposalsTip', "Changes an agent proposed, waiting for you"), undefined, () => this.showProposals());
		this.proposalsButton.element.classList.add('volt-st-proposals');
		this.proposalsButton.element.hidden = true;

		const render = append(bar, $('.volt-st-group.volt-st-render'));
		this.renderEl = append(render, $('.volt-st-render-text'));
		this.renderCancel = this.button(render, 'ghost', '$(close)', localize('voltStudio.cancelRender', "Cancel Render"), undefined, () => this.cancelRenders());
		this.renderCancel.element.classList.add('volt-st-icon');
		render.hidden = true;

		const right = append(bar, $('.volt-st-group.volt-st-end'));
		const panels: readonly [Panel, string, string, string][] = [
			['media', 'layout-sidebar-left', localize('voltStudio.mediaTab', "Media"), localize('voltStudio.mediaTip', "The project's media")],
			['activity', 'history', localize('voltStudio.activityTab', "Activity"), localize('voltStudio.activityTip', "Who changed what: the project's history, proposals and checkpoints")],
			['inspector', 'layout-sidebar-right', localize('voltStudio.inspectorTab', "Inspector"), localize('voltStudio.inspectorTip', "Properties of the selection")],
		];
		// The panels: three icons that read as one control.
		const toggles = append(right, $('.volt-st-panels'));
		for (const [panel, icon, text, tooltip] of panels) {
			const button = this.button(toggles, 'ghost', `$(${icon})`, `${text}: ${tooltip}`, undefined, () => this.togglePanel(panel));
			button.element.classList.add('volt-st-icon', 'volt-st-panel-toggle');
			this.panelButtons.set(panel, button);
		}
		append(right, $('.volt-st-sep'));
		this.agentButton = this.button(right, 'ghost', `$(comment-discussion) ${localize('voltStudio.agent', "Agent")} $(chevron-down)`, localize('voltStudio.agentTip', "Ask the agent to edit this project: a rough cut, silences, titles, reframing, sound, or a review left as proposals"), undefined, () => this.showAgentMenu());
		this.agentButton.element.classList.add('volt-st-labelled', 'volt-st-agent');
		this.exportButton = this.button(right, 'primary', localize('voltStudio.export', "Export"), localize('voltStudio.exportTip', "Render the project to a video file"), undefined, () => void this.export());
	}

	//#endregion

	//#region The project

	override async setInput(input: StudioEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		this.close();
		const store = this.inputStore;
		const window = getWindow(this.root);
		const session = store.add(this.instantiationService.createInstance(StudioSession, input.resource, window));
		this.showMessage(localize('voltStudio.opening', "Opening {0}", input.getName()));
		try {
			await session.open();
		} catch (err) {
			if (!token.isCancellationRequested && !store.isDisposed) {
				this.showMessage(studioOpenError(err));
			}
			return;
		}
		if (token.isCancellationRequested || this.input !== input) {
			return;
		}
		this.message.hidden = true;
		this.session = session;
		const media = store.add(this.instantiationService.createInstance(StudioMedia, window, asset => session.assetUri(asset), file => session.studio.previewProxy(file, actions.chat())));
		const actions = this.instantiationService.createInstance(StudioActions, session, () => this.group);
		this.actions = actions;
		const box = store.add(this.instantiationService.createInstance(StudioAskBox, this.root, session.resource, () => actions.chat()));
		actions.askBox = reference => box.open(reference);
		this.preview = store.add(this.instantiationService.createInstance(StudioPreview, this.center, session, media, () => actions.chat()));
		this.timeline = store.add(this.instantiationService.createInstance(StudioTimeline, this.bottom, session, media, actions));
		this.inspector = store.add(this.instantiationService.createInstance(StudioInspector, this.right, session, actions, () => this.preview?.toggleCrop()));
		this.sidebar = store.add(this.instantiationService.createInstance(StudioSidebar, this.left, session, media, actions));
		this.sidebar.listenDrop(e => {
			e.preventDefault();
			const files = extractEditorsDropData(e).map(item => item.resource).filter((resource): resource is URI => !!resource);
			if (files.length) {
				void actions.importFiles(files);
			}
		});
		store.add(session.onDidChangeState(() => this.renderTop()));
		// Agents read where the person is (studio_read's `view`): told when the selection changes or playback stops, not per frame.
		const tellView = () => session.studio.setViewState(session.resource, { time: session.time, selection: [...session.selection] });
		store.add(session.onDidChangeSelection(tellView));
		store.add(session.onDidChangePlaying(tellView));
		store.add(session.onDidChangeTime(() => {
			if (!session.playing) {
				tellView();
			}
		}));
		store.add({ dispose: () => session.studio.setViewState(session.resource, undefined) });
		store.add(session.studio.onDidChangeRenders(resource => {
			if (isEqual(resource, session.resource)) {
				this.watchRenders();
			}
		}));
		this.renderTop();
		this.watchRenders();
		this.arrange();
	}

	override clearInput(): void {
		this.close();
		super.clearInput();
	}

	private close(): void {
		this.session?.pause();
		this.inputStore.clear();
		this.jobStore.clear();
		this.jobs.clear();
		this.session = undefined;
		this.actions = undefined;
		this.preview = undefined;
		this.timeline = undefined;
		this.inspector = undefined;
		this.sidebar = undefined;
		for (const host of [this.left, this.center, this.right, this.drawer, this.bottom]) {
			host.replaceChildren();
		}
	}

	private showMessage(text: string): void {
		this.message.textContent = text;
		this.message.hidden = false;
	}

	private renderTop(): void {
		const session = this.session;
		const state = session?.state;
		const project = session?.project;
		this.nameEl.textContent = project?.name ?? '';
		this.frameButton.label = project ? `${project.width} ${String.fromCharCode(0xd7)} ${project.height} ${String.fromCharCode(0xb7)} ${Math.round(project.fps * 100) / 100} fps` : '';
		this.undoButton.enabled = !!state && canUndoStudio(state);
		this.redoButton.enabled = !!state && canRedoStudio(state);
		const proposals = state ? studioProposals(state).length : 0;
		this.proposalsButton.element.hidden = !proposals;
		this.proposalsButton.label = proposals === 1 ? localize('voltStudio.oneProposal', "1 proposal") : localize('voltStudio.proposals', "{0} proposals", proposals);
		this.exportButton.enabled = !!project?.clips.length;
	}

	/** Ready-made requests about the project: each goes into the chat's composer, for the user to send or add to. */
	private showAgentMenu(): void {
		const actions = this.actions;
		if (!actions) {
			return;
		}
		const item = (id: StudioAgentRequest | 'edit' | 'selection', label: string) => ({ id, label, data: id });
		this.menu.value = showVoltMenu<StudioAgentRequest | 'edit' | 'selection'>(this.contextViewService, {
			anchor: this.agentButton.element,
			position: 'below',
			align: 'right',
			width: 280,
			ariaLabel: localize('voltStudio.agent', "Agent"),
			sections: [
				{
					id: 'make', title: localize('voltStudio.agentMake', "Ask the agent to"), items: [
						item('rough', localize('voltStudio.agentRough', "Make a Rough Cut")),
						item('silence', localize('voltStudio.agentSilence', "Remove Silences and Dead Air")),
						item('titles', localize('voltStudio.agentTitles', "Add Titles")),
						item('vertical', localize('voltStudio.agentVertical', "Reframe for Phones (9:16)")),
						item('sound', localize('voltStudio.agentSound', "Balance the Sound")),
						item('ad', localize('voltStudio.agentAd', "Polish as an Advert")),
					],
				},
				{
					id: 'ask', title: localize('voltStudio.agentAsk', "Or"), items: [
						item('review', localize('voltStudio.agentReview', "Review and Propose Changes")),
						item('selection', localize('voltStudio.askSelection', "Ask About Selection")),
						item('edit', localize('voltStudio.agentOwn', "Write Your Own Request")),
					],
				},
			],
			onPick: picked => {
				if (picked.data === 'edit') {
					void actions.askToEdit();
				} else if (picked.data === 'selection') {
					void actions.askAboutSelection();
				} else if (picked.data) {
					void actions.askPreset(picked.data);
				}
			},
		});
	}

	private showFrames(): void {
		const session = this.session;
		if (!session) {
			return;
		}
		const project = session.project;
		this.menu.value = showVoltMenu<string>(this.contextViewService, {
			anchor: this.frameButton.element,
			position: 'below',
			align: 'left',
			width: 220,
			ariaLabel: localize('voltStudio.frameTip', "Frame size"),
			sections: [{
				id: 'frames',
				items: FRAMES.map(frame => ({ id: frame.id, label: frame.id, description: `${frame.width}x${frame.height}`, data: frame.id, checked: project.width === frame.width && project.height === frame.height })),
			}],
			onPick: item => {
				const frame = FRAMES.find(candidate => candidate.id === item.data);
				if (frame) {
					void session.apply([{ type: 'set_project', width: frame.width, height: frame.height }]);
				}
			},
		});
	}

	private showProposals(): void {
		this.menu.value = showVoltMenu<'accept' | 'reject' | 'show'>(this.contextViewService, {
			anchor: this.proposalsButton.element,
			position: 'below',
			align: 'left',
			width: 220,
			ariaLabel: localize('voltStudio.proposalsTip', "Changes an agent proposed, waiting for you"),
			sections: [{
				id: 'proposals',
				items: [
					{ id: 'accept', label: localize('voltStudio.acceptAll', "Accept All"), data: 'accept' },
					{ id: 'reject', label: localize('voltStudio.rejectAll', "Reject All"), data: 'reject' },
					{ id: 'show', label: localize('voltStudio.showInActivity', "Show in Activity"), data: 'show' },
				],
			}],
			onPick: item => {
				if (item.data === 'accept') {
					void this.actions?.acceptAll();
				} else if (item.data === 'reject') {
					void this.actions?.rejectAll();
				} else {
					this.openPanel('activity');
				}
			},
		});
	}

	//#endregion

	//#region Renders

	/** Follows the service's render jobs for this project: the bar says how far the running ones are. */
	private watchRenders(): void {
		const session = this.session;
		if (!session) {
			return;
		}
		for (const job of session.studio.renders(session.resource)) {
			if (this.jobs.has(job.id) || job.request.kind === 'frame') {
				continue;
			}
			const entry = { job, progress: 0, done: false };
			this.jobs.set(job.id, entry);
			this.jobStore.add(job.onDidProgress(progress => {
				entry.progress = progress;
				this.renderJobs();
			}));
			// A job is announced before its result exists: read a turn later.
			void Promise.resolve().then(() => job.result).catch(() => undefined).then(() => {
				entry.done = true;
				this.renderJobs();
			});
		}
		this.renderJobs();
	}

	private renderJobs(): void {
		const running = [...this.jobs.values()].filter(entry => !entry.done);
		const group = this.renderEl.parentElement!;
		group.hidden = !running.length;
		if (running.length) {
			const entry = running[running.length - 1];
			const percent = Math.round(Math.min(1, Math.max(0, entry.progress)) * 100);
			this.renderEl.textContent = entry.job.request.kind === 'export'
				? localize('voltStudio.exporting', "Exporting {0}%", percent)
				: localize('voltStudio.renderingPreview', "Rendering preview {0}%", percent);
		}
		this.exportButton.enabled = !!this.session?.project.clips.length && !running.some(entry => entry.job.request.kind === 'export');
	}

	private cancelRenders(): void {
		for (const entry of this.jobs.values()) {
			if (!entry.done) {
				entry.job.cancel();
			}
		}
	}

	private async export(): Promise<void> {
		const session = this.session;
		const actions = this.actions;
		if (!session || !actions) {
			return;
		}
		session.pause();
		const chat = actions.chat();
		const job = session.studio.render(session.resource, { kind: 'export' }, chat);
		this.watchRenders();
		let result: { readonly output: URI } | { readonly error: string };
		try {
			result = await job.result;
		} catch (err) {
			result = { error: err instanceof Error ? err.message : String(err) };
		}
		if ('error' in result) {
			this.notificationService.warn(result.error);
			return;
		}
		this.notificationService.info(localize('voltStudio.exported', "Exported to {0}", this.labelService.getUriLabel(result.output, { relative: true })));
		// The result opens beside the same chat, in the video tab.
		if (isVideoEditorResource(result.output)) {
			await openMediaTab(this.editorService, this.instantiationService.createInstance(VideoEditorInput, result.output, 'play'), VIDEO_EDITOR_ID, chat);
		}
	}

	//#endregion

	//#region Panels

	private togglePanel(panel: Panel): void {
		if (this.width >= WIDE_WIDTH) {
			if (panel === 'inspector') {
				this.rightOpen = !this.rightOpen;
			} else if (this.leftOpen && this.sideTab === panel) {
				this.leftOpen = false;
			} else {
				this.leftOpen = true;
				this.sideTab = panel;
			}
		} else {
			this.drawerPanel = this.drawerPanel === panel ? undefined : panel;
			if (panel !== 'inspector') {
				this.sideTab = panel;
			}
		}
		this.arrange();
	}

	private openPanel(panel: Panel): void {
		const open = this.width >= WIDE_WIDTH ? (panel === 'inspector' ? this.rightOpen : this.leftOpen && this.sideTab === panel) : this.drawerPanel === panel;
		if (!open) {
			this.togglePanel(panel);
		}
	}

	/**
	 * Puts the side lists and the inspector where the width allows: columns beside the preview, or
	 * one drawer over it. The preview and the timeline never give up their place to them.
	 */
	private arrange(): void {
		const sidebar = this.sidebar;
		const inspector = this.inspector;
		if (!sidebar || !inspector || !this.width) {
			return;
		}
		const wide = this.width >= WIDE_WIDTH;
		this.root.classList.toggle('wide', wide);
		this.root.classList.toggle('tiny', this.width < TINY_WIDTH);
		const place = (element: HTMLElement, host: HTMLElement | undefined) => {
			if (host && element.parentElement !== host) {
				host.appendChild(element);
			} else if (!host) {
				element.remove();
			}
		};
		if (wide) {
			place(sidebar.element, this.leftOpen ? this.left : undefined);
			place(inspector.element, this.rightOpen ? this.right : undefined);
			this.left.hidden = !this.leftOpen;
			this.right.hidden = !this.rightOpen;
			this.drawer.hidden = true;
		} else {
			const panel = this.drawerPanel;
			place(sidebar.element, panel && panel !== 'inspector' ? this.drawer : undefined);
			place(inspector.element, panel === 'inspector' ? this.drawer : undefined);
			this.left.hidden = true;
			this.right.hidden = true;
			this.drawer.hidden = !panel;
		}
		sidebar.show(this.sideTab);
		const open = (panel: Panel) => wide ? (panel === 'inspector' ? this.rightOpen : this.leftOpen && this.sideTab === panel) : this.drawerPanel === panel;
		for (const [panel, button] of this.panelButtons) {
			button.element.classList.toggle('active', open(panel));
		}
		// The timeline takes a share of the height, within limits; the preview gets the rest.
		this.bottom.style.height = `${Math.round(Math.min(380, Math.max(150, this.height * 0.4)))}px`;
		this.preview?.layout();
		this.timeline?.layout();
		sidebar.layout();
	}

	//#endregion

	//#region Keys

	private onKeyDown(e: KeyboardEvent): void {
		const session = this.session;
		const actions = this.actions;
		const target = e.target as HTMLElement | null;
		if (!session || !actions || target?.closest('input, textarea, .monaco-list')) {
			return;
		}
		const event = new StandardKeyboardEvent(e);
		if (event.altKey) {
			return;
		}
		const mod = isMacintosh ? event.metaKey : event.ctrlKey;
		let handled = true;
		if (event.ctrlKey || event.metaKey) {
			if (mod && event.keyCode === KeyCode.KeyZ) {
				void (event.shiftKey ? session.redo() : session.undo());
			} else if (mod && !isMacintosh && event.keyCode === KeyCode.KeyY) {
				void session.redo();
			} else if (mod && event.keyCode === KeyCode.KeyD) {
				void actions.duplicate();
			} else if (mod && event.keyCode === KeyCode.KeyA) {
				session.select(session.project.clips.map(clip => clip.id));
			} else {
				handled = false;
			}
		} else {
			const onButton = target?.closest('.volt-button, .volt-dropdown');
			const fps = session.project.fps || 30;
			switch (event.keyCode) {
				case KeyCode.Space: if (onButton) { handled = false; } else { session.toggle(); } break;
				case KeyCode.LeftArrow: session.step(event.shiftKey ? -Math.round(fps) : -1); break;
				case KeyCode.RightArrow: session.step(event.shiftKey ? Math.round(fps) : 1); break;
				case KeyCode.Home: session.pause(); session.seek(0); break;
				case KeyCode.End: session.pause(); session.seek(session.duration, true); break;
				case KeyCode.KeyS: void actions.split(); break;
				case KeyCode.KeyM: void actions.addMarker(); break;
				case KeyCode.KeyT: void actions.addText(); break;
				case KeyCode.KeyC: this.preview?.toggleCrop(); break;
				case KeyCode.KeyI: session.setRange({ from: session.time, to: Math.max(session.range?.to ?? session.duration, session.time) }); break;
				case KeyCode.KeyO: session.setRange({ from: Math.min(session.range?.from ?? 0, session.time), to: session.time }); break;
				case KeyCode.Delete:
				case KeyCode.Backspace: void actions.remove(event.shiftKey); break;
				case KeyCode.Escape:
					if (session.range || session.selection.size) {
						session.setRange(undefined);
						session.select([]);
					} else {
						handled = false;
					}
					break;
				case KeyCode.Equal:
				case KeyCode.NumpadAdd: this.timeline?.zoom(ZOOM_STEP); break;
				case KeyCode.Minus:
				case KeyCode.NumpadSubtract: this.timeline?.zoom(1 / ZOOM_STEP); break;
				case KeyCode.Digit0: this.timeline?.fit(); break;
				default: handled = false;
			}
		}
		if (handled) {
			event.preventDefault();
			event.stopPropagation();
		}
	}

	//#endregion

	override focus(): void {
		super.focus();
		this.root.focus();
	}

	override layout(dimension: Dimension): void {
		this.width = dimension.width;
		this.height = dimension.height;
		this.root.style.width = `${dimension.width}px`;
		this.root.style.height = `${dimension.height}px`;
		this.arrange();
	}
}
