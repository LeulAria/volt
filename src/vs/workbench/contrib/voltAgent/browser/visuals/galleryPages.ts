/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The two galleries Volt draws in a reply: design alternatives the user compares and picks from
 * (mockups_render), and screens of the user's own app (screens_capture). Volt writes these pages,
 * not the agent: the agent sends only each option's HTML or the screenshots, so a gallery costs it
 * a fraction of the tokens of a hand-written page, and every gallery looks and works the same.
 *
 * The page runtimes below are injected as source, `(${mockupsRuntime})(window, ...)`, the way
 * `voltChartsRuntime` is: their bodies must not reference anything outside themselves (no
 * imports, no module-level helpers, no `localize`; the host passes strings in).
 */

//#region Data

export type MockupFrameKind = 'phone' | 'tablet' | 'desktop' | 'component';
export type GalleryTheme = 'light' | 'dark';

export interface IMockupViewport {
	readonly kind: MockupFrameKind;
	readonly label: string;
	readonly width: number;
	/** 0: as tall as the content (components). */
	readonly height: number;
}

export interface IMockupOption {
	/** A letter: "A", "B", ... */
	readonly id: string;
	readonly label: string;
	readonly note?: string;
	/** Body markup, or a whole document. */
	readonly html: string;
	readonly css?: string;
}

/** What every option shares: fonts and scripts, styles, and the markup around the part that differs. */
export interface IMockupShared {
	readonly head?: string;
	readonly css?: string;
	/** Markup with `{{option}}` where each option's `html` goes. */
	readonly template?: string;
}

export interface IMockupStrings {
	readonly grid: string;
	readonly compare: string;
	readonly focus: string;
	/** Exchanges the two compared options. */
	readonly swap: string;
	readonly theme: string;
	readonly size: string;
	readonly light: string;
	readonly dark: string;
	readonly both: string;
	readonly open: string;
	/** "Open option {0}: {1}" */
	readonly openOption: string;
	readonly choose: string;
	/** "Choose {0}" */
	readonly chooseOption: string;
	readonly chosen: string;
	readonly refine: string;
	readonly select: string;
	readonly recommended: string;
	readonly allOptions: string;
	readonly previous: string;
	readonly next: string;
	readonly fullscreen: string;
	readonly notesPlaceholder: string;
	/** "{0} selected" */
	readonly selectedCount: string;
	/** "Combine {0}": a count, or the compared pair ("A + B") */
	readonly combineCount: string;
	readonly clear: string;
	/** "I choose option {0} "{1}" from "{2}"." */
	readonly chooseMessage: string;
	/** "Combine options {0} from "{1}" into one design." */
	readonly combineMessage: string;
	/** "Refine option {0} "{1}" from "{2}": " */
	readonly refinePrompt: string;
	/** "Selected in "{0}": {1}" */
	readonly selectedContext: string;
	/** Opens the options as a design canvas beside the chat. */
	readonly openCanvas?: string;
}

export interface IMockupsPageData extends IMockupShared {
	readonly title: string;
	readonly subtitle?: string;
	readonly viewports: readonly IMockupViewport[];
	/** Which looks the options have: both (the user flips), or only one. */
	readonly theme: GalleryTheme | 'both';
	readonly options: readonly IMockupOption[];
	/** The id of the option the agent recommends. */
	readonly recommended?: string;
	readonly strings: IMockupStrings;
}

export type ScreenFrameKind = 'phone' | 'tablet' | 'desktop' | 'window' | 'image';

export interface IScreenShotData {
	/** The variant's id. */
	readonly variant: string;
	/** A data URL. */
	readonly src: string;
	readonly width: number;
	readonly height: number;
	/** Where the image was saved. */
	readonly path?: string;
}

export interface IScreenData {
	readonly name: string;
	/** The page's path or the deep link, shown under the name. */
	readonly detail?: string;
	/** Something the user should know (HTTP 404, looks the same in light and dark). */
	readonly note?: string;
	readonly shots: readonly IScreenShotData[];
}

export interface IScreenVariant {
	readonly id: string;
	readonly label: string;
	readonly theme?: GalleryTheme;
}

export interface IScreensStrings {
	readonly all: string;
	readonly smaller: string;
	readonly larger: string;
	readonly allScreens: string;
	readonly previous: string;
	readonly next: string;
	readonly sideBySide: string;
	readonly fullscreen: string;
	readonly ask: string;
	/** "About the "{0}" screen ({1}): " */
	readonly askPrompt: string;
	readonly openFile: string;
	readonly notCaptured: string;
	/** "Looking at screen {0} "{1}" ({2}): {3}" */
	readonly lookingAt: string;
}

export interface IScreensPageData {
	readonly title: string;
	readonly subtitle?: string;
	readonly kind: ScreenFrameKind;
	readonly variants: readonly IScreenVariant[];
	readonly screens: readonly IScreenData[];
	readonly failures: readonly { readonly name: string; readonly reason: string }[];
	readonly strings: IScreensStrings;
}

//#endregion

//#region Styles

const BASE_CSS = `
.vg{display:flex;flex-direction:column;gap:12px;font-family:var(--font-sans);font-size:13px;line-height:1.45;color:var(--foreground);-webkit-user-select:none;user-select:none}
.vg *,.vg *::before,.vg *::after{box-sizing:border-box}
.vg [hidden]{display:none!important}
.vg-head{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;padding:2px 14px 0}
.vg-heading{min-width:0;flex:1 1 240px}
.vg-title{margin:0;font-size:14.5px;font-weight:600;letter-spacing:-.01em;line-height:1.3}
.vg-sub{margin:3px 0 0;color:var(--muted-foreground);font-size:12.5px}
.vg-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.vg-seg{display:inline-flex;align-items:center;gap:1px;height:26px;padding:2px;border-radius:999px;background:var(--muted);border:1px solid var(--border)}
.vg-seg button{appearance:none;border:0;margin:0;background:transparent;color:var(--muted-foreground);font:inherit;font-size:11.5px;font-weight:500;line-height:16px;height:20px;padding:0 9px;border-radius:999px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;transition:background .12s,color .12s}
.vg-seg button .vg-i,.vg-seg button .vg-i svg{width:12px;height:12px}
.vg-seg button:hover{color:var(--foreground)}
.vg-seg button[aria-pressed="true"]{background:var(--background);color:var(--foreground);box-shadow:0 0 0 1px var(--border),0 1px 2px rgba(0,0,0,.14)}
.vg-head .vg-btn{height:26px;padding:0 11px;border-radius:999px;font-size:11.5px}
.vg button:focus-visible,.vg input:focus-visible,.vg [tabindex]:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.vg-btn{appearance:none;margin:0;border:1px solid var(--border);background:transparent;color:var(--foreground);font:inherit;font-size:12px;font-weight:500;line-height:18px;padding:3px 10px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;transition:background .12s,filter .12s,opacity .12s}
.vg-btn:hover{background:var(--muted)}
.vg-btn:disabled{opacity:.45;cursor:default}
.vg-btn.primary{background:var(--primary);color:var(--primary-foreground);border-color:transparent}
.vg-btn.primary:hover:not(:disabled){filter:brightness(1.1);background:var(--primary)}
.vg-btn.icon{padding:3px;width:28px}
.vg-i{display:inline-flex;width:14px;height:14px;flex:none}
.vg-i svg{width:14px;height:14px}
.vg-grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(min(100%,var(--vg-min,280px)),1fr));align-items:start}
.vg-card{position:relative;display:flex;flex-direction:column;min-width:0;border:1px solid var(--border);border-radius:11px;overflow:hidden;background:var(--card);transition:border-color .15s,box-shadow .15s}
.vg-card:hover{border-color:color-mix(in srgb,var(--ring) 45%,var(--border))}
.vg-card.selected{border-color:var(--ring);box-shadow:0 0 0 1px var(--ring)}
.vg-card.chosen{border-color:var(--success);box-shadow:0 0 0 1px var(--success)}
.vg-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.vg-bar-title{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 160px;font-weight:600}
.vg-bar-title .vg-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vg-count{color:var(--muted-foreground);font-weight:400;font-size:12px;white-space:nowrap}
.vg-skeleton{position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,color-mix(in srgb,var(--foreground) 7%,transparent) 50%,transparent 70%) 0 0/200% 100%;animation:vg-shimmer 1.3s linear infinite}
@keyframes vg-shimmer{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.vg-skeleton{animation:none}.vg *{transition:none!important}}
`;

/**
 * Volt's own button, dropdown and menu for a gallery page. A page runs in a webview, where the
 * workbench's stylesheets and widgets do not reach: these are the rules of media/voltButton.css,
 * ui/dropdown/voltDropdown.css and the Volt menu, under the same class names. Change them together.
 */
const CONTROLS_CSS = `
.volt-button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;min-width:0;min-height:0;height:26px;margin:0;padding:0 10px;border:1px solid color-mix(in srgb,var(--vscode-foreground) 10%,transparent);border-radius:6px;background:color-mix(in srgb,var(--vscode-foreground) 8%,transparent);color:var(--vscode-foreground);font:500 12px/1 var(--font-sans);white-space:nowrap;cursor:pointer;transition:background-color .12s ease,border-color .12s ease,color .12s ease}
.volt-button:hover{border-color:color-mix(in srgb,var(--vscode-foreground) 16%,transparent);background:color-mix(in srgb,var(--vscode-foreground) 13%,transparent)}
.volt-button:active{transform:none;background:color-mix(in srgb,var(--vscode-foreground) 17%,transparent)}
.volt-button.volt-button-primary{color:var(--vscode-button-foreground);border-color:var(--vscode-button-border,transparent);background:var(--vscode-button-background)}
.volt-button.volt-button-primary:hover{background:var(--vscode-button-hoverBackground,var(--vscode-button-background))}
.volt-button.volt-button-outline{height:24px;padding:0 9px 0 7px;gap:5px;border-color:color-mix(in srgb,var(--vscode-foreground) 22%,transparent);border-radius:4px;background:transparent;font-weight:400}
.volt-button.volt-button-outline:hover{border-color:color-mix(in srgb,var(--vscode-foreground) 32%,transparent);background:var(--vscode-toolbar-hoverBackground,var(--muted))}
.volt-button.volt-button-ghost{border-color:transparent;background:transparent;color:var(--vscode-descriptionForeground)}
.volt-button.volt-button-ghost:hover{color:var(--vscode-foreground);background:var(--vscode-toolbar-hoverBackground,var(--muted))}
.volt-button:disabled{opacity:.45;cursor:default;pointer-events:none}
.volt-action{appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;width:22px;height:22px;min-height:0;margin:0;padding:3px;border:0;border-radius:5px;background:transparent;color:var(--vscode-icon-foreground,var(--vscode-foreground));cursor:pointer}
.volt-action:hover{background:var(--vscode-toolbar-hoverBackground,var(--muted))}
.volt-action:active{transform:none;background:var(--vscode-toolbar-activeBackground,var(--muted))}
.volt-action:disabled{opacity:.4;cursor:default;pointer-events:none}
.volt-dropdown{appearance:none;display:inline-flex;align-items:center;gap:6px;height:24px;min-height:0;max-width:100%;min-width:0;box-sizing:border-box;margin:0;padding:0 5px 0 9px;border:0;border-radius:999px;background:color-mix(in srgb,var(--vscode-foreground) 6%,transparent);color:color-mix(in srgb,var(--vscode-foreground) 85%,transparent);font:400 12px/1 var(--font-sans);white-space:nowrap;cursor:pointer;transition:background-color .12s ease,color .12s ease}
.volt-dropdown:hover,.volt-dropdown[aria-expanded=true]{color:var(--vscode-foreground);background:color-mix(in srgb,var(--vscode-foreground) 11%,transparent)}
.volt-dropdown:active{transform:none}
.volt-dropdown-label{min-width:0;overflow:hidden;text-overflow:ellipsis;line-height:16px}
.volt-dropdown .vg-i{opacity:.85}.volt-dropdown .volt-dropdown-chevron{opacity:.6}
:is(.volt-button,.volt-action,.volt-dropdown):focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
.volt-menu{position:fixed;z-index:10;box-sizing:border-box;overflow:hidden auto;border-radius:8px;outline:none;background:var(--vscode-editor-background);color:var(--vscode-menu-foreground,var(--vscode-foreground));font:400 13px/normal var(--font-sans);box-shadow:0 0 0 1px var(--vscode-widget-border,color-mix(in srgb,var(--vscode-foreground) 10%,transparent)),0 2px 8px var(--vscode-widget-shadow,rgba(0,0,0,.36));-webkit-user-select:none;user-select:none}
.volt-menu-row{display:flex;align-items:center;gap:8px;height:30px;padding:0 10px;box-sizing:border-box;cursor:pointer;white-space:nowrap;outline:none}
.volt-menu-row:focus{background:var(--vscode-menu-selectionBackground,var(--vscode-list-hoverBackground,var(--muted)));color:var(--vscode-menu-selectionForeground,var(--vscode-foreground))}
.volt-menu-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.volt-menu .vg-i{display:inline-flex;flex:none;width:14px;height:14px}.volt-menu svg{width:14px;height:14px}
`;

/** Laid out like VS Code's diff editor: one editor surface, a title bar, and flat panes split by hairlines. */
const MOCKUPS_CSS = `${CONTROLS_CSS}
.vg.mk-gallery{--mk-line:var(--vscode-editorGroup-border,var(--border));gap:10px;container-type:inline-size}
.mk-gallery .vg-head{flex-direction:column;align-items:stretch;gap:2px;padding:0}
.mk-gallery .vg-sub{margin:0;overflow-wrap:anywhere}
.mk-gallery svg{display:block}
.mk-frame{overflow:hidden;border:1px solid var(--mk-line);border-radius:8px;background:var(--vscode-editor-background,var(--background))}
.mk-bar{display:flex;align-items:center;gap:4px;min-height:35px;padding:5px 8px;border-bottom:1px solid var(--mk-line);background:var(--vscode-editorGroupHeader-tabsBackground,transparent)}
.mk-tabs{display:flex;gap:2px;margin-right:auto}
.mk-tab{appearance:none;display:inline-flex;align-items:center;gap:6px;height:24px;min-height:0;margin:0;padding:0 8px;border:0;border-radius:5px;background:transparent;color:var(--vscode-panelTitle-inactiveForeground,var(--muted-foreground));font:400 12px/1 var(--font-sans);cursor:pointer}
.mk-tab:hover{color:var(--vscode-panelTitle-activeForeground,var(--foreground))}
.mk-tab:active{transform:none}
.mk-tab[aria-pressed=true]{color:var(--vscode-panelTitle-activeForeground,var(--foreground));background:var(--vscode-list-inactiveSelectionBackground,var(--muted))}
.mk-tab:hover:not([aria-pressed=true]){background:var(--vscode-toolbar-hoverBackground,transparent)}
.mk-sep{flex:none;width:1px;height:16px;margin:0 4px;background:var(--mk-line)}
.mk-gallery :is(.mk-tab,input,[tabindex]):focus-visible{outline:1px solid var(--ring);outline-offset:1px}
.mk-frame .vg-grid{gap:0;align-items:stretch;grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--vg-min)),1fr))}
.mk-card{position:relative;display:flex;flex-direction:column;min-width:0;margin:0 -1px -1px 0;border:0 solid var(--mk-line);border-width:0 1px 1px 0}
.mk-stage{position:relative;flex:1;display:grid;place-items:center;grid-template-columns:minmax(0,1fr);padding:16px}
.mk-panes{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;align-items:flex-start;width:100%}
.mk-pane{flex:1 1 min(100%,230px);min-width:0;display:flex;flex-direction:column;gap:6px}
.mk-pane[data-kind="phone"]{flex-basis:90px;max-width:220px}
.mk-pane[data-kind="tablet"]{flex-basis:130px;max-width:360px}
.mk-device{position:relative;overflow:hidden;background:#fff;box-shadow:0 0 0 1px var(--mk-line)}
.mk-device[data-scheme="dark"]{background:#121212}
.mk-device.phone{border-radius:12% / 5.6%}
.mk-device.tablet{border-radius:6% / 4.2%}
.mk-device:is(.desktop,.component){border-radius:6px}
.mk-chrome{display:flex;align-items:center;gap:5px;height:18px;padding:0 8px;background:var(--vscode-editorGroupHeader-tabsBackground,var(--muted));border-bottom:1px solid var(--mk-line)}
.mk-chrome i{width:6px;height:6px;border-radius:50%;background:color-mix(in srgb,var(--foreground) 22%,transparent)}
.mk-screen{position:relative;overflow:hidden;width:100%}
.mk-screen iframe{position:absolute;left:0;top:0;border:0;margin:0;transform-origin:0 0;display:block;background:transparent;pointer-events:none}
.mk-detail .mk-screen iframe{pointer-events:auto}
.mk-pane-label{display:inline-flex;align-items:center;justify-content:center;gap:4px;font-size:11px;color:var(--muted-foreground)}
.mk-pane-label .vg-i,.mk-pane-label svg{width:12px;height:12px}
.mk-open{appearance:none;position:absolute;inset:0;min-height:0;margin:0;padding:8px;border:0;border-radius:0;background:transparent;cursor:zoom-in;display:flex;align-items:flex-start;justify-content:flex-end}
.mk-open:is(:hover,:active){background:transparent;transform:none}
.mk-gallery .mk-open:focus-visible{outline:1px solid var(--ring);outline-offset:-1px}
.mk-open>span{display:inline-flex;padding:3px;border-radius:5px;background:var(--popover);color:var(--vscode-icon-foreground,var(--foreground));box-shadow:0 0 0 1px var(--mk-line);opacity:0;transition:opacity .12s}
.mk-open:is(:hover,:focus-visible)>span{opacity:1}
.mk-meta{padding:9px 12px 10px;border-top:1px solid var(--mk-line)}
.mk-row,.mk-pick,.mk-actions{display:flex;align-items:center;gap:8px;min-width:0}
.mk-pick{position:relative;flex:1}
label.mk-pick{cursor:pointer}
.mk-pick input{position:absolute;left:0;width:16px;height:16px;min-height:0;margin:0;padding:0;opacity:0;cursor:pointer}
.mk-check{flex:none;display:grid;place-items:center;box-sizing:border-box;width:16px;height:16px;border:1px solid var(--vscode-checkbox-border,color-mix(in srgb,var(--foreground) 30%,transparent));border-radius:3px;background:var(--vscode-checkbox-background,transparent);color:transparent}
.mk-check .vg-i,.mk-check svg{width:12px;height:12px}
.mk-pick:hover .mk-check{border-color:color-mix(in srgb,var(--foreground) 50%,transparent)}
.mk-pick input:checked+.mk-check{border-color:transparent;background:var(--primary);color:var(--primary-foreground)}
.mk-pick input:focus-visible+.mk-check{outline:1px solid var(--ring);outline-offset:1px}
.mk-letter{flex:none;color:var(--muted-foreground);font-size:12px;font-variant-numeric:tabular-nums}
.mk-label{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mk-recommended{display:inline-flex;align-items:center;gap:4px;flex:none;color:var(--muted-foreground);font-size:12px}
.mk-recommended .vg-i,.mk-recommended svg{width:12px;height:12px}
.mk-recommended .vg-i{color:var(--accent)}
:is(.mk-pick,.volt-menu) .mk-caption{display:none}
.mk-note{margin:0;color:var(--muted-foreground);font-size:12px;line-height:17px;overflow-wrap:anywhere;-webkit-user-select:text;user-select:text}
.mk-meta .mk-note{margin-top:4px}
.mk-actions{gap:4px;margin-left:auto}
.volt-button.mk-chosen:disabled{opacity:1;border-color:transparent;background:transparent;color:var(--success)}
.mk-card.selected .mk-meta{background:var(--vscode-list-inactiveSelectionBackground,var(--muted))}
.mk-side{display:none}
.mk-frame .mk-pair{grid-template-columns:repeat(2,minmax(0,1fr))}
.mk-pair .mk-card{display:grid;grid-row:span 3;grid-template-rows:subgrid;grid-template-columns:minmax(0,1fr)}
.mk-pair .mk-side{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:35px;padding:0 12px 0 8px;border-bottom:1px solid var(--mk-line)}
.mk-pair .mk-stage{padding:20px 16px;min-height:168px}
.mk-pair .mk-pane[data-kind="phone"]{max-width:280px}
.mk-pair .mk-meta{display:flex;align-items:flex-start;gap:12px;background:none}
.mk-pair .mk-row{display:contents}
.mk-pair .mk-pick{display:none}
.mk-pair .mk-note{order:-1;flex:1;margin:4px 0 0}
.mk-frame .mk-strip{position:relative;display:flex;overflow-x:auto;border-top:1px solid var(--mk-line);scrollbar-width:thin}
.mk-strip .mk-card{flex:1 0 104px;max-width:180px;position:relative;margin:0;border-width:0 1px 0 0}
.mk-strip .mk-card.current{background:var(--vscode-list-activeSelectionBackground,var(--muted))}
.mk-strip .mk-card:hover:not(.current){background:var(--vscode-list-hoverBackground,var(--muted))}
.mk-strip .mk-meta,.mk-strip .mk-card.selected .mk-meta{padding:0 8px 7px;border:0;background:none;pointer-events:none}
.mk-strip .mk-pick{gap:6px}
.mk-strip :is(.mk-label,.mk-letter){font-size:11px}
.mk-strip :is(.mk-actions,.mk-note,input,.mk-check,.mk-pane-label,.mk-open span,.mk-chrome){display:none}
.mk-strip .mk-stage{position:static;max-height:80px;overflow:hidden;padding:8px}
.mk-strip .mk-open{cursor:pointer}
.mk-tray{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:35px;padding:4px 8px 4px 12px;border-top:1px solid var(--mk-line);background:var(--vscode-editorGroupHeader-tabsBackground,transparent)}
.mk-tray>div{display:flex;gap:4px}
.mk-detail{outline:none!important}
.mk-title{display:flex;align-items:center;gap:8px;min-height:35px;padding:0 8px 0 12px;border-bottom:1px solid var(--mk-line)}
.mk-title .vg-count{margin-right:auto}
.mk-title .vg-action-gap{flex:none;width:4px}
.mk-detail .mk-stage{padding:28px 20px;min-height:220px}
.mk-detail .mk-pane[data-kind]{max-width:none}
.mk-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 12px;border-top:1px solid var(--mk-line)}
.mk-foot .mk-note{flex:1 0 100%}
.mk-notes{flex:1 1 200px;min-width:0;height:26px;box-sizing:border-box;padding:0 8px;border:1px solid var(--vscode-input-border,var(--border));border-radius:4px;background:var(--input);color:var(--vscode-input-foreground,var(--foreground));font:400 12.5px/1 var(--font-sans);-webkit-user-select:text;user-select:text}
.mk-notes::placeholder{color:var(--vscode-input-placeholderForeground,var(--muted-foreground))}
.mk-gallery .mk-notes:focus{outline:1px solid var(--ring);outline-offset:-1px}
@container (max-width:600px){.mk-tab .vg-i,.mk-pair .mk-side .mk-caption{display:none}}
@container (max-width:480px){.mk-frame .mk-pair{grid-template-columns:minmax(0,1fr)}.mk-tab{padding:0 6px}.mk-bar{flex-wrap:wrap}.mk-bar :is(.mk-sep,.mk-swap,.volt-button .vg-i,.volt-dropdown-label){display:none}.mk-bar .volt-button{padding:0 8px}.mk-pair .mk-stage{min-height:120px}.mk-pair .mk-side .mk-caption{display:inline}}
@container (max-width:400px){.mk-bar>.volt-button{display:none}}
`;

const SCREENS_CSS = `
.sc-card{padding:10px;gap:9px}
.sc-shots{display:flex;gap:8px;align-items:flex-start;justify-content:center}
.sc-shot{position:relative;flex:1 1 0;min-width:0;margin:0;padding:0;border:0;background:transparent;cursor:zoom-in;display:block;color:inherit;font:inherit;text-align:left}
.sc-shot[data-kind="phone"]{max-width:var(--sc-phone,240px)}
.sc-shot[data-kind="tablet"]{max-width:var(--sc-tablet,340px)}
.sc-frame{position:relative;overflow:hidden;background:color-mix(in srgb,var(--foreground) 6%,transparent);box-shadow:0 0 0 1px var(--border),0 8px 22px -14px rgba(0,0,0,.45)}
.sc-frame.phone{border-radius:11% / 5.1%}
.sc-frame.tablet{border-radius:5% / 3.6%}
.sc-frame.desktop,.sc-frame.window,.sc-frame.image{border-radius:8px}
.sc-frame img{display:block;width:100%;height:auto}
.sc-url{display:flex;align-items:center;gap:5px;height:20px;padding:0 8px;background:color-mix(in srgb,var(--foreground) 8%,var(--background));border-bottom:1px solid var(--border);font-size:10.5px;color:var(--muted-foreground);white-space:nowrap;overflow:hidden}
.sc-url i{flex:none;width:6px;height:6px;border-radius:50%;background:color-mix(in srgb,var(--foreground) 24%,transparent)}
.sc-url span{margin-left:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--font-mono)}
.sc-url-tag{margin-left:auto;flex:none;font-family:var(--font-sans);font-size:10px;font-weight:600;line-height:14px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--foreground) 12%,transparent);color:var(--foreground)}
.sc-tag{position:absolute;left:7px;top:7px;z-index:1;font-size:10px;font-weight:600;line-height:15px;padding:0 6px;border-radius:99px;background:rgba(0,0,0,.58);color:#fff;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);pointer-events:none}
.vg-grid .sc-shot:hover .sc-frame{box-shadow:0 0 0 1px color-mix(in srgb,var(--ring) 60%,var(--border)),0 10px 26px -14px rgba(0,0,0,.5)}
.sc-cap{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:0 2px}
.sc-num{flex:none;min-width:22px;height:20px;padding:0 5px;border-radius:6px;display:inline-grid;place-items:center;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;background:color-mix(in srgb,var(--foreground) 9%,transparent);color:var(--muted-foreground)}
.sc-names{min-width:0;flex:1}
.sc-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc-detail{color:var(--muted-foreground);font-size:11.5px;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc-note{display:flex;gap:6px;align-items:flex-start;color:var(--warning);font-size:12px}
.sc-note .vg-i{margin-top:1px}
.sc-failures{border:1px dashed var(--border);border-radius:10px;padding:9px 12px;color:var(--muted-foreground);font-size:12.5px}
.sc-failures b{color:var(--foreground);font-weight:600}
.sc-failures ul{margin:6px 0 0;padding-left:18px}
.sc-failures li{margin:2px 0;-webkit-user-select:text;user-select:text}
.sc-failures-title{display:flex;align-items:center;gap:6px;color:var(--warning);font-weight:600}
.sc-detail-view{display:flex;flex-direction:column;gap:10px;outline:none}
.sc-detail-view .sc-stage{border:1px solid var(--border);border-radius:12px;padding:16px;background:color-mix(in srgb,var(--foreground) 4%,transparent)}
.sc-detail-view .sc-shot{cursor:default}
.sc-detail-view .sc-shot[data-kind="phone"]{max-width:380px}
.sc-detail-view .sc-shot[data-kind="tablet"]{max-width:560px}
.sc-actions{margin-left:auto;flex-wrap:nowrap}
.sc-variant-label{margin-top:6px;text-align:center;font-size:11px;color:var(--muted-foreground)}
`;

//#endregion

//#region Mockup documents

/**
 * One option as the complete document its frame loads, in `theme`: `<html class="dark"
 * data-theme="dark">`, `prefers-color-scheme` media queries and `matchMedia` answering for the
 * theme, Tailwind's `dark:` keyed to the class, links that go nowhere, and errors tagged with the
 * option so the agent knows which one broke. Injected into the gallery page (no outside refs).
 */
export function mockupDocument(shared: IMockupShared, option: IMockupOption, theme: GalleryTheme): string {
	const fix = (text: string | undefined): string => (text ?? '').replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_match: string, want: string) => want.toLowerCase() === theme ? '(min-width: 0px)' : '(max-width: 0.001px)');
	const scriptTag = (body: string): string => '<scr' + 'ipt>' + body + '</scr' + 'ipt>';
	const shim = scriptTag(`(function(){var T=${JSON.stringify(theme)},tag=${JSON.stringify(`[option ${option.id}]`)};`
		+ 'var mm=window.matchMedia?window.matchMedia.bind(window):null;'
		+ 'window.matchMedia=function(q){var m=/prefers-color-scheme\\s*:\\s*(dark|light)/i.exec(String(q));if(!m||!mm){return mm?mm(q):null;}'
		+ 'return{matches:m[1].toLowerCase()===T,media:String(q),onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false;}};};'
		+ 'var err=console.error.bind(console);console.error=function(){err.apply(null,[tag].concat([].slice.call(arguments)));};'
		+ 'window.addEventListener("error",function(e){var t=e.target;if(t&&t!==window&&(t.src||t.href)){err(tag+" Failed to load "+(t.src||t.href));return;}err(tag+" Uncaught "+((e.error&&e.error.stack)||e.message));},true);'
		+ 'document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(a){e.preventDefault();}},true);'
		+ 'document.addEventListener("submit",function(e){e.preventDefault();},true);'
		+ '})();');
	const base = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{color-scheme:${theme};-webkit-text-size-adjust:100%}html,body{margin:0}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,system-ui,sans-serif;background:Canvas;color:CanvasText;-webkit-font-smoothing:antialiased}</style>`;
	// After the agent's head: the Tailwind CDN reads its config then, and `dark:` follows the class.
	const tailwind = scriptTag('if(window.tailwind){try{tailwind.config=Object.assign({},tailwind.config||{},{darkMode:"class"});}catch(e){}}')
		+ (/@tailwindcss\/browser/i.test(shared.head ?? '') ? '<style type="text/tailwindcss">@custom-variant dark (&:where(.dark, .dark *));</style>' : '');
	const styles = [shared.css, option.css].filter((css): css is string => !!css && !!css.trim()).map(css => `<style>${fix(css)}</style>`).join('');
	if (/^\s*(?:<!doctype|<html)/i.test(option.html)) {
		// A whole document: theme it where it stands.
		let page = fix(option.html).replace(/<html\b([^>]*)>/i, (_match: string, attrs: string) => {
			const classes = /\sclass\s*=\s*(["'])(.*?)\1/i.exec(attrs);
			const rest = attrs.replace(/\s(?:class|data-theme)\s*=\s*(["']).*?\1/gi, '');
			return `<html${rest} class="${`${classes ? classes[2] : ''} ${theme}`.trim()}" data-theme="${theme}">`;
		});
		const head = /<head\b[^>]*>/i.exec(page);
		if (head) {
			const at = head.index + head[0].length;
			page = page.slice(0, at) + shim + page.slice(at);
		} else if (/<html\b[^>]*>/i.test(page)) {
			page = page.replace(/<html\b[^>]*>/i, match => `${match}<head>${shim}</head>`);
		} else {
			page = page.replace(/^\s*<!doctype[^>]*>/i, match => `${match}<head>${shim}</head>`);
		}
		return page.replace(/<\/head>/i, `${styles}${tailwind}</head>`);
	}
	const template = shared.template ?? '';
	const body = template.includes('{{option}}') ? template.split('{{option}}').join(option.html) : template + option.html;
	return `<!doctype html><html class="${theme}" data-theme="${theme}"><head>${base}${shim}${fix(shared.head)}${styles}${tailwind}</head><body>${fix(body)}</body></html>`;
}

//#endregion

//#region Page runtimes

interface IGalleryBridge {
	readonly theme?: string;
	readonly preview?: boolean;
	channel?(name: string, payload: unknown): void;
	send(text: string): void;
	prompt(text: string): void;
	setContext(value: string): void;
	fullscreen(on?: boolean): void;
	open(href: string): void;
}

/**
 * The mockups gallery: a card per option with its live, scaled frame(s), two compared side by side
 * (where it starts), all in a grid, or one in a detail view with notes; theme and size dropdowns, Choose / Refine / Combine. Frames are
 * kept per look once loaded (hidden, never moved, so they do not reload when the user flips back).
 */
export function mockupsRuntime(win: Window & typeof globalThis, documentFor: (shared: IMockupShared, option: IMockupOption, theme: GalleryTheme) => string): void {
	const doc = win.document;
	const root = doc.getElementById('volt-gallery');
	const source = doc.getElementById('volt-gallery-data');
	if (!root || !source) {
		return;
	}
	const data = JSON.parse(source.textContent || '{}') as IMockupsPageData;
	const S = data.strings;
	const volt = (win as unknown as { volt?: IGalleryBridge }).volt;
	const options = data.options;
	root.classList.add('mk-gallery');
	root.setAttribute('role', 'region');
	root.setAttribute('aria-label', data.title);

	// Codicons, inlined: the codicon font is not loaded in a webview. The set has no sun or moon.
	const ICONS: Record<string, string> = {
		grid: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M1 3.5C1 2.11929 2.11929 1 3.5 1H12.5C13.8807 1 15 2.11929 15 3.5V12.5C15 13.8807 13.8807 15 12.5 15H3.5C2.11929 15 1 13.8807 1 12.5V3.5ZM6 14H10V11L6 11V14ZM5 11H2V12.5C2 13.3284 2.67157 14 3.5 14H5V11ZM6 10L10 10V6L6 6V10ZM5 6H2V10H5V6ZM6 5L10 5V2H6V5ZM5 2H3.5C2.67157 2 2 2.67157 2 3.5V5H5V2ZM14 6H11V10H14V6ZM14 11H11V14H12.5C13.3284 14 14 13.3284 14 12.5V11ZM14 5V3.5C14 2.67157 13.3284 2 12.5 2H11V5H14Z"/></svg>',
		compare: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M12.5 1H3.5C2.122 1 1 2.122 1 3.5V12.5C1 13.878 2.122 15 3.5 15H12.5C13.878 15 15 13.878 15 12.5V3.5C15 2.122 13.878 1 12.5 1ZM2 12.5V3.5C2 2.673 2.673 2 3.5 2H7.5V14H3.5C2.673 14 2 13.327 2 12.5ZM14 12.5C14 13.327 13.327 14 12.5 14H8.5V2H12.5C13.327 2 14 2.673 14 3.5V12.5Z"/></svg>',
		focus: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 1C2.34315 1 1 2.34315 1 4V12C1 13.6569 2.34315 15 4 15H12C13.6569 15 15 13.6569 15 12V4C15 2.34315 13.6569 1 12 1H4ZM2 4C2 2.89543 2.89543 2 4 2H12C13.1046 2 14 2.89543 14 4H2ZM2 5H14V12C14 13.1046 13.1046 14 12 14H4C2.89543 14 2 13.1046 2 12V5Z"/></svg>',
		swap: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M11.3536 1.64645C11.1583 1.45118 10.8417 1.45118 10.6464 1.64645C10.4512 1.84171 10.4512 2.15829 10.6464 2.35355L12.2929 4H2.5C2.22386 4 2 4.22386 2 4.5C2 4.77614 2.22386 5 2.5 5H12.2929L10.6464 6.64645C10.4512 6.84171 10.4512 7.15829 10.6464 7.35355C10.8417 7.54882 11.1583 7.54882 11.3536 7.35355L13.8536 4.85355C14.0488 4.65829 14.0488 4.34171 13.8536 4.14645L11.3536 1.64645ZM5.35355 9.35355C5.54882 9.15829 5.54882 8.84171 5.35355 8.64645C5.15829 8.45118 4.84171 8.45118 4.64645 8.64645L2.14645 11.1464C1.95118 11.3417 1.95118 11.6583 2.14645 11.8536L4.64645 14.3536C4.84171 14.5488 5.15829 14.5488 5.35355 14.3536C5.54882 14.1583 5.54882 13.8417 5.35355 13.6464L3.70711 12H13.5C13.7761 12 14 11.7761 14 11.5C14 11.2239 13.7761 11 13.5 11H3.70711L5.35355 9.35355Z"/></svg>',
		star: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M15.022 7.25497L12.203 10.003L12.869 13.883C12.917 14.165 12.844 14.438 12.664 14.654C12.479 14.872 12.205 15.001 11.929 15.001C11.775 15.001 11.626 14.963 11.485 14.89L8.00101 13.057L4.51701 14.889C4.13401 15.093 3.62401 14.991 3.34001 14.657C3.15801 14.439 3.08501 14.165 3.13201 13.884L3.79801 10.004L0.979007 7.25597C0.714007 6.99797 0.624007 6.63297 0.737007 6.27997C0.853007 5.92497 1.14001 5.68197 1.50701 5.62797L5.40301 5.06197L7.14501 1.53197C7.47301 0.865971 8.52801 0.865971 8.85601 1.53197L10.598 5.06197L14.494 5.62797C14.862 5.68197 15.149 5.92397 15.264 6.27597C15.378 6.63197 15.286 6.99697 15.022 7.25497Z"/></svg>',
		both: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.00195C6.61553 1.00195 5.26216 1.4125 4.11101 2.18167C2.95987 2.95084 2.06266 4.04409 1.53285 5.32317C1.00303 6.60225 0.86441 8.00972 1.13451 9.36759C1.4046 10.7255 2.07129 11.9727 3.05026 12.9517C4.02922 13.9307 5.27651 14.5974 6.63437 14.8675C7.99224 15.1375 9.3997 14.9989 10.6788 14.4691C11.9579 13.9393 13.0511 13.0421 13.8203 11.8909C14.5895 10.7398 15 9.38642 15 8.00195C15 6.14544 14.2625 4.36496 12.9498 3.05221C11.637 1.73945 9.85652 1.00195 8 1.00195ZM8 14.002V2.00195C9.5913 2.00195 11.1174 2.63409 12.2426 3.75931C13.3679 4.88453 14 6.41065 14 8.00195C14 9.59325 13.3679 11.1194 12.2426 12.2446C11.1174 13.3698 9.5913 14.002 8 14.002Z"/></svg>',
		phone: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M7 12C6.72386 12 6.5 12.2239 6.5 12.5C6.5 12.7761 6.72386 13 7 13H9C9.27614 13 9.5 12.7761 9.5 12.5C9.5 12.2239 9.27614 12 9 12H7ZM5.75 1C4.7835 1 4 1.7835 4 2.75V13.25C4 14.2165 4.7835 15 5.75 15H10.25C11.2165 15 12 14.2165 12 13.25V2.75C12 1.7835 11.2165 1 10.25 1H5.75ZM5 2.75C5 2.33579 5.33579 2 5.75 2H10.25C10.6642 2 11 2.33579 11 2.75V13.25C11 13.6642 10.6642 14 10.25 14H5.75C5.33579 14 5 13.6642 5 13.25V2.75Z"/></svg>',
		tablet: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M7 12C6.72386 12 6.5 12.2239 6.5 12.5C6.5 12.7761 6.72386 13 7 13H9C9.27614 13 9.5 12.7761 9.5 12.5C9.5 12.2239 9.27614 12 9 12H7ZM5.75 1C4.7835 1 4 1.7835 4 2.75V13.25C4 14.2165 4.7835 15 5.75 15H10.25C11.2165 15 12 14.2165 12 13.25V2.75C12 1.7835 11.2165 1 10.25 1H5.75ZM5 2.75C5 2.33579 5.33579 2 5.75 2H10.25C10.6642 2 11 2.33579 11 2.75V13.25C11 13.6642 10.6642 14 10.25 14H5.75C5.33579 14 5 13.6642 5 13.25V2.75Z"/></svg>',
		desktop: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3 1C1.895 1 1 1.895 1 3V10C1 11.105 1.895 12 3 12H5V14H3.5C3.224 14 3 14.224 3 14.5C3 14.776 3.224 15 3.5 15H12.5C12.776 15 13 14.776 13 14.5C13 14.224 12.776 14 12.5 14H11V12H13C14.105 12 15 11.105 15 10V3C15 1.895 14.105 1 13 1H3ZM10 12V14H6V12H10ZM2 3C2 2.448 2.448 2 3 2H13C13.552 2 14 2.448 14 3V10C14 10.552 13.552 11 13 11H3C2.448 11 2 10.552 2 10V3Z"/></svg>',
		component: '<svg viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M5.5 5C5.22386 5 5 5.22386 5 5.5V10.5C5 10.7761 5.22386 11 5.5 11H10.5C10.7761 11 11 10.7761 11 10.5V5.5C11 5.22386 10.7761 5 10.5 5H5.5ZM4 5.5C4 4.67157 4.67157 4 5.5 4H10.5C11.3284 4 12 4.67157 12 5.5V10.5C12 11.3284 11.3284 12 10.5 12H5.5C4.67157 12 4 11.3284 4 10.5V5.5Z"/></svg>',
		expand: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3.75 3C3.33579 3 3 3.33579 3 3.75V5.5C3 5.77614 2.77614 6 2.5 6C2.22386 6 2 5.77614 2 5.5V3.75C2 2.7835 2.7835 2 3.75 2H5.5C5.77614 2 6 2.22386 6 2.5C6 2.77614 5.77614 3 5.5 3H3.75ZM10 2.5C10 2.22386 10.2239 2 10.5 2H12.25C13.2165 2 14 2.7835 14 3.75V5.5C14 5.77614 13.7761 6 13.5 6C13.2239 6 13 5.77614 13 5.5V3.75C13 3.33579 12.6642 3 12.25 3H10.5C10.2239 3 10 2.77614 10 2.5ZM2.5 10C2.77614 10 3 10.2239 3 10.5V12.25C3 12.6642 3.33579 13 3.75 13H5.5C5.77614 13 6 13.2239 6 13.5C6 13.7761 5.77614 14 5.5 14H3.75C2.7835 14 2 13.2165 2 12.25V10.5C2 10.2239 2.22386 10 2.5 10ZM13.5 10C13.7761 10 14 10.2239 14 10.5V12.25C14 13.2165 13.2165 14 12.25 14H10.5C10.2239 14 10 13.7761 10 13.5C10 13.2239 10.2239 13 10.5 13H12.25C12.6642 13 13 12.6642 13 12.25V10.5C13 10.2239 13.2239 10 13.5 10Z"/></svg>',
		left: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M9.14601 3.14623L4.64601 7.64623C4.45101 7.84123 4.45101 8.15823 4.64601 8.35323L9.14601 12.8532C9.34101 13.0482 9.65801 13.0482 9.85301 12.8532C10.048 12.6582 10.048 12.3412 9.85301 12.1462L5.70701 8.00023L9.85301 3.85423C10.048 3.65923 10.048 3.34223 9.85301 3.14723C9.65801 2.95223 9.34101 2.95223 9.14601 3.14723V3.14623Z"/></svg>',
		right: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M6.14601 3.14579C5.95101 3.34079 5.95101 3.65779 6.14601 3.85279L10.292 7.99879L6.14601 12.1448C5.95101 12.3398 5.95101 12.6568 6.14601 12.8518C6.34101 13.0468 6.65801 13.0468 6.85301 12.8518L11.353 8.35179C11.548 8.15679 11.548 7.83979 11.353 7.64478L6.85301 3.14479C6.65801 2.94979 6.34101 2.95079 6.14601 3.14579Z"/></svg>',
		down: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3.14598 5.85423L7.64598 10.3542C7.84098 10.5492 8.15798 10.5492 8.35298 10.3542L12.853 5.85423C13.048 5.65923 13.048 5.34223 12.853 5.14723C12.658 4.95223 12.341 4.95223 12.146 5.14723L7.99998 9.29323L3.85398 5.14723C3.65898 4.95223 3.34198 4.95223 3.14698 5.14723C2.95198 5.34223 2.95098 5.65923 3.14598 5.85423Z"/></svg>',
		back: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M13.5 8.00023H3.70701L7.85301 3.85423C8.04801 3.65923 8.04801 3.34223 7.85301 3.14723C7.65801 2.95223 7.34101 2.95223 7.14601 3.14723L2.14601 8.14723C1.95101 8.34223 1.95101 8.65923 2.14601 8.85423L7.14601 13.8542C7.24401 13.9522 7.37201 14.0002 7.50001 14.0002C7.62801 14.0002 7.75601 13.9512 7.85401 13.8542C8.04901 13.6592 8.04901 13.3422 7.85401 13.1472L3.70801 9.00123H13.501C13.777 9.00123 14.001 8.77723 14.001 8.50123C14.001 8.22523 13.777 8.00123 13.501 8.00123L13.5 8.00023Z"/></svg>',
		check: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M13.6572 3.13573C13.8583 2.9465 14.175 2.95614 14.3643 3.15722C14.5535 3.35831 14.5438 3.675 14.3428 3.86425L5.84277 11.8642C5.64597 12.0494 5.33756 12.0446 5.14648 11.8535L1.64648 8.35351C1.45121 8.15824 1.45121 7.84174 1.64648 7.64647C1.84174 7.45121 2.15825 7.45121 2.35351 7.64647L5.50976 10.8027L13.6572 3.13573Z"/></svg>',
		edit: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M14.236 1.76386C13.2123 0.740172 11.5525 0.740171 10.5289 1.76386L2.65722 9.63549C2.28304 10.0097 2.01623 10.4775 1.88467 10.99L1.01571 14.3755C0.971767 14.5467 1.02148 14.7284 1.14646 14.8534C1.27144 14.9783 1.45312 15.028 1.62432 14.9841L5.00978 14.1151C5.52234 13.9836 5.99015 13.7168 6.36433 13.3426L14.236 5.47097C15.2596 4.44728 15.2596 2.78755 14.236 1.76386ZM11.236 2.47097C11.8691 1.8378 12.8957 1.8378 13.5288 2.47097C14.162 3.10413 14.162 4.1307 13.5288 4.76386L12.75 5.54269L10.4571 3.24979L11.236 2.47097ZM9.75002 3.9569L12.0429 6.24979L5.65722 12.6355C5.40969 12.883 5.10023 13.0595 4.76117 13.1465L2.19447 13.8053L2.85327 11.2386C2.9403 10.8996 3.1168 10.5901 3.36433 10.3426L9.75002 3.9569Z"/></svg>',
		merge: '<svg viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M4 1H2C1.449 1 1 1.449 1 2V4C1 4.551 1.449 5 2 5H4C4.551 5 5 4.551 5 4V2C5 1.449 4.551 1 4 1ZM2 4V2H4V4H2Z"/><path fill-rule="evenodd" clip-rule="evenodd" d="M4 6H2C1.449 6 1 6.449 1 7V9C1 9.551 1.449 10 2 10H4C4.551 10 5 9.551 5 9V7C5 6.449 4.551 6 4 6ZM2 9V7H4V9H2Z"/><path fill-rule="evenodd" clip-rule="evenodd" d="M13 5H15C15.551 5 16 5.449 16 6V11C16 11.551 15.551 12 15 12H13C12.449 12 12 11.551 12 11V6C12 5.449 12.449 5 13 5ZM13.001 11H15.001V9H13.001V11ZM13 6V8H15V6H13Z"/><path fill-rule="evenodd" clip-rule="evenodd" d="M4 11H2C1.449 11 1 11.449 1 12V14C1 14.551 1.449 15 2 15H4C4.551 15 5 14.551 5 14V12C5 11.449 4.551 11 4 11ZM2 14V12H4V14H2Z"/><path d="M8.647 6.64601C8.842 6.45101 9.159 6.45101 9.354 6.64601L9.355 6.64501L10.855 8.14501C11.05 8.34001 11.05 8.65701 10.855 8.85201L9.355 10.352C9.257 10.449 9.129 10.498 9.001 10.498C8.873 10.498 8.745 10.45 8.647 10.352C8.452 10.157 8.452 9.84001 8.647 9.64501L9.293 8.99901H6.5C6.224 8.99901 6 8.77501 6 8.49901C6 8.22301 6.224 7.99901 6.5 7.99901H9.293L8.647 7.35301C8.452 7.15801 8.452 6.84101 8.647 6.64601Z"/></svg>',
		canvas: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M12.5 5H7.5C7.328 5 7.161 5.018 7 5.052V2.5C7 1.673 6.327 1 5.5 1H2.5C1.673 1 1 1.673 1 2.5V8.5C1 9.327 1.673 10 2.5 10H5V12.5C5 13.881 6.119 15 7.5 15H12.5C13.881 15 15 13.881 15 12.5V7.5C15 6.119 13.881 5 12.5 5ZM7.5 6H12.5C13.153 6 13.709 6.417 13.915 7H7V6.092C7.155 6.033 7.323 6 7.5 6ZM2.5 2H5.5C5.776 2 6 2.224 6 2.5V3H2V2.5C2 2.224 2.224 2 2.5 2ZM2 8.5V4H6V8.5C6 8.776 5.776 9 5.5 9H2.5C2.224 9 2 8.776 2 8.5ZM14 12.5C14 13.328 13.328 14 12.5 14H7.5C6.672 14 6 13.328 6 12.5V9.914C6.582 9.708 7 9.152 7 8.5V8H14V12.5Z"/></svg>',
		sun: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="8" cy="8" r="2.7"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M3.5 12.5l1-1M11.5 4.5l1-1"/></svg>',
		moon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="M13.2 9.7A5.4 5.4 0 0 1 6.3 2.8a5.5 5.5 0 1 0 6.9 6.9Z"/></svg>',
	};

	const fmt = (template: string, ...args: (string | number)[]): string => template.replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
	function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
		const node = doc.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}
	function icon(name: string): HTMLElement {
		const node = el('span', 'vg-i');
		node.innerHTML = ICONS[name] ?? '';
		node.setAttribute('aria-hidden', 'true');
		return node;
	}
	/** `kind`: a Volt button kind, or `action` for a toolbar icon. */
	function button(label: string, kind: string, iconName: string | undefined, run: () => void): HTMLButtonElement {
		const node = el('button', kind === 'action' ? 'volt-action' : `volt-button volt-button-${kind}`);
		node.type = 'button';
		if (iconName) {
			node.append(icon(iconName));
		}
		if (kind === 'action') {
			node.setAttribute('aria-label', label);
			node.title = label;
		} else {
			node.append(doc.createTextNode(label));
		}
		node.addEventListener('click', event => {
			event.preventDefault();
			run();
		});
		return node;
	}

	const refreshers: (() => void)[] = [];

	interface IChoice {
		readonly id: string;
		readonly label: string;
		readonly icon?: string;
		/** Stands where an icon would: an option's letter. */
		readonly letter?: string;
		readonly recommended?: boolean;
	}

	let closeMenu: ((refocus: boolean) => void) | undefined;
	/** The Volt menu, on the page itself: arrows, Home/End, Enter and Escape, a check on the current choice. */
	function showMenu(anchor: HTMLElement, label: string, items: readonly IChoice[], current: string, pick: (id: string) => void): void {
		closeMenu?.(false);
		const menu = el('div', 'volt-menu');
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', label);
		const ended = new win.AbortController();
		const close = (refocus: boolean) => {
			ended.abort();
			closeMenu = undefined;
			menu.remove();
			anchor.setAttribute('aria-expanded', 'false');
			if (refocus) {
				anchor.focus();
			}
		};
		closeMenu = close;
		const rows = items.map(item => {
			const row = el('div', 'volt-menu-row');
			row.tabIndex = -1;
			row.setAttribute('role', 'menuitemradio');
			row.setAttribute('aria-checked', String(item.id === current));
			if (item.letter) {
				row.append(el('span', 'mk-letter', item.letter));
			} else if (item.icon) {
				row.append(icon(item.icon));
			}
			row.append(el('span', 'volt-menu-label', item.label));
			if (item.recommended) {
				row.append(recommendation());
			}
			const check = icon('check');
			check.style.visibility = item.id === current ? '' : 'hidden';
			row.append(check);
			row.addEventListener('mousemove', () => row.focus({ preventScroll: true }));
			row.addEventListener('click', () => {
				close(true);
				if (item.id !== current) {
					pick(item.id);
				}
			});
			menu.append(row);
			return row;
		});
		menu.addEventListener('keydown', event => {
			const at = rows.indexOf(doc.activeElement as HTMLDivElement);
			const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 };
			if (Object.prototype.hasOwnProperty.call(moves, event.key)) {
				rows[(moves[event.key] + rows.length) % rows.length].focus();
			} else if (event.key === 'Enter' || event.key === ' ') {
				rows[at]?.click();
			} else if (event.key === 'Escape' || event.key === 'Tab') {
				close(true);
			} else {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		});
		doc.body.append(menu);
		anchor.setAttribute('aria-expanded', 'true');
		// Below the button and inside the page: a page in a reply is only as tall as its content.
		const box = anchor.getBoundingClientRect();
		const { clientWidth, clientHeight } = doc.documentElement;
		const width = Math.min(Math.max(items.some(item => item.recommended) ? 260 : 160, box.width), clientWidth - 16);
		const height = Math.min(items.length * 30, clientHeight - 16);
		menu.style.width = `${width}px`;
		menu.style.maxHeight = `${height}px`;
		menu.style.left = `${Math.max(8, Math.min(box.left, clientWidth - width - 8))}px`;
		menu.style.top = `${Math.max(8, Math.min(box.bottom + 4, clientHeight - height - 8))}px`;
		(rows[items.findIndex(item => item.id === current)] ?? rows[0]).focus({ preventScroll: true });
		const signal = ended.signal;
		doc.addEventListener('pointerdown', event => {
			if (!menu.contains(event.target as Node) && !anchor.contains(event.target as Node)) {
				close(false);
			}
		}, { capture: true, signal });
		win.addEventListener('scroll', event => {
			if (event.target !== menu) {
				close(false);
			}
		}, { capture: true, signal });
		win.addEventListener('resize', () => close(false), { signal });
		win.addEventListener('blur', () => close(false), { signal });
	}

	function dropdown(label: string, items: readonly IChoice[], current: () => string, pick: (id: string) => void): HTMLButtonElement {
		const node = el('button', 'volt-dropdown');
		node.type = 'button';
		node.setAttribute('aria-haspopup', 'menu');
		node.setAttribute('aria-expanded', 'false');
		const refresh = () => {
			const item = items.find(choice => choice.id === current()) ?? items[0];
			const chevron = icon('down');
			chevron.classList.add('volt-dropdown-chevron');
			node.replaceChildren(...(item.letter ? [el('span', 'mk-letter', item.letter)] : item.icon ? [icon(item.icon)] : []), el('span', 'volt-dropdown-label', item.label), chevron);
			node.setAttribute('aria-label', `${label}: ${item.label}`);
		};
		refreshers.push(refresh);
		refresh();
		const toggle = () => closeMenu && node.getAttribute('aria-expanded') === 'true' ? closeMenu(true) : showMenu(node, label, items, current(), pick);
		node.addEventListener('click', toggle);
		node.addEventListener('keydown', event => {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				event.stopPropagation();
				toggle();
			}
		});
		return node;
	}

	const voltLight = (volt?.theme ?? (doc.body.classList.contains('vscode-light') ? 'light' : 'dark')) === 'light';
	const state = {
		look: (data.theme === 'both' ? (voltLight ? 'light' : 'dark') : data.theme) as GalleryTheme | 'both',
		viewport: 0,
		selected: new Set<string>(),
		pair: undefined as [number, number] | undefined,
		chosen: undefined as string | undefined,
		detail: -1,
	};
	const viewport = () => data.viewports[state.viewport] ?? data.viewports[0];
	const shownThemes = (): GalleryTheme[] => state.look === 'both' ? ['light', 'dark'] : [state.look];

	interface IPane {
		readonly root: HTMLElement;
		readonly screen: HTMLElement;
		readonly frame: HTMLIFrameElement;
		readonly label: HTMLElement;
		readonly viewport: IMockupViewport;
		contentHeight: number;
	}

	// A discarded detail view must not keep its frames alive.
	const panesByScreen = new WeakMap<Element, IPane>();
	function fit(pane: IPane): void {
		const width = pane.screen.clientWidth;
		if (!width) {
			return;
		}
		const vp = pane.viewport;
		const scale = width / vp.width;
		const height = vp.height || pane.contentHeight || 180;
		pane.frame.style.width = `${vp.width}px`;
		pane.frame.style.height = `${height}px`;
		pane.frame.style.transform = `scale(${scale})`;
		pane.screen.style.aspectRatio = '';
		pane.screen.style.height = `${Math.ceil(height * scale)}px`;
	}
	const resizes = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(entries => {
		// fit writes the observed screen's height. Do that outside the observer delivery cycle.
		win.requestAnimationFrame(() => {
			for (const entry of entries) {
				const pane = panesByScreen.get(entry.target);
				if (pane) {
					fit(pane);
				}
			}
		});
	}) : undefined;

	/** Components are as tall as their content: read it from the frame (same origin) as it changes. */
	function watchHeight(pane: IPane): void {
		const measure = () => {
			let height = 0;
			try {
				const inner = pane.frame.contentDocument;
				if (inner?.documentElement) {
					height = Math.ceil(Math.max(inner.documentElement.getBoundingClientRect().height, inner.body ? inner.body.getBoundingClientRect().bottom : 0));
				}
			} catch {
				// not readable: keep the default height
			}
			height = Math.max(40, Math.min(3000, height || 180));
			if (Math.abs(height - pane.contentHeight) > 1) {
				pane.contentHeight = height;
				fit(pane);
			}
		};
		measure();
		try {
			const body = pane.frame.contentDocument?.body;
			if (body && typeof win.ResizeObserver === 'function') {
				new win.ResizeObserver(() => win.requestAnimationFrame(measure)).observe(body);
			}
		} catch {
			// not readable
		}
		win.setTimeout(measure, 250);
		win.setTimeout(measure, 1200);
	}

	function createPane(option: IMockupOption, theme: GalleryTheme, vp: IMockupViewport, interactive: boolean): IPane {
		const rootNode = el('div', 'mk-pane');
		rootNode.dataset.kind = vp.kind;
		rootNode.dataset.theme = theme;
		// Never drawn larger than life: a component is judged at its own size.
		if (!vp.height || (interactive && (vp.kind === 'phone' || vp.kind === 'tablet'))) {
			rootNode.style.maxWidth = `${vp.width}px`;
		}
		const device = el('div', `mk-device ${vp.kind}`);
		device.dataset.scheme = theme;
		if (vp.kind === 'desktop') {
			const chrome = el('div', 'mk-chrome');
			chrome.append(el('i'), el('i'), el('i'));
			device.append(chrome);
		}
		const screen = el('div', 'mk-screen');
		if (vp.height) {
			screen.style.aspectRatio = `${vp.width} / ${vp.height}`;
		} else {
			screen.style.height = '120px';
		}
		const frame = el('iframe');
		frame.title = `${option.id} ${option.label} (${theme === 'dark' ? S.dark : S.light})`;
		if (!interactive) {
			frame.tabIndex = -1;
			frame.setAttribute('aria-hidden', 'true');
		}
		const skeleton = el('div', 'vg-skeleton');
		screen.append(frame, skeleton);
		device.append(screen);
		const label = el('span', 'mk-pane-label');
		label.append(icon(theme === 'dark' ? 'moon' : 'sun'), doc.createTextNode(theme === 'dark' ? S.dark : S.light));
		rootNode.append(device, label);
		const pane: IPane = { root: rootNode, screen, frame, label, viewport: vp, contentHeight: 0 };
		panesByScreen.set(screen, pane);
		resizes?.observe(screen);
		frame.addEventListener('load', () => {
			skeleton.remove();
			if (!vp.height) {
				watchHeight(pane);
			} else {
				fit(pane);
			}
		});
		frame.srcdoc = documentFor(data, option, theme);
		return pane;
	}

	//#region Header

	const head = el('header', 'vg-head');
	// The chat already shows the page title above its webview.
	if (!volt || volt.preview) {
		head.append(el('h2', 'vg-title', data.title));
	}
	if (data.subtitle) {
		head.append(el('p', 'vg-sub', data.subtitle));
	}
	head.hidden = !head.childElementCount;

	const tools = el('div', 'mk-bar');
	if (options.length > 1) {
		const tabs = el('div', 'mk-tabs');
		const tab = (label: string, iconName: string, active: () => boolean, run: () => void) => {
			const node = el('button', 'mk-tab');
			node.type = 'button';
			node.append(icon(iconName), doc.createTextNode(label));
			node.addEventListener('click', () => {
				if (!active()) {
					run();
				}
			});
			refreshers.push(() => node.setAttribute('aria-pressed', String(active())));
			tabs.append(node);
		};
		tab(S.compare, 'compare', () => state.detail < 0 && !!state.pair, () => showGrid(comparePair()));
		tab(S.grid, 'grid', () => state.detail < 0 && !state.pair, () => showGrid());
		tab(S.focus, 'focus', () => state.detail >= 0, () => openDetail(state.pair?.[0] ?? cards.find(card => state.selected.has(card.option.id))?.index ?? preferredIndex()));
		const combine = button('', 'outline', 'merge', () => {
			if (state.pair) {
				sendCombine(state.pair.map(index => options[index]));
			}
		});
		const swap = button(S.swap, 'action', 'swap', () => {
			if (state.pair) {
				state.pair.reverse();
				updateLayout();
			}
		});
		swap.classList.add('mk-swap');
		const separator = el('span', 'mk-sep');
		tools.append(tabs, combine, swap, separator);
		refreshers.push(() => {
			const pair = state.detail < 0 ? state.pair : undefined;
			combine.hidden = swap.hidden = separator.hidden = !pair;
			if (pair) {
				combine.replaceChildren(icon('merge'), fmt(S.combineCount, pair.map(index => options[index].id).join(' + ')));
			}
		});
	}
	if (data.viewports.length > 1) {
		tools.append(dropdown(S.size, data.viewports.map((vp, index) => ({ id: String(index), label: vp.label, icon: vp.kind })), () => String(state.viewport), id => {
			state.viewport = Number(id);
			sync();
		}));
	}
	if (data.theme === 'both') {
		tools.append(dropdown(S.theme, [{ id: 'light', label: S.light, icon: 'sun' }, { id: 'dark', label: S.dark, icon: 'moon' }, { id: 'both', label: S.both, icon: 'both' }], () => state.look, id => {
			state.look = id as GalleryTheme | 'both';
			sync();
		}));
	}
	// The options as a design canvas beside the chat: a board to pan, compare at full size, comment on and choose from.
	if (S.openCanvas && volt?.channel && !volt.preview) {
		const channel = volt.channel.bind(volt);
		tools.append(button(S.openCanvas, 'action', 'canvas', () => channel('canvas', { op: 'import', id: 'new', mockups: { title: data.title, subtitle: data.subtitle, head: data.head, css: data.css, template: data.template, viewports: data.viewports, theme: data.theme, options: data.options, recommended: data.recommended } })));
	}
	tools.hidden = !tools.childElementCount;

	//#endregion

	//#region Cards

	interface ICard {
		readonly node: HTMLElement;
		readonly panes: HTMLElement;
		readonly option: IMockupOption;
		readonly index: number;
		readonly box?: HTMLInputElement;
		readonly open: HTMLButtonElement;
		readonly chooseButton: HTMLButtonElement;
		readonly cache: Map<string, IPane>;
	}

	function recommendation(): HTMLElement {
		const badge = el('span', 'mk-recommended');
		badge.title = S.recommended;
		badge.append(icon('star'), el('span', 'mk-caption', S.recommended));
		return badge;
	}

	const choices: readonly IChoice[] = options.map((option, index) => ({ id: String(index), label: option.label, letter: option.id, recommended: data.recommended === option.id }));
	const grid = el('div', 'vg-grid');
	const cards: ICard[] = options.map((option, index) => {
		const node = el('article', 'mk-card');
		node.dataset.option = option.id;
		const stage = el('div', 'mk-stage');
		const panes = el('div', 'mk-panes');
		const open = el('button', 'mk-open');
		open.type = 'button';
		open.setAttribute('aria-label', fmt(S.openOption, option.id, option.label));
		const hint = el('span');
		open.title = S.open;
		hint.append(icon('expand'));
		open.append(hint);
		open.addEventListener('click', () => openDetail(index));
		stage.append(panes, open);
		const meta = el('div', 'mk-meta');
		const row = el('div', 'mk-row');
		const pick = el(options.length > 1 ? 'label' : 'div', 'mk-pick');
		const name = `${option.id}: ${option.label}`;
		pick.title = options.length > 1 ? `${S.select} ${name}` : name;
		let box: HTMLInputElement | undefined;
		if (options.length > 1) {
			box = el('input');
			box.type = 'checkbox';
			const input = box;
			input.addEventListener('change', () => {
				if (input.checked) {
					state.selected.add(option.id);
				} else {
					state.selected.delete(option.id);
				}
				syncSelection();
			});
			input.setAttribute('aria-label', `${S.select} ${name}`);
			const check = el('span', 'mk-check');
			check.append(icon('check'));
			pick.append(input, check);
		}
		pick.append(el('span', 'mk-letter', option.id), el('span', 'mk-label', option.label));
		if (data.recommended === option.id) {
			pick.append(recommendation());
		}
		const actions = el('div', 'mk-actions');
		const edit = button(`${S.refine} ${name}`, 'action', 'edit', () => refine(option));
		const chooseButton = button(S.choose, 'secondary', undefined, () => choose(option));
		actions.append(edit, chooseButton);
		row.append(pick, actions);
		meta.append(row);
		if (option.note) {
			meta.append(el('p', 'mk-note', option.note));
		}
		if (options.length > 1) {
			const side = el('div', 'mk-side');
			side.append(dropdown(S.compare, choices, () => String(index), id => setSide(index, Number(id))));
			if (data.recommended === option.id) {
				side.append(recommendation());
			}
			node.append(side);
		}
		node.append(stage, meta);
		grid.append(node);
		return { node, panes, option, index, box, open, chooseButton, cache: new Map() };
	});

	function preferredIndex(): number {
		return Math.max(0, options.findIndex(option => option.id === (state.chosen ?? data.recommended)));
	}

	/** The pair to compare: the options picked in the grid, else the one in front (or the recommendation) and its neighbour. */
	function comparePair(): [number, number] {
		const selected = cards.filter(card => state.selected.has(card.option.id)).map(card => card.index);
		const first = state.detail >= 0 ? state.detail : selected[0] ?? preferredIndex();
		if (state.pair?.includes(first)) {
			return state.pair;
		}
		return [first, selected.find(index => index !== first) ?? (first + 1) % options.length];
	}

	/** Puts another option on the side `from` is on; the one already on the other side trades places. */
	function setSide(from: number, to: number): void {
		if (!state.pair) {
			return;
		}
		if (state.pair.includes(to)) {
			state.pair.reverse();
		} else {
			state.pair[state.pair.indexOf(from)] = to;
		}
		updateLayout();
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the dropdown createVoltDropdown put in the card
		cards[to].node.querySelector<HTMLButtonElement>('.mk-side .volt-dropdown')?.focus();
	}

	// Keep frames mounted across layouts: moving an iframe reloads its document.
	function updateLayout(): void {
		const focused = state.detail >= 0;
		const pair = focused ? undefined : state.pair;
		grid.classList.toggle('mk-pair', !!pair);
		grid.classList.toggle('mk-strip', focused);
		grid.hidden = focused && options.length === 1;
		for (const card of cards) {
			card.node.hidden = !!pair && !pair.includes(card.index);
			card.node.style.order = pair ? String(pair.indexOf(card.index)) : '';
			card.node.classList.toggle('current', card.index === state.detail);
			card.open.setAttribute('aria-current', String(card.index === state.detail));
		}
		refreshers.forEach(refresh => refresh());
		if (focused) {
			const current = cards[state.detail].node;
			grid.scrollLeft = current.offsetLeft - (grid.clientWidth - current.offsetWidth) / 2;
		}
	}

	function syncCard(card: ICard): void {
		const vp = viewport();
		const themes = shownThemes();
		for (const pane of card.cache.values()) {
			pane.root.hidden = true;
		}
		for (const theme of themes) {
			const key = `${theme}|${state.viewport}`;
			let pane = card.cache.get(key);
			if (!pane) {
				pane = createPane(card.option, theme, vp, false);
				card.cache.set(key, pane);
				// New panes only: an iframe that moves reloads. Light stays on the left.
				if (theme === 'light') {
					card.panes.prepend(pane.root);
				} else {
					card.panes.append(pane.root);
				}
			}
			pane.root.hidden = false;
			pane.label.hidden = themes.length < 2;
		}
	}

	function minWidth(): number {
		const kind = viewport().kind;
		const both = state.look === 'both';
		switch (kind) {
			case 'phone': return both ? 330 : 190;
			case 'tablet': return both ? 440 : 250;
			case 'component': return both ? 480 : 260;
			default: return both ? 520 : 300;
		}
	}

	//#endregion

	//#region Choosing

	const tray = el('div', 'mk-tray');
	const trayCount = el('span', 'vg-count');
	trayCount.setAttribute('role', 'status');
	const trayGo = button('', 'primary', undefined, () => {
		const picked = options.filter(option => state.selected.has(option.id));
		if (picked.length === 1) {
			choose(picked[0]);
		} else if (picked.length > 1) {
			clearSelection();
			sendCombine(picked);
		}
	});
	const trayButtons = el('div');
	trayButtons.append(button(S.clear, 'ghost', undefined, clearSelection), trayGo);
	tray.append(trayCount, trayButtons);

	function sendCombine(picked: readonly IMockupOption[]): void {
		volt?.send(fmt(S.combineMessage, picked.map(option => `${option.id} "${option.label}"`).join(', '), data.title));
	}

	function clearSelection(): void {
		if (tray.contains(doc.activeElement)) {
			cards.find(card => card.box?.checked)?.open.focus();
		}
		state.selected.clear();
		syncSelection();
	}

	function syncSelection(): void {
		const count = state.selected.size;
		tray.hidden = !count || state.detail >= 0 || !!state.pair;
		trayCount.textContent = fmt(S.selectedCount, count);
		const only = count === 1 ? options.find(option => state.selected.has(option.id)) : undefined;
		trayGo.replaceChildren(only ? fmt(S.chooseOption, only.id) : fmt(S.combineCount, count));
		trayGo.disabled = !!only && only.id === state.chosen;
		for (const card of cards) {
			const selected = state.selected.has(card.option.id);
			card.node.classList.toggle('selected', selected);
			if (card.box) {
				card.box.checked = selected;
			}
		}
		volt?.setContext(count ? fmt(S.selectedContext, data.title, options.filter(option => state.selected.has(option.id)).map(option => `${option.id} "${option.label}"`).join(', ')) : '');
	}

	/** One primary button at most: the recommendation's, until the user has chosen. */
	function syncChosen(): void {
		for (const card of cards) {
			const id = card.option.id;
			const chosen = id === state.chosen;
			const primary = !state.chosen && id === data.recommended;
			card.node.classList.toggle('chosen', chosen);
			card.chooseButton.className = `volt-button volt-button-${primary ? 'primary' : 'secondary'}${chosen ? ' mk-chosen' : ''}`;
			card.chooseButton.disabled = chosen;
			card.chooseButton.replaceChildren(...(chosen ? [icon('check')] : []), chosen ? S.chosen : S.choose);
			card.chooseButton.setAttribute('aria-label', chosen ? `${S.chosen} ${id}` : fmt(S.chooseOption, id));
		}
	}

	function choose(option: IMockupOption, notes?: string): void {
		if (state.detail >= 0) {
			drafts.delete(option.id);
			closeDetail();
		}
		state.chosen = option.id;
		syncChosen();
		clearSelection();
		volt?.send(fmt(S.chooseMessage, option.id, option.label, data.title) + (notes ? `\n\n${notes}` : ''));
	}

	function refine(option: IMockupOption): void {
		volt?.prompt(fmt(S.refinePrompt, option.id, option.label, data.title));
	}

	//#endregion

	//#region Detail

	const drafts = new Map<string, string>();
	let detail: HTMLElement | undefined;
	function buildDetail(index: number): HTMLElement {
		const option = options[index];
		const node = el('section', 'mk-detail');
		node.tabIndex = -1;
		node.setAttribute('aria-label', `${option.id} ${option.label}`);
		const bar = el('div', 'mk-title');
		if (options.length === 1) {
			bar.append(button(S.allOptions, 'action', 'back', closeDetail));
		}
		bar.append(el('span', 'mk-letter', option.id), el('span', 'mk-label', option.label), el('span', 'vg-count', options.length > 1 ? `${index + 1} / ${options.length}` : ''));
		if (data.recommended === option.id) {
			bar.append(recommendation(), el('span', 'vg-action-gap'));
		}
		if (options.length > 1) {
			bar.append(button(S.previous, 'action', 'left', () => step(-1)), button(S.next, 'action', 'right', () => step(1)));
		}
		bar.append(button(S.fullscreen, 'action', 'expand', () => volt?.fullscreen(true)));
		const stage = el('div', 'mk-stage');
		const panes = el('div', 'mk-panes');
		const themes = shownThemes();
		for (const theme of themes) {
			const pane = createPane(option, theme, viewport(), true);
			pane.label.hidden = themes.length < 2;
			panes.append(pane.root);
		}
		stage.append(panes);
		node.append(bar, stage);
		const foot = el('div', 'mk-foot');
		if (option.note) {
			foot.append(el('p', 'mk-note', option.note));
		}
		const notes = el('input', 'mk-notes');
		notes.type = 'text';
		notes.placeholder = S.notesPlaceholder;
		notes.setAttribute('aria-label', S.notesPlaceholder);
		notes.value = drafts.get(option.id) ?? '';
		notes.addEventListener('input', () => drafts.set(option.id, notes.value));
		notes.addEventListener('keydown', event => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				choose(option, notes.value.trim());
			}
		});
		foot.append(notes, button(S.refine, 'secondary', undefined, () => refine(option)), button(fmt(S.chooseOption, option.id), 'primary', undefined, () => choose(option, notes.value.trim())));
		node.append(foot);
		return node;
	}

	function openDetail(index: number): void {
		state.detail = (index + options.length) % options.length;
		tray.hidden = true;
		detail?.remove();
		detail = buildDetail(state.detail);
		grid.before(detail);
		updateLayout();
		detail.focus({ preventScroll: true });
	}

	function showGrid(pair?: [number, number]): void {
		state.detail = -1;
		state.pair = pair;
		detail?.remove();
		detail = undefined;
		updateLayout();
		syncSelection();
	}

	function closeDetail(): void {
		const index = state.detail;
		showGrid(state.pair?.includes(index) ? state.pair : undefined);
		cards[index]?.open.focus();
	}

	grid.addEventListener('keydown', event => {
		if (state.detail >= 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
			return;
		}
		if (event.key === 'Escape' && state.selected.size && !state.pair) {
			event.preventDefault();
			clearSelection();
			return;
		}
		const card = cards.find(item => item.open === event.target);
		if (!card) {
			return;
		}
		if (event.key === ' ' && card.box && !state.pair) {
			event.preventDefault();
			if (!event.repeat) {
				card.box.click();
			}
			return;
		}
		// Follow the rendered grid when a narrow chat or a theme change alters the column count.
		if (event.key.startsWith('Arrow')) {
			const columns = win.getComputedStyle(grid).gridTemplateColumns.split(' ').length;
			const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
			event.preventDefault();
			const visible = state.pair ? state.pair.map(index => cards[index]) : cards;
			visible[visible.indexOf(card) + offsets[event.key]]?.open.focus();
		}
	});

	function step(delta: number): void {
		if (state.detail >= 0 && options.length > 1) {
			openDetail(state.detail + delta);
		}
	}

	doc.addEventListener('keydown', event => {
		if (state.detail < 0) {
			return;
		}
		const target = event.target as HTMLElement | null;
		if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
			if (event.key === 'Escape') {
				target.blur();
			}
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			closeDetail();
		} else if (event.key === 'ArrowLeft') {
			step(-1);
		} else if (event.key === 'ArrowRight') {
			step(1);
		}
	});

	//#endregion

	function sync(): void {
		refreshers.forEach(refresh => refresh());
		grid.style.setProperty('--vg-min', `${minWidth()}px`);
		cards.forEach(syncCard);
		if (state.detail >= 0) {
			// Rebuilt in the new look: the toolbar keeps the focus it had.
			const active = doc.activeElement as HTMLElement | null;
			openDetail(state.detail);
			if (active && tools.contains(active)) {
				active.focus();
			}
		}
	}

	tray.hidden = true;
	const frame = el('div', 'mk-frame');
	frame.append(tools, grid, tray);
	root.append(head, frame);
	syncChosen();
	// Side by side first: the alternatives are there to be compared.
	if (options.length > 1) {
		state.pair = comparePair();
	}
	sync();
	updateLayout();
}

/**
 * The screens gallery: a card per screen with its shots side by side (light | dark, or per device
 * and viewport), a filter to one variant, a size switch, a detail view with prev/next, Ask (puts a
 * question about the screen in the composer) and Open (the saved image), and what was not captured.
 */
export function screensRuntime(win: Window & typeof globalThis): void {
	const doc = win.document;
	const root = doc.getElementById('volt-gallery');
	const source = doc.getElementById('volt-gallery-data');
	if (!root || !source) {
		return;
	}
	const data = JSON.parse(source.textContent || '{}') as IScreensPageData;
	const S = data.strings;
	const volt = (win as unknown as { volt?: IGalleryBridge }).volt;
	const screens = data.screens;
	const variants = data.variants;

	const ICONS: Record<string, string> = {
		sun: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="2.7"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M3.5 12.5l1-1M11.5 4.5l1-1"/></svg>',
		moon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M13.2 9.7A5.4 5.4 0 0 1 6.3 2.8a5.5 5.5 0 1 0 6.9 6.9Z"/></svg>',
		grid: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>',
		minus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9"/></svg>',
		plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>',
		left: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>',
		right: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5"/></svg>',
		back: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8H3.4M7.4 4 3.4 8l4 4"/></svg>',
		expand: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.6 2.4h4v4M6.4 13.6h-4v-4M13.6 2.4 9.2 6.8M2.4 13.6l4.4-4.4"/></svg>',
		ask: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 3.2h11v7.4H7.2L4.4 13v-2.4H2.5z"/></svg>',
		file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.2 2.4h4.4v4.4M13.6 2.4 8 8M6.6 3.4H2.4v10.2h10.2V9.4"/></svg>',
		warn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2.2 14.2 13H1.8z"/><path d="M8 6.4v3M8 11.2v.2" stroke-linecap="round"/></svg>',
		both: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="5.6"/><path d="M8 2.4a5.6 5.6 0 0 1 0 11.2Z" fill="currentColor" stroke="none"/></svg>',
	};

	const fmt = (template: string, ...args: (string | number)[]): string => template.replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
	function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
		const node = doc.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}
	function icon(name: string): HTMLElement {
		const node = el('span', 'vg-i');
		node.innerHTML = ICONS[name] ?? '';
		node.setAttribute('aria-hidden', 'true');
		return node;
	}
	function button(label: string, className: string, iconName: string | undefined, run: () => void, iconOnly = false): HTMLButtonElement {
		const node = el('button', `vg-btn${className ? ` ${className}` : ''}${iconOnly ? ' icon' : ''}`);
		node.type = 'button';
		if (iconName) {
			node.append(icon(iconName));
		}
		if (iconOnly) {
			node.setAttribute('aria-label', label);
			node.title = label;
		} else {
			node.append(doc.createTextNode(label));
		}
		node.addEventListener('click', event => {
			event.preventDefault();
			run();
		});
		return node;
	}
	const refreshers: (() => void)[] = [];
	function segmented(items: readonly { readonly id: string; readonly label: string; readonly icon?: string }[], current: () => string, pick: (id: string) => void): HTMLElement {
		const group = el('div', 'vg-seg');
		group.setAttribute('role', 'group');
		const buttons = items.map(item => {
			const node = el('button');
			node.type = 'button';
			if (item.icon) {
				node.append(icon(item.icon));
			}
			node.append(doc.createTextNode(item.label));
			node.addEventListener('click', () => pick(item.id));
			group.append(node);
			return { node, id: item.id };
		});
		const refresh = () => buttons.forEach(entry => entry.node.setAttribute('aria-pressed', String(entry.id === current())));
		refreshers.push(refresh);
		refresh();
		return group;
	}
	const variantIcon = (variant: IScreenVariant | undefined) => variant?.theme === 'dark' ? 'moon' : variant?.theme === 'light' ? 'sun' : undefined;
	const variantOf = (id: string) => variants.find(variant => variant.id === id);

	const state = { filter: 'all', size: 1, detail: -1, detailVariant: 'all' };
	const SIZES = [0.72, 1, 1.45];

	function shotFigure(screen: IScreenData, shot: IScreenShotData, tagged: boolean, interactive: boolean, open?: () => void): HTMLElement {
		const node = el(interactive ? 'button' : 'div', 'sc-shot') as HTMLElement;
		if (node instanceof win.HTMLButtonElement) {
			node.type = 'button';
		}
		node.dataset.kind = data.kind;
		const variant = variantOf(shot.variant);
		node.setAttribute('aria-label', `${screen.name}${variant ? ` (${variant.label})` : ''}`);
		const frame = el('div', `sc-frame ${data.kind}`);
		const urlBar = data.kind === 'desktop' && !!screen.detail;
		if (urlBar) {
			const url = el('div', 'sc-url');
			url.append(el('i'), el('i'), el('i'), el('span', undefined, screen.detail));
			if (tagged && variant) {
				url.append(el('b', 'sc-url-tag', variant.label));
			}
			frame.append(url);
		}
		const img = el('img');
		img.decoding = 'async';
		img.alt = node.getAttribute('aria-label') ?? '';
		img.width = shot.width;
		img.height = shot.height;
		img.src = shot.src;
		img.draggable = false;
		frame.append(img);
		if (tagged && variant && !urlBar) {
			node.append(el('span', 'sc-tag', variant.label));
		}
		node.append(frame);
		if (open) {
			node.addEventListener('click', open);
		}
		return node;
	}

	function caption(screen: IScreenData, index: number): HTMLElement {
		const cap = el('div', 'sc-cap');
		const names = el('div', 'sc-names');
		names.append(el('div', 'sc-name', screen.name));
		if (screen.detail && data.kind !== 'desktop') {
			names.append(el('div', 'sc-detail', screen.detail));
		}
		cap.append(el('span', 'sc-num', String(index + 1)), names);
		return cap;
	}

	function note(screen: IScreenData): HTMLElement | undefined {
		if (!screen.note) {
			return undefined;
		}
		const node = el('div', 'sc-note');
		node.append(icon('warn'), el('span', undefined, screen.note));
		return node;
	}

	//#region Header and grid

	const head = el('header', 'vg-head');
	const heading = el('div', 'vg-heading');
	heading.append(el('h2', 'vg-title', data.title));
	if (data.subtitle) {
		heading.append(el('p', 'vg-sub', data.subtitle));
	}
	const tools = el('div', 'vg-tools');
	if (variants.length > 1) {
		tools.append(segmented([{ id: 'all', label: S.all, icon: 'grid' }, ...variants.map(variant => ({ id: variant.id, label: variant.label, icon: variantIcon(variant) }))], () => state.filter, id => {
			state.filter = id;
			renderGrid();
		}));
	}
	const smaller = button(S.smaller, '', 'minus', () => resize(-1), true);
	const larger = button(S.larger, '', 'plus', () => resize(1), true);
	const sizes = el('div', 'vg-bar');
	sizes.append(smaller, larger);
	tools.append(sizes);
	head.append(heading, tools);

	const grid = el('div', 'vg-grid');
	grid.style.alignItems = 'stretch';
	function minWidth(count: number): number {
		const per = data.kind === 'phone' ? 140 : data.kind === 'tablet' ? 190 : data.kind === 'image' ? 220 : 300;
		return Math.round(per * SIZES[state.size] * count + 8 * (count - 1) + 22);
	}
	function resize(delta: number): void {
		state.size = Math.max(0, Math.min(SIZES.length - 1, state.size + delta));
		smaller.disabled = state.size === 0;
		larger.disabled = state.size === SIZES.length - 1;
		renderGrid();
	}
	function renderGrid(): void {
		refreshers.forEach(refresh => refresh());
		const shown = state.filter === 'all' ? variants.map(variant => variant.id) : [state.filter];
		grid.style.setProperty('--vg-min', `${minWidth(Math.min(shown.length, Math.max(1, ...screens.map(screen => screen.shots.filter(shot => shown.includes(shot.variant)).length))))}px`);
		grid.style.setProperty('--sc-phone', `${Math.round(240 * SIZES[state.size])}px`);
		grid.style.setProperty('--sc-tablet', `${Math.round(340 * SIZES[state.size])}px`);
		grid.replaceChildren();
		screens.forEach((screen, index) => {
			const shots = screen.shots.filter(shot => shown.includes(shot.variant));
			if (!shots.length) {
				return;
			}
			const card = el('article', 'vg-card sc-card');
			const row = el('div', 'sc-shots');
			for (const shot of shots) {
				row.append(shotFigure(screen, shot, shots.length > 1, true, () => openDetail(index, state.filter === 'all' ? 'all' : shot.variant)));
			}
			card.append(row, caption(screen, index));
			const warning = note(screen);
			if (warning) {
				card.append(warning);
			}
			grid.append(card);
		});
	}

	let failures: HTMLElement | undefined;
	if (data.failures.length) {
		failures = el('div', 'sc-failures');
		const title = el('div', 'sc-failures-title');
		title.append(icon('warn'), doc.createTextNode(`${S.notCaptured} (${data.failures.length})`));
		const list = el('ul');
		for (const failure of data.failures) {
			const item = el('li');
			// allow-any-unicode-next-line
			item.append(el('b', undefined, failure.name), doc.createTextNode(` — ${failure.reason}`));
			list.append(item);
		}
		failures.append(title, list);
	}

	//#endregion

	//#region Detail

	let detail: HTMLElement | undefined;
	function buildDetail(index: number): HTMLElement {
		const screen = screens[index];
		const node = el('section', 'sc-detail-view');
		node.tabIndex = -1;
		node.setAttribute('aria-label', screen.name);
		// One row: moving between screens on the left, what to do with this one on the right.
		const bar = el('div', 'vg-bar');
		const title = el('div', 'vg-bar-title');
		title.append(el('span', 'sc-num', String(index + 1)), el('span', 'vg-text', screen.name), el('span', 'vg-count', `${index + 1} / ${screens.length}`));
		const prev = button(S.previous, '', 'left', () => step(-1), true);
		const next = button(S.next, '', 'right', () => step(1), true);
		prev.disabled = next.disabled = screens.length < 2;
		bar.append(button(S.allScreens, '', 'back', closeDetail), prev, next, title);
		const shots = screen.shots.filter(shot => state.detailVariant === 'all' || shot.variant === state.detailVariant);
		const shown = shots.length ? shots : screen.shots.slice(0, 1);
		const labels = shown.map(shot => variantOf(shot.variant)?.label ?? '').filter(Boolean).join(', ');
		const path = shown.find(shot => shot.path)?.path;
		const actions = el('div', 'vg-bar sc-actions');
		const available = variants.filter(variant => screen.shots.some(shot => shot.variant === variant.id));
		if (available.length > 1) {
			actions.append(segmented([...available.map(variant => ({ id: variant.id, label: variant.label, icon: variantIcon(variant) })), { id: 'all', label: S.sideBySide, icon: 'both' }], () => state.detailVariant, id => {
				state.detailVariant = id;
				openDetail(state.detail, id);
			}));
		}
		actions.append(button(S.ask, '', 'ask', () => volt?.prompt(fmt(S.askPrompt, screen.name, labels))));
		if (path) {
			actions.append(button(S.openFile, '', 'file', () => volt?.open(`volt://file/${encodeURI(path)}`), true));
		}
		actions.append(button(S.fullscreen, '', 'expand', () => volt?.fullscreen(true), true));
		bar.append(actions);
		const stage = el('div', 'sc-stage');
		const row = el('div', 'sc-shots');
		for (const shot of shown) {
			const figure = el('div');
			figure.style.flex = '1 1 0';
			figure.style.minWidth = '0';
			figure.style.display = 'flex';
			figure.style.flexDirection = 'column';
			figure.style.alignItems = 'center';
			const shotNode = shotFigure(screen, shot, false, false);
			shotNode.style.width = '100%';
			figure.append(shotNode);
			if (shown.length > 1) {
				figure.append(el('div', 'sc-variant-label', variantOf(shot.variant)?.label ?? ''));
			}
			row.append(figure);
		}
		stage.append(row);
		node.append(bar, stage);
		const detailLine = screen.detail && data.kind !== 'desktop' ? el('div', 'sc-detail', screen.detail) : undefined;
		if (detailLine) {
			node.append(detailLine);
		}
		const warning = note(screen);
		if (warning) {
			node.append(warning);
		}
		const files = shown.map(shot => shot.path).filter(Boolean).join(', ');
		volt?.setContext(fmt(S.lookingAt, index + 1, screen.name, labels || data.title, files));
		return node;
	}

	function openDetail(index: number, variant?: string): void {
		state.detail = (index + screens.length) % screens.length;
		if (variant) {
			state.detailVariant = variant;
		}
		grid.hidden = true;
		tools.hidden = true;
		if (failures) {
			failures.hidden = true;
		}
		detail?.remove();
		detail = buildDetail(state.detail);
		root!.append(detail);
		detail.focus({ preventScroll: true });
	}

	function closeDetail(): void {
		state.detail = -1;
		detail?.remove();
		detail = undefined;
		grid.hidden = false;
		tools.hidden = false;
		if (failures) {
			failures.hidden = false;
		}
	}

	function step(delta: number): void {
		if (state.detail >= 0 && screens.length > 1) {
			openDetail(state.detail + delta);
		}
	}

	doc.addEventListener('keydown', event => {
		if (state.detail < 0) {
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			closeDetail();
		} else if (event.key === 'ArrowLeft') {
			step(-1);
		} else if (event.key === 'ArrowRight') {
			step(1);
		}
	});

	//#endregion

	root.append(head, grid);
	if (failures) {
		root.append(failures);
	}
	resize(0);
}

//#endregion

//#region Pages

/** JSON that cannot end its `<script>` early. */
function jsonForScript(value: unknown): string {
	return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** A function's source as a script body: nothing in it can end the `<script>`. */
function scriptSource(fn: (...args: never[]) => unknown): string {
	return fn.toString().replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

function galleryPage(css: string, data: unknown, run: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${css}</style></head><body><div id="volt-gallery" class="vg"></div><script type="application/json" id="volt-gallery-data">${jsonForScript(data)}</script><script>${run}</script></body></html>`;
}

/** The mockups gallery page (Volt wraps it with the theme and bridge when it is shown). */
export function buildMockupsPage(data: IMockupsPageData): string {
	return galleryPage(MOCKUPS_CSS, data, `(${scriptSource(mockupsRuntime)})(window, ${scriptSource(mockupDocument)});`);
}

/** The screens gallery page (Volt wraps it with the theme and bridge when it is shown). */
export function buildScreensPage(data: IScreensPageData): string {
	return galleryPage(SCREENS_CSS, data, `(${scriptSource(screensRuntime)})(window);`);
}

//#endregion
