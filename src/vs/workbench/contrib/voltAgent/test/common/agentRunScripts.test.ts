/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildRunScriptPrompt, cleanRunFolder, customRunScript, isWebScript, parseRunScriptAnswer, searchRunEntries } from '../../common/agentRunScripts.js';

suite('agentRunScripts', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('search puts names before commands and the project before its packages', () => {
		const entries = [
			{ label: 'lint', detail: 'eslint dev', source: 'package.json' },
			{ label: 'dev', detail: 'vite', source: 'apps/web/package.json' },
			{ label: 'watch-dev', detail: 'gulp', source: 'package.json' },
			{ label: 'dev', detail: 'next', source: 'package.json' },
			{ label: 'build', detail: 'tsc', source: 'package.json' },
		];
		assert.deepStrictEqual(searchRunEntries(entries, ' Dev', 10).map(entry => `${entry.source}:${entry.label}`), ['package.json:dev', 'apps/web/package.json:dev', 'package.json:watch-dev', 'package.json:lint']);
		assert.deepStrictEqual(searchRunEntries(entries, 'web dev', 10).map(entry => entry.detail), ['vite']);
		assert.strictEqual(searchRunEntries(entries, 'dev', 2).length, 2);
		// A folder alone counts only when no name or command matches.
		const nested = [{ label: 'test', detail: 'jest', source: 'devenv/package.json' }, { label: 'dev', detail: 'vite', source: 'package.json' }];
		assert.deepStrictEqual(searchRunEntries(nested, 'dev', 10).map(entry => entry.label), ['dev']);
		assert.deepStrictEqual(searchRunEntries(nested, 'devenv', 10).map(entry => entry.label), ['test']);
	});

	test('reads the answer around prose and fences, and rejects what is not one', () => {
		assert.deepStrictEqual(parseRunScriptAnswer('```json\n{"name":"Docs","command":"npm run dev\\n","folder":"./apps/docs/"}\n```'), { name: 'Docs', command: 'npm run dev', folder: 'apps/docs' });
		assert.deepStrictEqual(parseRunScriptAnswer('{"error":"No docs here."}'), { error: 'No docs here.' });
		assert.strictEqual(parseRunScriptAnswer('npm run dev'), undefined);
		assert.strictEqual(parseRunScriptAnswer('{"name":"x"}'), undefined);
	});

	test('the prompt lists shallow scripts first and stays bounded', () => {
		const deep = Array.from({ length: 2000 }, (_, i) => ({ name: `s${i}`, folder: 'a/b', command: `npm run s${i}`, detail: 'x' }));
		const prompt = buildRunScriptPrompt({ request: 'start it', project: 'volt', system: 'macOS', scripts: [...deep, { name: 'start', folder: '', command: 'npm start', detail: 'node .' }] });
		assert.ok(prompt.includes('[.] npm start  # node .\n[a/b] npm run s0'));
		assert.ok(prompt.length < 15_000);
	});

	test('a custom execution runs in its folder, and a server opens the browser', () => {
		assert.deepStrictEqual(customRunScript({ id: '1', name: 'Docs', command: 'npm run dev', folder: 'apps/docs' }), { id: 'custom:1', label: 'Docs', description: 'apps/docs', stack: 'shell', devices: ['browser'], command: 'npm run dev', cwd: 'apps/docs' });
		assert.strictEqual(isWebScript('build', 'tsc'), false);
		assert.strictEqual(cleanRunFolder('.'), '');
		assert.strictEqual(cleanRunFolder('/'), '/');
	});
});
