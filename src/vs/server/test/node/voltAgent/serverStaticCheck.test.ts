/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { checkStaticFiles, parseStaticCheck, STATIC_CHECK_MAX_FILES, staticFileTag } from '../../../node/voltAgent/serverStaticCheck.js';

suite('Volt agent server: which kept static files changed', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-static-check-'));
	});

	teardown(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	const resolve = (path: string) => path.includes('..') ? undefined : [join(dir, path)];
	const tagOf = async (name: string) => staticFileTag(await fs.stat(join(dir, name)));

	test('a file is named by its size and when it was written', () => {
		assert.strictEqual(staticFileTag({ size: 36, mtimeMs: 1296.7 }), 'W/"10-100"');
		assert.notStrictEqual(staticFileTag({ size: 36, mtimeMs: 1296 }), staticFileTag({ size: 37, mtimeMs: 1296 }));
		assert.notStrictEqual(staticFileTag({ size: 36, mtimeMs: 1296 }), staticFileTag({ size: 36, mtimeMs: 1297 }));
	});

	test('only files whose kept copy is not the one on disk are named', async () => {
		await fs.writeFile(join(dir, 'same.js'), 'console.log(1)');
		await fs.writeFile(join(dir, 'changed.js'), 'console.log(2)');
		const kept: [string, string][] = [['same.js', await tagOf('same.js')], ['changed.js', await tagOf('changed.js')], ['deleted.js', 'W/"1-1"']];
		// Rebuilt: other content, so another size.
		await fs.writeFile(join(dir, 'changed.js'), 'console.log("rebuilt")');

		assert.deepStrictEqual(await checkStaticFiles(kept, resolve), { changed: ['changed.js'], gone: ['deleted.js'] });
	});

	test('a path that is not a static file\'s, or a folder, is gone', async () => {
		await fs.mkdir(join(dir, 'folder'));
		assert.deepStrictEqual(await checkStaticFiles([['../outside.js', 'x'], ['folder', 'x']], resolve), { changed: [], gone: ['../outside.js', 'folder'] });
	});

	test('a packaged app\'s file is found where it is kept (the archive\'s copy)', async () => {
		await fs.writeFile(join(dir, 'in-archive.js'), 'x');
		const tag = await tagOf('in-archive.js');
		const both = (path: string) => [join(dir, 'missing', path), join(dir, path)];
		assert.deepStrictEqual(await checkStaticFiles([['in-archive.js', tag]], both), { changed: [], gone: [] });
	});

	test('thousands of files are answered in one go', async () => {
		await fs.writeFile(join(dir, 'a.js'), 'a');
		const tag = await tagOf('a.js');
		const kept: [string, string][] = Array.from({ length: 5000 }, () => ['a.js', tag]);
		assert.deepStrictEqual(await checkStaticFiles(kept, resolve), { changed: [], gone: [] });
	});

	test('a request is a list of [path, tag] pairs, and nothing else', () => {
		assert.deepStrictEqual(parseStaticCheck(JSON.stringify({ segment: 'oss-dev', files: [['out/a.js', 'W/"1-1"'], ['out/b.css', '']] })), [['out/a.js', 'W/"1-1"'], ['out/b.css', '']]);
		// Entries that are not pairs of strings are left out; the rest is still answered.
		assert.deepStrictEqual(parseStaticCheck(JSON.stringify({ files: [['out/a.js', 'x'], ['only-one'], [1, 2], 'text', null] })), [['out/a.js', 'x']]);
		assert.strictEqual(parseStaticCheck('not json'), undefined);
		assert.strictEqual(parseStaticCheck(JSON.stringify({ files: 'no' })), undefined);
		assert.strictEqual(parseStaticCheck(JSON.stringify(null)), undefined);
		assert.strictEqual(parseStaticCheck(JSON.stringify({ files: Array.from({ length: STATIC_CHECK_MAX_FILES + 1 }, () => ['a', 'b']) })), undefined);
	});
});
