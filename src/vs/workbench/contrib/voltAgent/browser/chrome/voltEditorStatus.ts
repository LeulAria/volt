/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getCodeEditor, isCompositeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { AGENT_EDITOR_ID } from '../editor/agentEditorInput.js';

/**
 * On the window's workbench container while no file is the active editor. voltEditorStatus.css
 * hides the text editor's status entries under it: the cursor position, indentation, encoding,
 * end of line, language mode, the input and column selection modes, and the keyboard layout.
 */
export const NO_FILE_EDITOR_CLASS = 'volt-no-file-editor';

/**
 * Editor panes whose Monaco editor is an input, not a document. The chat hands its composer out
 * as its control (find, keybindings and the chat's commands reach it that way), so VS Code's
 * editor status took it for a file: "Ln 1, Col 1 · Spaces: 4 · LF" while typing a prompt.
 */
const INPUT_PANE_IDS: ReadonlySet<string> = new Set([AGENT_EDITOR_ID]);

/** The part of an editor pane this reads (an `IEditorPane`). */
export interface IEditorStatusPane {
	getId(): string;
	getControl(): unknown;
}

/**
 * Whether the text editor's status entries belong on screen: only while the active editor is a
 * text or code editor on a document (a file, an untitled file, a diff, a notebook). Not for the
 * chat, and not for a page with no text editor at all (Home, the browser, a picture).
 *
 * A notebook counts whichever cell has focus, or none: VS Code itself shows its entries per cell,
 * and a cell taking focus does not change the pane's control.
 */
export function showsEditorStatus(pane: IEditorStatusPane | undefined): boolean {
	if (!pane || INPUT_PANE_IDS.has(pane.getId())) {
		return false;
	}
	const control = pane.getControl();
	return !!getCodeEditor(control) || isCompositeEditor(control);
}
