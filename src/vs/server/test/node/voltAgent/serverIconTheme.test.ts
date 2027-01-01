/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { BUILTIN_COLOR_ICON_THEME, contributesIconTheme, DEFAULT_ICON_THEME, findIconThemeExtension, resolveWebIconTheme, WebIconThemeResolver } from '../../../node/voltAgent/serverIconTheme.js';

suite('Volt agent server: the desktop\'s file icons in the browser', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	let own: string;
	let builtIn: string;
	let installed: string;

	async function extension(dir: string, name: string, themes: readonly string[] | undefined): Promise<string> {
		const folder = join(dir, name);
		await fs.mkdir(folder, { recursive: true });
		await fs.writeFile(join(folder, 'package.json'), JSON.stringify({ name, contributes: themes ? { iconThemes: themes.map(id => ({ id, label: id, path: './icons.json' })) } : {} }));
		return folder;
	}

	setup(async () => {
		root = await fs.mkdtemp(join(tmpdir(), 'volt-icon-theme-'));
		own = join(root, 'extensions');
		builtIn = join(root, '.build', 'builtInExtensions');
		installed = join(root, 'home', 'extensions');
		await Promise.all([own, builtIn, installed].map(dir => fs.mkdir(dir, { recursive: true })));
		await extension(own, 'theme-seti', ['vs-seti']);
		await extension(own, 'theme-modern-icons', ['vscode-modern-icons', BUILTIN_COLOR_ICON_THEME]);
		await extension(own, 'git', undefined);
	});

	teardown(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	test('a manifest contributes a theme only by its id', () => {
		assert.strictEqual(contributesIconTheme({ contributes: { iconThemes: [{ id: 'a' }, { id: 'b' }] } }, 'b'), true);
		assert.strictEqual(contributesIconTheme({ contributes: { iconThemes: [{ id: 'a' }] } }, 'b'), false);
		assert.strictEqual(contributesIconTheme({ contributes: { themes: [{ id: 'b' }] } }, 'b'), false);
		assert.strictEqual(contributesIconTheme({ contributes: { iconThemes: 'b' } }, 'b'), false);
		assert.strictEqual(contributesIconTheme(undefined, 'b'), false);
	});

	test('the extension is found in the first folder that has it, the newest version of several', async () => {
		await extension(installed, 'pkief.material-icon-theme-5.9.0', [DEFAULT_ICON_THEME]);
		const newest = await extension(installed, 'pkief.material-icon-theme-5.41.0', [DEFAULT_ICON_THEME]);
		await fs.writeFile(join(installed, 'extensions.json'), '[]');
		await fs.mkdir(join(installed, '.obsolete'));
		await fs.mkdir(join(installed, 'broken'));
		await fs.writeFile(join(installed, 'broken', 'package.json'), '{ not json');

		assert.deepStrictEqual(await findIconThemeExtension(DEFAULT_ICON_THEME, [join(root, 'missing'), builtIn, installed]), { folder: newest, name: 'pkief.material-icon-theme-5.41.0', dir: installed });

		const shipped = await extension(builtIn, 'PKief.material-icon-theme', [DEFAULT_ICON_THEME]);
		assert.strictEqual((await findIconThemeExtension(DEFAULT_ICON_THEME, [builtIn, installed]))?.folder, shipped);
		assert.strictEqual(await findIconThemeExtension('nobody-has-this', [own, builtIn, installed]), undefined);
	});

	test('the desktop\'s theme is handed to the page from wherever it is on this computer', async () => {
		const dirs = [builtIn, installed];
		// Not set on the desktop: Volt's default, Material Icon Theme, as shipped with a checkout...
		const shipped = await extension(builtIn, 'PKief.material-icon-theme', [DEFAULT_ICON_THEME]);
		assert.deepStrictEqual(await resolveWebIconTheme(undefined, own, dirs), { extensionFolder: shipped });
		// ...or packaged among the app's own extensions.
		const packaged = await extension(own, 'PKief.material-icon-theme', [DEFAULT_ICON_THEME]);
		assert.deepStrictEqual(await resolveWebIconTheme(undefined, own, dirs), { extensionFolder: packaged });
		// A theme the user installed and picked.
		const catppuccin = await extension(installed, 'catppuccin.catppuccin-vsc-icons-1.2.0', ['catppuccin-mocha']);
		assert.deepStrictEqual(await resolveWebIconTheme('catppuccin-mocha', own, dirs), { extensionFolder: catppuccin });
	});

	test('the app\'s own themes and "no icons" need nothing, and a theme that is nowhere gives way to the coloured icons', async () => {
		const dirs = [builtIn, installed];
		assert.deepStrictEqual(await resolveWebIconTheme('vs-seti', own, dirs), {});
		assert.deepStrictEqual(await resolveWebIconTheme(BUILTIN_COLOR_ICON_THEME, own, dirs), {});
		assert.deepStrictEqual(await resolveWebIconTheme(null, own, dirs), {});
		// Material Icon Theme is not on this computer.
		assert.deepStrictEqual(await resolveWebIconTheme(undefined, own, dirs), { theme: BUILTIN_COLOR_ICON_THEME });
		assert.deepStrictEqual(await resolveWebIconTheme('removed-theme', own, dirs), { theme: BUILTIN_COLOR_ICON_THEME });
		// The coloured icons themselves missing: nothing better to offer.
		assert.deepStrictEqual(await resolveWebIconTheme(BUILTIN_COLOR_ICON_THEME, join(root, 'missing'), []), {});
	});

	test('the answer is kept while the extension is there, and a miss is looked up again after a minute', async () => {
		let now = 1_000;
		const resolver = new WebIconThemeResolver(own, () => now);
		const dirs = [builtIn, installed];
		assert.deepStrictEqual(await resolver.resolve(undefined, dirs), { theme: BUILTIN_COLOR_ICON_THEME });

		// Installed meanwhile: still the remembered miss, until a minute has passed.
		const first = await extension(installed, 'pkief.material-icon-theme-5.41.0', [DEFAULT_ICON_THEME]);
		now += 30_000;
		assert.deepStrictEqual(await resolver.resolve(undefined, dirs), { theme: BUILTIN_COLOR_ICON_THEME });
		now += 31_000;
		assert.deepStrictEqual(await resolver.resolve(undefined, dirs), { extensionFolder: first });

		// An update replaces the folder: the remembered one is gone, so it is looked up again at once.
		const second = await extension(installed, 'pkief.material-icon-theme-5.42.0', [DEFAULT_ICON_THEME]);
		await fs.rm(first, { recursive: true, force: true });
		assert.deepStrictEqual(await resolver.resolve(undefined, dirs), { extensionFolder: second });

		// Another setting is another question.
		assert.deepStrictEqual(await resolver.resolve('vs-seti', dirs), {});
	});
});
