/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { commandSideEffects, destructiveReason, isOutsideProject, turnSideEffects } from '../../../common/audit/sideEffects.js';
import { turnEvidence } from '../../../common/audit/turnEvidence.js';

const context = { root: '/work/app', home: '/Users/me' };
const effects = (command: string) => commandSideEffects(command, context).map(effect => `${effect.severity}:${effect.kind}`);

suite('Volt side-effects ledger', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('knows what lies outside the project', () => {
		assert.strictEqual(isOutsideProject('src/a.ts', context), false);
		assert.strictEqual(isOutsideProject('/work/app/dist', context), false);
		assert.strictEqual(isOutsideProject('/work/other', context), true);
		assert.strictEqual(isOutsideProject('../other', context), true);
		assert.strictEqual(isOutsideProject('~/Documents', context), true);
		assert.strictEqual(isOutsideProject('$HOME/.config', context), true);
		assert.strictEqual(isOutsideProject('/tmp/scratch', context), false, 'temp folders are scratch space');
		assert.strictEqual(isOutsideProject('$SOMEWHERE/x', context), true, 'an unknown variable counts as outside');
		assert.strictEqual(isOutsideProject('/work/app/../other', context), true);
	});

	test('ordinary work has no side effects', () => {
		for (const command of ['npm test', 'git status', 'git add -A && git commit -m "fix"', 'ls -la', 'rm dist/old.js', 'cat a > out.txt', 'curl https://example.com/data.json', 'curl -X POST http://localhost:3000/api', 'npm install', 'git stash list', 'git restore --staged a.ts', 'echo "git push --force"']) {
			assert.deepStrictEqual(effects(command), [], command);
		}
	});

	test('deletes: outside the project is destructive, a folder inside it is local', () => {
		assert.deepStrictEqual(effects('rm -rf ~/Library/Caches/app'), ['destructive:delete']);
		assert.deepStrictEqual(effects('rm /work/other/file'), ['destructive:delete']);
		assert.deepStrictEqual(effects('rm -rf node_modules'), ['local:delete']);
		assert.deepStrictEqual(effects('cd .. && rm -rf build'), ['destructive:delete'], 'the cd moved it outside');
		assert.deepStrictEqual(effects('rm -rf /tmp/x'), [], 'temp');
		assert.deepStrictEqual(effects('find ~/Downloads -name "*.log" -delete'), ['destructive:delete']);
	});

	test('git: what cannot be undone locally, and what reaches the remote', () => {
		assert.deepStrictEqual(effects('git push origin main'), ['outward:git-remote']);
		assert.deepStrictEqual(effects('git push --force-with-lease'), ['destructive:git-remote']);
		assert.deepStrictEqual(effects('git push origin +main'), ['destructive:git-remote']);
		assert.deepStrictEqual(effects('git push origin --delete old'), ['destructive:git-remote']);
		assert.deepStrictEqual(effects('git reset --hard HEAD~1'), ['destructive:git-local']);
		assert.deepStrictEqual(effects('git clean -fd'), ['destructive:git-local']);
		assert.deepStrictEqual(effects('git checkout -- .'), ['destructive:git-local']);
		assert.deepStrictEqual(effects('git branch -D feature'), ['destructive:git-local']);
		assert.deepStrictEqual(effects('git stash drop'), ['destructive:git-local']);
		assert.deepStrictEqual(effects('git commit --amend --no-edit'), ['local:git-local']);
		assert.deepStrictEqual(effects('gh pr create --fill'), ['outward:git-remote']);
		assert.deepStrictEqual(effects('gh repo delete me/app --yes'), ['destructive:git-remote']);
		assert.deepStrictEqual(effects('gh pr view 3'), []);
	});

	test('databases, deploys, publishes and requests that write', () => {
		assert.deepStrictEqual(effects('psql $DATABASE_URL -c "DROP TABLE users;"'), ['destructive:database']);
		assert.deepStrictEqual(effects('psql -c "DELETE FROM orders"'), ['destructive:database']);
		assert.deepStrictEqual(effects('psql -c "UPDATE users SET plan = \'pro\' WHERE id = 1"'), ['outward:database']);
		assert.deepStrictEqual(effects('psql -c "select count(*) from users"'), []);
		assert.deepStrictEqual(effects('npx prisma migrate reset --force'), ['destructive:database']);
		assert.deepStrictEqual(effects('npx prisma migrate deploy'), ['outward:database']);
		assert.deepStrictEqual(effects('redis-cli FLUSHALL'), ['destructive:database']);
		assert.deepStrictEqual(effects('vercel --prod'), ['outward:deploy']);
		assert.deepStrictEqual(effects('terraform destroy -auto-approve'), ['destructive:deploy']);
		assert.deepStrictEqual(effects('kubectl delete namespace prod'), ['destructive:deploy']);
		assert.deepStrictEqual(effects('aws s3 rm s3://bucket --recursive'), ['destructive:deploy']);
		assert.deepStrictEqual(effects('npm publish'), ['outward:publish']);
		assert.deepStrictEqual(effects('curl -X DELETE https://api.example.com/volumes/3'), ['destructive:network']);
		assert.deepStrictEqual(effects('curl -d \'{"a":1}\' https://api.example.com/hook'), ['outward:network']);
		assert.deepStrictEqual(effects('sudo launchctl unload x.plist'), ['local:system']);
		assert.deepStrictEqual(effects('pkill -f vite'), ['local:process']);
	});

	test('only destructive effects call for a hard confirm', () => {
		assert.strictEqual(destructiveReason('git push origin main', context), undefined);
		assert.strictEqual(destructiveReason('npm test && rm -rf node_modules', context), undefined);
		assert.ok(destructiveReason('npm test && git push -f', context)?.includes('Force push'));
		assert.ok(destructiveReason('curl -X DELETE https://api.host.io/v1/volumes/db', context));
		assert.ok(destructiveReason('rm -rf ~/projects', context));
	});

	test('a turn ledger lists commands and outward tools, worst first, and marks attempts that failed', () => {
		const evidence = turnEvidence([
			{ kind: 'block', block: { type: 'terminal', status: 'complete', command: 'git push origin main', exitCode: 0, callId: 'c1' } },
			{ kind: 'block', block: { type: 'terminal', status: 'complete', command: 'git push --force', exitCode: 1, callId: 'c2' } },
			{ kind: 'block', block: { type: 'tool', status: 'complete', name: 'mcp__gmail__send_message', callId: 'c3' } },
			{ kind: 'block', block: { type: 'tool', status: 'complete', name: 'mcp__gmail__search_threads', callId: 'c4' } },
			{ kind: 'activity', item: { kind: 'tool', toolName: 'mcp__volt__thread_send', callId: 'c5' } },
			{ kind: 'activity', item: { kind: 'browser', browserTool: 'browser_click', callId: 'c6' } },
			{ kind: 'block', block: { type: 'terminal', status: 'complete', command: 'npm test', exitCode: 0 } },
		]);
		const ledger = turnSideEffects(evidence, context);
		assert.deepStrictEqual(ledger.map(effect => [effect.severity, effect.callId, !!effect.failed]), [
			['destructive', 'c2', true],
			['outward', 'c1', false],
			['outward', 'c3', false],
			['outward', 'c5', false],
		]);
	});
});
