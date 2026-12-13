/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../../../platform/voltVisualPreview/common/voltVisualPreview.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { INativeWorkbenchEnvironmentService } from '../../../services/environment/electron-browser/environmentService.js';
import { IVoltHostToolService } from '../../../services/voltRuntime/common/hostTools.js';
import { AgentGalleryToolProvider } from '../browser/visuals/agentGalleryTools.js';
import { disposeLiveVisuals } from '../browser/visuals/agentVisuals.js';
import { AgentVisualToolProvider } from '../browser/visuals/agentVisualTools.js';
import { setCanvasChatIslandFactory } from '../browser/visuals/canvas/canvasAgent.js';
import { CanvasChatIsland } from '../browser/visuals/canvas/canvasAgentChat.js';
import { EXPORT_CANVAS_COMMAND_ID, OPEN_CANVAS_COMMAND_ID } from '../browser/visuals/canvas/canvasCard.js';
import { CanvasExporter } from '../browser/visuals/canvas/canvasExport.js';
import { CANVAS_EDITOR_ID, CanvasEditor, CanvasEditorInput, CanvasEditorInputSerializer } from '../browser/visuals/canvas/canvasEditor.js';
import { IVoltCanvasService, setCanvasChatPrompter, VoltCanvasService } from '../browser/visuals/canvas/canvasService.js';
import { AgentEditor } from '../browser/editor/agentEditor.js';
import { openAgentPanel } from '../browser/workspace/agentPanels.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { AgentCanvasToolProvider } from '../browser/visuals/canvas/canvasTools.js';
import { CANVAS_ENABLED_SETTING } from '../common/canvasScratchSettings.js';
import { agentToolsSessionOnScreen, isPseudoToolsSession, openInAgentTools, openInChatTools } from '../browser/workspace/agentSurfaceHost.js';
import { OPEN_CANVAS_IN_TOOLS_COMMAND_ID } from '../browser/workspace/agentSurfaceMenu.js';

// Pages are measured and screenshotted offscreen in the main process.
registerMainProcessRemoteService(IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME);

/**
 * Puts render_chart, html_render and html_preview, the galleries (mockups_render,
 * screens_capture) and the design canvas (canvas_render, canvas_update, canvas_read) on Volt's
 * MCP server before any agent connects.
 */
class AgentVisualsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltAgentVisuals';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INativeWorkbenchEnvironmentService environmentService: INativeWorkbenchEnvironmentService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		const provider = this._register(instantiationService.createInstance(AgentVisualToolProvider));
		this._register(hostTools.registerToolProvider(provider));
		const galleries = this._register(instantiationService.createInstance(AgentGalleryToolProvider, joinPath(environmentService.tmpDir, 'volt-screens')));
		this._register(hostTools.registerToolProvider(galleries));
		// Settings > Canvas & Scratch can take the canvas tools off the agents' list.
		const canvases = this._register(instantiationService.createInstance(AgentCanvasToolProvider));
		const canvasTools = this._register(new MutableDisposable());
		const syncCanvasTools = () => {
			const on = configurationService.getValue(CANVAS_ENABLED_SETTING) !== false;
			if (on && !canvasTools.value) {
				canvasTools.value = hostTools.registerToolProvider(canvases);
			} else if (!on) {
				canvasTools.clear();
			}
		};
		syncCanvasTools();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CANVAS_ENABLED_SETTING)) {
				syncCanvasTools();
			}
		}));
		this._register(disposeLiveVisuals());
		// A canvas's comments and requests go to its chat: the one it belongs to, else the one on screen.
		this._register(setCanvasChatPrompter(async (chat, text, send) => {
			const sessionId = chat ?? agentToolsSessionOnScreen();
			if (!sessionId) {
				return false;
			}
			const find = (): AgentEditor | undefined => {
				for (const pane of editorService.visibleEditorPanes) {
					if (pane instanceof AgentEditor && pane.sessionId === sessionId) {
						return pane;
					}
				}
				return undefined;
			};
			let editor = find();
			if (!editor) {
				await openAgentPanel(editorGroupsService, instantiationService, sessionId, { preserveFocus: true });
				editor = find();
			}
			if (!editor) {
				return false;
			}
			if (send) {
				editor.submitPrompt(text);
			} else {
				editor.prefillDraft(text);
			}
			return true;
		}));
	}
}

registerWorkbenchContribution2(AgentVisualsContribution.ID, AgentVisualsContribution, WorkbenchPhase.BlockRestore);

// The design canvas: one store per window, a tab beside the chat, and the command that opens it.
registerSingleton(IVoltCanvasService, VoltCanvasService, InstantiationType.Delayed);
// The canvas tab's chat island is a real chat: the canvas's own (the chat editor provides it).
setCanvasChatIslandFactory((instantiationService, parent, canvasId) => instantiationService.createInstance(CanvasChatIsland, parent, canvasId));

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(CanvasEditor, CANVAS_EDITOR_ID, localize('voltCanvas.editorLabel', "Design Canvas")),
	[new SyncDescriptor(CanvasEditorInput)],
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(CanvasEditorInput.TypeID, CanvasEditorInputSerializer);

/** `chat`: open it in that chat's right panel (an agent's own canvas), on screen or behind its tabs. */
CommandsRegistry.registerCommand(OPEN_CANVAS_COMMAND_ID, async (accessor, canvasId: unknown, frame?: unknown, chat?: unknown) => {
	if (typeof canvasId !== 'string' || !canvasId) {
		return;
	}
	const editorService = accessor.get(IEditorService);
	const canvases = accessor.get(IVoltCanvasService);
	const focus = typeof frame === 'string' && frame ? frame : undefined;
	const existing = editorService.editors.find((editor): editor is CanvasEditorInput => editor instanceof CanvasEditorInput && editor.canvasId === canvasId);
	const doc = await canvases.get(canvasId);
	const input = existing ?? new CanvasEditorInput(canvasId, doc?.title, focus);
	if (existing && focus) {
		existing.requestFocus(focus);
	}
	// Beside the chat in the agent layout; a normal editor tab in the IDE layout.
	const opened = typeof chat === 'string' && chat && !isPseudoToolsSession(chat)
		? openInChatTools(input, chat, { preserveFocus: true })
		: openInAgentTools(input, agentToolsSessionOnScreen());
	if (opened) {
		await opened;
	} else {
		await editorService.openEditor(input, { pinned: true });
	}
}, 'internal');

/**
 * The right panel's + menu: chat `sessionId`'s newest design canvas, else an empty one made for it,
 * as a tab beside the chat. Reopening reuses that canvas rather than piling up empty ones.
 */
CommandsRegistry.registerCommand(OPEN_CANVAS_IN_TOOLS_COMMAND_ID, async (accessor, sessionId: unknown) => {
	if (accessor.get(IConfigurationService).getValue(CANVAS_ENABLED_SETTING) === false) {
		return;
	}
	const editorService = accessor.get(IEditorService);
	const canvases = accessor.get(IVoltCanvasService);
	// A page's tools area (New Chat before it sends) has no chat to keep the canvas with.
	const chat = typeof sessionId === 'string' && sessionId && !isPseudoToolsSession(sessionId) ? sessionId : undefined;
	const doc = (chat ? (await canvases.listFor(chat))[0] : undefined)
		?? await canvases.create({ title: localize('voltCanvas.untitled', "Untitled design"), frames: [], links: [] }, chat);
	const existing = editorService.editors.find((editor): editor is CanvasEditorInput => editor instanceof CanvasEditorInput && editor.canvasId === doc.id);
	const input = existing ?? new CanvasEditorInput(doc.id, doc.title);
	const opened = openInAgentTools(input, typeof sessionId === 'string' ? sessionId : agentToolsSessionOnScreen());
	if (opened) {
		await opened;
	} else {
		await editorService.openEditor(input, { pinned: true });
	}
}, 'internal');

/** The canvas's Export menu: a PDF of its pages or PNGs, saved where the user picks. `version`: an older version on screen. */
CommandsRegistry.registerCommand(EXPORT_CANVAS_COMMAND_ID, async (accessor, canvasId: unknown, format?: unknown, frames?: unknown, version?: unknown) => {
	if (typeof canvasId !== 'string' || !canvasId) {
		return undefined;
	}
	const canvases = accessor.get(IVoltCanvasService);
	const exporter = accessor.get(IInstantiationService).createInstance(CanvasExporter);
	const doc = typeof version === 'number' ? await canvases.getVersion(canvasId, version) : await canvases.get(canvasId);
	if (!doc) {
		return undefined;
	}
	const ids = Array.isArray(frames) ? frames.filter((frame): frame is string => typeof frame === 'string') : undefined;
	return exporter.exportInteractive(doc, format === 'png' ? 'png' : 'pdf', ids);
}, 'internal');
