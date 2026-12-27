/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Adds rules to an editor that keeps its own styles in a shadow root. */
export function styleInside(element: Element, css: string): void {
	const root = element.shadowRoot;
	if (root) {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
	}
}

/** The tokens of the window's theme (main.css) that the editors' own light and dark palettes would hide. */
const TOKENS = ['font', 'background', 'foreground', 'muted-foreground', 'surface', 'popover', 'popover-foreground', 'border', 'control-border', 'field-background', 'field-border', 'selected', 'accent', 'accent-ink', 'accent-foreground', 'ring'];

/** Draws an editor in the window's colors. */
export function useWindowTheme(element: HTMLElement): void {
	for (const token of TOKENS) {
		element.style.setProperty(`--office-${token}`, `var(--volt-office-${token})`);
	}
}
