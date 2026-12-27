/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, isHTMLElement, addDisposableListener, append, clearNode, EventHelper, getWindow } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { MarkdownRenderer } from '../../../../../editor/browser/widget/markdownRenderer/browser/markdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { prKey } from '../../../../../platform/voltPullRequests/common/voltPullRequestParse.js';
import {
	IVoltPrCheck,
	IVoltPrComment,
	IVoltPrFilePatch,
	IVoltPrReview,
	IVoltPrReviewThread,
	IVoltPrRequest,
	IVoltPrStackView,
	IVoltPullRequest,
	IVoltPullRequestDetail,
	VoltPrMergeMethod,
	voltPrErrorCode,
	voltPrErrorMessage,
} from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IVoltQuery, IVoltQueryCache, IVoltQueryHandle, IVoltQueryState } from '../../../../services/voltRuntime/browser/queryCache.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltCatalogItem } from '../../../../services/voltRuntime/common/providers.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { IAgentResourcesService } from '../resources/agentResourcesService.js';
import { AgentModelPicker } from '../picker/agentModelPicker.js';
import { AnchorPosition } from '../../../../../base/browser/ui/contextview/contextview.js';
import { createVoltDropdown } from '../ui/dropdown/voltDropdown.js';
import {
	buildExplainPrompt,
	buildFixChecksPrompt,
	buildFixThreadPrompt,
	buildResolveConflictsPrompt,
	buildPrCommentsPrompt,
	IAgentPrComment,
	IAgentPrLink,
	isOpenState,
	prCommentPlace,
	prCommentsDisplay,
	primaryAction,
	resolveChains,
	resolveMergeMethod,
} from '../../common/agentPullRequests.js';
import { openFindingsSorted, reviewSeverityLabel, IReviewFinding } from '../../common/agentPrReview.js';
import { PR_VERIFY_SKILL, PR_VERIFY_SKILL_NAME } from '../../common/agentPrVerify.js';
import { buildPrDeepDiveContext, buildPrSummaryPrompt, IPrFileSummary, parsePrSummary, PR_FILE_GROUPS, PR_REVIEW_SKILL_BODY, PR_REVIEW_SKILL_NAME, PR_SUMMARY_SYSTEM_PROMPT, PrFileGroup, prFileGroup, prReviewSkillFile, prSkillInstructions, prSummaryBatches, sortPrFilesByGroup } from '../../common/agentPrSummary.js';
import { AGENT_PR_AUTO_REVIEW_SETTING, AGENT_PR_POST_REVIEW_COMMENTS_SETTING, IAgentPrReviewService } from './agentPullRequestReviewService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { renderMarkdownInto } from '../blocks/agentBlockRenderers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createDotGridLoader } from '../chrome/agentSubagents.js';
import { VoltAnnotationsSendButton } from '../chrome/voltAnnotations.js';
import { IVoltCommentAnchor, VoltCommentComposer } from '../chrome/voltCommentComposer.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { createVoltSegmented } from '../ui/segmented/voltSegmented.js';
import { showAgentFilesSidebar } from '../workspace/agentSurfaceHost.js';
import { AgentPullRequestCodeDiff, canShowInCodeDiff } from './agentPullRequestCodeDiff.js';
import { AgentPullRequestDeepDive, IPrDeepDiveAsk } from './agentPullRequestDeepDive.js';
import { AgentPullRequestSkillsPanel } from './agentPullRequestSkillsPanel.js';
import { AgentPullRequestTests } from './agentPullRequestTests.js';
import { isPrTestsRunning, onDidChangePrTestsRunning } from './agentPullRequestTestsRunning.js';
import { openPullRequestDiff } from './agentPullRequestDiff.js';
import { AgentPullRequestEditorInput } from './agentPullRequestEditorInput.js';
import { IAgentPullRequestService } from './agentPullRequestService.js';
import { ago, avatar, checkIcon, composeInChat, iconSpan, MERGE_LABELS, openPullRequest, problemText, prStateIcon, resolveConflictsInNewChat, runInPrTerminal, sendInChat, signInWithGh, visibleChatSession } from './agentPullRequestUi.js';
import { IPrSummaryRow, PrSummaryItem, PrTimelineEvent, renderPrCheckList, renderPrCommitList, renderPrSummaryList, renderPrTimelineList } from './agentPullRequestViewLists.js';
import { AgentPullRequestVisualizer } from './agentPullRequestVisualizer.js';
import { pullRequestsPageFolder, registerPrCodeSelectionHandler } from './agentPullRequestsViewState.js';
import { openOnHost } from './agentPrLinks.js';

type Tab = 'summary' | 'timeline' | 'ai' | 'code' | 'tests' | 'visualizer';
/** One-shot generations of the view, each with its own remembered model. */
type ModelSlot = 'summary' | 'visualizer' | 'tests';
/** The built-in review skill's id in the skill picker; any other id is a skill file's URI. */
const BUILTIN_SKILL = 'builtin';
/** Where each slot's picked skill is remembered (the summary's key predates the Visualizer's). */
const SKILL_KEYS: Record<ModelSlot, string> = {
	summary: 'volt.pullRequests.summarySkill',
	visualizer: 'volt.pullRequests.visualizerSkill',
	tests: 'volt.pullRequests.testsSkill',
};
/** Volt's own skill for each slot, by the name the pickers show. */
const BUILTIN_SKILL_NAMES: Record<ModelSlot, string> = {
	summary: PR_REVIEW_SKILL_NAME,
	visualizer: 'volt-visualize-skill',
	tests: PR_VERIFY_SKILL_NAME,
};
const GROUP_LABELS: Record<PrFileGroup, string> = {
	code: localize('voltPr.group.code', "Code"),
	tests: localize('voltPr.group.tests', "Tests"),
	other: localize('voltPr.group.other', "Docs and config"),
};
type Order = 'newest' | 'oldest';

/** While the view is on screen, it re-reads the pull request this often. */
const POLL_MS = 20_000;
/** Viewed ticks are sent together after this pause, like T3 Code. */
const VIEWED_FLUSH_MS = 400;

const MERGE_METHOD_NAMES: Record<VoltPrMergeMethod, string> = {
	squash: localize('voltPr.method.squash', "squash"),
	merge: localize('voltPr.method.merge', "merge"),
	rebase: localize('voltPr.method.rebase', "rebase"),
};

/**
 * The full read goes through the query cache, so a pull request opens on its last read (this
 * window's, or IndexedDB's after a restart) and is read again behind it. Every read skips the
 * service's few-second reuse: one asked for here (a poll, after an action) must be GitHub's now.
 */
function detailQuery(pullRequests: IAgentPullRequestService, request: IVoltPrRequest): IVoltQuery<IVoltPullRequestDetail> {
	return { key: `pr.detail:${prKey(request.repo, request.number)}`, fetch: () => pullRequests.detail(request, true), staleTime: 10_000 };
}

/** A comment for the chat's agent waiting to go with the others. */
interface IWaitingComment extends IAgentPrComment {
	readonly id: string;
}

/** What the open comment box is on; `id` when it edits a waiting comment. */
type CommentDraft = Omit<IAgentPrComment, 'text'> & { readonly id?: string };

/**
 * Comments for the chat's agent waiting to go together, per pull request. Shared by the views, so
 * closing the tab (or opening the pull request beside another chat) keeps them for the session.
 */
const waitingByPr = new Map<string, IWaitingComment[]>();

/** The AI Summary tab's lines for one head of a pull request, as the model writes them. */
interface ISummaryLoad {
	state: 'loading' | 'done' | 'failed';
	overview: string;
	readonly files: Map<string, IPrFileSummary>;
}

/** Kept for the session by pull request and head: a view opened again does not ask the model again. */
const summariesByHead = new Map<string, ISummaryLoad>();
/** A model has this long to summarize one batch of files. */
const SUMMARY_TIMEOUT_MS = 120_000;
/** A level of the Visualizer's graph has this long. */
const VISUALIZER_TIMEOUT_MS = 180_000;

interface IPatchLoad {
	readonly files?: readonly IVoltPrFilePatch[];
	readonly error?: unknown;
}

/**
 * One pull request, laid out like T3 Code's pull request panel: the repository and number with the
 * main action, the title, who and when, base ← head, and Summary, Timeline and Code. Every action
 * reads the pull request again afterwards, so what is shown is GitHub's.
 */

/** A section of the PR page drawn on its own (AgentPullRequestView.part): its nodes, listeners and how it drew. */
interface IPrPagePart {
	readonly key: string;
	readonly nodes: readonly ChildNode[];
	readonly store: DisposableStore;
	/** Its markup when drawn, to tell whether a redraw changed it. */
	readonly html: string;
	readonly draw: (parent: HTMLElement) => void;
	/** What it shows, for a part whose markup differs on every draw (a list widget). */
	readonly signature?: () => string;
}

export class AgentPullRequestView extends Disposable {

	readonly element: HTMLElement;
	/** The view with the Deep Dive chat on its right. */
	private readonly shell: HTMLElement;
	private readonly deepDive: AgentPullRequestDeepDive;
	/** The Tests tab's Test Agent pane while its row is selected, and what its agent reads about reports. */
	private testsDock: HTMLElement | undefined;
	private testsGuide: string | undefined;
	/** The local clone found for the Deep Dive chat of a pull request no chat is linked to. */
	private diveFolder: { readonly key: string; readonly folder: string | undefined } | undefined;
	/** The chat the last render acted for: a link made or removed elsewhere changes it. */
	private renderedSessionId: string | undefined;
	/** Code tab: the kind of file shown (all of them by default). */
	private codeGroup: PrFileGroup | 'all' = 'all';
	/** AI Summary: the kinds of file folded away. */
	private readonly aiFolded = new Set<string>();
	/** The skills the summary can follow, once found; and whether they are being looked for. */
	private skills: readonly { readonly id: string; readonly name: string; readonly description?: string }[] | undefined;
	private skillsLoading = false;
	private readonly modelPickers = new Map<ModelSlot, AgentModelPicker>();
	/** Redraws a slot's model button while it is on screen. */
	private readonly modelTriggers = new Map<ModelSlot, () => void>();
	private readonly visualizerWidget = this._register(new MutableDisposable<DisposableStore>());
	private visualizerView: AgentPullRequestVisualizer | undefined;
	/** Draws the Visualizer's skill picker again (the skills were found, or the pick changed). */
	private vizSkillPaint: (() => void) | undefined;
	/** Draws the Tests tab's skill picker again (the skills were found, or the pick changed). */
	private testsSkillPaint: (() => void) | undefined;
	private readonly skillsPanel: AgentPullRequestSkillsPanel;
	private testsView: AgentPullRequestTests | undefined;
	/** The Tests tab's slot for the dot grid while a test run is going. */
	private testsTabMark: HTMLElement | undefined;
	/** Where the tabs' underline was last drawn: it slides from there to the open tab. */
	private tabUnderline: { readonly tab: Tab; readonly left: number; readonly width: number } | undefined;
	/** How far the tab bar is scrolled, kept across redraws. */
	private tabsScrollLeft = 0;
	/** The page's header and body; while render() draws, detached stand-ins it builds into (see render). */
	private header: HTMLElement;
	private body: HTMLElement;
	/** Where the section being drawn keeps its listeners: its own store inside a part, else {@link looseStore}. */
	private renderStore: DisposableStore;
	/** Listeners of what the last render drew outside any part. */
	private looseStore = new DisposableStore();
	/** The page's sections as last drawn (see {@link part}): kept as they are when a redraw draws them the same. */
	private parts = new Map<string, IPrPagePart>();
	/** The part being drawn, so its controls can redraw just it (a fold, a sort order). */
	private drawingPart: string | undefined;
	private readonly composeStore = this._register(new DisposableStore());
	private readonly markdownRenderer: MarkdownRenderer;
	private readonly poll = this._register(new RunOnceScheduler(() => void this.load(false), POLL_MS));
	private readonly pendingViewed = new Map<string, boolean>();
	private readonly viewedFlush = this._register(new RunOnceScheduler(() => void this.flushViewed(), VIEWED_FLUSH_MS));

	private input: AgentPullRequestEditorInput | undefined;
	private readonly queryStore = this._register(new DisposableStore());
	private query: IVoltQueryHandle<IVoltPullRequestDetail> | undefined;
	/** A refresh the user asked for redraws when it lands, even when nothing changed. */
	private renderOnSettle = false;
	private detail: IVoltPullRequestDetail | undefined;
	/** The last read as JSON, to tell a re-read that changed nothing. */
	private detailSignature: string | undefined;
	private error: unknown;
	private tab: Tab = 'summary';
	private loading = false;
	private visible = false;
	private busy: string | undefined;
	/** The running action is a merge: its spinner and label show inside the merge button, not in a pill. */
	private busyInMerge = false;
	/** The merge button on screen, with what it shows when nothing runs. */
	private mergeButton: { readonly button: HTMLButtonElement; readonly icon: ThemeIcon; readonly label: string; readonly enabled: boolean } | undefined;
	/** When the last read finished; its own change event must not start another. */
	private loadedAt = 0;
	/** Drafts typed into reply boxes, kept across re-renders. */
	private readonly drafts = new Map<string, string>();
	private deleteBranch: boolean | undefined;
	private shiftHeld = false;
	private renderPending = false;
	/** Summary sections the user folded (Checks starts folded, like T3 Code). */
	private readonly folded = new Set<string>(['checks']);
	private commentOrder: Order = 'newest';
	private timelineOrder: Order = 'newest';
	/** Code tab: the commit shown (undefined: all of them), and the files opened. */
	private codeCommit: string | undefined;
	private readonly codeDiffWidget = this._register(new MutableDisposable<AgentPullRequestCodeDiff>());
	private readonly patches = new Map<string, IPatchLoad>();
	private readonly patchLoads = new Set<string>();
	private stackView: IVoltPrStackView | undefined;
	private composeOpen = false;
	private composeMode: 'comment' | 'review' = 'comment';
	private reviewEvent: 'comment' | 'approve' | 'requestChanges' = 'comment';
	/** The GitHub Comment | Review card, or its round button; rebuilt by renderCompose. */
	private readonly composeSlot: HTMLElement;
	/** The browser's inspect prompt as the comment box (Batch edits, model, Send). */
	private readonly commentComposer: VoltCommentComposer;
	/** "(2) Send | v" beside the round button: the waiting comments and the way to the chat. */
	private readonly commentsSend: VoltAnnotationsSendButton;
	private commentDraft: CommentDraft | undefined;

	constructor(
		parent: HTMLElement,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IHostService private readonly hostService: IHostService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IAgentPrReviewService private readonly reviews: IAgentPrReviewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IVoltQueryCache private readonly cache: IVoltQueryCache,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IStorageService private readonly storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IAgentResourcesService private readonly resources: IAgentResourcesService,
	) {
		super();
		this._register(this.reviews.onDidChange(key => {
			if (this.detail && prKey(this.detail.repo, this.detail.number) === key) {
				this.renderSoon();
			}
		}));
		// A test run starting or ending redraws only the Tests tab's mark.
		this._register(onDidChangePrTestsRunning(key => {
			if (this.detail?.key === key) {
				this.syncTestsTabMark();
			}
		}));
		this.shell = append(parent, $('.volt-pr-shell'));
		this.element = append(this.shell, $('.volt-pr-view'));
		this.element.tabIndex = -1;
		this.deepDive = this._register(this.instantiationService.createInstance(AgentPullRequestDeepDive, this.shell, {
			context: () => this.deepDiveContext(),
			paths: () => this.detail?.files.map(file => file.path) ?? [],
			reveal: (path, line, endLine) => this.revealInCode(path, line, endLine),
			didChange: () => this.syncDeepDiveButton(),
		}));
		this.skillsPanel = this._register(this.instantiationService.createInstance(AgentPullRequestSkillsPanel, this.shell, {
			newReviewSkill: () => void this.newSkill(),
			didChange: () => { },
		}));
		// Add to Chat on lines of this view's diff: they go to the review chat on its right.
		this._register(registerPrCodeSelectionHandler((node, selection) => {
			if (!this.element.contains(node) || !this.detail) {
				return false;
			}
			// A chip for the lines (the agent reads them quoted), the cursor after it for the comment.
			void this.openDeepDive({ selection: { ...selection, resource: this.codeDiffWidget.value?.modifiedUri(selection.path) } });
			return true;
		}));
		// A skill made, added or removed (in the skills panel or anywhere): the pickers list it.
		const skillsChanged = () => {
			this.skills = undefined;
			if ((this.tab === 'ai' || this.tab === 'visualizer') && this.detail) {
				this.loadSkills();
			}
		};
		this._register(this.resources.onDidChangeGlobal(skillsChanged));
		this._register(this.resources.onDidChange(skillsChanged));
		this.renderStore = this.looseStore;
		this._register(toDisposable(() => {
			this.looseStore.dispose();
			for (const part of this.parts.values()) {
				part.store.dispose();
			}
		}));
		this.header = append(this.element, $('.volt-pr-header'));
		this.body = append(this.element, $('.volt-pr-body'));
		const composeHost = append(this.element, $('.volt-pr-compose-host'));
		const commentsSlot = append(composeHost, $('.volt-pr-comments-send-slot'));
		this.composeSlot = append(composeHost, $('.volt-pr-compose-slot'));
		this.markdownRenderer = this.instantiationService.createInstance(MarkdownRenderer, {});
		// Batch edits on: Enter keeps the comment; off (or Cmd+Enter): it goes with the waiting ones.
		this.commentComposer = this._register(this.instantiationService.createInstance(VoltCommentComposer, this.element, {
			onAdd: text => this.saveComment(text),
			onSend: text => {
				this.saveComment(text);
				void this.sendComments();
			},
			onClose: () => this.commentDraft = undefined,
			onDelete: () => {
				if (this.commentDraft?.id) {
					this.removeComments([this.commentDraft.id]);
				}
				this.commentDraft = undefined;
			},
		}));
		this.commentComposer.element.classList.add('volt-pr-comment-composer');
		this.commentsSend = this._register(this.instantiationService.createInstance(VoltAnnotationsSendButton, commentsSlot, {
			items: () => this.waitingComments().map((comment, i) => {
				const place = prCommentPlace(comment);
				return { id: comment.id, number: i + 1, text: place ? `${place}: ${comment.text}` : comment.text };
			}),
			onSend: () => void this.sendComments(),
			onOpen: id => this.editComment(id),
			onRemove: id => this.removeComments([id]),
			onClear: () => this.setWaiting(this.commentsKey, []),
			countLabel: count => count === 1 ? localize('voltPr.oneComment', "1 comment") : localize('voltPr.comments', "{0} comments", count),
			sendHint: localize('voltPr.sendComments', "Send the comments to the chat with the pull request's branch and commits"),
			listHint: localize('voltPr.showComments', "Show Comments"),
		}));
		this._register(this.pullRequests.onDidChangePullRequest(key => {
			if (this.input?.target.kind === 'pr' && key === prKey(this.input.target.repo, this.input.target.number) && !this.loading && Date.now() - this.loadedAt > 3_000) {
				void this.load(false);
			}
		}));
		this._register(this.pullRequests.onDidChange(sessionIds => {
			// Only a change to this view's chat (or to which chat that is) shows here.
			const sessionId = this.sessionId;
			if (sessionId !== this.renderedSessionId || (sessionId && sessionIds.includes(sessionId))) {
				this.renderSoon();
			}
		}));
		// Read elsewhere (the diff's Viewed ticks, a watch pass): show it, no second read.
		this._register(this.pullRequests.onDidReadDetail(detail => {
			const target = this.target;
			if (target && detail.key === prKey(target.repo, target.number) && detail !== this.detail && !this.busy) {
				const signature = JSON.stringify(detail);
				const changed = signature !== this.detailSignature || !!this.error;
				this.detailSignature = signature;
				this.detail = detail;
				this.error = undefined;
				this.cache.set(`pr.detail:${detail.key}`, detail);
				if (changed) {
					this.renderSoon();
				}
			}
		}));
		this._register(addDisposableListener(this.element, 'focusout', () => {
			// Wait for the focus to land: moving between two fields is not leaving them.
			getWindow(this.element).setTimeout(() => {
				if (this.renderPending && !this.isTyping()) {
					this.render();
				}
			}, 0);
		}));
		this._register(this.hostService.onDidChangeFocus(focused => {
			if (focused && this.visible) {
				void this.load(false);
			}
		}));
		const win = getWindow(this.element);
		const shift = (e: KeyboardEvent) => {
			const held = e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
			if (held !== this.shiftHeld) {
				this.shiftHeld = held;
				this.element.classList.toggle('shift-held', held);
			}
		};
		this._register(addDisposableListener(win, 'keydown', shift, true));
		this._register(addDisposableListener(win, 'keyup', shift, true));
		this._register(addDisposableListener(win, 'blur', () => {
			this.shiftHeld = false;
			this.element.classList.remove('shift-held');
		}));
		// The header condenses to "#12 title" once the title scrolls away, like T3 Code.
		this._register(addDisposableListener(this.body, 'scroll', () => {
			this.element.classList.toggle('scrolled', this.body.scrollTop > 8);
		}));
	}

	setInput(input: AgentPullRequestEditorInput | undefined): void {
		if (this.input === input) {
			return;
		}
		// Viewed ticks still waiting go to the pull request they were made on.
		if (this.pendingViewed.size) {
			this.viewedFlush.cancel();
			void this.flushViewed();
		}
		this.input = input;
		this.tabUnderline = undefined;
		if (!this.target) {
			this.deepDive.setTarget(undefined);
		}
		this.commentComposer.hide();
		this.commentDraft = undefined;
		this.commentsSend.setCount(this.waitingComments().length);
		this.detail = undefined;
		this.detailSignature = undefined;
		this.error = undefined;
		this.tab = 'summary';
		this.drafts.clear();
		this.deleteBranch = undefined;
		this.codeCommit = undefined;
		this.composeOpen = false;
		this.element.classList.remove('scrolled');
		this.queryStore.clear();
		this.query = undefined;
		this.renderOnSettle = false;
		this.loading = false;
		const target = this.target;
		if (target) {
			// Opens on the cached read at once; the cache reads again behind it when that is stale.
			const query = this.queryStore.add(this.cache.watch(detailQuery(this.pullRequests, { repo: target.repo, number: target.number })));
			this.query = query;
			this.queryStore.add(query.onDidChange(() => this.sync()));
			this.apply(query.state);
		}
		this.render();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.deepDive.setVisible(visible);
		this.skillsPanel.setVisible(visible);
		if (visible) {
			this.poll.schedule();
		} else {
			this.poll.cancel();
		}
	}

	focus(): void {
		this.element.focus();
	}

	private get target() {
		const target = this.input?.target;
		return target?.kind === 'pr' ? target : undefined;
	}

	/** The chat this view acts for: the tab's chat, else the first chat that links the pull request. */
	private get sessionId(): string | undefined {
		const target = this.target;
		if (this.input?.sessionId && this.history.has(this.input.sessionId)) {
			return this.input.sessionId;
		}
		return target ? this.pullRequests.sessionsFor(prKey(target.repo, target.number))[0] : undefined;
	}

	private get link(): IAgentPrLink | undefined {
		const target = this.target;
		const sessionId = this.sessionId;
		if (!target || !sessionId) {
			return undefined;
		}
		const key = prKey(target.repo, target.number);
		return this.pullRequests.links(sessionId).find(link => link.key === key && link.source !== 'dismissed');
	}

	/** Reads the pull request again through the cache; `force` (Refresh, Retry) redraws even when nothing changed. */
	async load(force: boolean): Promise<void> {
		const query = this.query;
		if (!query) {
			return;
		}
		this.renderOnSettle ||= force;
		// A new read, never one already in flight: after an action the page must show its outcome.
		await query.refetch(true);
	}

	/** The cache changed: take it, and redraw only when what is shown changed. */
	private sync(): void {
		const query = this.query;
		if (!query) {
			return;
		}
		const wasLoading = this.loading;
		const changed = this.apply(query.state);
		const settled = wasLoading && !this.loading;
		if (settled) {
			this.loadedAt = Date.now();
			if (this.visible) {
				this.poll.schedule();
			}
		}
		if (settled && this.renderOnSettle) {
			this.renderOnSettle = false;
			if (this.detail && !changed) {
				void this.readStack(this.detail.headRefName);
			}
			this.render();
		} else if (changed) {
			this.renderSoon();
		}
	}

	/** Takes the cached read; true when what is shown changed. */
	private apply(state: IVoltQueryState<IVoltPullRequestDetail>): boolean {
		this.loading = state.fetching;
		let changed = false;
		if (state.data && state.data !== this.detail) {
			// Nothing changed on GitHub: keep the page as it is (open diffs, a text selection, colours).
			const signature = JSON.stringify(state.data);
			changed = signature !== this.detailSignature;
			this.detailSignature = signature;
			this.detail = state.data;
			if (changed) {
				void this.readStack(state.data.headRefName);
			}
		}
		// A failed read leaves the last copy under the stale banner; the next good one clears it.
		if (!state.fetching && state.error !== this.error) {
			this.error = state.error;
			changed = true;
		}
		return changed;
	}

	//#region Render

	/** A text field in the view has focus: rebuilding the view now would take it (and the caret) away. */
	private isTyping(): boolean {
		const active = this.element.ownerDocument.activeElement;
		return !!active && this.element.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
	}

	/** Renders now, or once the user leaves the field they are typing in. */
	private renderSoon(): void {
		if (this.isTyping()) {
			this.renderPending = true;
			return;
		}
		this.render();
	}

	/**
	 * Draws the page, then keeps every part (see {@link part}) that came out the same as on screen: its nodes stay,
	 * with their listeners, open diffs, scroll and selection. Only the parts that changed, and what lies
	 * between them, are new. An interaction or a re-read changes only what it touched.
	 */
	private render(): void {
		this.renderPending = false;
		this.renderedSessionId = this.sessionId;
		const header = this.header;
		const body = this.body;
		const scrollTop = body.scrollTop;
		// The Code tab's diff scrolls itself: the body holds it at full height instead of scrolling.
		body.classList.toggle('code-tab', this.tab === 'code' && !!this.detail);
		body.classList.toggle('ai-tab', this.tab === 'ai' && !!this.detail);
		body.classList.toggle('viz-tab', this.tab === 'visualizer' && !!this.detail);
		body.classList.toggle('tests-tab', this.tab === 'tests' && !!this.detail);
		// The Tests tab has its own agent with a composer: the round "Comment for the Agent" button would sit on top of it.
		this.composeSlot.parentElement?.classList.toggle('tests-tab', this.tab === 'tests' && !!this.detail);

		const previous = this.parts;
		const previousLoose = this.looseStore;
		this.parts = new Map();
		this.looseStore = new DisposableStore();
		this.renderStore = this.looseStore;
		const nextHeader = $('div');
		const nextBody = $('div');
		this.header = nextHeader;
		this.body = nextBody;
		try {
			this.drawPage();
		} finally {
			this.header = header;
			this.body = body;
			this.renderStore = this.looseStore;
			this.drawingPart = undefined;
		}
		for (const [key, part] of this.parts) {
			const old = previous.get(key);
			if (old && old.html === part.html && part.nodes.length) {
				// Drawn the same: the nodes on screen stay, the new copy goes.
				const first = part.nodes[0];
				for (const node of old.nodes) {
					first.parentNode?.insertBefore(node, first);
				}
				for (const node of part.nodes) {
					node.parentNode?.removeChild(node);
				}
				part.store.dispose();
				this.parts.set(key, old);
				previous.delete(key);
			}
		}
		for (const old of previous.values()) {
			old.store.dispose();
		}
		previousLoose.dispose();
		header.replaceChildren(...nextHeader.childNodes);
		body.replaceChildren(...nextBody.childNodes);
		// A re-read keeps the reader where they were.
		body.scrollTop = scrollTop;
	}

	private drawPage(): void {
		const target = this.target;
		if (!target) {
			this.renderCompose(undefined);
			return;
		}
		const detail = this.detail;
		if (!detail) {
			if (this.error) {
				this.renderProblem(this.body, this.error, target.repo.host);
			} else {
				// No full read cached yet: the page's own layout, filled from the linked snapshot (or the
				// list's copy) where it has the value and shimmering where it does not, so nothing moves
				// when the full read lands.
				const snapshot = this.pullRequests.snapshot(prKey(target.repo, target.number));
				this.renderLoadingHeader(target, snapshot);
				this.renderLoadingBody();
			}
			this.renderCompose(undefined);
			return;
		}
		this.syncDeepDive(detail);
		this.part(this.header, 'header', () => this.renderHeader(detail));
		switch (this.tab) {
			case 'summary': this.renderSummary(detail); break;
			case 'timeline': this.part(this.body, 'tab:timeline', () => this.renderTimeline(detail)); break;
			case 'ai': this.part(this.body, 'tab:ai', () => this.renderAiSummary(detail)); break;
			case 'visualizer': this.renderVisualizer(detail); break;
			case 'code': this.renderCode(detail); break;
			case 'tests': this.renderTests(detail); break;
		}
		this.renderCompose(detail);
	}

	/**
	 * A section of the page that updates on its own: what `draw` appends to `parent`, with its own listeners.
	 * render() keeps it as it is on screen when it comes out the same; {@link redrawPart} draws it again alone.
	 */
	private part(parent: HTMLElement, key: string, draw: (parent: HTMLElement) => void, signature?: () => string): void {
		const { nodes, store, html } = this.drawPart(parent, key, draw);
		// A part holding a list widget says what it shows: a list's markup differs on every draw.
		this.parts.set(key, { key, nodes, store, html: signature ? `data:${signature()}` : html, draw, signature });
	}

	private drawPart(parent: HTMLElement, key: string, draw: (parent: HTMLElement) => void): { nodes: ChildNode[]; store: DisposableStore; html: string } {
		// A marker leads the part, so it has a place in the page even when it draws nothing.
		const marker = parent.ownerDocument.createComment(key);
		parent.appendChild(marker);
		const store = new DisposableStore();
		const outerStore = this.renderStore;
		const outerPart = this.drawingPart;
		this.renderStore = store;
		this.drawingPart = key;
		try {
			draw(parent);
		} finally {
			this.renderStore = outerStore;
			this.drawingPart = outerPart;
		}
		const nodes: ChildNode[] = [];
		for (let node: ChildNode | null = marker; node; node = node.nextSibling) {
			nodes.push(node);
		}
		// List widgets number themselves (list_id_24): the same list drawn again is still the same.
		const html = nodes.map(node => isHTMLElement(node) ? node.outerHTML : node.textContent ?? '').join('').replace(/list_id_\d+/g, 'list_id');
		return { nodes, store, html };
	}

	/** Draws one part again in place (a fold, a sort order): the rest of the page stays as it is. */
	private redrawPart(key: string): void {
		const part = this.parts.get(key);
		const anchor = part?.nodes[0];
		if (!part || !anchor?.isConnected || this.isTyping()) {
			this.renderSoon();
			return;
		}
		const scrollTop = this.body.scrollTop;
		const scratch = $('div');
		const next = this.drawPart(scratch, key, part.draw);
		const parent = anchor.parentNode!;
		for (const node of next.nodes) {
			parent.insertBefore(node, anchor);
		}
		for (const node of part.nodes) {
			node.parentNode?.removeChild(node);
		}
		part.store.dispose();
		this.parts.set(key, { ...part, ...next, html: part.signature ? `data:${part.signature()}` : next.html });
		this.body.scrollTop = scrollTop;
	}

	/** What a control drawn now calls to show its change: its own part again, or the page. */
	private redrawer(): () => void {
		const key = this.drawingPart;
		return key ? () => this.redrawPart(key) : () => this.render();
	}

	/** A shimmering stand-in of `width` (px, or a CSS length) where a value is still being read. */
	private skeletonBar(parent: HTMLElement, width: number | string, kind = ''): HTMLElement {
		const bar = append(parent, $(`span.volt-pr-skeleton-line.volt-pr-skeleton-inline${kind ? `.${kind}` : ''}`));
		bar.style.width = typeof width === 'number' ? `${width}px` : width;
		return bar;
	}

	/**
	 * The header as renderHeader draws it, from what is known before the full read: the target's repo
	 * and number always, the snapshot's title, author, branches and size when there is one. Actions,
	 * the merge button and anything unknown are bars of their final size.
	 */
	private renderLoadingHeader(target: NonNullable<AgentPullRequestView['target']>, pr: IVoltPullRequest | undefined): void {
		const top = append(this.header, $('.volt-pr-header-row'));
		const crumbs = append(top, $('.volt-pr-crumbs'));
		const full = append(crumbs, $('.volt-pr-crumbs-full'));
		const repo = append(full, $('a.volt-pr-repo')) as HTMLAnchorElement;
		repo.textContent = `${target.repo.owner}/${target.repo.name}`.toLowerCase();
		repo.href = `https://${target.repo.host}/${target.repo.owner}/${target.repo.name}`;
		this.onClick(repo, () => this.openerService.open(repo.href));
		const number = append(full, $(`a.volt-pr-number${pr ? `.state-${pr.state}` : ''}`)) as HTMLAnchorElement;
		append(number, $('span')).textContent = `#${target.number}`;
		number.appendChild(renderIcon(Codicon.linkExternal));
		if (pr) {
			number.href = pr.url;
			this.onClick(number, () => openOnHost(this.openerService, pr.url));
		}
		// The merge button and the ⋯ button, at their size.
		const actions = append(top, $('.volt-pr-header-actions'));
		this.skeletonBar(actions, 150, 'button');
		this.skeletonBar(actions, 26, 'button');

		const fold = append(this.header, $('.volt-pr-fold'));
		const title = append(fold, $('h1.volt-pr-title'));
		if (pr) {
			title.textContent = pr.title;
		} else {
			this.skeletonBar(title, '46%', 'title');
		}
		const byline = append(fold, $('.volt-pr-byline'));
		if (pr) {
			avatar(byline, pr.author.login, pr.author.avatarUrl, 18);
			append(byline, $('strong')).textContent = pr.author.login;
			append(byline, $('span.volt-pr-dot')).textContent = '·';
			append(byline, $('span.muted')).textContent = localize('voltPr.updatedAgo', "updated {0}", ago(pr.updatedAt));
		} else {
			this.skeletonBar(byline, 18, 'avatar');
			this.skeletonBar(byline, 180);
		}
		append(byline, $('.volt-pr-spacer'));
		// The checkout command needs only the number.
		const checkout = append(byline, $('button.volt-pr-checkout')) as HTMLButtonElement;
		checkout.type = 'button';
		checkout.textContent = `gh pr checkout ${target.number}`;
		this.onClick(checkout, () => this.copy(`gh pr checkout ${target.number}`, localize('voltPr.copiedCheckout', "Copied gh pr checkout {0}", target.number)));

		const branches = append(fold, $('.volt-pr-branches'));
		if (pr) {
			this.branchName(branches, pr.baseRefName);
			append(branches, $('span.volt-pr-arrow')).appendChild(renderIcon(Codicon.arrowLeft));
			this.branchName(branches, pr.crossRepository && pr.headOwner ? `${pr.headOwner}:${pr.headRefName}` : pr.headRefName);
		} else {
			this.skeletonBar(branches, 140);
			append(branches, $('span.volt-pr-arrow')).appendChild(renderIcon(Codicon.arrowLeft));
			this.skeletonBar(branches, 170);
		}
		append(branches, $('.volt-pr-spacer'));
		// The commit count needs the full read; the file count and size are in the snapshot.
		this.skeletonBar(branches, 80);
		if (pr) {
			const files = append(branches, $('span.volt-pr-filestat'));
			files.appendChild(renderIcon(Codicon.diffMultiple));
			append(files, $('span')).textContent = pr.changedFiles === 1 ? localize('voltPr.oneFile', "1 file") : localize('voltPr.files', "{0} files", pr.changedFiles);
			append(files, $('span.add')).textContent = `+${pr.additions}`;
			// allow-any-unicode-next-line
			append(files, $('span.del')).textContent = `−${pr.deletions}`;
		} else {
			this.skeletonBar(branches, 110);
		}

		// The tabs are the same for every pull request: real ones, already switchable.
		const tabbar = append(this.header, $('.volt-pr-tabbar'));
		const tabsHost = append(tabbar, $('.volt-pr-tabs-host'));
		const tabs = append(tabsHost, $('.volt-pr-tabs'));
		tabs.setAttribute('role', 'tablist');
		let open: HTMLButtonElement | undefined;
		for (const tab of [
			{ id: 'summary' as const, label: localize('voltPr.tab.summary', "Summary") },
			{ id: 'code' as const, label: localize('voltPr.tab.code', "Code") },
			{ id: 'timeline' as const, label: localize('voltPr.tab.timeline', "Timeline") },
			{ id: 'ai' as const, label: localize('voltPr.tab.ai', "AI Summary") },
			{ id: 'visualizer' as const, label: localize('voltPr.tab.visualizer', "Visualizer") },
			{ id: 'tests' as const, label: localize('voltPr.tab.tests', "Tests") },
		]) {
			const button = append(tabs, $('button.volt-pr-tab')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-selected', String(this.tab === tab.id));
			button.classList.toggle('active', this.tab === tab.id);
			append(button, $('span.volt-pr-tab-label')).textContent = tab.label;
			if (tab.id === 'code' && pr && pr.changedFiles > 0) {
				append(button, $('span.volt-pr-tab-badge')).textContent = pr.changedFiles > 99 ? '99+' : String(pr.changedFiles);
			}
			this.renderStore.add(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
			this.onClick(button, () => this.showTab(tab.id));
			if (this.tab === tab.id) {
				open = button;
			}
		}
		const underline = append(tabs, $('span.volt-pr-tab-underline.still'));
		if (open) {
			underline.style.width = `${open.offsetWidth}px`;
			underline.style.transform = `translateX(${open.offsetLeft}px)`;
		}
		append(tabbar, $('.volt-pr-spacer'));
		const aside = append(tabbar, $('.volt-pr-tabbar-aside'));
		if (this.tab === 'summary') {
			this.skeletonBar(aside, 130);
		}
		// Deep Dive needs the pull request: its button, waiting.
		const dive = this.button(aside, localize('voltPr.deepDive', "Deep Dive"), () => undefined, 'secondary', Codicon.telescope);
		dive.classList.add('volt-pr-dive-button');
		dive.disabled = true;
	}

	/** The open tab's layout with shimmering content: the Summary's rows and sections, or lines for the others. */
	private renderLoadingBody(): void {
		this.body.setAttribute('aria-busy', 'true');
		this.renderStore.add(toDisposable(() => this.body.removeAttribute('aria-busy')));
		if (this.tab !== 'summary') {
			const skeleton = append(this.body, $('.volt-pr-skeleton'));
			for (const width of [40, 85, 60, 92, 70]) {
				append(skeleton, $('.volt-pr-skeleton-line')).style.width = `${width}%`;
			}
			skeleton.setAttribute('aria-label', localize('voltPr.loading', "Loading pull request"));
			return;
		}
		const body = append(this.body, $('.volt-pr-summary'));
		body.setAttribute('aria-label', localize('voltPr.loading', "Loading pull request"));
		const meta = append(body, $('.volt-pr-meta-rows'));
		for (const [icon, label, width] of [
			[Codicon.person, localize('voltPr.reviewers', "Reviewers"), 60],
			[Codicon.tag, localize('voltPr.labels', "Labels"), 90],
		] as const) {
			const row = append(meta, $('.volt-pr-meta-row'));
			const head = append(row, $('.volt-pr-meta-label'));
			head.appendChild(renderIcon(icon));
			append(head, $('span')).textContent = label;
			this.skeletonBar(append(row, $('.volt-pr-meta-list')), width);
		}
		// The sections in their order, each with lines the size of what it usually holds.
		const sections: [string, string, readonly string[]][] = [
			['description', localize('voltPr.description', "Description"), ['62%', '38%']],
			['commits', localize('voltPr.commitsTitle', "Commits"), ['48%']],
			['checks', localize('voltPr.checksTitle', "Checks"), ['34%', '30%']],
			['review', localize('voltPr.reviewTitle', "Review"), ['80%']],
			['comments', localize('voltPr.commentsTitle', "Comments"), ['22%']],
		];
		for (const [id, title, lines] of sections) {
			const section = this.foldSection(body, id, title);
			if (section) {
				const stack = append(section, $('.volt-pr-skeleton-stack'));
				for (const width of lines) {
					this.skeletonBar(stack, width);
				}
			}
		}
	}

	private renderProblem(parent: HTMLElement, err: unknown, host: string): void {
		const problem = problemText(voltPrErrorCode(err), voltPrErrorMessage(err));
		const card = append(parent, $('.volt-pr-problem'));
		append(card, $('.volt-pr-problem-title')).textContent = problem.title;
		append(card, $('.volt-pr-problem-detail')).textContent = problem.detail;
		const actions = append(card, $('.volt-pr-problem-actions'));
		if (problem.action === 'signIn') {
			this.button(actions, localize('voltPr.signInButton', "Sign In with GitHub CLI"), () => this.instantiationService.invokeFunction(accessor => signInWithGh(accessor, host)), 'primary');
			this.button(actions, localize('voltPr.retry', "Retry"), async () => {
				await this.pullRequests.api.refreshAccounts();
				await this.load(true);
			});
		} else if (problem.action === 'install') {
			this.button(actions, localize('voltPr.install', "Get the GitHub CLI"), () => this.openerService.open('https://cli.github.com/'), 'primary');
			this.button(actions, localize('voltPr.retry', "Retry"), async () => {
				await this.pullRequests.api.refreshAccounts();
				await this.load(true);
			});
		} else if (problem.action === 'retry') {
			this.button(actions, localize('voltPr.retry', "Retry"), () => this.load(true), 'primary');
		}
	}

	//#endregion

	//#region Header

	private renderHeader(pr: IVoltPullRequestDetail): void {
		const top = append(this.header, $('.volt-pr-header-row'));
		const crumbs = append(top, $('.volt-pr-crumbs'));
		// allow-any-unicode-next-line
		// Full row: owner/repo #12 ↗. Condensed (scrolled): #12 and the title.
		const full = append(crumbs, $('.volt-pr-crumbs-full'));
		const repo = append(full, $('a.volt-pr-repo')) as HTMLAnchorElement;
		repo.textContent = `${pr.repo.owner}/${pr.repo.name}`.toLowerCase();
		repo.href = `https://${pr.repo.host}/${pr.repo.owner}/${pr.repo.name}`;
		this.onClick(repo, () => this.openerService.open(repo.href));
		const number = append(full, $(`a.volt-pr-number.state-${pr.state}`)) as HTMLAnchorElement;
		append(number, $('span')).textContent = `#${pr.number}`;
		number.appendChild(renderIcon(Codicon.linkExternal));
		number.href = pr.url;
		setAgentTooltip(number, localize('voltPr.openOnHost', "Open on GitHub"));
		this.onClick(number, () => openOnHost(this.openerService, pr.url));
		const condensed = append(crumbs, $('.volt-pr-crumbs-condensed'));
		append(condensed, $(`span.volt-pr-number.state-${pr.state}`)).textContent = `#${pr.number}`;
		append(condensed, $('span.volt-pr-condensed-title')).textContent = pr.title;

		const actions = append(top, $('.volt-pr-header-actions'));
		this.renderStackPill(actions, pr);
		this.renderWatchToggle(actions, pr);
		this.renderPrimary(actions, pr);
		const more = this.iconButton(actions, Codicon.ellipsis, localize('voltPr.more', "More Pull Request Actions"), button => this.showMoreMenu(button, pr));
		more.classList.add('volt-pr-more');

		const fold = append(this.header, $('.volt-pr-fold'));
		append(fold, $('h1.volt-pr-title')).textContent = pr.title;

		const byline = append(fold, $('.volt-pr-byline'));
		avatar(byline, pr.author.login, pr.author.avatarUrl, 18);
		append(byline, $('strong')).textContent = pr.author.login;
		append(byline, $('span.volt-pr-dot')).textContent = '·';
		append(byline, $('span.muted')).textContent = pr.state === 'merged' && pr.mergedAt
			? localize('voltPr.mergedAgo', "merged {0}", ago(pr.mergedAt))
			: pr.state === 'closed' && pr.closedAt ? localize('voltPr.closedAgo', "closed {0}", ago(pr.closedAt))
				: localize('voltPr.updatedAgo', "updated {0}", ago(pr.updatedAt));
		append(byline, $('.volt-pr-spacer'));
		const checkout = append(byline, $('button.volt-pr-checkout')) as HTMLButtonElement;
		checkout.type = 'button';
		checkout.textContent = `gh pr checkout ${pr.number}`;
		setAgentTooltip(checkout, localize('voltPr.copyCheckout', "Copy Checkout Command"));
		this.onClick(checkout, () => this.copy(`gh pr checkout ${pr.number}`, localize('voltPr.copiedCheckout', "Copied gh pr checkout {0}", pr.number)));

		const branches = append(fold, $('.volt-pr-branches'));
		this.branchName(branches, pr.baseRefName, pr.mergeState === 'behind' && isOpenState(pr.state) ? pr : undefined);
		append(branches, $('span.volt-pr-arrow')).appendChild(renderIcon(Codicon.arrowLeft));
		this.branchName(branches, pr.crossRepository && pr.headOwner ? `${pr.headOwner}:${pr.headRefName}` : pr.headRefName);
		append(branches, $('.volt-pr-spacer'));
		if (pr.commits.length) {
			const commits = append(branches, $('button.volt-pr-filestat.commits')) as HTMLButtonElement;
			commits.type = 'button';
			commits.appendChild(renderIcon(Codicon.gitCommit));
			append(commits, $('span')).textContent = pr.commits.length === 1 ? localize('voltPr.oneCommit', "1 commit") : localize('voltPr.commitsStat', "{0} commits", pr.commits.length);
			setAgentTooltip(commits, localize('voltPr.showCommits', "Show the commits"));
			this.onClick(commits, () => this.revealSection('commits'));
		}
		const files = append(branches, $('button.volt-pr-filestat')) as HTMLButtonElement;
		files.type = 'button';
		files.appendChild(renderIcon(Codicon.diffMultiple));
		const count = pr.files.length || pr.changedFiles;
		append(files, $('span')).textContent = count === 1 ? localize('voltPr.oneFile', "1 file") : localize('voltPr.files', "{0} files", count);
		append(files, $('span.add')).textContent = `+${pr.additions}`;
		// allow-any-unicode-next-line
		append(files, $('span.del')).textContent = `−${pr.deletions}`;
		// With a local clone the changes open in a diff editor tab; without one, the Code tab shows them.
		const canDiff = !!this.cloneFolder();
		setAgentTooltip(files, canDiff ? localize('voltPr.openDiff', "Open in Diff Editor") : localize('voltPr.showCode', "Show the changes"));
		this.onClick(files, () => canDiff ? this.openDiff(pr) : this.showTab('code'));

		const tabbar = append(this.header, $('.volt-pr-tabbar'));
		// Text tabs sharing one underline, which slides to the open one. In a narrow view they scroll
		// sideways in VS Code's scrollable element, as editor tabs do (the wheel scrolls them too).
		const tabsHost = append(tabbar, $('.volt-pr-tabs-host'));
		const tabs = append(tabsHost, $('.volt-pr-tabs'));
		tabs.setAttribute('role', 'tablist');
		let open: HTMLButtonElement | undefined;
		// Counts after the labels, as VS Code's panel tabs carry them (Problems 3).
		const commentCount = pr.conversation.length + pr.threads.reduce((sum, thread) => sum + thread.comments.length, 0);
		const failingChecks = pr.checkRuns.filter(check => check.state === 'failure').length;
		const badges: Partial<Record<Tab, { count: number; tone?: 'error'; title: string }>> = {
			code: { count: pr.changedFiles, title: localize('voltPr.tab.filesBadge', "{0} changed files", pr.changedFiles) },
			...(commentCount ? { timeline: { count: commentCount, title: localize('voltPr.tab.commentsBadge', "{0} comments", commentCount) } } : {}),
			...(failingChecks ? { tests: { count: failingChecks, tone: 'error' as const, title: localize('voltPr.tab.failingBadge', "{0} failing checks", failingChecks) } } : {}),
		};
		for (const tab of [
			{ id: 'summary' as const, label: localize('voltPr.tab.summary', "Summary") },
			{ id: 'code' as const, label: localize('voltPr.tab.code', "Code") },
			{ id: 'timeline' as const, label: localize('voltPr.tab.timeline', "Timeline") },
			{ id: 'ai' as const, label: localize('voltPr.tab.ai', "AI Summary") },
			{ id: 'visualizer' as const, label: localize('voltPr.tab.visualizer', "Visualizer") },
			{ id: 'tests' as const, label: localize('voltPr.tab.tests', "Tests") },
		]) {
			const button = append(tabs, $('button.volt-pr-tab')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-selected', String(this.tab === tab.id));
			button.classList.toggle('active', this.tab === tab.id);
			append(button, $('span.volt-pr-tab-label')).textContent = tab.label;
			if (tab.id === 'tests') {
				this.testsTabMark = append(button, $('span.volt-pr-tab-running'));
				this.syncTestsTabMark();
			}
			const badge = badges[tab.id];
			if (badge && badge.count > 0) {
				const count = append(button, $(`span.volt-pr-tab-badge${badge.tone ? `.${badge.tone}` : ''}`));
				count.textContent = badge.count > 99 ? '99+' : String(badge.count);
				count.title = badge.title;
				button.setAttribute('aria-label', `${tab.label}, ${badge.title}`);
			}
			// A press must not leave the focus ring on the tab.
			this.renderStore.add(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
			this.onClick(button, () => this.showTab(tab.id));
			if (this.tab === tab.id) {
				open = button;
			}
		}
		const tabsScroll = this.renderStore.add(new DomScrollableElement(tabs, {
			horizontal: ScrollbarVisibility.Auto,
			vertical: ScrollbarVisibility.Hidden,
			horizontalScrollbarSize: 3,
			scrollYToX: true,
			useShadows: false,
		}));
		tabsHost.appendChild(tabsScroll.getDomNode());
		tabsScroll.scanDomNode();
		const keepOpenTabInView = () => {
			if (!open) {
				return;
			}
			const left = tabsScroll.getScrollPosition().scrollLeft;
			const width = tabs.clientWidth;
			const start = open.offsetLeft - 8;
			const end = open.offsetLeft + open.offsetWidth + 8;
			if (start < left) {
				tabsScroll.setScrollPosition({ scrollLeft: Math.max(0, start) });
			} else if (end > left + width) {
				tabsScroll.setScrollPosition({ scrollLeft: end - width });
			}
		};
		tabsScroll.setScrollPosition({ scrollLeft: this.tabsScrollLeft });
		keepOpenTabInView();
		this.renderStore.add(tabsScroll.onScroll(e => this.tabsScrollLeft = e.scrollLeft));
		const tabsResize = new (getWindow(tabbar).ResizeObserver)(() => {
			tabsScroll.scanDomNode();
			keepOpenTabInView();
		});
		tabsResize.observe(tabsHost);
		this.renderStore.add(toDisposable(() => tabsResize.disconnect()));
		const underline = append(tabs, $('span.volt-pr-tab-underline'));
		if (open) {
			const to = { tab: this.tab, left: open.offsetLeft, width: open.offsetWidth };
			const from = this.tabUnderline && this.tabUnderline.tab !== to.tab ? this.tabUnderline : undefined;
			const place = (at: { readonly left: number; readonly width: number }) => {
				underline.style.width = `${at.width}px`;
				underline.style.transform = `translateX(${at.left}px)`;
			};
			if (from && to.width > 0) {
				// The header was drawn again: start where the underline was, then let it slide.
				underline.classList.add('still');
				place(from);
				void underline.offsetWidth;
				underline.classList.remove('still');
			}
			place(to);
			if (to.width > 0) {
				this.tabUnderline = to;
			}
		}
		append(tabbar, $('.volt-pr-spacer'));
		const aside = append(tabbar, $('.volt-pr-tabbar-aside'));
		if (this.tab === 'summary') {
			this.renderChecksSummary(aside, pr);
		} else if (this.tab === 'timeline') {
			const comments = pr.conversation.length + pr.threads.reduce((sum, thread) => sum + thread.comments.length, 0);
			const stat = append(aside, $('span.volt-pr-tabbar-stat'));
			stat.appendChild(renderIcon(Codicon.comment));
			append(stat, $('span')).textContent = String(comments);
			append(aside, $('span.volt-pr-dot')).textContent = '·';
			const commits = append(aside, $('span.volt-pr-tabbar-stat'));
			commits.appendChild(renderIcon(Codicon.gitCommit));
			append(commits, $('span')).textContent = String(pr.commits.length);
			this.orderToggle(aside, this.timelineOrder, order => {
				this.timelineOrder = order;
				this.render();
			});
		} else if (this.tab === 'ai') {
			this.renderAiAside(aside, pr);
		}
		{
			// Deep Dive: a chat on the right that knows this pull request, its files and its diff.
			const dive = this.button(aside, localize('voltPr.deepDive', "Deep Dive"), () => this.toggleDeepDive(), 'secondary', Codicon.telescope);
			dive.classList.add('volt-pr-dive-button');
			dive.classList.toggle('active', this.deepDive.isOpen);
			dive.setAttribute('aria-pressed', String(this.deepDive.isOpen));
			setAgentTooltip(dive, localize('voltPr.deepDiveTip', "Review this pull request with an agent that knows its files and changes"));
		}
	}

	private showTab(tab: Tab): void {
		if (this.tab === tab) {
			return;
		}
		this.tab = tab;
		if (tab === 'tests') {
			this.testsView?.openAtAgent();
		}
		this.render();
		this.body.scrollTop = 0;
	}

	/** A branch name that copies itself; the base gets T3 Code's ⚠ when it moved on (Update Branch). */
	private branchName(parent: HTMLElement, name: string, behind?: IVoltPullRequestDetail): void {
		const chip = append(parent, $('button.volt-pr-branch')) as HTMLButtonElement;
		chip.type = 'button';
		append(chip, $('span')).textContent = name;
		setAgentTooltip(chip, localize('voltPr.copyBranch', "Copy branch name"));
		this.onClick(chip, () => this.copy(name, localize('voltPr.copiedBranch', "Copied {0}", name)));
		if (!behind) {
			return;
		}
		chip.classList.add('behind');
		const warn = append(parent, $('button.volt-pr-behind')) as HTMLButtonElement;
		warn.type = 'button';
		warn.appendChild(renderIcon(Codicon.warning));
		const tip = localize('voltPr.behindTip', "{0} has commits this branch does not. Update it.", name);
		warn.setAttribute('aria-label', tip);
		setAgentTooltip(warn, tip);
		this.onClick(warn, () => {
			showVoltMenu<boolean>(this.contextViewService, {
				anchor: warn,
				ariaLabel: localize('voltPr.updateOptions', "Update Branch"),
				width: 240,
				sections: [{
					id: 'update', title: localize('voltPr.behindTitle', "Out of date with {0}", name), items: [
						{ id: 'merge', label: localize('voltPr.updateMerge', "Update Branch"), icon: Codicon.gitMerge, data: false },
						{ id: 'rebase', label: localize('voltPr.updateRebase', "Update with Rebase"), icon: Codicon.sync, data: true },
					],
				}],
				onPick: item => this.updateBranch(behind, item.data),
			});
		});
	}

	/** "1 of 2 failing", "2 passing", "Running" or "No checks reported": opens the Checks section. */
	private renderChecksSummary(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const checks = pr.checks;
		const button = append(parent, $(`button.volt-pr-checks-summary.check-${checks.state}`)) as HTMLButtonElement;
		button.type = 'button';
		iconSpan(button, checks.state === 'pending' ? ThemeIcon.modify(Codicon.loading, 'spin') : checks.state === 'none' ? Codicon.circleLarge : checkIcon(checks.state), `check-${checks.state}`);
		const counted = checks.passed + checks.failed + checks.pending;
		const full = checks.state === 'none' ? localize('voltPr.noChecksReported', "No checks reported")
			: checks.state === 'failure' ? localize('voltPr.checksFailing', "{0} of {1} failing", checks.failed, counted)
				: checks.state === 'pending' ? localize('voltPr.checksRunning', "{0} of {1} running", checks.pending, counted)
					: checks.passed === 1 ? localize('voltPr.checkPassing', "1 check passing") : localize('voltPr.checksPassing', "{0} checks passing", checks.passed);
		// A narrow view shows the short form ("1/3", "2"), so the tabs keep their room.
		append(button, $('span.volt-pr-checks-full')).textContent = full;
		append(button, $('span.volt-pr-checks-short')).textContent = checks.state === 'none' ? ''
			: checks.state === 'failure' ? `${checks.failed}/${counted}`
				: checks.state === 'pending' ? `${checks.pending}/${counted}`
					: String(checks.passed);
		setAgentTooltip(button, full);
		if (checks.state === 'none') {
			button.disabled = true;
			return;
		}
		this.onClick(button, () => this.revealSection('checks'));
	}

	/** Summary with the section unfolded and scrolled to: from the header's checks and commit counts. */
	private revealSection(id: 'checks' | 'commits'): void {
		this.folded.delete(id);
		this.tab = 'summary';
		this.render();
		this.body.querySelector(`.volt-pr-fold-section.${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
	}

	/** The stack this pull request sits in, from the chat's links: position and the other layers. */
	private renderStackPill(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const sessionId = this.sessionId;
		if (!sessionId) {
			return;
		}
		const chains = resolveChains(this.pullRequests.links(sessionId).filter(link => link.source !== 'dismissed'));
		const chain = chains.find(candidate => candidate.length > 1 && candidate.some(link => link.key === pr.key));
		if (!chain) {
			return;
		}
		const position = chain.findIndex(link => link.key === pr.key) + 1;
		const pill = append(parent, $('button.volt-pr-pill')) as HTMLButtonElement;
		pill.type = 'button';
		pill.appendChild(renderIcon(Codicon.layers));
		const label = localize('voltPr.stack', "Stack {0}/{1}", position, chain.length);
		append(pill, $('span')).textContent = label;
		append(pill, renderIcon(Codicon.chevronDown)).classList.add('chevron');
		pill.setAttribute('aria-label', label);
		setAgentTooltip(pill, label);
		this.onClick(pill, () => {
			type Pick = { kind: 'open'; link: IAgentPrLink } | { kind: 'rebase' } | { kind: 'merge' };
			const layers: IVoltMenuItem<Pick>[] = [...chain].reverse().map(link => ({
				id: link.key,
				label: `#${link.number} ${link.snapshot?.title ?? ''}`,
				description: link.snapshot ? `${link.snapshot.baseRefName} ← ${link.snapshot.headRefName}` : undefined,
				icon: link.snapshot ? prStateIcon(link.snapshot.state) : Codicon.gitPullRequest,
				checked: link.key === pr.key,
				data: { kind: 'open', link },
			}));
			const open = chain.filter(link => isOpenState(link.snapshot?.state));
			showVoltMenu<Pick>(this.contextViewService, {
				anchor: pill,
				ariaLabel: localize('voltPr.stackMenu', "Stack"),
				width: 360,
				sections: [
					{ id: 'layers', title: localize('voltPr.stackLayers', "Layers, top first"), items: layers },
					{
						id: 'actions', items: [
							{ id: 'rebase', label: localize('voltPr.rebaseStack', "Update Branches on GitHub ({0})", open.length), icon: Codicon.sync, disabled: !open.length, data: { kind: 'rebase' } },
							{ id: 'merge', label: localize('voltPr.mergeStack', "Merge Stack up to #{0}", pr.number), icon: Codicon.gitMerge, disabled: !isOpenState(pr.state), data: { kind: 'merge' } },
						],
					},
				],
				onPick: item => {
					const pick = item.data;
					if (pick.kind === 'open') {
						if (pick.link.key !== pr.key) {
							void this.instantiationService.invokeFunction(accessor => openPullRequest(accessor, { kind: 'pr', repo: pick.link.repo, number: pick.link.number }, sessionId));
						}
					} else if (pick.kind === 'rebase') {
						void this.rebaseStack(open);
					} else {
						void this.mergeStack(chain.slice(0, position), pr);
					}
				},
			});
		});
	}

	/** The stack this branch sits in, read from the chat's folder: layers top first, each with its pull request. */
	private renderStack(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const sessionId = this.sessionId;
		const folder = sessionId ? this.pullRequests.folderFor(sessionId) : undefined;
		const view = this.stackView;
		if (!sessionId || !folder || !view || view.stack.current !== pr.headRefName) {
			return;
		}
		const checkedOut = view.checkedOut === pr.headRefName;
		const layers = [...view.layers].reverse();
		if (!layers.length && !checkedOut) {
			return;
		}
		const section = this.foldSection(parent, 'stack', layers.length ? localize('voltPr.stackCount', "Stack ({0})", layers.length) : localize('voltPr.stackTitle', "Stack"), header => {
			if (layers.length) {
				this.button(header, localize('voltPr.restackShort', "Restack"), () => void this.restackStack(folder, pr.headRefName), 'ghost', Codicon.sync);
			}
			if (checkedOut) {
				this.button(header, localize('voltPr.stackNewShort', "Stack Branch"), () => void this.stackNewBranch(folder), 'ghost', Codicon.layers);
			}
		});
		if (!section) {
			return;
		}
		if (!layers.length) {
			section.appendChild(renderIcon(Codicon.layers));
			append(section, $('span.muted')).textContent = localize('voltPr.notStacked', "Not stacked. Stack Branch adds a layer on top of this branch, and its pull request targets this branch.");
			return;
		}
		const list = append(section, $('ol.volt-pr-stack'));
		for (const { layer, pullRequest } of layers) {
			const row = append(list, $('li.volt-pr-stack-layer'));
			row.classList.toggle('current', layer.branch === pr.headRefName);
			row.appendChild(renderIcon(pullRequest ? prStateIcon(pullRequest.state) : Codicon.gitBranch));
			append(row, $('span.volt-pr-stack-name')).textContent = pullRequest ? `#${pullRequest.number} ${pullRequest.title}` : layer.branch;
			append(row, $('span.muted')).textContent = `← ${layer.parent}`;
			const chips = append(row, $('span.volt-pr-stack-chips'));
			const chip = (label: string, warning: boolean) => {
				append(chips, $(warning ? 'span.volt-pr-stack-chip.warning' : 'span.volt-pr-stack-chip')).textContent = label;
			};
			if (layer.needsRestack) {
				chip(localize('voltPr.stackNeedsRestack', "needs restack"), true);
			}
			if (layer.dirty) {
				chip(localize('voltPr.stackDirty', "uncommitted changes"), true);
			}
			if (layer.rebaseInProgress) {
				chip(localize('voltPr.stackRebasing', "rebase waiting"), true);
			}
			if (layer.unpushed) {
				chip(localize('voltPr.stackUnpushed', "not pushed"), false);
			}
			if (pullRequest && pullRequest.baseRefName !== layer.parent) {
				chip(localize('voltPr.stackRetarget', "base is {0}", pullRequest.baseRefName), true);
			}
			if (pullRequest && pullRequest.number !== pr.number) {
				this.onClick(row, () => void this.instantiationService.invokeFunction(accessor => openPullRequest(accessor, { kind: 'pr', repo: pullRequest.repo, number: pullRequest.number }, sessionId)));
			}
		}
	}

	private async readStack(branch: string): Promise<void> {
		const sessionId = this.sessionId;
		const folder = sessionId ? this.pullRequests.folderFor(sessionId) : undefined;
		if (!folder) {
			return;
		}
		this.stackView = await this.pullRequests.stack(folder, branch).catch(() => undefined);
		this.renderSoon();
	}

	private async restackStack(folder: string, branch: string): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('voltPr.confirmRestack', "Restack the stack?"),
			detail: localize('voltPr.confirmRestackDetail', "Each layer above a parent that changed moves onto it. The moved layers are pushed with --force-with-lease, and nothing else is rewritten."),
			primaryButton: localize('voltPr.restackButton', "Restack"),
		});
		if (!confirmed) {
			return;
		}
		await this.run(localize('voltPr.restackBusy', "Restacking the stack…"), async () => {
			const outcome = await this.pullRequests.restack(folder, branch, false);
			if (outcome.stopped) {
				this.notificationService.warn(localize('voltPr.restackStopped', "Restack stopped at {0}: {1}", outcome.stopped.branch, outcome.stopped.message));
			} else if (outcome.pushFailures.length) {
				this.notificationService.warn(localize('voltPr.restackPushFailed', "Restacked locally, but the remote refused {0} push(es) because someone else pushed. Pull, then restack again.", outcome.pushFailures.length));
			} else {
				this.notificationService.info(outcome.restacked.length ? localize('voltPr.restacked', "Restacked {0} layer(s) and pushed them.", outcome.restacked.length) : localize('voltPr.restackUpToDate', "The stack is up to date."));
			}
		});
	}

	private async stackNewBranch(folder: string): Promise<void> {
		const title = await this.quickInputService.input({
			prompt: localize('voltPr.stackTitlePrompt', "Name the new layer"),
			placeHolder: localize('voltPr.stackTitleHint', "What this change does. It becomes the branch name."),
		});
		if (!title?.trim()) {
			return;
		}
		await this.run(localize('voltPr.stackBusy', "Stacking a branch…"), async () => {
			const made = await this.pullRequests.stackNewBranch(folder, title.trim());
			this.notificationService.info(localize('voltPr.stacked', "Checked out {0} on top of {1}. Commit, then open its pull request against {1}.", made.branch, made.parent));
		});
	}

	private renderWatchToggle(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		if (!isOpenState(pr.state) || !this.sessionId) {
			return;
		}
		const watching = !!this.link?.watch;
		const toggle = append(parent, $('button.volt-pr-pill.watch')) as HTMLButtonElement;
		toggle.type = 'button';
		toggle.classList.toggle('active', watching);
		toggle.setAttribute('aria-pressed', String(watching));
		toggle.appendChild(renderIcon(watching ? Codicon.eye : Codicon.eyeClosed));
		append(toggle, $('span')).textContent = watching ? localize('voltPr.watching', "Watching") : localize('voltPr.watch', "Watch");
		setAgentTooltip(toggle, watching
			? localize('voltPr.watchingTip', "The chat's agent wakes up when checks fail, a review comes in or the branch conflicts. Click to stop.")
			: localize('voltPr.watchTip', "Wake the chat's agent when checks fail, a review comes in or the branch conflicts"));
		this.onClick(toggle, () => this.toggleWatch(pr));
	}

	private async toggleWatch(pr: IVoltPullRequestDetail): Promise<void> {
		const sessionId = this.sessionId;
		if (!sessionId) {
			return;
		}
		if (this.link?.watch) {
			this.pullRequests.unwatch(sessionId, pr.key);
			return;
		}
		await this.run(localize('voltPr.watchBusy', "Watching…"), async () => {
			if (!this.link) {
				await this.pullRequests.link(sessionId, { repo: pr.repo, number: pr.number }, 'manual');
			}
			await this.pullRequests.watch(sessionId, pr.key);
		}, false);
	}

	/**
	 * T3 Code's one primary control: Merged / Closed badges, Resolve Conflicts, Ready for Review, the
	 * armed auto-merge badge, Auto-merge (method) while checks run, or Merge with the method.
	 */
	private renderPrimary(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		if (pr.state === 'merged' || pr.state === 'closed') {
			const badge = append(parent, $(`span.volt-pr-state-badge.state-${pr.state}`));
			badge.appendChild(renderIcon(prStateIcon(pr.state)));
			append(badge, $('span')).textContent = pr.state === 'merged' ? localize('voltPr.state.merged', "Merged") : localize('voltPr.state.closed', "Closed");
			return;
		}
		const action = primaryAction(pr);
		if (action === 'ready') {
			this.button(parent, localize('voltPr.ready', "Ready for Review"), () => this.run(localize('voltPr.readyBusy', "Marking ready…"), () => this.pullRequests.api.setDraft({ repo: pr.repo, number: pr.number, draft: false })), 'primary', Codicon.eye);
			return;
		}
		if (action === 'resolveConflicts') {
			const resolve = this.button(parent, localize('voltPr.resolveConflicts', "Resolve Conflicts"), () => this.resolveConflicts(pr), 'danger', Codicon.warning);
			setAgentTooltip(resolve, localize('voltPr.resolveTipNewChat', "Start a new chat that merges {0} in and resolves the conflicts", pr.baseRefName));
			return;
		}
		if (action === 'autoMergeArmed') {
			const armed = this.button(parent, localize('voltPr.autoArmed', "Auto-merge On"), () => this.run(localize('voltPr.autoOffBusy', "Turning off auto-merge…"), () => this.pullRequests.api.cancelAutoMerge({ repo: pr.repo, number: pr.number })), 'armed', Codicon.clock);
			setAgentTooltip(armed, localize('voltPr.autoArmedTip', "It merges once checks pass and reviews allow. Click to turn auto-merge off."));
			return;
		}
		const method = this.mergeMethod(pr);
		const split = append(parent, $('.volt-pr-split'));
		const auto = action === 'autoMerge';
		const label = auto ? localize('voltPr.autoMergeMethod', "Auto-merge ({0})", MERGE_METHOD_NAMES[method]) : MERGE_LABELS[method];
		const main = this.button(split, label, async e => {
			const quick = !!(e as MouseEvent | undefined)?.shiftKey;
			await this.merge(pr, method, auto, quick);
		}, 'primary', Codicon.gitMerge);
		main.disabled = !pr.viewerCanMerge || !!this.busy;
		this.mergeButton = { button: main, icon: Codicon.gitMerge, label, enabled: pr.viewerCanMerge };
		this.syncMergeButton();
		setAgentTooltip(main, auto
			? localize('voltPr.autoTip', "Merge with {0} once checks pass and reviews allow", MERGE_METHOD_NAMES[method])
			: localize('voltPr.mergeTip', "{0} into {1}. Hold Shift to skip the confirmation.", MERGE_LABELS[method], pr.baseRefName));
		const chevron = this.iconButton(split, Codicon.chevronDown, localize('voltPr.mergeOptions', "Merge Options"), button => this.showMergeMenu(button, pr));
		chevron.classList.add('primary');
	}

	private mergeMethod(pr: IVoltPullRequestDetail): VoltPrMergeMethod {
		return resolveMergeMethod(pr.mergeOptions, this.pullRequests.lastMergeMethod(pr.repo));
	}

	private showMergeMenu(anchor: HTMLElement, pr: IVoltPullRequestDetail): void {
		type Pick = { kind: 'method'; method: VoltPrMergeMethod } | { kind: 'deleteBranch' } | { kind: 'auto' } | { kind: 'mergeNow' };
		const current = this.mergeMethod(pr);
		const deleteBranch = this.deleteBranch ?? pr.mergeOptions.deleteBranchOnMerge;
		const methods = (['squash', 'merge', 'rebase'] as const).filter(method => pr.mergeOptions[method]).map((method): IVoltMenuItem<Pick> => ({
			id: method,
			label: MERGE_LABELS[method],
			checked: method === current,
			data: { kind: 'method', method },
		}));
		const extra: IVoltMenuItem<Pick>[] = [
			{ id: 'delete', label: localize('voltPr.deleteBranch', "Delete Branch After Merge"), checked: deleteBranch, disabled: pr.crossRepository, data: { kind: 'deleteBranch' } },
		];
		if (pr.mergeOptions.autoMergeAllowed && !pr.autoMerge && primaryAction(pr) !== 'autoMerge') {
			extra.push({ id: 'auto', label: localize('voltPr.enableAutoItem', "Enable Auto-merge"), icon: Codicon.clock, data: { kind: 'auto' } });
		}
		if (primaryAction(pr) === 'autoMerge') {
			extra.push({ id: 'now', label: localize('voltPr.mergeNow', "Merge Now"), icon: Codicon.gitMerge, data: { kind: 'mergeNow' } });
		}
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			ariaLabel: localize('voltPr.mergeOptions', "Merge Options"),
			width: 260,
			sections: [{ id: 'methods', title: localize('voltPr.mergeMethod', "Merge method"), items: methods }, { id: 'extra', items: extra }],
			onPick: item => {
				const pick = item.data;
				switch (pick.kind) {
					case 'method':
						this.pullRequests.rememberMergeMethod(pr.repo, pick.method);
						this.render();
						return;
					case 'deleteBranch':
						this.deleteBranch = !deleteBranch;
						return;
					case 'auto':
						return this.merge(pr, current, true, false);
					case 'mergeNow':
						return this.merge(pr, current, false, false);
				}
			},
		});
	}

	/** T3 Code's ⋯ menu: the chat, the agent, the branch, the link, and close or reopen. */
	private showMoreMenu(anchor: HTMLElement, pr: IVoltPullRequestDetail): void {
		type Pick = () => unknown;
		const sessionId = this.sessionId;
		const link = this.link;
		const open = isOpenState(pr.state);
		const chat: IVoltMenuItem<Pick>[] = [];
		if (sessionId) {
			chat.push(link
				? { id: 'unlink', label: localize('voltPr.unlink', "Unlink from This Chat"), icon: Codicon.close, data: () => this.pullRequests.unlink(sessionId, pr.key) }
				: { id: 'link', label: localize('voltPr.link', "Link to This Chat"), icon: Codicon.link, data: () => this.run(localize('voltPr.linkBusy', "Linking…"), () => this.pullRequests.link(sessionId, { repo: pr.repo, number: pr.number }, 'manual'), false) });
		}
		chat.push({ id: 'refresh', label: localize('voltPr.refresh', "Refresh"), icon: Codicon.refresh, data: () => this.load(true) });
		const agent: IVoltMenuItem<Pick>[] = [
			{ id: 'ask', label: localize('voltPr.ask', "Ask a Question"), subtitle: localize('voltPr.askSubtitle', "Opens the review chat beside the pull request."), icon: Codicon.commentDiscussion, data: () => this.openDeepDive({ text: buildAskPrompt(pr) }) },
			{ id: 'explain', label: localize('voltPr.explain', "Explain This PR"), subtitle: localize('voltPr.explainSubtitle', "A walk through the diff and what to read closely."), icon: Codicon.telescope, data: () => this.openDeepDive({ text: buildExplainPrompt(pr), send: true }) },
		];
		if (pr.checks.failed && open) {
			agent.push({ id: 'fixChecks', label: localize('voltPr.fixChecks', "Fix Failing Checks"), icon: Codicon.wrench, data: () => this.toAgent(buildFixChecksPrompt(pr, pr.checkRuns.filter(check => check.state === 'failure'))) });
		}
		const unresolved = pr.threads.filter(thread => !thread.resolved);
		if (unresolved.length && open) {
			agent.push({ id: 'fixFindings', label: localize('voltPr.fixFindings', "Fix Review Findings ({0})", unresolved.length), icon: Codicon.wrench, data: () => this.toAgent(unresolved.map(thread => buildFixThreadPrompt(pr, { path: thread.path, line: thread.line, diffHunk: thread.comments[0]?.diffHunk, comments: thread.comments })).join('\n\n---\n\n')) });
		}
		const branch: IVoltMenuItem<Pick>[] = [];
		if (open) {
			if (pr.state === 'draft') {
				branch.push({ id: 'ready', label: localize('voltPr.ready', "Ready for Review"), icon: Codicon.eye, data: () => this.run(localize('voltPr.readyBusy', "Marking ready…"), () => this.pullRequests.api.setDraft({ repo: pr.repo, number: pr.number, draft: false })) });
			} else {
				branch.push({ id: 'draft', label: localize('voltPr.toDraft', "Convert to Draft"), icon: Codicon.gitPullRequestDraft, data: () => this.run(localize('voltPr.draftBusy', "Converting…"), () => this.pullRequests.api.setDraft({ repo: pr.repo, number: pr.number, draft: true })) });
			}
			if (primaryAction(pr) !== 'autoMerge' && primaryAction(pr) !== 'resolveConflicts') {
				branch.push({ id: 'mergeNow', label: localize('voltPr.mergeNow', "Merge Now"), icon: Codicon.gitMerge, disabled: !pr.viewerCanMerge || pr.state === 'draft', data: () => this.merge(pr, this.mergeMethod(pr), false, false) });
			}
			if (pr.autoMerge) {
				branch.push({ id: 'autoOff', label: localize('voltPr.disableAuto', "Disable Auto-merge"), icon: Codicon.clock, data: () => this.run(localize('voltPr.autoOffBusy', "Turning off auto-merge…"), () => this.pullRequests.api.cancelAutoMerge({ repo: pr.repo, number: pr.number })) });
			} else if (pr.mergeOptions.autoMergeAllowed) {
				branch.push({ id: 'autoOn', label: localize('voltPr.enableAutoItem', "Enable Auto-merge"), icon: Codicon.clock, data: () => this.merge(pr, this.mergeMethod(pr), true, false) });
			}
			branch.push(
				{ id: 'updateMerge', label: localize('voltPr.updateMerge', "Update Branch"), icon: Codicon.gitMerge, disabled: pr.mergeState !== 'behind' && pr.mergeState !== 'unknown', data: () => this.updateBranch(pr, false) },
				{ id: 'updateRebase', label: localize('voltPr.updateRebase', "Update with Rebase"), icon: Codicon.sync, disabled: pr.mergeState !== 'behind' && pr.mergeState !== 'unknown', data: () => this.updateBranch(pr, true) },
			);
			if (pr.checks.failed) {
				branch.push({ id: 'rerun', label: localize('voltPr.rerun', "Re-run Failed Checks"), icon: Codicon.debugRerun, data: () => this.rerun(pr) });
			}
		}
		const general: IVoltMenuItem<Pick>[] = [
			...(pr.state !== 'merged' ? [{
				id: 'hostComment', label: localize('voltPr.hostComment', "Comment or Review on GitHub"), icon: Codicon.comment, data: () => {
					this.composeOpen = true;
					this.renderCompose(pr);
					this.composeSlot.querySelector<HTMLTextAreaElement>('textarea')?.focus();
				},
			}] : []),
			{ id: 'openHost', label: localize('voltPr.openOnHost', "Open on GitHub"), icon: Codicon.linkExternal, data: () => openOnHost(this.openerService, pr.url) },
			{ id: 'copyLink', label: localize('voltPr.copyLink', "Copy Link"), icon: Codicon.copy, data: () => this.copy(pr.url, localize('voltPr.copiedLink', "Copied the link")) },
			{ id: 'copyNumber', label: localize('voltPr.copyNumber', "Copy PR Number"), icon: Codicon.symbolNumeric, data: () => this.copy(`#${pr.number}`, localize('voltPr.copiedNumber', "Copied #{0}", pr.number)) },
		];
		const state: IVoltMenuItem<Pick>[] = open
			? [{ id: 'close', label: localize('voltPr.close', "Close Pull Request"), icon: Codicon.gitPullRequestClosed, data: () => this.setState(pr, 'closed', false) }]
			: pr.state === 'closed' ? [{ id: 'reopen', label: localize('voltPr.reopen', "Reopen Pull Request"), icon: Codicon.issueReopened, data: () => this.setState(pr, 'open', false) }] : [];
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			ariaLabel: localize('voltPr.more', "More Pull Request Actions"),
			width: 280,
			sections: [
				{ id: 'chat', items: chat },
				{ id: 'agent', title: localize('voltPr.withAgent', "With the agent"), items: agent },
				{ id: 'branch', items: branch },
				{ id: 'general', items: general },
				{ id: 'state', items: state },
			].filter(section => section.items.length),
			onPick: item => void item.data(),
		});
	}

	//#endregion

	//#region Summary

	/** The Summary tab, a part per section: a re-read or an edit draws only the sections it changed. */
	private renderSummary(pr: IVoltPullRequestDetail): void {
		const body = append(this.body, $('.volt-pr-summary'));
		this.part(body, 'summary:meta', host => {
			const meta = append(host, $('.volt-pr-meta-rows'));
			this.renderReviewers(meta, pr);
			this.renderLabels(meta, pr);
		});
		this.part(body, 'summary:notice', host => this.renderMergeNotice(host, pr));
		this.part(body, 'summary:stack', host => this.renderStack(host, pr));
		this.part(body, 'summary:description', host => {
			const description = this.foldSection(host, 'description', localize('voltPr.description', "Description"));
			if (description) {
				const text = append(description, $('.volt-pr-markdown'));
				if (pr.body.trim()) {
					this.markdown(text, pr.body);
				} else {
					text.classList.add('muted');
					text.textContent = localize('voltPr.noDescription', "No description.");
				}
			}
		});
		this.part(body, 'summary:commits', host => this.renderCommits(host, pr), () => JSON.stringify([this.folded.has('commits'), pr.repo.host, pr.commits]));
		this.part(body, 'summary:checks', host => {
			const checks = this.foldSection(host, 'checks', localize('voltPr.checksTitle', "Checks"), header => {
				const failing = pr.checkRuns.filter(check => check.state === 'failure');
				if (failing.length && isOpenState(pr.state)) {
					this.button(header, localize('voltPr.rerunShort', "Re-run Failed"), () => this.rerun(pr), 'ghost', Codicon.debugRerun);
				}
			}, pr.checkRuns.length || undefined);
			if (checks) {
				this.renderChecks(checks, pr);
			}
		}, () => JSON.stringify([this.folded.has('checks'), pr.state, pr.title, pr.headRefName, pr.checkRuns]));
		this.part(body, 'summary:review', host => this.renderAutoReview(host, pr));
		this.part(body, 'summary:comments', host => this.renderComments(host, pr));
	}

	private renderComments(body: HTMLElement, pr: IVoltPullRequestDetail): void {
		const items = this.commentItems(pr);
		const redraw = this.redrawer();
		const comments = this.foldSection(body, 'comments', localize('voltPr.commentsTitle', "Comments"), header => {
			this.orderToggle(header, this.commentOrder, order => {
				this.commentOrder = order;
				redraw();
			});
		}, items.length);
		if (comments) {
			if (!items.length) {
				append(comments, $('.muted.volt-pr-empty')).textContent = localize('voltPr.noComments', "No comments yet.");
			}
			const ordered = this.commentOrder === 'newest' ? [...items].reverse() : items;
			for (const item of ordered) {
				switch (item.kind) {
					case 'comment': this.renderComment(comments, item.comment, item.comment.author.bot); break;
					case 'review': this.renderReview(comments, item.review); break;
					case 'thread': this.renderThread(comments, pr, item.thread); break;
				}
			}
		}
	}

	/** Conflicts and a base that moved on need someone to act: a line above the description says so. */
	private renderMergeNotice(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		if (!isOpenState(pr.state)) {
			return;
		}
		const notice = (kind: string, icon: ThemeIcon, title: string, detail: string) => {
			const row = append(parent, $(`.volt-pr-notice.titled${kind}`));
			append(row, $('span.volt-pr-notice-icon')).appendChild(renderIcon(icon));
			const text = append(row, $('span.volt-pr-notice-text'));
			append(text, $('span.volt-pr-notice-title')).textContent = title;
			append(text, $('span.volt-pr-notice-detail')).textContent = detail;
		};
		if (pr.mergeable === 'conflicting') {
			notice('.danger', Codicon.gitMerge, localize('voltPr.conflictsTitle', "Merge conflicts"), localize('voltPr.conflictsDetail', "This branch changes the same lines as {0}. Resolve the conflicts before it can merge.", pr.baseRefName));
		} else if (pr.mergeState === 'blocked' && pr.reviewDecision === 'reviewRequired') {
			notice('', Codicon.gitPullRequestReviewer, localize('voltPr.reviewNeededTitle', "Review required"), pr.reviewRequests.length
				? localize('voltPr.waitingOnNotice', "Waiting on a review from {0}.", pr.reviewRequests.join(', '))
				: localize('voltPr.needsApprovalNotice', "At least one approving review is required to merge."));
		} else if (pr.autoMerge) {
			notice('.armed', Codicon.clock, localize('voltPr.autoOnTitle', "Auto-merge is on"), localize('voltPr.autoOnDetail', "It merges once checks pass and reviews allow."));
		}
	}

	/** Bugbot-style findings of the automatic (or a manual) review of the pull request's head. */
	private renderAutoReview(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const key = prKey(pr.repo, pr.number);
		const record = this.reviews.record(key);
		const open = openFindingsSorted(record?.findings ?? []);
		const title = localize('voltPr.reviewTitle', "Review");
		const section = this.foldSection(parent, 'review', title, header => {
			if (open.length && this.configurationService.getValue<boolean>(AGENT_PR_POST_REVIEW_COMMENTS_SETTING) === true) {
				this.button(header, localize('voltPr.postReviewComments', "Post as Review Comments"), () => void this.run(localize('voltPr.postReviewBusy', "Posting…"), () => this.reviews.postFindings(key), false), 'ghost', Codicon.comment);
			}
			this.button(header, localize('voltPr.reviewNow', "Review Now"), () => void this.run(localize('voltPr.reviewNowBusy', "Reviewing…"), () => this.reviews.reviewNow(key), false), 'ghost', Codicon.search);
		}, open.length || undefined);
		if (!section) {
			return;
		}
		if (!record) {
			section.classList.add('volt-pr-review-empty');
			append(section, $('.muted')).textContent = localize('voltPr.reviewNone', "Not reviewed yet. Review Now checks this head; the volt.pullRequests.autoReview setting ({0}) reviews it when it changes.", this.configurationService.getValue<string>(AGENT_PR_AUTO_REVIEW_SETTING) ?? 'off');
			return;
		}
		if (record.state === 'running') {
			append(section, $('.muted')).textContent = localize('voltPr.reviewRunning', "Reviewing {0}…", record.headSha.slice(0, 7));
			return;
		}
		if (record.state === 'failed') {
			append(section, $('.volt-pr-review-error')).textContent = localize('voltPr.reviewFailed', "The review of {0} failed: {1}", record.headSha.slice(0, 7), record.error ?? '');
		}
		if (!open.length) {
			if (record.state === 'done') {
				append(section, $('.muted')).textContent = localize('voltPr.reviewClean', "No open findings on {0}.", record.headSha.slice(0, 7));
			}
			return;
		}
		const list = append(section, $('ul.volt-pr-review-findings'));
		for (const finding of open) {
			this.renderFinding(list, key, finding);
		}
	}

	private renderFinding(parent: HTMLElement, key: string, finding: IReviewFinding): void {
		const item = append(parent, $('li.volt-pr-review-finding'));
		item.classList.add(`severity-${finding.severity}`);
		const top = append(item, $('.volt-pr-review-top'));
		append(top, $(`span.volt-pr-review-severity.${finding.severity}`)).textContent = reviewSeverityLabel(finding.severity);
		const location = append(top, $('button.volt-pr-review-location')) as HTMLButtonElement;
		location.type = 'button';
		location.textContent = `${finding.file}:${finding.line}`;
		this.onClick(location, () => void this.openFindingFile(key, finding));
		append(item, $('.volt-pr-review-title')).textContent = finding.title;
		if (finding.explanation) {
			append(item, $('.volt-pr-review-explanation')).textContent = finding.explanation;
		}
		const actions = append(item, $('.volt-pr-review-actions'));
		this.button(actions, localize('voltPr.reviewFix', "Fix in Chat"), () => void this.run(localize('voltPr.reviewFixBusy', "Sending to the chat…"), () => this.reviews.fixInChat(key, finding), false), 'secondary', Codicon.wrench);
		this.button(actions, localize('voltPr.reviewDismiss', "Dismiss"), () => this.reviews.setDismissed(key, finding.id, true), 'ghost', Codicon.close);
	}

	private async openFindingFile(key: string, finding: IReviewFinding): Promise<void> {
		const chat = this.pullRequests.sessionsFor(key)[0];
		const folder = chat ? this.pullRequests.folderFor(chat) : undefined;
		if (!folder) {
			this.notificationService.info(localize('voltPr.reviewNoFolder', "Link the pull request to a chat in a project to open {0}.", finding.file));
			return;
		}
		await this.openerService.open(joinPath(URI.file(folder), finding.file), { fromUserGesture: true });
	}

	/** A collapsible section with a sticky header; returns its body, or undefined while folded. */
	private foldSection(parent: HTMLElement, id: string, title: string, extra?: (header: HTMLElement) => void, count?: number): HTMLElement | undefined {
		const section = append(parent, $(`.volt-pr-fold-section.${id}`));
		const folded = this.folded.has(id);
		section.classList.toggle('folded', folded);
		// A pane header as in VS Code's views: twistie, capitals, a count badge, actions at the end.
		// The whole row folds, apart from its own buttons.
		const header = append(section, $('.volt-pr-fold-header'));
		header.tabIndex = 0;
		header.setAttribute('role', 'button');
		header.setAttribute('aria-expanded', String(!folded));
		header.setAttribute('aria-label', count === undefined ? title : `${title} (${count})`);
		const toggle = append(header, $('span.volt-pr-fold-toggle'));
		toggle.appendChild(renderIcon(folded ? Codicon.chevronRight : Codicon.chevronDown));
		append(toggle, $('span.volt-pr-fold-title')).textContent = title;
		if (count !== undefined) {
			append(toggle, $('span.volt-pr-fold-count')).textContent = String(count);
		}
		const redraw = this.redrawer();
		const flip = () => {
			if (this.folded.has(id)) {
				this.folded.delete(id);
			} else {
				this.folded.add(id);
			}
			// Only this section: the rest of the page stays as it is.
			redraw();
		};
		const ownControl = (target: EventTarget | null) => isHTMLElement(target) && !!target.closest('button, a, input') && target.closest('button, a, input') !== header;
		this.renderStore.add(addDisposableListener(header, 'click', e => {
			if (!ownControl(e.target)) {
				flip();
			}
		}));
		this.renderStore.add(addDisposableListener(header, 'keydown', e => {
			if (e.target === header && (e.key === 'Enter' || e.key === ' ')) {
				e.preventDefault();
				flip();
			}
		}));
		append(header, $('.volt-pr-spacer'));
		if (!folded) {
			extra?.(header);
		}
		return folded ? undefined : append(section, $('.volt-pr-fold-body'));
	}

	private orderToggle(parent: HTMLElement, order: Order, set: (order: Order) => void): void {
		const button = append(parent, $('button.volt-pr-order')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(Codicon.arrowSwap));
		append(button, $('span')).textContent = order === 'newest' ? localize('voltPr.newestFirst', "Newest first") : localize('voltPr.oldestFirst', "Oldest first");
		this.onClick(button, () => set(order === 'newest' ? 'oldest' : 'newest'));
	}

	private renderChecks(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		if (!pr.checkRuns.length) {
			append(parent, $('.muted.volt-pr-empty')).textContent = localize('voltPr.noChecksRun', "No checks ran on the latest commit.");
			return;
		}
		const order: Record<IVoltPrCheck['state'], number> = { failure: 0, cancelled: 1, pending: 2, success: 3, neutral: 4, skipped: 5 };
		const checks = [...pr.checkRuns].sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
		this.renderStore.add(renderPrCheckList(this.instantiationService, parent, checks, {
			canFix: isOpenState(pr.state),
			fix: check => void this.toAgent(buildFixChecksPrompt(pr, [check])),
			open: check => check.url && void this.openerService.open(check.url),
			stateLabel: checkStateLabel,
		}));
	}

	/** The commits, newest first like the Code tab's picker, in one list that scrolls when the branch is long. */
	private renderCommits(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const count = pr.commits.length;
		const section = this.foldSection(parent, 'commits', localize('voltPr.commitsTitle', "Commits"), undefined, count || undefined);
		if (!section) {
			return;
		}
		if (!count) {
			append(section, $('.muted.volt-pr-empty')).textContent = localize('voltPr.noCommits', "No commits.");
			return;
		}
		this.renderStore.add(renderPrCommitList(this.instantiationService, section, [...pr.commits].reverse(), {
			host: pr.repo.host,
			open: commit => void this.revealCommit(commit.oid),
			showChanges: commit => {
				this.codeCommit = commit.oid;
				this.showTab('code');
			},
			copyId: commit => void this.copy(commit.oid, localize('voltPr.copiedSha', "Copied {0}", commit.oid.slice(0, 7))),
		}));
	}

	private renderReviewers(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const row = append(parent, $('.volt-pr-meta-row'));
		const label = append(row, $('.volt-pr-meta-label'));
		label.appendChild(renderIcon(Codicon.person));
		append(label, $('span')).textContent = localize('voltPr.reviewers', "Reviewers");
		const list = append(row, $('.volt-pr-meta-list'));
		const seen = new Set<string>();
		for (const review of pr.reviews) {
			if (seen.has(review.author)) {
				continue;
			}
			seen.add(review.author);
			const chip = append(list, $(`span.volt-pr-person.review-${review.state}`));
			avatar(chip, review.author, `https://${pr.repo.host === 'github.com' ? 'github.com' : pr.repo.host}/${review.author}.png`, 18);
			append(chip, $('span')).textContent = review.author;
			setAgentTooltip(chip, `${review.author}: ${review.state === 'approved' ? localize('voltPr.r.approved', "approved") : review.state === 'changesRequested' ? localize('voltPr.r.changes', "requested changes") : localize('voltPr.r.commented', "commented")}`);
		}
		for (const name of pr.reviewRequests) {
			if (seen.has(name)) {
				continue;
			}
			seen.add(name);
			const chip = append(list, $('span.volt-pr-person.review-requested'));
			chip.appendChild(renderIcon(name.includes('/') ? Codicon.organization : Codicon.person));
			append(chip, $('span')).textContent = name;
			setAgentTooltip(chip, localize('voltPr.r.pending', "{0}: review requested", name));
		}
		if (!seen.size) {
			append(list, $('span.muted')).textContent = localize('voltPr.noReviewers', "None");
		}
		if (isOpenState(pr.state) && pr.viewerCanUpdate) {
			this.iconButton(list, Codicon.edit, localize('voltPr.requestReview', "Request Review"), button => {
				showVoltMenu<string>(this.contextViewService, {
					anchor: button,
					ariaLabel: localize('voltPr.requestReview', "Request Review"),
					width: 280,
					search: { placeholder: localize('voltPr.reviewerPlaceholder', "GitHub username or org/team") },
					sections: [{ id: 'r', items: [{ id: 'ask', label: localize('voltPr.requestByName', "Request a reviewer…"), icon: Codicon.person, data: '', prompt: { placeholder: localize('voltPr.reviewerPlaceholder', "GitHub username or org/team"), validate: value => /^[\w.-]+(\/[\w.-]+)?$/.test(value.trim()) ? undefined : localize('voltPr.badLogin', "Enter a username, or org/team"), onSubmit: async value => this.run(localize('voltPr.requestBusy', "Requesting review…"), () => this.pullRequests.api.requestReviewers({ repo: pr.repo, number: pr.number, logins: [value.trim()] })) } }] }],
					onPick: () => undefined,
				});
			}).classList.add('volt-pr-add');
		}
	}

	private renderLabels(parent: HTMLElement, pr: IVoltPullRequestDetail): void {
		const row = append(parent, $('.volt-pr-meta-row'));
		const label = append(row, $('.volt-pr-meta-label'));
		label.appendChild(renderIcon(Codicon.tag));
		append(label, $('span')).textContent = localize('voltPr.labels', "Labels");
		const list = append(row, $('.volt-pr-meta-list'));
		for (const item of pr.labels) {
			this.labelChip(list, item.name, item.color);
		}
		if (!pr.labels.length) {
			append(list, $('span.muted')).textContent = localize('voltPr.noLabels', "None");
		}
		if (pr.viewerCanUpdate && pr.repoLabels.length) {
			this.iconButton(list, Codicon.edit, localize('voltPr.editLabels', "Edit Labels"), button => {
				const current = new Set(pr.labels.map(item => item.name));
				showVoltMenu<string>(this.contextViewService, {
					anchor: button,
					ariaLabel: localize('voltPr.editLabels', "Edit Labels"),
					width: 260,
					search: { placeholder: localize('voltPr.filterLabels', "Filter labels") },
					sections: [{ id: 'labels', items: pr.repoLabels.map(repoLabel => ({ id: repoLabel.name, label: repoLabel.name, checked: current.has(repoLabel.name), icon: () => colorDot(repoLabel.color), data: repoLabel.name })) }],
					onPick: item => {
						const name = item.data;
						const add = current.has(name) ? [] : [name];
						const remove = current.has(name) ? [name] : [];
						return this.run(localize('voltPr.labelBusy', "Updating labels…"), () => this.pullRequests.api.setLabels({ repo: pr.repo, number: pr.number, add, remove }));
					},
				});
			}).classList.add('volt-pr-add');
		}
	}

	private labelChip(parent: HTMLElement, name: string, color: string): void {
		const chip = append(parent, $('span.volt-pr-label'));
		const hex = /^[0-9a-f]{6}$/i.test(color) ? color : '888888';
		chip.style.setProperty('--volt-pr-label', `#${hex}`);
		append(chip, $('span.dot'));
		append(chip, $('span.name')).textContent = name;
	}

	/** Conversation comments, reviews with something to say, and review threads, oldest first. */
	private commentItems(pr: IVoltPullRequestDetail) {
		type Item = { at: number; kind: 'comment'; comment: IVoltPrComment } | { at: number; kind: 'review'; review: IVoltPrReview } | { at: number; kind: 'thread'; thread: IVoltPrReviewThread };
		const items: Item[] = [
			...pr.conversation.map(comment => ({ at: comment.createdAt, kind: 'comment' as const, comment })),
			...pr.reviewList.filter(review => review.body.trim() || review.state === 'approved' || review.state === 'changesRequested').map(review => ({ at: review.at, kind: 'review' as const, review })),
			...pr.threads.map(thread => ({ at: thread.comments[0]?.createdAt ?? 0, kind: 'thread' as const, thread })),
		];
		return items.sort((a, b) => a.at - b.at);
	}

	private renderComment(parent: HTMLElement, comment: IVoltPrComment, folded = false): HTMLElement {
		const card = append(parent, $('.volt-pr-comment'));
		const head = append(card, $('.volt-pr-comment-head'));
		avatar(head, comment.author.login, comment.author.avatarUrl);
		append(head, $('strong')).textContent = comment.author.login;
		if (comment.author.bot) {
			append(head, $('span.volt-pr-tag')).textContent = localize('voltPr.bot', "bot");
		}
		const time = append(head, $('a.volt-pr-time')) as HTMLAnchorElement;
		time.textContent = ago(comment.createdAt);
		time.href = comment.url;
		this.onClick(time, () => openOnHost(this.openerService, comment.url));
		const content = append(card, $('.volt-pr-markdown'));
		if (folded) {
			card.classList.add('folded');
			const show = this.linkButton(head, localize('voltPr.show', "Show"), () => {
				card.classList.remove('folded');
				show.remove();
				this.markdown(content, comment.body);
			});
		} else {
			this.markdown(content, comment.body);
		}
		return card;
	}

	private renderReview(parent: HTMLElement, review: IVoltPrReview): void {
		const card = append(parent, $(`.volt-pr-review.review-${review.state}`));
		const head = append(card, $('.volt-pr-comment-head'));
		iconSpan(head, review.state === 'approved' ? Codicon.passFilled : review.state === 'changesRequested' ? Codicon.diffModified : Codicon.eye, `review-${review.state}`);
		append(head, $('strong')).textContent = review.author.login;
		append(head, $('span')).textContent = reviewVerb(review.state);
		const time = append(head, $('a.volt-pr-time')) as HTMLAnchorElement;
		time.textContent = ago(review.at);
		time.href = review.url;
		this.onClick(time, () => openOnHost(this.openerService, review.url));
		if (review.body.trim()) {
			this.markdown(append(card, $('.volt-pr-markdown')), review.body);
		}
	}

	private renderThread(parent: HTMLElement, pr: IVoltPullRequestDetail, thread: IVoltPrReviewThread): void {
		const card = append(parent, $('.volt-pr-thread'));
		card.classList.toggle('resolved', thread.resolved);
		const head = append(card, $('.volt-pr-thread-head'));
		iconSpan(head, thread.resolved ? Codicon.passFilled : Codicon.commentUnresolved, thread.resolved ? 'thread-resolved' : 'thread-open');
		const file = append(head, $('button.volt-pr-thread-file')) as HTMLButtonElement;
		file.type = 'button';
		file.textContent = `${thread.path}${thread.line ? `:${thread.line}` : ''}`;
		setAgentTooltip(file, localize('voltPr.showInCode', "Show in the code"));
		this.onClick(file, () => this.revealInCode(thread.path));
		if (thread.outdated) {
			append(head, $('span.volt-pr-tag')).textContent = localize('voltPr.outdated', "outdated");
		}
		if (thread.resolved) {
			append(head, $('span.volt-pr-tag')).textContent = localize('voltPr.resolved', "resolved");
		}
		append(head, $('.volt-pr-spacer'));
		if (isOpenState(pr.state) && !thread.resolved) {
			this.button(head, localize('voltPr.fixThis', "Fix This"), () => this.toAgent(buildFixThreadPrompt(pr, { path: thread.path, line: thread.line, diffHunk: thread.comments[0]?.diffHunk, comments: thread.comments })), 'ghost', Codicon.sparkle);
		}
		if (thread.canResolve) {
			this.button(head, thread.resolved ? localize('voltPr.unresolve', "Unresolve") : localize('voltPr.resolveThread', "Resolve"), () => this.run(localize('voltPr.resolveBusy', "Updating thread…"), () => this.pullRequests.api.resolveThread({ repo: pr.repo, number: pr.number, threadId: thread.id, resolved: !thread.resolved })), 'ghost');
		}
		const contents = append(card, $('.volt-pr-thread-body'));
		const hunk = thread.comments[0]?.diffHunk;
		if (hunk) {
			this.renderHunk(contents, hunk);
		}
		for (const comment of thread.comments) {
			this.renderComment(contents, comment);
		}
		if (isOpenState(pr.state)) {
			this.renderReplyBox(contents, `thread:${thread.id}`, localize('voltPr.replyPlaceholder', "Reply…"), body => this.pullRequests.api.reply({ repo: pr.repo, number: pr.number, threadId: thread.id, body }));
		}
		if (thread.resolved) {
			// Folded until asked for, like GitHub.
			card.classList.add('folded');
			this.onClick(head, () => card.classList.toggle('folded'), true);
		}
	}

	/** The last lines of a review comment's hunk: where in the file it was left. */
	private renderHunk(parent: HTMLElement, hunk: string): void {
		const lines = hunk.split('\n').filter(line => !line.startsWith('@@')).slice(-6);
		const pre = append(parent, $('pre.volt-pr-hunk'));
		for (const line of lines) {
			const row = append(pre, $('span.volt-pr-hunk-line'));
			row.classList.toggle('add', line.startsWith('+'));
			row.classList.toggle('del', line.startsWith('-'));
			row.textContent = line || ' ';
		}
	}

	private renderReplyBox(parent: HTMLElement, key: string, placeholder: string, submit: (body: string) => Promise<void>): void {
		const box = append(parent, $('.volt-pr-reply'));
		const area = append(box, $('textarea.volt-pr-textarea')) as HTMLTextAreaElement;
		area.placeholder = placeholder;
		area.rows = 1;
		area.value = this.drafts.get(key) ?? '';
		const actions = append(box, $('.volt-pr-reply-actions'));
		const send = this.button(actions, localize('voltPr.reply', "Reply"), async () => {
			const body = area.value.trim();
			if (!body) {
				return;
			}
			// Out of the field, so the view can show the posted comment.
			area.blur();
			await this.run(localize('voltPr.replyBusy', "Posting…"), async () => {
				await submit(body);
				this.drafts.delete(key);
			});
		}, 'primary');
		const sync = () => {
			this.drafts.set(key, area.value);
			send.disabled = !area.value.trim() || !!this.busy;
			box.classList.toggle('active', !!area.value || this.element.ownerDocument.activeElement === area);
			area.style.height = 'auto';
			area.style.height = `${Math.min(240, area.scrollHeight)}px`;
		};
		this.renderStore.add(addDisposableListener(area, 'input', sync));
		this.renderStore.add(addDisposableListener(area, 'focus', sync));
		this.renderStore.add(addDisposableListener(area, 'blur', sync));
		this.renderStore.add(addDisposableListener(area, 'keydown', e => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				EventHelper.stop(e, true);
				send.click();
			}
		}));
		sync();
	}

	//#endregion

	//#region Timeline

	/** Commits, reviews, comments and state changes on one rail, like T3 Code's Timeline. */
	private renderTimeline(pr: IVoltPullRequestDetail): void {
		const events: PrTimelineEvent[] = [
			{ at: pr.createdAt, kind: 'opened' },
			...pr.commits.map(commit => ({ at: commit.at, kind: 'commit' as const, commit })),
			...pr.conversation.map(comment => ({ at: comment.createdAt, kind: 'comment' as const, comment })),
			...pr.reviewList.filter(review => review.state !== 'pending').map(review => ({ at: review.at, kind: 'review' as const, review })),
			...pr.threads.map(thread => ({ at: thread.comments[0]?.createdAt ?? 0, kind: 'thread' as const, thread })),
		];
		if (pr.state === 'merged' && pr.mergedAt) {
			events.push({ at: pr.mergedAt, kind: 'merged' });
		} else if (pr.state === 'closed' && pr.closedAt) {
			events.push({ at: pr.closedAt, kind: 'closed' });
		}
		events.sort((a, b) => a.at - b.at);
		if (this.timelineOrder === 'newest') {
			events.reverse();
		}
		this.renderStore.add(renderPrTimelineList(this.instantiationService, this.body, events, {
			host: pr.repo.host,
			author: pr.author.login,
			baseRefName: pr.baseRefName,
			reviewVerb,
			markdown: (parent, text, store) => this.markdown(parent, text, store),
			openCommit: commit => void this.revealCommit(commit.oid),
			showChanges: commit => {
				this.codeCommit = commit.oid;
				this.showTab('code');
			},
			copyId: commit => void this.copy(commit.oid, localize('voltPr.copiedSha', "Copied {0}", commit.oid.slice(0, 7))),
			revealThread: thread => this.revealInCode(thread.path),
		}));
	}

	//#endregion

	//#region Code

	/** `all`: every commit's changes, whatever commit the Code tab shows. */
	private patchKey(pr: IVoltPullRequestDetail, all = false): string {
		return `${pr.key}@${pr.headRefOid}@${(all ? undefined : this.codeCommit) ?? 'all'}`;
	}

	private loadPatches(pr: IVoltPullRequestDetail, all = false): void {
		const key = this.patchKey(pr, all);
		if (this.patches.has(key) || this.patchLoads.has(key)) {
			return;
		}
		this.patchLoads.add(key);
		const commit = all ? undefined : this.codeCommit;
		this.pullRequests.api.filePatches({ repo: pr.repo, number: pr.number, ...(commit ? { commit } : {}) }).then(
			files => this.patches.set(key, { files }),
			error => this.patches.set(key, { error }),
		).finally(() => {
			this.patchLoads.delete(key);
			const detail = this.detail;
			if (detail && ((this.tab === 'code' && this.patchKey(detail) === key) || ((this.tab === 'ai' || this.tab === 'visualizer' || this.tab === 'tests') && this.patchKey(detail, true) === key))) {
				this.renderSoon();
			}
			// The Deep Dive chat reads the diff with its next message.
			if (detail && this.deepDive.isOpen) {
				this.deepDive.brief();
			}
		});
	}

	/**
	 * T3 Code's Code tab: a commit picker and viewed progress over the workbench's multi-file diff in
	 * the agent review's look (AgentPullRequestCodeDiff), each file with +/-, Ask and Viewed.
	 */
	private renderCode(pr: IVoltPullRequestDetail): void {
		const commit = this.codeCommit ? pr.commits.find(candidate => candidate.oid === this.codeCommit) : undefined;
		if (this.codeCommit && !commit) {
			this.codeCommit = undefined;
		}
		const scopeAll = !this.codeCommit;
		this.loadPatches(pr);
		const load = this.patches.get(this.patchKey(pr));
		const everyFile: readonly IVoltPrFilePatch[] = load?.files ?? (scopeAll ? pr.files.map(file => ({ path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), change: file.change, additions: file.additions, deletions: file.deletions })) : []);
		// Code first, then its tests, then docs and config; the picker narrows it to one kind.
		const kinds = PR_FILE_GROUPS.filter(group => everyFile.some(file => prFileGroup(file.path) === group));
		if (this.codeGroup !== 'all' && !kinds.includes(this.codeGroup)) {
			this.codeGroup = 'all';
		}
		const group = this.codeGroup;
		const files = sortPrFilesByGroup(everyFile).filter(file => group === 'all' || prFileGroup(file.path) === group);
		const viewedState = new Map(pr.files.map(file => [file.path, this.pendingViewed.get(file.path) ?? file.viewed === 'viewed']));

		const toolbar = append(this.body, $('.volt-pr-code-toolbar'));
		const picker = append(toolbar, $('button.volt-pr-commit-picker')) as HTMLButtonElement;
		picker.type = 'button';
		append(picker, $('span')).textContent = commit ? `${commit.oid.slice(0, 7)} ${commit.headline}` : localize('voltPr.allCommits', "All commits");
		picker.appendChild(renderIcon(Codicon.chevronDown));
		this.onClick(picker, () => {
			showVoltMenu<string | undefined>(this.contextViewService, {
				anchor: picker,
				ariaLabel: localize('voltPr.commitScope', "Commits"),
				width: 360,
				sections: [
					{ id: 'all', items: [{ id: 'all', label: localize('voltPr.allCommits', "All commits"), checked: scopeAll, data: undefined }] },
					{ id: 'commits', title: localize('voltPr.commitsTitle', "Commits"), items: [...pr.commits].reverse().map(candidate => ({ id: candidate.oid, label: candidate.headline, description: candidate.oid.slice(0, 7), checked: candidate.oid === this.codeCommit, data: candidate.oid })) },
				],
				onPick: item => {
					this.codeCommit = item.data;
					this.render();
				},
			});
		});
		if (kinds.length > 1) {
			const countOf = (kind: PrFileGroup) => everyFile.filter(file => prFileGroup(file.path) === kind).length;
			createVoltDropdown<PrFileGroup | 'all'>(toolbar, this.contextViewService, {
				options: [
					{ id: 'all', label: localize('voltPr.group.all', "All files"), description: localize('voltPr.group.allDesc', "Code first, then tests, then docs and config.") },
					...kinds.map(kind => ({ id: kind, label: GROUP_LABELS[kind], description: countOf(kind) === 1 ? localize('voltPr.oneFile', "1 file") : localize('voltPr.files', "{0} files", countOf(kind)) })),
				],
				value: group,
				ariaLabel: localize('voltPr.group.aria', "Kind of file"),
				width: 240,
				onChange: value => {
					this.codeGroup = value;
					this.render();
				},
			}, this.renderStore).element.classList.add('volt-pr-code-kind');
		}
		const counts = append(toolbar, $('span.volt-pr-code-counts'));
		const viewedCount = files.filter(file => viewedState.get(file.path)).length;
		const fileCount = files.length === 1 ? localize('voltPr.oneFile', "1 file") : localize('voltPr.files', "{0} files", files.length);
		counts.textContent = scopeAll
			? localize('voltPr.filesViewedCount', "{0} · {1} / {2} viewed", fileCount, viewedCount, files.length)
			: localize('voltPr.filesInCommitCount', "{0} in this commit", fileCount);
		append(toolbar, $('.volt-pr-spacer'));
		const diff = this.codeDiff();
		const fold = this.iconButton(toolbar, Codicon.foldUp, localize('voltPr.collapseAll', "Collapse All"), () => {
			if (diff.allCollapsed()) {
				diff.expandAll();
			} else {
				diff.collapseAll();
			}
			syncFold();
		});
		const syncFold = () => {
			const collapsed = diff.allCollapsed();
			fold.replaceChildren(renderIcon(collapsed ? Codicon.foldDown : Codicon.foldUp));
			const label = collapsed ? localize('voltPr.expandAll', "Expand All") : localize('voltPr.collapseAll', "Collapse All");
			fold.setAttribute('aria-label', label);
			setAgentTooltip(fold, label);
		};
		syncFold();
		this.renderStore.add(diff.onDidLoad(syncFold));
		const folder = this.cloneFolder();
		const openDiff = this.iconButton(toolbar, Codicon.diffMultiple, folder ? localize('voltPr.openDiff', "Open in Diff Editor") : localize('voltPr.openDiffHost', "Open the Diff on GitHub"), () => this.openDiff(pr));
		openDiff.classList.add('subtle');

		if (load?.error) {
			this.renderPatchError(this.body, load.error, this.patchKey(pr));
		}
		if (!load?.files) {
			if (!load) {
				// The diff's own box and spot for the wait, so the files take its place without a jump.
				const waiting = append(this.body, $('.volt-pr-code-host'));
				append(waiting, $('.muted.volt-pr-code-loading')).textContent = localize('voltPr.loadingChanges', "Reading the changes…");
			}
			return;
		}
		// Binary files and patches GitHub leaves out have no lines to show here.
		const hidden = files.filter(file => !canShowInCodeDiff(file)).map(file => file.path);
		const noteFor = () => [...hidden, ...diff.failedPaths];
		const host = append(this.body, $('.volt-pr-code-host'));
		const loading = append(host, $('.muted.volt-pr-code-loading'));
		loading.textContent = localize('voltPr.loadingDiff', "Reading the diff…");
		const syncLoading = () => loading.classList.toggle('hidden', !diff.isLoading);
		host.appendChild(diff.element);
		// Under the files: a file that fails to read late must not push the ones on screen down.
		const note = append(this.body, $('.volt-pr-code-note.muted'));
		const syncNote = () => {
			const paths = noteFor();
			note.classList.toggle('hidden', !paths.length);
			note.textContent = paths.length ? localize('voltPr.noInlineDiff', "No diff shown for {0} (binary, too large, or unreadable).", paths.join(', ')) : '';
		};
		this.renderStore.add(diff.onDidLoad(() => {
			syncNote();
			syncLoading();
		}));
		const observer = new ResizeObserver(() => diff.layout(host.clientWidth, host.clientHeight));
		observer.observe(host);
		this.renderStore.add(toDisposable(() => observer.disconnect()));
		// Laid out now, not a frame later: the files never draw at the last render's size first.
		if (host.clientWidth > 0 && host.clientHeight > 0) {
			diff.layout(host.clientWidth, host.clientHeight);
		}
		diff.setSource({
			key: `${this.patchKey(pr)}@${group}`,
			repo: pr.repo,
			...(folder ? { folder } : {}),
			files,
		});
		diff.setFindings(this.reviews.record(prKey(pr.repo, pr.number))?.findings ?? []);
		syncNote();
		syncLoading();
	}

	/** The Code tab's diff: one for the view, kept across renders so it keeps its place and folds. */
	private codeDiff(): AgentPullRequestCodeDiff {
		if (!this.codeDiffWidget.value) {
			this.codeDiffWidget.value = this.instantiationService.createInstance(AgentPullRequestCodeDiff, {
				viewed: path => {
					const pr = this.detail;
					if (!pr || this.codeCommit) {
						return undefined;
					}
					return this.pendingViewed.get(path) ?? pr.files.find(file => file.path === path)?.viewed === 'viewed';
				},
				toggleViewed: (path, viewed) => this.toggleViewed(path, viewed),
				openFile: path => {
					const pr = this.detail;
					if (pr) {
						this.openDiff(pr, path);
					}
				},
				// With the Deep Dive chat open the lines go to its composer as a chip; else the comment box.
				ask: (path, start, end, code, anchor) => this.deepDive.isOpen && !this.deepDive.docked
					? void this.openDeepDive({ selection: { path, startLine: start, endLine: end, code, resource: this.codeDiffWidget.value?.modifiedUri(path) } })
					: this.openComment(anchor, { path, startLine: start, endLine: end, code }),
			});
		}
		return this.codeDiffWidget.value;
	}

	/**
	 * The Code tab at that file, its change lit: from a review thread, an AI Summary row, or a file
	 * the Deep Dive chat named (then at `line` of its new side).
	 */
	private revealInCode(path: string, line?: number, endLine?: number): void {
		if (this.tab !== 'code' || this.codeCommit || (this.codeGroup !== 'all' && prFileGroup(path) !== this.codeGroup)) {
			this.codeCommit = undefined;
			this.codeGroup = 'all';
			this.tab = 'code';
			this.render();
		}
		const diff = this.codeDiff();
		if (!diff.isLoading) {
			diff.revealChange(path, line, endLine);
			return;
		}
		const once = diff.onDidLoad(() => {
			once.dispose();
			diff.revealChange(path, line, endLine);
		});
		this.renderStore.add(once);
	}

	//#endregion

	//#region AI Summary and Deep Dive

	//#region Models and skills

	/** The models a one-shot generation can run on. */
	private models(): IVoltCatalogItem[] {
		return this.runtime.listCatalog().filter(item => item.enabled);
	}

	/** The model picked for `slot`: the one remembered, else the one the user chats with, else the first. */
	private pickedModel(slot: ModelSlot): IVoltCatalogItem | undefined {
		const models = this.models();
		const saved = this.storageService.get(`volt.pullRequests.${slot}Model`, StorageScope.PROFILE);
		const chat = this.runtime.getActiveCatalogRef();
		return models.find(item => item.ref === saved) ?? models.find(item => item.ref === chat) ?? models[0];
	}

	private modelLabel(item: IVoltCatalogItem): string {
		return item.qualifier ? `${item.label} ${item.qualifier}` : item.label;
	}

	/**
	 * The composer's model picker (search, provider tabs, favourites) with a slot of its own: the
	 * pick is remembered for next time, and its first row follows the model the user chats with.
	 */
	private modelPicker(slot: ModelSlot): AgentModelPicker {
		let picker = this.modelPickers.get(slot);
		if (!picker) {
			const key = `volt.pullRequests.${slot}Model`;
			picker = this._register(this.instantiationService.createInstance(AgentModelPicker, {
				binding: {
					get: () => this.storageService.get(key, StorageScope.PROFILE),
					set: ref => {
						if (ref) {
							this.storageService.store(key, ref, StorageScope.PROFILE, StorageTarget.USER);
						} else {
							this.storageService.remove(key, StorageScope.PROFILE);
						}
						this.modelPicked(slot);
					},
					autoLabel: localize('voltPr.ai.modelChat', "Chat model"),
					autoDescription: localize('voltPr.ai.modelChatDesc', "The model you chat with"),
					autoRef: () => this.runtime.getActiveCatalogRef(),
				},
				// Under its button: the pull request's header is above it.
				position: AnchorPosition.BELOW,
				onDidChange: () => this.modelPicked(slot),
			}));
			this.modelPickers.set(slot, picker);
		}
		return picker;
	}

	/** The pick (or the models on offer) changed: the button names it; nothing else is drawn again. */
	private modelPicked(slot: ModelSlot): void {
		this.modelTriggers.get(slot)?.();
		if (slot === 'visualizer') {
			this.visualizerView?.modelChanged();
		}
	}

	/** The button that names the slot's model and opens the picker under it. */
	private modelButton(parent: HTMLElement, slot: ModelSlot, store: DisposableStore): void {
		const picker = this.modelPicker(slot);
		const button = append(parent, $('button.volt-pr-ai-model')) as HTMLButtonElement;
		button.type = 'button';
		button.setAttribute('aria-haspopup', 'dialog');
		button.setAttribute('aria-label', localize('voltPr.ai.model', "Model"));
		const paint = () => {
			picker.syncCatalog();
			button.replaceChildren();
			picker.renderTrigger(button);
			if (!button.childElementCount) {
				append(button, $('span.volt-agent-model-label')).textContent = localize('voltPr.ai.noModel', "No model is set up");
			}
			button.appendChild(renderIcon(Codicon.chevronDown));
		};
		paint();
		this.modelTriggers.set(slot, paint);
		store.add(addDisposableListener(button, 'click', e => {
			EventHelper.stop(e, true);
			picker.show(button);
		}));
		store.add(toDisposable(() => {
			if (this.modelTriggers.get(slot) === paint) {
				this.modelTriggers.delete(slot);
			}
		}));
	}

	/** Finds the skills agents load here (the home folder's and the project's), once per view. */
	private loadSkills(): void {
		if (this.skills || this.skillsLoading) {
			return;
		}
		this.skillsLoading = true;
		const folder = this.cloneFolder() ?? pullRequestsPageFolder();
		Promise.all([
			folder ? this.resources.load(URI.file(folder)).catch(() => []) : Promise.resolve([]),
			this.resources.loadGlobal().catch(() => []),
		]).then(([project, global]) => {
			const seen = new Set<string>();
			this.skills = [...project, ...global]
				.filter(resource => resource.kind === 'skill' && !!resource.name && !seen.has(resource.resource.toString()) && !!seen.add(resource.resource.toString()))
				.map(resource => ({ id: resource.resource.toString(), name: resource.name!, ...(resource.description ? { description: resource.description } : {}) }))
				.sort((a, b) => a.name.localeCompare(b.name));
		}).finally(() => {
			this.skillsLoading = false;
			this.skills ??= [];
			if (this.tab === 'ai' && this.detail) {
				this.renderSoon();
			}
			this.vizSkillPaint?.();
			this.testsSkillPaint?.();
			this.visualizerView?.skillChanged();
		});
	}

	/** The skill a slot follows: the one remembered when it still exists, else Volt's own. */
	private pickedSkill(slot: ModelSlot): string {
		const saved = this.storageService.get(SKILL_KEYS[slot], StorageScope.PROFILE);
		return saved && this.skills?.some(skill => skill.id === saved) ? saved : BUILTIN_SKILL;
	}

	/** The picked skill's name, for the lines that say what will write the result. */
	private pickedSkillName(slot: ModelSlot): string {
		const picked = this.pickedSkill(slot);
		return picked === BUILTIN_SKILL ? BUILTIN_SKILL_NAMES[slot] : this.skills?.find(skill => skill.id === picked)?.name ?? BUILTIN_SKILL_NAMES[slot];
	}

	private skillDropdown(parent: HTMLElement, slot: ModelSlot, store: DisposableStore): void {
		const picked = this.pickedSkill(slot);
		const dropdown = createVoltDropdown(parent, this.contextViewService, {
			options: [
				{ id: BUILTIN_SKILL, label: BUILTIN_SKILL_NAMES[slot], description: slot === 'summary' ? localize('voltPr.ai.skillDefault', "Volt's own: one clear line per file, with the context a reviewer needs.") : slot === 'tests' ? localize('voltPr.tests.skillDefault', "Volt's own: test what changed first, real runs over reading, say what was not checked.") : localize('voltPr.viz.skillDefault', "Volt's own: the architecture first, the details as you open them."), icon: Codicon.book },
				...(this.skills ?? []).map(skill => ({ id: skill.id, label: skill.name, ...(skill.description ? { description: skill.description } : {}), icon: Codicon.book })),
				{ id: 'new', label: localize('voltPr.ai.skillAdd', "Add Skill"), description: localize('voltPr.ai.skillAddDesc', "Make, browse or edit skills beside the pull request."), icon: Codicon.add },
				...(picked !== BUILTIN_SKILL ? [{ id: 'edit', label: localize('voltPr.ai.skillEdit', "Edit This Skill"), icon: Codicon.edit }] : []),
			],
			value: picked,
			ariaLabel: localize('voltPr.ai.skill', "Review skill"),
			width: 320,
			onChange: id => {
				if (id === 'new') {
					dropdown.set(picked);
					this.openSkillsPanel();
				} else if (id === 'edit') {
					dropdown.set(picked);
					void this.openerService.open(URI.parse(picked));
				} else {
					this.storageService.store(SKILL_KEYS[slot], id, StorageScope.PROFILE, StorageTarget.USER);
					if (slot === 'visualizer') {
						this.vizSkillPaint?.();
						this.visualizerView?.skillChanged();
					} else if (slot === 'tests') {
						this.testsSkillPaint?.();
					} else {
						this.render();
					}
				}
			},
		}, store);
		dropdown.element.classList.add('volt-pr-ai-pick');
	}

	/** The Visualizer's skill picker, beside its model picker; drawn again when the skills are found. */
	private vizSkillButton(parent: HTMLElement, store: DisposableStore): void {
		const host = append(parent, $('span.volt-pr-viz-skill'));
		const pickerStore = store.add(new MutableDisposable<DisposableStore>());
		const paint = () => {
			const next = new DisposableStore();
			clearNode(host);
			this.skillDropdown(host, 'visualizer', next);
			pickerStore.value = next;
		};
		paint();
		this.vizSkillPaint = paint;
		store.add(toDisposable(() => {
			if (this.vizSkillPaint === paint) {
				this.vizSkillPaint = undefined;
			}
		}));
		this.loadSkills();
	}

	/** Customize's Skills page on the view's right, in place of the Deep Dive chat. */
	private openSkillsPanel(): void {
		if (!this.deepDive.docked) {
			this.deepDive.close();
		}
		this.skillsPanel.open();
	}

	/** Makes a skill from Volt's review skill in the home folder's Volt skills, picks it and opens it to edit. */
	private async newSkill(): Promise<void> {
		const home = this.resources.home;
		if (!home) {
			this.notificationService.warn(localize('voltPr.ai.noHome', "Volt does not know your home folder yet. Try again in a moment."));
			return;
		}
		const name = (await this.quickInputService.input({
			prompt: localize('voltPr.ai.skillNamePrompt', "Name the review skill"),
			value: 'my-review-skill',
			validateInput: async value => /^[a-z0-9][a-z0-9-]{0,62}$/.test(value.trim()) ? undefined : localize('voltPr.ai.skillNameRule', "Lower-case letters, digits and dashes."),
		}))?.trim();
		if (!name) {
			return;
		}
		const file = joinPath(home, '.volt', 'skills', name, 'SKILL.md');
		try {
			if (!await this.fileService.exists(file)) {
				await this.fileService.createFile(file, VSBuffer.fromString(prReviewSkillFile(name)));
			}
		} catch (err) {
			this.notificationService.error(localize('voltPr.ai.skillFailed', "Could not make the skill: {0}", err instanceof Error ? err.message : String(err)));
			return;
		}
		const id = file.toString();
		this.skills = [...(this.skills ?? []).filter(skill => skill.id !== id), { id, name }].sort((a, b) => a.name.localeCompare(b.name));
		this.storageService.store(SKILL_KEYS.summary, id, StorageScope.PROFILE, StorageTarget.USER);
		this.renderSoon();
		await this.openerService.open(file);
	}

	/** What the summary's picked skill says; Volt's own when it cannot be read. */
	private async skillInstructions(): Promise<string> {
		return (await this.pickedSkillText('summary')) ?? PR_REVIEW_SKILL_BODY;
	}

	/** The text of a slot's picked skill file; undefined for Volt's own or a file that cannot be read. */
	private async pickedSkillText(slot: ModelSlot): Promise<string | undefined> {
		const picked = this.pickedSkill(slot);
		if (picked === BUILTIN_SKILL) {
			return undefined;
		}
		try {
			return prSkillInstructions((await this.fileService.readFile(URI.parse(picked))).value.toString()) || undefined;
		} catch {
			return undefined;
		}
	}

	//#endregion

	/**
	 * Asks the picked model for one line per changed file, written as the picked skill says, a batch
	 * of files at a time; rows fill in as batches land. Started by the tab's button, never on its own.
	 */
	private async startSummaries(pr: IVoltPullRequestDetail): Promise<void> {
		const key = this.patchKey(pr, true);
		const files = this.patches.get(key)?.files;
		const model = this.pickedModel('summary');
		if (!files?.length || !model || summariesByHead.get(key)?.state === 'loading') {
			return;
		}
		const load: ISummaryLoad = { state: 'loading', overview: '', files: new Map() };
		summariesByHead.set(key, load);
		const meta = { repo: `${pr.repo.owner}/${pr.repo.name}`, number: pr.number, title: pr.title, body: pr.body ?? '', base: pr.baseRefName, head: pr.headRefName };
		const changed = () => {
			if (summariesByHead.get(key) !== load) {
				return;
			}
			const detail = this.detail;
			if (detail && this.tab === 'ai' && this.patchKey(detail, true) === key) {
				this.renderSoon();
			}
			if (detail && this.deepDive.isOpen) {
				this.deepDive.brief();
			}
		};
		changed();
		const skill = await this.skillInstructions();
		await Promise.all(prSummaryBatches(files).map(async batch => {
			const raw = await this.runtime.generateText(buildPrSummaryPrompt(meta, batch, files.length, skill), { ref: model.ref, timeoutMs: SUMMARY_TIMEOUT_MS, systemPrompt: PR_SUMMARY_SYSTEM_PROMPT }).catch(() => undefined);
			const parsed = parsePrSummary(raw, batch.map(file => file.path));
			if (!parsed) {
				return;
			}
			for (const file of parsed.files) {
				load.files.set(file.path, file);
			}
			load.overview ||= parsed.overview;
			changed();
		}));
		load.state = load.files.size || load.overview ? 'done' : 'failed';
		changed();
	}

	/** Beside the tabs: how many files, and how many need a close look. */
	private renderAiAside(aside: HTMLElement, pr: IVoltPullRequestDetail): void {
		const summaries = summariesByHead.get(this.patchKey(pr, true));
		const count = pr.files.length || pr.changedFiles;
		const close = summaries ? [...summaries.files.values()].filter(file => file.attention === 'high').length : 0;
		const fileCount = count === 1 ? localize('voltPr.oneFile', "1 file") : localize('voltPr.files', "{0} files", count);
		append(aside, $('span.volt-pr-tabbar-stat.volt-pr-ai-count')).textContent = close
			? localize('voltPr.ai.countClose', "{0} · {1} to look at closely", fileCount, close)
			: fileCount;
	}

	/**
	 * The AI Summary tab: pick a model and a review skill and start it; then what the pull request
	 * does in a few sentences, and every changed file (code, then tests, then the rest) with one line
	 * on its change instead of its code. A row opens the code; Ask sends the file to the Deep Dive chat.
	 */
	private renderAiSummary(pr: IVoltPullRequestDetail): void {
		this.loadPatches(pr, true);
		this.loadSkills();
		const key = this.patchKey(pr, true);
		const load = this.patches.get(key);
		const summaries = summariesByHead.get(key);
		const writing = summaries?.state === 'loading';
		const wrap = append(this.body, $('.volt-pr-ai'));

		// What writes it and how, then the button that starts it.
		const bar = append(wrap, $('.volt-pr-ai-bar'));
		this.modelButton(bar, 'summary', this.renderStore);
		this.skillDropdown(bar, 'summary', this.renderStore);
		append(bar, $('.volt-pr-spacer'));
		const model = this.pickedModel('summary');
		const start = this.button(
			bar,
			writing ? localize('voltPr.ai.writingShort', "Summarizing") : summaries ? localize('voltPr.ai.again', "Summarize Again") : localize('voltPr.ai.start', "Summarize"),
			() => void this.startSummaries(pr),
			summaries ? 'secondary' : 'primary',
			writing ? ThemeIcon.modify(Codicon.loading, 'spin') : summaries ? Codicon.refresh : Codicon.play,
		);
		start.disabled = writing || !model || !load?.files?.length;

		if (load?.error) {
			this.renderPatchError(wrap, load.error, key);
		} else if (summaries?.overview) {
			append(wrap, $('.volt-pr-ai-overview')).textContent = summaries.overview;
		} else if (writing) {
			const skeleton = append(wrap, $('.volt-pr-skeleton.volt-pr-ai-overview-loading'));
			for (const width of [92, 64]) {
				append(skeleton, $('.volt-pr-skeleton-line')).style.width = `${width}%`;
			}
			skeleton.setAttribute('aria-label', localize('voltPr.ai.writing', "Summarizing the changes"));
		} else if (summaries?.state === 'failed') {
			const notice = append(wrap, $('.volt-pr-notice'));
			notice.appendChild(renderIcon(Codicon.warning));
			append(notice, $('span')).textContent = localize('voltPr.ai.failedModel', "{0} wrote no summary. Pick another model, or try again.", model ? this.modelLabel(model) : localize('voltPr.ai.theModel', "The model"));
		} else {
			append(wrap, $('.volt-pr-ai-hint.muted')).textContent = model
				? localize('voltPr.ai.hint', "One line per file instead of its code, written by the model and the review skill you pick.")
				: localize('voltPr.ai.hintNoModel', "Set up a model in Settings to summarize this pull request.");
		}

		const files = load?.files ?? pr.files;
		if (!files.length) {
			if (load) {
				append(wrap, $('.muted.volt-pr-empty')).textContent = localize('voltPr.ai.noFiles', "This pull request changes no files.");
			}
			return;
		}
		const rowOf = (file: typeof files[number]): IPrSummaryRow => {
			const written = summaries?.files.get(file.path);
			return {
				kind: 'file',
				path: file.path,
				change: file.change,
				additions: file.additions,
				deletions: file.deletions,
				state: written ? 'done' : writing ? 'loading' : summaries ? 'done' : 'idle',
				summary: written?.summary ?? '',
				...(written ? { attention: written.attention } : {}),
				viewed: this.pendingViewed.get(file.path) ?? pr.files.find(candidate => candidate.path === file.path)?.viewed === 'viewed',
			};
		};
		const kinds = PR_FILE_GROUPS.map(kind => ({ kind, files: files.filter(file => prFileGroup(file.path) === kind) })).filter(group => group.files.length);
		const items: PrSummaryItem[] = [];
		for (const group of kinds) {
			const collapsed = this.aiFolded.has(group.kind);
			// One kind of file needs no fold over it.
			if (kinds.length > 1) {
				items.push({
					kind: 'group',
					id: group.kind,
					label: GROUP_LABELS[group.kind],
					count: group.files.length,
					additions: group.files.reduce((sum, file) => sum + file.additions, 0),
					deletions: group.files.reduce((sum, file) => sum + file.deletions, 0),
					collapsed,
				});
			}
			if (!collapsed || kinds.length === 1) {
				items.push(...group.files.map(rowOf));
			}
		}
		this.renderStore.add(renderPrSummaryList(this.instantiationService, wrap, items, {
			viewCode: row => this.revealInCode(row.path),
			ask: row => void this.openDeepDive({
				text: localize('voltPr.ai.askPrompt', "Walk me through the change in `{0}`: what it does, what could break, and what I should check.", row.path),
				send: true,
			}),
			toggleGroup: group => {
				if (!this.aiFolded.delete(group.id)) {
					this.aiFolded.add(group.id);
				}
				this.render();
			},
		}));
	}

	//#region Visualizer

	/** The Visualizer: one for the view, kept across renders so the graph keeps its place and levels. */
	private visualizer(): AgentPullRequestVisualizer {
		if (!this.visualizerView) {
			const store = new DisposableStore();
			const view = store.add(this.instantiationService.createInstance(AgentPullRequestVisualizer, {
				generate: (prompt, systemPrompt) => {
					const model = this.pickedModel('visualizer');
					return model
						? this.runtime.generateText(prompt, { ref: model.ref, timeoutMs: VISUALIZER_TIMEOUT_MS, systemPrompt }).catch(() => undefined)
						: Promise.resolve(undefined);
				},
				model: () => {
					const model = this.pickedModel('visualizer');
					return model ? { ref: model.ref, label: this.modelLabel(model) } : undefined;
				},
				openFile: (path, line) => this.revealInCode(path, line),
				ask: text => void this.openDeepDive({ text, send: true }),
				skillName: () => this.pickedSkill('visualizer') === BUILTIN_SKILL ? undefined : this.pickedSkillName('visualizer'),
				skillInstructions: () => this.pickedSkillText('visualizer'),
			}));
			this.modelButton(view.controls, 'visualizer', store);
			this.vizSkillButton(view.controls, store);
			store.add(toDisposable(() => this.visualizerView = undefined));
			this.visualizerWidget.value = store;
			this.visualizerView = view;
		}
		return this.visualizerView;
	}

	/**
	 * The Visualizer tab: the change as a graph that starts at a handful of components and opens
	 * into files, classes and functions as the reviewer explores (agentPullRequestVisualizer.ts).
	 */
	private renderVisualizer(pr: IVoltPullRequestDetail): void {
		this.loadPatches(pr, true);
		const key = this.patchKey(pr, true);
		const load = this.patches.get(key);
		if (load?.error) {
			this.renderPatchError(this.body, load.error, key);
			return;
		}
		if (!load?.files) {
			append(this.body, $('.muted.volt-pr-empty')).textContent = localize('voltPr.loadingChanges', "Reading the changes…");
			return;
		}
		const view = this.visualizer();
		const host = append(this.body, $('.volt-pr-viz-host'));
		host.appendChild(view.element);
		const observer = new ResizeObserver(() => view.layout(host.clientWidth, host.clientHeight));
		observer.observe(host);
		this.renderStore.add(toDisposable(() => {
			observer.disconnect();
			// The graph outlives this render: it leaves the body before the body is cleared.
			view.element.remove();
		}));
		const summaries = summariesByHead.get(key);
		view.setSource({
			key: `${pr.key}@${pr.headRefOid}`,
			meta: { repo: `${pr.repo.owner}/${pr.repo.name}`, number: pr.number, title: pr.title, body: pr.body ?? '', base: pr.baseRefName, head: pr.headRefName },
			files: load.files.map(file => ({ ...file, summary: summaries?.files.get(file.path)?.summary })),
			...(summaries?.overview ? { overview: summaries.overview } : {}),
		});
		view.layout(host.clientWidth, host.clientHeight);
	}

	/**
	 * Tests: the CI results, the tests the pull request changes, a Testing Map the model writes on
	 * request, ways to run the suites on the head (never in the user's checkout), and checks fitted
	 * to what kind of project it is.
	 */
	private renderTests(pr: IVoltPullRequestDetail): void {
		this.loadPatches(pr, true);
		let folder = this.cloneFolder() ?? (this.diveFolder?.key === pr.key ? this.diveFolder.folder : undefined);
		if (!folder && this.diveFolder?.key !== pr.key) {
			const key = pr.key;
			void this.findClone(pr).then(found => {
				if (this.detail?.key === key) {
					this.diveFolder = { key, folder: found };
					if (found && this.tab === 'tests') {
						this.renderSoon();
					}
				}
			});
			folder = undefined;
		}
		const model = this.pickedModel('tests');
		this.loadSkills();
		this.testsView ??= this._register(this.instantiationService.createInstance(AgentPullRequestTests, {
			generate: async (prompt, systemPrompt) => {
				const picked = this.pickedModel('tests');
				if (!picked) {
					throw new Error(localize('voltPr.tests.noModel', "No model is set up."));
				}
				return (await this.runtime.generateText(prompt, { ref: picked.ref, timeoutMs: SUMMARY_TIMEOUT_MS, systemPrompt })) ?? '';
			},
			// A run the tab sends goes on the model picked for Tests (unless it follows the chat model).
			ask: (text, send) => {
				const ref = send ? this.storageService.get('volt.pullRequests.testsModel', StorageScope.PROFILE) : undefined;
				void this.openDeepDive({ text, send, ...(ref ? { model: ref } : {}) });
			},
			pickers: (parent, store) => {
				this.modelButton(parent, 'tests', store);
				const host = append(parent, $('span.volt-pr-tests-skill'));
				const pickerStore = store.add(new MutableDisposable<DisposableStore>());
				const paint = () => {
					const next = new DisposableStore();
					clearNode(host);
					this.skillDropdown(host, 'tests', next);
					pickerStore.value = next;
				};
				paint();
				this.testsSkillPaint = paint;
				store.add(toDisposable(() => {
					if (this.testsSkillPaint === paint) {
						this.testsSkillPaint = undefined;
					}
				}));
			},
			skill: async () => ({ name: this.pickedSkillName('tests'), text: (await this.pickedSkillText('tests')) ?? PR_VERIFY_SKILL }),
			reveal: (path, line) => this.revealInCode(path, line),
			runInTerminal: (commandLine, cwd) => void this.instantiationService.invokeFunction(accessor => runInPrTerminal(accessor, localize('voltPr.tests.terminal', "PR #{0} Tests", this.detail?.number ?? ''), commandLine, cwd)),
			rerunFailed: () => this.detail && void this.rerun(this.detail),
			reviewSession: () => this.deepDive.session,
			dockChat: host => this.dockTestsChat(host),
			chatAccessory: element => this.deepDive.setAccessory(element),
			agentRunning: () => this.deepDive.running,
			onAgentChange: listener => this.deepDive.onDidChangeRun(listener),
			chatGuide: text => {
				if (this.testsGuide !== text) {
					this.testsGuide = text;
					if (this.deepDive.docked) {
						this.deepDive.brief();
					}
				}
			},
			rerender: () => {
				if (this.tab === 'tests') {
					this.renderSoon();
				}
			},
		}));
		this.testsView.render(this.body, {
			key: this.patchKey(pr, true),
			pr,
			files: this.patches.get(this.patchKey(pr, true))?.files,
			folder,
			modelLabel: model ? this.modelLabel(model) : localize('voltPr.ai.noModel', "No model is set up"),
		}, this.renderStore);
	}

	//#endregion

	/**
	 * The Tests tab's Test Agent row puts the review chat in its pane. A redraw drops the old pane
	 * and docks into the new one in the same turn, so the chat only goes home when the pane is gone.
	 */
	private dockTestsChat(host: HTMLElement | undefined): void {
		this.testsDock = host;
		if (!host) {
			getWindow(this.element).setTimeout(() => {
				if (!this.testsDock) {
					this.deepDive.dock(undefined);
				}
			}, 0);
			return;
		}
		const pr = this.detail;
		if (!pr) {
			return;
		}
		const dock = () => {
			if (this.testsDock === host && this.detail?.key === pr.key) {
				this.syncDeepDive(pr);
				this.skillsPanel.close();
				this.deepDive.dock(host);
			}
		};
		if (this.diveFolder?.key === pr.key) {
			dock();
		} else {
			void this.findClone(pr).then(folder => {
				if (this.detail?.key === pr.key) {
					this.diveFolder = { key: pr.key, folder };
					dock();
				}
			});
		}
	}

	private toggleDeepDive(): void {
		if (this.deepDive.docked) {
			// It is the Tests tab's agent right now: the button goes to it.
			this.deepDive.open();
			return;
		}
		if (this.deepDive.isOpen) {
			this.deepDive.close();
		} else {
			void this.openDeepDive();
		}
	}

	private async openDeepDive(ask?: IPrDeepDiveAsk): Promise<void> {
		const pr = this.detail;
		if (!pr) {
			return;
		}
		// The chat reads the whole diff, whatever tab is open.
		this.loadPatches(pr, true);
		if (this.diveFolder?.key !== pr.key) {
			this.diveFolder = { key: pr.key, folder: await this.findClone(pr) };
		}
		if (this.detail?.key !== pr.key) {
			return;
		}
		this.syncDeepDive(pr);
		this.skillsPanel.close();
		this.deepDive.open(ask);
	}

	/** The folder the Deep Dive chat works in: the linked chat's, else the Pull Requests page's when it is this repository. */
	private async findClone(pr: IVoltPullRequestDetail): Promise<string | undefined> {
		const own = this.cloneFolder();
		if (own) {
			return own;
		}
		const page = pullRequestsPageFolder();
		if (!page) {
			return undefined;
		}
		try {
			const repo = await this.pullRequests.repoForFolder(page);
			return repo && repo.host === pr.repo.host && repo.owner === pr.repo.owner && repo.name === pr.repo.name ? page : undefined;
		} catch {
			return undefined;
		}
	}

	/** The panel follows the pull request shown, and its chat what is on screen. */
	private syncDeepDive(pr: IVoltPullRequestDetail): void {
		const folder = this.cloneFolder() ?? (this.diveFolder?.key === pr.key ? this.diveFolder.folder : undefined);
		this.deepDive.setTarget({ key: pr.key, repo: pr.repo, number: pr.number, url: pr.url, title: pr.title, ...(folder ? { folder } : {}) });
		if (this.deepDive.isOpen) {
			this.deepDive.brief();
		}
	}

	private syncDeepDiveButton(): void {
		const button = this.header.querySelector('.volt-pr-dive-button');
		button?.classList.toggle('active', this.deepDive.isOpen);
		button?.setAttribute('aria-pressed', String(this.deepDive.isOpen));
	}

	/** What the Deep Dive chat is told: the pull request, each file with its line, and the diff. */
	private deepDiveContext(): string | undefined {
		const pr = this.detail;
		if (!pr) {
			return undefined;
		}
		const key = this.patchKey(pr, true);
		const patches = this.patches.get(key)?.files;
		const summaries = summariesByHead.get(key);
		const folder = this.cloneFolder() ?? (this.diveFolder?.key === pr.key ? this.diveFolder.folder : undefined);
		const tabName: Record<Tab, string> = { summary: 'Summary', timeline: 'Timeline', ai: 'AI Summary', code: 'Code', tests: 'Tests', visualizer: 'Visualizer' };
		const context = buildPrDeepDiveContext({
			repo: `${pr.repo.owner}/${pr.repo.name}`,
			number: pr.number,
			title: pr.title,
			body: pr.body ?? '',
			base: pr.baseRefName,
			head: pr.headRefName,
			url: pr.url,
			author: pr.author.login,
			state: pr.state,
			checks: pr.checks.state,
			...(folder ? { folder } : {}),
			...(summaries?.overview ? { overview: summaries.overview } : {}),
			files: (patches ?? pr.files).map(file => ({ ...file, summary: summaries?.files.get(file.path)?.summary })),
			viewing: { tab: tabName[this.tab] },
		});
		// As the Tests tab's Test Agent the chat is its testing agent: where results go rides along too.
		return this.deepDive.docked && this.testsGuide ? `${context ?? ''}\n\n${this.testsGuide}` : context;
	}

	private toggleViewed(path: string, viewed: boolean): void {
		this.pendingViewed.set(path, viewed);
		this.render();
		this.viewedFlush.schedule();
	}

	private async flushViewed(): Promise<void> {
		const target = this.target;
		const changes = [...this.pendingViewed];
		this.pendingViewed.clear();
		if (!target || !changes.length) {
			return;
		}
		const failed: string[] = [];
		await Promise.all(changes.map(([path, viewed]) => this.pullRequests.api.setViewed({ repo: target.repo, number: target.number, path, viewed }).catch(() => failed.push(path))));
		if (failed.length) {
			this.notificationService.warn(localize('voltPr.viewedFailedMany', "Could not mark {0} on GitHub.", failed.join(', ')));
		}
		await this.load(false);
	}

	//#endregion

	//#region Composer

	/**
	 * The round button at the bottom right opens the comment box for the chat's agent (the browser's
	 * inspect prompt). The ⋯ menu opens T3 Code's GitHub card instead: Comment | Review, where a
	 * review can comment, approve or request changes (not on your own pull request).
	 */
	private renderCompose(pr: IVoltPullRequestDetail | undefined): void {
		// Kept while typing: a background re-read must not take the field away.
		if (this.isTyping() && this.composeOpen && this.composeSlot.contains(this.element.ownerDocument.activeElement)) {
			return;
		}
		this.composeStore.clear();
		clearNode(this.composeSlot);
		if (!pr) {
			return;
		}
		if (!this.composeOpen || pr.state === 'merged') {
			const fab = append(this.composeSlot, $('button.volt-pr-compose-fab')) as HTMLButtonElement;
			fab.type = 'button';
			fab.appendChild(renderIcon(Codicon.comment));
			const label = localize('voltPr.composeAgent', "Comment for the Agent");
			fab.setAttribute('aria-label', label);
			setAgentTooltip(fab, label);
			this.composeStore.add(addDisposableListener(fab, 'click', e => {
				EventHelper.stop(e, true);
				this.openComment(fab, {});
			}));
			return;
		}
		const card = append(this.composeSlot, $('.volt-pr-compose-card'));
		const top = append(card, $('.volt-pr-compose-top'));
		const ownPr = pr.author.login.toLowerCase() === pr.viewer.toLowerCase();
		createVoltSegmented<'comment' | 'review'>(top, [
			{ id: 'comment', label: localize('voltPr.composeComment', "Comment") },
			{ id: 'review', label: localize('voltPr.composeReview', "Review") },
		], this.composeMode, mode => {
			this.composeMode = mode;
			this.renderCompose(pr);
			this.composeSlot.querySelector<HTMLTextAreaElement>('textarea')?.focus();
		}, this.composeStore, 'small');
		append(top, $('.volt-pr-spacer'));
		const close = append(top, $('button.volt-pr-icon-button')) as HTMLButtonElement;
		close.type = 'button';
		close.appendChild(renderIcon(Codicon.close));
		close.setAttribute('aria-label', localize('voltPr.composeClose', "Close"));
		const area = append(card, $('textarea.volt-pr-textarea')) as HTMLTextAreaElement;
		area.rows = 4;
		area.placeholder = this.composeMode === 'comment'
			? localize('voltPr.commentPlaceholder', "Leave a comment (⌘Enter to post)")
			: localize('voltPr.reviewPlaceholder', "Write a review summary (optional for approvals)");
		area.value = this.drafts.get('conversation') ?? '';
		if (this.composeMode === 'review') {
			const verdicts = append(card, $('.volt-pr-compose-verdicts'));
			const options: { id: 'comment' | 'approve' | 'requestChanges'; label: string; icon: ThemeIcon }[] = [
				{ id: 'comment', label: localize('voltPr.verdictComment', "Comment"), icon: Codicon.comment },
				{ id: 'approve', label: localize('voltPr.verdictApprove', "Approve"), icon: Codicon.check },
				{ id: 'requestChanges', label: localize('voltPr.verdictChanges', "Request Changes"), icon: Codicon.diffModified },
			];
			if (ownPr && this.reviewEvent !== 'comment') {
				this.reviewEvent = 'comment';
			}
			for (const option of options) {
				const radio = append(verdicts, $('button.volt-pr-verdict')) as HTMLButtonElement;
				radio.type = 'button';
				radio.setAttribute('role', 'radio');
				radio.setAttribute('aria-checked', String(this.reviewEvent === option.id));
				radio.classList.toggle('checked', this.reviewEvent === option.id);
				radio.disabled = ownPr && option.id !== 'comment';
				if (radio.disabled) {
					setAgentTooltip(radio, localize('voltPr.ownPr', "You can't approve or request changes on your own pull request."));
				}
				radio.appendChild(renderIcon(option.icon));
				append(radio, $('span')).textContent = option.label;
				this.composeStore.add(addDisposableListener(radio, 'click', e => {
					EventHelper.stop(e, true);
					this.reviewEvent = option.id;
					this.renderCompose(pr);
				}));
			}
		}
		const footer = append(card, $('.volt-pr-compose-footer'));
		append(footer, $('.volt-pr-spacer'));
		const submit = append(footer, $('button.volt-pr-button.primary')) as HTMLButtonElement;
		submit.type = 'button';
		append(submit, $('span')).textContent = this.composeMode === 'comment' ? localize('voltPr.postComment', "Comment") : localize('voltPr.submitReview', "Submit Review");
		const sync = () => {
			this.drafts.set('conversation', area.value);
			const text = area.value.trim();
			submit.disabled = !!this.busy || (this.composeMode === 'comment' || this.reviewEvent !== 'approve' ? !text : false);
		};
		sync();
		const doSubmit = async () => {
			const text = area.value.trim();
			if (submit.disabled) {
				return;
			}
			area.blur();
			if (this.composeMode === 'comment') {
				await this.run(localize('voltPr.commentBusy', "Posting comment…"), async () => {
					await this.pullRequests.api.comment({ repo: pr.repo, number: pr.number, body: text });
					this.drafts.delete('conversation');
					this.composeOpen = false;
				});
			} else {
				await this.run(localize('voltPr.reviewBusy', "Submitting review…"), async () => {
					await this.pullRequests.api.review({ repo: pr.repo, number: pr.number, event: this.reviewEvent, body: text });
					this.drafts.delete('conversation');
					this.composeOpen = false;
				});
			}
		};
		this.composeStore.add(addDisposableListener(area, 'input', sync));
		// Keep the text focused until the click lands: leaving the field redraws a view that waited
		// for it, which took the button away between mousedown and click (the comment never posted).
		for (const button of [submit, close]) {
			this.composeStore.add(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
		}
		this.composeStore.add(addDisposableListener(submit, 'click', e => {
			EventHelper.stop(e, true);
			void doSubmit();
		}));
		this.composeStore.add(addDisposableListener(close, 'click', e => {
			EventHelper.stop(e, true);
			this.composeOpen = false;
			this.renderCompose(pr);
		}));
		this.composeStore.add(addDisposableListener(card, 'keydown', e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this.composeOpen = false;
				this.renderCompose(pr);
				this.element.focus();
			} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				EventHelper.stop(e, true);
				void doSubmit();
			}
		}));
	}

	/** The waiting comments are kept per pull request. */
	private get commentsKey(): string | undefined {
		const target = this.target;
		return target ? prKey(target.repo, target.number) : undefined;
	}

	private waitingComments(): readonly IWaitingComment[] {
		const key = this.commentsKey;
		return key ? waitingByPr.get(key) ?? [] : [];
	}

	private setWaiting(key: string | undefined, comments: IWaitingComment[]): void {
		if (!key) {
			return;
		}
		if (comments.length) {
			waitingByPr.set(key, comments);
		} else {
			waitingByPr.delete(key);
		}
		if (key === this.commentsKey) {
			this.commentsSend.setCount(comments.length);
		}
	}

	/** Opens the comment box beside `anchor`: on the pull request, or on lines of a file (`draft`). */
	private openComment(anchor: HTMLElement, draft: CommentDraft, text?: string): void {
		const pr = this.detail;
		if (!pr) {
			return;
		}
		this.commentDraft = draft;
		let chip: string;
		if (draft.path) {
			const name = basename(URI.file(`/${draft.path}`));
			const { startLine: start, endLine: end } = draft;
			chip = !start ? name : !end || end === start ? `${name}:${start}` : `${name}:${start}-${end}`;
		} else {
			const title = `#${pr.number} ${pr.title}`;
			chip = title.length > 40 ? `${title.slice(0, 39)}\u2026` : title;
		}
		const box = anchor.getBoundingClientRect();
		const view = this.element.getBoundingClientRect();
		const at: IVoltCommentAnchor = { x: box.left - view.left, y: box.top - view.top, width: box.width, height: box.height };
		this.commentComposer.show(at, chip, { text, deletable: !!draft.id });
	}

	/** Keeps the comment being written: a new one, or a waiting one's new words. */
	private saveComment(text: string): void {
		const draft = this.commentDraft;
		this.commentDraft = undefined;
		const key = this.commentsKey;
		if (!draft || !key || !text.trim()) {
			return;
		}
		const comments = this.waitingComments();
		const { id, ...on } = draft;
		this.setWaiting(key, id
			? comments.map(comment => comment.id === id ? { ...comment, text } : comment)
			: [...comments, { ...on, id: generateUuid(), text }]);
	}

	private editComment(id: string): void {
		const comment = this.waitingComments().find(candidate => candidate.id === id);
		if (comment) {
			const { text, ...draft } = comment;
			this.openComment(this.commentsSend.element, draft, text);
		}
	}

	private removeComments(ids: readonly string[]): void {
		const gone = new Set(ids);
		this.setWaiting(this.commentsKey, this.waitingComments().filter(comment => !gone.has(comment.id)));
	}

	/**
	 * Sends the waiting comments to the chat as one message: the pull request, its branch and commits,
	 * then each comment with the lines it is on. Kept when there is no chat to send them to.
	 */
	private async sendComments(): Promise<void> {
		const pr = this.detail;
		const key = this.commentsKey;
		const comments = this.waitingComments();
		if (!pr || !key || !comments.length) {
			return;
		}
		const prompt = buildPrCommentsPrompt(pr, comments);
		const sessionId = this.sessionId ?? this.instantiationService.invokeFunction(visibleChatSession);
		if (!sessionId) {
			await this.copy(prompt, localize('voltPr.commentsCopied', "No chat is linked to this pull request; the comments were copied."));
			return;
		}
		const sent = await this.instantiationService.invokeFunction(accessor => sendInChat(accessor, sessionId, prompt, prCommentsDisplay(pr, comments)));
		if (!sent) {
			await this.copy(prompt, localize('voltPr.commentsCopiedFallback', "The chat could not be opened; the comments were copied."));
			return;
		}
		// Only the ones that went: one added while the chat opened stays.
		const sentIds = new Set(comments.map(comment => comment.id));
		this.setWaiting(key, (waitingByPr.get(key) ?? []).filter(comment => !sentIds.has(comment.id)));
	}

	//#endregion

	//#region Actions

	/** The local clone the diff and agent prompts use: the chat's folder when it is this repository. */
	/**
	 * The commit's row in Source Control's Commits, in the files sidebar, opened to its files. A commit the
	 * chat's checkout doesn't have on its branch shows its changes in the Code tab instead.
	 */
	private async revealCommit(oid: string): Promise<void> {
		const folder = this.cloneFolder();
		const revealed = folder && showAgentFilesSidebar('scm')
			? await this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand<boolean>('git.volt.revealCommit', folder, oid)).catch(() => false)
			: false;
		if (!revealed) {
			this.codeCommit = oid;
			this.showTab('code');
		}
	}

	private cloneFolder(): string | undefined {
		const sessionId = this.sessionId;
		const folder = sessionId ? this.pullRequests.folderFor(sessionId) : undefined;
		return folder;
	}

	private openDiff(pr: IVoltPullRequestDetail, path?: string): void {
		const folder = this.cloneFolder();
		if (!folder) {
			void openOnHost(this.openerService, `${pr.url}/files`);
			return;
		}
		void this.instantiationService.invokeFunction(accessor => openPullRequestDiff(accessor, { repo: pr.repo, number: pr.number, folder }, pr.title, path, this.sessionId))
			.catch(err => this.notificationService.error(localize('voltPr.diffFailed', "Could not open the diff: {0}", voltPrErrorMessage(err))));
	}

	/** A new chat, linked to the pull request, is sent the prompt to resolve its conflicts. */
	private async resolveConflicts(pr: IVoltPullRequestDetail): Promise<void> {
		// With a clone to work in, the review chat beside the pull request resolves them.
		if (await this.findClone(pr)) {
			await this.openDeepDive({ text: buildResolveConflictsPrompt(pr), send: true });
			return;
		}
		const started = await this.instantiationService.invokeFunction(accessor => resolveConflictsInNewChat(accessor, pr, this.sessionId));
		if (!started) {
			await this.copy(buildResolveConflictsPrompt(pr), localize('voltPr.resolveCopied', "No project to start a chat in; the prompt to resolve the conflicts was copied."));
		}
	}

	private async toAgent(prompt: string): Promise<void> {
		const sessionId = this.sessionId ?? this.instantiationService.invokeFunction(visibleChatSession);
		if (!sessionId) {
			await this.copy(prompt, localize('voltPr.copiedPrompt', "No chat is linked to this pull request; the prompt was copied."));
			return;
		}
		const ok = await this.instantiationService.invokeFunction(accessor => composeInChat(accessor, sessionId, prompt));
		if (!ok) {
			await this.copy(prompt, localize('voltPr.copiedPromptFallback', "The chat could not be opened; the prompt was copied."));
		}
	}

	private async merge(pr: IVoltPullRequestDetail, method: VoltPrMergeMethod, auto: boolean, skipConfirm: boolean): Promise<void> {
		const deleteBranch = !pr.crossRepository && (this.deleteBranch ?? pr.mergeOptions.deleteBranchOnMerge);
		if (!skipConfirm) {
			const { confirmed } = await this.dialogService.confirm({
				message: auto
					? localize('voltPr.confirmAuto', "Enable auto-merge for #{0}?", pr.number)
					: localize('voltPr.confirmMerge', "Merge pull request #{0} into {1}?", pr.number, pr.baseRefName),
				detail: [
					auto ? localize('voltPr.confirmAutoDetail', "It merges with {0} once checks pass and reviews allow.", MERGE_METHOD_NAMES[method]) : localize('voltPr.confirmMethod', "Method: {0}", MERGE_LABELS[method]),
					deleteBranch ? localize('voltPr.confirmDelete', "{0} is deleted afterwards.", pr.headRefName) : undefined,
				].filter(Boolean).join('\n'),
				primaryButton: auto ? localize('voltPr.enableAuto', "Enable Auto-merge") : MERGE_LABELS[method],
			});
			if (!confirmed) {
				return;
			}
		}
		this.pullRequests.rememberMergeMethod(pr.repo, method);
		await this.run(auto ? localize('voltPr.autoBusy', "Enabling auto-merge…") : localize('voltPr.mergeBusy', "Merging…"), () => this.pullRequests.api.merge({
			repo: pr.repo,
			number: pr.number,
			method,
			auto,
			headOid: pr.headRefOid,
			deleteBranch,
		}), true, true);
	}

	private async updateBranch(pr: IVoltPullRequestDetail, rebase: boolean): Promise<void> {
		if (rebase) {
			const { confirmed } = await this.dialogService.confirm({
				message: localize('voltPr.confirmRebase', "Rebase {0} on {1}?", pr.headRefName, pr.baseRefName),
				detail: localize('voltPr.confirmRebaseDetail', "This rewrites the branch on GitHub. Pull it again before pushing from a local checkout."),
				primaryButton: localize('voltPr.rebaseButton', "Rebase"),
			});
			if (!confirmed) {
				return;
			}
		}
		await this.run(localize('voltPr.updateBusy', "Updating branch…"), () => this.pullRequests.api.updateBranch({ repo: pr.repo, number: pr.number, rebase }));
	}

	private async setState(pr: IVoltPullRequestDetail, state: 'open' | 'closed', skipConfirm: boolean): Promise<void> {
		if (state === 'closed' && !skipConfirm) {
			const { confirmed } = await this.dialogService.confirm({
				message: localize('voltPr.confirmClose', "Close pull request #{0}?", pr.number),
				detail: localize('voltPr.confirmCloseDetail', "It is closed without merging. You can reopen it later."),
				primaryButton: localize('voltPr.closeButton', "Close"),
			});
			if (!confirmed) {
				return;
			}
		}
		await this.run(state === 'closed' ? localize('voltPr.closeBusy', "Closing…") : localize('voltPr.reopenBusy', "Reopening…"), () => this.pullRequests.api.setState({ repo: pr.repo, number: pr.number, state }));
	}

	private async rerun(pr: IVoltPullRequestDetail): Promise<void> {
		await this.run(localize('voltPr.rerunBusy', "Re-running failed checks…"), async () => {
			const count = await this.pullRequests.api.rerunFailedChecks({ repo: pr.repo, number: pr.number });
			if (!count) {
				this.notificationService.info(localize('voltPr.rerunNone', "No failed GitHub Actions runs to re-run on the latest commit."));
			}
		});
	}

	/** Rebases each open layer on the one below, bottom first, stopping at the first that fails. */
	private async rebaseStack(layers: readonly IAgentPrLink[]): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('voltPr.confirmRebaseStack', "Rebase {0} layers of the stack?", layers.length),
			detail: localize('voltPr.confirmRebaseStackDetail', "Each branch is rebased on GitHub onto the one below it, bottom first. This rewrites them."),
			primaryButton: localize('voltPr.rebaseButton', "Rebase"),
		});
		if (!confirmed) {
			return;
		}
		await this.run(localize('voltPr.rebaseStackBusy', "Rebasing the stack…"), async () => {
			for (const layer of layers) {
				const [fresh] = await this.pullRequests.api.getMany([{ repo: layer.repo, number: layer.number }]);
				if (!fresh || !isOpenState(fresh.state) || fresh.mergeState !== 'behind') {
					continue;
				}
				await this.pullRequests.api.updateBranch({ repo: layer.repo, number: layer.number, rebase: true });
			}
		});
	}

	/**
	 * Merges the stack from the bottom up to `top`. Each layer is read again first: it must still be
	 * open, mergeable and on the head the user saw; the next layer is pointed at the trunk before it
	 * merges, so it never merges into a branch that is gone.
	 */
	private async mergeStack(layers: readonly IAgentPrLink[], top: IVoltPullRequestDetail): Promise<void> {
		const open = layers.filter(layer => isOpenState(layer.snapshot?.state));
		if (!open.length) {
			return;
		}
		const method = this.mergeMethod(top);
		const trunk = layers[0].snapshot?.baseRefName ?? top.baseRefName;
		const { confirmed } = await this.dialogService.confirm({
			message: localize('voltPr.confirmMergeStack', "Merge {0} pull requests into {1}?", open.length, trunk),
			detail: `${open.map(layer => `#${layer.number} ${layer.snapshot?.title ?? ''}`).join('\n')}\n\n${MERGE_LABELS[method]}`,
			primaryButton: localize('voltPr.mergeStackButton', "Merge Stack"),
		});
		if (!confirmed) {
			return;
		}
		await this.run(localize('voltPr.mergeStackBusy', "Merging the stack…"), async () => {
			for (const layer of open) {
				const request = { repo: layer.repo, number: layer.number };
				let [fresh] = await this.pullRequests.api.getMany([request]);
				if (!fresh || !isOpenState(fresh.state)) {
					continue;
				}
				if (fresh.state === 'draft') {
					throw new Error(localize('voltPr.stackDraft', "#{0} is a draft; mark it ready first.", fresh.number));
				}
				if (fresh.baseRefName !== trunk) {
					await this.pullRequests.api.setBase({ ...request, base: trunk });
					[fresh] = await this.pullRequests.api.getMany([request]);
				}
				// Only the commits the user saw in the stack go in: a push since then fails the merge.
				await this.pullRequests.api.merge({ ...request, method, headOid: layer.snapshot?.headRefOid ?? fresh.headRefOid, deleteBranch: false });
			}
		});
	}

	/**
	 * Runs an action with the header showing it is busy (`inMergeButton`: inside the merge button);
	 * errors become notifications; the pull request is read again after.
	 */
	private async run(label: string, action: () => Promise<unknown>, reload = true, inMergeButton = false): Promise<void> {
		if (this.busy) {
			return;
		}
		this.busy = label;
		this.busyInMerge = inMergeButton && !!this.mergeButton?.button.isConnected;
		this.element.classList.add('busy');
		this.element.setAttribute('aria-busy', 'true');
		let status: HTMLElement | undefined;
		if (this.busyInMerge) {
			this.syncMergeButton();
		} else {
			status = append(this.element, $('.volt-pr-busy'));
			status.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
			append(status, $('span')).textContent = label;
		}
		try {
			await action();
		} catch (err) {
			const code = voltPrErrorCode(err);
			const message = code === 'stale'
				? localize('voltPr.staleHead', "Someone pushed to the branch since you looked. Review the new commits and try again.")
				: voltPrErrorMessage(err);
			this.notificationService.error(message);
		} finally {
			this.busy = undefined;
			this.element.classList.remove('busy');
			this.element.removeAttribute('aria-busy');
			status?.remove();
			if (this.busyInMerge) {
				this.busyInMerge = false;
				// A failed merge reads back the same pull request, which draws nothing: put the button back here.
				this.syncMergeButton();
			}
			if (reload) {
				await this.load(false);
				// Stack actions change the other layers too: read every linked pull request again.
				void this.pullRequests.refresh();
			} else {
				this.render();
			}
		}
	}

	/** The merge button shows the running merge (a spinner and "Merging…") in place of its icon and label. */
	private syncMergeButton(): void {
		const merge = this.mergeButton;
		if (!merge?.button.isConnected) {
			return;
		}
		const busy = this.busyInMerge ? this.busy : undefined;
		merge.button.classList.toggle('busy', !!busy);
		if (busy) {
			merge.button.setAttribute('aria-busy', 'true');
		} else {
			merge.button.removeAttribute('aria-busy');
		}
		merge.button.replaceChildren(renderIcon(busy ? ThemeIcon.modify(Codicon.loading, 'spin') : merge.icon), $('span', undefined, busy ?? merge.label));
		merge.button.disabled = !merge.enabled || !!this.busy;
	}

	private async copy(text: string, message: string): Promise<void> {
		await this.clipboardService.writeText(text);
		this.notificationService.info(message);
	}

	//#endregion

	//#region DOM helpers

	private markdown(parent: HTMLElement, text: string, store: DisposableStore = this.renderStore): void {
		renderMarkdownInto(parent, text, {
			markdownRenderer: this.markdownRenderer,
			store,
			blockState: {},
			onToggle: () => undefined,
			onScroll: () => undefined,
			instantiationService: this.instantiationService,
			languageService: this.languageService,
			onOpenUrl: url => void this.openerService.open(url),
		});
	}

	private onClick(element: HTMLElement, handler: (e: MouseEvent) => unknown, onlySelf = false): void {
		this.renderStore.add(addDisposableListener(element, 'click', e => {
			if (onlySelf && (e.target as HTMLElement).closest('button')) {
				return;
			}
			EventHelper.stop(e, true);
			void handler(e);
		}));
	}

	private button(parent: HTMLElement, label: string, handler: (e?: MouseEvent) => unknown, kind: 'primary' | 'secondary' | 'ghost' | 'danger' | 'armed' = 'secondary', icon?: ThemeIcon): HTMLButtonElement {
		const button = append(parent, $(`button.volt-pr-button.${kind}`)) as HTMLButtonElement;
		button.type = 'button';
		if (icon) {
			button.appendChild(renderIcon(icon));
		}
		append(button, $('span')).textContent = label;
		button.disabled = !!this.busy;
		this.onClick(button, e => handler(e));
		return button;
	}

	/** The dot grid in the Tests tab while a test run of this pull request is going. */
	private syncTestsTabMark(): void {
		const mark = this.testsTabMark;
		if (!mark?.isConnected) {
			return;
		}
		const running = !!this.detail && isPrTestsRunning(this.detail.key);
		if (running === !!mark.firstChild) {
			return;
		}
		if (running) {
			mark.appendChild(createDotGridLoader(mark));
			mark.setAttribute('role', 'img');
			mark.setAttribute('aria-label', localize('voltPr.tab.testsRunning', "Tests running"));
		} else {
			mark.replaceChildren();
			mark.removeAttribute('role');
			mark.removeAttribute('aria-label');
		}
	}

	private iconButton(parent: HTMLElement, icon: ThemeIcon, label: string, handler: (button: HTMLButtonElement) => unknown): HTMLButtonElement {
		const button = append(parent, $('button.volt-pr-icon-button')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		button.setAttribute('aria-label', label);
		setAgentTooltip(button, label);
		this.onClick(button, () => handler(button));
		return button;
	}

	/** The changes could not be read: what went wrong in plain words, and a way to try again. */
	private renderPatchError(parent: HTMLElement, error: unknown, key: string): void {
		const raw = voltPrErrorMessage(error);
		const offline = /error connecting|ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|network|timed? ?out|fetch failed/i.test(raw);
		const notice = append(parent, $('.volt-pr-notice.titled.danger.volt-pr-load-error'));
		notice.setAttribute('role', 'alert');
		append(notice, $('span.volt-pr-notice-icon')).appendChild(renderIcon(offline ? Codicon.debugDisconnect : Codicon.warning));
		const text = append(notice, $('span.volt-pr-notice-text'));
		append(text, $('span.volt-pr-notice-title')).textContent = offline
			? localize('voltPr.patchOfflineTitle', "Can't reach GitHub")
			: localize('voltPr.patchFailedTitle', "Couldn't load the changes");
		const detail = append(text, $('span.volt-pr-notice-detail'));
		detail.textContent = offline
			? localize('voltPr.patchOfflineDetail', "The changes couldn't be loaded. Check your internet connection and try again.")
			: raw;
		if (offline) {
			setAgentTooltip(detail, raw);
		}
		this.button(notice, localize('voltPr.retry', "Retry"), () => {
			this.patches.delete(key);
			this.render();
		}, 'secondary', Codicon.refresh);
	}

	private linkButton(parent: HTMLElement, label: string, handler: () => unknown): HTMLButtonElement {
		const button = append(parent, $('button.volt-pr-link-button')) as HTMLButtonElement;
		button.type = 'button';
		button.textContent = label;
		this.onClick(button, () => handler());
		return button;
	}

	//#endregion

	override dispose(): void {
		this.element.remove();
		this.shell.remove();
		super.dispose();
	}
}

function checkStateLabel(state: IVoltPrCheck['state']): string {
	switch (state) {
		case 'success': return localize('voltPr.checkPassed', "Passed");
		case 'failure': return localize('voltPr.checkFailed', "Failed");
		case 'pending': return localize('voltPr.checkRunning', "Running");
		case 'cancelled': return localize('voltPr.checkCancelled', "Cancelled");
		case 'skipped': return localize('voltPr.checkSkipped', "Skipped");
		case 'neutral': return localize('voltPr.checkNeutral', "Neutral");
	}
}

function reviewVerb(state: IVoltPrReview['state']): string {
	switch (state) {
		case 'approved': return localize('voltPr.r.approvedThese', "approved these changes");
		case 'changesRequested': return localize('voltPr.r.requestedChanges', "requested changes");
		case 'dismissed': return localize('voltPr.r.dismissed', "review was dismissed");
		default: return localize('voltPr.r.reviewed', "reviewed");
	}
}

/** "Ask a question": the pull request in the composer, the question left to the user. */
function buildAskPrompt(pr: IVoltPullRequestDetail): string {
	return [
		`About pull request #${pr.number} (${pr.url}), ${pr.headRefName} -> ${pr.baseRefName}: `,
	].join('\n');
}

function colorDot(color: string): HTMLElement {
	const dot = $('span.volt-pr-color-dot');
	dot.style.background = /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : '#888';
	return dot;
}
