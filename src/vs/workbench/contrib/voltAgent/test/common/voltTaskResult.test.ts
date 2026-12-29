/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildVoltTaskResult, renderVoltTaskResultMarkdown } from '../../common/voltTaskResult.js';

const openUrl = 'https://getvolt.dev/open#session/c';
const LINK = `[Open in Volt](${openUrl})`;

function file(path: string, added = 1, removed = 0) {
	return { path, added, removed };
}

suite('Volt task result', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the summary is the reply\'s first two sentences without markup', () => {
		const summary = (reply: string) => buildVoltTaskResult({ reply }).summary;
		assert.strictEqual(summary('## Done\n\nFixed the **login** redirect in `auth.ts`. It now keeps [the query](https://x.y/z). More follows.'), 'Fixed the login redirect in auth.ts. It now keeps the query.');
		assert.strictEqual(summary('```ts\nconst a = 1;\n```\nAdded a constant.'), 'Added a constant.');
		assert.strictEqual(summary('```ts\nconst a = 1;\n```'), '');
		assert.ok(summary('word '.repeat(300)).length <= 400);
	});

	test('repeated edits add up, only a check\'s last run counts, lists drop repeats', () => {
		const result = buildVoltTaskResult({
			reply: 'Done.',
			changedFiles: [file('a.ts', 3, 1), file('b.ts'), file('a.ts', 2, 2)],
			checks: [{ name: 'lint', passed: false }, { name: 'tests', passed: true }, { name: 'lint', passed: true }],
			artifacts: [{ id: '1', title: 'Old' }, { id: '1', title: 'New' }],
			decisions: ['Kept the API', ' Kept the API ', ''],
			irreversible: ['Pushed to main'],
			cost: { usd: 0.2 },
		});
		assert.deepStrictEqual(result, {
			summary: 'Done.',
			changedFiles: [file('a.ts', 5, 3), file('b.ts')],
			checks: [{ name: 'lint', passed: true }, { name: 'tests', passed: true }],
			proof: [], artifacts: [{ id: '1', title: 'New' }],
			decisions: ['Kept the API'], irreversible: ['Pushed to main'], cost: { usd: 0.2 },
		});
	});

	test('the message: what changed, checks, files, the link last', () => {
		const result = buildVoltTaskResult({
			reply: 'Fixed the redirect.',
			changedFiles: ['src/a.ts', 'src/b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts'].map(path => file(path)),
			checks: [{ name: 'tests', passed: true }, { name: 'npm run lint', passed: false }],
		});
		assert.strictEqual(renderVoltTaskResultMarkdown(result, { maxLength: 4000, openUrl }), [
			'Fixed the redirect.',
			'',
			'Checks: 1 passed, 1 failed (`npm run lint`)',
			'Files changed: 7 (`a.ts`, `b.ts`, `c.ts`, `d.ts`, `e.ts`, 2 more)',
			'',
			LINK,
		].join('\n'));
	});

	test('nothing to say about checks or files leaves their lines out', () => {
		assert.strictEqual(renderVoltTaskResultMarkdown(buildVoltTaskResult({ reply: 'It is on port 3000.' }), { maxLength: 4000, openUrl }), `It is on port 3000.\n\n${LINK}`);
		assert.strictEqual(renderVoltTaskResultMarkdown(buildVoltTaskResult({ reply: '' }), { maxLength: 4000, openUrl }), `Finished.\n\n${LINK}`);
		const passed = buildVoltTaskResult({ reply: 'Ok.', checks: [{ name: 'tests', passed: true }] });
		assert.strictEqual(renderVoltTaskResultMarkdown(passed, { maxLength: 4000, openUrl }), `Ok.\n\nChecks: 1 passed\n\n${LINK}`);
	});

	test('text and names cannot become markup, and the link cannot be closed early', () => {
		const result = buildVoltTaskResult({ reply: 'Renamed my_var to a*b <b.', changedFiles: [file('we`ird.ts')] });
		assert.strictEqual(renderVoltTaskResultMarkdown(result, { maxLength: 4000, openUrl: 'https://x.y/a(b) c' }), 'Renamed my\\_var to a\\*b \\<b.\n\nFiles changed: 1 (`we\'ird.ts`)\n\n[Open in Volt](https://x.y/a%28b%29%20c)');
	});

	test('it fits every limit, keeps the link whole while it can, and cuts no character in half', () => {
		const result = buildVoltTaskResult({
			reply: `${'Rewrote the_parser 🚀 and '.repeat(12)}done.`,
			changedFiles: Array.from({ length: 9 }, (_, i) => file(`some-long-file-name-${i}.ts`)),
			checks: [{ name: 'tests', passed: true }, { name: 'lint', passed: false }],
		});
		for (let maxLength = 0; maxLength <= 700; maxLength++) {
			const text = renderVoltTaskResultMarkdown(result, { maxLength, openUrl });
			assert.ok(text.length <= maxLength, `${text.length} > ${maxLength}`);
			assert.strictEqual(text.endsWith(LINK), maxLength >= LINK.length, `link at ${maxLength}`);
			assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text), `half a character at ${maxLength}`);
			assert.ok(!/\\(?:…|\s|$)/.test(text), `a cut escape at ${maxLength}`);
		}
		const names = renderVoltTaskResultMarkdown(result, { maxLength: 4000, openUrl });
		const tighter = renderVoltTaskResultMarkdown(result, { maxLength: names.length - 1, openUrl });
		assert.ok(tighter.includes('Files changed: 9\n') && tighter.includes('done.'), 'file names go before the summary is cut');
	});
});
