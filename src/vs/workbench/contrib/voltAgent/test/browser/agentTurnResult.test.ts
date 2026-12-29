/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentSegment, createFileChangeBlock, createTerminalBlock } from '../../browser/blocks/agentBlocks.js';
import { agentTurnResult } from '../../browser/review/agentTurnResult.js';

suite('Agent turn result', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let ids = 0;
	const text = (value: string): AgentSegment => ({ kind: 'text', text: value });
	const edit = (path: string): AgentSegment => ({ kind: 'block', block: createFileChangeBlock({ id: `f${++ids}`, path, verb: 'Edited', status: 'complete', additions: 2, deletions: 1 }) });
	const run = (command: string, exitCode?: number): AgentSegment => ({ kind: 'block', block: createTerminalBlock({ id: `t${++ids}`, command, output: '', exitCode, status: 'complete' }) });
	const checks = (...segments: AgentSegment[]) => agentTurnResult({ text: 'Done.', segments })!.checks.map(check => `${check.name}: ${check.passed}`);

	test('says what the agent said last, not what it was about to do', () => {
		const result = agentTurnResult({ text: 'I will look first. The login works again.', segments: [text('I will look first.'), edit('src/login.ts'), text('The login works again.'), run('npm test', 0)] })!;
		assert.strictEqual(result.summary, 'The login works again.');
		assert.deepStrictEqual(result.changedFiles, [{ path: 'src/login.ts', added: 2, removed: 1 }]);
		assert.deepStrictEqual(result.checks, [{ name: 'npm test', passed: true }]);
	});

	test('counts only checks that ran after the last edit and whose exit code is their own', () => {
		assert.deepStrictEqual(checks(run('npm test', 0), edit('a.ts')), []);
		assert.deepStrictEqual(checks(edit('a.ts'), run('npm test', 1), run('npm run lint', 0), run('ls', 0)), ['npm test: false', 'npm run lint: true']);
		assert.deepStrictEqual(checks(run('npm test | tail', 0), run('npm test || true', 0), run('npm test')), []);
		assert.deepStrictEqual(checks(run('set -o pipefail; npm test | tail', 0)), ['set -o pipefail; npm test | tail: true']);
	});

	test('an error stands in for a missing reply, and an empty turn has no result', () => {
		assert.strictEqual(agentTurnResult({ text: '', segments: [{ kind: 'notice', severity: 'error', title: 'The model is not available.' }] })!.summary, 'The model is not available.');
		assert.strictEqual(agentTurnResult({ text: ' ', segments: [] }), undefined);
	});
});
