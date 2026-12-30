/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildVoltLink, buildVoltOpenUrl, parseVoltLink, parseVoltOpenUrl, VoltLink } from '../../common/voltLinks.js';

suite('voltLinks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every kind survives a round trip, as a link and through the open page', () => {
		const links: VoltLink[] = [
			{ kind: 'session', id: 'agent-1', turn: 't/2', env: 'mac 1' },
			{ kind: 'file', path: 'src/a b/#1.ts', project: 'p1', chat: 'c1', line: 12, endLine: 20, env: 'e' },
			{ kind: 'file', path: 'README.md', line: 3 },
			{ kind: 'artifact', id: 'a1', version: 4 },
			{ kind: 'ticket', tracker: 'github', key: 'LeulAria/volt#25' },
			{ kind: 'pr', owner: 'LeulAria', repo: 'volt', number: 25 },
			{ kind: 'project', id: 'p' },
			{ kind: 'note', id: 'n1' },
			{ kind: 'automation', id: 'auto 1', env: 'e' },
			{ kind: 'memory', name: 'release/steps' },
			{ kind: 'skill', name: 'volt-docs-sync' },
			{ kind: 'inbox', env: 'e' },
		];
		assert.deepStrictEqual(links.map(link => parseVoltLink(buildVoltLink(link))), links);
		assert.deepStrictEqual(links.map(link => parseVoltOpenUrl(buildVoltOpenUrl(link, 'volt-beta'))), links);
	});

	test('older forms', () => {
		assert.deepStrictEqual(parseVoltLink('volt://chat/abc'), { kind: 'session', id: 'abc' });
		assert.deepStrictEqual(parseVoltLink('volt://file/src/a.ts#L12-20'), { kind: 'file', path: 'src/a.ts', line: 12, endLine: 20 });
		assert.deepStrictEqual(parseVoltLink('volt://ticket/github/o/r%2312'), { kind: 'ticket', tracker: 'github', key: 'o/r#12' });
	});

	test('refuses what is not a place in Volt', () => {
		for (const href of [
			'', 'https://getvolt.dev', 'file:///etc/passwd', 'volt://', 'volt://run/rm', 'volt://command/x', 'volt://pair?token=x',
			'volt://session', 'volt://session/', 'volt://session/a/b', 'volt://session/%E0%A4%A', 'volt://session/a%0Ab',
			'volt://file/', 'volt://file//etc/passwd', 'volt://file/%2Fetc%2Fpasswd', 'volt://file/../x', 'volt://file/a/../../x',
			'volt://file/a/%2e%2e/x', 'volt://file/a/%252e%252e/x', 'volt://file/..%5Cx', 'volt://file/C:/Windows', 'volt://file/~/x', 'volt://file/a//b',
			'volt://pr/o/r', 'volt://pr/o/r/x', 'volt://pr/o/r/0', 'volt://ticket/github', 'volt://inbox/x', `volt://session/${'a'.repeat(5000)}`,
		]) {
			assert.strictEqual(parseVoltLink(href), undefined, href);
		}
	});

	test('drops everything it does not know, tokens included', () => {
		assert.deepStrictEqual(parseVoltLink('volt://session/a?token=s&approve=1&prompt=hi&turn=2'), { kind: 'session', id: 'a', turn: '2' });
	});

	test('the open page keeps the target after the #', () => {
		const url = buildVoltOpenUrl({ kind: 'file', path: 'secret/plan.md' });
		assert.strictEqual(url.split('#')[0], 'https://getvolt.dev/open');
		assert.strictEqual(parseVoltOpenUrl('https://getvolt.dev/open#%E0%A4%A'), undefined);
	});
});
