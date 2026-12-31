/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Which scope a browser tab is (see VoltTabScopes). Read before any workbench code runs: no imports.

/** The address parameter that names a tab's scope. */
export const WEB_SCOPE_PARAM = 'voltScope';
/** The tab's name holds its scope too: an address the workbench rewrites loses the parameter, the tab's name stays. */
const WINDOW_NAME_PREFIX = 'volt-scope:';
/** What a tab needs from its browser window to know and keep its scope. */
export interface IWebScopeWindow {
	readonly location: { readonly href: string };
	name: string;
	readonly sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
}

/** The scope this tab was opened for: in its address, else in its name (kept across reloads and address changes). */
export function readWebScope(win: IWebScopeWindow): string | undefined {
	let scope: string | undefined;
	try {
		scope = new URL(win.location.href).searchParams.get(WEB_SCOPE_PARAM) || undefined;
	} catch {
		// no address to read
	}
	if (scope && /^[A-Za-z0-9-]{8,64}$/.test(scope)) {
		win.name = WINDOW_NAME_PREFIX + scope;
		return scope;
	}
	return win.name.startsWith(WINDOW_NAME_PREFIX) ? win.name.slice(WINDOW_NAME_PREFIX.length) || undefined : undefined;
}
