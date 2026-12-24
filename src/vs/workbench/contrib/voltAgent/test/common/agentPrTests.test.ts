/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { prFileGroup } from '../../common/agentPrSummary.js';
import {
	buildCheckWhyPrompt,
	buildPrTestMapPrompt,
	buildRunTestsCommandLine,
	buildRunTestsPrompt,
	buildVerifyPrompt,
	classifyPrVerification,
	detectPrTestCommands,
	extractJsonObject,
	IPrRepoRoot,
	IPrTestsMeta,
	parsePrTestMap,
	prCheckStats,
	prHeadRef,
	prTestStem,
	prUntestedCode,
	sortPrChecks,
} from '../../common/agentPrTests.js';

suite('agentPrTests', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const meta: IPrTestsMeta = { repo: 'acme/app', number: 42, title: 'Cache sessions', base: 'main', head: 'cache', headSha: 'abcdef1234567890' };
	const root = (names: string[], contents: Record<string, string> = {}): IPrRepoRoot => ({ names: new Set(names), contents });

	test('sorts checks failing, running, passed, skipped; required first', () => {
		const sorted = sortPrChecks([
			{ name: 'lint', state: 'success' },
			{ name: 'docs', state: 'skipped' },
			{ name: 'unit', state: 'failure' },
			{ name: 'build', state: 'pending' },
			{ name: 'e2e', state: 'failure', required: true },
		]);
		assert.deepStrictEqual(sorted.map(check => check.name), ['e2e', 'unit', 'build', 'lint', 'docs']);
		assert.deepStrictEqual(prCheckStats(sorted), { failing: 2, running: 1, passed: 1, skipped: 1 });
	});

	test('test stems match tests to the code they cover, in any language', () => {
		for (const [path, stem] of [
			['src/auth/Session.tsx', 'session'],
			['src/auth/Session.test.tsx', 'session'],
			['tests/test_session.py', 'session'],
			['pkg/session_test.go', 'session'],
			['AppTests/SessionTests.swift', 'session'],
			['src/test/java/SessionIT.java', 'session'],
			['spec/session_spec.rb', 'session'],
			['src/user-profile.spec.ts', 'userprofile'],
			['src/Latest.ts', 'latest'],
		]) {
			assert.strictEqual(prTestStem(path), stem, path);
		}
	});

	test('finds code changed without a matching test change', () => {
		const files = [
			{ path: 'src/session.ts', additions: 10, deletions: 2 },
			{ path: 'src/session.test.ts', additions: 20, deletions: 0 },
			{ path: 'src/cache.ts', additions: 5, deletions: 1 },
			{ path: 'src/old.ts', additions: 0, deletions: 30, status: 'deleted' },
			{ path: 'README.md', additions: 1, deletions: 0 },
		];
		assert.deepStrictEqual(prUntestedCode(files, prFileGroup).map(file => file.path), ['src/cache.ts']);
	});

	test('extracts JSON from fences and surrounding prose', () => {
		assert.deepStrictEqual(extractJsonObject('Here:\n```json\n{"a":1}\n```\nDone'), { a: 1 });
		assert.deepStrictEqual(extractJsonObject('Sure! {"a":{"b":2}} hope that helps'), { a: { b: 2 } });
		assert.strictEqual(extractJsonObject('no json'), undefined);
		assert.strictEqual(extractJsonObject('[1,2]'), undefined);
	});

	test('parses a Testing Map strictly', () => {
		const paths = ['src/session.ts', 'src/session.test.ts', 'e2e/login.spec.ts'];
		const map = parsePrTestMap('```json\n' + JSON.stringify({
			suites: [
				{ name: 'Session unit', kind: 'Unit', files: ['session.test.ts', './src/session.test.ts'], verifies: 'expiry\n and renewal', run: 'npm test -- session' },
				{ name: 'Login', kind: 'browser', files: ['e2e/login.spec.ts'], verifies: 'sign in' },
				{ kind: 'unit', files: [] },
				'junk',
			],
			howToRun: 'npm test',
			gaps: [{ path: 'src/session.ts', risk: 'renewal race', suggestion: 'concurrent renew test' }, { path: 'x.ts' }],
		}) + '\n```', paths);
		assert.deepStrictEqual(map, {
			suites: [
				{ name: 'Session unit', kind: 'unit', files: ['src/session.test.ts'], verifies: 'expiry and renewal', run: 'npm test -- session' },
				{ name: 'Login', kind: 'other', files: ['e2e/login.spec.ts'], verifies: 'sign in' },
			],
			howToRun: ['npm test'],
			gaps: [{ path: 'src/session.ts', risk: 'renewal race', suggestion: 'concurrent renew test' }],
		});
		assert.strictEqual(parsePrTestMap('I could not map the tests.', paths), undefined);
		assert.strictEqual(parsePrTestMap('{"title":"x"}', paths), undefined);
	});

	test('the Testing Map prompt lists files and puts test diffs first', () => {
		const prompt = buildPrTestMapPrompt(meta, [
			{ path: 'src/a.ts', additions: 1, deletions: 0, group: 'code', patch: 'CODE_PATCH' },
			{ path: 'src/a.test.ts', additions: 2, deletions: 0, group: 'tests', patch: 'TEST_PATCH' },
		], ['npm test']);
		assert.ok(prompt.includes('[code] src/a.ts (+1 −0)'));
		assert.ok(prompt.includes('- npm test'));
		assert.ok(prompt.indexOf('TEST_PATCH') < prompt.indexOf('CODE_PATCH'));
		assert.ok(prompt.includes('"suites"'));
	});

	test('detects test commands from root files', () => {
		const node = detectPrTestCommands(root(['package.json', 'pnpm-lock.yaml'], { 'package.json': JSON.stringify({ scripts: { test: 'vitest', 'test:e2e': 'playwright test', build: 'tsc' } }) }), []);
		assert.deepStrictEqual(node.map(command => [command.command, command.setup]), [['pnpm test', 'pnpm install --frozen-lockfile'], ['pnpm run test:e2e', 'pnpm install --frozen-lockfile']]);

		assert.deepStrictEqual(detectPrTestCommands(root(['package.json'], { 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }), []), []);

		const go = detectPrTestCommands(root(['go.mod']), ['pkg/cache/cache.go', 'pkg/cache/cache_test.go', 'main.go']);
		assert.deepStrictEqual(go.map(command => command.command), ['go test ./pkg/cache .']);

		const py = detectPrTestCommands(root(['pyproject.toml']), ['app/tests/test_api.py', 'app/api.py']);
		assert.deepStrictEqual(py.map(command => command.command), ['python -m pytest app/tests/test_api.py']);

		const many = detectPrTestCommands(root(['Cargo.toml', 'Gemfile', '.rspec', 'gradlew', 'App.sln', 'Package.swift', 'mix.exs', 'composer.json', 'pubspec.yaml'], {
			'composer.json': '{}',
			'pubspec.yaml': 'name: app\nflutter:\n  uses-material-design: true\n',
		}), []);
		assert.deepStrictEqual(many.map(command => command.command), ['cargo test', 'bundle exec rspec', './gradlew test', 'dotnet test', 'swift test', 'mix test', 'vendor/bin/phpunit', 'flutter test']);

		assert.deepStrictEqual(detectPrTestCommands(root(['Makefile'], { Makefile: 'build:\n\tgo build\ntest:\n\tgo test\n' }), []).map(command => command.command), ['make test']);
		// Without a clone, the changed tests' languages guess.
		assert.deepStrictEqual(detectPrTestCommands(undefined, ['lib/x_test.go', 'tests/test_y.py']).map(command => command.label), ['pytest', 'go test']);
	});

	test('classifies how to verify a change', () => {
		assert.deepStrictEqual(classifyPrVerification(['src/components/Button.tsx', 'src/styles/app.css']), ['ui']);
		assert.deepStrictEqual(classifyPrVerification(['cmd/tool/main.go']), ['cli']);
		assert.deepStrictEqual(classifyPrVerification(['db/migrations/001_users.sql', 'db/schema.sql', 'src/pages/users.tsx']), ['data', 'ui']);
		assert.deepStrictEqual(classifyPrVerification(['src/util/math.ts']), []);
	});

	test('prompts and the terminal command use a worktree of the head', () => {
		assert.strictEqual(prHeadRef(meta), 'pull/42/head');
		assert.strictEqual(prHeadRef({ ...meta, provider: 'gitlab' }), 'merge-requests/42/head');
		assert.strictEqual(prHeadRef({ ...meta, provider: 'bitbucket' }), 'cache');

		const commands = [{ label: 'npm test', command: 'npm test', setup: 'npm ci' }];
		const prompt = buildRunTestsPrompt(meta, commands, ['src/a.test.ts']);
		assert.ok(prompt.includes('git fetch origin pull/42/head'));
		assert.ok(prompt.includes('git worktree add --detach'));
		assert.ok(prompt.includes('`npm test` (after `npm ci`)'));
		assert.ok(prompt.includes('- src/a.test.ts'));

		const line = buildRunTestsCommandLine(meta, commands);
		assert.ok(line.startsWith('WT="$(mktemp -d)/pr-42" && git fetch origin pull/42/head && git worktree add --detach "$WT" FETCH_HEAD && cd "$WT" && npm ci && { npm test ; }'));

		assert.ok(buildCheckWhyPrompt(meta, { name: 'unit', workflow: 'CI', state: 'failure', url: 'https://x/run/1' }).includes('"CI / unit" failed'));
		assert.ok(buildVerifyPrompt(meta, 'ui', ['src/a.tsx']).includes('phone size'));
		assert.ok(buildVerifyPrompt(meta, 'cli', ['bin/x']).includes('tmux'));
		assert.ok(buildVerifyPrompt(meta, 'data', ['a.sql']).includes('malformed'));
	});
});
