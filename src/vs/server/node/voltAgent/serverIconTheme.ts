/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The browser workbench shows the desktop's file icons. An icon theme is an extension's files on
// this computer (Material Icon Theme ships with Volt; others are installed by the user), so the
// server finds the folder that contributes the desktop's theme and hands it to the page as one of
// its built-in extensions. Nothing is downloaded.

import { promises as fs } from 'fs';
import { join } from '../../../base/common/path.js';

/** Volt's default file icon theme (ThemeSettingDefaults.FILE_ICON_THEME): Material Icon Theme's. */
export const DEFAULT_ICON_THEME = 'material-icon-theme';
/** The coloured icon theme among the app's own extensions (theme-modern-icons), for when the desktop's is nowhere. */
export const BUILTIN_COLOR_ICON_THEME = 'vscode-modern-color-icons';

/** How long "not on this computer" is believed: an extension installed meanwhile is found on a later page load. */
const MISS_TTL_MS = 60_000;

export interface IIconThemeExtension {
	/** The extension's folder (holds its package.json). */
	readonly folder: string;
	/** The folder's name, such as `PKief.material-icon-theme` or `pkief.material-icon-theme-5.41.0`. */
	readonly name: string;
	/** The one of `dirs` it was found in. */
	readonly dir: string;
}

/** Whether a package.json contributes the file icon theme `themeId`. */
export function contributesIconTheme(manifest: unknown, themeId: string): boolean {
	const themes = (manifest as { contributes?: { iconThemes?: unknown } } | undefined)?.contributes?.iconThemes;
	return Array.isArray(themes) && themes.some(theme => !!theme && typeof theme === 'object' && (theme as { id?: unknown }).id === themeId);
}

/**
 * The extension that contributes `themeId`, looked for in each of `dirs` in order (folders of
 * extension folders). Of several versions in one folder, the newest by name.
 */
export async function findIconThemeExtension(themeId: string, dirs: readonly string[]): Promise<IIconThemeExtension | undefined> {
	for (const dir of dirs) {
		const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
		const names = entries
			.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.'))
			.map(entry => entry.name)
			.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
		for (const name of names) {
			const folder = join(dir, name);
			try {
				if (contributesIconTheme(JSON.parse(await fs.readFile(join(folder, 'package.json'), 'utf8')), themeId)) {
					return { folder, name, dir };
				}
			} catch {
				// Not an extension, or one that cannot be read: the next folder.
			}
		}
	}
	return undefined;
}

/** What the page is told about file icons. */
export interface IWebIconTheme {
	/** The theme to use in place of the desktop's, which is not on this computer. */
	readonly theme?: string;
	/** The folder of the extension with the desktop's theme, for the page to load as a built-in. */
	readonly extensionFolder?: string;
}

/**
 * Decides the page's file icons from the desktop's setting. `setting` is `workbench.iconTheme` as
 * written in the desktop's settings (undefined: not set; null: no icons). `ownThemesDir` is the
 * app's extensions folder: its `theme-*` extensions are in every page already.
 */
export async function resolveWebIconTheme(setting: unknown, ownThemesDir: string, dirs: readonly string[], find = findIconThemeExtension): Promise<IWebIconTheme> {
	if (setting === null) {
		return {};
	}
	const wanted = typeof setting === 'string' && setting ? setting : DEFAULT_ICON_THEME;
	const found = await find(wanted, [ownThemesDir, ...dirs.filter(dir => dir !== ownThemesDir)]);
	if (!found) {
		// Seti would take its place without a word; the coloured icons are closer to what the desktop shows.
		return wanted === BUILTIN_COLOR_ICON_THEME ? {} : { theme: BUILTIN_COLOR_ICON_THEME };
	}
	if (found.dir === ownThemesDir && found.name.startsWith('theme-')) {
		return {};
	}
	return { extensionFolder: found.folder };
}

/** {@link resolveWebIconTheme}, remembered: page loads do not read every extension's package.json again. */
export class WebIconThemeResolver {

	private known: { readonly key: string; readonly value: IWebIconTheme; readonly at: number } | undefined;

	constructor(private readonly ownThemesDir: string, private readonly now: () => number = Date.now) { }

	async resolve(setting: unknown, dirs: readonly string[]): Promise<IWebIconTheme> {
		// "No icons" (null), a theme's id, and "not set" are three different questions.
		const key = JSON.stringify([setting === null ? 'none' : typeof setting === 'string' && setting ? `id:${setting}` : 'default', dirs]);
		const known = this.known;
		if (known && known.key === key) {
			const folder = known.value.extensionFolder;
			// Found: good while its folder is there (an update moves it). Not found: for a minute.
			if (folder ? await fs.stat(folder).then(stat => stat.isDirectory(), () => false) : this.now() - known.at < MISS_TTL_MS) {
				return known.value;
			}
		}
		const value = await resolveWebIconTheme(setting, this.ownThemesDir, dirs);
		this.known = { key, value, at: this.now() };
		return value;
	}
}
