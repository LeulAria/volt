/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerIcon } from '../../../../../platform/theme/common/iconRegistry.js';
import { EditorInputCapabilities, IEditorSerializer, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

/** Args: noteId. Notes as the window's page, in place of the chat. */
export const OPEN_NOTES_COMMAND_ID = 'workbench.action.voltNotes.open';
/** A new note on the Notes page. */
export const NEW_NOTE_COMMAND_ID = 'workbench.action.voltNotes.new';
/** Args: sessionId, noteId. Notes as a tab in that chat's right panel. */
export const OPEN_NOTES_IN_TOOLS_COMMAND_ID = 'workbench.action.voltNotes.openInTools';
/** Args: sessionId, blockId, name, markdown. A chat's plan as a note beside that chat. */
export const OPEN_PLAN_IN_NOTES_COMMAND_ID = 'workbench.action.voltNotes.openPlan';
/** Args: sessionId, blockId, markdown, approve. Registered by the chat: a plan note's text goes back to its plan card. */
export const APPLY_PLAN_NOTE_COMMAND_ID = 'workbench.action.voltAgent.applyPlanNote';

const NotesIcon = registerIcon('volt-notes-label-icon', Codicon.note, localize('voltNotesIcon', 'Icon of the Notes tab.'));

export const NOTES_EDITOR_ID = 'workbench.editor.voltNotes';
export const NOTES_INPUT_ID = 'workbench.input.voltNotes';

/** The Notes page: one tab for every note; the note it shows lives on the input. */
export class NotesEditorInput extends EditorInput {

	static readonly TypeID = NOTES_INPUT_ID;
	static readonly EditorID = NOTES_EDITOR_ID;

	readonly resource = URI.from({ scheme: Schemas.voltNotes, path: 'notes' });

	private readonly _onDidChangeNote = this._register(new Emitter<void>());
	readonly onDidChangeNote = this._onDidChangeNote.event;

	private _noteId: string | undefined;
	get noteId(): string | undefined {
		return this._noteId;
	}
	set noteId(noteId: string | undefined) {
		if (this._noteId !== noteId) {
			this._noteId = noteId;
			this._onDidChangeNote.fire();
		}
	}

	override get typeId(): string {
		return NotesEditorInput.TypeID;
	}

	override get editorId(): string | undefined {
		return NotesEditorInput.EditorID;
	}

	override get capabilities(): EditorInputCapabilities {
		return EditorInputCapabilities.Singleton;
	}

	override getName(): string {
		return localize('voltNotes.tab', "Notes");
	}

	override getIcon(): ThemeIcon {
		return NotesIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof NotesEditorInput;
	}
}

export class NotesEditorInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return true;
	}
	serialize(input: EditorInput): string {
		const noteId = input instanceof NotesEditorInput ? input.noteId : undefined;
		return noteId ? JSON.stringify({ noteId }) : '';
	}
	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput {
		const input = instantiationService.createInstance(NotesEditorInput);
		try {
			const value = raw ? JSON.parse(raw) as { noteId?: unknown } : {};
			if (typeof value.noteId === 'string' && value.noteId) {
				input.noteId = value.noteId;
			}
		} catch {
			// The last opened note.
		}
		return input;
	}
}
