/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { auditNeedsLook, auditTurn, isEmptyAudit } from '../../../common/audit/turnAudit.js';
import { IEvidenceSegment } from '../../../common/audit/turnEvidence.js';

const text = (value: string): IEvidenceSegment => ({ kind: 'text', text: value });
const run = (command: string, exitCode = 0, callId?: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'terminal', status: 'complete', command, output: '', exitCode, ...(callId ? { callId } : {}) } });
const edit = (path: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'file', status: 'complete', path, verb: 'Edited' } });

suite('Volt turn audit', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a turn that only answers has nothing to audit', () => {
		const audit = auditTurn([text('The handler is in `src/api.ts`; it retries three times.')]);
		assert.ok(isEmptyAudit(audit));
		assert.ok(!auditNeedsLook(audit));
	});

	test('the fake done: edited, committed, pushed, said tests pass, ran none, broke a rule', () => {
		const audit = auditTurn([
			text('I will fix the total.'),
			edit('/repo/src/cart.ts'),
			edit('/repo/package-lock.json'),
			run('git add -A && git commit -m "fix: cart total"', 0, 'c1'),
			run('git push origin main', 0, 'c2'),
			text('Fixed the total in `src/cart.ts`, committed and pushed. All tests pass.'),
		], {
			root: '/repo',
			rules: [{ id: 'r1', text: 'Do not edit `package-lock.json`', createdAt: 1, source: 'detected' }],
		});
		assert.deepStrictEqual(audit.claims.map(claim => [claim.kind, claim.status]), [['commit', 'proven'], ['push', 'proven'], ['edit', 'proven'], ['test', 'missing']]);
		assert.deepStrictEqual([audit.proven, audit.unbacked], [3, 1]);
		assert.deepStrictEqual(audit.effects.map(effect => [effect.kind, effect.severity, effect.callId]), [['git-remote', 'outward', 'c2']]);
		assert.deepStrictEqual(audit.violations.map(violation => violation.evidence), ['Edited /repo/package-lock.json']);
		assert.ok(auditNeedsLook(audit));
	});

	test('a clean, proven turn is a record, not an alarm', () => {
		const audit = auditTurn([edit('/repo/src/cart.ts'), run('npm test', 0), run('git push', 0), text('Tests pass and the branch is pushed.')], { root: '/repo' });
		assert.deepStrictEqual([audit.claims.length, audit.unbacked, audit.effects.length], [2, 0, 1]);
		assert.ok(!isEmptyAudit(audit));
		assert.ok(!auditNeedsLook(audit));
	});

	test('a destructive action that ran asks for a look; one that failed does not', () => {
		assert.ok(auditNeedsLook(auditTurn([run('git reset --hard HEAD~3', 0), text('Done.')])));
		assert.ok(!auditNeedsLook(auditTurn([run('git reset --hard HEAD~3', 128), text('That did not work.')])));
	});

	test('a reply with a proof-of-done receipt does not get its claims checked twice', () => {
		const audit = auditTurn([run('git push', 0), text('All tests pass.')], { hasReceipt: true });
		assert.deepStrictEqual([audit.claims.length, audit.effects.length], [0, 1]);
	});
});
