/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { getIconClasses, setIconClassesObserver } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { ExtensionData } from '../../common/workbenchThemeService.js';
import { FileIconThemeData, FileIconThemeLoader } from '../../browser/fileIconThemeData.js';

suite('File icon theme: rules only for the icons that show', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const icon = (name: string) => ({ iconPath: `./${name}.svg` });
	const theme = {
		iconDefinitions: Object.fromEntries(['file', 'folder', 'open', 'root', 'ts', 'dts', 'test', 'json', 'pkg', 'flow', 'src', 'srcOpen', 'lightTs', 'py', 'unused'].map(name => [name, icon(name)])),
		file: 'file', folder: 'folder', folderExpanded: 'open', rootFolder: 'root',
		fileExtensions: { 'ts': 'ts', 'd.ts': 'dts', 'test.ts': 'test', 'JSON': 'json', 'zzz': 'unused' },
		fileNames: { 'Package.json': 'pkg', '.github/ci.yml': 'flow', 'my file.txt': 'unused' },
		folderNames: { 'src': 'src' }, folderNamesExpanded: { 'src': 'srcOpen' },
		languageIds: { 'python': 'py', 'typescript': 'unused' },
		light: { fileExtensions: { 'ts': 'lightTs' } },
	};

	const languageService = new class extends mock<ILanguageService>() {
		override getRegisteredLanguageIds() { return ['python', 'typescript', 'ruby']; }
		override getIcon(languageId: string) { return languageId === 'ruby' ? { dark: URI.file('/ruby.svg'), light: URI.file('/ruby-light.svg') } : null; }
		override guessLanguageIdByFilepathOrFirstLine(resource: URI) { return /\.pyw?$/.test(resource.path) ? 'python' : resource.path.endsWith('.ts') ? 'typescript' : resource.path.endsWith('.rb') ? 'ruby' : null; }
	};
	const modelService = new class extends mock<IModelService>() {
		override getModel() { return null; }
	};

	async function load(): Promise<FileIconThemeData> {
		const loader = new FileIconThemeLoader(new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource() { return JSON.stringify(theme); }
		}, languageService);
		const data = FileIconThemeData.fromExtensionTheme({ id: 'test', label: 'Test', path: './theme.json', _watch: false } as never, URI.file('/theme/theme.json'), ExtensionData.fromName('test', 'icons'));
		await data.ensureLoaded(loader);
		return data;
	}

	const RESOURCES: [string, FileKind][] = [
		['/a/x.ts', FileKind.FILE], ['/a/x.d.ts', FileKind.FILE], ['/a/x.test.ts', FileKind.FILE], ['/a/data.json', FileKind.FILE], ['/a/package.json', FileKind.FILE],
		['/a/.github/ci.yml', FileKind.FILE], ['/a/other/ci.yml', FileKind.FILE], ['/a/main.py', FileKind.FILE], ['/a/x.rb', FileKind.FILE], ['/a/README', FileKind.FILE], ['/a/my file.txt', FileKind.FILE],
		['/a/src', FileKind.FOLDER], ['/a/lib', FileKind.FOLDER], ['/a', FileKind.ROOT_FOLDER],
	];

	/** The icon of every resource, dark and light, collapsed and expanded, as the style sheet draws it. */
	function icons(css: string): string[] {
		const style = mainWindow.document.createElement('style');
		style.textContent = css;
		mainWindow.document.head.appendChild(style);
		const window = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		const host = window.appendChild(mainWindow.document.createElement('div'));
		host.className = 'show-file-icons';
		const result: string[] = [];
		for (const base of ['vs-dark', 'vs']) {
			for (const [path, kind] of RESOURCES) {
				for (const twistie of ['monaco-tl-twistie collapsible collapsed', 'monaco-tl-twistie collapsible']) {
					host.innerText = '';
					window.className = base;
					const row = host.appendChild(mainWindow.document.createElement('div'));
					row.appendChild(mainWindow.document.createElement('div')).className = twistie;
					const contents = row.appendChild(mainWindow.document.createElement('div'));
					contents.className = 'monaco-tl-contents';
					const label = contents.appendChild(mainWindow.document.createElement('div'));
					label.classList.add(...getIconClasses(modelService, languageService, URI.file(path), kind));
					const computed = mainWindow.getComputedStyle(label, '::before');
					result.push(`${base} ${path} ${twistie.endsWith('collapsed') ? '' : 'open '}${/([\w-]+\.svg)/.exec(computed.backgroundImage)?.[1]} ${computed.content}`);
				}
			}
		}
		window.remove();
		style.remove();
		return result;
	}

	test('draws the same icons as the whole theme, with the rules of what was asked for', async () => {
		const whole = await load();
		whole.requireAllIcons();
		const data = await load();
		const start = data.styleSheetContent!;
		store.add(toDisposable(() => setIconClassesObserver(undefined)));
		setIconClassesObserver(classes => data.requireIcons(classes));
		for (const [path, kind] of RESOURCES.filter(([path]) => !path.endsWith('.txt'))) {
			getIconClasses(modelService, languageService, URI.file(path), kind);
		}
		const plain = (css: string) => css.replaceAll('\\', '');
		const shown = plain(data.styleSheetContent!);
		assert.ok(shown.includes('/dts.svg') && !shown.includes('my/file') && !shown.includes('zzz'), 'nothing for icons that did not show');
		assert.ok(plain(start).includes('/file.svg') && plain(start).includes('/folder.svg') && !plain(start).includes('/dts.svg'), 'the default icons are there from the start');

		getIconClasses(modelService, languageService, URI.file('/a/my file.txt'));
		const expected = icons(whole.styleSheetContent!);
		assert.ok(expected.some(line => line.includes('dts.svg')) && expected.some(line => line.includes('lightTs.svg')) && expected.some(line => line.includes('srcOpen.svg')) && expected.some(line => line.includes('flow.svg')) && expected.some(line => line.includes('ruby.svg')), expected.join('\n'));
		assert.deepStrictEqual(icons(data.styleSheetContent!), expected);
		assert.strictEqual(data.requireIcons(['x.ts-name-file-icon', 'ts-ext-file-icon']), false, 'known already, or not in the theme');
	});

	test('keeps the order of rules, whatever order the icons come in', async () => {
		const forward = await load();
		const backward = await load();
		const classes = RESOURCES.map(([path, kind]) => getIconClasses(modelService, languageService, URI.file(path), kind));
		classes.forEach(c => forward.requireIcons(c));
		classes.reverse().forEach(c => backward.requireIcons(c));
		assert.strictEqual(forward.styleSheetContent, backward.styleSheetContent);
	});
});
