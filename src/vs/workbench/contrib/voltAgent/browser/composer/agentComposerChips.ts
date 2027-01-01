/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentPullRequests.css';
import { $, addDisposableListener, append, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { VoltSheet } from '../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { createModeIcon } from '../chrome/agentModeIcons.js';
import { prefersReducedMotion } from '../editor/agentThreadScroll.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { extUriIgnorePathCase } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ISCMRepository, ISCMService } from '../../../scm/common/scm.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { TerminalCommandId } from '../../../terminal/common/terminal.js';
import { openAgentChanges } from '../review/agentChangesEditor.js';
import { IAgentSessionChangesService } from '../review/agentSessionChangesService.js';
import { isAgentChangesShown, isAgentScmShown, onDidChangeAgentToolEditors } from '../workspace/agentSurfaceHost.js';
import { AgentFilesSidebar } from '../workspace/agentFilesSidebar.js';
import { AGENT_TOOLS_VISIBILITY_EVENT } from '../../../../browser/parts/titlebar/layoutModeStartup.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { IVoltPluginUiService } from '../../../voltCustomize/browser/voltPluginUi.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltDetailSheet, voltSheetContainer, voltSheetRestoresFocus } from '../chrome/voltDetailSheet.js';
import { changesSheetModel, IChangesSheetOptions, openChangesSheet, openPullRequestSheet } from './agentComposerSheets.js';
import { composerSurfaceIsSheet } from './agentComposerSurfaces.js';
import { createCompactIcon } from '../context/agentContextUsageView.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { AgentPullRequestHoverCard } from '../pullRequests/agentPullRequestHoverCard.js';
import { SHOW_PULL_REQUESTS_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { AgentGitActionsControl } from '../pullRequests/agentGitActionsControl.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { currentLink, IAgentPrLink, isOpenState, visibleLinks } from '../../common/agentPullRequests.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IVoltBrowserComments, revealBrowserElementOnHover } from '../preview/browserCommentStore.js';

/** A reader this close to the last line is at the end, so the arrow stays hidden. */
export const SCROLL_END_SLACK_PX = 96;

/** Empty chats and a thread already at the end do not offer the scroll-down arrow. */
export function shouldOfferScrollToBottom(hasMessages: boolean, distanceFromBottom: number): boolean {
	return hasMessages && distanceFromBottom > SCROLL_END_SLACK_PX;
}

export interface IAgentComposerChipStatus {
	label: string;
	working: boolean;
}

/**
 * The "Compact first" chip: hidden, offered (the window is nearly full; a click arms it), armed (the
 * next send compacts first; a click disarms it), running (the dots stand in for its icon until the
 * agent is done), or done (a check and the token drop for a moment before it goes).
 */
export type AgentCompactChipState = 'hidden' | 'offered' | 'armed' | 'running' | 'done';

/** What the chip says besides its state: the live token count ("162K", "162K → 21K") and its hover. */
export interface IAgentCompactChipDetail {
	readonly count?: string;
	readonly tooltip?: string;
}

/** The chat's own agents that are live, for the agents chip ("3 multitasks running"). */
export interface IAgentComposerAgentsChip {
	/** "3 multitasks running", "2 subagents running", "3 multitasks · 2 subagents". */
	readonly label: string;
	readonly live: number;
	/** Agents blocked on an approval or an answer. */
	readonly waiting: number;
}

/** The chat's managed terminals as one chip of the row (agentTerminalChips.ts), owned by the chat. */
export interface IAgentComposerTerminalRuns {
	/** The chip; it shows and hides itself with the `hidden` class. */
	readonly element: HTMLElement;
	readonly visible: boolean;
	readonly onDidChange: Event<void>;
}

export interface IAgentComposerChipsOptions {
	onStatusClick?: () => void;
	/** The agents chip was clicked: list them (anchored to the chip). */
	onAgentsClick?: (anchor: HTMLElement) => void;
	onChangesClick?: () => void;
	onTerminalClick?: () => void;
	/** The Compact context chip, offered when the context window is nearly full. */
	onCompactClick?: () => void;
	/** The round arrow at the end of the row, shown while the thread is scrolled up. */
	onScrollToBottom?: () => void;
	/** The × on the "N to multitask" chip: Start Multitasking turns off and the messages stay queued. */
	onMultitaskPickCancel?: () => void;
	/** "N to multitask" is a token in the composer's input ({@link AgentComposerChips.multitaskToken}), not a chip of the row. */
	multitaskInInput?: boolean;
	/** The chat's terminals ("2 terminals running" with its menu), after the agents chip. The dock has none. */
	terminalRuns?: IAgentComposerTerminalRuns;
	/** The chat's usage-limit park ("Claude limit · resets 5 PM" with Resume when Claude is back), first in the row. */
	limitRun?: IAgentComposerTerminalRuns;
	/** In a multitask agent's or subagent's chat: whose it is and how it runs ("Multitask · Running 50s", Stop), right after the limit. */
	agentRun?: IAgentComposerTerminalRuns;
	/** A subagent's read-only chat: no Commit & Push or pull request chip (its parent owns the branch). */
	readOnlyChat?: () => boolean;
	/** The commit review shrunk to a chip ("Draft Commits 4"), just before Commit. */
	commitReview?: IAgentComposerTerminalRuns;
	/** "Steer from your phone", last in the row of a chat underway. */
	phone?: IAgentComposerTerminalRuns;
	dock?: boolean;
}

interface IGitShortStat {
	files: number;
	insertions: number;
	deletions: number;
}

/**
 * Which of the nine dots (row-major, 3x3) are on in each of the eight frames of Cursor's sine_3x3
 * wave, 175 ms a frame.
 */
const THINKING_DOT_FRAMES: readonly string[] = [
	'00000111', // dot 1 (top left)
	'11000001',
	'01110000',
	'10001111',
	'11100011',
	'11111000',
	'11011000',
	'00110110',
	'10001101', // dot 9 (bottom right)
];

/** The eight frames side by side as one mask (10.5 units a frame, r 1.125 on a 4 pitch), so one strip can step through them. */
function thinkingDotsMask(): string {
	let circles = '';
	for (let frame = 0; frame < 8; frame++) {
		for (let dot = 0; dot < 9; dot++) {
			if (THINKING_DOT_FRAMES[dot][frame] === '1') {
				circles += `<circle cx="${frame * 10.5 + 1.25 + (dot % 3) * 4}" cy="${1.25 + Math.floor(dot / 3) * 4}" r="1.125"/>`;
			}
		}
	}
	return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 10.5" fill="#000">${circles}</svg>`)}")`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The comments chip's glyph: a round speech bubble with its tail at the bottom left, drawn with a hairline. */
function createCommentIcon(): HTMLElement {
	const el = $('span.volt-agent-svg-icon.comment');
	const doc = el.ownerDocument;
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.5');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');
	const path = doc.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', 'M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 14.663 3.04094 17.0829 4.73812 18.875L2.72681 21.1705C2.44361 21.4937 2.67314 22 3.10288 22H12Z');
	svg.appendChild(path);
	el.appendChild(svg);
	return el;
}

/** A frame of the wave lasts this long (Cursor's DotGridLoader). */
const THINKING_DOTS_FRAME_MS = 175;

/**
 * Cursor's in-progress loader for pills (DotGridLoader, sine_3x3): nine dots on a 3x3 grid, same
 * geometry (r 1.125 on a 4 pitch in a 10.5 box), eight frames that switch, not fade. One strip
 * carries the eight frames as a mask over the text colour and is moved sideways under a 10 px window
 * (browserEditor.css) by a timer, 6 times a second, only while the dots are on screen. Nine SVG
 * circles with an opacity animation each cost the main thread nine style recalcs and a repaint on
 * every frame for as long as the chat worked (54 times a second in the A8 trace), and a CSS
 * transform animation on the strip still ticked style once a frame (Chromium did not composite it).
 */
export function createThinkingDots(): HTMLElement {
	const root = $('span.volt-browser-dock-dots');
	root.setAttribute('aria-hidden', 'true');
	const strip = append(root, $('span.volt-browser-dock-dot-strip'));
	const mask = thinkingDotsMask();
	strip.style.setProperty('-webkit-mask-image', mask);
	strip.style.setProperty('mask-image', mask);
	const win = root.ownerDocument.defaultView;
	if (!win) {
		return root;
	}
	let frame = 0;
	let timer: number | undefined;
	const step = () => {
		frame = (frame + 1) % 8;
		strip.style.transform = `translateX(${-frame * 10}px)`;
	};
	// Steps only while shown (display: none and a removed element both stop intersecting).
	const observer = new win.IntersectionObserver(entries => {
		const shown = entries.some(entry => entry.isIntersecting) && !prefersReducedMotion(root);
		if (shown && timer === undefined) {
			timer = win.setInterval(step, THINKING_DOTS_FRAME_MS);
		} else if (!shown && timer !== undefined) {
			win.clearInterval(timer);
			timer = undefined;
		}
	});
	observer.observe(root);
	return root;
}

/** Chips hidden this soon after the composer moved to another chat go without their exit animation. */
const CHAT_SWITCH_MS = 100;

export class AgentComposerChips extends Disposable {

	readonly element: HTMLElement;

	private readonly statusChip: HTMLButtonElement;
	private readonly chipLabelEl: HTMLElement;
	private readonly changesChip: HTMLButtonElement;
	private readonly changesLabelEl: HTMLElement;
	private readonly changesAddEl: HTMLElement;
	private readonly changesDelEl: HTMLElement;
	/** "| 20 Files", once the run is done: the count would flicker while the agent edits. */
	private readonly changesFilesEl: HTMLElement;
	private readonly terminalsChip: HTMLButtonElement;
	private readonly terminalsLabelEl: HTMLElement;
	/** The chat's live multitask agents and subagents, counted. */
	private readonly agentsChip: HTMLButtonElement;
	private readonly agentsLabelEl: HTMLElement;
	private readonly agentsWaitingEl: HTMLElement;
	private agents: IAgentComposerAgentsChip | undefined;
	/** Commit, Push & PR: T3 Code's git actions, the next step for the chat's branch. */
	private readonly gitControl: AgentGitActionsControl;
	private gitVisible = false;
	/** A new chat with no messages yet: Commit, Push & PR waits for the first prompt. */
	private newChat = false;
	/** The chat's pull request (state, number, checks), or Create PR on a feature branch without one. */
	private readonly prChip: HTMLButtonElement;
	private readonly prIcon: HTMLElement;
	private readonly prLabel: HTMLElement;
	/** "+2": the chat's other pull requests, listed by the hover card. */
	private readonly prMore: HTMLElement;
	private readonly prChecks: HTMLElement;
	private readonly prExit = this._register(new MutableDisposable());
	private readonly pullRequests: IAgentPullRequestService | undefined;
	/** State, checks and size of the chat's pull request, with Merge when it is ready, over the chip. */
	private readonly prHoverCard: AgentPullRequestHoverCard | undefined;
	/** `unmerged`: one of the chat's pull requests is still open or a draft (or not loaded yet). */
	private pr: { readonly kind: 'link'; readonly link: IAgentPrLink; readonly others: number; readonly unmerged: boolean } | undefined;
	private prGen = 0;
	/** Comments left in the chat's browser tab, waiting to go with the next message. */
	private readonly commentsChip: HTMLButtonElement;
	private readonly commentsLabelEl: HTMLElement;
	private pendingComments = 0;
	private readonly compactChip: HTMLButtonElement;
	/** Start Multitasking is on: how many queued messages Send starts as agents (undefined when off). */
	private readonly multitaskChip: HTMLElement;
	private readonly multitaskLabelEl: HTMLElement;
	private multitaskPick: number | undefined;
	private readonly compactLabelEl: HTMLElement;
	private compactState: AgentCompactChipState = 'hidden';
	private compactDetail: IAgentCompactChipDetail = {};
	private readonly compactCountEl: HTMLElement;
	private readonly scrollChip: HTMLButtonElement;
	private scrolledUp = false;
	/** The "..." at the end of a row too narrow for its chips: it opens the ones that did not fit. */
	private readonly moreChip: HTMLButtonElement;
	private readonly overflowPanel: HTMLElement;
	private overflowOpen = false;
	private layoutHandle: number | undefined;
	/**
	 * On a phone the pull request's hover card, the changes and the "..." panel are bottom sheets
	 * (agentComposerSurfaces.ts says which, agentComposerSheets.ts draws them).
	 */
	private readonly prSheet = this._register(new MutableDisposable<IDisposable>());
	private readonly changesSheetStore = this._register(new MutableDisposable<DisposableStore>());
	private changesSheet: IVoltDetailSheet | undefined;
	private readonly overflowSheetStore = this._register(new MutableDisposable<DisposableStore>());
	private overflowSheet: VoltSheet | undefined;
	private readonly scrollExit = this._register(new MutableDisposable());
	private readonly changesExit = this._register(new MutableDisposable());
	private readonly commitExit = this._register(new MutableDisposable());
	private readonly repoListeners = this._register(new DisposableStore());
	private readonly terminalListeners = this._register(new DisposableStore());
	private hostOpen = true;
	private sessionId: string | undefined;
	private status: IAgentComposerChipStatus = { label: '', working: false };
	/** The `composer.chips` slot: plugin chips and buttons the user dragged here. */
	private readonly pluginChips: HTMLElement;
	private insertions = 0;
	private deletions = 0;
	private changedFiles = 0;
	private hasChanges = false;
	private runningTerminals = 0;
	private refreshHandle: number | undefined;
	private refreshGen = 0;

	constructor(
		private readonly options: IAgentComposerChipsOptions,
		@ICommandService private readonly commandService: ICommandService,
		@ISCMService private readonly scmService: ISCMService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IAgentSessionChangesService private readonly changesService: IAgentSessionChangesService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IVoltBrowserComments private readonly browserComments: IVoltBrowserComments,
	) {
		super();
		this.element = $(options.dock ? '.volt-agent-composer-chips.volt-browser-dock-chips' : '.volt-agent-composer-chips');

		// A chat stopped at its usage limit says so before anything else.
		const limitRun = options.limitRun;
		if (limitRun) {
			this.element.appendChild(limitRun.element);
			this._register(limitRun.onDidChange(() => this.render()));
		}
		const agentRun = options.agentRun;
		if (agentRun) {
			this.element.appendChild(agentRun.element);
			this._register(agentRun.onDidChange(() => this.render()));
		}

		this.statusChip = append(this.element, $('button.volt-agent-composer-chip.status.volt-browser-dock-chip')) as HTMLButtonElement;
		this.statusChip.type = 'button';
		append(this.statusChip, createThinkingDots());
		this.chipLabelEl = append(this.statusChip, $('span.volt-agent-composer-chip-label.volt-browser-dock-chip-label'));

		// Right after the run's status: what runs in parallel with it.
		this.agentsChip = append(this.element, $('button.volt-agent-composer-chip.agents.volt-browser-dock-chip.hidden')) as HTMLButtonElement;
		this.agentsChip.type = 'button';
		this.agentsChip.setAttribute('aria-haspopup', 'menu');
		append(this.agentsChip, createThinkingDots());
		this.agentsLabelEl = append(this.agentsChip, $('span.volt-agent-composer-chip-label'));
		this.agentsWaitingEl = append(this.agentsChip, $('span.volt-agent-composer-chip-waiting'));

		// The chat's own terminals (dev servers, watchers) run beside it too.
		const terminalRuns = options.terminalRuns;
		if (terminalRuns) {
			this.element.appendChild(terminalRuns.element);
			this._register(terminalRuns.onDidChange(() => this.render()));
		}

		// The dock shows its tab's comments itself.
		this.commentsChip = append(this.element, $('button.volt-agent-composer-chip.comments.volt-browser-dock-chip.hidden')) as HTMLButtonElement;
		this.commentsChip.type = 'button';
		this.commentsChip.appendChild(createCommentIcon());
		this.commentsLabelEl = append(this.commentsChip, $('span.volt-agent-composer-chip-label'));
		setAgentTooltip(this.commentsChip, localize('voltAgent.commentsChip', "Browser comments that go with your next message"));
		if (!options.dock) {
			this._register(this.browserComments.onDidChange(() => this.syncComments()));
			this._register(addDisposableListener(this.commentsChip, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				if (this.sessionId) {
					this.browserComments.show({ sessionId: this.sessionId });
				}
			}));
			// Hovering it shows the annotated element in the browser beside.
			this._register(revealBrowserElementOnHover(this.commentsChip, () => this.sessionId ? this.browserComments.pending({ sessionId: this.sessionId }).at(-1)?.refs[0]?.payload : undefined, this.commandService));
		}

		// In the input, it is blue text before the prompt; the host puts it there (multitaskToken).
		this.multitaskChip = this.options.multitaskInInput
			? $('.volt-agent-multitask-token.hidden')
			: append(this.element, $('.volt-agent-composer-chip.multitask-pick.volt-browser-dock-chip.hidden'));
		this.multitaskChip.setAttribute('role', 'status');
		this.multitaskChip.appendChild(createModeIcon('multitask'));
		this.multitaskLabelEl = append(this.multitaskChip, $('span.volt-agent-composer-chip-label'));
		setAgentTooltip(this.multitaskLabelEl, localize('voltAgent.multitaskPickChip', "Press Send to start the ticked queued messages, each as its own agent in parallel"));
		const cancelPick = append(this.multitaskChip, $('button.volt-agent-composer-chip-close')) as HTMLButtonElement;
		cancelPick.type = 'button';
		cancelPick.appendChild(renderIcon(Codicon.close));
		setAgentTooltip(cancelPick, localize('voltAgent.multitaskPickCancel', "Keep them queued"));
		this._register(addDisposableListener(cancelPick, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.options.onMultitaskPickCancel?.();
		}));

		this.compactChip = append(this.element, $('button.volt-agent-composer-chip.compact.volt-browser-dock-chip.hidden')) as HTMLButtonElement;
		this.compactChip.type = 'button';
		append(this.compactChip, createThinkingDots());
		this.compactChip.appendChild(createCompactIcon(this.compactChip.ownerDocument));
		append(this.compactChip, $('span.volt-agent-composer-chip-done')).appendChild(renderIcon(Codicon.check));
		this.compactLabelEl = append(this.compactChip, $('span.volt-agent-composer-chip-label'));
		this.compactLabelEl.textContent = localize('voltAgent.compactFirst', "Compact first");
		this.compactCountEl = append(this.compactChip, $('span.volt-agent-composer-chip-count'));
		this.renderCompactChip();

		this.changesChip = append(this.element, $('button.volt-agent-composer-chip.changes.volt-browser-dock-chip')) as HTMLButtonElement;
		this.changesChip.type = 'button';
		this.changesLabelEl = append(this.changesChip, $('span.volt-agent-composer-chip-label'));
		this.changesLabelEl.textContent = localize('voltAgent.changes', "Changes");
		this.changesAddEl = append(this.changesChip, $('span.volt-agent-composer-chip-add'));
		this.changesDelEl = append(this.changesChip, $('span.volt-agent-composer-chip-del'));
		this.changesFilesEl = append(this.changesChip, $('span.volt-agent-composer-chip-files'));
		// The Commit chip's menu (Generate Draft Commits, Push, Open Source Control): Changes takes its place.
		const changesMenu = append(this.changesChip, $('span.volt-agent-composer-chip-menu'));
		changesMenu.setAttribute('role', 'button');
		changesMenu.setAttribute('aria-label', localize('voltGit.options', "Git Action Options"));
		changesMenu.appendChild(renderIcon(Codicon.chevronDown));
		setAgentTooltip(changesMenu, localize('voltGit.options', "Git Action Options"));
		this._register(addDisposableListener(changesMenu, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			void this.gitControl.showMenuAt(changesMenu);
		}));

		// Shown only while terminals run, so it always leads with the row's loader.
		this.terminalsChip = append(this.element, $('button.volt-agent-composer-chip.terminals.volt-browser-dock-chip.working')) as HTMLButtonElement;
		this.terminalsChip.type = 'button';
		append(this.terminalsChip, createThinkingDots());
		this.terminalsLabelEl = append(this.terminalsChip, $('span.volt-agent-composer-chip-label'));

		const commitReview = options.commitReview;
		if (commitReview) {
			this.element.appendChild(commitReview.element);
			this._register(commitReview.onDidChange(() => this.render()));
		}

		this.pullRequests = this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IAgentPullRequestService));
		this.gitControl = this._register(this.instantiationService.createInstance(AgentGitActionsControl, this.element, {
			look: 'chip',
			target: () => {
				const folder = this.gitFolder();
				return { ...(this.sessionId ? { sessionId: this.sessionId } : {}), ...(folder ? { folder } : {}) };
			},
			onDidChangeVisibility: visible => {
				this.gitVisible = visible;
				this.render();
			},
		}));

		this.prChip = append(this.element, $('button.volt-agent-composer-chip.pr.volt-browser-dock-chip.hidden')) as HTMLButtonElement;
		this.prChip.type = 'button';
		this.prIcon = append(this.prChip, $('span.volt-agent-composer-chip-pr-icon'));
		this.prLabel = append(this.prChip, $('span.volt-agent-composer-chip-label'));
		this.prMore = append(this.prChip, $('span.volt-agent-composer-chip-pr-more.hidden'));
		this.prChecks = append(this.prChip, $('span.volt-agent-composer-chip-pr-checks'));
		this.prHoverCard = this.pullRequests
			? this._register(this.instantiationService.createInstance(AgentPullRequestHoverCard, this.prChip, () => this.pr?.link, () => this.sessionId))
			: undefined;

		// Chips plugins (or the user, by dragging) put in this row: after the pull request's.
		this.pluginChips = append(this.element, $('.volt-agent-composer-plugin-chips'));
		const pluginUi = options.dock ? undefined : this.instantiationService.invokeFunction(accessor => accessor.getIfExists(IVoltPluginUiService));
		if (pluginUi) {
			this._register(pluginUi.mountSlot(this.pluginChips, 'composer.chips', {
				buttonClass: 'volt-agent-composer-chip volt-browser-dock-chip',
				look: 'chip',
				// Not while the row is still being built (the first draw runs inside mountSlot).
				onDidRender: () => this.moreChip ? this.render() : undefined,
			}));
		}

		const phone = options.phone;
		if (phone) {
			this.element.appendChild(phone.element);
			this._register(phone.onDidChange(() => this.render()));
		}

		this.scrollChip = append(this.element, $('button.volt-agent-composer-chip.scroll-bottom.hidden')) as HTMLButtonElement;
		this.scrollChip.type = 'button';
		this.scrollChip.setAttribute('aria-label', localize('voltAgent.scrollToBottom', "Scroll to bottom"));
		setAgentTooltip(this.scrollChip, localize('voltAgent.scrollToBottom', "Scroll to bottom"));
		this.scrollChip.appendChild(renderIcon(Codicon.arrowDown));
		this._register(addDisposableListener(this.scrollChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.options.onScrollToBottom?.();
		}));

		this.moreChip = append(this.element, $('button.volt-agent-composer-chip.more.hidden')) as HTMLButtonElement;
		this.moreChip.type = 'button';
		this.moreChip.setAttribute('aria-label', localize('voltAgent.moreChips', "More"));
		this.moreChip.setAttribute('aria-haspopup', 'true');
		this.moreChip.setAttribute('aria-expanded', 'false');
		setAgentTooltip(this.moreChip, localize('voltAgent.moreChips', "More"));
		this.moreChip.appendChild(renderIcon(Codicon.ellipsis));
		// `closed`, not `hidden`: the browser's dock hides `.hidden` outright, and the closed panel must stay laid out to be measured.
		this.overflowPanel = append(this.element, $('.volt-agent-composer-chips-overflow.closed'));
		this._register(addDisposableListener(this.moreChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.setOverflowOpen(!this.overflowOpen);
		}));
		const doc = this.element.ownerDocument;
		this._register(addDisposableListener(doc, 'mousedown', e => {
			const target = e.target as Node | null;
			// The sheet the panel sits in on a phone (its grabber, its header) is the panel's own.
			if (this.overflowOpen && target && !this.moreChip.contains(target) && !this.overflowPanel.contains(target) && !this.overflowSheet?.element.contains(target)) {
				this.setOverflowOpen(false);
			}
		}, true));
		this._register(addDisposableListener(doc, 'keydown', e => {
			if (this.overflowOpen && e.key === 'Escape') {
				this.setOverflowOpen(false);
				this.moreChip.focus();
			}
		}, true));
		// Chips grow in from nothing: measure again once they reach their width.
		this._register(addDisposableListener(this.element, 'animationend', () => this.scheduleLayout()));
		const resizeObserver = new (getWindow(this.element).ResizeObserver)(() => this.scheduleLayout());
		resizeObserver.observe(this.element);
		this._register({ dispose: () => resizeObserver.disconnect() });

		this._register(addDisposableListener(this.statusChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.options.onStatusClick?.();
		}));
		this._register(addDisposableListener(this.agentsChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.options.onAgentsClick?.(this.agentsChip);
		}));
		this._register(addDisposableListener(this.changesChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			// A phone: the counts with Review and the next git step as a sheet, one tap from the chip.
			if (composerSurfaceIsSheet('changes')) {
				this.showChangesSheet();
				return;
			}
			this.reviewChanges();
		}));
		this._register(addDisposableListener(this.terminalsChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (this.options.onTerminalClick) {
				this.options.onTerminalClick();
				return;
			}
			const running = this.terminalService.instances.find(instance => instance.hasChildProcesses);
			(running ?? this.terminalService.instances[0])?.focus(true);
			void this.commandService.executeCommand(TerminalCommandId.Focus);
		}));
		this._register(addDisposableListener(this.compactChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (this.compactState === 'offered' || this.compactState === 'armed') {
				this.options.onCompactClick?.();
			}
		}));
		// The chat's pull request: the right sidebar's Pull Requests tab, where its row opens it.
		this._register(addDisposableListener(this.prChip, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (this.pr) {
				// No hover under a finger: a tap shows what the hover card holds, with Open as its first action.
				if (composerSurfaceIsSheet('pullRequest')) {
					this.showPullRequestSheet();
					return;
				}
				void this.commandService.executeCommand(SHOW_PULL_REQUESTS_COMMAND_ID, this.sessionId);
			}
		}));
		if (this.pullRequests) {
			this._register(this.pullRequests.onDidChange(sessionIds => {
				if (this.sessionId && sessionIds.includes(this.sessionId)) {
					void this.refreshPullRequest();
				}
			}));
			this._register(this.pullRequests.onDidChangeOrigin(folder => {
				if (folder === this.gitFolder()) {
					this.render();
				}
			}));
		}

		this._register(this.scmService.onDidAddRepository(() => {
			this.bindRepositories();
			this.scheduleRefresh();
		}));
		this._register(this.scmService.onDidRemoveRepository(() => {
			this.bindRepositories();
			this.scheduleRefresh();
		}));
		this._register(this.terminalService.onDidChangeInstances(() => {
			this.bindTerminals();
			this.scheduleRefresh();
		}));
		this._register(this.terminalService.onAnyInstancePrimaryStatusChange(() => this.scheduleRefresh()));
		// The Changes chip steps aside while the right panel shows this chat's Changes.
		this._register(onDidChangeAgentToolEditors(() => this.render()));
		this._register(AgentFilesSidebar.onDidChangeShownView(() => this.render()));
		this._register(addDisposableListener(layoutService.mainContainer, AGENT_TOOLS_VISIBILITY_EVENT, () => this.render()));
		this._register(this.changesService.onDidChange(sessionId => {
			if (!this.sessionId || !sessionId || sessionId === this.sessionId) {
				this.scheduleRefresh();
			}
		}));
		this.bindRepositories();
		this.bindTerminals();
		this.scheduleRefresh();
		this.render();
	}

	/** When the composer moved to another chat (see toggleChip). */
	private switchedAt = 0;

	setSessionId(sessionId: string | undefined): void {
		if (this.sessionId === sessionId) {
			return;
		}
		this.sessionId = sessionId;
		this.switchedAt = Date.now();
		// The last chat's pull request and changes are not this one's.
		this.prSheet.clear();
		this.changesSheetStore.clear();
		this.syncComments();
		// Now, not after the debounce: the last chat's chips would show on this one, then vanish.
		if (sessionId) {
			void this.refresh();
		} else {
			this.scheduleRefresh();
		}
	}

	/** With `multitaskInInput`: "N to multitask" with its ×, for the host to place in the composer's input. */
	get multitaskToken(): HTMLElement | undefined {
		return this.options.multitaskInInput ? this.multitaskChip : undefined;
	}

	/** Start Multitasking's live count: the chip reads "18 to multitask"; undefined hides it. */
	setMultitaskPick(count: number | undefined): void {
		if (this.multitaskPick === count) {
			return;
		}
		this.multitaskPick = count;
		this.render();
	}

	private syncComments(): void {
		const count = !this.options.dock && this.sessionId ? this.browserComments.pending({ sessionId: this.sessionId }).length : 0;
		if (count !== this.pendingComments) {
			this.pendingComments = count;
			this.render();
		}
	}

	/** A chat with no messages yet shows no chip row at all: the window's terminals, git and the rest belong to a chat underway. */
	setNewChat(newChat: boolean): void {
		if (this.newChat === newChat) {
			return;
		}
		this.newChat = newChat;
		this.render();
	}

	setHostOpen(open: boolean): void {
		if (this.hostOpen === open) {
			return;
		}
		this.hostOpen = open;
		this.render();
	}

	setStatus(status: IAgentComposerChipStatus): void {
		if (this.status.label === status.label && this.status.working === status.working) {
			return;
		}
		this.status = status;
		this.render();
	}

	/** The chat's live agents, or undefined to hide the chip. */
	setAgents(agents: IAgentComposerAgentsChip | undefined): void {
		const next = agents && agents.live > 0 ? agents : undefined;
		const current = this.agents;
		if (current?.label === next?.label && current?.waiting === next?.waiting && current?.live === next?.live) {
			return;
		}
		this.agents = next;
		this.render();
	}

	/** Shows the Compact first chip as an offer, armed, while the agent compacts, or just after; or hides it. */
	setCompactState(state: AgentCompactChipState, detail: IAgentCompactChipDetail = {}): void {
		const next = this.options.onCompactClick ? state : 'hidden';
		if (this.compactState === next && this.compactDetail.count === detail.count && this.compactDetail.tooltip === detail.tooltip) {
			return;
		}
		const changed = this.compactState !== next;
		this.compactState = next;
		this.compactDetail = detail;
		this.renderCompactChip();
		if (changed) {
			this.render();
		}
	}

	private renderCompactChip(): void {
		const state = this.compactState;
		this.compactChip.classList.toggle('working', state === 'running');
		this.compactChip.classList.toggle('done', state === 'done');
		this.compactChip.classList.toggle('armed', state === 'armed');
		this.compactChip.setAttribute('aria-disabled', String(state !== 'offered' && state !== 'armed'));
		if (state === 'offered' || state === 'armed') {
			this.compactChip.setAttribute('aria-pressed', String(state === 'armed'));
		} else {
			this.compactChip.removeAttribute('aria-pressed');
		}
		this.compactLabelEl.textContent = state === 'running'
			? localize('voltAgent.compaction.runningShort', "Compacting")
			: state === 'done'
				? localize('voltAgent.compaction.doneShort', "Compacted")
				: localize('voltAgent.compactFirst', "Compact first");
		this.compactCountEl.textContent = this.compactDetail.count ? `· ${this.compactDetail.count}` : '';
		setAgentTooltip(this.compactChip, this.compactDetail.tooltip ?? (state === 'running'
			? localize('voltAgent.compactingTooltip', "The agent is summarizing the conversation so far. The summary replaces it in the context window.")
			: state === 'done'
				? localize('voltAgent.compactedTooltip', "The conversation was summarized; the agent continues from the summary.")
				: localize('voltAgent.compactContextNearlyFull', "The context window is nearly full. Compact it to keep going.")));
	}

	hasVisibleChips(): boolean {
		return this.hostOpen && !this.newChat && (this.hasStatus() || !!this.options.agentRun?.visible || this.hasChanges || this.showsGit() || this.runningTerminals > 0 || this.hasTerminalRuns() || !!this.options.limitRun?.visible || this.compactState !== 'hidden' || !!this.pr || !!this.agents || this.showsPhone());
	}

	private showsPhone(): boolean {
		return !!this.options.phone?.visible && !this.newChat && !this.options.readOnlyChat?.();
	}

	private showsGit(): boolean {
		return this.gitVisible && !this.newChat;
	}

	private hasStatus(): boolean {
		return !!this.status.label;
	}

	private hasTerminalRuns(): boolean {
		return !!this.options.terminalRuns?.visible;
	}

	private bindRepositories(): void {
		this.repoListeners.clear();
		for (const repository of this.scmService.repositories) {
			this.bindRepository(repository);
		}
	}

	private bindRepository(repository: ISCMRepository): void {
		this.repoListeners.add(repository.provider.onDidChangeResources(() => this.scheduleRefresh()));
		this.repoListeners.add(repository.provider.onDidChangeResourceGroups(() => this.scheduleRefresh()));
		for (const group of repository.provider.groups) {
			this.repoListeners.add(group.onDidChangeResources(() => this.scheduleRefresh()));
		}
	}

	private bindTerminals(): void {
		this.terminalListeners.clear();
		for (const instance of this.terminalService.instances) {
			this.terminalListeners.add(instance.onDidChangeHasChildProcesses(() => this.scheduleRefresh()));
		}
	}

	/** Changes in the window's folders' repositories, not every one Git opened (parents, nested checkouts). */
	private scmHasChanges(): boolean {
		const folders = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri);
		for (const repository of this.scmService.repositories) {
			const root = repository.provider.rootUri;
			if (!root || !folders.some(folder => extUriIgnorePathCase.isEqual(root, folder) || this.scmService.getRepository(folder) === repository)) {
				continue;
			}
			for (const group of repository.provider.groups) {
				if (group.resources.length) {
					return true;
				}
			}
		}
		return false;
	}

	private scheduleRefresh(): void {
		const win = getWindow(this.element);
		if (this.refreshHandle !== undefined) {
			win.clearTimeout(this.refreshHandle);
		}
		this.refreshHandle = win.setTimeout(() => {
			this.refreshHandle = undefined;
			void this.refresh();
		}, 250);
	}

	private async refresh(): Promise<void> {
		const gen = ++this.refreshGen;
		const runningTerminals = this.terminalService.instances.filter(instance => instance.hasChildProcesses).length;
		void this.refreshPullRequest();
		void this.gitControl.refresh();
		if (this.sessionId) {
			const stats = this.changesService.getStats(this.sessionId, 'uncommitted');
			if (gen !== this.refreshGen) {
				return;
			}
			// A chip without +/- counts says nothing: files the agent touched back to how they were, or only renames.
			this.hasChanges = stats.additions > 0 || stats.deletions > 0;
			this.insertions = stats.additions;
			this.deletions = stats.deletions;
			this.changedFiles = stats.files;
			this.runningTerminals = runningTerminals;
			this.render();
			return;
		}
		// A chat that has not started has changed nothing: the folder's Git totals are not its changes.
		const hasChanges = !!this.options.dock && this.scmHasChanges();
		let insertions = 0;
		let deletions = 0;
		let files = 0;
		if (hasChanges) {
			try {
				const stat = await this.commandService.executeCommand<IGitShortStat>('git.api.getWorkingTreeShortStat', this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri));
				if (gen !== this.refreshGen) {
					return;
				}
				if (stat) {
					insertions = stat.insertions;
					deletions = stat.deletions;
					files = stat.files;
				}
			} catch {
				insertions = this.insertions;
				deletions = this.deletions;
				files = this.changedFiles;
			}
		}
		if (gen !== this.refreshGen) {
			return;
		}
		this.hasChanges = insertions > 0 || deletions > 0;
		this.insertions = insertions;
		this.deletions = deletions;
		this.changedFiles = files;
		this.runningTerminals = runningTerminals;
		this.render();
	}

	/**
	 * The chat's current pull request, or Create PR when its folder is on a feature branch of a
	 * GitHub repository with nothing linked. Repository facts are cached by the service.
	 */
	private async refreshPullRequest(): Promise<void> {
		const gen = ++this.prGen;
		const sessionId = this.sessionId;
		const service = this.pullRequests;
		let next: typeof this.pr;
		if (sessionId && service) {
			const links = service.links(sessionId);
			const link = currentLink(links);
			if (link) {
				const visible = visibleLinks(links);
				next = {
					kind: 'link',
					link,
					others: visible.filter(other => other.key !== link.key).length,
					unmerged: visible.some(other => !other.snapshot || isOpenState(other.snapshot.state)),
				};
			}
		}
		if (gen !== this.prGen) {
			return;
		}
		this.pr = next;
		this.render();
	}

	/** The folder the chat's agent works in (its worktree), else the window's. */
	private gitFolder(): string | undefined {
		return (this.sessionId ? this.pullRequests?.folderFor(this.sessionId) : undefined) ?? this.workspaceContextService.getWorkspace().folders[0]?.uri.fsPath;
	}

	private renderPullRequestChip(): boolean {
		const pr = this.pr;
		// Any pull request still open shows, wherever the chat works now (its worktree may be gone).
		// Only finished ones need a repository with an `origin` remote.
		const folder = this.gitFolder();
		if (!pr || (!pr.unmerged && (!folder || !this.pullRequests?.hasOrigin(folder)))) {
			this.prHoverCard?.hide();
			return false;
		}
		this.prIcon.replaceChildren();
		this.prChecks.className = 'volt-agent-composer-chip-pr-checks';
		this.prChip.classList.remove('state-open', 'state-draft', 'state-merged', 'state-closed');
		const snapshot = pr.link.snapshot;
		const state = snapshot?.state ?? 'open';
		this.prChip.classList.add(`state-${state}`);
		this.prIcon.appendChild(renderIcon(prChipIcon(state)));
		this.prLabel.textContent = `PR #${pr.link.number}`;
		this.prMore.textContent = pr.others ? `+${pr.others}` : '';
		this.prMore.classList.toggle('hidden', !pr.others);
		this.prChip.setAttribute('aria-label', pr.others
			? localize('voltAgent.prNumberMore', "Pull request #{0} and {1} more", pr.link.number, pr.others)
			: localize('voltAgent.prNumber', "Pull request #{0}", pr.link.number));
		const checks = snapshot && isOpenState(state) ? snapshot.checks.state : 'none';
		this.prChecks.classList.toggle('hidden', checks === 'none');
		if (checks !== 'none') {
			this.prChecks.classList.add(`check-${checks}`);
		}
		// With a snapshot the hover card tells the rest (state, checks, size, Merge).
		setAgentTooltip(this.prChip, snapshot && this.prHoverCard ? undefined : localize('voltAgent.prNumber', "Pull request #{0}", pr.link.number));
		this.prHoverCard?.update();
		return true;
	}

	/** Trays minimized to a chip (the queue, the agent's questions): first in the row, and never folded into "...". */
	private readonly leadChips: IAgentComposerTerminalRuns[] = [];

	/** Adds a chip its owner shows and hides (a minimized tray), before every other chip of the row. */
	addLeadChip(chip: IAgentComposerTerminalRuns): void {
		const before = this.leadChips.length ? this.leadChips[this.leadChips.length - 1].element.nextSibling : this.element.firstChild;
		this.element.insertBefore(chip.element, before);
		this.leadChips.push(chip);
		this._register(chip.onDidChange(() => this.render()));
		this.render();
	}

	private render(): void {
		const readOnly = !!this.options.readOnlyChat?.();
		const showPr = this.renderPullRequestChip() && !readOnly;
		// While it compacts, the Compact chip carries the run's status: no second "Compacting context" beside it.
		const showStatus = this.hasStatus() && this.compactState !== 'running';
		const showCompact = this.compactState !== 'hidden';
		const showChanges = this.hasChanges && !(this.sessionId && isAgentChangesShown(this.sessionId));
		const showRuns = this.hasTerminalRuns();
		// The chat's own terminals say more than the window's count of busy ones: never both.
		const showTerminals = this.runningTerminals > 0 && !showRuns;
		const showAgents = !!this.agents;
		const showComments = this.pendingComments > 0;
		const showMultitask = this.multitaskPick !== undefined;
		// A token in the input does not keep the row up.
		const showMultitaskChip = showMultitask && !this.options.multitaskInInput;
		// Steps aside while Source Control shows this chat's changes in the right panel, and while the
		// Changes chip is up: one git chip at a time, Changes first.
		const showCommit = !readOnly && !showChanges && this.gitVisible && !this.newChat && !(this.sessionId && isAgentScmShown(this.sessionId));
		const showScroll = this.scrolledUp && !!this.options.onScrollToBottom;
		this.updateScrollChip(showScroll);
		// Before the row's visibility: a chip starting its exit keeps the row up until it is gone.
		this.toggleChip(this.changesChip, showChanges, this.changesExit);
		this.toggleChip(this.gitControl.element, showCommit, this.commitExit);
		this.toggleChip(this.prChip, showPr, this.prExit);
		const showLimit = !!this.options.limitRun?.visible;
		const showAgentRun = !!this.options.agentRun?.visible;
		const showCommitReview = !!this.options.commitReview?.visible;
		// An annotation queued from the browser shows even before the chat's first message.
		const showPlugins = this.pluginChips.childElementCount > 0;
		const showLead = this.leadChips.some(chip => chip.visible);
		const showPhone = this.showsPhone();
		this.options.phone?.element.classList.toggle('hidden', !showPhone);
		const visible = this.hostOpen && (this.newChat ? showComments || showPlugins || showLead : showLead || showPlugins || showLimit || showAgentRun || showCommitReview || showStatus || showComments || showMultitaskChip || showAgents || showRuns || showCompact || showChanges || showTerminals || showCommit || showPr || showPhone || showScroll || !!this.scrollExit.value || !!this.changesExit.value || !!this.commitExit.value || !!this.prExit.value);
		this.element.classList.toggle('is-visible', visible);
		// A chat hosted in another chat's tools hides the row but keeps its terminals (agentEditor.css).
		this.element.classList.toggle('has-terminal-runs', showRuns);

		this.statusChip.classList.toggle('hidden', !showStatus);
		this.statusChip.classList.toggle('working', this.status.working);
		this.chipLabelEl.textContent = this.status.label;

		this.compactChip.classList.toggle('hidden', !showCompact);

		this.commentsChip.classList.toggle('hidden', !showComments);
		this.commentsLabelEl.textContent = this.pendingComments === 1
			? localize('voltAgent.oneComment', "1 comment")
			: localize('voltAgent.manyComments', "{0} comments", this.pendingComments);

		this.multitaskChip.classList.toggle('hidden', !showMultitask);
		this.multitaskChip.classList.toggle('empty', this.multitaskPick === 0);
		this.multitaskLabelEl.textContent = this.multitaskPick === 0
			? localize('voltAgent.multitaskPickNone', "None to multitask")
			: localize('voltAgent.multitaskPickCount', "{0} to multitask", this.multitaskPick ?? 0);

		this.agentsChip.classList.toggle('hidden', !showAgents);
		if (this.agents) {
			const agents = this.agents;
			this.agentsChip.classList.toggle('waiting', agents.waiting > 0);
			this.agentsChip.classList.toggle('working', agents.live > agents.waiting);
			this.agentsLabelEl.textContent = agents.label;
			this.agentsWaitingEl.textContent = agents.waiting ? localize('voltAgent.agentsChip.waiting', "\u00b7 {0} needs you", agents.waiting) : '';
			this.agentsChip.setAttribute('aria-label', agents.waiting ? `${agents.label}, ${localize('voltAgent.agentsChip.waitingAria', "{0} need you", agents.waiting)}` : agents.label);
		}

		this.changesAddEl.textContent = this.insertions > 0 ? `+${this.insertions}` : '';
		this.changesDelEl.textContent = this.deletions > 0 ? `-${this.deletions}` : '';
		this.changesAddEl.classList.toggle('hidden', this.insertions <= 0);
		this.changesDelEl.classList.toggle('hidden', this.deletions <= 0);
		const showFiles = this.changedFiles > 0 && !this.status.working;
		this.changesFilesEl.textContent = !showFiles ? '' : this.changedFiles === 1
			? localize('voltAgent.changes.oneFile', "1 File")
			: localize('voltAgent.changes.manyFiles', "{0} Files", this.changedFiles);
		this.changesFilesEl.classList.toggle('hidden', !showFiles);

		this.terminalsChip.classList.toggle('hidden', !showTerminals);
		this.terminalsLabelEl.textContent = this.runningTerminals === 1
			? localize('voltAgent.oneTerminal', "1 Terminal")
			: localize('voltAgent.manyTerminals', "{0} Terminals", this.runningTerminals);
		this.updateChangesSheet();
		this.scheduleLayout();
	}

	/** The chat's Changes tab (or Source Control without a chat), as a click on the Changes chip opens it. */
	private reviewChanges(): void {
		if (this.options.onChangesClick) {
			this.options.onChangesClick();
			return;
		}
		if (this.sessionId) {
			void openAgentChanges(this.instantiationService, this.editorService, this.editorGroupsService, this.sessionId);
			return;
		}
		void this.commandService.executeCommand('workbench.view.scm');
	}

	private changesSheetOptions(): IChangesSheetOptions {
		return {
			anchor: this.changesChip,
			stats: () => {
				const branch = this.gitControl.branch;
				return { insertions: this.insertions, deletions: this.deletions, files: this.changedFiles, ...(branch ? { branch } : {}) };
			},
			review: () => this.reviewChanges(),
			// A subagent's read-only chat commits nothing: its parent owns the branch.
			quick: () => this.options.readOnlyChat?.() ? undefined : this.gitControl.quick,
			runQuick: async () => {
				const moved = await this.gitControl.runQuickAndReport();
				// The tile offers the step that follows (Push after Commit) while its check still shows.
				await this.gitControl.refresh();
				this.updateChangesSheet();
				return moved;
			},
			more: () => void this.gitControl.showMenuAt(this.changesChip),
		};
	}

	private showChangesSheet(): void {
		if (this.changesSheet) {
			return;
		}
		this.setOverflowOpen(false);
		const handle = openChangesSheet(this.changesSheetOptions());
		const store = new DisposableStore();
		store.add(handle);
		this.changesSheet = handle;
		store.add(toDisposable(() => {
			if (this.changesSheet === handle) {
				this.changesSheet = undefined;
			}
		}));
		this.changesSheetStore.value = store;
		store.add(handle.onDidHide(() => {
			if (this.changesSheetStore.value === store) {
				this.changesSheetStore.clear();
			}
		}));
		// The git step is read again for the sheet: the chip may never have shown it (Changes takes its place).
		void this.gitControl.refresh().then(() => this.updateChangesSheet());
	}

	private updateChangesSheet(): void {
		this.changesSheet?.update(changesSheetModel(this.changesSheetOptions()));
	}

	private showPullRequestSheet(): void {
		this.prHoverCard?.hide();
		this.setOverflowOpen(false);
		const sheet = openPullRequestSheet(this.instantiationService, { anchor: this.prChip, link: () => this.pr?.link, sessionId: () => this.sessionId });
		this.prSheet.value = sheet;
		const hidden = sheet.handle.onDidHide(() => {
			hidden.dispose();
			if (this.prSheet.value === sheet) {
				this.prSheet.clear();
			}
		});
	}

	/** The chips that fold into "..." when the row runs out of room, in row order. The arrow never does. */
	private overflowableChips(): HTMLElement[] {
		const runs = this.options.terminalRuns?.element;
		const limit = this.options.limitRun?.element;
		const agentRun = this.options.agentRun?.element;
		const commitReview = this.options.commitReview?.element;
		// A multitask token in the input is not the row's: folding it would move it back into the row.
		const multitask = this.options.multitaskInInput ? [] : [this.multitaskChip];
		return [...this.leadChips.map(chip => chip.element), ...(limit ? [limit] : []), ...(agentRun ? [agentRun] : []), this.statusChip, this.agentsChip, ...(runs ? [runs] : []), this.commentsChip, ...multitask, this.compactChip, this.changesChip, this.terminalsChip, ...(commitReview ? [commitReview] : []), this.gitControl.element, this.prChip, this.pluginChips, ...(this.options.phone ? [this.options.phone.element] : [])];
	}

	/**
	 * Which chips fold first when the row is short: from the end of the row, except the chat's pull
	 * request, a limit and a run or review waiting on the user, which stay while anything else can go.
	 */
	private foldOrder(shown: readonly HTMLElement[]): HTMLElement[] {
		const keep = new Set<HTMLElement | undefined>([...this.leadChips.map(chip => chip.element), this.prChip, this.options.limitRun?.element, this.options.agentRun?.element, this.options.commitReview?.element]);
		const fromEnd = [...shown].reverse();
		return [...fromEnd.filter(chip => !keep.has(chip)), ...fromEnd.filter(chip => keep.has(chip))];
	}

	private scheduleLayout(): void {
		if (this.layoutHandle !== undefined) {
			return;
		}
		this.layoutHandle = getWindow(this.element).requestAnimationFrame(() => {
			this.layoutHandle = undefined;
			this.layoutOverflow();
		});
	}

	/**
	 * Keeps the row on one line: chips that do not fit before the arrow and "..." move into the
	 * "..." panel, from the end. Chips are measured where they sit (the closed panel still lays
	 * them out) and only moved when their place changes: re-inserting a chip restarts its grow-in
	 * animation, which measured it narrow and made the row flicker and overlap while resizing.
	 */
	private layoutOverflow(): void {
		const row = this.element;
		const chips = this.overflowableChips();
		// Not the ones CSS hides (a hosted chat shows only its terminals): they take no room.
		const shown = chips.filter(chip => !chip.classList.contains('hidden') && chip.offsetParent !== null);
		const available = row.clientWidth;
		let kept = shown.length;
		if (row.classList.contains('is-visible') && available) {
			const gap = parseFloat(getWindow(row).getComputedStyle(row).columnGap) || 0;
			// Each chip with the gap after it; the arrow (when shown) and "..." follow. A chip
			// still growing in reports its full width through scrollWidth.
			const widths = shown.map(chip => Math.max(chip.offsetWidth, chip.scrollWidth) + gap);
			const arrow = this.scrollChip.classList.contains('hidden') ? 0 : this.scrollChip.offsetWidth + gap;
			const total = widths.reduce((sum, width) => sum + width, 0) + arrow - gap;
			if (total > available) {
				// Measured while hidden it would be 0: the chip's round 30px.
				const room = available - arrow - 30;
				let used = total - arrow + gap;
				const folded = new Set<HTMLElement>();
				for (const chip of this.foldOrder(shown)) {
					if (used <= room) {
						break;
					}
					folded.add(chip);
					used -= widths[shown.indexOf(chip)];
				}
				kept = shown.length - folded.size;
				shown.sort((a, b) => Number(folded.has(a)) - Number(folded.has(b)));
			}
		}
		// The kept chips first (in row order), then the folded ones (in row order too).
		const overflowed = new Set(shown.slice(kept));
		for (let index = 0; index < chips.length; index++) {
			const chip = chips[index];
			if (overflowed.has(chip)) {
				continue;
			}
			chip.classList.remove('overflowed');
			if (chip.parentElement !== row) {
				const next = chips.slice(index + 1).find(later => later.parentElement === row) ?? this.scrollChip;
				row.insertBefore(chip, next);
			}
		}
		// Same for the panel: a chip already in order stays put, so an open panel does not redraw.
		let previous: HTMLElement | null = null;
		for (const chip of overflowed) {
			chip.classList.add('overflowed');
			const first: Element | null = this.overflowPanel.firstElementChild;
			if (chip.parentElement !== this.overflowPanel || chip.previousElementSibling !== previous) {
				this.overflowPanel.insertBefore(chip, previous ? previous.nextElementSibling : first);
			}
			previous = chip;
		}
		this.showMoreChip(overflowed.size > 0);
	}

	private showMoreChip(show: boolean): void {
		this.moreChip.classList.toggle('hidden', !show);
		if (!show) {
			this.setOverflowOpen(false);
		} else if (this.overflowOpen) {
			this.positionOverflowPanel();
		}
	}

	private setOverflowOpen(open: boolean): void {
		if (open && this.moreChip.classList.contains('hidden')) {
			open = false;
		}
		this.overflowOpen = open;
		this.moreChip.setAttribute('aria-expanded', String(open));
		this.moreChip.classList.toggle('open', open);
		// A phone has no room for a panel above the row: the chips that did not fit rise in a sheet.
		if (open && composerSurfaceIsSheet('overflow')) {
			this.showOverflowSheet();
			return;
		}
		if (this.overflowSheet) {
			// It slides away; the panel goes back under the row once it is gone (showOverflowSheet).
			this.overflowSheet.hide();
			return;
		}
		this.overflowPanel.classList.toggle('closed', !open);
		if (open) {
			this.positionOverflowPanel();
		}
	}

	private showOverflowSheet(): void {
		if (this.overflowSheet?.visible) {
			return;
		}
		// One still sliding away gives the panel back first.
		this.overflowSheetStore.clear();
		const store = new DisposableStore();
		const title = localize('voltAgent.moreChips', "More");
		const sheet = new VoltSheet({
			container: voltSheetContainer(this.element),
			ariaLabel: title,
			title,
			className: 'volt-composer-overflow-sheet',
			restoreFocus: voltSheetRestoresFocus(this.element),
		});
		// Hidden before it is disposed, so its place among the open surfaces (the system Back) is given up.
		store.add(toDisposable(() => sheet.hide()));
		store.add(sheet);
		this.overflowSheet = sheet;
		sheet.body.appendChild(this.overflowPanel);
		this.overflowPanel.classList.remove('closed');
		// A chip tapped here opens its own sheet or a tab: this sheet goes first, so it is not left over it.
		store.add(addDisposableListener(this.overflowPanel, 'click', () => this.setOverflowOpen(false), true));
		store.add(toDisposable(() => {
			// Back under the row, closed, where layoutOverflow measures the chips.
			this.overflowPanel.classList.add('closed');
			this.element.appendChild(this.overflowPanel);
			if (this.overflowSheet === sheet) {
				this.overflowSheet = undefined;
			}
		}));
		this.overflowSheetStore.value = store;
		store.add(sheet.onDidHide(() => {
			if (this.overflowSheetStore.value !== store) {
				return;
			}
			this.overflowOpen = false;
			this.moreChip.setAttribute('aria-expanded', 'false');
			this.moreChip.classList.remove('open');
			this.overflowSheetStore.clear();
		}));
		sheet.show();
	}

	/** Right edge on the "..." chip's right edge, just above the row. */
	private positionOverflowPanel(): void {
		this.overflowPanel.style.left = `${this.moreChip.offsetLeft + this.moreChip.offsetWidth}px`;
	}

	/** No status, changes, or terminal chip sits beside the arrow. */
	private scrollChipIsAlone(): boolean {
		return !this.hasStatus() && !this.hasChanges && !this.showsGit() && this.runningTerminals <= 0 && !this.hasTerminalRuns() && this.compactState === 'hidden' && !this.pr && !this.agents && !this.showsPhone();
	}

	private updateScrollChip(show: boolean): void {
		const chip = this.scrollChip;
		chip.disabled = !show;
		if (show) {
			this.scrollExit.clear();
			if (chip.classList.contains('hidden') || chip.classList.contains('leaving')) {
				chip.classList.toggle('solo', this.scrollChipIsAlone());
			}
			chip.classList.remove('hidden', 'leaving');
			return;
		}
		const win = getWindow(chip);
		if (!this.hostOpen || win.matchMedia('(prefers-reduced-motion: reduce)').matches || chip.closest('.monaco-workbench.monaco-reduce-motion')) {
			this.scrollExit.clear();
			chip.classList.remove('leaving', 'solo');
			chip.classList.add('hidden');
			return;
		}
		if (chip.classList.contains('hidden') || this.scrollExit.value) {
			return;
		}
		chip.classList.toggle('solo', this.scrollChipIsAlone());
		chip.classList.add('leaving');
		this.scrollExit.value = disposableTimeout(() => {
			this.scrollExit.clear();
			chip.classList.remove('leaving');
			chip.classList.add('hidden');
			this.render();
		}, 180);
	}

	/** The thread is scrolled away from its latest message: offer the way back. */
	setScrolledUp(scrolledUp: boolean): void {
		if (this.scrolledUp === scrolledUp) {
			return;
		}
		this.scrolledUp = scrolledUp;
		this.render();
	}

	/**
	 * Shows or hides a chip with Changes / Commit & Push's motion: it grows in from nothing and
	 * shrinks back out, so its neighbors slide over instead of jumping.
	 */
	private toggleChip(chip: HTMLElement, show: boolean, exit: MutableDisposable<IDisposable>): void {
		if (show) {
			exit.clear();
			chip.classList.remove('hidden', 'leaving');
			return;
		}
		const win = getWindow(chip);
		if (!this.hostOpen || win.matchMedia('(prefers-reduced-motion: reduce)').matches || chip.closest('.monaco-workbench.monaco-reduce-motion')) {
			exit.clear();
			chip.classList.remove('leaving');
			chip.classList.add('hidden');
			return;
		}
		// The last chat's chip does not belong to the picked one: it goes at once, with no layout read for its way out.
		if (Date.now() - this.switchedAt < CHAT_SWITCH_MS) {
			exit.clear();
			chip.classList.remove('leaving');
			chip.classList.add('hidden');
			return;
		}
		if (chip.classList.contains('hidden') || exit.value) {
			return;
		}
		// Collapse from the chip's own width, so it shrinks evenly instead of late.
		chip.style.setProperty('--volt-chip-width', `${chip.offsetWidth}px`);
		chip.classList.add('leaving');
		exit.value = disposableTimeout(() => {
			exit.clear();
			chip.classList.remove('leaving');
			chip.classList.add('hidden');
			this.render();
		}, 180);
	}

	override dispose(): void {
		const win = getWindow(this.element);
		if (this.refreshHandle !== undefined) {
			win.clearTimeout(this.refreshHandle);
			this.refreshHandle = undefined;
		}
		if (this.layoutHandle !== undefined) {
			win.cancelAnimationFrame(this.layoutHandle);
			this.layoutHandle = undefined;
		}
		super.dispose();
	}
}

function prChipIcon(state: 'open' | 'draft' | 'merged' | 'closed'): ThemeIcon {
	switch (state) {
		case 'open': return Codicon.gitPullRequest;
		case 'draft': return Codicon.gitPullRequestDraft;
		case 'merged': return Codicon.gitMerge;
		case 'closed': return Codicon.gitPullRequestClosed;
	}
}
