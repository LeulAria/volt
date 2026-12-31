/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentSegment, appendProviderNotice, createApprovalBlock, createFileChangeBlock, createTerminalBlock, IFileChangeBlock, isLikelyFilePath, terminalCommandLabels } from '../../browser/blocks/agentBlocks.js';
import { classifyDiffLine, looksLikeUnifiedDiff, parseCodeCitation } from '../../browser/blocks/agentCodeBlock.js';
import { markupToFragment } from '../../browser/blocks/agentMarkupDom.js';
import { normalizeMathDelimiters } from '../../browser/blocks/agentMarkdown.js';
import { IBlockRenderContext, renderAgentBlock } from '../../browser/blocks/agentBlockRenderers.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { buildTranscriptRows, formatThoughtDuration, hasSignInNotice, splitWorkedRows, stepsGroupTitle, subagentStatus, TranscriptRow, withoutFailureNotice } from '../../browser/chrome/agentTranscript.js';
import { queueSendNowLabels } from '../../browser/composer/agentComposerQueue.js';
import { attachmentPathLines, imageAttachmentsFromMentions, videoDetail } from '../../browser/composer/agentMentions.js';
import { placeMessageMentions } from '../../browser/composer/agentMentionImages.js';
import { formatImageSize, imageExtension } from '../../browser/composer/agentImageAttachments.js';
import { formatDuration, keptRanges, mapRangesToSource, mergeRanges, normalizeVideoMime, rangesDuration, videoExtensionForMime, videoFrameCount, videoFrameTimes } from '../../browser/composer/agentVideoAttachments.js';
import { URI } from '../../../../../base/common/uri.js';
import { ELAPSED_CLASS, formatWorkedTime, ITranscriptHost, renderTranscript, tickElapsed } from '../../browser/chrome/agentTranscriptView.js';
import { describeTodoUpdate, isTodoTool } from '../../browser/editor/agentSessionController.js';
import { planFromCursorTodos } from '../../../../services/voltRuntime/browser/agents/acpProvider.js';

function edit(path: string, original: string, modified: string): IFileChangeBlock {
	return { id: `file-${path}`, type: 'file', status: 'complete', path, verb: 'Edited', original, modified, expanded: false };
}

function run(id: string, command: string, title?: string): AgentSegment {
	return { kind: 'block', block: createTerminalBlock({ id, status: 'complete', command, output: 'ok', title, expanded: false }) };
}

function read(file: string): AgentSegment {
	return { kind: 'activity', item: { kind: 'read', label: 'Read', detail: `${file} L1-20`, path: `/repo/${file}` } };
}

function search(detail: string): AgentSegment {
	return { kind: 'activity', item: { kind: 'search', label: 'Searched files', detail } };
}

function kinds(rows: readonly TranscriptRow[]): string[] {
	return rows.map(row => row.kind);
}

suite('Agent transcript (Cursor rows)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reasoning before an answer is its own Thought row', () => {
		const rows = buildTranscriptRows([
			{ kind: 'thought', text: 'Planning the reply', startedAt: 0, updatedAt: 3400 },
			{ kind: 'text', text: 'Here is the answer.' },
		], undefined, false);
		assert.deepStrictEqual(kinds(rows), ['thought', 'markdown']);
		const thought = rows[0] as Extract<TranscriptRow, { kind: 'thought' }>;
		assert.strictEqual(thought.step.action, 'Thought');
		assert.strictEqual(thought.step.detail, '3s');
	});

	test('tool calls between texts collapse into one group with a Cursor title', () => {
		const rows = buildTranscriptRows([
			{ kind: 'text', text: 'I will look at the tests.' },
			read('package.json'), read('stats.js'), search('**/*.js'), { kind: 'thought', text: 'hmm' }, search('median'),
			read('server.js'), read('store.js'), read('stats.test.js'),
			{ kind: 'text', text: 'The median test expects a numeric sort.' },
		], undefined, false);
		assert.deepStrictEqual(kinds(rows), ['markdown', 'steps', 'markdown']);
		const group = rows[1] as Extract<TranscriptRow, { kind: 'steps' }>;
		assert.deepStrictEqual(stepsGroupTitle(group.steps, false), { action: 'Explored', detail: '5 files, 2 searches', additions: 0, deletions: 0 });
		assert.strictEqual(stepsGroupTitle(group.steps, true).action, 'Exploring');
	});

	test('each edit is its own card between the explore steps; commands are their own cards', () => {
		const rows = buildTranscriptRows([
			run('t1', 'npm test', 'Test suite to see failure'),
			read('README.md'),
			{ kind: 'block', block: edit('/repo/src/stats.js', 'a\nsort()\nc\n', 'a\nsort((a, b) => a - b)\nc\n') },
			read('stats.test.js'),
			run('t2', 'npm test', 'Re-run tests after median fix'),
		], undefined, false);
		assert.deepStrictEqual(kinds(rows), ['block', 'steps', 'steps', 'steps', 'block']);
		const [explored, edited] = [rows[1], rows[2]] as Extract<TranscriptRow, { kind: 'steps' }>[];
		assert.deepStrictEqual(stepsGroupTitle(explored.steps, false), { action: 'Explored', detail: '1 file', additions: 0, deletions: 0 });
		assert.strictEqual(edited.display, 'edit');
		assert.deepStrictEqual(edited.steps.map(step => [step.action, step.detail, step.additions, step.deletions]), [['Edited', 'stats.js', 1, 1]]);
	});

	test('detailed density keeps edits inside the step list as open cards', () => {
		const rows = buildTranscriptRows([read('README.md'), { kind: 'block', block: edit('/repo/a.js', 'a\n', 'b\n') }], undefined, false, [], 'detailed');
		assert.deepStrictEqual(kinds(rows), ['steps']);
		assert.deepStrictEqual((rows[0] as Extract<TranscriptRow, { kind: 'steps' }>).steps.map(step => step.kind), ['read', 'edit']);
	});

	test('commands are cards, not a "Ran N commands" fold; web lookups count as searches', () => {
		const rows = buildTranscriptRows([
			run('t1', 'node -e 1'), run('t2', 'node -e 2'),
			{ kind: 'text', text: 'done' },
			{ kind: 'activity', item: { kind: 'browser', label: 'Searched web', detail: 'node lts' } },
		], undefined, false);
		assert.deepStrictEqual(rows.map(row => row.kind === 'block' ? row.block.type : row.kind), ['terminal', 'terminal', 'markdown', 'steps']);
		assert.deepStrictEqual(stepsGroupTitle((rows[3] as Extract<TranscriptRow, { kind: 'steps' }>).steps, false), { action: 'Explored', detail: '1 search', additions: 0, deletions: 0 });
		// A command before the answer is work: it folds under "Worked for" with the rest.
		const { work, answer } = splitWorkedRows(buildTranscriptRows([run('t1', 'node -e 1'), { kind: 'text', text: 'done' }], undefined, false));
		assert.deepStrictEqual(kinds(work), ['block']);
		assert.deepStrictEqual(kinds(answer), ['markdown']);
	});

	test('a command card names the programs a loop runs, not its keywords', () => {
		assert.deepStrictEqual(terminalCommandLabels('for i in 1 2 3; do echo line $i; sleep 2; done'), ['sleep']);
		assert.deepStrictEqual(terminalCommandLabels('if [ -f x ]; then rm x; fi'), ['rm']);
		assert.deepStrictEqual(terminalCommandLabels('python3 a.py | head; gh repo list'), ['python3', 'gh']);
	});

	test('the newest group is live while streaming', () => {
		const rows = buildTranscriptRows([read('a.ts')], undefined, true);
		assert.strictEqual(rows[0].kind === 'steps' && rows[0].live, true);
		const thinking = buildTranscriptRows([{ kind: 'thought', text: 'x', startedAt: 0, updatedAt: 10 }], undefined, true);
		assert.strictEqual(thinking[0].kind === 'thought' && thinking[0].live, true);
	});

	test('a finished turn folds everything but the final answer under "Worked for"', () => {
		const rows = buildTranscriptRows([
			{ kind: 'thought', text: 'x', startedAt: 0, updatedAt: 3000 },
			{ kind: 'text', text: 'Looking.' },
			read('a.ts'),
			{ kind: 'text', text: 'Final answer.\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
		], undefined, false);
		const { work, answer } = splitWorkedRows(rows);
		assert.deepStrictEqual(kinds(work), ['thought', 'markdown', 'steps']);
		assert.deepStrictEqual(kinds(answer), ['markdown']);
		assert.deepStrictEqual(splitWorkedRows(buildTranscriptRows([{ kind: 'text', text: 'Just text' }], undefined, false)).work, []);
	});

	test('older chats drop the to-do tool recorded as an edit', () => {
		const rows = buildTranscriptRows([{ kind: 'block', block: edit('Update TODOs', '', '') }, read('a.ts')], undefined, false);
		assert.deepStrictEqual((rows[0] as Extract<TranscriptRow, { kind: 'steps' }>).steps.map(step => step.kind), ['read']);
	});

	test('durations read like Cursor', () => {
		assert.strictEqual(formatThoughtDuration(undefined), 'briefly');
		assert.strictEqual(formatThoughtDuration(600), 'briefly');
		assert.strictEqual(formatThoughtDuration(22_400), '22s');
		assert.strictEqual(formatWorkedTime(183_000), '3m 3s');
		assert.strictEqual(formatWorkedTime(4_000), '4s');
	});
});

suite('Agent to-dos', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('to-do changes become timeline lines', () => {
		const pending = (label: string) => ({ label, state: 'pending' });
		const done = (label: string) => ({ label, state: 'done' });
		assert.deepStrictEqual(describeTodoUpdate([], [pending('a'), pending('b'), pending('c'), pending('d')]), { label: 'Added 4 to-dos' });
		assert.deepStrictEqual(describeTodoUpdate([pending('a'), pending('b')], [done('a'), pending('b')]), { label: 'Completed 1 of 2', detail: 'a' });
		assert.deepStrictEqual(describeTodoUpdate([pending('a'), pending('b')], [done('a'), done('b')]), { label: 'Completed 2 of 2 to-dos' });
		assert.strictEqual(describeTodoUpdate([pending('a')], [{ label: 'a', state: 'current' }]), undefined);
	});

	test('recognises agents\' to-do tools', () => {
		assert.ok(isTodoTool('Update TODOs', 'Update TODOs: fix the bug', '{"_toolName":"updateTodos"}'));
		assert.ok(isTodoTool('TodoWrite', undefined, undefined));
		assert.ok(!isTodoTool('Edit', 'Edit src/todo.ts', undefined));
	});

	test('cursor/update_todos becomes a plan event', () => {
		assert.deepStrictEqual(planFromCursorTodos({ todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'TODO_STATUS_IN_PROGRESS' }, { content: 'c', status: 'pending' }] }), {
			type: 'plan',
			entries: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }],
		});
	});
});

suite('Agent markdown helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only real file paths get the path style', () => {
		assert.ok(isLikelyFilePath('src/stats.js'));
		assert.ok(isLikelyFilePath('src/stats.js:12'));
		assert.ok(isLikelyFilePath('package.json'));
		assert.ok(isLikelyFilePath('Makefile'));
		assert.ok(!isLikelyFilePath('DELETE /todos/:id'));
		assert.ok(!isLikelyFilePath('/todos'));
		assert.ok(!isLikelyFilePath('Array.prototype.sort'));
		assert.ok(!isLikelyFilePath('https://nodejs.org/x.js'));
		// Rooted paths are files whatever their extension; bare names still need a known one.
		assert.ok(isLikelyFilePath('~/Downloads/Eloqua-arm64.apk'));
		assert.ok(isLikelyFilePath('/tmp/build/out.bin'));
		assert.ok(isLikelyFilePath('./dist/Volt.dmg'));
		assert.ok(!isLikelyFilePath('Eloqua-arm64.apk'));
		assert.ok(!isLikelyFilePath('/api/v1.2'));
		assert.ok(!isLikelyFilePath('~/x'));
	});

	test('diff fences classify lines without their markers', () => {
		assert.deepStrictEqual(classifyDiffLine('+const a = 1;'), { kind: 'added', text: 'const a = 1;' });
		assert.deepStrictEqual(classifyDiffLine('-const a = 0;'), { kind: 'removed', text: 'const a = 0;' });
		assert.deepStrictEqual(classifyDiffLine(' keep'), { kind: 'context', text: 'keep' });
		assert.deepStrictEqual(classifyDiffLine('@@ -1,2 +1,2 @@'), { kind: 'meta', text: '@@ -1,2 +1,2 @@' });
		assert.ok(looksLikeUnifiedDiff('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b'));
		assert.ok(!looksLikeUnifiedDiff('- item\n- item'));
	});

	test('\\( \\) and \\[ \\] math becomes dollar math outside code', () => {
		assert.strictEqual(normalizeMathDelimiters('roots \\(x = 2\\) here'), 'roots $x = 2$ here');
		assert.strictEqual(normalizeMathDelimiters('\\[\nx^2\n\\]'), '\n$$\nx^2\n$$\n');
		assert.strictEqual(normalizeMathDelimiters('keep `\\(a\\)` and ```\n\\[b\\]\n```'), 'keep `\\(a\\)` and ```\n\\[b\\]\n```');
		assert.strictEqual(normalizeMathDelimiters('no math'), 'no math');
	});

	test('markup builder keeps SVG and drops scripts and handlers', () => {
		const fragment = markupToFragment(document, '<svg viewBox="0 0 10 10" onload="x()"><style>text{fill:red}</style><script>alert(1)</script><rect width="5" height="5"/><text x="1">a &amp; b</text></svg>', true);
		const svg = fragment.firstElementChild!;
		assert.strictEqual(svg.namespaceURI, 'http://www.w3.org/2000/svg');
		assert.strictEqual(svg.getAttribute('onload'), null);
		assert.strictEqual(svg.querySelector('script'), null);
		assert.ok(svg.querySelector('rect'));
		assert.strictEqual(svg.querySelector('text')?.textContent, 'a & b');
		assert.strictEqual(svg.querySelector('style')?.textContent, 'text{fill:red}');
	});
});

suite('Agent answers card', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('files sent with an answer are chips in its text: where it names them, else after it', () => {
		const store = disposables.add(new DisposableStore());
		const opened: string[] = [];
		const instantiationService = { invokeFunction: () => [] };
		const ctx = { store, blockState: {}, onScroll: () => { }, instantiationService, onOpenPath: (path: string) => opened.push(path) } as unknown as IBlockRenderContext;
		const host = document.createElement('div');
		renderAgentBlock(host, {
			id: 'q1', type: 'answers', status: 'complete', requestId: 'r1', outcome: 'answered', items: [
				{ question: 'Layout?', answer: 'Like spec.pdf but wider', attachments: [{ kind: 'file', name: 'notes.txt', size: 2048, path: '/att/2.txt' }, { kind: 'file', name: 'spec.pdf', size: 10, path: '/att/1.pdf' }] },
				{ question: 'Logo?', answer: '', attachments: [{ kind: 'file', name: 'logo.ai', size: 5, path: '/att/3.ai' }] },
			],
		}, ctx);
		const answers = [...host.querySelectorAll('.volt-agent-answers-answer')];
		assert.deepStrictEqual([...answers[0].children].map(child => [child.classList.contains('volt-agent-inline-mention'), child.textContent]), [[false, 'Like '], [true, 'spec.pdf10 B'], [false, ' but wider'], [true, 'notes.txt2 KB']]);
		assert.deepStrictEqual([...answers[1].children].map(child => child.textContent), ['logo.ai5 B'], 'files alone are the answer');
		assert.strictEqual(host.querySelector('.volt-agent-answers-files, .volt-agent-answers-file'), null);
		const chip = answers[0].querySelector<HTMLElement>('.volt-agent-inline-mention')!;
		assert.deepStrictEqual([...chip.children].map(child => child.className.split(' ')[0]), ['volt-agent-mention-icon', 'volt-agent-mention-pill', 'volt-agent-mention-size']);
		chip.click();
		assert.deepStrictEqual(opened, ['/att/1.pdf']);
	});
});

suite('Agent approval card', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('reads like Cursor and maps buttons to decisions', () => {
		const store = disposables.add(new DisposableStore());
		const decisions: string[] = [];
		const ctx = { store, blockState: {}, onScroll: () => { }, onAccessDecision: (id: string, effect: string, scope: string) => decisions.push(`${id}:${effect}:${scope}`) } as unknown as IBlockRenderContext;
		const host = document.createElement('div');
		// Cursor's titles wrap the command in backticks; the card shows it in a terminal, highlighted.
		renderAgentBlock(host, createApprovalBlock({ id: 'a1', requestId: 'r1', action: 'shell', resource: '`npm test`', risk: 'medium' }), ctx);
		const command = host.querySelector('.volt-agent-block.terminal .volt-agent-term-command');
		assert.strictEqual(command?.textContent, '$npm test');
		assert.strictEqual(command?.querySelector('.cmd, .builtin')?.textContent, 'npm');
		const buttons = [...host.querySelectorAll('.volt-approval-footer button')] as HTMLButtonElement[];
		assert.deepStrictEqual(buttons.map(button => button.textContent), ['Skip', 'Always Run', 'Run\u23ce']);
		buttons[2].click();
		buttons[0].click();
		host.querySelector('.volt-agent-block.approval')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		assert.deepStrictEqual(decisions, ['r1:allow:once', 'r1:deny:once', 'r1:allow:once']);
	});
	test('a code citation names the file and its lines', () => {
		assert.deepStrictEqual(parseCodeCitation('10:13:src/stats.js'), { path: 'src/stats.js', startLine: 10, endLine: 13 });
		assert.deepStrictEqual(parseCodeCitation(' 7:7:a b/c.ts '), { path: 'a b/c.ts', startLine: 7, endLine: 7 });
		assert.strictEqual(parseCodeCitation('ts'), undefined);
		assert.strictEqual(parseCodeCitation(undefined), undefined);
	});
	test('a plan recorded as a "Create Plan" edit shows as the plan', () => {
		const input = JSON.stringify({ _toolName: 'createPlan', name: 'Persist todos', plan: '# Persist todos' });
		const rows = buildTranscriptRows([{ kind: 'block', block: createFileChangeBlock({ id: 'p', path: 'Create Plan', verb: 'Created', input, status: 'complete' }) }], undefined, false);
		const block = rows.find(row => row.kind === 'block');
		assert.ok(block && block.kind === 'block' && block.block.type === 'plan' && block.block.markdown === '# Persist todos');
		assert.ok(!rows.some(row => row.kind === 'steps'));
	});
});

suite('Agent transcript run controls', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a steering message shows where the agent picked it up', () => {
		const rows = buildTranscriptRows([
			read('a.ts'),
			{ kind: 'text', text: 'Looking at a.ts.' },
			read('b.ts'),
		], undefined, true, [{ text: 'Use b.ts instead', at: 2 }, { text: '  ', at: 1 }]);
		assert.deepStrictEqual(kinds(rows), ['steps', 'markdown', 'steer', 'steps']);
		assert.strictEqual((rows[2] as Extract<TranscriptRow, { kind: 'steer' }>).text, 'Use b.ts instead');
		const tail = buildTranscriptRows([read('a.ts')], undefined, true, [{ text: 'stop after this', at: 1 }]);
		assert.deepStrictEqual(kinds(tail), ['steps', 'steer'], 'a steer sent after the last segment comes last');
	});

	test('a steering message keeps its pasted image for the chip', () => {
		const image = { kind: 'image' as const, label: 'image.png', image: { id: 'img-1', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) } };
		const rows = buildTranscriptRows([read('a.ts')], undefined, true, [{ text: 'like this image.png', at: 1, mentions: [image] }]);
		const steer = rows.at(-1) as Extract<TranscriptRow, { kind: 'steer' }>;
		assert.strictEqual(steer.kind, 'steer');
		assert.deepStrictEqual(steer.mentions, [image]);
	});

	test('a sent message places its chips, and agent-facing image tags become chips', () => {
		const image = { kind: 'image' as const, label: 'image.png', image: { id: 'img-1', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) } };
		const named = placeMessageMentions('record it image.png  like this', [image]);
		assert.strictEqual(named.text, 'record it image.png  like this');
		assert.deepStrictEqual(named.placed, [{ index: 10, mention: image }]);

		const tagged = placeMessageMentions('record it [Image #1: image.png] like this', [image]);
		assert.strictEqual(tagged.text, 'record it image.png like this');
		assert.deepStrictEqual(tagged.placed, [{ index: 10, mention: image }], 'the tag takes the attached image');

		const bare = placeMessageMentions('see [Image #1: a.png] and [Image #2: b.png]', undefined);
		assert.strictEqual(bare.text, 'see a.png and b.png');
		assert.deepStrictEqual(bare.placed.map(item => [item.index, item.mention.kind, item.mention.label, item.mention.image]), [[4, 'image', 'a.png', undefined], [14, 'image', 'b.png', undefined]]);

		const file = { kind: 'file' as const, label: 'a.ts' };
		const mixed = placeMessageMentions('a.ts then [Image: shot.png] a.ts', [file]);
		assert.deepStrictEqual(mixed.placed.map(item => [item.index, item.mention.label]), [[0, 'a.ts'], [10, 'shot.png']]);
	});

	test('supervisor findings the run carried on from stay out of the chat', () => {
		const rows = buildTranscriptRows([
			{ kind: 'notice', severity: 'info', title: 'Agent looping detected', description: 'The agent was running npm test 4 times in a row with the same result.', supervision: 'loop' },
			{ kind: 'notice', severity: 'warning', title: 'Agent looping detected' },
			{ kind: 'notice', severity: 'warning', title: 'Rate limit: 90% used' },
		], undefined, false);
		assert.deepStrictEqual(rows.map(row => row.kind === 'notice' ? row.title : row.kind), ['Rate limit: 90% used']);
	});

	test('a failed turn shows its error once, but keeps supervisor trays', () => {
		const rows = buildTranscriptRows([
			{ kind: 'notice', severity: 'error', title: 'The same tools were called three times', supervision: 'loop' },
			{ kind: 'notice', severity: 'error', title: 'Provider returned 529 overloaded' },
			{ kind: 'notice', severity: 'warning', title: 'Retrying in 2s' },
		], undefined, false);
		const kept = withoutFailureNotice(rows, 'Provider returned 529 overloaded');
		// Retries show in the status line, never as a row.
		assert.deepStrictEqual(kept.map(row => row.kind === 'notice' ? row.title : row.kind), ['The same tools were called three times']);
		assert.strictEqual(withoutFailureNotice(rows, undefined).length, 2);
		const stop = buildTranscriptRows([{ kind: 'notice', severity: 'error', title: 'Stopped: the agent kept looping', supervision: 'loop' }], undefined, false);
		assert.strictEqual(withoutFailureNotice(stop, 'Stopped: the agent kept looping').length, 0, 'the stop that failed the run shows only in the end tray');
		const signIn = buildTranscriptRows([
			{ kind: 'notice', severity: 'error', title: 'Sign in to continue using Claude.', description: 'Failed to authenticate: OAuth session expired and could not be refreshed' },
		], undefined, false);
		assert.strictEqual(withoutFailureNotice(signIn, 'Sign in to continue').length, 1, 'a login card stays; the generic tray is the one that goes');
		assert.strictEqual(hasSignInNotice(withoutFailureNotice(signIn, 'Sign in to continue')), true);
		assert.strictEqual(hasSignInNotice(kept), false);
	});

	test('a sub-agent reports the step it is on, then how it ended', () => {
		const tool = { id: 't', type: 'tool' as const, status: 'streaming' as const, callId: 'c', name: 'task', output: 'Reading server.js\nSearching for DELETE', expanded: false };
		assert.deepStrictEqual(subagentStatus(tool, true), { text: 'Searching for DELETE', steps: 2, live: true });
		assert.strictEqual(subagentStatus({ ...tool, output: undefined }, true).text, 'Working');
		assert.strictEqual(subagentStatus({ ...tool, status: 'complete', stopped: true }, false).text, 'Stopped');
		assert.strictEqual(subagentStatus({ ...tool, status: 'error' }, false).text, 'Failed');
		assert.strictEqual(subagentStatus({ ...tool, status: 'complete', output: 'Report' }, false).text, 'Completed');
	});

	test('Send now reads as Steer when the agent takes messages, else it interrupts', () => {
		assert.deepStrictEqual(queueSendNowLabels({ running: true, steer: true }), { label: 'Steer', tooltip: 'Sends without interrupting the agent' });
		assert.deepStrictEqual(queueSendNowLabels({ running: true, steer: false }), { label: 'Send now', tooltip: 'Sends now, interrupting the agent' });
		assert.strictEqual(queueSendNowLabels({ running: false, steer: false }).label, 'Send now');
	});

	test('pasted images go to the model with the name the prompt uses', () => {
		const png = new Uint8Array([137, 80, 78, 71]);
		const attachments = imageAttachmentsFromMentions([
			{ label: 'Image1', kind: 'image', image: { id: 'Image1', mime: 'image/png', bytes: png } },
			{ label: 'logo.svg', kind: 'image', image: { id: 'Image2', mime: 'image/svg+xml', bytes: new Uint8Array([60]) } },
			{ label: 'photo.jpg', kind: 'image', resource: URI.file('/tmp/photo.jpg'), image: { id: 'Image3', mime: 'image/jpg', bytes: new Uint8Array([255, 216]) } },
			{ label: 'src/a.ts', kind: 'file' },
		]);
		assert.deepStrictEqual(attachments, [
			{ mediaType: 'image/png', data: 'iVBORw==', name: 'Image1' },
			{ mediaType: 'image/jpeg', data: '/9g=', name: 'photo.jpg' },
		]);
		assert.deepStrictEqual(imageAttachmentsFromMentions(undefined), []);
	});

	test('each image in a prompt is numbered and its saved path is sent along', () => {
		const bytes = new Uint8Array([1]);
		const lines = attachmentPathLines([
			{ label: 'image.png', kind: 'image', image: { id: 'a', mime: 'image/png', bytes, path: '/data/attachments/a.png' } },
			{ label: 'src/a.ts', kind: 'file', resource: URI.file('/repo/src/a.ts') },
			{ label: 'image (2).png', kind: 'image', image: { id: 'b', mime: 'image/png', bytes } },
			{ label: 'photo.jpg', kind: 'image', resource: URI.file('/tmp/photo.jpg'), image: { id: 'c', mime: 'image/jpeg', bytes } },
		]);
		assert.deepStrictEqual(lines, [
			'[Image #1 "image.png" is saved at: /data/attachments/a.png]',
			`[Image #3 "photo.jpg" is saved at: ${URI.file('/tmp/photo.jpg').fsPath}]`,
		]);
	});

	test('image chips show a short size and a file extension for the type', () => {
		assert.strictEqual(formatImageSize(512), '512 B');
		assert.strictEqual(formatImageSize(19 * 1024 + 100), '19 KB');
		assert.strictEqual(formatImageSize(3.14 * 1024 * 1024), '3.1 MB');
		assert.strictEqual(imageExtension('image/jpeg'), 'jpg');
		assert.strictEqual(imageExtension('image/svg+xml'), 'svg');
		assert.strictEqual(imageExtension('image/PNG'), 'png');
	});

	test('a video goes to the model as stills named after it, with its path and cut', () => {
		const still = new Uint8Array([255, 216]);
		const mentions = [
			{ label: 'image.png', kind: 'image' as const, image: { id: 'a', mime: 'image/png', bytes: new Uint8Array([137, 80]), path: '/att/a.png' } },
			{
				label: 'screen.mov', kind: 'video' as const, video: {
					id: 'v', mime: 'video/webm', name: 'screen.mov', size: 2048, path: '/att/v.webm', duration: 9,
					trim: { segments: [{ start: 3, end: 12 }], sourceName: 'screen.mov' },
					frames: [{ time: 0, mime: 'image/jpeg', bytes: still }, { time: 8.95, mime: 'image/jpeg', bytes: still }],
				},
			},
			{ label: 'raw.mp4', kind: 'video' as const, video: { id: 'w', mime: 'video/mp4', name: 'raw.mp4', size: 10 } },
			{
				label: 'demo.mp4', kind: 'video' as const, video: {
					id: 'x', mime: 'video/webm', name: 'demo.mp4', size: 10, duration: 10,
					trim: { segments: [{ start: 0, end: 5 }, { start: 7, end: 12 }], sourceName: 'demo.mp4' },
				},
			},
		];
		assert.deepStrictEqual(imageAttachmentsFromMentions(mentions).map(item => item.name), ['image.png', 'screen.mov @ 0:00.0', 'screen.mov @ 0:09.0']);
		assert.deepStrictEqual(attachmentPathLines(mentions), [
			'[Image #1 "image.png" is saved at: /att/a.png]',
			'[Video #1 "screen.mov" (9.0s, cut from 0:03.0–0:12.0 of "screen.mov") is saved at: /att/v.webm. Stills at 0:00.0, 0:09.0 are attached as images]',
			'[Video #2 "raw.mp4"]',
			'[Video #3 "demo.mp4" (10.0s, joined from 0:00.0–0:05.0, 0:07.0–0:12.0 of "demo.mp4")]',
		]);
		assert.strictEqual(videoDetail({ duration: 9.4, size: 3.2 * 1024 * 1024 }), '0:09 · 3.2 MB');
		assert.strictEqual(videoDetail({ size: 2048 }), '2 KB');
	});

	test('deleting parts of a video keeps the rest, named in the original', () => {
		assert.deepStrictEqual(mergeRanges([{ start: 5, end: 6 }, { start: 1, end: 2 }, { start: 5.5, end: 8 }, { start: 3, end: 3 }]), [{ start: 1, end: 2 }, { start: 5, end: 8 }]);
		// Keep 1–11, minus 3–4 and 9–12.
		const kept = keptRanges({ start: 1, end: 11 }, [{ start: 9, end: 12 }, { start: 3, end: 4 }]);
		assert.deepStrictEqual(kept, [{ start: 1, end: 3 }, { start: 4, end: 9 }]);
		assert.strictEqual(rangesDuration(kept), 7);
		// A sliver left between two cuts is dropped.
		assert.deepStrictEqual(keptRanges({ start: 0, end: 10 }, [{ start: 2, end: 5 }, { start: 5.02, end: 10 }]), [{ start: 0, end: 2 }]);
		// The clip is 0–5 and 7–12 of the original; keeping 4–6 of the clip spans the cut.
		assert.deepStrictEqual(mapRangesToSource([{ start: 4, end: 6 }], [{ start: 0, end: 5 }, { start: 7, end: 12 }]), [{ start: 4, end: 5 }, { start: 7, end: 8 }]);
		assert.deepStrictEqual(mapRangesToSource([{ start: 0, end: 2 }, { start: 2, end: 3 }], [{ start: 3, end: 7 }]), [{ start: 3, end: 6 }]);
	});

	test('video times, still spacing and file types', () => {
		assert.strictEqual(formatDuration(9.44), '0:09');
		assert.strictEqual(formatDuration(9.44, true), '0:09.4');
		assert.strictEqual(formatDuration(59.96, true), '1:00.0');
		assert.strictEqual(formatDuration(3725), '1:02:05');
		assert.strictEqual(formatDuration(Number.NaN), '0:00');
		assert.strictEqual(videoFrameCount(0.5), 1);
		assert.strictEqual(videoFrameCount(9), 6);
		assert.strictEqual(videoFrameCount(600), 8);
		assert.deepStrictEqual(videoFrameTimes(2, 4, 1), [2.975]);
		const times = videoFrameTimes(0, 10, 3);
		assert.deepStrictEqual(times.map(t => Math.round(t * 1000) / 1000), [0, 4.975, 9.95]);
		assert.strictEqual(normalizeVideoMime('video/webm;codecs=vp9'), 'video/webm');
		assert.strictEqual(videoExtensionForMime('video/quicktime'), 'mov');
		assert.strictEqual(videoExtensionForMime('video/x-unknown'), 'mp4');
	});

	test('a supervisor notice keeps its kind when a longer one replaces it', () => {
		const segments: AgentSegment[] = [];
		appendProviderNotice(segments, { severity: 'error', title: 'Agent looping detected', supervision: 'loop' });
		appendProviderNotice(segments, { severity: 'error', title: 'Agent looping detected: same edit failed 3 times' });
		assert.strictEqual(segments.length, 1);
		assert.ok(segments[0].kind === 'notice' && segments[0].supervision === 'loop');
	});
	test('the elapsed clock writes a label only when its text changes', () => {
		const root = document.createElement('div');
		const label = document.createElement('span');
		label.className = ELAPSED_CLASS;
		label.dataset.startedAt = '1000';
		root.appendChild(label);
		tickElapsed(root, 6000);
		const text = label.firstChild;
		assert.ok(text && label.textContent);
		// Same second: the node stays (a write, even of the same text, would lay the thread out again).
		tickElapsed(root, 6400);
		assert.strictEqual(label.firstChild, text);
		assert.strictEqual(tickElapsed(root, 8000), 1, 'a live counter keeps the chat clock at one second');
		assert.notStrictEqual(label.firstChild, text);
		assert.strictEqual(tickElapsed(document.createElement('div'), 8000), 0, 'none: the clock may slow down');
	});
	test('a media tool\'s picture is a row under its steps, and the steps stay the live row', () => {
		const sheet = 'data:image/jpeg;base64,AAAA';
		const segments: AgentSegment[] = [
			read('a.ts'),
			{ kind: 'activity', item: { kind: 'browser', label: 'Inspected media', detail: 'cut.mp4', browserTool: 'media_inspect', callId: 'c1', image: sheet } },
			{ kind: 'activity', item: { kind: 'browser', label: 'Rendered timeline frame', browserTool: 'studio_render', callId: 'c2', image: 'volt-attachment:abc.jpg' } },
			{ kind: 'activity', item: { kind: 'browser', label: 'Took screenshot', browserTool: 'browser_screenshot', callId: 'c3', image: sheet } },
			{ kind: 'text', text: 'Done.' },
		];
		const rows = buildTranscriptRows(segments, undefined, false);
		assert.deepStrictEqual(rows.map(row => row.kind), ['steps', 'media', 'markdown']);
		const media = rows[1] as Extract<TranscriptRow, { kind: 'media' }>;
		assert.deepStrictEqual(media.items.map(item => item.callId), ['c1', 'c2'], 'a browser screenshot is not a media picture');
		const live = buildTranscriptRows(segments.slice(0, 2), undefined, true);
		assert.deepStrictEqual(live.map(row => [row.kind, row.kind === 'steps' && row.live]), [['steps', true], ['media', false]]);
	});
});

suite('Agent transcript steer rows', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	type SteerRow = Extract<TranscriptRow, { kind: 'steer' }>;

	/** Draws one reply's rows the way the editor does, with open/closed state kept like a message's blockState. */
	function draw(row: SteerRow, expanded: Map<string, boolean>, store: DisposableStore): HTMLElement {
		const parent = document.createElement('div');
		const host: ITranscriptHost = {
			store,
			ctx: { store, blockState: {}, onScroll: () => { } } as unknown as IBlockRenderContext,
			isExpanded: id => expanded.get(id),
			setExpanded: (id, open) => expanded.set(id, open),
			openFile: () => { },
			openStepItem: () => { },
			renderStatus: () => { },
			renderBlock: () => { },
			renderNotice: () => { },
			setSearchableText: (el, text) => { el.textContent = text; },
		};
		renderTranscript(parent, [row], host, { streaming: true, statusKey: 'test' });
		return parent;
	}

	test('a long message sent into a running turn shows its first lines with Read more, as a sent prompt does', () => {
		const store = disposables.add(new DisposableStore());
		const expanded = new Map<string, boolean>();
		const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1} of a long brief`).join('\n');
		const row: SteerRow = { kind: 'steer', id: 'steer-0', text };
		const steer = draw(row, expanded, store).querySelector<HTMLElement>('.volt-tr-steer')!;
		assert.ok(steer.classList.contains('clamped'), 'clamped to its first lines');
		assert.ok(steer.querySelector('.volt-agent-user-read-more'), 'Read more is offered');
		assert.strictEqual(steer.querySelector('.volt-tr-steer-text')?.textContent, text, 'the whole text is there, only clipped');

		steer.click();
		assert.strictEqual(expanded.get('steer:steer-0'), true, 'a click opens it');
		const opened = draw(row, expanded, store).querySelector<HTMLElement>('.volt-tr-steer')!;
		assert.ok(opened.classList.contains('expanded') && !opened.classList.contains('clamped'), 'drawn again open');
		assert.strictEqual(opened.querySelector('.volt-agent-user-read-more'), null);
	});

	test('a short message sent into a running turn shows whole', () => {
		const store = disposables.add(new DisposableStore());
		const steer = draw({ kind: 'steer', id: 'steer-0', text: 'Use b.ts instead' }, new Map(), store).querySelector<HTMLElement>('.volt-tr-steer')!;
		assert.ok(!steer.classList.contains('clamped'));
		assert.strictEqual(steer.querySelector('.volt-agent-user-read-more'), null);
	});
});
