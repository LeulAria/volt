/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a person sees when a film's page is opened: the film, playing in real time with its sound, over a
// panel laid out like VS Code's own. The transport; a timeline with a ruler and tracks for the beats the
// code names (hook, escalation, proof, end), frames, movement and sound; Checks, which read like the
// Problems panel and judge the film by the film guide's numbers; and Notes pinned on a moment, sent to the
// agent that made the film or kept with the chat's comments. Edit inspects what is on the frame and changes
// it by hand (volt/edits.js): move, reword, recolour, hide, retime a beat, cut a stretch, set the look and
// the sound. The line at the bottom asks the agent for a change to whatever is selected. The page can be
// opened at a second: ?t=4.2.

import { cleanEdits, describeEdits, LOOK, pageEdits, toEdited, toSource } from 'volt/edits.js';
import { createList, createTree } from 'volt/list.js';
import { mix } from 'volt/sound.js';
import { beatsOf, judge, readFilm, readSound } from 'volt/review.js';

const CODICON = new URL('../fonts/codicon.ttf', import.meta.url).href;
const ICON = {
	play: 0xeb2c, pause: 0xead1, prev: 0xeab5, next: 0xeab6, down: 0xeab4, right: 0xeab6, mute: 0xeb24, sound: 0xeb75,
	comment: 0xea6b, discuss: 0xeac7, loop: 0xea77, guides: 0xebeb, panel: 0xebf2, panelOff: 0xec01, full: 0xeb4c, normal: 0xeb4d,
	mobile: 0xeadb, pass: 0xeba4, warning: 0xea6c, error: 0xea87, info: 0xea74, close: 0xea76, refresh: 0xeb37, send: 0xec0f, trash: 0xea81,
	inspect: 0xebd1, layers: 0xebd2, save: 0xeb4b, undo: 0xeae2, redo: 0xebb0, eye: 0xea70, eyeClosed: 0xeae7, text: 0xeb8d, image: 0xeaea, video: 0xead9, html: 0xeb7f, drawing: 0xea73, history: 0xea82, clear: 0xeabf,
};
const glyph = name => `<i class="ci" aria-hidden="true">&#x${ICON[name].toString(16)};</i>`;

const BAR = 35, TIMELINE = 152, TABS = 35, ASK = 45, BODY = 226;

const STYLE = `
	@font-face { font-family: codicon; src: url('${CODICON}') format('truetype'); font-display: block }
	/* The workbench's own colors: Volt serves the window's theme as /~theme.css. These stand in outside Volt. */
	:root {
		--fg: var(--vscode-foreground, #cccccc); --muted: var(--vscode-descriptionForeground, #9d9d9d); --icon: var(--vscode-icon-foreground, #c5c5c5);
		--bg: var(--vscode-editor-background, #1f1f1f); --panel: var(--vscode-panel-background, #181818); --line: var(--vscode-panel-border, #2b2b2b);
		--focus: var(--vscode-focusBorder, #0078d4); --accent: var(--vscode-charts-blue, #3794ff);
		--hover: var(--vscode-list-hoverBackground, #2a2d2e); --select: var(--vscode-list-activeSelectionBackground, #04395e); --select-fg: var(--vscode-list-activeSelectionForeground, #ffffff);
		--toolbar: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, .31)); --on: var(--vscode-inputOption-activeBackground, rgba(36, 137, 219, .5));
		--field: var(--vscode-input-background, #313131); --field-line: var(--vscode-input-border, #3c3c3c); --field-fg: var(--vscode-input-foreground, #cccccc); --hint: var(--vscode-input-placeholderForeground, #989898);
		--head: var(--vscode-sideBarSectionHeader-background, #181818); --head-fg: var(--vscode-sideBarSectionHeader-foreground, #cccccc);
		--widget: var(--vscode-editorHoverWidget-background, #202020); --widget-line: var(--vscode-editorHoverWidget-border, #454545);
		--badge: var(--vscode-badge-background, #616161); --badge-fg: var(--vscode-badge-foreground, #f8f8f8);
		--ok: var(--vscode-testing-iconPassed, #73c991); --warn: var(--vscode-editorWarning-foreground, #cca700); --err: var(--vscode-editorError-foreground, #f14c4c); --info: var(--vscode-editorInfo-foreground, #3794ff);
		--shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, .36));
		--font: var(--volt-font, -apple-system, BlinkMacSystemFont, 'Segoe WPC', 'Segoe UI', system-ui, Ubuntu, 'Droid Sans', sans-serif);
	}
	html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg); overflow: hidden; font: 13px/1.4 var(--font); -webkit-font-smoothing: antialiased }
	.ci { font: normal normal normal 16px/1 codicon; display: inline-block; text-decoration: none; text-rendering: auto; text-align: center; user-select: none; -webkit-user-select: none; flex: none }
	button, input, textarea { font: inherit; color: inherit }

	.vp-stage { position: fixed; left: 0; right: 0; top: 0; bottom: var(--vp-bottom); display: grid; place-items: center; overflow: hidden; background: var(--bg) }
	.vp-stage canvas { max-width: 100%; max-height: 100%; width: auto !important; height: auto !important; object-fit: contain }
	.vp-over { position: absolute; pointer-events: none }
	.vp-over.inspecting { pointer-events: auto; cursor: default }
	.vp-over.inspecting.onlayer { cursor: move }
	.vp-over.noting { pointer-events: auto; cursor: crosshair }
	.vp-pick { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none }
	.vp-pick polygon { fill: none; stroke: #3794ff; stroke-width: 1px; vector-effect: non-scaling-stroke }
	.vp-pick polygon.over { stroke: #3794ff; stroke-opacity: .6; stroke-dasharray: 3 2 }
	.vp-guides { position: absolute; inset: 0; display: none }
	.vp-guides.on { display: block }
	.vp-guides i { position: absolute; border: 1px dashed rgba(255, 255, 255, .32) }
	.vp-guides b { position: absolute; background: rgba(255, 255, 255, .2) }
	.vp-pin { position: absolute; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%; background: #3794ff; color: #fff; display: grid; place-items: center; font-size: 11px; font-weight: 600; box-shadow: 0 0 0 1px rgba(0, 0, 0, .5); pointer-events: auto; cursor: pointer }
	.vp-pin.kept { background: var(--badge); color: var(--badge-fg) }
	.vp-feed { position: absolute; right: 12px; top: 12px; display: none; border-radius: 4px; overflow: hidden; border: 1px solid var(--widget-line); box-shadow: var(--shadow) }
	.vp-feed.on { display: block }
	.vp-feed canvas { display: block }
	.vp-feed span { position: absolute; left: 6px; bottom: 5px; font-size: 11px; color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, .8) }
	.vp-hint { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); background: var(--widget); border: 1px solid var(--widget-line); border-radius: 4px; padding: 4px 8px; font-size: 12px; box-shadow: var(--shadow); display: none; white-space: nowrap }
	.vp-over.noting .vp-hint { display: block }

	/* A note, laid out like the editor's comment widget. */
	.vp-widget { position: absolute; width: 320px; background: var(--widget); border: 1px solid var(--widget-line); border-radius: 4px; box-shadow: var(--shadow); display: none; pointer-events: auto; z-index: 3; overflow: hidden }
	.vp-widget.on { display: block }
	.vp-widget header { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 4px 0 10px; border-bottom: 1px solid var(--line) }
	.vp-widget header .ci { color: var(--icon) }
	.vp-widget header b { font-weight: 600 }
	.vp-widget header span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
	.vp-widget .body { padding: 8px 10px 10px }
	.vp-quote { padding: 0 0 8px; color: var(--muted); font-size: 12px; line-height: 1.45 }
	.vp-widget textarea { box-sizing: border-box; width: 100%; min-height: 60px; resize: vertical; background: var(--field); color: var(--field-fg); border: 1px solid var(--field-line); border-radius: 2px; padding: 4px 6px; outline: none; line-height: 18px }
	.vp-widget textarea:focus { border-color: var(--focus) }
	.vp-widget textarea::placeholder { color: var(--hint) }
	.vp-widget footer { display: flex; align-items: center; gap: 6px; margin-top: 8px }
	.vp-widget footer small { color: var(--muted); margin-right: auto; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }

	/* Icon actions and the outlined button, as in the workbench's title bars. */
	.vp-icon { all: unset; box-sizing: border-box; width: 22px; height: 22px; border-radius: 5px; display: inline-grid; place-items: center; color: var(--icon); cursor: pointer; flex: none }
	.vp-icon:hover { background: var(--toolbar) }
	.vp-icon.on { background: var(--on); color: var(--fg) }
	.vp-icon[disabled] { opacity: .4; pointer-events: none }
	.vp-icon:focus-visible, .vp-out:focus-visible, .vp-tab:focus-visible, .vp-speed:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px }
	.vp-out { all: unset; box-sizing: border-box; height: 22px; padding: 0 8px 0 6px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid color-mix(in srgb, var(--fg) 22%, transparent); border-radius: 4px; color: var(--fg); font-size: 12px; cursor: pointer; white-space: nowrap; flex: none }
	.vp-out:hover { background: var(--toolbar); border-color: color-mix(in srgb, var(--fg) 32%, transparent) }
	.vp-out .ci { font-size: 14px; color: var(--icon) }

	.vp-sash { position: fixed; left: 0; right: 0; height: 4px; margin-bottom: -2px; cursor: ns-resize; z-index: 5; transition: background-color .1s .3s }
	.vp-sash:hover, .vp-sash.dragging { background: var(--vscode-sash-hoverBorder, var(--focus)) }
	.vp-panel { position: fixed; left: 0; right: 0; bottom: 0; height: var(--vp-bottom); background: var(--panel); border-top: 1px solid var(--line); box-sizing: border-box; display: flex; flex-direction: column; user-select: none; -webkit-user-select: none }
	.vp-transport { height: ${BAR}px; flex: none; display: flex; align-items: center; gap: 4px; padding: 0 8px; box-sizing: border-box }
	.vp-time { font-variant-numeric: tabular-nums; font-size: 12px; margin: 0 8px 0 4px; white-space: nowrap; flex: none }
	.vp-time span { color: var(--muted) }
	.vp-now { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto }
	.vp-spacer { flex: 1 0 0; min-width: 0 }
	.vp-sep { width: 1px; height: 16px; background: var(--line); margin: 0 4px; flex: none }
	.vp-speed { all: unset; box-sizing: border-box; height: 22px; min-width: 22px; padding: 0 4px; border-radius: 5px; font-size: 12px; line-height: 22px; text-align: center; color: var(--icon); cursor: pointer; font-variant-numeric: tabular-nums; flex: none }
	.vp-speed:hover { background: var(--toolbar) }
	.vp-mini { flex: 1; position: relative; height: 22px; margin: 0 10px; cursor: pointer; display: none; min-width: 60px }
	.vp-panel.closed .vp-mini { display: block }
	.vp-panel.closed .vp-now, .vp-panel.closed .vp-spacer { display: none }
	.vp-mini i { position: absolute; left: 0; right: 0; top: 10px; height: 2px; background: color-mix(in srgb, var(--fg) 18%, transparent) }
	.vp-mini i + i { right: auto; background: var(--fg) }

	.vp-timeline { height: ${TIMELINE}px; flex: none; display: grid; grid-template-columns: 72px minmax(0, 1fr); border-top: 1px solid var(--line); font-size: 11px }
	.vp-panel.closed .vp-timeline, .vp-panel.closed .vp-tabs, .vp-panel.closed .vp-body, .vp-panel.closed .vp-ask { display: none }
	.vp-gutter, .vp-track { display: grid; grid-template-rows: 22px 22px 44px minmax(0, 1fr) minmax(0, 1fr) }
	.vp-gutter { border-right: 1px solid var(--line); color: var(--muted) }
	.vp-gutter div { display: flex; align-items: center; padding: 0 10px; white-space: nowrap }
	.vp-gutter div + div, .vp-track > canvas + *, .vp-track > .vp-beats + canvas { box-shadow: inset 0 1px 0 var(--line) }
	.vp-track { position: relative; cursor: default; overflow: hidden }
	.vp-track > canvas, .vp-track > .vp-beats { position: relative; width: 100%; height: 100%; min-height: 0; display: block }
	.vp-beat { position: absolute; top: 3px; bottom: 2px; box-sizing: border-box; border-radius: 2px; line-height: 17px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; cursor: pointer; color: var(--fg); background: color-mix(in srgb, var(--tone) 24%, transparent) }
	.vp-beat.named { padding: 0 4px }
	.vp-beat span { margin-left: 5px; color: var(--muted) }
	.vp-beat:hover { background: color-mix(in srgb, var(--tone) 34%, transparent) }
	.vp-beat.selected { outline: 1px solid var(--tone); outline-offset: -1px }
	.vp-grip { position: absolute; top: 3px; bottom: 2px; width: 9px; margin-left: -4px; cursor: ew-resize; z-index: 2 }
	.vp-grip::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 2px; background: transparent }
	.vp-grip:hover::after { background: var(--fg) }
	.vp-join { position: absolute; top: 22px; bottom: 0; width: 0; border-left: 1px dashed var(--err); pointer-events: none }
	.vp-empty { position: absolute; inset: 0; display: flex; align-items: center; color: var(--muted); padding: 0 6px; overflow: hidden; white-space: nowrap }
	.vp-range { position: absolute; top: 0; bottom: 0; background: color-mix(in srgb, var(--accent) 14%, transparent); box-sizing: border-box; border: solid var(--accent); border-width: 0 1px; pointer-events: none; display: none }
	.vp-edge { position: absolute; top: 0; bottom: 0; width: 9px; margin-left: -4px; cursor: ew-resize; z-index: 3; display: none }
	.vp-edge::after { content: ''; position: absolute; left: 3px; top: 0; bottom: 0; width: 3px; background: transparent }
	.vp-edge:hover::after, .vp-edge.dragging::after { background: var(--accent) }
	.vp-track canvas:not(.ruler) { cursor: text }
	.vp-track .ruler { cursor: ew-resize }
	.vp-head { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--fg); pointer-events: none }
	.vp-head::before { content: ''; position: absolute; top: 0; left: -4px; border: 4.5px solid transparent; border-top: 6px solid var(--fg); border-bottom: 0 }
	.vp-hovertime { position: absolute; top: 0; bottom: 0; width: 1px; background: color-mix(in srgb, var(--fg) 25%, transparent); pointer-events: none; display: none }
	.vp-track:hover .vp-hovertime { display: block }

	/* The view switcher, as over the terminal and problems. */
	.vp-tabs { height: ${TABS}px; flex: none; display: flex; align-items: center; padding: 0 8px 0 0; border-top: 1px solid var(--line); gap: 4px; box-sizing: border-box }
	.vp-tab { all: unset; position: relative; box-sizing: border-box; height: ${TABS - 1}px; padding: 0 10px; display: inline-flex; align-items: center; gap: 6px; font-size: 11px; text-transform: uppercase; color: var(--vscode-panelTitle-inactiveForeground, var(--muted)); cursor: pointer }
	.vp-tab:hover { color: var(--vscode-panelTitle-activeForeground, var(--fg)) }
	.vp-tab.on { color: var(--vscode-panelTitle-activeForeground, var(--fg)) }
	.vp-tab.on::after { content: ''; position: absolute; left: 10px; right: 10px; bottom: 4px; height: 1px; background: var(--vscode-panelTitle-activeBorder, var(--fg)) }
	.vp-badge { min-width: 16px; height: 16px; box-sizing: border-box; padding: 0 4px; border-radius: 8px; background: var(--badge); color: var(--badge-fg); font-size: 10px; line-height: 16px; text-align: center }
	.vp-badge:empty { display: none }
	.vp-status { color: var(--muted); font-size: 12px; margin-right: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0 }
	.vp-changes { display: none; align-items: center; gap: 4px; flex: none } .vp-changes.on { display: inline-flex }

	.vp-body { flex: 1; min-height: 0; outline: none; border-top: 1px solid var(--line); position: relative }
	.vp-view { position: absolute; inset: 0; display: none }
	.vp-view.on { display: block }
	.vp-view.edit.on { display: grid; grid-template-columns: minmax(150px, 38%) minmax(0, 1fr) }
	.vp-view.edit.plain { grid-template-columns: minmax(0, 1fr) }
	.vp-left { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--line) }
	.vp-left .vp-pane { display: flex; flex-direction: column; min-height: 0; flex: 1 }
	.vp-left .in { flex: 1; min-height: 0 }
	.vp-right { min-height: 0; overflow-y: auto }
	.vp-right::-webkit-scrollbar { width: 10px }
	.vp-right:hover::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background, rgba(121, 121, 121, .4)) }
	.vp-right:hover::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground, rgba(100, 100, 100, .7)) }

	/* Panes, with the section headers of the side bar. */
	.vp-pane + .vp-pane { border-top: 1px solid var(--line) }
	.vp-pane > header { height: 22px; display: flex; align-items: center; padding-right: 8px; position: sticky; top: 0; z-index: 1; background: var(--head); color: var(--head-fg); font-size: 11px; font-weight: 700; text-transform: uppercase; cursor: pointer; outline: none; white-space: nowrap }
	.vp-pane > header:focus-visible { outline: 1px solid var(--focus); outline-offset: -1px }
	.vp-pane > header > .ci { margin: 0 2px; color: var(--icon) }
	.vp-pane.shut > header > .ci { transform: rotate(-90deg) }
	.vp-pane.shut > .in { display: none }
	.vp-pane > header .vp-icon { width: 20px; height: 20px; visibility: hidden }
	.vp-pane:hover > header .vp-icon, .vp-pane:focus-within > header .vp-icon { visibility: visible }
	.vp-pane > header .vp-spacer { min-width: 8px }

	/* Rows: VS Code's list draws hover, focus and selection; this lays out what is in them. */
	.vp-list { height: 100%; overflow: hidden }
	.vp-list .monaco-list-row { font-size: 13px }
	.vp-row { display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 12px 0 8px; box-sizing: border-box; width: 100%; white-space: nowrap; min-width: 0 }
	.vp-left .vp-row, .vp-pane .vp-row { padding-left: 20px }
	.monaco-tl-contents { overflow: hidden } .monaco-tl-contents .vp-row { padding-left: 4px }
	.vp-row.away { opacity: .6 }
	.vp-row.off .lb { text-decoration: line-through }
	.vp-row .st { flex: none; color: var(--icon); display: grid; place-items: center }
	.vp-row .st.ok { color: var(--ok) } .vp-row .st.warn { color: var(--warn) } .vp-row .st.problem { color: var(--err) } .vp-row .st.info { color: var(--info) }
	.vp-row .lb { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; min-width: 0 }
	.vp-row .lb.fix { flex: none }
	.vp-row .ds { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 0 }
	.vp-row .tm { color: var(--muted); font-variant-numeric: tabular-nums; flex: none; font-size: 12px }
	.vp-row .act { display: none; flex: none }
	.vp-row .act .vp-icon { width: 20px; height: 20px }
	.monaco-list-row:hover .act, .monaco-list-row.focused .act { display: flex }
	.monaco-list-row:hover .act:not(:empty) + .tm, .monaco-list-row.focused .act:not(:empty) + .tm { display: none }
	.vp-row .edited { width: 6px; height: 6px; border-radius: 50%; background: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d); flex: none }
	.vp-row.why { height: auto; display: block; white-space: normal; color: var(--muted); font-size: 12px; line-height: 18px; padding: 2px 12px 4px 22px }
	.monaco-tl-twistie.codicon { font: normal normal normal 16px/22px codicon; color: var(--icon) }
	.codicon-tree-item-expanded::before { content: '\\eab4' }
	.vp-num { min-width: 16px; height: 16px; border-radius: 8px; background: #3794ff; color: #fff; font-size: 10px; line-height: 16px; text-align: center; flex: none; font-weight: 600 }
	.vp-num.kept { background: var(--badge); color: var(--badge-fg) }
	.vp-placeholder { padding: 8px 20px; color: var(--muted); font-size: 13px; line-height: 1.5 }
	.vp-pane .vp-placeholder { padding: 4px 12px 10px 20px }

	/* Properties: a name, then its control and value. */
	.vp-props { padding: 4px 0 8px }
	.vp-prop { display: flex; align-items: center; gap: 8px; min-height: 26px; padding: 0 12px 0 20px; font-size: 12px }
	.vp-prop > label, .vp-prop > .k { flex: 0 0 66px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
	.vp-prop > .k.changed { color: var(--fg) }
	.vp-field { box-sizing: border-box; background: var(--field); color: var(--field-fg); border: 1px solid var(--field-line); border-radius: 2px; height: 22px; padding: 0 6px; font-size: 12px; outline: none; min-width: 0; flex: 1 1 0; font-variant-numeric: tabular-nums }
	.vp-field:focus { border-color: var(--focus) }
	.vp-field.short { flex: 0 0 50px; text-align: right }
	.vp-axis { display: flex; align-items: center; flex: 1 1 0; min-width: 0; height: 22px; box-sizing: border-box; background: var(--field); border: 1px solid var(--field-line); border-radius: 2px }
	.vp-axis:focus-within { border-color: var(--focus) }
	.vp-axis span { padding: 0 0 0 6px; color: var(--muted); font-size: 11px; cursor: ew-resize }
	.vp-axis .vp-field { background: none; border: 0; height: 20px; text-align: right }
	.vp-swatch { width: 22px; height: 22px; box-sizing: border-box; padding: 0; border: 1px solid var(--field-line); border-radius: 2px; background: none; cursor: pointer; flex: none; outline: none }
	.vp-swatch::-webkit-color-swatch-wrapper { padding: 0 } .vp-swatch::-webkit-color-swatch { border: 0; border-radius: 1px }
	.vp-slide { -webkit-appearance: none; appearance: none; flex: 1 1 0; min-width: 40px; height: 22px; background: transparent; margin: 0; outline: none; cursor: pointer }
	.vp-slide::-webkit-slider-runnable-track { height: 2px; background: linear-gradient(to right, color-mix(in srgb, var(--fg) 55%, transparent) var(--at), color-mix(in srgb, var(--fg) 15%, transparent) var(--at)) }
	.vp-slide::-webkit-slider-thumb { -webkit-appearance: none; width: 4px; height: 12px; margin-top: -5px; border-radius: 1px; background: var(--fg); border: 0 }
	.vp-slide:focus-visible::-webkit-slider-thumb { outline: 1px solid var(--focus); outline-offset: 1px }

	/* The line to the agent: one input box with its actions in it. */
	.vp-ask { flex: none; box-sizing: border-box; border-top: 1px solid var(--line); padding: 8px }
	.vp-ask .box { display: flex; align-items: flex-end; gap: 4px; min-height: 28px; box-sizing: border-box; background: var(--field); border: 1px solid var(--field-line); border-radius: 4px; padding: 2px 3px 2px 4px }
	.vp-ask .box:focus-within { border-color: var(--focus) }
	.vp-ask textarea { flex: 1; min-width: 60px; height: 22px; max-height: 90px; box-sizing: border-box; resize: none; background: none; border: 0; outline: none; color: var(--field-fg); line-height: 18px; padding: 2px 4px }
	.vp-ask textarea::placeholder { color: var(--hint) }
	.vp-chip { flex: none; max-width: 40%; height: 18px; margin: 2px 0; box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px; padding: 0 5px 0 3px; border-radius: 4px; border: 1px solid var(--vscode-chat-requestBorder, var(--field-line)); font-size: 12px; white-space: nowrap; overflow: hidden; font-variant-numeric: tabular-nums }
	.vp-chip .ci { font-size: 14px; color: var(--icon) } .vp-chip span { overflow: hidden; text-overflow: ellipsis }

	kbd { font: 11px var(--font); background: var(--vscode-keybindingLabel-background, rgba(128, 128, 128, .17)); color: var(--vscode-keybindingLabel-foreground, var(--fg)); border: 1px solid var(--vscode-keybindingLabel-border, rgba(51, 51, 51, .6)); border-radius: 3px; padding: 1px 4px }
	.vp-hover { position: fixed; z-index: 9; background: var(--widget); border: 1px solid var(--widget-line); border-radius: 4px; box-shadow: var(--shadow); padding: 3px 8px; font-size: 12px; display: none; white-space: nowrap; pointer-events: none }
	.vp-hover.on { display: block }
	.vp-hover kbd { margin-left: 8px }
`;

const label = at => `${Math.floor(at / 60)}:${(at % 60).toFixed(2).padStart(5, '0')}`;
const short = at => `${Math.floor(at / 60)}:${(at % 60).toFixed(1).padStart(4, '0')}`;
const escape = text => String(text ?? '').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
/** A role's color, from the theme's charts. */
const TONES = { hook: 'var(--vscode-charts-yellow, #cca700)', escalation: 'var(--vscode-charts-orange, #d18616)', proof: 'var(--vscode-charts-green, #89d185)', end: 'var(--vscode-charts-purple, #b180d7)' };

export function mount(film) {
	const params = new URLSearchParams(location.search);
	const editing = !params.has('bare');
	const style = document.createElement('style');
	style.textContent = STYLE;
	document.head.append(style);
	const theme = document.createElement('link');
	theme.rel = 'stylesheet';
	theme.href = '/~theme.css';
	theme.onload = () => { tones.clear(); paint(); };
	document.head.append(theme);
	const lists = document.createElement('link');
	lists.rel = 'stylesheet';
	lists.href = new URL('list.css', import.meta.url).href;
	document.head.append(lists);
	let d = film.duration;

	const stage = document.createElement('div');
	stage.className = 'vp-stage';
	if (film.canvas) { stage.append(film.canvas); }
	const over = document.createElement('div');
	over.className = 'vp-over';
	over.innerHTML = `<div class="vp-guides"><i style="inset:5%"></i><i style="inset:10%"></i><b style="left:33.333%;top:0;bottom:0;width:1px"></b><b style="left:66.666%;top:0;bottom:0;width:1px"></b><b style="top:33.333%;left:0;right:0;height:1px"></b><b style="top:66.666%;left:0;right:0;height:1px"></b></div>
		<div class="vp-feed"><canvas></canvas><span>Feed size</span></div><svg class="vp-pick" preserveAspectRatio="none"><polygon class="over"/><polygon class="on"/></svg><div class="vp-pins"></div><div class="vp-hint">Click where the change goes, or press Enter for the whole frame. Esc cancels.</div>
		<div class="vp-widget" role="dialog" aria-label="Note on this moment"><header>${glyph('comment')}<b>Note</b><span></span><button class="vp-icon" data-n="close" aria-label="Close (Esc)">${glyph('close')}</button></header>
		<div class="body"><div class="vp-quote"></div><textarea aria-label="What should change"></textarea><footer><small>Enter sends, Shift+Enter for a new line</small><button class="vp-out" data-n="keep">${glyph('comment')}Add to Comments</button><button class="vp-out" data-n="send">${glyph('send')}Send to Agent</button></footer></div></div>`;
	stage.append(over);

	const panel = document.createElement('div');
	panel.className = `vp-panel${editing ? '' : ' closed'}`;
	const tool = (action, name, title, keys) => `<button class="vp-icon" data-a="${action}" aria-label="${title}" data-tip="${title}" data-keys="${keys ?? ''}">${glyph(name)}</button>`;
	panel.innerHTML = `<div class="vp-transport">
			${tool('play', 'play', 'Play', 'Space')}${editing ? tool('back', 'prev', 'Previous Frame', '←') + tool('next', 'next', 'Next Frame', '→') : ''}${tool('mute', 'sound', 'Sound', 'M')}
			<div class="vp-time"></div>${editing ? '<div class="vp-now"></div>' : ''}<div class="vp-mini"><i></i><i></i></div><div class="vp-spacer"></div>
			${editing ? `${film.stage ? tool('inspect', 'inspect', 'Inspect and Move What Is on the Frame', 'V') : ''}${tool('note', 'comment', 'Add a Note on This Moment', 'N')}${tool('loop', 'loop', 'Loop a Stretch: Drag Over the Timeline', 'I  O')}<div class="vp-sep"></div>${tool('guides', 'guides', 'Safe Areas and Thirds', 'G')}${tool('feed', 'mobile', 'Show at Feed Size', 'T')}<div class="vp-sep"></div>` : ''}
			<button class="vp-speed" data-a="speed" data-tip="Playback Speed">1x</button>${tool('full', 'full', 'Full Screen', 'F')}${editing ? tool('editor', 'panel', 'Toggle Editor', 'E') : ''}
		</div>
		<div class="vp-timeline"><div class="vp-gutter"><div></div><div>Beats</div><div>Frames</div><div>Motion</div><div>Sound</div></div>
			<div class="vp-track" aria-label="Timeline"><canvas class="ruler"></canvas><div class="vp-beats"></div><canvas class="strip"></canvas><canvas class="motion"></canvas><canvas class="sound"></canvas><div class="vp-range"></div><div class="vp-edge" data-edge="in"></div><div class="vp-edge" data-edge="out"></div><div class="vp-hovertime"></div><div class="vp-head"></div></div></div>
		<div class="vp-tabs" role="tablist"><button class="vp-tab" role="tab" data-tab="edit">Edit</button><button class="vp-tab on" role="tab" data-tab="checks">Checks<span class="vp-badge" data-count="checks"></span></button><button class="vp-tab" role="tab" data-tab="notes">Notes<span class="vp-badge" data-count="notes"></span></button><div class="vp-spacer"></div><span class="vp-status"></span><button class="vp-icon" data-a="again" aria-label="Read the Film Again" data-tip="Read the Film Again">${glyph('refresh')}</button><span class="vp-changes"><button class="vp-icon" data-a="undo" aria-label="Undo" data-tip="Undo" data-keys="⌘Z">${glyph('undo')}</button><button class="vp-icon" data-a="redo" aria-label="Redo" data-tip="Redo" data-keys="⇧⌘Z">${glyph('redo')}</button><button class="vp-icon" data-a="discard" aria-label="Discard Changes" data-tip="Discard Changes">${glyph('trash')}</button><button class="vp-out" data-a="save" data-tip="Save to Film" data-keys="⌘S">${glyph('save')}Save to Film</button></span></div>
		<div class="vp-body"><div class="vp-view edit"><div class="vp-left"></div><div class="vp-right"></div></div><div class="vp-view checks"><div class="vp-placeholder"></div><div class="vp-list"></div></div><div class="vp-view notes"><div class="vp-placeholder"></div><div class="vp-list"></div></div></div>
		<div class="vp-ask"><div class="box"><span class="vp-chip"></span><textarea rows="1" aria-label="Ask the agent for a change"></textarea><button class="vp-icon" data-ask="keep" aria-label="Add to the Chat's Comments" data-tip="Add to the Chat's Comments">${glyph('comment')}</button><button class="vp-icon" data-ask="send" aria-label="Send to Agent" data-tip="Send to Agent" data-keys="\u21b5">${glyph('send')}</button></div></div>`;
	const sash = document.createElement('div');
	sash.className = 'vp-sash';
	const hover = document.createElement('div');
	hover.className = 'vp-hover';
	if (film.canvas) { document.body.append(stage); }
	document.body.append(panel, sash, hover);

	const $ = selector => document.querySelector(selector);
	const track = $('.vp-track'), body = $('.vp-body'), status = $('.vp-status');
	let beats = beatsOf(film);

	let t = Math.min(d, Number(params.get('t')) || 0);
	let playing = !params.has('t'), speed = 1, muted = false, last = performance.now(), drawing = false, reading = editing;
	let context, buffer, source, read, sound, checks = [], loopIn, loopOut, open = editing, guides = false, feed = false, tab = film.stage ? 'edit' : 'checks', selectedBeat;
	let inspecting = editing && !!film.stage, selected, hovered;
	let height = Number(localStorage.getItem('volt-film-panel3')) || BAR + TIMELINE + TABS + ASK + BODY;
	const notesKey = `volt-film-notes:${location.pathname}`;
	let notes = [];
	try { notes = JSON.parse(localStorage.getItem(notesKey) ?? '[]'); } catch { notes = []; }
	const keepNotes = () => { try { localStorage.setItem(notesKey, JSON.stringify(notes)); } catch { /* full */ } };

	/** Volt's own music steps aside while the film can be heard: said again every few seconds, so a closed tab is not waited for. */
	let telling;
	const heard = on => {
		if (on === (telling !== undefined)) { return; }
		const tell = body => void fetch('/~playing', { method: 'POST', body }).catch(() => undefined);
		clearInterval(telling);
		telling = on ? setInterval(() => tell('1'), 3000) : undefined;
		tell(on ? '1' : '0');
	};
	const stop = () => { try { source?.stop(); } catch { /* it had ended */ } source = undefined; };
	const sing = () => {
		stop();
		if (!playing || muted || !buffer || speed !== 1 || context.state !== 'running') { heard(false); return; }
		heard(true);
		source = context.createBufferSource();
		source.buffer = buffer;
		source.connect(context.destination);
		source.start(0, t);
	};
	let mixing = 0;
	const remix = () => {
		const turn = ++mixing;
		void mix(film).then(made => { if (turn !== mixing) { return; } buffer = made?.buffer; sound = readSound(buffer); if (read) { checks = judge(film, read, sound); if (tab === 'checks') { list(); } } paint(); sing(); }, error => console.error(error));
	};
	if (film.score) {
		context = new AudioContext();
		remix();
		const wake = () => { void context.resume().then(sing); };
		for (const name of ['pointerdown', 'keydown']) { addEventListener(name, wake, { once: true }); }
	}

	const bottom = () => open ? Math.max(BAR + TIMELINE + 1, Math.min(innerHeight - 120, height)) : BAR;
	const setIcon = (action, name) => { const button = $(`[data-a=${action}]`); if (button) { button.innerHTML = glyph(name); } };
	const show = () => {
		setIcon('play', playing ? 'pause' : 'play');
		$('[data-a=play]').dataset.tip = playing ? 'Pause' : 'Play';
		setIcon('mute', muted || !film.score ? 'mute' : 'sound');
		$('[data-a=speed]').textContent = `${speed}x`;
		setIcon('editor', open ? 'panel' : 'panelOff');
		for (const [action, on] of [['guides', guides], ['feed', feed], ['loop', loopIn !== undefined], ['note', over.classList.contains('noting')], ['inspect', inspecting]]) { $(`[data-a=${action}]`)?.classList.toggle('on', on); }
		panel.classList.toggle('closed', !open);
		document.documentElement.style.setProperty('--vp-bottom', `${bottom()}px`);
		sash.style.display = open ? 'block' : 'none';
		sash.style.bottom = `${bottom()}px`;
		over.querySelector('.vp-guides').classList.toggle('on', guides);
		over.querySelector('.vp-feed').classList.toggle('on', feed);
		$('[data-count=checks]').textContent = String(checks.filter(check => check.state === 'warn' || check.state === 'problem').length || '');
		$('[data-count=notes]').textContent = String(notes.length || '');
		for (const button of panel.querySelectorAll('.vp-tab')) { button.classList.toggle('on', button.dataset.tab === tab); button.setAttribute('aria-selected', String(button.dataset.tab === tab)); }
		over.classList.toggle('inspecting', inspecting && !over.classList.contains('noting'));
		$('[data-a=again]').style.display = tab === 'checks' ? '' : 'none';
		const changed = isChanged();
		$('.vp-changes').classList.toggle('on', changed || undone.length > 0 || done.length > 0);
		$('[data-a=undo]').disabled = !done.length;
		$('[data-a=redo]').disabled = !undone.length;
		for (const action of ['discard', 'save']) { $(`[data-a=${action}]`).style.display = changed ? '' : 'none'; }
		chip();
		requestAnimationFrame(place);
	};

	/** The overlay sits exactly on the picture; the canvases match their boxes. */
	const place = () => {
		if (film.canvas) {
			const box = film.canvas.getBoundingClientRect(), base = stage.getBoundingClientRect();
			Object.assign(over.style, { left: `${box.left - base.left}px`, top: `${box.top - base.top}px`, width: `${box.width}px`, height: `${box.height}px` });
			const small = over.querySelector('.vp-feed canvas');
			small.width = 180; small.height = Math.round(180 * box.height / Math.max(1, box.width));
		}
		paint();
		pins();
		head();
	};
	addEventListener('resize', () => show());

	const xOf = at => at / d * track.clientWidth;
	const head = () => {
		$('.vp-head').style.left = `${xOf(t)}px`;
		const range = $('.vp-range'), shown = loopIn !== undefined && loopOut !== undefined;
		range.style.display = shown ? 'block' : 'none';
		if (shown) { range.style.left = `${xOf(loopIn)}px`; range.style.width = `${xOf(loopOut) - xOf(loopIn)}px`; }
		for (const edge of track.querySelectorAll('.vp-edge')) { edge.style.display = shown ? 'block' : 'none'; edge.style.left = `${xOf(edge.dataset.edge === 'in' ? loopIn : loopOut)}px`; }
		const mini = panel.querySelectorAll('.vp-mini i')[1];
		mini.style.width = `${t / d * 100}%`;
	};
	const sized = canvas => { const box = canvas.getBoundingClientRect(); canvas.width = Math.max(1, Math.round(box.width * devicePixelRatio)); canvas.height = Math.max(1, Math.round(box.height * devicePixelRatio)); return canvas.getContext('2d'); };

	const tones = new Map();
	/** A theme color for the canvases, with an opacity. */
	const toned = (name, a = 1) => {
		const id = `${name} ${a}`;
		if (!tones.has(id)) {
			const probe = document.createElement('i');
			probe.style.color = `color-mix(in srgb, var(--${name}) ${a * 100}%, transparent)`;
			document.body.append(probe);
			tones.set(id, getComputedStyle(probe).color);
			probe.remove();
		}
		return tones.get(id);
	};
	const FONT = () => getComputedStyle(document.body).fontFamily;

	const paint = () => {
		if (!open) { return; }
		const k = devicePixelRatio;
		// Ruler: a label every 1, 2 or 5 s, whichever leaves room; ticks between.
		const ruler = $('.vp-track .ruler'), r = sized(ruler);
		const every = [0.5, 1, 2, 5, 10, 30].find(step => ruler.width / k / (d / step) > 46) ?? 60;
		r.fillStyle = toned('muted'); r.strokeStyle = toned('fg', 0.2); r.font = `${11 * k}px ${FONT()}`; r.textBaseline = 'middle';
		for (let s = 0; s <= d + 1e-6; s += every / 4) {
			const x = Math.round(s / d * ruler.width) + 0.5, major = Math.abs(s / every - Math.round(s / every)) < 1e-6;
			r.beginPath(); r.moveTo(x, ruler.height); r.lineTo(x, ruler.height - (major ? 8 : 4) * k); r.stroke();
			if (major && x < ruler.width - 20 * k) { r.fillText(every < 1 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`, x + 4 * k, ruler.height * 0.42); }
		}
		r.fillStyle = '#ffffff';
		for (const [i, note] of notes.entries()) {
			const x = note.t / d * ruler.width;
			r.fillStyle = note.sent ? '#3794ff' : toned('muted');
			r.beginPath(); r.arc(x, 7 * k, 4.5 * k, 0, Math.PI * 2); r.fill();
			if (notes.length < 30) { r.fillStyle = '#fff'; r.font = `600 ${8 * k}px system-ui`; r.textAlign = 'center'; r.fillText(String(i + 1), x, 7.4 * k); r.textAlign = 'start'; }
		}

		const lane = $('.vp-beats');
		const room = beat => (beat.to - beat.at) / d * track.clientWidth;
		lane.innerHTML = beats.map((beat, i) => `<div class="vp-beat${selectedBeat === i ? ' selected' : ''}${room(beat) < 38 ? '' : ' named'}" data-i="${i}" style="left:${beat.at / d * 100}%;width:calc(${(beat.to - beat.at) / d * 100}% - 1px);--tone:${TONES[beat.role] ?? 'var(--fg)'}" data-tip="${escape(`${beat.label}${beat.same ? '' : ` (${beat.name})`}, ${short(beat.at)} to ${short(beat.to)}`)}">${room(beat) < 38 ? '' : `${escape(beat.label)}${beat.same || room(beat) < 100 ? '' : `<span>${escape(beat.name)}</span>`}`}</div>${i || beat.at > 0.01 ? `<div class="vp-grip" data-g="${i}" style="left:${beat.at / d * 100}%" data-tip="${follows ? escape(`Drag to move "${beat.name}"`) : 'This beat\'s time is written in the film\'s code: ask for the change below'}"></div>` : ''}`).join('') || '<div class="vp-empty">No beats named. Pass marks: T in film() to see and move them.</div>';
		for (const old of track.querySelectorAll('.vp-join')) { old.remove(); }
		for (const [from] of edits.cuts ?? []) { const mark = document.createElement('div'); mark.className = 'vp-join'; mark.style.left = `${xOf(toEdited(from, edits.cuts))}px`; track.append(mark); }

		const strip = $('.vp-track .strip'), s = sized(strip);
		s.clearRect(0, 0, strip.width, strip.height);
		const motion = $('.vp-track .motion'), m = sized(motion);
		const tone = $('.vp-track .sound'), a = sized(tone);
		if (read?.samples.length) {
			// The frames fill the track edge to edge, each cropped to its share of it.
			const first = read.samples[0].thumb, h = strip.height - 6 * k, w = h * first.width / first.height, count = Math.max(1, Math.round(strip.width / w)), cell = strip.width / count;
			for (let i = 0; i < count; i++) {
				const at = (i + 0.5) / count * d;
				const sample = read.samples.reduce((x, y) => Math.abs(y.t - at) < Math.abs(x.t - at) ? y : x);
				const wide = Math.min(first.width, first.height * cell / h), tall = Math.min(first.height, first.width * h / cell);
				s.drawImage(sample.thumb, (first.width - wide) / 2, (first.height - tall) / 2, wide, tall, Math.round(i * cell), 3 * k, Math.round((i + 1) * cell) - Math.round(i * cell) - (i < count - 1 ? k : 0), h);
			}
			const sorted = read.samples.map(sample => sample.energy).sort((x, y) => x - y), top = Math.max(1e-4, sorted[Math.floor(sorted.length * 0.9)] ?? 0);
			const level = v => Math.min(1, Math.sqrt(v / top));
			const gradient = m.createLinearGradient(0, 0, 0, motion.height);
			gradient.addColorStop(0, toned('fg', 0.4)); gradient.addColorStop(1, toned('fg', 0.08));
			m.beginPath(); m.moveTo(0, motion.height);
			for (const sample of read.samples) { m.lineTo(sample.t / d * motion.width, motion.height - 2 * k - level(sample.energy) * (motion.height - 6 * k)); }
			m.lineTo(motion.width, motion.height); m.closePath(); m.fillStyle = gradient; m.fill();
		} else if (reading) {
			s.fillStyle = toned('muted'); s.font = `${11 * k}px ${FONT()}`; s.textBaseline = 'middle'; s.fillText('Reading frames…', 6 * k, strip.height / 2);
		}
		if (sound) {
			const mid = tone.height / 2;
			a.fillStyle = toned('fg', 0.4);
			const bars = Math.floor(tone.width / (2 * k));
			for (let i = 0; i < bars; i++) {
				const from = Math.floor(i / bars * sound.loud.length), to = Math.max(from + 1, Math.floor((i + 1) / bars * sound.loud.length));
				let v = 0; for (let j = from; j < to; j++) { v = Math.max(v, sound.loud[j] ?? 0); }
				v = v > 0 ? Math.max(0, 1 + 20 * Math.log10(v) / 42) : 0;
				const h = Math.max(1 * k, v * (tone.height - 6 * k));
				a.fillRect(i * 2 * k, mid - h / 2, 1 * k, h);
			}
			a.fillStyle = toned('fg', 0.8);
			for (const hit of sound.hits) { a.fillRect(hit / d * tone.width, tone.height - 3 * k, 1 * k, 3 * k); }
		} else {
			a.fillStyle = toned('muted'); a.font = `${11 * k}px ${FONT()}`; a.textBaseline = 'middle'; a.fillText(film.score ? 'Mixing…' : 'No sound', 6 * k, tone.height / 2);
		}
		for (const ctx of [m, a]) { ctx.fillStyle = toned('fg', 0.08); for (const beat of beats) { ctx.fillRect(Math.round(beat.at / d * ctx.canvas.width), 0, 1 * k, ctx.canvas.height); } }
	};

	// Checks (like the Problems view) and Notes.
	const [checksView, notesView, editView] = ['checks', 'notes', 'edit'].map(name => body.querySelector(`.vp-view.${name}`));
	const range = at => { if (at) { loopIn = at[0]; loopOut = at[1]; } };
	const checkTree = createTree(checksView.querySelector('.vp-list'), {
		label: 'Checks', id: check => check.id, text: check => check.words ?? `${check.label}. ${check.detail}`, tall: check => check.words !== undefined,
		draw: (check, row) => {
			row.classList.toggle('why', check.words !== undefined);
			if (check.words !== undefined) { row.textContent = check.words; return; }
			const bad = check.state === 'warn' || check.state === 'problem';
			row.innerHTML = `<span class="st ${check.state}">${glyph({ ok: 'pass', warn: 'warning', problem: 'error', info: 'info' }[check.state])}</span><span class="lb fix">${escape(check.label)}</span><span class="ds">${escape(check.detail)}</span><span class="act">${bad ? `<button class="vp-icon" data-act="ask" aria-label="Ask the Agent to Fix This" data-tip="Ask the Agent to Fix This">${glyph('discuss')}</button>` : ''}</span><span class="tm">${check.at === undefined ? '' : short(check.at)}</span>`;
		},
		open: check => { range(check.range); if (check.at !== undefined) { pause(); go(check.at); } show(); },
		act: check => { range(check.range); if (check.at !== undefined) { go(check.at); } note({}, [`${check.label}: ${check.detail}`], 'Fix this.'); },
	});
	const noteList = createList(notesView.querySelector('.vp-list'), {
		label: 'Notes', id: item => String(notes.indexOf(item)), text: item => item.text,
		draw: (item, row) => { row.innerHTML = `<span class="vp-num${item.sent ? '' : ' kept'}">${notes.indexOf(item) + 1}</span><span class="lb">${escape(item.text)}</span><span class="ds">${item.sent ? 'Sent' : 'In comments'}</span><span class="act"><button class="vp-icon" data-act="drop" aria-label="Remove from This List" data-tip="Remove from This List">${glyph('trash')}</button></span><span class="tm">${item.range ? `${short(item.range[0])} to ${short(item.range[1])}` : short(item.t)}</span>`; },
		open: item => { range(item.range); pause(); go(item.t); show(); },
		act: item => { notes.splice(notes.indexOf(item), 1); keepNotes(); list(); paint(); },
	});
	const say0 = (view, html) => { const holder = view.querySelector('.vp-placeholder'); holder.innerHTML = html; holder.style.display = html ? 'block' : 'none'; view.querySelector('.vp-list').style.display = html ? 'none' : 'block'; };
	let layerList;
	const list = () => {
		for (const view of [checksView, notesView, editView]) { view.classList.toggle('on', view.classList.contains(tab)); }
		if (tab === 'edit') {
			const right = editView.querySelector('.vp-right'), at = right.scrollTop;
			right.innerHTML = form();
			for (const slide of right.querySelectorAll('.vp-slide')) { fill(slide); }
			right.scrollTop = at;
			layerList?.set(film.stage.layers);
			layerList?.select(selected?.key);
		} else if (tab === 'checks') {
			say0(checksView, reading ? 'Reading the film…' : checks.length ? '' : 'No checks.');
			checkTree.set(checks.map(check => ({ item: check, children: [{ id: `${check.id} why`, words: [check.detail, check.why].filter(Boolean).join(' ') }] })));
		} else {
			say0(notesView, notes.length ? '' : 'Pause where something should change and press <kbd>N</kbd>, then click the spot. The note goes to the agent with the frame, the time and the beat.');
			noteList.set([...notes]);
		}
		show();
	};
	panel.querySelector('.vp-tabs').addEventListener('click', event => {
		const which = event.target.closest('[data-tab]')?.dataset.tab;
		if (which) { tab = which; list(); }
		const action = event.target.closest('[data-a]')?.dataset.a;
		({ again: () => void review(), undo, redo, save: () => void save(), discard: () => { change(next => { for (const key of Object.keys(next)) { delete next[key]; } Object.assign(next, structuredClone(saved)); }); } })[action]?.();
	});
	body.addEventListener('click', event => { if (tab === 'edit') { formClick(event); } });

	const draw = async () => {
		if (drawing) { return; }
		drawing = true;
		try { await film.seek(t); await film.stage?.drawn; } catch (error) { console.error(error); playing = false; show(); }
		drawing = false;
		$('.vp-time').innerHTML = `${label(t)} <span>/ ${label(d)}</span>`;
		const beat = beats.find(item => t >= item.at && t < item.to);
		const now = $('.vp-now');
		if (now) { now.textContent = beat ? beat.same ? beat.label : `${beat.label}: ${beat.name}` : ''; }
		if (feed && film.canvas) { const small = over.querySelector('.vp-feed canvas'); small.getContext('2d').drawImage(film.canvas, 0, 0, small.width, small.height); }
		head();
		pins();
		outline();
		if (tab === 'edit' && !playing) { onFrame(); }
	};
	const go = to => { t = Math.max(0, Math.min(d, to)); sing(); void draw(); if (editing) { chip(); } };
	const toggle = () => { playing = !playing; if (playing && t >= (loopOut ?? d) - 0.02) { t = loopIn ?? 0; } sing(); show(); };
	const pause = () => { if (playing) { playing = false; sing(); show(); } };
	const beatStep = direction => { const list = beats.map(beat => beat.at); const to = direction > 0 ? list.find(b => b > t + 0.01) : [...list].reverse().find(b => b < t - 0.01); if (to !== undefined) { pause(); go(to); } };

	// The timeline: the ruler scrubs; a drag over the tracks selects a stretch, whose edges move; a click there
	// goes to that second; a beat selects its own stretch. What is selected is what the line below asks about.
	const timeAt = event => { const box = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * d; };
	/** The nearest beat or end when it is a few pixels away (Alt: exactly here), else a whole frame. */
	const snapped = (at, event) => {
		const near = event.altKey ? undefined : [0, d, ...beats.map(beat => beat.at)].find(point => Math.abs(xOf(point) - xOf(at)) < 6);
		return near ?? Math.round(at * film.fps) / film.fps;
	};
	const stretch = (from, event) => {
		track.setPointerCapture(event.pointerId);
		const x0 = event.clientX, edge = event.target.closest('.vp-edge');
		edge?.classList.add('dragging');
		let moved = !!edge;
		const move = e => {
			if (!moved && Math.abs(e.clientX - x0) < 4) { return; }
			moved = true;
			const to = snapped(timeAt(e), e);
			[loopIn, loopOut] = from < to ? [from, to] : [to, from];
			if (loopOut - loopIn < 1 / film.fps) { loopOut = Math.min(d, loopIn + 1 / film.fps); }
			selectedBeat = undefined;
			t = to;
			void draw();
			say(`${short(loopIn)} to ${short(loopOut)}, ${(loopOut - loopIn).toFixed(2)} s`, 2500);
			chip();
		};
		const up = () => {
			track.removeEventListener('pointermove', move);
			track.removeEventListener('pointercancel', up);
			edge?.classList.remove('dragging');
			if (moved) {
				t = loopIn;
				void draw();
				paint(); list();
				// Ready to say what should change in it.
				wish.focus({ preventScroll: true });
			} else {
				loopIn = loopOut = undefined; selectedBeat = undefined;
				paint(); list();
			}
		};
		track.addEventListener('pointermove', move);
		track.addEventListener('pointerup', up, { once: true });
		track.addEventListener('pointercancel', up, { once: true });
	};
	track.addEventListener('pointerdown', event => {
		if (event.button !== 0) { return; }
		event.preventDefault();
		pause();
		const grip = event.target.closest('[data-g]'), edge = event.target.closest('.vp-edge'), beat = event.target.closest('[data-i]');
		if (edge) { stretch(edge.dataset.edge === 'in' ? loopOut : loopIn, event); return; }
		if (grip) { retime(grip, event); return; }
		if (beat) { const item = beats[Number(beat.dataset.i)]; selectedBeat = Number(beat.dataset.i); loopIn = item.at; loopOut = item.to; go(item.at); paint(); list(); return; }
		if (editing && !event.target.closest('.ruler')) { const from = snapped(timeAt(event), event); go(from); stretch(from, event); return; }
		track.setPointerCapture(event.pointerId);
		scrubbing = true;
		go(timeAt(event));
	});
	let scrubbing = false;
	track.addEventListener('pointerup', () => { scrubbing = false; });
	track.addEventListener('pointermove', event => {
		$('.vp-hovertime').style.left = `${xOf(timeAt(event))}px`;
		if (scrubbing && event.buttons) { go(timeAt(event)); }
	});
	const mini = panel.querySelector('.vp-mini');
	mini.addEventListener('pointerdown', event => { mini.setPointerCapture(event.pointerId); pause(); const box = mini.getBoundingClientRect(); go((event.clientX - box.left) / box.width * d); });
	mini.addEventListener('pointermove', event => { if (event.buttons) { const box = mini.getBoundingClientRect(); go(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * d); } });

	// The sash resizes the panel, as VS Code's does.
	sash.addEventListener('pointerdown', event => {
		sash.setPointerCapture(event.pointerId);
		sash.classList.add('dragging');
		const from = event.clientY, start = bottom();
		const move = e => { height = start + from - e.clientY; show(); };
		const up = () => { sash.classList.remove('dragging'); sash.removeEventListener('pointermove', move); localStorage.setItem('volt-film-panel3', String(Math.round(height))); };
		sash.addEventListener('pointermove', move);
		sash.addEventListener('pointerup', up, { once: true });
	});
	sash.addEventListener('dblclick', () => { height = BAR + TIMELINE + TABS + ASK + BODY; show(); });

	// Hovers with their keys, as VS Code shows them.
	let hoverTimer;
	addEventListener('pointerover', event => {
		const target = event.target.closest?.('[data-tip]');
		clearTimeout(hoverTimer);
		hover.classList.remove('on');
		if (!target) { return; }
		hoverTimer = setTimeout(() => {
			hover.innerHTML = `${escape(target.dataset.tip)}${target.dataset.keys ? `<kbd>${escape(target.dataset.keys)}</kbd>` : ''}`;
			hover.classList.add('on');
			const box = target.getBoundingClientRect(), size = hover.getBoundingClientRect();
			hover.style.left = `${Math.max(4, Math.min(innerWidth - size.width - 4, box.left + box.width / 2 - size.width / 2))}px`;
			hover.style.top = `${box.top - size.height - 6 < 0 ? box.bottom + 6 : box.top - size.height - 6}px`;
		}, 500);
	});

	// Notes: pin a point on the frame (or the whole frame, or the in-out stretch) and say what should change.
	const widget = over.querySelector('.vp-widget'), area = widget.querySelector('textarea'), quote = widget.querySelector('.vp-quote'), hint = widget.querySelector('footer small');
	let pending;
	const beatAt = moment => beats.find(beat => moment >= beat.at && moment < beat.to);
	const pins = () => {
		const holder = over.querySelector('.vp-pins');
		holder.innerHTML = notes.map((item, i) => ({ item, i })).filter(({ item }) => item.x !== undefined && (item.range ? t >= item.range[0] - 0.05 && t <= item.range[1] + 0.05 : Math.abs(item.t - t) < 0.3)).map(({ item, i }) => `<div class="vp-pin${item.sent ? '' : ' kept'}" style="left:${item.x * 100}%;top:${item.y * 100}%" data-tip="${escape(item.text)}">${i + 1}</div>`).join('') + (pending?.x !== undefined ? `<div class="vp-pin" style="left:${pending.x * 100}%;top:${pending.y * 100}%">${notes.length + 1}</div>` : '');
	};
	const note = (where = {}, flags = [], text = '') => {
		pause();
		over.classList.remove('noting');
		const stretch = loopIn !== undefined && loopOut !== undefined ? [loopIn, loopOut] : undefined;
		const beat = beatAt(t);
		pending = { t, ...where, ...(stretch ? { range: stretch } : {}), flags, ...(beat ? { beat: beat.name } : {}) };
		widget.querySelector('header span').textContent = `${stretch ? `${short(stretch[0])}\u2013${short(stretch[1])}` : label(t)}${beat ? ` · ${beat.label}` : ''}`;
		quote.textContent = flags.join(' ');
		quote.style.display = flags.length ? 'block' : 'none';
		area.value = text;
		area.placeholder = where.x !== undefined ? 'What should change here?' : 'What should change in this moment?';
		hint.textContent = 'Enter sends, Shift+Enter for a new line';
		const size = over.getBoundingClientRect();
		const px = (where.x ?? 0.5) * size.width, py = (where.y ?? 0.35) * size.height;
		widget.style.left = `${Math.max(8, Math.min(size.width - 328, px + 16))}px`;
		widget.style.top = `${Math.max(8, Math.min(size.height - 220, py - 24))}px`;
		widget.classList.add('on');
		pins(); show();
		area.focus();
		area.select();
	};
	const close = () => { widget.classList.remove('on'); over.classList.remove('noting'); pending = undefined; pins(); show(); };
	const frameOf = item => {
		if (!film.canvas) { return undefined; }
		const width = Math.min(1280, film.canvas.width), height = Math.round(width * film.canvas.height / film.canvas.width);
		const canvas = document.createElement('canvas');
		canvas.width = width; canvas.height = height;
		const g = canvas.getContext('2d');
		g.drawImage(film.canvas, 0, 0, width, height);
		if (item.x !== undefined) {
			const r = Math.max(10, width / 60);
			g.lineWidth = Math.max(2, width / 400); g.strokeStyle = '#0078d4'; g.fillStyle = 'rgba(0, 120, 212, .25)';
			g.beginPath(); g.arc(item.x * width, item.y * height, r, 0, Math.PI * 2); g.fill(); g.stroke();
		}
		if (item.corners) {
			const k = width / film.stage.width;
			g.lineWidth = Math.max(2, width / 500); g.strokeStyle = '#0078d4';
			g.beginPath(); item.corners.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](x * k, y * k)); g.closePath(); g.stroke();
		}
		return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
	};
	/** The start, middle and end of a stretch side by side, so the agent sees how it moves. */
	const stripOf = async ([from, to]) => {
		if (!film.canvas) { return undefined; }
		const canvas = document.createElement('canvas'), w = 640, h = Math.round(w * film.canvas.height / film.canvas.width), g = canvas.getContext('2d'), last = Math.max(from, to - 1 / film.fps);
		const tall = h > w * 1.2, back = t;
		canvas.width = tall ? 3 * w * 0.6 + 16 : 3 * w + 16;
		canvas.height = tall ? h * 0.6 : h;
		const width = (canvas.width - 16) / 3;
		while (drawing) { await new Promise(resolve => setTimeout(resolve, 10)); }
		drawing = true;
		try {
			for (const [i, at] of [from, (from + last) / 2, last].entries()) {
				await film.seek(at); await film.stage?.drawn;
				g.drawImage(film.canvas, i * (width + 8), 0, width, canvas.height);
			}
		} finally { drawing = false; go(back); }
		return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
	};
	/** Hands a note to Volt. Changes made by hand go into the film first, so the agent works on what the person sees. */
	const hand = async (item, send) => {
		if (send && isChanged() && !await save()) { throw new Error('The changes could not be saved'); }
		const response = await fetch('/~note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...item, page: location.pathname, frame: item.range && item.x === undefined && !item.corners ? await stripOf(item.range) : frameOf(item), send }) });
		if (!response.ok) { throw new Error(await response.text()); }
		notes.push({ ...item, flags: undefined, corners: undefined, sent: send });
		keepNotes();
		say(send ? 'Sent to the chat' : 'Added to the chat\'s comments');
	};
	const deliver = async send => {
		const text = area.value.trim();
		if (!pending || !text) { area.focus(); return; }
		hint.textContent = send ? 'Sending…' : 'Adding…';
		try {
			await hand({ ...pending, text }, send);
			close();
			tab = 'notes'; list(); paint();
		} catch (error) {
			hint.textContent = 'Volt did not take it: is this film open in Volt?';
			console.error(error);
		}
	};
	widget.addEventListener('click', event => {
		const action = event.target.closest('[data-n]')?.dataset.n;
		if (action === 'close') { close(); } else if (action) { void deliver(action === 'send'); }
	});
	area.addEventListener('keydown', event => {
		event.stopPropagation();
		if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void deliver(true); }
		if (event.key === 'Escape') { close(); }
	});
	over.addEventListener('pointerdown', event => {
		if (widget.contains(event.target)) { return; }
		if (!over.classList.contains('noting')) { if (inspecting) { grab(event); } return; }
		const size = over.getBoundingClientRect();
		note({ x: Math.max(0, Math.min(1, (event.clientX - size.left) / size.width)), y: Math.max(0, Math.min(1, (event.clientY - size.top) / size.height)) });
	});
	const noting = () => { pause(); if (widget.classList.contains('on')) { close(); return; } over.classList.toggle('noting'); show(); };

	const act = {
		play: toggle,
		mute: () => { muted = !muted; sing(); show(); },
		speed: () => { speed = { 1: 0.5, 0.5: 0.25, 0.25: 1 }[speed]; sing(); show(); },
		full: () => { void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()); },
		back: () => { pause(); go(t - 1 / film.fps); },
		next: () => { pause(); go(t + 1 / film.fps); },
		note: noting,
		inspect: () => { inspecting = !inspecting; if (!inspecting) { pick(undefined); } else { tab = 'edit'; list(); } show(); },
		loop: () => { if (loopIn === undefined) { loopIn = t; loopOut = Math.min(d, t + 2); } else { loopIn = loopOut = undefined; selectedBeat = undefined; paint(); } list(); },
		guides: () => { guides = !guides; show(); },
		feed: () => { feed = !feed; show(); void draw(); },
		editor: () => { open = !open; show(); },
	};
	panel.querySelector('.vp-transport').addEventListener('click', event => act[event.target.closest('[data-a]')?.dataset.a]?.());
	addEventListener('fullscreenchange', () => setIcon('full', document.fullscreenElement ? 'normal' : 'full'));
	addEventListener('keydown', event => {
		if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) { return; }
		// A list has its own keys for moving through it.
		if (/^(?:Home|End|Enter|Page(?:Up|Down)|Arrow(?:Up|Down))$/.test(event.key) && event.target.closest?.('.monaco-list')) { return; }
		if (/^Arrow/.test(event.key) && event.target.closest?.('.vp-view.checks')) { return; }
		const frame = 1 / film.fps;
		if (editing && (event.metaKey || event.ctrlKey) && !event.altKey) {
			const key = event.key.toLowerCase();
			if (key === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
			if (key === 's' && isChanged()) { event.preventDefault(); void save(); }
			return;
		}
		const keys = {
			' ': toggle, k: toggle, m: act.mute, f: act.full, Home: () => go(loopIn ?? 0), End: () => go(loopOut ?? d),
			ArrowLeft: () => { pause(); go(t - (event.shiftKey ? 1 : frame)); }, ArrowRight: () => { pause(); go(t + (event.shiftKey ? 1 : frame)); },
			...(editing ? {
				n: noting, v: act.inspect, g: act.guides, t: act.feed, e: act.editor, '[': () => beatStep(-1), ']': () => beatStep(1),
				i: () => { loopIn = t; if (loopOut === undefined || loopOut <= t) { loopOut = Math.min(d, t + 2); } list(); },
				o: () => { loopOut = t; if (loopIn === undefined || loopIn >= t) { loopIn = Math.max(0, t - 2); } list(); },
				x: () => { loopIn = loopOut = undefined; selectedBeat = undefined; paint(); list(); },
				Enter: () => { if (over.classList.contains('noting')) { note({}); } },
				Escape: () => { if (over.classList.contains('noting') || widget.classList.contains('on')) { close(); } else if (selected) { pick(undefined); } else if (loopIn !== undefined) { loopIn = loopOut = undefined; selectedBeat = undefined; paint(); list(); } },
				Delete: () => { if (selected) { setLayer(selected.key, { hide: true }); list(); } else if (loopIn !== undefined) { cut(); } },
				Backspace: () => keys.Delete(),
			} : {}),
		};
		if (keys[event.key] && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); keys[event.key](); }
	});
	// ---- Editing by hand (volt/edits.js) ----

	let saved = structuredClone(pageEdits()), edits = structuredClone(saved);
	const draftKey = `volt-film-draft:${location.pathname}`;
	const done = [], undone = [];
	let merging = '', mergedAt = 0;
	/** The film's code reads its beats from the object it hands over (`marks: T`), so moving one there moves the picture. */
	let follows = false;
	const same = (a, b) => JSON.stringify(cleanEdits(a)) === JSON.stringify(cleanEdits(b));
	const isChanged = () => !same(edits, saved);
	let saying;
	const say = (text, ms = 3500) => { clearTimeout(saying); status.textContent = text; if (ms) { saying = setTimeout(() => { status.textContent = ''; }, ms); } };

	let rewording = Promise.resolve(), rereading, remixing;
	/** Lays `next` over the film: at once for what moves, a moment later for the sound and the checks. */
	const apply = next => {
		const before = edits;
		edits = next;
		film.edit(next);
		try { isChanged() ? sessionStorage.setItem(draftKey, JSON.stringify({ saved, edits })) : sessionStorage.removeItem(draftKey); } catch { /* full */ }
		for (const layer of film.stage?.layers ?? []) {
			const was = before.layers?.[layer.key]?.texts, now = next.layers?.[layer.key]?.texts;
			if (layer.reword && JSON.stringify(was) !== JSON.stringify(now)) { rewording = rewording.then(() => layer.reword(now)).then(() => draw(), error => console.error(error)); }
		}
		const timing = JSON.stringify([before.marks, before.cuts]) !== JSON.stringify([next.marks, next.cuts]);
		if (timing) {
			d = film.duration;
			beats = beatsOf(film);
			t = Math.min(t, d);
			if (loopOut !== undefined) { loopOut = Math.min(loopOut, d); if (loopOut - loopIn < 0.02) { loopIn = loopOut = undefined; } }
			selectedBeat = undefined;
			clearTimeout(rereading);
			rereading = setTimeout(() => void review(), 1500);
		}
		if (film.source.score && (timing || before.volume !== next.volume)) { stop(); clearTimeout(remixing); remixing = setTimeout(remix, 350); }
		paint();
		void draw();
	};
	/** One change, which one undo takes back. `merge` joins the steps of a drag or of typing into one. */
	const change = (how, merge = '') => {
		const next = structuredClone(edits);
		how(next);
		const clean = cleanEdits(next);
		if (same(clean, edits)) { return; }
		const now = performance.now();
		if (!merge || merge !== merging || now - mergedAt > 1200) { done.push(edits); if (done.length > 200) { done.shift(); } }
		merging = merge; mergedAt = now;
		undone.length = 0;
		apply(clean);
		if (!merge) { list(); } else { show(); }
	};
	const travel = (from, to) => { const next = from.pop(); if (!next) { return; } to.push(edits); merging = ''; apply(next); list(); };
	const undo = () => travel(done, undone);
	const redo = () => travel(undone, done);

	const save = async () => {
		say('Saving\u2026', 0);
		try {
			const response = await fetch('/~edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: location.pathname, edits }) });
			if (!response.ok) { throw new Error(await response.text()); }
			const { version, kept } = await response.json();
			seenVersion = version;
			saved = structuredClone(edits);
			sessionStorage.removeItem(draftKey);
			say(`Saved. The version before is ${kept}`, 6000);
			show();
			return true;
		} catch (error) {
			console.error(error);
			say('Not saved: is this film open in Volt?', 6000);
			return false;
		}
	};
	/** Changes not saved when the page was loaded again (the agent wrote a new version) are laid over the new one. */
	const restore = async () => {
		const html = await fetch(location.pathname).then(response => { seenVersion = response.headers.get('x-film-version'); return response.text(); }, () => '');
		follows = /\bmarks\s*:\s*[A-Za-z_$][\w$.]*\s*[,}\r\n]/.test(html) || /[{,]\s*marks\s*[,}]/.test(html);
		let draft;
		try { draft = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null'); } catch { /* not ours */ }
		if (draft?.edits && !same(draft.edits, saved)) { apply(cleanEdits(draft.edits)); }
		list(); paint();
	};
	let seenVersion, seenTheme;
	/** Shows the film again when its page was changed, at the same second. */
	const watch = async () => {
		for (; ;) {
			await new Promise(resolve => setTimeout(resolve, 1500));
			if (document.hidden || !seenVersion) { continue; }
			const now = await fetch(location.pathname, { method: 'HEAD' }).then(response => {
				const look = response.headers.get('x-film-theme');
				if (seenTheme !== undefined && look !== seenTheme) { theme.href = `/~theme.css?${look}`; }
				seenTheme = look;
				return response.ok ? response.headers.get('x-film-version') : undefined;
			}, () => undefined);
			const typing = document.activeElement?.matches?.('textarea, input') && document.activeElement.value;
			if (now && seenVersion && now !== seenVersion && !typing) {
				const next = new URL(location.href);
				next.searchParams.set('t', t.toFixed(2));
				location.replace(next);
				return;
			}
		}
	};

	// Inspecting: what is on the frame, what it is, and moving it.
	const setLayer = (key, values, merge) => change(next => {
		const layers = next.layers ??= {};
		const layer = { ...layers[key], ...values };
		for (const [name, value] of Object.entries(values)) { if (value === undefined || value === false) { delete layer[name]; } }
		layers[key] = layer;
	}, merge);
	const nameOf = key => key.replace(/^\w+: /, '');
	const iconOf = layer => ({ text: 'text', html: 'html', image: 'image', video: 'video' })[layer.kind] ?? 'drawing';
	const pick = layer => {
		const other = layer !== selected;
		selected = layer;
		if (layer) { tab = 'edit'; if (!inspecting) { inspecting = true; } }
		list();
		outline();
		if (other) { layerList?.select(layer?.key, true); }
	};
	const outline = () => {
		const holder = over.querySelector('.vp-pick');
		if (!film.stage) { return; }
		holder.setAttribute('viewBox', `0 0 ${film.stage.width} ${film.stage.height}`);
		film.stage.world.updateMatrixWorld(true);
		const put = (shape, layer) => {
			const seen = inspecting && !playing && layer?.group.visible;
			shape.setAttribute('points', seen ? film.stage.cornersOf(layer).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ') : '');
			return seen;
		};
		put(holder.querySelector('.over'), hovered !== selected ? hovered : undefined);
		put(holder.querySelector('.on'), selected);
	};
	const pointOn = event => { const box = over.getBoundingClientRect(); return [(event.clientX - box.left) / box.width * film.stage.width, (event.clientY - box.top) / box.height * film.stage.height]; };
	const grab = event => {
		if (event.button !== 0) { return; }
		event.preventDefault();
		document.activeElement?.blur?.();
		pause();
		const [x0, y0] = pointOn(event), hits = film.stage.hit(x0, y0);
		const again = hits.includes(selected);
		const target = again ? selected : hits[0];
		if (!target) { pick(undefined); return; }
		if (!again) { pick(target); }
		over.setPointerCapture(event.pointerId);
		const own = edits.layers?.[target.key] ?? {}, k = target.on ? film.stage.scaleOf(target.on) : 1, name = `drag ${performance.now()}`;
		let moved = false;
		const move = e => {
			const [x, y] = pointOn(e);
			if (!moved && Math.hypot(x - x0, y - y0) < film.stage.width / 300) { return; }
			moved = true;
			mergedAt = performance.now();
			// Shift keeps to one direction.
			const straight = e.shiftKey ? Math.abs(x - x0) > Math.abs(y - y0) ? [1, 0] : [0, 1] : [1, 1];
			setLayer(target.key, { x: Math.round((own.x ?? 0) + (x - x0) * straight[0] / k), y: Math.round((own.y ?? 0) + (y - y0) * straight[1] / k) }, name);
			for (const axis of ['x', 'y']) { const field = body.querySelector(`[data-f=${axis}]`); if (field) { field.value = String(edits.layers?.[target.key]?.[axis] ?? 0); } }
		};
		over.addEventListener('pointermove', move);
		over.addEventListener('pointerup', () => {
			over.removeEventListener('pointermove', move);
			// A second click on the same place goes to what lies under it.
			if (!moved && again && hits.length > 1) { pick(hits[(hits.indexOf(selected) + 1) % hits.length]); } else if (moved) { list(); }
		}, { once: true });
	};
	over.addEventListener('pointermove', event => {
		if (!inspecting || playing || event.buttons || widget.contains(event.target)) { return; }
		const [x, y] = pointOn(event), next = film.stage.hit(x, y)[0];
		if (next !== hovered) { hovered = next; over.classList.toggle('onlayer', !!next); outline(); }
	});
	over.addEventListener('pointerleave', () => { hovered = undefined; outline(); });

	/** When a layer is seen, from what was read of the film. */
	const seenAt = key => {
		const times = (read?.samples ?? []).filter(sample => sample.seen?.includes(key)).map(sample => sample.t);
		return times.length ? [Math.max(0, times[0] - read.step / 2), Math.min(d, times[times.length - 1] + read.step / 2)] : undefined;
	};

	// Timing: drag a beat, cut a stretch.
	const retime = (grip, event) => {
		const i = Number(grip.dataset.g), beat = beats[i];
		go(beat.at);
		if (!follows) { say('This beat\'s time is written in the film\'s code: ask for the change below', 5000); return; }
		track.setPointerCapture(event.pointerId);
		const low = i ? beats[i - 1].at + 0.05 : 0, high = (beats[i + 1]?.at ?? d) - 0.05, name = `beat ${performance.now()}`;
		const move = e => {
			mergedAt = performance.now();
			const at = Math.round(Math.max(low, Math.min(high, timeAt(e))) * film.fps) / film.fps;
			t = at;
			change(next => { (next.marks ??= {})[beat.name] = Number(toSource(at, next.cuts).toFixed(4)); if (Math.abs(next.marks[beat.name] - film.source.written[beat.name]) < 0.004) { delete next.marks[beat.name]; } }, name);
			say(`${beat.name} at ${label(at)}`, 1500);
		};
		track.addEventListener('pointermove', move);
		track.addEventListener('pointerup', () => { track.removeEventListener('pointermove', move); list(); }, { once: true });
	};
	const cut = () => {
		if (loopIn === undefined || loopOut === undefined || loopOut - loopIn > d - 0.2) { return; }
		const from = toSource(loopIn, edits.cuts), to = toSource(loopOut, edits.cuts), at = loopIn;
		loopIn = loopOut = undefined;
		t = at;
		change(next => { next.cuts = [...(next.cuts ?? []), [from, to]]; });
		say('Cut out. Undo puts it back');
	};
	const keep = () => {
		if (loopIn === undefined || loopOut === undefined) { return; }
		const from = toSource(loopIn, edits.cuts), to = toSource(loopOut, edits.cuts), end = film.source.duration;
		loopIn = loopOut = undefined;
		t = 0;
		change(next => { next.cuts = [...(next.cuts ?? []), ...(from > 0.02 ? [[0, from]] : []), ...(end - to > 0.02 ? [[to, end]] : [])]; });
	};

	// The Edit tab: the film's layers, and the properties of the one picked and of the film.
	const percent = v => `${Math.round(v * 100)}%`;
	const reading2 = (field, value) => field.startsWith('look:') ? value.toFixed(2) : percent(value);
	const fill = input => { input.style.setProperty('--at', `${(input.value - input.min) / (input.max - input.min) * 100}%`); };
	const slider = (field, name, value, [low, high, step, normal]) => `<div class="vp-prop"><span class="k${Math.abs(value - normal) > 1e-6 ? ' changed' : ''}">${name}</span><input class="vp-slide" type="range" data-f="${field}" data-normal="${normal}" min="${low}" max="${high}" step="${step}" value="${value}" aria-label="${name}"><input class="vp-field short" data-n2="${field}" value="${reading2(field, value)}" aria-label="${name}, value" spellcheck="false"></div>`;
	const hex = color => { if (!color) { return '#ffffff'; } const c = document.createElement('canvas').getContext('2d'); c.fillStyle = color; return /^#[0-9a-f]{6}$/i.test(c.fillStyle) ? c.fillStyle : '#ffffff'; };
	const shut = new Set(JSON.parse(localStorage.getItem('volt-film-shut') ?? '[]'));
	const pane = (id, title, inside, actions = '') => `<section class="vp-pane${shut.has(id) ? ' shut' : ''}" data-pane="${id}"><header tabindex="0" role="button" aria-expanded="${!shut.has(id)}">${glyph('down')}${title}<span class="vp-spacer"></span>${actions}</header><div class="in">${inside}</div></section>`;
	const action = (name, icon, title) => `<button class="vp-icon" data-e="${name}" aria-label="${title}" data-tip="${title}">${glyph(icon)}</button>`;
	const titleOf = layer => layer.kind === 'drawing' ? `Drawing ${nameOf(layer.key)}` : nameOf(layer.key);
	if (film.stage) {
		editView.querySelector('.vp-left').innerHTML = pane('layers', 'Layers', '<div class="vp-list"></div>');
		layerList = createList(editView.querySelector('.vp-list'), {
			label: 'Layers', id: layer => layer.key, text: titleOf,
			draw: (layer, row) => {
				const own = edits.layers?.[layer.key], seen = seenAt(layer.key), hides = own?.hide ? 'Show' : 'Hide';
				row.classList.toggle('away', !layer.group.visible);
				row.classList.toggle('off', !!own?.hide);
				row.dataset.tip = `${titleOf(layer)}${seen ? `, on screen ${short(seen[0])} to ${short(seen[1])}` : ''}`;
				row.innerHTML = `<span class="st">${glyph(iconOf(layer))}</span><span class="lb">${escape(titleOf(layer))}</span>${own ? '<span class="edited"></span>' : ''}<span class="vp-spacer"></span><span class="act"><button class="vp-icon" data-act="hide" aria-label="${hides}" data-tip="${hides}">${glyph(own?.hide ? 'eyeClosed' : 'eye')}</button></span><span class="tm">${seen ? short(seen[0]) : ''}</span>`;
			},
			open: layer => { pause(); const seen = layer.group.visible ? undefined : seenAt(layer.key); if (seen) { go((seen[0] + seen[1]) / 2); } pick(layer); },
			act: layer => setLayer(layer.key, { hide: !edits.layers?.[layer.key]?.hide }),
		});
	} else { editView.classList.add('plain'); editView.querySelector('.vp-left').remove(); }
	let framed = '';
	/** Marks which layers this frame has. */
	const onFrame = () => {
		const now = film.stage?.layers.map(layer => layer.group.visible ? 1 : 0).join('') ?? '';
		if (now !== framed) { framed = now; layerList?.redraw(); }
	};
	const layerForm = () => {
		const own = edits.layers?.[selected.key] ?? {};
		return `<div class="vp-props">${selected.reword ? selected.strings.slice(0, 12).map((words, i) => `<div class="vp-prop"><label>${i ? '' : 'Text'}</label><input class="vp-field" data-f="text" data-from="${escape(words)}" value="${escape(own.texts?.[words] ?? words)}" aria-label="Text" spellcheck="false"></div>`).join('') : ''}
			<div class="vp-prop"><span class="k${own.x || own.y ? ' changed' : ''}">Offset</span>${['x', 'y'].map(axis => `<div class="vp-axis"><span data-scrub="${axis}">${axis.toUpperCase()}</span><input class="vp-field" data-f="${axis}" value="${own[axis] ?? 0}" aria-label="Offset ${axis.toUpperCase()}, pixels" inputmode="numeric" spellcheck="false"></div>`).join('')}</div>
			${slider('scale', 'Size', own.scale ?? 1, [0.2, 3, 0.01, 1])}${slider('opacity', 'Opacity', own.opacity ?? 1, [0, 1, 0.01, 1])}
			${selected.kind === 'text' ? `<div class="vp-prop"><span class="k${own.color ? ' changed' : ''}">Color</span><input type="color" class="vp-swatch" data-f="color" value="${own.color ?? hex(selected.color)}" aria-label="Color"><input class="vp-field" data-f="hex" value="${own.color ?? hex(selected.color)}" aria-label="Color, hex" spellcheck="false"></div>` : ''}</div>`;
	};
	const form = () => {
		const stretch = loopIn !== undefined && loopOut !== undefined, cuts = edits.cuts ?? [], look = { ...film.stage?.finish, ...edits.look };
		const own = selected && edits.layers?.[selected.key];
		const right = [
			stretch || cuts.length ? pane('cuts', 'Selection and Cuts', `${stretch ? `<div class="vp-row"><span class="st">${glyph('loop')}</span><span class="lb">${short(loopIn)} to ${short(loopOut)}</span><span class="ds">${(loopOut - loopIn).toFixed(1)} s</span>${action('cut', 'trash', 'Cut Out')}${action('keep', 'pass', 'Keep Only This')}</div>` : ''}${cuts.map(([a, b], i) => `<div class="vp-row"><span class="st">${glyph('trash')}</span><span class="lb">Cut at ${short(toEdited(a, cuts))}</span><span class="ds">${(b - a).toFixed(2)} s removed</span><button class="vp-icon" data-uncut="${i}" aria-label="Put Back" data-tip="Put Back">${glyph('undo')}</button></div>`).join('')}`) : '',
			film.stage ? pane('layer', 'Properties', selected ? layerForm() : '<div class="vp-placeholder">Select a layer in the list or on the frame.</div>', selected ? `${own ? action('reset', 'undo', 'Reset This Layer') : ''}${action('hide', own?.hide ? 'eyeClosed' : 'eye', own?.hide ? 'Show' : 'Hide')}` : '') : '',
			film.stage ? pane('look', 'Look', `<div class="vp-props">${Object.entries(LOOK).map(([name, range]) => slider(`look:${name}`, `${name[0].toUpperCase()}${name.slice(1)}`, look[name] ?? range[3], [...range.slice(0, 3), film.stage.finish[name] ?? range[3]])).join('')}</div>`, edits.look ? action('relook', 'undo', 'Reset Look') : '') : '',
			film.source.score ? pane('sound', 'Sound', `<div class="vp-props">${slider('volume', 'Volume', edits.volume ?? 1, [0, 1, 0.01, 1])}</div>`) : '',
		].join('');
		return right;
	};
	const formClick = event => {
		const at = name => event.target.closest(`[data-${name}]`)?.dataset[name];
		const uncut = at('uncut'), does = at('e');
		const act = { cut, keep, hide: () => setLayer(selected.key, { hide: !edits.layers?.[selected.key]?.hide }), reset: () => change(next => { delete next.layers[selected.key]; }), relook: () => change(next => { delete next.look; }) }[does];
		if (act) { act(); return; }
		if (uncut !== undefined) { change(next => { next.cuts.splice(Number(uncut), 1); }); return; }
		const head = event.target.closest('.vp-pane > header');
		if (head && !event.target.closest('button')) { fold(head.parentElement); }
	};
	const fold = section => {
		const id = section.dataset.pane;
		shut.has(id) ? shut.delete(id) : shut.add(id);
		section.classList.toggle('shut', shut.has(id));
		section.querySelector('header').setAttribute('aria-expanded', String(!shut.has(id)));
		localStorage.setItem('volt-film-shut', JSON.stringify([...shut]));
	};
	/** Sets what a control stands for; the control itself is left alone, so typing and dragging go on. */
	const set = (field, value) => {
		if (field === 'volume') { change(next => { next.volume = value; }, 'volume'); return; }
		if (field.startsWith('look:')) { change(next => { (next.look ??= {})[field.slice(5)] = value; }, field); return; }
		if (selected) { setLayer(selected.key, { [field]: value }, `${field} ${selected.key}`); }
	};
	const beside = (field, value) => {
		const slide = body.querySelector(`.vp-slide[data-f="${field}"]`), shown = body.querySelector(`[data-n2="${field}"]`);
		if (slide && document.activeElement !== slide) { slide.value = value; }
		if (slide) { fill(slide); slide.previousElementSibling.classList.toggle('changed', Math.abs(value - slide.dataset.normal) > 1e-6); }
		if (shown && document.activeElement !== shown) { shown.value = reading2(field, value); }
	};
	body.addEventListener('input', event => {
		const input = event.target, field = input.dataset.f;
		if (!field) { return; }
		if (input.type === 'range') { set(field, Number(input.value)); beside(field, Number(input.value)); return; }
		if (field === 'color') { set('color', input.value); input.nextElementSibling.value = input.value; return; }
		if (field === 'hex') { if (/^#[0-9a-f]{6}$/i.test(input.value.trim())) { set('color', input.value.trim()); input.previousElementSibling.value = input.value.trim(); } return; }
		if (field === 'text' && selected) {
			const key = selected.key, from = input.dataset.from;
			clearTimeout(input.waiting);
			input.waiting = setTimeout(() => setLayer(key, { texts: { ...edits.layers?.[key]?.texts, [from]: input.value } }, `text ${from}`), 250);
			return;
		}
		if ((field === 'x' || field === 'y') && /^-?\d+(?:\.\d+)?$/.test(input.value.trim())) { set(field, Number(input.value)); }
	});
	// A value typed beside a slider: 85%, 85 or 1.2, as the field shows it.
	body.addEventListener('change', event => {
		const field = event.target.dataset.n2, slide = field && body.querySelector(`.vp-slide[data-f="${field}"]`);
		if (!slide) { return; }
		const typed = parseFloat(event.target.value), value = field.startsWith('look:') ? typed : typed / 100;
		const next = Number.isFinite(value) ? Math.min(Number(slide.max), Math.max(Number(slide.min), value)) : Number(slide.value);
		slide.value = next; set(field, next); fill(slide); event.target.value = reading2(field, next);
	});
	// Twice on a slider puts its value back; dragging X or Y sideways moves the layer.
	body.addEventListener('dblclick', event => { const slide = event.target.closest('.vp-slide'); if (slide) { slide.value = slide.dataset.normal; set(slide.dataset.f, Number(slide.dataset.normal)); list(); } });
	body.addEventListener('pointerdown', event => {
		const tag = event.target.closest('[data-scrub]');
		if (!tag || !selected) { return; }
		event.preventDefault();
		tag.setPointerCapture(event.pointerId);
		const axis = tag.dataset.scrub, from = event.clientX, start = edits.layers?.[selected.key]?.[axis] ?? 0, name = `scrub ${performance.now()}`;
		const move = e => { const value = Math.round(start + (e.clientX - from) * (e.shiftKey ? 10 : 1)); mergedAt = performance.now(); setLayer(selected.key, { [axis]: value }, name); tag.nextElementSibling.value = String(value); };
		tag.addEventListener('pointermove', move);
		tag.addEventListener('pointerup', () => { tag.removeEventListener('pointermove', move); list(); }, { once: true });
	});
	body.addEventListener('keydown', event => {
		const head = event.target.closest('.vp-pane > header');
		if (head && event.target === head && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.stopPropagation(); fold(head.parentElement); }
		const nudge = { ArrowUp: 1, ArrowDown: -1 }[event.key], field = event.target.dataset?.f;
		if (nudge && (field === 'x' || field === 'y')) { event.preventDefault(); const value = (Number(event.target.value) || 0) + nudge * (event.shiftKey ? 10 : 1); event.target.value = String(value); set(field, value); }
	});
	body.addEventListener('keydown', event => { if (event.target.matches('input')) { event.stopPropagation(); if (event.key === 'Enter' || event.key === 'Escape') { event.target.blur(); } } });

	// The line to the agent: about the layer picked, the stretch selected, or this moment.
	const asking = panel.querySelector('.vp-ask'), wish = asking.querySelector('textarea');
	const chip = () => {
		const holder = asking.querySelector('.vp-chip'), stretch = loopIn !== undefined && loopOut !== undefined;
		holder.innerHTML = selected ? `${glyph(iconOf(selected))}<span>${escape(titleOf(selected))}</span>` : `${glyph(stretch ? 'loop' : 'video')}<span>${stretch ? `${short(loopIn)} to ${short(loopOut)}` : short(t)}</span>`;
		wish.placeholder = selected ? 'Ask for a change to this' : stretch ? 'Ask for a change to this stretch' : 'Ask for a change to the film';
	};
	const size = () => { wish.style.height = '22px'; wish.style.height = `${Math.min(90, Math.max(22, wish.scrollHeight))}px`; };
	const ask = async send => {
		const text = wish.value.trim();
		if (!text) { wish.focus(); return; }
		pause();
		await rewording;
		const beat = beatAt(t), stretch = loopIn !== undefined && loopOut !== undefined ? [loopIn, loopOut] : undefined, seen = selected && seenAt(selected.key);
		const corners = selected?.group.visible ? film.stage.cornersOf(selected) : undefined;
		const xs = corners?.map(c => Math.round(c[0])), ys = corners?.map(c => Math.round(c[1]));
		const about = selected ? `${selected.kind} layer "${nameOf(selected.key)}"${selected.strings?.length ? `, words: ${selected.strings.slice(0, 6).map(words => `"${edits.layers?.[selected.key]?.texts?.[words] ?? words}"`).join(', ')}` : ''}${corners ? `, at ${Math.min(...xs)}, ${Math.min(...ys)}, ${Math.max(...xs) - Math.min(...xs)} x ${Math.max(...ys) - Math.min(...ys)} px of the ${film.stage.width} x ${film.stage.height} frame (outlined in the picture)` : ', not on this frame'}${seen ? `, on screen ${seen[0].toFixed(1)} to ${seen[1].toFixed(1)} s` : ''}`.slice(0, 900) : undefined;
		say(send ? 'Sending\u2026' : 'Adding\u2026', 0);
		try {
			await hand({ t, text, ...(stretch ? { range: stretch } : {}), ...(beat ? { beat: beat.name } : {}), ...(about ? { about } : {}), ...(corners ? { corners } : {}) }, send);
			wish.value = ''; size();
			paint(); show();
		} catch (error) {
			console.error(error);
			say('Volt did not take it: is this film open in Volt?', 6000);
		}
	};
	wish.addEventListener('input', size);
	wish.addEventListener('keydown', event => {
		event.stopPropagation();
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void ask(true); }
		if (event.key === 'Escape') { wish.blur(); }
	});
	asking.addEventListener('click', event => { const how = event.target.closest('[data-ask]')?.dataset.ask; if (how) { void ask(how === 'send'); } });

	const loop = now => {
		const dt = (now - last) / 1000 * speed;
		last = now;
		if (playing && !drawing && !reading) {
			t += Math.min(dt, 0.25);
			const end = loopOut ?? d;
			if (t >= end) { t = loopIn ?? 0; sing(); }
			void draw();
		}
		requestAnimationFrame(loop);
	};

	/** Reads the film for the timeline and the checks; playback waits, and goes on where it was. */
	const review = async () => {
		const was = playing, from = t;
		playing = false; sing();
		while (drawing) { await new Promise(resolve => setTimeout(resolve, 30)); }
		reading = true; list(); paint();
		try {
			read = await readFilm(film, { onProgress: progress => { status.textContent = `Reading frames ${Math.round(progress * 100)}%`; } });
			checks = judge(film, read, sound);
		} catch (error) {
			console.error(error);
			checks = [{ id: 'error', label: 'Could not read the film', state: 'info', detail: String(error?.message ?? error), why: '' }];
		}
		if (status.textContent.startsWith('Reading')) { status.textContent = ''; }
		reading = false;
		t = from;
		await draw();
		list(); paint();
		playing = was; sing(); show();
	};

	show();
	list();
	void draw();
	requestAnimationFrame(loop);
	if (editing) { void restore().then(review); void watch(); }
	window.__player = { get edits() { return edits; }, change, pick: key => pick(film.stage?.layers.find(layer => layer.key === key)), save, describe: () => describeEdits(edits, film.source.written), go, toggle, get time() { return t; }, get checks() { return checks; }, note };
}
