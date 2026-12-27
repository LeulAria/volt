/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, ok, strictEqual } from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { highlightTerminalLine, VoltTerminalHighlighter } from '../../browser/voltTerminalHighlighter.js';

/** `<31:text>` for a colored piece, to read the expectations. */
const marks = (text: string) => text.replace(/\x1b\[(\d+)m([^\x1b]*)\x1b\[39m/g, '<$1:$2>');
const line = (text: string) => marks(highlightTerminalLine(text));

suite('VoltTerminalHighlighter', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('colors what a line is made of', () => {
		deepStrictEqual([
			'TypeError: Cannot read properties of null (reading \'parentElement\')',
			'    at Object.ev (file:///private/tmp/drv.mjs:5:136)',
			'src/app.ts:12:3 - error TS2307: Cannot find "x"',
			'Local: http://localhost:5173/',
			'{ "port": 3000, "open": true }',
			'2026-12-27 10:00:01 warning: deprecated --force',
			'42 passed, 0 failed in 1.5s',
			'don\'t split words and/or it\'s fine',
		].map(line), [
			'<31:TypeError>: Cannot read properties of <35:null> (reading <32:\'parentElement\'>)',
			'    at Object.ev (<36:file:///private/tmp/drv.mjs:5:136>)',
			'<36:src/app.ts:12:3> - <31:error> TS2307: Cannot find <32:"x">',
			'<34:Local>: <36:http://localhost:5173/>',
			'{ <34:"port">: <33:3000>, <34:"open">: <35:true> }',
			'<90:2026-12-27 10:00:01> <33:warning>: <33:deprecated> <34:--force>',
			'<33:42> <32:passed>, <33:0> failed in <33:1.5s>',
			'don\'t split words and/or it\'s fine',
		]);
	});

	test('leaves what a program colors or draws itself, and lines still being written', () => {
		const same = (...chunks: string[]) => {
			const highlighter = new VoltTerminalHighlighter();
			for (const chunk of chunks) {
				strictEqual(highlighter.transform(chunk), chunk);
			}
		};
		same('\x1b[31mline one error\r\nstill error\r\n');
		same('\x1b[38;5;0mblack error\r\n');
		same('\x1b[?1049h', 'error in vim\r\n');
		same('echo err', 'or\r\n');
		same('10%\r20% error\r\n');
		same('\x1b]1337;File=:abc', 'error\nerror\n', 'x\x07');
		same('x error'.repeat(300) + '\n');
	});

	test('goes on after a reset, a full-screen program and shell integration marks, however output is cut', () => {
		const input = '\x1b[32mok\x1b[0m\r\nerror one\r\n\x1b[?1049herror\r\n\x1b[?1049l\r\n\x1b]633;C\x07error two\r\n';
		const whole = new VoltTerminalHighlighter().transform(input);
		strictEqual(marks(whole), '\x1b[32mok\x1b[0m\r\n<31:error> one\r\n\x1b[?1049herror\r\n\x1b[?1049l\r\n\x1b]633;C\x07<31:error> two\r\n');
		const highlighter = new VoltTerminalHighlighter();
		const cut = [...input].map(char => highlighter.transform(char)).join('');
		strictEqual(cut, input, 'nothing is held back or added inside a line that is already on screen');
	});

	test('a flood of output stays plain', () => {
		const highlighter = new VoltTerminalHighlighter();
		const chunk = 'error\n'.repeat(20_000);
		ok(highlighter.transform(chunk, 1).length > chunk.length);
		highlighter.transform(chunk, 2);
		strictEqual(highlighter.transform(chunk, 3), chunk);
		ok(highlighter.transform('error\n', 2000).length > 6);
	});
});
