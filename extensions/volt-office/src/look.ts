/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The engines' own chrome in the window's look: rules for their shadow roots. main.css has those for the page.

/** The ribbon stays laid out, wide enough that no group folds, and unseen: ribbon.ts presses its buttons. */
export const HIDDEN_RIBBON = `
	position: absolute !important;
	z-index: -1 !important;
	left: 0;
	top: 0;
	width: 3600px !important;
	max-width: none !important;
	visibility: hidden !important;
	pointer-events: none !important;
`;

const SHARED = `
	:host { --office-radius: 4px; --office-font-size: 13px; --office-font-size-sm: 12px; --office-font-size-xs: 11px; }
	[popover], .ribbon-popover, [role=menu], [role=listbox] { visibility: visible; pointer-events: auto; }
	::-webkit-scrollbar { width: 10px; height: 10px; }
	::-webkit-scrollbar-corner { background: transparent; }
	::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background); }
	::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground); }
`;

export const SHEET_LOOK = `${SHARED}
	.xve-titlebar { display: none !important; }
	.xve-ribbon { ${HIDDEN_RIBBON} }
	.xve-frame { overflow: clip !important; background: var(--vscode-editor-background) !important; }

	/* Formula bar: one line of the window, not a form. */
	.xve-formula-row { border: 0 !important; }
	.xfb { min-height: 28px !important; height: 28px; padding: 0 8px 0 0 !important; align-items: center !important; gap: 0; border-bottom: 1px solid var(--volt-office-border) !important; background: var(--vscode-editor-background) !important; }
	.xfb button { min-height: 0 !important; height: 22px !important; align-self: center; border-radius: 5px; }
	.xfb button:hover { background: var(--vscode-toolbar-hoverBackground) !important; }
	.xfb-name { min-height: 0 !important; height: 22px !important; }
	.xfb-namebox { width: 92px !important; height: 100%; border: 0 !important; border-right: 1px solid var(--volt-office-border) !important; border-radius: 0 !important; background: transparent !important; }
	.xfb-name { padding-left: 12px !important; font-size: 12px !important; font-variant-numeric: tabular-nums; }
	.xfb-name-toggle { opacity: 0.6; }
	.xfb-actions { border: 0 !important; }
	.xfb-fx { font-size: 13px; opacity: 0.6; }
	.xfb-input { flex: 1 1 0; height: 20px !important; align-self: center; border: 0 !important; border-radius: 0 !important; background: transparent !important; }
	.xfb .xg-field-input, .xfb .xg-field-backdrop { padding: 1px 8px !important; font-size: 13px !important; line-height: 18px !important; }
	.xfb-expanded { height: auto; align-items: flex-start !important; padding: 5px 8px 5px 0 !important; }
	.xfb-expanded .xfb-input { height: 76px !important; }
	.xfb-expand { opacity: 0.6; }

	/* Grid */
	.xg-root { background: var(--volt-sheet-background) !important; color: var(--volt-sheet-foreground) !important; }
	.xg-gl { background: var(--volt-sheet-line) !important; }
	.xg-freeze-h:not(.xg-split-bar), .xg-freeze-v:not(.xg-split-bar) { background: color-mix(in srgb, var(--vscode-foreground) 26%, var(--vscode-editor-background)) !important; }
	.xg-hbox, .xg-corner { background: var(--volt-sheet-header) !important; }
	.xg-hd { border-color: var(--volt-sheet-line) !important; color: var(--vscode-descriptionForeground) !important; font-variant-numeric: tabular-nums; }
	.xg-corner { border-color: var(--volt-sheet-line) !important; }
	.xg-corner::after { border-left-width: 7px !important; border-bottom-width: 7px !important; border-bottom-color: color-mix(in srgb, var(--vscode-foreground) 28%, transparent) !important; }
	.xg-hd-sel, .xg-hd-full { background: color-mix(in srgb, var(--volt-accent) 16%, var(--volt-sheet-header)) !important; color: var(--vscode-foreground) !important; font-weight: 500 !important; box-shadow: none !important; }
	/* Black text nobody chose a paper for reads on a dark one. */
	.xg-c:not([style*='background-color']) > .xg-t[style*='color: rgb(0, 0, 0)'] { color: var(--volt-sheet-foreground) !important; }
	.xg-filter-btn, button[aria-label='Filter drop-down'] { border-color: transparent !important; background: color-mix(in srgb, var(--volt-sheet-background) 55%, transparent) !important; color: var(--vscode-foreground) !important; border-radius: 3px !important; }

	.xg-editor-host, .xg-editor-host .xg-field { background: var(--volt-sheet-background) !important; color: var(--volt-sheet-foreground) !important; }
	.xg-editor-host .xg-field-input { caret-color: var(--volt-sheet-foreground) !important; }
	.xg-editor-host .xg-field:not(.xg-formula) .xg-field-input { color: var(--volt-sheet-foreground) !important; }

	/* Sheets and status share the bottom line. */
	.xst { height: 28px !important; border-top: 1px solid var(--volt-office-border) !important; background: var(--vscode-editor-background) !important; font-size: 12px !important; }
	.xst-nav { padding: 0 4px 0 6px !important; }
	.xst-btn { width: 22px !important; height: 22px !important; min-height: 0 !important; min-width: 0 !important; margin: auto 0; border-radius: 5px !important; color: var(--vscode-descriptionForeground) !important; }
	.xst-btn:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground) !important; color: var(--vscode-foreground) !important; }
	/* The strip scrolls by itself, as the window's tabs do. */
	.xst-prev, .xst-next { display: none !important; }
	.xst-tab { min-height: 0 !important; padding: 0 12px !important; border: 0 !important; color: var(--vscode-descriptionForeground) !important; font-weight: 400 !important; }
	.xst-tab:hover:not(.xst-active) { background: transparent !important; color: var(--vscode-foreground) !important; }
	.xst-tab.xst-active { background: transparent !important; color: var(--vscode-foreground) !important; }
	.xst-tab::after { display: none !important; }
	.xst-tab.xst-active { box-shadow: inset 0 1px 0 var(--xst-color, var(--volt-accent)) !important; }
	.xst-strip { margin-right: 280px; }
	.xve-status { position: absolute !important; right: 0; bottom: 0; z-index: 6; width: 280px; height: 27px !important; min-height: 0 !important; border: 0 !important; background: var(--vscode-editor-background) !important; font-size: 12px; }
	.xve-status-stats { color: var(--vscode-descriptionForeground) !important; font-variant-numeric: tabular-nums; }
	@media (max-width: 620px) {
		.xst-strip { margin-right: 118px; }
		.xve-status { width: 118px; }
		.xve-status-stats { display: none; }
	}

	.xve-toast { border: 1px solid var(--volt-office-border) !important; border-radius: 6px !important; background: var(--volt-office-popover) !important; color: var(--volt-office-popover-foreground) !important; font-size: 12px !important; }

	/* Panes beside the grid */
	aside { border-left: 1px solid var(--volt-office-border) !important; background: var(--vscode-editor-background) !important; box-shadow: none !important; font-size: 12px !important; }
`;

/** The status bar is a component of its own: the page view buttons and the word Ready say nothing here. */
export const STATUS_LOOK = `
	:host { display: flex !important; align-items: center; justify-content: flex-end; }
	.bar { min-height: 0 !important; padding: 0 8px !important; }
	[data-item=mode], .items { display: none !important; }
	button { min-width: 0 !important; min-height: 0 !important; }
`;

export const DOC_LOOK = `${SHARED}
	.dve-frame { overflow: clip !important; }
	.dve-canvas { background: color-mix(in srgb, var(--vscode-foreground) 4%, var(--vscode-editor-background)) !important; }
	office-ui-title-bar { display: none !important; }
	:host-context(body.picking) .ProseMirror { cursor: default; caret-color: transparent; }
	:host-context(body.picking) .ProseMirror :is(p, h1, h2, h3, h4, h5, h6):hover { outline: 1px solid var(--volt-accent); outline-offset: 2px; background: color-mix(in srgb, var(--volt-accent) 10%, transparent); }
	office-ui-ribbon { ${HIDDEN_RIBBON} }
	office-ui-status-bar { height: 26px !important; min-height: 0 !important; border-top: 1px solid var(--volt-office-border) !important; background: var(--vscode-editor-background) !important; font-size: 12px !important; }
	aside { border-color: var(--volt-office-border) !important; background: var(--vscode-editor-background) !important; box-shadow: none !important; }
`;

/** Word's status bar: where one is and how long it is; the views are for a window of its own. */
export const DOC_STATUS_LOOK = `
	.views, .sep { display: none !important; }
	button { min-height: 0 !important; }
`;

/** Zoom: the steps and the number; the slider only where there is room. */
export const ZOOM_LOOK = `
	button { min-width: 20px !important; min-height: 20px !important; }
	@media (max-width: 620px) {
		input, [role=slider], .track, .slider { display: none !important; }
	}
`;

/** Slides: the artifact's own tab says whether it is saved, and the notes have their own line. */
export const SLIDES_STATUS_LOOK = `
	.bar { min-height: 0 !important; padding: 0 !important; }
	[data-item=language], [data-item=save], [data-item=save-live], [data-id=notes], [data-id=toggleNotes] { display: none !important; }
`;
