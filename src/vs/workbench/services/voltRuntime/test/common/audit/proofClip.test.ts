/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import {
	ATTACH_PROOF_TOOL_NAME, consoleCountsText, formatProofClock, IProofDocument, isProofPathAllowed, isProofToolName, parseConsoleText, parseProofArgs, parseProofDocument,
	PROOF_TOOLS, proofCommentPrefix, proofFrameName, proofResultText, proofVideoMime, resolveProofPath, summarizeConsole, UNREAD_CONSOLE,
} from '../../../common/audit/proofClip.js';
import { voltHostToolName } from '../../../common/hostTools.js';

suite('Volt proof clip', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the tool is a host tool under its own name, with or without the MCP prefix', () => {
		assert.deepStrictEqual(PROOF_TOOLS.map(tool => tool.name), [ATTACH_PROOF_TOOL_NAME]);
		assert.strictEqual(isProofToolName('attach_proof'), true);
		assert.strictEqual(isProofToolName('attach'), false);
		assert.strictEqual(voltHostToolName('mcp__volt__attach_proof'), 'attach_proof');
		assert.strictEqual(voltHostToolName('attach_proof'), 'attach_proof');
	});

	test('a title alone attaches a screenshot and the console', () => {
		assert.deepStrictEqual(parseProofArgs({ title: '  Checkout with\n a code ' }), { title: 'Checkout with a code', note: undefined, recordingId: undefined, videoPath: undefined, screenshot: true, console: true });
	});

	test('a video turns the screenshot off unless it is asked for', () => {
		const byId = parseProofArgs({ title: 'Flow', recording_id: 'ab12cd34', note: ' Adds an item. ' });
		assert.deepStrictEqual(byId, { title: 'Flow', note: 'Adds an item.', recordingId: 'ab12cd34', videoPath: undefined, screenshot: false, console: true });
		const byPath = parseProofArgs({ title: 'Flow', video_path: 'out/flow.MP4', screenshot: true, console: 'false' });
		assert.deepStrictEqual(byPath, { title: 'Flow', note: undefined, recordingId: undefined, videoPath: 'out/flow.MP4', screenshot: true, console: false });
	});

	test('arguments that cannot be used are refused with what to pass', () => {
		const error = (args: Record<string, unknown>) => {
			const parsed = parseProofArgs(args);
			return 'error' in parsed ? parsed.error : '';
		};
		assert.match(error({}), /"title"/);
		assert.match(error({ title: '   ' }), /"title"/);
		assert.match(error({ title: 'A', recording_id: 'x', video_path: 'a.webm' }), /not both/);
		assert.match(error({ title: 'A', video_path: 'notes.txt' }), /\.webm or \.mp4.*notes\.txt/);
		assert.match(error({ title: 'A', video_path: 12 }), /"video_path" is a string/);
		assert.match(error({ title: 'A', screenshot: false, console: false }), /Nothing to attach/);
		assert.strictEqual(error({ title: 'A', screenshot: false, console: false, recording_id: 'x' }), '');
	});

	test('a long title and note are cut, not refused', () => {
		const parsed = parseProofArgs({ title: 'T'.repeat(300), note: 'n'.repeat(2000) });
		assert.ok(!('error' in parsed));
		assert.strictEqual(parsed.title.length, 120);
		assert.ok(parsed.title.endsWith('\u2026'));
		assert.strictEqual(parsed.note?.length, 600);
	});

	test('a clip is a .webm or .mp4 inside the recordings folder or the workspace', () => {
		assert.strictEqual(proofVideoMime('/a/b/clip.webm'), 'video/webm');
		assert.strictEqual(proofVideoMime('clip.MP4'), 'video/mp4');
		assert.strictEqual(proofVideoMime('clip.mov'), undefined);
		assert.strictEqual(proofVideoMime('clip'), undefined);

		assert.strictEqual(resolveProofPath('/abs/clip.webm', '/work'), '/abs/clip.webm');
		assert.strictEqual(resolveProofPath('C:\\clips\\a.webm', undefined), 'C:\\clips\\a.webm');
		assert.strictEqual(resolveProofPath('./out/clip.webm', '/work/app/'), '/work/app/out/clip.webm');
		assert.strictEqual(resolveProofPath('out/clip.webm', undefined), undefined);

		const roots = ['/Users/me/Movies/Volt Recordings', '/work/app', undefined];
		assert.strictEqual(isProofPathAllowed('/Users/me/Movies/Volt Recordings/2026 a.webm', roots), true);
		assert.strictEqual(isProofPathAllowed('/work/app/out/clip.webm', roots), true);
		assert.strictEqual(isProofPathAllowed('/work/app', roots), false, 'the folder itself is not a file in it');
		assert.strictEqual(isProofPathAllowed('/work/application/clip.webm', roots), false, 'a sibling whose name starts the same');
		assert.strictEqual(isProofPathAllowed('/work/app/../secrets/clip.webm', roots), false);
		assert.strictEqual(isProofPathAllowed('/Users/me/Movies/other.webm', roots), false);
		assert.strictEqual(isProofPathAllowed('/WORK/App/clip.webm', roots), false);
		assert.strictEqual(isProofPathAllowed('/WORK/App/clip.webm', roots, true), true);
		assert.strictEqual(isProofPathAllowed('C:\\work\\app\\clip.webm', ['c:/work/app'], true), true);
		assert.strictEqual(isProofPathAllowed('/clip.webm', ['/']), false, 'an empty root allows nothing');
	});

	test('console lines are read from the browser tool\'s text', () => {
		const text = ['### Console', '- [error] Uncaught TypeError: x is not a function (app.js:12)', '- [warning] Deprecated API', '- [log] hello', 'not a line'].join('\n');
		assert.deepStrictEqual(parseConsoleText(text), [
			{ level: 'error', text: 'Uncaught TypeError: x is not a function (app.js:12)' },
			{ level: 'warning', text: 'Deprecated API' },
			{ level: 'log', text: 'hello' },
		]);
		assert.deepStrictEqual(parseConsoleText('### Console\n- (no messages)'), []);
	});

	test('repeats fold into one line with a count, errors come first, and only errors and warnings count', () => {
		const summary = summarizeConsole([
			{ level: 'warning', text: 'Deprecated API' },
			{ level: 'error', text: 'Failed to load   /api/cart' },
			{ level: 'log', text: 'hello' },
			{ level: 'error', text: 'Failed to load /api/cart' },
			{ level: 'warn', text: 'Deprecated API' },
			{ level: 'error', text: 'x is not a function' },
			{ level: 'info', text: 'ready' },
		]);
		assert.deepStrictEqual(summary, {
			errors: 3,
			warnings: 2,
			lines: [
				{ level: 'error', text: 'Failed to load /api/cart', count: 2 },
				{ level: 'error', text: 'x is not a function', count: 1 },
				{ level: 'warning', text: 'Deprecated API', count: 2 },
			],
		});
		assert.strictEqual(consoleCountsText(summary), '3 errors, 2 warnings');
		assert.strictEqual(consoleCountsText(summarizeConsole([{ level: 'warning', text: 'a' }])), '1 warning');
		assert.strictEqual(consoleCountsText(summarizeConsole([{ level: 'error', text: 'a' }])), '1 error');
		assert.deepStrictEqual(summarizeConsole([{ level: 'log', text: 'a' }]), { errors: 0, warnings: 0, lines: [] });
		assert.strictEqual(consoleCountsText(summarizeConsole([])), 'no errors or warnings');
	});

	test('a noisy console is capped at twenty lines and says how many were left out', () => {
		const messages = [
			...Array.from({ length: 30 }, (_, i) => ({ level: 'warning', text: `warning ${i}` })),
			...Array.from({ length: 4 }, (_, i) => ({ level: 'error', text: `error ${i} ${'x'.repeat(400)}` })),
		];
		const summary = summarizeConsole(messages);
		assert.strictEqual(summary.errors, 4);
		assert.strictEqual(summary.warnings, 30);
		assert.strictEqual(summary.lines.length, 20);
		assert.strictEqual(summary.more, 14);
		assert.deepStrictEqual(summary.lines.slice(0, 5).map(line => line.level), ['error', 'error', 'error', 'error', 'warning']);
		assert.strictEqual(summary.lines[0].text.length, 300);
	});

	test('the agent reads what was attached, the counts and the first error lines', () => {
		const doc: IProofDocument = {
			title: 'Checkout',
			at: 1,
			url: 'http://localhost:5173/cart',
			image: 'volt-attachment:aaaaaaaa.jpg',
			console: summarizeConsole([
				...Array.from({ length: 7 }, (_, i) => ({ level: 'error', text: `error ${i}` })),
				{ level: 'error', text: 'error 0' },
				{ level: 'warning', text: 'slow' },
			]),
		};
		assert.strictEqual(proofResultText(doc), [
			'Attached to your reply as a proof card titled "Checkout": a screenshot of http://localhost:5173/cart; the page\'s console errors and warnings. The user can comment on a frame of it.',
			'Console of http://localhost:5173/cart: 8 errors, 1 warning.',
			'- [error] error 0 (x2)',
			'- [error] error 1',
			'- [error] error 2',
			'- [error] error 3',
			'- [error] error 4',
			'- 3 more lines on the card (browser_console_messages returns them all).',
		].join('\n'));
	});

	test('a clip with no page says what was left out and why', () => {
		const stored: IProofDocument = { title: 'Flow', at: 1, video: { ref: 'volt-attachment:bbbbbbbb.webm', path: '/r/a.webm', durationMs: 12_340, bytes: 4 * 1024 * 1024 }, console: UNREAD_CONSOLE };
		assert.strictEqual(proofResultText(stored, ['no page is open in this chat\'s in-app browser, so there is no console (browser_navigate opens one).']), [
			'Attached to your reply as a proof card titled "Flow": a clip (12.3s, 4.0 MB). The user can comment on a frame of it.',
			'Not attached: no page is open in this chat\'s in-app browser, so there is no console (browser_navigate opens one).',
		].join('\n'));
		const large: IProofDocument = { title: 'Flow', at: 1, video: { path: '/r/big.webm', bytes: 80 * 1024 * 1024 }, console: summarizeConsole([]) };
		const text = proofResultText(large);
		assert.match(text, /a clip \(80\.0 MB\), played from \/r\/big\.webm \(over 30\.0 MB, so no copy is kept with the chat\)/);
		assert.match(text, /\nConsole: no errors or warnings\.$/);
	});

	test('a comment on a frame starts with the time in the clip, or none for a still', () => {
		assert.strictEqual(formatProofClock(3.9), '0:03');
		assert.strictEqual(formatProofClock(67), '1:07');
		assert.strictEqual(formatProofClock(3725), '1:02:05');
		assert.strictEqual(formatProofClock(Number.NaN), '0:00');
		assert.strictEqual(proofCommentPrefix('Checkout "v2"', 3.2), 'At 0:03 in "Checkout \'v2\'": ');
		assert.strictEqual(proofCommentPrefix('Checkout'), 'In "Checkout": ');
		assert.strictEqual(proofFrameName('Checkout: with a code!', 67), 'Checkout-with-a-code-1.07.png');
		assert.strictEqual(proofFrameName('///'), 'proof.png');
		assert.ok(proofFrameName('A very long title that goes on and on and on forever', 3725).length <= 40);
	});

	test('a stored proof reads back as it was written, and anything else is not a proof', () => {
		const doc: IProofDocument = {
			title: 'Checkout',
			note: 'Adds an item and pays.',
			at: 1_765_000_000_000,
			url: 'http://localhost:5173/cart',
			image: 'volt-attachment:aaaaaaaa.jpg',
			video: { ref: 'volt-attachment:bbbbbbbb.webm', path: '/r/a.webm', durationMs: 12_340, bytes: 4096 },
			console: summarizeConsole([{ level: 'error', text: 'boom' }, { level: 'error', text: 'boom' }, { level: 'warning', text: 'slow' }]),
		};
		assert.deepStrictEqual(parseProofDocument(JSON.parse(JSON.stringify(doc))), doc);
		const bare: IProofDocument = { title: 'Flow', at: 5, video: { path: '/r/big.webm' }, console: UNREAD_CONSOLE };
		assert.deepStrictEqual(parseProofDocument(JSON.parse(JSON.stringify(bare))), bare);
		assert.strictEqual(parseProofDocument({ charts: [] }), undefined);
		assert.strictEqual(parseProofDocument('Checkout'), undefined);
		assert.strictEqual(parseProofDocument(null), undefined);
		// A document from elsewhere: only what the card can draw is kept.
		assert.deepStrictEqual(parseProofDocument({ title: 'T', at: 'now', video: {}, console: { errors: -3, lines: [{ level: 'log', text: 'x' }, { level: 'error', text: 'boom' }, 7] }, extra: true }), {
			title: 'T',
			at: 0,
			console: { errors: 0, warnings: 0, lines: [{ level: 'error', text: 'boom', count: 1 }] },
		});
		assert.deepStrictEqual(parseProofDocument({ title: 'T' })?.console, UNREAD_CONSOLE);
	});
});
