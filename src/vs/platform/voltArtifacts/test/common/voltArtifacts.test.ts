/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ARTIFACT_BATCH_LIMIT, artifactKind, artifactPathsIn, describeChange, formatArtifactSize, isArtifactFile, selectArtifacts } from '../../common/voltArtifacts.js';

suite('Volt artifacts: rules', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const project = '/p';
	const inProject = (...paths: string[]) => paths.map(path => ({ path: `${project}/${path}`, relativePath: path }));
	const picked = (paths: readonly { readonly path: string }[], said = '', printed = '') => selectArtifacts(paths, { said, printed }).map(file => file.path.replace(`${project}/`, ''));

	test('documents, sheets, slides and media are artifacts; code and tool files are not', () => {
		assert.deepStrictEqual(
			['a.pdf', 'b.DOCX', 'c.xlsx', 'd.pptx', 'e.png', 'f.mp4', 'g.wav', 'h.md', 'i.ics'].map(artifactKind),
			['document', 'document', 'spreadsheet', 'presentation', 'image', 'video', 'audio', 'document', 'other']);
		assert.deepStrictEqual(
			['a.ts', 'a.json', 'a.html', 'requirements.txt', 'requirements-dev.txt', 'CMakeLists.txt', 'LICENSE.md', '.hidden.md', '~$open.docx', 'server.key', 'Makefile'].filter(isArtifactFile),
			[]);
		assert.deepStrictEqual(['Requirements.md', 'README.md', '/x/requirements.docx', 'security.md'].filter(isArtifactFile).length, 4);
	});

	test('a file nothing speaks against is the agent\'s', () => {
		assert.deepStrictEqual(picked(inProject('report.pdf', 'docs/plan.md', 'src/a.ts')), ['report.pdf', 'docs/plan.md']);
	});

	test('build output counts only when the agent names it', () => {
		const files = inProject('dist/logo.png', 'out/report.pdf');
		assert.deepStrictEqual(picked(files, '', 'dist/logo.png 4 kB'), []);
		assert.deepStrictEqual(picked(files, 'python make.py --out out/report.pdf'), ['out/report.pdf']);
	});

	test('files git brought in are not the agent\'s, unless it names them', () => {
		const files = inProject('docs/a.md', 'docs/b.md');
		assert.deepStrictEqual(picked(files, 'git pull --rebase'), []);
		assert.deepStrictEqual(picked(files, 'git -C . checkout main && cat > docs/a.md'), ['docs/a.md']);
		assert.deepStrictEqual(picked(files, 'git add docs && git commit -m x').length, 2);
	});

	test('a batch of frames is not listed, a named one is', () => {
		const frames = inProject(...Array.from({ length: ARTIFACT_BATCH_LIMIT + 1 }, (_, index) => `frames/f${index}.png`));
		assert.deepStrictEqual(picked([...frames, ...inProject('final.mp4')], 'open frames/f3.png'), ['frames/f3.png', 'final.mp4']);
	});

	test('a file outside the project counts only when named', () => {
		const file = [{ path: '/Users/me/Desktop/Deck.pptx' }];
		assert.deepStrictEqual(selectArtifacts(file, { said: '', printed: '/Users/me/Desktop/Deck.pptx' }), []);
		assert.strictEqual(selectArtifacts(file, { said: 'Saved to ~/Desktop/Deck.pptx', printed: '' }).length, 1);
	});

	test('paths are read from commands and replies', () => {
		const text = [
			'python3 make.py -o /tmp/out/report.pdf --title "x"',
			'Saved to `~/Desktop/Q3 Deck.pptx`.',
			'cp a.png "/Users/me/My Files/chart.png"; see [the doc](/Users/me/doc.md)',
			'open /Users/me/With\\ Space/a.mp4 and /etc/hosts and https://example.com/file.pdf',
			'rm /tmp/*.png docs/relative.md',
		].join('\n');
		assert.deepStrictEqual(artifactPathsIn(text, '/Users/me').sort(), [
			'/Users/me/Desktop/Q3 Deck.pptx', '/Users/me/My Files/chart.png', '/Users/me/With Space/a.mp4', '/Users/me/doc.md', '/tmp/out/report.pdf',
		]);
	});

	test('a request becomes a one-line description', () => {
		assert.strictEqual(describeChange('make the intro shorter'), 'Make the intro shorter');
		assert.strictEqual(describeChange('\n## Update\nmore'), 'Update');
		assert.strictEqual(describeChange('<system-reminder>x\ny</system-reminder>\nadd   a   price table'), 'Add a price table');
		assert.strictEqual(describeChange('[Volt] Your previous run stopped part way.\nadd a chart'), 'Add a chart');
		assert.strictEqual(describeChange('---\n'), undefined);
		const long = describeChange('please rewrite the whole executive summary so that it reads well for a board that has five minutes and no context at all')!;
		assert.ok(long.length <= 90 && long.endsWith('...') && !long.includes(' ...'));
	});

	test('sizes', () => {
		assert.deepStrictEqual([12, 1024, 1536, 1_258_291, 250 * 1024 * 1024].map(formatArtifactSize), ['12 B', '1 KB', '1.5 KB', '1.2 MB', '250 MB']);
	});
});
