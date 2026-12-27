/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { inFolder, parseJsonEntries, parseJustRecipes, parseMakeTargets, parsePackageScripts, parseRakeTasks, parseTaskfileTasks, parseTomlTableKeys, shellWord } from '../../browser/home/agentProjectScripts.js';

suite('Agent project scripts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('package.json scripts: string commands only; none for a broken or script-less file', () => {
		assert.deepStrictEqual(parsePackageScripts('{"scripts":{"dev":"vite","bad":3,"test:unit":"vitest"}}'), [
			{ name: 'dev', command: 'vite' },
			{ name: 'test:unit', command: 'vitest' },
		]);
		assert.strictEqual(parsePackageScripts('{"name":"x"}'), undefined);
		assert.strictEqual(parsePackageScripts('{"scripts":{}}'), undefined);
		assert.strictEqual(parsePackageScripts('not json'), undefined);
	});

	test('Makefile targets: rule names in order, not variables, special or pattern rules, or recipes', () => {
		const makefile = [
			'.PHONY: start stop',
			'CC := clang',
			'VERSION = 1.0',
			'export PATH := /bin',
			'start: build',
			'\t./run.sh',
			'stop:',
			'\tkill $(PID)',
			'build test: deps',
			'%.o: %.c',
			'$(OUT): src',
			'start: again',
		].join('\n');
		assert.deepStrictEqual(parseMakeTargets(makefile), ['start', 'stop', 'build', 'test']);
	});

	test('deno.json tasks, with comments, string or object form', () => {
		assert.deepStrictEqual(parseJsonEntries('{\n// dev server\n"tasks": {"dev": "deno run -A main.ts", "check": {"command": "deno check"}, "n": 1}}', 'tasks'), [
			{ name: 'dev', command: 'deno run -A main.ts' },
			{ name: 'check', command: 'deno check' },
		]);
	});

	test('justfile recipes: names with arguments, not settings, aliases or assignments', () => {
		const justfile = ['set shell := ["bash", "-c"]', 'alias b := build', 'version := "1"', 'build:', '    cargo build', 'test filter="":', '    cargo test {{filter}}', '@lint:', '    cargo clippy'].join('\n');
		assert.deepStrictEqual(parseJustRecipes(justfile), ['build', 'test', 'lint']);
	});

	test('Taskfile tasks: the keys one level under tasks', () => {
		const taskfile = ['version: "3"', 'tasks:', '  dev:', '    cmds:', '      - go run .', '  "build:web":', '    deps: [dev]', 'vars:', '  X: 1'].join('\n');
		assert.deepStrictEqual(parseTaskfileTasks(taskfile), ['dev', 'build:web']);
	});

	test('Rakefile tasks and pyproject tables', () => {
		assert.deepStrictEqual(parseRakeTasks('task :test do\nend\ntask default: :test\ntask "db:seed" do\nend'), ['test', 'default', 'db:seed']);
		const pyproject = ['[project]', 'name = "app"', '[project.scripts]', 'serve = "app.cli:serve"', '"app-cli" = "app.cli:main"', '[tool.poe.tasks]', 'lint = "ruff check ."'].join('\n');
		assert.deepStrictEqual(parseTomlTableKeys(pyproject, 'project.scripts'), ['serve', 'app-cli']);
		assert.deepStrictEqual(parseTomlTableKeys(pyproject, 'tool.poe.tasks'), ['lint']);
		assert.deepStrictEqual(parseTomlTableKeys(pyproject, 'tool.pdm.scripts'), []);
	});

	test('a script name or folder is quoted only when the shell needs it; a folder runs in a subshell', () => {
		assert.strictEqual(shellWord('test:unit'), 'test:unit');
		assert.strictEqual(shellWord('apps/web'), 'apps/web');
		assert.strictEqual(shellWord('my script'), `'my script'`);
		assert.strictEqual(shellWord(`it's`), `'it'\\''s'`);
		assert.strictEqual(inFolder('', 'npm run dev'), 'npm run dev');
		assert.strictEqual(inFolder('apps/web', 'npm run dev'), '(cd apps/web && npm run dev)');
	});
});
