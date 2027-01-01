/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';

export const AGENT_HOME_SEARCH_ICON_PATH = 'm21 21l-4.343-4.343m0 0A8 8 0 1 0 5.343 5.343a8 8 0 0 0 11.314 11.314';
/** Paper plane for New Chat in the sidebar header and rail. */
export const AGENT_HOME_NEW_CHAT_ICON_PATH = 'm8.87 6.133l5.863-1.938c3.3-1.09 4.95-1.636 5.825-.76c.875.874.33 2.524-.761 5.825l-1.937 5.862c-1.236 3.74-1.854 5.61-2.98 5.838a2 2 0 0 1-.725.013c-1.136-.19-1.842-2.037-3.253-5.732c-.27-.703-.404-1.055-.645-1.328a2 2 0 0 0-.178-.178c-.273-.241-.624-.376-1.328-.644c-3.695-1.412-5.542-2.118-5.732-3.254c-.04-.24-.035-.486.013-.724c.228-1.126 2.098-1.744 5.838-2.98m3.93 5.054l2.698-2.698';
/** Folder-plus outline for New project; stroke follows currentColor, square caps. */
export const AGENT_HOME_NEW_PROJECT_ICON_PATH = 'M22 11V6H11L9 3.5H2V20h11m7-5v3m0 0v3m0-3h-3m3 0h3';
/** Folder outline from the agent sidebar spec; stroke follows currentColor. */
export const AGENT_HOME_FOLDER_ICON_PATH = 'M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2';
/** Folder on the chat-row hover card; stroke follows currentColor. */
export const AGENT_SESSION_HOVER_FOLDER_ICON_PATH = 'M4 21H20C21.1046 21 22 20.1046 22 19V8C22 6.89543 21.1046 6 20 6H11L9.29687 3.4453C9.1114 3.1671 8.79917 3 8.46482 3H4C2.89543 3 2 3.89543 2 5V19C2 20.1046 2.89543 21 4 21Z';
/** Filter bars for group headers; stroke follows currentColor. */
export const AGENT_HOME_FILTER_ICON_PATH = 'M2 5.5h20M5.333 12h13.334m-9.334 6.5h5.334';
/** Status arcs + center dot used in the home filter Grouping / Ordering menus. */
export const AGENT_HOME_STATUS_ICON_PATHS = [
	'M10.1 2.18a9.93 9.93 0 0 1 3.8 0',
	'M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7',
	'M21.82 10.1a9.93 9.93 0 0 1 0 3.8',
	'M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69',
	'M13.9 21.82a9.94 9.94 0 0 1-3.8 0',
	'M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7',
	'M2.18 13.9a9.93 9.93 0 0 1 0-3.8',
	'M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69',
] as const;

function createHomeSvgIcon(extraClass: string, pathD: string, options?: {
	readonly viewBox?: string;
	readonly strokeWidth?: string;
	readonly filled?: boolean;
	readonly strokeLinecap?: string;
	readonly strokeLinejoin?: string | null;
}): HTMLElement {
	const el = $(`span.volt-agent-svg-icon.${extraClass}`);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', options?.viewBox ?? '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', pathD);
	if (options?.filled) {
		path.setAttribute('fill', 'currentColor');
		path.setAttribute('stroke', 'none');
	} else {
		path.setAttribute('fill', 'none');
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', options?.strokeWidth ?? '1.5');
		path.setAttribute('stroke-linecap', options?.strokeLinecap ?? 'round');
		if (options?.strokeLinejoin !== null) {
			path.setAttribute('stroke-linejoin', options?.strokeLinejoin ?? 'round');
		}
	}
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

export function createHomeSearchIcon(): HTMLElement {
	return createHomeSvgIcon('search', AGENT_HOME_SEARCH_ICON_PATH);
}

/** A speech bubble with two lines of text and a tail at the bottom left: a chat about something (Fleet's Ask). */
const AGENT_HOME_CHAT_BUBBLE_ICON_PATH = 'M7 9H17M7 13H11M22 12C22 17.5228 17.5228 22 12 22H3.10288C2.67314 22 2.44361 21.4937 2.72681 21.1705L4.73812 18.875C3.04094 17.0829 2 14.663 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12Z';

export function createHomeChatBubbleIcon(): HTMLElement {
	// The weight it was drawn with, as New Chat's paper plane.
	return createHomeSvgIcon('chat-bubble', AGENT_HOME_CHAT_BUBBLE_ICON_PATH, { strokeWidth: '1' });
}

export function createHomeNewChatIcon(): HTMLElement {
	return createHomeSvgIcon('new-chat', AGENT_HOME_NEW_CHAT_ICON_PATH, { strokeWidth: '1' });
}

/** A notebook with its tabs, for Scratch beside New Chat. */
export const AGENT_HOME_SCRATCH_ICON_PATHS = [
	'M2 6h4',
	'M2 10h4',
	'M2 14h4',
	'M2 18h4',
	'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-16a2 2 0 0 1 2 -2z',
	'M15 2v20',
	'M15 7h5',
	'M15 12h5',
	'M15 17h5',
] as const;

export function createHomeScratchIcon(): HTMLElement {
	return createHomeStrokeIcon('scratch', AGENT_HOME_SCRATCH_ICON_PATHS, '1');
}

export function createHomeNewProjectIcon(): HTMLElement {
	return createHomeSvgIcon('new-project', AGENT_HOME_NEW_PROJECT_ICON_PATH, {
		strokeWidth: '2',
		strokeLinecap: 'square',
		strokeLinejoin: null,
	});
}

export function createHomeFolderIcon(): HTMLElement {
	return createHomeSvgIcon('folder', AGENT_HOME_FOLDER_ICON_PATH, { strokeWidth: '1' });
}

/** Folder glyph for the chat-row hover card (stroke 1.5, round caps). */
export function createSessionHoverFolderIcon(): HTMLElement {
	return createHomeSvgIcon('session-folder', AGENT_SESSION_HOVER_FOLDER_ICON_PATH, { strokeWidth: '1.5' });
}

/** Git branch drawn like the hover card's folder (24 grid, round stroke) so the two rows match. */
export const AGENT_SESSION_HOVER_BRANCH_ICON_PATHS = [
	'M6 3v12',
	'M21 6a3 3 0 1 1-6 0a3 3 0 0 1 6 0',
	'M9 18a3 3 0 1 1-6 0a3 3 0 0 1 6 0',
	'M18 9a9 9 0 0 1-9 9',
] as const;

/** Branch glyph for the chat-row hover card (stroke 1.5, round caps), the folder's twin. */
export function createSessionHoverBranchIcon(): HTMLElement {
	return createHomeStrokeIcon('session-branch', AGENT_SESSION_HOVER_BRANCH_ICON_PATHS, '1.5');
}

/** A clock drawn like the hover card's folder and branch (24 grid, round stroke). */
export const AGENT_SESSION_HOVER_CLOCK_ICON_PATHS = [
	'M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0',
	'M12 7v5l3 2',
] as const;

/** Clock glyph for the hover card's last-run note (stroke 1.5, round caps), so its three row icons match. */
export function createSessionHoverClockIcon(): HTMLElement {
	return createHomeStrokeIcon('session-clock', AGENT_SESSION_HOVER_CLOCK_ICON_PATHS, '1.5');
}

/** Edit queued message: a pencil (Edit_Pencil_01); stroke follows currentColor. */
export const AGENT_QUEUE_EDIT_ICON_PATH = 'M12 8.00012L4 16.0001V20.0001L8 20.0001L16 12.0001M12 8.00012L14.8686 5.13146L14.8704 5.12976C15.2652 4.73488 15.463 4.53709 15.691 4.46301C15.8919 4.39775 16.1082 4.39775 16.3091 4.46301C16.5369 4.53704 16.7345 4.7346 17.1288 5.12892L18.8686 6.86872C19.2646 7.26474 19.4627 7.46284 19.5369 7.69117C19.6022 7.89201 19.6021 8.10835 19.5369 8.3092C19.4628 8.53736 19.265 8.73516 18.8695 9.13061L18.8686 9.13146L16 12.0001M12 8.00012L16 12.0001';

export function createQueueEditIcon(): HTMLElement {
	return createHomeSvgIcon('queue-edit', AGENT_QUEUE_EDIT_ICON_PATH, { strokeWidth: '1' });
}

/** Send in new chat: the sidebar's New Chat paper plane, drawn a little heavier at the queue's size. */
export function createQueueSendIcon(): HTMLElement {
	return createHomeSvgIcon('queue-send', AGENT_HOME_NEW_CHAT_ICON_PATH, { strokeWidth: '1.4' });
}

/**
 * A chat's … menu, drawn as one set: the same 24px grid, every mark spanning 4 to 20 both ways
 * (no icon reads larger than its neighbours), 1px strokes at 16px, rounded joins.
 */
const AGENT_HOME_MENU_ICON_PATHS = {
	openInNewWindow: 'M14 4h6v6M10.5 13.5L20 4M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5',
	openProjectChats: 'M4 17.5V6a2 2 0 0 1 2-2h3.2l2 2.5H16a2 2 0 0 1 2 2V11M4 17.5l1.9-5.1A2 2 0 0 1 7.8 11H19a1 1 0 0 1 .95 1.32l-1.8 6.3A2 2 0 0 1 16.2 20H6a2 2 0 0 1-2-2z',
	openMultiple: 'M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM6 15a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2',
	rename: 'M16 4.6a2.12 2.12 0 0 1 3 3L8 18.6L4 20l1.4-4zM14 6.6l3 3',
	leaveGroup: 'M4 18V6a2 2 0 0 1 2-2h3.2l2 2.5H18a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM9.5 13.5h5',
	archive: 'M5 4h14a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5.5 9v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4',
} as const;

export type AgentHomeMenuIcon = keyof typeof AGENT_HOME_MENU_ICON_PATHS;

export function createHomeMenuIcon(kind: AgentHomeMenuIcon): HTMLElement {
	return createHomeSvgIcon(`menu-${kind}`, AGENT_HOME_MENU_ICON_PATHS[kind], { strokeWidth: '1.5' });
}

/** A count of chats (a ticket's second line): the rail's Chats paper plane, at the line's size. */
export function createHomeChatsIcon(): HTMLElement {
	return createHomeSvgIcon('chats', AGENT_HOME_NEW_CHAT_ICON_PATH, { strokeWidth: '1.5' });
}

export function createHomeFilterIcon(): HTMLElement {
	return createHomeSvgIcon('filter', AGENT_HOME_FILTER_ICON_PATH, { strokeWidth: '1.5' });
}

/** Broken-ring status glyph (stroke currentColor, width 1) for filter menu Status rows. */
export function createHomeStatusIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.status');
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of AGENT_HOME_STATUS_ICON_PATHS) {
		const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		path.setAttribute('fill', 'none');
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', '1');
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(path);
	}
	const dot = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'circle');
	dot.setAttribute('cx', '12');
	dot.setAttribute('cy', '12');
	dot.setAttribute('r', '1');
	dot.setAttribute('fill', 'none');
	dot.setAttribute('stroke', 'currentColor');
	dot.setAttribute('stroke-width', '1');
	dot.setAttribute('stroke-linecap', 'round');
	dot.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(dot);
	el.appendChild(svg);
	return el;
}

/** Two offset folders: a row that spans several folders or repositories. */
export const AGENT_HOME_FOLDERS_ICON_PATHS = [
	'M3 9h3.5l2 2H15a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2H3a2 2 0 0 1 -2 -2v-7a2 2 0 0 1 2 -2',
	'M5 9V7a2 2 0 0 1 2 -2h3.5l2 2H19a2 2 0 0 1 2 2v5a2 2 0 0 1 -2 2h-2',
] as const;
/** Drive outline for the Environment grouping (status lights are drawn as dots). */
export const AGENT_HOME_ENVIRONMENT_ICON_PATH = 'M2 9a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2H4a2 2 0 0 1 -2 -2z';

function createHomeStrokeIcon(extraClass: string, paths: readonly string[], strokeWidth: string, dots: readonly [number, number][] = []): HTMLElement {
	const el = $(`span.volt-agent-svg-icon.${extraClass}`);
	const svg = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of paths) {
		const path = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		path.setAttribute('fill', 'none');
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', strokeWidth);
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(path);
	}
	for (const [cx, cy] of dots) {
		const dot = el.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'circle');
		dot.setAttribute('cx', String(cx));
		dot.setAttribute('cy', String(cy));
		dot.setAttribute('r', '1');
		dot.setAttribute('fill', 'currentColor');
		svg.appendChild(dot);
	}
	el.appendChild(svg);
	return el;
}

/** Three stacked layers: a chat's Artifacts row. */
const AGENT_HOME_ARTIFACTS_ICON_PATHS = [
	'M8.64298 3.14559L6.93816 3.93362C4.31272 5.14719 3 5.75397 3 6.75C3 7.74603 4.31272 8.35281 6.93817 9.56638L8.64298 10.3544C10.2952 11.1181 11.1214 11.5 12 11.5C12.8786 11.5 13.7048 11.1181 15.357 10.3544L17.0618 9.56638C19.6873 8.35281 21 7.74603 21 6.75C21 5.75397 19.6873 5.14719 17.0618 3.93362L15.357 3.14559C13.7048 2.38186 12.8786 2 12 2C11.1214 2 10.2952 2.38186 8.64298 3.14559Z',
	'M20.788 11.0972C20.9293 11.2959 21 11.5031 21 11.7309C21 12.7127 19.6873 13.3109 17.0618 14.5072L15.357 15.284C13.7048 16.0368 12.8786 16.4133 12 16.4133C11.1214 16.4133 10.2952 16.0368 8.64298 15.284L6.93817 14.5072C4.31272 13.3109 3 12.7127 3 11.7309C3 11.5031 3.07067 11.2959 3.212 11.0972',
	'M20.3767 16.2661C20.7922 16.5971 21 16.927 21 17.3176C21 18.2995 19.6873 18.8976 17.0618 20.0939L15.357 20.8707C13.7048 21.6236 12.8786 22 12 22C11.1214 22 10.2952 21.6236 8.64298 20.8707L6.93817 20.0939C4.31272 18.8976 3 18.2995 3 17.3176C3 16.927 3.20778 16.5971 3.62334 16.2661',
] as const;
/** An artifact folder row, folded. */
const AGENT_HOME_ARTIFACT_FOLDER_ICON_PATH = 'M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2';
/** An artifact folder row, open. */
const AGENT_HOME_ARTIFACT_FOLDER_OPEN_ICON_PATH = 'M3.74999 9.77602C3.86203 9.7589 3.97698 9.75 4.09426 9.75H19.9057C20.023 9.75 20.138 9.7589 20.25 9.77602M3.74999 9.77602C2.55399 9.9588 1.68982 11.0788 1.86688 12.3182L2.72402 18.3182C2.88237 19.4267 3.83169 20.25 4.95141 20.25H19.0486C20.1683 20.25 21.1176 19.4267 21.276 18.3182L22.1331 12.3182C22.3102 11.0788 21.446 9.9588 20.25 9.77602M3.74999 9.77602V6C3.74999 4.75736 4.75735 3.75 5.99999 3.75H9.87867C10.2765 3.75 10.658 3.90804 10.9393 4.18934L13.0607 6.31066C13.342 6.59197 13.7235 6.75 14.1213 6.75H18C19.2426 6.75 20.25 7.75736 20.25 9V9.77602';

/** Lucide messages-square: two speech bubbles, one behind the other (Related Chats in the side toolbar, Side Chats under a chat). */
export const AGENT_HOME_SIDE_CHATS_ICON_PATHS = [
	'M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z',
	'M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1',
] as const;

export function createHomeSideChatsIcon(): HTMLElement {
	return createHomeStrokeIcon('side-chats', AGENT_HOME_SIDE_CHATS_ICON_PATHS, '1.2');
}

export function createHomeArtifactsIcon(): HTMLElement {
	return createHomeStrokeIcon('artifacts', AGENT_HOME_ARTIFACTS_ICON_PATHS, '1.2');
}

export function createHomeArtifactFolderIcon(open: boolean): HTMLElement {
	return createHomeStrokeIcon(open ? 'artifact-folder-open' : 'artifact-folder', [open ? AGENT_HOME_ARTIFACT_FOLDER_OPEN_ICON_PATH : AGENT_HOME_ARTIFACT_FOLDER_ICON_PATH], '1.2');
}

export function createHomeFoldersIcon(): HTMLElement {
	return createHomeStrokeIcon('folders', AGENT_HOME_FOLDERS_ICON_PATHS, '1');
}

export function createHomeEnvironmentIcon(): HTMLElement {
	return createHomeStrokeIcon('environment', [AGENT_HOME_ENVIRONMENT_ICON_PATH], '1.25', [[15, 12], [18, 12]]);
}

/** Two stacked squares with a minus, for Collapse All in the sidebar header (the Explorer's collapse glyph, in outline). */
export const AGENT_HOME_COLLAPSE_ALL_ICON_PATHS = [
	'M5 8h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z',
	'M7 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2',
	'M7.5 14.5h6',
] as const;

export function createHomeCollapseAllIcon(): HTMLElement {
	return createHomeStrokeIcon('collapse-all', AGENT_HOME_COLLAPSE_ALL_ICON_PATHS, '1');
}

/** Folder with a centered plus for the Open Workspace header control. */
export const AGENT_HOME_OPEN_WORKSPACE_ICON_PATHS = [
	'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z',
	'M12 10v6',
	'M9 13h6',
] as const;

export function createHomeOpenWorkspaceIcon(): HTMLElement {
	return createHomeStrokeIcon('open-workspace', AGENT_HOME_OPEN_WORKSPACE_ICON_PATHS, '1');
}

/** Settings gear for the sidebar footer: a toothed outline around a ring. */
export const AGENT_HOME_SETTINGS_ICON_PATHS = [
	'M14 21h-4l-.551-2.48a6.991 6.991 0 0 1-1.819-1.05l-2.424.763-2-3.464 1.872-1.718a7.055 7.055 0 0 1 0-2.1L3.206 9.232l2-3.464 2.424.763A6.992 6.992 0 0 1 9.45 5.48L10 3h4l.551 2.48a6.992 6.992 0 0 1 1.819 1.05l2.424-.763 2 3.464-1.872 1.718a7.05 7.05 0 0 1 0 2.1l1.872 1.718-2 3.464-2.424-.763a6.99 6.99 0 0 1-1.819 1.052L14 21z',
	'M15 12a3 3 0 1 1-6 0a3 3 0 0 1 6 0',
] as const;

/** Automations: a clock in a dashed ring (the run that comes round again). */
export const AGENT_HOME_AUTOMATIONS_ICON_PATH = 'M12 2C12.3375 2 12.6711 2.01672 13 2.04938M12 2C11.6625 2 11.3289 2.01672 11 2.04938M12 2C17.5228 2 22 6.47715 22 12M2.04938 11C2.01672 11.3289 2 11.6625 2 12C2 12.3375 2.01672 12.6711 2.04938 13M12 22C11.6625 22 11.3289 21.9833 11 21.9506M12 22C12.3375 22 12.6711 21.9833 13 21.9506M12 22C17.5228 22 22 17.5228 22 12M22 12C22 12.3375 21.9833 12.6711 21.9506 13M22 12C22 11.6625 21.9833 11.3289 21.9506 11M17.8413 3.88251C17.5728 3.68977 17.2923 3.5085 17 3.33975C16.7077 3.171 16.4105 3.01868 16.1093 2.88251M3.88251 6.15866C3.68977 6.42717 3.5085 6.70772 3.33975 7C3.171 7.29228 3.01868 7.58954 2.88251 7.89071M6.15866 20.1175C6.42718 20.3102 6.70772 20.4915 7 20.6603C7.29228 20.829 7.58954 20.9813 7.89071 21.1175M20.1175 17.8413C20.3102 17.5728 20.4915 17.2923 20.6603 17C20.829 16.7077 20.9813 16.4105 21.1175 16.1093M21.1175 7.89081C20.9813 7.58964 20.829 7.29238 20.6603 7.0001C20.4915 6.70781 20.3102 6.42727 20.1175 6.15876M7.89072 2.8826C7.58955 3.01878 7.29229 3.17109 7.00001 3.33984C6.70772 3.50859 6.42718 3.68987 6.15867 3.8826M2.88251 16.1094C3.01868 16.4106 3.171 16.7078 3.33975 17.0001C3.5085 17.2924 3.68978 17.5729 3.88251 17.8414M16.1093 21.1176C16.4105 20.9814 16.7077 20.8291 17 20.6604C17.2923 20.4916 17.5728 20.3103 17.8413 20.1176M12 6V12L16 16';

export function createHomeAutomationsIcon(): HTMLElement {
	return createHomeStrokeIcon('automations', [AGENT_HOME_AUTOMATIONS_ICON_PATH], '1.5');
}

export function createHomeSettingsIcon(): HTMLElement {
	return createHomeStrokeIcon('settings', AGENT_HOME_SETTINGS_ICON_PATHS, '1');
}

/** Lucide circle-user-round: the account while signed out, as round as the picture that replaces it. */
export const AGENT_HOME_ACCOUNT_ICON_PATHS = [
	'M18 20a6 6 0 0 0-12 0',
	'M16 10a4 4 0 1 1-8 0a4 4 0 0 1 8 0',
	'M22 12a10 10 0 1 1-20 0a10 10 0 0 1 20 0',
] as const;

export function createHomeAccountIcon(): HTMLElement {
	return createHomeStrokeIcon('account', AGENT_HOME_ACCOUNT_ICON_PATHS, '1.5');
}

/** Lucide puzzle for Skills & Plugins: a piece that plugs in, unlike VS Code's Extensions (blocks) beside it and the Plugins group (package) in its list. */
export const AGENT_HOME_CUSTOMIZE_ICON_PATHS = [
	'M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z',
] as const;

export function createHomeCustomizeIcon(): HTMLElement {
	return createHomeStrokeIcon('customize', AGENT_HOME_CUSTOMIZE_ICON_PATHS, '1.5');
}

/** Lucide git-pull-request-arrow for the footer's Pull Requests, stroked like Customize beside it. */
export const AGENT_HOME_PULL_REQUESTS_ICON_PATHS = [
	'M8 6a3 3 0 1 1-6 0a3 3 0 0 1 6 0',
	'M5 9v12',
	'M22 18a3 3 0 1 1-6 0a3 3 0 0 1 6 0',
	'm15 9-3-3 3-3',
	'M12 6h5a2 2 0 0 1 2 2v7',
] as const;

export function createHomePullRequestsIcon(): HTMLElement {
	return createHomeStrokeIcon('pull-requests', AGENT_HOME_PULL_REQUESTS_ICON_PATHS, '1.5');
}

/** Lucide inbox: what waits on you lands here. */
export const AGENT_HOME_INBOX_ICON_PATHS = [
	'M22 12h-6l-2 3h-4l-2-3H2',
	'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
] as const;

export function createHomeInboxIcon(): HTMLElement {
	return createHomeStrokeIcon('inbox', AGENT_HOME_INBOX_ICON_PATHS, '1.5');
}

/** Lucide library: books on a shelf. */
export const AGENT_HOME_LIBRARY_ICON_PATHS = [
	'm16 6 4 14',
	'M12 6v14',
	'M8 8v12',
	'M4 4v16',
] as const;

export function createHomeLibraryIcon(): HTMLElement {
	return createHomeStrokeIcon('library', AGENT_HOME_LIBRARY_ICON_PATHS, '1.5');
}

/** Subagents: an agent on top and the two it hands work to, linked. */
export const AGENT_HOME_SUBAGENT_ICON_PATHS = [
	'M12 2.5a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
	'M5.5 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
	'M18.5 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
	'm10.5 8.1-3.5 7.3',
	'm13.5 8.1 3.5 7.3',
	'M8.5 18h7',
] as const;

export function createHomeSubagentIcon(): HTMLElement {
	return createHomeStrokeIcon('subagent', AGENT_HOME_SUBAGENT_ICON_PATHS, '1.5');
}

/** Lucide rotate-cw for the footer's Check for Updates, stroked like the icons beside it. */
export const AGENT_HOME_REFRESH_ICON_PATHS = [
	'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8',
	'M21 3v5h-5',
] as const;

export function createHomeRefreshIcon(): HTMLElement {
	return createHomeStrokeIcon('refresh', AGENT_HOME_REFRESH_ICON_PATHS, '1.5');
}

/** Laptop outline for On This Mac. */
export const AGENT_HOME_LAPTOP_ICON_PATHS = [
	'M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1 -1',
	'M2 19h20',
] as const;
/** GitLab tanuki outline. */
/** Git's diamond with its branch, for the Git Repo row of the Open Workspace menu. */
export const AGENT_HOME_GIT_ICON_PATHS = [
	'M13.446 2.6l7.955 7.954a2.045 2.045 0 0 1 0 2.892l-7.955 7.955a2.045 2.045 0 0 1 -2.892 0l-7.955 -7.955a2.045 2.045 0 0 1 0 -2.892l7.955 -7.955a2.045 2.045 0 0 1 2.892 0z',
	'M15 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0',
	'M11 8a1 1 0 1 0 2 0a1 1 0 1 0 -2 0',
	'M11 16a1 1 0 1 0 2 0a1 1 0 1 0 -2 0',
	'M12 15v-6',
	'M15 11l-2 -2',
	'M11 7l-1.9 -1.9',
] as const;
export const AGENT_HOME_GITLAB_ICON_PATH = 'M12 21l-9.5-7l2.5-10l3 7h8l3-7l2.5 10z';
/** Bitbucket bucket outline. */
export const AGENT_HOME_BITBUCKET_ICON_PATHS = [
	'M3 4h18l-2.7 16H5.7z',
	'M9.3 10h5.4l-.8 4.5h-3.8z',
] as const;

export function createHomeLaptopIcon(): HTMLElement {
	return createHomeStrokeIcon('laptop', AGENT_HOME_LAPTOP_ICON_PATHS, '1.25');
}

export function createHomeGitIcon(): HTMLElement {
	return createHomeStrokeIcon('git', AGENT_HOME_GIT_ICON_PATHS, '1.25');
}

export function createHomeGitLabIcon(): HTMLElement {
	return createHomeStrokeIcon('gitlab', [AGENT_HOME_GITLAB_ICON_PATH], '1.25');
}

export function createHomeBitbucketIcon(): HTMLElement {
	return createHomeStrokeIcon('bitbucket', AGENT_HOME_BITBUCKET_ICON_PATHS, '1.25');
}

const STATUS_RING = 'M21 12a9 9 0 1 1 -18 0a9 9 0 0 1 18 0';

/** An issue ring with a plus in it, for New Issue. */
export function createHomeNewIssueIcon(): HTMLElement {
	return createHomeStrokeIcon('new-issue', [STATUS_RING, 'M12 8.5v7', 'M8.5 12h7'], '1.5');
}

/** Alarm clock: face, hands, the two bells on top and the feet. */
const STATUS_ALARM_PATHS = [
	'M20 13a8 8 0 1 1 -16 0a8 8 0 0 1 16 0',
	'M12 9v4l2 2',
	'M5 3L2 6',
	'M22 6l-3 -3',
	'M6.38 18.7L4 21',
	'M17.64 18.67L20 21',
];

/** Speech bubble with a question mark, tail at the bottom left. */
const STATUS_INPUT_PATHS = [
	'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719',
	'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3',
	'M12 17h.01',
];

/** Pencil writing over an open ring. */
const STATUS_DRAFT_PATHS = [
	'M12 15l8.385 -8.415a2.1 2.1 0 0 0 -2.97 -2.97l-8.415 8.385v3h3z',
	'M16 5l3 3',
	'M9 7.07a7 7 0 0 0 1 13.93a7 7 0 0 0 6.929 -6',
];

/** Ring with an exclamation mark: usage limit and failure share it, the color tells them apart. */
const STATUS_ALERT_PATHS = [STATUS_RING, 'M12 7.5v5.5', 'M12 16.5v.01'];

/** Glyph in an agent tab's status badge. Working spins a broken ring (agentHomePane.css). */
export function createHomeStatusBadgeIcon(kind: 'input' | 'working' | 'woke' | 'done' | 'draft' | 'limited' | 'failed'): HTMLElement {
	switch (kind) {
		case 'input':
			return createHomeStrokeIcon('status-input', STATUS_INPUT_PATHS, '1.5');
		case 'woke':
			return createHomeStrokeIcon('status-woke', STATUS_ALARM_PATHS, '1.5');
		case 'working':
			return createHomeStrokeIcon('status-working', AGENT_HOME_STATUS_ICON_PATHS, '1.5');
		case 'done':
			return createHomeStrokeIcon('status-done', [STATUS_RING, 'M8.5 12.5l2.5 2.5l4.5 -5'], '1.5');
		case 'draft':
			return createHomeStrokeIcon('status-draft', STATUS_DRAFT_PATHS, '1.5');
		case 'limited':
			return createHomeStrokeIcon('status-limited', STATUS_ALERT_PATHS, '1.5');
		case 'failed':
			return createHomeStrokeIcon('status-failed', STATUS_ALERT_PATHS, '1.5');
		default: {
			const unexpected: never = kind;
			return unexpected;
		}
	}
}

/**
 * Basicons line icons (basicons.xyz) for the group headers' right end: 24×24 outlines stroked in
 * currentColor, 1.5 wide like the sidebar's other drawn icons.
 */
export const AGENT_HOME_GROUP_ICON_PATHS = {
	attention: 'M13.7992 21.5C14.4341 21.9259 15.2866 21.6901 15.6302 20.9936M3.03813 5.08204C2.53165 6.09622 2.19768 7.21688 2.0645 8.38977C2.02594 8.72938 2.00421 9.07337 2 9.42042M20.5 5.08199C19.7351 3.7531 18.3236 2.50837 17.1244 1.71283M5.79219 11.0657L6.05171 12.0655C6.61598 14.2392 6.55954 16.535 5.88918 18.6763L5.52154 19.8508L22.375 15.4409L21.4878 14.6137C19.87 13.1051 18.709 11.146 18.1448 8.97228L17.8853 7.97253C17.0182 4.63241 13.3171 2.50246 10.0813 3.39743C6.84544 4.29241 4.92515 7.72563 5.79219 11.0657Z',
	working: 'M3 12H6L9 21L16 3L18 12H21',
	draft: 'M3.9933 17.0268L17.4029 3.61716C18.2258 2.79428 19.56 2.79428 20.3828 3.61716C21.2057 4.44004 21.2057 5.7742 20.3828 6.59708L6.97322 20.0067L3 21L3.9933 17.0268Z',
	done: 'M21.9506 11C21.9833 11.3289 22 11.6625 22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C13.4222 2 14.7751 2.2969 16 2.83209M9 11L12 14L22 4',
	pinned: 'M14.0538 16.8032L19.8584 6.74939C20.1499 6.2446 19.9769 5.59914 19.4721 5.30771L13.9882 2.14157C13.4834 1.85014 12.838 2.02309 12.5465 2.52787L6.74196 12.5817M14.0538 16.8032L10.3979 14.6925M14.0538 16.8032L16.7958 18.3863M6.74196 12.5817L4 10.9986M6.74196 12.5817L10.3979 14.6925M10.3979 14.6925L6.17638 22.0044',
	settled: 'M20 10V19.5C20 20.3284 19.3284 21 18.5 21H5.5C4.67157 21 4 20.3284 4 19.5V10M10 13H14M3 3H21C21.5523 3 22 3.44772 22 4V9C22 9.55228 21.5523 10 21 10H3C2.44772 10 2 9.55228 2 9V4C2 3.44772 2.44772 3 3 3Z',
	snooze: 'M17 2H21.1667L17 7H21.1667M12 6V12L16 16M13 2.04938C12.6711 2.01672 12.3375 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 11.6625 21.9833 11.3289 21.9506 11',
	date: 'M3 10H21M16 2V6M8 2V6M12 13V12.9805M12 16.0196V16M9 16.0196V16M5.99998 16.0195V16M9 19V18.9805M6 19V18.9805M15 13.0195V13M15 16.0195V16M12 19V18.9805M18 13.0195V13M18 16V15.9805M15 19V18.9805M5 22H19C20.1046 22 21 21.1046 21 20V6C21 4.89543 20.1046 4 19 4H5C3.89543 4 3 4.89543 3 6V20C3 21.1046 3.89543 22 5 22Z',
	cloud: 'M6.34141 9C7.16508 6.66962 9.38756 5 12 5C15.3137 5 18 7.68629 18 11C20.2091 11 22 12.7909 22 15C22 17.2091 20.2091 19 18 19H7C4.23858 19 2 16.7614 2 14C2 11.469 3.8806 9.37721 6.32069 9.04576',
	local: 'M1 20H23M4 16H20C20.5523 16 21 15.5523 21 15V5C21 4.44772 20.5523 4 20 4H4C3.44772 4 3 4.44772 3 5V15C3 15.5523 3.44772 16 4 16Z',
} as const satisfies Record<string, string>;

export type AgentHomeGroupIconId = keyof typeof AGENT_HOME_GROUP_ICON_PATHS;

/** A group header's icon from {@link AGENT_HOME_GROUP_ICON_PATHS}. */
export function createHomeGroupIcon(id: AgentHomeGroupIconId): HTMLElement {
	const el = createHomeSvgIcon(`group-${id}`, AGENT_HOME_GROUP_ICON_PATHS[id], { strokeWidth: '1.5' });
	const svg = el.querySelector('svg');
	svg?.setAttribute('width', '14');
	svg?.setAttribute('height', '14');
	return el;
}
