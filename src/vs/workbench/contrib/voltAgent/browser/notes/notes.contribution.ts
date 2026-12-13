/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { markdownToRichHtml } from '../scratchBoard/scratchRichText.js';
import { openInAgentTools } from '../workspace/agentSurfaceHost.js';
import { NotesToolProvider } from './notesAgentTools.js';
import { NotesEditor } from './notesEditor.js';
import { NEW_NOTE_COMMAND_ID, NOTES_EDITOR_ID, NotesEditorInput, NotesEditorInputSerializer, OPEN_NOTES_COMMAND_ID, OPEN_NOTES_IN_TOOLS_COMMAND_ID, OPEN_PLAN_IN_NOTES_COMMAND_ID } from './notesInput.js';
import { IVoltNotesService } from './notesService.js';

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(NotesEditor, NOTES_EDITOR_ID, localize('voltNotes.editorLabel', "Notes")),
	[new SyncDescriptor(NotesEditorInput)]
);

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(NotesEditorInput.TypeID, NotesEditorInputSerializer);

/** Opens Notes (on `noteId` when given) in the main panel, in place of the chat. */
export async function openNotes(accessor: ServicesAccessor, noteId?: string): Promise<NotesEditor | undefined> {
	const editorService = accessor.get(IEditorService);
	const main = accessor.get(IEditorGroupsService).mainPart;
	const instantiationService = accessor.get(IInstantiationService);
	const group = main.groups.find(g => g.editors.some(e => e instanceof NotesEditorInput)) ?? main.activeGroup;
	const input = group.editors.find((e): e is NotesEditorInput => e instanceof NotesEditorInput) ?? instantiationService.createInstance(NotesEditorInput);
	if (noteId && editorService.activeEditor !== input) {
		input.noteId = noteId;
	}
	const pane = await editorService.openEditor(input, { pinned: true }, group);
	if (!(pane instanceof NotesEditor)) {
		return undefined;
	}
	if (noteId) {
		await pane.openNote(noteId);
	}
	return pane;
}

/** Opens Notes as a tab in the right panel of chat `sessionId` (or the chat on screen); in the main panel when no chat can show tabs. */
export async function openNotesInTools(accessor: ServicesAccessor, sessionId: string | undefined, noteId?: string): Promise<NotesEditor | undefined> {
	const instantiationService = accessor.get(IInstantiationService);
	const input = instantiationService.createInstance(NotesEditorInput);
	input.noteId = noteId;
	const pane = await openInAgentTools(input, sessionId);
	if (!(pane instanceof NotesEditor)) {
		input.dispose();
		return instantiationService.invokeFunction(openNotes, noteId);
	}
	if (noteId) {
		await pane.openNote(noteId);
	}
	return pane;
}

registerAction2(class OpenNotesAction extends Action2 {
	constructor() {
		super({ id: OPEN_NOTES_COMMAND_ID, visibility: 'public', title: localize2('voltNotes.open', "Open Notes"), category: localize2('voltAgent.category', "Agent"), f1: true });
	}

	override async run(accessor: ServicesAccessor, noteId?: unknown): Promise<void> {
		await openNotes(accessor, typeof noteId === 'string' ? noteId : undefined);
	}
});

registerAction2(class NewNoteAction extends Action2 {
	constructor() {
		super({ id: NEW_NOTE_COMMAND_ID, visibility: 'public', title: localize2('voltNotes.newCommand', "New Note"), category: localize2('voltAgent.category', "Agent"), f1: true });
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const pane = await openNotes(accessor);
		await pane?.newNote();
	}
});

registerAction2(class OpenNotesInToolsAction extends Action2 {
	constructor() {
		super({ id: OPEN_NOTES_IN_TOOLS_COMMAND_ID, visibility: 'public', title: localize2('voltNotes.openInTools', "Open Notes Beside Chat"), category: localize2('voltAgent.category', "Agent"), f1: true });
	}

	override async run(accessor: ServicesAccessor, sessionId?: unknown, noteId?: unknown): Promise<boolean> {
		return !!await openNotesInTools(accessor, typeof sessionId === 'string' ? sessionId : undefined, typeof noteId === 'string' ? noteId : undefined);
	}
});

registerAction2(class OpenPlanInNotesAction extends Action2 {
	constructor() {
		super({ id: OPEN_PLAN_IN_NOTES_COMMAND_ID, visibility: 'public', title: localize2('voltNotes.openPlan', "Open Plan in Notes") });
	}

	/** The plan as a note beside its chat: the note made for it before, else a new one from the plan's Markdown. */
	override async run(accessor: ServicesAccessor, sessionId?: unknown, blockId?: unknown, name?: unknown, markdown?: unknown): Promise<boolean> {
		if (typeof sessionId !== 'string' || typeof blockId !== 'string' || typeof markdown !== 'string') {
			return false;
		}
		const notes = accessor.get(IVoltNotesService);
		const instantiationService = accessor.get(IInstantiationService);
		await notes.whenReady;
		let noteId = notes.findPlanNote(sessionId, blockId)?.id;
		if (!noteId) {
			const title = typeof name === 'string' && name.trim() ? name.trim() : undefined;
			const body = title && !/^#\s/.test(markdown.trim()) ? `# ${title}\n\n${markdown}` : markdown;
			noteId = await notes.createNote({
				html: markdownToRichHtml(body, mainWindow.document),
				plan: { sessionId, blockId, ...(title ? { name: title } : {}) },
			});
		}
		return !!await instantiationService.invokeFunction(openNotesInTools, sessionId, noteId);
	}
});

/** Puts note_write and note_read on Volt's MCP server, so agents write documents in a note beside the chat. */
class NotesToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltNotesTools';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(hostTools.registerToolProvider(this._register(instantiationService.createInstance(NotesToolProvider))));
	}
}

// Before any agent connects, like the visual tools.
registerWorkbenchContribution2(NotesToolsContribution.ID, NotesToolsContribution, WorkbenchPhase.BlockRestore);
