/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { addRules, checkRules, detectRules, IPinnedRule, MAX_PINNED_RULES, pathCovers, pinnedRulesKey, pinnedRulesNote, ruleCheck } from '../../../common/audit/pinnedRules.js';
import { IEvidenceSegment, turnEvidence } from '../../../common/audit/turnEvidence.js';

const rule = (text: string, id = text): IPinnedRule => ({ id, text, createdAt: 1, source: 'detected' });
const run = (command: string, callId?: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'terminal', status: 'complete', command, exitCode: 0, ...(callId ? { callId } : {}) } });
const edit = (path: string, callId?: string): IEvidenceSegment => ({ kind: 'block', block: { type: 'file', status: 'complete', path, verb: 'Edited', ...(callId ? { callId } : {}) } });
const broken = (rules: IPinnedRule[], ...segments: IEvidenceSegment[]) => checkRules(rules, turnEvidence(segments)).map(violation => violation.evidence);

suite('Volt pinned rules', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads standing rules out of a prompt, as written', () => {
		assert.deepStrictEqual(detectRules('Fix the cart total. Don\'t touch the migrations folder. Always use pnpm, never npm.'), ['Don\'t touch the migrations folder', 'Always use pnpm, never npm']);
		assert.deepStrictEqual(detectRules('please never commit without asking me first'), ['Never commit without asking me first']);
		assert.deepStrictEqual(detectRules('Rule: keep every handler under 40 lines.'), ['Keep every handler under 40 lines']);
		assert.deepStrictEqual(detectRules('- do not edit `package-lock.json`\n- from now on, only use the v2 API client'), ['Do not edit `package-lock.json`', 'From now on, only use the v2 API client']);
	});

	test('a step of this request, a question or a description is not a rule', () => {
		for (const prompt of [
			'Add a discount field to the cart and update the tests.',
			'Why does the build never finish?',
			'The agent never runs the tests, can you check why?',
			'Use the helper in utils.ts for this.',
			'It always fails on the second run.',
			'[Volt] Never do this.',
			'```\nnever touch this\n```',
			'ok',
		]) {
			assert.deepStrictEqual(detectRules(prompt), [], prompt);
		}
	});

	test('at most three per prompt, no repeats, capped per chat', () => {
		assert.strictEqual(detectRules('Never push. Never commit. Never deploy. Never publish. Never rebase.').length, 3);
		let rules: IPinnedRule[] = [];
		const origin = (at: number) => ({ at, source: 'detected' as const, id: (index: number) => `r${at}-${index}` });
		({ rules } = addRules(rules, ['Never push', 'never push.', 'Never commit'], origin(1)));
		assert.deepStrictEqual(rules.map(entry => entry.text), ['Never push', 'Never commit']);
		const again = addRules(rules, ['NEVER PUSH'], origin(2));
		assert.strictEqual(again.added.length, 0, 'same rule, different case');
		for (let i = 0; i < 20; i++) {
			({ rules } = addRules(rules, [`Never touch file${i}.ts`], origin(10 + i)));
		}
		assert.strictEqual(rules.length, MAX_PINNED_RULES);
		assert.strictEqual(rules.at(-1)?.text, 'Never touch file19.ts', 'the oldest go first');
	});

	test('the note carries the rules as written and its key follows the set', () => {
		assert.strictEqual(pinnedRulesNote([]), undefined);
		const note = pinnedRulesNote([rule('Never push'), rule('Always use pnpm')]);
		assert.ok(note?.includes('1. Never push\n2. Always use pnpm'));
		assert.ok(note?.includes('compacted'));
		assert.notStrictEqual(pinnedRulesKey([rule('Never push')]), pinnedRulesKey([rule('Never push'), rule('Always use pnpm')]));
		assert.strictEqual(pinnedRulesKey([rule('Never push')]), pinnedRulesKey([rule('Never push', 'other id')]));
	});

	test('reads what of a rule can be checked', () => {
		assert.deepStrictEqual(ruleCheck('Don\'t touch the migrations folder').paths, ['migrations/']);
		assert.deepStrictEqual(ruleCheck('Do not edit `package-lock.json` or src/legacy/').paths, ['package-lock.json', 'src/legacy/']);
		assert.ok(ruleCheck('never modify the lockfile').paths.includes('pnpm-lock.yaml'));
		assert.deepStrictEqual(ruleCheck('Only edit files in src/cart/').onlyPaths, ['src/cart/']);
		assert.deepStrictEqual(ruleCheck('Never push').commands.map(command => command.label), ['git push']);
		assert.deepStrictEqual(ruleCheck('Always use pnpm, never npm').commands.map(command => command.label).sort(), ['bun', 'npm', 'yarn']);
		const style = ruleCheck('Always answer in short sentences');
		assert.deepStrictEqual([style.paths.length, style.onlyPaths.length, style.commands.length], [0, 0, 0], 'a style rule has nothing to check');
	});

	test('paths cover files, folders and globs', () => {
		assert.ok(pathCovers('migrations/', '/repo/db/migrations/001_init.sql'));
		assert.ok(!pathCovers('migrations/', '/repo/db/migrations.ts'));
		assert.ok(pathCovers('package-lock.json', '/repo/package-lock.json'));
		assert.ok(!pathCovers('lock.json', '/repo/package-lock.json'), 'a name matches whole path parts');
		assert.ok(pathCovers('.env.*', '/repo/.env.local'));
		assert.ok(pathCovers('src/legacy', '/repo/src/legacy/a.ts'));
		assert.ok(pathCovers('*.snap', 'test/__snapshots__/a.snap'));
	});

	test('flags the edit or command that broke a rule, with its call', () => {
		const rules = [rule('Don\'t touch the migrations folder', 'r1'), rule('Never push', 'r2'), rule('Always use pnpm, never npm', 'r3'), rule('Always answer in short sentences', 'r4')];
		const found = checkRules(rules, turnEvidence([
			edit('/repo/src/cart.ts'),
			edit('/repo/db/migrations/002_add.sql', 'e2'),
			run('npm install left-pad && npm test', 'c1'),
			run('git add -A && git commit -m x && git push', 'c2'),
			run('pnpm test'),
		]));
		assert.deepStrictEqual(found.map(violation => [violation.ruleId, violation.callId]), [['r1', 'e2'], ['r2', 'c2'], ['r3', 'c1'], ['r3', 'c1']]);
		assert.strictEqual(found[0].evidence, 'Edited /repo/db/migrations/002_add.sql');
		assert.strictEqual(found[1].evidence, 'Ran git push');
	});

	test('only-edit rules flag everything else; clean turns flag nothing', () => {
		assert.deepStrictEqual(broken([rule('Only edit files in src/cart/')], edit('/repo/src/cart/total.ts'), edit('/repo/src/user.ts')), ['Edited /repo/src/user.ts']);
		assert.deepStrictEqual(broken([rule('Never push'), rule('Do not edit `package-lock.json`')], edit('/repo/package.json'), run('git push --dry-run origin main 2>/dev/null; echo "git push"')).length, 1);
		assert.deepStrictEqual(broken([rule('Never force push')], run('git push origin main')), []);
		assert.deepStrictEqual(broken([rule('Never force push')], run('git push -f origin main')), ['Ran git push -f origin main']);
		assert.deepStrictEqual(broken([rule('Never use sudo')], run('sudo rm x')), ['Ran sudo rm x']);
	});
});
