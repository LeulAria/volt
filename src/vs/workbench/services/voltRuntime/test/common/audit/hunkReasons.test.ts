/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { fileEditReasons, filesInBranchSummary, hunkReasonsMarkdown, IFileEditReason, promptSummary, reasonForHunk, reasonMessagesFromTurns, ReasonMessage, reasonSummary, samePathSuffix, TURN_REASONS_HEADING, unifiedDiffLines, withTurnReasons } from '../../../common/audit/hunkReasons.js';

function text(value: string) {
	return { kind: 'text', text: value };
}

function file(path: string, fields: { verb?: string; unifiedDiff?: string; original?: string; modified?: string; input?: string } = {}) {
	return { kind: 'block', block: { type: 'file', path, verb: fields.verb ?? 'Edited', expanded: false, ...fields } };
}

function edit(turnNumber: number, path: string, added: string[], fields: Partial<IFileEditReason> = {}): IFileEditReason {
	return { turnId: `t${turnNumber}`, turnNumber, prompt: `prompt ${turnNumber}`, path, verb: 'Edited', added, removed: [], ...fields };
}

suite('Volt hunk reasons', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reason is the text right before the edit, shared by the edits that follow it', () => {
		const messages: ReasonMessage[] = [
			{ kind: 'user', id: 'u1', text: 'Fix the retry loop\nIt spins forever when the server is down.' },
			{
				kind: 'agent', id: 'a1', segments: [
					text('Let me look at the code first.'),
					{ kind: 'block', block: { type: 'tool', label: 'Read retry.ts' } },
					text('## Plan\n\nThe loop never counts attempts.\n\nI will **cap** the retries in `retry.ts` and surface the error:'),
					{ kind: 'thought', text: 'hmm' },
					file('src/retry.ts', { unifiedDiff: '--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1,2 +1,3 @@\n const a = 1;\n-while (true) {\n+let attempts = 0;\n+while (attempts++ < 5) {\n' }),
					file('src/errors.ts', { verb: 'Created', modified: 'export class RetryError extends Error {}\n' }),
					text('Now the test.'),
					file('src/retry.test.ts', { input: JSON.stringify({ file_path: 'src/retry.test.ts', old_string: 'a\nb', new_string: 'a\nc' }) }),
				],
			},
			{ kind: 'user', id: 'u2', text: 'also log it' },
			{ kind: 'agent', id: 'a2', segments: [file('src/retry.ts', { original: 'x\ny\n', modified: 'x\nlog()\n' })] },
		];
		const edits = fileEditReasons(messages);
		assert.deepStrictEqual(edits.map(e => [e.turnId, e.turnNumber, e.path, e.verb, e.reason]), [
			['u1', 1, 'src/retry.ts', 'Edited', 'I will cap the retries in retry.ts and surface the error'],
			['u1', 1, 'src/errors.ts', 'Created', 'I will cap the retries in retry.ts and surface the error'],
			['u1', 1, 'src/retry.test.ts', 'Edited', 'Now the test.'],
			['u2', 2, 'src/retry.ts', 'Edited', undefined],
		]);
		assert.strictEqual(edits[0].prompt, 'Fix the retry loop');
		assert.strictEqual('reason' in edits[3], false);
		assert.deepStrictEqual(edits[0].added, ['let attempts = 0;', 'while (attempts++ < 5) {']);
		assert.deepStrictEqual(edits[0].removed, ['while (true) {']);
		assert.deepStrictEqual(edits[1].added, ['export class RetryError extends Error {}']);
		assert.deepStrictEqual([edits[2].added, edits[2].removed], [['c'], ['b']]);
		assert.deepStrictEqual([edits[3].added, edits[3].removed], [['log()'], ['y']]);
	});

	test('edits before any prompt and malformed segments are skipped', () => {
		const segments = [null, { kind: 'block' }, { kind: 'block', block: { type: 'file' } }, file('a.ts')] as never;
		assert.deepStrictEqual(fileEditReasons([{ kind: 'agent', id: 'a0', segments }]), []);
		const edits = fileEditReasons([{ kind: 'user', id: 'u1', text: 'go' }, { kind: 'agent', id: 'a1', segments }]);
		assert.deepStrictEqual(edits.map(e => e.path), ['a.ts']);
		assert.deepStrictEqual([edits[0].added, edits[0].removed], [[], []]);
	});

	test('prompt and reason summaries', () => {
		assert.strictEqual(promptSummary('\n  make   it fast  \nplease'), 'make it fast');
		const long = promptSummary('word '.repeat(60));
		assert.ok(long.length <= 140 && long.endsWith('\u2026'), long);
		assert.strictEqual(reasonSummary('- First\n- Then the *second* [thing](http://x)'), 'First Then the second thing');
		assert.strictEqual(reasonSummary('Here is the code.\n\n```ts\nconst a = 1;\n```\n'), 'Here is the code.');
		assert.strictEqual(reasonSummary('```ts\nconst a = 1;\n```'), undefined);
		assert.strictEqual(reasonSummary('  \n'), undefined);
		const sentences = `${'The first sentence is here. '.repeat(8)}And a very long tail ${'x'.repeat(200)}`;
		const clipped = reasonSummary(sentences)!;
		assert.ok(clipped.length <= 240 && clipped.endsWith('here.'), clipped);
		const unbroken = reasonSummary('y'.repeat(400))!;
		assert.ok(unbroken.length <= 240 && unbroken.endsWith('\u2026'));
	});

	test('added and removed lines of a unified diff', () => {
		const diff = [
			'diff --git a/a.ts b/a.ts',
			'--- a/a.ts',
			'+++ b/a.ts',
			'@@ -1,4 +1,4 @@',
			' keep',
			'-  old line',
			'+  new line',
			'+',
			'+++ counter',
			'--- gone',
		].join('\n');
		assert.deepStrictEqual(unifiedDiffLines(diff), { added: ['new line', '++ counter'], removed: ['old line', '-- gone'] });
		assert.deepStrictEqual(unifiedDiffLines('--- a\n+++ b\n-x\n+y'), { added: ['y'], removed: ['x'] });
	});

	test('a hunk matches the edit that wrote its lines, wherever they are now', () => {
		const edits = [
			edit(1, '/work/app/src/a.ts', ['const first = 1;', 'return first;', '}']),
			edit(2, '/work/app/src/a.ts', ['const second = 2;', '}']),
			edit(3, '/work/app/src/b.ts', ['const first = 1;']),
		];
		// Lines only: where they sit in the file is not part of the match.
		assert.strictEqual(reasonForHunk(edits, 'src/a.ts', { added: ['  const first = 1;', '\treturn first;', '}'], removed: [] })?.edit.turnNumber, 1);
		assert.deepStrictEqual(reasonForHunk(edits, 'src/a.ts', { added: ['const second = 2;'], removed: [] }), { edit: edits[1], approximate: false });
		// A brace alone picks the most recent edit that has it.
		assert.strictEqual(reasonForHunk(edits, 'src/a.ts', { added: ['}'], removed: [] })?.edit.turnNumber, 2);
	});

	test('ties go to the most recent edit; a deletion matches removed lines', () => {
		const edits = [
			edit(1, 'a.ts', ['shared line here'], { removed: ['dropped helper()'] }),
			edit(2, 'a.ts', ['shared line here']),
		];
		assert.strictEqual(reasonForHunk(edits, 'a.ts', { added: ['shared line here'], removed: [] })?.edit.turnNumber, 2);
		assert.deepStrictEqual(reasonForHunk(edits, 'a.ts', { added: [], removed: ['dropped helper()'] }), { edit: edits[0], approximate: false });
	});

	test('no shared line: the latest edit of the file, marked approximate; no edit: nothing', () => {
		const edits = [edit(1, 'a.ts', ['one two three']), edit(2, 'a.ts', ['four five six']), edit(3, 'b.ts', ['x'])];
		assert.deepStrictEqual(reasonForHunk(edits, '/repo/a.ts', { added: ['typed by hand'], removed: [] }), { edit: edits[1], approximate: true });
		assert.strictEqual(reasonForHunk(edits, 'c.ts', { added: ['one two three'], removed: [] }), undefined);
	});

	test('paths match by suffix at a folder boundary', () => {
		assert.ok(samePathSuffix('/Users/me/app/src/a.ts', 'src/a.ts'));
		assert.ok(samePathSuffix('src/a.ts', '/Users/me/app/src/a.ts'));
		assert.ok(samePathSuffix('C:\\app\\src\\a.ts', './src/a.ts'));
		assert.ok(samePathSuffix('src/a.ts', 'src/a.ts'));
		assert.ok(!samePathSuffix('/app/src/data.ts', 'a.ts'));
		assert.ok(!samePathSuffix('/app/src/a.ts', 'lib/a.ts'));
		assert.ok(!samePathSuffix('', 'a.ts'));
	});

	test('markdown: one bullet per file and turn, oldest first, capped', () => {
		const edits = [
			edit(1, '/repo/src/a.ts', [], { reason: 'Cap the retries.' }),
			edit(1, '/repo/src/a.ts', [], { reason: 'Again in the same turn.' }),
			edit(2, '/repo/src/b.ts', []),
			edit(2, '/repo/src/b.ts', [], { reason: 'Log the failure.' }),
			edit(3, '/repo/src/a.ts', []),
			edit(3, '/repo/notes.md', [], { reason: 'Not in the branch.' }),
		];
		assert.strictEqual(hunkReasonsMarkdown(edits, { files: ['src/a.ts', 'src/b.ts'] }), [
			'## Why (by agent turn)',
			'- `src/a.ts`: Cap the retries. (turn 1: "prompt 1")',
			'- `src/b.ts`: Log the failure. (turn 2: "prompt 2")',
			'- `src/a.ts`: prompt 3 (turn 3)',
		].join('\n'));
		assert.strictEqual(hunkReasonsMarkdown(edits, { files: ['src/a.ts', 'src/b.ts'], maxLines: 2 }).split('\n').at(-1), '- and 1 more');
		assert.strictEqual(hunkReasonsMarkdown(edits).split('\n').length, 5);
		assert.ok(hunkReasonsMarkdown(edits).includes('- `/repo/notes.md`: Not in the branch.'));
		assert.strictEqual(hunkReasonsMarkdown(edits, { files: ['other.ts'] }), '');
		assert.strictEqual(hunkReasonsMarkdown([]), '');
		// A description published without review carries the agent's reasons, never the user's prompts.
		const unreviewed = hunkReasonsMarkdown(edits, { files: ['src/a.ts', 'src/b.ts'], withoutPrompts: true });
		assert.strictEqual(unreviewed, [
			'## Why (by agent turn)',
			'- `src/a.ts`: Cap the retries. (turn 1)',
			'- `src/b.ts`: Log the failure. (turn 2)',
			'- `src/a.ts`: Edited (turn 3)',
		].join('\n'));
		assert.ok(!/prompt \d/.test(unreviewed));
	});

	test('files of a branch summary', () => {
		const stat = ' src/a.ts                 | 12 +++---\n .../deep/folder/b.ts      |  3 +\n src/{old => new}/c.ts     |  0\n img.png                   | Bin 0 -> 12 bytes\n 4 files changed, 9 insertions(+), 6 deletions(-)';
		const patch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\n';
		assert.deepStrictEqual(filesInBranchSummary(stat, patch), ['src/a.ts', 'deep/folder/b.ts', 'src/new/c.ts', 'img.png']);
		assert.deepStrictEqual(filesInBranchSummary('', ''), []);
	});

	test('the section is added to a description once, above a closing attribution line', () => {
		const section = `${TURN_REASONS_HEADING}\n- \`a.ts\`: why (turn 1: "p")`;
		assert.strictEqual(withTurnReasons('## Summary\n- one\n', section), `## Summary\n- one\n\n${section}`);
		assert.strictEqual(withTurnReasons('', section), section);
		assert.strictEqual(withTurnReasons('Body', ''), 'Body');
		assert.strictEqual(withTurnReasons('Body', '  \n'), 'Body');
		const once = withTurnReasons('Body', section);
		assert.strictEqual(withTurnReasons(once, section), once);
		assert.strictEqual(
			withTurnReasons('Body\n\n---\nMade with [Volt](https://volt.leularia.com)', section),
			`Body\n\n${section}\n\n---\nMade with [Volt](https://volt.leularia.com)`);
		assert.strictEqual(
			withTurnReasons('Body\n\n\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)\n', section),
			`Body\n\n${section}\n\n\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)`);
		assert.strictEqual(withTurnReasons('Generated with X', section), `${section}\n\nGenerated with X`);
	});

	test('stored turns become messages', () => {
		const messages = reasonMessagesFromTurns([
			{ id: 't1', user: { text: 'model text', message: { kind: 'user', text: 'typed text' } }, assistant: { message: { kind: 'agent', segments: [text('Because.'), file('a.ts', { modified: 'x' })] } } },
			{ id: 't2', user: { text: 'plain', message: undefined } },
			{ id: 't3', user: { text: 'broken reply' }, assistant: { message: { segments: 'nope' } } },
		]);
		assert.deepStrictEqual(messages.map(m => [m.kind, m.id, m.kind === 'user' ? m.text : m.segments.length]), [
			['user', 't1', 'typed text'], ['agent', 't1', 2], ['user', 't2', 'plain'], ['user', 't3', 'broken reply'],
		]);
		assert.deepStrictEqual(fileEditReasons(messages).map(e => [e.turnId, e.reason, e.added]), [['t1', 'Because.', ['x']]]);
	});
});
