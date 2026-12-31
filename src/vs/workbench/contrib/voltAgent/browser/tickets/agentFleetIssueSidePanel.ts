/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentFleetIssueSidePanel.css';
import { $, addDisposableListener, append, EventHelper, EventType, getWindow } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { Action } from '../../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isAbsolute, posix } from '../../../../../base/common/path.js';
import { language } from '../../../../../base/common/platform.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { FileKind, IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { artifactKind, artifactSessions, IVoltArtifact } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { DEFAULT_LABELS_CONTAINER, IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IAgentHistoryService, IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { IAgentPrLink } from '../../common/agentPullRequests.js';
import { compileTicketContext, filterTicketContext, ITicketContextItem, TicketContextKind } from '../../common/agentTicketContext.js';
import { createFleetIconButton } from '../fleet/fleetKit.js';
import { IAgentArtifactActions } from '../artifacts/agentArtifactActions.js';
import { IAgentArtifactService } from '../artifacts/agentArtifactService.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createAgentScrollable } from '../editor/agentScrollable.js';
import { OPEN_PULL_REQUEST_COMMAND_ID } from '../pullRequests/agentPullRequestCommands.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { IVoltMenuHandle, IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { AgentFleetIssueActions, IFleetIssue, modelName, prLabel } from './agentFleetIssueModel.js';
import { FleetIssueWork, pullRequestIcon, pullRequestTone } from './agentFleetIssueParts.js';
import { IAgentTicketLogService } from './agentTicketLog.js';
import { IAgentTicketService } from './agentTicketService.js';

export type SidePanelTab = 'agents' | 'context' | 'artifacts';

const TABS: readonly SidePanelTab[] = ['agents', 'context', 'artifacts'];
const TAB_KEY = 'volt.fleet.issuePage.sidePanel.tab';
const ROW_HEIGHT = 22;
/** A middle dot between the short facts of a line. */
const SEPARATOR = ' \u00b7 ';
const DAY_MS = 24 * 60 * 60 * 1000;

//#region Rows

type PanelRow =
	| { readonly type: 'group'; readonly id: string; readonly label: string; readonly count: number }
	| { readonly type: 'entry'; readonly id: string; readonly item: ITicketContextItem; readonly note: string; readonly open?: () => void }
	| { readonly type: 'text'; readonly id: string; readonly text: string }
	| { readonly type: 'file'; readonly id: string; readonly name: string; readonly description?: string; readonly resource: URI; readonly category: ArtifactCategory; readonly open: () => void }
	| { readonly type: 'pr'; readonly id: string; readonly link: IAgentPrLink; readonly open: () => void };

type Row<T extends PanelRow['type']> = Extract<PanelRow, { readonly type: T }>;

const KIND_ICONS: Readonly<Record<TicketContextKind, ThemeIcon>> = {
	decision: Codicon.law,
	step: Codicon.debugStepOver,
	finding: Codicon.eye,
	blocker: Codicon.warning,
	handoff: Codicon.arrowSwap,
	started: Codicon.debugStart,
	finished: Codicon.passFilled,
	failed: Codicon.error,
	pr: Codicon.gitPullRequest,
	merged: Codicon.gitMerge,
	artifact: Codicon.file,
};

function kindLabel(kind: TicketContextKind): string {
	switch (kind) {
		case 'decision': return localize('voltIssuePanel.kind.decision', "Decision");
		case 'step': return localize('voltIssuePanel.kind.step', "Step");
		case 'finding': return localize('voltIssuePanel.kind.finding', "Finding");
		case 'blocker': return localize('voltIssuePanel.kind.blocker', "Blocker");
		case 'handoff': return localize('voltIssuePanel.kind.handoff', "Hand-off");
		case 'started': return localize('voltIssuePanel.kind.started', "Agent started");
		case 'finished': return localize('voltIssuePanel.kind.finished', "Agent finished");
		case 'failed': return localize('voltIssuePanel.kind.failed', "Agent failed");
		case 'pr': return localize('voltIssuePanel.kind.pr', "Pull request opened");
		case 'merged': return localize('voltIssuePanel.kind.merged', "Pull request merged");
		case 'artifact': return localize('voltIssuePanel.kind.artifact', "Artifact");
	}
}

function isMedia(kind: string | undefined): boolean {
	return kind === 'image' || kind === 'video' || kind === 'audio';
}

/** What the Artifacts tab sorts the work's output into, in this order. */
type ArtifactCategory = 'pullRequests' | 'code' | 'documents' | 'images' | 'video' | 'audio' | 'other';

const ARTIFACT_CATEGORIES: readonly { readonly id: ArtifactCategory; readonly label: string; readonly icon: ThemeIcon; readonly tooltip: string }[] = [
	{ id: 'pullRequests', label: localize('voltIssuePanel.cat.prs', "Pull requests"), icon: Codicon.gitPullRequest, tooltip: localize('voltIssuePanel.cat.prsTip', "Pull requests of this issue's chats") },
	{ id: 'code', label: localize('voltIssuePanel.cat.code', "Code changes"), icon: Codicon.code, tooltip: localize('voltIssuePanel.cat.codeTip', "Source and text files the agents changed or named") },
	{ id: 'documents', label: localize('voltIssuePanel.cat.documents', "Documents"), icon: Codicon.book, tooltip: localize('voltIssuePanel.cat.documentsTip', "Documents, spreadsheets and presentations") },
	{ id: 'images', label: localize('voltIssuePanel.cat.images', "Images"), icon: Codicon.fileMedia, tooltip: localize('voltIssuePanel.cat.imagesTip', "Pictures, screenshots and diagrams") },
	{ id: 'video', label: localize('voltIssuePanel.cat.video', "Video"), icon: Codicon.deviceCameraVideo, tooltip: localize('voltIssuePanel.cat.videoTip', "Videos and screen recordings") },
	{ id: 'audio', label: localize('voltIssuePanel.cat.audio', "Audio"), icon: Codicon.unmute, tooltip: localize('voltIssuePanel.cat.audioTip', "Sound and voice files") },
	{ id: 'other', label: localize('voltIssuePanel.cat.other', "Other files"), icon: Codicon.fileBinary, tooltip: localize('voltIssuePanel.cat.otherTip', "Everything else the work left") },
];

const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|c|cc|cpp|cxx|h|hh|hpp|cs|php|scala|sh|bash|zsh|fish|ps1|sql|css|scss|sass|less|html?|vue|svelte|astro|json[c5]?|ya?ml|toml|xml|md|mdx|graphql|gql|proto|lua|dart|exs?|erl|hs|ml|r|m|mm|gradle|tf|ini|cfg|conf|env|lock|txt|csv|ipynb|prisma|sol|zig|nim|clj|elm)$/i;
const CODE_NAME = /^(?:Dockerfile|Makefile|Rakefile|Gemfile|Procfile|Justfile|Containerfile)$/;

function artifactCategory(kind: string | undefined, name: string): ArtifactCategory {
	switch (kind) {
		case 'document': case 'spreadsheet': case 'presentation': return 'documents';
		case 'image': return 'images';
		case 'video': return 'video';
		case 'audio': return 'audio';
	}
	return CODE_FILE.test(name) || CODE_NAME.test(name) ? 'code' : 'other';
}

function entryIcon(item: ITicketContextItem): ThemeIcon {
	return item.kind === 'artifact' && isMedia(item.detail) ? Codicon.fileMedia : KIND_ICONS[item.kind];
}

class PanelDelegate implements IListVirtualDelegate<PanelRow> {
	/** For text an estimate, until its row is measured. */
	getHeight(row: PanelRow): number {
		return row.type === 'text' ? Math.ceil(row.text.length / 45) * 18 + 6 : ROW_HEIGHT;
	}

	getTemplateId(row: PanelRow): string {
		return row.type;
	}

	hasDynamicHeight(row: PanelRow): boolean {
		return row.type === 'text';
	}
}

class GroupRenderer implements ITreeRenderer<PanelRow, void, { readonly label: HTMLElement; readonly count: HTMLElement }> {
	readonly templateId = 'group';

	renderTemplate(container: HTMLElement) {
		const el = append(container, $('.volt-issue-panel-group'));
		return { label: append(el, $('span.label')), count: append(el, $('span.count')) };
	}

	renderElement({ element }: ITreeNode<PanelRow>, _index: number, t: { readonly label: HTMLElement; readonly count: HTMLElement }): void {
		const row = element as Row<'group'>;
		t.label.textContent = row.label;
		t.count.textContent = String(row.count);
	}

	disposeTemplate(): void { }
}

interface IEntryTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly note: HTMLElement;
	readonly when: HTMLElement;
}

class EntryRenderer implements ITreeRenderer<PanelRow, void, IEntryTemplate> {
	readonly templateId = 'entry';

	renderTemplate(container: HTMLElement): IEntryTemplate {
		const row = append(container, $('.volt-issue-panel-entry'));
		return { row, icon: append(row, $('span.icon')), title: append(row, $('span.title')), note: append(row, $('span.note')), when: append(row, $('span.when')) };
	}

	renderElement({ element }: ITreeNode<PanelRow>, _index: number, t: IEntryTemplate): void {
		const { item, note } = element as Row<'entry'>;
		t.row.className = `volt-issue-panel-entry ${item.source} ${item.kind}`;
		t.row.title = [kindLabel(item.kind), item.title, note, new Date(item.at).toLocaleString(language)].filter(Boolean).join('\n');
		t.icon.replaceChildren(renderIcon(entryIcon(item)));
		t.title.textContent = item.title;
		t.note.textContent = note;
		t.when.textContent = fromNow(item.at, true);
	}

	disposeTemplate(): void { }
}

class TextRenderer implements ITreeRenderer<PanelRow, void, HTMLElement> {
	readonly templateId = 'text';

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-issue-panel-text'));
	}

	renderElement({ element }: ITreeNode<PanelRow>, _index: number, el: HTMLElement): void {
		el.textContent = (element as Row<'text'>).text;
	}

	disposeTemplate(): void { }
}

class FileRenderer implements ITreeRenderer<PanelRow, void, IResourceLabel> {
	readonly templateId = 'file';

	constructor(private readonly labels: ResourceLabels) { }

	renderTemplate(container: HTMLElement): IResourceLabel {
		return this.labels.create(append(container, $('.volt-issue-panel-file')));
	}

	renderElement({ element }: ITreeNode<PanelRow>, _index: number, label: IResourceLabel): void {
		const row = element as Row<'file'>;
		label.setResource({ resource: row.resource, name: row.name, description: row.description }, { fileKind: FileKind.FILE });
	}

	disposeTemplate(label: IResourceLabel): void {
		label.dispose();
	}
}

interface IPullRequestTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly additions: HTMLElement;
	readonly deletions: HTMLElement;
}

class PullRequestRenderer implements ITreeRenderer<PanelRow, void, IPullRequestTemplate> {
	readonly templateId = 'pr';

	renderTemplate(container: HTMLElement): IPullRequestTemplate {
		const row = append(container, $('.volt-issue-panel-pr'));
		return { row, icon: append(row, $('span.icon')), title: append(row, $('span.title')), additions: append(row, $('span.additions')), deletions: append(row, $('span.deletions')) };
	}

	renderElement({ element }: ITreeNode<PanelRow>, _index: number, t: IPullRequestTemplate): void {
		const { link } = element as Row<'pr'>;
		t.icon.className = `icon ${pullRequestTone(link)}`;
		t.icon.replaceChildren(renderIcon(pullRequestIcon(link)));
		t.title.textContent = pullRequestTitle(link);
		t.row.title = [pullRequestTitle(link), link.snapshot?.state].filter(Boolean).join('\n');
		t.additions.textContent = link.snapshot ? `+${link.snapshot.additions}` : '';
		t.deletions.textContent = link.snapshot ? `-${link.snapshot.deletions}` : '';
	}

	disposeTemplate(): void { }
}

function pullRequestTitle(link: IAgentPrLink): string {
	return `${prLabel(link)} ${link.snapshot?.title ?? ''}`.trim();
}

function rowAriaLabel(row: PanelRow): string {
	switch (row.type) {
		case 'group': return localize('voltIssuePanel.groupAria', "{0}, {1} items", row.label, row.count);
		case 'entry': return [kindLabel(row.item.kind), row.item.title, row.note, fromNow(row.item.at, true)].filter(Boolean).join(', ');
		case 'text': return row.text;
		case 'file': return [row.name, row.description].filter(Boolean).join(', ');
		case 'pr': return [pullRequestTitle(row.link), row.link.snapshot && localize('voltIssuePanel.prAria', "{0}, {1} additions, {2} deletions", row.link.snapshot.state, row.link.snapshot.additions, row.link.snapshot.deletions)].filter(Boolean).join(', ');
	}
}

//#endregion

//#region Filter

type KindGroup = 'decisions' | 'findings' | 'blockers' | 'steps' | 'handoffs' | 'runs' | 'pullRequests' | 'artifacts';
type TimeRange = 'any' | 'day' | 'week' | 'month';

const KIND_GROUPS: readonly { readonly id: KindGroup; readonly label: string; readonly icon: ThemeIcon; readonly kinds: readonly TicketContextKind[] }[] = [
	{ id: 'decisions', label: localize('voltIssuePanel.kinds.decisions', "Decisions"), icon: KIND_ICONS.decision, kinds: ['decision'] },
	{ id: 'findings', label: localize('voltIssuePanel.kinds.findings', "Findings"), icon: KIND_ICONS.finding, kinds: ['finding'] },
	{ id: 'blockers', label: localize('voltIssuePanel.kinds.blockers', "Blockers"), icon: KIND_ICONS.blocker, kinds: ['blocker'] },
	{ id: 'steps', label: localize('voltIssuePanel.kinds.steps', "Steps"), icon: KIND_ICONS.step, kinds: ['step'] },
	{ id: 'handoffs', label: localize('voltIssuePanel.kinds.handoffs', "Hand-offs"), icon: KIND_ICONS.handoff, kinds: ['handoff'] },
	{ id: 'runs', label: localize('voltIssuePanel.kinds.runs', "Agent runs"), icon: KIND_ICONS.started, kinds: ['started', 'finished', 'failed'] },
	{ id: 'pullRequests', label: localize('voltIssuePanel.kinds.pullRequests', "Pull requests"), icon: KIND_ICONS.pr, kinds: ['pr', 'merged'] },
	{ id: 'artifacts', label: localize('voltIssuePanel.kinds.artifacts', "Artifacts"), icon: KIND_ICONS.artifact, kinds: ['artifact'] },
];

const TIME_RANGES: readonly { readonly id: TimeRange; readonly label: string; readonly ms?: number }[] = [
	{ id: 'any', label: localize('voltIssuePanel.time.any', "Any time") },
	{ id: 'day', label: localize('voltIssuePanel.time.day', "Last 24 hours"), ms: DAY_MS },
	{ id: 'week', label: localize('voltIssuePanel.time.week', "Last 7 days"), ms: 7 * DAY_MS },
	{ id: 'month', label: localize('voltIssuePanel.time.month', "Last 30 days"), ms: 30 * DAY_MS },
];

function toggle<T>(set: Set<T>, value: T): void {
	if (!set.delete(value)) {
		set.add(value);
	}
}

//#endregion

/** What the panel shows of one issue, read again on every paint. */
interface IPanelData {
	readonly chats: readonly IAgentSessionMeta[];
	readonly items: readonly ITicketContextItem[];
	readonly pullRequests: readonly Row<'pr'>[];
	/** Every file the work left, each with its kind. */
	readonly files: readonly Row<'file'>[];
}

/**
 * The work done on an issue, beside its page. Agents lists who worked on it and what each cost,
 * Context the history compiled from all of them (what they recorded with `log_ticket`, and what Volt
 * saw happen), Artifacts the pull requests, files and media they left.
 */
export class AgentFleetIssueSidePanel extends Disposable {

	readonly element = $('.volt-issue-panel');

	private readonly _onDidRequestRefresh = this._register(new Emitter<void>());
	/** The user asked for fresh data: the page reads the issue again. */
	readonly onDidRequestRefresh = this._onDidRequestRefresh.event;

	private readonly _onDidChangeTab = this._register(new Emitter<void>());
	readonly onDidChangeTab = this._onDidChangeTab.event;

	private readonly tabs = new Map<SidePanelTab, { readonly button: HTMLButtonElement; readonly count: HTMLElement; readonly body: HTMLElement }>();
	private readonly tabsRow: HTMLElement;
	private readonly indicator: HTMLElement;
	private readonly toolbar: ActionBar;
	private readonly collapseAction: Action;
	private readonly refreshAction: Action;

	private readonly work: FleetIssueWork;
	private readonly workScrollHost: HTMLElement;
	private readonly workScroll;

	private readonly summary: HTMLElement;
	private readonly hint: HTMLElement;
	private readonly filterBox: HTMLElement;
	private readonly filterInput: InputBox;
	private readonly filterLine: HTMLElement;
	private readonly filterCount: HTMLElement;
	private readonly clearButton: Button;
	private readonly contextHost: HTMLElement;
	private readonly contextTree: WorkbenchObjectTree<PanelRow>;
	private readonly contextEmpty: HTMLElement;

	private readonly artifactsHost: HTMLElement;
	private readonly artifactsTree: WorkbenchObjectTree<PanelRow>;
	private readonly artifactsEmpty: HTMLElement;
	private readonly artifactsFilterBox: HTMLElement;
	private readonly artifactsInput: InputBox;
	private readonly artifactsFilterButton: HTMLButtonElement;
	private readonly artifactsFilterLine: HTMLElement;
	private readonly artifactsFilterCount: HTMLElement;
	private readonly artifactKinds = new Set<ArtifactCategory>();
	/** Which kinds the shown issue has, with how many of each, for the filter menu. */
	private artifactCounts = new Map<ArtifactCategory, number>();
	private readonly contextFilterButton: HTMLButtonElement;
	private readonly buttonStore = this._register(new DisposableStore());

	private readonly filterMenu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private readonly filterChats = new Set<string>();
	private readonly filterKinds = new Set<KindGroup>();
	private filterTime: TimeRange = 'any';

	private tab: SidePanelTab;
	private issue: IFleetIssue | undefined;
	private visible = false;
	private shownContext: string | undefined;
	private shownArtifacts: string | undefined;
	private readonly repaint: RunOnceScheduler;

	constructor(
		private readonly actions: AgentFleetIssueActions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IStorageService private readonly storage: IStorageService,
		@ICommandService private readonly commands: ICommandService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notifications: INotificationService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentTicketLogService private readonly ticketLog: IAgentTicketLogService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@IAgentArtifactActions private readonly artifactActions: IAgentArtifactActions,
	) {
		super();
		const stored = this.storage.get(TAB_KEY, StorageScope.PROFILE) as SidePanelTab | undefined;
		this.tab = stored && TABS.includes(stored) ? stored : 'context';
		this.repaint = this._register(new RunOnceScheduler(() => this.paint(), 200));
		this.element.setAttribute('role', 'complementary');
		this.element.setAttribute('aria-label', localize('voltIssuePanel.aria', "Work on this issue"));

		// Header: the tabs, and the shown one's actions.
		const header = append(this.element, $('.volt-issue-panel-header'));
		this.tabsRow = append(header, $('.volt-fleet-tabs'));
		this.tabsRow.setAttribute('role', 'tablist');
		this.tabsRow.setAttribute('aria-label', localize('voltIssuePanel.tabsAria', "Work"));
		this.indicator = append(this.tabsRow, $('.volt-fleet-tabs-indicator'));
		this.indicator.setAttribute('aria-hidden', 'true');
		const agentsBody = this.createTab('agents', localize('voltIssuePanel.tab.agents', "Agents"));
		const contextBody = this.createTab('context', localize('voltIssuePanel.tab.context', "Context"));
		const artifactsBody = this.createTab('artifacts', localize('voltIssuePanel.tab.artifacts', "Artifacts"));
		const tabsObserver = new (getWindow(this.tabsRow).ResizeObserver)(() => this.placeIndicator());
		this.tabs.forEach(({ button }) => tabsObserver.observe(button));
		this._register(toDisposable(() => tabsObserver.disconnect()));

		this.toolbar = this._register(new ActionBar(append(header, $('.volt-issue-panel-toolbar')), { ariaLabel: localize('voltIssuePanel.actionsAria', "Work actions") }));
		this.collapseAction = this._register(new Action('voltIssuePanel.collapseAll', localize('voltIssuePanel.collapseAll', "Collapse All"), ThemeIcon.asClassName(Codicon.collapseAll), true, async () => this.contextTree.collapseAll()));
		this.refreshAction = this._register(new Action('voltIssuePanel.refresh', localize('voltIssuePanel.refresh', "Refresh"), ThemeIcon.asClassName(Codicon.refresh), true, () => this.refresh()));

		// Agents: the lists are as tall as their rows, so the tab scrolls around them.
		this.workScrollHost = $('.volt-issue-panel-scroll');
		this.work = this._register(this.instantiationService.createInstance(FleetIssueWork, this.actions, { pullRequests: false, started: true }));
		this.workScrollHost.appendChild(this.work.element);
		this.workScroll = this._register(createAgentScrollable(this.workScrollHost, { verticalScrollbarSize: 6 }));
		agentsBody.appendChild(this.workScroll.getDomNode());
		const workObserver = new (getWindow(this.element).ResizeObserver)(() => this.workScroll.scanDomNode());
		workObserver.observe(this.work.element);
		this._register(toDisposable(() => workObserver.disconnect()));

		const labels = this._register(this.instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));

		// Context
		this.summary = append(contextBody, $('.volt-issue-panel-summary'));
		this.hint = append(contextBody, $('p.volt-issue-panel-hint'));
		this.hint.textContent = localize('voltIssuePanel.noneRecorded', "Nothing recorded yet. Agents record decisions with log_ticket as they work.");
		this.filterBox = append(contextBody, $('.volt-issue-panel-filter'));
		this.filterInput = this._register(new InputBox(this.filterBox, this.contextViewService, {
			placeholder: localize('voltIssuePanel.filterContext', "Filter context"),
			ariaLabel: localize('voltIssuePanel.filterContext', "Filter context"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		// Filter by chat, time and kind: a menu from the button beside the field, as VS Code's views filter.
		this.contextFilterButton = createFleetIconButton(this.filterBox, this.buttonStore, Codicon.filter, localize('voltIssuePanel.filterBy', "Filter by Chat, Time or Kind"), anchor => this.showFilterMenu(anchor));
		this._register(this.filterInput.onDidChange(() => this.paintContext()));
		this._register(addDisposableListener(this.filterInput.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.filterInput.value) {
				EventHelper.stop(e, true);
				this.filterInput.value = '';
			} else if (e.key === 'ArrowDown') {
				EventHelper.stop(e, true);
				this.contextTree.domFocus();
				if (!this.contextTree.getFocus().length) {
					this.contextTree.focusFirst();
				}
			}
		}));
		this.filterLine = append(contextBody, $('.volt-issue-panel-filter-line'));
		this.filterCount = append(this.filterLine, $('span.count'));
		this.filterCount.setAttribute('role', 'status');
		this.clearButton = this._register(createVoltButton(this.filterLine, 'ghost'));
		this.clearButton.label = localize('voltIssuePanel.clear', "Clear");
		this._register(this.clearButton.onDidClick(() => this.clearFilters()));
		this.contextHost = append(contextBody, $('.volt-issue-panel-tree.show-file-icons'));
		this.contextTree = this.createTree(this.contextHost, labels, localize('voltIssuePanel.contextAria', "Context of this issue"));
		this.contextEmpty = append(contextBody, $('p.volt-issue-panel-empty'));

		// Artifacts: one-click kinds (code changes, images, video...) and a text filter over the names.
		this.artifactsFilterBox = append(artifactsBody, $('.volt-issue-panel-filter'));
		this.artifactsInput = this._register(new InputBox(this.artifactsFilterBox, this.contextViewService, {
			placeholder: localize('voltIssuePanel.filterArtifacts', "Filter artifacts"),
			ariaLabel: localize('voltIssuePanel.filterArtifacts', "Filter artifacts"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this.artifactsInput.onDidChange(() => this.repaintArtifacts()));
		this._register(addDisposableListener(this.artifactsInput.inputElement, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.artifactsInput.value) {
				EventHelper.stop(e, true);
				this.artifactsInput.value = '';
			} else if (e.key === 'ArrowDown') {
				EventHelper.stop(e, true);
				this.artifactsTree.domFocus();
				if (!this.artifactsTree.getFocus().length) {
					this.artifactsTree.focusFirst();
				}
			}
		}));
		this.artifactsFilterButton = createFleetIconButton(this.artifactsFilterBox, this.buttonStore, Codicon.filter, localize('voltIssuePanel.filterKinds', "Filter by Kind"), anchor => this.showArtifactsMenu(anchor));
		this.artifactsFilterLine = append(artifactsBody, $('.volt-issue-panel-filter-line'));
		this.artifactsFilterCount = append(this.artifactsFilterLine, $('span.count'));
		this.artifactsFilterCount.setAttribute('role', 'status');
		const clearArtifacts = this._register(createVoltButton(this.artifactsFilterLine, 'ghost'));
		clearArtifacts.label = localize('voltIssuePanel.clear', "Clear");
		this._register(clearArtifacts.onDidClick(() => {
			this.artifactKinds.clear();
			this.artifactsInput.value = '';
			this.repaintArtifacts();
			this.artifactsInput.focus();
		}));
		this.artifactsHost = append(artifactsBody, $('.volt-issue-panel-tree.show-file-icons'));
		this.artifactsTree = this.createTree(this.artifactsHost, labels, localize('voltIssuePanel.artifactsAria', "Artifacts of this issue"));
		this.artifactsEmpty = append(artifactsBody, $('p.volt-issue-panel-empty'));
		this.artifactsEmpty.textContent = localize('voltIssuePanel.noArtifacts', "No pull requests, files or media yet.");

		const later = () => this.repaint.schedule();
		this._register(this.ticketLog.onDidChange(later));
		this._register(this.artifacts.onDidChange(later));
		this._register(this.tickets.onDidChange(later));
		this._register(this.pullRequests.onDidChange(later));
		// Chats report often while they work: painted at a steady pace, not after they go quiet.
		this._register(this.history.onDidChange(() => !this.repaint.isScheduled() && this.repaint.schedule()));
		void this.ticketLog.whenReady.then(later);

		this.applyTab();
	}

	private createTab(id: SidePanelTab, label: string): HTMLElement {
		const button = append(this.tabsRow, $('button.volt-fleet-tabs-tab')) as HTMLButtonElement;
		button.type = 'button';
		button.id = `volt-issue-panel-tab-${id}`;
		button.setAttribute('role', 'tab');
		append(button, $('span.label')).textContent = label;
		const count = append(button, $('span.volt-fleet-tab-count'));
		const body = append(this.element, $(`.volt-issue-panel-body.${id}`));
		body.id = `volt-issue-panel-body-${id}`;
		body.setAttribute('role', 'tabpanel');
		body.setAttribute('aria-labelledby', button.id);
		button.setAttribute('aria-controls', body.id);
		this._register(addDisposableListener(button, EventType.CLICK, () => this.showTab(id)));
		this._register(addDisposableListener(button, EventType.KEY_DOWN, e => {
			const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
			if (delta) {
				EventHelper.stop(e, true);
				const next = TABS[(TABS.indexOf(id) + delta + TABS.length) % TABS.length];
				this.showTab(next);
				this.tabs.get(next)?.button.focus();
			}
		}));
		this.tabs.set(id, { button, count, body });
		return body;
	}

	private createTree(host: HTMLElement, labels: ResourceLabels, ariaLabel: string): WorkbenchObjectTree<PanelRow> {
		const tree = this._register(this.instantiationService.createInstance(WorkbenchObjectTree<PanelRow>, 'VoltIssuePanel', host, new PanelDelegate(),
			[new GroupRenderer(), new EntryRenderer(), new TextRenderer(), new FileRenderer(labels), new PullRequestRenderer()], {
			identityProvider: { getId: (row: PanelRow) => row.id },
			accessibilityProvider: { getWidgetAriaLabel: () => ariaLabel, getAriaLabel: rowAriaLabel },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			supportDynamicHeights: true,
			setRowLineHeight: false,
			alwaysConsumeMouseWheel: false,
		}));
		this._register(tree.onDidOpen(e => {
			const row = e.element;
			if (row && row.type !== 'group' && row.type !== 'text') {
				row.open?.();
			}
		}));
		return tree;
	}

	//#region Showing

	show(issue: IFleetIssue): void {
		if (issue.key !== this.issue?.key) {
			// Filters name this issue's chats, and what was typed was about it.
			this.issue = issue;
			this.filterMenu.clear();
			this.resetFilters();
			this.contextTree.scrollTop = 0;
			this.artifactsTree.scrollTop = 0;
			this.workScroll.setScrollPosition({ scrollTop: 0 });
		}
		this.issue = issue;
		this.paint();
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) {
			return;
		}
		this.visible = visible;
		this.element.hidden = !visible;
		if (visible) {
			this.paint();
			this.layout();
		} else {
			this.filterMenu.clear();
		}
	}

	get shownTab(): SidePanelTab {
		return this.tab;
	}

	showTab(tab: SidePanelTab): void {
		if (tab === this.tab) {
			return;
		}
		this.tab = tab;
		this.storage.store(TAB_KEY, tab, StorageScope.PROFILE, StorageTarget.USER);
		this.filterMenu.clear();
		this.applyTab();
		this.paint();
		this.layout();
		this._onDidChangeTab.fire();
	}

	private applyTab(): void {
		for (const [id, { button, body }] of this.tabs) {
			const active = id === this.tab;
			button.classList.toggle('active', active);
			button.setAttribute('aria-selected', String(active));
			button.tabIndex = active ? 0 : -1;
			body.hidden = !active;
		}
		this.toolbar.clear();
		this.toolbar.push(this.tab === 'context' ? [this.collapseAction, this.refreshAction] : [this.refreshAction], { icon: true, label: false });
		this.placeIndicator();
	}

	private placeIndicator(): void {
		const button = this.tabs.get(this.tab)?.button;
		if (!button?.offsetWidth) {
			return;
		}
		this.indicator.style.width = `${button.offsetWidth}px`;
		this.indicator.style.transform = `translateX(${button.offsetLeft}px)`;
		if (!this.indicator.classList.contains('placed')) {
			// The first time it appears in place, without sliding there.
			void this.indicator.offsetWidth;
			this.indicator.classList.add('placed');
		}
	}

	/** After the panel's size changed. */
	layout(): void {
		if (!this.visible || !this.element.isConnected) {
			return;
		}
		if (this.tab === 'agents') {
			const height = this.tabs.get('agents')!.body.clientHeight;
			this.workScroll.getDomNode().style.height = `${height}px`;
			this.workScrollHost.style.height = `${height}px`;
			this.work.layout();
			this.workScroll.scanDomNode();
			return;
		}
		const [tree, host] = this.tab === 'context' ? [this.contextTree, this.contextHost] : [this.artifactsTree, this.artifactsHost];
		if (host.clientWidth) {
			tree.layout(host.clientHeight, host.clientWidth);
		}
	}

	private async refresh(): Promise<void> {
		this._onDidRequestRefresh.fire();
		const keys = this.issue?.pullRequests.map(link => link.key) ?? [];
		// A read that fails says so where pull requests are shown; the rest is still current.
		await Promise.allSettled([keys.length ? this.pullRequests.refresh(keys) : undefined, this.artifacts.listAll()]);
		this.shownContext = undefined;
		this.shownArtifacts = undefined;
		this.paint();
	}

	//#endregion

	//#region Data

	private readData(issue: IFleetIssue): IPanelData {
		// Each chat once, however many links name it.
		const ids = [...new Set(this.tickets.sessionsFor(issue.key))];
		const chats = ids.map(id => this.history.get(id)).filter((meta): meta is IAgentSessionMeta => !!meta);
		const known = new Set(ids);
		const log = this.ticketLog.entries(issue.key, ids);
		const artifacts = this.artifacts.ofSessions(ids);
		const chatOfArtifact = (artifact: IVoltArtifact) => artifact.sessionId && known.has(artifact.sessionId) ? artifact.sessionId : [...artifactSessions(artifact)].find(id => known.has(id));
		const items = compileTicketContext({
			log,
			chats: chats.map(chat => ({ id: chat.id, title: chat.title || untitled(), createdAt: chat.createdAt, updatedAt: chat.updatedAt, status: chat.status, turnCount: chat.turnCount, model: chat.model, summary: chat.summary })),
			pullRequests: issue.pullRequests.map(link => ({
				key: link.key, number: link.number, url: link.url, linkedAt: link.linkedAt,
				title: link.snapshot?.title, state: link.snapshot?.state, createdAt: link.snapshot?.createdAt, mergedAt: link.snapshot?.mergedAt,
				chatId: this.pullRequests.sessionsFor(link.key).find(id => known.has(id)),
			})),
			artifacts: artifacts.map(artifact => ({ id: artifact.id, name: artifact.name, kind: artifact.kind, path: artifact.originalPath, createdAt: artifact.createdAt, chatId: chatOfArtifact(artifact) })),
		});

		const files: Row<'file'>[] = [];
		const listed = new Set<string>();
		for (const artifact of artifacts) {
			const resource = this.artifacts.fileResource(artifact);
			const relative = artifact.rootPath && artifact.originalPath.startsWith(artifact.rootPath) ? artifact.originalPath.slice(artifact.rootPath.length).replace(/\\/g, '/').replace(/^\/+/, '') : undefined;
			listed.add(resource.fsPath);
			if (relative) {
				listed.add(relative);
			}
			files.push({
				type: 'file', id: `${issue.key}/artifact/${artifact.id}`, name: artifact.name, description: folderOf(relative), resource,
				category: artifactCategory(artifact.kind, artifact.name),
				open: () => void this.artifactActions.open(artifact, {}, chatOfArtifact(artifact), true),
			});
		}
		// The files the log names, once each however many chats and checkouts touched them; the newest mention opens.
		for (const entry of [...log].sort((a, b) => b.at - a.at)) {
			for (const path of entry.files ?? []) {
				const name = posix.normalize(path.replace(/\\/g, '/'));
				const row = this.fileRow(`${issue.key}/named/${name}`, path, entry.chatId, issue);
				if (!listed.has(name) && !listed.has(row.resource.fsPath)) {
					listed.add(name);
					listed.add(row.resource.fsPath);
					files.push(row);
				}
			}
		}
		const pullRequests = issue.pullRequests.map((link): Row<'pr'> => ({ type: 'pr', id: `${issue.key}/pr/${link.key}`, link, open: () => this.openPullRequest(link.url, this.pullRequests.sessionsFor(link.key).find(id => known.has(id))) }));
		return { chats, items, pullRequests, files };
	}

	private fileRow(id: string, path: string, chatId: string, issue: IFleetIssue): Row<'file'> {
		const [root] = this.rootsOf(chatId, issue);
		const normal = posix.normalize(path.replace(/\\/g, '/'));
		return {
			type: 'file', id, name: posix.basename(normal), description: folderOf(normal),
			category: artifactCategory(artifactKind(normal), posix.basename(normal)),
			resource: isAbsolute(path) ? URI.file(path) : root ? joinPath(root, normal) : URI.file(`/${normal}`),
			open: () => void this.openFile(path, chatId, issue),
		};
	}

	/** Where a chat's relative paths start. Its own checkout first: once merged that is gone, the project is not. */
	private rootsOf(chatId: string, issue: IFleetIssue): URI[] {
		const worktree = this.history.get(chatId)?.worktreePath;
		return [worktree ? URI.file(worktree) : undefined, this.sessionContext.rootFor(chatId), issue.root].filter((root): root is URI => !!root);
	}

	private async openFile(path: string, chatId: string, issue: IFleetIssue): Promise<void> {
		const candidates = isAbsolute(path) ? [URI.file(path)] : this.rootsOf(chatId, issue).map(root => joinPath(root, path.replace(/\\/g, '/')));
		for (const resource of candidates) {
			const stat = await this.fileService.stat(resource).catch(() => undefined);
			if (stat && !stat.isDirectory) {
				await this.editorService.openEditor({ resource, options: { pinned: true } });
				return;
			}
		}
		this.notifications.info(localize('voltIssuePanel.fileGone', "{0} is no longer in this project.", path));
	}

	private openPullRequest(url: string, chatId: string | undefined): void {
		void this.commands.executeCommand(OPEN_PULL_REQUEST_COMMAND_ID, url, chatId ?? this.issue?.chats[0]?.id);
	}

	//#endregion

	//#region Painting

	private paint(): void {
		const issue = this.issue;
		if (!issue || !this.visible) {
			return;
		}
		const data = this.readData(issue);
		const count = (tab: SidePanelTab, value: number) => this.tabs.get(tab)!.count.textContent = value ? String(value) : '';
		count('agents', issue.chats.length);
		count('context', data.items.length);
		count('artifacts', data.pullRequests.length + data.files.length);
		switch (this.tab) {
			case 'agents': this.work.show(issue); break;
			case 'context': this.paintContext(data); break;
			case 'artifacts': this.paintArtifacts(issue, data); break;
		}
	}

	private paintContext(data?: IPanelData): void {
		const issue = this.issue;
		if (!issue || !this.visible) {
			return;
		}
		data ??= this.readData(issue);
		const { items, chats } = data;
		const now = Date.now();
		const range = TIME_RANGES.find(candidate => candidate.id === this.filterTime)?.ms;
		const shown = filterTicketContext(items, {
			chats: this.filterChats,
			kinds: new Set(KIND_GROUPS.filter(group => this.filterKinds.has(group.id)).flatMap(group => group.kinds)),
			...(range ? { since: now - range } : {}),
			text: this.filterInput.value,
		});
		const picked = this.filterChats.size + this.filterKinds.size > 0 || this.filterTime !== 'any';
		const filtering = picked || !!this.filterInput.value.trim();
		// The minute is in it for the "5 mins ago" of each row.
		const signature = JSON.stringify([issue.key, items, shown.map(item => item.id), filtering, picked, chats.map(chat => chat.title), Math.floor(now / 60_000)]);
		if (signature === this.shownContext) {
			return;
		}
		this.shownContext = signature;

		this.summary.textContent = this.summaryText(data);
		this.summary.hidden = !this.summary.textContent;
		this.hint.hidden = !items.length || items.some(item => item.source === 'agent');
		this.filterBox.hidden = !items.length;
		this.filterLine.hidden = !filtering;
		this.contextFilterButton.classList.toggle('active', picked);
		this.contextFilterButton.setAttribute('aria-pressed', String(picked));
		this.filterCount.textContent = localize('voltIssuePanel.filtered', "{0} of {1}", shown.length, items.length);
		this.contextFilterButton.replaceChildren(renderIcon(picked ? Codicon.filterFilled : Codicon.filter));
		this.collapseAction.enabled = shown.length > 0;
		this.contextHost.hidden = !shown.length;
		this.contextEmpty.hidden = shown.length > 0;
		this.contextEmpty.textContent = items.length
			? localize('voltIssuePanel.noMatch', "Nothing matches the filter.")
			: localize('voltIssuePanel.noAgents', "No agent has worked on this yet.");

		const days = new Map<number, ITicketContextItem[]>();
		for (const item of shown) {
			const day = new Date(item.at).setHours(0, 0, 0, 0);
			const list = days.get(day);
			if (list) {
				list.push(item);
			} else {
				days.set(day, [item]);
			}
		}
		this.contextTree.setChildren(null, [...days].map(([day, entries]): IObjectTreeElement<PanelRow> => ({
			element: { type: 'group', id: `${issue.key}/day/${day}`, label: dayLabel(day, now), count: entries.length },
			collapsible: true,
			collapsed: ObjectTreeElementCollapseState.PreserveOrExpanded,
			children: entries.map(item => this.entryElement(item, issue)),
		})));
		// The lines above the tree come and go, and take their height from it.
		this.layout();
	}

	private entryElement(item: ITicketContextItem, issue: IFleetIssue): IObjectTreeElement<PanelRow> {
		const id = `${issue.key}/${item.id}`;
		const run = item.kind === 'started' || item.kind === 'finished' || item.kind === 'failed';
		const chatTitle = item.chatId ? this.history.get(item.chatId)?.title || untitled() : undefined;
		// A run's title is its chat's already: what happened stands in its place.
		const note = run
			? [kindLabel(item.kind), item.kind === 'started' ? modelName(item.detail) : undefined].filter(Boolean).join(SEPARATOR)
			: chatTitle ?? '';
		const children: IObjectTreeElement<PanelRow>[] = [];
		if (item.source === 'agent' || item.kind === 'finished' || item.kind === 'failed') {
			if (item.detail) {
				children.push({ element: { type: 'text', id: `${id}/detail`, text: item.detail } });
			}
			for (const [index, path] of (item.chatId ? item.files ?? [] : []).entries()) {
				children.push({ element: this.fileRow(`${id}/file/${index}`, path, item.chatId!, issue) });
			}
		}
		return {
			element: { type: 'entry', id, item, note, open: children.length ? undefined : () => this.openEntry(item) },
			collapsible: children.length > 0,
			collapsed: ObjectTreeElementCollapseState.PreserveOrCollapsed,
			children,
		};
	}

	/** An entry with nothing under it opens what it is about: the pull request, the artifact, else its chat. */
	private openEntry(item: ITicketContextItem): void {
		if ((item.kind === 'pr' || item.kind === 'merged') && item.url) {
			this.openPullRequest(item.url, item.chatId);
			return;
		}
		if (item.kind === 'artifact') {
			const artifact = this.artifacts.get(item.id.slice('artifact:'.length));
			if (artifact) {
				void this.artifactActions.open(artifact, {}, item.chatId, true);
			}
			return;
		}
		if (item.chatId) {
			this.actions.openChat(item.chatId);
		}
	}

	private summaryText(data: IPanelData): string {
		const decisions = data.items.filter(item => item.kind === 'decision').length;
		const files = data.files.length;
		const agents = data.chats.length;
		const prs = data.pullRequests.length;
		return [
			agents && (agents === 1 ? localize('voltIssuePanel.oneAgent', "1 agent") : localize('voltIssuePanel.agents', "{0} agents", agents)),
			prs && (prs === 1 ? localize('voltIssuePanel.onePr', "1 pull request") : localize('voltIssuePanel.prs', "{0} pull requests", prs)),
			decisions && (decisions === 1 ? localize('voltIssuePanel.oneDecision', "1 decision") : localize('voltIssuePanel.decisions', "{0} decisions", decisions)),
			files && (files === 1 ? localize('voltIssuePanel.oneFile', "1 file") : localize('voltIssuePanel.files', "{0} files", files)),
		].filter(Boolean).join(SEPARATOR);
	}

	private repaintArtifacts(): void {
		const issue = this.issue;
		if (issue && this.visible && this.tab === 'artifacts') {
			this.paintArtifacts(issue, this.readData(issue));
		}
	}

	private paintArtifacts(issue: IFleetIssue, { pullRequests, files }: IPanelData): void {
		const all: { readonly row: Row<'pr'> | Row<'file'>; readonly category: ArtifactCategory }[] = [
			...pullRequests.map(row => ({ row, category: 'pullRequests' as const })),
			...files.map(row => ({ row, category: row.category })),
		];
		const present = new Set(all.map(entry => entry.category));
		// A kind picked for another issue, or gone since, filters nothing out.
		for (const kind of [...this.artifactKinds]) {
			if (!present.has(kind)) {
				this.artifactKinds.delete(kind);
			}
		}
		const words = this.artifactsInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const text = (row: Row<'pr'> | Row<'file'>) => (row.type === 'pr'
			? `${pullRequestTitle(row.link)} #${row.link.number} ${row.link.snapshot?.headRefName ?? ''}`
			: `${row.name} ${row.description ?? ''}`).toLowerCase();
		const shown = all.filter(entry => (!this.artifactKinds.size || this.artifactKinds.has(entry.category)) && words.every(word => text(entry.row).includes(word)));
		const filtering = this.artifactKinds.size > 0 || words.length > 0;

		const signature = JSON.stringify([issue.key, issue.pullRequests, files, [...this.artifactKinds], words, shown.map(entry => entry.row.id)]);
		if (signature === this.shownArtifacts) {
			return;
		}
		this.shownArtifacts = signature;

		this.artifactCounts = new Map(ARTIFACT_CATEGORIES.map(category => [category.id, all.filter(entry => entry.category === category.id).length] as const).filter(([, n]) => n > 0));
		this.artifactsFilterButton.classList.toggle('active', this.artifactKinds.size > 0);
		this.artifactsFilterButton.replaceChildren(renderIcon(this.artifactKinds.size ? Codicon.filterFilled : Codicon.filter));
		this.artifactsFilterButton.setAttribute('aria-pressed', String(this.artifactKinds.size > 0));
		this.artifactsFilterLine.hidden = !filtering;
		this.artifactsFilterCount.textContent = localize('voltIssuePanel.nOfM', "{0} of {1}", shown.length, all.length);
		this.artifactsFilterBox.hidden = all.length === 0;

		const groups = ARTIFACT_CATEGORIES
			.map(category => ({ id: category.id, label: category.label, rows: shown.filter(entry => entry.category === category.id).map(entry => entry.row) }))
			.filter(group => group.rows.length);
		this.artifactsHost.hidden = !groups.length;
		this.artifactsEmpty.hidden = groups.length > 0;
		this.artifactsEmpty.textContent = all.length
			? localize('voltIssuePanel.noArtifactMatch', "No artifact matches these filters.")
			: localize('voltIssuePanel.noArtifacts', "No pull requests, files or media yet.");
		this.artifactsTree.setChildren(null, groups.map((group): IObjectTreeElement<PanelRow> => ({
			element: { type: 'group', id: `${issue.key}/group/${group.id}`, label: group.label, count: group.rows.length },
			collapsible: true,
			collapsed: ObjectTreeElementCollapseState.PreserveOrExpanded,
			children: group.rows.map(element => ({ element })),
		})));
		this.layout();
	}

	//#endregion

	//#region Filtering

	private showArtifactsMenu(anchor: HTMLElement): void {
		type Pick = { readonly kind?: ArtifactCategory; readonly clear?: boolean };
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 220,
			ariaLabel: localize('voltIssuePanel.artifactsMenuAria', "Show only these kinds"),
			sections: () => [
				{
					id: 'kinds',
					items: ARTIFACT_CATEGORIES.filter(category => this.artifactCounts.has(category.id)).map((category): IVoltMenuItem<Pick> => ({
						id: category.id, label: category.label, icon: category.icon, description: String(this.artifactCounts.get(category.id)),
						checked: this.artifactKinds.has(category.id), keepOpen: true, tooltip: category.tooltip, data: { kind: category.id },
					})),
				},
				...(this.artifactKinds.size ? [{ id: 'clear', items: [{ id: 'clear', label: localize('voltIssuePanel.showAll', "Show All Kinds"), icon: Codicon.clearAll, data: { clear: true } } satisfies IVoltMenuItem<Pick>] }] : []),
			],
			onPick: picked => {
				if (picked.data.clear) {
					this.artifactKinds.clear();
				} else if (picked.data.kind) {
					toggle(this.artifactKinds, picked.data.kind);
				}
				this.repaintArtifacts();
				handle.refresh();
			},
		});
		this.filterMenu.value = handle;
	}

	private resetFilters(): void {
		this.artifactKinds.clear();
		this.artifactsInput.value = '';
		this.filterChats.clear();
		this.filterKinds.clear();
		this.filterTime = 'any';
		this.filterInput.value = '';
	}

	private clearFilters(): void {
		this.resetFilters();
		this.paintContext();
		this.filterInput.focus();
	}

	private showFilterMenu(anchor: HTMLElement): void {
		const issue = this.issue;
		if (!issue) {
			return;
		}
		type Pick = { readonly run?: () => void };
		const row = (id: string, label: string, checked: boolean, run: () => void, icon?: ThemeIcon): IVoltMenuItem<Pick> => ({ id, label, checked, keepOpen: true, data: { run }, ...(icon ? { icon } : {}) });
		const parent = (id: string, label: string, icon: ThemeIcon, active: number, items: () => IVoltMenuItem<Pick>[]): IVoltMenuItem<Pick> => ({
			id, label, icon,
			...(active ? { badge: String(active) } : {}),
			submenu: { width: id === 'chats' ? 300 : 220, sections: () => [{ id, items: items() }] },
			data: {},
		});
		// Every chat with an entry: one whose log is gone from the history still has what it recorded.
		const chats = () => [...new Set(this.readData(issue).items.flatMap(entry => entry.chatId ?? []))];
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 200,
			ariaLabel: localize('voltIssuePanel.filterMenuAria', "Filter context by"),
			sections: () => [{
				id: 'filters',
				items: [
					parent('chats', localize('voltIssuePanel.filter.chats', "Chats"), Codicon.commentDiscussion, this.filterChats.size,
						() => chats().map(id => row(`chat:${id}`, this.history.get(id)?.title || untitled(), this.filterChats.has(id), () => toggle(this.filterChats, id)))),
					parent('time', localize('voltIssuePanel.filter.time', "Time"), Codicon.history, this.filterTime === 'any' ? 0 : 1,
						() => TIME_RANGES.map(range => row(`time:${range.id}`, range.label, this.filterTime === range.id, () => this.filterTime = range.id))),
					parent('kinds', localize('voltIssuePanel.filter.kinds', "Kinds"), Codicon.symbolEnum, this.filterKinds.size,
						() => KIND_GROUPS.map(group => row(`kind:${group.id}`, group.label, this.filterKinds.has(group.id), () => toggle(this.filterKinds, group.id), group.icon))),
				],
			}],
			onPick: picked => {
				picked.data.run?.();
				this.paintContext();
				handle.refresh();
			},
		});
		this.filterMenu.value = handle;
	}

	//#endregion
}

function untitled(): string {
	return localize('voltIssuePanel.untitled', "Untitled chat");
}

/** The folder of a path as a row's quiet second part; nothing for a file at the root. */
function folderOf(path: string | undefined): string | undefined {
	const folder = path ? posix.dirname(path) : '.';
	return folder === '.' ? undefined : folder;
}

function dayLabel(day: number, now: number): string {
	const today = new Date(now);
	if (day === today.setHours(0, 0, 0, 0)) {
		return localize('voltIssuePanel.today', "Today");
	}
	if (day === today.setDate(today.getDate() - 1)) {
		return localize('voltIssuePanel.yesterday', "Yesterday");
	}
	const date = new Date(day);
	return date.toLocaleDateString(language, { weekday: 'short', month: 'short', day: 'numeric', ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}
