/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentCloudMachinesService } from '../cloud/agentCloudMachines.js';
import { createAwsIcon } from '../cloud/cloudIcons.js';
import { formatHourly, formatRemaining, isLiveMachine, isMachineStarting, machineLabel, machineStateLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import '../media/agentTitlebarHeader.css';
import { $, addDisposableListener, append, getWindow, isHTMLElement, runAtThisOrScheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { tildify } from '../../../../../base/common/labels.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { autorun } from '../../../../../base/common/observable.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { getLayoutMode, LayoutModeContext, onDidChangeLayoutMode } from '../../../../browser/parts/titlebar/layoutModeSwitch.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { AgentSessionStatus, IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { isLiveTaskState } from '../../../../services/voltRuntime/common/orchestration/agentTasks.js';
import { IAgentOrchestratorService } from '../../../../services/voltRuntime/common/orchestration/orchestrator.js';
import { isMultitaskTask } from '../../../../services/voltRuntime/common/orchestration/orchestratorViews.js';
import { IVoltSessionContextService, projectIdForRoot, uriFromStoredRoot } from '../../../../services/voltRuntime/common/sessionContext.js';
import { AGENT_HOME_NEW_CHAT_ICON_PATH } from '../home/agentHomeIcons.js';
import { scratchProjectLabel } from '../home/agentHomeWorkspace.js';
import { ISCMService, ISCMViewService } from '../../../scm/common/scm.js';
import { automationsTrail, OPEN_AUTOMATIONS_COMMAND_ID } from '../../../voltAutomations/common/voltAutomations.js';
import { IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { dateTimeFormat } from '../ui/dateTime/voltDateTime.js';
import { skillsTrail } from '../../../voltSkills/common/voltSkills.js';
import { IAgentPageCrumb } from '../customize/agentMarketplaceView.js';
import { AgentEditorInput, NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { onDidChangeShownAgentChat, shownAgentChat } from '../editor/agentShownChat.js';
import { localEnvironmentLabel } from '../home/agentHomeFilter.js';
import { ScratchBoardEditorInput } from '../scratchBoard/scratchBoardInput.js';
import { getComputerName, onDidChangeComputerName } from '../usage/agentComputerName.js';
import { AGENT_USAGE_INPUT_ID } from '../../../voltUsage/common/voltUsage.js';
import { displayComputerName, IUsageEnvironmentSelection, showUsageEnvironmentMenu, usageEnvironmentTriggerLabel, usageMachineName } from '../usage/agentUsageEnvironmentMenu.js';
import { subagentCountsLabel } from './agentSubagents.js';
import { setAgentTooltip } from './agentTooltip.js';
import { IVoltCrumb, IVoltCrumbChoice, isVoltCrumbSource, VoltBreadcrumbs, VoltCrumbProviders } from './voltBreadcrumbs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';

const QUICK_OPEN_COMMAND_ID = 'workbench.action.quickOpenWithModes';
const HEADER_TITLE_WORD_LIMIT = 6;
const HEADER_PATH_MAX_LENGTH = 37;
/** Grace period so the pointer can cross the gap between the title and the card. */
const HEADER_HOVER_HIDE_DELAY = 150;
const HEADER_COPIED_FEEDBACK_MS = 1200;
/** A chat title cut shorter than this does not count as fitting: the bar drops something else instead. */
const HEADER_TITLE_MIN_WIDTH = 56;

/**
 * What the title bar drops, in this order, while its row is wider than the chat column: the project crumb,
 * the "VOLT" wordmark, the chat title, back/forward, the bolt, then the IDE switch. Each step is a class on
 * the title bar's container that agentTitlebarHeader.css hides by, so nothing runs under the buttons on the right.
 */
export const TITLEBAR_FIT_STEPS = [
	'volt-fit-no-project',
	'volt-fit-no-wordmark',
	'volt-fit-no-title',
	'volt-fit-no-nav',
	'volt-fit-no-brand',
	'volt-fit-no-ide',
] as const;

/**
 * The fewest steps at which the row fits. It starts from the last level, so a resize measures once or twice:
 * steps come back while the level below still fits, then more go while the row does not.
 */
export function fitTitlebarLevel(current: number, fitsAt: (level: number) => boolean, max = TITLEBAR_FIT_STEPS.length): number {
	let level = Math.max(0, Math.min(current, max));
	while (level > 0 && fitsAt(level - 1)) {
		level--;
	}
	while (level < max && !fitsAt(level)) {
		level++;
	}
	return level;
}

/** The breadcrumbs of the window's title bar, for the Focus Breadcrumbs commands. */
let activeBreadcrumbs: VoltBreadcrumbs | undefined;
export function agentBreadcrumbs(): VoltBreadcrumbs | undefined {
	return activeBreadcrumbs;
}

const onDidRenderAgentTitlebarEmitter = new Emitter<void>();
/** The title bar drew again: its breadcrumbs (a phone's page title, voltMobilePageHeader.ts) may have changed. */
export const onDidRenderAgentTitlebar: Event<void> = onDidRenderAgentTitlebarEmitter.event;

function chatStatusIcon(status: AgentSessionStatus): ThemeIcon {
	switch (status) {
		case 'running': return Codicon.loading;
		case 'error': return Codicon.error;
		case 'interrupted': case 'cancelled': return Codicon.debugStop;
		default: return Codicon.commentDiscussion;
	}
}

function chatStatusWord(status: AgentSessionStatus): string | undefined {
	switch (status) {
		case 'running': return localize('voltAgent.header.working', "working");
		case 'error': return localize('voltAgent.header.failed', "failed");
		case 'interrupted': return localize('voltAgent.header.interrupted', "interrupted");
		default: return undefined;
	}
}

/** Folder glyph shown beside the project path. */
export const AGENT_HEADER_FOLDER_PATH = 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z';
/** Branch curve of the git glyph. The stem and two nodes are separate shapes. */
export const AGENT_HEADER_GIT_PATH = 'M18 9a9 9 0 0 1-9 9';
/** Same magnifying glass the command center uses. */
export const AGENT_HEADER_SEARCH_PATH = 'M17 17L22 22M19.5 10.75C19.5 15.5825 15.5825 19.5 10.75 19.5C5.91751 19.5 2 15.5825 2 10.75C2 5.91751 5.91751 2 10.75 2C15.5825 2 19.5 5.91751 19.5 10.75Z';

/** One card row: a title with an optional muted subtitle underneath. */
export interface AgentHeaderHoverLine {
	readonly kind: 'branch' | 'path';
	readonly title: string;
	readonly subtitle?: string;
}

export interface IPrimaryHeaderSidebarFlags {
	readonly toggleInTitlebar: boolean;
	readonly auxiliaryBarHidden: boolean;
	readonly leftCollapsed: boolean;
}

/** First six words of the active tab title, enough for a generated title. A shorter title stays whole. */
export function shortTabTitle(title: string, maxWords = HEADER_TITLE_WORD_LIMIT): string {
	const words = title.trim().split(/\s+/).filter(word => word.length > 0);
	return words.slice(0, Math.max(0, maxWords)).join(' ');
}

/** A fresh agent tab is the empty New Agent screen, not a chat that already has turns. */
export function isNewAgentWindow(isAgentEditor: boolean, title: string, untitledTitle: string, turns: number): boolean {
	return isAgentEditor && turns <= 0 && title.trim() === untitledTitle.trim();
}

/** Search sits on the primary header only after the agent sidebar closes. */
export function primaryHeaderShowsSearch(sidebarClosed: boolean): boolean {
	return sidebarClosed;
}

/** New Agent sits there too, before Search, also while that screen is open. */
export function primaryHeaderShowsNewAgent(sidebarClosed: boolean): boolean {
	return sidebarClosed;
}

/** Closed when the sidebar toggle has moved onto the primary title bar. */
export function primaryHeaderSidebarClosed(flags: IPrimaryHeaderSidebarFlags): boolean {
	return flags.toggleInTitlebar || flags.auxiliaryBarHidden || flags.leftCollapsed;
}

export function headerBranchName(refName: string | undefined): string | undefined {
	const name = refName?.replace(/^refs\/heads\//, '').trim();
	return name || undefined;
}

/** First saved folder wins. Blank entries are skipped. */
export function headerFolderPath(...paths: readonly (string | undefined)[]): string | undefined {
	for (const path of paths) {
		const value = path?.trim();
		if (value) {
			return value;
		}
	}
	return undefined;
}

/** Home-relative path, cut off so the hover card stays one line. */
export function formatHeaderFolderPath(fsPath: string, userHome: string | undefined, maxLength = HEADER_PATH_MAX_LENGTH): string {
	const labeled = userHome ? tildify(fsPath, userHome) : fsPath;
	if (labeled.length <= maxLength) {
		return labeled;
	}
	const keep = Math.max(1, maxLength - 3);
	return `${labeled.slice(0, keep).trimEnd()}...`;
}

/**
 * Repository: project name over the branch, then the folder path.
 * No repository: one folder row, project name over the path.
 */
export function agentHeaderHoverLines(name: string | undefined, branch: string | undefined, path: string | undefined): AgentHeaderHoverLine[] {
	const pathText = path?.trim();
	if (!pathText) {
		return [];
	}
	const title = name?.trim() || pathText;
	const branchText = branch?.trim();
	if (branchText) {
		return [
			{ kind: 'branch', title, subtitle: branchText },
			{ kind: 'path', title: pathText },
		];
	}
	return title === pathText ? [{ kind: 'path', title }] : [{ kind: 'path', title, subtitle: pathText }];
}

function folderDisplayPath(uri: URI): string {
	return uri.scheme === Schemas.file ? uri.fsPath : uri.path;
}

/**
 * The computer's name as the machine menu shows it ("Leul's MacBook Pro"), or undefined while it
 * is unknown. A dotted host name is not that label: "This Mac" stays until the real name arrives.
 */
function machineDisplayName(raw: string | undefined): string | undefined {
	let display = raw ? displayComputerName(raw).replace(/\.local$/i, '').trim() : '';
	if (display && !display.includes(' ') && display.includes('-')) {
		display = display.replace(/-/g, ' ');
	}
	return display && (display.includes(' ') || !display.includes('.')) ? display : undefined;
}

function strokeAttrs(el: SVGElement, width: string): void {
	el.setAttribute('fill', 'none');
	el.setAttribute('stroke', 'currentColor');
	el.setAttribute('stroke-width', width);
	el.setAttribute('stroke-linecap', 'round');
	el.setAttribute('stroke-linejoin', 'round');
}

function createHeaderSvg(doc: Document, size: number): SVGElement {
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	return svg;
}

export function createAgentHeaderFolderIcon(parent: HTMLElement, size = 15): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, size);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', AGENT_HEADER_FOLDER_PATH);
	strokeAttrs(path, '1.5');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

export function createAgentHeaderGitIcon(parent: HTMLElement, size = 15): SVGElement {
	const doc = parent.ownerDocument;
	const svg = createHeaderSvg(doc, size);
	const stem = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
	stem.setAttribute('x1', '6');
	stem.setAttribute('y1', '3');
	stem.setAttribute('x2', '6');
	stem.setAttribute('y2', '15');
	strokeAttrs(stem, '1.5');
	const remote = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
	remote.setAttribute('cx', '18');
	remote.setAttribute('cy', '6');
	remote.setAttribute('r', '3');
	strokeAttrs(remote, '1.5');
	const local = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
	local.setAttribute('cx', '6');
	local.setAttribute('cy', '18');
	local.setAttribute('r', '3');
	strokeAttrs(local, '1.5');
	const curve = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	curve.setAttribute('d', AGENT_HEADER_GIT_PATH);
	strokeAttrs(curve, '1.5');
	svg.append(stem, remote, local, curve);
	parent.appendChild(svg);
	return svg;
}

function createAgentHeaderSearchIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 16);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', AGENT_HEADER_SEARCH_PATH);
	strokeAttrs(path, '1.5');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

/**
 * The paper plane of the sidebar's New Chat row, matched to the search beside it: the plane spans
 * 18 of 24 units where the glass spans 20, so the view box is cropped to scale it up, and the
 * stroke is thinned in user units so both draw the same 1px line.
 */
function createAgentHeaderNewChatIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 16);
	svg.setAttribute('viewBox', '1.1 1.1 21.8 21.8');
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', AGENT_HOME_NEW_CHAT_ICON_PATH);
	strokeAttrs(path, '1.36');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

function createAgentHeaderCopyIcon(parent: HTMLElement): SVGElement {
	const doc = parent.ownerDocument;
	const svg = createHeaderSvg(doc, 14);
	const front = doc.createElementNS('http://www.w3.org/2000/svg', 'rect');
	front.setAttribute('x', '8');
	front.setAttribute('y', '8');
	front.setAttribute('width', '14');
	front.setAttribute('height', '14');
	front.setAttribute('rx', '2');
	strokeAttrs(front, '1.5');
	const back = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
	back.setAttribute('d', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2');
	strokeAttrs(back, '1.5');
	svg.append(front, back);
	parent.appendChild(svg);
	return svg;
}

function createAgentHeaderCheckIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 14);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M20 6 9 17l-5-5');
	strokeAttrs(path, '1.5');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

/** The slanted slash between title bar crumbs. */
export function createAgentHeaderSeparatorIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 14);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M15.256 3.04243C15.6453 3.18399 15.8461 3.61434 15.7046 4.00364L9.7046 20.504C9.56304 20.8933 9.13271 21.0942 8.74342 20.9526C8.35414 20.811 8.15331 20.3807 8.29487 19.9914L14.2948 3.49099C14.4364 3.1017 14.8667 2.90087 15.256 3.04243Z');
	path.setAttribute('fill', 'currentColor');
	path.setAttribute('fill-rule', 'evenodd');
	path.setAttribute('clip-rule', 'evenodd');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

function createAgentHeaderLaptopIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 14);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16');
	strokeAttrs(path, '1.5');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

function createAgentHeaderChevronIcon(parent: HTMLElement): SVGElement {
	const svg = createHeaderSvg(parent.ownerDocument, 12);
	const path = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M6 9l6 6 6-6');
	strokeAttrs(path, '1.75');
	svg.appendChild(path);
	parent.appendChild(svg);
	return svg;
}

function headerProcessEnv(): { COMPUTERNAME?: string; HOSTNAME?: string } | undefined {
	const vscode = (globalThis as { vscode?: { process?: { env?: { COMPUTERNAME?: string; HOSTNAME?: string } } } }).vscode;
	return vscode?.process?.env;
}

/** After every other callback of the frame (the default is 0, higher runs first). */
const FIT_FRAME_PRIORITY = -10000;

/**
 * Primary title bar in agent layout.
 * Open sidebar: project name / short tab title. Hover shows the project, its branch when there is one, and the folder,
 * with a button that copies the absolute folder path.
 * Closed sidebar: the same title, plus search, and New Agent unless that screen is already open.
 * Usage: "Usage / All environments", a menu of this computer and Model prices.
 */
class AgentTitlebarHeaderContribution extends Disposable {

	static readonly ID = 'workbench.contrib.voltAgentTitlebarHeader';

	private readonly element: HTMLElement;
	/** Empty space after the title that moves the window. It never overlaps a control. */
	private readonly dragSpacer: HTMLElement;
	private readonly searchButton: HTMLButtonElement;
	private readonly newAgentButton: HTMLButtonElement;
	private readonly titleCluster: HTMLElement;
	private readonly projectLabel: HTMLElement;
	private readonly projectSeparator: HTMLElement;
	private readonly titleLabel: HTMLElement;
	/** Customize's trail after its title: Marketplace, then the open skill or plugin. */
	private readonly crumbsEl: HTMLElement;
	private readonly crumbStore = this._register(new DisposableStore());
	/** VS Code's breadcrumbs: where the page is, each crumb with a picker of the places beside it. */
	private readonly breadcrumbs: VoltBreadcrumbs;
	private readonly crumbSource = this._register(new MutableDisposable());
	private crumbs: readonly IAgentPageCrumb[] = [];
	private titleHome: (() => void) | undefined;
	/** Chat id → the automation run it holds, for runs that each get a new chat; built when first asked. */
	private automationRuns: Map<string, { readonly automationId: string; readonly name: string; readonly at: number }> | undefined;
	private readonly envButton: HTMLButtonElement;
	private readonly envLabel: HTMLElement;
	private readonly laptop: HTMLElement;
	/** "3 subagents running" after the title while the shown chat's agents work. */
	private readonly agentsBadge: HTMLElement;
	private agentsBadgeText = '';
	private readonly hover: HTMLElement;
	private readonly editorListeners = this._register(new DisposableStore());
	private readonly scmWatch = this._register(new MutableDisposable());
	private readonly hideTimer = this._register(new MutableDisposable());
	private readonly copiedTimer = this._register(new MutableDisposable());
	private copied = false;
	private userHome: string | undefined;
	private renderScheduled = false;
	private usageCrumb = false;
	private environments: IUsageEnvironmentSelection = { all: true, local: true };
	private machineLabel: string;
	/** Watches the title bar's left column; it narrows when the window, the sidebar or the tools beside the chat change. */
	private readonly fitObserver = new ResizeObserver(() => this.fit());
	private readonly fitFrame = this._register(new MutableDisposable());
	private fitTarget: HTMLElement | undefined;
	private fitLevel = 0;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ICommandService private readonly commandService: ICommandService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IPathService private readonly pathService: IPathService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@ISCMService private readonly scmService: ISCMService,
		@ISCMViewService private readonly scmViewService: ISCMViewService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAgentOrchestratorService private readonly orchestrator: IAgentOrchestratorService,
		@IAgentCloudMachinesService private readonly cloudMachines: IAgentCloudMachinesService,
		@IAutomationService private readonly automations: IAutomationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(this.automations.onDidChange(() => {
			this.automationRuns = undefined;
			this.scheduleRender();
		}));
		this.machineLabel = machineDisplayName(getComputerName()) ?? usageMachineName(headerProcessEnv(), localEnvironmentLabel());
		// The desktop reports the computer's name shortly after startup.
		this._register(onDidChangeComputerName(() => {
			const display = machineDisplayName(getComputerName());
			if (display && display !== this.machineLabel) {
				this.machineLabel = display;
				this.scheduleRender();
			}
		}));
		this.element = $('.volt-agent-primary-header');
		this.element.hidden = true;
		this.dragSpacer = $('.volt-agent-titlebar-drag');
		this.dragSpacer.hidden = true;
		this._register({ dispose: () => this.dragSpacer.remove() });
		this._register({ dispose: () => this.fitObserver.disconnect() });

		this.newAgentButton = append(this.element, $('button.volt-agent-primary-header-button.volt-agent-primary-header-new.volt-titlebar-control')) as HTMLButtonElement;
		this.newAgentButton.type = 'button';
		createAgentHeaderNewChatIcon(this.newAgentButton);

		this.searchButton = append(this.element, $('button.volt-agent-primary-header-button.volt-agent-primary-header-search.volt-titlebar-control')) as HTMLButtonElement;
		this.searchButton.type = 'button';
		createAgentHeaderSearchIcon(this.searchButton);

		this.titleCluster = append(this.element, $('.volt-agent-primary-header-title'));
		this.projectLabel = append(this.titleCluster, $('span.volt-agent-primary-header-project'));
		this.projectSeparator = append(this.titleCluster, $('span.volt-agent-primary-header-separator'));
		createAgentHeaderSeparatorIcon(this.projectSeparator);
		this.titleLabel = append(this.titleCluster, $('span.volt-agent-primary-header-label'));
		this._register(addDisposableListener(this.titleLabel, 'click', event => {
			if (this.titleHome) {
				event.preventDefault();
				event.stopPropagation();
				this.titleHome();
			}
		}));
		this._register(addDisposableListener(this.titleLabel, 'keydown', event => {
			if (this.titleHome && (event.key === 'Enter' || event.key === ' ')) {
				event.preventDefault();
				this.titleHome();
			}
		}));
		this.crumbsEl = append(this.titleCluster, $('span.volt-agent-primary-header-crumbs'));
		this.crumbsEl.hidden = true;
		// The breadcrumbs draw the project, the title and the page's trail; the old labels stay for the hover card's math only.
		this.titleCluster.classList.add('volt-has-breadcrumbs');
		this.breadcrumbs = this._register(instantiationService.createInstance(VoltBreadcrumbs, this.titleCluster));
		this._register(this.breadcrumbs.onDidLeave(() => this.editorGroupsService.activeGroup.focus()));
		this._register(this.breadcrumbs.onDidChangeFocus(() => this.hideHover()));
		this._register(VoltCrumbProviders.onDidChange(() => this.scheduleRender()));
		activeBreadcrumbs = this.breadcrumbs;
		this._register({
			dispose: () => {
				if (activeBreadcrumbs === this.breadcrumbs) {
					activeBreadcrumbs = undefined;
				}
			}
		});
		this.envButton = append(this.titleCluster, $('button.volt-agent-primary-header-env')) as HTMLButtonElement;
		this.envButton.type = 'button';
		this.envButton.hidden = true;
		this.envButton.setAttribute('aria-haspopup', 'menu');
		this.envButton.setAttribute('aria-expanded', 'false');
		this.envLabel = append(this.envButton, $('span.volt-agent-primary-header-env-label'));
		createAgentHeaderChevronIcon(append(this.envButton, $('span.volt-agent-primary-header-chevron')));
		this._register(addDisposableListener(this.envButton, 'click', event => {
			event.preventDefault();
			event.stopPropagation();
			this.openEnvironmentMenu();
		}));
		this.laptop = append(this.titleCluster, $('span.volt-agent-primary-header-laptop'));
		// A machine window shows where its chats run, as VS Code's remote indicator does: the AWS mark
		// and the machine, instead of this computer's laptop.
		if (this.cloudMachines.windowMachineId) {
			this.renderMachineIndicator();
			this._register(this.cloudMachines.onDidChange(() => this.renderMachineIndicator()));
		} else {
			createAgentHeaderLaptopIcon(this.laptop);
		}
		this.agentsBadge = append(this.titleCluster, $('span.volt-agent-primary-header-agents'));
		this.agentsBadge.hidden = true;

		this.hover = $('.volt-agent-primary-header-hover.hidden');
		this.hover.setAttribute('role', 'tooltip');

		this._register(addDisposableListener(this.searchButton, 'click', event => {
			event.preventDefault();
			event.stopPropagation();
			void this.commandService.executeCommand(QUICK_OPEN_COMMAND_ID);
		}));
		this._register(addDisposableListener(this.newAgentButton, 'click', event => {
			event.preventDefault();
			event.stopPropagation();
			void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
		}));
		// The path and branch card belongs to the project crumb; the others open pickers.
		this._register(addDisposableListener(this.titleCluster, 'mouseover', event => {
			const target = event.target as HTMLElement | null;
			if (target?.closest('.volt-crumb.project, .volt-agent-primary-header-env, .volt-agent-primary-header-laptop')) {
				this.showHover();
			}
		}));
		this._register(addDisposableListener(this.titleCluster, 'mouseleave', () => this.scheduleHideHover()));
		this._register(addDisposableListener(this.hover, 'mouseenter', () => this.hideTimer.clear()));
		this._register(addDisposableListener(this.hover, 'mouseleave', () => this.scheduleHideHover()));
		this._register({ dispose: () => this.hover.remove() });

		this.updateButtonTooltips();
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this.updateButtonTooltips()));
		this._register(onDidChangeLayoutMode(() => this.scheduleRender()));
		this._register(this.layoutService.onDidChangePartVisibility(() => this.scheduleRender()));
		this._register(this.layoutService.onDidLayoutMainContainer(() => this.scheduleRender()));
		this._register(this.editorService.onDidActiveEditorChange(() => {
			this.bindActiveEditor();
			this.scheduleRender();
		}));
		this._register(onDidChangeShownAgentChat(() => {
			this.bindActiveEditor();
			this.scheduleRender();
		}));
		this._register(this.history.onDidChange(() => this.scheduleRender()));
		// Subagents start and settle without a history change: the badge follows the tasks, and only redraws when its words change.
		this._register(this.orchestrator.onDidChange(change => {
			if (change.tasks.length && this.agentsLabel() !== this.agentsBadgeText) {
				this.scheduleRender();
			}
		}));
		this._register(this.sessionContext.onDidChangeActiveProject(() => this.scheduleRender()));
		this._register(this.sessionContext.onDidChangeProjects(() => this.scheduleRender()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.scheduleRender()));
		this._register(this.workspaceContextService.onDidChangeWorkbenchState(() => this.scheduleRender()));
		this._register(this.scmService.onDidAddRepository(() => this.watchRepositories()));
		this._register(this.scmService.onDidRemoveRepository(() => this.watchRepositories()));

		this.bindActiveEditor();
		this.watchRepositories();
		void this.pathService.userHome().then(home => {
			this.userHome = home.scheme === Schemas.file ? home.fsPath : home.path;
			this.scheduleRender();
		}, () => undefined);
		void this.history.whenReady.then(() => this.scheduleRender());
		this.render();
	}

	private scheduleRender(): void {
		if (this.renderScheduled || this._store.isDisposed) {
			return;
		}
		this.renderScheduled = true;
		queueMicrotask(() => {
			this.renderScheduled = false;
			this.render();
		});
	}

	private updateButtonTooltips(): void {
		const searchKey = this.keybindingService.lookupKeybinding(QUICK_OPEN_COMMAND_ID)?.getLabel() ?? undefined;
		const newKey = this.keybindingService.lookupKeybinding(NEW_AGENT_COMMAND_ID)?.getLabel() ?? undefined;
		const searchLabel = localize('voltAgent.header.search', "Search");
		const newLabel = localize('voltAgent.header.newAgent', "New Agent");
		this.searchButton.setAttribute('aria-label', searchLabel);
		this.newAgentButton.setAttribute('aria-label', newLabel);
		setAgentTooltip(this.searchButton, searchLabel, searchKey);
		setAgentTooltip(this.newAgentButton, newLabel, newKey);
	}

	private bindActiveEditor(): void {
		this.editorListeners.clear();
		const editor = this.mainEditor();
		if (editor) {
			this.editorListeners.add(editor.onDidChangeLabel(() => this.scheduleRender()));
		}
		const pane = this.mainPane();
		this.crumbSource.value = isVoltCrumbSource(pane) ? pane.onDidChangeCrumbs(() => this.scheduleRender()) : undefined;
	}

	private mainPane() {
		return this.editorGroupsService.mainPart.activeGroup?.activeEditorPane;
	}

	private watchRepositories(): void {
		const store = new DisposableStore();
		store.add(autorun(reader => {
			this.scmViewService.activeRepository.read(reader);
			for (const repository of this.scmService.repositories) {
				repository.provider.historyProvider.read(reader)?.historyItemRef.read(reader);
			}
			this.scheduleRender();
		}));
		this.scmWatch.value = store;
	}

	private mount(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- the title bar part gives no access to its left container
		const left = this.layoutService.mainContainer.querySelector('.part.titlebar > .titlebar-container > .titlebar-left');
		if (!isHTMLElement(left)) {
			return;
		}
		if (this.element.parentElement !== left) {
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- the title bar part gives no access to its left container
			const toolbar = left.querySelector(':scope > .action-toolbar-container.left');
			if (isHTMLElement(toolbar)) {
				toolbar.insertAdjacentElement('afterend', this.element);
			} else {
				left.appendChild(this.element);
			}
		}
		if (this.element.nextElementSibling !== this.dragSpacer) {
			this.element.insertAdjacentElement('afterend', this.dragSpacer);
		}
		if (this.fitTarget !== left) {
			this.fitObserver.disconnect();
			this.fitObserver.observe(left);
			this.fitTarget = left;
		}
	}

	/**
	 * Fits the row at the end of this frame, before it is painted: by then a chat switch has made its other changes, so
	 * reading the widths does not lay the window out once more in between.
	 */
	private scheduleFit(): void {
		this.fitFrame.value ??= runAtThisOrScheduleAtNextAnimationFrame(getWindow(this.element), () => this.fit(), FIT_FRAME_PRIORITY);
	}

	/** Drops title bar items, least needed first, until the row fits beside the buttons on the right. */
	private fit(): void {
		this.fitFrame.clear();
		const left = this.element.parentElement;
		const container = left?.parentElement;
		if (!left || !container) {
			return;
		}
		if (this.element.hidden) {
			this.fitLevel = 0;
			this.applyFit(container, 0);
			return;
		}
		this.fitLevel = fitTitlebarLevel(this.fitLevel, level => {
			this.applyFit(container, level);
			return !this.overflows(left);
		});
		this.applyFit(container, this.fitLevel);
	}

	private applyFit(container: HTMLElement, level: number): void {
		TITLEBAR_FIT_STEPS.forEach((step, index) => container.classList.toggle(step, index < level));
	}

	private overflows(left: HTMLElement): boolean {
		if (left.scrollWidth > left.clientWidth + 1) {
			return true;
		}
		// The title shrinks before anything overflows; cut to a few letters it is better gone.
		const label = this.titleLabel;
		return label.offsetParent !== null && label.clientWidth < Math.min(label.scrollWidth, HEADER_TITLE_MIN_WIDTH);
	}

	/** The chat in the main editor area. A tab focused in the chat's tools does not retitle the bar. */
	private mainEditor(): EditorInput | undefined {
		// No group yet while the workbench restores; the header renders again once there is one.
		const group = this.editorGroupsService.mainPart.activeGroup;
		const active = group?.activeEditor ?? undefined;
		// A picked chat still loading: the bar names the chat on screen until the new one is drawn.
		const shown = shownAgentChat();
		if (active instanceof AgentEditorInput && shown !== undefined && active.sessionId !== shown) {
			return group?.editors.find(editor => editor instanceof AgentEditorInput && editor.sessionId === shown) ?? active;
		}
		return active;
	}

	private sidebarClosed(): boolean {
		const root = this.layoutService.mainContainer;
		return primaryHeaderSidebarClosed({
			toggleInTitlebar: root.classList.contains('volt-primary-sidebar-toggle-in-titlebar'),
			auxiliaryBarHidden: root.classList.contains('noauxiliarybar'),
			leftCollapsed: root.classList.contains('volt-agent-left-collapsed'),
		});
	}

	private folderUri(): URI | undefined {
		const editor = this.mainEditor();
		if (editor instanceof AgentEditorInput) {
			const bound = this.sessionContext.rootFor(editor.sessionId);
			if (bound) {
				return bound;
			}
			const stored = headerFolderPath(this.history.get(editor.sessionId)?.workspaceFolder);
			if (stored) {
				return uriFromStoredRoot(stored);
			}
		}
		if (editor instanceof ScratchBoardEditorInput) {
			// The project the board's agents run in: the one the window has selected, none when it has none.
			return this.sessionContext.activeProject?.root;
		}
		return this.sessionContext.activeProject?.root
			?? this.workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	private branchFor(folder: URI | undefined): string | undefined {
		if (!folder) {
			return undefined;
		}
		const repository = this.scmService.getRepository(folder);
		const ref = repository?.provider.historyProvider.get()?.historyItemRef.get();
		return headerBranchName(ref?.name);
	}

	private projectName(folder: URI): string {
		if (this.sessionContext.getProject(projectIdForRoot(folder))?.scratch) {
			return scratchProjectLabel();
		}
		const project = this.sessionContext.projects.find(p => p.root.toString() === folder.toString());
		return project?.displayName || basename(folder) || folderDisplayPath(folder);
	}

	private render(): void {
		if (this._store.isDisposed) {
			return;
		}
		const agent = getLayoutMode(this.layoutService) === 'agent';
		this.element.hidden = !agent;
		this.dragSpacer.hidden = !agent;
		if (!agent) {
			this.hideHover();
			this.fit();
			return;
		}
		this.mount();
		const editor = this.mainEditor();
		const full = editor?.getName()?.replace(/\r?\n/g, ' ').trim() ?? '';
		const closed = this.sidebarClosed();
		const showSearch = primaryHeaderShowsSearch(closed);
		const showNew = primaryHeaderShowsNewAgent(closed);
		this.searchButton.hidden = !showSearch;
		this.newAgentButton.hidden = !showNew;
		this.element.classList.toggle('has-controls', showSearch || showNew);
		const usageOpen = editor?.typeId === AGENT_USAGE_INPUT_ID;
		this.usageCrumb = usageOpen;
		this.envButton.hidden = !usageOpen;
		this.laptop.hidden = usageOpen;
		this.titleLabel.hidden = usageOpen;
		const automations = automationsTrail(editor);
		const pageCrumbs = usageOpen ? undefined : skillsTrail(editor)?.crumbs ?? automations?.crumbs;
		// A chat an automation run started: Automations / its automation / when it ran.
		const run = !usageOpen && !pageCrumbs && editor instanceof AgentEditorInput ? this.automationRunTrail(editor.sessionId) : undefined;
		const crumbs = pageCrumbs ?? run?.crumbs ?? [];
		this.renderCrumbs(crumbs);
		// Automations links back to its list from a page past it.
		this.titleHome = (automations && crumbs.length ? automations.home : undefined) ?? run?.home;
		this.titleLabel.classList.toggle('link', !!this.titleHome);
		if (this.titleHome) {
			this.titleLabel.setAttribute('role', 'link');
			this.titleLabel.tabIndex = 0;
		} else {
			this.titleLabel.removeAttribute('role');
			this.titleLabel.removeAttribute('tabindex');
		}
		if (usageOpen) {
			const lead = localize('voltAgent.header.usage', "Usage");
			const trigger = usageEnvironmentTriggerLabel(
				this.environments,
				this.machineLabel,
				localize('voltAgent.header.allEnvironments', "All environments"),
				localize('voltAgent.header.noEnvironments', "No environments"),
			);
			this.projectLabel.textContent = lead;
			this.projectLabel.hidden = false;
			this.projectSeparator.hidden = false;
			this.envLabel.textContent = trigger;
			this.envButton.setAttribute('aria-label', trigger);
			this.titleCluster.hidden = false;
			this.titleCluster.setAttribute('aria-label', `${lead} / ${trigger}`);
			this.breadcrumbs.setCrumbs([{ id: 'usage', label: lead, icon: Codicon.graph }]);
		} else {
			const short = run ? run.title : shortTabTitle(full);
			this.titleCluster.hidden = short.length === 0;
			this.titleLabel.textContent = short;
			const folder = run ? undefined : this.folderUri();
			const project = folder ? this.projectName(folder) : editor instanceof ScratchBoardEditorInput ? scratchProjectLabel() : '';
			this.projectLabel.textContent = project;
			this.projectLabel.hidden = !project;
			this.projectSeparator.hidden = !project;
			const projectCrumb = folder && project ? this.projectCrumb(folder, project) : project ? { id: `project:${project}`, label: project, className: 'project' } : undefined;
			const titleCrumb: IVoltCrumb | undefined = short ? {
				id: `title:${editor?.typeId ?? ''}:${editor instanceof AgentEditorInput ? editor.sessionId : editor?.resource?.toString() ?? ''}`,
				label: short,
				className: 'title',
				tooltip: full && full !== short ? full : undefined,
				run: this.titleHome,
				choices: editor instanceof AgentEditorInput && !run ? () => this.chatChoices(editor.sessionId, short) : undefined,
			} : undefined;
			const base = [projectCrumb, titleCrumb, ...crumbs.map((crumb, i): IVoltCrumb => ({ id: `page:${i}:${crumb.label}`, label: crumb.label, run: crumb.run }))]
				.filter((crumb): crumb is IVoltCrumb => !!crumb);
			const trail = VoltCrumbProviders.crumbsFor({ input: editor, pane: this.mainPane(), project: projectCrumb, base });
			this.breadcrumbs.setCrumbs(trail);
			this.titleCluster.hidden = trail.length === 0;
			if (trail.length) {
				this.titleCluster.setAttribute('aria-label', trail.map(crumb => crumb.label).join(' / '));
			} else {
				this.titleCluster.removeAttribute('aria-label');
			}
		}
		this.renderAgentsBadge(usageOpen);
		// A longer title or another page's crumbs can need room the column does not have.
		this.scheduleFit();
		if (!this.hover.classList.contains('hidden')) {
			this.showHover();
		}
		onDidRenderAgentTitlebarEmitter.fire();
	}

	/** The project crumb: its picker lists every project; picking one opens its newest chat (or a new chat there). */
	private projectCrumb(folder: URI, label: string): IVoltCrumb {
		const currentId = projectIdForRoot(folder);
		return {
			id: `project:${currentId}`,
			label,
			className: 'project',
			choices: () => this.sessionContext.projects
				.filter(project => !project.scratch || project.id === currentId)
				.map((project): IVoltCrumbChoice => ({
					id: project.id,
					label: project.displayName || basename(project.root),
					description: this.userHome ? tildify(project.root.fsPath, this.userHome) : project.root.fsPath,
					icon: Codicon.folder,
					current: project.id === currentId,
					run: () => this.openProject(project.id),
				})),
		};
	}

	private openProject(projectId: string): void {
		const newest = this.history.list({ includeArchived: false, inWindow: true })
			.filter(meta => meta.workspaceId === projectId && !meta.subagent && !meta.parentId)
			.sort((a, b) => b.updatedAt - a.updatedAt)[0];
		if (newest) {
			void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, newest.id);
			return;
		}
		this.sessionContext.selectProject(projectId);
		void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
	}

	/** The chat crumb's picker: the project's chats, newest first, the running and waiting ones marked. */
	private chatChoices(sessionId: string, title: string): readonly IVoltCrumbChoice[] {
		const current = this.history.get(sessionId);
		const workspaceId = current?.workspaceId;
		const chats = this.history.list({ includeArchived: false, inWindow: true })
			.filter(meta => !meta.subagent && (meta.id === sessionId || (!!workspaceId && meta.workspaceId === workspaceId)))
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, 60);
		const fresh = localize('voltAgent.header.newChat', "New Agent");
		// A draft is not in the history until its first message: it is still where the user is.
		const here: IVoltCrumbChoice[] = chats.some(meta => meta.id === sessionId) ? [] : [{ id: sessionId, label: title || fresh, icon: Codicon.commentDiscussion, current: true, run: () => undefined }];
		return [
			...here,
			...chats.map((meta): IVoltCrumbChoice => ({
				id: meta.id,
				label: meta.title || fresh,
				description: meta.attention ? localize('voltAgent.header.needsYou', "needs you") : chatStatusWord(meta.status),
				icon: meta.attention ? Codicon.bellDot : chatStatusIcon(meta.status),
				current: meta.id === sessionId,
				run: () => void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, meta.id),
			})),
			{
				id: 'new', label: localize('voltAgent.header.newAgentHere', "New Agent in This Project"), icon: Codicon.add, run: () => {
					if (workspaceId) {
						this.sessionContext.selectProject(workspaceId);
					}
					void this.commandService.executeCommand(NEW_AGENT_COMMAND_ID);
				}
			},
		];
	}

	/**
	 * The trail of a chat an automation run started (not a chat an automation posts into every
	 * time): "Automations" links to the list, the automation's name to its Run History, and the
	 * run's date and time ends it.
	 */
	private automationRunTrail(sessionId: string): { readonly title: string; readonly crumbs: readonly IAgentPageCrumb[]; readonly home: () => void } | undefined {
		if (!this.automationRuns) {
			this.automationRuns = new Map();
			for (const automation of this.automations.list()) {
				if (automation.threadId) {
					continue;
				}
				for (const entry of automation.runs) {
					if (entry.threadId && !this.automationRuns.has(entry.threadId)) {
						this.automationRuns.set(entry.threadId, { automationId: automation.id, name: automation.name, at: entry.startedAt ?? entry.at });
					}
				}
			}
		}
		const run = this.automationRuns.get(sessionId);
		if (!run) {
			return undefined;
		}
		const when = dateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(run.at);
		return {
			title: localize('voltAgent.header.automations', "Automations"),
			crumbs: [
				{ label: run.name, run: () => void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID, run.automationId, 'runs') },
				{ label: when },
			],
			home: () => void this.commandService.executeCommand(OPEN_AUTOMATIONS_COMMAND_ID),
		};
	}

	/** "3 subagents running" for the chat in the main editor: live Volt and harness agents it started. */
	private agentsLabel(): string {
		const editor = this.mainEditor();
		if (!(editor instanceof AgentEditorInput)) {
			return '';
		}
		let multitask = 0;
		let subagents = 0;
		for (const task of this.orchestrator.tasksOf(editor.sessionId)) {
			if (!isLiveTaskState(task.state)) {
				continue;
			}
			if (isMultitaskTask(task)) {
				multitask++;
			} else {
				subagents++;
			}
		}
		return multitask + subagents ? subagentCountsLabel({ multitask, subagents, waiting: 0, queued: 0 }) : '';
	}

	private renderAgentsBadge(hide: boolean): void {
		const text = hide ? '' : this.agentsLabel();
		this.agentsBadgeText = text;
		this.agentsBadge.textContent = text;
		this.agentsBadge.hidden = !text;
	}

	/**
	 * Each crumb after a separator; one with `run` is a link, the last is where the page is. Built
	 * again only when the trail changes, since the bar renders on every layout and a rebuilt button
	 * loses a click in progress. A click runs the crumb as it is now.
	 */
	private renderCrumbs(crumbs: readonly IAgentPageCrumb[]): void {
		const previous = this.crumbs;
		this.crumbs = crumbs;
		if (crumbs.length === previous.length && crumbs.every((crumb, i) => crumb.label === previous[i].label && !crumb.run === !previous[i].run)) {
			return;
		}
		this.crumbStore.clear();
		this.crumbsEl.replaceChildren();
		this.crumbsEl.hidden = crumbs.length === 0;
		this.titleCluster.classList.toggle('has-crumbs', crumbs.length > 0);
		crumbs.forEach((crumb, index) => {
			createAgentHeaderSeparatorIcon(append(this.crumbsEl, $('span.volt-agent-primary-header-separator')));
			if (!crumb.run) {
				append(this.crumbsEl, $('span.volt-agent-primary-header-crumb')).textContent = crumb.label;
				return;
			}
			const link = append(this.crumbsEl, $('button.volt-agent-primary-header-crumb.link')) as HTMLButtonElement;
			link.type = 'button';
			link.textContent = crumb.label;
			this.crumbStore.add(addDisposableListener(link, 'click', event => {
				event.preventDefault();
				event.stopPropagation();
				this.crumbs[index]?.run?.();
			}));
		});
	}

	private openEnvironmentMenu(): void {
		showUsageEnvironmentMenu(this.contextViewService, {
			anchor: this.envButton,
			state: this.environments,
			machineLabel: this.machineLabel,
			onToggle: state => {
				this.environments = state;
				this.render();
			},
		});
	}

	private showHover(): void {
		this.hideTimer.clear();
		if (this.usageCrumb) {
			this.hideHover();
			return;
		}
		const folder = this.folderUri();
		const absolutePath = folder ? folderDisplayPath(folder) : undefined;
		const lines = folder && absolutePath
			? agentHeaderHoverLines(this.projectName(folder), this.branchFor(folder), formatHeaderFolderPath(absolutePath, this.userHome))
			: [];
		if (!absolutePath || !lines.length || this.titleCluster.hidden) {
			this.hideHover();
			return;
		}
		this.hover.replaceChildren();
		for (const line of lines) {
			const row = append(this.hover, $('.volt-agent-primary-header-hover-row'));
			this.appendHoverIcon(row, line.kind);
			const text = append(row, $('.volt-agent-primary-header-hover-text'));
			append(text, $('span.volt-agent-primary-header-hover-title')).textContent = line.title;
			if (line.subtitle) {
				append(text, $('span.volt-agent-primary-header-hover-subtitle')).textContent = line.subtitle;
			}
		}
		this.appendMachineSection();
		this.appendCopyButton(absolutePath);
		const host = this.element.closest('.monaco-workbench') ?? this.element.ownerDocument.body;
		if (this.hover.parentElement !== host) {
			host.appendChild(this.hover);
		}
		this.hover.classList.remove('hidden');
		const rect = this.titleCluster.getBoundingClientRect();
		const width = this.hover.offsetWidth;
		const viewWidth = this.element.ownerDocument.defaultView?.innerWidth ?? width;
		const left = Math.max(8, Math.min(rect.left, viewWidth - width - 8));
		this.hover.style.left = `${left}px`;
		this.hover.style.top = `${rect.bottom + 6}px`;
	}

	private appendHoverIcon(row: HTMLElement, kind: AgentHeaderHoverLine['kind']): void {
		switch (kind) {
			case 'branch':
				createAgentHeaderGitIcon(row);
				return;
			case 'path':
				createAgentHeaderFolderIcon(row);
				return;
			default: {
				const unexpected: never = kind;
				return unexpected;
			}
		}
	}

	/**
	 * In a machine window the project lives on that machine: the card ends with it, as VS Code's
	 * remote indicator names the host. The AWS mark and size, its state, then region, price and
	 * time left.
	 */
	private appendMachineSection(): void {
		const id = this.cloudMachines.windowMachineId;
		if (!id) {
			return;
		}
		const machine = this.cloudMachines.machine(id);
		const section = append(this.hover, $('.volt-agent-primary-header-hover-machine'));
		const row = append(section, $('.volt-agent-primary-header-hover-row'));
		row.appendChild(createAwsIcon(16));
		const text = append(row, $('.volt-agent-primary-header-hover-text'));
		const titleLine = append(text, $('.volt-agent-primary-header-hover-machine-title'));
		append(titleLine, $('span.volt-agent-primary-header-hover-title')).textContent = machine ? machineLabel(machine) : localize('voltAgent.header.cloudMachine', "Cloud machine");
		if (machine) {
			const state = append(titleLine, $('span.volt-agent-primary-header-hover-machine-state'));
			state.classList.add(isLiveMachine(machine.state) ? (isMachineStarting(machine.state) ? 'starting' : 'live') : 'down');
			append(state, $('span.dot'));
			append(state, $('span')).textContent = machineStateLabel(machine.state);
			const left = machine.expiresAt && isLiveMachine(machine.state) ? formatRemaining(machine.expiresAt - Date.now()) : undefined;
			const facts = [
				machine.region,
				formatHourly(machine.pricePerHour),
				left ? localize('voltAgent.header.machineLeft', "{0} left", left) : undefined,
			].filter((fact): fact is string => !!fact);
			if (facts.length) {
				append(text, $('span.volt-agent-primary-header-hover-subtitle')).textContent = facts.join(' · ');
			}
			if (machine.tailnetHost) {
				append(text, $('span.volt-agent-primary-header-hover-subtitle.mono')).textContent = machine.tailnetHost;
			}
		}
	}

	private appendCopyButton(absolutePath: string): void {
		const button = append(this.hover, $('button.volt-agent-primary-header-hover-copy')) as HTMLButtonElement;
		button.type = 'button';
		const label = this.copied
			? localize('voltAgent.header.copiedPath', "Copied")
			: localize('voltAgent.header.copyPath', "Copy Path");
		button.setAttribute('aria-label', label);
		button.title = label;
		button.classList.toggle('copied', this.copied);
		if (this.copied) {
			createAgentHeaderCheckIcon(button);
		} else {
			createAgentHeaderCopyIcon(button);
		}
		button.addEventListener('click', event => {
			event.preventDefault();
			event.stopPropagation();
			void this.clipboardService.writeText(absolutePath).then(() => {
				this.copied = true;
				this.copiedTimer.value = disposableTimeout(() => {
					this.copied = false;
					this.refreshOpenHover();
				}, HEADER_COPIED_FEEDBACK_MS);
				this.refreshOpenHover();
			});
		});
	}

	private refreshOpenHover(): void {
		if (!this.hover.classList.contains('hidden')) {
			this.showHover();
		}
	}

	private scheduleHideHover(): void {
		this.hideTimer.value = disposableTimeout(() => this.hideHover(), HEADER_HOVER_HIDE_DELAY);
	}

	private hideHover(): void {
		this.hideTimer.clear();
		this.hover.classList.add('hidden');
	}

	private renderMachineIndicator(): void {
		const id = this.cloudMachines.windowMachineId;
		const machine = id ? this.cloudMachines.machine(id) : undefined;
		const label = machine ? machineLabel(machine) : localize('voltAgent.header.cloudMachine', "Cloud machine");
		this.laptop.classList.add('machine');
		this.laptop.replaceChildren(createAwsIcon(15), $('span.volt-agent-primary-header-machine-label', undefined, label));
		this.laptop.removeAttribute('title');
		this.laptop.setAttribute('aria-label', label);
	}
}

// Before restore, so the header is in the first frame instead of popping in after the editors load.
registerWorkbenchContribution2(AgentTitlebarHeaderContribution.ID, AgentTitlebarHeaderContribution, WorkbenchPhase.BlockRestore);

/** Agent layout, with no text editor whose own breadcrumbs these keys belong to. */
const AGENT_BREADCRUMBS_KEYS = ContextKeyExpr.and(LayoutModeContext.isEqualTo('agent'), ContextKeyExpr.not('breadcrumbsPossible'));

registerAction2(class FocusAgentBreadcrumbsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.voltAgent.focusBreadcrumbs',
			visibility: 'internal',
			title: localize2('voltAgent.focusBreadcrumbs', "Focus Breadcrumbs"),
			category: localize2('voltAgent.category', "Volt"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Semicolon, when: AGENT_BREADCRUMBS_KEYS },
		});
	}
	run(): void {
		agentBreadcrumbs()?.focus();
	}
});

registerAction2(class FocusAndPickAgentBreadcrumbsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.voltAgent.focusAndSelectBreadcrumbs',
			visibility: 'internal',
			title: localize2('voltAgent.focusAndSelectBreadcrumbs', "Focus and Select Breadcrumbs"),
			category: localize2('voltAgent.category', "Volt"),
			f1: true,
			precondition: LayoutModeContext.isEqualTo('agent'),
			keybinding: { weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Period, when: AGENT_BREADCRUMBS_KEYS },
		});
	}
	run(): void {
		agentBreadcrumbs()?.focusAndPick();
	}
});
