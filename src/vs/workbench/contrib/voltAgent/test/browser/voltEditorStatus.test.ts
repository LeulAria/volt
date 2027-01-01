/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorType } from '../../../../../editor/common/editorCommon.js';
import { TEXT_DIFF_EDITOR_ID } from '../../../../common/editor.js';
import { IEditorStatusPane, showsEditorStatus } from '../../browser/chrome/voltEditorStatus.js';
import { AGENT_EDITOR_ID } from '../../browser/editor/agentEditorInput.js';

const codeEditor = { getEditorType: () => EditorType.ICodeEditor };
const diffEditor = { getEditorType: () => EditorType.IDiffEditor, getModifiedEditor: () => codeEditor };
/** A notebook's control: a composite editor, with or without a cell in focus. */
const notebook = (cell: unknown) => ({ onDidChangeActiveEditor: () => ({ dispose() { } }), activeCodeEditor: cell });

function pane(id: string, control: unknown): IEditorStatusPane {
	return { getId: () => id, getControl: () => control };
}

suite('Volt editor status visibility', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the text editor\'s status entries show only for a text editor on a document', () => {
		assert.strictEqual(showsEditorStatus(pane('workbench.editors.files.textFileEditor', codeEditor)), true, 'a file');
		assert.strictEqual(showsEditorStatus(pane(TEXT_DIFF_EDITOR_ID, diffEditor)), true, 'a diff');
		assert.strictEqual(showsEditorStatus(pane('workbench.editor.notebook', notebook(codeEditor))), true, 'a notebook cell');
		assert.strictEqual(showsEditorStatus(pane('workbench.editor.notebook', notebook(undefined))), true, 'a notebook with no cell in focus is still a document');
	});

	test('not for the chat, whose composer is an input, nor for a page without a text editor', () => {
		assert.strictEqual(showsEditorStatus(pane(AGENT_EDITOR_ID, codeEditor)), false, 'the chat hands out its composer as its control');
		assert.strictEqual(showsEditorStatus(pane(AGENT_EDITOR_ID, undefined)), false);
		assert.strictEqual(showsEditorStatus(pane('workbench.editor.voltHome', undefined)), false);
		assert.strictEqual(showsEditorStatus(pane('workbench.editors.imagePreview', {})), false, 'a picture has no text editor');
		assert.strictEqual(showsEditorStatus(undefined), false, 'no editor open');
	});
});
