/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { checkClaims, commandProves, extractClaims, IClaimVerdict } from '../../../common/audit/claimCheck.js';
import { IEvidenceSegment, shellPieces, turnEvidence } from '../../../common/audit/turnEvidence.js';

const text = (value: string): IEvidenceSegment => ({ kind: 'text', text: value });
const run = (command: string, exitCode?: number, output = '', callId?: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'terminal', status: 'complete', command, output, ...(exitCode !== undefined ? { exitCode } : {}), ...(callId ? { callId } : {}) } });
const edit = (path: string, verb = 'Edited', callId?: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'file', status: 'complete', path, verb, ...(callId ? { callId } : {}) } });
const tool = (name: string, ok = true): IEvidenceSegment => ({ kind: 'block', block: { type: 'tool', status: ok ? 'complete' : 'error', name, callId: `call-${name}` } });

function verdicts(...segments: IEvidenceSegment[]): IClaimVerdict[] {
	return [...checkClaims(turnEvidence(segments)).verdicts];
}

const statusOf = (list: readonly IClaimVerdict[], kind: string, subject?: string) => list.find(verdict => verdict.kind === kind && (subject === undefined || verdict.subject === subject))?.status;

suite('Volt claim check', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads what a command proves, through wrappers and chains', () => {
		assert.deepStrictEqual(commandProves('npm test'), ['test']);
		assert.deepStrictEqual(commandProves('cd app && CI=1 npx vitest run'), ['test']);
		assert.deepStrictEqual(commandProves('npm run lint && npm run typecheck && npm run build').sort(), ['build', 'lint', 'typecheck']);
		assert.deepStrictEqual(commandProves('./mvnw -q test'), ['test']);
		assert.deepStrictEqual(commandProves('mvn compile'), ['build']);
		assert.deepStrictEqual(commandProves('git -c user.name=x commit -m "fix: tests pass"'), ['commit']);
		assert.deepStrictEqual(commandProves('gh pr create --fill'), ['pullRequest']);
		assert.deepStrictEqual(commandProves('echo "npm test"'), [], 'a quoted command is not a run');
		assert.deepStrictEqual(commandProves('cat package.json'), []);
	});

	test('cuts a command line outside quotes only', () => {
		assert.deepStrictEqual(shellPieces('a && b; c | d'), ['a', 'b', 'c', 'd']);
		assert.deepStrictEqual(shellPieces('git commit -m "one; two && three"'), ['git commit -m "one; two && three"']);
		assert.deepStrictEqual(shellPieces('npm test 2>&1 | tail -5'), ['npm test 2>&1', 'tail -5']);
	});

	test('finds claims and leaves plans, advice, negations and questions alone', () => {
		const kinds = (value: string) => extractClaims(value).map(claim => claim.kind);
		assert.deepStrictEqual(kinds('All tests pass.'), ['test']);
		assert.deepStrictEqual(kinds('I committed the change and pushed the branch.'), ['commit', 'push']);
		assert.deepStrictEqual(kinds('The type check is clean and lint passes with no errors.'), ['typecheck', 'lint']);
		assert.deepStrictEqual(kinds('Opened a pull request for it.'), ['pullRequest']);
		assert.deepStrictEqual(kinds('I did not run the tests.'), []);
		assert.deepStrictEqual(kinds('The tests should pass now.'), []);
		assert.deepStrictEqual(kinds('You can run `npm test` to verify the tests pass.'), []);
		assert.deepStrictEqual(kinds('Two tests still fail.'), []);
		assert.deepStrictEqual(kinds('Do the tests pass on your machine?'), []);
		assert.deepStrictEqual(kinds('Next steps: commit and push.'), []);
		assert.deepStrictEqual(kinds('```\nAll tests pass.\n```'), [], 'code fences are not prose');
	});

	test('one claim per kind, and one per file the answer says it changed', () => {
		const claims = extractClaims('Updated `src/cart.ts` and `src/cart.test.ts`. Tests pass. All 14 tests passed again.');
		assert.deepStrictEqual(claims.map(claim => [claim.kind, claim.subject]), [['edit', 'src/cart.ts'], ['edit', 'src/cart.test.ts'], ['test', undefined]]);
		assert.deepStrictEqual(extractClaims('Bumped the version to `1.2.3`.').length, 0, 'a version is not a file');
		assert.deepStrictEqual(extractClaims('The handler lives in `src/api.ts`.').length, 0, 'naming a file is not claiming an edit');
	});

	test('tests pass with no test run on record is missing', () => {
		const list = verdicts(edit('src/cart.ts'), run('git commit -am "fix cart"', 0), text('Fixed the total in `src/cart.ts` and committed. All tests pass.'));
		assert.strictEqual(statusOf(list, 'test'), 'missing');
		assert.strictEqual(statusOf(list, 'commit'), 'proven');
		assert.strictEqual(statusOf(list, 'edit', 'src/cart.ts'), 'proven');
		assert.strictEqual(checkClaims(turnEvidence([text('All tests pass.')])).unbacked, 1);
	});

	test('a failing run contradicts the claim', () => {
		const list = verdicts(edit('a.ts'), run('npm test', 1, '2 failed', 'c1'), text('Tests pass.'));
		assert.deepStrictEqual([list[0].status, list[0].callId, list[0].detail], ['failed', 'c1', 'exit 1']);
	});

	test('a run before the last edit is stale, the same run after it proves', () => {
		assert.strictEqual(statusOf(verdicts(run('npm test', 0), edit('a.ts'), text('Tests pass.')), 'test'), 'stale');
		assert.strictEqual(statusOf(verdicts(run('npm test', 1), edit('a.ts'), run('npm test', 0), text('Tests pass.')), 'test'), 'proven');
		assert.strictEqual(statusOf(verdicts(run('git commit -m x', 0), edit('a.ts'), text('Committed.')), 'commit'), 'proven', 'a commit does not go stale');
	});

	test('without an exit code the output decides', () => {
		assert.strictEqual(statusOf(verdicts(run('npm test', undefined, 'Tests: 3 failed, 9 passed'), text('Tests pass.')), 'test'), 'failed');
		assert.strictEqual(statusOf(verdicts(run('npm test', undefined, 'Tests: 12 passed'), text('Tests pass.')), 'test'), 'proven');
	});

	test('it compiles is proven by a type check or a test run too', () => {
		assert.strictEqual(statusOf(verdicts(run('npx tsc --noEmit', 0), text('The build passes.')), 'build'), 'proven');
		assert.strictEqual(statusOf(verdicts(run('ls', 0), text('The build passes.')), 'build'), 'missing');
	});

	test('edit claims match by path tail, or by a command that names the file', () => {
		const list = verdicts(edit('/repo/src/cart.ts', 'Edited', 'e1'), run('git mv old.ts new.ts', 0), text('Updated `src/cart.ts`, renamed `old.ts` and changed `README.md`.'));
		assert.strictEqual(statusOf(list, 'edit', 'src/cart.ts'), 'proven');
		assert.strictEqual(statusOf(list, 'edit', 'old.ts'), 'proven');
		assert.strictEqual(statusOf(list, 'edit', 'README.md'), 'missing');
	});

	test('a browser check is proven by a browser tool, a pull request by gh or a tool', () => {
		assert.strictEqual(statusOf(verdicts(edit('a.css'), tool('mcp__volt__browser_screenshot'), text('Verified it in the browser.')), 'browser'), 'proven');
		assert.strictEqual(statusOf(verdicts(tool('mcp__volt__browser_screenshot'), edit('a.css'), text('Verified it in the browser.')), 'browser'), 'stale');
		assert.strictEqual(statusOf(verdicts(text('Verified it in the browser.')), 'browser'), 'missing');
		assert.strictEqual(statusOf(verdicts(tool('mcp__github__create_pull_request'), text('Opened a pull request.')), 'pullRequest'), 'proven');
	});

	test('claims are read from what the agent said after its last action', () => {
		const evidence = turnEvidence([text('Tests pass so far.'), run('npm test', 1), text('Two cases are still red; I stopped here.')]);
		assert.strictEqual(evidence.finalText, 'Two cases are still red; I stopped here.');
		assert.strictEqual(checkClaims(evidence).verdicts.length, 0);
	});
});
