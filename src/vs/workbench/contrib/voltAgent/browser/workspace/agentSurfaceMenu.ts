/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { AGENT_HOME_AUTOMATIONS_ICON_PATH, AGENT_HOME_SCRATCH_ICON_PATHS } from '../home/agentHomeIcons.js';

/** Registered in electron-browser/voltDevices.contribution.ts, which browser/ can't import. */
export const OPEN_DEVICE_PREVIEW_COMMAND_ID = 'volt.devices.openPreview';

/** Registered in scratchBoard.contribution.ts, which imports this host: a chat's board as a tab. */
export const OPEN_SCRATCH_IN_TOOLS_COMMAND_ID = 'workbench.action.voltScratchBoard.openInTools';

/** Registered in electron-browser/agentVisuals.contribution.ts, which browser/ can't import: a chat's design canvas as a tab. */
export const OPEN_CANVAS_IN_TOOLS_COMMAND_ID = 'volt.canvas.openInTools';

/** Registered in automations.contribution.ts, which imports this host: Automations as a tab. */
export const OPEN_AUTOMATIONS_IN_TOOLS_COMMAND_ID = 'voltAgent.automations.openInTools';

/** Registered in automations.contribution.ts: the workflow library beside the chat, as an Automations tab. */
export const OPEN_WORKFLOWS_IN_TOOLS_COMMAND_ID = 'voltAgent.workflows.openInTools';
/** The HTTP client's request editor beside the chat (registered in voltHttp.contribution.ts). */
export const OPEN_HTTP_IN_TOOLS_COMMAND_ID = 'volt.http.openInTools';

/** Lucide workflow: two cards joined by an elbow (the Workflows tab and its + menu row). */
export const WORKFLOWS_ICON_SHAPES: SvgIconShapes = [
	['rect', { x: 3, y: 3, width: 8, height: 8, rx: 2 }],
	['path', { d: 'M7 11v4a2 2 0 0 0 2 2h4' }],
	['rect', { x: 13, y: 13, width: 8, height: 8, rx: 2 }],
];

/** The Git Graph module's (contrib/voltGitGraph): the repository's commit graph as a tab. */
export { OPEN_GIT_GRAPH_IN_TOOLS_COMMAND_ID } from '../../../voltGitGraph/common/voltGitGraph.js';

/** Lucide git-graph (AriaIcons): two branches off a trunk, the Git Graph tab and its + menu row. */
export const GIT_GRAPH_ICON_SHAPES: SvgIconShapes = [
	['circle', { cx: 5, cy: 6, r: 3 }],
	['path', { d: 'M5 9v6' }],
	['circle', { cx: 5, cy: 18, r: 3 }],
	['path', { d: 'M12 3v18' }],
	['circle', { cx: 19, cy: 6, r: 3 }],
	['path', { d: 'M16 15.7A9 9 0 0 0 19 9' }],
];

/** A painter's palette: the design canvas, as its tab and the Designs rows show it (the + menu). */
export const CANVAS_ICON_SHAPES: SvgIconShapes = [
	['path', { d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z' }],
	['circle', { cx: 13.5, cy: 6.5, r: 0.75, fill: 'currentColor' }],
	['circle', { cx: 17.5, cy: 10.5, r: 0.75, fill: 'currentColor' }],
	['circle', { cx: 8.5, cy: 7.5, r: 0.75, fill: 'currentColor' }],
	['circle', { cx: 6.5, cy: 12.5, r: 0.75, fill: 'currentColor' }],
];

/** The Scratch notebook (the + menu, the chat's back-to-board rail). */
export const SCRATCH_ICON_SHAPES: SvgIconShapes = AGENT_HOME_SCRATCH_ICON_PATHS.map(d => ['path', { d }] as const);

/** Lucide notepad-text: a pad with lines of writing, for Notes (its tab row, the + menu). */
export const NOTES_ICON_SHAPES: SvgIconShapes = [
	['path', { d: 'M8 2v4' }],
	['path', { d: 'M12 2v4' }],
	['path', { d: 'M16 2v4' }],
	['rect', { x: 4, y: 4, width: 16, height: 18, rx: 2 }],
	['path', { d: 'M8 10h6' }],
	['path', { d: 'M8 14h8' }],
	['path', { d: 'M8 18h5' }],
];

/** Speech bubble with two text lines. */
/** The +/- stroke the agent window uses for Changes (the window's tools list, the + menu). */
export const CHANGES_ICON_PATH = 'M12 3v14m7-7H5m14 11H5';

/** An icon's shapes on a 24 grid, as [tag, attributes]. */
export type SvgIconShapes = readonly (readonly [string, Record<string, string | number>])[];

/** A closed folder: the Explorer in the right panel's sidebar, the window's tools list and the + menu. */
export const EXPLORER_ICON_SHAPES: SvgIconShapes = [
	['path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }],
	['path', { d: 'M2 10h20' }],
];

/** Related Chats (lucide messages-square): two speech bubbles, one behind the other, for a project's chats. */
export const RELATED_CHATS_ICON_SHAPES: SvgIconShapes = [
	['path', { d: 'M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z' }],
	['path', { d: 'M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1' }],
];

/** Lucide square-terminal, globe and smartphone: strokes like the other rows, instead of filled codicons. */
const TERMINAL_ICON_SHAPES: SvgIconShapes = [
	['rect', { x: 3, y: 3, width: 18, height: 18, rx: 2 }],
	['path', { d: 'm7 11 2-2-2-2' }],
	['path', { d: 'M11 13h4' }],
];
const BROWSER_ICON_SHAPES: SvgIconShapes = [
	['circle', { cx: 12, cy: 12, r: 10 }],
	['path', { d: 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20' }],
	['path', { d: 'M2 12h20' }],
];
const DEVICE_ICON_SHAPES: SvgIconShapes = [
	['rect', { x: 5, y: 2, width: 14, height: 20, rx: 2 }],
	['path', { d: 'M12 18h.01' }],
];

/** A plug, for the HTTP client (drawn on a 48 grid: halved here, its line doubled to match). */
const HTTP_ICON_SHAPES: SvgIconShapes = [
	['path', { d: 'm37 22l-3 3l-11-11l3-3c1.5-1.5 7-4 11 0s1.5 9.5 0 11m5-16l-5 5M11 26l3-3l11 11l-3 3c-1.5 1.5-7 4-11 0s-1.5-9.5 0-11m12 6l4-4M6 42l5-5m5-12l4-4', transform: 'scale(0.5)', 'stroke-width': 3 }],
];
export const SIDE_CHAT_ICON_PATH = 'M7 7H15M7 11H11M5 3H19C20.1046 3 21 3.89543 21 5V15C21 16.1046 20.1046 17 19 17H16L12.3536 20.6464C12.1583 20.8417 11.8417 20.8417 11.6464 20.6464L8 17H5C3.89543 17 3 16.1046 3 15V5C3 3.89543 3.89543 3 5 3Z';

/** Right-rail / tab-bar + menu rows that open an agent surface. */
export type AgentSurfaceMenuActionId = 'file' | 'terminal' | 'browser' | 'device' | 'changes' | 'gitGraph' | 'scratch' | 'notes' | 'canvas' | 'automations' | 'workflows' | 'http' | 'sideChat';

/** Each row's own command, registered in agentSurfaceHost.ts: opens it in the right panel of the chat on screen. */
export function surfaceOpenCommandId(id: AgentSurfaceMenuActionId): string {
	return `workbench.action.voltAgentTools.open.${id}`;
}

/**
 * The letter after Ctrl+Option (Ctrl+Alt+Shift off a Mac, where Ctrl+Alt is AltGr) that opens each row in the
 * agent layout: its first letter, Canvas taking V since Changes has C, Notes taking O since New Side Chat has N.
 */
export const SURFACE_OPEN_KEYS: Readonly<Record<AgentSurfaceMenuActionId, KeyCode>> = {
	file: KeyCode.KeyF,
	terminal: KeyCode.KeyT,
	browser: KeyCode.KeyB,
	device: KeyCode.KeyD,
	changes: KeyCode.KeyC,
	gitGraph: KeyCode.KeyG,
	scratch: KeyCode.KeyS,
	notes: KeyCode.KeyO,
	canvas: KeyCode.KeyV,
	automations: KeyCode.KeyA,
	workflows: KeyCode.KeyW,
	http: KeyCode.KeyH,
	sideChat: KeyCode.KeyN,
};

export interface IAgentSurfaceMenuItem {
	readonly id: AgentSurfaceMenuActionId;
	readonly label: string;
	readonly icon: ThemeIcon;
	/** Stroke path or shapes on a 24x24 box, drawn instead of `icon`. */
	readonly svgPath?: string | SvgIconShapes;
	/** Command id used only to look up a keybinding label (the row's own Ctrl+Option command). */
	readonly keybindingCommand?: string;
}

/** Hide the vertical Quick Open rail while the tabbed tools pane is showing. */
export function shouldHideAgentQuickOpenRail(surfacePaneOpen: boolean): boolean {
	return surfacePaneOpen;
}

/** Menu rows for the surface tab-bar +. */
export function agentSurfaceMenuItems(): readonly IAgentSurfaceMenuItem[] {
	const items: readonly IAgentSurfaceMenuItem[] = [
		{
			// Opens the Explorer in the files sidebar; typing in the menu's box still finds a file.
			id: 'file',
			label: localize('voltAgent.surfaceMenu.file', "File"),
			icon: Codicon.file,
			svgPath: EXPLORER_ICON_SHAPES,
		},
		{
			id: 'terminal',
			label: localize('voltAgent.surfaceMenu.terminal', "Terminal"),
			icon: Codicon.terminal,
			svgPath: TERMINAL_ICON_SHAPES,
		},
		{
			id: 'browser',
			label: localize('voltAgent.surfaceMenu.browser', "Browser"),
			icon: Codicon.globe,
			svgPath: BROWSER_ICON_SHAPES,
		},
		{
			// The iOS Simulator / Android Emulator preview.
			id: 'device',
			label: localize('voltAgent.surfaceMenu.device', "Device"),
			icon: Codicon.deviceMobile,
			svgPath: DEVICE_ICON_SHAPES,
		},
		{
			id: 'changes',
			label: localize('voltAgent.surfaceMenu.changes', "Changes"),
			icon: Codicon.diff,
			svgPath: CHANGES_ICON_PATH,
		},
		{
			// The project's commit graph: branches, refs, agents, search and a commit inspector.
			id: 'gitGraph',
			label: localize('voltAgent.surfaceMenu.gitGraph', "Git Graph"),
			icon: Codicon.gitCommit,
			svgPath: GIT_GRAPH_ICON_SHAPES,
		},
		{
			// The chat's board (or a clean one), drawn on in the chat's project.
			id: 'scratch',
			label: localize('voltAgent.surfaceMenu.scratch', "Scratch"),
			icon: Codicon.notebook,
			svgPath: SCRATCH_ICON_SHAPES,
		},
		{
			// The note last opened (or a new one): a page to write, plan and draw on.
			id: 'notes',
			label: localize('voltAgent.surfaceMenu.notes', "Notes"),
			icon: Codicon.note,
			svgPath: NOTES_ICON_SHAPES,
		},
		{
			// The chat's newest design canvas (or an empty one).
			id: 'canvas',
			label: localize('voltAgent.surfaceMenu.canvas', "Canvas"),
			icon: Codicon.symbolColor,
			svgPath: CANVAS_ICON_SHAPES,
		},
		{
			id: 'automations',
			label: localize('voltAgent.surfaceMenu.automations', "Automations"),
			icon: Codicon.zap,
			svgPath: AGENT_HOME_AUTOMATIONS_ICON_PATH,
		},
		{
			// Visual workflows: the library, then the builder.
			id: 'workflows',
			label: localize('voltAgent.surfaceMenu.workflows', "Workflows"),
			icon: Codicon.typeHierarchy,
			svgPath: WORKFLOWS_ICON_SHAPES,
		},
		{
			// The HTTP client: send and save requests (.http files), see responses.
			id: 'http',
			label: localize('voltAgent.surfaceMenu.http', "Volt Client"),
			icon: Codicon.plug,
			svgPath: HTTP_ICON_SHAPES,
		},
		{
			id: 'sideChat',
			label: localize('voltAgent.surfaceMenu.sideChat', "New Side Chat"),
			icon: Codicon.commentDiscussion,
			svgPath: SIDE_CHAT_ICON_PATH,
		},
	];
	return items.map(item => ({ ...item, keybindingCommand: surfaceOpenCommandId(item.id) }));
}

/** Maps a + menu action to the surface kind it opens (file uses the file opener, not a draft alone). */
export function surfaceKindForMenuAction(id: AgentSurfaceMenuActionId): 'file' | 'terminal' | 'browser' | 'device' | 'changes' | 'gitGraph' | 'scratch' | 'notes' | 'canvas' | 'automations' | 'chat' {
	switch (id) {
		case 'file':
			return 'file';
		case 'terminal':
			return 'terminal';
		case 'browser':
			return 'browser';
		case 'device':
			return 'device';
		case 'changes':
			return 'changes';
		case 'gitGraph':
			return 'gitGraph';
		case 'scratch':
			return 'scratch';
		case 'notes':
			return 'notes';
		case 'canvas':
			return 'canvas';
		case 'automations':
		case 'workflows':
		case 'http':
			return 'automations';
		case 'sideChat':
			return 'chat';
		default: {
			const unknown: never = id;
			return unknown;
		}
	}
}

/** A 16px stroke glyph from a 24x24 path or shapes, colored by the text around it. */
export function createSurfaceStrokeIcon(doc: Document, shape: string | SvgIconShapes): SVGElement {
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.classList.add('volt-agent-surface-stroke-icon');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	// 1.5 in the 24 grid matches a codicon's line (1px at 16px) at whatever size the icon is drawn.
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const [tag, attributes] of typeof shape === 'string' ? [['path', { d: shape }] as const] : shape) {
		const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
		for (const [name, value] of Object.entries(attributes)) {
			element.setAttribute(name, String(value));
		}
		svg.appendChild(element);
	}
	return svg;
}
