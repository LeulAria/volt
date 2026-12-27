/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { STUDIO_OPS } from '../../../../services/voltRuntime/common/studio/studioOps.js';
import { fileToolBlock, fileTools, FileToolKind } from '../../common/fileTools.js';

suite('Volt file tools', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const kinds: readonly FileToolKind[] = ['sheet', 'slides', 'doc', 'pdf', 'markdown', 'video'];
	const all = (kind: FileToolKind) => fileTools(kind).flatMap(group => group.tools);

	test('every kind of file has tools, each once, that tell the agent how', () => {
		for (const kind of kinds) {
			const tools = all(kind);
			assert.ok(tools.length >= 8, kind);
			assert.strictEqual(new Set(tools.map(tool => tool.id)).size, tools.length, kind);
			assert.strictEqual(new Set(tools.map(tool => tool.label)).size, tools.length, kind);
			assert.deepStrictEqual(tools.filter(tool => !tool.how.trim()), []);
		}
	});

	test('the example steps are steps: a whole one parses', () => {
		const starts = '{"do":';
		for (const tool of (['sheet', 'slides', 'doc', 'pdf'] as const).flatMap(all)) {
			const from = tool.how.indexOf(starts);
			if (from < 0 || tool.how.includes('...}}')) {
				continue;
			}
			// The first balanced object, braces in its strings aside.
			let depth = 0;
			let quoted = false;
			let to = from;
			for (; to < tool.how.length; to++) {
				const char = tool.how[to];
				if (char === '\\') {
					to++;
				} else if (char === '"') {
					quoted = !quoted;
				} else if (!quoted && char === '{') {
					depth++;
				} else if (!quoted && char === '}' && --depth === 0) {
					break;
				}
			}
			const step = JSON.parse(tool.how.slice(from, to + 1));
			assert.ok(step.do && step.args, tool.id);
		}
	});

	test('the video tools name operations the Studio has', () => {
		const named = all('video').flatMap(tool => [...tool.how.matchAll(/\b[a-z]+_[a-z]+\b/g)].map(match => match[0])).filter(name => !name.startsWith('studio_'));
		assert.ok(named.length > 5);
		assert.deepStrictEqual(named.filter(name => !(name in STUDIO_OPS)), []);
	});

	test('a picked tool goes to the agent as a block of its own', () => {
		assert.strictEqual(fileToolBlock('Chart', 'do it'), '<tool_for_this name="Chart">do it</tool_for_this>');
	});
});
