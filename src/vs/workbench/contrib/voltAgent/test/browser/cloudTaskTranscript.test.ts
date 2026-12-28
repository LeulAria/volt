/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cloudEndEvents, cloudLogEvents, cloudResultDetail, cloudResultTitle, cloudTaskIdOfTurn, cloudTurnId, ICloudLogLine, ICloudTranscriptState } from '../../../../services/voltRuntime/common/cloud/cloudTaskTranscript.js';

const turn = cloudTurnId('task_1');

function log(): ICloudLogLine[] {
	return [
		{ i: 1, t: 'status', status: 'preparing', progress: 'Getting the code' },
		{ i: 2, t: 'log', stream: 'system', text: 'Cloning https://example.com/repo.git' },
		{ i: 3, t: 'status', status: 'running', progress: 'Running Claude Code' },
		{ i: 4, t: 'message', role: 'assistant', text: 'I will add the file.' },
		{ i: 5, t: 'tool', name: 'Write', summary: 'src/a.ts', progress: 'Write src/a.ts' },
		{ i: 6, t: 'log', stream: 'stderr', text: 'warning: something' },
		{ i: 7, t: 'tool', name: 'Bash', summary: 'npm test' },
		{ i: 8, t: 'tool', name: 'WebFetch', summary: 'https://example.com' },
		{ i: 9, t: 'message', role: 'assistant', text: 'Done.' },
		{ i: 10, t: 'usage' },
	];
}

suite('cloud task transcript', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a turn id names its task', () => {
		assert.strictEqual(turn, 'cloud-task_1');
		assert.strictEqual(cloudTaskIdOfTurn(turn), 'task_1');
		assert.strictEqual(cloudTaskIdOfTurn('abc'), undefined);
		assert.strictEqual(cloudTaskIdOfTurn(undefined), undefined);
	});

	test('messages are text, tools are cards that run until the next line, runner steps are finished steps', () => {
		const state: ICloudTranscriptState = { at: 0 };
		assert.deepStrictEqual(cloudLogEvents(turn, log(), state), [
			{ type: 'tool.start', callId: 'cloud-task_1-s2', name: 'Step', title: 'Cloning https://example.com/repo.git' },
			{ type: 'tool.end', callId: 'cloud-task_1-s2' },
			{ type: 'text.delta', id: 'cloud-task_1-m4', delta: 'I will add the file.' },
			{ type: 'tool.start', callId: 'cloud-task_1-t5', name: 'Write', title: 'Write src/a.ts', input: '{"file_path":"src/a.ts"}' },
			{ type: 'tool.end', callId: 'cloud-task_1-t5' },
			{ type: 'tool.start', callId: 'cloud-task_1-t7', name: 'Bash', title: 'Bash npm test', input: '{"command":"npm test"}' },
			{ type: 'tool.end', callId: 'cloud-task_1-t7' },
			{ type: 'tool.start', callId: 'cloud-task_1-t8', name: 'WebFetch', title: 'WebFetch https://example.com' },
			{ type: 'tool.end', callId: 'cloud-task_1-t8' },
			{ type: 'text.delta', id: 'cloud-task_1-m9', delta: 'Done.' },
		]);
		assert.deepStrictEqual(state, { at: 10, openCall: undefined, lastText: 'Done.' });
	});

	test('lines seen before are skipped, and a tool stays open across batches', () => {
		const state: ICloudTranscriptState = { at: 0 };
		const lines = log();
		const first = cloudLogEvents(turn, lines.slice(0, 5), state);
		assert.strictEqual(first.at(-1)?.type, 'tool.start');
		assert.strictEqual(state.openCall, 'cloud-task_1-t5');
		// The page read at start overlaps what the relay reported meanwhile.
		const second = cloudLogEvents(turn, lines.slice(3, 7), state);
		assert.deepStrictEqual(second, [
			{ type: 'tool.end', callId: 'cloud-task_1-t5' },
			{ type: 'tool.start', callId: 'cloud-task_1-t7', name: 'Bash', title: 'Bash npm test', input: '{"command":"npm test"}' },
		]);
		assert.deepStrictEqual(cloudLogEvents(turn, lines.slice(0, 7), state), []);
	});

	test('the end closes the open tool and says the summary once', () => {
		const said: ICloudTranscriptState = { at: 9, openCall: 'cloud-task_1-t7', lastText: 'Done.' };
		assert.deepStrictEqual(cloudEndEvents(turn, { status: 'succeeded', result: { summary: 'Done.\n' } }, said), [
			{ type: 'tool.end', callId: 'cloud-task_1-t7' },
			{ type: 'run.end', runId: turn, reason: 'done' },
		]);
		assert.strictEqual(said.openCall, undefined);
		assert.deepStrictEqual(cloudEndEvents(turn, { status: 'succeeded', result: { summary: 'Added the file.' } }, { at: 3 }), [
			{ type: 'text.delta', id: 'cloud-task_1-summary', delta: 'Added the file.' },
			{ type: 'run.end', runId: turn, reason: 'done' },
		]);
	});

	test('a failed task ends with its error, a cancelled one as stopped', () => {
		assert.deepStrictEqual(cloudEndEvents(turn, { status: 'failed', error: 'No Claude login on the runner' }, { at: 0 }), [
			{ type: 'error', message: 'No Claude login on the runner' },
			{ type: 'run.end', runId: turn, reason: 'fail' },
		]);
		assert.deepStrictEqual(cloudEndEvents(turn, { status: 'failed' }, { at: 0 }), [
			{ type: 'error', message: 'The cloud run failed.' },
			{ type: 'run.end', runId: turn, reason: 'fail' },
		]);
		assert.deepStrictEqual(cloudEndEvents(turn, { status: 'cancelled' }, { at: 0 }), [
			{ type: 'run.end', runId: turn, reason: 'abort' },
		]);
	});

	test('the result card counts the files and lists them', () => {
		const files = [{ path: 'src/a.ts', insertions: 10, deletions: 2 }, { path: 'README.md', insertions: 1, deletions: 0 }];
		assert.strictEqual(cloudResultTitle({ result: { files } }), '2 files changed (+11 −2)');
		assert.strictEqual(cloudResultTitle({ result: { files: files.slice(0, 1), stats: { files: 1, insertions: 10, deletions: 2 } } }), '1 file changed (+10 −2)');
		assert.strictEqual(cloudResultTitle({ result: { noChanges: true, files } }), 'No changes');
		assert.strictEqual(cloudResultTitle({}), 'No changes');
		assert.strictEqual(cloudResultDetail({ result: { files } }), 'src/a.ts  +10 −2\nREADME.md  +1 −0');
		assert.strictEqual(cloudResultDetail({ result: { files } }, 1), 'src/a.ts  +10 −2\nand 1 more');
		assert.strictEqual(cloudResultDetail({ result: { noChanges: true, files } }), '');
	});
});
