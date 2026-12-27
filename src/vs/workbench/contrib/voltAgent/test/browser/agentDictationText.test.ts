/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { AgentDictationText } from '../../browser/composer/agentDictationText.js';

suite('Agent dictation text', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('each partial replaces the last one, and the view follows its end', () => {
		withTestCodeEditor('Draft:', {}, editor => {
			editor.setPosition({ lineNumber: 1, column: 7 });
			const revealed: string[] = [];
			editor.revealPosition = position => { revealed.push(`${position.lineNumber}:${position.column}`); };
			const dictation = new AgentDictationText(() => editor);
			dictation.write('one');
			dictation.write('one two');
			dictation.end('One two.');
			assert.strictEqual(editor.getModel()!.getValue(), 'Draft: One two.');
			assert.deepStrictEqual(revealed, ['1:11', '1:15', '1:16']);
		});
	});

	test('typing elsewhere in the draft keeps its caret and its scroll position', () => {
		withTestCodeEditor('first\nsecond', {}, editor => {
			editor.setPosition({ lineNumber: 2, column: 7 });
			const dictation = new AgentDictationText(() => editor);
			dictation.write('one');
			editor.setPosition({ lineNumber: 1, column: 3 });
			let reveals = 0;
			editor.revealPosition = () => { reveals++; };
			dictation.write('one two');
			assert.strictEqual(editor.getModel()!.getValue(), 'first\nsecond one two');
			assert.deepStrictEqual([editor.getPosition()!.lineNumber, editor.getPosition()!.column, reveals], [1, 3, 0]);
		});
	});
});
